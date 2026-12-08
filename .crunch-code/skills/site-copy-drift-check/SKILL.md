---
name: site-copy-drift-check
description: サイト（site/index.html・site/main.js の JA/EN の文・site/changelog.json）の機能の説明・画面の名前・数字が、docs/guide・README と最近のコミットに合っているかを確かめる。サイトを直す前、機能を足したあと「サイトに書いてあることが古くないか」を調べるときに使う。git log と grep を毎回手で組まずに scripts/site-drift.mjs を使う。ファイルは変えない。
metadata:
  crunch-icon: "🔍"
---

# サイトの文言を、ガイドと最近のコミットに照らして確かめる

このスキルは調べるだけ。サイトやガイドの書き換えは、ユーザーが頼んだときに別に行う。

## 1. 食い違いの候補を出す

リポジトリのフォルダで流す。

```
node <このスキル>/scripts/site-drift.mjs
```

- 比べる起点は、最後に site/ を変えたコミット。別の起点にするときは `--since <コミット>`。
- 1つの区切りだけ見るときは `--section commits|missing|siteonly|numbers`。

出る行は4種類。

| 行 | 意味 | することの目安 |
|---|---|---|
| `COMMIT` | 起点のあとで web/・server/・docs/guide/・README.md を変えたコミット。`[guide]` はガイドも変えたもの | サイトに書くべき新しい機能かを決める |
| `NOT-ON-SITE` | そのコミットの件名にある画面の名前（大文字の語、GameMaster のような名前）で、site/ に一度も出ないもの | サイトに足すか、足さなくてよいかを決める |
| `SITE-ONLY` | site/ にある大文字の語で、docs/guide・README・docs/en/guide・web/js/locales のどれにも無いもの | 名前が変わった・消えた機能の説明が残っていないかを見る |
| `NUMBER` | site/ の「数＋単位」（`試用の 10 個`、`9つ`）で、ガイドの同じ語の近くの数と違うもの | どちらが今の正しい数かをコードかガイドで確かめる |

## 2. 候補を確かめる

スクリプトの行は候補で、全部が直す所ではない。

- `SITE-ONLY` には、サイトだけの見出しや演出の文字（`POCKET`、`TAP THE ARENA TOO`、`GET CRUNCH CODE` など）も出る。前回と同じ語は飛ばしてよい。
- `NUMBER` は、ガイドの行（`||` の右）を開き、同じものを数えているかを見る。「ほかの試用の 10 個」と「試用の 11 個」のように、数えている範囲が違うだけのこともある。
- 1 と 2 は比べない。changelog.json は過去の日の記録なので、数字を比べない（古い日の数字を今の数に直さない）。
- 機能の説明の中身（何をするか）は、スクリプトでは比べられない。`COMMIT` の行のうち `[guide]` のものは、ガイドの変わった所を読む。

```
git show <コミット> -- docs/guide/
```

その説明に当たる site/main.js の JA の行と、site/index.html の英語の行を探して読み比べる（PowerShell なら `Select-String` か `rg -n`）。

```
rg -n "<語>" site/index.html site/main.js site/changelog.json
```

## 3. 表にまとめる

最後に、直す所を表にしてユーザーに見せる。

| ファイル:行 | 今の文 | ガイド・コードでは | 直し方 |
|---|---|---|---|

- 英語の文は site/index.html、日本語の文は site/main.js の `JA`、英語だけの差し替えは `EN` にある。片方だけ直さない。
- 更新履歴に足す行の材料は、リポジトリの scripts フォルダにある site-changelog の `commits`（使い方は docs/website.md）。
- サイトを直したあとの見た目は、screen-check スキルの「サイト（site/）」の手順で撮る。

## しないこと

- このスキルの中で site/ や docs/ を書き換えない。
- サイトを見るためにポート 3939 のサーバーを使わない。
