// Read-only size breakdown of the biggest Crunch Code session files. Prints sizes and counts only, never the text.
//   node breakdown.mjs [--top N] [--last N] [--dir PATH] [--id ID]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// a session in either form as one object (the new form: its head, messages.json and turn files)
import { readSession } from '../../../../server/session-files.js';

const HELP = `Usage: node <skill>/scripts/breakdown.mjs [options]

Lists the biggest session files (<data dir>/sessions/*.json and v2 <id>/ folders) and, for each one:
  size, kind, turn count, event count, the keys outside "turns" over 20 KB,
  bytes per event type for the whole file, and for the newest --last turns
  as the page gets them when a session is opened (lean: tool outputs over 200
  characters emptied, decided approvals without preview/diff/change, and
  files.changed without diff).
Nothing is written. No session text is printed.

Options:
  --top N     how many files, biggest first (default 5)
  --last N    newest turns the page loads on open (default: HISTORY_PAGE in
              web/js/main.js when run from the repository, else 3)
  --dir PATH  sessions folder (default: $CRUNCH_DATA_DIR/sessions or ~/.crunch-code/sessions)
  --id ID     only this session id (the file name without .json)
  --help      this text`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const die = (msg) => {
  console.error(`breakdown: ${msg}`);
  process.exit(2);
};
const opts = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--top' || a === '--last' || a === '--dir' || a === '--id') {
    const v = argv[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    opts[a] = v;
  } else die(`unknown option or argument: ${a} (see --help)`);
}
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);

function historyPage() {
  try {
    const m = /const HISTORY_PAGE = (\d+)/.exec(fs.readFileSync(path.join(process.cwd(), 'web/js/main.js'), 'utf8'));
    if (m) return Number(m[1]);
  } catch {}
  return 3;
}

const DIR = path.resolve(opt('--dir', path.join(process.env.CRUNCH_DATA_DIR || path.join(os.homedir(), '.crunch-code'), 'sessions')));
const TOP = Number(opt('--top', 5));
const LAST = Number(opt('--last', historyPage()));
const ONLY = opt('--id', null);
if (!Number.isInteger(TOP) || TOP < 1) die('--top wants a positive integer');
if (!Number.isInteger(LAST) || LAST < 0) die('--last wants a non-negative integer');
const LEAN_OUTPUT = 200; // server/sessions.js LEAN_OUTPUT

if (!fs.existsSync(DIR)) {
  console.error(`no sessions folder: ${DIR}`);
  process.exit(1);
}

const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.round(n / 1024)}KB`);
const len = (v) => (v == null ? 0 : Buffer.byteLength(JSON.stringify(v)));

// a close copy of server/sessions.js leanEvents, without the argument cut (LEAN_ARG)
function lean(events) {
  const decided = new Set(events.filter((e) => e.type === 'approval.resolved').map((e) => e.id));
  return events.map((e) => {
    if (e.type === 'tool.result' && typeof e.output === 'string' && e.output.length > LEAN_OUTPUT) return { ...e, output: '', outputCut: e.output.length };
    if (e.type === 'files.changed' && Array.isArray(e.files)) {
      return { ...e, files: e.files.map((f) => { if (!f || typeof f !== 'object' || !('diff' in f)) return f; const { diff, ...rest } = f; return rest; }) };
    }
    if (/^approval\.(request|auto|resolved)$/.test(e.type) && (e.type !== 'approval.request' || decided.has(e.id))) {
      const { preview, diff, change, ...rest } = e; // eslint-disable-line no-unused-vars
      return rest;
    }
    return e;
  });
}

function byType(turns, useLean) {
  const by = {};
  let n = 0;
  for (const t of turns) {
    const evs = Array.isArray(t.events) ? t.events : [];
    for (const e of useLean ? lean(evs) : evs) {
      n++;
      const k = e.type || '?';
      by[k] = by[k] || { n: 0, bytes: 0 };
      by[k].n++;
      by[k].bytes += len(e);
    }
  }
  return { n, rows: Object.entries(by).sort((a, b) => b[1].bytes - a[1].bytes) };
}

const table = (rows, max = 8) =>
  rows
    .slice(0, max)
    .map(([k, v]) => `    ${k.padEnd(20)} ×${String(v.n).padStart(5)}  ${kb(v.bytes).padStart(7)}`)
    .join('\n');

// a session's bytes on disk: its file, and in the new form its folder (<id>/: index, messages, turn files) too
const bytesOf = (p) => {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? fs.readdirSync(p).reduce((a, n) => a + bytesOf(path.join(p, n)), 0) : st.size;
  } catch {
    return 0;
  }
};
const files = fs
  .readdirSync(DIR)
  .filter((f) => /^[a-z0-9_-]+\.json$/i.test(f) && (!ONLY || f === `${ONLY}.json`))
  .map((f) => ({ f, size: bytesOf(path.join(DIR, f)) + bytesOf(path.join(DIR, f.replace(/\.json$/, ''))) }))
  .sort((a, b) => b.size - a.size);
const total = files.reduce((a, b) => a + b.size, 0);
console.log(`${DIR}: ${files.length} session files, ${kb(total)} in all. Newest turns on open: ${LAST}`);

for (const { f, size } of files.slice(0, TOP)) {
  let s;
  try {
    s = readSession(DIR, f.replace(/\.json$/, ''));
    if (!s) throw Object.assign(new Error('not readable'), { code: 'EJSON' });
  } catch (err) {
    console.log(`\n${f}: ${kb(size)}, not readable as JSON (${err.code || err.name})`);
    continue;
  }
  const turns = Array.isArray(s.turns) ? s.turns : [];
  const all = byType(turns, false);
  const last = LAST > 0 ? turns.slice(-LAST) : [];
  const open = byType(last, true);
  const openBytes = len(last.map((t) => ({ ...t, events: lean(Array.isArray(t.events) ? t.events : []) })));
  const other = Object.keys(s)
    .filter((k) => k !== 'turns')
    .map((k) => [k, len(s[k])])
    .filter(([, b]) => b > 20000);
  console.log(`\n${f}: ${kb(size)}, kind ${s.kind || 'chat'}, ${turns.length} turns, ${all.n} events`);
  console.log(`  turns ${kb(len(turns))}${other.length ? `; other keys over 20KB: ${other.map(([k, b]) => `${k} ${kb(b)}`).join(', ')}` : ''}`);
  console.log(`  whole file, by event type:\n${table(all.rows)}`);
  console.log(`  newest ${last.length} turns on open (lean): ${kb(openBytes)}, ${open.n} events, per turn ${last.map((t) => (t.events || []).length).join('/') || '-'}`);
  console.log(table(open.rows));
}
