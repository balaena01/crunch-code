import { charList } from './app-state.js';
import { Sprite } from './sprites.js';
import { clamp } from './arena-common.js';

function roster() {
  const ids = new Set(['kujira', 'elena']);
  for (const c of charList) if (c?.hasArena && typeof c.id === 'string' && /^[a-z0-9-]{1,40}$/.test(c.id)) ids.add(c.id);
  return { list: charList, all: [...ids], sheets: new Map(), ready: [] };
}

// Rotate the lead as well as the line-up. Reuse decoded and pending sheets across
// tracks. A changed workshop roster gets its own cache, isolated from late decodes.
export function lineUp(track, count, previous) {
  const band = previous?.list === charList ? previous : roster();
  const { all } = band;
  const first = Math.max(0, track - 1) % all.length;
  const order = all.slice(first).concat(all.slice(0, first));
  return Object.assign(band, { track, count, order, dirty: true });
}

// Imported sheets can have only some of the rows, or fewer cells than the manifest says.
function rowOf(sprite, name) {
  const row = sprite?.rows.get(name);
  if (!(row?.frames > 0 && row.fps > 0)) return null;
  const { cell, feet } = sprite.m;
  return feet >= 0 && feet <= cell && sprite.figure > 0 && sprite.figure <= cell && (row.index + 1) * cell <= sprite.img.height &&
    row.frames * cell <= sprite.img.width ? row : null;
}

const POSES = ['idle', 'wait', 'win', 'run', 'cast'];
function restingPose(sprite) {
  for (const pose of POSES) if (rowOf(sprite, pose)) return pose;
  return null;
}

// Only start loads for empty places. Failed loads free a place for the next
// candidate on the next visible paint, never in the background.
export function fillPlaces(band, sprites) {
  if (!band.dirty) return;
  band.dirty = false;
  const ready = [];
  const { sheets } = band;
  let places = band.count;
  for (const id of band.order) {
    if (!sheets.has(id)) {
      const cached = sprites.get(id);
      sheets.set(id, cached || undefined);
      if (!cached) Sprite.load(id).then(sprite => {
        sheets.set(id, sprite);
        band.dirty = true;
      });
    }
    const sprite = sheets.get(id);
    if (sprite === undefined) places--;
    else if (restingPose(sprite)) {
      ready.push(sprite);
      places--;
    } else sheets.set(id, null);
    if (!places) break;
  }
  // Keep the previous positions until a newcomer can come on. Retain only the
  // visible cast and the next one, even when several tracks are skipped quickly.
  if (ready.length === band.count || band.ready.length !== band.count) band.ready = ready;
  for (const [id, sprite] of sheets) {
    if (sprite && !ready.includes(sprite) && !band.ready.includes(sprite)) sheets.delete(id);
  }
}

// The win row already has a crouch, take-off and landing. Give the feet clearance only
// while airborne. The run row supplies the alternating footwork of the side step.
export function dance(g, sprite, live, now, index, cx, floor, height, faceLeft) {
  const { moving, step, beatAt, strength, span } = live;
  const age = now - beatAt - (index ? 0.045 : 0);
  const phase = age / span;
  const accent = step % 4 === 1;
  let pose = restingPose(sprite);
  let since = moving && (pose === 'idle' || pose === 'wait') ? now + index * 0.19 : 0;
  let dx = 0, lift = 0;
  if (moving && phase >= 0 && phase < 1) {
    const move = accent ? 'win' : (step + index) % 4 === 3 ? 'cast' : 'run';
    const row = rowOf(sprite, move);
    if (row) {
      pose = move;
      since = phase * row.frames / row.fps;
    }
    const air = clamp((phase - 0.17) / 0.64, 0, 1);
    const arc = 4 * air * (1 - air);
    if (accent) lift = height * (0.04 + strength * 0.09) * arc;
    else if (pose !== 'cast') {
      dx = (step < 4 ? 1 : -1) * (faceLeft ? -1 : 1) * height * 0.09 * strength * arc;
      lift = height * 0.035 * strength * arc;
    }
  }
  g.save();
  g.translate(Math.round(cx + dx), Math.round(floor - lift));
  if (faceLeft !== (sprite.m.facing === 'left')) g.scale(-1, 1);
  const size = Math.min(height, height * 1.5 * sprite.figure / sprite.m.cell);
  if (!sprite.draw(g, pose, since, 0, 0, size)) sprite.draw(g, pose, 0, 0, 0, size);
  g.restore();
}
