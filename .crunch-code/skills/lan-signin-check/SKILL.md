---
name: lan-signin-check
description: LAN に開いたときのサインイン（server/signin.js、トークン・クッキー・QR コード）を、テスト用のサーバーだけで一度に確かめる。リポジトリの scripts フォルダの lib にある signin-checks.mjs の検査（ループバック・Tailscale のヘッダー・直接の LAN の許可と拒否）を表にし、LAN 向けのテストサーバーを立てて /signin と OPTIONS → DATA のサインイン欄をスマホとデスクトップで撮り、ヘッドレスのブラウザで QR コードの URL からのサインインを流して、最後にそのサーバーを止める。server/signin.js・サインインの画面・OPTIONS のサインイン欄を変えたあとに使う。サーバーの起動・ready の待ち・撮影・QR の流れを毎回手で組まずに scripts/lan-signin.mjs を使う。
metadata:
  crunch-icon: "🔑"
---

# LAN のサインインを確かめる

`scripts/lan-signin.mjs` が 3 つの段を順に流し、1 行ずつ `PASS` / `FAIL` を出す。最後の行は `summary: <n> passed, <m> failed`。

- **checks**: リポジトリの scripts フォルダの lib にある `signin-checks.mjs`（サインインの検査）を、一時の `CRUNCH_DATA_DIR` で別のプロセスとして流す。リクエストの出どころ（この PC・Tailscale・LAN）、トークンとクッキー、間違えたあとの待ち、トークンの作り直し、知らない Host の拒否。
- **shots**: LAN 向けのテストサーバー（`HOST=0.0.0.0`、`CRUNCH_ALLOWED_HOSTS=<LAN のアドレス>:<ポート>`）を立て、`npm run shot` の `--attach` で `/signin?preview` と `?options=data`（トークンと QR コードを表示した状態）を、スマホ（390×844）とデスクトップ（1440×900）で撮る。
- **qr**: 同じサーバーに LAN のアドレスからブラウザで入る。違うトークンは /signin に残る、QR のトークンでアプリが開く、アドレスにトークンが残らない、クッキーがページから読めない、再読み込みでもサインインしたまま、トークンを作り直すと /signin に戻る、新しいトークンの QR でもう一度入れる。

サーバーは自分で起動したときのプロセス ID で止め、データフォルダも消す。ポート 3939 は受け付けない。モデルは呼ばない。トークンは出力に出さない。

## 手順

1. 何を流すか確かめる（何も起動しない）:
   ```
   node <このスキル>/scripts/lan-signin.mjs --repo <リポジトリ> --dry-run
   ```
2. 全部を流す。撮った PNG は作業場所（scratch）に置く:
   ```
   node <このスキル>/scripts/lan-signin.mjs --repo <リポジトリ> --out <scratch>/shots
   ```
   - 時間は 2〜4 分。シェルのタイムアウトは 400 秒ほどにする。
   - ポートが使われているときは `--port 3983` などにする。
   - 1 つの段だけ流すときは `--only checks`、`--only shots,qr`。英語の画面は `--lang en`。
3. 結果を読む。
   - `summary: ... 0 failed` で終了コード 0 なら全部通った。
   - `FAIL` の行は、`|` のあとに理由が出る。checks の FAIL は、リポジトリの `signin-checks.mjs`（scripts フォルダの lib）で同じ文の検査を読む。
   - `== shots / qr skipped: this PC has no LAN address` は、この PC に LAN の IPv4 アドレスが無いということ。失敗ではないが、shots と qr は確かめていない、と報告する。
4. 撮った 4 枚（`signin-phone.png`・`signin-desk.png`・`options-signin-phone.png`・`options-signin-desk.png`）を Read で開いて見る。
   - /signin: トークンの入力欄が切れずに見える。スマホで横にはみ出していない。
   - OPTIONS → DATA: 「LAN に開いています」の行、トークン、QR コードと LAN の URL が出ている。
5. サーバーのテスト全体でも通すときは、リポジトリの scripts フォルダにある `server-test.js` を、リポジトリから node で別に流す（サインインの検査はその中の一部）。ログは scratch に置く。

## してはいけないこと

- ポート 3939 の本番サーバーを使わない・止めない。
- コマンド行の文字でプロセスを探して止めない。このスクリプトが止めるのは、自分で起動したサーバーだけ。途中で止めたいときは Ctrl+C（サーバーも止まる）。
- `server/index.js` を node で直接 import しない（このスキルのスクリプトは、リポジトリの scripts フォルダの lib にある `testserver.mjs` で、サーバーを別のプロセスとして起動する）。
- 撮った画像には、テスト用のトークン・一時フォルダのパス（ユーザー名を含む）・LAN のアドレスが写る。そのまま公開しない。README などに使うときは切り取る。
- 一時ファイルをリポジトリの中に作らない。`--out` は scratch を指す。
