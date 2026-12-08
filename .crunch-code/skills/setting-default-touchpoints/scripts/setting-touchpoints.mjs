#!/usr/bin/env node
// List every place a settings key (and optional screen words) appears, marked by role:
// DEFAULT / MIGRATE / SAVE / UI / LOCALE / DOC-ja / DOC-en / DOC-internal / TEST / USE.
// Reads files only. With --config, reads one saved settings JSON and prints only the key and "v".
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HELP = `usage: node setting-touchpoints.mjs --name <settingName> [--also <word>]... [--root <repo>] [--config <file>] [--internal]

  --name <settingName>  name of the setting to look for (e.g. linkIgnoredDirs). Required.
  --also <word>    extra text to look for, e.g. the screen label ("Shared folders", "共有するフォルダ").
                   May be given more than once.
  --root <repo>    repository root (default: current folder).
  --config <file>  a saved settings JSON (e.g. <data dir>/orchestrator/config.json). Read only;
                   prints only "v" and the key's value. Key files (data dir config.json, push.json,
                   env.json, signin.json, page-pass.json, crunch-server.json) are refused.
  --internal       also list docs/internal (skipped by default).

Output: one table row per line found (role, file:line, text), then counts per role,
then the checks to run for the folders that were found. Changes nothing.`;

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
let key = null, root = process.cwd(), config = null, internal = false;
const also = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = () => {
    if (i + 1 >= args.length) { console.error(`${a} needs a value`); process.exit(2); }
    return args[++i];
  };
  if (a === '--name') key = take();
  else if (a === '--also') also.push(take());
  else if (a === '--root') root = path.resolve(take());
  else if (a === '--config') config = path.resolve(take());
  else if (a === '--internal') internal = true;
  else { console.error(`unknown argument: ${a}\n\n${HELP}`); process.exit(2); }
}
if (!key || !/^[A-Za-z_$][\w$]*$/.test(key)) { console.error('--name <settingName> is required (an identifier)'); process.exit(2); }

const DIRS = ['server', 'web', 'scripts', 'docs', 'README.md', 'README.ja.md'];
const EXT = new Set(['.js', '.mjs', '.cjs', '.md', '.html', '.css', '.json']);
const SKIP = new Set(['node_modules', 'vendor', 'fonts', '.git', 'img', 'assets']);

function walk(p, out) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    if (SKIP.has(path.basename(p))) return;
    for (const n of fs.readdirSync(p)) walk(path.join(p, n), out);
  } else if (EXT.has(path.extname(p)) && st.size < 3e6) out.push(p);
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const keyRe = new RegExp(`\\b${esc(key)}\\b`);
const alsoRe = also.map((w) => new RegExp(esc(w), 'i'));

function role(rel, line) {
  const r = rel.replace(/\\/g, '/');
  if (r.startsWith('docs/internal/')) return 'DOC-internal';
  if (r.startsWith('docs/en/')) return 'DOC-en';
  if (r.startsWith('docs/') || r === 'README.ja.md') return 'DOC-ja';
  if (r === 'README.md') return 'DOC-en';
  if (r.startsWith('web/js/locales/') || r === 'server/i18n.js') return 'LOCALE';
  if (r.startsWith('scripts/')) return 'TEST';
  const code = line.replace(/\/\/.*$/, '');
  if (/\bthrow\b|keyed\(|err\.|clean|validate|sanitize/i.test(code)) return 'SAVE';
  if (/\.v\b|\bv\s*[:=<>!]|Number\([^)]*\.v\)|CONFIG_V|isArray|\.length|legacy|\bold|migrat/i.test(code) && keyRe.test(code)) return 'MIGRATE';
  if (new RegExp(`^\\s*['"]?${esc(key)}['"]?\\s*:`).test(line) && !/\(/.test(line.split(':').slice(1).join(':').trimStart().slice(0, 1))) {
    return r.startsWith('web/') ? 'UI-DEFAULT' : 'DEFAULT';
  }
  if (r.startsWith('web/')) return 'UI';
  return 'USE';
}

const files = [];
for (const d of DIRS) walk(path.join(root, d), files);
const rows = [];
for (const f of files) {
  const rel = path.relative(root, f).replace(/\\/g, '/');
  if (!internal && rel.startsWith('docs/internal/')) continue;
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    const byKey = keyRe.test(line);
    const byAlso = alsoRe.some((re) => re.test(line));
    if (!byKey && !byAlso) return;
    let rl = role(rel, line);
    if (!byKey && rl !== 'LOCALE' && !rl.startsWith('DOC')) rl += '(word)';
    const comment = /^\s*(\/\/|\*|\/\*)/.test(line);
    rows.push({ role: rl + (comment ? ' #' : ''), at: `${rel}:${i + 1}`, text: line.trim().slice(0, 140) });
  });
}

const ORDER = ['DEFAULT', 'UI-DEFAULT', 'MIGRATE', 'SAVE', 'USE', 'UI', 'LOCALE', 'DOC-ja', 'DOC-en', 'DOC-internal', 'TEST'];
const rank = (r) => { const i = ORDER.indexOf(r.replace(/\(word\)| #/g, '')); return i < 0 ? 99 : i; };
rows.sort((a, b) => rank(a.role) - rank(b.role) || a.at.localeCompare(b.at, 'en', { numeric: true }));

console.log(`setting: ${key}${also.length ? `  also: ${also.join(' | ')}` : ''}  root: ${path.basename(root)}`);
console.log('(# = comment line, (word) = found only by --also)\n');
console.log('| role | place | text |\n|---|---|---|');
for (const r of rows) console.log(`| ${r.role} | ${r.at} | ${r.text.replace(/\|/g, '\\|')} |`);

const counts = {};
for (const r of rows) { const k = r.role.replace(/\(word\)| #/g, ''); counts[k] = (counts[k] || 0) + 1; }
console.log('\ncounts: ' + ORDER.map((k) => `${k} ${counts[k] || 0}`).join(' · '));
const warn = [];
if (!counts.DEFAULT) warn.push('no DEFAULT line found in server/ (default may be a constant: search its name too)');
if (!counts.MIGRATE) warn.push('no MIGRATE line found: check how an old saved value (empty, older "v") is read');
if (!counts['UI-DEFAULT']) warn.push('no UI-DEFAULT line found in web/: check the screen\'s fallback before the config loads');
if (counts['DOC-ja'] && !counts['DOC-en']) warn.push('DOC-ja without DOC-en: docs/en/guide must match docs/guide');
if (!counts.TEST) warn.push('no TEST line found in scripts/');
for (const w of warn) console.log(`WARN ${w}`);

const places = new Set(rows.map((r) => r.at.split(':')[0]));
const checks = new Set(['node scripts/check.js']);
for (const p of places) {
  if (p.startsWith('server/orchestrator/') || p.startsWith('server/swarm/') || p.startsWith('web/js/guild')) checks.add('node scripts/server-test.js --orch');
  else if (p.startsWith('server/')) checks.add('node scripts/server-test.js');
  if (p.startsWith('web/js/locales/') || p === 'server/i18n.js' || p.startsWith('web/')) checks.add('node scripts/i18n-check.js');
}
console.log('\nchecks for these folders (run in a test environment, never against port 3939):');
for (const c of checks) console.log(`  ${c}`);

if (config) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const realCfg = real(config);
  const home = real(path.join(os.homedir(), '.crunch-code'));
  const dataDir = process.env.CRUNCH_DATA_DIR ? real(process.env.CRUNCH_DATA_DIR) : home;
  const base = path.basename(realCfg).toLowerCase();
  const inData = [home, dataDir].some((d) => path.dirname(realCfg).toLowerCase() === d.toLowerCase());
  const keyFile = (inData && base === 'config.json')
    || ['push.json', 'env.json', 'signin.json', 'page-pass.json', 'crunch-server.json'].includes(base)
    || /[\\/](run|browser-profiles)([\\/]|$)/i.test(realCfg);
  console.log(`\nsaved settings: ${path.relative(root, config).startsWith('..') ? path.basename(path.dirname(config)) + '/' + path.basename(config) : path.relative(root, config)}`);
  if (keyFile) { console.log('  REFUSED: this is a key file. It is not read.'); process.exit(1); }
  let j;
  try { j = JSON.parse(fs.readFileSync(config, 'utf8')); } catch (e) { console.log(`  not read: ${e.code || e.message}`); process.exit(1); }
  const has = Object.prototype.hasOwnProperty.call(j, key);
  console.log(`  v = ${JSON.stringify(j.v)}`);
  console.log(`  ${key} = ${has ? JSON.stringify(j[key]) : '(not saved: the default is used)'}`);
}
