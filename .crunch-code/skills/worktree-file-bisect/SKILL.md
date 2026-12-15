---
name: worktree-file-bisect
description: 未コミットの変更で検査が落ちたとき、コピーのファイルを個別に HEAD 版へ戻して原因を絞る。単独テストで並行作業の影響を調べるときは、HEAD に対象の差分と並行差分を順に重ね、終了コード・PASS / FAIL 行・ヒットしたルールを比較する。
metadata:
  crunch-icon: "🐛"
---

# 未コミットの変更で検査結果が変わる箇所を絞る

リポジトリのルートで実行する。PowerShell で `$W = $env:CRUNCH_SCRATCH` とし、`$B` にこのスキルの `scripts/bisect.mjs` の絶対パスを入れる。作業場所がリポジトリの外にあることを確認する。

- 同じ単独テストで対象の差分と並行作業の影響を分けるときは、次の「差分を重ねる」を使う。
- 疑わしいファイルを探すときは「ファイルを戻す」を使う。
- 1回だけ検査するなら run-tests スキルの gm-run.mjs を使う。

## 差分を重ねる

1. 対象のパッチと、その上に当てる追加分だけのパッチを scratch に用意する。例の 168 と 169 は作業番号。変更が別ファイルに分かれているときは、パスを実際の変更に合わせて次のように作れる。
   ```powershell
   git diff --binary --no-ext-diff --output="$W/168.patch" HEAD -- server/gm/folder-guard.js
   git diff --binary --no-ext-diff --output="$W/169.patch" HEAD -- server/prohibit-match.js
   git apply --stat "$W/168.patch"
   git apply --stat "$W/169.patch"
   ```
   空のパッチ、対象外の変更、未追跡ファイルの漏れを確認する。同じファイルに両方の変更があるときは、作業ごとに分けたパッチを使う。2枚目に1枚目を含めない。
2. 単独テストを全層で固定する。例は scratch の `$W/one.mjs`。コピーを基準に読み込む。GM フォルダへの書き込み判定だけを呼び、実際の書き込みはしない。
   ```js
   import path from 'node:path';
   import { pathToFileURL } from 'node:url';
   const { gmFolderWrite } = await import(pathToFileURL(path.resolve('server/gm/folder-guard.js')));
   const target = path.join(process.env.CRUNCH_DATA_DIR, 'gamemaster', 'sample.md');
   const hit = gmFolderWrite({ kind: 'write', paths: [target] });
   console.log(hit ? 'PASS folder write' : 'FAIL folder write');
   if (hit) console.log('HIT builtin:gamemaster');
   else process.exitCode = 1;
   ```
   この例の HIT は関数の判定に対応するルール名。複数のルールを試すときは実際に返った ID ごとに `HIT <id>` を出す。出力には固定のテスト名とルール ID だけを使う。秘密情報や個人のパスを出さない。
3. 順番を確認してから実行する。dry-run はパッチの中身を検査しない。
   ```powershell
   node "$B" --work "$W/layers" --layer "$W/168.patch" --layer "$W/169.patch" --dry-run -- node "$W/one.mjs"
   node "$B" --work "$W/layers" --layer "$W/168.patch" --layer "$W/169.patch" -- node "$W/one.mjs"
   ```
   各回は同じ HEAD を `git archive` と `tar` で新しく展開する。順に HEAD のみ、168 のみ、168 と 169 を適用する。各回の `CRUNCH_DATA_DIR` は別。テストの前提データは毎回同じ手順で作る。コピーに .git や未追跡の依存ファイルはない。パッチ適用で止まったら順番と元の版を確認する。
4. `$W/layers/bisect-<時刻>.md` と .json に終了コード、PASS / FAIL 行、HIT が出る。直前から変わった `CHANGED` の層と変化を報告する。例「168 まで PASS。169 を追加すると FAIL。builtin:gamemaster のヒットが消えた」。169 単独の影響は未確認と添える。
5. `ERROR` は起動失敗、時間切れ、結果行なしなど。`unknown` は直前と比較できない。HEAD から失敗している場合も `$W/layers/runs/<時刻>/<回>/output.txt` とテストの入力を先に確認する。準備を直したら全層を再実行する。

## ファイルを戻す

1. 作業場所（Crunch Code が伝える scratch フォルダ）を決める。以下 `$W` と書く。リポジトリの中は不可。
2. まず dry-run で、流す回と検査のコマンドを確かめる。何もコピーせず、何も流さない。
   ```
   node "$B" --work "$W/bisect" --each-changed --match "^server/" --dry-run
   ```
3. 本番を流す。既定の検査は、コピーの中の run-tests スキルの gm-run.mjs（`--mode server --no-restart`）。
   - 変更ファイルを1つずつ戻す: `--each-changed`（`--match <正規表現>` で絞る）
   - 決めたファイルを戻す: `--file server/sessions.js+server/harness/claude.js --file server/gm/host.js`（`+` でつないだものは一緒に戻す。`--file` を重ねると別の回になる）
   ```
   node "$B" --work "$W/bisect" --file server/sessions.js+server/harness/claude.js --file server/gm/host.js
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
例えば、コピー内の `server/gm/folder-guard.js` の構文を調べるには、次のように実行する。構文エラーは終了コードと `output.txt` で確認する。
```
node "$B" --work "$W/bisect" --file server/gm/folder-guard.js -- node --check "{copy}/server/gm/folder-guard.js"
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
