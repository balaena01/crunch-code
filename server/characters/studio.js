// The character studio: character sessions (GUILD → CHARACTERS → "+ new character").
// A character made here lives in DATA_DIR/characters/<id>/:
//   character.json · ref/ (reference images, PNG) · raw/ (what the backend drew, never overwritten;
//   raw/trial/<backend>/ for a draw-off) · compare/ · preview.png · assets/ (what the app loads,
//   served as /assets/characters/<id>/…)
// Characters that ship with the app (art/characters/<id>, くじら) are listed too, read-only.
// A session of kind 'character' runs studio actions as its turns, so progress streams through the
// same LOG (each picture shows there) and arena (the assets are RAID members):
//   draft   the backend looks at the reference images and drafts the English settings
//           (look, details checklist, compare boxes, personality, attack, skill, notes)
//   trial   the idle animation and the "go" cut-in only, by one backend or two side by side (draw-off)
//   full    everything not drawn yet (idle and go first, the portrait last), then import
//   quick   group the missing parts into at most six sheets and import the individual parts
//   repair  one pass over just the selected parts, with a note for each
//   ultimate  a full-body pose sheet for the tavern, independent of the mascot
//   redraw  some assets again, with one more instruction
//   import  turn the latest pictures into the app's files
//   locate  find the compare parts in cut-ins drawn without them
//   count   count stripes, rings and toggles on the compare sheets, reference against picture
//           (also run by itself after cut-ins are drawn, when the character has compare parts)
// A character also travels as one file (share.js): exported from GUILD → CHARACTERS, imported there
// as a new character of this person's own.
import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, CUTINS, FACES, BUILTIN_ART, BUILTIN_OUT, loadSheet, generate, importCharacter, locate, countCheck, latestRaw, nextRaw, wrongLines } from './pipeline.js';
import { exportShare, readShare, cleanManifest, cleanWording, shareSizes } from './share.js';
import { decodePNG } from './png.js';
import { HOST_ASSETS, checkPart, crop, existingArt, frameCount, generateSheets, quickPhases, replaceFrame, revisions, savePart, sheetJobs, unpackPixels, validFrame } from './sheets.js';
import { buildHost, hostBlink } from './host-atlas.js';
import { backendOf, listBackends } from './backends.js';
import { httpError } from '../sessions.js';

const TEXT_FIELDS = { name: 40, romaji: 60, description: 2000, look: 2000, personality: 800, attack: 600, skill: 800, notes: 2000, about: 400 };
const MAX_REF_BYTES = 8 * 1024 * 1024;
const TRIAL = ['arena-idle', 'cutin-go'];
const RESERVED = new Set(['import']); // words the API uses after /api/characters/
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const fileTime = (f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
const L = (lang, ja, en) => (lang === 'en' ? en : ja);

function uploadedPng(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw httpError(400, 'err.character.refPng');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAX_REF_BYTES || (buf.length >= 24 && buf.readUInt32BE(16) * buf.readUInt32BE(20) > 16777216)) throw httpError(413, 'err.character.refBig');
  try {
    return { buf, img: decodePNG(buf) };
  } catch {
    throw httpError(400, 'err.character.refPng');
  }
}

export class CharacterStudio {
  constructor({ dataDir, harnesses }) {
    this.root = path.join(dataDir, 'characters');
    this.harnesses = harnesses;
    fs.mkdirSync(this.root, { recursive: true });
  }

  builtInIds() {
    if (!fs.existsSync(BUILTIN_ART)) return [];
    return fs.readdirSync(BUILTIN_ART).filter((d) => fs.existsSync(path.join(BUILTIN_ART, d, 'character.json')));
  }

  userIds() {
    return fs.readdirSync(this.root).filter((d) => /^[a-z0-9-]{1,40}$/.test(d) && fs.existsSync(path.join(this.root, d, 'character.json')));
  }

  where(id) {
    if (!/^[a-z0-9-]{1,40}$/.test(String(id || ''))) return null;
    if (fs.existsSync(path.join(this.root, id, 'character.json'))) return { id, dir: path.join(this.root, id), outDir: path.join(this.root, id, 'assets'), builtIn: false };
    if (this.builtInIds().includes(id)) return { id, dir: path.join(BUILTIN_ART, id), outDir: path.join(BUILTIN_OUT, id), builtIn: true };
    return null;
  }

  must(id, { writable = false } = {}) {
    const w = this.where(id);
    if (!w) throw httpError(404, 'err.character.notFound', { id: String(id) });
    if (writable && w.builtIn) throw httpError(403, 'err.character.builtIn');
    return w;
  }

  // the app's files for a character (what /assets/characters/<id>/ serves)
  assetFile(id, file) {
    const w = this.where(id);
    if (!w || !/^[\w.-]{1,80}$/.test(file)) return null;
    const f = path.join(w.outDir, file);
    return fs.existsSync(f) ? f : null;
  }

  manifest(w) {
    const f = path.join(w.outDir, 'character.json');
    return fs.existsSync(f) ? readJSON(f) : null;
  }

  summary(id) {
    const w = this.must(id);
    const { sheet } = loadSheet(w.dir);
    const m = this.manifest(w);
    const drawn = ASSETS.filter((a) => latestRaw(w.dir, a)).length;
    const stamp = fileTime(path.join(w.outDir, 'ultimate.png'));
    const ultimate = w.builtIn && id === 'kujira' ? '/assets/ultimate/kujira.webp' :
      stamp ? `/assets/characters/${id}/ultimate.png?v=${Math.round(stamp)}` : null;
    return {
      id,
      name: sheet.name || id,
      romaji: sheet.romaji || '',
      builtIn: w.builtIn,
      sessionId: sheet.sessionId || null,
      backend: sheet.backend || 'codex',
      refs: (sheet.refs || []).length,
      drawn,
      total: ASSETS.length,
      imported: !!m,
      ultimate,
      hostProps: sheet.hostProps || {},
      hostDrawn: HOST_ASSETS.filter((a) => latestRaw(w.dir, a)).length,
      // ?v= changes when the file does, so a redrawn face is never an old copy from the browser
      portrait: m && m.portrait ? `/assets/characters/${id}/${m.portrait.file}?v=${Math.round(fileTime(path.join(w.outDir, m.portrait.file)))}` : null,
      portraitCell: m && m.portrait ? m.portrait.cell : null,
      cutin: m && m.cutins && m.cutins.go ? `/assets/characters/${id}/${m.cutins.go}` : null,
      hasArena: !!(m && m.arena),
      fromFile: sheet.origin === 'file',
      share: m || stamp ? shareSizes(w, sheet) : null,
    };
  }

  list() {
    const ids = [...this.builtInIds(), ...this.userIds().filter((id) => !this.builtInIds().includes(id))];
    return ids.map((id) => {
      try {
        return this.summary(id);
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  detail(id) {
    const w = this.must(id);
    const { sheet } = loadSheet(w.dir);
    const rel = (f) => (f ? path.relative(w.dir, f).replace(/\\/g, '/') : null);
    const trialDir = path.join(w.dir, 'raw', 'trial');
    const trials = fs.existsSync(trialDir) ? fs.readdirSync(trialDir).filter((b) => backendOf(b)) : [];
    const part = (asset) => {
      const history = revisions(w.dir, asset);
      const f = history.length ? path.join(w.dir, history[0].file) : null;
      const trial = {};
      for (const b of trials) {
        const t = path.join(trialDir, b, `${asset}.png`);
        if (fs.existsSync(t)) trial[b] = { file: rel(t), wrong: wrongLines(t.replace(/\.png$/, '.check.txt')) };
      }
      const frames = frameCount(asset);
      return { asset, file: rel(f), history, frames, wrong: f ? wrongLines(f.replace(/\.png$/, '.check.txt')) : null, trial };
    };
    const raws = ASSETS.map(part);
    const blink = w.builtIn ? null : hostBlink(w);
    const hostRaws = HOST_ASSETS.map((asset) => {
      const row = part(asset);
      row.blink = blink ? !blink.missing.includes(asset) : null;
      if (row.blink === false) {
        row.wrong = [...(row.wrong || []), 'EYES. WRONG (pair not detected): Show both open eyes clearly, with visible pupils and whites. Keep hair clear of the eyes.'];
      }
      return row;
    });
    const cmpDir = path.join(w.dir, 'compare');
    const compare = fs.existsSync(cmpDir) ? fs.readdirSync(cmpDir).filter((f) => f.endsWith('.png')).map((f) => `compare/${f}`) : [];
    return {
      ...this.summary(id),
      sheet: { ...sheet },
      raws,
      hostRaws, hostBlink: blink,
      quickCount: sheetJobs(raws.filter((a) => !a.file).map((a) => a.asset)).length,
      trials,
      compare,
      preview: fs.existsSync(path.join(w.dir, 'preview.png')) ? 'preview.png' : null,
      manifest: this.manifest(w),
    };
  }

  backends() {
    return listBackends(this.harnesses);
  }

  create({ name, romaji = '', description = '' } = {}) {
    const nm = String(name || '').trim();
    if (!nm || Array.from(nm).length > TEXT_FIELDS.name) throw httpError(400, 'err.character.name');
    let base = slug(romaji) || slug(nm) || 'chara';
    if (this.builtInIds().includes(base) || RESERVED.has(base)) base = `${base}-2`;
    let id = base;
    for (let n = 2; fs.existsSync(path.join(this.root, id)); n++) id = `${base}-${n}`;
    const dir = path.join(this.root, id);
    fs.mkdirSync(path.join(dir, 'ref'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
    const sheet = { id, name: nm, romaji: String(romaji || '').trim().slice(0, TEXT_FIELDS.romaji), description: String(description || '').slice(0, TEXT_FIELDS.description), about: '', refs: [], look: '', details: [], compare: [], personality: '', attack: '', skill: '', notes: '', backend: 'codex', sessionId: null };
    this.write(dir, sheet);
    return id;
  }

  write(dir, sheet) {
    fs.writeFileSync(path.join(dir, 'character.json'), `${JSON.stringify(sheet, null, 2)}\n`);
  }

  update(id, fn) {
    const w = this.must(id, { writable: true });
    const { sheet } = loadSheet(w.dir);
    fn(sheet, w);
    this.write(w.dir, sheet);
    return sheet;
  }

  attachSession(id, sessionId) {
    this.update(id, (s) => (s.sessionId = sessionId));
  }

  preparePixels(id) {
    const w = this.must(id, { writable: true });
    if (loadSheet(w.dir).sheet.origin === 'file') unpackPixels(w, this.manifest(w));
  }

  // reference images arrive as PNG data URLs (the browser converts other formats first)
  addRef(id, { name, dataUrl } = {}) {
    const { buf } = uploadedPng(dataUrl);
    return this.update(id, (sheet, w) => {
      if ((sheet.refs || []).length >= 6) throw httpError(400, 'err.character.refMany');
      const base = slug(String(name || '').replace(/\.\w+$/, '')) || 'ref';
      let file = `ref/${base}.png`;
      for (let n = 2; fs.existsSync(path.join(w.dir, file)); n++) file = `ref/${base}-${n}.png`;
      fs.mkdirSync(path.join(w.dir, 'ref'), { recursive: true });
      fs.writeFileSync(path.join(w.dir, file), buf);
      sheet.refs = [...(sheet.refs || []), file];
    });
  }

  // A revision is never overwritten. Only use an exact version from this asset's own history.
  replaceArt(id, { asset, version, frame, dataUrl } = {}) {
    const w = this.must(id, { writable: true });
    const strip = asset === 'host-sheet';
    const host = strip || HOST_ASSETS.includes(asset);
    if (!host && !ASSETS.includes(asset)) throw httpError(400, 'err.character.noAssets');
    if (!host) this.preparePixels(id);
    const rev = version != null && !strip && revisions(w.dir, asset).find((r) => r.version === version);
    if (version != null && !rev) throw httpError(400, 'err.character.version');
    if (frame != null) {
      if (host || !Number.isInteger(frame) || !latestRaw(w.dir, asset)) throw httpError(400, 'err.character.art');
      const current = decodePNG(fs.readFileSync(latestRaw(w.dir, asset)));
      const source = rev ? decodePNG(fs.readFileSync(path.join(w.dir, rev.file))) : uploadedPng(dataUrl).img;
      try {
        replaceFrame(asset, current, frame - 1, source, !!rev);
      } catch {
        throw httpError(400, 'err.character.art');
      }
      savePart(w.dir, asset, current);
    } else if (rev) {
      const src = path.join(w.dir, rev.file);
      const dest = nextRaw(w.dir, asset);
      for (const ext of ['.png', '.check.txt', '.boxes.txt', '.bg.txt', '.count.txt']) {
        const file = src.replace(/\.png$/, ext);
        if (fs.existsSync(file)) fs.copyFileSync(file, dest.replace(/\.png$/, ext));
      }
    } else {
      const { img } = uploadedPng(dataUrl);
      const keys = strip ? HOST_ASSETS : [asset];
      const parts = keys.map((key, i) => crop(img, i, { cols: keys.length, rows: 1 }));
      // Validate all columns before publishing any of them.
      let checks;
      try {
        checks = parts.map((part, i) => checkPart(keys[i], part));
      } catch {
        throw httpError(400, 'err.character.art');
      }
      parts.forEach((part, i) => savePart(w.dir, keys[i], part, '', checks[i]));
    }
    if (host) buildHost(w);
    else this.importAll(w, () => {}, { only: [asset], frame });
  }

  removeRef(id, ref) {
    return this.update(id, (sheet, w) => {
      if (!(sheet.refs || []).includes(ref)) throw httpError(404, 'err.character.refMissing');
      sheet.refs = sheet.refs.filter((r) => r !== ref);
      sheet.compare = (sheet.compare || []).filter((c) => c.ref !== ref);
      fs.rmSync(path.join(w.dir, ref), { force: true });
    });
  }

  // the settings a person edits (and the draft fills in)
  patch(id, body = {}) {
    return this.update(id, (sheet) => applyFields(sheet, body));
  }

  // a draw-off was decided: that backend's trial pictures become the character's first raws
  adopt(id, backendId) {
    if (!backendOf(backendId)) throw httpError(400, 'err.character.backend');
    return this.update(id, (sheet, w) => {
      const src = path.join(w.dir, 'raw', 'trial', backendId);
      for (const asset of TRIAL) {
        const f = path.join(src, `${asset}.png`);
        if (!fs.existsSync(f)) continue;
        const to = nextRaw(w.dir, asset);
        fs.copyFileSync(f, to);
        for (const ext of ['.check.txt', '.boxes.txt', '.bg.txt']) if (fs.existsSync(f.replace(/\.png$/, ext))) fs.copyFileSync(f.replace(/\.png$/, ext), to.replace(/\.png$/, ext));
      }
      sheet.backend = backendId;
    });
  }

  // ── one file to pass a character around (share.js) ──────────────────────
  // full: also the reference images and the latest pictures, so it can be redrawn
  shareFile(id, { full = false } = {}) {
    const w = this.must(id);
    if (!this.manifest(w) && !fs.existsSync(path.join(w.outDir, 'ultimate.png'))) throw httpError(400, 'err.character.notImported');
    const { sheet } = loadSheet(w.dir);
    return { name: `${id}${full ? '-full' : ''}.crunch-character.json`, body: exportShare(w, sheet, { full }) };
  }

  // a file someone shared becomes a new character of this person's own (a new id when the name is taken)
  importShare(obj) {
    const { sheet: given, files, manifest, host } = readShare(obj);
    const nm = String(given.name || '').trim();
    if (!nm || Array.from(nm).length > TEXT_FIELDS.name) throw httpError(400, 'err.character.name');
    const base = slug(given.id) || slug(given.romaji) || slug(nm) || 'chara';
    const taken = (x) => RESERVED.has(x) || this.builtInIds().includes(x) || fs.existsSync(path.join(this.root, x));
    let id = base;
    for (let n = 2; taken(id); n++) id = `${base}-${n}`;
    // everything is written aside first, then moved into place in one step
    const tmp = path.join(this.root, `.import-${id}-${Date.now().toString(36)}`);
    try {
      for (const d of ['ref', 'raw', 'assets']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
      for (const [rel, buf] of files) fs.writeFileSync(path.join(tmp, ...rel.split('/')), buf);
      // A light export has no originals. Reuse its finished columns so changing
      // one pose never requires drawing the other two again.
      if (host) {
        for (const [i, key] of HOST_ASSETS.entries()) {
          if (latestRaw(tmp, key)) continue;
          const part = crop(host, i, { cols: HOST_ASSETS.length, rows: 1 });
          let checks;
          try {
            checks = checkPart(key, part);
          } catch {
            throw httpError(400, 'err.character.shareBad', { path: 'assets/ultimate.png' });
          }
          savePart(tmp, key, part, '', checks);
        }
      }
      const listed = (Array.isArray(given.refs) ? given.refs : []).filter((r) => typeof r === 'string' && files.has(r));
      const refs = [...new Set([...listed, ...[...files.keys()].filter((k) => k.startsWith('ref/'))])].slice(0, 6);
      const sheet = { id, name: nm, romaji: '', description: '', about: '', refs, look: '', details: [], compare: [], personality: '', attack: '', skill: '', notes: '', backend: 'codex', sessionId: null, origin: 'file' };
      applyFields(sheet, { ...given, name: nm });
      const poses = cleanWording(given.poses, Object.keys(CUTINS));
      const faces = cleanWording(given.faces, FACES.map(([k]) => k));
      if (poses) sheet.poses = poses;
      if (faces) sheet.faces = faces;
      this.write(tmp, sheet);
      const has = (f) => files.has(`assets/${f}`);
      if (manifest) fs.writeFileSync(path.join(tmp, 'assets', 'character.json'), `${JSON.stringify(cleanManifest(manifest, { id, name: nm, romaji: sheet.romaji, has }), null, 2)}\n`);
      fs.renameSync(tmp, path.join(this.root, id));
      if (host) hostBlink(this.must(id), host);
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw err;
    }
    return id;
  }

  // ── a studio action as a session turn ───────────────────────────────────
  async run({ s, body, emit, signal, uiLang = 'ja' }) {
    const w = this.must(s.character, { writable: true });
    const action = String(body.action || '');
    const { sheet } = loadSheet(w.dir);
    const ready = new Map(this.backends().map((b) => [b.id, b]));
    const pickBackend = (id) => {
      const b = backendOf(id || sheet.backend || 'codex');
      if (!b) throw httpError(400, 'err.character.backend');
      const st = ready.get(b.id);
      if (!st || !st.ready) throw httpError(400, 'err.character.backendNotReady', { backend: b.label });
      return b;
    };
    emit({ type: 'turn.start' });
    let summary = '';
    const say = (text) => {
      summary += text;
      emit({ type: 'text.delta', text });
    };
    const compact = ['quick', 'repair', 'ultimate'].includes(action);
    if (sheet.origin === 'file' && ['quick', 'repair', 'redraw', 'trial', 'full', 'import'].includes(action)) unpackPixels(w, this.manifest(w));
    if (!(sheet.refs || []).length && (['draft', 'trial', 'full'].includes(action) ||
        (action === 'quick' && !existingArt(w.dir)))) throw httpError(400, 'err.character.noRefs');

    if (action === 'draft') {
      const backend = pickBackend(body.backend);
      emit({ type: 'tool.call', id: 'draft', name: 'draft_settings', args: JSON.stringify({ backend: backend.id, refs: sheet.refs.length }) });
      const text = await backend.ask({ prompt: draftPrompt(sheet, w.dir, uiLang), images: sheet.refs.map((r) => path.join(w.dir, r)), cwd: w.dir, signal });
      const draft = parseDraft(text, sheet, w.dir);
      if (!draft) {
        emit({ type: 'tool.result', id: 'draft', ok: false, summary: 'no JSON', output: text.slice(0, 2000) });
        throw httpError(502, 'err.character.draftFailed');
      }
      this.update(s.character, (sh) => applyFields(sh, draft));
      emit({ type: 'tool.result', id: 'draft', ok: true, summary: `${(draft.details || []).length} details · ${(draft.compare || []).length} parts`, output: JSON.stringify(draft, null, 1).slice(0, 4000) });
      say(L(uiLang, '設定の下書きができました。工房で読んで、違うところを直してから試し描きへ進んでください。', 'The settings are drafted. Read them in the studio, fix what is off, then go on to the trial drawing.'));
      const doubts = (draft.doubts || []).length;
      if (doubts) say(L(uiLang, `\n\nAI が迷ったところが ${doubts} つあります（工房に出ています）。参照画像を見て、正しい方に直してください。`, `\n\nThe AI was unsure about ${doubts} thing(s) (shown in the studio). Check them against the references and fix the settings.`));
    } else if (compact || action === 'trial' || action === 'full' || action === 'redraw') {
      const wanted = (Array.isArray(body.backends) && body.backends.length ? body.backends : [body.backend || sheet.backend || 'codex']).slice(0, 2);
      const backends = [...new Set(wanted)].map(pickBackend);
      const drawOff = action === 'trial' && backends.length > 1;
      let plan;
      if (action === 'trial') plan = [TRIAL];
      else if (action === 'redraw') plan = [cleanAssets(body.assets)];
      else if (action === 'ultimate') {
        const keys = HOST_ASSETS.filter((a) => body.assets == null ? !latestRaw(w.dir, a) : Array.isArray(body.assets) && body.assets.includes(a));
        plan = [keys];
      } else if (compact) {
        const keys = action === 'repair' ? cleanAssets(body.assets) : ASSETS.filter((a) => !latestRaw(w.dir, a));
        plan = quickPhases(keys);
      } else {
        const missing = ASSETS.filter((a) => !latestRaw(w.dir, a));
        plan = [missing.filter((a) => TRIAL.includes(a)), missing.filter((a) => !TRIAL.includes(a) && a !== 'portrait'), missing.filter((a) => a === 'portrait')].filter((p) => p.length);
      }
      if (!plan.flat().length) throw httpError(400, action === 'full' || action === 'quick' ? 'err.character.allDrawn' : 'err.character.noAssets');
      const frame = body.frame;
      if (frame != null && (action !== 'repair' || plan.flat().length !== 1 || !validFrame(plan[0][0], frame) || !latestRaw(w.dir, plan[0][0]))) {
        throw httpError(400, 'err.character.art');
      }
      const note = String(body.note || '').slice(0, 600);
      const wf = { id: `chr-${Date.now().toString(36)}`, title: `${sheet.name} · ${action.toUpperCase()}`, phases: [] };
      plan.forEach((assets, i) => {
        if (drawOff) for (const b of backends) wf.phases.push({ id: `p${i}-${b.id}`, title: b.label, members: assets.map((a) => ({ id: `${b.id}:${a}`, label: `${a} · ${b.label}` })) });
        else wf.phases.push({ id: `p${i}`, title: i === 0 ? L(uiLang, 'まず', 'first') : i === plan.length - 1 && plan.length > 2 ? L(uiLang, '最後', 'last') : L(uiLang, '本番', 'main'), members: assets.map((a) => ({ id: a, label: a })) });
      });
      emit({ type: 'workflow.start', workflow: wf });
      if (compact) {
        const count = plan.reduce((n, phase) => n + sheetJobs(phase).length, 0);
        say(L(uiLang, `${backends[0].label} で ${count} 枚を生成し、${plan.flat().length} 種類の素材に分けます。\n\n`, `Drawing ${count} sheet(s) with ${backends[0].label} for ${plan.flat().length} parts.\n\n`));
      } else say(L(uiLang, `${backends.map((b) => b.label).join(' と ')} で ${plan.flat().length} 枚描きます。1枚に数分かかります。\n\n`, `Drawing ${plan.flat().length} picture(s) with ${backends.map((b) => b.label).join(' and ')}. Each takes a few minutes.\n\n`));
      const results = [];
      const runPhase = async (assets, i, backend, target) => {
        const phaseId = drawOff ? `p${i}-${backend.id}` : `p${i}`;
        const mid = (a) => (drawOff ? `${backend.id}:${a}` : a);
        emit({ type: 'workflow.update', id: wf.id, phaseId, status: 'running' });
        const draw = compact ? generateSheets : generate;
        // The workflow tracks each cut-out, while the log counts actual generation requests.
        const batches = compact ? sheetJobs(assets).map(({ keys }) => ({ keys, parts: [] })) : [];
        const batchOf = (a) => batches.find((batch) => batch.keys.includes(a));
        const res = await draw({
          dir: w.dir,
          sheet: loadSheet(w.dir).sheet,
          assets,
          backend,
          note,
          notes: body.notes || {},
          frame,
          jobs: drawOff ? 1 : 2,
          signal,
          target,
          onStart: (a) => {
            emit({ type: 'workflow.update', id: wf.id, phaseId, memberId: mid(a), status: 'running', note: backend.label });
            const batch = batchOf(a);
            if (batch && batch.keys[0] !== a) return;
            const asset = batch ? batch.keys.join(', ') : a;
            emit({ type: 'tool.call', id: mid(a), name: 'image_gen', args: JSON.stringify({ asset, frame, backend: backend.id, ...(note ? { note } : {}) }) });
          },
          onDone: (r) => {
            emit({ type: 'workflow.update', id: wf.id, phaseId, memberId: mid(r.asset), status: r.ok ? 'done' : 'failed', note: r.ok ? `${r.secs}s` : 'failed' });
            const batch = batchOf(r.asset);
            if (batch) {
              batch.parts.push(r);
              if (batch.parts.length < batch.keys.length) return;
              const images = batch.parts.filter((p) => p.ok).map((p) => p.file);
              const output = batch.parts.map((p) => `${p.asset} · ${p.ok ? p.wrong?.join('\n') || 'OK' : p.error}`).join('\n');
              emit({ type: 'tool.result', id: mid(batch.keys[0]), ok: images.length === batch.keys.length, summary: `${images.length}/${batch.keys.length}`, output: output.slice(0, 4000), images, ms: r.secs * 1000 });
              return;
            }
            const wrong = r.wrong || [];
            emit({ type: 'tool.result', id: mid(r.asset), ok: r.ok, summary: r.ok ? (wrong.length ? `${wrong.length} item(s) still off` : r.wrong ? 'self-check OK' : 'saved') : r.error.slice(0, 80), output: r.ok ? (fs.existsSync(r.report) ? fs.readFileSync(r.report, 'utf8').slice(0, 4000) : '') : r.error, ...(r.ok ? { images: [r.file] } : {}), ms: r.secs * 1000 });
          },
        });
        emit({ type: 'workflow.update', id: wf.id, phaseId, status: res.every((r) => r.ok) ? 'done' : 'failed' });
        results.push(...res.map((r) => ({ ...r, backend: backend.id })));
      };
      for (const [i, assets] of plan.entries()) {
        if (signal && signal.aborted) break;
        if (drawOff) await Promise.all(backends.map((b) => runPhase(assets, i, b, (a) => path.join(w.dir, 'raw', 'trial', b.id, `${a}.png`))));
        else await runPhase(assets, i, backends[0], null);
      }
      emit({ type: 'workflow.end', id: wf.id, status: results.every((r) => r.ok) ? 'done' : 'failed' });
      if (signal && signal.aborted) throw new Error('aborted');
      const ok = results.filter((r) => r.ok);
      // the background check's lines (pipeline.js noteBackdrop: "BG. WRONG …") are told apart from the AI's self-check
      const isBg = (l) => /^BG\. WRONG/.test(l);
      const off = ok.filter((r) => (r.wrong || []).some((l) => !isBg(l)));
      const bgLeft = ok.filter((r) => (r.wrong || []).some(isBg));
      const sayBg = () => {
        if (bgLeft.length) say(L(uiLang, ` ${bgLeft.length} 枚は、背景がうまく抜けませんでした（${bgLeft.map((r) => r.asset).join('・')}。確認ボードで黄色）。「描き直す」で、もう一度描かせてください。`, ` In ${bgLeft.length}, the background did not come out (${bgLeft.map((r) => r.asset).join(', ')}; yellow on the review board). Draw them again with "redraw".`));
      };
      if (drawOff) {
        say(L(uiLang, `描き比べができました（${ok.length}/${results.length} 枚）。工房の確認ボードで並べて見て、気に入った方を選んでください。`, `The draw-off is done (${ok.length}/${results.length}). Compare them on the review board in the studio and pick the one you like.`));
        sayBg();
      } else {
        if (backends[0].id !== sheet.backend && action !== 'redraw') this.update(s.character, (sh) => (sh.backend = backends[0].id));
        if (ok.length && action === 'ultimate') buildHost(w);
        else if (ok.length) this.importAll(w, emit, { only: action === 'full' ? null : ok.map((r) => r.asset), frame });
        const counted = compact ? [] : await this.countAll(w, backends[0], ok.map((r) => r.asset).filter((a) => a.startsWith('cutin-')), emit, signal);
        if (signal && signal.aborted) throw new Error('aborted');
        if (compact) say(L(uiLang, `${ok.length}/${results.length} 種類の素材を保存しました。`, `Saved ${ok.length}/${results.length} parts.`));
        else say(L(uiLang, `${ok.length}/${results.length} 枚描けました。`, `${ok.length}/${results.length} picture(s) drawn.`));
        if (action === 'ultimate') {
          const blink = hostBlink(w);
          if (blink) {
            const { ready, total, missing } = blink;
            say(L(uiLang, ` まばたき対応は${ready}/${total}ポーズです。`, ` Blinking works in ${ready}/${total} poses.`));
            if (missing.length) say(L(uiLang, ` 両目を検出できなかったポーズは${missing.join('・')}です。確認ボードで描き直せます。`, ` Eye pair not detected in ${missing.join(', ')}. You can redraw these poses on the review board.`));
          } else say(L(uiLang, ' 3ポーズがそろうとまばたきを判定します。', ' Blinking is checked once all three poses are ready.'));
        }
        const diffs = counted.reduce((n, c) => n + c.diffs.length, 0);
        if (counted.length) say(diffs ? L(uiLang, ` 数を数え直したら、お手本とちがう所が ${diffs} つありました（確認ボードで黄色）。`, ` The side-by-side count found ${diffs} difference(s) from the references (yellow on the review board).`) : L(uiLang, ' 縞や輪の数は、お手本と同じでした。', ' The stripes and rings count the same as the references.'));
        if (off.length) say(L(uiLang, ` ${off.length} 枚は、描いた AI の自己チェックで「まだ違う」所が残っています（確認ボードに出ます）。`, ` In ${off.length}, the AI's own check still lists something off (shown on the review board).`));
        sayBg();
        if (results.length > ok.length) say(L(uiLang, ` 描けなかった ${results.length - ok.length} 枚は「描き直す」でもう一度試せます。`, ` Try the ${results.length - ok.length} that failed again with "redraw".`));
      }
    } else if (action === 'count') {
      const backend = pickBackend(body.backend);
      const assets = Object.keys(CUTINS).map((k) => `cutin-${k}`).filter((a) => latestRaw(w.dir, a));
      if (!assets.length) throw httpError(400, 'err.character.noAssets');
      if (!(sheet.compare || []).length) throw httpError(400, 'err.character.noCompare');
      this.importAll(w, emit, { only: ['cutin'] }); // fresh compare sheets for the latest pictures
      const counted = await this.countAll(w, backend, assets, emit, signal);
      if (signal && signal.aborted) throw new Error('aborted');
      const diffs = counted.reduce((n, c) => n + c.diffs.length, 0);
      say(L(uiLang, `${counted.length} 枚の数を数え直しました。お手本とちがう所: ${diffs}`, `Counted ${counted.length} picture(s) again. Differences from the references: ${diffs}`));
    } else if (action === 'import') {
      this.importAll(w, emit, {});
      say(L(uiLang, 'アプリ用に整えました。', 'Imported for the app.'));
    } else if (action === 'locate') {
      const backend = pickBackend(body.backend);
      emit({ type: 'tool.call', id: 'locate', name: 'locate_parts', args: JSON.stringify({ backend: backend.id }) });
      const found = await locate({ dir: w.dir, sheet, assets: Object.keys(CUTINS).map((k) => `cutin-${k}`), backend, signal });
      emit({ type: 'tool.result', id: 'locate', ok: true, summary: found.map((f) => `${f.asset}:${f.parts}`).join(' '), output: '' });
      this.importAll(w, emit, { only: ['cutin'] });
      say(L(uiLang, '比べる場所を探して、比べ用の画像を作り直しました。', 'Found the parts and rebuilt the compare sheets.'));
    } else {
      throw httpError(400, 'err.character.action', { action });
    }
    emit({ type: 'usage', prompt: 0, completion: 0, cacheHit: 0, estimated: true });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: summary }] });
  }

  // the side-by-side count for some cut-ins, two at a time; each shows in the LOG as its own step
  async countAll(w, backend, assets, emit, signal) {
    const { sheet } = loadSheet(w.dir);
    if (!(sheet.compare || []).length || !assets.length) return [];
    const done = [];
    const queue = assets.slice();
    const one = async () => {
      while (queue.length && !(signal && signal.aborted)) {
        const asset = queue.shift();
        const id = `count-${asset}`;
        emit({ type: 'tool.call', id, name: 'count_check', args: JSON.stringify({ asset, backend: backend.id }) });
        try {
          const r = await countCheck({ dir: w.dir, sheet, asset, backend, signal });
          if (!r) {
            emit({ type: 'tool.result', id, ok: true, summary: 'no compare sheet', output: '' });
            continue;
          }
          done.push({ asset, ...r });
          emit({ type: 'tool.result', id, ok: true, summary: r.diffs.length ? `${r.diffs.length} difference(s)` : 'same counts', output: r.diffs.join('\n') || fs.readFileSync(r.file, 'utf8').slice(0, 2000) });
        } catch (err) {
          emit({ type: 'tool.result', id, ok: false, summary: 'count failed', output: String(err.message || err).slice(0, 400) });
        }
      }
    };
    await Promise.all([one(), one()]);
    return done;
  }

  importAll(w, emit, { only = null, frame = null }) {
    const id = `import-${Date.now().toString(36)}`;
    emit({ type: 'tool.call', id, name: 'import', args: JSON.stringify({ only: only || 'all', frame: frame || undefined }) });
    const r = importCharacter({ dir: w.dir, outDir: w.outDir, id: w.id, only, frame });
    const pics = [path.join(w.dir, 'preview.png')].filter((f) => fs.existsSync(f));
    emit({ type: 'tool.result', id, ok: true, summary: `${r.report.length} asset(s)`, output: r.report.join('\n'), images: pics });
    return r;
  }
}

const cleanAssets = (list) => (Array.isArray(list) ? list.filter((a) => ASSETS.includes(a)) : []).slice(0, ASSETS.length);

function cleanList(v, max, len) {
  return (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, max).map((x) => x.slice(0, len));
}

function cleanCompare(v, refs) {
  return (Array.isArray(v) ? v : [])
    .filter((c) => c && typeof c.label === 'string' && refs.includes(c.ref) && Array.isArray(c.box) && c.box.length === 4 && c.box.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0))
    .slice(0, 8)
    .map((c) => ({ label: c.label.trim().slice(0, 40), ref: c.ref, box: c.box.map((n) => Math.round(Number(n))) }));
}

function applyFields(sheet, body) {
  for (const [k, max] of Object.entries(TEXT_FIELDS)) if (typeof body[k] === 'string') sheet[k] = body[k].slice(0, max);
  for (const k of ['ticket', 'report']) {
    if (typeof body.hostProps?.[k] === 'boolean') sheet.hostProps = { ...sheet.hostProps, [k]: body.hostProps[k] };
  }
  if (body.details !== undefined) sheet.details = cleanList(body.details, 20, 400);
  if (body.doubts !== undefined) sheet.doubts = cleanList(body.doubts, 5, 300);
  if (body.compare !== undefined) sheet.compare = cleanCompare(body.compare, sheet.refs || []);
  if (typeof body.backend === 'string' && backendOf(body.backend)) sheet.backend = body.backend;
  if (sheet.name && !String(sheet.name).trim()) throw httpError(400, 'err.character.name');
  return sheet;
}

// the settings draft: the backend reads the reference images and the owner's own words
function draftPrompt(sheet, dir, uiLang = 'ja') {
  const sizes = (sheet.refs || []).map((r, i) => {
    try {
      const img = decodePNG(fs.readFileSync(path.join(dir, r)));
      return `${i + 1}. ${r} (${img.width} x ${img.height} pixels)`;
    } catch {
      return `${i + 1}. ${r}`;
    }
  });
  return [
    `You are helping to set up a game character for Crunch Code's pixel-art pipeline. The character is "${sheet.name}"${sheet.romaji ? ` (${sheet.romaji})` : ''}.`,
    'The attached images are its reference images, in this order:',
    ...sizes,
    `The owner describes the character (in their own words): ${sheet.description || '(nothing)'}`,
    '',
    'Look at the references closely and reply with ONLY one JSON object, no other text, with these fields (in English unless a field says otherwise):',
    'Count repeating patterns group by group: for stripes, rings, buttons and toggles, zoom in and count the lines in EACH group on the worn garment, in every view where it shows. Trust the full-body views of the character wearing it over a small detail swatch, and put any disagreement in "doubts".',
    '- "look": one paragraph with the key visual features: build, face, hair (colour, length, style), eyes, skin, every piece of clothing and accessory with its colours.',
    '- "details": 6 to 12 strings, each one detail that must match the references exactly and can be checked on a picture: counts (stripes, buttons, rings), colours of each part, directions of patterns, where accessories sit, hair length, gender impression of the face. Example: "Scarf stripes: groups of exactly three thin cyan lines; vertical where it wraps the neck, horizontal on the hanging end."',
    '- "personality": one or two sentences that drive expressions and poses.',
    '- "attack": one sentence: how the character attacks, as a visible effect.',
    '- "skill": four frames of a skill, as "1 …, 2 …, 3 …, 4 …".',
    '- "notes": special care points (e.g. a hidden mouth → emotions with the eyes), plus a starting palette of 6 to 10 hex colours taken from the references and the outline colour (a very dark colour from the palette, never pure black).',
    '- "doubts": 0 to 5 short questions for the owner, one per detail you could not settle: the reference images disagree (one view shows two stripes, another three), or a part is too small or hidden to read. Say what you wrote and what the alternative is. Write them in ' + (uiLang === 'en' ? 'English' : 'Japanese') + '. An empty list when everything was clear.',
    '- "compare": 3 to 6 parts worth comparing side by side later, each {"label": "short name", "ref": "<one of the reference files above>", "box": [x, y, width, height]} with the pixel box of that part in that reference image (top-left origin). Measure the boxes on the images (you may run a short read-only script). Good parts: face and hair, a patterned accessory, an emblem, a distinctive button.',
  ].join('\n');
}

function parseDraft(text, sheet, dir) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj;
  try {
    obj = JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const k of ['look', 'personality', 'attack', 'skill', 'notes']) if (typeof obj[k] === 'string') out[k] = obj[k];
  if (Array.isArray(obj.details)) out.details = obj.details;
  out.doubts = Array.isArray(obj.doubts) ? obj.doubts : []; // a new draft replaces the old questions
  if (Array.isArray(obj.compare)) {
    // boxes inside their reference image
    out.compare = obj.compare.filter((c) => {
      try {
        const img = decodePNG(fs.readFileSync(path.join(dir, c.ref)));
        const [x, y, w, h] = c.box.map(Number);
        return x >= 0 && y >= 0 && w > 4 && h > 4 && x + w <= img.width + 2 && y + h <= img.height + 2;
      } catch {
        return false;
      }
    });
  }
  return out.look || out.details ? out : null;
}
