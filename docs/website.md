# Webサイト（site/）

Crunch Code の紹介サイト。依存ゼロの静的ファイル（HTML・CSS・JS）だけで、ビルドは要らない。ドメインは `crunchcode.app`。

## 中身

- `site/index.html`: ページ。英語の文がそのまま入っていて、日本語は `main.js` の辞書で差し替える（ブラウザの言語、または右上の JA / EN）。
- `site/style.css`: アプリと同じ7段階の色（`data-tier`。白黒 → くじらの4色 → 16色 → 256色 → フルカラー → 虹 → 虹MAX）と、パネルの見た目。
- `site/main.js`: COMBO と色の段階、COLOR UP の帯、くじらのカットインとスプライト（アプリの `arena.png`）、遊べる BOSS ENCOUNTER、合成した音（最初は OFF）、粒子、アプリのピクセルアイコン。
- 色は「稼ぐ」: アリーナで打つか叩くと COMBO がたまって段階が上がり、各セクションまでスクロールしても上がる（下がらない）。ロゴ・くじら・スクショも、白黒の間は灰色。
- アリーナを叩くと、アプリと同じ TAP RUSH（1秒以内に続けて叩くと RUSH ×1.5 → BARRAGE ×2 → FEVER ×3 → OVERDRIVE ×4 → GOD HAND ×6）。押し返し・光・数字・音の重ね方もアプリに合わせてある。iPhone のダブルタップ拡大は止めてある。
- 上のバーは1行に収める: ナビは幅 1360px 以上、COMBO の表示（HUD）は 881px 以上で出す。英語で RAINBOW MAX のとき、ナビ・HUD・ボタンを並べると 1336px、HUD とボタンだけで 855px 要るため。ナビのリンクを足したら、`site/style.css` の幅を測り直す。
- `site/404.html`・`site/_headers`（セキュリティヘッダーとキャッシュ）・`site/robots.txt`・`site/assets/img/og.png`（SNS 用 1200×630）。
  - `og.png` のエージェントの行（2 行目）は 2026-12-05 に「Claude Code, Codex, Grok Build, Antigravity and more.」に書き直した。宣伝の文には Gemini CLI を出さない（個人の Google アカウントのログインで使えなくなったため。代わりは Antigravity）。元の絵の上で、その行を背景の色 `#08090a` で消し、同じ字（M PLUS 1 Code 21px、色 `#cdd6e4`、左 67px・上 363px）で書いたもの。右のくじらの絵が x=809 から始まるので、行は 68 字（x=781 まで）に収める。
- 画像はアプリの `web/assets/` と `docs/images/` から。大きいものは WebP にした（ロゴ 1MB → 64KB）。`docs/images/` の PNG からは `ffmpeg -i <png> -c:v libwebp -quality 84 <webp>` で作る（`party-select.webp` = `feature-party.png`、`prohibited.webp` = `feature-rules.png`）。
- ロゴの下のバッジ: README と同じ7つを `site/assets/img/badges/` に置いた（CSP の `img-src 'self' data:` で、外の画像は読めないため）。README のバッジを変えたら、README の URL（`&amp;` は `&` に直す）を `curl` で作業場所に落とし、`<script>`・`<foreignObject>`・外を指す `href` や `url(http…)`・外のフォントがないことを確かめてから、同じ名前で置き換える。白黒の間は、ロゴと同じく灰色。
- ボス戦の欄: 遊べる BOSS ENCOUNTER のコマンドのボスには、少しあとに「何をするコマンドか」の1行が出る（アプリの裏方モデルの1行と同じ見せ方）。その下に、禁則事項の警告のスクショ。
- GameMaster の欄: GameMaster のチャットを HTML で作ったもの（ユーザーの指示、GM の道具の行、待っている BOSS のカード）。カードの「許可」「やめる」「開く」を押すと、アプリと同じ言葉で答えが出て、2秒ほどで戻る。スクショにしないのは、テスト用サーバーで撮ると、一時フォルダのパス（ユーザー名を含む）とモックの文が写るため。文言はアプリ（`web/js/locales/gmaster.js`・`main.js` の `main.xb.*`）に合わせる。
- スマホの画像（`phone-log.webp`）: `node scripts/readme-shots.mjs phone --out <作業場所> --port <3939 以外>` で撮った PNG（780×1688）を、上の ffmpeg で WebP にしたもの。

## トレーラー（YouTube）

- 場所: トップ（hero）のすぐ下の「TRAILER」の節。16:9 の枠に止まった絵（`site/assets/img/trailer-poster.webp`、トレーラーの静止画 `thumb.png` を 1280×720 の WebP にしたもの、68 KB）と ▶ を出す。トップのボタンの並びにも「▶ トレーラー / ▶ Trailer」が出て、この節へ飛ぶ。
- ▶ を押すまで、YouTube のものは何も読まない（iframe・画像・スクリプトとも）。押すと、枠が `https://www.youtube-nocookie.com/embed/<ID>?autoplay=1` の iframe に替わり、音付きで再生する。押す前の枠には「YouTube で再生されます / Plays on YouTube」と出る。
- **YouTube に上げたら、ここに ID を入れる**: `site/main.js` の一番上の `const TRAILER = { en: '', ja: '' };`。ID は YouTube の URL の `v=` のあとの部分（例: `https://www.youtube.com/watch?v=abcDEF12345` なら `abcDEF12345`）。英語と日本語で別の動画なら両方に、1 本なら片方だけに入れる（片方だけのときは、両方の言語でそれを使う）。両方が空のあいだは、節もボタンも出ない。
- 試すとき: `?trailer=<ID>`（例: `http://127.0.0.1:4173/?trailer=abcDEF12345`）で、仮の ID を入れて節を出せる（TRAILER より先に使う）。
- 言語を切り替えたとき、その言語に別の動画があれば、再生中でも止まった絵に戻る。
- CSP（`site/_headers`）: iframe のために `frame-src https://www.youtube-nocookie.com` だけを足した。ほかの許可（画像・スクリプト・通信）は広げていない。止まった絵はサイトの中の画像なので、YouTube の画像は読まない。
- 動画ファイルはリポジトリに入れない（音楽の権利のため。80 MB で、Cloudflare の 1 ファイル 25 MB も超える）。

## 支援（GitHub Sponsors）

- 場所: トップの一番下、GET の下の「SUPPORT CRUNCH CODE」の節（`#support`）と、フッターの「Support / 支援」のリンク（トップとチェンジログの両方）。
- 中身: キャッチコピー「Fund the dev, not the casino. / カジノより、開発者に課金を。」、点線の枠の一言「Cr は遊びのお金で、本物のお金では何も買えない」、見返りは名誉と名前だけでアプリは支援者かどうかを確かめない、という文、月額のプランの表（Adventurer $5・Guild Member $10・Guild Master $25・Legendary Patron $100・Corporate Sponsor $500）、GitHub Sponsors へのボタン。
- **審査が通ったら、ここに URL を入れる**: `site/main.js` の一番上の `const SPONSOR_URL = '';`。形は `https://github.com/sponsors/<名前>`（この形でないと出さない）。空のあいだは、節もフッターのリンクも出ない。
- 試すとき: `?sponsor=1`（例: `http://127.0.0.1:4173/?sponsor=1`）で、`https://github.com/sponsors/balaena01` を仮の URL にして節とリンクを出せる。チェンジログのページでも、フッターのリンクが出る。
- GitHub のものは何も読み込まない（GitHub のボタンの iframe・画像・スクリプトとも）。ボタンは、ふつうのリンク。CSP（`site/_headers`）は変えていない。
- プランの「次の版から」（アプリのクレジット・ARENA のモンスターの名前）は、アプリにその仕組みが入ったら、`site/index.html` と `site/main.js` の `sup.next` を消す。

### アプリに出す支援者の名前（`web/sponsors.json`）

- アプリは支援者かどうかを確かめない。GitHub にも聞きに行かない。名前の一覧は、リポジトリに入れた `web/sponsors.json` で、アプリと一緒に配る。画面は自分のサーバーの `/sponsors.json` を 1 回読む（`web/js/sponsors.js`）。
- 中身: `credits`（Guild Member $10 以上。OPTIONS → CREDITS）、`arena`（Guild Master $25 以上。ARENA の RAID のモンスターと、1 人の RAID のフェーズの BOSS に「名前 · モンスター」の形で付く）、`exclude`（載せないでと言った人。名前ではなく、小文字のユーザー名の SHA-256 だけを書く。名前を書くと、その人の名前をアプリと一緒に配ってしまうため）、`updated`（作り直した日）。金額は書かない。
- 画面に出すのは GitHub のユーザー名の形（英数字と 1 つずつのハイフン、39 文字まで）だけ。それ以外の文字列は出さない。

**作り直し方**（版を出す前に、メンテナーが手で行う）:

1. `gh auth refresh -s read:user`（支援が公開か非公開か（`privacyLevel`）を読むのに、`read:user` の権限が要る。1 回でよい）。
2. `node scripts/sponsors.mjs`（今の支援を gh で読み、`web/sponsors.json` を書く。`--dry-run` で書かずに見る）。
3. 出た名前を見てから、`web/sponsors.json` をコミットする。名前が変わらないときは、ファイルも変わらない。

- 読むのは、続いている月ごとの公開の支援だけ。非公開の支援は聞きもしない（`includePrivate: false`）。答えの `privacyLevel` が `PUBLIC` でないものも載せない。1 回きりの支援は載せない。カスタムの金額は、その金額以下でいちばん高いプランとして数える（$10 以上ならクレジット、$25 以上なら ARENA）。
- `read:user` がないと、gh の答えが誤りになる。そのときは何も書かず、`gh auth refresh -s read:user` をするように出して止まる（終わりのコード 3）。答えに `privacyLevel` がないときも、推測せずに止まる。
- 本人が「載せないで」と言ったら: `node scripts/sponsors.mjs --exclude <ユーザー名>`（一覧から外し、ハッシュを `exclude` に書く）。戻すときは `--include <ユーザー名>`。
- テストは本物の GitHub を呼ばない: `scripts/lib/sponsors-checks.mjs`（`server-test.js` から呼ぶ）が、一時フォルダに偽の gh を書いて試す。

## 更新履歴（/changelog）

- `site/changelog.html` が `site/changelog.json` を読んで並べる。新しい日を先頭に足す:
  `{ "date": "2026-12-01", "tag": "kernel-v0.4.0" か null, "items": [{ "type": "...", "ja": "...", "en": "..." }] }`
- `type` でアイコンが決まる: `swarm` `kernel` `boss` `equip` `skill` `raid` `gm`（GameMaster）`game` `phone` `ui` `fix` `speed` `start`。
- 一行は短く、動詞で終える（体言止めの見出しにしない）。
- カーネルのリリースは自動で入る: `node scripts/kernel-release.mjs pin <タグ>` が、タグの日付にリリースの1行（日本語・英語）を足す（`node scripts/site-changelog.mjs release <タグ>` だけでも足せる。同じタグなら置き換えるので二重にならない）。
- ほかの行の材料: `node scripts/site-changelog.mjs commits` が、更新履歴の一番新しい日からのコミットの件名を日付ごとに出す（ファイルは変えない）。
- トップで稼いだ色の段階は、このページにも引き継ぐ。

## 新しい版の知らせ（/latest.json）とリリース

- `site/latest.json`（`https://crunchcode.app/latest.json`）: Crunch Code のサーバーが 1 日 1 回読むファイル（`server/update.js`）。この版が、使う人の `package.json` の版より新しいと、その人の画面の上に帯が出る（[guide/start.md](guide/start.md#新しい版が出たとき)）。
  `{ "version": "0.2.0", "date": "2026-12-05", "notes": { "ja": ["…"], "en": ["…"] }, "url": "https://crunchcode.app/changelog" }`
- 手で書かず、リリースのスクリプトで書く:

  ```
  node scripts/release.mjs 0.2.0 --ja "変わったこと 1" --ja "変わったこと 2" --en "What changed 1" --en "What changed 2"
  ```

  1. `package.json` の版を書く。
  2. `site/latest.json` を書く（`--ja` と `--en` が 1 行ずつ「変わったこと」になる。`--url` でリリースノートの URL を変えられる。既定は `https://crunchcode.app/changelog`）。
  3. 更新履歴に「Crunch Code v0.2.0 を公開した」の 1 行を足す（`scripts/site-changelog.mjs` の `addAppRelease`。同じ版なら置き換える）。
  4. コミット、タグ、プッシュ、アプリの GitHub Release を作る手順を表示する。タグをプッシュしたら、表示された `site/latest.json` の日英ノートを作業場所の Markdown ファイルに保存し、`gh release create vX.Y.Z --verify-tag --notes-file "<ノートの絶対パス>"` を実行する。スクリプトの実行自体では公開しない。
- 版は `1.2.3` か `1.2.3-beta.1`。`package.json` より古い版は断る。同じ版でもう一度動かすと、3 つのファイルを書き直す（文を直すとき）。
- `--dry-run` で、書く中身を見るだけ（何も書かない）。`--date` で日付を変える（既定はこの PC の今日）。
- 版を作ったら、X に投稿する前に [release-x-image](../.crunch-code/skills/release-x-image/SKILL.md) で日英の告知画像を作る。
- 使う人に届くのは、`main` を Cloudflare Pages が出したあと。そのあと 24 時間以内に、確かめが ON のサーバーが新しい版を知る。

## 手元で見る

```
node scripts/site-serve.mjs
```

http://127.0.0.1:4173 で開く（Cloudflare Pages と同じく、知らないパスは 404.html）。

## Cloudflare に出す（Workers）

- 設定はリポジトリの一番上の `wrangler.jsonc`。出すのは `site/` だけ（`assets.directory`）。知らないパスは `site/404.html`（`not_found_handling: "404-page"`）。
- **Git 連携（Workers Builds）**: Cloudflare のダッシュボード → Workers & Pages → Create application → リポジトリを選ぶ。Project name は `crunch-code`、Build command は空、Deploy command は `npx wrangler deploy`（既定のまま）、Path は `/`。Cloudflare Access での保護は付けない（だれでも見られるサイトのため）。`main` へのプッシュで出し直す。GitHub Actions の分数は使わない。
- **CLI**: `npx wrangler deploy`（Cloudflare にログインしてから）。
- ドメイン: Worker の Settings → Domains & Routes → Add → Custom domain で `crunchcode.app`。
- `_headers` はそのまま効く（CSP は自分のファイルと Google Fonts だけを許す。iframe だけ、トレーラーの `https://www.youtube-nocookie.com` を許す）。
- 前は Pages で出す手順だった。Pages でも、Build output directory を `site` にすれば同じに出せる。

## ドメイン（crunchcode.app）

- `index.html` と `changelog.html` の `og:image` は絶対 URL（`https://crunchcode.app/assets/img/og.png`）。一部の SNS は相対パスを読まない。
- 同じ2ページに `og:url` と `<link rel="canonical">`（`https://crunchcode.app/` と `https://crunchcode.app/changelog`）。
- ドメインを変えたら、2ページのこの3つ（`og:image`・`og:url`・`canonical`）を直す。

## GitHub のリポジトリ（balaena01/crunch-code、2026-12-04 公開）

公開に合わせて直した（前の「公開前に直すところ」は済み）。

- GET: `git clone https://github.com/balaena01/crunch-code` → `cd crunch-code` → `npm start`。パネルの札は「OPEN SOURCE · MIT」で、リポジトリへのリンク。下に「Source on GitHub / GitHub でソースを見る」のボタン。
- フッター（トップと更新履歴）: 「Changelog · GitHub」。
- FAQ「無料？」: MIT ライセンスで、GitHub の balaena01/crunch-code にある、と書く。
- ロゴの下のバッジ: README と同じリンクを、GitHub の URL（`https://github.com/balaena01/crunch-code/blob/main/…`）で付けた。LICENSE、package.json のほか、node と runs on は `start.md`、telemetry は `privacy.md`。この 3 つは画面の言語で変わる（英語は `docs/en/guide/`、日本語は `docs/guide/`。`main.js` の `badge.startHref`・`badge.privacyHref`）。agents のバッジは README と同じくリンクなし。
- リポジトリの名前か既定のブランチを変えたら、`site/index.html`・`site/changelog.html`・`site/main.js` の `github.com/balaena01/crunch-code` を直す。
