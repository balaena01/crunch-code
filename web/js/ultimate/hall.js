// The outside world is visible through the hatch and the side breaches.
// The pressure ring, railings, mullions and loose conduit are geometry.
import * as T from '../../vendor/three/three.module.min.js';
import { Section, iron, brass, charcoal, wire, light, aqua, red, paint, linen,
  bronze, steel, concrete, fractured, pavement, rust, skyline, bottles, plank, parquet,
  faceUp, faceOut, sample, mains } from './architecture.js';
import { quarter } from './motion.js';
import { arcade, dispatch, archive, workshop, doorway, radioDesk, barStep, stools } from './stations.js';
import { barMounts } from './ventilation.js';

// The floor and pipe fittings behind the bar are visible from the card seats.
function serviceBay(b,s) {
  const x=s*1.907, z=.74;
  b.block([x,.058,z],[.43,.116,.33],fractured);
  b.block([x,.129,z],[.396,.028,.286],rust);
  for (const dx of [-.171,.171]) {
    for (const dz of [-.111,.111]) b.rod([x+dx,.14,z+dz],[x+dx,.16,z+dz],.018,iron,6);
  }
  for (let i=-1;i<=1;i++) {
    const px=x+s*i*.087;
    b.rod([px,.14,z],[px,3.29,z],.036,i===0?steel:i===1?rust:bronze,16);
    for (const y of [.156,.51,1.13,1.75,2.37,3.07]) {
      b.rod([px,y-.014,z],[px,y+.026,z],.043,bronze,12);
    }
  }
  b.block([x,1.13,z-.057],[.34,.059,.059],rust);
  b.block([x,.564,z+.046],[.343,.065,.024],steel);
  b.rod([x,.34,z],[x,.34,z+.111],.025,steel);
  b.ring([x,.34,z+.109],.094,.013,rust,[],20);
  for (let k=0;k<3;k++) {
    const a=k*Math.PI*2/3;
    b.rod([x,.34,z+.109],[x+Math.sin(a)*.09,.34+Math.cos(a)*.09,z+.109],.008,bronze,6);
  }
  b.bolt([x,.34,z+.12],.022,brass);
  b.tube(x-s*.087,.652,2.074,z+.061,aqua,.007);
  b.cable([[x,.55,.821],[x-s*.23,.39,.695],[x-s*.25,.04,.797],
    [x-s*.511,.019,1.02],[x-s*.837,.02,.81],[x-s*.877,.247,.165]],.019);
  // Reclaimed storage under the shelves, with a few broken chunks of the
  // original threshold left at the foot of the concrete pier.
  b.crate(x+s*.565,.004,.707,s<0 ? .513 : .426);
  for (let j=0;j<9;j++) {
    const r=.024+.052*sample(j+31*s);
    b.put(new T.DodecahedronGeometry(r),[s*(1.033+.31*sample(j+10*s)),.024,.22+.46*sample(j+38)],j%3?concrete:fractured,[j*.56,j,0]);
  }
}

function reception(b) {
  barMounts(b,steel,bronze);
  const opening = new T.Path();
  opening.absarc(0,-.37,.9,0,2*Math.PI);
  b.opening(0,1.75,0,8.4,3.5,opening);
  b.face([0,1.65,-5.4],19.2,10.8,skyline);
  // A service gantry beyond the glass moves independently of the skyline.
  for (const y of [.56,.68]) b.rod([-2,y,-1.35],[2,y,-1.35],.02,steel);
  for (const x of [-.81,.09,.94]) b.rod([x,.31,-1.35],[x,.72,-1.35],.019,iron);
  b.put(new T.RingGeometry(.824,1.014,96),[0,1.38,.06],rust);
  for (const [radius,thick,z,metal] of [[.84,.054,.04,steel],[.823,.013,.091,brass],
    [.882,.018,.084,bronze],[.945,.006,.08,brass],[1.006,.036,.048,steel]]) {
    b.ring([0,1.38,z],radius,thick,metal,[],96);
  }
  for (let i=0;i<36;i++) {
    const a=i*Math.PI/18;
    const p=[.919*Math.cos(a),1.38+.919*Math.sin(a),.08];
    if (i%6===0) b.block(p,[.19,.083,.113],bronze,[0,0,a]);
    b.bolt([p[0],p[1],i%6===0 ? .143:.09],.025,i%3===0?brass:iron);
  }
  for (const s of [-1,1]) {
    serviceBay(b,s);
    // Some bottles sit at the back of the cabinet. The nearer row stands
    // on actual shelves; the rails, glass and brass caps all catch the light.
    const x=s*1.8;
    b.block([x,1.39,.061],[1.03,1.84,.12],steel);
    b.face([x,1.39,.122],.975,1.62,bottles);
    b.block([s*1.154,1.49,.07],[.27,2.91,.19],s>0?fractured:concrete);
    b.rod([s*1.07,.3,.21],[s*1.07,2.8,.21],.032,bronze);
    b.block([s*2.37,1.72,.08],[.235,3.44,.42],fractured);
    for (let n=0;n<5;n++) {
      const y=.57+n*.404;
      b.block([x,y,.221],[1.048,.041,.35],plank);
      b.block([x,y+.019,.39],[1.046,.008,.016],bronze);
      if (n!==0 && !(s<0 && n===3)) b.block([x,y-.023,.281],[.97,.012,.027],light);
      if (n===4) break;
      b.rod([x-.506,y+.084,.382],[x+.506,y+.084,.382],.007,bronze);
      for (let j=0;j<8;j++) {
        const seed = s*397+n*10+j;
        if (sample(seed)<.38) continue;
        b.bottle(x-.412+.117*j,y+.022,.27,.14+.172*sample(seed+10),sample(seed+4)>.56);
      }
    }
    for (let i=0;i<3;i++) {
      const x1=s*(2.6+i*.11);
      b.rod([x1,0,.11],[x1,2.8,.11],.046,i===0?rust:iron);
      b.rod([x1,2.8,.11],[x1,2.8,1.24],.046,iron);
    }
    b.panel(s*3.41,1.46,.092,.89,1.64,mains);
    b.crate(s*3.24,0,.57,.86);
    b.crate(s*3.16,.62,.63,.53);
    b.rod([s*1.05,2.5,.2],[s*3.8,2.5,.2],.069,rust);
    b.cable([[s*3.25,3.39,.5],[s*2.02,2.7,.37],[s*1.05,2.14,.32],[s*.32,2.38,.18]],.021);
    b.cable([[s*2.12,2.78,.21],[s*1.41,2.32,.52],[s*1.11,2.01,.36],[s*.48,2.33,.26]],.009);
  }
  b.cable([[-1.47,2.69,.49],[-.59,2.27,.47],[.89,2.02,.4],[1.5,2.53,.48]],.012);
  b.cable([[-1.4,2.65,.51],[-.26,2.18,.52],[.82,2.035,.43],[1.49,2.51,.4]],.007,iron);
  b.cable([[1.33,2.61,.52],[1.19,1.72,.43],[1.095,1.32,.41],[1.05,1.466,.405]],.015);
  for (const y of [1.49,1.78]) b.rod([1.05,y,.14],[1.05,y,.377],.023,rust);
  b.tube(1.05,1.49,1.78,.405,aqua,.014);
  b.tube(-1.175,.95,1.355,.193,light,.017);
  b.cable([[-1.175,1.38,.193],[-1.198,1.435,.219],[-1.3,1.391,.243],[-1.351,1.409,.219]],.009);
}

function windowBay(b,x,side) {
  const gap = new T.Path();
  // Broken edges leave the reinforcement exposed.
  gap.moveTo(-.78,-.85);
  for (let i=0;i<15;i++) gap.lineTo(-.7+.21*(sample(side*30+i)-.5),-.8+.12*i);
  gap.lineTo(-.46,1.01);
  gap.lineTo(.11,.92);
  gap.lineTo(.39,1.045);
  for (let i=0;i<15;i++) gap.lineTo(.69+.24*(sample(side*40+i)-.5),.91-.129*i);
  gap.lineTo(-.18,-.89);
  gap.closePath();
  b.opening(x,1.75,0,2.16,3.5,gap);
  for (const offset of [-.85,.85]) {
    b.block([x+offset,1.745,.005],[.22,3.49,.29],offset*side>0?fractured:concrete);
    b.rod([x+offset,.24,.18],[x+offset,3.2,.18],.025,rust);
  }
  for (let i=0;i<6;i++) {
    const xx=x-.68+i*.275;
    const drop=sample(i+side)*.84;
    b.rod([xx,2.91,.016],[xx-.17*drop,2.44-drop,.06],.012,rust,6);
    b.rod([xx,.74,.02],[xx+drop*.1,1+drop*.3,.02],.012,iron,6);
  }
  b.rod([x-.86,1.185,.01],[x+.86,1.203,.02],.015,rust,8);
  b.block([x,.847,.041],[1.88,.117,.36],fractured);
  b.block([x,.933,.17],[1.81,.026,.26],rust);
  b.cable([[x-.9,2.89,.135],[x+.15,2.37,.02],[x+.67,1.85,.2],[x+.82,1.36,.28]],.018,wire);
  b.rod([x-.45,.66,-.79],[x+.51,2.89,-.79],.047,iron);
  b.rod([x+.51,2.89,-.79],[x+1.42,.46,-.79],.047,iron);
}

function sideWall(b,s) {
  b.face([0,1.66,-5.27],23,12.94,skyline);
  b.block([0,1.75,-.09],[4.09,3.5,.18],concrete);
  windowBay(b,-3.12,s);
  windowBay(b,3.12,-s);
  for (const dir of [-1,1]) {
    const x=1.947*dir;
    b.block([x,1.75,.14],[.33,3.5,.33],fractured);
    b.block([x+.11*dir,1.76,.32],[.08,3.48,.065],rust);
    b.rod([x,.08,.326],[x,3.34,.326],.034,steel);
    for (const y of [.23,.57,2.07,2.71]) b.rod([x,y,.326],[x,y+.04,.326],.05,brass);
    b.tube(x,1.11,1.87,.377,s>0?red:aqua);
  }
  b.block([0,2.85,.02],[8.4,.18,.25],rust);
  b.rod([-4.2,2.73,.22],[4.2,2.73,.22],.051,steel);
  b.cable([[-2.11,3.26,.45],[-.96,2.67,.51],[.42,2.58,.39],[1.02,2.66,.55],[2.6,2.98,.32]],.022);
  b.cable([[-2.02,2.76,.41],[-1.68,1.86,.4],[-1.59,1.76,.53],[-.78,2.71,.36]],.011,wire);
}

function shell(b) {
  b.face([0,0,2.2],8.42,8.42,pavement,faceUp,3.52);
  b.face([0,3.5,2.2],8.44,8.44,concrete,faceOut,3);
  const {start,end,top}=barStep;
  const centre=(start+end)/2;
  b.block([0,.028,centre],[5.82,.055,end-start],plank);
  b.face([0,top,centre],5.76,end-start-.05,parquet,faceUp,3.8);
  for (const z of [start+.025,end-.035]) b.block([0,top+.001,z],[5.81,.009,.025],bronze);
  for (const z of [-1.68,.22,2.2,4.39,6.21]) {
    b.block([0,3.29,z],[8.37,.32,.18],steel);
    b.block([0,3.13,z],[8.33,.03,.3],rust);
    for (let i=-3;i<4;i++) b.rod([i-.25,3.46,z+.13],[i+.25,3.14,z+.13],.025,iron);
  }
  for (const s of [-1,1]) {
    for (let i=0;i<4;i++) {
      const x=s*(2.99+.23*i);
      b.rod([x,3.023,-1.93],[x,3.023,6.3],.066+.015*i,i%2?rust:iron,16);
      for (const z of [-1.25,.85,3.7,5.84]) b.rod([x,3.023,z],[x,3.023,z+.076],.093+.015*i,steel);
    }
    b.cable([[s*3.11,3.04,-1.5],[s*2.22,2.58,-.16],[s*2.53,2.74,2.22],[s*3.14,3,2.68]],.026,wire);
    b.cable([[s*2.26,3.17,1.45],[s*2.68,2.5,2.94],[s*2.7,2.33,4.41],[s*3.36,3,5.58]],.017,wire);
    b.shade(s*2.49,2.34,2.2,s<0?light:red);
    b.shade(s*1.39,2.25,4.76,light);
    for (let i=0;i<37;i++) {
      const x=s*(3.18+sample(i)*.86), z=-1.9+sample(i*3+4)*8;
      const r=.019+.085*sample(i-4);
      b.put(new T.DodecahedronGeometry(r),[x,.014,z],i%2?concrete:fractured,[0,i,0]);
    }
  }
  for (const left of [-.8,.8]) {
    b.block([left,3.021,2.2],[.14,.14,2.68],steel);
    b.rod([left,2.94,.93],[left,2.94,3.36],.016,aqua);
  }
  // Two recessed cable runs and the yellow edges of the central walkway.
  for (const s of [-1,1]) {
    b.block([s*1.91,.006,3.26],[.186,.011,4.61],steel);
    for (const shift of [-.1,.1]) b.block([s*1.91+shift,.009,3.26],[.018,.014,4.62],rust);
    for (let i=0;i<21;i++) {
      b.block([s*1.74,.002,1.21+i*.21],[.036,.002,.118],paint);
      b.block([s*1.91,.015,1.16+i*.219],[.169,.009,.019],iron);
    }
  }
}

function countertop(b) {
  // A few personal effects stay at the bar after the arcade moved east.
  b.block([.575,.864,.47],[.379,.008,.24],charcoal);
  b.block([.575,.88,.47],[.39,.025,.252],steel);
  const tilt=[0,.18,0];
  b.block([.612,.897,.494],[.143,.009,.181],plank,tilt);
  b.block([.612,.922,.494],[.135,.041,.172],linen,tilt);
  for (let i=0;i<5;i++) b.block([.612,.905+.008*i,.494],[.136,.001,.174],paint,tilt);
  b.block([.612,.947,.494],[.143,.009,.181],rust,tilt);
  b.block([.546,.923,.506],[.013,.058,.182],bronze,tilt);
  for (const z of [.446,.481,.538,.572]) {
    b.block([.546+(z-.506)*.18,.95,z],[.018,.005,.008],brass,tilt);
  }
  b.round([.484,.949,.54],.049,.117,[0xffffff,.33,.15,-23],[0,Math.PI-.31,0],.057);
  b.ring([.484,1.007,.54],.054,.004,bronze,faceUp);
  b.round([.484,1.008,.54],.05,.003,[0x1a1011,.16,.02]);
  b.ring([.484,1.01,.54],.046,.0009,[0x804523,.22,.05],faceUp);
  b.ring([.424,.951,.54],.033,.007,steel);
  b.bottle(.713,.893,.382,.272,true);
  b.bottle(.827,.86,.41,.321,false);
  b.round([.41,.867,.532],.037,.011,bronze);
  for (let i=0;i<3;i++) b.block([.608+i*.008,.953+.003*i,.526],[.094,.003,.065],linen,[0,i*.14,0]);
  b.label([.624,.9607,.526],.094,.065,7,[-Math.PI/2,0,.28]);
  b.rod([.563,.956,.469],[.654,.956,.45],.004,paint,6);
  b.rod([.654,.956,.45],[.667,.956,.447],.002,linen,6);
  b.rod([.561,.956,.469],[.575,.956,.466],.0045,bronze,8);
  for (const s of [-1,1]) {
    b.bottle(s*1.316,.86,.51,.31,s<0);
    b.bottle(s*1.41,.86,.43,.264,s>0);
    b.rod([s*2.46,.23,1.21],[s*.84,.23,1.21],.031,bronze);
    for (const x of [.876,1.55,2.41]) b.rod([s*x,.225,1.21],[s*x,.235,.98],.026,steel);
  }
}

export function buildHall(surface) {
  const hall = new T.Group(), targets = [];
  function add(fill,x,z,angle,action) {
    const b = new Section();
    fill(b);
    const mesh = b.build(surface);
    if (fill===stools) mesh.name='stools';
    if (fill===countertop) mesh.layers.enable(2);
    mesh.rotation.y = angle;
    mesh.position.set(x,0,z);
    if (action) {
      mesh.userData.action = action;
      targets.push(mesh);
    }
    hall.add(mesh);
  }
  add(shell,0,0,0);
  add(reception,0,-2,0);
  add(countertop,0,0,0);
  add(stools,0,0,0);
  add(b => sideWall(b,1),4.2,2.2,-quarter);
  add(b => sideWall(b,-1),-4.2,2.2,quarter);
  add(arcade,4.2,2.2,-quarter);
  add(archive,-4.2,2.2,quarter);
  add(dispatch,-4.2,2.2,quarter,'sessions');
  add(workshop,0,6.4,Math.PI);
  add(doorway,0,6.4,Math.PI,'guild');
  add(radioDesk,0,6.4,Math.PI,'options');
  return { hall,targets };
}
