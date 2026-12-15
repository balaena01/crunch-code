// The cable car on the left of the porthole takes interchangeable tools.
// Build each insert only on first use. Everything here lives in world space.
import * as T from '../../vendor/three/three.module.min.js';
import { ease, hoist } from './motion.js';

const tau=2*Math.PI;
const sides=[-1,1];

export function workbench({Metal,add,root,iron,brass,zinc,copper,rubber,ivory,signal,amber,lit}) {
  const lift=new T.Group();
  root.add(lift);
  const b=new Metal();
  for (const s of sides) {
    const x=s*.091;
    b.box([x,.89,0],[.007,1.63,.007],rubber);
    b.box([x+.003,.89,.004],[.002,1.63,.003],zinc);
    b.box([x,.129,0],[.029,.077,.038],iron);
    b.disc([x,.149,.023],.018,.022,brass);
    b.disc([x,.149,.035],.008,.004,rubber);
    b.rim([x,.149,.033],.014,.002,copper);
    b.put(new T.CylinderGeometry(.005,.006,.004,6),[x,.149,.037],zinc,[Math.PI/2,0,0]);
    b.strut([x,.132,.021],[x*.64,.093,.021],.012,iron);
    b.box([x,.18,.001],[.018,.019,.023],copper);
    const wire=new T.CatmullRomCurve3([[.097,.138,-.009],[.153,.139,-.01],
      [.17,.068,.013],[.147,.017,.018]].map(([x,y,z])=>new T.Vector3(x*s,y,z)));
    b.put(new T.TubeGeometry(wire,12,.004,6),[0,0,0],rubber);
    b.box([s*.146,-.006,.013],[.026,.092,.055],iron);
    for (let i=0;i<3;i++) b.box([s*.147,i*.018-.026,.042],[.014,.006,.006],i===0?amber:zinc);
  }
  b.disc([0,0,0],.153,.055,iron);
  b.rim([0,0,.026],.148,.008,brass);
  b.disc([0,0,.033],.134,.021,[0x112b30,.38,.46,-5]);
  b.rim([0,0,.044],.114,.004,copper);
  b.rim([0,0,.03],.143,.002,iron);
  for (let i=0;i<24;i++) {
    const a=i*tau/24;
    b.tooth(a,.14,.031,.011,.012,.008,i%3?zinc:rubber);
    if (i%3===0) {
      b.arc(0,0,.044,.112,.005,a,.69,signal);
      b.put(new T.CylinderGeometry(.004,.005,.005,6),
        [.14*Math.cos(a),.14*Math.sin(a),.037],brass,[Math.PI/2,0,0]);
    }
  }
  add(b,0,0,0,lift);
  const gauge=new Metal();
  for (let i=0;i<36;i++) {
    const a=i*tau/36;
    gauge.tooth(a,.127,.052,.012,.013,.012,i%6===0?amber:brass);
    if (i%12===0) gauge.arc(0,0,.059,.134,.014,a,.29,signal);
  }
  const ring=add(gauge,0,0,0,lift);
  const meter=new Metal();
  for (let i=0;i<8;i++) meter.arc(0,0,.061,.162,.007,-2.61+i*.264,.214,amber);
  const scale=add(meter,0,0,0,lift);
  const ticks=scale.geometry.index.count/8;

  function insert(parent,kind) {
    const build=(part,x=0,y=0,z=0)=>add(part,x,y,z,parent);
    // One dotted, graduated scope and a revolving brass sweep arm.
    function scan() {
      const face=new Metal(),arm=new Metal();
      for (let i=0;i<48;i++) {
        face.tooth(tau*i/48,.097,.006,i%4?.005:.009,.0019,.003,i%4?iron:brass);
      }
      for (const r of [.031,.06,.092]) face.rim([0,0,.005],r,.002,zinc);
      for (let i=0;i<8;i++) {
        face.tooth(tau*i/8,.05,.002,.1,.002,.002,brass);
        const p=[.074*Math.cos(i*8),.054*Math.sin(i*9),.009];
        const size=i%3?.005:.009;
        face.disc(p,size+.002,.004,copper);
        face.disc([p[0],p[1],.012],size,.003,i%3?amber:lit);
      }
      arm.disc([0,0,.019],.014,.018,brass);
      arm.disc([0,0,.031],.007,.008,lit);
      arm.box([.045,0,.018],[.098,.009,.008],iron);
      arm.box([.053,0,.023],[.077,.004,.003],signal);
      arm.arc(0,0,.019,.099,.013,0,.33,signal);
      build(face);
      const sweep=build(arm);
      return t=>{sweep.rotation.z=-t*2.85;};
    }

    function read() {
      const book=new Metal(),leaf=new Metal();
      for (const s of sides) {
        book.box([s*.042,0,0],[.086,.119,.02],brass);
        book.box([s*.042,0,.017],[.08,.11,.017],ivory,[0,s*.16,0]);
        for (let i=0;i<6;i++) book.box([s*.041,.037-i*.014,.028],[.045+.014*(i%2),.005,.003],iron,[0,s*.16,0]);
      }
      book.box([0,0,.028],[.011,.118,.02],copper);
      leaf.box([.039,0,0],[.078,.108,.006],lit);
      for (let i=0;i<4;i++) leaf.box([.038,.037-i*.015,.004],[.047,.004,.002],brass);
      build(book);
      const page=build(leaf,0,0,.034);
      return (t,e)=>{page.rotation.y=-.13-2.85*ease((t*1.27+e.shown*.21)%1);};
    }

    function search() {
      const map=new Metal(),lens=new Metal();
      for (let i=-3;i<=3;i++) {
        map.box([0,i*.023,0],[.131,.004,.003],zinc);
        map.box([i*.022,0,.002],[.003,.136,.003],brass);
        map.box([i*.018,Math.cos(5*i)*.059,.004],[.012,.012,.007],i%2?amber:signal);
      }
      lens.rim([0,0,0],.042,.009,brass);
      lens.rim([0,0,.008],.037,.003,signal);
      lens.arc(0,0,.009,.034,.006,1.72,1.16,lit);
      lens.tooth(-.87,.074,0,.058,.014,.022,copper);
      build(map);
      const glass=build(lens);
      return t=>{glass.position.set(.042*Math.cos(t*2.2)-.01,.032*Math.sin(t*3.17)+.012,.041);};
    }

    function exec() {
      const housing=new Metal(),bar=new Metal();
      for (const s of sides) housing.box([0,s*.061,0],[.145,.01,.016],brass);
      for (let i=0;i<6;i++) bar.box([0,i*.016,0],[.013,.011,.012],i<5?signal:amber);
      const bars=[];
      build(housing);
      for (let i=-3;i<=3;i++) bars.push(build(bar,i*.021,-.046,.008));
      return (t,e)=>{
        for (let i=0;i<bars.length;i++) bars[i].scale.y=.24+.54*Math.abs(Math.cos(i*1.03+t*3.41))+.39*e.pulse;
      };
    }

    function forge() {
      const press=new Metal(),ram=new Metal();
      press.box([0,-.063,0],[.117,.026,.064],iron);
      press.box([0,-.042,0],[.132,.019,.079],brass);
      press.box([0,-.022,0],[.081,.021,.046],amber);
      for (const s of sides) {
        press.box([s*.061,.011,0],[.009,.111,.014],zinc);
        press.box([s*.061,-.026,0],[.017,.02,.03],copper);
      }
      press.box([0,.061,0],[.135,.017,.031],copper);
      ram.round([0,.025,0],.019,.053,zinc);
      ram.box([0,0,0],[.097,.033,.063],iron);
      for (let i=-2;i<=2;i++) ram.box([i*.017,0,.032],[.009,.028,.006],amber,[0,0,-.42]);
      ram.box([0,-.019,0],[.09,.009,.044],copper);
      build(press);
      const piston=build(ram);
      return (t,e)=>{piston.position.y=.012+.033*(1-e.pulse)*(.85+.15*Math.sin(t*5.3));};
    }

    function summon() {
      const set=new Metal(),stone=new Metal();
      for (const s of sides) {
        set.round([0,s*.063,0],.063,.009,brass);
        set.round([0,s*.055,0],.049,.009,signal);
      }
      stone.put(new T.OctahedronGeometry(.037),[0,0,0],lit);
      for (let i=0;i<5;i++) stone.put(new T.OctahedronGeometry(.013),
        [.069*Math.cos(i*tau/5),0,.069*Math.sin(i*tau/5)],signal);
      build(set);
      const gems=build(stone);
      return (t,e)=>{
        gems.rotation.set(.39,2.02*t,.24*Math.sin(t*2.7));
        gems.scale.y=1.25+.31*e.pulse;
      };
    }

    function rummage() {
      const casework=new Metal(),lid=new Metal();
      casework.box([0,-.026,0],[.149,.066,.069],copper);
      for (const s of sides) casework.box([s*.053,-.026,0],[.016,.071,.074],brass);
      casework.box([0,-.014,.037],[.024,.03,.007],amber);
      for (let i=-2;i<=2;i++) casework.box([i*.026,0,0],[.016,.057+.023*Math.cos(i*4),.012],
        i===1?lit:signal,[0,0,-i*.24]);
      lid.box([0,0,.033],[.15,.027,.07],brass);
      lid.box([0,.013,.033],[.054,.018,.012],iron);
      build(casework);
      const hinge=build(lid,0,.016,-.034);
      return (t,e)=>{hinge.rotation.x=-1.09-.31*Math.sin(t*2.44)-.24*e.pulse;};
    }

    function wheel(r,drill) {
      const gear=new Metal();
      gear.rim([0,0,0],r*.78,r*.12,drill?copper:brass);
      gear.disc([0,0,0],r*.39,.026,iron);
      gear.disc([0,0,.017],r*.19,.01,signal);
      for (let i=0;i<12;i++) {
        gear.tooth(i*tau/12,r*.91,0,r*.19,r*.24,.02,i%2?zinc:brass);
        if (i%2===0) gear.tooth(i*tau/12,r*.54,0,r*.46,.009,.013,i%4===0?signal:zinc);
      }
      return gear;
    }

    function generic() {
      const big=build(wheel(.058),-.03,.016,.006);
      const small=build(wheel(.037),.045,-.039,.006);
      return t=>{big.rotation.z=t*1.78;small.rotation.z=-t*2.79;};
    }

    function prefill() {
      const plate=new Metal();
      plate.box([0,0,0],[.021,.119,.038],iron);
      plate.box([0,0,.02],[.012,.11,.005],brass);
      for (let i=0;i<4;i++) plate.box([0,.039-i*.026,.023],[.015,.007,.008],signal);
      const plates=Array.from({length:4},(_,i)=>build(plate,.001+i*.024,0,0));
      const drill=build(wheel(.052,true),-.046,0,.041);
      return (t,e)=>{
        drill.rotation.z=-t*(e.hot?10:6.2);
        drill.position.x=-.053+.089*e.load;
        for (const [i,p] of plates.entries()) {
          const wall=e.walls?.[Math.floor((i+.5)*e.walls.length/4)];
          const open=wall?wall.broken:(e.load>=(1+i)/4);
          p.scale.y=open?.08:.95-i*.09;
          p.position.y=open?-.054:0;
        }
      };
    }

    function think() {
      const core=new Metal();
      core.put(new T.IcosahedronGeometry(.031),[0,0,0],lit);
      const star=build(core);
      const axes=[];
      for (let i=0;i<3;i++) {
        const axis=new Metal(),r=.046+i*.021;
        axis.rim([0,0,0],r,.005,i===1?signal:brass);
        axis.disc([r,0,0],.013,.02,i===1?lit:signal);
        axis.disc([-r,0,0],.009,.014,zinc);
        axes.push(build(axis));
      }
      return (t,e)=>{
        star.scale.setScalar(.86+.09*Math.sin(4*t)+.05*e.insight);
        star.rotation.y=t*1.73;
        for (let i=0;i<axes.length;i++) axes[i].rotation.set(t*.98+i*.83,t*.57+i*1.51,(i+1)*t);
      };
    }

    function write() {
      const chute=new Metal(),pile=new Metal(),blank=new Metal();
      for (const s of sides) {
        chute.box([s*.055,0,0],[.009,.124,.02],copper);
        chute.box([s*.055,0,.014],[.004,.109,.005],signal);
      }
      chute.round([0,-.068,0],.065,.016,iron);
      for (let i=0;i<14;i++) pile.round([0,i*.006,0],.036,.005,i%3?brass:amber);
      blank.round([0,0,0],.035,.007,amber);
      blank.round([0,.005,0],.024,.004,brass);
      build(chute);
      const coins=build(pile,0,-.056,0);
      const falling=build(blank);
      return (t,e)=>{
        const u=(t*1.7)%1;
        const floor=-.052+e.stash*.006;
        coins.geometry.setDrawRange(0,coins.geometry.index.count*e.stash/14);
        falling.position.y=.082+(floor-.082)*u*u;
        falling.rotation.x=(1-u)*Math.PI+.19;
        falling.rotation.z=(1-u)*.57;
      };
    }
    const update=({scan,read,search,exec,forge,summon,rummage,generic,prefill,think,write})[kind]();
    return {parent,update};
  }

  const tools=new Map();
  let current=null;
  return {
    lift,
    move(t,shift) {
      const e=shift.events;
      lift.visible=e.drop>0;
      if (!lift.visible) return;
      const down=ease(e.drop);
      lift.position.set(hoist.x+.008*Math.sin(t*2.16),hoist.y+(1-down)*1.443-.016*e.pulse,hoist.z);
      lift.rotation.set(-.09,.092+.046*Math.sin(t*1.61),.029*Math.sin(t*2.16));
      ring.rotation.z=shift.drive*1.26;
      scale.visible=e.stage>0;
      scale.geometry.setDrawRange(0,e.stage*ticks);
      if (!tools.has(e.station)) {
        const group=new T.Group();
        group.position.z=.085;
        lift.add(group);
        tools.set(e.station,insert(group,e.station));
      }
      const next=tools.get(e.station);
      if (current!==next) {
        if (current) current.parent.visible=false;
        current=next;
        next.parent.visible=true;
      }
      next.parent.rotation.y=e.mode==='summon'?Math.PI/2:e.mode==='reveal'?.73*(1-e.pulse):0;
      next.parent.scale.setScalar(.95+.044*e.pulse+.115*e.stamped);
      next.update(t,e);
    },
  };
}
