// Only the overflowing names move. Print them once, then slide a window
// across each row of the texture in the room's existing moving pass.
import * as T from '../../vendor/three/three.module.min.js';
import { SPEED, BACK_SPEED, WAIT } from '../marquee.js';

const vertexShader=/* glsl */ `
attribute vec4 strip;
varying vec2 vInk;
varying float wallY;
void main() {
  vInk=strip.xy+uv*strip.zw;
  vec4 p=instanceMatrix*vec4(position,1.);
  wallY=p.y;
  gl_Position=projectionMatrix*modelViewMatrix*p;
}`;
const fragmentShader=/* glsl */ `
uniform sampler2D ink;
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
uniform vec2 boardBounds;
varying float wallY;
varying vec2 vInk;
void main() {
  if (abs(wallY-boardBounds.x)>boardBounds.y) discard;
  if (gl_FragCoord.z>texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000004) discard;
  gl_FragColor=texture2D(ink,vInk);
}`;

// Match the phone labels, including the ellipsis while resting at the start.
function offset(seconds,distance) {
  const out=distance/SPEED,back=distance/BACK_SPEED;
  const t=seconds%(2*WAIT+out+back+.05)-WAIT;
  if (t<0) return -1;
  if (t<=out) return t*SPEED;
  return Math.max(0,distance-Math.max(0,t-out-WAIT)*BACK_SPEED);
}

export class BoardTitles {
  constructor(scene,{distanceBuffer,depthStep,boardBounds}) {
    this.scene=scene;
    this.matrix=new T.Matrix4();
    this.material=new T.ShaderMaterial({
      uniforms:{ink:{value:null},distanceBuffer,depthStep,boardBounds},
      vertexShader,fragmentShader,transparent:true,depthWrite:false,
    });
    this.lines=[];
  }
  set(targets,{w,h,pixels}) {
    const previous=this.lines;
    this.clear();
    const lines=[];
    for (const obj of targets) {
      const {line}=obj.userData.art;
      if (line) lines.push({...line,obj});
    }
    if (!lines.length) return;
    const {w:W,h:H}=lines[0].obj.userData.art;
    const scale=pixels/W,span=H*.56;
    const canvas=document.createElement('canvas');
    // Keep the full name and its resting label side by side with a gutter.
    const extent=Math.max(...lines.map(l=>l.width+l.limit+12));
    canvas.width=Math.min(4096,Math.ceil(extent*scale*2));
    const row=Math.min(64,Math.ceil(span*scale*2))+4;
    canvas.height=row*lines.length;
    const ctx=canvas.getContext('2d');
    const geometry=new T.PlaneGeometry();
    const strip=new T.InstancedBufferAttribute(new Float32Array(lines.length*4),4);
    geometry.setAttribute('strip',strip);
    for (const [i,l] of lines.entries()) {
      ctx.setTransform(canvas.width/extent,0,0,(row-4)/span,0,(i+.5)*row);
      ctx.textBaseline='middle';
      ctx.font=l.font;
      ctx.fillStyle=l.color;
      ctx.fillText(l.full,4,0);
      ctx.fillText(l.line,l.width+8,0);
      l.rest=(l.width+8)/extent;
      l.start=4/extent;
      l.distance=(l.width-l.limit)*scale;
      l.step=1/(extent*scale);
      l.local=new T.Matrix4().makeScale(w*l.limit/W,h*span/H,1)
        .setPosition(w*((l.x+l.limit*.5)/W-.5),h*(.5-l.y/H),.0049);
      // A state or badge update should not restart an unchanged title.
      l.at=previous.find(p=>p.obj.userData.data.id===l.obj.userData.data.id &&
        p.full===l.full && p.distance===l.distance)?.at;
      strip.setXYZW(i,l.rest,1-((i+1)*row-2)/canvas.height,l.limit/extent,(row-4)/canvas.height);
    }
    const texture=new T.CanvasTexture(canvas);
    texture.generateMipmaps=false;
    texture.minFilter=T.LinearFilter;
    this.material.uniforms.ink.value=texture;
    this.mesh=new T.InstancedMesh(geometry,this.material,lines.length);
    this.mesh.frustumCulled=false;
    this.scene.add(this.mesh);
    this.lines=lines;
  }
  animate(ms,pose,entering) {
    if (!this.mesh) return;
    const strip=this.mesh.geometry.attributes.strip;
    let changed=false;
    for (let i=0;i<this.lines.length;i++) {
      const l=this.lines[i];
      if (pose) {
        l.obj.updateWorldMatrix(true,false);
        if (l.obj.visible) this.matrix.multiplyMatrices(l.obj.matrixWorld,l.local);
        else this.matrix.makeScale(0,0,0);
        this.mesh.setMatrixAt(i,this.matrix);
      }
      if (entering || l.at==null) l.at=ms;
      const x=offset((ms-l.at)/1000,l.distance);
      const u=Math.fround(x<0?l.rest:l.start+x*l.step);
      if (strip.getX(i)!==u) {
        strip.setX(i,u);
        changed=true;
      }
    }
    if (pose) this.mesh.instanceMatrix.needsUpdate=true;
    if (changed) strip.needsUpdate=true;
  }
  clear() {
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.mesh=null;
    this.material.uniforms.ink.value.dispose();
    this.material.uniforms.ink.value=null;
    this.lines=[];
  }
  dispose() {
    this.clear();
    this.material.dispose();
  }
}
