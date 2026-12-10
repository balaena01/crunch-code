# Agent Trace Recorder

**Agent Trace Recorder** は、ローカル完結・自動マスク付きの AI 行動レコーダーです。通常インターフェースから正規に返るエージェント行動ログをマスク後にローカルへ保存し、デバッグ・監査・動作再現に利用できます。

学習データセット出力は別の独立設定（デフォルト OFF）に分離しており、提供元ポリシーと由来チェックを自動で強制します。

## 基本動作とプライバシー・ガバナンス原則

- **デフォルト OFF**: ユーザーが `OPTIONS → TRACE` で ON にするまで記録せず、ファイルも作成しません。
- **ローカル保存のみ**: 保存先は `DATA_DIR/trajectories/`（または指定したローカルフォルダ）です。開発者や外部サービスへ自動送信しません。
- **フェイルクローズ（安全側判定）**:
  - 学習利用許諾・再配布許諾が不明な提供元・モデルは既定で `training_allowed: false` とします。
  - ローカルランタイム（`ollama` / `local` / `vllm`）、オープンウェイト、MIT 等の OSS コードライセンスであることだけを根拠として学習利用を許可しません。
  - マスク処理の失敗またはマスク後検査での漏れ検出時はディスクへ書き込まず破棄します。
- **対応表を保存しない**: 元のパス・秘密情報とマスク後の対応表はメモリ上のみに保持し、保存しません。
- **非同期・分離実行**: 収集・マスク処理で失敗しても、通常のターン・GM・Worker・Lean 4 タスクカーネルの実行を妨げません。

## 構成（`server/trajectory/`）

- `server/trajectory/policy.js`: 提供元ポリシー、個別契約マニフェスト（`DATA_DIR/trace-policy-overrides.json`）読み込み、混合由来汚染チェック、エクスポート時再評価。
- `server/trajectory/collector.js`: 非同期収集フック。`startCapture()` で提供元ポリシーを適用し、`collection_allowed: false` の場合は開始せず、`thinking_collection_allowed: false` の場合はユーザー設定に関わらず Thinking を抑制します。
- `server/trajectory/normalizer.js`: 共通スキーマ（`schema_version: "2.0.0"`）へ正規化します。技術的なモデル出力フラグ（`loss_mask_eligible` / `is_model_output`）と利用許諾（`metadata.policy.training_allowed`）を分離し、メッセージ・ツール結果・GM 判断・Worker 報告・Git Diff に生成元由来（`origin`）を付与します。
- `server/trajectory/masker.js`: パスマスク（3 方式）、機密情報マスク、`server/keyfiles.js` 再利用による機密ファイル除外、漏れ検証、強制監査（`auditTrajectory()`）。
- `server/trajectory/storage.js`: クラッシュ耐性のある追記型 JSONL 保存、`schema_version: "1.0.0"` の非破壊読み込み、容量上限（MB）・保存期間（日）整理、3 種トークン統計集計。
- `server/trajectory/exporter.js`: デバッグ・監査出力（`debug_trace`）と学習データセット出力（5 形式）の分離、強制 Training Policy Gate、エクスポート時必須監査。

## Provider Policy と個別契約上書きマニフェスト

### 既定ポリシー（`policy_version: "2026-04-trace-v1"`）

| 提供元 | ローカル記録（デバッグ・監査） | Thinking | 学習利用 | 再配布 |
| --- | --- | --- | --- | --- |
| Anthropic / Claude Code | 許可 | 許可 | 制限（不可） | 制限（不可） |
| OpenAI / Codex | 許可 | 許可 | 制限（不可） | 制限（不可） |
| Google / Gemini / Antigravity | 許可 | 許可 | 制限（不可） | 制限（不可） |
| xAI / Grok | 許可 | 許可 | 制限（不可） | 制限（不可） |
| DeepSeek / OpenRouter | 許可 | 許可 | 制限（不可） | 制限（不可） |
| Local Runtime（Ollama / vLLM / Local） | 許可 | 許可 | 未確認（不可） | 未確認（不可） |
| Mock Agent | 許可 | 許可 | 制限（不可） | 制限（不可） |
| CrunchServer / ACP / 未知プロバイダー | 許可 | 許可 | 未確認（不可） | 未確認（不可） |

### 個別契約による許諾上書き（`DATA_DIR/trace-policy-overrides.json`）

UI には学習制限を外すチェックボックスを設けません。企業内の独自モデルや提供元との個別契約で許諾を得た場合は、`DATA_DIR/trace-policy-overrides.json` を配置して明示的に定義します。

```json
{
  "version": 1,
  "overrides": [
    {
      "match": {
        "model_provider": "ollama",
        "model_name": "qwen2.5-coder"
      },
      "collection_allowed": true,
      "thinking_collection_allowed": true,
      "training_allowed": true,
      "redistribution_allowed": false,
      "model_license": "Apache-2.0",
      "policy_basis": "社内承認済みオープンウェイトモデル（承認番号 AGR-2026-001）",
      "custom_agreement": {
        "agreement_ref": "AGR-2026-001",
        "effective_date": "2026-04-01",
        "granted_by": "AI Governance Committee",
        "scope": "internal_sft"
      }
    }
  ]
}
```

- `training_allowed: true` または `redistribution_allowed: true` を有効にするには、`custom_agreement` の 4 項目（`agreement_ref`, `effective_date`, `granted_by`, `scope`）すべてが必要です。欠けている場合はフェイルクローズで不許可になります。
- 収集禁止（`collection_allowed: false`）や Thinking 禁止（`thinking_collection_allowed: false`）などの制限方向の上書きは `custom_agreement` なしで即時適用されます。

## 混合 Trajectory の由来管理（汚染ルール）

GM → Worker、RAID、Swarm のように複数モデルが関与する実行では、参加者と各メッセージ・差分の由来（`origin`）を追跡します。

- 参加モデル・上流モデル（GM など）・派生元のうち **1 つでも学習不可（`restricted`）または未確認（`unverified`）が含まれる場合**、`provenance.status = "mixed_restricted"` となり、学習データセット出力から強制除外されます。
- デバッグ・監査出力（`debug_trace`）では、機密監査を通過すれば参照できます。

## 共通スキーマ仕様（`schema_version: "2.0.0"`）

| フィールド | 内容 |
| --- | --- |
| `schema_version` | `"2.0.0"`（旧 `"1.0.0"` も非破壊で読み込み可能） |
| `trajectory_id` | 一意なトレース ID（`traj_...`） |
| `session_id` / `task_id` / `parent_task_id` | セッション・タスク・親子タスクの紐付け ID |
| `agent_role` | `solo` / `gm` / `worker` / `orchestrator` / `swarm_worker` |
| `source_agent` / `source_model` | 実行エージェント種別・モデル識別子 |
| `environment` | `os`, `arch`, `shell`, `workspace`, `worktree`, `git_branch`, `languages`, `permission_mode` |
| `tools` | ツール定義 / JSON Schema 一覧 |
| `messages` | `system` / `user` / `assistant` / `tool`。各メッセージに技術フラグ（`loss_mask_eligible`, `is_model_output`）と由来（`origin`）を保持 |
| `outcome` | `status`（`success` / `partial_success` / `failed` / `interrupted` / `unverified`）、`completion_state`、`agent_reported_status`、`verified`、`test_results`、`error_recoveries`、`final_answer` |
| `artifacts` | `git_diff`、`task_dependencies`、`inter_agent_messages`、`gm_decisions`（各項目に `origin` を保持） |
| `metadata` | `policy`、`provenance`、`token_estimates`（`recorded` / `model_generated` / `training_eligible`）、`thinking_summary`、`created_at` |

## 2 種類のエクスポート（実体分離）

### 1. デバッグ・監査用トレース出力（`exportMode: "debug"` / `format: "debug_trace"`）

- 学習向け設定が OFF のまま利用できます。
- `loss_mask`・`trainable`・`loss_mask_eligible`・`is_model_output` を出力から完全に除外し、`export_purpose: "debug_audit"` と `policy_version` を付与します。
- 書き出し前に必ず `auditTrajectory()` を実行し、重大な機密情報や未マスクの生パスが見つかれば書き出しを拒否します（HTTP 422）。

### 2. 学習データセット出力（`exportMode: "training"`）

- 独立設定 `trainingExportEnabled`（デフォルト OFF）を ON にしたときだけ利用できます。OFF のときは API 直接呼び出しでも HTTP 403 で拒否します。
- 対応形式（5 種）: `full` / `openai_messages` / `assistant_turns` / `gm_only` / `worker_only`。
- すべての形式に強制的な **Training Policy Gate** を適用します。`licenseFilter: "all"` を指定しても、制限対象・未確認・混合由来データを回避・出力できません。
- 書き出し時点で最新ポリシー＋`trace-policy-overrides.json` を再評価し、さらに `auditTrajectory()` を必ず再実行して重大な漏れがあれば書き出しを拒否します。

## 旧データ（`schema_version: "1.0.0"`）との互換性

- 既存の `1.0.0` JSONL ファイルは書き換え・削除せずそのまま読み込めます。
- 由来・許諾根拠が不足している `1.0.0` データは既定で `unverified` として扱い、デバッグ閲覧・デバッグ出力（監査通過時）は可能ですが学習出力からは除外します。
- `DATA_DIR/trace-policy-overrides.json` に有効な個別契約ルールを追加した場合、単独実行の `1.0.0` データもエクスポート時点で再評価されます（親タスク由来不明の子トレースは引き続き `unverified` として保護します）。

## 設定方法（`OPTIONS → TRACE`）

設定は `DATA_DIR/trajectory-config.json` に保存されます（初回既定は `enabled: false`, `trainingExportEnabled: false`）。

- **Agent Trace Recorder ON/OFF**: 全体の記録スイッチ。
- **パスマスク方式**: `Randomized Path`（既定） / `Normalized Path` / `Relative Path`。
- **プロジェクト別設定**: 登録プロジェクトごとの記録 / 除外。
- **記録対象**: 12 項目の個別 ON/OFF（ポリシー制限項目は自動で抑制）。
- **保存先と上限**: 保存先フォルダ、容量上限（既定 500 MB）、保存期間（既定 90 日）。
- **記録統計**: 総記録トークン数・モデル生成トークン数・学習利用可能トークン数を分離表示。
- **提供元ポリシー一覧**: 読み取り専用で各提供元の判定と根拠、上書きマニフェスト状態を確認可能。

## 既知の制約

- 自動マスクは既知の資格情報形式・構造化キー・エントロピー・OS パス規則に基づくため、自然文中の自由形式の個人情報や固有仕様名の完全匿名化は保証しません。書き出し前に必ず監査チェックとサンプル確認を行ってください。
- Thinking を返さないモデル・ハーネスでは `reasoning_type: "unavailable"` となり、推測補完しません。
- Chat Template 変換は学習パイプライン側の責務としてエクスポート処理から分離しています。
