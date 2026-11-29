<p align="center"><img src="web/assets/branding/logo/crunch-logo.png" alt="Crunch Code" width="600"></p>
<p align="center"><b>CODE · COMBO · CRUNCH</b> — AI開発を、遊びに変える。</p>

# Crunch Code

**code · combo · crunch** — AI開発を「遊び」にするエージェントハーネス。開発しまくる（crunch する）ほど **Cr**（クレジット）が貯まる。旧名は ADHD Herness。

打鍵はコンボになり、送信は壁を砕くドリルになり、AIの思考は星座になり、ツール呼び出しはカードになる。
待ち時間を「待ち」にしないこと、手を動かすほど気持ちいいことを最優先に設計している。

機能面は [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）を参考にしている。

## 起動

```sh
npm start            # http://127.0.0.1:3939 をブラウザで開く（依存パッケージなし / Node 16.17+）
npm run tailnet      # スマホ・タブレットからも開く（Tailscale。URL と QR コードを出す）
```

### スマホから使う（Tailscale）

`npm run tailnet` で、Tailscale につながっている自分の端末から開けるようになる。インターネットには出さない（`tailscale funnel` は使わない）。

- Tailscale の管理画面で **MagicDNS** と **HTTPS Certificates** が有効なら: サーバーは `127.0.0.1` のまま、`tailscale serve` が `https://<この機械>.<tailnet>.ts.net/` をつなぐ。HTTPS なので、スマホでもマイク（音声入力）が使える。
- 無効なら: サーバーがこの機械の Tailscale のアドレス（`http://100.x.y.z:3939`）だけで待つ（LAN には出さない）。
- 出てきた QR コードをスマホのカメラで読むと開く。iPhone は共有ボタン →「ホーム画面に追加」で、アプリのように全画面で開ける（アイコンは公式の C と螺旋。`node scripts/app-icons.mjs <キャラ>` でキャラの顔に変えられ、`--brand` で公式に戻る）。ロゴ・アイコン・色の決まりは [docs/brand-guidelines.md](docs/brand-guidelines.md)、ファイルは `web/assets/branding/`。
- `Ctrl`+`C` で、サーバーと、このとき足した `tailscale serve` を一緒に止める。ほかの用途の `tailscale serve` があれば、上書きせずに止まる。
- アプリ自体にログインはない。tailnet に入っている端末からは誰でも操作できるので、tailnet を人と共有しているときは気をつける。
- スマホでは:
  - どの画面も横にずれない（長い行は折り返し、コードは中だけ横に動く）。入りきらないラベル（セッション名・状態・モデル名など）は、ゆっくり横に流れて最後まで見せる（動きを減らす設定のときは流さない）。
  - 入力欄は 16px（iOS が入力のたびに画面を拡大しないように）。ダブルタップでの拡大は止めてある（アリーナを連打しても拡大しない）。ピンチでの拡大はできる。
  - アリーナは右のページ。指示を送ると LOG の右端に「ARENA ▶」が出る（タップかスワイプで移動）。アリーナで見ていて終わると、左端に「◀ 結果」が出る。OPTIONS → VISUAL の「スマホ: 送信したらアリーナへ」をオンにすると、送ったら自動でアリーナへ移り、終わったら LOG に戻る。

### スマホに通知（Web Push）

OPTIONS → ALERTS →「スマホに通知」で、BOSS（承認待ち）・PARTY の編成待ち・完了・失敗を、その端末に通知する。通知をタップすると、そのセッションが開く。

- iPhone・iPad は、ホーム画面に追加したアプリの中からオンにする（iOS 16.4 以降。Safari のタブからはオンにできない）。HTTPS が要るので `npm run tailnet` で開く。
- アプリを開いて見ている端末には送らない（見ている間は、その端末から「見ている」と伝えている）。
- 通知は Apple・Google などの配信サーバーを通る。中身は端末の鍵で暗号化してから送る（Web Push の標準: VAPID と aes128gcm）。送り先は既知の配信サーバーだけ。
- 送り主の連絡先（VAPID の sub）は既定で `mailto:noreply@example.com`。変えるときは `CRUNCH_PUSH_CONTACT`。鍵と端末の一覧はデータフォルダの `push.json`。

| 環境変数 | 既定値 | 説明 |
|---|---|---|
| `DEEPSEEK_API_KEY` / `CRUNCH_API_KEY` | なし | DeepSeek のキー（OPTIONS → MODELS で入れてもよい）。どのモデルも使えなければモックエージェント |
| `CRUNCH_BASE_URL` | なし | DeepSeek 以外の OpenAI 互換エンドポイントを指定すると、ロックされた `env` プロバイダになる |
| `CRUNCH_MODEL` | なし | 既定モデルを固定する（`CRUNCH_BASE_URL` があれば `env/<名前>`、なければ `deepseek/<名前>`） |
| `CRUNCH_WORKSPACE` | カレントディレクトリ | 起動フォルダ。新しいセッションの作業フォルダの初期値 |
| `CRUNCH_VISION` | なし | `1` で `env` プロバイダのモデルを画像対応にする（他のモデルは OPTIONS → MODELS の 🖼 で設定） |
| `CRUNCH_AUTO_APPROVE` | なし | `1` で承認を省略（高危険コマンドは省略しない。自分専用の使い捨て環境以外では非推奨） |
| `PORT` | `3939` | |
| `CRUNCH_DATA_DIR` | `~/.crunch-code` | セッションと設定ファイルの保存先。旧名の `~/.adhd-herness` があれば、最初の起動でここへ引っ越す（RAID の worktree が残っているときは引っ越さない） |
| `CRUNCH_ALLOWED_HOSTS` | なし | `127.0.0.1` / `localhost` 以外の Host で開くときに許可するホスト（カンマ区切り） |
| `CRUNCH_TAILNET_USERS` | この PC の Tailscale の持ち主 | Tailscale 経由で入れるアカウント（カンマ区切り）。ほかのアカウントの端末は 403 |
| `CRUNCH_FIRST_BYTE_TIMEOUT` / `CRUNCH_STREAM_IDLE_TIMEOUT` | 180 / 90（秒） | モデルの返事が始まるまで・返事の途中で止まったときに、ターンを止めるまでの時間（遅いローカルモデル向けに延ばせる） |
| `CRUNCH_GREP_TIMEOUT` | 10（秒） | AI の grep 検索の時間の上限。重い正規表現はここで打ち切られ、サーバーは止まらない |
| `CRUNCH_CLAUDE_BIN` / `CRUNCH_CODEX_BIN` / `CRUNCH_GROK_BIN` / `CRUNCH_GEMINI_BIN` | PATH から探す | Claude Code / Codex / Grok Build / Gemini CLI の実行ファイル。`.js` / `.mjs` を指すと node で動かす（テストの偽 CLI 用） |

旧名の `ADHD_*`（`ADHD_DATA_DIR` など）もそのまま使える。両方あるときは `CRUNCH_*` が優先。

モデルとプロバイダは画面の **⚙ OPTIONS → MODELS** で設定する（`~/.crunch-code/config.json` に保存）。環境変数で指定した値はそちらが優先され、画面では変更できない（ロック表示）。

開発用のURLパラメータ:

- `?demo`: 自動で打鍵して送信するデモ
- `?replay`: `web/dev/replay.json` に記録したイベント列を元のタイミングで再生する（`?replay=2` で2倍速）。サーバー側のモデルなしで演出を調整できる
- `?switcher` / `?options=models` / `?newsession` / `?modelmenu` / `?folderbrowser`: それぞれの画面を開いた状態で起動する
- `#<セッションID>`: そのセッションを開く（表示中のセッションは常に URL に反映される）

## 遊び方

| 操作 | 効果 |
|---|---|
| 文字を打つ | **COMBO +1**（クリティカルで +5）。キャレットから火花。打鍵音は**無限音階（シェパードトーン）**で半音ずつ上がり続け、コンボが育つと5度・3度・7度が重なる。Backspace では下がる |
| `Enter` | 行を確定: **獲得 = COMBO × 倍率**。続けて **倍率 += COMBO × レート**、次の行はこの倍率で計算 |
| 手を止める | チェーンウィンドウを過ぎると倍率が x1 へ徐々に戻る（COMBOは消えない。考える時間を罰しないため） |
| 貼り付け | PASTE BOMB（√文字数 × 2 のボーナス） |
| `Ctrl`+`Enter` | 送信。下書きの合計スコアがそのままドリルの **POWER** になる |
| AI作業中にARENAをクリック | フェーズごとのミニゲームで Cr を稼ぐ |
| `Esc` | ターンを中断 |

IME（日本語入力）対応: 変換中のキー入力も打鍵としてカウントし、変換確定の Enter では行を確定しない。

### 新しいセッション: 作業フォルダとモデルを選ぶ（dsh と同じ流れ）

`Alt`+`N` か `＋` で **NEW SESSION** を開き、作業フォルダとモデルを選んで START する。

- **作業フォルダ**: 登録済みのフォルダから選ぶ。`＋ フォルダを追加…` を押すとフォルダブラウザが開く（ドライブ・ホームへのジャンプ、パスの直接入力、git リポジトリの印）。ドライブ直下やホームを選ぶと、範囲が広すぎると警告する。
  - 決まり方: セッションのフォルダは、最初のターンを送った時点で固定される（dsh と同じ）。別のフォルダで作業するときは新しいセッションにする。
  - 範囲: ツールはそのフォルダの外を読み書きしない。
- **モデル**: プロバイダごとにまとめて表示する。🖼 は画像入力、◎ は思考の強さ（off / low / medium / high）を選べる印。キー未設定のモデルは選べない。
- **素早く始める**: `Enter` で前回と同じフォルダ・モデルのまま開始できる（`Alt`+`N` → `Enter`）。今のセッションがまだ空なら、新しいタブは作らず、そのセッションの設定を変える。
- **入力欄の下のチップ**: `📁 フォルダ ⎇ ブランチ` と `🤖 モデル ▾` が並ぶ。モデルはクリックか `Alt`+`M` でいつでも持ち替えられ、次のターンから使う。選んだモデルは新しいセッションの既定にもなる（dsh と同じ）。
- **チップのメニュー**（⚔ PARTY・🛡 許可・🤖 モデル・📁 フォルダ）: 押したチップのすぐ上に開き、開いている間はチップが光る。`↑`/`↓` で選んで `Enter`、`Esc` で閉じてチップに戻る。選んだあとは入力欄に戻るので、そのまま打ち続けられる。一度に開くメニューは1つだけ。
- **📁 チップ**: 最初のメッセージを送る前はフォルダ選びが開く。送ったあと（最初のターンの実行中も）は、パスと「別のフォルダで新しいセッション」「パスをコピー」が出る。
- **ターンの記録**: ターンごとに、答えたモデルを記録してログに出す。
- **送れない理由があるとき**: フォルダが消えている、あるいはモデルにキーがない場合は、送信前に止めて、選び直す画面を出す（下書きは消えない）。

### OPTIONS → MODELS（dsh の Settings → Models 相当）

- **プロバイダのカード**: プロバイダをカードで並べる。DeepSeek（`deepseek-chat` / `deepseek-reasoner`）とモックは組み込み。
- **プロバイダの追加**: OpenAI / OpenRouter / Ollama（ローカル、キー不要）をワンクリックで追加できる。**カスタム API（OpenAI 互換）** では、Provider ID・表示名・Base URL・API キー・モデルを設定する。
- **モデル一覧の取得**: `🔍 利用可能なモデルを取得` を押すと、エンドポイントの `GET /models` を呼び、モデルを選んで追加できる。取得できない場合は id を手で入力しても使える。
- **モデルごとの設定**: 表示名・🖼 画像入力・◎ 思考の強さ。思考の強さは `reasoning_effort` として送る（off は何も送らない）。
- **API キー**: 書き込み専用で、保存後に画面へ戻るのは末尾4桁だけ。
- **既定値**: 新しいセッションの既定モデル、最大ステップ数もここで設定する。

**OPTIONS → FOLDERS**: 登録した作業フォルダの一覧。追加や、一覧から外すことができる（フォルダ自体は消えない）。

### 連携ハーネス: Claude Code / Codex / Grok Build / Gemini CLI を外から動かす（orca を参考）

この PC に入っている **Claude Code**・**Codex**・**Grok Build**・**Gemini CLI** を、Crunch Code のセッションからそのまま動かす。ツールの実行（ファイルを読む・書く・コマンド）は各ハーネスが自分で行い、Crunch Code は画面・演出・承認を受け持つ。

- **モデルの選び方**: OPTIONS → MODELS の「連携ハーネス」にログイン状態とモデル一覧が出る。モデルメニュー（入力欄の下・NEW SESSION）には `Claude Code` / `Codex` のグループで、そのハーネスで今使えるモデルが並ぶ。選ぶとそのセッションはハーネスで動き、入力欄の下のチップが `🤖 Claude Code · Opus 5.5` のようになる。
- **承認**: 編集・コマンドなど許可が要る操作は、ハーネスからの問い合わせを **BOSS ENCOUNTER** にする。許可しない限り実行されない。「常に許可」はそのセッションの中だけ。
  - Claude Code: パーミッションモード `default`（編集とコマンドで聞く）。問い合わせは `can_use_tool` で届く。
  - Codex: サンドボックス `read-only` と承認ポリシー `on-request`。ファイルの変更と、書き込みやネットが要るコマンドで聞く。
  - Grok Build / Gemini CLI: ACP の `session/request_permission` で届く。こちらはファイルやターミナルを貸さないので、エージェントは自分のツールで作業し、許可が要るものは全部問い合わせになる。
  - 全部許可するモード（`--dangerously-skip-permissions`・`--yolo`・`--always-approve` など）は使わない。
- **会話の続き**: ハーネスは自分で会話を持つ。Crunch Code はハーネスのセッション ID（Claude Code の session_id、Codex の thread id）を覚え、次のターンで再開する（`--resume` / `thread/resume`）。
- **返答のルール**: ADHD 向けの書き方と返答の言語（OPTIONS → LANGUAGE）を、ハーネスの system prompt の後ろに足す（Claude Code は `--append-system-prompt`、Codex は `developerInstructions`）。足している文は 📜 GRIMOIRE で見られる。ハーネスは自分の指示ファイル（CLAUDE.md / AGENTS.md）を自分で読むので、Crunch Code の AGENTS.md の reminder は送らない。
- **ログイン**: カードのボタンで、ハーネス自身のログインコマンドを新しいターミナルで開く（`claude auth login --claudeai` / `--console`、`codex login` / `--device-auth`）。ログインが済むとカードが自動で更新される。ログアウトもカードから。メールアドレスなどのアカウント情報は画面に出さず、サインイン方法とプランだけを出す。
- **しくみ**（どちらもターンごとに1プロセス）:
  - Claude Code: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode default`。Claude Agent SDK と同じ制御プロトコル（`initialize` でモデル一覧、`can_use_tool` で承認、`interrupt` で中断）。
  - Codex: `codex app-server`（JSON-RPC。`model/list`・`account/read`・`thread/start`・`turn/start`・`item/*/requestApproval`・`turn/interrupt`）。
  - Grok Build / Gemini CLI: **ACP**（Agent Client Protocol。JSON-RPC 2.0）。1つの仕組み（`server/harness/acp.js`）で両方を動かす。`initialize` → `session/new`（続きは `session/load`）→ `session/prompt`。返事・考え・ツールは `session/update` で届き、STOP は `session/cancel`。ACP に対応したほかの CLI も、同じ仕組みで足せる。
    - Grok Build: `grok agent stdio`。ログインは `grok login`（ブラウザ / `--device-auth`）か `XAI_API_KEY`。状態の確認では、保存済みのログインで黙ってサインインできるかを試す。モデル一覧は `grok models`。
    - Gemini CLI: `gemini --experimental-acp`（モデルは `-m`。一覧は auto / pro / flash / flash-lite）。ログインは Google アカウント（初回に gemini を開くと聞かれる）か `GEMINI_API_KEY`。状態の確認ではブラウザが開かないよう、保存済みのログインとキーがあるかだけを見る。Node.js 20 以上が必要。
- **画像の生成**: Codex と Grok Build は組み込みの画像生成（`image_gen`）を持つ（Grok はログイン＋ SuperGrok か X Premium+ が必要）。Gemini CLI は組み込みではなく、nanobanana 拡張（Gemini API キーが必要）で生成する。作った画像は LOG に出る。

### AI が読むもの: system prompt・AGENTS.md・環境（dsh の system-prompt / agent-instructions 相当）

会話以外に AI へ渡すものは4つ。中身は **📜 GRIMOIRE** でいつでも見られる。開き方は、入力欄の下の `📜 AGENTS ×N`、`Alt`+`I`、ログの 📜 行、QUEST LOG の PREFILL 行。上のブロック列は、prefill の壁と同じ色と並び。

| 中身 | 送り方 |
|---|---|
| **SYSTEM** | 人格、作業のルール、作業フォルダ、OS、`run_command` の実際のシェルを伝える。Windows では cmd.exe なので、Unix コマンドではなく dir / type / findstr か `powershell -Command` を使うよう書いてある。返答は **ADHD の人が疲れない書き方**にするよう明記している（結論を先に、短い文、ふだんの言葉、AI っぽい言い回しを避ける、前置きやまとめの繰り返しをしない、選択肢は1つに絞って勧める）。返答の言語も、OPTIONS → LANGUAGE の設定どおりに書く。セッションの間は固定で、毎ターン先頭に付く。プロバイダのプレフィックスキャッシュが効き続けるよう、日付のように変わる情報は入れない |
| **TOOLS** | API の `tools` パラメータ。🔒 は承認が必要 |
| **AGENTS.md** | 全体用の `~/.crunch-code/AGENTS.md`（OPTIONS → AGENTS.md で編集）を読み、続けてリポジトリのルートから作業フォルダまでの各フォルダの `AGENTS.md`（なければ `CLAUDE.md`）を読む。後に読んだものほど優先。上限は全体用・プロジェクト用それぞれ 64KB で、はみ出した分は切り詰め、何を切ったかを書き添える |
| **ENV** | 日付・タイムゾーン・git ブランチ |

- **送るタイミング**: AGENTS.md と ENV は、`<system-reminder>` で包んだ user メッセージとしてプロンプトの直前に履歴へ足す。足すのは初回と、内容が変わったときだけ。
- **キャッシュ**: 過去の分は書き換えないので、キャッシュ済みの先頭部分はそのまま使われる。AGENTS.md を編集すると、次のターンで「更新」として送り直す。
- **API への整形**: 送るときは、続けて並んだ user メッセージを1つにまとめる（deepseek-reasoner など、user が2連続するのを断るエンドポイントがあるため）。
- **演出**: 読み込んだターンでは、ログに `📜 指示書を装備 ×3` と出て、QUEST LOG にも行が出て、巻物の音が鳴る。prefill の壁には黄色い **CONTEXT** ブロックが加わる。

### セッション（herdr を参考にした設計）

セッションはサーバー上で動く。タブを切り替えても、ブラウザを閉じても、裏のセッションは作業を続ける（承認待ちになったら、答えるまで待つ）。会話はセッションごとに `~/.crunch-code/sessions/` に保存する。各セッションは自分の作業フォルダとモデルを持つ。

**1. 何のセッションか**
- **タイトル**: 最初の依頼の1行目から自動で付ける。ダブルクリックか `F2` で変えられる。
- **シジル**: 依頼の内容から自動で選ぶ（🐛 バグ / 🧪 テスト / 🔍 調査 / 🎨 UI / 📜 文書 / 🔨 実装 など）。
- **色**: セッションごとに黄金角で振るので、隣り合うタブが同じ色にならない。表示中のセッションの色は LOG パネルの縁と見出しにも出る。切り替え音の高さもセッションの色で決まる。
- **フォルダ**: 複数のフォルダのセッションを開いているときは、タブに `📁フォルダ名` を出す。ツールチップと SESSION SELECT には、フォルダ・ブランチ・モデルを常に出す。
- **番号**: 1〜9 はタブの並び順で固定。開いた順に並び、活動があっても並び替えない（Alt+番号の手癖を壊さないため）。

**2. 行き来が楽**

| キー | 動作 |
|---|---|
| `Alt`+`1〜9` | N 番目のタブへ |
| `Alt`+`J` | 注意が必要なセッションへ（☠ 承認待ち → ⚠ エラー → 🎁 完了 の順、古いものから） |
| `Alt`+`[` / `Alt`+`]` | 前 / 次のタブ |
| `Alt`+`N` | 新しいセッション（フォルダとモデルを選ぶ） |
| `Alt`+`M` | モデルを持ち替える |
| `Alt`+`P` | 許可モード（読むだけ / 毎回聞く / 編集は自動 / フルアクセス） |
| `Alt`+`I` | 📜 GRIMOIRE（AI に渡す system prompt・AGENTS.md・環境・ツール） |
| `Alt`+`W` / 中クリック | タブを閉じる（アーカイブ。実行中は閉じられない） |
| `Ctrl`+`K` | **SESSION SELECT**: 全セッションを「NEEDS YOU / LOOT / WORKING / IDLE / ARCHIVED」に分けて一覧・検索。アーカイブの復元と削除もここ |

**3. どういう状態か**: 状態はシジルやタイトルとは別のチャンネル（記号・色・動き）で出す。

| 状態 | 表示 | 意味 |
|---|---|---|
| ☠ 承認待ち | 赤く点滅、髑髏が揺れる | BOSS ENCOUNTER があなたを待っている（最優先） |
| ⚠ エラー | オレンジ | 見ていない間に失敗した |
| 🎁 完了 | 水色、宝箱が弾む | 見ていない間に終わった。開くと **LOOT COLLECTED**：裏で稼いだ分の Cr を回収（ライブで見た場合の6割） |
| 作業中 | 黄色のスピナー、タブの下を光が走る | 今のフェーズを1行で表示（⛏ PREFILL / ◎ THINKING / ✎ WRITING / ✦ ツール名 / ⚑ RAID 3/6）と経過時間 |
| ○ 待機中 | 中抜きの丸 | 結果を見た（最後の回答の1行目を表示） |

- 「完了」は herdr と同じく**注意の状態**。見たら「待機中」に戻る。
- 見ていないセッションの状態が変わると、トースト（クリックで移動）・状態ごとに違う通知音・タブの揺れで知らせる。ヘッダー右の `☠1 🎁2` を押しても移動できる。
- ブラウザのタブ名とアイコンにも件数が出る。ブラウザが裏にあるときは、デスクトップ通知も出せる（OPTIONS → ALERTS で有効化）。
- 実行中のセッションに途中から入ると、それまでの経過はログに静かに書き込む。進行中の RAID・ツール・承認待ちは ARENA が引き継ぐ。
- サーバーが途中で止まると、セッションは「中断」のエラーとして戻る（途中までのログは残る。ターンの再開はしない）。

### OPTIONS（⚙ / `Ctrl`+`,`）

ゲームのポーズメニュー風に、設定を1か所にまとめた。音や見た目の変更はすぐ反映される。MODELS のプロバイダはカードごとに、AGENTS.md は 💾 保存で反映される。

| 項目 | 内容 |
|---|---|
| LANGUAGE | 画面の言語: 自動（ブラウザの言語）/ 日本語 / English。変えるとページを再読み込みする（実行中のターンはサーバーで続く）。**AI の返答の言語**: 表示言語と同じ（既定）/ 書いた言語に合わせる / 主要20言語から選ぶ。system prompt に書いて伝える |
| SOUND | 音量、ミュート、レイド BGM、打鍵音 |
| VISUAL | 演出の強さ（FULL / LITE / CALM）、画面の揺れ、強いフラッシュを抑える（光に敏感な人向け） |
| ALERTS | 裏のセッションの知らせ方: トースト、通知音（試聴つき）、OS 通知、タブ名の件数 |
| MODELS | プロバイダとモデル（上記）、既定モデル、最大ステップ数 |
| AGENTS.md | 全セッション共通の指示（`~/.crunch-code/AGENTS.md`）を書く。64KB まで。`Ctrl`+`S` で保存し、空にするとファイルを消す |
| FOLDERS | 登録済みの作業フォルダ |
| SAFETY | このセッションで「常に許可」したツールの取り消し、承認が必要なツールと危険コマンドのルール、自動承認の状態 |
| INPUT | 音声認識の言語 |
| KEYS | ショートカット一覧 |
| DATA | セッションの保存先、今のセッションを Markdown で書き出す |

### 画面の言語（日本語 / English）

- **決め方**: 最初はブラウザの言語に合わせる（日本語なら日本語、それ以外は英語）。OPTIONS → LANGUAGE でいつでも変えられる。
- **画面の文字**: `web/js/locales/*.js` に日本語と英語を並べて持ち、`t('キー')` で表示する。言語を足すときは、各ファイルに辞書を1つ足す。
- **サーバーからの文字**: ブラウザはリクエストごとに `X-Crunch-Lang` ヘッダーで言語を伝え、エラーはその言語で返る。中断・失敗のまとめや、画像を送れなかったという通知は、キーで届いてブラウザ側で訳す。
- **AI の返答の言語**: OPTIONS → LANGUAGE で選び、system prompt の「# Reply language」に書く。サーバーの `config.json` に保存する。
  - **表示言語と同じ**（既定）: 画面が日本語なら日本語で返す。コードやログだけを貼っても、その言語で返す。
  - **書いた言語に合わせる**: ユーザーが書いた言語で返す。コードだけ・画像だけなど言語が分からないときは、表示言語で返す。
  - **言語を指定**: 日本語・英語・中国語（簡体字・繁体字）・韓国語・スペイン語・フランス語・ドイツ語など20言語から選ぶ。会話の中で別の言語を頼まれたときだけ切り替える。
  - モックエージェントは日本語と英語の台本しか持たないので、指定が日本語なら日本語、それ以外は英語で答える。「書いた言語に合わせる」では、日本語を含まないプロンプトに英語で答える。
- **チェック**: `npm run i18n` で、日本語と英語のキーがそろっていること、使っているキーがあること、画面のコードに日本語が残っていないことを確かめる（`npm test` にも入っている）。

### 入力: ファイル・画像・音声

| 入力 | 方法 | 送られ方 |
|---|---|---|
| ファイル | 📎 FILE、入力欄へのドロップ、貼り付け | テキストファイル（1件400KBまで）を `<attachment name="…">` ブロックとしてプロンプトに埋め込む。バイナリは断る |
| 画像 | 同上（スクリーンショットの貼り付けも可） | 長辺1600pxに縮小し、OpenAI 互換の `image_url` として送る。画像に対応していないモデル（OPTIONS → MODELS の 🖼 が OFF）ではテキストの注記に置き換え、その旨を通知する |
| 音声 | 🎙 VOICE または `Alt+V` | ブラウザの Web Speech API で文字起こしする。話している途中の文字を吹き出しに出し、確定したフレーズは1行として COMBO に加算して確定する。マイクの音量で ARENA の宝石が反応する |

- 添付は最大8件。送信時に1件あたり +40 POWER の ITEM BONUS が付く。PREFILL には `ATTACH` の壁が立つ。
- **音声認識の処理先**: Chrome / Edge の Web Speech API は、ブラウザ提供のクラウドサービスで処理される。

### キャラ作り（GUILD → CHARACTERS）

カットイン・入力欄の横の顔・アリーナのヒーローに出るキャラ（マスコット）を選べる。最初から入っているのは夜汐くじら。自分のキャラも、AI（Codex・Grok Build・Gemini CLI）に描かせて足せる。

- 「＋ 新しいキャラ」でキャラ作り専用のセッションができ、LOG の上の工房で「設定 → 試し描き → 本番 → 確認 → 完成」と進める。描いた絵は LOG に流れ、アリーナでは1枚＝1人の RAID として進む。
- 描き比べ: 描ける AI が2つあれば、試し描きを1枚ずつ描かせて並べ、気に入った方で本番を描く。
- AI にさせるのは絵を描くことと読むことだけ（書き込みはそのキャラのフォルダの中だけ）。
- だれが、どのキャラで戦う: RAID のヒーローを、会社ごと・モデルごとに別のキャラで描ける（例: Claude Code はくじら、Codex は自作キャラ）。
- 1つのファイルで渡す: 「書き出す」でキャラを `.crunch-character.json` にして、ほかの人は「ファイルから読み込む」で足せる（使うだけ／描き直しもできる、の2種類）。
- しくみ・コマンドでの作り方・決まりごとは [docs/character-sprites.md](docs/character-sprites.md)。

### LOG に出る画像

AI が画像を作ったり読んだりすると、LOG にその画像の小さな絵が出る。クリックで大きく表示する。大きく表示した画像は、スマホならピンチかダブルタップ、PC ならクリックかホイールで拡大できる（ドット絵は拡大してもぼやけない。拡大中はドラッグで動かす）。外をタップ・クリックするか、✕ か Esc で閉じる。

| 出るとき | 例 |
|---|---|
| ツールが画像ファイルを書いた・読んだ | `write_file`・Claude Code の `Write` / `Read`、Codex の `apply_patch` の対象が png など |
| Codex・Grok が画像を生成した | 画像生成（`image_gen` のカードとして出る）。Gemini の nanobanana は作業フォルダの `nanobanana-output/` に書くので、それも出る |
| 返答が画像を指した | `![説明](art/x.png)` や `art/x.png`（バッククォートで囲んだパス） |

- 対応する形式: png / jpg / gif / webp / bmp / avif。SVG は出さない（直接開くとスクリプトが動くおそれがあるため）。
- **読むのはそのセッションのフォルダの中だけ**: 作業フォルダ、RAID の worktree、Codex と Grok が生成画像を保存するフォルダ（`~/.codex/generated_images`・`~/.grok/sessions`）。サーバーの `/api/sessions/<id>/file` が、リンクをたどった先まで確かめてから返す。それ以外の場所と、ネット上の画像は読まない（返答に仕込んだ画像の URL で情報を外に送られないようにするため）。
- 同じ画像は1回の返答で1回だけ出す。読めなかった画像（消えた・場所が外・画像でない）は何も出さない。

### 許可モード（dsh の Permissions 相当）

入力欄の下の 🛡 チップ（`Alt`+`P`）と NEW SESSION で、AI が聞かずにやっていい範囲をセッションごとに選ぶ。

| モード | 動き |
|---|---|
| 👁 読むだけ | 書き込みとコマンドは自動で断る（**AUTO-DODGE**）。Claude Code は plan モードで動く |
| 🛡 毎回聞く（既定） | 書き込みとコマンドは毎回 BOSS ENCOUNTER で聞く |
| ✎ 編集は自動 | ファイルの編集は自動で通す。コマンドは聞く |
| ⚡ フルアクセス | 全部自動で通す。ボスは一瞬だけ現れて自動でパリィされる（**AUTO-PARRY**）。高危険コマンドも止まらない |

- **すぐ効く**: モードは問い合わせが来た時点で読む。ボスが待っている最中にフルアクセスへ切り替えると、その場で進む。
- **既定**: フルアクセスは新しいセッションの既定にならない（毎回わざわざ選ぶ）。フルアクセスのセッションは、チップが赤く光り、タブにも ⚡ が付く。既定は OPTIONS → SAFETY でも変えられる。
- **AI への伝え方**: 自前のエージェントでは、モードを system prompt に書く（読むだけなら「試さずに提案だけ」など）。
- **連携ハーネス**: Claude Code・Codex の問い合わせにも同じモードが効く。

### 承認: BOSS ENCOUNTER

`write_file`（作成・上書き）、`edit_file`（一意な文字列の置換）、`run_command`（ワークスペースでシェルコマンドを実行）は、毎回ユーザーの承認が必要。

- **ボス**: ツールごとにボスが現れる（FILE GOLEM / PATCH HYDRA / SHELL DRAGON）。ダイアログには対象、差分やコマンド、危険度を表示する。
- **操作**: `Enter`＝⚔ PARRY（許可）、`Shift+Enter`＝ALWAYS（このセッションでは、このツールを常に許可。サーバーを再起動するまで）、`Esc`＝DODGE（拒否）。ボタンでも操作できる。
- **安全のための設計**:
  - 出現直後の0.45秒は入力を受け付けない（打鍵中の Enter が誤って許可にならないように）
  - 入力欄にフォーカスがあるときの Enter は普通の改行のまま。承認は入力欄の外で押したときだけ効く
  - `rm -rf`、`git push --force`、`git reset --hard` などの高危険コマンドは、Enter かボタンを0.9秒長押ししないと許可できず、ALWAYS も出さない
  - 高危険コマンドは、前に ALWAYS を押したツールでも毎回聞く（サーバー側でも止める）。通すのはフルアクセスのときだけ
  - ファイルのツールは、作業フォルダの中にあるシンボリックリンクやジャンクションをたどって外に出ない（リンク先の本当の場所で確かめる）。`grep` はリンクの中に入らない
  - AI が実行するコマンドには、API キー・トークン・パスワードらしい環境変数を渡さない（名前に `API_KEY`、`TOKEN`、`SECRET`、`PASSWORD` などを含むもの）。Claude Code・Codex・Grok Build・Gemini CLI には、それぞれ自分のログイン用の変数（`ANTHROPIC_*`・`CLAUDE_*` / `OPENAI_*`・`CODEX_*` / `XAI_*`・`GROK_*` / `GEMINI_*`・`GOOGLE_*`）だけ残す
  - 時間制限もチャージゲージもない。ボスはいつまでも待つ
  - 許可と拒否の演出は同じ大きさにして、「はい」を押したくなる誘導をしない
  - ターンを中断（STOP / `Esc`）すると、承認待ちは拒否として扱う。ブラウザを閉じても承認待ちは残り、次に開いたときに答えられる
- **実行の順番**: 承認が必要なツールは1つずつ順番に実行する（読み取り専用のツールだけのときは並列）。
- **モック**: `run_command` と `edit_file` の承認を体験できる。ただし実際のファイルやコマンドには一切触れない。

### オーケストレーター: PARTY / RAID（orca を参考）

指示を1つ出すと、複数の AI が手分けして進める。入力欄の下の `⚔ PARTY` で切り替える（`Alt`+`O`）。NEW SESSION でも選べる。

- **流れ**: 指示 → 計画（タスクに分ける）→ PARTY SELECT（だれがやるか）→ RAID（並列に実行）→ レビュー → マージ。全部で1ターン。
- **タスクの種類**: research 🔍・design 📐・implement 🔨・ui 🎨・refactor 🧹・debug 🐛・test 🧪・docs 📜・review 👁。ファイルを書く種類と、読むだけの種類がある。GUILD で自分の種類も足せる。
- **権限レベル**:

| レベル | だれが決める |
|---|---|
| Ⅰ AUTO | 計画も割り当ても自動。すぐ始まる |
| Ⅱ DRAFT | 計画は自動。PARTY SELECT で、モデルをスロットに入れる |
| Ⅲ MANUAL | タスクもモデルも自分で選ぶ。空の説明は計画役が書く |

- **ワーカー**: 準備できているモデルなら、どれでも使える（自前のループ・モック・Claude Code・Codex）。RAID のカードのタスクを押すと、そのワーカーのログが見られる。
- **書くタスクは git worktree で**: 書くタスクは、それぞれ自分の worktree とブランチで動く。場所は `~/.crunch-code/worktrees/<run>/<task>`、ブランチは `crunch-code/<run>/<task>`。git でないフォルダでは、書くタスクを1つずつ順番に動かす。
- **承認**: ワーカーの書き込みとコマンドも BOSS ENCOUNTER になる。ダイアログに、どのワーカーかが出る。
  - 許可モードは、問い合わせが来るたびに読む。
  - 読むだけの種類のタスクは、いつも「読むだけ」で動く。
  - プロファイルはモードを狭められるが、広げられない。
  - 計画役とレビュー役の書き込みは、いつも自動で断る（AUTO DODGE）。
- **時間切れ**: タスクの制限時間は、ボスが待っている間は止まる。
- **やり直し**: 失敗したタスクは、方針の次の候補でもう一度やる。回数の上限は設定で決める。失敗したタスクの後に続くタスクは止まる（blocked）。
- **レビュー**: レビュー役が各タスクを判定する（成功・点数・理由）。この判定が能力値になる。
- **マージ**:
  1. 成功したブランチを、まず非公開の `int` worktree でまとめる。
  2. 衝突したら、統合役のワーカーが解く。解けなければ、そのタスクを外す。
  3. RAID が触ったファイルに、コミットしていない変更があれば、そこで止める（blocked-dirty）。勝手に stash はしない。
  4. **MERGE TITAN**（`merge_worktree` のボス）を1回だけ出す。読むだけ → 拒否、毎回聞く → ボス、編集は自動・フルアクセス → 自動。「常に許可」は出ない。
  5. フォルダへ `--no-ff` で1回だけマージする。
- **後片付け**: worktree は消す。マージしたブランチも消す。失敗したブランチでコミットのあるものは残す（設定で変えられる）。消すのは、自分で作って記録したブランチだけ。
- **STOP**: 全部止める。待っているボスは拒否する。途中の変更は WIP コミットにしてブランチに残し、worktree は消す。
- **再起動**: サーバーが途中で止まったら、次の起動で worktree を片付けて、RAID を「中断」にする。
- **能力値（GUILD → HEROES）**: モデル × タスクの種類ごとに成功を数える。rate = (成功+1)/(回数+2)。S（.85 以上で5回以上）・A（.70）・B（.55）・C（.40）・D・?（未経験）。Lv は成功の合計。
- **方針（GUILD → POLICY）**: 候補は、優先プロファイル → 得意なプロファイル → 既定のワーカー → 準備できている全モデルの順。成功率に、未経験のモデルを試す分（1回の RAID で決めた数まで）と、得意・優先のボーナスを足して選ぶ。選び方は `best` / `fixed` / `round-robin`。
- **ベンチ（GUILD → POLICY / HEROES の 🪑）**: ベンチに入れたモデルは、自動では選ばない（Ⅰ の割り当て、Ⅱ のおすすめ、やり直し）。PARTY SELECT で手でドラッグすれば使える。1つずつ（`claude-code/opus`）か、プロバイダごと（`codex/*`）。Ⅰ で候補が全員ベンチなら、既定のワーカーを使う（そのモデルもベンチなら、そのタスクは失敗にする）。
- **ワークフロー**: フェーズ → タスクの形で、決まった手順を保存できる。`{{objective}}` に指示が入る。プロジェクトの `.crunch-code/workflows/*.json` も読む（読むだけ。旧名の `.adhd-herness/workflows/` も読む）。
- **保存先**: `~/.crunch-code/orchestrator/`（config・profiles・policy・catalog・state・workflows、`runs/<run>/run.json` と `workers/*.json`）と `~/.crunch-code/stats.json`。
- **API**:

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

- **イベント**: `orch.start | plan | party | party.request | party.resolved | task | dispatch.end | review | verdict | merge | end`。RAID の見た目は `workflow.*` をそのまま使う。`approval.*` と `usage` には `worker` が付く。ワーカーのイベントは、セッションの流れには混ぜない。
- **テスト**: `node scripts/server-test.js --orch` で、オーケストレーターの確認だけを動かす。
  - 一時的な git リポジトリと、偽の Claude Code / Codex を使う。
  - モックの動きは、指示の中の印で決める: `[tasks: research, implement*2, review]` `[conflict]` `[fail:t2@1]` `[hang:t1]` `[file:t2=app.txt]` `[badjson]`。
  - モックのワーカーは、worktree の中にしか書かない。

### インクリメンタル要素

- **Cr ◆**: 通貨（クレジット。crunch とも読める）。入手手段は行の確定、AIのトークン（思考トークンはInsight倍率つき）、ツールの成功、ワークフローの進行、ARENAのクリック
- **LV / XP**: 生涯獲得 Cr で上がる
- **SHOP**: Chain Window / Mult Rate / Crit Keys / Drill Power / Token Dividend / Insight Mine
- **TOOL DEX**（SHOP 内）: 使ったツールがカードとして集まる。使用回数 1 / 3 / 8 / 20 / 50 / 120 / 300 で星が増え、次の星までのバーが常に見える
- **RANK**: ターン終了時に S/A/B/C を判定
- **SCORE（入力 × バトル × ランク × STREAK）**: 1ターンの成績は掛け算（`web/js/heat.js`）。
  1. 入力: 打鍵で作った POWER と MULT。SEND しても消えず、バトルに持ち込む
  2. バトル: AI の作業中にアリーナで起きたこと（ツールの成功、BOSS の PARRY、RAID のメンバー撃破、返事の文章、アリーナのタップ）で BATTLE 倍率が育つ。近い間隔で続くとバトルのコンボが伸びて1つずつの重みが増え、静かな時間が続くと少しずつ下がる。タップは打つほど1回の重みが減る（タップだけでは上まで行けない）
  3. 結果: SCORE = POWER × MULT × BATTLE × ランク（S ×3 / A ×2 / B ×1.5）× STREAK。TURN CLEAR の画面で1つずつ掛かっていき、SCORE からも Cr が入る
  4. STREAK: 連続クリアの数。2回目から ×1.1、×1.2 … と増え、21連続で ×3 が上限。失敗するか、前のクリアから30分あけて送ると 0 に戻る（自分で STOP したターンは増えも減りもしない）。COMBO の箱の下に「STREAK 回数 ×次の倍率」が出る
  - 画面の色の段（白黒 → 4色 → 16色 → 256色 → フルカラー → 虹）は SEND で白黒に戻らない。打鍵で届いた段から始まり、BATTLE が2倍になるごとに1段上がる。結果で数秒その色を保ち、そのあと1段ずつ冷める。バトル中に段が上がると COLOR UP：段ごとに長く高くなる効果音、新しい色の帯が画面を横切り、フルカラー以上ではくじらのカットインが入る（CALM 設定・動きを減らす設定では帯なし）。作業中で入力していないときは、COMBO の箱がバトルのコンボと倍率を出す
- 進行状況はブラウザの localStorage に保存される

### ARENA: エージェントのフェーズごとの演出

| フェーズ（dshでの対応） | 演出 | 音 |
|---|---|---|
| 入力中 | **CHARGE**: POWERの宝石が回転・成長、床グリッドがコンボで加速 | 打鍵音（クリック音＋鈍い打鍵音＋チャイム） |
| prefill（TTFTまで） | **BREAKTHROUGH**: SYSTEM / TOOLS / HISTORY / PROMPT の壁をドリルが削る。**ガラスの壁 = プレフィックスキャッシュが当たりそうな部分**。最後の壁は初回トークンが来るまで割れない | 削る音、崩落音、ガラスの破砕音、初回トークンの鐘 |
| reasoning | **DEEP DIVE**: 思考トークンが3D星座として増えていく。思考に出てきた言葉（漢字の熟語、カタカナ語、識別子やパス）が光る文字になって渦を巻きながら核へ吸い込まれ、`IDEAS` として数えられる。思考量の節目で INSIGHT! → DEEP INSIGHT!! → EPIPHANY!!! → GALAXY BRAIN!!! → ENLIGHTENMENT!!!!（間隔は倍々に広がる） | 低いドローン（思考量でフィルタが開く）、星が生まれるたびの音、言葉の吸収音（独立した無限音階で上がり続けるベル） |
| 本文 decode | **LOOT STREAM**: 出力文字が降ってきて、着地するとコインに変わり財宝の山になる。ジャックポットゲージ（80%を超えると震える）、まれに LUCKY ジェム、山が CASH OUT ラインを越えると一気に Cr へ換金 | 連続で音程が上がる金属のクリンク音、山に落ちる「じゃり」音、ジャックポット（レジのベル＋コインの滝＋集計音）、CASH OUT |
| tool call | **SKILL CAST（スペルシアター）**: ツール呼び出しはキューに並び、1枚ずつ舞台に上がる。①召喚: ポータルの色がレアリティを予告（ときどき「RARITY UP!」で昇格）②登場: 裏返って叩きつけ、NEW CARD／カードのレベルアップを祝う ③作業: カードは左の詠唱者になり、中央の舞台へ魔力を流し込む。舞台ではツールの種類ごとに作業アニメーションが拍を刻む（list_dir＝レーダー、read_file＝ページめくり、grep＝虫眼鏡の走査、bash＝ターミナルと波形、write／edit＝金床、workflow＝召喚陣）。詠唱者の輪では、アクティブリロード式の針がゴールドゾーンに来た瞬間のクリックで GOOD／PERFECT ④見せ場: 実際の出力を1つずつ数え上げる（ファイルがグリッドに整列、コードが巻物に印字、grep のヒットは一致箇所をハイライト、テスト結果に ✓ が次々と押される）。音程を上げながら加速し、最後に完成スタンプ ⑤退場: カードがデッキへ。溜まったカードは加速して上演し、舞台に上がる前に結果が出ていたカード（振り返り上演）はさらに速める。workflow のカードは RAID が終わってから上演 | 召喚の盛り上がり、登場の和音、作業の拍（ソナーのピング、紙をめくる ASMR、キーボードのクリック音、金床の音）、1つずつ上がっていく音階、完成スタンプの音、FIZZLE のグリッチ音 |
| workflow / 並列ツール | **RAID**: 上部にフェーズのルート、下でフェーズごとのボス戦。メンバーはそれぞれの武器（ハンマー／剣／雷／ミサイル／火球）で自動攻撃し、進捗メモは吹き出しで出る。HPは完了までは決してゼロにならない（嘘をつかない進捗）。イベントが途切れるとボスが怒ってミニオンを出す | アダプティブBGM（実行中のメンバー数でレイヤーが増え、完了ごとにコードが進む）、武器ごとの打撃音、撃破音 |

**パーティモード（RAID）の ARENA** は、計画から終わりまで1本の流れで動く。

| 場面 | きっかけ | 演出 |
|---|---|---|
| **WAR ROOM** | 計画中 | 作戦テーブル。羽ペンが計画役の言葉を巻物に書き、計画の結晶が育つ。言葉が来ない間も手を止めない |
| カード配り | 計画ができた | タスクのカードがフェーズの列に1枚ずつ配られる。依存関係は糸でつながる |
| **AWAITING ORDERS** | PARTY SELECT を待っている | 空き枠が光り、待機中のヒーローがベンチで待つ。ARENA をクリックすると PARTY SELECT が開き直る |
| 出陣 | 編成が決まった | カードがモンスターに変わり、ヒーローが駆け込んで RAID START |
| **RAID FIELD** | ワーカーの実行中 | タスクごとのレーン。ヒーロー（色はプロバイダ）が自分のモンスターと戦い続け、ツールを使うとスキル攻撃。承認待ちは「!」で止まる。完了で撃破とドロップ、失敗でダウン、やり直しで別のヒーローが入る。先のフェーズは霧の中 |
| **JUDGEMENT** | レビュー | 審判がレーンを照らし、✓/✗ と点数を押していく |
| **MERGE TITAN** | マージ | タイタンが現れ、成功したブランチが流れ込む。マージで砕け散る。拒否や衝突では吠える、ひびが入る |
| フィナーレ | 終わり | RAID CLEAR（一部だけ・失敗・中断もある）と、ランクが上がったヒーローのきらめき |

デモは `/?raid=demo`（`&seek=14&hold` で途中の場面を止めて見られる）。

### RAID でのプレイヤーの攻撃

| 操作 | 攻撃 |
|---|---|
| クリック（ARENA のどこでも） | 巨大ハンマーを叩き込む（重い一撃、クリティカルなら超重） |
| 長押し | ラッシュ: ハンマーと剣を毎秒約12発 |
| 文字を打つ | 打った文字をボスに投げつける（IME入力中はカナが飛ぶ） |
| `Enter`（行の確定） | LINE BREAKER: その行の COMBO に応じた6段ヒットのビーム |
| ホイール | ロケットの弾幕 |
| 連続ヒット 10 / 25 / 50 / 100 | 必殺技: HAMMER RAIN → THUNDER STORM → METEOR STRIKE → OMNI-STRIKE（以後100ヒットごとに再発動） |

打撃の手応え: 重さ（light / medium / heavy / ultra）に応じたヒットストップ（当たった瞬間の一瞬の静止）、ボスのノックバック（バネで戻る）、白フラッシュ、潰れ、気絶（×目）、消えない傷跡、衝撃波リング、画面揺れ、大きなダメージ数字。
プレイヤーの攻撃でもボスを LAST STAND（シールド）まで追い込めますが、とどめはエージェントが実際に完了したときだけです。
| ターン終了 | **TURN CLEAR**: 時間、TTFT、トークン、キャッシュ率、獲得 Cr のカウントアップ、RANK | クリアファンファーレ |

音はすべて WebAudio でその場で合成している（サンプル音源なし）。ノイズの過渡音で質感を、メジャーペンタトニックのサイン波・三角波で音程を作っているので、何が同時に鳴っても濁らない。
`FX: FULL / LITE / CALM`、音量・ミュート、`♪`（レイドBGM）で刺激の量を調整できる。

### 段階アップの演出（BIG WIN 方式）

段階が上がる瞬間は、すべて共通の `celebrate(level)` で5段階の演出を出す。小さな当たりは短く控えめに、大きな当たりは「溜め → 着弾 → 払い出し」の順に盛り上げる。

| Lv | 主なきっかけ | 音 | 画面 |
|---|---|---|---|
| 1 | コンボ NICE、CHAIN ×1.5 | キュイン音＋小さな衝撃音＋鐘 | 光線、リング、小さなバナー |
| 2 | GREAT、ジャックポット、LUCKY、ボス撃破、RARITY UP、NEW CARD、PERFECT ×3、A RANK | 短い上昇音 → 衝撃音＋ブラスの和音＋鐘の連打＋キラキラ | ＋紙吹雪 |
| 3 | AWESOME、LEVEL UP、CASH OUT、RAID CLEAR、THUNDER STORM、LEGENDARY | キュイン → 上昇音とドラムロール → 衝撃音とクラッシュシンバル → ブラスのファンファーレ（3フレーズ）＋鐘＋コインホッパー | ＋コインシャワー |
| 4 | DOPAMINE!!、S RANK、5の倍数レベル、METEOR、MYTHIC | キュイン×2＋サイレン → 長い溜め → 4フレーズのファンファーレ＋長いホッパー | ＋バナーが震える |
| 5 | HYPERFOCUS、FLOW STATE、OMNI-STRIKE | Lv4 に加えてベースドロップ、2回目のクラッシュ、パッドの広がり | 虹色の光線とバナー |

- **毎回同じにしない**: 段階の大きさだけでなく、中身を変える。
  - **種類ごとの楽器と導入音**: コンボ＝チップチューン、チェーン＝オルガン、レベル＝ブラスと鐘、ジャックポット＝鐘とレジ音、カード＝ハープ、RAID＝ブラスとドラム
  - **転調とメロディ**: コンボとチェーンは段階ごとに調が上がり、モチーフ（rise → hop → swing → power → triumph → sparkle）も変わる
  - **光り方**: 段階ごとに固定（NICE＝流れ星、GREAT＝渦巻き、AWESOME＝光線と稲妻、DOPAMINE＝花火と筐体の電飾、HYPERFOCUS＝全部入りの虹）。そのほかの種類はローテーションし、同じ組み合わせは連続しない
  - **バナー**: 登場パターンが4種（叩きつけ・落下・回転・1文字ずつ跳ねる）。見た目も種類ごとに変わる（ジャックポット＝金属的な金色、チェーン＝ネオンの縁取りなど）
- **ジャックポットのエスカレーション**: 1回のターンの中で JACKPOT! → DOUBLE JACKPOT!! → TRIPLE JACKPOT!!! と段階が上がる。
- **払い出しクライマックス**: ターン終了時、ジャックポットや稼ぎが多ければ BIG WIN → MEGA WIN → GRAND JACKPOT。
  1. キュイン音の連打（先バレ）
  2. 画面の縁をスロット筐体の電飾が回る中、「TOTAL WIN」の数字がサイレンと上昇音と共にカウントアップ
  3. 大爆発で着地し、勝利のビートに乗せた長いファンファーレ、鐘の連打2回、長いコインホッパー、花火、コインの噴水、稲妻、虹のサンバースト
  
  クライマックスの最中は、他の演出が割り込まない。
- **熱の色**: コンボと倍率（チェーン）のどちらか高い方の段階で、UI 全体の色が変わる。パチンコの激アツと同じ「青 → 緑 → 赤 → 金 → 虹」で、チェーンが続く間は色が保たれる（確変のような状態）。
- **重なりの制御**: 大きな演出の再生中に、それより小さな演出は重ねない。音側の Lv3 以上も約1.1秒に1回まで。
- **刺激の調整**: `FX: CALM` では音とバナーだけになる。

開発用: `?celebrate=1..5` で指定した段階の演出、`?tier=0..6` で熱の色、`?finale=1..3` で払い出しクライマックスを確認できる。

- **同時発音数の上限**: 鳴っている音源が約280を超えたら小さい音から間引き、420を超えたら大きい重要な音だけを鳴らす。演出が重なっても音割れや処理落ちを起こさない。

### サウンド設計の根拠

| 知見 | 反映先 |
|---|---|
| 実際のコインは 3〜15 kHz 帯の不協和な固有振動で鳴り、近接した2つのモード（例: 3.5 / 3.75 kHz）がうなりを作る | `_clink()`: 打撃トランジェント＋比率 1 : 1.071 : 2.49 : 2.68 : 4.4 の減衰する倍音 |
| 金属音は「打撃の初期成分」と「減衰する高域」の2系統で作ると自然になる | トランジェント（バンドパスノイズ）と倍音を分けて合成 |
| 連続ヒットで音程が上がると気持ちいい（Peggle の peg 音、Balatro のスコア集計） | `coin()` / `lootTick()` のストリーク音階、`tally()` の加速する集計音 |
| ヒット音を BGM と同じ調に合わせると、効果音が音楽の一部になる | ペンタトニック統一、レイドBGM と `nodeDone()` が同じ調 |
| 予測できない報酬はワクワクを長続きさせる | LUCKY ジェム（約2.5%）、ジャックポットの間隔が少しずつ伸びる |
| 待ち時間は、止まって見えると離脱される。動きと触れるもの（ミニゲーム）があると短く感じる | RAID の自動攻撃・吹き出し、止まったときのミニオン |
| アダプティブ音楽: 交戦数でレイヤーを足す（vertical layering）、イベントごとにフレーズを進める | `musicStart()` / `musicIntensity()` / `musicAdvance()` |
| 拾得音はうるさく感じられやすい | 短く高域寄り、音量控えめ、種類ごとにレート制限、毎回ランダムに揺らす |
| シェパードトーン: オクターブ離れた音を、音量が山なりの形を保ったまま一斉に上げると、無限に上がり続けるように聞こえる | `shepard()`。打鍵は半音ずつ上がり、Enter の和音もその時点の音を根音にする |
| スロットの大当たりは、小さな当たりと音で差をつける（長く大きいテーマ曲）。鐘・コイン・ブラス・ドラムロール、盛り上がりに向けて上昇音を足す | `celebrate()` の5段階、上昇音 → 衝撃音 → ファンファーレ・鐘・ホッパー |
| パチンコの激アツは、予告の色や大きさの変化で伝える。キュイン音は「脳汁音」 | 熱の色（青 → 緑 → 赤 → 金 → 虹）、`kyuin()` |
| 軽い音は低い成分と残響が足りない。サブベース、オクターブ下の重ね、中域の並列サチュレーション、接着のためのコンプ | 出力系統（並列サチュレーション → ローシェルフ → グルーコンプ → リミッター）、`sub()`、ブラスのオクターブ下 |
| スロットの当たり演出の定番: コインシャワー、衝撃波、光線、閃光、光のスイープ | `fx.celebrate()`（サンバースト、閃光、リング、紙吹雪、コインシャワー）、バナーの光のスイープ |
| ヒットストップは攻撃が重いほど長く、多段ヒットでは短くする（格闘ゲームの定石）。手応えへの影響が大きい | `WEIGHTS` の `stop`、0.2秒以内の連続ヒットは0.4倍に短縮 |
| Vlambeer「The Art of Screenshake」: 連射速度、大きな弾、発射時の閃光、着弾エフェクト、ノックバック、傷跡を残す、画面揺れ、反動 | 武器ごとの演出、マズルフラッシュ、メンバーの反動、ボスの傷跡 |
| 打撃音は「鋭いクリック＋胴鳴り＋重低音」の重ね、連打用は短く締める | `weapon()` の3層構成と、light ヒットの短いエンベロープ |
| カード開封は表にする前の光でレアリティを予告する（Hearthstone）。ガチャは「低いほど寒色、高いほど暖色、最高は金や虹」で、一瞬低く見せてから昇格させると盛り上がる | `RARITY_COLORS` の色ルール、召喚ポータルの色、RARITY UP のフェイク |
| アクティブリロード（Gears of War）: 待つだけの時間をタイミング押しのミニゲームに。成功・パーフェクト・失敗の3段階、速さより正確さ | 詠唱の針とゴールドゾーン、外したときのロックアウト |
| コレクション: 未完成が気になる（ツァイガルニク効果）、ゴールが近いほどやる気が上がる（目標勾配） | TOOL DEX の星と、次の星までのバー |
| スキル演出は「予兆 → 着弾（要素が最大でコントラストも最大）→ 短く控えめな余韻」の3段階（League of Legends の VFX スタイルガイドなど） | 召喚 → 見せ場 → スタンプ → 短い退場 |
| 「なぜか気持ちいい」映像は、完成した・きっちり収まったという感覚、対称・パターン・繰り返し、予測できることが鍵とされる | 出力がグリッドに整列する、拍を刻む作業ループ、最後のスタンプ |
| Balatro は得点のたびにいくつもの演出を重ね、1つずつ数え上げながら効果音を上げていく | 見せ場の数え上げ（加速しながら音程が上がる） |

開発用: `?replay&seek=12` で、録画したターンの12秒地点まで一気に早送りできる（特定の演出だけ繰り返し確認したいとき用）。

## テスト

```sh
npm test        # 構文チェック + 秘密の混入チェック + 言語チェック + 回帰シミュレーション + サーバーテスト
npm run sweep   # 全画面をスマホの幅（390px）で開いて、はみ出し・横スクロール・切れた文字・縦書きを探す（Chrome / Edge が要る）
npm run secrets # API キー・トークン・秘密鍵・個人のメールアドレスがリポジトリに入っていないか
npm run i18n    # 日本語・英語の辞書のチェックだけ
npm run sim     # シミュレーションの詳細出力（--trace でシーン遷移を1秒ごとに表示）
npm run record  # 全承認のデモターンを録画して web/dev/replay.json を更新
```

GitHub では push のたびに `npm test` と `npm run sweep` が走る（`.github/workflows/test.yml`）。`npm run sweep` は偽の AI と使い捨てのデータフォルダで自分のサーバーを立てるので、本物の設定やモデルには触らない。`SWEEP_ONLY=guild,options` で画面を絞れて、`SWEEP_CSS="..."` でわざと崩した CSS を足して、検査が崩れを見つけることを確かめられる。

`scripts/server-test.js` は、一時ワークスペースで書き込み・置換・コマンド実行・ワークスペース外の拒否・危険コマンドの判定を確かめる。続けてモックサーバーに添付ファイルと画像付きのターンを送り、承認に「許可、拒否」と答えて両方の流れを検証する。さらに次の項目を確かめる。

- 外部サイトからのリクエストを拒否すること（別オリジン、JSON 以外、見知らぬ Host）
- 2つのセッションが並列に走ること
- 「常に許可」がセッション内だけで効くこと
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

## 構成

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

### API

```
GET  /api/events                     全セッションの状態（SSE: sessions → session / session.removed）
GET  /api/sessions                   一覧        POST /api/sessions {title?, workspace?, modelRef?, effort?}  新規
GET  /api/sessions/:id               詳細（保存済みターン + 実行中のターン）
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

### イベントプロトコル（ターンの SSE）

dsh の turn / step / tool の流れに合わせている。バックエンドを差し替えても同じ演出が動く。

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

## 次に作る演出（案）

| dsh の機能 | 演出案 |
|---|---|
| コンパクション | **ボス戦「Context Golem」**: 履歴を圧縮して空いたトークンをXPに変換 |
| サブエージェント / チーム | パーティ編成画面。メンバーごとのHP（トークン予算）とポートレート |
| plan mode | **クエストボード**: 計画のステップをクエストカードとして受注する |
| goal | 画面上部に常に出る「メインクエスト」バー |
| バックグラウンドジョブ | 放置ゲーム風の「遠征」。帰還するとログと戦利品が届く |
| エラー / リトライ | `CONTINUE? 10…9…` のカウントダウン |
| 長時間作業 | 集中タイマーと「宿屋で休憩」（休憩を促すことで集中が途切れる前に一息入れる） |
| サウンド | キースイッチのパック（リニア/タクタイル/クリッキー）、コンボで楽器が増えるアダプティブBGM |
| メタ | 実績、デイリーストリーク、ツール図鑑（初めて使ったツールがアンロックされる） |
