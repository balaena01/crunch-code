---
name: guard-key-context-probe
description: 鍵ファイルの禁則で誤警告や見逃しを調べるときに使う。単独・入れ子のファイル存在確認、鍵への読み書き、通常の指示を接頭辞や区切りごとに試し、HEAD と作業ツリーで期待と違う判定を示す。
metadata:
  crunch-icon: "🔑"
---

1. Crunch Code のリポジトリ直下で実行する。以下の `$skill` には、この SKILL.md があるフォルダの絶対パスを入れる。セッションの `CRUNCH_SCRATCH` を使う。実際の鍵や利用者のコマンドは渡さない。

   ```powershell
   node "$skill/scripts/probe.mjs"
   ```

2. `scripts/probe.mjs` の合成例を変更前と変更後に同じ条件で流す。前後の作業ツリーだけを再検査する場合は `node "$skill/scripts/probe.mjs" --work-only` を使う。比較中は HEAD を変えない。スクリプトは `ctx-keys/context-*` に仮のホームと repo を作り、再パースポイントを検査する。合成文は JS の判定にだけ渡し、承認はすべて拒否する。合成文をシェルで実行しない。
3. 表の `-` は禁則警告なし。通常の承認確認は数えない。`NEW` は作業ツリーだけで失敗、`BOTH` は両方で同じ失敗、`CHANGED` は両方で異なる失敗、`FIXED` は HEAD だけで失敗。`FAIL` は作業ツリー単独の失敗。未コミットの変更が複数ある場合は変更前の WORK とも照合する。`keyHit-mismatch` は直接判定と承認時の判定の不一致。該当例を リポジトリの `scripts` フォルダにある `guard-key-context-test.mjs` と照らし、`server/approvals.js`、`server/keyfiles.js`、`server/write-cmds.js` を確認する。
4. 終了値 0 は成功、1 は WORK に失敗あり。2 または `CLEANUP OK` がない場合は検査未完了として失敗した段階を伝える。他の回のフォルダをまとめて消さない。完了時は WORK で落ちた例の名前と件数だけを報告する。
