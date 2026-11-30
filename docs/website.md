# Webサイト（site/）

Crunch Code の紹介サイト。依存ゼロの静的ファイル（HTML・CSS・JS）だけで、ビルドは要らない。

## 中身

- `site/index.html`: ページ。英語の文がそのまま入っていて、日本語は `main.js` の辞書で差し替える（ブラウザの言語、または右上の JA / EN）。
- `site/style.css`: アプリと同じ7段階の色（`data-tier`。白黒 → くじらの4色 → 16色 → 256色 → フルカラー → 虹 → 虹MAX）と、パネルの見た目。
- `site/main.js`: COMBO と色の段階、COLOR UP の帯、くじらのカットインとスプライト（アプリの `arena.png`）、遊べる BOSS ENCOUNTER、合成した音（最初は OFF）、粒子、アプリのピクセルアイコン。
- 色は「稼ぐ」: アリーナで打つと COMBO がたまって段階が上がり、各セクションまでスクロールしても上がる（下がらない）。ロゴ・くじら・スクショも、白黒の間は灰色。
- `site/404.html`・`site/_headers`（セキュリティヘッダーとキャッシュ）・`site/robots.txt`・`site/assets/img/og.png`（SNS 用 1200×630）。
- 画像はアプリの `web/assets/` と `docs/images/` から。大きいものは WebP にした（ロゴ 1MB → 64KB）。

## RAID REPLAY（本物の記録の再生）

- 本物の RAID の記録を2回分、タブで切り替えて再生する（EPISODE 1 = `site/assets/raid-replay.json`、EPISODE 2 = `site/assets/raid-replay-dodge.json`）。中身は記録から作る:

```
node scripts/site-raid-replay.mjs ~/.crunch-code/orchestrator/runs/<run> [english.json] [出力名]
```

- 入るのは、タスク名・モデル名・道具の名前とファイル名（パスは入れない。コマンドの中のパスも最後の部分だけにする）・BOSS の場面・判定（不合格ならレビュー役の理由も）・マージ・カーネルの手の数・報告の最初の1文だけ。最後に `paths: none` と出ることを確かめる。
- `english.json` は英語ページ用の訳（`{ "objective": "...", "titles": { "t1": "..." }, "reasons": { "t2": "..." }, "summary": "..." }`）。`出力名` は `site/assets/` の下のファイル名（省略すると `raid-replay.json`）。
- EPISODE 1（全員合格）: Codex（GPT-6.2-Sol）が calc.js に mul を足し、Claude Code（Sonnet 5.5）がテストを書き、Claude Code がレビュー。強制モードでカーネルが 135 手を確認・拒否 0、マージ済み。MANUAL で人がパーティーを選んでいた待ちは縮めてある（作業が始まってからの時間は本物のまま）。
- EPISODE 2（BOSS で断った回）: div を足してテストを「動かして確かめて」と頼み、`node --test` を BOSS で断った。テストは「通るか確かめていない」と判定されて t1 だけマージ（2/3）。Codex は途中で止まり、Claude Code が t1 をやり直した。カーネルは 111 手を確認・拒否 0。ボス戦の欄の「本物の記録で、コマンドを断った回を見る」から開く。
- 再生は、長い待ちを縮めて全体が約 20 秒になるように速める。セクションが見えたら自動で始まる。

## 更新履歴（/changelog）

- `site/changelog.html` が `site/changelog.json` を読んで並べる。新しい日を先頭に足す:
  `{ "date": "2026-12-01", "tag": "kernel-v0.4.0" か null, "items": [{ "type": "...", "ja": "...", "en": "..." }] }`
- `type` でアイコンが決まる: `swarm` `kernel` `boss` `equip` `phone` `ui` `fix` `speed` `start`。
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
- ドメインが決まったら、`og:image` を絶対 URL（`https://<ドメイン>/assets/img/og.png`）にする（一部の SNS は相対パスを読まない）。
