// One point buffer for dust in the lamp cones, steam, lens halos, and
// phase-specific particles. Motion is evaluated in metres on the GPU.
import * as T from '../../vendor/three/three.module.min.js';

const vertex=/* glsl */ `
uniform float time;
uniform float halfHeight;
uniform vec4 lamps;
uniform vec4 work;
uniform vec4 motor;
uniform vec4 sweep;
uniform vec3 probe;
uniform vec3 engine;
attribute float kind;
varying vec4 shade;
varying float softness;
varying float grain;
const float TAU=6.2831853;

void main() {
  vec3 seed=position;
  vec3 p=vec3(0.);
  vec3 color=vec3(1.);
  float radius=.01;
  float opacity=0.;
  float phase=work.x;
  float drive=motor.x;
  float a=seed.x*TAU;
  grain=seed.z;
  softness=0.;
  if (kind==0.) {
    // Dusty pockets are concentrated under the lamps and in the workshop.
    float drift=time*(.13+seed.y*.22);
    float depth=fract(317.*seed.z);
    p=vec3((seed.x-.5)*3.82,1.12+seed.y,seed.z*1.942-1.91);
    if (depth<.32) p=vec3((seed.x-.5)*7.6,.16+seed.y*2.666,seed.z*6.21);
    p.y-=.32+.21*cos(drift+seed.x*117.);
    p.x+=.061*sin(2.*drift+a*5.)+.152*cos(drift+seed.z*31.);
    p.z+=.114*sin(drift*.5+seed.y*119.);
    float warmth=1.-smoothstep(.0,.68,abs(abs(p.x)-.87));
    color=mix(vec3(.58,.83,1.),vec3(1.,.708,.314),warmth);
    opacity=(.12+.44*warmth)*(.62+.38*cos(1.8*time+seed.z*142.));
    radius=.003+.006*fract(seed.x*51.);
  } else if (kind==1.) {
    // The steam plume expands while its centre drifts in a small eddy.
    float u=fract(time*(.325+seed.z*.084)+seed.x);
    float wind=1.49*time-u*5.26+seed.y*2.53;
    p=vec3(.484+.041*u*sin(wind)+.039*(seed.y-.5),
           1.012+u*(.226+.053*seed.z),.54+.026*cos(wind*.781));
    radius=.023+.069*u;
    color=vec3(.827,.914,1.);
    softness=1.;
    opacity=.103*smoothstep(.0,.11,u)*(1.-smoothstep(.12,1.,u));
  } else if (kind==2.) {
    // Halos on the tracked window runners. Follow the actual lamp path.
    a=seed.x*TAU+drive*.44;
    p=vec3(.753*cos(a),1.38+.753*sin(a),-1.782);
    color=mix(vec3(.22,.852,.94),lamps.rgb,.84);
    radius=.143+.052*lamps.w;
    opacity=.251+.211*lamps.w;
    softness=2.;
  } else if (kind==3.) {
    // Lens flare and a short volumetric shaft under the inspection unit.
    float u=seed.x;
    if (u<.001) {
      p=probe+vec3(.044,0.,.126);
      color=lamps.rgb;
      radius=.157;
      opacity=.411;
      softness=2.;
    } else {
      p=probe+vec3(u*.095*sin(time*1.11),-.095-u*.38,.044+.211*u);
      radius=.044+.139*u;
      color=mix(vec3(1.,.538,.17),lamps.rgb,.46);
      opacity=.079*(1.-u);
      softness=2.;
    }
  } else if (kind==4.) {
    p=engine;
    radius=.242;
    color=vec3(1.,.729,.325);
    opacity=.613;
    softness=2.;
  } else if (kind==5.) {
    // The plunger throws a brass glint on contact.
    float u=1.-work.w;
    float r=(.046+.105*seed.z)*u;
    p=vec3(.271+r*cos(a),.951+(.35+.31*seed.y)*u-1.08*u*u,.781+r*sin(a));
    color=vec3(1.,.652,.178);
    opacity=(1.-smoothstep(.11,.47,u))*motor.w;
    radius=.005+.01*seed.z;
  } else if (phase==7.) {
    // Cold and warm comet trails outside the porthole after a successful turn.
    float burst=floor(seed.z*5.);
    float u=work.z-burst*.755;
    float side=mod(burst,2.)>.1?1.:-1.;
    float speed=(.84+.31*seed.y)*max(0.,u);
    float r=(1.-exp(-speed))*(.58+.34*fract(seed.x*63.));
    p=vec3(side*(.866+.077*cos(burst)),1.873-.262*mod(burst,3.),-3.27);
    p+=vec3(cos(a)*r,sin(a)*r-.272*u*u,sin(a*17.)*r*.43);
    opacity=smoothstep(.0,.085,u)*(1.-smoothstep(.49,1.48,u))*motor.w;
    radius=.008+seed.y*.029;
    color=mod(burst,2.)>.1?vec3(.223,1.,.752):vec3(1.,.618,.175);
    softness=2.;
  } else if (phase==2.) {
    // The number of luminous dust clusters follows actual thought nodes.
    float cloud=floor(seed.x*8.);
    float b=cloud*TAU/8.+drive*.561;
    float q=fract(28.*seed.y);
    float z=drive*(.92+cloud*.27)+seed.z*TAU;
    float r=.561+.14*cos(cloud*5.63+drive*.94);
    p=vec3(cos(b)*r,1.38+sin(b)*r,-1.69+.223*cos(b));
    p+=vec3(cos(z),sin(z),sin(q*37.))*.094*q;
    radius=.006+.033*(1.-q)*(1.-q);
    opacity=.765*(.85+.15*sin(z))*step(cloud,1.+work.y*7.);
    color=mix(vec3(.348,.227,1.),vec3(.683,.864,1.),q);
  } else if (phase==3. || phase==1.) {
    // Milling at the workbench or an arc running along the shutter track.
    float u=fract(time*1.42+seed.z);
    float b=1.26*drive;
    p=phase==3.?probe+vec3(.0,-.118,.046):vec3(.763*cos(b),1.38+.763*sin(b),-1.78);
    p+=vec3((seed.x-.46)*.316*u,(seed.y-.29)*.776*u-.87*u*u,sin(a)*.117*u);
    color=mix(vec3(1.,.278,.069),vec3(1.,.853,.51),seed.y);
    radius=.003+.009*seed.y;
    opacity=motor.w*(1.-smoothstep(.07,.59,u))*step(.46,seed.x);
  } else if (phase==4.) {
    // Travelling packets follow the bends in the cables above the window.
    float u=fract(time*.371+seed.x);
    float side=seed.z>.5?1.:-1.;
    p=vec3(side*(1.67-1.33*u),1.03+1.072*sin(u*1.8),-1.386);
    p.y+=.114*seed.y;
    radius=.005+.026*pow(seed.z,6.);
    opacity=.67*sin(u*3.14)*step(.47,seed.y);
    color=vec3(.31,.78,1.);
  } else if (phase==5. || phase==6.) {
    float u=fract(time*.27+seed.x);
    p=vec3(1.53*(seed.y-.5)*2.,.45+u*1.83,-2.43-2.356*seed.z);
    p.x+=.133*cos(4.*u+seed.z*53.);
    color=vec3(1.,.345,.112);
    radius=.024+.027*seed.z;
    opacity=.72*sin(u*3.14);
    softness=2.;
  }
  if (opacity<.004) {
    gl_Position=vec4(2.,2.,2.,1.);
    gl_PointSize=1.;
    shade=vec4(0.);
    return;
  }
  vec4 eye=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*eye;
  gl_PointSize=clamp(halfHeight*projectionMatrix[1][1]*radius/max(.1,-eye.z),1.4,146.);
  shade=vec4(color,opacity);
}
`;

const fragment=/* glsl */ `
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
uniform float time;
varying vec4 shade;
varying float softness;
varying float grain;
void main() {
  if (gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.000001) discard;
  vec2 q=gl_PointCoord*2.-1.;
  if (softness==1.) {
    q.x+=.17*cos(q.y*3.74+grain*9.+time*2.3);
    q.y*=.71;
  }
  float d=dot(q,q);
  if (d>=1.) discard;
  float fade=1.-d;
  if (softness==2.) fade*=fade/(1.+7.*d);
  else if (softness==1.) fade*=fade*fade;
  gl_FragColor=vec4(shade.rgb,shade.a*fade);
}
`;

export function air(root,uniforms,machines) {
  const positions=[],kinds=[];
  let seed=241;
  const random=()=>((seed=Math.imul(16807,seed)>>>0)/4294967296);
  const add=(kind,count,ordered=false)=>{
    for (let i=0;i<count;i++) {
      positions.push(ordered?i/count:random(),random(),random());
      kinds.push(kind);
    }
  };
  add(0,515);
  add(1,53);
  add(2,4,true);
  add(3,26,true);
  add(4,1);
  add(5,32);
  add(6,382);
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('kind',new T.Float32BufferAttribute(kinds,1));
  const halfHeight={value:1};
  const engine={value:new T.Vector3()};
  const material=new T.ShaderMaterial({
    uniforms:{...uniforms,halfHeight,probe:{value:machines.drone.position},engine},
    vertexShader:vertex,fragmentShader:fragment,transparent:true,
    blending:T.AdditiveBlending,depthWrite:false,
  });
  const motes=new T.Points(geometry,material);
  motes.frustumCulled=false;
  root.add(motes);
  return {
    update(height) {
      halfHeight.value=height*.5;
      machines.train.localToWorld(engine.value.set(1.232,-.018,.147));
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
