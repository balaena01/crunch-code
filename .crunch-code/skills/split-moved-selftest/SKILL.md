---
name: split-moved-selftest
description: リポジトリの scripts フォルダにある split-check.mjs（大きいファイルを分けたあとの名前・import・--moved・モジュールの段・import した名前への書き込みの検査）を直したあと、コミット（既定 HEAD）の web/js/arena.js から分け方の見本を5つ（good = 正しい分け方、bad = import を1つ落とす、extra = 移した行に1行足す、deep = 新しいモジュールを名前なしで import して段を1つ深くする、write = 移したメソッドに import した名前へ代入する1行を足す）を作業場所に作り、split-check --moved の結果を期待（good 0、bad 1、extra 1、deep 0 と warn 6、write 1 と FAIL 7）と表で並べ、good ではそのコミットの simulate.js --coverage も流して ReferenceError が無いかを見る。見本づくりと結果の照合を毎回手で組まずに scripts/selftest.mjs を使う。リポジトリは変えない。
metadata:
  crunch-icon: "🧪"
---

# split-check --moved を見本で確かめる

リポジトリの scripts フォルダにある `split-check.mjs`（以下 split-check）を直したら、正しい分け方を通し、間違った分け方を止めるかを、見本で確かめる。
見本はリポジトリの外（作業場所）に作る。リポジトリのファイルは変えない。モデルもサーバーも使わない。

## 見本

| 見本 | 中身 | split-check の期待 |
|---|---|---|
| good | `spawn` から `setDraft` の手前までのメソッド → `arena-selftest.js`（`mixin(Arena, ArenaSelftest)` で戻す）。クラスより前に一番外側のコードがある形（段 A1 の前）なら、そのコードは `arena-common.js` へ | 0 |
| bad | good と同じ。ただし `arena-selftest.js` が、移したメソッドで使う名前を1つ import しない | 1（検査 2 が FAIL） |
| extra | good と同じ。ただし移したメソッドに `void 0;` の1行を足す | 1（検査 5 が FAIL） |
| deep | good と同じ。ただし `arena-selftest.js` が新しいモジュール `selftest-leaf.js` を名前なしで import する（ページのモジュールの段が 1 つ深くなる） | 0 と `warn 6.` |
| write | good と同じ。ただし移した最初のメソッドに、`arena-selftest.js` が import した名前へ代入する1行（`FONT_DISPLAY = FONT_DISPLAY;` など）を足す。名前は、移したメソッドの引数や中の変数に同じ綴りがないものを選ぶ | 1 と `FAIL 7.`（検査 5 も、足した行を FAIL にする） |

見本は全部、`--rev` のコミット（既定 HEAD。split-check が比べる相手と同じ）から作る。`web/js`・`web/dev`・`web/vendor`・`web/index.html`・リポジトリの scripts フォルダの `simulate.js`（以下 simulate）と `lib`（simulate が import する `test-env.mjs` がある）・`package.json` を、git でそのコミットから読んで `<out>/_rev` に置き、見本ごとに写す。作業ツリーは使わない（別の段の作業が途中でも、見本に混ざらない）。
コミットにもう分けたファイル（`arena-idle.js` など）があっても、そのまま見本に入る。good が通れば、split-check がそれを前と後の両方で数えている。

## 手順

1. リポジトリのフォルダで流す。`--out` は作業場所（scratch）の中のフォルダにする:
   ```
   node <このスキル>/scripts/selftest.mjs --out <作業場所>/split-selftest
   ```
   見本ごとに `<out>/good`・`<out>/bad`・`<out>/extra`・`<out>/deep`・`<out>/write` を作り直し、split-check を `web/js/arena.js --rev <コミット> --root <見本> --moved` で流す。good では、見本の中で simulate を `--coverage` で流す（ログは `<out>/sim-good.log`）。
2. 最後の表を見る。列は「見本・検査・期待・結果（終了コード。段が深くなった警告があれば `, warn 6`、import した名前への書き込みがあれば `, FAIL 7`）・OK / MISMATCH」。スクリプトの終了コードは、全部 OK なら 0、1つでも MISMATCH なら 1、オプションの間違いは 2。
3. MISMATCH を先に直す。
   - good が 1: 正しい分け方を止めている（誤検知）。表の上の `FAIL` の行を読む。
   - good が `0, warn 6`: 段が増えていないのに警告している。
   - bad が 0: 落とした import を見逃している。`bad drops <名前>` の名前が FAIL の行に出るはず。
   - extra が 0: `--moved` が変わった行を見逃している。
   - deep が `0`: 段が深くなったのを見逃している。
   - write が `1`（`, FAIL 7` なし）: import した名前への書き込みを見逃している。`write writes <名前>` の名前が `FAIL 7.` の行に出るはず。
   - good に `, FAIL 7` が付く: 書き込みではない所（引数や中の変数の同じ綴り、読むだけの所）を書き込みと数えている（誤検知）。
   - simulate が `RefErr`: 分けた後に ReferenceError。note の列にその1行が出る。
4. 直したら 1. をもう一度流し、全部 OK を確かめる。

## オプション

- `--only good,bad`: その見本だけ。`--no-sim`: simulate を流さない（速い）。`--verbose`: split-check の全部の行。
- `--from <メソッド> --to <メソッド>`: 移すメソッドの範囲を変える（既定の `spawn`・`setDraft` は、分けたあとも `arena.js` に残る所）。段 A1 の前のコミット（`--rev 5b08267`）では `--from ensureThink --to ensureWrite` が使える。
- `--drop <名前>`: bad で落とす名前。既定は、移したメソッドが使う、手元のファイルから import した名前の最初の1つ（段 A1 の前の形では、共有の名前の最初の1つ）。
- `--file`・`--class`・`--rev`: ほかのクラスのファイルや、別のコミットを前にするとき。

## しないこと

- `--out` をリポジトリの中にしない（スクリプトも断る）。
- 見本を作るためにリポジトリのファイルを書き換えない。実際の分割の確かめは、作業ツリーで split-check を `web/js/arena.js --moved` で流す（docs/testing.md の「大きいファイルを分けるとき」）。
- warn の行（段 A1 の前の形で出る `mixin.js is a new file ...`）は見本の作り方から出る。MISMATCH ではない。
