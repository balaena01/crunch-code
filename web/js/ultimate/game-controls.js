// The economy, amount validation, confirmation and network locks remain in
// Casino. A mesh is bound to a specific live control, never to a guessed bet.
import * as T from '../../vendor/three/three.module.min.js';
import { fmtBig } from '../theme.js';
import { t } from '../i18n.js';
import { Piece, brass, iron, rubber, gold, teal, red, cream, ice, rose, inscription, words, upright } from './game-parts.js';

export const label = key => t('ult.'+key);
export const linesOf = node => node?.textContent?.trim() || '';
export const read = (node,selector) => linesOf(node.querySelector(selector));
export const link = (key,control,name=linesOf(control),point) =>
  control && !control.disabled ? {key,control,name,point} : null;

const enamel = {
  main:[0xf0992c,0xffcf76,'#ffce74','#25150b',gold],
  next:[0x25a9ae,0x60e9df,'#8dfff3','#042324',teal],
  dim:[0x31303c,0x604c41,'#202026','#ffe6b8',brass],
  off:[0x20212a,0x544b49,'#202026','#b2a797',iron],
  hot:[0x8f1a16,0xcd5e40,'#8c2016','#ffefca',red],
  ink:[0x14323c,0x195862,'#06282d','#9bffff',teal],
};

export function plaque(piece,pos,w,h,angle,lines,style={}) {
  const [x,y,z]=pos;
  const d=Math.min(.006,h*.105);
  const rot=[angle,0,0];
  const at=k=>[x,y-Math.sin(angle)*k,z+Math.cos(angle)*k];
  piece.box(at(-d*1.8),[w,h,d*4],style.rim || brass,rot);
  piece.box(at(-d*.68),[w-d,h-d,d*2],rubber,rot);
  const art=inscription(w,h,lines,style);
  piece.face(at(.51*d),w-d*1.55,h-d*1.55,rot,art,style.light ?? .8);
  return art;
}

export function keycap(kit,pos,w,h,angle,action,lines,style='dim') {
  const piece=new Piece();
  const [side,lip,bg,color,light]=enamel[action ? style : 'off'];
  const d=Math.min(.012,h*.18);
  piece.box([0,0,-d*1.4],[w,h,d*2],rubber);
  piece.box([0,0,-d*.86],[w-d*.38,h-d*.38,d*1.2],brass);
  piece.box([0,0,0],[w-d,h-d,d*1.35],[side,.32,.12]);
  piece.box([0,0,d*.6],[w-d*1.23,h-d*1.23,d*.24],[lip,.34,.15]);
  const ink=inscription(w,h,lines,{bg,color,scale:.91});
  piece.face([0,0,d*.74],w-d*1.4,h-d*1.4,[],ink,.72,d*.18);
  piece.box([0,h*.5-d*.51,d*.56],[w*.44,d*.18,d*.16],light);
  const obj=kit.add(piece,pos,[angle,0,0],action);
  if (action) obj.userData.travel=d*.48;
  return obj;
}

// A bank of keys can be attached to the angled front of the counter or the
// lower section of the machine. Offsets follow the panel normal.
export function bank(kit,[x,y,z],width,height,angle) {
  const at=(u,v,d=0)=>[x+u*width,y+v*height*Math.cos(angle)-d*Math.sin(angle),z+v*height*Math.sin(angle)+d*Math.cos(angle)];
  return {
    kit,width,height,angle,at,
    key(u,v,w,h,action,lines,style) {
      return keycap(kit,at(u,v),width*w,height*h,angle,action,lines,style);
    },
  };
}

export function pokerChip(piece,x,y,z,r,paint,rot=0,top=false) {
  const d=.178*r;
  piece.round([x,y,z],r,d,[paint,.48,.06],[0,rot,0]);
  for (let i=0;i<8;i++) {
    const a=rot+Math.PI*i/4;
    piece.put(new T.BoxGeometry(.15*r,d*1.04,.237*r),
      [x+.93*r*Math.cos(a),y,z-.93*r*Math.sin(a)],[0xffeacd,.55],[0,a,0]);
  }
  if (top) {
    piece.ring([x,y+d*.53,z],r*.74,r*.038,[0xffe4ac,.46],upright);
    piece.box([x,y+d*.57,z],[r*.56,r*.025,r*.56],brass,[0,rot+.79,0]);
  }
}

// Raised ceramic stake selectors have edge strips, an engraved centre,
// a visible selected ring and their own raycast area.
function chip(rack,u,v,width,height,button,i) {
  const piece=new Piece();
  const on=button.classList.contains('on');
  const w=rack.width*width, h=rack.height*height;
  const r=Math.min(w,h)*.449;
  const coin=button.disabled?0x524e54:[0x164e53,0x942d27,0x252b3c,0x783454][i%4];
  const [pct,amount]=linesOf(button).split(' · ');
  const thick=r*.16;
  piece.round([0,0,-thick],r*1.07,thick*1.7,iron,upright);
  piece.ring([0,0,-thick*.16],r*1.046,r*.052,on?teal:brass);
  piece.round([0,0,0],r,thick*1.54,[coin,.38,.18],upright);
  const art={w:192,h:192,draw(ctx,W,H) {
    ctx.fillStyle='#'+coin.toString(16);
    ctx.fillRect(0,0,W,H);
    ctx.translate(96,96);
    for (let j=0;j<12;j++) {
      ctx.fillStyle=j%3 ? '#fbe3bd':'#f9b959';
      ctx.fillRect(-10,-98,20,21);
      ctx.rotate(Math.PI/6);
    }
    ctx.strokeStyle=on?ice:'#ffd69d';
    ctx.lineWidth=3;
    ctx.beginPath(); ctx.arc(0,0,73,0,Math.PI*2); ctx.stroke();
    words(ctx,pct,0,-20,46,on?ice:cream,130,900);
    words(ctx,amount,0,26,31,button.disabled?'#c1b7ae':'#fffaec',120);
  }};
  piece.print(new T.CircleGeometry(r*.993,40),[0,0,thick*.8],[],art,.6);
  const action=link('chip-'+i,button);
  const obj=rack.kit.add(piece,rack.at(u,v,on?r*.17:0),[rack.angle,0,0],action);
  if (action) obj.userData.travel=r*.1;
  return obj;
}

export function stake(game,controls,rack) {
  const buttons=[...controls.querySelectorAll('.cz-buyin .chip')];
  const start=controls.querySelector('.cz-stake-row .main');
  const input=controls.querySelector('.cz-amount input');
  const what=read(controls,'.cz-lbl2');
  const amount=fmtBig(Math.floor(Number(input.value)));
  const amountText=what+'  '+amount+' Cr';
  buttons.forEach((b,i)=>chip(rack,(i+.5)/buttons.length-.5,.203,1/buttons.length-.012,.53,b,i));
  const edit=link('amount',()=>game.beginAmount(input),amountText+' · '+label('edit'));
  rack.key(-.247,-.282,.49,.415,edit,[amountText,label('edit')],'ink');
  const action=link('start',start);
  rack.key(.247,-.282,.484,.415,action,[[linesOf(start).split(' · ')[0],undefined,1.1],amount+' Cr'],'main');
}

// Only apply the edited value on OK. Enter on the number pad never sends
// a wager. The original input's listener validates and persists the choice.
export function keypad(game,rack) {
  const {value}=game.edit;
  const head=new Piece();
  const w=rack.width,h=rack.height;
  head.box([0,0,-.017],[w*1.03,h*1.03,.024],iron);
  head.box([0,0,-.006],[w*1.01,h*1.01,.007],brass);
  head.box([0,0,-.003],[w,h,.006],rubber);
  rack.kit.add(head,rack.at(0,0,-.009),[rack.angle,0,0]);
  const meter=new Piece();
  const display=value.length>17 ? fmtBig(Number(value))+'  ·  …'+value.slice(-6) : value||'0';
  plaque(meter,rack.at(0,.417,.004),.95*w,h*.157,rack.angle,[[display+'  Cr',ice]],{bg:'#02191c'});
  rack.kit.add(meter);
  for (const [i,ch] of Array.from('123456789c0x').entries()) {
    const name=ch==='c'?label('clear'):ch==='x'?label('erase'):ch;
    const action=link('digit-'+ch,()=>game.digit(ch),name);
    rack.key((i%3-1)*.321,.245-Math.floor(i/3)*.157,.305,.15,action,[ch==='x'?'⌫':ch==='c'?'C':ch],ch==='c'||ch==='x'?'ink':'dim');
  }
  for (const [i,key] of ['cancel','ok'].entries()) {
    rack.key((i-.5)*.48,-.394,.46,.156,link(key,()=>game.digit(key),label(key)),[label(key)],i?'next':'dim');
  }
}
