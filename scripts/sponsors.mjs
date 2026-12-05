// GitHub Sponsors → web/sponsors.json: the names Crunch Code shows (OPTIONS → CREDITS, ARENA monsters; web/js/
// sponsors.js). For the maintainer, run by hand before a release (docs/website.md "支援"):
//   node scripts/sponsors.mjs                    read today's sponsorships with gh, write web/sponsors.json
//   node scripts/sponsors.mjs --dry-run          print what it would write, write nothing
//   node scripts/sponsors.mjs --exclude <login>  never list this person: the hash of the login goes into "exclude"
//                                                (the name itself is never written), and the name leaves the lists
//   node scripts/sponsors.mjs --include <login>  take the person out of "exclude" (listed again by the next run)
//   for tests: --from <answer.json> (gh's answers from a file: one answer or an array of pages, no gh at all),
//              --gh <path> (the gh to run; a .js / .mjs file runs with node), --out <file> (instead of web/sponsors.json)
// Rules:
//   - public sponsorships only: private ones are not asked for (includePrivate: false), and each answer's
//     privacyLevel must say PUBLIC. Reading privacyLevel needs the token scope read:user; without it gh answers
//     with an error, nothing is written, and the script says to run `gh auth refresh -s read:user` first
//   - monthly only (a one-time payment is not listed); the tier's monthly dollars decide: credits from $10 (Guild
//     Member), arena from $25 (Guild Master). A custom amount counts as the highest plan at or below it
//   - only GitHub logins are written (letters, digits, single hyphens, up to 39), sorted, each once; amounts are not
//   - a login whose hash is in "exclude" is never written
// It prints counts and the names it writes, never the name of a private sponsor. The file changes only when a list
// or "exclude" changes (then "updated" is today's date).
// Exit: 0 written or nothing to change, 1 gh failed or its answer is not as expected, 2 wrong options, 3 the token
// lacks read:user.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const CREDITS_FROM = 10;
export const ARENA_FROM = 25;
const ABOUT = 'GitHub Sponsors shown in Crunch Code, made by scripts/sponsors.mjs from public monthly sponsorships only. credits: $10 a month and up (OPTIONS → CREDITS). arena: $25 a month and up (names on ARENA monsters). exclude: sha256 of the lowercase login of each person who asked not to be listed (their names are not written). The app reads this file from its own server and never asks GitHub.';
export const QUERY = `query($cursor: String) {
  viewer {
    sponsorshipsAsMaintainer(first: 100, after: $cursor, activeOnly: true, includePrivate: false) {
      pageInfo { hasNextPage endCursor }
      nodes {
        privacyLevel
        isOneTimePayment
        tier { monthlyPriceInDollars isOneTime isCustomAmount }
        sponsorEntity { ... on User { login } ... on Organization { login } }
      }
    }
  }
}`;
export const SCOPE_HELP = 'The gh token cannot read whether a sponsorship is public (privacyLevel needs the scope read:user). Run `gh auth refresh -s read:user` first, then run this again. Nothing was written.';

export const hashLogin = (login) => crypto.createHash('sha256').update(String(login).toLowerCase()).digest('hex');
const sortNames = (a) => [...new Set(a)].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase()) || x.localeCompare(y));

// the sponsorships (GraphQL nodes) → { credits, arena, counts }; throws when a node has no privacyLevel (the answer
// is not what this script asked for: it does not guess)
export function classify(nodes, exclude = []) {
  const ex = new Set(exclude);
  const counts = { public: 0, private: 0, oneTime: 0, under: 0, excluded: 0, notLogin: 0 };
  const credits = [];
  const arena = [];
  for (const n of nodes || []) {
    if (!n || typeof n.privacyLevel !== 'string') throw new Error('a sponsorship came without privacyLevel');
    if (n.privacyLevel !== 'PUBLIC') {
      counts.private++;
      continue;
    }
    if (n.isOneTimePayment || (n.tier && n.tier.isOneTime)) {
      counts.oneTime++;
      continue;
    }
    const login = String((n.sponsorEntity && n.sponsorEntity.login) || '');
    if (!LOGIN.test(login)) {
      counts.notLogin++;
      continue;
    }
    if (ex.has(hashLogin(login))) {
      counts.excluded++;
      continue;
    }
    counts.public++;
    const dollars = Number(n.tier && n.tier.monthlyPriceInDollars) || 0;
    if (dollars < CREDITS_FROM) counts.under++;
    if (dollars >= CREDITS_FROM) credits.push(login);
    if (dollars >= ARENA_FROM) arena.push(login);
  }
  return { credits: sortNames(credits), arena: sortNames(arena), counts };
}

function parseArgs(argv) {
  const o = { dryRun: false, exclude: null, include: null, from: null, gh: 'gh', out: path.join(ROOT, 'web', 'sponsors.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(`${a} wants a value`);
      return v;
    };
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--exclude') o.exclude = take();
    else if (a === '--include') o.include = take();
    else if (a === '--from') o.from = path.resolve(take());
    else if (a === '--gh') o.gh = take();
    else if (a === '--out') o.out = path.resolve(take());
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

function readList(file) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`${file} is not JSON (${err.message})`);
  }
  const list = (k) => (Array.isArray(raw[k]) ? raw[k].map(String) : []);
  return { updated: raw.updated || null, credits: list('credits'), arena: list('arena'), exclude: list('exclude').filter((h) => /^[0-9a-f]{64}$/.test(h)) };
}

function writeList(file, next, prev, dryRun) {
  const same = ['credits', 'arena', 'exclude'].every((k) => JSON.stringify(next[k]) === JSON.stringify(prev[k]));
  if (same) {
    console.log(`no change: ${path.relative(ROOT, file) || file} stays as it is`);
    return;
  }
  const d = new Date();
  const updated = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const body = `${JSON.stringify({ about: ABOUT, updated, credits: next.credits, arena: next.arena, exclude: next.exclude }, null, 2)}\n`;
  if (dryRun) {
    console.log(`would write ${file}:\n${body}`);
    return;
  }
  fs.writeFileSync(file, body);
  console.log(`wrote ${path.relative(ROOT, file) || file}`);
}

// gh's answers, page by page (or the --from file's)
function readSponsorships(o) {
  if (o.from) {
    const raw = JSON.parse(fs.readFileSync(o.from, 'utf8'));
    return (Array.isArray(raw) ? raw : [raw]).flatMap((page) => nodesOf(page));
  }
  const nodes = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const args = ['api', 'graphql', '-f', `query=${QUERY}`, ...(cursor ? ['-f', `cursor=${cursor}`] : [])];
    const [cmd, cmdArgs] = /\.m?js$/i.test(o.gh) ? [process.execPath, [o.gh, ...args]] : [o.gh, args];
    let out;
    try {
      out = execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
    } catch (err) {
      const said = `${err.stderr || ''}${err.stdout || ''}`;
      if (/read:user|required scopes|scope/i.test(said)) {
        const e = new Error(SCOPE_HELP);
        e.code = 'SCOPE';
        throw e;
      }
      throw new Error(`gh failed: ${err.code === 'ENOENT' ? 'gh is not installed' : said.split('\n').find((l) => l.trim()) || err.message}`);
    }
    const answer = JSON.parse(out);
    nodes.push(...nodesOf(answer));
    const info = answer.data.viewer.sponsorshipsAsMaintainer.pageInfo || {};
    if (!info.hasNextPage) return nodes;
    cursor = info.endCursor;
  }
  throw new Error('more than 50 pages of sponsorships: stopped');
}

function nodesOf(answer) {
  if (answer && Array.isArray(answer.errors) && answer.errors.length) {
    const said = answer.errors.map((e) => e.message || '').join(' ');
    if (/read:user|required scopes|scope/i.test(said)) {
      const e = new Error(SCOPE_HELP);
      e.code = 'SCOPE';
      throw e;
    }
    throw new Error(`GitHub answered with an error: ${said}`);
  }
  const s = answer && answer.data && answer.data.viewer && answer.data.viewer.sponsorshipsAsMaintainer;
  if (!s || !Array.isArray(s.nodes)) throw new Error('the answer has no sponsorshipsAsMaintainer.nodes');
  return s.nodes;
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.log(`${err.message} (node scripts/sponsors.mjs --help)`);
    process.exit(2);
  }
  if (o.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''));
    process.exit(0);
  }
  let prev;
  try {
    prev = readList(o.out);
  } catch (err) {
    console.log(err.message);
    process.exit(1);
  }
  // --exclude / --include: the hash list only, no gh
  if (o.exclude || o.include) {
    const login = String(o.exclude || o.include).trim();
    if (!LOGIN.test(login)) {
      console.log(`"${login}" is not a GitHub login`);
      process.exit(2);
    }
    const h = hashLogin(login);
    const lower = login.toLowerCase();
    const next = o.exclude
      ? { credits: prev.credits.filter((n) => n.toLowerCase() !== lower), arena: prev.arena.filter((n) => n.toLowerCase() !== lower), exclude: [...new Set([...prev.exclude, h])].sort() }
      : { credits: prev.credits, arena: prev.arena, exclude: prev.exclude.filter((x) => x !== h) };
    console.log(o.exclude ? `excluded ${login}: never listed (its hash is kept, not the name)` : `${login} is no longer excluded: the next run lists it if it sponsors in public`);
    writeList(o.out, next, prev, o.dryRun);
    process.exit(0);
  }
  let nodes;
  try {
    nodes = readSponsorships(o);
  } catch (err) {
    console.log(err.message);
    process.exit(err.code === 'SCOPE' ? 3 : 1);
  }
  let r;
  try {
    r = classify(nodes, prev.exclude);
  } catch (err) {
    console.log(`${err.message}: nothing was written`);
    process.exit(1);
  }
  const c = r.counts;
  console.log(`public monthly sponsorships: ${c.public} (under $${CREDITS_FROM}: ${c.under}) · left out: private ${c.private}, one-time ${c.oneTime}, excluded ${c.excluded}, not a login ${c.notLogin}`);
  console.log(`credits ($${CREDITS_FROM}+): ${r.credits.join(', ') || '(none)'}`);
  console.log(`arena ($${ARENA_FROM}+): ${r.arena.join(', ') || '(none)'}`);
  writeList(o.out, { credits: r.credits, arena: r.arena, exclude: prev.exclude }, prev, o.dryRun);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
