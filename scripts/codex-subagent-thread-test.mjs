// Offline V2 app-server regression test. The fake peer runs in its own process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function fakeCodex() {
  const { createInterface } = await import('node:readline');
  const { appendFileSync } = await import('node:fs');
  const log = (data) => appendFileSync(process.env.TEST_LOG, JSON.stringify(data) + '\n');
  const send = (data) => console.log(JSON.stringify(data));
  const main = 'thread-main';
  const sub = process.env.TEST_MODE === 'stream' ? 'thread-sub-1' : 'thread-sub-2';
  const notify = (threadId, method, params) => send({ method, params: { threadId, ...params } });
  const start = (tid, item) => notify(tid, 'item/started', { item });
  const finish = (tid, item) => notify(tid, 'item/completed', { item: { status: 'completed', ...item } });
  const request = (id, method, params) => send({ id, method, params: { threadId: sub, ...params } });
  const delta = (text) => notify(main, 'item/agentMessage/delta', { itemId: 'item-1', delta: text });
  const first = '鰻が文字を吸い込む3回のタイ';
  const last = 'ミングと発光を確認しました。';
  const turn = { id: 'turn-main' };
  const usage = (tid, last) => notify(tid, 'thread/tokenUsage/updated', { tokenUsage: { last } });
  const childStart = () => notify(sub, 'turn/started', { turn: { id: sub.replace('thread', 'turn') } });
  let interrupts = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params, result } = JSON.parse(line);
    const reply = (result) => send({ id, result });
    if (method === 'initialize') reply({});
    if (method === 'thread/start') reply({ thread: { id: main } });
    if (method === 'turn/start') {
      reply({ turn });
      notify(main, 'turn/started', { turn });
      if (process.env.TEST_MODE === 'stream') {
        const spawn = { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', prompt: 'inspect', model: 'fake', reasoningEffort: 'high' };
        start(main, spawn);
        finish(main, spawn);
        start(main, { type: 'agentMessage', id: 'item-1' });
        delta(first);
        childStart();
        const reasoning = { type: 'reasoning', id: 'item-1' };
        start(sub, reasoning);
        for (const kind of ['summaryTextDelta', 'textDelta']) notify(sub, 'item/reasoning/' + kind, { itemId: reasoning.id, delta: 'private' });
        finish(sub, reasoning);
        const text = '親エージェントへ共有しました';
        notify(sub, 'item/agentMessage/delta', { itemId: 'report', delta: text });
        finish(sub, { type: 'agentMessage', id: 'report', text, questions: [{ title: 'private?' }] });
        usage(sub, { totalTokens: 500 });
        notify(sub, 'thread/compacted', {});
        notify(sub, 'error', { error: { message: 'child failed' } });
        notify(sub, 'turn/completed', { turn: { id: 'turn-sub-1', status: 'completed' } });
        delta(last);
      } else {
        childStart();
        // The parent reuses each ID before the child requests approval.
        start(sub, { type: 'commandExecution', id: 'cmd', command: 'echo child' });
        start(main, { type: 'agentMessage', id: 'cmd' });
        request('cmd', 'item/commandExecution/requestApproval', { itemId: 'cmd' });
      }
    }
    if (method === 'turn/steer') {
      log({ threadId: params.threadId, expectedTurnId: params.expectedTurnId });
      reply({ turnId: turn.id });
      finish(main, { type: 'agentMessage', id: 'item-1', text: first + last });
      const wait = { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', receiverThreadIds: [sub] };
      start(main, wait);
      finish(main, { ...wait, agentsStates: { [sub]: { status: 'completed', message: 'checked' } } });
      usage(main, { inputTokens: 12000, outputTokens: 800 });
      // A later child update must not replace the parent's totals either.
      usage(sub, { totalTokens: 500 });
      notify(main, 'turn/completed', { turn: { ...turn, status: 'completed' } });
    }
    if (!method) {
      log({ id, result });
      if (id === 'cmd') {
        finish(sub, { id, type: 'commandExecution', exitCode: 0 });
        start(sub, { type: 'fileChange', id: 'edit', changes: [{ path: 'child.txt', diff: '+child' }] });
        start(main, { type: 'agentMessage', id: 'edit' });
        request('edit', 'item/fileChange/requestApproval', { itemId: 'edit' });
      } else if (id === 'edit') {
        finish(sub, { id, type: 'fileChange' });
        request('mcp', 'mcpServer/elicitation/request', { itemId: 'mcp', serverName: 'fake', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'inspect' } });
      } else if (id === 'mcp') {
        request('ask', 'item/tool/requestUserInput', { itemId: 'ask', questions: [{ id: 'q', question: 'private?' }] });
      } else if (id === 'ask') delta('stop');
    }
    if (method === 'turn/interrupt') {
      log(params);
      reply({});
      if (++interrupts === 2) notify(main, 'turn/completed', { turn: { ...turn, status: 'interrupted' } });
    }
  }
}

const tmp = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'codex-threads-'));
try {
  process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
  fs.mkdirSync(process.env.CRUNCH_DATA_DIR);
  process.env.CRUNCH_CODEX_BIN = path.join(tmp, 'fake-codex.mjs');
  fs.writeFileSync(process.env.CRUNCH_CODEX_BIN, `await (${fakeCodex})();`);
  const { runTurn } = await import('../server/harness/codex.js');
  const { writtenBy } = await import('../server/written.js');
  for (const mode of ['stream', 'stop']) {
    const log = path.join(tmp, mode + '.jsonl');
    const events = [];
    const approvals = [];
    const checks = [];
    const questions = [];
    const ctl = new AbortController();
    const approve = async ({ id, tool, details }) => {
      approvals.push({ id, tool, details });
      return 'allow';
    };
    approve.outcome = {
      before(id) { checks.push(['before', id]); return true; },
      has: () => true,
      after(id) { checks.push(['after', id]); },
    };
    const queue = [];
    let push;
    const inbox = {
      get size() { return queue.length; },
      take: () => queue.splice(0),
      onPush(fn) { push = fn; return () => {}; },
    };
    let exited;
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const running = runTurn({
        messages: [{ role: 'user', content: 'test' }], model: 'default', workspace: tmp, skills: false,
        env: { TEST_LOG: log, TEST_MODE: mode }, signal: ctl.signal, approve, inbox,
        ask: async (q) => { questions.push(q); return { how: 'aborted' }; },
        _listProcs: async () => new Map(), _abortFallbackMs: 1000,
        _onServer: (s) => { exited = s.exited; },
        emit(event) {
          events.push(event);
          if (event.type !== 'text.delta') return;
          if (event.text === 'stop') {
            checks.push(['stop']);
            ctl.abort();
          }
          if (event.text === 'ミングと発光を確認しました。') {
            queue.push({ id: 'steer', content: 'continue' });
            push();
          }
        },
      });
      if (mode === 'stop') await assert.rejects(running, /aborted/);
      else await running;
    } finally {
      clearTimeout(timer);
      await exited;
    }
    const rpc = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const of = (type) => events.filter((e) => e.type === type);
    assert.equal(questions.length, 0);
    assert.deepEqual(events.filter((e) => /^(thinking\.|question\.|context$|error$)/.test(e.type)), []);
    if (mode === 'stream') {
      const answer = '鰻が文字を吸い込む3回のタイミングと発光を確認しました。';
      assert.deepEqual(rpc, [{ threadId: 'thread-main', expectedTurnId: 'turn-main' }]);
      const parts = of('text.delta');
      assert.equal(parts.map((e) => e.text).join(''), answer);
      assert.equal(events.indexOf(parts[1]), events.indexOf(parts[0]) + 1);
      assert.deepEqual(of('turn.end').map((e) => e.messages[0].content), [answer]);
      assert.deepEqual(of('usage').map((e) => [e.prompt, e.completion]), [[12000, 800]]);
      const calls = of('tool.call');
      assert.deepEqual(calls.map((e) => e.name), ['subagent:spawnAgent', 'subagent:wait']);
      assert.deepEqual(JSON.parse(calls[0].args), { model: 'fake', effort: 'high', prompt: 'inspect' });
      assert.equal(JSON.parse(calls[1].args).agents, 1);
      const results = of('tool.result');
      assert.deepEqual(results.map((e) => e.id), ['spawn', 'wait']);
      assert.equal(results[1].summary, '1 agent · completed');
      assert.match(results[1].output, /completed.*checked/);
    } else {
      assert.deepEqual(approvals.map((a) => [a.id, a.tool]), [
        ['thread-sub-2:cmd', 'run_command'], ['thread-sub-2:edit', 'edit_file'], ['thread-sub-2:mcp', 'mcp:fake/inspect'],
      ]);
      assert.equal(approvals[0].details.op.command, 'echo child');
      const file = path.join(tmp, 'child.txt');
      assert.deepEqual(approvals[1].details.op.paths, [file]);
      assert.match(approvals[1].details.preview, /\+child/);
      assert.ok(writtenBy(file, 0, Date.now(), { by: 'edit' }));
      // A deferred check in guard.settle() after STOP would be too late.
      assert.deepEqual(checks, [['before', 'thread-sub-2:cmd'], ['after', 'thread-sub-2:cmd'], ['stop']]);
      assert.deepEqual(of('tool.call'), []);
      assert.deepEqual(of('tool.result'), []);
      assert.deepEqual(rpc.slice(0, 2).map((r) => r.result.decision), ['accept', 'accept']);
      assert.equal(rpc[2].result.action, 'accept');
      assert.deepEqual(rpc[3], { id: 'ask', result: { answers: {} } });
      assert.deepEqual(rpc.slice(4), [
        { threadId: 'thread-main', turnId: 'turn-main' },
        { threadId: 'thread-sub-2', turnId: 'turn-sub-2' },
      ]);
    }
    console.log('PASS codex subagent ' + mode);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
