---
name: agent-rpc-method-probe
description: ACP で話すエージェントの CLI（Grok Build の grok agent stdio、Gemini CLI）に、JSON-RPC のメソッド（_x.ai/* の拡張メソッド、session/new の引数、ターン中の 2つめの session/prompt、MCP の渡し方など）を直接送って、返事やエラーのフィールド名を読む。使い捨ての一時フォルダを CRUNCH_DATA_DIR にして、リポジトリの AcpPeer で動かし、最後に消す。プローブの mjs を毎回自分で書かずに scripts/probe.mjs を使う。ハーネスを足す・直す前に、CLI が何を受け付けるかを確かめたいときに使う。
metadata:
  crunch-icon: "🤖"
---

# エージェント CLI の RPC メソッドを試す

`scripts/probe.mjs` が全部をまとめて行う。

- `CRUNCH_SCRATCH`（無ければ OS の一時フォルダ）に `crunch-probe-*` を作り、`CRUNCH_DATA_DIR` をそこに向ける（本物のデータフォルダには触らない）。
- リポジトリの `server/harness/acp.js` の `AcpPeer` で CLI を起動し、`initialize` と `authenticate`（エージェント別の認証方式）を送る。
- 指定したメソッドを順に送り、返事かエラー（code、message、data）を1行ずつ出す。
- 最後に CLI を閉じ、一時フォルダを消す。

`--prompt` を付けないかぎり、モデルは動かない。

## 手順

1. まず `--dry-run` で、何を送るかを確かめる。

   ```
   node <このスキル>/scripts/probe.mjs --repo . --session --call '_x.ai/queue/list={"sessionId":"$SESSION"}' --dry-run
   ```

2. 本物の CLI に、メソッドだけを送る（モデルは動かない）。
   - `--call <メソッド>=<JSON>` を何度でも並べる。JSON の中の `$SESSION` は、作ったセッションの id に置き換わる。
   - `$SESSION` を使うか `--session` を付けると、先に `session/new` を送る。
   - 例: 空の引数でエラーを出させて、必要なフィールド名を読む。

   ```
   node <このスキル>/scripts/probe.mjs --repo . --call '_x.ai/billing' --call '_x.ai/queue/interject={"sessionId":"$SESSION"}'
   ```

   `$SESSION` がシェルの変数として展開されないように、`--call` の値は単引用符 `'...'` で囲む（PowerShell でも bash でも）。

3. 出力の先頭だけを読む。出力は `--lines`（既定 80 行）で切れる。足りなければ `--lines 200`。
   - メールアドレスと、token / key / secret / email / userId / org などの名前の値は `<hidden>` になる。一時フォルダのパスは `<tmp>` になる。
   - 最後の `notifications:` の行に、CLI が送ってきた通知の名前と回数が出る。

4. ターンの動き（ターン中の2つめの指示、MCP のツール名、許可の聞き方）を見るときだけ `--prompt` を使う。
   - 本物の CLI では **モデルのターンが1回走り、ユーザーのプランを使う**。ユーザーが頼んだときだけ、`--real-turn` を付けて流す。
   - 先に `--fake`（リポジトリのテスト用の偽 CLI `fake-acp.mjs`）で、スクリプトの組み立てを確かめる。
   - `--steer <文>`: 最初のツール呼び出しの 1.5 秒後（なければ 3 秒後）に、2つめの `session/prompt` を送る。`--meta <JSON>` でその `_meta` を足す。
   - `--mcp-fixture`: `session/new` に、テスト用の MCP サーバー（リポジトリの `fake-mcp.mjs`。名前 `dice`、ツール add / echo）を渡す。
   - 許可の求め（`session/request_permission`）は、既定で断る（cancelled）。`--allow-tools` で「今回だけ許可」にする。害のないコマンド（`ping -n 9 127.0.0.1` など）を頼む文にする。

   ```
   node <このスキル>/scripts/probe.mjs --repo . --prompt "Run this shell command once: ping -n 9 127.0.0.1 . Then reply with one short line that starts with DONE." --steer "Also: put the word BANANA in your final reply." --allow-tools --real-turn
   ```

5. 一時フォルダは自動で消える。中を見たいときだけ `--keep` を付け、見終わったら出たパスを自分で消す。

## 分かったことの残し方

- 分かったメソッド名・フィールド名・エラーは、ハーネスのコード（`server/harness/grok.js` など）のコメントか、メモに書く。プローブの出力をそのままリポジトリに置かない。
- 足りない機能が見つかったら、`add-agent-harness-checklist` スキルの一覧で直す場所を探す。

## しないこと

- `CRUNCH_DATA_DIR` を付けずに、リポジトリの `server/` のモジュールを node で読み込まない（本物のデータフォルダに書く）。`server/index.js` はどのみち読み込まない。
- 自動で全部を許可するフラグ（`--yolo`、`--always-approve`、`--dangerously-skip-permissions`）を CLI に渡さない。
- リポジトリのテスト（サーバーのテストなど）からこのスクリプトを呼ばない。テストでは本物のモデルや API を呼ばない。
- 出力をそのまま貼るとき、`<hidden>` を元の値に戻さない。
- ポート 3939 のサーバーには何もしない。このスクリプトはサーバーを立てない。
- CLI の対応表（`--agent`）に無いものは、スクリプトの `AGENTS` に名前・環境変数・引数を足してから使う。
