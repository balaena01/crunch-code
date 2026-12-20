<p align="center"><a href="README.md">English</a> | <b>日本語</b></p>

<p align="center"><img src="web/assets/branding/logo/crunch-logo.png" alt="Crunch Code" width="600"></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0093A8?style=flat-square&amp;labelColor=101015" alt="ライセンス: MIT" /></a>
  <a href="docs/guide/start.md"><img src="https://img.shields.io/badge/node-16.17%2B-0093A8?style=flat-square&amp;labelColor=101015&amp;logo=nodedotjs&amp;logoColor=white" alt="Node 16.17 以上" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/dependencies-0-0093A8?style=flat-square&amp;labelColor=101015" alt="依存パッケージなし" /></a>
  <a href="docs/guide/privacy.md"><img src="https://img.shields.io/badge/telemetry-none-0093A8?style=flat-square&amp;labelColor=101015" alt="利用状況の送信なし" /></a>
  <img src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Grok%20Build%20%C2%B7%20Antigravity%20%2B10%20trial%20%C2%B7%20Gemini%20CLI-0093A8?style=flat-square&amp;labelColor=101015" alt="動かせるエージェント: Claude Code、Codex、Grok Build、Antigravity、ほか 10 個（試用）、Gemini CLI" />
  <a href="docs/guide/start.md"><img src="https://img.shields.io/badge/runs%20on-PC%20%C2%B7%20phone-0093A8?style=flat-square&amp;labelColor=101015" alt="PC とスマホのブラウザで使える" /></a>
  <a href="https://x.com/crunchcode_"><img src="https://img.shields.io/badge/X-@crunchcode__-0093A8?style=flat-square&amp;labelColor=101015&amp;logo=x&amp;logoColor=white" alt="公式 X @crunchcode_" /></a>
  <br>
  <a href="https://narusenia.github.io/ai-slop-badge/"><img src="https://narusenia.github.io/ai-slop-badge/badges/ai-slop-deluxe.svg" alt="Certified AI Slop Pro Max" /></a>
</p>

<p align="center"><b>CODE · COMBO · CRUNCH</b> — AI開発を、遊びに変える。</p>

<p align="center">
  Crunch Code は、AI のコーディングエージェントをブラウザの画面から動かすアプリ（ハーネス）。<br>
  打鍵・AI の作業・承認の場面が、コンボと演出と Cr（クレジット）になる。<br>
  API のモデルのほかに、この PC の Claude Code・Codex・Grok Build・Antigravity も動かせる。<br>
  試用の 10 の AI（ACP）と、Gemini CLI も動かせる。
</p>

<p align="center">
  <img src="docs/images/arena-boss.png" alt="LOG に AI の作業、右の ARENA に承認待ちのボス。画面はフルカラーまで上がっている" width="960" />
</p>

## 機能

<table>
<tr>
<td width="50%" valign="middle">

### 打つほど上がる共通バトル

ツールの成功、BOSS の許可、AI の返事、ARENA のタップで、バトルの倍率が上がる。バトルは全部のセッションで 1 つで、PC とスマホで同じ数が見える。倍率が上がると、画面の色が白黒から虹まで 1 段ずつ増える。

[詳しく →](docs/guide/game.md#インクリメンタル要素)

</td>
<td width="50%">
  <a href="docs/guide/game.md#インクリメンタル要素"><img src="docs/images/feature-battle.png" alt="LOG と ARENA。共通バトルは BATTLE 655・倍率 ×216 で、画面は虹の段まで上がっている" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### ARENA: AI の作業ごとの画面

AI がモデルの返事を待つ・考える・書く・ツールを使う、の段階ごとに ARENA の画面が変わる。ツールの呼び出しはカードになる。RAID と Swarm では、敵ウェーブの掃討から最終ボス撃破まで専用の効果音つきで動く。どの場面でも、ARENA をタップすると Cr が入る。

[ARENA のタップ](docs/guide/game.md#arena-のタップクリック) · [詳しく →](docs/guide/game.md#arena-エージェントのフェーズごとの演出)

</td>
<td width="50%">
  <a href="docs/guide/game.md#arena-エージェントのフェーズごとの演出"><img src="docs/images/feature-arena.png" alt="ARENA の SKILL CAST。ツール list_dir のカードが NEW CARD として出ている" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 承認は BOSS ENCOUNTER

ファイルの書き込みとコマンドは、許可するまで動かない。PARRY（許可）・ALWAYS（このセッションでは常に許可）・DODGE（拒否）から選ぶ。コマンドの ALWAYS は、先頭が同じコマンドだけを許可する。4 つの許可モード（読み取り専用・毎回確認・自動編集・フルアクセス）で確認する範囲を切り替えられ、変わったファイルの記録と守るファイルの保護は自前のループ・Claude Code・Codex・ACP の通常セッションで動く。

[許可モード](docs/guide/approvals.md#許可モード) · [詳しく →](docs/guide/approvals.md#承認-boss-encounter)

</td>
<td width="50%">
  <a href="docs/guide/approvals.md#承認-boss-encounter"><img src="docs/images/feature-boss.png" alt="SHELL DRAGON の承認。PARRY・ALWAYS・DODGE のボタンと、ALWAYS で許可されるコマンドの先頭" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### ルールと禁則事項

リポジトリの `.crunch-code/` に、作業のルールと、やってはいけないこと（禁則事項）を書く。コマンドの形（例: `git add -A`）や場所の形を書いた禁則事項に当たる操作は、フルアクセスのモードでも止まり、警告が出る。

[詳しく →](docs/guide/approvals.md#ルールと禁則事項-grimoire--rules)

</td>
<td width="50%">
  <a href="docs/guide/approvals.md#ルールと禁則事項-grimoire--rules"><img src="docs/images/feature-rules.png" alt="禁則事項の警告。当たった部分 git add -A、AI の理由、長押しで決める 3 つのボタン" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### PARTY（SWARM・LAB）

`⚔ PARTY` レバー（`OFF · SWARM · LAB`）で複数 AI の協働を切り替える。**SWARM** は 1 つの実装ゴールを複数 AI が盤面で分担し、カーネルで全操作を検証する。**LAB（プレビュー版）** は開発中の機能で、複数レンズと異プロバイダ混成で多世代探索し、Scope Contract・Problem Swarm・7 段階 Verification Cascade・Chef → Taster・Allowlist Proxy・`crunch-mouse` GUI 証跡・提出用 VDP 証跡バンドルを備える。旧 RAID は SWARM・LAB・Pipeline ワークフローへ移行し、過去の RAID LOG は閲覧互換を維持している。

[LAB（プレビュー）](docs/guide/party.md#lab発散探索と多段階検証) · [Swarm](docs/guide/party.md#swarm) · [詳しく →](docs/guide/party.md#party-の-3-択off--swarm--lab)

</td>
<td width="50%">
  <a href="docs/guide/party.md#party-の-3-択off--swarm--lab"><img src="docs/images/feature-party.png" alt="PARTY モードの概要" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GameMaster: ほかのセッションを動かす

GameMaster に頼むと、セッションを作り、指示を送り、見張り、報告を読む。セッションが終わる・失敗する・ユーザーを待つと、GameMaster は自分で起きる。

指示は **SWARM** や **LAB** でも送れる。Pipeline ワークフローの実行（`workflow_run`）、`party_read` での進捗確認、`session_tell` での途中介入、`party_stop_branch` での LAB 単一枝停止にも対応する。登録していないフォルダの仕事なら、そのフォルダを登録する。別の AI に切り替えても、前の会話を引き継ぐ。

答えるのは、いつもユーザー。GameMaster が動かすセッションの BOSS・LOOT・スキルの候補は、GameMaster のチャットにカードで出る。BOSS のカードには、GameMaster の見立てが 1〜3 行付く。そのセッションへ移らずに、カードで答える。

フォルダの登録・サーバーの再起動・ワークフローの削除・LAB の枝停止・SWARM と LAB の開始（Scope Contract 確認カード）は、どのモードでも毎回確認する。セッションの削除は、まとめて 1 回だけ確認する。

[チャットのカード](docs/guide/gamemaster.md#チャットのカード-待っているものにここで答える) · [PARTY（SWARM・LAB）](docs/guide/gamemaster.md#partyswarmlabで送る) · [詳しく →](docs/guide/gamemaster.md)

</td>
<td width="50%">
  <a href="docs/guide/gamemaster.md#チャットのカード-待っているものにここで答える"><img src="docs/images/feature-gamemaster.png" alt="GameMaster のチャット（英語の画面）。頼み、作ったセッションと送った指示の行、報告で起動したところ、作ったセッションの SHELL DRAGON のカードと、GameMaster の見立て 2 行、Allow・Deny・Open のボタン" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 連携ハーネス

この PC に入っている Claude Code・Codex・Grok Build・Antigravity を、Crunch Code のセッションから動かす。ツールの実行は各ハーネスが行い、許可の問い合わせは BOSS ENCOUNTER になる。

ACP で話す 10 の AI も、試用として動かせる: OpenCode、Kilo Code、Mistral Vibe、GitHub Copilot、Command Code、Cline、Goose、Kimi Code、oh-my-pi、Qwen Code。名前の横に「試用」の印が出る（本物の CLI ではまだ確かめていない）。

Gemini CLI は最後に並ぶ。2026 年 6 月から、API キーでしか使えない（個人の Google アカウントのログインでは使えない）。Google のログインで使いたいときは Antigravity を使う。

[試用の AI](docs/guide/sessions.md#試用の-aiacp-で動かすもの) · [詳しく →](docs/guide/sessions.md#連携ハーネス-claude-code--codex--grok-build--gemini-cli-を外から動かす)

</td>
<td width="50%">
  <a href="docs/guide/sessions.md#連携ハーネス-claude-code--codex--grok-build--gemini-cli-を外から動かす"><img src="docs/images/feature-harness.png" alt="OPTIONS → MODELS の連携ハーネス。Claude Code・Codex・Grok Build のログイン状態・モデル・USAGE の読み方と、その下に Antigravity" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 作業中に指示を送る

AI の作業中も、入力欄に書いて送れる。「次に回す」は今のターンのあとに送る（3 つまで予約できる）。「今伝える」は、今のターンの AI に足す。予約した指示も、あとから「今伝える」で今のターンに渡せる。

[詳しく →](docs/guide/play.md#作業中に指示を送る)

</td>
<td width="50%">
  <a href="docs/guide/play.md#作業中に指示を送る"><img src="docs/images/feature-queue.png" alt="作業中の画面。入力欄の上に予約した指示が 2 つ、LOG に「今のターンに伝えた」の行" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### スマホから使う

`npm run tailnet` で、Tailscale につながっている自分の端末から開ける。インターネットには出さない。BOSS（承認待ち）や完了を、スマホに通知できる。

[スマホに通知](docs/guide/start.md#スマホに通知web-push) · [詳しく →](docs/guide/start.md#スマホから使うtailscale)

</td>
<td width="50%" align="center">
  <a href="docs/guide/start.md#スマホから使うtailscale"><img src="docs/images/phone-log.png" alt="スマホの LOG のページ。上のバーに Cr、下に承認待ちの SHELL DRAGON" width="260" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### スキル

手順の説明（`SKILL.md`）とスクリプトを入れたフォルダを、AI に渡す。AI に使われた回数で、スキルのカードの LV が上がる。同じ手順をくり返したターンのあとは、スキルにできそうな手順を知らせる。入力欄に `/` と打つと、スキルを名前で呼べる（どの AI でも）。

[詳しく →](docs/guide/extensions.md#スキルguild--skills-やり方のカード)

</td>
<td width="50%">
  <a href="docs/guide/extensions.md#スキルguild--skills-やり方のカード"><img src="docs/images/feature-skills.png" alt="GUILD → SKILLS。このリポジトリのスキルがカードで並んでいる" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 装備（MCP サーバー）

MCP サーバーを「装備」として入れて、AI に使わせる。設定の JSON を貼るか、AI に探させる・作らせる。装備のツールを使うたびに、BOSS ENCOUNTER で聞く。

[詳しく →](docs/guide/extensions.md#装備guild--equipments-ai-が使える外部のツール)

</td>
<td width="50%">
  <a href="docs/guide/extensions.md#装備guild--equipments-ai-が使える外部のツール"><img src="docs/images/feature-equipment.png" alt="GUILD → EQUIPMENTS。GitHub の MCP サーバーを装備として入れたところ" width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Cr・SHOP・RECORDS

行の確定、AI の出力、ツールの成功、ARENA のタップで Cr が入る。Cr は SHOP で使う。買うボタンを押し続けると買い続け、長く押すほど速くなる。RECORDS で、GOALS（達成目標）・STATS・TOOL DEX（使ったツールのカード）を見る。

[詳しく →](docs/guide/game.md#インクリメンタル要素)

</td>
<td width="50%">
  <a href="docs/guide/game.md#インクリメンタル要素"><img src="docs/images/feature-shop.png" alt="Cr SHOP。売り物ごとに、今の値と買ったあとの値が並ぶ" width="100%" /></a>
</td>
</tr>
</table>

## ほかにも

- **[ULTIMATE CRUNCH UI MODE（プレビュー版）](docs/guide/sessions.md#ultimate-crunch-ui-mode酒場とレコードプレーヤー)**: 開発中の 3D 酒場 UI。初期設定は 2D で、OPTIONS → VISUAL からいつでも切り替えられる（2D のままなら Three.js と酒場の素材は読み込まない）。受付キャラ（夜汐くじら、または GUILD → CHARACTERS で作ったカスタム受付キャラ）との会話、掲示板でのセッション選択、レコードプレーヤー、酒場でのゲームとコンボドリンク・金貨の演出に対応する（[操作と描画の詳細](docs/ultimate.md)）。
- **[Crunch Search](docs/guide/extensions.md#crunch-search)**: 設定不要で使える組込み検索。複数ソースのウェブ検索・ページ本文の取得・オフラインの公式開発資料（初期索引 64 件）・論文書誌検索（Crossref）に対応する。許可モード（読み取り専用・毎回確認・自動編集・フルアクセス）に連動し、読み取り専用では外部通信を止め、毎回確認では送信前と AI への共有前にそれぞれ確認カードを出す。
- **[Crunch Mouse](docs/computer-use.md)**: 物理マウスとフォーカスを奪わない隔離型 GUI 自動操作（Windows 向けを中心に Linux / macOS にも対応。OPTIONS → EXTENSIONS から導入し、既定は OFF）。Lean 4 形式検証カーネルによる監視、キャラ画像つき仮想カーソル、SWARM のエージェント別同時カーソルとウィンドウ排他ロック、許可モード連動、緊急停止に対応する。普段使いの Chrome もそのまま操作でき、リモートデバッグを有効にするとフォーカスを奪わずに操作できる（[Chrome の設定](docs/computer-use.md#chrome-などの-chromium-系ブラウザを操作するとき)）。
- **[レコードプレーヤー](docs/guide/sessions.md#レコードプレーヤー音楽フォルダ設定とパス保存)**: サーバー PC の音楽フォルダを登録し、2D と ULTIMATE 共通（同じサーバーにつなぐ別端末でも）で再生できる。曲タグ・埋め込みジャケット・お気に入り・再生待ち・自作リスト・M3U に対応し、2D 待機中の ARENA LIVE と酒場の照明が低音に合わせて反応する。
- **[モニター](docs/guide/sessions.md#モニター)と [HEROES 稼働状況](docs/guide/party.md#party-の-3-択off--swarm--lab)**: TODO の横の「モニター」タブで、開いているセッションの推定出力速度（`tok/s`）とサーバーの CPU・GPU・メモリ・空き容量を表示する。GUILD → HEROES には、通常セッション・GameMaster・SWARM を含めたモデルごとの稼働状況と最近の活動を、過去の RAID 戦績とは別に表示する。
- **LOG の図・HTML プレビュー・成果物閲覧**: AI の返答にある Mermaid（フローチャート・シーケンス図）とテキスト区間図を SVG で描画し、原文表示とコピーに対応する。ファイル閲覧では静的 HTML をスクリプト・外部通信なしで隔離プレビューでき、GameMaster から配下セッションの成果物も開ける。
- **[TRACE（Agent Trace Recorder）](docs/trajectory-logging.md)**: ローカル完結・自動マスク付きの AI 行動レコーダー（OPTIONS → TRACE、既定 OFF）。Windows・WSL・MSYS2・Cygwin・URI 形式のパスを同一規則でマスクし、画面での内容レビューと監査通過後のデバッグ・学習向けエクスポート（提供元ポリシーによる自動制限つき）に対応する。
- **[USAGE](docs/guide/sessions.md#連携ハーネス-claude-code--codex--grok-build--gemini-cli-を外から動かす)**: Claude Code・Codex・Grok Build・Antigravity・Ollama Cloud・DeepSeek・OpenRouter の使用量と上限を、1 つの画面に出す。直近 7 日のグラフと、使い切る時刻の予測も出す。
- **[セッションとグループ](docs/guide/sessions.md#セッション)**: セッションはサーバーで動き、ブラウザを閉じても作業を続ける。タブを名前付きのグループにまとめてボタンの下に一覧で開け、承認待ち・エラー・完了を印と音で知らせる。
- **[別のセッションのカード](docs/guide/approvals.md#承認-boss-encounter)**: 見ていないセッションの承認に、そのセッションへ移らずに答えられる。
- **[AI が読むもの](docs/guide/sessions.md#ai-が読むもの-system-promptagentsmd環境)**: AI に渡す system prompt・AGENTS.md・環境・ツールを、📜 GRIMOIRE でいつでも見られる。
- **[入力: ファイル・画像・音声](docs/guide/sessions.md#入力-ファイル画像音声)**: ファイルと画像は、入力欄にドロップするか貼り付ける。音声は 🎙 VOICE か `Alt`+`V`。
- **[キャラ作り](docs/guide/sessions.md#キャラ作りguild--characters)**: カットインと ARENA のヒーローに出るキャラを、AI（Codex・Grok Build・Antigravity・Gemini CLI）に描かせて足す。手持ちの画像や ULTIMATE の受付キャラ（3 ポーズ）にも対応する。
- **[LOG の作業過程の 1 行折りたたみ](docs/guide/sessions.md#セッション)**: 各ターンの思考・ツール・コマンドを 1 行の「作業過程」にたたみ、指示・作業過程 1 行・最終回答を読みやすく並べる（WORKER LOG は展開したまま）。
- **[LOG に出る画像と動画](docs/guide/sessions.md#log-に出る画像)**: AI が作った・読んだ画像と動画（`mp4`・`webm`・`mov`、500 MB まで）を LOG に小さく出し、クリックで拡大表示・再生する。
- **[専用シェル（`crunch-sh`）](docs/guide/start.md#起動)**: Rust 製の専用シェルバイナリ。コマンド実行・並列バッチ・バックグラウンドセッション・禁則ガード・ファイルや画像の処理を速く行う（`node scripts/sh-release.mjs fetch` で取得）。バイナリがない場合や `CRUNCH_SH=off` では Node.js にフォールバックする。
- **[カーネル（Lean 4 v0.5.0・37 定理）](docs/guide/party.md#カーネル-タスクと資源の規則を-lean-で証明したプログラム)**: タスク・資源・LAB 契約の規則を Lean 4 で証明したプログラム（`no sorry · standard axioms`、従来 31 定理＋LAB 不変条件 6 定理 L1〜L6）。配布バイナリ（カーネル・`crunch-sh`）は直接 HTTPS を試し、OS の `curl`（プロキシと OS の CA 証明書に対応）と `gh` にフォールバックする。社内ミラー（`CRUNCH_KERNEL_BASE_URL` / `CRUNCH_SH_BASE_URL`）も指定でき、すべて SHA-256 で照合する。
- **[LAB（プレビュー版）](docs/guide/party.md#lab発散探索と多段階検証)** と **[Swarm](docs/guide/party.md#swarm)**: Swarm は計画役なしで複数 AI が盤面で分担し、カーネルが全操作を確かめる（通常再起動後に再開可）。LAB は開発中のプレビュー機能で、Scope Contract 承認・Problem Swarm・Reference Vault・7 段階 Verification Cascade・Chef → Taster（ローカル専用ペルソナ設定）・Allowlist Proxy・`crunch-mouse` GUI 証跡・`authorized_external` の 3 条件（カーネル v0.5.0 以上必須）・fail-closed 機密スキャン付き VDP 証跡バンドルを備える。
- **[CRUNCH](docs/guide/sessions.md#会話が長くなったとき-crunch)**: 自前のループの AI で、会話がモデルの上限に近づくと、古いターンを要約 1 つにまとめる。ターンはそのまま続く。`/compact` で、すぐにまとめることもできる。連携ハーネスが自分で圧縮したときも、LOG に同じ 1 行が出る。
- **[LOG の数式](docs/guide/sessions.md#log-の数式)**: 返答の LaTeX（`$$ … $$`・`$ … $`）を、LOG に数式で出す。PC でもスマホでも、ブラウザが描く。`$5` や `$HOME` は文字のまま出る。
- **[LOG のリンク](docs/guide/sessions.md#log-のリンク)**: AI の返事の中の URL（http・https）を押すと、新しいタブで開く。コードの中の URL はリンクにしない。
- **[新しい版の知らせ](docs/guide/start.md#新しい版が出たとき)**: サーバーが 1 日 1 回 crunchcode.app/latest.json を読み（送るのはそのファイルの要求だけ）、新しい版が出たら帯で知らせる。OPTIONS → DATA か `CRUNCH_UPDATE_CHECK=off` で止められる。
- **[画面の言語](docs/guide/sessions.md#画面の言語日本語--english)**: 画面は日本語と English。AI の返答の言語は、主要 20 言語から別に選べる。
- **[ARENA のタップ](docs/guide/game.md#arena-のタップクリック)**: 1 秒以内に続けて叩くと連打の数が増え、段階ごとに 1 回あたりの Cr が増える。
- **[Cr のゲーム](docs/guide/game.md#arena-のゲーム)** は AI の作業中も遊べる。ARENA と酒場で DOUBLE UP・HOLD'EM と、スロットの SHIP IT ができる。ディーラーはマスコット。Cr はマイナス（借金）にもなる。借金の間は賭けられず、次にターンが成功して終わると借金は完済になる。

## 使える AI

| 種類 | AI | ツールを動かすもの |
|---|---|---|
| 自前のループ | DeepSeek（組み込み）。OpenAI・OpenRouter・Ollama（ローカル、キー不要）はワンクリックで足せる。ほかの OpenAI 互換の API も足せる | Crunch Code |
| 連携ハーネス | Claude Code・Codex・Grok Build・Antigravity（この PC に入っていて、ログインしているもの） | 各ハーネス |
| 試用の連携ハーネス（ACP） | OpenCode・Kilo Code・Mistral Vibe・GitHub Copilot・Command Code・Cline・Goose・Kimi Code・oh-my-pi・Qwen Code（この PC に入っていて、ログインしているもの。本物の CLI では未確認） | 各ハーネス |
| API キーで動く連携ハーネス | Gemini CLI（この PC に入っていて、`GEMINI_API_KEY` があるもの）。2026 年 6 月から、個人の Google アカウントのログインでは使えない | Gemini CLI |
| モック | MOCK AGENT（キー不要。決まった返事だけを返す。動作確認用） | なし（ファイルとコマンドには触れない） |

モデルとキーは、画面の ⚙ OPTIONS → MODELS で設定する。どのモデルも使えないときは、モックで動く。詳しくは [OPTIONS → MODELS](docs/guide/sessions.md#options--models) と [連携ハーネス](docs/guide/sessions.md#連携ハーネス-claude-code--codex--grok-build--gemini-cli-を外から動かす)。

## 起動

```sh
git clone https://github.com/balaena01/crunch-code
cd crunch-code
npm start            # http://127.0.0.1:3939 をブラウザで開く（依存パッケージなし / Node 16.17+）
npm run tailnet      # スマホ・タブレットからも開く（Tailscale。URL と QR コードを出す）
```

要るもの: Node.js 16.17 以上。依存パッケージはない（`npm install` は要らない）。

Windows 向けのデスクトップ版（`desktop/`。Tauri v2 + NSIS の `.exe` インストーラ。Node 22 LTS・`crunch-sh.exe`・任意の Lean カーネルを同梱）のパッケージ構成も用意している。

初めて開くと、SETUP の画面が出る。入っている AI とログインの状態を確認し、既定のモデル・裏方モデル・画面の演出を 3 つのステップで決める。どのステップも飛ばせる。詳しくは [初回セットアップ](docs/guide/start.md#初回セットアップsetup)。

コードを新しくしたあとは、⚙ OPTIONS → DATA の「サーバーを再起動」か、GameMaster に頼んで、画面からサーバーを起動し直せる。新しいコードが起動できないときは、今のサーバーが動き続ける。詳しくは [サーバーを再起動する](docs/guide/start.md#サーバーを再起動するoptions--data)。

環境変数とスマホの設定は [docs/guide/start.md](docs/guide/start.md)。

Crunch Code 自身は何も集めない。通信する先は [docs/guide/privacy.md](docs/guide/privacy.md)。

## ドキュメント

- [docs/guide/README.md](docs/guide/README.md): 使い方の説明書（目次）
- [docs/development.md](docs/development.md): 開発用の URL パラメータ、言語の足し方
- [docs/testing.md](docs/testing.md): テストの動かし方と、確かめていること（画面のスクリーンショット `npm run shot` も）
- [docs/skills.md](docs/skills.md): スキルの置き場所、AI ごとの渡し方、使われた回数と LV
- [docs/architecture.md](docs/architecture.md): ファイル構成、API、イベント、連携ハーネスのしくみ、作業中の指示（予約・inbox）
- [docs/character-sprites.md](docs/character-sprites.md): キャラの絵の作り方と決まり
- [docs/brand-guidelines.md](docs/brand-guidelines.md): ロゴ、アイコン、色
- [docs/ultimate.md](docs/ultimate.md): ULTIMATE CRUNCH UI MODE（プレビュー版）の操作、描画の仕組み、素材の更新と確認方法
- [docs/computer-use.md](docs/computer-use.md): Crunch Mouse（隔離型 GUI 自動操作）の連携、Lean 4 カーネル監視、権限モード連動
- [docs/trajectory-logging.md](docs/trajectory-logging.md): Agent Trace Recorder（TRACE）のマスク規則、ポリシー管理、エクスポート仕様

## 不具合の報告

- 不具合と要望: [Issues](https://github.com/balaena01/crunch-code/issues/new/choose) に書く。日本語でも英語でもよい。
- セキュリティの穴: Issue には書かない。[SECURITY.md](SECURITY.md) のとおり、非公開で報告する。

## 支援

**カジノより、開発者に課金を。**

Crunch Code は無料で、これからも無料。役に立ったら、[GitHub Sponsors](https://github.com/sponsors/balaena01) で開発を応援できる。

ゲームの Cr は遊びのお金で、本物のお金では何も買えない。

| プラン | 月額 | 見返り |
|---|---|---|
| Adventurer | $5 | GitHub のスポンサーバッジ |
| Guild Member | $10 | アプリのクレジットに名前 |
| Guild Master | $25 | ARENA のモンスターに名前 |
| Legendary Patron | $100 | サイトに名前かロゴ |
| Corporate Sponsor | $500 | サイトとこの README にロゴ |

見返りは、名誉と名前の掲載だけ。アプリは、支援者かどうかを確かめない。アカウントもテレメトリーもない。
