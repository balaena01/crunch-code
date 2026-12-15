// A manual throw counts on pickup and pays the fixed base multiple on landing.
import * as T from '../../vendor/three/three.module.min.js';
import { Parts } from './furniture.js';
import { ease, framing } from './motion.js';
import { flight } from './flight.js';

const tau=Math.PI*2, surface=.864;
const amber=[0xff9d19,0xff681b,0xeb2945,0x22d8b7,0x9c62ff];
const wine=[0xd24aff,0xffbf21,0x23edff];
const glass=[0xc9f6ff,0,0,1], brass=[0xffc264,0,0,2], foam=[0xfff1cb,0,0,3];
const level=[0xffffff,0,0,4], bubbles=[0xfff9ce,0,0,5];
const servedCards=new WeakMap();

// Batch the layers in painter's order. One mesh per place, one shared
// geometry per silhouette. The liquid surface tilts independently.
function vessel(type) {
  const mug=type===0, flute=type===4, goblet=type===5;
  const p=new Parts();
  const lathe=(shape,material)=>p.put(new T.LatheGeometry(shape.map(([x,y])=>new T.Vector2(x,y)),24),[0,0,0],material);
  const ring=(r,y,t,mat)=>p.put(new T.TorusGeometry(r,t,6,32),[0,y,0],mat,[Math.PI/2,0,0]);
  const bead=(x,y,z,r,m)=>p.put(new T.SphereGeometry(r,8,6),[x,y,z],m);
  const radius=mug?.254:flute?.148:goblet?.225:.312;
  const lip=mug?.79:1, stem=mug?.088:flute?.39:goblet?.32:.57;
  const base=mug?.222:flute?.058:goblet?.134:.042;
  p.round([0,.015,0],mug?.284:.204,.024,[0x20151c]);
  ring(mug?.268:.19,.032,.014,brass);
  if (!mug) {
    lathe([[.175,.044],[.15,.066],[.045,.081],[.022,.12],[.025,stem-.04],[base,stem]],glass);
    ring(.038,stem-.07,.012,brass);
  }
  const fill=lip-(mug?.072:.103);
  const rim=mug?radius-.026:flute?.124:goblet?.22:.232;
  lathe([[0,stem],[base,stem],[rim,fill],[0,fill]],level);
  ring(rim,fill,.009,level);
  for (let k=0;k<(flute?24:14);k++) {
    const t=(k*.618)%1,a=1.57+1.12*Math.sin(2.4*k);
    const r=base+(rim-base)*t;
    bead(r*Math.cos(a),stem+.017+t*(fill-stem-.032),r*Math.sin(a),.006+(k%4)*.003,bubbles);
  }
  if (mug) {
    p.put(new T.TorusGeometry(.186,.04,8,22,Math.PI),[.212,.389,0],glass,[0,0,-Math.PI/2]);
    lathe([[0,fill],[.243,fill],[.248,.811],[.174,.866],[0,.864]],foam);
    for (let i=0;i<14;i++) {
      const a=i*tau/14;
      bead(.191*Math.cos(a),.799+.031*Math.cos(a*3),.191*Math.sin(a),.069+.018*Math.sin(5*a),foam);
    }
    bead(-.122,.739,.21,.051,foam);
  } else {
    const garnish=flute?brass:goblet?[0xa36fff]:[0xff3444];
    p.put(new T.CylinderGeometry(.009,.009,.32,6),[.12,.94,.012],brass,[0,0,-.6]);
    bead(.196,1.036,.012,.068,garnish);
    if (goblet) ring(.102,1.039,.009,brass);
  }
  lathe([[0,stem-.05],[base+.018,stem-.05],[radius,lip],[radius-.012,lip]],glass);
  ring(radius,lip,.012,mug?glass:brass);
  ring(base+.017,stem-.034,.014,glass);
  if (mug) for (let i=0;i<14;i++) {
    const a=i*tau/14;
    p.put(new T.CylinderGeometry(.008,.011,.31,5),[.242*Math.sin(a),.225,.242*Math.cos(a)],glass);
  }
  const geometry=p.build(null).geometry;
  // Broaden the bowls and stems without raising the rims into the controls.
  const width=mug?1.18:flute?1.46:goblet?1.34:1.23;
  geometry.scale(width,1,width);
  geometry.userData.height=mug?1.15:1;
  geometry.userData.bowl=new T.Vector2(stem,base/rim);
  return geometry;
}

const depth=`
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
bool occluded(){return gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000005;}
`;
const vertexShader=`
attribute vec3 finish,albedo;
varying vec3 N,P,paint;
varying vec2 local;
varying float kind;
uniform vec3 tint;
uniform float wave,fill;
uniform vec2 bowl;
void main(){
  vec3 p=position;
  kind=finish.z;
  if(kind>=3.) {
    float h=p.y-bowl.x;
    float slope=(1.-bowl.y)*clamp(h/(.897-bowl.x),0.,1.);
    p.xz*=mix(1.,bowl.y/(bowl.y+slope),1.-fill);
    p.y=bowl.x+fill*(h+wave*p.x*smoothstep(.44,.7,p.y));
  }
  N=normalize(normalMatrix*normal);
  local=p.xy;
  P=(modelViewMatrix*vec4(p,1.)).xyz;
  paint=kind==4.?tint:sqrt(albedo);
  gl_Position=projectionMatrix*vec4(P,1.);
}`;
const fragmentShader=depth+`
varying vec3 N,P,paint;
varying vec2 local;
uniform float finishTier,phase;
varying float kind;
uniform vec4 lamps;
uniform float fill;
void main(){
  if((kind>=3. && fill<=0.) || occluded()) discard;
  vec3 n=normalize(N),v=normalize(-P),r=reflect(-v,n);
  float rim=pow(1.-max(0.,dot(n,v)),3.);
  float strip=pow(abs(r.x),16.)+.75*pow(max(0.,dot(r,normalize(vec3(.6,.7,.4)))),22.);
  vec3 key=mix(vec3(.5,.94,1.),vec3(1.,.8,.44),smoothstep(-.2,.2,r.x));
  vec3 c=paint*(.65+.33*n.y+.16*n.z)+key*strip*.64;
  float alpha=1.;
  float layer=floor(kind+.5);
  if(layer==1.){
    c=paint*.72+key*strip+lamps.rgb*.23;
    alpha=.12+.86*rim+.51*strip+.28*abs(n.y);
  } else if(layer==4.){
    c=paint*(.94+.19*n.y-.64*rim)+paint*paint*.18+strip*.22;
    if(finishTier>=5.){
      float band=local.y*1.72+local.x*.44+phase;
      c=(.59+.51*cos(6.283*(band+vec3(0.,.67,.33))))*(1.12-.45*rim)+strip*.3;
    }
  } else if(layer==5.) {
    c=vec3(1.,.99,.78);
    alpha=.3+.65*rim;
  }
  if(finishTier>=6. && (layer==2. || layer==5.)){
    c=vec3(1.45,1.07,.44);
    alpha=1.;
  }
  gl_FragColor=vec4(c,min(alpha,1.));
}`;

// A fixed mesh of tumbling shards and round droplets. On impact only
// droplets remain, flattening into small pools on the wood.
function spray(parent,uniforms,dry=false) {
  const g=new T.BufferGeometry();
  const count=6*(dry?16:80);
  const points=[],directions=[],seeds=[];
  for (let i=0;i<count;i++) {
    const a=i*2.4, speed=.14+.65*((i*.7548)%1);
    const drop=!dry && i%7>1;
    for (const [u,v] of [[-1,-1],[1,-1],[0,1]]) {
      points.push(u,v,i%6);
      directions.push(Math.cos(a)*speed,.65+1.63*((i*.3728)%1),Math.sin(a)*speed*.42);
      seeds.push(i*.37,drop?1:0,.003+.008*((i*.613)%1));
    }
  }
  for (const [name,data] of Object.entries({position:points,velocity:directions,seed:seeds}))
    g.setAttribute(name,new T.Float32BufferAttribute(data,3));
  const origins=Array.from({length:6},()=>new T.Vector3());
  const colors=origins.map(()=>new T.Color(.43,.88,1));
  const mat=new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
    defines:dry?{DRY:1}:{},
    uniforms:{...uniforms,age:{value:0},origins:{value:origins},colors:{value:colors},amount:{value:6},
      ages:{value:new Float32Array(6).fill(1)}},
    vertexShader:`
      attribute vec3 velocity,seed;
      uniform vec3 origins[6],colors[6];
      uniform float age,amount;
      uniform float ages[6];
      varying vec3 dye;
      varying vec2 point;
      varying float wet,drop,opacity;
      void main(){
        int i=int(mod(position.z,max(1.,amount)));
        vec3 p=origins[i];
        float t=age;
        #ifdef DRY
          t=ages[i];
        #endif
        float end=(velocity.y+sqrt(velocity.y*velocity.y+.48))/6.;
        float flight=min(end,t);
        drop=seed.y;
        wet=step(end,t);
        point=position.xy;
        float a=seed.x+flight*17.;
        vec2 q=mat2(cos(a),sin(a),-sin(a),cos(a))*point*seed.z;
        dye=colors[i];
        #ifdef DRY
          p+=velocity*t*vec3(.86,.53,.86);
          p.y-=3.7*t*t;
          p+=vec3(q.x,q.y*1.9,q.y*sin(a));
          opacity=1.-smoothstep(.14,.32,t);
        #else
          p+=velocity*flight;
          p.y=origins[i].y+max(0.,.04+(velocity.y-3.*flight)*flight);
          if(wet>.5) p.xz+=q*vec2(2.6,1.6);
          else p+=vec3(q.x,q.y*(1.9-drop),q.y*sin(a));
          opacity=wet>.5 ? step(p.z,1.027)*drop*(1.-smoothstep(.86,1.83,t)) : 1.;
        #endif
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader:depth+`
      varying vec3 dye;
      varying vec2 point;
      varying float wet,drop,opacity;
      void main(){
        if(opacity<=0. || occluded()) discard;
        float d=length((point+vec2(0.,.37))*vec2(2.,1.77));
        if(drop>.5 && d>1.) discard;
        float edge=max(abs(point.x)*2.+point.y,-point.y);
        vec3 c=drop>.5 ? dye*(1.32-.49*d)+.84*smoothstep(.45,.59,point.x-point.y-.19)
                       : mix(dye,vec3(1.),.37+.54*smoothstep(.6,.93,edge)+.21*point.y);
        gl_FragColor=vec4(c,opacity*(drop>.5 ? 1.-.13*wet : .5+.5*edge));
      }`,
  });
  const mesh=new T.Mesh(g,mat);
  mesh.frustumCulled=mesh.visible=false;
  mesh.renderOrder=5;
  parent.add(mesh);
  return mesh;
}

export class Drinks {
  constructor(parent,uniforms,arena,onGain) {
    this.root=new T.Group();
    parent.add(this.root);
    this.shapes=new Map([0,3,4,5].map(key=>[key,vessel(key)]));
    this.sfx=arena.sfx;
    this.arena=arena;
    this.onGain=onGain;
    this.pool=Array.from({length:6},(_,i)=>{
      const mesh=new T.Mesh(this.shapes.get(0),new T.ShaderMaterial({
        vertexShader,fragmentShader,transparent:true,
        uniforms:{...uniforms,tint:{value:new T.Color()},finishTier:{value:0},phase:{value:0},
          wave:{value:0},fill:{value:1},bowl:{value:new T.Vector2()}},
      }));
      mesh.visible=false;
      mesh.renderOrder=3;
      mesh.userData.action='drink-'+i;
      this.root.add(mesh);
      return mesh;
    });
    this.spray=spray(this.root,uniforms);
    this.shards=spray(this.root,uniforms,true);
    this.impacts=new Float64Array(6).fill(-Infinity);
    this.row=[];
    // A reconnect may reconstruct a card after leaving and re-entering 3D.
    if (!servedCards.has(arena)) servedCards.set(arena,new Set());
    this.seen=servedCards.get(arena);
    this.lastResult=arena.res;
    this.burst=-Infinity;
  }
  resize(aspect,portrait,lite) {
    this.portrait=portrait;
    this.aspect=aspect;
    this.limit=portrait||lite?3:6;
    const front=framing(aspect,'desk',portrait);
    // Frame the feet near the bottom. The counter ends at z=1.03, so
    // reserve .03 for the widest foot and compensate for the extra depth.
    const depth=Math.min(front.z-.929,(front.y-surface)/(.482*front.lens));
    this.z=portrait?.959:Math.min(1,front.z-depth);
    this.size=portrait?.063:Math.min(.078,.046*aspect*(front.z-this.z)/depth);
    this.pitch=this.size*1.06;
    // Leave the bell inscription clear of the rightmost mug's handle.
    this.right=portrait?Math.min(.111,.32*aspect):.1*(front.z-this.z)/1.04;
    this.left=-Math.min(2.65,Math.max(.42,aspect*.52));
    this.lite=lite;
    while (this.row.length>this.limit) this.retire(this.row.shift());
  }
  serve(event,now,quiet) {
    const {rush,rarity,id}=event;
    const recipe=event.track && flight(event);
    const color=recipe?.color ?? (rush?amber[rush-1]:wine[rarity-3]);
    if (!recipe && (!color || !Number.isInteger(rush||rarity))) return;
    if (!recipe && !rush && id) {
      if (this.seen.has(id)) return;
      this.seen.add(id);
      if (this.seen.size>128) this.seen.delete(this.seen.values().next().value);
    }
    // Keep a throw in progress unless every place is already in flight.
    const free=this.row.findIndex(m=>m.userData.sip===null);
    const mesh=this.row.length===this.limit ? this.row.splice(Math.max(0,free),1)[0] : this.pool.find(m=>!this.row.includes(m));
    this.retire(mesh);
    mesh.geometry=this.shapes.get(recipe?.type ?? (rush?0:rarity));
    mesh.material.uniforms.finishTier.value=recipe?.look ?? 0;
    mesh.material.uniforms.phase.value=recipe?.phase ?? 0;
    mesh.material.uniforms.bowl.value.copy(mesh.geometry.userData.bowl);
    mesh.material.uniforms.tint.value.setHex(color,T.LinearSRGBColorSpace);
    mesh.userData.start=quiet?now-1:Math.min(now+.58,Math.max(now,(this.row.at(-1)?.userData.start??-Infinity)+.115));
    mesh.userData.sip=null;
    mesh.userData.quiet=quiet;
    this.row.push(mesh);
    return recipe;
  }
  pick(ray) {
    if (!this.root.visible || ray.direction.z>=0) return;
    // Include the narrow stem and the transparent space inside the glass.
    for (const mesh of this.row) {
      if (!mesh.visible || mesh.userData.sip!==null) continue;
      const distance=(mesh.position.z-ray.origin.z)/ray.direction.z;
      const x=ray.origin.x+distance*ray.direction.x-mesh.position.x;
      const y=ray.origin.y+distance*ray.direction.y-mesh.position.y;
      if (distance>0 && Math.abs(x)<mesh.scale.x*.52 && y>=-.005 && y<mesh.scale.y*1.12) return mesh.userData.action;
    }
  }
  sip(key,t) {
    const mesh=this.pool.find(m=>m.userData.action===key);
    if (!this.root.visible || !mesh?.visible || mesh.userData.sip!==null) return;
    mesh.userData.credit=this.arena.tapBase()*10;
    mesh.userData.sip=t;
    mesh.userData.from=mesh.position.clone();
    // Aim for the open strip at the back edge of the counter.
    const landingX=this.log?-.105:this.portrait?-Math.min(.19,.42*this.aspect):-.2;
    mesh.userData.target=new T.Vector3(landingX,surface,.32);
    // Announcing a step can synchronously serve a new glass into the pool.
    const a=this.arena;
    if (a.countRush()) a.announceRush(a.w/2,a.h/2);
    return true;
  }
  // Consume the pending award before any callbacks or reuse of this pool slot.
  retire(mesh,show=true,impactMs=null) {
    mesh.visible=false;
    const {credit,target}=mesh.userData;
    if (!credit) return;
    mesh.userData.credit=0;
    this.arena.econ.add(credit,'click');
    if (show) this.onGain?.(credit,target,impactMs);
  }
  cancelThrows(show=false) {
    for (let i=this.row.length-1;i>=0;i--) {
      if (this.row[i].userData.sip!==null) this.retire(this.row.splice(i,1)[0],show);
    }
    this.impacts.fill(-Infinity);
    this.shards.visible=false;
  }
  result({scene,res},now,quiet) {
    if (scene!=='clear' || !res || res===this.lastResult) return;
    this.lastResult=res;
    if (!res.cleared || res.failed || res.aborted) return;
    this.cancelThrows(this.root.visible);
    const burst=this.spray, u=burst.material.uniforms;
    let n=0;
    for (const mesh of this.row) {
      if (mesh.visible && mesh.userData.sip===null && !quiet) {
        u.origins.value[n].copy(mesh.position);
        u.colors.value[n++].copy(mesh.material.uniforms.tint.value);
      }
      mesh.visible=false;
    }
    this.row.length=0;
    if (!n) return;
    u.amount.value=n;
    burst.geometry.setDrawRange(0,3*n*(this.lite?38:80));
    this.burst=now;
  }
  drink(mesh,elapsed,log) {
    const {from,target}=mesh.userData, u=mesh.material.uniforms;
    const lift=ease(elapsed/.38), tilt=ease((elapsed-.15)/.39)-ease((elapsed-.55)/.22);
    const flight=Math.max(0,(elapsed-.9)/.56);
    const phone=this.portrait && !log;
    // Pass below the host's face and land to the left of the nameplate.
    const hand=log?-.24:phone?-Math.min(.133,.284*this.aspect):-.156;
    const x=from.x+(hand-from.x)*ease(elapsed/.29);
    const y=surface+lift*(phone?.172:.207);
    const z=from.z+lift*.122;
    const arc=flight*(1-flight);
    const bend=phone?Math.min(.15,.32*this.aspect)*arc:0;
    mesh.position.set(x+(target.x-x)*flight-bend,
      y+(target.y-y)*flight+.48*arc,
      z+(target.z-z)*flight);
    // Rotate around the bowl, not the foot.
    mesh.position.y+=mesh.scale.y*.46;
    // Turn the handle away as the glass drops into the narrow gap.
    mesh.rotation.set(tilt*1.22-flight*tau,1.35*ease((flight-.57)/.36),-.13*lift+flight*.13);
    mesh.translateY(-mesh.scale.y*.46);
    u.wave.value=0;
    u.fill.value=1-ease((elapsed-.23)/.32);
  }
  update(t,visible,quiet,log=false) {
    this.log=log;
    this.root.visible=visible;
    if (!visible || quiet) this.cancelThrows(visible);
    const age=t-this.burst;
    this.spray.visible=age<1.85 && !quiet;
    if (this.spray.visible) this.spray.material.uniforms.age.value=age;
    // The LOG camera looks across a narrower stretch of the counter.
    const size=log?.06:this.size;
    for (let i=this.row.length-1;i>=0;i--) {
      const mesh=this.row[i],d=mesh.userData;
      if (d.sip!==null) {
        const elapsed=t-d.sip;
        if (elapsed<1.46) {
          this.drink(mesh,elapsed,log);
          continue;
        }
        this.row.splice(i,1);
        const impact=elapsed<1.78;
        this.retire(mesh,true,impact?t*1000:null);
        if (impact) {
          const slot=this.pool.indexOf(mesh);
          this.impacts[slot]=t;
          this.shards.material.uniforms.origins.value[slot].copy(d.target);
          this.sfx?.tavern?.('glass',d.target);
        }
        continue;
      }
      const age=t-d.start;
      mesh.visible=age>=0;
      if (!mesh.visible) continue;
      const u=mesh.material.uniforms;
      const x=log?-.078-i*size*1.06:this.right-i*this.pitch;
      const slide=quiet?0:Math.pow(Math.max(0,1-age/.68),2);
      mesh.position.set(x+(this.left-x)*slide,surface,log?.85:this.z);
      mesh.rotation.set(0,0,0);
      mesh.scale.set(size,size*mesh.geometry.userData.height,size);
      u.fill.value=1;
      u.wave.value=d.quiet||quiet?0:.28*Math.sin(21*age)*Math.exp(-3.6*age);
    }
    const ages=this.shards.material.uniforms.ages.value;
    this.shards.visible=false;
    for (let i=0;i<ages.length;i++) {
      ages[i]=Math.min(1,t-this.impacts[i]);
      if (ages[i]<.32) this.shards.visible=true;
    }
  }
  dispose() {
    this.cancelThrows();
    this.root.removeFromParent();
    for (const g of this.shapes.values()) g.dispose();
    for (const m of this.pool) m.material.dispose();
    this.spray.material.dispose();
    this.spray.geometry.dispose();
    this.shards.material.dispose();
    this.shards.geometry.dispose();
  }
}
