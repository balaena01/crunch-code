// Housing coordinates use +Z out of the wall. The steel riser on the
// OPTIONS wall projects 313 mm from the concrete. The rear mounting rail
// sits in front of both pipes. No blade shares a plane with the grille.
import * as T from '../../vendor/three/three.module.min.js';

const tau=Math.PI*2;
const face=[Math.PI/2,0,0];
const rearScale=1.52;
const railDepth=.333;
const shellBack=-.026;

// The bar's riser is shallower than the pipework on the OPTIONS wall.
// The brackets meet the same back plate without entering either rotor.
const barFan={x:1.15,y:1.13,depth:.284};
export function barMounts(b,steel,bronze) {
  const {x,y,depth}=barFan;
  const front=depth+shellBack;
  for (const dy of [-.078,.078]) {
    b.block([x,y+dy,front-.007],[.221,.029,.014],steel);
    b.block([x+.042,y+dy,.205],[.082,.026,.084],bronze);
    b.bolt([x-.081,y+dy,front],.009,bronze);
  }
}

export function exhaustMounts(b,steel,bronze) {
  for (const y of [1.38,1.64]) {
    b.block([.071,y,railDepth-.009],[.261,.044,.018],steel);
    for (const [x,front] of [[.008,.264],[.151,.313]]) {
      b.block([x,y,(front+railDepth-.018)/2],[.04,.036,railDepth-.018-front+.008],bronze);
      b.bolt([x,y,railDepth],.012,bronze);
    }
  }
}

// The two fans over the arcade are larger. Their fixed parts are included
// in the wall's light bake, their rotors share the moving hardware pass.
export const arcadeFans={offset:1.236,height:2.23,depth:.224};
export function arcadeDuct(b,s,steel,bronze,charcoal) {
  const {offset,height:y,depth:z}=arcadeFans;
  const x=s*offset;
  b.put(new T.CylinderGeometry(.186,.206,z-.089,28,1,true),[x,y,(z-.089)*.5],steel,face);
  b.round([x,y,z-.076],.226,.041,charcoal,face);
  b.put(new T.CylinderGeometry(.239,.239,.15,40,1,true),[x,y,z-.008],steel,face);
  b.ring([x,y,z+.058],.226,.018,steel);
  b.ring([x,y,z+.072],.226,.006,bronze);
  for (let i=-4;i<=4;i++) {
    const len=Math.sqrt(.216**2-(i*.047)**2);
    b.block([x,y+i*.047,z+.077],[2*len,.01,.022],bronze,[.24,0,0]);
  }
}

function impeller({Metal,iron,brass,zinc,copper,signal}) {
  const b=new Metal();
  // Cambered vanes, with a rolled lip and a worn strip near the tip.
  for (let i=0;i<7;i++) {
    const a=i*tau/7;
    // Share the edge samples between the inlay and the blade. Floating
    // overlays can cut through the camber on the outer half of the vane.
    function vane(start,end,low,high,mat,cols,rows) {
      const g=new T.RingGeometry(start,end,cols,rows);
      const p=g.attributes.position;
      for (let j=0;j<p.count;j++) {
        const r=start+(end-start)*Math.floor(j/(cols+1))/rows;
        const u=(r-.049)/.152, v=low+(high-low)*(j%(cols+1))/cols;
        const angle=a+.269*u*u+v*(.61-.12*u);
        const z=(.5-v)*(.049-.016*u)+.013*Math.sin(v*Math.PI);
        p.setXYZ(j,r*Math.cos(angle),r*Math.sin(angle),z);
      }
      g.computeVertexNormals();
      b.put(g,[0,0,0],mat===signal?mat:[...mat,-1]);
    }
    for (const [start,end,rows] of [[.049,.181,4],[.181,.19,1],[.19,.201,1]]) {
      vane(start,end,0,.054,iron,3,rows);
      const finish=start===.181 ? (i===1?signal:copper) : (i===1?brass:zinc);
      vane(start,end,.054,1,finish,6,rows);
    }
    b.tooth(a+.303,.06,.007,.041,.024,.02,iron);
  }
  b.disc([0,0,-.004],.06,.055,iron);
  b.disc([0,0,.026],.046,.011,brass);
  b.disc([0,0,.034],.032,.008,iron);
  b.put(new T.CylinderGeometry(.017,.017,.008,6),[0,0,.041],zinc,face);
  b.disc([0,0,.046],.007,.0035,signal);
  return b;
}

function housing({Metal,iron,brass,copper,rubber,zinc}) {
  const b=new Metal();
  b.disc([0,0,-.004],.14,.044,iron);
  b.disc([0,0,.019],.128,.009,[...rubber,-2]);
  // Turned casting with a hollow bore and two clamping bands.
  const profile=[[.143,-.018],[.143,.001],[.137,.006],[.137,.082],
    [.144,.087],[.144,.101],[.139,.106],[.127,.106],[.124,.1],[.124,.009]];
  b.put(new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),44),[0,0,0],iron,face);
  for (const z of [.003,.089]) b.rim([0,0,z],.14,.004,copper);
  b.rim([0,0,.105],.13,.004,brass);
  for (let i=0;i<8;i++) {
    const a=i*tau/8;
    b.tooth(a,.139,.048,.009,.014,.106,iron);
    b.tooth(a,.137,.105,.018,.018,.009,copper);
    b.put(new T.CylinderGeometry(.005,.005,.006,6),[.137*Math.cos(a),.137*Math.sin(a),.111],zinc,face);
  }
  for (const r of [.034,.068,.099,.124]) b.rim([0,0,.113],r,.0021,iron);
  for (let i=0;i<8;i++) b.tooth(i*tau/8,.079,.11,.098,.0035,.004,i%2?iron:brass);
  return b;
}

export function ventilation(kit) {
  const {root,add}=kit;
  const wheel=impeller(kit), duct=housing(kit);
  const side=[];
  const {offset,height,depth}=arcadeFans;
  for (const sign of [-1,1]) {
    const blade=add(wheel,4.2-depth,height,2.2+sign*offset,root);
    blade.name='arcade-rotor';
    blade.rotation.order='YXZ';
    blade.rotation.y=-Math.PI/2;
    side.push(blade);
  }
  const front=add(duct,barFan.x,barFan.y,-2+barFan.depth);
  front.name='bar-vent';
  const rear=add(duct,-.011,1.51,6.4-railDepth+shellBack*rearScale);
  rear.name='options-vent';
  rear.rotation.y=Math.PI;
  rear.scale.setScalar(rearScale);
  const small=[front,rear].map(body=>{
    const blade=add(wheel,0,0,.066,body);
    blade.scale.setScalar(.57);
    return blade;
  });
  return turn=>{
    small[0].rotation.z=-turn*3.56;
    small[1].rotation.z=turn*2.29;
    side[0].rotation.z=-turn*3.4;
    side[1].rotation.z=turn*2.85;
  };
}
