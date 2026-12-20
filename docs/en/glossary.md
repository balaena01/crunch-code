[日本語の説明書](../guide/README.md)

# Glossary for the English guide (docs/en/guide/)

The words to use when translating `docs/guide/` into `docs/en/guide/`. Words that appear on the screen are written
exactly as the app's English screen shows them (`web/js/locales/*.js`, the `en` part). When the app changes a word,
change it here and in the guide.

## How to write

- Same content, sections, tables, pictures and links as the Japanese file. Natural English, short sentences, no
  metaphors. No "leverage", "robust", "seamless", "comprehensive", "holistic", "streamline", "delve".
- State the exact condition ("when no AI is working", "after 6 seconds"), not an image of it.
- The first line of each English file links to the Japanese one: `[日本語](../../guide/<file>.md)`. The first line of
  each Japanese file links to the English one: `[English](../en/guide/<file>.md)`.
- Links between English files stay in `docs/en/guide/`. Anchors follow the English headings (GitHub: lower case,
  punctuation removed, spaces → `-`).
- A guide file that has no English version yet: link to the Japanese file (`../../guide/<file>.md#<Japanese anchor>`)
  and add "(Japanese)" after the link. Replace it once the English file exists.
- Developer documents (`docs/architecture.md`, `docs/kernel.md`, `docs/testing.md` …) stay Japanese. Link to them as
  `../../<file>.md` with "(Japanese)".
- Pictures: `../../images/<file>.png`, with an English alt.
- Words that are English on the Japanese screen too (RAID, PARTY SELECT, BOSS ENCOUNTER, COMBO, RAINBOW MAX, GUILD
  tab names …) stay as they are.

## Screen words (from the app's English screen)

### Input box and turns

| 日本語 | English | Note |
|---|---|---|
| 次に回す | QUEUE | button; "queue" in prose |
| 今伝える | TELL NOW | button |
| 今のターンに伝えた | TOLD THIS TURN | QUEST LOG line |
| 聞く（RAID の最中） | ASK | button |
| 窓口 | the desk | "DESK (the session's AI)"; QUEST LOG: ASKED THE DESK |
| 盤面に書く | WRITE ON BOARD | button (Swarm) |
| 盤面へ | TO BOARD | queue button (Swarm) |
| 予約した指示 / 予約 | queued instruction / the queue | |
| 作業過程 / 作業中 / 表示 / 閉じる | WORK / WORKING / show / hide | LOG one-line work fold |
| 中断 | Interrupted | turn state |
| 作業中 / 待ち / 完了 / 失敗 / 止まった / 取り消し | working / waiting / done / failed / blocked (stalled) / cancelled | worker list states |
| 手が空いた | IDLE | Swarm agent badge |
| 止まった（Swarm の AI） | STALLED | Swarm agent badge |
| 作業ログ（Swarm） | AGENT LOG | |
| ワーカーのログ / 📂 作業場所 | worker log / 📂 Scratch | the worker's scratch folder |
| ワーカーの一覧の行「RAID 4: 作業中 1 · 待ち 3」 | "RAID 4: 1 working · 3 waiting" | same form as GameMaster's line |

### Permission modes and approvals

| 日本語 | English | Note |
|---|---|---|
| 許可モード | permission mode | label: Permissions |
| 毎回確認 | Ask | |
| 自動編集 | Auto edit | |
| フルアクセス | Full access | |
| 読み取り専用 | Read-only | |
| 許可 / やめる / 開く（カード） | Allow / Deny / Open | cards of other sessions, GameMaster's cards |
| 常に許可 | Always allow | the ALWAYS button |
| 拒否 | Deny (refuse in prose) | |
| 禁則事項 | prohibition | "Prohibition warning", "Fix the prohibition" |
| 禁則事項の候補 | prohibition candidates | |
| 裏方モデル | backstage model | |
| AUTO DODGE | AUTO-DODGE | |

### PARTY, RAID, kernel, Swarm

| 日本語 | English | Note |
|---|---|---|
| オーケストレーター | the orchestrator | |
| 計画役 / レビュー役 / 統合役 / 作業役（ワーカー） | planner / reviewer / integrator / worker | |
| ワーカーに渡す前提 | Brief for the workers | PARTY SELECT |
| 権限レベル | authority | Ⅰ AUTO / Ⅱ DRAFT / Ⅲ MANUAL |
| タスクの種類 | task type | GUILD tab: TASK TYPES |
| ヒーロー | hero | a model in PARTY SELECT |
| 能力値 | hero stats | GUILD → HEROES |
| 方針 | policy | GUILD → POLICY |
| 得意な種類 / 優先 | Good at / favourite | |
| ベンチ | BENCH | "Benched automatically: {name} is here" |
| 古い版 N を表示 | Show N older versions | |
| 共有ブランチ | the shared branch | Swarm |
| 盤面 | the board | Swarm |
| 成果物 | artifact | |
| タスクの期限 | Task lease | GUILD → SETTINGS |
| 時間の上限 | Time limit | GUILD → SETTINGS |
| 1ターンのステップ | Steps per turn | GUILD → SETTINGS |
| 記録のみ / 強制（カーネル） | Record only / Enforced | `kernelMode` shadow / enforced |
| 試用（新しい連携ハーネス） | trial | the badge on trial agents |
| 書き戻す / 書き戻しを取り消す | write back / Undo the write-back | SAVE POINT |
| SAVE POINT の確認 / 除いて始める | SAVE POINT check / Leave out and start | |
| ファイルを表示（N） | Show the files (N) | OPTIONS → DATA |
| 削除 / 戻す（SAVE POINT の一覧） | Remove / Undo | |
| KERNEL ✓ カーネルが確認した操作 24 · 定理 16 | KERNEL ✓ 24 operations checked · 16 theorems | QUEST LOG |
| KERNEL REFUSED · 操作 … | KERNEL REFUSED · operation … | QUEST LOG |

### Game

| 日本語 | English | Note |
|---|---|---|
| 共通バトル | the shared battle | one battle for all sessions |
| バトルの倍率 | the battle's multiplier | HUD `×1.00` |
| 色の段 | colour stage | COLOR in the COMBO box |
| COMBO の箱 | the COMBO box | |
| COLOR を固定 / 表示する COLOR の段階 | Lock COLOR / COLOR stages to show | OPTIONS → VISUAL |
| 演出の強さ | Effect strength | FX: FULL / LITE / CALM |
| 強いフラッシュを抑える | Reduce strong flashes | |
| 入力 / 配当 / 目標と BOSS（SHOP のまとまり） | INPUT / PAYOUT / GOALS & BOSS | ARENA stays ARENA |
| 入力のコンボがつながる時間 | Time a typing COMBO stays alive | SHOP line |
| タップの Cr | Cr per tap | SHOP line |
| 打鍵とタップのクリティカル率 | Crit chance for keys and taps | SHOP line |
| 達成目標のごほうび | Goal rewards | |
| BATTLE 倍率 / 同時に動かす / 最大の虹 / 長いバトル / 連戦 / 虹の先 | BATTLE multiplier / Sessions at once / RAINBOW MAX held / Long battle / Turns in one battle / Past RAINBOW MAX | GOALS names |
| 不在中 | while away | GOALS line |
| NEXT GOAL · … まで あと … | NEXT GOAL · {name} {target} · {left} to go | |
| 連続クリア（STREAK） | clears in a row (STREAK) | |
| サーバーにつながっていません | Not connected to the server | SHOP |
| 別の端末で先に買われました | Bought on another device first | SHOP |
| この端末の記録をサーバーに移しました | Moved this device's record to the server | QUEST LOG |
| AI から 12 秒なにも届いていない | Nothing from the AI for 12s | WAITING |
| THINKING … · 中身は届かなかった | text not sent | |
| 連打 / ラッシュ | rapid hits / rush | ARENA hint line |
| 連勝 | N in a row | DOUBLE UP |
| これまでの最高残高 | the most Cr you ever held | |
| 借金 | debt | "No bets while you are in debt" |
| 勝負！ / まだ行くの！？ / まいった！ / また来てね / 完済！おつかれさま | All in! / Still going?! / You got me! / Come again! / All paid off! Nice work | the dealer's lines |

### Other screens

| 日本語 | English | Note |
|---|---|---|
| 連携ハーネス | Linked harnesses | OPTIONS → MODELS |
| 自前のループ | Own loop | "Crunch Code's own loop" in prose |
| 装備 | equipment | GUILD → EQUIPMENTS |
| GameMaster の見立て | GameMaster's reading | |
| 各セッションの完了で起動 | Start on each session's end | GameMaster's settings; 報告 N = "N notices" on its tab (the screen says `{n} notices`) |
| サーバーを再起動 | Restart the server | OPTIONS → DATA |
| 作業場所（一時ファイル） | scratch folder | |
| データフォルダ | the data folder | `~/.crunch-code` |

### Queue lines, restart, new versions, SETUP, phone

| 日本語 | English | Note |
|---|---|---|
| 直す / 保存 / やめる / 取り消す / 今送る（予約の行） | EDIT / SAVE / BACK / CANCEL / SEND NOW | buttons on a queued line |
| 予約 2/3 | QUEUED 2/3 | |
| 今のターンに伝えた: … / AI が読んだ | Told this turn: … / the AI read it | LOG line |
| 予約した指示から始めた | started from the queue | the YOU line |
| 作業中のセッションが全部終わったら再起動 / 今すぐ再起動 | Restart when every running session has ended / Restart now | |
| 再起動待ち / 取り消す（帯） / 再起動中… | Restart waiting / Take back / Restarting… | |
| 新しい版 vX.Y.Z があります | New version vX.Y.Z is out | the banner |
| 変わったこと・更新のしかた / この版は知らせない | What changed · how to update / Don't tell me about this version | |
| 新しい版を確かめる / 今すぐ確かめる | Check for new versions / Check now | OPTIONS → DATA |
| 初回セットアップ | first-run setup | the screen is SETUP |
| AI の接続 / モデル / 画面の演出 | Connect your AI / Models / Screen effects | SETUP steps |
| もう一度確認 / 次へ / あとで / はじめる / 試す | Check again / Next / Later / Start / Try it | SETUP |
| サイズと空き容量 / 再計算 | Sizes and free space / Recalculate | OPTIONS → DATA → STORAGE |
| 使っていないセッションの作業場所を自動で削除 | Auto-delete work folders of unused sessions | OPTIONS → DATA → STORAGE |
| 空き容量が少ないときに通知 | Warn when free space is low | OPTIONS → DATA → STORAGE |
| 今すぐ整理する / 削除対象を表示 | Clean up now / Show what would be deleted | OPTIONS → DATA → STORAGE |
| 再生成（LAN のサインイン） | Regenerate | OPTIONS → DATA → LAN sign-in |
| スマホ: 送信したらアリーナへ | Phone: go to the arena after sending | OPTIONS → VISUAL |
| ARENA ▶ / ◀ 結果 | ARENA ▶ / ◀ RESULT | phone |
| 許可 · 長押し | Allow · press and hold | BOSS button on a phone |
| スマホに通知 | Phone notifications | OPTIONS → ALERTS |
| 診断情報 / 作って見る / コピー | Diagnostics / Make and show / Copy | OPTIONS → DATA |
| USAGE を30分ごとに記録 | Record USAGE every 30 minutes | OPTIONS → DATA |

### MODELS, equipment, skills

| 日本語 | English | Note |
|---|---|---|
| 🔍 利用可能なモデルを取得 | 🔍 Get available models | |
| カスタム API（OpenAI 互換） | Custom API (OpenAI-compatible) | |
| 最大ステップ数 | Max steps | |
| 裏の作業の上限 / 裏の作業を止める | Background work limit / STOP BACKGROUND | |
| 再チェック | Re-check | linked harness card |
| ほかの AI（試用・この PC に入っていないもの） | Other AIs (trial, not on this PC) | |
| 試用の AI | trial AIs | prose |
| 中身を確認 / 入れる | Check it first / Install | GUILD → EQUIPMENTS |
| 名前で探す（AI） / 探す / 探すモデル | Find by name (AI) / Find / Model | |
| この設定で確認する | Confirm this config | |
| 新しく作る（AI） / 設計して書く / コードを見る | Make new (AI) / Design and write / Show the code | |
| 試す / 直す / 装備として入れる（装備を作る） | Test / Fix / Install as equipment | |
| 書き出す | Export | equipment and characters |
| 確かめる（装備のカード） | CHECK | |
| 新しいセッションで装備 | Wear in new sessions | |
| AI ごとの渡し方 / 確かめる | How each AI gets them / Check | GUILD → SKILLS |
| 候補 | Candidates | GUILD → SKILLS tab |
| スキル作成 / 不要 / 詳細確認 | Make skill / Not needed / Details | candidate card |
| AI に直してもらう | Ask an AI to change it | |
| 作るモデル: … | Made by: … | |
| 入れますか？ / 試す / 直してもらう / やめる | Install it? / Run tests / Ask for changes / Cancel | the skill session |
| このリポジトリ / 自分だけ | This repository / Only me | |
| 切 / 少なめ / ふつう | Off / Less / Normal | candidate frequency |
| 削除 | Remove | |

### Sessions, OPTIONS, LOG

| 日本語 | English | Note |
|---|---|---|
| 作業フォルダ | working folder | |
| ＋ フォルダを追加… | ＋ Add a folder… | NEW SESSION |
| 別のフォルダで新しいセッション / 📋 パスをコピー | New session in another folder / 📋 Copy path | 📁 chip |
| 承認待ち / エラー / 完了 / 作業中 / 待機中 | Waiting for approval / Error / Done / Working / Idle | session states |
| グループに入れる / 新しいグループを作って入れる… / グループから外す | Put in group / Create new group and add… / Remove from group | session tab menu |
| グループ名を変える… / グループを削除… | Rename group… / Delete group… | group tab menu |
| ここで離すとグループから外す | Drop here to remove from group | drag target |
| グループなし | No group / Ungrouped | NEW SESSION / SESSION SELECT |
| ＋ 作業過程を表示（あと N 件・40 件ずつ） | + Show the work so far (N more, 40 at a time) | |
| ± 差分 | ± DIFF | |
| ▼ 最新へ | ▼ NEWEST | |
| 接続が切れました。つなぎ直しています | Connection lost. Reconnecting | |
| 接続が戻りません / つなぎ直す | The connection is not back / Reconnect | |
| 📜 指示書を装備 | 📜 Instructions equipped | |
| CRUNCH の行 | `CRUNCH · 182k → 24k tok · summarized 12 old turns`, `shortening … tok`, `failed (reason). The conversation goes on as it was` | |
| 表示言語と同じ / 書いた言語に合わせる | Same as the UI / Match what I write | AI reply language |
| 音の状態（再生中 / 中断 / 停止 / まだ始まっていない） | Sound state (Playing / Interrupted / Stopped / Not started yet) | |
| 音を鳴らしてみる / ▶ 鳴らす | Play a test sound / ▶ Play | |
| ミュート / レイド BGM / 打鍵音 | Mute / RAID BGM / Typing sound | |
| 画面の揺れ | Screen shake | |
| セッションの保存先 / ⬇ Markdown で書き出す | Where sessions are saved / ⬇ Export as Markdown | OPTIONS → DATA |
| 音声認識の言語 | Voice recognition language | OPTIONS → INPUT |
| 新しいキャラ / ファイルから読み込む | New character / Import from a file | GUILD → CHARACTERS |
| 設定 → 試し描き → 本番 → 確認 → 完成 | SETTINGS → TRIAL → FULL → REVIEW → DONE | studio steps |
| 描き比べ | Draw-off | |
| 使うだけ / 描き直しもできる | To use / To use and redraw | export kinds |
| LOG に出る画像 / LOG のリンク / LOG の数式 | images in the LOG / links in the LOG / maths in the LOG | |

### GameMaster

| 日本語 | English | Note |
|---|---|---|
| 報告（GameMaster が受け取るもの） | notice | the screen says notice: "Notice: …", "Woken by notices", "{n} notices" |
| 報告（`session_read` が読む、最近のターンの） | report | tool line "read its report" |
| 報告で起きた / 報告: … | Woken by notices / Notice: … | LOG lines |
| GameMaster から | From GameMaster | a child session's LOG |
| GameMaster が作った / GameMaster が見張っている | Made by GameMaster / Watched by GameMaster | tab tooltip |
| 子のセッション | child session | prose |
| 子 3: 作業中 1 · 待ち 1 · 完了 1 | 3 sessions: 1 working · 1 waiting · 1 done | the line above the input box |
| 見張る / 見張り | watch / watched | |
| 会話をリセット（LOG・メモ・TODO はそのまま） | Reset the conversation (LOG, notes and TODO are kept) | menu |
| タブを非表示（SESSION SELECT から再表示できます） | Hide the tab (show it again from SESSION SELECT) | menu |
| メモを分割（現在 {kb} KB） | Split notes (now {kb} KB) | menu |
| デイリー報告 / サマリ作業 / プッシュ後の CI 監視 | Daily report / Summary work / Watch CI after a push | GameMaster's settings |
| 隠している（押すと出す） / まだいない（押すと始める） | hidden (click to show) / not there yet (click to start) | SESSION SELECT row |
| 始める（GameMaster のタブ） | START | |
| 規則の文 | its rules text | what GameMaster is told |
| GameMaster の道具 / 危ない道具 | GameMaster's tools / dangerous tools | |
| 選択肢のカード | choice card | screen: "Choice card" |
| 許可した / やめた / 今回だけ許した / 片づいた | Allowed / Denied / Allowed this once / Settled (answered somewhere else) | an answered chat card |
| 1 行にたたむ / 待ち: / 広げる | fold to one line / Waiting: / Expand | GameMaster's chat cards: "Expand" makes a waiting line a full card; "Open" goes to the session |
| TODO ｜ LOG | TODO \| LOG | GameMaster's page: the right column's tabs (LOG = the QUEST LOG) |
| あなた待ち / 動いている / あとで | Waiting for you / Running / Later | the TODO's three groups |
| 聞いていること | a question (GameMaster asked you) | a TODO item of kind `ask`, marked `?` |
| 済みにする / 済みを戻す | Mark done / Mark not done | a TODO item's tick |
| 今回だけ許す | Allow this once | prohibition warning |
| GameMaster も止める | Stop GameMaster too | `"stopGameMaster": true` |
| 組み込みの禁則事項 | built-in prohibition | |
| 再起動待ち（GameMaster が頼んだ） | Restart waiting (GameMaster asked) | |
| 前の会話 N 件を渡した | Gave it the earlier conversation: N messages | LOG line |
| かたまり（diff の） | hunk | `files_changed`, `commit_plan` |
| 作業ごとにコミットする | split the commits by job / commit job by job | |
| 工房 / 工房の動き | the (character) studio / a studio action | |
| 自己チェック / 数え合わせ / お手本 | self-check / count-check / model sheet | character pictures |

### Approvals, rules and prohibitions (approvals.md)

| 日本語 | English | Note |
|---|---|---|
| 別のセッション / このセッション / ほかに N 件 | OTHER SESSION / THIS SESSION / N more | cards from other sessions, BOSS QUEUE |
| 別のセッションのカードを出す | Cards for other sessions | OPTIONS → ALERTS |
| ほかの答え（選ばずに書くだけでもよい） | Something else (writing without picking is fine) | choice card |
| 送る / 答えずに閉じる / 見本を開く | SEND / Close without answering / Show the preview | choice card |
| （隠した答え） / 質問: … / おすすめ | (hidden answer) / Question: … / Recommended | choice card |
| GameMaster も止める（一覧の札） | stops GameMaster too | badge on a prohibition's card |
| 無効にする（長押し） / 有効にする / 無効（組み込み） | Turn off (hold) / Turn on / built-in, OFF | built-in prohibition cards |
| 組み込みの禁則事項を無効にしています | In this folder these built-in prohibitions are OFF … | the line on the list and on the warning |
| 指示だけ | instruction only | a prohibition with no shapes |
| ✎ 直す / ＋ 追加（GRIMOIRE → RULES） | ✎ Fix / + Add | |
| 禁則事項を直す / やめる（警告の画面） | Fix the prohibition / Stop | the warning's buttons (2-second hold) |
| 中身を直して入れる | Edit it and save | the AI's proposal for prohibitions.json |
| 中身と変更はここに出しません | This is a key file: its contents and the change are not shown here. | key-file warning |
| 禁則事項の確認 / 入れる / 直して入れる / 入れない / 全部あとで | Prohibition review / Add / Edit and add / Do not add / All later | candidates from CLAUDE.md / AGENTS.md |
| 確認（GRIMOIRE → RULES） | Review | opens the prohibition review |
| 自動 / 使わない（裏方モデル） | Auto / Off | GUILD → SETTINGS |
| 先頭（コマンドの） | head | what ALWAYS allows for a command |
| 高危険 | high risk | |

### GUILD → WORKFLOWS

| 日本語 | English | Note |
|---|---|---|
| ワークフロー | workflow | a template of a RAID's steps |
| 全部のリポジトリ用 / このリポジトリ用 | Every repository / This repository | where a workflow is saved |
| 保存先 | Save to | |
| 新しいワークフロー / 複製 | New workflow / Duplicate | |
| 待つ相手 | Waits for | |
| 担当 / ポリシー | who takes it (profile) / Policy | |
| 下見 / 指示の例 | Preview / Example instruction | |
| このワークフローで PARTY を始める | Start a PARTY with this workflow | |

### ULTIMATE CRUNCH UI MODE and Crunch Search

| 日本語 | English | Note |
|---|---|---|
| レコード / レコードプレーヤー | VINYL / Record player | tavern button / panel title |
| フォルダを選ぶ / 曲を再読み込み / フォルダの登録を解除 | Choose folder / Reload tracks / Forget folder | record player |
| Crunch Search を使う | Enable Crunch Search | OPTIONS → EXTENSIONS → Crunch Search (default off) |
| 検索・設定を開く | Search and settings | OPTIONS → EXTENSIONS → Crunch Search |
| AI の送信先と許可モード | Where AI sends requests by permission mode | automatic requests and confirmations by permission mode |
| 検索 / 検索の確認 N 件 | Search / Search requests (N) | manual search / requests waiting in the conversation |
| 次の依頼を見る | Next request | switch between pending cards in the conversation |
| このセッションで AI の検索を使う（有効化は次のターンから） | Allow AI search in this session (starts next turn when enabled) | per-session toggle when Crunch Search is on |
| このセッションでは AI の検索をオフにしています。 | AI search is off for this session. | manual search remains available |
| 開発資料 / 論文の書誌 / 一般のウェブ | Developer docs / Research papers / General web | search scope |
| 検索先の設定 / 標準の検索先を使う / ウェブ検索をオフにする | Search provider settings / Use the default provider / Turn off web search | General web |
| Wiby を設定 / 自分で管理する検索先を設定（SearXNG 互換） / この索引を設定 | Set up Wiby / Set up your own index (SearXNG compatible) / Set up this index | optional providers |
| 送信内容を確認 / 送信する URL を確認 | Review request / View the request URL | manual web search / request details |
| 送信先 / 送信する検索語 | Destination / Search text to send | outgoing request |
| 今回だけ送信する / 今回は見送る | Send this request once / Skip this request | when a request needs approval |
| 今回だけ読み、保持しない / この画面にだけ表示 | Read once without keeping / Show on this screen only | temporary read / offline lookup |
| AI に渡す内容を確認 | Review what AI will receive | when sharing needs approval |
| 今回だけ AI に渡す / 端末内だけで見る | Share with AI once / View only on this device | choices on the sharing card |
| 候補・本文は未確認 / 検索結果の抜粋・本文未確認 | Candidate · page text not checked / Search snippet · page text not checked | unread candidates |
| 本文を取得済み / 取得した本文の抜粋 | Page text retrieved / Excerpt from the retrieved page | retrieved text |
| 日英の目次を更新して検索 / 関連語も探す | Search updated tables of contents / Include related terms | Crunch Search |
| 候補に戻る（再送信なし） / この語で一般のウェブを選ぶ（まだ送信しません） | Back to candidates without resending / Switch to General web with these words (nothing sent yet) | Crunch Search general web |
| このページを読む / 同じ範囲を巡回 | Read page / Crawl this section | Crunch Search |
| 本文を検索 / 前後を表示 / 続き / 保持した資料をすべて消す | Find in text / Show context / Next lines / Clear retained documents | Crunch Search |
| READ · 端末内の検索のみ | READ · Offline search only | Crunch Search in Read-only mode |
| 中止 | Stop | manual request in progress |
| 通信記録（このセッションのみ） / 未登録の公開ホスト | Request log (this session) / Unregistered public host | Crunch Search audit log |

## Words for prose (no screen label)

| 日本語 | English |
|---|---|
| ターン | turn |
| セッション | session |
| 指示 | instruction (a prompt you send) |
| 書くタスク / 読むだけのタスク | a task that writes / a read-only task |
| 依存 / 依存先 | dependency / the task it depends on |
| 持ち主 | holder |
| 押さえる（パスを） | hold (a path) |
| 起こす（AI を） | wake (an agent) |
| 念押し | reminder |
| 断る | refuse |
| 確かめる | check |
| 当たりの演出 | hit effect (`celebrate()` Lv1–5; the SETUP screen says "Shows one hit effect") |
| 帯 | banner |
| くじら | Kujira (the mascot) |
| 開く・閉じる | open / close |
| 長押し | hold (press and hold) |
| タップ（スマホ）/ クリック（PC） | tap / click |

## Choices made in README.md

- 打つほど上がる共通バトル → "One battle that climbs as you work" (the multiplier also rises from tools, approvals
  and replies, not only from typing).
- 行の確定 → "lines you type".
- 自前のループ → "Own loop".
- 見立て → "reading".
- Swarm is just "Swarm" (it has no badge any more). "trial" is only for the 10 agents on trial (ACP); Antigravity is a regular supported harness.
  The agents badge in README lists "Antigravity +10 trial".
