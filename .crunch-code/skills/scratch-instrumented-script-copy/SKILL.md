---
name: scratch-instrumented-script-copy
description: テストスクリプト（例 リポジトリの scripts フォルダにある ultimate-test.mjs）を scratch に写し、相対の import とパスをリポジトリの絶対 file:// URL に書き換えて node --check を通し、写しに DIAG 行を足してから、CPU_RATE や EXTRA_ARGS などの条件ごとに 1 条件 1 ログで流し、DIAG 行と終了コードを条件ごとの表で比べる。リポジトリのテストが遅い PC や CI でだけ落ちる・時間切れになるとき、リポジトリを変えずに診断を足して原因を絞るときに使う。sed の置換と grep を毎回手で組まずに scripts/copy.mjs と scripts/runs.mjs を使う。
metadata:
  crunch-icon: "🐛"
---

# テストスクリプトを scratch に写し、診断を足して流す

リポジトリのファイルは変えない。DIAG 行は scratch の写しにだけ足す。

## 1. 写す

リポジトリのフォルダで流す。`--out` は scratch の下の新しいフォルダにする（git の作業ツリーの中は拒否される）。

```
node <skill>/scripts/copy.mjs <target> --out "$CRUNCH_SCRATCH/ultdbg" --as ult.mjs --local <helper>
```

- `<skill>` はこのスキルのフォルダの絶対パス。
- `<target>` は写すリポジトリのスクリプト（例 リポジトリの scripts フォルダにある ultimate-test.mjs）。
- `<helper>` は一緒に写す補助のファイル（例 リポジトリの scripts フォルダの lib にある cdp.mjs）。どちらもリポジトリのフォルダからの相対パスで書く。
- 書き換える場所: `import … from './x'`、`import './x'`、`import('./x')`、`new URL('../', import.meta.url)`。行ごとに `rewrite 元 -> 先` と出る。
- `--local` に書いたヘルパー（例 cdp.mjs）は写しの横にも置き、import は `./cdp.mjs` を指す。ヘルパーにも DIAG 行を足したいときに使う。
- `LEFT relative string` の行は、import でない相対の文字列。動きに関わるなら手で直す。
- 写しごとに `node --check: ok` が出ることを確かめる。`FAIL` なら先に進まない。
- 写しがもうあると止まる（足した DIAG 行を消さないため）。作り直すときだけ `--force`。
- `manifest.json` に元のファイルの SHA-256 を残す。

## 2. DIAG 行を足す

- 写し（`ult.mjs`、`cdp.mjs`）を編集のツールで直す。`sed -i` や `node -e` で書き換えない。
- 1 行 1 つの値で、`console.log('DIAG <名前> ' + 値)` の形にする。名前は空白なしの 1 語（例 `DIAG wait ms=720`）。表は「DIAG と次の 1 語」をキーにする。
- 足したら `node --check <写し>` を通す。

## 3. 条件ごとに流す

```
node <skill>/scripts/runs.mjs "$CRUNCH_SCRATCH/ultdbg/ult.mjs" --cond "base" --cond "slow6;CPU_RATE=6;EXTRA_ARGS=--disable-audio-output" -- --browser --flat --music
```

- 条件は `名前;K=V;K=V`。値に空白や `=` があってもよい。スクリプトの引数は `--` の後ろ。
- 1 条件ずつ順に流す（並べて流さない。ポートやブラウザがぶつかる）。ログは写しの横の `<名前>.log`。
- 先に `--dry` で、流すコマンドを確かめる。
- `STALE` と出たら、写したあとにリポジトリのファイルが変わっている。`copy.mjs --force` で写し直し、DIAG 行を足し直す。
- `--timeout <秒>`（既定 900）を超えた回は `TIMEOUT` と出る。止めるのは自分で起動した子プロセスだけ。
- ログだけ読み直すときは `--from`（流さない）。拾う行は `--grep`（既定 `Timed out|^FAIL|^not ok|Error:`）で足す。

## 4. 比べる

出力と `summary.txt` に次が出る。

- 条件ごとの 終了コード・秒・DIAG 行の数・拾った行の数・環境変数
- 条件ごとの DIAG 行と拾った行
- `DIAG キー | 条件1 | 条件2 …` の表（同じキーが複数あると `(xN)` と最後の値）

報告では、条件ごとに違う値と、落ちた条件だけにある行を書く。

## しないこと

- ポート 3939 のサーバーを使わない・止めない。スクリプトが自分でテスト用のサーバーを立てるものだけを流す。
- 本物のモデルや API を呼ぶスクリプトを流さない。
- 写しを repo の中（相対パス）に作らない。直した結果をリポジトリに入れるときは、DIAG 行を除いて、元のファイルを編集のツールで直す。
