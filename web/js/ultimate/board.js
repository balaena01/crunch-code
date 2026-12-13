// The west wall shows the same live list as the tabs. Only the sheets on
// the current page have geometry. No titles or previews leave the client.
import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { STATES } from '../sessions.js';
import { groupHue } from '../group-menu.js';
import { sections } from './session-groups.js';
import { board, quarter, framing } from './motion.js';
import { Objects3D, Piece, brass, iron, upright } from './game-parts.js';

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
  const cols=aspect<.89 || .862*scale<170 ? 1 : 2;
  const spanY=Math.min(1.12,Math.max(96,height-124)/scale);
  const rows=Math.max(2,Math.min(12,Math.floor((spanY*scale+5)/49)));
  const gap=5/scale;
  const w=Math.min(cols===1?1.78:.862,(span*aspect*.914)/cols-.036);
  const h=Math.min((spanY-gap*(rows-1))/rows,w*.27);
  return {cols,rows,capacity:cols*rows,w,h,gap,pixels:Math.round(w*scale)};
}

// A dark file jacket for a group and a numbered, perforated slip for a
// session. The left pin sits outside the text even on the narrowest board.
function printLine(ctx,text,x,y,limit) {
  let line=text.replace(/\s+/gu,' ').trim();
  if (ctx.measureText(line).width>limit) {
    const chars=Array.from(line);
    do { chars.pop(); line=chars.join('')+'…'; }
    while (chars.length && ctx.measureText(line).width>limit);
  }
  ctx.fillText(line,x,y);
}

function sheet(data,width,height,pixels) {
  const w=960,h=Math.round(w*height/width);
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
      ctx.moveTo(W-52,H*.5-16); ctx.lineTo(W-36,H*.5); ctx.lineTo(W-52,H*.5+16); ctx.stroke();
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
    printLine(ctx,data.title,left,data.sub?H*.327:H*.49,space);
    if (data.sub) {
      ctx.fillStyle=group?data.badge:'#283d47';
      ctx.font='700 '+sub+'px '+font;
      printLine(ctx,data.sub,left+(group?0:34),H*.73,space-(group?0:34));
    }
    if (current) {
      ctx.strokeStyle='#64fff1';
      ctx.lineWidth=8;
      ctx.strokeRect(4,4,W-8,H-8);
    }
  }};
}

function note(data,{w,h,pixels}) {
  const p=new Piece();
  p.box([.004,-.005,-.009],[w+.003,h+.002,.009],fastener);
  if (data.group) p.box([.006,-.004,-.005],[w,h,.005],paper,[0,0,.003]);
  p.box([0,0,0],[w,h,.008],paper);
  p.face([0,0,.0045],w,h,[],sheet(data,w,h,pixels),.64);
  const r=Math.min(w*.012,h*.085);
  const x=w*(data.group?-.465:-.428),y=data.group?0:h*.378;
  p.round([x,y,.007],r*1.2,.007,iron,upright);
  p.round([x,y,.012],r,.006,data.current?brass:seal,upright,r*.83);
  if (data.current) p.ring([x,y,.016],r,r*.28,[0x62efdf,0,0,2]);
  return p;
}

function groupCard(g,active) {
  const members=g.members;
  const current=members.find(s=>s.id===active);
  const priority=members.reduce((s,n)=>!s || compare(n,s)<0?n:s,null);
  const first=current && current.state===priority.state?current:priority;
  const important=first && first.state!=='idle'?state(first.state):null;
  const sub=first ? [important?.label,'#'+first.seq,first.title].filter(Boolean).join(' · ') : '';
  return {
    id:g.id,group:true,title:g.name,count:members.length,code:t('ult.count',{n:members.length}),
    color:'hsl('+groupHue(g.id)+',69%,72%)',current:!!current,sub,
    badge:important?.color || '#c1dbe0',
  };
}

function sessionCard(s,active) {
  const st=state(s.state);
  return {id:s.id,group:false,title:s.title || t('ses.bar.newAria'),code:'#'+s.seq,
    current:s.id===active,sub:[st.label,s.folder].filter(Boolean).join(' · '),badge:st.color};
}

export class NoticeBoard {
  constructor({scene,uniforms,defines,lightweight,redraw,hub,getSession,focusSession,enter,controls,clear}) {
    Object.assign(this,{redraw,hub,getSession,focusSession,enter,controls,clear});
    const wall=new T.Group();
    wall.position.set(board.x,board.y,board.z);
    wall.rotation.y=quarter;
    scene.add(wall);
    this.kit=new Objects3D(wall,uniforms,defines,lightweight()?1024:2048,1024);
    this.keys=controls.querySelector('.ult-notes');
    this.selected=null;
    this.page=0;
    this.parentPage=0;
    this.dirty=true;
    this.open=false;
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
      this.kit.group.position.x=0;
      this.slide=null;
      this.unfold=null;
      delete this.controls.dataset.unfolding;
      this.selected=null;
      this.locate=null;
      this.page=this.parentPage=0;
    }
    this.dirty=true;
    this.focusNext=open;
  }
  invalidate() { this.dirty=true; }
  // Resolve the live group and page after a resize or a change of state.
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
    if (data.group) {
      if (data.id && !this.hub.group(data.id)) return;
      this.parentPage=this.page;
      this.selected=data.id;
      this.page=0;
      this.expand=true;
      if (!this.open) this.enter();
      this.focusNext=this.dirty=true;
    } else {
      const s=this.hub.get(data.id);
      if (s && !s.archived && s.kind!=='gm' && (this.hub.group(s.group)?.id || '')===this.selected) {
        this.focusSession(s.id);
      }
    }
  }
  back() {
    if (this.selected===null) return false;
    this.selected=null;
    this.expand=false;
    this.page=this.parentPage;
    this.focusNext=this.dirty=true;
    return true;
  }
  turn(delta) {
    const next=this.page+delta;
    if (next<0 || next>=this.pages) return;
    this.page=next;
    this.settle(delta*this.layout.w*.26);
    this.focusNext=this.dirty=true;
  }
  // Keep the paper, pins and their focus targets together. Push back a
  // little at the ends of the list, and only build the newly visible page.
  preview(dx) {
    if (!dx) return this.settle(this.kit.group.position.x);
    const end=dx>0 ? !this.page : this.page===this.pages-1;
    this.slide=null;
    this.kit.group.position.x=Math.tanh(dx*3)*this.layout.w*(end?.055:.24);
    this.projectNext=true;
    this.redraw();
  }
  settle(x) {
    this.slide={x,at:performance.now()};
    this.redraw();
  }
  animate(ms) {
    if (!this.slide && !this.unfold) return false;
    if (this.slide) {
      const remaining=Math.max(0,Math.min(1,1-(ms-this.slide.at)/210));
      this.kit.group.position.x=this.slide.x*remaining**3;
      if (!remaining) this.slide=null;
    }
    if (this.unfold) {
      // Each slip pivots on its upper edge. Update the real meshes so
      // highlights, shadows and the projected keyboard targets follow.
      let moving=false;
      for (const obj of this.kit.targets) {
        const {row,y}=obj.userData;
        const elapsed=ms-this.unfold.at-row*17;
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
    this.projectNext=true;
    return true;
  }
  highlight(key) {
    const item=key?.startsWith('note-')?this.kit.targets.find(o=>o.userData.action===key):null;
    if (this.hover===item) return;
    this.hover=item;
    this.kit.highlight(item);
    this.redraw();
  }
  sync() {
    if (!this.dirty) return;
    this.dirty=false;
    const active=this.getSession()?.id;
    const groups=sections(this.hub);
    const locate=this.locate && this.hub.get(this.locate);
    this.locate=null;
    if (locate && !locate.archived) this.selected=this.hub.group(locate.group)?.id || '';
    if (this.selected!==null && !groups.has(this.selected)) this.selected=null;
    const g=groups.get(this.selected);
    const all=g?g.members.sort(compare):Array.from(groups.values());
    const nextLayout=layout(this.width,this.height);
    const {w,h,gap,cols,rows,capacity}=nextLayout;
    if (g) this.parentPage=Math.floor([...groups.keys()].indexOf(g.id)/capacity);
    // Keep the first visible item in view across a resize or rotation.
    if (g && locate) {
      this.page=Math.floor(all.findIndex(s=>s.id===locate.id)/capacity);
    } else if (this.layout && this.section===this.selected && this.layout.capacity!==capacity) {
      this.page=Math.floor(this.page*this.layout.capacity/capacity);
    }
    this.section=this.selected;
    this.layout=nextLayout;
    this.pages=Math.max(1,Math.ceil(all.length/capacity));
    this.page=Math.max(0,Math.min(this.page,this.pages-1));
    const items=all.slice(this.page*capacity,(this.page+1)*capacity)
      .map(item=>g?sessionCard(item,active):groupCard(item,active));
    const info=g?g.name:t('ult.groups');
    const signature=JSON.stringify([this.layout,this.selected,info,this.page,this.pages,all.length,items]);
    if (signature===this.last) {
      if (this.focusNext) {
        this.projectNext=true;
        (this.keys.querySelector('[aria-current]') || this.keys.firstElementChild)?.focus({preventScroll:true});
        this.focusNext=false;
      }
      return;
    }
    this.last=signature;
    const ui=this.controls;
    ui.dataset.level=g?'sessions':'groups';
    ui.style.setProperty('--file-color',g?'hsl('+groupHue(g.id)+',69%,72%)':'var(--u-aqua)');
    ui.toggleAttribute('data-unfolding',!!(g && this.expand && items.length));
    this.unfold=ui.hasAttribute('data-unfolding')?{at:performance.now()}:null;
    this.expand=false;
    const parent=ui.querySelector('[data-action="groups"]');
    parent.hidden=!g;
    const book=ui.querySelector('.ult-book');
    book.querySelector('.ult-book-name').textContent=info;
    book.querySelector('.ult-book-level').textContent=g?t('ult.sessions'):t('ult.groups');
    book.querySelector('.ult-book-count').textContent=String(all.length);
    book.querySelector('button').hidden=!g?.id;
    if (g?.id) book.dataset.groupId=g.id;
    else delete book.dataset.groupId;
    ui.querySelector('.ult-page').textContent=(this.page+1)+' / '+this.pages;
    ui.querySelector('.ult-pages').hidden=this.pages===1;
    ui.querySelector('[data-action="previous"]').disabled=this.page===0;
    ui.querySelector('[data-action="next"]').disabled=this.page===this.pages-1;
    const empty=ui.querySelector('.ult-empty');
    empty.textContent=g?.id?t('ult.vacant'):t('ult.noOpen');
    empty.hidden=!!items.length;
    const focused=this.keys.contains(document.activeElement)?document.activeElement.dataset.note:null;
    this.keys.replaceChildren();
    this.kit.reset();
    this.hover=null;
    let next=null;
    for (const [i,data] of items.entries()) {
      const col=i%cols,row=Math.floor(i/cols);
      const key='note-'+i;
      const x=(col-(Math.min(cols,items.length)-1)/2)*(w+.072);
      const y=((rows-1)/2-row)*(h+gap);
      const angle=[.21,-.27,-.12,.24,.10,-.17][i%6]*gap;
      const obj=this.kit.add(note(data,this.layout),[x,y,board.depth],[0,0,angle],{action:key,data,row,y});
      obj.layers.disable(1);
      const button=document.createElement('button');
      button.type='button';
      button.textContent=[data.title,data.code,data.sub].join(' · ');
      button.dataset.note=key;
      if (data.id) button.dataset[data.group?'groupId':'sessionId']=data.id;
      if (data.current) button.setAttribute('aria-current','true');
      button.addEventListener('click',()=>this.select(key));
      button.addEventListener('focus',()=>this.highlight(key));
      button.addEventListener('blur',()=>this.highlight(null));
      obj.userData.button=button;
      this.keys.appendChild(button);
      if (!next || (this.focusNext || locate ? data.current : key===focused)) next=button;
    }
    this.kit.finish();
    this.projectNext=true;
    if (this.open && (focused || this.focusNext)) (next || parent).focus({preventScroll:true});
    this.focusNext=false;
    this.redraw();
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
    this.kit.group.parent.removeFromParent();
    this.kit.dispose();
    this.keys.replaceChildren();
    this.controls.hidden=true;
  }
}
