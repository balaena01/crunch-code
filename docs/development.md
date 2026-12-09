# 開発メモ

Crunch Code を直す人向けのメモ。使い方は [docs/guide](guide/README.md)。

## URL パラメータ

- `?demo`: 自動で打鍵して送信するデモ（DEMO）。送ったあとは、ボットがアリーナで遊ぶ。画面にボタンはなく、この入口だけで動く。`?demo` だけなら、アプリが起動してから 600 ミリ秒後に始める。`?demo=<ミリ秒>` なら、ページが開いてからその時間が経ったときに始める（`performance.now()` で数える。アプリの起動がそれより遅いときは、起動したらすぐ）。トレーラーの台本（`scripts/trailer/scenes.mjs`）は、こちらで始める時刻を決める。`?replay&demo` で録画のターン、`?raid=demo&demo` で RAID の録画を、DEMO の打鍵から始める
- `?swarm`: Swarm の台本のデモ（モックの AI 5人。カーネルの判定は本物）をアリーナで見る。カーネルがないと始まらない。画面にボタンはない
- `?replay`: `web/dev/replay.json` に記録したイベント列を元のタイミングで再生する（`?replay=2` で2倍速）。サーバー側のモデルなしで演出を調整できる
- `?switcher` / `?options=models` / `?newsession` / `?modelmenu` / `?folderbrowser`: それぞれの画面を開いた状態で起動する
- `#<セッションID>`: そのセッションを開く（表示中のセッションは常に URL に反映される）
- `/?raid=demo`: RAID の流れを最初から最後まで再生する（`&seek=14&hold` で途中の場面を止めて見られる）
- `?celebrate=1..5`: 指定した段階の当たり演出。`?tier=0..6`: 画面の色の段。`?finale=1..3`: 払い出しクライマックス
- `?replay&seek=12`: 録画したターンの12秒地点まで一気に早送りする（特定の演出だけ繰り返し確認したいとき用）
- `?setup`: 初回セットアップ（`web/js/setup.js`）を開いた状態で起動する。`?setup=2`・`?setup=3` で 2・3 番目のステップから。サーバーの「済んだ」の記録は変えない（「あとで」「はじめる」を押したときだけ変わる）

## 初回セットアップを自動で出す条件

- サーバーが起動したときに、データフォルダに `config.json` もセッション（`sessions/`・古い `workspaces/`）もなければ、設定に `setup: { state: "pending" }` を持つ（`server/settings.js`）。ページは起動時に `/api/config` の `setup` を見て開く。
- 「はじめる」で `done`、「あとで」で `later` になり（`PUT /api/settings` の `setup`）、もう自動では開かない。
- `CRUNCH_PROVIDER=mock`（テスト用のサーバー・デモ）では pending にしない。`CRUNCH_SETUP=on` でいつも開き、`off` で開かない。空のデータフォルダで画面を確かめるときは `CRUNCH_SETUP=on`（`scripts/lib/testserver.mjs` の `startServer` の `env`）か `?setup`。

## 作業中の指示を試す（本物のモデルなし）

モックと偽の CLI は、指示に `steer-wait` が入っていると、途中の指示を最大5秒待つ。届いたら次の一手で読み、`steered: <指示の文>` と答える。届かなければ `steered: none`。「今伝える」の画面と、仕組み（[architecture.md](architecture.md#作業中の指示a-預けb-steer)）の確認に使う。

- モック（`server/mock.js`）: 2ステップ目の始めに読む。待つ時間は `CRUNCH_MOCK_SPEED` に関係なく5秒。
- 偽の Claude Code（`scripts/fixtures/fake-claude.mjs`。`CRUNCH_CLAUDE_BIN`）: stdin の次の user の行を、次のツールの結果（Read）のあとに読む。`steer-wait` がないターンの途中に来た行は、そのターンの結果のあとに、別のターンとして答える（Claude Code と同じ）。
- 偽の Codex（`scripts/fixtures/fake-codex.mjs`。`CRUNCH_CODEX_BIN`）: `turn/steer` を受け取る。`expectedTurnId` が動いているターンと違えば、Codex と同じくエラーを返す。

「次に回す」は `steer-wait` がなくても試せる。モックのターンの途中で送ると、終わったあと次のターンとして始まる。

## 失敗するターンを作る（本物のモデルなし）

モックは、指示に `[mock-error:<文>]` が入っていると、その文をエラーにしてターンをすぐ失敗させる。診断情報（OPTIONS → DATA）の「最近のエラー」と、そこで伏せるもの（キー・メールアドレス・ホームフォルダ）の確認に使う（`scripts/lib/diagnostics-checks.mjs`）。

## 画面の言語を足す

- **画面の文字**: `web/js/locales/*.js` に日本語と英語を並べて持ち、`t('キー')` で表示する。言語を足すときは、各ファイルに辞書を1つ足す。

言語のチェックは `npm run i18n`、ドキュメントの相対リンクと `#anchor` のチェックは `npm run links`（[testing.md](testing.md)）。

## Rust モジュール（`shell/`・`desktop/`）

- `shell/`: 専用シェル `crunch-sh` と補助クレート群（`crunch-proc`・`crunch-guard`・`crunch-fs`・`crunch-img`・`crunch-sh`）。ビルドは `shell/` で `cargo build --release --locked`、単体テストは `cargo test --locked --workspace`、ビルド済みバイナリの取得は `node scripts/sh-release.mjs place`。`CRUNCH_SH=off` で従来の Node シェルへフォールバックする。
- `desktop/`: Windows 向け Tauri v2 デスクトップ版。`node scripts/desktop-stage.mjs` で公式 Node 22 LTS とランタイムを `desktop/staged/` に集め、`desktop/` で `cargo test --locked` や `cargo tauri build --bundles nsis` を実行する（[testing.md](testing.md)・[architecture.md](architecture.md)）。
