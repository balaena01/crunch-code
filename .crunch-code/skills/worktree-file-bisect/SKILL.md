---
name: worktree-file-bisect
description: 未コミットの変更があって検査（GameMaster の gm-checks など）が落ちるとき、どの変更ファイルが原因かを絞る。作業ツリーを作業場所にコピーし、疑わしいファイルを1つずつ（またはまとめて）HEAD 版に戻して同じ検査を流し、「戻したファイル → 終了コード・FAIL 件数・消えた FAIL・新しい FAIL」の表にする。コピー・git show・戻し・表づくりを毎回手で組まずに scripts/bisect.mjs を使う。リポジトリは読むだけで変えない。
metadata:
  crunch-icon: "🐛"
---

# 作業ツリーのコピーで変更ファイルを1つずつ戻し、落ちる原因を絞る

検査が落ちて、どの変更が原因か分からないときに使う。
1回だけ検査を流すなら run-tests スキルの gm-run.mjs を使う。このスキルは「どのファイルか」を絞るためのもの。

## やること

1. 作業場所（Crunch Code が伝える scratch フォルダ）を決める。以下 `$W` と書く。リポジトリの中は不可。
2. まず dry-run で、流す回と検査のコマンドを確かめる。何もコピーせず、何も流さない。
   ```
   node <このスキル>/scripts/bisect.mjs --work "$W/bisect" --each-changed --match "^server/" --dry-run
   ```
3. 本番を流す。既定の検査は、コピーの中の run-tests スキルの gm-run.mjs（`--mode server --no-restart`）。
   - 変更ファイルを1つずつ戻す: `--each-changed`（`--match <正規表現>` で絞る）
   - 決めたファイルを戻す: `--file server/sessions.js+server/harness/claude.js --file server/gm/host.js`（`+` でつないだものは一緒に戻す。`--file` を重ねると別の回になる）
   ```
   node <このスキル>/scripts/bisect.mjs --work "$W/bisect" --file server/sessions.js+server/harness/claude.js --file server/gm/host.js
   ```
   - 最初に、何も戻さないコピーで1回流す（baseline）。これと比べて、消えた FAIL と新しい FAIL を数える。
   - HEAD に無いファイル（新しいファイル）は、その回だけコピーから消す。
   - 各回のあと、戻したファイルは作業ツリーの版に戻す。次の回に持ち越さない。
4. 結果を読む。表は画面と `$W/bisect/bisect-<時刻>.md`（と `.json`）に出る。各回の出力は `$W/bisect/runs/<時刻>/<回>/output.txt`。
   - `SUSPECT (all FAIL gone)`: そのファイルを戻すと終了コード 0 で FAIL が全部消えた。原因の第一候補。
   - `ERROR (exit ...)`: 戻したせいで検査が途中で落ちた・時間切れになった（FAIL 行が 0 件でも SUSPECT にはしない）。
   - `PARTLY (some FAIL gone)`: 一部の FAIL だけ消えた。原因が複数ファイルにある。まとめて戻す回（`--file a+b`）を足して確かめる。
   - `new FAIL with HEAD`: 戻すと別の FAIL が出た。ほかの変更がそのファイルの変更に頼っている。`+` で一緒に戻す。
   - `no change`: そのファイルは関係しない。
5. 候補の差分を読んで直す: `git diff HEAD -- <path>`。直したあと、同じコマンドに `--reuse` を付けずにもう一度流し（作業ツリーを取り直す）、baseline の FAIL が 0 になるのを確かめる。

## 別の検査を使う

`--` のあとに検査のコマンドを書く。シェルは通さない。`{copy}` はコピーのパス、`{out}` はその回のログのフォルダに置き換わる。
例: リポジトリの scripts フォルダにある server-test.js を検査にするときは、`--` のあとに `node` と、`{copy}` から見たその js のパスを書く。
```
node <このスキル>/scripts/bisect.mjs --work "$W/bisect" --each-changed --match "^server/" -- node "{copy}/<リポジトリから見た検査の js のパス>"
```
FAIL の数え方: 出力の `checks N, PASS P, FAIL F`（gm-run.mjs の要約の形）があればその `F` を使い、無ければ `FAIL` で始まる行を数える。`{copy}` には `.git` フォルダが無いので、コピー内で `git` を直接読む検査には使わない。

## そのほかのオプション

- `--gm unit|server|all`: gm-run.mjs のモード。`--restart` で再起動の検査も入れる。
- `--reuse`: このスクリプトが前に作った `$W/bisect/copy` を使い回す（作業ツリーを変えていないときだけ）。
- `--no-baseline`: baseline の回を飛ばす。
- `--timeout <秒>`: 1回の上限（既定 900）。
- `--help`: 全部の説明。

## しないこと

- リポジトリのファイルを HEAD に戻して試さない（`git checkout -- <path>`、`git stash` など）。戻すのはコピーの中だけ。
- `--work` にリポジトリの中を指定しない（スクリプトも断る）。
- スクリプトが作っていないフォルダを `copy` として消さない。目印のファイル `.bisect-copy` が無いと、スクリプトは止まる。
- 検査は本物のモデルを呼ばないものだけを使う（gm-run.mjs は mock と偽の CLI で動く）。ポート 3939 は使わない。
