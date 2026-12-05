---
name: split-moved-selftest
description: リポジトリの scripts フォルダにある split-check.mjs（大きいファイルを分けたあとの名前・import・--moved の検査）を直したあと、web/js/arena.js から分け方の見本を3つ（good = 正しい分け方、bad = import を1つ落とす、extra = 移した行に1行足す）を作業場所に作り、split-check --moved の終了コードを期待（good 0、bad 1、extra 1）と表で並べ、good ではリポジトリの simulate.js --coverage も流して ReferenceError が無いかを見る。見本づくりと終了コードの照合を毎回手で組まずに scripts/selftest.mjs を使う。リポジトリは変えない。
metadata:
  crunch-icon: "🧪"
---

# split-check --moved を見本3つで確かめる

リポジトリの scripts フォルダにある `split-check.mjs`（以下 split-check）を直したら、正しい分け方を通し、間違った分け方を止めるかを、見本で確かめる。
見本はリポジトリの外（作業場所）に作る。リポジトリのファイルは変えない。モデルもサーバーも使わない。

## 見本

| 見本 | 中身 | split-check の期待 |
|---|---|---|
| good | `export class Arena` より前のコード → `arena-common.js`、`ensureThink` から `ensureWrite` の手前までのメソッド → `arena-think.js`（`mixin(Arena, ArenaThink)` で戻す） | 0 |
| bad | good と同じ。ただし `arena-think.js` が、移したメソッドで使う名前を1つ import しない | 1（検査 2 が FAIL） |
| extra | good と同じ。ただし移したメソッドに `void 0;` の1行を足す | 1（検査 5 が FAIL） |

分ける前のファイルは `git show HEAD:web/js/arena.js` から取る（split-check が比べる相手と同じ）。`web/js`・`web/dev`・`web/vendor`・リポジトリの scripts フォルダの `simulate.js`（以下 simulate）・`package.json` は作業ツリーから写す。

## 手順

1. リポジトリのフォルダで流す。`--out` は作業場所（scratch）の中のフォルダにする:
   ```
   node <このスキル>/scripts/selftest.mjs --out <作業場所>/split-selftest
   ```
   見本ごとに `<out>/good`・`<out>/bad`・`<out>/extra` を作り直し、split-check を `web/js/arena.js --rev HEAD --root <見本> --moved` で流す。good では、見本の中で simulate を `--coverage` で流す（ログは `<out>/sim-good.log`）。
2. 最後の表を見る。列は「見本・検査・期待・終了コード・結果（OK / MISMATCH）」。終了コードは、全部 OK なら 0、1つでも MISMATCH なら 1、オプションの間違いは 2。
3. MISMATCH を先に直す。
   - good が 1: 正しい分け方を止めている（誤検知）。表の上の `FAIL` の行を読む。
   - bad が 0: 落とした import を見逃している。`bad drops <名前>` の名前が FAIL の行に出るはず。
   - extra が 0: `--moved` が変わった行を見逃している。
   - simulate が `RefErr`: 分けた後に ReferenceError。note の列にその1行が出る。
4. 直したら 1. をもう一度流し、全部 OK を確かめる。

## オプション

- `--only good,bad`: その見本だけ。`--no-sim`: simulate を流さない（速い）。`--verbose`: split-check の全部の行。
- `--from <メソッド> --to <メソッド>`: 移すメソッドの範囲を変える（arena.js の形が変わって、既定の `ensureThink`・`ensureWrite` が無いとき）。
- `--drop <名前>`: bad で落とす名前。既定は、移したメソッドが使う共有の名前の最初の1つ。
- `--file`・`--class`・`--rev`: ほかのクラスのファイルや、別のコミットを前にするとき。

## しないこと

- `--out` をリポジトリの中にしない（スクリプトも断る）。
- 見本を作るためにリポジトリのファイルを書き換えない。実際の分割の確かめは、作業ツリーで split-check を `web/js/arena.js --moved` で流す（docs/testing.md の「大きいファイルを分けるとき」）。
- warn の行（`mixin.js is a new file ...`）は見本の作り方から出る。MISMATCH ではない。
