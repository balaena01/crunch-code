// Replay resolved moves locally. No wager, wallet update or lucky draw is
// required to inspect the different stages on the real WebGL renderer.
import assert from 'node:assert/strict';

export async function checkRewards({E,q,wait,action,mode,shot,heading,readyToPlay,press,phone,calm}) {
  await E(`(async()=>{
    const {Rewards}=await import('/js/ultimate/rewards.js');
    const {Games}=await import('/js/ultimate/games.js');
    const {CounterBell}=await import('/js/ultimate/tap.js');
    const move=Rewards.prototype.animate;
    const emit=Rewards.prototype.emit;
    const ring=Rewards.prototype.tap;
    const animate=CounterBell.prototype.animate;
    CounterBell.prototype.animate=function(...args) {
      window.meter=this;
      CounterBell.prototype.animate=animate;
      return animate.apply(this,args);
    };
    Rewards.prototype.tap=function(contact,camera,...args) {
      window.eye=camera;
      return ring.call(this,contact,camera,...args);
    };
    const view=Games.prototype.viewAt;
    Games.prototype.viewAt=function(...args) {
      window.casino=this.casino;
      return view.apply(this,args);
    };
    Rewards.prototype.emit=function(...args) {
      emit.apply(this,args);
      window.burst=this;
      window.born=this.particles[0].start;
      window.age=args[3]==='tap'?117:325;
      window.drawn=-1;
    };
    Rewards.prototype.animate=function(ms) {
      if (window.burst!==this) return move.call(this,ms);
      move.call(this,born+age);
      if (this.pop?.playState==='running') {
        this.pop.pause();
        this.pop.currentTime=age;
      }
      window.drawn=age;
    };
  })()`);
  const drawn=async (age,min)=>{
    await wait('window.drawn==='+age,'coins at '+age);
    assert(await E('burst.coins.count>='+min+' && burst.coins.count<='+(calm?14:phone?42:80)),'bounded particle count');
    assert(await E('burst.coins.instanceMatrix.array.every(Number.isFinite)'),'finite transforms');
    assert.equal(await E("document.querySelector('#ult-room canvas').getContext('webgl2').getError()"),0,'coin draw');
    assert.deepEqual(await E('glIssues'),[]);
    if (calm) assert(!await E('burst.stars.visible'),'no star flashes');
  };
  const score=async (label,kind,units)=>{
    await wait('window.burst?.score.dataset.kind==="'+kind+'" && !burst.score.hidden','result '+kind);
    await drawn(325,1);
    const value=await E('burst.amount.textContent');
    assert(value.endsWith(units) && (units===' Cr'||!value.includes('Cr')),'correct units for '+kind);
    assert(await E(`getComputedStyle(burst.amount).fontFamily.includes('DotGothic16') &&
      getComputedStyle(burst.score).pointerEvents==='none' && burst.score.getBoundingClientRect().left>=0`));
    await shot('reward-'+label);
  };
  await heading(0);
  const face=await E(`(()=>{const r=${q('#ult-room canvas')}.getBoundingClientRect();
    return {x:r.width/2,y:r.top+r.height*.36};})()`);
  await E(`document.addEventListener('click',()=>{
    const gain=document.querySelector('.ult-gain')?.getAnimations()[0];
    if (gain) { gain.pause();gain.currentTime=170; }
  },{once:true})`);
  await press(face);
  await drawn(117,1);
  assert(await E(`['.ult-gain','.ult-rush','.ult-cr','[data-action="tap"]'].every(sel=>
    getComputedStyle(document.querySelector(sel)).fontFamily.includes('DotGothic16'))`));
  await shot('reward-tap');
  await E('window.age=2300');
  await drawn(2300,0);
  assert(!await E('burst.active || burst.coins.visible || burst.stars.visible'));
  if (!phone) {
    await action('resume');
    await mode('log');
    await heading(0);
  }
  await action('tap');
  await drawn(117,1);
  assert(await E(`(()=>{const p=burst.particles[0].origin.clone().project(eye);
    return Math.abs(p.x)<1 && Math.abs(p.y)<1 && Math.abs(p.z)<1})()`),'bell shower starts on screen');
  await shot('reward-bell');
  // A long critical amount beside a multiplier is the widest common label.
  await E(`(()=>{
    burst.clear();
    const a=meter.arena,click=a.click;
    // Match the frozen coin frame. A slow GPU readback over CDP can take
    // longer than the one-second combo even when the critical hit is paused.
    const animate=meter.animate;
    meter.animate=function(ms,...args) {
      return animate.call(this,Math.min(ms,this.last+170),...args);
    };
    a.click=()=>{
      a.click=click;
      const prev=a.rush;
      a.rush={at:a.t,n:21,stage:2};
      meter.reward(157000,true);
      a.rush=prev;
      const gain=meter.gain.getAnimations()[0];
      gain.pause();
      gain.currentTime=170;
    };
  })()`);
  await press(phone?{x:face.x,y:face.y*1.27}:{x:face.x*1.65,y:face.y*1.67});
  await drawn(117,1);
  const critical=await E(`[meter.gain,meter.badge].map(el=>{
    const {left,top,right,bottom,width}=el.getBoundingClientRect();
    return {text:el.textContent,hidden:el.hidden,left,top,right,bottom,
      fits:width>0 && left>=0 && top>=0 && right<=innerWidth && bottom<=innerHeight};
  })`);
  await shot('reward-crit');
  await E('delete meter.animate');
  assert.equal(critical[0].text,'+157K Cr ★');
  assert(critical[1].text.includes('×2'),'critical combo '+critical[1].text);
  for (const label of critical) assert(label.fits,'critical label bounds '+JSON.stringify(label));
  await wait('meter.badge.hidden','combo fades on the live clock');
  if (!phone) {
    await action('back');
    await mode('desk');
    await heading(0);
  }
  for (const game of ['double','holdem','slot']) {
    await action(game);
    await mode(game);
    await wait(q('#ult-room[data-play="'+game+'"]:not([data-travelling])'),'camera '+game);
    await readyToPlay('amount');
    assert(!await E(q('.ult-gain')),'no tap caption over the game');
    const balance=await E('casino.econ.dopa');
    if (game==='double') {
      await E(`casino.flipFx({phase:'draw',round:1},1,false); casino.payFx(0,16)`);
      assert(!await E('burst.active'),'no award on a tie or zero payout');
      await E(`casino.S.double={id:'sample',step:1,bet:1000,pot:16000,round:4,phase:'won',dealer:'JD',card:'KS'};
        casino.pressed='double:double'; casino.renderDouble();casino.pressed=null;`);
      await readyToPlay('collect');
      await score('pot','pot',' Cr');
      assert.equal(await E('burst.title.textContent.replace(/ +/g," ")'),'POT ×16');
      await E('burst.clear();casino.renderDouble()');
      assert(!await E('burst.active'),'a redraw does not repeat the win');
    } else if (game==='holdem') {
      await E("casino.tableReward({game:'holdem',kind:'win',amount:450,times:1.7})");
      await score('hand','win','450');
      assert.equal(await E('burst.amount.textContent'),'+450');
    } else {
      // This fixture is still at the buy-in screen, before the score strip exists.
      await E(`casino.slot.summary=document.createElement('span');
        casino.slot.bigWin({phase:'spin',quota:1000},{total:280},[])`);
      await score('spin','points',' PT');
    }
    await E('burst.clear();casino.payFx(16000,16)');
    await score(game,'paid',' Cr');
    assert.equal(await E('burst.amount.textContent'),'16,000 Cr');
    assert.equal(await E('casino.econ.dopa'),balance,'display never awards money');
    await E('window.age=680');
    await drawn(680,calm?0:1);
    if (game==='double') await shot('reward-bounce');
    await action('back');
    await mode('desk');
    await heading(0);
    assert(await E('!burst.active && burst.score.hidden && !burst.coins.visible'),'clean exit');
  }
  console.log('ok   gold on paid taps, double, hand, spin and payouts, no repeated award');
}
