---
name: skill-guard-probe
description: ホームのスキルを守る判定（server/skills/guard.js の skillsHomeWrite）に、読むだけのコマンドの表と書くコマンドの表を通し、誤検知（読むだけなのに止める）と見逃し（書くのに通す）を件数で出す。判定や prohibit-match.js の commandWrites を直す前と後に使う。検査のスクリプトを毎回自分で書かずに scripts/guard-probe.mjs を使う。
metadata:
  crunch-icon: "🛡"
---

# スキルの書き込み判定を表で検査する

`scripts/guard-probe.mjs` は、一時フォルダ（名前は `.crunch-code`）を作って `CRUNCH_DATA_DIR` をそこに向けてから `server/skills/guard.js` を読み込む。本物のデータフォルダは読まない。終わると一時フォルダを消す。

組み込みの表は3つ。

- 読むだけ（24件）: `ls`、`cat`、`realpath`、スクリプトの実行、`node -e` で読むだけ、`S=$(…)` に入れて実行、など。2026-12-03 にセッションを止めた5つのコマンド（リポジトリの中の `.crunch-code/skills` のスクリプト、スキルへの入口 `skill-links` のスクリプトを変数で流すもの）も入っている。
- 書く（36件）: `rm -rf`、`mv`、`cp … skills/`、`>`、`sed -i`、`node -e` / `python -c` で書く、`xargs`、`$c` に入れたコマンド、heredoc、`%S%`、ファイルの書き込み（`kind: "write"`）など。リポジトリから `../`、`cd ..`、`cd "$X"`、Git Bash の `/c/…` でホームのフォルダに書くものも入っている。
- わざと止める（1件）: 読むだけだが、判定がわざと止める形（相対パスを変数に入れて使う `S=.crunch-code/skills/…`）。`KEPT` として出し、件数には入れない。

リポジトリの代わりに、データフォルダの隣の `{BASE}/repo` を `cwd` にしたケースがある。そこにも `.crunch-code/skills` がある形で、ホームのフォルダとは別のフォルダ。

## 手順

1. 直す前の結果を保存する。保存先は作業場所（scratch）にする。リポジトリの中に置かない。

   ```
   node scripts/guard-probe.mjs --repo <リポジトリ> --save <scratch>/before.json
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
   node scripts/guard-probe.mjs --repo <リポジトリ> [--table <file>] --compare <scratch>/before.json
   ```

   `before: FALSE HITS … MISSES …` と、判定の変わったケース（`[read] write -> read: …`）が出る。直したケース以外が変わっていたら、ほかの判定を変えてしまっている。

4. 外れが 0 になったら、表に足したケースのうち大事なものを、リポジトリのサーバーのテスト（スキルの検査をしているファイル `skills-checks.mjs`）に移すか、移すかどうかをユーザーに聞く。最後に run-tests スキルの手順で、サーバーのテストを流して確かめる。

## しないこと

- `CRUNCH_DATA_DIR` を付けずに `server/skills/guard.js` を自分で import しない。本物の `~/.crunch-code` を指す。
- `server/index.js` を import しない。
- 表のファイルや結果の JSON をリポジトリの中に作らない。
- 表に本物のユーザー名入りのパスを書かない。`{D}` を使う。
