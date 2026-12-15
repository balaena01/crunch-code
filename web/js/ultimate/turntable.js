import * as T from '../../vendor/three/three.module.min.js';
import { phonograph, ease } from './motion.js';
import { Piece, Objects3D, brass, rubber, iron, gold, teal, red, flat, upright, inscription } from './game-parts.js';
import { recordPrint, meterPrint } from './record-print.js';

const pivot=[.156,.112,-.105];
const silver=[0xd9cbb2,.205,.8], enamel=[0x215455,.295,.46], ebony=[0x0c0f15,.31,.08];
const walnut=[0x8e4221,.38,.09,.25], copper=[0xac5729,.37,.68];
const tau=Math.PI*2, hub=-.036;
const gauges=[-.076,-.014], stylus=[-.008,-.0289,.211];

function screw(p,x,y,z) {
  p.put(new T.CylinderGeometry(.0042,.0046,.0022,12),[x,y,z],silver);
  p.box([x,y+.00116,z],[.0064,.0003,.0012],ebony,[0,x*7+z*4,0]);
}

function vinyl() {
  const disc=new Piece();
  // The stroboscope scale belongs to the rotating platter.
  disc.put(new T.CylinderGeometry(.145,.148,.008,80),[0,-.009,0],silver);
  disc.put(new T.CylinderGeometry(.1462,.1476,.0038,80),[0,-.009,0],ebony);
  for (let i=0;i<84;i++) {
    const a=i*tau/84;
    disc.box([.1471*Math.sin(a),-.009,.1471*Math.cos(a)],[.005,.0025,.0016],silver,[0,a,0]);
  }
  disc.ring([0,-.004,0],.143,.0017,brass,flat);
  disc.put(new T.CylinderGeometry(.141,.141,.003,80),[0,-.004,0],rubber);
  disc.put(new T.CylinderGeometry(.139,.139,.0045,80),[0,-.00025,0],ebony);
  disc.print(new T.CircleGeometry(.1387,80),[0,.0021,0],flat,recordPrint,.24);
  disc.round([0,.0028,0],.009,.0014,brass,[],.008);
  disc.round([0,.007,0],.005,.01,silver);
  disc.round([0,.012,0],.0047,.002,brass,[],.003);
  return disc;
}

function controls(p) {
  // Knurled level wheel and its recessed scale.
  p.round([.144,.065,.125],.031,.003,iron);
  p.round([.144,.067,.125],.023,.003,rubber);
  p.round([.144,.076,.125],.019,.016,brass);
  for (let i=0;i<28;i++) {
    const a=i*tau/28;
    p.box([.144+.019*Math.sin(a),.076,.125+.019*Math.cos(a)],[.0016,.012,.0011],copper,[0,a,0]);
  }
  p.round([.144,.084,.125],.0165,.0025,iron);
  p.round([.144,.085,.125],.011,.001,ebony);
  p.box([.14,.086,.117],[.002,.002,.014],gold,[0,.45,0]);
  for (let i=-8;i<=8;i++) {
    const a=i*.292;
    p.box([.144+.026*Math.sin(a),.067,.125-.026*Math.cos(a)],
      [.0012,.001,i%4?.003:.006],i>5?copper:silver,[0,-a,0]);
  }
  // A fluted cue lever in a brass-lined channel and a pair of rocker keys.
  p.box([.132,.065,-.009],[.019,.004,.083],brass);
  p.box([.132,.067,-.009],[.016,.003,.08],iron);
  p.box([.132,.0685,-.009],[.006,.001,.071],ebony);
  for (let i=-5;i<=5;i++) {
    p.box([.116,.064,-.009+i*.0062],[i%5?.005:.009,.001,.001],silver);
  }
  p.box([.132,.073,-.018],[.004,.01,.005],silver);
  p.box([.132,.079,-.018],[.024,.005,.012],brass);
  for (const z of [-.021,-.018,-.015]) p.box([.132,.0816,z],[.02,.001,.001],iron);
  p.box([.164,.065,-.024],[.029,.006,.057],rubber);
  for (const z of [-.037,-.011]) {
    p.box([.164,.071,z],[.023,.006,.022],iron,[.17,0,0]);
    p.box([.164,.075,z-.004],[.013,.001,.003],z<-.02?gold:silver,[.17,0,0]);
  }
}

function panel(p) {
  p.box([0,.037,.164],[.329,.027,.004],brass);
  p.box([0,.037,.166],[.323,.024,.003],ebony);
  for (const x of gauges) {
    p.box([x,.037,.168],[.059,.022,.002],copper);
    p.face([x,.037,.1691],.056,.019,[],meterPrint,.58,.002);
    p.round([x,.0302,.170],.002,.002,iron,upright);
    p.box([x,.0258,.168],[.045,.0012,.001],teal);
  }
  p.face([.081,.037,.168],.114,.019,[],inscription(.114,.019,['33⅓   /   45']),.54);
  for (const x of [-.143,-.125]) {
    p.round([x,.037,.168],.006,.003,brass,upright);
    p.round([x,.037,.17],.004,.003,x<-.14?red:teal,upright);
  }
}

function plinth() {
  const p=new Piece();
  for (const x of [-.171,.171]) for (const z of [-.135,.135]) {
    p.round([x,.008,z],.017,.016,rubber);
    p.round([x,.013,z],.0175,.004,brass);
  }
  p.box([0,.018,0],[.39,.012,.321],iron);
  p.box([0,.037,0],[.394,.034,.326],walnut);
  p.box([0,.054,0],[.395,.005,.327],brass);
  p.box([0,.059,0],[.389,.009,.321],enamel);
  for (const x of [-.19,.19]) {
    p.box([x,.037,0],[.015,.034,.328],iron);
    p.box([x,.064,0],[.001,.001,.306],brass);
    for (const z of [-.148,.148]) {
      p.box([x,.037,z],[.019,.035,.036],brass);
      p.box([x,.037,z],[.02,.026,.031],iron);
      screw(p,x,.064,z);
    }
  }
  for (const z of [-.155,.155]) p.box([0,.064,z],[.38,.001,.0012],brass);
  for (const x of [-.152,.08]) {
    p.box([x,.064,-.145],[.045,.003,.024],iron);
    p.round([x,.069,-.151],.006,.044,brass,[0,0,Math.PI/2]);
    for (const sign of [-1,1]) {
      p.box([x+sign*.014,.068,-.151],[.003,.011,.013],iron);
      screw(p,x+sign*.014,.066,-.139);
    }
  }
  for (let i=0;i<8;i++) {
    p.box([-.164,.064,.093+i*.007],[.031,.001,.0038],rubber);
    p.box([-.164,.0648,.094+i*.007],[.033,.001,.0017],iron);
  }
  p.put(new T.CylinderGeometry(.15,.151,.005,80),[hub,.066,0],ebony);
  p.round([pivot[0],.07,pivot[2]],.031,.014,iron);
  p.round([pivot[0],.084,pivot[2]],.025,.016,brass);
  p.round([pivot[0],.096,pivot[2]],.018,.017,ebony);
  for (let i=0;i<24;i++) {
    const a=i*tau/24;
    p.box([pivot[0]+.025*Math.sin(a),.085,pivot[2]+.025*Math.cos(a)],
      [.001,.009,.001],copper,[0,a,0]);
  }
  // The rest meets the raised S-arm, with an open left edge to cue across.
  p.round([.162,.067,.045],.014,.007,iron);
  p.round([.162,.089,.045],.006,.041,silver);
  p.box([.162,.111,.045],[.024,.008,.012],brass);
  p.box([.162,.1166,.045],[.019,.004,.011],rubber);
  p.box([.171,.118,.045],[.003,.012,.012],brass);
  controls(p);
  panel(p);
  return p;
}

function tonearm() {
  const arm=new Piece();
  arm.round([0,0,0],.017,.021,silver);
  arm.round([0,.011,0],.013,.004,iron);
  arm.round([0,.014,0],.007,.003,brass);
  screw(arm,0,.0155,0);
  for (const z of [-.04,-.027]) arm.round([0,0,z],.015,.012,iron,[Math.PI/2,0,0]);
  arm.round([0,0,-.034],.0155,.003,brass,[Math.PI/2,0,0]);
  for (let i=0;i<22;i++) {
    const a=i*tau/22;
    arm.box([.015*Math.cos(a),.015*Math.sin(a),-.04],[.001,.0015,.007],silver,[0,0,a]);
  }
  const path=new T.CatmullRomCurve3([[0,0,-.045],[0,0,.11],[.006,-.001,.149],[0,-.006,.181],[-.004,-.009,.197]]
    .map(v=>new T.Vector3(...v)));
  arm.put(new T.TubeGeometry(path,18,.0045,10),[0,0,0],silver);
  arm.round([0,0,.055],.0054,.052,brass,[Math.PI/2,0,0]);
  for (const z of [.026,.03,.08,.084,.103]) arm.round([0,0,z],.0058,.002,iron,upright);
  for (const side of [-1,1]) {
    const wire=new T.CatmullRomCurve3([[0,-.003,.16],[side*.005,-.007,.178],
      [side*.004-.003,-.014,.191],[-.008+side*.003,-.018,.204]].map(v=>new T.Vector3(...v)));
    arm.put(new T.TubeGeometry(wire,9,.0008,5),[0,0,0],side<0?copper:enamel);
  }
  arm.box([-.006,-.011,.203],[.019,.009,.032],iron,[0,-.32,0]);
  for (const z of [.199,.203,.207]) {
    arm.box([-.006-(z-.203)*.33,-.0064,z],[.013,.0006,.002],rubber,[0,-.32,0]);
  }
  arm.box([.004,-.007,.216],[.026,.003,.006],silver,[0,-.32,0]);
  arm.box([-.008,-.018,.211],[.016,.009,.017],[0xc7432d,.24,.26],[0,-.32,0]);
  arm.round([stylus[0],stylus[1]+.0034,stylus[2]],.00042,.0068,silver,[],.002);
  arm.box([-.01,-.006,.214],[.012,.001,.004],teal,[0,-.32,0]);
  return arm;
}

// Move only the platter, arm and meter needles. Keep the room lighting cached.
export class Turntable {
  constructor(scene,moving,uniforms,defines,music) {
    this.music=music;
    const {x,y,z}=phonograph;
    this.level=uniforms.musicLight.value;
    this.tip=new T.Vector3();
    const base=this.base=new Objects3D(scene,uniforms,{...defines,COUNTERTOP:1},512,128);
    const live=this.live=new Objects3D(moving,{
      ...uniforms,spindle:{value:new T.Vector2(x+hub,z)},stylus:{value:this.tip},
    },{...defines,COUNTERTOP:1,VINYL:1},512,512);
    this.groups=[base.group,live.group];
    for (const group of this.groups) group.position.set(x,y,z);
    const action={action:'music'};
    base.add(plinth(),[0,0,0],[],action);
    this.disc=live.add(vinyl(),[hub,.081,0],[],action);
    this.arm=live.add(tonearm(),pivot,[],action);
    const needle=new Piece();
    needle.box([0,.0073,0],[.00084,.0146,.00045],ebony);
    needle.box([0,.0135,0],[.0011,.003,.00055],copper);
    this.needles=gauges.map(x=>live.add(needle,[x,.0302,.1697],[],action));
    base.finish();
    live.finish();
    this.speed=this.drop=0;
  }
  animate(ms) {
    const dt=Math.min(.12,(ms-(this.last??ms))/1000);
    this.last=ms;
    const running=this.music?.playing;
    this.speed+=((running?1:0)-this.speed)*(1-Math.exp(-dt*(running?10:4)));
    this.disc.rotation.y=(this.disc.rotation.y-this.speed*dt*tau*5/9)%tau;
    this.drop=Math.min(1,Math.max(0,this.drop+dt*(running?1.5:-1.85)));
    this.arm.rotation.order='YXZ';
    this.arm.rotation.y=-ease(this.drop/.79)*(.445+.341*(this.music?.progress||0));
    const contact=ease((this.drop-.79)/.21);
    this.arm.rotation.x=-.085*(1-contact);
    this.tip.fromArray(stylus).applyQuaternion(this.arm.quaternion).add(this.arm.position);
    this.tip.set(this.tip.x-hub,this.tip.z,contact);
    for (let i=0;i<this.needles.length;i++) {
      this.needles[i].rotation.z=1.04-2.08*Math.min(1,Math.sqrt(this.level[i])*1.35);
    }
  }
  dispose() { this.base.dispose(); this.live.dispose(); }
}
