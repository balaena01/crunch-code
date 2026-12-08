---
name: test-server-scenario
description: テスト用のサーバー（モックのモデル）で、セッションの状態（BOSS で止まったターン、キュー、steer、添付つきの指示、止めたあと）を作ってから、スクリーンショットを撮るか、画面の DOM を確かめる。キューや steer やターン中の画面を直したあと、その状態を再現して確かめたいときに使う。状態を作るスクリプトを毎回自分で書かずに scripts/scenario.mjs を使う。
metadata:
  crunch-icon: "🧪"
---

# テストサーバーで状態を作って確かめる（test-server-scenario）

`npm run shot` は、何もないセッションか、指示を1つ送ったあとしか撮れない。「ターンが BOSS（許可待ち）で止まっていて、キューが3件、steer が1件」のような状態は、`scripts/scenario.mjs` で作る。テスト用のサーバー（ポート 3945、偽の AI、一時的なデータフォルダ）を立て、状態を作り、撮るか DOM を調べ、最後に自分で起動したプロセス ID だけを止める。本物のモデルは呼ばない。

## 手順

1. 何も起動しない試し（dry run）で、やることの順番を見る。リポジトリのフォルダで実行する。

   ```sh
   node <このスキル>/scripts/scenario.mjs --queue "テストを流す" --queue-files --steer "タブで字下げして" --shot --out <作業場所>/shots --dry-run -- --phone --desk --wait 1800
   ```

2. `--dry-run` を外して実行する。PNG のパスが1行ずつ出る。そのファイルを読んで確かめる。
3. DOM を調べるときは、`scripts/check-example.mjs` を作業場所にコピーして中身を書き換え、`--check <そのファイル>` を付ける。`E("js")` がページの中で js を動かして値を返す。`ok(条件, "説明")` が ✓ / ✗ を出す。
4. 最後の行が `all passed` なら成功。`N failed` なら終了コード 1。✗ の行を読む。
5. 画面を直したら、もう一度同じコマンドで確かめる。

## 状態を作るオプション

| オプション | 意味 |
|---|---|
| `--prompt "<文>"` | 最初のターンの指示。最初は `[skill-repeat] first`（モックが許可を求めて止まる＝BOSS） |
| `--until blocked` / `idle` / `none` | 次に進む前に待つ状態。最初は `blocked` |
| `--queue "<文>"` | キューに積む（何回でも。合わせて3件まで） |
| `--queue-files` | ファイルと画像を添付した指示を1件キューに積む（`content` と `display` の形） |
| `--steer "<文>"` | ターン中に steer（TELL NOW）を送る |
| `--abort` | キューと steer を積んだあとにターンを止め、止まるまで待つ |

## 確かめるオプション

| オプション | 意味 |
|---|---|
| `--shot --out <作業場所>` | リポジトリの `npm run shot` と同じスクリプトを `--attach` で動かし、そのセッション（`#<id>`）を撮る |
| `--langs ja,en` | 撮る言語（最初は両方） |
| `-- <shot.mjs のオプション>` | `--` の後ろは shot.mjs にそのまま渡す。例: `-- --phone --desk --wait 1800 --click "#input"` |
| `--check <file.mjs>` | ヘッドレスのブラウザでセッションを開き、そのファイルの関数で DOM を調べる |
| `--port 3946` | 3945 が使われているときに別のポートを使う |

ほかの動きのモックが欲しいときは、`server/mock.js` と `docs/testing.md` の「モックの印」を `--prompt` に入れる。API の形は `server/routes/sessions.js` の `/api/sessions/:id/queue` の上のコメントにある。

## 守ること

- ポート 3939（毎日使っている本番）は使わない。スクリプトも断る。
- プロセスを自分で探して止めない。スクリプトが、自分で起動したプロセス ID だけを止める。
- `--out` と `--check` のファイルは作業場所（スクラッチ）に置く。リポジトリの中に置かない。
- `server/index.js` を node で直接 import しない（このスキルのスクリプトは、リポジトリのテスト用サーバーの部品 `testserver.mjs` を通して、別のプロセスでサーバーを立てる）。
- 状態のない画面を撮るだけなら、このスキルではなく screen-check（`npm run shot`）を使う。
