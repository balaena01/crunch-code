// Both card games are dealt on the same folding baize at the bar.
import { fmtBig } from '../theme.js';
import { t } from '../i18n.js';
import { Piece, gold, brass, rubber, iron, teal, cream, ice, rose, words, flat, inscription } from './game-parts.js';
import { bank, label, link, plaque, pokerChip, stake, keypad, keycap, linesOf, read } from './game-controls.js';
import { layCard } from './cards.js';
import { tableWidth, ease } from './motion.js';

const cloth = '#08483e', trim = '#debb76';
const brassPin = [0xd1a468,.22,.8];

function felt(game,w,places) {
  const art={w:896,h:640,draw(ctx,W,H) {
    const fill=ctx.createRadialGradient(W/2,H*.5,0,W/2,H*.5,W*.62);
    fill.addColorStop(0,'#176154'); fill.addColorStop(.62,cloth); fill.addColorStop(1,'#04201d');
    ctx.fillStyle=fill; ctx.fillRect(0,0,W,H);
    for (let i=0;i<W+H;i+=4) {
      ctx.strokeStyle=i%8?'#effbc609':'#041a2314';
      ctx.beginPath(); ctx.moveTo(0,i); ctx.lineTo(i,0); ctx.stroke();
    }
    ctx.strokeStyle=trim;
    ctx.strokeRect(13,13,W-26,H-26);
    ctx.strokeRect(18,18,W-36,H-36);
    ctx.save();
    ctx.translate(W/2,H/2);
    for (let i=0;i<32;i++) {
      ctx.rotate(Math.PI/16);
      ctx.strokeStyle=i%4?'#e6d09036':'#e6d09070';
      ctx.beginPath();ctx.moveTo(0,119);ctx.lineTo(0,i%4?130:147);ctx.lineTo(4,119);ctx.stroke();
    }
    for (const r of [92,104,114]) {
      ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke();
    }
    words(ctx,'♛',0,0,82,'#ddc48e88');
    ctx.restore();
    for (const {x,z,cw,ch,empty,angle} of places) {
      if (!empty) continue;
      ctx.save();
      ctx.scale(W/w,H/.525);
      ctx.translate(x+w/2,z);
      ctx.rotate(-angle);
      ctx.strokeStyle='#edce9275';
      ctx.lineWidth=.0014;
      ctx.setLineDash([.007,.004]);
      ctx.strokeRect(-cw/2,-ch/2,cw,ch);
      ctx.fillStyle='#00151840';
      ctx.fillRect(-cw/2,-ch/2,cw,ch);
      ctx.restore();
    }
  }};
  const b=new Piece();
  b.box([0,-.014,.35],[w+.011,.025,.702],rubber);
  b.box([0,-.005,.35],[w+.007,.009,.696],brass);
  b.face([0,0,.2625],w,.525,flat,art,.05);
  for (const s of [-1,1]) {
    b.box([s*(w*.5-.006),.004,.34],[.015,.015,.672],brass);
    for (const z of [.023,.184,.335,.48,.65]) b.round([s*(w*.5-.006),.013,z],.0037,.0015,brassPin);
    b.box([s*(w*.5-.015),.005,.245],[.002,.006,.46],teal);
    b.box([s*w*.387,.037,.018],[.035,.076,.024],iron);
  }
  b.box([0,.016,.588],[w-.016,.034,.201],iron,[.148,0,0]);
  b.box([0,.024,.684],[w,.025,.018],brass);
  b.box([0,.044,.686],[w*.962,.008,.006],rubber);
  b.box([0,.049,.686],[w*.913,.003,.003],gold);
  game.kit.add(b);
}

function markers(game,w,lines,shade) {
  const marker=new Piece();
  const plate=w*.79;
  plaque(marker,[-w*.073,.096,.037],plate,.086,-.565,lines,{color:shade});
  game.kit.add(marker);
  const rules=link('rules',()=>game.toggleHelp(),label('rules'));
  keycap(game.kit,[w*.402,.096,.037],w*.137,.086,-.565,rules,['?'],'ink');
}

function potStack(game,w,x,z,amount,bet,side,push) {
  if (!(amount>0)) return;
  const n=Math.min(17,2+Math.round(Math.log2(1+amount/Math.max(1,bet)*8)*1.57));
  const b=new Piece(),r=Math.min(.023,w*.034);
  const hues=[0x1c7782,0xaf2f29,0x161731];
  for (let i=0;i<n;i++) {
    const col=Math.floor(i/6);
    const outer=game.view==='double';
    pokerChip(b,outer?0:Math.sign(-x||1)*col*r*2.11,r*(.106+(i%6)*.189),
      outer?col*-r*2.11:col%2*r*.57,r,hues[col],i*.51,i%6===5||i===n-1);
  }
  const stack=game.kit.add(b,[x,0,z]);
  if (push) {
    game.kit.motion.push(ms=>{
      const k=ease((ms-game.dealt-push)/310);
      stack.position.z=z+(1-k)*side*.093;
      stack.position.x=x*(1+.155*(1-k));
      return k<1;
    });
  }
}

function playButtons(game,w) {
  const acts=[...game.controls.querySelectorAll('.cz-acts button')];
  const rack=bank(game.kit,[0,.056,.627],w*.941,.091,-1.21);
  if (!acts.length || game.locked) return;
  const round=game.casino.S?.holdem;
  const keys=game.view==='double'?['collect','double-again']:
    round.phase==='act'?['fold','call',...(round.raiseTo?['raise']:[]),'allin']:
    round.phase==='between'?['next','leave']:['new'];
  acts.forEach((b,i)=>{
    const name=linesOf(b), key=keys[i];
    const lines=name.split(/(?: → | · | )(?=\d)/);
    if (lines.length===1) lines[0]=[name,undefined,.7];
    const style=b.classList.contains('main')?'main':b.classList.contains('hot')?'hot':b.classList.contains('dim')?'dim':'ink';
    const width=Math.min(.49,1/acts.length);
    rack.key((i-(acts.length-1)/2)*width,0,width-.009,.95,link(key,b),lines,style);
  });
}

function coins(game,w) {
  const controls=game.controls;
  const alert=read(controls,'.cz-note');
  const balance=label('balance')+'  '+fmtBig(game.casino.econ.dopa)+' Cr';
  const rules=game.view==='double'?t('casino.double.rule'):read(controls,'.cz-rules li');
  const msg=new Piece();
  plaque(msg,[0,.03,.399],w*.883,.064,-.987,alert?[[alert,rose]]:[rules,[balance,ice]],{scale:.94});
  game.kit.add(msg);
  stake(game,controls,bank(game.kit,[0,.065,.566],w*.927,.218,-1.234));
}

function doubleUp(game,w,put,picker) {
  const d=game.casino.S?.double;
  const controls=game.controls;
  const live=d && !d.done;
  const pot=read(controls,'.cz-potbig b');
  const title=label('double');
  const after=read(controls,'.cz-msg');
  const status=game.locked?label('reveal'):d?after:label('host')+'   '+label('vs')+'   '+label('you');
  const color=game.locked?cream:d?.phase==='lost'?rose:ice;
  markers(game,w,[[title+'     '+read(controls,'.cz-head'),cream,.93],[status,color,.89]]);
  const b=new Piece();
  const width=Math.min(.152,w*.24);
  const height=width*1.36;
  for (const [i,name] of [d?.dealer,d?.card].entries()) {
    const x=(i-.5)*w*.445;
    const node=controls.querySelector(i?'.cz-dealer.you .cz-card':'.cz-dealer:not(.you) .cz-card');
    const won=!game.locked && (i?d?.phase==='won':d?.phase==='lost');
    const who=label(i?'you':'host');
    const z=picker ? .207:.232;
    const y=picker?z-height/2-.031:z-height/2-.042;
    b.face([x,.002,y],width*1.146,.041,flat,inscription(width,.041,[who],{bg:'#112b27',color:won?ice:cream,edge:won?ice:trim}),.58);
    put(name,x,z,width,height,i?-.055:.055,{node,won,flip:true,peek:i?0:null});
  }
  b.face([0,.002,picker ? .203:.238],.057,.034,flat,inscription(.057,.034,[label('vs')],{bg:cloth}),.21);
  if (!picker) {
    const streak=read(controls,'.cz-ladder .cz-count');
    const steps=[...controls.querySelectorAll('.cz-ladder > span:not(.cz-count)')].map(linesOf);
    const count=steps.length||1;
    const active=controls.querySelector('.cz-ladder .now');
    steps.forEach((s,i)=>{
      const marked=active?.textContent===s;
      b.face([(i-(count-1)/2)*w*.76/count,.005,.42],w*.72/count,.042,flat,
        inscription(w*.72/count,.042,[s],{bg:marked?'#eabb69':'#102a2b',color:marked?'#2e2017':'#c4a474'}),.69);
    });
    plaque(b,[0,.055,.525],w*.765,.077,-1.04,
      [[label('pot')+'   '+pot+' Cr',ice],[streak,cream,.86]]);
    if (live) for (const s of [-1,1]) potStack(game,w,s*w*.407,.286,Number(d.pot),d.bet,1,0);
  }
  game.kit.add(b);
}

function holdem(game,w,put,picker) {
  const h=game.casino.S?.holdem;
  const c=game.controls;
  const b=new Piece();
  const title=label('holdem');
  if (picker) {
    const blind=read(c,'.cz-meta');
    markers(game,w,[title,[read(c,'.cz-over')||blind,ice]]);
    const cw=Math.min(w*.192,.134);
    for (const i of [-1,1]) put(null,i*cw*.42,.197+(.005*i),cw,cw*1.42,-i*.187,{});
    for (const s of [-1,1]) potStack(game,w,s*w*.336,.253,11,2,s,0);
    return;
  }
  const info=read(c,'.cz-head')+'    '+read(c,'.cz-street .now');
  const result=h?.result;
  const done=!game.locked;
  const outcome=done?read(c,'.cz-msg'):label('cards');
  const color=done && result?.winner==='cpu'?rose:ice;
  markers(game,w,[[info,cream,.86],[outcome,color,.91]]);
  const cw=Math.min(w*.158,.096);
  const ch=cw*1.405;
  const handw=Math.min(.078,w*.149), handh=handw*1.414;
  for (let i=0;i<5;i++) {
    const name=h.board[i];
    const node=c.querySelector('.cz-slots').children[i];
    put(name,(i-2)*(cw+.009),.254,cw,ch,0,{empty:!name,node,won:done && node.classList.contains('best')});
  }
  const push=Number.parseFloat(c.querySelector('.cz-push')?.style.getPropertyValue('--push-at')||'0')*1000;
  for (const [n,who] of ['cpu','you'].entries()) {
    const sign=n?1:-1;
    const seat=c.querySelector('.cz-seat.'+who);
    const cards=[...seat.querySelectorAll('.cz-card:not(.cz-cover)')];
    const names=n?h.you:h.cpu || [null,null];
    const z=n ? .388:.118;
    const yourWin=done && result?.winner===who;
    for (let i=0;i<2;i++) {
      const node=cards[i];
      const x=(i-.5)*handw*1.072;
      const a=i ? .084:-.084;
      const won=done && node?.classList.contains('best');
      put(names[i],x,z,handw,handh,-a,{node,won,flip:node?.classList.contains('flip'),peek:n?i:null});
    }
    const handName=done?read(seat,'.cz-hand'):'';
    const whoName=label(n?'you':'host')+(h.button===who?'   ◉ D':'');
    const stats=game.locked && result ? '···' : [read(seat,'.cz-stack'),read(seat,'.cz-bet')].filter(Boolean).join('  ');
    const width=w*.295;
    const l=[whoName,stats];
    const a=n?-.99:-.89;
    plaque(b,[-w*.309,.038,z+(n ? .028:.012)],width,.078,a,l,{color:yourWin?ice:cream});
    const say=done?read(seat,'.cz-say'):'';
    const stack=game.locked && result?0:h.stacks[who];
    potStack(game,w,w*.393,z-.025,stack,h.buyIn/20,sign,
      game.locked && c.querySelector('.cz-push.'+who)?push+1:0);
    if (say || handName) plaque(b,[w*.317,.041,z+.06],w*.28,.041,-.888,[handName||say],{color:ice});
  }
  const pot=label('pot')+'   '+fmtBig(h.pot);
  const name=done && result?read(c,'.cz-result b'):title;
  // Work can pay out between hands or while a card is lifted. Update the
  // printed balance without resetting the deal, hit targets or animations.
  const {kit,casino}=game;
  let balance=casino.econ.dopa, next=0;
  const caption=()=>label('balance')+'   '+fmtBig(balance)+' Cr';
  const line=[caption(),cream,.78];
  const meter=plaque(b,[0,.051,.531],w*.885,.064,-1.08,[[pot+'     '+name,ice],line]);
  kit.motion.push(ms=>{
    if (balance===casino.econ.dopa || ms<next) return false;
    balance=casino.econ.dopa;
    const text=caption();
    if (line[0]===text) return false;
    line[0]=text;
    kit.repaint(meter);
    next=ms+400;
    return true;
  });
  game.kit.add(b);
}

export function cardsOnCounter(game) {
  const w=tableWidth(game.aspect);
  const places=[];
  const put=(name,x,z,cw,ch,angle,config)=>{
    places.push({x,z,cw,ch,angle,empty:config.empty});
    if (!config.empty) layCard(game,name,[x,.003+places.length*.00022,z],cw,ch,angle,config);
  };
  const picker=!!game.controls.querySelector('.cz-stake');
  if (game.view==='double') doubleUp(game,w,put,picker);
  else holdem(game,w,put,picker);
  felt(game,w,places);
  if (picker) coins(game,w);
  else playButtons(game,w);
  if (game.edit) {
    game.kit.targets.length=0;
    keypad(game,bank(game.kit,[0,.178,.433],Math.min(w*.79,.407),.426,-.99));
  } else if (game.help) {
    game.kit.targets.length=0;
    game.manual(bank(game.kit,[0,.173,.422],Math.min(w*.9,.488),.408,-.99));
  }
}
