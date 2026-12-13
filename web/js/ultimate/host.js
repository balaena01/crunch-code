// Local animation clocks are independent of the frame rate and ARENA's
// simulation speed. Stop sampling while the room is hidden.
import { ease, enqueue, handoff } from './motion.js';

// Atlas pixels shared by the renderer and the host's pointer target.
export const hostFrames=[
  {left:0,center:269,right:453},
  {left:454,center:790,right:1030},
  {left:1031,center:1251,right:1536},
];

const glances=[
  [0,0,0],[1.35,-.85,.14],[2.5,0,0],[4.2,.8,-.46],[5.6,.04,0],
  [7.48,0,.55],[8.6,-.6,-.12],[10.25,0,0],[12.3,.7,.04],[13.8,0,0],
];
const blinkTimes=[1.64,4.95,5.36,9.76,12.01,15.42];
const loop=16.68;

export function eyelids(t) {
  const phase=t%loop;
  let blink=0;
  for (const at of blinkTimes) {
    const a=phase-at;
    if (a>=0 && a<.26) blink=Math.max(blink,ease(a/.075)*(1-ease((a-.139)/.121)));
  }
  return blink;
}

// The relief map already has zero depth outside the drawing. Sample it on
// the CPU so a click between the locks or beside a sleeve misses the host.
// Undo the main head and breathing motions from actorVertex in world units.
export function touchesHost(p,{relief,head,face,breath,frame}) {
  if (!p || p.y<.86 || p.y>1.73 || Math.abs(p.x)>.42) return false;
  const neck=ease((p.y-1.198)/.132);
  const tilt=head.value.x*neck;
  const x=p.x-head.value.y*neck+tilt*(p.y-1.315);
  const y=p.y-breath.value*ease((p.y/1.7-.36)/.43)+face.value.w*neck-tilt*p.x;
  const {data,width,height}=relief.value.image;
  const {left,center,right}=hostFrames[frame.value];
  const pixel=center+x*1024/1.7;
  if (pixel<left || pixel>right) return false;
  const col=Math.floor(pixel*width/1536),row=Math.floor(y*height/1.7);
  return col>=0 && col<width && row>=0 && row<height && data[4*(row*width+col)+2]>0;
}

export class HostMotion {
  constructor() {
    this.queue=[];
    this.eyeX=this.eyeY=this.turn=this.tip=this.velocity=0;
    this.start=this.last=null;
  }
  get busy() { return this.queue.length>0; }
  play(type,t) { enqueue(this.queue,type,t); }
  clear() { this.queue.length=0; }
  action(t) { return handoff(this.queue,t); }
  pose(t,{action,view,bellTime,seat},uniforms) {
    this.start??=t;
    const elapsed=Math.max(0,t-this.start);
    const dt=Math.min(.12,Math.max(0,t-(this.last??t)));
    this.last=t;
    const beat=elapsed%loop;
    let i=glances.length-1;
    while (i>0 && glances[i][0]>beat) i--;
    let x=glances[i][1],y=glances[i][2];
    const ringing=t-bellTime;
    const listen=ringing<1.3 ? 1-ease((ringing-.76)/.54) : 0;
    const nod=ringing<.6 ? Math.sin(Math.PI*ease(ringing/.6)) : 0;
    if (view==='log') {
      x=beat%4.3<2.9?-.85:0;
      y=beat%4.3<2.9?.23-(beat%4.3)*.26:0;
    }
    if (seat>.4) {
      x*=.34;
      y=beat%5<3?-.84:0;
    }
    x+=(.88-x)*listen;
    y+=(-.8-y)*listen;
    if (action.grip) { x=-.93;y=-.91; }
    if (action.seal) { x=-.07;y=action.envelope?0:-.61; }
    // Eyes acquire a target before the head turns. The loose curl follows
    // like a damped pendulum, integrated in small steps even on slow phones.
    const track=1-Math.exp(-dt*24);
    this.eyeX+=(x-this.eyeX)*track;
    this.eyeY+=(y-this.eyeY)*track;
    const before=this.turn;
    this.turn+=(x-this.turn)*(1-Math.exp(-dt*4.2));
    this.velocity-=1.7*(this.turn-before);
    const aim=.074*Math.sin(3.61*elapsed)+.048*Math.sin(2.27*elapsed)+.071*nod;
    const count=Math.ceil(dt*120);
    for (let i=0;i<count;i++) {
      const h=dt/count;
      this.velocity+=(121*(aim-this.tip)-7.6*this.velocity)*h;
      this.tip+=this.velocity*h;
    }
    const inhale=Math.sin(1.84*elapsed+.18*Math.sin(.84*elapsed));
    const air=inhale+.19*Math.cos(3.68*elapsed);
    const blink=action.frame===1?0:eyelids(elapsed);
    const tilt=.017*Math.sin(elapsed*1.49)-.052*this.turn;
    const side=.0061*Math.sin(elapsed*1.92)+.0115*this.turn;
    const dip=.012*nod+.009*(action.lean || 0);
    uniforms.breath.value=.0116*air;
    uniforms.face.value.set(this.eyeX,this.eyeY,blink,dip);
    uniforms.head.value.set(tilt,side,this.tip);
  }
}
