---
name: outcome-hint-touchpoints
description: 戻せない変更の案内（outcome ガードの LOG の行・警告カード・「変わったファイル」の行。例 tr.appr.autoRestoredKeys、鍵のファイルの種類ごとの tr.files.fix.<種類>）を足す・直すとき、文のキーの使われる場所（文字どおりの使用と `tr.files.${k}` のような組み立て）、日英の文、style.css のクラス、server/outcome.js の種類の表と tr.files.fix.<種類> の対応、node --check と i18n-check、一時のデータフォルダでの outcome の単体検査を、scripts/hint-touchpoints.mjs で一度に表にする。grep を毎回組み直さずに使う。リポジトリは変えない。
metadata:
  crunch-icon: "🛡"
---

# 戻せない変更の案内文を足すときの場所

outcome ガード（server/outcome.js）が出す案内は、5つのファイルにまたがる。文のキーは組み立てで使われることが多く（`tr.files.${k}`、`tr.appr.autoRestored${…}`）、キー全体の grep では見つからない。この手順とスクリプトで場所を一度に洗う。

## 触る場所

| 何 | ファイル |
| --- | --- |
| 判定と、AI に渡す文（英語） | server/outcome.js（鍵のファイルの種類の表、keyFixOf、`f.fix` と `f.fixName` を付ける所） |
| 自動で決めた理由（outcome:keys など） | server/approvals.js |
| 画面の行（理由から文を選ぶ式、「変わったファイル」の行） | web/js/transcript.js（approval.auto の `why`、`tfiles-prot` の行） |
| 日英の文 | web/js/locales/misc.js（ja と en の両方） |
| 色 | web/style.css（`.tfiles .tfiles-prot.tfiles-fix` と状態クラス `.tfiles .tfiles-prot.<状態>`） |
| 単体検査 | リポジトリの scripts フォルダの lib にある outcome-checks.mjs（keyFixOf の表の検査、outcome:keys の検査） |

## 手順

1. 文のキーを決める（例 tr.appr.autoRestoredKeys、tr.files.fix.<種類>）。今の場所を表にする（リポジトリの直下で）:
   ```
   node <このスキル>/scripts/hint-touchpoints.mjs --id tr.appr.autoRestoredKeys --fixes
   ```
   `literal use` と `dynamic use` が両方 0 なら、まだどこからも使われていない。
2. server/outcome.js の判定と文を直す。鍵のファイルの種類を足すときは、種類の表に「正規表現・種類の名前・英語の文」の1行を足す。
3. web/js/transcript.js に同じ文のキーを通す。理由から選ぶものは approval.auto の `why` の式、ファイルの行は `tr.files.${k}` と `tr.files.fix.${f.fix}`。組み立てに合う名前にする。
4. web/js/locales/misc.js の ja と en に同じキーを足す。新しいクラスを使うなら web/style.css に足す（色は既存の `.tfiles-prot.restoreFailed` に合わせる）。
5. リポジトリの outcome-checks.mjs（scripts フォルダの lib）の検査を直す。種類を足したら、keyFixOf の表の検査の並びにも足す。
6. まとめて確かめる:
   ```
   node <このスキル>/scripts/hint-touchpoints.mjs --id <文のキー> --all
   ```
   `--all` は `--fixes`（種類ごとの日英の有無）、`--check`（4ファイルの node --check と i18n-check）、`--unit`（outcome の単体検査、約 30 秒）。最後の行が `no problems found` なら終わり。`MISSING`・`FAIL`・`NOT USED` の行を直して流し直す。

## 守ること

- `--unit` は、CRUNCH_DATA_DIR を新しい一時フォルダにしてから検査を読み込む。検査はデータフォルダに設定のファイルを書くので、outcome-checks.mjs を自分で import して流さない（本物のデータフォルダに書く）。
- server/index.js は import しない。スクリプトも import しない。
- 画面の文は短く、条件をそのまま書く。日英の両方を書く。
- サーバーの全体のテストは、outcome の内部を大きく変えたときだけ流す。
