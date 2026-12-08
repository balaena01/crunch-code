---
name: split-stage-replay
description: 大きい JS ファイルを分ける作業（main.js の M0・M1 など）で、未コミットの段を、作業場所（scratch）に作った別の git に段ごとにコミットし直し、各段を「HEAD = 前の段」として split-check --moved で確かめる。HEAD の複製、改行設定（core.autocrlf）をそろえること、ツリー一致の確認、段のファイルだけのコミット、node --check、split-check の実行を scripts/stage-replay.mjs で行う。複数の段が作業ツリーにたまっていて、1段ずつ検査したいときに使う。リポジトリは変えない。
metadata:
  crunch-icon: "🌿"
---

# 分けの段を、別の git で段ごとに作り直す

作業ツリーに M0・M1 のような段がまとめて未コミットで残っていると、`split-check --moved` は HEAD とだけ比べるので、段ごとに確かめられない。
このスキルは、作業場所に別の git を作り、前の段までを順にコミットしてから、今の段を検査する。リポジトリのファイルと git は変えない。

スクリプトはリポジトリのフォルダで流す（`--repo` の既定は今のフォルダ）。`--dir` は作業場所の中のフォルダにする。リポジトリの中は拒否される。

## 手順

1. 別の git を作る。HEAD を複製し、`replay` という枝で取り出す。

   ```
   node <このスキル>/scripts/stage-replay.mjs init --dir <scratch>/replay
   ```

   - 中身は `git clone --no-checkout` と `checkout`。履歴も入るので、`--rev HEAD~1` なども使える。
   - `core.autocrlf` は本物のリポジトリと同じ値にする（既定）。値が食い違うと、コピーしたファイルが改行だけで「変更あり」になる（前に一度これで失敗した）。
   - 最後に verify が自動で流れる。`tree ... same`、`differing paths: 0`、`replay status ...: 0` を確かめる。違えば先へ進まない。
2. 前の段までを、段ごとにコミットする。段で変えたファイルだけを `--files` に並べる。

   ```
   node <このスキル>/scripts/stage-replay.mjs commit --dir <scratch>/replay \
     --files web/js/main.js,web/js/app-state.js,docs/architecture.md \
     --msg "Split: move main.js's shared state to app-state.js (#8, stage M0)"
   ```

   - コピー元の既定は作業ツリー。段の途中の版を別のフォルダに残してあるときは `--from <そのフォルダ>` を付ける。
   - コピー元に無いファイルは、別の git から消す（git rm）。
   - .js / .mjs は node --check をかけ、FAIL ならコミットしない。
   - 作業ツリーの main.js が、もう次の段まで進んでいるときは、その段の版を `--from` で渡す。作業ツリーのまま入れると、段が混ざる。
   - その段が本物のリポジトリにコミット済みなら、`--expect <そのコミット>` を付けると、ツリーが同じかを確かめる（違えば exit 1）。
3. ツリーと改行を確かめる（いつでも流せる）。

   ```
   node <このスキル>/scripts/stage-replay.mjs verify --dir <scratch>/replay --rev <比べるコミット>
   ```

   - `index with CRLF` が別の git だけで増えていたら、改行の取り違え。
   - `replay status` に、改行だけ違うファイルが出たときは `renormalize` を流してから verify し直す。

   ```
   node <このスキル>/scripts/stage-replay.mjs renormalize --dir <scratch>/replay
   ```

4. 今の段を、前の段を HEAD として検査する。

   ```
   node <このスキル>/scripts/stage-replay.mjs moved --dir <scratch>/replay --file web/js/main.js \
     --into web/js/toast.js,web/js/quest-log.js --files web/style.css
   ```

   - 作業ツリーの `--file`・`--into`・`--files` と、リポジトリの scripts フォルダにある split-check.mjs を別の git にコピーし（コミットしない）、node --check のあと、別の git の中で `split-check <file> --moved --rev HEAD` を流す。終了コードは split-check のもの。
   - split-check は自分の置き場所の git を読むので、別の git にコピーした split-check を使う。リポジトリの split-check をそのまま流すと、本物の HEAD と比べてしまう。
   - `warn ... is declared at the top` が多くて読みにくいときは、出力から外して読む。
   - 結果が ok なら、手順 2 でその段をコミットし、次の段へ進む。
5. 報告する。段ごとに、verify の tree の一致と、split-check の ok / FAIL の行をそのまま書く。FAIL は直さずに報告する。

## してはいけないこと

- `--dir` をリポジトリの中にしない。別の git は作業場所に作る。
- 本物のリポジトリで commit・add・config をしない。このスクリプトの git は、clone の読み出し以外、別の git の中だけで動く。
- 段が混ざったファイル（次の段まで進んだ main.js など）を、そのまま前の段としてコミットしない。
- 別の git の検査結果を、本物のリポジトリのコミットと取り違えない。報告では「作業場所の別の git で」と書く。
