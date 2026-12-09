// The scripted Swarm demo. For Swarm session turns with models, see server/swarm/run.js.
// Mock agents organise themselves around one shared goal. There is no planner: an
// agent posts what it needs ("can someone analyse the DB?"), another one takes it, a third builds on its
// artifact while it is still running, a tester waits for the fix, finds a regression and posts a follow-up
// nobody planned, a free agent picks that up, the first agent pauses to wait for a newer task, then reviews
// everything, and one merger merges. Around the moves it also shows what a Swarm turn shows (server/swarm/run.js):
// the goal's checklist, the commands the agents run, the check command failing once (the follow-up is marked as its
// fix round) and passing, and the goal check at the end. Those are scripted events only (no command runs). Every
// scripted move goes through the kernel in enforced mode
// (server/kernel/gate.js), so two
// agents grabbing the same request at once really are told no, and a test that starts too early really is
// refused. Without a kernel the Swarm does not run.
//
// A run is in memory; its events stream to the arena (web/js/swarm.js) and its kernel moves are kept for
// replay (the same log format as a RAID's kernel.jsonl).
import crypto from 'node:crypto';
import { Gate, GateRefused } from '../kernel/gate.js';
import { saveSwarmLog } from './events.js';

const LEASE = 60000;
const GOAL = { ja: 'Web アプリを速くする', en: 'Make the web app faster' };
const AGENTS = [
  { id: 'A', role: 'scout' },
  { id: 'B', role: 'db' },
  { id: 'C', role: 'fixer' },
  { id: 'D', role: 'tester' },
  { id: 'E', role: 'free' },
];
// what the agents say (the arena shows it as speech; quest log as text)
const SAY = {
  ja: {
    look: '遅いところを探す',
    ask: 'DB のクエリが怪しい。だれか調べて！',
    take: '引き受ける',
    mine: 'こっちも取る！',
    found: 'インデックスが足りない',
    useIt: 'B の見つけたことで直す',
    early: 'テストを始めたい（まだ早い）',
    pause: '分析が終わるまで待つ',
    fixed: '直した',
    slow: '別の処理が遅くなった。追加の仕事を出す',
    free: '空いてる。それやる',
    review: '全部まとめて見る',
    boost: 'いい調子！一気に決めよう',
    backup: '援護する！',
    merge: 'マージする',
    done: '速くなった！',
  },
  en: {
    look: 'Looking for what is slow',
    ask: 'The DB queries look slow. Can someone dig in?',
    take: 'On it',
    mine: 'Mine too!',
    found: 'Missing index found',
    useIt: "Fixing it with B's finding",
    early: 'Starting the test (too early)',
    pause: 'Waiting for the analysis',
    fixed: 'Fixed',
    slow: 'Something else got slow. Posting a follow-up',
    free: "I'm free, I'll take that",
    review: 'Reviewing it all',
    boost: 'Nice pace! Push through!',
    backup: 'Backing you up!',
    merge: 'Merging',
    done: 'Faster!',
  },
};
const TITLES = {
  ja: ['遅い原因を探す', 'DB を分析する', 'クエリを直す', '修正を試す', '回帰を直す', 'まとめてレビュー', 'マージ'],
  en: ['Find what is slow', 'Analyse the DB', 'Fix the queries', 'Test the fix', 'Fix the regression', 'Review it all', 'Merge'],
};
// the goal's checklist, and what the goal check says for each line at the end
const CRITERIA = {
  ja: ['一覧ページが 1 秒以内に開く', 'DB のクエリにインデックスが効いている', '既存のテストがすべて通る', '新しく遅くなった処理がない', 'レビューとマージが済んでいる'],
  en: ['The list page opens within 1 s', 'The DB queries use an index', 'All existing tests pass', 'Nothing else got slower', 'Reviewed and merged'],
};
const EVIDENCE = {
  ja: ['計測 0.4 秒', 'EXPLAIN でインデックスを使用', 'npm test が通過', '回帰は追加の仕事で直した', 'クエリの修正と回帰の修正をマージ'],
  en: ['measured 0.4 s', 'EXPLAIN shows the index', 'npm test passed', 'the follow-up fixed the regression', 'the query fix and the regression fix are merged'],
};
const CHECK = 'npm test';

const runs = new Map();

export function getRun(id) {
  return runs.get(id) || null;
}

export async function startSwarm({ lang = 'ja', speed = 1 } = {}) {
  const gate = await Gate.open('enforced').catch(() => null);
  if (!gate) return { error: 'kernel' };
  const id = `s${crypto.randomBytes(3).toString('hex')}`;
  const run = new SwarmRun({ id, gate, lang: lang === 'en' ? 'en' : 'ja', speed: Math.max(0.1, Math.min(20, Number(speed) || 1)) });
  runs.set(id, run);
  for (const old of [...runs.keys()].slice(0, Math.max(0, runs.size - 5))) runs.delete(old);
  run.play().catch(() => {});
  return { id };
}

class SwarmRun {
  constructor({ id, gate, lang, speed }) {
    Object.assign(this, { id, gate, lang, speed });
    this.events = [];
    this.listeners = new Set();
    this.t0 = Date.now();
    this.epoch = new Map(); // task → its current epoch
    this.done = false;
    this.summary = null;
  }

  emit(ev) {
    const e = { ...ev, t: Date.now() - this.t0, seq: this.events.length };
    this.events.push(e);
    for (const fn of this.listeners) fn(e);
  }

  subscribe(fn, from = 0) {
    for (const e of this.events.slice(from)) fn(e);
    if (this.done) return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  wait(ms) {
    return new Promise((r) => setTimeout(r, ms / this.speed));
  }

  say(agent, key, extra = {}) {
    this.emit({ type: 'swarm.say', agent, text: SAY[this.lang][key], ...extra });
  }

  // one move through the gate; the arena shows a check for a yes and the rule's shield for a no
  async move(agent, fields, task = null) {
    try {
      const res = await this.gate.move(fields, agent);
      this.emit({ type: 'swarm.move', agent, move: fields[0], task });
      return res;
    } catch (err) {
      if (err instanceof GateRefused) {
        this.emit({ type: 'swarm.refused', agent, move: fields[0], task, error: err.error });
        return null;
      }
      throw err;
    }
  }

  async post(agent, title, deps = [], extra = {}) {
    const res = await this.move(agent, ['post', agent, 3, ...deps.map((d) => (d.kind === 'art' ? `art:${d.on}:${d.name}` : `${d.kind}:${d.on}`))]);
    const task = res.id;
    this.emit({ type: 'swarm.post', agent, task, title, deps, ...extra });
    return task;
  }

  // a command an agent ran (scripted: nothing runs)
  cmd(agent, command, ok = true) {
    this.emit({ type: 'swarm.cmd', agent, command, ok });
  }

  async claim(agent, task) {
    const res = await this.move(agent, ['claim', agent, task, LEASE], task);
    if (res) {
      this.epoch.set(task, res.epoch);
      this.emit({ type: 'swarm.status', task, status: 'claimed', agent });
    }
    return !!res;
  }

  async start(agent, task) {
    const ok = !!(await this.move(agent, ['start', agent, task, this.epoch.get(task)], task));
    if (ok) this.emit({ type: 'swarm.status', task, status: 'running', agent });
    return ok;
  }

  async finish(agent, task) {
    await this.move(agent, ['finish', agent, task, this.epoch.get(task), 'ok'], task);
    this.emit({ type: 'swarm.status', task, status: 'done', agent });
  }

  async play() {
    const T = TITLES[this.lang];
    const info = this.gate.info;
    this.emit({ type: 'swarm.start', goal: GOAL[this.lang], agents: AGENTS, kernel: { version: info.version, theorems: info.theorems.length } });
    try {
      // A starts looking around; the goal's checklist comes first
      await this.wait(450);
      this.emit({ type: 'swarm.criteria', agent: 'A', criteria: CRITERIA[this.lang], check: CHECK });
      const t0 = await this.post('A', T[0]);
      await this.claim('A', t0);
      await this.start('A', t0);
      this.say('A', 'look');
      this.cmd('A', 'rg -n "SELECT" src/');
      await this.wait(1150);
      // A asks for help; B and E grab it at the same moment: one holder only
      this.say('A', 'ask');
      const t1 = await this.post('A', T[1]);
      await this.wait(550);
      this.say('B', 'take');
      this.say('E', 'mine');
      const [b, e] = await Promise.all([this.claim('B', t1), this.claim('E', t1)]);
      const winner = b ? 'B' : 'E';
      if (!b && !e) throw new Error('nobody got the DB analysis');
      await this.start(winner, t1);
      this.cmd(winner, 'node scripts/explain.js');
      // A pauses its own (older) task to wait for the newer analysis
      await this.wait(450);
      this.say('A', 'pause');
      const aw = await this.move('A', ['await', 'A', t0, this.epoch.get(t0), `hard:${t1}`], t0);
      if (aw) this.emit({ type: 'swarm.status', task: t0, status: 'blocked', agent: 'A', waitsFor: t1 });
      await this.wait(950);
      this.cmd(winner, 'npm run lint');
      // B finds it and publishes the finding while still working
      this.say(winner, 'found');
      await this.move(winner, ['publish', winner, t1, this.epoch.get(t1), 'index-report'], t1);
      this.emit({ type: 'swarm.publish', agent: winner, task: t1, artifact: 'index-report' });
      await this.wait(500);
      // C needs only the finding: it starts while B is still running
      const t2 = await this.post('C', T[2], [{ on: t1, kind: 'art', name: 'index-report' }]);
      await this.claim('C', t2);
      await this.start('C', t2);
      this.emit({ type: 'swarm.flow', from: winner, to: 'C', artifact: 'index-report' });
      this.say('C', 'useIt');
      await this.move('C', ['acquire', 'C', t2, this.epoch.get(t2), 'x:fs:/wt/t2/src/db.js'], t2);
      this.emit({ type: 'swarm.lock', agent: 'C', task: t2, key: 'src/db.js', on: true });
      this.cmd('C', 'npm run build');
      // D wants to test right away: refused until the fix is done
      await this.wait(500);
      const t3 = await this.post('D', T[3], [{ on: t2, kind: 'hard' }]);
      await this.claim('D', t3);
      this.say('D', 'early');
      await this.start('D', t3); // depsNotMet: the shield
      await this.wait(800);
      await this.finish(winner, t1);
      await this.move('A', ['resume', 'A', t0, this.epoch.get(t0)], t0);
      this.emit({ type: 'swarm.status', task: t0, status: 'running', agent: 'A' });
      this.say('A', 'boost');
      this.cmd('A', 'node scripts/profile.js');
      await this.wait(1050);
      this.say('C', 'fixed');
      this.cmd('C', 'npm test -- db');
      await this.finish('C', t2);
      this.emit({ type: 'swarm.lock', agent: 'C', task: t2, key: 'src/db.js', on: false });
      // now the test may start: the check command fails once
      await this.start('D', t3);
      this.emit({ type: 'swarm.check', state: 'running', command: CHECK, by: 'D', round: 0 });
      await this.wait(1150);
      this.cmd('D', CHECK, false);
      this.emit({ type: 'swarm.check', state: 'failed', command: CHECK, by: 'D', code: 1, ms: 1120, round: 0 });
      // D finds a regression and posts work nobody planned (the fix round of the failed check)
      this.say('D', 'slow');
      const t4 = await this.post('D', T[4], [{ on: t2, kind: 'hard' }], { check: true });
      await this.finish('D', t3);
      await this.wait(450);
      const freeAgent = winner === 'E' ? 'B' : 'E';
      this.say(freeAgent, 'free');
      await this.claim(freeAgent, t4);
      await this.start(freeAgent, t4);
      await this.move(freeAgent, ['acquire', freeAgent, t4, this.epoch.get(t4), 'x:fs:/wt/t4/src/db.js'], t4);
      this.emit({ type: 'swarm.lock', agent: freeAgent, task: t4, key: 'src/db.js', on: true });
      this.say('C', 'backup');
      this.cmd(freeAgent, 'node bench/list-page.js');
      await this.wait(1150);
      this.cmd(freeAgent, 'npm run build');
      await this.finish(freeAgent, t4);
      this.emit({ type: 'swarm.lock', agent: freeAgent, task: t4, key: 'src/db.js', on: false });
      // A is done looking and reviews everything
      await this.finish('A', t0);
      this.say('A', 'review');
      const t5 = await this.post('A', T[5], [{ on: t2, kind: 'hard' }, { on: t3, kind: 'hard' }, { on: t4, kind: 'hard' }]);
      await this.claim('A', t5);
      await this.start('A', t5);
      // the check command again: it passes now
      this.emit({ type: 'swarm.check', state: 'running', command: CHECK, by: 'A', round: 1 });
      await this.wait(1100);
      this.cmd('A', CHECK);
      this.emit({ type: 'swarm.check', state: 'passed', command: CHECK, by: 'A', code: 0, ms: 1080, round: 1 });
      await this.finish('A', t5);
      // one merger merges the fixes
      this.say('C', 'merge');
      const t6 = await this.post('C', T[6]);
      await this.claim('C', t6);
      await this.start('C', t6);
      await this.move('C', ['acquire', 'C', t6, this.epoch.get(t6), 'x:merge:/repo'], t6);
      for (const tk of [t2, t4]) {
        await this.move('C', ['merge', 'C', t6, this.epoch.get(t6), 'merge:/repo', tk], tk);
        this.cmd('C', `git merge --no-ff t${tk}`);
        this.emit({ type: 'swarm.merge', task: tk });
        await this.wait(850);
      }
      await this.finish('C', t6);
      this.say('A', 'done');
      // the goal check reads the checklist, then the run ends
      this.emit({ type: 'swarm.verifying', turns: 1 });
      await this.wait(2200);
      await this.finishRun('done');
    } catch (err) {
      await this.finishRun(err && err.code === 'kernelDown' ? 'kernel-down' : 'failed', err && err.message);
    }
  }

  async finishRun(status, error = null) {
    let dump = null;
    try {
      dump = await this.gate.dump();
    } catch {
      /* the kernel is gone */
    }
    const moves = this.gate.log.filter((e) => e.res).length;
    this.summary = { status, error, moves, refused: this.gate.rejects.length, refusals: this.gate.rejects.map((r) => r.error), tasks: dump ? dump.tasks.map((t) => t.status) : [], log: this.gate.log };
    saveSwarmLog(this.id, this.gate.info.version, this.gate.log);
    this.gate.close();
    // a finished demo met every line of its checklist (scripted, like the rest)
    const verification = status === 'done'
      ? { status: 'met', results: CRITERIA[this.lang].map((criterion, i) => ({ criterion, verdict: 'met', evidence: EVIDENCE[this.lang][i] })), check: { command: CHECK, ok: true } }
      : undefined;
    this.emit({ type: 'swarm.end', status, error, moves, refused: this.gate.rejects.length, tasks: this.summary.tasks, verification });
    this.done = true;
    this.listeners.clear();
  }
}
