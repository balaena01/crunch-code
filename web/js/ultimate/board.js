// The west wall uses the live session list. Only nearby sheets need meshes.
import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { STATES } from '../sessions.js';
import { sessionTags, tagText } from '../session-tags.js';
import { groupHue } from '../group-menu.js';
import { sections } from './session-groups.js';
import { board, quarter, framing } from './motion.js';
import { Objects3D, Piece, brass, iron, upright } from './game-parts.js';
import { BoardTitles } from './board-titles.js';

const state=key=>STATES[key] || STATES.idle;
const compare=(a,b)=>state(a.state).rank-state(b.state).rank || a.seq-b.seq;
const paper=[0xdaba8e,.83,0];
const fastener=[0x291e1b,.48,.5];
const seal=[0xc8472a,.24,.61];
const font='system-ui, "Yu Gothic UI", sans-serif';

// Size the physical sheets once for the close view (44px per target plus
// a 5px gap). Walking up to the wall must not rearrange the groups.
function layout(width,height) {
  const aspect=width/height;
  const span=framing(aspect,'board').lens*board.distance;
  const scale=height/span;
  const spanY=Math.min(1.12,Math.max(96,height-144)/scale);
  const rows=Math.max(2,Math.min(12,Math.floor((spanY*scale+5)/49)));
  const gap=5/scale;
  const w=Math.min(1.55,600/scale,span*aspect*.914-.036);
  const h=(spanY-gap*(rows-1))/rows;
  return {rows,w,h,gap,pixels:Math.round(w*scale),step:(h+gap)*scale};
}

// A dark file jacket for a group and a numbered, perforated slip for a
// session. The left pin sits outside the text even on the narrowest board.
function printLine(ctx,text,x,y,limit,overflow=Infinity) {
  const full=text.replace(/\s+/gu,' ').trim();
  const width=ctx.measureText(full).width;
  let line=full;
  if (width>limit) {
    const chars=Array.from(line);
    let lo=0,hi=chars.length;
    while (hi-lo>1) {
      const mid=(lo+hi)>>1;
      if (ctx.measureText(chars.slice(0,mid).join('')+'…').width<=limit) lo=mid;
      else hi=mid;
    }
    line=chars.slice(0,lo).join('')+'…';
    if (width-limit>overflow) return {full,line,width,x,y,limit,font:ctx.font,color:ctx.fillStyle};
  }
  ctx.fillText(line,x,y);
}

// Print the stamps in the fixed second line. Never shorten the title's
// scrolling track on a session slip, or let a preview scroll over a stamp.
function stampTags(ctx,tags,x,y,sub,budget) {
  if (!tags.length) return x;
  ctx.save();
  ctx.font='850 '+Math.round(sub*.91)+'px '+font;
  const pad=sub*.24,gap=sub*.22,half=sub*.59;
  const width=text=>ctx.measureText(text).width+2*pad+gap;
  const compact=tags.reduce((sum,tag)=>sum+width(tagText(tag)),0)>budget;
  for (const tag of tags) {
    const text=compact?tag.text:tagText(tag);
    const advance=width(text);
    if (advance>budget) break;
    const end=x+advance-gap;
    ctx.fillStyle=tag.paper;
    ctx.beginPath();
    ctx.moveTo(x+pad,y-half); ctx.lineTo(end,y-half); ctx.lineTo(end,y+half-pad);
    ctx.lineTo(end-pad,y+half); ctx.lineTo(x,y+half); ctx.lineTo(x,y-half+pad);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle=tag.ink;
    ctx.lineWidth=Math.max(1,sub*.035);
    ctx.stroke();
    ctx.fillStyle=tag.ink;
    ctx.fillText(text,x+pad,y);
    x+=advance;
    budget-=advance;
  }
  ctx.restore();
  return x;
}

function sheet(data,{w:width,h:height,pixels},scroll) {
  const w=960,h=Math.round(w*height/width);
  // Like the DOM labels, ignore up to two CSS pixels of overflow.
  const overflow=scroll ? 2*w/pixels : Infinity;
  return {w,h,draw(ctx,W,H) {
    const {group,current,color}=data;
    const ink=group?'#fcf8e8':'#14222a';
    const dye=ctx.createLinearGradient(0,0,W*.12,H);
    if (group) {
      dye.addColorStop(0,'#2e4853');
      dye.addColorStop(.65,'#122734');
      dye.addColorStop(1,'#0b1c25');
    } else {
      dye.addColorStop(0,'#cda979');
      dye.addColorStop(.25,'#fff5d4');
      dye.addColorStop(.94,'#f1dfb8');
      dye.addColorStop(1,'#d9bd8e');
    }
    ctx.fillStyle=dye;
    ctx.fillRect(0,0,W,H);
    ctx.fillStyle=group?'#c3eff909':'#5c311114';
    for (let i=0;i<155;i++) {
      const a=i*37.93;
      ctx.fillRect(W*(.5+.5*Math.sin(a*3)),H*(.5+.5*Math.cos(a)),2+i%7,1+i%2);
    }
    // Keep lettering readable when a phone is held sideways. On a short
    // screen the projected width can fall below 200 CSS pixels per slip.
    const size=Math.round(Math.min(Math.max(51,14*W/pixels),H*.38));
    const sub=Math.round(Math.min(Math.max(36,11*W/pixels),H*.284));
    const left=group?129:165;
    ctx.textBaseline='middle';
    if (group) {
      // The coloured edge and folder shape belong only to group jackets.
      ctx.fillStyle=color;
      ctx.fillRect(0,0,18,H);
      ctx.fillRect(18,0,165,6);
      ctx.fillStyle='#d5fafa22';
      ctx.fillRect(20,7,W-20,2);
      ctx.save();
      ctx.translate(84,H*.53);
      ctx.strokeStyle=color;
      ctx.lineWidth=6;
      ctx.lineJoin='round';
      ctx.beginPath();
      ctx.moveTo(-24,-21); ctx.lineTo(-4,-21); ctx.lineTo(5,-12); ctx.lineTo(25,-12);
      ctx.lineTo(25,18); ctx.lineTo(-24,18); ctx.closePath();
      ctx.moveTo(-24,-4); ctx.lineTo(25,-4);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle='#0311169e';
      ctx.fillRect(W-183,H*.24,107,H*.52);
      ctx.textAlign='center';
      ctx.fillStyle=color;
      ctx.font='800 '+size+'px '+font;
      ctx.fillText(String(data.count),W-130,H*.485,94);
      ctx.strokeStyle='#cbf9fb';
      ctx.lineWidth=5;
      ctx.beginPath();
      if (data.expanded) {
        ctx.moveTo(W-60,H*.5-8); ctx.lineTo(W-44,H*.5+8); ctx.lineTo(W-28,H*.5-8);
      } else {
        ctx.moveTo(W-52,H*.5-16); ctx.lineTo(W-36,H*.5); ctx.lineTo(W-52,H*.5+16);
      }
      ctx.stroke();
    } else {
      ctx.fillStyle=current?'#07424b':'#202f37';
      ctx.fillRect(0,0,144,H);
      ctx.textAlign='center';
      ctx.font='800 '+Math.min(Math.max(43,11*W/pixels),size)+'px '+font;
      ctx.fillStyle=current?'#89fffa':'#ffe9bc';
      ctx.fillText(data.code,75,H*.5,116);
      ctx.fillStyle='#45352292';
      for (let y=3;y<H;y+=16) ctx.fillRect(150,y,3,8);
      ctx.fillStyle='#b59260';
      ctx.beginPath();
      ctx.moveTo(W-27,H); ctx.lineTo(W-27,H-26); ctx.lineTo(W,H-26); ctx.fill();
      ctx.fillStyle='#263237';
      ctx.beginPath(); ctx.arc(left+10,H*.737,11,0,2*Math.PI); ctx.fill();
      ctx.fillStyle=data.badge;
      ctx.beginPath(); ctx.arc(left+10,H*.737,8,0,2*Math.PI); ctx.fill();
    }
    ctx.textAlign='left';
    ctx.fillStyle=ink;
    ctx.font='800 '+size+'px '+font;
    const space=W-left-(group?201:34);
    this.line=printLine(ctx,data.title,left,data.sub?H*.327:H*.49,space,group?Infinity:overflow);
    if (data.sub) {
      const start=left+(group?0:34);
      const x=stampTags(ctx,data.tags,start,H*.73,sub,left+space-start-sub*(group?5:3));
      const remaining=left+space-x;
      ctx.fillStyle=group?data.badge:'#283d47';
      ctx.font='700 '+sub+'px '+font;
      if (group && scroll && data.prefix) {
        // Leave the state and number pinned next to a scrolling preview.
        const prefixWidth=Math.min(ctx.measureText(data.prefix).width,remaining-sub*2);
        ctx.fillText(data.prefix,x,H*.73,prefixWidth);
        this.line=printLine(ctx,data.sub.slice(data.prefix.length),x+prefixWidth,H*.73,remaining-prefixWidth,overflow);
      } else printLine(ctx,data.sub,x,H*.73,remaining);
    }
    if (current) {
      ctx.strokeStyle='#64fff1';
      ctx.lineWidth=8;
      ctx.strokeRect(4,4,W-8,H-8);
    }
  }};
}

function note(data,{w,h},art) {
  const p=new Piece();
  p.box([.004,-.005,-.009],[w+.003,h+.002,.009],fastener);
  if (data.group) p.box([.006,-.004,-.005],[w,h,.005],paper,[0,0,.003]);
  p.box([0,0,0],[w,h,.008],paper);
  p.face([0,0,.0045],w,h,[],art,.64);
  const r=Math.min(w*.012,h*.085);
  const x=w*(data.group?-.465:-.428),y=data.group?0:h*.378;
  p.round([x,y,.007],r*1.2,.007,iron,upright);
  p.round([x,y,.012],r,.006,data.current?brass:seal,upright,r*.83);
  if (data.current) p.ring([x,y,.016],r,r*.28,[0x62efdf,0,0,2]);
  return p;
}

function groupCard(g,active,hasDraft) {
  const members=g.members;
  const current=members.find(s=>s.id===active);
  const priority=members.reduce((s,n)=>!s || compare(n,s)<0?n:s,null);
  const first=current && current.state===priority.state?current:priority;
  const important=first && first.state!=='idle'?state(first.state):null;
  const meta=first ? [important?.label,first.seq && '#'+first.seq].filter(Boolean).join(' · ') : '';
  const prefix=first?.title && meta ? meta+' · ' : '';
  const sub=first?.title ? prefix+first.title : meta;
  return {
    id:g.id,group:true,title:g.name,count:members.length,code:t('ult.count',{n:members.length}),
    color:'hsl('+groupHue(g.id)+',69%,72%)',current:!!current,sub,prefix,
    badge:important?.color || '#c1dbe0',tags:first?sessionTags(first,hasDraft(first.id)):[],
  };
}

function sessionCard(s,active,hasDraft) {
  const st=state(s.state);
  return {id:s.id,group:false,title:s.title || t('ses.bar.newAria'),code:s.seq?'#'+s.seq:'',
    current:s.id===active,sub:[st.label,s.folder].filter(Boolean).join(' · '),badge:st.color,
    tags:sessionTags(s,hasDraft(s.id))};
}

export class NoticeBoard {
  constructor({scene,moving,uniforms,defines,lightweight,redraw,hub,getSession,hasDraft=()=>false,focusSession,enter,controls,clear,phone}) {
    Object.assign(this,{redraw,hub,getSession,hasDraft,focusSession,enter,controls,clear,phone});
    this.bounds=new T.Vector2(board.y,1);
    const ink={...uniforms,boardBounds:{value:this.bounds}};
    this.titles=new BoardTitles(moving,ink);
    this.reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const wall=new T.Group();
    wall.position.set(board.x,board.y,board.z);
    wall.rotation.y=quarter;
    scene.add(wall);
    this.kit=new Objects3D(wall,ink,{...defines,BOARD_SLIPS:1},lightweight()?1024:2048,1024);
    this.keys=controls.querySelector('.ult-notes');
    this.selected=null;
    this.expanded=new Set();
    this.rows=[];
    this.offset=0;
    this.dirty=true;
    this.open=false;
    this.keydown=e=>this.navigate(e);
    this.keys.addEventListener('keydown',this.keydown);
  }
  resize(width,height) {
    this.width=width;
    this.height=height;
    this.dirty=true;
  }
  setView(view) {
    const open=view==='board';
    if (this.open===open) return;
    this.open=open;
    this.controls.hidden=!open;
    if (!open) {
      this.highlight(null);
      this.expanded.clear();
      this.selected=this.locate=this.expand=this.focusKey=null;
      this.offset=0;
    }
    this.dirty=true;
    if (open) this.focusKey??=this.rows[0]?.key;
    else this.sync();
  }
  invalidate() { this.dirty=true; }
  returnTo(session) {
    this.locate=session?.kind==='gm' ? null : session?.id;
    this.dirty=true;
  }
  card(key) {
    return this.kit.targets.find(o=>o.userData.action===key)?.userData.data;
  }
  select(key) {
    const data=this.card(key);
    if (!data || !this.clear()) return;
    if (!data.group) {
      const s=this.hub.get(data.id);
      if (s && !s.archived && s.kind!=='gm') this.focusSession(s.id);
      return;
    }
    if (data.id && !this.hub.group(data.id)) return;
    if (!this.open) this.enter();
    this.toggle(data.id);
  }
  toggle(id) {
    if (this.expanded.delete(id)) {
      if (this.selected===id) this.selected=[...this.expanded].pop()??null;
    } else {
      this.expanded.add(id);
      this.selected=this.expand=id;
    }
    this.focusKey='g:'+id;
    this.dirty=true;
    this.redraw();
  }
  back() {
    if (this.selected===null) return false;
    this.toggle(this.selected);
    return true;
  }
  // Keep offsets in rows. A resize preserves the same slip at the top.
  scrollBy(px) {
    if (!this.layout || !this.open) return;
    const next=Math.max(0,Math.min(this.limit,this.offset+px/this.layout.step));
    if (this.offset===next) return;
    this.offset=next;
    this.projectNext=true;
    this.redraw();
  }
  navigate(e) {
    if (!this.clear() || !this.open || e.altKey || e.ctrlKey || e.metaKey) return;
    const i=this.rows.findIndex(r=>r.key===e.target.dataset.key);
    if (i<0) return;
    const jump=this.layout.rows-1;
    const to={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:this.rows.length-1,PageDown:i+jump,PageUp:i-jump};
    if (!(e.key in to)) return;
    e.preventDefault();
    e.stopPropagation();
    const index=Math.max(0,Math.min(this.rows.length-1,to[e.key]));
    this.focusKey=this.rows[index].key;
    this.reveal(index);
    this.redraw();
  }
  reveal(i) {
    this.offset=Math.max(0,Math.min(this.limit,i,Math.max(this.offset,i+1-this.layout.rows)));
  }
  animate(ms,travelling) {
    const changing=!!this.unfold;
    if (this.unfold) {
      let moving=false;
      for (const obj of this.kit.targets) {
        const {delay,y}=obj.userData;
        if (delay==null) continue;
        const elapsed=ms-this.unfold.at-delay;
        const t=Math.max(0,Math.min(1,elapsed/235));
        const angle=-1.45*(1-t)**3;
        obj.visible=elapsed>=0;
        obj.rotation.x=angle;
        obj.position.y=y+this.layout.h*.5*(1-Math.cos(angle));
        obj.position.z=board.depth-this.layout.h*.5*Math.sin(angle);
        if (t<1) moving=true;
      }
      if (!moving) {
        this.unfold=null;
        delete this.controls.dataset.unfolding;
      }
    }
    if (changing) this.projectNext=true;
    this.titles.animate(ms,this.projectNext,travelling || changing);
    return changing;
  }
  highlight(key) {
    const item=key?.startsWith('note-')?this.kit.targets.find(o=>o.userData.action===key):null;
    if (this.hover===item) return;
    this.hover=item;
    this.kit.highlight(item);
    this.redraw();
  }
  // Reconcile identities separately from drawing. Preserve the top anchor
  // across live sorting, and the tapped jacket across expansion/collapse.
  rebuild() {
    const anchor=this.rows[Math.floor(this.offset)]?.key;
    const groups=sections(this.hub);
    const locate=this.locate && this.hub.get(this.locate);
    this.locate=null;
    if (locate && !locate.archived) {
      this.selected=this.hub.group(locate.group)?.id || '';
      this.expanded.add(this.selected);
      this.focusKey='s:'+locate.id;
    }
    for (const id of this.expanded) if (!groups.has(id)) this.expanded.delete(id);
    if (!this.expanded.has(this.selected)) this.selected=[...this.expanded].pop()??null;
    this.layout=layout(this.width,this.height);
    const {rows,h,gap}=this.layout;
    this.bounds.y=rows*(h+gap)/2;
    this.rows=[];
    for (const group of groups.values()) {
      const expanded=this.expanded.has(group.id);
      this.rows.push({key:'g:'+group.id,group,expanded});
      if (expanded) {
        for (const session of group.members.sort(compare)) {
          this.rows.push({key:'s:'+session.id,group,session});
        }
      }
    }
    this.limit=Math.max(0,this.rows.length-rows);
    const top=this.rows.findIndex(r=>r.key===anchor);
    if (top>=0 && this.open) this.offset=top+this.offset%1;
    this.offset=Math.min(this.offset,this.limit);
    if (this.focusKey) {
      const i=this.rows.findIndex(r=>r.key===this.focusKey);
      if (i>=0) {
        this.reveal(i);
        if (this.expand!=null && this.rows[i].group.members.length) this.reveal(i+1);
      }
    }
    const ui=this.controls,g=groups.get(this.selected);
    ui.dataset.level=g?'sessions':'groups';
    ui.style.setProperty('--file-color',g?'hsl('+groupHue(g.id)+',69%,72%)':'var(--u-aqua)');
    const book=ui.querySelector('.ult-book');
    book.querySelector('.ult-book-name').textContent=g?.name || '';
    book.querySelector('.ult-book-level').textContent=g?t('ult.sessions'):t('ult.groups');
    book.querySelector('.ult-book-count').textContent=String(g?g.members.length:groups.size);
    book.querySelector('button').hidden=!g?.id;
    if (g?.id) book.dataset.groupId=g.id;
    else delete book.dataset.groupId;
    this.dirty=false;
  }
  sync() {
    const scroll=this.open && this.phone.matches && !this.reduced.matches;
    const changed=this.dirty || scroll!==this.scroll;
    if (this.dirty) this.rebuild();
    const {rows,h,gap,step}=this.layout;
    const moved=this.drawn!==this.offset;
    if (!changed && !moved && !this.focusKey) return;
    this.scroll=scroll;
    this.drawn=this.offset;
    this.kit.group.position.y=this.offset*(h+gap);
    this.projectNext=true;
    const meter=this.controls.querySelector('.ult-scroll');
    meter.hidden=!this.limit;
    meter.style.height=rows*step+'px';
    meter.style.setProperty('--visible',100*rows/this.rows.length+'%');
    meter.style.setProperty('--offset',100*this.offset/this.rows.length+'%');
    // The spare rows let the wall move continuously without repacking
    // the texture on every pointer or trackpad event.
    const hadFocus=this.keys.contains(document.activeElement);
    if (changed || this.offset<this.start || this.offset+rows>this.end) this.renderWindow();
    let focus,first;
    for (const obj of this.kit.targets) {
      const {button,index}=obj.userData;
      const inside=index>=this.offset-.5 && index<this.offset+rows-.5;
      button.hidden=!inside;
      if (inside) first??=button;
      if (inside && button.dataset.key===this.focusKey) focus=button;
    }
    if (hadFocus && (!this.keys.contains(document.activeElement) || document.activeElement.hidden)) focus??=first;
    this.focusKey=null;
    if (this.open) focus?.focus({preventScroll:true});
    this.redraw();
  }
  renderWindow() {
    const {h,gap,rows}=this.layout;
    const active=this.getSession()?.id;
    const start=Math.max(0,Math.floor(this.offset)-3);
    const end=Math.min(this.rows.length,Math.ceil(this.offset)+rows+(this.open?3:0));
    const items=this.rows.slice(start,end).map(({session,group,expanded})=>{
      if (session) return sessionCard(session,active,this.hasDraft);
      const data=groupCard(group,active,this.hasDraft);
      data.expanded=expanded;
      if (expanded) {
        data.current=false;
        data.sub=group.members.length?'':t('ult.vacant');
        data.tags=[];
      }
      return data;
    });
    const signature=JSON.stringify([this.layout,start,items,this.scroll]);
    if (signature===this.last) return;
    this.last=signature;
    this.start=start;
    this.end=end;
    const focused=this.keys.contains(document.activeElement)?document.activeElement.dataset.key:null;
    if (!this.focusKey && focused && this.open) this.focusKey=focused;
    this.keys.replaceChildren();
    this.kit.reset();
    this.hover=null;
    let delay=0;
    for (const [i,data] of items.entries()) {
      const index=start+i;
      const row=this.rows[index];
      const key='note-'+index;
      const y=((rows-1)/2-index)*(h+gap);
      const angle=[.21,-.27,-.12,.24,.10,-.17][index%6]*gap;
      const art=sheet(data,this.layout,this.scroll);
      const fold=!this.reduced.matches && row.session && this.expand===row.group.id;
      const obj=this.kit.add(note(data,this.layout,art),[0,y,board.depth],[0,0,angle],
        {action:key,data,index,y,art,delay:fold?delay++*17:null});
      obj.layers.disable(1);
      const button=document.createElement('button');
      button.type='button';
      button.textContent=[data.title,data.code,...data.tags.map(tagText),data.sub].filter(Boolean).join(' · ');
      button.dataset.note=key;
      button.dataset.key=row.key;
      if (data.group) button.setAttribute('aria-expanded',String(data.expanded));
      if (data.id) button.dataset[data.group?'groupId':'sessionId']=data.id;
      if (data.current) button.setAttribute('aria-current','true');
      button.addEventListener('click',()=>this.select(key));
      button.addEventListener('focus',()=>this.highlight(key));
      button.addEventListener('blur',()=>this.highlight(null));
      obj.userData.button=button;
      this.keys.appendChild(button);
    }
    this.expand=null;
    this.unfold=delay?{at:performance.now()}:null;
    this.controls.toggleAttribute('data-unfolding',!!delay);
    this.kit.finish();
    this.titles.set(this.kit.targets,this.layout);
  }
  project(camera,moving) {
    if (!this.open || (!moving && !this.projectNext)) return;
    const p=new T.Vector3();
    for (const obj of this.kit.targets) {
      p.setFromMatrixPosition(obj.matrixWorld).project(camera);
      const b=obj.userData.button;
      b.style.left=(p.x*.5+.5)*100+'%';
      b.style.top=(.5-p.y*.5)*100+'%';
    }
    this.projectNext=moving;
  }
  dispose() {
    this.keys.removeEventListener('keydown',this.keydown);
    this.titles.dispose();
    this.kit.group.parent.removeFromParent();
    this.kit.dispose();
    this.keys.replaceChildren();
    this.controls.hidden=true;
  }
}
