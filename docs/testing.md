# テスト

```sh
npm test        # 構文チェック + 秘密の混入チェック + 言語チェック + 回帰シミュレーション + サーバーテスト
npm run sweep   # 全画面をスマホの幅（390px）で開いて、はみ出し・横スクロール・切れた文字・縦書きを探す。続けて、開いた折りたたみ端末の大きさ（720×620・890×626、PC の画面）で一部の画面と BOSS・警告を開き、同じ検査に加えて ARENA とモーダルの位置を見る（Chrome / Edge が要る）
npm run secrets # API キー・トークン・秘密鍵・個人のメールアドレスがリポジトリに入っていないか
npm run i18n    # 日本語・英語の辞書のチェックだけ
npm run sim     # シミュレーションの詳細出力（--trace でシーン遷移を1秒ごとに表示）
npm run record  # 全承認のデモターンを録画して web/dev/replay.json を更新
node scripts/perf.mjs  # 画面の重さを測る（Chrome / Edge が要る。CI では動かさない。下の「画面の重さ」）
npm run shot -- --phone --desk --query guild=skills   # 画面のスクリーンショット（下の「スクリーンショット」）
```

## スクリーンショット

`npm run shot` は、テスト用のサーバー（偽の AI、一時的なデータフォルダ、`CRUNCH_USAGE_AUTO=off`）を自分で立てて、ヘッドレスの Chrome / Edge で画面を撮る。撮った PNG のパスを1行ずつ出す（進み具合は stderr）。本物のモデルは呼ばない。スキル `screen-check`（`.claude/skills/screen-check/SKILL.md`）が、AI に使い方を伝える。

```sh
npm run shot -- --phone --desk --query guild=skills --out <作業場所>
npm run shot -- --phone --prompt "テストを流して" --wait 2500      # 先にモックで1ターン動かしてから撮る
npm run shot -- --attach --port 3943 --size 1280x800 --click "#btn-guild" --wait .gd-tabs
```

- `--port`（最初 3944）: 3939 は断る。ポートがもう答えるときは断る（`--attach` で、そのテスト用サーバーを使う。止めない）。
- 大きさ: `--phone`（390×844、DPR 2）、`--desk`（1440×900、最初の値）、`--size 1280x800`。並べると1つにつき1枚。
- 開く画面: `--query`（`?` の後ろ。`guild=<タブ>`、`options=sound`、`grimoire` など）、`--hash`、`--prompt`（新しいセッションに指示を送り、ターンが終わるか BOSS が出るまで最大60秒待つ）、`--click <css>`（何回でも、順に）。
- `--wait <ミリ秒か CSS>`（最初 1500）、`--lang ja|en`（最初 ja）、`--name`（ファイル名の頭）、`--out`（最初は OS の一時フォルダの新しいフォルダ）。
- 立てたサーバーとブラウザは、起動したときに覚えたプロセス ID だけで止める（普通の終わり、失敗、Ctrl+C、3分の時間切れ。スクリプトが外から止められたときも、横の見張りのプロセスが止める）。サーバーとブラウザの立て方は `scripts/lib/testserver.mjs`（`scripts/perf.mjs` と共通）。
- 終わりのコード: 0 撮れた、2 オプションの間違い、3 ポートを断った・使われている、4 ブラウザがない、1 そのほか。

GitHub では push のたびに `npm test` と `npm run sweep` が走る（`.github/workflows/test.yml`）。`npm run sweep` は偽の AI と使い捨てのデータフォルダで自分のサーバーを立てるので、本物の設定やモデルには触らない。`SWEEP_ONLY=guild,options` で画面を絞れて、`SWEEP_CSS="..."` でわざと崩した CSS を足して、検査が崩れを見つけることを確かめられる。`SWEEP_LANG=en`（または `ja`）で画面の言語を決められる。決めないときはブラウザの言語になる（CI は英語、日本語の Windows は日本語）。英語の単語は途中で折り返せないので、狭い所で先に押しつぶされる。画面を直したときは、英語でも通すこと。字の幅に余裕があるかは、`SWEEP_CSS='body * { letter-spacing: 0.1em !important; }'` で字の間を広げて確かめられる。

`scripts/server-test.js` は、一時ワークスペースで書き込み・置換・コマンド実行・ワークスペース外の拒否・危険コマンドの判定を確かめる。続けてモックサーバーに添付ファイルと画像付きのターンを送り、承認に「許可、拒否」と答えて両方の流れを検証する。さらに次の項目を確かめる。

- 外部サイトからのリクエストを拒否すること（別オリジン、JSON 以外、見知らぬ Host）
- 2つのセッションが並列に走ること
- 「常に許可」がセッション内だけで効くこと
- コマンドの「常に許可」が先頭ごとに効くこと（先頭が違うコマンドは聞く、つないだコマンドの一部が違えば聞く、高危険は ALWAYS 後も聞く、`$( )` などを含むコマンドは ALWAYS を出さない）
- 先頭が広すぎないこと: `node -e`・`python -c`・`xargs` などは ALWAYS を出さない、`timeout 580 …` は後ろのコマンドまで、`CHECK_LIVE=1 …` は環境変数の指定ごと、`curl -s <URL>` は URL まで、`git -C repo status` はサブコマンドまでが先頭になり、広い形（`timeout 580 curl …`、`NODE_OPTIONS=… node …`、`curl -s -d @file https://…`、`git -C repo push`）は当たらない
- 読むだけのコマンド（`grep`・`sed -n`・`awk`・`tail`・`git diff` など）はパターンや行数が変わっても通り、書いたり動かしたりする形（`sed -i`・`sed` の `w` と `e`・`awk` の `system(` と `print >`・`git diff --output`・`rg --pre`）は通らないこと
- 作業場所への `>` の書き出しは通り、作業フォルダや作業場所の外への書き出しは毎回聞くこと。作業フォルダか作業場所への `cd` は先頭に数えないこと（Git Bash の `/c/…` も）
- 変数に入れるだけの部分（`S=/x/y; ls $S`、`B=/a/b.exe; dd if="$B" …`）は先頭にならず、ほかの部分だけで決まること。`PATH=/tmp/x; npm test` の `PATH=…` は先頭に残ること
- 「常に許可」がサーバーの再起動のあとも残り、取り消しも残ること
- テスト用サーバーのポートは 4100〜4179 から、使われていないものを選ぶ（ほかの作業が使っているポートは避ける）
- `curl … | sh` は高危険、`curl … | node -e "…"` は普通の扱いになること
- セッションの作業場所（`scratch/<id>`）を作業フォルダと同じに扱い、作業場所の外のデータフォルダ（保存したキー）は今まで通り拒否・確認すること。セッションを消すと作業場所も消えること
- 状態の流れ（作業中 → 承認待ち → 完了 → 見たら待機中）
- タイトルとシジルが自動で付くこと
- 再起動を挟んでも保存されていること
- 承認待ちの途中でサーバーを止めると「中断」として戻ること
- プロバイダとモデルを追加できること、API キーが画面に戻らないこと
- フォルダとモデルを指定してセッションを作れること、途中でモデルを持ち替えられること
- 一度作業したセッションのフォルダは変えられないこと
- キーのないモデルではターンを始められないこと
- system prompt に作業フォルダと実際のシェルが入ること
- AGENTS.md を全体用、リポジトリのルート、作業フォルダの順に読み、ターンの最初に知らせること
- 指示書と環境は変わったときだけ履歴に足し、過去の分を書き換えないこと（編集すると「更新」として送り直す）
- 64KB を超えた指示書は切り詰めて、そのことを書き添えること
- 続けて並んだ user メッセージを API 用に1つにまとめ、クライアント用のフィールドを送らないこと
- `X-Crunch-Lang: en` を付けるとエラーが英語で返ること
- 許可モード: 編集は自動（編集だけ自動で通す）、ボスが待っている最中にフルアクセスへ切り替えると進むこと、フルアクセスが既定にならないこと、読むだけで全部断ること、system prompt にモードが入ること
- 連携ハーネス（`scripts/fixtures/` の偽 Claude Code / 偽 Codex / 偽 ACP エージェント（Grok Build・Gemini CLI 役）を使う）: 状態とモデル一覧、メールアドレスを出さないこと、承認が BOSS ENCOUNTER になること、拒否が届くこと、次のターンで会話を再開すること、返答のルールを足すこと、承認待ちで STOP すると中断になること
- USAGE: 偽 Claude Code の `/usage` の文と偽 Codex の `account/rateLimits/read` が枠・リセット時刻・クレジットになること、メールアドレス・組織・アカウント ID・クレジットの ID が出ないこと、モックは一覧に出ないこと。Ollama Cloud・DeepSeek・OpenRouter の答えと x-ratelimit-* ヘッダーの形は、プロセスの中で関数を呼んで確かめる（本物の API は呼ばない）。ターン中の知らせ（偽 Claude Code の `[limit]` で `rate_limit_event` を2回送り、`limit` のイベントが1回だけ届く）、Codex の `account/rateLimits/updated` の形、上限が近いモデルを RAID の割り当てで最後に回すこと、リセット時刻を過ぎた枠を数えないこと、「使い切った」知らせでその枠のモデルだけを止めること、読んだ値が履歴に残ること、モックの自動ベンチがモックのセッションでは効かず、手で入れたベンチは効くこと
- USAGE の自動記録: テストのサーバーは `CRUNCH_TEST_HOOKS=1` と `CRUNCH_TEST_USAGE_FIRST=1000` で、1回目の自動の読み取りを起動の1秒後（ハーネスの確認が終わったあと）にする。テストが USAGE を1回も読む前に、履歴に偽 Claude Code と偽 Codex の点があること。OPTIONS → DATA の設定（`PUT /api/settings {usageAuto}`）で止めて戻せること。`CRUNCH_USAGE_AUTO=off` で止まり、スイッチが固定になること。15分以内に読んだエージェントを飛ばすこと（`autoDue`）
- 使い切る時刻の予測（`forecastBar` をプロセスの中で呼ぶ）: 1時間に 1% なら約48時間後に 100%、0.5% ならリセット（72時間後）までに届かず約88%、2点では予測を出さないこと、リセットで値が下がる前の点を使わないこと、5時間の枠は直近2時間だけ見て、枠が始まる前の点を使わないこと、増えていなくてリセットのない枠は「30日以内に届かない」、無料モデル・x-ratelimit・100% の枠・リセット時刻を過ぎた枠には出さないこと。HTTP では、1点しかない枠が「値が足りません」になること
- AI の返答の言語: 既定は表示言語、指定した言語は表示言語より優先、「書いた言語に合わせる」は表示言語に戻ること、知らない言語は断ること

`scripts/simulate.js` は、本物の ARENA / 音 / FX / 経済のモジュールを、canvas と WebAudio のスタブの上で動かす。`web/dev/replay.json` の1ターンを 60fps で再生しつつ、あらゆる入力を連打する「プレイヤー」に遊ばせ、最後に全種類 × 全段階の当たり演出の音と払い出しクライマックスを鳴らす。次の条件が崩れたら失敗する。

- 全ツールカードが完成スタンプまで届く
- 上演待ちのカードが残らない
- RAID が完了する
- プレイヤーの攻撃だけでボスが倒れない
- ジャックポットが出る
- 思考から言葉が拾われる
- BGM が止まる
- 同時発音数が上限内に収まる
- FX のオブジェクトが残らない
- AI を待つ場面（Opus 5.5 のターンをまねる）: 壁が割れたあと3秒で WAITING と2秒ごとの音、中身のない思考は THINK の場面で2.5秒ごとの音と核のタップで Cr、65秒動く Bash は2.5秒ごとの音と GRAND CAST の段階（4・10・20・35・55秒、それぞれ `celebrate()` の Lv1〜5）、持続音、結果が来ればスタンプまで届き、段階に応じた Cr（`grandBonus`）が払い出され、持続音が止まる。BOSS の間は WAITING を出さない
- ARENA の下のタップの行が、場面ごとに正しいキーを出し、そのキーが言語ファイルにある
- TAP RUSH: 0.1秒おきの25回のタップで RUSH → BARRAGE に上がり（`celebrate()` の Lv1・Lv2）、1回の Cr が増える。1秒あけると連打が1から数え直しになる。IDLE・RESULT・BOSS・SWARM・LOOT STREAM・DEEP DIVE・カードのない SKILL CAST のどれでもタップで Cr が入る。動きを減らす設定では、Cr は入るが衝撃の光と揺れは出ない
- CAST CHAIN: 針を6回当てると連続6（Lv1・Lv2 の演出）、当たりの Cr が増え、外すと連続が半分になって GRAZE で少し入る。針は ω 4.2 を超えず、金色の範囲は 0.6 rad より狭くならない
- 待っている間（`heat.tick` の `waiting`）は COMBO と BATTLE が下がらず、待ちが終われば COMBO は時間で切れる
- SKILL CAST の鍛冶（FORGING）で、ハンマーが拍のときに金床に当たり、その間は金床の上にある（下から上へ振らない）
- ツールの短い説明（`argsLabel`）: Claude Code の Edit はファイル名を出し、`false` を出さない。command・url が優先され、true / false / 数だけの引数は出さない。長いパスは後ろを残す
- 画面の外の ARENA（スマホの別のページ）: 1フレームも描かない。それでも RESULT の SCORE の数だけコインの音が鳴り、WAITING の音が2秒ごとに鳴り、場面の切り替えの演出（ワイプ）は時間どおりに終わる。画面に戻った次のフレームで描く

サーバーテストでは、偽 Claude Code の思考が `prefill.end → thinking.start → thinking.delta → thinking.end` の順で届くこと、プロンプトに `[hidden-think]` があると中身のない思考（`thinking.start` から約300ms後に `thinking.end`、delta なし）になること、偽 Codex の reasoning が `thinking.start` から始まることを確かめる。ターンのストリームを途中で切って（`thinking.start` のあとで閉じ、0.8秒あける）、最後に受け取った番号の次から `?from=` でつなぎ直すと、抜けも重なりもなく続きが届き、間に出た BOSS にも答えられて、最後に `stream.end`（outcome: ok）が来ることを確かめる。終わったあとにつなぎ直すと `stream.idle` が来て、保存されたターンに結果が入っていることも確かめる。偽 Claude Code は、画面を見るための目印 `[hidden-think:ミリ秒]`・`[slow-tooluse:ミリ秒]`・`[slow-tool:ミリ秒]` で、思考・ツール呼び出し・コマンドの結果を遅らせられる。

Claude Code は `result` のあとも動き続けることがある（裏の作業の知らせで自分でターンを始める、再開したセッションが最初にモデルを使わない `result` を出す）。サーバーテストでは、そのあとのツールでも PreToolUse のフックと許可の問い合わせに答えられ、ツールが動くことを確かめる（偽 Claude Code の目印 `[bg-task]`・`[orphan-notice]`。`[nostate]` を足すと、状態の知らせ `session_state_changed` を出さない古い CLI になる）。偽 Claude Code は本物と同じく、入力が閉じたあとの問い合わせを「The user doesn't want to take this action right now」で取り消すので、入力を早く閉じるとテストが落ちる。ほかに、裏の作業が終わってもターンが続かないとき約3秒でターンが終わること（`[bg-task-silent]`）、裏の作業を待つ間の STOP（`[bg-task-forever]`）、Claude Code が自分で取り消したツールに「ユーザーが断ったのではない」の LOG が出ること（`[cli-cancel]`）、同じセッションの前のプロセスが動いているときは止めてから次のターンを始めることを確かめる。

## 画面の重さ（`scripts/perf.mjs`）

画面を開いている間の、メインのスレッドの忙しさを測る。ヘッドレスの Chrome / Edge と、スクリプトが自分で立てる使い捨てのサーバーを使う（偽の AI、出力フォルダの中のデータフォルダ、`CRUNCH_USAGE_AUTO=off`）。本物のモデルは呼ばず、本物のデータフォルダにも触らない。ブラウザが要り、数字が PC によって変わるので、CI では動かさない。

```sh
node scripts/perf.mjs                       # 何も起きていない画面（パソコン、スマホ幅の LOG のページと ARENA のページ）
node scripts/perf.mjs --only all            # 下の全部の画面
node scripts/perf.mjs --only turn-phone     # 画面を選ぶ（カンマ区切り）
node scripts/perf.mjs --base <フォルダ>      # 前の版を先に測り、続けて今の版を測って並べる
```

- 画面: `idle-desk`、`idle-phone`（LOG のページ → ARENA のページ）、`turn-phone`（長いコマンドの間の LOG のページ → ARENA のページに戻る → ARENA のページ）、`tool-desk`、`think-desk`、`wait-desk`、`result-desk`、`taps-phone`、`boss-desk`。
- 確かめ用（`all` に入らない）: `react`（静かな画面でタップしたら次のフレームで描くか、色の段階だけが変わったときは GPU に送らずに描くか）、`profile`（何も起きていない画面の CPU プロファイル。時間を使っている関数の上位）、`anims`（動いている CSS のアニメ）。
- 1つの画面で測るもの: 8秒の間（`--window` ミリ秒）の CDP `Performance.getMetrics` から、1秒あたりの `TaskDuration`（1コアの何%）、`ScriptDuration`、`LayoutCount`、`RecalcStyleCount`。続く2秒で、ARENA を GPU に送った回数（`texImage2D`）、モニターを描いた回数（`drawArrays`）、フレームの数。最後にスクリーンショット。
- `turn-phone` は、ARENA のページに戻るときの `sameFrame` を出す。ARENA が画面に入った最初のフレームで描いたら `true`。スクリーンショットも2枚撮る。
- 結果: 出力フォルダ（`--out`。既定は、システムの一時フォルダに新しく作るフォルダ）に `results.jsonl` とスクリーンショットが残る。Crunch Code のセッションから測るときは、`--out` に作業場所を渡す。
- ポート: 既定は 3943（`--port` で変える）。3939（毎日使っているサーバー）は断る。ポートがすでに応答するときは始めない。
- 止め方: ブラウザは、下の「ブラウザのプロフィール」の閉じ方で閉じる。サーバーは、起動したときに覚えたプロセス ID で、子プロセスごと止める。どちらも、終わったとき・途中で失敗したとき・Ctrl+C のとき・時間切れ（`PERF_LIMIT` ミリ秒、既定は20分）のときに行う。スクリプト自体が外から強制終了されたときは、プロセスごとに付けた小さな見張りのプロセスが止める。サーバーのデータフォルダは出力フォルダの中に作り、最後に消す。消せなかったときは、その場所を表示する。ブラウザは、下の「ブラウザのプロフィール」のフォルダを使う。
- 数字は PC の混み具合で動く。前と後は、`--base` で続けて測って比べる。

### 前の版と比べる

前の版のコピーを一時フォルダに作る（リポジトリは変わらない。Git Bash などで）。

```sh
mkdir /tmp/crunch-before
git archive HEAD~1 server web scripts package.json | tar -x -C /tmp/crunch-before
node scripts/perf.mjs --base /tmp/crunch-before --only idle-phone,turn-phone
```

最後に、画面ごとに「前 → 後」の表（`task %`、`layout /s`、`upload /s`）が出る。測るのはコピーの `server/` と `web/` で、偽の AI はコピーの `scripts/fixtures/` を使う（なければ今のリポジトリのもの）。

## ブラウザのプロフィール（`scripts/lib/cdp.mjs`）

`npm run sweep` と `scripts/perf.mjs` は、ヘッドレスの Chrome / Edge を `scripts/lib/cdp.mjs` の `launchBrowser` で起動する。

- どのブラウザ: Chrome を先に使い、Chrome がないときだけ Edge を使う。Windows 11 の Alt+Tab は Edge のタブを1つずつ並べるので、ヘッドレスの Edge が開いた「Crunch Code」のページが、テストのあとも Alt+Tab に残った。`CHROME_PATH` で別のブラウザを指定できる。
- 閉じ方: `close()` は、まず CDP の `Browser.close` を送り、ブラウザに自分でページを閉じさせる。5秒たっても終わらなければ、起動したときのプロセス ID で、子プロセスごと止める（Windows は `taskkill /PID <pid> /T /F`）。`npm run sweep` と `scripts/perf.mjs` は、終わったとき・失敗したとき・Ctrl+C のときに、この `close()` を通る。
- プロフィールのフォルダは消さずに使い回す。場所はブラウザごとに分かれる: `<データフォルダ>/browser-profiles/chrome/1`、`2`…、`…/edge/1`…（データフォルダは `CRUNCH_DATA_DIR`、なければ `~/.crunch-code`）。Edge と Chrome のプロフィールは混ぜない。`CRUNCH_BROWSER_PROFILES` で別の場所にできる。
- 使い回す理由: 以前は起動のたびに一時フォルダに新しいフォルダを作り、終わったら消していた。Windows では、Edge がプロフィールに書いたファイルを、Edge 以外のプログラム（node、PowerShell、エクスプローラー）が読むことも消すこともできず（`ACCESS_DENIED`。たぶんセキュリティのソフトが守っている）、フォルダが一時フォルダにたまった。
- 選び方: 番号の小さいほうから、使われていないフォルダを選ぶ。フォルダの横のロックのファイル（`1.lock`）に、スクリプトとブラウザのプロセス ID を書く。ロックのファイルは「同じ名前のファイルがあれば失敗する」形で作るので、2つのスクリプトが同時に動いても同じフォルダを使わない。スクリプトとブラウザの両方が止まっていれば、そのフォルダはまた使える。12時間より古いロックも使える（プロセス ID が別のプログラムに使い回された場合）。ブラウザが止まると、ロックのファイルを消す。
- ページは、フォルダとは別のブラウザのコンテキスト（プライベートウィンドウと同じもの）で開く。クッキーとサイトの保存データはメモリーにだけ置くので、使い回したフォルダでも、毎回まっさらな状態から始まる。

## 言語

- **チェック**: `npm run i18n` で、日本語と英語のキーがそろっていること、使っているキーがあること、画面のコードに日本語が残っていないことを確かめる（`npm test` にも入っている）。

## 装備（MCP）

- `scripts/fixtures/fake-mcp.mjs`: テスト用の MCP サーバー（echo / add / slow / env_check / roots / fail）。
- サーバーテストでは、偽の LLM が `equipment_tools` → `use_equipment` と呼び、承認（RELIC WARDEN）・カード・EQUIP の壁・一覧を毎回は送らないこと・読むだけモードの拒否を確かめる。プロセスの上限・使わないものの停止・秘密を渡さないことも確かめる。
- シミュレーションでは、装備のカードが紋章の色・カード絵・ツール名で描かれることを確かめる。

## カーネル

- `npm run kernel`（`kernel/` で `lake build`）がビルドで、ここで全部の証明が検査される。`Kernel/Audit.lean` が `sorry` を見つけるとビルドが落ちる。
- `node scripts/kernel-test.mjs`（`npm test` に入っている。この機械用のカーネルがなければ飛ばす）:
  - 外から見た形式（hello、壊れた行、知らない操作）
  - Swarm の話: 調査役が DB の分析を頼む → B が引き受け、途中で成果物を出す → C はその成果物だけを待って、B が走っている間に始める → 別の worktree の同じファイルを2人が書く → 古いタスクが新しいベンチマークを待って一時停止し、終わったら再開 → マージ役だけがマージでき、マージ待ちのタスクはマージで始まる → 黙った持ち主の期限切れ、古い epoch の拒否、handoff 後の遅れた結果の拒否 → 読むだけは同時に、書くのは待つ（欲しい資源が記録される）
  - 断られるべき手: 2人目の claim、輪になる待ち、持ったままの追加取得、マージ役でない merge、まだない依存、上限を超える claim、終わったタスクの finish
  - 決まった種で 4000 手のランダムな手（ときどきマージ役が入る）。1手ごとに: 状態の変化が決まった道筋か、断られた手が何も変えていないか、epoch・claim 回数が下がらないか、done が変わらないか、成果物とマージが消えないか。25手ごとに: 不変条件の全部、依存グラフと待ちグラフ（資源の待ちも入れる）に輪がないかを、JS 側でも確かめる（Lean とは別に）。
- `server-test.js` のオーケストレーターの確認の最後で、カーネルがあれば、全部の RAID の記録を見て「断られた操作が0・最後の状態が RAID と同じ」を確かめる。スケジューラーの依存チェックをわざと外すと、カーネルが `depsNotMet` で断り、このテストが落ちることを確かめた。
- enforced モード（`server-test.js`）: 通常（ワーカーはカーネルの「はい」で始まり、書き込みは `covers` で確かめ、マージは記録される）・カーネルなし（ワーカーを1つも始めずに止まる）・途中で落ちる（止まり、マージしない）・黙ったワーカー（期限切れで取り戻して止める）。カーネルの故障は `CRUNCH_TEST_HOOKS=1` のときだけ効く `DATA_DIR/test-kernel-fault` で起こす。
- Replay: 記録した全 run（`runs/<run>/kernel.jsonl`）を新しいカーネルに流し直し、答えが全部同じかを確かめる（`scripts/kernel-replay.mjs`）。
- CI の kernel ジョブ（Linux・Windows・Mac）は、自分でビルドしたものが `kernel/release.json` で pin したリリースのファイルと1バイトも違わないかを `scripts/kernel-release.mjs verify` で確かめる。

## オーケストレーター

- `node scripts/server-test.js --orch` で、オーケストレーターの確認だけを動かす。
- `CHECK_LIVE=1` を付けると、落ちた確認をその場で1行ずつ出す（途中で例外で止まったときに、それまでに落ちたものが分かる）。
- 一時的な git リポジトリと、偽の Claude Code / Codex を使う。
- モックの動きは、指示の中の印で決める: `[tasks: research, implement*2, review]` `[conflict]` `[fail:t2@1]` `[hang:t1]` `[file:t2=app.txt]` `[badjson]` `[commit:Add the login form]`（計画役が英語のコミットの題を書く。印がなければ書かない）。
- モックのワーカーは、worktree の中にしか書かない。
- マージのコミット文: `[commit:…]` があれば計画役の英語の題、なければ指示の1行目とタスクの題を使うこと。日本語の題は使わないこと。
- 作業場所: 偽 Claude Code のワーカーが、自分の作業場所（`scratch/<セッション id>/<run id>-t2`）を `--add-dir` と指示の文で受け取ること。セッションを消すと消えること。
- ワーカーのログの 📂: 作業場所の一覧・画像・テキスト（キーとメールアドレスが伏せてある）・NUL を含むファイル（中身を返さない）が返ること。フォルダの外のパス、別のセッション、作業場所のない計画役には返さないこと。
- Swarm の作業場所: 偽の runner（モックではないモデルの代わり）が `scratch/<セッション id>/<swarm id>-<A・B>` を受け取り、そこへの書き込みは通り、作業フォルダの外への書き込みは断られること（カーネルがあるときだけ）。
