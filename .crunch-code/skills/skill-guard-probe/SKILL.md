---
name: skill-guard-probe
description: 禁則の誤検知や見逃しを調べるとき、通常名と Windows の 8.3 短縮名を組み合わせた合成パスで HEAD と作業ツリーの警告理由を比べ、高リスク確認を別に表示する。スキルへの読み書きの表、記録された警告、別リポジトリでの git の禁則も検査できる。
metadata:
  crunch-icon: "🛡"
---

# 禁則の警告を比べる

リポジトリのルートで実行する。`<このスキル>` はこのファイルのあるフォルダに置き換える。作業場所には `CRUNCH_SCRATCH` を使う。

## 通常名と短縮名で HEAD と作業ツリーを比べる

1. Windows で `server/approvals.js`、`server/tools.js`、`server/keyfiles.js`、`server/data-root.js`、スキルの判定を直す前後に実行する。

   ```
   node <このスキル>/scripts/compare.mjs
   node <このスキル>/scripts/compare.mjs --diff
   ```

2. `8.3 root: verified` を確認する。スクリプトは HEAD の判定と依存ファイルを scratch に取り出す。空のフォルダの通常名と短縮名を交互にデータルートに設定し、各回で両版に同じ文字列を渡す。`unavailable` の場合、短縮形は別フォルダとして試す。同じフォルダの別名の検査は未確認と報告する。
3. 行は「設定したルート / 指定先 / ファイル / 操作」の順。`outside` は別の場所、`normal` は保護対象の通常名、`short` は短縮形、`plain` は無関係な名前、`skill` はスキル内の例。ファイルは作らない。合成コマンドは判定だけに渡し、実行しない。本物の鍵やパスを入力しない。
4. `CHANGES` で警告の有無と理由が変わった行を見る。`--diff` は全件表を省く。`pass` は警告なし、`builtin:keys` と `builtin:skills` は該当した禁則、`unplaced` は書き込み先が不明な判定。警告が消えた `LOST` と想定外の `WRONG` は個別に調べる。理由だけ変わった行も確認する。
5. `RISK` は全件を別に残す。`high` が残っても禁則の警告が消えた分は別に報告する。`FAILED` は想定外の警告有無と高リスクからの低下の合計。`LOST` または `FAILED` があれば終了コード 1、実行エラーは 2。比較用のコピーは終了時に消える。

## スキルの書き込み判定を表で検査する

`scripts/guard-probe.mjs` は、一時フォルダ（名前は `.crunch-code`）を作って `CRUNCH_DATA_DIR` をそこに向けてから `server/skills/guard.js` を読み込む。本物のデータフォルダは読まない。終わると一時フォルダを消す。

組み込みの表は3つ。

- 読むだけ（31件）: `ls`、`cat`、`realpath`、スクリプトの実行、`node -e` で読むだけ、`S=$(…)` に入れて実行、など。2026-12-03 にセッションを止めた5つのコマンド（リポジトリの中の `.crunch-code/skills` のスクリプト、スキルへの入口 `skill-links` のスクリプトを変数で流すもの）、2026-12-04 の PowerShell / 相対パス変数、文単位テイントで汚染されていない `$OUT` を使うケースも入っている。
- 書く（44件）: `rm -rf`、`mv`、`cp … skills/`、`>`、`sed -i`、`node -e` / `python -c` で書く、`xargs`、`$c` に入れたコマンド、heredoc、`%S%`、ファイルの書き込み（`kind: "write"`）など。リポジトリから `../`、`cd ..`、`cd "$X"`、Git Bash の `/c/…` でホームのフォルダに書くものも入っている。
- わざと止める（現在 0 件）: 読むだけだが判定がわざと止めるケース用。`KEPT` として出し、件数には入れない。

リポジトリの代わりに、データフォルダの隣の `{BASE}/repo` を `cwd` にしたケースがある。そこにも `.crunch-code/skills` がある形で、ホームのフォルダとは別のフォルダ。

### 手順

1. 直す前の結果を保存する。保存先は作業場所（scratch）にする。リポジトリの中に置かない。

   ```
   node <このスキル>/scripts/guard-probe.mjs --repo <リポジトリ> --save <scratch>/before.json
   ```

   出力の最後の行が `FALSE HITS: n  MISSES: m`。終了コードは、全部正しければ 0、外れがあれば 1。

2. 調べたいコマンドがあれば、表のファイルを作業場所に書く。

   ```json
   { "read":  ["S=$(ls -d {D}/skills/x); node \"$S\"",
               { "kind": "command", "command": "node .crunch-code/skills/x/a.mjs --out \"$T\"",
                 "dialect": "posix", "cwd": "{BASE}/repo" }],
     "write": ["tee {D}/skills/x/SKILL.md < a.md",
               { "kind": "write", "paths": ["{D}/skills/x/a"] }],
     "kept":  [] }
   ```

   - `{D}` はデータフォルダ（`/` 区切り）、`{W}` は `\` 区切り、`{G}` は Git Bash の書き方（`/c/Users/…`。Windows 以外では `{D}` と同じ）、`{BASE}` はその親。
   - 文字列はコマンド（`kind: "command"`、`dialect: "both"`、`cwd` は `{BASE}`）。オブジェクトはそのまま op として渡す。リポジトリから流すコマンドは `"cwd": "{BASE}/repo"` にする。
   - `--table <file>` で組み込みの表に足す。新しいケースだけ見たいときは `--only-table` も付ける。

3. 判定を直したら、同じ表で流して比べる。

   ```
   node <このスキル>/scripts/guard-probe.mjs --repo <リポジトリ> [--table <file>] --compare <scratch>/before.json
   ```

   `before: FALSE HITS … MISSES …` と、判定の変わったケース（`[read] write -> read: …`）が出る。直したケース以外が変わっていたら、ほかの判定を変えてしまっている。

4. 外れが 0 になったら、大事なケースをリポジトリのテストに移すか、ユーザーに聞く。リポジトリの `scripts` フォルダの `lib` に、スキルの検査用の `skills-checks.mjs` と警告の記録用の `warnings-corpus.json` がある。最後に run-tests スキルの手順でサーバーのテストを流す。

## 実際の警告で確かめる

「読むだけなのに警告が出た」と言われたときや、判定を直したあとに使う。警告は `scripts/replay-warnings.mjs collect` で集める。以下の `warnings-corpus.json` と `warnings-checks.mjs` はリポジトリの `scripts` フォルダの `lib` にある。

作業場所（scratch）を `$S` とする。リポジトリの中に何も作らない。

1. セッションの記録（`sessions/` を `readSession` で v1 / v2 の両方とも読む）から警告を集める。`--since` でその日から後だけにする。

   ```
   node <このスキル>/scripts/replay-warnings.mjs collect --since 2026-12-04 --out $S/warnings.json
   ```

   警告ごとに `n`（番号）、`session`、`harness`、`workspace`、`answer`、`op`（判定に渡す形）が入る。`answer` はユーザーの答え（`once`・`stopped`・`fixed`・`none`）。
   - 既定ではホームのスキルの禁則（`builtin:skills`）の警告だけ。ほかの禁則も見るときは `--item all`。
   - `op.dialect` はハーネスとコマンドの形（`pwsh`・`posix`・`both`・`cmd`）で決まる。

2. 新しい誤検知・見逃しを見つけたら、本物のパスを `<repo>`・`<home>`・`<data>`・`<temp>` に置き換えて `warnings-corpus.json` に足す（手順は `docs/rules.md` の「Recorded warnings」）。

3. 公式のコーパス検査を流す（`warnings-checks.mjs` の `runCorpus` を呼ぶ）。

   ```
   node <このスキル>/scripts/replay-warnings.mjs judge --repo . --which all
   ```

   - `--which` は `all`（既定）・`skills`・`rules` から選べる。別のコーパス JSON を試すときは `--corpus $S/test-corpus.json`。
   - 終了コードは、想定と外れた件（`failed`）が 0 なら 0、1 件以上あれば 1。
   - 最後のコミットのコピーが必要なとき（下の `git-repo-probe.mjs` での前後比較など）は `head-copy` を使う:
     ```
     node <このスキル>/scripts/replay-warnings.mjs head-copy --repo . --out $S/head
     ```

## git の禁則を一時リポジトリで確かめる

フォルダの git の禁則（「コミットとプッシュは頼まれたときだけ」「git add -A は使わない」）は、そのフォルダのリポジトリにだけ効く。別のリポジトリへの git（作業場所での `git init`、`git -C <別の場所>`）は止めず、本体・その worktree・同じ origin の clone からの push は止める。この判定（`server/prohibit-match.js` の `matchOperation` と `otherRepo`）を直す前と後に使う。

`scripts/git-repo-probe.mjs` は、OS の一時フォルダに本物の git で次を作り、表のコマンドを照合して、最後に一時フォルダを消す。コマンドは照合するだけで、実行しない。git は引数の配列で動かし、シェルを通さない。

- `{MAIN}`: 本体（コミット1つ、origin あり）。判定の root
- `{OTHER}`: 別のリポジトリ
- `{WT}`: `{MAIN}` の worktree
- `{CLONE}`: `{MAIN}` と同じ origin の clone
- `{ORIGIN}`: bare の origin、`{NEW}`: まだ無いフォルダ、`{TMP}`: 一時フォルダ

組み込みの表は 19 件（止めない 8 件、止める 11 件）。禁則項目は、既定では commit・push と git add -A の2つ。

作業場所（scratch）を `$S` とする。

1. 直す前の結果を保存する。

   ```
   node <このスキル>/scripts/git-repo-probe.mjs --repo . --save $S/git-before.json
   ```

   各行が `ok` か `WRONG` で、最後の行が `WRONG: n / 19`。終了コードは、全部が想定どおりなら 0、外れがあれば 1。
   リポジトリの本当の禁則で試すときは `--items .crunch-code/prohibitions.json` を付ける（コマンドの形がある項目だけ使う）。

2. 調べたいコマンドがあれば、ケースファイルを作業場所に書く。

   ```json
   [
     { "command": "git -C {CLONE} push", "cwd": "{TMP}", "want": "hit" },
     { "command": "git commit -m x", "cwd": "{OTHER}", "dialect": "both", "want": "pass" }
   ]
   ```

   - `dialect` の既定は `posix`。`item` を省くと、コマンドの git のサブコマンド（commit・push・add）を形に持つ項目を使う。
   - `--cases <file>` で組み込みの表に足す。新しい行だけ見るときは `--only-cases` も付ける。

3. 直したら、同じ表で流して比べる。

   ```
   node <このスキル>/scripts/git-repo-probe.mjs --repo . [--cases $S/cases.json] --compare $S/git-before.json
   ```

   `before: WRONG n` と、判定の変わった行（`pass -> hit (want pass): …`）が出る。直した行以外が変わっていたら、ほかの判定を変えてしまっている。

4. 最後のコミットと比べるときは、`replay-warnings.mjs head-copy` で作ったコピーを `--repo $S/head` に渡す。
5. 外れが 0 になったら、足した行のうち大事なものを、リポジトリのルールのテスト（リポジトリの scripts フォルダの lib にある `rules-checks.mjs` の git の節）に移すか、ユーザーに聞く。

一時フォルダを残して中を見たいときは `--keep`（パスが出る）。見終わったら自分で消す。

## しないこと

- git-repo-probe.mjs の表のコマンドを、本当のリポジトリで実行しない。照合するだけのもの。

- warnings.json・cases.json・結果の JSON には本物のパスとユーザー名が入る。作業場所の外（リポジトリ、表のファイル、サーバーのテスト）に、そのまま写さない。表に移すときは `{D}` に書き換える。

- `CRUNCH_DATA_DIR` を付けずに `server/skills/guard.js` を自分で import しない。本物の `~/.crunch-code` を指す。
- `server/index.js` を import しない。
- 表のファイルや結果の JSON をリポジトリの中に作らない。
- 表に本物のユーザー名入りのパスを書かない。`{D}` を使う。
