[English](../en/guide/README.md)

# Crunch Code

Crunch Code の説明書。話題ごとにファイルを分けた。入口のページは [README.md](../../README.md)（英語）と [README.ja.md](../../README.ja.md)（日本語）。

**code · combo · crunch** — AI開発を「遊び」にするエージェントハーネス。開発しまくる（crunch する）ほど **Cr**（クレジット）が貯まる。旧名は ADHD Herness。

打鍵はコンボになり、送信は壁を砕くドリルになり、AIの思考は星座になり、ツール呼び出しはカードになる。
待ち時間を「待ち」にしないこと、手を動かすほど気持ちいいことを最優先に設計している。

![LOG に AI の作業、右の ARENA に承認待ちのボス。画面はフルカラーまで上がっている](../images/arena-boss.png)

## 目次

- [start.md](start.md): 起動（Windows デスクトップ `.exe`・`crunch-sh`・配布バイナリの取得を含む）、サーバー再起動、新しい版の知らせ、作業場所と空き容量（STORAGE）、初回セットアップ（SETUP）、スマホから使う（Tailscale）、LAN から使う（サインイン）、スマホに通知（Web Push）、環境変数の一覧
- [play.md](play.md): 遊び方（打鍵・送信・キー）、作業中に指示を送る（次に回す・今伝える・聞く）
- [sessions.md](sessions.md): 新しいセッション、OPTIONS → MODELS、連携ハーネス（USAGE も）、AI が読むもの、セッション（グループ分け・LOG の作業過程の 1 行折りたたみ）、OPTIONS、ULTIMATE CRUNCH UI MODE とレコードプレーヤー、画面の言語、入力、キャラ作り、LOG に出る画像と動画、LOG のリンク、LOG のコードのかたまり（コピー）、LOG の引用（コピー）、LOG の数式
- [crunch-server.md](crunch-server.md): CrunchServer（自律型エージェント連携）、接続口（Tailscale の中だけ）、トークン、端末の固定、エージェントの側のつなぎ方（HTTP・MCP）
- [gamemaster.md](gamemaster.md): GameMaster（ほかのセッションを作る・送る・見張る・ワークフローを読み書き・削除するセッション）、知らせ、できないこと
- [approvals.md](approvals.md): 許可モード、変わったファイルの記録と守るファイル、承認（BOSS ENCOUNTER・ALWAYS の範囲・別のセッションのカード・作業場所）、ルールと禁則事項
- [party.md](party.md): オーケストレーター（PARTY / RAID）、窓口、カーネル、Swarm
- [extensions.md](extensions.md): 装備（MCP サーバー）、スキル、[Crunch Search](extensions.md#crunch-search)（設定なしでウェブ検索を頼む、外部送信と AI への共有が自動になる条件）
- [game.md](game.md): インクリメンタル要素（Cr・SHOP・RECORDS・GOALS・共通バトル）、ARENA の演出、ARENA のタップ、RAID でのプレイヤーの攻撃、大きな当たりの演出
- [privacy.md](privacy.md): 通信する先（いつ・何を送るか・止め方）、手元に残るもの、削除のしかた、診断情報

## もっと詳しく

- [docs/development.md](../development.md): 開発用の URL パラメータ、言語の足し方
- [docs/testing.md](../testing.md): テストの動かし方と、確かめていること（画面のスクリーンショット `npm run shot` も）
- [docs/skills.md](../skills.md): スキルの置き場所、AI ごとの渡し方、使われた回数と LV
- [docs/architecture.md](../architecture.md): ファイル構成、API、イベント、連携ハーネスのしくみ、作業中の指示（予約・inbox）
- [docs/character-sprites.md](../character-sprites.md): キャラの絵の作り方と決まり
- [docs/brand-guidelines.md](../brand-guidelines.md): ロゴ、アイコン、色
- [docs/ultimate.md](../ultimate.md): ULTIMATE CRUNCH UI MODE（酒場）の操作、描画の仕組み、素材の更新と確認方法
