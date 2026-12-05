// A release of Crunch Code (docs/website.md, "Crunch Code のリリース"). It writes three files and prints the git
// commands to run next. It never commits, tags or pushes.
//
//   node scripts/release.mjs <version> --ja "<line>" [--ja "<line>" …] --en "<line>" [--en "<line>" …]
//                            [--url <https://…>] [--date YYYY-MM-DD] [--dry-run] [--root <folder>]
//
//  1. package.json: "version"
//  2. site/latest.json: what every Crunch Code server reads once a day (server/update.js): the version, the date,
//     what changed (the --ja and --en lines, one item each) and the release notes' URL (default: the site's
//     changelog). The site publishes it from main (Cloudflare Pages): servers see the new version within a day
//  3. site/changelog.json: "Crunch Code vX.Y.Z is out" on the date (scripts/site-changelog.mjs addAppRelease; the
//     same version again replaces its line)
//  4. prints: the files to commit, the tag and push commands, and the GitHub Release notes and command
// <version>: 1.2.3 or 1.2.3-beta.1, not older than package.json's (the same version again rewrites the files, for
// a fix in the lines). --date: default today on this computer. --dry-run: shows what it would write, writes
// nothing. --root: another copy of the repository (tests).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanVersion, compareVersions } from '../server/update.js';
import { addAppRelease } from './site-changelog.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_URL = 'https://crunchcode.app';

function usage(msg) {
  if (msg) console.error(`release: ${msg}`);
  console.error('usage: node scripts/release.mjs <version> --ja "<line>" --en "<line>" [--url <https://…>] [--date YYYY-MM-DD] [--dry-run] [--root <folder>]');
  process.exit(2);
}

const args = process.argv.slice(2);
const o = { version: null, ja: [], en: [], url: `${SITE_URL}/changelog`, date: null, dry: false, root: HERE };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = () => {
    if (args[i + 1] == null) usage(`${a} needs a value`);
    return args[++i];
  };
  if (a === '--ja') o.ja.push(take().trim());
  else if (a === '--en') o.en.push(take().trim());
  else if (a === '--url') o.url = take();
  else if (a === '--date') o.date = take();
  else if (a === '--root') o.root = path.resolve(take());
  else if (a === '--dry-run') o.dry = true;
  else if (!a.startsWith('--') && !o.version) o.version = a;
  else usage(`unknown argument: ${a}`);
}
const version = cleanVersion(o.version);
if (!version) usage('give the version: 1.2.3 or 1.2.3-beta.1');
if (!o.ja.filter(Boolean).length || !o.en.filter(Boolean).length) usage('give what changed, at least one --ja and one --en line');
if (!/^https:\/\/[^\s"'<>]{1,300}$/.test(o.url)) usage('--url must be an https URL');
const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const date = o.date || local;
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) usage('--date wants YYYY-MM-DD');

const pkgFile = path.join(o.root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const was = cleanVersion(pkg.version);
if (was && compareVersions(version, was) < 0) usage(`${version} is older than package.json's ${was}`);

const latestFile = path.join(o.root, 'site', 'latest.json');
const latest = { version, date, notes: { ja: o.ja.filter(Boolean), en: o.en.filter(Boolean) }, url: o.url };
const changelogFile = path.join(o.root, 'site', 'changelog.json');
const rel = (f) => path.relative(o.root, f).replace(/\\/g, '/');

if (o.dry) {
  console.log(`(dry run: nothing is written)`);
  console.log(`${rel(pkgFile)}: version ${was || '?'} → ${version}`);
  console.log(`${rel(latestFile)}:\n${JSON.stringify(latest, null, 2)}`);
  console.log(`${rel(changelogFile)} ${date}: Crunch Code v${version} を公開した / Crunch Code v${version} is out`);
} else {
  pkg.version = version;
  fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`${rel(pkgFile)}: version ${was || '?'} → ${version}`);
  fs.writeFileSync(latestFile, `${JSON.stringify(latest, null, 2)}\n`);
  console.log(`${rel(latestFile)}: v${version} · ${date} · ${latest.notes.ja.length} + ${latest.notes.en.length} lines · ${o.url}`);
  const { item } = addAppRelease(version, { date, file: changelogFile });
  console.log(`${rel(changelogFile)} ${date}: ${item.ja} / ${item.en}`);
}
const tag = `v${version}`;
console.log('');
console.log('next (this script does not run them):');
console.log(`  1. look at the changes and commit them: git add ${rel(pkgFile)} ${rel(latestFile)} ${rel(changelogFile)}`);
console.log(`  2. git tag -a ${tag} -m "Crunch Code ${tag}"`);
console.log('  3. git push origin main');
console.log(`     git push origin ${tag}`);
console.log('  4. save the Markdown below in release-notes.md outside the repository, then create the app release:');
console.log(`     gh release create ${tag} --verify-tag --notes-file "<path-to-release-notes.md>"`);
console.log(`  the site publishes site/latest.json from main: every Crunch Code server that checks sees ${tag} within a day`);
console.log('\nRelease notes (the Japanese and English notes from site/latest.json):\n');
console.log(['## 日本語', ...latest.notes.ja.map((line) => `- ${line}`), '', '## English', ...latest.notes.en.map((line) => `- ${line}`)].join('\n'));
