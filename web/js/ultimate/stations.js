// Repurposed equipment and furniture. Coordinates are local to each wall.
import * as T from '../../vendor/three/three.module.min.js';
import { arcadeDuct, exhaustMounts } from './ventilation.js';
import { iron, brass, charcoal, wire, light, aqua, red, paint, linen, bronze, leather, steel,
  concrete, fractured, rust, chart, radio, gate, mains, plank, faceOut, faceUp, sample } from './architecture.js';

// The hide wraps around the sides and lies flat across the padded top.
// Separate the two UV charts under the brass piping.
function cushion(b,x,y,z) {
  function turn(profile,top) {
    const g=new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),40);
    const {position,uv}=g.attributes;
    for (let i=0;i<uv.count;i++) {
      if (top) uv.setXY(i,.5+position.getX(i)*2.08,.5+position.getZ(i)*2.08);
      else uv.setXY(i,uv.getX(i)*4,.53+position.getY(i)*2.45);
    }
    b.put(g,[x,y,z],leather);
  }
  turn([[.215,-.023],[.234,-.018],[.237,-.004],[.235,.021],[.221,.04]],false);
  turn([[.221,.04],[.184,.05],[.1,.054],[0,.055]],true);
}

// The seat height is in world space. Raising the base shortens the
// column instead of pushing the seat up against the counter.
function stool(b,x,z,h,floor=0) {
  b.round([x,floor+.005,z],.228,.01,charcoal);
  b.round([x,floor+.028,z],.229,.041,steel,[],.182);
  b.round([x,floor+.05,z],.182,.007,bronze);
  b.rod([x,floor+.052,z],[x,h-.025,z],.059,steel,18);
  b.rod([x,floor+.054,z],[x,floor+.214,z],.081,bronze,16);
  b.rod([x,floor+.21,z],[x,floor+.232,z],.087,steel,16);
  const rest=floor+.18;
  for (let i=0;i<4;i++) {
    const a=Math.PI*(.25+i*.5);
    const at=(r,y)=>[x+r*Math.cos(a),y,z+r*Math.sin(a)];
    b.rod(at(.072,rest-.022),at(.169,rest),.012,steel,8);
    b.rod(at(.134,floor+.053),at(.134,floor+.062),.012,brass,6);
  }
  b.ring([x,rest,z],.17,.014,bronze,faceUp);
  b.round([x,h-.081,z],.076,.059,iron,[],.14);
  b.round([x,h-.039,z],.23,.062,bronze);
  cushion(b,x,h,z);
  b.ring([x,h+.04,z],.221,.006,bronze,faceUp,40);
  b.ring([x,h-.019,z],.235,.004,steel,faceUp);
  for (let i=0;i<16;i++) {
    const a=i*Math.PI/8;
    const pos=[x+.231*Math.sin(a),h-.047,z+.231*Math.cos(a)];
    b.put(new T.CylinderGeometry(.006,.007,.006,6),pos,brass,[Math.PI/2,a,0,'YXZ']);
  }
}

// Place the seats in the same coordinate system as the raised floor,
// the foot rail (Z=1.21) and the two cable covers (X=±1.91).
export const barStep={start:1.03,end:1.79,top:.057};
export function stools(b) {
  stool(b,2.439,1.5,.597,barStep.top);
  stool(b,-2.754,2.1,.568);
  stool(b,1.03,5.144,.565);
  stool(b,2.366,4.731,.485);
  stool(b,-2.366,4.7,.485);
}

function booth(b,x) {
  // A salvaged club settee and a low drinks table.
  b.block([x,.21,.576],[1.759,.42,.738],plank);
  b.block([x,.699,.314],[1.75,.74,.172],leather,[-.16,0,0]);
  for (const s of [-1,1]) {
    b.box([x+.42*s,.451,.669],[.816,.134,.564],leather);
    b.block([x+.857*s,.427,.627],[.135,.53,.72],leather);
    b.block([x+.856*s,.699,.624],[.14,.017,.731],plank);
  }
  b.rod([x-.82,1.081,.25],[x+.82,1.081,.25],.032,bronze);
  b.round([x,.03,1.34],.26,.055,steel);
  b.rod([x,.05,1.34],[x,.604,1.34],.058,iron);
  b.round([x,.621,1.34],.482,.056,plank);
  b.ring([x,.638,1.34],.48,.018,bronze,faceOut);
  b.bottle(x-.104,.65,1.2,.268,true);
  b.bottle(x+.055,.65,1.244,.22);
  b.round([x+.163,.706,1.4],.047,.114,bronze);
  b.block([x-.105,.655,1.446],[.217,.01,.132],linen,[0,.34,0]);
}

export function arcade(b) {
  // Feet of the freestanding machine. Its working controls are a separate
  // mesh so the lever can pivot and the rest of the alcove stays batched.
  b.block([0,.166,.726],[1.18,.332,.77],rust);
  b.block([0,.349,.725],[1.245,.1,.828],steel);
  b.block([0,.386,.72],[1.26,.018,.835],bronze);
  b.block([0,.282,1.119],[.96,.026,.025],red);
  b.block([0,1.139,.182],[1.6,2.23,.211],rust);
  b.panel(1.22,1.32,.196,.738,1.3,mains);
  b.panel(-1.23,1.329,.194,.787,1.221,fractured);
  b.sign(0,2.286,.411,1.665,1);
  for (const s of [-1,1]) {
    b.rod([s*.854,.056,.528],[s*.854,2.47,.528],.082,steel);
    b.tube(s*.798,.08,2.183,.623,red,.021);
    for (let j=0;j<4;++j) b.rod([s*.854,.18+j*.698,.528],[s*.854,.27+j*.698,.528],.091,bronze);
    arcadeDuct(b,s,steel,bronze,charcoal);
    b.rod([s*1.528,.1,.44],[s*1.528,2.44,.44],.058,rust);
    b.tube(s*1.523,.717,1.803,.525,light,.016);
  }
  b.crate(-1.32,0,.798,.761);
  b.crate(1.36,0,.77,.658);
  b.bottle(-1.236,.546,.61,.27);
  b.bottle(-1.429,.546,.617,.252,true);
  b.cable([[-1.23,2.52,.758],[-.414,2.325,.318],[.714,2.62,.496],[1.38,2.571,.368]],.026);
  b.cable([[1.213,1.573,.396],[1.118,.894,.485],[.848,.411,.533],[.185,.195,.479]],.018);
  b.cable([[.311,.093,.5],[1.134,.026,1.542],[1.55,.027,1.579],[1.751,.084,1.023]],.032);
  for (let i=0;i<20;i++) {
    const x=(i-9.5)*.135;
    b.put(new T.SphereGeometry(.028,8,6),[x,2.61+.084*x*x,.723],i%3===1?red:light);
  }
  b.cable([[-1.458,2.791,.72],[0,2.61,.72],[1.458,2.791,.72]],.012);
  booth(b,2.991);
}

export function dispatch(b) {
  b.panel(0,1.486,.198,1.942,1.241,chart);
  b.sign(0,2.358,.216,1.68,0);
  b.block([0,2.167,.383],[2.15,.057,.381],steel);
  b.rod([-.934,2.124,.527],[.934,2.124,.527],.019,light);
  for (const s of [-1,1]) {
    b.block([s*1.098,1.445,.184],[.148,2.351,.233],rust);
    b.tube(s*1.112,.797,2.132,.328,aqua);
  }
  const pins = [[-.77,1.53],[-.431,1.82],[-.253,1.351],[.394,1.512],[.547,1.18],[.828,1.729]];
  const thread = [0xbb3224,.54,.12];
  for (let i=0;i<pins.length;i++) {
    const [x,y] = pins[i];
    b.bolt([x,y,.273],.023,thread);
    if (i) b.rod([...pins[i-1],.274],[x,y,.274],.004,thread,6);
  }
  for (let i=0;i<5;i++) {
    const x=-.835+.24*i,y=1.027+.045*sample(i);
    b.block([x,y,.259],[.197,.275,.017],linen,[.053,0,sample(i+9)*.31-.13]);
    b.bolt([x,y+.103,.279],.017,i===0?red:brass);
    for (let j=0;j<6;j++) b.block([x-.015,y+.045-.019*j,.276],[.063+.046*sample(j+i),.003,.002],iron);
  }
  b.block([0,.74,.483],[2.513,.086,.756],plank);
  b.block([0,.761,.854],[2.517,.028,.031],bronze);
  for (const s of [-1,1]) {
    b.block([s*.986,.337,.437],[.477,.665,.642],steel);
    for (let n=0;n<3;n++) {
      b.block([s*.986,.13+n*.21,.786],[.436,.179,.072],rust);
      b.block([s*.986,.155+n*.21,.845],[.17,.032,.052],brass);
    }
  }
  for (let j=0;j<9;j++) b.block([-.34+.062*sample(j),.788+j*.009,.622],[.35,.009,.215],linen,[0,.49*sample(j)-.24,0]);
  b.block([.563,.818,.53],[.464,.072,.33],steel);
  b.face([.563,.856,.53],.422,.287,radio,faceUp);
  b.round([.82,.859,.721],.054,.154,bronze);
}

export function archive(b) {
  b.crate(1.594,0,.585,.645);
  b.crate(1.569,.461,.591,.46);
  b.panel(1.481,1.648,.085,.463,1.185,mains);
  b.crate(-1.611,0,.646,.667);
  b.crate(-1.61,.478,.635,.56);
  b.cable([[1.658,1.943,.184],[1.306,1.032,.223],[1.642,.93,.339],[1.893,1.756,.349]],.018,wire);
  b.rod([-1.677,.082,.183],[-1.677,2.616,.183],.047,rust);
  booth(b,-2.96);
}

export function doorway(b) {
  b.panel(1.27,1.187,.146,1.689,2.273,gate);
  b.sign(1.269,2.574,.203,1.47,3);
  b.block([1.27,.048,.433],[2.24,.095,.855],steel);
  for (let i=0;i<20;i++)
    b.block([.267+i*.105,.1,.83],[.052,.006,.083],paint,[0,-.43,0]);
  for (const s of [-1,1]) {
    b.block([1.27+s*.951,1.311,.16],[.154,2.552,.296],rust);
    b.tube(1.27+s*.908,.284,2.254,.322,s>0?light:red,.018);
    b.rod([1.27+s*.147,.956,.245],[1.27+s*.147,1.32,.245],.031,bronze);
  }
  b.rod([.145,2.811,.14],[2.4,2.811,.14],.074,steel);
}

export function radioDesk(b) {
  b.panel(-.871,1.463,.192,1.09,1.024,radio);
  b.panel(-1.815,1.537,.154,.603,1.394,mains);
  b.sign(-.889,2.24,.191,1.148,2);
  b.block([-.9,2.027,.265],[1.336,.086,.089],steel);
  b.rod([-1.557,2.026,.338],[-.253,2.026,.338],.019,[aqua[0],-.1,0,aqua[3]]);
  for (const x of [-1.557,-1.299,-.436,-.253]) b.block([x,2.026,.33],[.027,.069,.083],bronze);
  b.block([-1.107,.769,.489],[1.943,.087,.763],plank);
  b.block([-1.599,.358,.578],[.54,.699,.611],rust);
  b.block([-.392,.358,.578],[.408,.699,.61],steel);
  b.block([-.844,.846,.565],[.878,.082,.428],iron);
  b.face([-.846,.89,.555],.812,.386,radio,faceUp);
  for (let j=0;j<10;j++) {
    b.round([-1.205+j*.078,.91,.721],.024,.034,j===3?red:brass);
    b.block([-1.205+j*.078,.909,.661],[.039,.014,.023],j<6?aqua:light);
  }
  for (let i=0;i<3;i++) {
    const x=-.464-.064*i;
    const port=-1.757+.099*i;
    b.cable([[x,1.425,.268],[x+.15,1.323,.41],[-.255-.031*i,.866,.79],
      [-.308-.032*i,.783,.922],[-.626-.034*i,.426,.929],[-1.023,.243+.045*i,.801],
      [port,.362,.974],[port,.468,.935]],.012,i===1?paint:wire);
    b.bolt([x,1.431,.273],.026,steel);
    b.rod([port,.468,.895],[port,.468,.94],.034,bronze);
  }
  b.block([-1.662,.467,.891],[.379,.145,.036],iron);
  for (const x of [-1.8,-1.522]) b.bolt([x,.517,.915],.015,brass);
}

export function workshop(b) {
  b.block([0,1.75,-.105],[8.415,3.5,.212],concrete);
  for (const x of [-3.81,-2.424,.068,2.624,3.814]) {
    b.block([x,1.752,.091],[.294,3.48,.22],fractured);
    b.rod([x-.06,.031,.233],[x-.06,3.28,.233],.031,bronze);
    b.rod([x+.083,.031,.258],[x+.083,3.29,.258],.055,steel);
  }
  b.rod([-4.2,2.956,.479],[4.2,2.963,.479],.1,rust);
  exhaustMounts(b,steel,bronze);
  b.cable([[-3.869,3.227,.367],[-1.799,2.536,.524],[.125,3.1,.425],[1.741,2.916,.34],[3.64,2.671,.646]],.036);
  b.cable([[-3.68,3.243,.613],[-2.474,2.352,.662],[-1.884,2.467,.668],[-1.469,3.194,.594]],.018,wire);
  b.crate(-2.746,0,.614,.733);
  b.crate(-3.43,0,.553,.607);
  b.crate(-2.965,.546,.608,.699);
  b.crate(3.17,0,.536,.646);
  b.panel(3.168,1.301,.111,.655,1.396,mains);
  b.panel(-3.15,1.854,.084,.82,1.369,fractured);
  b.rod([-3.453,.847,.583],[-3.116,2.437,.549],.029,aqua);
}
