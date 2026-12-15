---
name: watch-event-deadline-probe
description: crunch-sh のファイル変更後に検索キャッシュの無効化テストが特定の OS だけで落ちるときに使う。serve の cache_stats を期限まで読み、監視通知の遅れと文字列索引の更新不良を切り分ける。
metadata:
  crunch-icon: "⏱"
---

1. 調べたい OS と CPU で、対象の変更を含むビルドと、書き込める作業用フォルダの絶対パス `CRUNCH_SCRATCH` を確認する。以下の `scripts/watch.mjs` はこのスキル内のファイル。リポジトリのルートから実行するときはスクリプトを絶対パスで指定する。

   ```sh
   node scripts/watch.mjs --help
   node scripts/watch.mjs
   ```

   既定は `shell/target/debug/crunch-sh`（Windows は拡張子 `.exe`）、期限は 5000 ms。別のビルドと期限を指定する例は `node scripts/watch.mjs shell/target/release/crunch-sh 8000`。

2. スクリプトは scratch の新しいフォルダ内に検索用ファイル、データ先、HOME、TEMP を分け、専用の `serve` を起動して最後に終了する。実際の作業ファイルや稼働中のサーバーは使わない。`cold` で監視先、ファイル数、キャッシュに見つからなかった回数（file_misses）がいずれも 1 以上か確認する。`warm` は同じ検索で不一致を索引から判定し、literal_skips が 1 増え、literal_index_bytes が 512 になる。

3. 書き換え完了から invalidations が増えた応答までの `observed_ms` を読む。待つ間は cache_stats だけを呼ぶ。再検索するとファイルの大きさの違いでも無効化される。固定回数や sleep で待たない。

4. OS、CPU、期限、観測時間と出力表を報告する。判定には次の表を使う。

   | 結果 | 判定 |
   | --- | --- |
   | PASS | 通知後に索引が消え、reload と recheck で変更後の語が見つかった。スキップ数は増えず索引は 512 バイトに戻った。元の検査より通知が遅ければ待ち不足が候補。 |
   | No invalidation by deadline | 期限内の無効化に失敗。監視登録とイベント処理を調べる。期限後の遅延と通知の欠落はこの結果だけでは区別できない。 |
   | 通知後の FAIL | 古い内容の残存、再読み込み、索引の作り直しを順に調べる。 |
   | Missing counter、応答なし、監視先なし | 測定条件を確認する。統計が欠ける場合は対象版の実行ファイルを指定し直す。 |

   該当箇所は `shell/crates/crunch-sh/src/cache.rs` と `shell/crates/crunch-sh/tests/phase3_integration.rs` の `sh_plus_literal_index_checks_candidates_and_invalidates_with_contents`。
