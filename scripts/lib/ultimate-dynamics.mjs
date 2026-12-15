import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coinCapacity, dynamics, grid } from '../../web/js/ultimate/dynamics.js';

export function testDynamics() {
  const bytes=readFileSync(new URL('../../web/assets/ultimate/dynamics.wasm',import.meta.url));
  const module=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module),[]);
  const api=new WebAssembly.Instance(module).exports;
  const sim=dynamics(api);
  const {pixels}=sim;
  assert.equal(pixels.length,grid[0]*grid[1]*grid[2]*4);
  assert.throws(()=>api.memory.grow(1),RangeError,'texture views must stay attached');
  const u={
    lamps:{value:{x:0,y:0,z:0,w:1}},sweep:{value:{x:-1,y:0,z:0}},
    flair:{value:{x:0,y:0,z:0,w:0}},hologram:{value:0},printing:{value:0},
  };
  assert(sim.update(0,false,u,false,0));
  assert(pixels.every((byte,i)=>byte===(i%4===3?255:0)),'no light without emitters');
  const energy=(channel,half)=>pixels.reduce((sum,byte,i)=>{
    const side=(i>>2)%grid[0]<grid[0]/2?0:1;
    return i%4===channel && (half==null || half===side) ? sum+byte*byte : sum;
  },0);
  u.lamps.value.x=1;
  assert(!sim.update(20,false,u,false,0));
  assert(sim.update(50,true,u,false,0));
  assert(energy(0,0)>energy(0,1) && energy(0,1)>0,'lamp illuminates both halves from the left');
  assert.equal(energy(2),0);
  u.sweep.value.x=1;
  assert(!sim.update(100,true,u,false,0));
  assert(sim.update(140,false,u,false,0));
  assert(energy(0,1)>energy(0,0),'reflections follow the lamp');
  u.lamps.value.x=0;
  u.printing.value=1;
  sim.update(200,false,u,false,0);
  assert(energy(2)>energy(0) && energy(0)>0,'cyan from the printer');
  u.printing.value=0;
  sim.update(300,false,u,true,1);
  assert(energy(0)>energy(2) && energy(2)>0,'gold from a payout');

  const coins=Array.from({length:coinCapacity},()=>({
    start:0,up:2,side:.1,forward:0,radius:.025,halfWidth:.35,
  }));
  const [felt,wood,free]=coins;
  wood.side=1.5;
  free.halfWidth=0;
  sim.simulate(coins,200);
  for (const p of coins) {
    assert(Math.abs(p.height-(2*.2-4.905*.2*.2))<1e-6);
    assert(Math.abs(p.travel-.2)<1e-6 && Number.isFinite(p.life));
  }
  // The lower wood surface rebounds later and reaches its peak at about 535 ms.
  sim.simulate(coins,535);
  assert(wood.life>felt.life && felt.life>free.life);
  assert(wood.height>felt.height && felt.height>free.height);
  assert(wood.travel>felt.travel && wood.travel<free.travel);
  const snapshot=coins.map(p=>({...p}));
  sim.simulate(coins,900);
  assert(Math.abs(felt.height+.016)<1e-6 && Math.abs(wood.height+.041)<1e-6);
  sim.simulate(coins,535);
  assert.deepEqual(coins,snapshot,'skipped frames do not change a bounce');
  console.log('ok   Wasm light grid, moving emitters, desktop and phone pacing, wood and felt bounces');
}
