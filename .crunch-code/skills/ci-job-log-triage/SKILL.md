---
name: ci-job-log-triage
description: GitHub Actions の run で落ちたジョブを一覧し、失敗したジョブごとのログを scratch に保存して、FAIL・##[error]・Error・threw・Process completed の行と落ちた手順を抜き出し、Windows だけ・Linux だけ・両方の表にする。CI が赤のとき、原因の仮説を立てる前に使う。gh run view --json jobs・--job --log・grep・cut を毎回手で組まずに scripts/triage.mjs を使う。sweep の失敗は ci-sweep-triage を使う。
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

5. ユーザーへの報告は、表（失敗 × Windows / Linux）と、失敗ごとに原因の仮説を1行。`both` はコードの誤り、`<OS> only` は OS の差（パス、改行、ブラウザ、ポート）を先に疑う。

## やらないこと

- ログの全文を画面や報告に貼らない。ログにはリポジトリ名などが入っている。キーの行だけを使う。
- ログをリポジトリの中（相対パス）に保存しない。`CRUNCH_SCRATCH` が無いときは `--out` で scratch の場所を渡す。
- run の再実行（`gh run rerun`）やプッシュはしない。頼まれたときだけ。

## 関係するスキル

- sweep（画面はみ出し検査）の失敗: ci-sweep-triage
- Linux だけで落ちるものを手元で再現: wsl-linux-ci-repro
- 落ちた CI ステップだけを流し直す: precommit-overlay-test（scripts/rerun-steps.mjs）
- Windows で CDP が ECONNREFUSED: headless-cdp-launch-check
