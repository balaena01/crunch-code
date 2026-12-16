// TAP is a salvaged desk bell. The same Arena instance owns the rush clock,
// hit tests, hold timings and payouts that the regular display uses.
import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { fmtBig } from '../theme.js';
import { RUSH, RUSH_WINDOW } from '../arena-common.js';
import { Piece, Objects3D, gold, brass, iron, rubber, teal, cream, ice, flat, words, inscription } from './game-parts.js';
import { label } from './game-controls.js';
import { bell, ease } from './motion.js';

const tau=Math.PI*2;
const enamel=[0x13565a,.32,.58];
const dark=[0x172022,.33,.51];

function housing() {
  const b=new Piece();
  b.box([0,.008,0],[.278,.016,.306],rubber);
  b.box([0,.017,0],[.274,.008,.302],brass);
  b.box([0,.023,0],[.269,.009,.297],dark);
  for (const sign of [-1,1]) {
    b.box([sign*.133,.027,0],[.004,.005,.276],brass);
    b.box([sign*.12,.073,-.119],[.015,.102,.019],iron,[-.24,0,0]);
    b.box([sign*.12,.034,-.111],[.022,.012,.027],brass);
    b.round([sign*.12,.101,-.124],.011,.019,brass,[0,0,Math.PI/2]);
    for (let i=-4;i<=4;i++) {
      b.box([sign*.122,.028,i*.015],[.011,.0011,.006],rubber,[0,sign*.35,0]);
      b.box([sign*.122,.0287,i*.015+.002],[.011,.001,.0014],brass,[0,sign*.35,0]);
    }
    for (const z of [-.103,.103]) {
      b.round([sign*.123,.028,z],.005,.004,brass);
      b.box([sign*.123,.03,z],[.007,.001,.0015],rubber,[0,-.34,0]);
    }
  }
  b.box([0,.121,-.119],[.276,.066,.023],brass,[-.67,0,0]);
  b.box([0,.124,-.116],[.272,.063,.022],rubber,[-.67,0,0]);
  b.box([0,.044,.129],[.26,.052,.018],brass,[-1.06,0,0]);
  b.box([0,.046,.131],[.256,.049,.018],rubber,[-1.06,0,0]);
  b.round([0,.03,0],.115,.009,brass);
  b.round([0,.036,0],.112,.009,rubber);
  for (let i=0;i<48;i++) {
    const a=tau*i/48;
    b.box([.103*Math.cos(a),.041,.103*Math.sin(a)],
      [i%4 ? .006:.012,.0018,.002],i%4?brass:gold,[0,-a,0]);
  }
  b.ring([0,.042,0],.09,.002,brass,flat);
  b.round([0,.045,0],.075,.016,iron);
  b.ring([0,.052,0],.071,.003,teal,flat);
  b.round([0,.059,0],.069,.014,enamel,[],.065);
  for (let i=0;i<12;i++) {
    const a=tau*(i+.5)/12;
    const x=.082*Math.sin(a), z=.082*Math.cos(a);
    b.put(new T.CylinderGeometry(.0036,.004,.0028,6),[x,.0415,z],brass);
    b.box([x,.043,z],[.004,.0007,.0012],rubber,[0,a+.29,0]);
  }
  return b;
}

function cap() {
  const p=new Piece();
  const profile=[[.068,0],[.071,.002],[.071,.006],[.064,.01],[.062,.016],[.059,.022],
    [.053,.028],[.046,.032],[.032,.035],[.031,.041],[.039,.044],[.039,.048],[.036,.051],[0,.051]];
  p.put(new T.LatheGeometry(profile.map(([r,y])=>new T.Vector2(r,y)),56),[0,0,0],[0xffba55,.23,.91]);
  p.ring([0,.007,0],.068,.0026,brass,flat);
  p.ring([0,.011,0],.0636,.0009,dark,flat);
  p.ring([0,.031,0],.048,.0013,brass,flat);
  for (let i=0;i<32;i++) {
    const a=tau*i/32;
    p.box([.039*Math.sin(a),.046,.039*Math.cos(a)],[.0016,.004,.0012],iron,[0,a,0]);
  }
  p.ring([0,.037,0],.032,.003,teal,flat);
  p.round([0,.051,0],.037,.004,iron);
  p.ring([0,.054,0],.034,.0013,gold,flat);
  p.print(new T.CircleGeometry(.032,52),[0,.054,0],flat,{w:160,h:160,draw(ctx,w,h) {
    const fill=ctx.createRadialGradient(82,70,5,80,80,86);
    fill.addColorStop(0,'#22646a'); fill.addColorStop(1,'#081920');
    ctx.fillStyle=fill; ctx.fillRect(0,0,w,h);
    words(ctx,label('tap'),80,77,55,'#bcffff',123,900);
    for (const y of [33,122]) {
      ctx.fillStyle=cream;
      ctx.fillRect(58,y,44,3);
    }
  }},.66);
  return p;
}

function position(kit) {
  kit.group.position.set(bell.x,bell.y,bell.z);
  kit.group.scale.setScalar(bell.scale);
}

// A hit on an illuminated stud is translated back to that object's position
// in the ongoing scene. Keep the number of selectable objects bounded.
export function targets(a) {
  const points=[];
  const add=(key,at,star)=>{ if (points.length<8) points.push({key,at,star}); };
  const nodes=list=>list?.slice(0,8).forEach(n=>add('node',()=>n));
  if (a.scene==='think') {
    for (const n of a.th?.nodes.slice(0,8)||[]) add('node',()=>({x:n.sx,y:n.sy}),n);
  } else if (a.scene==='workflow') nodes(a.wf?.minions);
  else if (a.scene==='party' && a.pm) {
    if (a.pm.stage==='plan' || a.pm.stage==='deal') nodes(a.pm.runes);
    if (a.pm.stage==='field') {
      for (const orb of a.pm.orbs||[]) add('orb',()=>orb);
      for (const lane of a.pmLanes()) {
        if (a.pmLive(lane)) add('lane',()=>a.pmMonPos(lane));
        if (lane.hero && !['ko','gone'].includes(lane.hero.state)) add('ally',()=>a.pmHeroCenter(lane));
      }
    }
  } else if (a.scene==='swarm' && a.swarmBoard) {
    const board=a.swarmBoard;
    for (const orb of board.orbs) add('orb',()=>orb);
    for (const agent of board.agents.values()) add('ally',()=>board.agentPos(agent));
  }
  return points;
}

function arc(kit,r,w,material,depth) {
  const p=new Piece();
  p.put(new T.RingGeometry(r-w,r,128),[0,0,0],material,flat);
  const obj=kit.add(p,[0,depth,0]);
  return (centre,angle)=>{
    obj.rotation.y=-centre-angle/2;
    obj.geometry.setDrawRange(0,6*Math.round(128*angle/tau));
  };
}

// Each stud has an embossed symbol. Target type stays readable without
// colour. The controller limits the number of contacts to eight.
function stud(key) {
  const p=new Piece();
  const color=key==='orb'?gold:key==='lane'?[0xff4823,0,0,1.8]:teal;
  p.round([0,0,0],.021,.015,brass);
  p.round([0,.008,0],.018,.005,iron);
  p.ring([0,.011,0],.018,.0011,color,flat);
  if (key==='orb') {
    p.put(new T.SphereGeometry(.011,16,10),[0,.01,0],[0xffbe47,.19,.79]);
  } else if (key==='ally') {
    p.box([0,.012,0],[.026,.003,.007],color);
    p.box([0,.012,0],[.007,.0035,.026],color);
  } else {
    const star=new T.Shape();
    const n=key==='lane'?4:10;
    for (let j=0;j<n;j++) {
      const a=Math.PI/2+tau*j/n;
      const radius=j%2 && n>4 ? .0064 : .0145;
      star[j?'lineTo':'moveTo'](radius*Math.cos(a),radius*Math.sin(a));
    }
    const shape=new T.ExtrudeGeometry(star,{depth:.003,bevelEnabled:false});
    p.put(shape,[0,.011,0],color,flat);
  }
  return p;
}

// A dial mounted just inside the window. Render the face in a single
// moving pass so the needle never invalidates the room's light buffer.
function castDial(parent,uniforms) {
  const angles=new T.Vector4();
  const mesh=new T.Mesh(new T.PlaneGeometry(3.8,2),new T.ShaderMaterial({
    uniforms:{...uniforms,angles:{value:angles}},
    vertexShader:`
      varying vec2 point;
      void main(){
        point=position.xy;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform vec4 angles;
      uniform highp sampler2D distanceBuffer;
      uniform vec2 depthStep;
      varying vec2 point;
      void main(){
        if(gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000004) discard;
        vec2 q=abs(point);
        float r=length(q);
        vec3 cyan=vec3(.35,1.,1.);
        vec3 gold=vec3(1.,.84,.26);
        if(r>1.){
          float bar=(q.x-1.13)/.21;
          if(bar<-.23 || bar>3.23 || abs(bar-floor(bar+.5))>.23 || q.y>.42-.07*bar) discard;
          gl_FragColor=vec4(mix(cyan,vec3(1.),.74-.63*abs(bar-floor(bar+.5))*4.),1.);
          return;
        }
        float a=atan(-point.y,point.x);
        float d=abs(mod(a-angles.y+3.141593,6.283185)-3.141593);
        vec3 c=vec3(.018,.074,.098)+.085*q.y+.066*smoothstep(.74,.88,r);
        if(r>.89) c=mix(vec3(.26,.12,.04),gold,.43+.33*sin(2.*a)+.22*cos(104.*r));
        else if(r>.51 && d<angles.z*.5) c=d<angles.w*.5 ? gold : vec3(1.,.35,.035);
        else if(r>.78 && cos(32.*a)>.82) c=vec3(.48,.72,.74);
        vec2 n=vec2(cos(angles.x),-sin(angles.x));
        float line=abs(dot(point,vec2(-n.y,n.x)));
        if(dot(point,n)>-.2 && r<.95) c=mix(c,cyan,1.-smoothstep(.032,.061,line));
        if(r<.145) c=r<.084 ? vec3(1.) : gold;
        gl_FragColor=vec4(c,1.);
      }`,
  }));
  mesh.visible=false;
  parent.add(mesh);
  return mesh;
}

export class CounterBell {
  constructor({scene,moving,uniforms,defines,arena,button,canvas,pick,clear,signal,redraw,guide,onStrike,drinks}) {
    Object.assign(this,{arena,button,canvas,clear,redraw,guide,onStrike,drinks});
    this.kit=new Objects3D(scene,uniforms,{...defines,COUNTERTOP:1},768,256);
    this.group=this.kit.group;
    position(this.kit);
    const b=housing();
    this.title=[label('rush')];
    this.meter=inscription(.261,.055,this.title,{color:ice});
    b.face([0,.132,-.106],.261,.055,[-.67,0,0],this.meter,.9);
    b.face([0,.056,.137],.248,.043,[-1.06,0,0],inscription(.248,.043,[label('tapHint')]),.8);
    this.kit.add(b);
    this.top=this.kit.add(cap(),[0,.064,0]);
    this.charge=arc(this.kit,.118,.009,teal,.048);
    this.kit.finish();
    for (const mesh of this.group.children) mesh.userData.action='tap';
    this.rack=new Objects3D(scene,uniforms,defines,512,128);
    this.rack.group.rotation.x=1.19;
    this.dial=castDial(moving,uniforms);
    this.keys=document.createElement('div');
    this.keys.id='ult-studs';
    document.body.appendChild(this.keys);
    this.badge=document.createElement('output');
    this.badge.className='ult-rush';
    this.combo=document.createElement('b');
    this.badge.hidden=true;
    button.appendChild(this.badge);
    this.last=-Infinity;
    this.down=-1000;
    this.id=null;
    this.disabled=true;
    this.pressed=null;
    const start=e=>{
      if (e.button!==0 || !e.isPrimary || this.disabled || !this.clear() || this.held) return;
      const name=e.currentTarget===button?'tap':pick(e);
      // Keep a draft's caret in place when ringing from the desktop log.
      if ((e.currentTarget===button || name==='hostTap') && document.activeElement?.id==='input') e.preventDefault();
      if (name!=='tap' && !name?.startsWith('pin-')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      this.id=e.pointerId;
      this.strike(name,null,e.currentTarget===button);
    };
    const wheel=e=>{
      if (this.disabled || !this.clear() || e.ctrlKey) return;
      const a=this.arena;
      if (!a.raidAlive() && !a.pmFighting()) return;
      const item=e.currentTarget===button?'tap':pick(e);
      if (item!=='tap' && !item?.startsWith('pin-')) return;
      e.preventDefault();
      if (a.t-(a.lastWheel||0)<.04) return;
      a.lastWheel=a.t;
      a.wheelAttack(a.h*(e.clientY-canvas.getBoundingClientRect().top)/canvas.clientHeight);
    };
    button.addEventListener('keydown',e=>{
      if (e.repeat && (e.key==='Enter' || e.key===' ')) e.preventDefault();
    },{signal});
    for (const el of [button,canvas]) {
      el.addEventListener('pointerdown',start,{signal});
      el.addEventListener('wheel',wheel,{passive:false,signal});
      for (const event of ['pointerup','pointercancel','lostpointercapture']) {
        el.addEventListener(event,e=>{if (e.pointerId===this.id) this.release();},{signal});
      }
    }
    window.addEventListener('blur',()=>this.release(),{signal});
    document.addEventListener('visibilitychange',()=>this.release(),{signal});
    this.keys.addEventListener('focusin',e=>this.highlight(e.target.dataset.pin),{signal});
    this.keys.addEventListener('focusout',()=>this.highlight(null),{signal});
  }
  get held() { return this.id!==null; }
  release() {
    if (!this.held) return;
    this.id=null;
    this.arena.cancelHold();
    this.button.removeAttribute('data-held');
    this.redraw();
  }
  strike(key='tap',contact=null,fromButton=false) {
    if (this.disabled || !this.clear() || (contact && this.held)) return;
    const a=this.arena;
    const pin=key!=='tap'?targets(a)[Number(key.slice(4))]:null;
    const p=key==='tap'?{x:a.w/2,y:a.h/2}:pin?.at();
    if (!p || !Number.isFinite(p.x+p.y)) return;
    this.down=performance.now();
    this.pressed=key;
    if (this.held) this.button.setAttribute('data-held','');
    const bounds=a.c.getBoundingClientRect();
    // Reserve the old rack before a.click can serve a new RUSH glass.
    const count=fromButton ? this.drinks.takeAll(this.down/1000) : 0;
    const reward=this.batchReward=count ? [] : null;
    // Only attach an immediate payout to the touch. Delayed loot belongs
    // on the bell meter and must never reuse a stale pointer position.
    this.contact=contact;
    this.striking=true;
    try {
      a.click({clientX:bounds.left+p.x,clientY:bounds.top+p.y},false,pin?.star);
    } finally {
      this.contact=null;
      this.striking=false;
      this.batchReward=null;
      if (!this.held) a.cancelHold();
    }
    if (count) {
      this.drinks.countSips(count);
      this.showRush(...reward);
    }
    this.redraw();
  }
  reward(amount,crit) {
    const a=this.arena;
    const active=a.t-a.rush.at<RUSH_WINDOW;
    const plus='+'+fmtBig(amount)+' Cr'+(crit?' ★':'');
    if (this.striking && amount>0) this.onStrike(!!this.contact,crit,active?a.rush.stage:0);
    if (this.contact) {
      if (!this.gain) {
        this.gain=document.createElement('span');
        this.gain.className='ult-gain';
        this.gain.setAttribute('aria-hidden','true');
        this.button.closest('#ult-ui').appendChild(this.gain);
      }
      const gain=this.gain;
      gain.textContent=plus;
      gain.toggleAttribute('data-crit',!!crit);
      const margin=Math.min(innerWidth/2,Math.ceil(gain.offsetWidth*.55)+7);
      gain.style.left=Math.max(margin,Math.min(innerWidth-margin,this.contact.clientX))+'px';
      gain.style.top=Math.max(72,this.contact.clientY)+'px';
      gain.getAnimations().forEach(a=>a.cancel());
      gain.animate([{opacity:1,transform:'translate(-50%,calc(-100% - 6px)) scale(.8)'},
        {opacity:1,transform:'translate(-50%,calc(-100% - 20px)) scale(1.08)',offset:.16},
        {opacity:1,transform:'translate(-50%,calc(-100% - 30px))',offset:.62},
        {opacity:0,transform:'translate(-50%,calc(-100% - 57px))'}],{duration:750,easing:'ease-out'});
    }
    if (this.batchReward) this.batchReward.push(plus,crit);
    else this.showRush(plus,crit);
  }
  showRush(plus='',crit=false) {
    const a=this.arena;
    this.last=performance.now();
    const active=a.t-a.rush.at<RUSH_WINDOW;
    const rate=RUSH[active?a.rush.stage:0].mult;
    this.badge.textContent=plus;
    if (active) {
      this.combo.textContent=' '+t('arena.rush.hits',{n:a.rush.n})+'  ×'+rate;
      this.badge.append(this.combo);
    }
    this.badge.hidden=false;
    this.badge.toggleAttribute('data-crit',!!crit);
    this.badge.getAnimations().forEach(animation=>animation.cancel());
    this.badge.animate([{transform:'translateY(5px)'},{transform:'translateY(0)'}],{duration:160,easing:'ease-out'});
    this.title[0]=plus ? plus+'   ×'+rate : this.combo.textContent.trim();
    this.kit.repaint(this.meter);
    this.redraw();
  }
  // Project the physical contacts for keyboard focus. The hidden buttons
  // never intercept the ray that selects an object on the bar.
  project(camera) {
    const p=new T.Vector3();
    for (const obj of this.rack.targets) {
      p.set(0,.014,0).applyMatrix4(obj.matrixWorld).project(camera);
      const b=obj.userData.button;
      b.style.left=(p.x*.5+.5)*100+'%';
      b.style.top=(.5-p.y*.5)*100+'%';
    }
  }
  highlight(key) {
    if (!this.hover && !key?.startsWith('pin-')) return;
    const contact=this.rack.targets.find(target=>target.userData.action===key);
    if (contact!==this.hover) {
      this.hover=contact;
      this.rack.highlight(contact);
      this.redraw();
    }
  }
  resize(front,width,height,portrait) {
    this.portrait=portrait;
    // Keep the rail just in front of the bell and printer. The shortest
    // screens use the near lip of the counter so fingers still fit.
    const px=height/front.lens;
    const pitch=Math.min((width-16)/8,Math.max(39,Math.min(56,px*.046)));
    const scale=pitch/(px*.052);
    const y=.866+.033*scale;
    const target=portrait?height-Math.max(82,.126*height):height*.885;
    const z=front.z-(front.y-y)*px/(target-height*.5);
    this.rack.group.position.set(0,y,Math.max(.89,Math.min(1.025,z)));
    this.rack.group.scale.setScalar(scale);
    this.projectNext=true;
  }
  rebuild(pins) {
    const kit=this.rack;
    kit.reset();
    const focused=document.activeElement?.dataset.pin;
    this.keys.replaceChildren();
    this.hover=null;
    const count=pins.length;
    if (!count) return;
    const w=count*.052;
    const box=new Piece();
    box.box([0,-.009,0],[w+.012,.026,.06],brass);
    box.box([0,.001,0],[w+.008,.009,.056],rubber);
    box.box([0,-.016,.023],[w,.046,.007],iron);
    kit.add(box);
    for (const [i,{key}] of pins.entries()) {
      const id='pin-'+i, button=document.createElement('button');
      button.type='button';
      button.dataset.pin=id;
      button.textContent=label(key)+' '+(i+1);
      button.addEventListener('click',()=>this.strike(id));
      this.keys.appendChild(button);
      kit.add(stud(key),[(i-(count-1)/2)*.052,.006,0],[],{action:id,button});
      if (focused===id) button.focus({preventScroll:true});
    }
    kit.finish();
    this.projectNext=true;
  }
  animate(ms,available,front,log=false) {
    if (this.held && (!available || !this.clear())) this.release();
    if (!available && this.gain) {
      this.gain.remove();
      this.gain=null;
    }
    this.disabled=!available;
    const a=this.arena;
    // Turning a little can hide the shortcuts, but the physical bell
    // can still be struck for as long as it is in view.
    const cast=(front || log) && a.scene==='tool' && a.focusCast();
    a.tapVisible=(front || !!cast) && (!(a.wf || a.pm || a.swarmBoard) || this.clear());
    const pins=front?targets(a):[];
    const tags=pins.map(p=>p.key).join();
    const hold=front && a.tapHint().hold;
    const cue=cast ? 'tapCast' : pins.length ? (hold ? 'tapBoth' : 'tapPins') :
      hold ? 'tapHold' : front && (a.scene==='write' || a.scene==='think') ? 'tapHow' : '';
    if (cue!==this.cue) {
      this.cue=cue;
      this.guide(cue);
    }
    let moving=false;
    if (tags!==this.tags) {
      this.tags=tags;
      this.rebuild(pins);
      this.button.toggleAttribute('data-rail',!!tags);
      this.rack.group.visible=!!tags;
      moving=true;
    }
    this.dial.visible=!!cast;
    if (cast) {
      const high=!log && this.portrait;
      this.dial.position.set(high?-.29:log?-.5:-.66,high?2.09:1.49,-1.52);
      this.dial.scale.setScalar(high?.106:log?.114:.136);
      this.dial.material.uniforms.angles.value.set(cast.needle,cast.zone.a,cast.zone.w,cast.zone.core);
    }
    const since=ms-this.last;
    if (!this.badge.hidden && (since>=RUSH_WINDOW*1000 || !available)) {
      this.badge.hidden=true;
      this.title[0]=label('rush');
      this.kit.repaint(this.meter);
      moving=true;
    }
    const time=Math.max(0,ms-this.down);
    const depth=this.held?1:1-ease(time/190);
    const charge=this.badge.hidden?0:Math.max(0,1-since/(RUSH_WINDOW*1000));
    const top=.064-.013*depth+.002*Math.sin(Math.min(time,190)*.059)*depth;
    if (Number.isFinite(top) && this.top.position.y!==top) {
      this.top.position.y=top;
      for (const obj of this.rack.targets) obj.position.y=obj.userData.action===this.pressed ? .006-.006*depth:.006;
      moving=true;
    }
    this.charge(-Math.PI/2,tau*charge);
    return moving || charge>0;
  }
  dispose() {
    this.release();
    this.arena.tapVisible=false;
    this.keys.remove();
    this.gain?.remove();
    this.badge.remove();
    this.button.removeAttribute('data-rail');
    this.kit.dispose();
    this.dial.removeFromParent();
    this.dial.geometry.dispose();
    this.dial.material.dispose();
    this.rack.dispose();
  }
}
