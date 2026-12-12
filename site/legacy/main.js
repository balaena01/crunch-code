// Crunch Code — the site plays like a session. Typing in the arena charges a combo; the page starts black and
// white and earns its colour (the app's seven stages); scrolling into each section unlocks the next stage too,
// so a reader who never types still sees the whole ladder. Sound is a switch (off until you turn it on).
(() => {
  'use strict';
  const ICONS = {"skull":["................","................","................",".....######.....","....#......#....","...#........#...","...#.##..##.#...","...#.##..##.#...","...#........#...","....#..##..#....",".....#....#.....",".....#.##.#.....",".....######.....","................","................","................"],"sword":["................",".......##.......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","...##########...","...##########...",".......##.......",".......##.......","......####......","................","................"],"shield":["................","................","...##########...","...#........#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#..++++..#...","....#.++++.#....",".....#.++.#.....","......#..#......",".......##.......","................","................","................"],"merge":["................","................","...##......##...","...##......##...","...##......##...","....##....##....",".....##..##.....","......####......",".......##.......",".......##.......",".......##.......",".......##.......",".......##.......","................","................","................"],"crown":["................","................","................","..#....##....#..","..##..####..##..","..###.####.###..","..############..","..############..","..############..","................","..############..","................","................","................","................","................"],"bag":["................",".....######.....","....#......#....","....#......#....","..############..","..#++++++++++#..","..#++++++++++#..","..############..","..#..........#..","..#...####...#..","..#...#..#...#..","..#...####...#..","..#..........#..","..############..","................","................"],"octo":["................",".....######.....","....#++++++#....","...#++++++++#...","...#+#++++#+#...","...#++++++++#...","...#++++++++#...","....########....","...#.#.##.#.#...","..#..#.##.#..#..","..#.#..##..#.#..","...#..#..#..#...","......#..#......","................","................","................"],"fire":["................",".......#........","......##........","......###.......",".....####...#...","....#####..##...","....######.##...","...##########...","...####++####...","..####++++####..","..###++++++###..","..###++++++###..","...##++++++##...","....###++###....","......####......","................"],"scales":["................","................",".......##.......","..############..","..#....##....#..",".#.#...##...#.#.","#...#..##..#...#","#####..##..#####",".......##.......",".......##.......",".......##.......",".....######.....","................","................","................","................"],"check":["................","................","................","................",".............##.","............###.","...........###..",".##.......###...",".###.....###....","..###...###.....","...###.###......","....#####.......",".....###........","................","................","................"],"lock":["................","................","......####......",".....#....#.....",".....#....#.....",".....#....#.....","...##########...","...#++++++++#...","...#+++##+++#...","...#+++##+++#...","...#++++#+++#...","...#++++++++#...","...##########...","................","................","................"],"keyboard":["................","................","................",".##############.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#..########..#.",".#............#.",".##############.","................","................","................","................"],"bell":["................","................",".......##.......",".....######.....","....#......#....","....#......#....","....#......#....","...#........#...","...#........#...","..#..........#..","..############..",".......##.......","................","................","................","................"],"scroll":["................","................","..###########...",".#...........#..","..###########...","...#.......#....","...#.#####.#....","...#.......#....","...#.#####.#....","...#.......#....","...#.####..#....","..###########...",".#...........#..","..###########...","................","................"],"spark":["................",".......#........",".......#........","......###.......","...#########....","......###.......",".......#........",".......#.....#..","............###.",".............#..","...#............","..###...........","...#............","................","................","................"],"chest":["................","................","...##########...","..#++++++++++#..","..#++++++++++#..","..############..","..#....##....#..","..#...####...#..","..#....##....#..","..#..........#..","..#..........#..","..############..","................","................","................","................"],"eye":["................","................","................","................",".....######.....","...##......##...","..#....##....#..",".#....####....#.",".#....####....#.","..#....##....#..","...##......##...",".....######.....","................","................","................","................"],"mic":["................","......####......",".....#....#.....",".....#.++.#.....",".....#.++.#.....",".....#.++.#.....","...#.#....#.#...","...#..####..#...","....#......#....",".....######.....",".......##.......",".......##.......",".....######.....","................","................","................"],"flow":["................","................","..######........","..#....#........","..######........",".....#..........",".....#..........",".....#####......",".........#......",".......######...",".......#....#...",".......######...","................","................","................","................"],"star":["................","................",".......##.......","......####......","......####......",".##############.","..############..","...##########...","....########....","....########....","...####..####...","...###....###...","..##........##..","................","................","................"],"chip":["................","....#.#..#.#....","....#.#..#.#....","..############..","..#..........#..","###.########.###","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","###.########.###","..#..........#..","..############..","....#.#..#.#....","....#.#..#.#....","................"],"globe":["................","................",".....######.....","...##..##..##...","..#...#..#...#..","..############..",".#....#..#....#.",".#....#..#....#.",".#....#..#....#.","..############..","..#...#..#...#..","...##..##..##...",".....######.....","................","................","................"],"box":["................","................",".##############.",".#............#.",".##############.","..#..........#..","..#...####...#..","..#..........#..","..#..........#..","..#..........#..","..#..........#..","..############..","................","................","................","................"],"rocket":["................",".......##.......","......####......",".....##..##.....",".....#.##.#.....",".....#.##.#.....",".....#....#.....","....##....##....","...###....###...","...#.######.#...","......#..#......",".....#.##.#.....","................","................","................","................"],"hammer":["................",".....#..........","....###.........","...#####........","..#######.......","...#######......","....#####.#.....",".....###.###....","......#...###...","...........###..","............###.",".............##.","................","................","................","................"],"pencil":["................","............##..","...........#..#.","..........#..#..",".........#++#...","........#++#....",".......#++#.....","......#++#......",".....#++#.......","....#++#........","...#++#.........","..##.#..........","..###...........","..##............","................","................"],"search":["................","................","....####........","...#....#.......","..#......#......","..#......#......","..#......#......","..#......#......","...#....#.......","....####.##.....",".........###....","..........###...","...........###..","............##..","................","................"],"bolt":["................","................",".......#####....","......#####.....",".....#####......","....#####.......","...##########...","......#####.....",".....#####......","....#####.......","...####.........","..###...........","..#.............","................","................","................"],"flag":["................","................","..##............","..###########...","..##++++++++....","..##+++++++.....","..##++++++++....","..###########...","..##............","..##............","..##............","..##............","..##............","..##............","................","................"],"orb":["................","................",".....######.....","....#......#....","...#..##....#...","...#.#......#...","...#........#...","...#........#...","....#......#....",".....######.....","....########....","...##########...","................","................","................","................"],"cross":["................","................","................","..##........##..","..###......###..","...###....###...","....###..###....",".....######.....","......####......",".....######.....","....###..###....","...###....###...","..###......###..","..##........##..","................","................"],"timer":["................","......####......",".......##.......",".....######.....","....#......#....","...#...#....#...","...#...#....#...","...#...###..#...","...#........#...","...#........#...","....#......#....",".....######.....","................","................","................","................"],"card":["................","...##########...","...#........#...","...#.+......#...","...#........#...","...#...##...#...","...#..####..#...","...#.######.#...","...#..####..#...","...#...##...#...","...#........#...","...#......+.#...","...#........#...","...##########...","................","................"],"trophy":["................","...##########...",".###++++++++###.",".#.#++++++++#.#.",".#.#++++++++#.#.","..##++++++++##..","....#++++++#....",".....#++++#.....","......####......",".......##.......",".......##.......",".....######.....","....########....","....########....","................","................"],"queue":["................","................","................","..############..","..############..","................","..########......","..########......","................","..####..........","..####..........","................","................","................","................","................"],"medal":["................","....#......#....","....##....##....",".....##..##.....","......####......",".....######.....","....#......#....","...#..####..#...","...#.#++++#.#...","...#.#++++#.#...","...#..####..#...","....#......#....",".....######.....","................","................","................"],"file":["................","................","....######......","....#....##.....","....#....#.#....","....#....####...","....#.......#...","....#.###...#...","....#.......#...","....#.#####.#...","....#.......#...","....#.####..#...","....#.......#...","....#########...","................","................"]};
  ICONS.heart = ['................', '................', '...###....###...', '..#####..#####..', '.##++##########.', '.#++###########.', '.##############.', '..############..', '...##########...', '....########....', '.....######.....', '......####......', '.......##.......', '................', '................', '................'];
  ICONS.play = ['................', '................', '....#...........', '....###.........', '....#####.......', '....#######.....', '....#########...', '....##########..', '....##########..', '....#########...', '....#######.....', '....#####.......', '....###.........', '....#...........', '................', '................'];

  // ── the trailer's YouTube video ids: the one place to put them (docs/website.md "トレーラー") ──
  // en / ja: the id for each language of the page (the part after "v=" in a YouTube URL). One alone is used for both.
  // Both empty: the trailer section and its button stay hidden. To try the section: ?trailer=<id>
  const TRAILER = { en: 'MCHPUhM2Cc8', ja: 'LIe-GXS58Eo' };

  // ── GitHub Sponsors: the one place for its URL (docs/website.md "支援（GitHub Sponsors）") ──
  // Put the page's URL here once GitHub has approved it (https://github.com/sponsors/<name>).
  // Empty: the SUPPORT section and the footer's "Support" link stay hidden. To try them: ?sponsor=1
  const SPONSOR_URL = 'https://github.com/sponsors/balaena01';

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
  // game words stay English in the Japanese page too, as in the app's COMBO box
  const STAGE_NAMES = ['MONO', '4 COLORS', '16 COLORS', '256 COLORS', 'FULL COLOR', 'RAINBOW', 'RAINBOW MAX'];
  const STAGES = { en: STAGE_NAMES, ja: STAGE_NAMES };
  const JA = {
    skip: '本文へ',
    'nav.boss': 'ボス戦',
    'nav.raid': 'レイド',
    'nav.kernel': 'カーネル',
    'nav.faq': 'FAQ',
    'nav.get': '入手',
    'sound.off': '音 OFF',
    'sound.on': '音 ON',
    'hero.kicker': 'AI コーディングのハーネス · Windows / macOS / Linux · 依存ゼロ',
    'badge.license': 'ライセンス: MIT',
    'badge.node': 'Node 16.17 以上',
    'badge.deps': '依存パッケージなし',
    'badge.telemetry': '利用状況の送信なし',
    'badge.agents': '動かせるエージェント: Claude Code、Codex、Grok Build、Antigravity とほか 10 個（試用）',
    'badge.runs': 'PC とスマホのブラウザで使える',
    'hero.h1a': '打つほど、',
    'hero.h1b': 'COMBO。',
    'hero.lede': 'Crunch Code は、AI コーディングエージェントとの作業をゲームにするハーネス。打つほど COMBO がたまり、危ないコマンドはボス戦に、並列の作業はレイドになる。画面は白黒から始まって、COMBO で色鮮やかになっていく。',
    'cta.get': 'Crunch Code を入手',
    'cta.tour': '遊び方を見る',
    'cta.trailer': 'トレーラー',
    'trailer.yt': 'YouTube で再生されます',
    'trailer.play': 'トレーラーを再生する（YouTube）',
    'trailer.title': 'Crunch Code のトレーラー',
    'play.note': '打つか、叩いて溜める',
    'play.ph': 'ここに打ち込め。打つほど COMBO。',
    'play.tap': 'ARENA を叩いても溜まる',
    'agents.k': 'いつも使っているエージェントを、そのまま動かせる',
    'agents.more': '本物の CLI で確かめたのは、今は Antigravity だけ。対応するエージェントは順次追加予定。',
    'agents.trialK': 'ほかの試用（ACP）の 10 個',
    'agents.mark': '試用',
    'nav.log': '更新履歴',
    'cl.h': '更新履歴',
    'cl.p': 'Crunch Code に入った新しいものを、新しい順に。',
    'agents.api': 'OpenAI 互換の API',
    'boss.h': '危ない操作の前には、ボスが出てくる。',
    'boss.p1': 'エージェントがコマンドを実行したり、ファイルを書いたりしようとすると、SHELL DRAGON や CODE GOLEM、RELIC WARDEN といったボスが現れる。',
    'boss.p2': 'PARRY で許可、DODGE で拒否、ALWAYS ならこの先は聞かずに通す。時間制限はないので、ゆっくり決めていい。',
    'boss.t1': '毎回聞く・編集は自動・フルアクセス・読むだけ。どこでボスを出すかを選べる',
    'boss.t2': 'ボスが出たら、スマホに通知が届く',
    'boss.t3': '別のセッションのボスは、カードになって今の画面に出る。セッションを移らずに答えられる',
    'boss.t4': 'ALWAYS で通るのは、先頭が同じコマンドだけ（git status を許しても、ほかの git は聞く）',
    'boss.t6': 'コマンドのボスには、そのコマンドが何をするかの1行が出る。書くのは裏方の小さいモデルで、ボスはその1行を待たない',
    'boss.t5': '禁則事項: .crunch-code/prohibitions.json に書いた操作は、フルアクセスでも黄色と黒の警告で止まる',
    'boss.hz': '新しいセッションの最初の指示で、CLAUDE.md と AGENTS.md から禁則事項の候補を作る。どれを入れるかは自分で選ぶ。',
    'boss.writing': '何をするコマンドかを Crunch Agent が書いています…',
    'boss.need': '承認が必要です',
    'boss.allow': '許可 · Enter',
    'boss.always': '常に許可',
    'boss.deny': '拒否 · Esc',
    'raid.h': '指示を1つ出すと、パーティーで手分けして進める。',
    'raid.p1': 'PARTY をオンにすると、セッションの AI が、それまでの会話をふまえて計画を書き、指示をタスクに分ける。Claude Code・Codex・自前のモデルが、それぞれ自分の git worktree で、同時に進める。レビュー役が判定して、合格したものだけをマージする。',
    'raid.p2': 'パーティーの作業中も、ASK でセッションの AI に質問できる。AI は RAID の進み具合を見て答え、パーティーは作業を続ける。',
    'raid.m1': '計画も割り当ても自動で、すぐ始まる',
    'raid.m2': '計画は自動。ヒーローはあなたがスロットへ',
    'raid.m3': 'タスクもヒーローも、全部自分で選ぶ',
    'raid.ranks': 'モデルは、タスクの種類ごとにランクを稼ぐ:',
    'raid.q': '? = その種類のタスクをまだやっていない',
    'gm.h': 'ほかのセッションを動かすセッション。',
    'gm.p1': '仕事は GameMaster に頼むだけ。GameMaster がセッションを作り、指示を送り、見張り、報告を読む。セッションが終わる・失敗する・あなたを待つと、GameMaster は自分で起きる。',
    'gm.p2': 'BOSS に答えるのは、いつもあなた。GameMaster が動かすセッションの BOSS は、GameMaster のチャットにカードで出る。カードには GameMaster の見立てが1〜3行付く。そのセッションへ移らずに、カードで許可かやめるかを選ぶ。',
    'gm.t1': 'GameMaster は BOSS に答えない。ALWAYS も足さない',
    'gm.t2': 'セッションの削除とサーバーの再起動は、どのモードでも毎回聞く',
    'gm.t3': 'まだコミットしていないファイルごとに、変えたセッションが分かる。コミットを作業ごとに分けられる',
    'gm.t4': '動かす AI を替えても、前の会話を LOG から渡す',
    'gm.kids': '子 2: 作業中 1 · 待ち 1',
    'gm.you': 'ログインのバグを直して、テストも足して。セッションは2つで',
    'gm.r1': 'セッションを作った · #2 login-fix',
    'gm.r2': '指示を送った · #2',
    'gm.r3': 'セッションを作った · #3 login-tests',
    'gm.r4': '指示を送った · #3',
    'gm.r5': 'カードに見立てを書いた · #2',
    'gm.wait': '答えを待っている',
    'gm.noteH': 'GameMaster の見立て',
    'gm.note1': '自分のフォルダで、ログインのテストを動かすだけ。',
    'gm.note2': 'フォルダの外には何も書かない。',
    'gm.allow': '許可',
    'gm.deny': 'やめる',
    'gm.open': '開く',
    'gm.allowed': '許可済み',
    'gm.denied': '拒否済み',
    'gm.opened': '#2 login-fix へ移る',
    'equip.h': 'どの AI にも、装備とスキルを渡せる。',
    'equip.p1': '拡張は「装備」。GitHub のような MCP サーバーを、AI がツールとして使える。装備には重さ（1ターンあたりのトークン）が出るので、何を持たせているかが分かる。ツールの説明は、使うときだけ読み込む。',
    'equip.p2': '装備はアプリの外で動き、使うたびにボスが出る。GitHub なら REPO KRAKEN、ほかは RELIC WARDEN。',
    'equip.p3': '合う装備がなければ、AI に頼める。名前から公式の MCP サーバーを探すか、させたいことを書くと新しいサーバーを書く。試して、コードを読んでから入れる。',
    'equip.p4': 'スキルは、手順の説明（SKILL.md）とスクリプトを入れたフォルダ。どの AI にも渡す。AI が使うたびに、スキルのカードの LV が上がる。同じ手順をくり返したターンのあとは、スキルにできそうな手順を知らせる。AI が別の小さなセッションで書いて試し、入れると決めるまで、リポジトリにも自分のスキルにも書かない。',
    'equip.p5': '入力欄に / と打つと、スキルを名前で呼べる。どの AI でも使える。',
    'equip.s4': '/名前 で呼べる',
    'equip.s1': 'どの AI にも渡す',
    'equip.s2': 'AI が使うたびに LV が上がる',
    'equip.s3': 'くり返した手順から候補が出る',
    'equip.sins': '入れるかは自分で決める',
    'equip.ro': '読むだけ',
    'equip.any': 'どんな MCP サーバーの設定でも',
    'equip.http': 'URL でつなぐ MCP（HTTP）も',
    'equip.f1': '名前から公式のサーバーを探す',
    'equip.f2': '新しいサーバーを設計して書く',
    'equip.f3': '試してから入れる',
    'equip.fcode': 'コードは全部読める',
    'equip.share': '.crunch-equipment.json で配れる',
    'equip.party': 'PARTY でも使える',
    'kernel.h': 'ルールは口約束じゃなく、証明してある。',
    'kernel.p1': 'レイドの下では、Lean 4 で書いて証明した小さなカーネルが動いている。カーネルは、だれが何をするかは決めない。タスクへの操作（取る・始める・終える・ファイルを持つ など）を1つずつ受け取り、ルールに合わない操作だけを断る。',
    'kernel.p2': 'Swarm には、計画役がいない。複数の AI が1つの盤面にタスクを出し、取り、終える。その操作を全部カーネルが確かめる。カーネルがないと、Swarm は始まらない。',
    'kernel.s': '同じファイルを2つのタスクが同時に持つことはない。取り上げられたあとのタスクから届いた結果は断る',
    'kernel.d': '「だれがだれを待つか」をたどって、あるタスクから同じタスクに戻ることはない',
    'kernel.p': '終わっていない仕事があれば、タスクの状態を進める操作がすぐ通る。通らないのは、試す回数の上限に達したときと、待つものがもう来ないときだけ',
    'kernel.c': '互いを待たない2つのタスクへの操作は、どちらを先にしても通り、同じ状態になる',
    'kernel.note': 'Windows・macOS・Linux 用のビルド済みを、証明したソースと1バイトずつ照合。Lean は要らない。',
    'phone.h': 'スマホからでもレイドを進められる。',
    'phone.p1': '自分の Tailscale でスマホから開ける。ボスが出たら通知が来て、ソファから答えられる。アプリを裏に回しても、戻れば続きからつながる。音声入力も使える。',
    'phone.p2': 'サーバーは localhost のまま。インターネットに出るのは、選んだ AI とのやり取りだけ。',
    'phone.p3': 'バトル・Cr・LV・SHOP はサーバーに残るので、スマホと PC で同じ数が見える。',
    'phone.alt': 'スマホの LOG のページ。上のバーに Cr、AI の作業、下に承認待ちの SHELL DRAGON',
    'more.h': 'ほかにも、遊べる仕掛けがいろいろある。',
    'more.combo': 'ツールの成功・ボスの許可・AI の返事・ARENA のタップで、バトルの倍率が上がる。バトルは全部のセッションで1つ。PC とスマホで同じ数が見える。',
    'more.color': '白黒から虹まで7段階。COMBO を重ねるほど色鮮やかになる。',
    'more.shop': 'AI の出力・ツールの成功・タップが Cr になって、SHOP で強化に使える。遊んでいるうちに、ちゃんと仕事が進む。',
    'more.kujiraH': '夜汐くじら',
    'more.kujira': '大事な場面でカットインしてくれるマスコット。自分のキャラも作れる。',
    'more.grim': 'AI が読むもの（system prompt・AGENTS.md・環境）を、そのまま見られる。',
    'more.sess': 'たくさんのセッションを並べて使える。フォルダ・モデル・状態がひと目で分かる。',
    'more.voiceH': '音声入力',
    'more.voice': '打つ代わりに話せる（VOICE か Alt+V）。ファイルと画像は、入力欄にドロップするか貼り付けて渡す。',
    'more.lang': 'アプリは全部2言語。AI もあなたの言葉で答える。',
    'more.tap': 'どの場面でも、ARENA を叩くと Cr が入る。続けて叩くと、倍率が RUSH ×1.5 から GOD HAND ×6 まで上がる。上の ARENA でも試せる。',
    'more.grand': '長いツールの呼び出しでは魔法陣が出て、4・10・20…200 秒と時間がたつごとに1段階ずつ大きくなる。ツールが終わると、段階に応じて Cr が入る。',
    'more.usage': '各エージェントの使用量と上限を1つの画面に出す。今のペースだと、それぞれの枠がいつ 100% になるかも出る。',
    'more.light': 'ゲームの画面でも軽い。何もしていない画面の CPU 使用率は、デスクトップで1コアの 14%。画面に見えていない ARENA は描かない。',
    'more.queue': 'AI の作業中も、入力欄に書ける。「次に回す」は今のターンのあとに送る（3つまで予約できる）。「今伝える」は、今のターンの AI に足す。予約した指示も、あとから「今伝える」にできる。',
    'more.diff': 'ファイルを変えたツールの行に「± DIFF」が付く。押すと、変わった行が横の列に出る（スマホでは STATUS のページ）。',
    'more.goals': '目標は9つ。バトルの倍率・COMBO・同時に動かしたセッションの数・DOUBLE UP の連勝などで、段階は終わりなく続く。段階ごとに Cr が1回入り、RECORDS に自己ベストが残る。',
    'more.bonus': 'ボスが待っている間、バトルは冷めていく。答えると、冷めた分が段階的に戻る。許可なら BOSS DEFEAT BONUS、拒否なら DODGE BONUS。',
    'more.setup': '初めて開くと、SETUP が出る。入っている AI とログインの状態を出し、既定のモデル・裏方モデル・演出を決める。3つのステップで、どれも飛ばせる。',
    'more.crunch': '自前のモデルで、会話がモデルの上限に近づくと、古いターンを要約1つにまとめ（CRUNCH）、ターンはそのまま続く。/compact ですぐにもできる。連携ハーネスが自分で圧縮したときも、LOG に同じ1行が出る。',
    'more.math': '返事の数式（$$ … $$、$ … $）は、LOG に数式で出る。PC でもスマホでも、ブラウザが描く。$5 や $HOME は文字のまま。',
    'more.casino': 'AI が動いていないとき、ARENA で Cr のゲームができる。ディーラーはマスコット。Cr はマイナス（借金）にもなる。借金の間は賭けられず、次にターンが成功して終わると借金は消える。',
    'faq.h': 'よくある質問',
    'faq.q1': '無料？',
    'faq.a1': 'はい。Crunch Code はオープンソース（MIT ライセンス）で、GitHub の balaena01/crunch-code にある。払うのは、使う AI の分だけ。',
    'faq.q2': '何が要る？',
    'faq.a2': 'Node.js 16.17 以上とブラウザ。npm install は要らない（依存ゼロ）。',
    'faq.q3': 'どのエージェントやモデルが使える？',
    'faq.a3': 'Claude Code・Codex・Grok Build（それぞれのログインのまま）と、OpenAI 互換の API（Ollama・OpenRouter など）。ACP で話す 11 の AI も、試用として動かせる: Antigravity・OpenCode・Kilo Code・Mistral Vibe・GitHub Copilot・Command Code・Cline・Goose・Kimi Code・oh-my-pi・Qwen Code。本物の CLI で確かめたのは、今は Antigravity だけ。',
    'faq.q4': 'コードは外に出る？',
    'faq.a4': '出るのは、選んだ AI へだけ。サーバーは localhost で待ち受け、スマホからは自分の Tailscale 経由。API キーは書き込み専用。',
    'faq.q5': 'カーネルのために Lean は要る？',
    'faq.a5': '要らない。ビルド済みのカーネルを GitHub Release から取ってきて、ハッシュを確かめてから動かす。カーネルがなくても、Swarm 以外は全部動く。',
    'faq.q6': 'うるさい？',
    'faq.a6': 'ザクザク鳴るけど、音はスイッチで切り替えられる（このページと同じ）。',
    'faq.q7': 'AI にさせたくない操作を、決めておける？',
    'faq.a7': 'できる。リポジトリの .crunch-code/prohibitions.json に、コマンドの形（git add -A）や場所の形（docs/internal/**）で書く。当たる操作はフルアクセスでも止まり、警告の画面でどうするかを聞く。リポジトリに CLAUDE.md や AGENTS.md があれば、新しいセッションの最初の指示で、そこから禁則事項の候補を出す。',
    'get.soon': 'オープンソース · MIT',
    'get.gh': 'GitHub でソースを見る',
    'badge.startHref': 'https://github.com/balaena01/crunch-code/blob/main/docs/guide/start.md',
    'badge.privacyHref': 'https://github.com/balaena01/crunch-code/blob/main/docs/guide/privacy.md',
    'get.h': '3行打てば、すぐに始められる。',
    'get.copy': 'コピー',
    'get.copied': 'コピー済み ✓',
    'get.copyFail': 'コピーできません',
    'get.note': 'ブラウザで開く。初めてのときは SETUP が出る。API キーがまだなくても、デモ用の AI で動きを試せる。',
    'foot.l': 'AI コーディングエージェントを、ゲームみたいに使えるハーネス。Windows・macOS・Linux で動く。',
    'foot.mascot': 'マスコット:',
    'foot.dev': '開発',
    'foot.support': '支援',
    'sup.h': 'カジノより、開発者に課金を。',
    'sup.p1': 'Crunch Code は無料で、これからも無料。役に立ったら、GitHub Sponsors で開発を応援できる。',
    'sup.play': 'ゲームの Cr は遊びのお金で、本物のお金では何も買えない。',
    'sup.p2': '見返りは、名誉と名前の掲載だけ。アプリは、支援者かどうかを確かめない。アカウントもテレメトリーもない。',
    'sup.btn': 'GitHub で支援する',
    'sup.pay': '支払いは GitHub で行う。このサイトはお金を扱わない。',
    'sup.plans': '月額のプラン',
    'sup.mo': '/ 月',
    'sup.t1': 'GitHub のスポンサーバッジ',
    'sup.t2': 'アプリのクレジットに名前',
    'sup.t3': 'ARENA のモンスターに名前',
    'sup.t4': 'このサイトに名前かロゴ',
    'sup.t5': 'このサイトと README にロゴ',
  };
  const EN = { 'sound.on': 'SOUND ON', 'get.copied': 'COPIED ✓', 'get.copyFail': 'COPY FAILED', 'boss.writing': 'Crunch Agent is writing what this command does…', 'gm.allowed': 'Allowed', 'gm.denied': 'Denied', 'gm.opened': 'Goes to #2 login-fix', 'trailer.title': 'Crunch Code trailer' };
  $$('[data-i18n]').forEach((el) => {
    if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.textContent;
  });
  $$('[data-i18n-attr]').forEach((el) => {
    const [attr, key] = el.dataset.i18nAttr.split(':');
    EN[key] = el.getAttribute(attr);
  });
  const onLang = [];
  const chosen = new URLSearchParams(location.search).get('lang') || store.get('lang');
  let lang = ['ja', 'en'].includes(chosen) ? chosen : ((navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en');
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
    // a TAP RUSH hit, as in the app: a sharp click, a body (wood / metal / glass, never the same twice in a
    // row), a low thump (and a sub from the second step), a note that climbs with the rush, then coins
    tap(n, s, crit, voice) {
      if (!soundOn) return;
      const W = 0.55 + s * 0.12 + (crit ? 0.4 : 0);
      const jit = (a) => 1 + (Math.random() - 0.5) * 2 * a;
      noise({ dur: 0.012, vol: 0.16 * W, f: 3600 + Math.random() * 1500, q: 0.7 });
      if (voice === 0) noise({ dur: 0.06 + 0.04 * W, vol: 0.22 * W, f: 900 + 200 * s, q: 1.4 });
      else if (voice === 1) [1, 2.76].forEach((m, i) => tone({ f: 420 * m * jit(0.02), type: 'sine', dur: 0.12 + 0.05 * W, vol: (0.05 - i * 0.02) * W }));
      else tone({ f: 1760 * jit(0.03), f2: 1320, type: 'sine', dur: 0.12, vol: 0.05 * W });
      tone({ f: 150, f2: 55, type: 'sine', dur: 0.09 + 0.03 * s, vol: 0.2 * W });
      if (s >= 2 || crit) tone({ f: 70, f2: 34, type: 'sine', dur: 0.22 + 0.05 * s, vol: 0.12 + 0.04 * s + (crit ? 0.1 : 0) });
      const step = (n - 1) % 15;
      const P = [0, 2, 4, 7, 9];
      const semi = 12 * Math.floor((7 + step) / 5) + P[(7 + step) % 5] + 12;
      tone({ f: 261.63 * Math.pow(2, semi / 12), type: 'triangle', dur: 0.16, vol: 0.04, t: 0.005 });
      const coins = 1 + s + (crit ? 4 : 0);
      for (let i = 0; i < coins; i++) {
        const f = 2100 + Math.random() * 1400 + step * 60;
        tone({ f, f2: f * 1.18, type: 'triangle', dur: 0.09, vol: 0.028, t: 0.008 + i * 0.022 + Math.random() * 0.01 });
      }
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

  // ── TAP RUSH: a tap on the arena pays, as in the app. Taps less than 1 s apart count up; each step multiplies
  // what a tap is worth and makes the hit heavier (knock-back away from the finger, a flash, more sparks and
  // coins, a bigger number, a fuller sound). With reduced motion only the number, the sound and the counter stay.
  const RUSH = [
    { at: 0, mult: 1, name: '' },
    { at: 8, mult: 1.5, name: 'RUSH' },
    { at: 20, mult: 2, name: 'BARRAGE' },
    { at: 40, mult: 3, name: 'FEVER' },
    { at: 70, mult: 4, name: 'OVERDRIVE' },
    { at: 110, mult: 6, name: 'GOD HAND' },
  ];
  const rushStep = (n) => RUSH.reduce((s, r, i) => (n >= r.at ? i : s), 0);
  const STEP_VAR = ['--ink', '--cyan', '--mint', '--red', '--gold'];
  const stepColor = (s) => (s >= 5 ? `hsl(${Math.round((performance.now() / 4) % 360)},100%,66%)` : css(STEP_VAR[s]));
  const rushEl = $('#rush');
  const tapHint = $('.tap-hint');
  const rush = { n: 0, at: 0, step: 0, voice: -1, shape: -1, hide: 0 };
  function showRush() {
    if (!rushEl) return;
    const ja = lang === 'ja';
    const st = RUSH[rush.step];
    const next = RUSH[rush.step + 1];
    rushEl.hidden = false;
    rushEl.style.setProperty('--rc', stepColor(rush.step));
    $('.rush-n', rushEl).textContent = ja ? `${rush.n} 連打` : `${rush.n} HITS`;
    $('.rush-m', rushEl).textContent = `×${st.mult}${st.name ? ` ${st.name}` : ''}`;
    $('.rush-next', rushEl).textContent = next ? (ja ? `${next.name} まであと ${next.at - rush.n}` : `${next.at - rush.n} to ${next.name}`) : 'MAX';
    const bar = $('.rush-bar i', rushEl);
    bar.style.animation = 'none';
    void bar.offsetWidth;
    bar.style.animation = '';
    clearTimeout(rush.hide);
    rush.hide = setTimeout(() => {
      rushEl.hidden = true;
      rush.step = 0;
    }, 1000);
  }
  function hitAt(x, y, text, s, col, crit) {
    const p = document.createElement('span');
    p.className = crit ? 'pop hitn crit' : 'pop hitn';
    p.textContent = text;
    // kept inside the arena: the number is centred on its x, so it stays clear of the edges
    const half = Math.min(90, pops.clientWidth / 2 - 4);
    p.style.left = `${Math.min(Math.max(x, half), pops.clientWidth - half)}px`;
    p.style.top = `${Math.max(16, y - 18)}px`;
    p.style.fontSize = `${Math.min(18 + s * 4 + (crit ? 8 : 0), pops.clientWidth / 9)}px`;
    p.style.color = col;
    p.style.textShadow = `0 0 10px ${col}`;
    pops.appendChild(p);
    setTimeout(() => p.remove(), 950);
    if (reduce) return;
    // the flash: three shapes, never the same twice in a row
    let shape = Math.floor(Math.random() * 3);
    if (shape === rush.shape) shape = (shape + 1) % 3;
    rush.shape = shape;
    const f = document.createElement('i');
    f.className = `hit h${shape}`;
    const size = 34 + s * 12 + (crit ? 30 : 0);
    f.style.cssText = `left:${x}px;top:${y}px;width:${size}px;height:${size}px;--hc:${col}`;
    pops.appendChild(f);
    setTimeout(() => f.remove(), 420);
  }
  function strike(ev) {
    if (ev.button > 0) return;
    const now = performance.now();
    rush.n = now - rush.at <= 1000 ? rush.n + 1 : 1;
    rush.at = now;
    const s = rushStep(rush.n);
    const up = s > rush.step;
    rush.step = s;
    const crit = Math.random() < 0.05;
    const gain = Math.max(1, Math.round(2 * RUSH[s].mult * (crit ? 5 : 1)));
    combo += 1;
    lastKey = now;
    power += gain;
    if (tapHint) tapHint.hidden = true;
    const r = stage.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    const col = crit ? css('--gold') : stepColor(s);
    hitAt(x, y, crit ? `CRIT +${gain}` : `+${gain}`, s, col, crit);
    let voice = Math.floor(Math.random() * 3);
    if (voice === rush.voice) voice = (voice + 1) % 3;
    rush.voice = voice;
    sfx.tap(rush.n, s, crit, voice);
    if (!reduce) {
      spawn(ev.clientX, ev.clientY, 6 + s * 4 + (crit ? 10 : 0), { colors: [col, css('--ink')], speed: 200 + s * 50, size: 3 + s * 0.4 });
      // the stage is knocked back, away from where the finger landed
      const k = crit ? 12 : 3 + s * 1.6;
      const dx = ((x - r.width / 2) / r.width) * 2;
      const dy = ((y - r.height / 2) / r.height) * 2;
      stage.animate([{ transform: `translate(${(-dx * k).toFixed(1)}px, ${(-dy * k).toFixed(1)}px)` }, { transform: 'none' }], { duration: 110 + s * 25, easing: 'cubic-bezier(.2, .9, .3, 1)' });
    }
    if (anim.name !== 'attack' || now - anim.t0 > 180) play('attack');
    if (up) {
      pop(pops, `${RUSH[s].name} ×${RUSH[s].mult}`, true, 50);
      sfx.coins(4 + s * 2);
      if (s >= 3 && !reduce) {
        document.body.classList.remove('shake');
        void document.body.offsetWidth;
        document.body.classList.add('shake');
      }
      if (s === 5) showCut('cutin-peak', 'GOD HAND!');
    }
    showRush();
    raise(tierOf(combo));
  }
  if (stage) {
    stage.addEventListener('pointerdown', strike);
    // iPhone: a quick second tap must not zoom (touch-action covers most browsers; this covers the rest)
    let lastEnd = 0;
    stage.addEventListener(
      'touchend',
      (e) => {
        const now = performance.now();
        if (now - lastEnd < 350) e.preventDefault();
        lastEnd = now;
      },
      { passive: false },
    );
  }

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
    {
      name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ npm test', risk: 'medium', shape: 'dragon',
      line: { en: 'Runs the tests named by the test script in package.json.', ja: 'package.json の test スクリプトで、テストを動かす。' },
    },
    { name: 'CODE GOLEM', tool: 'write_file', cmd: 'src/login.ts  +42 −3', risk: 'medium', shape: 'golem' },
    { name: 'RELIC WARDEN', tool: 'github/search_repositories', cmd: '{ "query": "crunch code" }', risk: 'medium', shape: 'warden' },
    {
      name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ rm -rf node_modules && npm ci', risk: 'high', shape: 'dragon',
      line: { en: 'Deletes node_modules, then installs the exact versions in package-lock.json again.', ja: 'node_modules を消して、package-lock.json に書かれた版で入れ直す。' },
    },
  ];
  // a command's boss gets one line on what it does, a moment after it opens (the app's backstage model)
  const bossLine = $('#boss-line');
  let lineTimer = 0;
  let lineShown = false;
  function showLine() {
    if (!bossLine) return;
    const b = BOSSES[bi];
    bossLine.hidden = !b.line;
    if (!b.line) return;
    bossLine.classList.toggle('pending', !lineShown);
    bossLine.lastElementChild.textContent = lineShown ? b.line[lang] || b.line.en : tr('boss.writing');
  }
  onLang.push(showLine);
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
    clearTimeout(lineTimer);
    lineShown = false;
    showLine();
    if (b.line) lineTimer = setTimeout(() => {
      lineShown = true;
      showLine();
    }, 1800);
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
    clearTimeout(lineTimer); // answered first: the line is not written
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

  // ── GameMaster's chat: a card answered there, as in the app ───────────
  const gmc = $('#gmc');
  if (gmc) {
    const st = $('#gmc-st');
    let gmTimer = 0;
    const setState = (state, key) => {
      gmc.dataset.state = state;
      st.dataset.i18n = key;
      st.textContent = tr(key);
    };
    gmc.addEventListener('click', (e) => {
      const btn = e.target.closest('.ab');
      if (!btn || gmc.dataset.state !== 'wait') return;
      const d = btn.dataset.d;
      setState(d, d === 'allow' ? 'gm.allowed' : d === 'deny' ? 'gm.denied' : 'gm.opened');
      if (d === 'allow') {
        const r = gmc.getBoundingClientRect();
        sfx.parry();
        spawn(r.left + r.width / 2, r.top + r.height / 2, 24, { colors: [css('--lemon'), '#fff', css('--acc')], speed: 300 });
      } else if (d === 'deny') sfx.dodge();
      if (d !== 'open') {
        combo += 4;
        lastKey = performance.now();
        raise(Math.max(tierOf(combo), 1));
      }
      clearTimeout(gmTimer);
      gmTimer = setTimeout(() => setState('wait', 'gm.wait'), d === 'open' ? 1400 : 2400);
    });
  }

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
      copy.dataset.i18n = 'get.copied';
      sfx.coins(4);
    } catch {
      copy.dataset.i18n = 'get.copyFail';
    }
    copy.textContent = tr(copy.dataset.i18n);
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

  // ── the trailer (TRAILER at the top): a poster and ▶ until it is pressed ──
  // Nothing of YouTube (no iframe, no picture, no script) loads before the press; then the poster becomes a
  // youtube-nocookie.com iframe that plays at once. No id: the section and its button stay hidden.
  const trailerSec = $('#trailer');
  if (trailerSec) {
    const idOk = (id) => /^[A-Za-z0-9_-]{6,20}$/.test(id || '');
    const tried = new URLSearchParams(location.search).get('trailer');
    const trailerId = () => {
      if (idOk(tried)) return tried;
      const id = TRAILER[lang] || TRAILER.en || TRAILER.ja;
      return idOk(id) ? id : '';
    };
    const frame = $('#tv-frame');
    const poster = $('#tv-play');
    const showTrailer = () => {
      const id = trailerId();
      trailerSec.hidden = !id;
      const cta = $('#cta-trailer');
      if (cta) cta.hidden = !id;
      // the language changed while one plays, and the other language has its own video: back to the poster
      if (trailerSec.dataset.playing && trailerSec.dataset.playing !== id) {
        delete trailerSec.dataset.playing;
        frame.replaceChildren(poster);
      }
    };
    onLang.push(showTrailer);
    poster.addEventListener('click', () => {
      const id = trailerId();
      if (!id) return;
      const f = document.createElement('iframe');
      f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&playsinline=1&hl=${lang}`;
      f.title = tr('trailer.title');
      f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      f.allowFullscreen = true;
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      trailerSec.dataset.playing = id;
      frame.replaceChildren(f);
      f.focus();
    });
  }

  // ── GitHub Sponsors (SPONSOR_URL at the top): the SUPPORT section and the footer's "Support" link ──
  // A plain link to GitHub: nothing of GitHub (no button iframe, no picture, no script) loads on this page.
  // No URL: both stay hidden. ?sponsor=1 shows them with the expected URL, to try the layout before approval.
  {
    const urlOk = (u) => /^https:\/\/github\.com\/sponsors\/[A-Za-z0-9-]+\/?$/.test(u || '');
    const tried = !urlOk(SPONSOR_URL) && new URLSearchParams(location.search).get('sponsor') === '1';
    const url = urlOk(SPONSOR_URL) ? SPONSOR_URL : tried ? 'https://github.com/sponsors/balaena01' : '';
    if (url) {
      const sec = $('#support');
      if (sec) {
        $('#sponsor-btn').href = url;
        sec.hidden = false;
      }
      $$('.foot-sup').forEach((s) => {
        // on the changelog page, keep the trial flag so the link lands on a visible section
        if (tried) s.querySelector('a').href = '/legacy/?sponsor=1#support';
        s.hidden = false;
      });
    }
  }

  // ── changelog (changelog.json), as a quest log ────────────────────────
  const cl = $('#changelog');
  if (cl) {
    const ICON = { swarm: 'flow', kernel: 'shield', boss: 'skull', equip: 'chest', skill: 'card', raid: 'sword', gm: 'crown', game: 'trophy', phone: 'bell', ui: 'spark', fix: 'check', speed: 'bolt', start: 'star' };
    let days = null;
    const render = () => {
      if (!days) return;
      cl.innerHTML = '';
      for (const d of days) {
        const sec = document.createElement('section');
        sec.className = 'cl-day panel';
        sec.id = 'day-' + d.date;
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
    drawParts(dt);
    requestAnimationFrame(frame);
  }
  applyLang();
  showSound();
  requestAnimationFrame(frame);
})();
