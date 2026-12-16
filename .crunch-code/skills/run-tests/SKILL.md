---
name: run-tests
description: Crunch Code のコードを変えたあと、変更箇所に合うテストを選び、一時環境で流して終了コードとログを残す。CI と同じステップを手元で流すときは scripts/ci-local.mjs を使い、テスト用ポートの衝突は scripts/check-port.mjs で確かめる。GameMaster（server/gm/）を直している間は、リポジトリの scripts フォルダの lib にある gm-checks.mjs の検査だけを scripts/gm-run.mjs で流す（unit・server・all、構文の確認と一時サーバーの後片付けつき）。server-test.js の単体検査の群（inflight・gm・skills など）だけを流すときは、scripts/units.mjs が TEMP を隔離し CRUNCH_DATA_DIR を外して流し、FAIL と群ごとの件数の行だけを出す。テストやスキルのスクリプトが本物のデータフォルダ（~/.crunch-code）に書かないかは、scripts/write-audit.mjs で書き込みの呼び出しと書き先の定義を行番号つきの表にして確かめ、直したあと --compare で前後を比べる。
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

表の「リポジトリの scripts フォルダにある X」は、リポジトリの直下から `node` で流す（例: scripts フォルダの `sh-test.mjs` なら、`node` にそのリポジトリ内のパスを渡す）。`units.mjs`・`gm-run.mjs`・`run-isolated.mjs`・`write-audit.mjs`・`ci-local.mjs` はこのスキルの scripts にある。

| 変えた場所 | 流すもの |
|---|---|
| `server/`（セッション、ハーネス、承認、API） | `run-isolated.mjs server`（`server-test.js`。単体で絞るときは `--carry`・`--media`・`--casino`・`--storage`・`--outcome`、オーケストレーターを省くときは `--no-orch`） |
| 単体検査の群がある場所（キュー・steer は `inflight`、スキルは `skills`、承認・禁則は `rules`・`keys`・`perm` など） | まず `units.mjs <群> --os-temp`（下の節）。通ったら `run-isolated.mjs server` |
| `server/session-files.js`・`server/session-disk.js` | リポジトリの scripts フォルダにある `session-store-test.mjs`（`--server` でサーバー込み） |
| `server/sh/`・`shell/` | リポジトリの scripts フォルダにある `sh-test.mjs`・`guard-rust-test.mjs`・`fs-img-rust-test.mjs` |
| `desktop/`・`CRUNCH_SUPERVISOR=desktop` | リポジトリの scripts フォルダにある `desktop-test.mjs`（Windows なら `desktop/` で `cargo clippy`・`cargo test` も） |
| `server/harness/acp.js`（READ・Antigravity 選択肢カード） | リポジトリの scripts フォルダの lib にある `acp-checks.mjs` |
| `server/harness/proc-tree.js`（STOP 時の孫プロセス停止） | リポジトリの scripts フォルダにある `harness-abort-test.mjs` |
| `server/harness/codex.js`（read-only サンドボックス案内） | リポジトリの scripts フォルダにある `codex-sandbox-test.mjs` |
| `server/slot.js` | リポジトリの scripts フォルダにある `slot-sim.mjs`（`--check` を付ける） |
| `server/gm/` と GameMaster の検査（リポジトリの scripts フォルダの lib にある `gm-checks.mjs`） | まず `gm-run.mjs`（下の節）。通ったら `run-isolated.mjs server` |
| `server/orchestrator/`、RAID、PARTY | `run-isolated.mjs orch`（`server-test.js --orch`） |
| `web/js/arena.js`、`audio.js`、`fx.js`、`economy.js`（ARENA の演出・音・Cr） | `simulate.js` |
| 画面の見た目（`web/*.css`、画面の JS） | スキル `screen-check`（`npm run shot`）。広く変えたら `SWEEP_ONLY=<画面> npm run sweep` |
| `kernel/` | `npm run kernel` と `kernel-test.mjs` |
| テスト・スキルのスクリプトの書き込み、データフォルダの扱い（リポジトリの scripts フォルダの lib にある `test-env.mjs`・`test-paths.mjs`） | `write-audit.mjs`（下の「本物のデータフォルダに書かないか」の節） |
| 秘密の値が入りそうな変更（設定、ログ、例の文） | `npm run secrets`（secrets-check.js） |
| 全部（カーネル・RAID の中身を変えたとき） | `npm test` |

## 単体検査の群だけを流す（units.mjs）

`server-test.js` の単体検査（サーバーを立てずに、このプロセスで流す検査。リポジトリの scripts フォルダの lib にある `*-checks.mjs` の `*UnitChecks`）を、群を選んで流す。全部で約1分、群1つなら数秒。run-units.mjs を作業場所に毎回書かない。TEMP の設定、`CRUNCH_DATA_DIR` を外すこと、grep と cut はスクリプトがする。

1. 群の名前を確かめる。`all` は全部の群。

   ```sh
   node <このスキル>/scripts/units.mjs --list
   ```

   `datadir keys perm signin pass rules suggest backstage crunch acp-agents backdrop skills inflight question gm diagnostics outcome session-store casino slot storage`
2. 流す。リポジトリの直下から流し、`--scratch` は作業場所（scratch）の絶対パス（Windows 形式でも `C:/...` でもよい）。リポジトリの中は拒否される。

   ```sh
   node <このスキル>/scripts/units.mjs inflight gm skills --os-temp --scratch <作業場所>/units
   ```

   - 子の node に、`TEMP`・`TMP`・`TMPDIR` を一時フォルダにして、`CRUNCH_DATA_DIR` を外して渡す。データフォルダは `test-env.mjs` が一時フォルダの中に作る。`CRUNCH_CLI_SKILLS=off`・`CRUNCH_SKILLS_FIND=off`・`CRUNCH_KERNEL_FETCH=off` も付ける。
   - **`--os-temp` を付ける。** 付けないと一時フォルダは作業場所の中にできる。作業場所は `~/.crunch-code` の中なので、パスを調べる検査が2つ落ちる（gm の「a write in another folder is refused」、skills の「the data folder: ... pass」）。どちらもコードの誤りではない。`--os-temp` を付けると、一時フォルダは OS の一時フォルダにでき、ログだけが作業場所に残る。
   - 長い行は `--width <n>`（既定 200 文字）で切る。ほかの行も見たいときは `--show <正規表現>`。一時フォルダを残して中を見たいときは `--keep`。
3. 結果を見る。画面には次の行だけが出る。
   - `FAIL [<群>] <検査の文>`（群が例外で止まったときは `FAIL [<群>] threw: ...`）
   - `<群>: done, N checks, M failed`
   - `node vX: N checks, M failed`（使った Node の版も出る）
   - `exit N`、`failed groups: <群>`、`log: <ログのパス>`

   全部の行は `<作業場所>/units/units-XXXX/units.log`、終了コードは同じフォルダの `exit-code.txt` に残る。終了コードは 0 が全部通った、1 が失敗あり、2 が引数の誤り。切れた FAIL の行は、ログで全文を読む。
4. 報告する。終了コードと、残った FAIL の群と行を、そのまま書く。単体で通っても、サーバーを使う検査（`*ServerChecks`）は流れていない。サーバーの部分を変えたら、上の表のとおり `run-isolated.mjs server` も流す。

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

## テストが本物のデータフォルダに書かないかを確かめる

テストやスキルのスクリプトを足した・直したとき、データフォルダの扱い（リポジトリの scripts フォルダの lib にある `test-env.mjs` と `test-paths.mjs`）を変えたときに使う。grep と変数の定義を手で読み直さずに `scripts/write-audit.mjs` を使う。読むだけで、何も流さない。

1. 表を出し、比較用に保存する。保存先は作業場所（scratch）。リポジトリの中は拒否される。

   ```sh
   node <このスキル>/scripts/write-audit.mjs --save <作業場所>/write-audit-before.json
   ```

   - 調べるのは `scripts` と `.crunch-code/skills` の `.js`・`.mjs`。`--dirs` で変えられる。
   - 拾う呼び出しは `rmSync`・`writeFileSync`・`unlinkSync`・`renameSync`・`mkdirSync`・`cpSync`・`appendFileSync`・`createWriteStream` などと、`fsp.` / `fs.promises.` の同じ名前のもの。
   - 1行ずつ、分類・ファイルと行・呼び出し・書き先の引数・引数の名前の定義（`名前@行=右辺`、3段まで）が出る。最後に分類ごとの件数が出る。
2. 分類を見る。上から順に、最初に当てはまるものになる。

   | 分類 | 意味 | すること |
   |---|---|---|
   | `GUARDED` | `testPath(`・`TEST_DATA_DIR`・`mustBeTestDir(` を通る | なし |
   | `DATA` | データフォルダの定数（`DATA_DIR`・`GM_ROOT`・`SKILLS_DIR` など、`homedir`）を使い、そのファイルが `test-env.mjs` の後に動かない | 直す（手順 4） |
   | `DATA-ENV` | 同じ定数を使うが、`test-env.mjs` を最初に import するか `checkDataDir()` を呼ぶファイル（またはそこから import されるファイル） | 定義の列を読み、一時フォルダか確かめる |
   | `TEMP` | `tmpdir`・`mkdtemp`・`TEMP`・`scratch`・`--out` | なし |
   | `ARG` | コマンド行で渡すパス（`opt(...)`・`argv`） | 既定値が本物のデータフォルダでないか見る |
   | `REPO` | `ROOT`・`__dirname`・`import.meta.url` | リポジトリに書いてよいものか見る |
   | `?` | 定義をたどれない | 定義を手で読む |

   見るだけなら `--only DATA,DATA-ENV,?` で絞る。終了コードは `DATA` が 0 件なら 0、1 件以上なら 1、引数の誤りは 2。
3. `DATA-ENV` と `?` の行は、定義の列に出た行番号でファイルを開き、書き先が環境変数（`CRUNCH_DATA_DIR`・`TEMP`）か `os.tmpdir()` から来ているかを確かめる。文字の照合だけで判定しているので、行は「読む場所の目印」で、証明ではない。
4. 本物のデータフォルダを指す行があれば直す。
   - サーバーのモジュールを読むテストは、リポジトリの scripts フォルダの lib にある `test-env.mjs` を最初の import にする（`server/settings.js` は `DATA_DIR` を読み込みのときに1回だけ決める）。サーバーのモジュールを読み終えたら `checkDataDir()` を呼ぶ。
   - データフォルダから消す・書くパスは `testPath(p)` に通す。
   - 決まりは `docs/testing.md` の「テストのデータフォルダ」にある。
5. 直したら、同じ表をもう一度出して前と比べる。

   ```sh
   node <このスキル>/scripts/write-audit.mjs --compare <作業場所>/write-audit-before.json --only DATA,DATA-ENV
   ```

   `gone`（消えた行）・`new`（増えた行）・`changed`（分類が変わった行）と、分類ごとの件数の `前 -> 後` が出る。行番号がずれても、ファイル・呼び出し・引数が同じなら同じ行として比べる。`DATA` が 0 件で、増えた行が意図どおりなら終わり。そのあと、変えたテストを上の節の手順で流す。

## CI と同じステップを手元で流す

CI（`.github/workflows/test.yml`）のステップを、作業ツリーのまま順に流す。ステップごとのログと summary を作る。スクリプトを自分で書かずに `scripts/ci-local.mjs` を使う。プッシュの前に CI の結果を手元で見たいとき、CI が落ちたのに原因がわからないときに使う。全部で数十分かかる。

1. 流すステップを確かめる。何も流さない。

   ```sh
   node <このスキル>/scripts/ci-local.mjs --list --split
   ```

   - `--split` は `npm test` の中身（構文、秘密の値、言葉、演出、カーネル、サーバー）を 1 つずつのステップに分ける。どこで落ちたかがわかる。ワークフローの各ステップに `env:`（例: `CRUNCH_TEST_NO_ORCH=1`）があればそのまま引き継ぐ。
   - `git config --global` のステップは流さない（自分の git の設定が変わる）。
   - `kernel-release.mjs place` と `sh-release.mjs place` は流さない（ローカルにバイナリを書く）。要るときだけ `--with-place` を付ける。
   - Rust / `crunch-sh` / `desktop` のワークフローを流すときは `--workflow .github/workflows/sh.yml` を付ける（`working-directory` と `if: runner.os == ...` に従ってこの OS のステップだけを流す）。
2. 流す。ログの置き場所は作業場所（scratch）にする。リポジトリの中にしない。時間がかかるので裏で流してよい。

   ```sh
   node <このスキル>/scripts/ci-local.mjs --split --out <作業場所>/ci-local
   ```

   - 一部だけ流すときは `--only 3,5`（番号は `--list` のもの）。
   - スクリプトは前後の `git status --short` を比べる。違えば `git status: CHANGED` と出る。同じフォルダで別のセッションが動いていると、その変更でも CHANGED になる。`git-status-before.txt` と `git-status-after.txt` を見比べて、どちらの変更かを確かめる。
3. 結果を見る。`summary.txt` に、ステップごとの `ok` / `FAIL`、終了コード、秒数と、ログの `FAIL` / `✗` / `warn` の行が出る。ログは `step-NN.log`。
4. 報告する。summary をそのまま示す。落ちたステップは、ログの該当行を引く。ファイルは直さず、コミットもしない。

CI との違い: 手元は Windows と手元の Node で流れる。CI は ubuntu-latest と Node 22。手元で通って CI で落ちるときは、個人スキル `wsl-linux-ci-repro`（ある環境なら）を使う。

## 守ること

- テストで本物のモデルや API を呼ばない。偽の CLI（`scripts/fixtures/`）とモックを使う。
- `server-test.js` は 4100〜4179 番から空きポートを選ぶ。3939 には触らない。
- 失敗したら、出力をそのまま報告する。直さずに「通った」と書かない。
- 時間のかかるテスト（`server-test.js` は数分）は、裏で流してよい。
