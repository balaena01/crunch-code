---
name: headless-cdp-launch-check
description: Windows の画面試験前や CDP 接続が ECONNREFUSED で落ちるときに使う。Chrome と Edge の版を調べ、1つだけヘッドレスで起動して DevToolsActivePort と /json/version の応答を照合する。
metadata:
  crunch-icon: "🧪"
---

1. リポジトリ直下で、既存の `CRUNCH_SCRATCH` が今回の作業場所か確認する。PowerShell で「このスキル」を実際のフォルダに置き換えて実行する。候補だけ調べる場合は `--dry-run` を付ける。

   ```powershell
   node "<このスキル>/scripts/check.mjs"
   ```

2. `Previous` は scratch 内の過去のプロファイルと記録済みポート。再利用も削除もしない。`selected` が選択した実行ファイル。指定済みの `CHROME_PATH` が無効なら停止する。未指定なら標準の場所から Chrome、Edge の順に選ぶ。
3. 新しい `Work` に一時・データ・プロファイル用フォルダを作り、ブラウザが選んだポートで最大15秒待つ。HTTP 200 とブラウザ接続先の一致で `CDP OK` になる。`stop=probe` の `SIGTERM` は確認用ブラウザを終了した印。
4. 失敗時は本試験に進まず、候補一覧と結果表（段階、ポート、終了コードまたはシグナル、scratch からの相対パス、エラー）を報告する。同じ条件で再実行しない。他のブラウザを止めない。接続先の全文は出さない。
5. `CDP OK` かつスクリプト終了コード 0 のときだけ、本試験のコマンドの前に同じ PowerShell で次を設定する。`<Work>` は出力のフォルダ名。例は Chrome LOCALAPPDATA の場合。選択行に合わせて親と末尾を替える。Edge の末尾は `Microsoft/Edge/Application/msedge.exe`。既存の `CHROME_PATH` が選ばれたら最後の行を省く。

   ```powershell
   $work = Join-Path $env:CRUNCH_SCRATCH '<Work>'
   $env:TMP = $env:TEMP = Join-Path $work 'tmp'
   $env:CRUNCH_DATA_DIR = Join-Path $work 'data'
   $env:CRUNCH_BROWSER_PROFILES = Join-Path $work 'profiles'
   $env:CHROME_PATH = Join-Path $env:LOCALAPPDATA 'Google/Chrome/Application/chrome.exe'
   ```

   本試験でサーバーが必要なら別ポートと偽 CLI を使う。3939 に触れない。本試験だけ失敗したら、ブラウザの起動時に CDP ポートをどう選んでいるか、事前確認と比べる。
