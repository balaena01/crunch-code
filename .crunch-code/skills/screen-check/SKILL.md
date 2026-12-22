---
name: screen-check
description: Crunch Code のアプリやサイトの変更後、ヘッドレスの Chrome / Edge で幅別のはみ出し、変更前後の画像と DOM、スマホの横ずれ、LOG の Markdown 図の16通りを調べる。サイトの広い画面（1440・1920・2560）で、左右の辺が揃わない・ボタンや見出しが2行に折れる・段が細すぎるときの計測と、言語別の前後比較シートにも使う。アプリの撮影前の CSS・サーバー・Chrome の版・404・pageerror の検査、3D の酒場の WebGL、ARENA の演出別・幅別の FPS と CALM・待ち（30fps）の比較、時系列撮影、キャラ工房、新版の帯、README の機能画像の確認にも使う。
metadata:
  crunch-icon: "📸"
  crunch-color: "#4fd8ff"
---

# 画面確認（screen-check）

画面の見た目を確かめるときは `npm run shot` を使う。撮影用の環境変数は、このスキルの `scripts/isolated-shot.mjs` が設定する。撮影は偽の AI を使うテスト用サーバーで行う。

## アプリの撮影前に読み込み先とサーバーを確認する

1. ライトの計測など、アプリをヘッドレスで撮る前にリポジトリのルートで次を1回実行する。`CRUNCH_SCRATCH` を確認する。Windows の Playwright キャッシュと、Node 18 以降の `playwright-core` または Python 版 Playwright を使う。サイトだけの撮影は「サイト」の手順へ進む。

```powershell
node "<このスキル>/scripts/preflight.mjs" --port 3957 --timeout 60000 --shot
```

2. `web/index.html` の `rel=stylesheet` のローカル参照を調べる。`missing stylesheet` の一覧が出たら、参照先が `web/` 内のファイルになるよう確認して止める。`--css-only` はこの検査だけ行う。
3. キャッシュ内で実行ファイルがある最新の `chromium_headless_shell` を選ぶ。`build`、起動上限の `launchTimeoutMs`、実際の `Chrome` の版を結果に残す。`--dry-run` は CSS と起動設定だけ確認する。
4. 一時データと偽の CLI でサーバーを起動する。起動確認後に `GET /` を1回送り、HTTP 200 を確認する。`ECONNREFUSED` なら自分のサーバーだけを1回起動し直す。使用中なら別の空きポートを選ぶ。3939 は使わない。
5. 読み込み前から 404 と `pageerror` を集める。フォント読み込み後に1.5秒待ち、1件でもあれば一覧を出して撮影せず終了する。`STOP` が出たら後続の撮影も止める。例外本文や URL のクエリは記録しない。
6. `preflight OK` と終了コード 0 を確認する。`--shot` は検査したトップ画面を作業場所の `preflight-*.png` に保存する。検査だけなら外す。別の撮影スクリプトや操作後の画面には検査結果が引き継がれない。独自の計測では `scripts/preflight.mjs` のイベント登録後に対象画面を開き、操作と描画待ちを済ませてから各撮影の直前に同じ失敗判定を行う。

## LOG の Markdown 図を16通りで比べる

1. リポジトリのルートで、`CRUNCH_SCRATCH` が今回の作業場所を指すことを確認する。先に組を一覧にし、次の行で各組を1回ずつ検査する。

```powershell
node "<このスキル>/scripts/matrix.mjs" --dry-run
node "<このスキル>/scripts/matrix.mjs"
```

2. 通常と GM のテストセッションで、2D と ULTIMATE、PC（1440×900）とスマホ（390×844）、ja と en を組み合わせる。LOG に同じフロー図を含む模擬の返答を表示する。3958 が使用中なら `--port 3959` を付ける。3939 は使わない。
3. 作業場所の `output` に表示されたフォルダで、組名の PNG と `results.json` を照合する。`panel` と `graph` は幅×高さ（CSS ピクセル）、`bodyXY` と `graphXY` は本文と図のスクロール位置（横,縦）。未計測は `-`。
4. `cases=16 failed=0` を確認する。パネルの画面外へのはみ出し、図の欠落や枠外へのはみ出し、本文の横ずれ、図のスクロール、撮影失敗は最後の表で組ごとに1行で報告する。LOG は最新の返答まで自動で動くため、本文の縦位置は記録だけに使う。数値だけ変えて再試行しない。
5. 実行前後にこの検査専用の終了済みプロファイルを削除する。`after profiles left=0` でなければ、残った名前を報告する。使用中や終了を確認できないフォルダは消さない。

## 撮影用の環境で撮る

```powershell
node "<このスキル>/scripts/isolated-shot.mjs" "<作業場所>" -- --phone --size 344x882 --query guild=skills --name after
```

1. リポジトリのフォルダで実行する。`<作業場所>` には Crunch Code が伝えた既存のスクラッチを指定する。`--` の後ろには `npm run shot` と同じ撮影オプションを渡す。
2. スクリプトは撮影プロセスにだけ `CRUNCH_BROWSER_PROFILES` を `shot-profiles` に、`TEMP`・`TMP`・`TMPDIR` を `shot-temp` に設定する。どちらも作業場所の下に作る。
3. `CRUNCH_KERNEL_FETCH=off` でカーネルの取得、`CRUNCH_USAGE_AUTO=off` で使用量の自動取得、`CRUNCH_UPDATE_CHECK=off` で新版の確認を止める。`--dry-run` を作業場所の前に付けると、これらの設定と撮影コマンドを表示するだけで終わる。
4. 出力された PNG のパスを確認する。上の例は `shot-png/after-phone.png` と `shot-png/after-344x882.png` を作る。`--phone` はスマホ設定の 390×844、`--size 344x882` は PC 設定の 344×882 で、別々の画像になる。
5. 変更前のコピーがある場合は、そのフォルダで同じ画面・言語・幅を指定し、`--name before` で撮る。同じ幅の PNG を並べ、枠から出た要素の有無を「前 → 後」で報告する。要素があれば、画面名・幅・要素名も書く。

既定のポートは 3944。`already answers` が出たら、`--port 3945` のように空いているポートを指定する。本番の 3939 は使わない。

## よく使うオプション

| オプション | 意味 |
|---|---|
| `--phone` / `--desk` / `--size 1280x800` | 大きさ。いくつでも並べられる（1つにつき1枚） |
| `--query guild=skills` | ページの `?` の後ろ。`guild=<タブ>`、`options=sound`、`grimoire`、`boss=...` など（`web/js/main.js` の末尾） |
| `--prompt "テキスト"` | 先にセッションを作って指示を送り（モックのモデル）、ターンが終わるか BOSS が出るまで待つ |
| `--click "#btn-guild"` | 開いたあとに押す（何回でも、順に） |
| `--wait 2500` / `--wait .gd-tabs` | 撮る前に待つ（ミリ秒、または CSS で要素が出るまで） |
| `--lang en` | 画面の言語（最初は ja）。画面を直したら英語でも撮る |
| `--attach --port 3945` | `npm run shot` を直接使い、起動済みのテスト用サーバーで撮る場合だけ指定する |
| `--name guild` | ファイル名の頭 |

## 手順

1. 直した画面が出る `--query` / `--click` / `--prompt` を決める。
2. `scripts/isolated-shot.mjs` に `--phone --desk` を渡して撮る。英語の画面も見るなら `--lang en` と別の `--name` でもう一度撮る。
3. PNG を読み、はみ出し・横スクロール・切れた文字・重なりを見る。
4. 全部の画面を機械的に調べたいときは `npm run sweep`（時間がかかる）。

## 3D の酒場で WebGL の描画速度を測る

1. リポジトリのルートで実行する。`CRUNCH_SCRATCH` には今回の作業場所の絶対パスを使う。`--dry-run` を付けると起動せずに条件だけ表示する。

```powershell
node "<このスキル>/scripts/tavern-fps.mjs" --seconds 3
```

2. 既定は 5 秒。1〜60 秒の整数を指定できる。3956 が使用中なら `--port 3957` のように空きポートを選ぶ。3939 は使わない。
3. スクリプトは一時データ・TEMP・プロファイルを分け、偽の CLI を使う。カーネル取得・使用量取得・更新確認を止める。ブラウザ起動時だけ `--disable-gpu` を `--enable-gpu` に替える。ブラウザは `CHROME_PATH` で指定できる。未指定なら Windows では導入済みの Playwright の Chrome Headless Shell を優先する。
4. 1440×900 で `renderer=webgl2` と画面への描画を待ち、1秒後から測る。`flat` や描画不足は計測失敗。SwiftShader が true ならソフトウェア描画。unknown なら判定できない。比較はブラウザ・SwiftShader・秒数をそろえる。
5. `fps` と、最初から最後の描画までの `elapsedMs`、フレーム間隔の中央値・95パーセンタイル・最大値（`p50Ms`・`p95Ms`・`maxMs`）を報告する。単位はミリ秒。画面用の描画開始を数え、中間処理は除く。
6. 最後に `remaining children=0 ports=0` を確認する。対象は起動時に記録したサーバー・ブラウザ・監視プロセスと、サーバー・ブラウザの待ち受けポート。残ったら件数を報告する。名前やポートから探したプロセスは止めない。

## スマホで Markdown プレビューの横ずれを測る

1. リポジトリのルートで、`CRUNCH_SCRATCH` が今回の作業場所を指すことを確認する。次のコマンドで HEAD と作業中の版を比べる。現在の版だけなら末尾に `--only after` を付ける。

```powershell
node "<このスキル>/scripts/dom-compare.mjs" --mobile-size 370x800 --check "<このスキル>/scripts/md-drift.mjs"
```

2. テスト用の 3947・3948 を使う。競合時は `--port 3951` で空いた連続 2 ポートを指定する。3939 は使わない。`--size` は PC 設定なのでタッチの計測には使わない。
3. `scripts/md-drift.mjs` は実際の DiffView に長い URL、インラインコード、幅広の表を含む合成文を渡す。実ファイルは不要。表の横スワイプ、本文の縦・横スワイプの順に、各行を初期値 `md` と比べる。
4. 単位は px。`docX`（文書）・`bodyX`（表示枠内）・`excess`（幅の超過）は 0、本文の左端 `left` は一定が目安。縦操作で `y` が増え、表の中だけ動けば `tableX` の増加分だけ左列 `col` が左に動く。
5. 原文から戻った `return` と Diff・HTML の後の `reopen` で、左列が初期位置に戻るか見る。原文・Diff・HTML でページが切り替わると `Swipe` 行が画面外になる。`Back` 行で復帰後を確認する。HTML は外枠を測る。
6. 最後の `result` を変更前 → 後で報告する。`PASS` は横ずれなし、`DRIFT` は横ずれか位置の持ち越し、`INCONCLUSIVE` は表や本文のスクロールを確認できなかった場合。終了コードだけで合否を決めない。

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

描く AI の表示（Codex・Grok Build・Gemini CLI・Antigravity）は偽の CLI での値。本物のログイン状態ではない。絵を描かせる操作（試し描き・本番）はしない。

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

## ARENA の演出を幅ごとに撮り、FPS を前後で比べる

1. リポジトリのルートで、撮る組み合わせを確認する。既定は通常の PC（1440×900）、狭い PC（1000×700）、スマホ（390×844 の STATUS）。下の例で全 54 枚を撮れる。

   ```powershell
   node "<このスキル>/scripts/arena-compare.mjs" --scenes idle,taps,raid,chant,litecast,release,clear,calm,wait --widths desk,narrow,phone --dry-run
   ```

2. `--dry-run` を外して実行する。短く試すなら `--scenes litecast,release --widths phone` に絞る。最後のコミット（`git archive HEAD` のコピー）と作業中のファイルで同じ組み合わせを順に撮る。テスト用サーバーは 3949・3950 を使う。使用中なら `--port 3975` で連続した空きポートを指定する。3939 は使わない。
3. 表示された `CRUNCH_SCRATCH` 内の新しい `arena-*` フォルダで、演出ごとの `sheet-<演出>.png` を開く。左が前、右が後。上から幅の指定順。文字の切れ、重なり、演出の欠けを見る。原寸は `<演出>/<幅>/before-00.png` と `after-00.png` にある。
4. `comparison.md` の「前 → 後」を読む。`*` は見落としやすい軽量の詠唱（litecast）と発動（release）。省いたときは `skipped` に出る。数値が近くても画像を見る。ページエラーや撮影失敗は終了コード 1。途中で止まった JSON は全件の結果として扱わない。
5. 気になる行は `before.json` と `after.json` で描画回数と計測時間を確認する。同じ条件でも負荷や乱数で変わるため、差が大きい演出と幅だけ再測定し、画像と数値を添えて報告する。

FPS は ARENA の描画回数を実測秒数で割った値。計測は 1.2 秒、短い release は 0.35 秒。CALM % は描画間隔の目標が約 10fps 以下だった時間の割合。30fps % は目標が 30fps だった時間の割合で、待ち以外でも上がる。待ちの実測は `wait` 行の FPS を見る。

`wait` は思考の文字が届く前の待ち。`calm` は ARENA の演出量を CALM にして連打する。`chant`・`litecast`・`release` はテスト画面だけでカードの経過を 21 秒に進める。実際のコマンドやモデルは呼ばない。シート作成には ffmpeg が必要。PATH に無ければ環境変数 `FFMPEG` に実行ファイルを指定する。

## 演出を時間を追って、変更の前と後で撮り、1 枚のシートで比べる

ARENA の演出・カットイン・紙吹雪などは、1 枚のスクリーンショットでは差がわからない。同じ演出を一定間隔で撮り、前と後を並べて見る。サーバーの起動・台本・ffmpeg の tile を毎回手で組まずに `scripts/timeline.mjs` を使う。このスクリプトは次を順に行う。

- `git archive HEAD` で最後のコミットのコピーを一時フォルダに作る（前）。後は作業中のフォルダ。
- 前と後、大きさ（既定はデスクトップ 1440×900 とスマホ 390×844）ごとに、新しいテスト用サーバー（偽の AI、一時的なデータフォルダ）とヘッドレスのブラウザを立てる。ポートは前が `--port`（既定 3949）、後がその次。3939 は断る。
- セッションを1つ作って開く。スマホでは、台本の前にページを `--phone-page`（既定 2 = STATUS。ARENA がある）に切り替える。
- 台本（`--scenario`）を流す。台本が終わった時点を 0 秒とし、`--start` から `--end` まで `--step` 秒ごとに撮る（既定 0・6・1.5 秒。環境変数 `TIMELINE_START`・`TIMELINE_END`・`TIMELINE_STEP` でも指定できる）。前と後で同じ番号は同じ時刻になる。
- ページのエラーを集める。最後に、自分で起動したプロセス ID だけを止め、一時フォルダを消す。
- ffmpeg で、大きさごとに 1 枚のシート `sheet-<大きさ>.png` を作る（1 行目が前、2 行目が後。左から番号順）。番号ごとに前と後の画素を比べ、変わった割合が `--min-diff`（既定 0.5%）以上の番号は `DIFF` とし、前と後を横に並べた原寸の `pair-<番号>.png` を作る。

手順（リポジトリのフォルダで実行する）:

1. 例の台本 `scripts/timeline-example.mjs` を作業場所にコピーし、確かめたい演出を始める操作に書き換える。台本は `export default async (h) => {}` の形。`h` で使えるもの: `E(js)`、`click(css)`、`waitFor(css)`、`sleep(ms)`、`prompt(文)`（開いたセッションにモックのモデルへの指示を送り、すぐ戻る）、`sid`、`side`（`before` / `after`）、`size`（`desk` / `phone` など）。**演出が始まる直前まで待ってから戻る**。戻った時点が 0 秒になる。指示を送るだけなら、台本の代わりに `--prompt "make a test file"` でもよい。
2. 試しに流して、やることの順番と撮る時刻を見る（何も起動しない）。

   ```sh
   node <このスキル>/scripts/timeline.mjs --out <作業場所>/timeline --scenario <作業場所>/scenario.mjs --dry-run
   ```

3. `--dry-run` を外して実行する。前と後・2 つの大きさで、サーバーを 4 回立てる（3 秒の範囲で 1 分ほど）。`port … already answers` と出たら、ほかの作業がそのポートを使っている。`--port 3975` のように別のポートにする。
4. 最後の行を見る。`done (N DIFF, M page errors)` なら終了コード 0。`failed` は、どちらかの側が撮れなかった・ffmpeg が無いなど（終了コード 1）。`page error (…)` の行があれば、どちらの側・大きさで出たかを書く。
5. `sheet-desk.png` と `sheet-phone.png` を読み、前と後で同じ番号の絵を見比べる。
6. `DIFF` の番号だけ、`<大きさ>/pair-<番号>.png` を読んで原寸で見る。紙吹雪・コイン・待ち時間は毎回少しずつ違うので、`DIFF` はその番号を見るきっかけで、崩れの証拠ではない。変えたい所が変わり、ほかが同じに見えるかを確かめる。
7. 時刻の範囲を変えたいときや、`--min-diff` を変えて数え直すときは、撮り直さずに `--sheet-only` を付けて同じ `--out`・`--end` で流す。`frame(s) taken more than …s late` が出たら、撮影が間に合っていない。`--step` を大きくする。
8. 結果（どの番号で何が違ったか、page error の有無）を、返事か作業メモに書く。

よく使うオプション: `--desk` / `--phone` / `--size 1000x700`（並べた分だけ撮る）、`--start 1 --end 4 --step 0.5`、`--phone-page 1`（スマホで LOG のページ）、`--lang en`、`--only after`（片方だけ。差は数えない）、`--rev <コミット>`、`--before <フォルダ>`、`--thumb 240`（シートの 1 枚の幅）、`--ffmpeg <パス>`（PATH に無いとき。環境変数 `FFMPEG` でもよい）。

## サイト（site/）を、幅ごと・言語ごとに撮って、横はみ出しを数える

`npm run shot` はアプリの画面用で、サイト（site/）は撮れない。サイトを撮るスクリプトを自分で書かずに `scripts/site-shot.mjs` を使う。このスクリプトは次を順に行う。

- リポジトリのサイト用サーバー（site-serve.mjs）で site/ をポート 4180 に立てる（3939 は断る）。
- ヘッドレスのブラウザで、幅ごと（既定 1440・820・390。430 以下はスマホとして開く）、言語ごと（ja・en）に、トップ（`/`）とチェンジログ（`/changelog.html`）を開く。言語は画面の言語ボタン（`#lang`）を押して切り替える。
- `documentElement` の `scrollWidth` が幅より大きいとき、右にはみ出す要素（親が `overflow` で切っているものは除く）があるときに、`PROB` 行を出す。
- 最初の画面（`--full` で全体、`--section` で節だけ）を PNG に撮る。ファイル名は `site-<ページ>-<言語>-<幅>.png`。
- 最後に、自分で起動したプロセス ID だけを止める。

手順:

1. 試しに流して、やることの順番を見る（何も起動しない）。リポジトリのフォルダで実行する。

   ```sh
   node <このスキル>/scripts/site-shot.mjs --out <作業場所>/site --dry-run
   ```

2. `--dry-run` を外して実行する。変えた節があれば `--section "#boss"` のように足す（何回でも）。全部の組み合わせで 2 分ほどかかる。
3. 最後の行を見る。`done (0 PROB)` なら終了コード 0。`done (N PROB)` なら 1。`failed` はページが開けなかったなど。
4. `PROB` 行を見る。`PROB top ja 390: #boss div.tools right=412 > 390` は、トップ・日本語・390px で、`#boss` の中の `div.tools` が右に 22px はみ出している、という意味。
5. PNG を読み、切れた文字・重なり・言語ボタンの表示を見る。日本語と英語の両方を見る。
6. 直したら、はみ出した幅と言語だけ流し直す（例 `--widths 390 --langs en --pages top`）。
7. 結果（PROB の数、どの PNG で何を見たか）を、返事か作業メモに書く。

## サイトの広い画面で、左右の辺・折り返し・細すぎる段を測る

横はみ出しの検査（`scripts/site-shot.mjs`）では、辺のずれ、2行に折れたボタン、細すぎる段は見つからない。広い画面（900px 以上）は `scripts/wide.mjs` で測る。計測のスクリプトを自分で書かない。

変更前（既定は HEAD）と変更後（作業ツリー）を、幅ごと（既定 1920・2560・1440）、言語ごと（ja・en）に開き、次の3つを測る。

- `EDGE`: 段の左右の辺が、`.wrap` の辺（いちばん多い値）と 2px より大きくずれている。横に並ぶ列は、最初の列の左と最後の列の右を見る。
- `LINES`: ボタン・タブ・ナビの文が2行以上に折れている。見出しは、列の幅に1行で入るのに折れているときだけ出す。ボタンの中の小さい2つめの文は、別の文として数える。
- `NARROW`: 3行以上の段落・リストの幅が、文字の大きさの 10 倍（10em）より狭い。

手順（リポジトリのフォルダで実行する）:

1. やることの順番を見る（何も起動しない）。

   ```sh
   node <このスキル>/scripts/wide.mjs --out <作業場所>/wide --dry-run
   ```

2. `--dry-run` を外して実行する。12 画面とシート 6 枚で 40 秒ほど。`already answers` と出たら `--port 4190` などを足す（変更前は次の番号のポートを使う）。
3. `info` の行で、`.wrap` の左右の値と、調べた段・ボタン・見出し・段落の数を見る。数が 0 なら、その項目は調べられていない。`.wrap` が無いページは `--wrap "<CSS>"` で基準を変える。`WARN` の `web fonts missing` が出たら、行数は本物と違うので、通信を確かめて流し直す。
4. 結果の行を見る。`NEW` は変更後だけ、`SAME` は両方、`FIXED` は変更前だけにある。`NEW 1920 ja EDGE #phone div.wrap.phone-in: columns left 263.2 (.wrap 168.7)` は、`#phone` の最初の列が基準より約 95px 右から始まる、という意味。
5. `sheet-<言語>-<幅>.png` を読む。節ごとに、左が変更前、右が変更後。日本語と英語の両方を見る。細かい所は `after-<言語>-<幅>.png` を見る。
6. `NEW` と `SAME` を、シートの同じ節で確かめる。わざとずらしたデザインなら直さず、理由を書く。崩れなら直す。
7. 直したら、出た幅と言語だけ流し直す（例 `--widths 1920 --langs ja`）。最後に既定の幅と言語を全部流す。
8. 残った行の数と、わざと残した行の理由を、返事か作業メモに書く。

終了コードは、変更後に1行も残らなければ 0、残るか失敗すれば 1、オプションの間違いは 2。計測の値は `measure.json` に残る。

よく使うオプション: `--rev <コミット>`、`--before <サイトのフォルダ>`、`--only-after`（変更後だけ測る。行は `PROB` になる）、`--page /changelog`、`--one-line "<CSS>"`（1行のはずの要素を変える）、`--rows "<CSS>"`（辺を比べる段を変える）、`--tol <px>`、`--min-em <数>`、`--no-shots`（計測だけ）。

## 新しい版の帯を偽の latest.json で出して、ボタンが隠れていないか数える

新しい版の帯（`web/js/update.js` の `.up-bar`）は、本物の https://crunchcode.app/latest.json に新しい版が載らないと出ない。偽の latest.json のサーバーやスクリプトを自分で書かずに `scripts/update-bar-check.mjs` を使う。このスクリプトは次を順に行う。

- 偽の latest.json を、スクリプト自身のプロセスの中で空いたポートに出す（別のプロセスを立てないので、止めるプロセス ID も無い）。版は既定で `9999.0.0`（いつも新しい）。
- テスト用サーバー（偽の AI、一時的なデータフォルダ）をポート 3948 で立てる。`CRUNCH_UPDATE_URL` で偽の latest.json に向け、`CRUNCH_TEST_HOOKS=1` と `CRUNCH_TEST_UPDATE_FIRST=300` で、起動の 0.3 秒後に読ませる（ふだんは 1 分後）。
- `GET /api/update` が `show` になるまで待つ。
- 大きさごと（既定 PC 1440x900・狭い PC 1000x700・スマホ）、言語ごと（ja・en）にページを開き、帯の位置（y と x）を測る。HUD のボタン・セッションのタブ・スマホの上の段のボタンの真ん中を `elementFromPoint` で調べ、そのボタン以外が上にあれば `PROB` 行を出す。PNG を `update-bar-<言語>-<大きさ>.png` で撮る。
- `--sweep` を付けると、同じ偽の latest.json と環境変数で、リポジトリの `npm run sweep` と同じ sweep を流す（sweep は自分のサーバーを立てる。帯が出た状態で全部の画面を調べる）。
- 最後に、自分で起動したプロセス ID（サーバー、ブラウザ、sweep）だけを止め、偽の latest.json を閉じ、一時フォルダを消す。

手順:

1. 試しに流して、やることの順番を見る（何も起動しない）。リポジトリのフォルダで実行する。

   ```sh
   node <このスキル>/scripts/update-bar-check.mjs --out <作業場所>/update-bar --dry-run
   ```

2. `--dry-run` を外して実行する。`port 3948 already answers` と出たら、ほかの作業が使っている。`--port 3971` のように別のポートにする（3939 は断る）。
3. 最後の行を見る。`done (0 PROB)` なら終了コード 0。`done (N PROB)` なら 1。`failed` は帯が出なかった・ブラウザが無いなど。
4. `PROB` 行を見る。`PROB ja phone: #m-open-menu "メニューを開く…" under the bar b.up-tag` は、日本語・スマホ幅で、メニューのボタンの真ん中が帯の `NEW` の文字に隠れている、という意味。`under the bar` が無い行は、帯ではない別の要素に隠れている。
5. PNG を読み、帯の文字の切れ・ボタンの折り返し・帯の下の画面との重なりを見る。日本語と英語の両方を見る。
6. 帯まわりの画面全部を調べたいときは `--sweep` を付ける（数分かかる）。画面を絞るなら `SWEEP_ONLY=options` を前に付ける（sweep にそのまま渡る）。
7. 直したら、PROB の出た大きさと言語だけ流し直す（例 `--sizes phone --langs ja`）。
8. 結果（PROB の数、帯の位置、どの PNG で何を見たか）を、返事か作業メモに書く。

よく使うオプション: `--sizes 1440x900,phone`、`--langs ja`、`--version 9.9.9`（package.json より新しい版にする。古いと帯が出ず `failed`）、`--targets "<CSS>"`（調べるボタンを変える）、`--port <n>`。

偽の latest.json サーバーを別のプロセスで立てない。立てると、止めるときに PID を控えて `taskkill` で止める手間が増える。このスクリプトは同じプロセスの中で閉じるので、その手間が無い。

## README の機能の画像を撮り直す（欠けと差を確かめる）

README.md・README.ja.md の機能の表（左に `### 見出し`、右に画像）の画像は、リポジトリの scripts フォルダにある readme-shots.mjs が撮る（テスト用サーバー、偽の AI、ユーザー名の入ったパスが写ると書かずに失敗）。表を grep で手で読まず、撮るコマンドも手で組まずに `scripts/readme-images.mjs` を使う。

- `audit`: 両方の README の機能の行ごとに、右の欄が画像か、` ```text ` の文字の見本か、何も無いかを出す。画像のファイルがあるか、readme-shots.mjs に撮る名前があるか、2つの README が同じ行に同じ画像を使っているかも見る。
- `names`: readme-shots.mjs が撮れる画像の名前とファイル名を出す。
- `shoot [名前…] --out <フォルダ>`: readme-shots.mjs を `--out` 付きで動かす。`--out` が無いとき、リポジトリの中のフォルダのときは断る（readme-shots.mjs は `--out` が無いと docs/images を直接書き換えるため）。`--dry-run` で、動かすコマンドだけを出す。
- `compare --old <フォルダ> --new <フォルダ>`: `--new` の PNG ごとに、`--old` の同じ名前のファイルと大きさ（幅x高さ）・KB・変わった画素の割合と、その範囲（box）を出す。

`audit`・`names`・`compare` はファイルを変えない。`shoot` は `--out` のフォルダにだけ書く。

手順（リポジトリのフォルダで実行する）:

1. 欠けを調べる。

   ```sh
   node <このスキル>/scripts/readme-images.mjs audit
   ```

   `TODO` は画像の無い行（文字の見本のブロックなど）。`PROB` は、ファイルが無い・撮る名前が無い・英語と日本語で画像が違う、のどれか。最後の行が `done (0 TODO/PROB)` なら終了コード 0。`info` の行（表に無い画像。先頭の絵や docs/guide の絵）は問題ではない。
2. 撮る名前を確かめる: `node <このスキル>/scripts/readme-images.mjs names`。画像の無い行に足すときは、先に readme-shots.mjs の `SHOTS` に名前を足す（その作業は頼まれた範囲で行う）。
3. 1 枚だけ作業場所に撮って、中身を確かめる。先に `--dry-run` で、動かすコマンドを見てもよい。

   ```sh
   node <このスキル>/scripts/readme-images.mjs shoot gamemaster --out <作業場所>/readme-new
   ```

   ポートの既定は 3948（update-bar-check.mjs と同じ）。`already answers` と出たら `--port 3972` などを足す。3939 は断られる。PNG を読み、写したい所が切れていないか、`(over 400 KB)` が出ていないかを見る。
4. 問題が無ければ、名前を付けずに `shoot --out <作業場所>/readme-new` で全部を同じフォルダに撮る（数分かかる）。最後に `readme-shots: <名前>: ...` の行が無いことを見る。
5. 古い画像と比べる。

   ```sh
   node <このスキル>/scripts/readme-images.mjs compare --old docs/images --new <作業場所>/readme-new
   ```

   `SAME` は変わっていない（入れなくてよい）。`DIFF` は変わった割合と範囲が出る。`SIZE` は大きさが違う（README の `width` で表示が変わらないか見る）。`NEW` は docs/images に無い画像。`DIFF`・`SIZE`・`NEW` の PNG は、古いものと新しいものを両方読んで見比べる。
6. 入れる画像だけを docs/images にコピーする（`cp <作業場所>/readme-new/feature-x.png docs/images/`）。`SAME` の画像はコピーしない（git に意味の無い差が出る）。
7. README.md と README.ja.md の行を直す: 文字の見本のブロックを `<a href="..."><img src="docs/images/..." alt="..." width="100%" /></a>` に替え、`alt` を画像の中身に合わせる。両方の README の同じ行を同じ画像にする。
8. `audit` をもう一度流し、`done (0 TODO/PROB)` を確かめる。リンクとアンカーは、markdown-anchor-link-check のスキルがあれば、そのスキルの手順で確かめる。
9. 結果（入れた画像、`DIFF` の割合、直した行）を返事か作業メモに書く。

## 守ること

- 3939 のサーバーは止めない・使わない。
- プロセスを自分で止めない（スクリプトが、自分で起動したプロセス ID だけを止める）。
- スクリーンショット、検査ファイル、前のコピー、結果の JSON はリポジトリに入れない（作業場所に置く）。
- 前後の比較で、ブラウザの画面を手で開いて見比べない。値を DOM から読んで並べる。
