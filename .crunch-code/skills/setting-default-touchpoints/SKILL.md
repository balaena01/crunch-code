---
name: setting-default-touchpoints
description: 設定のキー（例 GUILD → SETTINGS の linkIgnoredDirs）の初めの値（既定値）を変えるとき、そのキーと画面の言葉が出てくる場所を server・web/js・locales・docs（日英）・scripts から一度に集め、「既定値 / 画面の既定値 / 読む移行（空の値・古い v）/ 保存の検査 / 使う所 / 画面 / 言葉 / 文書 / テスト」の印をつけた表にする。保存済みの設定ファイルの今の値も、読むだけで確かめる。grep を毎回組み直さずに scripts/setting-touchpoints.mjs を使う。ファイルは変えない。
metadata:
  crunch-icon: "⚙"
---

# 設定の初めの値を変えるとき、触る場所を一度に洗う

設定のキーは、既定値・保存値を読み直す移行・画面の既定値・言葉・文書の日英・テストに分かれて出てくる。
この手順は、その場所を `scripts/setting-touchpoints.mjs` で1つの表にし、直して、場所に合う検査を流すところまで。
禁則やツールの数を直すときは、このスキルではなく `builtin-fixed-touchpoints`・`gm-tool-add-checklist` を使う。

## 1. 場所の表を出す（読むだけ）

リポジトリのルートで:

```
node <このスキル>/scripts/setting-touchpoints.mjs --name <設定の名前> --also "<画面の言葉 ja>" --also "<画面の言葉 en>" --also <既定値の定数名>
```

- 例: `--name linkIgnoredDirs --also "共有するフォルダ" --also "Shared folders" --also SHARED_DIRS_DEFAULT`
- 画面の言葉は `web/js/locales/` で先に探す。キー名は locales や docs に出ないことが多いので、`--also` が要る。
- 既定値が定数（`SHARED_DIRS_DEFAULT` など）のときは、定数名も `--also` に入れる。定義の行が出る。
- `docs/internal` も見るときは `--internal`。

## 2. 表を読んで、直す場所を分ける

役の印:

| 印 | 意味 |
|---|---|
| DEFAULT | server の既定値（例 `server/orchestrator/store.js` の `DEFAULT_CONFIG`） |
| UI-DEFAULT | 画面が設定を読む前に使う既定値（例 `web/js/guild-common.js`） |
| MIGRATE | 保存値を読んで直す所（空の値・古い `v` の判定。例 `store.js` の `oldEmpty`、`CONFIG_V`） |
| SAVE | 保存の前の検査・整え（`throw keyed(...)`、`clean...`） |
| USE / UI | 値を使う所（server）・画面で表示や入力をする所（web） |
| LOCALE / DOC-ja / DOC-en / TEST | 言葉・日英の文書・テスト |

- `#` はコメントの行。`(word)` は `--also` の言葉だけで見つかった行。
- 印は行の文字から推した目安。例えば `web/js/guild.js` の見本データの `v: 1` は MIGRATE と出る。行を開いて確かめる。
- 最後の `WARN` は、見つからなかった役（MIGRATE が無い、DOC-ja だけで DOC-en が無い、など）。

既定値を変えるときに考えること:

1. DEFAULT と UI-DEFAULT を同じ値にする。
2. 前の既定値のまま保存された値（空の配列など）を、ユーザーの選んだ値と区別できるか。できないなら、設定の版（`v`、`CONFIG_V`）を1つ上げ、古い版の値だけを MIGRATE で新しい既定値に読み替える。新しい版で保存された空の値は、そのまま空にする。
3. 文書の既定値の文（DOC-ja と DOC-en）を同じ中身に直す。

## 3. 保存済みの設定を、読むだけで確かめる

```
node <このスキル>/scripts/setting-touchpoints.mjs --name <設定の名前> --config <データフォルダ>/orchestrator/config.json
```

- 出すのは `v` とそのキーの値だけ。ファイルは書き換えない。
- データフォルダ直下の `config.json`・`push.json`・`env.json`・`signin.json`・`page-pass.json`・`crunch-server.json` はキーのファイルなので、スクリプトは読まずに `REFUSED` を出す。手で開くこともしない。
- 今の値が移行の対象（例 `v = 1` で空の配列）なら、直したあとの読み込みで新しい既定値になるはず。テストで同じ形を作って確かめる（手順 4）。

## 4. 直した場所に合う検査を流す

表の最後に、見つかった場所に合う検査が出る。どれもリポジトリの scripts フォルダにある検査:

- check.js（構文。いつも）
- server-test.js に `--orch` を付けて（`server/orchestrator/`・`server/swarm/`・`web/js/guild*` を直したとき）
- server-test.js（ほかの `server/` を直したとき）
- i18n-check.js（`web/` や locales を直したとき）

- テストは一時の環境で流す（`run-tests` スキル）。ポート 3939 のサーバーには当てない。止めない。
- 移行を足したら、リポジトリの scripts フォルダの server-test.js に「古い版の空の値 → 新しい既定値」「新しい版の空の値 → 空のまま」「古い版でも中身のある値 → そのまま」の3つを入れる。
- `docs/guide` を直したら `docs/en/guide` も直す（`guide-en-translate` スキル）。
- 流した検査と終了コードを、報告に書く。

## しないこと

- 本物のデータフォルダの設定ファイルを書き換えない。値を試すのはテスト用のサーバーとデータフォルダ（`CRUNCH_DATA_DIR`）で。
- キーのファイルを読まない・表示しない。
- 頼まれた設定キーの外のファイルを直さない。
