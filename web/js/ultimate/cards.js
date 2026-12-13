// A two-sided playing card with a separate edge. The name is always the
// public card sent by the server. A hidden hand has no face texture.
import * as T from '../../vendor/three/three.module.min.js';
import { Piece, cream, flat, words } from './game-parts.js';
import { label, link } from './game-controls.js';
import { ease, quarter } from './motion.js';

const suits={S:'♠',H:'♥',C:'♣',D:'♦'};
const ink='#1a2330', red='#b51d24';

function border(ctx,w,h,color) {
  ctx.strokeStyle=color;
  ctx.lineWidth=3;
  ctx.strokeRect(10,10,w-20,h-20);
  ctx.lineWidth=1;
  ctx.strokeRect(15,15,w-30,h-30);
}

export const backPrint={w:228,h:320,draw(ctx,w,h) {
  ctx.fillStyle='#fae2ac'; ctx.fillRect(0,0,w,h);
  ctx.fillStyle='#782334'; ctx.fillRect(7,7,w-14,h-14);
  border(ctx,w,h,'#e3b16a');
  ctx.translate(w/2,h/2);
  ctx.strokeStyle='#eca467';
  for (let i=-20;i<=20;i++) {
    const y=i*16;
    for (const sign of [-1,1]) {
      ctx.beginPath();
      ctx.moveTo(-95,y+sign*95);
      ctx.lineTo(95,y-sign*95);
      ctx.stroke();
    }
  }
  ctx.fillStyle='#2f1d2b';
  ctx.beginPath();ctx.arc(0,0,68,0,Math.PI*2);ctx.fill();ctx.stroke();
  for (let i=0;i<16;i++) {
    ctx.fillStyle='#ffe0a1';
    ctx.fillRect(-2,-62,4,i%2?5:11);
    ctx.rotate(Math.PI/8);
  }
  words(ctx,'♛',0,-5,70,cream);
}};

export function facePrint(name) {
  if (!name) return backPrint;
  const suit=suits[name[1]], rank=name[0]==='T'?'10':name[0];
  const color=name[1]==='H'||name[1]==='D'?red:ink;
  return {w:228,h:320,draw(ctx,w,h) {
    const paper=ctx.createLinearGradient(0,0,w,h);
    paper.addColorStop(0,'#ffebc4'); paper.addColorStop(.48,'#fffbe9'); paper.addColorStop(1,'#f5d9a7');
    ctx.fillStyle=paper; ctx.fillRect(0,0,w,h);
    border(ctx,w,h,'#b08c53');
    for (let i=0;i<2;i++) {
      words(ctx,rank,49,53,61,color,57,850);
      words(ctx,suit,48,100,43,color,48);
      ctx.translate(w,h); ctx.rotate(Math.PI);
    }
    words(ctx,rank,w/2,h*.436,115,color,106,900);
    words(ctx,suit,w/2,h*.694,89,color,110);
  }};
}

export function cardShape(name,w,h,won=false) {
  const b=new Piece(), r=w*.06;
  // A beveled fibre edge keeps the two prints apart at a grazing angle.
  b.box([0,0,0],[w-.002,h-.002,.0015],won?[0xffb647,0,0,1.7]:[0xe2bf8a,.75]);
  b.face([0,0,.00082],w,h,[],facePrint(name),.49,r);
  b.face([0,0,-.00082],w,h,[0,Math.PI,0],backPrint,.49,r);
  if (won) {
    for (const side of [-1,1]) {
      b.box([side*w*.5,0,0],[.0026,h,.0022],[0xffc145,0,0,2.4]);
      b.box([0,side*h*.5,0],[w,.0026,.0022],[0xffc145,0,0,2.4]);
    }
  }
  return b;
}

// Flights start at the shoe in front of the dealer. Turns pivot on the
// long edge before settling. The release times are the same as the sounds.
export function layCard(game,name,pos,w,h,angle=0,{node,won=false,peek,flip=false,tilt=0}={}) {
  const kit=game.kit;
  const inspect=peek!=null && name && !game.locked;
  const action=inspect ? link('peek-'+peek,()=>game.lift(peek),label('cardPeek')+' '+name) : null;
  const obj=kit.add(cardShape(name,w,h,won),pos,flat,action);
  const turns=flip && !!name;
  const deal=node?.classList.contains('cz-in') && game.locked;
  const when=deal ? game.dealt+1000*(parseFloat(node.style.animationDelay)||0) : 0;
  const focus=new T.Quaternion().setFromEuler(new T.Euler(-.78,0,0));
  const start=new T.Quaternion(), turn=new T.Quaternion(), axis=new T.Vector3(0,1,0);
  const eye=new T.Vector3(), grip=new T.Vector3(0,.215,.453);
  function place(ms) {
    const k=deal ? ease((ms-when)/(turns?303:273)) : 1;
    const arc=Math.sin(k*Math.PI);
    const look=inspect ? game.raised(peek,ms) : 0;
    obj.visible=!!turns || k>0;
    const angleY=turns ? Math.PI*(1-k) : 0;
    start.setFromEuler(new T.Euler(-quarter+tilt+arc*(turns ? .12:.34),0,angle+(turns?0:(1-k)*.36)));
    obj.quaternion.copy(start).multiply(turn.setFromAxisAngle(axis,angleY));
    const [x,y,z]=pos;
    const sx=turns ? x : -.075;
    obj.position.set(sx+(x-sx)*k,y+arc*(turns?w*.65:.069)+(turns?0:.057*(1-k)),
      turns ? z : .039+(z-.039)*k);
    if (look>0) {
      obj.quaternion.slerp(focus,look);
      // A smaller hole card comes closer to the eye. Preserve the physical
      // card size throughout the lift so its moving shadow stays coherent.
      eye.copy(game.camera.position).sub(kit.group.position);
      obj.position.lerp(eye.lerp(grip,h/.25),look);
      obj.position.y+=.027*Math.sin(Math.PI*look);
    }
    return k<1 || look>0 && look<1;
  }
  place(performance.now());
  if (deal || inspect) kit.motion.push(place);
  return obj;
}
