// Checks for prompts sent while a turn runs: A. the queue (kept on the server, sent as the next turn when this one
// ends with ok or error) and B. telling the running turn (the AI reads it before its next step). Called from
// scripts/server-test.js:
//   inflightUnitChecks       in-process: what each harness can do (CAPS.steer), our own loop reading an instruction
//                            before its next model call (a fake chat-completions endpoint), and the typing box with
//                            the battle (web/js/composer.js, battle-core.js and heat.js loaded in node with a small
//                            stand-in for the page): while the AI works, typing changes no combo, multiplier, POWER
//                            or colour stage; a queued turn goes on from the last turn and scores only what it added
//   inflightServerChecks     against the test server: the queue (kept, edited, cancelled, full, sent in order, sent
//                            after a failed turn, kept after STOP, not sent while a BOSS waits, a prompt that cannot
//                            be sent, held after a turn from it fails without a word), telling the running turn (the mock, Claude Code, Codex, our own loop through a
//                            fake endpoint), an agent that cannot take it (Grok over ACP: queued) and a RAID (the desk
//                            answers it: the session's own agent),
//                            an instruction nobody read before the turn ended, a queued prompt told to the running
//                            turn after all (POST /queue/:qid/steer; kept when the turn cannot take it), and
//                            meta.canSteer per model
//   inflightCharacterChecks  a character session keeps no prompts and takes no instruction
//   inflightRestartPrepare / inflightRestartChecks   around a server restart: the queue is still there after it, and
//                            nothing in it is sent by itself
// No real model is called: the mock, the fake CLIs in scripts/fixtures, and a fake chat-completions endpoint.
// The mock scripts used to hold a turn (server/mock.js):
//   "[skill-repeat]"   two commands that each wait for the BOSS, then an answer. It never reads an instruction sent
//                      during the turn
//   "[img:README.md]"  one read and an answer in about a second, with no BOSS. It never reads one either
//   "steer-wait"       waits up to 5 s for an instruction sent during the turn, answers "steered: <its text>"

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readSession } from '../../server/session-files.js'; // (reads nothing when it loads)

// how many checks ran and failed in this file (server-test.js prints it at the end)
export const inflightStats = { checks: 0, failed: 0 };
const counted = (check) => (ok, msg) => {
  inflightStats.checks++;
  if (!ok) inflightStats.failed++;
  check(ok, msg);
};
const J = (v) => JSON.stringify(v);
const HOLD = '[skill-repeat]';
const QUICK = '[img:README.md]';

// ── a fake chat-completions endpoint (our own loop talks to it like to any provider) ──
const sseChunk = (delta, finish = null) => `data: ${J({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const sseUsage = () => `data: ${J({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
function llmText(res, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(sseChunk({ content: text }));
  res.write(sseChunk({}, 'stop'));
  res.end(sseUsage());
}
function llmTool(res, id, name, args) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(sseChunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: J(args) } }] }));
  res.write(sseChunk({}, 'tool_calls'));
  res.end(sseUsage());
}
// handle(body, res) answers (or keeps) each request
function llmServer(handle) {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      handle(body, res);
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() })));
}

// the words of the inbox sessions.js gives a running turn (makeInbox): push, take, size, onPush
function plainInbox() {
  let items = [];
  const subs = new Set();
  return {
    push(item) {
      items.push(item);
      for (const fn of subs) fn(item);
    },
    take() {
      const out = items;
      items = [];
      return out;
    },
    get size() {
      return items.length;
    },
    onPush(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

// a check that throws is a failed check, and the rest go on
async function part(c, name, fn) {
  try {
    await fn();
  } catch (err) {
    c(false, `${name}: threw ${(err && err.stack) || err}`);
  }
}

// ── in-process ──────────────────────────────────────────────────────────
export async function inflightUnitChecks({ check, tmp }) {
  const c = counted(check);
  await part(c, 'CAPS', () => capsUnit(c));
  await part(c, 'our own loop', () => loopUnit(c, tmp));
  await part(c, 'the HUD', () => hudUnit(c));
}

// what a harness says it can do: steer = it can take an instruction in the middle of a turn
async function capsUnit(c) {
  const { HarnessRegistry } = await import('../../server/harness/index.js');
  const reg = new HarnessRegistry();
  const steer = Object.fromEntries(['claude-code', 'codex', 'grok', 'gemini', 'nothing-like-it'].map((id) => [id, reg.caps(id).steer]));
  c(steer['claude-code'] === true && steer.codex === true, `CAPS.steer is true for Claude Code and Codex (${J(steer)})`);
  c(steer.grok === false && steer.gemini === false, `CAPS.steer is false for the ACP agents, Grok Build and Gemini CLI: ACP has no way to add words to a running turn (${J(steer)})`);
  c(steer['nothing-like-it'] === false && Object.values(steer).every((v) => typeof v === 'boolean'), `a harness that says nothing, and an unknown one, can not steer; the answer is always true or false (${J(steer)})`);
}

// runAgentTurn with an inbox: the instruction is read before the next model call, from step 2 on
async function loopUnit(c, tmp) {
  const { runAgentTurn } = await import('../../server/agent.js');
  const dir = fs.mkdtempSync(path.join(tmp, 'crunch-inflight-loop-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n');
  // handle(n, res, box) answers request n; inbox: false runs the turn without one
  const run = async (handle, { inbox = true } = {}) => {
    const reqs = [];
    const box = plainInbox();
    const llm = await llmServer((body, res) => {
      reqs.push(body);
      handle(reqs.length, res, box);
    });
    const evs = [];
    try {
      await runAgentTurn({
        config: { apiKey: 'x', baseURL: `http://127.0.0.1:${llm.port}/v1`, model: 'fake', vision: false, workspace: dir, maxSteps: 5, effort: null, replyLang: null, permission: 'ask' },
        messages: [{ role: 'user', content: 'look around' }],
        emit: (e) => evs.push(e),
        signal: new AbortController().signal,
        approve: async () => 'deny',
        inbox: inbox ? box : null,
      });
    } finally {
      llm.close();
    }
    return { reqs, evs, box };
  };
  const tail = (r, i = 1, from = 1) => r.reqs[i].messages[r.reqs[i].messages.length - from];
  const at = (evs, pred) => evs.findIndex(pred);
  const endOf = (evs) => evs.find((e) => e.type === 'turn.end');

  // the instruction comes while the model works on a tool step: the next request ends with it, after the tool result
  const a = await run((n, res, box) => {
    if (n === 1) {
      box.push({ id: 'q111111', content: 'also add tests', text: 'also add tests' });
      llmTool(res, 'c1', 'read_file', { path: 'a.txt' });
    } else llmText(res, 'FINAL AFTER STEER');
  });
  const readAt = at(a.evs, (e) => e.type === 'steer.read');
  const step2At = at(a.evs, (e) => e.type === 'step.start' && e.step === 2);
  const resultAt = at(a.evs, (e) => e.type === 'tool.result');
  c(a.reqs.length === 2 && !J(a.reqs[0].messages).includes('also add tests'), `our loop: the first request does not have the instruction, and there are two requests (${a.reqs.length})`);
  c(a.reqs.length === 2 && tail(a).role === 'user' && tail(a).content === 'also add tests' && tail(a, 1, 2).role === 'tool', `our loop: the next request ends with the instruction as a user message, right after the tool result (${J(a.reqs[1] && a.reqs[1].messages.slice(-2).map((m) => m.role))})`);
  c(readAt > resultAt && readAt < step2At && J(a.evs[readAt].ids) === '["q111111"]', `our loop: steer.read names the instruction and comes before the step that reads it (tool.result ${resultAt}, steer.read ${readAt}, step 2 ${step2At})`);
  const endA = endOf(a.evs);
  c(endA && endA.messages.map((m) => m.role).join() === 'assistant,tool,user,assistant' && endA.messages[2].content === 'also add tests', `our loop: the turn's messages keep the instruction in its place, so the session remembers it (${J(endA && endA.messages.map((m) => m.role))})`);
  c(a.box.size === 0, 'our loop: the instruction is taken out of the inbox when it is read');

  // the instruction comes while the model writes its last answer: one more step reads it
  const b = await run((n, res, box) => {
    if (n === 1) {
      box.push({ id: 'q222222', content: 'one more thing', text: 'one more thing' });
      llmText(res, 'FIRST ANSWER');
    } else llmText(res, 'SECOND ANSWER');
  });
  const endB = endOf(b.evs);
  c(b.reqs.length === 2 && tail(b).role === 'user' && tail(b).content === 'one more thing' && tail(b, 1, 2).content === 'FIRST ANSWER', `our loop: an instruction that came during the last answer gets one more step (${b.reqs.length} requests)`);
  c(endB && endB.messages.map((m) => `${m.role}:${m.content}`).join('|') === 'assistant:FIRST ANSWER|user:one more thing|assistant:SECOND ANSWER' && b.evs.some((e) => e.type === 'steer.read' && e.ids[0] === 'q222222'), `our loop: that turn ends on the answer to it (${J(endB && endB.messages)})`);

  // nothing sent: as before. With no inbox at all too
  const d = await run((n, res) => llmText(res, 'PLAIN'));
  const e = await run((n, res) => llmText(res, 'PLAIN'), { inbox: false });
  c(d.reqs.length === 1 && e.reqs.length === 1 && !d.evs.some((x) => x.type === 'steer.read') && !e.evs.some((x) => x.type === 'steer.read') && endOf(d.evs).messages.length === 1, `our loop: with no instruction (or no inbox) it is one request and one answer, as before (${d.reqs.length}, ${e.reqs.length})`);
}

// the typing box and the battle in node: composer.js and heat.js, with a small stand-in for the page
async function hudUnit(c) {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  const plain = () => ({ style: {}, setAttribute() {}, appendChild() {}, textContent: '', offsetLeft: 0, offsetTop: 0 });
  globalThis.document = { createElement: plain, body: { appendChild() {}, classList: { toggle() {} } }, documentElement: { classList: { contains: () => false } } };
  globalThis.getComputedStyle = () => ({ lineHeight: '20px', fontSize: '14px', borderLeftWidth: '1px', borderTopWidth: '1px' });
  try {
    const { Composer } = await import('../../web/js/composer.js');
    const { Heat } = await import('../../web/js/heat.js');

    // the page: a text box, the HUD's four texts, and spies on every sound, spark, score and callback
    const handlers = {};
    const el = { value: '', selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, scrollHeight: 0, addEventListener: (type, fn) => (handlers[type] = fn), animate() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 80, width: 300, height: 80 }) };
    const box = { style: { setProperty(k, v) { this[k] = v; } }, classList: { toggle() {} }, animate() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 50 }) };
    const ui = { combo: { textContent: '', animate() {} }, tier: { textContent: '' }, mult: { textContent: '', animate() {} }, power: { textContent: '' }, box, chain: { style: {} } };
    const log = [];
    const spy = (name) => new Proxy({}, { get: (_t, k) => (...a) => { log.push(`${name}.${String(k)}`); } });
    // the economy: no crits (they are random), a multiplier that rises 0.05 per combo point, a chain window of 3 s
    const econ = { effect: (name) => ({ rate: 0.05, chain: 3 })[name] || 0, stat: () => log.push('econ.stat'), add: () => log.push('econ.add') };
    const calls = { stage: [], tierUp: [], kick: 0, line: 0, send: [], busy: [], launch: [] };
    let busy = false;
    const comp = new Composer({
      el, sfx: spy('sfx'), fx: spy('fx'), econ, ui, hudTarget: () => ({ x: 0, y: 0 }),
      onSend: (text, info) => calls.send.push([text, info]),
      onSendBusy: (text, o) => calls.busy.push([text, o]),
      onKick: () => calls.kick++,
      onLine: () => calls.line++,
      onTierUp: (t) => calls.tierUp.push(t),
      isBusy: () => busy,
      hasAttachments: () => false,
      canSend: () => true,
      onStage: (s) => calls.stage.push(s),
      onLaunch: (i) => calls.launch.push(i),
    });
    const key = (k, extra = {}) => handlers.keydown({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0, repeat: false, preventDefault() {}, ...extra });
    const hud = () => J([ui.combo.textContent, ui.tier.textContent, ui.mult.textContent, ui.power.textContent, box.style['--tier']]);
    // everything typing can cause: sounds, sparks, score, banners, colour stages. Not counted: sfx.init (every key
    // wakes the audio) and sfx.deny (SEND with an empty box is refused with its sound, as before)
    const noise = () => log.filter((x) => x !== 'sfx.init' && x !== 'sfx.deny').length + calls.stage.length + calls.tierUp.length + calls.kick + calls.line + calls.send.length + calls.launch.length;

    // typing while nothing runs (the control): the HUD, the combo and the score follow the keys
    ui.combo.textContent = 'x';
    for (const k of 'hello world, this is a long line') key(k);
    key('Enter');
    c(hud() !== J(['x', '', '', '', undefined]) && comp.combo === 0 && comp.power > 0 && comp.mult > 1 && calls.line === 1 && calls.tierUp.length > 0 && calls.stage.length > 0 && calls.kick > 0 && log.includes('sfx.confirm'), `HUD control: with no turn running, typing counts a combo and a line, raises the multiplier and POWER, plays sounds, and moves the colour stage (power ${comp.power}, mult ${comp.mult}, stages ${J(calls.stage)})`);
    for (const k of 'twelve keys.') key(k); // a combo of 10 or more: a colour stage the typing earned
    const earned = comp.uiTier;
    c(earned > 0 && calls.stage[calls.stage.length - 1] === earned, `HUD control: the typing reached colour stage ${earned}, and the page was told (${J(calls.stage)})`);

    // a turn begins: the typing numbers go back to 0 and the colour stage the typing earned is let go once
    const stagesBefore = calls.stage.length;
    comp.hold();
    c(comp.combo === 0 && comp.mult === 1 && comp.power === 0 && comp.lines === 0 && comp.uiTier === 0 && calls.stage.length === stagesBefore + 1 && calls.stage[calls.stage.length - 1] === 0, `HUD: when a turn begins the typing numbers return to 0 and the typing's colour stage is let go (${J(calls.stage.slice(-3))})`);

    // the AI works: the battle owns the HUD. The page writes its own numbers there
    busy = true;
    ui.combo.textContent = 'B-COMBO 42';
    ui.tier.textContent = 'BATTLE';
    ui.mult.textContent = 'x3.20';
    ui.power.textContent = '12,345';
    box.style['--tier'] = 'battle-colour';
    const before = hud();
    const quiet0 = noise();
    // a lot of typing, held keys, backspace, Enter, a paste, a spoken line, and the page's own tick
    for (const k of 'a long draft typed while the AI is working, keys and more keys') key(k);
    key('a', { repeat: true });
    for (let i = 0; i < 3; i++) key('Backspace');
    key('Enter');
    key('Enter');
    handlers.paste({ clipboardData: { getData: () => 'x'.repeat(500) } });
    el.value = '';
    comp.voiceLine('こんにちは、作業中の下書きです');
    for (let i = 0; i < 10; i++) comp.tick(0.1);
    c(hud() === before, `HUD while the AI works: typing, Enter, a paste and a spoken line do not change the combo, tier, multiplier or POWER texts, or the colour (${hud()})`);
    c(comp.combo === 0 && comp.mult === 1 && comp.power === 0 && comp.lines === 0 && comp.tier === 0 && comp.multTier === 0 && !comp.draining, `HUD while the AI works: the typing's own numbers stay at 0 (combo ${comp.combo}, mult ${comp.mult}, power ${comp.power}, lines ${comp.lines})`);
    c(noise() === quiet0, `HUD while the AI works: no sound, spark, coin, tier-up banner, colour stage or score callback came from typing (${noise() - quiet0} extra: ${J(log.slice(-4))})`);
    c(el.value.includes('こんにちは') && el.value.endsWith('\n'), `HUD while the AI works: a spoken line is only written into the box as a draft (${J(el.value)})`);

    // SEND while the AI works: the draft is handed over as it is. No drill, no POWER carried, no launch
    el.value = '';
    key('Enter', { ctrlKey: true });
    c(!calls.busy.length && !calls.send.length, 'HUD while the AI works: SEND with an empty box sends nothing');
    el.value = '  fix the tests too  ';
    key('Enter', { ctrlKey: true });
    el.value = 'tell it now';
    key('Enter', { ctrlKey: true, shiftKey: true });
    c(J(calls.busy) === J([['fix the tests too', { steer: false }], ['tell it now', { steer: true }]]) && el.value === '' && !calls.send.length && !calls.launch.length, `HUD while the AI works: Ctrl+Enter queues the trimmed draft, Ctrl+Shift+Enter tells it now, the box empties, and nothing is launched (${J(calls.busy)})`);
    c(hud() === before && comp.power === 0 && noise() === quiet0, 'HUD while the AI works: after those sends the HUD, POWER and the effects are still untouched');

    // the turn ends with a draft in the box: the typing numbers begin again from 0
    busy = false;
    el.value = 'a draft left over';
    key('x');
    c(comp.combo === 1 && ui.combo.textContent === '1' && hud() !== before, `HUD: after the turn the first key counts 1 (combo ${comp.combo}, shown "${ui.combo.textContent}")`);
    el.value = 'next prompt';
    key('Enter', { ctrlKey: true });
    c(calls.send.length === 1 && calls.send[0][0] === 'next prompt' && calls.launch.length === 1 && calls.launch[0].power >= 1, `HUD: SEND with no turn running still launches the turn with its POWER (${J(calls.launch)})`);

    // the battle is shared by every session and kept by the server (server/battle.js, arithmetic in battle-core.js).
    // A turn started from the queue goes on from the session's last turn: its POWER and MULT, in the battle as it is
    const core = await import('../../web/js/battle-core.js');
    const B = core.createBattle();
    core.laneStart(B, 'S', { turnId: 's1', power: 120, mult: 2.5, stage: 1 });
    for (let i = 0; i < 12; i++) core.hit(B, 0.4, 'S');
    const done = core.laneEnd(B, 'S', 'ok');
    const kept = B.battle;
    const stageKept = core.stageOf(B);
    const lane = core.laneStart(B, 'S', { turnId: 's2', power: 5, mult: 1.2, stage: 3, queued: true });
    c(lane.resumed && lane.power === 120 && lane.mult === 2.5 && B.battle === kept && kept > 1 && core.stageOf(B) === stageKept && done.power === 120, `battle: a turn from the queue goes on from the last turn's POWER and MULT and the battle as it is, not from what is typed now (${J({ power: lane.power, mult: lane.mult, battle: B.battle, stage: core.stageOf(B) })})`);
    core.laneEnd(B, 'S', 'ok');
    const fresh = core.createBattle();
    const lane2 = core.laneStart(fresh, 'N', { power: 5, mult: 1.2, stage: 2, queued: true });
    c(!lane2.resumed && lane2.power === 5 && fresh.start === 0, `battle: with no last turn to go on from (after a restart), a queued turn starts from its own POWER, without its typing's stage (${J(lane2)})`);
    const stopped = core.createBattle();
    core.laneStart(stopped, 'X', { power: 40, mult: 1.5 });
    core.hit(stopped, 0.4, 'X');
    core.laneEnd(stopped, 'X', 'aborted');
    const lane3 = core.laneStart(stopped, 'X', { queued: true });
    c(lane3.resumed && lane3.power === 40 && lane3.mult === 1.5, `battle: a turn that was stopped is also what the next queued one goes on from (${J(lane3)})`);

    // three queued turns in a row: each SCORE counts only the multiplier added in its own turn, so the last turn's
    // POWER × MULT × BATTLE is not paid again (the Cr of a turn's end comes from its SCORE)
    const row = core.createBattle();
    core.laneStart(row, 'R', { power: 120, mult: 2.5, stage: 1 });
    for (let i = 0; i < 6; i++) core.hit(row, 0.4, 'R');
    const first = core.scoreOf(core.laneEnd(row, 'R', 'ok'), { rank: 'A', ok: true });
    const scores = [];
    const battles = [];
    for (const hits of [0, 2, 1]) {
      core.laneStart(row, 'R', { queued: true });
      const b0 = row.battle;
      for (let i = 0; i < hits; i++) core.hit(row, 0.4, 'R');
      const added = row.battle - b0;
      battles.push(row.battle);
      scores.push({ ...core.scoreOf(core.laneEnd(row, 'R', 'ok'), { rank: 'A', ok: true }), added, carried: b0 });
    }
    const [q1, q2, q3] = scores;
    c(first.score > 0 && !first.resumed && first.battle > 1, `battle: a turn sent by hand scores its whole BATTLE (${J({ battle: first.battle, score: first.score })})`);
    c(q1.resumed && q1.battle === 0 && q1.score === 0, `battle: a queued turn that gained nothing scores 0, not the last turn's ${first.score} again (${J({ battle: q1.battle, score: q1.score })})`);
    const expect = (q) => Math.round(120 * 2.5 * (Math.round(q.added * 100) / 100) * 2);
    c(q2.resumed && q3.resumed && q2.score === expect(q2) && q3.score === expect(q3) && q2.score < Math.round(120 * 2.5 * q2.carried * 2) && q3.score < q2.score, `battle: queued turns score POWER × MULT × only the BATTLE they gained (+${q2.battle}, +${q3.battle}), not the BATTLE they went on from (${q2.carried.toFixed(2)}, ${q3.carried.toFixed(2)}) (scores ${J(scores.map((q) => q.score))})`);
    c(q1.score + q2.score + q3.score < first.score, `battle: three queued turns together pay less than the turn they went on from, so its POWER is not paid three more times (${q1.score + q2.score + q3.score} < ${first.score})`);
    c(battles[1] > battles[0] && battles[2] > battles[1], `battle: the HUD's BATTLE still goes on from turn to turn (${J(battles.map((b) => Number(b.toFixed(2))))})`);
    core.laneStart(row, 'R', { power: 10, mult: 1, stage: 0 });
    core.hit(row, 0.4, 'R');
    const after = core.scoreOf(core.laneEnd(row, 'R', 'ok'), { rank: 'C', ok: true });
    c(!after.resumed && after.battle > 1, `battle: the next turn sent by hand scores its whole BATTLE again (${J({ battle: after.battle, resumed: after.resumed })})`);

    // the screen (heat.js) shows the server's battle: switching sessions or a turn from the queue changes nothing
    // there, and going on from where it is is no climb (no COLOR UP)
    const ups = [];
    const root = { dataset: {}, style: { setProperty() {} } };
    const heat = new Heat({ root, onStageUp: (s, from) => ups.push([s, from]) });
    const v = (stage, mult) => ({ state: 'live', mult, combo: 3, stage, color: Math.min(6, stage), over: Math.max(0, stage - 6), power: 100, lanes: [], held: null });
    heat.setBattle(v(3, 8));
    heat.typing(1);
    heat.setBattle(v(3, 9));
    c(!ups.length && heat.stage() === 3, `battle on the screen: a page that opens on a running battle, and a new value at the same stage, show no COLOR UP (${J(ups)})`);
    heat.setBattle(v(4, 24), 'S');
    c(ups.length === 1 && ups[0][0] === 4, `battle on the screen: a climb of the shared battle is a COLOR UP (${J(ups)})`);
    heat.setBattle(v(8, 216 * 9), 'S');
    c(ups.length === 2 && heat.stage() === 6 && heat.over() === 2, `battle on the screen: past RAINBOW MAX the screen stays at 6 and the label says +2 (${J({ stage: heat.stage(), over: heat.over() })})`);
  } finally {
    if (saved.document === undefined) delete globalThis.document;
    else globalThis.document = saved.document;
    if (saved.getComputedStyle === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = saved.getComputedStyle;
  }
}

// ── against the test server ─────────────────────────────────────────────
function kit({ request, sse, sleep, dataDir }) {
  // waits until fn() is true, for at most `ms` milliseconds (a failed check then costs that long, not more)
  const until = async (fn, ms = 10000) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await fn()) return true;
      if (Date.now() >= end) return false;
      await sleep(50);
    }
  };
  const detail = async (id) => (await request('GET', `/api/sessions/${id}`)).json || {};
  const metaOf = async (id) => (await detail(id)).session || {};
  const turnsOf = async (id) => (await detail(id)).turns || [];
  const body = (text, extra = {}) => ({ content: text, display: { text, info: { power: 3, mult: 1.5, lines: 1 } }, ...extra });
  const startTurn = (id, text) => request('POST', `/api/sessions/${id}/turn`, body(text));
  const queue = (id, text, headers = {}, extra = {}) => request('POST', `/api/sessions/${id}/queue`, body(text, extra), headers);
  const steer = (id, text, headers = {}) => request('POST', `/api/sessions/${id}/steer`, body(text), headers);
  const abort = (id) => request('POST', `/api/sessions/${id}/abort`, {});
  const create = async (b) => (await request('POST', '/api/sessions', b)).json;
  // the stream of the running turn, from its first event
  const follow = (id) => {
    const evs = [];
    const st = sse('GET', `/api/sessions/${id}/stream?from=0`, undefined, (ev) => evs.push(ev));
    return { evs, st };
  };
  // answers the BOSS of a session as they come with "allow" (only those of one turn, when `only` is its id)
  const autoBoss = (id, only = null) => {
    let on = true;
    (async () => {
      while (on) {
        const m = await metaOf(id).catch(() => null);
        if (m && (!only || (m.running && m.running.turnId === only))) {
          for (const p of m.pendings || []) await request('POST', '/api/approval', { id: p.id, decision: 'allow' }).catch(() => {});
        }
        await sleep(40);
      }
    })();
    return () => {
      on = false;
    };
  };
  // a turn that waits at its first BOSS. open: it got there
  const hold = async (id, text) => {
    const r = await startTurn(id, text);
    const open = await until(async () => (await metaOf(id)).state === 'blocked', 25000);
    return { status: r.status, turnId: r.json && r.json.turnId, open };
  };
  const idle = (id, ms = 20000) => until(async () => !(await metaOf(id)).running, ms);
  // n turns are recorded and none runs. (Between two queued turns there is a moment with none running: ask for
  // the count the last turn will give)
  const settled = (id, n, ms = 20000) => until(async () => (await turnsOf(id)).length >= n && !(await metaOf(id)).running, ms);
  const cleanup = async (id) => {
    await until(async () => {
      await abort(id);
      return !(await metaOf(id)).running;
    }, 10000);
    await request('DELETE', `/api/sessions/${id}`).catch(() => {});
  };
  const said = (evs) => evs.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const answerOf = (turn) => said(turn.events || []);
  // the saved session as one object (its head, messages.json and turn files: server/session-files.js)
  const sessionFile = (id) => readSession(path.join(dataDir, 'sessions'), id);
  return { until, detail, metaOf, turnsOf, startTurn, queue, steer, abort, create, follow, autoBoss, hold, idle, settled, cleanup, said, answerOf, sessionFile };
}

const EN = { 'X-Crunch-Lang': 'en' };
const QID = /^q[0-9a-f]{6}$/;
// a prompt with a text file and a picture (what the composer sends when files are attached)
const FILES = {
  content: [
    { type: 'text', text: 'with files\n\n<attachment name="notes.md" lines="2">\n# notes\nfix the TODO\n</attachment>' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' }, _name: 'screen.png' },
  ],
  display: { text: 'with files', info: { power: 0, mult: 1, lines: 0 }, attachments: [{ kind: 'file', name: 'notes.md', lines: 2 }, { kind: 'image', name: 'screen.png', w: 1, h: 1 }] },
};

export async function inflightServerChecks({ check, request, sse, sleep, tmp, dataDir }) {
  const c = counted(check);
  const k = kit({ request, sse, sleep, dataDir });
  const { until, detail, metaOf, turnsOf, startTurn, queue, steer, abort, create, follow, autoBoss, hold, idle, settled, cleanup, said, answerOf, sessionFile } = k;
  const dir = fs.mkdtempSync(path.join(tmp, 'crunch-inflight-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  const made = []; // the sessions to remove at the end
  const open = async (b = {}) => {
    const s = await create({ workspace: dir, ...b });
    made.push(s.id);
    return s;
  };

  // a fake chat-completions endpoint for models of a provider added here. Model "steer": its first request waits
  // (llm.held) until release(), then asks to read README.md; the second one answers. Model "failonce": its first
  // request waits, then fails with HTTP 500; every later one answers. Model "down": every request fails with HTTP 500
  // at once (a turn that fails without a word).
  const seen = {};
  const openRes = new Set();
  const releaseOpen = () => {
    for (const r of openRes) if (!r.writableEnded) r.end();
    openRes.clear();
  };
  const llm = await llmServer((reqBody, res) => {
    const m = reqBody.model;
    (seen[m] = seen[m] || []).push(reqBody);
    const n = seen[m].length;
    if (m === 'steer') {
      if (n === 1) llm.held = () => llmTool(res, 'c1', 'read_file', { path: 'README.md' });
      else llmText(res, 'STEER DONE');
    } else if (m === 'failonce') {
      if (n === 1) {
        llm.held = () => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end('{"error":{"message":"boom"}}');
        };
      } else llmText(res, 'RECOVERED');
    } else if (m === 'down') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"down"}}');
    } else if (m === 'labhold') {
      openRes.add(res);
      res.on('close', () => openRes.delete(res));
    } else llmText(res, 'OK');
  });
  llm.held = null;
  const release = () => {
    const go = llm.held;
    llm.held = null;
    if (go) go();
    return !!go;
  };
  const providers = ['inflightllm', 'nokey'];
  try {
    const reg = await request('PUT', '/api/settings/providers/inflightllm', { label: 'Inflight', baseURL: `http://127.0.0.1:${llm.port}/v1`, apiKey: 'test-key', models: [{ id: 'steer' }, { id: 'failonce' }, { id: 'down' }, { id: 'labhold' }] });
    c(reg.status === 200, `the fake endpoint is added as a provider (${reg.status} ${String(reg.body).slice(0, 120)})`);

    // ── A. the queue while a turn runs ──
    await part(c, 'queue', async () => {
      const S = await open();
      const m0 = await metaOf(S.id);
      c(Array.isArray(m0.queue) && !m0.queue.length && m0.running === null && m0.canSteer === true, `a new session: an empty queue, no running turn, canSteer true for the mock (${J({ queue: m0.queue, running: m0.running, canSteer: m0.canSteer })})`);
      const T1 = `${HOLD} queued one`;
      const T2 = `${QUICK} queued two`;
      const T3 = `${QUICK} queued three`;
      const h1 = await hold(S.id, `${HOLD} first`);
      const m1 = await metaOf(S.id);
      c(h1.status === 202 && h1.open && m1.state === 'blocked' && m1.running && m1.running.turnId === h1.turnId && m1.running.origin === null && m1.pending && m1.pending.tool === 'run_command', `a turn waits at its BOSS: running, not from the queue (${J(m1.running)})`);

      const q1 = await queue(S.id, T1);
      const q2 = await queue(S.id, T2, EN);
      const q3 = await queue(S.id, T3);
      const queued = (r) => r.status === 200 && r.json && r.json.mode === 'queued' && QID.test(r.json.item.id);
      c(queued(q1) && queued(q2) && queued(q3) && new Set([q1, q2, q3].map((r) => r.json.item.id)).size === 3 && q1.json.item.text === T1 && q1.json.item.attachments === 0, `POST /queue while a turn runs keeps the prompt: mode "queued", an id, its text (${q1.status} ${J(q1.json)})`);
      const m2 = await metaOf(S.id);
      c(m2.queue.map((q) => q.text).join('|') === [T1, T2, T3].join('|') && m2.queue.every((q) => typeof q.createdAt === 'number' && q.attachments === 0), `meta.queue lists the waiting prompts in the order they came (${J(m2.queue.map((q) => q.text))})`);
      const full = await queue(S.id, `${QUICK} queued four`);
      const fullEn = await queue(S.id, `${QUICK} queued four`, EN);
      c(full.status === 409 && /3 つまで/.test(full.json.error) && fullEn.status === 409 && /Up to 3 queued instructions can wait/.test(fullEn.json.error) && (await metaOf(S.id)).queue.length === 3, `a 4th prompt is refused with 409 err.queueFull, in both languages (${full.status} ${full.json && full.json.error} / ${fullEn.json && fullEn.json.error})`);

      const gone = `/api/sessions/${S.id}/queue/${q3.json.item.id}`;
      const del = await request('DELETE', gone);
      const del2 = await request('DELETE', gone);
      const del2En = await request('DELETE', gone, undefined, EN);
      c(del.status === 200 && del.json.ok === true && del2.status === 404 && /もうありません/.test(del2.json.error) && del2En.status === 404 && /no longer waiting/.test(del2En.json.error) && (await metaOf(S.id)).queue.length === 2, `DELETE cancels a waiting prompt; the same one again is 404 err.queueGone (${del.status}, ${del2.status} ${del2.json && del2.json.error}, ${del2En.json && del2En.json.error})`);

      const q5 = await request('POST', `/api/sessions/${S.id}/queue`, FILES);
      c(queued(q5) && q5.json.item.attachments === 2 && q5.json.item.text === 'with files' && (await metaOf(S.id)).queue.length === 3, `room again after a cancel: a prompt with a text file and a picture is kept, and counted as 2 attachments (${J(q5.json)})`);

      const id2 = q2.json.item.id;
      const id5 = q5.json.item.id;
      const EDIT2 = `${T2}, edited`;
      const EDIT5 = 'with files, edited';
      const p2 = await request('PATCH', `/api/sessions/${S.id}/queue/${id2}`, { text: EDIT2 });
      const pBlank = await request('PATCH', `/api/sessions/${S.id}/queue/${id2}`, { text: '   ' });
      const pBlankEn = await request('PATCH', `/api/sessions/${S.id}/queue/${id2}`, { text: '' }, EN);
      const pGone = await request('PATCH', `/api/sessions/${S.id}/queue/qffffff`, { text: 'x' });
      c(p2.status === 200 && p2.json.item.id === id2 && p2.json.item.text === EDIT2 && (await metaOf(S.id)).queue[1].text === EDIT2, `PATCH changes the text of a waiting prompt (${p2.status} ${J(p2.json)})`);
      c(pBlank.status === 400 && /空/.test(pBlank.json.error) && pBlankEn.status === 400 && /no text/.test(pBlankEn.json.error) && (await metaOf(S.id)).queue[1].text === EDIT2 && pGone.status === 404, `PATCH to an empty text is refused (400 err.queueEmpty) and changes nothing; an unknown id is 404 (${pBlank.status}, ${pBlankEn.status}, ${pGone.status})`);
      const p5a = await request('PATCH', `/api/sessions/${S.id}/queue/${id5}`, { text: '' });
      const p5 = await request('PATCH', `/api/sessions/${S.id}/queue/${id5}`, { text: EDIT5 });
      c(p5a.status === 200 && p5a.json.item.text === '' && p5a.json.item.attachments === 2 && p5.status === 200 && p5.json.item.text === EDIT5 && p5.json.item.attachments === 2, `a prompt that has files may be edited down to no text, and keeps its files (${J(p5a.json)})`);

      // on disk, as the session keeps it: the queue is saved at once, with the text files and pictures
      const saved = sessionFile(S.id);
      const sq = saved.queue || [];
      const part0 = sq[2] && Array.isArray(sq[2].content) ? sq[2].content : [];
      c(sq.length === 3 && sq[0].content === T1 && sq[1].content === EDIT2 && sq[1].display.text === EDIT2 && sq[1].uiLang === 'en' && sq[0].uiLang === 'ja' && sq.every((q) => QID.test(q.id) && typeof q.createdAt === 'number'), `the session file holds the queue, edits included, with each prompt's language (${J(sq.map((q) => [q.id, q.uiLang]))})`);
      c(part0.length === 2 && part0[0].type === 'text' && part0[0].text.startsWith(EDIT5) && part0[0].text.includes('<attachment name="notes.md"') && part0[1].type === 'image_url' && sq[2].display.attachments.length === 2 && sq[2].display.text === EDIT5, `editing a prompt keeps its text file and picture in the saved queue (${J(part0.map((p) => p.type))})`);

      // the BOSS still waits: nothing is sent, however long it takes
      await sleep(1500);
      const mw = await metaOf(S.id);
      const dw = await detail(S.id);
      c(mw.state === 'blocked' && mw.running && mw.running.turnId === h1.turnId && mw.queue.length === 3 && dw.turns.length === 0, `while a BOSS waits for you, nothing is sent: the same turn runs, all 3 prompts wait (${mw.state}, ${mw.queue.length} waiting, ${dw.turns.length} turns)`);

      // the BOSS is answered, the turn ends: the first prompt starts by itself
      const stop1 = autoBoss(S.id, h1.turnId);
      const began = await until(async () => {
        const m = await metaOf(S.id);
        return !!(m.running && m.running.origin === 'queue');
      }, 30000);
      stop1();
      const m3 = await metaOf(S.id);
      const d3 = await detail(S.id);
      c(began && d3.turns.length === 1 && d3.turns[0].outcome === 'ok' && !d3.turns[0].origin && m3.running.turnId !== h1.turnId, `after the BOSS is answered and the turn ends, the next turn starts by itself, marked origin "queue" (${J(m3.running)})`);
      c(m3.queue.length === 2 && m3.queue[0].text === EDIT2 && d3.run && d3.run.origin === 'queue' && d3.run.display.text === T1 && d3.run.display.info.power === 3, `it starts with the first prompt, with the display it was queued with; the others still wait (${J(d3.run && { origin: d3.run.origin, text: d3.run.display.text })}, ${m3.queue.length} waiting)`);
      const f2 = follow(S.id);
      await until(() => f2.evs.some((e) => e.type === 'stream.live'), 5000);
      const live = f2.evs.find((e) => e.type === 'stream.live');
      c(live && live.origin === 'queue' && live.display.text === T1 && live.turnId === m3.running.turnId, `a page that joins the turn is told it came from the queue (stream.live ${J(live && { origin: live.origin, text: live.display && live.display.text })})`);

      // the rest follow one after the other (the last one has files: it needs its BOSS answers)
      const stopAll = autoBoss(S.id);
      const all = await settled(S.id, 4, 45000);
      stopAll();
      await sleep(800);
      const dz = await detail(S.id);
      const tr = dz.turns;
      c(all && tr.length === 4 && tr.every((t) => t.outcome === 'ok') && !tr[0].origin && tr.slice(1).every((t) => t.origin === 'queue') && !dz.session.running, `all the queued prompts ran, each as a turn of its own, and nothing extra started (${tr.length} turns: ${J(tr.map((t) => `${t.outcome}/${t.origin || '-'}`))})`);
      c(tr.length === 4 && tr[1].display.text === T1 && tr[2].display.text === EDIT2 && tr[3].display.text === EDIT5, `each turn shows the text that was queued (the edited one edited), in the order queued (${J(tr.map((t) => t.display && t.display.text))})`);
      const ans = tr[3] ? answerOf(tr[3]) : '';
      c(/notes\.md/.test(ans) && /screen\.png/.test(ans), `the text file and the picture queued with a prompt reached the AI after the prompt was edited (${ans.slice(-160).replace(/\s+/g, ' ')})`);
      c(!dz.session.queue.length && !sessionFile(S.id).queue.length, 'the queue is empty in the meta and in the session file once everything was sent');
    });

    // ── A. STOP keeps the queue; send now; a prompt when nothing runs ──
    await part(c, 'queue after STOP', async () => {
      const S = await open();
      const h = await hold(S.id, `${HOLD} to be stopped`);
      const TA = `${QUICK} after stop`;
      const qa = await queue(S.id, TA);
      const qid = qa.json && qa.json.item && qa.json.item.id;
      const early = await request('POST', `/api/sessions/${S.id}/queue/${qid}/send`, {});
      const earlyEn = await request('POST', `/api/sessions/${S.id}/queue/${qid}/send`, {}, EN);
      c(h.open && early.status === 409 && /すでにターンを実行中/.test(early.json.error) && earlyEn.status === 409 && /already running a turn/.test(earlyEn.json.error) && (await metaOf(S.id)).queue.length === 1, `send now is refused with 409 while a turn runs, and the prompt keeps waiting (${early.status} ${early.json && early.json.error})`);
      const ab = await abort(S.id);
      const stopped = await idle(S.id);
      await sleep(1500);
      const d = await detail(S.id);
      c(ab.json.aborted === true && stopped && d.turns.length === 1 && d.turns[0].outcome === 'aborted' && !d.session.running && d.session.queue.length === 1 && d.session.queue[0].id === qid, `STOP: the turn is aborted and nothing is sent by itself; the prompt stays in the queue (${J(d.turns.map((t) => t.outcome))}, ${d.session.queue.length} waiting)`);
      c(sessionFile(S.id).queue.length === 1, 'STOP: the saved queue keeps the prompt');

      const snd = await request('POST', `/api/sessions/${S.id}/queue/${qid}/send`, {});
      c(snd.status === 202 && typeof snd.json.turnId === 'string', `POST /queue/:id/send starts it as a turn (${snd.status} ${J(snd.json)})`);
      const ok2 = await settled(S.id, 2);
      const d2 = await detail(S.id);
      c(ok2 && d2.turns[1].origin === 'queue' && d2.turns[1].display.text === TA && d2.turns[1].outcome === 'ok' && !d2.session.queue.length, `the sent prompt runs as a turn marked "queue", and leaves the queue (${J(d2.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))})`);
      const again = await request('POST', `/api/sessions/${S.id}/queue/${qid}/send`, {});
      c(again.status === 404, `sending the same prompt again is 404 (${again.status})`);

      const now = await queue(S.id, `${QUICK} while idle`);
      c(now.status === 202 && now.json.mode === 'started' && typeof now.json.turnId === 'string' && !now.json.item, `POST /queue when no turn runs starts the turn at once: mode "started" (${now.status} ${J(now.json)})`);
      await settled(S.id, 3);
      const now2 = await steer(S.id, `${QUICK} told while idle`);
      c(now2.status === 202 && now2.json.mode === 'started' && typeof now2.json.turnId === 'string', `POST /steer when no turn runs starts the turn at once too (${now2.status} ${J(now2.json)})`);
      await settled(S.id, 4);
      const d4 = await turnsOf(S.id);
      c(d4.length === 4 && d4[2].origin === 'queue' && d4[2].display.text === `${QUICK} while idle` && d4[3].origin === 'queue' && d4[3].display.text === `${QUICK} told while idle`, `those two turns are marked "queue" and show their text (${J(d4.map((t) => t.origin || '-'))})`);
    });

    // ── A. a turn that fails does not stop the queue ──
    await part(c, 'queue after a failed turn', async () => {
      const S = await open({ modelRef: 'inflightllm/failonce' });
      const r = await startTurn(S.id, 'first, and it fails');
      const waiting = await until(() => !!llm.held, 10000);
      const q = await queue(S.id, 'second, after the failure');
      release(); // HTTP 500
      const done = await settled(S.id, 2);
      const d = await detail(S.id);
      const t0 = d.turns[0] || {};
      const t1 = d.turns[1] || {};
      c(r.status === 202 && waiting && q.json.mode === 'queued' && t0.outcome === 'error' && (t0.events || []).some((e) => e.type === 'error' && /500/.test(e.message)) && !t0.origin, `our loop, the model answers HTTP 500: the turn ends with outcome "error" (${t0.outcome})`);
      c(done && d.turns.length === 2 && t1.origin === 'queue' && t1.display.text === 'second, after the failure' && t1.outcome === 'ok' && /RECOVERED/.test(answerOf(t1)) && !d.session.queue.length, `a turn that failed still lets the queue go on: the next prompt runs as a turn marked "queue" (${J(d.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))})`);
    });

    // ── A. a turn from the queue that fails without a word stops the queue sending by itself ──
    // a turn waits at its BOSS with prompts queued; the model is switched to one that is down (HTTP 500 at once), so
    // the first queued turn fails with no text and no tool call. The rest stay, until SEND NOW or a turn sent by hand
    const heldAfterFailure = async (texts) => {
      const S = await open();
      const h = await hold(S.id, `${HOLD} hold, then the model is down`);
      const ids = [];
      for (const text of texts) ids.push((await queue(S.id, text)).json.item.id);
      await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'inflightllm/down' }); // the running turn keeps its model
      const stop = autoBoss(S.id, h.turnId);
      const ended = await settled(S.id, 2, 30000);
      stop();
      await sleep(1500); // time for the next one to start, if the queue still sent by itself
      const d = await detail(S.id);
      await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'mock/mock-agent' });
      return { S, h, ids, ended, d };
    };
    await part(c, 'queue held: SEND NOW', async () => {
      const { S, h, ids, ended, d } = await heldAfterFailure([`${QUICK} fails at once`, `${QUICK} held two`, `${QUICK} held three`]);
      const t1 = d.turns[1] || {};
      const ev = (t1.events || []).find((e) => e.type === 'queue.held');
      const qh = d.session.queueHold;
      c(h.open && ended && d.turns.length === 2 && t1.origin === 'queue' && t1.outcome === 'error' && !d.session.running && d.session.queue.map((q) => q.id).join() === ids.slice(1).join() && qh && typeof qh.at === 'number' && /500/.test(qh.error), `a turn from the queue that fails with no text and no tool call: nothing more is sent by itself, the other 2 prompts stay, and meta.queueHold says why (${J(d.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))}, ${d.session.queue.length} waiting, ${J(qh)})`);
      c(ev && ev.n === 2 && /500/.test(ev.error), `the failed turn's LOG has queue.held with the number kept and the reason (${J(ev)})`);
      const file = sessionFile(S.id);
      c(file.queueHold && qh && file.queueHold.at === qh.at, 'the hold is saved with the session');
      const snd = await request('POST', `/api/sessions/${S.id}/queue/${ids[1]}/send`, {});
      const m = await metaOf(S.id);
      const all = await settled(S.id, 4, 30000);
      const d2 = await detail(S.id);
      c(snd.status === 202 && m.queueHold === null && all && d2.turns.length === 4 && d2.turns.slice(2).every((t) => t.origin === 'queue' && t.outcome === 'ok') && d2.turns[3].display.text === `${QUICK} held three` && !d2.session.queue.length && d2.session.queueHold === null, `SEND NOW lets the queue send by itself again: that prompt runs, then the last one follows by itself (${J(d2.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))}, hold ${J(m.queueHold)})`);
    });
    await part(c, 'queue held: a turn sent by hand', async () => {
      const { S, ended, d } = await heldAfterFailure([`${QUICK} fails at once`, `${QUICK} waits`]);
      const held = d.session.queueHold;
      const r = await startTurn(S.id, `${QUICK} sent by hand`);
      const m = await metaOf(S.id);
      const all = await settled(S.id, 4, 30000);
      const d2 = await detail(S.id);
      const [, , byHand, last] = d2.turns;
      c(ended && held && d.session.queue.length === 1 && r.status === 202 && m.queueHold === null && all && d2.turns.length === 4 && byHand && !byHand.origin && byHand.outcome === 'ok' && last && last.origin === 'queue' && last.display.text === `${QUICK} waits` && last.outcome === 'ok' && !d2.session.queue.length, `a turn sent by hand lets the queue send by itself again: after it, the prompt that waited runs (${J(d2.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))}, hold before ${!!held}, after start ${J(m.queueHold)})`);
    });
    await part(c, 'queue held: cancel the last one', async () => {
      const { S, d } = await heldAfterFailure([`${QUICK} fails at once`, `${QUICK} cancelled`]);
      const del = await request('DELETE', `/api/sessions/${S.id}/queue/${d.session.queue[0].id}`);
      const m = await metaOf(S.id);
      c(d.session.queueHold && del.status === 200 && !m.queue.length && m.queueHold === null, `cancelling the last kept prompt clears the hold (nothing left to hold) (${del.status}, ${J(m.queueHold)})`);
    });

    // ── A. a prompt that cannot be sent goes back to the front and every page is told ──
    await part(c, 'queue.error', async () => {
      const feed = [];
      const feedSt = sse('GET', '/api/events', undefined, (ev) => feed.push(ev));
      try {
        const S = await open();
        await request('PUT', '/api/settings/providers/nokey', { label: 'No key', baseURL: 'https://nokey.invalid/v1', models: [{ id: 'm' }] });
        const h = await hold(S.id, `${HOLD} hold, then the model has no key`);
        const q = await queue(S.id, `${QUICK} cannot start`);
        const qid = q.json && q.json.item && q.json.item.id;
        await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'nokey/m' }); // the running turn keeps its model
        const stop = autoBoss(S.id, h.turnId);
        const told = await until(() => feed.some((e) => e.type === 'queue.error' && e.sessionId === S.id), 20000);
        stop();
        const e = feed.find((x) => x.type === 'queue.error' && x.sessionId === S.id);
        await sleep(600);
        const d = await detail(S.id);
        c(h.open && told && typeof e.message === 'string' && /No key|API/.test(e.message) && !d.session.running && d.turns.length === 1 && d.session.queue.length === 1 && d.session.queue[0].id === qid, `a prompt that cannot start (the model has no key): every page gets queue.error with the reason, the turn does not start, and the prompt waits at the front (${J(e)}, ${d.session.queue.length} waiting)`);
        await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'mock/mock-agent' });
        const snd = await request('POST', `/api/sessions/${S.id}/queue/${qid}/send`, {});
        const ok = await settled(S.id, 2);
        const d2 = await detail(S.id);
        c(snd.status === 202 && ok && d2.turns[1].origin === 'queue' && d2.turns[1].display.text === `${QUICK} cannot start` && !d2.session.queue.length, `after the model is fixed, send now starts that prompt (${snd.status}, ${J(d2.turns.map((t) => t.origin || '-'))})`);
      } finally {
        feedSt.close();
        await request('DELETE', '/api/settings/providers/nokey');
      }
    });

    // ── B. telling the running turn ──
    // an instruction sent while the turn waits for one: the page hears "steer" (told), then "steer.read" (the AI took
    // it), and the answer has its text
    const through = async (label, ref) => {
      const S = await open({ modelRef: ref });
      const r0 = await startTurn(S.id, 'steer-wait now');
      const f = follow(S.id);
      await until(() => f.evs.some((e) => e.type === 'text.delta'), 15000);
      const sr = await steer(S.id, 'use tabs');
      await f.st.done;
      const d = await detail(S.id);
      const told = f.evs.find((e) => e.type === 'steer');
      const read = f.evs.find((e) => e.type === 'steer.read');
      c(S.canSteer === true && r0.status === 202 && sr.status === 200 && sr.json.mode === 'steer' && QID.test(sr.json.id), `${label}: canSteer is true, and POST /steer in the middle of a turn answers mode "steer" (${sr.status} ${J(sr.json)})`);
      c(told && told.id === sr.json.id && told.text === 'use tabs' && read && Array.isArray(read.ids) && read.ids.includes(sr.json.id), `${label}: the stream has "steer" (id, text) and "steer.read" (the id) (${J(f.evs.filter((e) => /^steer/.test(e.type)))})`);
      c(told && read && told.seq < read.seq, `${label}: "steer" comes before "steer.read", so the LOG can mark its line as read (steer seq ${told && told.seq}, steer.read seq ${read && read.seq})`);
      c(/steered: use tabs/.test(said(f.evs)) && d.turns.length === 1 && d.turns[0].outcome === 'ok' && !d.turns[0].origin && !d.session.queue.length && !f.evs.some((e) => e.type === 'steer.queued'), `${label}: the answer has the instruction (${said(f.evs).replace(/\s+/g, ' ').slice(-90)}), and nothing moved to the queue`);
      return { S, d };
    };
    await part(c, 'steer: Claude Code', async () => {
      await through('Claude Code (fake)', 'claude-code/default');
    });
    await part(c, 'steer: Codex', async () => {
      await through('Codex (fake)', 'codex/fake-codex');
    });
    await part(c, 'steer: the mock', async () => {
      const { S } = await through('the mock (steer-wait)', 'mock/mock-agent');
      const saved = sessionFile(S.id).messages || [];
      c(saved.some((m) => m.role === 'user' && m.content === 'use tabs') && saved[saved.length - 1].role === 'assistant', `the mock: the session keeps the instruction as a user message in the conversation (${J(saved.map((m) => m.role))})`);
    });
    await part(c, 'steer: the mock, its normal script', async () => {
      // the normal script reads an instruction where a step starts: told while the BOSS waits, read after it
      const S = await open();
      const h = await hold(S.id, 'steer into the normal script');
      const f = follow(S.id);
      const sr = await steer(S.id, 'rename the variable');
      const stop = autoBoss(S.id);
      await f.st.done;
      stop();
      const d = await detail(S.id);
      const told = f.evs.find((e) => e.type === 'steer');
      const read = f.evs.find((e) => e.type === 'steer.read');
      c(h.open && sr.status === 200 && sr.json.mode === 'steer' && told && read && told.seq < read.seq && read.ids.includes(sr.json.id) && d.turns[0].outcome === 'ok', `the mock (normal script): told while a BOSS waits, read at the next step (${J(f.evs.filter((e) => /^steer/.test(e.type)).map((e) => e.type))})`);
      c(/rename the variable/.test(said(f.evs)) && /rename the variable/.test(JSON.stringify(sessionFile(S.id).messages)), 'the mock (normal script): its answer names the instruction, and the session keeps it');
    });
    await part(c, 'steer: our own loop through the fake endpoint', async () => {
      const S = await open({ modelRef: 'inflightllm/steer' });
      c(S.canSteer === true, `a model of a provider you added runs in our loop: canSteer is true (${S.canSteer})`);
      const r = await startTurn(S.id, 'look at the README');
      const waiting = await until(() => !!llm.held, 10000);
      const sr = await steer(S.id, 'also add tests');
      const f = follow(S.id);
      release(); // the model asks to read README.md
      await f.st.done;
      const reqs = seen.steer || [];
      const last = reqs[1] ? reqs[1].messages[reqs[1].messages.length - 1] : {};
      const d = await detail(S.id);
      const told = f.evs.find((e) => e.type === 'steer');
      const read = f.evs.find((e) => e.type === 'steer.read');
      c(r.status === 202 && waiting && sr.status === 200 && sr.json.mode === 'steer' && reqs.length === 2 && !J(reqs[0].messages).includes('also add tests'), `our loop: told while the model works, the model's first request did not have it (${sr.status} ${J(sr.json)}, ${reqs.length} requests)`);
      c(last.role === 'user' && last.content === 'also add tests' && reqs[1].messages[reqs[1].messages.length - 2].role === 'tool', `our loop: its next request ends with the instruction as a user message after the tool result (${J(reqs[1] && reqs[1].messages.slice(-2).map((m) => m.role))})`);
      c(told && read && told.seq < read.seq && read.ids.includes(sr.json.id) && /STEER DONE/.test(said(f.evs)) && d.turns[0].outcome === 'ok' && !d.session.queue.length && JSON.stringify(sessionFile(S.id).messages).includes('also add tests'), `our loop: steer then steer.read, the turn ends ok, and the session keeps the instruction (${J(f.evs.filter((e) => /^steer/.test(e.type)).map((e) => e.type))})`);
    });

    // ── B. an agent that cannot take it: it is queued, and the answer says so ──
    await part(c, 'steer: ACP', async () => {
      const S = await open({ modelRef: 'grok/grok-fake-mini' });
      const G = await open({ modelRef: 'gemini/flash' });
      c(S.canSteer === false && G.canSteer === false, `Grok Build and Gemini CLI (ACP): canSteer is false (${S.canSteer}, ${G.canSteer})`);
      const first = 'look around';
      const r = await startTurn(S.id, first);
      const waiting = await until(async () => ((await metaOf(S.id)).pendings || []).length > 0, 15000);
      const told = 'use tabs, told to Grok';
      const sr = await steer(S.id, told);
      const m = await metaOf(S.id);
      c(r.status === 202 && waiting && sr.status === 200 && sr.json.mode === 'queued' && QID.test(sr.json.item.id) && sr.json.item.text === told && m.queue.length === 1 && m.queue[0].id === sr.json.item.id, `POST /steer to Grok Build answers mode "queued" and keeps the prompt for the next turn (${sr.status} ${J(sr.json)})`);
      const f = follow(S.id);
      const stop = autoBoss(S.id);
      const ok = await settled(S.id, 2, 40000);
      stop();
      const d = await detail(S.id);
      c(ok && d.turns.length === 2 && d.turns[0].outcome === 'ok' && d.turns[1].origin === 'queue' && d.turns[1].display.text === told && d.turns[1].outcome === 'ok' && !d.session.queue.length, `that prompt runs as the next turn, marked "queue" (${J(d.turns.map((t) => `${t.outcome}/${t.origin || '-'}`))})`);
      c(!f.evs.some((e) => e.type === 'steer' || e.type === 'steer.read'), 'nothing was told to the running ACP turn: no steer events in its stream');
      f.st.close();
    });
    await part(c, 'steer: LAB (and retired RAID)', async () => {
      let hasGit = true;
      try {
        execFileSync('git', ['--version'], { stdio: 'ignore' });
      } catch {
        hasGit = false;
      }
      if (!hasGit) {
        console.log('  (git not found: the LAB/RAID check of prompts sent during a turn is skipped)');
        return;
      }
      const repo = path.join(tmp, 'inflight-lab');
      fs.mkdirSync(repo, { recursive: true });
      const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      g('init', '-q');
      g('checkout', '-q', '-b', 'main');
      g('config', 'user.name', 'Tester');
      g('config', 'user.email', 'tester@example.com');
      g('config', 'commit.gpgsign', 'false');
      fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
      g('add', 'README.md');
      g('commit', '-q', '-m', 'init');

      // Legacy RAID start is retired (HTTP 410 err.orch.raidRetired) and starts no turn
      const SR = await create({ workspace: repo, permission: 'edit', orch: { enabled: true, authority: 2 } });
      made.push(SR.id);
      const retired = await request('POST', `/api/sessions/${SR.id}/turn`, { content: 'Build the login', display: { text: 'Build the login' } }, EN);
      c(retired.status === 410 && /retired/i.test(retired.body) && !(await metaOf(SR.id)).running, `legacy RAID start is refused with 410 err.orch.raidRetired and leaves the session idle (${retired.status} ${retired.body.slice(0, 120)})`);

      // Live LAB turn: POST /steer adds a next-generation note (mode 'lab'), POST /queue still queues,
      // TELL NOW on a queued text row goes to LAB, and TELL NOW on a queued row with attachments stays queued (409 err.queueSteerFiles)
      const S = await create({ workspace: repo, permission: 'edit', modelRef: 'inflightllm/labhold' });
      made.push(S.id);
      const r = await request('POST', `/api/sessions/${S.id}/lab`, {
        goal: 'Audit inflight steer',
        track: 'audit',
        models: ['inflightllm/labhold'],
        refuters: ['inflightllm/labhold'],
        autoLocal: false,
        scope: {
          approved: true,
          targetKind: 'local_repo',
          budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 },
        },
      });
      const active = await until(async () => {
        const m0 = await metaOf(S.id);
        return m0.runKind === 'lab' && m0.canSteer === true && m0.steerKind === 'lab' && openRes.size > 0;
      }, 20000);
      const m = await metaOf(S.id);
      const f = follow(S.id);
      const told = 'focus on auth boundary';
      const sr = await steer(S.id, told);
      const srFiles = await request('POST', `/api/sessions/${S.id}/steer`, FILES);
      const q = await queue(S.id, 'a queued prompt for after the LAB');
      const noted1 = await until(() => f.evs.some((e) => e.type === 'lab.note' && e.text === told), 10000);
      c(r.status === 202 && active && m.runKind === 'lab' && m.canSteer === true && m.steerKind === 'lab' && sr.status === 200 && sr.json.mode === 'lab' && sr.json.n === 1 && srFiles.status === 409 && q.json.mode === 'queued' && (await metaOf(S.id)).queue.length === 1 && noted1, `a LAB turn: canSteer is true with steerKind "lab", POST /steer adds a lab.note (rejecting files with 409), POST /queue still queues (canSteer ${m.canSteer} ${m.steerKind}, ${sr.status} ${J(sr.json)}, files ${srFiles.status}, kind ${m.runKind})`);

      const asked = 'check edge cases next gen';
      const qd = await queue(S.id, asked);
      const qf = await request('POST', `/api/sessions/${S.id}/queue`, FILES);
      const sd = await request('POST', `/api/sessions/${S.id}/queue/${qd.json.item.id}/steer`, {});
      const sf = await request('POST', `/api/sessions/${S.id}/queue/${qf.json.item.id}/steer`, {});
      const sfEn = await request('POST', `/api/sessions/${S.id}/queue/${qf.json.item.id}/steer`, {}, EN);
      const mq = await metaOf(S.id);
      const noted2 = await until(() => f.evs.some((e) => e.type === 'lab.note' && e.text === asked), 10000);
      c(sd.status === 200 && sd.json.mode === 'lab' && sd.json.n === 2 && noted2 && sf.status === 409 && /添付（2 件）は渡せません/.test(sf.json.error) && sfEn.status === 409 && /not the 2 attachment/.test(sfEn.json.error) && mq.queue.length === 2 && mq.queue[1].id === qf.json.item.id, `during a LAB turn, TELL NOW on a queued row adds a lab.note; a row with attachments stays queued with 409 err.queueSteerFiles (${sd.status} ${J(sd.json)}, ${sf.status} ${sf.json && sf.json.error})`);

      await abort(S.id);
      releaseOpen();
      const ended = await idle(S.id, 30000);
      await sleep(1000);
      const d = await detail(S.id);
      c(ended && !f.evs.some((e) => e.type === 'steer' || e.type === 'steer.read') && d.turns.length === 1 && d.turns[0].outcome === 'aborted' && d.session.queue.length === 2 && !d.session.running && d.session.canSteer === true, `STOP on the LAB keeps the queued prompts, sends nothing, the LAB stream has no steer events, and with no turn running canSteer follows the model again (${J(d.turns.map((t) => t.outcome))}, ${d.session.queue.length} waiting, canSteer ${d.session.canSteer})`);
      f.st.close();
    });

    // ── B. an instruction nobody read before the turn ended ──
    await part(c, 'steer: not read', async () => {
      const S = await open();
      const h = await hold(S.id, `${HOLD} hold, and nobody reads the instruction`);
      const waiting = [1, 2, 3].map((i) => `${QUICK} waiting ${i}`);
      for (const t of waiting) await queue(S.id, t);
      const told = `${QUICK} told, not read`;
      const sr = await steer(S.id, told);
      c(h.open && sr.status === 200 && sr.json.mode === 'steer' && (await metaOf(S.id)).queue.length === 3, `a turn that never reads instructions still takes one with mode "steer", even with 3 prompts waiting (${sr.status} ${J(sr.json)})`);
      const f = follow(S.id);
      const stop = autoBoss(S.id, h.turnId);
      await f.st.done;
      stop();
      const iMoved = f.evs.findIndex((e) => e.type === 'steer.queued');
      const iEnd = f.evs.findIndex((e) => e.type === 'stream.end');
      const moved = f.evs[iMoved];
      c(moved && moved.ids.includes(sr.json.id) && iEnd > iMoved && f.evs[iEnd].outcome === 'ok' && !f.evs.some((e) => e.type === 'steer.read'), `the turn ended before the instruction was read: the stream has steer.queued with its id before the end, and no steer.read (${J(f.evs.filter((e) => /^steer/.test(e.type)).map((e) => e.type))})`);
      const ok = await settled(S.id, 5);
      const tr = await turnsOf(S.id);
      c(ok && tr.length === 5 && J(tr.slice(1).map((t) => t.display.text)) === J([told, ...waiting]) && tr.slice(1).every((t) => t.origin === 'queue' && t.outcome === 'ok'), `it moved to the front of the queue, even past the limit of 3 (4 prompts then), and was sent first as the next turn (${J(tr.map((t) => t.display && t.display.text))})`);
    });

    // ── A → B. a queued prompt told to the running turn after all (POST /queue/:qid/steer) ──
    await part(c, 'queue: tell now', async () => {
      const S = await open();
      // the mock's normal script (not HOLD's, which never reads): told while its BOSS waits, read at the next step
      const h = await hold(S.id, 'hold, then queued prompts are told now');
      const TEXT = 'rename the variable, queued first';
      const qa = await queue(S.id, TEXT);
      const qf = await request('POST', `/api/sessions/${S.id}/queue`, FILES);
      const qb = await queue(S.id, `${QUICK} stays queued`);
      const [ida, idf, idb] = [qa, qf, qb].map((r) => r.json.item.id);
      const f = follow(S.id);
      const sa = await request('POST', `/api/sessions/${S.id}/queue/${ida}/steer`, {});
      const sf = await request('POST', `/api/sessions/${S.id}/queue/${idf}/steer`, {});
      const again = await request('POST', `/api/sessions/${S.id}/queue/${ida}/steer`, {});
      const m = await metaOf(S.id);
      c(h.open && sa.status === 200 && sa.json.mode === 'steer' && QID.test(sa.json.id) && sa.json.from === ida && sf.status === 200 && sf.json.mode === 'steer' && sf.json.from === idf && m.queue.length === 1 && m.queue[0].id === idb && again.status === 404, `TELL NOW on a queued row: it leaves the queue and goes to the running turn as a steer (mode "steer"), with or without attachments; the other prompt stays; the same row again is 404 (${sa.status} ${J(sa.json)}, ${sf.status}, again ${again.status}, ${m.queue.length} waiting)`);
      const stop = autoBoss(S.id, h.turnId);
      await f.st.done;
      stop();
      const told = f.evs.filter((e) => e.type === 'steer');
      const read = f.evs.find((e) => e.type === 'steer.read');
      c(told.length === 2 && told[0].text === TEXT && told[1].text === 'with files' && read && read.ids.includes(sa.json.id) && read.ids.includes(sf.json.id) && !f.evs.some((e) => e.type === 'steer.queued'), `the turn's LOG has both as "told" lines, and the AI read both (${J(f.evs.filter((e) => /^steer/.test(e.type)))})`);
      const msgs = sessionFile(S.id).messages || [];
      const withFiles = msgs.find((x) => x.role === 'user' && Array.isArray(x.content) && x.content.some((p) => p.type === 'text' && p.text.startsWith('with files')));
      c(msgs.some((x) => x.role === 'user' && x.content === TEXT) && withFiles && withFiles.content.some((p) => p.type === 'text' && p.text.includes('<attachment name="notes.md"')) && withFiles.content.some((p) => p.type === 'image_url'), `the AI got the prompts whole: the text one, and the one with its text file and picture (${J(withFiles && withFiles.content.map((p) => p.type))})`);
      const ok = await settled(S.id, 2, 30000);
      const tr = await turnsOf(S.id);
      c(ok && tr.length === 2 && tr[1].origin === 'queue' && tr[1].display.text === `${QUICK} stays queued` && !(await metaOf(S.id)).queue.length, `the prompt left in the queue is still sent as the next turn (${J(tr.map((t) => `${t.outcome}/${t.origin || '-'}`))})`);
    });
    await part(c, 'queue: tell now, not taken', async () => {
      // an ACP agent takes no words mid-turn: the row stays queued, and the answer says why (in the page's language).
      // The turn has to wait on a BOSS: ASK (EDIT lets the fake agent's "echo hi" through, a command that only reads);
      // the user's default permission is put back after
      const before = (await request('GET', '/api/settings')).json.defaultPermission;
      const S = await open({ modelRef: 'grok/grok-fake-mini', permission: 'ask' });
      if (before) await request('PUT', '/api/settings', { defaultPermission: before });
      const r = await startTurn(S.id, 'look around');
      const waiting = await until(async () => ((await metaOf(S.id)).pendings || []).length > 0, 15000);
      const q = await queue(S.id, 'told to Grok from the queue');
      const qid = q.json.item.id;
      const no = await request('POST', `/api/sessions/${S.id}/queue/${qid}/steer`, {});
      const noEn = await request('POST', `/api/sessions/${S.id}/queue/${qid}/steer`, {}, EN);
      const m = await metaOf(S.id);
      c(r.status === 202 && waiting && m.canSteer === false && no.status === 409 && /受け取れない/.test(no.json.error) && noEn.status === 409 && /cannot take/.test(noEn.json.error) && m.queue.length === 1 && m.queue[0].id === qid, `TELL NOW on a queued row while Grok Build works: 409 err.queueSteerCannot, in both languages, and the prompt stays queued (${no.status} ${no.json && no.json.error} / ${noEn.json && noEn.json.error})`);
      await abort(S.id);
      await idle(S.id, 20000);
      const none = await request('POST', `/api/sessions/${S.id}/queue/${qid}/steer`, {});
      const m2 = await metaOf(S.id);
      c(none.status === 409 && /ターンが終わっていた/.test(none.json.error) && m2.queue.length === 1 && m2.queue[0].id === qid, `TELL NOW on a queued row with no turn running: 409 err.queueSteerNoTurn, and the prompt stays queued (${none.status} ${none.json && none.json.error})`);
    });

    // ── meta.canSteer follows the model ──
    await part(c, 'canSteer', async () => {
      const want = [['mock/mock-agent', true], ['claude-code/default', true], ['codex/fake-codex', true], ['grok/grok-fake-mini', false], ['gemini/flash', false], ['inflightllm/steer', true]];
      const got = [];
      for (const [ref, v] of want) {
        const s = await open({ modelRef: ref });
        got.push([ref, s.canSteer, v]);
      }
      c(got.every(([, now, v]) => now === v), `meta.canSteer matches what the model can do: mock, Claude Code, Codex, our loop yes; Grok Build, Gemini CLI no (${J(got.map(([ref, now]) => `${ref}=${now}`))})`);
      const S = await open();
      const toGrok = await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'grok/grok-fake-mini' });
      const listed = ((await request('GET', '/api/sessions')).json.sessions || []).find((x) => x.id === S.id);
      const back = await request('PATCH', `/api/sessions/${S.id}`, { modelRef: 'mock/mock-agent' });
      c(toGrok.json.canSteer === false && listed && listed.canSteer === false && back.json.canSteer === true, `switching the model of a session switches canSteer, in the answer and in the session list (${toGrok.json.canSteer}, ${listed && listed.canSteer}, ${back.json.canSteer})`);
    });
  } finally {
    releaseOpen();
    for (const id of made) await cleanup(id);
    for (const p of providers) await request('DELETE', `/api/settings/providers/${p}`);
    llm.close();
  }
}

// a character session: the studio runs its turns, so it keeps no prompt and takes no instruction
export async function inflightCharacterChecks({ check, request, sessionId }) {
  const c = counted(check);
  await part(c, 'character session', async () => {
    const b = { content: 'x', display: { text: 'x' } };
    const q = await request('POST', `/api/sessions/${sessionId}/queue`, b);
    const qEn = await request('POST', `/api/sessions/${sessionId}/queue`, b, EN);
    const s = await request('POST', `/api/sessions/${sessionId}/steer`, b);
    const m = ((await request('GET', `/api/sessions/${sessionId}`)).json || {}).session || {};
    c(q.status === 409 && /キャラのセッション/.test(q.json.error) && qEn.status === 409 && /character session/.test(qEn.json.error) && s.status === 409 && m.canSteer === false && Array.isArray(m.queue) && !m.queue.length, `a character session: POST /queue and POST /steer are 409 err.queueCharacter (in both languages), canSteer is false, nothing is kept (${q.status}, ${s.status}, ${qEn.json && qEn.json.error}, canSteer ${m.canSteer})`);
  });
}

// ── around a server restart ─────────────────────────────────────────────
// before: a session with a turn waiting at its BOSS and two prompts queued behind it
export async function inflightRestartPrepare({ check, request, sleep, tmp, dataDir }) {
  const c = counted(check);
  const k = kit({ request, sleep, dataDir });
  try {
    const dir = fs.mkdtempSync(path.join(tmp, 'crunch-inflight-restart-'));
    fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
    const S = await k.create({ workspace: dir });
    const h = await k.hold(S.id, `${HOLD} cut off by a restart`);
    const texts = [`${QUICK} kept one`, `${QUICK} kept two`];
    const ids = [];
    for (const t of texts) ids.push(((await k.queue(S.id, t)).json.item || {}).id);
    const saved = k.sessionFile(S.id);
    c(h.open && ids.every((id) => QID.test(id)) && (saved.queue || []).map((q) => q.content).join('|') === texts.join('|'), `before the restart: a turn waits at its BOSS, 2 prompts are queued, and the session file has them (${J((saved.queue || []).map((q) => q.content))})`);
    return { id: S.id, texts, ids, turnId: h.turnId };
  } catch (err) {
    c(false, `before the restart: threw ${(err && err.stack) || err}`);
    return null;
  }
}

// after: the queue is still there, nothing was sent by itself, and send now still works. Removes the session
export async function inflightRestartChecks(mark, { check, request, sleep, dataDir }) {
  const c = counted(check);
  if (!mark) {
    c(false, 'after the restart: the session of the checks before it was not made');
    return;
  }
  const k = kit({ request, sleep, dataDir });
  await part(c, 'after the restart', async () => {
    const d = await k.detail(mark.id);
    const m = d.session || {};
    c(m.queue && m.queue.map((q) => q.text).join('|') === mark.texts.join('|') && m.queue.map((q) => q.id).join() === mark.ids.join() && m.running === null && (d.turns || []).length === 1 && d.turns[0].outcome === 'interrupted', `after the restart: the turn that was cut off is "interrupted" and both queued prompts are still there, in order, with the same ids (${J((m.queue || []).map((q) => q.text))}, ${J((d.turns || []).map((t) => t.outcome))})`);
    await sleep(2000);
    const later = await k.detail(mark.id);
    c((later.turns || []).length === 1 && later.session.running === null && later.session.queue.length === 2 && k.sessionFile(mark.id).queue.length === 2, `after the restart: nothing in the queue is sent by itself, even after 2 s (${(later.turns || []).length} turn, ${later.session.queue.length} waiting)`);
    // a waiting prompt can still be edited, and send now starts the first one. That turn ends with ok, so the queue
    // goes on by itself from there: the second prompt (edited) is the next turn
    const EDITED = `${QUICK} kept two, edited after the restart`;
    const ed = await request('PATCH', `/api/sessions/${mark.id}/queue/${mark.ids[1]}`, { text: EDITED });
    const savedEdit = k.sessionFile(mark.id).queue || [];
    c(ed.status === 200 && ed.json.item.text === EDITED && savedEdit.length === 2 && savedEdit[1].content === EDITED, `after the restart: a waiting prompt can be edited, and the saved queue follows (${ed.status} ${J(ed.json)})`);
    const snd = await request('POST', `/api/sessions/${mark.id}/queue/${mark.ids[0]}/send`, {});
    const ok = await k.settled(mark.id, 3);
    const d2 = await k.detail(mark.id);
    const tr = d2.turns || [];
    c(snd.status === 202 && ok && tr.length === 3 && tr.slice(1).every((t) => t.origin === 'queue' && t.outcome === 'ok') && tr[1].display.text === mark.texts[0] && tr[2].display.text === EDITED && d2.session.queue.length === 0 && k.sessionFile(mark.id).queue.length === 0, `after the restart: send now starts the first prompt; when that turn ends the queue goes on by itself with the second (${snd.status}, ${J(tr.map((t) => `${t.outcome}/${t.origin || '-'}`))}, ${J(tr.map((t) => t.display && t.display.text))})`);
  });
  await k.cleanup(mark.id);
}
