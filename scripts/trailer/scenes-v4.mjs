// Trailer v4 scenes: fresh captures of current dev Crunch Code centered on GameMaster,
// multi-CLI selection, PARTY SELECT role assignment, parallel RAID & ARENA effects,
// BOSS approval, independent review, WORKFLOWS visual pipeline editor, and mobile check-in.
import { MOCK_NAME } from './content-v4.mjs';

const DESK = { width: 1920, height: 1080, dpr: 1 };
const PHONE = { width: 390, height: 844, dpr: 3, mobile: true };

const busy = "document.body.classList.contains('busy')";
const bossOpen = "!!document.querySelector('#encounter:not([hidden])')";
const REPLAY_CSS = '.transcript .msg.sys { display: none !important; } .gmaster-tab { display: none !important; }';
const REPLAY_MASK = { ja: [['replay', MOCK_NAME]], en: [['replay', MOCK_NAME]] };

const REQUEST_TEXT = {
  ja: 'ログインフォームと入力チェックを実装して、テストと独立レビューまで頼む！',
  en: 'Build the login form and input checks, then run tests and an independent review!',
};
const PHONE_TEXT = {
  ja: 'ログイン機能のテスト結果を確認して報告して',
  en: 'Check the login test results and summarize them',
};

const RISE_TEXT = 'for (const task of party) { combo += 1; mult *= 1.01; crunch(task); } '.repeat(7).slice(0, 440);
const RISE_FROM = 0.35;
const RISE_KEYS_PER_S = 64;

export const RECTS = {
  arena: '.arena-wrap',
  combo: '#combo-box',
  kujira: '#kujira',
  cr: '.hud-dopa',
  level: '.hud-level',
  log: '#transcript',
  quest: '#quest',
  todo: '.quest-panel',
  input: '#input',
  send: '#btn-send',
  boss: '#encounter:not([hidden])',
  party: '#party:not([hidden])',
  guild: '#guild:not([hidden]) .gd-card',
  modelMenu: '#model-menu:not([hidden])',
};

const demoAt = (skip, at) => `demo=${Math.round((skip + at) * 1000)}`;

export const SCENES = [
  {
    name: 'v4-request-arena',
    about: 'Concrete login-form prompt typed live (COMBO), SEND drill, SKILL CAST, ARENA RAID and verified summary table',
    query: '?replay&tier=3',
    size: DESK,
    skip: 1.4,
    seconds: 45,
    css: REPLAY_CSS,
    mask: REPLAY_MASK,
    marks: { send: busy, boss: bossOpen, end: { after: 'send', expr: `!${busy}` } },
    at: [[0.1, (ctx) => ctx.E(`(() => { const el = document.getElementById('input'); el.focus({ preventScroll: true }); return 1; })()`)]],
    each: async (ctx, t) => {
      const txt = REQUEST_TEXT[ctx.lang] || REQUEST_TEXT.ja;
      if (t < 0.25 || ctx.sent) return;
      ctx.typed = ctx.typed || 0;
      const rate = ctx.lang === 'en' ? 32 : 18;
      const want = Math.min(txt.length, Math.floor((t - 0.25) * rate));
      while (ctx.typed < want) await ctx.key(txt[ctx.typed++]);
      if (ctx.typed >= txt.length && !ctx.sent) {
        ctx.sent = true;
        await ctx.click('#btn-send');
      }
    },
    stills: (m) => [
      { name: 'v4-request-send', at: (m.send ?? 3) + 0.3 },
      { name: 'v4-arena-cast', at: (m.send ?? 3) + 5.4 },
      { name: 'v4-answer-table', at: Math.min(44.5, (m.end ?? 41) + 0.8) },
    ],
  },
  {
    name: 'v4-models',
    about: 'App model switcher showing supported CLIs and models cleanly',
    query: '?tier=4',
    size: DESK,
    skip: 1.2,
    seconds: 3.5,
    at: [[0.4, (ctx) => ctx.click('#btn-model')]],
    css: '.mm-list .ml-head:is([data-group="test"], [data-group="api"], [data-group="trial"], [data-group="antigravity"]), .mm-list .ml-head[data-group="test"] ~ .mm-row, .mm-row:disabled, .mm-row:has(.mb-trial) { display: none !important; }',
    mask: {
      ja: [['Fake Codex Mini', 'Codex Mini'], ['Fake Codex', 'Codex'], ['fake-codex-mini', 'codex-mini'], ['fake-codex', 'codex'], ['grok-fake-mini', 'grok-mini'], ['grok-fake-1', 'grok-code']],
      en: [['Fake Codex Mini', 'Codex Mini'], ['Fake Codex', 'Codex'], ['fake-codex-mini', 'codex-mini'], ['fake-codex', 'codex'], ['grok-fake-mini', 'grok-mini'], ['grok-fake-1', 'grok-code']],
    },
    stills: () => [{ name: 'v4-models', at: 1.8 }],
  },
  {
    name: 'v4-raid-flow',
    about: 'Full-colour PARTY SELECT, parallel RAID wave combat (new ARENA overhaul), independent review verdicts, MERGE TITAN and RAID CLEAR',
    query: `?raid=demo&${demoAt(0.4, 0.2)}`,
    size: DESK,
    skip: 0.4,
    seconds: 56,
    css: REPLAY_CSS,
    mask: {
      ja: [...REPLAY_MASK.ja, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()], ['このリポジトリの構成を調べて', 'ログインフォームと入力チェックを実装して、'], ['改善ポイントを3つ挙げて', '結合テストを実行して'], ['ワークフローで並列にレビューしてほしい！', '独立レビューまで完了させてほしい！']],
      en: [...REPLAY_MASK.en, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()], ['Look at how this repo is laid out', 'Build the login form and input checks'], ['List 3 things to improve', 'Run the integration tests'], ['Review them in parallel with a workflow!', 'Complete an independent review before merge!']],
    },
    marks: {
      send: busy,
      party: "!!document.querySelector('#party:not([hidden])')",
      raid: { after: 'party', expr: "!document.querySelector('#party:not([hidden])')" },
      end: { after: 'raid', expr: `!${busy}` },
    },
    stills: (m) => [
      { name: 'v4-party-select', at: (m.party ?? 12) + 1.5 },
      { name: 'v4-raid-combat', at: (m.raid ?? 17) + 6.0 },
      { name: 'v4-raid-review', at: (m.party ?? 12) + 29.8 },
      { name: 'v4-raid-merge', at: (m.party ?? 12) + 32.5 },
    ],
  },
  {
    name: 'v4-boss-parry',
    about: 'SHELL DRAGON BOSS asking approval to run the login test command, held 4 s, then PARRY',
    query: '?boss=cmd&tier=4',
    size: DESK,
    skip: 1.0,
    seconds: 7.0,
    mask: {
      ja: [
        ['node scripts/check.js', 'node scripts/test-login.js'],
        ['(cwd: dev - nothing runs)', '(cwd: ~/projects/crunch-demo)'],
      ],
      en: [
        ['node scripts/check.js', 'node scripts/test-login.js'],
        ['(cwd: dev - nothing runs)', '(cwd: ~/projects/crunch-demo)'],
      ],
    },
    marks: { boss: bossOpen },
    atMark: [['boss', 4.0, (ctx) => ctx.click('#enc-allow')]],
    stills: (m) => [
      { name: 'v4-boss-wait', at: (m.boss ?? 0.5) + 1.6 },
      { name: 'v4-boss-parry', at: (m.boss ?? 0.5) + 4.35 },
    ],
  },
  {
    name: 'v4-prohibition',
    about: 'Prohibition guard stopping a forbidden git add -A command',
    query: '?hazard&tier=4',
    size: DESK,
    skip: 1.2,
    seconds: 3.8,
    mask: {
      ja: [
        ['Do not use git add -A. Name the files one by one.', 'git add -A は使わない。ファイルは 1 つずつ指定する。'],
        ['I will stage everything and commit.', '全部まとめてステージして、コミットします。'],
      ],
    },
    stills: () => [{ name: 'v4-prohibition', at: 2.0 }],
  },
  {
    name: 'v4-workflows',
    about: 'GUILD -> WORKFLOWS visual pipeline editor showing the reusable build -> test -> review -> approval pipeline',
    query: '?guild=workflows&tier=4',
    size: DESK,
    skip: 1.8,
    seconds: 4.8,
    at: [[0.4, (ctx) => ctx.click('button.gd-li.is-pipe')]],
    stills: () => [{ name: 'v4-workflows', at: 2.0 }],
  },
  {
    name: 'v4-phone',
    about: 'Phone viewport (390x844): concrete request sent, then live mobile ARENA & status view',
    query: '?replay&tier=4',
    size: PHONE,
    skip: 1.2,
    seconds: 10.0,
    css: REPLAY_CSS,
    mask: REPLAY_MASK,
    marks: { send: busy },
    at: [[0.1, (ctx) => ctx.E(`(() => { const el = document.getElementById('input'); el.focus({ preventScroll: true }); return 1; })()`)]],
    each: async (ctx, t) => {
      const txt = PHONE_TEXT[ctx.lang] || PHONE_TEXT.ja;
      if (t < 0.25 || ctx.sent) return;
      ctx.typed = ctx.typed || 0;
      const rate = ctx.lang === 'en' ? 36 : 22;
      const want = Math.min(txt.length, Math.floor((t - 0.25) * rate));
      while (ctx.typed < want) await ctx.key(txt[ctx.typed++]);
      if (ctx.typed >= txt.length && !ctx.sent) {
        ctx.sent = true;
        await ctx.click('#btn-send');
      }
    },
    atMark: [['send', 1.2, (ctx) => ctx.click('.m-hint.to-arena')]],
    stills: (m) => [
      { name: 'v4-phone-log', at: Math.max(0.8, (m.send ?? 2.2) - 0.3) },
      { name: 'v4-phone-arena', at: (m.send ?? 2.2) + 4.5 },
    ],
  },
  {
    name: 'v4-rainbow-rise',
    about: 'Combo climbs from MONO through every colour tier to RAINBOW MAX / FLOW STATE',
    query: '',
    size: DESK,
    skip: 1.4,
    seconds: 8.5,
    at: [[0.1, (ctx) => ctx.E(`(() => { const el = document.getElementById('input'); el.focus({ preventScroll: true }); return 1; })()`)]],
    each: async (ctx, t) => {
      if (t < RISE_FROM) return;
      ctx.typed = ctx.typed || 0;
      const want = Math.min(RISE_TEXT.length, Math.floor((t - RISE_FROM) * RISE_KEYS_PER_S));
      while (ctx.typed < want) await ctx.key(RISE_TEXT[ctx.typed++]);
      if (ctx.typed >= RISE_TEXT.length && !ctx.entered) {
        ctx.entered = true;
        await ctx.key('\n');
      }
    },
    stills: () => [
      { name: 'v4-rise-mid', at: 2.8 },
      { name: 'v4-rise-max', at: RISE_FROM + 410 / RISE_KEYS_PER_S },
    ],
  },
  {
    name: 'v4-rainbow-finale',
    about: 'RAINBOW MAX and GRAND JACKPOT for opening thumbnail pickup and end card backdrop',
    query: '?tier=6&finale=3',
    size: DESK,
    skip: 0.3,
    seconds: 5.5,
    stills: () => [{ name: 'v4-rainbow-finale', at: 3.4 }],
  },
  {
    name: 'v4-gm-hub',
    about: 'GameMaster hub: concrete login-form request, dispatching sessions, BOSS reading note, and live TODO panel',
    isolatedServer: true,
    setup: async (ctx) => {
      let gm = await ctx.req('GET', '/api/gm');
      if (!gm.session) gm = await ctx.req('POST', '/api/gm/start', { permission: 'edit' });
      const id = gm.session && gm.session.id;
      if (!id) throw new Error(`GameMaster did not start: ${JSON.stringify(gm).slice(0, 200)}`);
      const ja = ctx.lang !== 'en';
      const req1 = ja
        ? 'ログインフォームと入力チェックを実装して、テストと独立レビューまで頼む'
        : 'Build the login form & validation, then run tests and an independent review';
      const title1 = ja ? 'ログインフォーム実装' : 'Build login form UI';
      const title2 = ja ? '結合テスト・独立レビュー' : 'Run tests & review';
      const say2 = ja
        ? '実装と検証を 2 セッションに役割分担しました。結合テスト実行の承認待ちです。'
        : 'Split build and verification across 2 sessions. Waiting for test command approval.';
      const note2 = ja
        ? '結合テストコマンドのみ実行します。|リポジトリ外のファイルは変更しません。'
        : 'Runs the login test command only.|No files outside the repo are modified.';
      const then2 = ja
        ? '承認待ちコマンドの内容を確認し、所見をカードに追記しました。'
        : 'Inspected the pending command and added a reading note to the card.';
      const todoLater = ja
        ? '独立レビュー LGTM 後に main へマージ'
        : 'Merge to main after independent review LGTM';

      await ctx.req('POST', `/api/sessions/${id}/turn`, {
        content: `[gm-boss] title="${title2}" say="${say2}" note="${note2}" then="${then2}"`,
        display: { text: req1, info: { power: 0, mult: 1, lines: 1 } },
      });
      // Wait for child session to hit BOSS and GameMaster to wake and write its boss_note.
      for (let i = 0; i < 120; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        const hasPending = all.some((s) => s.gmBy && (s.pending || (s.pendings && s.pendings.length)));
        if (hasPending) break;
        await ctx.sleep(300);
      }
      // Give GameMaster's notice wake turn time to run boss_list -> boss_detail -> boss_note.
      await ctx.sleep(1500);
      for (let i = 0; i < 80; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        if (!all.some((s) => s.kind === 'gm' && s.running)) break;
        await ctx.sleep(300);
      }
      // Also create a clean parallel build session and a TODO item so GameMaster's tab strip & TODO are rich.
      await ctx.req('POST', `/api/sessions/${id}/turn`, {
        content: `[gm-create] title="${title1}"`,
        display: { text: ja ? 'フォーム UI 実装も並列で進めて' : 'Start the login form UI build in parallel too', info: { power: 0, mult: 1, lines: 1 } },
      });
      for (let i = 0; i < 120; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        const children = all.filter((s) => s.gmBy);
        if (children.length >= 2 && !all.some((s) => s.running)) break;
        await ctx.sleep(400);
      }
      await ctx.req('POST', `/api/sessions/${id}/turn`, {
        content: `[gm-todo-add] kind=later text="${todoLater}"`,
        display: { text: ja ? 'レビュー後のマージも TODO に入れておいて' : 'Add post-review merge to TODO', info: { power: 0, mult: 1, lines: 1 } },
      });
      for (let i = 0; i < 60; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        if (!all.some((s) => s.kind === 'gm' && s.running)) break;
        await ctx.sleep(300);
      }
      return { hash: id };
    },
    query: '?tier=4',
    size: DESK,
    skip: 2.2,
    mask: {
      ja: [
        ['npm run shot -- --phone', 'node scripts/test-login.js'],
        ["⚠ names the app's own data folder (sessions, settings): asked every time, except in FULL", ''],
        ['✓ done.', '✓ 監視中'],
        ['画像を見ました。', 'LoginForm.tsx 実装完了'],
      ],
      en: [
        ['npm run shot -- --phone', 'node scripts/test-login.js'],
        ["⚠ names the app's own data folder (sessions, settings): asked every time, except in FULL", ''],
        ['✓ done.', '✓ Watching'],
        ['画像を見ました。', 'LoginForm.tsx ready'],
      ],
    },
    // Hide mock raw quoted output in later turns while keeping Turn 1's clean say/then replies and all tool & BOSS cards!
    css: '.msg.ai:nth-of-type(n+4) .md { display: none !important; } .gmc-high, .gmc-risk-note { display: none !important; }',
    seconds: 9.0,
    at: [
      [0.2, (ctx) => ctx.E(`(() => { const tr = document.getElementById('transcript'); if (tr) tr.scrollTop = 0; return 1; })()`)],
      [4.2, (ctx) => ctx.E(`(() => { const tr = document.getElementById('transcript'); if (tr) tr.scrollTop = tr.scrollHeight; return 1; })()`)],
    ],
    stills: () => [
      { name: 'v4-gm-top', at: 1.5 },
      { name: 'v4-gm-boss-todo', at: 6.5 },
    ],
  },
  {
    name: 'v4-gm-result',
    about: 'GameMaster collects LOOT from completed login build session and opens verified summary card',
    isolatedServer: true,
    setup: async (ctx) => {
      let gm = await ctx.req('GET', '/api/gm');
      if (!gm.session) gm = await ctx.req('POST', '/api/gm/start', { permission: 'edit' });
      const id = gm.session && gm.session.id;
      if (!id) throw new Error(`GameMaster did not start: ${JSON.stringify(gm).slice(0, 200)}`);
      const shown = ctx.lang === 'en'
        ? 'Verify the login form build & tests and summarize the result'
        : 'ログイン機能の実装・テスト・独立レビューの結果をまとめて';
      const title = ctx.lang === 'en' ? 'Login build & verification' : 'ログイン実装・検証完了';
      await ctx.req('POST', `/api/sessions/${id}/turn`, {
        content: `[gm-create] title="${title}"`,
        display: { text: shown, info: { power: 0, mult: 1, lines: 1 } },
      });
      for (let i = 0; i < 120; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        if (all.some((s) => s.gmBy && s.lootDue && s.lootDue.amount > 0) && !all.some((s) => s.running)) return { hash: id };
        await ctx.sleep(400);
      }
      throw new Error('no LOOT came for v4-gm-result');
    },
    query: '?tier=4',
    size: DESK,
    skip: 2.5,
    mask: {
      ja: [['✓ done.', '✓ 監視中'], ['画像を見ました。', 'LoginForm.tsx 実装完了']],
      en: [['✓ done.', '✓ Watching'], ['画像を見ました。', 'LoginForm.tsx ready']],
    },
    css: '.msg.ai .md { display: none !important; }',
    seconds: 5.5,
    at: [[3.0, (ctx) => ctx.click('.gmc-loot-open')]],
    stills: () => [
      { name: 'v4-gm-loot-wait', at: 2.6 },
      { name: 'v4-gm-loot-open', at: 4.5 },
    ],
  },
];
