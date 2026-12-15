// Printing is confined to the surfaces of individual objects. Occlusion,
// perspective, lighting, picking and movement all use the room's coordinates.
import * as T from '../../vendor/three/three.module.min.js';
import { Parts } from './furniture.js';
import { lighting, exposure } from './shaders.js';
import { shadowCode } from './game-shadows.js';
import { machineFinish } from './machine-finish.js';

export const brass = [0xd99a4f,.29,.74], iron = [0x293239,.36,.55], rubber = [0x100f17,.59,.05];
export const gold = [0xffb642,0,0,2.4], teal = [0x23dee1,0,0,1.85], red = [0xd43325,0,0,2.25];
export const flat = [-Math.PI/2,0,0], upright = [Math.PI/2,0,0];
export const cream = '#ffe6ae', ice = '#83fff1', rose = '#ff9180';

const vertex = /* glsl */ `
attribute vec3 albedo;
attribute vec3 finish;
attribute float control;
uniform float highlight;
#ifdef COUNTERTOP
varying vec3 part;
#endif
varying vec3 N;
varying vec3 world;
varying vec2 tex;
varying vec3 pigment;
varying vec3 prop;
varying float focusLight;
void main() {
  vec4 p = modelMatrix*vec4(position,1.);
  #ifdef COUNTERTOP
    part=position;
  #endif
  N = mat3(modelMatrix)*normal;
  world = p.xyz;
  tex = uv;
  prop = finish;
  pigment = albedo;
  focusLight = float(abs(control-highlight)<.1);
  gl_Position = projectionMatrix*viewMatrix*p;
}
`;

const fragment = lighting + shadowCode + exposure + /* glsl */ `
#ifdef VINYL
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
uniform vec2 spindle;
uniform vec3 stylus;
#endif
uniform sampler2D prints;
#ifdef BOARD_SLIPS
uniform vec2 boardBounds;
#endif
uniform sampler2D salvaged;
#ifdef COUNTERTOP
varying vec3 part;
uniform sampler2D walnut;
${machineFinish}
#endif
varying vec3 N;
varying vec3 pigment;
varying vec3 prop;
varying float focusLight;
void main() {
  #ifdef BOARD_SLIPS
    if (abs(world.y-boardBounds.x)>boardBounds.y) discard;
  #endif
  #ifdef VINYL
    if (gl_FragCoord.z > texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000004) discard;
  #endif
  vec3 n = normalize(N);
  vec3 v = normalize(cameraPosition-world);
  float rough = prop.x, metal = prop.y, kind = prop.z;
  vec3 base = pigment;
  if (kind<-.5) {
    // Keep thin ink strokes on the west wall legible from the counter.
    // The full-screen edge filter still smooths the edges of the sheets.
    float bias=world.x < -3. ? -.55 : 0.;
    base=linearRGB(texture2D(prints,tex,bias).rgb);
  }
  #ifdef COUNTERTOP
  if (kind==.25) {
    vec2 grain=vec2(part.x+part.z,part.y)*vec2(1.87,5.4)+vec2(.5,.31);
    base=linearRGB(texture2D(walnut,grain).rgb)*vec3(1.74,1.48,1.19);
  } else if (kind==0. && metal>.1) {
    wornMetal(part,world,n,base,rough,metal);
  }
  #else
  if (kind==0. && metal>.1) {
    vec2 q=abs(n.x)>.6 ? world.zy : abs(n.y)>.6 ? world.xz : world.xy;
    vec2 st=abs(mod(q*1.89+1.,2.)-1.);
    vec3 oxide=texture2D(salvaged,st*.47+.015).rgb;
    float speck=noise(q*480.);
    base *= .51+oxide*1.02+.17*speck;
    rough=clamp(rough+.24*(.5-oxide.r),.16,.82);
  }
  #endif
  vec3 c;
  if (kind>.5) {
    c = base*kind;
  } else {
    float nv = max(0.,dot(n,v));
    vec3 r = reflect(-v,n);
    vec3 gi = bounce(world+n*.08);
    c = base*(vec3(.15,.146,.167)+2.1*gi);
    if (world.x>2.) {
      vec3 right = vec3(2.58,1.25,2.81);
      vec3 left = vec3(2.53,1.62,1.57);
      c += brdf(right-world,vec3(1.6,.39,.09),v,n,base,rough,metal,0.);
      c += brdf(left-world,vec3(1.14,.66,.45),v,n,base,rough,metal,0.);
      c += brdf(vec3(2.45,2.34,2.2)-world,vec3(1.37,.58,.16),v,n,base,rough,metal,0.);
      c += base*vec3(.22,.173,.16)*max(0.,-n.x);
    } else {
      c += brdf(leftPendant-world,warm*.73,v,n,base,rough,metal,0.);
      c += brdf(fillPos-world,fillPower*.54,v,n,base,rough,metal,0.);
      c += brdf(keyPos-world,keyPower*.57,v,n,base,rough,metal,0.);
    }
    // Brass catches the long rail lights. Printed inks have a wider lobe.
    float strip = smoothstep(.93,.997,abs(r.x))+.76*smoothstep(.925,.996,abs(r.y));
    c += (vec3(.076)+.53*strip)*mix(vec3(.1),base,metal)*(1.-rough);
    c += (.03+.27*metal)*vec3(1.,.77,.41)*pow(1.-nv,4.);
    #ifdef COUNTERTOP
      if (metal>.35) {
        // Warm filaments overhead and the cold edge of the bar behind it.
        vec3 env=textureLod(wall,vec2(.5)+vec2(.485,.46)*r.xy,1.+rough*4.).rgb;
        vec3 band=vec3(.036,.29,.32)*smoothstep(.81,.995,-r.z);
        band+=vec3(1.,.51,.22)*smoothstep(.86,.998,dot(r,vec3(.41,.79,.45)));
        c+=(env*env*.74+band)*metal*(1.-rough)*(.26+base);
      }
    #endif
    c *= 1.-.62*occlusion(world,n);
    if (kind<-.5) c=mix(c,base*1.15,clamp(-kind-.9,.0,.92));
  }
  // On the dispatch wall only the fasteners and rim catch a focus light.
  // Keep dark ink dark on the actual paper, including the smallest labels.
  if (world.x < -3.) c += focusLight*(kind<-.5 ? c*vec3(.06,.12,.13) : vec3(.06,.75,.72));
  else c += focusLight*(vec3(.04,.19,.19)+c*.32);
  c += scatter(world);
  #ifdef VINYL
    // The printed label turns with the disc. Reflections in the grooves
    // stay aligned with the lamps as the camera leans over the counter.
    if (kind<-.5) {
      vec2 ray=world.xz-spindle;
      float radius=length(ray);
      float streak=abs(dot(ray/max(.001,radius),normalize(vec2(.84,.52)+v.xz*.61)));
      float grooves=1.-smoothstep(.0003,.0012,fwidth(radius));
      float bands=.57+grooves*(.26*sin(radius*3680.)+.12*cos(radius*2300.));
      float blue=abs(dot(ray/max(.001,radius),normalize(vec2(-.81,.57)+v.xz*.71)));
      c+=(vec3(.159,.19,.24)*pow(streak,23.)+vec3(.55,.31,.136)*pow(streak,158.)
        +vec3(.055,.138,.168)*pow(blue,64.))*bands*smoothstep(.045,.049,radius);
      // The arm casts a soft shadow over the record even while seeking.
      vec2 start=vec2(.192,-.105), axis=stylus.xy-start;
      float along=clamp(dot(ray-start,axis)/dot(axis,axis),0.,1.);
      float d=length(ray-start-axis*along+vec2(.005,.003));
      float size=mix(.012,.027,smoothstep(.82,.96,along));
      c*=1.-(.23+.35*stylus.z)*(1.-smoothstep(size*.14,size+.01,d));
    }
    c=expose(c);
  #elif !defined(FLOAT_LIGHT)
    c=sqrt(max(c,vec3(0.)))*.5;
  #endif
  gl_FragColor=vec4(c,1.);
}
`;

// Use the same display face as the 2D counter on short arcade labels.
// Reserve the UI font for longer instructions and session text.
const gameFont='"DotGothic16", "MS Gothic", monospace';
export const loadGameFont=()=>document.fonts.load('700 32px '+gameFont,'+123,456 Cr ×★ DOUBLE UP HOLD’EM SHIP IT TAP').catch(()=>{});
export function words(ctx,s,x,y,h,color=cream,max=Infinity,weight=750) {
  const text=String(s);
  const arcade=text.length<=32 && /^[A-Za-z0-9×★+.,% /’'!?·:–-]+$/.test(text);
  const font = height => weight+' '+height+'px '+(arcade?gameFont:'system-ui, "Yu Gothic UI", sans-serif');
  if (arcade) h*=1.06;
  ctx.font = font(h);
  const width=ctx.measureText(text).width;
  // Keep lettering recognisable on the narrower phone-size plaques.
  if (width>max) ctx.font=font(h*Math.max(.64,Math.min(1,1.12*max/width)));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text,x,y,Math.min(max,8192));
}

export function wrap(ctx,s,size,width) {
  ctx.font = '700 '+size+'px system-ui, "Yu Gothic UI", sans-serif';
  const lines=[];
  let part='';
  for (const ch of String(s).match(/[A-Za-z0-9.,%+-]+|./gu) || []) {
    if (part && ctx.measureText(part+ch).width>width) {
      lines.push(part.trim());
      part='';
    }
    part+=ch;
  }
  if (part) lines.push(part.trim());
  return lines;
}

// The same lettering can be enamel, a mechanical counter or backlit glass.
export function inscription(w,h,lines,{bg='#07171b',color=cream,edge='',scale=1}={}) {
  return {
    w:Math.min(920,Math.max(96,Math.round(104*w/h))),h:104,
    draw(ctx,W,H) {
      ctx.fillStyle=bg;
      ctx.fillRect(0,0,W,H);
      if (edge) {
        ctx.strokeStyle=edge;
        ctx.lineWidth=3;
        ctx.strokeRect(5,5,W-10,H-10);
      }
      const span=H*w/h;
      ctx.scale(W/span,1);
      let print=lines;
      if (lines.length===1 && w/h>3) {
        const [s,ink,size=1]=Array.isArray(lines[0])?lines[0]:[lines[0]];
        const px=H*.31*scale*size;
        let rows=wrap(ctx,s,px,span*.915);
        if (rows.length>1) {
          // Balance the lines so a final character or word is not stranded.
          const half=ctx.measureText(s).width/rows.length;
          const even=wrap(ctx,s,px,half+px*.85);
          if (even.length===rows.length) rows=even;
        }
        if (rows.length>1) print=rows.map(row=>[row,ink,size]);
      }
      const gap=H/(print.length+.22);
      const px=gap*.84*scale;
      print.forEach((line,i)=>{
        const [s,ink=color,size=1]=Array.isArray(line)?line:[line];
        words(ctx,s,span*.5,H*.5+gap*(i-(print.length-1)/2)-px*.045,px*size,ink,span*.93);
      });
    }
  };
}

function rectangle(w,h,r) {
  if (!r) return new T.PlaneGeometry(w,h);
  const x=w/2,y=h/2;
  const path=new T.Shape();
  path.moveTo(-x+r,-y);
  path.lineTo(x-r,-y); path.quadraticCurveTo(x,-y,x,-y+r);
  path.lineTo(x,y-r); path.quadraticCurveTo(x,y,x-r,y);
  path.lineTo(-x+r,y); path.quadraticCurveTo(-x,y,-x,y-r);
  path.lineTo(-x,-y+r); path.quadraticCurveTo(-x,-y,-x+r,-y);
  const geo=new T.ShapeGeometry(path,4);
  const {position,uv}=geo.attributes;
  for (let i=0;i<uv.count;i++) uv.setXY(i,position.getX(i)/w+.5,position.getY(i)/h+.5);
  return geo;
}

export class Piece extends Parts {
  constructor() {
    super();
    this.prints=[];
  }
  print(g,pos,rot,art,light=.4) {
    const start=this.uvs.length/2;
    this.put(g,pos,[0xffffff,.63,0,-1-light],rot);
    this.prints.push({start,end:this.uvs.length/2,art});
  }
  face(pos,w,h,rot,art,light=.4,radius=0) {
    this.print(rectangle(w,h,radius),pos,rot,art,light);
  }
  ring(pos,r,t,mat,rot) {
    this.put(new T.TorusGeometry(r,t,6,36),pos,mat,rot);
  }
}

// Pack only visible markings. The page is reused for each deal. The turns of
// the reels, flight of the cards and hover do not need any texture uploads.
function pack(entries,width,height) {
  const items = [...entries].sort((a,b)=>b.h-a.h);
  let scale=1;
  for (;;) {
    let x=0,y=0,row=0;
    const boxes=new Map();
    for (const art of items) {
      const w=Math.ceil(art.w*scale),h=Math.ceil(art.h*scale);
      if (w+4>width) { y=height+1; break; }
      if (x+w+4>width) { y+=row; x=row=0; }
      boxes.set(art,{x:x+2,y:y+2,w,h});
      row=Math.max(row,h+4);
      x+=w+4;
    }
    if (y+row<=height) return boxes;
    scale*=.86;
  }
}

export class Objects3D {
  constructor(parent,uniforms,defines,width=2048,height=1024) {
    this.group = new T.Group();
    parent.add(this.group);
    this.canvas=document.createElement('canvas');
    this.canvas.width=width;
    this.canvas.height=height;
    this.texture=new T.CanvasTexture(this.canvas);
    this.texture.anisotropy=2;
    this.material=new T.ShaderMaterial({
      defines,
      uniforms:{...uniforms,prints:{value:this.texture},highlight:{value:-1}},
      vertexShader:vertex,fragmentShader:fragment,
    });
    this.prints=[];
    this.targets=[];
    this.motion=[];
    this.actionId=0;
  }
  add(piece,pos=[0,0,0],rot=[],action) {
    const obj=piece.build(this.material);
    obj.layers.enable(1);
    if (this.group.parent?.isScene) obj.layers.enable(2);
    const g=obj.geometry;
    const control=new Float32Array(g.attributes.position.count);
    if (action) {
      const id=++this.actionId;
      control.fill(id);
      obj.userData={...action,id};
      this.targets.push(obj);
    }
    g.setAttribute('control',new T.BufferAttribute(control,1));
    for (const print of piece.prints) this.prints.push({...print,uv:g.attributes.uv});
    obj.position.fromArray(pos);
    obj.rotation.set(...(rot.length?rot:[0,0,0]));
    this.group.add(obj);
    return obj;
  }
  repaint(art) {
    const {x,y,w,h}=this.boxes.get(art);
    const ctx=this.canvas.getContext('2d');
    ctx.save();
    ctx.translate(x,y);
    ctx.beginPath(); ctx.rect(0,0,w,h); ctx.clip();
    ctx.scale(w/art.w,h/art.h);
    art.draw(ctx,art.w,art.h);
    ctx.restore();
    this.texture.needsUpdate=true;
  }
  finish() {
    const {width,height}=this.canvas;
    const boxes=this.boxes=pack(new Set(this.prints.map(p=>p.art)),width,height);
    for (const art of boxes.keys()) this.repaint(art);
    for (const {start,end,uv,art} of this.prints) {
      const {x,y,w,h}=boxes.get(art);
      for (let i=start;i<end;i++) uv.setXY(i,(x+1.25+(w-2.5)*uv.getX(i))/width,1-(y+1.25+(h-2.5)*(1-uv.getY(i)))/height);
    }
    this.prints.length=0;
  }
  reset() {
    for (const obj of this.group.children) obj.geometry.dispose();
    this.group.clear();
    this.boxes=null;
    this.targets.length=this.motion.length=this.prints.length=0;
    this.actionId=0;
    this.highlight(null);
  }
  highlight(obj) { this.material.uniforms.highlight.value=obj?.userData.id ?? -1; }
  dispose() {
    this.reset();
    this.group.removeFromParent();
    this.texture.dispose();
    this.material.dispose();
    this.canvas.width=this.canvas.height=1;
  }
}
