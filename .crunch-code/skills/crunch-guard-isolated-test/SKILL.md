---
name: crunch-guard-isolated-test
description: Windows で crunch-guard の Rust コードを変更した後に、scratch でオフライン再ビルドし、Cargo のテストと Sh 経由の40件を実行する。失敗時には同じ検査を HEAD で再実行し、期待と違う判定を並べる。
metadata:
  crunch-icon: "🧪"
---

1. リポジトリ直下で PowerShell 7 を開く。Node.js、Git、Rust、Cargo と取得済みの依存が必要。`<skill>` はこのスキルのフォルダ、`<expected>` は今回の「Scratch folder」に記載された絶対パスに置き換える。環境変数から期待値を作らない。

   ```powershell
   $script = '<skill>/scripts/isolated-build.mjs'
   $expected = '<expected>'
   node $script $expected --check
   if ($LASTEXITCODE -ne 0) { throw 'Preflight failed' }
   ```

2. `OK` を確認して実行する。毎回、CRUNCH_SCRATCH と実パス、親の名前 scratch、両方の再パースポイントの有無を確認してから、直下に新しい `rust-key-review-*` を作る。

   ```powershell
   node $script $expected
   $LASTEXITCODE
   ```

3. 表示されたフォルダの `result.log` で `cargo test exit=0`、`cargo build exit=0`、`Sh 40/40 exit=0` を確認する。終了コード 1 は検査失敗、2 は実行中断。依存が足りない場合は中断を報告する。オンライン取得や既存の Sh への切り替えはしない。

4. 失敗時は `FAIL` 行と、期待と違う行だけを報告する。HEAD では `shell/crates/crunch-guard/src` だけを最後のコミットに戻したコピーを使う。テストと他のクレートは作業ツリーでそろえる。両方で失敗した行と WORK だけで失敗した行を分ける。表にない Cargo の失敗はテスト名を別に記す。

検査には `shell/Cargo.lock` と各 Cargo.toml、crunch-guard の src と tests、Sh のビルドに必要な4クレートの src を使う。Cargo のキャッシュは必要な索引とアーカイブだけを複製する。リポジトリ内でビルドしない。

Sh の40件は `shell/crates/crunch-guard/tests/powershell_context.rs` から組み直した存在確認16件と作業先作成24件。直接入力と pwsh 経由の両方を調べる。長い入力の full は Cargo 側で検査する。例文は判定用のデータとして渡し、実行しない。
