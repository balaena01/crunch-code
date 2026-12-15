// Run with node scripts/ultimate-props-test.mjs. No browser or server required.
import assert from 'node:assert/strict';
import * as T from '../web/vendor/three/three.module.min.js';
import { buildHall } from '../web/js/ultimate/hall.js';
import { machinery } from '../web/js/ultimate/industry.js';
import { furniture, Parts } from '../web/js/ultimate/furniture.js';
import { placeCards, printer as buildPrinter } from '../web/js/ultimate/counter-machines.js';
import { aimSeal, placeTicket, placeReport } from '../web/js/ultimate/stationery.js';
import { enqueue, framing, handoff, printer, ticketHeight, letter } from '../web/js/ultimate/motion.js';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} should be ${b}`);
const origin=new T.Vector3(), point=new T.Vector3();
const edge=new T.Line3();
function segmentDistance(a,b) {
  return a.equals(b) ? a.length() : edge.set(a,b).closestPointToPoint(origin,true,point).length();
}

// Test individual triangles against a box oriented with the moving part.
function inBox(local,bounds,obstacles,visit) {
  const tri=new T.Triangle();
  for (const obj of obstacles) {
    const transform=local.clone().multiply(obj.matrixWorld);
    const {index,attributes:{position}}=obj.geometry;
    for (let i=0;i<index.count;i+=3) {
      tri.a.fromBufferAttribute(position,index.getX(i)).applyMatrix4(transform);
      tri.b.fromBufferAttribute(position,index.getX(i+1)).applyMatrix4(transform);
      tri.c.fromBufferAttribute(position,index.getX(i+2)).applyMatrix4(transform);
      if (!bounds.intersectsTriangle(tri)) continue;
      visit(tri,i/3);
    }
  }
}

// Test the full volume swept by a rotor. Transform the actual wall, pipes,
// grille and casting into its coordinate system, including the back wall's
// half turn and the smaller rotors' scale relative to their housing.
function clearance(rotor,obstacles) {
  const local=rotor.matrixWorld.clone().invert();
  const points=rotor.geometry.attributes.position;
  let radius=0, low=Infinity, high=-Infinity;
  for (let i=0;i<points.count;i++) {
    point.fromBufferAttribute(points,i);
    radius=Math.max(radius,Math.hypot(point.x,point.y));
    low=Math.min(low,point.z);
    high=Math.max(high,point.z);
  }
  assert(radius>.19 && high>low);
  const margin=.002;
  const bounds=new T.Box3(new T.Vector3(-radius,-radius,low),new T.Vector3(radius,radius,high));
  bounds.expandByScalar(margin);
  inBox(local,bounds,obstacles,(tri,id)=>{
    // The casting is circular. The corners of its bounding box are free.
    tri.a.z=tri.b.z=tri.c.z=0;
    // Projecting the inside wall of a duct produces a line segment.
    const {a,b,c}=tri;
    const d=tri.getArea()<1e-10
      ? Math.min(segmentDistance(a,b),segmentDistance(b,c),segmentDistance(c,a))
      : tri.closestPointToPoint(origin,point).length();
    assert(d>radius+margin,`${rotor.parent.name||rotor.name} hit at triangle ${id}, distance ${d}`);
  });
}

const {hall}=buildHall();
const moving=new T.Group();
const plant=machinery(moving,{});
moving.updateMatrixWorld(true);
hall.updateMatrixWorld(true);
for (const name of ['options-vent','bar-vent']) {
  const housing=moving.getObjectByName(name);
  clearance(housing.children[0],[housing,...hall.children]);
  if (name==='options-vent') {
    // Regression control: the previous mounting depth put the wheel inside
    // the vertical riser. Check that the geometry test catches that fault.
    const mount=housing.position.z;
    housing.position.z=6.17;
    housing.updateMatrixWorld(true);
    assert.throws(()=>clearance(housing.children[0],hall.children),/options-vent hit/);
    housing.position.z=mount;
    housing.updateMatrixWorld(true);
  }
}
const arcade=moving.children.filter(obj=>obj.name==='arcade-rotor');
assert.equal(arcade.length,2);
for (const rotor of arcade) clearance(rotor,hall.children);
plant.dispose();
console.log('ok   four rotor sweeps clear of wall, risers, housing and grille');

const {ticket,report,deck}=furniture();
const seats=hall.getObjectByName('stools');
const surroundings=hall.children.filter(mesh=>mesh!==seats);
const seatVertices=seats.geometry.attributes.position;
const downward=new T.Vector3(0,-1,0);
const floorProbe=new T.Raycaster(origin,downward,0,.02);
// Five copies of the same stool are batched in one mesh.
const perSeat=seatVertices.count/5;
assert(Number.isInteger(perSeat));
const others=[];
for (let seat=0;seat<5;seat++) {
  const bounds=new T.Box3();
  const feet=[];
  for (let i=seat*perSeat;i<(seat+1)*perSeat;i++) {
    point.fromBufferAttribute(seatVertices,i).applyMatrix4(seats.matrixWorld);
    bounds.expandByPoint(point);
  }
  for (let i=seat*perSeat;i<(seat+1)*perSeat;i++) {
    point.fromBufferAttribute(seatVertices,i).applyMatrix4(seats.matrixWorld);
    if (Math.abs(point.y-bounds.min.y)<1e-6) feet.push(point.clone());
  }
  // Probe the perimeter, not just the centre. A base straddling the step
  // may rest on the stone at one edge and cut into the wood at the other.
  assert(feet.length>=32 && bounds.getSize(point).y>.53);
  for (const other of others) assert(!bounds.intersectsBox(other),'two stools overlap');
  others.push(bounds);
  for (const foot of feet) {
    floorProbe.ray.origin.copy(foot).y+=.01;
    const hit=floorProbe.intersectObjects(surroundings,false)[0];
    assert(hit,`stool ${seat} must be supported around the full rim`);
    near(hit.point.y,foot.y);
  }
  bounds.min.y+=.001;
  inBox(new T.Matrix4(),bounds,surroundings,(_,id)=>assert.fail(`stool ${seat} touches triangle ${id}`));
}
console.log('ok   five stool bases seated on the floor and clear of rails, furniture and ducts');

const housing=new Parts();
buildPrinter(housing);
const machine=housing.build();
const extents=new T.Box3().setFromObject(machine);
for (const aspect of [.43,.68,.91,1.2,1.5,16/9,2.35]) for (const panel of [0,-1,1]) {
  placeCards(deck,aspect,panel);
  const stand=new T.Box3().setFromObject(deck);
  near(stand.min.y,.86);
  assert(stand.max.x<extents.min.x-.008,'stand clear of left feed wheel');
}
console.log('ok   counter clearance for seven aspect ratios and both log positions');

const queue=[];
enqueue(queue,'ticket',0);
enqueue(queue,'report',.22);
const delivery=queue[1].start;
const strip=ticket.geometry.attributes.position;
const outline=new T.Box3().setFromObject(ticket);
near(outline.min.y,0);
near(outline.max.y,ticketHeight);
assert(outline.max.z-outline.min.z>.006);
const contact=new T.Vector3(printer.x,printer.y+ticketHeight,printer.z);
let tip=-1;
for (let i=0;i<strip.count;i++) {
  point.fromBufferAttribute(strip,i);
  if (Math.abs(point.y)<1e-6) near(point.z,0);
  if (Math.abs(point.x)<1e-6 && Math.abs(point.y-ticketHeight)<1e-6) tip=i;
}
assert(tip>=0);
const box=new T.Box3();
for (let i=1;i<=60;i++) {
  const t=i/60;
  const action=handoff(queue,t);
  const {paper,feed,grip}=action;
  if (!paper) {
    assert(t>=.98,'slip disappeared before transfer');
    continue;
  }
  placeTicket(ticket,action,false);
  box.setFromObject(ticket);
  near(box.min.y,printer.y);
  near(box.max.y,printer.y+ticketHeight*Math.max(.01,feed));
  assert(box.max.z-box.min.z < .016*Math.max(.01,feed),'curl follows the feed');
  if (t>=.95) {
    near(ticket.localToWorld(point.fromBufferAttribute(strip,tip)).distanceTo(contact),0);
    near(point.fromArray(grip).distanceTo(contact),0);
  }
}
const lifted=handoff(queue,1.4);
placeTicket(ticket,lifted,true);
assert(ticket.position.z<printer.z-.15,'a custom host lifts the physical ticket');
const clip=new T.Box3().setFromObject(report);
near(clip.max.x-clip.min.x,letter.width);
near(clip.max.y-clip.min.y,letter.height);
const giving=handoff(queue,delivery+.07);
placeReport(report,giving,point.fromArray(giving.seal),true);
assert(report.position.y>giving.seal[1],'the envelope starts between the custom host’s hands');
assert(!handoff(queue,delivery+1.57).envelope);
const released=handoff(queue,delivery+1.58);
assert(released.envelope && released.frame===0);
for (const view of ['desk','log','phone','sessions','board','music','double','holdem','slot']) {
  for (const aspect of [.46,1.6,2.16]) {
    const pose=framing(aspect,view,aspect<.9);
    for (let i=0;i<=96;i++) {
      const action=handoff(queue,delivery+1.58+i/120);
      aimSeal(point,action,pose);
      if (!i) near(point.x,action.seal[0]+.2*pose.x/pose.z);
      if (action.slide===1) near(point.x,action.seal[0]);
      placeReport(report,action,point,false);
      box.setFromObject(report);
      if (box.intersectsBox(extents)) {
        inBox(report.matrixWorld.clone().invert(),clip,[machine],(tri,id)=>{
          assert.fail(`${view} ${aspect} printer triangle ${id} at slide ${action.slide}`);
        });
      }
      assert(box.min.y>.86,'the report stays above the counter');
    }
  }
}
const landed=handoff(queue,delivery+2.43);
placeReport(report,landed,point.fromArray(landed.seal),false);
box.setFromObject(report);
assert(box.min.y>.862 && box.min.y<.865,'envelope lands over the inlaid counter');
assert(box.max.y>landed.seal[1]+.007,'raised seal faces up');
console.log('ok   ticket mouth, curl, fingertip, queued reply and seal height');
