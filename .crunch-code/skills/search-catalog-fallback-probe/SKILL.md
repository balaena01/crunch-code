---
name: search-catalog-fallback-probe
description: Web 検索の出典を内蔵索引で補う条件や件数上限を変えたときに使う。同じ合成応答で補完の前後を比べ、正解の有無、無関係な候補数、推定トークン数、通信の呼び出し回数を表にする。
metadata:
  crunch-icon: "🔍"
---

# 検索の内蔵索引補完を比較する

1. リポジトリ直下で PowerShell を開く。`$skill` にこの SKILL.md があるフォルダの絶対パスを入れる。一時ファイルは不要。
2. 次のコマンドを実行する。実際の検索 API、モデル、サーバーは使わない。

   ```powershell
   node "$skill/scripts/catalog-probe.mjs"
   ```

3. 表を「補完なし → あり」で読む。`Hit` は期待した名前があれば 1、なければ 0、正解を想定しない例は -。`Unrelated` は期待した名前以外の件数。`Delta` は共有用 JSON を `server/search/local.js` の `tokensOf` で見積もった増分。正解が増えた件数と、無関係な候補や推定トークン数の増減を報告する。
4. `PASS` と終了コード 0 を確認する。`Calls` は各側 1 回、共有件数は指定上限と 3 件の小さい方まで。失敗時は該当ケースと違反した条件を示す。既存候補の順序、重複、補完候補の本文未確認の印も調べる。

`scripts/catalog-probe.mjs` は `server/search/catalog.js` の名前と URL だけで検索行を作り、`searchJson` に合成応答を返させる。`server/search/web.js` の `supplement` は既定の設定オブジェクトと同一のときだけ動く。前は同じ値のコピー、後は元のオブジェクトを渡す。この条件が変わったら、前に補完が混じらず後に正解が増えることを再確認する。
