import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Gate } from '../kernel/gate.js';
import { detect, git } from '../orchestrator/worktree.js';
import { loadSwarmRecord, SWARM_RUNS_DIR } from './events.js';
import { SWARM_MAX_AGENTS } from './names.js';
import { readMeta, SAVEPOINTS_DIR, folderKey } from './savepoint.js';

const digest = (previous, line) => crypto.createHash('sha256').update(previous).update('\n').update(line).digest('hex');
const fileOf = (id) => path.join(SWARM_RUNS_DIR, id, 'kernel.jsonl');
const stamp = (root, names) => [...new Set(names)].sort().map((name) => {
  const stat = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
  return [name, stat ? [stat.size, stat.mtimeMs, stat.ctimeMs, stat.mode] : null];
});

// Compare the user's checkout without reading untracked file contents.
export async function folderStamp(workspace, iso, sp = null) {
  if (!sp) {
    return digest('', JSON.stringify([iso.repo, iso.gitDir, iso.sub, iso.branch, iso.baseCommit, stamp(iso.repo, iso.dirty)]));
  }
  const opts = { cwd: workspace, lock: sp.gitDir };
  const prefix = ['--git-dir', sp.gitDir, '--work-tree', workspace];
  const listed = await git([...prefix, 'ls-files', '--others', '--exclude-standard', '-z'], opts);
  const base = await git([...prefix, 'ls-tree', '-r', '--name-only', '-z', sp.base], opts);
  if (listed.code || base.code) throw new Error('cannot list SAVE POINT files');
  return digest('', JSON.stringify(stamp(workspace, (listed.stdout + base.stdout).split('\0').filter(Boolean))));
}

// Persist each answer before the Swarm acts on it. A checkpoint stores the hash of a prefix of this file.
export function journal(id, gate, prior = []) {
  const file = fileOf(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ kernelVersion: gate.info.version }) + '\n');
  const state = { count: 0, hash: '', failed: false };
  const record = (entry) => {
    const line = JSON.stringify(entry);
    fs.appendFileSync(file, line + '\n');
    state.hash = digest(state.hash, line);
    state.count++;
  };
  for (const entry of prior) {
    record(entry);
    gate.log.push(entry);
  }
  gate.onRecord = (entry) => {
    try {
      record(entry);
    } catch {
      state.failed = true;
    }
  };
  return state;
}

function loadJournal(record) {
  const raw = fs.readFileSync(fileOf(record.id), 'utf8');
  if (!raw.endsWith('\n')) throw new Error('incomplete journal');
  const lines = raw.trimEnd().split('\n');
  const version = JSON.parse(lines.shift()).kernelVersion;
  const { count, hash, failed } = record.journal;
  if (!version || version !== record.version || failed || !Number.isInteger(count) || count < 4 || count > lines.length) throw new Error('invalid journal prefix');
  let got = '';
  const entries = lines.map((line, i) => {
    got = digest(got, line);
    if (i + 1 === count && got !== hash) throw new Error('changed journal');
    const entry = JSON.parse(line);
    if (typeof entry.line !== 'string' || /[\r\n]/.test(entry.line) || typeof entry.res?.ok !== 'boolean') throw new Error('invalid journal entry');
    return entry;
  });
  return { entries, version };
}

export async function replaySwarmEntries(gate, entries) {
  for (const [i, entry] of entries.entries()) {
    const res = await gate.k.send(entry.line);
    if (JSON.stringify(res) !== JSON.stringify(entry.res)) throw new Error(`answer differs at operation ${i + 1}`);
  }
  return gate.dump();
}

// Use the interrupted turn as the ownership check, including when its record is missing.
export function interruptedSwarm(turn) {
  if (!turn || turn.kind !== 'swarm' || turn.outcome !== 'interrupted') return null;
  return { turnId: turn.id, runId: turn.events?.find((e) => e.type === 'swarm.start')?.id || null };
}

export async function inspectResume(s, turn, settings, { keepGate = false, runId = null } = {}) {
  const interrupted = interruptedSwarm(turn);
  if (interrupted && !interrupted.runId) interrupted.runId = runId;
  const no = (reason) => ({ ...interrupted, status: 'interrupted', resumable: false, reason });
  if (!interrupted?.runId) return no('missing');
  const record = loadSwarmRecord(interrupted.runId);
  if (!record || record.id !== interrupted.runId || record.turnId !== turn.id || record.sessionId !== s.id) return no('missing');
  if (record.continuedBy) return no('continued');
  if (record.status !== 'interrupted' || record.finalizing) return no('finalizing');
  if (!record.journal || !record.merger || !record.folderStamp || !record.sharedHead) return no('missing');
  if (!record.cfg || !Array.isArray(record.criteria) || !Array.isArray(record.tasks) || !record.limits ||
      !Array.isArray(record.agents) || !record.agents.some((a) => a.id === record.leader) ||
      ![record.activeMs, record.turns, record.clock, record.savedAt, record.limits.timeLimitMin, record.limits.tasks, record.limits.turns]
        .every((value) => Number.isSafeInteger(value) && value >= 0) ||
      !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(record.sharedHead)) return no('state');
  if (record.limitReason || (record.limits?.turns > 0 && record.turns >= record.limits.turns) || record.tasks?.length >= record.limits?.tasks ||
      (record.limits?.timeLimitMin && record.activeMs >= record.limits.timeLimitMin * 60000)) return no('limit');
  if (s.permission === 'read') return no('read-only');
  if (!Array.isArray(record.models) || record.models.length < 2 || record.models.length > SWARM_MAX_AGENTS ||
      record.models.length !== record.agents.length) return no('model');
  // The registry probes the original harnesses at boot. A LOG opened during that check can wait for it.
  const checking = new Set(record.models.map((ref) => settings.resolve(ref))
    .filter((model) => model?.provider === 'harness' && model.reason === 'checking').map((model) => model.harness));
  await Promise.all([...checking].map((id) => settings.harness?.refresh(id)));
  if (record.models.some((ref) => !settings.resolve(ref)?.ready)) return no('model');
  let iso;
  let sp = null;
  try {
    if (folderKey(s.workspace) !== folderKey(record.workspace)) return no('folder');
    iso = await detect(s.workspace);
    if (record.savepoint) {
      const meta = readMeta(record.savepoint);
      if (!meta || meta.sessionId !== s.id || meta.status !== 'kept' || !meta.interrupted) return no('savepoint');
      if (iso.isolationReason !== 'notRepo' || folderKey(meta.folder) !== folderKey(s.workspace)) return no('folder');
      const dir = path.join(SAVEPOINTS_DIR, record.savepoint);
      sp = { id: record.savepoint, dir, gitDir: path.join(dir, 'git'), base: meta.base, folder: meta.folder, meta, linked: meta.linked || [] };
      iso = { isolation: 'savepoint', repo: sp.gitDir, baseCommit: sp.base, sub: '', branch: '' };
    } else if (iso.isolation !== 'worktree') return no('folder');
    if (await folderStamp(s.workspace, iso, sp) !== record.folderStamp) return no('folder');
    const dirArgs = sp ? ['--git-dir', sp.gitDir] : [];
    const opts = { cwd: iso.repo, lock: iso.repo };
    const head = await git([...dirArgs, 'rev-parse', '--verify', '-q', record.sharedHead + '^{commit}'], opts);
    const ref = await git([...dirArgs, 'rev-parse', '--verify', '-q', `refs/heads/crunch-code/swarm-${record.id}/shared`], opts);
    if (head.code || head.stdout.trim() !== record.sharedHead ||
      (ref.code ? record.sharedHead !== (record.sharedSeed || iso.baseCommit) : ref.stdout.trim() !== record.sharedHead)) return no('files');
  } catch {
    return no(record.savepoint ? 'savepoint' : 'folder');
  }
  let log;
  try {
    log = loadJournal(record);
  } catch {
    return no('journal');
  }
  let gate;
  try {
    gate = await Gate.open('enforced');
  } catch {
    return no('kernel');
  }
  let retained = false;
  try {
    if (gate.info.version !== log.version) return no('version');
    const dump = await replaySwarmEntries(gate, log.entries);
    const merger = dump.tasks.find((t) => t.id === record.merger.m);
    const saved = new Map(record.tasks);
    const tasks = dump.tasks.filter((t) => t.id !== record.merger.m);
    if (merger?.status !== 'running' || merger.owner !== '@merge' || merger.epoch !== record.merger.epoch ||
      tasks.length !== saved.size || tasks.some((t) => {
        const meta = saved.get(t.id);
        return !meta || (t.status === 'done' && (!t.merged || !meta.integrated)) ||
          (!!meta.cancelled && t.status !== 'cancelled') ||
          t.artifacts.some((name) => !Object.hasOwn(meta.artifacts, name));
      })) return no('state');
    const cancelled = tasks.filter((t) => t.status === 'cancelled').length;
    const restoredTasks = record.tasks.map(([id, meta]) => {
      const kt = tasks.find((t) => t.id === id);
      if (kt && kt.status === 'cancelled') {
        return [id, { ...meta, cancelled: meta.cancelled || { by: record.leader || '', reason: '', at: record.savedAt || 0 }, final: true, failed: false }];
      }
      return [id, meta];
    });
    const view = { ...interrupted, status: 'interrupted', resumable: true, tasks: { done: tasks.filter((t) => t.status === 'done').length, total: tasks.length, ...(cancelled ? { cancelled } : {}) }, turns: record.turns, limits: record.limits };
    if (!keepGate) return view;
    retained = true;
    return { ...view, record: { ...record, tasks: restoredTasks }, gate, dump, entries: log.entries, iso, sp };
  } catch {
    return no('replay');
  } finally {
    if (!retained) gate.close();
  }
}
