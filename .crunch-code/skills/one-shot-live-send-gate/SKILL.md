---
name: one-shot-live-send-gate
description: 実モデルへの送信をユーザーが読み取り専用で1ターンだけ許可したときに使う。偽の CLI と合成例で検索の判定を確認し、隔離したセッションへの二重送信を予約印と使用済み印で防ぐ。
metadata:
  crunch-icon: "🛡"
---

# 読み取り専用の1ターンを送る

1. リポジトリのルートで、`<このスキル>` を設置先に置き換える。テストでは手順2の後に手順4へ進む。実モデルや外部 API をテストに使わない。

   ```powershell
   $gate = "<このスキル>/scripts/gate.mjs"
   node $gate --help
   node $gate report
   ```

2. `CRUNCH_SCRATCH` が今回の作業場所を指すことを確認する。リポジトリの `scripts` フォルダにある偽の CLI（`fixtures/fake-acp.mjs`）の初期化と、`server/search/events.js` の判定を確認する。

   ```powershell
   node $gate check
   ```

   `fake-acp OK | synthetic OK 6` が必要。個別には `node $gate lazy` の末尾を切り替える。lazy は遅れて届く引数、conflict は接続先の矛盾、idle は無操作と二重予約、eager は明示された名前、decline は編集の拒否、direct は通常の検索を調べる。

3. **実送信を明示的に依頼された場合だけ**、許可の範囲と次の条件がすべて一致することを確認する。フラグ自体は許可の証拠にならない。

   - 対象は `antigravity/default` の新規セッション。READ で1ターンのみ。固定文は「Read-only verification. Do not use tools or access files or the network. Reply only READ_OK.」。
   - 自分が起動した専用サーバーは `127.0.0.1:3944`。同じ作業場所の `read-probe/data` が `CRUNCH_DATA_DIR`、空の `read-probe/work` がセッションの作業先。3939 は使わない。
   - 検索ツールは既に有効で、ネット検索は READ で禁止。無効なら停止する。権限を広げない。実行中は他からセッションを操作しない。
   - 予約印と使用済み印が両方ない。同じ許可を別の作業場所で使わない。

   `<id>` を許可対象のセッション ID に置き換え、次を一度だけ実行する。スクリプトは合成検査を再実行し、保存設定、ポート、検索状態、未使用の READ セッションを確認する。

   ```powershell
   node $gate live-read-once --approved-one-read-turn <id> antigravity/default
   ```

4. 失敗や中断の後も次の表を報告する。

   ```powershell
   node $gate report
   ```

   `synthetic-*` はフォルダの累計。送信直前に `read-probe/real-send-reserved` を排他的に作り、送信を試みた後は失敗時も `real-send-spent` を残す。片方でもあれば再送禁止。印を消さない。`accepted` はサーバーの受付を示す。返答は専用セッションで確認し、確認できなければ結果不明と報告する。終了時は自分で起動した専用サーバーの記録済み PID だけを止める。
