// node scripts/ultimate-music-light-test.mjs
// Synthetic snapshots only. No media element, device, server or audio context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MusicLight } from '../web/js/ultimate/music-light.js';
import { dynamics } from '../web/js/ultimate/dynamics.js';
import { Shift } from '../web/js/ultimate/shift.js';

const note=Object.freeze({
  playing:true,active:true,track:1,bass:1,beat:1,level:1,bands:new Float32Array(32).fill(1),
});
const quiet=Object.freeze({...note,bass:0,beat:0,level:0});
const idle=new Shift();
let frame=note, reads=0;
const light=new MusicLight(()=>{ reads++; return frame; });
const level=light.value;
const sample=({ms=50,view='desk',lite=false,reduced=false,fx=0,lowFlash=false,shift=idle,busy=false}={})=>{
  light.update(ms,view,lite,reduced,{fx,lowFlash},shift,busy);
  assert.equal(light.value,level);
  assert(level.every(x=>x>=0 && x<=1));
  return Array.from(level);
};
const steady=options=>{
  light.reset();
  for (let i=0;i<30;i++) sample(options);
  return sample(options);
};
const show=levels=>levels.map(x=>x.toFixed(3)).join('/');
const off=[0,0];

for (const rate of [12,15,24,60]) {
  light.reset();
  const run=()=>sample({ms:1000/rate});
  for (let i=0;i<rate;i++) {
    frame=i<Math.round(rate*.2)?note:quiet;
    const prev=Array.from(level);
    run();
    if (!i) assert(level[0]>level[1] && level[0]<1,'close lights rise first');
    if (!frame.level) assert(level.every((x,j)=>x<=prev[j]),'no new impulse in silence');
  }
  assert.deepEqual(Array.from(level),off);
}

frame=note;
light.reset();
const attack=sample(), peak=sample();
frame={...note,bass:0};
const tail=sample();
assert(attack[0]>attack[1] && peak[0]>attack[0] && tail.every((v,i)=>v>0 && v<peak[i]));
assert(tail[0]/peak[0]<tail[1]/peak[1],'window decays more slowly');
frame={...quiet,track:2};
assert.deepEqual(sample(),off,'no previous tail on track change');
console.log('50 ms, 100 ms and release +50 ms (close/window)',...[attack,peak,tail].map(show));

for (const [name,end] of Object.entries({
  muted:{...note,active:false},stopped:{...note,playing:false},silent:{...note,level:0},
  treble:{...note,bass:0},noise:{...note,bass:.06},
})) {
  frame=note;
  steady();
  frame=end;
  let ms=0;
  while (level.some(Boolean) && ms<2200) {
    const prev=Array.from(level);
    sample();
    assert(level.every((x,i)=>x<=prev[i]));
    ms+=50;
  }
  assert.deepEqual(sample(),off,name);
  if (name==='muted' || name==='stopped' || name==='silent') assert(ms<=650);
  console.log(name,'returned to zero in',ms,'ms');
}

frame=note;
for (const option of [{reduced:true},{fx:2},{shift:{...idle,phase:'boss'}},
  ...['phone','board','slot','double','holdem','options','sessions','guild'].map(view=>({view}))]) {
  steady();
  const before=reads;
  assert.deepEqual(sample(option),off);
  assert.equal(reads,before,'no analysis request');
}
const full=steady(), phone=steady({lite:true}), lite=steady({fx:1}), soft=steady({lowFlash:true});
for (const [i,v] of full.entries()) assert(v>phone[i] && phone[i]>lite[i] && lite[i]>soft[i] && soft[i]>0);
for (const option of [{busy:true},...['signal','activity'].map(key=>({shift:{...idle,[key]:1}})),
  {shift:{...idle,events:{intensity:1}}}]) assert(steady(option).every(x=>x<.25));
assert.deepEqual(steady({view:'music'}),full);
frame={...note,beat:0};
assert.deepEqual(steady({lowFlash:true}),soft,'no beat accent with low flash');
const held=steady({view:'log'});
assert(held[0]<full[0] && held[1]===full[1]);
assert(held.every((x,i)=>Math.abs(sample()[i]-x)<.001),'constant bass does not invent beats');
assert(note.bands.every(x=>x===1));
console.log('full, phone, lite, low flash',...[full,phone,lite,soft].map(show));

const bytes=readFileSync(new URL('../web/assets/ultimate/dynamics.wasm',import.meta.url));
const api=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
const sim=dynamics(api);
const u={
  lamps:{value:{x:.035,y:.64,z:.84,w:.07}},sweep:{value:{x:1,y:0,z:0}},
  flair:{value:{x:0,y:0,z:0,w:0}},hologram:{value:0},printing:{value:0},musicLight:light,
};
const grid=(ms,phone=false,slot=false,win=0)=>{
  assert(sim.update(ms,phone,u,slot,win));
  return sim.pixels.slice();
};
const energy=g=>g.reduce((sum,x,i)=>sum+(i%4===3 ? 0 : x*x),0);
light.reset();
const base=grid(0);
frame=note;
steady();
assert.equal(sim.update(30,false,u,false,0),false);
const on=grid(50,true);
assert(energy(on)>energy(base));
assert.equal(sim.update(115,true,u,false,0),false);
const payout=grid(140,false,false,1), slot=grid(190,false,true);
level[0]=0;
assert.deepEqual(grid(240,false,false,1),payout,'leave the payout emitter in place');
assert.deepEqual(grid(290,false,true),slot,'leave the slot emitter in place');
const windowOnly=grid(340);
assert(energy(on)>energy(windowOnly) && energy(windowOnly)>energy(base));
frame=quiet;
for (let i=0;i<14;i++) sample();
assert.deepEqual(grid(1050),base,'identical Wasm field after silence');
console.log('Wasm grid energy (sum of squared RGB bytes)',...[base,windowOnly,on,sim.pixels].map(energy));
console.log('ok   room music lights, priority, comfort, timing, reflections and recovery');
