---
name: search-catalog-fallback-probe
description: GM の Web 検索で no_match_in_scope の原因を調べるときや、内蔵索引の補完条件・件数上限を変えたときに使う。合成応答で MCP の一致と共有可否を一覧にし、補完の前後で正解、無関係な候補数、推定トークン数、呼び出し回数を比べる。
metadata:
  crunch-icon: "🔍"
---

# GM の一致と共有を調べる

1. リポジトリ直下の PowerShell で、`$skill` にこの SKILL.md のあるフォルダの絶対パスを入れる。`CRUNCH_SCRATCH` が現在のセッションの作業場所を指すことを確認する。未設定や別の場所なら実行しない。
2. 修正の前後で同じコマンドを実行する。実際の検索 API、モデル、本番サーバーは使わない。

   ```powershell
   Get-Item -LiteralPath $env:CRUNCH_SCRATCH | Select-Object FullName, LinkType
   node "$skill/scripts/match-probe.mjs"
   ```

3. 先頭の `FAIL` 行から調べる。`screen/count` は共有前の状態と件数。`terms` は候補の題名か抜粋に一致した語。`match` は一致語があり、検索側が不一致と判定しなかった場合に true になる。`MCP/shared/share` は返答の状態、共有件数、共有の有無。`ranks` は共有順に並べた元の順位。`excerpt` は抜粋の共有を示す。
4. `q` と `size` は合成応答に届いた引数。各例で「ミツハルナ」を1回、20件要求する。空、不適格 URL、無関係を区別する。全角・半角、抜粋のみ、15位の一致は共有される。`nosnippet` では抜粋のみの一致は消え、題名で一致した候補は抜粋なしで残る。`PASS cases=9 failed=0` と終了コード 0 を確認し、差があれば例名と変わった列を報告する。

`scripts/match-probe.mjs` は読み込み前にデータと一時フォルダを scratch 内に設定し、プロバイダを mock にする。更新確認と自動取得を止め、GM の `tools/call` をメモリ内で `server/search/mcp.js` に渡す。外部通信もポートの待ち受けも行わない。

## 内蔵索引の補完を比較する

1. リポジトリ直下で PowerShell を開く。`$skill` にこの SKILL.md があるフォルダの絶対パスを入れる。一時ファイルは不要。
2. 次のコマンドを実行する。実際の検索 API、モデル、サーバーは使わない。

   ```powershell
   node "$skill/scripts/catalog-probe.mjs"
   ```

3. 表を「補完なし → あり」で読む。`Hit` は期待した名前があれば 1、なければ 0、正解を想定しない例は -。`Unrelated` は期待した名前以外の件数。`Delta` は共有用 JSON を `server/search/local.js` の `tokensOf` で見積もった増分。正解が増えた件数と、無関係な候補や推定トークン数の増減を報告する。
4. `PASS` と終了コード 0 を確認する。`Calls` は各側 1 回、共有件数は指定上限と 3 件の小さい方まで。失敗時は該当ケースと違反した条件を示す。既存候補の順序、重複、補完候補の本文未確認の印も調べる。

`scripts/catalog-probe.mjs` は `server/search/catalog.js` の名前と URL だけで検索行を作り、`searchJson` に合成応答を返させる。`server/search/web.js` の `supplement` は既定の設定オブジェクトと同一のときだけ動く。前は同じ値のコピー、後は元のオブジェクトを渡す。この条件が変わったら、前に補完が混じらず後に正解が増えることを再確認する。
