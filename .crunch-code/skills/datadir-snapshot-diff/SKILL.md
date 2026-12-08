---
name: datadir-snapshot-diff
description: テストの前と後でデータフォルダ（既定 ~/.crunch-code、CRUNCH_DATA_DIR があればそこ）を撮り、ファイルごとの大きさ・更新時刻・ハッシュを比べて、変わった（CHANGED）・増えた（ADDED）・消えた（REMOVED）ファイルを上のフォルダごとの表で出す。TEMP の crunch-* の名前も前と後で撮り、増えた名前のうちテストのログに出た自分のものだけを消して、消せなかったものを LEFT と出す。全体テストやスキルのスクリプトが本物のデータフォルダに書いていないか、TEMP に何を残したかを確かめたいときに使う。撮る・比べる・消すスクリプトを毎回 scratch に書かずに scripts/snap.mjs と scripts/temp-snap.mjs を使う。データフォルダは読むだけで、キーのファイルは読まない。
metadata:
  crunch-icon: "🗄"
---

# テストの前後でデータフォルダと TEMP を撮って比べる

- `scripts/snap.mjs`: データフォルダを読むだけ。撮ったもの（`snap-<名前>.json`）は `--store` のフォルダにだけ書く。
- `scripts/temp-snap.mjs`: OS の一時フォルダ（TEMP）の直下にある `crunch-*` の名前・種類・更新時刻を撮る（`temp-<名前>.json`）。前と後で増えた名前を出し、`--clean --yes` のときだけ、自分のものと判定した名前を消す。

キーのファイル（`config.json`・`push.json`・`signin.json`・`page-pass.json`・`crunch-server.json`・`equipments/*/env.json`・`run/`・`browser-profiles/`）は開きません。数だけ「skipped」に出ます。

## 手順

1. 撮ったものを置く場所を決める。作業場所（`DATA_DIR/scratch/<セッション id>/`）の下にする。リポジトリの中には置かない。
   以下 `<store>` はこのフォルダ、`<snap>` はこのスキルの `scripts/snap.mjs`、`<tsnap>` は `scripts/temp-snap.mjs` の絶対パス。

2. テストの前に撮る。名前は「何の・前」が分かるものにする（例 `pc5-before`）。データフォルダと TEMP を同じ名前で撮ってよい（ファイル名の頭が `snap-` と `temp-` で分かれる）。

   ```
   node <snap> pc5-before --store <store>
   node <tsnap> pc5-before --store <store>
   ```

   - データフォルダの見る場所を絞るときは `--only gamemaster,skills,sessions`。
   - 既定で `scratch/` は見ない（自分の作業場所が毎回変わるため）。足すときは `--exclude ""`。
   - 別のデータフォルダを見るときは `--root <フォルダ>`。別の一時フォルダは `--temp <フォルダ>`、別の接頭辞は `--prefix <文字>`。

3. テストを流す（リポジトリの scripts フォルダにある server-test.js など）。出力をログのファイルに残す（例 `<store>/pc5.log`。テストのコマンドの後に `> <store>/pc5.log 2>&1` を付ける）。流すコマンドと時刻を控える。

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

6. TEMP も撮って、増えた名前を見る。

   ```
   node <tsnap> pc5-after --store <store>
   node <tsnap> --diff pc5-before pc5-after --store <store> --log <store>/pc5.log
   ```

   - `ADDED` は前に無く後にある名前。`owner` が `MINE` ならその名前がログに出ている（または `--mine` で名指しした）。`OTHER` は、同じ PC のほかの作業やセッションが作った見込みがあるので消さない。
   - テストが自分で消した一時フォルダは、後の撮影に無いので表に出ない。表に出るのは残ったものだけ。
   - ログに名前が出ないテスト（例 `crunch-browser-*` のように中で作るもの）の分は、テストのコードで接頭辞を確かめ、名前を `--mine a,b` で渡す。

7. 自分の分だけ消す。まず `--yes` なしで流し、`WOULD DELETE` の行を確かめてから `--yes` を付ける。

   ```
   node <tsnap> --clean pc5-before pc5-after --store <store> --log <store>/pc5.log
   node <tsnap> --clean pc5-before pc5-after --store <store> --log <store>/pc5.log --yes
   ```

   - action: `DELETED` = 消した、`KEPT` = OTHER なので残した、`GONE` = もう無い、`LEFT <エラー>` = 消せずに残った（終了コード 1）。
   - ヘッドレスの Chrome のプロフィールは、使い手がいなくても `EPERM` などで消せないことがある。LEFT はそのまま報告し、chrome.exe をコマンド行の文字で探して止めない。

8. 報告に書くこと: 比べた2つの名前、データフォルダの件数（CHANGED / ADDED / REMOVED）と想定外の path、TEMP の ADDED・MINE・OTHER の数、消した数、LEFT の名前とエラー。

## しないこと

- データフォルダのファイルを、このスクリプト以外の方法で開いて中身を表示しない。表に出るのは path・大きさ・時刻だけ。
- 3939 のサーバーを止めて「静かな状態」を作らない。
- `--store` をリポジトリの中にしない。
- TEMP の `crunch-*` を、ログや `--mine` で自分のものと確かめずに消さない。`OTHER` の名前を `--mine` に足して消さない（別のセッションが使っているかもしれない）。
- `temp-snap.mjs` は TEMP の直下で、2回の撮影の間に増えた名前だけを消す。それより古いものを片付けたいときは crunch-temp-inventory スキルで数えてから、ユーザーに聞く。
