// A manual throw counts on pickup and pays the fixed base multiple on landing.
import * as T from '../../vendor/three/three.module.min.js';
import { Parts } from './furniture.js';
import { counterPlaces, surface } from './drink-rack.js';
import { ease, framing } from './motion.js';
import { flight } from './flight.js';

const tau=Math.PI*2;
const capacity=27, impacts=6;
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
  const lathe=(shape,material)=>p.put(new T.LatheGeometry(shape.map(([x,y])=>new T.Vector2(x,y)),18),[0,0,0],material);
  const ring=(r,y,t,mat)=>p.put(new T.TorusGeometry(r,t,4,20),[0,y,0],mat,[Math.PI/2,0,0]);
  const bead=(x,y,z,r,m)=>p.put(new T.SphereGeometry(r,r>.04?8:5,r>.04?5:3),[x,y,z],m);
  const radius=mug?.254:flute?.148:goblet?.225:.312;
  const lip=mug?.79:1, stem=mug?.088:flute?.39:goblet?.32:.57;
  const base=mug?.222:flute?.058:goblet?.134:.042;
  p.round([0,.012,0],mug?.284:.204,.024,[0x20151c]);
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
varying vec3 local;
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
  // The foot's cap UVs run from the centre to the rim regardless of glass size.
  local=kind==0.?vec3(uv*2.-1.,abs(normal.y)):p;
  P=(modelViewMatrix*vec4(p,1.)).xyz;
  paint=kind==4.?tint:sqrt(albedo);
  gl_Position=projectionMatrix*vec4(P,1.);
}`;
const fragmentShader=depth+`
varying vec3 N,P,paint;
varying vec3 local;
uniform float finishTier,phase,clearance;
varying float kind;
uniform vec4 lamps;
uniform float fill;
uniform bool airborne;
void main(){
  if((kind>=3. && fill<=0.) || occluded()) discard;
  vec3 n=normalize(N),v=normalize(-P),r=reflect(-v,n);
  float rim=pow(1.-max(0.,dot(n,v)),3.);
  float strip=pow(abs(r.x),16.)+.75*pow(max(0.,dot(r,normalize(vec3(.6,.7,.4)))),22.);
  vec3 key=mix(vec3(.5,.94,1.),vec3(1.,.8,.44),smoothstep(-.2,.2,r.x));
  vec3 c=paint*(.65+.33*n.y+.16*n.z)+key*strip*.64;
  float alpha=1.;
  float layer=floor(kind+.5);
  if(layer==0. && airborne){
    float edge=max(1.-local.z,smoothstep(.74,.98,dot(local.xy,local.xy)));
    c=vec3(.56,.88,1.)+key*(strip+.68*edge);
    alpha=.15+.58*edge+.23*strip;
  } else if(layer==1.){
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
  gl_FragColor=vec4(c,min(alpha,1.)*clearance);
}`;

// A fixed mesh of tumbling shards and round droplets. On impact only
// droplets remain, flattening into small pools on the wood.
function spray(parent,uniforms,spark,dry=false) {
  const g=new T.BufferGeometry();
  // Cover every occupied place without increasing the fragment budget.
  const slots=dry?impacts:capacity;
  const count=dry?impacts*16:480;
  const points=[],directions=[],seeds=[];
  for (let i=0;i<count;i++) {
    const a=i*2.4, speed=.14+.65*((i*.7548)%1);
    const drop=!dry && i%7>1;
    for (const [u,v] of [[-1,-1],[1,-1],[0,1]]) {
      points.push(u,v,dry?i%slots:i);
      directions.push(Math.cos(a)*speed,.65+1.63*((i*.3728)%1),Math.sin(a)*speed*.42);
      seeds.push(i*.37,drop?1:0,.003+.008*((i*.613)%1));
    }
  }
  for (const [name,data] of Object.entries({position:points,velocity:directions,seed:seeds}))
    g.setAttribute(name,new T.Float32BufferAttribute(data,3));
  const origins=Array.from({length:slots},()=>new T.Vector3());
  const colors=origins.map(()=>new T.Color(.43,.88,1));
  const mat=new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
    defines:dry?{DRY:1}:{},
    uniforms:{...uniforms,spark,age:{value:0},origins:{value:origins},colors:{value:colors},amount:{value:slots},
      ages:{value:new Float32Array(impacts).fill(1)}},
    vertexShader:`
      attribute vec3 velocity,seed;
      uniform vec3 origins[${slots}],colors[${slots}];
      uniform float age,amount;
      uniform float ages[${impacts}];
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
        float height=origins[i].y-${surface}+.04;
        float end=(velocity.y+sqrt(velocity.y*velocity.y+12.*height))/6.;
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
          p.y=${surface}+max(0.,height+(velocity.y-3.*flight)*flight);
          if(wet>.5) p.xz+=q*vec2(2.6,1.6);
          else p+=vec3(q.x,q.y*(1.9-drop),q.y*sin(a));
          opacity=wet>.5 ? step(p.z,1.027)*drop*(1.-smoothstep(.86,1.83,t)) : 1.;
        #endif
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader:depth+`
      uniform float spark;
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
        gl_FragColor=vec4(c*spark,opacity*(drop>.5 ? 1.-.13*wet : .5+.5*edge));
      }`,
  });
  const mesh=new T.Mesh(g,mat);
  mesh.frustumCulled=mesh.visible=false;
  mesh.renderOrder=5;
  parent.add(mesh);
  return mesh;
}

// Keep the wax seal visible over the rims in front of the envelope.
// Intersect its sightline with the glass depth, including the LOG camera offset.
function letterClearance(camera,seal,mesh) {
  const {x,y,z}=mesh.position;
  const paper=ease(Math.max(Math.abs(x-seal.x)-.19,Math.abs(z-seal.z)-.14)/.065);
  if (!paper || z<=seal.z) return paper;
  const ratio=(camera.z-z)/(camera.z-seal.z);
  const dx=Math.abs(x-camera.x-(seal.x-camera.x)*ratio);
  const dy=camera.y-y+(seal.y+.006-camera.y)*ratio;
  // Use the solid centre, not the outer lip. A passing rim should not blink.
  const side=Math.max(0,dx-.25*mesh.scale.x-.017*ratio);
  const above=Math.max(0,dy-mesh.scale.y-.005);
  return Math.min(paper,ease((side+above)/.008));
}

export class Drinks {
  constructor(parent,uniforms,arena,onGain) {
    this.root=new T.Group();
    this.letter=uniforms.sliding;
    this.seal=uniforms.seal;
    parent.add(this.root);
    this.shapes=new Map([0,3,4,5].map(key=>[key,vessel(key)]));
    this.sfx=arena.sfx;
    this.arena=arena;
    this.onGain=onGain;
    this.pool=[];
    this.allocate=()=>{
      const mesh=new T.Mesh(this.shapes.get(0),new T.ShaderMaterial({
        vertexShader,fragmentShader,transparent:true,
        uniforms:{...uniforms,tint:{value:new T.Color()},finishTier:{value:0},phase:{value:0},
          clearance:{value:1},wave:{value:0},fill:{value:1},airborne:{value:false},bowl:{value:new T.Vector2()}},
      }));
      mesh.visible=false;
      mesh.renderOrder=3;
      mesh.userData.action='drink-'+this.pool.length;
      this.pool.push(mesh);
      this.root.add(mesh);
      return mesh;
    };
    this.spark={value:1};
    this.spray=spray(this.root,uniforms,this.spark);
    this.shards=spray(this.root,uniforms,this.spark,true);
    this.impacts=new Float64Array(impacts).fill(-Infinity);
    this.nextImpact=0;
    this.row=[];
    this.flying=[];
    this.throwPhase=0;
    this.places=[];
    // A reconnect may reconstruct a card after leaving and re-entering 3D.
    if (!servedCards.has(arena)) servedCards.set(arena,new Set());
    this.seen=servedCards.get(arena);
    this.lastResult=arena.res;
    this.burst=-Infinity;
  }
  resize(aspect,portrait,lite) {
    this.portrait=portrait;
    this.aspect=aspect;
    this.columns=portrait ? (aspect<.41?4:5) : (lite || aspect<1.48?8:9);
    this.limit=this.columns*3;
    this.left=-Math.max(.55,aspect*.6);
    this.lite=lite;
    // Only a narrower viewport can remove places. Keep the newest servings
    // and move only those whose former place no longer exists.
    while (this.row.length>this.limit) this.retire(this.row.shift());
    const occupied=new Set(this.row.map(m=>m.userData.place));
    for (const {userData:d} of this.row) {
      if (d.place<this.limit) continue;
      d.place=0;
      while (occupied.has(d.place)) d.place++;
      occupied.add(d.place);
    }
    this.layout(!!this.log);
  }
  layout(log) {
    const key=[log,this.aspect,this.portrait,this.columns].join('/');
    if (key===this.layoutKey) return;
    this.layoutKey=key;
    this.log=log;
    const {aspect,portrait,columns}=this;
    this.front=framing(aspect,log?'log':'desk',portrait);
    this.places=counterPlaces(columns,portrait,log,aspect);
    for (const {userData:d} of this.flying) this.aim(d);
  }
  serve(event,now,quiet) {
    const {rush,rarity,id}=event;
    const recipe=event.track && flight(event);
    const color=recipe?.color ?? (rush?amber[rush-1]:wine[rarity-3]);
    if (!recipe && (!color || !Number.isInteger(rush||rarity))) return;
    if (!recipe && !rush && id) {
      // Overflow pays Cr, so an old card must not become eligible again
      // merely because newer cards were revealed on the same arena.
      if (this.seen.has(id)) return;
      this.seen.add(id);
    }
    // A pickup frees its place before the RUSH callback, but keeps its
    // own mesh until impact. Overflow never borrows a seated glass.
    const occupied=new Set(this.row.map(m=>m.userData.place));
    const place=this.places.findIndex((_,i)=>!occupied.has(i));
    const mesh=this.pool.find(m=>!this.row.includes(m) && !this.flying.includes(m)) || this.allocate();
    mesh.userData.place=place;
    // Only slide along a clear lane. A refill between two mugs arrives from above.
    const seat=this.places[place];
    mesh.userData.slide=seat?.row===0 && !this.row.some(m=>{
      const p=this.places[m.userData.place];
      return p.row===0 && p.x<seat.x;
    });
    mesh.material.uniforms.clearance.value=1;
    mesh.userData.batch=null;
    mesh.userData.overflow=place<0;
    mesh.userData.settled=null;
    mesh.geometry=this.shapes.get(recipe?.type ?? (rush?0:rarity));
    mesh.material.uniforms.finishTier.value=recipe?.look ?? 0;
    mesh.material.uniforms.phase.value=recipe?.phase ?? 0;
    mesh.material.uniforms.bowl.value.copy(mesh.geometry.userData.bowl);
    mesh.material.uniforms.tint.value.setHex(color,T.LinearSRGBColorSpace);
    mesh.userData.start=quiet?now-1:Math.min(now+.58,Math.max(now,(this.row.at(-1)?.userData.start??-Infinity)+.115));
    mesh.userData.sip=null;
    mesh.userData.quiet=quiet;
    if (place<0) this.overflow(mesh,now,quiet);
    else this.row.push(mesh);
    return recipe;
  }
  overflow(mesh,now,quiet) {
    const d=mesh.userData;
    d.phase=this.throwPhase=(this.throwPhase+2.4)%tau;
    d.aim=Math.sin(d.phase);
    this.aim(d);
    d.credit=this.arena.tapBase()*10;
    if (quiet) {
      this.retire(mesh);
      return;
    }
    // A burst beyond the effect budget shares the next impact. Keep the
    // captured prices together, without allocating a queue of hidden cups.
    const drops=this.flying.filter(m=>m.userData.overflow);
    if (drops.length>=(this.lite?3:impacts)) {
      drops[0].userData.credit+=d.credit;
      d.credit=0;
      return;
    }
    d.sip=now;
    const {size}=this.places[0];
    mesh.scale.set(size,size*mesh.geometry.userData.height,size);
    mesh.rotation.set(0,0,0);
    mesh.material.uniforms.fill.value=1;
    mesh.material.uniforms.airborne.value=true;
    mesh.material.uniforms.wave.value=0;
    this.flying.push(mesh);
  }
  // The back strip is reserved even while empty seats are being refilled.
  aim(d) {
    d.lastAge=-Infinity;
    const f=this.front;
    const z=this.portrait?.409+.006*Math.cos(d.phase):.477+.014*Math.cos(d.phase);
    const x=this.portrait ? Math.sign(d.aim || 1)*(.144+.012*Math.sin(d.phase)) :
      -.145+.01*Math.sin(d.phase)+.008*Math.tanh(d.aim*5);
    d.target=new T.Vector3(x,surface,z);
    if (d.overflow) {
      d.from=d.target.clone();
      d.from.y+=.16*(f.z-z)*f.lens;
    }
  }
  pick(ray) {
    if (!this.root.visible || ray.direction.z>=0) return;
    // Include the narrow stem and the transparent space inside the glass.
    let best=Infinity,action;
    for (const mesh of this.row) {
      if (!mesh.visible) continue;
      const d=(mesh.position.z-ray.origin.z)/ray.direction.z;
      if (d<=0) continue;
      const place=this.places[mesh.userData.place];
      const x=(ray.origin.x+d*ray.direction.x-mesh.position.x)/place.half;
      const y=(ray.origin.y+d*ray.direction.y-mesh.position.y)/place.size-.54;
      const score=x*x+3*y*y;
      if (Math.abs(x)<=1 && Math.abs(y)<=.66 && score<best) {
        best=score;
        action=mesh.userData.action;
      }
    }
    return action;
  }
  sip(key,t) {
    const i=this.row.findIndex(m=>m.userData.action===key);
    if (!this.root.visible || !this.row[i]?.visible) return;
    const [mesh]=this.row.splice(i,1);
    this.flying.push(mesh);
    this.startSip(mesh,t,this.arena.tapBase()*10);
    this.countSips(1);
    return true;
  }
  takeAll(t) {
    if (!this.row.length) return 0;
    const cups=this.row.splice(0);
    this.flying.push(...cups);
    const price=this.arena.tapBase()*10;
    const batch={total:price*cups.length,lead:cups[0]};
    for (const mesh of cups) {
      const d=mesh.userData;
      d.batch=batch;
      d.shatter=mesh===batch.lead;
      // A delayed serving can still have the previous occupant's transform.
      if (!mesh.visible) {
        const {x,y,z,size}=this.places[d.place];
        mesh.position.set(x,y,z);
        mesh.scale.set(size,size*mesh.geometry.userData.height,size);
        mesh.visible=true;
      }
      this.startSip(mesh,t,price);
    }
    // Spread the limited bursts over the actual landings. A fixed stride can
    // pick the same column on every row and leave the opposite side silent.
    const targets=[batch.lead.userData.target];
    while (targets.length<(this.lite || this.portrait?3:impacts)) {
      let next, gap=0;
      for (const {userData:d} of cups) {
        if (d.shatter) continue;
        let nearest=Infinity;
        for (const p of targets) nearest=Math.min(nearest,p.distanceToSquared(d.target));
        if (nearest>gap) { next=d; gap=nearest; }
      }
      if (!next) break;
      next.shatter=true;
      targets.push(next.target);
    }
    return cups.length;
  }
  startSip(mesh,t,price) {
    mesh.material.uniforms.airborne.value=true;
    mesh.material.uniforms.clearance.value=1;
    mesh.userData.credit=price;
    mesh.userData.sip=t;
    mesh.userData.from=mesh.position.clone();
    if (!mesh.userData.batch || mesh.userData.batch.lead===mesh)
      this.sfx?.tavern?.('glassPickup',mesh.userData.from);
    // Keep the bowl on the pickup ray while bringing it towards the player.
    // Vary the arc and the point of impact along the rear of the counter.
    const d=mesh.userData, f=this.front;
    const span=(f.z-d.from.z)*f.lens;
    const x=(d.from.x-f.x)/span, y=(f.y-d.from.y)/span;
    const phase=this.throwPhase=(this.throwPhase+2.4)%tau;
    const handDepth=(f.z-d.from.z)*.83;
    const row=this.places[d.place].row;
    const level=Math.min(y-.035,(this.portrait?.105:.113)-(d.batch?.022:.006)*row);
    d.hand=new T.Vector3(f.x+x*handDepth*f.lens,f.y-level*handDepth*f.lens,f.z-handDepth);
    const side=this.portrait?.038:.072;
    d.aim=x*.68+Math.sin(phase)*side;
    d.phase=phase;
    this.aim(d);
    d.bend=side*Math.cos(phase);
    d.arc=.24+.045*Math.sin(phase)+Math.max(0,d.hand.y-d.target.y);
  }
  countSips(count) {
    // Announcing a step can synchronously serve a new glass into the pool.
    const a=this.arena;
    for (let i=0;i<count;i++) if (a.countRush()) a.announceRush(a.w/2,a.h/2);
  }
  // Consume the pending award before any callbacks or reuse of this pool slot.
  retire(mesh,show=true,impactMs=null) {
    mesh.visible=false;
    const {credit,target,batch}=mesh.userData;
    if (!credit) return;
    mesh.userData.credit=0;
    this.arena.econ.add(credit,'click');
    if (show && (!batch || batch.lead===mesh)) this.onGain?.(batch?.total ?? credit,target,impactMs);
  }
  cancelThrows(show=false) {
    while (this.flying.length) this.retire(this.flying.pop(),show);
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
    burst.geometry.setDrawRange(0,3*Math.min(this.lite?228:480,n*(this.lite?38:80)));
    this.burst=now;
  }
  drink(mesh,elapsed) {
    const {from,hand,target,bend,arc}=mesh.userData, u=mesh.material.uniforms;
    const lift=ease(elapsed/.32), tilt=ease((elapsed-.25)/.26)-ease((elapsed-.57)/.24);
    const flight=Math.min(1,Math.max(0,(elapsed-.9)/.54));
    const curve=flight*(1-flight);
    // Lift clear of neighbouring rims before drawing the glass forward.
    // Cross the printer while high, then descend into the reserved strip.
    mesh.position.lerpVectors(from,hand,lift*lift);
    mesh.position.y=from.y+(hand.y-from.y)*lift;
    mesh.position.lerp(target,flight);
    mesh.position.z-=(hand.z-target.z)*curve*.78;
    mesh.position.x+=(bend+(target.x-hand.x)*.85)*curve;
    mesh.position.y+=arc*curve;
    // Pivot around the bowl. A positive X rotation tips the rim towards us.
    const spin=Math.min(1,flight/.87);
    mesh.rotation.set(tilt*1.16-spin*tau,0,bend*spin*(1-spin)*12);
    const pivot=mesh.scale.y*.46;
    mesh.position.y+=pivot;
    mesh.translateY(-pivot);
    u.wave.value=0;
    u.fill.value=1-ease((elapsed-.23)/.32);
  }
  update(t,visible,quiet,log=false) {
    if (this.log!==log) this.layout(log);
    this.root.visible=visible;
    if (!visible || quiet) this.cancelThrows(visible);
    const age=t-this.burst;
    this.spray.visible=age<1.85 && !quiet;
    if (this.spray.visible) this.spray.material.uniforms.age.value=age;
    for (let i=this.flying.length-1;i>=0;i--) {
      const mesh=this.flying[i],d=mesh.userData;
      const elapsed=t-d.sip;
      const duration=d.overflow?.47:1.46;
      // Keep a contact frame even when a slow frame steps across the landing.
      const contact=duration-.02;
      if (elapsed<duration || (d.lastAge<contact && elapsed-d.lastAge<.2)) {
        d.lastAge=elapsed;
        if (d.overflow) {
          mesh.visible=true;
          mesh.position.lerpVectors(d.from,d.target,Math.min(1,elapsed/contact)**2);
        } else this.drink(mesh,elapsed);
        continue;
      }
      this.flying.splice(i,1);
      const impact=elapsed<duration+.32;
      this.retire(mesh,true,impact?t*1000:null);
      const lead=!d.batch || d.batch.lead===mesh;
      if (impact && (lead || d.shatter)) {
        const slot=this.nextImpact++%impacts;
        this.impacts[slot]=t;
        this.shards.material.uniforms.origins.value[slot].copy(d.target);
        if (lead) this.sfx?.tavern?.('glass',d.target);
      }
    }
    const letter=this.letter?.value && this.seal?.value;
    for (const mesh of this.row) {
      const d=mesh.userData;
      const age=quiet || d.quiet?1:t-d.start;
      mesh.visible=age>=0;
      if (!mesh.visible) continue;
      const u=mesh.material.uniforms;
      const place=this.places[d.place];
      if (d.settled!==place) {
        const {x,y,z,size,row}=place;
        if (age>=1) d.settled=place;
        const sliding=!row && d.slide;
        const slide=sliding?Math.pow(Math.max(0,1-age/.68),2):0;
        const drop=!sliding?Math.max(0,1-age/.36):0;
        const bounce=!sliding && age>.36 && age<.52?.012*Math.sin((age-.36)*Math.PI/.16):0;
        const ceiling=this.front.y+(.045*(this.front.z-z)*this.front.lens-size*1.12);
        mesh.position.set(x+(this.left-x)*slide,y+Math.max(0,ceiling-y)*drop*drop+bounce,z);
        mesh.rotation.set(0,0,0);
        mesh.scale.set(size,size*mesh.geometry.userData.height,size);
        u.fill.value=1;
        u.airborne.value=mesh.position.y>y;
        u.wave.value=age>=1?0:.28*Math.sin(21*age)*Math.exp(-3.6*age);
      }
      u.clearance.value=letter ? letterClearance(this.front,letter,mesh) : 1;
      mesh.visible=u.clearance.value>.01;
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
