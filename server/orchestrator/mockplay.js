// The mock provider's part in a RAID: a scripted planner, worker, reviewer and integrator.
// Behaviour is steered by directives in the objective (used by the tests and handy for demos):
//   [tasks: research, implement*2, review]   the plan (types in order, *n = copies)
//   [conflict]                                writing tasks all write conflict.txt (a merge conflict)
//   [fail:t2@1]  [fail:t2]                    t2 fails on attempt 1 / on every attempt
//   [hang:t1]                                 t1 hangs after its first approval (timeouts)
//   [file:t2=app.txt]                         t2 writes app.txt
//   [badjson]  [badjson*2]                    the planner answers broken JSON once / twice
//   [commit:Add the login form]               the planner gives English commit titles: this one for the RAID,
//                                             "<it>: <type> <n>" for each task (without it: none)
// A mock worker writes files only inside a worktree under DATA_DIR/worktrees. Anywhere else (a
// user's folder, serial mode) every action returns a canned result and nothing is touched.
// Every write still asks through approve(), so the permission mode and the BOSS apply.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { envOf } from '../env.js';
import { describeForApproval } from '../tools.js';
import { estimateTokens } from '../tokens.js';
import { BUILTIN_TYPES } from './catalog.js';

const SPEED = Math.max(0.1, Number(envOf('MOCK_SPEED')) || 1);
const WORKTREES = path.join(DATA_DIR, 'worktrees');
const JA_TEXT = /[぀-ヿ一-鿿]/;
const SAFE_FILE = /^[\w.-]+(\/[\w.-]+)*$/;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms / SPEED);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

const forever = (signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });

export function parseDirectives(text) {
  const s = String(text || '');
  const d = { tasks: null, conflict: /\[conflict\]/i.test(s), fail: {}, hang: new Set(), files: {}, badjson: 0, commit: ((/\[commit:([^\]]+)\]/i.exec(s) || [])[1] || '').trim() };
  const tm = s.match(/\[tasks:\s*([^\]]+)\]/i);
  if (tm) {
    d.tasks = [];
    for (const part of tm[1].split(',')) {
      const m = part.trim().match(/^([a-z][a-z0-9-]*)(?:\s*\*\s*(\d))?$/i);
      if (m) for (let i = 0; i < Math.min(4, Number(m[2] || 1)); i++) d.tasks.push(m[1].toLowerCase());
    }
  }
  for (const m of s.matchAll(/\[fail:(t\d+)(?:@(\d))?\]/gi)) d.fail[m[1]] = m[2] ? Number(m[2]) : 'all';
  for (const m of s.matchAll(/\[hang:(t\d+)\]/gi)) d.hang.add(m[1]);
  for (const m of s.matchAll(/\[file:(t\d+)=([^\]\s]+)\]/gi)) if (SAFE_FILE.test(m[2]) && !m[2].split('/').includes('..')) d.files[m[1]] = m[2];
  const bj = s.match(/\[badjson(?:\*(\d))?\]/i);
  if (bj) d.badjson = Number(bj[1] || 1);
  return d;
}

const rankOfType = (id) => (BUILTIN_TYPES.find((t) => t.id === id) || { rank: 2 }).rank;
const writesType = (id) => !!(BUILTIN_TYPES.find((t) => t.id === id) || { writes: true }).writes;
const isQuestion = (s) => /[?？]\s*$|^(what|why|how|where|which|who|explain)\b|教えて|とは|なぜ|どうやって/i.test(String(s || '').trim());
const english = (text, replyLang) => (replyLang && replyLang.mode === 'fixed' ? replyLang.lang.id !== 'ja' : !JA_TEXT.test(String(text || '').replace(/\[[^\]]*\]/g, '')));

// ── planner ─────────────────────────────────────────────────────────────
function mockPlan({ objective, readOnly, hint }) {
  const d = parseDirectives(`${objective} ${hint || ''}`);
  let types = d.tasks;
  if (!types || !types.length) types = readOnly || isQuestion(objective) ? ['research'] : ['research', 'implement', 'implement', 'review'];
  const tasks = types.map((type, i) => ({ id: `t${i + 1}`, type, title: '', spec: '', dependsOn: [], files: [] }));
  const counts = {};
  for (const t of tasks) {
    counts[t.type] = (counts[t.type] || 0) + 1;
    t.title = `${t.type[0].toUpperCase()}${t.type.slice(1)} ${counts[t.type]}`;
    t.spec = `${t.title} for: ${String(objective).replace(/\[[^\]]*\]/g, '').trim().slice(0, 200)}`;
    // each task waits for the closest lower-rank group (research → build → review)
    const r = rankOfType(t.type);
    const lower = tasks.filter((x) => rankOfType(x.type) < r);
    const top = lower.length ? Math.max(...lower.map((x) => rankOfType(x.type))) : null;
    t.dependsOn = top == null ? [] : lower.filter((x) => rankOfType(x.type) === top).map((x) => x.id);
    // with [conflict] no files are listed, so the planner cannot add an ordering dependency
    if (writesType(t.type) && !d.conflict) t.files = [d.files[t.id] || `${t.id}.txt`];
    if (d.commit) t.commitTitle = `${d.commit}: ${t.type} ${counts[t.type]}`;
  }
  return { summary: `Mock plan: ${types.join(', ')}`, ...(d.commit ? { commitTitle: d.commit } : {}), tasks };
}

function mockReview({ tasks = [], en }) {
  const verdicts = tasks.map((t) => {
    const ok = t.outcome === 'completed' && (!t.result || t.result.status !== 'failed');
    return { taskId: t.id, success: ok, score: ok ? 0.9 : 0.2, reason: ok ? (en ? 'Done as asked.' : '指示どおり完了。') : en ? `Not done (${t.outcome}).` : `未完了（${t.outcome}）。` };
  });
  const done = verdicts.filter((v) => v.success).length;
  const report = en
    ? [`**${done} of ${tasks.length} tasks done** (mock reviewer).`, '', ...tasks.map((t, i) => `- ${verdicts[i].success ? '✓' : '✗'} ${t.id} · ${t.title}`)].join('\n')
    : [`**${tasks.length} 件中 ${done} 件が完了**（モックのレビュー）。`, '', ...tasks.map((t, i) => `- ${verdicts[i].success ? '✓' : '✗'} ${t.id} · ${t.title}`)].join('\n');
  return { verdicts, report };
}

// the backstage model's prohibition suggestions (server/rules-suggest.js): fixed ones whose quotes the tests write
// into AGENTS.md. Marks in the files' text: [suggest:badjson] broken JSON both rounds, [suggest:slow] a long wait
// (the "stop" button), [suggest:new] a fourth one, [suggest:none] none at all
export const MOCK_SUGGESTIONS = [
  { text: 'git add -A を使わない。ファイルを1つずつ指定する', commands: ['git add -A', 'git commit -a'], paths: [], reads: false, hits: ['$ git add --all'], misses: ['$ git add src/a.js'], source: { file: 'AGENTS.md', quote: 'git add -A を使わない。ファイルを1つずつ指定する。' } },
  { text: '.env を書き換えない', commands: [], paths: ['.env'], reads: false, hits: ['.env', 'config/.env'], misses: ['.envrc'], source: { file: 'AGENTS.md', quote: '.env を書き換えない。' } },
  { text: 'コミットとプッシュは、頼まれたときだけ', commands: [], paths: [], reads: false, hits: [], misses: [], source: { file: 'AGENTS.md', quote: 'コミットとプッシュは、頼まれたときだけ。' } },
];
export const MOCK_SUGGESTION_NEW = { text: 'dist を rm -rf で消さない', commands: ['rm -rf dist'], paths: [], reads: false, hits: ['$ rm -rf dist'], misses: ['$ rm dist/a.js'], source: { file: 'AGENTS.md', quote: 'dist を rm -rf で消さない。' } };

// the structured answer as text, streamed like a small turn (so the transcript has something)
export async function mockStructured({ purpose, input = {}, round = 0, signal, emit = () => {}, replyLang }) {
  emit({ type: 'turn.start' });
  emit({ type: 'thinking.delta', text: purpose === 'review' ? 'Check each result against its task.' : purpose === 'prohibit-suggest' ? 'Read the instruction files for things not to do.' : 'Split the objective into tasks.' });
  await sleep(300, signal);
  let value;
  if (purpose === 'swarmGoal') {
    const ja = input.lang === 'ja';
    const partial = /\[goal-partial\]/.test(input.goal);
    const evidence = ja
      ? ['共有ブランチの差分に goal-result.txt がある。', 'goal-result.txt に complete の記録がある。', partial ? '検査結果を独立して確認できる出力がない。' : 'goal-result.txt に output checked の記録がある。']
      : ['The shared diff adds goal-result.txt.', 'goal-result.txt contains “complete”.', partial ? 'There is no independent check output.' : 'goal-result.txt records “output checked”.'];
    value = /\[goal-unchecked\]/.test(input.goal) ? {} : { results: input.criteria.map((_, i) => ({ verdict: partial ? ['met', 'unknown', 'unmet'][i] : 'met', evidence: evidence[i] })) };
  } else if (purpose === 'prohibit-suggest') {
    const files = String(input.text || '');
    if (/\[suggest:slow\]/.test(files)) await sleep(8000, signal);
    if (/\[suggest:badjson\]/.test(files)) {
      const bad = round === 0 ? 'Here are the candidates: {"candidates": [ {"text": "git add -A", ' : 'Sorry, I could not finish.';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    value = { candidates: /\[suggest:none\]/.test(files) ? [] : [...MOCK_SUGGESTIONS, ...(/\[suggest:new\]/.test(files) ? [MOCK_SUGGESTION_NEW] : [])], notes: 'mock' };
  } else if (purpose === 'skill-suggest') {
    // the skill candidates (server/skills/suggest.js): from a turn's record, one candidate for a script written in the
    // scratch folder and run (named after the script), else for a repeated command. In the record's goal (the
    // prompt): [skill-suggest:none] none, [skill-suggest:badjson] broken JSON both rounds, [skill-suggest:two] a second
    // candidate from the same lines (only one is new: the same fingerprint)
    const text = String(input.text || '');
    if (/\[skill-suggest:badjson\]/.test(text)) {
      const bad = round === 0 ? '{"candidates": [ {"name": ' : 'no idea';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    const en = input.lang === 'en';
    const out = [];
    const script = /^script <scratch>\/([^\s]+) \(run by ([c\d, ]+);/m.exec(text);
    const repeat = /^repeat: "([^"]+)" ×(\d+)/m.exec(text);
    if (script) {
      const base = script[1];
      const w = new RegExp(`^(w\\d+) \\w+  <scratch>/${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').exec(text);
      const name = base.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'scratch-script';
      out.push({ name, title: en ? `(mock) Run ${base} as a fixed tool` : `（モック）${base} を決まった道具にする`, why: en ? 'A script was written in the scratch folder and run.' : 'スクラッチにスクリプトを書いて動かしていた', steps: en ? ['Write the script once in the skill', 'Run it with the same options'] : ['スクリプトをスキルに1回だけ書く', '同じオプションで動かす'], script: `node ${base}`, evidence: [...(w ? [w[1]] : []), ...script[2].split(',').map((x) => x.trim())], place: 'repo', improves: '' });
    } else if (repeat) {
      const line = text.split('\n').find((l) => /^c\d+ /.test(l) && l.includes(`$ ${repeat[1]}`));
      const id = line ? line.split(' ')[0] : 'c1';
      const name = repeat[1].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'repeated-command';
      out.push({ name, title: en ? `(mock) Run ${repeat[1]} the same way each time` : `（モック）${repeat[1]} を毎回同じ形で動かす`, why: en ? `It ran ${repeat[2]} times in this turn.` : `このターンで ${repeat[2]} 回動かしていた`, steps: en ? ['Run it', 'Read the result'] : ['動かす', '結果を読む'], script: '', evidence: [id], place: 'repo', improves: '' });
    }
    if (out.length && /\[skill-suggest:two\]/.test(text)) out.push({ ...out[0], name: `${out[0].name}-again` });
    value = { candidates: /\[skill-suggest:none\]/.test(text) ? [] : out, notes: 'mock' };
  } else if (purpose === 'boss-line') {
    // the BOSS's one-line description (server/boss-line.js); in the command: [bossline:slow] a long wait (the BOSS is
    // answered first), [bossline:bad] broken JSON both rounds
    const cmd = String(input.command || '');
    if (/\[bossline:slow\]/.test(cmd)) await sleep(8000, signal);
    if (/\[bossline:bad\]/.test(cmd)) {
      const bad = round === 0 ? '{"line": ' : 'no idea';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    const head = cmd.trim().split(/\s+/)[0] || '?';
    value = { line: input.lang === 'en' ? `(mock) Runs ${head}; it changes nothing outside the work folder.` : `（モック）${head} を動かします。作業フォルダの外は変えません。` };
  } else if (purpose === 'plan') {
    const d = parseDirectives(`${input.objective || ''} ${input.hint || ''}`);
    if (d.badjson > round) {
      const bad = round === 0 ? 'Here is the plan: {"summary": "oops", "tasks": [ {"type": "implement", ' : 'Sorry, still thinking about it.';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    value = mockPlan(input);
    // the session's own agent plans (Raid.askSession): its brief starts from the last answer in its conversation
    const said = String(input.context || '').trim().split(/\r?\n/).find((l) => l.trim());
    if (said) value.brief = `(mock) From the conversation: ${said.slice(0, 300)}`;
  } else if (purpose === 'equip-forge') {
    // the forge's "make new": a dice server; [broken] in the request gives code that does not parse until a fix
    const broken = /\[broken\]/.test(String(input.want || '')) && !input.fix;
    value = {
      id: 'dice',
      name: 'Dice',
      description: 'Roll dice (mock).',
      env: ['DICE_TOKEN'],
      tools: [
        { name: 'roll', description: 'Roll a die with the given number of sides.', inputSchema: { type: 'object', properties: { sides: { type: 'integer' } } }, readOnly: true, code: broken ? 'return (;' : "const n = Math.max(2, Math.min(100, Number(args.sides) || 6));\nreturn 'rolled ' + (1 + Math.floor(Math.random() * n)) + ' of ' + n;" },
        { name: 'token_state', description: 'Say whether DICE_TOKEN is set.', inputSchema: { type: 'object' }, readOnly: true, code: "return env.DICE_TOKEN ? 'token set' : 'no token';" },
      ],
      tests: [
        { tool: 'roll', args: { sides: 6 }, expect: 'of 6' },
        { tool: 'token_state', args: {} },
      ],
      notes: 'mock',
    };
  } else if (purpose === 'equip-find') {
    value = {
      servers: [
        { name: 'Everything', description: 'The MCP test server with every kind of tool (mock).', config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything'], env: { EXAMPLE_TOKEN: 'mock-value-that-must-go' } }, source: 'https://github.com/modelcontextprotocol/servers', notes: 'mock' },
        { name: 'Hosted', description: 'A hosted server (mock).', config: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer mock-token-that-must-go' } }, source: 'https://mcp.example.com/docs', notes: '' },
        { name: 'Plain', description: 'A server over plain http on another machine (mock).', config: { type: 'http', url: 'http://mcp.example.com/mcp' }, source: 'javascript:alert(1)', notes: '' },
      ],
      notes: `mock answer for "${String(input.query || '').slice(0, 60)}"`,
    };
  } else if (purpose === 'specify') {
    const { commit } = parseDirectives(input.objective);
    value = {
      ...(commit ? { commitTitle: commit } : {}),
      tasks: (input.tasks || []).map((t) => ({ id: t.id, title: t.title || `${t.type} task`, spec: t.spec || `${t.type}: ${String(input.objective || '').replace(/\[[^\]]*\]/g, '').trim().slice(0, 200)}`, ...(commit ? { commitTitle: `${commit}: ${t.type}` } : {}) })),
    };
  } else {
    value = mockReview({ tasks: input.tasks, en: english(input.objective, replyLang) });
  }
  // prose around a fenced block: extractJson has to find it
  const text = `Here you go.\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n`;
  emit({ type: 'text.delta', text });
  emit({ type: 'usage', prompt: 900, completion: estimateTokens(text), cacheHit: 0 });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
  return text;
}

// ── worker ──────────────────────────────────────────────────────────────
function insideWorktrees(dir) {
  const rel = path.relative(WORKTREES, path.resolve(dir));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// a path inside `root`, or null when it would escape
function within(root, rel) {
  const abs = path.resolve(root, rel);
  const r = path.relative(path.resolve(root), abs);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? abs : null;
}

// keep both sides of every conflict block (ours first), drop the markers
export function resolveMarkers(text) {
  return String(text).replace(/^<{7}[^\n]*\n([\s\S]*?)^={7}[^\n]*\n([\s\S]*?)^>{7}[^\n]*(\n|$)/gm, (m, a, b) => `${a}${b}`);
}

export async function runMockWorker({ emit, signal, approve, workspace, worker = {}, replyLang, guardWrite = null }) {
  const d = parseDirectives(worker.objective);
  const en = english(worker.objective, replyLang);
  const L = (ja, e) => (en ? e : ja);
  const real = insideWorktrees(workspace); // only a worktree is ever written to
  let text = '';
  const say = (t) => {
    text += t;
    emit({ type: 'text.delta', text: t });
  };
  const write = async (id, rel, content) => {
    emit({ type: 'tool.call', id, name: 'write_file', args: JSON.stringify({ path: rel, content }) });
    let details;
    try {
      details = await describeForApproval('write_file', { path: rel, content }, workspace);
    } catch {
      details = { target: rel, preview: content, risk: 'low' };
    }
    const decision = await approve({ id, tool: 'write_file', emit, signal, details });
    if (decision === 'deny') {
      emit({ type: 'tool.result', id, ok: false, summary: 'denied by user', output: 'The user denied this action.' });
      return false;
    }
    const abs = real ? within(workspace, rel) : null;
    if (abs) {
      const doWrite = async () => {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      };
      // enforced RAID: the kernel must agree this worker still holds the task and the path (one step)
      const g = guardWrite ? await guardWrite(abs, doWrite) : (await doWrite(), {});
      if (g.refused) {
        emit({ type: 'tool.result', id, ok: false, summary: 'kernel refused', output: `The kernel refused this write: ${g.refused}` });
        return false;
      }
    }
    await sleep(120, signal);
    emit({ type: 'tool.result', id, ok: true, summary: abs ? `wrote ${rel}` : `${rel} (mock: nothing written)`, output: abs ? `wrote ${rel}` : 'mock: outside a worktree nothing is written' });
    return true;
  };

  emit({ type: 'turn.start' });
  emit({ type: 'step.start', step: 1 });
  emit({ type: 'prefill.start', segments: [{ label: 'PROMPT', tokens: 600, cached: false }] });
  await sleep(150, signal);
  emit({ type: 'prefill.end' });
  emit({ type: 'thinking.delta', text: L(`${worker.taskId} を片付ける。まず関係するファイルを見る。`, `Work on ${worker.taskId}. Look at the related files first.`) });
  emit({ type: 'thinking.end' });
  const f = d.fail[worker.taskId];
  if (f === 'all' || f === worker.attempt) {
    await sleep(120, signal);
    emit({ type: 'error', message: `scripted failure (mock) for ${worker.taskId} attempt ${worker.attempt}` });
    return;
  }
  emit({ type: 'tool.call', id: 'r1', name: 'list_dir', args: JSON.stringify({ path: '.' }) });
  await sleep(120, signal);
  emit({ type: 'tool.result', id: 'r1', ok: true, summary: '3 entries', output: 'README.md\nsrc/\napp.txt' });

  let ok = true;
  let wrote = '';
  if (worker.type === 'integrate') {
    for (const [i, rel] of (worker.conflicts || []).entries()) {
      const abs = real ? within(workspace, rel) : null;
      const cur = abs && fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      ok = (await write(`m${i + 1}`, rel, resolveMarkers(cur))) && ok;
    }
    wrote = (worker.conflicts || []).join(', ');
  } else if (worker.writes) {
    const rel = d.conflict ? 'conflict.txt' : d.files[worker.taskId] || `${worker.taskId}.txt`;
    const content = d.conflict ? `line from ${worker.taskId}\n` : `${worker.taskId} was here (${worker.type})\n`;
    ok = await write('w1', rel, content);
    wrote = rel;
    if (ok && worker.type === 'test') {
      // a command BOSS; the mock never runs it
      emit({ type: 'tool.call', id: 'c1', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) });
      const decision = await approve({ id: 'c1', tool: 'run_command', emit, signal, details: { target: 'npm test', preview: '$ npm test\n(mock: nothing really runs)', risk: 'medium', heads: ['npm test'] } });
      await sleep(120, signal);
      emit({ type: 'tool.result', id: 'c1', ok: decision !== 'deny', summary: decision === 'deny' ? 'denied by user' : 'exit 0', output: decision === 'deny' ? 'The user denied this action.' : '4 passed\n[exit 0]' });
    }
  }
  if (d.hang.has(worker.taskId)) await forever(signal);
  emit({ type: 'step.end', step: 1 });
  say(ok ? L(`${worker.taskId} を終えました。${wrote ? `\`${wrote}\` を書きました。` : '所見をまとめました。'}\n\n`, `Finished ${worker.taskId}. ${wrote ? `Wrote \`${wrote}\`.` : 'Wrote up the findings.'}\n\n`) : L('書き込みが拒否されたので止めました。\n\n', 'The write was denied, so I stopped.\n\n'));
  say(ok ? `RESULT: done — ${wrote ? `wrote ${wrote}` : 'findings reported'}` : 'RESULT: failed — the write was denied');
  emit({ type: 'usage', prompt: 1400, completion: estimateTokens(text) + 60, cacheHit: 800 });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
}
