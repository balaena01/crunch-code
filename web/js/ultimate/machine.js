// The mechanical bank beneath the drums changes with the run. Cartridges
// emerge in front of the reels. Their edges and sockets stay pickable.
import { fmtBig } from '../theme.js';
import { t } from '../i18n.js';
import { patchName, symName } from '../slot.js';
import { Piece, rubber, iron, brass, gold, teal, cream, ice, rose, words, wrap } from './game-parts.js';
import { label, link, plaque, bank, keycap, stake, keypad, linesOf, read } from './game-controls.js';
import { payLights } from './reels.js';
import { ease } from './motion.js';

const burgundy=[0x741e18,.33,.44];

function status(game,lines) {
  const b=new Piece();
  plaque(b,[-.025,.43,.208],.319,.053,0,lines,{scale:.93});
  game.kit.add(b);
  keycap(game.kit,[.16,.43,.208],.048,.049,0,link('rules',()=>game.toggleHelp(),label('rules')),['?'],'ink');
}

function strip(game,lines,y=.192,z=.218,height=.036) {
  const b=new Piece();
  plaque(b,[0,y,z],.357,height,-.1,lines,{light:.72});
  game.kit.add(b);
}

function nameOf(s) {
  return patchName(s.id)+(s.lv>1?'  '+label('level')+s.lv:'');
}

function cabinetActions(game) {
  const c=game.controls;
  const buttons=[...c.querySelectorAll('.cz-acts button')];
  const rack=bank(game.kit,[0,.073,.231],.361,.064,-.192);
  const l=buttons.length;
  for (const [i,b] of buttons.entries()) {
    const leave=b.classList.contains('sl-leave');
    const spin=b.classList.contains('sl-spin');
    const main=b.classList.contains('main');
    const key=leave?'leave':spin?'spin':b.classList.contains('sl-back')?'back':
      main?(c.querySelector('.sl-over')?'new':'next'):c.querySelector('.sl-swap')?'cancel':'reroll';
    const action=link(key,b);
    let width=1/l,u=(i+.5)*width-.5;
    if (l===2 && spin) { width=.63; u=-.182; }
    if (l===2 && leave) { width=.36; u=.32; }
    if (l===1) width=.68;
    const lines=linesOf(b).split(' · ');
    if (l===3 && lines.length===1) lines.splice(0,1,...lines[0].split(' '));
    const kind=b.classList.contains('hot')?'hot':main?'main':leave?'dim':'ink';
    rack.key(u,0,width-.019,.98,action,lines,kind);
    if (spin) game.lever=action;
  }
}

// A plug-in board with metal contacts, etched name, price and printed effect.
function cartridge(game,b,index,total) {
  const c=game.controls;
  const w=.348/total, width=Math.min(w-.008,.149),height=.168;
  const name=read(b,'.sl-otop b'),cost=read(b,'.sl-price'),fx=read(b,'.sl-fx');
  const level=[...b.querySelectorAll('.sl-lv')].map(linesOf).join(' ');
  const rarity=read(b,'.sl-rar');
  const color=b.disabled?'#8c8581':b.classList.contains('r-rare')?'#fcb0ff':b.classList.contains('r-uncommon')?ice:cream;
  const piece=new Piece();
  piece.box([0,0,-.01],[width+.007,height+.01,.023],rubber);
  piece.box([0,0,0],[width,height,.018],b.disabled?iron:brass);
  piece.box([0,0,.008],[width-.003,height-.003,.009],burgundy);
  const art={w:260,h:392,draw(ctx,W,H) {
    ctx.fillStyle=b.disabled?'#211f23':'#132126'; ctx.fillRect(0,0,W,H);
    ctx.fillStyle=b.disabled?'#3d3232':'#532227'; ctx.fillRect(5,4,W-10,104);
    ctx.strokeStyle=color; ctx.lineWidth=2; ctx.strokeRect(4,4,W-8,H-8);
    words(ctx,name,130,41,35,color,242,900);
    words(ctx,[rarity,level].filter(Boolean).join('  '),130,82,22,color,235,700);
    const lines=wrap(ctx,fx,27,230);
    const step=Math.min(35,188/lines.length);
    for (const [i,s] of lines.entries()) words(ctx,s,130,208+(i-(lines.length-1)/2)*step,step*.84,'#fff6da',236);
    ctx.fillStyle=color;ctx.fillRect(6,312,W-12,69);
    words(ctx,cost,130,344,32,'#231625',231,850);
  }};
  piece.face([0,0,.0127],width-.005,height-.012,[],art,.72);
  for (let j=0;j<8;j++) piece.box([(j-3.5)*width/10,-.084,.005],[.005,.012,.004],brass);
  piece.box([0,.084,.014],[.041,.003,.003],b.disabled?iron:teal);
  const obj=game.kit.add(piece,[(index-(total-1)/2)*w,.237,.233],[-.097,(1-index)*.035,0],link('offer-'+index,b,[name,fx,cost].join(' ')));
  if (c.querySelector('.sl-offers')) game.kit.motion.push(ms=>{
    const t=ease((ms-game.dealt-index*51)/320);
    obj.position.y=.237-.065*(1-t);
    obj.position.z=.233-.028*(1-t);
    obj.rotation.x=-.097-.26*(1-t);
    return t<1;
  });
}

function offers(game) {
  const c=game.controls, s=game.casino.slot.S;
  const list=[...c.querySelectorAll('.sl-offer')];
  const notes=[...c.querySelectorAll('.cz-msg')].map(linesOf);
  const inShop=!!c.querySelector('.sl-shop');
  const release=s.release;
  const top=inShop?read(c,'.sl-shopinfo > span'):read(c,'.cz-head');
  const change=release?.version ? notes[0] : '';
  status(game,[[top,ice],[change || notes.at(-1),cream,.91]]);
  const msg=change?notes.at(-1):inShop?read(c,'.cz-head'):s.version+'   '+fmtBig(s.quota)+' '+label('pt');
  strip(game,[[msg,cream]],.357,.22,.044);
  const b=new Piece();
  b.box([0,.231,.214],[.37,.19,.014],iron);
  b.box([0,.143,.236],[.37,.012,.038],brass);
  b.box([0,.138,.254],[.35,.004,.003],gold);
  game.kit.add(b);
  if (!list.length) strip(game,[read(c,'.sl-offers .cz-note')],.239,.231,.052);
  for (const [i,node] of list.entries()) cartridge(game,node,i,list.length);
  const inspect=c.querySelector('.sl-inspect');
  if (inspect) {
    // Press the ticket counter to examine the actual installed modules.
    keycap(game.kit,[0,.125,.236],.327,.035,-.14,link('inspect',inspect,inspect.getAttribute('aria-label')),
      [read(c,'.sl-shopinfo > b')+'    ·    '+linesOf(inspect)+'   ›'],'ink');
  }
  cabinetActions(game);
}

function replacement(game) {
  const c=game.controls;
  const list=[...c.querySelectorAll('.sl-owned li,.sl-swap .sl-patch')];
  const swap=!!c.querySelector('.sl-swap');
  const s=game.casino.slot.S;
  const b=new Piece();
  b.box([0,.26,.221],[.377,.298,.025],iron);
  b.box([0,.26,.232],[.362,.288,.01],brass);
  const chosen=read(c,'.sl-shopinfo > b')+'    ·    '+read(c,'.sl-shopinfo > span');
  status(game,swap?[[chosen,ice],[read(c,'.sl-incoming'),cream]]:
    [[read(c,'.cz-msg'),ice],read(c,'.cz-head')]);
  if (swap) plaque(b,[0,.385,.246],.35,.039,-.04,[[read(c,'.cz-msg'),cream]]);
  for (let i=0;i<5;i++) {
    const y=(swap ? .341:.366)-i*(swap ? .049:.055);
    const node=list[i];
    if (!node) {
      b.box([0,y,.239],[.346,.042,.006],rubber);
      continue;
    }
    const name=nameOf(s.patches[i]);
    const fx=read(node,'.sl-fx');
    if (swap) {
      keycap(game.kit,[0,y,.248],.34,.047,-.055,link('drop-'+i,node,name+' '+fx),[name,fx],'ink');
    } else plaque(b,[0,y,.25],.342,.05,-.068,[[name,ice],fx]);
  }
  game.kit.add(b);
  cabinetActions(game);
}

function run(game) {
  const slot=game.casino.slot, s=slot.S;
  const c=game.controls;
  const spinning=!!c.dataset.spin;
  const fav=s.fav?'   '+symName(s.fav)+(slot.removed(s.fav)?' ×':' +'+(slot.R.favoriteBonus||1)):'';
  const points=read(c,'.sl-ver')+'    '+read(c,'.sl-pt')+' '+read(c,'.sl-of')+fav;
  const sub=read(c,'.sl-info');
  status(game,[[points,ice,1.06],[sub,cream,.89]]);
  const b=new Piece();
  const pct=Math.max(0,Math.min(1,(slot.quota?.shown||0)/s.quota));
  if (pct) b.box([-.16*(1-pct),.403,.212],[.32*pct,.004,.002],teal);
  payLights(b,slot);
  game.kit.add(b);
  const summary=c.querySelector('.sl-total');
  const part=read(c,'.sl-pay:last-child');
  const total=spinning?part||linesOf(summary):[read(summary,'span'),read(summary,'b'),read(summary,'small')].filter(Boolean).join('  ');
  const explain=read(c,'.sl-tip');
  const note=explain || read(c,'.sl-left');
  const rack=bank(game.kit,[0,.149,.223],.355,.048,-.152);
  const held=[...c.querySelectorAll('.sl-patch')];
  held.forEach((node,i)=>{
    const active=node.getAttribute('aria-expanded')==='true';
    const lines=read(node,'.sl-name').split(' ');
    if (lines.length===1 && node.querySelector('i')) lines.push(read(node,'i'));
    const u=(i+.5)/held.length-.5;
    if (node.disabled || node.classList.contains('empty')) {
      const port=new Piece();
      port.box([0,0,0],[.063,.039,.008],brass);
      port.box([0,0,.004],[.058,.034,.004],rubber);
      for (let j=-2;j<=2;j++) port.box([j*.008,-.011,.006],[.004,.007,.002],iron);
      game.kit.add(port,rack.at(u,0),[rack.angle,0,0]);
    } else rack.key(u,0,.195,.98,link('patch-'+i,node,node.title),lines,active?'main':'ink');
  });
  const detail=link('total',summary);
  if (detail) keycap(game.kit,[0,.196,.223],.358,.047,-.097,detail,[total,[note,ice]],'dim');
  else strip(game,[[total,ice],[note,cream]],.196,.226,.045);
  cabinetActions(game);
  if (summary.getAttribute('aria-expanded')==='true') {
    const rows=[...c.querySelectorAll('.sl-pay')].map(linesOf);
    game.manual(bank(game.kit,[0,.255,.276],.333,.287,-.09),rows,detail);
  }
}

function finished(game) {
  const c=game.controls;
  status(game,[[read(c,'.cz-head'),ice],read(c,'.sl-best')]);
  const over=read(c,'.cz-over');
  const paid=read(c,'.cz-over b');
  const extra=read(c,'.sl-over .cz-msg > div:first-child:not(.cz-over)');
  strip(game,[[paid,ice],[over.slice(paid.length),cream],extra].filter(Boolean),.166,.235,.091);
  cabinetActions(game);
}

export function machineControls(game) {
  const c=game.controls;
  if (c.querySelector('.cz-stake')) {
    const amount=label('balance')+'   '+fmtBig(game.casino.econ.dopa)+' Cr';
    const warning=read(c,'.cz-note');
    status(game,[[amount,ice],[read(c,'.sl-favline'),cream,.9]]);
    const prior=read(c,'.cz-over');
    strip(game,[[warning||prior||label('slotHint'),warning?rose:cream]],.197,.228,.044);
    stake(game,c,bank(game.kit,[0,.107,.226],.352,.139,-.162));
  } else if (c.querySelector('.sl-run')) run(game);
  else if (c.querySelector('.sl-swap,.sl-owned')) replacement(game);
  else if (c.querySelector('.sl-over')) finished(game);
  else if (game.casino.slot.S) offers(game);
  if (game.edit) {
    game.kit.targets.length=0;
    keypad(game,bank(game.kit,[0,.235,.267],.269,.32,-.114));
  } else if (game.help) {
    game.manual(bank(game.kit,[0,.249,.282],.346,.314,-.089));
  }
}
