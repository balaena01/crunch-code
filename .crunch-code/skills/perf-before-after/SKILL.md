---
name: perf-before-after
description: 画面の重さや、セッションに入るときの速さ・通信量（join 系）を、変更の前と後で続けて測って比べる。表示・読み込み・サーバーの送る量を変える前に使う。最後のコミットのコピーを作業場所に作り、リポジトリの perf.mjs を --base 付きで流し、全部の数字を「前 → 後」で並べる。
metadata:
  crunch-icon: "⏱️"
---

# 変更の前と後を測って比べる

先に「前」を測れる形にしてから直す。数字は PC の混み具合で動くので、前と後は1回の実行で続けて測る。別々の日に測った数字は比べない。

コマンドは、リポジトリのフォルダで流す。この skill の `scripts/` は、この skill のファイル。リポジトリの計測スクリプト（perf.mjs）は `scripts/measure.mjs` が呼ぶ。

## 手順

1. **直す前に**、最後のコミットのコピーを作業場所に作る（`server/`、`web/`、リポジトリの scripts フォルダ、`package.json`。リポジトリは変わらない）。

   ```sh
   node <この skill>/scripts/make-before.mjs --out <作業場所>/before
   ```

   - `--rev <コミット>` で別のコミットを使える。既定は `HEAD`（まだコミットしていない変更が入らない版）。
   - 空でないフォルダ、リポジトリの中のフォルダは断る。

2. 直す。

3. 前と後を続けて測る。終わると、全部の数字を「前 → 後」で並べる。ポートは 3943 から 3946 など、空いているもの。**3939 は使わない**（毎日使っているサーバー。断る）。

   ```sh
   node <この skill>/scripts/measure.mjs --before <作業場所>/before --out <作業場所>/perf1 --port 3946 --only join-desk,join-phone-slow,join-desk-net --repeats 3
   ```

   - `--only`: 変えた場所に合う画面だけ。セッションに入る速さ・通信量なら `join`（5つ全部）か、その一部。何も起きていない画面なら `idle`。画面の一覧は `docs/testing.md` の「画面の重さ」。
   - 1回目の試しは `--repeats 1` で短くしてよい。結論を出すときは 3 以上。
   - 出力は長い。最後の「every number, before → after」から下を見る。
   - `--dry-run` で、流すコマンドだけを表示する。

4. 結果を見直すときは、比べるところだけを出す。

   ```sh
   node <この skill>/scripts/compare.mjs <作業場所>/perf1 --only join-desk,join-desk-net
   ```

   見る数字（join 系）:
   - `liveFrame`: 切り替えてから最新の状態が画面に出るまで（ms）。主な目安。
   - `sessionLoaded`、`userFrame`、`streamFirst`: その途中の時刻（ms）。
   - `sessionKB`、`liveKB`: セッションの JSON と、追いつくまでのイベントの大きさ（KB）。
   - `wireKB`: 遅い回線（`-net`、`-slow`）で、サーバーが実際に送ったバイト数（gzip 後）。通信量はこれで判断する。
   - `longMs`、`layouts`: 長いタスクの合計と、レイアウトの回数。
   - `check`: `{ phase, newestRow, gap, nodes }` のオブジェクト。最新のツールの行と TOOL の表示が画面に出ていたか。`newestRow` が `true` から `false` になったら、速くなっていても失敗。

5. 構文の確認を流す。

   ```sh
   npm run check
   ```

   ほかのテストは `run-tests` の skill で選ぶ。

6. 報告に、測った画面、`--repeats`、主な数字の「前 → 後」を書く。差が数 % なら「変わらない」と書く（ゆれの範囲）。

## しないこと

- ポート 3939 のサーバーを測らない・止めない。
- `server/index.js` を node で直接 import しない。サーバーは perf.mjs が自分で立て、自分で止める（起動したときのプロセス ID で）。
- ブラウザ側で受信量や gzip を測らない。この PC では、ブラウザに見えるローカルの通信は gzip が外された形で届く。通信量は `-net` の画面の `wireKB` で見る。どうしてもブラウザ側を見るときは、リポジトリの CDP の部品（scripts フォルダの中の lib フォルダの cdp.mjs）を使う小さなスクリプトを作業場所に書く。
- コピー（before）や結果を、リポジトリの中に作らない。作業場所に置く。
- 本物のモデルを呼ばない。perf.mjs はリポジトリの偽の CLI（scripts フォルダの fixtures）を使う。
