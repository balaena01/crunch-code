// Watching CI after a push (docs/guide/gamemaster.md "CI after a push"): GitHub Actions only, through the user's own gh
// CLI, run with execFile (no shell). Off until the user turns it on in GameMaster's menu; nothing is asked of GitHub
// before that. gh asks the user's own GitHub; nothing goes anywhere else.
//   pushOf(ev)                 push commands, their folders, remotes and refspecs (ci-push.js)
//   CiWatcher.check()          gh there and logged in → { ok, reason: notInstalled | notLoggedIn }
//   CiWatcher.start(o)         watch one destination branch and commit → { watch, again? } | { error }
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
import { branchName, githubOf, refOf } from './ci-push.js';
export { githubOf, matchPush, pushOf, pushTargets } from './ci-push.js';

// tests only (CRUNCH_TEST_HOOKS): shorter times
const hook = (name, def) => (process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env[name]) > 0 ? Number(process.env[name]) : def);
const POLL = () => hook('CRUNCH_TEST_CI_POLL_MS', 30000);
const NONE = () => hook('CRUNCH_TEST_CI_NONE_MS', 5 * 60000);
const MAX = () => hook('CRUNCH_TEST_CI_MAX_MS', 2 * 3600000);
const SLOWER_AFTER = 10 * 60000;
const MAX_WATCHES = 5;
const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

// Only these reasons can reach the model. Git and gh errors may contain credentials or account names.
export const CI_ERRORS = {
  off: 'CI after a push is off: the user turns it on in your menu (right-click on your tab). Do not run gh yourself to wait for it.',
  notFolder: 'The folder was not found.',
  unknownFolder: 'The push folder could not be determined.',
  notGit: 'The folder is not a Git repository.',
  unknownRemote: 'The push remote could not be determined.',
  notGithub: 'The destination has no GitHub remote. Only GitHub Actions can be watched.',
  unknownRef: 'The pushed branch could not be determined.',
  badSha: 'The commit could not be resolved locally.',
  tooMany: 'Five CI targets are already being watched. Wait for one to finish.',
  unexpected: 'An internal error prevented registration.',
};

const git = (args, cwd) =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout || '').trim()));
  });

// Read local metadata only. A push URL can differ from the fetch URL, even for origin.
async function remoteOf(root, remote) {
  if (!branchName(remote)) return { error: 'unknownRemote' };
  const urls = await git(['remote', 'get-url', '--push', '--all', '--', remote], root);
  if (!urls || /[\r\n]/.test(urls)) return { error: 'unknownRemote' };
  const repo = githubOf(urls);
  return repo ? { repo } : { error: 'notGithub' };
}

// Never fall back to another repository for an explicit push. For a plain push follow
// Git's pushRemote / pushDefault / remote order and the configured destination, if any.
async function destination(root, current, push) {
  if (push?.repo) return push.plain ? { repo: push.repo, branch: current, source: 'HEAD' } : { repo: push.repo };
  if (push?.remote && !push.plain) return remoteOf(root, push.remote);
  const remotes = (await git(['remote'], root) || '').split(/\r?\n/).filter(Boolean);
  if (!remotes.length) return { error: 'notGithub' };
  if (!push) {
    for (const name of ['origin', ...remotes.filter((r) => r !== 'origin')]) {
      const target = await remoteOf(root, name);
      if (target.repo) return target;
    }
    return { error: 'notGithub' };
  }
  const config = await git(['config', '--get-regexp', '^(branch[.].*[.](pushremote|remote|merge)|remote[.]pushdefault|remote[.].*[.]push|push[.]default)$'], root);
  const lines = (config || '').split(/\r?\n/);
  const values = (key) => lines.filter((s) => s.startsWith(`${key} `)).map((s) => s.slice(key.length + 1));
  const value = (key) => values(key).at(-1);
  const branch = `branch.${current}`;
  const upstream = value(`${branch}.remote`);
  const remote = push.remote || value(`${branch}.pushremote`) || value('remote.pushdefault') || upstream || (remotes.length === 1 ? remotes[0] : 'origin');
  const target = await remoteOf(root, remote);
  if (!push.plain || target.error) return target;
  const refs = values(`remote.${remote}.push`);
  if (refs.length) {
    const ref = refs.length === 1 && refOf(refs[0]);
    return { ...target, ...(ref || { error: 'unknownRef' }) };
  }
  const mode = value('push.default') || 'simple';
  if (!current || !['current', 'simple', 'upstream', 'tracking'].includes(mode)) return { ...target, error: 'unknownRef' };
  const merge = value(`${branch}.merge`);
  const dest = ['upstream', 'tracking'].includes(mode) ? merge?.replace(/^refs\/heads\//, '') : current;
  return dest ? { ...target, source: 'HEAD', branch: dest } : { ...target, error: 'unknownRef' };
}

const commit = (root, ref) => git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], root);

async function resolveWatch({ folder, push, sha, branch }) {
  if (push?.error) return { error: push.error };
  if (!folder || !fs.existsSync(folder)) return { error: 'notFolder' };
  const root = await git(['rev-parse', '--show-toplevel'], folder);
  if (!root) return { error: 'notGit' };
  const needsCurrent = push ? push.plain || (!push.remote && !push.repo) || !push.branch : sha == null && branch == null;
  const current = needsCurrent ? (await git(['symbolic-ref', '--quiet', 'HEAD'], root))?.replace(/^refs\/heads\//, '') : null;
  const target = await destination(root, current, push);
  if (target.error) return target;
  const { repo } = target;
  let source = push ? target.source || push.source : 'HEAD';
  if (target.sha) sha = target.sha;
  if (push) branch = target.branch || push.branch || (source === 'HEAD' ? current : '');
  else if (branch == null) branch = sha == null ? current || '' : '';
  else if (sha == null) source = `refs/heads/${branch}`;
  if ((branch || push) && !branchName(branch)) return { error: 'unknownRef', repo };
  if (sha != null && !(push ? /^[0-9a-f]{4,40}$/i : /^[0-9a-f]{7,40}$/i).test(sha)) return { error: 'badSha', repo, branch };
  let full;
  if (sha != null) full = await commit(root, sha);
  else if (source === 'HEAD' || source?.startsWith('refs/heads/')) full = await commit(root, source);
  else if (branchName(source)) full = await commit(root, `refs/heads/${source}`);
  if (!full || (sha && !full.startsWith(sha.toLowerCase()))) return { error: 'badSha', repo, branch };
  return { root, repo, sha: full, branch };
}

// what a log may not carry on: tokens, keys, e-mail addresses, credentials in URLs (and the known secrets: secrets())
export function scrub(text, secrets = []) {
  let s = String(text || '');
  for (const v of [...new Set(secrets.map(String).filter((x) => x.length >= 6))].sort((a, b) => b.length - a.length)) s = s.split(v).join('[secret]');
  return s
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g, '[secret]')
    .replace(/\b(bearer|token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|[^\s"',;]+)/gi, '$1$2[secret]')
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[secret]@')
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
    this.generation = 0;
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

  // Nothing read from a remote URL, a command, or an exception goes into a notice verbatim.
  clean(text, repo) {
    // Mask whole addresses and credentials before an owner match can split them.
    const value = scrub(text, this.secrets());
    const owner = repo?.slug.split('/')[0];
    return owner ? value.replace(new RegExp(`(?<![\\w-])${owner.replaceAll('.', '\\.')}(?![\\w-])`, 'gi'), '[owner]') : value;
  }

  async start({ folder, push = null, sha = null, branch = null, sessionId = null, seq = null, title = '', allowed } = {}) {
    const generation = this.generation;
    const target = await resolveWatch({ folder, push, sha, branch });
    if (generation !== this.generation || (allowed && !allowed())) return { error: 'off' };
    const { root, repo } = target;
    const label = {
      repo: this.clean(repo?.name, repo),
      branch: this.clean(target.branch || (branchName(push?.branch) ? push.branch : ''), repo),
      sha: (target.sha || '').slice(0, 7),
    };
    if (target.error) return { error: target.error, target: label };
    // After the last await: two observers can race, and two branches can point at one commit.
    const same = [...this.watches.values()].find((w) => w.repo.slug.toLowerCase() === repo.slug.toLowerCase() && w.sha === target.sha && w.branch === target.branch);
    if (same) return { watch: this.viewOf(same), again: true };
    if (this.watches.size >= MAX_WATCHES) return { error: 'tooMany', target: label };
    const w = {
      id: `c${crypto.randomBytes(3).toString('hex')}`, folder: path.resolve(root), repo, sha: target.sha, branch: target.branch,
      label, sessionId, seq, title: this.clean(title, repo).slice(0, 60), startedAt: Date.now(), state: 'waiting', runs: [], errors: 0, timer: null,
    };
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
    const filter = w.branch ? ['--branch', w.branch] : [];
    const r = await this.gh(['run', 'list', '-R', w.repo.slug, '--commit', w.sha, ...filter, '--json', 'databaseId,name,workflowName,status,conclusion,headBranch,headSha', '--limit', '30'], { cwd: w.folder });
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
      if (w.errors >= 3) return this.finish(w, { result: 'error', error: 'Three attempts failed.' });
      return this.next(w);
    }
    w.errors = 0;
    const age = Date.now() - w.startedAt;
    const before = JSON.stringify([w.state, w.runs.map((x) => [x.name, x.status])]);
    w.runs = list.filter((x) => x && (!x.headSha || x.headSha === w.sha) && (!w.branch || x.headBranch === w.branch))
      .map((x) => ({ id: x.databaseId, name: this.clean(x.workflowName || x.name || 'CI', w.repo).slice(0, 60), status: String(x.status || ''), conclusion: String(x.conclusion || '') }));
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
        for (const job of JSON.parse(j.stdout || '{}').jobs || []) if (BAD.has(job.conclusion)) jobs.push(`${run.name} / ${this.clean(job.name, w.repo).slice(0, 60)}`);
      } catch {
        /* no jobs read */
      }
      const l = await this.gh(['run', 'view', String(run.id), '-R', w.repo.slug, '--log-failed'], { cwd: w.folder, timeout: 60000 });
      if (l.code === 0) lines.push(...lastLines(this.clean(l.stdout, w.repo), 12));
    }
    return { jobs: jobs.slice(0, 6), log: lines.slice(-15).join('\n').slice(0, 2400) };
  }

  finish(w, out) {
    clearTimeout(w.timer);
    if (!this.watches.delete(w.id)) return;
    this.onChange();
    try {
      this.onDone(this.viewOf(w), { ...out, runs: w.runs.map((x) => ({ name: x.name, conclusion: x.conclusion || x.status })) });
    } catch {
      console.warn('  ! CI watch: could not deliver the result');
    }
  }

  stopAll() {
    this.generation++;
    for (const w of this.watches.values()) clearTimeout(w.timer);
    this.watches.clear();
    this.onChange();
  }

  // (the repository's name and branch, the commit's first 7 characters; never the owner)
  viewOf(w) {
    return { id: w.id, ...w.label, sessionId: w.sessionId, seq: w.seq, title: w.title, state: w.state, runs: w.runs.map((x) => ({ name: x.name, status: x.status, conclusion: x.conclusion })), startedAt: w.startedAt };
  }

  view() {
    return [...this.watches.values()].map((w) => this.viewOf(w));
  }
}
