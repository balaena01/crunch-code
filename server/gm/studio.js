// GameMaster in the character studio (GUILD → CHARACTERS; server/characters/studio.js). Its tools here:
//   characters_list   read     every character: built in or the user's, how many pictures are drawn and which are
//                              missing, its session; the drawing backends and whether they are ready
//   character_read    read     one character: its settings, reference images, each picture's state (the drawing
//                              AI's self-check and the side-by-side count against the references), compare sheets
//   character_image   read     one picture as an image (a drawn picture, a reference, a compare sheet, the preview),
//                              so the model can compare details itself
//   character_create  normal   a new character from reference images in the user's folders (and its session)
//   character_set     normal   its settings (the words the drawing follows)
//   character_run     normal   a studio action: draft, trial, quick, full, repair, ultimate, redraw, import, locate,
//                    (danger)  count. Drawing many pictures (quick, full, or over DRAW_ASK at once) is asked
//                              every time: each picture takes minutes and uses the backend's plan or credits
// Built-in characters (くじら) are read only. There is no delete: the studio has none (the pictures cost to draw).
import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, latestRaw } from '../characters/pipeline.js';
import { HOST_ASSETS, sheetJobs, validFrame } from '../characters/sheets.js';
import { decodeImage } from '../characters/image.js';
import { encodePNG } from '../characters/png.js';
import { resolveInside } from '../tools.js';
import { msg } from '../i18n.js';

export const ACTIONS = ['draft', 'trial', 'quick', 'repair', 'ultimate', 'full', 'redraw', 'import', 'locate', 'count'];
const TRIAL = ['arena-idle', 'cutin-go'];
const DRAW_ASK = 4; // more pictures than this in one action: asked every time, like full
const MAX_SIDE = 1568; // a picture given to the model: at most this many pixels on its long side
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const SETTABLE = ['name', 'romaji', 'description', 'about', 'look', 'details', 'personality', 'attack', 'skill', 'notes', 'backend'];
const str = { type: 'string' };
const cid = { type: 'string', description: 'The character id (from characters_list).' };

export const STUDIO_DEFS = [
  { name: 'characters_list', level: 'read', description: "The character studio (GUILD → CHARACTERS): every character (built in or the user's own), how many of its pictures are drawn and which are missing, its reference images, its session; and the drawing backends with whether each is ready.", properties: {} },
  { name: 'character_read', level: 'read', description: "One character: its settings (look, details checklist, compare parts, personality, attack, skill, notes), its reference images, and each picture's state: the file, and what is still off (the drawing AI's self-check, and the side-by-side count of stripes and rings against the references). Also the compare sheets and the preview.", properties: { id: cid }, required: ['id'] },
  { name: 'character_image', level: 'read', description: 'Look at one picture of a character, as an image: a picture by its name (cutin-go, arena-idle, portrait, …: the latest drawn), or a file from character_read (ref/…, raw/…, compare/…, preview.png). Compare a drawn picture with the reference images detail by detail.', properties: { id: cid, file: { type: 'string', description: 'A picture name (cutin-go) or a file of the character (ref/front.png, compare/cutin-go.png, preview.png).' } }, required: ['id', 'file'] },
  { name: 'character_create', level: 'normal', description: "Create a character (and its studio session) from reference images in the user's folders (PNG or JPEG, up to 6). Then draft its settings with character_run action draft.", properties: { name: { type: 'string', description: 'Its name (up to 40 characters).' }, romaji: { type: 'string', description: 'Its name in Latin letters (it becomes the id).' }, description: str, refs: { type: 'array', items: { type: 'string' }, description: "Paths of reference images in the user's folders." } }, required: ['name'] },
  { name: 'character_set', level: 'normal', description: "Change a character's settings: the words the drawing follows. Built-in characters cannot be changed.", properties: { id: cid, name: str, romaji: str, description: str, about: str, look: str, details: { type: 'array', items: { type: 'string' }, description: 'The details checklist (each line one detail the pictures must keep).' }, personality: str, attack: str, skill: str, notes: str, backend: { type: 'string', description: 'The drawing backend (from characters_list): codex, grok, antigravity or gemini.' } }, required: ['id'] },
  { name: 'character_run', level: 'normal', description: `Run a studio action as the character's session turn (you get a notice when it ends): draft (the settings from the references), trial (the idle animation and the "go" cut-in; with two backends, a draw-off), quick (group the missing 2D parts in up to six sheets, always ask), repair (group selected 2D assets once), ultimate (one tavern host sheet with missing or selected poses), full (every missing 2D picture separately, always ask), redraw (assets again, with a note saying exactly what to change), import (the latest pictures into the app's files), locate (find the compare parts), count (count stripes and rings again). Drawing more than ${DRAW_ASK} pictures at once is asked every time (full and quick too): it is deferred: the tool answers at once ("Deferred (d…)") and its card waits for the user; when they allow it, Crunch Code runs the call once and you get a notice. Built-in characters cannot be run.`, properties: { id: cid, action: { type: 'string', enum: ACTIONS }, backend: { type: 'string', description: "The drawing backend (default: the character's): codex, grok, antigravity or gemini (Codex, Grok Build, Antigravity, Gemini CLI; characters_list says which are ready)." }, backends: { type: 'array', items: { type: 'string' }, description: 'trial only: two backends for a draw-off.' }, assets: { type: 'array', items: { type: 'string' }, description: `redraw or repair: the selected 2D parts (${ASSETS.join(', ')}). For ultimate omit to draw missing poses or select from ${HOST_ASSETS.join(', ')}.` }, frame: { type: 'integer', description: 'Repair only: select one existing animation or portrait in assets, then choose one frame (1-based, in row order). Other frames are preserved.' }, note: { type: 'string', description: 'For a correction, what to change, concretely (up to 600 characters).' } }, required: ['id', 'action'] },
];

// what a studio turn did, from its events (sessions.js: GameMaster's notice when it ends)
//   → { action, drawn: [asset], failed: [asset], counted, diffs } or null for a turn that drew and counted nothing
export function studioOf(events, display) {
  const evs = Array.isArray(events) ? events : [];
  const calls = new Map();
  const drawn = [];
  const failed = [];
  let counted = 0;
  let diffs = 0;
  for (const e of evs) {
    if (e.type === 'tool.call') calls.set(e.id, e);
    if (e.type !== 'tool.result') continue;
    const c = calls.get(e.id);
    if (!c) continue;
    if (c.name === 'image_gen') {
      let asset = String(e.id).split(':').pop();
      try {
        asset = JSON.parse(c.args || '{}').asset || asset;
      } catch {
        /* the id says it */
      }
      for (const part of String(asset).split(', ')) {
        const success = e.ok || e.images?.some((img) => path.basename(String(img?.path || img)).replace(/(?:-v\d+)?\.png$/, '') === part);
        (success ? drawn : failed).push(part.slice(0, 40));
      }
    } else if (c.name === 'count_check' && e.ok) {
      counted++;
      const m = /^(\d+) difference/.exec(String(e.summary || ''));
      if (m) diffs += Number(m[1]);
    }
  }
  const action = (/🎨\s*([A-Z]+)/.exec(String((display && display.text) || '')) || [])[1] || '';
  if (!drawn.length && !failed.length && !counted && !action) return null;
  return { action: action.toLowerCase(), drawn: drawn.slice(0, 20), failed: failed.slice(0, 20), counted, diffs };
}

// a picture for the model: PNG, at most MAX_SIDE on its long side (a big one is made smaller by averaging)
export function forModel(buf) {
  const img = decodeImage(buf);
  if (!img) return null;
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / MAX_SIDE));
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  if (f === 1 && isPng) return { data: buf, width: img.width, height: img.height };
  if (f === 1) return { data: encodePNG(img), width: img.width, height: img.height };
  const w = Math.ceil(img.width / f);
  const h = Math.ceil(img.height / f);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0, 0];
      let n = 0;
      for (let dy = 0; dy < f && y * f + dy < img.height; dy++) {
        for (let dx = 0; dx < f && x * f + dx < img.width; dx++) {
          const i = ((y * f + dy) * img.width + (x * f + dx)) * 4;
          for (let k = 0; k < 4; k++) sum[k] += img.data[i + k];
          n++;
        }
      }
      for (let k = 0; k < 4; k++) out[(y * w + x) * 4 + k] = Math.round(sum[k] / n);
    }
  }
  return { data: encodePNG({ width: w, height: h, data: out }), width: w, height: h };
}

// deps: the GameMaster handlers' (tools.js): { store, permit, check, host, folders: () => user folders, ok, fail, data,
// uiLang }
export function studioHandlers(deps) {
  const { store, permit, host, ok, fail, data } = deps;
  const studio = () => store.characters || null;
  const none = () => fail('The character studio is not available on this server.');
  const look = (id) => {
    const st = studio();
    try {
      return { st, w: st.must(String(id || '')) };
    } catch {
      return { err: `No character "${String(id || '').slice(0, 40)}". Read characters_list for the ids.` };
    }
  };
  const writable = (id) => {
    const r = look(id);
    if (r.err) return r;
    if (r.w.builtIn) return { err: `"${id}" is a built-in character: it cannot be changed or run (read it only). Create a character of the user's own with character_create.` };
    return r;
  };
  const backendsNow = () => new Map(studio().backends().map((b) => [b.id, b]));
  const sessionInfo = (sid) => {
    const s = sid ? store.sessions.get(sid) : null;
    return s ? { n: s.seq, id: s.id, state: store.meta(s).state } : null;
  };
  // the character's session (made again if it was deleted), as the studio's own route does it (index.js)
  const sessionOf = (id) => {
    const st = studio();
    const w = st.must(id, { writable: true });
    const sid = st.summary(id).sessionId;
    const known = sid && store.sessions.get(sid);
    if (known && known.kind === 'character' && known.character === id) return known;
    const s = store.createCharacterSession({ characterId: id, dir: w.dir, title: st.summary(id).name });
    st.attachSession(id, s.id);
    return s;
  };
  // a reference image in one of the user's folders → PNG bytes, or { err }
  const readRef = async (p) => {
    const abs = path.resolve(String(p || ''));
    const inside = (d) => {
      const rel = path.relative(path.resolve(d), abs);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const folder = deps.folders().filter(inside).sort((a, b) => b.length - a.length)[0];
    if (!folder) return { err: `${p}: only an image in one of the user's folders (OPTIONS → FOLDERS).` };
    try {
      await resolveInside(folder, abs);
    } catch (err) {
      return { err: `${p}: ${String(err.message || err).slice(0, 160)}` };
    }
    if (typeof deps.check === 'function') {
      const c = await deps.check({ target: abs, op: { kind: 'read', paths: [abs], cwd: folder } });
      if (c && c.decision === 'deny') return { err: c.reason || `${p}: stopped by a prohibition of its folder.` };
    }
    let buf;
    try {
      if (fs.statSync(abs).size > MAX_IMAGE_BYTES) return { err: `${p}: too big (more than 12 MB).` };
      buf = fs.readFileSync(abs);
    } catch {
      return { err: `${p}: no such file.` };
    }
    const img = decodeImage(buf);
    if (!img) return { err: `${p}: not a PNG or JPEG picture.` };
    return { name: path.basename(abs), png: buf[0] === 0x89 ? buf : encodePNG(img) };
  };

  return {
    characters_list: async () => {
      const st = studio();
      if (!st) return none();
      const characters = st.list().map((c) => {
        let missing = [];
        try {
          missing = st.detail(c.id).raws.filter((r) => !r.file).map((r) => r.asset);
        } catch {
          missing = [];
        }
        return { id: c.id, name: c.name, builtIn: c.builtIn, refs: c.refs, drawn: c.drawn, total: c.total, missing, imported: c.imported,
          quickSheets: sheetJobs(missing).length, hostReady: !!c.ultimate, hostDrawn: c.hostDrawn, backend: c.backend, session: sessionInfo(c.sessionId) };
      });
      const backends = st.backends().map((b) => ({ id: b.id, label: b.label, ready: !!b.ready, ...(b.reason ? { why: b.reason } : {}) }));
      return ok(data({ characters, backends }), `${characters.length} characters`);
    },

    character_read: async (a = {}) => {
      if (!studio()) return none();
      const r = look(a.id);
      if (r.err) return fail(r.err, 'no such character');
      const d = r.st.detail(r.w.id);
      const sh = d.sheet || {};
      const out = {
        id: d.id,
        builtIn: d.builtIn,
        settings: { name: sh.name, romaji: sh.romaji, description: sh.description, about: sh.about, look: sh.look, details: sh.details || [], compare: (sh.compare || []).map((c) => ({ label: c.label, ref: c.ref })), personality: sh.personality, attack: sh.attack, skill: sh.skill, notes: sh.notes, doubts: sh.doubts || [], backend: sh.backend },
        refs: sh.refs || [],
        quickSheets: d.quickCount,
        hostReady: !!d.ultimate,
        hostBlink: d.hostBlink,
        poses: d.hostRaws.map(({ asset, file, wrong, blink }) => ({ asset, file, blink, off: wrong || [] })),
        pictures: d.raws.map((x) => ({ asset: x.asset, file: x.file, frames: x.frames, ...(x.wrong && x.wrong.length ? { off: x.wrong } : {}), ...(Object.keys(x.trial || {}).length ? { trial: Object.fromEntries(Object.entries(x.trial).map(([b, t]) => [b, t.file])) } : {}) })),
        compare: d.compare,
        preview: d.preview,
        imported: d.imported,
        session: sessionInfo(d.sessionId),
      };
      return ok(data(out), `${d.drawn}/${d.total} drawn`);
    },

    character_image: async (a = {}) => {
      if (!studio()) return none();
      const r = look(a.id);
      if (r.err) return fail(r.err, 'no such character');
      const want = String(a.file || '').trim();
      let abs = null;
      if (ASSETS.includes(want) || HOST_ASSETS.includes(want)) abs = latestRaw(r.w.dir, want);
      else if (/^(ref|raw|compare)\/[\w./-]{1,120}$|^preview\.png$/.test(want) && !want.includes('..')) abs = path.join(r.w.dir, ...want.split('/'));
      else return fail(`"${want.slice(0, 80)}": give a picture name (${ASSETS.join(', ')}) or a file of the character (ref/…, raw/…, compare/…, preview.png).`);
      if (!abs || !fs.existsSync(abs)) return fail(`${r.w.id} has no ${want} yet.`, 'not there');
      const buf = fs.readFileSync(abs);
      const pic = buf.length <= MAX_IMAGE_BYTES ? forModel(buf) : null;
      if (!pic) return fail(`${want} is not a picture that can be shown.`);
      const shown = path.relative(r.w.dir, abs).replace(/\\/g, '/');
      return { ok: true, summary: `${shown} · ${pic.width}×${pic.height}`, output: `${r.w.id}/${shown} (${pic.width}×${pic.height}): the picture follows.`, images: [{ path: abs, name: shown, mimeType: 'image/png', data: pic.data.toString('base64') }] };
    },

    character_create: async (a = {}) => {
      const st = studio();
      if (!st) return none();
      const name = String(a.name || '').trim();
      if (!name) return fail('name is empty.');
      const refs = (Array.isArray(a.refs) ? a.refs : []).slice(0, 6);
      const pics = [];
      for (const p of refs) {
        const got = await readRef(p);
        if (got.err) return fail(got.err);
        pics.push(got);
      }
      const d = await permit('normal', 'character_create', { target: `${name}${a.romaji ? ` (${a.romaji})` : ''} · ${pics.length} reference image(s)`, preview: refs.join('\n') });
      if (d === 'deny') return fail('The user refused to create this character.', 'refused');
      let id;
      try {
        id = st.create({ name, romaji: a.romaji ? String(a.romaji) : '', description: a.description ? String(a.description) : '' });
      } catch (err) {
        return fail(`Not created: ${String(err.message || err).slice(0, 200)}`);
      }
      const stored = [];
      for (const p of pics) {
        try {
          st.addRef(id, { name: p.name, dataUrl: `data:image/png;base64,${p.png.toString('base64')}` });
          stored.push(p.name);
        } catch (err) {
          stored.push(`${p.name}: not stored (${String(err.message || err).slice(0, 80)})`);
        }
      }
      const s = sessionOf(id);
      host.adopt(s);
      return ok({ id, name, refs: stored, session: { n: s.seq, id: s.id } }, `${id} created`);
    },

    character_set: async (a = {}) => {
      if (!studio()) return none();
      const r = writable(a.id);
      if (r.err) return fail(r.err);
      const body = {};
      for (const k of SETTABLE) if (a[k] !== undefined) body[k] = a[k];
      if (!Object.keys(body).length) return fail(`Nothing to change: give one of ${SETTABLE.join(', ')}.`);
      const d = await permit('normal', 'character_set', { target: `${r.w.id} · ${Object.keys(body).join(', ')}`, preview: JSON.stringify(body, null, 1).slice(0, 2000) });
      if (d === 'deny') return fail('The user refused this change.', 'refused');
      try {
        r.st.patch(r.w.id, body);
      } catch (err) {
        return fail(`Not changed: ${String(err.message || err).slice(0, 200)}`);
      }
      return ok({ id: r.w.id, changed: Object.keys(body) }, `${r.w.id} changed`);
    },

    character_run: async (a = {}) => {
      const st = studio();
      if (!st) return none();
      const r = writable(a.id);
      if (r.err) return fail(r.err);
      const action = String(a.action || '');
      if (!ACTIONS.includes(action)) return fail(`action is one of ${ACTIONS.join(', ')}.`);
      const d0 = st.detail(r.w.id);
      if (!(d0.sheet.refs || []).length && (['draft', 'trial', 'full'].includes(action) ||
          (action === 'quick' && !d0.hostDrawn && !d0.drawn && !d0.cutin && !d0.ultimate))) {
        return fail(`${r.w.id} has no reference image: add them first (character_create takes them).`);
      }
      const ready = backendsNow();
      const wanted = action === 'trial' && Array.isArray(a.backends) && a.backends.length ? [...new Set(a.backends.map(String))].slice(0, 2) : [String(a.backend || d0.sheet.backend || 'codex')];
      const notReady = wanted.filter((b) => !ready.get(b) || !ready.get(b).ready);
      if (['draft', 'trial', 'quick', 'repair', 'ultimate', 'full', 'redraw', 'locate', 'count'].includes(action) && notReady.length) return fail(`Backend not ready: ${notReady.join(', ')}. Ready now: ${[...ready.values()].filter((b) => b.ready).map((b) => b.id).join(', ') || 'none'}.`);
      const selection = ['redraw', 'repair', 'ultimate'].includes(action);
      const allowed = action === 'ultimate' ? HOST_ASSETS : ASSETS;
      const assets = selection && Array.isArray(a.assets) ? allowed.filter((x) => a.assets.includes(x)) : [];
      if (selection && !assets.length && !(action === 'ultimate' && a.assets == null)) return fail(`${action} needs assets: some of ${allowed.join(', ')}.`);
      if (action === 'ultimate' && !assets.length && d0.hostRaws.every((x) => x.file)) return fail('Every pose is ready. Select poses with assets to redraw them.');
      const frame = a.frame;
      if (frame != null && (action !== 'repair' || assets.length !== 1 || !validFrame(assets[0], frame) || !d0.raws.some((x) => x.asset === assets[0] && x.file))) {
        return fail('Choose one existing animation or portrait and a frame number within it.');
      }
      const missing = d0.raws.filter((x) => !x.file).map((x) => x.asset);
      const all = action === 'full' || action === 'quick';
      if (all && !missing.length) return fail(`${r.w.id}: every picture is drawn already. Use redraw for some of them.`);
      const pictures = ({ trial: TRIAL.length * wanted.length, full: missing.length, redraw: assets.length,
        quick: d0.quickCount, repair: sheetJobs(assets).length, ultimate: 1 })[action] || 0;
      const labels = wanted.map((b) => (ready.get(b) ? ready.get(b).label : b)).join(' + ');
      const note = String(a.note || '').slice(0, 600);
      const level = all || pictures > DRAW_ASK || assets.length > DRAW_ASK ? 'danger' : 'normal';
      const s0 = (() => {
        const sid = st.summary(r.w.id).sessionId;
        return sid && store.sessions.get(sid);
      })();
      if (s0 && store.runs.has(s0.id)) return fail(`${r.w.id}'s session #${s0.seq} is working now: wait for its notice.`, 'busy');
      // (in the language of the page that started this turn: the user reads it on the BOSS)
      const lang = deps.uiLang === 'en' ? 'en' : 'ja';
      const what = pictures ? msg(lang, 'gmAsk.draw', { n: pictures, labels }) : action === 'import' ? msg(lang, 'gmAsk.import') : msg(lang, 'gmAsk.look', { labels });
      const d = await permit(level, 'character_run', { target: `${d0.name} · ${action.toUpperCase()} · ${pictures} picture(s) · ${labels}`, note: what, preview: [assets.length ? `assets: ${assets.join(', ')}` : '', frame ? `frame: ${frame}` : '', note ? `note: ${note}` : ''].filter(Boolean).join('\n') });
      if (d === 'deny') return fail('The user refused to run this.', 'refused');
      const s = sessionOf(r.w.id);
      if (store.runs.has(s.id)) return fail(`${r.w.id}'s session #${s.seq} is working now: wait for its notice.`, 'busy');
      host.watch(s.id, true);
      const body = { action, ...(action === 'trial' && wanted.length > 1 ? { backends: wanted } : { backend: wanted[0] }), ...(assets.length ? { assets } : {}), ...(frame ? { frame } : {}), ...(note ? { note } : {}) };
      const label = `🎨 ${action.toUpperCase()}${assets.length ? ` · ${assets.join(', ')}` : ''}${frame ? ` #${frame}` : ''}${note ? ` · ${note.slice(0, 80)}` : ''}`;
      const started = store.startTurn(s.id, { content: label, display: { text: label, from: 'gm' }, character: body }, { uiLang: deps.uiLang || 'ja' });
      return ok({ id: r.w.id, action, pictures, backend: labels, session: { n: s.seq, id: s.id }, turnId: started.turnId, next: 'You get a notice when it ends.' }, `${action} started · ${pictures} picture(s)`);
    },
  };
}
