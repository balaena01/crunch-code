// The Swarm's check command (server/swarm/run.js): the command that checks the whole result (tests, a build).
// The leader names it with swarm_set_criteria (check); without one, a package.json at the top of the folder with a
// real "test" script gives `npm test`. When every task is done, Crunch Code runs it on the shared result, in a fresh
// worktree of the shared branch (so the agents' folders and the shared branch's own folder stay as they are), after
// the session's approval (as an agent's command). Its exit code and the end of its output go to the agents (a task
// to fix it), to the goal verification and to the report.
import fs from 'node:fs';
import path from 'node:path';
import { requestApproval } from '../approvals.js';
import { describeForApproval, executeTool } from '../tools.js';
import { cleanText } from '../diagnostics.js';
import { msg } from '../i18n.js';
import { fenceOf } from './commands.js';

export const CHECK_TIMEOUT = 300000; // ms: the longest a check may run (run_command's own maximum)
export const CHECK_OUT = 6000; // characters of its output kept (the end: where test runners print their totals)
export const MAX_FIX_ROUNDS = 2; // tasks Crunch Code posts for a failing check, at most, in one Swarm
export const DETAIL_MAX = 1500; // characters of a task's detail (swarm_post detail; a fix task: the check's output)
const CHECKER = '@check'; // the kernel's name for Crunch Code when it posts a task to fix a failing check
const CHECK_WORKER = (id) => ({ swarm: id, agent: 'CHECK', label: '🐝 CHECK' }); // its BOSS says it is the check
// why a check did not run (refused): the words for the agents (English) and the report (i18n keys)
const REFUSED = { git: 'it runs git that writes', place: 'it names a folder outside the check', folder: 'its folder could not be made' };

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// a check command the leader gave → one line of at most 300 characters, or null
export function cleanCheck(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 300 || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

// npm's placeholder for a package without tests ("Error: no test specified")
const NO_TEST = /no test specified/i;

// the folder's own check when the leader gave none: package.json's "test" script → 'npm test', or null
export function detectCheck(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const t = pkg && pkg.scripts && pkg.scripts.test;
    return typeof t === 'string' && t.trim() && !NO_TEST.test(t) ? 'npm test' : null;
  } catch {
    return null;
  }
}

// run_command's result → { code, output } (its output ends with "[exit <code>]")
export function checkResult(res) {
  const text = String((res && res.output) || '');
  const m = text.match(/\n?\[exit (-?\d+|null)\]\s*$/);
  const code = m && m[1] !== 'null' ? Number(m[1]) : null;
  const body = m ? text.slice(0, m.index) : text;
  const output = body.length > CHECK_OUT ? `…${body.slice(-CHECK_OUT)}` : body;
  return { code, output };
}

// a commit subject from the goal when the leader gave no title: the first line that says something (a short heading
// such as "## 目的" or "# Goal" is skipped), without Markdown, asides in brackets, or what follows its first sentence
export function goalTitle(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    if (/^#{1,6}\s*\S{0,12}$/u.test(l)) continue;
    const text = l
      .replace(/^#{1,6}\s*/, '')
      .replace(/^([-*+>]|\d+[.)])\s+/, '')
      .replace(/（[^（）]*）|\([^()]*\)/g, '')
      .replace(/[`*_]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const first = text.match(/^.*?(?:[。．！？!?]|\.(?=\s|$))/u);
    return short((first ? first[0] : text).replace(/[。．.]$/u, ''), 60);
  }
  return '';
}

// the leader's title for the result → one line of at most 72 characters, or null
export function cleanTitle(raw) {
  if (typeof raw !== 'string') return null;
  const line = (raw.split(/\r?\n/).find((l) => l.trim()) || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/^\s*crunch code( swarm)?\s*:\s*/i, '');
  const t = short(line, 72);
  return t || null;
}

// what the agents, the verifier and the report read of one check: one line
export function checkLine(c) {
  if (!c) return '';
  if (c.denied) return `The check command \`${c.command}\` was not run: the user denied it.`;
  if (c.refused) return `The check command \`${c.command}\` was not run: ${REFUSED[c.refused] || c.refused}.`;
  if (c.aborted) return `The check command \`${c.command}\` was stopped before it ended.`;
  return `The check command \`${c.command}\` ran on the shared result (every finished task merged) and ${c.ok ? 'passed' : 'failed'} (exit code ${c.code == null ? 'none' : c.code}${c.timedOut ? ', stopped at the time limit' : ''}).`;
}

const lastLines = (text, n) => short(String(text || '').split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(' / '), n);

// ── the check in a Swarm (sw: server/swarm/run.js Swarm) ──────────────
// the command for this Swarm: the leader's, or the folder's test script → { command, by } or null
export function checkCommandOf(sw) {
  if (sw.check) return sw.check;
  const root = sw.place?.int ? path.join(sw.place.int.path, sw.iso.sub || '') : null;
  const auto = root ? detectCheck(root) : null;
  return auto ? { command: auto, by: 'auto' } : null;
}

// does the shared result as it is now still need its check (none ran on it yet)
export function checkDue(sw) {
  if (!checkCommandOf(sw) || !sw.sharedHead) return false;
  const last = sw.checks[sw.checks.length - 1];
  return !last || last.head !== sw.sharedHead;
}

// run the check; a failing one: a task to fix it (MAX_FIX_ROUNDS at most, inside the limits), and the Swarm goes
// on. Then who works next (the Swarm's decide: the end when nothing is left)
export async function runCheck(sw) {
  if (sw.checking) return;
  sw.checking = true;
  sw.turn.activity = '🐝 SWARM · CHECK';
  try {
    const r = await projectCheck(sw);
    sw.checks.push(r);
    sw.emit({ type: 'swarm.check', state: r.ok ? 'passed' : r.denied ? 'denied' : r.refused ? 'refused' : r.aborted ? 'stopped' : 'failed', command: r.command, by: r.by, code: r.code, ms: r.ms, round: r.round, tail: r.output ? lastLines(r.output, 200) : '' });
    if (!r.ok && r.code != null && !r.aborted) await postFix(sw, r);
  } catch (err) {
    if (!sw.ending) sw.errors.push({ agent: '-', message: short((err && err.message) || err, 300) });
    if (err && err.code === 'kernelDown') sw.endNow('kernel-down');
  } finally {
    sw.checking = false;
    sw.activity();
    sw.checkpoint();
    sw.schedule();
  }
}

// the check on a fresh worktree of the shared result, after the session's approval (the fence, the mode, the BOSS,
// the prohibitions, as an agent's command) → the record of this run
async function projectCheck(sw) {
  const c = checkCommandOf(sw);
  const head = sw.sharedHead;
  const n = sw.checks.length + 1;
  const base = { command: c.command, by: c.by, head, round: sw.fixRounds, at: Date.now() };
  sw.emit({ type: 'swarm.check', state: 'running', command: c.command, by: c.by, round: sw.fixRounds });
  let view = null;
  try {
    try {
      view = await sw.place.checkView(`check-${n}`, head);
    } catch {
      // recorded for this state of the result, so the end comes next (not the same attempt again)
      return { ...base, ok: false, code: null, refused: 'folder', ms: 0 };
    }
    const others = [...sw.place.roots.values()].map((x) => x.wt);
    if (sw.place.int) others.push(sw.place.int.path);
    if (sw.iso.repo) others.push(sw.iso.repo);
    if (sw.iso.gitDir) others.push(sw.iso.gitDir);
    others.push(...(sw.place.forbidden || []));
    const fence = fenceOf(c.command, { cwd: view.root, own: view.path, others, gitFiles: [path.join(view.path, '.git')] });
    if (fence) return { ...base, ok: false, code: null, refused: fence.why === 'git' ? 'git' : 'place', ms: 0 };
    const details = await describeForApproval('run_command', { command: c.command }, view.root);
    const worker = CHECK_WORKER(sw.id);
    let blocked = null;
    const decision = await requestApproval({
      id: `swarm-check-${sw.id}-${n}`,
      tool: 'run_command',
      scope: sw.sessionId,
      mode: sw.mode(),
      signal: sw.ac.signal,
      emit: (ev) => sw.emit({ ...ev, worker }),
      details: { ...details, worker, note: `SWARM ${sw.id} · CHECK` },
      onBlocked: (why) => (blocked = why),
    });
    if (decision === 'deny') return { ...base, ok: false, code: null, ...(blocked ? { refused: short(blocked, 200) } : { denied: true }), ms: 0 };
    const t0 = Date.now();
    const res = await executeTool('run_command', { command: c.command, timeout_ms: CHECK_TIMEOUT }, view.root, sw.ac.signal, { env: { CRUNCH_SWARM_AGENT: 'CHECK' } });
    const { code, output } = checkResult(res);
    const timedOut = /^killed after/.test(String(res.summary || ''));
    return { ...base, ok: !!res.ok, code, output: cleanText(output), ms: Date.now() - t0, ...(sw.ac.signal.aborted ? { aborted: true } : {}), ...(timedOut ? { timedOut: true } : {}) };
  } finally {
    await sw.place.dropView(view).catch(() => {});
  }
}

// a failing check: a task to fix it, posted by Crunch Code (its detail: the command and the end of its output)
async function postFix(sw, r) {
  if (sw.ending || sw.ac.signal.aborted || sw.limitReason) return;
  // (the task limit ends the Swarm when a task fills it: a fix task is posted only below it)
  if (sw.fixRounds >= MAX_FIX_ROUNDS || sw.tasks.size + sw.postsPending + 1 >= sw.limits.tasks) return;
  sw.fixRounds++;
  const title = short(msg(sw.lang, 'swarm.check.fixTitle', { cmd: short(r.command, 60), n: sw.fixRounds }), 120);
  const detail = [
    `${checkLine(r)} Make it pass: find the cause in the output, then fix the code or the tests, whichever is wrong against the goal (read the goal again; do not weaken a test to make it pass).`,
    `Run \`${r.command}\` in your working folder before swarm_finish, and write its result in the summary. If it fails for a reason outside the work (a missing dependency folder, the machine), say so in the summary instead of changing the work.`,
    `Output (the end):\n${(r.output || '(no output)').slice(-900)}`,
  ].join('\n').slice(0, DETAIL_MAX);
  const p = await sw.gate.move(['post', CHECKER, 3], CHECKER);
  sw.tasks.set(p.id, { title, by: 'CHECK', deps: [], artifacts: {}, summary: '', paths: new Set(), dirtyPaths: new Set(), detail, fix: sw.fixRounds });
  sw.emit({ type: 'swarm.post', agent: 'CHECK', task: p.id, title, deps: [], check: true });
}

// the check's last run, as the result keeps it (its output cut to its last lines) → or null
export function lastCheckOf(sw) {
  const c = sw.checks[sw.checks.length - 1];
  if (!c) return null;
  const { output, at, head, ...rest } = c;
  return { ...rest, runs: sw.checks.length, fixes: sw.fixRounds, tail: output ? lastLines(output, 240) : '' };
}

// the check's result and the goal check's counts, in a few lines (the report, the MERGE TITAN's card). L(key, vars)
export function resultLines(sw, L) {
  const out = [];
  const c = lastCheckOf(sw);
  const cmd = c ? short(c.command, 80) : '';
  if (c && c.ok) out.push(L('swarm.report.check.passed', { cmd, s: Math.max(1, Math.round((c.ms || 0) / 1000)) }));
  else if (c && c.denied) out.push(L('swarm.report.check.denied', { cmd }));
  else if (c && c.refused) out.push(L('swarm.report.check.refused', { cmd, why: REFUSED[c.refused] ? L(`swarm.report.check.why.${c.refused}`) : c.refused }));
  else if (c && c.aborted) out.push(L('swarm.report.check.stopped', { cmd }));
  else if (c) out.push(L('swarm.report.check.failed', { cmd, code: c.code == null ? '?' : c.code }) + (c.tail ? ` ${L('swarm.report.check.tail', { tail: c.tail })}` : ''));
  if (c && c.fixes) out.push(L(c.ok ? 'swarm.report.check.fixedAfter' : 'swarm.report.check.fixesFailed', { n: c.fixes }));
  else if (!c && sw.verification && sw.verification.status !== 'unchecked') out.push(L('swarm.report.check.none'));
  const rs = (sw.verification && sw.verification.results) || [];
  if (rs.length) {
    const count = (v) => rs.filter((r) => r.verdict === v).length;
    out.push(L('swarm.report.counts', { met: count('met'), unmet: count('unmet'), unknown: count('unknown') }));
  }
  return out;
}
