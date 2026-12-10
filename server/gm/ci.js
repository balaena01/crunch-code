// Watching CI after a push (docs/guide/gamemaster.md "CI after a push"): GitHub Actions only, through the user's own gh
// CLI, run with execFile (no shell). Off until the user turns it on in GameMaster's menu; nothing is asked of GitHub
// before that. gh asks the user's own GitHub; nothing goes anywhere else.
//   pushOf(ev)                 a command tool call that pushes with git ("git push", "git -C dir push") → { cwd, dir }
//   CiWatcher.check()          gh there and logged in → { ok, reason: notInstalled | notLoggedIn }
//   CiWatcher.start(o)         watch one commit's runs (o: folder, sha?, sessionId, seq, title) → { watch } | { error }
//                              every POLL ms (twice that after 10 minutes): gh run list --commit; when every run is
//                              completed, the result (success, failure, cancelled); a failure reads the failed jobs and
//                              the end of their log (gh run view --log-failed), cleaned of tokens and addresses.
//                              No run after NONE ms: none. Still running after MAX ms: timeout. Three gh errors in a
//                              row: error. Then it stops and onDone(watch, result) tells GameMaster
//   CiWatcher.view()           the watches for its TODO's "running" (the repository's name only, never its owner)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveBin, runBin } from '../harness/bin.js';

// tests only (CRUNCH_TEST_HOOKS): shorter times
const hook = (name, def) => (process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env[name]) > 0 ? Number(process.env[name]) : def);
const POLL = () => hook('CRUNCH_TEST_CI_POLL_MS', 30000);
const NONE = () => hook('CRUNCH_TEST_CI_NONE_MS', 5 * 60000);
const MAX = () => hook('CRUNCH_TEST_CI_MAX_MS', 2 * 3600000);
const SLOWER_AFTER = 10 * 60000;
const MAX_WATCHES = 5;
const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

const CMD_TOOLS = new Set(['run_command', 'Bash', 'PowerShell', 'shell']);
const SH_TOOL_RE = /^(?:mcp(?:__|[_:]))?(?:crunch[-_]sh)(?:__|[_/:])(run|run_batch)$/i;
const PUSH = /(?:^|[\s;&|(])git(?:\s+-C\s+("[^"]*"|'[^']*'|[^\s;&|]+))?(?:\s+-c\s+[^\s;&|]+)*\s+push(?=\s|$|[;&|)])/;

function parseArgsObj(raw) {
  if (raw == null) return {};
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : {};
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? raw : {};
}

export function matchPush(cmd, cwd = null) {
  const text = Array.isArray(cmd) ? cmd.join(' ') : String(cmd || '');
  const m = PUSH.exec(text);
  if (!m) return null;
  // (a dry run or a branch deleted starts no CI)
  if (/\s(--dry-run|-n|--delete|-d)(?=\s|$)/.test(text.slice(m.index))) return null;
  return { cwd: cwd || null, dir: m[1] ? m[1].replace(/^["']|["']$/g, '') : null };
}

function unwrapCrunchSh(name, a) {
  const toolName = String(name || '').trim();
  if (toolName === 'run_batch') return { kind: 'run_batch', args: a };
  const m = SH_TOOL_RE.exec(toolName);
  if (m) return { kind: m[1].toLowerCase(), args: a };
  if (toolName === 'call_mcp_tool') {
    const srv = String(a.ServerName || a.serverName || a.server || '').trim().toLowerCase();
    const tool = String(a.ToolName || a.toolName || a.tool || '').trim().toLowerCase();
    if ((srv === 'crunch-sh' || srv === 'crunch_sh') && (tool === 'run' || tool === 'run_batch')) {
      const inner = parseArgsObj(a.Arguments ?? a.arguments);
      return inner ? { kind: tool, args: inner } : null;
    }
  }
  return null;
}

export function pushOf(ev) {
  if (!ev || ev.type !== 'tool.call') return null;
  const a = parseArgsObj(ev.args);
  if (!a) return null;
  if (CMD_TOOLS.has(ev.name)) {
    return matchPush(a.command, a.cwd || a.workdir || null);
  }
  const sh = unwrapCrunchSh(ev.name, a);
  if (!sh) return null;
  if (sh.kind === 'run') {
    return matchPush(sh.args.cmd ?? sh.args.command, sh.args.cwd || sh.args.workdir || null);
  }
  const batchCwd = sh.args.cwd || sh.args.workdir || null;
  const jobs = Array.isArray(sh.args.jobs) ? sh.args.jobs : Array.isArray(sh.args.cmds) ? sh.args.cmds : [];
  for (const job of jobs) {
    if (typeof job === 'string') {
      const hit = matchPush(job, batchCwd);
      if (hit) return hit;
    } else if (job && typeof job === 'object') {
      const hit = matchPush(job.cmd ?? job.command, job.cwd || job.workdir || batchCwd);
      if (hit) return hit;
    }
  }
  return null;
}

const git = (args, cwd) =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout || '').trim()));
  });

// a GitHub remote of the repository (origin first) → { slug: owner/name, name }, or null (not github.com)
export function githubOf(url) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m ? { slug: `${m[1]}/${m[2]}`, name: m[2] } : null;
}

// what a log may not carry on: tokens, keys, e-mail addresses, credentials in URLs (and the known secrets: secrets())
export function scrub(text, secrets = []) {
  let s = String(text || '');
  for (const v of [...new Set(secrets.map(String).filter((x) => x.length >= 6))].sort((a, b) => b.length - a.length)) s = s.split(v).join('[secret]');
  return s
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g, '[secret]')
    .replace(/\b(bearer|token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|[^\s"',;]+)/gi, '$1$2[secret]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[secret]@')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[address]');
}

// the end of `gh run view --log-failed` ("job<TAB>step<TAB>2026-…Z text"): the last n lines, the time taken out
function lastLines(text, n) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\t\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '\t').replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
    .filter((l) => l.trim())
    .slice(-n)
    .map((l) => (l.length > 200 ? `${l.slice(0, 199)}…` : l));
}

export class CiWatcher {
  // onDone(watch, { result, runs, jobs?, log?, error? }); onChange(): its TODO line changed; secrets(): what a log never
  // shows (the providers' keys)
  constructor({ onDone = () => {}, onChange = () => {}, secrets = () => [] } = {}) {
    Object.assign(this, { onDone, onChange, secrets });
    this.watches = new Map();
  }

  bin() {
    // (gh may log in with GH_TOKEN / GITHUB_TOKEN: those stay for it; FAKE_GH_*: the tests' fake gh)
    return resolveBin('gh', 'GH_BIN', { keep: /^(GH|GITHUB|FAKE_GH)_/i });
  }

  gh(args, { cwd, timeout = 30000 } = {}) {
    const bin = this.bin();
    return bin ? runBin(bin, args, { cwd, timeout }) : Promise.resolve({ code: 127, stdout: '', stderr: 'gh not found' });
  }

  async check() {
    if (!this.bin()) return { ok: false, reason: 'notInstalled' };
    const v = await this.gh(['--version'], { timeout: 10000 });
    if (v.code !== 0) return { ok: false, reason: 'notInstalled' };
    // (its words name the account: only the exit code is read)
    const a = await this.gh(['auth', 'status'], { timeout: 20000 });
    return a.code === 0 ? { ok: true, reason: null } : { ok: false, reason: 'notLoggedIn' };
  }

  // → { watch } or { error: notFolder | notGit | notGithub | badSha | tooMany }
  async start({ folder, sha = null, sessionId = null, seq = null, title = '' } = {}) {
    if (!folder || !fs.existsSync(folder)) return { error: 'notFolder' };
    const root = await git(['rev-parse', '--show-toplevel'], folder);
    if (!root) return { error: 'notGit' };
    let repo = githubOf(await git(['remote', 'get-url', 'origin'], root));
    if (!repo) {
      for (const r of String((await git(['remote'], root)) || '').split(/\s+/).filter(Boolean)) {
        repo = githubOf(await git(['remote', 'get-url', r], root));
        if (repo) break;
      }
    }
    if (!repo) return { error: 'notGithub' };
    if (sha != null && !/^[0-9a-f]{7,40}$/i.test(String(sha))) return { error: 'badSha' };
    const full = await git(['rev-parse', '--verify', `${sha || 'HEAD'}^{commit}`], root);
    if (!full) return { error: 'badSha' };
    const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], root)) || '';
    // (after the last wait: a push and ci_watch for the same commit at once make one watch)
    const same = [...this.watches.values()].find((w) => w.repo.slug === repo.slug && w.sha === full);
    if (same) return { watch: this.viewOf(same), again: true };
    if (this.watches.size >= MAX_WATCHES) return { error: 'tooMany' };
    const w = { id: `c${crypto.randomBytes(3).toString('hex')}`, folder: path.resolve(root), repo, sha: full, branch: branch === 'HEAD' ? '' : branch, sessionId, seq, title: String(title || '').slice(0, 60), startedAt: Date.now(), state: 'waiting', runs: [], errors: 0, timer: null };
    this.watches.set(w.id, w);
    this.next(w);
    this.onChange();
    return { watch: this.viewOf(w) };
  }

  next(w) {
    clearTimeout(w.timer);
    const wait = Date.now() - w.startedAt > SLOWER_AFTER ? POLL() * 2 : POLL();
    w.timer = setTimeout(() => this.poll(w).catch(() => {}), wait);
    if (w.timer.unref) w.timer.unref();
  }

  async poll(w) {
    if (!this.watches.has(w.id)) return;
    const r = await this.gh(['run', 'list', '-R', w.repo.slug, '--commit', w.sha, '--json', 'databaseId,name,workflowName,status,conclusion', '--limit', '30'], { cwd: w.folder });
    if (!this.watches.has(w.id)) return;
    let list = null;
    if (r.code === 0) {
      try {
        list = JSON.parse(r.stdout || '[]');
      } catch {
        list = null;
      }
    }
    if (!Array.isArray(list)) {
      w.errors++;
      if (w.errors >= 3) return this.finish(w, { result: 'error', error: scrub(String(r.stderr || r.stdout || '').trim().split(/\r?\n/).pop(), this.secrets()).slice(0, 200) });
      return this.next(w);
    }
    w.errors = 0;
    const age = Date.now() - w.startedAt;
    const before = JSON.stringify([w.state, w.runs.map((x) => [x.name, x.status])]);
    w.runs = list.map((x) => ({ id: x.databaseId, name: String(x.workflowName || x.name || 'CI').slice(0, 60), status: String(x.status || ''), conclusion: String(x.conclusion || '') }));
    if (!w.runs.length) {
      if (age > NONE()) return this.finish(w, { result: 'none' });
      return this.next(w);
    }
    if (w.runs.every((x) => x.status === 'completed')) {
      const failed = w.runs.filter((x) => BAD.has(x.conclusion));
      if (failed.length) return this.finish(w, { result: 'failure', ...(await this.failure(w, failed)) });
      return this.finish(w, { result: w.runs.some((x) => x.conclusion === 'cancelled') ? 'cancelled' : 'success' });
    }
    w.state = 'running';
    if (age > MAX()) return this.finish(w, { result: 'timeout' });
    // (its TODO line changes when a run starts or ends, not on every look)
    if (JSON.stringify([w.state, w.runs.map((x) => [x.name, x.status])]) !== before) this.onChange();
    this.next(w);
  }

  // the failed runs' jobs and the end of their log (two runs at most)
  async failure(w, failed) {
    const jobs = [];
    const lines = [];
    for (const run of failed.slice(0, 2)) {
      const j = await this.gh(['run', 'view', String(run.id), '-R', w.repo.slug, '--json', 'jobs'], { cwd: w.folder });
      try {
        for (const job of JSON.parse(j.stdout || '{}').jobs || []) if (BAD.has(job.conclusion)) jobs.push(`${run.name} / ${String(job.name || '').slice(0, 60)}`);
      } catch {
        /* no jobs read */
      }
      const l = await this.gh(['run', 'view', String(run.id), '-R', w.repo.slug, '--log-failed'], { cwd: w.folder, timeout: 60000 });
      if (l.code === 0) lines.push(...lastLines(l.stdout, 12));
    }
    return { jobs: jobs.slice(0, 6), log: scrub(lines.slice(-15).join('\n'), this.secrets()).slice(0, 2400) };
  }

  finish(w, out) {
    clearTimeout(w.timer);
    if (!this.watches.delete(w.id)) return;
    this.onChange();
    try {
      this.onDone(this.viewOf(w), { ...out, runs: w.runs.map((x) => ({ name: x.name, conclusion: x.conclusion || x.status })) });
    } catch (err) {
      console.warn(`  ! CI watch: ${String((err && err.message) || err).slice(0, 160)}`);
    }
  }

  stopAll() {
    for (const w of this.watches.values()) clearTimeout(w.timer);
    this.watches.clear();
    this.onChange();
  }

  // (the repository's name and branch, the commit's first 7 characters; never the owner)
  viewOf(w) {
    return { id: w.id, repo: w.repo.name, branch: w.branch, sha: w.sha.slice(0, 7), sessionId: w.sessionId, seq: w.seq, title: w.title, state: w.state, runs: w.runs.map((x) => ({ name: x.name, status: x.status, conclusion: x.conclusion })), startedAt: w.startedAt };
  }

  view() {
    return [...this.watches.values()].map((w) => this.viewOf(w));
  }
}
