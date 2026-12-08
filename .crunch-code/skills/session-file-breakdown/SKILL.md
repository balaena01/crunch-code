---
name: session-file-breakdown
description: セッションファイル（データフォルダの sessions/*.json および v2 の sessions/<id>/）を大きい順に選び、ターン数・イベント数と、どのイベントの種類がバイトを使っているかを、全体とセッションを開いたときに送る新しいターン（lean）の両方で表にする。読むだけで、中身の文は出さない。セッションの切り替え・読み込みが遅いとき、送る量を減らす変更の前に、どこが重いかを数えたいときに使う。調べるスクリプトを毎回 scratch に書かずに scripts/breakdown.mjs を使う。
metadata:
  crunch-icon: "🗄"
---

# セッションファイルの大きさと内訳

## 手順

1. リポジトリのフォルダから流す（`web/js/main.js` の `HISTORY_PAGE` を読んで、開いたときのターン数に使うため）。

   ```
   node <このスキル>/scripts/breakdown.mjs --top 5
   ```

   - `--top N`: 大きい順に何件見るか（既定 5）
   - `--last N`: 開いたときに送る新しいターンの数（既定は `HISTORY_PAGE`。読めないときは 3）
   - `--id ID`: 1つのセッションだけ
   - `--dir PATH`: sessions フォルダ（既定は `CRUNCH_DATA_DIR/sessions`、無ければ `~/.crunch-code/sessions`）

2. 出力を読む。1件ごとに次が出る。
   - ファイルの大きさ、kind、ターン数、イベント数
   - `turns` の大きさと、`turns` の外で 20KB を超えるキー（例 `messages`）
   - ファイル全体の、イベントの種類ごとの件数とバイト数（上位 8）
   - 新しいターンを lean にしたときの大きさ、イベント数、ターンごとのイベント数、種類ごとのバイト数

3. 重い所を見つける。
   - 全体で大きくても、lean で小さければ、開くときの遅さの原因ではない。
   - lean で大きい種類（例 `tool.call` の args）が、送る量を減らす候補。
   - lean の規則の本物は `server/sessions.js` の `leanEvents`。このスクリプトは、ツールの出力を 200 字超で空にし、決まった承認の preview / diff / change と `files.changed` の `diff` を外すところまで真似る。引数の切り詰め（`LEAN_ARG`）は真似ないので、`tool.call` は実際より大きく出る。

4. 返すのは大きさの表だけにする。セッションの文（指示、出力、ファイル名）は出さない。

## やらないこと

- セッションファイルを書き換えない。消さない。スクリプトは読むだけ。
- `server/index.js` や `server/sessions.js` を node で import して数えない（サーバーの起動処理がデータフォルダに対して走る）。
- 速さや通信量を変更の前後で比べるときは、このスキルではなく perf-before-after を使う。
