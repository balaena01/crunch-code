#!/usr/bin/env node
// Snapshot a data folder (size, mtime, sha256 per file) and compare two snapshots.
// Reads the data folder only; writes snapshots only into --store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const HELP = `snap.mjs - snapshot a data folder before/after a test and list what changed

  node snap.mjs <name> --store <dir> [--root <dir>] [--only a,b] [--exclude a,b]
      Save snap-<name>.json in --store. Each file: size, mtime, sha256 (first 16 hex).
  node snap.mjs --compare <before> <after> --store <dir>
      Compare two saved snapshots. Prints a table of CHANGED / ADDED / REMOVED
      entries grouped by top folder. Exit code 1 when something changed.
  node snap.mjs --list --store <dir>
      List the saved snapshots.

Options
  --root     data folder to read (default: CRUNCH_DATA_DIR, else ~/.crunch-code)
  --store    folder for the snapshot files (required; use your scratch folder)
  --only     comma list of sub paths to read (e.g. gamemaster,skills,sessions)
  --exclude  comma list of sub paths to skip (default: scratch)
  --json     with --compare: print the diff as JSON

Key files are never read: config.json, push.json, signin.json, page-pass.json,
crunch-server.json, equipments/*/env.json, run/, browser-profiles/. They are counted as "skipped".`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes(k);
const VALUED = new Set(['--root', '--store', '--only', '--exclude']);
const FLAGS = new Set(['--compare', '--list', '--json']);
for (const a of argv) {
  if (a.startsWith('--') && !VALUED.has(a) && !FLAGS.has(a)) { console.error(`error: unknown option ${a}`); process.exit(2); }
}
const pos = argv.filter((a, i) => !a.startsWith('--') && !VALUED.has(argv[i - 1]));

const store = opt('--store');
if (!store) { console.error('error: --store <dir> is required (use your scratch folder)'); process.exit(2); }
const snapFile = (n) => path.join(store, `snap-${n}.json`);
const norm = (p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

// Key files: never read, never hash (matches server/keyfiles.js, case-insensitive on Windows).
const isKey = (rel) => /^(config|push|signin|page-pass|crunch-server)\.json$/i.test(rel)
  || /^equipments\/[^/]+\/env\.json$/i.test(rel)
  || /^(run|browser-profiles)(\/|$)/i.test(rel);

if (flag('--list')) {
  if (!fs.existsSync(store)) { console.log('(no snapshots)'); process.exit(0); }
  for (const f of fs.readdirSync(store).filter((f) => /^snap-.+\.json$/.test(f)).sort()) {
    const s = JSON.parse(fs.readFileSync(path.join(store, f), 'utf8'));
    console.log(`${f.slice(5, -5).padEnd(24)} ${s.taken}  files ${Object.keys(s.files).length}  skipped ${s.skipped}`);
  }
  process.exit(0);
}

if (flag('--compare')) {
  const [an, bn] = pos;
  if (!an || !bn) { console.error('error: --compare needs two names'); process.exit(2); }
  if (!fs.existsSync(snapFile(an))) { console.error(`error: no snapshot ${snapFile(an)}`); process.exit(2); }
  if (!fs.existsSync(snapFile(bn))) { console.error(`error: no snapshot ${snapFile(bn)}`); process.exit(2); }
  const a = JSON.parse(fs.readFileSync(snapFile(an), 'utf8'));
  const b = JSON.parse(fs.readFileSync(snapFile(bn), 'utf8'));
  if (a.root !== b.root) console.log(`warning: different roots (${a.root} vs ${b.root})`);
  const keys = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort();
  const rows = [];
  for (const k of keys) {
    const x = a.files[k]; const y = b.files[k];
    if (!x) rows.push({ kind: 'ADDED', path: k, size: `- -> ${y.size}`, mtime: y.mtime });
    else if (!y) rows.push({ kind: 'REMOVED', path: k, size: `${x.size} -> -`, mtime: x.mtime });
    else if (x.sha !== y.sha || x.size !== y.size) rows.push({ kind: 'CHANGED', path: k, size: `${x.size} -> ${y.size}`, mtime: y.mtime });
    else if (x.mtime !== y.mtime) rows.push({ kind: 'TOUCHED', path: k, size: `${y.size}`, mtime: y.mtime });
  }
  if (flag('--json')) { console.log(JSON.stringify({ before: an, after: bn, root: b.root, rows }, null, 1)); process.exit(rows.some((r) => r.kind !== 'TOUCHED') ? 1 : 0); }
  console.log(`root ${b.root}`);
  console.log(`${an} (${a.taken}) -> ${bn} (${b.taken}); ${keys.length} entries`);
  const count = (k) => rows.filter((r) => r.kind === k).length;
  console.log(`CHANGED ${count('CHANGED')}  ADDED ${count('ADDED')}  REMOVED ${count('REMOVED')}  TOUCHED ${count('TOUCHED')} (mtime only)`);
  if (!rows.length) { console.log('no differences'); process.exit(0); }
  const t0 = Date.parse(a.taken); const t1 = Date.parse(b.taken);
  const groups = {};
  for (const r of rows) (groups[r.path.split('/')[0]] ||= []).push(r);
  for (const g of Object.keys(groups).sort()) {
    console.log(`\n[${g}] ${groups[g].length}`);
    console.log(`  ${'kind'.padEnd(8)} ${'size'.padEnd(20)} ${'mtime'.padEnd(24)} window  path`);
    for (const r of groups[g]) {
      const win = r.mtime >= t0 && r.mtime <= t1 ? 'in' : 'out';
      console.log(`  ${r.kind.padEnd(8)} ${r.size.padEnd(20)} ${new Date(r.mtime).toISOString().padEnd(24)} ${win.padEnd(7)} ${r.path}`);
    }
  }
  process.exit(rows.some((r) => r.kind !== 'TOUCHED') ? 1 : 0);
}

// Take a snapshot.
const name = pos[0];
if (!name || !/^[\w.-]+$/.test(name)) { console.error('error: give a snapshot name (letters, digits, . _ -)'); process.exit(2); }
const root = path.resolve(opt('--root', process.env.CRUNCH_DATA_DIR || path.join(os.homedir(), '.crunch-code')));
if (!fs.existsSync(root)) { console.error(`error: no such folder: ${root}`); process.exit(2); }
const storeAbs = path.resolve(store);
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const HASH_BUF = Buffer.allocUnsafe(256 * 1024);
function hashFile(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, HASH_BUF, 0, HASH_BUF.length, null)) > 0) h.update(HASH_BUF.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex').slice(0, 16);
}
const only = (opt('--only') || '').split(',').map(norm).filter(Boolean);
const exclude = (opt('--exclude', 'scratch')).split(',').map(norm).filter(Boolean);
const under = (rel, list) => list.some((p) => rel === p || rel.startsWith(p + '/'));

const files = {}; let skipped = 0;
const walk = (dir) => {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const abs = path.join(dir, e.name);
    const rel = norm(path.relative(root, abs));
    if (isKey(rel)) { skipped++; continue; }
    if (under(rel, exclude)) continue;
    if (samePath(path.resolve(abs), storeAbs)) continue;
    if (e.isDirectory()) {
      if (only.length && !under(rel, only) && !only.some((p) => p.startsWith(rel + '/'))) continue;
      walk(abs);
    } else if (e.isFile()) {
      if (only.length && !under(rel, only)) continue;
      try {
        const st = fs.statSync(abs);
        const sha = hashFile(abs);
        files[rel] = { size: st.size, mtime: Math.round(st.mtimeMs), sha };
      } catch { /* file vanished or locked */ }
    }
  }
};
walk(root);
fs.mkdirSync(store, { recursive: true });
const snap = { name, root, taken: new Date().toISOString(), only, exclude, skipped, files };
fs.writeFileSync(snapFile(name), JSON.stringify(snap, null, 1));
const tops = {};
for (const k of Object.keys(files)) { const t = k.includes('/') ? k.split('/')[0] : '(top)'; tops[t] = (tops[t] || 0) + 1; }
console.log(`saved ${snapFile(name)}`);
console.log(`root ${root}; files ${Object.keys(files).length}; key files skipped ${skipped}`);
console.log(Object.entries(tops).sort().map(([k, v]) => `${k} ${v}`).join('  '));
