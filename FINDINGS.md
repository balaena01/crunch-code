# FINDINGS: Crunch Code（旧名 ADHD Herness）のいいところ・わるいところ

**結論:** 良い点は 13 件、わるい点は 10 件（＋小さい指摘 3 件）です。
一番の強みは「依存パッケージなしで動く」ことと「演出が本物のデータに連動している」ことです。
**[高] の 3 件（わるい点 1〜3）は 2026-11-28 に直しました。** 残りは [中] 以下です。
**残りは GitHub の Issue #1〜#11 に移しました（2026-11-29、コードを開いてまだ残っていることを確認）。** これからはそちらで進めます。

## 調べ方

- 元データ: RAID `r3c42a3`（2026-11-28）の t2（良い点）と t3（わるい点）の報告。
- どちらもコードを読んだだけです。実際に動かして再現はしていません。
- わるい点の行番号は、2026-11-28 にもう一度ファイルを開いて確かめました（RAID `r20fcbd` の t3）。確認済みの項目には「✔ 再確認」と書いています。
- 良い点の行番号は、前回の調査で Read と Grep で確認したものです。今回は 1・7・11・12 だけ再確認しました。

## 全体像

- Node.js だけで動く Web アプリです。`npm start` で `http://127.0.0.1:3939` が開きます（`README.md:13`）。
- `server/`: HTTP サーバー、AI とのやり取り（`agent.js`）、ツール（`tools.js`）、承認（`approvals.js`）、セッション（`sessions.js`）。
- `server/harness/`: Claude Code と Codex を外から動かす部分。
- `server/orchestrator/`: 複数の AI を並べて動かす PARTY / RAID の部分。
- `web/`: ゲーム風の画面。JS ファイルが 34 個あります（演出、音、コンボ、経済など）。
- `scripts/`: テスト。`npm test` で 4 種類の検査が動きます（`package.json:15`）。
- ファイルの役割の一覧は `README.md:422-455` にあります。

## 良い点（13 件）

### 1. 依存パッケージがない ✔ 再確認

- `package.json` に `dependencies` がありません。
- サーバーが使うのは `node:` の標準モジュールだけです（`server/index.js:1-7`、`server/tools.js:1-3`）。
- `npm start` だけで起動します（`README.md:13`）。

### 2. 考える時間を罰しない

- 手を止めても、下がるのは倍率だけです。COMBO（打鍵の連続数）は消えません（`web/js/composer.js:253-266`）。
- キーの長押しではコンボが増えません。ズルで稼げません（`web/js/composer.js:88-92`）。
- IME（日本語入力）に対応しています。変換を確定する Enter では行が確定しません（`web/js/composer.js:68-77`）。

### 3. 打鍵音がずっと上がり続ける

- シェパードトーン（無限に上がって聞こえる音の錯覚）で、音が半音ずつ上がり続けます（`web/js/audio.js:256-292`）。
- コンボが 25 / 50 / 100 に届くと、5度・3度・7度の音が重なります（`web/js/audio.js:261`）。

### 4. 演出が本物のデータに連動している

- ドリルが砕く壁は、実際のトークン量の区分です。キャッシュに当たった部分はガラスで描かれます（`web/js/arena.js:8-13`、`438-463`）。
- ツールのカードは、結果が届くと本当の出力を 1 件ずつ見せます。失敗すると FIZZLE の判が押されます（`web/js/theater.js:3-10`）。
- ツール名から、カードの見た目（6 種類）を決めています（`web/js/theater.js:37-46`）。
- お祝い演出は 5 段階です。大きい演出を小さい演出が上書きしません（`web/js/main.js:126-163`）。

### 5. 演出を弱められる（光や動きに敏感な人向け）

- 演出の量を FX: FULL / LITE / CALM の 3 段階で選べます（`web/js/main.js:73-77`、`342-345`）。
- 強いフラッシュを抑える設定があります（`web/js/main.js:2463-2464`、`web/js/locales/settings.js:70-71`）。
- 画面の揺れを切れます（`web/js/main.js:2459`）。
- OS の「視差効果を減らす」設定に従います（`web/style.css:986`、`web/party.css:451`、`web/guild.css:421-423`、`web/js/party.js:32`）。

### 6. AI の返答を ADHD 向けの書き方にする

- ルールは「結論を先に」「短い文」「AI っぽい言い回しを避ける」などです（`server/prompt.js:94-112`）。
- 同じルールを Claude Code と Codex にも渡しています（`server/harness/claude.js:179`、`server/harness/codex.js:405`）。

### 7. 安全のしくみが何重にもある（ただし穴あり） ✔ 再確認

- 外のサイトから API を叩かれるのを防ぐ検査があります。Host・Origin・JSON 形式を確かめます（`server/index.js:90-112`）。
- ファイル操作のツールは作業フォルダの外を拒否します（`server/tools.js:110-115`）。
- `rm -rf` や `git push --force` などの危険なコマンドを見分けます（`server/tools.js:105`）。
- 許可モードは read / ask / edit / full の 4 段階で、既定は ask です（`server/approvals.js:7-17`）。
- API キーは書き込み専用で、画面に戻るのは末尾 4 桁だけです（`server/settings.js:340`）。
- Claude Code も Codex も、全部を許可するモードでは動かしません（`server/harness/claude.js:31-32`、`175`、`server/harness/codex.js:28`、`396`）。
- 注意: この中の 2 つには抜け道があります。わるい点 1（`always`）と 2（シンボリックリンク）を見てください。

### 8. プロバイダ（AI の提供元）を切り替えやすい

- モデルは `<プロバイダ>/<モデル>` の形で指定します（`server/settings.js:1-7`）。
- OpenAI / OpenRouter / Ollama をワンクリックで追加できます（`server/settings.js:21-25`）。
- モックと DeepSeek は最初から入っています（`server/settings.js:27-40`）。
- 環境変数で決めた値が優先され、画面ではロック表示になります（`server/settings.js:94-96`）。

### 9. セッションの状態が一目でわかる（herdr 方式）

- 状態は working / blocked / done / error / idle の 5 つです。保存せず毎回計算します（`server/sessions.js:5-13`）。
- ターンの途中でサーバーが止まっても、途中までの記録が「中断」として残ります（`server/sessions.js:194-199`）。
- タブの色は黄金角で割り振ります。隣のタブと同じ色になりません（`server/sessions.js:311-312`）。
- 「何か・どこか・どんな状態か」を分けて見せる設計です（`web/js/sessions.js:1-17`）。
- ブラウザのタブ名に ☠（承認待ち）と 🎁（完了）の数が出ます。OS の通知も出せます（`web/js/main.js:1630`、`1670-1672`）。

### 10. プロンプトキャッシュ（同じ先頭部分の使い回し）を壊さない

- system prompt には日付のように変わる情報を入れていません（`README.md:98`）。
- AGENTS.md や日付などは、変わったときだけ送ります（`server/prompt.js:236-238`）。
- 続けて並んだ user メッセージは 1 つにまとめて送ります（`server/prompt.js:314-316`）。

### 11. テストと開発ツールがそろっている ✔ 再確認（一部）

- `npm test` で 4 種類の検査が動きます（`package.json:15`）。
- 全 JS ファイルの文法を確かめます（`scripts/check.js`）。
- 日本語と英語の訳の漏れを確かめます（`scripts/i18n-check.js:1-25`）。
- 本物の演出コードを 60fps で回し、デタラメな入力を続けても壊れないかを確かめます（`scripts/simulate.js:1-5`）。
- サーバーの検査には `check()` の呼び出しが約 180 か所あります（`scripts/server-test.js`）。
- 偽の Claude Code / Codex を使うので、本物を呼ばずにテストできます（`scripts/fixtures/fake-claude.mjs:1-13`）。
- `?replay` に `=2`（2 倍速）・`seek`（指定秒まで早送り）・`hold`（止める）があり、モデルなしで演出を調整できます（`web/js/replay.js:1-41`）。

### 12. RAID の git 操作が慎重 ✔ 再確認

- git はシェルを通さずに実行します。
- 自動の stash（変更の一時退避）はしません。
- 消すのは自分が作ったブランチだけです。
- 根拠は `server/orchestrator/worktree.js:1-12` です。

### 13. インクリメンタル要素（育てて強くなるしくみ）

- アップグレードは 6 種類あります（`web/js/economy.js:6-13`）。
- ツールのカードは、使うほどレベルが上がります（`web/js/economy.js:17-19`）。
- 保存に失敗しても落ちません（`web/js/economy.js:126-150`）。

## わるい点（深刻度順、10 件）

### 1. [高] `always` を押すと、危険なコマンドも確認なしで通る ✅ 修正済み

- **直したこと:** 高危険のリクエストは、サーバー側で `always` を使わず、覚えもしない。毎回 BOSS で聞く（フルアクセスなら通す、読むだけなら断る）。`CRUNCH_AUTO_APPROVE=1` でも高危険は聞く（`server/approvals.js` の `requestApproval`）。
- 以下は直す前の内容です。


- `always` はツール名だけで覚えます（`server/approvals.js:47-51`、`66-67`）。
- 無害な `run_command` に `always` を出すと、その後の `rm -rf` も自動で通ります。
- 危険なコマンドを `always` にしない処理は、ブラウザ側にしかありません（`web/js/main.js:2174`）。
- サーバー側の `requestApproval` は `details.risk` を見ていません（`server/sessions.js:488` から呼ばれる）。

### 2. [高] シンボリックリンクで作業フォルダの外に出られる ✅ 修正済み

- **直したこと:** `resolveInside` が `realpath` でリンク先の本当の場所を確かめる。まだないファイルは、いちばん近い既存のフォルダで確かめる。`grep` はリンクの中に入らない（`server/tools.js`）。ジャンクションでの再現テストを `scripts/server-test.js` に追加。
- 以下は直す前の内容です。


- `resolveInside` はパスの文字列しか比べません（`server/tools.js:110-115`）。
- フォルダ内にシンボリックリンクやジャンクションがあると、`read_file` / `write_file` がフォルダの外に届きます。
- `realpath`（リンクをたどった本当の場所）の確認がありません。

### 3. [高] AI が実行するコマンドから API キーが読める ✅ 修正済み

- **直したこと:** `run_command` には `safeEnv()` を渡す。名前に `API_KEY` / `TOKEN` / `SECRET` / `PASSWORD` などを含む変数を外す。Claude Code・Codex・RAID の git にも同じ処理（CLI 自身のログイン変数だけ残す）（`server/tools.js`、`server/harness/bin.js`、`server/orchestrator/worktree.js`）。
- **残る穴:** 画面から保存したキーは `~/.crunch-code/config.json` に平文で入っている。フルアクセスのときは、AI がそのファイルを読むコマンドを確認なしで実行できる（わるい点 7 と同じ根っこ）。→ Issue #6
  - **2026-11-29 対応:** ファイル操作ツール（読む・書く・grep）はデータフォルダに入れない（RAID の worktrees だけは例外）。データフォルダの名前を含むコマンドは高危険かつ「必ず聞く」になり、FULL でも BOSS が出る（READ では拒否）。**まだ残る:** コマンドの中でパスを組み立てるスクリプト（`node -e` で文字列を連結する等）は見抜けない。同じユーザーで動く AI からキーを完全に隠すことは、OS の資格情報ストアでもできない（同じユーザーなら取り出せる）。
- 以下は直す前の内容です。


- `run_command` は `env: process.env` をそのまま渡します（`server/tools.js:228`）。
- `DEEPSEEK_API_KEY` などのキーが、AI の実行するコマンドから読めます。

### 4. [中] 止めたコマンドの子プロセスが残る ✔ 再確認 → Issue #1

- タイムアウトや中断では `child.kill()` を呼ぶだけです（`server/tools.js:236-243`）。
- Windows の `shell: true` では `cmd.exe` だけが止まり、その下の子プロセスが残ります。

### 5. [中] 保存済みの API キーが別のサーバーに送られうる ✔ 再確認 → Issue #2

- モデル一覧の取得で、リクエストの `baseURL` に保存済みの API キーを付けて送ります（`server/index.js:399`）。
- URL だけ書き換えると、キーが別のサーバーに送られます。

### 6. [中] API に認証がない ✔ 再確認 → Issue #3

- 守りは Host と Origin の確認だけです（`server/index.js:94-112`）。
- `HOST=0.0.0.0` と `CRUNCH_ALLOWED_HOSTS` で開くと、同じネットワークの誰でもコマンド実行まで行けます。
- `/api/fs` は PC 全体のフォルダ名を返します（`server/index.js:425`）。

### 7. [中] 設定ファイルが壊れると、保存したキーが消える ✔ 再確認 → Issue #4

- `config.json` が壊れていると、黙って空 `{}` として扱います（`server/settings.js:45-52`）。
- 次の保存で上書きされ、保存していたキーが消えます。
- 保存は一時ファイルを使わず直接書きます（`server/settings.js:111-114`）。
- キーは平文です。`mode: 0o600` は Windows では効きません。

### 8. [中] AI への通信にタイムアウトがない ✔ 再確認 → Issue #5

- モデルへのリクエストにタイムアウトがありません（`server/agent.js:16-90`）。相手が黙ると、そのターンは止まったままです。
- 壊れた行は黙って捨てます（`server/agent.js:73-77`）。
- 途中で切れても成功扱いです（`server/agent.js:80`）。

### 9. [中] テストが薄い部分がある → Issue #7

- テストは構文チェックと、モックで動かす 962 行のスクリプト 1 本が中心です（`scripts/check.js`、`scripts/server-test.js`）。
- `tools.js` のパス確認や `approvals.js` の単体テストがありません。
- サーバーテストはモックと偽の Claude / Codex だけです。本物の API 経路（`agent.js`）は通りません。
- ブラウザ側のテストはありません（`simulate.js` の演出テストを除く）。

### 10. [低] ファイルが大きすぎて直しにくい ✔ 再確認 → Issue #8

- `web/js/arena.js` 3225 行、`web/js/guild.js` 2668 行、`web/js/main.js` 2548 行、`server/orchestrator/index.js` 1148 行。
- `server/index.js:354-476` の `route` は、1 つの関数に `if` が 47 個あります。
- 引数の JSON 解析が `server/tools.js:260-265` と `310-315` で重複しています。

## 小さい指摘（3 件） ✔ 再確認

- 危険コマンドの判定は正規表現の列挙だけです（`server/tools.js:105`）。`powershell -c "ri -r"` などはすり抜けます。→ Issue #9（2026-11-29 対応: PowerShell の別名・`-r` / `-fo` の短縮、`del … /s` の後置、`git push +ref`、`iwr | iex`、`find -delete` などを追加。すり抜けやすい 25 例と、ふつうのコマンド 12 例をテストに入れた）
- `grep` は AI が書いた正規表現をそのまま実行します（`server/tools.js:146`）。重い式を渡されると、サーバー全体が固まります。→ Issue #10（2026-11-29 対応: 検索は別スレッドで動き、10 秒で打ち切る。パターンは 500 文字まで、1 行は 4000 文字で切って照合する）
- ~~`CRUNCH_AUTO_APPROVE=1` は `ask` モードの確認をすべて飛ばします。危険コマンドも通ります~~ → 高危険は聞くように直しました（わるい点 1 と一緒に）。

ついでに見つけたこと: `server/index.js:15` と `17` が同じ `./prompt.js` を 2 回 import しています（動作には影響なし）。→ Issue #11

## 先に直すなら

- ~~わるい点 1・2・3~~ → 直しました（2026-11-28）。
- 次の候補: Issue #2（保存済みキーが別のサーバーに送られうる）と #4（設定ファイルが壊れるとキーが消える）。スマホから Tailscale で使うなら #3（認証がない）も。
