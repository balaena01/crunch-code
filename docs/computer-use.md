# Computer Use 連携（`crunch-mouse`）

Crunch Code は、外部のマルチエージェント GUI 操作エンジン `crunch-mouse`（Windows / Linux / macOS 対応）と stdio JSON-RPC 2.0（MCP）で連携します。`crunch-mouse` が入っていない環境でも、Crunch Code はそのまま通常どおり起動・動作します。

## 構成

- `server/computer-use.js`: `crunch-mouse mcp` の遅延起動 stdio MCP クライアントと、セッションのキャラクター画像解決。
- `server/computer-use-mcp.js`: 単一の共有 `crunch-mouse` を全セッション・GameMaster へ公開する Streamable HTTP MCP ホスト（`POST /api/computer-use/mcp`）およびハーネス用キット（`computerUseKit`）。
- `server/gm/computer-use.js`: GameMaster の `crunch` MCP サーバーへ登録する `mouse_*` 管理ツール群。
- `server/routes/computer-use.js`: ローカル PC 専用のステータス確認・緊急停止 REST API。
- `web/js/extensions.js`: `OPTIONS → EXTENSIONS` 内の状態表示・インストール／アンインストール・緊急停止・MCP 自動接続スイッチ、および `SETUP` の任意拡張機能ステップ。

## バイナリと Lean 4 カーネルの自動探索

`crunch-mouse` のバイナリは次の順で探します。

1. 環境変数 `CRUNCH_MOUSE_BIN`（`off` / `0` / `false` / `none` の場合は無効。存在しないパスを指定した場合は未導入として扱う）
2. ローカル開発ビルド（`binaries/crunch-mouse` および兄弟フォルダの `../crunch-mouse/target/release/crunch-mouse`。Windows は `.exe` 付き）
3. ダウンロード済み拡張バイナリ（`DATA_DIR/extensions/crunch-mouse/<tag>/<platform>/crunch-mouse`、Windows は `crunch-mouse.exe`、SHA-256 検証済み。`<platform>` は `win32-x64` / `win32-arm64` / `linux-x64` / `linux-arm64` / `darwin-arm64` / `darwin-x64`）
4. `PATH` 上の `crunch-mouse`（Windows は `crunch-mouse.exe`）

Lean 4 形式検証カーネル（`crunch-mouse-kernel`、Windows は `crunch-mouse-kernel.exe`）は次の順で探し、見つかった場合は `--kernel <path>` を自動で渡します。

1. 環境変数 `CRUNCH_MOUSE_KERNEL`（`off` の場合は渡さない）
2. 見つかった `crunch-mouse` バイナリと同階層、またはその 2 階層上の `kernel/.lake/build/bin/crunch-mouse-kernel`（Windows は `.exe` 付き）
3. リポジトリ内の `binaries/crunch-mouse-kernel`（Windows は `.exe` 付き）
4. 兄弟フォルダの `../crunch-mouse/kernel/.lake/build/bin/crunch-mouse-kernel`（Windows は `.exe` 付き）

`crunch-mouse` はサーバー起動時には立ち上げず、初回ツール呼び出し時に遅延起動します。Crunch Code の終了・再起動時は stdin を閉じて終了を待ち、残ったロックや仮想カーソルを片付けます。

エージェントセッションで `crunch-mouse` が見つかる場合、セッションの環境変数に `CRUNCH_MOUSE_BIN`（および見つかっていれば `CRUNCH_MOUSE_KERNEL`）を渡します。

## 共有 Streamable HTTP MCP（`POST /api/computer-use/mcp`）

`OPTIONS → EXTENSIONS` の「Crunch Mouse」カードで「AI セッションへ自動接続」を ON（`settings.computerUseMcp = true`、初期値は **OFF**、環境変数 `CRUNCH_COMPUTER_USE_MCP` で固定可能）にすると、対応ハーネス（Claude Code / Codex / Grok Build / Gemini CLI / ACP）のセッションと GameMaster のターンへ `crunch-mouse` MCP（Codex では `crunch_mouse`）を自動接続します。

全セッションと GameMaster は Crunch Code 本体の単一 `crunch-mouse` 子プロセスを共有するため、Lean 4 カーネル・排他ロック表・仮想カーソルオーバーレイ・緊急停止状態が 1 つに統一されます。

### 公開ツール（17 種・フラット JSON スキーマ）

| 区分 | ツール名 |
| --- | --- |
| 読み取り（5 種） | `list_windows`（`verbose` 対応）, `get_state`, `get_kernel_status`, `screenshot`（`grid` / `grid_step` 対応）, `get_ui_tree` |
| 割り当て・進捗（3 種） | `assign_window`, `unassign_window`, `update_task_progress` |
| 非干渉操作（7 種・`STRICT_ISOLATED`） | `move`（`duration_ms` 対応）, `click`（`duration_ms` / `wait_after_ms` 対応）, `drag`, `scroll`, `type_text`, `press_key`, `invoke_element` |
| 安全・再開（2 種） | `resume`（自セッションの一時停止解除）, `emergency_stop` |

### セッション紐付け・自動補完・中断クリーンアップ

- **認証**: ローカルループバック（`isLocalRequest(req)`）かつターンごとの 32 バイトランダム Bearer トークンのみ許可します。リモート・Tailnet・プロキシ経由は `403` を返します。
- **`agent_id` 強制**: サーバー側でトークンに紐づく `sessionId`（GameMaster は `gamemaster`）を強制設定し、AI による他セッションの `agent_id` 詐称を防ぎます。
- **キャラクター・`cursor_id` 自動補完**: `assign_window` 時にセッションのキャラクター名と PNG アイコンを自動付与し、発行された `cursor_id` を記憶します。後続の `move` / `click` / `screenshot` / `get_ui_tree` / `update_task_progress` 等で `cursor_id` を省略しても自動補完します。
- **スクリーンショット保存**: `screenshot` は MCP の `image` ブロックとメタデータ JSON を両方返し、セッションの `scratch` フォルダがあれば `scratch/cu-snap-<n>.png` にも保存して `saved_path` を返します。
- **外部データの隔離**: `list_windows` と `get_ui_tree` の出力は `<session-output>` で包みます。
- **中断時の自動解放**: ターンが中断（`signal.aborted`）された場合、そのターンで新たに `assign_window` したウィンドウを自動で `unassign_window` します。

### 権限モード連動（自己ガード済み MCP）

`crunch-mouse` MCP は `selfGuarded: true` としてハーネスへ登録されるため、ハーネス側で二重の承認ダイアログは出ず、`POST /api/computer-use/mcp` 内で権限モードを一度だけ判定します。

| 権限モード | 動作 |
| --- | --- |
| `read` | 読み取り 5 ツールと `emergency_stop`（`reset: false`）のみ許可。それ以外（`resume` を含む）は即座に拒否 |
| `ask` / `edit` | 読み取り 5 ツール・`update_task_progress`・`unassign_window`・`emergency_stop`（`reset: false`）はそのまま実行。GUI 操作・`resume`・`emergency_stop`（`reset: true`）は BOSS カードで確認 |
| `full` | そのまま実行（Lean 4 カーネル・`STRICT_ISOLATED`・昇格ウィンドウ拒否・緊急停止ホットキーは常に有効） |

## GameMaster の管理ツール（`mouse_*`）

| ツール名 | 権限レベル | 役割 |
| --- | --- | --- |
| `mouse_status` | `read` | 利用可否、バイナリパス、`kernel_mode`（`lean4` / `rust_mirror`）、稼働中カーソル、割り当て済みウィンドウ、緊急停止状態を返す |
| `mouse_windows` | `read` | 操作可能なデスクトップウィンドウと対応バックエンド一覧を返す（`list_windows`）。タイトルは外部データとして `<session-output>` で包む |
| `mouse_assign` | `normal` | 指定セッション（`#n` または ID）へウィンドウを排他割り当てする（`assign_window`）。キャラクター名と PNG アイコンを自動解決する |
| `mouse_handoff` | `normal` | あるセッションから別セッションへ、ウィンドウ所有権とタスク文脈をアトミックに引き継ぐ（`handoff_window`）。引き継ぎ先キャラクターの PNG アイコンを自動解決する |
| `mouse_progress` | `read` | 仮想カーソル上の進捗（`0..100`）と作業ラベルを更新する（`update_task_progress`） |
| `mouse_release` | `normal` | ウィンドウ割り当てを解除し、ロックを解放する（`unassign_window`） |
| `mouse_emergency_stop` | `read` | 緊急停止を即時実行する（`emergency_stop`）。`reset: true` での解除のみ `normal` 権限を確認する |

## キャラクターのカーソルアイコン解決

`mouse_assign`、`mouse_handoff`、および共有 MCP の `assign_window` は、次の優先順でキャラクターを選びます。

1. 引数で明示された `character_id`
2. 対象セッションの `session.character`
3. 標準キャラクター `kujira`（夜汐くじら）

`portrait.png` が 3×3 の表情シートである場合は、左上の通常顔セル（例: 48×48）を切り出して `DATA_DIR/computer-use/avatars/<id>.png` にキャッシュし、`icon_path` として `crunch-mouse` へ渡します。

## ローカル限定セキュリティ境界と緊急停止

REST API および MCP エンドポイントは `server/security.js` の `isLocalRequest(req)` で保護され、この PC のループバック（`127.0.0.1` / `::1`）からの直接リクエストのみ許可します。Tailnet、LAN、または `X-Forwarded-For` / `Tailscale-User-Login` ヘッダを含むリモート経由のリクエストには常に `403` を返します。

- `GET /api/computer-use/status`: 状態取得（未起動時は起動せずに待機状態を返す。`?live=1` でライブ問い合わせ）
- `POST /api/computer-use/emergency-stop`: 緊急停止の実行（`{ "reason": "...", "reset": false }`）。Crunch Code 画面のページパス（`X-Crunch-Pass`）と JSON リクエストが必要
- `POST /api/computer-use/mcp`: 共有 `crunch-mouse` Streamable HTTP MCP（ローカルループバック＋ターンごとの Bearer トークン必須）

`OPTIONS → EXTENSIONS` の「Crunch Mouse」カードから、この PC 上でのみインストール・アンインストール・状態確認・ロック中ウィンドウ確認・緊急停止・MCP 自動接続の ON/OFF を行えます。

## テスト

モック stdio JSON-RPC フィクスチャを使った自動テストを実行できます。

```sh
node scripts/computer-use-test.mjs
```
