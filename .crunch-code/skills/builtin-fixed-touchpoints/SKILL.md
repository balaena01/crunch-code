---
name: builtin-fixed-touchpoints
description: 組み込みの禁則事項（server/prohibitions.js の BUILTINS にある builtin:keys・builtin:skills・builtin:gamemaster など）を足す・直すとき、その id が出てくるべき場所（BUILTINS・FIXED_ERR・approvals.js のヒット・server/i18n.js の push.rule と err.rules・web/js/locales/rules.js・grimoire.js・リポジトリの scripts フォルダの lib にある rules-checks.mjs の数・docs）を、まねる元の既存項目と並べて OK / MISSING の表にする。grep を毎回組み直さずに scripts/builtin-touchpoints.mjs を使う。ファイルは変えない。
metadata:
  crunch-icon: "🛡"
---

# 組み込みの禁則事項の、直す場所を一度に出す

組み込みの禁則事項（`builtin:<名前>`）は、server・web・scripts・i18n・locales・docs に同じ id が出てくる。
この手順は、その場所の一覧を `scripts/builtin-touchpoints.mjs` で出し、MISSING を直して、検査を流すところまで。

## 1. 名前と種類を決める

- id: `builtin:<名前>`（例 `builtin:skills`）。`rules.builtin.<名前>` の文の鍵にもこの名前を使う。
- 固定（fixed）かどうか: 固定の項目は、フォルダごとに無効にできない（`fixed: true`、`server/prohibitions.js` の `FIXED_ERR` と `server/i18n.js` の `err.rules.*` が要る）。今の固定は `builtin:keys` と `builtin:gamemaster`。
- `BUILTIN_FIXED`（`server/prohibitions.js`）は `builtin:keys` の1つだけを指す定数。新しい固定項目を足しても、ここは変えない。固定かどうかは BUILTINS の行の `fixed: true` で決まる。
- まねる元: 固定なら `builtin:gamemaster`、固定でなければ `builtin:skills`（スクリプトの既定）。

## 2. 一覧を出す（読むだけ）

リポジトリのルートで:

```
node <このスキル>/scripts/builtin-touchpoints.mjs --id builtin:<名前> [--fixed] [--like builtin:gamemaster]
```

- まだ BUILTINS に無い id のときは `--fixed` を付けて固定として調べる（付けないと、固定の場所を出さない）。
- 出力の part 1 は決まった場所、part 2 は `--like` の項目か新しい項目の名前が出る server・web/js・scripts・docs の全ファイル。
- 各行: `OK / MISSING / CHECK`、`見つけた数/要る数`、場所（`file:line`）。MISSING・CHECK の行は「copy from」に、まねる元の行を出す。
- 終了コード: part 1 の MISSING が 0 なら 0、1つでもあれば 1（part 2 の CHECK だけでは 0）。
- `--json` で同じ内容を JSON にする（結果を残すとき）。

## 3. 一覧の行を読んで印を確かめる

- part 1 の MISSING は、全部直す。
  - BUILTINS の行（id・text・paths・reads・fixed）
  - `server/approvals.js` の頭のコメント（何を守るか）と、ヒットを返す関数（`id: '<id>'`）
  - `server/i18n.js` の `push.rule.<id>`（日本語と英語で2行）
  - `web/js/locales/rules.js` の `rules.builtin.<名前>`（日本語と英語で2行）
  - 固定なら: `FIXED_ERR` の行と、その `err.rules.*` の日英2行
- `builtins.length === N (BUILTINS has M)` が MISSING なら、リポジトリの scripts フォルダの lib にある rules-checks.mjs の数を、BUILTINS の数に合わせる。
- part 1 の CHECK（GRIMOIRE の固定の注記）は、`web/js/grimoire.js` が id ごとに注記を選ぶ所。専用の注記（`rules.gm.builtin*Note`）が要るときだけ足す。
- part 2 の CHECK は、まねる元だけが出てくるファイル。行を読んで、その項目に固有の話なら直さない（例: `server/gm/folder-guard.js` は builtin:gamemaster だけのもの）。
- スクリプトが見ない場所: `server/approvals.js` の `builtinHits` の配列に、新しいヒットの関数を足したか。`grep -n "function builtinHits" -A4 server/approvals.js` で目で確かめる。

## 4. 直したあとの検査

1. もう一度 `node <このスキル>/scripts/builtin-touchpoints.mjs --id builtin:<名前>` を流し、part 1 の MISSING が 0 か見る。
2. リポジトリの scripts フォルダにある check.js（構文）と i18n-check.js（日英の鍵）を、リポジトリのルートで node で流す。
3. GameMaster の検査は、run-tests スキルの gm-run.mjs で流す（`--mode unit`、通ったら `--mode server`。使い方は run-tests スキルの SKILL.md）。禁則・鍵・スキルの検査（rules-checks・keys-checks・skills-checks）は `server-test.js` に入っているので、run-tests スキルの手順で一時環境で流す。
4. 出力はセッションの作業場所（scratch）に保存し、終了コードと FAIL の行を報告に書く。

## しないこと

- `.crunch-code/prohibitions.json`、AGENTS.md、CLAUDE.md を書き換えない（組み込みの禁則事項そのもの）。
- データフォルダの鍵のファイル（config.json など）を開いて確かめない。
- `server/index.js` を node で直接 import しない。
- ポート 3939 のサーバーを止めない・再起動しない。
- docs/guide を直したら docs/en/guide も同じ中身に直す。
