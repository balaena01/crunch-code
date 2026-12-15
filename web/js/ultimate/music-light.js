import { phonograph } from './motion.js';

// Centre of the two rows of lamps on the front of the record player.
export const meter = { x:phonograph.x-.045, y:phonograph.y+.037, z:phonograph.z+.168 };

// Time constants in ms. Limit the first rise after a long pause, but let a
// skipped frame account for the entire decay.
function follow(value,target,elapsed,attack,decay) {
  const step=target>value ? Math.min(100,elapsed)/attack : elapsed/decay;
  return value+(target-value)*(1-Math.exp(-step));
}

// A single uniform for the live passes. Keep both envelopes independent of
// the animated machinery, the room cache and the simulation clock.
export class MusicLight {
  constructor(readFrame) {
    this.readFrame=readFrame;
    this.value=new Float32Array(2);
  }

  reset() {
    this.value.fill(0);
  }

  update(elapsed,view,lite,reduced,{fx,lowFlash},shift,foreground) {
    if (reduced || fx===2 || shift.phase==='boss' ||
        (view!=='desk' && view!=='music' && view!=='log')) return this.reset();

    const frame=this.readFrame();
    const light=this.value;
    if (frame.track!==this.track) {
      this.reset();
      this.track=frame.track;
    }
    const audible=frame.playing && frame.active && frame.level>0;
    if (!audible && !light[0] && !light[1]) return;

    // Leave the foreground cue in charge of both colour and peak brightness.
    const priority=foreground ? 1 : Math.min(1,Math.max(shift.signal,shift.events.intensity,shift.activity-.07));
    const gain=(1-.83*priority)*(lite ? .74 : 1)*(fx===1 ? .62 : 1)*(lowFlash ? .24 : 1);
    // A beat can accent a low note, but cannot light the room on its own.
    const bass=audible ? Math.max(0,(frame.bass-.1)/.9) : 0;
    const energy=gain*bass*(.54+.46*bass);
    const peak=energy*(lowFlash ? .6 : .48+.52*frame.beat);
    const fade=!audible || foreground;
    // The glass and distant spill trail the close lamps.
    light[0]=follow(light[0],peak,elapsed,lowFlash ? 175 : 53,fade ? 76 : 162);
    light[1]=follow(light[1],energy,elapsed,184,fade ? 102 : 315);
    if (!energy && Math.max(light[0],light[1])<.003) this.reset();
  }
}
