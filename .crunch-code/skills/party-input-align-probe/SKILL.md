---
name: party-input-align-probe
description: PARTY の表示や切替で入力欄の文字が動くとき、またはキューの印を文字から SVG に置き換えたときのずれを調べる。隔離した画面で日英の各状態を撮り、DOM 座標と画素の範囲を変更前後で比べる。
metadata:
  crunch-icon: "📐"
---

1. リポジトリのルートで実行する。PowerShell の `$skill` にこのスキルのフォルダを指定する。まず Node の WebSocket、ブラウザの有無、合成画素の計算を確認する。

   ```powershell
   $probe = Join-Path $skill 'scripts/probe.mjs'
   node $probe --dry-run
   ```

   Node 22 以降を推奨。組み込み WebSocket がなくても、リポジトリのブラウザ用通信処理が使える。インストール済みの Chrome Headless Shell を優先する。接続できないときは `CHROME_PATH` に使用する実行ファイルを指定する。

2. 変更前に次を実行する。成功すると `CRUNCH_SCRATCH` の `party-align-before.json` が更新される。変更後に before をやり直さない。

   ```powershell
   node $probe before 3957
   ```

   使用中なら空いている別のポートを使う。3939 は使わない。リポジトリのテスト用関数 `featureWorld` と `startServer` で TEMP、データ、ブラウザを隔離する。GM の応答が遅いときは作成済みのセッションを再確認する。実モデルに送らない。

3. 変更後に同じ作業場所、ブラウザで比較する。

   ```powershell
   node $probe after 3957
   ```

   日本語、英語の順に各6枚を撮る。GM は比較用。通常セッションの画面に合成データを渡し、RAID 初回、SWARM 切替、解除、RAID 再表示、キュー追加の順に描画する。実際のタスクは開始しない。

4. 表の「前 → 後」を読む。単位は px、下が正。初回と再表示で差がある行を先に確認する。

   - `inputY` は入力欄の上端、`inkTop` は欄の上端から文字の最初の画素までの距離。
   - `iconDy` は印の画素の縦中心から隣の文字の縦中心を引いた値。
   - `markY` と `queueY` はキューの印を置き換えたときの印の中心と入力欄上端の移動量。置換前は同期的に DOM だけを測る。`dom.initial.type` で文字か SVG か確認する。
   - `valid` は状態と画素が取れたかを示す。ずれの合否は PNG と数値で判断する。`css` は未読込のスタイルシート数、`http` は取得失敗数、`logs` はエラーログ数、`errors` は未処理例外数。資源の欠けは別に報告する。

   出力先は `CRUNCH_SCRATCH` 直下の `Output` に示したフォルダ。状態ごとの PNG と `results.json` が残る。文字や印を隠した画像との差が RGB のいずれかで24以上の画素を数える。JSON の `top`、`bottom`、`count` で範囲と画素数を確かめる。
