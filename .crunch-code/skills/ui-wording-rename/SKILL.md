---
name: ui-wording-rename
description: 画面の言葉を言い換えるとき（例「預ける」→「承認保留」、deferred → held approval）、旧い語の出てくる行を web/js/locales・server/i18n.js・docs/guide・docs/en/guide から一度に集め、ファイル・行・日英のどちら側か・種類（画面の文 / キー名 / コメント / 逆の言語 / 残す例外）つきの表にする。書き換えのあと --check で残りが無いかを確かめる。grep を毎回組み直さずに scripts/term-scan.mjs を使う。ファイルは変えない。
metadata:
  crunch-icon: "🔍"
---

# 画面の言葉を日英・文書まで一括で言い換える

`scripts/term-scan.mjs` は読むだけ。書き換えは編集のツールで、表の行ごとに行う。

## 1. 言い換え表を作る

作業場所（scratch）に `rename.json` を作る。形は `rename.example.json` と同じ。

- `terms`: 言い換える語ごとに1つ。`old.ja` と `old.en` に旧い語を活用形まで全部（「預ける」「預けて」「預かった」、`deferred` `Deferred`）。`new.ja` と `new.en` に新しい語。
- `keep`: 残す行。別の意味で使う同じ語（例 CrunchServer の「パートナー」）や、変えないキー名を書く。`line` は行に含まれる文字、`file` はパスの頭（省略可）、`term` は語の id か `*`。

英語の語は単語の区切りで探す（`partner` は `partners` に当たらない。複数形は別に書く）。

## 2. 旧い語の出てくる行を表にする

リポジトリのフォルダで:

```
node <このスキル>/scripts/term-scan.mjs --table <scratch>/rename.json > <scratch>/before.md
```

語を1つ試すだけなら `--term 預ける --term deferred`。README も見るときは `--extra README.md --extra README.ja.md`。

表の kind:

- `TEXT`: 画面か文書の文。言い換える。
- `WRONG`: 日本語の側に英語の語、英語の側に日本語の語。文書のリンクやアンカーのこともあるので、行を見て決める。
- `KEY`: キー名（`'gmaster.card.deferred':`）の中だけ。キー名は変えない。変えるときは、そのキーを使う web/js と server も全部直す（頼まれたときだけ）。
- `COMMENT`: locales のコードコメント。英語のまま、意味が変わったときだけ直す。
- `KEEP`: `keep` に当たった行。

## 3. 表の行ごとに書き換える

- 同じ画面に出る語は1つにそろえる。英語は日本語と同じものを指す語にする。
- locales は ja と en の両方を直す。server/i18n.js も ja と en の両方。
- docs/guide を直したら docs/en/guide も同じ中身に直す（guide-en-translate スキルがある）。
- 文は短く、比喩を使わない（AGENTS.md の「書き方」）。
- 残す行が見つかったら、`rename.json` の `keep` に足す。

## 4. 残りを確かめる

```
node <このスキル>/scripts/term-scan.mjs --table <scratch>/rename.json --check
```

そのあと、リポジトリの scripts フォルダにある i18n-check.js を node で流し、日英の言葉がそろっているかを確かめる。

- `CHECK: OK`（終了コード 0）なら、TEXT と WRONG に旧い語は残っていない。
- `CHECK: FAIL n` なら、表に残った行を直すか、残す理由があれば `keep` に足す。
- キー名やコメントも消したいときは `--strict`。
- 報告には before と after の SUMMARY 行（open・kept・text・wrong・names の数）を並べる。

## しないこと

- `sed -i` や `node -e` で一括置換しない。行ごとに編集のツールで直す。
- 頼まれた語の外の言い回しを、ついでに直さない。
- 表やログをリポジトリの中に置かない（scratch に置く）。
