---
name: session-run-metrics
description: 保存済みのセッション（データフォルダの sessions/*.json および v2 の sessions/<id>/）から、ターンごとの時間・モデルへの要求の回数（ステップ）・道具の呼び出し（コマンド・編集・読む）・入力と出力のトークン・キャッシュ・いちばん大きい要求（文脈の山）・聞かれた承認・禁則事項の警告・コマンドが変えたファイル（files.changed）を Markdown の表にする。タイトルの印（[old] / [new] など）でまとめた平均の表も出す。読むだけで、指示や出力の文は出さない。決まりの文を変える前と後で、同じ仕事の速さとトークンを比べるとき（docs/internal/outcome-guard.md 10 章の測り）に使う。数えるスクリプトを毎回 scratch に書かずに scripts/metrics.mjs を使う。
metadata:
  crunch-icon: "📏"
---

# セッションの記録から、ターンごとの数を表にする

## 手順

1. 道具が正しく数えるかを先に確かめる（偽の記録を一時フォルダに作って数える）。

   ```
   node <このスキル>/scripts/metrics.mjs --selftest
   ```

   `selftest OK` が出ればよい。

2. 測りたいセッションを選んで表にする。

   ```
   node <このスキル>/scripts/metrics.mjs --since 3h --model haiku
   node <このスキル>/scripts/metrics.mjs --id <セッション id> --id <セッション id>
   node <このスキル>/scripts/metrics.mjs --title "swarm-test" --group "\[(old|new)\]"
   ```

   - `--dir PATH`: sessions フォルダ（既定は `CRUNCH_DATA_DIR/sessions`、無ければ `~/.crunch-code/sessions`）
   - `--since 2h` / `--since 2026-12-07T10:00`: その時より後に始まったターンだけ
   - `--model`・`--title`: セッションのモデル（`claude-code/haiku` など）とタイトルを正規表現で絞る
   - `--group`: タイトルから印を取り出す正規表現（かっこ 1 つ）。印ごとの平均の表を足す
   - `--last N`: セッションごとに新しいターン N 個だけ
   - `--titles`: タイトルも出す（既定は出さない）
   - `--json`: 数を JSON で出す（表の代わり）

3. 表を読む。
   - `time`: ターンの始まりから終わりまで
   - `steps`: モデルへの要求の回数
   - `tools (cmd/edit/read)`: 道具の呼び出しの数と、そのうちコマンド・編集・読む道具の数
   - `in` / `out` / `cache`: 入力・出力のトークンと、そのうちキャッシュに当たった数（記録の usage の合計）
   - `peak ctx`: いちばん大きい要求。Claude Code は CLI 自身の数（`usage.step`）。`~` が付くのは Crunch Code の見積もり（ハーネスの中の文脈は入らない）
   - `asked`: ユーザーに聞いた承認の数、`warn`: 禁則事項の警告の数
   - `files`: コマンドが変えたファイルの数（結果を見る守り）。`(n back)` は元に戻した数
   - まとめの表の `ok`: outcome が done / ok / success のターンの数

## 測りのときの決まり（docs/internal/outcome-guard.md 10 章）

- 同じ仕事を、決まりの文の前（[old]）と後（[new]）で、同じモデル・同じつまみで流す。タイトルに印を付けておくと `--group` でまとまる。
- 本物のモデルを呼ぶのは、ユーザーが OK したときだけ。このスキルは記録を読むだけで、モデルは呼ばない。

## やらないこと

- セッションファイルを書き換えない。消さない。
- 鍵のファイル（config.json など）を読まない。読むのは sessions フォルダだけ。
- 指示・出力・ファイルの中身を表に出さない。
- `server/index.js` や `server/sessions.js` を node で import しない。
