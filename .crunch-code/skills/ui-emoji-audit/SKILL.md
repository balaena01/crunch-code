---
name: ui-emoji-audit
description: Crunch Code の画面のコード（web/js・html・css、server、canvas の fillText、locales の文言）から絵文字を探し、web/js/icons.js の絵文字→ピクセルアイコンの表に無いものを行番号つきで出す。UI に絵文字が残っていないか確かめたいとき、絵文字をピクセルアイコンに置き換えるときに使う。走査のスクリプトを毎回自分で書かずに scripts/emoji-audit.mjs を使う。
metadata:
  crunch-icon: "🔍"
---

# UI に残る絵文字を探して、ピクセルアイコンに置き換える

アプリのボタン・ラベル・QUEST LOG の行には、絵文字を出さない。出すのはピクセルアイコンか、ただの記号だけ。
LOG の中身（AI の返事、ユーザーの文、コード）は絵文字のままでよい。

しくみ:
- `web/js/icons.js` の `EMOJI` の表に載っている絵文字は、ページの上では `iconize` が自動でアイコンに替える（`MARKS` は記号のままで、明示のアイコン枠でだけ使う）。
- 表に無い絵文字は、そのまま色つき絵文字で出る。
- canvas には `iconize` が届かない。`fillText` に絵文字を渡すと、表に載っていても色つき絵文字で出る。canvas では `web/js/arena-common.js` の `glyph()` / `glyphText()` を使う。

## 手順

走査のスクリプトは、このスキルのフォルダの scripts/emoji-audit.mjs。下の `<skill>` は、このスキルのフォルダのこと。
コマンドはリポジトリのいちばん上のフォルダで流す（別の場所で流すときは `--root <リポジトリ>`）。スクリプトはファイルを書き換えない。

1. 画面のコードで、表に無い絵文字を出す。
   `node <skill>/scripts/emoji-audit.mjs web`
   出力は `ファイル:行  絵文字 NO-ICON  | その行`。最後の行は `TOTAL <数>`。
2. サーバーが画面に送る文字も同じように見る。
   `node <skill>/scripts/emoji-audit.mjs server`
3. canvas に絵文字を直接書いている行を出す（表に載っていても対象）。
   `node <skill>/scripts/emoji-audit.mjs canvas`
   変数ごしに渡している場合は出ない。`fillText(` の近くで、絵文字を持つ変数（ラベル、アイコン名）を目で確かめる。
4. locales の文言の絵文字を出す。行にキーがつく。
   `node <skill>/scripts/emoji-audit.mjs locales`（表に載っているものも見るときは `--all`）
   キーの使われ方を `Grep` で確かめて、分ける:
   - LOG の中身に入る文言 → そのまま残す。
   - ボタン・ラベル・トースト・QUEST LOG の行 → 置き換える対象。
5. 置き換える。
   - 合うアイコンが `ICONS` にある → `EMOJI` の表に `'絵文字': 'アイコン名'` を足すだけでよい。
   - 無い → `ICONS` に新しいピクセルアイコンを足し、`EMOJI` の表にも足す。まわりのアイコンと同じ書き方（文字の行で描く）にする。
   - canvas の行 → `g.fillText(...)` を `glyph()`（アイコン1つ）か `glyphText()`（文字とアイコンの混ざった行）に替える。
   - `title`・通知・`<option>` など文字しか出せない所 → `plain()` で絵文字を外す。
   - `☰`、`★`、`✓`、`↯`、`✧` のような記号は、絵文字ではなく記号として残してよい。残すか替えるかは、まわりの画面に合わせて決める。
   - 画面の文字を変えたら、`web/js/locales/` の日本語と英語の両方を直す。
6. run-tests のスキルで、テストを流す。流すのは、構文のテスト・言葉のテスト（日本語と英語がそろっているか）。canvas や arena.js を変えたときは、ARENA の演出のテストも流す。コマンドはリポジトリの AGENTS.md の「テスト」にある。
7. 手順 1〜4 をもう一度流し、`TOTAL` が残してよいものの数だけになったことを確かめる。
   残りゼロを確かめるだけなら `--strict` をつける（何か出ると終了コード 1）。
8. 見た目を確かめたいときは、screen-check のスキルでスクリーンショットを撮る。

## しないこと

- 走査のスクリプトを自分で書き直さない。足りない所があれば、このスキルの scripts/emoji-audit.mjs を直す。
- LOG の中身（`.md`、`.msg-body`、`pre`、`code` など、icons.js の `KEEP`）の絵文字を消さない。
- `web/js/icons.js` の `iconize` / `KEEP` のしくみを、置き換えのついでに変えない。
- 一時ファイルをリポジトリの中に作らない。
