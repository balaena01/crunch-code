// The room owns the camera and navigation. The existing chat, composer, approval
// controls and viewers stay mounted. Games share the casino's move handlers.
import { t } from '../i18n.js';
import { catchingUp } from '../app-state.js';
import { claimTavernReceipt } from '../celebrate.js';
import { openTavernLoading } from '../ultimate-loading.js';
import { swipeLog, toolPages } from './swipe.js';
import { sessionNavigation } from './session-nav.js';
import { createMusic } from './music.js';
import { tavernSound } from './sound.js';
import { flight, flightNotice } from './flight.js';

const paths = {
  brand:'M3 7Q8 6 12 12Q16 6 21 7Q20 12 15 13L13 17H11L9 13Q4 12 3 7ZM3 19Q7 17 12 20Q17 17 21 19',
  sessions:'M3 4H21V9a3 3 0 0 0 0 6V20H3V15a3 3 0 0 0 0-6ZM8 9H13M8 13H12M16 5V7M16 10V12M16 15V19',
  guild:'M12 2L21 6V11Q20 18 12 22Q4 18 3 11V6ZM7 9L12 12L17 9M12 12V17M9 7L12 9L15 7',
  options:'M4 9L3 7L7 3L10 5L12 4L14 5L17 3L21 7L20 10L21 12L20 14L21 17L17 21L14 19L12 20L10 19L7 21L3 17L4 14L3 12ZM12 8A4 4 0 1 0 12 16A4 4 0 1 0 12 8M9 15L15 9',
  status:'M2 16A10 10 0 1 1 22 16M5 14H7M6 8L8 10M12 5V7M17 14H19M12 15L18 8M10 15A2 2 0 1 0 14 15A2 2 0 1 0 10 15M5 20H19',
  back:'M10 5L3 12L10 19M4 12H17V6M21 6V15L18 18H14',
  groups:'M3 4H10V11H3ZM14 4H21V11H14ZM3 15H10V21H3ZM14 15H21V21H14Z',
  more:'M3 12L5 10L7 12L5 14ZM10 12L12 10L14 12L12 14ZM17 12L19 10L21 12L19 14Z',
  talk:'M3 7L6 4H21V14L18 17H12L6 21V17H3ZM8 9H16M8 12H13',
  double:'M4 16L2 6L12 3L13 6M7 9L18 6L22 19L11 22ZM12 15L14 12L17 14L15 17Z',
  holdem:'M3 6H14V21H3ZM9 3H18L21 6V18H18M6 14L8.5 10L11 14L8.5 16Z',
  tap:'M2 20H22M4 16H20A8 8 0 0 0 4 16ZM12 8V4M9 4H15M20 6L22 4M4 6L2 4',
  slot:'M2 7H18V20H2ZM5 11H8L6 16M11 11H14L12 16M18 15H21V7M19 5A2 2 0 1 1 23 5A2 2 0 1 1 19 5',
  resume:'M3 12H18L13 6M18 12L13 18M22 7V17',
  turnLeft:'M14 5L7 12L14 19M18 8L14 12L18 16',
  turnRight:'M10 5L17 12L10 19M6 8L10 12L6 16',
  previous:'M15 5L8 12L15 19',
  next:'M9 5L16 12L9 19',
  search:'M18 10A8 8 0 1 0 2 10A8 8 0 1 0 18 10M16 16L22 22',
  create:'M12 4V20M4 12H20',
  shop:'M3 8L6 3H18L21 8V11L18 13L15 11L12 13L9 11L6 13L3 11ZM5 13V21H19V13M9 21V16H14V21',
  records:'M7 3H17V9A5 5 0 1 1 7 9ZM7 5H3V7Q3 11 7 11M17 5H21V7Q21 11 17 11M12 15V20M6 21H18',
  usage:'M3 21V13H7V21ZM10 21V8H14V21ZM17 21V3H21V21Z',
  tailnet:'M9 3H15V9H9ZM2 15H8V21H2ZM16 15H22V21H16ZM12 9V12M5 15V12H19V15',
  sound:'M3 10H7L13 5V19L7 14H3ZM16 9Q19 12 16 15M19 6Q24 12 19 18',
  music:'M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12M9 12A3 3 0 1 0 15 12A3 3 0 1 0 9 12M5 11Q6 6 11 5M13 19Q18 18 19 13',
  folder:'M2 6L4 4H10L13 7H22V18L20 20H2ZM2 10H21',
  refresh:'M20 10A8 8 0 1 0 20 15M20 4V10H14',
  eject:'M3 15L12 4L21 15ZM3 19H21',
  play:'M7 4L20 12L7 20Z',
  pause:'M6 5H10V19H6ZM14 5H18V19H14Z',
  skipBack:'M5 5V19M19 5L8 12L19 19Z',
  skip:'M19 5V19M5 5L16 12L5 19Z',
  muted:'M3 10H7L13 5V19L7 14H3ZM16 10L21 15M21 10L16 15',
  waiting:'M12 2L22 19H2ZM12 8V13M12 16V16.2',
  down:'M5 9L12 16L19 9',
  swap:'M3 7H20L16 3M21 17H4L8 21',
  close:'M5 5L19 19M19 5L5 19',
  pin:'M14 3L21 10L18 11L14 15V19L5 10H9L13 6ZM10 14L3 21',
  draft:'M4 16L16 4L20 8L8 20H4ZM13 7L17 11',
  bookmark:'M6 3H18V21L12 16L6 21Z',
};
const icon = (key) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`;
const label = (key) => t('ult.'+key);
const button = (key, pic = key) => `<button type="button" class="ult-key" data-action="${key}" title="${label(key)}" aria-label="${label(key)}">${paths[pic] ? icon(pic) : ''}<span>${label(key)}</span></button>`;
const games = ['double','holdem','slot'];
const playing = view => games.includes(view);

export function mountTavern({ settings, casino, getSession, gm, gmTodo, sessions, hub, focusSession, newSession, sessionTools, openBookmarks, exit, message, closeViewer, arena, sfx, xboss, focus, openLog }) {
  const html = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const stage = document.createElement('div');
  stage.id = 'ult-room';
  stage.setAttribute('aria-hidden','true');
  stage.innerHTML = '<div class="ult-flat"><div></div></div>';
  const ui = document.createElement('nav');
  ui.id = 'ult-ui';
  ui.setAttribute('aria-label',label('name'));
  ui.innerHTML = `
    <div class="ult-top">
      <picture class="ult-mark">
        <source media="(max-width: 369px)" srcset="/assets/branding/icon/icon-128.png">
        <img src="/assets/branding/logo/crunch-logo.png" alt="${label('brand')}" draggable="false">
      </picture>
      ${button('back')}
      <div class="ult-nav">
        ${button('sessions')}${button('guild')}${button('status')}${button('options')}
        ${button('more')}${button('retro')}
      </div>
      <div class="ult-more" hidden>
        ${button('waiting')}
        ${button('gmMenu','brand')}${button('shop')}${button('records')}${button('usage')}
        <button type="button" class="ult-key" data-action="tailnet" hidden aria-haspopup="dialog" aria-controls="tailnet" title="${t('html.tailnet.title')}">
          ${icon('tailnet')}<span>${label('tailnet')}</span><b class="ult-state"></b>
        </button>
        <button type="button" class="ult-key" data-action="sound" title="${t('html.sound.title')}">
          ${icon('sound')}<span>${label('sound')}</span><b class="ult-state" aria-hidden="true"></b>
        </button>
      </div>
    </div>
    <div id="ult-gm">
      <button type="button" data-action="talk">
        <span class="ult-name"><small>${label('gm')}</small><b>${label('host')}</b><em class="ult-key">${icon('talk')}${label('talk')}</em></span>
      </button>
    </div>
    <div class="ult-orbit" hidden>
      ${button('turnLeft')}${button('turnRight')}${button('visit','resume')}
      <span class="ult-look-tip" id="ult-hint">${label('orbit')}</span>
    </div>
    <div class="ult-tables">${button('double')}${button('holdem')}${button('tap')}${button('slot')}</div>
    <div class="ult-board" role="group" aria-label="${label('board')}" hidden>
      <div class="ult-book">
        <div role="status">${icon('folder')}${icon('sessions')}<b class="ult-book-level"></b>
          <strong class="ult-book-name"></strong><small class="ult-book-count"></small></div>
        <button type="button" hidden title="${label('currentGroup')}" aria-label="${label('groupActions')}" aria-haspopup="menu">${icon('more')}</button>
      </div>
      <div class="ult-notes"></div>
      <div class="ult-scroll" hidden aria-hidden="true"></div>
      <div class="ult-index">
        ${button('search')}${button('create')}
      </div>
    </div>
    <div class="ult-footer"><div class="ult-cr"></div>${button('music')}${button('resume')}</div>`;
  const find = (key) => ui.querySelector('[data-action="'+key+'"]');
  const more = ui.querySelector('.ult-more');
  const loading = openTavernLoading(settings,exit);
  const startup = new AbortController();
  const credits = ui.querySelector('.ult-cr');
  const resume = find('resume');
  const orbit = ui.querySelector('.ult-orbit');
  const hint = ui.querySelector('#ult-hint');
  const tap = find('tap');
  function guide(key) {
    hint.textContent = label(key || 'orbit');
    if (key) {
      hint.dataset.cue = key;
      tap.setAttribute('aria-describedby',hint.id);
    } else {
      delete hint.dataset.cue;
      tap.removeAttribute('aria-describedby');
    }
    tap.title = label(key || 'tapHint');
  }
  const board = ui.querySelector('.ult-board');
  const home = find('back');
  home.classList.add('ult-home');
  const top = ui.querySelector('.ult-top');
  const index = board.querySelector('.ult-index');
  const visit = find('visit');
  let facing = 'desk', roaming = false;
  function direction(key,away) {
    if (key === facing && roaming === away) return;
    facing = key;
    roaming = away;
    ui.toggleAttribute('data-roaming',away);
    ui.dataset.facing = key;
    const caption = label(key === 'desk'?'back':key);
    visit.title = caption;
    visit.setAttribute('aria-label',caption);
    visit.querySelector('span').textContent = caption;
  }
  find('retro').title = label('exit');
  find('retro').setAttribute('aria-label',label('exit'));
  find('more').setAttribute('aria-expanded','false');
  const signal = new AbortController();
  // The original controls own the preference and the local-only network
  // panel. Follow changes from Options, the record player and server events.
  const sound=find('sound'), tailnet=find('tailnet');
  const network=$('btn-tailnet');
  function indicators() {
    const enabled=!settings.muted;
    sound.setAttribute('aria-pressed',String(enabled));
    sound.querySelector('path').setAttribute('d',paths[enabled?'sound':'muted']);
    sound.querySelector('b').textContent=label(enabled?'on':'off');
    tailnet.hidden=network.hidden;
    const online=network.classList.contains('on');
    tailnet.toggleAttribute('data-on',online);
    tailnet.setAttribute('aria-busy',String(network.classList.contains('busy')));
    tailnet.querySelector('b').textContent=label(online?'on':'off');
  }
  const indicatorWatch=new MutationObserver(indicators);
  indicatorWatch.observe($('btn-sound'),{childList:true});
  indicatorWatch.observe(network,{attributeFilter:['hidden','class']});
  indicators();
  let room = null, disposed = false;
  let hostChoice=null;
  async function setHost(character) {
    const custom=character && /^\/assets\/characters\/[a-z0-9-]+\/ultimate\.png\?v=\d+$/.test(character.ultimate);
    const url=custom ? character.ultimate : '';
    hostChoice=character;
    try {
      await room?.setHost(url, custom ? character.hostProps : undefined);
      if (disposed || hostChoice!==character) return;
      const name=ui.querySelector('.ult-name b');
      name.textContent=custom ? character.name : label('host');
      name.title=name.textContent;
      room?.setHostName(name.textContent);
      const flatHost=stage.querySelector('.ult-flat > div');
      flatHost.style.backgroundImage=url ? 'url("'+url+'")' : '';
      flatHost.classList.toggle('custom',!!url);
    } catch {
      if (!disposed && hostChoice===character && custom) {
        message(label('hostError'));
        setHost(null);
      }
    }
  }
  const cue = tavernSound(sfx,signal.signal,document,point=>room?.pan(point));
  const recordKey = find('music');
  const waiting = find('waiting');
  const queueCount = () => {
    const n=xboss.items.length;
    waiting.hidden=!n;
    waiting.lastElementChild.textContent=label('waiting')+'  '+n;
    find('more').classList.toggle('waiting',!!n);
    find('more').setAttribute('aria-label',label('more')+(n?' · '+label('waiting')+' '+n:''));
  };
  const queueWatch = new MutationObserver(queueCount);
  queueWatch.observe(xboss.pcBtn,{childList:true,subtree:true,attributeFilter:['hidden']});
  queueCount();
  const toast = $('toast');
  toast.setAttribute('role','status');
  toast.setAttribute('aria-live','polite');
  toast.addEventListener('keydown',e=>{
    if (e.key!=='Enter' && e.key!==' ') return;
    e.stopPropagation();
    e.preventDefault();
    if (!e.repeat && toast.classList.contains('clickable')) toast.click();
  },{signal:signal.signal});
  const noticeSize=new ResizeObserver(()=>{
    html.style.setProperty('--u-note-size',toast.offsetHeight+'px');
  });
  noticeSize.observe(toast);
  const music = createMusic({ui,sfx,recordKey,signal:signal.signal});
  let musicReturn = 'desk';
  const app = $('app');
  const panel = app.querySelector('.log-panel');
  const todoPanel = $('todo').closest('.quest-panel');
  const todoNav = document.createElement('div');
  todoNav.className = 'ult-todo-nav';
  todoNav.innerHTML = button('returnLog','next');
  todoNav.querySelector('button').addEventListener('click',() => change('log'));
  todoPanel.append(todoNav);
  // Borrow the live TODO for the phone page without changing which tab the
  // regular progress panel shows, including when the user cancels a drag.
  let previousTab = null, todoExit;
  function showTodo() {
    clearTimeout(todoExit);
    todoPanel.inert = false;
    if (previousTab) return;
    previousTab = { tab:gmTodo.tab, gm:getSession()?.kind === 'gm' };
    todoPanel.classList.add('ult-todo-page');
    if (gmTodo.tab !== 'todo') gmTodo.pick('todo');
  }
  function restoreTodo() {
    const prior = previousTab;
    if (!prior) return;
    clearTimeout(todoExit);
    todoPanel.inert = false;
    previousTab = null;
    todoPanel.classList.remove('ult-todo-page');
    if (prior.gm === (getSession()?.kind === 'gm') && prior.tab !== gmTodo.tab) gmTodo.pick(prior.tab);
  }
  function leaveTodo(next) {
    if (!previousTab) return;
    if (disposed || !phone.matches || (next !== 'log' && next !== 'desk')) return restoreTodo();
    // Let the original list finish sliding offscreen. It cannot receive
    // taps or focus, and an immediate swipe back can reuse it.
    todoPanel.inert = true;
    clearTimeout(todoExit);
    todoExit = setTimeout(restoreTodo,200);
  }
  const notice = document.createElement('span');
  notice.className = 'ult-receipt';
  notice.setAttribute('role','status');
  panel.querySelector('.panel-title').appendChild(notice);
  const phone = matchMedia('(max-width: 740px), (max-aspect-ratio: 9/10), (max-height: 510px) and (max-width: 960px), (max-height: 499px) and (pointer: coarse)');
  const pager = document.createElement('button');
  pager.type = 'button';
  pager.className = 'ult-key ult-tools-page';
  pager.innerHTML = icon('next');
  toolPages(app,phone,pager,label,signal.signal);
  let noticeTimer, reportTimer, ticketUntil = 0;
  function clearNotice() {
    clearTimeout(noticeTimer);
    clearTimeout(reportTimer);
    notice.textContent = '';
    ticketUntil = 0;
  }
  function receipt(type) {
    if (type === 'report' && performance.now() < ticketUntil) {
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => receipt(type),ticketUntil-performance.now()+16);
      return;
    }
    clearNotice();
    if (type === 'ticket') ticketUntil = performance.now()+1100;
    notice.dataset.type = type;
    notice.textContent = label(type === 'ticket' ? 'sent' : 'received');
    noticeTimer = setTimeout(clearNotice,2100);
  }
  const viewport = window.visualViewport;
  function keyboard() {
    if (!viewport || viewport.scale > 1.01) return;
    // iOS can close the keyboard while the page is in the background and
    // never send the matching viewport resize, so a keyboard counts only
    // while a text field has focus (the same kinds as mobile.js isEditing: no checkbox, button, range …).
    const a = document.activeElement;
    const typing = !!(a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' ||
      (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(a.type))));
    const open = typing && innerHeight-viewport.height > 100;
    app.toggleAttribute('data-keyboard',open);
    app.style.setProperty('--u-viewport-top',viewport.offsetTop+6+'px');
    if (open) app.style.setProperty('--u-keyboard',Math.max(0,innerHeight-viewport.height-viewport.offsetTop)+6+'px');
    else app.style.removeProperty('--u-keyboard');
  }
  // After a return from another app iOS settles the viewport size late:
  // look now and again after 150 ms and 500 ms.
  const keyboardTimers = [];
  function keyboardSoon() {
    for (const id of keyboardTimers.splice(0)) clearTimeout(id);
    keyboard();
    for (const ms of [150,500]) keyboardTimers.push(setTimeout(keyboard,ms));
  }
  signal.signal.addEventListener('abort',() => { for (const id of keyboardTimers.splice(0)) clearTimeout(id); });
  for (const type of ['resize','scroll']) viewport?.addEventListener(type,keyboard,{signal:signal.signal});
  window.addEventListener('resize',keyboard,{signal:signal.signal});
  window.addEventListener('pageshow',keyboardSoon,{signal:signal.signal});
  document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'visible') keyboardSoon(); },{signal:signal.signal});
  // During a move between two fields the focus is briefly on the body.
  let keyboardBlur = 0;
  document.addEventListener('focusout',() => { clearTimeout(keyboardBlur); keyboardBlur = setTimeout(keyboard,0); },{signal:signal.signal});
  // A focus can come without a viewport resize (the keyboard was already up, or iOS sends the resize late).
  document.addEventListener('focusin',() => { clearTimeout(keyboardBlur); keyboardSoon(); },{signal:signal.signal});
  signal.signal.addEventListener('abort',() => clearTimeout(keyboardBlur));
  keyboard();
  const celebrate=(...args)=>room?.celebrate(...args);
  arena.tavernFx=celebrate;
  const announce=flightNotice(signal.signal,()=>phone.matches && view==='log' && app.querySelector('.log-panel'));
  const pendingGlasses=[];
  const serve=event=>{
    if (document.hidden || catchingUp) return true;
    if (!event.track) {
      // Cards and RUSH retain their own glass shape, tint and duplicate guard.
      if (event.rarity && event.id && !claimTavernReceipt('card:'+event.id)) return true;
      if (room) room.serve(event);
      else if (!startup.signal.aborted) pendingGlasses.push(event);
      if (event.title) {
        const stage=event.rush || event.rarity;
        const recipe={type:event.rush?0:event.rarity,color:event.rush?0xffac53:0xffdf80,look:stage,phase:0};
        announce({...event,stage},recipe,settings.lowFlash);
      }
      return true;
    }
    const recipe=room && !event.noticeOnly ? room.serve(event) : flight(event);
    if (!recipe) return false;
    if (!room && !startup.signal.aborted && !event.noticeOnly) pendingGlasses.push(event);
    announce(event,recipe,settings.lowFlash);
    return true;
  };
  arena.tavernServe=serve;
  let view = 'desk';
  const navigation=sessionNavigation({
    panel,board,host:find('talk'),hub,getSession,phone,icon,signal:signal.signal,
    gm,focusSession,newSession,sessions,openBookmarks,message,...sessionTools,
  });
  function camera() {
    if (document.querySelector('.modal:not([hidden]),#encounter:not([hidden])')) navigation.close();
    if (view === 'board') room?.setView('board');
    else if (!$('options').hidden) room?.setView('options');
    else if (!$('switcher').hidden) room?.setView('sessions');
    else if (!$('guild').hidden) room?.setView('guild');
    else if ((view === 'log' || view === 'todo') && phone.matches) room?.setView($('encounter').hidden ? 'phone' : 'desk');
    else room?.setView(view);
  }
  // One return key, next to the controls in use. Inside the composer it
  // follows the keyboard and the chat's swipe without a second viewport.
  function placeHome() {
    const parent = !phone.matches ? top :
      view === 'board' ? index : view === 'music' ? music.controls : view === 'todo' ? todoNav :
      view === 'log' ? app.querySelector('.composer') : top;
    if (home.parentElement === parent) return;
    if (parent === todoNav) parent.append(home);
    else parent.prepend(home);
  }
  function layout() {
    html.toggleAttribute('data-tavern-phone',phone.matches);
    if (!phone.matches && view === 'todo') return change('log');
    if (phone.matches && view === 'log') {
      // Close any desktop popover or progress panel with a now hidden opener.
      showMore(false);
      status(false);
    }
    placeHome();
    announce.place?.();
    clearNotice();
    camera();
  }
  phone.addEventListener('change',layout,{signal:signal.signal});
  const dialogs = new MutationObserver(camera);
  for (const key of ['options','switcher','guild','encounter']) dialogs.observe($(key),{attributeFilter:['hidden']});
  function flat() {
    if (disposed || startup.signal.aborted) return;
    clearTimeout(deadline);
    startup.abort();
    room?.dispose();
    room = null;
    direction('desk',false);
    orbit.hidden = true;
    stage.removeAttribute('data-travelling');
    stage.dataset.renderer = 'flat';
    delete stage.dataset.dynamics;
    if (playing(view) || view==='board') change('desk');
    sync();
    loading.close();
    message(label('flat'));
  }

  function showMore(open) {
    more.hidden = !open;
    find('more').setAttribute('aria-expanded',String(open));
  }

  function status(open) {
    if (open && view !== 'todo') restoreTodo();
    html.toggleAttribute('data-tavern-status',open);
    find('status').setAttribute('aria-pressed',String(open));
    if (open && view !== 'todo') requestAnimationFrame(() => arena.resize());
  }

  let boardReturn=null;
  function change(next) {
    if (next==='board' && view!=='board') boardReturn=getSession()?.id;
    resetSwipe();
    navigation.dismissMenus();
    clearNotice();
    if (!playing(next)) casino.toTap();
    if (view !== next) closeViewer();
    if (next === 'todo') showTodo();
    else leaveTodo(next);
    if (next === 'music' && view !== next) musicReturn = view === 'log' ? 'log' : 'desk';
    view = next;
    html.dataset.tavern = view;
    if (view === 'desk') resume.before(recordKey);
    else more.prepend(recordKey);
    music.show(view === 'music');
    html.toggleAttribute('data-tavern-game',playing(view));
    placeHome();
    announce.place?.();
    status(view === 'todo');
    showMore(false);
    camera();
    if (view !== 'log' && $('input') === document.activeElement) $('input').blur();
    if (view === 'log') focus();
  }

  function updateCredits() {
    const amount = t('ult.cr',{ n:$('dopa-val').textContent });
    if (credits.textContent !== amount) credits.textContent = amount;
  }

  function sync() {
    const session = getSession();
    const title = session?.kind === 'gm' ? label('gm') : session?.title;
    resume.hidden = !session;
    resume.title = title || label('resume');
    const name = resume.querySelector('span');
    const verb = label(session?.kind==='character' ? 'backStudio' : 'resume');
    const caption = title ? verb+'  ·  '+title : verb;
    if (name.textContent !== caption) name.textContent = caption;
    resume.setAttribute('aria-label',caption);
    resume.classList.toggle('waiting',session?.state === 'blocked');
    tap.setAttribute('aria-disabled',String(!room));
    if (!room) tap.title=label(stage.dataset.renderer==='flat'?'noGames':'loading');
    for (const id of games) {
      const b = find(id);
      b.setAttribute('aria-disabled',String(casino.tabs.hidden || !room));
      b.title = !room ? label(stage.dataset.renderer==='flat'?'noGames':'loading') :
        casino.tabs.hidden ? label('unavailable') : t('casino.tab.'+id);
      b.classList.toggle('live',casino.tabBtns[id].classList.contains('live'));
    }
    const mode = casino.mode;
    if (stage.dataset.renderer==='flat' && mode!=='tap') return casino.toTap();
    if (mode !== 'tap' && view !== mode) change(mode);
    else if (mode === 'tap' && games.includes(view)) change('desk');
  }

  function back() {
    if (navigation.close(true)) return true;
    if (!more.hidden) showMore(false);
    else if (view === 'todo') change('log');
    else if (html.hasAttribute('data-tavern-status')) status(false);
    else if (view === 'board' && room?.board.back()) return true;
    else if (view === 'music') {
      if (!music.back()) change(musicReturn);
    }
    else if (view === 'desk' && roaming) room?.turn(0);
    else if (view !== 'desk') change('desk');
    else return false;
    return true;
  }

  function openBoard() {
    if (!room || view==='board') return sessions();
    if (view==='log' || view==='todo') room.board.returnTo(getSession());
    change('board');
  }

  home.addEventListener('click',() => view==='board' || view==='todo' ? change('desk') : back());
  ui.addEventListener('click',(event) => {
    const key = event.target.closest('button')?.dataset.action;
    if (!key || key === 'back') return;
    if (key === 'more') return showMore(more.hidden);
    if (key === 'sound') return $('btn-sound').click();
    showMore(false);
    if (key === 'retro') exit();
    else if (key === 'music') view === 'music' ? music.toggle() : change('music');
    else if (key === 'waiting') xboss.openQueue();
    else if (key === 'turnLeft' || key === 'turnRight') room?.turn(key === 'turnLeft' ? -1 : 1);
    else if (key === 'visit') facing === 'desk' ? room?.turn(0) : find(facing).click();
    else if (key === 'sessions') openBoard();
    else if (key === 'search') sessions();
    else if (key === 'create') newSession({group:room?.board.selected || ''});
    else if (key === 'talk') gm.open();
    else if (key === 'gmMenu') gm.menu(find('more'));
    else if (key === 'resume') change('log');
    else if (key === 'status') {
      if (view === 'todo') return change('log');
      if (playing(view) || view==='board') change('desk');
      closeViewer();
      status(!html.hasAttribute('data-tavern-status'));
    } else if (key === 'tap' || playing(key)) {
      if (!room) return message(label(stage.dataset.renderer==='flat'?'noGames':'loading'));
      if (key === 'tap') {
        // Pointer input fires on contact. Keyboard and assistive activation
        // arrive as a single click without a preceding pointer event.
        if (event.detail === 0) room.tap();
        return;
      }
      casino.sync();
      if (casino.tabs.hidden) return message(label('unavailable'));
      casino.tabBtns[key].click();
      sync();
    } else $('btn-'+key)?.click();
  });
  document.addEventListener('pointerdown',(e) => {
    if (!more.hidden && !ui.contains(e.target)) showMore(false);
  },{signal:signal.signal});
  const unobstructed = () => !navigation.isOpen && more.hidden && (view === 'todo' || !html.hasAttribute('data-tavern-status'))
    && !document.querySelector('.modal:not([hidden]),.lightbox,.diff-panel:not([hidden]),.model-menu:not([hidden]),#encounter:not([hidden])');
  function resumeBoard() {
    const s=boardReturn && hub.get(boardReturn);
    if (view!=='board' || !s || s.archived || s.id!==getSession()?.id ||
        (s.kind==='gm' && s.gm?.shown===false) || !unobstructed()) return;
    change('log');
  }
  const resetSwipe = swipeLog(panel,{
    todoPanel,showTodo,restoreTodo:() => leaveTodo('log'),
    enabled:page => phone.matches && view === page && unobstructed(),
    preview:(amount,target) => room?.preview(amount,target),
    go:target => target==='board' ? openBoard() : change(target),
    signal:signal.signal,
  });
  document.body.prepend(stage,ui);
  layout();
  change(casino.mode !== 'tap' ? casino.mode : openLog ? 'log' : 'desk');
  if (!xboss.card.hidden || !xboss.tab.hidden) xboss.place();
  updateCredits();
  sync();
  const creditWatch = new MutationObserver(updateCredits);
  creditWatch.observe($('dopa-val'),{childList:true,characterData:true,subtree:true});
  const watch = new MutationObserver(sync);
  watch.observe($('log-session'),{childList:true,attributeFilter:['hidden']});
  watch.observe(casino.tabs,{subtree:true,attributeFilter:['hidden','class']});
  watch.observe(casino.panel,{attributeFilter:['data-game']});
  watch.observe(html,{attributeFilter:['class']});
  const deadline=setTimeout(flat,20000);
  import('./room.js').then(async ({createRoom}) => {
    if (startup.signal.aborted) return;
    const result = await createRoom(stage,{
      bulletin:{hub,getSession,focusSession,phone,hasDraft:sessionTools.hasDraft,controls:board,
        context:navigation.context,enter:()=>change('board'),resume:resumeBoard},
      tapButton:tap,hostHint:label('hostTap'),guide,soft:()=>!!settings.lowFlash,lost:flat,activate:key=>find(key).click(),
      direction,allowLook:unobstructed,casino,arena,music,signal:startup.signal,loading:loading.update,
    });
    if (startup.signal.aborted) return result.dispose();
    room = result;
    for (const event of pendingGlasses.splice(0)) room.serve(event);
    await setHost(hostChoice);
    if (startup.signal.aborted) return;
    clearTimeout(deadline);
    stage.dataset.renderer = 'webgl2';
    orbit.hidden = false;
    sync();
    camera();
    // Give the compositor the first room frame before lifting the cover.
    requestAnimationFrame(()=>requestAnimationFrame(loading.reveal));
  }).catch(flat);

  return {
    back,
    setHost,
    previewHost() {
      if (!room) return;
      if (phone.matches) change('desk');
      room.previewHost();
    },
    rename:navigation.rename,
    updateBoard() {
      room?.board.invalidate();
      navigation.refresh();
    },
    reward(amount,crit) {
      room?.reward(amount,crit);
    },
    settleGlasses() {
      pendingGlasses.length=0;
      room?.settleGlasses();
    },
    open(changed) {
      if (changed) room?.clear();
      change('log');
    },
    play(type) {
      if (view === 'log') cue(type);
      if (view !== 'log' || getSession()?.kind !== 'gm') return;
      if (phone.matches || !room?.play(type)) receipt(type);
    },
    dispose() {
      disposed = true;
      clearTimeout(deadline);
      startup.abort();
      loading.close();
      if (arena.tavernFx===celebrate) delete arena.tavernFx;
      if (arena.tavernServe===serve) delete arena.tavernServe;
      signal.abort();
      restoreTodo();
      todoNav.remove();
      clearNotice();
      notice.remove();
      app.removeAttribute('data-keyboard');
      app.style.removeProperty('--u-viewport-top');
      app.style.removeProperty('--u-keyboard');
      creditWatch.disconnect();
      indicatorWatch.disconnect();
      queueWatch.disconnect();
      noticeSize.disconnect();
      html.style.removeProperty('--u-note-size');
      toast.removeAttribute('tabindex');
      toast.removeAttribute('data-live');
      toast.removeAttribute('role');
      toast.removeAttribute('aria-live');
      dialogs.disconnect();
      watch.disconnect();
      room?.dispose();
      casino.toTap();
      home.remove();
      stage.remove();
      ui.remove();
      for (const attr of ['data-tavern','data-tavern-status','data-tavern-game','data-tavern-phone']) html.removeAttribute(attr);
      if (!xboss.card.hidden || !xboss.tab.hidden) xboss.place();
      // the 2D arena is on screen again: draw (and read the music) without waiting for the IntersectionObserver
      requestAnimationFrame(() => {
        arena.resize();
        arena.checkSeen();
      });
    },
  };
}
