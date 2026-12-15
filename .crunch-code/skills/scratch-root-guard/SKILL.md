---
name: scratch-root-guard
description: Windows の PowerShell で一時ファイルを書く前に CRUNCH_SCRATCH のパス、セッション名、親フォルダ、再パースポイントを確認し、新しい作業フォルダを作る。評価や外部送信の前後には、scratch 内の作業版の SHA-256 と行数を同じ一覧で比べ、変更や欠けを調べる。
metadata:
  crunch-icon: "🛡"
---

## 作業先の確認と新規作成

1. このスキルのフォルダで実行する。`<expected>` を今回の「Scratch folder」に記載された絶対パスに置き換える。環境変数から期待値を作らない。案内がなければ停止する。既存の作業版を読む場合は手順2の後、次の節へ進む。
2. 確認だけなら次を実行する。末尾の名前とパスが案内どおりで、親が `scratch`、親と作業先が再パースポイントでなければ `OK` が出る。

   ```powershell
   node ./scripts/guard.mjs '<expected>' --check
   ```

3. 書き込むときは次を処理の先頭に置く。毎回同じ確認を行い、直下に未使用のフォルダを作る。`audit` は英数字・ハイフン・下線で指定する。

   ```powershell
   $ErrorActionPreference = 'Stop'
   $work = node ./scripts/guard.mjs '<expected>' audit
   if ($LASTEXITCODE -ne 0 -or !$work) { throw 'Scratch guard failed' }
   $log = Join-Path -Path $work -ChildPath 'result.log'
   ```

4. 以後の出力先は `$log` など `$work` 内の新しいパスだけにする。失敗時はそこで停止する。既存フォルダの再利用、リンクの通過、別の場所への書き込みはしない。

## 評価や外部送信の前後で版を比べる

1. 同じ PowerShell 7 で、既存の作業フォルダ名と対象一覧を一度だけ指定する。例の名前を実際の作業版に合わせる。ファイルは作業フォルダからの相対パスで、区切りは `/`。秘密情報を含むものは指定しない。

   ```powershell
   $guard = (Resolve-Path -LiteralPath ./scripts/guard.mjs).Path
   $expected = '<expected>'
   $folder = 'eval-b1354'
   $files = @('server/search/index.js', 'web/js/main.js', 'cases.mjs', 'baseline.tsv', 'run.ps1')

   function Get-ScratchTable {
     $table = node $guard $expected --snapshot $folder @files
     if ($LASTEXITCODE -eq 1 -or !$table) { throw 'Snapshot failed' }
     $table
   }
   $before = Get-ScratchTable
   $before
   if ($before -match "\tMISSING\t") { throw 'Missing input' }

   function Confirm-ScratchVersion {
     $now = Get-ScratchTable
     $diff = Compare-Object $before $now -CaseSensitive
     if ($diff) {
       $diff | Format-Table -Wrap | Out-Host
       throw 'Input changed'
     }
     'MATCH'
   }
   ```

2. `--snapshot` は毎回、手順2と同じ確認をしてから、既存の対象フォルダと各パスを調べる。リンクや読み取りエラー、対象フォルダの不在は終了コード 1 で停止する。表は名前、元のバイト列の SHA-256、行数の順。末尾の改行がない行も数える。欠けは `MISSING` として残り、終了コードは 2。欠けがあれば対象を確認してから基準表を取り直す。

3. 評価や許可済みの送信の直前と直後に、毎回このコマンドを実行する。基準の `$before` は上書きしない。

   ```powershell
   Confirm-ScratchVersion
   ```

4. `MATCH` なら指定した全ファイルが一致した。差があれば `<=` が基準、`=>` が今回。変更・欠けの名前を報告し、原因が分かるまで次の処理を止める。変更後の版で進める場合は新しい基準表を作る。この検査は送信を行わず、送信の許可も与えない。
