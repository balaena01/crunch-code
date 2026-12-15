---
name: trace-count-only-audit
description: TRACE の複数の完了記録を当時の件数・時刻・指定の目印で絞り、端末内で伏せ直し前後と整形後の警告を原因別に数える。原文や識別情報を出さず、件数の表だけで監査するときに使う。
metadata:
  crunch-icon: "🧮"
---

# TRACE の件数だけを調べる

1. リポジトリ直下の PowerShell で `$skill` にこのスキルのフォルダを設定する。まず合成例を試す。保存時の home は1、gate の critical は0になる。

   ```powershell
   $audit = Join-Path $skill 'scripts/audit.mjs'
   node $audit --demo
   ```

2. 実記録は依頼された範囲だけ読む。当時の対象件数を `$count`、締切の日時（時差付き）を `$when`、指定された公開可能な目印を `$marker`、対象データフォルダの絶対パスを `$source` に用意する。値は表示しない。件数や締切が不明なら確認する。現在時刻や最新の件数で補わない。

3. 同じ PowerShell で次を実行する。目印は利用者の発言中の文字列に大文字小文字を区別して照合する。全件が指定された場合だけ `$env:TRACE_MARKER = $null` として `--marked` を `--all` に変える。

   ```powershell
   $env:TRACE_SOURCE = $source
   $env:TRACE_MARKER = $marker
   $until = ([DateTimeOffset]$when).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
   node $audit $count $until --marked
   ```

   `scripts/isolate.mjs` が既存の `CRUNCH_SCRATCH` 配下に空の作業先を作り、Node 内だけで一時先と `CRUNCH_DATA_DIR` を隔離する。隔離できない場合は中止する。`trajectories/records/*.jsonl` を読み取り専用で開く。作成・更新時刻が締切を過ぎたファイルは除く。各ファイルの最後の完了記録（旧形式も可）の `metadata.created_at` が締切以下のものを数える。後から更新されたファイルの過去の状態は復元できない。

4. 終了コード2なら表を返さず中止する。件数の不一致、読み取り失敗、入力条件、隔離先を確認する。条件を緩めて再試行しない。終了コード0なら固定の見出しと件数の表だけを返す。本文・ID・パス・ハッシュ・例外を表示、保存、送信しない。サーバーや書き出し API は使わない。

   - stored は保存時、remasked は再マスク後、formatted は debug_trace 整形後。gate は後ろの2段のいずれかに該当した件数。変換はメモリ内だけで行う。個別のポリシー設定や書き出し対象の絞り込みは含まない。
   - total は対象数、critical は重大な警告あり。home はホームパス、mail はメール、otherCritical はその他の重大な警告、advisory は軽い警告。各列で1記録を最大1回数える。列は重なるので足さない。
