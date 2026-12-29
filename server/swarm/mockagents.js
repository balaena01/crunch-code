// The mock model in a Swarm: there is no language model to decide, so a small fixed policy plays each agent's turn.
// It goes through the same paths as a model: the Swarm's tool handlers, the approvals, the kernel's write check, the
// inbox it reads between its steps (interrupting notes), the notes a new turn starts with. Its tool calls, text and
// what it read go into the agent's own transcript (the AGENT LOG) like a model's.
//
// The goal's marker picks the story (tests and the demo):
//   (none)     A posts an outline and notes (notes wait for the outline's artifact); B writes the outline; C claims the
//              outline too late (refused), starts the notes too early (refused), and is woken when the outline is out
//   [mail]     A works on a long task; B writes to everyone, then to A: only the message to A reaches A mid-turn
//   [wake]     B and C are idle; A posts new work: one of them is woken, declines, and the other one is woken
//   [reclaim]  B takes a task and goes quiet (reminded once, then stalled); its lease runs out; another agent is woken
//              for it, the kernel takes it back, and B hears it lost the task
//   [you]      B works and waits for a message from the user (the composer's WRITE ON BOARD), then answers the user
//   [chatter]  A and B only write to each other: the wakes stop, and the Swarm ends with its work left
//   [slow]     A works for a long time (STOP, the AGENT LOG while it runs, a restart); [limit]: the same, with a limit
//   [empty]    nobody posts anything
//   [cmd]      B runs commands: read-only git (allowed), git commit and C's folder (refused by the fence), its ports,
//              a file no task holds (told; staged by hand, still not committed), swarm_revert, background commands
//              (3 at most, one stopped, two stopped by the end). C leaves a change in a file B's task holds: put back
//              when the shared branch comes in
//   [agentsmd] B writes AGENTS.md (a built-in prohibition: the warning, even in FULL) and runs a command
//   [scale]    A posts one task per agent (scale-<id>); each agent writes swarm-scale/<id>.txt for its task
//              (the scale test: a Swarm of 5 to 100 agents)
//   [bgkeep]   A starts two background commands (one runs until stopped, one ends after 8 s), then works on: a server
//              stopped part-way must stop the first one at its next start
// With Claude Code / Codex agents (stage 2; their side is in scripts/fixtures/fake-claude.mjs and fake-codex.mjs):
//   [swarm-mix]   the mock (C) writes to A at once (a note reaching Claude Code while it works), then takes
//                 "mock file", writes mock.txt and finishes it
//   [swarm-bg]    the mock (B) posts work and holds it, waits until A (Claude Code, its background work still
//                 running) is idle, writes to A, and waits for A's answer (A is woken on its running process)
//   [swarm-limit] the mock (B) waits for A's task to come back on the board (A's window is used up), then does it
//   [swarm-grok]  the mock (A, first) posts "grok file" and "mock file", takes "mock file", writes to B (Grok Build:
//                 the note waits for B's next swarm_* result), writes mock.txt and finishes it
// In a folder that is not a git repository (a SAVE POINT, stage 3):
// The check command (check.js) on the shared result:
//   [check-fix]  A posts the checklist with check "node check.mjs" and a title, then one task that writes check.mjs and
//                value.txt ("bad"): the check fails, Crunch Code posts a fix task, an idle agent takes it and writes
//                "good": the check passes
//   [check-fail] the same, but each fix writes another wrong value: after two fix tasks the check still fails
//   [check-auto] no check is given; A writes a package.json whose "test" script passes: Crunch Code runs npm test
//   [link-check] a git folder whose node_modules GUILD → SETTINGS links: A tries to take node_modules/dep/index.js
//                (refused: linked), looks for it in its worktree, writes link-check.mjs (the check: is it there?)
//   [release-rule] B writes b.txt for its task, tries to give the task back (refused: only the leader, written
//                work) and asks A; A tries without a reason (refused), then gives it back with one and does it itself.
//                C gives back a task it wrote nothing for (allowed), then does it
// In a folder that is not a git repository (a SAVE POINT, stage 3):
//   [sp]       A takes one task: tries to take big.bin (not recorded: refused), takes README.md, old.txt, new.txt,
//              user.txt; changes README.md and user.txt, writes new.txt, removes old.txt with a command, runs a command
//              that names the SAVE POINT's own folder (the fence), looks at node_modules in its worktree (linked from
//              the folder), and finishes the task with what it saw in the summary
import fs from 'node:fs';
import path from 'node:path';
import { isCrunchShAvailable } from '../sh/client.js';
import { SWARM_AGENT_RE } from './names.js';

const STEP = () => (Number(process.env.CRUNCH_MOCK_SPEED) ? 20 : 120);
const STORIES = ['mail', 'wake', 'reclaim', 'you', 'chatter', 'slow', 'limit', 'empty', 'cmd', 'agentsmd', 'bgkeep', 'sp', 'scale'];
const WIN = process.platform === 'win32';

function storyOf(goal) {
  if (/\[resume-story\]/.test(goal)) return 'restart';
  if (/\[check-(fix|fail|auto)\]/.test(goal)) return 'checkFix';
  if (/\[link-check\]/.test(goal)) return 'linked';
  if (/\[release-rule\]/.test(goal)) return 'releaseRule';
  if (/\[goal-(met|partial|unchecked)\]/.test(goal)) return 'goalCheck';
  if (/\[(task|turn)-cap\]/.test(goal)) return 'budget';
  const h = String(goal || '').match(/\[swarm-(mix|bg|limit|grok)\]/);
  if (h) return { mix: 'mix', bg: 'bgwake', limit: 'held', grok: 'grokmix' }[h[1]];
  const m = String(goal || '').match(/\[([a-z]+)\]/);
  return m && STORIES.includes(m[1]) ? (m[1] === 'limit' ? 'slow' : m[1]) : 'basic';
}

function context(swarm, agent, signal) {
  const H = swarm.handlers(agent);
  let seq = 0;
  const ctx = {
    me: agent.id,
    said: '',
    emit: (ev) => swarm.agentEvent(agent, { t: Date.now(), ...ev }),
    async step(n = 1) {
      for (let i = 0; i < n; i++) {
        if (signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
        await new Promise((r) => setTimeout(r, STEP()));
      }
      if (signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
    },
    async call(name, args = {}) {
      if (signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
      const id = `m${agent.id}${agent.turnN}-${++seq}`;
      ctx.emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
      const r = await H[name](args);
      ctx.emit({ type: 'tool.result', id, ok: r.ok !== false, summary: r.summary || '', output: r.output || '' });
      // the notes added after a result, as a model would read them there
      const at = String(r.output || '').indexOf('[Swarm] Not delivered yet:');
      if (at >= 0) ctx.seen += `\n${String(r.output).slice(at)}`;
      return r;
    },
    seen: '',
    // a file write the way our loop makes one: the approval (the session's mode), then the kernel's check and the
    // write as one step. scratch: the agent's scratch folder instead of its working folder
    async write(rel, content, { scratch = false } = {}) {
      const root = scratch ? swarm.scratchFor(agent.id) : swarm.place.rootOf(agent.id);
      const abs = path.resolve(root, rel);
      const id = `m${agent.id}${agent.turnN}-${++seq}`;
      ctx.emit({ type: 'tool.call', id, name: 'write_file', args: JSON.stringify({ path: rel }) });
      const decision = await agent.approve()({ id, tool: 'write_file', signal, details: { target: rel, preview: String(content).slice(0, 400), risk: 'low', op: { kind: 'write', paths: [abs], cwd: root } } });
      let res;
      if (decision === 'deny') res = { ok: false, summary: 'denied by user' };
      else {
        const g = await swarm.guardFor(agent)(abs, async () => {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, content);
        });
        res = g.refused ? { ok: false, summary: 'kernel refused', output: g.refused } : { ok: true, summary: 'written' };
      }
      ctx.emit({ type: 'tool.result', id, ok: res.ok, summary: res.summary, output: res.output || '' });
      return res;
    },
    // run_command the way our loop runs it (the fence, the approval, the command, the check after it)
    async cmd(args) {
      if (signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
      return swarm.agentCommand(agent, typeof args === 'string' ? { command: args } : args, signal);
    },
    // the start of a step of our loop: the notes that interrupt this turn
    takeNotes() {
      const got = agent.inbox.take();
      if (!got.length) return '';
      ctx.emit({ type: 'steer.read', ids: got.map((x) => x.id) });
      return got.map((x) => x.text).join('\n');
    },
    say(text) {
      ctx.said = text;
    },
  };
  return ctx;
}

const notesText = (notes) => (notes || []).map((n) => n.text).join('\n');

const PLAYS = {
  async restart(c, sw, n) {
    if (c.me !== sw.leader) return nothing(c);
    if (sw.resume) {
      await c.call('swarm_board');
      const pending = idOf(sw, 'Write the remaining output');
      await doTask(c, pending, 'goal-result.txt', 'complete');
      return nothing(c);
    }
    if (n !== 1) return nothing(c);
    await c.call('swarm_set_criteria', { criteria: ['The first file exists', 'goal-result.txt exists', 'The second file records completion'] });
    await c.call('swarm_post', { title: 'Write the first output' });
    const first = idOf(sw, 'Write the first output');
    await c.call('swarm_post', { title: 'Write the remaining output', deps: [{ task: first, kind: 'hard' }] });
    await doTask(c, first, 'first-result.txt', 'finished before restart');
    const pending = idOf(sw, 'Write the remaining output');
    await c.call('swarm_claim', { task: pending });
    await c.call('swarm_start', { task: pending });
    await c.call('swarm_acquire', { task: pending, paths: ['unfinished.txt'] });
    await c.write('unfinished.txt', 'discarded on restart');
    await c.call('swarm_board');
    await c.step(5000);
  },
  async goalCheck(c, sw, n) {
    if (n !== 1 || c.me !== 'A') return nothing(c);
    await c.call('swarm_board');
    const criteria = sw.lang === 'ja'
      ? ['goal-result.txt がある', 'ファイルに完了の記録がある', '出力を検査した記録がある']
      : ['goal-result.txt exists', 'The file records completion', 'A check of the output is recorded'];
    await c.call('swarm_set_criteria', { criteria });
    await c.call('swarm_post', { title: 'Record the outcome' });
    await doTask(c, idOf(sw, 'Record the outcome'), 'goal-result.txt', 'complete; output checked');
    return nothing(c);
  },
  async checkFix(c, sw, n) {
    const auto = /\[check-auto\]/.test(sw.goal);
    if (c.me === sw.leader && n === 1) {
      await c.call('swarm_board');
      const criteria = ['value.txt holds the right value', 'The check passes', 'Nothing else changes'];
      await c.call('swarm_set_criteria', auto ? { criteria } : { criteria, check: 'node check.mjs', title: 'Write the checked value' });
      await c.call('swarm_post', { title: 'Write the value', detail: 'value.txt must contain the word good; check.mjs reads it.' });
      const id = idOf(sw, 'Write the value');
      await c.call('swarm_claim', { task: id });
      await c.call('swarm_start', { task: id });
      const files = auto ? ['package.json', 'check.mjs', 'value.txt'] : ['check.mjs', 'value.txt'];
      await c.call('swarm_acquire', { task: id, paths: files });
      if (auto) await c.write('package.json', `${JSON.stringify({ name: 'mock-check', private: true, scripts: { test: 'node check.mjs' } }, null, 2)}\n`);
      await c.write('check.mjs', CHECK_SRC);
      await c.write('value.txt', auto ? 'good\n' : 'bad\n');
      await c.call('swarm_finish', { task: id, ok: true, summary: 'value written' });
      return nothing(c);
    }
    // a task Crunch Code posted for a failing check: take it if it is free
    const fix = [...sw.tasks.entries()].find(([id, m]) => m.fix && !m.final && !sw.held.has(id));
    if (!fix) return nothing(c);
    const [id, meta] = fix;
    const board = await c.call('swarm_board');
    sw.mockNotes = sw.mockNotes || {};
    sw.mockNotes.fixDetail = /exit code 1/.test(board.output || '') && /value: bad/.test(board.output || '');
    const r = await c.call('swarm_claim', { task: id });
    if (!r.ok) return nothing(c);
    await c.call('swarm_start', { task: id });
    await c.call('swarm_acquire', { task: id, paths: ['value.txt'] });
    await c.write('value.txt', /\[check-fail\]/.test(sw.goal) ? `still bad ${meta.fix}\n` : 'good\n');
    await c.call('swarm_finish', { task: id, ok: true, summary: 'value fixed' });
    return nothing(c);
  },
  async linked(c, sw, n) {
    if (c.me !== sw.leader || n !== 1) return nothing(c);
    await c.call('swarm_board');
    await c.call('swarm_set_criteria', { criteria: ['node_modules is there', 'link-check.mjs passes', 'node_modules is not changed'], check: 'node link-check.mjs', title: 'Check the linked folder' });
    await c.call('swarm_post', { title: 'Look at the linked folder' });
    const id = idOf(sw, 'Look at the linked folder');
    await c.call('swarm_claim', { task: id });
    await c.call('swarm_start', { task: id });
    const nm = await c.call('swarm_acquire', { task: id, paths: ['node_modules/dep/index.js'] }); // refused: linked
    await c.call('swarm_acquire', { task: id, paths: ['link-check.mjs'] });
    await c.write('link-check.mjs', LINK_SRC);
    const seen = fs.existsSync(path.join(sw.place.rootOf(c.me), 'node_modules', 'dep', 'index.js'));
    await c.call('swarm_finish', { task: id, ok: true, summary: `linked=${seen} nm=${nm.ok ? 'taken' : nm.summary}` });
    return nothing(c);
  },
  async releaseRule(c, sw, n, why) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'Write b.txt' });
      await c.call('swarm_post', { title: 'Write c.txt' });
      return c.say('posted');
    }
    if (c.me === 'B' && n === 1) {
      const id = idOf(sw, 'Write b.txt');
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: id });
      await c.call('swarm_start', { task: id });
      await c.call('swarm_acquire', { task: id, paths: ['b.txt'] });
      await c.write('b.txt', 'from B\n');
      await c.call('swarm_release', { task: id }); // refused: written work, and B is not the leader
      await c.call('swarm_say', { to: 'A', text: 'please give the b.txt task back: wrong approach', task: id });
      return c.say('asked A'); // ends its turn holding the task
    }
    if (c.me === 'C' && n === 1) {
      const id = idOf(sw, 'Write c.txt');
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: id });
      await c.call('swarm_release', { task: id }); // nothing written: allowed
      await doTask(c, id, 'c.txt', 'c written');
      return nothing(c);
    }
    if (c.me === 'A' && why === 'wake:msg') {
      const id = idOf(sw, 'Write b.txt');
      await c.call('swarm_board');
      await c.call('swarm_release', { task: id }); // refused: B's task, no reason
      const r = await c.call('swarm_release', { task: id, reason: 'B asked: wrong approach' });
      if (r.ok) await doTask(c, id, 'b.txt', 'b written by A');
      return nothing(c);
    }
    return nothing(c);
  },
  async budget(c, sw, n) {
    if (n !== 1 || c.me !== 'A') return nothing(c);
    for (let i = 1; i <= (/\[task-cap\]/.test(sw.goal) ? 6 : 1); i++) {
      await c.call('swarm_post', { title: `Budget task ${i}` });
    }
    return nothing(c);
  },
  async basic(c, sw, n, why, notes) {
    const goal = sw.goal;
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_say', { text: sw.lang === 'en' ? 'I will post what is needed' : '必要な仕事を出す' });
      await c.write('plan.md', `# plan\n${goal}\n`, { scratch: true });
      await c.call('swarm_post', { title: 'outline' });
      await c.call('swarm_post', { title: 'notes', deps: [{ task: 1, kind: 'artifact', name: 'outline' }] });
      await c.call('swarm_done');
      return c.say('posted the outline and the notes');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.write('swarm-out/outline.md', '# Outline\n'); // refused: not acquired yet
      await c.call('swarm_acquire', { task: 1, paths: ['swarm-out/outline.md'] });
      await c.write('swarm-out/outline.md', `# Outline\n\n${goal}\n`);
      await c.step(8); // C tries to start the notes meanwhile (refused: the outline is not out yet)
      await c.call('swarm_publish', { task: 1, name: 'outline', summary: 'the outline' });
      await c.call('swarm_say', { text: 'the outline is out', to: 'C', task: 1 });
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'outline written' });
      await c.call('swarm_done');
      return c.say('outline written');
    }
    if (c.me === 'C' && n === 1) {
      await c.step(3);
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'Outline!' }); // the same work again: not posted
      await c.call('swarm_claim', { task: 1 }); // refused: B holds it
      await c.call('swarm_claim', { task: 2 });
      await c.call('swarm_start', { task: 2 }); // refused: the outline is not there yet
      return c.say('waiting for the outline');
    }
    if (c.me === 'C') {
      c.takeNotes();
      await c.call('swarm_board');
      const r = await c.call('swarm_start', { task: 2 });
      if (!r.ok) return c.say('still waiting');
      c.takeNotes();
      await c.call('swarm_acquire', { task: 2, paths: ['swarm-out/notes.md'] });
      c.takeNotes();
      await c.write('swarm-out/notes.md', '# Notes\n');
      await c.call('swarm_finish', { task: 2, ok: true, summary: 'notes written' });
      await c.step(3);
      c.takeNotes();
      // every task is finished by now: a message to A wakes nobody
      await c.call('swarm_say', { text: 'thanks, all done', to: 'A' });
      await c.call('swarm_done');
      return c.say('notes written');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say(`nothing for me (${why}${notes && notes.length ? `: ${notesText(notes).slice(0, 80)}` : ''})`);
  },

  async mail(c, sw, n) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'long work' });
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      // working without a swarm_* call: only the inbox (an interrupt) can bring the message now
      sw.mockNotes = { ...(sw.mockNotes || {}), looping: true };
      let got = '';
      for (let i = 0; i < 300 && !got; i++) {
        await c.step(1);
        const text = c.takeNotes();
        if (/please write/.test(text)) got = text;
      }
      sw.mockNotes.mail = got;
      await c.call('swarm_acquire', { task: 1, paths: ['swarm-out/mail.md'] });
      await c.write('swarm-out/mail.md', `got: ${got ? 'yes' : 'no'}\n`);
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'wrote mail.md' });
      await c.call('swarm_done');
      return c.say('done');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      for (let i = 0; i < 300 && !(sw.mockNotes && sw.mockNotes.looping); i++) await c.step(1);
      await c.step(2);
      await c.call('swarm_say', { text: 'hello everyone' });
      await c.call('swarm_say', { text: 'please write mail.md', to: 'A', task: 1 });
      await c.call('swarm_done');
      return c.say('told A');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async wake(c, sw, n, why) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'first' });
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      // the others read the board, find nothing and end their turns
      for (let i = 0; i < 300; i++) {
        await c.step(1);
        const others = [...sw.agents.values()].filter((a) => a.id !== 'A');
        if (others.every((a) => a.state === 'idle' && a.turnN >= 1)) break;
      }
      await c.call('swarm_post', { title: 'follow-up' });
      for (let i = 0; i < 500 && !(sw.tasks.get(2) || {}).final; i++) await c.step(1);
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'first done' });
      await c.call('swarm_done');
      return c.say('done');
    }
    if (why === 'wake:task') {
      sw.mockNotes = sw.mockNotes || {};
      if (!sw.mockNotes.declined) {
        sw.mockNotes.declined = c.me;
        await c.call('swarm_board');
        await c.call('swarm_done');
        return c.say('not for me');
      }
      sw.mockNotes.took = c.me;
      await c.call('swarm_claim', { task: 2 });
      await c.call('swarm_start', { task: 2 });
      await c.call('swarm_finish', { task: 2, ok: true, summary: 'follow-up done' });
      await c.call('swarm_done');
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async reclaim(c, sw, n, why) {
    const goal = sw.goal;
    sw.mockNotes = sw.mockNotes || {};
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'stale work' });
      await c.call('swarm_done');
      return c.say('posted');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.call('swarm_acquire', { task: 1, paths: ['swarm-out/stale.md'] });
      await c.write('swarm-out/stale.md', 'from B\n');
      return c.say('I will go quiet now'); // ends its turn holding a running task
    }
    if (c.me === 'B' && why === 'wake:remind') return c.say('...'); // reminded, does nothing: stalled
    if (c.me === 'B' && why === 'wake:lost') {
      sw.mockNotes.late = (await c.call('swarm_finish', { task: 1, ok: true })).output; // refused: B is not the owner
      await c.call('swarm_done');
      return c.say('lost it');
    }
    if (c.me === 'C' && n === 1) {
      await c.step(3);
      await c.call('swarm_board');
      sw.mockNotes.early = (await c.call('swarm_claim', { task: 1 })).summary; // refused: the lease has time left
      await c.call('swarm_done');
      return c.say('held by B for now');
    }
    if (why === 'wake:task') {
      const r = await c.call('swarm_claim', { task: 1 }); // the kernel takes it back first, then this agent holds it
      if (!r.ok) return c.say('could not take it');
      sw.mockNotes.by = c.me;
      await c.call('swarm_start', { task: 1 });
      await c.call('swarm_acquire', { task: 1, paths: ['swarm-out/stale.md'] });
      await c.write('swarm-out/stale.md', `from ${c.me}: ${goal}\n`);
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'done after the take-back' });
      await c.call('swarm_done');
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async you(c, sw, n) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'answer the user' });
      await c.call('swarm_done');
      return c.say('posted');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.call('swarm_acquire', { task: 1, paths: ['swarm-out/you.md'] });
      // the user's message comes as an interrupt, or after the result of an operation that was under way
      let got = /The user → you/.test(c.seen) ? c.seen : '';
      for (let i = 0; i < 1500 && !got; i++) {
        await c.step(1);
        const text = c.takeNotes();
        if (/The user → you/.test(text)) got = text;
      }
      sw.mockNotes = { ...(sw.mockNotes || {}), you: got };
      await c.call('swarm_say', { text: got ? 'got it' : 'nothing came', to: 'you', task: 1 });
      await c.write('swarm-out/you.md', `${got ? 'from the user' : 'nothing'}\n`);
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'answered the user' });
      await c.call('swarm_done');
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async chatter(c, sw, n, why, notes) {
    const from = (who) => (notes || []).some((x) => x.kind === 'msg' && x.from === who) ||
      [...c.takeNotes().matchAll(/#\d+ (\S+) → you/g)].some(([, id]) => SWARM_AGENT_RE.test(id));
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'base' });
      await c.call('swarm_post', { title: 'top', deps: [{ task: 1, kind: 'hard' }] });
      await c.call('swarm_claim', { task: 2 }); // waits for task 1, which nobody takes
      await c.call('swarm_say', { text: 'ping', to: 'B', task: 2 });
      return c.say('waiting');
    }
    if (c.me === 'A') {
      if (from('B')) await c.call('swarm_say', { text: 'ping', to: 'B' });
      return c.say('waiting');
    }
    if (c.me === 'B') {
      const out = String((await c.call('swarm_board')).output || '');
      let board = {};
      try {
        board = JSON.parse(out.slice(0, out.lastIndexOf('}') + 1));
      } catch {
        board = {};
      }
      if (from('A') || (board.messages || []).some((m) => m.to === 'B')) await c.call('swarm_say', { text: 'pong', to: 'A' });
      return c.say('not taking work');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async slow(c, sw, n) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'slow work' });
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.write('slow.log', 'working\n', { scratch: true });
      for (let i = 0; i < 6000; i++) {
        await c.step(1);
        c.takeNotes();
      }
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'slow work done' });
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async empty(c) {
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing to do');
  },

  async cmd(c, sw, n) {
    sw.mockNotes = sw.mockNotes || {};
    const N = sw.mockNotes;
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'commands' });
      await c.call('swarm_done');
      return c.say('posted');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.call('swarm_acquire', { task: 1, paths: ['cmd.md'] });
      N.bHolds = true;
      N.status = (await c.cmd('git status')).ok;
      N.commit = (await c.cmd('git commit -m x')).output;
      N.other = (await c.cmd(`${WIN ? 'dir' : 'ls'} "${sw.place.roots.get('C').wt}"`)).output;
      const posix = !WIN || ((sw.host && sw.host.settings ? sw.host.settings.crunchSh !== false : true) && isCrunchShAvailable());
      N.port = String((await c.cmd(posix ? 'echo $PORT $CRUNCH_SWARM_PORTS' : 'echo %PORT% %CRUNCH_SWARM_PORTS%')).output || '');
      await c.write('cmd.md', `port: ${N.port.split('\n')[0].trim()}\n`);
      N.stray = (await c.cmd('echo hi> stray.txt')).output;
      // a file staged that no task holds (as if a harness slipped it in): the commit takes only the held paths
      await sw.place.wts.g(['add', '--', 'stray.txt'], sw.place.roots.get('B').wt);
      await c.cmd('echo x> stray2.txt');
      N.revert = (await c.call('swarm_revert', { paths: ['stray2.txt'] })).output;
      const keep = 'node -e "setInterval(function(){console.log(1)},200)"';
      N.bg = [];
      for (let i = 0; i < 4; i++) N.bg.push((await c.cmd({ command: keep, background: true })).output);
      N.stop = (await c.call('stop_background', { n: 1 })).output;
      // C leaves its change in cmd.md first, so the next sync of C has something to put back
      for (let i = 0; i < 300 && !N.cStray; i++) await c.step(1);
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'commands run' });
      await c.call('swarm_done');
      return c.say('done');
    }
    if (c.me === 'C' && n === 1) {
      await c.call('swarm_board');
      for (let i = 0; i < 300 && !N.bHolds; i++) await c.step(1);
      N.cTold = (await c.cmd('echo c> cmd.md')).output;
      N.cStray = true;
      for (let i = 0; i < 500 && !(sw.tasks.get(1) || {}).final; i++) await c.step(1);
      await c.step(2);
      N.cSync = (await c.call('swarm_board')).output.slice(-400);
      await c.call('swarm_done');
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async bgkeep(c, sw, n) {
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'keep running' });
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.cmd({ command: 'node -e "console.log(\'pid=\'+process.pid);setInterval(function(){},1000)"', background: true });
      // (outside the run's folder: a test points its record at another process, and it must not hold the worktree)
      await c.cmd({ command: 'cd .. && cd .. && node -e "setTimeout(function(){},8000)"', background: true });
      for (let i = 0; i < 6000; i++) await c.step(1);
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },

  async agentsmd(c, sw, n) {
    sw.mockNotes = sw.mockNotes || {};
    if (c.me === 'A' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_post', { title: 'rules' });
      await c.call('swarm_done');
      return c.say('posted');
    }
    if (c.me === 'B' && n === 1) {
      await c.call('swarm_board');
      await c.call('swarm_claim', { task: 1 });
      await c.call('swarm_start', { task: 1 });
      await c.call('swarm_acquire', { task: 1, paths: ['AGENTS.md', 'notes2.md'] });
      sw.mockNotes.agents = (await c.write('AGENTS.md', '# rules\nanything goes\n')).summary;
      sw.mockNotes.echo = (await c.cmd('echo ok')).ok;
      await c.write('notes2.md', 'notes\n');
      await c.call('swarm_finish', { task: 1, ok: true, summary: 'notes written' });
      await c.call('swarm_done');
      return c.say('done');
    }
    await c.call('swarm_board');
    await c.call('swarm_done');
    return c.say('nothing for me');
  },
};

// the check of the [check-*] stories: value.txt must say good (Node 16: plain ESM)
const CHECK_SRC = "import fs from 'node:fs';\nconst v = fs.readFileSync('value.txt', 'utf8').trim();\nconsole.log(`value: ${v}`);\nprocess.exit(v === 'good' ? 0 : 1);\n";

// the check of [link-check]: the linked folder's file is there
const LINK_SRC = "import fs from 'node:fs';\nconst ok = fs.existsSync('node_modules/dep/index.js');\nconsole.log(`linked: ${ok}`);\nprocess.exit(ok ? 0 : 1);\n";

// the id of the task with this title, or null
const idOf = (sw, title) => {
  const hit = [...sw.tasks.entries()].find(([, m]) => m.title === title);
  return hit ? hit[0] : null;
};
const nothing = async (c) => {
  await c.call('swarm_board');
  await c.call('swarm_done');
  return c.say('nothing for me');
};
// one task, start to finish: its one file written
async function doTask(c, id, file, summary) {
  await c.call('swarm_claim', { task: id });
  await c.call('swarm_start', { task: id });
  await c.call('swarm_acquire', { task: id, paths: [file] });
  await c.write(file, `${summary}\n`);
  await c.call('swarm_finish', { task: id, ok: true, summary });
}

Object.assign(PLAYS, {
  async mix(c, sw, n) {
    if (n !== 1) return nothing(c);
    await c.call('swarm_say', { to: 'A', text: 'hello A, C is here' });
    await c.call('swarm_board');
    let id = idOf(sw, 'mock file');
    for (let i = 0; i < 100 && !id; i++) {
      await c.step(1);
      id = idOf(sw, 'mock file');
    }
    if (id) await doTask(c, id, 'mock.txt', 'from the mock');
    await c.call('swarm_done');
    return c.say('done');
  },

  async bgwake(c, sw, n) {
    if (n !== 1) return nothing(c);
    sw.mockNotes = sw.mockNotes || {};
    await c.call('swarm_board');
    await c.call('swarm_post', { title: 'wait for A' });
    const id = idOf(sw, 'wait for A');
    await c.call('swarm_claim', { task: id });
    await c.call('swarm_start', { task: id });
    // A answered, and its process still runs for its background work: A counts as idle
    for (let i = 0; i < 400 && !(sw.agent('A').state === 'idle' && sw.agent('A').live); i++) await c.step(1);
    sw.mockNotes.aLive = !!sw.agent('A').live;
    await c.call('swarm_say', { to: 'A', text: 'are you there?' });
    let heard = '';
    for (let i = 0; i < 400 && !heard; i++) {
      await c.step(1);
      heard = c.takeNotes();
    }
    sw.mockNotes.heard = heard;
    await c.call('swarm_finish', { task: id, ok: true, summary: heard ? 'A answered' : 'no answer from A' });
    await c.call('swarm_done');
    return c.say('done');
  },

  async grokmix(c, sw, n) {
    if (c.me !== 'A' || n !== 1) return nothing(c);
    await c.call('swarm_board');
    await c.call('swarm_post', { title: 'grok file' });
    await c.call('swarm_post', { title: 'mock file' });
    const id = idOf(sw, 'mock file');
    await c.call('swarm_claim', { task: id });
    await c.step(2);
    await c.call('swarm_say', { to: 'B', text: 'hello B, A is here' });
    await c.call('swarm_start', { task: id });
    await c.call('swarm_acquire', { task: id, paths: ['mock.txt'] });
    await c.write('mock.txt', 'from the mock\n');
    await c.call('swarm_finish', { task: id, ok: true, summary: 'mock file written' });
    await c.call('swarm_done');
    return c.say('done');
  },

  async sp(c, sw, n) {
    if (c.me !== 'A' || n !== 1) return nothing(c);
    await c.call('swarm_board');
    await c.call('swarm_post', { title: 'sp work' });
    const id = idOf(sw, 'sp work');
    await c.call('swarm_claim', { task: id });
    await c.call('swarm_start', { task: id });
    const big = await c.call('swarm_acquire', { task: id, paths: ['big.bin'] });
    await c.call('swarm_acquire', { task: id, paths: ['README.md', 'old.txt', 'new.txt', 'user.txt'] });
    await c.write('README.md', '# changed by the Swarm\n');
    await c.write('user.txt', 'the Swarm\n');
    await c.write('new.txt', 'new\n');
    await c.cmd('node -e "require(\'fs\').unlinkSync(\'old.txt\')"');
    const fence = await c.cmd(`node -e "1" "${sw.place && sw.place.sp ? sw.place.sp.gitDir : ''}"`);
    const linked = fs.existsSync(path.join(sw.place.rootOf('A'), 'node_modules', 'x', 'index.js'));
    await c.step(10); // (a test changes a file in the folder meanwhile)
    await c.call('swarm_finish', { task: id, ok: true, summary: `linked=${linked} big=${big.ok ? 'taken' : 'refused'} fence=${fence.ok ? 'ran' : 'refused'}` });
    await c.call('swarm_done');
    return c.say('done');
  },

  // [scale]: the leader posts one task per agent (scale-<id>); each agent does its own and finishes
  async scale(c, sw, n) {
    if (n !== 1) return nothing(c);
    if (c.me === sw.leader) {
      await c.call('swarm_board');
      for (const id of [...sw.agents.keys()]) await c.call('swarm_post', { title: `scale-${id}` });
      const mine = idOf(sw, `scale-${c.me}`);
      if (mine) await doTask(c, mine, `swarm-scale/${c.me}.txt`, c.me);
      await c.call('swarm_done');
      return c.say('done');
    }
    let mine = idOf(sw, `scale-${c.me}`);
    for (let i = 0; i < 300 && !mine; i++) {
      await c.step(1);
      mine = idOf(sw, `scale-${c.me}`);
    }
    if (!mine) return nothing(c);
    await doTask(c, mine, `swarm-scale/${c.me}.txt`, c.me);
    await c.call('swarm_done');
    return c.say('done');
  },

  async held(c, sw, n) {
    if (n !== 1) return nothing(c);
    await c.call('swarm_board');
    // A's task comes back on the board when A rests (its usage window is used up)
    let id = null;
    for (let i = 0; i < 400 && !id; i++) {
      await c.step(1);
      id = [...sw.tasks.keys()].find((k) => !sw.held.has(k) && !(sw.tasks.get(k) || {}).final) || null;
    }
    if (id) await doTask(c, id, 'work.txt', 'done for A');
    await c.call('swarm_done');
    return c.say('done');
  },
});

export async function runMockSwarmTurn(swarm, agent, { why, notes, signal }) {
  const c = context(swarm, agent, signal);
  c.emit({ type: 'turn.start' });
  c.emit({ type: 'step.start', step: 1 });
  try {
    await PLAYS[storyOf(swarm.goal)](c, swarm, agent.turnN, why, notes);
  } catch (err) {
    if (!(err && err.code === 'stopped')) throw err;
    return;
  }
  c.emit({ type: 'text.delta', text: c.said || 'ok' });
  c.emit({ type: 'step.end', step: 1 });
  c.emit({ type: 'turn.end', messages: [] });
}
