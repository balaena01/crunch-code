// The trailer's words: what the dev replays (web/dev/replay.json, web/dev/raid-replay.json) say on screen instead of
// their test words ("(モック)", "Research 1", "[fail:t3@1]" …), in Japanese and English, and the text that is never
// painted (record.mjs: the test folder's path, the user's name; the mock model is shown as "Crunch Agent").
import fs from 'node:fs';
import path from 'node:path';

export const SHOWN_FOLDER = '~/projects/crunch-demo';
// the session every scene opens on (record.mjs makes it once)
export const SESSION_TITLE = { ja: 'リポジトリの改善', en: 'Repo improvements' };
// the trailer's big words (edit.mjs, timeline.mjs TITLES): each key is one or two lines. Everything said is true of
// the app: no npm dependencies, usable from a phone (over Tailscale), MIT licensed, GameMaster makes sessions and
// sends them their tasks
export const TITLE_WORDS = {
  ja: {
    hook: ['AI を待つだけの時間、', 'まだ続ける？'],
    play: ['待ち時間を、', '楽しく気持ちよく'],
    boss: ['許可は、ボス戦'],
    stop: ['危ない操作は止める'],
    party: ['AI で、', 'パーティを組め'],
    gm: ['GameMaster が', 'セッションを動かす'],
    phone: ['スマホからも'],
    zero: ['依存ゼロ'],
    free: ['無料・オープンソース'],
    crunch: ['開発しまくれ。', 'CRUNCH しろ。'],
    now: ['NOW AVAILABLE'],
    url: ['crunchcode.app'],
  },
  en: {
    hook: ['Still just waiting', 'on your AI?'],
    play: ['Make the wait', 'fun and satisfying'],
    boss: ['Approvals are boss fights'],
    stop: ['Risky moves get stopped'],
    party: ['Build a party', 'of AIs'],
    gm: ['GameMaster runs', 'your sessions'],
    phone: ['From your phone'],
    zero: ['Zero dependencies'],
    free: ['Free & open source'],
    crunch: ['Code hard.', 'CRUNCH it.'],
    now: ['NOW AVAILABLE'],
    url: ['crunchcode.app'],
  },
};

// the name the mock model (and the fake CLIs' models) is shown by: no real product's name
export const MOCK_NAME = 'Crunch Agent';
export const MOCK_ID = 'crunch-agent';

const W = {
  ja: {
    thinking: [
      '依頼は「構成を調べて、改善点を3つ、並列でレビュー」。\nまず全体の形を見てから判断する。',
      'ディレクトリ → 設定 → 関連箇所の順で当たりをつける。\n範囲が広いので、ワークフローで手分けする。',
      '材料は揃った。要点を3つに絞って、次の一手が分かる形で返す。',
    ],
    intro: 'まずリポジトリの中を見ます。',
    reply: [
      '## 改善ポイント 3 つ',
      '',
      '| 場所 | 直すこと | 効果 |',
      '|---|---|---|',
      '| `server/agent.js` | 書き込みの前に承認を入れる | 危ない操作を止められる |',
      '| `web/js/arena.js` | 描画を 1 か所にまとめる | スマホで軽くなる |',
      '| `scripts/test.js` | テストを並列に流す | 待ち時間が約半分 |',
      '',
      'テストを 3 本に分けると、待ち時間はいちばん長い 1 本だけになります。',
      '',
      '$$ T = \\max(t_1,\\ t_2,\\ t_3) $$',
      '',
      '3 つともワークフローでレビューしました。次は `server/agent.js` から直します。',
    ].join('\n'),
    cwd: `(cwd: ${SHOWN_FOLDER})`,
    raid: {
      objective: 'ログインフォームを作って、テストも書く',
      titles: { 'Research 1': 'ログイン処理を調べる', 'Implement 1': 'フォームの画面を作る', 'Implement 2': '入力チェックを足す', 'Test 1': 'テストを書いて流す', 'Review 1': '全体をレビュー' },
      plan: '調べる → 作る ×2 → テスト → レビュー',
      plannerThinking: '目的をタスクに分ける。',
      plannerText: '目的を 5 つのタスクに分けました。',
      fileLine: '+ export function LoginForm() {',
      mockReview: '（モックのレビュー）',
    },
  },
  en: {
    thinking: [
      'The ask: look at the layout, find 3 things to improve, review them in parallel.\nSee the whole shape first.',
      'Folders, then config, then the places that matter.\nIt is wide, so split it with a workflow.',
      'That is enough. Three points, each with a clear next step.',
    ],
    intro: 'First, a look around the repo.',
    reply: [
      '## 3 things to improve',
      '',
      '| Where | Change | Result |',
      '|---|---|---|',
      '| `server/agent.js` | Ask before every write | Risky steps can be stopped |',
      '| `web/js/arena.js` | Draw in one place | Lighter on phones |',
      '| `scripts/test.js` | Run the tests in parallel | About half the wait |',
      '',
      'With the tests in 3 parts, you only wait for the longest one.',
      '',
      '$$ T = \\max(t_1,\\ t_2,\\ t_3) $$',
      '',
      'All 3 were reviewed by the workflow. Next: `server/agent.js`.',
    ].join('\n'),
    cwd: `(cwd: ${SHOWN_FOLDER})`,
    raid: {
      objective: 'Build a login form and write its tests',
      titles: { 'Research 1': 'Read the login code', 'Implement 1': 'Build the form', 'Implement 2': 'Add input checks', 'Test 1': 'Write and run tests', 'Review 1': 'Review it all' },
      plan: 'read → build ×2 → test → review',
      plannerThinking: 'Split the goal into tasks.',
      plannerText: 'The goal is now 5 tasks.',
      fileLine: '+ export function LoginForm() {',
      mockReview: '(mock review)',
    },
  },
};

// one text over a run of delta events: the same number of events at the same times, the text cut into equal parts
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

// runs of events of one type, split where another kind of event (not usage) comes between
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

// every string in a value, through fn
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
  thinks.forEach((run, i) => spread(run, `${w.thinking[Math.min(i, w.thinking.length - 1)]}${i < thinks.length - 1 ? '' : ''}`));
  const texts = runsOf(events, 'text.delta', (e) => e.type !== 'usage' && e.type !== 'text.delta');
  if (texts.length) {
    spread(texts[0], `${w.intro}\n\n`);
    const rest = texts.slice(1).flat();
    if (rest.length) spread(rest, w.reply);
    else spread(texts[0], `${w.intro}\n\n${w.reply}`);
  }
  for (const e of events) if (e.type === 'approval.request' && typeof e.preview === 'string') e.preview = e.preview.replace(/\(cwd: [^)]*\)/, w.cwd);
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
    out = out.split('（モックのレビュー）').join('').split(w.mockReview).join('');
    out = out.replace(/\+ t\d was here \([a-z]+\)/g, w.fileLine);
    // the workers ran the fake CLIs (scripted words): shown by the mock's name, not a real product's
    out = out.split('Claude Code · Default (recommended)').join(MOCK_NAME).split('Codex · Fake Codex').join(MOCK_NAME);
    return out;
  };
  const out = events.map((e) => {
    if (e.type === 'dev.planner' && e.ev && e.ev.type === 'thinking.delta') return { ...e, ev: { ...e.ev, text: w.plannerThinking } };
    if (e.type === 'dev.planner' && e.ev && e.ev.type === 'text.delta') return { ...e, ev: { ...e.ev, text: w.plannerText } };
    return deepMap(e, fix);
  });
  return JSON.stringify(out);
}

// text replaced in the page before it is painted: [what, with what]
export function maskPairs({ world, home, user }) {
  const pairs = [];
  const add = (p, to) => {
    if (!p) return;
    pairs.push([p, to], [p.replace(/\\/g, '/'), to]);
  };
  add(path.join(world, 'crunch-demo'), SHOWN_FOLDER);
  add(world, '~/projects');
  if (home) add(home, '~');
  if (user) pairs.push([`\\Users\\${user}`, '\\Users\\you'], [`/Users/${user}`, '/Users/you']);
  // the READY line of an empty session (main.ready.mock): what Crunch Code runs on
  pairs.push(['モックエージェントで動作中（OPTIONS → MODELS で DeepSeek などの API キーを入れると実モデル）', 'Claude Code や Codex で動く'], ['Running the mock agent (add an API key, like DeepSeek, in OPTIONS → MODELS to use a real model)', 'Runs on Claude Code, Codex and more']);
  // the mock model and the fake CLIs' models answer with scripted words: they are shown as MOCK_NAME, never by the name
  // of a real product (the model lists name the mock "MOCK（テスト用）" / "MOCK (for testing)": server/i18n.js model.mock)
  pairs.push(['MOCK（テスト用）', MOCK_NAME], ['MOCK (for testing)', MOCK_NAME], ['MOCK AGENT', MOCK_NAME], ['mock/mock-agent', MOCK_ID], ['mock-agent', MOCK_ID], ['Fake Codex Mini', `${MOCK_NAME} Mini`], ['Fake Codex', MOCK_NAME], ['モックエージェント', MOCK_NAME], ['mock agent', MOCK_NAME]);
  return pairs;
}
