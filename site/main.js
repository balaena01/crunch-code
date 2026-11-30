// Crunch Code — the site plays like a session. Typing in the arena charges a combo; the page starts black and
// white and earns its colour (the app's seven stages); scrolling into each section unlocks the next stage too,
// so a reader who never types still sees the whole ladder. Sound is a switch (off until you turn it on).
(() => {
  'use strict';
  const ICONS = {"skull":["................","................","................",".....######.....","....#......#....","...#........#...","...#.##..##.#...","...#.##..##.#...","...#........#...","....#..##..#....",".....#....#.....",".....#.##.#.....",".....######.....","................","................","................"],"sword":["................",".......##.......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","...##########...","...##########...",".......##.......",".......##.......","......####......","................","................"],"shield":["................","................","...##########...","...#........#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#..++++..#...","....#.++++.#....",".....#.++.#.....","......#..#......",".......##.......","................","................","................"],"merge":["................","................","...##......##...","...##......##...","...##......##...","....##....##....",".....##..##.....","......####......",".......##.......",".......##.......",".......##.......",".......##.......",".......##.......","................","................","................"],"crown":["................","................","................","..#....##....#..","..##..####..##..","..###.####.###..","..############..","..############..","..############..","................","..############..","................","................","................","................","................"],"bag":["................",".....######.....","....#......#....","....#......#....","..############..","..#++++++++++#..","..#++++++++++#..","..############..","..#..........#..","..#...####...#..","..#...#..#...#..","..#...####...#..","..#..........#..","..############..","................","................"],"octo":["................",".....######.....","....#++++++#....","...#++++++++#...","...#+#++++#+#...","...#++++++++#...","...#++++++++#...","....########....","...#.#.##.#.#...","..#..#.##.#..#..","..#.#..##..#.#..","...#..#..#..#...","......#..#......","................","................","................"],"fire":["................",".......#........","......##........","......###.......",".....####...#...","....#####..##...","....######.##...","...##########...","...####++####...","..####++++####..","..###++++++###..","..###++++++###..","...##++++++##...","....###++###....","......####......","................"],"scales":["................","................",".......##.......","..############..","..#....##....#..",".#.#...##...#.#.","#...#..##..#...#","#####..##..#####",".......##.......",".......##.......",".......##.......",".....######.....","................","................","................","................"],"check":["................","................","................","................",".............##.","............###.","...........###..",".##.......###...",".###.....###....","..###...###.....","...###.###......","....#####.......",".....###........","................","................","................"],"lock":["................","................","......####......",".....#....#.....",".....#....#.....",".....#....#.....","...##########...","...#++++++++#...","...#+++##+++#...","...#+++##+++#...","...#++++#+++#...","...#++++++++#...","...##########...","................","................","................"],"keyboard":["................","................","................",".##############.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#..########..#.",".#............#.",".##############.","................","................","................","................"],"bell":["................","................",".......##.......",".....######.....","....#......#....","....#......#....","....#......#....","...#........#...","...#........#...","..#..........#..","..############..",".......##.......","................","................","................","................"],"scroll":["................","................","..###########...",".#...........#..","..###########...","...#.......#....","...#.#####.#....","...#.......#....","...#.#####.#....","...#.......#....","...#.####..#....","..###########...",".#...........#..","..###########...","................","................"],"spark":["................",".......#........",".......#........","......###.......","...#########....","......###.......",".......#........",".......#.....#..","............###.",".............#..","...#............","..###...........","...#............","................","................","................"],"chest":["................","................","...##########...","..#++++++++++#..","..#++++++++++#..","..############..","..#....##....#..","..#...####...#..","..#....##....#..","..#..........#..","..#..........#..","..############..","................","................","................","................"],"eye":["................","................","................","................",".....######.....","...##......##...","..#....##....#..",".#....####....#.",".#....####....#.","..#....##....#..","...##......##...",".....######.....","................","................","................","................"],"mic":["................","......####......",".....#....#.....",".....#.++.#.....",".....#.++.#.....",".....#.++.#.....","...#.#....#.#...","...#..####..#...","....#......#....",".....######.....",".......##.......",".......##.......",".....######.....","................","................","................"],"flow":["................","................","..######........","..#....#........","..######........",".....#..........",".....#..........",".....#####......",".........#......",".......######...",".......#....#...",".......######...","................","................","................","................"],"star":["................","................",".......##.......","......####......","......####......",".##############.","..############..","...##########...","....########....","....########....","...####..####...","...###....###...","..##........##..","................","................","................"],"chip":["................","....#.#..#.#....","....#.#..#.#....","..############..","..#..........#..","###.########.###","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","###.########.###","..#..........#..","..############..","....#.#..#.#....","....#.#..#.#....","................"],"globe":["................","................",".....######.....","...##..##..##...","..#...#..#...#..","..############..",".#....#..#....#.",".#....#..#....#.",".#....#..#....#.","..############..","..#...#..#...#..","...##..##..##...",".....######.....","................","................","................"],"box":["................","................",".##############.",".#............#.",".##############.","..#..........#..","..#...####...#..","..#..........#..","..#..........#..","..#..........#..","..#..........#..","..############..","................","................","................","................"],"rocket":["................",".......##.......","......####......",".....##..##.....",".....#.##.#.....",".....#.##.#.....",".....#....#.....","....##....##....","...###....###...","...#.######.#...","......#..#......",".....#.##.#.....","................","................","................","................"],"hammer":["................",".....#..........","....###.........","...#####........","..#######.......","...#######......","....#####.#.....",".....###.###....","......#...###...","...........###..","............###.",".............##.","................","................","................","................"],"pencil":["................","............##..","...........#..#.","..........#..#..",".........#++#...","........#++#....",".......#++#.....","......#++#......",".....#++#.......","....#++#........","...#++#.........","..##.#..........","..###...........","..##............","................","................"],"search":["................","................","....####........","...#....#.......","..#......#......","..#......#......","..#......#......","..#......#......","...#....#.......","....####.##.....",".........###....","..........###...","...........###..","............##..","................","................"],"bolt":["................","................",".......#####....","......#####.....",".....#####......","....#####.......","...##########...","......#####.....",".....#####......","....#####.......","...####.........","..###...........","..#.............","................","................","................"],"flag":["................","................","..##............","..###########...","..##++++++++....","..##+++++++.....","..##++++++++....","..###########...","..##............","..##............","..##............","..##............","..##............","..##............","................","................"],"orb":["................","................",".....######.....","....#......#....","...#..##....#...","...#.#......#...","...#........#...","...#........#...","....#......#....",".....######.....","....########....","...##########...","................","................","................","................"],"cross":["................","................","................","..##........##..","..###......###..","...###....###...","....###..###....",".....######.....","......####......",".....######.....","....###..###....","...###....###...","..###......###..","..##........##..","................","................"],"timer":["................","......####......",".......##.......",".....######.....","....#......#....","...#...#....#...","...#...#....#...","...#...###..#...","...#........#...","...#........#...","....#......#....",".....######.....","................","................","................","................"]};
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get(k) {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch {
        /* private mode: no memory, still works */
      }
    },
  };
  const css = (name) => getComputedStyle(root).getPropertyValue(name).trim() || '#f1f1ea';

  // ── pixel icons (the app's own 16×16 set) ─────────────────────────────
  function iconSVG(name) {
    const rows = ICONS[name];
    if (!rows) return '';
    let rects = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch !== '#' && ch !== '+') continue;
        let w = 1;
        while (row[x + w] === ch) w++;
        rects += `<rect x="${x}" y="${y}" width="${w}" height="1"${ch === '+' ? ' opacity=".45"' : ''}/>`;
        x += w - 1;
      }
    });
    return `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${rects}</svg>`;
  }
  $$('.px[data-icon]').forEach((el) => (el.innerHTML = iconSVG(el.dataset.icon)));

  // ── words ─────────────────────────────────────────────────────────────
  const STAGES = {
    en: ['MONO', '4 COLORS', '16 COLORS', '256 COLORS', 'FULL COLOR', 'RAINBOW', 'RAINBOW MAX'],
    ja: ['白黒', '4色', '16色', '256色', 'フルカラー', '虹', '虹MAX'],
  };
  const JA = {
    skip: '本文へ',
    'nav.boss': 'ボス戦',
    'nav.raid': 'レイド',
    'nav.kernel': 'カーネル',
    'nav.faq': 'FAQ',
    'nav.get': '入手',
    'sound.off': '音 OFF',
    'sound.on': '音 ON',
    'hud.screen': '画面',
    'hero.kicker': 'AI コーディングのハーネス · Windows / macOS / Linux · 依存ゼロ',
    'hero.h1a': '打つほど、',
    'hero.h1b': 'COMBO。',
    'hero.lede': 'Crunch Code は、AI コーディングエージェントとの作業をゲームにするハーネス。打つほど COMBO がたまり、危ないコマンドはボス戦に、並列の作業はレイドになる。画面は白黒から始まって、COMBO で色鮮やかになっていく。',
    'cta.get': 'Crunch Code を入手',
    'cta.tour': '遊び方を見る',
    'play.note': '打って溜める',
    'play.ph': 'ここに打ち込め。打つほど COMBO。',
    'agents.k': 'いつも使っているエージェントを、そのまま動かせる',
    'agents.more': '対応するエージェントは順次追加予定。',
    'nav.log': '更新履歴',
    'rp.note': '本物の記録 · CODEX + CLAUDE CODE · カーネル強制モード',
    'rp.cap': '本物の RAID の記録。Codex と Claude Code が1つのパーティーで、それぞれ自分の git worktree で作業した様子を、速めて再生しています。',
    'cl.h': '更新履歴',
    'cl.p': 'Crunch Code に入った新しいものを、新しい順に。',
    'agents.api': 'OpenAI 互換の API',
    'boss.h': '危ない操作の前には、ボスが出てくる。',
    'boss.p1': 'エージェントがコマンドを実行したり、ファイルを書いたりしようとすると、SHELL DRAGON や CODE GOLEM、RELIC WARDEN といったボスが現れる。',
    'boss.p2': 'PARRY で許可、DODGE で拒否、ALWAYS ならこの先は聞かずに通す。時間制限はないので、ゆっくり決めていい。',
    'boss.t1': '毎回聞く・編集は自動・フルアクセス・読むだけ。どこでボスを出すかを選べる',
    'boss.t2': 'ボスが出たら、スマホに通知が届く',
    'boss.real': '本物の記録で、コマンドを断った回を見る ↓',
    'rp.ep1': 'EPISODE 1 · 全員合格',
    'rp.ep2': 'EPISODE 2 · BOSS で断った回',
    'boss.need': '承認が必要です',
    'boss.allow': '許可 · Enter',
    'boss.always': '常に許可',
    'boss.deny': '拒否 · Esc',
    'raid.h': '指示を1つ出すと、パーティーで手分けして進める。',
    'raid.p1': 'PARTY をオンにすると、指示がタスクに分かれる。Claude Code・Codex・自前のモデルが、それぞれ自分の git worktree で、同時に進める。レビュー役が判定して、合格したものだけをマージする。',
    'raid.m1': '計画も割り当ても自動で、すぐ始まる',
    'raid.m2': '計画は自動。ヒーローはあなたがスロットへ',
    'raid.m3': 'タスクもヒーローも、全部自分で選ぶ',
    'raid.ranks': 'モデルは、タスクの種類ごとにランクを稼ぐ:',
    'equip.h': 'AI に装備を持たせられる。',
    'equip.p1': '拡張は「装備」。GitHub のような MCP サーバーを、AI が道具として使える。装備には重さ（1ターンあたりのトークン）が出るので、何を背負っているかが分かる。道具は使うときだけ読み込む。',
    'equip.p2': '装備はアプリの外で動き、使うたびにボス RELIC WARDEN が出る。',
    'equip.ro': '読むだけ',
    'equip.any': 'どんな MCP サーバーの設定でも',
    'equip.share': '.crunch-equipment.json で配れる',
    'equip.party': 'PARTY でも使える',
    'kernel.h': 'ルールは口約束じゃなく、証明してある。',
    'kernel.p1': 'レイドの下では、Lean 4 で書いて証明した小さなカーネルが動いている。役目は管理ではなく審判で、だれが何をするかは決めず、ルール違反の手だけを断る。',
    'kernel.s': '同じ場所に2人で書かない。古い結果は受け付けない',
    'kernel.d': 'だれも、輪になって待たない',
    'kernel.p': 'いつでも、どれかのタスクが本当に進める',
    'kernel.c': '関係ない作業は同時に、どの順でも同じ結果',
    'kernel.note': 'Windows・macOS・Linux 用のビルド済みを、証明したソースと1バイトずつ照合。Lean は要らない。',
    'phone.h': 'スマホからでもレイドを進められる。',
    'phone.p1': '自分の Tailscale でスマホから開ける。ボスが出たら通知が来て、ソファから答えられる。音声入力も使える。',
    'phone.p2': 'サーバーは localhost のまま。インターネットに出るのは、選んだ AI とのやり取りだけ。',
    'more.h': 'ほかにも、遊べる仕掛けがいろいろある。',
    'more.combo': '打つほど COMBO。成功が続くと STREAK と倍率が乗る。',
    'more.color': '白黒から虹まで7段階。COMBO を重ねるほど色鮮やかになる。',
    'more.shop': '使ったトークンが Cr になって、強化に使える。遊んでいるうちに、本物の仕事が進む。',
    'more.kujiraH': '夜汐くじら',
    'more.kujira': '大事な場面でカットインしてくれるマスコット。自分のキャラも作れる。',
    'more.grim': 'AI が読むもの（system prompt・AGENTS.md・環境）を、そのまま見られる。',
    'more.sess': 'たくさんのセッションを並べて使える。フォルダ・モデル・状態がひと目で分かる。',
    'more.voiceH': '声・ファイル',
    'more.voice': '打つ代わりに話す。ファイルも画像も、そのまま放り込める。',
    'more.lang': 'アプリは全部2言語。AI もあなたの言葉で答える。',
    'faq.h': 'よくある質問',
    'faq.q1': '無料？',
    'faq.a1': 'はい。Crunch Code はオープンソースで、リポジトリはもうすぐ公開。払うのは、使う AI の分だけ。',
    'faq.q2': '何が要る？',
    'faq.a2': 'Node.js 16.17 以上とブラウザ。npm install は要らない（依存ゼロ）。',
    'faq.q3': 'どのエージェントやモデルが使える？',
    'faq.a3': 'Claude Code・Codex・Gemini CLI・Grok Build（それぞれのログインのまま）と、OpenAI 互換の API（Ollama・OpenRouter など）。',
    'faq.q4': 'コードは外に出る？',
    'faq.a4': '出るのは、選んだ AI へだけ。サーバーは localhost で待ち受け、スマホからは自分の Tailscale 経由。API キーは書き込み専用。',
    'faq.q5': 'カーネルのために Lean は要る？',
    'faq.a5': '要らない。ビルド済みのカーネルを GitHub Release から取ってきて、ハッシュを確かめてから動かす。カーネルがなくても、これから作る Swarm モード以外は全部動く。',
    'faq.q6': 'うるさい？',
    'faq.a6': 'ザクザク鳴るけど、音はスイッチで切り替えられる（このページと同じ）。',
    'get.soon': 'オープンソース · もうすぐ公開',
    'get.h': '3行打てば、すぐに始められる。',
    'get.copy': 'コピー',
    'get.copied': 'コピーした ✓',
    'get.note': 'ブラウザで開く。API キーがまだなくても、デモ用の AI で動きを試せる。',
    'foot.l': 'AI コーディングエージェントを、ゲームみたいに使えるハーネス。Windows・macOS・Linux で動く。',
    'foot.mascot': 'マスコット: 夜汐くじら',
    'foot.dev': '開発',
  };
  const EN = { 'sound.on': 'SOUND ON', 'get.copied': 'COPIED ✓' };
  $$('[data-i18n]').forEach((el) => {
    if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.textContent;
  });
  $$('[data-i18n-attr]').forEach((el) => {
    const [attr, key] = el.dataset.i18nAttr.split(':');
    EN[key] = el.getAttribute(attr);
  });
  const onLang = [];
  let lang = store.get('lang') || ((navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en');
  const tr = (key) => (lang === 'ja' && JA[key]) || EN[key] || key;

  function applyLang() {
    root.lang = lang;
    $$('[data-i18n]').forEach((el) => (el.textContent = tr(el.dataset.i18n)));
    $$('[data-i18n-attr]').forEach((el) => {
      const [attr, key] = el.dataset.i18nAttr.split(':');
      el.setAttribute(attr, tr(key));
    });
    $$('#ladder li').forEach((li) => (li.textContent = STAGES[lang][+li.dataset.t]));
    $('#lang').innerHTML = lang === 'ja' ? '<b>JA</b>&nbsp;/ EN' : 'JA /&nbsp;<b>EN</b>';
    if (!root.hasAttribute('data-page')) document.title = lang === 'ja' ? 'Crunch Code — 打つほど、COMBO。' : 'Crunch Code — code like a combo';
    showStage();
    onLang.forEach((fn) => fn());
  }

  // ── sound (synthesised, off until switched on) ────────────────────────
  let ac = null;
  let master = null;
  let soundOn = store.get('sound') === 'on';
  function audio() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.5;
      master.connect(ac.destination);
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function tone({ f = 440, f2 = null, type = 'square', dur = 0.06, vol = 0.05, t = 0 }) {
    const a = audio();
    if (!a) return;
    const t0 = a.currentTime + t;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(master);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }
  let noiseBuf = null;
  function noise({ dur = 0.03, vol = 0.06, f = 2400, q = 2, t = 0, sweep = null }) {
    const a = audio();
    if (!a) return;
    if (!noiseBuf) {
      noiseBuf = a.createBuffer(1, a.sampleRate * 0.5, a.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const t0 = a.currentTime + t;
    const s = a.createBufferSource();
    s.buffer = noiseBuf;
    const bp = a.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(f, t0);
    if (sweep) bp.frequency.exponentialRampToValueAtTime(sweep, t0 + dur);
    bp.Q.value = q;
    const g = a.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(bp).connect(g).connect(master);
    s.start(t0);
    s.stop(t0 + dur + 0.02);
  }
  const sfx = {
    key(c) {
      if (!soundOn) return;
      noise({ dur: 0.028, vol: 0.09, f: 1600 + Math.random() * 900, q: 1.4 });
      tone({ f: 260 + Math.min(c, 80) * 9, f2: 200 + Math.min(c, 80) * 7, dur: 0.04, vol: 0.022 });
    },
    // money must jangle: a burst of bright pings, slightly detuned, overlapping
    coins(n = 6) {
      if (!soundOn) return;
      for (let i = 0; i < n; i++) {
        const f = 1900 + Math.random() * 1100;
        const t = i * 0.042 + Math.random() * 0.02;
        tone({ f, f2: f * 1.18, type: 'triangle', dur: 0.09, vol: 0.03, t });
        tone({ f: f * 2.71, type: 'sine', dur: 0.06, vol: 0.012, t });
      }
    },
    colorUp(t) {
      if (!soundOn) return;
      const base = 392 * Math.pow(2, t / 12);
      [0, 4, 7, 12, 16].forEach((s, i) => tone({ f: base * Math.pow(2, s / 12), type: 'square', dur: 0.16, vol: 0.035, t: i * 0.055 }));
      noise({ dur: 0.5, vol: 0.05, f: 600, sweep: 6000, q: 0.8 });
      this.coins(8);
    },
    boss() {
      if (!soundOn) return;
      tone({ f: 82, f2: 61, type: 'sawtooth', dur: 0.5, vol: 0.05 });
      noise({ dur: 0.35, vol: 0.04, f: 300, q: 1 });
    },
    parry() {
      if (!soundOn) return;
      noise({ dur: 0.12, vol: 0.14, f: 3200, q: 0.9 });
      tone({ f: 1400, f2: 300, dur: 0.14, vol: 0.05 });
      this.coins(5);
    },
    dodge() {
      if (!soundOn) return;
      noise({ dur: 0.28, vol: 0.07, f: 400, sweep: 3200, q: 1.2 });
    },
    stamp() {
      if (!soundOn) return;
      tone({ f: 120, f2: 60, type: 'square', dur: 0.12, vol: 0.06 });
      noise({ dur: 0.08, vol: 0.1, f: 900, q: 1 });
    },
    chime() {
      [880, 1320].forEach((f, i) => tone({ f, type: 'triangle', dur: 0.12, vol: 0.04, t: i * 0.07 }));
    },
  };
  const soundBtn = $('#sound');
  function showSound() {
    soundBtn.setAttribute('aria-pressed', String(soundOn));
    const span = $('span', soundBtn);
    span.dataset.i18n = soundOn ? 'sound.on' : 'sound.off';
    span.textContent = tr(span.dataset.i18n);
  }
  soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    store.set('sound', soundOn ? 'on' : 'off');
    showSound();
    if (soundOn) sfx.chime();
  });

  // ── particles ─────────────────────────────────────────────────────────
  const fx = $('#fx');
  const g = fx.getContext('2d');
  let parts = [];
  function sizeFx() {
    const d = Math.min(2, window.devicePixelRatio || 1);
    fx.width = innerWidth * d;
    fx.height = innerHeight * d;
    g.setTransform(d, 0, 0, d, 0, 0);
  }
  sizeFx();
  addEventListener('resize', sizeFx);
  function spawn(x, y, n, { colors, speed = 220, grav = 600, life = 0.8, size = 3, kind = 'px', up = 0.6 } = {}) {
    if (reduce) n = Math.min(n, 4);
    const cs = colors || [css('--acc'), css('--ink')];
    for (let i = 0; i < n && parts.length < 420; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * up, life, max: life, size: size * (0.7 + Math.random() * 0.6), c: cs[i % cs.length], kind, spin: Math.random() * 6, grav });
    }
  }
  function rain(n) {
    const gold = css('--gold');
    for (let i = 0; i < n && parts.length < 420; i++) {
      parts.push({ x: Math.random() * innerWidth, y: -20 - Math.random() * 200, vx: (Math.random() - 0.5) * 60, vy: 120 + Math.random() * 160, life: 2.6, max: 2.6, size: 6 + Math.random() * 3, c: gold, kind: 'coin', spin: Math.random() * 6, grav: 420 });
    }
  }
  function drawParts(dt) {
    g.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter((p) => (p.life -= dt) > 0);
    for (const p of parts) {
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.spin += dt * 9;
      g.globalAlpha = Math.min(1, (p.life / p.max) * 1.6);
      g.fillStyle = p.c;
      if (p.kind === 'coin') {
        const w = Math.abs(Math.cos(p.spin)) * p.size + 1;
        g.fillRect(p.x - w / 2, p.y - p.size / 2, w, p.size);
        g.fillStyle = '#fff6c0';
        g.fillRect(p.x - w / 4, p.y - p.size / 2, Math.max(1, w / 4), 2);
      } else {
        g.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
      }
    }
    g.globalAlpha = 1;
  }

  // ── Yaseki Kujira (the app's arena sprite sheet) ──────────────────────
  const sheet = new Image();
  sheet.src = '/assets/img/arena.png';
  const ROWS = { idle: [0, 4, 6, true], run: [1, 6, 12, true], attack: [2, 4, 12, false], hit: [5, 2, 10, false], win: [7, 4, 8, false] };
  const kcv = $('#kujira');
  const kg = kcv ? kcv.getContext('2d') : null;
  if (kg) kg.imageSmoothingEnabled = false;
  let anim = { name: 'idle', t0: performance.now() };
  let runUntil = 0;
  const play = (name) => (anim = { name, t0: performance.now() });
  function drawKujira(now) {
    if (!kg || !sheet.complete || !sheet.naturalWidth) return;
    if (anim.name === 'idle' && now < runUntil) play('run');
    if (anim.name === 'run' && now >= runUntil) play('idle');
    const [row, frames, fps, loop] = ROWS[anim.name];
    let f = Math.floor(((now - anim.t0) / 1000) * fps);
    if (!loop && f >= frames) {
      if (f < frames + fps * 0.6) f = frames - 1; // hold the last frame a moment
      else {
        play('idle');
        f = 0;
      }
    }
    f = loop ? f % frames : Math.min(f, frames - 1);
    kg.clearRect(0, 0, 88, 88);
    kg.drawImage(sheet, f * 88, row * 88, 88, 88, 0, 0, 88, 88);
  }

  // ── combo, colour ─────────────────────────────────────────────────────
  const TH = [0, 8, 20, 36, 56, 80, 110];
  const tierOf = (c) => TH.reduce((t, v, i) => (c >= v ? i : t), 0);
  let combo = 0;
  let power = 0;
  let tier = 0;
  let lastKey = 0;
  // other pages start with the colour already earned on the top page
  if (root.hasAttribute('data-keep-tier')) {
    tier = Math.min(6, Number(store.get('tier')) || 0);
    root.dataset.tier = String(tier);
  }
  const el = {
    combo: $('#combo'), mult: $('#mult'), heat: $('#heat'), power: $('#power'), stagename: $('#stagename'),
    hcombo: $('#hud-combo'), hmult: $('#hud-mult'), hheat: $('#hud-heat'), hstage: $('#hud-stage'),
  };
  const mult = () => 1 + combo / 25;
  const put = (e, v) => e && (e.textContent = v);
  const width = (e, v) => e && (e.style.width = v);
  function showStage() {
    put(el.stagename, STAGES[lang][tier]);
    put(el.hstage, STAGES[lang][tier]);
    $$('#ladder li').forEach((li) => {
      li.classList.toggle('on', +li.dataset.t <= tier);
      li.classList.toggle('now', +li.dataset.t === tier);
    });
  }
  let shown = '';
  function showCombo() {
    const c = Math.round(combo);
    const m = mult().toFixed(2);
    const t = tierOf(combo);
    const heat = t >= TH.length - 1 ? 100 : ((combo - TH[t]) / (TH[t + 1] - TH[t])) * 100;
    const key = `${c}|${m}|${Math.round(heat)}|${power}`;
    if (key === shown) return;
    shown = key;
    put(el.combo, c);
    put(el.hcombo, c);
    put(el.mult, m);
    put(el.hmult, m);
    width(el.heat, `${heat}%`);
    width(el.hheat, `${heat}%`);
    put(el.power, power);
  }

  const wash = $('#colorwash');
  const cutin = $('#cutin');
  const CUTS = { 1: ['cutin-go', 'GO!'], 4: ['cutin-peak', 'PEAK!'], 6: ['cutin-win', 'RAINBOW MAX!'] };
  let lastCut = -Infinity;
  function colorUp(t) {
    root.dataset.tier = String(t);
    showStage();
    $('.cw-label', wash).textContent = `COLOR UP · ${STAGES[lang][t]}`;
    wash.classList.remove('on');
    void wash.offsetWidth;
    wash.classList.add('on');
    sfx.colorUp(t);
    rain(18 + t * 6);
    play('win');
    if (!reduce) {
      document.body.classList.remove('shake');
      void document.body.offsetWidth;
      document.body.classList.add('shake');
    }
    const cut = CUTS[t];
    if (cut) showCut(cut[0], cut[1]);
  }
  function showCut(img, text) {
    const now = performance.now();
    if (!cutin || now - lastCut < 3400) return;
    lastCut = now;
    setTimeout(() => {
      $('.ci-face', cutin).src = `/assets/img/${img}.png`;
      $('.ci-text', cutin).textContent = text;
      cutin.classList.remove('show');
      void cutin.offsetWidth;
      cutin.classList.add('show');
    }, 420);
  }
  // the colour only goes up: once earned, it stays
  function raise(t) {
    if (t <= tier) return;
    tier = Math.min(6, t);
    store.set('tier', String(tier));
    colorUp(tier);
  }

  function pop(host, text, big = false, x = null) {
    const p = document.createElement('span');
    p.className = big ? 'pop big' : 'pop';
    p.textContent = text;
    p.style.left = `${x != null ? x : 30 + Math.random() * 40}%`;
    p.style.top = `${big ? 30 : 40 + Math.random() * 30}%`;
    host.appendChild(p);
    setTimeout(() => p.remove(), 950);
  }

  const box = $('#typebox');
  const stage = $('#stage');
  const pops = $('#pops');
  function charge(n = 1) {
    combo += n;
    lastKey = performance.now();
    runUntil = lastKey + 420;
    const gain = Math.max(1, Math.round(mult() * n));
    power += gain;
    pop(pops, `+${gain}`);
    const r = stage.getBoundingClientRect();
    spawn(r.left + r.width / 2 + (Math.random() - 0.5) * 60, r.bottom - 70, 5, { speed: 180, size: 3 });
    sfx.key(combo);
    const c = Math.round(combo);
    if (c > 0 && c % 10 === 0) {
      pop(pops, `COMBO ${c}!`, true, 50);
      sfx.coins(4);
    }
    raise(tierOf(combo));
  }
  if (box) box.addEventListener('beforeinput', (e) => {
    if (e.inputType && e.inputType.startsWith('insert')) charge(1);
  });
  // a letter typed anywhere near the top goes to the arena
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    const t = e.target;
    if (t && (t.closest('input, textarea, button, a, select, summary, [contenteditable]'))) return;
    if (box && scrollY < innerHeight * 0.8) box.focus();
  });

  // scrolling into a section unlocks its colour stage too
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) raise(+e.target.dataset.floor);
    },
    { threshold: 0.35 },
  );
  $$('[data-floor]').forEach((s) => io.observe(s));

  // ── the boss fight ────────────────────────────────────────────────────
  const BOSSES = [
    { name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ npm test', risk: 'medium', shape: 'dragon' },
    { name: 'CODE GOLEM', tool: 'write_file', cmd: 'src/login.ts  +42 −3', risk: 'medium', shape: 'golem' },
    { name: 'RELIC WARDEN', tool: 'github/search_repositories', cmd: '{ "query": "crunch code" }', risk: 'medium', shape: 'warden' },
    { name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ rm -rf node_modules && npm ci', risk: 'high', shape: 'dragon' },
  ];
  const bcv = $('#bosscv');
  const bg = bcv ? bcv.getContext('2d') : null;
  const bossPops = $('#bosspops');
  const buttons = $('.appr-b');
  let bi = 0;
  let enc = { state: 'wait', at: 0 };
  function sizeBoss() {
    if (!bcv) return;
    const r = bcv.getBoundingClientRect();
    const d = Math.min(2, window.devicePixelRatio || 1);
    bcv.width = Math.max(1, r.width * d);
    bcv.height = Math.max(1, r.height * d);
    bg.setTransform(d, 0, 0, d, 0, 0);
  }
  sizeBoss();
  addEventListener('resize', sizeBoss);
  function showBoss() {
    if (!bcv) return;
    const b = BOSSES[bi];
    $('#boss-name').textContent = b.name;
    $('#boss-title').textContent = `${b.name} · ${b.tool}`;
    $('#boss-cmd').textContent = b.cmd;
    $('#boss-risk').textContent = `RISK ${b.risk.toUpperCase()}`;
    enc = { state: 'wait', at: performance.now() };
    buttons.removeAttribute('aria-busy');
  }
  function drawDragon(R, color) {
    bg.fillStyle = color;
    bg.beginPath();
    [[-1, -0.3], [-1.25, -1.1], [-0.55, -0.65], [0, -0.9], [0.55, -0.65], [1.25, -1.1], [1, -0.3], [0.7, 0.6], [0, 1], [-0.7, 0.6]].forEach(([x, y], i) => (i ? bg.lineTo(x * R, y * R) : bg.moveTo(x * R, y * R)));
    bg.closePath();
    bg.fill();
    bg.fillStyle = css('--lemon');
    for (const s of [-1, 1]) {
      bg.beginPath();
      bg.moveTo(s * R * 0.15, -R * 0.2);
      bg.lineTo(s * R * 0.6, -R * 0.35);
      bg.lineTo(s * R * 0.5, -R * 0.05);
      bg.closePath();
      bg.fill();
    }
    bg.fillStyle = '#08090a';
    bg.fillRect(-R * 0.35, R * 0.45, R * 0.7, R * 0.12);
    bg.fillStyle = css('--orange');
    bg.globalAlpha = 0.5 + Math.random() * 0.4;
    bg.fillRect(-R * 0.2, R * 1.02, R * 0.4, R * (0.15 + Math.random() * 0.2));
    bg.globalAlpha = 1;
  }
  function drawGolem(R, color) {
    bg.fillStyle = color;
    bg.fillRect(-R * 0.9, -R * 0.75, R * 1.8, R * 1.5);
    bg.fillRect(-R * 1.25, -R * 0.4, R * 0.35, R * 0.9);
    bg.fillRect(R * 0.9, -R * 0.4, R * 0.35, R * 0.9);
    bg.fillStyle = '#08090a';
    bg.fillRect(-R * 0.6, -R * 0.3, R * 1.2, R * 0.22);
    bg.fillStyle = css('--lemon');
    bg.fillRect(-R * 0.45, -R * 0.26, R * 0.25, R * 0.14);
    bg.fillRect(R * 0.2, -R * 0.26, R * 0.25, R * 0.14);
    bg.fillStyle = '#08090a';
    for (let i = 0; i < 4; i++) bg.fillRect(-R * 0.7 + i * R * 0.4, R * 0.25, R * 0.25, R * 0.08);
  }
  function drawWarden(R, color, t) {
    const oct = (r) => {
      bg.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        bg.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      bg.closePath();
    };
    bg.fillStyle = color;
    oct(R * 1.05);
    bg.fill();
    bg.fillStyle = '#120a26';
    oct(R * 0.88);
    bg.fill();
    const rows = ICONS.octo;
    const p = (R * 1.1) / 16;
    bg.fillStyle = color;
    rows.forEach((row, y) => {
      for (let x = 0; x < 16; x++) if (row[x] !== '.') bg.fillRect(-R * 0.55 + x * p, -R * 0.55 + y * p, p + 0.3, p + 0.3);
    });
    for (let i = 0; i < 6; i++) {
      const a = t * 1.3 + (i * Math.PI) / 3;
      bg.fillStyle = i % 2 ? color : css('--lemon');
      bg.fillRect(Math.cos(a) * R * 1.45 - 3, Math.sin(a) * R * 0.55 - 3, 6, 6);
    }
  }
  function drawBoss(now) {
    if (!bcv) return;
    const r = bcv.getBoundingClientRect();
    const W = r.width;
    const H = r.height;
    if (!W) return;
    const b = BOSSES[bi];
    const t = now / 1000;
    bg.clearRect(0, 0, W, H);
    const beat = (Math.sin(t * 4) + 1) / 2;
    const vg = bg.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.7);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(255,59,92,${(tier >= 2 ? 0.12 : 0.04) + beat * 0.1})`);
    bg.fillStyle = vg;
    bg.fillRect(0, 0, W, H);
    const since = (now - enc.at) / 1000;
    let k = 1;
    let dx = 0;
    let dy = 0;
    let alpha = 1;
    if (enc.state === 'parry') {
      k = 1 - Math.min(1, since / 0.6) * 0.45;
      dy = -Math.min(1, since / 0.4) * 30;
      alpha = Math.max(0, 1 - since / 1.1);
    } else if (enc.state === 'dodge') {
      dx = Math.sin(Math.min(1, since / 0.25) * Math.PI) * -50;
      alpha = Math.max(0, 1 - since / 1.2);
    } else {
      k = Math.min(1, since / 0.35);
    }
    const R = Math.min(W, H) * 0.24;
    const color = b.risk === 'high' ? css('--red') : css('--acc');
    bg.save();
    bg.globalAlpha = alpha;
    bg.translate(W / 2 + dx, H * 0.5 + dy);
    const br = 1 + Math.sin(t * (b.risk === 'high' ? 6 : 3)) * 0.04;
    bg.scale(k * br, k * br);
    bg.shadowColor = color;
    bg.shadowBlur = 10 + 20 * parseFloat(css('--glow') || 0);
    if (b.shape === 'dragon') drawDragon(R, color);
    else if (b.shape === 'golem') drawGolem(R, color);
    else drawWarden(R, color, t);
    bg.restore();
    if (enc.state === 'dodge' && since < 0.5) {
      bg.strokeStyle = css('--cyan');
      bg.lineWidth = 5;
      for (let i = 0; i < 3; i++) {
        const kk = Math.min(1, Math.max(0, (since - i * 0.04) / 0.22));
        bg.globalAlpha = 1 - kk;
        bg.beginPath();
        bg.moveTo(W * 0.12 + i * 16, H * 0.2 + i * 12);
        bg.quadraticCurveTo(W * 0.5, H * 0.95, W * (0.12 + 0.76 * kk) + i * 16, H * 0.55 + i * 12);
        bg.stroke();
      }
      bg.globalAlpha = 1;
    }
    if (enc.state === 'wait') {
      bg.fillStyle = css('--dim');
      bg.globalAlpha = 0.5 + 0.4 * Math.sin(t * 3);
      bg.font = `10px ${getComputedStyle(document.body).fontFamily}`;
      bg.textAlign = 'center';
      bg.fillText(lang === 'ja' ? 'ボスはあなたの判断を待っている · 時間制限なし' : 'THE BOSS WAITS FOR YOUR CALL · no time limit', W / 2, H - 10);
      bg.globalAlpha = 1;
    }
  }
  if (buttons) buttons.addEventListener('click', (e) => {
    const btn = e.target.closest('.ab');
    if (!btn || enc.state !== 'wait') return;
    const d = btn.dataset.d;
    buttons.setAttribute('aria-busy', 'true');
    enc = { state: d === 'deny' ? 'dodge' : 'parry', at: performance.now() };
    const r = bcv.getBoundingClientRect();
    if (d === 'deny') {
      pop(bossPops, 'DODGE!', true, 50);
      sfx.dodge();
      spawn(r.left + r.width / 2, r.top + r.height / 2, 14, { colors: [css('--cyan'), css('--ink')], speed: 260 });
    } else {
      pop(bossPops, d === 'always' ? 'TRUSTED PARRY!' : 'PARRY!', true, 50);
      sfx.parry();
      spawn(r.left + r.width / 2, r.top + r.height / 2, 40, { colors: [css('--lemon'), '#fff', css('--acc')], speed: 380 });
      spawn(r.left + r.width / 2, r.top + r.height / 2, 10, { colors: [css('--gold')], speed: 260, kind: 'coin', size: 7 });
      if (!reduce) {
        document.body.classList.remove('shake');
        void document.body.offsetWidth;
        document.body.classList.add('shake');
      }
    }
    combo += 6;
    lastKey = performance.now();
    raise(Math.max(tierOf(combo), 1));
    setTimeout(() => {
      bi = (bi + 1) % BOSSES.length;
      showBoss();
      sfx.boss();
    }, 1300);
  });
  showBoss();

  // ── kernel stamp, copy ────────────────────────────────────────────────
  const term = $('.term');
  if (term) new IntersectionObserver(
    (entries, obs) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      term.classList.add('seen');
      setTimeout(() => sfx.stamp(), 950);
      obs.disconnect();
    },
    { threshold: 0.5 },
  ).observe(term);

  const copy = $('#copy');
  if (copy) copy.addEventListener('click', async () => {
    const text = $('#install').textContent.replace(/^\$ /gm, '');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard blocked: the text is right there */
    }
    copy.dataset.i18n = 'get.copied';
    copy.textContent = tr('get.copied');
    sfx.coins(4);
    setTimeout(() => {
      copy.dataset.i18n = 'get.copy';
      copy.textContent = tr('get.copy');
    }, 1500);
  });

  $('#lang').addEventListener('click', () => {
    lang = lang === 'ja' ? 'en' : 'ja';
    store.set('lang', lang);
    applyLang();
  });

  // ── RAID replay: a real recorded run (scripts/site-raid-replay.mjs), sped up ──
  let replayTick = null;
  const rp = $('#replay');
  if (rp) {
    const TYPE_ICON = { implement: 'hammer', docs: 'scroll', review: 'eye', research: 'search', test: 'check', design: 'pencil', debug: 'skull', refactor: 'spark', ui: 'star' };
    const GAP = 2500; // a quiet stretch counts at most this long
    const TARGET = 21000; // the whole run plays in about this long
    // two real runs: everything passes / the test run is refused at the BOSS
    const EPS = {
      clear: {
        file: '/assets/raid-replay.json',
        ja: 'Codex が calc.js に mul を足し、Claude Code がテストを書き、別の Claude Code がレビューした回。3つとも合格して、マージされた。',
        en: 'Codex adds mul to calc.js, Claude Code writes the tests, and another Claude Code reviews. All three pass and are merged.',
      },
      dodge: {
        file: '/assets/raid-replay-dodge.json',
        ja: 'テストの実行（node --test）を BOSS で断った回。断ったテストは「通るか確かめていない」と判定されて、合格した t1 だけがマージされた。途中で止まった Codex の代わりに、Claude Code が t1 をやり直している。',
        en: 'The test run (node --test) is refused at the BOSS. The reviewer marks those tests as not checked, and only t1, which passed, is merged. Codex stops partway, and Claude Code redoes t1.',
      },
    };
    const cache = {};
    let ep = 'clear';
    const ui = { ep: $('.rp-ep', rp), obj: $('.rp-obj', rp), lanes: $('.rp-lanes', rp), log: $('.rp-log', rp), bar: $('.rp-bar i', rp), btn: $('.rp-play', rp), kern: $('.rp-kern', rp), clock: $('.rp-clock', rp) };
    let data = null;
    let line = [];
    let idx = 0;
    let t0 = 0;
    let playing = false;
    let played = false;
    const L = (ja, en) => (lang === 'ja' ? ja : en);
    const mmss = (ms) => { const s = Math.round(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
    const mk = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    };
    const icon = (name) => {
      const i = mk('i', 'px');
      i.innerHTML = iconSVG(name);
      return i;
    };
    const title = (t) => (lang === 'en' && t.title_en) || t.title;
    const card = (id) => $(`.rp-card[data-id="${id}"]`, rp);

    function build() {
      ui.ep.textContent = L(EPS[ep].ja, EPS[ep].en);
      ui.obj.textContent = (lang === 'en' && data.objective_en) || data.objective;
      ui.lanes.innerHTML = '';
      const levels = [...new Set(data.tasks.map((t) => t.level))].sort((a, b) => a - b);
      levels.forEach((lv, i) => {
        const col = mk('div', 'rp-col');
        col.append(mk('p', 'rp-h', `PHASE ${i + 1}`));
        for (const t of data.tasks.filter((x) => x.level === lv)) {
          const c = mk('div', 'rp-card');
          c.dataset.id = t.id;
          c.dataset.s = 'wait';
          const top = mk('div', 'rp-top');
          top.append(icon(TYPE_ICON[t.type] || 'star'), mk('span', 'rp-id', t.id), mk('span', 'rp-st', 'WAIT'));
          c.append(top, mk('p', 'rp-title', title(t)), mk('p', 'rp-model', '—'), mk('p', 'rp-note', ''));
          col.append(c);
        }
        ui.lanes.append(col);
      });
      for (const [id, head, ic, name] of [['@review', 'REVIEW', 'scales', L('レビュー役', 'Reviewer')], ['@merge', 'MERGE', 'merge', 'MERGE TITAN']]) {
        const col = mk('div', 'rp-col');
        col.append(mk('p', 'rp-h', head));
        const c = mk('div', 'rp-card rp-stub');
        c.dataset.id = id;
        c.dataset.s = 'wait';
        const top = mk('div', 'rp-top');
        top.append(icon(ic), mk('span', 'rp-id', name), mk('span', 'rp-st', 'WAIT'));
        c.append(top, mk('p', 'rp-note', ''));
        col.append(c);
        ui.lanes.append(col);
      }
      ui.log.innerHTML = '';
      ui.btn.textContent = played && !playing ? L('↻ もう一度', '↻ REPLAY') : L('▶ 再生', '▶ PLAY');
      kernelText(idx >= line.length ? 1 : 0);
    }
    function kernelText(p) {
      const k = data.kernel;
      if (!k) return;
      ui.kern.textContent = `KERNEL ✓ ${Math.round(k.checked * p)} / ${k.checked} · ${L(`拒否 ${k.rejected}`, `${k.rejected} refused`)}`;
    }
    function setCard(id, st, note) {
      const c = card(id);
      if (!c) return;
      if (st) {
        c.dataset.s = st;
        $('.rp-st', c).textContent = { wait: 'WAIT', run: 'RUN', done: 'DONE', fail: 'FAIL' }[st];
      }
      if (note != null) $('.rp-note', c).textContent = note;
    }
    function log(glyph, text, cls = '') {
      const row = mk('p', `rp-line ${cls}`);
      row.append(mk('span', 'rp-g', glyph), mk('span', '', text));
      ui.log.append(row);
      while (ui.log.children.length > 40) ui.log.firstChild.remove();
      ui.log.scrollTop = ui.log.scrollHeight;
    }
    function flash(id) {
      const c = card(id);
      if (!c) return;
      c.classList.remove('boss');
      void c.offsetWidth;
      c.classList.add('boss');
    }
    // one event; quiet = no sound, no particles (catching up after a language switch)
    function apply(e, quiet) {
      const t = data.tasks.find((x) => x.id === e.task);
      const who = t ? `${t.id}` : '';
      const fxAt = (id) => {
        if (quiet) return;
        const c = card(id);
        if (!c) return;
        const r = c.getBoundingClientRect();
        spawn(r.left + r.width / 2, r.top + r.height / 2, 8, { speed: 160, size: 3 });
      };
      switch (e.k) {
        case 'plan':
          log('◇', L('計画役がタスクに分けています', 'The planner splits the instruction into tasks'));
          break;
        case 'tasks':
          log('▤', L(`${data.tasks.length} つのタスク`, `${data.tasks.length} tasks`));
          break;
        case 'party':
          if (e.authority === 1) log('Ⅰ', L('AUTO: パーティーを自動で編成', 'AUTO: the party forms itself'));
          else if (e.authority === 2) log('Ⅱ', L('DRAFT: ヒーローをスロットに入れて出発', 'DRAFT: heroes dragged into the slots'));
          else log('Ⅲ', L('MANUAL: タスクとヒーローを自分で選んで出発', 'MANUAL: tasks and heroes picked by hand'));
          break;
        case 'dispatch':
          setCard(e.task, 'run', '');
          $('.rp-model', card(e.task)).textContent = e.model;
          if (e.attempt > 1) log('↻', `${who} RETRY · ${e.model}`, 'run');
          else log('▶', `${who} · ${e.model}`, 'run');
          fxAt(e.task);
          if (!quiet) sfx.key(10);
          break;
        case 'tool':
          setCard(e.task, null, `✦ ${e.name} ${e.arg}`);
          log('✦', `${who} ${e.name} ${e.arg}`);
          break;
        case 'boss':
          flash(e.task);
          log('☠', `BOSS · ${e.tool} ${e.arg}`, 'boss');
          if (!quiet) sfx.boss();
          break;
        case 'parry':
          log('⚔', e.decision === 'deny' ? L('DODGE · 断った', 'DODGE · refused') : 'PARRY', 'ok');
          if (!quiet) sfx.parry();
          fxAt(e.task);
          break;
        case 'auto':
          flash(e.task);
          log('⚡', `AUTO-PARRY · ${e.tool} ${e.arg}`, 'ok');
          if (!quiet) sfx.coins(3);
          break;
        case 'done':
          setCard(e.task, e.outcome === 'completed' ? 'done' : 'fail', `${e.out} tok · ${(e.ms / 1000).toFixed(1)}s`);
          log(e.outcome === 'completed' ? '✓' : '✗', `${who} · ${e.out} tok · ${(e.ms / 1000).toFixed(1)}s`, e.outcome === 'completed' ? 'ok' : 'boss');
          fxAt(e.task);
          break;
        case 'review':
          setCard('@review', 'run', '');
          log('◎', L('レビュー役が判定中', 'The reviewer judges the results'));
          break;
        case 'verdict':
          setCard(e.task, e.ok ? null : 'fail', `${e.ok ? '✓' : '✗'} ${e.score}`);
          log('⚖', `${who} ${e.ok ? '✓' : '✗'} ${e.score}`, e.ok ? 'ok' : 'boss');
          if (!e.ok && e.reason) log('', (lang === 'en' && e.reason_en) || e.reason, 'why');
          setCard('@review', 'done', L('判定おわり', 'judged'));
          break;
        case 'merge':
          setCard('@merge', e.status === 'merged' ? 'done' : 'fail', e.commit ? `⛙ ${e.commit}` : e.status);
          log('⛙', `MERGE TITAN · ${e.tasks.join(', ')} → ${e.status === 'merged' ? `merged ${e.commit}` : e.status}`, 'ok');
          if (!quiet) sfx.coins(6);
          break;
        case 'end':
          kernelText(1);
          if (data.kernel) log('✓', `KERNEL ${data.kernel.mode.toUpperCase()} · ${data.kernel.checked} ${L('手を確認、拒否', 'moves checked,')} ${data.kernel.rejected}${L('', ' refused')}`, 'ok');
          {
            const sum = lang === 'en' ? data.summary_en : data.summary;
            if (sum) log('✎', sum, 'sum');
          }
          if (e.ok < e.n) {
            log('◐', `RAID END · ${e.ok}/${e.n} ${L('合格', 'passed')}`, 'part');
            if (!quiet) {
              pop(rp.querySelector('.pops'), `${e.ok}/${e.n}`, true, 50);
              sfx.coins(4);
              showCut('cutin-oops', `${e.ok}/${e.n} CLEAR`);
            }
            break;
          }
          log('★', `RAID CLEAR · ${e.ok}/${e.n}`, 'clear');
          if (!quiet) {
            const r = rp.getBoundingClientRect();
            pop(rp.querySelector('.pops'), 'RAID CLEAR!', true, 50);
            spawn(r.left + r.width / 2, r.top + r.height / 3, 30, { colors: [css('--gold')], speed: 300, kind: 'coin', size: 7 });
            sfx.coins(10);
            showCut('cutin-win', 'RAID CLEAR');
          }
          break;
        default:
          break;
      }
    }
    function seek(n) {
      build();
      for (let i = 0; i < n; i++) apply(line[i], true);
    }
    function start() {
      if (!data) return;
      idx = 0;
      played = true;
      playing = true;
      t0 = performance.now();
      build();
      ui.btn.textContent = L('■ 再生中', '■ PLAYING');
    }
    replayTick = (now) => {
      if (!playing) return;
      const el = now - t0;
      while (idx < line.length && line[idx].at <= el) apply(line[idx++], false);
      const total = line[line.length - 1].at;
      ui.bar.style.width = `${Math.min(100, (el / total) * 100)}%`;
      const real = idx ? line[idx - 1].t : 0;
      ui.clock.textContent = `${mmss(real)} / ${mmss(line[line.length - 1].t)}`;
      kernelText(Math.min(1, el / total));
      if (idx >= line.length) {
        playing = false;
        ui.btn.textContent = L('↻ もう一度', '↻ REPLAY');
      }
    };
    ui.btn.addEventListener('click', () => {
      if (!playing) start();
    });
    // load one episode (cached); play = start right away (a tab or the link from the boss section)
    function load(name, play) {
      ep = name;
      playing = false;
      idx = 0;
      rp.querySelectorAll('.rp-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ep === name)));
      const got = cache[name] ? Promise.resolve(cache[name]) : fetch(EPS[name].file).then((r) => r.json()).then((d) => (cache[name] = d));
      return got.then((d) => {
        if (ep !== name) return; // another episode was picked meanwhile
        data = d;
        let prev = 0;
        let acc = 0;
        const capped = d.events.map((e) => {
          acc += Math.min(e.t - prev, GAP);
          prev = e.t;
          return acc;
        });
        const scale = Math.max(1, acc / TARGET);
        line = d.events.map((e, i) => ({ ...e, at: capped[i] / scale }));
        played = false;
        build();
        ui.bar.style.width = '0';
        ui.clock.textContent = `00:00 / ${mmss(line[line.length - 1].t)}`;
        if (play) start();
      });
    }
    rp.querySelectorAll('.rp-tab').forEach((b) => b.addEventListener('click', () => load(b.dataset.ep, true).catch(() => {})));
    document.querySelectorAll('.rp-jump').forEach((a) =>
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        rp.scrollIntoView({ block: 'center', behavior: 'smooth' });
        load(a.dataset.ep, true).catch(() => {});
      }),
    );
    load('clear', false)
      .then(() => {
        new IntersectionObserver(
          (entries, obs) => {
            if (!entries.some((x) => x.isIntersecting)) return;
            obs.disconnect();
            if (!played) start();
          },
          { threshold: 0.45 },
        ).observe(rp);
      })
      .catch(() => rp.classList.add('rp-off'));
    onLang.push(() => data && seek(idx));
  }

  // ── changelog (changelog.json), as a quest log ────────────────────────
  const cl = $('#changelog');
  if (cl) {
    const ICON = { swarm: 'flow', kernel: 'shield', boss: 'skull', equip: 'chest', phone: 'bell', ui: 'spark', fix: 'check', speed: 'bolt', start: 'star' };
    let days = null;
    const render = () => {
      if (!days) return;
      cl.innerHTML = '';
      for (const d of days) {
        const sec = document.createElement('section');
        sec.className = 'cl-day panel';
        const t = document.createElement('span');
        t.className = 'ptitle';
        t.textContent = d.date;
        sec.append(t);
        if (d.tag) {
          const n = document.createElement('span');
          n.className = 'pnote';
          n.textContent = d.tag;
          sec.append(n);
        }
        const ul = document.createElement('ul');
        for (const it of d.items) {
          const li = document.createElement('li');
          const i = document.createElement('i');
          i.className = 'px';
          i.innerHTML = iconSVG(ICON[it.type] || 'star');
          const sp = document.createElement('span');
          sp.textContent = it[lang] || it.en;
          li.append(i, sp);
          ul.append(li);
        }
        sec.append(ul);
        cl.append(sec);
      }
    };
    fetch('/changelog.json')
      .then((r) => r.json())
      .then((d) => {
        days = d;
        render();
      })
      .catch(() => {});
    onLang.push(render);
  }

  // ── the loop ──────────────────────────────────────────────────────────
  let prev = performance.now();
  let cyc = 190;
  function frame(now) {
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    if (combo > 0 && now - lastKey > 2200) combo = Math.max(0, combo - dt * 9);
    if (tier >= 5) {
      cyc = (cyc + dt * (tier === 6 ? 70 : 40)) % 360;
      root.style.setProperty('--cyc', cyc.toFixed(1));
    }
    showCombo();
    drawKujira(now);
    drawBoss(now);
    if (replayTick) replayTick(now);
    drawParts(dt);
    requestAnimationFrame(frame);
  }
  applyLang();
  showSound();
  requestAnimationFrame(frame);
})();
