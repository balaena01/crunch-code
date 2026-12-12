// The arena earns seven colour levels. Reading the page unlocks them too.
(() => {
  'use strict';
  const ICONS = {
    skull: ["................","................","................",".....######.....","....#......#....","...#........#...","...#.##..##.#...","...#.##..##.#...","...#........#...","....#..##..#....",".....#....#.....",".....#.##.#.....",".....######.....","................","................","................"],
    sword: ["................",".......##.......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","......#++#......","...##########...","...##########...",".......##.......",".......##.......","......####......","................","................"],
    shield: ["................","................","...##########...","...#........#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#.++++++.#...","...#..++++..#...","....#.++++.#....",".....#.++.#.....","......#..#......",".......##.......","................","................","................"],
    merge: ["................","................","...##......##...","...##......##...","...##......##...","....##....##....",".....##..##.....","......####......",".......##.......",".......##.......",".......##.......",".......##.......",".......##.......","................","................","................"],
    crown: ["................","................","................","..#....##....#..","..##..####..##..","..###.####.###..","..############..","..############..","..############..","................","..############..","................","................","................","................","................"],
    bag: ["................",".....######.....","....#......#....","....#......#....","..############..","..#++++++++++#..","..#++++++++++#..","..############..","..#..........#..","..#...####...#..","..#...#..#...#..","..#...####...#..","..#..........#..","..############..","................","................"],
    check: ["................","................","................","................",".............##.","............###.","...........###..",".##.......###...",".###.....###....","..###...###.....","...###.###......","....#####.......",".....###........","................","................","................"],
    lock: ["................","................","......####......",".....#....#.....",".....#....#.....",".....#....#.....","...##########...","...#++++++++#...","...#+++##+++#...","...#+++##+++#...","...#++++#+++#...","...#++++++++#...","...##########...","................","................","................"],
    keyboard: ["................","................","................",".##############.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#.#.#.#.#.#..#.",".#............#.",".#..########..#.",".#............#.",".##############.","................","................","................","................"],
    bell: ["................","................",".......##.......",".....######.....","....#......#....","....#......#....","....#......#....","...#........#...","...#........#...","..#..........#..","..############..",".......##.......","................","................","................","................"],
    scroll: ["................","................","..###########...",".#...........#..","..###########...","...#.......#....","...#.#####.#....","...#.......#....","...#.#####.#....","...#.......#....","...#.####..#....","..###########...",".#...........#..","..###########...","................","................"],
    spark: ["................",".......#........",".......#........","......###.......","...#########....","......###.......",".......#........",".......#.....#..","............###.",".............#..","...#............","..###...........","...#............","................","................","................"],
    chest: ["................","................","...##########...","..#++++++++++#..","..#++++++++++#..","..############..","..#....##....#..","..#...####...#..","..#....##....#..","..#..........#..","..#..........#..","..############..","................","................","................","................"],
    eye: ["................","................","................","................",".....######.....","...##......##...","..#....##....#..",".#....####....#.",".#....####....#.","..#....##....#..","...##......##...",".....######.....","................","................","................","................"],
    mic: ["................","......####......",".....#....#.....",".....#.++.#.....",".....#.++.#.....",".....#.++.#.....","...#.#....#.#...","...#..####..#...","....#......#....",".....######.....",".......##.......",".......##.......",".....######.....","................","................","................"],
    flow: ["................","................","..######........","..#....#........","..######........",".....#..........",".....#..........",".....#####......",".........#......",".......######...",".......#....#...",".......######...","................","................","................","................"],
    star: ["................","................",".......##.......","......####......","......####......",".##############.","..############..","...##########...","....########....","....########....","...####..####...","...###....###...","..##........##..","................","................","................"],
    chip: ["................","....#.#..#.#....","....#.#..#.#....","..############..","..#..........#..","###.########.###","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","..#.#++++++#.#..","###.########.###","..#..........#..","..############..","....#.#..#.#....","....#.#..#.#....","................"],
    globe: ["................","................",".....######.....","...##..##..##...","..#...#..#...#..","..############..",".#....#..#....#.",".#....#..#....#.",".#....#..#....#.","..############..","..#...#..#...#..","...##..##..##...",".....######.....","................","................","................"],
    rocket: ["................",".......##.......","......####......",".....##..##.....",".....#.##.#.....",".....#.##.#.....",".....#....#.....","....##....##....","...###....###...","...#.######.#...","......#..#......",".....#.##.#.....","................","................","................","................"],
    pencil: ["................","............##..","...........#..#.","..........#..#..",".........#++#...","........#++#....",".......#++#.....","......#++#......",".....#++#.......","....#++#........","...#++#.........","..##.#..........","..###...........","..##............","................","................"],
    search: ["................","................","....####........","...#....#.......","..#......#......","..#......#......","..#......#......","..#......#......","...#....#.......","....####.##.....",".........###....","..........###...","...........###..","............##..","................","................"],
    bolt: ["................","................",".......#####....","......#####.....",".....#####......","....#####.......","...##########...","......#####.....",".....#####......","....#####.......","...####.........","..###...........","..#.............","................","................","................"],
    flag: ["................","................","..##............","..###########...","..##++++++++....","..##+++++++.....","..##++++++++....","..###########...","..##............","..##............","..##............","..##............","..##............","..##............","................","................"],
    orb: ["................","................",".....######.....","....#......#....","...#..##....#...","...#.#......#...","...#........#...","...#........#...","....#......#....",".....######.....","....########....","...##########...","................","................","................","................"],
    cross: ["................","................","................","..##........##..","..###......###..","...###....###...","....###..###....",".....######.....","......####......",".....######.....","....###..###....","...###....###...","..###......###..","..##........##..","................","................"],
    timer: ["................","......####......",".......##.......",".....######.....","....#......#....","...#...#....#...","...#...#....#...","...#...###..#...","...#........#...","...#........#...","....#......#....",".....######.....","................","................","................","................"],
    card: ["................","...##########...","...#........#...","...#.+......#...","...#........#...","...#...##...#...","...#..####..#...","...#.######.#...","...#..####..#...","...#...##...#...","...#........#...","...#......+.#...","...#........#...","...##########...","................","................"],
    trophy: ["................","...##########...",".###++++++++###.",".#.#++++++++#.#.",".#.#++++++++#.#.","..##++++++++##..","....#++++++#....",".....#++++#.....","......####......",".......##.......",".......##.......",".....######.....","....########....","....########....","................","................"],
    queue: ["................","................","................","..############..","..############..","................","..########......","..########......","................","..####..........","..####..........","................","................","................","................","................"],
    medal: ["................","....#......#....","....##....##....",".....##..##.....","......####......",".....######.....","....#......#....","...#..####..#...","...#.#++++#.#...","...#.#++++#.#...","...#..####..#...","....#......#....",".....######.....","................","................","................"],
    file: ["................","................","....######......","....#....##.....","....#....#.#....","....#....####...","....#.......#...","....#.###...#...","....#.......#...","....#.#####.#...","....#.......#...","....#.####..#...","....#.......#...","....#########...","................","................"],
  };
  ICONS.heart = ['................', '................', '...###....###...', '..#####..#####..', '.##++##########.', '.#++###########.', '.##############.', '..############..', '...##########...', '....########....', '.....######.....', '......####......', '.......##.......', '................', '................', '................'];
  ICONS.play = ['................', '................', '....#...........', '....###.........', '....#####.......', '....#######.....', '....#########...', '....##########..', '....##########..', '....#########...', '....#######.....', '....#####.......', '....###.........', '....#...........', '................', '................'];

  // ── the trailer's YouTube video ids: set both IDs here (docs/website.md) ──
  // en / ja: the id for each language of the page (the part after "v=" in a YouTube URL). One alone is used for both.
  // Both empty: the trailer section and its button stay hidden. To try the section: ?trailer=<id>
  const TRAILER = { en: 'B6iIaIlOc2I', ja: 'rmmU75nCOUE' };

  // ── GitHub Sponsors: set the profile URL here (docs/website.md) ──
  // Put the page's URL here once GitHub has approved it (https://github.com/sponsors/<name>).
  // Empty: the SUPPORT section and the footer's "Support" link stay hidden. To try them: ?sponsor=1
  const SPONSOR_URL = 'https://github.com/sponsors/balaena01';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let reduce = motion.matches;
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
    'cl.workflows': "テスト、レビュー、承認の手順を保存。",
    'cl.gm': "独立レビューを依頼。",
    'cl.mouse': "Windows、macOS、Linux に対応。",

    'boss.time': "時間制限なし。ゆっくり選べる。",
    'kernel.s': "同じファイルを2つのタスクが同時に持つことはない。取り上げられたあとのタスクから届いた結果は断る。",
    'kernel.d': "「だれがだれを待つか」をたどって、あるタスクから同じタスクに戻ることはない。",
    'kernel.p': "終わっていない仕事があれば、タスクの状態を進める操作がすぐ通る。通らないのは、試す回数の上限に達したときと、待つものがもう来ないときだけ。",
    'kernel.c': "互いを待たない2つのタスクへの操作は、どちらを先にしても通り、同じ状態になる。",
    'kernel.details': "カーネルはどんなルールを確かめる？",
    'kernel.audit': "Lean 4 での検証例",
    'kernel.source': "31 件の検証を見る ↗",

    'phone.p2': "サインイン付きの LAN 接続も設定できる。バトルや Cr、SHOP で買ったものは PC とスマホで共通。",
    'phone.board': "PC の PARTY SELECT を拡大",
    'phone.report': "スマホの RAID REPORT を拡大",
    'phone.img': "サンプルデータを使ったアプリの画面。画像を選ぶと拡大できる。",
    'phone.zoom': "拡大",
    'hero.review': "レビューもマージの承認も、ひとつの画面で。",
    'demo': "デモ · AI への送信なし",
    'raid.choose': "依頼の例",
    'raid.q0': "ログイン修正",
    'raid.q1': "ダークモード",
    'raid.q2': "検索",
    'raid.run': "レイド開始",
    'raid.skip': "まとめない",
    'raid.options': "アプリで担当を決めるには？",
    'raid.link': "PARTY の使い方 ↗",
    'raid.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/party.md",
    'tv.h': "打つほど、COMBO。",
    'tv.p': "打つほど COMBO がたまる。バトルは全部のセッションでひとつ。AI が何をしているかで、ARENA の演出が変わる。",
    'tv.link': "上の ARENA で遊ぶ ↑",
    'features.h': "Crunch Code の機能",
    'nav.gear': "装備とスキル",
    'nav.phone': "スマホ",
    'nav.more': "ほかの機能",
    'wf.h': "いつもの手順を保存する。",
    'wf.p1': "GUILD → WORKFLOWS で手順を組める。たとえば、テストを並列で動かし、別の AI に差分のレビューを頼んで、承認を待つ。",
    'wf.p2': "Dry Run で実行前に確認できる。画面のボタンや /workflow で実行でき、GameMaster にも頼める。失敗した項目だけやり直して、続きから再開できる。",
    'wf.sh': "コマンドの並列実行と接続確認には Crunch Sh が必要。",
    'wf.demo': "手順の例",
    'wf.title': "リリース前の確認",
    'wf.batch': "並列実行",
    'wf.review': "変更差分をレビュー",
    'wf.gate': "承認待ち",
    'wf.confirm': "次の手順に進みますか？",
    'wf.preview': "プレビュー（Dry Run）",
    'wf.dry': "並列実行 3 件、レビュー 1 件、承認 1 件。並列実行には Crunch Sh を使う。まだ実行していません。",
    'gm.review': "別の AI に独立レビューを頼む",
    'gm.audit': "差分・設計案・リリースノートなどを、読み取り専用の一時セッションで確認する。別の提供元の AI を優先する。指摘を直してレビューを閉じても、記録は残る。",
    'gm.guide': "GameMaster の使い方 ↗",
    'gm.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/gamemaster.md",
    'mouse.h': "AI ごとにカーソルを持てる。",
    'mouse.p1': "セッションにウィンドウを割り当てると、AI がボタンなどを調べて操作できる。自分のマウスはそのまま使える。",
    'mouse.p2': "使う PC で、SETUP または OPTIONS → EXTENSIONS から追加できる。AI セッションへの自動接続は、初めはオフ。",
    'mouse.cap': "対応環境",
    'mouse.win': "通常のアプリが対象。管理者権限のウィンドウや、権限を求める UAC の画面は操作できない。",
    'mouse.mac': "操作には「アクセシビリティ」、撮影には「画面収録」の許可が必要。仮想画面に入力を隔離する機能は使えない。",
    'mouse.linux': "X11 と AT-SPI2 に対応。XTest で座標を指定できるのは、隔離した Xvfb・Xephyr の画面だけ。Wayland のみの環境では、対応ブラウザへの接続（CDP）や隔離画面を使う。",
    'boss.hazards': "止めたい操作を禁則事項にする",
    'boss.img': "アプリの警告画面。禁則事項に当たったコマンドが黄色く示されている。",
    'boss.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/approvals.md",
    'equip.link': "装備を追加する ↗",
    'equip.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/extensions.md",
    'kernel.link': "Swarm のしくみ ↗",
    'phone.link': "スマホから使う ↗",
    'more.work': "開発に使う機能",
    'more.play': "ARENA と報酬",
    'models.h': "いつもの AI を、そのまま。",
    'models.p': "Claude Code・Codex・Grok Build は、今のログインのまま動かせる。OpenAI 互換の API や、Ollama で動くローカルモデルも使える。",
    'models.link': "AI を接続する ↗",
    'models.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/sessions.md",
    'faq.guide': "ガイドを読む ↗",
    'faq.privacy': "外部に送るもの ↗",
    'faq.rules': "許可と承認について ↗",
    'get.win': "インストーラーに Node.js が含まれる。ダウンロードした .exe を開くと、インストールが始まる。",
    'get.releases': "配布ページを開く ↗",
    'get.source': "Git と Node.js 16.17 以上を用意して、次の 3 行を実行する。",
    'get.guide': "起動ガイド ↗",
    'get.project': "プロジェクトのバッジとライセンス",
    'cl.search': "更新履歴を検索",
    'cl.hint': "バージョンや機能名",
    'lost.h': "ページが見つかりません。",
    'lost.p': "ページが移動した可能性があります。トップや更新履歴から探せます。",
    'lost.home': "トップに戻る",
    'get.download': "Windows 版をダウンロード",
    'get.copyOk': "コマンド 3 行をコピーしました。",
    'get.copyFail': "選択した 3 行を手動でコピーしてください。",
    'boss.allowed': "今回のみ許可済み",
    'boss.trusted': "同じ条件の操作を許可済み",
    'boss.denied': "拒否済み",
    'gm.log': "入力の確認漏れを見つけました。テストの実行は承認待ちです。",
    'gm.close': "閉じる",
    'cl.error': "読み込めませんでした。GitHub Releases からも確認できます。",
    'cl.loading': "読み込み中…",
    'cl.matches': "該当する日付は {n} 件です。",
    'cl.single': "該当する日付は 1 件です。",
    'cl.empty': "一致する更新はありません。",
    'cl.notes': "リリースノート全文",
    'nav.main': "メインナビゲーション",
    'nav.menu': "メニュー",
    'nav.guide': "ガイド",
    'guide.url': "https://github.com/balaena01/crunch-code/blob/main/docs/guide/README.md",
    'nav.features': "機能",
    'hero.new': "新機能を見る",
    'hero.tag': "ひとつの指示で、複数のAIが動く。",
    'play.arena': "夜汐くじらをタップして COMBO をためる",
    'play.colors': "タップや入力で色が増える",
    'play.next': "次の色まであと {n} COMBO",
    'play.max': "全7段階クリア！",
    'play.steps': "色の段階",
    'agents.all': "ほかの AI も見る",
    skip: '本文へ',
    'nav.boss': 'ボス戦',
    'nav.raid': "レイド体験",
    'nav.kernel': 'カーネル',
    'nav.faq': 'FAQ',
    'nav.get': "始める",
    'sound.off': '音 OFF',
    'sound.on': '音 ON',
    'badge.license': 'ライセンス: MIT',
    'badge.node': 'Node 16.17 以上',
    'badge.deps': '依存パッケージなし',
    'badge.telemetry': '利用状況の送信なし',
    'badge.agents': "Claude Code、Codex、Grok Build、Antigravity とほか 10 個（試用）",
    'badge.runs': 'PC とスマホのブラウザで使える',
    'hero.lede': "Claude Code や Codex が実装とテストを分担。",
    'cta.get': "無料で始める",
    'cta.trailer': 'トレーラー',
    'trailer.yt': 'YouTube で再生されます',
    'trailer.play': 'トレーラーを再生する（YouTube）',
    'trailer.title': 'Crunch Code のトレーラー',
    'play.note': "ここに入力して COMBO をためる。入力内容は送信されません。",
    'play.ph': "打つほど COMBO",
    'play.tap': "タップ！",
    'agents.k': "使える AI",
    'agents.more': "この 11 種類のうち、本物の CLI で確かめたのは、今は Antigravity だけ。",
    'agents.trialK': "試用の AI（ACP）11 種類",
    'agents.mark': '試用',
    'nav.log': '更新履歴',
    'cl.h': '更新履歴',
    'cl.p': "新機能や修正、リリースを新しい順に。",
    'boss.h': "承認が必要なときは、ボスが出てくる。",
    'boss.p1': "コマンドの実行やファイルの編集、ツールの使用に承認が必要なとき、ボスが現れる。時間制限はないので、ゆっくり決めていい。",
    'boss.p2': "PARRY で今回だけ許可、DODGE で拒否。ALWAYS なら、同じ条件の操作を次から自動で許可する。",
    'boss.hz': '新しいセッションの最初の指示で、CLAUDE.md と AGENTS.md から禁則事項の候補を作る。どれを入れるかは自分で選ぶ。',
    'boss.writing': "コマンドの説明を作成中…",
    'boss.need': '承認が必要です',
    'boss.allow': "今回だけ許可",
    'boss.always': '常に許可',
    'boss.deny': "拒否",
    'raid.h': "3つの AI でレイドを試そう。",
    'raid.p1': "実装とテストを同時に進める。レビューの後、マージするか決めよう。",
    'raid.p2': "入力欄の下で PARTY をオンにする。AI がこれまでの会話をもとに計画を書く。どこまで任せるかは自分で選べる。担当ごとに作業フォルダ（Git worktree）が分かれ、レイド中も「聞く」で進み具合を確認できる。",
    'raid.m1': "計画も割り当ても自動で、すぐ始まる。",
    'raid.m2': "計画は自動。担当は自分で選ぶ。",
    'raid.m3': "タスクも担当も自分で選ぶ。",
    'gm.h': "ひとつのチャットで、セッションを管理。",
    'gm.p1': "GameMaster がセッションを作り、指示を送り、報告を読む。承認を求められたら、GameMaster のチャットで答えられる。",
    'gm.you': 'ログインのバグを直して、テストも足して。セッションは2つで',
    'gm.r1': 'セッションを作った · #2 login-fix',
    'gm.r3': 'セッションを作った · #3 login-tests',
    'gm.wait': '答えを待っている',
    'gm.noteH': 'GameMaster の見立て',
    'gm.note1': '自分のフォルダで、ログインのテストを動かすだけ。',
    'gm.note2': "パスワードが空のときを確かめる。",
    'gm.allow': '許可',
    'gm.deny': 'やめる',
    'gm.open': '開く',
    'gm.allowed': "許可済み",
    'gm.denied': "拒否済み",
    'gm.opened': "#2 login-fix の作業内容を表示中",
    'equip.h': "装備とスキル",
    'equip.p1': "GitHub などの MCP サーバーを「装備」として追加し、AI にツールを渡せる。AI に探してもらったり、作ってもらったりして、コードを読んでから入れられる。",
    'equip.p4': "よく使う手順は SKILL.md に保存して、/ で名前を指定して呼び出せる。くり返した手順からスキルの候補も出る。",
    'kernel.h': "検証済みのカーネル",
    'kernel.p1': "Lean 4 でルールを証明したカーネルが、タスクの依存関係やファイルの取り合いを確認する。RAID の既定は記録のみ。ルールを強制する設定もある。",
    'kernel.p2': "Swarm では、複数の AI がひとつの盤面にタスクを出し、引き受ける。操作には毎回カーネルの許可が必要。",
    'phone.h': "PC で指示して、スマホで確認。",
    'phone.p1': "PC で担当を決めたら、スマホから Tailscale で接続。通知をオンにすれば、PC から離れていてもボスに答えられる。",
    'more.h': "作業中も、待ち時間も。",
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
    'more.usage': "対応するサービスの使用量と上限を、直近 7 日間のグラフで確認できる。使い切る時刻の予測も出る。",
    'more.queue': "「次に回す」は今のターンのあとに送る。対応する AI には「今伝える」で作業中のターンに指示を足せる。",
    'more.diff': 'ファイルを変えたツールの行に「± DIFF」が付く。押すと、変わった行が横の列に出る（スマホでは STATUS のページ）。',
    'more.bonus': 'ボスが待っている間、バトルは冷めていく。答えると、冷めた分が段階的に戻る。許可なら BOSS DEFEAT BONUS、拒否なら DODGE BONUS。',
    'more.crunch': '自前のモデルで、会話がモデルの上限に近づくと、古いターンを要約1つにまとめ（CRUNCH）、ターンはそのまま続く。/compact ですぐにもできる。連携ハーネスが自分で圧縮したときも、LOG に同じ1行が出る。',
    'more.math': '返事の数式（$$ … $$、$ … $）は、LOG に数式で出る。PC でもスマホでも、ブラウザが描く。$5 や $HOME は文字のまま。',
    'more.casino': "AI が動いていないとき、ARENA で Cr のゲームができる。本物のお金で Cr は買えない。",
    'faq.h': 'よくある質問',
    'faq.q1': '無料？',
    'faq.a1': "Crunch Code は無料。MIT ライセンスでソースを公開している。使う AI によっては料金がかかる。",
    'faq.q2': '何が要る？',
    'faq.a2': "Windows x64 ならインストーラーを使える。ソースから動かす場合は、Git と Node.js 16.17 以上、ブラウザが必要。npm install は要らない。",
    'faq.q3': 'どのエージェントやモデルが使える？',
    'faq.a3': "Claude Code・Codex・Grok Build はログインしたまま使える。OpenAI 互換の API にも対応。Antigravity など 11 種類の AI は試用。",
    'faq.q4': 'コードは外に出る？',
    'faq.a4': "サーバーは自分の PC で動く。外部の AI を選ぶと、指示とともにファイルの中身やコマンドの出力を送ることがある。ツールも外部と通信することがある。",
    'faq.q5': 'カーネルのために Lean は要る？',
    'faq.a5': "要らない。ビルド済みのカーネルを取得して、ハッシュを確認する。Swarm と、ルールを強制する設定の RAID にはカーネルが必要。",
    'faq.q6': "演出を少なくできる？",
    'faq.a6': "できる。LITE は演出が少なめ。CALM なら音とバナーだけ。音は別にオフにできる。",
    'faq.q7': 'AI にさせたくない操作を、決めておける？',
    'faq.a7': "できる。許可モードを選び、止めたいコマンドや場所を禁則事項にする。条件に当たる依頼には警告が出る。AI によっては Crunch Code に聞かずにファイルを読むことがある。",
    'get.gh': 'GitHub でソースを見る',
    'badge.startHref': 'https://github.com/balaena01/crunch-code/blob/main/docs/guide/start.md',
    'badge.privacyHref': 'https://github.com/balaena01/crunch-code/blob/main/docs/guide/privacy.md',
    'get.h': "PC で始める。",
    'get.copy': "コピー",
    'get.copied': "コピー済み",
    'get.note': "初めて開くと、SETUP で AI の接続、モデル、拡張機能、演出を選べる。どれも飛ばせる。API キーがなくても、デモで動きを試せる。",
    'foot.mascot': "マスコット",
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
  const EN = {
    'play.next': '{n} more to the next color',
    'play.max': 'All 7 stages unlocked!',
    'sound.on': "Sound on",
    'get.copied': "Copied",
    'get.download': "Download for Windows",
    'get.copyOk': "All three commands copied.",
    'get.copyFail': "Copy the selected commands manually.",
    'boss.writing': "Preparing command summary…",
    'boss.allowed': "Allowed once",
    'boss.trusted': "Rule saved for matching requests",
    'boss.denied': "Request denied",
    'gm.allowed': "Allowed",
    'gm.denied': "Denied",
    'gm.opened': "Viewing #2 login-fix",
    'gm.log': "Found a missing check. Waiting to run the test.",
    'gm.close': "Close",
    'trailer.title': "Crunch Code trailer",
    'cl.error': "Could not load the log. Try GitHub Releases.",
    'cl.loading': "Loading…",
    'cl.matches': "{n} matching dates",
    'cl.single': "1 matching date",
    'cl.empty': "No matching entries.",
    'cl.notes': "Full release notes",
    'cl.workflows': "Save test, review and approval steps.",
    'cl.gm': "Ask for an independent review.",
    'cl.mouse': "Use it on Windows, macOS and Linux.",
  };
  $$('[data-i18n]').forEach((el) => {
    if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.textContent;
  });
  $$('[data-i18n-attr]').forEach((el) => {
    const [attr, key] = el.dataset.i18nAttr.split(':');
    EN[key] = el.getAttribute(attr);
  });
  const onLang = [];
  const stored = new URLSearchParams(location.search).get('lang') || store.get('lang');
  let lang = ['ja', 'en'].includes(stored) ? stored : ((navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en');
  const tr = (key) => (lang === 'ja' && JA[key]) || EN[key] || key;

  function applyLang() {
    root.lang = lang;
    $$('[data-i18n]').forEach((el) => (el.textContent = tr(el.dataset.i18n)));
    $$('[data-i18n-attr]').forEach((el) => {
      const [attr, key] = el.dataset.i18nAttr.split(':');
      el.setAttribute(attr, tr(key));
    });
    $$('#ladder li').forEach((li) => (li.textContent = STAGES[lang][+li.dataset.t]));
    const ja = lang === 'ja';
    $('#lang').innerHTML = ja ? '<b>JA</b> / EN' : 'JA / <b>EN</b>';
    $('#lang').setAttribute('aria-label', ja ? 'Switch to English' : '日本語に切り替える');
    document.title = root.dataset.page === 'changelog' ? tr('cl.h') + ' — Crunch Code'
      : root.dataset.page === '404' ? '404 — Crunch Code' : 'Crunch Code — ' + tr('hero.tag');
    showStage();
    onLang.forEach((fn) => fn());
  }

  const bar = $('.bar');
  const menu = $('#menu');
  const setMenu = (open) => {
    bar.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
  };
  menu.addEventListener('click', () => {
    const open = !bar.classList.contains('open');
    setMenu(open);
    if (open) $('#nav a').focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && bar.classList.contains('open')) {
      setMenu(false);
      menu.focus();
    }
  });
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) setMenu(false);
  });
  bar.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !bar.contains(e.relatedTarget)) setMenu(false);
  });
  matchMedia('(max-width: 960px)').addEventListener('change', () => setMenu(false));
  const hero = $('.hero');
  if (hero) new IntersectionObserver(([entry]) => {
    root.classList.toggle('past-hero', !entry.isIntersecting);
  }).observe(hero);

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
      if (!soundOn) return;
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
    if (!soundBtn) return;
    soundBtn.setAttribute('aria-pressed', String(soundOn));
    const span = $('span', soundBtn);
    span.dataset.i18n = soundOn ? 'sound.on' : 'sound.off';
    span.textContent = tr(span.dataset.i18n);
    soundBtn.title = span.textContent;
  }
  onLang.push(showSound);
  if (soundBtn) soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    store.set('sound', soundOn ? 'on' : 'off');
    showSound();
    if (master) master.gain.value = soundOn ? 0.5 : 0;
    if (soundOn) sfx.chime();
  });

  // ── particles ─────────────────────────────────────────────────────────
  const fx = $('#fx');
  const g = fx?.getContext('2d');
  let parts = [];
  // Leave the frame queue empty while the reader is away from the game.
  let scheduled = false;
  function wake() {
    if (!fx || scheduled) return;
    scheduled = true;
    requestAnimationFrame(frame);
  }
  motion.addEventListener('change', (event) => {
    reduce = event.matches;
    if (reduce) {
      parts = [];
      g?.clearRect(0, 0, innerWidth, innerHeight);
      stage?.getAnimations().forEach((animation) => animation.cancel());
    }
    wake();
  });
  function sizeFx() {
    if (!fx) return;
    const d = Math.min(2, window.devicePixelRatio || 1);
    fx.width = innerWidth * d;
    fx.height = innerHeight * d;
    g.setTransform(d, 0, 0, d, 0, 0);
  }
  sizeFx();
  addEventListener('resize', sizeFx);
  function spawn(x, y, n, { colors, speed = 220, grav = 600, life = 0.8, size = 3, kind = 'px', up = 0.6 } = {}) {
    if (reduce) return;
    const cs = colors || [css('--acc'), css('--ink')];
    for (let i = 0; i < n && parts.length < 420; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * up, life, max: life, size: size * (0.7 + Math.random() * 0.6), c: cs[i % cs.length], kind, spin: Math.random() * 6, grav });
    }
  }
  function rain(n) {
    if (reduce) return;
    const gold = css('--gold');
    for (let i = 0; i < n && parts.length < 420; i++) {
      parts.push({ x: Math.random() * innerWidth, y: -20 - Math.random() * 200, vx: (Math.random() - 0.5) * 60, vy: 120 + Math.random() * 160, life: 2.6, max: 2.6, size: 6 + Math.random() * 3, c: gold, kind: 'coin', spin: Math.random() * 6, grav: 420 });
    }
  }
  function drawParts(dt) {
    if (!parts.length) return;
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
  sheet.addEventListener('load', wake);
  if ($('#kujira')) sheet.src = '/assets/img/arena.png';
  const ROWS = { idle: [0, 4, 6, true], run: [1, 6, 12, true], attack: [2, 4, 12, false], hit: [5, 2, 10, false], win: [7, 4, 8, false] };
  const kcv = $('#kujira');
  const kg = kcv ? kcv.getContext('2d') : null;
  if (kg) kg.imageSmoothingEnabled = false;
  let anim = { name: 'idle', t0: performance.now() };
  let runUntil = 0;
  const play = (name) => (anim = { name, t0: performance.now() });
  let lastSprite = -1;
  function drawKujira(now) {
    if (!kg || !sheet.complete || !sheet.naturalWidth) return;
    if (anim.name === 'idle' && now < runUntil) play('run');
    if (anim.name === 'run' && now >= runUntil) play('idle');
    const [row, frames, fps, loop] = ROWS[reduce ? 'idle' : anim.name];
    let f = Math.max(0, Math.floor(((now - anim.t0) / 1000) * fps));
    if (!loop && f >= frames) {
      if (f < frames + fps * 0.6) f = frames - 1; // hold the last frame a moment
      else {
        play('idle');
        return drawKujira(now);
      }
    }
    f = loop ? f % frames : Math.min(f, frames - 1);
    if (reduce) f = 0;
    if (lastSprite === row * 10 + f) return;
    lastSprite = row * 10 + f;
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
  function addCombo(n, now = performance.now()) {
    combo += n;
    lastKey = now;
    wake();
  }
  // other pages start with the colour already earned on the top page
  if (root.hasAttribute('data-keep-tier')) {
    tier = Math.min(6, Math.max(0, parseInt(store.get('tier'), 10) || 0));
    root.dataset.tier = String(tier);
  }
  const el = {
    combo: $('#combo'), mult: $('#mult'), heat: $('#heat'), power: $('#power'), stagename: $('#stagename'),
    tip: $('#color-tip'),
    hcombo: $('#hud-combo'), hmult: $('#hud-mult'), hheat: $('#hud-heat'), hstage: $('#hud-stage'),
  };
  const mult = () => 1 + combo / 25;
  const put = (e, v) => e && (e.textContent = v);
  const width = (e, v) => e && (e.style.width = v);
  function showNextColor() {
    if (!el.tip) return;
    const label = tier === TH.length - 1 ? tr('play.max')
      : combo > 0 ? tr('play.next').replace('{n}', Math.ceil(TH[tier + 1] - combo)) : tr('play.colors');
    if (el.tip.textContent !== label) put(el.tip, label);
  }
  function showStage() {
    showNextColor();
    if (el.stagename) root.style.setProperty('--earned', (tier / 6 * 100) + '%');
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
    const pastHero = root.classList.contains('past-hero');
    const key = `${c}|${m}|${Math.round(heat)}|${power}|${pastHero}`;
    if (key === shown) return;
    shown = key;
    const hud = $('.hud');
    if (hud) hud.hidden = !c || !pastHero;
    put(el.combo, c);
    put(el.hcombo, c);
    put(el.mult, m);
    put(el.hmult, m);
    width(el.heat, `${heat}%`);
    width(el.hheat, `${heat}%`);
    put(el.power, power);
    showNextColor();
  }

  const wash = $('#colorwash');
  const cutin = $('#cutin');
  const CUTS = { 1: ['cutin-go', 'GO!'], 4: ['cutin-peak', 'PEAK!'], 6: ['cutin-win', 'RAINBOW MAX!'] };
  let lastCut = -Infinity;
  function colorUp(t, celebrate) {
    root.dataset.tier = String(t);
    showStage();
    if (reduce || !celebrate) return;
    $('.cw-label', wash).textContent = `COLOR UP · ${STAGES[lang][t]}`;
    wash.classList.remove('on');
    void wash.offsetWidth;
    wash.classList.add('on');
    sfx.colorUp(t);
    rain(18 + t * 6);
    play('win');
    document.body.classList.remove('shake');
    void document.body.offsetWidth;
    document.body.classList.add('shake');
    const cut = CUTS[t];
    if (cut) showCut(cut[0], cut[1]);
  }
  function showCut(img, text) {
    const now = performance.now();
    if (reduce || !cutin || now - lastCut < 3400) return;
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
  function raise(t, celebrate = true) {
    if (t <= tier) return;
    tier = Math.min(6, t);
    store.set('tier', String(tier));
    colorUp(tier, celebrate);
  }

  function pop(host, text, big = false, x = null) {
    if (reduce) return;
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
    addCombo(n);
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
    if (e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    const t = e.target;
    if (t && (t.closest('input, textarea, button, a, select, summary, [contenteditable]'))) return;
    if (box && stage.getBoundingClientRect().bottom > 100) box.focus({ preventScroll: true });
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
      if (tapHint) tapHint.hidden = false;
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
    addCombo(1, now);
    power += gain;
    if (tapHint) tapHint.hidden = true;
    const r = stage.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    const col = crit ? css('--gold') : stepColor(s);
    if (!reduce) hitAt(x, y, crit ? `CRIT +${gain}` : `+${gain}`, s, col, crit);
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
    for (let i = 0; i < 30; i++) {
      const dot = document.createElement('i');
      dot.style.left = Math.random() * 100 + '%';
      dot.style.top = 58 + Math.random() * 41 + '%';
      dot.style.animationDelay = -Math.random() * 4 + 's';
      $('.motes').append(dot);
    }
    // Scrolling a phone cancels the pointer before release. Only score taps.
    stage.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') strike(e); });
    stage.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') strike(e); });
    stage.addEventListener('click', (e) => {
      if (e.detail) return;
      const r = stage.getBoundingClientRect();
      strike({ clientX: r.left + r.width / 2, clientY: r.top + r.height * .6 });
    });
    // iPhone: a quick second tap must not zoom (touch-action covers most browsers; this covers the rest)
    let lastEnd = 0;
    stage.addEventListener(
      'touchend',
      (e) => {
        // A swipe already owned by the browser must finish as a scroll.
        if (!e.cancelable) {
          lastEnd = 0;
          return;
        }
        const now = performance.now();
        if (lastEnd && now - lastEnd < 350) e.preventDefault();
        lastEnd = now;
      },
      { passive: false },
    );
  }

  // Keep even a tall first viewport monochrome. Unlock the first palette
  // while the harbour is still visible, then follow the reader's progress.
  if (hero) {
    const floors = $$('[data-floor]');
    const progress = () => {
      if (tier >= 6) return;
      const y = scrollY;
      if (y < 96) return;
      const line = Math.min(innerHeight * .66, 620);
      let floor = 1;
      for (const section of floors) {
        if (section.getBoundingClientRect().top > line) break;
        floor = +section.dataset.floor;
      }
      raise(floor, false);
    };
    addEventListener('scroll', progress, { passive: true });
    addEventListener('resize', progress);
    progress();
  }

  // Local demonstration. The two workers share a start, review waits for both, and only the visitor can merge.
  const raid = $('.raid-board');
  if (raid) {
    const quests = {
      en: [
        ['Fix login and test the empty password case.', 'Reject blank passwords', 'Test empty input', 'Check login changes'],
        ['Add dark mode and remember my choice.', 'Add a theme switch', 'Test saved preferences', 'Check contrast'],
        ['Show matching files as I type.', 'Filter file names', 'Test an empty search', 'Review search results'],
      ],
      ja: [
        ['ログインのバグを直して、パスワードが空のときのテストも足して。', '空のパスワードを拒否', '空欄のテストを追加', 'ログインの変更を確認'],
        ['ダークモードを追加して、設定を覚えておいて。', 'テーマの切り替えを追加', '設定の保存をテスト', '文字の見やすさを確認'],
        ['入力するたびに、一致するファイルを見せて。', 'ファイル名を絞り込み', '空欄での検索をテスト', '検索結果を確認'],
      ],
    };
    const labels = {
      en: {
        ready: 'Pick a task to begin.',
        work: 'Two agents are working in separate folders.',
        review: 'Both tasks passed. Checking the changes together…',
        gate: 'Review passed. Merge both changes?',
        merged: 'Both changes merged. Raid clear!',
        kept: 'No merge. Both branches kept.',
        start: 'Start raid', merge: 'Merge changes', again: 'Try again', running: 'In progress',
        statuses: ['Ready', 'Working', 'Waiting', 'Done'],
      },
      ja: {
        ready: '依頼を選んで開始。',
        work: '2つの AI が別々のフォルダで作業中。',
        review: '2件とも完了。変更をまとめてレビュー中…',
        gate: 'レビュー合格。2件の変更をマージしますか？',
        merged: '2件ともマージ済み。レイドクリア！',
        kept: 'マージせず、両方のブランチを残しました。',
        start: 'レイド開始', merge: 'マージする', again: 'もう一度', running: '進行中',
        statuses: ['準備完了', '作業中', '待機中', '完了'],
      },
    };
    const run = $('#run');
    const skip = $('#skip-merge');
    const choices = $$('[data-quest]');
    const workers = $$('.worker', raid);
    let pick = 0;
    let phase = 'ready';
    const busy = () => phase === 'work' || phase === 'review';
    const draw = () => {
      const words = labels[lang];
      const task = quests[lang][pick];
      const states = { ready: [0, 0, 2], work: [1, 1, 2], review: [3, 3, 1] }[phase] || [3, 3, 3];
      raid.dataset.phase = phase;
      put($('#objective'), task[0]);
      put($('#report'), words[phase]);
      choices.forEach((button, i) => {
        button.setAttribute('aria-pressed', String(i === pick));
        button.disabled = busy() || phase === 'gate';
      });
      workers.forEach((worker, i) => {
        worker.dataset.status = states[i];
        put($('.state', worker), words.statuses[states[i]]);
        put($('.job b', worker), task[i + 1]);
      });
      skip.hidden = phase !== 'gate';
      run.setAttribute('aria-disabled', String(busy()));
      put($('span', run), busy() ? words.running : phase === 'gate' ? words.merge : phase === 'ready' ? words.start : words.again);
    };
    const setPhase = (next) => {
      phase = next;
      draw();
    };
    choices.forEach((button, i) => button.addEventListener('click', () => {
      pick = i;
      setPhase('ready');
      sfx.key(1);
    }));
    skip.addEventListener('click', () => {
      setPhase('kept');
      run.focus({ preventScroll: true });
      sfx.dodge();
    });
    run.addEventListener('click', () => {
      if (busy()) return;
      if (phase === 'gate') {
        setPhase('merged');
        sfx.parry();
        const r = run.getBoundingClientRect();
        spawn(r.left + r.width / 2, r.top, 52, { colors: [css('--sea'), css('--gold'), css('--pink')], speed: 275 });
        addCombo(12);
        raise(Math.max(2, tierOf(combo)));
        return;
      }
      if (phase !== 'ready') return setPhase('ready');
      setPhase('work');
      sfx.chime();
      setTimeout(() => setPhase('review'), 1450);
      setTimeout(() => setPhase('gate'), 2700);
    });
    onLang.push(draw);
  }

  // ── the boss fight ────────────────────────────────────────────────────
  const BOSSES = [
    {
      name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ npm test', risk: 'medium', shape: 'dragon',
      line: { en: 'Runs the tests named by the test script in package.json.', ja: 'package.json の test スクリプトで、テストを動かす。' },
    },
    {
      name: 'CODE GOLEM', tool: 'write_file', cmd: 'src/login.ts  +42 −3', risk: 'medium', shape: 'golem',
      hint: { en: 'Updates the login form to check for empty input.', ja: 'ログインフォームに空欄のチェックを追加する。' },
    },
    {
      name: 'RELIC WARDEN', tool: 'github/search_repositories', cmd: '{ "query": "crunch code" }', risk: 'medium', shape: 'warden',
      hint: { en: 'Searches public repositories on GitHub.', ja: 'GitHub の公開リポジトリを検索する。' },
    },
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
    const pending = !!b.line && !lineShown;
    bossLine.classList.toggle('pending', pending);
    bossLine.lastElementChild.textContent = pending ? tr('boss.writing') : (b.line || b.hint)[lang];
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
    wake();
  }
  sizeBoss();
  addEventListener('resize', sizeBoss);
  function showBoss() {
    if (!bcv) return;
    const b = BOSSES[bi];
    const decision = $('#decision');
    delete decision.dataset.i18n;
    decision.textContent = '';
    $('#boss-name').textContent = b.name;
    $('#boss-title').textContent = b.tool;
    $('#boss-cmd').textContent = b.cmd;
    $('#boss-risk').textContent = `RISK ${b.risk.toUpperCase()}`;
    enc = { state: 'wait', at: performance.now() };
    buttons.removeAttribute('aria-busy');
    clearTimeout(lineTimer);
    lineShown = false;
    showLine();
    wake();
    if (b.line) lineTimer = setTimeout(() => {
      lineShown = true;
      showLine();
    }, 1800);
  }
  // Each tile is one half of a sprite, from the outer edge to the centre.
  // Render the mirrored pairs once, then move the layers in whole pixels.
  const tiles = {
    dragon: [
      '#...........',
      '#w#.........',
      '#wy#.......#',
      '#gyw#.....#a',
      '.#gyw#...#ap',
      '.#wgyw###apm',
      '..#ygyw#apmm',
      '...#dygspmms',
      '##..#dsmmmsx',
      '#a###spmmmsm',
      '.#pmmpsppmmm',
      '..#asmsxsspm',
      '...#ss#ex#ss',
      '..#pms#ew##s',
      '.#pmsxs#ew##',
      '..##sxss##sp',
      '....##s##myy',
      '.....#smmd#y',
      '....#smpmmmd',
      '....#s##xmss',
      '.....#wg####',
      '....#x#y#x#s',
      '....#s###xxx',
      '.....#sms#ww',
      '......#mms##',
      '.......#ssmm',
      '........####',
    ],
    wing: [
      '..............##',
      '............##ap',
      '..........##apmm',
      '........##apmmms',
      '......##apmmmsss',
      '....##apmmsssxx#',
      '..##apmssxx##xx#',
      '..#pmsxx###ss#xs',
      '.#pmsx##xsxxss#x',
      '.#msx#xxssxxxss#',
      '.#ms#xxssxxxxssx',
      '#ps#xxssxx##xssx',
      '#ps#xssxx#..##sx',
      '#ms#ssx##.....#x',
      '#ms##x#........#',
      '#sx..#..........',
      '##..............',
    ],
    golem: [
      '.......####',
      '.....##ppaa',
      '....#ppammg',
      '...#pamsmsd',
      '..##msx##sg',
      '..#pm##ss#x',
      '.#pm#gaas#s',
      '.#pm#ypps#m',
      '.#mm##ms##s',
      '##ssms##ssm',
      '#pm#ssssmss',
      '#ps#xxmmmss',
      '#sm#####xxx',
      '#sm##eee###',
      '#ss#xewweee',
      '.#x#xxeeee#',
      '.#ms#######',
      '..#smmppmpm',
      '..#dsm#x#mm',
      '...#ss#x#sm',
      '....#s#x#xs',
      '.....##x#xx',
      '.......####',
    ],
    armor: [
      '......####',
      '....##paam',
      '...#papmmm',
      '..#pmmsxss',
      '.#pmx#####',
      '#pmx#mmssx',
      '#ss#mmssxx',
      '###mmsxx##',
      '..#sxx##..',
      '...###....',
      '........##',
      '.....###pp',
      '....#pps#p',
      '...#ps#pm#',
      '...#m#ps#x',
      '...#s#ms#x',
      '....#x#x#x',
      '.....#####',
    ],
    warden: [
      '.............#',
      '............#w',
      '...........#wy',
      '..........#ygs',
      '....##...#ggsd',
      '....#p###sssmm',
      '....#apmm#pmmd',
      '.#..#pmm#ammsx',
      '.#p#.smpmmsx##',
      '..#am#msxx##ss',
      '..#ppmsx##xsss',
      '...#mxx#xssspm',
      '...#xx##xspmm#',
      '..#ms#xx##s#ew',
      '..#ps#xx##s#we',
      '..#ps#xxxss#ee',
      '.#pms#xxxxsx##',
      '.#ms##xxxxx#my',
      '#pms##mxxxx#pm',
      '#ms#.##sxxxx#s',
      '#s#.##m#sxxx##',
      '.#.#pmm##sxx##',
      '..#psmsxs#sx#s',
      '.#pmss###ss#sm',
      '.#ms#xps#xssmp',
      '#ms#.#ms#xgsyw',
      '#s#...#sx#sspm',
      '.#.....##.#msx',
      '..........##ss',
      '............##',
    ],
  };
  const skins = {
    dragon: ['#601e51', '#b12458', '#ef3965', '#ff786f', '#ffb774', '#83fff6'],
    golem: ['#50254c', '#98503b', '#ce7438', '#ffa949', '#ffda87', '#61ebff'],
    warden: ['#29184f', '#522ba0', '#8651e5', '#b093ff', '#ece1ff', '#68fff3'],
    elder: ['#561331', '#97173e', '#db1d48', '#f73250', '#ff7463', '#ffbf40'],
  };
  const cache = new Map();
  function tile(name, skin) {
    const key = name + skin;
    if (cache.has(key)) return cache.get(key);
    const [d, s, m, p, a, e] = skins[skin];
    const inks = { d, s, m, p, a, e, '#': '#070b19', x: '#1b112c', w: '#fffbe3', y: '#ffe26d', g: '#ffa136' };
    const rows = tiles[name];
    const image = document.createElement('canvas');
    image.width = rows[0].length;
    image.height = rows.length;
    const ctx = image.getContext('2d');
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!inks[row[x]]) continue;
        ctx.fillStyle = inks[row[x]];
        ctx.fillRect(x, y, 1, 1);
      }
    });
    cache.set(key, image);
    return image;
  }
  function drawEnemy(b, W, H, t) {
    const skin = b.risk === 'high' ? 'elder' : b.shape;
    const step = Math.max(1, Math.floor(Math.min(W / 57, (H - 34) / 30)));
    const bounce = Math.round(Math.sin(t * (skin === 'elder' ? 5 : 3)) * 1.5);
    const flap = Math.round(Math.sin(t * 4) * 2);
    const layer = (name, x, y) => {
      const img = tile(name, skin);
      bg.drawImage(img, x * step, (y + bounce) * step, img.width * step, img.height * step);
    };
    bg.imageSmoothingEnabled = false;
    for (let i = 0; i < 2; i++) {
      if (b.shape === 'dragon') layer('wing', -25, -7 + flap);
      if (b.shape === 'golem') layer('armor', -22, -7 - flap);
      layer(b.shape, -tiles[b.shape][0].length, -Math.floor(tiles[b.shape].length / 2));
      bg.scale(-1, 1);
    }
    if (b.shape === 'warden') {
      for (let i = 0; i < 6; i++) {
        const angle = t * 1.3 + i * Math.PI / 3;
        bg.fillStyle = i % 2 ? '#b093ff' : '#68fff3';
        bg.fillRect(Math.round(Math.cos(angle) * 21) * step, Math.round(Math.sin(angle) * 12) * step, step, step);
      }
    }
  }
  function drawBoss(now) {
    if (!bcv) return;
    const r = bcv.getBoundingClientRect();
    const W = r.width;
    const H = r.height;
    if (!W) return;
    const b = BOSSES[bi];
    const t = reduce ? 0 : now / 1000;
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
    if (reduce) {
      alpha = enc.state === 'wait' ? 1 : 0.2;
    } else if (enc.state === 'parry') {
      k = 1 - Math.min(1, since / 0.6) * 0.45;
      dy = -Math.min(1, since / 0.4) * 30;
      alpha = Math.max(0, 1 - since / 1.1);
    } else if (enc.state === 'dodge') {
      dx = Math.sin(Math.min(1, since / 0.25) * Math.PI) * -50;
      alpha = Math.max(0, 1 - since / 1.2);
    } else {
      k = Math.min(1, since / 0.35);
    }
    bg.save();
    bg.globalAlpha = alpha;
    bg.translate(Math.round(W / 2 + dx), Math.round(H * .45 + dy));
    bg.scale(k, k);
    bg.shadowColor = b.risk === 'high' ? css('--red') : skins[b.shape][2];
    bg.shadowBlur = 10 + 15 * parseFloat(css('--glow') || 0);
    drawEnemy(b, W, H, t);
    bg.restore();
    if (!reduce && enc.state === 'dodge' && since < 0.5) {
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
  }
  if (buttons) buttons.addEventListener('click', (e) => {
    const btn = e.target.closest('.ab');
    if (!btn || enc.state !== 'wait') return;
    const d = btn.dataset.d;
    buttons.setAttribute('aria-busy', 'true');
    const decision = $('#decision');
    decision.dataset.i18n = d === 'deny' ? 'boss.denied' : d === 'always' ? 'boss.trusted' : 'boss.allowed';
    put(decision, tr(decision.dataset.i18n));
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
    addCombo(6);
    raise(Math.max(tierOf(combo), 1));
    setTimeout(() => {
      bi = (bi + 1) % BOSSES.length;
      showBoss();
      sfx.boss();
    }, 1300);
  });
  if (buttons) buttons.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      $(e.key === 'Escape' ? '.dodge' : '[data-d="always"]', buttons).click();
    }
  });
  showBoss();

  // ── GameMaster's chat: a card answered there, as in the app ───────────
  const gmc = $('#gmc');
  if (gmc) {
    const st = $('#gmc-st');
    let gmTimer = 0;
    const opener = $('[data-d="open"]', gmc);
    const log = document.createElement('p');
    log.hidden = true;
    log.className = 'gm-sample';
    log.dataset.i18n = 'gm.log';
    $('.gmc-b').before(log);
    const setState = (state, key) => {
      gmc.dataset.state = state;
      for (const btn of $$('.ab', gmc)) btn.setAttribute('aria-disabled', String(state === 'allow' || state === 'deny'));
      st.dataset.i18n = key;
      st.textContent = tr(key);
    };
    gmc.addEventListener('click', (e) => {
      const btn = e.target.closest('.ab');
      if (!btn || !['open', 'wait'].includes(gmc.dataset.state)) return;
      if (btn === opener || !log.hidden) {
        log.hidden = !log.hidden;
        const label = $('b', opener);
        label.dataset.i18n = log.hidden ? 'gm.open' : 'gm.close';
        label.textContent = tr(label.dataset.i18n);
        opener.setAttribute('aria-expanded', String(!log.hidden));
        if (btn === opener) {
          setState(log.hidden ? 'wait' : 'open', log.hidden ? 'gm.wait' : 'gm.opened');
          return;
        }
      }
      const d = btn.dataset.d;
      setState(d, d === 'allow' ? 'gm.allowed' : 'gm.denied');
      if (d === 'allow') {
        const r = gmc.getBoundingClientRect();
        sfx.parry();
        spawn(r.left + r.width / 2, r.top + r.height / 2, 24, { colors: [css('--lemon'), '#fff', css('--acc')], speed: 300 });
      } else if (d === 'deny') sfx.dodge();
      addCombo(4);
      raise(Math.max(tierOf(combo), 1));
      clearTimeout(gmTimer);
      gmTimer = setTimeout(() => setState('wait', 'gm.wait'), 2400);
    });
  }

  // Keep shared #term links pointed at the expanded proof example.
  const proof = $('#term');
  if (proof) {
    const openProof = () => { if (location.hash === '#term') proof.open = true; };
    openProof();
    addEventListener('hashchange', openProof);
    $('summary', proof).addEventListener('click', () => {
      if (!proof.open) setTimeout(() => { if (proof.open) sfx.stamp(); }, reduce ? 0 : 530);
    });
  }

  // Report clipboard success only when the browser confirms the write.
  const copy = $('#copy');
  let copyTimer;
  if (copy) copy.addEventListener('click', async () => {
    copy.dataset.i18n = 'get.copy';
    const source = $('#install');
    const status = $('#copy-status');
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(source.textContent);
      status.dataset.i18n = 'get.copyOk';
      copy.dataset.i18n = 'get.copied';
      sfx.coins(4);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.dataset.i18n = 'get.copyFail';
    }
    put(status, tr(status.dataset.i18n));
    put(copy, tr(copy.dataset.i18n));
    copyTimer = setTimeout(() => {
      copy.dataset.i18n = 'get.copy';
      put(copy, tr('get.copy'));
      if (status.dataset.i18n === 'get.copyOk') {
        delete status.dataset.i18n;
        put(status, '');
      }
    }, 2800);
  });

  $('#lang').addEventListener('click', () => {
    lang = lang === 'ja' ? 'en' : 'ja';
    store.set('lang', lang);
    // Preserve the current chapter or date when line lengths change.
    const reference = innerHeight / 3;
    const current = $$('main > section, .cl-day, .foot').find((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top <= reference && rect.bottom > reference;
    });
    const before = current?.getBoundingClientRect().top;
    applyLang();
    if (!current || !scrollY) return;
    const after = current.isConnected ? current : $$('.cl-day').find((el) => el.dataset.date === current.dataset.date);
    if (after) scrollBy({ top: after.getBoundingClientRect().top - before, behavior: 'instant' });
  });

  // Localised screenshots captured in the app's demo mode.
  const viewer = $('#viewer');
  if (viewer) {
    const captures = $$('[data-screen]');
    const picture = $('img', viewer);
    const zoom = $('#zoom');
    onLang.push(() => {
      for (const shot of captures) shot.src = '/assets/img/' + shot.dataset.screen + '-' + lang + '.svg';
    });
    for (const shot of captures) {
      shot.parentElement.addEventListener('click', () => {
        put($('#screen-name'), shot.dataset.screen === 'phone' ? 'RAID REPORT' : 'PARTY SELECT');
        picture.src = shot.src;
        picture.alt = $('#screen-name').textContent;
        viewer.classList.remove('zoom');
        zoom.setAttribute('aria-pressed', 'false');
        viewer.showModal();
        $('.viewer-body').scrollTo(0, 0);
      });
    }
    $('#dismiss').addEventListener('click', () => viewer.close());
    viewer.addEventListener('click', (e) => {
      if (e.target === viewer) viewer.close();
    });
    zoom.addEventListener('click', () => {
      zoom.setAttribute('aria-pressed', String(viewer.classList.toggle('zoom')));
      $('.viewer-body').focus({ preventScroll: true });
    });
    picture.addEventListener('click', () => zoom.click());
  }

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
        if (tried) s.querySelector('a').href = '/?sponsor=1#support';
        s.hidden = false;
      });
    }
  }

  // Read both feeds locally. Only the release number can affect a download destination.
  const repo = 'https://github.com/balaena01/crunch-code';
  const tagOK = (s) => /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(s);
  async function readFeed(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Release data unavailable');
    return response.json();
  }
  const download = $('#download');
  const cl = $('#changelog');
  const latest = download || cl ? readFeed('/latest.json').catch(() => null) : null;
  if (download) latest.then((info) => {
    const tag = 'v' + info?.version;
    if (!tagOK(tag)) {
      $('[data-version]').hidden = true;
      return;
    }
    $$('[data-version]').forEach((el) => put(el, tag));
    const exe = info.desktop?.win32_x64;
    const path = repo + '/releases/download/' + tag + '/CrunchCode_' + info.version + '_x64-setup.exe';
    if (exe?.url !== path) return;
    download.href = path;
    $('span', download).dataset.i18n = 'get.download';
    put($('span', download), tr('get.download'));
    put($('#package'), tag + ' · .exe' + (Number.isFinite(exe.size) ? ' · ' + (exe.size / 1000000).toFixed(1) + ' MB' : ''));
  });

  if (cl) {
    const icons = { swarm: 'flow', kernel: 'shield', boss: 'skull', equip: 'chest', skill: 'card', raid: 'sword', gm: 'crown', game: 'trophy', phone: 'bell', ui: 'spark', fix: 'check', speed: 'bolt', start: 'star' };
    const search = $('#search');
    const status = $('#cl-status');
    const node = (tag, cls, value = '') => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      el.textContent = value;
      return el;
    };
    const item = (icon, txt) => {
      const li = node('li');
      const mark = node('i', 'px');
      mark.innerHTML = iconSVG(icon);
      li.append(mark, node('span', '', txt));
      return li;
    };
    let days;
    let release;
    function renderLog() {
      const q = search.value.trim().toLowerCase();
      const match = (value) => String(value || '').toLowerCase().includes(q);
      const expanded = !!$('details[open]', cl);
      cl.replaceChildren();
      if (!days) {
        put(status, tr(days === null ? 'cl.error' : 'cl.loading'));
        return;
      }
      for (const d of days) {
        const newest = release && d.items.some((it) => it.release === 'v' + release.version);
        const notes = newest ? release.notes?.[lang] || [] : [];
        const tags = [...new Set([...d.items.map((it) => it.release), d.tag].filter(Boolean))];
        const byDay = match(d.date) || (tags.length === 1 && match(d.tag));
        const entries = d.items.filter((it) => byDay || match(it[lang]) || match(it.release));
        const foundNotes = notes.filter((note) => byDay || match(note));
        if (!entries.length && !foundNotes.length) continue;
        const section = node('section', newest ? 'cl-day newest' : 'cl-day');
        section.id = 'day-' + d.date;
        section.dataset.date = d.date;
        const heading = node('h2');
        const date = node('time', '', d.date);
        date.dateTime = d.date;
        heading.append(date);
        for (const tag of tags) {
          if (byDay || tags.length === 1 || match(tag)) heading.append(node('span', 'version', tag));
        }
        section.append(heading);
        const list = node('ul');
        for (const it of entries) {
          const li = item(icons[it.type] || 'star', it[lang] || it.en);
          if (tagOK(it.release)) {
            const link = node('a', '', li.lastChild.textContent + ' ↗');
            link.href = repo + '/releases/tag/' + it.release;
            li.lastChild.replaceWith(link);
          }
          list.append(li);
        }
        if (list.childElementCount) section.append(list);
        if (!q && entries.some((it) => it.release === 'v0.4.3')) {
          const links = node('div', 'cl-links');
          for (const [target, title] of [['workflows', 'WORKFLOWS'], ['gm', 'GameMaster'], ['mouse', 'Crunch Mouse']]) {
            const a = node('a');
            a.href = '/#' + target;
            a.append(node('b', '', title + ' ↗'), node('span', '', tr('cl.' + target)));
            links.append(a);
          }
          section.append(links);
        }
        if (foundNotes.length) {
          const notesList = node('ul');
          foundNotes.forEach((note) => notesList.append(item('spark', note)));
          const details = node('details');
          details.open = expanded || !!q;
          details.append(node('summary', '', tr('cl.notes')), notesList);
          section.append(details);
        }
        cl.append(section);
      }
      const count = cl.childElementCount;
      put(status, !q ? '' : count ? tr(count === 1 ? 'cl.single' : 'cl.matches').replace('{n}', count) : tr('cl.empty'));
    }
    search.addEventListener('input', renderLog);
    onLang.push(renderLog);
    Promise.all([readFeed('/changelog.json'), latest])
      .then(([log, last]) => {
        if (!Array.isArray(log) || !log.length) throw new Error('Missing release log');
        days = log;
        release = last;
        renderLog();
      })
      .catch(() => {
        days = null;
        renderLog();
      })
      .finally(() => cl.setAttribute('aria-busy', 'false'));
  }

  // ── the loop ──────────────────────────────────────────────────────────
  let showSprite = false;
  let showEncounter = false;
  const inView = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.target === stage) {
        showSprite = entry.isIntersecting;
        stage.classList.toggle('offscreen', !showSprite);
      }
      if (entry.target === bcv) showEncounter = entry.isIntersecting;
    }
    wake();
  });
  if (stage) inView.observe(stage);
  if (bcv) inView.observe(bcv);
  let prev = performance.now();
  let cyc = 190;
  function frame(now) {
    scheduled = false;
    if (now - prev < (reduce ? 90 : 1000 / 36)) return wake();
    const dt = Math.min(0.12, (now - prev) / 1000);
    prev = now;
    if (combo > 0 && now - lastKey > 2200) combo = Math.max(0, combo - dt * 9);
    if (!reduce && tier >= 5 && (showSprite || showEncounter || combo > 0)) {
      cyc = (cyc + dt * (tier === 6 ? 70 : 40)) % 360;
      root.style.setProperty('--cyc', cyc.toFixed(1));
    }
    showCombo();
    if (showSprite) drawKujira(now);
    if (showEncounter) drawBoss(now);
    drawParts(dt);
    if (parts.length || combo > 0 || (!reduce && (showSprite || showEncounter))) wake();
  }
  applyLang();
  wake();
})();
