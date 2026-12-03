# Webサイト（site/）

Crunch Code の紹介サイト。依存ゼロの静的ファイル（HTML・CSS・JS）だけで、ビルドは要らない。

## 中身

- `site/index.html`: ページ。英語の文がそのまま入っていて、日本語は `main.js` の辞書で差し替える（ブラウザの言語、または右上の JA / EN）。
- `site/style.css`: アプリと同じ7段階の色（`data-tier`。白黒 → くじらの4色 → 16色 → 256色 → フルカラー → 虹 → 虹MAX）と、パネルの見た目。
- `site/main.js`: COMBO と色の段階、COLOR UP の帯、くじらのカットインとスプライト（アプリの `arena.png`）、遊べる BOSS ENCOUNTER、合成した音（最初は OFF）、粒子、アプリのピクセルアイコン。
- 色は「稼ぐ」: アリーナで打つか叩くと COMBO がたまって段階が上がり、各セクションまでスクロールしても上がる（下がらない）。ロゴ・くじら・スクショも、白黒の間は灰色。
- アリーナを叩くと、アプリと同じ TAP RUSH（1秒以内に続けて叩くと RUSH ×1.5 → BARRAGE ×2 → FEVER ×3 → OVERDRIVE ×4 → GOD HAND ×6）。押し返し・光・数字・音の重ね方もアプリに合わせてある。iPhone のダブルタップ拡大は止めてある。
- `site/404.html`・`site/_headers`（セキュリティヘッダーとキャッシュ）・`site/robots.txt`・`site/assets/img/og.png`（SNS 用 1200×630）。
- 画像はアプリの `web/assets/` と `docs/images/` から。大きいものは WebP にした（ロゴ 1MB → 64KB）。`docs/images/` の PNG からは `ffmpeg -i <png> -c:v libwebp -quality 84 <webp>` で作る（`party-select.webp` = `feature-party.png`、`prohibited.webp` = `feature-rules.png`）。
- ロゴの下のバッジ: README と同じ7つを `site/assets/img/badges/` に置いた（CSP の `img-src 'self' data:` で、外の画像は読めないため）。README のバッジを変えたら、README の URL（`&amp;` は `&` に直す）を `curl` で作業場所に落とし、`<script>`・`<foreignObject>`・外を指す `href` や `url(http…)`・外のフォントがないことを確かめてから、同じ名前で置き換える。白黒の間は、ロゴと同じく灰色。
- ボス戦の欄: 遊べる BOSS ENCOUNTER のコマンドのボスには、少しあとに「何をするコマンドか」の1行が出る（アプリの裏方モデルの1行と同じ見せ方）。その下に、禁則事項の警告のスクショ。

## 更新履歴（/changelog）

- `site/changelog.html` が `site/changelog.json` を読んで並べる。新しい日を先頭に足す:
  `{ "date": "2026-12-01", "tag": "kernel-v0.4.0" か null, "items": [{ "type": "...", "ja": "...", "en": "..." }] }`
- `type` でアイコンが決まる: `swarm` `kernel` `boss` `equip` `skill` `raid` `game` `phone` `ui` `fix` `speed` `start`。
- 一行は短く、動詞で終える（体言止めの見出しにしない）。
- カーネルのリリースは自動で入る: `node scripts/kernel-release.mjs pin <タグ>` が、タグの日付にリリースの1行（日本語・英語）を足す（`node scripts/site-changelog.mjs release <タグ>` だけでも足せる。同じタグなら置き換えるので二重にならない）。
- ほかの行の材料: `node scripts/site-changelog.mjs commits` が、更新履歴の一番新しい日からのコミットの件名を日付ごとに出す（ファイルは変えない）。
- トップで稼いだ色の段階は、このページにも引き継ぐ。

## 手元で見る

```
node scripts/site-serve.mjs
```

http://127.0.0.1:4173 で開く（Cloudflare Pages と同じく、知らないパスは 404.html）。

## Cloudflare Pages に出す

- **Git 連携**: Cloudflare のダッシュボード → Workers & Pages → Create → Pages → リポジトリを選ぶ。Framework preset は None、Build command は空、Build output directory は `site`。
- **CLI**: `npx wrangler pages deploy site --project-name crunch-code`。
- `_headers` はそのまま効く（CSP は自分のファイルと Google Fonts だけを許す）。

## 公開前に直すところ

- リポジトリを公開したら、GET の `git clone` の URL と「COMING SOON」の表示を見直す。
- リポジトリを公開したら、ロゴの下のバッジに README と同じリンク（LICENSE、docs/guide/start.md、package.json、docs/guide/privacy.md の GitHub の URL）を付ける。今は 404 になるので、リンクを付けていない（AI Slop のバッジだけ、作者のページにつないである）。
- ドメインが決まったら、`og:image` を絶対 URL（`https://<ドメイン>/assets/img/og.png`）にする（一部の SNS は相対パスを読まない）。
