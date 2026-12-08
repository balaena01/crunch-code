---
name: shared-let-setter-move
description: 大きい JS ファイル（web/js/main.js など）を分ける段で、複数の節が代入する共有のトップレベル let を状態のモジュール（例 web/js/app-state.js）へ移し、変数ごとに setter（setX）を作り、元のファイルの代入（x = …、x += …、x++）を setter の呼び出しに直し、import を足す。読むだけの参照はそのまま。関数の中で同じ名前を宣言し直した変数・引数、プロパティ、文字列やコメントの中は書き換えない。宣言・代入・setter 呼び出しの数を前後で数え、両方の結果に node --check をかける。宣言の移動と代入の書き換えを毎回使い捨てのスクリプトで組まずに scripts/let-setter-move.mjs を使う。既定は差分だけ出す（dry run）。
metadata:
  crunch-icon: "🔨"
---

# 共有の let を別モジュールに移し、代入を setter に直す

import した `let` は読めるが、代入できない（代入した行が動いたときに TypeError）。
そこで、共有の let は状態のモジュールに `export let` で置き、代入は `setX(v)` を通す。
この書き換えを scripts/let-setter-move.mjs が行う。

## 手順

1. 移す let を決める。big-js-split-scan スキルのスキャン（そのスキルの split-scan.mjs、`--only lets`）で `lets` の表を出し、`SHARED` の印の名前を集める。

2. dry run で計画を見る。何も書かない:
   ```
   node <このスキル>/scripts/let-setter-move.mjs web/js/main.js focusId,turn,busy --to web/js/app-state.js
   ```
   出るもの:
   - 名前ごとの表: 宣言の行、代入（writes）の数、読む（reads）数、setter の名前
   - `CONFLICT`: setter の名前（例 `setBusy`）が元のファイルかモジュールにもうある。`--setter busy=setBusyState` で別の名前にする。CONFLICT がある間は終了コード 2 で、何も書かない
   - `WARN`: 手で見る所。宣言の上のコメント行は元のファイルに残る。`x = …` や `x++` の値を式の中で使っている所（setter は undefined を返す）。代入の中の代入
   - `edits`: 消す宣言（`-`）、書き換える代入（`~ L行: 前 → 後`）、足す import（`+`）
   - `check after`: 書き換えたあとの数。元のファイルの `let` 0、モジュールの `export let` 1、setter の定義 1、残った代入 0、setter の呼び出し = 代入の数。全部 `OK` で、`OK syntax` が出ること

3. 結果のファイルを作業場所（scratch）に出して読む。リポジトリは変わらない:
   ```
   node <このスキル>/scripts/let-setter-move.mjs web/js/main.js focusId,turn,busy --to web/js/app-state.js --setter busy=setBusyState --out <scratch>/let-move
   git diff --no-index web/js/main.js <scratch>/let-move/main.js
   ```

4. よければ書き込む。`check after` に FAIL があると書かない:
   ```
   node <このスキル>/scripts/let-setter-move.mjs web/js/main.js focusId,turn,busy --to web/js/app-state.js --setter busy=setBusyState --write
   ```
   - モジュールが無ければ作る。あれば、最後の `export let` の後ろに宣言を、ファイルの最後に setter を足す。
   - import のパスは元のファイルからの相対パス（`./app-state.js`）。違う書き方にそろえるときは `--from ./app-state.js`。同じパスの import の行がもうあれば、その行に名前を足す。

5. 手で直す:
   - `WARN` の行を1つずつ見る。
   - 宣言の上にあったコメントを、モジュールへ移すか書き直す。モジュールの先頭のコメントを書く（コードとコメントは英語）。
   - 宣言を消した所に空行が2つ続くことがある。消す。
   - 元のファイルにもう setter と同じ名前の関数がある場合（例 `setBusy(on)` が画面も塗る）、その関数の中の代入が新しい setter（`setBusyState`）を呼ぶか確かめる。

6. 検査を流す。どれもリポジトリの scripts フォルダにあるスクリプトで、このスキルのファイルではない:
   - 構文: リポジトリの check.js を流す。
   - 分けたあとの名前と import: リポジトリの split-check.mjs に `web/js/main.js --into web/js/app-state.js` を渡す。その 7 は「import した名前に代入している所」を出す。0 であること。
   - 画面のファイルなら、リポジトリの simulate.js に `--coverage` を付けて流す。
   - 段の終わりの表は split-range-compare スキルの stage-check.mjs で作る。

## 注意

- 正規表現と括弧の深さで読んでいる。構文解析ではない。分割代入（`[a, b] = …`、`({ a } = …)`）と `for (x of …)` の代入は書き換えない。split-check の 7 で見つける。
- `let a, b;` のように1つの let に複数の名前があると移さない（WARN）。先に手で分ける。
- `x ||= e` は `setX(x || e)` になり、いつも setter を呼ぶ（WARN が出る）。
- 書き換えるのは元のファイルだけ。ほかのファイルがその let を使うなら、そのファイルの import も直す。
- ログと `--out` の出力は作業場所に置く。リポジトリの中に一時ファイルを作らない。
