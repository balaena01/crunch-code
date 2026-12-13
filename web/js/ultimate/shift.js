import { Activity } from './activity.js';

// Arena owns the task, hit tests and rewards. The bar only reads its state.
// RGB is the current through the window lamps (linear light). The last
// three values are drive speed, iris closure and activity, respectively.
const profiles={
  idle:     [.035,.64,.84, .72,.05,.07],
  prefill:  [1.,.49,.054, 1.28,.86,.74],
  think:    [.38,.21,1., .96,.43,.72],
  tool:     [.028,.95,.69, 1.67,.51,.89],
  write:    [.065,.53,1., 2.23,.14,.95],
  workflow: [1.,.19,.04, 1.75,.61,1.],
  party:    [.98,.33,.047, 1.62,.48,.93],
  swarm:    [1.,.086,.23, 1.92,.45,.96],
  boss:     [1.,.091,.042, .39,.8,.88],
  clear:    [.11,1.,.53, 1.56,.0,.9],
};
const effects={idle:0,prefill:1,think:2,tool:3,write:4,workflow:5,party:5,swarm:5,boss:6,clear:7};

export class Shift {
  constructor() {
    this.events=new Activity();
    this.phase='idle';
    this.start=this.last=null;
    this.speed=profiles.idle[3];
    this.iris=profiles.idle[4];
    this.drive=0;
    this.activity=profiles.idle[5];
    this.signal=0;
  }
  update(t,a,soft,bell,uniforms) {
    const dt=Math.min(.16,Math.max(0,t-(this.last??t)));
    this.last=t;
    const phase=Object.prototype.hasOwnProperty.call(profiles,a.scene)?a.scene:'idle';
    if (phase!==this.phase) {
      this.start=t;
      this.phase=phase;
    }
    const events=this.events;
    events.update(t,dt,a,phase);
    const since=events.age;
    const success=phase==='clear' && !events.failed && since<5.4;
    const target=profiles[phase==='clear' && !success?'idle':phase];
    const k=1-Math.exp(-dt*3.4);
    const impulse=Math.min(1,Math.max(0,1-(t-bell)/.85));
    const response=soft ? .27 : 1;
    const boost=phase==='prefill'?(a.pf?.boost || 0):0;
    this.speed+=(target[3]+boost*2+impulse*1.35+events.charge*1.56+events.burst*.8+events.stage*.085-this.speed)*k;
    this.iris+=(target[4]-this.iris)*k;
    this.activity+=(target[5]-this.activity)*k;
    this.drive+=dt*this.speed;
    this.signal+=(Math.max(impulse,success?Math.max(0,1-since/2.4):0)-this.signal)*(1-Math.exp(-dt*12));
    const color=uniforms.lamps.value;
    const palette=events.palette(target);
    const flash=uniforms.flair?.value;
    for (let i=0;i<3;i++) {
      const accent=events.show?.rainbow ? .54+.46*Math.sin(t*2.38+i*2.0944) : events.show?.color[i]??palette[i];
      const light=palette[i]+(accent-palette[i])*events.burst;
      color.setComponent(i,color.getComponent(i)+(light-color.getComponent(i))*k);
      flash?.setComponent(i,accent);
    }
    if (flash) flash.w=response*(events.intensity+.29*events.key);
    const power=this.activity+.32*events.charge+(.62*this.signal+.32*events.intensity)*response;
    color.w=power;
    const theta=this.drive*2.26;
    uniforms.sweep.value.set(Math.cos(theta),Math.sin(theta),this.signal*response,
      (1+.57*Math.sin(theta*.71)+.33*Math.sin(theta*1.73))*response);
    uniforms.motor.value.set(this.drive,this.speed,this.iris,response);
    let load=0;
    if (phase==='prefill' && a.pf) load=a.pf.allBroken ? 1 : a.pf.crunched/Math.max(1,a.pf.total);
    else if (phase==='think') load=Math.min(1,(a.th?.nodes?.length || 0)/8);
    else if (phase==='tool') load=a.focusCast?.() ? 1 : .4;
    const effect=phase==='clear' && !success?0:effects[phase];
    uniforms.work.value.set(effect,Math.min(1,load),since,impulse);
  }
}
