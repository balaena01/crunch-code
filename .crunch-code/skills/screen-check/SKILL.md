---
name: screen-check
description: Crunch Code の画面を、テスト用のサーバーとヘッドレスの Chrome / Edge でスクリーンショットに撮って確かめる。画面（web/）を変えたあと、見た目・はみ出し・スマホ幅を確かめたいときに使う。スクリーンショットのスクリプトを自分で書かずに `npm run shot` を使う。キャラ工房（GUILD → CHARACTERS と、自作キャラのセッション）は、キャラを先に作る scripts/studio-shot.mjs で撮る。画面の動き（スクロール位置・ボタンの状態・キー操作の結果）を最後のコミットと比べるときは、DOM を前後で読む scripts/dom-compare.mjs を使う。
metadata:
  crunch-icon: "📸"
  crunch-color: "#4fd8ff"
---

# 画面確認（screen-check）

画面の見た目を確かめるときは、スクリプトを書かずに `npm run shot` を使う。テスト用のサーバー（偽の AI、一時的なデータフォルダ）を自分で立てて撮り、終わったら止める。本物のモデルは呼ばない。

## 使い方

```sh
npm run shot -- --phone --desk --query guild=skills --out <作業場所>
```

- 撮った PNG のパスが1行ずつ出る。そのファイルを読んで確かめる。
- `--out` には、Crunch Code が伝えた作業場所（スクラッチ）を渡す。リポジトリの中には置かない。省くと OS の一時フォルダに新しいフォルダができる。
- ポートは最初 3944。**3939 は使わない**（毎日使っている本番。スクリプトも断る）。

## よく使うオプション

| オプション | 意味 |
|---|---|
| `--phone` / `--desk` / `--size 1280x800` | 大きさ。いくつでも並べられる（1つにつき1枚） |
| `--query guild=skills` | ページの `?` の後ろ。`guild=<タブ>`、`options=sound`、`grimoire`、`boss=...` など（`web/js/main.js` の末尾） |
| `--prompt "テキスト"` | 先にセッションを作って指示を送り（モックのモデル）、ターンが終わるか BOSS が出るまで待つ |
| `--click "#btn-guild"` | 開いたあとに押す（何回でも、順に） |
| `--wait 2500` / `--wait .gd-tabs` | 撮る前に待つ（ミリ秒、または CSS で要素が出るまで） |
| `--lang en` | 画面の言語（最初は ja）。画面を直したら英語でも撮る |
| `--attach --port 3945` | もう立っているテスト用サーバーを使う（止めない） |
| `--name guild` | ファイル名の頭 |

## 手順

1. 直した画面が出る `--query` / `--click` / `--prompt` を決める。
2. `--phone --desk` で撮る。英語の画面も見るなら `--lang en` でもう一度。
3. PNG を読み、はみ出し・横スクロール・切れた文字・重なりを見る。
4. 全部の画面を機械的に調べたいときは `npm run sweep`（時間がかかる）。

## キャラ工房（GUILD → CHARACTERS）を撮る

`npm run shot -- --query guild=characters` だけでは、組み込みのキャラ（くじら、エレナ）しか出ない。組み込みのキャラには「工房を開く」ボタンが無いので、工房の画面も撮れない。撮影スクリプトを自分で書かずに `scripts/studio-shot.mjs` を使う。このスクリプトは次を順に行う。

- テスト用サーバー（偽の AI、一時的なデータフォルダ）をポート 3946 で立てる。
- API（`POST /api/characters`）で自作のキャラを作る。`--ref` を付けると、最初のキャラに参照画像の PNG を入れる。
- `npm run shot` と同じスクリプト（リポジトリの shot.mjs）を `--attach` で動かし、CHARACTERS タブ（`--wait .gd-char`）と最初のキャラの工房（`#<セッション id>`、`--wait .st-head`）を撮る。言語ごとに1回ずつ。
- 最後に、自分で起動したプロセス ID だけを止め、一時フォルダを消す。

手順:

1. 試しに流して、やることの順番を見る（何も起動しない）。リポジトリのフォルダで実行する。

   ```sh
   node <このスキル>/scripts/studio-shot.mjs --out <作業場所>/shots --char テストキャラ --char 二人目 --ref web/icons/icon-192.png --dry-run -- --phone --desk
   ```

2. `--dry-run` を外して実行する。PNG のパスが1行ずつ出る（`chara-list-ja-desk.png`、`chara-studio-ja-phone.png` など）。最後の行が `done` なら成功、`N failed` なら終了コード 1。
3. PNG を読む。一覧ではカードの並び・ボタンの文字の切れ・「新しいキャラ」のカードを、工房では 1〜5 の段の見出し・参照画像の枠・下の入力欄との重なりを見る。日本語と英語の両方を見る。
4. 片方だけでよいときは `--only list` か `--only studio`。言語は `--langs ja` で絞る。`--` の後ろは `npm run shot` のオプションとしてそのまま渡る（例 `-- --phone --wait 2500`）。
5. 結果（どの PNG で何を見たか、崩れていた所）を、返事か作業メモに書く。

描く AI の表示（Codex・Grok Build は「使える」、Gemini CLI は「拡張がない」）は偽の CLI での値。本物のログイン状態ではない。絵を描かせる操作（試し描き・本番）はしない。

## 画面の動きを、変更の前と後で比べる（DOM 検査）

スクロール位置を保つ修正などは、スクリーンショットでは差が見えない。同じ検査を、最後のコミット（前）と作業中のフォルダ（後）に流し、DOM から読んだ値を「前 → 後」で並べる。コピーやサーバーを自分で用意せずに `scripts/dom-compare.mjs` を使う。このスクリプトは次を順に行う。

- `git archive HEAD` で、最後のコミットの `server/`・`web/`・`scripts/`・`package.json` を一時フォルダにコピーする（前の基準。まだコミットしていない変更は入らない）。
- 前と後のそれぞれに、テスト用サーバー（偽の AI、一時的なデータフォルダ）とヘッドレスのブラウザを立てる。ポートは前が `--port`（既定 3947）、後がその次の番号。3939 は断る。
- 両方で同じ検査ファイル（`--check`）を流し、返した値を1行ずつ「前 → 後」と `same` / `CHANGED` で出す。
- 最後に、自分で起動したプロセス ID だけを止め、一時フォルダを消す。

手順:

1. 例の検査ファイル `scripts/check-example.mjs` を作業場所にコピーし、確かめたい値を返すように書き換える。検査ファイルは `export default async (h) => ({ 名前: 値, ... })` の形。`h` で使えるもの:
   - `E(js)`: ページで js を動かし、値を返す（例 `E("document.getElementById('transcript').scrollTop")`）。
   - `click(css)`、`key(名前, css)`（Enter、Escape、Tab、ArrowUp、PageUp、Home、End、1文字など）、`type(文字, css)`、`scroll(css, 数 か "bottom")`。
   - `waitFor(css)`、`sleep(ms)`、`sid`（`--prompt` で作ったセッション）、`side`（`before` / `after`）。
   - 値は数・文字・true/false にする。**読む前に `waitFor` で、読む要素が出るのを待つ**。待たないと、変更ではなく描くタイミングで値が変わる。
2. 試しに流して、やることの順番を見る（何も起動しない）。リポジトリのフォルダで実行する。

   ```sh
   node <このスキル>/scripts/dom-compare.mjs --check <作業場所>/check.mjs --prompt "make a test file" --dry-run
   ```

3. `--dry-run` を外して実行する。最後の行が `done` なら成功、`failed` なら終了コード 1（どちらかの側が動かなかった）。
4. `CHANGED` の行を見る。直したかった値が変わり、ほかの値が `same` のままかを確かめる。`page error (before|after)` の行も見る。
5. 検査を直したら、手順 3 をもう一度流す。検査スクリプトを1から書き直さず、同じファイルを直す。
6. 結果（どの値が「前 → 後」でどう変わったか）を、返事か作業メモに書く。

よく使うオプション: `--phone`（スマホ幅）、`--query guild=skills`、`--hash <セッション id>`、`--lang en`、`--rev <コミット>`（HEAD 以外を前にする）、`--before <フォルダ>`（作ってあるコピーを使う）、`--only before|after`（片方だけ）、`--json <作業場所>/dom.json`（結果を保存）。

## 守ること

- 3939 のサーバーは止めない・使わない。
- プロセスを自分で止めない（スクリプトが、自分で起動したプロセス ID だけを止める）。
- スクリーンショット、検査ファイル、前のコピー、結果の JSON はリポジトリに入れない（作業場所に置く）。
- 前後の比較で、ブラウザの画面を手で開いて見比べない。値を DOM から読んで並べる。
