// Trailer v4 content: cohesive login-form demo story across GameMaster, PARTY SELECT, parallel RAID,
// independent review, BOSS approval, WORKFLOWS, and mobile check-in, in Japanese and English.
// All scripted mock output is shown as "Crunch Agent" (never impersonating a real product).
import fs from 'node:fs';
import path from 'node:path';
import { SHOWN_FOLDER, MOCK_NAME, MOCK_ID, maskPairs as baseMaskPairs } from './content.mjs';

export { SHOWN_FOLDER, MOCK_NAME, MOCK_ID };

export const SESSION_TITLE = {
  ja: 'ログイン機能の実装と検証',
  en: 'Login form build & review',
};

// Short, natural kinetic titles for v4 (beat-synced, readable holds, lower-third friendly for UI demos).
export const TITLE_WORDS = {
  ja: {
    sub: ['AI エージェント統合ハーネス'],
    intro: ['依頼はひとつ。', 'GameMaster が全体を指揮する'],
    request: ['具体的な開発依頼をそのまま送信'],
    models: ['複数 CLI・モデルを、ひとつの画面に'],
    party: ['タスクを分けて、役割ごとに割り当て'],
    arena: ['実装もテストも、ARENA の演出と連動'],
    gm: ['進捗・TODO・承認所見を自動管理'],
    boss: ['コマンド承認は、ボス戦'],
    drop: ['承認して突破。並列作業が加速'],
    parallel: ['複数セッションを同時に動かす'],
    stop: ['禁止コマンドは自動でブロック'],
    review: ['独立レビューで、バグと漏れを検出'],
    merge: ['人間が承認してマージ。結果も即確認'],
    workflows: ['定型手順は WORKFLOWS で再利用'],
    phone: ['スマホから進捗確認・承認'],
    oss: ['ローカル実行・無料 OSS'],
    all: ['開発の全部を、この画面に。'],
    crunch: ['AI チームで、', 'CRUNCH しろ。'],
    endtag: ['GameMaster と、', 'AI パーティ開発'],
    url: ['crunchcode.app'],
  },
  en: {
    sub: ['Multi-Agent Coding Harness'],
    intro: ['One prompt.', 'GameMaster runs the whole team'],
    request: ['Send one concrete dev request'],
    models: ['Multiple CLIs & models in one hub'],
    party: ['Split tasks and assign each role'],
    arena: ['Edits and tests drive the ARENA live'],
    gm: ['Tracks sessions, TODOs & boss notes'],
    boss: ['Approvals are boss fights'],
    drop: ['Parry to approve. Parallel build fires up'],
    parallel: ['Run parallel sessions side by side'],
    stop: ['Forbidden commands get blocked'],
    review: ['Independent review catches bugs'],
    merge: ['Human merge approval & instant summary'],
    workflows: ['Reuse pipelines with WORKFLOWS'],
    phone: ['Monitor & approve from your phone'],
    oss: ['Local · Free & Open Source'],
    all: ['Your whole harness,', 'in one place.'],
    crunch: ['Code together.', 'CRUNCH it.'],
    endtag: ['GameMaster +', 'Your AI Coding Party'],
    url: ['crunchcode.app'],
  },
};

const W = {
  ja: {
    thinking: [
      '依頼は「ログインフォームと入力チェックを実装し、テストと独立レビューまで完了する」。\nまず既存ファイルを確認して作業を分ける。',
      'フォーム UI・入力チェック・テストを並列で進め、\n完了後に読み取り専用の独立レビューを回す。',
      '実装・テスト 12/12 通過・独立レビュー LGTM を確認。\n人間がすぐ判断できる表にまとめて報告する。',
    ],
    intro: 'まず既存構成を確認し、並列タスクに分けます。',
    reply: [
      '## ログイン機能の実装・検証レポート',
      '',
      '| 担当 | 内容 | 状態 |',
      '|---|---|---|',
      '| `src/login/LoginForm.tsx` | フォーム UI と送信状態を実装 | 完了 |',
      '| `src/login/validate.ts` | メール・パスワード検証を追加 | 完了 |',
      '| `scripts/test-login.js` | 結合テスト 12/12 通過 | PASS |',
      '| 独立レビュー (READ ONLY) | 脆弱性・エッジケースなし | LGTM |',
      '',
      '並列実行で待ち時間を短縮しました。マージ承認を待っています。',
    ].join('\n'),
    cwd: `(cwd: ${SHOWN_FOLDER})`,
    raid: {
      objective: 'ログインフォームと入力チェックを実装して、テストと独立レビューまで行う',
      titles: {
        'Research 1': '認証フローを調査',
        'Implement 1': 'ログイン画面を実装',
        'Implement 2': '入力チェックを追加',
        'Test 1': '結合テストを実行',
        'Review 1': '全体を独立レビュー',
      },
      plan: '調査 → 並列実装 ×2 → テスト → 独立レビュー',
      plannerThinking: '目的を 5 タスクに分割し、役割ごとに割り当てる。',
      plannerText: '5 つのタスクに分け、並列実装と独立レビューを計画しました。',
      fileLine: '+ export function LoginForm({ onSubmit }) {',
      verdictReason: '要件どおり実装・テスト通過を確認。',
      summary: [
        '**5 件中 5 件が完了（独立レビュー: LGTM）**',
        '',
        '- ✓ t1 · 認証フローを調査',
        '- ✓ t2 · ログイン画面を実装',
        '- ✓ t3 · 入力チェックを追加',
        '- ✓ t4 · 結合テストを実行（12/12 PASS）',
        '- ✓ t5 · 全体を独立レビュー（問題なし）',
        '',
        '⛙ 承認済みの変更を main にマージしました（8e38899）。',
      ].join('\n'),
    },
  },
  en: {
    thinking: [
      'Goal: build the login form & input validation, run tests, and finish with an independent review.\nCheck the repo layout first.',
      'Split form UI, validation, and tests in parallel,\nthen run a read-only independent review before merge.',
      'Build done, 12/12 tests green, independent review LGTM.\nSummarize the verified result clearly.',
    ],
    intro: 'Inspecting the repo layout and splitting the work.',
    reply: [
      '## Login Feature Build & Verification',
      '',
      '| Task | Change | Status |',
      '|---|---|---|',
      '| `src/login/LoginForm.tsx` | Login form UI & submit state | Done |',
      '| `src/login/validate.ts` | Email & password validation | Done |',
      '| `scripts/test-login.js` | Integration tests (12/12) | PASS |',
      '| Independent Review (RO) | Edge cases & security check | LGTM |',
      '',
      'All parallel tasks passed. Ready for merge approval.',
    ].join('\n'),
    cwd: `(cwd: ${SHOWN_FOLDER})`,
    raid: {
      objective: 'Build the login form & validation, run tests, and complete an independent review',
      titles: {
        'Research 1': 'Inspect auth flow',
        'Implement 1': 'Build login form UI',
        'Implement 2': 'Add input validation',
        'Test 1': 'Run integration tests',
        'Review 1': 'Independent code review',
      },
      plan: 'inspect → build ×2 → test → review',
      plannerThinking: 'Split the goal into 5 role-based tasks.',
      plannerText: 'Planned 5 tasks with parallel implementation and independent review.',
      fileLine: '+ export function LoginForm({ onSubmit }) {',
      verdictReason: 'Verified against spec; all checks passed.',
      summary: [
        '**All 5 of 5 tasks completed (Independent review: LGTM)**',
        '',
        '- ✓ t1 · Inspect auth flow',
        '- ✓ t2 · Build login form UI',
        '- ✓ t3 · Add input validation',
        '- ✓ t4 · Run integration tests (12/12 PASS)',
        '- ✓ t5 · Independent code review (LGTM)',
        '',
        '⛙ Merged approved changes into main (8e38899).',
      ].join('\n'),
    },
  },
};

function spread(events, text) {
  const chars = Array.from(text);
  const n = events.length;
  let at = 0;
  events.forEach((e, i) => {
    const end = i === n - 1 ? chars.length : Math.round(((i + 1) * chars.length) / n);
    e.text = chars.slice(at, end).join('');
    at = end;
  });
}

function runsOf(events, type, splitOn) {
  const runs = [];
  let cur = null;
  for (const e of events) {
    if (e.type === type) {
      if (!cur) runs.push((cur = []));
      cur.push(e);
    } else if (splitOn(e)) cur = null;
  }
  return runs;
}

function deepMap(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => deepMap(x, fn));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepMap(x, fn)]));
  return v;
}

export function chatReplay(root, lang) {
  const w = W[lang] || W.ja;
  const events = JSON.parse(fs.readFileSync(path.join(root, 'web', 'dev', 'replay.json'), 'utf8'));
  const thinks = runsOf(events, 'thinking.delta', (e) => e.type === 'thinking.end');
  thinks.forEach((run, i) => spread(run, w.thinking[Math.min(i, w.thinking.length - 1)]));
  const texts = runsOf(events, 'text.delta', (e) => e.type !== 'usage' && e.type !== 'text.delta');
  if (texts.length) {
    spread(texts[0], `${w.intro}\n\n`);
    const rest = texts.slice(1).flat();
    if (rest.length) spread(rest, w.reply);
    else spread(texts[0], `${w.intro}\n\n${w.reply}`);
  }
  for (const e of events) {
    if (e.type === 'approval.request' && typeof e.preview === 'string') {
      e.preview = e.preview.replace(/\(cwd: [^)]*\)/, w.cwd);
    }
  }
  return JSON.stringify(events);
}

export function raidReplay(root, lang) {
  const w = (W[lang] || W.ja).raid;
  const events = JSON.parse(fs.readFileSync(path.join(root, 'web', 'dev', 'raid-replay.json'), 'utf8'));
  const objective0 = (events.find((e) => e.type === 'orch.start') || { run: {} }).run.objective || '';
  const objectiveText = objective0.replace(/\s*\[[^\]]*\]/g, '');
  const fix = (s) => {
    let out = s;
    if (objective0 && out.includes(objective0)) out = out.split(objective0).join(w.objective);
    for (const [k, v] of Object.entries(w.titles)) {
      out = out.split(`${k} for: ${objectiveText}`).join(v);
      out = out.split(k).join(v);
    }
    if (objectiveText && out.includes(objectiveText)) out = out.split(objectiveText).join(w.objective);
    out = out.replace(/Mock plan: [a-z, ]+/, w.plan).replace(/\(cwd: [^)]*\)/g, `(cwd: ${SHOWN_FOLDER})`);
    out = out.split('（モックのレビュー）').join('').split('(mock review)').join('');
    out = out.replace(/\+ t\d was here \([a-z]+\)/g, w.fileLine);
    out = out.split('t2.txt').join('src/login/LoginForm.tsx');
    out = out.split('echo hi').join('node scripts/test-login.js');
    out = out.split('指示どおり完了。').join(w.verdictReason);
    // All scripted mock workers show as Crunch Agent, never a real product name.
    out = out
      .split('Claude Code · Default (recommended)').join(MOCK_NAME)
      .split('Codex · Fake Codex').join(MOCK_NAME)
      .split('MOCK AGENT').join(MOCK_NAME);
    return out;
  };
  const out = events.map((e) => {
    if (e.type === 'dev.planner' && e.ev && e.ev.type === 'thinking.delta') return { ...e, ev: { ...e.ev, text: w.plannerThinking } };
    if (e.type === 'dev.planner' && e.ev && e.ev.type === 'text.delta') return { ...e, ev: { ...e.ev, text: w.plannerText } };
    if (e.type === 'text.delta' && typeof e.text === 'string' && e.text.includes('5 件中 5 件')) return { ...e, text: w.summary };
    return deepMap(e, fix);
  });
  return JSON.stringify(out);
}

// Reusable Pipeline Workflow v2 stored in the throwaway demo workspace (.crunch-code/workflows/login-ship.json).
export function pipelineWorkflowV4(lang) {
  if (lang === 'en') {
    return {
      v: 1,
      kind: 'pipeline',
      id: 'login-ship',
      title: 'Feature build, review & ship',
      description: 'Implement changes, run test checks, audit in a read-only review session, and wait for human merge approval.',
      inputs: [{ key: 'branch', label: 'Target branch', default: 'main' }],
      steps: [
        { id: 'build', title: 'Implement & validate', kind: 'agent', prompt: 'Implement {{objective}} and add input validation.' },
        { id: 'test', title: 'Run test suite', kind: 'cmd', cmd: 'node scripts/test-login.js', timeoutSec: 120 },
        { id: 'review', title: 'Independent review (READ ONLY)', kind: 'review', prompt: 'Audit the diff for {{objective}} in read-only mode.', onBlocker: 'gate', timeoutSec: 240 },
        { id: 'approve', title: 'Human merge approval', kind: 'gate', mode: 'confirm', always: true },
      ],
    };
  }
  return {
    v: 1,
    kind: 'pipeline',
    id: 'login-ship',
    title: '機能実装・独立レビュー・承認パイプライン',
    description: '実装・テスト・読み取り専用の独立レビューを実行し、人間の最終承認後にマージする定型手順。',
    inputs: [{ key: 'branch', label: '対象ブランチ', default: 'main' }],
    steps: [
      { id: 'build', title: 'フォーム実装・入力チェック', kind: 'agent', prompt: '{{objective}} を実装し、入力チェックを追加する。' },
      { id: 'test', title: '結合テスト実行', kind: 'cmd', cmd: 'node scripts/test-login.js', timeoutSec: 120 },
      { id: 'review', title: '独立レビュー（読み取り専用）', kind: 'review', prompt: '{{objective}} の変更差分を読み取り専用で監査する。', onBlocker: 'gate', timeoutSec: 240 },
      { id: 'approve', title: '人間によるマージ承認', kind: 'gate', mode: 'confirm', always: true },
    ],
  };
}

export function maskPairs(info) {
  const pairs = baseMaskPairs(info);
  pairs.push(
    ['GameMaster (mock). ', ''],
    ['[img:README.md] look', 'src/login/LoginForm.tsx'],
    ['[skill-repeat] boss', 'node scripts/test-login.js'],
  );
  return pairs;
}
