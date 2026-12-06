// Checks for the backstage model's call times (the order inside a step) and its second job, the BOSS's one-line
// description (server/backstage.js, server/boss-line.js). Called from scripts/server-test.js:
//   backstageUnitChecks    in-process: the order by speed, the BOSS line's own "auto" steps, keys taken out of a
//                          command, a line written (and used again), one that fails, one stopped by the answer
//   backstageServerChecks  against the test server with the mock: the line comes after the BOSS, the waiting item
//                          carries it, the same command again uses it at once, the times are shown
// No real model is called. Server modules are imported inside the functions: CRUNCH_DATA_DIR is set first.

import fs from 'node:fs';
import path from 'node:path';

// ── in-process ──────────────────────────────────────────────────────────
export async function backstageUnitChecks({ check, sleep }) {
  const b = await import('../../server/backstage.js');
  const bl = await import('../../server/boss-line.js');

  // the order inside a step: not measured yet first (to measure them once), then the faster
  const two = [
    { ref: 'a/inkling-small', provider: 'a', id: 'inkling-small', label: 'Inkling Small', ready: true },
    { ref: 'b/gpt-mini', provider: 'b', id: 'gpt-mini', label: 'GPT mini', ready: true },
    { ref: 'c/flash-lite', provider: 'c', id: 'flash-lite', label: 'Flash Lite', ready: true },
  ];
  const ms = { 'a/inkling-small': 2400, 'b/gpt-mini': 900 };
  const sp = (ref) => (ref in ms ? ms[ref] : null);
  check(b.bySpeed(two, sp).map((m) => m.ref).join() === 'c/flash-lite,b/gpt-mini,a/inkling-small', `inside a step: an unmeasured model first, then the faster (${b.bySpeed(two, sp).map((m) => m.ref)})`);
  ms['c/flash-lite'] = 1500;
  const p1 = b.pickAuto(two, { speed: sp });
  check(p1.ref === 'b/gpt-mini' && p1.steps[0].ms === 900, `auto picks the fastest small model of the step, and says its time (${p1.ref} ${p1.steps[0].ms})`);
  // the times kept: an average that follows the latest calls
  b.clearSpeeds();
  b.recordSpeed('x/m', 1000);
  b.recordSpeed('x/m', 2000);
  check(b.speedOf('x/m') === 1300 && b.speedTable()['x/m'].n === 2 && b.speedTable()['x/m'].last === 2000 && b.speedOf('x/none') === null, `the average: 70% the one before, 30% the new call (${b.speedOf('x/m')})`);

  // the BOSS line's "auto": only the small API models (Claude Code / Codex start a program for every call)
  const models = [
    { ref: 'claude-code/haiku', provider: 'claude-code', id: 'haiku', label: 'Haiku', ready: true, harness: true },
    { ref: 'codex/x-codex-mini', provider: 'codex', id: 'x-codex-mini', label: 'Codex Mini', ready: true, harness: true },
  ];
  const noApi = b.pickAuto(models, { job: 'bossLine', speed: () => null });
  const withApi = b.pickAuto([...models, two[0]], { job: 'bossLine', speed: () => null });
  check(noApi.ref === null && noApi.steps.length === 1 && noApi.steps[0].id === 'api' && withApi.ref === 'a/inkling-small' && b.pickAuto(models, { speed: () => null }).ref === 'claude-code/haiku', `the BOSS line's auto uses only small API models; the prohibitions' auto still goes on to Haiku (${JSON.stringify(noApi.steps)})`);
  check(b.backstageOf({}).jobs.bossLine === 'same' && b.cleanBackstage({ model: 'auto', jobs: { prohibitions: 'off' } }).jobs.bossLine === 'same', 'the BOSS line job: "same" by default');

  // keys that can be told by their shape are taken out of a command before it is sent. The fake keys are put together
  // when the check runs, so no key-shaped text sits in this file (the secret scan in scripts/check.js would flag it)
  const fakeOpenAi = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');
  const fakeGitHub = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123'].join('');
  const red = bl.redactSecrets(`curl -H "Authorization: Bearer abcdefgh12345678" https://x && OPENAI_API_KEY=${fakeOpenAi} node a.js --password hunter2 --token=${fakeGitHub}`);
  // nothing of them stays, not even their first letters (sk-abcdef…, the GitHub prefix)
  check(!['abcdefgh1234', fakeOpenAi.slice(0, 9), 'hunter2', fakeGitHub.slice(0, 4)].some((s) => red.includes(s)) && /Bearer \[secret\]/.test(red) && /OPENAI_API_KEY=\[secret\]/.test(red) && /--password \[secret\]/.test(red) && /^curl -H/.test(red) && bl.redactSecrets('npm test') === 'npm test', `keys and tokens become [secret] (${red})`);
  // "token" in prose stays; a token value after it (with a digit) does not
  const prose = 'compare two token sequences, token by token';
  check(bl.redactSecrets(prose) === prose && bl.redactSecrets('echo token abcd1234efgh') === 'echo token [secret]', `"token <word>" is a secret only with a digit (${bl.redactSecrets('token abcd1234efgh')})`);

  // a line from the mock, then the same command again without a call; a broken answer; a BOSS answered first
  b.clearSpeeds();
  bl.clearBossLines();
  const deps = {
    config: () => ({ backstage: { model: 'mock/mock-agent', jobs: { prohibitions: 'off', bossLine: 'same' } } }),
    settings: { models: () => [{ ref: 'mock/mock-agent', provider: 'mock', id: 'mock-agent', label: 'MOCK AGENT', ready: true }], resolve: (ref) => (ref === 'mock/mock-agent' ? { ref, provider: 'mock', label: 'MOCK AGENT', ready: true } : null) },
    harnesses: { caps: () => null, snapshot: () => [] },
  };
  const lines = new bl.BossLines(deps);
  const evs = [];
  const emit = (e) => evs.push(e);
  const until = async (fn) => {
    for (let i = 0; i < 100 && !fn(); i++) await sleep(50);
  };
  lines.start({ id: 's:1', tool: 'run_command', target: 'npm test' }, { emit, lang: 'ja' });
  await until(() => evs.some((e) => e.id === 's:1' && e.state === 'done'));
  const done1 = evs.find((e) => e.id === 's:1' && e.state === 'done');
  check(evs[0] && evs[0].state === 'pending' && evs[0].model.ref === 'mock/mock-agent' && done1 && /npm/.test(done1.text) && done1.ms >= 0 && b.speedOf('mock/mock-agent') != null, `a command's line: "writing" first, then the line; the call's time is kept (${JSON.stringify(done1)})`);
  lines.start({ id: 's:2', tool: 'run_command', target: 'npm test' }, { emit, lang: 'ja' });
  const again = evs.filter((e) => e.id === 's:2');
  check(again.length === 1 && again[0].state === 'done' && again[0].cached && again[0].text === done1.text, 'the same command again: the line written before, at once, without a call');
  lines.start({ id: 's:3', tool: 'run_command', target: 'npm test' }, { emit, lang: 'en' });
  await until(() => evs.some((e) => e.id === 's:3' && e.state === 'done'));
  check(/Runs npm/.test((evs.find((e) => e.id === 's:3' && e.state === 'done') || {}).text || ''), 'another language is another line');
  lines.start({ id: 's:4', tool: 'run_command', target: 'make [bossline:bad]' }, { emit, lang: 'ja' });
  await until(() => evs.some((e) => e.id === 's:4' && e.state !== 'pending'));
  check((evs.find((e) => e.id === 's:4' && e.state !== 'pending') || {}).state === 'failed', 'a broken answer: "failed" (the BOSS just has no line)');
  lines.start({ id: 's:5', tool: 'run_command', target: 'sleep 9 [bossline:slow]' }, { emit, lang: 'ja' });
  await sleep(150);
  lines.stop('s:5');
  await sleep(600);
  check(evs.filter((e) => e.id === 's:5').map((e) => e.state).join() === 'pending', 'the BOSS answered first: the call stops and no line comes');
  lines.start({ id: 's:6', tool: 'write_file', target: 'a.txt' }, { emit, lang: 'ja' });
  lines.start({ id: 's:7', tool: 'run_command', target: 'rm x', prohibited: { hits: [] } }, { emit, lang: 'ja' });
  check(!evs.some((e) => e.id === 's:6' || e.id === 's:7'), 'only a command\'s BOSS gets a line (not a file write, not a prohibition\'s warning)');
  const off = new bl.BossLines({ ...deps, config: () => ({ backstage: { model: 'mock/mock-agent', jobs: { bossLine: 'off' } } }) });
  off.start({ id: 's:8', tool: 'run_command', target: 'ls -la' }, { emit, lang: 'ja' });
  check(!evs.some((e) => e.id === 's:8'), 'the job turned off: no line');
  b.clearSpeeds();
  bl.clearBossLines();
}

// ── against the test server ─────────────────────────────────────────────
export async function backstageServerChecks({ check, request, sse, sleep, tmp }) {
  const until = async (fn, n = 200) => {
    for (let i = 0; i < n; i++) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };
  const put = await request('PUT', '/api/orchestrator/config', { backstage: { model: 'mock/mock-agent', jobs: { prohibitions: 'off', bossLine: 'same' } } });
  check(put.status === 200 && put.json.backstage.jobs.bossLine === 'same', `the BOSS line job is saved with the others (${put.status} ${JSON.stringify(put.json && put.json.backstage)})`);
  const dir = fs.mkdtempSync(path.join(tmp, 'crunch-bossline-'));
  const S = (await request('POST', '/api/sessions', { workspace: dir })).json;
  // the BOSSes: a file write is refused at once; a command's BOSS when its line has come (the waiting item is read
  // first), or after 8 s when none comes (the mock may ask for more than one command)
  const answerer = (evs, metas) => {
    const answered = new Set();
    const deny = (id, ms) =>
      setTimeout(() => {
        if (answered.has(id)) return;
        answered.add(id);
        request('POST', '/api/approval', { id, decision: 'deny' });
      }, ms);
    return (ev) => {
      evs.push(ev);
      if (ev.type === 'approval.request' && ev.tool !== 'run_command') deny(ev.id, 30);
      else if (ev.type === 'approval.request') deny(ev.id, 8000);
      else if (ev.type === 'approval.explain' && ev.state !== 'pending') {
        request('GET', `/api/sessions/${S.id}`).then((r) => {
          if (metas && r.json) metas.push(r.json.session);
          deny(ev.id, 0);
        });
      }
    };
  };
  const evs = [];
  const metas = [];
  await request('POST', `/api/sessions/${S.id}/turn`, { content: 'ログイン画面のバグを直して', display: { text: 'ログイン画面のバグを直して' } });
  const st = sse('GET', `/api/sessions/${S.id}/stream?from=0`, undefined, answerer(evs, metas));
  await st.done;
  const req = evs.find((e) => e.type === 'approval.request' && e.tool === 'run_command');
  const done = req && evs.find((e) => e.type === 'approval.explain' && e.state === 'done' && e.id === req.id);
  const pend = req && evs.find((e) => e.type === 'approval.explain' && e.state === 'pending' && e.id === req.id);
  const metaSeen = metas.find((m) => (m.pendings || []).some((p) => req && p.id === req.id)) || null;
  const item = metaSeen && metaSeen.pendings.find((p) => req && p.id === req.id);
  check(req && pend && done && pend.id === req.id && done.id === req.id && pend.seq > req.seq && /npm/.test(done.text) && pend.model.ref === 'mock/mock-agent', `the command's BOSS gets its line after it opens ("writing", then the line) (${JSON.stringify(done)})`);
  check(item && item.explain === done.text, `the waiting item carries the line (the card of another session, the BOSS QUEUE) (${JSON.stringify(item)})`);
  const writes = evs.filter((e) => e.type === 'approval.request' && e.tool !== 'run_command').map((e) => e.id);
  check(!evs.some((e) => e.type === 'approval.explain' && writes.includes(e.id)), 'no line for the other BOSSes (file writes)');
  // the same command in another turn: the line at once, without a call
  const evs2 = [];
  await request('POST', `/api/sessions/${S.id}/turn`, { content: 'もう一度', display: { text: 'もう一度' } });
  const st2 = sse('GET', `/api/sessions/${S.id}/stream?from=0`, undefined, answerer(evs2, null));
  await st2.done;
  const req2 = evs2.find((e) => e.type === 'approval.request' && e.tool === 'run_command' && e.target === (req && req.target));
  const ex2 = req2 ? evs2.filter((e) => e.type === 'approval.explain' && e.id === req2.id) : [];
  check(done && ex2.length === 1 && ex2[0].state === 'done' && ex2[0].cached && ex2[0].text === done.text, `the same command again: its line at once, without a call (${JSON.stringify(ex2)})`);
  // the times and each job's model on the settings view
  const view = (await request('GET', '/api/orchestrator/backstage')).json;
  const mock = view && view.choices.find((c) => c.ref === 'mock/mock-agent');
  check(view && view.jobs.bossLine && view.jobs.bossLine.model && view.jobs.bossLine.model.ref === 'mock/mock-agent' && view.autoJobs.bossLine.steps.length === 1 && view.autoJobs.bossLine.steps[0].id === 'api' && view.autoJobs.prohibitions.steps.length === 3 && mock && mock.ms > 0, `the settings view: each job's model, each job's own auto steps, the time of a model's calls (${JSON.stringify(view && { bossLine: view.jobs.bossLine, steps: view.autoJobs.bossLine.steps, ms: mock && mock.ms })})`);
  await request('PUT', '/api/orchestrator/config', { backstage: { model: 'auto', jobs: { prohibitions: 'off', bossLine: 'same' } } });
  await request('DELETE', `/api/sessions/${S.id}`);
}
