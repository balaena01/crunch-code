---
name: add-agent-harness-checklist
description: 新しいエージェント（ハーネス。例 Grok Build、Gemini CLI）を Crunch Code に足すとき、ターンだけでなく USAGE と全部の機能で動くところまで作る手順。直す場所の一覧（OK / MISSING と、まねる元の行）を scripts/agent-touchpoints.mjs で出す。ハーネスを足す前、足したあと、「USAGE が空」と言われたときに使う。
metadata:
  crunch-icon: "🤖"
---

# 新しいエージェントを足すときの手順

ターンが動いても、終わりではない。**USAGE と、Crunch Code の全部の機能で動いて終わり。**
できない項目は、理由（公式の手段がない、CLI にない）をユーザーにそのまま伝える。

例として、作り終わったエージェント（既定は `grok`）の書き方をまねる。

## 1. 直す場所の一覧を出す

リポジトリの一番上で流す。ファイルは書き換えない。

```
node <このスキル>/scripts/agent-touchpoints.mjs --agent <id> --label "<画面の名前>"
```

- `<id>` は `server/harness/<id>.js` の名前（例 `gemini`）。
- 各行が `OK`（もうある）か `MISSING`（ない）。`MISSING` には、まねる元の `ファイル:行` が出る。
- `SKIP?` は画像を作れるエージェントだけの項目（キャラの絵）。
- 作業のあとにもう一度流し、`MISSING` が残っていないか見る。

## 2. 起動と検出（server/harness/）

1. 通常の ACP 対応 CLI を一覧で足すだけなら `server/harness/acp-list.js` と `server/harness/acp-agents.js` に定義を足す（`server/harness/index.js` が `ACP_HARNESSES` を自動展開する）。専用ハーネスとして作るときは `server/harness/<id>.js` を作り、`ID`・`LABEL`・`INSTALL_HINT`・`status()`・`LOGIN_METHODS`・`login()`・`logout()`・`listModels()`・`runTurn()`・`usage()`・`CAPS` を出す。ACP で話す CLI なら `server/harness/acp.js` を使う。
2. 実行ファイルの場所を上書きする環境変数を決める（`BIN_ENV = '<ID>_BIN'` → `CRUNCH_<ID>_BIN`）。
3. `server/harness/index.js` の `MODULES` に足す。
4. `server/harness/bin.js` の `OWN_ENV` に、そのエージェントの環境変数の頭（例 `/^(XAI|GROK)_/i`）を足す。

## 3. USAGE（server/usage.js）

1. 公式の読み方を探す。順番: CLI の `--help` とサブコマンド → 同梱のドキュメント → 実行ファイルの文字列。ACP なら拡張メソッド（Grok Build は `_x.ai/billing`）を探す。
2. 試しに CLI を動かすときは PowerShell を使う（Git Bash は `/usage` のような引数をパスに書き換える）。モデルを動かす読み方は使わない。
3. `server/harness/<id>.js` に `usage()` を書き、`{ state, bars: [{ minutes, label, usedPercent, resetsAt }], lines, plan, source }` の形で返す。
4. `server/usage.js` の `harnessItem()` に `if (h.id === '<id>')` を足す。
5. RAID の `nearLimit` と待ちは同じ bars を見る。bars に枠と戻る時刻を入れる。

## 4. 画面と言葉（web/）

1. USAGE の画面（`web/js/usage.js`）はエージェントごとの分岐がない。新しい種類の行を出すときだけ、`web/js/locales/usage.js` に `usage.line.<key>` を日本語と英語の両方で足す。
2. スクリプトが `MISSING` と出した画面の場所（PARTY のアイコン、ARENA の見た目、GUILD の providerLimits、スキルの渡し方、装備の経路、OPTIONS のログイン・インストールの文）を足す。
3. 画面の文字は `web/js/locales/` に日本語と英語の両方で書く。

## 5. テスト（本物のモデルを呼ばない）

ここで言うファイルは、リポジトリの scripts フォルダの中にある（このスキルの scripts フォルダではない）。

1. 偽の CLI を、リポジトリの scripts フォルダの fixtures に用意する。ACP なら fixtures の fake-acp.mjs に、そのエージェントの引数と USAGE のメソッドの答えを足す。あわせて、実機ログからツール呼び出し・許可要求（lazy MCP の `call_mcp_tool` や `crunch-sh` を含む）の 1 サンプルをそのままフィクスチャへ写し、テストで再現できるようにする。
2. サーバーのテスト（リポジトリの scripts フォルダの server-test.js）で、サーバーの環境（`CRUNCH_CLAUDE_BIN` が並ぶ行）に `CRUNCH_<ID>_BIN` を足す。
3. 同じ server-test.js の USAGE のテスト（`h%3Agrok` を読んでいる所の近く）に、`h%3A<id>` を読んで bars と行を確かめるテストを足す。
4. テストは run-tests スキルで選んで流す。少なくとも `npm run check`（構文）、`npm run i18n`（言葉）、`npm run secrets`（秘密の値）、サーバーのテスト。

## 6. 文書

1. `docs/guide/privacy.md` と `docs/en/guide/privacy.md`: そのエージェントがどこと通信するか。
2. `docs/guide/sessions.md` と `docs/en/guide/sessions.md`、README の両方（`README.md` の「Supported AI」、`README.ja.md` の「使える AI」）に名前を足す。

## 7. 手で確かめる（スクリプトでは見られない所）

- ターン: 考え中・本文・ツールのカード・画像が LOG に出る。
- 許可: 全部の許可モードで BOSS に出る。禁止事項（CAPS）、作業場所、返事の言語のルール。
- 実機 READ 1 ターン確認: 新しいハーネス・権限モード・MCP ツール連携（`crunch-sh` 等）を入れたら、実機で 1 ターンだけ READ モードを動かし、読み取り系が意図せず確認待ちにならないか・書き込み系がすり抜けないかを確かめる。
- steer とキュー（`CAPS.steer`）、診断（`server/diagnostics.js`）、裏方のモデルに選べるか、RAID の作業役と計画役。
- 実機の USAGE: テスト用のサーバー（3943 など、`CRUNCH_DATA_DIR` は一時フォルダ）で USAGE を開き、枠と戻る時刻が出るのを見る。ポート 3939 の本番サーバーは止めない・再起動しない。

## してはいけないこと

- テストやスクリプトで本物のモデルや API を呼ばない。
- API キー、トークン、メールアドレス、組織名を、画面・ログ・テストの出力に出さない。
- アプリのコードで git やCLI をシェル経由で動かさない（`execFile` を使う）。
- `git add -A` を使わない。コミットは頼まれたときだけ。
