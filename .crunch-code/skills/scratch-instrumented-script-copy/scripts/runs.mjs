#!/usr/bin/env node
// Run one instrumented copy (made by copy.mjs) once per condition, one log per condition, then put the DIAG lines and
// exit codes of all conditions side by side. A condition is a name and environment variables:
//   --cond "slow6;CPU_RATE=6;EXTRA_ARGS=--disable-audio-output"
// The script's own arguments go after --. Runs are one after another (never in parallel: they share ports/browsers).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const HELP = `usage: node runs.mjs <copy.mjs> --cond "<name>;K=V;K2=V2" [--cond ...] [options] [-- <script args>]

  <copy.mjs>        the scratch copy to run (its folder gets <name>.log per condition and summary.txt)
  --cond <spec>     a condition: name, then K=V pairs, separated by ";" (a value may contain spaces and "=");
                    repeat for more; with no --cond, one run named "base" with no extra variables
  --grep <regex>    extra lines to pick from each log, besides lines containing DIAG
                    (default: "Timed out|^FAIL|^not ok|Error:")
  --tag <word>      the marker of diagnostic lines (default DIAG)
  --timeout <sec>   stop a run after this many seconds (default 900); its exit shows as TIMEOUT
  --from <file>     only re-read existing logs (<name>.log beside the copy); run nothing
  --dry             print the commands; run nothing
  --width <n>       cut each shown line to n characters (default 300)

Prints: a warning when the repository source changed since the copy (manifest.json), then per condition the exit
code, seconds and picked lines, then a table "key x condition" of DIAG values (key = the first two words of a line
from the tag on).`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const dd = argv.indexOf('--');
const own = dd < 0 ? argv : argv.slice(0, dd); const scriptArgs = dd < 0 ? [] : argv.slice(dd + 1);
let file = null, grep = 'Timed out|^FAIL|^not ok|Error:', tag = 'DIAG', timeout = 900, dry = false, onlyRead = false, width = 300;
const conds = [];
for (let i = 0; i < own.length; i++) {
  const a = own[i];
  if (a === '--cond') conds.push(own[++i]);
  else if (a === '--grep') grep = own[++i];
  else if (a === '--tag') tag = own[++i];
  else if (a === '--timeout') timeout = Number(own[++i]);
  else if (a === '--width') width = Number(own[++i]);
  else if (a === '--dry') dry = true;
  else if (a === '--from') onlyRead = true;
  else if (a.startsWith('--')) { console.error('unknown option ' + a); process.exit(2); }
  else file = a;
}
if (!file || !fs.existsSync(file)) { console.error('missing copy: ' + file); process.exit(2); }
const fileAbs = path.resolve(file); const dir = path.dirname(fileAbs);

const parsed = (conds.length ? conds : ['base']).map((spec) => {
  const [name, ...pairs] = spec.split(';').map((s) => s.trim()).filter(Boolean);
  if (!/^[\w.-]+$/.test(name)) { console.error('bad condition name: ' + name); process.exit(2); }
  const env = {};
  for (const p of pairs) { const k = p.indexOf('='); if (k < 1) { console.error('bad K=V: ' + p); process.exit(2); } env[p.slice(0, k)] = p.slice(k + 1); }
  return { name, env };
});

// Stale check: the repository file changed after the copy was made.
const man = path.join(dir, 'manifest.json');
if (fs.existsSync(man)) {
  for (const f of JSON.parse(fs.readFileSync(man, 'utf8')).files || []) {
    if (!fs.existsSync(f.source)) { console.log('WARN source gone: ' + f.source); continue; }
    const now = crypto.createHash('sha256').update(fs.readFileSync(f.source)).digest('hex');
    if (now !== f.sha256) console.log(`STALE ${path.basename(f.source)} changed in the repository after the copy; make a new copy (copy.mjs --force) and add the DIAG lines again`);
  }
} else console.log('WARN no manifest.json beside the copy (not made by copy.mjs?)');

const cut = (s) => (s.length > width ? s.slice(0, width) + '…' : s);
const extra = new RegExp(grep);

function runOne(c) {
  const log = path.join(dir, c.name + '.log');
  const envText = Object.entries(c.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
  console.log(`$ ${envText} node ${path.basename(fileAbs)} ${scriptArgs.join(' ')}  > ${c.name}.log`);
  if (dry) return Promise.resolve({ ...c, exit: 'DRY', secs: 0, log });
  if (onlyRead) return Promise.resolve({ ...c, exit: fs.existsSync(log) ? '?' : 'NO LOG', secs: 0, log });
  return new Promise((resolve) => {
    const fd = fs.openSync(log, 'w'); const t0 = Date.now(); let timedOut = false;
    const child = spawn(process.execPath, [fileAbs, ...scriptArgs], { cwd: dir, env: { ...process.env, ...c.env }, stdio: ['ignore', fd, fd], windowsHide: true });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout * 1000);
    child.on('exit', (code, sig) => {
      clearTimeout(timer); fs.closeSync(fd);
      resolve({ ...c, exit: timedOut ? 'TIMEOUT' : code ?? sig, secs: Math.round((Date.now() - t0) / 1000), log });
    });
  });
}

const results = [];
for (const c of parsed) {
  const r = await runOne(c);
  const lines = fs.existsSync(r.log) ? fs.readFileSync(r.log, 'utf8').split(/\r?\n/) : [];
  r.diag = lines.filter((l) => l.includes(tag));
  r.other = lines.filter((l) => !l.includes(tag) && extra.test(l));
  results.push(r);
}
if (dry) process.exit(0);

const out = [];
const say = (s) => { out.push(s); console.log(s); };
say('');
say('condition | exit | secs | ' + tag + ' lines | other picked lines | env');
for (const r of results) say(`${r.name} | ${r.exit} | ${r.secs} | ${r.diag.length} | ${r.other.length} | ${Object.entries(r.env).map(([k, v]) => k + '=' + v).join(' ')}`);
for (const r of results) {
  say(`\n== ${r.name} (exit ${r.exit})`);
  for (const l of r.diag) say('  ' + cut(l.trim()));
  for (const l of r.other) say('  > ' + cut(l.trim()));
}
// key x condition table
const keyOf = (l) => l.slice(l.indexOf(tag)).split(/\s+/).slice(0, 2).join(' ');
const keys = [...new Set(results.flatMap((r) => r.diag.map(keyOf)))];
if (keys.length) {
  say(`\n${tag} key | ` + results.map((r) => r.name).join(' | '));
  for (const k of keys) {
    const cells = results.map((r) => {
      const hit = r.diag.filter((l) => keyOf(l) === k);
      if (!hit.length) return '-';
      const v = hit[hit.length - 1].slice(hit[hit.length - 1].indexOf(k) + k.length).trim();
      return (hit.length > 1 ? `(x${hit.length}) ` : '') + (v.length > 60 ? v.slice(0, 60) + '…' : v);
    });
    say(`${k} | ${cells.join(' | ')}`);
  }
}
fs.writeFileSync(path.join(dir, 'summary.txt'), out.join('\n') + '\n');
console.log('\nsummary: ' + path.join(dir, 'summary.txt'));
