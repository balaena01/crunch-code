---
name: ci-sweep-triage
description: CI（GitHub Actions の test）で npm run sweep（スマホ幅・折りたたみ幅の画面はみ出し検査）が落ちたとき、落ちた run のコミットと時刻、HEAD がその後の修正を含むかを確かめ、落ちたコミットのコピーと HEAD で同じ sweep と要素の計測を流して「前 → 後」で並べ、直ったかどうかを報告する。CI の sweep が赤のとき、「もう直っているか」を確かめたいときに使う。gh run list・git log・git archive・SWEEP_ONLY の組み立てを毎回手で組まずに scripts/triage.mjs を使う。
metadata:
  crunch-icon: "🐛"
---

# CI の sweep 失敗を、直ったかどうかまで手元で確かめる

リポジトリの sweep（`npm run sweep`。本体はリポジトリの sweep.mjs）は、テスト用のサーバーとヘッドレスの Chrome / Edge で全画面を開き、はみ出し（OUT、SIDEWAYS、CLIPPED、SQUEEZED など）を数える。CI で落ちたら、まず「その後のコミットで直っていないか」を確かめる。直っていたと分かるまでの時間を短くするのがこのスキルの目的。

スクリプトは `scripts/triage.mjs`（このスキルのフォルダ）。git と gh は execFile で動かす。モデルは呼ばない。ポート 3939 には触らない（sweep は 4300〜4599、計測は 3960〜3990 の自分のサーバーを使う）。

## 手順

1. 落ちた run と、その後のコミットを見る（読むだけ）。

   ```
   node <skill>/scripts/triage.mjs ci
   ```

   - 出るもの: run の id と時刻、headSha、sweep の結果行、落ちた画面（`✗ 390×844 switcher`）と問題の行（`SQUEEZED ... 54x44`）、HEAD がそのコミットを含むか、その後のコミット（`*` は web/ か sweep.mjs を変えたもの）、次に流す compare のコマンド。
   - sweep 以外で落ちた run（macOS の kernel が止まった、など）は `skip run ...` と出して飛ばす。特定の run は `--run <id>`。
   - HEAD が落ちたコミットそのものなら、まだ修正はない。原因を探す仕事に移る。

2. 落ちたコミットと HEAD で、同じ画面だけ sweep を流す。

   ```
   node <skill>/scripts/triage.mjs compare --sha <落ちたコミット> --only <画面の名前> --out <作業場所>/triage
   ```

   - `--out` は Crunch Code が伝える作業場所（scratch）。リポジトリの中は断る。
   - 落ちたコミットと HEAD を `git archive` でコピーし、両方で `SWEEP_ONLY=<画面> SWEEP_LANG=en` の sweep を流す（CI のブラウザは英語なので en が既定）。1画面で 1回 30〜40 秒。
   - 作業ツリーの未コミットの変更も入れて試すときは `--worktree`（「新」がリポジトリのフォルダになる）。
   - 最後の `verdict` 行を見る。
     - `fixed`: 旧が CI と同じに落ち、新が通る。
     - `both pass here`: 手元では旧も通る。CI（Linux）とフォントや文字幅が違うのが多い。3 で値を比べるか、個人スキルの `wsl-linux-ci-repro`（ある環境なら）で Linux で流す。
     - `the new one still fails`: まだ直っていない。

3. 落ちた要素の幅・高さ・判定の値を前後で並べる（手元で再現しないとき、直し方の効きを数字で見るとき）。

   ```sh
   # Git Bash / Linux / macOS
   TRIAGE_SEL="#switcher .sw-new" TRIAGE_QUERY="?switcher" \
     node <skill>/scripts/triage.mjs compare --sha <落ちたコミット> --only switcher \
     --check <skill>/scripts/measure.mjs --out <作業場所>/triage
   ```
   ```powershell
   # PowerShell (Windows)
   $env:TRIAGE_SEL="#switcher .sw-new"; $env:TRIAGE_QUERY="?switcher"
   node <skill>/scripts/triage.mjs compare --sha <落ちたコミット> --only switcher --check <skill>/scripts/measure.mjs --out <作業場所>/triage
   ```

   - `scripts/measure.mjs` は test-server-scenario スキルの `scenario.mjs --check` 用のモジュール。390×844（スマホ）・720×620・890×626（折りたたみ）・1440×900 で要素を測り、幅 `w`・高さ `h`・文字の大きさ・SQUEEZED の判定（幅 56px 未満で、高さが文字の 3.2 倍を超える）・右にはみ出すかを出す。
   - 違う値には `*` が付く。例: `390x844: *w 60.4 -> 68.4`。CI の問題の行（`54x44`）と比べ、しきい値の 56px からどれだけ離れたかを見る。
   - ほかの値が要るときは measure.mjs を作業場所にコピーして足す。リポジトリには置かない。
   - `TRIAGE_QUERY` は sweep.mjs が画面を開くときのクエリ（`?switcher`、`?shop` など。リポジトリの sweep.mjs にある screens の表）。

4. HEAD で全部の画面を英語と日本語で流して、報告する。

   ```
   node <skill>/scripts/triage.mjs full --out <作業場所>/triage
   ```

   - 1言語 5〜10 分。ログは `sweep-full-<sha>-en.log` と `-ja.log`。ツールの時間制限より長いので、バックグラウンドで流して終わりを待つ（`--timeout` の既定は 600 秒）。
   - 出るもの: 言語ごとの ok の件数、結果行、落ちた行。

## 報告に書くこと

- 落ちた run の id・コミット・時刻と、落ちた画面と問題の行。
- 直したコミット（`ci` の `*` のうち、その画面を変えたもの）。
- compare の旧と新の結果、計測の「前 → 後」の値。
- full の en と ja の ok の件数と、落ちた行（なければ「なし」）。
- 手元で再現しなかったときは、そう書く。「直った」と書くのは、旧が落ちて新が通ったとき、または計測の値がしきい値を越えて離れたときだけ。

## しないこと

- ポート 3939 のサーバーを止めない。sweep と計測のサーバーはスクリプトが自分で起動して止める。
- コピーやログをリポジトリの中に作らない（`--out` は作業場所）。
- 本物のモデルを呼ばない（sweep と scenario.mjs は偽の CLI とモックで動く）。
- 再実行（`gh run rerun`）やコミットは、頼まれたときだけ。
