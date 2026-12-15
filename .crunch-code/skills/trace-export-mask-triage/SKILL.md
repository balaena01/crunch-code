---
name: trace-export-mask-triage
description: TRACE の書き出しが raw_user_path で拒否されたとき、記録とメッセージを照合し、隔離した5段の検査で伏せ漏れと誤検出を切り分ける。ホームの後ろの説明文が消えるときや、古い部分伏せや区切り文字を含む名前の後半が残るときは、合成例で失われた語と残った断片を表にする。
metadata:
  crunch-icon: "🔍"
---

# TRACE 書き出しの伏せ漏れと誤検出を切り分ける

## ホームのどこまで伏せるかを合成例だけで調べる

1. リポジトリ直下の PowerShell で `$skill` にこのスキルのフォルダを入れる。記録は開かず、実在の名前やホームを渡さない。

   ```powershell
   $probe = Join-Path $skill 'scripts/boundaries.mjs'
   $beforeRows = node $probe
   $beforeRows
   ```

2. 各行で `TrajectoryMasker` に架空の `homeDir` と `username` を指定する。`noHostContext: true` で端末の値を使わない。`ja` と `en` はホーム直後の説明文、`space` は空白入りの名前、`legacy` と `legacy-dir` は前半だけ伏せた名前、`sep-…` は区切り文字入りの名前を試す。
3. `keep` は残す文やファイル名、`lost` は消えた語、`left` は伏せた後も残った名前の断片。`-` は該当なし。`end` が `CHANGED` なら空白や句読点も含めた末尾が変わった。終了コードは全行正常で0、差があれば1、実行エラーで2。
4. 修正後は `$afterRows = node $probe` を実行し、`Compare-Object $beforeRows $afterRows` で同じ例の差を見る。伏せる範囲だけの確認ならここで終える。書き出しの拒否理由は次の手順で調べる。

## 記録と書き出しを5段で調べる

1. 拒否された `traj_…` を確認する。PowerShell をリポジトリ直下で開き、`$skill` にこのスキルのフォルダ、`$record` に指定された記録の絶対パスを入れる。既定の保存先はデータ先の `trajectories/records/<ID>.jsonl`。合成例だけなら `$record = $null` とする。本文やパスを表示せず、鍵ファイルや他の記録は開かない。

   ```powershell
   $check = Join-Path $skill 'scripts/check.mjs'
   $inputs = @()
   if ($record) { $inputs += @('--record', $record) }
   node $check --stage detail @inputs
   ```

2. `L1` が生の1行目。`.message` は保存時の内容、最後の完了行の `.messages[0]` は書き出す最初のメッセージ、`.other` は本文以外。生の行はエスケープを含む。判定には解析後の行と `record` を使う。`INCOMPLETE` は書き出し未検証。style は含まれる表記の候補。win は逆斜線、double は二重スラッシュ、mount は /mnt/c/、home は /home/。複数あれば個別と混在の両方を試す。

3. 標準9例に足す場合は編集ツールで scratch の `trace-extra.json` に架空の例だけを書く。生の名前はすべて `TraceSample` に置き換え、区切り文字や前後の記号を保つ。実際の記録をコピーしない。

   ```json
   [["raw","C:/Users/TraceSample/repo"],["masked","/home/user_abcdef/proj_abcdef"],["mixed","/home/user_abcdef/proj_abcdef /home/TraceSample/repo"]]
   ```

   ```powershell
   $extra = Join-Path $env:CRUNCH_SCRATCH 'trace-extra.json'
   $inputs += @('--fixtures', $extra)
   ```

4. 同じ入力で5段を実行する。各段で既存の `CRUNCH_SCRATCH` が絶対パスで、scratch 直下にあり、リンクを通らないことを確認する。子プロセス内だけで新しい空のフォルダに `CRUNCH_DATA_DIR`、`TEMP`、`TMP`、`TMPDIR`、`CRUNCH_SCRATCH` を向ける。終了時は空のフォルダだけを消す。隔離に失敗したら本番の保存先に切り替えない。

   ```powershell
   $batch = foreach ($stage in 'initial','detail','probeShape','check','final') {
     node $check --stage $stage @inputs
   }
   $batch
   $batch | ConvertFrom-Json | Format-Table stage,count,blocked,reasons,lines,issues,exit,firstLine
   ```

   - 各段の JSON を1行ずつ実行ログに残す。`initial` は開始時の集計、`detail` は記録の行と判定、`probeShape` はパスの表記、`check` は例ごとの判定、`final` は最終集計。単独で再実行する例は `node $check --stage check @inputs`。
   - `count` は検査した件数、`blocked` は拒否件数、`reasons` は理由別件数、`lines` は出力行数。`issues` は合成例の不合格と実記録の再マスク後の警告または書き出し異常の件数。`final` は問題が残ると終了コード1になる。
   - 失敗した段は `stage`、`exit`、`firstLine`（本文を含まないエラーログの先頭行）を報告する。途中で失敗した段の件数は途中集計。`cleanupFailed` があれば後始末の失敗も伝える。

5. `input` と `remasked` は再マスク前後の raw_user_path 警告数。1件の中に複数のパスがあっても最大1。`status` はメモリ上での debug_trace の結果。終了コードだけで合否を決めない。

   - `LEAK` は架空の名前が残った。書き出しが OK でも失敗。`MISSED_INPUT` は生の例を監査が見逃した。
   - `FALSE_POSITIVE` は伏せ済みの例で検出。`inspect` は要確認。実記録の判定は合成例で裏付ける。`BLOCK_OTHER` はパス以外の拒否を調べる。`EMPTY` は出力なし。
   - 修正を頼まれた場合だけ、伏せ漏れは `server/trajectory/masker.js` のパス処理、単体監査の誤検出は同ファイルの `auditTrajectory` を直す。単体が正常で書き出しだけ拒否なら `server/trajectory/exporter.js` の `prepareExport` で再マスク対象と整形後の監査を確認する。元の記録の再収集・上書きはしない。書き出し時の再マスクと `beforeRemask` を使う監査を維持する。

6. 修正前に `$before = $batch` で結果を残す。修正後は手順4を繰り返し、例ごとに警告数と書き出し結果を「修正前 → 修正後」で報告する。最後に新しい PowerShell で次を実行する。テストの本文は出さず終了コード 0 を確認する。

   ```powershell
   $ErrorActionPreference = 'Stop'
   if (!$env:CRUNCH_SCRATCH -or ![IO.Path]::IsPathFullyQualified($env:CRUNCH_SCRATCH)) { throw 'Missing scratch' }
   $root = Join-Path $env:CRUNCH_SCRATCH ([guid]::NewGuid().ToString())
   $env:TEMP = $env:TMP = $env:TMPDIR = $env:CRUNCH_SCRATCH = $root
   $env:CRUNCH_DATA_DIR = Join-Path $root 'data'
   [void][IO.Directory]::CreateDirectory($env:CRUNCH_DATA_DIR)
   $repoTest = Join-Path (Join-Path $PWD 'scripts') 'trajectory-test.mjs'
   node $repoTest *> $null
   "trajectory-test exit=$LASTEXITCODE"
   ```
