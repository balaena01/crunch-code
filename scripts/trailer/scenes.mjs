// The trailer's scenes (record.mjs). Each one opens the app on the test server and plays a fixed script on the
// recorder's clock, so every run gives the same frames.
//   query     the page's address after "/" (a dev switch: ?replay, ?raid=demo, ?hazard …)
//   size      CSS px and device pixel ratio; mobile: a phone (touch, an iPhone's user agent)
//   skip      seconds the page runs before the first frame is kept (its start-up)
//   seconds   how long is kept
//   at        [second, (ctx) => …]: what happens when (seconds from the first kept frame)
//   marks     name → a page expression (or { after: <mark>, expr }): the second of the first kept frame where it is
//             true (and, with after, that mark is set already); for cuts, stills and atMark
//   atMark    [[mark, seconds after it, (ctx) => …]]: what happens a time after a mark
//   each      async (ctx, t, fps): before every kept frame (ctx.key(ch) presses a key in the focused field)
//   cuts      (marks) → [{ name, from, to }]: parts of the take made into their own files (seconds)
//   stills    (marks) → [{ name, at }]: one picture each (PNG)
//   setup     async (ctx) → { hash }: work on the server before the page opens (GameMaster's LOOT)
//   css       style added to the page; mask: more [text, shown instead] (per language)
import { MOCK_NAME } from './content.mjs';

const DESK = { width: 1920, height: 1080, dpr: 1 };
const PHONE = { width: 390, height: 844, dpr: 3, mobile: true };
const SEND_WORDS = {
  ja: 'このリポジトリの構成を調べて\n改善ポイントを3つ挙げて\nワークフローで並列にレビューしてほしい！',
  en: 'Look at how this repo is laid out\nList 3 things to improve\nReview them in parallel with a workflow!',
};
// the prompt put in the box and sent at once (no typing: the screen stays black and white)
const sendNow = (lang) => (ctx) => ctx.E(`(() => { const el = document.getElementById('input'); el.value = ${JSON.stringify(SEND_WORDS[lang] || SEND_WORDS.ja)}; el.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btn-send').click(); return 1; })()`);
const busy = "document.body.classList.contains('busy')";
// a REPLAY page has no sessions from the server: its READY line is a system message in the LOG, and GameMaster's
// slot would look like the session that works. Both are hidden
const REPLAY_CSS = '.transcript .msg.sys { display: none !important; } .gmaster-tab { display: none !important; }';
// …and its model is called "replay" (main.js): shown by the mock's name (content.mjs MOCK_NAME), not a real product's
const REPLAY_MASK = { ja: [['replay', MOCK_NAME]], en: [['replay', MOCK_NAME]] };
// the rising shot: one long line of code typed fast, so the COMBO passes 10 / 25 / 50 / 100 / 200 / 400 (every colour
// stage up to RAINBOW MAX) in one chain, then Enter
const RISE_TEXT = 'for (const turn of turns) { combo += 1; mult *= 1.01; crunch(turn); } '.repeat(7).slice(0, 440);
const RISE_FROM = 0.4;
const RISE_KEYS_PER_S = 62;
const bossOpen = "!!document.querySelector('#encounter:not([hidden])')";
// the parts of the screen the edit's camera moves to (record.mjs writes their boxes next to each video)
export const RECTS = {
  arena: '.arena-wrap',
  combo: '#combo-box',
  kujira: '#kujira',
  cr: '.hud-dopa',
  level: '.hud-level',
  log: '#transcript',
  quest: '#quest',
  input: '#input',
  send: '#btn-send',
  boss: '#encounter:not([hidden])',
  party: '#party:not([hidden])',
  shop: '#shop:not([hidden]) > div',
  buy: '#shop:not([hidden]) .up[data-id="tap"] .up-buy',
};
// the SHOP scene holds Tap Power's buy button (no top level: it never stops at MAX)
const SHOP_BUY = '#shop .up[data-id="tap"] .up-buy';
// the SHOP scene's Cr: given to the server's record before the page opens (the progress API's "earn", as a page
// reports the Cr it made; one amount is never more than the server takes at a time, so it asks a few times)
async function giveCr(ctx, want) {
  let n = 0;
  for (let i = 0; i < 40; i++) {
    const r = await ctx.req('POST', '/api/progress/ops', { device: 'trailershop', ops: [{ n: ++n, kind: 'earn', amount: 1e15 }] });
    const have = r && r.progress ? Number(r.progress.dopa) : 0;
    if (have >= want) return have;
  }
  throw new Error('the SHOP scene got no Cr');
}
// DEMO has no button on the screen: the dev switch ?demo=<ms> starts it that many ms after the page opens. The page's
// clock starts at 0 when it opens and `skip` seconds pass before the first kept frame, so DEMO starts `at` seconds
// into the take
const demoAt = (skip, at) => `demo=${Math.round((skip + at) * 1000)}`;

export const SCENES = [
  {
    name: '01-thinking',
    about: 'a prompt sent, the model reads and thinks (spinner, THINKING) on the black-and-white screen',
    query: '?replay',
    size: DESK,
    skip: 1.5,
    seconds: 7,
    css: REPLAY_CSS,
    mask: REPLAY_MASK,
    at: [[0.2, (ctx) => sendNow(ctx.lang)(ctx)]],
    stills: () => [{ name: '01-thinking', at: 3.2 }],
  },
  {
    name: 'take-demo',
    about: 'one take: DEMO types (COMBO), SEND (the drill), tools and the workflow on the ARENA, the SHELL DRAGON BOSS and PARRY, the answer with a table and a formula',
    query: `?replay&${demoAt(1.5, 0.3)}`,
    size: DESK,
    skip: 1.5,
    // (the answer ends about 38 s after SEND: SEND comes at about 5 s in Japanese, 10 s in English, whose DEMO text is
    // twice as long)
    seconds: 52,
    css: REPLAY_CSS,
    mask: REPLAY_MASK,
    marks: { send: busy, boss: bossOpen, end: { after: 'send', expr: `!${busy}` } },
    cuts: (m) => [
      { name: '02-typing-send', from: 0, to: (m.send ?? 9) + 3.5 },
      { name: '03-arena-cards', from: (m.send ?? 9) + 3.5, to: (m.boss ?? (m.send ?? 9) + 18) - 0.5 },
      { name: '04a-take-boss-parry', from: (m.boss ?? 27) - 1, to: (m.boss ?? 27) + 4.5 },
      { name: '06b-answer-table-maths', from: (m.end ?? 40) - 7, to: Math.min(52, (m.end ?? 40) + 2) },
    ],
    stills: (m) => [
      { name: '02-typing-send', at: (m.send ?? 9) + 0.4 },
      { name: '03-arena-cards', at: (m.send ?? 9) + 11 },
      { name: '04a-take-boss-parry', at: (m.boss ?? 27) + 0.6 },
      { name: '06b-answer-table-maths', at: Math.min(51.5, (m.end ?? 40) + 1) },
    ],
  },
  {
    name: '04-boss-tension-parry',
    about: 'the SHELL DRAGON BOSS comes (a command waits for you) and is held for 4 s, then PARRY',
    // (from here on the trailer's colours have risen: 256 colours, then full colour)
    query: '?boss=cmd&tier=3',
    size: DESK,
    skip: 1.0,
    seconds: 10,
    mask: {
      ja: [['(cwd: dev - nothing runs)', '(cwd: ~/projects/crunch-demo)']],
      en: [['(cwd: dev - nothing runs)', '(cwd: ~/projects/crunch-demo)']],
    },
    marks: { boss: bossOpen },
    atMark: [['boss', 4.0, (ctx) => ctx.click('#enc-allow')]],
    stills: (m) => [{ name: '04-boss', at: (m.boss ?? 0.5) + 1.5 }, { name: '04-parry', at: (m.boss ?? 0.5) + 4.4 }],
  },
  {
    name: '04b-prohibition',
    about: 'a prohibition hit: the warning with its siren and yellow-and-black stripes',
    query: '?hazard&tier=3',
    size: DESK,
    skip: 1.2,
    seconds: 7,
    mask: { ja: [['Do not use git add -A. Name the files one by one.', 'git add -A は使わない。ファイルは 1 つずつ指定する。'], ['I will stage everything and commit.', '全部まとめてステージして、コミットします。']] },
    stills: () => [{ name: '04b-prohibition', at: 2.5 }],
  },
  {
    name: '05a-party-raid',
    about: 'PARTY SELECT, then the RAID: workers side by side, their BOSSes, review and MERGE',
    // (a REPLAY turn's screen colour is its own battle's: tier does not colour it)
    query: '?raid=demo',
    size: DESK,
    skip: 0.4,
    seconds: 41,
    css: REPLAY_CSS,
    // the mock model's card in HEROES has a MOCK badge
    // (the longer "MOCK AGENT" first: masks apply in order)
    mask: { ja: [...REPLAY_MASK.ja, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()]], en: [...REPLAY_MASK.en, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()]] },
    stills: () => [{ name: '05a-party-select', at: 7 }, { name: '05a-raid', at: 20 }],
  },
  {
    name: '05c-party-raid-demo',
    about: 'PARTY SELECT and the RAID in colour: DEMO types first, so the RAID starts with the colour stage its typing reached',
    query: '?raid=demo&demo',
    size: DESK,
    skip: 0.4,
    // (PARTY SELECT about 10.5 s in (Japanese; English types longer first), then the RAID's workers; the edit uses up
    // to 17.4 s after it)
    seconds: 36,
    css: REPLAY_CSS,
    mask: { ja: [...REPLAY_MASK.ja, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()]], en: [...REPLAY_MASK.en, ['MOCK AGENT', MOCK_NAME], ['MOCK', MOCK_NAME.toUpperCase()]] },
    marks: { send: busy, party: "!!document.querySelector('#party:not([hidden])')" },
    stills: (m) => [{ name: '05c-party-select', at: (m.party ?? 12) + 1.5 }, { name: '05c-raid', at: (m.party ?? 12) + 12 }],
  },
  {
    name: '05b-gm-loot',
    about: "GameMaster's chat: a session it made ended while nobody watched; its LOOT card is opened (runs last: its new session would show in the other scenes)",
    last: true,
    setup: async (ctx) => {
      let gm = await ctx.req('GET', '/api/gm');
      if (!gm.session) gm = await ctx.req('POST', '/api/gm/start', { permission: 'edit' });
      const id = gm.session && gm.session.id;
      if (!id) throw new Error(`GameMaster did not start: ${JSON.stringify(gm).slice(0, 200)}`);
      const shown = ctx.lang === 'en' ? 'Hand the login page fix to a new session' : 'ログイン画面の直しを、新しいセッションに任せて';
      const title = ctx.lang === 'en' ? 'Login page fix' : 'ログイン画面の直し';
      await ctx.req('POST', `/api/sessions/${id}/turn`, { content: `[gm-create] title="${title}"`, display: { text: shown, info: { power: 0, mult: 1, lines: 0 } } });
      // the child's turn ends with no page watching it: its loot waits (meta.lootDue)
      for (let i = 0; i < 120; i++) {
        const all = (await ctx.req('GET', '/api/sessions')).sessions || [];
        if (all.some((s) => s.gmBy && s.lootDue && s.lootDue.amount > 0) && !all.some((s) => s.running)) return { hash: id };
        await ctx.sleep(500);
      }
      throw new Error('no LOOT came');
    },
    query: '?tier=4',
    size: DESK,
    skip: 2.5,
    // GameMaster's own answer quotes its tool results (the mock's test text): only the tools it used are shown
    css: '.msg.ai .md { display: none !important; }',
    seconds: 9,
    // (the first 2–3 s: the page joins GameMaster's turn, its LOOT and LV UP play; then the card is opened)
    at: [[3.2, (ctx) => ctx.click('.gmc-loot-open')]],
    stills: () => [{ name: '05b-gm-loot', at: 2.9 }, { name: '05b-gm-loot-open', at: 4.3 }],
  },
  {
    name: 'shop-hold',
    about: 'the SHOP: a buy button held down buys faster and faster, its note climbs and "+n LV" counts up (runs last: it gives the server\'s record Cr)',
    last: true,
    setup: async (ctx) => {
      await giveCr(ctx, 1e16);
      return {};
    },
    query: '?shop&tier=4',
    size: DESK,
    skip: 1.5,
    seconds: 8,
    // held with the keyboard (Space on the focused button holds it like a finger): a held mouse button stopped after
    // one purchase at --scale 2 (the browser moved its idea of the pointer off the button)
    at: [
      [0.8, async (ctx) => (await ctx.E(`(() => { const b = document.querySelector(${JSON.stringify(SHOP_BUY)}); if (!b) return false; b.focus({ preventScroll: true }); return true; })()`)) && ctx.keyDown(' ')],
      [6.0, (ctx) => ctx.keyUp(' ')],
    ],
    stills: () => [{ name: 'shop-hold', at: 4.5 }],
  },
  {
    name: '06a-phone',
    about: 'a phone: DEMO types on the LOG page, SEND, then the ARENA page',
    query: `?replay&${demoAt(1.5, 0.3)}`,
    size: PHONE,
    skip: 1.5,
    seconds: 22,
    css: REPLAY_CSS,
    mask: REPLAY_MASK,
    marks: { send: busy },
    atMark: [['send', 1.6, (ctx) => ctx.click('.m-hint.to-arena')]],
    stills: (m) => [{ name: '06a-phone-log', at: Math.max(1, (m.send ?? 9) - 1) }, { name: '06a-phone-arena', at: (m.send ?? 9) + 5 }],
  },
  {
    name: '06c-models',
    about: "the model menu: the agents' names",
    // (?modelmenu did not open it on the recorder's clock: the chip is pressed instead)
    query: '?tier=4',
    size: DESK,
    skip: 1.5,
    seconds: 6,
    at: [[0.5, (ctx) => ctx.click('#btn-model')]],
    // only the agents Crunch Code supports in full: not the mock (the "for testing" group, last), not the API models
    // without a key (DeepSeek), not the trial agents (Antigravity's own group and the rest); the groups by their key
    // (web/js/model-list.js); the fake CLIs' model ids by neutral names
    css: '.mm-list .ml-head:is([data-group="test"], [data-group="api"], [data-group="trial"], [data-group="antigravity"]), .mm-list .ml-head[data-group="test"] ~ .mm-row, .mm-row:disabled, .mm-row:has(.mb-trial) { display: none !important; }',
    // (this is the app's own menu: its Codex rows keep Codex's names, not the mock's; these come before the rest)
    mask: {
      ja: [['Fake Codex Mini', 'Codex Mini'], ['Fake Codex', 'Codex'], ['fake-codex-mini', 'codex-mini'], ['fake-codex', 'codex'], ['grok-fake-mini', 'grok-mini'], ['grok-fake-1', 'grok-code']],
      en: [['Fake Codex Mini', 'Codex Mini'], ['Fake Codex', 'Codex'], ['fake-codex-mini', 'codex-mini'], ['fake-codex', 'codex'], ['grok-fake-mini', 'grok-mini'], ['grok-fake-1', 'grok-code']],
    },
    stills: () => [{ name: '06c-models', at: 2 }],
  },
  {
    name: '06d-setup',
    about: 'the first-run SETUP',
    query: '?setup&tier=4',
    size: DESK,
    skip: 1,
    seconds: 6,
    stills: () => [{ name: '06d-setup', at: 2 }],
  },
  {
    name: '07a-rainbow-hyperfocus',
    about: 'RAINBOW MAX and the biggest celebration (HYPERFOCUS)',
    query: '?tier=6&celebrate=5',
    size: DESK,
    skip: 0.2,
    seconds: 7,
    // the dev switch's sub line
    mask: { ja: [['LEVEL 5 PREVIEW', 'RAINBOW MAX']], en: [['LEVEL 5 PREVIEW', 'RAINBOW MAX']] },
    stills: () => [{ name: '07a-rainbow-hyperfocus', at: 1.5 }],
  },
  {
    name: '07b-rainbow-jackpot',
    about: 'RAINBOW MAX and the GRAND JACKPOT payout',
    query: '?tier=6&finale=3',
    size: DESK,
    skip: 0.3,
    seconds: 9,
    stills: () => [{ name: '07b-rainbow-jackpot', at: 3.5 }],
  },
  {
    name: '07c-rainbow-rise',
    about: 'the colours rise: one fast chain of typing goes from black and white through every stage to RAINBOW MAX, then Enter pays it out',
    query: '',
    size: DESK,
    skip: 1.5,
    seconds: 12,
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
    stills: () => [{ name: '07c-rise-16', at: 2.0 }, { name: '07c-rise-max', at: RISE_FROM + 410 / RISE_KEYS_PER_S }],
  },
  {
    name: 'tap-coins',
    about: 'the idle ARENA: a TAP rush, nine taps a second; the coins fly to the ◆ of the Cr counter',
    query: '?tier=4',
    size: DESK,
    skip: 1.5,
    seconds: 7,
    // a tap every 7 frames (60 fps), at a fixed list of places in the arena's lower half
    each: async (ctx, t, fps) => {
      const f = Math.round(t * fps);
      if (t < 0.3 || t > 6.2 || f % 7) return;
      const k = f / 7;
      await ctx.tap(await ctx.point('#arena', 0.3 + ((k * 0.37) % 0.4), 0.45 + ((k * 0.29) % 0.35)));
    },
    stills: () => [{ name: 'tap-coins', at: 3.5 }],
  },
  {
    name: '08-logo',
    about: 'the end: the logo on an empty session and くじら next to the input, in full colour',
    query: '?tier=4',
    size: DESK,
    skip: 1.5,
    seconds: 6,
    keepWelcome: true,
    stills: () => [{ name: '08-logo', at: 3 }],
  },
];
