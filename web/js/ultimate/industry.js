// Moving hardware has its own depth-tested pass. Sample the room's cached
// depth for occlusion, then let the ordinary depth test sort the mechanisms
// and the host. None of these moving parts enters the baked lightmap.
import * as T from '../../vendor/three/three.module.min.js';
import { Parts } from './furniture.js';
import { exposure, surfaceLight } from './shaders.js';
import { machineFinish } from './machine-finish.js';
import { workbench } from './workbench.js';
import { skyline } from './skyline.js';
import { sparks } from './sparks.js';
import { ventilation } from './ventilation.js';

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

const fragment=exposure+surfaceLight+/* glsl */ `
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
${machineFinish}
void main() {
  if (gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000007) discard;
  vec3 normal=normalize(n);
  vec3 view=normalize(cameraPosition-p);
  vec3 tint=mix(vec3(.03,.75,.98),lamps.rgb,clamp(lamps.a+.22,0.,1.));
  vec3 c;
  if (coat.z>0.) {
    c=coat.z<1.5 ? tint*(1.34+.47*lamps.a) : base*(coat.z<2.5?1.36:2.3);
    if (work.x==1. && abs(p.z+1.86)<.08) {
      float turn=fract(atan(local.y,local.x)*.159155+.25);
      c*=mix(.07,1.14,step(turn,work.y+.036));
    }
  } else {
    vec3 body=base;
    float rough=coat.x, metal=coat.y;
    if (metal>.2) wornMetal(local,p,normal,body,rough,metal);
    vec3 r=reflect(-view,normal);
    float rim=pow(1.-clamp(dot(normal,view),0.,1.),3.);
    bool rear=p.z>5.;
    bool side=p.x>3.6;
    bool outside=p.z< -2.1;
    // The rear fan faces the red door strip and the cyan console tube.
    // Both move across the curved vanes as they rotate.
    vec3 source=rear ? vec3(.63,2.035,5.76) : side ? vec3(3.35,2.45,2.2)
      : outside ? vec3(1.12,3.09,-2.08) : vec3(.92*sign(p.x),1.81,-.45);
    vec3 power=rear ? vec3(.51,1.18,1.38) : outside ? vec3(.51,1.85,2.6) : vec3(2.1,.89,.41);
    c=body*(vec3(.11,.129,.143)+1.62*bounce(p+normal*.062));
    c+=brdf(source-p,power,view,normal,body,rough,metal,.08);
    if (rear) {
      c+=brdf(vec3(-.37,1.79,5.72)-p,vec3(1.4,.26,.062),view,normal,body,rough,metal,0.);
    }
    vec3 reflection=textureLod(wall,vec2(.5)+.47*r.xy,1.+rough*5.).rgb;
    float strip=smoothstep(.88,.998,abs(r.y));
    vec3 lamp=vec3(1.,.59,.24)*strip;
    lamp+=vec3(.06,.54,.68)*smoothstep(.815,.994,abs(r.x));
    float key=pow(max(0.,dot(r,normalize(vec3(sweep.xy,.3)))),13.);
    vec3 fill=tint*(.095+.29*max(0.,-normal.z));
    c+=body*(fill+vec3(.44,.323,.24)*max(0.,dot(normal,vec3(.39,.82,.405))));
    c+=metal*(.16+body)*(.96-.57*rough)*(lamp+reflection*reflection+(.11*rim+.55*key)*tint);
    c+=vec3(.17,.108,.064)*metal*rim;
    if (outside) {
      // Sky light above the rail and warm reflections from the dock below.
      float sky=.5+.5*normal.y;
      c+=body*mix(vec3(.61,.36,.19),vec3(.27,.81,1.13),sky);
      c+=vec3(.08,.22,.27)*rim*metal;
    }
    if (coat.z< -4.5) {
      // Recessed glass under the interchangeable instruments.
      float radius=length(local.xy);
      float edge=1.-smoothstep(.076,.119,radius);
      float glare=1.-smoothstep(.0,.053,abs(local.y+.44*local.x-.063));
      c*=.51+.41*edge;
      c+=edge*(.048*tint*(1.-smoothstep(.025,.16,radius))+vec3(.049,.056,.064)*glare);
    } else if (coat.z< -3.5) {
      // The scout's objective reflects the two hanging lamps behind its rim.
      vec2 lens=local.xy-vec2(0.,.001);
      float ring=smoothstep(.007,.027,length(lens));
      float catchLight=pow(max(0.,dot(r,normalize(vec3(.43,.65,.7)))),44.);
      c+=tint*ring*(.18+.61*rim)+vec3(1.,.78,.52)*catchLight;
    } else if (coat.z< -2.5) {
      float seam=abs(fract(local.x/.081+.5)-.5);
      float belt=abs(local.y);
      c*=.57+.53*smoothstep(.04,.28,seam);
      c*=1.-.33*smoothstep(.108,.14,-local.y);
      c+=vec3(.12,.044,.006)*exp(-belt*44.)*smoothstep(.006,.017,belt);
    } else if (coat.z<-.5) {
      float radius=length(local.xy);
      if (coat.z> -1.5) {
        // The hub and the lip of the casting shade the blade roots and tips.
        c*=.48+.52*smoothstep(.048,.09,radius)*(1.-smoothstep(.18,.222,radius));
      } else {
        // Perforated intake behind the fan, filtered at a distance.
        vec2 cell=local.xy*97.;
        float holes=1.-smoothstep(.18,.38,length(fract(cell)-.5));
        float detail=1.-smoothstep(.21,.76,fwidth(cell.x)+fwidth(cell.y));
        c*=.54-.5*holes*detail;
      }
    }
  }
  if (p.z< -2.1 || abs(p.x)>4.2) {
    float farFog=smoothstep(2.1,6.2,-p.z);
    c=mix(c*vec3(.56,.85,.94),.18*tint+vec3(.017,.036,.049),.19+(coat.z>0.?.09:.34)*farFog);
    // Continue the rain across the silhouettes in thin, tapered strokes.
    float lane=(p.x+.214*p.y)*54.;
    float seed=fract(floor(lane)*.317);
    float drop=fract((p.y+time*(.64+.21*seed))*3.26+seed);
    float streak=1.-smoothstep(.01,.142,abs(fract(lane)-.5));
    streak*=smoothstep(.65,.94,drop)*(1.-smoothstep(.94,1.,drop));
    c+=vec3(.021,.065,.081)*streak;
  }
  gl_FragColor=vec4(expose(c),1.);
}
`;

class Metal extends Parts {
  box(p,size,mat,rot) { this.put(new T.BoxGeometry(...size),p,mat,rot); }
  strut(from,to,width,mat) {
    const a=new T.Vector3(...from), b=new T.Vector3(...to);
    const along=b.clone().sub(a);
    const g=new T.BoxGeometry(width,along.length(),width);
    this.put(g,a.lerp(b,.5).toArray(),mat,
      new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),along.normalize()));
  }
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
  b.put(new T.TorusGeometry(.804,.006,5,80),[0,0,.015],copper);
  for (let i=0;i<12;i++) {
    const a=tau*i/12;
    b.arc(0,0,0,.822,.055,a,.474,i%2?iron:copper);
    b.arc(0,0,.004,.789,.012,a+.02,.41,brass);
    b.arc(0,0,.006,.807,.009,a+.034,i%4===0?.363:.138,signal);
    for (let j=0;j<6;j++) {
      const angle=a+.051+j*.074;
      b.tooth(angle,.818,.009,.045,.016,.015,j%3===0?brass:iron);
      if (j%2===1) b.tooth(angle,.829,.018,.008,.008,.004,zinc);
    }
    if (i%3===0) {
      b.tooth(a,.786,.011,.103,.059,.03,iron);
      b.tooth(a,.762,.032,.039,.066,.017,brass);
      b.tooth(a,.754,.047,.013,.041,.014,signal);
      for (const d of [-.022,.022]) {
        b.put(new T.CylinderGeometry(.008,.009,.006,6),
          [.804*Math.cos(a+d),.804*Math.sin(a+d),.029],zinc,upright);
      }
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
    b.box([x,.097,0],[.76,.016,.179],zinc);
    b.box([x,-.092,0],[.757,.021,.178],iron);
    b.box([x,.012,.101],[.745,.006,.008],brass);
    for (let i=-4;i<=4;i++) {
      b.box([x+i*.074,.116,.034],[.017,.023,.103],rubber);
    }
    if (j<1) {
      b.box([x+.39,0,0],[.042,.151,.125],rubber);
      for (const d of [.38,.39,.4]) b.box([x+d,0,.068],[.004,.143,.015],zinc);
    }
    for (let i=-3;i<=3;i++) {
      const glass=x+i*.102;
      b.box([glass,.04,.099],[.079,.052,.009],(i+j)%3?(i===2?lit:amber):iron);
      b.box([glass,.054,.107],[.075,.005,.009],zinc);
      b.box([glass-.014,.04,.107],[.005,.049,.009],iron);
      if (Math.abs(i)===2) {
        for (const s of [-1,1]) b.box([glass+s*.047,-.003,.094],[.005,.17,.012],brass);
        b.box([glass,-.045,.097],[.085,.084,.009],iron);
        b.box([glass,-.045,.102],[.006,.084,.004],rubber);
      }
      b.box([x+i*.102,-.108,.024],[.087,.021,.075],rubber);
    }
    for (const s of [-1,1]) {
      b.box([x+s*.242,.155,0],[.041,.135,.064],rubber,[0,0,s*.36]);
      b.box([x+s*.225,.213,0],[.189,.04,.089],iron);
      b.box([x+s*.25,.212,.051],[.067,.012,.015],signal);
      for (const offset of [-.061,.061]) {
        const axle=x+s*.225+offset;
        b.put(new T.CylinderGeometry(.026,.026,.031,12),[axle,.212,.051],rubber,upright);
        b.put(new T.CylinderGeometry(.013,.015,.01,8),[axle,.212,.069],brass,upright);
      }
    }
  }
  b.put(new T.SphereGeometry(.089,16,10).scale(1.46,1.04,.92),[1.146,-.005,0],zinc);
  b.box([1.203,.037,.045],[.073,.056,.073],rubber,[0,.31,.25]);
  b.box([1.222,.038,.071],[.029,.031,.009],signal,[0,.31,.25]);
  b.box([1.201,-.044,.062],[.104,.029,.037],iron,[0,.32,0]);
  b.disc([1.222,-.042,.08],.015,.021,lit);
  b.box([-1.15,.047,.105],[.03,.027,.019],red);
  return b;
}

function scout() {
  const b=new Metal();
  // Engraved lens barrel, motor housings, outriggers, camera and antennae.
  b.put(new T.SphereGeometry(.081,24,16),[0,0,0],[0xc8b491,.43,.34]);
  b.rim([0,0,-.011],.08,.0028,brass);
  b.rim([0,0,.018],.079,.006,iron);
  b.disc([0,.001,.065],.064,.052,rubber);
  b.disc([0,.001,.084],.058,.035,copper);
  b.rim([0,.001,.103],.05,.005,brass);
  b.disc([0,.001,.104],.045,.013,iron);
  b.rim([0,.001,.112],.032,.004,signal);
  b.disc([0,.001,.111],.027,.008,rubber);
  b.put(new T.SphereGeometry(.026,20,10,0,tau,0,Math.PI/2).scale(1,.36,1),
    [0,.001,.114],[0x073345,.21,.19,-4],upright);
  for (let i=0;i<24;i++) {
    const a=i*tau/24;
    b.tooth(a,.042,.111,.005,.002,.002,i%4?zinc:brass);
    if (i%4===0) b.put(new T.CylinderGeometry(.003,.004,.004,6),
      [.056*Math.cos(a),.001+.056*Math.sin(a),.103],zinc,upright);
  }
  b.box([0,-.083,.012],[.078,.036,.068],iron);
  b.box([0,-.084,.048],[.069,.026,.009],rubber);
  for (let i=-2;i<=2;i++) b.box([i*.011,-.084,.053],[.007,.011,.003],Math.abs(i)<2?amber:brass);
  for (const side of [-1,1]) {
    b.strut([side*.049,.043,0],[side*.132,.021,0],.013,brass);
    b.strut([side*.061,-.035,0],[side*.128,.021,0],.016,iron);
    const hose=new T.CatmullRomCurve3([[.048,.038,.032],[.089,.056,.019],
      [.123,.061,.007],[.138,.028,-.002]].map(([x,y,z])=>new T.Vector3(x*side,y,z)));
    b.put(new T.TubeGeometry(hose,9,.003,5),[0,0,0],rubber);
    const px=side*.137;
    for (const [y,r,h,mat] of [[.043,.03,.017,copper],[.014,.034,.045,iron],
      [-.014,.032,.014,copper],[-.026,.027,.012,signal],[-.035,.031,.006,brass]]) {
      b.put(new T.CylinderGeometry(r,r*.94,h,14),[px+side*y*.21,y,0],mat,[0,0,side*-.21]);
    }
    for (let k=0;k<3;k++) {
      b.box([px+side*k*.002,.003+k*.01,.033],[.03,.004,.005],k===2?brass:zinc,[0,0,-side*.21]);
    }
    b.box([side*.049,.087,.0],[.007,.081,.008],iron,[0,0,-side*.48]);
    b.disc([side*.069,.121,0],.012,.012,iron);
    b.disc([side*.069,.121,.007],.007,.006,side>0?red:signal);
    b.disc([side*.053,-.093,.014],.012,.011,iron);
    b.disc([side*.053,-.093,.021],.006,.005,brass);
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
  const ventilate=ventilation(kit);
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
      ventilate(turn);
    },
    dispose() {
      lights.dispose();
      for (const mesh of pieces) mesh.geometry.dispose();
      material.dispose();
    },
  };
}
