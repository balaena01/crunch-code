// Bake the fracture and all the rebounds into one stereo voice before play.
// Use a private seed so preparing the sound never advances the game's RNG.
const rate=32000, length=Math.ceil(rate*.68);
let crash;

// A damped oscillator only needs two previous samples.
function ring(left,right,start,hz,life,l,r) {
  const w=2*Math.PI*hz/rate, damp=Math.exp(-1/life);
  const a=2*damp*Math.cos(w), b=damp*damp;
  let last=0, v=Math.sin(w);
  const end=Math.min(length,start+Math.ceil(6*life));
  for (let i=start;i<end;i++) {
    left[i]+=l*v;
    right[i]+=r*v;
    const next=a*v-b*last;
    last=v;
    v=next;
  }
}

function render(buffer) {
  const left=buffer.getChannelData(0), right=buffer.getChannelData(1);
  let seed=73019;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);

  // Each contact excites several damped, non-harmonic modes. The same
  // fragment keeps its resonances as it skips across the hard surface.
  function contact(time,hz,level,decay,pan) {
    const start=Math.floor(time*rate);
    const l=level*Math.sqrt(1-pan), r=level*Math.sqrt(1+pan);
    const detune=1+(random()-.5)*.048;
    for (const ratio of [1,1.39,2.27,3.76]) {
      const f=hz*ratio*detune;
      if (f>12100) break;
      ring(left,right,start,f,rate*decay/Math.sqrt(ratio),l/ratio,r/ratio);
    }
    // Short, rough edges between the ringing fragments.
    const n=Math.min(length-start,Math.floor(rate*(.001+random()*.004)));
    let prev=0;
    for (let j=0;j<n;j++) {
      const noise=random()*2-1;
      const v=(noise-prev*.65)*(1-j/n);
      left[start+j]+=l*v;
      right[start+j]+=r*v;
      prev=noise;
    }
  }

  contact(0,836,1,.009,0);
  contact(.001,1573,.72,.006,-.11);
  // Dense cracks travel through the bowl before the pieces separate.
  for (let i=0;i<64;i++) {
    const t=random()**2;
    contact(.002+.086*t,1100+random()*5000,.41*(1-.72*t),.002+random()*.006,(random()-.5)*.58);
  }
  for (let i=0;i<32;i++) {
    const size=random(), hz=1270+5400*(1-size)**2;
    const side=random()*1.5-.75;
    let t=.035+.18*random()**1.8, gap=.039+.115*random();
    let power=(.065+.22*size)*(.6+.6*random());
    for (let hit=0;hit<4 && t<.54;hit++) {
      contact(t,hz,power,.007+.016*size,side*(.65+.11*hit));
      t+=gap;
      gap*=.48+.24*random();
      power*=.39+.24*random();
    }
  }
  let peak=0;
  for (let i=0;i<length;i++) peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
  for (let i=0;i<length;i++) {
    left[i]/=peak;
    right[i]/=peak;
  }
}

export function prepareGlass() {
  if (crash || typeof AudioBuffer==='undefined') return;
  crash=new AudioBuffer({numberOfChannels:2,length,sampleRate:rate});
  render(crash);
}

export function breakGlass(sfx,gain,pan) {
  const volume=.065*gain;
  if (!crash || sfx.overBudget(volume)) return;
  const source=sfx.ctx.createBufferSource(), mix=sfx.ctx.createGain();
  source.buffer=crash;
  source.playbackRate.value=.954+Math.random()*.092;
  mix.gain.value=volume;
  source.connect(mix);
  sfx._route(mix,.23,pan);
  sfx.track(source);
  source.start();
}
