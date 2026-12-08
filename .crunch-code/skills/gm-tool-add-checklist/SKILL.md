---
name: gm-tool-add-checklist
description: GameMaster の道具（ツール）を足す・消すとき、ツールの数と名前が書かれた全部の場所（server/gm/tools.js の定義と処理、リポジトリの scripts フォルダの lib にある gm-checks.mjs の数と reads の一覧、web/js/gm.js の GM_TOOLS、web/js/locales/gmaster.js の日英の文、docs/guide と docs/en/guide の gamemaster.md の数と名前）を同じ数にそろえる手順。直す場所と今の数・あるべき数を scripts/gm-tool-touchpoints.mjs で表にし、食い違い（MISMATCH）が 0 になるまで直す。
metadata:
  crunch-icon: "🧮"
---

# GameMaster の道具を足すときの確認

道具を 1 つ足すと、数（例 42 → 43）と名前の一覧が 7 か所以上で変わる。手で数えず、`scripts/gm-tool-touchpoints.mjs` の表で直す場所を決め、最後にもう一度流して MISMATCH が 0 であることを確かめる。

## 手順

1. 足す前に、まねる道具（近い種類の既存の道具。例 読むだけなら `party_read`）を決めて、表を出す。リポジトリのフォルダで:

   ```
   node <このスキルのフォルダ>/scripts/gm-tool-touchpoints.mjs --like party_read
   ```

   - 全部 OK であることを確かめる。足す前から MISMATCH があれば、それはこの作業の前からのずれなので、ユーザーに伝える。
   - `--like` の行一覧が、新しい道具で同じように直す場所（定義・処理・モック・規則の文・検査・画面の文・ガイド）。

2. 道具を足す（編集のツールで。`sed -i` などのコマンドで書き換えない）。
   - `server/gm/tools.js`: `DEFS` に `{ name, level, description, properties }` を 1 行、`handlers` に `name: async (a = {}) => {…}`。キャラ工房の道具なら `server/gm/studio.js`。
   - `server/gm/mock.js`: テストでモックの GameMaster に呼ばせるなら、印（例 `[gm-ci-watch]`）と `call('<name>', …)`。先頭のコメントの印の一覧にも足す。
   - `server/gm/prompts.js`: GameMaster に使いどころを伝える 1 行。
   - `web/js/gm.js` の `GM_TOOLS` に名前。毎回ユーザーに聞く（`level: 'danger'` や保留カードになる）道具なら、`DEFERRABLE` にも名前。
   - `web/js/locales/gmaster.js`: `gmaster.tool.<name>`（日英）。`DEFERRABLE` に入る道具は `gmaster.ask.<name>` も日英で。

3. 検査を新しい数に合わせる: リポジトリの scripts フォルダの lib にある `gm-checks.mjs` の `T.NAMES.size === N`、`` `N tools; `` の文、`T.MCP_TOOLS.length === N`。`level: 'read'` の道具なら `const reads = [...]` にも名前を足す。新しい道具の動きの検査も足す。

4. ガイドを直す（日英を同じ中身に）: `docs/guide/gamemaster.md` の「次の N 個」と表、`docs/en/guide/gamemaster.md` の「has the N tools」と表。道具の説明の節も両方に。ネットに出る道具なら `docs/guide/privacy.md` と `docs/en/guide/privacy.md` も。

5. 確かめる。まず表をもう一度出す:

   ```
   node <このスキルのフォルダ>/scripts/gm-tool-touchpoints.mjs --tool <新しい名前>
   node --check server/gm/tools.js
   ```

   続けて、リポジトリのフォルダで次を node で流す（AGENTS.md の「テスト」の節にあるもの）:
   - リポジトリの scripts フォルダの lib にある `gm-checks.mjs` を `node --check` で（構文）。
   - リポジトリの scripts フォルダにある `check.js`（全部の構文）。
   - リポジトリの scripts フォルダにある `i18n-check.js`（日英の言葉）。

   見ること:
   - 表の MISMATCH が 0（終了コード 0）、`--tool` の一覧で `server/gm/studio.js`（キャラ工房の道具なら `server/gm/tools.js`）と任意の `server/gm/mock.js` 以外が全部 `yes`。
   - GameMaster の検査そのもの（`gm-checks.mjs`）は、リポジトリの scripts フォルダにある `server-test.js` で流れる。長いので、ユーザーに頼まれたときか CI に任せる。

## 表の読み方

- `MISMATCH`: 直す。`now` が今の値、`want` が定義から数えた値。
- `INFO`: 直さなくてよいことがある。`server/gm/mock.js` はモックで呼ぶ道具だけ、`docs/architecture.md` の「道具 N 個」は古いことがある（直すかはユーザーに聞く）。
- 道具を消すときも同じ手順。`--tool` は使わず、表の MISMATCH を 0 にする。

## しないこと

- `sed -i`・`node -e` でファイルを書き換えない（編集のツールを使う）。
- `server/index.js` を node で直接 import して数を確かめない。
- テストで本物のモデルや API を呼ばない。
- `git add -A` を使わない。コミットは頼まれたときだけ。
