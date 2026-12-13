// Moving hardware has its own depth-tested pass. Sample the room's cached
// depth for occlusion, then let the ordinary depth test sort the mechanisms
// and the host. None of these moving parts enters the baked lightmap.
import * as T from '../../vendor/three/three.module.min.js';
import { Parts } from './furniture.js';
import { exposure } from './shaders.js';
import { workbench } from './workbench.js';
import { skyline } from './skyline.js';
import { sparks } from './sparks.js';

const tau=Math.PI*2;
const iron=[0x354046,.48,.64], brass=[0xd08a45,.28,.87], zinc=[0x979c90,.43,.6];
const copper=[0xb04f22,.39,.75], rubber=[0x0a121b,.51,.19], ivory=[0xb5ab8a,.68,.12];
const signal=[0xcafff9,0,0,1], amber=[0xffbf68,0,0,2], red=[0xff4225,0,0,2];
const lit=[0xede3ae,0,0,3];
const upright=[Math.PI/2,0,0];

const vertex=/* glsl */ `
attribute vec3 albedo;
attribute vec3 finish;
varying vec3 p;
varying vec3 n;
varying vec3 base;
varying vec3 coat;
varying vec3 local;
void main() {
  local=position;
  p=(modelMatrix*vec4(position,1.)).xyz;
  n=normalize(mat3(modelMatrix)*normal);
  base=albedo;
  coat=finish;
  gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
}
`;

const fragment=exposure+/* glsl */ `
uniform highp sampler2D distanceBuffer;
uniform sampler2D salvaged;
uniform sampler2D wall;
uniform vec2 depthStep;
uniform vec4 lamps;
uniform vec4 sweep;
uniform vec4 motor;
uniform vec4 work;
uniform float time;
varying vec3 p;
varying vec3 n;
varying vec3 base;
varying vec3 coat;
varying vec3 local;
void main() {
  if (gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000007) discard;
  vec3 normal=normalize(n);
  vec3 view=normalize(cameraPosition-p);
  vec3 r=reflect(-view,normal);
  float rim=pow(1.-max(0.,dot(normal,view)),3.);
  vec3 tint=mix(vec3(.03,.75,.98),lamps.rgb,clamp(lamps.a+.22,0.,1.));
  vec3 c;
  if (coat.z>0.) {
    c=coat.z<1.5 ? tint*(1.34+.47*lamps.a) : base*(coat.z<2.5?1.36:2.3);
    if (work.x==1. && abs(p.z+1.86)<.08) {
      float turn=fract(atan(local.y,local.x)*.159155+.25);
      c*=mix(.07,1.14,step(turn,work.y+.036));
    }
  } else {
    vec2 map=(local.xy+local.zz*vec2(.53,.21))*1.83;
    vec3 metal=texture2D(salvaged,abs(mod(map+1.,2.)-1.)*.45+.025).rgb;
    vec3 body=base*(.46+metal*1.61);
    float diffuse=max(0.,dot(normal,vec3(.39,.82,.405)));
    float glare=pow(max(0.,dot(r,vec3(-.53,.79,.305))),9.+33.*(1.-coat.x));
    vec3 k=normalize(vec3(sweep.xy,.3));
    float key=pow(max(0.,dot(r,k)),13.);
    vec3 reflection=textureLod(wall,vec2(.5)+.47*r.xy,1.7+coat.x*5.).rgb;
    c=body*vec3(.205,.24,.246)+vec3(.012,.014,.019);
    c+=reflection*reflection*(.17+.45*rim)*coat.y;
    c+=(body*diffuse+glare*coat.y)*vec3(1.,.62,.39);
    c+=tint*(body*(.074+max(0.,-normal.z)*.45)+(.1*rim+.49*key)*coat.y);
    c+=vec3(.38,.26,.15)*smoothstep(.933,1.,abs(r.y))*coat.y;
    c+=vec3(.04,.12,.168)*smoothstep(.75,.997,abs(r.x))*coat.y;
  }
  if (p.z< -2.1 || abs(p.x)>4.2) {
    float farFog=smoothstep(2.1,6.2,-p.z);
    c=mix(c*vec3(.56,.85,.94),.18*tint+vec3(.017,.036,.049),.19+(coat.z>0.?.09:.34)*farFog);
    c+=vec3(.017,.04,.039)*step(.93,fract((p.y+time*.54)*2.9+floor((p.x+.23*p.y)*72.)*.317));
  }
  gl_FragColor=vec4(expose(c),1.);
}
`;

class Metal extends Parts {
  box(p,size,mat,rot) { this.put(new T.BoxGeometry(...size),p,mat,rot); }
  disc(p,r,h,mat) { this.put(new T.CylinderGeometry(r,r,h,24),p,mat,upright); }
  rim(p,r,thick,mat) { this.put(new T.TorusGeometry(r,thick,5,38),p,mat); }
  // All the cuts on a ring are in its own XY plane.
  arc(x,y,z,r,w,a,len,mat) {
    this.put(new T.RingGeometry(r-w,r,Math.max(2,Math.ceil(44*len/tau)),1,a,len),[x,y,z],mat);
  }
  tooth(a,r,z,length,width,depth,mat) {
    this.box([r*Math.cos(a),r*Math.sin(a),z],[length,width,depth],mat,[0,0,a]);
  }
}

function iris() {
  const b=new Metal();
  for (let i=0;i<12;i++) {
    const a=tau*i/12;
    b.arc(0,0,0,.822,.055,a,.474,i%2?iron:copper);
    b.arc(0,0,.004,.789,.012,a+.02,.41,brass);
    b.arc(0,0,.006,.807,.009,a+.034,i%4===0?.363:.138,signal);
    for (let j=0;j<6;j++) b.tooth(a+.051+j*.074,.818,.009,.045,.016,.015,j%3===0?brass:iron);
    if (i%3===0) {
      b.tooth(a,.786,.011,.103,.059,.03,iron);
      b.tooth(a,.762,.032,.039,.066,.017,brass);
      b.tooth(a,.754,.047,.013,.041,.014,signal);
    }
  }
  return b;
}

function damper() {
  const b=new Metal();
  for (let i=0;i<9;i++) {
    const a=tau*i/9;
    b.arc(0,0,-.02,.849,.139,a,.682,i%2?rubber:iron);
    b.arc(0,0,-.016,.724,.014,a,.682,brass);
    b.tooth(a+.079,.772,.003,.084,.024,.022,zinc);
    for (let j=0;j<5;j++) b.tooth(a+.197+j*.046,.741,.001,.033,.014,.014,j%3===1?signal:rubber);
  }
  return b;
}

// A hanging electric train passes behind the rain and the ironwork. Keep
// the bogies under the rail even as the track slopes toward the old city.
function rail() {
  const b=new Metal();
  for (const y of [.231,.279]) b.box([0,y,0],[9,.023,.073],iron);
  for (let i=-19;i<=19;i++) {
    b.box([i*.22,.249,0],[.018,.061,.078],rubber,[0,0,-.61]);
    if (i%4===0) {
      b.box([i*.22-.241,1.491,-.12],[.018,2.59,.023],iron,[0,0,.193]);
      b.box([i*.22,.27,-.066],[.064,.052,.194],iron);
      b.box([i*.22,.252,.047],[.069,.018,.013],amber);
    }
  }
  return b;
}

function express() {
  const b=new Metal();
  for (let j=-1;j<=1;j++) {
    const x=j*.78;
    b.box([x,0,0],[.751,.198,.145],iron);
    b.box([x,.038,.08],[.74,.094,.035],rubber);
    b.box([x,-.041,.081],[.748,.019,.014],copper);
    b.box([x,-.079,.079],[.719,.009,.014],brass);
    for (let i=-3;i<=3;i++) {
      b.box([x+i*.102,.036,.099],[.079,.062,.009],(i+j)%3?amber:iron);
      b.box([x+i*.102,.051,.107],[.075,.006,.009],zinc);
      b.box([x+i*.102,-.108,.024],[.087,.021,.075],rubber);
    }
    for (const s of [-1,1]) {
      b.box([x+s*.242,.155,0],[.041,.135,.064],rubber,[0,0,s*.36]);
      b.box([x+s*.225,.213,0],[.189,.04,.089],iron);
      b.box([x+s*.25,.212,.051],[.067,.012,.015],signal);
    }
  }
  b.box([1.189,.013,.007],[.091,.148,.138],zinc,[0,0,.24]);
  b.box([1.222,-.024,.079],[.04,.026,.024],lit);
  b.box([-1.15,.047,.105],[.03,.027,.019],red);
  return b;
}

function fan() {
  const b=new Metal();
  for (let i=0;i<7;i++) {
    const a=i*tau/7;
    const blade=new T.RingGeometry(.043,.201,6,4,a,.554);
    const p=blade.attributes.position;
    for (let j=0;j<p.count;j++) {
      const x=p.getX(j),y=p.getY(j);
      const r=Math.hypot(x,y);
      const v=(j%7)/6;
      const angle=a+v*.554+.28*(r-.05)/.15;
      p.setXYZ(j,r*Math.cos(angle),r*Math.sin(angle),(.5-v)*.041+.009*Math.sin(v*Math.PI));
    }
    blade.computeVertexNormals();
    b.put(blade,[0,0,0],i%3?zinc:brass);
    b.tooth(a+.301,.064,.006,.068,.022,.016,iron);
    b.arc(0,0,.021,.197,.013,a+.287,.094,i===1?signal:copper);
  }
  b.disc([0,0,0],.059,.061,iron);
  b.disc([0,0,.034],.032,.013,brass);
  b.disc([0,0,.043],.015,.01,signal);
  return b;
}

function scout() {
  const b=new Metal();
  // Engraved lens barrel, motor housings, outriggers, camera and antennae.
  b.put(new T.SphereGeometry(.081,21,14),[0,0,0],ivory);
  b.rim([0,0,.018],.079,.006,iron);
  b.disc([0,.001,.065],.064,.052,rubber);
  b.disc([0,.001,.084],.058,.035,copper);
  b.rim([0,.001,.103],.05,.005,brass);
  b.disc([0,.001,.104],.045,.013,iron);
  b.rim([0,.001,.112],.032,.004,signal);
  b.disc([0,.001,.111],.024,.01,rubber);
  b.disc([-.007,.009,.117],.009,.004,lit);
  b.box([0,-.083,.012],[.078,.036,.068],rubber);
  b.box([0,-.087,.05],[.043,.009,.009],amber);
  for (const side of [-1,1]) {
    b.box([side*.095,.007,0],[.07,.035,.039],iron);
    const px=side*.137;
    b.box([px,.014,0],[.059,.093,.061],copper,[0,0,side*-.21]);
    b.box([px,.011,0],[.064,.048,.064],iron,[0,0,side*-.21]);
    b.box([px,-.034,0],[.053,.011,.05],signal);
    b.box([px,.02,.035],[.051,.008,.009],brass);
    b.box([side*.049,.087,.0],[.007,.081,.008],iron,[0,0,-side*.48]);
    b.disc([side*.069,.121,0],.009,.012,side>0?red:signal);
    b.box([side*.051,-.092,.006],[.012,.054,.016],brass,[0,0,side*.34]);
    b.box([side*.069,-.115,.005],[.028,.012,.037],iron,[0,0,side*.17]);
  }
  return b;
}

export function machinery(root,uniforms) {
  const material=new T.ShaderMaterial({uniforms,vertexShader:vertex,fragmentShader:fragment});
  const pieces=[];
  const add=(part,x,y,z,parent=root)=>{
    const mesh=part.build(material);
    pieces.push(mesh);
    mesh.position.set(x,y,z);
    parent.add(mesh);
    return mesh;
  };
  const collar=add(iris(),0,1.38,-1.86);
  const kit={Metal,root,add,iron,brass,zinc,copper,rubber,ivory,signal,amber,red,lit};
  const shop=workbench(kit);
  const traffic=skyline(kit);
  const lights=sparks(root,uniforms,shop,traffic);
  const blades=add(damper(),0,1.38,-1.907);
  const track=new T.Group();
  track.position.set(0,1.391,-4.862);
  track.rotation.z=.119;
  root.add(track);
  add(rail(),0,0,0,track);
  const train=add(express(),0,0,0,track);
  const drone=add(scout(),-1,1.36,-1.28);
  const fans=[];
  for (const s of [-1,1]) {
    const mount=new T.Group();
    mount.rotation.y=-Math.PI/2;
    mount.position.set(4.012,2.23,2.2+s*1.236);
    root.add(mount);
    fans.push(add(fan(),0,0,0,mount));
  }
  const duct=new Metal();
  duct.disc([0,0,0],.143,.052,iron);
  duct.disc([0,0,.029],.127,.018,rubber);
  duct.rim([0,0,.043],.138,.01,brass);
  for (const r of [.05,.098,.126]) duct.rim([0,0,.085],r,.0024,iron);
  for (let i=0;i<6;i++) duct.tooth(Math.PI*i/3,.07,.083,.13,.004,.006,iron);
  for (let i=0;i<8;i++) duct.tooth(i*tau/8,.131,.052,.026,.012,.009,copper);
  const outlet=add(duct,1.165,1.13,-1.716);
  const rotor=add(fan(),0,0,.046,outlet);
  rotor.scale.setScalar(.57);
  const rear=add(duct,-.011,1.51,6.17);
  rear.rotation.y=Math.PI;
  rear.scale.setScalar(1.52);
  const blower=add(fan(),0,0,.042,rear);
  blower.scale.setScalar(.57);
  return {
    drone,train,
    move(t,shift) {
      const turn=shift.drive;
      shop.move(t,shift);
      traffic.move(t,shift);
      lights.move(t,shift);
      const yaw=turn*.44;
      collar.rotation.z=yaw;
      blades.rotation.z=-.76*yaw;
      blades.scale.setScalar(1.096-.119*shift.iris);
      train.position.x=((turn*1.62+1.34)%8.54)-4.27;
      train.position.y=.005*Math.sin(turn*35.);
      const hovering=.25*Math.sin(turn*.96);
      drone.position.set(-1.26+hovering+.12*Math.sin(turn*1.41),
        1.424+.145*Math.sin(turn*1.6)+.018*Math.sin(t*4.71),
        -1.20+.166*Math.sin(turn*1.39));
      drone.rotation.set(.085+.19*Math.sin(t*1.81),.37+.23*Math.sin(turn*1.85),.109*Math.cos(turn*1.19));
      rotor.rotation.z=-turn*3.56;
      blower.rotation.z=turn*2.29;
      for (const [i,blade] of fans.entries()) blade.rotation.z=turn*(i?2.85:-3.4);
    },
    dispose() {
      lights.dispose();
      for (const mesh of pieces) mesh.geometry.dispose();
      material.dispose();
    },
  };
}
