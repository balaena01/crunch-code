[English](../en/guide/README.md)

# Crunch Code

Crunch Code の説明書。話題ごとにファイルを分けた。入口のページは [README.md](../../README.md)（英語）と [README.ja.md](../../README.ja.md)（日本語）。

**code · combo · crunch** — AI開発を「遊び」にするエージェントハーネス。開発しまくる（crunch する）ほど **Cr**（クレジット）が貯まる。旧名は ADHD Herness。

打鍵はコンボになり、送信は壁を砕くドリルになり、AIの思考は星座になり、ツール呼び出しはカードになる。
待ち時間を「待ち」にしないこと、手を動かすほど気持ちいいことを最優先に設計している。

![LOG に AI の作業、右の ARENA に承認待ちのボス。画面はフルカラーまで上がっている](../images/arena-boss.png)

## 目次

- [start.md](start.md): 起動、スマホから使う（Tailscale）、LAN から使う（サインイン）、スマホに通知（Web Push）、環境変数の一覧
- [play.md](play.md): 遊び方（打鍵・送信・キー）、作業中に指示を送る（次に回す・今伝える・聞く）
- [sessions.md](sessions.md): 新しいセッション、OPTIONS → MODELS、連携ハーネス（USAGE も）、AI が読むもの、セッション、OPTIONS、画面の言語、入力、キャラ作り、LOG に出る画像、LOG のリンク、LOG のコードのかたまり（コピー）、LOG の引用（コピー）、LOG の数式
- [crunch-server.md](crunch-server.md): CrunchServer（外の AI パートナーをモデルにする）、入口（Tailscale の中だけ）、合言葉、端末の固定、パートナーの側のつなぎ方（HTTP・MCP）
- [gamemaster.md](gamemaster.md): GameMaster（ほかのセッションを作る・送る・見張るセッション）、知らせ、できないこと
- [approvals.md](approvals.md): 許可モード、承認（BOSS ENCOUNTER・ALWAYS の範囲・別のセッションのカード・作業場所）、ルールと禁則事項
- [party.md](party.md): オーケストレーター（PARTY / RAID）、窓口、カーネル、Swarm
- [extensions.md](extensions.md): 装備（MCP サーバー）、スキル
- [game.md](game.md): インクリメンタル要素（Cr・SHOP・RECORDS・GOALS・共通バトル）、ARENA の演出、ARENA のタップ、RAID でのプレイヤーの攻撃、大きな当たりの演出
- [privacy.md](privacy.md): 通信する先（いつ・何を送るか・止め方）、手元に残るもの、消し方、診断情報

## もっと詳しく

- [docs/development.md](../development.md): 開発用の URL パラメータ、言語の足し方
- [docs/testing.md](../testing.md): テストの動かし方と、確かめていること（画面のスクリーンショット `npm run shot` も）
- [docs/skills.md](../skills.md): スキルの置き場所、AI ごとの渡し方、使われた回数と LV
- [docs/architecture.md](../architecture.md): ファイル構成、API、イベント、連携ハーネスのしくみ、作業中の指示（預け・inbox）
- [docs/character-sprites.md](../character-sprites.md): キャラの絵の作り方と決まり
- [docs/brand-guidelines.md](../brand-guidelines.md): ロゴ、アイコン、色
