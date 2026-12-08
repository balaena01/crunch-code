// Checks for the prohibition suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js) and the backstage model
// (server/backstage.js). Called from scripts/server-test.js:
//   suggestUnitChecks    in-process: the auto pick, the source hash, the "ask or not" table, the candidate check,
//                        the saved file (declined kept through every edit)
//   suggestServerChecks  against the test server with the mock as the backstage model: no list, same hash, changed
//                        hash, broken JSON, no backstage model, the stop button, and the review's answers (add, edit
//                        and add, do not add, all later) as they are saved
// No real model is called. Server modules are imported inside the functions: CRUNCH_DATA_DIR is set first.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readSession } from '../../server/session-files.js'; // (reads nothing when it loads)

// base: where to make it (the server checks use the test's work folder, removed at the end of the whole test: a
// session's folder becomes the "last folder" new sessions start in, so it must stay until then)
const repoDir = (name, agents, base = os.tmpdir()) => {
  const dir = fs.mkdtempSync(path.join(base, `crunch-suggest-${name}-`));
  fs.mkdirSync(path.join(dir, '.git'));
  if (agents != null) fs.writeFileSync(path.join(dir, 'AGENTS.md'), agents);
  return dir;
};
// the AGENTS.md lines the mock's fixed candidates quote (server/orchestrator/mockplay.js MOCK_SUGGESTIONS)
const AGENTS = ['# rules', 'git add -A を使わない。ファイルを1つずつ指定する。', '.env を書き換えない。', 'コミットとプッシュは、頼まれたときだけ。', ''].join('\n');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── in-process ──────────────────────────────────────────────────────────
export async function suggestUnitChecks({ check }) {
  const b = await import('../../server/backstage.js');
  const rs = await import('../../server/rules-suggest.js');
  const pr = await import('../../server/prohibitions.js');

  // the auto pick: API small → Claude Code Haiku → Codex small; mock and ACP never; near / held skipped
  const models = [
    { ref: 'deepseek/deepseek-chat', provider: 'deepseek', id: 'deepseek-chat', label: 'DeepSeek Chat', ready: true },
    { ref: 'mock/mock-agent', provider: 'mock', id: 'mock-agent', label: 'MOCK AGENT', ready: true },
    { ref: 'claude-code/haiku', provider: 'claude-code', id: 'haiku', label: 'Haiku', ready: true, harness: true },
    { ref: 'codex/gpt-x-codex-mini', provider: 'codex', id: 'gpt-x-codex-mini', label: 'Codex Mini', ready: true, harness: true },
    { ref: 'gemini/flash-lite', provider: 'gemini', id: 'flash-lite', label: 'Gemini Flash-Lite', ready: true, harness: true },
  ];
  const small = { ref: 'inkling/inkling-2-small', provider: 'inkling', id: 'inkling-2-small', label: 'Inkling 2 Small', ready: true };
  const p1 = b.pickAuto([...models, small]);
  const p2 = b.pickAuto(models);
  const p3 = b.pickAuto(models, { near: (r) => (r === 'claude-code/haiku' ? { pct: 93 } : null) });
  const p4 = b.pickAuto(models, { held: (r) => (r === 'claude-code/haiku' ? { until: Date.now() + 60000 } : null), near: (r) => (r === 'codex/gpt-x-codex-mini' ? { pct: 95 } : null) });
  const p5 = b.pickAuto([models[0], models[1], models[4], { ...models[2], ready: false }]);
  check(p1.ref === small.ref && p1.steps[0].state === 'pick' && p1.steps[1].state === 'spare', `auto: a small API model first (${p1.ref})`);
  check(p2.ref === 'claude-code/haiku' && p2.steps[0].state === 'none' && p2.steps[2].state === 'spare', `auto: then Claude Code's Haiku; DeepSeek Chat (no "small" in its name) and the mock are not picked (${p2.ref})`);
  check(p3.ref === 'codex/gpt-x-codex-mini' && p3.steps[1].state === 'near' && p3.steps[1].pct === 93, `auto: a model at 90%+ is skipped, the next step is used (${p3.ref})`);
  check(p4.ref === null && p4.steps[1].state === 'held' && p4.steps[2].state === 'near', `auto: held and nearly used up → none (${JSON.stringify(p4.steps)})`);
  check(p5.ref === null && p5.steps[1].state === 'notReady' && p5.steps.every((s) => s.state !== 'pick'), `auto: no usable model → none; Gemini (ACP) is never picked (${JSON.stringify(p5.steps)})`);
  check(b.SMALL.test('Inkling 2 Small') && b.SMALL.test('gpt-5.1-codex-mini') && b.SMALL.test('flash-lite') && !b.SMALL.test('gemini-pro') && !b.SMALL.test('minimax-m2'), 'auto: "small" is a whole word in the name');
  const caps = (id) => ({ 'claude-code': { structured: 'schema' }, codex: { structured: 'schema' }, gemini: { structured: 'text' } })[id] || null;
  let acpRefused = false;
  try {
    b.cleanBackstage({ model: 'gemini/flash-lite' }, (ref) => b.canBackstage({ provider: 'harness', harness: ref.split('/')[0] }, caps));
  } catch (e) {
    acpRefused = e.key === 'err.orch.field';
  }
  check(acpRefused && b.cleanBackstage({ model: 'codex/x', jobs: { prohibitions: 'off' } }, () => true).jobs.prohibitions === 'off' && b.backstageOf({}).model === 'auto' && b.backstageOf({}).jobs.prohibitions === 'same', 'the setting: auto / same by default; an ACP model is refused');

  // the source mark: CRLF and a BOM do not change it
  check(pr.sourceHash('a\nb\n') === pr.sourceHash('﻿a\r\nb\r\n') && pr.sourceHash('a\nb\n') === sha('a\nb\n'), 'the source hash reads CRLF as LF and drops a BOM');

  // ask or not
  const none = repoDir('none', null);
  check(rs.decide(none).reason === 'noFiles', 'no CLAUDE.md / AGENTS.md: nothing to ask');
  const r1 = repoDir('unit', AGENTS);
  fs.mkdirSync(path.join(r1, 'pkg'));
  fs.writeFileSync(path.join(r1, 'pkg', 'CLAUDE.md'), '@AGENTS.md\n');
  fs.writeFileSync(path.join(r1, 'pkg', 'empty.md'), '');
  const d1 = rs.decide(path.join(r1, 'pkg'));
  check(d1.ask && d1.files.map((f) => f.file).join() === 'AGENTS.md,pkg/CLAUDE.md' && d1.files[0].sha256 === sha(AGENTS) && !d1.exists, `no list yet: ask; the files from the root down to the work folder (${d1.files && d1.files.map((f) => f.file)})`);
  pr.saveProhibitions(r1, { sources: d1.files.map((f) => ({ file: f.file, sha256: f.sha256, size: f.size })), items: [] });
  check(rs.decide(path.join(r1, 'pkg')).reason === 'same', 'every file in `sources` with the same hash: nothing to ask');
  fs.writeFileSync(path.join(r1, 'pkg', 'CLAUDE.md'), '@AGENTS.md\r\n');
  check(rs.decide(path.join(r1, 'pkg')).reason === 'same', 'the same file with CRLF line ends: still the same');
  fs.writeFileSync(path.join(r1, 'pkg', 'CLAUDE.md'), '@AGENTS.md\nnew line\n');
  const d2 = rs.decide(path.join(r1, 'pkg'));
  check(d2.ask, 'a file changed: ask');
  rs.markSeen(r1, { key: d2.key, outcome: 'later' });
  check(rs.decide(path.join(r1, 'pkg')).reason === 'seen' && rs.decide(path.join(r1, 'pkg'), { ignoreSeen: true }).ask && rs.suggestState(path.join(r1, 'pkg')).state === 'later', '"later" for these files: not asked again (the GRIMOIRE page can still open it)');
  fs.rmSync(path.join(r1, 'pkg', 'CLAUDE.md'));
  check(rs.decide(path.join(r1, 'pkg')).reason === 'same', 'a file that was removed does not count');
  fs.writeFileSync(path.join(r1, '.crunch-code', 'prohibitions.json'), '{ broken');
  check(rs.decide(r1).reason === 'unreadable', 'an unreadable list: nothing to ask (the page says so)');

  // the candidate check: quote → line, unreadable shape dropped, examples against the real matcher, known ones out
  const r2 = repoDir('clean', AGENTS);
  const files = rs.sourceFiles(r2).files;
  const raw = {
    candidates: [
      { text: 'git add -A を使わない', commands: ['git add -A', '-A'], hits: ['git add --all'], misses: ['$ git add src/a.js'], source: { file: 'AGENTS.md', quote: 'git add -A を使わない。' } },
      { text: '.env を書き換えない', paths: ['.env'], hits: ['.envrc'], misses: [], source: { file: 'agents.md', quote: 'not in the file' } },
      { text: 'コミットは頼まれたときだけ', source: { file: 'AGENTS.md', quote: 'コミットとプッシュは、頼まれたときだけ。' } },
      { text: 'すでにある', commands: ['npm publish'], source: { file: 'AGENTS.md', quote: '# rules' } },
      { text: 'AGENTS.md を変えない', paths: ['AGENTS.md'], source: { file: 'AGENTS.md', quote: '# rules' } },
      { text: 'x', source: { file: 'OTHER.md', quote: 'x' } },
    ],
  };
  const { candidates: cs, dropped } = rs.cleanCandidates(raw, { files, root: r2, items: [{ text: 'すでにある。' }], declined: [] });
  const [c1, c2, c3] = cs;
  check(cs.length === 3 && dropped.known === 2 && dropped.bad === 1, `known ones and ones from another file are left out (${cs.length} kept, ${JSON.stringify(dropped)})`);
  check(c1.source.line === 2 && c1.commands.join() === 'git add -A' && c1.warn.includes('shapeDropped') && c1.examples[0].op === '$ git add --all' && c1.examples[0].got === true && c1.examples[1].got === false && !c1.warn.includes('exampleMismatch') && c1.around && c1.around.from === 1, `a command candidate: line from the quote, the bad shape dropped, "$ " added to its example, both examples as expected (${JSON.stringify(c1)})`);
  check(c2.source.file === 'AGENTS.md' && c2.source.line === null && c2.warn.includes('quoteNotFound') && c2.warn.includes('exampleMismatch') && c2.examples[0].got === false, `a path candidate: a quote that is not in the file, an example that does not match (${JSON.stringify(c2.warn)})`);
  check(c3.kind === 'instruction' && c3.examples.length === 0 && c3.source.line === 4, 'a candidate without shapes is an instruction only');

  // the file: suggested items and declined ones, kept through the page's edits
  const r3 = repoDir('file', AGENTS);
  pr.addItem(r3, { text: 'by hand', commands: ['npm publish'] });
  const ap = pr.applySuggestions(r3, { add: [{ text: 'git add -A を使わない', commands: ['git add -A'], examples: ['$ git add --all'], source: { file: 'AGENTS.md', line: 2, sha256: sha(AGENTS) } }], decline: [{ text: 'コミットは頼まれたときだけ', source: { file: 'AGENTS.md', line: 4 } }], sources: [{ file: 'AGENTS.md', sha256: sha(AGENTS), size: 10 }] });
  let v = pr.loadProhibitions(r3);
  check(ap.added.length === 1 && v.items.length === 2 && v.items[1].by === 'suggested' && v.items[1].source.line === 2 && v.items[1].source.sha256 === sha(AGENTS) && v.declined[0].text === 'コミットは頼まれたときだけ' && v.sources[0].sha256 === sha(AGENTS), 'saved: the suggested item with its source, the declined one, the sources');
  pr.updateItem(r3, v.items[0].id, { text: 'by hand 2' });
  pr.removeItem(r3, v.items[1].id);
  pr.addItem(r3, { text: 'another' });
  v = pr.loadProhibitions(r3);
  check(v.declined.length === 1 && v.sources.length === 1 && v.items.length === 2, 'declined and sources stay through add / change / remove');
  let bad = null;
  try {
    pr.applySuggestions(r3, { add: [{ text: 'x', commands: ['-A'] }] });
  } catch (e) {
    bad = e;
  }
  check(bad && bad.status === 400 && pr.loadProhibitions(r3).items.length === 2, 'a bad shape in the answers writes nothing');
  for (const d of [none, r1, r2, r3]) fs.rmSync(d, { recursive: true, force: true });
}

// ── against the test server ─────────────────────────────────────────────
export async function suggestServerChecks({ check, request, sse, sleep, dataDir, tmp }) {
  const until = async (fn, n = 200) => {
    for (let i = 0; i < n; i++) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };
  const backstage = (value) => request('PUT', '/api/orchestrator/config', { backstage: value });
  const start = async (sid, text) => {
    const evs = [];
    const res = await request('POST', `/api/sessions/${sid}/turn`, { content: text, display: { text } });
    const st = sse('GET', `/api/sessions/${sid}/stream?from=0`, undefined, (ev) => {
      evs.push(ev);
      // the mock's own BOSSes: refused, the turn ends soon
      if (ev.type === 'approval.request') setTimeout(() => request('POST', '/api/approval', { id: ev.id, decision: 'deny' }), 30);
    });
    return { res, evs, st };
  };
  const types = (t) => t.evs.map((e) => e.type).filter((x) => !x.startsWith('stream.'));
  const fileOf = (repo) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(repo, '.crunch-code', 'prohibitions.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  const seen = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dataDir, 'backstage', 'rules-seen.json'), 'utf8'));
    } catch {
      return {};
    }
  };
  const seenOf = (repo) => Object.entries(seen()).find(([k]) => k.toLowerCase() === path.resolve(repo).toLowerCase());

  // (the BOSS's one-line description stays off: scripts/server-test.js, where the server's first config is written)
  const put = await backstage({ model: 'mock/mock-agent', jobs: { prohibitions: 'same', bossLine: 'off' } });
  const acp = await backstage({ model: 'gemini/flash-lite' });
  check(put.status === 200 && put.json.backstage.model === 'mock/mock-agent' && acp.status === 400, `the backstage model is saved in the orchestrator config; an ACP model is refused (${put.status}, ${acp.status})`);
  const view = (await request('GET', '/api/orchestrator/backstage')).json;
  check(view && view.setting.model === 'mock/mock-agent' && Array.isArray(view.auto.steps) && view.auto.steps.length === 3 && view.choices.some((c) => c.ref === 'mock/mock-agent') && !view.choices.some((c) => /^(gemini|grok)\//.test(c.ref)) && view.jobs.prohibitions.model && view.jobs.prohibitions.model.dest.kind === 'mock', `GET /api/orchestrator/backstage: the setting, the auto steps, the models that can be picked (no ACP) (${view && JSON.stringify(view.auto)})`);

  // 1. no list yet: the review waits as the session's gate (NEEDS YOU)
  const repo = repoDir('srv', AGENTS, tmp);
  const S1 = (await request('POST', '/api/sessions', { workspace: repo })).json;
  const t1 = await start(S1.id, 'こんにちは');
  await until(() => t1.evs.some((e) => e.type === 'rules.review.request'));
  const req = t1.evs.find((e) => e.type === 'rules.review.request');
  const gate = req && req.gate;
  const meta = (await request('GET', `/api/sessions/${S1.id}`)).json.session;
  check(gate && gate.candidates.length === 3 && t1.evs.some((e) => e.type === 'rules.scan.start' && e.model.ref === 'mock/mock-agent' && e.files[0].file === 'AGENTS.md') && t1.evs.some((e) => e.type === 'rules.scan.end' && e.outcome === 'candidates' && e.n === 3), `no list: the mock writes 3 candidates and the review is offered (${types(t1).join(' ')})`);
  check(meta.state === 'blocked' && meta.pending && meta.pending.kind === 'rules' && meta.pending.count === 3 && meta.pendings.some((p) => p.kind === 'rules'), `the session is NEEDS YOU while the review waits (${meta.state} ${JSON.stringify(meta.pending)})`);
  const [g1, g2, g3] = gate ? gate.candidates : [];
  check(g1 && g1.kind === 'checked' && g1.source.line === 2 && g1.examples.every((e) => e.got === e.want) && g2.paths[0] === '.env' && g2.examples.map((e) => e.got).join() === 'true,true,false' && g3.kind === 'instruction' && gate.model.dest.kind === 'mock', `the candidates: shapes, example operations checked by the matcher, the source line, where the text went (${JSON.stringify(gate && gate.candidates.map((c) => [c.kind, c.source.line]))})`);
  check(!types(t1).includes('turn.start'), 'the AI has not started while the review waits');
  const stale = await request('POST', `/api/sessions/${S1.id}/rules/review`, { gateId: 'r-nothere', action: 'save', decisions: [] });
  const wrongKind = await request('POST', `/api/sessions/${S1.id}/orch/party`, { gateId: gate.gateId, action: 'start' });
  const missing = await request('POST', `/api/sessions/${S1.id}/rules/review`, { gateId: gate.gateId, action: 'save', decisions: [{ cid: 'c1', choice: 'add' }] });
  const badEdit = await request('POST', `/api/sessions/${S1.id}/rules/review`, { gateId: gate.gateId, action: 'save', decisions: [{ cid: 'c1', choice: 'add' }, { cid: 'c2', choice: 'edit', item: { text: '.env', commands: ['-A'] } }, { cid: 'c3', choice: 'decline' }] });
  const still = (await request('GET', `/api/sessions/${S1.id}`)).json.session;
  check(stale.status === 409 && wrongKind.status === 409 && missing.status === 400 && badEdit.status === 400 && still.pending && still.pending.kind === 'rules' && !fileOf(repo), `a stale id or the party's answer: 409; a missing choice or a bad edited shape: 400, the review stays open, nothing is written (${stale.status} ${wrongKind.status} ${missing.status} ${badEdit.status})`);

  // 2. add / edit and add / do not add: saved as they are; the AI starts after, with the new items in its reminders
  const ok = await request('POST', `/api/sessions/${S1.id}/rules/review`, { gateId: gate.gateId, action: 'save', decisions: [{ cid: 'c1', choice: 'add' }, { cid: 'c2', choice: 'edit', item: { text: '.env を書き換えない', paths: ['.env', '.env.*'], examples: ['.env.local'] } }, { cid: 'c3', choice: 'decline' }] });
  await t1.st.done;
  const f1 = fileOf(repo);
  const it1 = f1 && f1.items[0];
  const it2 = f1 && f1.items[1];
  check(ok.status === 200 && ok.json.added === 1 && ok.json.edited === 1 && ok.json.declined === 1, `the answer is saved (${ok.status} ${JSON.stringify(ok.json)})`);
  check(f1 && f1.items.length === 2 && it1.by === 'suggested' && it1.text === 'git add -A を使わない。ファイルを1つずつ指定する' && it1.commands.join() === 'git add -A,git commit -a' && it1.examples.join() === '$ git add --all' && it1.source.file === 'AGENTS.md' && it1.source.line === 2 && it1.source.sha256 === sha(AGENTS), `"add": the candidate as it was, by "suggested", with its source and the hash (${JSON.stringify(it1)})`);
  check(it2 && it2.by === 'suggested' && it2.paths.join() === '.env,.env.*' && it2.examples.join() === '.env.local' && it2.source.line === 3, `"edit and add": the edited item, by "suggested", the source kept (${JSON.stringify(it2)})`);
  check(f1 && f1.declined.length === 1 && f1.declined[0].text === 'コミットとプッシュは、頼まれたときだけ' && f1.declined[0].source.line === 4 && f1.sources.length === 1 && f1.sources[0].file === 'AGENTS.md' && f1.sources[0].sha256 === sha(AGENTS), `"do not add": kept in declined; sources updated (${JSON.stringify(f1 && { declined: f1.declined, sources: f1.sources })})`);
  const order = types(t1);
  check(order.indexOf('rules.scan.start') < order.indexOf('rules.review.request') && order.indexOf('rules.review.resolved') < order.indexOf('turn.start') && t1.evs.find((e) => e.type === 'rules.review.resolved').action === 'save' && t1.evs[t1.evs.length - 1].outcome === 'ok', `the AI starts after the review (${order.join(' ')})`);
  const stored = readSession(path.join(dataDir, 'sessions'), S1.id);
  const rem = stored.messages.find((m) => m._kind === 'prohibitions');
  check(rem && rem.content.includes('git add -A を使わない。ファイルを1つずつ指定する') && rem.content.includes('.env を書き換えない') && !rem.content.includes('コミットとプッシュ'), 'the first turn\'s reminder already has the items just added (not the declined one)');

  // 3. the same hash: nothing happens, the AI starts at once
  const S2 = (await request('POST', '/api/sessions', { workspace: repo })).json;
  const t2 = await start(S2.id, 'もう一度');
  await t2.st.done;
  check(!types(t2).some((x) => x.startsWith('rules.')) && types(t2)[0] === 'turn.start', `same hash: no scan, the first event is turn.start (${types(t2).slice(0, 3).join(' ')})`);

  // 4. a changed file: only the new candidate is offered (the added and the declined ones are not); "all later"
  fs.appendFileSync(path.join(repo, 'AGENTS.md'), 'dist を rm -rf で消さない。 [suggest:new]\n');
  const S3 = (await request('POST', '/api/sessions', { workspace: repo })).json;
  const t3 = await start(S3.id, '変わった');
  await until(() => t3.evs.some((e) => e.type === 'rules.review.request'));
  const gate3 = (t3.evs.find((e) => e.type === 'rules.review.request') || {}).gate;
  check(gate3 && gate3.candidates.length === 1 && gate3.candidates[0].text === 'dist を rm -rf で消さない' && gate3.dropped.known === 3, `changed hash: asked again, only the new candidate (${gate3 && JSON.stringify(gate3.candidates.map((c) => c.text))}, ${gate3 && JSON.stringify(gate3.dropped)})`);
  const later = await request('POST', `/api/sessions/${S3.id}/rules/review`, { gateId: gate3.gateId, action: 'later' });
  await t3.st.done;
  const f3 = fileOf(repo);
  check(later.status === 200 && later.json.action === 'later' && f3.items.length === 2 && f3.sources[0].sha256 === sha(AGENTS) && seenOf(repo) && seenOf(repo)[1].outcome === 'later' && seenOf(repo)[1].candidates.length === 1 && t3.evs[t3.evs.length - 1].outcome === 'ok', `"all later": the repository's file is not touched, the choice is kept in the data folder, the AI goes on (${JSON.stringify(seenOf(repo))})`);
  const S4 = (await request('POST', '/api/sessions', { workspace: repo })).json;
  const t4 = await start(S4.id, 'あとで のあと');
  await t4.st.done;
  const rv4 = (await request('GET', `/api/sessions/${S4.id}/rules`)).json;
  check(!types(t4).some((x) => x.startsWith('rules.')) && rv4.suggest.state === 'later' && rv4.suggest.count === 1, `after "later" the next new session is not asked; the GRIMOIRE page says "later" (${rv4.suggest && JSON.stringify(rv4.suggest)})`);
  // the GRIMOIRE page's "確認": the kept candidates, without a model call; saved without a turn
  const now = (await request('POST', `/api/sessions/${S4.id}/rules/suggest`, {})).json;
  check(now && now.review && now.review.model === null && now.review.candidates.length === 1, `"確認" opens the kept review at once (no model) (${JSON.stringify(now && (now.review ? now.review.model : now))})`);
  const saved4 = await request('POST', `/api/sessions/${S4.id}/rules/review`, { gateId: now.review.gateId, action: 'save', decisions: [{ cid: now.review.candidates[0].cid, choice: 'add' }] });
  const f4 = fileOf(repo);
  check(saved4.status === 200 && saved4.json.added === 1 && saved4.json.view && f4.items.length === 3 && f4.items[2].commands.join() === 'rm -rf dist' && f4.sources[0].sha256 !== sha(AGENTS) && !seenOf(repo) && saved4.json.view.suggest.state === 'same', `the page's review saves the item and the new hash (${saved4.status} ${JSON.stringify(saved4.json && saved4.json.view && saved4.json.view.suggest)})`);

  // 5. broken JSON (both rounds): no review, nothing written, nothing kept (the next session tries again)
  const repoBad = repoDir('bad', `${AGENTS}[suggest:badjson]\n`, tmp);
  const S5 = (await request('POST', '/api/sessions', { workspace: repoBad })).json;
  const t5 = await start(S5.id, '壊れた JSON');
  await t5.st.done;
  const end5 = t5.evs.find((e) => e.type === 'rules.scan.end');
  check(end5 && end5.outcome === 'badJson' && !types(t5).includes('rules.review.request') && types(t5).includes('turn.start') && t5.evs[t5.evs.length - 1].outcome === 'ok' && !fileOf(repoBad) && !seenOf(repoBad), `broken JSON: the AI goes on, nothing is written or kept (${types(t5).join(' ')})`);

  // 6. the stop button of the waiting card: the scan stops, the turn goes on, "stopped" is kept
  const repoSlow = repoDir('slow', `${AGENTS}[suggest:slow]\n`, tmp);
  const S6 = (await request('POST', '/api/sessions', { workspace: repoSlow })).json;
  const t6 = await start(S6.id, 'やめる');
  await until(() => t6.evs.some((e) => e.type === 'rules.scan.start'));
  const stop = await request('POST', `/api/sessions/${S6.id}/rules/scan-stop`, {});
  await t6.st.done;
  const end6 = t6.evs.find((e) => e.type === 'rules.scan.end');
  check(stop.json.stopped === true && end6 && end6.outcome === 'stopped' && types(t6).includes('turn.start') && t6.evs[t6.evs.length - 1].outcome === 'ok' && seenOf(repoSlow) && seenOf(repoSlow)[1].outcome === 'stopped' && !fileOf(repoSlow), `the stop button: the turn goes on, "stopped" is kept like "later" (${types(t6).join(' ')})`);

  // 7. no backstage model: the chosen one cannot be used → a notice, the AI goes on
  await backstage({ model: 'deepseek/deepseek-chat', jobs: { prohibitions: 'same', bossLine: 'off' } });
  const repoNo = repoDir('nomodel', AGENTS, tmp);
  const S7 = (await request('POST', '/api/sessions', { workspace: repoNo })).json;
  const t7 = await start(S7.id, 'モデルなし');
  await t7.st.done;
  const skip7 = t7.evs.find((e) => e.type === 'rules.scan.skip');
  check(skip7 && skip7.reason === 'noModel' && skip7.why === 'notReady' && !types(t7).includes('rules.scan.start') && t7.evs[t7.evs.length - 1].outcome === 'ok' && !fileOf(repoNo), `no usable backstage model: a notice, no scan, the AI goes on (${JSON.stringify(skip7)})`);
  const nm = (await request('POST', `/api/sessions/${S7.id}/rules/suggest`, {})).json;
  check(nm && nm.outcome === 'noModel', `the page's "確認" says there is no backstage model (${JSON.stringify(nm)})`);

  // back to off for the checks after this one
  await backstage({ model: 'auto', jobs: { prohibitions: 'off', bossLine: 'off' } });
  for (const s of [S1, S2, S3, S4, S5, S6, S7]) await request('DELETE', `/api/sessions/${s.id}`);
}
