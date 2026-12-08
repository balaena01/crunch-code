---
name: swarm-probe-run
description: Swarm のモックの試し実行（指示文の [release-rule] などの印でモックの筋書きを選ぶ）を、テスト用のサーバーで権限 full と edit の 2 通りに続けて流し、status・swarm.* のイベント・エージェントごとの呼び出しと注記・出力ファイルを出して、最後にモードごとの差を SAME / DIFF の表にする。server/swarm/ や権限まわりを直したあと、「edit でも full と同じに終わるか」を確かめたいときに使う。試しのスクリプトと grep を毎回組まずに scripts/probe.mjs を使う。
metadata:
  crunch-icon: "🧪"
---

# Swarm の試し実行を full と edit で比べる

scripts/probe.mjs は、テスト用のサーバー（偽の CLI、OS の一時フォルダのデータフォルダ）を立て、git の一時プロジェクトを作り、Swarm のセッションで指示文を 1 ターン流す。終わったら自分の立てたサーバーの PID だけを止め、自分の作った一時フォルダだけを消す。これをモードごとにくり返す。本物のモデルは呼ばない。

## 手順

1. 筋書きの印を決める。印の一覧は server/swarm/mockagents.js の頭のコメント（`[release-rule]`、`[check-fix]`、`[link-check]` など）にある。
2. 空いているポートを選ぶ（既定 3946）。**3939 は使わない**（毎日使う本番のサーバー）。
3. リポジトリのフォルダで、このスキルの scripts/probe.mjs を流す（`<skill>` はこのスキルのフォルダ）:
   ```
   node <skill>/scripts/probe.mjs --goal "Write two files [release-rule]" --port 3946
   ```
   - 別の場所から流すとき: `--repo <リポジトリのフォルダ>`
   - 表だけ見たいとき: `--quiet`
   - 1 つのモードだけ: `--modes edit`
   - 出すファイルを変える: `--files b.txt,c.txt,check.mjs`
   - 出すエージェントを変える: `--agents A,B,C`
   - `[link-check]` のとき: `--link`（node_modules/dep を作り、linkIgnoredDirs を設定する）
4. 出力を読む。モードごとに次が出る。
   - `status: <状態>  place: ...`
   - `swarm.status`・`swarm.refused`・`swarm.check`・`swarm.end` の行
   - `-- A` などのエージェントごとの `call`（道具の呼び出し）、`->`（結果。false は断られた）、`swarm.note`・`swarm.turn`
   - 出力ファイルの中身（無いときは `(missing)`）
5. 最後の `## compare` の表を見る。行は status、swarm.end の中身（コミット id は `<sha>` に置き換え）、イベントの種類ごとの数（`n swarm.status` など）、エージェントごとの断られた数・注記の数、出力ファイル。`DIFF` の行が、モードで違ったところ。
6. 終了コードは、どれかのモードでサーバーが立たないなどのエラー、またはタイムアウト（`(no status: ...)`）のとき 1、それ以外は 0。DIFF があっても 0 なので、表を読んで判断する。

## 注意

- 1 モード 15 秒ほどかかる。`--wait`（秒、既定 200）を過ぎても status が出ないと `(no status: ...)` になり、最後のイベントを出す。
- ポートがほかのサーバーで使われているとエラーで止まる。別のポートにする。
- スクリプトはリポジトリのファイルを変えない。scripts/lib/testserver.mjs を読み込んで使う。
- 一時フォルダ（`CRUNCH_SCRATCH`、無ければ %TEMP% の crunch-swprobe-*）が消せなかったときは `(could not remove ...)` と出る。そのまま報告する。
