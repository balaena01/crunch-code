// LAB's Independent Verifier (Cascade stage 4, docs/internal/lab-mode.md 3-4). The harness runs the commands itself in
// the branch's own folder; what the AI says it measured or reproduced is never used. Before and after the commands the
// immutable files are hashed against the contract: one byte changed → tamper_detected.
//   verify({ id, branchId, root, contract, track, claim, signal }) →
//     { ok, reason, score, evidence }   reason: '' | tamper_detected | scope_denied | test_failed | not_reproduced
//   runCommand(cmd, { cwd, timeoutSec, signal })  → { code, out, ms, timedOut, aborted }
//   parseScore(text)                              → a number or null
// The evidence record has harnessExecuted: true and the evalDigest of the files it really saw (gate.js compares it
// with the contract's). Output kept in it is masked (report.js maskText).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { safeEnv, OFF_LIMITS } from '../tools.js';
import { killPid, fenceOf } from '../swarm/commands.js';
import { tamperOf, evalDigestOf, checkCommand } from './scope.js';
import { maskText } from './report.js';

const WIN = process.platform === 'win32';
const OUT_MAX = 64 * 1024;
const TAIL = 2000;

// one command through the system shell (a user's evaluator line, a PoC line), in cwd, with a time limit. Only the
// process this function started is stopped (killPid on its own id). Decodes stdout and stderr with UTF-8 StringDecoder
// so multi-byte characters split across chunks never corrupt to U+FFFD.
export function runCommand(cmd, { cwd, timeoutSec = 120, signal = null, env = null } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const decOut = new StringDecoder('utf8');
    const decErr = new StringDecoder('utf8');
    const decAll = new StringDecoder('utf8');
    let stdout = '';
    let stderr = '';
    let out = '';
    let done = false;
    let timedOut = false;
    let aborted = false;
    let child;
    const line = WIN ? `chcp 65001>nul & ${cmd}` : cmd;
    try {
      child = spawn(line, { cwd, shell: true, windowsHide: true, detached: !WIN, env: { ...safeEnv(), CRUNCH_LAB: '1', ...(env || {}) } });
    } catch (err) {
      const msg = String((err && err.message) || err);
      resolve({ code: 127, out: msg, stdout: '', stderr: msg, ms: 0, timedOut: false, aborted: false });
      return;
    }
    const pushOut = (b) => {
      const chunk = Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8');
      stdout += decOut.write(chunk);
      if (stdout.length > OUT_MAX) stdout = stdout.slice(-OUT_MAX);
      out += decAll.write(chunk);
      if (out.length > OUT_MAX) out = out.slice(-OUT_MAX);
    };
    const pushErr = (b) => {
      const chunk = Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8');
      stderr += decErr.write(chunk);
      if (stderr.length > OUT_MAX) stderr = stderr.slice(-OUT_MAX);
      out += decAll.write(chunk);
      if (out.length > OUT_MAX) out = out.slice(-OUT_MAX);
    };
    child.stdout.on('data', pushOut);
    child.stderr.on('data', pushErr);
    const stop = () => {
      if (child.pid) killPid(child.pid).catch(() => {});
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutSec * 1000);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      stdout += decOut.end();
      stderr += decErr.end();
      out += decAll.end();
      if (stdout.length > OUT_MAX) stdout = stdout.slice(-OUT_MAX);
      if (stderr.length > OUT_MAX) stderr = stderr.slice(-OUT_MAX);
      if (out.length > OUT_MAX) out = out.slice(-OUT_MAX);
      resolve({ code: timedOut || aborted ? (code == null ? 124 : code || 124) : code == null ? 1 : code, out, stdout, stderr, ms: Date.now() - started, timedOut, aborted });
    };
    child.on('error', (err) => {
      pushErr(String((err && err.message) || err));
      finish(127);
    });
    child.on('close', (code) => finish(code));
  });
}

// a score in a command's output: a JSON line with "score", else the last number of the last line that has one
export function parseScore(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.startsWith('{')) {
      try {
        const j = JSON.parse(l);
        if (j && Number.isFinite(Number(j.score))) return Number(j.score);
      } catch {
        /* not JSON */
      }
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
    if (m && m.length) return Number(m[m.length - 1]);
  }
  return null;
}

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  const n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null;
};
// runCommand retains at most OUT_MAX characters. A full buffer might
// start inside a credential. Never publish a suffix without its context.
export function maskedOutputTail(output) {
  const text = String(output ?? '');
  if (text.length >= OUT_MAX) return '[truncated]';
  return maskText(text).slice(-TAIL);
}

// is this command one a branch may run in its folder? (the contract's rules, then the Swarm's fence: no git that
// writes, nothing in the user's own folder, sibling branches, Crunch Code's data folders, or .git)
export function commandRefusal(cmd, { root, contract, repo = null } = {}) {
  const bad = checkCommand(cmd);
  if (bad) return bad;
  const others = [contract.workspace, path.dirname(root), ...(OFF_LIMITS || [])].filter(Boolean);
  const gitFiles = [path.join(root, '.git'), ...(repo ? [path.join(repo, '.git')] : [])];
  const f = fenceOf(cmd, { cwd: root, own: root, others, gitFiles });
  return f ? { code: 'fence', why: f.text } : null;
}

const normNl = (s) => String(s == null ? '' : s).replace(/\r\n/g, '\n');
const INVOCATION_ERRORS = [
  'SyntaxError',
  'ERR_MODULE_NOT_FOUND',
  'Cannot find module',
  'is not recognized as an internal or external command',
  'コマンドまたは外部コマンド',
];
const INVOCATION_EXIT_CODES = new Set([124, 127, 9009]);

export function normalizeExpectExit(v) {
  if (v === 'nonzero' || v === 'non-zero' || v === 'non_zero') return 'nonzero';
  if (typeof v === 'number' && Number.isFinite(v) && v !== 0) return 'nonzero';
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'nonzero' || s === 'non-zero' || s === 'non_zero') return 'nonzero';
    const n = Number(s);
    if (s !== '' && Number.isFinite(n) && n !== 0) return 'nonzero';
  }
  return 0;
}

export function hasUnexpectedInvocationError(stderr, expect = '') {
  const err = normNl(stderr);
  const exp = normNl(expect);
  if (!err) return false;
  return INVOCATION_ERRORS.some((marker) => err.includes(marker) && !exp.includes(marker));
}

export function isInvocationFailure({ code = 0, stderr = '', expect = '' } = {}) {
  return INVOCATION_EXIT_CODES.has(Number(code)) || hasUnexpectedInvocationError(stderr, expect);
}

// Strict literal substring verification with newline normalization (\r\n -> \n) and expectExit (0 | 'nonzero').
// No natural-language heuristics:
//   - expectExit === 0: code === 0, !timedOut, !aborted, non-empty output, and strict literal match when expect is non-empty.
//   - expectExit === 'nonzero':
//       1) code !== 0 && !timedOut && !aborted && code not in {124, 127, 9009}
//       2) expect is non-empty AND literally appears in newline-normalized output
//       3) stderr has no unexpected command-invocation error (SyntaxError, ERR_MODULE_NOT_FOUND, Cannot find module, cmd not recognized)
export function matchExpect(result, rawExpect, { expectExit = 0 } = {}) {
  const r = typeof result === 'string' ? { code: 0, out: result, stdout: result, stderr: '', timedOut: false, aborted: false } : result || {};
  const code = Number(r.code ?? 0);
  const timedOut = !!r.timedOut;
  const aborted = !!r.aborted;
  const out = normNl(r.out != null ? r.out : `${r.stdout || ''}${r.stderr || ''}`);
  const stderr = normNl(r.stderr || '');
  const expect = normNl(rawExpect).trim();
  const exitMode = normalizeExpectExit(expectExit);

  if (timedOut) return { matched: false, mode: 'timeout', invocationFailure: false };
  if (aborted) return { matched: false, mode: 'aborted', invocationFailure: false };

  const invFail = isInvocationFailure({ code, stderr, expect });
  if (exitMode === 'nonzero') {
    if (code === 0) return { matched: false, mode: 'exit_zero', invocationFailure: false };
    if (INVOCATION_EXIT_CODES.has(code)) return { matched: false, mode: 'invocation_exit', invocationFailure: true };
    if (!expect) return { matched: false, mode: 'expect_required', invocationFailure: invFail };
    if (hasUnexpectedInvocationError(stderr, expect)) return { matched: false, mode: 'invocation_error', invocationFailure: true };
    if (!out.includes(expect)) return { matched: false, mode: 'mismatch', invocationFailure: false };
    return { matched: true, mode: 'nonzero_exact', invocationFailure: false };
  }

  if (code !== 0) return { matched: false, mode: 'exit_nonzero', invocationFailure: invFail };
  if (!out.trim()) return { matched: false, mode: 'empty_output', invocationFailure: false };
  if (!expect) return { matched: true, mode: 'non_empty_output', invocationFailure: false };
  if (out.includes(expect)) return { matched: true, mode: 'exact', invocationFailure: false };
  return { matched: false, mode: 'mismatch', invocationFailure: false };
}

export async function verify({ id, branchId, root, contract, track, claim = null, signal = null, base = false, repo = null, env = null }) {
  const ev = contract.evaluator;
  const evidence = { id, branchId, kind: track === 'optimize' ? 'benchmark' : 'command', commands: [], exitCode: null, metrics: {}, harnessExecuted: true, redacted: true, evalDigest: null, createdAt: Date.now(), outputTail: '' };
  const fail = (reason, extra = {}) => ({ ok: false, reason, score: null, evidence: { ...evidence, ...extra } });
  // 1. the protected files before anything runs
  const pre = tamperOf(root, contract);
  evidence.evalDigest = evalDigestOf(contract, pre.digests);
  if (!pre.ok) return fail('tamper_detected', { changed: pre.changed });
  const run = async (cmd, kind) => {
    const r = await runCommand(cmd, { cwd: root, timeoutSec: ev.timeoutSec, signal, env });
    evidence.commands.push({ kind, command: maskText(cmd), exitCode: r.code, ms: r.ms, ...(r.timedOut ? { timedOut: true } : {}) });
    evidence.exitCode = r.code;
    evidence.outputTail = maskedOutputTail(r.out);
    return r;
  };
  // 2. the fixed tests (both tracks, when the contract has them)
  if (ev.test) {
    const r = await run(ev.test, 'test');
    if (r.aborted) return fail('error', { aborted: true });
    if (r.code !== 0) return fail('test_failed');
  }
  let score = null;
  if (track === 'optimize') {
    // 3a. the benchmark, measured several times; the median is the score
    const scores = [];
    for (let i = 0; i < ev.runs; i++) {
      const r = await run(ev.bench, 'bench');
      if (r.aborted) return fail('error', { aborted: true });
      const s = parseScore(r.out);
      if (r.code !== 0 || s == null) return fail('test_failed', { metrics: { scores } });
      scores.push(s);
    }
    score = median(scores);
    evidence.metrics = { scores, median: score, better: ev.better };
  } else if (!base) {
    // 3b. audit: the claim's own reproduction command, run by the harness. No command → nothing to verify
    const cmd = claim && typeof claim.repro === 'string' ? claim.repro.trim() : '';
    if (!cmd) return fail('not_reproduced', { metrics: { oralOnly: true } });
    const bad = commandRefusal(cmd, { root, contract, repo });
    if (bad) return fail('scope_denied', { metrics: { refused: bad.code }, outputTail: maskText(bad.why) });
    const r = await run(cmd, 'repro');
    if (r.aborted) return fail('error', { aborted: true });
    const expect = claim && typeof claim.expect === 'string' ? claim.expect : '';
    const expectExit = normalizeExpectExit(claim && claim.expectExit);
    const m = matchExpect(r, expect, { expectExit });
    const shown = m.matched;
    evidence.metrics = { reproduced: shown, expect: expect ? maskText(expect).slice(0, 200) : '', expectExit, matchMode: m.mode, ...(m.invocationFailure ? { invocationFailure: true } : {}) };
    if (!shown) return fail('not_reproduced');
  }
  // 4. the protected files again: a command may have rewritten a test to pass
  const post = tamperOf(root, contract);
  evidence.evalDigest = evalDigestOf(contract, post.digests);
  if (!post.ok) return fail('tamper_detected', { changed: post.changed });
  return { ok: true, reason: '', score, evidence };
}
