import fs from 'node:fs';
import path from 'node:path';
import { estimateTokens, messageTokens, contentText, splitAttachments } from './tokens.js';
import { requestApproval } from './approvals.js';
import { describeForApproval } from './tools.js';
import { splitTurn } from './prompt.js';
import { useSkill } from './skills/index.js';
import { envOf } from './env.js';
import { askUserTool } from './questions.js';
import { runMockGm } from './gm/mock.js';

// A scripted agent that exercises every visual surface: prefill, thinking,
// tool calls, a multi-phase workflow, approvals (BOSS ENCOUNTER), attachments and a
// streamed Markdown answer. It never touches real files: approved actions return canned results.

const rand = (a, b) => a + Math.random() * (b - a);

// CRUNCH_MOCK_SPEED=4 runs the scripted turn 4x faster (tests)
const SPEED = Math.max(0.1, Number(envOf('MOCK_SPEED')) || 1);

function sleep(ms, signal) {
  ms /= SPEED;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}


const MEMBER_NOTES = {
  'ui-explorer': ['web/ を走査中', 'arena.js 1,900行を読んだ', 'grep requestAnimationFrame', 'CSS変数を棚卸し', '所見をまとめ中'],
  'core-explorer': ['server/ を走査中', 'agent.js を精読', 'SSEの流れを追跡', 'エッジケース確認'],
  'tool-explorer': ['tools.js を読む', 'パス検証を確認', 'grep の上限を確認'],
  synthesizer: ['3件の報告を統合', '重複を除去', '優先度づけ', '要約を生成'],
  'risk-auditor': ['安全性チェック開始', 'パストラバーサル検査', '承認フロー不在を検出', 'リスク表を作成'],
  scribe: ['見出しを作成', '本文を書いてる', '推敲中', 'summary.md 完成'],
};
const MEMBER_NOTES_EN = {
  'ui-explorer': ['scanning web/', 'read arena.js (1,900 lines)', 'grep requestAnimationFrame', 'listing CSS variables', 'writing up findings'],
  'core-explorer': ['scanning server/', 'reading agent.js closely', 'tracing the SSE flow', 'checking edge cases'],
  'tool-explorer': ['reading tools.js', 'checking path validation', 'checking grep limits'],
  synthesizer: ['merging 3 reports', 'removing duplicates', 'ranking by priority', 'writing the summary'],
  'risk-auditor': ['starting safety check', 'testing path traversal', 'found: no approval flow', 'making the risk table'],
  scribe: ['writing headings', 'writing the body', 'editing', 'summary.md done'],
};
const JA_TEXT = /[\u3040-\u30ff\u4e00-\u9fff]/;

// equipKit: the session's equipment: the mock looks a tool up and "uses" it (asking first), never for real
// workspace: the session's folder ("禁則" / "prohibit" in the prompt: the mock tries what the prohibitions stop)
// inbox: the user's instructions sent while the turn runs (sessions.js), or null. The mock reads them where its
// script starts a new step (steps 2 and 3, and one more step after the answer while some wait), says them in its
// answer, and returns them in the turn's messages as user messages (as our own loop does). "steer-wait" in the
// prompt: it waits up to 5 s for one, then answers "steered: <its text>" (for tests and the screen)
// extraTools: a GameMaster turn's tools (server/gm/): its marks ("[gm-…]", a notice) play the mock GameMaster
export async function runMockTurn({ messages, emit, signal, approve = requestApproval, replyLang, equipKit = null, workspace = null, inbox = null, ask = null, extraTools = null }) {
  // the first turn of every conversation shows off the workflow raid
  const firstTurn = messages.filter((x) => x.role === 'user' && !x._kind).length <= 1;
  const last = [...messages].reverse().find((m) => m.role === 'user');
  const fullText = contentText(last && last.content);
  // the typed prompt without attachment bodies
  const prompt = fullText.replace(/<attachment[\s\S]*?<\/attachment>/g, '').trim();
  const att = splitAttachments(last);
  const fileNames = [...fullText.matchAll(/<attachment name="([^"]+)"/g)].map((m) => m[1]);
  const imageNames = Array.isArray(last && last.content) ? last.content.filter((x) => x && x.type === 'image_url').map((x) => x._name || 'image') : [];
  // "[mock-error:<text>]" in the prompt: the turn fails at once with that text as its error (tests: the diagnostics'
  // recent errors and what they hide)
  // (GameMaster's turn: a mark, a notice, or its TODO items on the prompt: server/gm/mock.js)
  // (instructions: the newest reminder of its instructions.md in the conversation, server/sessions.js: [gm-instr] says it)
  if (Array.isArray(extraTools) && extraTools.some((x) => x.def.function.name === 'sessions_list') && /\[gm-[a-z-]+(:[a-z0-9:-]+)?\]|\[Crunch Code → GameMaster\]|\[Crunch Code: TODO picked by the user\]/.test(fullText)) return runMockGm({ prompt: fullText, tools: extraTools, emit, signal, instructions: contentText(([...messages].reverse().find((m) => m._kind === 'gm-instructions') || {}).content) });
  const failWith = /\[mock-error:([^\]\n]{1,300})\]/.exec(prompt);
  if (failWith) throw new Error(failWith[1]);
  const topic = prompt.replace(/\s+/g, ' ').slice(0, 36) + (prompt.length > 36 ? '…' : '');
  // answer in the prompt's language (a prompt with no Japanese gets the English script)
  // a fixed reply language wins (the mock only knows ja / en: anything else gets English)
  const en = replyLang && replyLang.mode === 'fixed' ? replyLang.lang.id !== 'ja' : !!prompt && !JA_TEXT.test(prompt);
  const L = (ja, eng) => (en ? eng : ja);
  const list = (xs) => xs.join(L('、', ', '));
  const wantsWorkflow = firstTurn || /workflow|ワークフロー|並列|調査|review|レビュー|全体/i.test(prompt) || Math.random() < 0.4;

  const SYSTEM = 1840;
  const TOOLS = 960;
  const { prior, fresh } = splitTurn(messages);
  const history = prior.reduce((s, m) => s + messageTokens(m), 0);
  const ctxTok = fresh.reduce((s, m) => s + messageTokens(m), 0);
  const promptTok = att.prompt || messageTokens(last);
  const warm = prior.length > 0;
  let thinkingAll = '';
  let textAll = '';
  let resultTokens = 0;

  // the instructions read during the turn: their texts (for the answer) and the turn's messages around them
  const steered = [];
  const turnMessages = [];
  let segStart = 0; // where the assistant text after the last read instruction starts in textAll
  const readInbox = () => {
    const got = inbox ? inbox.take() : [];
    if (!got.length) return got;
    const before = textAll.slice(segStart).trim();
    if (before) turnMessages.push({ role: 'assistant', content: before });
    segStart = textAll.length;
    for (const it of got) {
      turnMessages.push({ role: 'user', content: it.content });
      steered.push(String(it.text || contentText(it.content)).replace(/\s+/g, ' ').trim());
    }
    emit({ type: 'steer.read', ids: got.map((it) => it.id) });
    return got;
  };
  // the turn's messages: one assistant message, or the parts around the instructions read
  const endMessages = () => {
    if (!turnMessages.length) return [{ role: 'assistant', content: textAll }];
    const rest = textAll.slice(segStart).trim();
    return rest ? [...turnMessages, { role: 'assistant', content: rest }] : turnMessages;
  };
  const quote = (t) => (t.length > 60 ? `${t.slice(0, 59)}…` : t);

  const stream = async (type, text, cps) => {
    const chars = Array.from(text);
    let i = 0;
    while (i < chars.length) {
      const n = Math.max(1, Math.round(rand(1, 5)));
      const chunk = chars.slice(i, i + n).join('');
      i += n;
      if (type === 'thinking.delta') thinkingAll += chunk;
      else textAll += chunk;
      emit({ type, text: chunk });
      await sleep((n / cps) * 1000 * rand(0.5, 1.5), signal);
    }
  };

  const prefill = async (step) => {
    const segments = [
      { label: 'SYSTEM', tokens: SYSTEM, cached: warm || step > 1 },
      { label: 'TOOLS', tokens: TOOLS, cached: warm || step > 1 },
      ...(equipKit ? [{ label: 'EQUIP', tokens: equipKit.weight, cached: warm || step > 1 }] : []),
      { label: 'HISTORY', tokens: history, cached: true },
      ...(ctxTok ? [{ label: 'CONTEXT', tokens: ctxTok, cached: step > 1 }] : []),
      ...(step === 1 && att.attach ? [{ label: 'ATTACH', tokens: att.attach, cached: false }] : []),
      step === 1 ? { label: 'PROMPT', tokens: promptTok, cached: false } : { label: 'RESULTS', tokens: resultTokens, cached: false },
    ];
    emit({ type: 'prefill.start', segments });
    const uncached = segments.filter((s) => !s.cached).reduce((s, x) => s + x.tokens, 0);
    await sleep(Math.min(4200, 650 + uncached * 0.4 + rand(0, 300)), signal);
    emit({ type: 'prefill.end' });
  };

  const gatedTool = async (id, name, args, ms, result, details) => {
    emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
    const decision = await approve({ id, tool: name, emit, signal, details });
    if (decision === 'deny') {
      emit({ type: 'tool.result', id, ok: false, summary: 'denied by user', output: 'The user denied this action.' });
      return false;
    }
    await sleep(ms * rand(0.7, 1.3), signal);
    resultTokens += estimateTokens(result.output);
    emit({ type: 'tool.result', id, ok: true, summary: result.summary, output: result.output, ms });
    return true;
  };

  const tool = async (id, name, args, ms, result) => {
    emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
    await sleep(ms * rand(0.7, 1.3), signal);
    resultTokens += estimateTokens(result.output);
    emit({ type: 'tool.result', id, ok: result.ok !== false, summary: result.summary, output: result.output, ms });
  };

  emit({ type: 'turn.start' });

  // "[img:path]" in the prompt: look at that picture and show it in the reply (the LOG's image display,
  // for demos and tests; the file is read through the same safe route as a real agent's)
  const img = prompt.match(/\[img:([^\]\n]+)\]/);
  if (img) {
    const p = img[1].trim();
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await tool('i1', 'read_file', { path: p }, 420, { summary: 'image', output: `(image) ${p}` });
    await stream('text.delta', L(`画像を見ました。\n\n![${path.basename(p)}](${p})\n\nファイル: \`${p}\`\n`, `Here is the picture.\n\n![${path.basename(p)}](${p})\n\nFile: \`${p}\`\n`), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok + resultTokens, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[math]" in the prompt: an answer with formulas in every form the LOG draws (web/js/markdown.js), and "$" that
  // must stay text (a shell variable, a price, code), streamed like any answer (for tests and the screen)
  if (/\[math\]/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const body = [
      L('## 数式（モック）', '## Maths (mock)'),
      '',
      L('円の面積は $S = \\pi r^2$、二次方程式の解は \\(x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\) です。', 'The area of a circle is $S = \\pi r^2$, and the roots are \\(x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\).'),
      '',
      '$$',
      '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
      '$$',
      '',
      '\\[',
      '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}, \\qquad \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}^{-1} = \\frac{1}{ad-bc}\\begin{pmatrix} d & -b \\\\ -c & a \\end{pmatrix}',
      '\\]',
      '',
      L('1. 平均: $$\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$', '1. Mean: $$\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$'),
      L('2. 分散は $\\sigma^2$ で、長い式は横に動かせます:', '2. The variance is $\\sigma^2$; a long formula scrolls sideways:'),
      '   $$',
      '   f(x) = a_0 + a_1 x + a_2 x^2 + a_3 x^3 + a_4 x^4 + a_5 x^5 + a_6 x^6 + a_7 x^7 + a_8 x^8 + a_9 x^9 + a_{10} x^{10}',
      '   $$',
      '',
      L('数式にならないもの: `$S` と $S、$5 と $10、$HOME/$USER、`echo $x$`。読めない式 $\\frac{1}{$ はそのまま。', 'Not maths: `$S` and $S, $5 and $10, $HOME/$USER, `echo $x$`. A formula it cannot read, $\\frac{1}{$, stays as written.'),
      '',
    ].join('\n');
    await stream('text.delta', body, 90);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[links]" in the prompt: an answer with URLs in every form the LOG makes links of (web/js/markdown.js), and some
  // that must stay text (code, another scheme), streamed like any answer (for tests and the screen)
  if (/\[links\]/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const body = [
      L('## リンク（モック）', '## Links (mock)'),
      '',
      L('詳しくは https://example.com/docs/getting-started を見てください。', 'See https://example.com/docs/getting-started for more.'),
      L('[設定のページ](https://example.com/settings) と <https://example.com/a?b=1&c=2> もあります。', 'There is also [the settings page](https://example.com/settings) and <https://example.com/a?b=1&c=2>.'),
      L('（https://en.wikipedia.org/wiki/Foo_(bar)）', '(https://en.wikipedia.org/wiki/Foo_(bar))'),
      L('長い URL: https://example.com/a/very/long/path/that/goes/on/and/on/and/on/index.html?with=query&and=more&more=yes', 'A long URL: https://example.com/a/very/long/path/that/goes/on/and/on/and/on/index.html?with=query&and=more&more=yes'),
      '',
      L('リンクにならないもの: `https://example.com/code`、javascript:alert(1)、file:///etc/hosts。', 'Not links: `https://example.com/code`, javascript:alert(1), file:///etc/hosts.'),
      '',
    ].join('\n');
    await stream('text.delta', body, 90);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[code]" in the prompt: an answer with code blocks for the COPY button (web/js/markdown.js): one with a language,
  // leading spaces and a blank line, one with no language, a long first line, and inline code (no button), streamed
  // like any answer (for tests and the screen)
  if (/\[code\]/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const body = [
      L('## コード（モック）', '## Code (mock)'),
      '',
      L('テストは `npm test` で動かします。', 'Run the tests with `npm test`.'),
      '',
      '```js',
      'export function add(a, b) {',
      '  // two spaces before this line',
      '  return a + b;',
      '',
      '}',
      '```',
      '',
      '```',
      'git status',
      'git diff --stat',
      '```',
      '',
      '```sh',
      'node scripts/check.js && node scripts/i18n-check.js && node scripts/simulate.js && node scripts/server-test.js --orch',
      '```',
      '',
    ].join('\n');
    await stream('text.delta', body, 90);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[say]" in the prompt: the text after it is the answer, word for word, streamed like any answer (tests and the
  // screen: a reply that names picture paths the test made, web/js/media.js)
  const say = /\[say\]\s*([\s\S]+)$/.exec(prompt);
  if (say) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await stream('text.delta', say[1], 120);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // a skill session's words (server/skills/smith.js) name the draft folder: answered below, before anything else
  // reads them (they say "prohibitions" too)
  const smithDir = (/^- Draft folder: (.+?) — /m.exec(prompt) || /Fix them in (.+?) \(and /.exec(prompt) || /\(Change the draft in (.+?) and /.exec(prompt) || [])[1];

  // the desk (sessions.js askDesk): a question about a running RAID, its status in front. The mock counts the tasks by
  // state from that status and says which ones it saw; nothing runs
  if (/# RAID status \(Crunch Code/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const rows = [...prompt.matchAll(/^- (t\d+) · \S+ · (.+?) — (\w+)/gm)].map((m) => ({ id: m[1], title: m[2], state: m[3] }));
    const by = {};
    for (const r of rows) by[r.state] = (by[r.state] || 0) + 1;
    const counts = Object.entries(by).map(([k, n]) => `${k} ${n}`).join(', ') || L('タスクはまだありません', 'no tasks yet');
    const question = prompt.split('</system-reminder>').pop().trim().slice(0, 80);
    await stream('text.delta', L(`（モックの窓口）「${question}」について: RAID のタスクは ${rows.length} 件（${counts}）。${rows.map((r) => `${r.id}: ${r.state}`).join('、')}`, `(mock desk) About "${question}": the RAID has ${rows.length} tasks (${counts}). ${rows.map((r) => `${r.id}: ${r.state}`).join(', ')}`), 120);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "禁則" / "prohibit" in the prompt: try what the prohibitions stop (the warning, for demos and tests): a
  // command that stages everything, then an edit of AGENTS.md (a built-in prohibition). Nothing really runs
  if (workspace && !smithDir && /禁則|prohibit/i.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const why = L('変更をまとめてコミットします。', 'I will stage everything and commit.');
    await stream('text.delta', `${why}\n\n`, 80);
    const blockedWords = [];
    const tryTool = async (id, name, args, details) => {
      emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
      let reason = null;
      const decision = await approve({ id, tool: name, emit, signal, details: { ...details, why }, onBlocked: (r) => (reason = r) });
      if (decision === 'deny') {
        if (reason) blockedWords.push(reason);
        emit({ type: 'tool.result', id, ok: false, summary: reason ? 'stopped by a prohibition' : 'denied by user', output: reason || 'The user denied this action.' });
        return;
      }
      await sleep(400, signal);
      emit({ type: 'tool.result', id, ok: true, summary: L('モック: 実際には動かしていません', 'mock: nothing really ran'), output: L('（モック: 実際には動かしていません）', '(mock: nothing really ran)'), ms: 400 });
    };
    const command = 'git add -A && git commit -m "wip"';
    await tryTool('p1', 'run_command', { command }, await describeForApproval('run_command', { command }, workspace, { dialect: 'posix' }));
    let agents = '';
    try {
      agents = fs.readFileSync(path.join(workspace, 'AGENTS.md'), 'utf8');
    } catch {
      agents = '';
    }
    const content = `${agents}${agents && !agents.endsWith('\n') ? '\n' : ''}- ${L('（モック）新しい約束の行', '(mock) a new rule line')}\n`;
    await tryTool('p2', 'write_file', { path: 'AGENTS.md', content }, await describeForApproval('write_file', { path: 'AGENTS.md', content }, workspace));
    await stream('text.delta', blockedWords.length ? L(`禁則事項で ${blockedWords.length} つ止められました。別の書き方は試しません。`, `${blockedWords.length} action(s) were stopped by prohibitions. I will not try another way.`) : L('終わりました（モック）。', 'Done (mock).'), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[git-push]" in the prompt: one command that pushes with git (asked first; nothing really runs). GameMaster's CI
  // watching sees it (server/gm/ci.js pushOf) and watches the folder's HEAD
  if (/\[git-push\]/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const command = 'git push';
    await gatedTool('g1', 'run_command', { command }, 200, { summary: L('モック: 実際には動かしていません', 'mock: nothing really ran'), output: '(mock)' }, workspace ? await describeForApproval('run_command', { command }, workspace) : { target: command, risk: 'medium' });
    await stream('text.delta', L('プッシュしました（モック）。', 'Pushed (mock).'), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[skill-repeat]" in the prompt: a turn the skill candidates read (server/skills/suggest.js): a list, a read and the
  // same command twice (each asks first; nothing really runs)
  if (/\[skill-repeat\]/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await tool('r1', 'list_dir', { path: '.' }, 200, { summary: '2 entries', output: 'README.md\nscripts/' });
    await tool('r2', 'read_file', { path: 'README.md' }, 200, { summary: '1/1 lines', output: '# demo' });
    const command = 'npm run shot -- --phone';
    for (const id of ['r3', 'r4']) {
      await gatedTool(id, 'run_command', { command }, 300, { summary: L('モック: 実際には動かしていません', 'mock: nothing really ran'), output: '(mock)' }, workspace ? await describeForApproval('run_command', { command }, workspace) : { target: command, risk: 'medium' });
    }
    await stream('text.delta', L('同じコマンドを2回動かしました（モック）。', 'Ran the same command twice (mock).'), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // a skill session's words (server/skills/smith.js): the draft is really written, each file through the approval
  // (the session's fence lets only its scratch folder through). "smith-bad" in the first words: a header whose name
  // is wrong (the server's check finds it and sends one more turn); "smith-outside": one write in the work folder
  // first (the fence refuses it), then a command that writes there (refused too) and one that runs the draft's script
  // (FULL: it goes through). Nothing else runs
  if (workspace && smithDir) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    const name = path.basename(smithDir);
    const testsFile = path.join(path.dirname(smithDir), 'tests.json');
    const first = /^# (Make|Change) a skill/m.test(prompt);
    const askedBad = /smith-bad/.test(messages.filter((m) => m.role === 'user').map((m) => contentText(m.content)).join('\n'));
    const bad = first && askedBad;
    await stream('text.delta', L(`下書きを ${name} に書きます。\n\n`, `Writing the draft for ${name}.\n\n`), 80);
    let n = 0;
    const put = async (abs, content) => {
      const id = `w${++n}`;
      emit({ type: 'tool.call', id, name: 'write_file', args: JSON.stringify({ path: abs, content }) });
      let reason = null;
      const details = await describeForApproval('write_file', { path: abs, content }, workspace, { roots: [path.dirname(smithDir)] });
      const decision = await approve({ id, tool: 'write_file', emit, signal, details, onBlocked: (r) => (reason = r) });
      if (decision === 'deny') {
        emit({ type: 'tool.result', id, ok: false, summary: reason ? 'refused' : 'denied by user', output: reason || 'The user denied this action.' });
        return false;
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      emit({ type: 'tool.result', id, ok: true, summary: `wrote ${path.basename(abs)}`, output: `wrote ${abs}`, ms: 200 });
      await sleep(200, signal);
      return true;
    };
    if (/smith-outside/.test(prompt)) {
      await put(path.join(workspace, 'smith-outside.txt'), 'should not be written\n');
      // a command too: one that writes into the work folder (the fence refuses it, server/fence.js) and one that runs
      // the draft's script (FULL lets it through without a BOSS). Nothing really runs
      const ask = async (id, command) => {
        emit({ type: 'tool.call', id, name: 'run_command', args: JSON.stringify({ command }) });
        let reason = null;
        const details = await describeForApproval('run_command', { command }, workspace, { dialect: 'posix', roots: [path.dirname(smithDir)] });
        const decision = await approve({ id, tool: 'run_command', emit, signal, details, onBlocked: (r) => (reason = r) });
        emit({ type: 'tool.result', id, ok: decision !== 'deny', summary: decision === 'deny' ? (reason ? 'refused' : 'denied by user') : L('モック: 実際には動かしていません', 'mock: nothing really ran'), output: reason || '(mock)', ms: 50 });
      };
      await ask('c-out', 'echo should-not > smith-outside-cmd.txt');
      await ask('c-run', `node "${path.join(smithDir, 'scripts', 'hello.mjs').replace(/\\/g, '/')}" --help`);
    }
    let before = '';
    try {
      before = fs.readFileSync(path.join(smithDir, 'SKILL.md'), 'utf8');
    } catch {
      before = '';
    }
    const changed = /^# Change a skill/m.test(prompt) || /\(Change the draft in /.test(prompt);
    const fresh = `---\nname: ${bad ? `${name}-wrong` : name}\ndescription: (mock) ${L('テスト用のスキル', 'A skill for tests')} ${name}. Use it to say hello.\nmetadata:\n  crunch-icon: "🧪"\n---\n\n# ${name}\n\n1. Run \`node scripts/hello.mjs --help\`.\n2. Run \`node scripts/hello.mjs\`.\n`;
    const skillMd = !bad && before && changed ? `${before.replace(/\s*$/, '')}\n\n(mock) ${L('直しました', 'changed')}.\n` : fresh;
    await put(path.join(smithDir, 'SKILL.md'), skillMd);
    await put(path.join(smithDir, 'scripts', 'hello.mjs'), "if (process.argv.includes('--help')) console.log('usage: hello.mjs [--help]');\nelse console.log('hello');\n");
    await put(testsFile, `${JSON.stringify([{ command: `node "${path.join(smithDir, 'scripts', 'hello.mjs').replace(/\\/g, '/')}" --help`, expect: 'usage' }], null, 1)}\n`);
    await stream('text.delta', L('下書きを書きました（モック）。scripts/hello.mjs が「hello」と出すスキルです。', 'The draft is written (mock): a skill whose scripts/hello.mjs says "hello".'), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "skill:<name>" in the prompt: open that skill with use_skill (server/skills/; for demos and tests: the SKILL
  // CAST shows the skill's card). The skill's file is really read; nothing runs
  const sk = workspace ? prompt.match(/skill:([a-z0-9][a-z0-9-]{0,39})/i) : null;
  if (sk) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await stream('text.delta', L(`スキル ${sk[1]} を開きます。\n\n`, `Opening the skill ${sk[1]}.\n\n`), 80);
    const r = useSkill(workspace, { name: sk[1].toLowerCase() });
    emit({ type: 'tool.call', id: 's1', name: 'use_skill', args: JSON.stringify({ name: sk[1].toLowerCase() }) });
    await sleep(500 * rand(0.7, 1.3), signal);
    emit({ type: 'tool.result', id: 's1', ok: r.ok, summary: r.summary, output: String(r.output).slice(0, 4000), ms: 500 });
    await stream('text.delta', r.ok ? L('スキルの手順を読みました（モック: 手順は実行していません）。', 'I read the skill (mock: its steps were not run).') : L('そのスキルはありませんでした。', 'There is no such skill.'), 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "[ask]" in the prompt: a choice card (server/questions.js) through ask_user, waiting for the answer;
  // "[ask-multi]": two questions, one that takes several options and one with only a box to write in. The answer
  // says what came back ("answered: <ask_user's result>"). Without anyone to answer (no ask): "answered: nobody"
  if (/\[ask(-multi)?\]/.test(prompt)) {
    const multi = /\[ask-multi\]/.test(prompt);
    const args = {
      title: multi ? L('始める前に', 'Before I start') : '',
      questions: [
        { question: L('どちらの方法にしますか？', 'Which way should I take?'), header: L('方法', 'Way'), options: [{ label: L('A: 小さく直す（おすすめ）', 'A: a small fix (Recommended)'), description: L('1ファイルだけ変える', 'Changes one file') }, { label: L('B: 作り直す', 'B: rebuild it'), description: L('関数を書き直す', 'Rewrites the function') }] },
        ...(multi
          ? [
              { question: L('どのテストを流しますか？', 'Which tests should I run?'), header: L('テスト', 'Tests'), multiSelect: true, options: [{ label: 'check.js' }, { label: 'i18n-check.js' }, { label: 'server-test.js' }] },
              { question: L('ブランチの名前は？', 'What should the branch be called?'), header: L('名前', 'Name'), options: [] },
            ]
          : []),
      ],
    };
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await stream('text.delta', L('進め方を聞きます。\n\n', 'Let me ask how to go on.\n\n'), 60);
    emit({ type: 'tool.call', id: 'ask1', name: 'ask_user', args: JSON.stringify(args) });
    const res = ask ? await askUserTool(ask).run(args, { id: 'ask1', signal }) : { ok: false, summary: 'nobody', output: 'nobody' };
    emit({ type: 'tool.result', id: 'ask1', ok: res.ok, summary: res.summary, output: String(res.output).slice(0, 4000), ms: 10 });
    if (signal && signal.aborted) return;
    await stream('text.delta', `answered: ${res.output}`, 60);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: textAll }] });
    return;
  }

  // "steer-wait" in the prompt: a turn that waits up to 5 s (real time, whatever CRUNCH_MOCK_SPEED says) for an
  // instruction sent during it, reads it at the start of step 2 and answers "steered: <its text>" (or "none")
  if (/steer-wait/.test(prompt)) {
    emit({ type: 'step.start', step: 1 });
    await prefill(1);
    await stream('text.delta', L('作業を続けます。途中の指示を待っています。\n\n', 'Working. Waiting for an instruction sent during the turn.\n\n'), 80);
    const until = Date.now() + 5000;
    while (inbox && !inbox.size && Date.now() < until) await sleep(100 * SPEED, signal);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 1 });
    emit({ type: 'step.start', step: 2 });
    await prefill(2);
    readInbox();
    await stream('text.delta', `steered: ${steered.length ? steered.join(' / ') : 'none'}`, 80);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(textAll), cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step: 2 });
    emit({ type: 'turn.end', messages: endMessages() });
    return;
  }

  // ── step 1: think, then scout the workspace ──────────────────────────
  emit({ type: 'step.start', step: 1 });
  await prefill(1);
  await stream(
    'thinking.delta',
    L(
      `依頼は「${topic || '（空のプロンプト）'}」。\nまず前提を整理する。目的は何か、制約は何か、既存コードに手がかりはあるか。\n` +
        'いきなり答えを書くより、ワークスペースの構造を見てから判断した方が速い。\n' +
        'ディレクトリ一覧 → 設定ファイル → 関連箇所の検索、の順で当たりをつけよう。' +
        (fileNames.length ? `\n添付ファイル ${list(fileNames)} も読んで、内容を前提に入れる。` : '') +
        (imageNames.length ? `\n画像 ${list(imageNames)} が添付されている。スクリーンショットなら UI の状態を確認する。` : ''),
      `The request: "${topic || '(empty prompt)'}".\nFirst, sort out the basics. What is the goal, what are the limits, does the existing code give hints?\n` +
        'Looking at the workspace first is faster than guessing an answer.\n' +
        'Plan: list the folders, read the config, then search for the related code.' +
        (fileNames.length ? `\nAlso read the attached files ${list(fileNames)} and take them into account.` : '') +
        (imageNames.length ? `\nImages attached: ${list(imageNames)}. If they are screenshots, check the UI state.` : ''),
    ),
    95,
  );
  emit({ type: 'thinking.end' });
  await stream('text.delta', L('まずワークスペースを偵察します。\n\n', 'Scouting the workspace first.\n\n'), 60);
  await tool('t1', 'list_dir', { path: '.' }, 520, {
    summary: '9 entries',
    output: 'server/\nweb/\ndocs/\nscripts/\nREADME.md\npackage.json\n.gitignore\nLICENSE\nCLAUDE.md',
  });
  await tool('t2', 'read_file', { path: 'package.json' }, 640, {
    summary: '18/18 lines · 412 B',
    output: '{\n  "name": "crunch-code",\n  "type": "module",\n  "scripts": { "start": "node server/index.js --open" }\n}',
  });
  // the equipment (GUILD → EQUIPMENTS): look a tool up, then "use" it — the mock never runs it for real
  if (equipKit) {
    const eid = equipKit.ids[0];
    const it = equipKit.mgr.get(eid);
    const tools = it.tools || [];
    // a tool with its own card art shows the equipment best
    const pick = tools.find((x) => (it.manifest.cards[x.name] || {}).art) || tools[0];
    const first = pick ? pick.name : 'tool';
    emit({ type: 'tool.call', id: 'e1', name: 'equipment_tools', args: JSON.stringify({ equipment: eid }), card: { act: 'rummage', rarity: 1 } });
    await sleep(500 * rand(0.7, 1.3), signal);
    emit({
      type: 'tool.result',
      id: 'e1',
      ok: true,
      summary: `${tools.length} tools`,
      output: tools.length ? tools.map((t) => `${eid}/${t.name}`).join('\n') : L('（ツールの一覧はまだ読んでいません。GUILD → EQUIPMENTS の「確かめる」で読めます）', '(the tool list is not read yet: GUILD → EQUIPMENTS → CHECK reads it)'),
      ms: 500,
    });
    const r = equipKit.resolve(`${eid}/${first}`) || { full: `${eid}/${first}`, equip: { id: eid, name: it.manifest.name, icon: it.manifest.icon, color: it.manifest.color }, card: {} };
    emit({ type: 'tool.call', id: 'e2', name: r.full, args: '{}', equip: r.equip, card: r.card });
    const decision = await approve({ id: 'e2', tool: `use_equipment:${r.full}`, emit, signal, details: { target: r.full, preview: `${r.full}\n{}\n(mock: nothing really runs)`, risk: 'medium', equip: r.equip } });
    await sleep(600 * rand(0.7, 1.3), signal);
    emit({ type: 'tool.result', id: 'e2', ok: decision !== 'deny', summary: decision === 'deny' ? 'denied by user' : L('モック: 本物の装備は動かしていません（結果はありません）', 'mock: the real equipment was not run (no result)'), output: decision === 'deny' ? 'The user denied this action.' : L('（モック: 本物の装備は動かしていません）', '(mock: the real equipment was not run)'), ms: 600 });
  }
  emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok, completion: estimateTokens(thinkingAll + textAll), cacheHit: warm ? SYSTEM + TOOLS + history : history });
  emit({ type: 'step.end', step: 1 });

  // ── step 2: optional workflow raid + search ──────────────────────────
  emit({ type: 'step.start', step: 2 });
  await prefill(2);
  readInbox();
  await stream('thinking.delta', L('\n構成は把握した。次は関連箇所を洗い出す。範囲が広いので手分けしたい。', '\nI know the layout now. Next, find the related code. It is a wide search, so split it up.'), 110);
  emit({ type: 'thinking.end' });

  if (wantsWorkflow) {
    emit({ type: 'tool.call', id: 't3', name: 'run_workflow', args: JSON.stringify({ name: 'parallel-recon' }) });
    const wf = {
      id: `wf_${Date.now()}`,
      title: 'Parallel Recon',
      phases: [
        { id: 'scout', title: 'SCOUT', members: [{ id: 'm1', label: 'ui-explorer' }, { id: 'm2', label: 'core-explorer' }, { id: 'm3', label: 'tool-explorer' }] },
        { id: 'analyze', title: 'ANALYZE', members: [{ id: 'm4', label: 'synthesizer' }, { id: 'm5', label: 'risk-auditor' }] },
        { id: 'report', title: 'REPORT', members: [{ id: 'm6', label: 'scribe' }] },
      ],
    };
    emit({ type: 'workflow.start', workflow: wf });
    for (const phase of wf.phases) {
      emit({ type: 'workflow.update', id: wf.id, phaseId: phase.id, status: 'running' });
      await Promise.all(
        phase.members.map(async (m, i) => {
          await sleep(120 * i + rand(0, 200), signal);
          emit({ type: 'workflow.update', id: wf.id, phaseId: phase.id, memberId: m.id, status: 'running' });
          // members report progress like subagents doing tool calls; risk-auditor is the slow one
          const slow = m.id === 'm5';
          const dur = slow ? rand(4800, 6200) : rand(1300, 3200);
          const notes = (en ? MEMBER_NOTES_EN : MEMBER_NOTES)[m.label] || ['working…'];
          const start = Date.now();
          let tokens = 0;
          let k = 0;
          for (;;) {
            const left = dur - (Date.now() - start);
            if (left <= 0) break;
            await sleep(Math.min(left, slow ? rand(1700, 2600) : rand(450, 1000)), signal);
            tokens += Math.round(rand(150, 700));
            if (Date.now() - start < dur) emit({ type: 'workflow.update', id: wf.id, phaseId: phase.id, memberId: m.id, status: 'running', note: notes[k++ % notes.length], tokens });
          }
          emit({ type: 'workflow.update', id: wf.id, phaseId: phase.id, memberId: m.id, status: 'done', tokens: tokens + Math.round(rand(200, 900)) });
        }),
      );
      emit({ type: 'workflow.update', id: wf.id, phaseId: phase.id, status: 'done' });
    }
    emit({ type: 'workflow.end', id: wf.id, status: 'done' });
    resultTokens += 900;
    emit({ type: 'tool.result', id: 't3', ok: true, summary: '6/6 members done', output: 'scout: 3 reports\nanalyze: 2 reports\nreport: summary.md' });
  }

  // a slow LEGENDARY tool so the cast phase (active-reload timing, overchannel) gets screen time
  const testsRan = await gatedTool(
    't6',
    'run_command',
    { command: 'npm test' },
    4200,
    { summary: 'exit 0', output: '> crunch-code@0.1.0 test\n✓ composer combo math (12)\n✓ economy level curve (8)\n✓ arena raid honesty (14)\n✓ sse parser (8)\n42 passed in 4.1s\n[exit 0]' },
    { target: 'npm test', preview: '$ npm test\n(cwd: mock workspace - nothing really runs)', risk: 'medium', heads: ['npm test'] },
  );
  await tool('t4', 'grep', { pattern: 'TODO|FIXME', path: '.' }, 760, {
    summary: '3 hits · 41 files',
    output: 'server/agent.js:88: // TODO approval flow\nweb/js/arena.js:12: // TODO boss fight for compaction\nREADME.md:40: TODO: sound packs',
  });
  if (Math.random() < 0.35) {
    await tool('t5', 'read_file', { path: 'secrets/.env' }, 380, { ok: false, summary: 'path escapes workspace', output: 'error: path escapes workspace' });
  }
  const edited = await gatedTool(
    't7',
    'edit_file',
    { path: 'server/agent.js', old_string: '// TODO approval flow', new_string: '// approvals: see server/approvals.js' },
    500,
    { summary: '+1 -1 lines', output: 'edited server/agent.js: -1 +1 lines' },
    { target: 'server/agent.js', preview: '- // TODO approval flow\n+ // approvals: see server/approvals.js', risk: 'low' },
  );
  emit({ type: 'step.end', step: 2 });

  // ── step 3: answer ───────────────────────────────────────────────────
  emit({ type: 'step.start', step: 3 });
  await prefill(3);
  readInbox();
  await stream('thinking.delta', L('\n材料は揃った。要点を3つに絞って、次の一手が分かる形で返す。', '\nI have what I need. Cut it to 3 points and make the next step clear.'), 120);
  emit({ type: 'thinking.end' });
  const answerJa = [
    `## 「${topic || '…'}」への回答（モック）`,
    '',
    'これは **モックエージェント** の応答です。OPTIONS → MODELS で API キーを入れて、入力欄の下の 🤖 で持ち替えると実モデルになります。',
    '',
    '- **偵察**: `list_dir` と `read_file` で構成を把握',
    wantsWorkflow ? '- **レイド**: 3フェーズ / 6メンバーのワークフローで並列調査' : '- **検索**: `grep` で関連箇所を特定',
    testsRan ? '- **テスト**: `npm test` を承認付きで実行 → 42 passed' : '- **テスト**: `npm test` は拒否されたので実行していません',
    edited ? '- **修正**: `server/agent.js` の TODO を承認付きで書き換え（モックなので実ファイルは変更していません）' : '- **修正**: 編集は拒否されたので行っていません',
    ...(fileNames.length ? [`- **添付**: ${fileNames.map((n) => `\`${n}\``).join('、')} を読みました（${att.attach} tok 相当）`] : []),
    ...(imageNames.length ? [`- **画像**: ${imageNames.join('、')} を受け取りました`] : []),
    ...(steered.length ? [`- **途中の指示**: ${steered.map((t) => `「${quote(t)}」`).join('、')} を受け取りました（モック: 指示に合わせた作業はしていません）`] : []),
    '',
    '### 改善ポイント',
    '',
    '1. **承認フローがない** — 書き込み系ツールを入れる前に、ボス戦風の承認UIを用意したい',
    '2. **コンパクション未対応** — 長い会話でコンテキストが溢れる。圧縮した分をXPに変換する演出案あり',
    '3. **サウンドの個人差** — 打鍵音のパック（リニア／タクタイル／クリッキー）を選べるようにする',
    '',
    'どれも演出とセットで設計すると、待ち時間がそのまま楽しみに変わります。',
    '',
    '```js',
    "// 例: コンボ倍率の計算",
    'const gain = combo * mult;',
    'mult += combo * rate; // 次の行はこの倍率で加算',
    '```',
    '',
    'ターンをクリアしました。おつかれさま！',
  ].join('\n');
  const answerEn = [
    `## Answer to "${topic || '…'}" (mock)`,
    '',
    'This is the **mock agent**. To use a real model, add an API key in OPTIONS → MODELS and pick the model with 🤖 under the input.',
    '',
    '- **Scout**: read the layout with `list_dir` and `read_file`',
    wantsWorkflow ? '- **Raid**: searched in parallel with a 3-phase, 6-member workflow' : '- **Search**: found the related code with `grep`',
    testsRan ? '- **Tests**: ran `npm test` after approval → 42 passed' : '- **Tests**: `npm test` was denied, so it did not run',
    edited ? '- **Fix**: rewrote the TODO in `server/agent.js` after approval (mock: no real file changed)' : '- **Fix**: the edit was denied, so nothing changed',
    ...(fileNames.length ? [`- **Attachments**: read ${fileNames.map((n) => `\`${n}\``).join(', ')} (about ${att.attach} tok)`] : []),
    ...(imageNames.length ? [`- **Images**: received ${imageNames.join(', ')}`] : []),
    ...(steered.length ? [`- **Instructions during the turn**: received ${steered.map((t) => `"${quote(t)}"`).join(', ')} (mock: no work was done for them)`] : []),
    '',
    '### What to improve',
    '',
    '1. **No approval flow** — add a boss-fight style approval screen before the write tools',
    '2. **No compaction** — long chats overflow the context. Idea: turn the compressed part into XP',
    '3. **Typing sound taste differs** — let people pick a switch pack (linear / tactile / clicky)',
    '',
    'Designing each one together with its effect turns waiting time into fun.',
    '',
    '```js',
    '// example: combo multiplier',
    'const gain = combo * mult;',
    'mult += combo * rate; // the next line adds at this multiplier',
    '```',
    '',
    'Turn cleared. Nice work!',
  ].join('\n');
  const answer = en ? answerEn : answerJa;
  await stream('text.delta', answer, 85);
  emit({
    type: 'usage',
    prompt: SYSTEM + TOOLS + history + ctxTok + promptTok + resultTokens,
    completion: estimateTokens(thinkingAll + textAll),
    cacheHit: SYSTEM + TOOLS + history,
  });
  emit({ type: 'step.end', step: 3 });
  // instructions that came while the answer was written: one more step reads them (up to step 6)
  for (let step = 4; inbox && inbox.size > 0 && step <= 6 && !signal.aborted; step++) {
    emit({ type: 'step.start', step });
    await prefill(step);
    const before = estimateTokens(textAll);
    const n = readInbox().length;
    const said = steered.slice(steered.length - n);
    await stream('text.delta', L(`\n\n途中の指示を読みました: ${said.map((t) => `「${quote(t)}」`).join('、')}（モック: 指示に合わせた作業はしていません）`, `\n\nI read the instruction sent during the turn: ${said.map((t) => `"${quote(t)}"`).join(', ')} (mock: no work was done for it)`), 85);
    emit({ type: 'usage', prompt: SYSTEM + TOOLS + history + ctxTok + promptTok + resultTokens, completion: estimateTokens(textAll) - before, cacheHit: SYSTEM + TOOLS + history });
    emit({ type: 'step.end', step });
  }
  emit({ type: 'turn.end', messages: endMessages() });
}
