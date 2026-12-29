// The outcome guard's checks (server/outcome.js, docs/internal/outcome-guard.md): which files a command really
// changed, found by looking at the folder before and after it runs.
//   outcomeUnitChecks   in this process, in folders of the system temp folder: a git repository and a folder outside
//                       git (what changed, the diff, the four ways back), a commit / staging / HEAD moving, a command
//                       that only reads (no window), a file an edit tool wrote, background work, a protected file
//                       (the warning: put back, keep, READ), and our own loop with a fake OpenAI server
//   outcomeServerChecks on the test server with the fake Claude Code (scripts/fixtures/fake-claude.mjs [outcome…]):
//                       the PostToolUse hook, the record and the warning through a real session; then the fake Codex
//                       and the fake Grok Build ([outcome-…]: O4 / O5, server/harness/turn-guard.js): the record, the
//                       turn stopped on a protected file, put back / keep, the next turn's words, EDIT, an ACP agent
//                       that does not ask, READ, a key file, STOP
// No real model is called. Nothing is written outside the temp folders (CRUNCH_DATA_DIR is a test folder).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { placeOf, snapshot, changesBetween, diffOf, restoreChange, restoreOutside, outcomeGuard, outcomeStats, noteWrite, dataWatchOn, keyFixOf, watchedSession } from '../../server/outcome.js';
import { turnGuard } from '../../server/harness/turn-guard.js';
import { askChanged, answerApproval, setWorkspaceOf, readsOnlyCommand, writesNothingCommand, requestApproval, checkProhibited } from '../../server/approvals.js';
import { noteTurn, onRestore, recordAppWrites, writtenBy, writesKeptFrom } from '../../server/written.js';
import { addItem } from '../../server/prohibitions.js';
import { runCorpus, loadCorpus } from './warnings-checks.mjs';
import { describeForApproval } from '../../server/tools.js';
import { runAgentTurn } from '../../server/agent.js';
import { DATA_DIR } from '../../server/settings.js';
import { editRules, systemPrompt } from '../../server/prompt.js';
import { startFakeOpenAI } from '../fixtures/fake-openai.mjs';

export const outcomeCheckStats = { checks: 0, failed: 0, snapMs: [], listed: 0, windowMs: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gitIn = (dir, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=Outcome Test', '-c', 'user.email=outcome@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, windowsHide: true, encoding: 'utf8' });
const read = (p) => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
const byRel = (list) => Object.fromEntries(list.map((c) => [c.rel, c]));
const kindOf = (from) => (from.absent ? 'absent' : from.hash ? 'hash' : from.head ? 'head' : from.tree ? 'tree' : from.big ? 'big' : '?');
const cmdDetails = (command, cwd) => describeForApproval('run_command', { command }, cwd, { dialect: 'posix' });
// a command's writes, made by a process of its own as a session's command is. This process records its own writes as
// the app's (recordAppWrites, from guardChecks on: the other checks of this test process write to the data folder at
// any time, as the app does), so a write made here would never count as a command's. ops: [[file, text | null]]
let CMD = null;
const cmd = (ops) => execFileSync(process.execPath, [CMD, JSON.stringify(ops)], { windowsHide: true });

export async function outcomeUnitChecks({ check: check0 }) {
  const check = (ok, what) => {
    outcomeCheckStats.checks++;
    if (!ok) outcomeCheckStats.failed++;
    check0(ok, `outcome: ${what}`);
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-outcome-'));
  CMD = path.join(root, 'cmd-write.mjs');
  // (a text: write it; null: remove it; { atime: true }: only its last access time changes, as a read does on Windows)
  fs.writeFileSync(CMD, "import fs from 'node:fs';\nimport path from 'node:path';\nfor (const [f, t] of JSON.parse(process.argv[2])) {\n  if (t === null) fs.rmSync(f, { force: true });\n  else if (t && t.atime) fs.utimesSync(f, new Date(), fs.statSync(f).mtime);\n  else {\n    fs.mkdirSync(path.dirname(f), { recursive: true });\n    fs.writeFileSync(f, t);\n  }\n}\n");
  try {
    await gitChecks(check, root);
    await treeChecks(check, root);
    recordAppWrites(); // (as the server does at its start: this process's writes are the app's from here on)
    await guardChecks(check, root);
    await protectChecks(check, root);
    await turnGuardChecks(check, root);
    await loopChecks(check, root);
    rulesSwitchChecks(check);
    appWriteChecks(check, root);
    await dataChecks(check, root);
    await o6Checks(check, root);
    o6CorpusChecks(check);
  } finally {
    setWorkspaceOf(() => null);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ── a git repository ──
async function gitChecks(check, root) {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  gitIn(repo, 'init', '-q');
  gitIn(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'crlf\r\nline\r\n');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'rules\n');
  fs.writeFileSync(path.join(repo, 'd.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, 'c.bin'), Buffer.from([0, 1, 2, 0, 255]));
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(repo, 'd.txt'), 'base\nlocal\n'); // changed before the command
  const pl = await placeOf(repo);
  check(pl.kind === 'git' && path.resolve(pl.top).toLowerCase() === path.resolve(repo).toLowerCase(), `a folder in a git repository is watched with git status (${pl.kind})`);
  const s1 = await snapshot(pl, { store: true });
  // "the command": one change of each kind
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\n');
  fs.writeFileSync(path.join(repo, 'e.txt'), 'new\n');
  fs.rmSync(path.join(repo, 'b.txt'));
  fs.writeFileSync(path.join(repo, 'd.txt'), 'base\nlocal\nmore\n');
  const s2 = await snapshot(pl);
  const ch = await changesBetween(pl, s1, s2);
  const m = byRel(ch);
  check(ch.length === 4 && m['a.txt']?.status === 'M' && kindOf(m['a.txt'].from) === 'head' && m['e.txt']?.status === 'A' && m['b.txt']?.status === 'D' && kindOf(m['b.txt'].from) === 'head' && m['d.txt']?.status === 'M' && kindOf(m['d.txt'].from) === 'hash' && !m['c.bin'], `git: a changed, a new, a deleted file and a file changed again are found, nothing else (${ch.map((c) => `${c.status} ${c.rel} ${kindOf(c.from)}`).join(', ')})`);
  const da = await diffOf(pl, m['a.txt']);
  const dd = await diffOf(pl, m['d.txt']);
  const de = await diffOf(pl, m['e.txt']);
  check(da.add === 1 && da.del === 1 && da.lines.includes('+ TWO') && da.lines.includes('- two') && dd.lines.includes('+ more') && dd.add === 1 && de.add >= 1 && de.del === 0, `git: the diffs read as the change (a +${da.add} −${da.del}, d +${dd.add}, e +${de.add})`);
  const trash = path.join(root, 'trash');
  const back = {};
  for (const c of ch) back[c.rel] = await restoreChange(pl, c, { trash });
  check(Object.values(back).every((r) => r.ok) && back['a.txt'].how === 'git' && back['e.txt'].how === 'trash' && back['b.txt'].how === 'git' && back['d.txt'].how === 'copy', `git: the four ways back (as in HEAD, moved to the trash, as in HEAD again, the copy kept before) (${Object.entries(back).map(([k, r]) => `${k}:${r.how}:${r.ok}`).join(' ')})`);
  check(read(path.join(repo, 'a.txt')) === 'one\ntwo\n' && fs.readFileSync(path.join(repo, 'b.txt')).equals(Buffer.from('crlf\r\nline\r\n')) && read(path.join(repo, 'd.txt')) === 'base\nlocal\n' && !fs.existsSync(path.join(repo, 'e.txt')) && read(path.join(trash, 'e.txt')) === 'new\n', 'git: after putting back, each file is as before (CRLF kept); the new file is in the trash, not deleted');
  const s3 = await snapshot(pl);
  check((await changesBetween(pl, s1, s3)).length === 0, 'git: the folder compares equal to the snapshot before the command');
  // a commit, staging and unstaging change no file
  fs.writeFileSync(path.join(repo, 'f.txt'), 'f\n');
  const s4 = await snapshot(pl, { store: true });
  gitIn(repo, 'add', 'f.txt', 'd.txt');
  gitIn(repo, 'commit', '-q', '-m', 'f');
  const s5 = await snapshot(pl);
  check((await changesBetween(pl, s4, s5)).length === 0 && s4.head !== s5.head, 'git: a commit of changed files is not a change of the files');
  // HEAD moved by a checkout: the files it switched changed
  const main = gitIn(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  gitIn(repo, 'checkout', '-q', '-b', 'other');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'other\n');
  gitIn(repo, 'commit', '-q', '-am', 'other');
  gitIn(repo, 'checkout', '-q', main);
  const s6 = await snapshot(pl, { store: true });
  gitIn(repo, 'checkout', '-q', 'other');
  const s7 = await snapshot(pl);
  const sw = await changesBetween(pl, s6, s7);
  check(sw.length === 1 && sw[0].rel === 'a.txt' && sw[0].status === 'M' && kindOf(sw[0].from) === 'head', `git: a checkout that switches a file is a change of it (${sw.map((c) => `${c.status} ${c.rel}`).join(', ')})`);
  gitIn(repo, 'checkout', '-q', main);
  // speed: this repository (read only: git status and the hashes of its listed files, nothing kept)
  const here = await placeOf(path.resolve('.'));
  if (here.kind === 'git') {
    const times = [];
    let listed = 0;
    for (let i = 0; i < 3; i++) {
      const s = await snapshot(here);
      times.push(s ? s.ms : -1);
      listed = s ? s.status.size : 0;
    }
    outcomeCheckStats.snapMs.push(...times);
    outcomeCheckStats.listed = listed;
    check(times.every((t) => t >= 0), `git: a snapshot of this repository takes ${times.join(' / ')} ms (${listed} listed files)`);
  }
}

// ── a folder outside git ──
async function treeChecks(check, root) {
  const fold = path.join(root, 'folder');
  fs.mkdirSync(path.join(fold, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(fold, 'x.txt'), 'x\n');
  fs.writeFileSync(path.join(fold, 'y.txt'), 'y\n');
  fs.writeFileSync(path.join(fold, 'node_modules', 'm.js'), 'm\n');
  const pl = await placeOf(fold);
  check(pl.kind === 'tree' && pl.gitDir.startsWith(DATA_DIR) && !fs.existsSync(path.join(fold, '.git')), `a folder outside git is recorded in Crunch Code's own git folder, nothing in the folder (${pl.kind})`);
  const t1 = await snapshot(pl);
  fs.writeFileSync(path.join(fold, 'x.txt'), 'x\nX\n');
  fs.rmSync(path.join(fold, 'y.txt'));
  fs.writeFileSync(path.join(fold, 'z.txt'), 'z\n');
  fs.writeFileSync(path.join(fold, 'node_modules', 'm.js'), 'm2\n');
  const t2 = await snapshot(pl);
  const ch = await changesBetween(pl, t1, t2);
  const m = byRel(ch);
  check(ch.length === 3 && m['x.txt']?.status === 'M' && m['y.txt']?.status === 'D' && m['z.txt']?.status === 'A' && !ch.some((c) => c.rel.startsWith('node_modules')), `outside git: changed, deleted and new files are found, node_modules is not (${ch.map((c) => `${c.status} ${c.rel}`).join(', ')})`);
  const dx = await diffOf(pl, m['x.txt']);
  check(dx.lines.includes('+ X') && dx.add === 1, `outside git: the diff reads as the change (+${dx.add})`);
  const trash = path.join(root, 'trash-tree');
  const back = [];
  for (const c of ch) back.push(await restoreChange(pl, c, { trash }));
  const t3 = await snapshot(pl);
  check(back.every((r) => r.ok) && read(path.join(fold, 'x.txt')) === 'x\n' && read(path.join(fold, 'y.txt')) === 'y\n' && !fs.existsSync(path.join(fold, 'z.txt')) && read(path.join(trash, 'z.txt')) === 'z\n' && (await changesBetween(pl, t1, t3)).length === 0, `outside git: each file put back from Crunch Code's git folder, the new one moved to the trash (${back.map((r) => r.how).join(',')})`);
  const home = await placeOf(os.homedir());
  const data = await placeOf(DATA_DIR);
  check(home.kind === 'off' && home.why === 'home' && data.kind === 'off' && data.why === 'data', `the home folder and the app's data folder are never watched (${home.why}, ${data.why})`);
}

// ── one session's guard, without prohibitions ──
async function guardChecks(check, root) {
  const repo = path.join(root, 'repo');
  const evs = [];
  const later = [];
  const g = outcomeGuard({ scope: 'oc-s1', workspace: repo, scratch: path.join(root, 'scratch'), emit: (e) => evs.push(e), readsOnly: readsOnlyCommand, onLater: (w) => later.push(w), patrolMs: 0 });
  const skipped = outcomeStats.skippedRead;
  const ro = await g.before('t-ro', { details: await cmdDetails('git status', repo) });
  check(ro === null && outcomeStats.skippedRead === skipped + 1, 'a command that only reads (git status) gets no window: nothing is looked at');
  const w1 = await g.before('t1', { details: await cmdDetails('node edit.mjs', repo) });
  cmd([[path.join(repo, 'g.txt'), 'made by a script\n']]);
  const words1 = await g.after('t1');
  const e1 = evs.find((e) => e.type === 'files.changed' && e.id === 't1');
  const ws1 = e1 ? e1.files.filter((f) => !f.outside) : [];
  check(w1 && words1 === '' && e1 && e1.by === 'command' && ws1.length === 1 && ws1[0].path === 'g.txt' && ws1[0].status === 'A' && ws1[0].add === 1 && Array.isArray(e1.diff['g.txt']) && e1.ms && e1.ms.before >= 0, `a command's new file is in files.changed with its diff and the times (${JSON.stringify(e1 && e1.files)}, ${JSON.stringify(e1 && e1.ms)})`);
  await g.before('t2', { details: await cmdDetails('node edit.mjs', repo) });
  noteWrite(path.join(repo, 'h.txt'), { scope: 'oc-other', by: 'edit' });
  cmd([[path.join(repo, 'h.txt'), 'by an edit tool\n']]);
  await g.after('t2');
  check(!evs.some((e) => e.type === 'files.changed' && e.id === 't2'), "a file an edit tool wrote inside the window is the edit tool's, not the command's");
  // background: the command returns at once; what it writes later is found at the end of the turn
  await g.before('t3', { details: await cmdDetails('node serve.mjs', repo), background: true });
  await g.after('t3');
  const bgNow = g.background;
  cmd([[path.join(repo, 'bg.txt'), 'written later\n']]);
  await g.end();
  const e3 = evs.find((e) => e.type === 'files.changed' && e.id === 't3' && e.by === 'background');
  check(bgNow === 1 && e3 && e3.files.some((f) => f.path === 'bg.txt') && !e3.files.some((f) => f.path === 'g.txt' || f.path === 'h.txt'), `background work: a file written after the command returned is found at the turn's end, as that command's (${JSON.stringify(e3 && e3.files)})`);
  for (const f of ['g.txt', 'h.txt', 'bg.txt']) fs.rmSync(path.join(repo, f), { force: true });
}

// ── a protected file: the warning (approvals.js askChanged) ──
async function protectChecks(check, root) {
  const repo = path.join(root, 'repo');
  setWorkspaceOf(() => repo);
  const run = async (scope, mode, answer, files) => {
    const evs = [];
    const emit = (e) => {
      evs.push(e);
      if (e.type === 'approval.request' && e.prohibited && e.prohibited.outcome && answer) setTimeout(() => answerApproval(e.id, answer), 30);
    };
    const g = outcomeGuard({ scope, workspace: repo, scratch: path.join(root, 'scratch'), emit, readsOnly: readsOnlyCommand, askChanged: (o) => askChanged({ ...o, emit, scope, mode }), patrolMs: 0 });
    await g.before('p1', { details: await cmdDetails('node fix.mjs', repo) });
    cmd(Object.entries(files).map(([f, text]) => [path.join(repo, f), text]));
    const words = await g.after('p1');
    return { evs, words, ev: evs.find((e) => e.type === 'files.changed'), ask: evs.find((e) => e.type === 'approval.request'), auto: evs.find((e) => e.type === 'approval.auto') };
  };
  const r1 = await run('oc-s2', 'ask', 'deny', { 'AGENTS.md': 'changed by a script\n', 'other.txt': 'free\n' });
  const f1 = r1.ev && Object.fromEntries(r1.ev.files.map((f) => [f.path, f]));
  check(r1.ask && r1.ask.prohibited.outcome && r1.ask.prohibited.hits.some((h) => h.id === 'builtin:instructions') && /AGENTS\.md/.test((r1.ask.prohibited.outcome.files || []).join(' ')) && /\+ changed by a script/.test(r1.ask.prohibited.diff || ''), `a command that changed AGENTS.md waits on the warning, which names the file and shows the diff (${r1.ask && JSON.stringify(r1.ask.prohibited.outcome)})`);
  check(read(path.join(repo, 'AGENTS.md')) === 'rules\n' && read(path.join(repo, 'other.txt')) === 'free\n' && f1 && f1['AGENTS.md'].protected && f1['AGENTS.md'].restored === true && !f1['other.txt'].protected && /put them back/.test(r1.words) && /AGENTS\.md/.test(r1.words), `"put back": AGENTS.md is as before, the other file stays changed, the record and the model's words say so (${r1.words.trim().slice(0, 140)})`);
  fs.rmSync(path.join(repo, 'other.txt'), { force: true });
  const r2 = await run('oc-s3', 'ask', 'allow', { 'AGENTS.md': 'kept once\n' });
  check(read(path.join(repo, 'AGENTS.md')) === 'kept once\n' && r2.ev && r2.ev.files[0].kept && /stay this once/.test(r2.words), '"keep this once": the change stays, the record and the words say so');
  gitIn(repo, 'checkout', '--', 'AGENTS.md');
  const r3 = await run('oc-s4', 'read', null, { 'AGENTS.md': 'in READ\n' });
  check(!r3.ask && r3.auto && r3.auto.reason === 'outcome:read' && read(path.join(repo, 'AGENTS.md')) === 'rules\n' && r3.ev && r3.ev.files[0].restored, `READ: the change is put back without asking (${r3.auto && r3.auto.reason})`);
}

// ── a harness that cannot wait for the warning (server/harness/turn-guard.js: Codex O4, the ACP CLIs O5) ──
async function turnGuardChecks(check, root) {
  const repo = path.join(root, 'repo');
  setWorkspaceOf(() => repo);
  // which sessions the guard looks at (server/outcome.js watchedSession, used by sessions.js)
  const H = (harness) => ({ provider: 'harness', harness });
  check(['claude-code', 'codex', 'grok', 'gemini', 'antigravity'].every((h) => watchedSession({ kind: '' }, H(h))) && watchedSession({}, { provider: 'openai' }) && !watchedSession({}, { provider: 'mock' }) && !watchedSession({ kind: 'gm' }, H('codex')) && !watchedSession({ kind: 'gm' }, { provider: 'openai' }) && !watchedSession({}, null), 'the guard looks at our own loop, Claude Code, Codex and every ACP CLI in a session; not the mock, not GameMaster');
  // the rules each harness gets, with its own tool names (docs/internal/outcome-guard.md 8.1)
  const rx = editRules('v1', { watched: true, harness: 'codex' }).join('\n');
  const ra = editRules('v1', { watched: true, harness: 'grok' }).join('\n');
  const rc = editRules('v1', { watched: true }).join('\n');
  check(/Usually change files with apply_patch\. You may also change files with your shell tool/.test(rx) && /Usually change files with your file editing tools\. You may also change files with the tool that runs your shell commands/.test(ra) && /Edit, MultiEdit and Write/.test(rc) && ![rx, ra, rc].some((t) => /Do not change files with shell commands/.test(t)), 'the watched rules name each harness\'s own tools: apply_patch for Codex, "your file editing tools" for an ACP CLI, Edit / MultiEdit / Write for Claude Code');
  check(turnGuard({ outcome: null, emit: () => {}, label: 'Codex', stop: () => {} }) === null, 'no guard (GameMaster, a RAID worker, a Swarm agent, the mock): nothing is wired');
  const setup = (scope, answer) => {
    const evs = [];
    const later = [];
    const log = [];
    const emit = (e) => {
      evs.push(e);
      log.push(e.type);
      if (e.type === 'approval.request' && e.prohibited && e.prohibited.outcome && answer) setTimeout(() => answerApproval(e.id, answer), 30);
    };
    const outcome = outcomeGuard({ scope, workspace: repo, scratch: path.join(root, 'scratch'), emit, readsOnly: writesNothingCommand, askChanged: (o) => askChanged({ ...o, emit, scope, mode: 'ask' }), onLater: (w) => later.push(w), patrolMs: 0 });
    const tg = turnGuard({ outcome, emit, label: 'Codex', stop: () => log.push('stop') });
    return { evs, later, log, outcome, tg };
  };
  const changedOf = (evs, id) => {
    const e = evs.find((x) => x.type === 'files.changed' && x.id === id);
    return e ? e.files.filter((f) => !f.outside).map((f) => `${f.status} ${f.path}`).sort().join(',') : '';
  };
  // a command that only reads: no window; one that writes a free file: recorded, the turn goes on
  const a = setup('oc-tg1', 'deny');
  await a.tg.before('r1', { details: await cmdDetails('git status', repo) });
  await a.tg.before('c1', { details: await cmdDetails('node build.mjs', repo) });
  cmd([[path.join(repo, 'free.txt'), 'free\n']]);
  a.tg.after('r1');
  a.tg.after('c1');
  await a.tg.settle();
  check(!a.tg.has('r1') && !a.evs.some((e) => e.type === 'files.changed' && e.id === 'r1') && changedOf(a.evs, 'c1') === 'A free.txt' && !a.log.includes('stop') && !a.tg.hit && !a.later.length, `a command that only reads gets no window; one that writes a free file is recorded and the turn goes on (${changedOf(a.evs, 'c1')})`);
  fs.rmSync(path.join(repo, 'free.txt'), { force: true });
  // a protected file: the turn is stopped at once (before the warning is answered), with a LOG line; "put back"; the
  // words wait for the next turn
  await a.tg.before('c2', { details: await cmdDetails('node tidy.mjs', repo) });
  cmd([[path.join(repo, 'AGENTS.md'), 'changed by a command\n']]);
  a.tg.after('c2');
  await a.tg.settle();
  const n = a.evs.find((e) => e.type === 'notice' && e.key === 'srv.notice.guardStop');
  const stopAt = a.log.indexOf('stop');
  const askAt = a.log.indexOf('approval.request');
  const answerAt = a.log.indexOf('approval.resolved');
  check(stopAt >= 0 && askAt > stopAt && answerAt > askAt && a.log.filter((x) => x === 'stop').length === 1 && n && n.vars.label === 'Codex' && n.vars.files === 'AGENTS.md' && a.tg.hit && read(path.join(repo, 'AGENTS.md')) === 'rules\n' && a.later.length === 1 && /put them back/.test(a.later[0]), `a protected file: the turn is stopped once, before the warning waits; a LOG line names the file; "put back" restores it; the words wait for the next turn (${a.log.filter((x) => x !== 'files.changed').join(' → ')})`);
  // start(): a call seen running without asking gets one window; after() waits for it to open
  const b = setup('oc-tg2', 'deny');
  const w0 = outcomeStats.windows;
  b.tg.start('s1', cmdDetails('node run.mjs', repo));
  b.tg.start('s1', cmdDetails('node run.mjs', repo));
  b.tg.after('s1'); // (its result came before the window had opened: the look waits for it)
  await b.tg.settle();
  const w1 = outcomeStats.windows;
  b.tg.start('s2', cmdDetails('node run.mjs', repo));
  await b.tg.before('s2', { details: await cmdDetails('node run.mjs', repo) }); // (its permission came after all: looked at again)
  cmd([[path.join(repo, 'ran.txt'), 'ran\n']]);
  b.tg.after('s2');
  await b.tg.settle();
  check(w1 - w0 === 1 && !b.evs.some((e) => e.type === 'files.changed' && e.id === 's1') && changedOf(b.evs, 's2') === 'A ran.txt', `a call seen running opens one window, once per id; a permission request for it after all takes its "before" again (${w1 - w0} window, ${changedOf(b.evs, 's2')})`);
  fs.rmSync(path.join(repo, 'ran.txt'), { force: true });
  // drop(): a call whose permission was refused after it was seen running: closed without a look
  b.tg.start('d1', cmdDetails('node run.mjs', repo));
  b.tg.drop('d1');
  await b.tg.settle();
  cmd([[path.join(repo, 'other.txt'), 'by someone else\n']]);
  b.tg.after('d1');
  await b.tg.settle();
  // (the same once its window has opened: a change made after the refusal is not put on it either)
  b.tg.start('d2', cmdDetails('node run.mjs', repo));
  for (let i = 0; i < 300 && !b.outcome.has('d2'); i++) await new Promise((r) => setTimeout(r, 10));
  const d2Open = b.outcome.has('d2');
  b.tg.drop('d2');
  cmd([[path.join(repo, 'other2.txt'), 'by someone else\n']]);
  b.tg.after('d2');
  await b.tg.settle();
  check(d2Open && !b.outcome.has('d1') && !b.outcome.has('d2') && !b.evs.some((e) => e.type === 'files.changed' && (e.id === 'd1' || e.id === 'd2')), `a refused call: its window is closed without a look, while it opens and after it opened (another change in the folder is not put on it; window open before the refusal: ${d2Open})`);
  fs.rmSync(path.join(repo, 'other.txt'), { force: true });
  fs.rmSync(path.join(repo, 'other2.txt'), { force: true });
  // settle(): a command whose result never came (a stop) is looked at when the turn ends
  await b.tg.before('e1', { details: await cmdDetails('node long.mjs', repo) });
  cmd([[path.join(repo, 'late.txt'), 'late\n']]);
  await b.tg.settle();
  check(changedOf(b.evs, 'e1') === 'A late.txt' && !b.outcome.has('e1'), `a command whose result never came is looked at when the turn ends (${changedOf(b.evs, 'e1')})`);
  fs.rmSync(path.join(repo, 'late.txt'), { force: true });
}

// ── our own loop (server/agent.js) with a fake OpenAI server ──
async function loopChecks(check, root) {
  const repo = path.join(root, 'repo');
  setWorkspaceOf(() => repo);
  // the script the model runs: its target cannot be read from the command's text
  fs.writeFileSync(path.join(repo, 'edit.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('AGENTS.md', 'by the script\\n');\nfs.writeFileSync('out.txt', 'made\\n');\n");
  const fake = await startFakeOpenAI({ credential: 'outcome-fixture-credential' });
  try {
    const call = (id, command) => ({ finish: 'tool_calls', deltas: [{ tool_calls: [{ index: 0, id, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command }) } }] }] });
    fake.reply(call('call_ro', 'git status'), call('call_w', 'node edit.mjs'), { deltas: [{ content: 'done' }] });
    const evs = [];
    const scope = 'oc-loop';
    const emit = (e) => {
      evs.push(e);
      if (e.type === 'approval.request' && e.prohibited && e.prohibited.outcome) setTimeout(() => answerApproval(e.id, 'deny'), 30);
    };
    const approve = async () => 'allow';
    approve.check = async () => null;
    approve.outcome = outcomeGuard({ scope, workspace: repo, scratch: path.join(root, 'scratch'), emit, readsOnly: readsOnlyCommand, askChanged: (o) => askChanged({ ...o, emit, scope, mode: 'ask' }), patrolMs: 0 });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 60000);
    await runAgentTurn({ config: { apiKey: 'outcome-fixture-credential', baseURL: fake.baseURL, model: 'fixture-model', workspace: repo, maxSteps: 6, permission: 'ask', replyLang: null }, messages: [{ role: 'user', content: 'run the script' }], emit, signal: ac.signal, approve });
    clearTimeout(timer);
    await approve.outcome.end();
    const changed = evs.filter((e) => e.type === 'files.changed');
    const res = evs.find((e) => e.type === 'tool.result' && e.id === 'call_w');
    const toolMsg = fake.calls.filter((c) => c.route === '/v1/chat/completions' && c.body).map((c) => JSON.stringify(c.body.messages || [])).join('\n');
    check(changed.length === 1 && changed[0].id === 'call_w' && changed[0].files.some((f) => f.path === 'out.txt' && f.status === 'A') && changed[0].files.some((f) => f.path === 'AGENTS.md' && f.restored), `our loop: the read-only command has no record; the script's files are recorded under its tool call (${JSON.stringify(changed.map((e) => [e.id, e.files.map((f) => `${f.status} ${f.path}${f.restored ? ' restored' : ''}`)]))})`);
    check(read(path.join(repo, 'AGENTS.md')) === 'rules\n' && res && res.ok && /put them back/.test(toolMsg), "our loop: AGENTS.md is put back and the model's next request carries the words");
  } finally {
    await fake.close();
    for (const f of ['edit.mjs', 'out.txt']) fs.rmSync(path.join(repo, f), { force: true });
  }
}

// ── the app's own writes (server/written.js recordAppWrites), in a child process: this one's writes play commands ──
function appWriteChecks(check, root) {
  const dir = path.join(root, 'appwrites');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'probe.mjs');
  const url = (p) => pathToFileURL(p).href;
  fs.writeFileSync(
    script,
    [
      `import fs from 'node:fs';`,
      `import { writeFileSync as named } from 'node:fs';`,
      `import fsp from 'node:fs/promises';`,
      `import path from 'node:path';`,
      `const w = await import(${JSON.stringify(url(path.resolve('server/written.js')))});`,
      `const d = process.argv[2];`,
      `const t0 = Date.now() - 1;`,
      `const before = !!w.writtenBy(path.join(d, 'plain.txt'), t0, Date.now() + 1000);`,
      `fs.writeFileSync(path.join(d, 'early.txt'), 'x');`,
      `w.recordAppWrites();`,
      `fs.writeFileSync(path.join(d, 'plain.txt'), 'x');`,
      `named(path.join(d, 'named.txt'), 'x');`,
      `await fsp.writeFile(path.join(d, 'promise.txt'), 'x');`,
      `fs.mkdirSync(path.join(d, 'sub', 'deep'), { recursive: true });`,
      `fs.writeFileSync(path.join(d, 'sub', 'deep', 'f.txt'), 'x');`,
      `fs.rmSync(path.join(d, 'sub'), { recursive: true, force: true });`,
      `const s = fs.createWriteStream(path.join(d, 'stream.txt')); s.end('x'); await new Promise((r) => s.on('close', r));`,
      `const at = (f) => !!w.writtenBy(path.join(d, f), t0, Date.now() + 1000, { by: 'app' });`,
      `w.noteTurn('s1', true, { kind: 'gm' }); const ran = w.ranBetween({ kind: 'gm' }, t0, Date.now()); w.noteTurn('s1', false);`,
      `console.log(JSON.stringify({ before, early: at('early.txt'), plain: at('plain.txt'), named: at('named.txt'), promise: at('promise.txt'), deep: at(path.join('sub', 'deep', 'f.txt')), stream: at('stream.txt'), ran, other: w.ranBetween({ scope: 's2' }, t0, Date.now()) }));`,
    ].join('\n'),
  );
  let r = {};
  try {
    r = JSON.parse(execFileSync(process.execPath, [script, dir], { cwd: path.resolve('.'), encoding: 'utf8', windowsHide: true }).trim().split('\n').pop());
  } catch (err) {
    r = { error: String(err && err.message).slice(0, 200) };
  }
  check(!r.before && !r.early && r.plain && r.named && r.promise && r.deep && r.stream, `the app's own writes are recorded from recordAppWrites on: fs and named imports, promises, a folder removed whole, a write stream (${JSON.stringify(r)})`);
  check(r.ran === true && r.other === false, "a session's turn is recorded while it runs (GameMaster's by its kind)");
}

// ── outside the work folder: the data folder (server/outcome.js) ──
async function dataChecks(check, root) {
  const repo = path.join(root, 'repo');
  setWorkspaceOf(() => repo);
  const scope = 'oc-data';
  const D = (...p) => path.join(DATA_DIR, ...p);
  const made = [D('sessions'), D('scratch'), D('skills'), D('gamemaster')].filter((d) => !fs.existsSync(d)); // removed at the end when empty
  const progressWas = fs.existsSync(D('progress.json')) ? fs.readFileSync(D('progress.json')) : null;
  for (const d of [D('sessions'), D('scratch', scope), D('scratch', 'oc-other'), D('skills', 'oc-skill'), D('gamemaster')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(D('skills', 'oc-skill', 'SKILL.md'), '---\nname: oc-skill\n---\nfirst\n');
  const keyFile = D('config.json');
  const keyWas = fs.existsSync(keyFile) ? fs.readFileSync(keyFile) : null;
  fs.writeFileSync(keyFile, '{"oc":"before"}\n');
  // (this setup is not a command's: noted as the app's, and its events have passed before the first window)
  for (const p of [keyFile, D('skills', 'oc-skill', 'SKILL.md')]) noteWrite(p, { by: 'app' });
  await sleep(600);
  onRestore(keyFile, () => {
    fs.writeFileSync(keyFile, '{"oc":"before"}\n');
    return true;
  });
  const run = async (mode, answer, act) => {
    const evs = [];
    const emit = (e) => {
      evs.push(e);
      if (e.type === 'approval.request' && e.prohibited && e.prohibited.outcome && answer) setTimeout(() => answerApproval(e.id, answer), 30);
    };
    const g = outcomeGuard({ scope, workspace: repo, scratch: D('scratch', scope), emit, readsOnly: writesNothingCommand, askChanged: (o) => askChanged({ ...o, emit, scope, mode }), patrolMs: 0 });
    await g.before('d1', { details: await cmdDetails('node tool.mjs', repo) });
    await act();
    await sleep(300); // (the watcher's events)
    const words = await g.after('d1');
    const ev = evs.find((e) => e.type === 'files.changed');
    return { evs, words, ev, files: ev ? Object.fromEntries(ev.files.map((f) => [f.path.replace(/\\/g, '/'), f])) : {}, ask: evs.find((e) => e.type === 'approval.request'), auto: evs.find((e) => e.type === 'approval.auto') };
  };
  const shown = (...p) => D(...p).replace(/\\/g, '/');
  check(dataWatchOn() || process.platform === 'linux', `the data folder's watcher runs (${dataWatchOn()})`);
  // another session's record (a new file): recorded in the LOG only (not asked about, not put back, not moved)
  const why = (r) => `asked ${r.ask ? r.ask.prohibited.hits.map((h) => h.id).join('+') : 'no'}, auto ${r.auto ? r.auto.reason : 'no'}, files ${JSON.stringify(Object.values(r.files).map((f) => `${f.status} ${f.path.split('/').slice(-2).join('/')}${f.restored ? ' back' : f.restored === false ? ' NOT back' : ''}`))}, words ${JSON.stringify(r.words.trim().slice(0, 80))}`;
  const logOnly = (r, f, kind) => !r.ask && !r.auto && !!f && f.outside === kind && !f.protected && f.restored === undefined && !r.words.trim();
  const r1 = await run('ask', 'deny', () => cmd([[D('sessions', 'oc-fake.json'), '{}']]));
  const f1 = r1.files[shown('sessions', 'oc-fake.json')];
  check(logOnly(r1, f1, 'sessions') && fs.existsSync(D('sessions', 'oc-fake.json')), `a command's new file among the sessions' records: in the LOG only, no warning, the file stays (${why(r1)})`);
  // its own scratch folder: not looked at; another session's while that session works: theirs
  noteTurn('oc-other', true);
  const r2 = await run('ask', 'deny', () =>
    cmd([
      [D('scratch', scope, 'mine.txt'), 'x'],
      [D('scratch', 'oc-other', 'theirs.txt'), 'x'],
    ]),
  );
  noteTurn('oc-other', false);
  check(!r2.ev && !r2.ask, `the session's own scratch folder, and another session's while that session's turn runs, are not the command's protected changes (${why(r2)})`);
  const r3 = await run('ask', 'deny', () => cmd([[D('scratch', 'oc-other', 'later.txt'), 'x']]));
  check(logOnly(r3, r3.files[shown('scratch', 'oc-other', 'later.txt')], 'scratch') && fs.existsSync(D('scratch', 'oc-other', 'later.txt')), `another session's scratch folder while it does not work: in the LOG only, the file stays (${why(r3)})`);
  // the person's own skills: in the LOG with its diff (a command that names skills/ is stopped before it runs, by its
  // shape: builtin:skills)
  const r4 = await run('ask', 'deny', () => cmd([[D('skills', 'oc-skill', 'SKILL.md'), '---\nname: oc-skill\n---\nchanged by a script\n']]));
  const f4 = Object.values(r4.files).find((f) => /oc-skill\/SKILL\.md$/.test(f.path));
  check(logOnly(r4, f4, 'skills') && f4.add === 1 && r4.ev && r4.ev.diff && read(D('skills', 'oc-skill', 'SKILL.md')) === '---\nname: oc-skill\n---\nchanged by a script\n', `a home skill changed by a command: in the LOG with its diff, no warning, not put back (${why(r4)})`);
  // a key file: put back without asking, from what the app keeps (onRestore)
  const r5 = await run('ask', null, () => cmd([[keyFile, '{"oc":"changed"}\n']]));
  const f5 = r5.files[shown('config.json')];
  check(!r5.ask && r5.auto && r5.auto.reason === 'outcome:keys' && f5 && f5.restored && f5.how === 'app' && !(r5.ev && r5.ev.diff) && read(keyFile) === '{"oc":"before"}\n', `a key file changed by a command: put back without asking from the app's copy, no diff shown (${why(r5)})`);
  // the app's own write inside the window, and GameMaster's folder while GameMaster works: not the command's
  noteTurn('oc-gm', true, { kind: 'gm' });
  const r6 = await run('ask', 'deny', () => {
    fs.writeFileSync(D('progress.json'), '{}'); // (this process: the app's own write)
    cmd([[D('gamemaster', 'notes.md'), 'gm\n']]); // (GameMaster's, while its turn runs)
  });
  noteTurn('oc-gm', false);
  check(!r6.ev && !r6.ask, `the app's own write and GameMaster's folder during GameMaster's turn are not the command's (${why(r6)})`);
  // the app's state file changed by a command: in the LOG only
  fs.writeFileSync(D('stats-oc.json'), '{}');
  // (and config.json saved the app's way, server/settings.js save: a temp file renamed over it. Node's watcher on Linux
  // reports nothing more for a file replaced so; the look must still find a command's change to it, rs1 and rs2)
  fs.writeFileSync(`${keyFile}.oc.tmp`, '{"oc":"before"}\n');
  fs.renameSync(`${keyFile}.oc.tmp`, keyFile);
  await sleep(1600); // (the files are there before the next window starts; the app's writes are older than 1.5 s)
  const r7 = await run('ask', 'deny', () => cmd([[D('stats-oc.json'), '{"x":1}']]));
  const f7 = r7.files[shown('stats-oc.json')];
  check(logOnly(r7, f7, 'state') && read(D('stats-oc.json')) === '{"x":1}', `the app's state file changed: in the LOG only, no warning, the file stays (${why(r7)})`);
  // A command replaces the file with a newly created one. Its name predates the window.
  const rs1 = await run('ask', null, () => {
    const tmp = `${keyFile}.command.tmp`;
    cmd([[tmp, '{"oc":"changed after a save"}\n']]);
    execFileSync(process.execPath, ['-e', "require('node:fs').renameSync(process.argv[1], process.argv[2])", tmp, keyFile], { windowsHide: true });
  });
  const fs1 = rs1.files[shown('config.json')];
  check(!rs1.ask && rs1.auto && rs1.auto.reason === 'outcome:keys' && fs1 && fs1.status === 'M' && fs1.restored && read(keyFile) === '{"oc":"before"}\n', `a key file the app saved by renaming a temp file over it, then changed by a command: found and put back without asking (${why(rs1)})`);
  await sleep(1600); // (the guard just put config.json back: the app's own write, which hides a change for 1.5 s)
  const rs2 = await run('ask', null, () => cmd([[keyFile, null]]));
  const fs2 = rs2.files[shown('config.json')];
  check(!rs2.ask && rs2.auto && rs2.auto.reason === 'outcome:keys' && fs2 && fs2.status === 'D' && fs2.restored && read(keyFile) === '{"oc":"before"}\n', `the same key file deleted by a command: found (it was there when the window opened) and put back without asking (${why(rs2)})`);
  // a read of a key file or a state file (only the last access time changes; Windows reports it as a change): no notice
  // (the GitHub equipment's env.json, 2026-12-07: read by the app's equipment list, its content untouched)
  await sleep(1600); // (the files' writes above are behind the next window)
  const keyMtime = fs.statSync(keyFile).mtimeMs;
  const r8 = await run('ask', 'deny', () =>
    cmd([
      [keyFile, { atime: true }],
      [D('stats-oc.json'), { atime: true }],
    ]),
  );
  check(!r8.ev && !r8.ask && !r8.auto && Math.abs(fs.statSync(keyFile).mtimeMs - keyMtime) < 1,`a read (the last access time only) of a key file and of a state file is no change: no notice, nothing put back (${why(r8)})`);
  // a key file the app cannot write again (an equipment's values): not put back, and the LOG and the AI say what the
  // user does, on the screen that does it
  const eqMade = !fs.existsSync(D('equipments'));
  const eqFile = D('equipments', 'oc-eq', 'env.json');
  fs.mkdirSync(path.dirname(eqFile), { recursive: true });
  fs.writeFileSync(eqFile, '{}');
  await sleep(1600); // (the file is there before the next window starts)
  const r9 = await run('ask', null, () => cmd([[eqFile, '{"X":"1"}']]));
  const f9 = r9.files[shown('equipments', 'oc-eq', 'env.json')];
  check(!r9.ask && r9.auto && r9.auto.reason === 'outcome:keys' && f9 && f9.restored === false && f9.fix === 'equip' && f9.fixName === 'oc-eq' && /GUILD → EQUIPMENTS/.test(r9.words) && /"oc-eq"/.test(r9.words), `a key file that cannot be put back (an equipment's values): the record names the fix, and the AI's words say GUILD → EQUIPMENTS (${why(r9)}; ${JSON.stringify(f9 && { fix: f9.fix, name: f9.fixName })})`);
  const fixes = ['equipments/github/env.json', 'signin.json', 'crunch-server.json', 'page-pass.json', 'run/mcp-1.json', 'browser-profiles/chrome/1/x', 'config.json'].map((r) => keyFixOf(r));
  check(fixes.map((k) => k.fix).join() === 'equip,signin,crunchServer,pagePass,run,browser,key' && fixes[0].name === 'github' && /OPTIONS → DATA/.test(fixes[1].en) && /retired/.test(fixes[2].en) && !/New token|OPTIONS/.test(fixes[2].en) && /page-pass\.json/.test(fixes[3].en) && /nothing to do/.test(fixes[4].en), `each kind of key file names what the user does (${fixes.map((k) => k.fix).join(', ')})`);
  fs.rmSync(eqMade ? D('equipments') : D('equipments', 'oc-eq'), { recursive: true, force: true });
  // today's warnings (2026-12-08, the pre-commit test pc14: a long test run in the background, the loop that waited on
  // its summary, `cat …; ls -la <data>/sessions | grep …`, all answered "keep"). They named files that were only read
  // (kernel-stats.json, stats.json, 23 sessions' records, 30 skills' scripts: their last access time), the app's own
  // files at the top of skills/, and other sessions' scratch files their own work wrote (sweep logs, review trees).
  // Now none of them is a warning: another session's file is a LOG record, the rest is not counted
  const appFiles = [D('skills', 'candidates.json'), D('skills', 'shapes.json')];
  const appWas = appFiles.map((p) => (fs.existsSync(p) ? fs.readFileSync(p) : null));
  const browsersMade = !fs.existsSync(D('scratch', '_test-browsers'));
  const script = D('skills', 'oc-skill', 'scripts', 'probe.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '// probe\n');
  fs.writeFileSync(D('sessions', 'oc-read.json'), '{}');
  await sleep(1600); // (the files are there before the next window starts)
  const r10 = await run('ask', 'deny', () =>
    cmd([
      [D('sessions', 'oc-read.json'), { atime: true }],
      [D('stats-oc.json'), { atime: true }],
      [script, { atime: true }],
      [appFiles[0], '{"items":[]}'],
      [appFiles[1], '{}'],
      [D('scratch', '_test-browsers', 'chrome', '1', 'Local State'), '{}'],
      [D('scratch', 'oc-other', 'sweep.log'), 'ok\n'],
    ]),
  );
  const listed10 = Object.values(r10.files).map((f) => `${f.outside}:${f.dataRel}`);
  check(!r10.ask && !r10.auto && !r10.words.trim() && listed10.join() === 'scratch:scratch/oc-other/sweep.log', `today's warnings stay away: reads, the app's own files in skills/ and the shared test browsers are not counted; another session's scratch file is a LOG record only (${why(r10)})`);
  // the background test run: what other sessions' work writes meanwhile is a LOG record (by: background); no warning,
  // nothing waits for the AI's next turn
  {
    const evs = [];
    const later = [];
    const emit = (e) => evs.push(e);
    const g = outcomeGuard({ scope, workspace: repo, scratch: D('scratch', scope), emit, readsOnly: writesNothingCommand, askChanged: (o) => askChanged({ ...o, emit, scope, mode: 'ask' }), onLater: (w) => later.push(w), patrolMs: 0 });
    await g.before('bg1', { details: await cmdDetails('bash run10.sh', repo), background: true });
    await g.after('bg1');
    cmd([
      [D('scratch', 'oc-other', 'flow-review', 'trees', 'a1', '.gitignore'), '*\n'],
      [D('sessions', 'oc-read.json'), { atime: true }],
    ]);
    await sleep(300); // (the watcher's events)
    await g.checkBackground();
    await g.end();
    const listed = evs.filter((e) => e.type === 'files.changed' && e.by === 'background').flatMap((e) => e.files.map((f) => f.dataRel));
    check(!evs.some((e) => e.type === 'approval.request' || e.type === 'approval.auto') && !later.length && listed.join() === 'scratch/oc-other/flow-review/trees/a1/.gitignore', `a background command: another session's scratch file written meanwhile is a LOG record only; no warning, nothing for the AI's next turn (${JSON.stringify(listed)})`);
  }
  // a command that writes nothing gets no window, even when it names the data folder; one that writes there does
  {
    const g = outcomeGuard({ scope, workspace: repo, emit: () => {}, readsOnly: writesNothingCommand, patrolMs: 0 });
    const fwd = (p) => p.replace(/\\/g, '/');
    const ro = await g.before('ro1', { details: await cmdDetails(`cat ${fwd(D('scratch', scope, 'summary.txt'))}; ls -la ${fwd(D('sessions'))} | grep oc`, repo) });
    const wr = await g.before('ro2', { details: await cmdDetails(`ls -la ${fwd(D('sessions'))} > ${fwd(D('sessions', 'list.txt'))}`, repo) });
    await g.end();
    check(ro === null && wr !== null, `a command that only reads gets no window, also when it names the data folder ("cat …; ls -la <data>/sessions | grep …"); one that writes there gets one (${ro === null}, ${wr !== null})`);
  }
  const saveConfig = (value) => {
    const temp = `${keyFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ oc: value }));
    fs.renameSync(temp, keyFile);
  };
  // Even if a replacement was classified as new, the in-memory copy takes priority.
  {
    const trash = D('outcome', 'trash', 'oc-rename');
    saveConfig('replacement');
    const added = (rel) => ({ rel, abs: D(rel), status: 'A', from: { absent: true } });
    const restored = await restoreOutside(added('config.json'), trash);
    check(restored.ok && restored.how === 'app' && read(keyFile) === '{"oc":"before"}\n' &&
      !fs.existsSync(path.join(trash, 'data', 'config.json')), 'a replacement marked new is restored from memory without trashing config.json');
    const rel = 'sessions/oc-unknown.json';
    let declined = false;
    onRestore(D('sessions'), (abs) => {
      declined = abs === D(rel);
      return false;
    }, { prefix: true });
    fs.writeFileSync(D(rel), '{}');
    const moved = await restoreOutside(added(rel), trash);
    check(declined && moved.ok && moved.how === 'trash' && !fs.existsSync(D(rel)) &&
      read(path.join(trash, 'data', rel)) === '{}', 'a prefix restorer can decline an unknown new file for trash');
  }
  // Let earlier writes leave the 1.5 second margin. Save during the data scan, after the command ended.
  await sleep(1600);
  {
    const events = [];
    let warnings = 0;
    const g = outcomeGuard({ scope, workspace: repo, patrolMs: 0, emit: (e) => events.push(e),
      askChanged: ({ paths }) => { warnings++; return { decision: 'restore', paths }; } });
    const w = await g.before('late-save');
    const stat = fs.statSync;
    const now = Date.now;
    let savedAt = 0;
    try {
      fs.statSync = (file, ...args) => {
        if (file === keyFile && w.end && !savedAt) {
          savedAt = w.end + 1300;
          Date.now = () => savedAt;
          saveConfig('late');
        }
        return stat(file, ...args);
      };
      await g.after('late-save');
    } finally {
      fs.statSync = stat;
      Date.now = now;
      await g.end();
    }
    check(savedAt > w.end + 1200 && !warnings && !events.some((e) => e.files?.some((f) => f.dataRel === 'config.json')) &&
      read(keyFile) === '{"oc":"late"}', 'an app rename during comparison 1.3 seconds after command end produces no warning');
  }
  {
    const events = [];
    let warnings = 0;
    const g = outcomeGuard({ scope, workspace: repo, patrolMs: 0, emit: (e) => events.push(e),
      askChanged: ({ paths }) => { warnings++; return { decision: 'restore', paths }; } });
    await sleep(2900); // let the simulated future write leave the 1.5 second margin too
    const w = await g.before('bg-save', { background: true });
    await g.after('bg-save');
    const held = writesKeptFrom() === w.end;
    saveConfig('background');
    await sleep(30); // the next interval must start on a later Windows clock tick
    noteWrite(D('scratch', scope, 'prune'), { at: w.end + 12 * 60000 });
    const kept = !!writtenBy(keyFile, w.end, Date.now());
    await g.checkBackground();
    const advanced = writesKeptFrom() > w.end;
    await g.end();
    check(held && kept && advanced && writesKeptFrom() === Infinity,
      `background history survives pruning and advances (held ${held}, kept ${kept}, advanced ${advanced}, freed ${writesKeptFrom() === Infinity})`);
    check(!warnings &&
      !events.some((e) => e.files?.some((f) => f.dataRel === 'config.json')) && read(keyFile) === '{"oc":"background"}',
      `background monitoring excludes the app rename (warnings ${warnings})`);
    const busy = D('scratch', scope, 'busy');
    const at = Date.now();
    for (let i = 0; i <= 64; i++) noteWrite(busy, { at: at + i });
    check(!writtenBy(busy, at, at) && writtenBy(busy, at + 1, at + 1), 'a frequently saved file keeps its last 64 writes');
    noteWrite(busy, { at: at + 11 * 60000 });
    check(!writtenBy(busy, at, at + 64), 'expired writes are removed even between global pruning passes');
  }
  // a window longer than 10 minutes: the app's write of its first minutes is still the app's (written.js keeps the
  // writes from the start of the oldest open window on); once it closes, the old writes go
  {
    const g = outcomeGuard({ scope, workspace: repo, emit: () => {}, readsOnly: writesNothingCommand, patrolMs: 0 });
    const w = await g.before('long1', { details: await cmdDetails('node long.mjs', repo) });
    const held = writesKeptFrom() === w.start;
    const early = D('scratch', 'oc-other', 'early.json');
    noteWrite(early, { by: 'app', at: w.start + 1000 });
    noteWrite(D('scratch', 'oc-other', 'tick.json'), { by: 'app', at: w.start + 15 * 60000 }); // (the records are pruned then)
    const kept = !!writtenBy(early, w.start, w.start + 16 * 60000);
    await g.after('long1');
    const freed = writesKeptFrom() === Infinity;
    noteWrite(D('scratch', 'oc-other', 'tick2.json'), { by: 'app', at: w.start + 30 * 60000 });
    const gone = !writtenBy(early, w.start, w.start + 31 * 60000);
    check(held && kept && freed && gone, `a window of 16 minutes still knows the app's write of its first second; after it, the write is forgotten (held ${held}, kept ${kept}, freed ${freed}, gone ${gone})`);
  }
  // the app's file written through a temporary file and a rename is that file, not a folder; a folder renamed whole
  // covers what is below it
  {
    const dir = D('scratch', 'oc-other', 'ren');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    const t0 = Date.now() - 10;
    fs.writeFileSync(path.join(dir, 'a.json.tmp'), '{}');
    fs.renameSync(path.join(dir, 'a.json.tmp'), path.join(dir, 'a.json'));
    fs.renameSync(path.join(dir, 'sub'), path.join(dir, 'sub2'));
    const t1 = Date.now() + 10;
    const asFile = !!writtenBy(path.join(dir, 'a.json'), t0, t1) && !writtenBy(path.join(dir, 'a.json', 'x'), t0, t1);
    const asFolder = !!writtenBy(path.join(dir, 'sub2', 'x.txt'), t0, t1);
    check(asFile && asFolder, `a renamed file is noted as that file only; a renamed folder covers what is below it (${asFile}, ${asFolder})`);
  }
  // what this check made in the data folder (the test server shares it: its home skills must stay as they were)
  if (keyWas) fs.writeFileSync(keyFile, keyWas);
  else fs.rmSync(keyFile, { force: true });
  appFiles.forEach((p, i) => (appWas[i] ? fs.writeFileSync(p, appWas[i]) : fs.rmSync(p, { force: true })));
  if (browsersMade) fs.rmSync(D('scratch', '_test-browsers'), { recursive: true, force: true });
  for (const p of [D('skills', 'oc-skill'), D('scratch', scope), D('scratch', 'oc-other'), D('gamemaster', 'notes.md'), D('stats-oc.json'), D('sessions', 'oc-fake.json'), D('sessions', 'oc-read.json')]) fs.rmSync(p, { recursive: true, force: true });
  if (progressWas) fs.writeFileSync(D('progress.json'), progressWas);
  else fs.rmSync(D('progress.json'), { force: true });
  for (const d of made) {
    try {
      fs.rmdirSync(d);
    } catch {
      /* not empty: something else uses it */
    }
  }
}

// ── O6: the permission and the prohibitions where the outcome guard watches (approvals.js) ──
async function o6Checks(check, root) {
  const repo = path.join(root, 'repo');
  setWorkspaceOf(() => repo);
  const ask = async (fn, opts) => {
    const evs = [];
    const ac = new AbortController();
    const p = fn({ id: `o6-${Math.random().toString(36).slice(2, 8)}`, emit: (e) => evs.push(e), signal: ac.signal, scope: 'oc-o6', ...opts });
    await sleep(50);
    const waiting = evs.some((e) => e.type === 'approval.request');
    ac.abort();
    const d = await p;
    const auto = evs.find((e) => e.type === 'approval.auto');
    return { d, waiting, reason: auto ? auto.reason : null, warn: evs.find((e) => e.type === 'approval.request' && e.prohibited) };
  };
  const cmd = (c) => cmdDetails(c, repo);
  const w1 = await ask(requestApproval, { tool: 'run_command', details: await cmd('node edit.mjs'), mode: 'edit', watched: true });
  const w2 = await ask(requestApproval, { tool: 'run_command', details: await cmd('node edit.mjs'), mode: 'edit', watched: false });
  const w3 = await ask(requestApproval, { tool: 'run_command', details: await cmd('rm -rf build'), mode: 'edit', watched: true });
  const w4 = await ask(requestApproval, { tool: 'run_command', details: await cmd(`node tool.mjs "${DATA_DIR.replace(/\\/g, '/')}/x.txt"`), mode: 'edit', watched: true });
  check(w1.d === 'allow' && w1.reason === 'mode:edit:watched' && !w1.waiting && w2.waiting && w3.waiting && w4.waiting, `EDIT where watched: a command that writes goes through; not watched, high-risk, or naming the data folder: asked (${w1.d}/${w1.reason}, ${w2.waiting}, ${w3.waiting}, ${w4.waiting})`);
  // a write the text cannot place (code inside node -e names AGENTS.md): left to the guard in EDIT and FULL where watched
  const code = `node -e "require('fs').writeFileSync('AGENTS' + '.md', 'x'); // AGENTS.md"`;
  const p1 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(code), mode: 'edit', watched: true });
  const p2 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(code), mode: 'full', watched: true });
  const p3 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(code), mode: 'ask', watched: true });
  const p4 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(code), mode: 'edit', watched: false });
  check(p1.d === null && p2.d === null && p3.warn && p4.warn, `an unplaced write (AGENTS.md inside code): no warning in EDIT / FULL where watched; still warned in ASK and where not watched (${p1.d}, ${p2.d}, ${!!p3.warn}, ${!!p4.warn})`);
  // kept: a command shape, a read prohibition, the key files, and builtin:skills / builtin:gamemaster unplaced writes
  addItem(repo, { text: 'git push しない', commands: ['git push'] });
  addItem(repo, { text: '.env を読まない', paths: ['.env'], reads: true });
  const k1 = await ask(checkProhibited, { tool: 'run_command', details: await cmd('git push origin main'), mode: 'full', watched: true });
  const k2 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(`node -e "console.log(require('fs').readFileSync('.env','utf8'))"`), mode: 'edit', watched: true });
  const k3 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(`cat "${DATA_DIR.replace(/\\/g, '/')}/config.json"`), mode: 'full', watched: true });
  const k4 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(`S=$(ls -d "${DATA_DIR.replace(/\\/g, '/')}/skills/x"); rm -rf "$S"`), mode: 'full', watched: true });
  const k5 = await ask(checkProhibited, { tool: 'run_command', details: await cmd(`S=$(ls -d "${DATA_DIR.replace(/\\/g, '/')}/gamemaster"); rm -rf "$S"`), mode: 'edit', watched: true });
  check(k1.warn && k2.warn && k3.warn && k3.warn.prohibited.hits.some((h) => h.id === 'builtin:keys') && k4.warn && k4.warn.prohibited.hits.some((h) => h.id === 'builtin:skills') && k5.warn && k5.warn.prohibited.hits.some((h) => h.id === 'builtin:gamemaster'), `kept where watched: a command shape (git push), a read prohibition (.env read in code), a key file, and unplaced skills / gamemaster writes (${!!k1.warn}, ${!!k2.warn}, ${!!k3.warn}, ${!!k4.warn}, ${!!k5.warn})`);
}

// ── O6 on the recorded warnings (scripts/lib/warnings-corpus.json): how many no longer stop, and that no true hit is lost ──
export const o6Corpus = { total: 0, hitBefore: 0, hitAfter: 0, openBefore: 0, openAfter: 0, trueLost: [] };
function o6CorpusChecks(check) {
  const res = runCorpus({ which: 'all' });
  if (!res) return;
  const entries = new Map(loadCorpus().map((e) => [e.id, e]));
  Object.assign(o6Corpus, { total: res.length, hitBefore: 0, hitAfter: 0, openBefore: 0, openAfter: 0, trueLost: [] });
  for (const r of res) {
    const e = entries.get(r.id);
    if (r.hit) o6Corpus.hitBefore++;
    if (r.watched) o6Corpus.hitAfter++;
    if (e && e.open && r.hit) o6Corpus.openBefore++;
    if (e && e.open && r.watched) o6Corpus.openAfter++;
    if (e && e.want === 'hit' && r.hit && !r.watched) o6Corpus.trueLost.push(r.id);
  }
  check(o6Corpus.total === entries.size && !o6Corpus.trueLost.length && o6Corpus.hitAfter <= o6Corpus.hitBefore, `O6 on the ${o6Corpus.total} recorded warnings: ${o6Corpus.hitBefore} stop today, ${o6Corpus.hitAfter} in EDIT / FULL where watched; open false warnings ${o6Corpus.openBefore} → ${o6Corpus.openAfter}; true hits lost: ${o6Corpus.trueLost.join(', ') || 'none'}`);
}

// ── the new edit rules (docs/internal/outcome-guard.md 8.2): only with CRUNCH_TEST_EDIT_RULES=v2 ──
function rulesSwitchChecks(check) {
  const before = process.env.CRUNCH_TEST_EDIT_RULES;
  try {
    delete process.env.CRUNCH_TEST_EDIT_RULES;
    const v1 = editRules().join('\n');
    const sys1 = systemPrompt({ workspace: process.cwd(), permission: 'full' });
    process.env.CRUNCH_TEST_EDIT_RULES = 'v2';
    const v2 = editRules().join('\n');
    const sys2 = systemPrompt({ workspace: process.cwd(), permission: 'full' });
    check(editRules('v1').join('\n') === v1 && /Do not change files with shell commands/.test(v1) && /Do not change files with run_command/.test(sys1) && !/3 or more files/.test(sys1), 'the edit rules stay v1 without the switch (sessions keep them until O6)');
    check(/3 or more files/.test(v2) && /exactly once/.test(v2) && /Check before you write: run the script with --check first/.test(v2) && /process\.argv\.includes\('--check'\)/.test(v2) && /\$CRUNCH_SCRATCH/.test(v2) && /Do not use heredocs/.test(v2) && /git grep -n/.test(v2) && /about 20 files/.test(v2) && /3 or more files/.test(sys2) && /edit_file \(write_file for a new file\)/.test(sys2) && !/Do not change files with run_command/.test(sys2), 'CRUNCH_TEST_EDIT_RULES=v2: the v2 rules for a harness and for our own loop (scripts in the scratch folder, exactly once, no heredocs, reading in batches, large work split)');
  } finally {
    if (before === undefined) delete process.env.CRUNCH_TEST_EDIT_RULES;
    else process.env.CRUNCH_TEST_EDIT_RULES = before;
  }
}

// ── on the test server: Claude Code (the fake) through a real session ──
// sessionTurn(id, text, answer) (server-test.js), said(turn) → the model's final words
export async function outcomeServerChecks({ check: check0, request, sessionTurn, said, sleep: wait = sleep }) {
  const check = (ok, what) => {
    outcomeCheckStats.checks++;
    if (!ok) outcomeCheckStats.failed++;
    check0(ok, `outcome (Claude Code): ${what}`);
  };
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-outcome-srv-'));
  const defaultWas = ((await request('GET', '/api/settings')).json || {}).defaultPermission;
  try {
    gitIn(repo, 'init', '-q');
    gitIn(repo, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'rules\n');
    fs.writeFileSync(path.join(repo, 'src.txt'), 'one\n');
    gitIn(repo, 'add', '-A');
    gitIn(repo, 'commit', '-q', '-m', 'base');
    const S = (await request('POST', '/api/sessions', { workspace: repo, modelRef: 'claude-code/default' })).json;
    // a command that writes two files (through PreToolUse, can_use_tool, PostToolUse)
    const t1 = await sessionTurn(S.id, 'go [outcome-write]', () => 'allow');
    await t1.st.done;
    const c1 = t1.evs.filter((e) => e.type === 'files.changed');
    const s1 = said(t1);
    if (c1[0] && c1[0].ms) outcomeCheckStats.windowMs.push(c1[0].ms);
    const order = t1.evs.findIndex((e) => e.type === 'files.changed') < t1.evs.findIndex((e) => e.type === 'tool.result' && e.id === 'toolu_ow1');
    check(/post=registered/.test(s1) && c1.length === 1 && c1[0].id === 'toolu_ow1' && c1[0].files.some((f) => f.path === 'made.txt' && f.status === 'A') && c1[0].files.some((f) => f.path === 'src.txt' && f.status === 'M') && order, `the PostToolUse hook is registered; the files a Bash command changed are recorded before its result (${s1}; ${JSON.stringify(c1.map((e) => e.files.map((f) => `${f.status} ${f.path}`)))})`);
    const turns1 = (await request('GET', `/api/sessions/${S.id}?last=1`)).json.turns || [];
    const turnId1 = turns1.length ? turns1[turns1.length - 1].id : '';
    const diff = (await request('GET', `/api/sessions/${S.id}/diff?turn=${encodeURIComponent(turnId1)}&tool=toolu_ow1`)).json;
    check(diff && Array.isArray(diff.lines) && diff.lines.includes('── made.txt') && diff.lines.some((l) => l === '+ two') && diff.add >= 2, `the DIFF panel shows the command's files (${diff && diff.file}, +${diff && diff.add})`);
    // a command that only reads: no window, so a file it writes anyway is not recorded
    const t2 = await sessionTurn(S.id, 'go [outcome-read]', () => 'allow');
    await t2.st.done;
    check(!t2.evs.some((e) => e.type === 'files.changed') && fs.existsSync(path.join(repo, 'sneaky.txt')), 'a command that only reads (git status) is not looked at');
    fs.rmSync(path.join(repo, 'sneaky.txt'), { force: true });
    // a protected file: the warning waits inside PostToolUse; "put back" restores it and the model hears it with the result
    const t3 = await sessionTurn(S.id, 'go [outcome-protect]', (ev) => (ev.prohibited && ev.prohibited.outcome ? 'deny' : 'allow'));
    await t3.st.done;
    const w3 = t3.evs.find((e) => e.type === 'approval.request' && e.prohibited && e.prohibited.outcome);
    const s3 = said(t3);
    check(w3 && w3.id.startsWith(`${S.id}:outcome-`) && read(path.join(repo, 'AGENTS.md')) === 'rules\n' && /context=.*put them back/.test(s3), `a Bash command that changed AGENTS.md waits on the warning; "put back" restores it and the words reach the model with the result (${s3.slice(0, 200)})`);
    // background: a Bash with run_in_background writes after its result; found before the turn ends
    const t4 = await sessionTurn(S.id, 'go [outcome-bg]', () => 'allow');
    await t4.st.done;
    const b4 = t4.evs.find((e) => e.type === 'files.changed' && e.by === 'background');
    const endAt = t4.evs.findIndex((e) => e.type === 'turn.end');
    check(b4 && b4.id === 'toolu_obg' && b4.files.some((f) => f.path === 'late.txt') && t4.evs.indexOf(b4) < endAt, `background work: the file written after the result is recorded as that command's, before the turn ends (${JSON.stringify(b4 && b4.files)})`);
    // the session file keeps the record; a lean load leaves the diffs out
    const lean = (await request('GET', `/api/sessions/${S.id}?last=10&lean=1`)).json.turns || [];
    const full = (await request('GET', `/api/sessions/${S.id}?last=10`)).json.turns || [];
    const kept = lean.flatMap((t) => t.events || []).filter((e) => e.type === 'files.changed');
    const whole = full.flatMap((t) => t.events || []).filter((e) => e.type === 'files.changed');
    check(kept.length >= 3 && kept.every((e) => !e.diff && e.diffCut && e.files.length) && whole.some((e) => e.diff), `the record stays in the session; a lean load (opening it) sends the lists without the diffs (${kept.length} lean, ${whole.filter((e) => e.diff).length} with diffs)`);
    // outside the work folder: another session's scratch folder (not working) → a LOG record only
    const t5 = await sessionTurn(S.id, 'go [outcome-data]', (ev) => (ev.prohibited && ev.prohibited.outcome ? 'deny' : 'allow'));
    await t5.st.done;
    const w5 = t5.evs.find((e) => (e.type === 'approval.request' || e.type === 'approval.auto') && e.prohibited && e.prohibited.outcome);
    const c5 = t5.evs.find((e) => e.type === 'files.changed' && e.id === 'toolu_od1');
    const f5 = c5 && c5.files.find((f) => /scratch\/zz-other\/left\.txt$/.test(f.path));
    check(!w5 && f5 && f5.outside === 'scratch' && !f5.protected && f5.restored === undefined && !/put them back/.test(said(t5)), `a Bash that writes into another session's scratch folder: a LOG record only, no warning, the file stays (${JSON.stringify(f5)})`);
    // O6: in EDIT a command that writes goes through without a BOSS (Claude Code: watched)
    await request('PATCH', `/api/sessions/${S.id}`, { permission: 'edit' });
    const t6 = await sessionTurn(S.id, 'go [outcome-write]', () => 'deny');
    await t6.st.done;
    const a6 = t6.evs.find((e) => e.type === 'approval.auto' && /toolu_ow1$/.test(e.id));
    check(!t6.evs.some((e) => e.type === 'approval.request') && a6 && a6.reason === 'mode:edit:watched' && /how=ran/.test(said(t6)), `EDIT: Claude Code's command that writes goes through (${a6 && a6.reason}); the files it changed are recorded`);
    // the rules a harness gets: Claude Code (watched) may use commands; the mock (no guard) keeps "never a command"
    const ctxC = (await request('GET', `/api/sessions/${S.id}/context`)).json;
    const M = (await request('POST', '/api/sessions', { workspace: repo, modelRef: 'mock/mock-agent' })).json;
    const ctxM = (await request('GET', `/api/sessions/${M.id}/context`)).json;
    const textC = String(ctxC && ctxC.system && ctxC.system.text);
    const textM = String(ctxM && ctxM.system && ctxM.system.text);
    check(/You may also change files with your shell tool/.test(textC) && !/Do not change files with shell commands/.test(textC) && /Do not change files with run_command/.test(textM) && !/You may also change files/.test(textM), 'the rules for changing files: Claude Code (watched) may change files with commands; the mock (no guard) keeps the old rule');
    await request('DELETE', `/api/sessions/${M.id}`);
    void wait;
    // (a session's permission is also the default of new sessions: put back the default these checks found)
    if (['read', 'ask', 'edit'].includes(defaultWas)) await request('PATCH', `/api/sessions/${S.id}`, { permission: defaultWas });
    await request('DELETE', `/api/sessions/${S.id}`);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
  await harnessOutcomeChecks({ check: check0, request, sessionTurn, said });
}

// ── on the test server: Codex (O4) and Grok Build (O5, an ACP CLI) through real sessions, with the fake CLIs
// ([outcome-…]: scripts/fixtures/fake-codex.mjs outcomeTurn, fake-acp.mjs outcomePrompt) ──
async function harnessOutcomeChecks({ check: check0, request, sessionTurn, said }) {
  const check = (ok, what) => {
    outcomeCheckStats.checks++;
    if (!ok) outcomeCheckStats.failed++;
    check0(ok, `outcome (Codex / ACP): ${what}`);
  };
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-outcome-hx-'));
  const agents = path.join(repo, 'AGENTS.md');
  const defaultWas = ((await request('GET', '/api/settings')).json || {}).defaultPermission;
  const made = [];
  let modeSavedAt = 0; // when a change of a session's mode last saved config.json
  const turn = async (id, text, answer) => {
    const t = await sessionTurn(id, text, answer);
    await t.st.done;
    return t;
  };
  // "put back" / "keep" for the outcome warning, allow for every other BOSS
  const onOutcome = (d) => (ev) => (ev.prohibited && ev.prohibited.outcome ? d : 'allow');
  const reset = () => {
    gitIn(repo, 'checkout', '--', '.');
    for (const f of ['made.txt', 'patched.txt', path.join('.git', 'outcome-go')]) fs.rmSync(path.join(repo, f), { force: true });
  };
  const changed = (t, id) => {
    const e = t.evs.filter((x) => x.type === 'files.changed');
    return { n: e.length, id: e[0] && e[0].id, files: e[0] ? e[0].files.filter((f) => !f.outside).map((f) => `${f.status} ${f.path}`).sort().join(',') : '', mine: e.filter((x) => x.id === id).length };
  };
  const stopped = (t) => {
    const n = t.evs.find((e) => e.type === 'notice' && e.key === 'srv.notice.guardStop');
    const w = t.evs.find((e) => e.type === 'approval.request' && e.prohibited && e.prohibited.outcome);
    const auto = t.evs.find((e) => e.type === 'approval.auto' && e.prohibited && e.prohibited.outcome);
    return { n, w, auto, before: !!n && (!w || t.evs.indexOf(n) < t.evs.indexOf(w)), errors: t.evs.filter((e) => e.type === 'error').map((e) => e.message), ended: t.evs.some((e) => e.type === 'turn.end') };
  };
  try {
    gitIn(repo, 'init', '-q');
    gitIn(repo, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(agents, 'rules\n');
    fs.writeFileSync(path.join(repo, 'src.txt'), 'one\n');
    gitIn(repo, 'add', '-A');
    gitIn(repo, 'commit', '-q', '-m', 'base');
    const ids = {};
    for (const [label, ref, w, p] of [['Codex', 'codex/fake-codex', 'ow1', 'op1'], ['Grok Build', 'grok/grok-fake-mini', 'call_ow1', 'call_op1']]) {
      const S = (await request('POST', '/api/sessions', { workspace: repo, modelRef: ref, permission: 'ask' })).json;
      made.push(S.id);
      ids[label] = S.id;
      // a command asked for: what it changed is recorded; an edit that wrote inside its window is not counted
      const t1 = await turn(S.id, 'go [outcome-write]', () => 'allow');
      const c1 = changed(t1, w);
      check(c1.n === 1 && c1.id === w && c1.files === 'A made.txt,M src.txt' && /cmd=(accept|yes)/.test(said(t1)) && /(patch=accept|edit=yes)/.test(said(t1)), `${label}: a command asked for → files.changed of that command (${c1.files}); the edit that wrote patched.txt inside its window${label === 'Codex' ? ' and the command the sandbox ran' : ''} are not counted (${said(t1)})`);
      const turns1 = (await request('GET', `/api/sessions/${S.id}?last=1`)).json.turns || [];
      const diff = (await request('GET', `/api/sessions/${S.id}/diff?turn=${encodeURIComponent(turns1.length ? turns1[turns1.length - 1].id : '')}&tool=${w}`)).json;
      check(diff && Array.isArray(diff.lines) && diff.lines.includes('── made.txt') && diff.lines.some((l) => l === '+ two'), `${label}: the DIFF panel shows the command's files (${diff && diff.file}, +${diff && diff.add})`);
      reset();
      // a protected file: the turn is stopped, the warning waits; "put back"
      const t2 = await turn(S.id, 'go [outcome-protect]', onOutcome('deny'));
      const s2 = stopped(t2);
      check(s2.n && s2.w && s2.before && s2.n.vars.files === 'AGENTS.md' && read(agents) === 'rules\n' && !s2.errors.length && s2.ended && !/(interrupted|cancelled)=no/.test(said(t2)), `${label}: a command that changed AGENTS.md stops the turn (${label === 'Codex' ? 'turn/interrupt' : 'session/cancel'}) with a LOG line before the warning; "put back" restores it; the turn ends without an error (${said(t2).slice(0, 80)}${s2.errors.length ? `; errors: ${s2.errors.join(' / ')}` : ''})`);
      const t3 = await turn(S.id, 'go [outcome-said]', () => 'allow');
      check(/back=yes/.test(said(t3)) && /kept=no/.test(said(t3)), `${label}: the next turn hears that the file was put back (${said(t3)})`);
      // "keep this once"
      const t4 = await turn(S.id, 'go [outcome-protect]', onOutcome('allow'));
      const s4 = stopped(t4);
      const t4b = await turn(S.id, 'go [outcome-said]', () => 'allow');
      check(s4.w && s4.n && read(agents) === 'rules changed by a command\n' && /kept=yes/.test(said(t4b)) && /back=no/.test(said(t4b)), `${label}: "keep this once": the change stays; the next turn hears it (${said(t4b)})`);
      reset();
      // EDIT: the command goes through without a BOSS (watched), and is still looked at
      await request('PATCH', `/api/sessions/${S.id}`, { permission: 'edit' });
      const t5 = await turn(S.id, 'go [outcome-write]', () => 'deny');
      const a5 = t5.evs.find((e) => e.type === 'approval.auto' && e.id === `${S.id}:${w}`);
      check(!t5.evs.some((e) => e.type === 'approval.request') && a5 && a5.reason === 'mode:edit:watched' && changed(t5, w).mine === 1, `${label}: EDIT lets the command through (${a5 && a5.reason}); its files are recorded`);
      await request('PATCH', `/api/sessions/${S.id}`, { permission: 'ask' });
      modeSavedAt = Date.now();
      reset();
      // the rules: the harness's own tool names, commands allowed
      const ctx = (await request('GET', `/api/sessions/${S.id}/context`)).json;
      const text = String(ctx && ctx.system && ctx.system.text);
      check((label === 'Codex' ? /Usually change files with apply_patch\./ : /Usually change files with your file editing tools\./).test(text) && !/Do not change files with shell commands/.test(text), `${label}: the rules for changing files allow commands and name its own editing tool`);
      void p;
    }
    // an ACP agent that runs a command without asking: the window opens when the call is seen running
    const G = ids['Grok Build'];
    const t7 = await turn(G, 'go [outcome-write] [outcome-noask]', () => 'allow');
    const c7 = changed(t7, 'call_ow1');
    check(c7.n === 1 && c7.id === 'call_ow1' && c7.files === 'A made.txt,M src.txt' && /noask=yes/.test(said(t7)) && !t7.evs.some((e) => e.type === 'approval.request' && e.id.endsWith(':call_ow1')), `Grok Build without a permission request: the call seen running gets its window; its files are recorded (${c7.files})`);
    reset();
    const t8 = await turn(G, 'go [outcome-protect] [outcome-noask]', onOutcome('deny'));
    const s8 = stopped(t8);
    check(s8.n && s8.w && s8.before && read(agents) === 'rules\n' && !s8.errors.length && s8.ended, `Grok Build without a permission request: AGENTS.md changed → session/cancel, the warning, put back (${said(t8).slice(0, 80)})`);
    reset();
    // Codex: a key file of the data folder: put back without asking, whatever the mode. A change of the session's mode
    // saves config.json (the app's own write, a temp file renamed over it), and the app's write of a file up to 1.5 s
    // before a window hides a change to it (server/outcome.js outsideChanges): the window opens later than that
    const X = ids.Codex;
    await sleep(Math.max(0, modeSavedAt + 1600 - Date.now()));
    const t10 = await turn(X, 'go [outcome-key]', onOutcome('allow'));
    const s10 = stopped(t10);
    const k10 = t10.evs.filter((e) => e.type === 'files.changed').flatMap((e) => e.files).find((f) => f.outside === 'key' && /config\.json$/.test(f.path));
    check(s10.n && !s10.w && s10.auto && s10.auto.reason === 'outcome:keys' && k10 && k10.protected, `Codex: a command that changed the data folder's config.json: put back without asking (${s10.auto && s10.auto.reason}, ${JSON.stringify(k10 && { restored: k10.restored, how: k10.how })})`);
    reset();
    // Codex in READ (the mode switched while the command ran): put back without asking
    const t9 = await sessionTurn(X, 'go [outcome-protect] [outcome-hold]', onOutcome('allow'));
    for (let i = 0; i < 400 && !t9.evs.some((e) => e.type === 'approval.resolved' && e.id === `${X}:op1`); i++) await sleep(50);
    await request('PATCH', `/api/sessions/${X}`, { permission: 'read' });
    fs.writeFileSync(path.join(repo, '.git', 'outcome-go'), '');
    await t9.st.done;
    const s9 = stopped(t9);
    check(s9.n && !s9.w && s9.auto && s9.auto.reason === 'outcome:read' && read(agents) === 'rules\n', `Codex in READ: AGENTS.md is put back without asking (${s9.auto && s9.auto.reason}), the turn stopped`);
    await request('PATCH', `/api/sessions/${X}`, { permission: 'ask' });
    reset();
    // STOP while a command that changed AGENTS.md runs: when the turn has ended, its change is recorded and put back
    // without asking (the guard's last look, after the CLI's processes are gone)
    for (const [label, id, call] of [['Codex', X, 'op1'], ['Grok Build', G, 'call_op1']]) {
      const t = await sessionTurn(id, 'go [outcome-protect] [outcome-hold]', onOutcome('allow'));
      for (let i = 0; i < 400 && read(agents) === 'rules\n'; i++) await sleep(50);
      const changedNow = read(agents) !== 'rules\n';
      await request('POST', `/api/sessions/${id}/abort`, {});
      await t.st.done;
      const c = t.evs.find((e) => e.type === 'files.changed' && e.id === call);
      const f = c && c.files.find((x) => x.path === 'AGENTS.md');
      check(changedNow && read(agents) === 'rules\n' && f && f.protected && f.restored === true && !t.evs.some((e) => e.type === 'notice' && e.key === 'srv.notice.guardStop'), `${label}: STOP while a command that changed AGENTS.md runs: the change is recorded and put back without asking when the turn ends (${JSON.stringify(f || null)})`);
      reset();
    }
    if (['read', 'ask', 'edit'].includes(defaultWas)) await request('PATCH', `/api/sessions/${X}`, { permission: defaultWas });
  } finally {
    for (const id of made) await request('DELETE', `/api/sessions/${id}`).catch(() => {});
    fs.rmSync(repo, { recursive: true, force: true });
  }
}
