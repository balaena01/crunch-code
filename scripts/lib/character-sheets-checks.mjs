// Run inside server-test's isolated world. All drawings come from the fixture CLIs.
import { blank, decodePNG, encodePNG } from '../../server/characters/png.js';
import { ASSETS, promptFor } from '../../server/characters/pipeline.js';
import { HOST_ASSETS, crop, quickPhases, sheetEdges, sheetJobs } from '../../server/characters/sheets.js';
import { drawAsset } from '../fixtures/fake-draw.mjs';
import { studioHandlers } from '../../server/gm/studio.js';

export async function characterSheetChecks({ request, check, until }) {
  const png = (image) => 'data:image/png;base64,' + image.toString('base64');
  const plan = quickPhases(ASSETS).flatMap(sheetJobs);
  check(plan.length === 6 && new Set(plan.flatMap((job) => job.keys)).size === 13, 'the compact 2D plan has six sheets and all thirteen parts');
  check(sheetJobs(HOST_ASSETS).length === 1, 'a single host sheet contains all three poses');
  const description = 'two green hairpins';
  check(['portrait', 'cutin-oops', 'arena-idle'].every((asset) => promptFor(asset, { name: 'Sample', description }).includes(description)),
    'faces and single-part retries keep the user description even without a draft');
  const shifted = blank(300, 200);
  for (let y = 10; y < 190; y++) for (let x = 30; x < 109; x++) shifted.data[(y * shifted.width + x) * 4 + 3] = 255;
  const split = sheetEdges(shifted, sheetJobs(HOST_ASSETS)[0]);
  check(split.across[1] > 108 && split.across[2] === 200, 'a generated sheet cuts in a nearby gutter, leaving clear boundaries alone');
  const created = (await request('POST', '/api/characters', { name: 'Studio sample' })).json;
  const base = '/api/characters/' + created.character.id;
  const session = '/api/sessions/' + created.session.id;
  const get = async () => (await request('GET', base)).json;
  const art = (asset, body) => request('POST', base + '/art', { asset, ...body });
  const run = async (body, count) => {
    const r = await request('POST', base + '/run', body);
    check(r.status === 202, 'the studio accepts ' + body.action);
    await until(async () => !(await request('GET', session)).json.run);
    const turn = (await request('GET', session)).json.turns.at(-1);
    const calls = turn.events.filter((e) => e.type === 'tool.call' && e.name === 'image_gen');
    check(turn.outcome === 'ok' && calls.length === count, body.action + ' uses ' + count + ' generation job(s)');
    return get();
  };

  const sample = png(drawAsset('cutin-go'));
  const strip = png(drawAsset('host', 'magenta', 'Valid IDs: host-idle, host-take, host-give.'));
  check((await art('../bad', { dataUrl: sample })).status === 400, 'reject paths in a part ID');
  check((await art('host-idle', { version: '../../bad' })).status === 400, 'a version must exist for this part');
  check((await request('POST', '/api/characters/kujira/art', { asset: 'host-idle', dataUrl: sample })).status === 403, 'a built-in character cannot be replaced');
  check((await art('host-sheet', { dataUrl: png(encodePNG(blank(300, 200))) })).status === 400, 'empty pose strips are rejected');
  const uploaded = await art('host-sheet', { dataUrl: strip });
  check(uploaded.status === 200 && uploaded.json.ultimate && uploaded.json.hostDrawn === 3 && !uploaded.json.imported, 'a host can be made from one strip without 2D assets or a model');
  const light = (await request('GET', base + '/export')).json;
  const texture = decodePNG(Buffer.from(light.files['assets/ultimate.png'], 'base64'));
  check(texture.width === 1536 && texture.height === 1024 && texture.data[3] === 0 &&
    [256, 768, 1280].every((x) => texture.data[(texture.width * 200 + x) * 4 + 3] > 0), 'the three columns have transparent margins and aligned heads');
  const imported = await request('POST', '/api/characters/import', light);
  check(imported.status === 201 && imported.json.character.ultimate && imported.json.character.hostDrawn === 3 && !imported.json.character.imported, 'lightweight host-only exports restore three editable poses');
  const edit = await request('POST', '/api/characters/' + imported.json.character.id + '/art', { asset: 'host-take', dataUrl: sample });
  check(edit.status === 200 && edit.json.hostRaws.map((r) => r.history.length).join() === '1,2,1' && edit.json.ultimate !== imported.json.character.ultimate, 'a single pose can be replaced after a light import');

  const partial = await run({ action: 'quick', note: '[skip-cutin-oops]' }, 6);
  check(!partial.refs && partial.drawn === 12 && partial.quickCount === 1 && partial.raws.filter((r) => !r.file).map((r) => r.asset).join() === 'cutin-oops',
    'the host can serve as a reference and an empty cell leaves only that part missing');
  const resumed = await run({ action: 'quick' }, 1);
  check(resumed.raws.every((r) => r.history.length === 1), 'a retry generates only the missing part');
  const first = (await request('POST', base + '/refs', { name: 'ref.png', dataUrl: sample })).json;
  check(first.drawn === 13 && !first.quickCount && first.hasArena && first.cutin && first.portrait && first.ultimate === uploaded.json.ultimate, 'all thirteen 2D slots are ready and the host is unchanged');
  check(first.raws.filter((r) => r.wrong?.length).map((r) => r.asset).join() === 'cutin-go', 'a check belongs only to the affected cut-in');
  // A user may ask GM to do this on their behalf. Declining the prompt must not start a turn.
  const approvals = [];
  const gm = studioHandlers({
    store: {
      characters: {
        must: () => created.character, summary: () => created.character, detail: () => ({ ...created.character, sheet: first.sheet }),
        backends: () => [{ id: 'codex', label: 'Fixture', ready: true }],
      },
      sessions: new Map(), runs: new Map(),
    },
    fail: (_, reason) => reason, permit: (level, _, prompt) => { approvals.push({ level, target: prompt.target }); return 'deny'; },
  });
  const refuse = async (action, assets) => gm.character_run({ id: created.character.id, action, assets });
  check(await refuse('quick') === 'refused' && approvals.at(-1).level === 'danger' && /QUICK · 6 picture/.test(approvals.at(-1).target), 'GM always asks about the six sheets before drawing');
  check(await refuse('repair', ASSETS.slice(0, 5)) === 'refused' && approvals.at(-1).level === 'danger', 'grouping cannot bypass the five-part confirmation');
  check(await refuse('ultimate') === 'refused' && /ULTIMATE · 1 picture/.test(approvals.at(-1).target), 'GM names the one host sheet');
  const repair = await run({ action: 'repair', assets: ['cutin-win', 'cutin-win', 'cutin-go'], notes: { 'cutin-win': 'eye shape' } }, 1);
  check(repair.raws.filter((r) => r.history.length === 2).length === 2 && repair.raws.slice(2).every((r) => r.history.length === 1), 'selected parts share a job, untouched revisions stay intact');
  const restored = (await art('cutin-go', { version: 1 })).json;
  check(restored.raws[0].history.length === 3 && restored.raws[0].wrong?.length === 1, 'restore preserves the picture and its checks as a new revision');
  const readFaces = async () => {
    const pack = (await request('GET', base + '/export?full=1')).json;
    const key = Object.keys(pack.files).find((p) => /^raw\/portrait(?:-v\d+)?\.png$/.test(p));
    const img = decodePNG(Buffer.from(pack.files[key], 'base64'));
    return Array.from({ length: 9 }, (_, i) => encodePNG(crop(img, i, { cols: 3, rows: 3 })));
  };
  const before = await readFaces();
  check((await art('arena-hit', { frame: 3, dataUrl: sample })).status === 400, 'frames outside an animation are rejected');
  check((await art('portrait', { frame: 2, dataUrl: sample })).status === 200, 'one portrait expression can be supplied as an image');
  const edited = await readFaces();
  check(before.every((data, i) => data.equals(edited[i]) === (i !== 1)), 'the other eight portrait cells are unchanged');
  await art('portrait', { frame: 2, version: 1 });
  const reverted = await readFaces();
  check(before.every((data, i) => data.equals(reverted[i])), 'a single frame can be restored');
  await run({ action: 'repair', assets: ['portrait'], frame: 2, note: 'Blink' }, 1);
  const blink = await readFaces();
  check(before.every((data, i) => data.equals(blink[i]) === (i !== 1)), 'the drawing AI replaces one frame and leaves its neighbors byte-identical');
  const redrawn = await run({ action: 'ultimate', backend: 'antigravity', assets: ['host-give'] }, 1);
  check(redrawn.hostRaws.map((r) => r.history.length).join() === '1,1,2' && redrawn.drawn === 13 && redrawn.hasArena, 'one flat-backdrop pose can be redrawn without touching the other poses or the 2D character');
  const full = (await request('GET', base + '/export?full=1')).json;
  check(full?.files?.['raw/host-give-v2.png'] && full.files['assets/ultimate.png'], 'a full export includes the latest pose and texture');
  const copy = await request('POST', '/api/characters/import', full);
  check(copy.status === 201 && copy.json?.character?.id, 'a full export can be imported (HTTP ' + copy.status + ')');
  const updated = await request('POST', '/api/characters/' + copy.json.character.id + '/art', { asset: 'host-give', dataUrl: sample });
  check(updated.status === 200 && updated.json.hostRaws[2].history.map((r) => r.version).join() === '3,2', 'an imported latest-only revision can be replaced without losing its history');
  await request('DELETE', session);
}

export async function preparedArtChecks({ request, check, until }) {
  const get = async (path) => (await request('GET', path)).json;
  const post = async (path, body) => (await request('POST', path, body)).json;
  const initial = await post('/api/characters', { name: 'Pixel source' });
  const source = '/api/characters/' + initial.character.id;
  const session = '/api/sessions/' + initial.session.id;
  const dataUrl = 'data:image/png;base64,' + drawAsset('cutin-win').toString('base64');
  const start = await post(source + '/art', { asset: 'cutin-win', dataUrl });
  check(!start.refs && start.drawn === 1 && !start.hostDrawn, 'one supplied cut-in can start the studio');
  for (const action of ['quick', 'ultimate']) {
    await post(source + '/run', { action, note: '[require-image]' });
    await until(async () => !(await get(session)).run);
    check((await get(session)).turns.at(-1).outcome === 'ok', action + ' uses an existing drawing without an extra reference upload');
  }
  const original = await get(source);
  check(original.drawn === 13 && original.hostDrawn === 3 && original.raws.every((r) => r.history.length === 1),
    'the hand-supplied cut-in is kept and every missing part is drawn only once');
  const light = await get(source + '/export');
  const imported = (await post('/api/characters/import', light)).character;
  const base = '/api/characters/' + imported.id;
  check(!imported.drawn && imported.hasArena, 'light exports remain light until opened for editing');
  const opened = await post(base + '/session', {});
  const d = await get(base);
  check(d.drawn === 13 && d.quickCount === 0 && d.raws.every((r) => r.history.length === 1),
    'opening a light export unpacks all finished sprites without requesting any generation');
  const flagged = (detail) => detail.raws.filter((r) => r.wrong?.some((w) => w.startsWith('BG. WRONG'))).map((r) => r.asset);
  check(!flagged(d).length, 'tight crops from the game do not request redraws for false backgrounds: ' + flagged(d).join());
  const after = await get(base + '/export');
  check(Object.keys(light.files).filter((key) => key.endsWith('.png')).every((key) => light.files[key] === after.files[key]),
    'opening the workshop leaves every finished PNG byte-identical');
  const replaced = await post(base + '/art', { asset: 'arena-hit', frame: 2, dataUrl });
  check(replaced.manifest?.arena.rows.every((r) => r.frames > 0) && replaced.raws.filter((r) => r.history.length > 1).map((r) => r.asset).join() === 'arena-hit',
    'repairing a frame from a light export keeps all the other animation rows');
  const arenaTiles = (pack) => {
    const img = decodePNG(Buffer.from(pack.files['assets/arena.png'], 'base64'));
    const { cols, rows } = JSON.parse(Buffer.from(pack.files['assets/character.json'], 'base64')).arena;
    return rows.flatMap((row, i) => Array.from({ length: row.frames }, (_, x) => ({
      name: row.name + '-' + (x + 1), pixels: encodePNG(crop(img, i * cols + x, { cols, rows: rows.length })),
    })));
  };
  const beforeTiles = arenaTiles(light);
  const afterTiles = arenaTiles(await get(base + '/export'));
  const changed = beforeTiles.filter((tile, i) => !tile.pixels.equals(afterTiles[i].pixels));
  check(changed.map((t) => t.name).join() === 'hit-2', 'only the repaired tile changes in the running game (' + changed.length + ' changed)');
  await post(base + '/session', {});
  check((await get(base)).raws.every((r) => r.history.length === (r.asset === 'arena-hit' ? 2 : 1)),
    'reopening preserves every revision and does not duplicate recovered sprites');
  const faceTiles = (pack) => {
    const img = decodePNG(Buffer.from(pack.files['assets/portrait.png'], 'base64'));
    return Array.from({ length: 9 }, (_, i) => encodePNG(crop(img, i, { cols: 9, rows: 1 })));
  };
  const beforeFaces = faceTiles(light);
  await post(base + '/art', { asset: 'portrait', frame: 2, dataUrl });
  const afterFaces = faceTiles(await get(base + '/export'));
  const changedFaces = beforeFaces.flatMap((tile, i) => tile.equals(afterFaces[i]) ? [] : [i + 1]);
  check(changedFaces.join() === '2', 'only the edited face changes in the running game (' + changedFaces.length + ' changed)');
  const undone = await post(base + '/art', { asset: 'portrait', frame: 2, version: 1 });
  check(!flagged(undone).length, 'restoring a cropped expression does not report a false background');
  const undoFaces = faceTiles(await get(base + '/export'));
  check(beforeFaces.every((tile, i) => tile.equals(undoFaces[i])), 'undo returns a recovered expression to its original game pixels');
  await request('DELETE', '/api/sessions/' + opened.session.id);
  await request('DELETE', session);
}
