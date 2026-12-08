#!/usr/bin/env node
// Where an outcome-guard hint key (e.g. tr.appr.autoRestoredKeys, tr.files.fix.equip) is used and written:
// literal uses, dynamic uses (a template like `tr.files.${k}` whose fixed part starts the key), the ja / en text in
// web/js/locales/*.js and server/i18n.js, the kinds of server/outcome.js KEY_FIX against tr.files.fix.<kind>,
// node --check of the touched files, i18n-check, and the outcome unit checks in a temp data folder.
// Reads the repository only. Run it from the repository root (or pass --root).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node <skill>/scripts/hint-touchpoints.mjs [--root <repo>] [--id <text id>]... [--fixes] [--check] [--unit] [--all]

  --id <text id>  where the text id (e.g. tr.files.restoreFailed) is used (literal and dynamic) and whether ja / en text exists (repeatable)
  --fixes       KEY_FIX kinds of server/outcome.js (keyFixOf) against tr.files.fix.<kind> in ja / en
  --check       node --check on outcome.js, approvals.js, transcript.js, locales/misc.js, outcome-checks.mjs; i18n-check tail
  --unit        run outcomeUnitChecks (scripts/lib/outcome-checks.mjs) with CRUNCH_DATA_DIR set to a new temp
                folder (the checks write config.json there); prints FAIL lines and the count
  --all         --fixes --check --unit (plus any --id)
  --root <dir>  repository root (default: the current folder)

Nothing in the repository is changed. No model or API is called.`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const opt = { keys: [], root: process.cwd() };
const die = (msg) => {
  console.error(`hint-touchpoints: ${msg}`);
  process.exit(2);
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const take = () => {
    const v = argv[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    return v;
  };
  if (a === '--id') opt.keys.push(take());
  else if (a === '--root') opt.root = path.resolve(take());
  else if (a === '--all') Object.assign(opt, { fixes: true, check: true, unit: true });
  else if (['--fixes', '--check', '--unit'].includes(a)) opt[a.slice(2)] = true;
  else die(`unknown argument: ${a} (see --help)`);
}
const ROOT = opt.root;
const R = (...p) => path.join(ROOT, ...p);
if (!fs.existsSync(R('server', 'outcome.js'))) {
  console.error(`not the Crunch Code repository: ${ROOT} (no server/outcome.js)`);
  process.exit(2);
}
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
let problems = 0;

// ── files ──
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'vendor' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(m?js|css)$/.test(e.name)) out.push(p);
  }
  return out;
}
const LOCALE_DIR = R('web', 'js', 'locales');
const isLocale = (f) => f.startsWith(LOCALE_DIR + path.sep) || f === R('server', 'i18n.js');
const CODE = [...walk(R('server')), ...walk(R('web', 'js')), ...walk(R('scripts'))].filter((f) => f.endsWith('js') && !isLocale(f));
const read = (f) => fs.readFileSync(f, 'utf8');

// locales: { key → { ja: [file:line text], en: [...] } }. A file has `ja: {` then `en: {` at the top level.
function localeTable() {
  const files = [...fs.readdirSync(LOCALE_DIR).filter((n) => n.endsWith('.js')).map((n) => path.join(LOCALE_DIR, n)), R('server', 'i18n.js')];
  const tab = new Map();
  for (const f of files) {
    let side = null;
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (/^\s{0,4}ja:\s*\{/.test(line)) side = 'ja';
      else if (/^\s{0,4}en:\s*\{/.test(line)) side = 'en';
      const m = side && /^\s*'([^']+)'\s*:\s*(.*)$/.exec(line);
      if (!m) return;
      if (!tab.has(m[1])) tab.set(m[1], { ja: [], en: [] });
      tab.get(m[1])[side].push({ at: `${rel(f)}:${i + 1}`, text: m[2].replace(/,\s*$/, '').slice(0, 110) });
    });
  }
  return tab;
}

// ── --id ──
function keyReport(key, locales) {
  console.log(`\n## ${key}\n`);
  const lit = [];
  const dyn = [];
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const litRe = new RegExp(`['"\`]${esc}['"\`]`);
  // a template literal's fixed head: `tr.files.${…}` → "tr.files."; also 'tr.appr.autoRestored' + … / `…${a ? 'Keys' : ''}`
  const tplRe = /`([a-zA-Z][\w.]*)\$\{/g;
  for (const f of CODE) {
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (litRe.test(line)) lit.push(`${rel(f)}:${i + 1}`);
      for (const m of line.matchAll(tplRe)) {
        const head = m[1];
        if (head.length >= 4 && head.includes('.') && key.startsWith(head) && key !== head) dyn.push(`${rel(f)}:${i + 1}  \`${head}\${…}\``);
      }
    });
  }
  const css = walk(R('web')).filter((f) => f.endsWith('.css'));
  const last = key.split('.').pop();
  const cssHits = [];
  for (const f of css) read(f).split(/\r?\n/).forEach((line, i) => {
    if (new RegExp(`\\.${last.replace(/[^\w-]/g, '')}\\b`).test(line)) cssHits.push(`${rel(f)}:${i + 1}`);
  });
  const loc = locales.get(key) || { ja: [], en: [] };
  console.log('| where | count | places |');
  console.log('| --- | --- | --- |');
  console.log(`| literal use | ${lit.length} | ${lit.slice(0, 6).join(', ') || '-'} |`);
  console.log(`| dynamic use | ${dyn.length} | ${dyn.slice(0, 6).join(', ') || '-'} |`);
  console.log(`| ja text | ${loc.ja.length} | ${loc.ja.map((x) => `${x.at} ${x.text}`).join(' / ') || 'MISSING'} |`);
  console.log(`| en text | ${loc.en.length} | ${loc.en.map((x) => `${x.at} ${x.text}`).join(' / ') || 'MISSING'} |`);
  console.log(`| css .${last} | ${cssHits.length} | ${cssHits.slice(0, 4).join(', ') || '-'} |`);
  if (!loc.ja.length || !loc.en.length) problems++;
  if (!lit.length && !dyn.length) {
    problems++;
    console.log('\nNOT USED: no literal or dynamic use found in server/, web/js/, scripts/');
  }
}

// a temp data folder for anything that imports server/settings.js (it reads CRUNCH_DATA_DIR at import)
let tempData = null;
function cleanupTemp() {
  if (!tempData) return;
  try { fs.rmSync(tempData, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  tempData = null;
}
function useTempData() {
  if (!tempData) {
    const base = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
    tempData = fs.mkdtempSync(path.join(base, 'crunch-hint-data-'));
    process.env.CRUNCH_DATA_DIR = tempData;
    const onSig = (sig) => { cleanupTemp(); process.exit(sig === 'SIGINT' ? 130 : 143); };
    process.once('SIGINT', onSig);
    process.once('SIGTERM', onSig);
  }
  return tempData;
}

// ── --fixes ──
async function fixesReport(locales) {
  console.log('\n## KEY_FIX kinds (server/outcome.js keyFixOf) → tr.files.fix.<kind>\n');
  useTempData();
  const { keyFixOf } = await import(pathToFileURL(R('server', 'outcome.js')).href);
  const src = read(R('server', 'outcome.js'));
  const body = (/const KEY_FIX = \[([\s\S]*?)\n\];/.exec(src) || [])[1] || '';
  const kinds = [...body.matchAll(/^\s*\[\/(.+?)\/i?,\s*'(\w+)'/gm)].map((m) => ({ re: m[1], fix: m[2] }));
  kinds.push({ re: '(none of the above)', fix: keyFixOf('zz-not-a-key-file.json').fix });
  console.log('| kind | pattern | keyFixOf en (for the AI) | ja | en |');
  console.log('| --- | --- | --- | --- | --- |');
  for (const k of kinds) {
    const loc = locales.get(`tr.files.fix.${k.fix}`) || { ja: [], en: [] };
    const sample = k.re.replace(/\\/g, '').replace(/^\^/, '').replace(/\$$/, '').replace(/\(\[\^\/\]\+\)/, 'x').replace(/\(.*?\)/g, 'x');
    const res = k.re.startsWith('(none') ? keyFixOf('zz-not-a-key-file.json') : keyFixOf(sample);
    const en = res.en;
    const matchNote = res.fix === k.fix ? '' : ` [sample "${sample}" matched ${res.fix}]`;
    const ok = (a) => (a.length ? 'OK' : 'MISSING');
    if (!loc.ja.length || !loc.en.length) problems++;
    console.log(`| ${k.fix} | \`${k.re}\` | ${String(en).slice(0, 80)}${matchNote} | ${ok(loc.ja)} | ${ok(loc.en)} |`);
  }
  // keys written in the locales with no KEY_FIX kind
  const extra = [...locales.keys()].filter((k) => k.startsWith('tr.files.fix.') && !kinds.some((x) => `tr.files.fix.${x.fix}` === k));
  if (extra.length) console.log(`\nIN LOCALES ONLY (no KEY_FIX kind): ${extra.join(', ')}`);
}

// ── --check ──
function checkReport() {
  console.log('\n## node --check and i18n-check\n');
  const files = ['server/outcome.js', 'server/approvals.js', 'web/js/transcript.js', 'web/js/locales/misc.js', 'scripts/lib/outcome-checks.mjs'];
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', R(f)], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) problems++;
    console.log(`${r.status === 0 ? 'ok  ' : 'FAIL'} node --check ${f}${r.status === 0 ? '' : `\n${(r.stderr || '').trim().split('\n').slice(0, 5).join('\n')}`}`);
  }
  const r = spawnSync(process.execPath, [R('scripts', 'i18n-check.js')], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) problems++;
  console.log(`${`${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-4).join('\n')}  (exit ${r.status})`);
}

// ── --unit ──
async function unitReport() {
  console.log('\n## outcomeUnitChecks (temp data folder)\n');
  const data = useTempData();
  const lines = [];
  const { outcomeUnitChecks, outcomeCheckStats } = await import(pathToFileURL(R('scripts', 'lib', 'outcome-checks.mjs')).href);
  const t0 = Date.now();
  try {
    await outcomeUnitChecks({ check: (ok, what) => lines.push({ ok, what: String(what) }) });
  } catch (err) {
    problems++;
    console.log(`CRASH ${(err && err.stack) || err}`.split('\n').slice(0, 6).join('\n'));
  }
  const failed = lines.filter((l) => !l.ok);
  for (const l of failed) console.log(`FAIL ${l.what.slice(0, 300)}`);
  const hint = lines.filter((l) => /key file|cannot be put back|names what the user|put back without asking/.test(l.what));
  if (hint.length) {
    console.log('\n| hint check | result |\n| --- | --- |');
    for (const l of hint) console.log(`| ${l.what.replace(/\|/g, '/').slice(0, 140)} | ${l.ok ? 'ok' : 'FAIL'} |`);
  }
  problems += failed.length;
  console.log(`\n${lines.length - failed.length}/${lines.length} passed, ${failed.length} failed, ${Math.round((Date.now() - t0) / 1000)} s (stats: ${outcomeCheckStats.checks} checks)`);
  console.log(`temp data folder: ${data} (removed at the end)`);
}

const locales = localeTable();
try {
  for (const k of opt.keys) keyReport(k, locales);
  if (opt.fixes) await fixesReport(locales);
  if (opt.check) checkReport();
  if (opt.unit) await unitReport();
} finally {
  cleanupTemp();
}
console.log(`\n${problems ? `PROBLEMS: ${problems}` : 'no problems found'}`);
process.exit(problems ? 1 : 0);
