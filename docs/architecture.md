# しくみ

ファイル構成、API、イベントの形、連携ハーネスと AI への渡し方。使い方は [README](../README.md)。

```
server/
  index.js    HTTPサーバー、静的配信、API のルーティング、リクエストの検査（オリジン / Host）
  sessions.js セッション: サーバー側で並列に実行、状態の導出、保存と復元、SSE の配信
  settings.js プロバイダ・モデル・作業フォルダの登録（既定値 < config.json < 環境変数）、フォルダブラウザ
  prompt.js   AI が読むもの: system prompt、AGENTS.md の読み込み、日付・ブランチの reminder、API 用のメッセージ整形
  agent.js    OpenAI互換のストリーミング・エージェントループ（DeepSeekの reasoning_content / cache hit に対応）
  mock.js     全演出を一通り出すスクリプト化されたエージェント
  tools.js    list_dir / read_file / grep と、承認が必要な write_file / edit_file / run_command
  i18n.js     サーバーのメッセージの日本語・英語（X-Crunch-Lang で切り替え）
  harness/    連携ハーネス: index.js（状態とモデル一覧のキャッシュ）、claude.js（stream-json）、codex.js（app-server）、bin.js（実行ファイルの検出・ログイン用ターミナル）
  approvals.js 承認の待ち合わせ（セッションごとのスコープ。/api/approval で答える。中断されたら拒否）
web/
  js/main.js        イベント → 演出のオーケストレーション、セッションの切り替え
  js/api.js         JSON API と SSE の読み取り（X-Crunch-Lang を付ける）
  js/i18n.js        画面の言語: t(), 言語の決定, data-i18n の反映
  js/locales/*.js   画面の文字の辞書（ファイルごとに ja / en）
  js/sessions.js    セッションタブ、SESSION SELECT、全セッションの状態フィード
  js/settings.js    OPTIONS 画面（MODELS / FOLDERS など）
  js/newsession.js  NEW SESSION（フォルダ + モデル）、フォルダブラウザ、入力欄の下のモデルメニュー
  js/popover.js     ボタンから開くメニューの共通部品（ボタンの隣に置く、1つだけ開く、キー操作）
  js/grimoire.js    📜 GRIMOIRE（AI に渡す system prompt・ツール・AGENTS.md・環境の表示）
  js/composer.js    コンボエンジン
  js/arena.js       フェーズ別のシーン（canvas）
  js/audio.js       ASMRサウンドエンジン
  js/fx.js          全画面パーティクル、コインの飛行、ポップアップ文字
  js/economy.js     Cr / LV / アップグレード / 統計
  js/transcript.js  ログ表示（安全なMarkdownサブセット、承認の記録、添付の表示）
  js/attachments.js ファイル・画像の添付
  js/media.js       LOG に出る画像（小さな絵・拡大表示）
  js/voice.js       音声入力（Web Speech API ＋ マイクの音量）
  js/theater.js     SKILL CAST の舞台の演目
  js/weapons.js     RAID の武器
```

## API

```
GET  /api/events                     全セッションの状態（SSE: sessions → session / session.removed）
GET  /api/sessions                   一覧        POST /api/sessions {title?, workspace?, modelRef?, effort?}  新規
GET  /api/sessions/:id[?last=N]      詳細（保存済みターン + 実行中のターン）。last で最新 N ターンだけ（turnsFrom / turnsTotal 付き）
GET  /api/sessions/:id/turns?before=K&limit=N   K 番目より前の N ターン（上へスクロールしたとき）
PATCH /api/sessions/:id              {title, archived, seen, modelRef, effort, workspace（空のときだけ）, turnStats, revokeAlways}
DELETE /api/sessions/:id
POST /api/sessions/:id/turn          {content, display} → 202（裏で実行開始）
GET  /api/sessions/:id/stream?from=N 実行中のターンのイベント（N番目から再生 → stream.live → … → stream.end）
POST /api/sessions/:id/abort
GET  /api/sessions/:id/context       GRIMOIRE: system prompt・ツール・AGENTS.md・環境と、次のターンで送り直すかどうか
GET/PUT /api/instructions            全体用 AGENTS.md（{text}。空にするとファイルを消す。64KB まで）
POST /api/approval                   {id, decision: allow|always|deny}
GET  /api/models                     モデル一覧（ready / 🖼 / ◎）と既定
GET/PUT /api/settings                既定モデル・最大ステップ数（GET はプロバイダ一覧も。キーは返さない）
PUT/DELETE /api/settings/providers/:id   プロバイダの追加・編集・削除（組み込みはリセット）
POST /api/settings/providers/:id/discover  エンドポイントの GET /models を代理で呼ぶ
GET/POST/DELETE /api/workspaces      登録済みの作業フォルダ
GET  /api/fs?path=                   フォルダブラウザ（サブフォルダ名だけを返す）
GET  /api/harnesses                  連携ハーネス（Claude Code / Codex）の状態とモデル一覧
POST /api/harnesses/:id/refresh|login|logout   再チェック / ログイン用のターミナルを開く {method} / ログアウト
POST /api/turn                       会話履歴を丸ごと渡すステートレス版（スクリプト・録画用）
```

## イベントプロトコル（ターンの SSE）

バックエンドを差し替えても同じ演出が動くよう、ターンは turn / step / tool の流れで届く。

```
turn.start
  context {instructions:{status,files}, runtime:{date,tz,branch}, tokens}   ← AGENTS.md / 環境を足したターンだけ
  step.start {step}
    prefill.start {segments:[{label,tokens,cached}]}   → BREAKTHROUGH
    prefill.end                                        → 初回トークン
    thinking.delta {text} … thinking.end               → DEEP DIVE
    text.delta {text}                                  → LOOT STREAM
    tool.call {id,name,args} / tool.result {id,ok,summary,output}
    workflow.start {workflow:{id,title,phases:[{id,title,members:[{id,label}]}]}}
    workflow.update {id,phaseId,memberId?,status} / workflow.end {id,status}
    usage {prompt,completion,cacheHit,reasoning}
  step.end
    approval.request {id,tool,target,preview,risk,note} → POST /api/approval {id,decision}
    approval.resolved {id,decision} / approval.auto {id,tool}
    notice {message}
turn.end {messages}      ← 会話履歴に追加するメッセージ
error {message}
```

## 装備（MCP サーバー）

`server/equipments/`: `index.js`（入れる・外す・値・道具の一覧・AI 用の一覧と重さ）、`pool.js`（動いているプロセス。共有 / フォルダごと、上限、使わないものを止める）、`mcp.js`（stdio の JSON-RPC。initialize・tools/list・tools/call。シェルは通さない）。画面は `web/js/equipments.js`（🎒 のメニュー、GUILD → EQUIPMENTS）。

保存先は `~/.crunch-code/equipments/<id>/`: `equipment.json`（入れるときに確認したマニフェスト）、`env.json`（値。画面へは返さない）、`tools.json`（最後に読んだ道具の一覧）、`cards/*.png`。AI のファイル操作はこのフォルダに入れない。

AI に渡すもの: 装備しているときだけ、ツール `equipment_tools`（道具の説明と引数を返す）と `use_equipment`（`"<装備>/<道具>"` と引数で実行。承認つき）。装備の一覧は AGENTS.md と同じ `<system-reminder>`（`_kind: 'equipments'`）で、変わったときだけ送る。RAID のワーカーには、そのつど会話の中に足す。

`.crunch-equipment.json`:

```json
{
  "format": "crunch-equipment", "v": 1,
  "id": "github", "name": "GitHub", "icon": "🐙", "color": "#36d66b", "description": "…",
  "mcp": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": ["GITHUB_PERSONAL_ACCESS_TOKEN"], "scope": "shared" },
  "cards": { "create_issue": { "rarity": 3, "act": "forge", "art": "cards/create_issue.png" }, "*": { "rarity": 2 } },
  "files": { "cards/create_issue.png": "<base64 PNG, 512px まで>" }
}
```

`scope` は `shared`（1つを全員で）か `folder`（作業フォルダごと。引数の `${workspace}` が作業フォルダになる）。`act` は `scan / read / search / exec / forge / summon / generic`。

API:

```
GET  /api/equipments                          一覧（値は返さない）、動いているもの、上限
POST /api/equipments/preview {text, name?}    取り込む前の確認（動かすコマンド・必要な値）
POST /api/equipments {text, replace?, name?}  入れる（MCP の設定か .crunch-equipment.json）
DELETE /api/equipments/:id                    外して消す
PUT  /api/equipments/:id/env {values}         値（書き込み専用。空文字で消す）
PUT  /api/equipments/:id/default {on}         新しいセッションで装備するか
POST /api/equipments/:id/check                起動して道具を読む
GET  /api/equipments/:id/export               .crunch-equipment.json（値は入らない）
GET  /api/equipments/:id/cards/<file>.png     カード絵
PATCH /api/sessions/:id {equipments:[ids]}    セッションの装備（次のターンから）
```

イベント: 装備の道具の `tool.call` は `name: "<装備>/<道具>"` と `equip`（id・名前・アイコン・色）・`card`（レア度・演目・絵）を持つ。承認は `tool: "use_equipment:<装備>/<道具>"`（「常に許可」が道具ごとになる）。`prefill.start` に `EQUIP` の段、`context` に `equipments: {status, ids, weight}`。

## 連携ハーネスのしくみ

どれもターンごとに1プロセス。
- Claude Code: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode default`。Claude Agent SDK と同じ制御プロトコル（`initialize` でモデル一覧、`can_use_tool` で承認、`interrupt` で中断）。
- Codex: `codex app-server`（JSON-RPC。`model/list`・`account/read`・`thread/start`・`turn/start`・`item/*/requestApproval`・`turn/interrupt`）。
- Grok Build / Gemini CLI: **ACP**（Agent Client Protocol。JSON-RPC 2.0）。1つの仕組み（`server/harness/acp.js`）で両方を動かす。`initialize` → `session/new`（続きは `session/load`）→ `session/prompt`。返事・考え・ツールは `session/update` で届き、STOP は `session/cancel`。ACP に対応したほかの CLI も、同じ仕組みで足せる。
  - Grok Build: `grok agent stdio`。ログインは `grok login`（ブラウザ / `--device-auth`）か `XAI_API_KEY`。状態の確認では、保存済みのログインで黙ってサインインできるかを試す。モデル一覧は `grok models`。
  - Gemini CLI: `gemini --experimental-acp`（モデルは `-m`。一覧は auto / pro / flash / flash-lite）。ログインは Google アカウント（初回に gemini を開くと聞かれる）か `GEMINI_API_KEY`。状態の確認ではブラウザが開かないよう、保存済みのログインとキーがあるかだけを見る。Node.js 20 以上が必要。

## AI への渡し方（system prompt・AGENTS.md・環境）

- **送るタイミング**: AGENTS.md と ENV は、`<system-reminder>` で包んだ user メッセージとしてプロンプトの直前に履歴へ足す。足すのは初回と、内容が変わったときだけ。
- **キャッシュ**: 過去の分は書き換えないので、キャッシュ済みの先頭部分はそのまま使われる。AGENTS.md を編集すると、次のターンで「更新」として送り直す。
- **API への整形**: 送るときは、続けて並んだ user メッセージを1つにまとめる（deepseek-reasoner など、user が2連続するのを断るエンドポイントがあるため）。

## サーバーからの文字の言語

- **サーバーからの文字**: ブラウザはリクエストごとに `X-Crunch-Lang` ヘッダーで言語を伝え、エラーはその言語で返る。中断・失敗のまとめや、画像を送れなかったという通知は、キーで届いてブラウザ側で訳す。

## カーネル（kernel/, Lean）

タスク・依存・資源のルールを Lean で書き、証明したもの。審判であって管理者ではない: 手（move）を出すのはいつもエージェントで、カーネルは1手ずつ受けるか断るだけ。LLM もツールも git もカーネルの外で動き、カーネルは何も待たない（1手は1回の純粋な `step`）。別プロセスで動き、1行1リクエスト（タブ区切り）で受けて、1行の JSON で答える。形式は `kernel/Kernel/Protocol.lean` の先頭。

### モデル（`Kernel/Model.lean`）

- タスク: 状態（todo・claimed・running・blocked・done・failed・cancelled）、持ち主、epoch（claim と handoff のたびに上がる番号。持ち主の手はこれを持ってくる）、lease（期限）、claim 回数と上限、出した成果物、マージ済みか、rank（証明用）、欲しい資源。
- 依存の種類: `hard`（相手が done）・`artifact`（相手がその成果物を出した。相手が走っている途中でもよい）・`merge`（相手の成果がマージされた）・`soft`（記録だけ。待たない）。必要な分しか待たないので、並列度を下げない。
- 依存はあとから足せる（`adddep`、走っているタスクなら `await` で一時停止して待つ）。古いタスクが新しいタスクを待ってもよい。輪になるときだけ断る（`wouldCycle`）。足すときは、そのタスクを（つながりで）待っている全部の rank を持ち上げるので、rank はいつも待つ向きに下がる。
- 資源: 本物の資源の名前で取る。`fs:<絶対パス>`（worktree ごとにパスが違うので、別の worktree の同じ相対パスはぶつからない）、`merge:<リポジトリ>`、`mcp:<サーバー>` など。読む（shared）と書く（exclusive）があり、重なる場所（同じ・中・外）で片方でも書くならぶつかる。資源はタスクが持つ（走っている間だけ）。終わる・手放す・取り消す・期限切れで自動で返る。
- 取り方は一度に全部（`acquire` は全部取れるか、何も取らずに「欲しい」を記録するか）。持ったまま追加はできない（`holdsLocks`）。持ったまま待つことがないので、資源で輪になって待てない。
- 時計はアプリが進める（`tick`）。期限が切れたタスクはだれでも取り戻せる（`expire`）。次の claim で epoch が上がるので、古い持ち主の遅れた結果は断られる（`stale` / `notOwner`）。
- マージ: `merge:` 資源を exclusive で持って走っているタスクだけが、done のタスクを merged にできる。

### 証明（`Kernel/Proofs/`、見出しの定理は `Kernel/Audit.lean` が検査）

4つの性質を分けて定義している。

| 性質 | 意味 | 定理 |
|---|---|---|
| Safety | 届きうるどの状態でも不変条件 `Inv` が成り立つ（依存は存在し rank が下がる・持ち主は claimed/running/blocked の間だけ・running と done は待つものがそろっている・merged は done だけ・claim は上限まで・資源を持つのは running だけ・持っている資源はぶつからない・欲しがるタスクは running で何も持たない） | `reachable_inv` |
| Deadlock freedom | 依存グラフに輪がない。資源の待ちも入れた待ちグラフにも輪がない。終わっていない仕事があれば、だれも待っていないタスクが必ずある | `no_dep_cycle` `no_wait_cycle` `someone_free` `deadlock_free` |
| Liveness | どのタスクもいつか終わる。これはエージェントが動き続けることと、黙った持ち主の期限が切れることが前提で、カーネルだけでは約束できない。カーネルが約束する分: いつもだれかが動ける・持ち主の手は他人を必要としない・黙った持ち主のタスクは `expire` で戻る | `someone_free` `start_ok` `finish_ok` |
| Termination | どのタスクも、どんな手の列でも claim は上限回まで | `claims_bounded` |

止めすぎていないことの証明（並列性）:

- `claim_ok` `start_ok` `finish_ok` `acquire_ok`: 持ち主の手が通る条件は、そのタスク自身と、それが待つものだけ。全体の上限も順番待ちもない。
- `parallel_start`: 待つものがそろった claimed のタスク2つは、続けて両方とも始められる。
- `two_workers_same_file`: 2人が同時に走り、それぞれ自分の worktree の `src/app.js` を exclusive で持つ状態に届く（具体的な手の列で）。
- `local_comm`: 別々のタスクへの1タスクの手は、両方の順が通るなら同じ状態になる。
- `independent_comm`: ワーカーの手（claim・start・finish など）で、互いを待たないタスクへの手なら、両方の順が必ず通り、同じ状態になる。T_A(T_B(s)) = T_B(T_A(s))。
- `acquire_comm`: ぶつからない資源の取得は、どちらの順でも通り、持っている資源は同じ（並び順だけ違う）。
- `refuses_only_cycles` `await_refuses_only_cycles`: 依存を断るのは、本当に輪ができるときだけ。

フェンシング: `stale_refused` `stale_refused_more`（古い epoch の手は断る）、`step_counters`（epoch は下がらない。claim と handoff で上がる）。

`Kernel/Audit.lean` は見出しの定理が Lean の標準の3つの公理（propext・Classical.choice・Quot.sound）しか使っていないことを `#guard_msgs` で確かめる。`sorry` があるとビルドが落ちる。

### アプリ側

- `server/kernel/index.js`: 起動（`CRUNCH_KERNEL` → `kernel/.lake/build/bin/` → `kernel/bin/<platform>-<arch>/`）、`hello`、順番どおりの送受信、時間切れで止める。環境変数は `safeEnv` だけ渡す。
- `kernel/bin/`: Windows・Linux・Mac 用のビルド済みカーネルと `manifest.json`（ソースの指紋と各ファイルのハッシュ）。指紋が今のソースと合わないビルド済みは使わない。CI はビルドしたものと1バイトずつ比べる（`scripts/kernel-bundle.mjs verify`。Windows はリンカーの時刻を入れない設定で、同じソースから同じバイトになる）。カーネルを変えたら、CI の artifact を `scripts/kernel-bundle.mjs add` で入れ直す。
  - 動く範囲: Windows x64・Linux x64（glibc 2.17 以上。Alpine などの musl は不可）・Mac（Apple Silicon）。Windows の実行ファイルが使うのは Windows 標準の DLL だけ。Mac で zip をブラウザから落とした場合は、隔離属性のせいで起動できないことがある（git clone なら問題ない）。起動できないときはカーネルなしで動く。
- `server/kernel/witness.js`: RAID の立会人。RAID は今まで通り自分で動き、その手を待たずにカーネルへ送る。最後に `dump` して、各タスクの状態が RAID と合うかを比べ、run の記録の `kernel` と `orch.kernel` イベントに出す。

### 実行時にカーネルを迂回できるか（確認した結果）

- **RAID（今）: 迂回できる。わざとそうしている。** RAID は自分で決めて動き、カーネルはあとから見るだけ（カーネルがなくても RAID は動く、と決めたため）。迂回は見つかる: カーネルが断った手は `KERNEL REJECT` になり、テストは0件を求める。スケジューラーの依存チェックを外すと `depsNotMet` で落ちることを確かめた。RAID のマージ（int worktree → フォルダ）はまだカーネルを通していない。
- **ワーカーの書き込み**: 自前のループのファイル道具も、Claude Code / Codex も、カーネルに聞かずに worktree の中へ書く。守っているのは worktree（タスクごとの別フォルダ）とサンドボックスで、カーネルではない。
- **カーネルの状態**: プロセスの中にだけあり、保存しない。落ちたら RAID の立会人は止まる（RAID は続く）。
- **証明と実行ファイルの間**: 証明は Lean の `step` についてのもの。実行ファイルは同じ `step` を Lean コンパイラでビルドしたもの（信頼するのは Lean のコンパイラと C コンパイラ）。入出力の解析（`Protocol.lean`）は証明していないので、ランダムな手のテストで確かめる。
- **Swarm（これから）: 迂回できない作りにする。**
  1. すべての手を `server/kernel/gate.js` 1か所から出し、カーネルの「はい」を待ってから動く（claim が通ってからワーカーを起こす、acquire が通ってから書かせる、merge は `merge:` 資源を持つときだけ）。
  2. 自前のループの書き込み道具は、書く前に「このタスク（この epoch）がこのパスを exclusive で持っているか」をカーネルに聞く。外のハーネスは、持っている資源の worktree の中でだけ動かす。
  3. 結果には epoch を付け、古い epoch の結果は捨てる（ブランチをマージしない）。
  4. 受け付けた手を順に記録し、カーネルが落ちても記録を流し直して同じ状態に戻す（`step` は決定的）。
  5. `check.js` で、Swarm のコードが worktree やマージの関数を gate を通さずに呼んでいないかを調べる。

## オーケストレーター

API:

```
PATCH /api/sessions/:id {orch:{enabled, authority, workflowId}}    POST /api/sessions/:id/turn {content, display, mode?}
GET  /api/sessions/:id/orch                              実行中の RAID とパーティ選択
POST /api/sessions/:id/orch/party {gateId, action: start|cancel|replan, tasks?, slots, hint?, workflowId?}
POST /api/sessions/:id/orch/tasks/:taskId/cancel
GET  /api/sessions/:id/orch/dispatches/:did/stream?from=N  ワーカーのログ（SSE）
GET  /api/orchestrator/runs/:runId[/dispatches/:did]       保存した RAID とワーカーのログ
GET/PUT /api/orchestrator/config | profiles | policy | catalog
GET/PUT/DELETE /api/orchestrator/workflows[/:id]
GET  /api/orchestrator/roster?session=                    GET/DELETE /api/orchestrator/stats[?modelRef=]
```

イベント: `orch.start | plan | party | party.request | party.resolved | task | dispatch.end | review | verdict | merge | kernel | end`。RAID の見た目は `workflow.*` をそのまま使う。`approval.*` と `usage` には `worker` が付く。ワーカーのイベントは、セッションの流れには混ぜない。
