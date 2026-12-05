<p align="center"><b>English</b> | <a href="#セキュリティの方針">日本語</a></p>

# Security policy

## Supported versions

Only the newest 0.x version gets security fixes. If you can, update to it before you report.

| Version | Security fixes |
|---|---|
| Newest 0.x | Yes |
| Older | No |

## How to report

Report a security hole privately: [Report a vulnerability](https://github.com/balaena01/crunch-code/security/advisories/new) (the repository's Security tab → "Report a vulnerability").

- **Do not write it in a public issue, pull request or discussion.**
- Write the version, the OS, the AI you used, the steps, and what someone could do with the hole.
- Remove your API keys, tokens, e-mail addresses and paths with your user name before you paste anything.
- Japanese or English is fine.

## What happens next

Crunch Code is made by one person.

- The first reply usually takes a few days. It can take longer.
- When the hole is confirmed, the fix goes into a new version, and a GitHub security advisory tells users about it. You are named in it if you want.
- Please do not tell others about the hole until the fixed version is out.

## What we most want to hear about

Crunch Code lets AI agents run commands and change files on your PC after you allow it. So these matter most:

- **Ways past the guards**: an AI action runs where it should have stopped. The guards are the prohibitions, approvals (BOSS and the permission modes), the skill session's fence, and the Swarm folder limits.
- **Key leaks**: the keys and tokens Crunch Code keeps (model API keys, the notification key, equipment tokens, the LAN sign-in token, the page pass's secret) leave the data folder. For example, they show on the screen, in a log, in the Diagnostics text, or in what is sent to an AI.
- **Ways in from outside**: the server listens on `127.0.0.1` and answers only its own page. Over Tailscale, only the account that owns the PC gets in. Opened to a LAN (`HOST=0.0.0.0` and `CRUNCH_ALLOWED_HOSTS`), every other computer or phone must sign in with the token first. Tell us if another computer, a phone, or another website open in your browser can use the API without that.
- **Commands without approval**: text in a file, a web page or an AI reply makes Crunch Code itself run a command that nobody approved. Or a command the AI runs answers a BOSS, a warning or a choice card, or changes a setting (such as the permission mode), through the server's API. Every change through the API needs the page pass that only Crunch Code's own page gets ([Permissions and approvals](docs/en/guide/approvals.md#answers-come-only-from-crunch-codes-page)).

## Not in scope

- What an AI does after you allowed it. In Full access, the AI can do what your user account can do.
- The limits of the page pass written in the guide: an AI that drives a browser and presses the buttons on the page, a program written to act as the page (it sends an `Origin` header itself, or reads the browser's cookies), and a harness that reads `page-pass.json` without asking Crunch Code (Codex, Grok Build, Gemini CLI).
- Holes in Claude Code, Codex, Grok Build, Gemini CLI or the other agents. Report those to their makers.
- Attacks that need someone already signed in to your PC as you.

---

# セキュリティの方針

## 対象の版

セキュリティの直しを出すのは、最新の 0.x だけです。できれば、最新にしてから報告してください。

| 版 | セキュリティの直し |
|---|---|
| 最新の 0.x | 出す |
| それより古い版 | 出さない |

## 報告のしかた

セキュリティの穴は、非公開で報告してください: [Report a vulnerability](https://github.com/balaena01/crunch-code/security/advisories/new)（リポジトリの Security タブ →「Report a vulnerability」）。

- **公開の Issue・プルリクエスト・Discussions には書かないでください。**
- 版、OS、使った AI、手順、その穴で何ができるかを書いてください。
- 貼る前に、API キー・トークン・メールアドレス・ユーザー名の入ったパスを消してください。
- 日本語でも英語でも大丈夫です。

## そのあと

Crunch Code は、1 人で作っています。

- 最初の返事には、たいてい数日かかります。もっとかかることもあります。
- 穴だと確かめたら、直した新しい版を出し、GitHub のセキュリティアドバイザリで知らせます。希望があれば、報告した人の名前を載せます。
- 直した版が出るまで、ほかの人に穴のことを伝えないでください。

## 特に知りたいもの

Crunch Code は、許可を出すと、AI があなたの PC でコマンドを動かし、ファイルを書き換える道具です。なので、次のものを特に知りたいです。

- **守りをすり抜ける方法**: 止まるはずの AI の操作が動く。守りは、禁則事項、承認（BOSS と許可モード）、スキル作りの柵、Swarm のフォルダの制限です。
- **鍵の漏れ**: Crunch Code が持つキーとトークン（モデルの API キー、通知のキー、装備のトークン、LAN のサインインのトークン、画面の通行証の元）が、データフォルダの外に出る。たとえば、画面、ログ、診断情報の文、AI に送る文に出る。
- **外からサーバーに届く道**: サーバーは `127.0.0.1` で待ち、自分のページにだけ答えます。Tailscale からは、その PC の持ち主のアカウントだけが入れます。LAN に開いたとき（`HOST=0.0.0.0` と `CRUNCH_ALLOWED_HOSTS`）は、ほかの PC やスマホは、先にトークンでサインインしないと使えません。それなしに、ほかの PC、スマホ、ブラウザで開いたほかのサイトから API を使えたら、教えてください。
- **承認なしで動くコマンド**: ファイル・Web ページ・AI の返事の文で、だれも承認していないコマンドを Crunch Code 自身が動かす。または、AI が動かすコマンドが、サーバーの API を通して BOSS・警告・選択肢のカードに答える、設定（許可モードなど）を変える。API での変更には、Crunch Code の画面だけが受け取る通行証が要ります（[許可と承認](docs/guide/approvals.md#答えは-crunch-code-の画面からだけ)）。

## 対象の外

- 許可を出したあとに AI がすること。フルアクセスでは、AI はあなたのユーザーアカウントでできることをできます。
- 説明書に書いた、画面の通行証の限界: ブラウザを動かして画面のボタンを押す AI、画面のふりをするように作ったプログラム（`Origin` のヘッダーを自分で付ける、ブラウザのクッキーを読む）、Crunch Code に聞かずに `page-pass.json` を読むハーネス（Codex・Grok Build・Gemini CLI）。
- Claude Code・Codex・Grok Build・Gemini CLI・ほかのエージェント自身の穴。それぞれの作り手に報告してください。
- すでにあなたとして PC にログインしている人が必要な攻撃。
