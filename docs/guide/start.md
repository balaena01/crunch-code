# 起動とスマホ

起動のしかた、スマホから使うとき（Tailscale）、スマホへの通知（Web Push）、環境変数の一覧。目次は [README.md](README.md)。

## 起動

```sh
npm start            # http://127.0.0.1:3939 をブラウザで開く（依存パッケージなし / Node 16.17+）
npm run tailnet      # スマホ・タブレットからも開く（Tailscale。URL と QR コードを出す）
```

## スマホから使う（Tailscale）

<img src="../images/phone-log.png" alt="スマホの LOG のページ。上のバーに Cr、下に承認待ちの SHELL DRAGON" width="260">

`npm run tailnet` で、Tailscale につながっている自分の端末から開けるようになる。インターネットには出さない（`tailscale funnel` は使わない）。

- Tailscale の管理画面で **MagicDNS** と **HTTPS Certificates** が有効なら: サーバーは `127.0.0.1` のまま、`tailscale serve` が `https://<この機械>.<tailnet>.ts.net/` をつなぐ。HTTPS なので、スマホでもマイク（音声入力）が使える。
- 無効なら: サーバーがこの機械の Tailscale のアドレス（`http://100.x.y.z:3939`）だけで待つ（LAN には出さない）。
- 出てきた QR コードをスマホのカメラで読むと開く。iPhone は共有ボタン →「ホーム画面に追加」で、アプリのように全画面で開ける（アイコンは公式の C と螺旋。`node scripts/app-icons.mjs <キャラ>` でキャラの顔に変えられ、`--brand` で公式に戻る）。ロゴ・アイコン・色の決まりは [docs/brand-guidelines.md](../brand-guidelines.md)、ファイルは `web/assets/branding/`。
- `Ctrl`+`C` で、サーバーと、このとき足した `tailscale serve` を一緒に止める。ほかの用途の `tailscale serve` があれば、上書きせずに止まる。
- アプリ自体にログインはない。tailnet に入っている端末からは誰でも操作できるので、tailnet を人と共有しているときは気をつける。
- スマホでは:
  - どの画面も横にずれない（長い行は折り返し、コードは中だけ横に動く）。入りきらないラベル（セッション名・状態・モデル名など）は、ゆっくり横に流れて最後まで見せる（動きを減らす設定のときは流さない）。LOG の枠に書いたセッション名は流さない（同じ名前が上の行で流れる）。
  - STATUS の QUEST LOG は、最新の行から枠に入る分だけを出す。古い行は枠の上で切れ、スクロールはしない。入りきらない行は横に流さず、末尾が「…」になる（コンピューターの画面ではスクロールして古い行も見られる）。
  - 入力欄は 16px（iOS が入力のたびに画面を拡大しないように）。ダブルタップでの拡大は止めてある（アリーナ・その下のタップの行・接続の表示・くじら・COMBO の箱を連打しても拡大しない）。iPhone は、画面に重ねて置いた部品（アリーナの絵）では `touch-action` を無視して拡大することがあるので、350ミリ秒以内の2回目のタップの既定の動きも止めている。ピンチでの拡大はできる。
  - アリーナと、その隣のくじら・COMBO の箱を長押ししても、文字の選択やコピーのメニューは出ない（長押しはラッシュの操作）。
  - 左のメニュー（セッション一覧と DEMO・SHOP・RECORDS などのボタン）は、1枚の縦に長いページとしてスクロールする。セッションがいくつあっても、ボタンは重ならない。
  - 音: iPhone では、画面に触れたとき（指を離したとき）に音を出せる状態に戻す。アプリが裏に回ったあとや、電話・ほかのアプリの音のあとに止まった音も、次に触れたときに戻る。マナーモード（消音）のときは鳴らない。
  - ページは MENU → LOG → STATUS（くじら・COMBO・QUEST LOG・アリーナ）の順に並び、ひと回りする。STATUS で左へスワイプすると MENU が右から出る（その左に STATUS が暗く少し見え、押すと STATUS に戻る）。MENU で右へスワイプすると STATUS が左から出る。
  - Cr は MENU のほか、LOG の上のバーと、STATUS の COMBO の箱（COLOR の下）にも出る。コインは見えている方の数字に向かって飛ぶ。
  - アリーナは右のページ。指示を送ると LOG の右端に「ARENA ▶」が出る（タップかスワイプで移動）。アリーナで見ていて終わると、左端に「◀ 結果」が出る。OPTIONS → VISUAL の「スマホ: 送信したらアリーナへ」をオンにすると、送ったら自動でアリーナへ移り、終わったら LOG に戻る。
  - AI の作業中も入力欄に書ける。「次に回す」で今のターンのあとに送る。途中の指示を受け取れる AI では「今伝える」も出る（[作業中に指示を送る](play.md#作業中に指示を送る)）。入力欄が1行に縮んでいるとき（タップする前）は、預かった指示の数だけを出し、「今伝える」は隠す。入力欄をタップすると、一覧とボタンが戻る。
  - 新しいセッションの LOG に出る説明は、タップでできること（ARENA を叩く、BOSS の許可・拒否）だけ。キー操作の行は出さない。SEND・STOP ボタンと入力欄の案内にも、キー操作（`Ctrl`+`Enter`・`Esc`）は出さない。BOSS のボタンの下の小さな文字は「許可」「常に許可」「拒否」だけ（キーは出さない。高危険の PARRY は「許可 · 長押し」）。

## スマホに通知（Web Push）

OPTIONS → ALERTS →「スマホに通知」で、BOSS（承認待ち）・PARTY の編成待ち・完了・失敗を、その端末に通知する。通知をタップすると、そのセッションが開く。

- iPhone・iPad は、ホーム画面に追加したアプリの中からオンにする（iOS 16.4 以降。Safari のタブからはオンにできない）。HTTPS が要るので `npm run tailnet` で開く。
- アプリを開いて見ている端末には送らない（見ている間は、その端末から「見ている」と伝えている）。
- 通知は Apple・Google などの配信サーバーを通る。中身は端末の鍵で暗号化してから送る（Web Push の標準: VAPID と aes128gcm）。送り先は既知の配信サーバーだけ。
- 送り主の連絡先（VAPID の sub）は既定で `mailto:noreply@example.com`。変えるときは `CRUNCH_PUSH_CONTACT`。鍵と端末の一覧はデータフォルダの `push.json`。

| 環境変数 | 既定値 | 説明 |
|---|---|---|
| `CRUNCH_BASE_URL` | なし | OpenAI 互換エンドポイントを指定すると、ロックされた `env` プロバイダになり、既定モデルになる。キーやモデルは普通は OPTIONS → MODELS で入れる。どのモデルも使えなければモックエージェント |
| `CRUNCH_API_KEY` / `CRUNCH_MODEL` | なし / `default` | `env` プロバイダのキーとモデル名（`CRUNCH_BASE_URL` と一緒に使う） |
| `CRUNCH_WORKSPACE` | カレントディレクトリ | 起動フォルダ。新しいセッションの作業フォルダの初期値 |
| `CRUNCH_VISION` | なし | `1` で `env` プロバイダのモデルを画像対応にする（他のモデルは OPTIONS → MODELS の 🖼 で設定） |
| `CRUNCH_AUTO_APPROVE` | なし | `1` で承認を省略（高危険コマンドは省略しない。自分専用の使い捨て環境以外では非推奨） |
| `PORT` | `3939` | |
| `CRUNCH_DATA_DIR` | `~/.crunch-code` | セッションと設定ファイルの保存先 |
| `CRUNCH_ALLOWED_HOSTS` | なし | `127.0.0.1` / `localhost` 以外の Host で開くときに許可するホスト（カンマ区切り） |
| `CRUNCH_TAILNET_USERS` | この PC の Tailscale の持ち主 | Tailscale 経由で入れるアカウント（カンマ区切り）。ほかのアカウントの端末は 403 |
| `CRUNCH_FIRST_BYTE_TIMEOUT` / `CRUNCH_STREAM_IDLE_TIMEOUT` | 180 / 90（秒） | モデルの返事が始まるまで・返事の途中で止まったときに、ターンを止めるまでの時間（遅いローカルモデル向けに延ばせる） |
| `CRUNCH_MCP_MAX` / `CRUNCH_MCP_IDLE` | 4 / 10（分） | 装備（MCP サーバー）を同時に動かす数の上限と、使わないものを止めるまでの時間 |
| `CRUNCH_GREP_TIMEOUT` | 10（秒） | AI の grep 検索の時間の上限。重い正規表現はここで打ち切られ、サーバーは止まらない |
| `CRUNCH_USAGE_AUTO` | なし（ON） | `off` で、サーバーが30分ごとに USAGE を読んで記録するのを止める（ページを開いている間だけ記録する）。ほかの値なら ON。どちらでも OPTIONS → DATA のスイッチは固定になる |
| `CRUNCH_SETUP` | なし | `on` で、初回セットアップ（SETUP）をいつも自動で開く。`off` で、自動では開かない（OPTIONS の SETUP からは開ける） |
| `CRUNCH_CLAUDE_BIN` / `CRUNCH_CODEX_BIN` / `CRUNCH_GROK_BIN` / `CRUNCH_GEMINI_BIN` | PATH から探す | Claude Code / Codex / Grok Build / Gemini CLI の実行ファイル。`.js` / `.mjs` を指すと node で動かす（テストの偽 CLI 用） |

モデルとプロバイダは画面の **⚙ OPTIONS → MODELS** で設定する（`~/.crunch-code/config.json` に保存）。環境変数で指定した値はそちらが優先され、画面では変更できない（ロック表示）。

開発用の URL パラメータ（デモ・録画の再生・画面を開いた状態での起動）は [docs/development.md](../development.md)。
