---
name: precommit-overlay-test
description: コミットの前に、HEAD の別の作業場所（git worktree add --detach）を scratch に作り、作業ツリーの未コミットの変更を git diff --binary HEAD のパッチで当て、ローカル専用のファイル（.crunch-code/prohibitions.json など）を除き、コミットする予定の新しいファイルだけを写してから、全体テストを流す。同じフォルダで別のセッションの変更やコミットしないファイルがあるとき、「コミットする中身だけ」でテストが通るかを確かめたいときに使う。作成・除外の確認・当て直し・中身の照合・後片付けを毎回手で組まずに scripts/precommit-overlay.mjs を使う。前の回で落ちた CI ステップ（例 4・9）だけを作業場所で流し直し、前の失敗と「前 → 後」の表で並べるときは scripts/rerun-steps.mjs を使う（カーネルの配置・sh-prep・ci-local --split --only と、工程ごとの開始・終了・終了コード・秒数を summary.txt に書き、最後に ALL DONE）。
metadata:
  crunch-icon: "🧪"
---

# HEAD の別ツリーに作業変更を当てて全体テストする（precommit-overlay-test）

作業ツリーのままテストすると、コミットしないファイル（ローカル専用の設定、別のセッションの新しいファイル）もテストに入る。この手順では、HEAD の別の作業場所に「コミットする予定の変更だけ」を載せてテストする。

スクリプト `scripts/precommit-overlay.mjs` は git を execFile で動かす（シェルを通さない）。コミットはしない。コマンドはリポジトリの直下から流す。

## 1. 何が入るかを確かめる（何も作らない）

作業場所のフォルダは Crunch Code が伝える scratch の下に置く。リポジトリの中には作らない（スクリプトも止める）。

```sh
node <このスキル>/scripts/precommit-overlay.mjs make --dir <scratch>/pre-commit --add <新しいファイル> --dry-run
```

- 出る数: パッチに入る追跡済みの変更、写す未追跡のファイル、写さない未追跡のファイル。
- 除外の既定は `.crunch-code/prohibitions.json`。ほかにも除くものは `--exclude <パス>` を足す（何度でも）。
- **未追跡のファイルはパッチに入らない。** コミットする新しいファイルは `--add <パス>`（フォルダも可）で1つずつ指定する。全部なら `--add-all-untracked`。別のセッションのファイルが混ざるので、`git status` を見てから選ぶ。
- `--dir` のフォルダが既にあると止まる。前の回の残りなら手順 4 の `remove` で消すか、別の名前にする。

## 2. 作業場所を作って当てる

```sh
node <このスキル>/scripts/precommit-overlay.mjs make --dir <scratch>/pre-commit --add <新しいファイル>
```

スクリプトがすること:

1. HEAD を `<dir>-logs/head.txt` に書く。
2. `git diff --binary HEAD -- . ':(exclude)<パス>'` を `<dir>-logs/work.patch` に書く。除外したパスがパッチに残っていたら、作業場所を作らずに止まる（除外の指定の失敗を先に見つける）。
3. `git worktree add --detach <dir> <HEAD>` のあと、作業場所で `git apply` する。失敗したら作業場所を残して止まる。手順 4 の `remove` で消す。
4. `--add` のファイルを写し、一覧を `<dir>-logs/copied-untracked.txt` に書く。
5. 照合（`check`）を流す。

## 3. 照合を見てから全体テストを流す

`make` の最後と、`check` で、変わったパスごとに次の印が出る。中身は `git hash-object` で比べる（改行の変換を同じように通すので、CRLF の差では DIFF にならない）。

| 印 | 意味 |
|---|---|
| `SAME` | 作業ツリーと同じ中身。消したファイルは作業場所でも無い |
| `DIFF` / `MISSING` / `NOT-DELETED` | 作業場所が違う。テストを流さず原因を見る |
| `EXCLUDED` | 除外したので HEAD のまま |
| `EXCL-BUT-SAME` | 除外したが、作業ツリー側も HEAD と同じ中身 |

最後が `CHECK OK` のときだけ先へ進む。「untracked ... NOT copied」の一覧に、コミットするファイルが無いかも見る。あれば `remove` してから `--add` を足して作り直す。作業場所の `git status --short` は `<dir>-logs/worktree-status.txt` にある。

全体テストは作業場所の中で流す。新しい作業場所にはカーネルと `crunch-sh` のバイナリが無い。カーネルは作業場所の scripts フォルダにある `kernel-release.mjs` の `place` で置き、`crunch-sh` は `sh-prep` で用意する。

以下の `<ci-local>` は、run-tests スキルの scripts フォルダにある `ci-local.mjs`（このリポジトリでは `.crunch-code/skills/run-tests` の下）を指す。このスキルには入っていない。

```sh
cd <scratch>/pre-commit/scripts
node kernel-release.mjs place > <scratch>/pre-commit-logs/kernel-place.log 2>&1
cd <リポジトリ>
node <このスキル>/scripts/precommit-overlay.mjs sh-prep --dir <scratch>/pre-commit > <scratch>/pre-commit-logs/sh-prep.log 2>&1
node <ci-local> --repo <scratch>/pre-commit --split --out <scratch>/pre-commit-logs/ci
```

- `sh-prep` は `shell/` に変更が無く、`sourceHash()` が一致する既存のバイナリ（共有の `CARGO_TARGET_DIR` または元リポジトリの `shell/target/release/`）があれば、それを作業場所の `shell/target/release/` へ写して Rust の再ビルドを省く。
- `shell/` に変更があるとき、一致するバイナリが無いとき、`--force-build` を付けたときは、共有の `CARGO_TARGET_DIR`（`--cargo-target`、環境変数 `CARGO_TARGET_DIR`、無ければ scratch 内の `cargo-target`）で `cargo clippy --all-targets --locked -- -D warnings`・`cargo test --locked --workspace`・`cargo build --release --locked` を全部流して配置する。Windows で `desktop/` にも変更があれば、`desktop/` の `cargo clippy`・`cargo test` も同じ `CARGO_TARGET_DIR` で流す。
- その後 `ci-local.mjs --repo <scratch>/pre-commit --split` を流すと、`test.yml` の全ステップ（`npm test` 展開分・`slot-sim`・`acp-checks`・`harness-abort-test`・`codex-sandbox-test`・`desktop-test`・配置済みバイナリでの `sh-test` / `guard-rust-test` / `fs-img-rust-test`・`server-test --orch`・`sweep`）が一括で通る。`sh.yml` 全体を手元で流すときは `--workflow .github/workflows/sh.yml` を指定する。
- ログは scratch に置く。リポジトリの中に書かない。
- テストの途中で作業ツリーを直したら、`remove` して `make` からやり直す（作業場所には自動で入らない）。直したあと `check` を流すと DIFF で分かる。

## 3b. 落ちたステップだけを流し直す

全体テストで落ちたステップ（例 4 と 9）を直したあと、全部をもう一度流さずに、そのステップだけを作業場所で流す。

1. 作業ツリーを直したら、作業場所を作り直す（手順 4 の `remove`、そのあと手順 2 の `make`）。`check` が `CHECK OK` になってから先へ進む。
2. ステップの番号を作業場所の `test.yml` で確かめる。`test.yml` が変わると番号もずれる。

   ```sh
   node <ci-local> --repo <scratch>/pre-commit --list --split
   ```

3. 何を流すかを見る（何も流さない、何も書かない）。

   ```sh
   node <このスキル>/scripts/rerun-steps.mjs --dir <scratch>/pre-commit --prev <前の回の ci>/summary.txt --dry-run
   ```

   - `--prev` だけなら、前の回の `summary.txt` の `FAIL` のステップを流す。番号を自分で選ぶときは `--only 4,9`。
   - カーネルの配置が要らないステップだけなら `--no-place`、`crunch-sh` が要らないなら `--no-sh-prep`。
   - `rerun-steps.mjs` は、既定で `<ci-local>`（run-tests スキルの `ci-local.mjs`）をリポジトリの `.crunch-code/skills/run-tests` の下から探す。別の場所なら `--ci-local <パス>`。

4. 流す。時間がかかるので、シェルの道具のバックグラウンド実行で流し、終わりの知らせを待つ。

   ```sh
   node <このスキル>/scripts/rerun-steps.mjs --dir <scratch>/pre-commit --prev <前の回の ci>/summary.txt
   ```

   スクリプトがすること:

   1. 工程を順に流す: 作業場所の `scripts/` で `kernel-release.mjs place`、`precommit-overlay.mjs sh-prep`、`ci-local.mjs --repo <作業場所> --split --only <番号>`。
   2. 工程ごとに `START`（開始時刻）と `END`（終了時刻・終了コード・秒数・ログのファイル名）を `<dir>-logs/rerun-<時刻>/summary.txt` に書き足す。工程のログは同じフォルダの `kernel-place.log`・`sh-prep.log`・`ci-local.log`。
   3. カーネルの配置か `sh-prep` が落ちたら、`STOP` を書いて `ci-local` を流さない（違う理由で落ちるのを避ける）。
   4. `ci/summary.txt`（ci-local の結果）を出し、`--prev` があれば前の回と並べた表を出す。
   5. 最後の行に `ALL DONE stages-failed=<数>` を書く。

5. `summary.txt` の最後が `ALL DONE` になっていることを見てから報告する。表の印:

   | 印 | 意味 |
   |---|---|
   | `FIXED` | 前は FAIL、今回は ok |
   | `STILL FAIL` | 前も今回も FAIL。`ci/step-<番号>.log` を読む |
   | `NEW FAIL` | 前は ok か無かった、今回は FAIL |
   | `NOT RUN` | 今回は流していない（SKIP） |

   表だけを作り直すときは、次のコマンドを使う。

   ```sh
   node <このスキル>/scripts/rerun-steps.mjs --compare --prev <前の回の ci>/summary.txt --new <今回の ci>/summary.txt
   ```

6. 報告のあと、手順 4 の `remove` で作業場所を消す。ログのフォルダ（`<dir>-logs`）は scratch に残る。

## 4. 後片付け

```sh
node <このスキル>/scripts/precommit-overlay.mjs remove --dir <scratch>/pre-commit
```

- `git worktree list` に載っている作業場所だけを消す（`git worktree remove --force`）。載っていなければ何もしない。
- ファイルが開かれていてフォルダが残ったときは、そう出る。プロセスを名前で探して止めない。残ったフォルダは scratch のふつうのフォルダとして報告する。

## 守ること

- コミット・プッシュはしない。テストの結果と `check` の表を報告し、コミットはユーザーが頼んだときだけ。
- 作業ツリー側のファイルは変えない。`git add -A`・`git stash` は使わない。
- ポート 3939 のサーバーには触らない。テストはテスト用のポートとデータフォルダで動く。
- 報告にキーやトークン、メールアドレスを出さない。
