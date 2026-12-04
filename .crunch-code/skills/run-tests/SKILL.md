---
name: run-tests
description: Crunch Code のテストを、変えた場所に合わせて選んで流す。コードを変えたあと、コミットの前、レビュー役に渡す前に使う。どのテストを流すか（構文・言葉・サーバー・オーケストレーター・ARENA の演出・画面）と、流してはいけないもの（本物のモデル）を決める。CI（test.yml）と同じステップを作業ツリーで順に流し、ステップごとのログと summary を作るときは scripts/ci-local.mjs を使う。
metadata:
  crunch-icon: "🧪"
  crunch-color: "#7cf27c"
---

# テストを流す（run-tests）

変えた場所に合うテストだけを流す。全部を流すのは、カーネル（`kernel/`）と RAID の中身（`server/orchestrator/`、`server/swarm/`）を変えたときだけ。ほかは CI（GitHub）が全部を流す。

テストのスクリプト（`server-test.js`、`simulate.js`、`kernel-test.mjs` など）は、リポジトリの `scripts` フォルダにある。このスキルのフォルダには無い。リポジトリの直下から、`npm run` の名前か `node scripts/<ファイル名>` で流す。

## 毎回流すもの

```sh
npm run check   # 構文（check.js）
npm run i18n    # 画面の言葉。日本語と英語の両方があるか（i18n-check.js）
```

## 変えた場所ごと

| 変えた場所 | 流すもの |
|---|---|
| `server/`（セッション、ハーネス、承認、API） | `server-test.js` |
| `server/orchestrator/`、RAID、PARTY | `server-test.js --orch` |
| `web/js/arena.js`、`audio.js`、`fx.js`、`economy.js`（ARENA の演出・音・Cr） | `simulate.js` |
| 画面の見た目（`web/*.css`、画面の JS） | スキル `screen-check`（`npm run shot`）。広く変えたら `SWEEP_ONLY=<画面> npm run sweep` |
| `kernel/` | `npm run kernel` と `kernel-test.mjs` |
| 秘密の値が入りそうな変更（設定、ログ、例の文） | `npm run secrets`（secrets-check.js） |
| 全部（カーネル・RAID の中身を変えたとき） | `npm test` |

## CI と同じステップを手元で流す

CI（`.github/workflows/test.yml`）のステップを、作業ツリーのまま順に流す。ステップごとのログと summary を作る。スクリプトを自分で書かずに `scripts/ci-local.mjs` を使う。プッシュの前に CI の結果を手元で見たいとき、CI が落ちたのに原因がわからないときに使う。全部で数十分かかる。

1. 流すステップを確かめる。何も流さない。

   ```sh
   node <このスキル>/scripts/ci-local.mjs --list --split
   ```

   - `--split` は `npm test` の中身（構文、秘密の値、言葉、演出、カーネル、サーバー）を 1 つずつのステップに分ける。どこで落ちたかがわかる。
   - `git config --global` のステップは流さない（自分の git の設定が変わる）。
   - `kernel-release.mjs place` は流さない（`kernel/.lake/build/bin` にカーネルを置く）。要るときだけ `--with-place` を付ける。
2. 流す。ログの置き場所は作業場所（scratch）にする。リポジトリの中にしない。時間がかかるので裏で流してよい。

   ```sh
   node <このスキル>/scripts/ci-local.mjs --split --out <作業場所>/ci-local
   ```

   - 一部だけ流すときは `--only 3,5`（番号は `--list` のもの）。
   - スクリプトは前後の `git status --short` を比べる。違えば `git status: CHANGED` と出る。同じフォルダで別のセッションが動いていると、その変更でも CHANGED になる。`git-status-before.txt` と `git-status-after.txt` を見比べて、どちらの変更かを確かめる。
3. 結果を見る。`summary.txt` に、ステップごとの `ok` / `FAIL`、終了コード、秒数と、ログの `FAIL` / `✗` / `warn` の行が出る。ログは `step-NN.log`。
4. 報告する。summary をそのまま示す。落ちたステップは、ログの該当行を引く。ファイルは直さず、コミットもしない。

CI との違い: 手元は Windows と手元の Node で流れる。CI は ubuntu-latest と Node 22。手元で通って CI で落ちるときは、スキル `wsl-linux-ci-repro` を使う。

## 守ること

- テストで本物のモデルや API を呼ばない。偽の CLI（`scripts/fixtures/`）とモックを使う。
- サーバーのテストは自分の一時サーバーを 4100〜4179 番で立てる。3939 には触らない。
- 失敗したら、出力をそのまま報告する。直さずに「通った」と書かない。
- 時間のかかるテスト（`server-test.js` は数分）は、裏で流してよい。
