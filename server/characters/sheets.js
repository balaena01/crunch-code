// Compact jobs still produce the individual raw files consumed by both character importers.
// An incomplete job can be resumed without drawing any of its successful parts again.
import fs from 'node:fs';
import path from 'node:path';
import { blank, decodePNG, encodePNG } from './png.js';
import { guidePose } from './host-guide.js';
import { ANIMS, ASSETS, BACKGROUNDS, CUTINS, FACES, blit, finishedFaceMask, gridOf, inputsFor, latestRaw, maskOf, nextRaw, noteBackdrop, promptFor, scale, wrongLines } from './pipeline.js';

const poses = {
  'host-idle': 'Standing relaxed, looking at the viewer. Both arms at the sides.',
  'host-take': 'Lean slightly toward the viewer’s LEFT, reach down and left with one open hand to collect a ticket from the counter.',
  'host-give': 'Extend both hands toward the viewer at chest height to present a report. Keep wrists clear of the face.',
};
export const HOST_ASSETS = Object.keys(poses);

// Each item is a rectangular region. An arena region is itself a 3 by 2 grid.
export function sheetJobs(assets) {
  const jobs = [];
  const cutins = ASSETS.filter((a) => a.startsWith('cutin-') && assets.includes(a));
  const arena = ASSETS.filter((a) => a.startsWith('arena-') && assets.includes(a));
  const hosts = HOST_ASSETS.filter((a) => assets.includes(a));
  if (cutins.length) jobs.push({ kind: 'cutin', keys: cutins, cols: Math.min(2, cutins.length), rows: Math.ceil(cutins.length / 2) });
  for (let i = 0; i < arena.length; i += 2) {
    const keys = arena.slice(i, i + 2);
    jobs.push({ kind: 'arena', keys, cols: 1, rows: keys.length });
  }
  if (assets.includes('portrait')) jobs.push({ kind: 'portrait', keys: ['portrait'], cols: 1, rows: 1 });
  if (hosts.length) jobs.push({ kind: 'host', keys: hosts, cols: hosts.length, rows: 1 });
  return jobs;
}

export function quickPhases(assets) {
  const phases = [[], []];
  for (const job of sheetJobs(assets)) {
    const first = job.keys.includes('arena-idle') || job.keys.includes('cutin-go');
    phases[first ? 0 : 1].push(...job.keys);
  }
  return phases.filter((p) => p.length);
}

export function frameCount(asset) {
  return asset === 'portrait' ? FACES.length : ANIMS.find((a) => 'arena-' + a.name === asset)?.frames || 1;
}

export function validFrame(asset, frame) {
  const count = frameCount(asset);
  return count > 1 && Number.isInteger(frame) && frame > 0 && frame <= count;
}

function motionText(asset, sheet) {
  const a = ANIMS.find((anim) => 'arena-' + anim.name === asset);
  return a.text.replace('{{ATTACK}}', sheet.attack || 'strike forward').replace('{{SKILL}}', sheet.skill || 'ready, concentrate, cast, return');
}

function drawingFor({ keys, kind, cols, rows }, sheet, note, background, frame, { retained, hostGuide }) {
  if (frame != null) {
    const face = kind === 'portrait';
    const [mood, text] = face ? FACES[frame - 1] : [];
    const bg = BACKGROUNDS[background] || BACKGROUNDS.transparent;
    return [
      `Single frame repair: ${keys[0]} #${frame}. Generate ONE square 512 x 512 PNG of just this frame. No sheets, borders, lettering, grid, labels or other poses.`,
      `Use frame ${frame} (row ${Math.ceil(frame / 3)}, column ${(frame - 1) % 3 + 1}) of the attached original sheet as your guide. Match the adjacent frames' pixel scale, position, ground line, margins, shading, palette and silhouette.`,
      'Character: ' + [sheet.name, sheet.look, sheet.description, sheet.notes].filter(Boolean).join('. '),
      'Details that must match:',
      ...(sheet.details || []).map((d, i) => `${i + 1}. ${d}`),
      face ? `One pixel-art portrait, same crop as the first portrait. Expression: ${sheet.faces?.[mood] || text}` :
        `One full-body pixel sprite from this sequence: ${motionText(keys[0], sheet)} Show only pose ${frame}.`,
      face ? bg.portrait : bg.arena,
      note ? 'Correction: ' + note : '',
    ].join('\n');
  }
  if (kind !== 'host' && keys.length === 1) return promptFor(keys[0], sheet, note, { background });
  const bg = BACKGROUNDS[background] || BACKGROUNDS.transparent;
  const host = kind === 'host';
  const character = [sheet.name, sheet.romaji, sheet.look, sheet.description, sheet.personality, sheet.notes].filter(Boolean).join('. ');
  const lines = [
    'Draw one production-ready game sheet. The part IDs and descriptions are instructions only. Do not print them.',
    (host ? 'Source character (identity only): ' : 'Character: ') + character,
    host ? 'Details that must match (check identity only, even if an item also describes the original art style or proportions):' : 'Details that must match the reference images exactly:',
    ...(sheet.details || []).map((d, i) => `${i + 1}. ${d}`),
    host ? 'Keep this character’s own face, hair shape and length, skin tone, palette, outfit, markings and accessories. Preserve exact counts and left/right placement. Do not mirror or add features.' :
      'Use the same palette, face, hairstyle, clothing, markings, proportions and scale throughout. Keep clear margins inside every cell.',
  ];
  if (host) {
    const guide = hostGuide === 1;
    lines.push(
      `One ${512 * cols} x 1024 PNG. Exactly ${cols} equal vertical column(s) in one row. One front-facing full-body guild receptionist per column from head to feet.`,
    );
    if (guide) {
      const bounds = guidePose('host-idle');
      lines.push(
        'Use Image 1 directly as the drawing style and proportion model. Study the actual illustration across its three poses (left to right: standing, reaching, presenting). Follow the corresponding pose even when drawing a single column.',
        'Match how it caricatures the face, constructs the eyes and pupils, and simplifies a visible mouth. Reduce hair and clothing to bold, sculpted shapes. Keep the target’s own facial features and expression.',
        'Do not transfer the model’s identity, neckwear, outfit, colors, pupil pattern, hair ornaments or paper. Use only the target’s design and the prop directions below. Keep the target’s mouth visible if uncovered.',
        'Use one ULTIMATE cartoon style across all columns. It overrides the rendering and body proportions in source notes, checklists, turnarounds, 2D sprites and previous versions of the requested poses.',
        'Give the character a large head and compact build. The entire figure is about four heads tall from crown to soles. Group the hair into distinct, solid locks.',
        'Draw a continuous thick dark outer contour in near-black navy around the entire silhouette, including hair tips and stray tufts, sleeves, hands, fingers, legs and footwear. Aim for 7–10 px at 1024 px high. Vary the weight and taper the strokes. Keep interior lines much finer, with varying weight. Keep finger gaps, eyes and small decorations open and clear.',
        'Use broad, crisp blocks of local color with vivid separation and just a few hard-edged cel shadows.',
        'Keep the face, sleeves, hands and feet clearly distinct at thumbnail size. No photorealism, pixel art or painted room lighting. The 3D tavern supplies the light.',
        `Use the pictured proportions at equal full height. Position checks in each 512 x 1024 cell, measured down from the top: highest outline y=${bounds.top}, soles y=${bounds.sole}, maximum total width ${bounds.width} px. Fit the reaching hand by bending the elbow. Never squeeze the body or shrink the head to fit.`,
        'Check the eye centers (viewer left/right), chin, head width including hair, shoulders and leg split against the picture before saving. Allow the reaching head to tilt. Keep both eyes and the jaw above the neck. Report proportion errors on the affected part’s check line.',
      );
    } else {
      lines.push(
        `Do not redraw the retained poses ${retained.join(', ')}. Output only the columns listed below.`,
        `Image 1 is authoritative for this replacement. Image ${hostGuide} depicts someone else. Borrow only compatible line work and shading from it. Do not transfer its face, colors, costume, proportions or props.`,
        'For this partial sheet, match the approved ULTIMATE poses in proportions, scale, line weight, colors, shading and alignment. They take priority over the defaults in the source material.',
      );
    }
    lines.push(
      'Center the stance in each column. Keep a consistent body scale and ground line. Leave 5% clear space all around. No furniture. Only include paper where explicitly requested.',
      'For blinking, keep both eyes open in every pose. Leave the pupils and some white visible under the bangs.',
      ...keys.map((a, i) => {
        const paper = a === 'host-take' && sheet.hostProps?.ticket ? 'Show the ticket between the fingers.' :
          a === 'host-give' && sheet.hostProps?.report ? 'Hold a sealed envelope in both hands.' :
          'Draw empty hands. The game supplies any paper separately.';
        const column = `Column ${i + 1} [${a}]: ${poses[a]} ${paper}`;
        if (!guide) return column;
        const { eyes, chin, headWidth, shoulders, legs } = guidePose(a);
        return column + ` Approximate checks: eyes y=${eyes.join('/')}, chin y=${chin}, head width ${headWidth} px, shoulders y=${shoulders}, legs separate at y=${legs}.`;
      }),
    );
  } else if (kind === 'cutin') {
    lines.push(
      `One ${cols * 768} x ${rows * 768} PNG. Grid: ${cols} columns by ${rows} rows of equal squares. Read left to right, then down. Any unused cell stays empty.`,
      'High-quality pixel art, crisp stepped outlines and clusters of flat colors. One centered, large bust from chest up per cell, three-quarter view slightly to the left.',
      ...keys.map((a, i) => `Cell ${i + 1} [${a}]: ${sheet.poses?.[a.slice(6)] || CUTINS[a.slice(6)]}`),
    );
  } else {
    lines.push(
      'One 1152 x 1536 PNG. Grid: 3 columns by 4 rows of equal squares. Two separate sequences of 6 cells, read left to right, then down. Start the second sequence on row 3.',
      'Pixel art, chunky crisp outlines and flat colors. Small chibi sprite about 2.5 heads tall, 64 art pixels high inside an 80 x 80 cell. Center every pose on a common baseline near the bottom of its own cell. Three-quarter side view facing RIGHT unless specified.',
    );
    for (const [i, asset] of keys.entries()) {
      lines.push(`Rows ${2 * i + 1} and ${2 * i + 2} [${asset}]: ${motionText(asset, sheet)} Leave the final ${6 - frameCount(asset)} unused cells in these rows empty.`);
    }
  }
  lines.push(bg.arena);
  if (note) lines.push((host ? 'Explicit corrections take priority for the requested changes. Apply each tagged edit only to its named pose:\n' : 'One more instruction: ') + note);
  return lines.join('\n');
}

export function crop(img, i, { cols, rows, across, down }) {
  if (cols * rows === 1) return img;
  const x = i % cols, y = Math.floor(i / cols);
  const edgeX = (n) => across?.[n] ?? Math.round(n * img.width / cols);
  const edgeY = (n) => down?.[n] ?? Math.round(n * img.height / rows);
  const x0 = edgeX(x), y0 = edgeY(y);
  const out = blank(edgeX(x + 1) - x0, edgeY(y + 1) - y0);
  for (let j = 0; j < out.height; j++) {
    const p = ((j + y0) * img.width + x0) * 4;
    out.data.set(img.data.subarray(p, p + out.width * 4), j * out.width * 4);
  }
  return out;
}

// Generated grids can drift. Only move a cut when it crosses ink and a nearby
// clear gutter exists. Uploaded sheets and revision copies keep exact pixel coordinates.
export function sheetEdges(img, job) {
  if (job.keys.length < 2) return job;
  const { width, height } = img;
  // The grid itself is what we are measuring. Seeding removal on its assumed
  // edges can erase an arm or a solid silhouette crossing a planned cut.
  const mask = maskOf(img);
  const across = new Uint32Array(width), down = new Uint32Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!mask[y * width + x]) continue;
    across[x]++;
    down[y]++;
  }
  function edges(ink, count, span) {
    const size = ink.length / count;
    const cuts = [0];
    const clear = (i) => ink[i - 1] + ink[i] <= span * .002;
    for (let n = 1; n < count; n++) {
      const middle = Math.round(size * n);
      let cut = middle;
      if (!clear(middle)) {
        for (let d = 1; d < size * .16; d++) {
          if (clear(middle - d)) { cut = middle - d; break; }
          if (clear(middle + d)) { cut = middle + d; break; }
        }
      }
      cuts.push(cut);
    }
    return [...cuts, ink.length];
  }
  return { ...job, across: edges(across, job.cols, height), down: edges(down, job.rows, width) };
}

// Repair one numbered frame without rescaling its neighbors. A single upload
// has its own key color, so remove the two backgrounds independently.
export function replaceFrame(asset, current, index, source, fromSheet) {
  const grid = gridOf(asset);
  const { cols, rows } = grid;
  if (!validFrame(asset, index + 1)) throw new Error('Invalid frame');
  const cell = fromSheet ? crop(source, index, grid) : source;
  const mask = (asset === 'portrait' && finishedFaceMask(cell, 1)) || checkPart('frame', cell).mask;
  let transparent = 0;
  for (let i = 3; i < current.data.length; i += 4) if (current.data[i] < 128) transparent++;
  if (transparent <= current.width * current.height * .05) {
    const old = maskOf(current, grid);
    for (let i = 0; i < old.length; i++) if (!old[i]) current.data[4 * i + 3] = 0;
  }
  const col = index % cols, row = Math.floor(index / cols);
  const x0 = Math.round(col * current.width / cols), y0 = Math.round(row * current.height / rows);
  const w = Math.round((col + 1) * current.width / cols) - x0;
  const h = Math.round((row + 1) * current.height / rows) - y0;
  const scale = Math.min(w / cell.width, h / cell.height);
  const dx = (w - scale * cell.width) / 2, dy = (h - scale * cell.height) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = Math.floor((x + .5 - dx) / scale), v = Math.floor((y + .5 - dy) / scale);
      const i = v * cell.width + u, dest = ((y + y0) * current.width + x + x0) * 4;
      if (u >= 0 && u < cell.width && v >= 0 && v < cell.height && mask[i]) {
        current.data.set(cell.data.subarray(i * 4, i * 4 + 4), dest);
      } else current.data.fill(0, dest, dest + 4);
    }
  }
  return current;
}

// Reject empty parts before allocating a new revision. Keep partial grids for local fixes.
export function checkPart(asset, img) {
  const { width, height } = img;
  const grid = gridOf(asset);
  const { cols, rows } = grid;
  if (width < cols * 8 || height < rows * 8) throw new Error('Image too small for ' + asset);
  const mask = (asset === 'portrait' && finishedFaceMask(img, 3)) || maskOf(img, grid);
  const cells = new Array(rows * cols).fill(0);
  let total = 0;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y * rows / height) * cols;
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      cells[row + Math.floor(x * cols / width)]++;
      total++;
    }
  }
  if (total < width * height * .004) throw new Error('Empty image for ' + asset);
  const frames = frameCount(asset);
  const missing = cells.slice(0, frames).flatMap((n, i) => n < width * height * .01 / cells.length ? [i + 1] : []);
  return { mask, warning: missing.length ? 'GRID. WRONG: empty cells ' + missing.join(', ') : '' };
}

export function revisions(dir, asset) {
  const raw = path.join(dir, 'raw');
  if (!fs.existsSync(raw)) return [];
  const re = new RegExp('^' + asset + '(?:-v(\\d+))?\\.png$');
  return fs.readdirSync(raw).flatMap((name) => {
    const match = re.exec(name);
    return match ? [{ file: 'raw/' + name, version: Number(match[1] || 1) }] : [];
  }).sort((a, b) => b.version - a.version);
}

export function savePart(dir, asset, img, checks = '', { mask, warning } = checkPart(asset, img)) {
  const file = nextRaw(dir, asset);
  const report = file.replace(/\.png$/, '.check.txt');
  fs.writeFileSync(file, encodePNG(img), { flag: 'wx' });
  fs.writeFileSync(report, [checks, warning].filter(Boolean).join('\n'));
  noteBackdrop(file, asset, img, mask);
  return { asset, ok: true, file, report, wrong: wrongLines(report), error: '' };
}

// A light share has the finished sprites, but not the source sheets. Make
// editable copies on opening the studio. Never replace art or reimport these
// copies just for opening the studio. The app keeps using the original PNGs.
export function unpackPixels({ dir, outDir }, manifest) {
  if (!manifest) return;
  const missing = new Set(ASSETS.filter((a) => !latestRaw(dir, a)));
  if (!missing.size) return;
  const read = (file) => {
    if (typeof file !== 'string' || !/^[a-z0-9-]{1,40}\.png$/.test(file)) return null;
    const src = path.join(outDir, file);
    return fs.existsSync(src) ? decodePNG(fs.readFileSync(src)) : null;
  };
  const keep = (asset, image) => {
    if (!image) return;
    // Keep faces at the game's native cell size. They have already been
    // centered and cropped together. Enlarge other art on a whole-pixel grid.
    const zoom = asset === 'portrait' ? 1 : Math.min(4, Math.floor(1536 / Math.max(image.width, image.height)));
    const copy = zoom > 1 ? scale(image, zoom) : image;
    let checks;
    try { checks = checkPart(asset, copy); }
    catch { return; } // An empty row in a partial share is still missing.
    savePart(dir, asset, copy, '', checks);
  };
  for (const [key, file] of Object.entries(manifest.cutins || {})) {
    const asset = 'cutin-' + key;
    if (!missing.has(asset)) continue;
    const art = read(file);
    if (!art) continue;
    // The game trims cut-ins to one pixel of clearance. Restore a clear
    // margin on the working copy for the backdrop check and the next edit.
    const border = Math.max(4, Math.ceil(Math.min(art.width, art.height) * .08));
    const padded = blank(art.width + 2 * border, art.height + 2 * border);
    blit(art, padded, border, border);
    keep(asset, padded);
  }
  function rowToGrid(asset, img, cell, row, columns, positions) {
    if (!img || !Number.isInteger(cell) || cell < 8 || cell > 512 || row < 0 ||
        img.width !== cell * columns || img.height % cell || (row + 1) * cell > img.height) return;
    const { cols, rows } = gridOf(asset);
    const grid = blank(cell * cols, cell * rows);
    positions.forEach((x, i) => {
      if (x < 0 || x >= columns) return;
      const tile = crop(img, row * columns + x, { cols: columns, rows: img.height / cell });
      blit(tile, grid, (i % cols) * cell, Math.floor(i / cols) * cell);
    });
    keep(asset, grid);
  }
  const p = manifest.portrait;
  if (p && missing.has('portrait')) {
    const positions = FACES.map(([name]) => p.faces.indexOf(name));
    rowToGrid('portrait', read(p.file), p.cell, 0, p.faces.length, positions);
  }
  const a = manifest.arena;
  if (!a || !a.rows.some((r) => r.frames && missing.has('arena-' + r.name))) return;
  const img = read(a.file);
  for (const { name, frames } of ANIMS) {
    const asset = 'arena-' + name;
    const row = a.rows.findIndex((r) => r.name === name && r.frames);
    if (row < 0 || !missing.has(asset)) continue;
    const positions = Array.from({ length: Math.min(frames, a.rows[row].frames) }, (_, i) => i);
    rowToGrid(asset, img, a.cell, row, a.cols, positions);
  }
}

// A hand-supplied part can seed the remaining sheets in either mode. Prefer a
// standing pose or a cut-in over a motion sheet, and never use trial rejects.
export function existingArt(dir) {
  for (const asset of new Set(['host-idle', 'cutin-go', 'arena-idle', ...HOST_ASSETS, ...ASSETS])) {
    const file = latestRaw(dir, asset);
    if (file) return file;
  }
  // A lightweight share may contain finished art but no raw files.
  return ['cutin-go.png', 'ultimate.png'].map((file) => path.join(dir, 'assets', file)).find((file) => fs.existsSync(file));
}

// Both file-based and inline image tools get the same unmodified WebP.
// The staging directory is private to this sheet and removed even on abort.
function stageHostGuide(stage) {
  const file = path.join(stage, 'ultimate-style.webp');
  try {
    const art = fs.readFileSync(new URL('../../web/assets/ultimate/kujira.webp', import.meta.url));
    if (art.length < 30 || art.toString('ascii', 0, 4) !== 'RIFF' ||
        art.toString('ascii', 8, 12) !== 'WEBP' || art.readUInt32LE(4) + 8 !== art.length) {
      throw new Error('Invalid WebP');
    }
    fs.writeFileSync(file, art, { flag: 'wx' });
  } catch {
    throw new Error('Could not prepare the bundled ULTIMATE illustration guide.');
  }
  return file;
}

function hostInputs(dir, keys, refs, stage, backend) {
  const images = [], extra = [];
  // Reserve a slot for each role before adding secondary references.
  // The path-based image tool accepts three pictures.
  const limit = backend.id === 'antigravity' ? 3 : Infinity;
  const attach = (file, role) => {
    if (!file || images.includes(file) || images.length === limit) return;
    images.push(file);
    if (role) extra.push(`Image ${images.length} ${role}`);
  };
  const atlas = path.join(dir, 'assets', 'ultimate.png');
  const retained = [];
  for (const key of HOST_ASSETS) {
    if (keys.includes(key)) continue;
    const file = latestRaw(dir, key) || (fs.existsSync(atlas) && atlas);
    if (!file) continue;
    retained.push(`[${key}]`);
    if (!images.length) attach(file, `is the approved [${key}] pose. Use it as the style and scale reference for the existing sheet.`);
  }
  const identity = 'shows the target character. Use it for identity only, including the exact palette and left/right details.';
  const previous = key => attach(latestRaw(dir, key), `is the previous version of [${key}]. Keep correct identifying details. Use its framing to help align the replacement with the retained poses.`);
  if (retained.length) {
    attach(refs[0], identity);
    if (!refs.length) previous(keys[0]);
  }
  const hostGuide = images.length + 1;
  attach(stageHostGuide(stage), retained.length
    ? 'is a secondary illustration reference only. Use its stroke and shading technique only where consistent with Image 1. Never change the approved proportions or copy the reference character’s features or props.'
    : 'is the illustration and pose guide only. Intentional restyling to match it is not a checklist error.');
  extra.push(`Pass the actual Image ${hostGuide} to the image tool together with the target references. If the guide cannot be read, report the missing image and stop before generating.`);
  for (const ref of refs) attach(ref, identity);
  if (retained.length) {
    for (const key of keys) previous(key);
  } else if (!refs.length) {
    // Avoid pulling a full redraw back toward the old style via three old poses.
    attach(existingArt(dir), 'is earlier artwork for identity only. Ignore its style, proportions and pose.');
  }
  return { images, extra, retained, hostGuide };
}

function drawingInputs(dir, sheet, keys, frame, stage, backend) {
  const { images, extra } = inputsFor(dir, sheet, keys[0]);
  if (keys[0].startsWith('host-')) return hostInputs(dir, keys, images, stage, backend);
  if (!images.length) {
    const ref = existingArt(dir);
    if (ref) images.push(ref);
  }
  for (const key of keys) {
    const previous = latestRaw(dir, key);
    if (!previous) continue;
    if (!images.includes(previous)) images.push(previous);
    const number = images.indexOf(previous) + 1;
    extra.push(frame != null ? `Image ${number} is the original sheet. Use it to match the other frames, but return just frame ${frame}.` :
      `Image ${number} is the previous version of [${key}]. Preserve its correct details and proportions while fixing the requested issue.`);
  }
  return { images, extra, retained: [] };
}

export async function generateSheets({ dir, sheet, assets, backend, note, notes = {}, frame, jobs, signal, onStart, onDone }) {
  const queue = sheetJobs(assets);
  const results = [];
  const worker = async () => {
    while (queue.length && !signal?.aborted) {
      const job = queue.shift();
      const { keys } = job;
      const start = Date.now();
      const asset = keys.length === 1 ? keys[0] : 'sheet-' + keys[0];
      // A staging directory keeps a cancelled or invalid sheet out of latestRaw().
      const stage = fs.mkdtempSync(path.join(dir, '.sheet-'));
      const file = path.join(stage, asset + '.png');
      const report = path.join(stage, asset + '.check.txt');
      for (const key of keys) onStart(key);
      const finish = (r) => {
        r.secs = Math.round((Date.now() - start) / 1000);
        results.push(r);
        onDone(r);
      };
      try {
        const edits = keys.filter((key) => notes[key]).map((key) => `[${key}] ${String(notes[key]).slice(0, 600)}`);
        const instruction = [note, ...edits].filter(Boolean).join('\n');
        const inputs = drawingInputs(dir, sheet, keys, frame, stage, backend);
        const { images, extra, hostGuide } = inputs;
        const drawing = { keys, prompt: drawingFor(job, sheet, instruction, backend.background, frame, inputs) };
        if (hostGuide) drawing.hostGuide = hostGuide;
        const r = await backend.draw({ asset, sheet, note: instruction, drawing, images, extra, cwd: dir, file, report, signal });
        if (signal?.aborted) return;
        if (!fs.existsSync(file)) throw new Error(r?.error || 'No image saved');
        const img = decodePNG(fs.readFileSync(file));
        const layout = sheetEdges(img, job);
        const lines = fs.existsSync(report) ? fs.readFileSync(report, 'utf8').split('\n') : [];
        for (const [i, key] of keys.entries()) {
          const checks = lines.filter((line) => !keys.some((k) => line.includes('[' + k + ']')) || line.includes('[' + key + ']'));
          try {
            const part = frame == null ? crop(img, i, layout) :
              replaceFrame(key, decodePNG(fs.readFileSync(latestRaw(dir, key))), frame - 1, img, false);
            finish(savePart(dir, key, part, checks.join('\n')));
          } catch (err) {
            finish({ asset: key, ok: false, error: err.message });
          }
        }
      } catch (err) {
        for (const key of keys) finish({ asset: key, ok: false, error: err.message });
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, jobs) }, worker));
  return results;
}
