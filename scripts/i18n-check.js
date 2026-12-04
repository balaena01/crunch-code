// UI language checks:
//   - every locale namespace has the same keys in ja and en, with no empty values
//   - no key is defined in two namespaces, and keys carry their namespace's prefix
//   - every t('key') / data-i18n="key" used in web/ exists
//   - no Japanese text is left in browser code outside the locale files (comments are fine;
//     a line marked "i18n-ok" holds decoration glyphs, not text)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = path.join(ROOT, 'web', 'js', 'locales');
// namespace file → allowed key prefixes
const PREFIX = {
  'settings.js': ['opt.'],
  'main.js': ['main.'],
  'html.js': ['html.'],
  'sessions.js': ['ses.'],
  'newsession.js': ['ns.'],
  'grimoire.js': ['gm.'],
  'misc.js': ['tr.', 'eco.', 'att.', 'arena.', 'common.'],
  'server.js': ['srv.'],
  'party.js': ['party.', 'orch.'],
  'guild.js': ['guild.'],
  'studio.js': ['studio.'],
  'usage.js': ['usage.'],
  'rules.js': ['rules.'],
  'skills.js': ['skills.', 'guild.tab.skills'],
  'casino.js': ['casino.'],
  'question.js': ['ask.'],
  'gmaster.js': ['gmaster.'],
  'setup.js': ['setup.'],
  'restart.js': ['restart.'],
  'update.js': ['update.'],
};
const JA = /[぀-ヿ一-鿿]/;
const problems = [];
const all = new Map();

for (const f of fs.readdirSync(LOCALES).filter((x) => x.endsWith('.js'))) {
  const mod = (await import(pathToFileURL(path.join(LOCALES, f)).href)).default || {};
  const ja = mod.ja || {};
  const en = mod.en || {};
  for (const k of Object.keys(ja)) if (!(k in en)) problems.push(`${f}: "${k}" has no English`);
  for (const k of Object.keys(en)) if (!(k in ja)) problems.push(`${f}: "${k}" has no Japanese`);
  for (const [id, d] of [['ja', ja], ['en', en]]) {
    for (const [k, v] of Object.entries(d)) {
      if (v === '' || v == null) problems.push(`${f}: "${k}" is empty in ${id}`);
      if (id === 'en' && typeof v === 'string' && JA.test(v.replace(/日本語/g, ''))) problems.push(`${f}: "${k}" English text contains Japanese`);
    }
  }
  const allowed = PREFIX[f];
  for (const k of Object.keys(ja)) {
    if (allowed && !allowed.some((p) => k.startsWith(p))) problems.push(`${f}: "${k}" should start with ${allowed.join(' or ')}`);
    if (all.has(k)) problems.push(`"${k}" is defined in both ${all.get(k)} and ${f}`);
    all.set(k, f);
  }
}

const used = [];
const webJs = path.join(ROOT, 'web', 'js');
for (const f of fs.readdirSync(webJs).filter((x) => x.endsWith('.js'))) {
  if (f === 'i18n.js') continue; // its comments show example keys
  const src = fs.readFileSync(path.join(webJs, f), 'utf8');
  for (const m of src.matchAll(/\bt\(\s*(['"`])([a-z]+\.[\w.-]+)\1/g)) used.push([f, m[2]]);
  // (\r\n too: a checkout with core.autocrlf=true, such as a RAID worktree or a merged file, has CRLF line ends,
  // and "//.*$" would not reach past the \r)
  src.split(/\r?\n/).forEach((line, i) => {
    if (line.includes('i18n-ok')) return; // decoration glyphs, not text
    const code = line.replace(/\/\/.*$/, '').trim();
    if (!code || code.startsWith('*') || code.startsWith('/*')) return;
    if (JA.test(code)) problems.push(`web/js/${f}:${i + 1} still has Japanese text: ${code.slice(0, 90)}`);
  });
}
// CSS can print text too (content: "…"); that has to come from the page, e.g. attr(data-x)
fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8').split(/\r?\n/).forEach((line, i) => {
  const m = line.match(/content:\s*([^;}]*)/);
  if (m && JA.test(m[1])) problems.push(`web/style.css:${i + 1} prints Japanese text: ${m[1].trim().slice(0, 60)}`);
});
const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
for (const m of html.matchAll(/data-i18n(?:-html|-title|-placeholder|-aria-label)?="([^"]+)"/g)) used.push(['index.html', m[1]]);
for (const [f, k] of used) if (!all.has(k)) problems.push(`${f}: t('${k}') is not in any locale file`);

if (problems.length) {
  console.log(`FAIL i18n (${problems.length})\n  ${problems.slice(0, 80).join('\n  ')}${problems.length > 80 ? `\n  … ${problems.length - 80} more` : ''}`);
  process.exit(1);
}
console.log(`ok   i18n: ${all.size} keys × 2 languages, ${used.length} uses`);
