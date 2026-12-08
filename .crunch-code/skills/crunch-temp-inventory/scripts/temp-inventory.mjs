#!/usr/bin/env node
// List Crunch Code temp folders (%TEMP%/crunch-* and the data folder's scratch/)
// grouped by prefix: count, total MB, newest change. For the newest folder of
// each prefix, read the oldest file's owner, try to open it for writing (no
// change), and (with --probe) write and remove one probe file.
// Never deletes anything the user made. Node 16 compatible.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HELP = `usage: node temp-inventory.mjs [options]

  --temp <dir>      temp folder to scan (default: %TEMP% / os.tmpdir())
  --data <dir>      data folder (default: CRUNCH_DATA_DIR or ~/.crunch-code)
  --prefix <text>   only groups whose name starts with this
  --probe           in the newest folder of each group, write one probe file
                    and remove it again (shows write / delete rights)
  --no-owner        skip the owner lookup (faster, no PowerShell)
  --list <prefix>   print every folder of one group (path, MB, date)
  --json <file>     also write all rows to a JSON file
  --help            this text

Read-only except the probe file of --probe. It never removes your folders.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const VALUED = new Set(['--temp', '--data', '--prefix', '--list', '--json']);
const FLAGS = new Set(['--probe', '--no-owner']);
const vals = new Map();
const flags = new Set();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (VALUED.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`error: ${a} needs a value`); process.exit(2); }
    vals.set(a, v);
  } else if (FLAGS.has(a)) flags.add(a);
  else { console.error(`error: unknown option ${a}`); process.exit(2); }
}
const has = (f) => flags.has(f);
const val = (f) => vals.get(f);

const tempDir = path.resolve(val('--temp') || process.env.TEMP || os.tmpdir());
const dataDir = path.resolve(val('--data') || process.env.CRUNCH_DATA_DIR || path.join(os.homedir(), '.crunch-code'));
const scratchDir = path.join(dataDir, 'scratch');
const onlyPrefix = val('--prefix');
const listPrefix = val('--list');
const jsonOut = val('--json');
const doProbe = has('--probe');
const doOwner = !has('--no-owner') && process.platform === 'win32';

// Folder name without the random 6-char tail that mkdtemp adds.
const prefixOf = (name) => name.replace(/-[A-Za-z0-9]{6}$/, '');

function dirs(root) {
  try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)); }
  catch { return []; }
}

// Walk a folder: total bytes, newest mtime, oldest file, unreadable count.
function walk(dir, skipDirs = null) {
  const r = { bytes: 0, files: 0, newest: 0, oldest: null, oldestMs: Infinity, unreadable: 0 };
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { r.unreadable++; continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (skipDirs && skipDirs.has(p)) continue;
        stack.push(p);
        continue;
      }
      let st;
      try { st = fs.statSync(p); } catch { r.unreadable++; continue; }
      r.files++; r.bytes += st.size;
      if (st.mtimeMs > r.newest) r.newest = st.mtimeMs;
      if (st.mtimeMs < r.oldestMs) { r.oldestMs = st.mtimeMs; r.oldest = p; }
    }
  }
  if (!r.newest) { try { r.newest = fs.statSync(dir).mtimeMs; } catch { /* gone */ } }
  return r;
}

const items = [];
const nestedCrunch = new Set();
for (const d of dirs(tempDir)) {
  const name = path.basename(d);
  if (name.startsWith('crunch-')) items.push({ where: 'TEMP', group: prefixOf(name), path: d });
}
for (const s of dirs(scratchDir)) {
  const sName = path.basename(s);
  const group = sName === '_test-browsers' ? 'scratch:_test-browsers'
    : /^[0-9a-f]{12}$/.test(sName) ? 'scratch:session'
      : sName.startsWith('crunch-') ? 'scratch:' + prefixOf(sName) : 'scratch:other';
  const children = [];
  if (sName !== '_test-browsers') {
    for (const d of dirs(s)) {
      const name = path.basename(d);
      if (name.startsWith('crunch-')) {
        nestedCrunch.add(d);
        children.push({ where: 'scratch', group: 'scratch:' + prefixOf(name), path: d });
      }
    }
  }
  items.push({ where: 'scratch', group, path: s, skipNested: children.length > 0 });
  items.push(...children);
}

const picked = onlyPrefix ? items.filter((i) => i.group.startsWith(onlyPrefix) || i.group.startsWith('scratch:' + onlyPrefix)) : items;
for (const it of picked) Object.assign(it, walk(it.path, it.skipNested ? nestedCrunch : null));

const groups = new Map();
for (const it of picked) {
  const g = groups.get(it.group) || { group: it.group, where: it.where, count: 0, bytes: 0, newest: 0, latest: null, oldestFolder: null, oldestFolderMs: Infinity };
  g.count++; g.bytes += it.bytes;
  if (it.newest >= g.newest) { g.newest = it.newest; g.latest = it; }
  if (it.newest <= g.oldestFolderMs) { g.oldestFolderMs = it.newest; g.oldestFolder = it; }
  groups.set(it.group, g);
}

function ownerOf(p) {
  if (!doOwner || !p) return '-';
  try {
    const ps = "(Get-Acl -LiteralPath $env:INV_PATH).Owner";
    // PSModulePath set by PowerShell 7 stops Windows PowerShell from loading Get-Acl.
    const env = { ...process.env, INV_PATH: p };
    delete env.PSModulePath;
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { env, encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || '?';
  } catch { return 'ERR'; }
}

// Open for writing without truncating: shows locks and denied rights, changes nothing.
function openRW(p) {
  if (!p) return '-';
  try { const fd = fs.openSync(p, 'r+'); fs.closeSync(fd); return 'ok'; }
  catch (e) {
    let ro = false;
    try { ro = (fs.statSync(p).mode & 0o200) === 0; } catch { /* gone */ }
    return (e.code || 'ERR') + (ro ? '/RO' : '');
  }
}

function probe(dir) {
  if (!doProbe) return { write: 'skip', del: 'skip' };
  const f = path.join(dir, `.inventory-probe-${process.pid}`);
  let write = 'ok', del = 'ok';
  try { fs.writeFileSync(f, 'probe'); } catch (e) { return { write: e.code || 'ERR', del: '-' }; }
  try { fs.unlinkSync(f); } catch (e) { del = e.code || 'ERR'; }
  return { write, del };
}

const mb = (b) => (b / 1048576).toFixed(1);
const day = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '-');
const rows = [...groups.values()].sort((a, b) => b.bytes - a.bytes);

console.log(`TEMP    ${tempDir}`);
console.log(`scratch ${scratchDir}`);
console.log(`folders ${picked.length}  groups ${rows.length}  total ${mb(rows.reduce((s, g) => s + g.bytes, 0))} MB\n`);

const out = [];
const head = ['group', 'count', 'MB', 'newest (UTC)', 'unread', 'oldest-file open', 'owner', 'probe write', 'probe del'];
const table = [head];
const LIVE_WINDOW_MS = 5 * 60 * 1000;
const nowMs = Date.now();
for (const g of rows) {
  const sample = g.group === 'scratch:session' ? g.oldestFolder : g.latest;
  const skipTouch = g.group === 'scratch:_test-browsers' || (g.group === 'scratch:session' && nowMs - sample.newest < LIVE_WINDOW_MS);
  const pr = skipTouch ? { write: 'skip', del: 'skip' } : probe(sample.path);
  const openRes = skipTouch ? 'skip' : openRW(sample.oldest);
  const row = {
    group: g.group, where: g.where, count: g.count, mb: Number(mb(g.bytes)), newest: day(g.newest),
    latest: sample.path, unreadable: sample.unreadable, oldestFile: sample.oldest,
    // open: EPERM/RO = read-only attribute; EBUSY = locked by a process
    open: openRes, owner: ownerOf(sample.oldest), probeWrite: pr.write, probeDelete: pr.del,
  };
  row.mark = (!['ok', '-', 'skip'].includes(row.open)) || row.unreadable || !['ok', '-', 'skip'].includes(pr.del) ? 'STUCK?' : '';
  out.push(row);
  table.push([g.group + (row.mark ? ' *' : ''), String(g.count), mb(g.bytes), row.newest, String(row.unreadable), row.open, row.owner, pr.write, pr.del]);
}
for (const r of table) r.forEach((c, i) => { r[i] = c == null ? '-' : String(c); });
const w = head.map((_, i) => Math.max(...table.map((r) => r[i].length)));
for (const r of table) console.log(r.map((c, i) => c.padEnd(w[i])).join('  '));
const stuck = out.filter((r) => r.mark);
console.log(`\n* = STUCK? (open/delete failed or unreadable entries): ${stuck.length}`);
for (const r of stuck) console.log(`  ${r.group}: ${r.latest}\n    oldest file: ${r.oldestFile || '-'} (open: ${r.open})`);

if (listPrefix) {
  console.log(`\nfolders of ${listPrefix}:`);
  for (const it of picked.filter((i) => i.group === listPrefix).sort((a, b) => a.newest - b.newest)) {
    console.log(`  ${day(it.newest)}  ${mb(it.bytes).padStart(8)} MB  ${it.path}`);
  }
}
if (jsonOut) {
  fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify({ tempDir, scratchDir, groups: out, folders: picked.map(({ where, group, path: p, bytes, newest, unreadable }) => ({ where, group, path: p, bytes, newest, unreadable })) }, null, 2));
  console.log(`\njson: ${jsonOut}`);
}
