# しくみ

ファイル構成、API、イベントの形、連携ハーネスと AI への渡し方。使い方は [docs/guide](guide/README.md)。

```
server/
  index.js    HTTPサーバー、静的配信、API のルーティング、リクエストの検査（オリジン / Host）
  routes/     API の道（Issue #8 で index.js から移した）: app.js（appRoute: health・config・update・server・harnesses・USAGE・models・settings・workspaces・AGENTS.md・fs。pageRoute: events・diagnostics・battle・progress・casino）、sessions.js（/api/sessions/:id/…）、groups.js（/api/groups）、storage.js（/api/storage）、gm.js、orch.js、equip.js、characters.js、push.js、swarm.js（Swarm の見本）、savepoints.js、crunch-server.js（CrunchServer の画面の道）。index.js の route() が上から順に呼び、要る値は deps で渡す。どの道にも合わなければ NEXT（next.js）を返し、route() は次の道へ進む
  crunch-server/ CrunchServer（自律型エージェントをモデルにする。コード内の識別子は partner）: registry.js（エージェントとトークンのハッシュ）、relay.js（受け箱）、api.js（エージェントの道 /v1）、mcp.js（同じことの MCP の道具）、listen.js（Tailscale の中だけの接続口）、host.js（まとめ役）、files.js（LOG に渡すファイル）、home.js（エージェントの固定セッションと、エージェントから送るメッセージ）。下の「CrunchServer」の節
  tailnet.js  Tailscale から来たものは、この PC の持ち主のアカウントだけ通す（tailscale serve の見出し、または tailscale whois）
  signin.js   LAN のサインイン（Issue #3）: whereFrom(req) が local（127.0.0.1 で、ほかのアドレスの転送でない）・tailnet・lan に分ける。lan は Cookie（トークンから作った値、HttpOnly・SameSite=Strict）がないと、ページはサインインの画面、API と SSE は 401（`signin: true`）。トークンは DATA_DIR/signin.json（0600、keyfiles.js の鍵のファイル）。POST /api/signin（5 回まちがえると待つ、倍ずつ 5 分まで）、/api/signout、GET /api/signin（状態）、POST /api/signin/show・/rotate、GET /api/signin/qr?url=（SVG。この PC だけ）、GET /signin（?preview はこの PC で見本）
  pass.js     画面の通行証（D7 の軽い形）: /api/ への GET 以外は、Cookie `crunch_pass`（id とその印、HttpOnly・SameSite=Strict）と X-Crunch-Pass（同じ id の別の印）がそろうときだけ通す（ないと 403 `pass: 'needed'`）。POST /api/pass は Origin があり、Sec-Fetch-Site が送られたら same-origin のときだけ渡す。印は HMAC-SHA256、秘密は DATA_DIR/page-pass.json（0600、keyfiles.js の鍵のファイル。再起動のあとも同じ）。いらないもの: /api/pass・/api/signin・/api/signout・/api/gm/mcp・/api/swarm/mcp・/api/sh/mcp・/api/server/handover。画面は web/js/api.js の getPass（断られたら取り直して1回だけ送り直す）、テストの道具は scripts/lib/page-pass.mjs
  qr.js       依存なしの QR コード（makeQR、qrToSvg など。scripts/lib/qr.mjs は同じものを出すだけ）
  sessions.js セッション: サーバー側で並列に実行、状態の導出、保存と復元、SSE の配信
  session-disk.js  セッションの保存のしかた（下の「セッションの保存」）: 見出し・ターンの追記・ターンの終わり（非同期）・止めるときの書き切り・起動時の移し
  session-files.js セッションのファイルの読み書きの部品（アプリのほかのモジュールを import しない）: 移す・取り込む・書きかけの直し・読むだけの組み立て（readSession）
  groups.js   セッションタブのグループ（DATA_DIR/groups.json、/api/groups）
  storage.js  作業場所（scratch）と一時フォルダの容量・空き容量監視・自動および手動の削除（/api/storage）
  outcome.js  結果を見る守り（Outcome Guard）: コマンド実行前後のフォルダ差分を調べて守るファイルの変化を検知（DATA_DIR/outcome/。crunch-fs が使えるときは Rust 側を使う）
  written.js  Crunch Code 自身や編集ツールが書いたファイルの記録（outcome.js の差分と区別する）
  release-fetch.js  ビルド済みバイナリ（crunch-kernel・crunch-sh）の共通ダウンロード: Node HTTPS → OS の curl → gh（--repo github.com/<repo>）の順に試行し、ミラー URL（CRUNCH_KERNEL_BASE_URL / CRUNCH_SH_BASE_URL）と理由の伏せ字にも対応
  sh/         専用シェル（crunch-sh）のホスト連携: index.js（ShHost・ターンごとの Bearer トークン管理）、client.js（常駐 crunch-sh との NDJSON 通信）、mcp.js（Streamable HTTP MCP: POST /api/sh/mcp の run・run_batch・session）、gate.js（承認・禁則事項・outcome ガード統合）、adapter.js（crunch-guard の結果変換と JS フォールバック）、policy.js（ポリシーと環境変数）、kit.js（各ハーネスへの MCP 受け渡し）、release.js（shell/release.json の検証・取得・解決順）
  battle.js   共通バトル: 全部のセッションで1つの倍率・BATTLE・POWER・色の段。時計、DATA_DIR/battle.json、/api/events の battle（計算は web/js/battle-core.js）
  progress.js Cr・LV・SHOP・STREAK・STATS・TOOL DEX の記録（DATA_DIR/progress.json）。端末ごとの番号で二重を防ぐ、買う、引き継ぎ、ターンの結果と配当（計算は web/js/progress-core.js）
  slot.js     SHIP IT（カジノの 4 つ目のゲーム、3×5 のスロット）の中身: 盤・絵柄・BUG・役の判定・払い出し・運・パッチ・店・ノルマ・精算。同じ種なら同じ 1 回になる。casino.js が game 'slot' として呼び、progress.json の casino.slot に保存する。画面は web/js/slot.js・web/slot.css、音は web/js/slot-sfx.js
  casino.js   AI が止まっているときの ARENA の Cr のゲーム（DOUBLE UP・HOLD'EM・SHIP IT）。カードを配り、賭けと払い戻しは progress.js の stake / payout（残高だけ。lifetime は動かさない。残高はマイナスになってよい）。連勝と TABLE CLEAR は progress.js の casinoRecord で records へ（DOUBLE UP は GOALS にもある）。卓は progress.json の casino。画面は web/js/casino.js（カードとボタン）と web/js/arena-idle.js drawCasino（後ろの台・電球・ライト・ディーラーの絵。casino.js が台とディーラーの位置を setCasino で渡す）
  settings.js プロバイダ・モデル・作業フォルダの登録（既定値 < config.json < 環境変数）、フォルダブラウザ
  prompt.js   AI が読むもの: system prompt、AGENTS.md の読み込み、日付・ブランチの reminder、API 用のメッセージ整形
  agent.js    OpenAI互換のストリーミング・エージェントループ（DeepSeekの reasoning_content / cache hit に対応）。最後の答えの x-ratelimit-* ヘッダーをエンドポイントごとに覚える
  crunch.js   CRUNCH: 会話がモデルの上限に近づいたとき、古いターンを要約 1 つにまとめる（自前のループと /compact）。モデルの上限の読み方。ハーネスの圧縮の知らせも同じ形の LOG の 1 行にする（crunchEvent）
  usage.js    ◔ USAGE: 各エージェントの使用量・上限・残高を公式の方法だけで読む（claude -p /usage、Codex の account/rateLimits/read、Ollama Cloud・DeepSeek・OpenRouter の残高 API、ほかは x-ratelimit-* ヘッダー）。GET /api/usage（一覧）と /api/usage/item?key=（1つずつ）。nearLimit() は読んだ値から、RAID の割り当てで最後に回すモデルを決める（policy.js）。noteLimit() は「使い切った」知らせを usage/holds.json に残し、limitHolds() がリセット時刻までそのモデルを RAID のベンチ扱いにする（raidBench）。読んだ値は usage/history/ に残る（GET /api/usage/history。auto に自動記録の ON / OFF と最後に読んだ時刻）。startAutoRecord() はサーバーが30分ごとに全部のエージェントを読む（index.js が起動時に呼ぶ。毎回 settings.usageAuto を見るので、OPTIONS → DATA と CRUNCH_USAGE_AUTO の変更に再起動は要らない。ページが15分以内に読んだものは autoDue() で飛ばす）。forecastBar() は枠ごとの履歴から 100% に届く時刻を出し、/api/usage と /api/usage/item の各バーに forecast として付ける（eta / safe / slow / few）
  mock.js     全演出を一通り出すスクリプト化されたエージェント
  tools.js    list_dir / read_file / grep と、承認が必要な write_file / edit_file / run_command
  i18n.js     サーバーのメッセージの日本語・英語（X-Crunch-Lang で切り替え）
  harness/    連携ハーネス: index.js（状態とモデル一覧のキャッシュ）、claude.js（stream-json）、codex.js（app-server）、acp.js（ACP: grok.js・gemini.js と試用の AI）、acp-list.js / acp-agents.js（試用の ACP の AI の一覧と、そのモジュール）、bin.js（実行ファイルの検出・ログイン用ターミナル）、proc-tree.js（STOP 時のプロセスツリー終了）、turn-guard.js（Codex・ACP 通常セッションの outcome ガードウィンドウ管理）
  approvals.js 承認の待ち合わせ（セッションごとのスコープ。/api/approval で答える。中断されたら拒否）
  mcp-serve.js 組み込みの MCP サーバーの共通部品（Streamable HTTP の JSON だけ、Bearer トークン: ハッシュだけを持つ Tokens）。Swarm・GameMaster・crunch-sh が使う
  gm/         GameMaster: host.js（GmHost: 状態・知らせ・起こす・MCP の口）、tools.js（道具 39 個と重さ: セッション・PARTY・Swarm・ワークフロー読み書き削除など）、studio.js（キャラ工房の道具 6 個。計 45 個）、commits.js（files_changed と commit_plan の git とかたまり）、ci.js（プッシュ後の CI 監視）、deferred.js（danger 道具の承認カード）、folder-guard.js（`builtin:gamemaster`）、inbox.js・notify.js（報告の蓄積とまとめ送り）、party.js（RAID/Swarm 補助）、review.js（差分・レビュー）、timers.js・todo.js（予定と TODO）、prompts.js（規則・知らせの文）、mock.js（モックの GameMaster）
  orchestrator/ PARTY と RAID: index.js（Orchestrator: ベンチ・ロースター・RAID を 1 つのターンとして動かす・再起動のあとの片付け）、raid.js（Raid の土台: 作る・始める・SAVE POINT。段ごとのファイル raid-*.js のメソッドを、最後の mixin で Raid に足す）、raid-plan.js（計画・窓口・ask）、raid-party.js（PARTY SELECT と顔ぶれ）、raid-run.js（実行とカーネル）、raid-merge.js（レビュー・マージ・SAVE POINT の書き戻し）、raid-end.js（片付けと報告）、util.js（小さな関数と、会話の読み取り）
  mixin.js    mixin(Target, ...Sources): 別のファイルのクラスのメソッドを、元のクラスに足す（web/js/mixin.js と同じもの。同じ名前があれば例外で止める）
web/
  js/main.js        イベント → 演出のオーケストレーション、セッションの切り替え
  js/app-state.js   main.js の部分どうしで共有する状態（focusId・turn・busy・settings など 18 個の let）と、それを書く関数（setFocusId など）。読む所は名前で import する。import した let には代入できないので、書く所は関数を呼ぶ（Issue #8 で分けた）
  js/dom.js         $(id)（document.getElementById の短い形）。main.js と、main.js から分けたファイルが import する（分けたファイルが main.js を import しないため。Issue #8 で分けた）
  js/toast.js       右下の短い知らせ（toast）（Issue #8 で main.js から分けた）
  js/quest-log.js   QUEST LOG（quest・questToBottom）。#quest を探し、見張り（IntersectionObserver とスクロール）を付けるのは initQuestLog() で、main.js が前と同じ所で呼ぶ（Issue #8 で分けた）
  js/shop-panel.js  SHOP（グループ・行・買うボタンを押し続けて買う処理・SHOP のボタンの印）。main.js が作った物（econ・sfx・fx・hub など）は initShopPanel() で受け取り、同じ名前で使う。main.js が前と同じ所で呼ぶ（Issue #8 で分けた）
  js/records-panel.js  RECORDS（GOALS・STATS・TOOL DEX）と GOALS の知らせ（達成・留守の間の達成・あと少し）。main.js が作った物（econ・cutin・celebrate など）は initRecordsPanel() で受け取り、同じ名前で使う。main.js が前と同じ所で呼ぶ（Issue #8 で分けた）
  js/composer-extras.js  入力欄のまわり: 添付（ファイルのチップ・貼り付け・ドロップ）、セッションごとの下書き、音声入力、スマホの休んでいる入力欄。添付と音声を作り、入力欄に見張りを付けるのは initComposerExtras() で、main.js が前と同じ所で呼ぶ（Issue #8 で分けた）
  js/boss-ui.js     承認の BOSS ENCOUNTER（カード・PARRY / ALWAYS / DODGE・キー・長押し）と、禁則の警告（hazard.js）を作る所。カードに行を足し、見張りを付けるのは initBossUi() で、main.js が前と同じ所で呼ぶ。カードの GameMaster のメモ（paintGmNote）は main.js に残る（Issue #8 で分けた）
  js/party-ui.js    PARTY と RAID の画面の関数: ⚔ PARTY のチップとモードの切り替え、PARTY SELECT とルールの門、RAID のイベント（QUEST LOG の行・編成・計画役の言葉・ランクアップ）、ワーカーのログ、クルーの行。PARTY のメニューとクルーの一覧を作るのは main.js のまま（読み込みのときに動く所）。main.js が作った物は initPartyUi() で受け取り、同じ名前で使う（Issue #8 で分けた）
  js/knobs.js       許可のモードを変える（pickPermission）、許可のつまみと PARTY のレバー（1 段ずつ回す・止めてから送る）、その 2 つが使う dial（クリックで 1 段、右クリック・長押しでメニュー）。許可のメニューを作り、つまみとレバーに dial を付けるのは main.js のまま。main.js が作った物は initKnobs() で受け取る（Issue #8 で分けた）
  js/celebrate.js   HUD（Cr・LV・XP のバー、コインが飛ぶ先）、お祝いの演出（celebrate・バナー・支払いのフィナーレ）、demo（?demo の入力と、ARENA を遊ぶ demoBot）。HUD の要素を探すのは initCelebrate() で、main.js が前と同じ所で呼ぶ。econ の sync・gain・levelup を受けるのは main.js のまま（Issue #8 で分けた）
  js/api.js         JSON API と SSE の読み取り（X-Crunch-Lang を付ける）
  js/i18n.js        画面の言語: t(), 言語の決定, data-i18n の反映
  js/locales/*.js   画面の文字の辞書（ファイルごとに ja / en）
  js/sessions.js    セッションタブ（左端に GameMaster のタブ、グループタブの折りたたみとドラッグ移動）、SESSION SELECT、全セッションの状態フィード
  js/group-menu.js  セッションタブ・グループタブの右クリック / 長押しメニュー（グループ追加・移動・名前変更・削除）
  js/gm.js          GameMaster の始め方・メニュー・子の行（kidsLine）・道具の行の短い文（gmToolLabel）。関連: gm-cards.js（承認・LOOT・スキルカード）、gm-clock.js・gm-todo.js（予定・TODO）、gm-review.js・gm-settings.js・gm-tool-names.js
  js/settings.js    OPTIONS 画面（MODELS / FOLDERS など。SOUND に音の状態と試し鳴らし、DATA に USAGE の自動記録、一番下に CREDITS）
  js/guild.js       GUILD HALL（オーケストレーターのギルド）の枠: 画面の枠とタブ・読み込み（need・show・render の振り分け）・共有のデータ（types・models・savedBench など）・下書きと保存の帯・部品（input・seg・stepper・armButton など）・デモのデータ。タブのファイル（guild-*.js）のメソッドを、最後の mixin で Guild に足す。EQUIPMENTS・SKILLS・KERNEL は equipments.js・skills.js・relics.js
  js/guild-workflows.js  GUILD → WORKFLOWS（RAID の型の一覧・フォームと JSON の編集・保存前の検査 checkWorkflow・下見・保存と削除）。WORKFLOWS だけが使う定数（WORKFLOW_ID・KEY_ID・PHASE_COLORS）もここ（Issue #8 で分けた）
  js/guild-common.js  GUILD の定数と小さな部品（h・select・row・field・iconBtn・typeLabel・ベンチの関数など）。guild.js とタブのファイルが import する。タブのファイルは guild.js を import しない（Issue #8 で分けた）
  js/guild-heroes.js  GUILD → HEROES と CHARACTERS（キャラの一覧・書き出し・取り込み、RAID での配役、ヒーローのカード・詳しい画面、すぐのベンチ、戦績のリセット）（Issue #8 で分けた）
  js/guild-profiles.js  GUILD → PROFILES と POLICY（名前つきの作業役: モデル・effort・権限・得意な種類・装備・役割の文、既定の ★。種類ごとの選び方・優先・試す割合・ベンチ）（Issue #8 で分けた）
  js/guild-types.js GUILD → TASK TYPES（組み込みの種類と自分の種類: 名前・アイコン・色・書くか読むか・段・役割の文）（Issue #8 で分けた）
  js/guild-settings.js  GUILD → SETTINGS（裏方のモデルと仕事ごとの選び方、RAID の権限・上限・時間切れ・プロバイダの上限・レビュアー・マージ・カーネル、Swarm と SAVE POINT、演出）（Issue #8 で分けた）
  js/sponsors.js    GitHub Sponsors の名前（sponsors.json をこのサーバーから 1 回読む。GitHub には聞かない。ユーザー名の形だけを残す）。credits は OPTIONS → CREDITS、arena は ARENA の RAID のモンスターとワークフローの BOSS の名前（1 回のバトルで 1 人 1 回、順番はバトルごと）
  sponsors.json     その一覧（credits・arena・exclude のハッシュ）。scripts/sponsors.mjs が gh で作り直す（docs/website.md「アプリに出す支援者の名前」）
  js/newsession.js  NEW SESSION（フォルダ + モデル）、フォルダブラウザ、入力欄の下のモデルメニュー
  js/model-list.js  その 2 つのモデルの一覧: 探す欄と、AI ごとのまとまり（開く・たたむ。localStorage の adhd-herness:modelGroups）。並びはサーバーの settings.models()（ハーネス → API → モック）、モックの名前は /api/models が「MOCK（テスト用）」にする
  js/popover.js     ボタンから開くメニューの共通部品（ボタンの隣に置く、1つだけ開く、キー操作）
  js/grimoire.js    📜 GRIMOIRE（AI に渡す system prompt・ツール・AGENTS.md・環境の表示）
  js/usage.js       ◔ USAGE（エージェントごとのカードを先に出し、読めたものから埋める。各枠の下に使い切る時刻の予測）
  js/composer.js    コンボエンジン
  js/battle-core.js 共通バトルの計算だけ（サーバーと画面の両方が使う。DOM も時計も使わない）
  js/heat.js        画面の色の段と HUD のバトルの数（サーバーの値を出す。BOSS DEFEAT BONUS の数え上げ）
  js/arena.js       ARENA の土台（canvas・場面の切り替え・粒子・タップと入力・毎フレーム）。場面ごとのファイル（arena-*.js）のメソッドを、最後の mixin で Arena に足す
  js/arena-idle.js  ARENA の静かな場面: IDLE、Cr のゲームの後ろの台（casino.js）、RESULT、WAITING の箱
  js/arena-prefill.js  ARENA の PREFILL（BREAKTHROUGH: ドリルと壁）
  js/arena-think.js ARENA の THINKING（DEEP DIVE: 星座と言葉）
  js/arena-write.js ARENA の DECODE（LOOT STREAM: コインの山・JACKPOT・CASH OUT）。celebrate() と loot() は arena.js に残す
  js/arena-cards.js ARENA の SKILL CAST（道具のカード・針のゲーム・山札）。theater.js（道具ごとの演出）を使う
  js/arena-spells.js  ARENA の呪文（長い道具の GRAND CAST と、カードが撃つ魔法）
  js/arena-solo.js  ARENA の 1 人の RAID（ワークフローのフェーズごとの BOSS 戦: パーティーとプレイヤーの攻撃、BOSS、手下、RAID の画面）
  js/arena-party.js ARENA の PARTY の RAID の流れ（WAR ROOM・カードを配る・PARTY SELECT を待つ・行進、レーンとヒーロー、毎フレームの更新、場とテーブルの配置）
  js/arena-party-fight.js  ARENA の PARTY の RAID の戦い（RAID FIELD の出撃・スキル・撃破・KO、場の承認、JUDGEMENT、MERGE TITAN、最後、プレイヤーの攻撃）
  js/arena-party-fx.js     RAID のウェーブ演出・レーザー・爆発・フィナーレのエフェクト
  js/arena-party-waves.js  RAID のウェーブ戦・ボス登場・FINAL BURST 連携
  js/arena-party-draw.js  ARENA の PARTY の RAID の絵（WAR ROOM のテーブル・ろうそく・巻物・タスクのカード、RAID FIELD とレーン）
  js/swarm.js         Swarm のアリーナ制御（エージェントの動き・状態・フィナーレ進行）
  js/swarm-draw.js    Swarm の盤面とユニット・ボス・演出の描画
  js/swarm-waves.js   Swarm のウェーブ戦・最終ボス登場と連携演出
  js/arena-actors.js  ARENA の役者（ヒーローの配役とキャラの絵、描いたヒーロー、空いた椅子、モンスター、倒したあとのコイン）。sprites.js を使う
  js/arena-stage.js ARENA の PARTY の場の上の物（審査役、MERGE TITAN、場の下の帯、RAID START・ランクアップ・最後）と、どの場面にも出る盾・プランの上限・STUCK
  js/arena-boss.js  ARENA の BOSS の出会い（承認を待つ BOSS の場面）と BOSS の絵（REPO KRAKEN・RELIC WARDEN・ドラゴン・ゴーレム・ヒドラ）
  js/arena-common.js  ARENA の定数と小さな描く関数（glyph・clamp・RUSH など）。arena.js が import し、ほかのファイルが arena.js から読む名前は arena.js が export し直す（Issue #8 で分けた）
  js/mixin.js       mixin(Target, ...Sources): 別のファイルのクラスのメソッドを、元のクラスに足す（大きいクラスを分けるため。同じ名前があれば例外で止める）
  js/audio.js       ASMRサウンドエンジン（soundState() / testSound() は OPTIONS → SOUND 用）
  js/audio-boss.js  RAID・Swarm 共通の重量級ボス音響シンセ（登場咆哮・FINAL BURST・連鎖爆発・大爆発）
  js/audio-swarm.js Swarm 専用のウェーブ・盤面効果音シンセ
  js/fx.js          全画面パーティクル、コインの飛行、ポップアップ文字
  js/economy.js     Cr / LV / SHOP / 統計の写し（サーバーの値 + まだ受け付けられていない操作）、操作の送信、SHOP の行の文
  js/progress-core.js  Cr・SHOP・LV・STREAK・配当・引き継ぎの計算だけ（サーバーと画面の両方が使う）
  js/transcript.js  ログ表示（承認の記録、添付の表示）
  js/markdown.js    LOG の Markdown（全部エスケープしてから、コードブロック・見出し・リスト・表・太字・数式・http(s) のリンクなどだけを HTML に戻す。ほかの HTML は出さない）。リンクは新しいタブで開く（noopener noreferrer）。コードブロックには「コピー」のボタン（ページに 1 つのクリックの受け手。clipboard API、なければ隠したテキスト欄と copy の命令、だめならコードを選択）。数式は Temml で MathML にする（数式のあるメッセージが来たときに初めて読み込む）
  vendor/temml/     Temml 0.14.0（LaTeX → MathML、MIT。LICENSE 付き）。取り直しは `node scripts/fetch-temml.mjs`（npm の配布物を落とし、sha512 を確かめてから書く。版とハッシュはスクリプトの先頭）
  js/attachments.js ファイル・画像の添付
  js/media.js       LOG に出る画像と動画（小さな絵・動画は最初の 1 コマと ▶・拡大表示・動画の再生・「保存・共有」）。返答の ![](…)・`…`・文の中のパスを拾う（画像と動画を合わせて 1 つの返答で 8 つまで）。ファイルは GET /api/sessions/:id/file から（server/media.js resolveMedia: セッションのフォルダとそのセッションの scratch、データフォルダの中はデータフォルダを含まない入口だけ、鍵のファイルの形は断る。画像は 25 MB・動画 mp4 / webm / mov は 500 MB まで。sendMedia は Range に 206 で答える）
  js/split.js       パソコンの LOG と右の列の間の仕切り（ドラッグは離したときに幅を変える、ダブルクリックと Enter で元の幅、←・→。幅は localStorage の adhd-herness:sideWidth、右の列 300 px・LOG 360 px より狭くしない。main.grid の大きさを ResizeObserver で見て合わせ直す）
  js/voice.js       音声入力（Web Speech API ＋ マイクの音量）
  js/theater.js     SKILL CAST の舞台の演目
  js/weapons.js     RAID の武器
shell/              Rust ワークスペース（専用シェル crunch-sh と補助クレート群）
  crates/crunch-proc/   プロセスツリー終了（Windows Job Object / Unix プロセスグループ）・背景プロセス管理
  crates/crunch-guard/  シェル構文解析・禁則事項パターン照合・データフォルダ/鍵/スキル保護（JS ガードと一致）
  crates/crunch-fs/     容量計算・空き容量・outcome スナップショットとファイル監視
  crates/crunch-img/    キャラクター画像の背景抜き・PNG/JPEG 取り込みパイプライン
  crates/crunch-sh/     常駐バイナリ本体（NDJSON RPC: inspect / run / run_batch / session / grep / fs / img）
  release.json          ビルド済みバイナリのタグ・ソース指紋・OS ごとの SHA-256（sh-v* リリース）
desktop/            Windows 向け Tauri v2 デスクトップアプリ（WebView2 + ローカル Node サーバー管理）
  src/main.rs · lib.rs · paths.rs · protocol.rs · supervisor.rs  CRUNCH_SUPERVISOR=desktop の起動・server.lock・/api/health 監視・再起動・--stop-running
  nsis/hooks.nsh        NSIS インストーラーのインストール前・アンインストール前の安全なサーバー停止フック
  tauri.conf.json       Tauri v2 設定・NSIS バンドル設定（ランタイムのステージングは scripts/desktop-stage.mjs）
```

## API

GET 以外（POST・PUT・PATCH・DELETE）は、画面の通行証（`server/pass.js`: Cookie `crunch_pass` と X-Crunch-Pass）がないと 403 `{error, pass: 'needed'}`。いらないのは /api/pass・/api/signin・/api/signout・/api/gm/mcp・/api/swarm/mcp・/api/sh/mcp・/api/server/handover だけ。

```
GET  /api/health                     稼働確認（デスクトップ版 supervisor 用）→ {ok, pid, bootId}
POST /api/pass                       画面の通行証 → {pass}（X-Crunch-Pass に入れる値）と Set-Cookie crunch_pass。Origin がないとき、Sec-Fetch-Site が same-origin でないときは 403
GET  /api/events                     全セッションの状態（SSE: sessions → battle → progress → session / session.removed / battle / progress）
GET  /api/progress                   Cr・LV・SHOP・STREAK・STATS・TOOL DEX の記録 → {progress}
POST /api/progress/ops {device, ops:[{n, kind:'earn', amount, source, turnId?, auto} | {n, kind:'stat', key, value, mode}]}
                                     端末が足した分（n は端末ごとに増える番号。受け付け済みの番号以下は数えない）→ {ack, rev, id, progress}
POST /api/progress/buy {device, n, id, from}   SHOP で買う（from = 押したときの LV）→ 200 {ok, level, cost} / 409 {error: changed | cr | max}
POST /api/progress/result {device, turnId}     見ていたターンの結果（1回だけ。2回目からは同じもの）→ {result, progress}
POST /api/progress/import {device, save}       前のブラウザの記録（A: これまでの合計が大きい方を使う）→ {used, already, level, dopa, progress}
GET  /api/casino                     DOUBLE UP と HOLD'EM の卓（まだ見えないカードは入れない）→ {casino, progress}
POST /api/casino {game, action, step, bet, buyIn}   1手（double: double / collect。卓がないときの double が bet（100〜MAX_BUY_IN = Number.MAX_VALUE / 2^41（約 8e295。40 連勝の POT が有限のまま）の整数、なければ 1,000）を賭けて始める。holdem: start {buyIn: 同じ範囲の整数。2^40 より大きい BUY-IN は 2^40 枚のチップで遊び、unit = buyIn / 2^40 を掛けて Cr で見せる} / fold / call / raise / allin / next / leave）。新しいゲームは、残高がマイナスのあいだは 409 debt、いまの残高の 2 倍より多い額は 409 peak。step が今の卓と違うと 409 changed → {casino, progress} / 400 / 409 {error: busy | changed | over | debt | peak}。借金は、どれかのターンが ok で終わると完済（progress.js clearDebt: 残高 = そのターンでそれまでに入った Cr、progress の debtClear {at, debt, kept} でページに知らせる）
GET  /api/diagnostics                診断情報の文（OPTIONS → DATA。キー・メールアドレス・アカウント・Base URL は入れず、ホームは ~、ユーザー名は <user>。最近のエラーはメモリの中だけに 20 件。`server/diagnostics.js`）→ {text}。どこにも送らない
GET  /api/battle                     共通バトルの今の値 → {battle}
POST /api/battle/input {taps, crits, loot}   ARENA のタップと宝箱（taps 0–40、crits ≤ taps、loot 0–5）。どれかのターンが動いている間だけ数える → {ok, counted}
GET  /api/sessions                   一覧        POST /api/sessions {title?, workspace?, modelRef?, effort?}  新規
GET  /api/sessions/:id[?last=N]      詳細（保存済みターン + 実行中のターン）。last で最新 N ターンだけ（turnsFrom / turnsTotal 付き）
GET  /api/sessions/:id/turns?before=K&limit=N   K 番目より前の N ターン（上へスクロールしたとき）
     どちらも lean=1 で、LOG が行を開くまで見せないものを省く（server/sessions.js leanEvents）: 200 文字より長い道具の出力（output は空、outputCut に長さ）、
     決まった許可の preview / diff / change、結果の来た道具の引数のうち、ラベルにも画像のパスにもならない長い文字列（300 文字で切る）
GET  /api/sessions/:id/output?turn=T&tool=X     lean=1 で省いた道具の出力 → {output}（画面は行を開いたときに読む）
GET  /api/sessions/:id/diff?turn=T&tool=X       ファイルを変えた道具の差分を行にしたもの（server/diffs.js）→ {tool, file, kind, lines, add, del, cut}。
     kind: edit（置き換えた部分だけ。ファイルの行番号はない）・write（新しい内容を全部「+」で）・patch（Codex など: 許可の preview から）。
     行の頭: "  " 変わらない行、"- " 消した行、"+ " 足した行、"… " 省いた変わらない行、"── " 次のファイル、"@@" まとまりの見出し。
     ファイルを変えていない呼び出しは 404。画面の「± 差分」ボタンが DIFF の画面（web/js/diffview.js）を開くときに読む
PATCH /api/sessions/:id              {title, archived, seen, modelRef, effort, workspace（空のときだけ）, turnStats, revokeAlways（always の key）, groupId?}
DELETE /api/sessions/:id
GET/POST /api/groups                 セッションタブのグループ一覧・作成（PATCH/DELETE /api/groups/:id で名前変更・削除）
GET  /api/storage · /api/storage/status · POST /api/storage/plan · /api/storage/clean   作業場所と一時フォルダの容量・空き・片付け
POST /api/sh/mcp  (Authorization: Bearer <ターンのトークン>)   専用シェル crunch-sh の Streamable HTTP MCP（run・run_batch・session）
POST /api/sessions/:id/turn          {content, display} → 202（裏で実行開始）
GET  /api/sessions/:id/stream?from=N 実行中のターンのイベント（N番目から再生 → stream.live → … → stream.end）。各イベントの seq が N にあたる。画面は切れたら最後の seq + 1 からつなぎ直す（web/js/main.js attachRun）。ターンが終わったあとは stream.idle だけ。
     lean=1 で、再生する分を lean の形で送る（あとから来るライブのイベントはそのまま）。stream.live までの分は 1 回の書き込みでまとめて送る
     （大きい JSON の返事と、このストリームは、Accept-Encoding に gzip があれば gzip で圧縮する）
POST /api/sessions/:id/abort
POST /api/sessions/:id/queue {content, display}   作業中の指示を預ける（A）→ {mode:'queued', item}。ターンが動いていなければ 202 {mode:'started', turnId}
PATCH /api/sessions/:id/queue/:qid {text}         預けた指示の文を直す（添付は残る）→ {item}
DELETE /api/sessions/:id/queue/:qid               預けた指示を取り消す → {ok}
POST /api/sessions/:id/queue/:qid/send            預けた指示を今送る（ターンが動いていないときだけ）→ 202 {turnId}
POST /api/sessions/:id/queue/:qid/steer           預けた指示を今のターンに伝える（steer と同じ道）→ {mode:'steer'|'desk'|'board'|'question', …, from}。渡せなければ預かりに残して 409 err.queueSteerNoTurn / err.queueSteerCannot / err.queueSteerFiles
POST /api/sessions/:id/steer {content, display}   今のターンに伝える（B）→ {mode:'steer', id}。読めないターンなら {mode:'queued', item}、動いていなければ 202 {mode:'started', turnId}。選択肢のカードが待っていれば、その答えにする → {mode:'question', ok, how:'chat'}
POST /api/sessions/:id/question {id, answers?, notes?, chat?, skip?}   選択肢のカードに答える → {ok, how}。400 err.question.*（カードは待ったまま）、404 err.question.gone
GET  /api/sessions/:id/context       GRIMOIRE: system prompt・ツール・AGENTS.md・環境と、次のターンで送り直すかどうか
GET/PUT /api/instructions            全体用 AGENTS.md（{text}。空にするとファイルを消す。64KB まで）
POST /api/approval                   {id, decision: allow|always|deny}
GET  /api/models                     モデル一覧（ready / 🖼 / ◎）と既定
GET/PUT /api/settings                既定モデル・最大ステップ数（GET はプロバイダ一覧も。キーは返さない）
PUT/DELETE /api/settings/providers/:id   プロバイダの追加・編集・削除（組み込みはリセット）
POST /api/settings/providers/:id/discover  エンドポイントの GET /models を代理で呼ぶ
GET/POST/DELETE /api/workspaces      登録済みの作業フォルダ
GET  /api/fs?path=                   フォルダブラウザ（サブフォルダ名だけを返す）
GET  /api/harnesses                  連携ハーネス（Claude Code / Codex）の状態とモデル一覧
POST /api/harnesses/:id/refresh|login|logout   再チェック / ログイン用のターミナルを開く {method} / ログアウト
POST /api/turn                       会話履歴を丸ごと渡すステートレス版（スクリプト・録画用）
GET  /api/server                     このサーバー → {bootId, pid, startedAt, port, running: [{id, seq, title}], restart}（bootId は起動のたびに変わる）
POST /api/server/restart {when}      再起動を頼む。when: idle（作業中のターンが全部終わったら。既定）| now。もう動いている再起動があれば 409 err.restart.busy、when が違えば 400
DELETE /api/server/restart           待っている（か、失敗した）再起動を取り消す → {cancelled, …GET と同じ}
POST /api/server/handover {token}    新しいサーバーから古いサーバーへ（起動のときにもらった token だけ）。古いほうは保存して書くのをやめ、ターンを止め、答えたあとでポートを空ける
GET  /api/update                     新しい版 → {on, locked, current, latest: {version, date, notes: {ja, en}, url} | null, newer, skipped, show, checkedAt, failed, root}
PUT  /api/update {on?, skip?}        OPTIONS → DATA の ON / OFF（CRUNCH_UPDATE_CHECK があれば 400 err.updateLocked）、帯の「この版は知らせない」（skip: 版 | null）
POST /api/update/check               latest.json を今読む（OFF のときは読まない）→ GET と同じ
```

### 新しい版の確認（`server/update.js`）

- サーバーが、起動の 1 分後と、そのあと 24 時間ごとに `https://crunchcode.app/latest.json` を GET する（`CRUNCH_UPDATE_URL` で変えられる）。User-Agent は `crunch-code` だけ。10 秒・64 KB まで。リダイレクトは 3 回まで（https から http へは行かない）。
- 読んだ版が `package.json` の版より新しく、ON で、「この版は知らせない」の版でなければ `show: true`。比べ方は semver（`1.2.3-beta.1` は `1.2.3` より前）。
- 読むたびに、全部のページに `{ type: 'update', update }`（`/api/events`）。ページは `GET /api/update` でも読む。帯と画面は `web/js/update.js`、OPTIONS → DATA の行は `web/js/settings.js` の `updateRow`。
- データフォルダの `update.json` に、最後に読んだ中身・時刻・ON / OFF・「この版は知らせない」の版を残す。
- 読めなかったときは、ログに 1 行（`▶ update check: …`）と `failed: {at, why}`（メモリだけ）。前に読めた中身は残す。
- `CRUNCH_PROVIDER=mock` のサーバーは、`CRUNCH_UPDATE_URL` がないと読まない。テスト（`CRUNCH_TEST_HOOKS=1`）: `CRUNCH_TEST_UPDATE_FIRST`（ミリ秒）で 1 回目を早める（`scripts/lib/update-checks.mjs`: 手元の偽の latest.json で確かめる）。
- `site/latest.json` は `scripts/release.mjs` が書く（[website.md](website.md)）。

### 作業場所と空き（`server/storage.js`）

- 見る場所: データフォルダの `scratch/<セッション id>/`、`<一時フォルダ>/claude/<プロジェクト>/<Claude Code のセッション id>/`、`<一時フォルダ>/crunch-*`、`<一時フォルダ>/wsl-crashes`、データフォルダの `sessions-v1/`（移す前のセッションの写し: グループ `v1`）と `sessions-trash/<id>/`（削除済みのセッションのフォルダ: グループ `trash`）。大きさは、リンクとジャンクションをたどらずに数える。
- `v1`・`trash` は「今すぐ片付ける」だけ。日数によらず出て、画面では最初はチェックが外れている（入れたときだけ削除）。自動の削除には入らない。`allowed` は `v1` では `sessions-v1` そのもの、`trash` ではその中のフォルダだけを通す（`sessions/` は通さない）。
- 自動の削除: 起動の 10 分後と 1 時間ごと。`settings.cleanupDays`（`config.json`、既定 7、0 で OFF）日のあいだ使っていないセッションの作業場所と、そのセッションの Claude Code の一時フォルダ（`s.harnessSessions['claude-code']`）。削除済みのセッションの Claude Code の一時フォルダは、`storage.json` に残した id で見つけ、1 日たったら削除する。「使った」は `s.updatedAt` と作業場所のいちばん新しいファイルの時刻の新しいほう。対象外: `store.runs` にあるセッション、`meta().state` が `working`・`blocked`、`kind` が `skill`・`gm`。
- 削除は `removeTree`: 読み取り専用のファイルは書けるようにしてから消す。リンクとジャンクションはリンクだけを外す。消せないファイルがあっても、残りを消し続け、残った数と大きさを返す。削除する前に、場所の中か（場所そのものでないか）を `allowed` で確かめる。
- 「今すぐ片付ける」: `POST /api/storage/plan` と `/clean` は `{ days, groups }` だけを受け取り（`days`: 1・3・7・14・30、`groups`: scratch・claude・leftovers・wsl・v1・trash）、削除するものをサーバーで決め直す。画面がパスを送ることはない。
- 空き: `diskFree`（Node 18.15 以上は `fs.statfs`、Node 16 の Windows は PowerShell の `System.IO.DriveInfo`、ほかは `df -kP`）。5 分ごと。`settings.lowDiskGb`（既定 5、0 で OFF）を下回ると、全部のページに `{ type: 'storage', storage }`（`/api/events`。帯は `web/js/storage-bar.js`）と、GameMaster の `addNotice({ kind: 'disk', key: 'disk:<ドライブ>:<日付>', … })`。1 GB 上に戻ると、もう一度 `{ type: 'storage' }`。
- 記録: `storage.json`（最後の 20 回の削除、Claude Code のセッション id と Crunch Code のセッション id の組）。サーバーのログに `▶ storage: deleted …`。
- 子プロセスの環境変数 `CRUNCH_SCRATCH`: 自前のループの `run_command`（`server/agent.js`）、Claude Code（`harness/claude.js`）、Codex（`harness/codex.js`）、ACP のエージェント（`harness/acp.js`）に、セッションの作業場所を渡す（指示文の「一時ファイルはここに」と同じ場所）。
- テストのブラウザのプロフィールは、共有の `scratch/_test-browsers/`（`scripts/lib/cdp.mjs`、[testing.md](testing.md)）。名前がセッションの id ではないので、自動の削除も起動時の掃除も触らない。STORAGE は大きさだけを出す。
- テスト: `CRUNCH_TEST_TEMP_ROOT` で一時フォルダを差し替える（テスト用サーバーは必ず渡す）。`scripts/lib/storage-checks.mjs`。

### セッションの保存（`server/session-disk.js`・`server/session-files.js`）

- ファイル（新しい形）:
  - `sessions/<id>.json`: 見出し。セッションの設定と状態、新しい 20 ターンの行（どれも `events: []`）、`messages: []`、`store: 2`、`turnsTotal`、動いているターン（`running`）。前の版の Crunch Code も読める（古いターンは中身のない行に見える）。
  - `sessions/<id>/index.jsonl`: 終わったターンの行（イベントなし、指示の文は 400 字まで、添付の縮小画像なし）。1 行に 1 ターン、追記だけ。あとからの変更（`result`・`clientStats`）は `{"patch": <ターン id>, "set": {…}}` の行。上書きの行が 2 割を超えたら書き直す。
  - `sessions/<id>/messages.json`: モデルが読む会話。
  - `sessions/<id>/turns/<ターン id>.json`: 終わったターンの全部。`turns/<ターン id>.jsonl`: 動いているターン（1 行目が `_turn`、そのあとイベント、ときどき `_stats`）。
  - `sessions-v1/`: 移す前のファイルの写し（アプリは消さない）。`sessions-trash/`: 見出しのないフォルダ（消さずに移す）。
- 起動（`SessionDisk.load`）: 古い形（1 つの JSON）のファイルは、ドライブの空きが「その大きさの 2 倍 ＋ 64 MB」以上のときだけ移す。足りないときは古い形のまま読み、古い形のまま保存する（`write`・`writeNow`。ログに 1 行）。空きは Node 18.15 以上は `fs.statfsSync`、Node 16 の Windows は PowerShell、ほかは `df -kP`。書きかけのファイル（`.tmp`、切れた行、残った追記のファイル、前の版が見出しに書き戻したもの）は `loadSession` が直す。
- メモリ（新しい形）: 見出し、一覧の行（イベントなし、指示の文は 400 字まで）、`messages`。ターンの全部（イベントと指示の全文）は、要るときに `store.turnOf(s, 行)`・`eventsOf` がターンのファイルから読む。読んだターンはキャッシュ（`TurnCache`。ファイルの大きさの合計が 32 MB を超えたら、いちばん前に使ったものから外す）に入る。書きかけの終わりのターンは、ファイルの代わりにメモリのものを使う。
  - 読む所: LOG（`detail`・`turns`・`output`・`diff`）、CLI に会話を渡す（`carry.js`: 新しい順に、要る分だけ）、GameMaster の `session_read`・`party_read`・報告の確かめ・`carryFor`（新しい順に、予算の分だけ。読まなかった古いターンは行から数える）、スキルの候補（`noteTurn`・`renoteCandidate`）、Swarm の再開（行が中断した Swarm のときだけ）。
  - `files_changed`: ターンの終わりに `sessions/<id>/edits.jsonl` に「そのターンのファイルの道具が書いたファイルと、最後に書いた時刻」を 1 行書く（`gm/commits.js turnEditsOf`）。`files_changed` はこれを読み（`editsByFile`）、ブロックの持ち主を出すとき（`hunks`）だけ、そのファイルを書いたターンを読む（`withLines`）。行のないターン（移したばかり）は、最初に聞かれたときに 1 回だけファイルから作る。
  - テスト（`CRUNCH_TEST_HOOKS=1`）: 一覧の行の `events` を読むと例外になる（`guardRow`）。行から直接イベントを読む所が残っていれば、テストで見つかる。
  - 古い形のセッション（空きが足りずに移さなかったもの）は、今までどおり全部のターンをメモリに持つ。
- 保存（新しい形）:
  - 見出し: `save(s, true)` はすぐ。`save(s)` は最初の変更から 1.5 秒あと（あとの変更で延ばさない）。`messages.json` は、長さ・最初・最後の要素が前に書いたときと違えば、見出しと一緒に書く。
  - 動いているターン: 新しいイベントを、多くても 1 秒に 1 回、追記のファイルに足す。BOSS・選択のカード・エラーなど、画面が待つもの（`onEvent` の `urgent`）はすぐ。見出しは、自分のフィールド（queue・harnessSessions など）が変わったときだけ書く。
  - ターンの終わり: 追記のファイルを書き切ってから、非同期で `messages.json` → ターンのファイル → 一覧の行（ここでターンが残る）→ 見出し → 追記のファイルを消す。1 つのセッションの終わりは 1 つずつ。`stream.end` と、それに続く知らせ（タブ・通知・GameMaster・キューの次）は、書き終わってから。
  - あとからの変更: スキルの候補はそのターンのファイルだけを書き直す。`result`・`clientStats` は一覧に上書きの行を足す（`store.turnChanged`）。どちらも、そのセッションの書きかけの終わりのあと。
  - 止めるとき・再起動の引き継ぎ（`flushAll`）: 追記のファイル・書きかけの終わり・見出しを、その場で全部書く。そのあと `freeze` で書くのをやめる。
- 古い形と新しい形の `compact`（文字の差分をつなぐ）は同じもの（`compactEvents`）。
- 道具: `node scripts/session-store.mjs check | verify | export-v1 | restore-v1 | bench`（[testing.md](testing.md)）。テストやスキルがセッションを読むときは `readSession`（どちらの形でも、前の形の 1 つの JSON にして返す）。

### サーバーの再起動（`server/restart.js`）

- 古いサーバーが、新しいサーバーを切り離して起動する。同じ node・同じ引数（`--open` は除く）・同じ作業フォルダ・同じ環境変数。環境変数 `CRUNCH_HANDOVER` に、古いサーバーのポートと token を入れる（新しいサーバーは読んだらすぐ消す。そこから起動するものには渡らない）。Windows では窓を出さない。出力はデータフォルダの `logs/server-restart.log`。
- 新しいサーバー（`server/index.js`）は、import を全部読み終えてから `takeOver()` で古いサーバーに `POST /api/server/handover` を送る。データフォルダを読むのはそのあと。読み込めないファイル（構文エラーなど）があると、ここまで来ずに終わる。
- 古いサーバーは、セッション・共通バトル・Cr の記録を保存し、セッションを書くのをやめ（`store.freeze()`）、動いているターンを止める（ディスクには途中のターンが残っているので、新しいサーバーでは「中断」になる。ふつうの再起動と同じ）。ターンは新しく始めない（503 err.restart.busy）。答えを返してから、ポートを閉じる。
- 新しいサーバーは、ポートが空くまで 250 ミリ秒ごとに listen し直す。古いサーバーは、ポートで `GET /api/server` を聞き、bootId が変わったら終わる（終了コード 0。`npm start` にもエラーは出ない）。親とのチャンネルがあれば（`scripts/tailnet.mjs`）、先に `{type: 'restarted', pid}` を送る。`scripts/tailnet.mjs` はそれを受けたら `tailscale serve` を止めずに終わる。
- 新しいサーバーが答える前に終わったとき・決まった時間（起動から 90 秒・ポートを空けてから 60 秒）に答えないときは、古いサーバーが新しいほうを止め、ポートを取り直し、保存を再開し、失敗をページに知らせる（`server.restart` イベントの `restart.phase: 'failed'`、理由とログの最後）。サーバーがどちらもない状態にはならない。
- ページは `server.restart` イベント（`/api/events`）で、待っている・起動している・再起動中・失敗を出す。再起動中は `GET /api/server` を聞き、bootId が変わったら読み直す（`web/js/restart.js`）。
- テスト（`CRUNCH_TEST_HOOKS=1`）: `POST /api/server/restart` の `test: 'before' | 'after'` で、新しいサーバーを引き継ぎの前か後で失敗させる（`scripts/lib/restart-checks.mjs`）。

## イベントプロトコル（ターンの SSE）

バックエンドを差し替えても同じ演出が動くよう、ターンは turn / step / tool の流れで届く。

```
turn.start
  context {instructions:{status,files}, runtime:{date,tz,branch}, tokens}   ← AGENTS.md / 環境を足したターンだけ
  context {crunch:{id,phase,by?,trigger?,before?,after?,limit?,turns?,tools?,chars?,ms?,summary?,reason?}}
                                                       → CRUNCH の 1 行（下の「CRUNCH」。各ステップの前、ハーネスはいつでも）
  step.start {step}
    prefill.start {segments:[{label,tokens,cached}]}   → BREAKTHROUGH
    prefill.end                                        → モデルが答え始めた（PREFILL CLEAR!）
    thinking.start {redacted?}                         → DEEP DIVE（思考のブロックが始まった。中身が来なくても出る）
    thinking.delta {text} … thinking.end               → DEEP DIVE（delta が1つもなければ「中身は届かなかった」と秒数）
    ※ FIRST TOKEN / TTFT は prefill.end ではなく、最初の thinking.delta・text.delta・tool.call の t で測る
    text.delta {text}                                  → LOOT STREAM
    tool.call {id,name,args} / tool.result {id,ok,summary,output}
    workflow.start {workflow:{id,title,phases:[{id,title,members:[{id,label}]}]}}
    workflow.update {id,phaseId,memberId?,status} / workflow.end {id,status}
    usage {prompt,completion,cacheHit,reasoning}
  step.end
    approval.request {id,tool,target,preview,risk,note,heads?,headsWhy?,noAlways?} → POST /api/approval {id,decision}
    approval.resolved {id,decision} / approval.auto {id,tool}
    question.request {id,source,model?,title?,questions:[{id,header,question,kind,options,multi,other,secret,…}]} → POST /api/sessions/:id/question
    question.resolved {id,how:answered|chat|skipped|aborted,answers?,text?}   ← 隠す答えの文は '(hidden)'
    notice {message}
  steer {id,text}                                      → 今のターンに伝えた指示（下の「作業中の指示」）
  steer.read {ids}                                     → ランナーが AI に渡した
turn.end {messages}      ← 会話履歴に追加するメッセージ
steer.queued {ids}       ← AI が読む前にターンが終わった指示（次のターンに回した）
error {message}
```

`stream.live` は `origin`（`'queue'` か `null`）と `lane`（共通バトルでのこのターンの `{power, mult, resumed}`）と `owner`（このターンの Cr を数える端末）を持つ。持ち主が流れを離れると `{type: 'stream.owner', device}` が来る。`tool.call` は `card`（TOOL DEX のカード: `{uses, isNew, levelUp, level, next}`）を持つ。`stream.end` と保存したターンは `battle`（ターンの終わりの共通バトル: `{mult, stage, color, over, power, inMult, resumed, gained, broke}`）を持つ。

## 共通バトル（`server/battle.js`・`web/js/battle-core.js`）

全部のセッションで1つのバトル。PC とスマホで同じ数が見え、読み込み直しても消えない。

- **状態**: `idle`（どのターンも動いていない）・`live`（どれかが動いている）・`after`（全部止まった。`HOLD` 3.2 秒保ち、そのあと `COOL` 2.2 秒ごとに色の段を1つ下げる。1段ずつ必ず下がるように、倍率はその段の中の位置を保って下げる `oneStageDown`）。`after` の間にターンが始まれば、そこから続く。
- **レーン**: 動いているターン1つにつき1つ（`sessions.js` の `startTurn`・`startStudioTurn` → `laneStart`、`finish` → `laneEnd`）。`{power, mult}` は `display.info` から。`origin: 'queue'` のターンは、同じセッションの前のターンの `power`・`mult` を引き継ぐ（`resumed`）。入力の段（`display.info.stage`、0–6）は、`queue` でないターンだけ `start` を上げる。
- **当たり**: `onEvent` の最後に `battle.event(sid, ev)`。重み（`HIT`）: tool.call 0.06、tool.result（ok）0.1、PARRY 0.4、DODGE 0.12、approval.auto 0.12、RAID のメンバー撃破 0.4、orch.dispatch.end（done / ok）0.25、orch.verdict（success）0.3、文章 400 トークンごとに 0.04（思考は半分）、ARENA の宝箱 0.2。どのセッションも同じ。1つの当たりの増え方 = 重み × min(1.5, 1 + コンボ / 40)。上限はない。
- **数えるターン**: `SessionStore` が動かす全部のターン（ふつう・スキル作り・キャラの STUDIO・RAID・Swarm）。RAID は、セッションのターンに届くイベント（メンバー・作業役の終わり・判定・作業役の承認）を数える。Swarm は、タスクの完了（`swarm.status` done: 0.4）・共有ブランチへのマージ（`swarm.merge`: 0.25）・成果物（`swarm.publish`: 0.1）と、AI の承認を数える。GUILD → KERNEL の台本のデモ（`server/swarm/index.js`）は数えない。
- **時計**（`battleRuns()` の値で `tick`）: 作業中のターンが1つでもあり、どのターンからも 2 秒以上イベントがなければ止まる。全部のターンがあなた待ち（承認・ゲート）なら進む。進んでいて 10 秒当たりがなければ、倍率が 1 秒に 3.5% ずつ下がる。コンボは 6 秒で切れる。
- **BOSS DEFEAT BONUS**: 全部のターンがあなた待ちになった瞬間に `held = {battle, combo, start, pending}`。`pending` のどれかの答え（`approval.resolved`・`orch.party.resolved`・`rules.review.resolved`）で、倍率・コンボ・`start` を `held` まで戻し、そのあと答えの当たりを足す。下がっていたときだけ `restore: {from, to, waited, sid, decision}` を次の `battle` イベントに入れる。`pending` が全部、答えなしに消えたら（STOP・失敗）`held` を捨てる。STOP で閉じた承認（拒否として閉じる）は答えに数えない。
- **色の段**: `start` + 倍率の段。倍率の段は ×2・×4・×8 で1つずつ、そこから ×3 ごと（`threshold(k)`）。上限はない。画面は 6 まで、6 を超えた分は `over`。
- **失敗**: `error` で終わったターンはコンボだけ 0 にする（`broke`）。`aborted` は何も変えない。
- **`battle` イベント**（`/api/events`）: `{state, mult, combo, stage, color, over, power, lanes:[{sid, power}], held, peak, maxCombo, turns, sessions, startedAt, endedAt, seq, hitsBy, upBy, broke?, restore?, ended?}`。当たりがある間は 0.15 秒に1回まで。段・状態・`held`・レーンが変わったとき、コンボが切れたとき、BONUS のときはすぐ。`ended`（BATTLE END）は `after` になって 1 秒後に1回（すぐ次のターンが始まる預かりのときに出さないため）。
- **保存**: `DATA_DIR/battle.json`。変わってから 2 秒後と、サーバーを止めるとき。起動したときは、動いていたバトルを `after` として読み、止まっていた時間の分だけ冷ます。
- **Boss Bounty**: BOSS DEFEAT BONUS のとき、`battle.onRestore`（`index.js`）が `progress.bossBounty(戻った段)` を呼び、払った Cr を `restore.cr` に入れる。

## Cr・LV・SHOP の記録（`server/progress.js`・`web/js/progress-core.js`・`web/js/economy.js`）

全部の端末で1つの記録。`DATA_DIR/progress.json` に `{id, rev, dopa, lifetime, levels, stats, cards, streak, paid, devices, imports}`。LV は `lifetime` から決まる（`levelOf`）。

- **端末**: 画面は初めて開いたときに `crunch:device`（16 文字）を作る。PC のブラウザと iPhone のホーム画面のアプリは別の端末。
- **操作（ops）**: 画面は「いくつ足したか」だけを送る。`n` は端末ごとに 1 ずつ増え、サーバーは端末ごとの最後の `n`（`devices[device].n`）を保存する。それ以下の番号は数えない（送り直し、再起動のあとも二重にならない）。組の中に形の違うものがあれば、組ごと 400（何も足さない）。受け付けたら `progress.json` に書いてから返事をする。
- **画面の写し**: `economy.js` の `Economy`。サーバーの値（`progress` イベント、ops の返事）+ まだ受け付けられていない自分の操作を出す。操作は localStorage の `crunch:ops` に残し、0.6 秒ごとにまとめて送る（同じ種類は1つにまとめる）。`progress.acks[device]` 以下の操作は捨てる。`stat` は keys・lines・crits・perfects・bestCombo・bestMult だけ（turns・tools・tokens はサーバーがターンの終わりに数える）。
- **ターンの持ち主**: `/stream?device=` で、最初につないだ端末が持ち主（`run.owner`）。`earn` の `auto: true`（AI の出来事から出る Cr）は、`turnId` の持ち主の端末のものだけ数える。`auto: false`（`click`・`combo`: タップと入力）はどの端末のものも数える。持ち主が離れたら、次の端末に移す（`stream.owner`）。ターンが終わったあと 2 分は持ち主を覚えている（遅れて届く組のため）。
- **買う**: `from` が今の LV と同じで、MAX でなく、Cr が足りるときだけ。`n` は買う操作だけの番号の列（`devices[device].b`。ops の番号とは別なので、買う返事を待つ間のタップが古い番号と見なされない）で、同じ `n` の買うには最初の返事（`devices[device].buys`、新しい 20 件）を返す。
- **ターンの結果**: ターンが終わったとき、流れに端末がつないでいれば「見ていたターン」。画面が `POST /api/progress/result` で聞く（先に自分の ops を送る）。ランク = そのターンの `turnId` が付いた `earn` の合計 ÷ `xpFor(LV)`、STREAK（クリアで +1、失敗で 0、STOP は変えない）、SCORE（`stream.end.battle` と `scoreOf`）、SCORE の Cr（`scoreBonusOf`: `SCORE^payout × 2 × dividend`）。結果はターンの記録の `result` と `clientStats` に残り、`paid` に入る。誰も聞かなければ 15 秒後にサーバーが出す（`CRUNCH_TEST_HOOKS=1` のとき `CRUNCH_TEST_RESULT_WAIT` で変えられる）。
- **配当**: 見ていなかったターンは、`PATCH /api/sessions/:id {seen: true}` のときに `collect` が払う（`lootOf`: 6 割 × (1 + 色の段 × Loot Link)）。返事に `loot: {amount, bonus, stage}`。`paid` に入るので1回だけ。結果が出るのを待っているターンには払わない。
- **TOOL DEX**: `sessions.js onEvent` が `tool.call` を数え、`ev.card` に入れてから流す。`tool.result` で ✓ / ✗ を数える。どのセッションのツールも数える。
- **GOALS**: 表は `battle-core.js` の `GOALS`（`goalThreshold(id, step)`: 表のあとは目標ごとの決まり、`goalStepOf(id, 値)`）。1つのバトルの記録は `metrics(B)`（`peak`・`maxCombo`・`maxParallel`・`rainbowBest`・バトルの長さ・`turns`・`overBest`・`bonusBest`）。`server/battle.js` が時計ごと（0.25 秒）と知らせのたびに `onMetrics` → `progress.goalsCheck(m)`。これまでの最高は `records`、届いた STEP は `goals`。新しい STEP ごとにごほうび（`goalRewardOf`: `xpFor(LV) × 0.25 × 2^(STEP−1) × Goal Bounty`）を足し、`{type: 'goal', goal: {id, step, threshold, next, reward}}` を全部の画面に送る（`progress` の知らせより先）。記録が少し良くなっただけのときは 10 秒後にまとめて書き、5 秒に1回知らせる。画面は端末ごとに `crunch:goals-seen` で見せた STEP を覚え、見ていない間に届いたものは次に見えたとき QUEST LOG に1行だけ出す。テストで Cr をちょうどの数で確かめる間は、`CRUNCH_TEST_HOOKS=1` と `CRUNCH_TEST_GOALS=off` で判定を止める（`server-test.js` は最後の 4e だけ入れる）。
- **引き継ぎ（A）**: 画面はサーバーの記録が来たあと、localStorage の `adhd-herness:save:v1` があり、`crunch:progress-imported` がこのサーバーの `id` でなければ、1回だけ送る。前の記録は消さず、`adhd-herness:save:v1:backup` に写しも作る。サーバーは `importSave`: `lifetime` が `imports.base`（前に使った記録）より大きければ、その記録 + （今の記録 − base）にする（Cr は差し引き、LV は買い足した分、数は増えた分）。小さければ使わない（払ったターンの一覧だけ合わせる）。同じ端末と、同じ記録の指紋（`fingerprint`）は1回だけ。

### 「常に許可」の単位（`server/approvals.js`・`server/tools.js` の `commandHeads`）

- コマンド（`tool: "run_command"`。自前の `run_command`、Claude Code の `Bash`・`PowerShell`、Codex と ACP のコマンド）は、`describeForApproval` がコマンドの先頭の一覧 `heads` を付ける。`&&`・`||`・`;`・`|`・`&`・改行で区切った部分ごとに1つ（`partHeads`）:
  - 読むだけのコマンド（`readOnlyHead`: grep・rg・sed・awk・head・tail・cat・wc・ls・find・sort・uniq・cut・echo・diff・jq・git status/log/diff/show・PowerShell の Get-Content などの読む cmdlet）は、プログラム名（sed は `-n` も、git はサブコマンドも）。`describeForApproval` は `headsReadOnly` でそれを示す。書いたり動かしたりできる形（sed -i・sed の w・awk の print >・git diff --output・find -fprint・sort -o・uniq IN OUT）はいつもの先頭（読むだけの先頭と同じ文字になるときは、その部分の全文）。sed の e・awk の system( とパイプ・rg --pre は `code` / `runs`。sed のスクリプトは `sedScriptKind`、awk のプログラムは `awkProgramKind` で読む。
  - プログラム名と最初の引数。引数がパスか URL なら最後の `/` か `\` まで（URL はホストまでは残す。`sed`・`awk`・`grep`・`jq` の最初の引数は切らない）。
  - 最初の引数がオプションなら、オプションでない最初の語まで。値を取るオプション（`ARG_VALUES`: curl・wget・node・python・sh・ssh・scp・make・npm・docker・ruby・php・PowerShell）は値も入れて先を見る。
  - 前の `VAR=値` はそのまま入れる。プログラムのない `VAR=値` だけの部分は先頭にしない（`S=/x/y; ls $S` → `ls`）。ただし、名前が `STEERING_VARS`（PATH・CDPATH・IFS・NODE_*・GIT_* など、後ろのプログラムやシェルの動きを変える名前）に当たるか、サーバーの `process.env` にある（シェルが後ろのプログラムに渡す）ときと、前置きの後ろ（`timeout 5 X=1` は `X=1` という名前のプログラムを動かす）では、今まで通り先頭にする。後ろのコマンドを動かす前置き（`WRAPPERS`: timeout・env・nice・nohup・time・exec・command・sudo・doas・start・call・runas・watch・npx・npm exec・uv run など）は、前置きとそのオプション・値に、後ろのコマンドの先頭をつなげる（`watch` は `-x` がなければ残りを1つのシェルの行として読む）。時間・優先度・間隔・バッファの値（`WRAPPERS` の `drop`・`dropPositional`: timeout の秒数と `-k`・`-s`、`nice -n`、`ionice -c -n`、`watch -n`、`stdbuf -i -o -e`）は、オプションごと先頭から外す（`timeout 300 node x.js` → `timeout node x.js`）。
  - 部分の頭の sh のキーワード（`do`・`then`・`else`・`elif`・`if`・`while`・`until`・`!`）は飛ばす（`stripKeywords`）。`done`・`fi`・`esac` で始まる部分と、`for`・`select` の部分は先頭にしない。cmd.exe の `if`・`for` は `block`。
  - Git Bash の `//X`（`//PID`・`//T`）はオプション（`isOpt`）。`cmd //c` も `cmd /c` と同じ。
  - git はサブコマンドの前のオプション（`-C`・`-c`・`--git-dir`・`--work-tree` などは値も）とサブコマンド。`npm|pnpm|yarn|bun run`・`go run`・`deno run` はスクリプトまで（`RUNS_SCRIPT`）。
  - `bash -lc '…'`・`powershell -Command "…"`・`cmd /c "…"` のように引用符で包んだスクリプトが1つだけなら、中のスクリプトで決める（`cmd /c` は引用符がなくても残りの語）。
  - `commandHeads(command, { dialect, cwd, writable })`: `cwd` は作業フォルダ、`writable` はセッションの作業場所。作業フォルダか作業場所の中への `cd`・`pushd`・`Set-Location` は先頭に数えず、行の中の今の場所を動かす（Git Bash の `/c/…` は `C:…`）。`>`・`>>`・`2>`・`&>` の書き出し先は、作業場所の中（リンクをたどった本当の場所でも）だけ通す。相対パスは、同じ行で絶対パスの `cd` をしたあとだけ。
- 先頭を決められない行は `heads` の代わりに `headsWhy` を付ける（`subst`: `$( )`・`` ` ``・`( )`、`block`: `{ }`、`redirect`: 作業場所の外への `>`、`quote`: 閉じない引用符・`\"`・`^"`・cmd.exe での `' '` の中の区切り、`code`: コードを引数や入力で渡す形（node -e、python -c、ruby/perl -e、php -r、deno eval、eval、取り出せない sh -c / powershell -Command、-EncodedCommand、パイプや `<` からプログラムを読むインタープリター、ssh の遠隔コマンド）、`runs`: xargs・parallel・find -exec、`var`: 変数を含む先頭（`$`・`%X%`・`!X!`）、外した値の中の変数、または引数に変数があり、オプションで書いたり動かしたりできるコマンド（`SAFE_WITH_VARS` にない: find・sed・awk・rg・git など全部。cat・ls・grep・echo などの読むだけのものは除く）、`kill`: プロセスを止めるコマンド（`stopsProcesses`: taskkill・tskill・Stop-Process・spps・kill・pkill・killall・kill-port・fkill・wmic process … delete / terminate）、`empty`）。このときは `noAlways`（毎回聞く）。
- 権限を変えるコマンド（chmod・chown・chgrp・setfacl・chattr・cacls・Set-Acl・takeown・icacls の `/grant`・`/deny`・`/setowner`・`/reset`・`/remove`・`/inheritance`・`/setintegritylevel`・`/restore`・`/substitute`）は `DANGER` に入れてある（高危険）。
- 行の読み方は `dialect` で変える。`cmd`（Windows での自前の `run_command` と ACP のコマンド）は `'` を引用符として扱わない。`posix`（Claude Code・Codex と、Windows 以外の `run_command`・ACP）は `' '` の中をそのままの文字として扱う。
- `always` はセッションごとに `{ key, tool, head?, ro? }` を持つ（`ro`: 読むだけのコマンドの先頭。表示だけに使い、当たるかどうかは `head` で決める）。セッションの保存ファイルの `always` に書き、起動時に `restoreAlways` で戻す（変わるたびに `onAlwaysChange` で保存）。戻すときに、コマンドの先頭を今の決まりで読み直す（`reviseSavedHead`: キーワード・変数・`//` で切れた先頭・高危険・プロセスを止める形・今は先頭にならない `VAR=値` だけの先頭は消し、前置きの値は外す。変わったら保存し直す）。セッションを削除すると一緒に削除される。コマンドは `key = "run_command:<先頭>"`、ほかは `key = <ツール>`。コマンドは全部の `heads` が `always` にあるときだけ自動で通す。高危険（`risk: "high"`）は覚えず、自動でも通さない。
- セッションの `always`（`GET /api/sessions/:id` の `session.always`）は `[{ key, tool, head?, ro? }]`。取り消しは `PATCH {revokeAlways: key}`。
- ALWAYS で許可しても、Codex には `accept`、ACP には `allow_once` で答える（コマンドもファイルの変更も。ハーネス側の広い記憶を使わず、次も Crunch Code が判定する。禁則事項の当てはめを通り抜けないため）。

### 禁則事項（`server/prohibitions.js`・`server/prohibit-match.js`）

使い方・形・止められる操作の一覧は [rules.md](rules.md)。仕組みの要点:

- 各ハーネスは、許可の問い合わせの `details` に共通の形の操作 `op` を付ける（`{ kind: 'command', command, dialect, cwd }`、`{ kind: 'write' | 'read', paths, cwd, change? }`）。`describeForApproval` が自前のツールの分を作り、Claude Code・Codex・ACP は自分のツールの分を足す。`op` はサーバーの中だけで使い、イベントには載せない。
- `requestApproval` は最初に `checkOperation(セッションの作業フォルダ, op)` を見る（`setWorkspaceOf` で sessions.js がスコープ → 作業フォルダを渡す）。当たれば `approval.request` に `prohibited`（当たった禁則事項、項目の中身、変更の差分、AI の理由）を付けて待つ（`noAlways`）。読み取り専用モードは書き込み・対象外コマンドを断る。答えは `allow` / `deny`。
- 組み込みの `builtin:keys`・`builtin:skills` は、作業フォルダに関係なく `approvals.js` の `builtinHits` が当てる（鍵のファイル: `server/keyfiles.js` の `keyShapeIn`・`holdsKeysIn`、コマンドは `tools.js` の `touchesKeys`。スキル: `skills/guard.js` の `skillsHomeWrite`）。`builtin:keys` の警告は `prohibited.hidden: true` で、差分・案・`preview` を送らない（`publicOf(details, hidden)`）。読み取り専用モードで断るときの `approval.auto` も同じ。
- 許可モードで決めるのは `decideByMode`: データフォルダを名指しするコマンド（`details.sensitive`）は、読み取り専用なら断り、フルアクセスなら通し、ほかは毎回確認（`applyMode` で切り替えたときも同じ）。フルアクセスで止まるのは、禁則事項の警告とスキル作りの柵（`fenceRefusal`）だけ。
- 自動編集でのコマンド: 結果を見る守り（`server/outcome.js`）が効く通常セッション（`details.watched`）では、高危険とデータフォルダを名指しするもの以外のコマンドも自動で通し、実行後のファイル変化で守るファイルを検査する（[rules.md](rules.md) の「結果を見る守りとの分担」）。監視対象外のセッション（GameMaster・RAID・Swarm など）では、従来どおり `readsOnlyCommand(details)` で読むだけのコマンドだけを通す（理由は `mode:edit:read`）。条件: 全部の先頭（`heads`）が `headsReadOnly` にあり、先頭のプログラムが `READ_ONLY`・git・rg・find・sort・uniq・sed・awk（前に置けるのは timeout・time・nice・stdbuf だけ、`VAR=` は不可）、`parseCommand` で見てファイルへの書き出し（`>`・`>>`・`2>`、null デバイスは除く）がない、高危険でもデータフォルダでもない。禁則事項と柵は先に見る。
- スキル作りの柵（`fenceRefusal`）は、ファイルの書き込みに加えてコマンドも見る: `server/fence.js` の `fenceWrites(command, dialect, cwd, dirs)` が、書くと分かる形（リダイレクト、rm・mkdir・cp・mv など、sed -i・curl -o・wget、読むだけでない git、npm などの install、書き込むコード）の書く先を `placeWord` で置き、柵の外か、置けない（変数・`$( )`・xargs・場所のないコード）なら断る。ほかのプログラムは見ない（スクリプトの中は見えない）。スキル作りのセッションは `smith.js open` でフルアクセスで始まる。
- 自前のループのファイルのツール: セッションの `approve.full()`（`sessions.js`）が真のとき、`resolveInside` はデータフォルダも作業フォルダと同じに扱い、鍵のファイルだけ断る。許可か `approve.check` を通った呼び出し（`executeTool(…, { keys: true })`）では、警告の「今回だけ許す」のあとなので鍵のファイルも通す。`grep` はどのモードでも鍵のファイルを読まない（`grep-worker.js` の `keyRoots`）。RAID の作業役と Swarm の AI には `approve.full` を渡さない（自分のフォルダから出ない）。
- Codex の `item/permissions/requestApproval`（そのターンのサンドボックスを広げる求め）は、どのモードでも空で答える。認めると、そのあとのコマンドが問い合わせなしにサンドボックスの中で動き、禁則事項で見られなくなるため。
- `approve.check`（`checkProhibited`）: 禁則事項だけを当てはめる入口。自前のループの読むツールと Claude Code の PreToolUse フックが使う。
- `recheckProhibited(root)`: 禁則事項を書き換えた API が呼ぶ。待っている警告を当てはめ直し、当たらなければ `approval.resolved`（`prohibited: 'fixed'`, `decision: 'allow'`）、当たれば `approval.request`（`again: true`）を出し直す。
- 止めた理由の文は `onBlocked` で呼び出し元に渡す（自前のループ・Claude Code は AI に返す）。Codex・ACP（`CAPS.reasons: false`）は、sessions.js が次のターンの `notice`（入力の前の `<system-reminder>`）で渡す。Codex（`CAPS.instructionsEachTurn: false`）は、禁則事項が変わったときも `notice` で渡す。
- ハーネスのできること（`CAPS`）: `preToolHook`（全部のツールを前もって見せる）、`reasons`（止めた理由の文を返せる）、`instructionsEachTurn`（指示を毎ターン差し替えられる）。`HarnessRegistry.caps(id)`。

### 作業場所（scratch）

- `DATA_DIR/scratch/<セッション id>/`。ターンの開始時に作り、セッションを消すと消す。起動時に、セッションのない分を消す（`SessionStore.sweepScratch`）。
- `server/tools.js`: `OFF_LIMITS_EXCEPT` に `scratch` を入れる（`worktrees` と同じ扱い。`touchesDataDir` はここを名指しするコマンドを止めない。変数やコードのあとにデータフォルダの名前を書いた形（`/c/Users/$USER/.crunch-code/scratch/<id>`、`homedir() + '/.crunch-code/scratch/…'`）も、名前のすぐあとが例外の場所なら止めない（`exceptOnly`）。ここから `..` で上がるコマンドは止める）。ファイルのツールは `executeTool(…, { roots: [scratch] })` で、このセッションの作業場所だけを作業フォルダと同じに扱う。
- 伝え方: 自前のループは system prompt の Environment、ハーネスは追加の指示文の先頭（`prompt.js` の `scratchRules`）。ハーネスには `editRules`（ファイルは編集のツールで書き換え、`node -e`・`sed -i`・`cat >>` などのコマンドで書き換えない）も足す。Claude Code には `--add-dir <scratch>` も渡す。
- RAID のワーカー: `Raid.workerScratch` が `DATA_DIR/scratch/<セッション id>/<run id>-<task id>/`（統合役は `<run id>-int`）を作り、`runDispatch` が runner の `scratch` に渡す（ふつうのターンと同じ伝え方）。セッションの作業場所の中なので、セッションを削除すると一緒に削除される。強制（enforced）のカーネルは、ワーカー自身の作業場所への書き込みを確かめない（`worker.js` の `guardOf`。ほかのタスクが持つことはないため）。
- ワーカーのログの 📂: 作業役の記録（`run.json` の `dispatches[].scratch`）にフォルダの名前を残し、`Orchestrator.scratchOf(セッション, run, dispatch)` がそのセッションの run の分だけを返す。`GET /api/sessions/:id/orch/scratch?run=&dispatch=` は一覧（新しい順、200 件まで、深さ 4 まで、リンクはたどらない）、`…/orch/scratch/file?…&path=` は画像ならそのまま（`media.js`）、それ以外は最初の 256 KB を `redactText`（`skills/digest.js`）を通したテキスト、NUL を含むファイルは `{ binary: true }`（`server/scratch-files.js`）。フォルダの外を指すパスは 403。
- Swarm の AI: `Swarm.scratchFor`（`server/swarm/run.js`）が `DATA_DIR/scratch/<セッション id>/<swarm id>-<A〜E>/` を作って runner に渡す。`guardFor` は、ここへの書き込みをカーネルに確かめずに通す。作業ログの 📂 は `GET /api/sessions/:id/swarm/scratch?run=&agent=`（下の「Swarm」）。

## 作業中の指示（A: 預け、B: steer）

ターンの実行中に送られた指示の扱い。使い方は [docs/guide/play.md](guide/play.md#作業中に指示を送る)。サーバーは `server/sessions.js`、API は上の一覧。

### A. 預け（`s.queue`）

- `s.queue` はセッションの保存ファイルに残る。上限は `QUEUE_MAX` = 3。
- 1件の形: `{ id: 'q' + 16進6桁, content, display, text, uiLang, createdAt }`。`text` は打った文（添付のテキストファイルの `<attachment>` ブロックを除く）。`uiLang` は預けたページの言語（エラーの文と BOSS の1行説明に使う）。
- `meta(s).queue` は `{ id, text（4000字まで）, attachments（添付の数）, createdAt }` の一覧。画面はこれで一覧を描く。別の端末の変更も、セッションの meta で届く。
- `enqueue`: ターンが動いていなければ、すぐ `startTurn(…, { origin: 'queue' })`（`mode: 'started'`）。動いていれば末尾に足して保存する。4つ目は 409 `err.queueFull`。キャラのセッション（`s.kind === 'character'`）は 409 `err.queueCharacter`。
- `editQueued`: 打った文だけを置き換える（`withText`。添付のテキストファイルと画像は残す）。文も添付も空になるなら 400 `err.queueEmpty`。もうない指示は 404 `err.queueGone`。
- `unqueue`: 消す。もうない指示は 404 `err.queueGone`。消して `s.queue` が空になったら、`s.queueHold` も消す。
- `sendQueued`: ターンが動いていないときだけ（動いていれば 409 `err.turnRunning`）。送れなければ元の位置に戻す。
- `steerQueued`: 預けた1件を、今のターンに `steer()` と同じ道で渡す（画面の預かりの行の「今伝える」）。道は `steerRoute(s, run, text)` で決める（`steer()` も同じものを使う）: 選択肢のカードが待っていて文がある → `'question'`、Swarm → `'board'`、RAID → `'desk'`、`run.inbox` → `'steer'`、どれでもない → `null`。添付を運べるのは `'steer'` だけ（カードと窓口は文だけを読み、Swarm の盤面は添付を断る）。次のときは預かりから外さずに 409 を返す: ターンが動いていない（`err.queueSteerNoTurn`）、道が `null`（`err.queueSteerCannot`）、添付があって道が `'steer'` でない（`err.queueSteerFiles`、`{n}` = 添付の数）。渡せたら預かりから外し（空になれば `s.queueHold` も消す）、`steer()` の答えに `from: qid` を付けて返す。`'steer'` で渡したものは新しい id の steer になり、読まれる前にターンが終わったら、ふつうの steer と同じく預かりの先頭に戻る。
- **自動の送信**: `finish()` の最後に、結果が `ok` か `error` で `s.queue` があり、`s.queueHold` がなければ、`setImmediate` で `sendNext(s)` を呼ぶ。先頭の1件を `startTurn(…, { origin: 'queue', auto: true })` で送る。
  - 結果が `aborted`（STOP）のときは送らない。STOP のあとも `s.queue` は残り、次のターン（手で送ったもの）が終わったら送る。
  - **止める（`s.queueHold`）**: `origin: 'queue'` のターンが `error` で終わり、文字（`run.answer`）も道具の呼び出し（`run.tools`）も RAID（`run.raid`）もなく、`s.queue` が残っているとき。`s.queueHold = { at, turnId, error }` をセッションに保存し、そのターンのイベント `{ type: 'queue.held', error, n }`（n = 残った数）を出す。`sendNext` は `s.queueHold` がある間は送らない。`meta(s).queueHold` は `{ at, error }` か `null`。画面は預かりの一覧に理由の行を出し、LOG に1行出す。
  - **また始める**: `startTurn` を `auto` なしで呼んだとき（手で送ったターン、「今送る」、ターンが動いていないときの `enqueue`）に `s.queueHold` を消す。そのターンが終わったら、ふつうに `sendNext` が動く。
  - BOSS の間はターンが終わっていない（`finish()` が来ない）ので、送らない。
  - 起動時（`load`）は `s.queue` を戻すだけで、送らない。
  - 送れなかったら（作業フォルダがない、キーがない など）、先頭に戻して保存し、全体の流れ（`/api/events`）に `{ type: 'queue.error', sessionId, message }` を送る。
- **`origin: 'queue'`**: 預けた指示から始まったターンの `run.origin`。載る場所は `meta.running.origin`、`GET /api/sessions/:id` の `run.origin`、`stream.live` の `origin`、ターンの記録の `origin`（実行中の保存では `partial.origin`）。共通バトル（`server/battle.js`）は、このターンのレーンを同じセッションの前のターンの POWER・MULT から始める（`lane.resumed: true`、入力の段は使わない）。画面は YOU の行に「⏭」を出し、ARENA のドリルにそのレーンの POWER を使う（`stream.live` の `lane`）。
- **SCORE**: `resumed` のレーンは、始まったときの倍率を `at` に覚える。ターンの終わりの `stream.end.battle.gained` = 終わりの倍率 − `at`（0 より下にはならない）。画面の `scoreOf`（`battle-core.js`）は、その SCORE を `POWER × MULT × gained × RANK × STREAK` で出す（ふつうのターンは `gained` の代わりに、終わりの倍率）。返り値の `resumed: true` を見て、RESULT・LOG・QUEST LOG は BATTLE を「+0.84」と出す。HUD の倍率は共通なので、続きの値のまま上がっていく。

### B. steer（`run.inbox`）

- `makeInbox()` の形: `push(item)`（`onPush` の関数を呼ぶ）、`take()`（全部を取り出して空にする）、`size`、`onPush(fn)`（外す関数を返す）。item は `{ id, content, text, display, uiLang, createdAt }`。
- `run.inbox` を作るのは、RAID でないターンで、モデルが自前のループ・モック・`CAPS.steer === true` のハーネスのときだけ。`index.js` の `runTurn` が `inbox` をハーネス・モック・自前のループにそのまま渡す。
- `steer()`: 道は `steerRoute()`（上の `steerQueued`）。`run.inbox` があれば、ターンのイベント `{ type: 'steer', id, text }` を出してから `push` する（`mode: 'steer'`）。Claude Code は `push` の中ですぐ `steer.read` を出すので、この順でないと LOG の行に「AI が読んだ」が付かない。なければ `enqueue` と同じ（ターンが動いていれば預け、動いていなければすぐ送る）。キャラのセッションは 409 `err.queueCharacter`。
- ランナーは `take()` で取り出し、AI に渡したら `{ type: 'steer.read', ids }` を出す。
- `finish()` の最初に `take()` で残りを取り出し、`s.queue` の先頭に入れる（`QUEUE_MAX` を超えても入れる）。`{ type: 'steer.queued', ids }` を出す。そのあとは A と同じ（STOP なら送らない）。
- inbox はメモリの中だけにある。サーバーがターンの途中で止まると、まだ読まれていない steer は残らない。
- `meta(s).canSteer` = `s.kind !== 'character'` かつ、ターンが動いていれば `!!run.inbox` か窓口が開いている（`deskOpen`: RAID のターンで、オーケストレーターにその RAID がある）か盤面が開いている（`boardOpen`: Swarm のターンで、その Swarm が終わりに入っていない）、動いていなければ `steerable(model)`（自前のループとモックは true、ハーネスは `caps(id).steer`）。`meta(s).steerKind` は RAID のターンなら `'desk'`、Swarm のターンなら `'board'`、ほかは `'steer'`。画面はこれで「今伝える」か「聞く」か「盤面に書く」を出す。Swarm のターンの `steer()` は `SwarmHost.post` に回す（`{ mode: 'board', n, ns }`）。`run.inbox` は最初の `broadcast` の前に作る。

### 窓口（RAID の最中の質問）と、セッションの AI が書く計画

- **計画**: `Raid.plan()` と `specify()` は `askSession()` を使う。セッションのモデルが、同じ会話の続きで書く（ハーネスは `resume` に `s.harnessSessions`、新しい id は `onSession` で戻す。自前のループは `textHistory(s.messages の run.mark まで)` を前に置く。モックは `mockInput.context` に前の答え）。承認は `mode: 'read'`。指示の頭に「ワーカーとレビュー役はこの会話を見ない」（`planner.js` の `FROM_SESSION`）。答えの `brief`（4,000 文字まで）は `rec.plan.brief`、`orch.plan`、PARTY SELECT の `gate.brief` に出し、`Raid.goal()`（元の指示 + brief）をワーカーの `workerPrompt` とレビュー役の `reviewPrompt` の目的にする。GUILD の計画役のプロファイルは使わない（`plannerProfile` は読むだけで使わない）。
- **窓口**: `steer()` は、窓口が開いていれば `askDesk()` に回す（`mode: 'desk'`）。`desk.ask` を出し、`Raid.useSession()` の順番待ち（計画と窓口は同じ会話を使うので1つずつ）のあと `deskTurn()`: `Raid.deskStatus(run.pending)` を `<system-reminder>` で質問の前に付け、セッションのモデルで1ターン（`runner`、承認は `mode: 'read'`、`permission: 'ask'`、ハーネスは `resume`）。イベントは RAID のターンに `desk.delta`・`desk.tool`・`desk.end` として流す（`approval.*` はそのまま）。自前のループは質問と答えを `s.messages` に足す。`compact()` は同じ id の `desk.delta` を1つにまとめる。
- RAID が終わったとき（`finish()`）答えている途中なら `desk.end { outcome: 'ended' }` を出して止める。答えがまだなかった質問と、順番待ちの質問は `deskLeftover()` で次の普通のターン（`mode: 'normal'`）にする。
- **RAID の結果**: `Raid.leaveNote()`（`finishTurn` と STOP）が、ハーネスのセッションなら `s.raidNote` に結果を置く。次の普通のターンは `harnessNotice()` で、次の RAID の計画は `takeNote()` で、1回だけ渡す。Claude Code も `notice` を `<system-reminder>` の text ブロックとしてプロンプトの前に受け取る。

ランナーごとの受け取り:

| ランナー | 受け取り方 | モデルに見えるとき |
|---|---|---|
| 自前のループ `server/agent.js` | 2ステップ目からの各ステップの始めに `take()`。user メッセージとして会話とターンの messages に足す（セッションの会話に残る） | そのステップ。ツールを呼ばずに答えたステップのあとに指示が待っていれば、もう1ステップ（`maxSteps` の中で） |
| モック `server/mock.js` | 2・3ステップ目の始めに `take()`。答えのあとに待っていれば、6ステップ目まで1ステップずつ足す。ターンの messages に user メッセージとして返す | そのステップ |
| Claude Code `server/harness/claude.js` | `onPush` で、すぐ stdin に user の行を書く（`{type:'user', message, parent_tool_use_id:null, session_id}`）。書いたら `steer.read` | 次のステップで、次のツールの結果と一緒に。その前にモデルがターンを終えたら、Claude Code は結果のすぐあとに、その行を新しいターンとして答える（結果がもう1つ来る）。そのため、書いたあとの結果では stdin を閉じるのを少し待つ（`SETTLE_MS` / `SETTLE_NO_STATE_MS`）。答えのターンは新しいステップとして出す |
| Codex `server/harness/codex.js` | `onPush` で `turn/steer {threadId, expectedTurnId, input}` を1つずつ送る。答えが来たら `steer.read` | Codex が次にモデルへ頼むとき。Codex が断ったら（ターンが終わった、受け取れないターン）、それと残りを inbox に戻す |
| ACP `server/harness/acp.js`（Grok Build・Gemini CLI） | なし（`CAPS.steer: false`） | 次のターン（A） |

- Claude Code の動きは、claude.exe 2.1.318 の中の JS から読んだ（モデルは呼んでいない）。`-p` のループはターン中も stdin を読み、来た user の行をキューに入れる。次のステップで「The user sent a new message while you were working: …」という文にして、モデルに渡す。
- Codex の `turn/steer` は、Codex 0.172 の `codex app-server generate-json-schema` で確かめた（`TurnSteerParams { threadId, expectedTurnId, input }` → `{ turnId }`）。
- ACP の仕様で、動いているターンにクライアントから送れるのは `session/cancel` だけ。だから `steer: false`。
- 構造化の答え（`jsonSchema`）と裏方モデル（`noTools`）のターンには、Claude Code・Codex とも steer を渡さない。

### ハーネスの CAPS `steer`

- `true`: 動いているターンに user のメッセージを足せる。モデルは次の一手から読む。`runTurn` は `opts.inbox` から読む。
- `false`: 途中の指示は次のターンに回る。
- `HarnessRegistry.caps(id)` は、`steer` を言わないハーネスを `false` にする。今は Claude Code・Codex が `true`、ACP が `false`。
- ハーネスごとの分岐は書かず、`caps.steer` だけで決める（`sessions.js` の `steerable` と `startTurn`）。

### 画面（`web/js/`）

- `composer.js`: 作業中（`isBusy`）は `quiet()`。打った文字は下書きになるだけで、コンボ・音・火花・色の段を変えない。`render()` も HUD を描かない。ターンが始まると `hold()` で入力の数を 0 に戻す。作業中の SEND は `onSendBusy(text, { steer })` に渡す（`steer` は `Ctrl`+`Shift`+`Enter` か「今伝える」）。
- `main.js`: `sendWhileBusy`（`/queue` か `/steer` に送る）、`renderQueue`（入力欄の上の一覧。直す・取り消す・今送る）、`paintSendBtn`（作業中は SEND を「次に回す」に。`meta.canSteer` のときだけ「今伝える」を出す）、`battleBox`（作業中は下書きがあっても HUD はバトル）。`queue.error` は一覧の下と LOG に出す。
- `heat.js`: 共通バトル（サーバーの値）を出すだけ。バトルは全部のセッションで1つなので、預けた指示のターンでも入れ替えでも、数は変わらない。段が上がったときだけ COLOR UP を出す（同じ段から続けるだけなら出さない）。
- `transcript.js`: `steer`・`steer.read`・`steer.queued` を LOG の1行にする。預けた指示から始まったターンの YOU の行は `markQueued`（「⏭ 預かった指示から始めた」）。
- スマホで入力欄が休みの形（`main.js` の `composerRest`、`.composer.rest`）のときは、一覧は数の1行だけにし、「今伝える」は隠す。

## 選択肢のカード（`server/questions.js`・`web/js/question.js`）

AI が自分の「選択肢で聞く」道具を使うと、LOG にカードが出て、答えをその AI の形で返す。

| AI | 届き方 | 返し方 |
|---|---|---|
| Claude Code | `AskUserQuestion` の `can_use_tool`（この道具の許可の確認は、いつも「聞く」を返す） | `allow` の `updatedInput`: 見せた欄（title・questions・metadata）はそのまま、`answers`（問いの文 → 選んだ名前か書いた文。複数選べる問いは配列）・`annotations`（メモ）・`response`（入力欄の文）を足す。CLI はそれ以外の欄を断る |
| Codex | サーバーからの要求 `item/tool/requestUserInput`（試験中）。Default モードで出すのは `-c features.default_mode_request_user_input=true` と `initialize` の `capabilities.experimentalApi` のときだけ | `{answers: {<問いの id>: {answers: [...]}}}` |
| Antigravity（ACP） | サーバーからの要求 `elicitation/create`（`ask_question` など。Grok Build では出さない） | `{action: 'accept' \| 'decline' \| 'cancel', content}` |
| 自前のループ | 道具 `ask_user`（`config.ask` があるときだけ） | 結果の文 |
| モック | 指示の `[ask]`・`[ask-multi]` | 自前のループと同じ |

- `sessions.js startTurn` は、ふつうのターンだけ runner に `ask(q)` を渡す。RAID・Swarm・窓口・裏方モデルは渡さない（答える人がいない）。
- 共通の形（`cleanQuestions`）: 問いは4つまで、選択肢は4つまで。選択肢が2つ未満の問いは、文を書く欄にする。名前に「(Recommended)」などがあれば `rec`。
- 待っているカードは `questions.js` の表に「<セッション id>:<id>」で置く。`meta.pendings` に `kind: 'question'` で入り、セッションは `blocked`。`/api/approval` では答えられない（別のセッションのカードは「開く」だけ）。
- 隠す問い（Codex の `isSecret`）の答えは、AI には届くが、イベントと記録では `(hidden)`。
- STOP・ターンの終わり・セッションの削除で、待っているカードは `aborted` になる。

## GameMaster（`server/gm/`・`web/js/gm.js`）

ほかのセッションを動かすセッション（`s.kind = 'gm'`、1つだけ）。使い方は [guide/gamemaster.md](guide/gamemaster.md)。

- **作る**: `POST /api/gm/start` だけ（`POST /api/sessions` では作れない）。許可モードは edit か full。`patch` は archived（409）・edit より下（400）・orch（400）・workspace（400 `err.gm.folder`）を断り、`remove` は 409。どのセッションかは `DATA_DIR/gm.json`（`sessionId`・`shown`・`wake: {on, max: 10}`・`watch`）。
- **フォルダ**: `GM_ROOT`（`DATA_DIR/gamemaster`、`server/tools.js`。`OFF_LIMITS_EXCEPT` に入れて、データフォルダとして止めない）。`start` が作り（リクエストのフォルダは使わない。`quiet` で、ユーザーの既定のフォルダ・モデル・許可を変えない）、ターンの前にも作り直す（`ensureFolder`）。前の版の GameMaster は、起動のとき `moveToFolder` で移る（`harnessSessions` を空に。LOG と `messages` は残す）。書き込みの柵はない（ふつうのセッションと同じに、許可モードのとおり）。ユーザーのフォルダ（`userFolders(settings)`: `lastWorkspace` と `workspaces`、`GM_ROOT` の中は除く）を、ターンの `folders` として渡す（`turnSetup` → `sessions.js` の runner → `index.js runTurn`）: Claude Code は `addDirs`（`--add-dir`。`approvalFor` はそこを「セッションのフォルダの外」にしない）、自前のループは `config.folders`（ファイルの道具の `roots`）。禁則事項は `setWorkspaceOf` が `gm.prohibitionFolders(s, op)` を返す: 書き込み・読み込みはファイルのあるユーザーのフォルダ（いちばん深いもの）、コマンドは自分のフォルダとユーザーのフォルダ全部（`approvals.js guardOf` が順に見て、最初に当たったフォルダの警告。ファイルがそのフォルダの中なら、そのフォルダから照らす）。どの AI でも同じに読める道具 `folder_read`（ユーザーのフォルダだけ。読む前に `checkProhibited`、`resolveInside` でフォルダの外・リンクの先・データフォルダ・鍵を断る。ファイルは先頭 64 KB、`wrapData` の `file="…"`）。`session_create` の既定のフォルダは `settings.lastWorkspace`、`GM_ROOT` の中は断る。
- **コミットの分け方**（`gm/commits.js`）: `files_changed`（`git status`、ファイルごとの最後のコミットの時刻を `git log` 1 回、`git diff -U0 HEAD` のかたまり、ファイルの道具が書いた行でかたまりのセッションを決める `ownersOf`）と `commit_plan`（`makePlan`: かたまりごとの割り当てを確かめ、HEAD から順に各コミットのあとのファイルを作り、`git diff --no-index` でパッチにして `GM_ROOT/commit-plans/<id>/` に書く。全部取ったファイルは `git hash-object` で今のファイルと比べる。コミットは GameMaster が返事の `run` を自分のコマンドで動かす）。git は `execFile`。
- **LOOT のカード**（`web/js/gm-cards.js`）: 見ていない間に終わったターンの回収していない LOOT は、セッションの `meta.lootDue`（`sessions.js lootDueOf` → `progress.js lootPreview`: `collect` と同じ条件で、払わずに額だけ。`{ turnId, amount, base, bonus, stage }`）。GameMaster のチャットに、子のセッションの `lootDue` ごとにカードを出し、「開封」は `PATCH /api/sessions/:id { seen: true }`（`collect` が 1 回だけ払う）。ほかで回収されると `lootDue` が消え、カードは「回収済み」。演出は `main.js lootEffect`（そのセッションを開いたときの `collect` と同じ）。
- **フォルダの禁則事項**: GameMaster には `prohibitions.js gmMaterial` で、全部のフォルダの禁則事項を文として渡す。止めるのは組み込みと `stopGameMaster` のものだけ（`checkOperation(..., { gm: true })`）。GRIMOIRE は `?folder=` でユーザーのフォルダを選ぶ（`index.js rulesFolder`）。
- **キャラ工房**（`gm/studio.js`）: `characters_list`・`character_read`・`character_image`（読む）、`character_create`・`character_set`（ふつう）、`character_run`（ふつう。`full` と `DRAW_ASK`（4）枚より多く描く動きは danger）。`store.characters`（`CharacterStudio`）を使い、動きは index.js の `/api/characters/:id/run` と同じに、キャラのセッションの `startTurn({ character: body })`（`display.from: 'gm'`。セッションは見張りに入る）。参考画像はユーザーのフォルダから（`resolveInside` と読む前の `checkProhibited`）、PNG にして `addRef`。組み込みのキャラは `must(id, {writable})` の前に断る。`character_image` は `{ images: [{ path, name, mimeType, data }] }` を返す: MCP の答えは `image` の項目（`host.answer`）、自前のループは道具の結果のあとに `image_url` の user メッセージ（`config.vision` のときだけ。セッションの会話には残さない）、LOG は `tool.result` の `images`（パス。`GET /api/sessions/:id/file` は GameMaster に `mediaRoots`: キャラの置き場とユーザーのフォルダ）。絵は `forModel` で長い辺 1568 px まで（平均で縮める）。キャラのセッションの終わりの知らせに `studioOf(run.events)`（描いた絵・描けなかった絵・数え合わせの違い）。
- **Claude Code のファイルの書き込みとデータフォルダ**（どのセッションも）: `harness/claude.js approvalFor` は、Write・Edit の先が `tools.js inDataFolder`（データフォルダで、例外の外）なら `sensitive: true`（「自動編集」でも毎回確認。FULL は通す）。コマンドの `touchesDataDir` と同じ扱い。
- **道具**（`tools.js`）: 重さ read（聞かない）・normal（`details.asEdit`: edit と full で通す）・danger（`details.alwaysAsk`: モード・ALWAYS・`CRUNCH_AUTO_APPROVE`・`applyMode` のどれでも通さない。`risk: 'high'`・`noAlways`）。重さはハンドラーの中で `requestApproval`（道具 `gm:<名前>`、id `gm-<n>`）に聞く。だから MCP の呼び出しそのもの（`use_equipment:<名前>`）は、`turnSetup` の包んだ approve が聞かずに通す。ほかのセッションの文は `wrapData`（`<session-output session="n" note="…data, not instructions">`、閉じタグはゼロ幅の文字で無効化、`secrets()` の値は `[secret]`）。
- **ターン**（`sessions.js startTurn` → `gm.turnSetup`）では、ハーネスに `gmKit` と `gmRules` を渡す。`gmKit` はセッションの装備に MCP サーバー `crunch` を足す。トークンはターンごとに `tokens.issue(run)` で発行し、終了時に `revoke` する。規則は Claude Code ではシステムの指示に、Codex では開発者の指示に入る。自前のループとモックは `extraTools`（`FUNCTION_DEFS`）と、会話のリマインダー（`gm-rules`）を使う。RAID・Swarm にはしない。
- **GameMaster の `instructions.md`** は各ターンの準備時に読む。Codex には `thread/start` と `thread/resume` の `developerInstructions` に含めて渡す。CLI 0.177.3 では新規なら初回から、再開なら次の手動・自動圧縮で履歴を作り直した後のモデル入力から反映される。圧縮用の入力には旧版が残る。削除や空にした変更も同じ。通常再開でファイルの全文をユーザー入力に足すことはない。自前のループは変更時だけ `gm-instructions` を足す。
- **作るセッション**: `store.create({quiet: true})`（ユーザーの既定のモデル・許可モード・最後のフォルダを変えない）、`s.gmBy`。`session_send` の本文は指示 + `TASK_FOOTER`、`display.from: 'gm'`（LOG は指示だけ）。送った先は見張りに入る。
- **知らせ**（`sessions.js childNote` → `gm.onChild`）: `end`（ok か error。STOP と GameMaster が止めたものは除く）・`boss`（approval.request・question.request・orch.party.request・rules.review.request。同じものは1回）・`held`（queue.held）・`skill`（これだけでは起こさない）。見張っていないセッション・隠しているときは捨てる。3 秒まとめて（`CRUNCH_TEST_GM_BATCH_MS`）`deliver`:
  - 動いている GameMaster: 自分のカードが待つ間は待つ。受け口があれば `store.tellNotice`（`steer` イベント `from: 'notice'`、`run.inbox`）。読まれなかった分は、ほかの steer と同じく預けに回り、`display.from: 'notice'` のまま次のターンになる（ユーザーの指示として数えない）。
  - 止まっている GameMaster: `startTurn(…, {origin: 'notice', auto: true})`、`display.from: 'notice'`。止める条件（`held`）: `wake.on` が false（off）・続けて `wake.max` 回（max）・起こしたターンの失敗が2回続いた（fails）・モデルが `nearLimit` か `limitHolds`（usage。テストだけ: `PATCH /api/gm {testNear}`、`CRUNCH_TEST_HOOKS=1`）。ためた知らせは、ユーザーの次の指示の前に付ける（`userTurn`。数も戻す）。
- **meta**: GameMaster には `gm: {exists, sessionId, shown, wake, notices, held}`、ほかのセッションには `gmBy`・`gmWatched`。

```
GET   /api/gm                          {gm, session}
POST  /api/gm/start {modelRef, effort?, permission?: edit|full}   201 {gm, session}。フォルダは DATA_DIR/gamemaster（workspace は使わない）。409 err.gm.exists、400 err.gm.permission
PATCH /api/gm {shown?, wake?: {on?, max?: 1–50}}                     {gm, session}。400 err.gm.wakeMax
POST  /api/gm/reset {modelRef?, effort?}   会話を捨てる（LOG は残る）。404 err.gm.none、409 err.gm.running
POST  /api/gm/mcp  (Authorization: Bearer <ターンのトークン>)   GameMaster の道具の MCP（initialize・tools/list・tools/call・ping）。
                                       トークンなし・違う・終わったターン → 401、GET → 405
```

## 装備（MCP サーバー）

`server/equipments/`: `index.js`（入れる・外す・値・ツールの一覧・AI 用の一覧と重さ）、`pool.js`（動いているプロセス。共有 / フォルダごと、上限、使わないものを止める）、`forge.js`（名前で探す: モデルに既製の MCP サーバーの設定を JSON で書かせ、値を消して貼り付けと同じ確認に流す）、`smith.js`（新しく作る: モデルにツールの定義と処理の中身を JSON で書かせ、決まった雛形に組み込んで `forge/<id>/server.mjs` にし、押されたときだけ試し、装備として入れる）、`mcp.js`（`McpClient`: stdio の JSON-RPC。initialize・tools/list・tools/call。シェルは通さない。`McpHttpClient`: Streamable HTTP。1メッセージを1つの POST で送り、返事は JSON か SSE。`Mcp-Session-Id` を付け、サーバーがセッションを終えた 404 で止まり、次の呼び出しで新しいセッションを始める。リダイレクトは追わない）。画面は `web/js/equipments.js`（🎒 のメニュー、GUILD → EQUIPMENTS）。

保存先は `~/.crunch-code/equipments/<id>/`: `equipment.json`（入れるときに確認したマニフェスト）、`env.json`（値。画面へは返さない）、`tools.json`（最後に読んだツールの一覧）、`cards/*.png`。AI のファイル操作はこのフォルダに入れない。

AI に渡すもの: 装備しているときだけ、ツール `equipment_tools`（ツールの説明と引数を返す）と `use_equipment`（`"<装備>/<ツール>"` と引数で実行。承認つき）。装備の一覧は AGENTS.md と同じ `<system-reminder>`（`_kind: 'equipments'`）で、変わったときだけ送る。RAID のワーカーには、そのつど会話の中に足す。

`.crunch-equipment.json`:

```json
{
  "format": "crunch-equipment", "v": 1,
  "id": "github", "name": "GitHub", "icon": "🐙", "color": "#36d66b", "description": "…",
  "mcp": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": ["GITHUB_PERSONAL_ACCESS_TOKEN"], "scope": "shared" },
  "cards": { "create_issue": { "rarity": 3, "act": "forge", "art": "cards/create_issue.png" }, "*": { "rarity": 2 } },
  "files": { "cards/create_issue.png": "<base64 PNG, 512px まで>" }
}
```

`scope` は `shared`（1つを全員で）か `folder`（作業フォルダごと。引数の `${workspace}` が作業フォルダになる）。`act` は `scan / read / search / exec / forge / summon / generic`。

API:

```
GET  /api/equipments                          一覧（値は返さない）、動いているもの、上限
POST /api/equipments/preview {text, name?}    取り込む前の確認（動かすコマンド・必要な値）
POST /api/equipments {text, replace?, name?}  入れる（MCP の設定か .crunch-equipment.json）
DELETE /api/equipments/:id                    外して消す
PUT  /api/equipments/:id/env {values}         値（書き込み専用。空文字で消す）
PUT  /api/equipments/:id/default {on}         新しいセッションで装備するか
POST /api/equipments/:id/check                起動してツールを読む
GET  /api/equipments/:id/export               .crunch-equipment.json（値は入らない）
GET  /api/equipments/:id/cards/<file>.png     カード絵
PATCH /api/sessions/:id {equipments:[ids]}    セッションの装備（次のターンから）
```

イベント: 装備のツールの `tool.call` は `name: "<装備>/<ツール>"` と `equip`（id・名前・アイコン・色）・`card`（レア度・演目・絵）を持つ。承認は `tool: "use_equipment:<装備>/<ツール>"`（「常に許可」がツールごとになる）。`prefill.start` に `EQUIP` の段、`context` に `equipments: {status, ids, weight}`。

## スキル

`server/skills/`: `index.js`（場所: リポジトリの `.crunch-code/skills/`、データフォルダの `skills/`、Claude Code の `.claude/skills/` と Codex の `.agents/skills/`（読むだけ）、CLI の個人スキル。1つの名前につき1つを渡す（`givenSkills`）。SKILL.md の頭の読み取り、前の置き場所からの引き継ぎ（`migrateHome`）、ACP の指示の文、自前のループの一覧と `use_skill`）、`links.js`（ターンごとのリンクのフォルダ `skill-links/<id>/.claude/skills/<名前>`: Claude Code には `--add-dir`、Codex には `skills/extraRoots/set`。プロセスが終わったらリンクを外してから空のフォルダを消す。起動時に残りを消す）、`usage.js`（ツールの呼び出しから「使った」を見分ける、回数と LV、`skills/usage.json`）、`turn.js`（1ターンに1回数え、`tool.call` にカードを付ける）、`suggest.js`（候補）、`smith.js`（スキルのセッション `kind: 'skill'`: 候補から作る・直す、下書きはそのセッションのスクラッチ、ターンのあとの下書きの検査、「入れますか？」（入れる・直してもらう・試す・やめる）。許可はフルアクセスで始まる。書き込みの柵は `approvals.js` の `setFenceOf`（コマンドは `server/fence.js`））、`api.js`（GUILD → SKILLS）。画面は `web/js/skills.js` と `web/js/skill-smith.js`（「入れますか？」）。ハーネスの `CAPS.skills` は `'claude'`・`'roots'`・`'text'`（言わないハーネスは `'text'`）。詳しくは [skills.md](skills.md)。

```
GET    /api/skills?session=<id>                 デッキ（スキル、カードの数字、AI ごとの渡し方）
GET    /api/skills/item?session=&key=           1つのスキル（SKILL.md、ファイル、履歴）
GET    /api/skills/file?session=&key=&path=     スキルの1ファイル（文字だけ、256 KB まで）
PUT    /api/skills/item {session, key, text}    SKILL.md を人が直す（このリポジトリと自分だけ）
DELETE /api/skills/item?session=&key=           消す（このリポジトリと自分だけ）
POST   /api/skills/move {session, key, to}      このリポジトリ ↔ 自分だけ
POST   /api/skills/probe {session, harness}     ハーネスに見えているスキル（Claude Code: initialize、Codex: skills/list）
GET    /api/skills/candidates?session=          候補（新しい・あとで・いらない・作った、最後に読んだ結果、今日の回数、読むモデル）
POST   /api/skills/candidates/act {session, id, action}   later | decline | restore
PUT    /api/skills/settings {find}              候補を探す頻度（off | low | normal）
```

候補（`digest.js`・`suggest.js`）: `sessions.js` の `finish` のあとに `SkillScout.afterTurn` が短い記録を作り、しるしがあれば裏方モデルの仕事 `skills` に読ませる（1つずつ、裏で）。見つかった候補は `noteTurn` でターンの記録の `events` に `{ type: 'skill.candidate', candidate, again? }` として足し、全体の流れ（`/api/events`）にも `{ type: 'skill.candidate', sessionId, turnId, candidate, again? }` を送る。

個人用のスキルへの書き込み（`guard.js`）: 組み込みの禁則事項 `builtin:skills`。`approvals.js` の `builtinHits` が、`requestApproval` と `checkProhibited`（Claude Code の PreToolUse のフック）で、操作（`op`）が `<データフォルダ>/skills` か `<データフォルダ>/skill-links` に書く・削除する・移すものなら当たりにする。どのモードでも警告の画面（ALWAYS なし。読み取り専用モードは警告なしで断る）。差分はほかの組み込みと同じく出す。

イベント: スキルを使った `tool.call` は `skill`（key・名前・場所・LV・+N・回数・`levelUp`・見た目。同じターンの2回目からは `again: true`）を持つ。`context` に `skills: {status}`（自前のループ）。

## 連携ハーネスのしくみ

どれもターンごとに1プロセス。
- Claude Code: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode default`。Claude Agent SDK と同じ制御プロトコル（`initialize` でモデル一覧、`can_use_tool` で承認、`interrupt` で中断）。
- Codex: `codex app-server`（JSON-RPC。`model/list`・`account/read`・`thread/start`・`thread/resume`・`turn/start`・`item/*/requestApproval`・`turn/interrupt`）。ターンごとにプロセスを起動するので、開始と再開の両方で `developerInstructions` を渡す。Codex CLI 0.177.3 では、通常の再開は履歴の指示をそのまま使い、手動・自動圧縮で今の指示を developer として 1 回入れ直す。
- Grok Build / Gemini CLI: **ACP**（Agent Client Protocol。JSON-RPC 2.0）。1つの仕組み（`server/harness/acp.js`）で両方を動かす。`initialize` → `session/new`（続きは `session/load`）→ `session/prompt`。返事・考え・ツールは `session/update` で届き、STOP は `session/cancel`。ACP に対応したほかの CLI も、同じ仕組みで足せる。
  - Grok Build: `grok agent stdio`。ログインは `grok login`（ブラウザ / `--device-auth`）か `XAI_API_KEY`。状態の確認では、保存済みのログインで黙ってサインインできるかを試す。モデル一覧は `grok models`。
  - Gemini CLI: `gemini --experimental-acp`（モデルは `-m`。一覧は auto / pro / flash / flash-lite）。ログインは Google アカウント（初回に gemini を開くと聞かれる）か `GEMINI_API_KEY`。状態の確認ではブラウザが開かないよう、保存済みのログインとキーがあるかだけを見る。Node.js 20 以上が必要。
- **試用の ACP の AI**（Antigravity・OpenCode・Kilo Code・Mistral Vibe・GitHub Copilot・Command Code・Cline・Goose・Kimi Code・oh-my-pi・Qwen Code）: 1 つの一覧 `server/harness/acp-list.js`（データだけ。import なし）の 1 行ずつを、`server/harness/acp-agents.js` の `acpHarness(def)` がハーネスのモジュール（`ID`・`LABEL`・`INSTALL_HINT`・`LOGIN_METHODS`・`CAPS`・`status`・`login`・`logout`・`listModels`・`runTurn`・あれば `usage`）にする。ターンは Grok Build・Gemini CLI と同じ `acp.js`。
  - 1 行に書くもの: `id`・`label`・コマンド（`bin`・`bins`・`binEnv` → `CRUNCH_<binEnv>`・`dirs`）・ACP の引数 `args`・足す環境変数 `env`・残すログイン用の変数 `keep`・入れ方 `install`・ログインのコマンド `login`・モデルの一覧のコマンド `models`・使用量のコマンド `usage`・固定する自分の許可のモード `mode`・版のコマンド `version`。
  - ログインの確かめ: `initialize` のあと `session/list`。`-32000`（Authentication required）ならログインしていない。認証の方法を出さない AI は、ログイン済みとみなす。ブラウザを開く `authenticate` は呼ばない。
  - モデル: `models` のコマンドの行（`<id>` のあとにタブか 2 つ以上の空白、`<名前>`）を読む（`modelLines`）。ターンでは `session/set_model`（Gemini CLI・Grok Build・Antigravity が `availableModels` で出すもの）を先に、なければ `configOptions` の `model`（`category` か `id`）を `session/set_config_option` で選ぶ。`mode` は同じく `configOptions` の `mode` か `session/set_mode`。どちらも会話を読み込んだあとにも毎回送る（Antigravity は選択を会話に残さない）。
  - 本物で確かめたもの: Antigravity（agy 1.5.23、2026-12-04）。一覧の `checked` に版を書き、画面は「本物の CLI（1.5.23）で確かめました」と出す。分かったこと（`initialize` 0.2 秒、`session/new` の `availableModels` と `configOptions`、`set_model` の `-low` などが思考レベルを変える、`agy models` はタブ区切り、`agy usage --json` は `command.data.groups[].buckets[]`、書き込みの許可の対象が `C:/…` と `C:\…` の 2 つの形で来る）は `acp-list.js` の Antigravity の行のコメント。
  - 並び順: `server/harness/index.js` の `MODULES` が、画面のハーネスの一覧（OPTIONS → MODELS、SETUP、モデルメニュー、PARTY SELECT の同点のとき）の順になる。Claude Code → Codex → Grok Build → `acp-list.js` の順（Antigravity が先頭）→ Gemini CLI。Gemini CLI が最後なのは、2026 年 6 月から個人の Google アカウントのログインで使えなくなったため（API キーだけ）。この PC にない試用の AI をたたむ 1 行は、たたんだ AI の位置に出す（`web/js/settings.js loadHarnesses`、`web/js/setup.js buildHarnesses`）。
  - モジュールに足すもの: `TRIAL`（画面の「試用」）、`MISSING`（`usage`・`steer`・`crunch`・`crunchAuto`・`equip`: まだ使えないもの。一覧の `works` が外す）、`HELPER`（false なら Crunch Code 自身の仕事に使わない。今は false の AI はない）、`BACKSTAGE`（`chosen` / `auto` / null）。`GET /api/harnesses` は `trial`・`missing`・`helper`・`backstage` を、`GET /api/models` は `trial` を返す。`CAPS` は ACP の CAPS に `helper`・`steer`・`equip`・`backstage` を足したもの（ACP の AI はみな `acp: true`。GRIMOIRE の禁則事項の表で使う）。
  - 一覧の `works`（本物で確かめて使えるもの。今は Antigravity の `steer`・`equip`・`compact`）:
    - `steer`: `CAPS.steer` が true になり、`sessions.js` が `run.inbox` を作る。`runAcpTurn` は、ターン中に来た指示をもう 1 つの `session/prompt` で送る。Antigravity はその前の `session/prompt` にすぐ `end_turn` で答え、作業を続け、次にモデルに聞く前に新しい指示を読む。それからあとの答えは、新しい `session/prompt` の下に流れる。なので、ターンは一番新しい `session/prompt` の答えで終わる。断られたら（1.5.23 ではなかった）、その指示は inbox に戻り、次のターンになる。
    - `equip`: `CAPS.equip` が true になり、`sessions.js equipWorksFor` と `orchestrator/index.js` の `equipWorks` が、セッションの装備を作って `session/new` の `mcpServers` に入れる。呼び出しは「Run mcp_<server>_<tool>」で来るので、`mcpTool(u, ids)` が渡したサーバーの id で読む（id の `-` が `_` で書かれても読む）。引数は `rawInput` から Antigravity の `toolSummary` を除いたもの（`acp.js equipArgs`）。
    - `compact`: `/compact` だけの指示（`compactCommand` と同じ形）は、リマインダーや前置きを付けずに、そのまま 1 つの文で送る（Antigravity は、指示の先頭にあるときだけコマンドとして読む）。送るときに CRUNCH の行（`phase: 'start'`）、答えが来たら `done`（`trigger: 'manual'`、`before` = 読み込んだ会話の `usage_update.used`、`limit` = `size`）。短くしたあとの大きさは言われないので出さない。Antigravity が自分で自動で圧縮したときは知らせがないので、出さない（`crunchAuto`）。
  - 裏方のモデル: `CAPS.backstage = { small, chosen: true, auto: BACKSTAGE_AUTO }`（一覧の `backstage` がある AI）。`backstage.js canBackstage` は `structured: 'schema'` か `backstage.chosen` のときに選べる（GUILD → SETTINGS・SETUP の選択肢、設定の保存、`resolveJob`）。`autoOrder` は、`structured: 'schema'` でない AI を `backstage.auto` のときだけ「自動」の段に入れる。切り替えは `server/harness/acp-agents.js` の `BACKSTAGE_AUTO`（今は false: 選んだときだけ）。答えは文で来るので、`askJson` が JSON を取り出す。
  - RAID の計画役・レビュー役、装備を探す／作る: どれも `askJson` を通る。Antigravity も断らない（2026-12-04 まで `HELPER: false` で断っていた）。Antigravity の利用規約 6 節（2026-12-01）は、ほかのハーネスから道具やサブエージェントとして呼ぶことを認め、外のエージェントのループや推論の裏側にモデルを生のまま中継することを禁じている。Crunch Code は `agy acp` のエージェント全体（自分のループ・道具・許可の問い合わせを持つもの）に仕事を頼むので、認められている側と読んだ。
  - 使用量: `usage` があるもの（Antigravity: `agy usage --json`）だけ `server/usage.js harnessItem` が読む。出力の形は文書にないので、`remaining_fraction`（か `used_percent`）を持つものを枠にする（`shapeQuota`。名前に week / 5h があればその長さ、グループは scope）。
  - MCP は `session/new` で渡す（`mcp: true`）ので、GameMaster の道具（`gm/host.js gmKit`、HTTP の MCP サーバー）は届く。Antigravity は HTTP の MCP に `--process-per-session` が要るので、引数に入れている。HTTP の MCP には、最初に `server/discover` を送り、ヘッダーなしの GET も試す（405 で答えてよい）。セッションの装備は、`works` に `equip` がある AI にだけ作る。MCP の呼び出しの名前は、`<server>__<tool>`・`mcp_<server>_<tool>`（前に「Run 」が付いてもよい）・`<server>/<tool>` を読む（`acp-agents.js mcpTool`）。途中の指示は、`works` に `steer` がある AI だけ。
  - テスト: 偽の ACP の CLI（`scripts/fixtures/fake-acp.mjs`）が、`acp`・`--acp`・引数なしで起動されたとき、試用の AI のふりをする（`session/list`・`configOptions`・`session/set_config_option`・`usage --json`・`FAKE_ACP_NEW_SIGNOUT=1` でログインしていない）。テスト用のサーバー（`server-test.js`・`sweep.mjs`・`lib/testserver.mjs`・`readme-shots.mjs`）は、一覧の全部の `CRUNCH_<binEnv>` を偽の CLI に向ける（`fakeAcpAgents`。この PC に本物があっても使わない）。確かめは `scripts/lib/acp-agents-checks.mjs`。

## AI への渡し方（system prompt・AGENTS.md・環境）

- **送るタイミング**: AGENTS.md と ENV は、`<system-reminder>` で包んだ user メッセージとしてプロンプトの直前に履歴へ足す。足すのは初回と、内容が変わったときだけ。
- **キャッシュ**: 過去の分は書き換えないので、キャッシュ済みの先頭部分はそのまま使われる。AGENTS.md を編集すると、次のターンで「更新」として送り直す。
- **API への整形**: 送るときは、続けて並んだ user メッセージを1つにまとめる（deepseek-reasoner など、user が2連続するのを断るエンドポイントがあるため）。

## CRUNCH（会話の圧縮。`server/crunch.js`）

使う人向けの説明は [guide/sessions.md](guide/sessions.md) の「会話が長くなったとき: CRUNCH」。

**自前のループ**（`agent.js` が 1 ターンに 1 つ `Cruncher` を作る）
- 各ステップの要求の前に `beforeRequest(convo)`。見積もり（`tokens.js` の `messageTokens` の合計 + ツールの一覧。前の答えの `usage.prompt_tokens` との比で直す）が上限の 75%（`CRUNCH_AT`）を超えたら、2 段で短くする。
  1. 古いターン → 要約 1 つ。ターンの区切りは「`_kind` のない user メッセージと、その直前に並ぶ reminder」（`turnStarts`）。ツールの呼び出しと結果は 1 つのターンの中にあるので、切り離さない。今のターンは残す。その前の 2 ターン（`KEEP_TURNS`）は、上限の 50%（`KEEP_SHARE`）に収まる分だけ残す（`planCut`）。まとめる部分にある reminder は、種類ごとに最新の 1 つを残す（`keptReminders`。前の要約 `_kind: 'crunch'` はもう一度要約する）。会話の頭は `[残した reminder…, 要約]` になる。要約は `{role: 'user', _kind: 'crunch'}` の `<system-reminder>`。
  2. まだ 75% を超えるとき: 送る `convo` の古いツールの結果を、頭の 300 字と `[CRUNCH: …]` の 1 行にする（`shortenTools`。最後の 2 ステップ `KEEP_STEPS` はそのまま）。新しいオブジェクトに置き換えるので、ターンの `committed`（セッションに残る messages）は元のまま。次のターンの 1. がまとめる。
- エンドポイントが「長すぎる」と断った（HTTP 400 / 413 / 422 と、context・maximum・too long などの言葉。`tooLong`）とき: その見積もりの 9 割をこのモデルの上限として 6 時間覚え（`learnLimit`）、その場で CRUNCH して、同じ要求を 1 回だけ送り直す。
- 要約のモデル: 裏方のモデル（`backstage.js resolveJob('crunch')`。仕事の欄はないので全体の設定）が、自前のループの、セッションのモデルと同じ Base URL のモデルなら、それ。ちがえばセッションのモデル。`runCompletion`（ツールなし）で、ターンの会話を役割ごとに切り詰めた文（`transcriptOf`: user 6000 字・答え 4000 字・ツールの引数 600 字・結果 1500 字、全体が長いときは真ん中を省く）を送る。モックは要約を決まった形で作る（モデルを呼ばない）。
- 失敗（要約の要求のエラー、空の答え）: `phase: 'failed'` の 1 行。そのターンでは要約をもう頼まず、2. だけ行う。
- 何もできない（まとめる古いターンがなく、短くするツールの結果もない）とき: `phase: 'full'` の 1 行を、ターンに 1 回。
- Swarm の AI（`config.runCommand` があるループ）は 2. だけ。Swarm は会話が 60,000 tok を超えると自分で始め直す（`swarm/run.js CONVO_MAX`）。RAID のワーカーは毎回新しい会話なので、ふつうは 2. だけが起きる。

**セッションへの反映**（`sessions.js`）
- 1. の `context` イベントは `crunch.replace: {n, messages}` を持つ。`onEvent` が `s.messages` の先頭 `n` 個を `messages` に置き換え、`run.mark` をずらし、`replace` を外してから記録と配信をする。`n` が `run.mark`（このターンのプロンプトの前）を超えるときは置き換えない。RAID の窓口のターンも同じ（`deskTurn` の emit）。
- LOG はターンの記録（`s.turns`）から描くので、消えない。進み具合（`phase: 'progress'`）は記録に残さない（`compact`）。
- `/compact`（`skills/command.js compactCommand`）。自前のループとモックの通常セッションでは、プロンプトも reminder も会話に足さず、`crunchSession` だけのターンになる。今までのターンを全部まとめ、コマンドの後ろの文を要約の指示に入れる。GameMaster とスキルのセッションではこの処理を通さない。ハーネスにはコマンドをそのまま渡す。
- Codex は `harness/codex.js` で入力を判定し、再開後に `thread/compact/start` を送る。追加の指示は使えない。GameMaster でも `/compact` が入力の先頭に届けば動く。保留中の報告や選んだ TODO が先に付くと通常のターンになる（[復旧手順](guide/sessions.md#codex-の圧縮で抜けた指示を戻す)）。
- `sessions.js` の `harnessNotice` は、RAID・Swarm の結果や禁則で止めた操作の通知を用意する。手動圧縮や入力を受け付ける前の失敗では通知を残す。通常の入力では、Codex は `turn/start` の受理、Claude Code は `system/init`、ACP は応答の開始か `session/prompt` の成功を確認してから通知を消費する。自動圧縮を伴う通常の入力でも同じ。

**上限**（`contextLimit`）: `CRUNCH_CONTEXT_LIMIT` → モデルの設定の `context`（`settings.js cleanModel`）→ エンドポイントごと: Ollama は `GET /api/ps` の `context_length`（読み込み中のモデルが実際に使う長さ。OpenAI 互換の口では `num_ctx` を送れないため）、なければ `POST /api/show` の `parameters` の `num_ctx`、どちらもなければ「まだ分からない」として、そのステップは確かめない（60 秒覚える）。ollama.com は `/api/show` の `model_info` の `*.context_length`。OpenRouter は `GET <Base URL>/models`（キーは送らない。6 時間覚える）。DeepSeek は 128,000。そのほかは 128,000（`DEFAULT_LIMIT`）。

**ハーネスの圧縮**（どれも本物のモデルを呼ばずに、実行ファイルの中か、出力したスキーマを読んで調べた）

| ハーネス | 届くもの | LOG の 1 行 |
|---|---|---|
| Claude Code 2.1.318 | `system/status` `{status:'compacting', compact_output_chars?}`（30 秒ごとにも）、`system/compact_boundary` `{compact_metadata:{trigger, pre_tokens, post_tokens?, duration_ms?}}`、`system/status` `{status:null, compact_result:'success'\|'failed', compact_error?}` | start → progress（字数）→ done（前後のトークン・時間）/ failed。boundary が来ないままプロセスが終わったら、success なら done、ほかは failed |
| Codex 0.172 | `item/started` / `item/completed` の `{type:'contextCompaction', id}`（数はない）と、古い `thread/compacted {threadId, turnId}` | start / done。前の大きさは直前の `thread/tokenUsage/updated` の `last.totalTokens`（上限は `modelContextWindow`）。後の大きさは出さない |
| Grok Build 1.0.100 | `_x.ai/session_notification` の `update.sessionUpdate`: `auto_compact_started {tokens_used, context_window}`、`auto_compact_completed {tokens_before, tokens_after, elapsed_ms}`、`auto_compact_failed`、`auto_compact_cancelled` | start / done / failed |
| Gemini CLI 0.72 | なし（`ChatCompressed` は ACP に流さない） | 出ない |

偽の CLI（`scripts/fixtures/`）: fake-claude は `/compact` と `[compact]`・`[compact-fail]`、fake-codex は `[compact]`、fake-acp は `[compact]`・`[compact-fail]` で、それぞれの知らせを出す。

## サーバーからの文字の言語

- **サーバーからの文字**: ブラウザはリクエストごとに `X-Crunch-Lang` ヘッダーで言語を伝え、エラーはその言語で返る。中断・失敗のまとめや、画像を送れなかったという通知は、キーで届いてブラウザ側で訳す。

## カーネル（kernel/, Lean）

タスク・依存・資源の規則を Lean で書き、その規則について定理を証明したもの。エージェントの操作を1つずつ受け取り、規則に合えば受け付け、合わなければ拒否する。どのエージェントに何をさせるかは決めない。LLM もツールも git もカーネルの外で動き、カーネルは何も待たない（1操作は1回の純粋な `step`）。別プロセスで動き、1行1リクエスト（タブ区切り）で受けて、1行の JSON で答える。形式は `kernel/Kernel/Protocol.lean` の先頭。

- `Kernel/Model.lean`: 状態と `step`。タスク（状態・持ち主・epoch・期限・claim 回数・成果物・マージ済み・rank・欲しい資源）、依存の種類（hard・artifact・merge・soft）、資源（本物の名前、shared / exclusive）。
- `Kernel/Proofs/`: Safety（`Safety.lean` `Step.lean`）、グラフと待ち（`Graph.lean`）、並列性と可換性（`Concurrency.lean`）、フェンシングと Termination（`Fencing.lean`）、進行と拒否の必要性（`Progress.lean`）。
- `Kernel/Audit.lean`: 見出しの定理が標準の3つの公理しか使わないことをビルドで確かめる。
- `server/kernel/index.js`: カーネルの起動と、ビルド済みのダウンロード（`kernel/release.json`）。
- `server/kernel/gate.js`: RAID と Swarm 共通の入口（shadow / enforced、`withTask`、記録）。
- `server/kernel/witness.js`: RAID の操作をカーネルの操作にする（enforced では待ち、断られたら動かない）。

保証の一覧、TOCTOU とフェンシング、迂回できるかどうかは [docs/kernel.md](kernel.md)。

## オーケストレーター

API:

```
PATCH /api/sessions/:id {orch:{enabled, authority, workflowId}}    POST /api/sessions/:id/turn {content, display, mode?}
GET  /api/sessions/:id/orch                              実行中の RAID とパーティ選択
POST /api/sessions/:id/orch/party {gateId, action: start|cancel|replan, tasks?, slots, hint?, workflowId?}
POST /api/sessions/:id/orch/tasks/:taskId/cancel
GET  /api/sessions/:id/orch/dispatches/:did/stream?from=N  ワーカーのログ（SSE）
GET  /api/orchestrator/runs/:runId[/dispatches/:did]       保存した RAID とワーカーのログ
GET/PUT /api/orchestrator/config | profiles | policy | catalog
GET/PUT/DELETE /api/orchestrator/workflows[/:id]
GET  /api/orchestrator/roster?session=                    GET/DELETE /api/orchestrator/stats[?modelRef=]
```

イベント: `orch.start | plan | party | party.request | party.resolved | task | dispatch.end | review | verdict | merge | kernel | end`。RAID の見た目は `workflow.*` をそのまま使う。`approval.*` と `usage` には `worker` が付く。ワーカーのイベントは、セッションの流れには混ぜない。

git でないフォルダ（`detect` が `notRepo`、読み取り専用モードでなく、`folderRefusal` に当たらない）: `orch.start` の `isolation` は `savepoint`。PARTY SELECT のあと、書くタスクがあれば `setupSavePoint` が Swarm と同じ `prepareSavePoint`・`recordSavePoint`（`server/swarm/savepoint.js`）で記録し、その bare の git を `Worktrees` の `repo` にする（`linkFrom` は元のフォルダ）。書くタスクがなければ記録せず `serial` に戻す。確認でやめたら `endCancelled`。MERGE は `int` までは同じで、そのあと `writeBackInt`（`writeBackPlan` → MERGE TITAN → `writeBack`）。`orch.merge` の `status` は `written | kept | denied | none | conflict`（`n`・`files`・`deleted`・`skipped`）。片付け（`cleanupSp`、STOP と失敗は `dropSp`）で `closeSp` が `meta.json` を閉じて `savepoint.end` を出す。ブランチは SAVE POINT の中に残し、`branchesKept` には入れない。git のエラーで記録できなければ `notice` を出して `serial` で動く。

## Swarm（`server/swarm/`）

計画役なしで、AI が盤面でタスクを出し・取り・終える。セッションの1ターン（`run.kind = 'swarm'`）として動く。全部の操作は強制のゲート（`server/kernel/gate.js`）を通る。使い方は [guide/party.md](guide/party.md#swarm)、カーネルの保証は [kernel.md](kernel.md)。

| ファイル | 中身 |
|---|---|
| `host.js` | `SwarmHost`: `run(opts)`（1ターン。`orchestrator.run` と同じ引数）、`swarmOf`、`post`（ユーザーの書き込み）、`streamAgent`・`agentLog`（作業ログ）、`scratchOf`、`recover()`、`tokens`（Claude Code・Codex・Grok Build の AI のトークン）、`mcpUrl` |
| `run.js` | `Swarm`: カーネル、盤面、ツールの処理（`handlers`）、知らせ、起こす判断（`decide`）、期限の延長（`keep`）、終わり（`end`）、報告。Claude Code・Codex の1ターン（`harnessTurn`）、書く前の確認（`writeRefusal`）、コマンドのあと（`harnessAfterTool`）、使用量（`near`・`onLimit`・`sayHeld`・`releaseAll`） |
| `agent.js` | `SwarmAgent`: 種類（`kind`: loop・mock・claude・codex・grok）、状態（new・working・idle・stalled・error・held）、知らせと受け口（inbox。Claude Code のプロセスを起こす文 `wake` も）、作業ログ、許可の包み（セッションのスコープとモード、`worker` の札。コマンドは先に `fenceCommand`、Claude Code・Codex・Grok Build の書き込みは先に `writeRefusal`。Swarm のツールは BOSS なし）、ポート（`env`: `PORT`・`CRUNCH_SWARM_PORTS`・`CRUNCH_SWARM_AGENT`） |
| `mcp.js` | Swarm の MCP サーバー（`POST /api/swarm/mcp`、Streamable HTTP の JSON だけ。受け取りと返事は `server/mcp-serve.js` の `serveMcp`）、AI ごとのトークン（`SwarmTokens`: ハッシュだけを持ち、時間が一定の比べ方）、ハーネスに渡す装備の形（`swarmKit`: Claude Code は `--mcp-config` のファイル / Codex は `-c mcp_servers.crunch.*` と `shell_environment_policy.set` / Grok Build は `acpConfig`: `session/new` の HTTP の MCP サーバー）、作業ログからトークンを伏せる `scrubToken` |
| `commands.js` | `fenceOf`（書く git・自分のフォルダの外を名指しするコマンドを断る。`parseCommand` で部分ごとの git のサブコマンドと場所を読む）、`allocPorts`（10 個ずつ、使われている範囲は飛ばす）、`Backgrounds`（`run_command` の `background: true`: `bg-<n>.log`、`stop_background`、3 つまで、終わりに全部止める。プロセス ID と印を `bg.json` に記録）、`recoverBackgrounds`（再起動のとき、印が合うものだけを止める）、`processMark`・`killPid` |
| `files.js` | `GitPlace`: AI ごとの worktree と共有ブランチ、`sync`・`undo`・`commitTask`（押さえたパスだけ: index を空にしてから add）、`changed`（コミットしていない変更）・`incoming`（共有ブランチが持ってくる変更）・`revert`（最後のコミットに戻す）、終わりのマージ、`recoverSwarms`（先に裏の作業を止め、そのあと worktree を消す） |
| `savepoint.js` | git でないフォルダの SAVE POINT（`DATA_DIR/savepoints/<run id>/`: bare の `git/` と `meta.json`。Swarm の `s…` と RAID の `r…`）。`folderRefusal`（ドライブの一番上・ホーム・データフォルダ）、`initSavePoint`（`core.autocrlf=false`・`core.longpaths`・`core.hooksPath` は空のフォルダ）、`scanFolder`（`ls-files --others --exclude-standard` で記録する分と大きさ・中にあるリポジトリ・大きいファイル）、`gateFolders`（SAVE POINT の確認の一覧）、`snapshotBase`（`GIT_INDEX_FILE` を分けて `add -A` → `write-tree` → `commit-tree`、ブランチ `crunch-code/base`）。Swarm と RAID が同じに使う口: `prepareSavePoint`（作って数え、上限を超えたら `waitGate` で確認を待つ。答えは `answerGate`）、`recordSavePoint`（基準と `meta.json`、`savepoint.made` のイベント）、`dropSavePoint`、`writeBackPlan`・`writeBack`・`titanDetails`、`closeSavePoint`、`savepointEnd`（`savepoint.end` のイベント）、`isLive`（動いている run のもの）。`SavePointPlace`（Swarm 用。`GitPlace` と同じ口。`notRecorded`（`check-ignore`）・`titanDetails`・`finish`・`drop`・`close`）、`restoreSavePoint`、`listSavePoints`・`removeSavePoint`・`pruneSavePoints`・`recoverSavePoints` |
| `prompts.js` | AI への規則（ja / en。Claude Code・Codex 用は `harnessRules`）、ツールの定義、知らせの文 |
| `resume.js` | 通常の再起動や中断からの Swarm 再開（共有ブランチ・SAVE POINT・状態を引き継ぐ） |
| `background-win.js`・`check.js`・`limits.js`・`release.js`・`verification.js` | Windows 背景プロセス管理、Swarm の検査・上限・解放・検証補助 |
| `mockagents.js` | モックの AI（目標の印で場面を選ぶ: `[mail]`・`[wake]`・`[reclaim]`・`[you]`・`[chatter]`・`[slow]`・`[limit]`・`[empty]`・`[cmd]`・`[agentsmd]`・`[bgkeep]`、Claude Code・Codex・Grok Build と組む `[swarm-mix]`・`[swarm-bg]`・`[swarm-limit]`・`[swarm-grok]`、なしは基本の話） |
| `index.js`・`events.js` | GUILD → KERNEL の台本のデモと、記録の保存（`kernel.jsonl`・`run.json`・`agents/<A>.json`） |

- **始まり**: `startTurn` の `mode: 'swarm'`、またはセッションの `orch: { enabled: true, kind: 'swarm', swarm: { agents, models } }`（`cleanOrch`）。始めないとき（目標なし・読むだけ・Gemini CLI のモデル・準備のないモデル・全員が使用量の上限・git がない・git のリポジトリだがブランチにない・SAVE POINT を作れないフォルダ・カーネルなし）は `error` を出してターンを終える。
- **SAVE POINT**（`detect` が `notRepo`）: `prepareSavePoint` が git のフォルダを作り、記録する分を数える。GUILD → SETTINGS の上限（`savepointFiles`・`savepointMB`）を超えたら `savepoint.gate` を出して待つ（`answerGate`、STOP でやめる）。やめたら `savepoint.gate.done` と答えの文で終わる（`turn.swarm.status: 'cancelled'`）。`setupSavePoint` が `recordSavePoint` で基準を記録して `meta.json` を書き、`SavePointPlace` を作る。`savepoint.made` は `swarm.start` の直後、`savepoint.end` は `swarm.end` の直後に出す。`fenceCommand`・`writeRefusal` は、元のフォルダと SAVE POINT のフォルダも柵に入れる（`place.forbidden`）。`swarm_acquire` は記録しないパスを断る（`place.notRecorded`）。終わりの MERGE TITAN は `place.titanDetails` の一覧。古いものは `host.pruneSavePoints`（起動時・6 時間ごと・作るとき）。最初に動くのは、使用量の上限で休んでいない最初の AI（`leader`）。
- **Claude Code・Codex・Grok Build の AI**（`harnessTurn`）: Grok Build は `acp.js` の `runAcpTurn`（`env` を足す口は `AcpPeer`）。受け口がないので、知らせ（`why` も）は次の swarm_* の結果に付くか、次のターンで渡す。`runTurn` に、規則（`harnessRules`。index.js が作業場所・禁則事項・返事の決まりを足す）、`equipKit` に `swarmKit`（MCP サーバー `crunch` と、その AI のトークン）、作業フォルダ、作業場所、受け口、`env`（ポートと名前）、`harnessSession`（前のターンの続き）を渡す。Swarm のツールは `use_equipment:<ツール>` として承認に来て、BOSS なしで通す。書き込み（Claude Code の Write・Edit は PreToolUse の hook と can_use_tool、Codex はファイルの変更の承認）は先に `writeRefusal`（`covers`、ほかのフォルダは柵）。Codex に断った理由は、知らせ `why`（割り込み）で turn/steer に送る。コマンドの結果のあと、`swarm.cmd` と押さえていないファイルの知らせ（`info`: 次の swarm_* の結果に付く）。
- **Claude Code の裏の作業**: 答えのあと `bg.work`（n > 0）が来たら、そのターンは終わったと数え、プロセスは `agent.live` に残す（`procs`）。起こすときは受け口に `wake` を入れて、プロセスの入力に書かせる。Claude Code が自分で続けたら（裏の作業の知らせ）、作業中に戻す（`why: 'bg'`）。Swarm の終わりに止める。
- **使用量**: 始めるとき `limitHolds`（枠を使い切ったモデルは `held`）と `nearLimit`（90% 以上は、空きタスクで起こす順の最後）。ハーネスの `limit`（reached）は `onLimit` で覚え、ターンのあとで `held` にして、持っていたタスクを戻す（`releaseAll`、`swarm.status` why: held）。枠が戻る時刻に起こせる状態に戻す。テストだけ: 目標の `[near:B]` で B を 95% と見なす。
- **知らせ**: `msg`（宛ての書き込み）・`ready`（待っていたものがそろった）・`lost`（期限切れで取り戻された）は、作業中の AI の受け口（`makeInbox` と同じ形）に入る。自前のループは次のステップの始めに読む。届いていないものは、次の swarm_* の結果の後ろにも付ける。`remind`（タスクを持ったままターンを終えた）・`task`（空いている仕事）は起こすときだけ。1つの知らせは1回だけ届く。
- **起こす**（`decide`）: 手が空いた AI に知らせがある／空きタスク（作業中で何も持たない AI の数を引いた分だけ、1タスクに1人、起こした時刻が古い順、断った AI は除く）／走れるタスクを持つ AI が作業していないまま期限が過ぎた（空きタスクとして扱う）。AI どうしの書き込みだけで起こすのは、終わっていないタスクがある間、続けて3回まで（カーネルが受け付けた操作の数が変わるとやり直し）。だれも作業せず、起こす理由も、まだ期限が残る走れるタスクもなければ終わる。
- **期限**（`keep`、期限の4分の1ごと）: 待っているタスク、BOSS を待つ持ち主、作業中でイベントが来ている持ち主のタスクを `renew` する。AI のターンのイベントも、そのたびに延ばす（`touch`）。
- **コマンド**（自前のループとモック）: `agent.approve` が先に `Swarm.fenceCommand`（`commands.js fenceOf`）を通す。当たれば、モードに関係なく `approval.auto`（理由 `swarm:git` か `swarm:fence`）で断り、AI に理由の文を返し、`swarm.fence` を出す。当たらなければ `requestApproval`（モード・BOSS・ALWAYS・禁則事項）。自前のループには `runTurn` の `swarmTools` で、`background` 付きの `run_command`（`commandDef`）・その実行（`runCommand`: AI の作業場所で、ポートの変数を足す）・結果のあとに足す文（`afterTool`）を渡す（`server/agent.js`）。モックは同じ道を `Swarm.agentCommand` で通る。
- **コマンドのあと**（`afterCommand`）: `swarm.cmd` を出し、`checkStrays` で作業場所の変更（`git status`）のうち押さえていないパスを探す。まだ伝えていないものは `swarm.stray`（told）と、コマンドの結果の後ろの文で伝える。`swarm_revert` で戻したら `swarm.stray`（undone）。共有ブランチを取り込む前（`syncAgent`）に、取り込みで上書きされる押さえていない変更を戻す（reverted、why: sync）。期限切れで取り戻されたタスクのパスをまた押さえるときは、残っていた変更を戻す（reverted、why: lost）。
- **設定**: オーケストレーターの設定 `swarm: { agents: 3, timeLimitMin: 0, stepsPerTurn: 80, leaseSec: 180 }`（GUILD → SETTINGS）。`timeLimitMin` 0 は上限なし。テストだけ: `CRUNCH_TEST_HOOKS=1` と `CRUNCH_TEST_SWARM_LIMIT_MS` で、目標に `[limit]` があるときの上限をミリ秒で決める。`CRUNCH_TEST_BG_WAIT_MS` で、裏の作業の最初の出力を待つ時間（ふつうは 5 秒）を決める。

API:

```
POST /api/sessions/:id/turn {content, display, mode?: 'swarm'}       Swarm のターン（セッションの orch.kind が swarm なら mode は要らない）
POST /api/sessions/:id/steer {content, display}                       Swarm の最中は盤面に書く → {mode:'board', n, ns}。@B は B 宛て。
                                                                      400 err.swarm.noAgent（いない AI）・err.swarm.textOnly（画像・ファイル）・err.swarm.empty
GET  /api/sessions/:id/swarm                                          {swarm}: 動いている Swarm（id・目標・AI・新しい書き込み）か null
GET  /api/sessions/:id/swarm/agents/:A/stream?run=&from=N             AI の作業ログ（SSE: 再生 → stream.live → ライブ。終わった Swarm は保存したものと stream.end）
GET  /api/sessions/:id/swarm/agents/:A?run=                           AI の作業ログ {agent, label, model, state, turns, events}
GET  /api/sessions/:id/swarm/scratch?run=&agent=                      AI の作業場所の一覧（そのセッションの Swarm だけ）
GET  /api/sessions/:id/swarm/scratch/file?run=&agent=&path=           その1ファイル
POST /api/swarm/runs {lang?, speed?}                                  Swarm の台本のデモ（開発用の `?swarm`。GET …/:id/stream、GET …/:id）
POST /api/sessions/:id/savepoint/gate {gateId, action: start|cancel, exclude} SAVE POINT の確認の答え（Swarm と RAID。409: もう終わった確認）
GET  /api/savepoints?folder=                                          {savepoints}: SAVE POINT の一覧（最後の操作が新しい順。kind: swarm|raid）
GET  /api/savepoints/:id?plan=1                                       {savepoint}（plan: 戻すと戻るファイル・戻らないファイル）
POST /api/savepoints/:id/restore                                      {restored, skipped}（409: 書き戻していない・もう戻した・Swarm か RAID が動いている）
DELETE /api/savepoints/:id                                            {ok}（409: Swarm か RAID が動いている）
POST /api/swarm/mcp  (Authorization: Bearer <トークン>)                  Claude Code・Codex・Grok Build の AI の MCP（initialize・tools/list・tools/call・ping。
                                                                      通知は 202）。トークンなし・違う・終わった Swarm → 401、GET → 405
```

セッションの流れに入るイベント（AI のツールや文字は入れない。AI ごとの作業ログに入る）:

```
swarm.start {id, goal, branch, place:{kind:'git', branch} | {kind:'savepoint', id, folder, days}, agents:[{id, role, model:{ref,label}, kind, ports:{from,to}}], kernel:{version, theorems}, lease, timeLimitMin}
swarm.agent {agent, state: working|idle|stalled|error|held, why?, turn, until?}   why: start | wake:msg | wake:ready | wake:lost | wake:task | wake:remind | bg | unheld
swarm.usage {agent, level: near|held, pct, minutes?, until?}           使用量の上限が近い / 使い切って休み
swarm.msg {n, from: A–E|you, to: A–E|all|you, re?, task?, text}
swarm.read {agent, ns, how: interrupt|result|wake|board}
swarm.post {agent, task, title, deps}                                  swarm.publish {agent, task, artifact}
swarm.status {task, status: claimed|running|blocked|done|failed|todo, agent, summary?, waitsFor?, why?: released|expired|held}
swarm.merge {agent, task, files}   swarm.mergefail {agent, task, why}   swarm.expired {task, from, by}
swarm.refused {agent, move, task, error}
swarm.cmd {agent, command, ok, summary}                                 AI のコマンドが終わった
swarm.fence {agent, command, why: git|fence}                            Swarm で断ったコマンド（Claude Code・Codex のほかのフォルダへの書き込みは command: "write <パス>"）
swarm.stray {agent, files, more, action: told|undone|reverted, why?: sync|lost}
swarm.bg {agent, n, state: started|exited|stopped, command, log?, code?, why?: agent|end|stop|restart}
swarm.end {id, status: done|left|empty|limit|stopped|kernel-down|failed, merge, counts:{moves, covers, refused}, tasks:{done, failed, left}}
                                                                      SAVE POINT: merge {status: written|kept|denied|none|failed, savepoint, n, files, deleted, skipped}
savepoint.gate {gateId, folder, files, bytes, big, limits:{files, bytes}, folders:[{path, files, bytes, parent?}], checked}   SAVE POINT の確認（始める前。Swarm と RAID）
savepoint.gate.done {gateId, action: start|cancel, exclude}
savepoint.made {id, kind: swarm|raid, folder, files, bytes, big, bigN, nested, excluded, linked, days}   SAVE POINT に記録した（swarm.start の直後 / RAID は PARTY SELECT のあと）
savepoint.end {id, kind, status: written|kept|denied|none|failed, n, files, deleted, skipped, note?}   書き戻したもの（swarm.end の直後 / RAID は MERGE と片付けのあと）
swarm.move / swarm.lock / swarm.flow                                   アリーナだけ（ターンの記録には残さない: compact）
approval.*                                                             worker: {swarm, agent, label} が付く
```

作業ログだけのイベント: `swarm.turn {n, why}`（ターンの始め）、`swarm.note {how, text}`（AI に渡した知らせ）。ターンの記録は `kind: 'swarm'`、`swarm: {id, goal, status, merge, tasks, agents}`。途中の記録（`partial`）にも `kind` を入れるので、再起動のあとも中断した Swarm として見える。

## CrunchServer（`server/crunch-server/`）

外の AI パートナー（自分のマシンを持つ AI）を、モデルの 1 つにする。モデルの参照名は `crunchserver/<パートナーの id>`。使い方は [docs/guide/crunch-server.md](guide/crunch-server.md)。

| ファイル | 中身 |
|---|---|
| `registry.js` | `PartnerRegistry`: エージェント（コード内 `partner`: `label`・`vision`・`context`・`parallel`・`enabled`・`node`）と、トークンの SHA-256 だけ。`DATA_DIR/crunch-server.json`（鍵のファイル、0600）。`add`・`newToken` だけがトークンを返す（1 回）。`find(token)` は全部と定数時間で比べる。`pin`: 最初に来た端末 |
| `relay.js` | `Relay`: パートナーごとの受け箱。頼みの様子 waiting → taken → done / cancelled / gone。貸し出し（`CRUNCH_PARTNER_LEASE`、既定 120 秒）が切れると、`resume` を付けて受け箱の先頭へ戻す。取られてから答えのない時間（`CRUNCH_PARTNER_IDLE_TIMEOUT`、既定 600 秒）でターンを止める（`err.partner.silent`）。`relayCompletion` は `streamCompletion` と同じ返り値 |
| `api.js` | エージェントの道（下の表）。接続口ごとに、tailnet から来たか（`deviceOf`）、トークン、端末の固定、回数と大きさを見る |
| `mcp.js` | 同じことを MCP の道具 9 個で（`POST /mcp`、Streamable HTTP の JSON だけ）。道具の結果はどれも JSON 1 つ（`content` の text と `structuredContent`。説明は `note`） |
| `setup.js` | エージェントのチャットに貼るセットアップ文（Muse 向け・ほかのエージェント向け、日英）。今開いている接続口のアドレス（`doorUrls`）を埋める。トークンは入らない（サーバーはハッシュしか持たない） |
| `home.js` | `PartnerHomes`: パートナーごとの固定のセッション（`s.partner`）。`sync`: 足したとき・起動したときに作る、名前を合わせる、外したパートナーのセッションはふつうのアーカイブにする（`partnerWas`）、同じ id を足し直すと戻す。`deliver`: パートナーが自分から送ったメッセージ（ファイルは `partner/` へ）→ `sessions.js partnerSend` |
| `listen.js` | `Doors`: 名前の口（`127.0.0.1:<port>` ＋ `tailscale serve --bg --https=8443 <port>`）と IP の口（Tailscale の IP の `<port>`）。ほかの `:8443` の項目には触らない（`nameTaken`）。再起動では serve の項目を残し、ふつうに閉じるときは外す |
| `host.js` | `CrunchServer`: 上をまとめる。`settings.js` に `models()`・`resolve()`（解決したモデルは JSON に出ない `relay` を持つ）、`index.js runTurn` に `relayFor`、画面に `view()` と変更 |
| `files.js` | パートナーから届いたファイルを LOG のボタンに渡す（`GET /api/sessions/:id/partner-file`、下）。`openKindOf`: 開ける種類 |

- **流れ**: `runTurn` は `crunchserver` のモデルを自前のループ（`runAgentTurn`）に回し、`config.relay` を付ける。ループは 1 歩ごとに `relayCompletion` を呼ぶ（API の代わりに受け箱へ）。CRUNCH の要約（`crunch.js summarize`）と RAID の構造化の呼び出し（`structured.js`）も、モデルの `relay` を渡すと同じ道を通る。道具・許可・BOSS・禁止事項は、ふつうのループと同じ。
- **待っている間の言葉**: 頼みが取られる前に来た steer は、取られるときに頼みへ足す（`takeWaiting`。`steer.read` を出す）。
- **新しいセッション**: モデルが `crunchserver/` なら、許可は ASK で始まる（`sessions.js create`）。
- **自動で選ばない**: 裏方モデル（`backstage.js canBackstage` と auto の `api` の段）と、RAID の自動のベンチ（`orchestrator syncBench`）。
- **パートナーに最初に言うこと**（`relay.js PARTNER_NOTE`）: Crunch Code の道具に加えて、自分のマシンと道具（画像生成など）も使ってよい、作ったものはファイルとして送る（`/files`・`crunch_send_file`）。`agent.js` が `config.relay` のとき system の文の最後に足し、`mcp.js` が `initialize` の `instructions` に足す。
- **パートナーの固定のセッション**（`home.js`、`s.partner`、ページには `meta.partner`）: 名前はパートナーの名前、モデルはそのパートナー、許可は ASK で始まる、作業フォルダは `<データフォルダ>/partners/<id>`（`tools.js PARTNERS_ROOT`、作業フォルダの守りの例外）。`sessions.js` がアーカイブ（409 `err.partnerSession.archive`）・削除（409 `err.partnerSession.delete`）・名前の変更（400 `err.partnerSession.title`）・モデルの変更（400 `err.partnerSession.model`）を断る。ページ: `SessionHub.open()` が番号のタブの先頭に並べ、× と SESSION SELECT のアーカイブ・名前のボタンを出さない。モデルのメニューはそのパートナーだけ（`newsession.js modelsFor`）。PARTY のレバーはない（GameMaster と同じ）: `orchOf` はいつも off、`startTurn` はいつもふつうのターン、レバーを ON にする `orch` は 400 `err.partnerSession.party`、GameMaster の `session_send` は RAID・SWARM の `party` を断る。ページは `orch.js noParty` でレバー・メニュー・SESSION SETUP の PARTY の欄を出さない。
- **パートナーが自分から送ったメッセージ**: `home.js deliver` → `sessions.js partnerSend`。ターンが動いていなければ `startTurn`（`origin: 'partner'`、いつもふつうのターン、許可のつまみはそのセッションのとおり）、動いていればキューの最後（`QUEUE_MAX` をかけない）。表示は `display.from: 'partner'`・`partner`（名前）・`files`（`{ name, path, size, kind }`）。パートナーに渡す言葉は、頭に「自分で送ったメッセージ」の 1 文（`contentFor`）。ターンの言語は GameMaster が覚えている画面の言語。通知は `finish` の `alert` のまま。モデルが使えないとき: `err.partner.off`・`err.partner.notReady`（`err.noKey` ではなく）。
- **GameMaster のモデルにしない**: `sessions.js` の `create`（`kind: 'gm'`。モデルを書かず既定のモデルがパートナーのときも）と `patch`（GameMaster のセッションのモデルの変更）、`gm/host.js reset`（何も変える前）が 400 `err.gm.partnerModel` で断る。画面は GameMaster の NEW SESSION と、GameMaster を開いているときのモデルのメニューから外す（`web/js/newsession.js withoutPartners`）。
- **テスト**: `CRUNCH_SERVER_LISTEN=127.0.0.1:<port>` で、Tailscale なしの入口を 1 つ（3939 と本体のポートは断る）。モックのサーバー（`CRUNCH_PROVIDER=mock`）と `CRUNCH_SERVER_TAILSCALE=off` は `tailscale` の CLI を呼ばない。偽のパートナーは `scripts/fixtures/fake-partner.mjs`、検査は `scripts/lib/crunch-server-checks.mjs`。

パートナーの道（入口だけにある。3939 にはない）:

```
GET  /v1/me                          { partner: {id, label, vision, parallel}, server, limits }
GET  /v1/jobs/next?wait=<0-30>[&full=1]  頼み（200）、来なければ 204。full=1: パートナーが会話を忘れた（その頼みとそのあとを全部で）
GET  /v1/jobs/:id                    { job, state, accepted_seq, resume }
GET  /v1/jobs/:id/full               手元の頼みを、会話の全部で
POST /v1/jobs/:id/events             { seq, events: [text | thinking | tool_call | usage | openai_chunk | heartbeat] } → { accepted_seq }
POST /v1/jobs/:id/done               { finish_reason?: stop | tool_calls | length, usage? }
POST /v1/jobs/:id/completion         OpenAI の chat.completion（まとめて 1 回）
POST /v1/jobs/:id/fail               { message }
POST /v1/jobs/:id/files              { name, mime, data (base64) } → 201 { path, name, bytes }（作業場所の partner/。20 MB、1 つの頼みで 10 個）
GET  /v1/jobs/:id/images/<n>         32 MB を超える頼みの画像（そのときだけ image_url がこの道になる）
POST /v1/messages                    { text?, files?: [{ name, mime?, data }] } → 202 { session, state: started | queued, files }（自分のセッションへ。ファイル 1 つ 20 MB、体 28 MB）
POST /mcp                            crunch_next_request（full）· crunch_full_request · crunch_send_text · crunch_call_tools · crunch_finish · crunch_send_file · crunch_job_status · crunch_fail · crunch_send_message
```

- **頼み**（JSON 1 つだけ。後ろに文を付けない）: `{ job, kind: chat | complete, conversation（パートナーごとのハッシュ。セッションの id ではない）, step, created_at, full, new_from, messages_total, reset, tools_unchanged, resume, request（OpenAI の chat.completions の要求: model・messages・tools・reasoning_effort・response_format）, limits, note（パートナーへの説明: 答え方、会話の一部か全部か、ファイルの保存先を文に書くこと） }`。
  - **会話は 2 回目から新しい所だけ**（`relay.js take`・`publicJob`）: `convs`（パートナー｜会話 → 渡した長さ・ハッシュ・道具の一覧のハッシュ）。前の部分が同じなら `new_from` = 前に渡した長さ、`request.messages` はそこから後だけ、道具の一覧が同じなら `request.tools` を省いて `tools_unchanged: true`。
  - 全部を送る（`full: true`、`new_from: 0`）: 会話の最初、前の部分が違う（`reset: true`）、リースが切れて戻った頼み（`tries > 0`、`reset: true`）、`conversation` のない頼み（要約・RAID の計画）、`forget(partner)` のあと（`GET /v1/me`、MCP の `initialize`、`?full=1`・`full: true`、しばらく来ていなかったパートナーが戻ったとき `noteSeen`）。Crunch Code の再起動で `convs` は空になる。
  - `whole(partner, id)`（`GET /v1/jobs/:id/full`・`crunch_full_request`）: 手元の頼みを全部で返す。
- **断る**: tailnet でない（名前の口は `X-Forwarded-For` が 100.64.0.0/10、IP の口は相手の IP） 403 `not_tailnet`、トークンなし・違う 401 `unauthorized`、無効化済み 403 `partner_off`、別の端末 403 `wrong_device`、ほかのエージェントのリクエスト・知らないリクエスト 404 `job_unknown`、STOP 410 `job_cancelled`、時間切れ 410 `job_gone`、答えたあと 409 `job_done`、1 分 240 回・待つ GET 2 本 429 `rate_limited`、8 MB を超える体 413 `too_large`。形は `{ error: { code, message } }`。
- **LOG**: お知らせ `srv.notice.partner.wait`・`picked`・`lost`・`file`（`web/js/locales/server.js`）、`{ type: 'partner', state, label, at }`（`sessions.js` が `phase: 'partner'`・`⧗ WAITING · 名前` にする）。ターンの止め: `err.partner.silent`・`failed`・`tooLong`・`off`・`removed`（`server/i18n.js`）。
  - ページ（`web/js/transcript.js partner`）は `partner` イベントで行を描き、同じ行のお知らせ（wait・lost・file）は描かない（QUEST LOG には出る）。wait・lost の行は `at` から待った時間を 1 秒ごとに数え、`picked` の `at` で止める。終わったターンを開いたとき（`stored`）は数えず、`picked` があればその差だけ出す。
  - file は `{ name, path, size, kind }`。`kind`（`files.js openKindOf`）: `image`（行の下に画像）、`text`・`pdf`（開く・保存）、空（保存だけ）。

画面の道（3939、ページの通行証）:

```
GET    /api/crunch-server                      { on, doors, port, namePort, open, reason, partners: [... status] }
PUT    /api/crunch-server {on?, doors?}        入口を開き直す
POST   /api/crunch-server/partners {id, label, vision?, context?, parallel?} → 201 { partner, token, view }（トークンはここだけ）
POST   /api/crunch-server/partners/:id/token   → { partner, token, view }（古いトークンはすぐ使えない）
PATCH  /api/crunch-server/partners/:id {label?, vision?, context?, parallel?, enabled?, unpin?}
DELETE /api/crunch-server/partners/:id
GET    /api/sessions/:id/partner-file?path=<file の path>[&save=1]   パートナーのファイル（下）
GET    /api/crunch-server/partners/:id/setup?kind=muse|generic&lang=ja|en → { kind, lang, text }（setup.js。kind を書かなければ、id か名前に muse が入っていれば muse）
```

`/api/events` に `{ type: 'crunchserver', view }`（パートナーが来た・離れた・待っている頼みの数が変わったとき。300 ms に 1 回まで）。「離れた」は、待つ GET がなく、最後の要求から 60 秒たったとき（`relay.js noteSeen` のタイマー）。OPTIONS → MODELS の欄（`web/js/crunch-server.js`）は、開いたときと自分の変更のあとに 1 回読み、ほかはこのイベントで描き直す（`main.js onNote` → `crunchServerFeed`。入力欄にフォーカスがある間は、離れたときに描く）。「12 秒前」はページで数える。

パートナーのファイル（`files.js`）: 本当の場所（リンクをたどった先）が、そのセッションの作業場所の本当の場所の `partner/` か、1 つ下のフォルダ（RAID の作業者・Swarm の AI の作業場所）の `partner/` にあるファイルだけ。鍵のファイルの場所は断る。開く: テキストは `text/plain; charset=utf-8`、PDF は `application/pdf`、画像はその型。ほかは開かない。保存（`save=1`）: どれも `application/octet-stream` の `attachment`。いつも `nosniff`、PDF を開くとき以外は `Content-Security-Policy: default-src 'none'; sandbox`。
