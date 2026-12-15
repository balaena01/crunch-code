export const celWidth = 672;
export const characterWidth = celWidth*1.7/1024;
export const printer = { x:-.33, y:.971, z:.475 };
export const ticketHeight = .116;
export const letter = { width:.29, height:.156 };

// Aim the elbow down and a little towards the body. Both links keep their
// lengths while the hand reaches the printer, then lifts the slip clear.
function elbowFor([x,y,z]) {
  const shoulder = [-.135,1.18,.029], upper = .24, lower = .30;
  const d = [x-shoulder[0],y-shoulder[1],z-shoulder[2]];
  const length = Math.hypot(...d);
  const axis = d.map(v => v/length);
  const along = (length*length+upper*upper-lower*lower)/(2*length);
  const radius = Math.sqrt(Math.max(0,upper*upper-along*along));
  const pole = [.24,-1,-.09];
  const dot = pole.reduce((sum,v,i) => sum+v*axis[i],0);
  const bend = pole.map((v,i) => v-dot*axis[i]);
  const scale = radius/Math.hypot(...bend);
  return shoulder.map((v,i) => v + along*axis[i] + scale*bend[i]);
}

function pickup(t) {
  const approach = 1-ease((t-.60)/.35);
  const lift = ease((t-1.02)/.55);
  const grip = [
    printer.x + .012*approach - .076*lift,
    printer.y + ticketHeight + .049*approach + .056*lift + .018*Math.sin(lift*Math.PI),
    printer.z - .105*approach - .23*lift,
  ];
  return { grip, elbow:elbowFor(grip), tension:1-ease((t-.98)/.29) };
}

// Keep the 3D envelope aligned with the seal between the illustrated hands
// at release. It clears the printer, lands on the walnut and slides forward.
function delivery(t) {
  const push = ease((t-.34)/1.19);
  const slide = ease((t-1.58)/.68);
  const leave = ease((t-2.68)/.42);
  const seal = [
    .01 - .09*slide**3 - .06*leave,
    .946 + .035*push - .115*slide + .037*Math.sin(slide*Math.PI),
    .04 + .20*push + .465*slide + .425*leave,
  ];
  return { seal, slide, leave };
}

// Timing is in seconds. A fast reply waits for the ticket to have changed hands.
export function handoff(events, now) {
  const next = events[0];
  if (!next) return { frame: 0 };
  const t = now - next.start;
  if (t >= next.duration) {
    events.shift();
    return handoff(events, now);
  }
  if (next.type === 'ticket') {
    return {
      frame: t >= .60 && t < 1.75 ? 1 : 0,
      paper: t < .98,
      feed: ease(t/.65),
      ...pickup(t),
      lean: ease((t-.48)/.5) * (1-ease((t-1.44)/.44)),
      light: 1 - ease((t-1)/.6),
    };
  }
  return {
    frame: t < 1.58 ? 2 : 0,
    lean: ease(t/.46) * (1-ease((t-1.32)/.5)),
    envelope: t >= 1.58,
    ...delivery(t),
  };
}

export function enqueue(events, type, now) {
  handoff(events, now);
  const last = events[events.length-1];
  // Coalesce a burst of queued instructions. Never evict the current gesture.
  if (events.length > 1 && last.type === type) return;
  if (events.length >= 3) events.pop();
  const prev = events[events.length-1];
  if (events.length > 1 && prev.type === type) return;
  const start = prev ? Math.max(now,prev.start+prev.duration) : now;
  events.push({ type, start, duration:type === 'ticket' ? 1.92 : 3.1 });
}

export function ease(t) {
  t = Math.max(0, Math.min(1,t));
  return t*t*(3-2*t);
}

export const quarter = Math.PI/2;
export const machine = { x:3.48, y:.4, z:2.2, scale:2.42 };
export const handle = { x:.261,y:.242,z:.032,length:.234,angle:1.31,rim:.043 };
export const table = { x:-.837,y:.889,z:.32 };
export const bell = { x:.271,y:.864,z:.781,scale:.808 };
export const phonograph = { x:.594,y:.864,z:.791 };
export const hoist = { x:-.473,y:1.567,z:-1.481 };
export const watch = { x:.478,y:1.56,z:-1.457 };

// The view of the conversation uses a shifted lens. Project the source
// with that shift before panning it, leaving headroom for the other ear.
export function stereo(pose,aspect,point) {
  const {x,y,z,yaw,pitch,lens,pan}=pose;
  const dx=point.x-x,dy=point.y-y,dz=point.z-z;
  const right=dx*Math.cos(yaw)+dz*Math.sin(yaw);
  const depth=(dx*Math.sin(yaw)-dz*Math.cos(yaw))*Math.cos(pitch)+dy*Math.sin(pitch);
  const side=depth>.1 ? 2*right/(depth*lens*aspect)-pan : right/Math.max(.1,Math.hypot(dx,dz));
  return Math.max(-.62,Math.min(.62,side*.73));
}
export const atTable = view => view === 'double' || view === 'holdem';
export const tableWidth = aspect => Math.max(.435,Math.min(.785,aspect*1.047));
export const stations = ['desk','slot','options','sessions'];
export const board = { x:-4.2, y:1.485, z:2.2, depth:.324, distance:1.48 };
export const bearing = angle => Math.atan2(Math.sin(angle),Math.cos(angle));
export const station = angle => stations[(Math.round(bearing(angle)/quarter)+4)%4];

// Headings are clockwise from the counter. Turn via the near side of the
// circle even when the user crosses north or turns several times.
export function travel(a,b,t) {
  const pose = {};
  for (const key of Object.keys(a)) pose[key] = a[key]+(b[key]-a[key])*t;
  const turn = bearing(b.yaw-a.yaw);
  pose.yaw = a.yaw + turn*t;
  const widen = Math.sin(Math.PI*t)*Math.min(1,Math.abs(turn));
  pose.lens += .21*widen;
  pose.y += .075*widen;
  pose.pitch -= .033*widen;
  return pose;
}

export function framing(aspect, view, portrait, heading = 0, elevation = 0) {
  const base = { x:0,y:1.208,z:1.98,yaw:0,pitch:0,pan:0,shift:0,lens:1,hologram:0,seat:0 };
  if (view === 'desk') {
    const away = ease(Math.abs(bearing(heading))/.98);
    // On a phone the middle of the rear wall is just a concrete pier.
    // Step towards the radio and leave the entrance a short pan to the right.
    const rear = portrait ? ease((Math.abs(bearing(heading))-quarter)/quarter) : 0;
    const front = (portrait ? 1.56 : Math.min(1.67,Math.max(1.34,2.2/aspect)))/1.98;
    const wide = portrait ? 1.24 : Math.min(1.2,Math.max(.91,1.42/aspect));
    return { ...base, x:.869*rear, yaw:heading, pitch:elevation-.066*away, y:1.208+.205*away,
      z:1.98+.22*away, lens:front+(wide-front)*away };
  }
  if (view === 'music') {
    // Reserve the lower part of a phone or the right side of a monitor for the sleeve.
    const d=.73, tilt=.89, a=.13;
    const height=portrait ? Math.max(.78,.494/aspect) : Math.max(.484,.855/aspect);
    return { ...base, x:phonograph.x-d*Math.cos(tilt)*Math.sin(a),
      y:phonograph.y+.05+d*Math.sin(tilt), z:phonograph.z+d*Math.cos(tilt)*Math.cos(a),
      pitch:-tilt, yaw:a, pan:portrait?0:.45, shift:portrait?-.539:0, lens:height/d };
  }
  if (view === 'slot') {
    // Approach farther from the right on narrow screens. The red grip
    // swings towards the camera and needs room for the end of its arc.
    const narrow=ease((1.04-aspect)/.14);
    const m=machine, d=.70+.15*narrow, offset=.143+.052*narrow;
    const target=.012+.044*narrow;
    const height=Math.max(.646,.548/aspect);
    return { ...base, x:m.x-(.18+d)*m.scale, y:m.y+.36*m.scale,
      z:m.z+offset*m.scale, yaw:quarter-Math.atan((offset-target)/d),
      pitch:-.073, lens:height/d };
  }
  if (atTable(view)) {
    const width = tableWidth(aspect);
    const wide=ease((aspect-.81)/.51);
    // Frame the standing host and the near row of controls together.
    const lens = Math.max(1.3,(width+.045)/(aspect*1.17));
    return { ...base, x:table.x-.078*wide, y:1.91-.128*wide, z:1.42,
      pitch:-.712+.102*wide, yaw:.094*wide, lens, seat:1 };
  }
  if (view === 'board') {
    const height = Math.max(1.62,.66/aspect);
    return { ...base, x:board.x+board.depth+board.distance, y:board.y, z:board.z,
      yaw:-quarter, lens:height/board.distance };
  }
  if (view === 'sessions') {
    return { ...base, x:-1.61, y:1.42, z:2.2, yaw:-quarter, pan:portrait?0:-.46, lens:portrait?1.25:.91 };
  }
  if (view === 'options') {
    return { ...base, x:.56, y:1.36, z:3.46, yaw:Math.PI, pan:portrait?0:.32, lens:portrait?1.25:.88 };
  }
  if (view === 'guild') {
    return { ...base, x:-1.27, y:1.39, z:3.56, yaw:Math.PI, lens:portrait?1.36:1.12 };
  }
  if (view === 'phone') {
    // Move the entire sprite beyond the right edge. A very wide phone in
    // landscape uses lens shift for the last stretch to stay inside the room.
    const height = portrait ? 1.56 : 1.34;
    const centre = -.57-.5*height*aspect, x = Math.max(-2.31,centre);
    return { ...base, x, pan:2*(centre-x)/(height*aspect), lens:height/1.98 };
  }
  // Leave room for the reaching hand. Use a shifted lens for the rest of
  // the pan so a wide display cannot change the angle of the slip.
  const h = portrait ? 2.55 : view === 'log' ? Math.max(1.34,2.2/aspect) : Math.min(1.67,Math.max(1.34,2.2/aspect));
  const z = !portrait ? 1.84 : 1.98;
  const centre = -h * aspect * (portrait ? .213 : view === 'log' ? .328 : .304);
  const x = view === 'log' && !portrait ? Math.max(-.247,centre) : centre;
  const pan = 2*(centre-x)/(h*aspect);
  return { ...base, x, z, pan, shift:portrait ? -.455 : 0, lens:h/z, hologram:view === 'log'?-1:0 };
}
