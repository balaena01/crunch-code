---
name: crunch-temp-inventory
description: Crunch Code が作る一時フォルダ（%TEMP% の crunch-* と、データフォルダの scratch/）を接頭辞ごとに数え、件数・合計 MB・最終更新を表にし、各接頭辞の最新の 1 件で、一番古いファイルの所有者・書き込みで開けるか・試しのファイルを書いて消せるかを調べて、消せない候補（STUCK?）を印す。空き容量が少ない・0 になったとき、TEMP の掃除の前に使う。PowerShell の Get-ChildItem・Group-Object・Get-Acl を毎回手で組まずに scripts/temp-inventory.mjs を使う。スクリプトは何も消さない。
metadata:
  crunch-icon: "🧹"
---

# Crunch Code の一時フォルダを数え、消せないものを分ける

## いつ使うか

- ディスクの空きが少ない、または 0 になった。
- %TEMP% に `crunch-browser-*`・`crunch-slot-shot-*`・`crunch-sweep-prof-*` などがたまっている。
- 「消そうとしたら Access denied になった」ものの原因を知りたい。

## 手順

1. 全体を数える（読むだけ。1〜2 分かかることがある）。

   ```
   node <このスキル>/scripts/temp-inventory.mjs
   ```

   - 表は合計 MB の大きい順。`group` は、フォルダ名の最後の `-XXXXXX`（mkdtemp の 6 文字）を除いた名前。
   - `scratch:session` は、データフォルダの `scratch/<12桁のセッション id>/`（入れ子の `crunch-*` は別行に分け、二重に数えない）。動いているセッションのものもある。
   - `scratch:_test-browsers` は、テスト用の共有ブラウザプロフィール（消すと次回から作り直し。普段は消さない）。
   - `oldest-file open` は、最新のフォルダの一番古いファイルを、中身を変えずに書き込みで開いた結果（`scratch:_test-browsers` と直近 5 分以内に更新された `scratch:session` は開かない）。
     - `ok`: 開ける。
     - `EPERM`: 書き込み・削除の拒否（Windows のセキュリティソフトのフィルタ等で起きる。`docs/testing.md` 参照）。
     - `EPERM/RO`: 読み取り専用の属性。
     - `EBUSY`: どれかのプロセスが使っている。
   - `*`（STUCK?）が付いた group は、消そうとすると失敗する候補。

2. 書き込みと削除の可否を確かめる。各 group の最新のフォルダに試しのファイルを 1 つ書き、すぐ消す。

   ```
   node <このスキル>/scripts/temp-inventory.mjs --probe
   ```

   - `probe write` / `probe del` が `ok` なら、そのフォルダの中で新しいファイルは作れて消せる。古いファイルだけが消せない、と分かる。

3. 気になる group の中身を見る。

   ```
   node <このスキル>/scripts/temp-inventory.mjs --prefix crunch-slot-shot --list crunch-slot-shot
   ```

   - `--list` で、その group の全部のフォルダを古い順に、MB と日時つきで出す。
   - 全部の行を残すときは `--json <作業場所>/inventory.json`（作業場所は Crunch Code が伝える scratch。リポジトリの中に置かない）。

4. 消す前にユーザーに確認を取る。
   - 消せる候補（STUCK? が付いていない group、古い日時のもの）を、group・件数・MB の一覧で見せる。
   - 確認が取れてから、そのフォルダだけを 1 つずつパスで指定して消す。ワイルドカードでまとめて消さない。
   - `scratch:session` のうち、今のセッション id と、今日更新されたものは消さない（ほかのセッションが動いている）。
   - 消したあと、もう一度手順 1 を流して、MB が減ったことを確かめる。

5. 消せないものは、原因と一緒に報告する。
   - `EPERM`（RO なし）: 所有者が自分でも、Windows のセキュリティソフト（ESET 等）のファイルシステムフィルタで書き込み・削除が拒否されることがある（`docs/testing.md` 参照）。そのまま残し、残る MB を伝える。
   - `EPERM/RO`: 読み取り専用の属性。ユーザーが頼んだときだけ属性を外して消す。
   - `EBUSY`: 使っているプロセスがある。自分が起動したプロセスの PID が分かるときだけ、それを止めてからもう一度試す。

## しないこと

- `chrome.exe` や `node.exe` を、コマンド行の文字やプロセス名で探して止めない。自分が起動したときに覚えた PID だけを止める。
- ポート 3939 の本番サーバーを止めない。
- データフォルダのキーのファイル（`config.json`・`push.json`・`run/`・`browser-profiles/` など）を読まない・消さない。スクリプトは `scratch/` の下だけを見る。
- 所有者の名前やフルパス（ユーザー名を含む）を、公開する文書やスクリーンショットに貼らない。

## オプション

| オプション | 意味 |
|---|---|
| `--temp <dir>` | 調べる一時フォルダ（既定 `%TEMP%`） |
| `--data <dir>` | データフォルダ（既定 `CRUNCH_DATA_DIR`、なければ `~/.crunch-code`） |
| `--prefix <text>` | この文字で始まる group だけ |
| `--probe` | 試しのファイルを書いて消す（それ以外は読むだけ） |
| `--no-owner` | 所有者を調べない（PowerShell を呼ばないので速い） |
| `--list <group>` | その group の全部のフォルダを出す |
| `--json <file>` | 全部の行を JSON にも書く |

## 補足

- 所有者は Windows PowerShell の `Get-Acl` で読む。PowerShell 7 から起動すると `PSModulePath` のせいで `Get-Acl` が読み込めないので、スクリプトはその変数を外して呼ぶ。
- Windows の `%TEMP%\wsl-crashes` や `%TEMP%\claude` も大きくなることがある。通常の掃除はアプリの `OPTIONS → DATA`（`server/storage.js`）でも行える。このスクリプトは `%TEMP%\crunch-*` と `scratch/` の原因切り分けに使う。
