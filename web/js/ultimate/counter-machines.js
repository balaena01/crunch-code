// Millimetre-sized details stay in the existing batched meshes.
import * as T from '../../vendor/three/three.module.min.js';
import { printer as slit } from './motion.js';

const tau=2*Math.PI, front=[Math.PI/2,0,0], horizontal=[0,0,Math.PI/2];
const bronze=[0xffffff,.33,.76,-5], steel=[0xffffff,.43,.59,-8];
const felt=[0x133337,.79,.04], jade=[0x176051,.4,.28];
const brass=[0xcf9150,.31,.79], nickel=[0xb1b2a1,.28,.71];
const ebony=[0x101719,.52,.14], rubber=[0x10131c,.61,.06], oxide=[0xb13b21,.46,.41];
const aqua=[0x40e8ed,0,0,1.7], amber=[0xff8824,0,0,1.45];

function screw(b,x,y,z,r,top=false) {
  b.put(new T.CylinderGeometry(r*.92,r,.002,10),[x,y,z],nickel,top?[]:front);
  b.put(new T.BoxGeometry(r*1.32,.00055,.00055),
    top?[x,y+.001,z]:[x,y,z+.001],rubber,top?[0,x*27,0]:[0,0,x*27]);
}

export function printer(b) {
  const {x,y,z}=slit;
  // Isolating feet, a cast metal bottom tray and a replaceable lid.
  for (const s of [-1,1]) {
    b.box([x+s*.088,.866,z+.015],[.042,.012,.164],rubber);
    b.box([x+s*.09,.872,z+.015],[.042,.006,.165],bronze);
  }
  b.box([x,.882,z+.015],[.241,.018,.199],ebony);
  b.box([x,.891,z+.015],[.237,.004,.197],bronze);
  b.box([x,.92,z+.015],[.231,.058,.187],steel);
  b.box([x,.949,z+.015],[.232,.004,.188],rubber);
  b.box([x,.954,z+.015],[.238,.007,.192],bronze);
  b.box([x,.96,z+.014],[.224,.009,.177],steel);
  // The two rollers straddle the slit. The paper begins at its original
  // world-space Y, clear of the cutter and the front edge of the lid.
  b.box([x,y-.006,z],[.139,.009,.029],ebony);
  for (const s of [-1,1]) {
    b.round([x,y-.005,z+s*.009],.0043,.108,s<0?nickel:rubber,horizontal);
    b.box([x,y-.005,z+s*.014],[.137,.009,.003],bronze);
    b.box([x+s*.061,y-.005,z],[.013,.01,.031],brass);
    screw(b,x+s*.061,y,z,.0033,true);
  }
  b.box([x,y-.0013,z],[.098,.0026,.004],[0x37dfff,0,0,7]);
  for (let i=-10;i<=10;i++) {
    b.put(new T.BoxGeometry(.0016,.002,.0028),[x+.0044*i,y-.0019,z+.005],nickel,[0,.65,0]);
  }
  // Side battens, cooling fins and feed tension controls.
  for (const s of [-1,1]) {
    const end=x+s*.109;
    b.box([end,.921,z+.015],[.014,.06,.193],bronze);
    b.box([end,.922,z+.112],[.011,.034,.002],ebony);
    b.box([end,.922,z+.1135],[.003,.029,.0015],aqua);
    for (const h of [.9,.941]) screw(b,end,h,z+.112,.0039);
    for (const d of [-.048,.064]) screw(b,x+s*.099,.965,z+d,.0039,true);
    for (let i=0;i<7;i++) {
      b.put(new T.BoxGeometry(.019,.0018,.003),[x+s*.085,.9649,z-.026+i*.008],rubber);
    }
    b.round([x+s*.117,.921,z+.025],.015,.01,ebony,horizontal);
    b.round([x+s*.124,.921,z+.025],.012,.005,bronze,horizontal);
    b.round([x+s*.127,.921,z+.025],.005,.002,nickel,horizontal);
  }
  // Hinged rear roll cover with exposed pivots.
  b.box([x,y-.002,z-.047],[.151,.021,.045],steel);
  b.round([x,y-.0005,z-.066],.0065,.141,bronze,horizontal);
  for (const s of [-1,1]) {
    b.box([x+s*.066,y-.001,z-.048],[.01,.023,.045],bronze);
    b.box([x+s*.079,.922,z+.11],[.028,.049,.009],bronze);
    b.box([x+s*.079,.921,z+.115],[.023,.044,.004],ebony);
    for (const h of [.906,.936]) screw(b,x+s*.079,h,z+.117,.0031);
    b.round([x+s*.079,.921,z+.118],.009,.006,brass,front);
    b.round([x+s*.079,.921,z+.122],.006,.003,s===1?amber:aqua,front);
  }
  // Recessed nameplate. The rim and the ribs cast onto the painted tray.
  b.box([x,.922,z+.112],[.14,.048,.009],bronze);
  b.box([x,.922,z+.117],[.135,.042,.004],ebony);
  b.label([x,.922,z+.1195],.129,.036,2);
  b.box([x,.966,z+.057],[.163,.005,.024],rubber);
  for (let i=0;i<8;i++) {
    const key=x-.068+i*.0194;
    b.box([key,.969,z+.056],[.016,.006,.015],i===0?oxide:steel);
    b.box([key,.9725,z+.057],[.01,.001,.003],i===1?aqua:i===0?amber:nickel);
  }
  for (let i=-9;i<=9;i++) {
    b.put(new T.BoxGeometry(.005,.006,.001),[x+i*.0108,.883,z+.115],i%4?steel:brass,[0,0,-.53]);
  }
}

const standRadius=.164;
export function placeCards(deck,aspect,hologram) {
  const size=Math.min(.84,aspect*.52);
  // Keep a gap to the left feed wheel, even on narrow screens.
  const clearance=-slit.x+.137+standRadius*size;
  const x=-Math.max(.55,clearance,Math.min(.92,.349*aspect))-.09*Math.abs(hologram);
  deck.position.set(x,.86*(1-size),.54*(1-size));
  deck.scale.setScalar(size);
}

export function cards(b) {
  // The card display and the three stacks all rest on the same plinth.
  const z=.54;
  b.round([0,.866,z],standRadius,.012,bronze);
  b.round([0,.878,z],.158,.012,steel);
  b.round([0,.885,z],.151,.003,aqua);
  b.round([0,.89,z],.148,.007,felt);
  const flat=[-Math.PI/2,0,0];
  b.put(new T.RingGeometry(.139,.141,44),[0,.8936,z],brass,flat);
  for (let i=0;i<32;i++) {
    const a=i*tau/32;
    b.put(new T.BoxGeometry(.006,.005,.004),[.158*Math.sin(a),.879,z+.158*Math.cos(a)],brass,[0,a,0]);
  }
  b.box([0,.901,z-.009],[.17,.015,.077],bronze);
  b.box([0,.91,z+.009],[.158,.009,.019],steel);
  for (let i=0;i<2;i++) {
    const pos=[-.03+i*.06,1.023,.518+.016*i];
    const rot=[-.18,0,.26-i*.52];
    for (let j=0;j<2;j++) {
      b.box([pos[0],pos[1]-j*.002,pos[2]-j*.004],[.142,.212,.003],j?ebony:[0xe9d5aa,.71,.03],rot);
    }
    b.label([pos[0],pos[1],pos[2]+.002],.141,.211,3+i,rot);
  }
  for (let i=0;i<3;i++) {
    const x=(i-1)*.059, front=z+.089-.012*Math.abs(i-1);
    const color=[oxide,jade,ebony][i], count=3+i*2;
    for (let j=0;j<count;j++) {
      const h=.898+.009*j;
      b.put(new T.CylinderGeometry(.026,.026,.009,20),[x,h,front],color);
      b.put(new T.CylinderGeometry(.0263,.0263,.0024,20,1,true),[x,h,front],brass);
      for (let k=0;k<4;k++) {
        const a=tau*k/4+.26*j;
        b.put(new T.BoxGeometry(.008,.008,.002),[x+.026*Math.sin(a),h,front+.026*Math.cos(a)],nickel,[0,a,0]);
      }
    }
    const top=.894+.009*count;
    b.put(new T.TorusGeometry(.018,.0014,4,20),[x,top,front],brass,flat);
    b.put(new T.CircleGeometry(.017,20),[x,top,front],ebony,flat);
    const star=new T.CircleGeometry(.012,10,Math.PI/2);
    const p=star.attributes.position;
    for (let k=2;k<=10;k+=2) p.setXY(k,p.getX(k)*.46,p.getY(k)*.46);
    b.put(star,[x,top+.0003,front],brass,flat);
  }
}
