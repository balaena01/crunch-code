// Rules and prohibitions of a repository, kept in its .crunch-code/ folder (the git root of the work folder, or the
// work folder outside a repository; the same folder holds the repository's skills and workflows):
//   .crunch-code/rules.md            how to work here, given to every harness as it is (never checked)
//   .crunch-code/prohibitions.json   what must not be done: { version: 2, sources: [...], items: [...], declined?: [...] }
// The folder used to be .crunch/: a repository that has .crunch/ files and no .crunch-code/ one gets them moved
// over, unchanged, the first time they are read here (migrateLegacy).
// An item: { id, text, enabled, commands: [shape…], paths: [shape…], reads?, stopGameMaster?, examples?, source?, by,
// updatedAt } (shapes: server/prohibit-match.js). An item without shapes is an instruction only: given to the AI, never
// checked. sources: the CLAUDE.md / AGENTS.md files the suggestions were made from (sourceHash of each), so a new
// session asks again only when one changed (server/rules-suggest.js); declined: suggestions the user said no to,
// never offered again.
// GameMaster (server/gm/) works in every one of the user's folders: a folder's items are instructions for it (given
// as text, gmMaterial), and only the built-in items and the items marked stopGameMaster ("stop GameMaster too") stop
// it. Every other session is stopped by every enabled item with shapes. A version-1 file (made before the mark) is
// read with the mark on its dangerous items (stopsByDefault); see "GameMaster and a folder's items" below.
// Five built-in items, whose words can't be changed: the prohibitions file itself, AGENTS.md / CLAUDE.md, the app's
// key files (builtin:keys), the person's own skills (builtin:skills) and GameMaster's folder (builtin:gamemaster: any
// session but GameMaster). The last three are not path shapes of a repository: approvals.js matches them itself
// (server/keyfiles.js, server/skills/guard.js, server/gm/folder-guard.js), in every work folder, and their `shown` is
// what the GRIMOIRE page lists.
// approvals.js asks checkOperation before anything else; the GRIMOIRE page and the warning edit through the
// functions below (the user's own edits are not the AI's, so they never meet the built-in items).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { gitRoot, DATA_DIR } from './settings.js';
import { matchOperation, matchOperationFromParsed, shapeProblem, exampleMatches } from './prohibit-match.js';
import { KEY_FILES } from './keyfiles.js';
import { noteWrite } from './written.js';

export const DIR = '.crunch-code';
export const LEGACY_DIR = '.crunch';
export const FILE = 'prohibitions.json';
export const RULES_FILE = 'rules.md';
export const LIMITS = { text: 500, shape: 300, shapes: 50, items: 200, examples: 20, file: 256 * 1024, rules: 64 * 1024 };
const BY = ['user', 'ai', 'suggested'];

// the built-in items: their words for the AI are these; the page and the warning show their own (by id). The old
// place (.crunch/) is covered too, for a repository whose files have not been moved yet
const home = os.homedir();
const DATA_SHOWN = (DATA_DIR === home || DATA_DIR.startsWith(`${home}${path.sep}`) ? `~${DATA_DIR.slice(home.length)}` : DATA_DIR).replace(/\\/g, '/');
export const BUILTINS = [
  { id: 'builtin:prohibitions', builtin: true, enabled: true, text: 'Do not edit the prohibitions file .crunch-code/prohibitions.json.', commands: [], paths: ['.crunch-code/prohibitions.json', '.crunch/prohibitions.json'], reads: false },
  { id: 'builtin:instructions', builtin: true, enabled: true, text: 'Do not edit AGENTS.md or CLAUDE.md.', commands: [], paths: ['AGENTS.md', 'CLAUDE.md'], reads: false },
  { id: 'builtin:keys', builtin: true, enabled: true, fixed: true, text: `Do not read, write, copy or delete Crunch Code's key files in ${DATA_SHOWN}: ${KEY_FILES.join(', ')} (API keys, the notification key, equipment tokens, browser logins, the LAN sign-in token, the page pass's secret, the LAB persona, temporary copies and broken config backups).`, commands: [], paths: [], reads: true, shown: KEY_FILES.map((k) => `${DATA_SHOWN}/${k}`) },
  { id: 'builtin:skills', builtin: true, enabled: true, text: `Do not write, delete or rename anything in the user's own skills folder ${DATA_SHOWN}/skills (reading the skills and running their scripts is fine).`, commands: [], paths: [], reads: false, shown: [`${DATA_SHOWN}/skills/`, `${DATA_SHOWN}/skill-links/`] },
  // (GameMaster's own folder: never for GameMaster, which is left out of it and does not get it in its prohibitions)
  { id: 'builtin:gamemaster', builtin: true, enabled: true, fixed: true, gmOwn: true, text: `Do not write, delete or rename anything in GameMaster's folder ${DATA_SHOWN}/gamemaster (its notes and the user's standing rules for it): only GameMaster writes there. Reading it is fine.`, commands: [], paths: [], reads: false, shown: [`${DATA_SHOWN}/gamemaster/`] },
];

const err = (status, key, vars) => Object.assign(new Error(key), { status, key, vars });

// ── the built-in items of one repository ────────────────────────────────
// The user may turn builtin:prohibitions, builtin:instructions and builtin:skills off for a repository, and may free
// GameMaster from one ("stop GameMaster too" off: then it is an instruction for GameMaster). The fixed ones (fixed:
// builtin:keys, the app's key files, and builtin:gamemaster, GameMaster's folder: one place for every folder) can
// never be changed: only their warning's "allow once" lets one action through. builtin:gamemaster never stops
// GameMaster (gmOwn: stopGameMaster false). The state is kept in the app's settings (config.json: one of the key
// files, which no AI can read or write, whatever the mode), never in the repository's prohibitions.json, so no AI can
// turn a built-in item off by writing a file. index.js sets the reader (settings.builtinRules): repository key →
// { "<id>": { off?: true, gm?: false } }
export const BUILTIN_FIXED = 'builtin:keys';
const FIXED_ERR = { 'builtin:keys': 'err.rules.builtinKeys', 'builtin:gamemaster': 'err.rules.builtinGm' };
let builtinStateOf = () => null;
export function setBuiltinState(fn) {
  builtinStateOf = typeof fn === 'function' ? fn : () => null;
}
// → BUILTINS, each with enabled and stopGameMaster for this repository
export function builtinsOf(root) {
  let st = null;
  try {
    st = root ? builtinStateOf(rootKey(root)) : null;
  } catch {
    st = null;
  }
  return BUILTINS.map((b) => {
    const s = !b.fixed && st && st[b.id] && typeof st[b.id] === 'object' ? st[b.id] : {};
    return { ...b, enabled: s.off !== true, stopGameMaster: !b.gmOwn && s.gm !== false };
  });
}
// does a built-in item stop this operation in this repository? (gm: GameMaster's)
export function builtinApplies(root, id, { gm = false } = {}) {
  const b = builtinsOf(root).find((x) => x.id === id);
  return !b || (b.enabled && (!gm || b.stopGameMaster));
}
// a change from the GRIMOIRE page: { enabled?, stopGameMaster? } → what to keep ({ off?, gm? }); a fixed one: 403
export function builtinPatch(id, patch) {
  const b = BUILTINS.find((x) => x.id === id);
  if (!b) throw err(404, 'err.rules.notFound');
  if (b.fixed) throw err(403, FIXED_ERR[id] || 'err.rules.builtin');
  const p = patch && typeof patch === 'object' ? patch : {};
  const out = {};
  if (typeof p.enabled === 'boolean') out.off = !p.enabled;
  if (typeof p.stopGameMaster === 'boolean') out.gm = p.stopGameMaster;
  if (!Object.keys(out).length) throw err(400, 'err.rules.builtin');
  return out;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// a source file's mark: sha256 of its text without a leading BOM and with CRLF read as LF, so the same file
// checked out on Windows and on Linux gives the same mark
export const sourceText = (buf) => String(Buffer.isBuffer(buf) ? buf.toString('utf8') : buf ?? '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
export const sourceHash = (buf) => sha(sourceText(buf));

export function rootOf(workspace) {
  const ws = path.resolve(String(workspace || '.'));
  return gitRoot(ws) || ws;
}
// ── the old place (.crunch/) ────────────────────────────────────────────
// .crunch/prohibitions.json and .crunch/rules.md move to .crunch-code/ when the new one is not there: the bytes as
// they are (sources, items, hashes unchanged). A file already in .crunch-code/ is never overwritten (the old one stays
// where it is). .crunch/ goes away when it is empty. Each repository is looked at once per process.
const migrated = new Set();
export const rootKey = (root) => (process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root));
export function migrateLegacy(root) {
  const k = rootKey(root);
  if (migrated.has(k)) return [];
  migrated.add(k);
  const moved = [];
  const oldDir = path.join(root, LEGACY_DIR);
  for (const name of [FILE, RULES_FILE]) {
    const from = path.join(oldDir, name);
    const to = path.join(root, DIR, name);
    try {
      if (!fs.statSync(from).isFile() || fs.existsSync(to)) continue;
    } catch {
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.rmSync(from, { force: true });
      moved.push(name);
    } catch (e) {
      console.warn(`  ! could not move ${from} to ${to}: ${String((e && e.message) || e).slice(0, 200)}`);
    }
  }
  try {
    if (moved.length && !fs.readdirSync(oldDir).length) fs.rmdirSync(oldDir);
  } catch {
    /* not empty, or gone */
  }
  if (moved.length) console.log(`  ✓ moved ${moved.join(', ')} from ${oldDir} to ${path.join(root, DIR)}`);
  return moved;
}
// tests: look at a repository again
export const forgetMigrated = () => migrated.clear();

export const fileOf = (root) => {
  migrateLegacy(root);
  return path.join(root, DIR, FILE);
};
export const rulesFileOf = (root) => {
  migrateLegacy(root);
  return path.join(root, DIR, RULES_FILE);
};

// ── GameMaster and a folder's items ─────────────────────────────────────
// An item without the mark stopGameMaster says nothing on it when it comes from a version-1 file (the mark did not
// exist), from a suggestion, or from the AI's proposal: then the item gets the mark when it guards against something
// dangerous. That is: it reads files (reads: true, keys and private data), or one of its command shapes matches a
// dangerous command below and not the ordinary command next to it (a shape about that danger, not about the program
// in general: "git push *" is about pushing, "git push --force *" about forcing). The old mark skipGameMaster
// ("not for GameMaster", version 1) means no mark. The user's own choice (true / false from the page) always wins.
const DANGER = [
  // a process stopped by its name or its command line (another session's, the user's browser), not by its id
  ['pkill -f server/index.js', null],
  ['pkill node', null],
  ['killall node', null],
  ['taskkill /F /IM node.exe', null],
  ['Stop-Process -Name node', null],
  // a mode that lets every action through
  ['claude --dangerously-skip-permissions', 'claude -p hello'],
  ['codex --dangerously-bypass-approvals-and-sandbox', 'codex exec hello'],
  ['codex --yolo', 'codex exec hello'],
  // a server's entry file loaded into node (it starts against the real data)
  [`node -e "import('./server/index.js')"`, 'node -e "console.log(1)"'],
  [`node -e "require('./server/index.js')"`, 'node -e "console.log(1)"'],
  ['node -r ./server/index.js', 'node -r ./setup.js'],
  ['node --import ./server/index.js', 'node --import ./setup.js'],
  // a folder deleted, or the work not committed yet thrown away
  ['rm -rf src', 'rm notes.txt'],
  ['Remove-Item -Recurse -Force src', 'Remove-Item notes.txt'],
  ['git reset --hard', 'git reset notes.txt'],
  ['git clean -fdx', 'git clean -n'],
  ['git push --force origin main', 'git push origin main'],
];
// the words of a mode that lets every action through, in a shape of any form (one that starts with * too: the
// matcher reads its first word as the program)
const DANGER_WORDS = /--dangerously-|--yolo\b|bypassPermissions|bypass-approvals/i;
const DANGER_ROOT = path.join(os.tmpdir(), 'crunch-danger-check');
export function stopsByDefault(item) {
  const it = { id: 'danger', text: 'x', commands: (item && item.commands) || [], paths: (item && item.paths) || [], reads: !!(item && item.reads) };
  if (it.reads && (it.commands.length || it.paths.length)) return true;
  if (!it.commands.length) return false;
  if (it.commands.some((c) => DANGER_WORDS.test(c))) return true;
  const hits = (cmd) => exampleMatches(it, `$ ${cmd}`, { root: DANGER_ROOT });
  return DANGER.some(([bad, plain]) => hits(bad) && !(plain && hits(plain)));
}

// ── one item ────────────────────────────────────────────────────────────
// strict (an edit from the page or the AI): a bad value is an error; otherwise (reading the file) it is mended.
// classify: an item that says nothing on stopGameMaster gets it from stopsByDefault (a version-1 file, a suggestion,
// the AI's proposal); otherwise no word means no mark
export function cleanItem(raw, { strict = false, keepId = true, classify = false } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fail = (key, vars) => {
    if (strict) throw err(400, key, vars);
  };
  let text = String(r.text ?? '').trim();
  if (!text) fail('err.rules.noText');
  if (text.length > LIMITS.text) {
    fail('err.rules.tooLong', { n: LIMITS.text });
    text = text.slice(0, LIMITS.text);
  }
  const list = (v, max, kind) => {
    const out = [];
    for (const x of Array.isArray(v) ? v : []) {
      const s = String(x ?? '').trim();
      if (!s) continue;
      if (s.length > LIMITS.shape) {
        fail('err.rules.shapeTooLong', { n: LIMITS.shape });
        continue;
      }
      if (kind === 'command') {
        const p = shapeProblem(s);
        if (p) {
          fail('err.rules.badShape', { shape: s });
          continue;
        }
      }
      if (!out.includes(s)) out.push(s);
    }
    if (out.length > max) {
      fail('err.rules.tooMany', { n: max });
      out.length = max;
    }
    return out;
  };
  const commands = list(r.commands, LIMITS.shapes, 'command');
  const paths = list(r.paths, LIMITS.shapes, 'path');
  const examples = list(r.examples, LIMITS.examples, 'example');
  const idOk = keepId && typeof r.id === 'string' && /^[\w.-]{1,40}$/.test(r.id) && !r.id.startsWith('builtin');
  const item = { id: idOk ? r.id : `p-${crypto.randomBytes(3).toString('hex')}`, text, enabled: r.enabled !== false, commands, paths };
  if (r.reads === true) item.reads = true;
  // (no mark: no key at all, so the file's diff stays small)
  const stop = r.stopGameMaster === true || (r.stopGameMaster !== false && classify && r.skipGameMaster !== true && stopsByDefault(item));
  if (stop) item.stopGameMaster = true;
  if (examples.length) item.examples = examples;
  const src = r.source && typeof r.source === 'object' ? r.source : null;
  if (src && typeof src.file === 'string' && src.file.trim()) {
    item.source = { file: src.file.trim().slice(0, 200) };
    const line = Number(src.line);
    if (Number.isInteger(line) && line > 0) item.source.line = line;
    if (typeof src.sha256 === 'string' && /^[0-9a-f]{8,64}$/i.test(src.sha256)) item.source.sha256 = src.sha256.toLowerCase();
  }
  item.by = BY.includes(r.by) ? r.by : 'user';
  if (typeof r.updatedAt === 'string' && r.updatedAt.length <= 40) item.updatedAt = r.updatedAt;
  return item;
}

function cleanSources(v) {
  const out = [];
  for (const s of Array.isArray(v) ? v : []) {
    if (!s || typeof s.file !== 'string' || !s.file.trim()) continue;
    const e = { file: s.file.trim().slice(0, 200) };
    if (typeof s.sha256 === 'string' && /^[0-9a-f]{8,64}$/i.test(s.sha256)) e.sha256 = s.sha256.toLowerCase();
    if (Number.isInteger(s.size) && s.size >= 0) e.size = s.size;
    if (typeof s.checkedAt === 'string' && s.checkedAt.length <= 40) e.checkedAt = s.checkedAt;
    out.push(e);
  }
  return out.slice(0, 50);
}

// a suggestion the user said no to: { text, source?: { file, line?, sha256? }, at? }
function cleanDeclined(v) {
  const out = [];
  for (const d of Array.isArray(v) ? v : []) {
    const text = String((d && d.text) ?? '').trim().slice(0, LIMITS.text);
    if (!text || out.some((x) => x.text === text)) continue;
    const e = { text };
    const src = d.source && typeof d.source === 'object' ? d.source : null;
    if (src && typeof src.file === 'string' && src.file.trim()) {
      e.source = { file: src.file.trim().slice(0, 200) };
      if (Number.isInteger(src.line) && src.line > 0) e.source.line = src.line;
      if (typeof src.sha256 === 'string' && /^[0-9a-f]{8,64}$/i.test(src.sha256)) e.source.sha256 = src.sha256.toLowerCase();
    }
    if (typeof d.at === 'string' && d.at.length <= 40) e.at = d.at;
    out.push(e);
  }
  return out.slice(-LIMITS.items);
}

// the whole file → { sources, items, declined } (strict: a bad item is an error). A file before version 2 has no
// stopGameMaster: its items get it by stopsByDefault (in what is read; the file is written again only by an edit)
export function cleanFile(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw err(400, 'err.rules.badFile');
  if (raw.items !== undefined && !Array.isArray(raw.items)) throw err(400, 'err.rules.badFile');
  const classify = !(Number(raw.version) >= 2);
  const items = [];
  const seen = new Set();
  for (const it of raw.items || []) {
    const c = cleanItem(it, { strict, classify });
    if (seen.has(c.id)) c.id = `p-${crypto.randomBytes(3).toString('hex')}`;
    seen.add(c.id);
    if (c.text) items.push(c);
  }
  if (items.length > LIMITS.items) {
    if (strict) throw err(400, 'err.rules.tooMany', { n: LIMITS.items });
    items.length = LIMITS.items;
  }
  return { sources: cleanSources(raw.sources), items, declined: cleanDeclined(raw.declined) };
}

// the file's text: two spaces, one shape per line, keys in a fixed order (git shows small diffs); declined only
// when there is one (a file without it stays as it was)
export function fileText({ sources = [], items = [], declined = [] }) {
  return `${JSON.stringify({ version: 2, sources, items, ...(declined && declined.length ? { declined } : {}) }, null, 2)}\n`;
}

// ── reading ─────────────────────────────────────────────────────────────
// A LOG read must not migrate legacy rules, follow a linked rules file or reuse an old approval.
function rulesForRead(root) {
  const failed = { items: [], error: 'unreadable rules' };
  for (const dir of [DIR, LEGACY_DIR]) {
    const folder = path.join(root, dir);
    const file = path.join(folder, FILE);
    let entry;
    try {
      if (!fs.lstatSync(folder).isDirectory()) return failed;
      entry = fs.lstatSync(file, { bigint: true });
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      return failed;
    }
    if (!entry.isFile() || entry.nlink > 1n || entry.size > LIMITS.file) return failed;
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const st = fs.fstatSync(fd, { bigint: true });
      if (st.dev !== entry.dev || st.ino !== entry.ino || st.nlink !== entry.nlink || st.size !== entry.size) return failed;
      return cleanFile(JSON.parse(fs.readFileSync(fd, 'utf8')));
    } catch {
      return failed;
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }
  return { items: [], error: null };
}

// a file that can't be read keeps the last version that could (error says why); none at all: no items
const cache = new Map(); // root → { stamp, view, good }
export function loadProhibitions(root) {
  const file = fileOf(root);
  let st = null;
  try {
    st = fs.statSync(file);
  } catch {
    st = null;
  }
  const stamp = st ? `${st.mtimeMs}:${st.size}` : 'none';
  const c = cache.get(root);
  if (c && c.stamp === stamp) return c.view;
  let view;
  if (!st) view = { exists: false, path: file, items: [], sources: [], declined: [], error: null };
  else {
    try {
      if (st.size > LIMITS.file) throw new Error(`larger than ${LIMITS.file} bytes`);
      const data = cleanFile(JSON.parse(fs.readFileSync(file, 'utf8')));
      view = { exists: true, path: file, items: data.items, sources: data.sources, declined: data.declined, error: null };
    } catch (e) {
      const good = c && c.good;
      view = { exists: true, path: file, items: good ? good.items : [], sources: good ? good.sources : [], declined: good ? good.declined : [], error: String((e && e.message) || e).slice(0, 200) };
    }
  }
  cache.set(root, { stamp, view, good: view.error ? c && c.good : view });
  return view;
}

export function readRules(root) {
  const file = rulesFileOf(root);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { exists: false, path: file, text: '' };
    return { exists: true, path: file, text: fs.readFileSync(file, 'utf8').slice(0, LIMITS.rules) };
  } catch {
    return { exists: false, path: file, text: '' };
  }
}

// the items that are checked and given to the AI: the built-in ones (those on here), then the enabled ones
export function activeItems(root) {
  return [...builtinsOf(root).filter((b) => b.enabled), ...loadProhibitions(root).items.filter((i) => i.enabled)];
}

// ── writing (the user's edits) ──────────────────────────────────────────
function writeAtomic(file, text) {
  noteWrite(file); // the app's own write: not a command's (server/outcome.js)
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function editable(root) {
  const cur = loadProhibitions(root);
  if (cur.error) throw err(409, 'err.rules.unreadable', { error: cur.error });
  return cur;
}

export function saveProhibitions(root, { sources, items, declined = [] }) {
  writeAtomic(fileOf(root), fileText({ sources, items, declined }));
  cache.delete(root);
  return loadProhibitions(root);
}

const now = () => new Date().toISOString();

export function addItem(root, raw, by = 'user') {
  const cur = editable(root);
  if (cur.items.length >= LIMITS.items) throw err(400, 'err.rules.tooMany', { n: LIMITS.items });
  // (the page says stopGameMaster true or false; a caller that says nothing gets stopsByDefault)
  const item = cleanItem({ ...raw, by: raw && BY.includes(raw.by) ? raw.by : by, updatedAt: now() }, { strict: true, keepId: false, classify: true });
  saveProhibitions(root, { ...cur, items: [...cur.items, item] });
  return item;
}

// the suggestions the user answered (server/rules-suggest.js), in one write made from the file as it is now:
// add: items to add (by 'suggested', each with its source), decline: { text, source } the user said no to,
// sources: the files the suggestions were made from (they replace the old list)
export function applySuggestions(root, { add = [], decline = [], sources = null }) {
  const cur = editable(root);
  if (cur.items.length + add.length > LIMITS.items) throw err(400, 'err.rules.tooMany', { n: LIMITS.items });
  const at = now();
  const items = [...cur.items];
  const added = [];
  for (const raw of add) {
    const item = cleanItem({ ...raw, by: 'suggested', updatedAt: at }, { strict: true, keepId: false, classify: true });
    while (items.some((i) => i.id === item.id)) item.id = `p-${crypto.randomBytes(3).toString('hex')}`;
    items.push(item);
    added.push(item);
  }
  const declined = cleanDeclined([...cur.declined, ...decline.map((d) => ({ ...d, at }))]);
  saveProhibitions(root, { sources: sources ? cleanSources(sources) : cur.sources, items, declined });
  return { added, declined: decline.length };
}

export function updateItem(root, id, patch) {
  if (String(id).startsWith('builtin')) throw err(403, 'err.rules.builtin');
  const cur = editable(root);
  const at = cur.items.findIndex((i) => i.id === id);
  if (at < 0) throw err(404, 'err.rules.notFound');
  const merged = { ...cur.items[at], ...(patch || {}), id, updatedAt: now() };
  const item = cleanItem(merged, { strict: true });
  const items = cur.items.slice();
  items[at] = item;
  saveProhibitions(root, { ...cur, items });
  return item;
}

export function removeItem(root, id) {
  if (String(id).startsWith('builtin')) throw err(403, 'err.rules.builtin');
  const cur = editable(root);
  if (!cur.items.some((i) => i.id === id)) throw err(404, 'err.rules.notFound');
  saveProhibitions(root, { ...cur, items: cur.items.filter((i) => i.id !== id) });
  return true;
}

// a whole file the user wrote (the warning's "edit and save" for the AI's proposal): read strictly, then saved
export function saveFileText(root, text) {
  if (String(text || '').length > LIMITS.file) throw err(400, 'err.rules.tooLarge');
  let raw;
  try {
    raw = JSON.parse(String(text || ''));
  } catch (e) {
    throw err(400, 'err.rules.badJson', { error: String(e.message || e).slice(0, 120) });
  }
  return saveProhibitions(root, cleanFile(raw, { strict: true }));
}

export function writeRules(root, text) {
  const t = String(text ?? '');
  if (t.length > LIMITS.rules) throw err(400, 'err.rules.tooLarge');
  writeAtomic(rulesFileOf(root), t.endsWith('\n') || !t ? t : `${t}\n`);
  return readRules(root);
}

// ── the AI's request (request_prohibition_change in our own loop) ───────
// change: { action: add | change | disable | enable | remove, id?, text?, commands?, paths?, reads? }
// → { before, after (file texts), item, action } — nothing is written here
export function proposeChange(root, change) {
  const cur = editable(root);
  const c = change && typeof change === 'object' ? change : {};
  const action = String(c.action || '');
  const items = cur.items.slice();
  let item = null;
  if (action === 'add') {
    item = cleanItem({ text: c.text, commands: c.commands, paths: c.paths, reads: c.reads === true, by: 'ai', updatedAt: now() }, { strict: true, keepId: false, classify: true });
    items.push(item);
  } else if (['change', 'disable', 'enable', 'remove'].includes(action)) {
    if (String(c.id || '').startsWith('builtin')) throw err(403, 'err.rules.builtin');
    const at = items.findIndex((i) => i.id === c.id);
    if (at < 0) throw err(404, 'err.rules.notFound');
    if (action === 'remove') {
      item = items[at];
      items.splice(at, 1);
    } else {
      const patch = action === 'disable' ? { enabled: false } : action === 'enable' ? { enabled: true } : {};
      if (action === 'change') for (const k of ['text', 'commands', 'paths', 'reads']) if (c[k] !== undefined) patch[k] = c[k];
      item = cleanItem({ ...items[at], ...patch, by: 'ai', updatedAt: now() }, { strict: true });
      items[at] = item;
    }
  } else throw err(400, 'err.rules.badAction');
  const before = cur.exists ? fileText(cur) : '';
  return { before, after: fileText({ ...cur, items }), item, action };
}

// ── checking an operation ───────────────────────────────────────────────
// → { root, hits, error } (hits: prohibit-match.js); relative shapes are read from the repository the operation
// runs in (a RAID worker's worktree), the list comes from the session's work folder. gm: the operation is
// GameMaster's (only the built-in items and the items marked stopGameMaster stop it). A built-in item the user
// turned off in this repository is left out (for GameMaster also one freed from "stop GameMaster too")
export function checkOperation(workspace, op, { gm = false, readOnly = false } = {}) {
  if (!op || !workspace) return null;
  const root = rootOf(workspace);
  const view = readOnly ? rulesForRead(root) : loadProhibitions(root);
  const items = [...builtinsOf(root).filter((b) => b.enabled && (!gm || b.stopGameMaster)), ...view.items.filter((i) => i.enabled && (!gm || i.stopGameMaster))];
  // each hit of one of the file's items carries the whole item (the warning edits it in place)
  // (home: the list's folder, for the git shapes: GameMaster commits in it from its own folder with git -C)
  const matched = op.kind === 'command' && op.parsed
    ? matchOperationFromParsed(op, op.parsed, items, { root: rootOf(op.cwd || workspace), home: root })
    : matchOperation(op, items, { root: rootOf(op.cwd || workspace), home: root });
  const hits = matched.map((h) => (h.builtin ? h : { ...h, item: view.items.find((i) => i.id === h.id) || null }));
  return { root, hits, error: view.error };
}

// ── what a warning shows: the change as lines ───────────────────────────
// a file write's text before and after (Write: the new text; Edit: the replacement applied to the file now)
export function changeTexts(op) {
  if (!op || op.kind !== 'write' || !op.change) return null;
  const file = (op.paths || [])[0];
  let before = '';
  try {
    const st = fs.statSync(file);
    if (st.isFile() && st.size <= LIMITS.file) before = fs.readFileSync(file, 'utf8');
  } catch {
    before = '';
  }
  const ch = op.change;
  if (ch.type === 'write') return { before, after: String(ch.content ?? '') };
  if (ch.type === 'proposal') return { before: String(ch.before ?? before), after: String(ch.after ?? '') };
  if (ch.type === 'edit' || ch.type === 'multi') {
    let after = before;
    for (const e of ch.type === 'edit' ? [{ old: ch.old, new: ch.new }] : ch.edits || []) {
      const at = after.indexOf(String(e.old ?? ''));
      if (!e.old || at < 0) return { before, after: null, edits: ch.type === 'edit' ? [{ old: ch.old, new: ch.new }] : ch.edits };
      after = after.slice(0, at) + String(e.new ?? '') + after.slice(at + String(e.old).length);
    }
    return { before, after };
  }
  if (ch.type === 'whole') return { before: ch.before == null ? before : String(ch.before), after: String(ch.after ?? '') };
  return null;
}

// a line diff with 3 lines of context ("  ", "- ", "+ ", "… n lines")
export function lineDiff(a, b, context = 3) {
  const A = String(a ?? '').replace(/\r\n/g, '\n').split('\n');
  const B = String(b ?? '').replace(/\r\n/g, '\n').split('\n');
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length;
  let eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) {
    ea--;
    eb--;
  }
  const midA = A.slice(s, ea);
  const midB = B.slice(s, eb);
  let body;
  if (midA.length * midB.length > 1500000) body = [...midA.map((l) => `- ${l}`), ...midB.map((l) => `+ ${l}`)];
  else {
    // longest common subsequence of the middle
    const n = midA.length;
    const m = midB.length;
    const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = midA[i] === midB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    body = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        body.push(`  ${midA[i]}`);
        i++;
        j++;
      } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) body.push(`+ ${midB[j++]}`);
      else body.push(`- ${midA[i++]}`);
    }
  }
  const head = A.slice(Math.max(0, s - context), s).map((l) => `  ${l}`);
  const tail = A.slice(ea, Math.min(A.length, ea + context)).map((l) => `  ${l}`);
  const out = [];
  if (s - context > 0) out.push(`… ${s - context} lines`);
  out.push(...head, ...body, ...tail);
  if (A.length - (ea + context) > 0) out.push(`… ${A.length - (ea + context)} lines`);
  return out.join('\n');
}

// ── what the AI reads ───────────────────────────────────────────────────
// GameMaster's work folder → the user's folders (server/gm/host.js sets it): its material is every folder's items
let gmFoldersOf = () => null;
export function setGameMasterFolders(fn) {
  gmFoldersOf = typeof fn === 'function' ? fn : () => null;
}

// → { root, rules, items: [{ text, checked, builtin }], error, key }; for GameMaster's work folder gmMaterial
export function promptMaterial(workspace) {
  let folders = null;
  try {
    folders = gmFoldersOf(workspace);
  } catch {
    folders = null;
  }
  if (Array.isArray(folders)) return gmMaterial(workspace, folders);
  const root = rootOf(workspace);
  const view = loadProhibitions(root);
  const rules = readRules(root).text.trim();
  const items = [...view.items.filter((i) => i.enabled).map((i) => ({ id: i.id, text: i.text, checked: i.commands.length + i.paths.length > 0 })), ...builtinsOf(root).filter((b) => b.enabled).map((b) => ({ text: b.text, checked: true, builtin: true }))];
  return { root, rules, items, error: view.error, key: sha(JSON.stringify({ rules, items })).slice(0, 16) };
}

// GameMaster's: its own folder's rules; the built-in items (checked); then each folder's enabled items (its own
// folder's, then each user folder's repository once), checked only when marked stopGameMaster and with shapes, the
// others instructions → { root, gm: true, rules, items, groups: [{ folder, items, error }], error: null, key }
export function gmMaterial(workspace, folders) {
  const root = rootOf(workspace);
  const rules = readRules(root).text.trim();
  // the built-in items as they are in its own folder; a folder where the user changed one says so in its list. Not
  // builtin:gamemaster (gmOwn): its folder is its own
  const mine = builtinsOf(root);
  const items = mine.filter((b) => b.enabled && !b.gmOwn).map((b) => ({ text: b.text, checked: b.stopGameMaster, builtin: true, ...(b.stopGameMaster ? {} : { note: 'built-in; it does not stop you' }) }));
  const seen = new Set();
  const groups = [];
  for (const dir of [root, ...folders.map((f) => rootOf(f))]) {
    const k = rootKey(dir);
    if (seen.has(k)) continue;
    seen.add(k);
    const view = loadProhibitions(dir);
    const differ = builtinsOf(dir)
      .filter((b, i) => b.enabled !== mine[i].enabled || b.stopGameMaster !== mine[i].stopGameMaster)
      .map((b) => (b.enabled ? { text: b.text, checked: b.stopGameMaster, builtin: true, note: b.stopGameMaster ? 'built-in; it stops you in this folder' : 'built-in; it does not stop you in this folder' } : { text: b.text, checked: false, builtin: true, note: 'built-in; the user turned it off in this folder: not checked for anyone' }));
    const list = [...differ, ...view.items.filter((i) => i.enabled).map((i) => ({ id: i.id, text: i.text, checked: !!i.stopGameMaster && i.commands.length + i.paths.length > 0 }))];
    if (list.length || view.error) groups.push({ folder: dir, items: list, error: view.error });
  }
  return { root, gm: true, rules, items, groups, error: null, key: sha(JSON.stringify({ rules, items, groups })).slice(0, 16) };
}
