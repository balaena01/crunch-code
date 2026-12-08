#!/usr/bin/env node
// Snapshot the crunch-* names in the OS temp folder before/after a test,
// list the names that were added, and delete only the added ones that your
// test made (the ones named in its log). Dry run unless --yes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HELP = `temp-snap.mjs - list and clean the crunch-* temp folders one test made

  node temp-snap.mjs <name> --store <dir> [--temp <dir>] [--prefix crunch-]
      Save temp-<name>.json in --store: each crunch-* entry in the temp folder
      (name, folder or file, mtime).
  node temp-snap.mjs --diff <before> <after> --store <dir> [--log <file>] [--mine a,b]
      List the names that are in <after> and not in <before> (ADDED).
      With --log / --mine, each ADDED name is marked MINE (the name is in the
      log text or in --mine) or OTHER (kept: another session may own it).
  node temp-snap.mjs --clean <before> <after> --store <dir> --log <file> [--mine a,b] [--yes]
      Same table, then delete the MINE entries. Without --yes nothing is
      deleted (dry run: WOULD DELETE). Entries that are still there after the
      delete are listed as LEFT with the error. Exit code 1 when something is LEFT.
  node temp-snap.mjs --list --store <dir>

Options
  --store   folder for the snapshot files (required; use your scratch folder)
  --temp    temp folder to read (default: os.tmpdir())
  --prefix  name prefix to watch (default: crunch-)
  --log     text file (test output) to match ADDED names against
  --mine    comma list of names that are yours even if the log misses them
  --json    with --diff: print the rows as JSON

Only direct children of the temp folder whose name starts with --prefix and
that are ADDED between the two snapshots can be deleted. OTHER names are never
deleted.`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const VALUED = new Set(['--store', '--temp', '--prefix', '--log', '--mine']);
const FLAGS = new Set(['--diff', '--clean', '--list', '--yes', '--json']);
for (const a of argv) {
  if (a.startsWith('--') && !VALUED.has(a) && !FLAGS.has(a)) { console.error(`error: unknown option ${a}`); process.exit(2); }
}
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes(k);
const pos = argv.filter((a, i) => !a.startsWith('--') && !VALUED.has(argv[i - 1]));

const store = opt('--store');
if (!store) { console.error('error: --store <dir> is required (use your scratch folder)'); process.exit(2); }
const snapFile = (n) => path.join(store, `temp-${n}.json`);
const load = (n) => {
  const f = snapFile(n);
  if (!fs.existsSync(f)) { console.error(`error: no snapshot ${f}`); process.exit(2); }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};

if (flag('--list')) {
  if (!fs.existsSync(store)) { console.log('(no snapshots)'); process.exit(0); }
  for (const f of fs.readdirSync(store).filter((f) => /^temp-.+\.json$/.test(f)).sort()) {
    const s = JSON.parse(fs.readFileSync(path.join(store, f), 'utf8'));
    console.log(`${f.slice(5, -5).padEnd(24)} ${s.taken}  ${s.prefix}*  entries ${Object.keys(s.entries).length}  ${s.temp}`);
  }
  process.exit(0);
}

if (flag('--diff') || flag('--clean')) {
  const clean = flag('--clean');
  const [an, bn] = pos;
  if (!an || !bn) { console.error('error: give two snapshot names: <before> <after>'); process.exit(2); }
  const a = load(an); const b = load(bn);
  if (a.temp !== b.temp || a.prefix !== b.prefix) { console.error(`error: snapshots differ in temp folder or prefix (${a.temp} ${a.prefix} vs ${b.temp} ${b.prefix})`); process.exit(2); }
  const logPath = opt('--log');
  if (clean && !logPath && !opt('--mine')) { console.error('error: --clean needs --log <file> (or --mine a,b) to tell your names from others'); process.exit(2); }
  if (logPath && !fs.existsSync(logPath)) { console.error(`error: no log file ${logPath}`); process.exit(2); }
  const logText = logPath ? fs.readFileSync(logPath, 'utf8').replace(/\\/g, '/') : null;
  const mine = new Set((opt('--mine') || '').split(',').map((s) => s.trim()).filter(Boolean));
  const judge = logText !== null || mine.size > 0;
  const inLog = (n) => {
    if (!logText) return false;
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[\\s"'` + '`' + `/\\\\:;,.()\\[\\]{}])${esc}(?=$|[\\s"'` + '`' + `/\\\\:;,.()\\[\\]{}])`).test(logText);
  };

  const added = Object.keys(b.entries).filter((n) => !a.entries[n]).sort();
  const removed = Object.keys(a.entries).filter((n) => !b.entries[n]).length;
  const rows = added.map((n) => {
    const e = b.entries[n];
    let owner = '-';
    if (judge) owner = mine.has(n) || inLog(n) ? 'MINE' : 'OTHER';
    return { name: n, type: e.dir ? 'dir' : 'file', mtime: new Date(e.mtime).toISOString(), owner, action: '' };
  });

  if (clean) {
    const yes = flag('--yes');
    for (const r of rows) {
      if (r.owner !== 'MINE') { r.action = 'KEPT'; continue; }
      const abs = path.join(b.temp, r.name);
      // Only a direct child of the temp folder with the prefix.
      if (path.dirname(abs) !== b.temp || !r.name.startsWith(b.prefix) || r.name.includes('..')) { r.action = 'REFUSED'; continue; }
      if (!fs.existsSync(abs)) { r.action = 'GONE'; continue; }
      if (!yes) { r.action = 'WOULD DELETE'; continue; }
      let err = '';
      try { fs.rmSync(abs, { recursive: true, force: true, maxRetries: 2 }); } catch (e) { err = e.code || e.message; }
      r.action = fs.existsSync(abs) ? `LEFT ${err || '(still there)'}` : 'DELETED';
    }
  }

  if (flag('--json')) { console.log(JSON.stringify({ before: an, after: bn, temp: b.temp, rows }, null, 1)); }
  else {
    console.log(`temp ${b.temp}  prefix ${b.prefix}`);
    console.log(`${an} (${a.taken}) -> ${bn} (${b.taken})`);
    const c = (k, v) => rows.filter((r) => r[k] === v).length;
    let line = `ADDED ${rows.length}  (gone since before: ${removed})`;
    if (judge) line += `  MINE ${c('owner', 'MINE')}  OTHER ${c('owner', 'OTHER')}`;
    console.log(line);
    if (!rows.length) console.log('no added entries');
    else {
      console.log(`  ${'owner'.padEnd(6)} ${'type'.padEnd(5)} ${'mtime'.padEnd(24)} ${clean ? 'action'.padEnd(14) + ' ' : ''}name`);
      for (const r of rows) console.log(`  ${r.owner.padEnd(6)} ${r.type.padEnd(5)} ${r.mtime.padEnd(24)} ${clean ? r.action.padEnd(14) + ' ' : ''}${r.name}`);
    }
    if (clean) {
      const left = rows.filter((r) => r.action.startsWith('LEFT'));
      console.log(flag('--yes') ? `deleted ${c('action', 'DELETED')}  LEFT ${left.length}` : 'dry run: nothing deleted (add --yes to delete the WOULD DELETE rows)');
    }
  }
  process.exit(rows.some((r) => r.action.startsWith('LEFT')) ? 1 : 0);
}

// Take a snapshot.
const name = pos[0];
if (!name || !/^[\w.-]+$/.test(name)) { console.error('error: give a snapshot name (letters, digits, . _ -)'); process.exit(2); }
const temp = path.resolve(opt('--temp', os.tmpdir()));
const prefix = opt('--prefix', 'crunch-');
if (!fs.existsSync(temp)) { console.error(`error: no such folder: ${temp}`); process.exit(2); }
const entries = {};
for (const e of fs.readdirSync(temp, { withFileTypes: true })) {
  if (!e.name.startsWith(prefix)) continue;
  let mtime = 0;
  try { mtime = Math.round(fs.statSync(path.join(temp, e.name)).mtimeMs); } catch { continue; }
  entries[e.name] = { dir: e.isDirectory(), mtime };
}
fs.mkdirSync(store, { recursive: true });
fs.writeFileSync(snapFile(name), JSON.stringify({ name, temp, prefix, taken: new Date().toISOString(), entries }, null, 1));
console.log(`saved ${snapFile(name)}`);
console.log(`temp ${temp}; ${prefix}* entries ${Object.keys(entries).length}`);
