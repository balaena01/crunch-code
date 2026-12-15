import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const [source, output, previous] = process.argv.slice(2);
if (source === '--help') {
  console.log('Usage: node parity.mjs CASES.json OUT.json [BEFORE.json]\nRun from repository root. OUT must be a new file directly in CRUNCH_SCRATCH. Use - to skip JSON output. Requires offline Cargo and rustc. Windows: long, 8.3 and junction paths.');
  process.exit(0);
}
const root = process.cwd();
if (!process.env.CRUNCH_SCRATCH) throw Error('Set CRUNCH_SCRATCH');
const scratch = fs.realpathSync.native(process.env.CRUNCH_SCRATCH);
if (output !== '-' && (!output || path.relative(scratch, fs.realpathSync.native(path.dirname(output))) || !output.endsWith('.json')))
  throw Error('Specify a JSON output in scratch. See --help.');
const cases = JSON.parse(fs.readFileSync(source, 'utf8'));
const entries = ['writesHome', 'boundScriptCall', 'touchesDataDir'];
const ids = new Set();
for (const {id, entry, input} of cases) {
  if (typeof id !== 'string' || !/^[\w-]{1,48}$/.test(id) || ids.has(id) || !entries.includes(entry)
      || typeof input !== 'string' || !input || /[\r\n\0]/.test(input)) throw Error('Invalid case or duplicate id');
  ids.add(id);
}
const before = previous && JSON.parse(fs.readFileSync(previous, 'utf8'));
if (before && JSON.stringify(before.cases) !== JSON.stringify(cases)) throw Error('Case table changed');
const dir = fs.mkdtempSync(path.join(scratch, 'parity-'));
const profile = path.join(dir, 'runneradmin');
const home = path.join(profile, 'home-試験').replaceAll('\\', '/');
const data = home + '/.crunch-code';
const cwd = home + '/repo';
const temp = data + '/scratch/sample';
for (const folder of [cwd, temp, data + '/skills/demo/scripts']) fs.mkdirSync(folder, {recursive:true});
for (const name of ['test','検査']) fs.writeFileSync(data + '/skills/demo/scripts/' + name + '.mjs', '');
const target = path.join(scratch, 'guard-parity-target');
Object.assign(process.env, {TEMP: dir, TMP: dir, TMPDIR: dir, CARGO_TARGET_DIR: target});
const paired = cases.filter(c => c.entry !== 'touchesDataDir');
if (!paired.length) throw Error('No paired cases');
const run = (bin, args, input, options) => execFileSync(bin, args, {input, encoding:'utf8', windowsHide:true, stdio:['pipe','pipe','inherit'], ...options});
const manifest = path.join(dir, 'Cargo.toml');
fs.copyFileSync(fileURLToPath(new URL('check.rs', import.meta.url)), path.join(dir, 'check.rs'));
fs.copyFileSync('shell/Cargo.lock', path.join(dir, 'Cargo.lock'));
fs.writeFileSync(manifest, `[package]
name = "guard-parity"
version = "0.1.0"
edition = "2021"
[[bin]]
name = "guard-parity"
path = "check.rs"
[dependencies]
crunch-guard = { path = ${JSON.stringify(path.resolve('shell/crates/crunch-guard'))} }
[workspace]
`);
run('cargo', ['build','--offline','--quiet','--manifest-path', manifest]);
const exe = path.join(target, 'debug', process.platform === 'win32' ? 'guard-parity.exe' : 'guard-parity');
const paths = {long:profile};
const skipped = {};
const win = process.platform === 'win32';
if (win) {
  try {
    // Ask Windows for the actual short name of the freshly created directory.
    const short = run(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
      ['/d','/c','for %I in (runneradmin) do @echo %~snxI'], undefined, {cwd:dir}).trim();
    if (short.toLowerCase() === 'runneradmin') skipped['8.3'] = 'unavailable';
    else {
      if (!/^[a-z0-9~_-]{1,8}$/i.test(short)) throw Error('Invalid alias');
      paths['8.3'] = path.join(dir, short);
    }
  } catch { skipped['8.3'] = 'lookup failed'; }
  const link = path.join(dir, 'junction');
  try {
    fs.symlinkSync(profile, link, 'junction');
    paths.junction = link;
  } catch (e) { skipped.junction = e.code || 'creation failed'; }
} else {
  skipped['8.3'] = skipped.junction = 'Windows only';
}
const environment = {parentNode:process.version, ci:!!process.env.CI, shortName:paths['8.3'] ? 'yes' : skipped['8.3']};
console.log('parentNode=' + environment.parentNode + ' CI=' + environment.ci + ' 8.3=' + environment.shortName);
for (const [form, reason] of Object.entries(skipped)) console.log('SKIP', form, reason);
const rows = [];
const counts = {};
const summary = {};
for (const [form, base] of Object.entries(paths)) {
  if (fs.realpathSync.native(base) !== fs.realpathSync.native(profile) ||
      fs.lstatSync(base).isSymbolicLink() !== (form === 'junction')) throw Error('Unexpected path: ' + form);
  const alias = path.join(base, 'home-試験').replaceAll('\\', '/');
  const dataDir = alias + '/.crunch-code';
  const work = alias + '/repo';
  const env = {...process.env, HOME:alias, USERPROFILE:alias, CRUNCH_DATA_DIR:dataDir,
    CRUNCH_SCRATCH:dataDir + '/scratch/sample', CRUNCH_SH:'off'};
  const inputs = cases.map(c => ({...c, input:c.input.replaceAll('{data}', () => dataDir)}));
  const stdin = inputs.filter(c => c.entry !== 'touchesDataDir')
    .map(c => (c.entry === 'writesHome' ? 'write' : 'command') + '\t' + c.input).join('\n') + '\n';
  const options = {env, cwd:work};
  const rust = run(exe, [alias], stdin, options).trim().split(/\r?\n/);
  if (rust.length !== paired.length || rust.some(r => !['true','false'].includes(r))) throw Error('Invalid Rust output');
  // Each import must see only this spelling of HOME.
  const js = JSON.parse(run(process.execPath, [fileURLToPath(new URL('evaluate.mjs', import.meta.url)), root, work],
    JSON.stringify(inputs), options));
  if (js.length !== cases.length || js.some(v => typeof v !== 'boolean')) throw Error('Invalid JS output');
  const n = counts[form] = {jsWarnings:0, rustWarnings:0, jsOnly:0, rustOnly:0, same:0, unpaired:0};
  let i = 0;
  for (const [j, {id, entry}] of cases.entries()) {
    const rs = entry === 'touchesDataDir' ? null : rust[i++] === 'true';
    const group = rs === null ? 'unpaired' : js[j] === rs ? 'same' : js[j] ? 'jsOnly' : 'rustOnly';
    if (rs !== null && js[j]) n.jsWarnings++;
    if (rs) n.rustWarnings++;
    n[group]++;
    rows.push({form,id,entry,js:js[j],rust:rs,group});
  }
}
if (before) {
  if (!before.counts.long) throw Error('Regenerate BEFORE with this version');
  for (const [form,n] of Object.entries(before.counts)) summary['before ' + form] = n;
}
for (const [form,n] of Object.entries(counts)) summary[(before ? 'after ' : '') + form] = n;
if (output !== '-') fs.writeFileSync(output, JSON.stringify({environment, skipped, cases, rows, counts}, null, 2), {flag:'wx'});
console.table(rows.map(({form,id,js,rust}) => ({form,id,js,rust})));
console.log('JS / Rust differences');
console.table(rows.filter(r => ['jsOnly','rustOnly'].includes(r.group)));
const baseline = new Map(rows.filter(r => r.form === 'long').map(r => [r.id, r]));
console.log('Path differences vs long');
console.table(rows.filter(r => r.js !== baseline.get(r.id).js || r.rust !== baseline.get(r.id).rust));
console.table(summary);
console.log('Compared ' + paired.length + ' cases per path');
