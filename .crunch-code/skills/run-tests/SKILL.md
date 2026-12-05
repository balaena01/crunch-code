---
name: run-tests
description: Crunch Code のコードを変えたあと、変更箇所に合うテストを選び、一時環境で流して終了コードとログを残す。CI と同じステップを手元で流すときは scripts/ci-local.mjs を使い、テスト用ポートの衝突は scripts/check-port.mjs で確かめる。GameMaster（server/gm/）を直している間は、リポジトリの scripts フォルダの lib にある gm-checks.mjs の検査だけを scripts/gm-run.mjs で流す（unit・server・all、構文の確認と一時サーバーの後片付けつき）。
metadata:
  crunch-icon: "🧪"
  crunch-color: "#7cf27c"
---

# テストを流す（run-tests）

変えた場所に合うテストだけを流す。全部を流すのは、カーネル（`kernel/`）と RAID の中身（`server/orchestrator/`、`server/swarm/`）を変えたときだけ。ほかは CI（GitHub）が全部を流す。

テスト本体はリポジトリの `scripts/` にある。コマンドはリポジトリの直下から流す。

## 毎回流すもの

```sh
npm run i18n    # 画面の言葉。日本語と英語の両方があるか（i18n-check.js）
```

構文は次の手順で `check` を流す。

## 構文とサーバーのテストを一時環境で流す

1. Crunch Code が指定した作業場所（scratch）の絶対パスを渡す。構文は `check`、サーバーは `server`、オーケストレーターは `orch` を指定する。

   ```powershell
   node "<このスキル>/scripts/run-isolated.mjs" check --scratch "<作業場所>"
   $testExit = $LASTEXITCODE
   ```

2. 実行ごとに作業場所の下に新しいフォルダができる。テストには、そのフォルダを `TEMP`・`TMP`・`TMPDIR` に、配下の `data/` を `CRUNCH_DATA_DIR` に渡す。`server-test.js` は `TEMP` などを参照して専用のデータフォルダを作る。`CRUNCH_KERNEL_FETCH=off` でカーネルの取得を止める。
3. 表示されたパスの `test.log` に標準出力と標準エラーが入る。終了コードは `exit-code.txt` に残る。失敗時はログの先頭で Node のエラー行を探す。一時フォルダや環境変数のエラーなら設定を確認し、テスト項目の失敗なら該当する行を確認する。秘密の値は報告に含めない。

## テスト用ポートが使用中のとき

1. 固定ポートのテストを流す前や、ログに `EADDRINUSE` が出たときは、テストの設定やエラーに出た番号を確かめる。たとえば 3978 を使う場合は次のコマンドを流す。`FREE` は終了コード 0、`IN USE` は 1、確認できなかった場合は 2。

   ```powershell
   node "<このスキル>/scripts/check-port.mjs" 3978
   ```

2. `IN USE` なら、Windows では `Get-NetTCPConnection -LocalPort 3978 -State Listen | Select-Object LocalAddress, OwningProcess` で待ち受け中の PID を見る。テスト用サーバーを自分で起動するときは、起動時に受け取った PID と開始時刻を記録する。
3. ポートの PID と現在の開始時刻が記録と一致する場合だけ、`Stop-Process -Id <記録したPID>` で前回の自分のテスト用プロセスを止める。起動元が確認できないプロセスは残す。コマンド行の文字で停止対象を探さない。停止した PID と、残した PID があればその理由を報告する。
4. 同じコマンドで再確認し、`FREE` になったら、失敗したテストだけを同じ条件で流す。使用中のままなら、テストにポート指定がある場合は空きポートを使う。テストの終了コードと、再実行のログにポート衝突が出たかを確認する。

## 変えた場所ごと

| 変えた場所 | 流すもの |
|---|---|
| `server/`（セッション、ハーネス、承認、API） | `run-isolated.mjs server`（`server-test.js`） |
| `server/gm/` と GameMaster の検査（リポジトリの scripts フォルダの lib にある `gm-checks.mjs`） | まず `gm-run.mjs`（下の節）。通ったら `run-isolated.mjs server` |
| `server/orchestrator/`、RAID、PARTY | `run-isolated.mjs orch`（`server-test.js --orch`） |
| `web/js/arena.js`、`audio.js`、`fx.js`、`economy.js`（ARENA の演出・音・Cr） | `simulate.js` |
| 画面の見た目（`web/*.css`、画面の JS） | スキル `screen-check`（`npm run shot`）。広く変えたら `SWEEP_ONLY=<画面> npm run sweep` |
| `kernel/` | `npm run kernel` と `kernel-test.mjs` |
| 秘密の値が入りそうな変更（設定、ログ、例の文） | `npm run secrets`（secrets-check.js） |
| 全部（カーネル・RAID の中身を変えたとき） | `npm test` |

## GameMaster の検査だけを流す

`server-test.js` は全部で数分かかる。GameMaster（`server/gm/`）を直している間は、GameMaster の検査（リポジトリの scripts フォルダの lib にある `gm-checks.mjs`）だけを、このスキルの `scripts/gm-run.mjs` で流す。runner を作業場所に毎回書かない。

1. モードを選ぶ。
   - `unit`: `gmUnitChecks` をこのプロセスで流す。数秒。ツールの一覧、承認の段階、プロンプトの文を変えたとき。
   - `server`: 一時サーバー（モックのモデル、偽の CLI、OS の一時フォルダのデータ）で `gmServerChecks` を流し、1回再起動して `gmRestartChecks` も流す。数分。子のセッション、通知、BOSS、MCP を変えたとき。
   - `all`: `unit` のあとに `server`。
2. 流す。`--out` は作業場所（scratch）の絶対パス。リポジトリの中は拒否される。

   ```sh
   node <このスキル>/scripts/gm-run.mjs --repo . --mode unit --out <作業場所>/gm
   node <このスキル>/scripts/gm-run.mjs --repo . --mode server --out <作業場所>/gm --show "in FULL"
   ```

   - 最初に `server/gm/*.js` と `gm-checks.mjs` へ `node --check` を流す。1つでも構文エラーなら `SYNTAX FAIL <ファイル>` を出し、サーバーを立てずに終了コード 1 で止まる。同じフォルダで別の作業がそのファイルを書きかけのこともある。自分の変更でなければ、そのファイルは直さず、報告して待つ。
   - ポートは 4100〜4179 の空きを選ぶ。`--port` で指定もできる。3939 は拒否される。
   - `--show <正規表現>` で、合う PASS の行も表示する（例 `"in FULL"`）。
   - 再起動の部分を飛ばすときは `--no-restart`。
3. 結果を見る。画面には FAIL の行と、最後に `checks N, PASS N, FAIL N` が出る。全部の行は `<out>/gm-<モード>-<時刻>.log`、サーバーの出力は同じ名前の `.server.log` に残る。終了コードは 0 が全部通った、1 が失敗あり、2 が引数の誤り。
4. サーバーが起動中に止まった（`server exited 1 while starting`）ときは、`.server.log` の末尾を見る。
5. 後片付けは runner がする。止めるのは自分が起動したサーバーの PID だけ（Windows は `taskkill /PID <pid> /T` で偽の CLI ごと）。一時フォルダは消す。残して中を見たいときは `--keep-temp`。ログは `--out` に残る。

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
- `server-test.js` は 4100〜4179 番から空きポートを選ぶ。3939 には触らない。
- 失敗したら、出力をそのまま報告する。直さずに「通った」と書かない。
- 時間のかかるテスト（`server-test.js` は数分）は、裏で流してよい。
