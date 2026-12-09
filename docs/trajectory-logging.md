# Masked Trajectory Logging

Crunch Code 上で実行される AI エージェント（Claude Code / Codex / Gemini / Antigravity / Grok / ACP / CrunchServer / OpenAI 互換 / Mock / GameMaster / RAID Worker / Swarm Worker）の行動ログを、マスク処理のあとにローカルへ JSONL 形式で保存し、SFT・選好学習・評価用データセットとして書き出す機能です。

## 基本動作とプライバシー境界

- **デフォルト OFF**: ユーザーが `OPTIONS → TRAJECTORY` で ON にするまで収集せず、ファイルも作成しません。
- **ローカル保存のみ**: 保存先は `DATA_DIR/trajectories/`（または設定したローカルフォルダ）です。開発者や外部サービスへ自動送信しません。
- **フェイルクローズ**: マスク処理でエラーが起きた場合、またはマスク後検査で機密情報や元のホーム・ワークスペースパスが残っていた場合、その Trajectory は保存せず `maskedDroppedCount` を加算します。
- **対応表を保存しない**: 元のパス・秘密情報とマスク後の対応表はメモリ上にのみ保持し、ディスクへ書き出しません。
- **非同期・分離実行**: 収集処理は非同期で動き、失敗しても通常のターン・GM・Worker・タスクカーネルの実行を止めません。
- **利用許諾の分離**: 収集・学習への利用・第三者への公開は別の行為です。各モデル提供元の規約と対象リポジトリのライセンスを確認したうえでエクスポートしてください。

## 構成（`server/trajectory/`）

- `server/trajectory/collector.js`: 非同期収集フック。並列エージェントごとに独立したキャプチャとマスカを生成し、ログ混在を防ぎます。
- `server/trajectory/normalizer.js`: 全エージェントのイベントを共通スキーマ（`schema_version: "1.0.0"`）へ正規化します。`server/diffs.js` を再利用して差分を抽出し、テスト実行結果による検証とエージェント自己申告を分離します。
- `server/trajectory/masker.js`: パスマスク（3方式）、機密情報マスク（正規表現・資格情報形式・構造化キー名・エントロピー）、`server/keyfiles.js` 再利用による機密ファイル除外、マスク後漏れ検証、エクスポート前監査を行います。
- `server/trajectory/storage.js`: クラッシュ耐性のある追記型 JSONL 保存、不完全 Trajectory の復元、容量上限（MB）・保存期間（日）の自動整理、統計集計を行います。
- `server/trajectory/exporter.js`: 5形式の JSONL 出力、フィルタリング、エクスポート前チェックを行います。

## 共通スキーマ仕様（`schema_version: "1.0.0"`）

| フィールド | 内容 |
| --- | --- |
| `schema_version` | `"1.0.0"` |
| `trajectory_id` | 一意な Trajectory ID（`traj_...`） |
| `session_id` | セッション ID |
| `task_id` | タスク ID（ターン ID または Worker タスク ID） |
| `parent_task_id` | 親タスク ID（GM と Worker の関連付けに使用。単独実行時は `null`） |
| `agent_role` | `solo` / `gm` / `worker` / `orchestrator` / `swarm_worker` |
| `source_agent` | 元のエージェント種別（`claude-code`, `codex`, `mock` など） |
| `source_model` | 元のモデル識別子 |
| `environment` | `os`, `arch`, `shell`, `workspace`, `worktree`, `git_branch`, `languages`, `permission_mode` |
| `tools` | ツール定義 / JSON Schema 一覧 |
| `messages` | `system` / `user` / `assistant` / `tool` の順序付き配列 |
| `outcome` | `status`（`success` / `partial_success` / `failed` / `interrupted` / `unverified`）、`completion_state`（`complete` / `incomplete`）、`agent_reported_status`、`verified`、`test_results`、`error_recoveries`、`final_answer` |
| `artifacts` | `git_diff`、`task_dependencies`、`inter_agent_messages`、`gm_decisions` |
| `metadata` | `created_at`, `duration_ms`, `project_id`, `provider`, `license_eligibility`, `token_estimates`, `thinking_summary` |

### `messages` の詳細

- `assistant`: `reasoning_content`（文字列または `null`）、`reasoning_type`（`complete` / `summarized` / `unavailable`）、`content`、`tool_calls`、`trainable: true`。取得不能な Thinking は推測補完せず、`reasoning_content: null`, `reasoning_type: "unavailable"` とします。
- `tool`: `tool_call_id` で対応する `tool_calls[].id` と結び付け、並列ツール呼び出しとイベント順序を保持します（`trainable: false`）。
- `system` / `user`: 環境・入力コンテキストとして `trainable: false` を付与します。

## 設定方法（`OPTIONS → TRAJECTORY`）

設定は `DATA_DIR/trajectory-config.json` に保存されます（初回既定は `enabled: false`）。

- **ON / OFF**: 全体の収集スイッチ。OFF にすると新規収集を即時停止します。
- **パスマスク方式**:
  1. `Randomized Path`（デフォルト）: Trajectory ごとに異なる架空パス（例: `C:\Users\user_a1b2c3\workspaces\proj_d4e5f6`）を生成します。同一 Trajectory 内では一貫して同じパスへ変換し、OS ごとの形式（Windows / WSL UNC / WSL `/mnt/c` / Linux）と階層構造を保ちます。
  2. `Normalized Path`: 共通の正規化パス（例: `C:\Users\user\workspaces\project`）へ変換します。
  3. `Relative Path`: プロジェクト基準の相対パス（例: `./src/app.js`, `~/...`, `./tmp/...`）へ変換します。
- **プロジェクト別設定**: `OPTIONS → FOLDERS` の登録プロジェクトごとに「収集する / 除外中」を切り替えられます。
- **収集対象**: System Prompt / User Prompt / Thinking / Assistant Message / Tool Definitions / Tool Calls / Tool Results / Git Diff / テスト結果 / エラー復帰記録 / GM の判断・分解 / エージェント間通信を個別に ON/OFF できます。
- **保存先と上限**: 保存先フォルダ、容量上限（既定 500 MB）、保存期間（既定 90 日、0 で無制限）を設定できます。

## 保存構造と異常終了への耐性

各 Trajectory は `<storageDir>/records/<trajectory_id>.jsonl` へ追記保存します。

1. 開始時にマスク済みの `start` レコードを 1 行追記します。
2. 終了時にマスク・漏れ検査済みの `complete` レコードを 1 行追記します。
3. プロセス異常終了などで `complete` 行が無い場合でも、保存済みの先行行は破損せず、読み込み時に `outcome.completion_state = "incomplete"`, `outcome.status = "interrupted"` として識別できます。

## エクスポート方法

`OPTIONS → TRAJECTORY` の「データセットのエクスポート」または `/api/trajectory/export/review`・`/api/trajectory/export` を使用します。

### 出力形式（5種）

1. `full`: 完全な Trajectory JSONL
2. `openai_messages`: OpenAI-style Messages JSONL（各メッセージの `trainable` と配列 `loss_mask` を保持。モデル固有の Chat Template 変換は含みません）
3. `assistant_turns`: Assistant Turn 単位 JSONL（`context_messages` + `target`）
4. `gm_only`: GM / Orchestrator 専用データセット JSONL
5. `worker_only`: Worker / Swarm / Solo 専用データセット JSONL

### フィルタ

- エージェント（`agent`）、モデル（`model`）、結果状態（`outcome`）、検証済みタスクのみ（`verifiedOnly`）、Thinking の有無（`hasThinking`）、使用ツール（`tool`）、言語（`language`）、トークン長（`minTokens` / `maxTokens`）、収集期間（`fromDate` / `toDate`）、利用許諾フィルタ（`licenseFilter`）。

### エクスポート前チェック

「エクスポート前チェック」を実行すると、対象件数・出力行数・推定学習トークン数・残存警告（高エントロピー文字列・外部 URL・IPv4 等）・マスク済みサンプル（最大 3 件）を確認できます。

## 既知の制約

- 自動マスクは既知形式・構造化キー・エントロピーに基づく検出であり、自然文中に書かれた自由形式の個人情報（社名・人名・固有仕様名など）の完全な匿名化は保証しません。書き出し前に必ず「エクスポート前チェック」とサンプル閲覧で確認してください。
- Thinking テキストを返さないモデル・ハーネス（redacted や非公開推論モデル）では `reasoning_type: "unavailable"` となります。
- テスト実行の自動判定は既知のテストコマンドパターンに基づきます。独自スクリプトで検証した場合は `unverified` として記録されることがあります。
- Chat Template への変換は学習パイプライン側で行う前提のため、エクスポート処理には含めていません。
