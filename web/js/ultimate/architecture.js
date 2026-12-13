// The room uses metres. Each wall is built in local coordinates, with +Z
// towards the customer. A wall and its props share an indexed vertex buffer.
import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { Parts } from './furniture.js';

export const iron = [0x64636b,.48,.7], charcoal = [0x20232b,.62,.28];
export const brass = [0xde9a53,.28,.87], wire = [0x292125,.73,.04];
export const light = [0xffbe68,.45,0,4.9], aqua = [0x38daf7,.45,0,2.6], red = [0xff4228,.45,0,3.3];
export const paint = [0xcf9b45,.67,.16], linen = [0xf4daa6,.87,.08];
// Negative finish IDs map to quadrants in metal, ruin and detail, respectively.
const tile = (id,rough=.64,metal=0) => [0xffffff,rough,metal,-id];
export const bronze=tile(5,.35,.78), leather=tile(6,.54), parquet=tile(7,.36), steel=tile(8,.41,.58);
export const concrete=tile(9,.92), fractured=tile(10,.96), pavement=tile(11,.45), rust=tile(12,.66,.43);
export const chart=tile(13,.76), radio=tile(14,.48,.28), gate=tile(15,.62,.47), mains=tile(16,.74,.32);
export const skyline=tile(18), bottles=tile(19), plank=tile(20,.43);
export const faceUp = [-Math.PI/2,0,0], faceOut = [Math.PI/2,0,0];

export function signs() {
  const sheet = document.createElement('canvas');
  sheet.width = 1024;
  sheet.height = 512;
  const ctx = sheet.getContext('2d');
  const colors = ['#55fffa','#ffb954','#b5f1ff','#f97742'];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [i,key] of ['sessions','arcade','options','guild'].entries()) {
    ctx.save();
    ctx.translate(0,i*128);
    ctx.fillStyle = '#081216';
    ctx.fillRect(0,0,1024,128);
    ctx.beginPath();
    ctx.rect(0,0,1024,128);
    ctx.clip();
    ctx.fillStyle = ctx.shadowColor = colors[i];
    ctx.shadowBlur = 22;
    ctx.font = '900 96px system-ui, sans-serif';
    ctx.fillText(t('ult.'+key),512,59,676);
    for (let j=0; j<4; j++) {
      ctx.fillRect(56+j*27,31,13,66);
      ctx.fillRect(951-j*27,31,13,66);
    }
    ctx.restore();
  }
  return new T.CanvasTexture(sheet);
}

const up = new T.Vector3(0,1,0);

export class Section extends Parts {
  // Recesses, boards and beams use hard edges. The rounded housings close
  // to the player use the filleted Parts.box geometry instead.
  block(pos,size,material,rot) {
    this.put(new T.BoxGeometry(...size),pos,material,rot);
  }
  face(pos,w,h,material,rot,repeat=1) {
    const g = new T.PlaneGeometry(w,h);
    if (repeat !== 1) {
      const uv = g.attributes.uv;
      for (let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)*repeat,uv.getY(i)*repeat*h/w);
    }
    this.put(g,pos,material,rot);
  }
  rod(a,b,r,material,sides=10) {
    const v = new T.Vector3(...a);
    const d = new T.Vector3(...b).sub(v);
    const mid = v.addScaledVector(d,.5).toArray();
    const g = new T.CylinderGeometry(r,r,d.length(),sides);
    this.put(g,mid,material,new T.Quaternion().setFromUnitVectors(up,d.normalize()));
  }
  // Repaired fluorescent fixtures. The straps and cracked end caps stand
  // proud of the wall and cast small shadows across the backing plate.
  tube(x,low,high,z,hue,r=.017) {
    const mid=(low+high)*.5, length=high-low;
    this.block([x,mid,z-r*1.33],[r*3.88,length+r*4,r*.87],steel);
    this.rod([x,low,z],[x,high,z],r,[hue[0],-.1,0,hue[3]],14);
    for (const side of [-1,1]) {
      const end = mid+side*length*.5;
      this.rod([x,end-side*r*.3,z],[x,end+side*r*1.26,z],r*1.33,bronze);
      this.block([x,end+side*r*1.4,z],[r*3.83,r*1.1,r*3.05],rust);
      this.bolt([x,end+side*r*1.4,z+r*1.58],r*.35,brass);
      const y=mid+side*length*.325;
      this.rod([x,y,z],[x,y+r*.48,z],r*1.17,iron);
    }
  }
  cable(points,r=.014,mat=wire) {
    const line = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)));
    this.put(new T.TubeGeometry(line,points.length*4,r,6),[0,0,0],mat);
  }
  ring(at,r,tube,material,rot,segments=36) {
    this.put(new T.TorusGeometry(r,tube,8,segments),at,material,rot);
  }
  bolt(at,r,material) {
    this.put(new T.CylinderGeometry(r,r,r*.69,6),at,material,faceOut);
  }
  sign(x,y,z,width,id) {
    this.block([x,y,z],[width+.06,width*.18+.06,.075],rust);
    this.face([x,y,z+.039],width,width*.18,[0xffffff,id,0,-17]);
    for (const edge of [-1,1])
      this.rod([x-width*.5,y+edge*width*.092,z+.04],[x+width*.5,y+edge*width*.092,z+.04],.012,brass);
  }
  bottle(x,y,z,s,green=false) {
    const near = s>.295;
    const glass = [0xffffff,.125,.31,green?-24:-25];
    const turn = Math.sin(x*37+z*13)*.52;
    const profile = [[0,0],[.14,0],[.15,.055],[.15,.61],[.132,.69],[.057,.78],[.057,.98],[.069,1],[0,1]];
    this.put(new T.LatheGeometry(profile.map(([r,h])=>new T.Vector2(s*r,s*h)),near?30:14),[x,y,z],glass,[0,Math.PI,0]);
    this.put(new T.CylinderGeometry(s*.154,s*.154,s*.313,near?16:8,1,true,-1.305,2.61),
      [x,y+s*.345,z],[0xffffff,.65,.01,green?-21:-22],[0,turn,0]);
    this.put(new T.CylinderGeometry(s*.062,s*.062,s*.13,10),[x,y+s*.95,z],green?brass:iron);
  }
  crate(x,y,z,w) {
    const at = (dx,dy,dz) => [x+w*dx,y+w*dy,z+w*dz];
    this.block(at(0,.34,0),[w,w*.68,w*.74],steel);
    this.block(at(0,.68,0),[w*1.03,w*.07,w*.76],rust);
    for (const side of [-1,1]) {
      this.block(at(.355*side,.355,0),[w*.064,w*.72,w*.79],iron);
      this.block(at(.355*side,.532,.401),[w*.081,w*.13,w*.029],paint);
    }
    this.block(at(0,.45,.38),[w*.28,w*.072,w*.042],charcoal);
    this.rod(at(-.093,.455,.411),at(.093,.455,.411),.012,bronze);
  }
  shade(x,y,z,lit=light) {
    this.rod([x,y+.1,z],[x,3.45,z],.009,wire);
    this.put(new T.CylinderGeometry(.047,.182,.115,24),[x,y+.09,z],steel);
    this.ring([x,y+.033,z],.18,.009,bronze,faceOut);
    this.put(new T.SphereGeometry(.071,16,10),[x,y+.024,z],lit);
  }
  panel(x,y,z,w,h,material) {
    this.block([x,y,z],[w+.085,h+.084,.094],iron);
    this.face([x,y,z+.048],w,h,material);
    for (const s of [-1,1]) {
      this.block([x+s*(w+.02)/2,y,z+.06],[.027,h+.057,.045],bronze);
      for (const i of [-1,1]) this.bolt([x+s*(w-.05)/2,y+i*(h-.05)/2,z+.053],.019,brass);
    }
  }
  // A wall with a real opening. Objects beyond it remain behind the chipped
  // edge and window frame from every viewpoint.
  opening(x,y,z,w,h,hole) {
    const wall = new T.Shape();
    wall.moveTo(-w/2,-h/2);
    wall.lineTo(w/2,-h/2);
    wall.lineTo(w/2,h/2);
    wall.lineTo(-w/2,h/2);
    wall.closePath();
    wall.holes.push(hole);
    const g = new T.ShapeGeometry(wall,48);
    const uv = g.attributes.uv;
    for (let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)/2.08+.46,uv.getY(i)/2.08+.52);
    this.put(g,[x,y,z],concrete);
  }
}

// Stable variation in bottles, debris and broken panes across page loads.
export function sample(i) {
  const n = Math.sin(341.17*i+7.8)*12345.6789;
  return n-Math.floor(n);
}
