[English](../en/guide/privacy.md)

# 通信する先と、手元に残るもの

Crunch Code が外と通信する先、手元（データフォルダ）に残るもの、その止め方と削除のしかた。どれもコードで確かめたこと（2026-12-14）。目次は [README.md](README.md)。

## Crunch Code 自身は何も集めない

- 使い方・エラー・画面の操作を、どこかへ送るコードはない。テレメトリ・分析・エラー報告の送信はない。依存パッケージもない（`package.json` に `dependencies` がない）。
- 不具合を伝えるときは、OPTIONS → DATA の「診断情報」で、送る文を自分で見てからコピーして貼る。アプリは送らない（[診断情報](#診断情報)）。

## モデルの会社に送ったものは、各社の決まりによる

ここは 2 つに分かれる。

- **Crunch Code が決められること**: Crunch Code 自身が何も集めないこと。どこへ何を送るかは、下の「通信する先」のとおり。
- **Crunch Code が決められないこと**: モデルに送った中身（指示、ファイルの中身、コマンドの出力、画像）を、モデルの会社がどう保存し、何に使うか。これは各社の規約と、あなたと会社の契約（データを保存しない契約、ZDR など）による。
- 連携ハーネス（Claude Code・Codex・Grok Build・Gemini CLI）は、それぞれの CLI が、あなたのログインで自分の会社と通信する。CLI 自身が送るもの（その CLI の使用状況の記録など）は、その CLI の設定による。

## 通信する先

| 先 | いつ | 送るもの | 止め方 |
|---|---|---|---|
| [モデルの API](#モデルの-api自前のループ) | ターンの各ステップ、PARTY、Swarm、装備を探す・作る、裏方モデル | 指示文・会話・添付・ツールの結果・API キー | そのモデルを選ばない。モックは通信しない |
| [連携ハーネスの CLI](#連携ハーネスの-cli) | 起動時の確認、ターン、USAGE、ログイン | CLI が自分の会社へ送る | CLI を入れない・ログインしない |
| [裏方モデル](#裏方モデル) | 禁則事項の候補、BOSS の 1 行説明、スキルの候補 | CLAUDE.md・AGENTS.md の中身、コマンドの文、ターンの短い記録 | GUILD → SETTINGS で「使わない」 |
| [USAGE の公式 API](#usage-の公式-api) | USAGE を読むとき、30 分ごとの自動記録 | そのプロバイダの API キー | `CRUNCH_USAGE_AUTO=off`（自動記録だけ） |
| [カーネルの取得](#カーネルの取得github-releases) | 起動時、使えるカーネルがないときに 1 回 | ダウンロードの要求 | `CRUNCH_KERNEL_FETCH=off` |
| [専用シェル（crunch-sh）の取得](#専用シェルcrunch-shの取得github-releases) | `scripts/sh-release.mjs` で取得するときだけ（起動時は自動取得しない） | ダウンロードの要求 | 取得コマンドを実行しない、`CRUNCH_SH=off` |
| [新しい版の確認](#新しい版の確認crunchcodeapp) | 起動の 1 分後と、そのあと 24 時間ごと（サーバーが 1 回） | `latest.json` の要求だけ | OPTIONS → DATA で OFF、`CRUNCH_UPDATE_CHECK=off` |
| [Web Push](#web-pushスマホへの通知) | オンにした端末へ知らせるとき | 暗号化した通知の文 | 「スマホに通知」をオフ |
| [Tailscale](#tailscale) | `npm run tailnet` で起動したとき | この PC の Tailscale への問い合わせ | `npm start` で起動する |
| [CrunchServer](#crunchserver) | 自律型エージェントを追加し、そのエージェントのセッションでターンを送ったとき、またはエージェントが自分から送ったメッセージでターンが始まったとき | エージェントが取りに来たリクエスト（会話・道具の一覧・道具の結果・添付）。Crunch Code からは送りに行かない | エージェントを追加しない・削除する、OPTIONS → MODELS で OFF |
| [装備（MCP サーバー）](#装備mcp-サーバー) | AI が装備のツールを使うとき、「確認」 | AI の頼んだ内容、入れた値 | 装備しない・削除する |
| [Crunch Search](#crunch-search) | AI の標準ウェブ検索と保存なしの公開 HTTPS ページ 1 件の取得は、自動編集・フルアクセスで確認なし。毎回確認では送信と共有を別々に確認。読み取り専用では通信なし | 検索先に検索語、読むサイトに対象パス。AI に共有可能な出典と短い抜粋 | 依頼前に AI 検索をオフにするか、読み取り専用にする |
| [AI が動かすコマンド](#ai-が動かすコマンドとツール) | 許可したコマンド・ツール | そのコマンドによる | 許可モード、禁則事項 |
| [画面（ブラウザ）](#画面ブラウザが読む外のもの) | 音声入力、通知の登録、リンクを押したとき。ページを開くだけでは通信しない | 音声、ブラウザのふつうの要求 | 下を見る |

### モデルの API（自前のループ）

- 先: OPTIONS → MODELS のプロバイダの Base URL。組み込みの DeepSeek は `https://api.deepseek.com`。ワンクリックで足せるのは OpenAI（`https://api.openai.com/v1`）、OpenRouter（`https://openrouter.ai/api/v1`）、Ollama（`http://127.0.0.1:11434/v1`、この PC の中だけ）。ほかに、カスタム API と `CRUNCH_BASE_URL`（`server/settings.js`、`server/agent.js`）。
- いつ: そのモデルを使うターンの各ステップ。PARTY の計画・ワーカー・窓口・レビュー、Swarm、GUILD → EQUIPMENTS の「名前で探す」「新しく作る」、裏方モデル（下）でも使う。
- 送るもの: system prompt（作業フォルダのパス、OS、返答の言語、AGENTS.md・CLAUDE.md の中身、日付・git のブランチ）、会話、添付したファイルと画像、ツールの結果（読んだファイルの中身、コマンドの出力）、API キー（`Authorization` ヘッダー）。
- 「🔍 利用可能なモデルを取得」を押したときは、`<Base URL>/models` に API キーを付けて 1 回聞く（`server/routes/app.js`）。
- 会話が長くなったとき（CRUNCH、[sessions.md](sessions.md#会話が長くなったとき-crunch)）: 古いターンの要約を頼む要求を、同じ Base URL に送る。送るもの: まとめる古いターンの文（ツールの結果などは切り詰める）。裏方のモデルが同じ Base URL のモデルなら、そのモデルに頼む。ちがう先には送らない（`server/crunch.js`）。
- モデルの上限を知るため、ターンの各ステップの前に聞く。覚えている間は聞かない（`server/crunch.js`。モデルの設定に `context` があるとき、`CRUNCH_CONTEXT_LIMIT` があるときは聞かない）: Ollama には `/api/ps` と `/api/show`（キーは送らない。60 秒覚える）、ollama.com には `/api/show`（キーを付ける）、OpenRouter には `<Base URL>/models`（キーは送らない。6 時間覚える）。送るのはモデルの名前だけ。
- 止め方: そのモデルを選ばない。モック（MOCK AGENT）は外と通信しない。

### 連携ハーネスの CLI

Claude Code（`claude`）・Codex（`codex`）・Grok Build（`grok`）・Gemini CLI（`gemini`）を、この PC で動かす（`server/harness/`）。CLI はあなたのログインで自分の会社と通信する。

- サーバーの起動時と、モデルの一覧を開いたとき（前の確認から 10 分より古いとき）: 版（`--version`）、ログイン状態（Claude Code は `auth status`、Codex は app-server の `account/read`）、モデルの一覧（Codex は `model/list`、Grok Build は `models`）を読む。
- ターン、PARTY、キャラ作り、裏方モデル、装備を探す・作る: 指示文と会話を CLI に渡す。Crunch Code が足す指示文（返答のルール、作業場所、禁則事項）も入る。
- USAGE: Claude Code は `claude -p /usage`、Codex は app-server の `account/rateLimits/read`、Grok Build は `grok agent stdio` の `_x.ai/billing`（Grok が grok.com からプランの使用量を読む。プロンプトは送らない）。サーバーの自動記録では 30 分に 1 回。Grok Build は、ターンの始めにも 1 回読む（上限が近いことを知らせるため）。
- 装備: Grok Build と Gemini CLI には、そのセッションの装備を MCP サーバーとして渡す（入れた値も、その要求の中で渡す）。サーバーはその CLI が起動する。
- ログイン・ログアウト: カードのボタンで、CLI のログインのコマンドを新しいターミナルで開く。
- 止め方: その CLI を入れない、またはログインしない。見つからない CLI は動かさない。`CRUNCH_CLAUDE_BIN`・`CRUNCH_CODEX_BIN`・`CRUNCH_GROK_BIN`・`CRUNCH_GEMINI_BIN` で、別の実行ファイルを指せる。
- **試用の AI**（[sessions.md](sessions.md#試用の-aiacp-で動かすもの)）: Antigravity（`agy`、Google）・OpenCode（`opencode`）・Kilo Code（`kilo`）・Mistral Vibe（`vibe-acp`、Mistral）・GitHub Copilot（`copilot`、GitHub）・Command Code（`cmdc`）・Cline（`cline`）・Goose（`goose`）・Kimi Code（`kimi`、Moonshot）・oh-my-pi（`omp`）・Qwen Code（`qwen`）。入っているものだけ動かす。どれもあなたのログインかキーで、その CLI 自身が自分の会社（またはその CLI で選んだモデルの提供元）と通信する。
  - 起動時と、モデルの一覧を開いたとき（前の確認から 10 分より古いとき）: 版（`--version`）、ACP の `initialize` と `session/list`（ログイン状態。プロンプトは送らない）、モデルの一覧（Antigravity・OpenCode・Kilo Code は `models`）。
  - ターン: 指示文と会話を、その CLI の ACP に渡す（Crunch Code が足す指示文も入る）。セッションの装備は、Antigravity にだけ渡す（その装備の設定と値。ほかの装備と同じ）。GameMaster をその AI で動かすときは、GameMaster の道具（この PC の Crunch Code の MCP サーバーの URL と、そのターンだけのトークン）を渡す。
  - USAGE: Antigravity だけ `agy usage --json`（Antigravity が Google からプランの使用量を読む。プロンプトは送らない）。ページを開いたときと、サーバーの自動記録で 30 分に 1 回。
  - Antigravity は、RAID の計画とレビュー、装備を探す／作るにも使う（そのセッションか、選んだモデルが Antigravity のとき）。裏方モデルには、GUILD → SETTINGS か SETUP で選んだときだけ使う（「自動」では選ばない）。そのときは、裏方の仕事の文（CLAUDE.md・AGENTS.md の中身、BOSS のコマンドなど）が Antigravity に渡る。
  - キャラ作り（GUILD → CHARACTERS）で「描く AI」に Antigravity を選んだとき: キャラの設定の文と参照画像（添付と、ファイルのパス）を Antigravity に渡す。描いた絵は Antigravity が `~/.gemini/antigravity-cli/brain/` に保存し、Crunch Code はそれを読んでキャラのフォルダに入れる（その会話のフォルダの、ほかのファイルの中身は読まない）。
  - 別の実行ファイル: `CRUNCH_ANTIGRAVITY_BIN`・`CRUNCH_OPENCODE_BIN` など（`server/harness/acp-list.js` の `binEnv`）。

### 裏方モデル

小さな仕事に使うモデル（GUILD → SETTINGS。`server/backstage.js`）。上の「モデルの API」か「連携ハーネスの CLI」で送る。

- 禁則事項の候補: 新しいセッションの最初の指示のとき、CLAUDE.md・AGENTS.md が前に確かめたときから変わっていたら、その中身を送る。
- BOSS の 1 行説明: コマンドの BOSS が出たとき、コマンドの文を送る。見て分かる形の鍵やトークンは `[secret]` に置き換えてから送る。
- スキルの候補: 同じコマンドを繰り返したターンなどのあと、そのターンの短い記録（会話の全文ではない）を送る。1 日の回数の上限はない（1 つのセッションは 20 分に 1 回まで）。頻度を「切」にすると送らない（GUILD → SKILLS →「候補」）。
- 止め方: GUILD → SETTINGS の裏方モデルを「使わない」にする。仕事ごとにも止められる。

### USAGE の公式 API

`server/usage.js`。キーは、エンドポイントがその提供元の公式のホストのときだけ、そのホストに送る。

- Ollama Cloud: `https://ollama.com/api/balance`、`https://ollama.com/api/usage`
- DeepSeek: `https://api.deepseek.com/user/balance`
- OpenRouter: `https://openrouter.ai/api/v1/key`
- いつ: USAGE を開いたとき、USAGE ボタンの数字（ページを開いて 5 秒後と、画面に出ている間は 15 分ごと）、サーバーの自動記録（30 分ごと。起動の 2 分後に 1 回目）。
- 止め方: 自動記録は OPTIONS → DATA の「USAGE を30分ごとに記録」を OFF にするか、`CRUNCH_USAGE_AUTO=off`。ページを開いている間も読む。上の 3 つへの問い合わせは、そのプロバイダのキーを入れていなければ起きない。

### カーネルの取得（GitHub Releases）

`server/kernel/index.js`。サーバーの起動時に使えるカーネルがなければ、`kernel/release.json` に書いた版を 1 回だけ取りにいく。手元で作ったものは、版が合うときだけ使う。

- 現在の取得先は公開リポジトリ `balaena01/crunch-code-kernel`。`repo` のない旧形式では `balaena01/crunch-code`。公開リポジトリなので、GitHub のログインは要らない。
- 先: github.com だけ（ファイルの本体は、GitHub の配布用のホスト `*.githubusercontent.com` から届く）。
- 取得の順番（`server/release-fetch.js`）。前の方法で取れなかったときだけ、次の方法を使う。
  1. Node の HTTPS で、公開の URL から取る。ほかのプログラムは動かさない。
  2. OS の `curl`（Windows は `curl.exe`）を、シェルを通さずに動かす。curl は `HTTPS_PROXY`・`HTTP_PROXY` と OS の証明書を使う。社内のプロキシや、社内のルート証明書（SSL の検査）がある PC では、この方法で取れる。
  3. `gh release download`。`--repo` に `github.com/<repo>` とホスト名まで書き、`GH_HOST`・`GH_REPO` を gh に渡さない。gh の既定のホストが社内の GitHub Enterprise でも、github.com から取る。
- `CRUNCH_KERNEL_BASE_URL=<URL>` を設定したときは、GitHub の代わりに `<URL>/<ファイル名>` から、1 と 2 の方法で取る（社内のミラー用。gh は使わない）。
- 3 つとも取れなかったときは、サーバーのログに、方法ごとの失敗の理由と、手で置く方法（URL、SHA-256、`CRUNCH_KERNEL=<パス>`）を出す。理由の中のプロキシのホスト名とメールアドレスは、`<host>`・`<email>` に置き換えてから出す。
- ソースの指紋と実行ファイルのハッシュ（SHA-256）が `kernel/release.json` と一致したものを使う。どの方法で取っても同じ。状態は OPTIONS → DATA の「カーネル」に表示する。
- 止め方: `CRUNCH_KERNEL_FETCH=off`。**`CRUNCH_KERNEL=off` だけでは、起動時のダウンロードは止まらない**（使わないだけ）。

### 専用シェル（crunch-sh）の取得（GitHub Releases）

`server/sh/release.js`。Rust 製の内蔵シェル `crunch-sh` のバイナリは、**サーバー起動時には自動でダウンロードしない**。`node scripts/sh-release.mjs fetch` / `place` を実行したときだけ、`shell/release.json` に固定された版を取得する。

- 取得先: 公開リポジトリ `balaena01/crunch-code`（`sh-v*` タグの GitHub Release）。公開リポジトリなので、GitHub のログインは要らない。
- 取得の順番: カーネルと同じ `server/release-fetch.js`（Node の HTTPS → OS の `curl` → `--repo github.com/balaena01/crunch-code` の `gh release download`）。`CRUNCH_SH_BASE_URL=<URL>` で社内ミラーも指定できる。
- ソースの指紋と実行ファイルの SHA-256 が `shell/release.json` と一致したものだけを使う。
- 実行中の `crunch-sh` 自体は、この PC の中だけで動く。外部 CLI とはローカルの HTTP MCP（`127.0.0.1` の `POST /api/sh/mcp`、ターンごとの Bearer トークン）でやり取りし、Crunch Code 自身が外に送るものはない（実行したコマンド自身が外へ通信する場合は下の「AI が動かすコマンドとツール」と同じ）。
- 止め方: 取得コマンドを実行しない。使うのを止めるときは OPTIONS → DATA の「専用シェル（crunch-sh）を使う」を OFF にするか、`CRUNCH_SH=off` を設定する（従来のシェルにフォールバックする）。

### プッシュのあとの CI（GitHub Actions、gh）

`server/gm/ci.js`。GameMaster のメニューの「プッシュ後の CI 監視」を ON にしたときだけ動く。**最初は OFF**（OFF の間は gh を一度も動かさない）。

- 先: GitHub だけ。この PC の GitHub CLI（`gh`）を、シェルを通さずに動かす。gh があなたのログインで GitHub に問い合わせる。Crunch Code がほかの先に送るものはない。
- ON にするとき: `gh --version` と `gh auth status` で、gh があってログインしているかを確かめる（`gh auth status` の文はアカウントの名前を含むので、終了コードだけを見る）。
- 見張るもの: GameMaster 自身と、GameMaster が作った・見張っているセッションの `git push` のあと（または GameMaster の道具 `ci_watch`）、そのコミットの Actions の実行。`gh run list --commit <コミット>` を 30 秒ごと（10 分を過ぎたら 60 秒ごと）に 1 回。全部終わったら止める。5 分たっても実行が出なければ止める。2 時間たっても終わらなければ止める。同時に見張るのは 5 つまで。
- 失敗したとき: `gh run view <実行> --json jobs` で落ちたジョブの名前、`gh run view <実行> --log-failed` でログの最後の 15 行を読む。トークン・キー・メールアドレス・URL の中の認証は `[secret]` などに置き換えてから、GameMaster に「データ」として渡す。
- 画面に出すもの: リポジトリの名前（持ち主の名前は出さない）、ブランチ、コミットの最初の 7 文字、実行の名前と状態。
- 公開でも非公開のリポジトリでも同じ。Actions の分数を使うのは CI 自身で、見張りは使わない（問い合わせは GitHub の API の回数に数えられる）。
- 止め方: メニューで OFF（見張り中のものも止まる）。GitLab など GitHub でないものは見張らない。

### 新しい版の確認（crunchcode.app）

`server/update.js`。Crunch Code の新しい版が出たかを、サーバーが確かめる。最初から ON。

- 先: `https://crunchcode.app/latest.json`（紹介サイトの 1 ファイル。サイトは Cloudflare Pages が出す）。
- いつ: サーバーの起動の 1 分後と、そのあと 24 時間ごと。サーバーが 1 回読む。ページや端末の数だけ読むことはない。OPTIONS → DATA の「今すぐ確かめる」を押したときも 1 回読む。
- 送るもの: そのファイルの GET の要求だけ。User-Agent は `crunch-code`（どの版・どの人でも同じ）。今の版・ID・設定・Cookie は送らない。
- Cloudflare に残るもの: ふつうの Web サイトと同じく、Cloudflare は要求の IP アドレスと時刻を受け取る（Cloudflare の決まりによる）。Crunch Code の作者は、だれが読んだかを数える仕組みを置いていない。
- 新しい版があると、画面の上に帯が出る。比べるのは、この PC の `package.json` の版。結果はデータフォルダの `update.json` に残す（読んだ版と「この版は知らせない」）。
- Windows デスクトップ版（`.exe`）でこの PC（`127.0.0.1`）から「更新する」を押したときだけ、`https://github.com/balaena01/crunch-code/releases/download/…` からインストーラー（`.exe`）を取得する（Node の HTTPS → OS の `curl.exe` → `gh release download` の順。送るのはダウンロードの要求だけ）。取得後、`latest.json` の SHA-256 とサーバー・Tauri 本体の両方で一致を確認したファイルだけをデータフォルダの `updates/` に保存して起動する。一致しないファイルや許可ホスト外の URL は実行しない。
- 読めなかったとき（ネットがない、サイトが答えない）: サーバーのログに 1 行出して、次の回（24 時間後）まで待つ。
- 止め方: OPTIONS → DATA の「新しい版を確かめる」を OFF。`CRUNCH_UPDATE_CHECK=off` で止めて固定できる。テスト用サーバー（`CRUNCH_PROVIDER=mock`）は読まない（`CRUNCH_UPDATE_URL` で読む先を変えたときだけ読む）。

### Web Push（スマホへの通知）

`server/push.js`。OPTIONS → ALERTS →「スマホに通知」をオンにした端末にだけ送る。

- 先: その端末のブラウザが決めた配信サーバー。受け付けるのは `push.apple.com`・`fcm.googleapis.com`・`android.googleapis.com`・`push.services.mozilla.com`・`notify.windows.com` だけ。
- いつ: BOSS（承認待ち）・PARTY の編成待ち・完了・失敗のとき。アプリを開いて見ている端末には送らない。
- 送るもの: 通知の文（セッションの名前、ツールと対象、禁則事項の文など）。端末の鍵で暗号化してから送る（Web Push の標準: VAPID と aes128gcm）。配信サーバーには、送り主の連絡先（`CRUNCH_PUSH_CONTACT`、既定は `mailto:noreply@example.com`）も渡る。
- 止め方: 「スマホに通知」をオフにする。端末は一覧から消せる。

### Tailscale

`npm run tailnet` で起動したときだけ（`scripts/tailnet.mjs`、`server/tailnet.js`）。

- この PC の `tailscale` に、`status`・`serve` を頼む。Tailscale 経由の要求が来たら、`tailscale whois` で相手のアカウントを確かめる。
- Tailscale 自身の通信は、Tailscale の設定による。インターネットには出さない（`tailscale funnel` は使わない）。
- 止め方: `npm start` で起動する（`127.0.0.1` だけで待つ）。
- LAN に開いたとき（`HOST=0.0.0.0`）は、この PC と Tailscale 以外の端末は、トークンでサインインしないと何も使えない（[LAN から使う](start.md#lan-から使うサインイン)）。Crunch Code はトークンをどこにも送らない。QR コードの URL ではトークンを `#` のうしろに入れるので、サーバーにも送られない。

### CrunchServer

自律型エージェントをモデルにしたとき（[CrunchServer](crunch-server.md)、`server/crunch-server/`）。エージェントを 1 つも追加していなければ、何もしない。

- Crunch Code からは送りに行かない。エージェントが Tailscale を通って、リクエストを取りに来る（接続口は Tailscale の中だけ。LAN とインターネットには開かない）。
- エージェントが受け取るもの: そのエージェントのセッションの会話の全部（system の文。作業フォルダのパス・禁則事項・AGENTS.md の中身を含む）、ツールの一覧、ツールの結果、添付（画像は「画像を受け取る」が ON のときだけ）。API のモデルに送る中身と同じ。その先の扱いは、エージェントのサービスの決まりによる。
- エージェントが自分から送ったメッセージとファイルは、そのエージェントのセッションに届き、データフォルダの中（そのセッションの作業場所の `partner/`）に残る。そのメッセージで始まったターンの中身も、ほかのターンと同じにエージェントへ渡る。
- この PC の `tailscale` に、`status`・`serve`（HTTPS の接続口を `:8443` に開く・閉じる）・`ip`・`whois`（エージェントの端末の名前）を頼む。
- 止め方: エージェントを削除する、OPTIONS → MODELS の「CrunchServer を使う」を OFF にする（接続口はすぐ閉じる）。

### 装備（MCP サーバー）

`server/equipments/`。あなたが追加したものだけが動く。

- コマンドで動く装備: この PC で動くプログラム。何と通信するかは、そのプログラムによる。API キーなどの環境変数は渡さず、その装備に入れた値だけを渡す。
- HTTP の装備: 設定した URL に、AI が頼んだ内容と、入れた値（トークン）を送る。URL は `https://` か、この PC の `http://localhost` だけ。リダイレクトは追わない。
- 作った装備（GUILD → EQUIPMENTS →「新しく作る（AI）」）: 「試す」「装備として追加」で、AI が書いたコードをこの PC で動かす。コードの中の `request` で Web に要求することがある。
- いつ: AI が装備のツールを使うとき（BOSS で許可したとき）、「確認」「試す」を押したとき。
- 止め方: 装備しない、または削除する。

### Crunch Search

**ウェブ検索では検索先に検索語を送り、ページを読むときはそのサイトにパスを送る。** AI が受け取れるのは、条件を満たす出典（タイトルと URL）と短い抜粋に限る。検索先やサイトの記録には、IP アドレスや検索語を含む URL が残ることがある。個人情報、鍵、非公開の名前や URL は入力しない。

- **自動編集・フルアクセス**では、AI が FreeSerp Global で検索する場合と、公開 HTTPS ページを 1 件だけ保存せずに読む場合、確認カードは出ない。Crunch Search が自動で送信し、条件を満たす結果だけを AI に渡す。
- **毎回確認**では、送信先と検索語または URL を手元で確認し、共有できる結果があれば AI に渡す内容を別に確認する。「今回は見送る」か送信確認の期限切れなら送らない。
- **読み取り専用**では外部通信なし。初期索引と保持資料は端末内で検索できる。
- **手動検索**は外部に送る前に確認する。どのモードでも入力と結果を AI に渡さない。

セッションの現在の許可モードとターンごとの上限のうち、厳しい方を適用する。Wiby・自主管理の索引での検索、論文書誌の検索、目次更新、保持を伴う取得、巡回は自動編集・フルアクセスでも確認する。検索先の設定だけでは検索語を送らず、失敗時に別の検索先へ自動で送り直すこともない。

| 送信先 | 送るもの |
|---|---|
| 標準の [FreeSerp Global](https://freeserp.ai/docs.php)（`https://freeserp.ai/api.php`） | 入力した検索語 `q`、`index=web`、候補の要求件数 `size`。条件により `lang` と `fresh=1` も送る。別の索引に切り替わった応答は使わない |
| 任意の Wiby（`https://wiby.me/json/`） | 検索語 `q` のみ。[アクセス記録の保持は最長 48 時間](https://wiby.me/about/pp.html) |
| 自主管理の SearXNG 互換（指定した公開 HTTPS の接続先） | まず検索語を付けずに `/config` を確認。指定した索引 1 つだけが登録され、有効な場合に限り、`/search` に検索語 `q`、`format=json`、索引名 `engines` を送る |
| 論文書誌の Crossref（`https://api.crossref.org/works`） | 検索語 `query.bibliographic`、`rows=5`、`select=DOI,title`。DOI の転送先へは自動接続しない |
| 公式目次（`docs.python.org`、`developer.mozilla.org`） | 更新時に `/robots.txt` と日英の目次のパス。検索語は送らない |
| 読むページの公開 HTTPS ホスト | `/robots.txt` と対象ページのパス。ページ内を探す語は送らない。Python 標準ライブラリの巡回ではリンク先、`llms-full.txt`、`llms.txt`、サイトマップも含め最大 100 回の要求 |

**FreeSerp Global に送る検索条件**

- **言語**は指定があれば `lang` で送る。手動検索では画面の言語を使う。かな・漢字を含むと `lang=ja` を優先するが、言語指定がなく名前らしい 1 語と判定した場合は `lang` を省く。
- **新しさ**を示す「最新」「速報」「直近」「新着」「本日」「今週」または英単語 `latest`、`recent`、`today` があれば `fresh=1` を付ける。`YYYY年`、`YYYY-M`、`YYYY.M`（月は 1～2 桁）を含むときは付けない。
- **検索先に求める候補数**は通常 `size=10`。名前・型番・年月日を検出したときや、新しさを示す語があるときは `size=20`。AI が `limit`（1～10）を指定するとその件数を優先する。画面に表示する候補は最大 10 件。

自動送信でも機密情報を含むおそれのある入力を検出すると止める。接続は公開 HTTPS への GET に限る。ブラウザのログイン情報、Cookie、API キーは送らない。匿名で読めるページが Cookie を発行しても、1 ページの一時表示で受け取った Cookie は破棄し、そのページは保持しない。サイトの取得・抜粋制限により、読めないページや共有できない結果がある。

要求には `User-Agent: CrunchSearch/1.0`、`Accept`、`Accept-Encoding` を付ける。保持資料の再確認では `If-None-Match` または `If-Modified-Since` も付けることがある。検索 API の転送は拒否し、ページの転送は同一オリジンの許可範囲内で最大 5 回まで。

**外部検索で AI に渡す出典は 1 回につき最大 3 件。** 同じ URL は 1 件にまとめる。抜粋は合計最大 240 文字。ページ全文や検索先の応答全体は渡さない。抜粋が届かないときは [通信記録](extensions.md#通信記録の見方) を確認する。

- **ウェブ検索**では候補の本文は未読。FreeSerp Global の検索結果の抜粋は 1 件最大 140 文字。説明がない場合や、検索先の制限、安全上の理由、文字数の上限で抜粋を省いた場合は、出典だけを渡せる。Wiby と自主管理の索引は出典のみ。候補があっても、指定の型番や日付などと合わなければ AI に該当なしと返すことがある。
- **ページの直接取得**では、指定したページから共有できる本文を選べたときだけ、最大 160 文字の抜粋を出典とともに渡す。選べなければ AI には状態だけを返す。

- **保持と共有は別の操作**。保持しなくても抜粋が AI に渡ることがある。共有の確認が出たら「今回だけ AI に渡す」か「端末内だけで見る」を選ぶ。後者を選ぶか 90 秒の期限が切れると、AI には状態だけを返す。すでに行った通信や同意済みの保持は取り消されない。
- 初期索引の公開項目は、AI が検索すると確認なしで返る。保持資料の検索・表示を手元で許可しても、内容や一致件数は AI に返さない。
- Crunch Search のツール引数と結果の詳細は LOG と TRACE で伏せる。会話に書いた内容や、自動で共有されたものを含む出典・抜粋は、利用中の AI サービスに送られ、返答や会話履歴に残ることがある。

「ウェブ検索をオフにする」で止まるのは一般のウェブ検索だけ。AI によるページ取得も止めるには、依頼前に「このセッションで AI の検索を使う（有効化は次のターンから）」をオフにする。Crunch Search の外部通信をすべて止めるには「読み取り専用」を選ぶ。詳しい操作は [Crunch Search](extensions.md#crunch-search) を参照。

### AI が動かすコマンドとツール

- AI が動かすコマンド（`run_command`、各ハーネスの Bash、`crunch-sh` の `run` など）が通信することがある（例: `npm install`、`curl`）。Web を読むツール（Claude Code の WebFetch・WebSearch など）も同じ。スキルのスクリプトも、AI がコマンドとして動かす。
- 止め方: 許可モード（読み取り専用・毎回確認）で、動かす前に BOSS で確かめる。禁則事項で止める。Crunch Code 自身は、スキルのために通信しない。
- データフォルダの鍵のファイル（`config.json`・`push.json`・`equipments/*/env.json`・`run/`・`browser-profiles/`・`signin.json`・`page-pass.json`・`crunch-server.json`）は、組み込みの禁則事項で守る。どのモードでも、AI が読む・書く・写す・消す前に警告の画面で止める。ただし Codex・Grok Build・Gemini CLI は、読むだけの操作（Codex の `cat` などの読むだけのコマンドも）を Crunch Code に聞かずに動かすので、**このハーネスでは読むのを止められない**（書き込みと、Crunch Code に聞いてくるコマンドは止める）。詳しくは [許可と承認](approvals.md)。
- AI が動かすコマンドは、サーバーの API を直接呼んでも、BOSS などに答えたり設定を変えたりできない。変更は、Crunch Code の画面が持つ通行証があるときだけ受け付ける（[許可と承認](approvals.md) の「答えは Crunch Code の画面からだけ」）。

### 画面（ブラウザ）が読む外のもの

ページを開くだけでは、ブラウザは外のサイトに何も要求しない。ページが読むファイル（HTML・CSS・JavaScript・画像・フォント）は、全部 Crunch Code のサーバーから読む。2 つのフォント（DotGothic16、M PLUS 1 Code）も、このリポジトリの `web/fonts/` にあり、Google Fonts には要求しない（2026-12-03 に `web/` の中を確かめた）。

- **音声入力**: 🎙 VOICE を押したときだけ。Chrome・Edge の Web Speech API は、ブラウザの会社のクラウドで音声を文字にする。
- **Web Push の登録**: 「スマホに通知」をオンにしたとき、ブラウザが配信サーバーに登録する。
- **LOG の画像**: ネット上の画像は読まない。返答に書かれた画像のパスも、出すのはそのセッションのフォルダの中の画像ファイルだけ（作業フォルダ、そのセッションの作業場所 scratch、RAID の worktree、Codex と Grok の生成画像の置き場、Antigravity がそのセッションの会話で作った画像のフォルダ `~/.gemini/antigravity-cli/brain/<会話の番号>/`（そのセッションが使った番号だけ）、ツールが渡した画像の写し `tool-images`）。データフォルダの中は、そのセッションの scratch・`tool-images`・装備の画像・worktree だけで、ほかのセッションの scratch と鍵のファイルの場所は、作業フォルダがデータフォルダを含んでいても出さない。リンクとジャンクションは行き先で確かめる。25 MB より大きい画像は出さない（[sessions.md](sessions.md#log-に出る画像)）。
- **LOG の動画**: 画像と同じ決まり。ネット上の動画は読まない。出すのはそのセッションのフォルダの中の mp4 / webm / mov だけで、ほかのセッションの scratch と鍵のファイルの場所は出さない。500 MB より大きい動画は再生しない。再生するときも、Crunch Code のサーバーからこの端末に送るだけで、外には送らない（[sessions.md](sessions.md#log-に出る動画)）。
- **画像と動画の保存・共有**: 大きく表示した画像・動画の「保存・共有」は、スマホの共有のメニュー（Web Share）か、パソコンのダウンロード。どちらもこの端末の中の操作で、Crunch Code は外に送らない。共有のメニューで選んだアプリに渡したあとは、そのアプリの決まりによる。
- **LOG の数式**: 数式を描く Temml（`web/vendor/temml/`）とその CSS・フォントも、Crunch Code のサーバーから読む。数式の中の、画像やリンクを作る命令（`\includegraphics`・`\href` など）は使えないので、数式から外へは要求しない（2026-12-04）。
- **ULTIMATE CRUNCH UI MODE** で使う Three.js（`web/vendor/three/`）と酒場の素材（`web/assets/ultimate/`）は同梱済み。ULTIMATE を ON にしたときだけ Crunch Code のサーバーから読む。
- **[レコードプレーヤー](sessions.md#レコードプレーヤー音楽フォルダ設定とパス保存)** は登録フォルダを読み取るだけで、曲や M3U を書き換えない。選曲の検索と演出用の音の解析はブラウザ内で行う。曲や検索語を外部サービスに送らず、ジャケットを外部で探したり M3U の URL を開いたりしない。
- **同じサーバーを使える端末**は、曲の一覧（`GET /api/music`）を読むと、登録フォルダの絶対パス、曲のあるサブフォルダ名、M3U の名前と該当曲も受け取る。一覧にある曲は未再生でも、曲 ID でタグ、埋め込みジャケット、元のファイルを取得できる。
- **登録前にサブフォルダも確認**し、共有してよいファイルだけが入ったフォルダを選ぶ。サーバーは拡張子で対象を選び、`.m4a` は一覧に含め、`.mp4` は除く。旧サーバーで端末だけの一時再生をする場合は、曲をサーバーに送らない。
- **外へのリンク**: CLI の入れ方の説明などのリンクは、押したときだけ開く。

## 手元に残るもの

データフォルダは `~/.crunch-code`（`CRUNCH_DATA_DIR` で変えられる）。サーバーのログはターミナルに出すだけで、通常はファイルに書かない（再起動の引き継ぎ時だけ `logs/server-restart.log` に書く）。Windows のデスクトップ版（Tauri、`desktop/`）は、この PC の `127.0.0.1` で動くローカルサーバーを WebView2 で開くだけで、テレメトリや独自の外部通信はない。

| 場所 | 中身 |
|---|---|
| `config.json` | 設定、プロバイダ、モデル、**API キー**（暗号化しない JSON。Mac・Linux では持ち主だけが読める 0600 で書く）、レコードプレーヤーの音楽フォルダの絶対パス（`musicFolder`。登録したときだけ） |
| `sessions/` | セッションごとの見出し（`<id>.json`）とフォルダ（`<id>/index.jsonl`・`messages.json`・`turns/`・`edits.jsonl`）。送った文・添付・画像・AI の返事・ツールの結果とターンの記録を保存する |
| `sessions-v1/`、`sessions-trash/` | 旧形式（1 セッション 1 JSON）から移行する前の控え（`sessions-v1/`）と、削除済み・見出しのないセッションフォルダ（`sessions-trash/`）。どちらも OPTIONS → DATA → STORAGE の「今すぐ片付ける」から削除できる |
| `groups.json` | セッションタブのグループ一覧（名前と所属） |
| `scratch/<セッション id>/` | セッションごとの作業場所（スクリーンショット・ログなど）。決まった日数（既定 7 日）使っていないセッションの分は自動で削除する（[start.md](start.md#作業場所と空きoptions--data--storage)） |
| `storage.json` | 作業場所の削除の記録（最後の 20 回: 時刻・自動か手か・大きさ・件数）と、Crunch Code のセッションが使った Claude Code のセッション id（セッションを削除したあとに、その Claude Code の一時フォルダを削除するため）。空きを確かめるとき、Node 18.15 より前の Windows では PowerShell をこの PC の中で動かす（外には何も送らない） |
| `outcome/` | コマンド実行前後のファイル変化を調べるスナップショット（`blobs/` と git 外フォルダ用の bare git。最大 7 日間保持） |
| `worktrees/` | RAID の書くタスクと Swarm の AI の git worktree（終わると削除する） |
| `savepoints/<id>/` | Swarm と RAID の SAVE POINT。git でないフォルダで Swarm か RAID を動かしたとき、始めたときのフォルダの中身（下の「SAVE POINT」）、AI の作業の結果、書き戻したファイルの一覧（`meta.json`） |
| `orchestrator/` | PARTY の設定・プロファイル・方針・ワークフロー、RAID の記録（`runs/`） |
| `stats.json` | モデル × タスクの種類ごとの成功の数（HEROES の能力値） |
| `progress.json`、`battle.json` | Cr・LV・SHOP・STREAK・STATS・TOOL DEX・GOALS、共通バトル |
| `usage/` | USAGE の履歴（8 日分）と、使い切った枠の記録（`holds.json`） |
| `update.json` | 新しい版の確認: 最後に読んだ `latest.json` の中身、その時刻、「この版は知らせない」にした版、ON / OFF |
| `updates/` | Windows デスクトップ版でアプリ内更新を実行したときに、SHA-256 を検証して保存したインストーラー（`.exe`。次の更新時に古い分を置き換える） |
| `push.json` | Web Push の鍵（秘密鍵を含む）と、通知する端末の一覧（0600） |
| `equipments/` | 装備の設定、入れた値（`env.json`、0600）、ツールが返した画像（`.images/`、新しい 300 枚） |
| `run/` | Claude Code のターンに渡す装備・Crunch Search の一時 MCP 設定（入れた値やターン限定トークンを含む、0600）と、長いときの system prompt に足す文（GameMaster の規則など、0600）。ターンが終わると削除する |
| `signin.json` | LAN のサインインのトークン（0600）。LAN から初めてサインインが要ったとき、または OPTIONS → DATA で見たときに作る。AI は読めない |
| `page-pass.json` | 画面の通行証の元になる秘密の値（0600）。画面が初めて通行証を受け取るときに作る。AI は読めない |
| `crunch-server.json` | CrunchServer の自律型エージェントの登録と、トークンのハッシュ（トークンそのものは残さない。0600）。エージェントを追加したときに作る。AI は読めない |
| `partners/` | CrunchServer の自律型エージェントのセッションの作業フォルダ（`partners/<id>/`）。エージェントを追加したときに作る。エージェントを削除しても残る |
| `forge/` | 作った装備のコードと設計 |
| `tool-images/` | ツールが AI に返した画像の写し（LOG 用。新しい 400 枚・300 MB まで） |
| `skills/`、`skill-links/` | 個人用のスキル、ターンごとのスキルへのリンク（ターンが終わると外す） |
| `gm.json`、`gm-inbox.json`、`gm-timers.json`、`gamemaster/` | GameMaster のセッションがどれか・隠しているか・起こす設定・見張っているセッション。`gm-inbox.json` は GameMaster にまだ読ませていない報告（ほかのセッションの題と結果。7 日まで）と起こした回数。`gm-timers.json` は GameMaster の予定（時刻と中身）。`gamemaster/` は GameMaster の作業フォルダ（GameMaster が書くメモ） |
| `backstage/` | 裏方モデルの記録（確かめた CLAUDE.md・AGENTS.md の印など） |
| `characters/` | 作ったキャラ |
| `kernel/`、`kernel-stats.json` | ダウンロードしたカーネル、定理ごとの数 |
| `sh/` | 取得した専用シェル `crunch-sh` のバイナリ（`sh/<タグ>/<OS-アーキテクチャ>/`） |
| `swarm/` | Swarm の記録（カーネルへの操作） |
| `logs/` | サーバー再起動の引き継ぎログ（`server-restart.log`） |
| `server.lock` | Windows デスクトップ版で起動したときのロックファイル（PID とポート。終了時に削除する） |
| `AGENTS.md` | 全部のセッションに渡す指示（OPTIONS → AGENTS.md） |
| `browser-profiles/` | 前の版の画面のテストが使ったブラウザのプロフィール（今の版は `scratch/_test-browsers/` を使う）。開発したときだけある |
| `scratch/_test-browsers/` | 画面のテスト（`npm run sweep`・`npm run shot` など）が使うブラウザのプロフィール。開発するときだけできる。ブラウザを閉じたあとに削除し、削除できないものは次のテストで使い回す |

ほかの場所に残るもの:

- **ブラウザ**: 音・演出・言語・ULTIMATE CRUNCH UI MODE の ON / OFF などの好み、ULTIMATE でピン留めした会話の ID（最大 3 件。会話の履歴 ID は `sessionStorage`）、端末の id、前の版の記録の控え、入力欄の下書きの文字（セッションごと、新しい30セッション分）（`localStorage`）。
- **音楽の記録**はブラウザの `localStorage` に残る。音量のほか、登録フォルダごとに曲 ID と再生位置、再生対象の曲、お気に入り、再生待ち、自分のリストの名前と曲順、シャッフルとリピートの設定、シャッフル後の曲順を保存する。フォルダはパスから作った識別子で区別する。曲ファイルやジャケットはここに保存しない。一時再生の選曲やリストはページを閉じるまで。
- **音楽フォルダの一覧と読み取ったタグ**はサーバーのメモリで管理する。配信時（`GET / HEAD /api/music/track/<id>`）には、一覧の曲 ID に対応するファイルが登録フォルダ内にあり、保護対象外かを確認する。
- **Crunch Search** は、保持資料、検索語を含まない通信記録（最大 100 件）、任意で選んだ Wiby や自主管理の検索先を、セッションごとにサーバーのメモリ内だけに置く。保持資料は最大 64 件・64 MiB（全体で 1,024 MiB）、最長 24 時間。サーバー再起動・セッション削除・作業フォルダ変更でこれらの記録を破棄する。
- **セッションに保存する検索設定**は、AI 検索と一般のウェブ検索をそれぞれオフにしたかどうか。再起動後もオフは維持する。一般のウェブ検索が有効なら再起動後は標準の FreeSerp Global に戻る。
- **あなたのリポジトリ**: `.crunch-code/`（ルール、禁則事項、スキル、ワークフロー）は、あなたか AI が書いたときだけできる。RAID で失敗したタスクのうちコミットのあるブランチ（`crunch-code/<run>/<task>`）は残す。
- **各ハーネス**: Claude Code・Codex などは、自分の会話の記録を自分のフォルダ（`~/.claude`・`~/.codex` など）に持つ。Crunch Code は消さない。

### SAVE POINT（git でないフォルダの Swarm と RAID）

- **記録するもの**: Swarm を始めたとき（RAID は PARTY SELECT のあと、書くタスクがあるとき）のフォルダのファイルの中身（データフォルダの中の git に）。フォルダの中には何も作らない（`.git` も作らない）。
- **記録しないもの**: `node_modules`・`.venv`・`dist`・`build` などの依存とビルドの出力、`.gitignore` に書いたもの、5 MB を超えるファイル、中にある別の git リポジトリ、「SAVE POINT の確認」で除いたフォルダ。
- **ほかに残るもの**: AI が作った結果（SAVE POINT の中のブランチ）、フォルダに書き戻したファイルの一覧と、その前後の中身の印（`meta.json`）。
- **残す期間**: 最後の操作（Swarm か RAID の終わり・書き戻し・戻す）から 7 日（GUILD → SETTINGS の SWARM で 1〜90 日）。フォルダごとに 5 つまで（最後の操作が古いものから削除する）。サーバーを起動したときと、6 時間ごとに削除する。動いている Swarm や RAID のものは削除しない。
- どこにも送らない。

### 削除のしかた

- セッション: SESSION SELECT（`Ctrl`+`K`）で削除する。作業場所も中身ごと削除される。
- キー: OPTIONS → MODELS で、そのプロバイダを削除する。
- 通知する端末: OPTIONS → ALERTS の一覧から削除する。
- 装備・スキル: GUILD → EQUIPMENTS・GUILD → SKILLS で削除する。
- **音楽の共有を止める**には、プレーヤーで「フォルダの登録を解除」→「登録を解除」を押す。サーバーは `config.json` の `musicFolder` を削除して配信を止める。元のファイルや各端末の再生記録は残る。
- **端末の音楽の記録**をまとめて削除するには、各ブラウザでこのサイトのデータを削除する。他の設定や下書きも削除される。
- **Crunch Search の保持資料**は「検索・設定を開く」→「保持した資料をすべて消す」で削除する。通信記録、検索設定、会話に残った内容はこの操作では削除しない。
- SAVE POINT: OPTIONS → DATA の一覧の［削除］。削除すると、書き戻す前の状態には戻せなくなる（フォルダのファイルは変わらない）。
- 全部: サーバーを止めてから、データフォルダ（`~/.crunch-code`、または `CRUNCH_DATA_DIR`）を削除する。ブラウザの記録は、ブラウザの設定でこのサイトのデータを削除する。

## 診断情報

OPTIONS → DATA の「診断情報」の「生成して表示」で、不具合を伝えるための文を作る。押すと、コピーする文をそのまま画面に出す。読んでから「コピー」でクリップボードに入れ、issue などに自分で貼る。アプリはどこにも送らない。

- 入るもの: Crunch Code の版と git のコミット、OS、Node の版、ブラウザ、見つかったハーネスとその版・ログインしているか、設定したモデルの種類、許可モードの最初の値、カーネルの状態、セッションの数、最近のエラー（サーバーのメモリの中だけに持つ、最大 20 件）。
- 入らないもの: API キー・トークン、メールアドレス、アカウント名・組織・プランの名前、モデルの Base URL。ホームフォルダのパスは `~` に、ユーザー名は `<user>` に置き換える。
