// Keep the Wasm memory fixed. The texture and both input batches are views
// into that memory, so the render loop never copies a grid across the boundary.
import { bell, machine, printer, table } from './motion.js';
import { meter } from './music-light.js';

export const grid = [16,8,16];
export const coinCapacity = 80;
const stride = 9;

export function dynamics(api) {
  const memory=api.memory.buffer;
  const pixels=new Uint8Array(memory,api.init(),grid[0]*grid[1]*grid[2]*4);
  const sources=new Float32Array(memory,api.lights(),6*6);
  const coins=new Float32Array(memory,api.coins(),coinCapacity*stride);
  let next=0;

  function light(i,x,y,z,r,g,b,power) {
    const offset=i*6;
    sources[offset]=x;
    sources[offset+1]=y;
    sources[offset+2]=z;
    sources[offset+3]=r*power;
    sources[offset+4]=g*power;
    sources[offset+5]=b*power;
  }
  return {
    pixels,
    update(ms,lite,u,slot,win) {
      if (ms<next) return false;
      next=ms+1000/(lite?12:20)-1;
      const lamp=u.lamps.value, sweep=u.sweep.value, flash=u.flair.value, panel=u.hologram.value;
      const music=u.musicLight?.value;
      light(0,.79*sweep.x,1.38+.79*sweep.y,-1.59,lamp.x,lamp.y,lamp.z,.18+.94*lamp.w+.57*(music?.[1] || 0));
      light(1,.49*sweep.x,1.18,-.74,flash.x,flash.y,flash.z,.69*flash.w);
      light(2,Math.sign(panel)*.56,1.17,.84,.034,.55,.79,.68*Math.abs(panel));
      light(3,printer.x,printer.y,printer.z,.03,.64,.8,.72*u.printing.value);
      light(4,bell.x,bell.y+.1,bell.z,1,.46,.09,.8*sweep.z);
      // Reuse the unlit game emitter. Never move a live payout or slot light.
      if (music?.[0] && !slot && !win) {
        light(5,meter.x,meter.y,meter.z,.04,.94,.85,.46*music[0]);
      } else {
        const source=slot?machine:table;
        light(5,source.x,source.y+(slot ? .79 : .2),source.z,1,.47,.09,(slot ? .14 : 0)+.67*win);
      }
      api.illuminate();
      return true;
    },
    simulate(particles,ms) {
      for (let i=0;i<particles.length;i++) {
        const p=particles[i], offset=i*stride;
        coins[offset]=(ms-p.start)/1000;
        coins[offset+1]=p.up;
        coins[offset+2]=p.side;
        coins[offset+3]=p.forward;
        coins[offset+4]=p.radius;
        coins[offset+5]=p.halfWidth;
      }
      api.advance(particles.length);
      for (let i=0;i<particles.length;i++) {
        const p=particles[i], offset=i*stride;
        p.height=coins[offset+6];
        p.travel=coins[offset+7];
        p.life=coins[offset+8];
      }
    },
  };
}

// A missing module, restrictive browser policy or old server must not keep
// the room from opening. The baked light and analytical coin flight still work.
export async function loadDynamics(signal) {
  if (typeof WebAssembly==='undefined' || signal.aborted) return null;
  const request=new AbortController();
  const stop=()=>request.abort();
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,3500);
  try {
    const res=await fetch('/assets/ultimate/dynamics.wasm',{signal:request.signal});
    if (!res.ok) return null;
    const {instance}=await WebAssembly.instantiate(await res.arrayBuffer());
    return dynamics(instance.exports);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
  }
}
