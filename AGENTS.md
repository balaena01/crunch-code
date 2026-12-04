# Crunch Code: エージェント向けの約束

このリポジトリで作業する AI エージェント（Crunch Code のセッション、Claude Code、Codex など）が守ること。

## サーバー

- ポート 3939 のサーバーは、ユーザーが毎日使っている本番。止めない・再起動しない（ユーザーかレビュー役が頼んだときだけ）。Crunch Code のセッションはそのサーバーの上で動いているので、止めると作業中のセッションも止まる。
- 画面や API の確認は、別のポート（3943、3944 など）と一時的なデータフォルダ（`CRUNCH_DATA_DIR`）で、別のサーバーを立てて行う。偽の CLI は `scripts/fixtures/` にある（`CRUNCH_CLAUDE_BIN`、`CRUNCH_CODEX_BIN`）。終わったら止める。
- `server/index.js` を node で直接 import しない（本物のデータフォルダに対して、サーバーの起動処理が走る）。
- プロセスを止めるときは、自分で起動したときに覚えたプロセス ID だけを止める。コマンド行の文字（`server/index.js`、`scratch`、`chrome` など）でプロセスを探して止めない。同じ PC で、ほかの作業やユーザーのブラウザが動いている。

## ファイル

- 一時ファイル（スクリーンショット、ログ、試しのスクリプト）は、Crunch Code が伝える作業場所（`DATA_DIR/scratch/<セッション id>/`）に置く。相対パスで、リポジトリの中に作らない。
- ファイルの書き換えは、編集のツールで行う（`node -e`、`sed -i`、`cat >>` などのコマンドで書き換えない）。
- 同じフォルダで、別の作業が並んで進んでいることがある。`git add -A` は使わず、ファイルを1つずつ指定する。頼まれた範囲の外のファイルには触らない。
- コミットとプッシュは、頼まれたときだけ。

## 書き方

- 画面の文字は `web/js/locales/` に、日本語と英語の両方を書く（`node scripts/i18n-check.js` が通ること）。
- 文は短く、比喩を使わず、条件をそのまま書く。README・docs・画面の文字・コミット文のどれも同じ。
- コード、コードのコメント、コミット文は英語。README.md は英語、README.ja.md は日本語で、両方を同じ中身に保つ。
- docs は日本語。docs/guide を変えたら、英語版の docs/en/guide も同じ中身に直す。

## テスト

- `node scripts/check.js`（構文）、`node scripts/i18n-check.js`（言葉）、`node scripts/server-test.js`（サーバー）、`node scripts/server-test.js --orch`（オーケストレーター）、`node scripts/simulate.js`（ARENA の演出）。
- テストで、本物のモデルや API を呼ばない。

## 安全

- API キー、トークン、メールアドレス、組織名を、画面にもログにも出さない。キーは書き込み専用。
- アプリのコードでは、git を `execFile` で動かし、シェルを通さない。
- 全部を許可するモード（`--dangerously-skip-permissions` など）は使わない。
