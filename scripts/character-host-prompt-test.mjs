// Run with CRUNCH_SCRATCH set. Capture the backend prompt without drawing or starting a server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { blank, decodePNG, encodePNG } from '../server/characters/png.js';
import { buildHost } from '../server/characters/host-atlas.js';
import { CharacterStudio } from '../server/characters/studio.js';
import { backendOf } from '../server/characters/backends.js';
import { studioHandlers } from '../server/gm/studio.js';
import { atlasLandmarks, guidePose } from '../server/characters/host-guide.js';
import { customNeck } from '../web/js/ultimate/host.js';
import { BACKGROUNDS, gridOf, jobPrompt, promptFor } from '../server/characters/pipeline.js';
import { HOST_ASSETS, crop, generateSheets, replaceFrame } from '../server/characters/sheets.js';

const scratch = process.env.CRUNCH_SCRATCH;
assert(scratch && path.isAbsolute(scratch), 'Set CRUNCH_SCRATCH to a dedicated absolute test directory');
const root = fs.mkdtempSync(path.join(scratch, 'host-prompts-'));
assert.equal(path.dirname(root), path.resolve(scratch));
process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const poses = ['host-idle', 'host-take', 'host-give'];
const previous = poses.map(key => `raw/${key}.png`);
const style = 'ultimate-style.webp';
const guideUrl = new URL('../web/assets/ultimate/kujira.webp', import.meta.url);
const original = fs.readFileSync(guideUrl);

async function capture({ assets = poses, refs = [], files = [], background = 'transparent', id = 'codex', ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  for (const name of [...refs, ...files]) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  const controller = new AbortController();
  const calls = [];
  const backend = {
    background, id,
    draw(request) {
      calls.push({
        prompt: jobPrompt({ ...request, background, save: 'SAVE' }),
        body: request.drawing.prompt,
        images: request.images.map(file => {
          if (path.basename(file) !== style) return path.relative(dir, file).split(path.sep).join('/');
          assert.equal(path.dirname(file), path.dirname(request.file));
          assert(fs.readFileSync(file).equals(original), 'the reference is the actual shipped illustration');
          return style;
        }),
      });
      controller.abort(); // Stop before output decoding. No picture is requested or saved.
    },
  };
  const sheet = { name: 'Sample', ...options.sheet, refs };
  const results = await generateSheets({
    ...options, assets, dir, sheet, backend, jobs: 1, signal: controller.signal, onStart() {}, onDone() {},
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(results, []);
  assert(!fs.readdirSync(dir).some(name => name.startsWith('.sheet-')), 'no staged artwork left behind');
  assert.match(calls[0].prompt, /Generate this image ONCE/);
  return calls[0];
}

function checkStyle(prompt) {
  assert.match(prompt, /both eyes open in every pose/);
  assert.match(prompt, /Image 1 shows a DIFFERENT character.*Exclude Image 1 from all identity checks/);
  assert.match(prompt, /actual illustration across its three poses/);
  assert.match(prompt, /face.*eyes and pupils.*mouth.*hair and clothing/);
  assert.match(prompt, /Do not transfer.*neckwear.*outfit.*colors.*pupil pattern.*paper/);
  assert.match(prompt, /large head.*four heads tall/i);
  assert.match(prompt, /hair.*locks/i);
  assert.match(prompt, /thick dark outer contour.*interior lines.*varying weight/i);
  assert.match(prompt, /near-black navy.*hair tips.*tufts.*sleeves.*hands.*fingers.*legs.*footwear.*7–10 px.*taper/);
  assert.match(prompt, /finger gaps, eyes and small decorations open/);
  assert.match(prompt, /blocks of local color.*few hard-edged cel shadows/i);
  assert.match(prompt, /face, sleeves, hands and feet.*thumbnail/i);
  assert.doesNotMatch(prompt, /kujira|spiral pupils|duffle coat|scarf|cyan stripes|Preserve its correct details and proportions/i);
}

test('a written character description can use the bundled WebP as the sole style reference', async () => {
  assert.equal(original.toString('ascii', 0, 4), 'RIFF');
  assert.equal(original.toString('ascii', 8, 16), 'WEBPVP8X');
  assert.deepEqual([24, 27].map(p => original.readUIntLE(p, 3) + 1), [1536, 1024]);
  const { images, prompt } = await capture({ sheet: { description: 'Two green braids' } });
  assert.deepEqual(images, [style]);
  assert.match(prompt, /identity only.*Two green braids/);
  checkStyle(prompt);
});

test('a missing or truncated guide stops each host job before any model call', async () => {
  const read = fs.readFileSync;
  let calls = 0;
  try {
    for (const missing of [true, false]) {
      fs.readFileSync = (file, ...args) => {
        if (file?.href !== guideUrl.href) return read(file, ...args);
        if (missing) throw new Error('missing fixture');
        return original.subarray(0, 48);
      };
      for (const assets of [poses, [poses[1]]]) {
        const dir = fs.mkdtempSync(path.join(root, 'missing-'));
        fs.mkdirSync(path.join(dir, 'raw'));
        if (assets.length === 1) fs.writeFileSync(path.join(dir, previous[0]), '');
        const results = await generateSheets({ dir, sheet: {}, assets, jobs: 1,
          backend: { draw() { calls++; } }, onStart() {}, onDone() {} });
        assert.equal(results.length, assets.length);
        assert(results.every(r => !r.ok && r.error === 'Could not prepare the bundled ULTIMATE illustration guide.'));
        assert.deepEqual(fs.readdirSync(dir), ['raw']);
      }
    }
  } finally {
    fs.readFileSync = read;
  }
  assert.equal(calls, 0);
});

for (const id of ['codex', 'grok', 'gemini', 'antigravity']) {
  test(`${id}: the illustration and identity lead both first draws and full redraws`, async () => {
    const refs = Array.from({ length: 6 }, (_, i) => `ref/design-${i}.png`);
    const background = id === 'codex' ? 'transparent' : 'flat';
    for (const files of [[], previous]) {
      const { prompt, images } = await capture({ refs, files, id, background });
      checkStyle(prompt);
      assert.deepEqual(images, [style, ...refs.slice(0, id === 'antigravity' ? 2 : refs.length)]);
      assert(prompt.includes(BACKGROUNDS[background].arena));
      assert.doesNotMatch(prompt, /previous version of \[host-|earlier artwork|attached images are reference images of the character/);
    }
    const partial = await capture({ assets: ['host-take'], refs, files: previous, id, background });
    assert.deepEqual(partial.images.slice(0, 3), [previous[0], refs[0], style]);
    assert.match(partial.prompt, /Image 3 shows a DIFFERENT character.*approved pose in Image 1 first.*Exclude Image 3/);
    assert.match(partial.prompt, /Image 2 shows the target character/);
    assert.match(partial.prompt, /Image 3 is a secondary illustration reference only/);
    assert.match(partial.body, /Image 1 is authoritative.*Image 3 depicts someone else/);
    assert.match(partial.prompt, /Pass the actual Image 3.*stop before generating/);
    if (id === 'antigravity') assert.equal(partial.images.length, 3);
  });
}

test('the current fitted atlas controls blink warnings, restores, shares and GM reads', async () => {
  const studio = new CharacterStudio({ dataDir: root });
  const id = studio.create({ name: 'Blink' });
  const image = blank(1536, 1024);
  const url = img => 'data:image/png;base64,' + encodePNG(img).toString('base64');
  for (let i = 0; i < 3; i++) {
    const center = 512 * i + 256;
    for (let y = 32; y < 992; y++) for (let x = -100; x <= 100; x++) {
      const dx = Math.abs(Math.abs(x) - 43);
      let color = [250, 194, 149, 255];
      if (i !== 1 && dx < 24 && y >= 185 && y <= 212) {
        color = [21, 22, 40, 255];
        if (dx < 21 && dx >= 5 && y >= 191 && y < 210) {
          color = dx >= 15 ? [250, 251, 249, 255] : [242, 118, 43, 255];
        }
      }
      image.data.set(color, (y * image.width + center + x) * 4);
    }
  }
  const working = url(crop(image, 0, { cols: 3, rows: 1 }));
  studio.replaceArt(id, { asset: poses[0], dataUrl: working });
  assert(studio.detail(id).hostRaws.every(r => r.blink === null && !r.wrong?.length));
  studio.replaceArt(id, { asset: 'host-sheet', dataUrl: url(image) });
  const expected = { ready: 2, total: 3, missing: [poses[1]] };
  assert.deepEqual(buildHost(studio.must(id)), expected);
  const review = key => {
    const d = studio.detail(key);
    assert.deepEqual(d.hostBlink, expected);
    assert.deepEqual(d.hostRaws.map(r => r.blink), [true, false, true]);
    assert.deepEqual(d.hostRaws.filter(r => r.wrong?.length).map(r => r.asset), [poses[1]]);
  };
  review(id);
  const gm = studioHandlers({ store: { characters: studio }, ok: x => x, data: x => x });
  const read = await gm.character_read({ id });
  assert.deepEqual(read.hostBlink, expected);
  assert.equal(read.poses[1].blink, false);
  assert.match(read.poses[1].off[0], /^EYES\. WRONG/);
  studio.replaceArt(id, { asset: poses[1], dataUrl: working });
  assert(studio.detail(id).hostRaws.every(r => r.blink && !r.wrong?.length));
  studio.replaceArt(id, { asset: poses[1], version: 1 });
  review(id);
  review(studio.importShare(studio.shareFile(id).body));
  // A pre-existing character has no in-memory result.
  const copy = studio.create({ name: 'Existing' });
  for (const dir of ['assets', 'raw']) {
    fs.cpSync(path.join(studio.must(id).dir, dir), path.join(studio.must(copy).dir, dir), { recursive: true });
  }
  review(copy);

  // Exercise both completion messages without invoking a drawing CLI.
  const backend = backendOf('codex');
  const originalDraw = backend.draw;
  studio.backends = () => [{ id: backend.id, ready: true }];
  try {
    backend.draw = ({ file }) => fs.writeFileSync(file, encodePNG(image));
    for (const uiLang of ['ja', 'en']) {
      const events = [];
      await studio.run({ s: { character: id }, body: { action: 'ultimate', assets: poses, backend: backend.id },
        uiLang, emit: event => events.push(event) });
      const message = events.at(-1).messages[0].content;
      assert.match(message, uiLang === 'ja' ? /まばたき対応は2\/3.*host-take/ : /Blinking works in 2\/3.*host-take/);
      review(id);
    }
  } finally {
    backend.draw = originalDraw;
  }
});

test('fitted landmarks keep both eyes and chin above the neck, including the tilted pose', async () => {
  const { prompt } = await capture();
  const dir = fs.mkdtempSync(path.join(root, 'fit-'));
  fs.mkdirSync(path.join(dir, 'raw'));
  const expected = [
    [[195, 193], 237, 267, 272, 624],
    [[222, 207], 254, 280, 275, 621],
    [[195, 194], 237, 270, 271, 624],
  ];
  for (const [i, key] of poses.entries()) {
    const raw = guidePose(key);
    const fit = atlasLandmarks(raw);
    assert(prompt.includes(`eyes y=${raw.eyes.join('/')}, chin y=${raw.chin}, head width ${raw.headWidth} px`));
    assert.deepEqual([fit.eyes, fit.chin, fit.headWidth, fit.shoulders, fit.legs], expected[i]);
    assert(Math.max(...fit.eyes) < fit.chin && fit.chin < fit.shoulders && fit.chin + 12 < customNeck.rigid);
    assert.equal(fit.sole, 991);
    const img = blank(512, 1024);
    // Marker rows in a synthetic silhouette. The widest row is the full arm span.
    for (let y = raw.top; y <= raw.sole; y++) {
      const w = y === 410 ? raw.width : y <= raw.chin ? raw.headWidth : 90;
      const color = raw.eyes.includes(y) || y === raw.chin ? 255 : 0;
      for (let x = 256 - (w >> 1); x < 256 - (w >> 1) + w; x++) {
        img.data.set([color, 100, 50, 255], (y * 512 + x) * 4);
      }
    }
    fs.writeFileSync(path.join(dir, previous[i]), encodePNG(img));
  }
  assert.deepEqual(buildHost({ dir, outDir: dir }), { ready: 0, total: 3, missing: poses });
  const atlas = decodePNG(fs.readFileSync(path.join(dir, 'ultimate.png')));
  for (const [i, key] of poses.entries()) {
    const fit = atlasLandmarks(guidePose(key));
    const at = (x, y) => (y * atlas.width + i * 512 + x) * 4;
    for (const y of [...fit.eyes, fit.chin]) assert(atlas.data[at(256, y)] >= 120, 'marker at fitted row');
    let span = 0;
    for (let x = 0; x < 512; x++) span += Number(atlas.data[at(x, 133) + 3] > 127);
    assert(Math.abs(span - fit.headWidth) <= 1);
    assert(atlas.data[at(256, 991) + 3] > 127 && !atlas.data[at(256, 995) + 3]);
  }
  const wide = atlasLandmarks({ ...guidePose('host-take'), width: 500 });
  assert(wide.sole < 991 && wide.headWidth < 268, 'an over-wide arm uses the same scale on both axes');
});

test('a turnaround supplies identity, not its style, proportions or layout', async () => {
  assert.deepEqual(HOST_ASSETS, poses);
  const refs = ['ref/turnaround.png'];
  const sheet = {
    look: 'Photorealistic, eight heads tall', description: 'Short black curls, dark green jacket',
    details: ['Two pins on the left lapel', 'Keep eight-head proportions'],
  };
  const { prompt, images } = await capture({ refs, sheet });
  assert.deepEqual(images, [style, ...refs]);
  checkStyle(prompt);
  assert.match(prompt, /identity only.*Short black curls, dark green jacket/);
  assert.match(prompt, /1\. Two pins on the left lapel/);
  assert.match(prompt, /own face, hair shape and length, skin tone, palette, outfit, markings and accessories/);
  assert.match(prompt, /exact counts and left\/right placement/);
  assert.match(prompt, /overrides the rendering and body proportions.*checklists, turnarounds/);
  assert.match(prompt, /1536 x 1024 PNG.*3 equal vertical column.*front-facing full-body/);
  assert.match(prompt, /Column 1 \[host-idle\].*Both arms at the sides/);
  assert.match(prompt, /Column 2 \[host-take\].*viewer’s LEFT.*down and left/);
  assert.match(prompt, /Column 3 \[host-give\].*both hands.*chest height/);
  assert.equal(prompt.match(/Draw empty hands/g)?.length, 3);
  assert(prompt.includes(BACKGROUNDS.transparent.arena));
  assert.doesNotMatch(prompt, /retained poses|approved \[host-/);
});

test('redrawing the entire sheet replaces the old style and respects corrections and paper flags', async () => {
  const { prompt, images } = await capture({
    files: [...previous, 'raw/host-idle-v3.png'], background: 'flat',
    sheet: { hostProps: { ticket: true, report: true } },
    note: 'Use five heads for this sheet.', notes: { 'host-take': 'Raise the thumb.' },
  });
  assert.deepEqual(images, [style, 'raw/host-idle-v3.png']);
  checkStyle(prompt);
  assert.doesNotMatch(prompt, /retained poses|approved \[host-/);
  assert.match(prompt, /Image 2 is earlier artwork for identity only/);
  assert.match(prompt, /overrides .*previous versions of the requested poses/);
  assert.match(prompt, /Column 1 .*Draw empty hands/);
  assert.match(prompt, /Column 2 .*ticket between the fingers/);
  assert.match(prompt, /Column 3 .*sealed envelope in both hands/);
  assert(prompt.includes(BACKGROUNDS.flat.arena));
  assert.match(prompt, /Explicit corrections take priority.*\nUse five heads for this sheet\.\n\[host-take\] Raise the thumb\.$/);
});

for (const file of ['raw/cutin-go.png', 'raw/arena-idle.png', 'assets/cutin-go.png']) {
  test(`a host made from ${file} keeps the host style`, async () => {
    const { prompt, images } = await capture({ files: [file] });
    assert.deepEqual(images, [style, file]);
    checkStyle(prompt);
    assert.doesNotMatch(prompt, /exactly that pixel-art style|2\.5 heads tall/);
  });
}

for (const asset of poses) {
  test(`a single ${asset} prioritizes an approved pose over the secondary style guide`, async () => {
    const refs = asset === 'host-give' ? ['ref/front.png'] : [];
    const { prompt, images } = await capture({
      assets: [asset], files: previous, refs, notes: { [asset]: 'Correct the cuff.', portrait: 'Unrelated.' },
    });
    const approved = asset === 'host-idle' ? previous[1] : previous[0];
    const last = `raw/${asset}.png`;
    assert.deepEqual(images, refs.length ? [approved, ...refs, style, last] : [approved, last, style]);
    assert.match(prompt, /Image 3 is a secondary illustration reference only/);
    assert.doesNotMatch(prompt, /four heads tall|7–10 px|Approximate checks|Follow its illustration style/);
    assert.match(prompt, /512 x 1024 PNG.*1 equal vertical column/);
    assert(prompt.includes(`Column 1 [${asset}]`));
    assert(!prompt.includes('Column 2') && !prompt.includes('Unrelated.'));
    assert(prompt.includes('Do not redraw the retained poses ' + poses.filter(key => key !== asset).map(key => `[${key}]`).join(', ')));
    assert.match(prompt, /approved ULTIMATE poses.*proportions.*line weight.*take priority over the defaults/);
    if (asset === 'host-idle') {
      assert.doesNotMatch(prompt, /approved \[host-idle\]/);
      assert.match(prompt, /framing to help align the replacement/);
    } else assert(prompt.includes('Image 1 is the approved [host-idle]'));
    assert(prompt.endsWith(`[${asset}] Correct the cuff.`));
  });
}

test('a retained fallback can be a non-standing pose, with no previous drawing for the requested column', async () => {
  const { prompt, images } = await capture({ assets: ['host-idle'], files: [previous[1]] });
  assert.deepEqual(images, [previous[1], style]);
  assert.match(prompt, /Image 2 shows a DIFFERENT character.*Exclude Image 2/);
  assert.match(prompt, /Image 1 is the approved \[host-take\]/);
  assert.doesNotMatch(prompt, /previous version of|Column 2/);
});

test('a partial sheet keeps the standing pose and can embed only the ticket', async () => {
  const { prompt, images } = await capture({
    assets: ['host-give', 'host-take'], files: [previous[0]], sheet: { hostProps: { ticket: true, report: false } },
  });
  assert.deepEqual(images, [previous[0], style]);
  assert.match(prompt, /1024 x 1024 PNG.*2 equal vertical/);
  assert.match(prompt, /Column 1 \[host-take\].*ticket between the fingers/);
  assert.match(prompt, /Column 2 \[host-give\].*Draw empty hands/);
  assert.doesNotMatch(prompt, /sealed envelope|Column 3/);
});

test('a lone old host pose cannot override the default style on its own redraw', async () => {
  const { prompt } = await capture({ assets: ['host-idle'], files: [previous[0]] });
  checkStyle(prompt);
  assert.doesNotMatch(prompt, /retained poses|approved \[host-/);
});

test('2D sheets retain their pixel-art instructions and original single-part templates', async () => {
  for (const asset of ['portrait', 'cutin-go', 'arena-idle']) {
    const { body, images, prompt } = await capture({ assets: [asset], note: 'Fix the collar.' });
    assert.deepEqual(images, []);
    assert.doesNotMatch(prompt, /DIFFERENT character|illustration and pose guide/);
    assert.equal(body, promptFor(asset, { name: 'Sample' }, 'Fix the collar.'));
  }
  for (const assets of [['arena-run', 'arena-hit'], ['cutin-go', 'cutin-win']]) {
    const { prompt } = await capture({ assets, files: ['raw/arena-idle.png'] });
    assert.match(prompt, /pixel art/i);
    assert.doesNotMatch(prompt, /ULTIMATE|four heads tall/);
    if (assets[0] === 'arena-run') assert.match(prompt, /exactly that pixel-art style.*\n[\s\S]*2\.5 heads tall/);
  }
});

for (const asset of ['portrait', 'arena-idle']) {
  test(`${asset} single-frame repair leaves adjacent pixels alone`, async () => {
    const { prompt } = await capture({ assets: [asset], files: [`raw/${asset}.png`], frame: 2, note: 'Blink.' });
    assert.match(prompt, /Image 1 is the original sheet.*return just frame 2/);
    assert(prompt.includes(`Single frame repair: ${asset} #2.`));
    assert.match(prompt, /Correction: Blink\./);
    assert.doesNotMatch(prompt, /ULTIMATE|four heads tall/);
    const grid = gridOf(asset);
    const original = blank(16 * grid.cols, 16 * grid.rows);
    const replacement = blank(16, 16);
    for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) {
      replacement.data.set([200, 100, 50, 255], 4 * (y * 16 + x));
      for (let i = 0; i < grid.cols * grid.rows; i++) {
        const offset = (16 * Math.floor(i / grid.cols) + y) * original.width + 16 * (i % grid.cols) + x;
        original.data.set([20 + i, 10, 5, 255], 4 * offset);
      }
    }
    const before = original.data.slice();
    const updated = replaceFrame(asset, original, 1, replacement, false);
    for (let i = 0; i < grid.cols * grid.rows; i++) {
      const expected = i === 1 ? replacement : crop({ ...original, data: before }, i, grid);
      assert.deepEqual(crop(updated, i, grid).data, expected.data);
    }
  });
}
