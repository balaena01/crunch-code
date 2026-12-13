import * as T from '../../vendor/three/three.module.min.js';
import { phonograph, ease } from './motion.js';
import { Piece, Objects3D, brass, rubber, iron, gold, teal, red, flat, words, inscription } from './game-parts.js';

const pivot = [.156,.112,-.105];
const silver = [0xd9cbb2,.205,.8], enamel = [0x0b3a43,.295,.46], ebony = [0x101017,.31,.27];
const tau=Math.PI*2, hub=-.036;

function vinyl() {
  const disc=new Piece();
  disc.put(new T.CylinderGeometry(.139,.139,.004,80),[0,0,0],ebony);
  disc.print(new T.CircleGeometry(.1387,80),[0,.0021,0],flat,{
    w:500,h:500, draw(c) {
      c.translate(250,250);
      const arc=(r,ink,width=1,start=0,end=tau)=>{
        c.beginPath();
        c.arc(0,0,r,start,end);
        c.strokeStyle=ink;
        c.lineWidth=width;
        c.stroke();
      };
      c.fillStyle='#090911';
      c.fillRect(-250,-250,500,500);
      for (let i=91;i<248;i+=2) arc(i,i%7===0?'#303441':'#1f202d',1.12);
      for (const r of [93,132,174,222,247]) arc(r,'#070912',3);
      arc(246,'#929a98',1.1,.34,2.6);
      arc(229,'#595662',.7,-1.53,-1.11);
      arc(87,'#b76645',1.7);
      arc(41,'#bd3a21',82);
      c.fillStyle='#092c36';
      c.fillRect(-79,-17,158,34);
      arc(78,'#ffdb7a',3);
      arc(70,'#ffdd92',1,-2.59,-.55);
      arc(62,'#ffdd92',1,.67,2.45);
      for (let i=0;i<5;i++) {
        c.beginPath();
        c.moveTo(-51,-25-i*5);
        c.bezierCurveTo(-9,-5-i*5,4,-54-i*5,51,-29-i*5);
        c.strokeStyle='#ffe4a8';
        c.lineWidth=2.6;
        c.stroke();
      }
      words(c,'A',-49,0,20);
      words(c,'33⅓',49,0,14);
      words(c,'01',0,38,26);
    }
  },.39);
  disc.round([0,.007,0],.005,.01,silver);
  disc.round([0,.012,0],.0047,.002,brass,[],.003);
  return disc;
}

function plinth() {
  const p=new Piece();
  for (const x of [-.171,.171]) for (const z of [-.135,.135]) {
    p.round([x,.008,z],.017,.016,rubber);
    p.round([x,.013,z],.0175,.004,brass);
  }
  p.box([0,.018,0],[.39,.012,.321],iron);
  p.box([0,.037,0],[.394,.034,.326],[0x773617,.42,.19]);
  p.box([0,.054,0],[.395,.005,.327],brass);
  p.box([0,.059,0],[.389,.009,.321],enamel);
  for (const x of [-.19,.19]) {
    p.box([x,.037,0],[.015,.034,.328],iron);
    for (const z of [-.151,.151]) {
      p.round([x,.064,z],.004,.003,silver);
      p.box([x,.0656,z],[.006,.0006,.001],ebony,[0,x*7+z*3,0]);
    }
  }
  // A shallow stamped platter with two contrasting bands and strobe marks.
  p.round([hub,.066,0],.15,.006,ebony);
  p.put(new T.CylinderGeometry(.145,.148,.008,80),[hub,.072,0],silver);
  p.ring([hub,.077,0],.143,.0017,brass,flat);
  p.round([hub,.077,0],.141,.003,rubber);
  for (let i=0;i<84;i++) {
    const a=i*tau/84;
    p.box([hub+.1455*Math.sin(a),.073,.1455*Math.cos(a)],[.004,.0035,.002],iron,[0,a,0]);
  }
  p.round([pivot[0],.07,pivot[2]],.029,.014,iron);
  p.round([pivot[0],.084,pivot[2]],.024,.016,brass);
  p.round([pivot[0],.096,pivot[2]],.018,.017,ebony);
  p.round([.156,.076,.049],.008,.025,silver);
  p.box([.156,.093,.049],[.027,.011,.011],ebony);
  p.box([.156,.1,.049],[.028,.005,.012],brass);
  // Finger wheel, cue switch and inset meter behind a brass bezel.
  p.round([.144,.066,.125],.024,.005,rubber);
  p.round([.144,.075,.125],.019,.016,brass);
  p.round([.144,.084,.125],.015,.003,iron);
  p.box([.14,.086,.117],[.002,.002,.014],gold,[0,.45,0]);
  for (let i=-5;i<=5;i++) {
    const a=i*.405;
    p.box([.144+.027*Math.sin(a),.064,.125-.027*Math.cos(a)],[.0015,.001,.005],silver,[0,-a,0]);
  }
  p.box([.158,.065,-.012],[.028,.007,.048],rubber);
  for (const z of [-.023,-.001]) p.box([.158,.07,z],[.02,.006,.016],z<-.01?gold:iron);
  p.box([0,.037,.164],[.329,.027,.004],brass);
  p.box([0,.037,.166],[.323,.024,.003],ebony);
  for (const x of [-.099,-.04]) for (let i=0;i<12;i++) {
    p.box([x+i*.0044,.037,.168],[.0027,.012,.001],i<7?teal:i<9?gold:iron);
  }
  p.face([.081,.037,.168],.117,.022,[],inscription(.117,.022,['33⅓   /   45']),.62);
  for (const x of [-.143,-.125]) p.round([x,.037,.168],.005,.003,x<-.14?red:teal,[Math.PI/2,0,0]);
  return p;
}

function tonearm() {
  const arm=new Piece();
  arm.round([0,0,0],.017,.021,silver);
  arm.round([0,.011,0],.013,.004,iron);
  arm.round([0,.014,0],.007,.003,brass);
  for (const z of [-.04,-.027]) arm.round([0,0,z],.015,.012,iron,[Math.PI/2,0,0]);
  arm.round([0,0,-.034],.0155,.003,brass,[Math.PI/2,0,0]);
  const path=new T.CatmullRomCurve3([[0,0,-.045],[0,0,.11],[.006,-.001,.149],[0,-.006,.181],[-.004,-.009,.197]]
    .map(v=>new T.Vector3(...v)));
  arm.put(new T.TubeGeometry(path,18,.0045,10),[0,0,0],silver);
  arm.round([0,0,.055],.0054,.052,brass,[Math.PI/2,0,0]);
  arm.box([-.006,-.011,.203],[.019,.009,.032],iron,[0,-.32,0]);
  arm.box([.004,-.007,.216],[.026,.003,.006],silver,[0,-.32,0]);
  arm.box([-.008,-.018,.211],[.016,.009,.017],[0xc7432d,.24,.26],[0,-.32,0]);
  arm.round([-.008,-.026,.211],.0006,.007,silver,[],.002);
  arm.box([-.01,-.006,.214],[.012,.001,.004],teal,[0,-.32,0]);
  return arm;
}

// Only the vinyl and tonearm turn. Keep the room and its expensive lighting cached.
export class Turntable {
  constructor(scene,moving,uniforms,defines,music) {
    this.music=music;
    const {x,y,z}=phonograph;
    const base=this.base=new Objects3D(scene,uniforms,defines,512,128);
    const live=this.live=new Objects3D(moving,{...uniforms,spindle:{value:new T.Vector2(x+hub,z)}},
      {...defines,VINYL:1},512,512);
    this.groups=[base.group,live.group];
    for (const group of this.groups) group.position.set(x,y,z);
    const action={action:'music'};
    base.add(plinth(),[0,0,0],[],action);
    this.disc=live.add(vinyl(),[hub,.081,0],[],action);
    this.arm=live.add(tonearm(),pivot,[],action);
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
    this.arm.rotation.x=-.085*(1-ease((this.drop-.79)/.21));
  }
  dispose() { this.base.dispose(); this.live.dispose(); }
}
