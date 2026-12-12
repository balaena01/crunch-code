// GameMaster's judgement, measured (docs/internal/gm-always-on.md 6): whether it tells the user too much, and whether
// what it reports matches what happened. No model is asked; host.js gives the facts.
//   groupOf(x)               a notice (an inbox event, or a LOG notice of noticeView) as the review counts it: end.ok,
//                            end.error, ci.success, ci.fail, party, held, boss, timer, deferred, skill
//   REACT_MS                 what GameMaster told (a woken turn's message, a phone message) counts as answered when the
//                            user writes to it or answers a card in its chat within this long (server/gm/notify.js
//                            GmOutbox.react)
//   RATES                    the user's buttons on a woken turn that told something (web/js/gm-cards.js): useful | noisy,
//                            for RATE_DAYS (server/gm/notify.js GmOutbox.rate)
//   reviewRows(days, …)      the counts of the last `span` days by kind, from the outbox's days (GmOutbox.days)
//   weekSummary(days, …)     the same and the totals, for its menu ("what it told you, 7 days")
//   proposal(rows, …)        the kinds the weekly card proposes to keep for later (digest), among those woken for now at
//                            the user's level and only DIGESTABLE kinds (an answer the user owes — boss, deferred —, a
//                            timer someone set and a skill candidate are never proposed). In REVIEW_DAYS days:
//                              - "useful" pressed at least once and at least as often as "noisy": not proposed
//                              - else "noisy" pressed REVIEW_NOISY times or more: proposed, whatever the counts below
//                              - else woken for at least REVIEW_MIN_WOKE times and answered within REACT_MS at most
//                                REVIEW_MAX_SHARE of them: proposed
//   claimsOf(text)           what a report says: "#12 passed / is done" (sessions), "tests passed" on such a line, commit
//                            hashes on a line that says commit. Not a line that also says a failure or "not", nor a
//                            line about what was said ("I wrote …", a quoted check): a correction is not checked again
//   checkClaims(claims, f)   those against the facts host.js gathered → { claims, unverified, mismatches }
//   commitKnown(dirs, sha)   is the commit in one of these git folders (git cat-file, execFile: no shell)
import { execFile } from 'node:child_process';

export const REACT_MS = 30 * 60000;
export const REVIEW_EVERY = 7 * 86400000; // the weekly card: once a week at most
export const REVIEW_DAYS = 14; // the records it is decided on: the last two weeks
export const REVIEW_MIN_WOKE = 5; // a kind is proposed only after this many wakes in those days
export const REVIEW_MAX_SHARE = 0.2; // … and when the user answered at most this share of them (1 in 5)
export const REVIEW_NOISY = 2; // "noisy" pressed this many times in those days: proposed whatever the counts
export const RATES = ['useful', 'noisy'];
export const RATE_DAYS = REVIEW_DAYS; // a woken turn can be rated this long (an older one counts in no review)
export const GROUPS = ['end.ok', 'end.error', 'ci.success', 'ci.fail', 'party', 'held', 'boss', 'timer', 'deferred', 'skill'];
export const DIGESTABLE = ['end.ok', 'end.error', 'ci.success', 'ci.fail', 'party', 'held'];
const MISMATCH_TYPES = new Set(['outcome', 'tests', 'commit']);

// x: an inbox event ({ kind, outcome, result }) or a LOG notice ({ k, sub }). → the group, or null
export function groupOf(x) {
  if (!x || typeof x !== 'object') return null;
  const k = x.k || x.kind;
  const sub = x.sub != null ? x.sub : k === 'end' ? x.outcome : k === 'ci' ? x.result : null;
  if (k === 'end') return sub === 'ok' ? 'end.ok' : 'end.error';
  if (k === 'ci') return sub === 'success' || sub === 'ok' ? 'ci.success' : 'ci.fail';
  return GROUPS.includes(k) ? k : null;
}

// a day in this PC's time: "2026-12-06"
export function dayKey(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// the day keys of the last `span` days up to `now` (today included)
function lastDays(now, span) {
  const out = [];
  const d = new Date(now);
  d.setHours(12, 0, 0, 0); // (noon: a day that is 23 or 25 hours long does not skip or repeat a key)
  for (let i = 0; i < span; i++) {
    out.push(dayKey(d.getTime()));
    d.setDate(d.getDate() - 1);
  }
  return out;
}

const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

// days: GmOutbox.days ({ "YYYY-MM-DD": { g: { group: [woke, told, reacted, useful, noisy] }, … } }; a row of version 2's
// first days has 3) → one row per group that was woken: { group, woke, told, quiet, reacted, useful, noisy }, the most
// woken first
export function reviewRows(days, { now = Date.now(), span = REVIEW_DAYS } = {}) {
  const sum = new Map();
  for (const key of lastDays(now, span)) {
    const g = days && days[key] && days[key].g;
    if (!g || typeof g !== 'object') continue;
    for (const [group, v] of Object.entries(g)) {
      if (!GROUPS.includes(group) || !Array.isArray(v)) continue;
      const r = sum.get(group) || { group, woke: 0, told: 0, reacted: 0, useful: 0, noisy: 0 };
      r.woke += num(v[0]);
      r.told += num(v[1]);
      r.reacted += num(v[2]);
      r.useful += num(v[3]);
      r.noisy += num(v[4]);
      sum.set(group, r);
    }
  }
  return [...sum.values()].map((r) => ({ ...r, quiet: Math.max(0, r.woke - r.told) })).sort((a, b) => b.woke - a.woke || GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}

// the totals of the last `span` days: { rows, told, reacted, quiet, phone, phoneReacted, useful, noisy, claims,
// unverified, mismatched }
export function weekSummary(days, { now = Date.now(), span = 7 } = {}) {
  const t = { told: 0, reacted: 0, quiet: 0, phone: 0, phoneReacted: 0, useful: 0, noisy: 0, claims: 0, unverified: 0, mismatched: 0 };
  for (const key of lastDays(now, span)) {
    const d = days && days[key];
    if (!d || typeof d !== 'object') continue;
    for (const k of Object.keys(t)) t[k] += num(d[k]);
  }
  return { span, rows: reviewRows(days, { now, span }), ...t };
}

// rows: reviewRows of REVIEW_DAYS; digest: the kinds the user already keeps for later; nowFor(group): GameMaster is woken
// for this kind now at the user's level (host.js, server/gm/notify.js noticeClass). → the rows proposed, each with why:
// noisy ("noisy" pressed REVIEW_NOISY times) | counts (woken often, rarely answered)
export function proposal(rows, { digest = [], nowFor = () => true } = {}) {
  const kept = new Set(Array.isArray(digest) ? digest : []);
  const why = (r) => {
    const useful = num(r.useful);
    const noisy = num(r.noisy);
    if (useful > 0 && useful >= noisy) return null;
    if (noisy >= REVIEW_NOISY) return 'noisy';
    return r.woke >= REVIEW_MIN_WOKE && r.reacted <= r.woke * REVIEW_MAX_SHARE ? 'counts' : null;
  };
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!DIGESTABLE.includes(r.group) || kept.has(r.group) || !nowFor(r.group)) continue;
    const w = why(r);
    if (w) out.push({ ...r, why: w });
  }
  return out;
}

// the kinds a user's list may hold (PATCH /api/gm { notify: { digest } }, the weekly card's answer): known, each once
export function cleanDigest(list) {
  if (!Array.isArray(list)) return undefined;
  const out = [];
  for (const x of list) if (DIGESTABLE.includes(x) && !out.includes(x)) out.push(x);
  return out;
}

// ── whether a report matches what happened ──
// Words, Japanese and English, on one line of GameMaster's message. A line that says both (a success and a failure word)
// is not taken: "the failed test now passes" must not count either way.
const SUCCESS_RE = /(通った|通りました|通過|成功|完了|終わった|終わりました|終えました|済みです|済んだ|パスした|パスしました|グリーン|\bpass(?:ed|es)?\b|\bsucceed(?:ed|s)?\b|\bsuccess(?:ful(?:ly)?)?\b|\bdone\b|\bfinished\b|\bcompleted?\b|\bgreen\b|✓|✅)/i;
const FAIL_RE = /(失敗|落ちた|落ちました|エラー|止まった|止まりました|通らな|通りませ|未完|\bfail(?:ed|s|ure|ing)?\b|\berrors?\b|\bbroken?\b|\bnot (?:yet )?(?:done|passed|finished)\b|✗|❌)/i;
const TESTS_RE = /(テスト|\btests?\b|\bspecs?\b|check\.js|server-test|i18n-check|gm-run|simulate\.js|\bsweep\b)/i;
const COMMIT_RE = /(コミット|\bcommit(?:ted|s)?\b)/i;
// a line about a commit that says it is not there, or a failure ("commit 1a2b3c4 was not found": a correction): its
// hash is no claim. Without this, a correction GameMaster makes after a check would be checked and told again
const NOT_RE = /(ません|見つから|存在しな|なかった|ではない|じゃない|\bnot\b|\bmissing\b|\bno such\b|\bnone\b)/i;
// "#12" — not an issue or a pull request number ("Issue #8", "PR #3")
const REF_RE = /(issue|pr|pull|課題)\s*$/i;
// a line about what was said ("I wrote #2 passed, but …", a quoted check): no claim of its own
const SAID_RE = /(と書い|と伝え|と言っ|と報告し|\bwrote\b|\bsaid\b|\btold\b|\breported\b)/i;
// non-commit IDs that may appear on a line mentioning a commit (deferred d…, CI watch c…, session 12-hex, TODO, Swarm, timer)
const NON_COMMIT_RE = /(?:deferred|遅延承認|承認待ち|todo|swarm|timer|タイマー|session|セッション|ci[\s_-]*watch|boss|card|カード|item)\s*(?:item\s*|id\s*)?(?:[:：(（\[`]\s*)*$/i;

// text: GameMaster's message. → { sessions: [{ n, tests, line }], commits: [{ sha, line }] }
export function claimsOf(text) {
  const sessions = [];
  const commits = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('```') || SAID_RE.test(line)) continue;
    const ok = SUCCESS_RE.test(line) && !FAIL_RE.test(line) && !NOT_RE.test(line);
    if (ok) {
      for (const m of line.matchAll(/#(\d{1,5})(?!\d)/g)) {
        if (REF_RE.test(line.slice(Math.max(0, m.index - 8), m.index))) continue;
        const n = Number(m[1]);
        if (n > 0 && !sessions.some((x) => x.n === n && x.line === line)) sessions.push({ n, tests: TESTS_RE.test(line), line: line.slice(0, 200) });
      }
    }
    if (COMMIT_RE.test(line) && !FAIL_RE.test(line) && !NOT_RE.test(line)) {
      for (const m of line.matchAll(/(?<![0-9a-z_-])([0-9a-f]{7,40})(?![0-9a-z_-])/gi)) {
        if (NON_COMMIT_RE.test(line.slice(Math.max(0, m.index - 28), m.index))) continue;
        const sha = m[1].toLowerCase();
        // (a hash has digits and letters: not a number, not a word like "facade")
        if (!/[0-9]/.test(sha) || !/[a-f]/.test(sha) || commits.some((x) => x.sha === sha)) continue;
        commits.push({ sha, line: line.slice(0, 200) });
      }
    }
  }
  return { sessions, commits };
}

// facts: { session(n) → { outcome: ok | error | aborted | null (no finished turn), tests: null (no test command ran) |
// true (the last test command went through) | false (it did not) } or null (no such session); commit(sha) → true (in
// a repository) | false (in none of the repositories looked at) | null (no repository to look in) }
// → { claims, unverified, mismatches: [{ type: outcome | tests | commit, n?, sha?, line }] }
export function checkClaims(claims, facts) {
  const out = { claims: 0, unverified: 0, mismatches: [] };
  const c = claims || {};
  for (const x of c.sessions || []) {
    const f = facts.session(x.n);
    if (!f) continue; // (no such session: a number that is not one)
    out.claims++;
    if (f.outcome === 'error') out.mismatches.push({ type: 'outcome', n: x.n, line: x.line });
    else if (x.tests && f.tests === false) out.mismatches.push({ type: 'tests', n: x.n, line: x.line });
    else if (f.outcome == null || (x.tests && f.tests == null)) out.unverified++;
  }
  for (const x of c.commits || []) {
    out.claims++;
    const known = facts.commit(x.sha);
    if (known === false) out.mismatches.push({ type: 'commit', sha: x.sha, line: x.line });
    else if (known == null) out.unverified++;
  }
  return out;
}

export const mismatchType = (t) => (MISMATCH_TYPES.has(t) ? t : null);

// a test command (in a session's command tool call): npm test, node scripts/…test…, pytest, go test, …
const TEST_CMD_RE = /(\bnpm\s+(?:run\s+)?test\b|\b(?:yarn|pnpm)\s+(?:run\s+)?test\b|\bnode\s+\S*(?:test|check|gm-run|sweep|simulate)\S*|\bpytest\b|\bgo\s+test\b|\bcargo\s+test\b|\bjest\b|\bvitest\b|\bmocha\b|\bdotnet\s+test\b|\bmvn\s+test\b|\bgradle\w*\s+test\b)/i;
const CMD_TOOLS = new Set(['run_command', 'Bash', 'PowerShell', 'shell']);

// a finished turn's record (s.turns[i]) → true / false (its last test command went through or not), null (none ran)
export function testsOf(rec) {
  const calls = new Map();
  let last = null;
  for (const e of Array.isArray(rec && rec.events) ? rec.events : []) {
    if (e.type === 'tool.call' && CMD_TOOLS.has(e.name)) {
      let cmd = '';
      try {
        const a = typeof e.args === 'string' ? JSON.parse(e.args) : e.args || {};
        cmd = String(a.command || a.cmd || '');
      } catch {
        cmd = String(e.args || '');
      }
      if (TEST_CMD_RE.test(cmd)) calls.set(e.id, true);
    } else if (e.type === 'tool.result' && calls.has(e.id)) last = e.ok !== false;
  }
  return last;
}

// is the commit in one of these folders' repositories? → true, false (in none), null (none of them is a repository)
export async function commitKnown(dirs, sha) {
  if (!/^[0-9a-f]{7,40}$/i.test(String(sha || ''))) return null;
  let repos = 0;
  for (const dir of [...new Set((dirs || []).filter(Boolean))]) {
    const r = await gitOk(['-C', dir, 'rev-parse', '--git-dir']);
    if (!r) continue;
    repos++;
    if (await gitOk(['-C', dir, 'cat-file', '-e', `${sha}^{commit}`])) return true;
  }
  return repos ? false : null;
}

const gitOk = (args) =>
  new Promise((resolve) => {
    execFile('git', args, { timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024 }, (err) => resolve(!err));
  });
