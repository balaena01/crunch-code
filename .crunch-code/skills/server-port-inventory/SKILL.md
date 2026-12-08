---
name: server-port-inventory
description: Node 側のコード（server・web/js・kernel・scripts・site）の .js/.mjs を、フォルダごとのファイル数・行数・MB、server のサブフォルダ（またはファイル）ごとの行数と割合、web/js との共有 import、他のグループとの import の出入り、scripts からの import、child_process・http などの Node 組み込みの使用、Rust 移植の候補（移す・残す・sidecar）の列で Markdown の表にする。Tauri / Rust への移行の候補を決めるとき、server の大きさを数え直したいときに使う。PowerShell の Get-ChildItem と Measure-Object を毎回組み直さずに scripts/port-inventory.mjs を使う。読むだけで、ファイルは変えない。
metadata:
  crunch-icon: "🧮"
---

# server-port-inventory

Node のコードの大きさと共有の様子を数え、移植の候補の表にする。読むだけ。

## 手順

1. リポジトリの一番上で、まず全体を出す。
   ```
   node <このスキル>/scripts/port-inventory.mjs
   ```
   - 表 1: フォルダごとのファイル数・行数・MB。
   - 表 2: server のサブフォルダごと（server 直下のファイルは `server (root)`）の行数・割合と、import の数。大きい順。
   - 表 3: web/js のファイルを import している server のファイル（画面と共有しているコード）。
2. 大きいファイルを見るときはファイルごとにする。
   ```
   node <このスキル>/scripts/port-inventory.mjs --by file --top 40
   ```
3. 表 2 の列を読む。
   - `web/js imp` / `kernel imp`: そのグループが web/js・kernel から import する数。`web/js imp` が 0 より大きければ画面と同じコードを使っている。
   - `uses grp` / `used by grp`: 他のグループ（`--by file` では他のファイル）を使う数・使われる数。`used by grp` が多いものは、移すと影響が広い。
   - `scripts imp` / `web/kernel users`: scripts/・web/js・kernel から import される数。移すと呼び出し側やテストも直すことになる。
   - `node built-ins`: child_process・net・http・https・http2・worker_threads・tls・dgram。CLI を起動するコードやサーバー・通信そのもの。
4. `candidate` の列は、`--plan` が無いときは目安だけ。
   - `残す(画面と共有)`: web/js のコードを使う、または web/js・kernel から使われる。
   - `sidecar`: 上の `node built-ins`（child_process・net・http・https・http2・worker_threads・tls・dgram）を使う。
   - `移す?`: それ以外（計算やファイルの読み書きだけ）。
5. 決めた候補は JSON にして作業場所（scratch）に置き、`--plan` で渡す。キーはグループ（`server/gm`）かファイル（`server/sessions.js`）。ファイルのキーが優先。
   ```
   { "server/gm": "移す", "server/harness": "sidecar", "server/battle.js": "残す" }
   ```
   ```
   node <このスキル>/scripts/port-inventory.mjs --plan <scratch>/port-plan.json
   ```
6. 数字を他の道具で使うときは `--json`。

## オプション

- `--dirs server,web/js,kernel,scripts,site`: 表 1 のフォルダ。
- `--target server`: 表 2・表 3 で分けるフォルダ（例 `web/js`）。
- `--root <dir>`: リポジトリの場所（既定は今のフォルダ）。

## 注意

- 一番上の kernel/ は Lean のコードで、JS は 0 件と出る。server/kernel は server のグループとして表 2 に出る。
- node_modules・.lake・.git・vendor・.crunch は数えない。
- import は `import ... from '...'`、`export ... from '...'`、`import('...')` の相対パスだけを数える。文字列を組み立てた動的 import は数えない。
- 行数は改行の数。空行とコメントも数える。
- 方針（Node のサーバーは sidecar のまま、Rust に書き直さない）を変える判断はユーザーがする。表は材料として出し、候補は提案として書く。
- 計画の JSON や出力は作業場所に置き、リポジトリの中に作らない。
