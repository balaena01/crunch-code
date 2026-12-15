// Printed stock and seals are shared by every session. No prompt, session
// name or machine data is put on a texture. Keep the six lines and blue
// concentric seal of the two illustrated poses.
import * as T from '../../vendor/three/three.module.min.js';
import { ease, letter, printer, ticketHeight } from './motion.js';

const tau=2*Math.PI;
const ink='#172131', umber='#714930', red='#99452d';
const up=[Math.PI/2,0,0];

export function paperStock(c,width,height,base,seed) {
  const roll=c.createLinearGradient(0,0,width,height*.26);
  for (const [t,color] of [[0,'#b88c58'],[.04,base],[.34,'#fff4d7'],[.73,base],[1,'#ceb183']]) {
    roll.addColorStop(t,color);
  }
  c.fillStyle=roll;
  c.fillRect(0,0,width,height);
  function random() {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    return seed/4294967296;
  }
  for (let i=0;i<1600;i++) {
    c.fillStyle=i%4?'#67170919':'#fffbe59c';
    c.fillRect(random()*width,random()*height,.6+random()*3,.45+random()*1.15);
  }
}

function slip(c) {
  c.save();
  c.scale(2,.5);
  paperStock(c,256,512,'#e9e6d4',11);
  c.strokeStyle=ink;
  c.lineWidth=11;
  c.strokeRect(4,4,248,504);
  for (const x of [21,235]) {
    c.fillStyle='#635346';
    for (let i=0;i<19;i++) {
      c.beginPath(); c.arc(x,30+25*i,3.9,0,tau); c.fill();
    }
  }
  c.fillStyle='#0b5051';
  c.fillRect(36,27,184,25);
  for (let x=41;x<209;x+=17) {
    c.fillStyle='#d6c5a0';
    c.fillRect(x,32,6,15);
  }
  for (let i=0;i<6;i++) {
    const y=83+50*i;
    c.fillStyle=ink;
    c.fillRect(43,y,i===5?98:170,11);
    c.fillStyle=umber;
    for (let j=0;j<6-i%3;j++) c.fillRect(44+j*26,y+19,13+(i+j)%3*4,2.5);
  }
  c.fillStyle=red;
  for (let x=30;x<226;x+=11) c.fillRect(x,386,6,3);
  c.fillStyle=ink;
  for (let x=46;x<209;) {
    const w=1+Math.round(2+2*Math.sin(x*1.79));
    c.fillRect(x,409,w,48);
    x+=w+(x%3)+2;
  }
  c.fillRect(46,469,164,4);
  c.restore();
}

function envelope(c) {
  paperStock(c,512,256,'#f0d7aa',17);
  const edges=(y,hue,weight)=>{
    c.strokeStyle=hue;
    c.lineWidth=weight;
    c.beginPath();
    c.moveTo(6,250+y); c.lineTo(210,131+y);
    c.moveTo(506,250+y); c.lineTo(302,131+y);
    c.moveTo(4,18+y); c.lineTo(256,158+y); c.lineTo(508,18+y);
    c.stroke();
  };
  edges(5,'#6735166b',7);
  edges(-1,'#fff5c8',8);
  edges(1,umber,3);
  c.strokeStyle='#402b28';
  c.lineWidth=9;
  c.strokeRect(2,2,508,252);
  c.strokeStyle='#af7647';
  c.lineWidth=1.5;
  c.strokeRect(12,12,488,232);
  for (const x of [21,491]) {
    for (const y of [21,235]) {
      c.fillStyle=red;
      c.fillRect(x-3,y-3,6,6);
    }
  }
  // Embossed postal cancellation and a shadow under the raised wax.
  for (const r of [22,16]) {
    c.beginPath(); c.arc(403,185,r,0,tau);
    c.lineWidth=2; c.strokeStyle='#79402b84'; c.stroke();
  }
  for (const y of [179,185,191]) {
    c.beginPath(); c.moveTo(351,y+5);
    c.bezierCurveTo(386,y-8,410,y+8,458,y-4);
    c.stroke();
  }
  const shade=c.createRadialGradient(258,136,20,258,136,51);
  shade.addColorStop(0,'#411e08ca');
  shade.addColorStop(1,'#411e0800');
  c.fillStyle=shade; c.fillRect(199,83,116,118);
}

export function paperPrints(c,tile) {
  tile(5,ink);
  slip(c);
  tile(6,umber);
  envelope(c);
  // A torn ticket book on the counter. Leave the language-independent
  // registration marks visible even in the mobile texture mip levels.
  tile(7,umber);
  paperStock(c,512,256,'#d2ab73',53);
  c.fillStyle='#29484c';
  c.fillRect(0,0,61,256);
  for (let i=0;i<8;i++) {
    c.fillStyle=umber;
    c.fillRect(89,28+27*i,386,2);
    c.fillStyle=ink;
    c.fillRect(115,41+27*i,120+i*19,5);
  }
  c.strokeStyle=red; c.lineWidth=7;
  c.beginPath(); c.arc(399,116,47,0,tau); c.stroke();
  c.fillStyle=red; c.fillRect(363,108,72,16);
}

export function placeTicket(ticket,action,taking) {
  // Flatten the curl at the rollers as the first few millimetres emerge.
  const feed = Math.max(.01,action.feed);
  ticket.scale.set(1,feed,feed);
  if (taking && !action.paper) {
    const lift = ease((printer.z-action.grip[2])/.23);
    ticket.position.set(printer.x+.13*lift,action.grip[1]-ticketHeight+.025*lift,printer.z-.35*lift);
    ticket.rotation.z = -.18*lift;
  } else {
    ticket.position.set(printer.x,printer.y,printer.z);
    ticket.rotation.z = 0;
  }
}

// Both the illustrated hands and the envelope follow the same target.
export function aimSeal(seal,action,camera) {
  seal.fromArray(action.seal);
  // With the log far to the left, the hands can start behind the printer.
  // Bring the left corner clear before it reaches the lid. Keep the exact
  // illustrated grip at release and the same landing point on the wood.
  const reach=camera.x/camera.z*Math.min(.20,seal.z-.04);
  const correction=Math.max(0,-.055-reach)*ease(action.slide/.30);
  seal.x+=(reach+correction)*(1-action.slide);
}

export function placeReport(report,action,seal,giving) {
  const k = action.slide;
  report.position.copy(seal);
  if (giving) {
    const push = ease((report.position.z-.04)/.2);
    report.position.y += .15*(1-push);
    report.position.z += .068*(1-push);
  }
  report.rotation.set(-k*Math.PI/2,0,-.09*k);
}

export function makePaper(ticket,report) {
  // The mouth and the midpoint of the top edge are both animation anchors.
  // Bend around them, in metres, without moving the grip or changing feed time.
  const strip=new T.PlaneGeometry(.069,ticketHeight,8,18);
  const p=strip.attributes.position;
  for (let i=0;i<p.count;i++) {
    const u=p.getX(i)/.0345, v=strip.attributes.uv.getY(i);
    const curl=Math.sin(v*Math.PI);
    const edge=Math.abs(u)>.99 && i%2 ? .00055 : 0;
    p.setXYZ(i,u*(.0345-edge),v*ticketHeight,(.0045*u*u+.005*Math.sin(v*tau))*curl);
  }
  strip.computeVertexNormals();
  ticket.put(strip,[0,0,0],[0xffffff,.79,-1,-4],[],5);

  // The unrotated envelope lies in XY. Its local +Z becomes up on landing.
  report.box([0,0,-.0015],[letter.width,letter.height,.0028],[0xc29d65,.77,0]);
  report.label([0,0,0],letter.width,letter.height,6);
  const wax=[0x086d70,.34,.19], raised=[0x2ccad1,.27,.18];
  const rim=new T.CylinderGeometry(.022,.024,.004,44);
  const w=rim.attributes.position;
  for (let i=0;i<w.count;i++) {
    const a=Math.atan2(w.getZ(i),w.getX(i));
    const k=1+.049*Math.sin(7*a)+.036*Math.sin(11*a-.7);
    w.setXYZ(i,k*w.getX(i),w.getY(i),k*w.getZ(i));
  }
  rim.computeVertexNormals();
  report.put(rim,[0,0,.002],wax,up);
  report.round([0,0,.0045],.019,.002,[0x122633,.5,.24],up);
  for (const r of [.018,.01]) report.put(new T.TorusGeometry(r,.0024,6,32),[0,0,.006],raised);
  report.round([0,0,.006],.004,.002,[0xc48039,.31,.7],up);
}
