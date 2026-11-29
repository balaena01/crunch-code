// 夜汐くじら (Yaseki Kujira), next to the input. Her face says what is going on right now, so you can
// tell at a glance without reading the log: standby, watching you type, thinking, working, your turn,
// done, oops, peak. She only changes when the state changes (and blinks now and then), so she never
// pulls at the corner of your eye. The face is drawn in the screen's colour stage, like the arena.
// The faces come from web/assets/characters/kujira/portrait.png (scripts/character.mjs, docs/character-sprites.md);
// until that sheet has loaded (or when it is missing) a 32×32 pixel grid stands in.
import { t } from './i18n.js';
import { shade, shadeImage } from './stage.js';

// left half of the face (16 columns); the right half is its mirror
const TOP = [
  '..................cc............',
  '.................W..c...........',
  '................W...............',
  '...........oooooWoooo...........',
];
const LEFT = [
  '.........oWWWWWW', '.......oWWWWWWWW', '......oWWWWWWWWW', '.....oWWWWWWWWWW',
  '.....oWWwWWWWWWW', '....oWWWWWWwWWWW', '....oWWWWwWWWWwW', '....oWWWwWWWWWWW',
  '...oWWWWWWkWWWkW', '...oWWWWWkkkWkkk', '...oWWWWWooookkk', '...oWWWWkeEEekkk',
  '...oWWWckkeekkkk', '...oWWcckkkkkkkk', '...oWcoooooooooo', '...occnnnnnnnnnn',
  '....onssssssssss', '....onnnnnnnnnnn', '....onssssssssss', '....oNnnnnnnnnnn',
  '...oCCCoNnnnnnnn', '..oCCCCCCoNnnnnn', '.oCCCCCCCCoNnnnn', '.oCqCCCCCCCoNnnn',
  'oCCqCCCCCCCCoNnn', 'oCCqCCCCCCCCCoNn', 'oCCqCCCCCCCCCCoN', 'oCCqCCCCCCCCCCCo',
];
const rev = (s) => s.split('').reverse().join('');
const BASE = TOP.concat(LEFT.map((l) => l + rev(l)));
const PAL = {
  o: [10, 26, 51], W: [244, 248, 255], w: [180, 196, 218], c: [0, 229, 255], k: [110, 70, 50],
  e: [0, 229, 255], E: [255, 255, 255], n: [23, 62, 107], N: [13, 43, 77], s: [0, 194, 224],
  C: [238, 242, 248], q: [174, 185, 200],
};
// her scarf hides the mouth, so the eyes (rows 14–16) and a mark beside her head carry the mood
const EXPR = {
  normal: { eyes: ['oooo', 'eEEe', 'keek'] },
  blink: { eyes: ['kkkk', 'oooo', 'kkkk'] },
  watch: { eyes: ['oooo', 'EEee', 'eekk'], mirror: false },
  think: { eyes: ['oEEo', 'eeee', 'kkkk'] },
  work: { eyes: ['oooo', 'kEEk', 'kkkk'] },
  you: { eyes: ['eeee', 'eEEe', 'eeee'], px: [[2, 29, 'E'], [3, 29, 'E'], [4, 29, 'E'], [6, 29, 'E']] },
  done: { eyes: ['kook', 'okko', 'kkkk'] },
  fail: { eyes: ['ookk', 'eEEe', 'keek'], px: [[11, 30, 'c'], [12, 29, 'c'], [12, 30, 'c'], [13, 29, 'c'], [13, 30, 'E']] },
  peak: { eyes: ['eEEe', 'EEEE', 'eEEe'], px: [[7, 2, 'E'], [8, 1, 'E'], [8, 2, 'c'], [8, 3, 'E'], [9, 2, 'E'], [20, 29, 'E'], [21, 28, 'E'], [21, 29, 'c'], [21, 30, 'E'], [22, 29, 'E']] },
};

function faceRows(name) {
  const e = EXPR[FACE_OF[name] || name] || EXPR.normal;
  const rows = BASE.map((r) => r.split(''));
  for (let k = 0; k < 3; k++) {
    const l = e.eyes[k];
    const r = e.mirror === false ? l : rev(l);
    for (let j = 0; j < 4; j++) {
      rows[14 + k][9 + j] = l[j];
      rows[14 + k][19 + j] = r[j];
    }
  }
  for (const [y, x, ch] of e.px || []) rows[y][x] = ch;
  return rows;
}

// moods that borrow another mood's face
const FACE_OF = { look: 'you' };

const BASE_OF_SCENE = { think: 'think', boss: 'you', prefill: 'work', write: 'work', tool: 'work', workflow: 'work', party: 'work' };

export class Kujira {
  // mirror: another 32×32 canvas that shows the same face (the phone's top bar); onChange(mood, before)
  constructor(root, { mirror = null, onChange = null } = {}) {
    this.root = root;
    this.mirror = mirror ? mirror.getContext('2d') : null;
    this.onChange = onChange;
    this.cv = root ? root.querySelector('canvas') : null;
    this.g = this.cv ? this.cv.getContext('2d') : null;
    this.label = root ? root.querySelector('.kj-state') : null;
    this.t = 0;
    this.lastKey = -99;
    this.temp = null;
    this.tempUntil = 0;
    this.blinkAt = 3;
    this.blinkUntil = 0;
    this.drawn = '';
    this.shown = '';
    this.sheet = null;
    if (this.g && typeof fetch !== 'undefined') this.loadPortrait('kujira');
  }

  // fresh: the pictures were redrawn, skip the browser's copy
  loadPortrait(id, { fresh = false } = {}) {
    if (!fresh) {
      this.sheet = null;
      for (const cv of [this.cv, this.mirror && this.mirror.canvas]) if (cv) cv.width = cv.height = 32;
      this.drawn = '';
    }
    const base = `/assets/characters/${encodeURIComponent(id)}/`;
    const bust = fresh ? `?v=${Date.now()}` : '';
    fetch(`${base}character.json${bust}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (!m || !m.portrait) return;
        const img = new Image();
        img.onload = () => {
          const off = document.createElement('canvas');
          off.width = img.naturalWidth;
          off.height = img.naturalHeight;
          const og = off.getContext('2d');
          og.drawImage(img, 0, 0);
          const c = m.portrait.cell;
          this.sheet = { cell: c, faces: m.portrait.faces, data: og.getImageData(0, 0, off.width, off.height) };
          for (const cv of [this.cv, this.mirror && this.mirror.canvas]) if (cv) cv.width = cv.height = c;
          this.drawn = '';
        };
        img.src = base + m.portrait.file + bust;
      })
      .catch(() => {});
  }

  typing() {
    this.lastKey = this.t;
  }

  // a short reaction that wins over the ongoing state (done / oops)
  react(state, seconds = 2.5) {
    this.temp = state;
    this.tempUntil = this.t + seconds;
  }

  // what she shows now: peak > a reaction > your turn > watching you type > what the agent is doing
  state({ tier = 0, needYou = false, scene = 'idle', busy = false } = {}) {
    if (tier >= 5) return 'peak';
    if (this.temp && this.t < this.tempUntil) return this.temp;
    if (needYou) return 'you';
    if (this.t - this.lastKey < 1.4) return 'watch';
    return BASE_OF_SCENE[scene] || (busy ? 'think' : 'normal');
  }

  frame(dt, ctx = {}) {
    this.t += dt;
    if (!this.g || (this.root && this.root.hidden)) return;
    const mood = this.state(ctx);
    if (this.t > this.blinkAt) {
      this.blinkUntil = this.t + 0.12;
      this.blinkAt = this.t + 2.5 + Math.random() * 3;
    }
    const face = this.t < this.blinkUntil && mood !== 'done' && mood !== 'peak' ? 'blink' : mood;
    const stage = Math.max(0, Math.min(6, ctx.tier || 0));
    const animated = stage >= 5;
    const key = `${face}:${stage}${animated ? `:${Math.floor(this.t * 15)}` : ''}`;
    if (key !== this.drawn) {
      this.drawn = key;
      this.draw(face, stage);
    }
    if (mood !== this.shown) {
      const before = this.shown;
      this.shown = mood;
      if (this.onChange && before) this.onChange(mood, before);
      this.root.dataset.state = mood;
      if (this.label) this.label.textContent = t(`main.kujira.${mood}`);
    }
  }

  draw(face, stage) {
    if (this.sheet) return this.drawFace(face, stage);
    const rows = faceRows(face);
    const img = this.g.createImageData(32, 32);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const p = PAL[rows[y][x]];
        if (!p) continue;
        const o = shade(p, stage, x, y, this.t);
        const i = (y * 32 + x) * 4;
        img.data[i] = o[0];
        img.data[i + 1] = o[1];
        img.data[i + 2] = o[2];
        img.data[i + 3] = 255;
      }
    }
    this.g.putImageData(img, 0, 0);
    if (this.mirror) this.mirror.putImageData(img, 0, 0);
  }

  // one face of the portrait sheet, in the screen's colour stage
  drawFace(face, stage) {
    const S = this.sheet;
    const c = S.cell;
    let i = S.faces.indexOf(FACE_OF[face] || face);
    if (i < 0) i = Math.max(0, S.faces.indexOf('normal'));
    const img = this.g.createImageData(c, c);
    for (let y = 0; y < c; y++) {
      const from = (y * S.data.width + i * c) * 4;
      img.data.set(S.data.data.subarray(from, from + c * 4), y * c * 4);
    }
    shadeImage(img, stage, this.t, { flat: true });
    this.g.putImageData(img, 0, 0);
    if (this.mirror) this.mirror.putImageData(img, 0, 0);
  }
}
