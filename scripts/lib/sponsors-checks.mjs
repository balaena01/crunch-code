// scripts/sponsors.mjs (GitHub Sponsors → web/sponsors.json) without GitHub: classify() on made-up sponsorships, and
// the script itself with a fake gh written to a temp folder (it answers from a JSON file, or fails the way gh does
// when the token lacks read:user). Also the shipped web/sponsors.json: JSON, the three lists, logins only.
// Called from scripts/server-test.js; check(ok, message) is its check.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classify, hashLogin, SCOPE_HELP } from '../sponsors.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'sponsors.mjs');
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const FAKE_GH = `// a stand-in for gh (scripts/lib/sponsors-checks.mjs): FAKE_GH_MODE ok | scope | fail; FAKE_GH_ANSWER: the answers
import fs from 'node:fs';
const mode = process.env.FAKE_GH_MODE || 'ok';
const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n');
if (args[0] !== 'api' || args[1] !== 'graphql') { process.stderr.write('fake gh: only api graphql\\n'); process.exit(1); }
if (mode === 'scope') { process.stderr.write("GraphQL: Your token has not been granted the required scopes to execute this query. The 'privacyLevel' field requires one of the following scopes: ['read:user'], but your token has only been granted the: ['gist', 'repo'] scopes.\\n"); process.exit(1); }
if (mode === 'fail') { process.stderr.write('HTTP 502: Bad Gateway (https://api.github.com/graphql)\\n'); process.exit(1); }
const pages = JSON.parse(fs.readFileSync(process.env.FAKE_GH_ANSWER, 'utf8'));
const cursor = (args.find((a) => a.startsWith('cursor=')) || 'cursor=0').slice(7);
process.stdout.write(JSON.stringify(pages[Number(cursor)] || pages[0]));
`;

const node = (login, dollars, extra = {}) => ({ privacyLevel: 'PUBLIC', isOneTimePayment: false, tier: { monthlyPriceInDollars: dollars, isOneTime: false, isCustomAmount: false }, sponsorEntity: { login }, ...extra });
const page = (nodes, next = null) => ({ data: { viewer: { sponsorshipsAsMaintainer: { pageInfo: { hasNextPage: next != null, endCursor: next }, nodes } } } });

export function sponsorsChecks({ check }) {
  // classify: the plans, privacy, one-time payments, logins, exclusion
  const nodes = [
    node('adv5', 5),
    node('member10', 10),
    node('custom12', 12, { tier: { monthlyPriceInDollars: 12, isOneTime: false, isCustomAmount: true } }),
    node('just24', 24),
    node('Master25', 25),
    node('legend100', 100),
    node('corp-org', 500),
    node('secret25', 25, { privacyLevel: 'PRIVATE' }),
    node('once50', 50, { isOneTimePayment: true }),
    node('<img src=x onerror=alert(1)>', 25),
    node('asked-out', 25),
    node('member10', 10),
  ];
  const r = classify(nodes, [hashLogin('Asked-Out')]);
  check(JSON.stringify(r.credits) === JSON.stringify(['corp-org', 'custom12', 'just24', 'legend100', 'Master25', 'member10']), `sponsors: credits are the public monthly $10+ logins, each once, sorted (${r.credits.join(',')})`);
  check(JSON.stringify(r.arena) === JSON.stringify(['corp-org', 'legend100', 'Master25']), `sponsors: arena is $25+ only; $24 and custom $12 stay credits (${r.arena.join(',')})`);
  check(r.counts.private === 1 && r.counts.oneTime === 1 && r.counts.notLogin === 1 && r.counts.excluded === 1 && r.counts.under === 1, `sponsors: private, one-time, not-a-login, excluded and under-$10 are counted and left out (${JSON.stringify(r.counts)})`);
  let threw = null;
  try {
    classify([{ isOneTimePayment: false, tier: { monthlyPriceInDollars: 25 }, sponsorEntity: { login: 'noprivacy' } }]);
  } catch (err) {
    threw = err.message;
  }
  check(/privacyLevel/.test(threw || ''), `sponsors: a sponsorship without privacyLevel stops classify (no guessing) (${threw})`);

  // the script with a fake gh, in a temp folder
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-sponsors-'));
  try {
    const gh = path.join(dir, 'fake-gh.mjs');
    fs.writeFileSync(gh, FAKE_GH);
    const out = path.join(dir, 'sponsors.json');
    const answer = path.join(dir, 'answer.json');
    const log = path.join(dir, 'gh.log');
    // two pages: the script follows endCursor
    fs.writeFileSync(answer, JSON.stringify([page([node('alice', 25), node('hidden-one', 30, { privacyLevel: 'PRIVATE' })], '1'), page([node('bob', 10), node('carol', 5)])]));
    const run = (args, mode = 'ok') => {
      try {
        return { code: 0, out: execFileSync(process.execPath, [SCRIPT, '--gh', gh, '--out', out, ...args], { encoding: 'utf8', env: { ...process.env, FAKE_GH_MODE: mode, FAKE_GH_ANSWER: answer, FAKE_GH_LOG: log } }) };
      } catch (err) {
        return { code: err.status, out: `${err.stdout || ''}${err.stderr || ''}` };
      }
    };
    const read = () => (fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null);

    let r1 = run([], 'scope');
    check(r1.code === 3 && r1.out.includes('gh auth refresh -s read:user') && r1.out.includes(SCOPE_HELP) && read() === null, `sponsors script: without read:user it says "gh auth refresh -s read:user", exits 3 and writes nothing (exit ${r1.code})`);
    r1 = run([], 'fail');
    check(r1.code === 1 && read() === null, `sponsors script: another gh error exits 1 and writes nothing (exit ${r1.code})`);

    fs.rmSync(log, { force: true }); // count only the calls of the next run
    r1 = run([]);
    const f1 = read();
    const j1 = f1 ? JSON.parse(f1) : {};
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    check(r1.code === 0 && JSON.stringify(j1.credits) === '["alice","bob"]' && JSON.stringify(j1.arena) === '["alice"]' && Array.isArray(j1.exclude) && /^\d{4}-\d\d-\d\d$/.test(j1.updated || ''), `sponsors script: two pages read, credits alice+bob, arena alice, a date (exit ${r1.code}, ${f1 && f1.slice(0, 200)})`);
    check(f1 && !f1.includes('hidden-one') && !r1.out.includes('hidden-one') && !f1.includes('carol'), 'sponsors script: a private sponsor is neither written nor printed; under $10 is not written');
    check(calls.length === 2 && calls.every((a) => a.some((x) => x.startsWith('query=') && /includePrivate: false/.test(x) && /privacyLevel/.test(x))) && calls[1].includes('cursor=1'), `sponsors script: gh is asked for public sponsorships with privacyLevel, the second page by its cursor (${calls.length} calls)`);

    const before = read();
    r1 = run([]);
    check(r1.code === 0 && /no change/.test(r1.out) && read() === before, 'sponsors script: the same sponsors again leave the file as it is (no new date)');

    r1 = run(['--exclude', 'Alice']);
    const j2 = JSON.parse(read());
    check(r1.code === 0 && JSON.stringify(j2.credits) === '["bob"]' && JSON.stringify(j2.arena) === '[]' && j2.exclude.includes(hashLogin('alice')) && !read().toLowerCase().includes('alice'), 'sponsors script: --exclude takes the name out of both lists and keeps only its hash');
    r1 = run([]);
    check(r1.code === 0 && !read().toLowerCase().includes('alice') && /excluded 1/.test(r1.out), `sponsors script: an excluded person who still sponsors is not listed again (${r1.out.split('\n')[0]})`);
    r1 = run(['--include', 'alice']);
    check(r1.code === 0 && !JSON.parse(read()).exclude.length, 'sponsors script: --include removes the hash');
    r1 = run(['--exclude', '<b>x</b>']);
    check(r1.code === 2, `sponsors script: --exclude with something that is not a login exits 2 (exit ${r1.code})`);

    // a node without privacyLevel (another query, an API change): nothing is written
    const kept = read();
    fs.writeFileSync(answer, JSON.stringify([page([{ isOneTimePayment: false, tier: { monthlyPriceInDollars: 25 }, sponsorEntity: { login: 'dave' } }])]));
    r1 = run([]);
    check(r1.code === 1 && read() === kept, `sponsors script: an answer without privacyLevel exits 1 and changes nothing (exit ${r1.code})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // the shipped list
  let shipped = null;
  try {
    shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'sponsors.json'), 'utf8'));
  } catch {
    shipped = null;
  }
  const ok = shipped && ['credits', 'arena', 'exclude'].every((k) => Array.isArray(shipped[k])) && [...shipped.credits, ...shipped.arena].every((n) => LOGIN.test(n)) && shipped.arena.every((n) => shipped.credits.includes(n)) && shipped.exclude.every((h) => /^[0-9a-f]{64}$/.test(h));
  check(!!ok, 'web/sponsors.json: JSON with credits, arena and exclude; logins only; every arena name is in credits; exclude holds hashes');
}
