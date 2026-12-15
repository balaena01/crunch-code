// A resolved move, paid tap or manual glass impact can start a shower. The casino and
// ARENA still own the balance, the sounds and the timing of each reveal.
import * as T from '../../vendor/three/three.module.min.js';
import { fmtBig } from '../theme.js';
import { t } from '../i18n.js';
import { bell, ease, machine, table, tableWidth } from './motion.js';
import { coinCapacity as capacity } from './dynamics.js';
import { lighting, exposure } from './shaders.js';

const tau=Math.PI*2;
const random=(a,b)=>a+(b-a)*Math.random();
const depth=/* glsl */ `
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
bool hiddenByRoom() {
  return gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000004;
}
`;

// A raised lip on either face, a reeded edge and the same diamond as the
// credit counter. The glint travels across the relief as each coin tumbles.
const vertexShader=/* glsl */ `
varying vec3 world;
varying vec2 tex;
varying vec3 axis;
void main() {
  world=(instanceMatrix*vec4(position,1.)).xyz;
  tex=position.xz;
  axis=mat3(instanceMatrix)*normal;
  gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
}
`;
const fragmentShader=lighting+exposure+depth+/* glsl */ `
varying vec3 axis;
void main() {
  if (hiddenByRoom()) discard;
  vec3 v=normalize(cameraPosition-world), n=normalize(axis);
  float radius=length(tex);
  float cut=abs(tex.x)+abs(tex.y)*.8;
  float groove=1.-smoothstep(.055,.095,abs(cut-.42));
  groove+=1.-smoothstep(.018,.055,abs(radius-.73));
  vec3 reflected=reflect(-v,n);
  float edge=smoothstep(.92,.99,radius);
  float ridges=.5+.5*cos(atan(tex.y,tex.x)*40.);
  float streak=pow(max(0.,1.-abs(dot(reflected,vec3(.55,.81,.18))-.35)),7.);
  vec3 gold=vec3(1.,.52,.063);
  vec3 light=gold*(.84+.28*n.y+1.4*bounce(world)+streak);
  light+=brdf(keyPos-world,keyPower,v,n,gold,.32,.82,0.);
  light+=brdf(fillPos-world,fillPower,v,n,gold,.35,.8,0.);
  light*=mix(1.,.25+.5*ridges,edge)*(1.-.82*groove);
  light+=vec3(1.,.82,.37)*(.5+streak*2.)*smoothstep(.78,.86,radius)*(1.-edge);
  light+=vec3(1.,.96,.74)*streak*streak*1.7;
  gl_FragColor=vec4(expose(light),1.);
}
`;

function glints(uniforms) {
  const geometry=new T.BufferGeometry();
  for (const [name,n] of [['position',3],['shine',1]]) {
    geometry.setAttribute(name,new T.BufferAttribute(new Float32Array(capacity*n),n).setUsage(T.DynamicDrawUsage));
  }
  return new T.Points(geometry,new T.ShaderMaterial({
    uniforms,transparent:true,blending:T.AdditiveBlending,depthWrite:false,
    vertexShader:/* glsl */ `
      attribute float shine;
      uniform vec2 depthStep;
      void main() {
        gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
        gl_PointSize=clamp(shine*projectionMatrix[1][1]/(depthStep.y*gl_Position.w),1.,90.);
      }
    `,
    fragmentShader:depth+/* glsl */ `
      void main() {
        if (hiddenByRoom()) discard;
        vec2 p=abs(gl_PointCoord*2.-1.);
        float flare=max(0.,1.-length(p));
        float crossLight=pow(max(0.,1.-min(p.x,p.y)),14.);
        gl_FragColor=vec4(1.,.77,.33,flare*(crossLight+flare*flare*.65));
      }
    `,
  }));
}

export class Rewards {
  constructor(root,uniforms,button,lightweight,soft,dynamics) {
    this.dynamics=dynamics;
    this.button=button;
    this.lightweight=lightweight;
    this.soft=soft;
    this.particles=[];
    this.transform=new T.Object3D();
    const profile=[[0,-.105],[.78,-.105],[.86,-.15],[.96,-.15],[1,-.106],
      [1,.106],[.96,.15],[.86,.15],[.78,.105],[0,.105]];
    const disc=new T.LatheGeometry(profile.map(([x,y])=>new T.Vector2(x,y)),24);
    this.coins=new T.InstancedMesh(disc,new T.ShaderMaterial({uniforms,vertexShader,fragmentShader}),capacity);
    this.coins.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.stars=glints(uniforms);
    this.stars.renderOrder=2;
    for (const mesh of [this.coins,this.stars]) {
      mesh.frustumCulled=false;
      root.add(mesh);
    }
    this.score=document.createElement('div');
    this.score.className='ult-score';
    this.score.setAttribute('aria-hidden','true');
    this.title=document.createElement('span');
    this.amount=document.createElement('b');
    this.score.append(this.title,this.amount);
    button.closest('#ult-ui').append(this.score);
    this.clear();
  }
  get active() { return this.particles.length>0; }
  clear() {
    this.particles.length=0;
    this.glow=0;
    this.coins.visible=this.stars.visible=false;
    this.coins.count=0;
    this.score.hidden=true;
    this.pop?.cancel();
  }
  // Pots are still at risk. Only COLLECT represents a payment to the wallet.
  game({game,kind,amount,streak,times,tier},aspect) {
    if (!(amount>0)) return;
    const paid=kind==='paid', points=kind==='points', pot=kind==='pot';
    const level=paid ? Math.min(5,Math.ceil(Math.log2(Math.max(1,times)))) :
      points ? tier : pot ? Math.min(5,streak) : Math.min(4,Math.ceil(times*2));
    const slot=game==='slot';
    const origin=slot ? new T.Vector3(machine.x-.275*machine.scale,machine.y+.148*machine.scale,machine.z) :
      new T.Vector3(table.x,table.y+.041,table.z+.224);
    const count=level ? (paid?30:12)+level*10 : 5;
    this.emit(origin,count,aspect,slot?'slot':'table',level);
    const number=fmtBig(amount);
    this.title.textContent=pot ? t('ult.pot')+'  ×'+fmtBig(2**streak) :
      t(paid?'ult.collect':points?'ult.spin':'ult.win');
    this.amount.textContent=points ? '+'+number+' '+t('ult.pt') :
      kind==='win' ? '+'+number : t('ult.cr',{n:number});
    this.score.dataset.kind=kind;
    this.score.dataset.level=level;
    this.score.hidden=false;
    this.pop?.cancel();
    this.pop=this.score.animate([
      {transform:'translate(-50%,-15%) scale(.64)',opacity:0},
      {transform:'translate(-50%,-55%) scale(1.12)',opacity:1,offset:.14},
      {transform:'translate(-50%,-50%) scale(1)',opacity:1,offset:.24},
      {transform:'translate(-50%,-57%) scale(1)',opacity:1,offset:.73},
      {transform:'translate(-50%,-100%) scale(.95)',opacity:0},
    ],{duration:paid?1470:1030,easing:'ease-out'});
    this.pop.onfinish=()=>{this.score.hidden=true;};
  }
  tap(contact,camera,crit,stage) {
    const origin=contact ? contact.clone().lerp(camera.position,.10) :
      new T.Vector3(bell.x,bell.y+.138,bell.z);
    if (!contact) {
      // In portrait and beside the log the brass bell may be off camera.
      // Project the visible shortcut onto a plane just above the counter.
      const projected=origin.clone().project(camera);
      if (Math.abs(projected.x)>.92 || Math.abs(projected.y)>.94 || projected.z>1) {
        const rect=this.button.getBoundingClientRect();
        const ui=this.score.parentElement.getBoundingClientRect();
        if (!rect.width || !ui.height) return;
        const x=2*(rect.left+rect.width/2-ui.left)/ui.width-1;
        const y=1-2*(rect.top-ui.top)/ui.height;
        origin.set(x,y,0).unproject(camera).sub(camera.position).setLength(.8).add(camera.position);
      }
    }
    this.emit(origin,2+stage+(crit?5:0),camera.aspect,'tap',crit?2:1);
  }
  glass(target,aspect,ms) {
    this.emit(target,14,aspect,'glass',1,ms);
  }
  emit(origin,count,aspect,kind,level,start=performance.now()) {
    const lite=this.lightweight(), soft=this.soft();
    const limit=soft?14:lite?42:capacity;
    const tap=kind==='tap', slot=kind==='slot', glass=kind==='glass';
    count=Math.min(limit,Math.ceil(count*(soft ? .28 : lite && !tap ? .68 : 1)));
    const spread=tap ? .68 : slot ? 1.78 : Math.min(1.62,aspect*1.25);
    // Stagger launches in opposing pairs. Reuse the two GPU buffers even
    // when a new win arrives during another shower or the bell is held.
    while (this.particles.length+count>limit) this.particles.shift();
    for (let i=0;i<count;i++) {
      if (glass) {
        // Portrait has a narrow gap left of the nameplate. On a wide
        // counter spread mostly to the right, away from the printer.
        const phone=aspect<1;
        const side=phone ? random(-.32,.13) : (i%3===0 ? -1 : 1)*random(.11,.73);
        this.particles.push({
          origin,kind,side,forward:phone?random(.09,.45):random(.22,.84),up:random(1.42,2.28),
          radius:random(.013,.021),shine:!soft,phase:random(0,tau),halfWidth:0,
          start:start+(i<5?0:random(0,55)),spin:random(14,28)*Math.sign(side),
        });
        continue;
      }
      const side=spread*random(.25,1.12)*(i%2?1:-1);
      const forward=slot?random(.19,.77):tap?random(.03,.32):random(-.35,.36);
      const up=(tap?random(1.04,1.63):slot?random(2.45,3.64):random(1.81,2.72)+level*.086)*(soft ? .82 : 1);
      const radius=(tap ? .016 : slot ? .037 : lite ? .019 : .026)*random(.72,1.3);
      this.particles.push({
        origin,kind,forward,side,up,radius,shine:!soft,phase:random(0,tau),
        halfWidth:kind==='table'?tableWidth(aspect)*.5:0,
        start:start+(i<2?0:random(0,tap?60:130+level*48)),
        spin:random(10,23)*Math.sign(side),
      });
    }
  }
  animate(ms) {
    if (!this.active) return;
    const {coins,stars,transform:m,particles}=this;
    const {position,shine}=stars.geometry.attributes;
    this.dynamics?.simulate(particles,ms);
    let n=0,s=0,kept=0;
    for (const p of particles) {
      const age=(ms-p.start)/1000;
      if (!this.dynamics) {
        const flight=2*p.up/9.81;
        const bounce=p.kind==='table';
        const after=bounce && age>flight;
        const t=after?age-flight:age, speed=after?p.up*.4:p.up;
        p.life=flight*(bounce?1.4:1.12);
        p.height=t*(speed-4.905*t);
        p.travel=after ? flight+t*.52 : t;
      }
      if (age>=p.life) continue;
      particles[kept++]=p;
      if (age<0) continue;
      const {height:h,travel,life}=p;
      const side=p.side*travel, front=p.forward*travel;
      const size=p.radius*ease((life-age)/.156);
      const slot=p.kind==='slot';
      m.position.set(p.origin.x+(slot?-front:side),p.origin.y+h,p.origin.z+(slot?side:front));
      m.scale.setScalar(size);
      m.rotation.set(p.phase+p.spin*travel,p.phase*.5+travel*5,p.phase+travel*7);
      m.updateMatrix();
      coins.setMatrixAt(n++,m.matrix);
      const spark=Math.sin(age*15+p.phase);
      if (p.shine && spark>.22) {
        position.setXYZ(s,m.position.x+(slot ? -.008 : size*.88),m.position.y+size*.76,m.position.z+(slot ? size*.88 : .008));
        shine.setX(s++,size*2.6*(spark-.22));
      }
    }
    particles.length=kept;
    this.glow=Math.min(1,n/32)*(this.soft() ? .25 : 1);
    coins.visible=n>0;
    coins.count=n;
    if (n) coins.instanceMatrix.needsUpdate=true;
    stars.visible=s>0;
    stars.geometry.setDrawRange(0,s);
    if (s) position.needsUpdate=shine.needsUpdate=true;
  }
  dispose() {
    this.clear();
    this.score.remove();
    this.coins.dispose();
    for (const mesh of [this.coins,this.stars]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
