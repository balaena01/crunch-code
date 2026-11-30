# Webサイト（site/）

Crunch Code の紹介サイト。依存ゼロの静的ファイル（HTML・CSS・JS）だけで、ビルドは要らない。

## 中身

- `site/index.html`: ページ。英語の文がそのまま入っていて、日本語は `main.js` の辞書で差し替える（ブラウザの言語、または右上の JA / EN）。
- `site/style.css`: アプリと同じ7段階の色（`data-tier`。白黒 → くじらの4色 → 16色 → 256色 → フルカラー → 虹 → 虹MAX）と、パネルの見た目。
- `site/main.js`: COMBO と色の段階、COLOR UP の帯、くじらのカットインとスプライト（アプリの `arena.png`）、遊べる BOSS ENCOUNTER、合成した音（最初は OFF）、粒子、アプリのピクセルアイコン。
- 色は「稼ぐ」: アリーナで打つと COMBO がたまって段階が上がり、各セクションまでスクロールしても上がる（下がらない）。ロゴ・くじら・スクショも、白黒の間は灰色。
- `site/404.html`・`site/_headers`（セキュリティヘッダーとキャッシュ）・`site/robots.txt`・`site/assets/img/og.png`（SNS 用 1200×630）。
- 画像はアプリの `web/assets/` と `docs/images/` から。大きいものは WebP にした（ロゴ 1MB → 64KB）。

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
- ドメインが決まったら、`og:image` を絶対 URL（`https://<ドメイン>/assets/img/og.png`）にする（一部の SNS は相対パスを読まない）。
