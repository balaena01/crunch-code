// In-room navigation shares the session hub, drafts, menus and focus path
// with the tab bar. Only IDs are stored. History belongs to this tab.
import { t } from '../i18n.js';
import { bindContext, STATES } from '../sessions.js';
import { matchesTag, paintTags, sessionTags, tagText } from '../session-tags.js';
import { openPopover } from '../popover.js';
import { groupHue } from '../group-menu.js';
import { sessionDrag } from './session-drag.js';
import { sections } from './session-groups.js';

const PINS='adhd-herness:tavern-pins';
const HISTORY='adhd-herness:tavern-recent';
const label=key=>t('ult.'+key);
const name=s=>s.kind==='gm'?label('gm'):s.title || t('ses.bar.newAria');
const state=s=>STATES[s.state] || STATES.idle;
const available=s=>s && !s.archived && !(s.kind==='gm' && s.gm?.shown===false);

function load(key,limit) {
  try {
    const ids=JSON.parse((key===PINS?localStorage:sessionStorage).getItem(key));
    if (Array.isArray(ids)) return [...new Set(ids.filter(id=>typeof id==='string' && id))].slice(0,limit);
  } catch { /* Storage may be disabled. */ }
  return [];
}
function save(key,ids) {
  try { (key===PINS?localStorage:sessionStorage).setItem(key,JSON.stringify(ids)); }
  catch { /* The current window keeps its list in memory. */ }
}

function node(tag,cls,html='') {
  const el=document.createElement(tag);
  el.className=cls;
  if (html) el.innerHTML=html;
  return el;
}
function describe(el,title) {
  el.title=title;
  el.setAttribute('aria-label',title);
}

export function sessionNavigation({ panel, board, host, hub, getSession, phone, icon, signal,
  groupMenu, gm, focusSession, newSession, sessions, openBookmarks, closeSessions, renameSession, closeSession, setSessionGroup, hasDraft, jumpAttention, message }) {
  const title=panel.querySelector('.panel-title');
  const original=title.querySelector('#log-session');
  const head=node('div','ult-session-head');
  const rail=node('div','ult-rail');
  const pins=node('div','ult-pins');
  pins.setAttribute('role','group');
  pins.setAttribute('aria-label',label('pins'));
  const button=(cls,pic,key,content='')=>{
    const el=node('button',cls,icon(pic)+content);
    el.type='button';
    describe(el,label(key));
    return el;
  };
  const tabBody='<span class="ult-tab-body"><span class="ult-tab-name"><small></small><b></b></span><span class="ult-tags"></span></span>';
  const current=button('ult-current','sessions','switch',tabBody+icon('down'));
  const bookmarksBtn=node('button','ult-bookmarks',icon('bookmark')+'<em class="ult-bm-count" hidden></em>');
  bookmarksBtn.type='button';
  describe(bookmarksBtn,t('bm.open.title'));
  const bookmarksBadge=bookmarksBtn.querySelector('.ult-bm-count');
  const sourceCount=document.getElementById('bookmarks-count');
  const syncBookmarksBadge=()=>{
    const n=sourceCount && !sourceCount.hidden ? Number(sourceCount.textContent) || 0 : 0;
    bookmarksBadge.textContent=n>0?String(n):'';
    bookmarksBadge.hidden=n<=0;
    bookmarksBtn.classList.toggle('has-items',n>0);
  };
  let bookmarksWatch=null;
  if (sourceCount) {
    bookmarksWatch=new MutationObserver(syncBookmarksBadge);
    bookmarksWatch.observe(sourceCount,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  }
  syncBookmarksBadge();
  bookmarksBtn.addEventListener('click',()=>{
    close();
    if (openBookmarks) openBookmarks();
    else document.getElementById('btn-bookmarks')?.click();
  });
  const more=button('ult-session-more','more','sessionActions');
  more.setAttribute('aria-haspopup','menu');
  const toggle=button('ult-toggle','swap','switch','<b>'+label('switch')+'</b>');
  const last=button('ult-last','back','last','<strong>'+label('last')+'</strong>'+tabBody);
  const quick=node('section','ult-quick');
  quick.id='ult-quick';
  quick.hidden=true;
  quick.setAttribute('aria-label',label('switch'));
  const search=node('div','ult-quick-search',icon('search'));
  const query=node('input','ult-find');
  query.type='search';
  query.spellcheck=false;
  query.autocomplete='off';
  query.placeholder=label('findSession');
  query.setAttribute('aria-label',query.placeholder);
  const dismiss=button('ult-dismiss','close','close');
  const list=node('div','ult-quick-list');
  const footer=node('div','ult-quick-footer');
  const add=button('ult-new','create','create','<b>'+label('create')+'</b>');
  const all=button('ult-all','groups','search','<b>'+label('search')+'</b>');
  const next=button('ult-alert','waiting','nextAlert','<b></b>');
  search.append(query,dismiss);
  footer.append(add,all,next);
  quick.append(search,list,footer);
  head.append(current,bookmarksBtn,more);
  title.append(head);
  rail.append(toggle,pins);
  title.after(rail);
  panel.append(quick);
  const point=node('button','ult-paper-origin');
  point.type='button';
  point.tabIndex=-1;
  document.body.append(point);

  let pinned=load(PINS,3);
  let recent=load(HISTORY,12);
  let opener;
  const live=id=>available(hub.get(id));
  const group=s=>hub.group(s?.group);
  const landscape=matchMedia('(min-width: 520px) and (max-height: 560px)');
  function place() {
    const compact=phone.matches && landscape.matches;
    const target=phone.matches && !compact?rail:head;
    if (compact && pins.parentElement!==head) more.after(pins);
    else if (!compact && pins.parentElement!==rail) toggle.after(pins);
    if (last.parentElement!==target) target.append(last);
    rail.hidden=compact || (!phone.matches && !pinned.length);
    toggle.hidden=!phone.matches;
    pins.hidden=!pinned.length;
    rail.classList.toggle('has-pins',!!pinned.length);
  }
  phone.addEventListener('change',place,{signal});
  landscape.addEventListener('change',place,{signal});
  function select(id) {
    const s=hub.get(id);
    if (!available(s)) return;
    close();
    if (s.kind==='gm') gm.open();
    else focusSession(id);
  }
  function pin(id) {
    if (!live(id)) return;
    if (pinned.includes(id)) pinned=pinned.filter(key=>key!==id);
    else if (pinned.length<3) pinned.push(id);
    else return message(label('pinLimit'));
    save(PINS,pinned);
    refresh();
  }
  const pinAction=id=>({label:label(pinned.includes(id)?'unpin':'pin'),toggle:()=>pin(id)});
  function menu(id,anchor) {
    const s=hub.get(id);
    if (!s || s.archived) return;
    const action=pinAction(id);
    if (s.kind==='gm') gm.menu(anchor,action);
    else groupMenu.openSession(id,anchor,{pin:action,rename:renameSession});
  }
  function fillTab(tab,s) {
    tab.dataset.sessionId=s?.id || '';
    const title=s?name(s):label('switch');
    const code=s?.seq?'#'+s.seq:'';
    const number=tab.querySelector('small');
    if (number.textContent!==code) number.textContent=code;
    const heading=tab.querySelector('b');
    if (heading.textContent!==title) heading.textContent=title;
    if (s?.kind==='gm') heading.dataset.short=label('gmShort');
    else delete heading.dataset.short;
    if (s) tab.style.setProperty('--signal',state(s).color);
    const tags=sessionTags(s,s && hasDraft(s.id));
    paintTags(tab.querySelector('.ult-tags'),tags);
    const prefix=tab===last?label('last'):tab===current?label('switch'):'';
    describe(tab,[prefix,code,s && title,...tags.map(tagText),group(s)?.name,
      tab===current?s?.folder:s && state(s).label].filter(Boolean).join(' · '));
    const hints=tags.map(tag=>tag.hint).filter(Boolean);
    if (hints.length) tab.title+='\n'+hints.join('\n');
  }
  function refresh() {
    const s=getSession();
    if (pinned.some(id=>!live(id))) {
      pinned=pinned.filter(live);
      save(PINS,pinned);
    }
    const history=recent.filter(live);
    if (available(s) && history[0]!==s.id) history.unshift(s.id);
    const updated=[...new Set(history)].slice(0,12);
    if (updated.length!==recent.length || updated.some((id,i)=>id!==recent[i])) {
      recent=updated;
      save(HISTORY,recent);
    }
    fillTab(current,s);
    if (original.title) current.title+='\n'+original.title;
    more.hidden=!s || s.archived;
    more.dataset.sessionId=s?.id || '';
    const previous=hub.get(recent.find(id=>id!==s?.id));
    last.hidden=!previous;
    if (previous) fillTab(last,previous);
    // Keep tab elements and their menu anchors intact during live updates.
    for (const tab of [...pins.children]) if (!pinned.includes(tab.dataset.sessionId)) tab.remove();
    pinned.forEach((id,i)=>{
      const item=hub.get(id);
      let tab=[...pins.children].find(b=>b.dataset.sessionId===id);
      if (!tab) tab=button('ult-pin-tab','pin','pin',tabBody);
      fillTab(tab,item);
      if (id===s?.id) tab.setAttribute('aria-current','true');
      else tab.removeAttribute('aria-current');
      if (pins.children[i]!==tab) pins.insertBefore(tab,pins.children[i] || null);
    });
    place();
    if (!quick.hidden) render();
  }
  window.addEventListener('storage',e=>{
    if (e.key!==PINS && e.key!==null) return;
    pinned=load(PINS,3);
    refresh();
  },{signal});

  // Keep the pressed button and the menu anchor alive if another session
  // changes state while the list is open.
  const rowKeys=new WeakMap();
  const expanded=new Set();
  function row(s,old) {
    const folder=group(s)?.name || (s.kind==='gm'?label('gm'):t('grp.sw.ungrouped'));
    const pinnedHere=pinned.includes(s.id);
    const previous=s.id===last.dataset.sessionId && !last.hidden;
    const tags=sessionTags(s,hasDraft(s.id));
    const key=JSON.stringify([s.seq,name(s),s.state,folder,tags,pinnedHere,previous]);
    if (old && rowKeys.get(old)===key) return old;
    const el=old || node('div','ult-choice');
    if (!old) {
      el.dataset.sessionId=s.id;
      const pick=node('button','ult-pick','<strong></strong><div><b></b><small><span class="ult-tags"></span><span class="ult-pick-folder"></span></small></div><em></em>');
      pick.type='button';
      el.append(pick,button('ult-quick-pin','pin','pin'));
    }
    rowKeys.set(el,key);
    const [pick,mark]=el.children;
    el.style.setProperty('--signal',state(s).color);
    const code=s.seq?'#'+s.seq:s.kind==='gm'?label('gmShort'):'';
    pick.querySelector('strong').textContent=code;
    const title=pick.querySelector('b');
    if (title.textContent!==name(s)) title.textContent=name(s);
    pick.querySelector('.ult-pick-folder').textContent=folder;
    paintTags(pick.querySelector('.ult-tags'),tags);
    pick.querySelector('em').textContent=state(s).label;
    describe(pick,[code,name(s),...tags.map(tagText),folder,state(s).label].filter(Boolean).join(' · '));
    describe(mark,label(pinnedHere?'unpin':'pin'));
    mark.setAttribute('aria-pressed',String(pinnedHere));
    el.classList.toggle('previous',previous);
    return el;
  }

  function reconcile(parent,rows) {
    const keep=new Set(rows);
    for (const el of [...parent.children]) if (!keep.has(el)) el.remove();
    rows.forEach((el,i)=>{
      if (el!==parent.children[i]) parent.insertBefore(el,parent.children[i] || null);
    });
  }
  function folderRow(g,members,old,pick) {
    const el=old || node('div','ult-folder');
    if (!old) {
      const head=node('button','ult-quick-group',icon('folder')+'<b></b><em></em><strong></strong>'+icon('down'));
      head.type='button';
      head.dataset.groupId=g.id;
      const body=node('div','ult-members');
      body.id='ult-members-'+g.id;
      head.setAttribute('aria-controls',body.id);
      el.style.setProperty('--folder','hsl('+groupHue(g.id)+',69%,72%)');
      el.append(head,body);
    }
    const [head,body]=el.children;
    const open=expanded.has(g.id);
    head.setAttribute('aria-expanded',String(open));
    head.querySelector('b').textContent=g.name;
    head.querySelector('strong').textContent=t('ult.count',{n:members.length});
    head.title=g.name;
    const leading=members.reduce((s,n)=>!s || state(n).rank<state(s).rank?n:s,null);
    const badge=head.querySelector('em');
    badge.hidden=!leading || leading.state==='idle';
    if (!badge.hidden) {
      badge.style.setProperty('--signal',state(leading).color);
      badge.textContent=state(leading).label;
    }
    body.hidden=!open;
    const rows=open?members.map(pick):[];
    if (open && !rows.length) {
      const empty=node('p','ult-quick-empty');
      empty.textContent=label('noOthers');
      rows.push(empty);
    }
    reconcile(body,rows);
    return el;
  }
  function render() {
    const active=getSession();
    const filter=query.value.trim().normalize('NFKC').toLowerCase();
    const matches=s=>!filter || (s.seq && ('#'+s.seq===filter || String(s.seq)===filter)) ||
      [name(s),group(s)?.name].some(str=>str?.normalize('NFKC').toLowerCase().includes(filter)) ||
      matchesTag(s,filter,hasDraft(s.id));
    const oldTop=list.scrollTop;
    const focused=document.activeElement;
    const hadFocus=list.contains(focused);
    const oldRows=new Map([...list.querySelectorAll('.ult-choice')].map(el=>[el.dataset.sessionId,el]));
    const folders=new Map([...list.querySelectorAll('.ult-quick-group')].map(el=>[el.dataset.groupId,el.parentElement]));
    const pick=s=>row(s,oldRows.get(s.id));
    const include=s=>available(s) && s.id!==active?.id && matches(s);
    const rows=[];
    const groups=sections(hub);
    for (const id of expanded) if (!groups.has(id)) expanded.delete(id);
    list.toggleAttribute('data-search',!!filter);
    const master=hub.gm();
    if (include(master)) rows.push(pick(master));
    for (const g of groups.values()) {
      const members=g.members.filter(include);
      // Searching crosses collapsed folders without changing the user's
      // expansion choices. Enter can still select the first match directly.
      if (filter) rows.push(...members.map(pick));
      else if (g.id) rows.push(folderRow(g,members,folders.get(g.id),pick));
      else if (members.length) {
        const heading=node('h3','ult-quick-heading',icon('sessions'));
        heading.append(g.name);
        rows.push(heading,...members.map(pick));
      }
    }
    if (!rows.length) {
      const empty=node('p','ult-quick-empty');
      empty.textContent=label(filter?'noMatches':'noOthers');
      rows.push(empty);
    }
    reconcile(list,rows);
    list.scrollTop=oldTop;
    if (hadFocus && focused!==document.activeElement) (focused.isConnected?focused:query).focus({preventScroll:true});
    const count=hub.attention().filter(s=>s.id!==active?.id).length;
    next.hidden=!count;
    next.querySelector('b').textContent=label('nextAlert')+' '+count;
  }
  function close(refocus=false) {
    if (quick.hidden) return false;
    quick.hidden=true;
    current.setAttribute('aria-expanded','false');
    toggle.setAttribute('aria-expanded','false');
    if (refocus) opener?.focus({preventScroll:true});
    return true;
  }
  function show(e) {
    if (close()) return;
    opener=e.currentTarget;
    query.value='';
    quick.hidden=false;
    current.setAttribute('aria-expanded','true');
    toggle.setAttribute('aria-expanded','true');
    render();
    list.scrollTop=0;
    if (phone.matches) quick.focus({preventScroll:true});
    else query.focus({preventScroll:true});
  }
  quick.tabIndex=-1;
  for (const el of [current,toggle]) {
    el.setAttribute('aria-expanded','false');
    el.setAttribute('aria-controls',quick.id);
    el.addEventListener('click',show);
  }
  more.addEventListener('click',()=>menu(more.dataset.sessionId,more));
  last.addEventListener('click',()=>select(last.dataset.sessionId));
  pins.addEventListener('click',e=>{
    const tab=e.target.closest('.ult-pin-tab');
    if (tab) select(tab.dataset.sessionId);
  });
  dismiss.addEventListener('click',()=>close(true));
  add.addEventListener('click',()=>{ close(); newSession({group:group(getSession())?.id || ''}); });
  all.addEventListener('click',()=>{ close(); sessions(); });
  next.addEventListener('click',()=>{ close(); jumpAttention(); });
  query.addEventListener('input',()=>{ render(); list.scrollTop=0; });
  list.addEventListener('click',e=>{
    const folder=e.target.closest('.ult-quick-group');
    if (folder) {
      const id=folder.dataset.groupId;
      if (!expanded.delete(id)) expanded.add(id);
      render();
      if (expanded.has(id)) {
        const items=folder.nextElementSibling;
        const rect=list.getBoundingClientRect();
        const gap=items.getBoundingClientRect().top+Math.min(92,items.offsetHeight)-rect.bottom;
        if (gap>0) list.scrollTop+=Math.min(gap,folder.getBoundingClientRect().top-rect.top);
        // Animate only an explicit expansion. Reopening the menu or refreshing
        // a working session must leave every target immediately clickable.
        items.animate([{opacity:.35,transform:'translateY(-7px)'},{opacity:1,transform:'none'}],
          {duration:185,easing:'ease-out'});
      }
      return;
    }
    const id=e.target.closest('.ult-choice')?.dataset.sessionId;
    if (!id) return;
    if (e.target.closest('.ult-quick-pin')) pin(id);
    else select(id);
  });
  quick.addEventListener('keydown',e=>{
    if (e.isComposing || e.keyCode===229 || openPopover()) return;
    if (e.key==='Escape') {
      e.stopPropagation();
      e.preventDefault();
      close(true);
    } else if (e.key==='Enter' && e.target===query) {
      e.preventDefault();
      list.querySelector('.ult-quick-group,.ult-pick')?.click();
    } else if (e.key==='ArrowLeft' || e.key==='ArrowRight') {
      const folder=e.target.closest('.ult-folder')?.firstElementChild;
      if (!folder) return;
      e.preventDefault();
      if (expanded.has(folder.dataset.groupId)!==(e.key==='ArrowRight')) folder.click();
      folder.focus({preventScroll:true});
    } else if (e.key==='ArrowUp' || e.key==='ArrowDown') {
      e.preventDefault();
      const choices=[query,...list.querySelectorAll('.ult-quick-group,.ult-pick')];
      const i=Math.max(0,choices.indexOf(e.target));
      choices[(i+(e.key==='ArrowUp'?-1:1)+choices.length)%choices.length].focus();
    }
  });
  document.addEventListener('pointerdown',e=>{
    if (!quick.hidden && !quick.contains(e.target) && !e.target.closest('.ult-current,.ult-toggle,.model-menu')) close();
  },{signal});

  function at(event) {
    Object.assign(point.style,{left:event.clientX+'px',top:event.clientY+'px'});
    return point;
  }
  function context(card,event) {
    at(event);
    if (card==='hostTap') gm.menu(point);
    else if (card.group) groupMenu.openGroup(card.id,point);
    else menu(card.id,point);
  }
  const book=board.querySelector('.ult-book');
  const groupButton=book.querySelector('button');
  groupButton.addEventListener('click',()=>groupMenu.openGroup(book.dataset.groupId,groupButton));
  function target(e) {
    if (e.target.closest('input,textarea,.sw-btn,[contenteditable]')) return null;
    const el=e.target.closest('[data-session-id],[data-group-id],.sw-gmaster,#ult-gm');
    if (el?.dataset.sessionId && hub.get(el.dataset.sessionId)?.archived) return null;
    return el;
  }
  function bind(root) {
    const held=bindContext(root,(el,e)=>{
      if (!el.isConnected) return;
      if (el.dataset.groupId) groupMenu.openGroup(el.dataset.groupId,el===book?groupButton:el);
      else if (el.dataset.sessionId) menu(el.dataset.sessionId,el===current?more:el);
      else if (el.classList.contains('sw-gmaster')) {
        closeSessions();
        gm.menu(at(e));
      } else gm.menu(el);
    },{signal,resolve:target});
    root.addEventListener('click',e=>{
      if (!e.detail || !held()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },{signal,capture:true});
    root.addEventListener('auxclick',e=>{
      if (e.button!==1) return;
      const s=hub.get(target(e)?.dataset.sessionId);
      if (!s || s.kind==='gm' || s.archived) return;
      e.preventDefault();
      closeSession(s.id);
    },{signal});
  }
  for (const root of [head,rail,list,board,host,document.querySelector('#switcher .sw-list')]) bind(root);
  sessionDrag(document.getElementById('switcher'),hub,setSessionGroup,signal);
  for (const el of [current,pins]) el.addEventListener('dblclick',e=>{
    if (phone.matches) return;
    const tab=target(e);
    if (!tab) return;
    close();
    groupMenu.editSession(tab.dataset.sessionId,tab===current?more:tab,renameSession);
  });
  function rename() {
    const el=document.activeElement.closest('[data-session-id],[data-group-id]');
    if (el && (panel.contains(el) || board.contains(el))) {
      if (el.dataset.groupId) return groupMenu.openGroup(el.dataset.groupId,el);
      return groupMenu.editSession(el.dataset.sessionId,el,renameSession);
    }
    if (document.documentElement.dataset.tavern==='log') groupMenu.editSession(getSession()?.id,more,renameSession);
  }
  function dismissMenus() {
    close();
    if (groupMenu.isOpen) groupMenu.close();
    if (gm.isOpen) gm.close();
  }
  signal.addEventListener('abort',()=>{
    if (bookmarksWatch) bookmarksWatch.disconnect();
    dismissMenus();
    for (const el of [head,rail,quick,point]) el.remove();
  },{once:true});
  refresh();
  return {refresh,context,rename,close,dismissMenus,get isOpen(){return !quick.hidden;}};
}
