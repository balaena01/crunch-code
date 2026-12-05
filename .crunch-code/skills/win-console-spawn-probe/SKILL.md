---
name: win-console-spawn-probe
description: Windows で Node.js が子プロセスを起動したときにコンソール窓が出る不具合を調べる。detached・windowsHide・shell を変え、コンソールの共有と窓の表示を隔離環境で計測する。
metadata:
  crunch-icon: "🐛"
---

# Windows で子プロセスのコンソール窓を調べる

1. 対象の `spawn()` を読み、変更前後の `detached`・`windowsHide`・`shell` と `stdio` を確認する。窓が出たときと同じ Windows のセッションとターミナルから計測する。再現条件によって短時間、窓が表示される。
2. 下の `$skill` と `$scratch` に、スキルのフォルダとセッションの作業フォルダの絶対パスを設定する。`--case` の値は `ラベル:detached,windowsHide,shell` の順で、`0` が無効、`1` が有効。例の値を対象に合わせる。省略すると全8通りを試す。

   ```powershell
   node "$skill/scripts/probe.mjs" --help
   node "$skill/scripts/probe.mjs" --scratch "$scratch" --stdio ignore --case before:1,0,0 --case after:1,1,0
   ```

3. 表で子の `Session`、`Console`、`ConsoleVisible` を比較する。`Session` は Windows のセッション番号。`Console` の `shared` は親と共有、`separate` は別、`none` は接続先なし。`ConsoleVisible` はコンソール窓の表示状態。`shell` が有効なら、起動を仲介する `cmd.exe` の `LauncherConsoleVisible` も見る。`NodeWindow` と `LauncherWindow` は `Get-Process` で主ウィンドウのハンドルが取れたかを示す。`unknown` は計測できなかった状態。Windows Terminal などの画面や一瞬の点滅は、同じ環境で目視も行う。
4. 変更前後の表と `report.json` の保存先を報告する。各条件は別の作業フォルダと `TEMP`・`TMP`・`CRUNCH_DATA_DIR` を使う。この計測はダミーの Node 子プロセスだけで行う。本番サーバーや実際のモデルを使わず、終了処理は計測が起動したプロセスに限る。
