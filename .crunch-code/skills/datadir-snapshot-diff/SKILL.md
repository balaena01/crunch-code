---
name: datadir-snapshot-diff
description: テストの前と後でデータフォルダ（既定 ~/.crunch-code、CRUNCH_DATA_DIR があればそこ）を撮り、ファイルごとの大きさ・更新時刻・ハッシュを比べて、変わった（CHANGED）・増えた（ADDED）・消えた（REMOVED）ファイルを上のフォルダごとの表で出す。全体テストやスキルのスクリプトが本物のデータフォルダに書いていないかを確かめたいときに使う。撮る・比べるスクリプトを毎回 scratch に書かずに scripts/snap.mjs を使う。データフォルダは読むだけで、キーのファイルは読まない。
metadata:
  crunch-icon: "🗄"
---

# テストの前後でデータフォルダを撮って比べる

`scripts/snap.mjs` は、データフォルダを読むだけです。撮ったもの（`snap-<名前>.json`）は `--store` のフォルダにだけ書きます。

キーのファイル（`config.json`・`push.json`・`signin.json`・`page-pass.json`・`equipments/*/env.json`・`run/`・`browser-profiles/`）は開きません。数だけ「skipped」に出ます。

## 手順

1. 撮ったものを置く場所を決める。作業場所（`DATA_DIR/scratch/<セッション id>/`）の下にする。リポジトリの中には置かない。
   以下 `<store>` はこのフォルダ、`<snap>` はこのスキルの `scripts/snap.mjs` の絶対パス。

2. テストの前に撮る。名前は「何の・前」が分かるものにする（例 `pc5-before`）。

   ```
   node <snap> pc5-before --store <store>
   ```

   - 見るフォルダを絞るときは `--only gamemaster,skills,sessions`。
   - 既定で `scratch/` は見ない（自分の作業場所が毎回変わるため）。足すときは `--exclude ""`。
   - 別のデータフォルダを見るときは `--root <フォルダ>`。

3. テストを流す（リポジトリの scripts フォルダにある server-test.js など）。流すコマンドと時刻を控える。

4. テストのあとに、同じ `--only`・`--exclude` で撮り、比べる。

   ```
   node <snap> pc5-after --store <store>
   node <snap> --compare pc5-before pc5-after --store <store>
   ```

   - 終了コード: 0 = 違いなし（または mtime だけの違い）、1 = CHANGED・ADDED・REMOVED がある。
   - 表は上のフォルダ（`sessions`・`skills`・`gamemaster` など）ごと。列は kind・size（前 -> 後）・mtime・window・path。
   - `TOUCHED` は中身が同じで更新時刻だけ変わったもの。
   - `window` が `in` なら、そのファイルの更新時刻が2回の撮影の間にある。`REMOVED` の行は前の時刻なので、いつも `out`。
   - 機械で読むときは `--json`。撮ったものの一覧は `--list --store <store>`。

5. 変わったものが想定内かを、テストが書く先と照らして決める。
   - テストは `CRUNCH_DATA_DIR` の一時フォルダに書くはず。本物のデータフォルダに `in` の CHANGED・ADDED・REMOVED があれば、まずそのテストを疑う。
   - ただし、ポート 3939 の本番サーバーも同じデータフォルダに書く（`sessions/` など）。テストのせいか分からないときは、テストを流さずに同じ間隔で2回撮って比べ、普段から変わるファイルを先に知っておく。
   - `skills/`・`gamemaster/` が変わっていたら、テストかスクリプトが書いた見込みが高い。書いた場所をコードで探すには run-tests スキル（書き込みの呼び出しを表にする write-audit.mjs）を使う。
   - 報告には、比べた2つの名前、件数（CHANGED / ADDED / REMOVED）、想定外の path を書く。

## しないこと

- データフォルダのファイルを、このスクリプト以外の方法で開いて中身を表示しない。表に出るのは path・大きさ・時刻だけ。
- 3939 のサーバーを止めて「静かな状態」を作らない。
- `--store` をリポジトリの中にしない。
