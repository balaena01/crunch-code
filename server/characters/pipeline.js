// The character pipeline, as a library (the server's character sessions and scripts/character.mjs use it):
//   - promptFor: the prompt for one asset, from the templates in art/characters/prompts/ and the
//     character's settings (character.json: look, details, personality, attack, skill, notes, …)
//   - generate: has an image backend (server/characters/backends.js: Codex, Grok Build, Gemini CLI) draw
//     assets into <dir>/raw/ (a new -v2, -v3 … file each time; nothing is overwritten), each with the
//     backend's own check against the details checklist next to it (<file>.check.txt)
//   - importCharacter: cleans the latest raw images (background out, pixel grid, palette, frames on one
//     ground line) into the app's files (<outDir>: cutin-*.png, arena.png, portrait.png, character.json),
//     a preview sheet and the side-by-side compare sheets (<dir>/compare/)
// A character folder: character.json, ref/ (reference images), raw/, compare/, preview.png.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodePNG, encodePNG, blank } from './png.js';
import { resolveShBinary } from '../sh/release.js';
import { isCrunchShAvailable, getSharedShClient } from '../sh/client.js';

function rustImgBin() {
  if (String(process.env.CRUNCH_IMG || '').trim().toLowerCase() === 'off') return null;
  if (String(process.env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return null;
  return resolveShBinary().path;
}

export function maskOfViaRust(img, { cols = 1, rows = 1 } = {}) {
  const bin = rustImgBin();
  if (!bin) return null;
  try {
    const hdr = Buffer.allocUnsafe(8);
    hdr.writeUInt32LE(img.width, 0);
    hdr.writeUInt32LE(img.height, 4);
    const body = Buffer.from(img.data.buffer, img.data.byteOffset, img.width * img.height * 4);
    const out = execFileSync(bin, ['img', 'mask', String(cols), String(rows)], {
      input: Buffer.concat([hdr, body]),
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (!Buffer.isBuffer(out) || out.length !== img.width * img.height) return null;
    return new Uint8Array(out.buffer, out.byteOffset, out.length);
  } catch {
    return null;
  }
}

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROMPTS = path.join(ROOT, 'art', 'characters', 'prompts');
export const BUILTIN_ART = path.join(ROOT, 'art', 'characters'); // characters that ship with the app (くじら)
export const BUILTIN_OUT = path.join(ROOT, 'web', 'assets', 'characters');

export const CUTINS = {
  go: 'determined and ready, eyes sharp, one arm pointing forward toward the left, as if saying "let\'s go".',
  win: 'a happy, satisfied smile in the eyes, making a peace sign near the face.',
  peak: 'the climax of the game, fired up and overjoyed. This overrides any usual sleepy or half-lidded look: the eyes are WIDE open, big and shining, with sparkles in them, the eyebrows raised; a slight blush on the cheeks; the ahoge standing straight up; one fist raised high. Nobody should read this face as tired or sad.',
  oops: 'a wry, troubled look, scratching the back of the head, one sweat drop.',
};
export const ANIMS = [
  { name: 'idle', frames: 4, fps: 6, loop: true, text: 'idle, 4 frames, a looping breathing cycle: 1 neutral, 2 body rises slightly, 3 neutral, 4 body sinks slightly; the hair sways a little.' },
  { name: 'run', frames: 6, fps: 12, loop: true, text: 'run, 6 frames, a looping run cycle moving to the right.' },
  { name: 'attack', frames: 4, fps: 12, text: 'attack, 4 frames: 1 ready stance, 2 wind-up, 3 strike ({{ATTACK}}), 4 recover.' },
  { name: 'cast', frames: 4, fps: 10, text: 'cast a skill, 4 frames: {{SKILL}}' },
  { name: 'wait', frames: 4, fps: 4, loop: true, text: 'wait for orders, 4 frames, looping: the character looks back toward the viewer and raises a hand: 1 glance back, 2 hand up, 3 small wave, 4 hand up.' },
  { name: 'hit', frames: 2, fps: 10, float: true, text: 'hit, 2 frames: 1 knocked back with eyes shut, 2 regaining balance.' },
  { name: 'down', frames: 4, fps: 8, hold: true, text: 'knocked out, 4 frames: 1 hit hard, 2 falling backward, 3 hitting the ground, 4 lying flat on the ground line.' },
  { name: 'win', frames: 4, fps: 8, hold: true, float: true, text: 'victory, 4 frames: 1 crouch, 2 jump up, 3 victory pose in the air, 4 land in a proud victory pose.' },
];
// the corner portrait (web/js/kujira.js): 9 faces in a 3×3 grid, one per mood, in this order
export const FACES = [
  ['normal', 'standby: calm, half-lidded eyes looking at the viewer.'],
  ['blink', 'exactly the same as the first cell, but with the eyes closed (a blink). Nothing else changes.'],
  ['watch', 'watching the viewer type: eyes a little wider, looking down and slightly to the side, attentive.'],
  ['think', 'thinking: eyes looking up and to the side, pondering.'],
  ['work', 'working hard: narrowed, focused eyes looking down, concentrating.'],
  ['you', 'calling the viewer (it is your turn): looking straight at the viewer, eyes wide, eyebrows raised, a small cyan "!" mark beside the head.'],
  ['done', 'done and pleased: eyes closed in a smile (upward arcs), relieved and happy.'],
  ['fail', 'oops: troubled, eyebrows drooping, eyes looking aside, one sweat drop.'],
  ['peak', 'the climax, fired up and overjoyed: eyes WIDE open, big and shining with sparkles, eyebrows raised, a slight blush, the ahoge standing straight up. Never tired or sad.'],
];
const PORTRAIT_CELL = 48; // art pixels; shown at 2× (96 px) next to the input
const PORTRAIT_HEAD = 56; // the median face (hair to scarf) is scaled to this height: a little more than the cell, so the eyes read
const TARGET_HEIGHT = Number(process.env.CHAR_HEIGHT) || 64; // arena sprites: the character's height in art pixels (arena.txt asks for the same)
export const ASSETS = [...Object.keys(CUTINS).map((k) => `cutin-${k}`), ...ANIMS.map((a) => `arena-${a.name}`), 'portrait'];


const fill = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));


export function loadSheet(dir) {
  const f = path.join(dir, 'character.json');
  if (!fs.existsSync(f)) throw new Error(`no character.json in ${dir}`);
  return { dir, sheet: readJSON(f) };
}

// Finished portraits deliberately extend to the edge of a cell. The alpha
// channel is already the final cutout, so don't flood-fill from those edges.
export function finishedFaceMask(image, grid) {
  if (image.width !== grid * PORTRAIT_CELL || image.height !== grid * PORTRAIT_CELL) return null;
  const mask = new Uint8Array(image.width * image.height);
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (image.data[i * 4 + 3] >= 128) { mask[i] = 1; count++; }
  }
  return count > 0 && count < mask.length ? mask : null;
}

// the background each template asks for ({{BACKGROUND}}). 'transparent': real alpha (Codex returns a PNG with it).
// 'flat': one flat colour the character does not use, for a backend whose picture has no transparency (Grok Build,
// Antigravity: JPEG; Gemini CLI's nanobanana): asked for "transparent", such an AI may paint a grey-and-white
// checkerboard, a gradient or a floor instead, and a character touching the edge is cut there (maskOf)
const KEY_COLOUR = 'one flat, solid colour that the character does not use: pure magenta #FF00FF (pure green #00FF00 instead if the character has any magenta, pink or purple). Every background pixel is exactly that one colour';
const NO_FAKE = 'Never draw a checkerboard (grey-and-white squares that stand for transparency), a gradient, vignette, glow, halo, shadow, floor or texture';
export const BACKGROUNDS = {
  transparent: {
    cutin: 'Background: completely transparent (real alpha). Do not draw any background colour, gradient, vignette, glow, halo or light panel; the pixels around the character stay fully transparent. No floor, no scenery, no frame, no text, no effects, no speed lines.',
    arena: 'Background: completely transparent (real alpha) in every cell. Do not draw any background colour, gradient, vignette, glow, halo, aura, light panel or shadow behind or around the character; the pixels between the character and the cell edges stay fully transparent. No floor, no scenery, no text, no grid lines, no frame numbers.',
    portrait: 'Background: completely transparent (real alpha) in every cell. Do not draw any background colour, gradient, vignette, glow, halo or light panel; the pixels around the head stay fully transparent. No text.',
  },
  flat: {
    cutin: `Background: ${KEY_COLOUR}. ${NO_FAKE}. Keep the whole character inside the picture with background showing on every side: nothing touches the picture's edges. No scenery, no frame, no text, no effects, no speed lines.`,
    arena: `Background: ${KEY_COLOUR}, the same in every cell. ${NO_FAKE}. Keep each frame's character inside its cell with background showing on every side: nothing touches a cell edge or the picture's edges. No scenery, no text, no grid lines, no frame numbers.`,
    portrait: `Background: ${KEY_COLOUR}, the same in every cell. ${NO_FAKE}. Keep each head inside its cell with background showing on every side: nothing touches a cell edge or the picture's edges. No text.`,
  },
};

// background: 'transparent' (the default) or 'flat' (BACKGROUNDS)
export function promptFor(asset, sheet, note, { background = 'transparent' } = {}) {
  const DETAILS = (sheet.details || []).map((d, i) => `${i + 1}. ${d}`).join('\n') || '(none: follow the reference images)';
  const bg = BACKGROUNDS[background] || BACKGROUNDS.transparent;
  // Single sheets (including the nine faces) can be requested without drafting the settings first.
  const look = [sheet.look, sheet.description].filter(Boolean).join('. ');
  const vars = { NAME: sheet.romaji ? `${sheet.romaji} (${sheet.name})` : sheet.name, LOOK: look, PERSONALITY: sheet.personality, NOTES: sheet.notes, ATTACK: sheet.attack, SKILL: sheet.skill, DETAILS, BACKGROUND: asset === 'portrait' ? bg.portrait : asset.startsWith('cutin-') ? bg.cutin : bg.arena };
  let body;
  if (asset === 'portrait') {
    const FACES_TEXT = FACES.map(([k, d], i) => `${i + 1}. ${(sheet.faces && sheet.faces[k]) || d}`).join('\n');
    body = fill(fs.readFileSync(path.join(PROMPTS, 'portrait.txt'), 'utf8'), { ...vars, FACES: FACES_TEXT });
  } else if (asset.startsWith('cutin-')) {
    const k = asset.slice(6);
    body = fill(fs.readFileSync(path.join(PROMPTS, 'cutin.txt'), 'utf8'), { ...vars, POSE: (sheet.poses && sheet.poses[k]) || CUTINS[k] });
  } else {
    const a = ANIMS.find((x) => `arena-${x.name}` === asset);
    body = fill(fs.readFileSync(path.join(PROMPTS, 'arena.txt'), 'utf8'), { ...vars, FRAMES: a.frames, ANIMATION: fill(a.text, vars) });
  }
  return note ? `${body}\nOne more instruction: ${note}\n` : body;
}

export function nextRaw(dir, asset) {
  const raw = path.join(dir, 'raw');
  fs.mkdirSync(raw, { recursive: true });
  // Shared characters can have just the last revision, e.g. -v4 without v1 to v3.
  const last = latestRaw(dir, asset);
  const n = last ? Number(/-v(\d+)\.png$/.exec(last)?.[1] || 1) + 1 : 1;
  return path.join(raw, n === 1 ? `${asset}.png` : `${asset}-v${n}.png`);
}
export function latestRaw(dir, asset) {
  const raw = path.join(dir, 'raw');
  if (!fs.existsSync(raw)) return null;
  const re = new RegExp(`^${asset}(?:-v(\\d+))?\\.png$`);
  let best = null;
  for (const f of fs.readdirSync(raw)) {
    const m = re.exec(f);
    if (m && (!best || Number(m[1] || 1) > best.v)) best = { v: Number(m[1] || 1), file: path.join(raw, f) };
  }
  return best && best.file;
}


// the instructions around an asset's prompt: draw, check against the checklist and the references,
// redraw up to 3 times, save. save: how the picture is kept (copy it to a path, or name it on a FINAL line).
// background: 'transparent' or 'flat' (the backend's: server/characters/backends.js)
export function jobPrompt({ asset, sheet, note = '', drawing, save, extra = [], background = 'transparent' }) {
  const flat = background === 'flat';
  const guide = drawing?.hostGuide;
  const references = guide
    ? `Image ${guide} shows a DIFFERENT character. ${guide === 1 ? 'Follow its illustration style, shapes and proportions.' : 'Match the approved pose in Image 1 first. Consult the other character only for compatible drawing technique.'} Match the target identity to the written description and the other images, if present. Exclude Image ${guide} from all identity checks.`
    : 'The attached images are reference images of the character (not edit targets): match the character design exactly.';
  return [
    'You are making a game asset for Crunch Code. Use your built-in image generation tool to generate the image described by the prompt below.',
    `${references} ${flat ? 'Ask for the flat one-colour background described in the prompt (pure magenta, or pure green), never a checkerboard that stands for transparency, and keep the character away from the edges.' : 'Ask for a transparent background.'}`,
    ...extra,
    '',
    `CHECK YOUR IMAGE BEFORE YOU SAVE IT. After each generation, open the generated image and look at it closely next to the reference images. Go through the checklist under "Details that must match" item by item: zoom in on every accessory and pattern, count stripes and rings, and compare the colour, direction, shape and position of each part with the reference images themselves (the checklist is the minimum, not the whole list). Also check the pose, the framing, the facing and ${flat ? 'the flat one-colour background asked for in the prompt (no checkerboard, no gradient or floor, nothing touching the edges)' : 'the transparent background asked for in the prompt'}.`,
    drawing ? 'Generate this image ONCE. Do not regenerate it. Report issues for each affected part so the artist can choose what to redraw.' :
      'If any item is wrong, generate again and name the exact correction in the new image prompt (for example "the scarf has exactly three cyan stripes in each group"). Make at most 3 generations in total and keep the one that passes the most items.',
    save,
    'Reply with the saved path, the pixel size, how many generations you made, and then one line per checklist item in the form "N. OK", "N. WRONG: what is still off", or "N. SKIP: not in the frame" for an item this framing does not show at all (for example boots in a bust). Never SKIP an item that is visible, even partly: check what is visible.',
    ...(drawing ? [`Start each check line with the exact part ID in brackets, for example [${drawing.keys[0]}]. Valid IDs: ${drawing.keys.join(', ')}.`] : []),
    ...(asset.startsWith('cutin-') && (sheet.compare || []).length ? [boxAsk(sheet)] : []),
    '',
    'PROMPT:',
    drawing ? drawing.prompt : promptFor(asset, sheet, note, { background }),
  ].join('\n');
}

// the reference images an asset is drawn from: the character's refs, plus the idle sheet for the other
// animations (one look, size and style) and the go cut-in for the portrait faces
export function inputsFor(dir, sheet, asset) {
  const refs = (sheet.refs || []).map((r) => path.join(dir, r)).filter((r) => fs.existsSync(r));
  const idle = asset.startsWith('arena-') && asset !== 'arena-idle' ? latestRaw(dir, 'arena-idle') : null;
  const face = asset === 'portrait' ? latestRaw(dir, 'cutin-go') : null;
  const extra = [];
  if (idle) extra.push(`Image ${refs.length + 1} is this character's idle sprite sheet: draw the new animation in exactly that pixel-art style, size, proportions and palette.`);
  if (face) extra.push(`Image ${refs.length + 1} is one of this character's cut-ins: draw the faces with the same face, the same details and the same pixel-art style.`);
  return { images: [...refs, ...(idle ? [idle] : []), ...(face ? [face] : [])], extra };
}

// what the backend's check report says is still off ("N. WRONG: …" lines)
export function wrongLines(report) {
  if (!report || !fs.existsSync(report)) return null;
  const own = fs.readFileSync(report, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /WRONG/i.test(l));
  // plus what the side-by-side count found (countCheck), when it ran, and whether the background came out
  // (noteBackdrop: <raw>.bg.txt)
  const bg = report.replace(/\.check\.txt$/, '.bg.txt');
  const backdrop = fs.existsSync(bg) ? fs.readFileSync(bg, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^BG\. WRONG/.test(l)) : [];
  return [...backdrop, ...own, ...countIssues(report.replace(/\.check\.txt$/, '.count.txt'))];
}

// draw assets with a backend, at most `jobs` at a time.
// target(asset) → where the picture goes (default: the next raw/<asset>-vN.png)
// onStart(asset) / onDone(result) report progress; result = { asset, ok, file, report, wrong, secs, error }
export async function generate({ dir, sheet, assets, backend, note = '', jobs = 2, signal, target = null, onStart = () => {}, onDone = () => {} }) {
  const queue = [...assets];
  const results = [];
  const worker = async () => {
    for (;;) {
      if (signal && signal.aborted) return;
      const asset = queue.shift();
      if (!asset) return;
      const file = target ? target(asset) : nextRaw(dir, asset);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const report = file.replace(/\.png$/, '.check.txt');
      const { images, extra } = inputsFor(dir, sheet, asset);
      const t0 = Date.now();
      onStart(asset);
      let error = '';
      try {
        const r = await backend.draw({ asset, sheet, note, extra, images, cwd: dir, file, report, signal });
        error = r && r.error ? r.error : '';
      } catch (err) {
        error = String((err && err.message) || err);
      }
      const ok = fs.existsSync(file);
      // whether the background comes out of this picture (shown with the self-check's lines)
      if (ok) noteBackdrop(file, asset);
      const res = { asset, ok, file, report, wrong: wrongLines(report), secs: Math.round((Date.now() - t0) / 1000), error: ok ? '' : error || 'no image was saved' };
      results.push(res);
      onDone(res);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  return results;
}

// ── comparing the details with the reference ────────────────────────────
// character.json "compare" lists parts of the reference images (a label and a box). Codex reports where the
// same parts are in a cut-in ("BOX <label>: x y w h"); import puts each pair side by side in
// art/characters/<id>/compare/, so a person can check the details at a glance.
export function boxAsk(sheet, size) {
  const labels = sheet.compare.map((c) => c.label).join(', ');
  return `Also mark where these parts are in the saved image: ${labels}. For each part that is visible, add one line "BOX <label>: x y w h" with the pixel box of that part in the saved PNG${size ? ` (${size})` : ''}: x and y are the top-left corner, measured from the top-left of the image. Make each box a little larger than the part. Measure on the file itself (you may run a short script to check the numbers).`;
}

export function readBoxes(rawFile) {
  const boxes = {};
  for (const ext of ['.check.txt', '.boxes.txt']) {
    const f = rawFile.replace(/\.png$/, ext);
    if (!fs.existsSync(f)) continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/BOX\s+([^:\n]+?)\s*:\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi)) {
      boxes[m[1].trim().toLowerCase()] = [+m[2], +m[3], +m[4], +m[5]];
    }
  }
  return boxes;
}

// a box of an image, scaled (nearest neighbour) to a height, transparent parts over the sheet colour
function cropTo(img, [x, y, w, h], H) {
  x = Math.max(0, Math.min(img.width - 1, x));
  y = Math.max(0, Math.min(img.height - 1, y));
  w = Math.max(1, Math.min(img.width - x, w));
  h = Math.max(1, Math.min(img.height - y, h));
  const k = H / h;
  const out = blank(Math.max(1, Math.round(w * k)), H);
  for (let oy = 0; oy < H; oy++) {
    for (let ox = 0; ox < out.width; ox++) {
      const s = ((y + Math.min(h - 1, (oy / k) | 0)) * img.width + x + Math.min(w - 1, (ox / k) | 0)) * 4;
      const d = (oy * out.width + ox) * 4;
      const a = img.data[s + 3] / 255;
      out.data[d] = img.data[s] * a + 22 * (1 - a);
      out.data[d + 1] = img.data[s + 1] * a + 24 * (1 - a);
      out.data[d + 2] = img.data[s + 2] * a + 30 * (1 - a);
      out.data[d + 3] = 255;
    }
  }
  return out;
}

const refCache = new Map();
// the parts that make it onto a picture's compare sheet, top to bottom: the ones the picture has a box for
function compareParts(dir, sheet, rawFile) {
  const boxes = readBoxes(rawFile);
  const parts = [];
  for (const c of sheet.compare || []) {
    const L = c.label.toLowerCase();
    const b = boxes[L] || boxes[Object.keys(boxes).find((k) => k.startsWith(L))]; // "toggle button upper" counts as "toggle button"
    if (b && fs.existsSync(path.join(dir, c.ref))) parts.push({ ...c, at: b });
  }
  return parts;
}

function compareSheet(dir, sheet, rawFile, img, outFile) {
  const rows = [];
  for (const c of compareParts(dir, sheet, rawFile)) {
    const refFile = path.join(dir, c.ref);
    if (!refCache.has(refFile)) refCache.set(refFile, decodePNG(fs.readFileSync(refFile)));
    const pad = (v, n) => [v[0] - n * v[2], v[1] - n * v[3], v[2] * (1 + 2 * n), v[3] * (1 + 2 * n)].map(Math.round);
    rows.push([cropTo(refCache.get(refFile), c.box, 200), cropTo(img, pad(c.at, 0.06), 200)]);
  }
  if (!rows.length) return 0;
  const W = Math.max(...rows.map(([a, b]) => a.width + b.width)) + 40;
  const out = blank(W, rows.length * 216 + 16);
  for (let i = 0; i < out.data.length; i += 4) { out.data[i] = 40; out.data[i + 1] = 42; out.data[i + 2] = 50; out.data[i + 3] = 255; }
  rows.forEach(([a, b], i) => {
    blit(a, out, 12, 12 + i * 216);
    blit(b, out, 28 + a.width, 12 + i * 216);
  });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, encodePNG(out));
  return rows.length;
}

// counting, side by side. The compare sheet puts each part of a reference image next to the same part of
// the new picture; the backend only counts what repeats (stripes per group, rings, toggles, cords…) on both
// sides and says where they differ. It counts on the reference itself, so a wrong number in the settings
// (a draft that read two stripes where there are three) is caught as well. The answer is kept next to
// the picture (<raw>.count.txt); its differences join the picture's "still off" list (wrongLines).
export async function countCheck({ dir, sheet, asset, backend, signal }) {
  const raw = latestRaw(dir, asset);
  const cmp = path.join(dir, 'compare', `${asset}.png`);
  if (!raw || !backend.look || !fs.existsSync(cmp) || fs.statSync(cmp).mtimeMs < fs.statSync(raw).mtimeMs) return null;
  const parts = compareParts(dir, sheet, raw);
  if (!parts.length) return null;
  const out = raw.replace(/\.png$/, '.count.txt');
  const prompt = [
    `The attached image is a comparison sheet for the character ${sheet.romaji || sheet.name}. Do not create or change any file.`,
    `It has ${parts.length} row(s). In each row the LEFT crop comes from the reference image (that one is correct) and the RIGHT crop shows the same part in a new picture. The rows, top to bottom:`,
    ...parts.map((c, i) => `${i + 1}. ${c.label}`),
    'For each row, zoom in on BOTH crops and count only what repeats INSIDE ONE UNIT, so the count does not depend on how much of the part each crop shows:',
    '- the lines in one stripe group, the rings of one badge, the cords and the tabs of one toggle, the buttons in one row.',
    '- Never count how many units are visible (how many toggles, stripe groups or badges a crop happens to show): the two crops are framed differently.',
    '- Ignore hair strands and locks, facial marks, folds, shading, the outline shape of emblems and logos, and anything drawn too small to count.',
    '- Direction (vertical, horizontal, diagonal): report it only when it plainly differs, like vertical against horizontal. A slight tilt from a fold or the viewing angle is the SAME.',
    ...((sheet.details || []).length
      ? [
          '- The owner\'s checklist below is the final word, above the reference crops (a crop can come from a small swatch that is drawn simplified):',
          '  - When it states a count, compare the new picture with that count and write "reference <n> (checklist)". When it says a count may vary, write SAME for that count.',
          '  - When it states a direction (for example vertical, not diagonal), check that direction strictly on the new picture: a diagonal line where the checklist says vertical is a DIFF.',
          ...sheet.details.map((d, i) => `  ${i + 1}. ${d}`),
        ]
      : []),
    'Write at most 3 lines per row, the most important first. Reply with only these lines:',
    'COUNT <row>: <what> | reference <number or direction> | new <number or direction> | SAME',
    'Write DIFF instead of SAME when they differ, and NOT SHOWN when the right crop does not show that thing at all. A row with nothing countable: COUNT <row>: nothing to count | reference - | new - | SAME',
  ].join('\n');
  await backend.look({ prompt, images: [cmp], cwd: dir, out, signal });
  // the row names go first, so the lines can be read later without the settings at hand
  const said = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  fs.writeFileSync(out, `PARTS: ${parts.map((c) => c.label.replace(/[|\n]/g, ' ')).join(' | ')}\n${said}`);
  return { file: out, parts: parts.length, diffs: countIssues(out) };
}

// the differences a count check found, as lines like the self-check's own ("C2. WRONG: …")
export function countIssues(file) {
  if (!file || !fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const head = text.match(/^PARTS:\s*(.*)$/m);
  const labels = head ? head[1].split('|').map((x) => x.trim()) : null;
  const out = [];
  for (const m of text.matchAll(/^\s*COUNT\s+(\d+)\s*:\s*([^|\n]+?)\s*\|\s*reference\s+([^|\n]+?)\s*\|\s*new\s+([^|\n]+?)\s*\|\s*(DIFF)\b/gim)) {
    const label = labels && labels[Number(m[1]) - 1] ? `${labels[Number(m[1]) - 1]} · ` : '';
    out.push(`C${m[1]}. WRONG (count): ${label}${m[2]}: reference ${m[3]}, new ${m[4]}`);
  }
  return out;
}

// for images that have no BOX lines yet (made before, or drawn by hand): ask Codex only to find the parts

// for images that have no BOX lines yet: ask the backend only to find the parts (read-only)
export async function locate({ dir, sheet, assets, backend, signal }) {
  if (!(sheet.compare || []).length || !backend.look) return [];
  const found = [];
  for (const asset of assets) {
    const f = latestRaw(dir, asset);
    if (!f) continue;
    const img = decodePNG(fs.readFileSync(f));
    const prompt = [`The attached image is a picture of ${sheet.romaji || sheet.name}. Do not create or change any file.`, boxAsk(sheet, `${img.width} x ${img.height} pixels`), 'Reply with only the BOX lines.'].join('\n');
    await backend.look({ prompt, images: [f], cwd: dir, out: f.replace(/\.png$/, '.boxes.txt'), signal });
    found.push({ asset, parts: Object.keys(readBoxes(f)).length });
  }
  return found;
}

// ── turning a generated image into clean pixel art ─────────────────────────
const px = (img, x, y) => (y * img.width + x) * 4;

// opaque = the character. Real alpha if the image has it, else the background colour seen from the edges
// (backdropMask: a picture with no transparency, also a checkerboard, a key colour and a character at the border).
// Which pixels belong to the character. Start from the alpha channel when the image has one, then grow the
// background in through smooth colour changes, starting from the image border
// and, for a sprite sheet, from the lines between its cells (where no character should be). A flat
// backdrop, a gradient or a soft glow changes little from pixel to pixel; the character's outline is a
// sharp step, so the growth stops there and colours inside the character survive. This also catches a
// backdrop drawn on an image that does have transparency around it (the image AI sometimes does that).
export function maskOf(img, { cols = 1, rows = 1 } = {}) {
  if (img.width * img.height >= 262144) {
    const fast = maskOfViaRust(img, { cols, rows });
    if (fast) return fast;
  }
  const { width: w, height: h, data } = img;
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
  const mask = new Uint8Array(w * h);
  const alpha = clear > w * h * 0.05;
  // no transparency (a JPEG, an opaque PNG): backdropMask
  if (!alpha) return backdropMask(img);
  for (let i = 0; i < w * h; i++) mask[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
  const step = (p, q) => Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
  const stack = [];
  // Seeds, one cell edge at a time. Without alpha the backdrop is everywhere, so the image border is enough.
  // With alpha, an edge only seeds when a backdrop covers most of it: a character that pokes across a
  // cell line (a big head, a raised hand) covers only a short stretch, and must not be eaten from there.
  const edge = (pts) => {
    if (alpha && pts.filter((i) => mask[i]).length < pts.length * 0.7) return;
    for (const i of pts) stack.push(i, -1);
  };
  const xs = Array.from({ length: cols + 1 }, (_, c) => Math.min(w - 1, Math.round((c * w) / cols)));
  const ys = Array.from({ length: rows + 1 }, (_, r) => Math.min(h - 1, Math.round((r * h) / rows)));
  const run = (x0, y0, x1, y1) => {
    const pts = [];
    if (y0 === y1) for (let x = x0; x <= x1; x++) pts.push(y0 * w + x);
    else for (let y = y0; y <= y1; y++) pts.push(y * w + x0);
    return pts;
  };
  for (const [ri, y] of ys.entries()) {
    if (!alpha && ri > 0 && ri < rows) continue;
    for (let c = 0; c < cols; c++) edge(run(xs[c], y, xs[c + 1], y));
  }
  for (const [ci, x] of xs.entries()) {
    if (!alpha && ci > 0 && ci < cols) continue;
    for (let r = 0; r < rows; r++) edge(run(x, ys[r], x, ys[r + 1]));
  }
  while (stack.length) {
    const from = stack.pop();
    const i = stack.pop();
    if (!mask[i] || (from >= 0 && step(i * 4, from * 4) > 26)) continue;
    mask[i] = 0;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) stack.push(i - 1, i);
    if (x < w - 1) stack.push(i + 1, i);
    if (y > 0) stack.push(i - w, i);
    if (y < h - 1) stack.push(i + w, i);
  }
  return mask;
}

const STEP_MAX = 26; // the colour step (r + g + b) the growth goes through: a backdrop changes less, an outline more

// A picture with no transparency: which pixels are the backdrop, seen from the picture's border. Grok Build and
// Antigravity return JPEG, and an image AI asked for "transparent" may paint a checkerboard or a gradient instead.
//   1. the border's colours, in groups (colours within 40 of each other): the biggest group is the backdrop colour.
//      A border pixel is a seed when a walk along the border reaches it from that colour through small steps (a
//      gradient changes little from pixel to pixel), so a character touching the border is no seed. When no group
//      covers a fifth of the border, every border pixel is a seed (as before)
//   2. a checkerboard (the two biggest groups alternate 12 times or more along the border): a step between two
//      colours of that pair does not stop the growth
//   3. a key colour (the backdrop is pure magenta or pure green, what the flat-background words ask for): every
//      pixel near it goes, also in holes the growth cannot reach (between an arm and the body), then a one-pixel
//      fringe tinted towards it next to the backdrop (JPEG blurs the edge)
//   4. the growth from the seeds through steps of at most STEP_MAX (or inside the checkerboard's pair)
function backdropMask(img) {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h).fill(1);
  const diff = (p, c) => Math.abs(data[p] - c[0]) + Math.abs(data[p + 1] - c[1]) + Math.abs(data[p + 2] - c[2]);
  const step = (p, q) => Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
  // the border, once around
  const ring = [];
  for (let x = 0; x < w; x++) ring.push(x);
  for (let y = 1; y < h; y++) ring.push(y * w + w - 1);
  for (let x = w - 2; x >= 0; x--) ring.push((h - 1) * w + x);
  for (let y = h - 2; y >= 1; y--) ring.push(y * w);
  const N = ring.length;
  // its colours in groups (bins of 16 levels a channel, then bins within 40 of a bigger group's colour join it)
  const bins = new Map();
  for (const i of ring) {
    const p = i * 4;
    const k = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
    const b = bins.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    b.n++;
    b.r += data[p];
    b.g += data[p + 1];
    b.b += data[p + 2];
    bins.set(k, b);
  }
  const groups = [];
  for (const b of [...bins.values()].sort((x, y) => y.n - x.n)) {
    const c = [b.r / b.n, b.g / b.n, b.b / b.n];
    const g = groups.find((x) => Math.abs(x.c[0] - c[0]) + Math.abs(x.c[1] - c[1]) + Math.abs(x.c[2] - c[2]) <= 40);
    if (g) g.n += b.n;
    else groups.push({ c, n: b.n });
  }
  groups.sort((x, y) => y.n - x.n);
  const [A, B] = groups;
  const near = (p, c) => diff(p, c) <= 48;
  // a checkerboard: the two biggest groups alternate along the border
  let pair = null;
  if (A && B && A.n + B.n >= N * 0.7 && B.n >= N * 0.15) {
    let flips = 0;
    let last = '';
    for (const i of ring) {
      const s = near(i * 4, A.c) ? 'a' : near(i * 4, B.c) ? 'b' : '';
      if (s && last && s !== last) flips++;
      if (s) last = s;
    }
    if (flips >= 12) pair = [A.c, B.c];
  }
  // inside the pair: every channel between the two colours, with 24 to spare (JPEG blurs the squares' edges)
  const inPair = (p) => !!pair && [0, 1, 2].every((k) => data[p + k] >= Math.min(pair[0][k], pair[1][k]) - 24 && data[p + k] <= Math.max(pair[0][k], pair[1][k]) + 24);
  // seeds: the border pixels reached along the border from the backdrop colour (both ways, around twice)
  const seed = new Uint8Array(N);
  if (!A || A.n < N * 0.2) seed.fill(1);
  else {
    for (let j = 0; j < N; j++) if (near(ring[j] * 4, A.c) || inPair(ring[j] * 4)) seed[j] = 1;
    const join = (a, b) => {
      if (!seed[a] && seed[b] && (step(ring[a] * 4, ring[b] * 4) <= STEP_MAX || (inPair(ring[a] * 4) && inPair(ring[b] * 4)))) seed[a] = 1;
    };
    for (let j = 1; j < 2 * N; j++) join(j % N, (j - 1) % N);
    for (let j = 2 * N - 2; j >= 0; j--) join(j % N, (j + 1) % N);
  }
  const stack = [];
  for (let j = 0; j < N; j++) if (seed[j]) stack.push(ring[j], -1);
  while (stack.length) {
    const from = stack.pop();
    const i = stack.pop();
    if (!mask[i]) continue;
    if (from >= 0 && step(i * 4, from * 4) > STEP_MAX && !(inPair(i * 4) && inPair(from * 4))) continue;
    mask[i] = 0;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) stack.push(i - 1, i);
    if (x < w - 1) stack.push(i + 1, i);
    if (y > 0) stack.push(i - w, i);
    if (y < h - 1) stack.push(i + w, i);
  }
  // a key colour: the backdrop's own shade of it (an AI's "magenta" may be 250, 8, 246)
  const key = A && A.n >= N * 0.4 ? (A.c[0] >= 170 && A.c[2] >= 170 && A.c[1] <= 100 && Math.abs(A.c[0] - A.c[2]) <= 80 ? 'magenta' : A.c[1] >= 170 && A.c[0] <= 110 && A.c[2] <= 110 ? 'green' : null) : null;
  if (key) {
    for (let i = 0; i < w * h; i++) if (mask[i] && diff(i * 4, A.c) <= 120) mask[i] = 0;
    const tinted = key === 'magenta' ? (p) => data[p] - data[p + 1] > 50 && data[p + 2] - data[p + 1] > 50 : (p) => data[p + 1] - data[p] > 50 && data[p + 1] - data[p + 2] > 50;
    const fringe = [];
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || !tinted(i * 4)) continue;
      const x = i % w;
      const y = (i / w) | 0;
      if ((x > 0 && !mask[i - 1]) || (x < w - 1 && !mask[i + 1]) || (y > 0 && !mask[i - w]) || (y < h - 1 && !mask[i + w])) fringe.push(i);
    }
    for (const i of fringe) mask[i] = 0;
  }
  return mask;
}

// ── did the backdrop come out? ──────────────────────────────────────────
// The picture's outer band (6 % of its shorter side, at least 4 px) should be nearly all backdrop after the mask. A
// side still more than 35 % covered counts; two such sides, or more than half of the whole band, mean the backdrop
// is still there (a character touching one edge, like a bust cut at the bottom, is one side). Less than 1.5 % of the
// picture left means the growth went into the character (a backdrop close to its outline colour).
// → lines in the form of the self-check's ("BG. WRONG (…): …"); [] when it came out
export function backdropIssues(img, mask) {
  const { width: w, height: h } = img;
  const b = Math.max(4, Math.round(Math.min(w, h) * 0.06));
  const pct = (f) => `${Math.round(f * 100)}%`;
  const count = (x0, y0, x1, y1) => {
    let on = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) on += mask[y * w + x];
    return { on, n: Math.max(1, (x1 - x0) * (y1 - y0)) };
  };
  const parts = { top: count(0, 0, w, b), bottom: count(0, h - b, w, h), left: count(0, b, b, h - b), right: count(w - b, b, w, h - b) };
  const band = Object.values(parts).reduce((s, p) => ({ on: s.on + p.on, n: s.n + p.n }), { on: 0, n: 0 });
  const covered = Object.entries(parts).filter(([, p]) => p.on / p.n > 0.35);
  let all = 0;
  for (let i = 0; i < w * h; i++) all += mask[i];
  const out = [];
  if (covered.length >= 2 || band.on / band.n > 0.5) out.push(`BG. WRONG (background left): the background is still there around the picture (outer band ${pct(band.on / band.n)} covered; ${covered.map(([k, p]) => `${k} ${pct(p.on / p.n)}`).join(', ') || '—'}). Redraw it on one flat colour, or with real transparency.`);
  if (all < w * h * 0.015) out.push(`BG. WRONG (character lost): almost nothing was left after the background was taken out (${pct(all / (w * h))} of the picture): the background is probably close to the character's outline colour. Redraw it on one flat colour the character does not use.`);
  return out;
}

// how an asset's picture is split into cells (a sprite sheet: the arena 3×2, the portrait 3×3)
export const gridOf = (asset) => (asset === 'portrait' ? { cols: 3, rows: 3 } : String(asset).startsWith('arena-') ? { cols: 3, rows: 2 } : { cols: 1, rows: 1 });

// the backdrop check of one raw picture, kept next to it (<raw>.bg.txt) for wrongLines; when the backdrop came out
// there is no such file. img / mask: when the caller has them already (importCharacter)
export function noteBackdrop(file, asset, img = null, mask = null) {
  const out = file.replace(/\.png$/, '.bg.txt');
  try {
    const im = img || decodePNG(fs.readFileSync(file));
    const nativeFace = asset === 'portrait' && finishedFaceMask(im, 3);
    const lines = backdropIssues(im, mask || nativeFace || maskOf(im, gridOf(asset)))
      .filter((line) => !nativeFace || !line.startsWith('BG. WRONG (background left)'));
    if (lines.length) fs.writeFileSync(out, `${lines.join('\n')}\n`);
    else fs.rmSync(out, { force: true });
    return lines;
  } catch {
    return [];
  }
}

// the size of one art pixel in image pixels: colour edges line up on a grid of that size
function pixelSize(img, mask) {
  const { width: w, height: h, data } = img;
  const edges = [];
  for (let y = 0; y < h; y += 3) {
    for (let x = 1; x < w; x++) {
      const i = y * w + x;
      if (!mask[i] && !mask[i - 1]) continue;
      const a = i * 4, b = (i - 1) * 4;
      const d = mask[i] !== mask[i - 1] ? 999 : Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
      if (d > 60) edges.push(x);
    }
  }
  if (edges.length < 50) return { p: Math.max(1, Math.round(w / 128)), phase: 0, score: 0 };
  let best = [];
  for (let p = 3; p <= 48; p++) {
    const hist = new Array(p).fill(0);
    for (const x of edges) hist[x % p]++;
    let top = 0, phase = 0;
    for (let k = 0; k < p; k++) {
      const s = hist[k] + hist[(k + 1) % p] * 0.5 + hist[(k + p - 1) % p] * 0.5;
      if (s > top) { top = s; phase = k; }
    }
    best.push({ p, phase, score: top / edges.length });
  }
  const max = Math.max(...best.map((b) => b.score));
  // a grid of p also fits p/2, p/3 …: take the largest size that fits nearly as well as the best
  const pick = best.filter((b) => b.score >= max * 0.9).sort((a, b) => b.p - a.p)[0];
  return pick;
}

// one colour per art pixel: the most common colour in its block (transparent if the block is mostly empty)
function downsample(img, mask, p, phase, x0, y0, x1, y1) {
  const { width: w, data } = img;
  const ax0 = Math.ceil((x0 - phase) / p), ay0 = Math.ceil((y0 - phase) / p);
  const aw = Math.floor((x1 - phase) / p) - ax0, ah = Math.floor((y1 - phase) / p) - ay0;
  const out = blank(Math.max(1, aw), Math.max(1, ah));
  for (let ay = 0; ay < ah; ay++) {
    for (let ax = 0; ax < aw; ax++) {
      const bx = Math.round(phase + (ax0 + ax) * p), by = Math.round(phase + (ay0 + ay) * p);
      const counts = new Map();
      let opaque = 0, total = 0;
      const m = Math.max(1, Math.floor(p * 0.2)); // skip the block's edges, where neighbours bleed in
      for (let y = by + m; y < by + p - m; y++) {
        for (let x = bx + m; x < bx + p - m; x++) {
          if (x < 0 || y < 0 || x >= w || y >= img.height) continue;
          total++;
          const i = y * w + x;
          if (!mask[i]) continue;
          opaque++;
          const k = ((data[i * 4] >> 3) << 10) | ((data[i * 4 + 1] >> 3) << 5) | (data[i * 4 + 2] >> 3);
          const c = counts.get(k) || [0, 0, 0, 0];
          c[0]++; c[1] += data[i * 4]; c[2] += data[i * 4 + 1]; c[3] += data[i * 4 + 2];
          counts.set(k, c);
        }
      }
      if (!total || opaque < total * 0.5) continue;
      let top = null;
      for (const c of counts.values()) if (!top || c[0] > top[0]) top = c;
      const o = (ay * out.width + ax) * 4;
      out.data[o] = top[1] / top[0]; out.data[o + 1] = top[2] / top[0]; out.data[o + 2] = top[3] / top[0]; out.data[o + 3] = 255;
    }
  }
  return out;
}

// for shrinking finer art down to the size the game needs: each art pixel is the average of its block,
// except that a block with enough dark outline in it stays dark (so the outline survives the shrink)
function downsampleArea(img, mask, p, x0, y0, x1, y1) {
  const { width: w, data } = img;
  const aw = Math.max(1, Math.floor((x1 - x0) / p)), ah = Math.max(1, Math.floor((y1 - y0) / p));
  const out = blank(aw, ah);
  for (let ay = 0; ay < ah; ay++) {
    for (let ax = 0; ax < aw; ax++) {
      const bx0 = Math.round(x0 + ax * p), by0 = Math.round(y0 + ay * p);
      const bx1 = Math.round(x0 + (ax + 1) * p), by1 = Math.round(y0 + (ay + 1) * p);
      let total = 0, opaque = 0;
      const dark = [0, 0, 0, 0];
      const light = [0, 0, 0, 0];
      for (let y = by0; y < by1 && y < img.height; y++) {
        for (let x = bx0; x < bx1 && x < w; x++) {
          total++;
          const i = y * w + x;
          if (!mask[i]) continue;
          opaque++;
          const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
          const acc = 0.2126 * r + 0.7152 * g + 0.0722 * b < 60 ? dark : light;
          acc[0]++; acc[1] += r; acc[2] += g; acc[3] += b;
        }
      }
      if (!total || opaque < total * 0.45) continue;
      const use = dark[0] >= opaque * 0.3 || !light[0] ? dark : light;
      const o = (ay * aw + ax) * 4;
      out.data[o] = use[1] / use[0]; out.data[o + 1] = use[2] / use[0]; out.data[o + 2] = use[3] / use[0]; out.data[o + 3] = 255;
    }
  }
  return out;
}

// one shared palette of at most k colours (k-means over every opaque pixel of every image given)
function reducePalette(images, k) {
  const pts = [];
  for (const im of images) for (let i = 0; i < im.data.length; i += 4) if (im.data[i + 3]) pts.push([im.data[i], im.data[i + 1], im.data[i + 2]]);
  if (!pts.length) return;
  const freq = new Map();
  for (const p of pts) {
    const key = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
    freq.set(key, (freq.get(key) || []).concat([p]));
  }
  // start from colours that are far apart (weighted a little by how common they are), so a small but
  // distinct area (skin, glowing eyes) keeps its own colour instead of melting into a big neighbour
  const groups = [...freq.values()].map((g) => ({ n: g.length, c: [0, 1, 2].map((c) => g.reduce((s, p) => s + p[c], 0) / g.length) })).sort((a, b) => b.n - a.n);
  const dist = (a, b) => (a[0] - b[0]) ** 2 * 0.3 + (a[1] - b[1]) ** 2 * 0.59 + (a[2] - b[2]) ** 2 * 0.11;
  let cents = [groups[0].c];
  const minD = groups.map((g) => dist(g.c, groups[0].c));
  while (cents.length < Math.min(k, groups.length)) {
    let bi = -1, bs = -1;
    groups.forEach((g, i) => {
      const s = minD[i] * Math.sqrt(g.n);
      if (s > bs) { bs = s; bi = i; }
    });
    if (bs <= 0) break;
    cents.push(groups[bi].c);
    groups.forEach((g, i) => (minD[i] = Math.min(minD[i], dist(g.c, groups[bi].c))));
  }
  const near = (p) => {
    let bi = 0, bd = Infinity;
    cents.forEach((c, i) => {
      const d = (p[0] - c[0]) ** 2 * 0.3 + (p[1] - c[1]) ** 2 * 0.59 + (p[2] - c[2]) ** 2 * 0.11;
      if (d < bd) { bd = d; bi = i; }
    });
    return bi;
  };
  for (let it = 0; it < 8; it++) {
    const sum = cents.map(() => [0, 0, 0, 0]);
    for (const p of pts) {
      const s = sum[near(p)];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    }
    cents = cents.map((c, i) => (sum[i][3] ? [sum[i][0] / sum[i][3], sum[i][1] / sum[i][3], sum[i][2] / sum[i][3]] : c));
  }
  for (const im of images) {
    for (let i = 0; i < im.data.length; i += 4) {
      if (!im.data[i + 3]) continue;
      const c = cents[near([im.data[i], im.data[i + 1], im.data[i + 2]])];
      im.data[i] = c[0]; im.data[i + 1] = c[1]; im.data[i + 2] = c[2];
    }
  }
  return cents.length;
}

function bbox(im) {
  let x0 = im.width, y0 = im.height, x1 = -1, y1 = -1;
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) if (im.data[(y * im.width + x) * 4 + 3]) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}
function crop(im, b, pad = 0) {
  const out = blank(b.x1 - b.x0 + 1 + pad * 2, b.y1 - b.y0 + 1 + pad * 2);
  blit(im, out, pad - b.x0, pad - b.y0);
  return out;
}
export function blit(src, dst, dx, dy) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const s = (y * src.width + x) * 4;
      if (!src.data[s + 3]) continue;
      const tx = x + dx, ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height) continue;
      const d = (ty * dst.width + tx) * 4;
      dst.data[d] = src.data[s]; dst.data[d + 1] = src.data[s + 1]; dst.data[d + 2] = src.data[s + 2]; dst.data[d + 3] = src.data[s + 3];
    }
  }
}
export function scale(im, n) {
  const out = blank(im.width * n, im.height * n);
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    const s = (((y / n) | 0) * im.width + ((x / n) | 0)) * 4;
    const d = (y * out.width + x) * 4;
    out.data[d] = im.data[s]; out.data[d + 1] = im.data[s + 1]; out.data[d + 2] = im.data[s + 2]; out.data[d + 3] = im.data[s + 3];
  }
  return out;
}
// the 1-bit screen stage, to check that the character still reads in black and white
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function mono(im) {
  const out = blank(im.width, im.height);
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
    const i = (y * im.width + x) * 4;
    if (!im.data[i + 3]) continue;
    const L = (0.2126 * im.data[i] + 0.7152 * im.data[i + 1] + 0.0722 * im.data[i + 2]) / 255;
    const v = Math.min(1, Math.max(0, (L - 0.06) * 1.18)) > (BAYER[((y & 3) << 2) | (x & 3)] + 0.5) / 16 ? 241 : 14;
    out.data[i] = out.data[i + 1] = out.data[i + 2] = v;
    out.data[i + 3] = 255;
  }
  return out;
}

// only: e.g. ['portrait'] or ['cutin'] re-imports just those; the rest of the app's files stay as they were

// only: e.g. ['portrait'] or ['cutin'] re-imports just those; the rest of the app's files stay as they were
export async function importCharacterAsync({ dir, outDir, id = path.basename(dir), only = null }) {
  if (
    String(process.env.CRUNCH_IMG || '').trim().toLowerCase() !== 'off' &&
    String(process.env.CRUNCH_SH || '').trim().toLowerCase() !== 'off' &&
    isCrunchShAvailable()
  ) {
    try {
      const client = getSharedShClient();
      await client.ensureReady();
      if (client.hasFeature('crunch_img')) {
        const res = await client.imgImportCharacter({
          dir: path.resolve(dir),
          out_dir: path.resolve(outDir),
          id,
          only: Array.isArray(only) ? only : null,
          target_height: TARGET_HEIGHT,
        });
        if (res && res.manifest) return { report: res.report || [], out: res.out || outDir, manifest: res.manifest };
      }
    } catch {
      /* fall back to sync/JS implementation */
    }
  }
  return importCharacter({ dir, outDir, id, only });
}

// Recalculating a shared palette or the center of the head can change every
// frame. Copy unaffected game pixels even when a source is a light export.
function originalTiles(outDir, kind, config, cols, rows) {
  if (!config || config.file !== kind + '.png' || !Number.isInteger(config.cell)) return null;
  const file = path.join(outDir, kind + '.png');
  if (!fs.existsSync(file)) return null;
  const src = decodePNG(fs.readFileSync(file));
  const size = config.cell;
  if (src.width !== cols * size || src.height !== rows * size) return null;
  return (out, x, y, col, row) => {
    for (let j = 0; j < size; j++) {
      const i = ((row * size + j) * src.width + col * size) * 4;
      out.data.set(src.data.subarray(i, i + size * 4), ((y + j) * out.width + x) * 4);
    }
  };
}

export function importCharacter({ dir, outDir, id = path.basename(dir), only = null, frame = null }) {
  const { sheet } = loadSheet(dir);
  const keepRows = only?.some((a) => a.startsWith('arena-')) &&
    (frame || ANIMS.some((a) => !only.includes('arena-' + a.name))) && fs.existsSync(path.join(outDir, 'arena.png'));
  // The native importer always rebuilds whole sheets and rescales portraits.
  const sharedFaces = sheet.origin === 'file' && (!only || only.includes('portrait'));
  const bin = frame || keepRows || sharedFaces ? null : rustImgBin();
  if (bin) {
    try {
      const payload = JSON.stringify({
        dir: path.resolve(dir),
        out_dir: path.resolve(outDir),
        id,
        only: Array.isArray(only) ? only : null,
        target_height: TARGET_HEIGHT,
      });
      const raw = execFileSync(bin, ['img', 'import-character'], {
        input: payload,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      });
      const parsed = JSON.parse(String(raw || '').trim());
      if (parsed && parsed.manifest) {
        return { report: parsed.report || [], out: parsed.out || outDir, manifest: parsed.manifest };
      }
    } catch {
      /* fall back to JS implementation */
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const want = (name) => !only || only.some((o) => name === o || name.startsWith(`${o}-`) || o.startsWith(`${name}-`));
  // what is there already stays for every picture that has no raw to make it from (a character read
  // from a shared file may come with the app's files only)
  const before = fs.existsSync(path.join(outDir, 'character.json')) ? readJSON(path.join(outDir, 'character.json')) : {};
  const manifest = { id, name: sheet.name, romaji: sheet.romaji || '', cutins: { ...(before.cutins || {}) }, arena: before.arena || null, ...(before.portrait ? { portrait: before.portrait } : {}) };
  const report = [];
  const previews = [];

  // cut-ins: one bust each, snapped to its pixel grid, trimmed, 32 colours
  for (const k of Object.keys(CUTINS)) {
    const f = want(`cutin-${k}`) ? latestRaw(dir, `cutin-${k}`) : null;
    if (!f) continue;
    const img = decodePNG(fs.readFileSync(f));
    const mask = maskOf(img);
    const bgLeft = noteBackdrop(f, `cutin-${k}`, img, mask).length;
    const g = pixelSize(img, mask);
    let art = downsample(img, mask, g.p, g.phase, 0, 0, img.width, img.height);
    const b = bbox(art);
    if (!b) continue;
    art = crop(art, b, 1);
    const colors = reducePalette([art], 32);
    fs.writeFileSync(path.join(outDir, `cutin-${k}.png`), encodePNG(art));
    manifest.cutins[k] = `cutin-${k}.png`;
    const parts = compareSheet(dir, sheet, f, img, path.join(dir, 'compare', `cutin-${k}.png`));
    report.push(`cutin-${k}: ${path.basename(f)} ${img.width}×${img.height} → ${art.width}×${art.height} art px (pixel ${g.p}px, grid fit ${(g.score * 100) | 0}%, ${colors} colours) · ${parts ? `compare: ${parts} parts` : 'compare: no boxes (run locate)'}${bgLeft ? ' · BACKGROUND LEFT (redraw)' : ''}`);
    previews.push({ kind: 'cutin', name: k, art });
  }

  // arena: each animation is a 3×2 grid; frames are snapped, share one palette, and stand on one ground line
  const frames = [];
  for (const a of want('arena') ? ANIMS : []) {
    const f = latestRaw(dir, `arena-${a.name}`);
    if (!f) continue;
    const img = decodePNG(fs.readFileSync(f));
    const mask = maskOf(img, { cols: 3, rows: 2 });
    const bgLeft = noteBackdrop(f, `arena-${a.name}`, img, mask).length;
    const cw = img.width / 3, ch = img.height / 2;
    const heights = [];
    for (let i = 0; i < a.frames; i++) {
      const cx = Math.round((i % 3) * cw), cy = Math.round(((i / 3) | 0) * ch);
      let top = -1, bottom = -1;
      for (let y = cy; y < cy + ch && y < img.height; y++) {
        let any = false;
        for (let x = cx; x < cx + cw && x < img.width; x++) if (mask[y * img.width + x]) { any = true; break; }
        if (any) { if (top < 0) top = y; bottom = y; }
      }
      if (top >= 0) heights.push(bottom - top + 1);
    }
    heights.sort((p, q) => p - q);
    const g = { p: Math.max(2, (heights[heights.length >> 1] || ch * 0.6) / TARGET_HEIGHT), phase: 0, score: 1 };
    const got = [];
    for (let i = 0; i < a.frames; i++) {
      const cx = (i % 3) * cw, cy = ((i / 3) | 0) * ch;
      const art = downsampleArea(img, mask, g.p, cx, cy, cx + cw, cy + ch);
      const b = bbox(art);
      got.push(b ? { art: crop(art, b), b } : null);
    }
    frames.push({ a, got, file: path.basename(f), g, size: `${img.width}×${img.height}`, bgLeft });
  }
  if (frames.length) {
    reducePalette(frames.flatMap((F) => F.got.filter(Boolean).map((x) => x.art)), 24);
    const maxW = Math.max(...frames.flatMap((F) => F.got.filter(Boolean).map((x) => x.art.width)));
    const maxH = Math.max(...frames.flatMap((F) => F.got.filter(Boolean).map((x) => x.art.height)));
    const old = before.arena;
    const retain = keepRows && old?.rows && originalTiles(outDir, 'arena', old, old.cols, old.rows.length);
    const cell = Math.max(retain ? old.cell : 0, Math.ceil((Math.max(maxW, maxH) + 8) / 8) * 8);
    const feet = cell - 4;
    const cols = 6;
    const sheetImg = blank(cell * cols, cell * ANIMS.length);
    const rows = [];
    ANIMS.forEach((a, r) => {
      const F = frames.find((x) => x.a === a);
      rows.push({ name: a.name, frames: F ? a.frames : 0, fps: a.fps, loop: !!a.loop, hold: !!a.hold });
      if (!F) return;
      // vertical: jumps and knock-backs keep their motion (one shared offset); the rest stand on the line
      const lowest = Math.max(...F.got.filter(Boolean).map((x) => x.b.y1));
      const prev = retain ? old.rows.findIndex((row) => row.name === a.name) : -1;
      const changed = only?.includes('arena-' + a.name);
      F.got.forEach((x, i) => {
        if (prev >= 0 && i < old.cols && i < old.rows[prev].frames && (!changed || (frame && i + 1 !== frame))) {
          const extra = cell - old.cell;
          retain(sheetImg, i * cell + Math.floor(extra / 2), r * cell + extra, i, prev);
          return;
        }
        if (!x) return;
        const im = x.art;
        // horizontal: centre on the lower body (the legs), so a swing or a skill effect doesn't push the body sideways
        let sx = 0, n = 0;
        for (let y = Math.floor(im.height * 0.65); y < im.height; y++) for (let xx = 0; xx < im.width; xx++) if (im.data[(y * im.width + xx) * 4 + 3]) { sx += xx; n++; }
        const centre = n ? sx / n : im.width / 2;
        const dx = Math.round(cell / 2 - centre);
        const dy = a.float ? feet - im.height - (lowest - x.b.y1) : feet - im.height;
        const tile = blank(cell, cell);
        blit(im, tile, dx, dy);
        blit(tile, sheetImg, i * cell, r * cell);
      });
      report.push(`arena-${a.name}: ${F.file} ${F.size} → ${F.got.filter(Boolean).length}/${a.frames} frames (1 art pixel = ${F.g.p.toFixed(1)}px)${F.bgLeft ? ' · BACKGROUND LEFT (redraw)' : ''}`);
    });
    fs.writeFileSync(path.join(outDir, 'arena.png'), encodePNG(sheetImg));
    const stand = (frames.find((F) => F.a.name === 'idle') || frames[0]).got.filter(Boolean).map((x) => x.art.height).sort((p, q) => p - q);
    const figure = retain && !only.includes('arena-idle') && old.figure ? old.figure : stand[stand.length >> 1];
    manifest.arena = { file: 'arena.png', cell, cols, feet, figure, facing: 'right', rows };
    for (const [r, a] of ANIMS.entries()) {
      if (!frames.find((x) => x.a === a)) continue;
      const row = blank(cell * a.frames, cell);
      blit({ width: sheetImg.width, height: sheetImg.height, data: sheetImg.data }, row, 0, -r * cell);
      previews.push({ kind: 'arena', name: a.name, art: row, cell });
    }
  }
  // portrait: 9 faces, one shared palette, all heads moved by the same amount (so a blink never shifts the head)
  const pf = want('portrait') ? latestRaw(dir, 'portrait') : null;
  if (pf) {
    const img = decodePNG(fs.readFileSync(pf));
    const packed = sharedFaces && finishedFaceMask(img, 3);
    const mask = packed || maskOf(img, { cols: 3, rows: 3 });
    const bgLeft = noteBackdrop(pf, 'portrait', img, mask).length;
    const cw = img.width / 3, ch = img.height / 3;
    const hs = [];
    const cells = [];
    for (let i = 0; i < FACES.length; i++) {
      const cx = Math.round((i % 3) * cw), cy = Math.round(((i / 3) | 0) * ch);
      let top = -1, bottom = -1;
      for (let y = cy; y < cy + ch && y < img.height; y++) {
        let any = false;
        for (let x = cx; x < cx + cw && x < img.width; x++) if (mask[y * img.width + x]) { any = true; break; }
        if (any) { if (top < 0) top = y; bottom = y; }
      }
      cells.push({ cx, cy });
      if (top >= 0) hs.push(bottom - top + 1);
    }
    hs.sort((p, q) => p - q);
    const p = packed ? 1 : Math.max(2, (hs[hs.length >> 1] || ch * 0.8) / PORTRAIT_HEAD);
    const got = cells.map(({ cx, cy }) => {
      const art = downsampleArea(img, mask, p, cx, cy, cx + cw, cy + ch);
      const b = bbox(art);
      return b ? { art: crop(art, b), b } : null;
    });
    const ok = got.filter(Boolean);
    if (ok.length) {
      if (!packed) reducePalette(ok.map((x) => x.art), 32);
      const med = (arr) => arr.sort((a, b) => a - b)[arr.length >> 1];
      const cxm = med(ok.map((x) => (x.b.x0 + x.b.x1) / 2));
      const bym = med(ok.map((x) => x.b.y1));
      const c = PORTRAIT_CELL;
      // the bottom of the scarf may leave the cell a little, so more of the hair (and the ahoge, a mood sign) stays
      const sx = packed ? 0 : Math.round(c / 2 - cxm), sy = packed ? 0 : Math.round(c - 1 - bym + 5);
      const strip = blank(c * FACES.length, c);
      const old = before.portrait;
      const retain = frame && old?.cell === c && originalTiles(outDir, 'portrait', old, FACES.length, 1);
      got.forEach((x, i) => {
        if (retain && i + 1 !== frame) {
          const prev = old.faces?.indexOf(FACES[i][0]) ?? i;
          if (prev >= 0 && prev < FACES.length) return retain(strip, i * c, 0, prev, 0);
        }
        if (!x) return;
        const tile = blank(c, c);
        blit(x.art, tile, x.b.x0 + sx, x.b.y0 + sy);
        blit(tile, strip, i * c, 0);
      });
      fs.writeFileSync(path.join(outDir, 'portrait.png'), encodePNG(strip));
      manifest.portrait = { file: 'portrait.png', cell: c, faces: FACES.map(([k]) => k) };
      previews.push({ kind: 'portrait', name: 'portrait', art: strip });
      report.push(`portrait: ${path.basename(pf)} ${img.width}×${img.height} → ${ok.length}/${FACES.length} faces (1 art pixel = ${p.toFixed(1)}px)${bgLeft ? ' · BACKGROUND LEFT (redraw)' : ''}`);
    }
  }
  fs.writeFileSync(path.join(outDir, 'character.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  // preview sheet for a person to look at: cut-ins (colour + 1-bit) and the arena sheet, enlarged
  const parts = [];
  for (const P of previews) {
    if (P.kind === 'cutin') parts.push(scale(P.art, 2), scale(mono(P.art), 2));
    else if (P.kind === 'portrait') parts.push(scale(P.art, 3), scale(mono(P.art), 3));
    else parts.push(scale(P.art, 3), scale(mono(P.art), 3));
  }
  if (parts.length) {
    const W = Math.max(...parts.map((p) => p.width)) + 16;
    let H = 8;
    for (const p of parts) H += p.height + 8;
    const pv = blank(W, H);
    for (let i = 0; i < pv.data.length; i += 4) { pv.data[i] = 22; pv.data[i + 1] = 24; pv.data[i + 2] = 30; pv.data[i + 3] = 255; }
    let y = 8;
    for (const p of parts) {
      blit(p, pv, 8, y);
      y += p.height + 8;
    }
    fs.writeFileSync(path.join(dir, 'preview.png'), encodePNG(pv));
  }
  return { report, out: outDir, manifest };
}

