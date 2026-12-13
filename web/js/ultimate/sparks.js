// One streaming draw for trails, electrical arcs, and reflected signal light.
// Allocate once. Only the leading vertices of the buffer change on a frame.
import * as T from '../../vendor/three/three.module.min.js';
import { ease } from './motion.js';

const vertex=/* glsl */ `
attribute vec3 radiance;
attribute vec2 edge;
varying vec3 hue;
varying vec2 spot;
void main() {
  hue=radiance;
  spot=edge;
  gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
}
`;
const fragment=/* glsl */ `
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
varying vec3 hue;
varying vec2 spot;
void main() {
  if (gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000007) discard;
  float d=dot(spot,spot);
  float energy=max(0.,1.-d);
  float profile=energy*energy*(.17+.96*exp(-21.3*spot.x*spot.x));
  gl_FragColor=vec4(hue*profile,1.);
}
`;

const tau=2*Math.PI;
const aqua=[.06,.95,1], sky=[.36,.68,1], amber=[1,.47,.074], gold=[1,.837,.39];
const fire=[1,.19,.027], mint=[.16,1,.47], violet=[.62,.487,1], white=[.917,.962,1];
const rainbow=[fire,amber,gold,mint,aqua,violet,[1,.18,.592]];
const sides=[-1,1];
const fract=x=>x-Math.floor(x);
const rand=i=>fract(Math.sin(i*112.51+1.345)*649.211);

function trails(root,uniforms) {
  const limit=1024,geometry=new T.BufferGeometry();
  const pos=new T.BufferAttribute(new Float32Array(12*limit),3).setUsage(T.DynamicDrawUsage);
  const rgb=new T.BufferAttribute(new Float32Array(12*limit),3).setUsage(T.DynamicDrawUsage);
  const index=[],edge=[];
  for (let i=0;i<4*limit;i+=4) {
    index.push(i,i+1,i+2,i+2,i+1,i+3);
    edge.push(-1,-1,1,-1,-1,1,1,1);
  }
  geometry.setIndex(index);
  geometry.setAttribute('position',pos);
  geometry.setAttribute('radiance',rgb);
  geometry.setAttribute('edge',new T.Float32BufferAttribute(edge,2));
  const mat=new T.ShaderMaterial({uniforms,vertexShader:vertex,fragmentShader:fragment,
    transparent:true,blending:T.AdditiveBlending,side:T.DoubleSide,depthWrite:false});
  mat.forceSinglePass=true;
  const strips=new T.Mesh(geometry,mat);
  strips.frustumCulled=false;
  root.add(strips);
  let count=0;
  function stroke(c,x,y,z,u,v,w,r,power=1) {
    if (count>=limit*4 || power<.008) return;
    const dx=u-x,dy=v-y,scale=r/Math.max(.00001,Math.sqrt(dx*dx+dy*dy));
    const l=-dy*scale,h=dx*scale;
    pos.setXYZ(count,x-l,y-h,z);
    pos.setXYZ(count+1,x+l,y+h,z);
    pos.setXYZ(count+2,u-l,v-h,w);
    pos.setXYZ(count+3,u+l,v+h,w);
    for (let j=0;j<4;j++) rgb.setXYZ(count++,c[0]*power,c[1]*power,c[2]*power);
  }
  return {
    stroke,
    flush() {
      strips.visible=count>0;
      geometry.setDrawRange(0,6*count/4);
      for (const attr of [pos,rgb]) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0,count*3);
        attr.needsUpdate=true;
      }
      count=0;
    },
    dispose() {geometry.dispose();mat.dispose();},
  };
}

export function sparks(root,uniforms,shop,traffic) {
  const lines=trails(root,uniforms);
  const {stroke}=lines;
  const glint=(c,x,y,z,r,p)=>{
    stroke(c,x,y-r,z,x,y+r,z,r*.42,p);
    stroke(c,x-r*.74,y,z,x+r*.74,y,z,r*.37,p*.82);
  };
  function arc(c,x,y,z,r,a,length,width,power,steps=28) {
    let lastX=x+r*Math.cos(a),lastY=y+r*Math.sin(a);
    for (let i=1;i<=steps;i++) {
      const b=a+length*i/steps;
      const px=x+r*Math.cos(b),py=y+r*Math.sin(b);
      const dx=(px-lastX)*.28,dy=(py-lastY)*.28;
      stroke(c,lastX-dx,lastY-dy,z,px+dx,py+dy,z,width,power);
      lastX=px;lastY=py;
    }
  }
  function fork(x,y,z,length,amplitude,seed,power) {
    let last=x;
    for (let i=1;i<=13;i++) {
      const b=x+amplitude*(rand(i+seed)-.5);
      const d=length/13;
      stroke(sky,last,y+.102*d,z,b,y-d*1.05,z,.019,power);
      stroke(aqua,last,y+.06*d,z,b,y-d,z,.056,power*.28);
      if (i%4===2) stroke(violet,b,y-d,z,b+amplitude*.68,y-d*2.9,z,.01,power*.74);
      last=b;
      y-=d;
    }
  }
  function petals(t,x,y,z,r,c,power,n) {
    if (t<0 || t>1) return;
    const k=1-(1-t)*(1-t);
    for (let i=0;i<n;i++) {
      const a=tau*i/n,d=r*(.463+.61*rand(i)),b=k*d;
      const endX=x+Math.cos(a)*b,endY=y+Math.sin(a)*b-.192*t*t;
      const depth=z+.26*k*Math.sin(a*7);
      const tail=(.26-.103*k)*d;
      const tint=i%4?c:white;
      stroke(tint,endX-Math.cos(a)*tail,endY-Math.sin(a)*tail+.072*t,depth,
        endX,endY,depth,.018,power*ease((1-t)*1.66));
      glint(tint,endX,endY,depth,.022,power*(1-t));
    }
  }

  // The existing ARENA chooses the family and intensity. Spread the light
  // across the window instead of covering the log and the operator's face.
  function celebrate(e,soft) {
    const {mask,level,color}=e.show;
    if (e.lead>0) {
      const radius=.821-.423*e.lead;
      for (let i=0;i<7;i++) arc(color,0,1.38,-1.391,radius,i*tau/7+e.lead*1.87,.474,.016,e.lead*soft,6);
      return;
    }
    const p=e.burst*soft;
    if (p<.01) return;
    const t=e.elapsed;
    const hue=i=>e.show.rainbow?rainbow[i%rainbow.length]:i%4?color:gold;
    if (mask&1) {
      for (let i=0;i<13+level*6;i++) {
        const x=(rand(i)-.5)*2.061;
        const u=fract(rand(i+113)+t*(.57+rand(i)*.59));
        const y=2.311-u*1.67,z=-1.251-.54*rand(i+73);
        const a=p*Math.sin(u*Math.PI);
        stroke(hue(i),x+.042,y+.115,z,x,y,z,.012,a*.94);
        glint(hue(i),x,y,z,.031,a);
      }
    }
    if (mask&2) {
      for (let i=0;i<96;i++) {
        const k=i/96,theta=k*4*tau+t*3.64;
        const x=Math.sin(theta)*.58,y=.86+k*1.176,z=-1.259+.42*Math.cos(theta);
        const a=p*(.55+.46*Math.sin(i*.605-t*9.3));
        stroke(hue(i>>3),x,y,z,Math.sin(theta+.39)*.58,y+.015,z,.017,a);
        if (i%4===0) glint(white,x,y,z,.035,a);
      }
    }
    if (mask&4) {
      for (let i=0;i<40;i++) {
        const a=i*tau/40+t*.51;
        const r=.37+.51*ease(fract(t*.87+i%3*.063)),k=i%2?.18:.42;
        const dx=Math.cos(a),dy=Math.sin(a);
        stroke(hue(i),dx*(r-k),1.38+dy*(r-k),-1.474,dx*r,1.38+dy*r,-1.41,i%2?.032:.068,p*.86);
      }
    }
    if (mask&8) for (const s of sides) {
      const u=t*1.98+(s>0?.314:0);
      fork(s*(.518+.038*Math.sin(t*5.8)),2.163,-1.618,1.123,.209,
        Math.floor(u*2.17)*38+s,p*(.38+.83*Math.pow(1-fract(u),2)));
    }
    if (mask&16) {
      const count=level>=4?3:2;
      for (let i=0;i<count;i++) {
        const a=t*.892-i*.233;
        if (a<0) continue;
        const x=(i===1?1:-1)*(.478+.165*rand(i+Math.floor(a)*7));
        petals(fract(a),x,i===2?1.189:1.677,-1.735,.316,hue(i+1),1.29*p,19);
      }
    }
    if (mask&32) for (let i=0;i<44;i++) {
      const a=tau*i/44,u=.5+.5*Math.sin(5*a-8*t);
      const x=.754*Math.cos(a),y=1.38+.754*Math.sin(a);
      glint(hue(i>>1),x,y,-1.715,.064,p*(.31+.83*u));
      if (u>.83) glint(white,x,y,-1.713,.021,p);
    }
    if (mask&64) for (let i=0;i<3;i++) {
      const u=fract(t*.72+i/3);
      arc(hue(i+1),0,1.374,-1.375-u*.281,.14+u*.74,0,tau,.021+.042*u,p*(1.23-u),42);
    }
    if (mask&128) for (let i=0;i<17+level*5;i++) {
      const u=fract(rand(i+93)+t*(.78+.29*rand(i+87)));
      const s=i%2?-1:1;
      const x=s*(.423+.209*(rand(i)-.5)*u+.062*u);
      const y=.979+u*(1-u)*(2.4+1.4*rand(i+7)),z=-1.49+.289*u-.21*rand(i+37);
      const glow=p*(.54+.62*Math.sin(u*Math.PI));
      stroke(i%3?gold:hue(i),x-.012,y-.045*(1-2*u),z,x+.012,y+.045*(1-2*u),z,.024,glow);
      glint(amber,x,y,z,.038,glow*.74);
    }
  }

  function workshop(t,e,soft) {
    if (!shop.lift.visible) return;
    const {x,y,z}=shop.lift.position;
    const h=z+.205;
    const glow=e.fizzle?fire:e.cache?aqua:gold;
    if (e.phase==='tool') {
      const heat=e.stage/8;
      const hue=e.fizzle?fire:e.tier>=5?amber:e.tier>=3?violet:aqua;
      const dots=e.mode==='payoff'||e.mode==='exit'?e.shown:e.stack;
      for (let j=0;j<Math.min(12,dots);j++) {
        const a=2.78-j*.224;
        glint(hue,x+.18*Math.cos(a),y+.18*Math.sin(a),h,.025,soft);
      }
      if (e.mode==='summon' || e.mode==='reveal' || e.stage>0) {
        const n=e.mode==='summon'?4:1+Math.floor(e.stage/3);
        for (let i=0;i<n;i++) {
          const ang=i*tau/n+t*(1.83+heat);
          arc(hue,x,y,h,.178+.016*Math.sin(ang+2.6*t),ang,2.41/n,.009+heat*.015,.82*soft,16);
        }
      }
      if (e.mode==='exit' && e.stamped>.04) {
        const q=(e.fizzle?fire:mint),p=e.stamped*soft;
        arc(q,x,y,h,.144+.111*(1-e.stamped),0,tau,.03,p);
        if (e.fizzle) {
          for (const s of sides) stroke(q,x-.092,y+s*.092,h,x+.092,y-s*.092,h,.034,1.66*p);
        } else {
          stroke(q,x-.078,y,h,x-.011,y-.062,h,.032,2*p);
          stroke(q,x-.035,y-.08,h,x+.094,y+.087,h,.032,2*p);
        }
      }
      if (e.job!=='forge' && e.pulse>.01) {
        const a=e.beat*1.73;
        glint(hue,x+.119*Math.cos(a),y+.119*Math.sin(a),h,.098,e.pulse*soft);
      }
      if (e.stage>=3) {
        const u=fract(e.chargeTime*.35);
        const s=soft*(.33+heat*.61)*Math.sin(u*Math.PI);
        for (let i=0;i<3;i++) {
          const a=t+i*tau/3,r=.139+.134*u;
          glint(hue,x+r*Math.cos(a),y+r*Math.sin(a),h+.07*Math.sin(a),.045,s);
        }
      }
    }
    if (e.phase==='prefill' || (e.phase==='tool' && e.job==='forge')) {
      for (let i=0;i<24;i++) {
        const u=e.phase==='tool'?1-e.pulse:fract(t*(1.41+.46*rand(i))+i*.11);
        const dx=.377*(rand(i)-.5),dy=.446*rand(i);
        const px=x+dx*u,py=y-.032+dy*u-.46*u*u;
        stroke(glow,px,py,h,px+.139*dx,py+.139*(dy-.92*u),h,.012,soft*(1-u));
      }
    }
    if (e.phase==='write') {
      const charged=e.pot>.8;
      const k=charged?.017*Math.sin(16*t):0;
      if (e.pot>.01) arc(charged?amber:aqua,x,y,h,.176+k,-Math.PI/2,e.pot*tau,.014,.91*soft);
      for (let i=0;i<16;i++) {
        const u=fract(t*.66+i*.155);
        const a=u*3.35+i*2.88,r=.091+.122*(1-u);
        const dx=x+r*Math.cos(a),dy=y+.411-.46*u;
        stroke(i%2?gold:amber,dx,dy,h,dx+.02,dy-.043,h+r*.4,.016,
          soft*Math.sin(u*Math.PI)*(.58+.41*e.coin));
      }
    }
  }

  function constellation(t,e,soft) {
    let a=0,b=0,h=0;
    const n=e.stars;
    for (let i=0;i<n;i++) {
      const angle=i*.748+t*.337,rot=i*1.35+t*.723;
      const radius=.515+.199*Math.sin(rot);
      const x=radius*Math.cos(angle),y=1.38+Math.sin(angle)*.532+.058*Math.cos(rot);
      const z=-1.54+.219*Math.sin(rot);
      const tint=i%6?violet:white;
      const p=soft*(.55+.32*Math.sin(2.73*t+i*1.126));
      if (i%7!==0) stroke(sky,a,b,h,x,y,z,.007,p*.69);
      glint(tint,x,y,z,.051,p);
      if (i%7===0) arc(aqua,x,y,z,.026+.006*Math.cos(t*3.5),0,tau,.007,.71*soft,12);
      a=x;b=y;h=z;
    }
  }

  function towers(t,e,soft) {
    const phase=e.clock%22.3;
    const busy=e.raid || e.stage>0 || e.alert;
    // The old power cabinet occasionally shorts. The rear radio lights
    // indicate incoming activity even when the window is behind the player.
    const fault=phase>12.1 && phase<13.84;
    if (fault || e.hot) {
      const power=fault?.86*Math.sin((phase-12.1)*1.8):.57;
      fork(-.609,2.013,-1.855,.927,.163,Math.floor(t*6.2),power*soft);
      fork(-3.178,1.819,6.167,.55,.31,Math.floor(t*6.2),power*soft);
    }
    for (let i=0;i<10;i++) {
      const px=.5+i*.079;
      const signal=(busy?.21:.09)*(.58+.42*Math.cos(5.4*t+i*3.11));
      stroke(e.alert?fire:aqua,px,1.34,6.17,px,1.341+signal,6.17,.028,.476*soft);
    }
    const pos=.18+2.03*fract(t*(busy?.69:.241));
    for (const s of sides) {
      stroke(e.alert?fire:sky,-1.27+s*.904,pos-.34,6.044,-1.27+s*.904,pos+.34,6.044,.071,soft*.731);
    }
    if (e.alert) {
      const y=1.216+.984*Math.cos(t*2.17);
      stroke(fire,-2.09,y,6.067,-.458,y,6.067,.032,.795*soft);
    }
    // An intermittent arc welder on the high duct and a leaking condenser.
    if (phase>4.67 && phase<6.42) {
      for (let i=0;i<21;i++) {
        const u=fract(t*1.54+rand(i));
        const x=.93+.24*u*(rand(i+31)-.5),y=2.114-.88*u*u;
        stroke(i%3?gold:fire,x,y,-1.272,x+.011,y+.135*u,-1.272,.012,.91*soft*(1-u));
      }
    }
    if (phase>15.1 || e.hot || busy) {
      for (let i=0;i<22;i++) {
        const u=fract(t*.991+rand(i));
        const x=1.167+.34*u*(rand(i+44)-.5),y=1.154+.24*u;
        stroke(sky,x,y-.039,-1.534+u*.26,x+.07*u,y+.134,-1.49+u*.26,.098*u+.024,.061*(1-u)*soft);
      }
    }
  }

  function fleet(e,soft) {
    for (const [i,wing] of traffic.wings.entries()) {
      if (!wing.visible) continue;
      const {x,y,z}=wing.position;
      const shade=i%2?amber:aqua;
      glint(shade,x,y,z+.061,.052,.72*soft);
      if (e.raid) {
        const u=fract(e.age*.76+.493*i);
        stroke(shade,x,y,z,x+.14*Math.cos(e.clock*2.3+i),y-.35*u,z+.4*u,.024,.59*soft);
        if (e.phase==='workflow' && traffic.ferry.visible) {
          const dest=traffic.ferry.position;
          const q=fract(e.age*.93+i*.34);
          const px=x+(dest.x-x)*q,py=y+(dest.y-y)*q;
          glint(white,px,py,z+(dest.z-z)*q,.048,soft);
        }
      }
    }
    if (traffic.ferry.visible) {
      const {x,y,z}=traffic.ferry.position;
      const s=Math.cos(traffic.ferry.rotation.y);
      stroke(amber,x+s*.31,y,z+.128,x+s*.919,y-.244,z+.461,.106,.23*soft);
      glint(gold,x+s*.335,y,z+.139,.069,.784*soft);
    }
    if (!traffic.cage.visible) return;
    const {x,y,z}=traffic.cage.position;
    if (e.alert) {
      const reach=.41*Math.sin(tau*e.clock*(e.high?.84:.47));
      stroke(fire,x,y,z+.093,x+reach,y-.18,z+.28,.084,.54*soft);
    } else if (e.wait>0 || e.stage>=2) {
      const step=fract((e.wait||e.chargeTime)/2);
      arc(gold,x,y,z+.087,.13+.064*step,0,tau,.013,.75*(1-step)*soft);
      glint(amber,x,y-.06*step,z+.031,.023,soft);
    } else {
      for (let i=0;i<9;i++) {
        const a=tau*i/9+e.clock*2.31,r=.107+e.charge*.056+.016*Math.cos(a*3.19);
        glint(i%2?mint:gold,x+r*Math.cos(a),y+r*Math.sin(a),z+.047,.014+.026*e.charge,soft);
      }
      if (e.key>.01) arc(aqua,x,y,z+.09,.094+.117*(1-e.key),0,tau,.021,e.key*soft);
    }
  }

  return {
    move(t,shift) {
      const e=shift.events,soft=uniforms.motor.value.w;
      if (e.show) celebrate(e,soft);
      workshop(t,e,soft);
      fleet(e,soft);
      towers(t,e,soft);
      if (e.stars) constellation(t,e,soft);
      if (e.phase==='clear' && !e.failed && e.age<5.4) {
        for (let i=0;i<2+e.rank;i++) {
          const u=e.age-.47*i;
          petals(u,i%2?.49:-.49,1.674-.143*(i%3),-1.488,.303,i%2?mint:gold,soft,21);
        }
      }
      lines.flush();
    },
    dispose:lines.dispose,
  };
}
