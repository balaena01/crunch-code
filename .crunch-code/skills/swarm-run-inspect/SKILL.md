---
name: swarm-run-inspect
description: Swarm の実行記録（データフォルダの swarm/runs/*/run.json）を新しい順に選び、sessionId・turnId・status・時間上限（cfg.timeLimitMin と limits）・turns・activeMs・leader・workspace、agents フォルダの有無、同じセッションのターンにある swarm.verification の状態を、1 run 1 行の Markdown の表にする。時間上限が 0 の run には TIME=0 と印を付ける。Swarm の試験のあと、run の状態や上限を確かめたいときに使う。node -e の 1 行を毎回組み直さずに scripts/runs.mjs を使う。読むだけで、何も書かない。
metadata:
  crunch-icon: "🗄"
---

# Swarm の実行記録を表にする

## 手順

1. 新しい順に 5 件を表にする（件数は数字で変える）。

   ```
   node <このスキル>/scripts/runs.mjs
   node <このスキル>/scripts/runs.mjs 10
   ```

2. 1 件だけ見るときは、swarm/runs のフォルダ名を渡す。細かい値（limits の全部など）は `--json` で出す。

   ```
   node <このスキル>/scripts/runs.mjs --id s46510b --json
   ```

3. 表で確かめること。
   - `status` と `limitReason`: どこで止まったか（partial、done など）。
   - `time cfg/limit`: `cfg.timeLimitMin` と `limits.timeLimitMin`。`TIME=0` は時間上限なし。意図した設定と合うか。
   - `turns` と `turn limit`、`tasks`: 上限に当たっていないか。
   - `active`: activeMs を分と秒にしたもの。
   - `agents/`: run のフォルダに agents フォルダがあるか。
   - `verification`: `sessions/`（v1・v2 両対応、`readSession` で読む）の、turnId が同じターンの `swarm.verification` の status と results の数。`check` は検査コマンドの結果が付いていること。`none` は verification が無い、`no swarm` はターンに swarm が無い、`no turn` はそのターンが無い、`no session` はセッションのファイルが無い。

4. テスト用のデータフォルダを見るときは `--data <フォルダ>` を渡すか、`CRUNCH_DATA_DIR` を設定する。既定は `CRUNCH_DATA_DIR`、無ければ `~/.crunch-code`。

## してはいけないこと

- run.json やセッションのファイルを書き換えない。このスクリプトは読むだけ。
- データフォルダのキーのファイル（config.json、push.json など）を読まない。このスクリプトは swarm/runs と sessions だけを読む。
- 表を外に貼るときは、workspace のパスにユーザー名が入るので消す。
