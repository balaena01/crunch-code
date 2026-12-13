// Exercise the real cue routing without creating an audio device.
import assert from 'node:assert/strict';
import { Sfx } from '../../web/js/audio.js';
import { SlotSfx } from '../../web/js/slot-sfx.js';
import { tavernSound } from '../../web/js/ultimate/sound.js';
import { Activity, jobs, patterns } from '../../web/js/ultimate/activity.js';
import { framing, hoist, watch, stereo } from '../../web/js/ultimate/motion.js';

export function testEffects() {
  const sfx=new Sfx(),ac=new AbortController(),slots=new SlotSfx(sfx);
  sfx.ctx={state:'running'};
  sfx.gate=()=>true; // Render isolated gestures without a wall-clock delay.
  const notes=[];
  for (const name of ['tone','noise','sub','brass']) sfx[name]=p=>notes.push({...p,kind:name});
  let pose;
  const cue=tavernSound(sfx,ac.signal,new EventTarget(),point=>pose && stereo(pose,1.6,point));
  function play(f) {
    notes.length=0;
    f();
    for (const n of notes) {
      for (const key of ['vol','dur','pan','f','f2','t']) if (key in n) assert(Number.isFinite(n[key]),key);
      assert(n.vol>0 && n.vol<=1 && n.dur>0 && Math.abs(n.pan||0)<=1);
    }
    return notes.slice();
  }
  const key=play(()=>sfx.key('letter',1,false));
  assert(key.some(n=>n.kind==='noise') && key.length>4);
  assert(play(()=>sfx.key('space',100,true)).length>key.length);
  assert(play(()=>sfx.confirm(100,12)).length>key.length);
  sfx.typingOff=true;
  assert.deepEqual(play(()=>{sfx.key('letter',100,false);sfx.backspace();}),[]);
  sfx.typingOff=false;
  const tap=(n,stage=0,voice=0,light=false)=>play(()=>sfx.tapHit({n,stage,voice,light}));
  assert.equal(tap(1).some(n=>n.kind==='sub'),false);
  assert(tap(2,2,1).some(n=>n.kind==='sub'));
  assert.equal(tap(2,3,1,true).some(n=>n.kind==='sub'),false);
  assert(tap(15,2,2).length>tap(14,2,2).length);
  const strong=play(()=>cue('ticket'));
  assert(strong.some(n=>n.pan<0) && play(()=>cue('report')).some(n=>n.pan>0));
  sfx.recordPlayer={playing:true,syncVolume(){}};
  const quiet=play(()=>cue('ticket'));
  assert(quiet[0].vol<strong[0].vol);
  const urgent=play(()=>cue('approval','high'));
  sfx.recordPlayer=null;
  assert.equal(play(()=>cue('approval','high'))[0].vol,urgent[0].vol);
  assert(urgent.length>play(()=>cue('approval','low')).length);
  pose=framing(1.6,'desk',false);
  assert(stereo(pose,1.6,hoist)<0 && stereo(pose,1.6,watch)>0);
  for (const kind of jobs) {
    const beat=play(()=>sfx.theaterBeat(kind,1));
    assert(beat.length>0 && beat.every(n=>n.pan<0),kind);
  }
  assert(play(()=>sfx.grind()).every(n=>n.pan<0));
  assert(play(()=>sfx.waitTick(3)).every(n=>n.pan>0));
  pose=framing(1.6,'log',false);
  assert(play(()=>sfx.theaterBeat('read',2)).every(n=>n.pan>0),'panning follows a shifted lens');
  for (const c of ['done','blocked','cross','needle','lift','open','back','tick','denied','switch','send']) {
    assert(play(()=>cue(c)).length>=1,c);
  }
  assert(play(()=>sfx.clear('S')).length>play(()=>sfx.clear('B')).length);
  assert(play(()=>slots.reelSpin(.63)).length>10);
  assert(play(()=>slots.reelStop(0)).at(-1).pan<play(()=>slots.reelStop(4)).at(-1).pan);
  sfx.setMuted(true);
  assert.deepEqual(play(()=>{cue('ticket');sfx.tapHit({n:15});slots.reelSpin(.5);sfx.clear('S');}),[]);
  sfx.setMuted(false);
  ac.abort();
  assert(!sfx.tavern && play(()=>sfx.key('letter',1,false)).length>0);

  const e=new Activity();
  const a={t:12.5,scene:'tool',tl:{queue:[{}]},pf:{total:103,crunched:2,walls:[{cached:true}]}};
  e.update(0,.03,a,'prefill');
  assert(e.cache && !e.hot && e.load<.02);
  for (const kind of jobs) {
    const cur=a.tl.cur=Object.freeze({kind,workStart:7,r:{tier:4},fake:{from:2},phase:'work',grand:3,act:{beats:2,shown:1}});
    e.update(1,.04,a,'tool');
    assert.equal(e.card,cur);
    assert.equal(e.job,kind);
    assert.equal(e.tier,2);
    assert.equal(e.stage,3);
    assert.equal(e.chargeTime,5.5);
    assert(e.pulse===1 && e.shown===1 && e.stack===1);
    e.update(1.45,.04,a,'tool');
    assert.equal(e.pulse,0);
  }
  a.tl.cur={kind:'exec',result:{ok:false},phase:'exit'};
  e.update(1.5,.05,a,'tool');
  assert(e.fizzle && e.stamped);
  a.pm={lanes:new Map([['lane',{}]])};
  a.swarmBoard={agents:new Map([['a',{}],['b',{}]])};
  a.raidPhase=()=>({members:[{},{},{}]});
  for (const [name,count] of [['party',1],['swarm',2],['workflow',3]]) {
    e.update(1.6,.04,a,name);
    assert.equal(e.count,count,name);
  }
  a.swarmBoard.agents.clear();
  e.update(1.7,.04,a,'swarm');
  assert.equal(e.count,0,'an empty swarm has no escort');
  for (let i=0;i<9;i++) a.swarmBoard.agents.set(i,{});
  e.update(1.8,.04,a,'swarm');
  assert.equal(e.count,8,'the escort stays within the pool');
  a.res={cleared:false};
  e.update(2,.1,a,'clear');
  assert(e.failed);
  e.celebrate(3,5,'combo',patterns,5,1.1);
  e.update(3.6,.1,a,'idle');
  assert(e.lead>0 && !e.burst,'the light gathers before the musical hit');
  e.celebrate(3.7,1,'card',['starfall'],1);
  assert(e.show.level===5 && e.show.mask===255);
  e.update(4.2,.1,a,'idle');
  assert(e.burst>.9 && e.show.rainbow);
  e.update(100,.1,a,'idle');
  assert(!e.show && !e.intensity,'skipped frames never replay a celebration');
  console.log('ok   mechanical sounds, rising notes, tap layers, music mix, mute, eight jobs and timed lights');
}
