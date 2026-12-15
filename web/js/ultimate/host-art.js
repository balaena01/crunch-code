// Derive a shallow bevel from a custom drawing once, when the host changes.
// The shader uses the same normal, height and occlusion channels as the built-in art.
import * as T from '../../vendor/three/three.module.min.js';
import { eyeProfile, eyeRows } from './host-eyes.js';

export function hostEyes(image) {
  if (image.width!==1536 || image.height!==1024) return null;
  const canvas=document.createElement('canvas');
  canvas.width=image.width;
  canvas.height=eyeRows;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(image,0,0);
  const data=eyeProfile(ctx.getImageData(0,0,canvas.width,eyeRows).data);
  if (!data) return null;
  const texture=new T.DataTexture(data,canvas.width,4,T.RGBAFormat,T.FloatType);
  texture.needsUpdate=true;
  return texture;
}

export function hostRelief(image) {
  const w=384,h=256;
  const canvas=document.createElement('canvas');
  canvas.width=w;
  canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.translate(0,h);
  ctx.scale(1,-1);
  ctx.drawImage(image,0,0,w,h);
  const rgba=ctx.getImageData(0,0,w,h).data;
  const depth=new Float32Array(w*h);
  // A two-pass chamfer distance field rounds the edges of the silhouette.
  for (let y=1;y<h-1;y++) for (let x=1;x<w-1;x++) {
    const i=y*w+x;
    if (rgba[i*4+3]>64) depth[i]=Math.min(1+depth[i-1],1+depth[i-w],1.414+depth[i-w-1],1.414+depth[i-w+1]);
  }
  for (let i=w*(h-1)-2;i>w;i--) {
    depth[i]=Math.min(depth[i],1+depth[i+1],1+depth[i+w],1.414+depth[i+w-1],1.414+depth[i+w+1]);
  }
  // Average the gradient across the ink. A raw distance field produces a
  // sharp ridge where two edges are equally close, especially across a face.
  const soft=depth.slice(),temp=new Float32Array(depth.length);
  for (let pass=0;pass<3;pass++) {
    for (let y=0;y<h;y++) {
      let sum=0;
      for (let x=-3;x<w;x++) {
        if (x+3<w) sum+=soft[y*w+x+3];
        if (x>=4) sum-=soft[y*w+x-4];
        if (x>=0) temp[y*w+x]=sum/7;
      }
    }
    for (let x=0;x<w;x++) {
      let sum=0;
      for (let y=-3;y<h;y++) {
        if (y+3<h) sum+=temp[(y+3)*w+x];
        if (y>=4) sum-=temp[(y-4)*w+x];
        if (y>=0) soft[y*w+x]=sum/7;
      }
    }
  }
  const data=new Uint8Array(w*h*4);
  for (let i=w+1;i<w*(h-1)-1;i++) {
    const d=depth[i];
    if (!d) continue;
    const slope=.82/(1+d*.085);
    const x=(soft[i-1]-soft[i+1])*slope;
    const y=(soft[i-w]-soft[i+w])*slope;
    const scale=127/Math.hypot(1,x,y);
    data[4*i]=Math.round(128+x*scale);
    data[4*i+1]=Math.round(128+y*scale);
    data[4*i+2]=Math.round(66*(1-Math.exp(-d*.071)));
    data[4*i+3]=Math.round(221+Math.min(34,d*2));
  }
  const texture=new T.DataTexture(data,w,h);
  texture.minFilter=texture.magFilter=T.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}
