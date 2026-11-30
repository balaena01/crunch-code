// The website's changelog (site/changelog.json) without the busywork.
//
//   node scripts/site-changelog.mjs release <tag>   add the line for a kernel release, in both languages, on the
//                                                    tag's date (kernel-release.mjs pin does this by itself)
//   node scripts/site-changelog.mjs commits         the commit subjects since the newest day in the changelog,
//                                                    to write the other lines from (nothing is changed)
//
// Lines a person writes stay as they are; the release line is recognised by its "release" field, so running
// this again for the same tag replaces it instead of adding a second one.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'site', 'changelog.json');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const today = () => new Date().toISOString().slice(0, 10);

function readDays() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return [];
  }
}

// how many headline theorems the kernel's audit checks
function theoremCount() {
  try {
    const audit = fs.readFileSync(path.join(ROOT, 'kernel', 'Kernel', 'Audit.lean'), 'utf8');
    return (audit.match(/#print axioms /g) || []).length;
  } catch {
    return 0;
  }
}

export function addRelease(tag) {
  let date = today();
  try {
    date = git('log', '-1', '--format=%ad', '--date=short', tag) || date;
  } catch {
    /* the tag is not here yet: today */
  }
  const version = tag.replace(/^kernel-v/, 'v');
  const n = theoremCount();
  const item = {
    type: 'kernel',
    release: tag,
    ja: n ? `カーネル ${version} を公開した。証明済みの定理は ${n} 個` : `カーネル ${version} を公開した`,
    en: n ? `Kernel ${version} is out, with ${n} proved theorems` : `Kernel ${version} is out`,
  };
  const days = readDays();
  let day = days.find((d) => d.date === date);
  if (!day) {
    day = { date, tag: null, items: [] };
    days.push(day);
    days.sort((a, b) => (a.date < b.date ? 1 : -1));
  }
  if (!day.tag) day.tag = tag;
  const at = day.items.findIndex((i) => i.release === tag);
  if (at >= 0) day.items[at] = item;
  else day.items.unshift(item);
  fs.writeFileSync(FILE, `${JSON.stringify(days, null, 2)}\n`);
  return { date, item };
}

function commits() {
  const days = readDays();
  const since = days.length ? days[0].date : '2026-01-01';
  const out = git('log', `--since=${since} 00:00`, '--date=short', '--format=%ad %s');
  if (!out) {
    console.log(`no commits since ${since}`);
    return;
  }
  let last = '';
  for (const line of out.split('\n')) {
    const [d, ...rest] = line.split(' ');
    if (d !== last) {
      console.log(`\n${d}`);
      last = d;
    }
    console.log(`  - ${rest.join(' ')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'release' && arg) {
    const { date, item } = addRelease(arg);
    console.log(`site/changelog.json ${date}: ${item.ja} / ${item.en}`);
  } else if (cmd === 'commits') {
    commits();
  } else {
    console.error('usage: site-changelog.mjs release <tag> | commits');
    process.exit(2);
  }
}
