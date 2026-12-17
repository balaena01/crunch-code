// node scripts/ultimate-test.mjs [--browser] [--phone] [--flat] [--packed] [--full] [--layouts] [--english] [--orbit] [--shots]
// Add --games, --tap, --machine, --rounds, --calm or --cases for the physical game controls.
// --busy exercises both game views across work, typing and approval requests.
// --workshop exercises the character studio. --notices checks skill and rule overlays.
// --history checks switching sessions on a slow or interrupted connection.
// --arrival covers the loading screen, early exit and missing WebAssembly.
// The optional browser run uses the same disposable mock server as shot.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from '../web/vendor/three/three.module.min.js';
import { enqueue, framing, handoff, characterWidth, printer, ticketHeight, letter, travel, bearing, quarter, station, handle, machine, table, tableWidth } from '../web/js/ultimate/motion.js';
import { request, startServer } from './lib/testserver.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { findBrowser, launchBrowser } from './lib/cdp.mjs';
import { Piece } from '../web/js/ultimate/game-parts.js';
import { Games, leverTrack } from '../web/js/ultimate/games.js';
import { dragDelta, dragStart } from '../web/js/ultimate/look.js';
import { payLights } from '../web/js/ultimate/reels.js';
import { HostMotion, customNeck, eyelids, setCustomHead, touchesHost } from '../web/js/ultimate/host.js';
import { Shift } from '../web/js/ultimate/shift.js';
import { jobs,patterns } from '../web/js/ultimate/activity.js';
import { testEffects } from './lib/ultimate-effects.mjs';
import { testAwardRecipes,checkAwardNotices } from './lib/ultimate-awards.mjs';
import { testDynamics } from './lib/ultimate-dynamics.mjs';
import { Drinks } from '../web/js/ultimate/drinks.js';
import { CounterBell } from '../web/js/ultimate/tap.js';
import { Arena } from '../web/js/arena.js';

testEffects();
testAwardRecipes();
testDynamics();

// Stage six and overdrive are separate awards even though audio stops at five.
for (const track of ['combo','chain','battle']) {
  const bar=new Drinks(new T.Group(),{},{});
  bar.resize(1.6,false,false);
  const shapes=new Set();
  for (let stage=1;stage<=(track==='battle'?8:6);stage++) {
    const look=Math.min(6,stage);
    const recipe=bar.serve({track,stage,look},stage,true);
    const cup=bar.row.at(-1);
    assert.equal(cup.material.uniforms.finishTier.value,look);
    assert.equal(cup.material.uniforms.phase.value,Math.max(0,stage-6)/6);
    assert.equal(cup.geometry,bar.shapes.get(recipe.type));
    shapes.add(recipe.type);
    assert.equal(bar.row.length,stage);
  }
  assert.equal(shapes.size,4);
  bar.resize(390/844,true,true);
  for (const look of [4,0]) {
    bar.serve({track,stage:6,look},10,true);
    assert.equal(bar.row.at(-1).material.uniforms.finishTier.value,look);
  }
  assert.equal(bar.row.length,track==='battle'?10:8);
  bar.serve({rush:3},11,true);
  assert.equal(bar.row.at(-1).material.uniforms.finishTier.value,0);
  assert.equal(bar.row.at(-1).material.uniforms.phase.value,0);
  bar.result({scene:'clear',res:{cleared:true}},12,true);
  assert.equal(bar.row.length,0);
  bar.dispose();
}

// The wooden top spans z=.32 to 1.03. Check the actual feet, not just their centres.
for (const aspect of [1024/768,1.5,1459/880,16/9,390/844]) {
  const bar=new Drinks(new T.Group(),{},{});
  bar.resize(aspect,aspect<1,false);
  for (const type of [0,3,4,5]) {
    bar.serve(type?{rarity:type}:{rush:1},0,true);
    bar.update(1,true,false);
    const cup=bar.row.at(-1), p=cup.geometry.attributes.position;
    for (let i=0;i<p.count;i++) {
      if (p.getY(i)>.05) continue;
      const z=cup.position.z+p.getZ(i)*cup.scale.z;
      assert(z>=.32 && z<=1.03,'glass foot stays on the counter');
    }
  }
  bar.dispose();
}

// Probe the actual triangles under the foot, independently of the target calculation.
function onWood(bar,cup) {
  const pos=cup.position.clone();
  cup.geometry.computeBoundingBox();
  pos.y+=cup.geometry.boundingBox.min.y*cup.scale.y;
  assert(Math.abs(pos.y-.86)<1e-6,'foot rests directly on the walnut');
  const radius=.4*cup.scale.x;
  assert(pos.z-radius>.367 && pos.z+radius<.968);
  assert(pos.x-radius>printer.x+.13 || pos.z-radius>printer.z+.12,'clear of the ticket printer');
  assert(pos.x>-.46 || pos.z-radius>.68,'clear of the card stand');
  assert(pos.x+cup.scale.x*.52<.158 || pos.z+radius<.65,'clear of the bell');
  for (const trim of [.348,.364,.789,.798,.971])
    assert(Math.abs(pos.z-trim)>.335*cup.scale.x+.0025,'foot clear of brass inlay');
  for (const other of bar.row) {
    if (other===cup || !other.visible || other.position.y>.861) continue;
    assert(pos.distanceTo(other.position)>.9*Math.max(cup.scale.x,other.scale.x),'separate places and landings');
  }
}

// The front glass can cover the wax without touching the letter on the wood.
for (const [aspect,phone,log] of [[390/844,true,false],[1065/1054,false,false],[1459/880,false,true]]) {
  const sliding={value:0},seal={value:new T.Vector3()};
  const paid=[];
  const bar=new Drinks(new T.Group(),{sliding,seal},{tapBase:()=>2,countRush:()=>false,econ:{add:n=>paid.push(n)}});
  bar.resize(aspect,phone,phone);
  for (let i=0;i<bar.limit;i++) bar.serve(i%2?{rarity:3}:{rush:1},0,true);
  bar.update(1,true,false,log);
  const seats=bar.row.map(m=>m.position.clone());
  const eye=new T.Vector3(bar.front.x,bar.front.y,bar.front.z);
  const wax=new T.Vector3(-.08,.872,.705);
  const front=bar.row.filter(m=>m.position.z===seats[0].z);
  const distance=m=>Math.abs(m.position.x-eye.x-(wax.x-eye.x)*(eye.z-m.position.z)/(eye.z-wax.z));
  const blocker=front.sort((a,b)=>distance(a)-distance(b))[0];
  const ray=new T.Ray(eye,blocker.position.clone().add(new T.Vector3(0,.035,0)).sub(eye).normalize());
  const queue=[];
  enqueue(queue,'report',0);
  let fades=0;
  for (let i=158;i<=311;i++) {
    const action=handoff(queue,i/100);
    if (action.seal) seal.value.fromArray(action.seal);
    sliding.value=action.envelope?action.slide*(1-action.leave):0;
    const before=blocker.visible;
    bar.update(i/100,true,false,log);
    if (before && !blocker.visible) fades++;
    if (i===245) {
      assert(!blocker.visible && blocker.material.uniforms.clearance.value<=.01);
      assert.notEqual(bar.pick(ray),blocker.userData.action);
      assert(!bar.sip(blocker.userData.action,2.45));
      assert(front.some(m=>m.material.uniforms.clearance.value===1),'unrelated glasses remain opaque');
    }
  }
  assert.equal(fades,1,'no second blink while the letter leaves');
  assert(bar.row.every((m,i)=>m.visible && m.position.equals(seats[i])));
  assert.equal(bar.pick(ray),blocker.userData.action);
  sliding.value=1;
  seal.value.set(-.08,.866,.705);
  bar.update(4,true,false,log);
  assert.equal(bar.takeAll(4),bar.limit);
  assert(bar.flying.every(m=>m.material.uniforms.clearance.value===1));
  bar.serve({rush:1},4,true);
  sliding.value=0;
  bar.update(6,true,false,log);
  assert.deepEqual(paid,Array(bar.limit).fill(20));
  assert(bar.row.length===1 && bar.row[0].position.equals(seats[0]));
  bar.dispose();
}

// A place belongs to its cup until pickup. Order changes must not move a neighbour.
for (const [aspect,portrait,lite,columns] of [[1459/880,false,false,9],[1065/1054,false,false,8],[4/3,false,false,8],[1.7,false,true,8],[390/844,true,true,5],[.38,true,true,4]]) {
  const paid=[];
  const arena={t:1,rush:{n:0,at:-9,stage:0,best:0},countRush:Arena.prototype.countRush,
    tapBase:()=>2,econ:{add:n=>paid.push(n)}};
  const sliding={value:0}, seal={value:new T.Vector3(-.08,.866,.705)};
  const bar=new Drinks(new T.Group(),{sliding,seal},arena);
  bar.resize(aspect,portrait,lite);
  assert.equal(bar.limit,3*columns);
  const positions=new Map(),survivors=new Map();
  function stationary() {
    for (const [cup,{place,position}] of survivors) {
      assert(bar.row.includes(cup),'unpicked cup must stay on the counter');
      assert.equal(cup.userData.place,place,'same cup keeps its place');
      assert.equal(cup.position.distanceTo(position),0,'same cup keeps its coordinates');
    }
    for (const m of bar.row) {
      const place=m.userData.place;
      if (!survivors.has(m)) survivors.set(m,{place,position:m.position.clone()});
      if (!positions.has(place)) positions.set(place,m.position.clone());
      assert.equal(m.position.distanceTo(positions.get(place)),0,'fixed place '+place);
    }
    assert.equal(new Set(bar.row.map(m=>m.userData.place)).size,bar.row.length);
  }
  for (let i=0;i<bar.limit;i++) {
    bar.serve({rush:i%5+1},0,true);
    bar.update(1,true,false);
    stationary();
  }
  for (const log of portrait?[false]:[true,false]) {
    bar.update(1,true,false,log);
    assert.equal(bar.root.children.length,bar.pool.length+2,'only glasses and two particle meshes');
    const f=framing(aspect,log?'log':'desk',portrait);
    const eye=new T.Vector3(f.x,f.y,f.z);
    for (const m of bar.row) {
      onWood(bar,m);
      const aim=m.position.clone();
      aim.y+=m.scale.y*.55;
      assert.equal(bar.pick(new T.Ray(eye,aim.sub(eye).normalize())),m.userData.action,'each row is reachable');
    }
  }
  sliding.value=1;
  bar.update(1,true,false);
  assert(bar.row.some(m=>!m.visible) && bar.row.some(m=>m.visible),'clear just the path of the letter');
  sliding.value=0;
  bar.update(1,true,false);
  assert(bar.row.every(m=>m.visible));
  stationary();
  const middle=columns+Math.floor(columns/2);
  const holes=new Set();
  for (const place of [middle,0,bar.limit-1]) {
    const cup=bar.row.find(m=>m.userData.place===place);
    assert(bar.sip(cup.userData.action,2));
    survivors.delete(cup);
    holes.add(place);
    bar.update(2.01,true,false);
    stationary();
  }
  let now=2.02;
  while (holes.size) {
    bar.serve({rarity:4},now,false);
    const next=bar.row.at(-1);
    const place=next.userData.place;
    assert(holes.delete(place),'only an empty place can be refilled');
    assert(!bar.flying.includes(next));
    bar.update(now+.1,true,false);
    if (!next.userData.slide) assert(next.position.y>positions.get(place).y);
    else assert(next.position.x<positions.get(place).x);
    now+=.18;
  }
  bar.update(3.3,true,false);
  stationary();
  assert.equal(bar.flying.length,3);
  assert.equal(paid.length,0);
  bar.serve({rush:3},3.3,true);
  bar.update(3.9,true,false);
  stationary();
  assert.deepEqual(paid,[20,20,20,20]);
  const selected=bar.row.find(m=>m.userData.place===middle);
  assert(bar.sip(selected.userData.action,4));
  survivors.delete(selected);
  bar.update(5.6,true,false);
  stationary();
  bar.serve({rush:4},6,true);
  bar.update(6,true,false);
  assert.equal(bar.row.at(-1).userData.place,middle);
  stationary();
  bar.result({scene:'clear',res:{cleared:true}},7,false);
  assert.equal(bar.spray.material.uniforms.amount.value,bar.limit);
  assert(bar.spray.geometry.drawRange.count<=bar.spray.geometry.attributes.position.count);
  assert.equal(paid.length,5);
  bar.dispose();
}

for (const phone of [false,true]) {
  const hits=[];
  const paid=[];
  const parent=new T.Group(), arena={scene:'tool',sfx:{tavern:key=>hits.push(key)},
    countRush:Arena.prototype.countRush,t:2,rush:{n:0,at:-9,stage:0,best:0},
    tapBase:()=>2,econ:{add:(amount,source)=>paid.push([amount,source])}};
  const impacts=[];
  const bar=new Drinks(parent,{},arena,(_,target,ms)=>{if(ms!==null) impacts.push([target,ms]);});
  bar.resize(phone?.46:1.65,phone,phone);
  bar.serve({rush:1},0,false);
  bar.update(.1,true,false);
  const mug=bar.row[0], start=mug.position.x;
  bar.update(1,true,false);
  assert(start<0 && mug.position.x>0,'slide from the left to the right');
  const legend={rarity:4,id:'gold'};
  bar.serve(legend,1,false);
  bar.serve(legend,1,false);
  bar.serve({rarity:3,id:'purple'},1,false);
  bar.update(2,true,false);
  assert.equal(new Set(bar.row.map(m=>m.geometry)).size,3);
  assert.equal(bar.row.length,3,'one glass per reveal');
  const gold=bar.row[1];
  const ray=new T.Ray(new T.Vector3(gold.position.x,gold.position.y+gold.scale.y*.55,2),new T.Vector3(0,0,-1));
  bar.sip(bar.pick(ray),2);
  bar.sip(gold.userData.action,2.1);
  assert.equal(arena.rush.n,1,'count immediately and ignore a second hit on the same glass');
  bar.update(2.4,true,false);
  const fill=gold.material.uniforms.fill;
  assert(gold.rotation.x>0 && fill.value>0 && fill.value<.5);
  assert.equal(gold.scale.x,bar.places[1].size);
  const hand=gold.position.clone();
  bar.update(2.83,true,false);
  assert.equal(fill.value,0);
  assert(gold.visible && gold.rotation.x===0);
  bar.update(3.16,true,false);
  assert(gold.position.z<hand.z && gold.position.y>hand.y && !fill.value);
  assert.deepEqual(hits,['glassPickup']);
  assert(!bar.shards.visible);
  assert.deepEqual(paid,[],'no credit before landing');
  assert.deepEqual(impacts,[]);
  bar.update(3.47,true,false);
  assert.deepEqual(paid,[[20,'click']],'a double click pays once');
  assert(bar.shards.visible && !bar.spray.visible && !gold.visible);
  assert.deepEqual(hits,['glassPickup','glass']);
  assert.deepEqual(impacts,[[gold.userData.target,3470]]);
  bar.update(3.85,true,false);
  assert(!bar.shards.visible);
  assert.equal(bar.row.length,2);
  assert(!bar.row.includes(gold) && bar.row.includes(mug));
  while (bar.row.length<bar.limit) bar.serve({rarity:5,id:bar.row.length+1},3.9,false);
  bar.update(5.3,true,false);
  const flying=bar.row[0];
  bar.sip(flying.userData.action,5.3);
  bar.serve({rush:2},5.4,true);
  bar.update(6.4,true,false);
  assert(bar.flying.includes(flying) && !flying.material.uniforms.fill.value);
  assert.equal(bar.row.at(-1).userData.place,flying.userData.place);
  arena.scene='clear';
  for (const res of [{failed:true},{aborted:true}]) {
    arena.res=res;
    bar.result(arena,6.4,false);
    assert.equal(bar.row.length,phone?15:27);
    assert(!bar.spray.visible);
  }
  arena.res={cleared:true};
  bar.result(arena,6.4,false);
  bar.update(6.8,true,false);
  assert.equal(bar.spray.material.uniforms.amount.value,bar.limit);
  assert(bar.spray.geometry.drawRange.count<=3*(phone?228:480));
  assert.equal(paid.length,2,'CLEAR pays only the accepted throw');
  assert(!bar.shards.visible && hits.length===3);
  assert(!bar.row.length && bar.spray.visible);
  bar.serve({rush:2},7,true);
  bar.result(arena,7,false);
  bar.update(9,true,false);
  assert(bar.row.length===1 && !bar.spray.visible,'no second burst');
  for (const mode of ['hidden','quiet','view','stalled']) {
    bar.sip(bar.row[0].userData.action,9);
    if (mode==='view') bar.cancelThrows();
    if (mode!=='stalled') bar.update(10,mode!=='hidden',mode==='quiet');
    bar.update(mode==='stalled'?12:10.5,true,false);
    assert(!bar.row.length && !bar.shards.visible && hits.at(-1)==='glassPickup',mode);
    bar.serve({rush:2},9,true);
    bar.update(9,true,false);
  }
  bar.dispose();
  assert.equal(paid.length,6,'hidden, quiet, view and stalled settle without impact audio');
  assert.equal(hits.filter(key=>key==='glassPickup').length,6);
  assert(!parent.children.length);
  const again=new Drinks(parent,{},arena);
  again.resize(1.65,false,false);
  again.serve(legend,8,true);
  assert.equal(again.row.length,0,'no replay after re-entry');
  again.serve({rush:1},8,true);
  again.update(8,true,true);
  assert(again.row[0].position.x>0);
  again.result({scene:'clear',res:{cleared:true}},8,true);
  again.update(8.1,true,true);
  assert(!again.spray.visible && !again.row.length);
  again.dispose();
  assert.equal(impacts.length,1,'no coins on CLEAR, skips or replay');
  assert.equal(arena.rush.n,6,'only accepted throws count');
  assert.equal(paid.length,6,'re-entry and automatic shattering pay nothing');
}
{
  const paid=[];
  let base=3;
  const arena={tapBase:()=>base,econ:{add:(amount,source)=>paid.push([amount,source])},
    countRush:Arena.prototype.countRush,t:1,rush:{n:0,at:-9,stage:0,best:0}};
  const bar=new Drinks(new T.Group(),{},arena);
  bar.resize(1.6,false,false);
  for (const event of [{rush:1},{rarity:4,id:'rare'},...['combo','chain','battle'].map(track=>({track,stage:6,look:6})),{rush:2}])
    bar.serve(event,0,true);
  bar.update(1,true,false);
  for (const cup of [...bar.row]) bar.sip(cup.userData.action,1);
  base=5;
  bar.serve({rush:3},1.1,true);
  assert.deepEqual(paid,[],'new orders never interrupt flight');
  bar.resize(.46,true,true);
  assert.equal(bar.flying.length,6,'resize leaves pending throws separate');
  bar.update(1.2,true,false);
  bar.sip(bar.row.at(-1).userData.action,1.2);
  bar.dispose();
  bar.cancelThrows();
  assert.deepEqual(paid.map(([n])=>n).sort(),[30,30,30,30,30,30,50],'each accepted price survives disposal');
}
{
  const paid=[],steps=[];
  const a=Object.assign(Object.create(Arena.prototype),{
    t:1,rush:{n:0,at:-9,stage:0,best:0},reduceMotion:true,w:300,h:200,
    sfx:{tapHit(){}},pop(){},econ:{effect:()=>1,add:n=>paid.push(n)},
    celebrate(level,title,{drink}) { steps.push(level);bar.serve(drink,this.t,true); },
  });
  const bar=new Drinks(new T.Group(),{},a);
  bar.resize(.46,true,true);
  for(let i=0;i<3;i++) bar.serve({rush:1},0,true);
  bar.update(1,true,false);
  const tap=()=>a.tapStrike(0,0,false,a.tapBase()).amount;
  for(let i=0;i<5;i++) assert.equal(tap(),2);
  for(const cup of [...bar.row]) bar.sip(cup.userData.action,1);
  assert.deepEqual(steps,[1],'eighth hit serves once even when all three cups are in flight');
  assert.equal(a.rush.n,8);
  assert.equal(bar.row.length,1);
  assert.equal(bar.flying.length,3);
  assert.equal(bar.row.at(-1).userData.sip,null);
  assert.equal(tap(),3);
  bar.update(2.5,true,false);
  assert.deepEqual(paid,[20,20,20]);
  a.t+=1.01;
  bar.sip(bar.row[0].userData.action,a.t);
  assert.equal(a.rush.n,1);
  assert.equal(a.rush.stage,0);
  assert.equal(a.rush.best,9);
  bar.dispose();
}
// Only the HTML shortcut takes the old round. Both the ordinary strike and
// the extra hits may synchronously serve another round.
for (const phone of [false,true]) {
  const hits=[],paid=[],gains=[],steps=[];
  const a=Object.assign(Object.create(Arena.prototype),{
    t:1,w:300,h:200,c:{getBoundingClientRect:()=>({left:0,top:0})},
    rush:{n:0,stage:0,best:0,at:-5},reduceMotion:true,
    econ:{effect:()=>1,add:n=>paid.push(n)},
    pop(){},cancelHold(){},sfx:{tapHit(){},tavern:key=>hits.push(key)},
    celebrate(level,title,{drink}) {steps.push(level);bar.serve(drink,1,true);},
    click() {this.amount=this.tapStrike(0,0,false,this.tapBase()).amount;},
  });
  const bar=new Drinks(new T.Group(),{},a,n=>gains.push(n));
  bar.resize(phone?390/844:1.65,phone,phone);
  const bell=Object.assign(Object.create(CounterBell.prototype),{
    drinks:bar,arena:a,id:null,clear:()=>true,redraw(){},showRush(){},
  });
  const shortcut=()=>bell.strike('tap',null,true);
  shortcut();
  assert.equal(a.amount,2);
  assert.equal(a.rush.n,1);
  while(bar.row.length<bar.limit) bar.serve({rush:1},1,true);
  bar.update(1,true,false);
  const seated=bar.row.slice();
  bell.strike('tap',{});
  bell.strike();
  assert.equal(a.rush.n,3);
  bell.disabled=true;
  shortcut();
  bell.disabled=false;
  assert.equal(a.rush.n,3);
  assert.equal(bar.row.length,bar.limit);
  a.rush.n=7;
  shortcut();
  assert.equal(a.amount,3,'the bell earns the eighth hit before the glasses');
  assert.equal(a.rush.n,8+bar.limit);
  assert.equal(a.rush.best,a.rush.n);
  assert.deepEqual(steps,[1,2]);
  assert(bar.flying.every((m,i)=>seated[i]===m));
  assert.equal(bar.row.length,2);
  assert(bar.row.every(m=>!seated.includes(m)));
  assert.deepEqual(hits,['glassPickup']);
  const t=bell.down/1000;
  bar.update(t+.5,true,false);
  assert.equal(paid.length,0);
  bar.update(t+1.39,true,false);
  assert(seated.every(m=>m.position.y>m.userData.target.y));
  bar.update(t+1.45,true,false);
  for (const m of seated) {
    onWood(bar,m);
    assert(m.position.distanceTo(m.userData.target)<1e-6);
  }
  assert.equal(paid.length,0);
  bar.update(t+1.47,true,false);
  assert.deepEqual(hits,['glassPickup','glass']);
  assert.deepEqual(gains,[20*bar.limit]);
  assert.deepEqual(paid,Array(bar.limit).fill(20));
  const shards=bar.shards.material.uniforms;
  const bursts=shards.origins.value.filter((_,i)=>shards.ages.value[i]<.32);
  assert(bursts.length<=(phone?3:6));
  assert(bursts.every(p=>seated.some(m=>m.userData.target.equals(p))));
  if (phone) {
    assert.equal(seated.length,15);
    assert(bursts.some(p=>p.x<0) && bursts.some(p=>p.x>0),'shards on both sides of the nameplate');
  }
  const nextRound=bar.row.map(m=>m.position.clone());
  bar.update(t+2.6,true,false);
  assert(bar.row.every((m,i)=>m.position.equals(nextRound[i])));
  shortcut();
  shortcut();
  assert.equal(a.rush.n,12+bar.limit);
  assert.equal(bar.flying.length,2,'a second press cannot collect airborne cups');
  bar.update(bell.down/1000,true,true);
  bar.cancelThrows();
  assert.deepEqual(gains,[20*bar.limit,40]);
  assert.equal(paid.length,bar.limit+2);
  // One previous sip and one automatic overflow are already travelling.
  // The new shortcut must leave both alone, even before the next frame.
  a.t+=2;
  while (bar.row.length<bar.limit) bar.serve({rush:1},2,true);
  bar.update(3,true,false);
  bar.serve({rush:2},3,false);
  assert(bar.sip(bar.row[0].userData.action,3));
  const active=bar.flying.slice();
  shortcut();
  assert.equal(bar.flying.length,bar.limit+1);
  assert(active.every((m,i)=>bar.flying[i]===m && !m.userData.batch));
  assert.equal(a.rush.n,bar.limit+1);
  bar.result({scene:'clear',res:{cleared:true}},3.1,false);
  bar.cancelThrows();
  bar.update(6,true,false);
  assert.equal(paid.length,2*bar.limit+3,'CLEAR settles each flight once and no new servings');
  bar.dispose();
}

// Pick up both sliding and falling glasses before they reach their places.
for (const phone of [false,true]) {
  const aspect=phone?390/844:1459/880;
  const f=framing(aspect,'desk',phone);
  const bar=new Drinks(new T.Group(),{},{tapBase:()=>2,countRush:()=>false,econ:{add(){}}});
  bar.resize(aspect,phone,phone);
  const screenX=p=>(p.x-f.x)/(f.z-p.z);
  const targets=[];
  for (const [place,age] of [[0,.48],[1,.18],[1,.18]]) {
    while (bar.row.length<place) bar.serve({rush:1},0,true);
    bar.serve({rush:2},1,false);
    bar.update(1+age,true,false);
    const cup=bar.row.at(-1), start=cup.position.clone();
    assert(bar.sip(cup.userData.action,1+age));
    assert(cup.userData.from.equals(start));
    bar.update(1+age+.21,true,false);
    assert(cup.position.y>start.y && cup.position.z>start.z);
    assert(Math.abs(screenX(start)-screenX(cup.position))<1e-8);
    targets.push(cup.userData.target);
    bar.update(1+age+1.38,true,false);
    bar.update(1+age+1.47,true,false);
    assert(cup.visible,'show contact even when a frame skips over impact');
    onWood(bar,cup);
    bar.update(1+age+1.49,true,false);
    assert(!cup.visible && bar.shards.visible);
    bar.update(3,true,false);
  }
  assert(targets[1].distanceTo(targets[2])>.001,'repeat throws vary at the same place');
  bar.dispose();
}

// Every throw lands on the same counter, including after a refill or CLEAR.
for (const phone of [false,true]) {
  for (const direct of [false,true]) for (const rows of [1,2,3]) {
    const paid=[];
    const bar=new Drinks(new T.Group(),{},{tapBase:()=>2,countRush:()=>false,econ:{add:n=>paid.push(n)}});
    bar.resize(phone?390/844:1459/880,phone,phone);
    const fill=n=>{while(bar.row.length<n) bar.serve({rush:1},0,true);};
    const count=rows===3?bar.limit:(rows-1)*bar.columns+1;
    fill(count);
    bar.update(1,true,false);
    if (rows===3 && direct) {
      // Leave a hole between two neighbours on the back row.
      assert(bar.sip(bar.row.at(-2).userData.action,1));
    } else if (direct) assert(bar.sip(bar.row.at(-1).userData.action,1));
    else assert.equal(bar.takeAll(1),count);
    const survivors=bar.row.map(m=>[m,m.position.clone()]);
    const point=new T.Vector3();
    for (let frame=1;frame<=180;frame++) {
      const age=frame/60;
      bar.update(1+age,true,false);
      if (!direct && rows===3 && (frame<18 || (frame>72 && frame<87))) {
        // Sample the moving rim and foot against the printer housing.
        for (const m of bar.flying) {
          m.updateMatrix();
          const vertices=m.geometry.attributes.position;
          for (let v=0;v<vertices.count;v+=12) {
            point.fromBufferAttribute(vertices,v).applyMatrix4(m.matrix);
            assert(point.y>=.85999);
            assert(point.y>.984 || point.x>printer.x+.122 || point.x<printer.x-.122 ||
              point.z>printer.z+.12 || point.z<printer.z-.085,'throw clears printer');
          }
        }
      }
      if (frame===87) for (const m of bar.flying) {
        onWood(bar,m);
        assert(m.position.z<m.userData.from.z,'land behind the original place');
      }
      for (const [m,pos] of survivors) assert(m.position.equals(pos));
    }
    assert.equal(paid.length,direct?1:count);
    bar.dispose();
  }
  const bar=new Drinks(new T.Group(),{},{tapBase:()=>2,countRush:()=>false,econ:{add(){}}});
  bar.resize(phone?390/844:1459/880,phone,phone);
  bar.serve({rush:1},0,true);
  bar.update(1,true,false);
  bar.takeAll(1);
  for (let i=0;i<=bar.columns;i++) bar.serve({rush:1},1.2,false);
  bar.update(1.3,true,false);
  bar.update(2,true,false);
  bar.takeAll(2);
  for (const t of [2.45,3.45]) {
    bar.update(t,true,false);
    onWood(bar,bar.flying[0]);
  }
  bar.update(3.5,true,false);
  bar.serve({rush:1},3.51,true);
  bar.update(4,true,false);
  bar.result({scene:'clear',res:{cleared:true}},4,false);
  bar.update(4.1,true,false);
  assert(bar.spray.visible);
  bar.dispose();
}

// A full counter accepts new rewards without recycling a single seated cup.
for (const phone of [true,false]) {
  const hits=[], paid=[], impacts=[];
  const arena={t:1,rush:{n:0,at:-9,stage:0,best:0},countRush:Arena.prototype.countRush,
    sfx:{tavern:(key,p)=>hits.push([key,p])},tapBase:()=>3,econ:{add:n=>paid.push(n)}};
  const bar=new Drinks(new T.Group(),{},arena,(n,p,ms)=>impacts.push([n,p,ms]));
  const aspect=phone?390/844:1459/880;
  bar.resize(aspect,phone,phone);
  for(let i=0;i<bar.limit;i++) bar.serve({rush:1},0,true);
  bar.update(1,true,false);
  const seats=bar.row.map(m=>[m,m.position.clone(),m.userData.place]);
  assert(new Set(seats.slice(0,3).map(([,p])=>p.z)).size===3);
  for(const [m] of seats) {
    onWood(bar,m);
    assert.equal(m.scale.x,phone?.063:.078,'same physical size in every row');
  }
  const card={id:'overflow',rarity:5};
  bar.serve(card,1,false);
  bar.serve(card,1,false);
  bar.update(1.2,true,false);
  assert.equal(bar.flying.length,1);
  const drop=bar.flying[0], first=drop.position.clone();
  bar.update(1.46,true,false);
  onWood(bar,drop);
  assert(drop.position.y<first.y && drop.position.x===first.x && !drop.rotation.x);
  assert(!hits.length && !paid.length && !arena.rush.n);
  bar.update(1.48,true,false);
  assert.deepEqual(hits,[['glass',drop.userData.target]]);
  assert.deepEqual(impacts,[[30,drop.userData.target,1480]]);
  assert.deepEqual(paid,[30]);
  for(const [m,p,i] of seats) {
    assert.equal(bar.row[i],m);
    assert.equal(m.userData.place,i);
    assert(m.position.equals(p));
  }
  for(let i=0;i<30;i++) bar.serve({rush:1},2,false);
  assert(bar.flying.length<=(phone?3:6) && bar.pool.length<=bar.limit+(phone?4:7));
  assert.equal(arena.rush.n,0);
  const middle=bar.row[Math.floor(bar.limit/2)];
  assert(bar.sip(middle.userData.action,2.1));
  assert(!bar.sip(middle.userData.action,2.1));
  bar.serve({rush:2},2.15,false);
  const refill=bar.row.at(-1);
  assert.equal(refill.userData.place,middle.userData.place);
  bar.update(2.5,true,false);
  assert.equal(paid.reduce((a,b)=>a+b,0),31*30);
  assert.equal(bar.flying.length,1);
  assert.equal(arena.rush.n,1);
  assert.equal(hits.filter(([key])=>key==='glassPickup').length,1);
  assert.equal(hits.find(([key])=>key==='glassPickup')[1],middle.userData.from);
  bar.result({scene:'clear',res:{cleared:true}},2.6,false);
  bar.update(5,true,false);
  assert.equal(paid.reduce((a,b)=>a+b,0),32*30,'only accepted throws and overflow pay');
  bar.dispose();
  const again=new Drinks(new T.Group(),{},arena);
  again.resize(aspect,phone,phone);
  for (let i=0;i<130;i++) {
    again.serve({rarity:3,id:'other-'+i},6,true);
    again.result({scene:'clear',res:{cleared:true}},6,true);
  }
  again.serve(card,6,false);
  assert(!again.row.length && !again.flying.length);
  again.dispose();
}
console.log('ok   counter drinks, shared rush, impacts, picking, limits, clear, re-entry and reduced motion');

const phases=['idle','prefill','think','tool','write','workflow','party','swarm','boss','clear'];
{
  const task=new Shift();
  const u=Object.fromEntries(['lamps','sweep','motor','work'].map(key=>[key,{value:new T.Vector4()}]));
  let t=0;
  for (const scene of phases) {
    const a={scene,pf:{crunched:7,total:10},th:{nodes:[1,2,3,4]},focusCast:()=>true};
    for (let i=0;i<30;i++) task.update(t+=.05,a,false,-1,u);
    assert(Object.values(u).every(o=>o.value.toArray().every(Number.isFinite)));
    assert.equal(u.work.value.x>0,scene!=='idle','mapped ARENA scene '+scene);
    if (scene==='prefill') assert.equal(u.work.value.y,.7);
    if (scene==='think') assert.equal(u.work.value.y,.5);
    const angle=task.drive;
    task.update(t+=.05,a,true,-1,u);
    assert(task.drive>angle && u.motor.value.w<.5,'low flash limits peaks without pausing');
  }
  task.update(t+8,{scene:'clear'},false,-1,u);
  assert.equal(u.work.value.x,0,'return to the normal view after success');
}

for (const rate of [12,15,24,60]) {
  const motion=new HostMotion();
  const u={face:{value:new T.Vector4()},head:{value:new T.Vector3()},breath:{value:0}};
  const breaths=[],curls=[],turns=[],blinks=[];
  for (let step=0;step<rate*10;step++) {
    const t=step/rate;
    motion.pose(t,{action:{frame:0},seat:0,view:'desk',bellTime:-10},u);
    breaths.push(u.breath.value);
    turns.push(u.head.value.x);
    curls.push(u.head.value.z);
    blinks.push(eyelids(t));
  }
  const range=arr=>Math.max(...arr)-Math.min(...arr);
  assert(range(breaths)>.022 && range(curls)>.17 && range(turns)>.064);
  assert(blinks.filter(z=>z>.94).length>=3,'blinks survive skipped frames');
}

// Keep both extremes of the standing host and the playable tray in frame.
for (const aspect of [390/844, .75, 1, 1.49, 16/9]) {
  for (const game of ['holdem','double']) {
    const v=framing(aspect,game,aspect<=.9);
    const camera=new T.PerspectiveCamera(Math.atan(v.lens/2)*360/Math.PI,aspect,.04,24);
    camera.position.set(v.x,v.y,v.z);
    camera.rotation.set(v.pitch,-v.yaw,0,'YXZ');
    camera.updateMatrixWorld();
    const at=(x,y,z)=>new T.Vector3(table.x+x,y,z).project(camera);
    const top=at(.1,1.725,.219), chin=at(0,1.15,.219), sign=at(0,1.025,.33);
    assert(top.y<1 && top.y>chin.y && chin.y>sign.y+.1,'host clears the placard at '+aspect);
    for (const side of [-1,1]) {
      const corner=at(side*tableWidth(aspect)*.47,.899,.991);
      assert(Math.abs(corner.x)<1 && Math.abs(corner.y)<1,'front controls at '+aspect);
    }
  }
}

function checkLever(width,height) {
  const aspect=width/height;
  const view=framing(aspect,'slot',aspect<=.9);
  const camera=new T.PerspectiveCamera(Math.atan(view.lens/2)*360/Math.PI,aspect,.01,25);
  camera.position.set(view.x,view.y,view.z);
  camera.rotation.set(view.pitch,-view.yaw,0,'YXZ');
  camera.updateMatrixWorld();
  const slot=new T.Object3D();
  slot.position.set(machine.x,machine.y,machine.z);
  slot.rotation.y=-quarter;
  slot.scale.setScalar(machine.scale);
  slot.updateMatrixWorld();
  const path=leverTrack(slot,camera,height);
  assert(path.at(-1)>60 && path.every((v,i)=>!i || v>path[i-1]),'usable lever travel');
  const point=new T.Vector3();
  const visible=(x,y,z)=>{
    point.set(x,y,z).applyMatrix4(slot.matrixWorld).project(camera);
    assert(Math.abs(point.x)<1 && Math.abs(point.y)<1,'whole grip and controls at '+width+'x'+height);
  };
  visible(-.206,.073,.236);
  visible(-.207,.62,.112);
  for (let i=0;i<=32;i++) {
    const angle=handle.angle*i/32;
    const y=handle.y+handle.length*Math.cos(angle),z=handle.z+handle.length*Math.sin(angle);
    visible(handle.x+handle.rim,y,z);
    visible(handle.x,y+handle.rim,z);
  }
  return path;
}
for (const [w,h] of [[320,568],[360,800],[768,1024],[900,960],[844,390],[1024,768],[1440,900]]) checkLever(w,h);
const phonePath=checkLever(390,844);

// A phone can deliver the last position only on pointerup. A returned
// handle and a cancelled gesture must never spend a spin.
const grip=dragStart({pointerType:'touch',pointerId:2,screenX:373,screenY:413,clientX:355,clientY:306});
assert.deepEqual(dragDelta(grip,{type:'pointermove',screenX:384,screenY:611,clientX:183,clientY:252}),{dx:11,dy:198});
assert.deepEqual(dragDelta(grip,{type:'pointerup',clientX:366,clientY:504}),{dx:11,dy:198});
function pullResult(moves,end) {
  let spins=0;
  const arm={userData:{}};
  const g=Object.assign(Object.create(Games.prototype),{
    arm, view:'slot', armAngle:0,
    canvas:{clientHeight:844,hasPointerCapture:()=>false},
    press:{id:2,obj:arm,x:355,y:306,path:phonePath},
    use:()=>spins++,highlight:()=>{},redraw:()=>{},
  });
  const event=y=>({pointerId:2,clientX:355,clientY:y});
  for (const y of moves) g.move(event(y));
  if (end==null) g.release();
  g.up(event(end??493));
  g.up(event(493));
  return spins;
}
assert.equal(pullResult([],305),1,'tap the knob');
assert.equal(pullResult([],493),1,'fast pull without intermediate samples');
assert.equal(pullResult([329,358],492),1,'measure through release');
assert.equal(pullResult([420,460],306),0,'return handle to cancel');
assert.equal(pullResult([420,460],null),0,'lost capture');
assert.equal(pullResult([262],212),0,'pushing up does not spin');

// A win draws a live wire on the glass. Even a single NaN vertex can
// invalidate the entire lamp geometry and its raycast bounds.
for (const [kind,cells] of [['diag',[0,6,12]],['block',[0,1,5,6]],['line',[0,5,10]]]) {
  const lamps=new Piece();
  payLights(lamps,{
    S:{last:{pays:[{kind,cells}]}},cells:[],
    payOrder:last=>last.pays,pays:{querySelectorAll:()=>[{}]},
  });
  assert(lamps.indices.length>0 && lamps.positions.every(Number.isFinite),'wire '+kind);
  assert(lamps.normals.every(Number.isFinite),'wire normals '+kind);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const data = fs.readFileSync(path.join(root, 'web/assets/ultimate/irradiance.bin'));
assert.equal(data.length, 32*14*32*4);
assert(data.every((v,i) => (i%4 !== 3 || v === 255)));
assert(new Set(data).size > 25);
const relief = fs.readFileSync(path.join(root, 'web/assets/ultimate/kujira-relief.bin'));
assert.equal(relief.length,384*256*4);
{
  const uniforms={
    relief:{value:{image:{width:384,height:256,data:relief}}},
    head:{value:new T.Vector3()},face:{value:new T.Vector4(0,0,0,0)},breath:{value:0},frame:{value:0},
  };
  const hit=(x,y)=>touchesHost({x,y},uniforms);
  assert(hit(0,1.41) && hit(.23,.947) && hit(-.23,.947),'face and both sleeves');
  assert(!hit(.145,1.67) && !hit(-.27,1.22) && !hit(0,.7),'empty space, window and counter');
  assert(!hit(.396,.92),'ignore the hand in the neighboring atlas frame');
}
// Mark only the eye and jaw on each synthetic relief. Undo the same lean,
// tilt and breathing used to project those points, including the take pose.
for (const [frame,eye,chin] of [[0,240,310],[1,258,330],[2,194,237]]) {
  const data=new Uint8Array(384*256*4);
  const u={customHost:{value:true},customHead:{value:new T.Matrix4()},frame:{value:frame},
    relief:{value:{image:{width:384,height:256,data}}},breath:{value:.011},
    head:{value:new T.Vector3(.066,-.016,0)},face:{value:new T.Vector4(-1,.62,0,.011)}};
  setCustomHead(u);
  const actor=new T.Matrix4().makeRotationFromEuler(new T.Euler(frame?.085:0,0,frame===1?.052:0));
  actor.setPosition(frame===1?-.045:0,.85,0);
  const origin=new T.Vector3(0,1.208,1.98);
  const at=(x,y)=>new T.Vector3(x*1.7/1024,(512-y)*1.7/1024,0).applyMatrix4(u.customHead.value).applyMatrix4(actor);
  const hit=p=>{
    const ray=new T.Ray(origin.clone(),p.clone().sub(origin).normalize());
    const front=ray.intersectPlane(new T.Plane(new T.Vector3(0,0,1),0),new T.Vector3());
    return touchesHost(front,u,ray.applyMatrix4(actor.clone().invert()));
  };
  assert(chin+12<customNeck.rigid,'one mesh row clear below the jaw');
  for (const [x,y] of [[-42,eye],[2,chin]]) {
    const col=frame*128+Math.floor((256+x)/4), row=Math.floor((1024-y)/4);
    data[4*(row*384+col)+2]=255;
    assert(hit(at(x,y)) && !hit(at(x+10,y)),'moving face follows the relief');
  }
  const distance=at(-42,eye).distanceTo(at(2,chin));
  assert(Math.abs(distance-Math.hypot(44,eye-chin)*1.7/1024)<1e-6,'rigid jaw');
}
function surface(x,y) {
  const at = 4*((255-Math.floor(y/4))*384+Math.floor(x/4));
  return relief.subarray(at,at+4);
}
for (const [x,y] of [[269,179],[750,195],[1251,179]]) {
  assert(surface(x-40,y)[0] < 122 && surface(x+40,y)[0] > 134,'cheeks face opposite directions');
  assert(surface(x,y)[2] > 80,'face depth');
}
assert(surface(511,431)[2] > surface(790,431)[2],'ticket in front of coat');
assert(surface(1257,454)[2] > surface(1257,330)[2],'report in front of coat');
const queue = [];
enqueue(queue, 'ticket', 100);
enqueue(queue, 'report', 100.01);
assert(handoff(queue,100.3).paper);
const contact = handoff(queue,100.96);
assert(contact.paper && contact.frame === 1 && contact.feed === 1);
assert.deepEqual(contact.grip,[printer.x,printer.y+ticketHeight,printer.z]);
const grasp = handoff(queue,101);
assert(!grasp.paper);
assert.deepEqual(grasp.grip,contact.grip,'no slip movement before contact');
for (let i=60; i<175; ++i) {
  const { grip, elbow } = handoff(queue,100+i/100);
  assert(Math.abs(Math.hypot(...grip.map((v,j) => v-elbow[j]))-.30) < .0001);
  assert(grip[1] >= contact.grip[1],'fingertips stay clear of the machine');
}
assert.equal(handoff(queue,101.2).frame, 1);
assert.equal(handoff(queue,101.2).lean, 1);
assert.equal(handoff(queue,102.1).frame, 2);
const held = handoff(queue,103.49).seal;
const released = handoff(queue,103.50001).seal;
assert(Math.hypot(...released.map((v,j) => v-held[j])) < 1e-6,'seal stays in place at release');
const delivered = handoff(queue,104.4);
assert(delivered.envelope && delivered.slide === 1);
assert(delivered.seal[1] > .86 && delivered.seal[1] < .87);
assert(handoff(queue,104).envelope);
assert.equal(handoff(queue,106).frame, 0);
assert.equal(queue.length, 0);
for (let i=0; i<20; ++i) enqueue(queue,'ticket',110+i*.01);
enqueue(queue,'report',110.3);
assert.equal(queue.length,3);
assert.equal(queue.at(-1).type,'report');
assert.equal(handoff(queue,114.1).frame,2);
for (const [w,h] of [[390,844],[1024,700],[1440,900],[1920,1080],[3440,1440],[3840,1080]]) {
  const frame = framing(w/h,'log',w < 700);
  const screenX = (x,z) => .5-frame.pan/2+(x-frame.x)/((frame.z-z)*frame.lens*w/h);
  const gmX = screenX(0,0);
  assert(gmX > .65 && gmX < .85);
  const phoneView = framing(w/h,'phone',w<h);
  assert(.5-phoneView.pan/2+(-characterWidth/2-phoneView.x)/(phoneView.z*phoneView.lens*w/h)>1);
  if (w > h) {
    assert(gmX - .55/(frame.z*frame.lens*w/h) > .567,'ticket outside log');
    assert(screenX(printer.x,printer.z) < gmX-.05,'visible reach');
    for (const s of [-1,1]) {
      const x = screenX(delivered.seal[0]+s*letter.width/2,delivered.seal[2]+letter.height/2);
      assert(x > .567 && x < .98,'whole report visible after delivery');
    }
  }
}
for (let turn = -4;turn<=4;turn++) {
  const a = framing(1.6,'desk',false,turn*quarter);
  const b = framing(1.6,'desk',false,bearing((turn+1)*quarter));
  const mid = travel(a,b,.5);
  assert(Math.abs(mid.yaw-a.yaw-quarter/2)<.001,'shortest arc across north');
  assert.equal(station(a.yaw),station(a.yaw+Math.PI*2));
  assert(Math.abs(bearing(travel(a,framing(1.6,'desk',false),1).yaw))<.001,'front at end of return');
}
console.log('ok   GI volume, three poses, 360 camera, ticket, report and payout lights');

const flag = (key) => process.argv.includes('--'+key);
const phone = flag('phone'), flat = flag('flat');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve,ms));

async function check(page, base) {
  const E = (js) => page.eval(js);
  const q = (sel) => 'document.querySelector('+JSON.stringify(sel)+')';
  const wait = async (expr, what, timeout = 16000) => {
    for (const until = Date.now()+timeout; Date.now() < until;) {
      if (await E('!!('+expr+')').catch(() => false)) return;
      await sleep(90);
    }
    // Only capture state flags and counts. Never include session contents.
    const state = await E(`({
      view:document.documentElement.dataset.tavern,renderer:document.getElementById('ult-room')?.dataset.renderer,
      angle:document.getElementById('ult-room')?.dataset.heading,
      busy:document.body.classList.contains('busy'),messages:document.querySelectorAll('#transcript .msg.ai').length,
      diagrams:document.querySelectorAll('pre[data-lang="mermaid"]').length,
      approval:!document.getElementById('encounter')?.hidden,
      modal:!!document.querySelector('.modal:not([hidden])'),
      frames:window.tavernDraws,lights:window.roomPasses,shaders:window.glIssues
    })`).catch(()=>null);
    const meta=await request(Number(new URL(base).port),'GET','/api/sessions').catch(()=>null);
    const states=meta?.sessions?.map(s=>s.state);
    throw new Error('Timed out: '+what+' '+JSON.stringify({state,states,errors:page.errors.length}));
  };
  const press = async (target) => {
    if (phone) {
      await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[target]});
      await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await sleep(200);
      return;
    }
    for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent',{...target,type,button:'left',clickCount:1});
    }
    await sleep(110);
  };
  async function prop(key) {
    await sleep(900);
    const [px,py] = {double:[178,642],holdem:[246,645],slot:[720,460],tap:[1012,720],music:[1276,723]}[key];
    const rect=await E(q('#ult-room canvas')+'.getBoundingClientRect().toJSON()');
    const pose=framing(rect.width/rect.height,'desk',false);
    const scale=rect.height/900*framing(1.6,'desk',false).lens/pose.lens;
    const x=rect.width*.5+(px-720)*scale, y=rect.top+rect.height*.5+(py-450)*scale;
    await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await wait(q('#ult-room')+'.dataset.point === '+JSON.stringify(key),'picking '+key);
    await press({x,y});
  }
  const click = async (sel,locator = q(sel)) => {
    await wait(locator,sel);
    const locate = () => E(`(async () => {
      const b = ${locator};
      if (!b) return null;
      const log = b.closest('#transcript');
      b.scrollIntoView({block:log?'center':'nearest',behavior:'instant'});
      if (log) await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const r = b.getBoundingClientRect();
      const x = r.left+r.width/2, y = r.top+r.height/2;
      return b.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()`);
    let target = await locate();
    for (let i=0; !target && i<18; i++) {
      await sleep(120);
      target = await locate();
    }
    assert(target,'covered or hidden: '+sel);
    await press(target);
  };
  const checkHome = async () => {
    // The phone's return key moves with the composer when the log slides in.
    await wait('!'+q('.ult-home')+'.closest(".composer")?.getAnimations().some(a=>a.transitionProperty==="translate")','composer at rest');
    const target=await E(`(() => {
      const b=document.querySelector('.ult-home');
      const {x,y,width:w,height:h}=b.getBoundingClientRect();
      const phone=document.documentElement.hasAttribute('data-tavern-phone');
      const bottom=window.visualViewport?.height+window.visualViewport?.offsetTop || innerHeight;
      return {x,y,w,h,phone,bottom,hit:b.contains(document.elementFromPoint(x+w/2,y+h/2))};
    })()`);
    assert(target.hit && target.h>=44 && target.w>=44,'return key is reachable '+JSON.stringify(target));
    if (target.phone) assert(target.y>target.bottom*.65 && target.y+target.h<=target.bottom+1,'thumb reach '+JSON.stringify(target));
  };
  const action = async key => {
    if (key==='back') await checkHome();
    await click(key==='back' ? '.ult-home' : '#ult-ui [data-action="'+key+'"]');
  };
  const heading = angle => wait(q('#ult-room[data-heading="'+angle+'"]:not([data-travelling])'),'facing '+angle);
  const dragRoom = async () => {
    if (!phone) await E('window.roomSamples=[]');
    const [width,height] = await E('[innerWidth,innerHeight]');
    const y = Math.round(height*.42);
    const start = Math.round(width*.5);
    assert(await E("document.elementFromPoint("+start+","+y+")==="+q('#ult-room canvas')),'drag starts on the rendered host');
    for (let i=0;i<=9;i++) {
      const x = Math.round(start-Math.min(width,1370)*Math.min(8,i)/16);
      if (phone) {
        await page.send('Input.dispatchTouchEvent',{type:i===0?'touchStart':i===9?'touchEnd':'touchMove',
          touchPoints:i===9?[]:[{x,y}]});
      } else {
        await page.send('Input.dispatchMouseEvent',{type:i===0?'mousePressed':i===9?'mouseReleased':'mouseMoved',
          x,y,buttons:i===9?0:1,button:'left',clickCount:1});
      }
      await sleep(35);
    }
    await heading(90);
    if (!phone) {
      const drag=await E('window.roomSamples');
      await E('delete window.roomSamples');
      assert(drag.length>0 && drag.every(scale=>scale===1),'desktop drag keeps the full room resolution');
    }
    await mode('desk');
    assert(await E(q('#newsession')+'.hidden'),'drag did not open chat');
    for (const type of ['keyDown','keyUp']) await page.send('Input.dispatchKeyEvent',{type,key:'ArrowLeft',code:'ArrowLeft'});
    await heading(0);
  };
  const submit = async (text) => {
    await click('#input');
    await page.send('Input.insertText',{text});
    await wait(q('#input')+'.value === '+JSON.stringify(text),'input after typing');
    await wait(q('#btn-send:enabled'),'ready to send');
    await sleep(200);
    await click('#btn-send');
  };
  const swipe = async (sel, direction, midway) => {
    const rect = await E(q(sel)+'.getBoundingClientRect().toJSON()');
    const x = rect.x + rect.width * (direction === 'right' ? .2 : .8);
    const y = rect.y + rect.height*(sel.includes('pre[') ? .75 : .6);
    const xStep = direction === 'up' ? 0 : direction === 'short' ? -4 : direction === 'right' ? 30 : -30;
    for (let i=0;i<=6;i++) {
      const p = {x:x+xStep*i,y:y-(direction === 'up' ? 24*i : 0)};
      await page.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[p]});
      await sleep(30);
      if (i === 5 && midway) await midway();
    }
    await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await sleep(470);
  };
  const shot = async (name) => {
    if (!flag('shots') || !process.env.CRUNCH_SCRATCH) return;
    const stem = (flat?'flat-':flag('english')?'en-':'')+(phone?'phone-':'desk-');
    await page.shot(path.join(process.env.CRUNCH_SCRATCH,stem+name+'.png'));
  };
  const visible = async (sel) => {
    const fits = await E(`(() => {
      const el = ${q(sel)};
      if (!el || getComputedStyle(el).visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= -1 && r.left >= -1 && r.right <= innerWidth+1 && r.bottom <= innerHeight+1;
    })()`);
    if (!fits) {
      const boxes = await E(`['#app','.log-panel','.composer','#input',${JSON.stringify(sel)}].map(s=>{
        const el = document.querySelector(s);
        if (!el) return [s,'missing'];
        const r = el.getBoundingClientRect();
        return [s,r.x,r.y,r.width,r.height,getComputedStyle(el).visibility];
      })`);
      assert.fail('outside viewport: '+JSON.stringify(boxes));
    }
  };
  const mode = view => wait('document.documentElement.dataset.tavern === '+JSON.stringify(view),view);
  const renderer = () => wait(q('#ult-room[data-renderer="'+(flat?'flat':'webgl2')+'"]'),'renderer');
  // Never touch the actual network service, including the initial local check.
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const fetchBeforeDoor=window.fetch;
    window.testDoor={open:false,writes:0,denied:false};
    window.fetch=(url,options)=>{
      if (new URL(url,location.href).pathname!=='/api/tailnet') return fetchBeforeDoor(url,options);
      if (testDoor.denied) return Promise.resolve(Response.json({error:'local only'},{status:403}));
      if (options?.method==='POST') testDoor.writes++;
      return Promise.resolve(Response.json({open:testDoor.open,tailscale:{found:true,running:true}}));
    };`});
  if (!flat) await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.tavernDraws = 0;
    window.roomPasses = 0;
    const proto = globalThis.WebGL2RenderingContext.prototype;
    window.maps = [];
    window.glIssues=[];
    const link=proto.linkProgram;
    proto.linkProgram=function(program) {
      link.call(this,program);
      if (this.getProgramParameter(program,this.LINK_STATUS)) return;
      for (const stage of this.getAttachedShaders(program)) {
        const line=this.getShaderInfoLog(stage).match(/ERROR:[^\\n]+/);
        if (line) window.glIssues.push(line[0].slice(0,125));
      }
    };
    const allocate = proto.texStorage2D;
    proto.texStorage2D = function(target,levels,format,width,height) {
      if (levels>1 && width>512) window.maps.push(width+'x'+height);
      return allocate.apply(this,arguments);
    };
    const bind = proto.bindFramebuffer;
    proto.bindFramebuffer = function(target,value) {
      if (target !== this.READ_FRAMEBUFFER) this.offscreen=!!value;
      return bind.apply(this,arguments);
    };
    const draw = proto.clear;
    proto.clear = function(...args) {
      if (this.canvas.parentElement?.id === 'ult-room') {
        // Only the main HDR target uses a scissor. Check its actual shaded
        // area, not the canvas size, which stays constant during upscaling.
        if (window.roomSamples && this.offscreen && this.isEnabled(this.SCISSOR_TEST)) {
          const [,,w,h]=this.getParameter(this.SCISSOR_BOX);
          roomSamples.push(Math.min(w/this.canvas.width,h/this.canvas.height));
        }
        if (this.offscreen) ++window.roomPasses;
        else ++window.tavernDraws;
      }
      return draw.apply(this,args);
    };`});
  const expectAnimated = async () => {
    const draws=await E('window.tavernDraws');
    await wait('window.tavernDraws>'+draws,'full motion in the 3D room');
  };
  const expectPaused = async () => {
    const before = await E('window.tavernDraws');
    assert(before > 0,'the room has drawn a frame');
    await sleep(380);
    assert.equal(await E('window.tavernDraws'),before,'the 3D renderer is idle');
  };
  if (flat) await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      return type === 'webgl2' ? null : original.call(this,type,...args);
    };`});
  if (flag('packed')) await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const webgl=WebGL2RenderingContext.prototype;
    const ext=webgl.getExtension;
    webgl.getExtension = function(name) {
      if (name==='EXT_color_buffer_float') return null;
      return ext.call(this,name);
    };`});
  await page.go(base+'/api/config');
  await wait("document.readyState === 'complete' && location.pathname === '/api/config'",'origin');
  await E(`localStorage.setItem('adhd-herness:lang','${flat||flag('english')?'en':'ja'}')`);
  if (flag('calm')) {
    await E("localStorage.setItem('adhd-herness:settings:v1',JSON.stringify({fx:2,lowFlash:true,arenaOff:true,cutin:false}))");
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  } else {
    // Windows Server CI disables OS animations by default (prefers-reduced-motion: reduce), which suppresses ARENA LIVE.
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  }
  await page.go(base+'/?options=visual');
  await wait(q('#opt-ultimate'),'options');
  const assetsLoaded = () => E("performance.getEntriesByType('resource').some(r=>/vendor\\/three|assets\\/ultimate/.test(r.name))");
  const externalRequests = () => E("performance.getEntriesByType('resource').filter(r=>r.name.startsWith('http') && new URL(r.name).origin!==location.origin).length");
  const reload = async () => {
    // The screenshot-only ?options=visual opens a modal 900 ms after boot.
    await E("history.replaceState(null,'',location.pathname+location.hash); window.oldDocument=true");
    await page.send('Page.reload');
    await wait("!window.oldDocument && document.readyState === 'complete'",'reload');
  };
  assert.equal(await assetsLoaded(), false);
  if (flag('arrival')) {
    const {checkArrival}=await import('./lib/ultimate-arrival.mjs');
    await checkArrival({page,E,click,wait,visible,shot,renderer,reload,mode,flat,phone,sleep});
    assert.equal(page.errors.length,0,'uncaught arrival error');
    assert.equal(await externalRequests(),0);
    return;
  }
  await click('#opt-ultimate');
  await renderer();
  await wait("!document.getElementById('ult-arrival').open",'initial room shown');
  await mode('desk');
  if (!flat) {
    const pixels = await E("document.querySelector('#ult-room canvas').width * document.querySelector('#ult-room canvas').height");
    assert(pixels > 0 && pixels <= (phone ? 540000 : 1750000));
    const start = await E('[window.tavernDraws,performance.now()]');
    await sleep(1450);
    const [draws,now,w,h] = await E(`(() => {
      const c = document.querySelector('#ult-room canvas');
      return [window.tavernDraws,performance.now(),c.width,c.height];
    })()`);
    assert(draws > start[0], 'the room animates at the bar');
    console.log('ok   bar '+w+'x'+h+', '+(draws-start[0])+' frames over '+Math.round(now-start[1])+' ms (headless)');
    const frames = await E('[window.roomPasses,window.tavernDraws]');
    await sleep(420);
    const [passes, animated, glError] = await E(`[window.roomPasses,window.tavernDraws,
      document.querySelector('#ult-room canvas').getContext('webgl2').getError()]`);
    assert.equal(glError,0,'WebGL error in the bar');
    assert(animated>frames[1] && passes===frames[0],'reuse room lighting while animating the host and rain');
    const maps = await E('window.maps');
    assert(maps.includes('1536x1024'),'full-resolution host');
    assert(maps.includes(phone?'896x896':'1254x1254'),'wall texture resolution');
    if (phone) assert(!maps.includes('1672x941') && !maps.includes('1254x1254'),'small GPU uploads');
  }
  assert.equal(await E("fetch('/assets/ultimate/kujira.webp',{method:'HEAD'}).then(r=>r.headers.get('Content-Type'))"),'image/webp');
  const hasPlay = key => key.startsWith('note-') ? q('.ult-notes [data-note="'+key+'"]') :
    key.startsWith('pin-') ? q('#ult-studs [data-pin="'+key+'"]') : q('#ult-play [data-play="'+key+'"]:enabled');
  const readyToPlay = key => wait(hasPlay(key),'3D control '+key);
  async function keypress(key) {
    const code=/^[0-9]$/.test(key)?'Digit'+key:key;
    const windowsVirtualKeyCode=({Tab:9,Enter:13,Escape:27})[key] || key.charCodeAt(0);
    for (const type of ['keyDown','keyUp']) {
      const text=type==='keyDown' && key==='Enter'?'\r':'';
      await page.send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,text});
    }
  }
  async function hit(key,{drag=false}={}) {
    await readyToPlay(key);
    const target=await E(`(() => {
      const r=${hasPlay(key)}.getBoundingClientRect();
      const x=Math.round(r.x),y=Math.round(r.y);
      return {x,y,canvas:document.elementFromPoint(x,y)===document.querySelector('#ult-room canvas')};
    })()`);
    const {x,y}=target;
    assert(target.canvas,'3D target obscured '+key+' '+JSON.stringify(target));
    if (!phone) {
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
      await sleep(100);
      assert.equal(await E(q('#ult-room')+'.dataset.point'),key,'3D ray '+key+' '+x+' '+y);
    }
    if (!drag) return press({x,y});
    const offsets=drag==='return'?[0,36,87,135,75,22,0,0]:[0,23,46,69,92,115,138,138];
    for (let i=0;i<offsets.length;i++) {
      const target={x,y:y+offsets[i]};
      if (phone) {
        await page.send('Input.dispatchTouchEvent',{type:i===0?'touchStart':i===7?'touchEnd':'touchMove',touchPoints:i===7?[]:[target]});
      } else {
        await page.send('Input.dispatchMouseEvent',{type:i===0?'mousePressed':i===7?'mouseReleased':'mouseMoved',
          ...target,button:'left',buttons:i===7?0:1,clickCount:1});
      }
      await sleep(52);
    }
  }
  const noPanel=async()=>{
    assert(await E(`[...document.querySelectorAll('.cz-panel,.cz-body,.sl-board,.cz-card,.cz-tab')].every(el=>!el.getClientRects().length)`),'no HTML game drawn');
    assert(await E(`[...document.querySelectorAll('#ult-play button,#ult-studs button')].every(el=>{
      const r=el.getBoundingClientRect();
      return r.x>0 && r.y>0 && r.x<innerWidth && r.y<innerHeight && getComputedStyle(el).pointerEvents==='none';
    })`),'focus follows 3D controls inside the viewport');
    assert.equal(await E(`document.querySelector('#ult-room canvas').getContext('webgl2').getError()`),0,'WebGL game error');
  };
  async function tryGameSizes(name) {
    if (!flag('layouts')) return;
    for (const [width,height] of [[320,568],[768,1024],[844,390]]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      await sleep(750);
      await noPanel();
      await shot(name+'-'+width);
      assert(await E(`[...document.querySelectorAll('#ult-play button:enabled,#ult-studs button:enabled')].every(el=>{
        const r=el.getBoundingClientRect();
        return document.elementFromPoint(r.x,r.y)===document.querySelector('#ult-room canvas');
      })`),'no other UI covers '+name+' at width '+width);
    }
    await page.send('Emulation.setDeviceMetricsOverride',{width:phone?390:1440,height:phone?844:900,mobile:phone,deviceScaleFactor:phone?2:1});
    await sleep(750);
  }
  // Exercise the less common targets without waiting for a real task or
  // gambling on a particular series of five shop offers. These fixtures
  // live only in this browser page and never submit a move to the server.
  async function tryPins() {
    const tapPosition=()=>E(`(() => {
      const r=document.querySelector('#ult-ui [data-action="tap"]').getBoundingClientRect();
      return [r.x,r.y,r.width,r.height];
    })()`);
    const rest=await tapPosition();
    await E(`(() => {
      const g=window.testBell, a=g.arena;
      const th={nodes:Array.from({length:12},(_,i)=>({sx:12+17*i,sy:50+5*i}))};
      g.arena=Object.assign(Object.create(a),{scene:'think',th,
        click(e) {
          const b=this.c.getBoundingClientRect();
          window.testPin=[e.clientX-b.left,e.clientY-b.top];
        },cancelHold(){}});
      g.redraw();
    })()`);
    await readyToPlay('pin-7');
    await visible('.ult-look-tip[data-cue="tapPins"]');
    assert.deepEqual(await tapPosition(),rest,'stars never displace TAP');
    assert(!await E(hasPlay('pin-8')),'bounded target count');
    await noPanel();
    await shot('tap-pins');
    await tryGameSizes('tap-pins');
    for (let i=0;i<8;i++) {
      await hit('pin-'+i);
      assert.deepEqual(await E('window.testPin'),[12+i*17,50+i*5],'pin '+i+' maps to its own task target');
    }
    // Use the real scene and click handling. Hidden 2D canvases never
    // project their stars, so a simple coordinate test would hit star 0.
    await E(`(() => {
      const a=testBell.arena;
      delete a.click;
      delete a.cancelHold;
      a.th=null;
      a.thinkDelta('harbor',8);
      window.stars=a.th.nodes.slice();
      testBell.redraw();
    })()`);
    await wait('!'+hasPlay('pin-4')+' && '+hasPlay('pin-3'),'four unprojected stars');
    await hit('pin-2');
    assert(await E(`testBell.arena.tapVisible && testBell.arena.th.nodes.length===3 &&
      testBell.arena.th.nodes.every((n,i)=>n===stars[i<2?i:i+1])`),'selects the third star by identity');
    await E('delete window.stars');
    await E(`(() => {
      const g=window.testBell;
      g.arena.scene='tool';
      g.arena.focusCast=()=>({needle:Math.PI*1.5,zone:{a:Math.PI*1.5,w:1.04,core:.43}});
      g.redraw();
    })()`);
    await wait('!'+hasPlay('pin-0'),'timing needle');
    await wait('testBell.dial.visible && testBell.dial.position.z<0','dial by the window');
    assert.deepEqual(await E('testBell.dial.material.uniforms.angles.value.toArray()'),[Math.PI*1.5,Math.PI*1.5,1.04,.43]);
    await visible('.ult-look-tip[data-cue="tapCast"]');
    assert.deepEqual(await tapPosition(),rest,'the timing dial never displaces TAP');
    await shot('tap-tool');
    await E(`(() => {
      const g=window.testBell;
      g.arena=Object.getPrototypeOf(g.arena);
      g.redraw();
      delete window.testPin;
    })()`);
    await sleep(300);
  }
  async function trySwap() {
    await E(`(() => {
      const {slot}=window.testTable.casino;
      const {S,R,host}=slot, original=host.S;
      const patches=R.patches.filter(p=>p.id!==S.offers[0].id).slice(0,R.slots)
        .map((p,i)=>({id:p.id,lv:1+i%2,rarity:p.rarity}));
      const offers=S.offers.map(o=>({...o,lv:0}));
      host.S={...original,slot:{...S,patches,offers,tickets:12}};
      window.restoreRack=()=>{host.S=original;slot.render(true)};
      slot.render(true);
    })()`);
    await wait(q('.sl-inspect')+'.textContent.includes("5/5")','all five cartridges');
    await readyToPlay('offer-0');
    await sleep(740);
    await hit('offer-0');
    await readyToPlay('drop-4');
    await noPanel();
    await shot('slot-swap');
    for (let i=0;i<5;i++) assert((await E(hasPlay('drop-'+i)+'.textContent.length'))>6,'read installed effect '+i);
    await hit('cancel');
    await readyToPlay('inspect');
    await E('window.restoreRack();delete window.restoreRack');
    await wait(q('.sl-inspect')+'.textContent.includes("1/5")','original shop');
    console.log('ok   full SHIP IT rack, compare five effects and cancel');
  }
  async function roundTrip(game) {
    const state=()=>E(`fetch('/api/casino').then(r=>r.json()).then(({casino})=>{
      const {id,step,phase,done,spin,round,spins}=casino.${game};
      return {id,step,phase,done,spin,round,spins};
    })`);
    const available=key=>E('!!'+hasPlay(key));
    const checkPaid=async()=>{
      const paid=await E('testTable.casino.S.'+game+'.paid || 0');
      const total='gameAwards.filter(r=>r.game==="'+game+'" && r.kind==="paid")';
      if (paid) await wait(total+'.length','cash out effect at '+game);
      assert.deepEqual(await E(total+'.map(r=>r.amount)'),paid?[paid]:[],'amount paid once at '+game);
    };
    const settled=()=>wait(q('#ult-play[aria-busy="false"] button:enabled')+
      ' && !'+q('.cz-body[inert],.cz-body.cz-busy,.cz-body[data-spin]'),'settled');
    const move=async key=>{
      const before=await state();
      await hit(key);
      for (let i=0; i<25 && (await state()).step===before.step; i++) {
        if ((await state()).done!==before.done) break;
        await sleep(120);
      }
      assert.notDeepEqual(await state(),before,'move '+key);
      await sleep(230);
      await settled();
      return state();
    };
    const was=await state();
    if (!was.done) {
      await action('back');
      await heading(0);
      await action(game);
      await wait(q('#ult-room[data-play="'+game+'"]:not([data-travelling])'),'return to game');
      await settled();
      assert.deepEqual(await state(),was,'resume without another bet');
      await noPanel();
    }
    if (game==='double') {
      if (!was.done) {
        assert((await move('collect')).done,'collect from the table');
        await readyToPlay('start');
      }
      await checkPaid();
      return;
    }
    if (game==='holdem') {
      let h=was;
      for (let i=0; i<16 && h.phase==='act'; i++) {
        h=await move('call');
        await shot('holdem-deal-'+i);
        await noPanel();
      }
      assert.notEqual(h.phase,'act');
      if (h.phase==='between') {
        await readyToPlay('leave');
        assert((await move('leave')).done,'leave at hand boundary');
      }
      await readyToPlay('new');
      await checkPaid();
      await hit('new');
      await readyToPlay('amount');
    } else {
      let s=was, breakdown=false;
      for (let i=0; i<8 && s.phase==='spin'; i++) {
        if (!breakdown && await available('total')) {
          await hit('total');
          await wait(q('.sl-run.details'),'pay breakdown');
          await sleep(390);
          await shot('slot-patterns');
          await hit('total');
          await wait('!'+q('.sl-run.details'),'put away receipt');
          breakdown=true;
        }
        s=await move('spin');
        if (s.phase==='spin') await readyToPlay('lever');
      }
      assert.equal(s.phase,'shop');
      await readyToPlay('inspect');
      await sleep(740);
      await shot('slot-shop');
      await hit('inspect');
      await readyToPlay('back');
      await shot('slot-installed');
      await hit('back');
      await readyToPlay('reroll');
      if (flag('cases')) {
        await trySwap();
        assert.deepEqual(await state(),s,'no swap was submitted');
      }
      await move('reroll');
      await sleep(740);
      const offer=await E(q('#ult-play button[data-play^="offer-"]:enabled')+'?.dataset.play');
      if (offer) await move(offer);
      await readyToPlay('next');
      assert.equal((await move('next')).phase,'spin','back to physical reels');
      await readyToPlay('leave');
      await hit('leave');
      await wait(q('.sl-leave.hot'),'arm cash out');
      await sleep(280);
      await hit('leave');
      await readyToPlay('new');
      assert((await state()).done,'cash out after confirmation');
      await checkPaid();
      await shot('slot-ended');
      await hit('new');
      await readyToPlay('amount');
    }
  }
  async function tryHostTap() {
    const rect=await E(q('#ult-room canvas')+'.getBoundingClientRect().toJSON()');
    const face={x:rect.width/2,y:rect.top+rect.height*.36};
    const hits=await E('bellHits');
    const before=await E('testBell.arena.econ.dopa');
    if (!phone) {
      await page.send('Input.dispatchMouseEvent',{...face,type:'mouseMoved'});
      await wait(q('#ult-room[data-point="hostTap"]'),'host hover');
    }
    // Hold one rendered frame for the screenshot even on a slow software GPU.
    await E(`document.addEventListener('click',()=>{
      const a=testBell.gain?.getAnimations()[0];
      if (a) { a.pause();a.currentTime=170; }
    },{once:true})`);
    await press(face);
    assert(await E('testBell.arena.econ.dopa>'+before+' && !testBell.held && !testBell.arena.hold'),'host tap pays once without a held strike');
    assert.equal(await E('bellHits'),hits+1);
    assert(await E(`testBell.gain.textContent.startsWith('+') &&
      testBell.badge.textContent.startsWith(testBell.gain.textContent) &&
      Math.abs(parseFloat(testBell.gain.style.top)-${face.y})<2`),'payout at the touch matches the meter');
    assert(await E(`parseFloat(getComputedStyle(testBell.gain).opacity)>.7 &&
      testBell.gain.getBoundingClientRect().bottom<${face.y}`),'payout floats above the finger');
    await shot('tap-host');
    await press(face);
    assert.equal(await E('bellHits'),hits+2,'rapid taps stay on the host');
    await mode('desk');
    assert(await E(q('#newsession')+'.hidden'),'tapping the character does not open the GM');
    assert.equal(await E('tapTransitions'),0,'host taps do not move the camera');
    if (phone) {
      await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[face]});
      await wait(q('.gmaster-menu:not([hidden])'),'hold the host');
      await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    } else {
      for (const type of ['mousePressed','mouseReleased']) {
        await page.send('Input.dispatchMouseEvent',{...face,type,button:'right',clickCount:1});
      }
    }
    await wait(q('.gmaster-menu:not([hidden])'),'GM menu on the character');
    await keypress('Escape');
    await wait(q('.gmaster-menu[hidden]'),'dismiss the GM menu');
    await dragRoom();
    assert.equal(await E('bellHits'),hits+2,'neither the GM menu nor panning awards Cr');
    if (!phone) {
      await action('resume');
      await mode('log');
      await heading(0);
      await click('#input');
      const f=framing(rect.width/rect.height,'log',false);
      const x=rect.width*(.5-f.pan/2)-f.x*rect.height/(f.z*f.lens);
      await press({x,y:face.y});
      assert.equal(await E('bellHits'),hits+3,'host tap while reading on desktop');
      assert(await E('document.activeElement==='+q('#input')),'host tap preserves the draft caret');
      await action('back');
      await heading(0);
    }
    console.log('ok   host taps, local payout, GM context menu and drag without accidental Cr');
  }
  async function tryGames() {
    if (flat) {
      for (const id of ['double','holdem','tap','slot']) {
        await action(id);
        await mode('desk');
        assert(!await E(q('.cz-panel')+'.getClientRects().length'),'no game overlay without WebGL');
      }
      return;
    }
    await wait(q('#ult-ui [data-action="double"][aria-disabled="false"]'),'games available');
    assert.equal(await E(`getComputedStyle(document.querySelector('#ult-room canvas')).touchAction`),'pinch-zoom');
    await heading(0);
    if (flag('cases') || flag('rounds')) await E(`(async () => {
      const {Games}=await import('/js/ultimate/games.js');
      const {Rewards}=await import('/js/ultimate/rewards.js');
      const award=Rewards.prototype.game;
      window.gameAwards=[];
      Rewards.prototype.game=function(result,...args) {
        gameAwards.push({...result,step:testTable.casino.S[result.game].step});
        return award.call(this,result,...args);
      };
      const enter=Games.prototype.viewAt;
      Games.prototype.viewAt=function(...args) {
        Games.prototype.viewAt=enter;
        window.testTable=this;
        return enter.apply(this,args);
      };
    })()`);
    if (flag('calm')) {
      assert(await E("document.body.classList.contains('calm') && !document.documentElement.classList.contains('arena-off')"));
      await expectAnimated();
    }
    if (!flag('machine')) {
      await E(`(async () => {
        const {CounterBell}=await import('/js/ultimate/tap.js');
        const animate=CounterBell.prototype.animate;
        CounterBell.prototype.animate=function(...args) {
          CounterBell.prototype.animate=animate;
          window.testBell=this;
          return animate.apply(this,args);
        };
        window.bellHits=0;
        const strike=CounterBell.prototype.strike;
        CounterBell.prototype.strike=function(...args) {
          ++window.bellHits;
          return strike.apply(this,args);
        };
        window.tapTransitions=0;
        new MutationObserver(records=>{window.tapTransitions+=records.length})
          .observe(document.querySelector('#ult-room'),{attributeFilter:['data-play','data-travelling']});
      })()`);
      await wait('window.testBell','3D bell');
      if (flag('calm')) {
        await E(`(async()=>{
          const {Rewards}=await import('/js/ultimate/rewards.js');
          const bar=testBell.drinks;
          const update=bar.update, glass=Rewards.prototype.glass;
          window.glassCheck={coins:0,bursts:0};
          testBell.arena.tavernServe({track:'battle',stage:7,look:6,title:'RAINBOW MAX +1',sub:'BATTLE'});
          const cup=bar.row.at(-1);
          glassCheck.served=!!cup && !cup.userData.quiet;
          Rewards.prototype.glass=function(...args){
            glass.call(this,...args);
            glassCheck.bursts++;
            const coins=this.particles.filter(p=>p.kind==='glass');
            glassCheck.coins=coins.length;
            glassCheck.sparkle=coins.some(p=>p.shine);
          };
          // Sample real room callbacks at fixed ages, independent of the test GPU.
          const ages=[.41,1.14,1.45,1.47,1.56];
          bar.update=function(t,...args){
            if (cup.userData.sip===null) return update.call(this,t,...args);
            const age=ages.shift();
            update.call(this,cup.userData.sip+age,...args);
            if (age===.41) glassCheck.tilt=cup.visible && cup.rotation.x>0;
            if (age===1.14) glassCheck.thrown=cup.visible && cup.rotation.x<0;
            if (age===1.45) glassCheck.touch=cup.visible && cup.position.distanceTo(cup.userData.target)<1e-6;
            if (!ages.length) {
              glassCheck.shards=bar.shards.visible && bar.spark.value<1;
              Rewards.prototype.glass=glass;
              bar.update=update;
              glassCheck.done=true;
            }
          };
        })()`);
        assert(await E('glassCheck.served'),'CALM preserves the MAX serving animation');
      }
      assert(await E('testBell.arena.w>100 && testBell.arena.h>100'),'ARENA coordinates stay available');
      const ready=()=>wait(q('.ult-rush:not([hidden])')+'?.textContent.startsWith("+")','TAP reward on contact');
      const shortcut=q('#ult-ui [data-action="tap"]');
      const point=await E(`(() => {
        const b=${shortcut}.getBoundingClientRect();
        return {x:b.left+b.width/2,y:b.top+b.height/2};
      })()`);
      if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
      else await page.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',buttons:1,clickCount:1});
      await ready();
      assert(await E('testBell.held && testBell.arena.hold!=null'),'pressed before release');
      await shot('bell');
      if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',clickCount:1});
      await sleep(180);
      assert(await E('!testBell.held && !testBell.arena.hold && bellHits===1'),'release ends hold without a second strike');
      if (flag('calm')) {
        await wait('glassCheck.done','glass impact under CALM');
        assert(await E('glassCheck.tilt && glassCheck.thrown && glassCheck.touch && glassCheck.shards'));
        assert(await E('glassCheck.bursts===1 && glassCheck.coins===4 && !glassCheck.sparkle'),
          'low flash keeps the landing reward without star flashes');
      }
      if (!phone) {
        await prop('tap');
        await ready();
        await E(shortcut+'.focus()');
        await keypress('Enter');
        assert.equal(await E('bellHits'),3,'physical and keyboard TAP');
      }
      await action('tap');
      await action('tap');
      await ready();
      assert.equal(await E('bellHits'),phone?3:5,'exactly one strike per tap');
      await noPanel();
      await shot('tap-rush');
      if (flag('cases')) await tryPins();
      assert.equal(await E('tapTransitions'),0,'TAP never starts a camera or game transition');
      await mode('desk');
      await heading(0);
      console.log('ok   TAP on contact at the bar, one strike per press, no camera change');
      if (flag('tap')) return tryHostTap();
    }
    for (const game of flag('machine')?['slot']:['double','holdem','slot']) {
      if (game === 'slot' && !phone) {
        await action('turnRight');
        await heading(90);
      }
      if (phone) await action(game);
      else await prop(game);
      await mode(game);
      await wait(q('#ult-room[data-play="'+game+'"]:not([data-travelling])'),'camera settled at '+game);
      await readyToPlay('amount');
      await sleep(300);
      if (flag('rounds') && game!=='slot') {
        assert.equal(await E('testTable.uniforms.dealer.value.y===0'),true,'standing height at buy-in');
      }
      await shot(game);
      await noPanel();
      await tryGameSizes(game);
      if (flag('calm')) await expectAnimated();
      if (flag('full')) {
        await hit('rules');
        await readyToPlay('close');
        await shot(game+'-rules');
        await hit('close');
        await hit('chip-0');
        await hit('amount');
        await readyToPlay('digit-1');
        if (!phone) {
          const original=await E(q('.cz-amount input')+'.value');
          for (const key of ['8','1','2']) await keypress(key);
          await wait(q('#ult-play [role=status]')+'.textContent.startsWith("812 Cr")','physical keypad input');
          await keypress('Escape');
          await readyToPlay('amount');
          assert.equal(await E(q('.cz-amount input')+'.value'),original,'cancel keeps the current wager');
          await hit('amount');
          await readyToPlay('digit-1');
        }
        await shot(game+'-pad');
        for (const key of ['1','0','0','0']) await hit('digit-'+key);
        await hit('ok');
        await readyToPlay('start');
        assert.equal(await E(q('.cz-amount input')+'.value'),'1000','custom amount');
        await hit('start');
        if (game==='slot') {
          await readyToPlay('offer-0');
          await sleep(820);
          await shot('slot-offer');
          await hit('offer-0');
          await readyToPlay('lever');
          assert.equal(await E(`getComputedStyle(document.querySelector('#ult-room canvas')).touchAction`),'pinch-zoom');
          await shot('slot-ready');
          await tryGameSizes('slot-ready');
          if (flag('cases')) {
            const before=await E('testTable.casino.S.slot.step');
            await hit('lever',{drag:'return'});
            await sleep(480);
            assert(await E('!testTable.press && !testTable.spinning && !testTable.locked'),'released handle');
            assert.equal(await E('testTable.casino.S.slot.step'),before,'no spin on a cancelled pull');
          }
          await hit('lever',{drag:true});
          await wait(q('.cz-body[data-spin="on"]'),'mechanical spin');
          await shot('slot-play');
          await readyToPlay('spin');
          await sleep(250);
          await shot('slot-stop');
          await hit('patch-0');
          await wait(q('.sl-patch[aria-expanded="true"]'),'installed cartridge');
          await hit('patch-0');
        } else {
          await wait(q(game==='double'?'.cz-beat,.cz-potbig,.cz-acts':'.cz-pot'),'deal');
          await wait(q('#ult-play [data-play="peek-0"]:enabled'),'finished dealing');
          await sleep(300);
          await shot(game+'-play');
          await tryGameSizes(game+'-play');
          await hit('peek-0');
          await sleep(445);
          if (flag('calm')) await expectAnimated();
          await shot(game+'-inspect');
          await hit('peek-0');
          await sleep(400);
        }
        await noPanel();
        if (flag('rounds')) {
          await roundTrip(game);
          const keys=await E('gameAwards.map(r=>[r.game,r.kind,r.step].join("/"))');
          assert.equal(new Set(keys).size,keys.length,'one award of each kind per move');
          assert.deepEqual(await E('window.glIssues'),[]);
        }
      }
      await action('back');
      await mode('desk');
      await heading(0);
      console.log('ok   '+game+' uses physical controls, no casino panel');
    }
  }
  if (flag('surfaces')) {
    // Keep usage reads local even on a machine with agents installed.
    await E(`(() => {
      const fetchSaved=window.fetch;
      window.fetch=(url,...args)=>String(url).startsWith('/api/usage')?
        Promise.resolve(Response.json({items:[]})):fetchSaved(url,...args);
    })()`);
    const inspect=async(sel,name)=>{
      await wait(q(sel),'surface '+name);
      await sleep(460);
      await shot('surface-'+name);
      await visible(sel);
      assert(await E(q(sel)+'.scrollWidth<='+q(sel)+'.clientWidth+2'),'horizontal overflow '+name);
    };
    await shot('surface-desk');
    for (const [name,sel,close] of [
      ['guild','#guild:not([hidden]) .gd-card','.gd-close'],
      ['options','#options:not([hidden]) .opt-card','.opt-close'],
      ['shop','#shop:not([hidden]) .modal-card','#shop-close'],
      ['records','#records:not([hidden]) .modal-card','#records-close'],
      ['usage','#usage:not([hidden]) .us-card','.us-close'],
    ]) {
      if (!['guild','options'].includes(name)) await action('more');
      await action(name);
      await inspect(sel,name);
      if (name==='records') {
        await click('#records [data-page="stats"]');
        await inspect(sel,'stats');
      }
      await click(close);
      await wait('!'+q(sel),'close '+name);
    }
    await action('status');
    await inspect('.quest-panel','status');
    await click('#monitor-tab');
    await inspect('#quest:not([hidden]) .mon-scroll','monitor');
    await visible('.mon-output');
    assert(await E(`(() => {
      const area=document.querySelector('#quest .mon-scroll');
      area.scrollTop=area.scrollHeight;
      return area.scrollTop+area.clientHeight>=area.scrollHeight-1 && !area.querySelector('li');
    })()`),'monitor scrolls to its actions without a history list');
    await visible('.mon-actions [data-open="system"]');
    await action('status');
    await action('more');
    await inspect('.ult-more','more');
    const audioKey='.ult-more [data-action="sound"]';
    const doorKey='.ult-more [data-action="tailnet"]';
    const checkAudio=async()=>{
      const state=await E(q('#btn-sound .snd-label')+'.textContent.trim().split(" ").pop()');
      assert(['ON','OFF'].includes(state));
      assert.equal(await E(q(audioKey+' b')+'.textContent'),state);
      assert.equal(await E(q(audioKey)+'.getAttribute("aria-pressed")'),String(state==='ON'));
      return state;
    };
    const originalAudio=await checkAudio();
    const firstShape=await E(q(audioKey+' path')+'.getAttribute("d")');
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride',{width:568,height:320,mobile:true,deviceScaleFactor:2});
      await wait(q('.ult-more')+'.scrollHeight>'+q('.ult-more')+'.clientHeight','short menu');
      await swipe('.ult-more','up');
      assert(await E(q('.ult-more')+'.scrollTop>0'),'a finger can scroll the More menu');
      await visible(audioKey);
      await visible(doorKey);
      await shot('surface-landscape');
    }
    await action('sound');
    assert.notEqual(await checkAudio(),originalAudio,'sound switch follows the master setting');
    assert.notEqual(await E(q(audioKey+' path')+'.getAttribute("d")'),firstShape,'speaker icon changes with mute');
    if (phone) await page.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:2});
    await inspect('.ult-more','sound');
    await action('options');
    await click('.opt-tab[data-id="sound"]');
    await click('#options .opt-body .switch');
    await click('.opt-close');
    await action('more');
    assert.equal(await checkAudio(),originalAudio,'Options also updates the sound switch');
    await visible(doorKey);
    assert.equal(await E(q(doorKey+' b')+'.textContent'),'OFF');
    await action('tailnet');
    await inspect('#tailnet:not([hidden]) .tn-card','tailnet');
    assert(await E(`[...document.querySelectorAll('#tailnet button')].every(b=>b.clientHeight+2>=44)`),'reachable TAILNET actions');
    await E('testDoor.open=true');
    await click('#tailnet .tn-refresh');
    await wait(q(doorKey+'[data-on] b')+'?.textContent==="ON"','live TAILNET status');
    await click('#tailnet .tn-close');
    await action('more');
    await shot('surface-connected');
    await E('testDoor.denied=true');
    await action('tailnet');
    await wait(q('#tailnet[hidden]')+' && '+q(doorKey+'[hidden]'),'local-only TAILNET disappears after denial');
    assert.equal(await E('testDoor.writes'),0,'the menu never changes network access');
    console.log('ok   visible sound state, Options sync and local-only TAILNET with simulated status');
    await action('more');
    await action('gmMenu');
    await inspect('.gmaster-menu:not([hidden])','gm');
    await keypress('Escape');
    await wait(q('.gmaster-menu[hidden]'),'close GM menu');
    await action('resume');
    await mode('log');
    await sleep(760);
    for (const key of ['perm','orch','equip','model']) {
      const b='#btn-'+key;
      await click('#input');
      await sleep(180);
      if (!await E(q(b)+'.offsetWidth')) continue;
      await E(q(b)+'.scrollIntoView({block:"nearest",inline:"center"})');
      await sleep(280);
      if (['orch','perm'].includes(key))
        await E(q(b)+'.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
      else await click(b);
      await inspect('.model-menu:not([hidden])',key);
      await keypress('Escape');
      await wait('!'+q('.model-menu:not([hidden])'),'close '+key);
      await mode('log');
    }
    await E(`(async()=>{
      const {showBanner}=await import('/js/celebrate.js');
      showBanner('BATTLE END',{level:3,kind:'combo',sub:'RANK A',entrance:'letters',hold:6000});
    })()`);
    await inspect('.ult-flight','result');
    await E(`(async()=>{
      const {toast}=await import('/js/toast.js');
      toast('02 / Side B  ·  Signal & Rain',undefined,()=>{window.tapped=true});
    })()`);
    await inspect('#toast.clickable','toast');
    assert(await E(`(()=>{
      const a=document.getElementById('toast').getBoundingClientRect();
      const b=document.querySelector('.ult-flight').getBoundingClientRect();
      return a.top>=b.bottom || a.bottom<=b.top || a.left>=b.right || a.right<=b.left;
    })()`),'toast and result do not overlap');
    await click('#toast');
    await wait('window.tapped','notification click');
    assert.equal(await E(q('#toast')+'.tabIndex'),-1);
    await E(`(async()=>{
      const {toast}=await import('/js/toast.js');
      toast('OPEN',undefined,()=>{window.openedByKey=true});
      document.getElementById('toast').focus();
    })()`);
    await keypress('Enter');
    await wait('window.openedByKey','notice by keyboard');
    await E(`(async()=>{
      const {CrossBoss}=await import('/js/xboss.js');
      const b=new CrossBoss({off:true,hub:{open:()=>[]},toolShown:t=>t,bossOf:()=>({name:'SHELL DRAGON'}),
        calm:()=>true,phone:()=>document.documentElement.hasAttribute('data-tavern-phone')});
      b.build();
      b.items=[{p:{id:'demo',tool:'run_command',risk:'medium',target:'npm test'},
        s:{title:'Vinyl',modelLabel:'MOCK AGENT',hue:181}}];
      b.answer=()=>{ window.decision='test-only'; };
      b.show(b.items[0]);
      window.fixtureCard=b;
    })()`);
    await inspect('.xb:not([hidden])','cross');
    await click('.xb:not([hidden]) .xb-fold');
    await inspect('.xb-tab:not([hidden])','tab');
    await click('.xb-tab:not([hidden])');
    await wait(q('.xb:not([hidden]):not(.arming)'),'armed card');
    await click('.xb:not([hidden]) .xb-btn.deny');
    await wait('window.decision==="test-only"','answer card');
    await E('window.fixtureCard.hideCard()');
    await checkAwardNotices(E);
    await action('back');
    await mode('desk');
    assert.equal(page.errors.length,0);
    console.log('ok   guild, options, shop, records, usage, status, GM, composer, toast, result and cross-session card');
    return;
  }
  if (flag('sound')) {
    // Render the real Web Audio chain offline, including the limiter. Never
    // touch the user's speakers or write audio samples to the workspace.
    const levels=await E(`(async()=>{
      const {Sfx}=await import('/js/audio.js');
      const {tavernSound}=await import('/js/ultimate/sound.js');
      const values=[];
      const real=window.AudioContext;
      for (const name of ['ticket','report','tap','approval','clear','finale']) {
        const bus=new Sfx(),a=new AbortController();
        try {
          window.AudioContext=class extends OfflineAudioContext {constructor(){super(2,144000,48000)}};
          bus.init();
        } finally {window.AudioContext=real; clearInterval(bus.napTimer);}
        bus.nap='waking';
        const cue=tavernSound(bus,a.signal,new EventTarget());
        bus.lastBig=-2000;
        let hit=0;
        if (name==='tap') bus.tapHit({n:15,voice:1,stage:3,crit:true});
        else if (name==='finale') hit=bus.celebrate(5,'combo',{tier:5});
        else cue(name,name==='clear'?'S':'high');
        const out=await bus.ctx.startRendering();
        a.abort();
        let peak=0,energy=0;
        for (let n=0;n<2;n++) for (const v of out.getChannelData(n)) {
          peak=Math.max(peak,Math.abs(v)); energy+=v*v;
        }
        values.push({name,hit,peak:+peak.toFixed(4),rms:+Math.sqrt(energy/288000).toFixed(5)});
      }
      return values;
    })()`);
    for (const m of levels) assert(m.rms>.0001 && m.peak<=1,JSON.stringify(m));
    assert.equal(levels.at(-1).hit,1.1);
    console.log('ok   offline Web Audio through master and limiter',levels);
    if (!flag('music') && !flag('local-music')) return;
  }
  if (flag('music') || flag('local-music')) {
    const sizes=[[320,568],[844,390],[768,1024],[390,844]];
    const resize=(width,height)=>page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
    const key=name=>'#music-panel [data-record="'+name+'"]';
    const mini=name=>'#music-mini [data-record="'+name+'"]';
    const audio=q('#music-audio');
    const track=n=>'.record-tracks [data-track="'+n+'"]';
    const selected=n=>q(track(n)+'[aria-current]');
    const playing=audio+'.currentTime>0.05 && !'+audio+'.paused';
    const rows="document.querySelectorAll('.record-tracks [data-track]').length";
    const startSwitch=()=>E(`window.oldDeck=${audio}; window.beforeSwitch=oldDeck.currentTime; window.oldSource=oldDeck.src;
        window.interruptions=0;
        for (const event of ['pause','emptied']) oldDeck.addEventListener(event,()=>window.interruptions++,{once:true})`);
    const checkSwitch=async()=>{
      await wait('oldDeck.currentTime>beforeSwitch+.15','music advances across the switch');
      assert(await E(`oldDeck===${audio} && oldDeck.src===oldSource && !oldDeck.paused && !interruptions &&
        document.querySelectorAll('#music-audio').length===1`),'same playing source across the switch');
    };
    const switchTo2D=async()=>{
      await startSwitch();
      await action('retro');
      await wait('!'+q('#ult-room')+' && '+q('#music-mini[data-playing]'),'2D mini player');
      await checkSwitch();
      await visible(mini('resume'));
      if (!phone && !flag('calm')) {
        try {
          await wait(q('#phase')+'.textContent==="ARENA LIVE"','live arena');
        } catch (error) {
          // LIVE needs the shared analyser to hear the music (music-signal.js). Report only flags and levels, so a CI
          // runner (no audio device on Windows) shows which part is missing: the page, the context, or the signal.
          // (reads per second: the 2D arena's calls, so a view that never reads shows as 0)
          const why=await E(`import('/js/music-signal.js').then(async m=>{
            const before=m.musicSignalState?.().calls;
            await new Promise(r=>setTimeout(r,1000));
            const f=m.musicFrame(), a=${audio};
            return {phase:${q('#phase')}?.textContent,hidden:document.hidden,visibility:document.visibilityState,
              activated:navigator.userActivation?.hasBeenActive,analysis:m.musicSignalState?.(),
              readsPerSecond:m.musicSignalState?.().calls-before-1,
              arena:document.getElementById('arena')?.arenaState?.(),
              signal:{playing:f.playing,active:f.active,level:+f.level.toFixed(3)},
              media:{paused:a.paused,muted:a.muted,volume:+a.volume.toFixed(3),ready:a.readyState,capture:typeof a.captureStream}};
          })`).catch(e=>({diagnostic:String(e.message||e).slice(0,120)}));
          error.message+=' '+JSON.stringify(why);
          throw error;
        }
      }
      await click(mini('resume'));
      await wait(audio+'.paused','pause from mini player');
      await click(mini('resume'));
      await wait(playing,'resume from mini player');
      if (phone) {
        await click('#m-open-menu');
        await sleep(400);
      }
      await click(phone?'#m-music.music-entry':'#btn-music.music-entry');
      await wait(q('#music-dialog[open] #music-panel[data-playing]'),'2D music dialog');
      assert(await E('oldDeck.src===oldSource && oldDeck.currentTime>beforeSwitch'));
    };
    const picture=async name=>{await sleep(500); await shot('music-'+name);};
    const checkKeys=async()=>{
      await checkHome();
      for (const name of ['folder','play','prev','next']) await visible(key(name));
      assert(await E(q('.record-tracks')+'.clientHeight>42'),'at least one visible row');
      assert(await E(q('.record-controls')+'.scrollWidth<='+q('.record-controls')+'.clientWidth+1'),'record keys fit');
    };
    if (flag('local-music')) await E(`(() => {
      const f=window.fetch, revoke=URL.revokeObjectURL;
      window.localCalls=[]; window.released=0;
      window.fetch=(url,options)=>{
        if (!new URL(url.url || url,location.href).pathname.startsWith('/api/music')) return f(url,options);
        window.localCalls.push(options?.method||'GET');
        return Promise.resolve(new Response('{}',{status:404}));
      };
      URL.revokeObjectURL=url=>{ if (url===window.currentLocal) window.released++; revoke.call(URL,url); };
    })()`);
    await picture('desk');
    if (!phone && !flat) await prop('music');
    else await action('music');
    await mode('music');
    await wait(q(key('folder')+':enabled'),'music folder picker');
    await sleep(760);
    await picture('empty');
    if (flag('local-music')) {
      const {tone}=await import('./lib/music-fixture.mjs');
      await E(`(()=>{
        const bytes=Uint8Array.from(atob('${tone(220,18).toString('base64')}'),c=>c.charCodeAt(0));
        const input=document.querySelector('.record-library input');
        const dt=new DataTransfer();
        for (let i=0;i<172;i++) {
          const name=i===170?'notes.md':i===171?'.hidden.wav':'Song '+i+'.wav';
          const file=new File([i<2||i>=168?bytes:new Uint8Array()],name);
          Object.defineProperty(file,'webkitRelativePath',{value:'Vinyl/'+(i>100?'B/':'A/')+name});
          dt.items.add(file);
        }
        input.files=dt.files;
        input.dispatchEvent(new Event('change'));
      })()`);
      await wait(selected(0),'local track');
      assert.equal(await E(rows),80);
      await checkKeys();
      await click(key('play'));
      await wait(playing,'local track playing');
      await E('window.currentLocal='+audio+'.src');
      await click(key('prev'));
      await wait(selected(169)+' && '+playing,'last local track');
      assert.equal(await E(rows),10);
      assert.equal(await E('window.released'),1);
      await picture('local');
      await click(key('earlier'));
      assert.equal(await E(rows),80);
      await click(key('more'));
      await wait(selected(169),'page of playing track');
      await E('window.currentLocal='+audio+'.src');
      await action('back');
      await mode('desk');
      await switchTo2D();
      assert(await E('oldDeck.src===currentLocal && released===1 && '+selected(169)+'!==null'));
      await click(key('eject'));
      await click(key('forget'));
      assert(await E('oldDeck.paused && !oldDeck.getAttribute("src") && released===2'));
      assert.equal(await E(rows),0);
      assert.deepEqual(await E('window.localCalls'),['GET']);
      assert.equal(await externalRequests(),0);
      assert.equal(page.errors.length,0);
      console.log('ok   local playback, 170 tracks, bounded pages, no uploads, same source in 2D, release on disconnect');
      return;
    }
    await click(key('folder'));
    await wait(q('.record-dialog .fb-row'),'folder listing');
    await picture('picker');
    await click('.record-dialog .fb-row',"[...document.querySelectorAll('.record-dialog .fb-row')].find(b=>b.querySelector('.fb-name').textContent==='Vinyl')");
    await wait(q('.record-dialog .fb-path')+'.value.endsWith("Vinyl")','selected test folder');
    await click('.record-dialog .fb-choose');
    try {
      await wait(selected(0),'music list');
    } catch (error) {
      // Limit browser diagnostics to exception types and source locations.
      for (const issue of page.errors) {
        const type = issue.match(/\b(?:Reference|Type|Range|Syntax)Error\b/)?.[0] || 'Error';
        const frames = issue.match(/\b[\w-]+\.js:\d+:\d+/g) || [];
        error.message+=' '+type+' '+frames.join(',');
      }
      throw error;
    }
    assert.equal(await E(rows),3);
    assert.equal(await E(q(track(2)+' small')+'.textContent'),'Side B');
    assert(await E(audio+'.paused'),'do not autoplay on folder selection');
    try {
      await checkKeys();
    } catch (error) {
      // Report only geometry if the first layout blocks the later phone checks.
      if (phone) for (const [width,height] of sizes) {
        await resize(width,height);
        await sleep(500);
        const box=await E(`(() => {
          const home=${q('.ult-home')}, controls=${q('.record-controls')};
          const r=home.getBoundingClientRect();
          return {width:innerWidth,height:innerHeight,back:[r.width,r.height],
            hit:home.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
            overflow:controls.scrollWidth-controls.clientWidth,rowsHeight:${q('.record-tracks')}.clientHeight};
        })()`);
        console.log('music layout',JSON.stringify(box));
      }
      throw error;
    }
    await click(key('play'));
    await wait(playing,'audio stream');
    await wait(q('.ult-player[data-playing]'),'spinning vinyl');
    await E("import('/js/music-signal.js').then(m=>{window.readSignal=m.musicFrame})");
    await wait('readSignal().playing && readSignal().active && readSignal().bass>.1','low tone in the shared analyser');
    console.log('ok   signal from the 96 Hz music fixture');
    await sleep(1200);
    await picture('playing');
    if (!flat) {
      const passes=await E('window.roomPasses');
      await expectAnimated();
      assert.equal(await E('window.roomPasses'),passes,'spinning disc reuses room lighting');
      assert.deepEqual(await E('window.glIssues'),[]);
    }
    await click(key('play'));
    await wait(audio+'.paused','pause');
    await wait('!readSignal().playing && !readSignal().active && readSignal().bass===0','silent analyser on pause');
    const range=q('.record-line input');
    await E(range+'.value=510;'+range+'.dispatchEvent(new Event("input"))');
    await wait('Math.abs('+audio+'.currentTime-10.2)<.15','seek');
    await click(key('next'));
    await wait(selected(1)+' && '+playing,'next');
    await click(key('prev'));
    await wait(selected(0)+' && '+playing,'previous');
    await E(audio+'.currentTime='+audio+'.duration-.25');
    await wait(selected(1)+' && '+playing,'continuous playback');
    await click(track(2));
    await wait(selected(2)+' && '+playing,'nested song');
    await click(key('refresh'));
    await wait(q(key('refresh')+':enabled')+' && '+selected(2)+' && '+playing,'refresh while playing');
    await action('back');
    await mode('desk');
    await action('resume');
    await mode('log');
    await wait(playing,'sound in log');
    // The phone's mini player slides in with the log panel.
    if (phone) await wait('!'+q('.log-panel')+'.getAnimations().some(a=>a.transitionProperty==="translate")','mini player at rest');
    await visible(mini('open'));
    assert(await E(q(mini('open'))+'.textContent.includes("Signal & Rain")'),'log mini player title');
    if (phone) {
      await action('back');
      await mode('desk');
    } else await action('more');
    await action('music');
    await mode('music');
    await wait(selected(2)+' && '+playing,'player still active after the log');
    await click(key('play'));
    await wait(audio+'.paused','pause before layouts');
    // 5.1 s on the track as long as it is (the seek bar runs 0-1000 over its duration)
    await E(range+'.value=Math.round(5.1/'+audio+'.duration*1000);'+range+'.dispatchEvent(new Event("input"))');
    await wait('Math.abs('+audio+'.currentTime-5.1)<.15','nested track bookmark');
    await click(key('currentStar'));
    await wait(q(key('currentStar')+'[aria-pressed=true]'),'favorite the bookmarked track');
    if (phone) {
      let layoutError;
      for (const [width,height] of sizes) {
        await resize(width,height);
        await picture('view-'+width);
        try {
          await checkKeys();
        } catch (error) {
          if (error.code!=='ERR_ASSERTION') throw error;
          layoutError ||= error;
          console.log('music layout',JSON.stringify({width,height,failed:true}));
        }
      }
      if (layoutError) throw layoutError;
    }
    await click(key('eject'));
    await action('back');
    await mode('music');
    await action('back');
    if (!phone) {
      await mode('log');
      await action('back');
    }
    await mode('desk');
    await reload();
    await renderer();
    await wait("!document.getElementById('ult-arrival').open",'room visible after restoring the player');
    const restoredLog=await E("document.documentElement.dataset.tavern==='log'");
    await wait(q('#music-mini:not([hidden])')+' && '+audio+'.paused && !'+audio+'.hasAttribute("src")','passive restore before opening');
    if (restoredLog) await action(phone?'back':'more');
    await action('music');
    await mode('music');
    await wait(selected(2),'restore the bookmarked track');
    assert(await E('!!'+q(key('currentStar')+'[aria-pressed=true]')),'restore the favorite');
    assert(await E(audio+'.paused && !'+audio+'.getAttribute("src")'));
    assert.equal(await E(q('.record-line time')+'.textContent'),'0:05');
    await click(key('play'));
    await wait(playing+' && '+audio+'.currentTime>=5','resume at bookmark',3000);
    assert(await E(audio+'.currentTime<7 && '+selected(2)+'!==null'),'resume on the same track near 5.1 s');
    await action('back');
    if (restoredLog && !phone) {
      await mode('log');
      await action('back');
    }
    await mode('desk');
    await switchTo2D();
    await click(key('close'));
    if (phone && await E(q('#m-main')+'.classList.contains("dim")')) {
      // The menu covers most of the screen. Tap the visible part of the scrim.
      const tap=await E(`(() => {
        const scrim=${q('#m-scrim')}, r=scrim.getBoundingClientRect();
        const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2, y=r.top+r.height/2;
        return document.elementFromPoint(x,y)===scrim ? {x,y} : null;
      })()`);
      assert(tap,'menu scrim reachable beside the music entry');
      await press(tap);
      await wait('!'+q('#m-main')+'.classList.contains("dim")','menu closed');
    }
    await click(mini('open'));
    await wait(selected(2)+' && '+playing,'reopen the player from the mini bar');
    await click(key('close'));
    await click(mini('skip'));
    await wait(playing+' && '+q(mini('open'))+'.textContent.includes("夜の港")','mini next wraps to the first song');
    await startSwitch();
    if (phone) {
      await click('#m-open-menu');
      await sleep(400);
    }
    await click('#btn-options');
    await click('.opt-tab[data-id="visual"]');
    await click('#opt-ultimate');
    await renderer();
    await wait("!document.getElementById('ult-arrival').open",'room ready to reopen');
    await mode('desk');
    await action('music');
    await mode('music');
    await checkSwitch();
    await wait(selected(0)+' && '+playing,'same track back in the tavern');
    await click(key('eject'));
    await click(key('forget'));
    await wait(audio+'.paused && !'+audio+'.getAttribute("src") && !'+rows+' && '+q('#music-mini')+'.hidden','forget and stop');
    assert(await E('fetch("/api/music").then(r=>r.json()).then(d=>!d.folder && !d.tracks.length)'),'server folder disconnected');
    assert.equal(await externalRequests(),0);
    assert.equal(page.errors.length,0);
    console.log('ok   music folder, seek, track changes, log, bookmark, mini bar, 2D round trip and disconnect');
    return;
  }
  if (flag('tools')) {
    assert(phone,'--tools needs --phone');
    await action('resume');
    await mode('log');
    await sleep(700);
    await click('#input');
    await page.send('Input.insertText',{text:'Draft'});
    const row=q('.input-tools');
    await wait(row+'.scrollWidth>'+row+'.clientWidth','tools overflow');
    await shot('tools-first');
    await swipe('.input-tools','left');
    await mode('log');
    assert(await E(row+'.scrollLeft>30'),'a touch drag scrolls the tool row');
    await E(row+'.scrollLeft=0');
    await sleep(220);
    for (const [width,height] of [[370,800],[320,568],[844,390]]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      await sleep(560);
      await checkHome();
      const overflow=await E(row+'.scrollWidth>'+row+'.clientWidth+1');
      assert.equal(await E(q('.ult-tools-page')+'.hidden'),!overflow,'show arrows only when needed');
      if (overflow) await visible('.ult-tools-page');
      const seen=new Set();
      const buttons=await E(`[...${row}.querySelectorAll('.tool-btn')].filter(b=>b.clientWidth).map(b=>b.id)`);
      for (let i=0;i<10;i++) {
        const onScreen=await E(`(() => {
          const strip=${row}.getBoundingClientRect();
          return [...${row}.querySelectorAll('.tool-btn')].filter(b=>{
            const r=b.getBoundingClientRect();
            return r.width && r.left>=strip.left-1 && r.right<=strip.right+1
              && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
          }).map(b=>b.id);
        })()`);
        onScreen.forEach(id=>seen.add(id));
        if (onScreen.includes('btn-model')) break;
        await click('.ult-tools-page');
        await sleep(350);
      }
      assert.deepEqual(buttons.filter(id=>!seen.has(id)),[],'reachable tools at '+width);
      await shot('tools-end-'+width);
      await click('#btn-model');
      await wait(q('#model-menu:not([hidden])'),'model menu');
      await sleep(240);
      await shot('tools-model-'+width);
      await keypress('Escape');
      await wait(q('#model-menu[hidden]'),'model closed');
      await mode('log');
      if (overflow) await click('.ult-tools-page');
      await wait(row+'.scrollLeft<2','return to first tools');
      assert.equal(await E(q('#input')+'.value'),'Draft');
    }
    await action('back');
    await mode('desk');
    assert.equal(page.errors.length,0);
    console.log('ok   tool swipes, paging, all buttons, model, draft and back');
    return;
  }
  if (flag('busy')) {
    const busy='document.body.classList.contains("busy")';
    const approval=q('#encounter:not([hidden])');
    const port=Number(new URL(base).port);
    const gameState=async name=>{
      const {casino}=await request(port,'GET','/api/casino');
      const {id,step,phase,done}=casino[name];
      return {id,step,phase,done};
    };
    const ask=async (game,controls)=>{
      const before=await gameState(game);
      const route=await E('window.mockTurn');
      assert(/^\/api\/sessions\/[^/]+\/turn$/.test(route),'mock session');
      await request(port,'POST',route,{content:'[skill-repeat] test'});
      for (let i=0;i<2;i++) {
        await wait(approval,'waiting for approval over '+game);
        await wait(q('#encounter:not(.arming):not([hidden])'),'armed');
        assert(await E('getComputedStyle('+q(controls)+').visibility==="hidden"'),'approval takes priority');
        assert(await E(`['fx','banner','cutin','colorwash'].every(id=>getComputedStyle(document.getElementById(id)).visibility==='hidden')`),
          'payout effects leave the approval text clear');
        await visible('#enc-deny');
        if (!i) await shot('busy-'+game+'-approval');
        await click('#enc-deny');
      }
      await wait('!'+approval+' && !'+busy,'finished both approvals');
      await wait('getComputedStyle('+q(controls)+').visibility==="visible"','same controls after approval');
      assert.deepEqual(await gameState(game),before,'no new bet on approval');
    };
    await E(`(() => {
      const send=window.fetch;
      window.wagers=0;
      window.fetch=function(url,opts) {
        if (opts?.method==='POST' && String(url).endsWith('/turn')) window.mockTurn=new URL(url,location.origin).pathname;
        if (opts?.method==='POST' && String(url).endsWith('/api/casino')) window.wagers++;
        return send.apply(this,arguments);
      };
    })()`);
    await E(`(async () => {
      const {Games}=await import('/js/ultimate/games.js');
      const down=Games.prototype.down;
      Games.prototype.down=function(e) {
        window.testTable=this;
        return down.call(this,e);
      };
    })()`);
    await action('resume');
    await mode('log');
    await submit('[say] '+('mock work '.repeat(1050)).trim());
    await wait(busy,'mock work');
    await action('back');
    for (const game of ['double','slot','holdem']) {
      await action(game);
      await mode(game);
      await wait(q('#ult-room[data-play="'+game+'"]:not([data-travelling])'),'settled at '+game);
      await readyToPlay('amount');
      await noPanel();
      if (game!=='holdem') {
        await action('back');
        await heading(0);
      }
    }
    await shot('busy-lobby');
    const chip=await E(`(({x,y})=>({x,y}))(${hasPlay('chip-1')}.getBoundingClientRect())`);
    if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[chip]});
    else await page.send('Input.dispatchMouseEvent',{...chip,type:'mousePressed',button:'left',clickCount:1});
    await wait('window.testTable?.press?.obj.userData.key==="chip-1"','chip depressed');
    await wait('testTable.casino.balancePending','work reward while holding a chip');
    await sleep(180);
    if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    else await page.send('Input.dispatchMouseEvent',{...chip,type:'mouseReleased',button:'left',clickCount:1});
    await wait(q('.cz-buyin .chip:nth-of-type(2).on')+' && !testTable.dirty','chosen chip after reward');
    await hit('start');
    await readyToPlay('peek-0');
    assert(await E(busy),'dealt during work');
    await shot('busy-holdem');
    await hit('peek-0');
    await wait('testTable.lifted?.index===0','inspecting a card during work');
    await E(`void (window.dealSnapshot={actions:testTable.actions,version:testTable.kit.texture.version,
      balance:testTable.casino.econ.dopa})`);
    await wait('testTable.casino.econ.dopa!==dealSnapshot.balance && testTable.kit.texture.version>dealSnapshot.version',
      'the printed balance follows work rewards');
    assert(await E('testTable.actions===dealSnapshot.actions && testTable.lifted?.index===0'),
      'updating the balance kept the card lifted and all targets in place');
    await E('delete window.dealSnapshot');
    await hit('peek-0');
    // The mock streams thousands of small chunks. In a software-rendered
    // browser the timers can take longer than the nominal streaming rate.
    await wait('!'+busy,'mock reply complete',90000);
    await mode('holdem');
    await ask('holdem','#ult-play');
    await mode('holdem');
    await hit('peek-0');
    await action('back');
    await action('retro');
    await wait('!'+q('#ult-room'),'retro');
    await sleep(450);
    if (phone) await E(`import('/js/app-state.js').then(({settings})=>{settings.autoArena=true;})`);
    await submit('[say] '+('mock work '.repeat(440)).trim());
    await wait(busy,'2D work');
    if (phone) {
      await wait(q('#m-side')+'.getBoundingClientRect().left<10','automatic switch to 2D ARENA');
      await sleep(500);
    }
    await shot('busy-tap');
    for (const n of [2,3,4]) {
      await click('.cz-tab:nth-child('+n+')');
      await wait(q('.cz-panel:not([hidden]) .cz-body > *'),'playing during work');
    }
    const start=q('.cz-stake-row .main:enabled');
    await wait(start,'2D bet');
    await E(start+'.scrollIntoView({block:"nearest",behavior:"instant"})');
    await sleep(350);
    const target=await E(`(({x,y,width,height})=>({x:x+width/2,y:y+height/2}))(${start}.getBoundingClientRect())`);
    const amount=q('.cz-amount input')+'.valueAsNumber';
    const stake=await E(amount);
    if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[target]});
    else await page.send('Input.dispatchMouseEvent',{...target,type:'mousePressed',button:'left',clickCount:1});
    await wait('testTable.casino.stakePress && testTable.casino.balancePending','2D reward during press');
    assert.equal(await E(amount),stake,'stable amount under the finger');
    if (phone) await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    else await page.send('Input.dispatchMouseEvent',{...target,type:'mouseReleased',button:'left',clickCount:1});
    await wait(q('.sl-offer:enabled'),'slot started during work');
    assert.equal((await request(port,'GET','/api/casino')).casino.slot.bet,stake,'the 2D bet matched the displayed amount');
    assert(await E(busy),'slot bet during work');
    await shot('busy-slot');
    await wait('!'+busy,'2D reply complete',60000);
    if (phone) {
      await sleep(2500);
      await visible('.cz-tab');
    }
    if (!phone) {
      await click('#input');
      await page.send('Input.insertText',{text:'draft'});
      assert(await E('!!'+q('.cz-panel[data-game="slot"]:not([hidden]) .sl-offer')),'typing keeps the table');
    }
    await ask('slot','.cz-panel');
    assert.equal(await E('window.wagers'),2,'one wager per game');
    await click('.cz-tab:first-child');
    assert(await E(q('.cz-panel')+'.hidden'),'TAP returns to the live scene');
    assert.equal(page.errors.length,0);
    console.log('ok   busy games, hand and slot across approvals, no extra bets');
    return;
  }
  if (flag('escape')) {
    await E(`(() => {
      window.stopRequests=0;
      const send=window.fetch;
      window.fetch=function(url,options) {
        if (options?.method==='POST' && /[/](abort|stop)$/.test(String(url))) window.stopRequests++;
        return send.apply(this,arguments);
      };
    })()`);
    await action('resume');
    await mode('log');
    for (const desk of [true,false]) {
      await sleep(650);
      await submit('[say] '+('mock work '.repeat(550)).trim());
      await wait('document.body.classList.contains("busy")','running mock turn');
      if (desk && !phone && !flat) {
        await heading(0);
        await click('#input');
        await action('tap');
        await wait(q('.ult-rush:not([hidden])'),'bell without leaving the log');
        await mode('log');
        assert.equal(await E("[...document.querySelectorAll('.ult-tables button')].filter(b=>b.getClientRects().length).length"),1,'only TAP beside the log');
        assert(await E("document.activeElement===document.getElementById('input')"),'TAP retains the typing focus');
        assert(!await E(q('#ult-room')+".hasAttribute('data-travelling')"),'no camera change during work');
      }
      await keypress('Escape');
      await keypress('Escape');
      if (desk) {
        await mode('desk');
        await action('resume');
        await mode('log');
      }
      await E(`document.dispatchEvent(new KeyboardEvent('keydown',{code:'Period',ctrlKey:true,shiftKey:true,repeat:true,bubbles:true}));true`);
      await sleep(450);
      assert(await E('document.body.classList.contains("busy")'),'Esc leaves the turn running');
      assert.equal(await E('window.stopRequests'),desk?0:1,'no stop request from Esc or a held key');
      if (desk) {
        for (const type of ['keyDown','keyUp']) await page.send('Input.dispatchKeyEvent',{type,key:'>',code:'Period',modifiers:10,windowsVirtualKeyCode:190});
      } else await click('#btn-stop');
      await wait('!document.body.classList.contains("busy")','intentional stop');
      assert.equal(await E('window.stopRequests'),desk?1:2,'exactly one intentional stop');
      if (desk) {
        if (phone) await action('back');
        await action('retro');
        await wait('!'+q('#ult-room'),'retro after stop');
      }
    }
    assert.equal(page.errors.length,0);
    console.log('ok   Esc during 3D and 2D work, explicit keyboard and button stops');
    return;
  }
  if (flag('world') || flag('effects')) {
    await E(`(async () => {
      const {Shift}=await import('/js/ultimate/shift.js');
      const update=Shift.prototype.update;
      window.sceneDemo='idle';
      window.trigger=(...args)=>{};
      window.testCard=null;
      const res={rank:'S',cleared:true};
      const pf={crunched:6,total:10,walls:[{broken:true},{broken:true},{cached:true},{cached:false}]};
      const th={nodes:Array(18),milestone:3};
      const wr={loot:139,tokens:71,lastJackpot:10,nextJackpot:80,glow:.72};
      const group=n=>new Map(Array.from({length:n},(_,i)=>[i,{}]));
      const pm={lanes:group(5)}, swarmBoard={agents:group(8)};
      const raidPhase=()=>({members:[{},{},{}]});
      Shift.prototype.update=function(t,a,soft,hit,uniforms) {
        const preview=Object.create(a);
        Object.assign(preview,{scene:sceneDemo,pf,th,wr,res,pm,swarmBoard,raidPhase,tl:{cur:testCard,queue:[]},
          idle:window.typing||{},enc:{risk:'high'},quiet:window.idleTime||0});
        update.call(this,t,preview,soft,hit,uniforms);
        const e=this.events;
        window.trigger=(...args)=>e.celebrate(performance.now()/1000,...args);
        window.atmosphere={scene:this.phase,t:uniforms.work.value.z,mode:uniforms.work.value.x,angle:this.drive,
          job:e.job,drop:e.drop,stage:e.stage,charge:e.charge,shown:e.shown,escorts:e.count,mask:e.show?.mask,elapsed:e.elapsed,serial:e.serial};
      };
    })()`);
    await wait('window.atmosphere','world motion');
    await shot('world-idle');
    const before=await E('[roomPasses,atmosphere.angle]');
    for (const phase of phases.slice(1)) {
      await E('window.sceneDemo='+JSON.stringify(phase));
      await wait('atmosphere.scene===sceneDemo && atmosphere.t>.65 && atmosphere.mode>0','effect '+phase);
      const escorts={workflow:3,party:5,swarm:8}[phase];
      if (escorts) assert.equal(await E('atmosphere.escorts'),escorts,phase+' escort count');
      await shot('world-'+phase);
      await mode('desk');
      await noPanel();
    }
    if (flag('effects')) {
      for (const [i,job] of jobs.entries()) {
        await E("window.sceneDemo='tool'; window.testCard={kind:"+JSON.stringify(job)+
          ",phase:'work',grand:"+(i+1)+",r:{tier:4},act:{beats:1,shown:0}}");
        await wait('atmosphere.job==='+JSON.stringify(job)+' && atmosphere.drop===1 && atmosphere.stage==='+(i+1),'insert '+job);
        await E('testCard.act.beats++; testCard.act.shown++');
        await wait('atmosphere.shown===1','live tool beat');
        await shot('job-'+job);
      }
      await E("window.testCard=null; window.sceneDemo='idle'; window.typing={power:4096,combo:60}");
      await wait('atmosphere.charge>.8 && atmosphere.drop===0','typing charge');
      await shot('world-typing');
      await E("window.sceneDemo='write';window.typing=null;window.idleTime=81");
      await wait('atmosphere.charge<.02 && atmosphere.drop===1','quiet');
      await shot('world-wait');
      await E("window.sceneDemo='idle';window.idleTime=0");
      for (const [i,type] of patterns.entries()) {
        await E("trigger(5,'special',["+JSON.stringify(type)+"],5)");
        await wait('atmosphere.mask==='+(1<<i)+' && atmosphere.elapsed>.61','pattern '+type);
        await shot('fx-'+type);
      }
      const serial=await E('atmosphere.serial');
      await E("import('/js/celebrate.js').then(m=>m.celebrate(5,'GUILD',{kind:'finale',tier:5}))");
      await wait('atmosphere.serial>'+serial+' && atmosphere.elapsed>.53','live celebration');
      await shot('fx-finale');
      console.log('ok   all eight tool acts, typing, all eight celebrations and finale');
    }
    assert.deepEqual(await E('window.glIssues'),[]);
    assert.equal(await E('window.roomPasses'),before[0],'activity does not rebake the room');
    assert(await E('atmosphere.angle')>before[1]);
    assert.equal(page.errors.length,0);
    assert.equal(await externalRequests(),0);
    console.log('ok   ten ARENA phases with cached room depth, no game overlay');
    return;
  }
  if (flag('rewards')) {
    const {checkRewards}=await import('./lib/ultimate-rewards.mjs');
    await checkRewards({E,q,wait,action,mode,shot,heading,readyToPlay,press,phone,calm:flag('calm')});
    assert.equal(page.errors.length,0,'reward JS errors');
    assert.equal(await externalRequests(),0);
    return;
  }
  if (flag('handoff')) {
    if (!phone) {
      await action('resume');
      await mode('log');
      await heading(0);
    }
    // Pause the local report at known points, independently of GPU speed.
    await E(`(async()=>{
      const {HostMotion}=await import('/js/ultimate/host.js');
      const {framing}=await import('/js/ultimate/motion.js');
      const c=document.querySelector('#ult-room canvas'),gl=c.getContext('webgl2');
      const f=framing(c.clientWidth/c.clientHeight,${phone?"'desk',true":"'log',false"});
      const px=c.height/(f.z*f.lens);
      const centre=c.width*(.5-.5*f.pan)-f.x*px;
      // Scan from the light fabric to the dark outer seam below the cuffs.
      // Measure the median edge on five rows before the framebuffer clears.
      function coat() {
        const w=Math.round(.125*px),data=new Uint8Array(w*5*4),edges=[];
        gl.readPixels(Math.round(centre+.145*px),Math.round(c.height*.5+(.816-f.y)*px)-2,
          w,5,gl.RGBA,gl.UNSIGNED_BYTE,data);
        for(let row=0;row<5;row++) {
          let i=0;
          while(i<w && data[4*(row*w+i)]>93)i++;
          edges.push(i);
        }
        return edges.sort((a,b)=>a-b)[2]/px;
      }
      const step=HostMotion.prototype.action;
      window.coatEdges=[];
      HostMotion.prototype.action=function() {
        if (!this.busy) this.play('report',0);
        if (window.reportTime!==window.reportAt && window.reportAt<1.58) {
          queueMicrotask(()=>coatEdges.push(coat()));
        }
        window.reportTime=window.reportAt;
        return step.call(this,window.reportAt);
      };
      window.reportAt=0;
    })()`);
    for (const [name,at] of [['start',.14],['mid',.96],['reach',1.54],['release',1.59],['desk',2.31]]) {
      await E('window.reportAt='+at);
      await wait('reportTime==='+at,'report '+name);
      await wait(q('#ult-room')+'.dataset.gesture==="'+(at<1.58?'give':'slide')+'"','report pose');
      await shot('report-'+name);
    }
    const edges=await E('coatEdges.map(n=>Math.round(n*1000))');
    assert.equal(edges.length,3);
    assert(edges.every(n=>n>20 && n<105) && Math.max(...edges)-Math.min(...edges)<9,
      'the lower coat stays in place while the hands advance 20 cm (mm): '+edges);
    assert.equal(await E("document.querySelector('#ult-room canvas').getContext('webgl2').getError()"),0);
    assert.deepEqual(await E('glIssues'),[]);
    assert.equal(page.errors.length,0);
    console.log('ok   delivery from both hands to the counter');
    return;
  }
  if (flag('motion')) {
    await E(`(async () => {
      const {HostMotion}=await import('/js/ultimate/host.js');
      const pose=HostMotion.prototype.pose;
      window.trace=[];
      HostMotion.prototype.pose=function(t,action,u) {
        pose.call(this,t,action,u);
        const {face,head,breath}=u;
        const [x,y,blink]=face.value.toArray();
        trace.push({x,y,blink,roll:head.value.x,curl:head.value.z,sway:breath.value});
        if (window.fixed!=null) face.value.z=window.fixed;
        if (window.strokes?.length<5) {
          // Sample both sides of an eighth-second ink change. The tips
          // still sway in the vertex shader, so compare the same tiny
          // time interval within and across the two drawings.
          head.value.set(0,0,0);
          face.value.set(0,0,0,0);
          breath.value=0;
          u.time.value=1.124+strokes.length*.0005;
          queueMicrotask(()=>{
            const c=document.querySelector('#ult-room canvas'), gl=c.getContext('webgl2');
            const scale=c.height/${phone?1.56:1.375};
            const w=Math.round(.17*scale),h=Math.round(.143*scale);
            const sample=new Uint8Array(w*h*4),edge=[];
            gl.readPixels(Math.round(c.width/2-.267*scale),Math.round(c.height/2+.15*scale),
              w,h,gl.RGBA,gl.UNSIGNED_BYTE,sample);
            for(let j=0;j<h;j++){
              let i=0;
              while(i<w && sample[4*(j*w+i)+1]>55)i++;
              edge.push(i);
            }
            strokes.push(edge);
          });
        }
      };
    })()`);
    await wait('trace.some(v=>v.blink>.85)','blink in motion');
    await wait('trace.some(v=>Math.abs(v.x)>.6)','glance');
    for (const [label,blink] of [['closed',1],['half',.55],['open',0]]) {
      await E('window.fixed='+blink);
      await sleep(320);
      await shot('eyes-'+label);
    }
    await E('window.fixed=null');
    const trace=await E('window.trace');
    for (const name of ['sway','roll','curl','x','blink']) {
      const samples=trace.map(a=>a[name]);
      assert(Math.max(...samples)-Math.min(...samples)>.004,'live host motion '+name);
    }
    await E('window.strokes=[]');
    await wait('strokes.length===5','captured strokes');
    const strokes=await E('window.strokes');
    const deltas=strokes.slice(1).map((edge,j)=>edge.filter((x,i)=>x!==strokes[j][i]).length/edge.length);
    const drift=Math.max(deltas[0],deltas[2],deltas[3]);
    assert(drift<.12 && deltas[1]>drift+.16,'stepped outline at rest '+JSON.stringify(deltas));
    console.log('ok   moving outline with fixed pose, changed rows (%) '+deltas.map(d=>Math.round(d*100)).join(' / '));
    await action('tap');
    await wait('trace.at(-1).y<-.72 && trace.at(-1).x>.75','Kujira looks at the bell');
    await shot('bell-glance');
    assert.equal(page.errors.length,0,'host motion errors');
    assert.equal(await externalRequests(),0);
    console.log('ok   breathing, blink, gaze, hair, head and bell reaction');
    return;
  }
  if (flag('workshop')) {
    const {checkWorkshop}=await import('./lib/ultimate-workshop.mjs');
    const send=(method,route,body)=>request(Number(new URL(base).port),method,route,body);
    await checkWorkshop({page,phone,flat,E,click,shot,sleep,action,mode,wait,q,send});
    assert.equal(page.errors.length,0,'character studio JS errors');
    assert.equal(await externalRequests(),0);
    return;
  }
  if (flag('notices')) {
    const {checkNotices}=await import('./lib/ultimate-notices.mjs');
    await checkNotices({page,phone,E,click,shot,sleep,action,mode});
    assert.equal(page.errors.length,0,'notification JS errors');
    assert.equal(await externalRequests(),0);
    return;
  }
  if (flag('routes') || flag('todo') || flag('tags') || flag('history')) {
    const {checkSessionRoutes,checkTodoPage,checkSessionTags,checkHistoryRecovery}=await import('./lib/ultimate-sessions.mjs');
    const send=(method,route,body)=>request(Number(new URL(base).port),method,route,body);
    const checkPages=flag('history')?checkHistoryRecovery:flag('tags')?checkSessionTags:flag('todo')?checkTodoPage:checkSessionRoutes;
    await checkPages({
      page,phone,flat,layouts:flag('layouts'),E,q,wait,click,shot,visible,mode,swipe,action,heading,hit,send,sleep,keypress,reload,renderer,
    });
    assert.equal(page.errors.length,0,'session navigation JS errors');
    assert.equal(await externalRequests(),0);
    return;
  }
  if (flag('board')) {
    await E(`(async()=>{
      const {NoticeBoard}=await import('/js/ultimate/board.js');
      const sync=NoticeBoard.prototype.sync;
      NoticeBoard.prototype.sync=function() {
        NoticeBoard.prototype.sync=sync;
        window.testBoard=this;
        return sync.call(this);
      };
    })()`);
    if (!phone && flag('layouts')) {
      await page.send('Emulation.setDeviceMetricsOverride',{width:1600,height:800,mobile:false,deviceScaleFactor:1});
    }
    const port=Number(new URL(base).port);
    const send=(method,route,body)=>request(port,method,route,body);
    const groupName='波止場の修復';
    const target=await send('POST','/api/sessions',{groupName,title:'夜間航路とカモメの標識を確認して朝の引き継ぎ用の報告書を準備する'});
    const scrolling=phone && !flag('calm');
    assert(target.id && target.group,'new group in the isolated test server');
    await send('POST','/api/sessions',{group:target.group,title:'桟橋のライトを修理'});
    await send('POST','/api/sessions',{groupName:'航海日誌',title:'海図を更新'});
    await send('POST','/api/sessions',{groupName:'Research & Logs / A very long title for the board',title:'Sound'});
    if (!phone) {
      for (const name of ['機関室','灯台と給水設備','東の連絡橋','Workshop','観測所の引き継ぎと今夜の作業予定']) {
        await send('POST','/api/sessions',{groupName:name,title:'Log'});
      }
    }
    const posted=word=>q('.ult-notes')+'.textContent.includes('+JSON.stringify(word)+')';
    await wait(posted(groupName),'live board');
    if (!phone) await E('window.roomSamples=[]');
    await action('turnLeft');
    await heading(270);
    const sheets=()=>E('({layout:testBoard.layout,points:testBoard.kit.targets.map(o=>o.matrixWorld.elements.slice(12,15))})');
    const wall=await sheets();
    assert(!await E('testBoard.titles.mesh'),'the wall at a distance uses static text');
    await shot('board-wall');
    if (!phone) {
      const pan=await E('roomSamples.splice(0)');
      assert(pan.length,'turning the camera repaints the room');
      // Sweep across the empty windows on both sides without clicking.
      // No moving props, hover changes or view transitions during the sweep.
      const [width,height]=await E('[innerWidth,innerHeight]');
      for (let i=0;i<16;i++) {
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:width*(i%2?.84:.16),y:height*(.32+.012*i)});
        await sleep(54);
      }
      await shot('board-pointer');
      const hover=await E('roomSamples.splice(0)');
      console.log('board   minimum render scale during turn '+Math.min(...pan).toFixed(2)+
        ', pointer '+Math.min(1,...hover).toFixed(2)+', room redraws on pointer move '+hover.length);
      assert.equal(hover.length,0,'ordinary pointer motion reuses the full-resolution room');
      assert.equal(Math.min(...pan),1,'a desktop turn keeps the full buffer');
      await E('delete window.roomSamples');
    }
    await action('sessions');
    if (!phone) await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:612,y:355});
    await mode('board');
    await heading(270);
    await visible('.ult-index');
    await visible('.ult-board[data-level="groups"] .ult-book-level');
    assert.deepEqual(await sheets(),wall,'walking up to the board keeps every sheet in its original place');
    assert.equal(await E('testBoard.titles.lines.length'),scrolling?1:0,'only the long session preview scrolls');
    await shot('board-groups');
    const countNotes=()=>E("document.querySelectorAll('.ult-notes button').length");
    if (!phone) {
      assert.equal(await countNotes(),9,'all eight groups and ungrouped fit together');
      await E('window.roomSamples=[]');
      for (const n of [7,0,6,1]) {
        const {x,y}=await E(hasPlay('note-'+n)+'.getBoundingClientRect().toJSON()');
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
        await wait(q('#ult-room')+'.dataset.point==="note-'+n+'"','hover over note '+n);
        await expectAnimated();
      }
      const highlights=await E('window.roomSamples');
      await E('delete window.roomSamples');
      assert(highlights.length>0 && highlights.every(scale=>scale===1),'paper highlights preserve detail');
    }
    assert(await E(q('#switcher')+'.hidden'),'board uses the physical wall');
    await E(`window.sawFold=false;new MutationObserver(records=>{
      if(records.some(r=>r.oldValue!==null) || document.querySelector('.ult-board[data-unfolding]')) window.sawFold=true;
    }).observe(document.querySelector('.ult-board'),{attributeFilter:['data-unfolding'],attributeOldValue:true})`);
    await hit('note-0');
    await wait(posted('夜間航路'),'group members');
    await wait('window.sawFold && '+q('.ult-board[data-level="sessions"]:not([data-unfolding])'),'session slips unfold');
    assert.equal(await countNotes(),wall.points.length+2,'members appear below their jacket');
    assert(await E(posted('航海日誌')),'other groups stay on the wall');
    assert.equal(await E('testBoard.titles.lines.length'),scrolling?1:0,'a short name stays still');
    await shot('board-sessions');
    if (scrolling) {
      const {checkTitleMotion}=await import('./lib/ultimate-sessions.mjs');
      await checkTitleMotion({E,wait,shot,sleep,page});
    }
    await action('create');
    await wait(q('#newsession:not([hidden]) .ns-group-sel')+'?.value==='+JSON.stringify(target.group),'new session inherits the open group');
    await click('#newsession .ns-close');
    await wait(q('#newsession[hidden]'),'cancel session creation');
    await mode('board');
    assert(await E(posted('夜間航路')),'group is preserved on cancel');
    await send('PATCH','/api/groups/'+target.group,{name:'灯台管理'});
    await wait(q('.ult-book-name')+'.textContent==="灯台管理"','group renamed while reading');
    await send('PATCH','/api/sessions/'+target.id,{title:'灯台のレンズを磨く'});
    await wait(posted('レンズ'),'title changed in place');
    assert(!await E('testBoard.titles.mesh'),'a shorter name frees the moving text');
    await keypress('Escape');
    await wait(posted('灯台管理'),'back to the group list');
    await mode('board');
    await hit('note-0');
    await wait(posted('レンズ'),'second opening');
    await wait('!'+q('.ult-board[data-unfolding]'),'slips ready to tap');
    await hit('note-1');
    await mode('log');
    await wait('location.hash.slice(1)==='+JSON.stringify(target.id),'clicked session opens');
    await action('back');
    await mode('desk');
    await heading(0);
    await action('turnLeft');
    await heading(270);
    // Project the first sheet from the bar, without moving to the board.
    const rect=await E(q('#ult-room canvas')+'.getBoundingClientRect().toJSON()');
    const aspect=rect.width/rect.height;
    const pose=framing(aspect,'desk',phone,-quarter,0);
    const camera=new T.PerspectiveCamera(Math.atan(pose.lens/2)*360/Math.PI,aspect,.04,24);
    camera.position.set(pose.x,pose.y,pose.z);
    camera.rotation.set(pose.pitch,-pose.yaw,0,'YXZ');
    camera.updateMatrixWorld();
    const pt=new T.Vector3(...wall.points[0]).project(camera);
    await press({x:(pt.x*.5+.5)*rect.width,y:rect.top+(.5-pt.y*.5)*rect.height});
    await mode('board');
    await heading(270);
    await wait(posted('レンズ'),'direct selection from the bar');
    for (let i=0;i<24;i++) {
      const title=['北側の灯台に届いた報告書を確認して作業日誌にまとめる','Deck lights & power supply / evening inspection'][i] || 'Light '+i;
      await send('POST','/api/sessions',{group:target.group,title});
    }
    await wait('testBoard.limit>10','long list');
    assert(!await E(q('.ult-pages')),'no page controls');
    assert(await countNotes()<=19,'bounded paper meshes');
    await shot('board-full');
    const jump=async key=>{
      await E("document.querySelector('.ult-notes button:not([hidden])').focus({preventScroll:true})");
      await keypress(key);
      await wait('testBoard.drawn==='+ (key==='Home'?'0':'testBoard.limit'),'board '+key);
    };
    if (phone) {
      await swipe('#ult-room canvas','up');
      await mode('board');
      await wait('testBoard.offset>0','vertical swipe scrolls slips');
      await sleep(600);
    } else {
      await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:650,y:400,deltaX:0,deltaY:360});
      await wait('testBoard.offset>0','wheel scrolls slips');
    }
    await jump('End');
    await wait(posted('Light 23'),'last slip is reachable');
    await jump('Home');
    await wait(posted('レンズ'),'first member is reachable');
    if (flag('layouts')) {
      // Reproduce a persistent alert without changing the storage policy
      // or using any real drive information.
      await E(`(async () => {
        const {StorageBar}=await import('/js/storage-bar.js');
        const bar=document.querySelector('.dk-bar');
        if (bar.hidden) StorageBar.prototype.state.call({bar},{low:['X:'],drives:[{drive:'X:',free:2**30}],threshold:5});
      })()`);
      for (const [width,height] of [[320,568],[568,320],[844,390],[768,1024],[1024,768]]) {
        await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
        await sleep(750);
        await heading(270);
        await visible('.ult-index');
        await visible('.ult-book');
        await checkHome();
        assert(await E(`[...document.querySelectorAll('.ult-index button')].filter(b=>b.getClientRects().length).every(b=>{
          const r=b.getBoundingClientRect();
          return r.width>=44 && r.height>=44 && r.left>=0 && r.right<=innerWidth;
        })`),'board actions stay in reach '+width);
        assert(await E(`document.querySelector('.dk-bar').getBoundingClientRect().bottom<=
          document.querySelector('.ult-book').getBoundingClientRect().top`),'alert leaves the board clear');
        assert(await E(`[...document.querySelectorAll('.ult-notes button:not([hidden])')].every((el,i,list)=>{
          const r=el.getBoundingClientRect();
          const above=list.slice(0,i).map(b=>b.getBoundingClientRect()).filter(b=>Math.abs(r.x-b.x)<12);
          return above.every(b=>r.y-b.y>=44) && [-20,0,20].every(dy=>
            document.elementFromPoint(r.x,r.y+dy)===document.querySelector('#ult-room canvas'));
        })`),'paper remains selectable with space between rows at width '+width);
        await shot('board-'+width);
        await jump('End');
        await jump('Home');
        await wait(posted('レンズ'),'return after resize '+width);
      }
      await page.send('Emulation.setDeviceMetricsOverride',{width:phone?390:1440,height:phone?844:900,mobile:phone,deviceScaleFactor:phone?2:1});
      await sleep(750);
      await click('.dk-bar .dk-x');
      await wait(q('#ult-room')+'.getBoundingClientRect().top===0','full canvas restored');
      await heading(270);
    }
    await hit('note-0');
    await wait('!testBoard.expanded.size','fold the first group');
    await hit('note-1');
    await wait(posted('海図'),'second group open');
    await hit('note-0');
    await wait('testBoard.expanded.size===2','independent groups');
    await jump('End');
    await wait(posted('海図'),'second group stays open');
    await shot('board-end-groups');
    if (phone) {
      await swipe('#ult-room canvas','left');
      await mode('log');
      assert(await E('location.hash.slice(1)==='+JSON.stringify(target.id)),'same log after a left swipe');
      await swipe('#transcript','right');
      await mode('board');
      await heading(270);
    }
    await action('search');
    await visible('.sw-card');
    await click('.sw-close');
    await mode('board');
    await send('DELETE','/api/groups/'+target.group);
    await wait('!'+posted('灯台管理'),'removal on wall');
    await action('back');
    await mode('desk');
    await heading(0);
    assert.equal(page.errors.length,0,'board JS errors');
    assert.equal(await externalRequests(),0);
    console.log('ok   live groups, physical wall, inline members, scrolling, rename, removal and search');
    return;
  }
  if (flag('games') || flag('tap')) {
    await tryGames();
    assert.equal(page.errors.length,0,'uncaught page error');
    assert.equal(await externalRequests(),0);
    return;
  }
  for (const s of ['#ult-gm','.ult-tables','.ult-nav','.ult-footer']) await visible(s);
  await shot('desk');
  if (!flat && !flag('work')) {
    for (const [angle,name] of [[90,'arcade'],[180,'workshop'],[270,'dispatch'],[0,'front']]) {
      await action('turnRight');
      await heading(angle);
      await shot(name);
      if (angle) await visible('#ult-ui [data-action="visit"]');
      if (angle===180) {
        // The portrait camera lines up with the radio. A wider window can
        // also see the entrance to the right of the desk.
        await press(phone ? {x:195,y:355} : {x:494,y:346});
        await wait(q('#options:not([hidden]) .opt-card'),'pick the radio');
        await heading(180);
        await click('.opt-close');
        await heading(180);
        if (!phone) {
          await press({x:1024,y:345});
          await wait(q('#guild:not([hidden])'),'pick the guild entrance');
          await heading(180);
          await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
          await wait(q('#guild[hidden]'),'close guild');
          await heading(180);
        }
      }
    }
    await dragRoom();
    await action('turnLeft');
    await heading(270);
    const board = await E('({x:Math.round(innerWidth*.5),y:Math.round(innerHeight*.44)})');
    await press(board);
    await mode('board');
    await heading(270);
    await action('search');
    await wait(q('#switcher:not([hidden]) .sw-card'),'search the session board');
    await click('.sw-close');
    await heading(270);
    await action('back');
    await heading(0);
    console.log('ok   full circle, drag, arrow key, radio, '+(phone?'':'guild entrance, ')+'session board and return to bar');
    if (flag('orbit')) {
      assert.equal(await externalRequests(),0);
      assert.equal(page.errors.length,0,'uncaught page error');
      return;
    }
  }
  if (flag('layouts')) {
    for (const [width,height] of [[320,568],[768,1024],[844,390],[1024,768],[1920,1080]]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<900,deviceScaleFactor:1});
      await sleep(650);
      for (const s of ['#ult-gm','.ult-tables','.ult-nav','.ult-footer']) await visible(s);
      await shot('bar-'+width);
      await action('resume');
      await mode('log');
      await sleep(890);
      await shot('log-'+width);
      for (const s of ['.log-panel','.composer','#input','.ult-home']) await visible(s);
      if (await E("document.documentElement.hasAttribute('data-tavern-phone')")) {
        assert(!await E(q('.ult-nav')+'.getClientRects().length'),'global menu hidden at '+width);
      } else await visible('.ult-nav');
      await action('back');
      await mode('desk');
    }
    await page.send('Emulation.setDeviceMetricsOverride',{width:phone?390:1440,height:phone?844:900,mobile:phone,deviceScaleFactor:phone?2:1});
    await sleep(850);
    console.log('ok   5 extra window sizes');
  }
  await action('talk');
  await wait(q('#newsession:not([hidden]) .ns-model.on'),'GM model');
  await click('#newsession .ns-start');
  await mode('log');
  await sleep(950);
  await visible('.log-panel');
  await visible('.composer');
  await shot('gm');
  console.log('ok   lazy loading, mode switch, GM session');
  const pickMenu=async key=>{
    const word=await E('import("/js/i18n.js").then(m=>m.t('+JSON.stringify(key)+'))');
    await click(key,`[...document.querySelectorAll('.model-menu:not([hidden]) .pm-row')].find(b=>b.querySelector('b')?.textContent===${JSON.stringify(word)})`);
  };
  if (flag('full')) {
    await click('.ult-session-more');
    await visible('.gmaster-menu:not([hidden])');
    await pickMenu('ult.pin');
    await visible('.ult-pin-tab[aria-current]');
    await click('.ult-session-more');
    await pickMenu('ult.unpin');
    await wait('!'+q('.ult-pin-tab'),'GM unpinned');
  }
  if (phone) {
    const height = await E(q('.log-panel')+'.getBoundingClientRect().height');
    const alertHeight = await E(q('.dk-bar')+'.getBoundingClientRect().height');
    assert(height+alertHeight > 640,'phone log uses the area above the composer');
    assert(!await E(q('.ult-top')+'.getClientRects().length'),'phone log hides the global menu');
    if (!flat) await expectPaused();
    await swipe('#transcript','short');
    await mode('log');
    await swipe('#transcript','right');
    if (flat) {
      await visible('.sw-card');
      await click('.sw-close');
    } else {
      await mode('board');
      await visible('.ult-board[data-level="groups"] .ult-index');
      await action('back');
      await mode('desk');
      await action('resume');
    }
    await mode('log');
    await sleep(430);
    await swipe('#transcript','up');
    await mode('log');
    await swipe('#transcript','left',async () => {
      const x = await E(q('.log-panel')+'.getBoundingClientRect().x');
      assert(x < -80 && x > -200,'the panel tracks the finger');
      const gap = await E(q('.ult-todo-page')+'.getBoundingClientRect().x - innerWidth');
      assert(Math.abs(gap-x)<2,'the next page follows chat before release');
      await shot('drag');
    });
    await mode('todo');
    await visible('#todo:not([hidden])');
    await visible('.ult-todo-nav .ult-home');
    await visible('.ult-todo-nav [data-action="returnLog"]');
    if (!flat) await expectPaused();
    await shot('todo');
    await swipe('#todo','short');
    await mode('todo');
    await swipe('#todo','right',async () => {
      const x = await E(q('.log-panel')+'.getBoundingClientRect().right');
      assert(x>80 && x<200,'chat comes back with the finger');
    });
    await mode('log');
    await swipe('#transcript','left');
    await mode('todo');
    await swipe('#todo','left');
    await mode('desk');
    await shot('returned');
    await action('talk');
    await mode('log');
    await sleep(430);
    console.log('ok   phone log '+Math.round(height)+' px, right to sessions, left to TODO and the bar, back to chat');
  }
  if (phone) {
    await click('#input');
    const heightBeforeKeyboard = await E(q('.log-panel')+'.getBoundingClientRect().height');
    // Headless Chrome has no on-screen keyboard. Replay both the resize and
    // the visual viewport pan that can follow it on mobile browsers.
    for (const top of [0,72]) {
      const viewportHeight = 504;
      await E(`Object.defineProperties(visualViewport,{
        height:{configurable:true,value:${viewportHeight}},
        offsetTop:{configurable:true,value:${top}}
      }); visualViewport.dispatchEvent(new Event('resize'))`);
      await wait(q('#app[data-keyboard]'),'keyboard viewport');
      const [logY,logHeight,bottom] = await E(`(() => {
        const log = document.querySelector('.log-panel').getBoundingClientRect();
        return [log.y,log.height,document.querySelector('.composer').getBoundingClientRect().bottom];
      })()`);
      assert(logY >= top && logHeight > 260,'room to read with the keyboard up');
      assert(bottom <= top+viewportHeight && bottom > top+viewportHeight-16,'input just above the keyboard');
      await checkHome();
    }
    await E(`delete visualViewport.height; delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event('resize'))`);
    await wait('!'+q('#app[data-keyboard]'),'keyboard dismissed');
    assert.equal(Math.round(await E(q('.log-panel')+'.getBoundingClientRect().height')),Math.round(heightBeforeKeyboard));
    console.log('ok   mobile keyboard resize, pan and dismissal');
  }
  await E(`(async () => {
    const png = await (await fetch('/icons/icon-192.png')).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([png],'icon.png',{type:'image/png'}));
    const picker = document.querySelector('#file-input');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await wait(q('.chip-att img')+'?.naturalWidth','attachment preview');
  await E(`window.gestures = [];
    new MutationObserver(() => gestures.push(document.querySelector('#ult-room')?.dataset.gesture))
      .observe(document.querySelector('#ult-room'),{attributes:true,attributeFilter:['data-gesture']});
    true`);
  await submit('[code]');
  if (phone || flat) {
    for (const type of ['ticket','report']) {
      await wait(q('.ult-receipt[data-type="'+type+'"]:not(:empty)'),type);
      await visible('.ult-receipt');
      await shot(type);
    }
  } else {
    await wait("gestures.includes('print')",'printing');
    await sleep(420);
    await shot('printing');
    await wait("gestures.includes('take')",'ticket pickup');
    await shot('ticket');
    await wait("gestures.includes('give')",'report');
    await shot('report');
    await wait("gestures.includes('slide')",'envelope');
    await sleep(590);
    await shot('envelope');
    assert.equal(await E('gestures.slice(0,2).join()'),'print,take');
  }
  await wait(q('#transcript .md-code'),'code in reply');
  await wait(q('#transcript .msg-attach img')+'?.naturalWidth','sent picture');
  await wait("!document.body.classList.contains('busy')",'end of GM turn');
  await sleep(1000);
  await shot('reply');
  if (phone) {
    const long = '#transcript .msg.ai pre[data-lang="sh"]';
    await E(q(long)+".scrollIntoView({block:'center',behavior:'instant'})");
    await swipe(long,'left');
    await mode('log');
    const scroll = await E(`(() => {
      const pre = ${q(long)};
      const r = pre.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width*.8,r.top + r.height*.75);
      return {left:pre.scrollLeft, width:pre.clientWidth, content:pre.scrollWidth, x:r.left, y:r.top,
        target:target?.tagName, action:getComputedStyle(pre).touchAction, overflow:getComputedStyle(pre).overflowX};
    })()`);
    assert(scroll.left > 0,'a long code line can scroll sideways '+JSON.stringify(scroll));
  }
  console.log(phone || flat ? 'ok   GM send, reply and receipts' : 'ok   GM send, reply and handoff');
  if (flag('full')) {
    assert.equal(await externalRequests(),0);
    await reload();
    await mode('log');
    await renderer();
    await wait(q('#transcript .md-code'),'restored reply');
    await wait(q('#transcript .msg-attach img')+'?.naturalWidth','restored picture');
    console.log('ok   saved mode, session link and picture');
  }
  // Open the normal test workspace, where startServer created README.md.
  if (phone) {
    await click('.ult-current');
    await click('.ult-all');
  } else {
    await action('sessions');
    if (!flat) await action('search');
  }
  await sleep(450);
  await click('.sw-row:not(.sw-gmaster) .sw-title');
  await wait(q('#transcript .empty-hint'),'empty normal session');
  if (flag('full')) {
    await click('.ult-session-more');
    await pickMenu('grp.menu.gmWatch');
    await sleep(500);
    await click('.ult-session-more');
    await pickMenu('grp.menu.gmUnwatch');
    await sleep(500);
    console.log('ok   GM menu, pin and session watch actions');
  }
  // [say] streams the rest of the prompt through the normal reply renderer.
  await submit('Diagram [say] \`\`\`mermaid\nflowchart LR\nA[Input] --> B[Output]\n\`\`\`\n\n[README](README.md)\n\n![Artwork](icon.png)');
  await wait(q('#transcript .msg.ai'),'start of diagram turn');
  await wait(q('#transcript .msg.ai .md-flow-graph svg'),'Mermaid',30000);
  await wait("!document.body.classList.contains('busy')",'end of diagram turn',45000);
  await wait(q('#transcript .log-img:not([hidden]) img')+'?.naturalWidth','image in reply');
  await E(q('.md-flow-graph')+".scrollIntoView({block:'center',behavior:'instant'})");
  await visible('.md-flow-graph');
  await sleep(350);
  await shot('diagram');
  if (phone) {
    await swipe('.md-flow-graph','left');
    await mode('log');
  }
  await click('#transcript .msg.ai .md-file');
  await wait(q('.diff-panel.in .tv-md h3'),'README preview');
  await sleep(430);
  await visible('.diff-panel.in');
  await shot('file');
  await click('.diff-close');
  await sleep(400);
  await click('#transcript .log-img:not([hidden])');
  await wait(q('.lightbox img')+'?.naturalWidth','image');
  await visible('.lightbox img');
  await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  await wait('!'+q('.lightbox'),'close image');
  console.log('ok   Mermaid, text viewer and image viewer');
  if (flag('full')) {
    if (!flat) await E(`(async()=>{
      const {Activity}=await import('/js/ultimate/activity.js');
      const update=Activity.prototype.update;
      window.workPhases=[];
      Activity.prototype.update=function(...args) {
        update.apply(this,args);
        const kind=this.phase==='tool'?this.job:this.phase;
        if (!workPhases.includes(kind)) workPhases.push(kind);
      };
    })()`);
    await submit('Show a mock edit');
    await sleep(700);
    await shot('sent');
    await wait('document.body.classList.contains("busy")','normal session launch');
    // The mock can run a random-duration, three-phase workflow before the first approval.
    await wait(q('#encounter:not([hidden])'),'mock command approval',75000);
    await sleep(550);
    await visible('#enc-deny');
    await shot('approval');
    if (!flat) {
      const scenes=await E('window.workPhases');
      assert(scenes.includes('boss'),'the alarm is linked to actual approval requests, saw '+scenes.join(', '));
      console.log('ok   mock work reached the 3D room: '+scenes.join(', '));
    }
    assert(await E("[...document.querySelectorAll('.arena-wrap > canvas')].every(c=>getComputedStyle(c).visibility==='hidden'||!c.offsetWidth)"),'approval leaves the room visible');
    await keypress('Escape');
    await sleep(480);
    assert(await E('!document.querySelector("#encounter").hidden && document.body.classList.contains("busy")'),'Esc leaves the approval pending');
    await mode('log');
    await E('document.querySelector("#enc-deny").focus();true');
    await keypress('Enter');
    await wait(q('#transcript .tdiff:not(.topen)'),'mock edit');
    await wait("!document.body.classList.contains('busy') || !document.querySelector('#encounter').hidden",'second mock approval or end');
    if (await E('!document.querySelector("#encounter").hidden')) {
      await sleep(550);
      await click('#enc-deny');
    }
    await wait("!document.body.classList.contains('busy')",'end of normal turn',30000);
    await sleep(550);
    // A long answer can have several independently collapsible work sections.
    // The message itself stays work-folded when just one section is expanded.
    const edit = q('#transcript .tool summary > .tdiff:not(.topen)');
    await wait(edit,'live edit row');
    const header = `(() => {
      const target = ${edit};
      const buttons = target.closest('.msg.ai').querySelectorAll('.turn-work:not(.turn-work-bottom)');
      return Array.from(buttons).filter(b => b.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    })()`;
    // A final stream update may replace the folding button while the log is
    // moving. Only retry a press when the same section is still folded.
    for (let i=0; i<2 && !await E(edit+'.getClientRects().length'); i++) {
      if (await E(header+'?.getAttribute("aria-expanded")==="true"')) break;
      await click('work before edit',header);
      await sleep(450);
    }
    await wait(edit+'.getClientRects().length','expanded work history');
    await sleep(250);
    await click('diff for edit',edit);
    await wait(q('.diff-panel.in .diff-lines .add'),'diff text');
    await visible('.diff-lines .del');
    await shot('diff');
    await click('.diff-close');
    await sleep(400);
    console.log('ok   approval and diff');
  }
  await action('back');
  await action('sessions');
  if (!flat) await action('search');
  await visible('.sw-card');
  if (!flat) await heading(270);
  else await sleep(760);
  await shot('sessions');
  await click('.sw-close');
  if (!flat) await action('back');
  await action('options');
  await visible('.opt-card');
  if (!flat) await heading(180);
  else await sleep(760);
  await shot('options');
  if (phone && flag('layouts')) {
    for (const [width,height] of [[320,568],[568,320],[844,390]]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      await sleep(500);
      await visible('.opt-close');
      await visible('.opt-setup');
      await shot('options-'+width);
      assert(await E(`document.querySelector('.opt-body').clientHeight>=160 &&
        [...document.querySelectorAll('.opt-tab')].every(b=>b.clientHeight>=42 && b.scrollWidth<=b.clientWidth+1)`),
        'room for settings and tab labels at '+width);
    }
    await page.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:2});
    await sleep(660);
  }
  await click('.opt-close');
  await action('status');
  await visible('.quest-panel');
  assert(await E(`[...document.querySelectorAll('.cz-tab,.cz-panel')].every(n=>!n.getClientRects().length)`),'no game over status');
  await shot('status');
  await action('status');
  if (!flag('work')) await tryGames();
  console.log('ok   sessions, options and status');
  await action('resume');
  await click('#input');
  await page.send('Input.insertText',{text:'draft'});
  if (phone) {
    await swipe('.log-panel .panel-title','left');
    await mode('todo');
    await click('.ult-todo-nav [data-action="returnLog"]');
    await mode('log');
    await sleep(270);
    assert.equal(await E("document.getElementById('input').value"),'draft');
    await swipe('.log-panel .panel-title','left');
    await mode('todo');
    await swipe('#todo','left');
    await mode('desk');
    await action('resume');
    await mode('log');
    await sleep(400);
    assert.equal(await E("document.getElementById('input').value"),'draft');
    console.log('ok   TODO, chat, second left swipe and resume preserved the draft');
  }
  if (flag('full') && !flat) {
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await sleep(200);
    await wait(q('#ult-room[data-gesture="idle"]'),'idle gesture');
    if (phone) {
      await heading(0);
      await expectPaused();
      await action('back');
      await mode('desk');
      await heading(0);
      await expectAnimated();
      await action('resume');
      await mode('log');
      await heading(0);
      assert.equal(await E("document.getElementById('input').value"),'draft');
    } else await expectAnimated();
    await E("document.querySelector('#ult-room canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()");
    await wait(q('#ult-room[data-renderer="flat"]'),'context loss recovery');
    await visible('.composer');
    await shot('fallback');
    console.log('ok   full animation with reduced motion and live WebGL loss');
  }
  if (phone) {
    await action('back');
    await mode('desk');
  }
  await action('retro');
  await wait('!'+q('#ult-room'),'2D');
  await sleep(350);
  assert.equal(await E("document.getElementById('input').value"),'draft');
  await visible('.composer');
  await visible('.log-panel');
  await shot('retro');
  assert.equal(await externalRequests(),0);
  if (flag('full')) {
    await reload();
    await wait(q('#opt-ultimate')+' || '+q('#log-session:not([hidden])'),'2D reload');
    await sleep(650);
    assert.equal(await assetsLoaded(),false);
    assert.equal(await E("!!document.querySelector('#ult-room')"),false);
  }
  assert.equal(page.errors.length,0,'uncaught page error');
  console.log('ok   return to 2D with draft, no external requests or page errors');
}

if (flag('browser')) {
  const musicCheck = flag('music') || flag('local-music');
  const musicPort = musicCheck && process.argv.find(arg=>arg.startsWith('--music-port='));
  const port = musicPort ? Number(musicPort.split('=')[1]) : phone ? 3963 : 3962;
  if (musicPort) assert(Number.isInteger(port) && port>0 && port<=65535 && port!==3939,'Choose a test port');
  const {world,home,keep,cleanup} = featureWorld('crunch-ultimate',process.env.CRUNCH_SCRATCH || os.tmpdir());
  let browser;
  try {
    // The 2D round trip resumes the last track at 5.1 s and waits up to 16 s for ARENA LIVE. A 12 s track ended
    // during that wait, and a stopped track can never turn LIVE: give it room past the wait (and a slow runner).
    if (flag('music')) (await import('./lib/music-fixture.mjs')).musicFixture(world,{firstHz:96,sideSeconds:60});
    await startServer({root,world,port,keep});
    fs.copyFileSync(path.join(root,'web/icons/icon-192.png'),path.join(world,'project/icon.png'));
    await request(port,'POST','/api/progress/import',{device:'testultimate01',save:{dopa:100000,lifetime:100000,paid:['test-ultimate']}});
    let profiles;
    if (process.platform==='win32' && musicCheck) {
      // Chromium checks that the test profile differs from its default data directory.
      const bin=findBrowser();
      assert(bin,'Browser unavailable');
      process.env.CHROME_PATH=bin;
      process.env.LOCALAPPDATA=path.join(home,'AppData','Local');
      process.env.APPDATA=path.join(home,'AppData','Roaming');
      for (const dir of [process.env.LOCALAPPDATA,process.env.APPDATA]) fs.mkdirSync(dir,{recursive:true});
      // Let the browser helper reuse a locked profile without retaining the server data.
      if (process.env.CRUNCH_SCRATCH) profiles=path.join(process.env.CRUNCH_SCRATCH,'ultimate-music-profiles');
    }
    browser = await launchBrowser({group:true,profiles});
    assert(browser,'Browser unavailable');
    keep.track(browser.pid,'browser',process.platform !== 'win32');
    const page = await browser.page(phone ? {width:390,height:844,mobile:true} : {width:1440,height:900});
    await check(page,'http://127.0.0.1:'+port);
    page.close();
  } finally {
    if (browser) {
      await browser.close();
      keep.stop(browser.pid);
    }
    await cleanup();
  }
}
