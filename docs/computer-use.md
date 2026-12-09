# Computer Use 連携（`crunch-mouse`）

Crunch Code は、外部の Windows 向けマルチエージェント GUI 操作エンジン `crunch-mouse` と stdio JSON-RPC 2.0（MCP）で連携します。`crunch-mouse` が入っていない環境でも、Crunch Code はそのまま通常どおり起動・動作します。

## 構成

- `server/computer-use.js`: `crunch-mouse mcp` の遅延起動 stdio MCP クライアントと、セッションのキャラクター画像解決。
- `server/gm/computer-use.js`: GameMaster の `crunch` MCP サーバーへ登録する `mouse_*` ツール群。
- `server/routes/computer-use.js`: ローカル PC 専用のステータス確認・緊急停止 REST API。
- `web/js/computer-use.js`: `OPTIONS → SAFETY` 内の状態表示と緊急停止ボタン。

## バイナリと Lean 4 カーネルの自動探索

`crunch-mouse` のバイナリは次の順で探します。

1. 環境変数 `CRUNCH_MOUSE_BIN`（`off` / `0` / `false` / `none` の場合は無効。存在しないパスを指定した場合は未導入として扱う）
2. リポジトリ内の `binaries/crunch-mouse.exe`
3. 兄弟フォルダの `../crunch-mouse/target/release/crunch-mouse.exe`
4. `PATH` 上の `crunch-mouse.exe`

Lean 4 形式検証カーネル（`crunch-mouse-kernel.exe`）は次の順で探し、見つかった場合は `--kernel <path>` を自動で渡します。

1. 環境変数 `CRUNCH_MOUSE_KERNEL`（`off` の場合は渡さない）
2. 見つかった `crunch-mouse` バイナリと同階層、またはその 2 階層上の `kernel/.lake/build/bin/crunch-mouse-kernel.exe`
3. リポジトリ内の `binaries/crunch-mouse-kernel.exe`
4. 兄弟フォルダの `../crunch-mouse/kernel/.lake/build/bin/crunch-mouse-kernel.exe`

`crunch-mouse` はサーバー起動時には立ち上げず、初回ツール呼び出し時に遅延起動します。Crunch Code の終了・再起動時は stdin を閉じて終了を待ち、残ったロックや仮想カーソルを片付けます。

エージェントセッションで `crunch-mouse` が見つかる場合、セッションの環境変数に `CRUNCH_MOUSE_BIN`（および見つかっていれば `CRUNCH_MOUSE_KERNEL`）を渡します。

## GameMaster の MCP ツール（`mouse_*`）

| ツール名 | 権限レベル | 役割 |
| --- | --- | --- |
| `mouse_status` | `read` | 利用可否、バイナリパス、`kernel_mode`（`lean4` / `rust_mirror`）、稼働中カーソル、割り当て済みウィンドウ、緊急停止状態を返す |
| `mouse_windows` | `read` | 操作可能な Windows ウィンドウと対応バックエンド一覧を返す（`list_windows`）。タイトルは外部データとして `<session-output>` で包む |
| `mouse_assign` | `normal` | 指定セッション（`#n` または ID）へウィンドウを排他割り当てする（`assign_window`）。キャラクター名と PNG アイコンを自動解決する |
| `mouse_handoff` | `normal` | あるセッションから別セッションへ、ウィンドウ所有権とタスク文脈をアトミックに引き継ぐ（`handoff_window`）。引き継ぎ先キャラクターの PNG アイコンを自動解決する |
| `mouse_progress` | `read` | 仮想カーソル上の進捗（`0..100`）と作業ラベルを更新する（`update_task_progress`） |
| `mouse_release` | `normal` | ウィンドウ割り当てを解除し、ロックを解放する（`unassign_window`） |
| `mouse_emergency_stop` | `read` | 緊急停止を即時実行する（`emergency_stop`）。`reset: true` での解除のみ `normal` 権限を確認する |

## キャラクターのカーソルアイコン解決

`mouse_assign` と `mouse_handoff` は、次の優先順でキャラクターを選びます。

1. 引数で明示された `character_id`
2. 対象セッションの `session.character`
3. 標準キャラクター `kujira`（夜汐くじら）

`portrait.png` が 3×3 の表情シートである場合は、左上の通常顔セル（例: 48×48）を切り出して `DATA_DIR/computer-use/avatars/<id>.png` にキャッシュし、`icon_path` として `crunch-mouse` へ渡します。

## ローカル限定セキュリティ境界と緊急停止

REST API は `server/security.js` の `isLocalRequest(req)` で保護され、この PC のループバック（`127.0.0.1` / `::1`）からの直接リクエストのみ許可します。Tailnet、LAN、または `X-Forwarded-For` / `Tailscale-User-Login` ヘッダを含むリモート経由のリクエストには常に `403` を返します。

- `GET /api/computer-use/status`: 状態取得（未起動時は起動せずに待機状態を返す。`?live=1` でライブ問い合わせ）
- `POST /api/computer-use/emergency-stop`: 緊急停止の実行（`{ "reason": "...", "reset": false }`）。Crunch Code 画面のページパス（`X-Crunch-Pass`）と JSON リクエストが必要

`OPTIONS → SAFETY` の「COMPUTER USE (crunch-mouse)」欄から、この PC 上でのみ状態確認と緊急停止ボタンを使えます。

## テスト

モック stdio JSON-RPC フィクスチャを使った自動テストを実行できます。

```sh
node scripts/computer-use-test.mjs
```
