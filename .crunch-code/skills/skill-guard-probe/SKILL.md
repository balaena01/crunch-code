---
name: skill-guard-probe
description: ホームのスキルを守る判定（server/skills/guard.js の skillsHomeWrite）に、読むだけのコマンドの表と書くコマンドの表を通し、誤検知（読むだけなのに止める）と見逃し（書くのに通す）を件数で出す。セッションに実際に出た禁則の警告を集め、最後のコミットと作業ツリーで判定し直して「前 → 後」で比べることもできる。判定や prohibit-match.js の commandWrites を直す前と後、「読むだけなのに警告が出た」と言われたときに使う。検査のスクリプトを毎回自分で書かずに scripts/guard-probe.mjs（表）と scripts/replay-warnings.mjs（実際の警告）を使う。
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

## 実際の警告で確かめる

ユーザーが「読むだけなのに警告が出た」と言ったときや、判定を直したあとに使う。表のケースだけでは、実際に止まったコマンドの形（PowerShell、長い `&&` のつながり、heredoc など）を全部は再現できない。`scripts/replay-warnings.mjs` は、セッションのログ（データフォルダの `sessions/*.json` だけ）から警告を集め、2つのコピーのリポジトリで判定し直す。判定は子プロセスで、使い捨てのデータフォルダを `CRUNCH_DATA_DIR` にして行う。警告の中のホームフォルダのパス（`C:\Users\…`、`C:/Users/…`、`/c/Users/…`）は、その使い捨てのフォルダに置き換えてから判定する。

作業場所（scratch）を `$S` とする。リポジトリの中に何も作らない。

1. 警告を集める。`--since` でその日から後だけにする。

   ```
   node scripts/replay-warnings.mjs collect --since 2026-12-04 --out $S/warnings.json
   ```

   警告ごとに `n`（番号）、`session`、`harness`、`workspace`、`answer`、`op`（判定に渡す形）が入る。`answer` は、ユーザーの答え: `once`（その1回だけ通した）、`stopped`（止めた）、`fixed`、`none`（答えていない）。
   - 既定ではホームのスキルの禁則（`builtin:skills`）の警告だけ。ほかの禁則も見るときは `--item all`。ただし判定し直すのは `skillsHomeWrite` だけ。
   - `op.dialect` はハーネスで決まる（Claude Code と Codex は `posix`、ACP のエージェントは `both`、Crunch Code 自身のループは Windows で `cmd`）。違うときは warnings.json の中で直す。

2. 正解を付ける。

   ```
   node scripts/replay-warnings.mjs cases --warnings $S/warnings.json --out $S/cases.json
   ```

   `want` の最初の値は `answer` から決めた推測（`once` → `read`、`stopped` → `write`）で、`"guess": true` が付く。1件ずつコマンドを読み、本当にホームのスキルに書くなら `write`、読むだけなら `read` に直して `guess` を消す。見たい件だけにするときは `--pick 2,3,18`。ユーザーが通した警告でも、本当に書くコマンドなら `write` にする。

3. 最後のコミットのコピーを作る（`git archive`）。

   ```
   node scripts/replay-warnings.mjs head-copy --repo . --out $S/head
   ```

   `--out` は空のフォルダか、まだ無いフォルダ。リポジトリの中は指定できない。

4. 同じ warnings.json と cases.json で、前（コピー）と後（作業ツリー）を判定し直す。

   ```
   node scripts/replay-warnings.mjs judge --before $S/head --after . --warnings $S/warnings.json --cases $S/cases.json
   ```

   出力:
   - `warnings still stopped`: 今も止まる警告の数（前 -> 後）
   - `FALSE HITS (cases)`、`MISSES (cases)`: 正解を付けた件の誤検知と見逃し（前 -> 後）
   - `rows that got worse`: 前は正しく、後で外れた件。`#番号` は warnings.json の `n`
   - `changed verdicts`: 判定が変わった全部の件（`stop -> pass` など）

   終了コードは、悪くなった件が無く、後の誤検知と見逃しが 0 なら 0。`still guesses` が出ていたら、正解を付け終わっていない。
   直したい件が `pass` になり、ほかの件が変わっていないことを確かめる。直しても止まる件は、コマンドを `{D}` に書き換えて `--table` 用の表に入れ、上の「手順」の 2〜3 で原因を絞る。

## しないこと

- warnings.json・cases.json・結果の JSON には本物のパスとユーザー名が入る。作業場所の外（リポジトリ、表のファイル、サーバーのテスト）に、そのまま写さない。表に移すときは `{D}` に書き換える。

- `CRUNCH_DATA_DIR` を付けずに `server/skills/guard.js` を自分で import しない。本物の `~/.crunch-code` を指す。
- `server/index.js` を import しない。
- 表のファイルや結果の JSON をリポジトリの中に作らない。
- 表に本物のユーザー名入りのパスを書かない。`{D}` を使う。
