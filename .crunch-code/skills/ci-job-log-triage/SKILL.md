---
name: ci-job-log-triage
description: GitHub Actions の run で落ちたジョブを一覧し、失敗したジョブごとのログを scratch に保存して、FAIL・##[error]・Error・threw・Process completed の行と落ちた手順を抜き出し、Windows だけ・Linux だけ・両方の表にする。CI が赤のとき、原因の仮説を立てる前に使う。赤が何回か続いているときは、先に scripts/first-red.mjs で run 履歴から最後の成功と最初の失敗を探し、その間のコミットを落ちたジョブが読むパスに絞り、落ちた手順が成功のときの workflow にもあったかを確かめる。gh run list・gh run view --json jobs・--job --log・git log・git show・grep・cut を毎回手で組まずに scripts/triage.mjs と scripts/first-red.mjs を使う。sweep の失敗は ci-sweep-triage を使う。
metadata:
  crunch-icon: "🐙"
---

# CI の失敗ジョブのログを切り分ける

読むだけのスキル。リポジトリは変えない。ログは `$CRUNCH_SCRATCH/ci-logs/<run>/` に保存する（リポジトリの中には書かない）。

## 手順

1. 落ちた run を流す。run id を省くと、今のブランチの workflow `test` の、いちばん新しい失敗の run を使う。

   ```
   node scripts/triage.mjs <run-id>
   node scripts/triage.mjs --branch dev --workflow test
   ```

   ジョブの一覧だけ見るときは `--list`（何も保存しない）。

2. 出力を上から読む。
   - `RUN`: コミット（短い sha）・ブランチ・時刻。HEAD がその後の修正を含むかは `git log --oneline <sha>..HEAD` で見る。
   - `JOBS`: ジョブの id・結論・落ちた手順。
   - `== <ジョブ>`: OS、保存したファイル名、落ちた手順、キーの行（行番号つき、`--width` 文字で切る）。
   - `OS DIFF`: 落ちた手順と FAIL・threw の行を、パスと時間を伏せて比べた表。`windows only` / `linux only` / `both`。

3. `X only` の行に `(step not run in: …)` が付いていたら、そのジョブではその手順が走っていない（前の手順で落ちて skipped）。その OS で通るとは言えない。仮説では「未確認」と書く。

4. キーの行で足りないときは、保存したログを直接読む。行番号は出力のものを使う。

   ```
   grep -n "ECONNREFUSED\|chrome" "$CRUNCH_SCRATCH/ci-logs/<run>/<job-id>-<name>.log" | cut -c1-220 | head -40
   sed -n 380,410p "$CRUNCH_SCRATCH/ci-logs/<run>/<job-id>-<name>.log" | cut -c1-220
   ```

   決まった言葉を足して流し直すときは `--grep "ECONNREFUSED|9710"`。保存済みのログを通信なしで読み直すときは `--from "$CRUNCH_SCRATCH/ci-logs/<run>"`。

5. 赤が 2回以上続いているとき、または「いつから赤いか」が分からないときは、仮説の前に最初に赤くなったコミットを絞る。

   ```
   node scripts/first-red.mjs
   node scripts/first-red.mjs --branch dev --workflow test --paths web/js,scripts,server,.github/workflows
   ```

   - `RUNS`: 直近 30 件（`--limit`）の run。`LAST GREEN` と `FIRST RED` の印を見る。queued・cancelled は境目に使わない。
   - `FAILED JOBS`: 最初に赤くなった run の落ちたジョブと手順。今の赤と同じ手順か比べる。違う手順なら、別の失敗が重なっている。
   - `COMMITS`: `git log <成功sha>..<失敗sha> -- <paths>` の結果。既定のパスは web/js・scripts・.github/workflows。0 件なら `OTHER COMMITS` の上のフォルダを見て、落ちたジョブが読むもの（`npm test` なら server/ も）を `--paths` に足して流し直す。
   - `WORKFLOW AT GREEN`: 成功のコミットの workflow ファイル（`git show <成功sha>:.github/workflows/test.yml`）に、落ちた手順があったか。`NEW` なら「手順が増えて初めて走った」ので、コードの変更より手順そのものを先に疑う。`EXISTED` で範囲のコミットも 0 件なら、ランナーの更新や外の依存を疑う。
   - 境目の run が 30 件より前なら `--limit 100`。sha が手元に無いと言われたら `git fetch` してから流し直す。範囲を手で決めるときは `--green <sha> --red <sha>`。

6. 絞ったコミットの差分（`NEXT` に出る `git diff <成功>..<失敗> -- <paths>`）と、手順 2 のキーの行を照らす。当たりを付けたら、手元で同じテストを流して再現する（run-tests スキル。Linux だけの失敗は wsl-linux-ci-repro）。再現する前に「原因はこれ」と書かない。

7. ユーザーへの報告は、表（失敗 × Windows / Linux）と、最初に赤くなったコミット（あれば）と、失敗ごとに原因の仮説を1行。`both` はコードの誤り、`<OS> only` は OS の差（パス、改行、ブラウザ、ポート）を先に疑う。

## やらないこと

- ログの全文を画面や報告に貼らない。ログにはリポジトリ名などが入っている。キーの行だけを使う。
- ログをリポジトリの中（相対パス）に保存しない。`CRUNCH_SCRATCH` が無いときは `--out` で scratch の場所を渡す。
- run の再実行（`gh run rerun`）やプッシュはしない。頼まれたときだけ。
- 古い版を見るために `git checkout <sha>` や `git stash` をしない。作業ツリーが変わる。`git show <sha>:<path>` で読む（first-red.mjs も読むだけ）。

## 関係するスキル

- sweep（画面はみ出し検査）の失敗: ci-sweep-triage
- Linux だけで落ちるものを手元で再現: wsl-linux-ci-repro
- 落ちた CI ステップだけを流し直す: precommit-overlay-test（scripts/rerun-steps.mjs）
- Windows で CDP が ECONNREFUSED: headless-cdp-launch-check
