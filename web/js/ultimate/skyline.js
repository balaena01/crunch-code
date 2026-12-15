// Traffic beyond the concourse and two travelling hoists inside the ruin.
// Work changes the routes and formation. They never move the player.
import * as T from '../../vendor/three/three.module.min.js';
import { ease, watch as watchPoint } from './motion.js';

const tau=Math.PI*2;
const sides=[-1,1];
const cross=[0,Math.PI/2,0];
const sail=[0xc98044,.65,.24,-3];

export function skyline({Metal,root,add,iron,brass,zinc,copper,rubber,signal,amber,red,lit}) {
  const ferry=new T.Group();
  root.add(ferry);
  const ship=new Metal();
  // The skin bulges between retaining bands. Use a lathe with the same
  // axial stations as the straps, including the narrower nose and tail.
  const skin=[];
  for (let i=-24;i<=24;i++) {
    const x=Math.min(.379,Math.max(-.379,i*.081/5));
    const r=.134*Math.sqrt(1-(x/.379)**2);
    skin.push(new T.Vector2(r*(1+.038*Math.sin(i*Math.PI/5)**2),x));
  }
  ship.put(new T.LatheGeometry(skin,28),[0,0,0],sail,[0,0,-Math.PI/2]);
  for (let i=-4;i<=4;i++) {
    const x=i*.081, r=.135*Math.sqrt(1-(x/.38)**2);
    ship.put(new T.TorusGeometry(r,.005,5,19),[x,0,0],i%2?iron:brass,cross);
    for (const s of sides) {
      ship.box([x,0,s*r],[.054,.026,.019],iron);
      ship.box([x,0,s*(r+.011)],[.042,.012,.006],i%2?amber:brass);
      ship.box([x,.019,s*(r+.006)],[.018,.01,.007],copper);
    }
  }
  ship.box([0,.134,0],[.34,.013,.029],iron);
  ship.box([.15,.165,0],[.007,.072,.007],zinc);
  ship.disc([.15,.204,0],.011,.013,red);
  ship.box([-.037,-.166,0],[.396,.068,.113],iron);
  ship.box([-.037,-.137,0],[.416,.009,.126],brass);
  ship.box([-.037,-.201,0],[.414,.012,.128],rubber);
  for (const s of sides) {
    ship.box([-.354,s*.084,0],[.132,.069,.018],zinc,[0,0,-s*.67]);
    ship.box([-.358,.002,s*.087],[.127,.015,.078],iron,[0,s*.58,0]);
    for (const side of sides) {
      ship.box([-.354,s*.088,side*.011],[.079,.014,.009],red,[0,0,-s*.67]);
      ship.strut([side*.242,-.051,s*.09],[side*.127,-.138,s*.059],.005,zinc);
      ship.strut([side*.162,-.081,s*.086],[side*.042,-.138,s*.059],.004,iron);
    }
    ship.box([s*.14,-.124,0],[.019,.077,.044],copper,[0,0,s*.22]);
    ship.put(new T.CylinderGeometry(.03,.025,.138,12),[-.211,-.125,s*.096],iron,[0,0,-Math.PI/2]);
    for (let i=0;i<4;i++) {
      ship.put(new T.CylinderGeometry(.032,.032,.007,12),[-.27+i*.024,-.125,s*.096],brass,[0,0,-Math.PI/2]);
    }
    ship.put(new T.CylinderGeometry(.018,.024,.035,12),[-.289,-.125,s*.096],signal,[0,0,-Math.PI/2]);
    ship.strut([-.15,-.153,s*.055],[-.193,-.124,s*.096],.013,iron);
    ship.box([0,-.192,s*.056],[.336,.011,.009],brass);
    for (let i=-2;i<=2;i++) {
      const x=i*.046+.021;
      ship.box([x,-.158,s*.057],[.036,.026,.008],i%3?lit:amber);
      ship.box([x,-.158,s*.062],[.003,.027,.004],iron);
    }
    ship.box([.144,-.162,s*.057],[.02,.035,.008],signal);
    ship.box([.354,.002,s*.052],[.049,.042,.026],iron,[0,s*.48,0]);
    ship.disc([.363,.003,s*.066],.017,.01,lit);
  }
  add(ship,0,0,0,ferry);
  const crate=new Metal();
  for (const s of sides) {
    crate.box([s*.112,-.087,0],[.006,.18,.006],rubber);
    crate.box([s*.116,-.209,0],[.014,.132,.142],brass);
    crate.box([0,-.213+s*.061,0],[.25,.009,.154],iron);
    for (const side of sides) {
      crate.strut([s*.109,-.16,side*.074],[0,-.242,side*.074],.009,zinc);
    }
  }
  crate.box([0,-.216,0],[.244,.128,.137],copper);
  for (const side of sides) {
    for (let i=-4;i<=4;i++) crate.box([i*.025,-.215,side*.068],[.009,.113,.007],iron);
    crate.box([0,-.236,side*.08],[.087,.028,.008],rubber);
    crate.box([0,-.236,side*.085],[.064,.011,.004],signal);
  }
  const freight=add(crate,-.026,-.17,0,ferry);

  // Folded wings and underslung lamps read at a distance. Reuse the same
  // small mesh for the entire escort, with a different flight path per pilot.
  const pilot=new Metal();
  pilot.put(new T.IcosahedronGeometry(.031).scale(1.34,.72,1),[0,0,0],zinc);
  pilot.disc([0,0,.026],.016,.014,signal);
  for (const s of sides) {
    pilot.box([s*.052,.009,0],[.075,.016,.022],iron,[0,0,.32*s]);
    pilot.box([s*.079,.014,0],[.026,.037,.027],brass);
    pilot.box([s*.079,-.009,0],[.022,.011,.021],amber);
  }
  const lead=add(pilot,0,0,0);
  const wings=[lead];
  for (let i=1;i<8;i++) {
    const follower=lead.clone();
    root.add(follower);
    wings.push(follower);
  }

  // The same pair of gate rails can carry a crystal or the alarm cages.
  const signalBox=new Metal();
  signalBox.box([0,.719,0],[.008,1.32,.009],iron);
  for (const s of sides) {
    signalBox.round([0,s*.107,0],.071,.021,brass);
    signalBox.round([0,s*.095,0],.063,.011,signal);
    signalBox.box([s*.079,0,0],[.009,.212,.01],zinc);
  }
  signalBox.round([0,.13,0],.044,.029,iron);
  const cage=add(signalBox,watchPoint.x,watchPoint.y,watchPoint.z);
  const quartz=new Metal();
  quartz.put(new T.OctahedronGeometry(.064).scale(1,1.42,1),[0,0,0],signal);
  for (const s of sides) {
    quartz.put(new T.TorusGeometry(.071,.003,4,21),[0,.013*s,0],brass,[1.2,.54*s,.2]);
    quartz.disc([s*.064,0,.032],.009,.009,lit);
  }
  const crystal=add(quartz,0,0,0,cage);
  const siren=new Metal();
  siren.round([0,0,0],.048,.156,red);
  for (const s of sides) {
    siren.box([0,s*.061,0],[.109,.016,.109],rubber);
    siren.disc([0,0,s*.037],.046,.024,amber);
    siren.disc([0,0,s*.051],.032,.017,lit);
    siren.box([s*.048,0,0],[.023,.128,.071],copper);
  }
  const light=add(siren,0,0,0,cage);
  const glass=new Metal();
  for (const s of sides) {
    glass.round([0,s*.076,0],.06,.009,copper);
    for (const k of sides) glass.box([.025*k,s*.041,0],[.007,.09,.008],brass,[0,0,-.534*s*k]);
  }
  glass.round([0,-.021,0],.003,.057,amber);
  const hourglass=add(glass,0,0,0,cage);
  const sand=new Metal();
  sand.round([0,.031,0],.043,.062,amber,[],.002);
  const lower=add(sand,0,-.069,0,hourglass),upper=add(sand,0,.069,0,hourglass);
  upper.rotation.x=Math.PI;
  const guard=new Metal();
  guard.box([0,0,0],[.137,.46,.059],iron);
  for (let i=-3;i<=3;i++) {
    guard.box([0,i*.057,.033],[.123,.026,.008],amber,[0,0,.39]);
    guard.box([.075,i*.057,.023],[.016,.036,.013],red);
  }
  const guards=sides.map(s=>add(guard,0,1.405,-1.69));
  let gate=0,hoist=0;
  return {
    wings,cage,ferry,
    move(t,shift) {
      const e=shift.events;
      const cycle=e.clock/15.6+.123;
      const pass=cycle%1;
      const escort=e.raid || (e.phase==='clear' && !e.failed && e.age<5.4);
      const carrying=e.phase==='party' || e.phase==='workflow';
      const heading=Math.floor(cycle)%2?-1:1;
      const u=carrying?.34+.119*Math.sin(.65*e.age+1.25):pass;
      ferry.visible=!e.alert && e.phase!=='swarm' && (carrying || u<.68);
      ferry.position.set(heading*(u-.34)*5.37,
        1.702+.074*Math.sin(u*9.33)+.018*Math.sin(t*2.39),-2.943-.312*Math.cos(t*.63));
      ferry.rotation.set(.041*Math.sin(t*1.46),heading<0?Math.PI+.19:.19,.039*Math.cos(u*8.8));
      freight.visible=carrying || Math.floor(cycle)%3===1;
      freight.rotation.z=.14*Math.sin(t*1.6);
      const lanes=escort?e.count:e.alert?0:pass>.66?5:0;
      for (let i=0;i<wings.length;i++) {
        const wing=wings[i],s=i%2?-1:1;
        wing.visible=i<lanes;
        if (!wing.visible) continue;
        const a=i*tau/lanes+t*(1.48+e.enraged*.61);
        if (e.phase==='swarm') {
          const span=.718+.13*Math.cos(3*a+.59*t);
          wing.position.set(span*Math.cos(a),1.417+.492*Math.sin(a),-2.43+Math.sin(a*2)*.255);
          wing.rotation.z=.452*Math.cos(a);
        } else if (carrying) {
          const d=(i>>1)*.117;
          wing.position.set(ferry.position.x*.43+s*(.535+d),1.583-d+.045*Math.sin(a*2),-2.36-d);
          wing.rotation.z=.23*Math.cos(a);
        } else {
          const leg=escort?e.age/5.4:(pass-.66)/.34;
          wing.position.set((leg-.5)*3.27-i*.115,1.51+.214*Math.sin(leg*7)+s*i*.064+.036*Math.sin(a),-2.64-i*.113);
          wing.rotation.z=.19*Math.cos(a);
        }
        wing.rotation.y=.29*Math.cos(a*.47);
      }
      const watch=e.alert || e.wait>0 || e.stage>=2;
      const dt=Math.min(.16,e.clock-(this.time??e.clock));
      this.time=e.clock;
      const rate=1-Math.exp(-dt*6.9);
      gate+=((e.alert?1:0)-gate)*rate;
      hoist+=((watch || e.charge>.06?1:0)-hoist)*rate;
      cage.visible=hoist>.02;
      cage.position.y=watchPoint.y+.013*Math.sin(t*2.07)+1.31*(1-ease(hoist));
      cage.rotation.z=.041*Math.sin(2*t);
      light.visible=e.alert;
      hourglass.visible=watch && !e.alert;
      const grain=((e.wait||e.chargeTime)*.5)%1;
      lower.scale.y=.075+.87*grain;
      upper.scale.y=1-.87*grain;
      hourglass.rotation.z=ease((grain-.769)/.231)*Math.PI;
      crystal.visible=!watch;
      crystal.scale.setScalar(.41+.59*e.charge);
      crystal.rotation.y=shift.drive*2.45;
      light.rotation.y=t*(e.high?4.9:3.81);
      for (let i=0;i<2;i++) {
        guards[i].visible=gate>.02;
        guards[i].position.x=sides[i]*(.605+.57*(1-ease(gate)));
        guards[i].rotation.z=sides[i]*.098;
      }
    },
  };
}
