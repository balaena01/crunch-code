// node scripts/ultimate-host-eyes-test.mjs
// Synthetic cel strips only. No browser, user files or image service.
import assert from 'node:assert/strict';
import { eyeProfile, eyeRows } from '../web/js/ultimate/host-eyes.js';
import { HostMotion } from '../web/js/ultimate/host.js';
import { closedStrip } from '../web/js/studio-blink.js';

const width=1536;
const blank=()=>new Uint8ClampedArray(width*eyeRows*4);
const ink=[21,22,40,255],white=[250,251,249,255];
const poses=[[254,202,0],[183,227,-.16],[282,169,.09]];
function draw(strip,frame,{offset=0,closed=false,hidden=false,bangs=false,flat=false}={}) {
  const [cx,cy,slope]=poses[frame];
  const skin=offset?[159,85,71,255]:[250,194,149,255];
  const iris=offset?[41,173,212,255]:[242,118,43,255];
  for (const side of [-1,1]) {
    const x=frame*512+cx+side*43+offset;
    for (let dx=-36;dx<=36;dx++) for (let dy=-32;dy<=32;dy++) {
      const y=cy+Math.round(slope*(side*43+dx))+dy;
      const w=Math.abs(dx);
      let color=skin;
      if (side===1 && hidden) color=white;
      else if (closed) {
        if (w<22 && Math.abs(dy)<3) color=ink;
      } else {
        if (w<24 && dy>=-15 && dy<=12) color=ink;
        if (w<21 && dy>=-9 && dy<10) {
          color=w>=15?white:w<5||flat?ink:iris;
          if (!flat && dx>=-9 && dx<=-7 && dy>=-6 && dy<=-4) color=white;
        }
        if (bangs && side<0 && dx>=15 && dx<=23) color=dx<19?ink:white;
      }
      strip.set(color,4*(width*y+x+dx));
    }
  }
}
const row=(profile,x,i)=>Array.from(profile.slice(4*(x+width*i),4*(x+width*i+1)));
const visible=(profile,frame)=>profile.slice(frame*2048,(frame+1)*2048).some(Boolean);
assert.equal(eyeProfile(null),null);
assert.equal(eyeProfile(new Uint8ClampedArray(44)),null);
assert.equal(eyeProfile(blank()),null);
for (const options of [{closed:true},{hidden:true},{flat:true}]) {
  const strip=blank();
  poses.forEach((_,i)=>draw(strip,i,options));
  assert.equal(eyeProfile(strip),null);
}
for (const offset of [0,47]) {
  const strip=blank();
  poses.forEach((_,i)=>draw(strip,i,{offset}));
  const original=strip.slice(), profile=eyeProfile(strip);
  assert.deepEqual(strip,original);
  assert.ok(profile && profile.every(Number.isFinite));
  for (const [i,[cx,cy,slope]] of poses.entries()) {
    const center=i*512+cx+offset;
    for (const side of [-1,1]) {
      const x=center+side*43,y=cy+Math.round(side*43*slope);
      const [top,upper,lower,bottom]=row(profile,x,0);
      assert.ok(top<upper && upper<y && y<lower && lower<bottom);
      assert.ok(top>=y-18 && bottom<=y+16);
      assert.equal(Math.round(row(profile,x,1)[0]*255),offset?159:250);
      const [left,right,dx,dy]=row(profile,x,2);
      assert.ok(left<x && x<right && left>=i*512 && right<(i+1)*512);
      assert.ok(dx>0 && dx<=4 && dy>0 && dy<=3);
    }
    for (let x=i*512;x<(i+1)*512;x++) {
      if (Math.abs(Math.abs(x-center)-43)>30) assert.equal(profile[4*x+3],0);
    }
  }
}
const mixed=blank();
draw(mixed,0,{bangs:true});
draw(mixed,1,{hidden:true});
draw(mixed,2,{offset:47});
const map=eyeProfile(mixed);
assert.deepEqual(poses.map((_,i)=>visible(map,i)),[true,false,true]);
const preview=closedStrip(mixed,map);
for (let y=0;y<eyeRows;y++) {
  const start=4*(y*width+512);
  assert.deepEqual(preview.subarray(start,start+2048),mixed.subarray(start,start+2048));
}
// The upper pupil becomes skin. The lash moves down over the lower pupil.
const pupil=4*(197*width+254+43);
assert.deepEqual([...mixed.slice(pupil,pupil+4)],ink);
assert.deepEqual([...preview.slice(pupil,pupil+4)],[250,194,149,255]);
const lash=4*(204*width+254+43);
assert.deepEqual([...preview.slice(lash,lash+4)],ink);
assert.equal(eyeProfile(blank()),null);

// A flat upper lash crosses a white fringe. The iris and its dark
// pupil cover most of the white. Hairpins and earrings are distractors.
function narrow(frame,strip,{hidden=false,closed=false,noPupil=false}={}) {
  const [cx,y]=poses[frame], center=frame*512+cx;
  const skin=[245,198,183,255];
  const colors=frame===1?[[168,51,235,255],[33,207,115,255]]:[[250,126,22,255],[13,204,225,255]];
  for (const side of [-1,1]) {
    const x=center+side*34;
    for (let u=-28;u<=28;u++) for (let v=-28;v<=28;v++) {
      const d=Math.abs(u);
      let c=skin;
      if (u>16 || u< -15) c=white;
      if (u===16 || u===-15) c=ink;
      if (v<=-17 && (d<2 || d<7 && Math.abs(v+22)<2)) c=ink;
      if (v>=16 && v<25 && u>14) c=colors[0];
      if (closed) {
        if (d<=17 && Math.abs(v)<3) c=ink;
      } else if (!hidden || side<0) {
        const low=Math.round(10-.027*u*u);
        if (d<=22 && v>=-12 && v< -5) c=ink;
        if (d<=16 && v>=-5 && v<=low+2) {
          c=v>low?ink:white;
          if (d<=12 && v<=low-1) c=colors[Number(v>=3)];
          if (!noPupil && d<5 && v<1) c=ink;
        }
      }
      strip.set(c,4*(width*(y+v)+x+side*u));
    }
  }
}
const fringe=blank();
poses.forEach((_,i)=>narrow(i,fringe));
const marked=eyeProfile(fringe);
assert(marked && marked.every(Number.isFinite));
const folded=closedStrip(fringe,marked);
assert.notDeepEqual(folded,fringe);
for (const [i,[cx,y]] of poses.entries()) {
  for (const side of [-1,1]) {
    const x=i*512+cx+side*34;
    const [top,upper,lower,bottom]=row(marked,x,0);
    assert(top<upper && upper<y && y<lower && lower<bottom);
    assert(Math.abs(row(marked,x,3)[2]-x)<1,'the coloured iris identifies its own lash');
    assert(top>y-17 && bottom<y+16,'leave the pin and earrings alone');
  }
}
for (const opt of [{hidden:true},{closed:true},{noPupil:true}]) {
  const strip=blank();
  poses.forEach((_,i)=>narrow(i,strip,opt));
  assert.equal(eyeProfile(strip)===null,true,JSON.stringify(opt));
}
assert.deepEqual(eyeProfile(mixed),map,'a different host retains its own profile');

// Use the existing blink clock for all three workshop poses. The original
// host keeps the painted ticket pose and its original blink timing.
function blink(frame,custom) {
  const motion=new HostMotion(), face={};
  const uniforms={eyeMap:{value:custom?map:null},breath:{},head:{value:{set(){}}},
    face:{value:{set(x,y,z){Object.assign(face,{x,y,z});}}}};
  for (const t of [0,1.74]) motion.pose(t,{action:{frame},view:'desk',bellTime:-20,seat:0},uniforms);
  assert.ok(face.x<0 && face.y>0);
  return face.z;
}
assert.deepEqual([0,1,2].map(i=>blink(i,true)),[1,1,1]);
assert.deepEqual([0,1,2].map(i=>blink(i,false)),[1,0,1]);
console.log('ULTIMATE workshop eye profiles and host motion passed');
