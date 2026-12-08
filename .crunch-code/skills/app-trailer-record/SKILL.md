---
name: app-trailer-record
description: アプリの画面を台本どおりに動かし、トレーラー用の動画素材（シーンごとの mp4 と静止画）を、リポジトリの scripts/trailer フォルダにある record.mjs で録る。録ったあと、幅・高さ・fps・フレーム数・止まって見える区間・数フレームを並べたシートを、このスキルの scripts/check-video.mjs で確かめる。静止画（タイトルとシーン）は scripts/still-sheet.mjs で、時刻か名前の順に番号つきの 1 枚のシートにし、抜けた時刻も見る。台本のシーンを足す・直すとき、画面を変えたあとにシーンが今も録れるか確かめたいときに使う。ffprobe と ffmpeg（xstack・tile）のコマンドを毎回手で組まない。
metadata:
  crunch-icon: "📸"
---

# アプリ画面の動画素材を録る

録る道具は、リポジトリの `scripts/trailer` フォルダにある。

- `record.mjs`: 録る本体。テスト用のサーバー（モックのモデル、偽の CLI、OS の一時フォルダのデータ）とヘッドレスの Chrome / Edge で、ページの時計を 1 フレームずつ進めて ffmpeg に渡す。本物のモデルは呼ばない。
- `scenes.mjs`: 台本（シーンごとの開くページ、大きさ、いつ何が起きるか）。
- `content.mjs`: 画面に出す言葉（日本語と英語）。
- `edit.mjs`・`timeline.mjs`・`camera.mjs`・`titles.mjs`・`inject.mjs`: 録った素材の編集・カット割り・字幕・静止画の出力。
- `README.md`: 詳しい説明。

確かめる道具は、このスキルの次の 2 つ。どちらも ffprobe / ffmpeg を execFile で呼び、シートの PNG 以外は何も書かない。

- `scripts/check-video.mjs`: 動画の形・止まって見える区間・数フレームのシート。
- `scripts/still-sheet.mjs`: 静止画のフォルダを、時刻か名前の順に番号つきの 1 枚のシートにする。抜けた時刻も出す。

下のコマンドはリポジトリのフォルダで、Git Bash で流す。最初に次の2つを決めておく。

```
T=scripts/trailer          # リポジトリの録る道具のフォルダ
S=<セッションの作業場所>      # scratch。動画・シート・ログはここに置く
```

## 前提

- ffmpeg と ffprobe が PATH にあること、Chrome か Edge があること。どちらもスクリプトは入れない。
- `--out` はリポジトリの外（`$S` の下）に置く。動画をリポジトリに入れない。
- `--port` は 3939 以外（例 3973）。3939 はユーザーが毎日使うサーバー。`record.mjs` も 3939 を断る。
- 同じポートで 2つ同時に流さない。

## 手順

1. シーンの一覧を見る。

   ```
   node $T/record.mjs --list
   ```

2. 台本を直すときは `$T/scenes.mjs` のシーンを足す・直す。直したら、構文のテストを流す（run-tests スキル、または AGENTS.md の「テスト」にある構文のチェック）。

3. 直したシーンを 1つだけ試し撮りする（1 シーンで数十秒〜数分かかる）。

   ```
   node $T/record.mjs --out $S/trailer-test --scene <シーン名> --port 3973
   ```

   ログで `scene <名前>` のあとに `→ <file>` が出たか、`✗` と `page errors:` が無いかを見る。

4. 動画の形と、止まって見える区間を確かめる。

   ```
   node <このスキル>/scripts/check-video.mjs $S/trailer-test/ja/<シーン名>.mp4
   ```

   - 幅×高さ: 机のシーンは 1920x1080（`--scale 2` なら 3840x2160）。スマホのシーンは device pixel ratio 3 の大きさ。
   - fps は `--fps`（既定 60）。フレーム数は「シーンの秒数 × fps」に近いこと。
   - `still:` の行は 0.5 秒以上絵が変わらない区間。台本で「待つ」所でなければ、動きが途切れている。

5. 数フレームを並べたシートを作り、Read で開いて目で見る。

   ```
   node <このスキル>/scripts/check-video.mjs $S/trailer-test/ja/<シーン名>.mp4 --sheet $S/peek/<シーン名>.png --range 40-47 --crop 900:300:500:30
   ```

   - `--range a-b` はフレーム番号。付けなければ全体から 12 フレームを等間隔に取る。
   - `--crop w:h:x:y` で画面の一部だけを大きく見る。
   - 文字の出方、演出の進み方、フレームの間の飛びを見る。テスト用の一時フォルダのパスやユーザー名が画面に出ていないかも見る。

6. 全部のシーンを言語ごとに流す。ログはファイルに残す。長いので、バックグラウンドで流して終わりの通知を待つ。

   ```
   node $T/record.mjs --out $S/trailer --scene all --lang ja --port 3973 > $S/trailer-ja.log 2>&1
   node $T/record.mjs --out $S/trailer --scene all --lang en --port 3973 > $S/trailer-en.log 2>&1
   ```

7. 結果をまとめて見る。

   ```
   node <このスキル>/scripts/check-video.mjs --results $S/trailer --lang ja
   ```

   `FAIL`（シーンが止まった）か `ERR`（page errors がある）の行があれば、そのシーンを手順 3 から直す。全部の mp4 の形は Git Bash なら `check-video.mjs $S/trailer/ja/*.mp4`（PowerShell なら `Get-ChildItem "$S/trailer/ja/*.mp4"` で展開）で一度に見られる。

8. 静止画を、番号つきの一覧シート 1 枚にして見る。ffmpeg の xstack・tile を手で組まない。

   ```
   node <このスキル>/scripts/still-sheet.mjs $S/trailer/ja/stills --sheet $S/peek/stills-ja.png --cols 5 --width 360
   node <このスキル>/scripts/still-sheet.mjs <edit.mjs の --out>/stills-ja-v1 --expect-from $T/timeline.mjs --sheet $S/peek/t-ja.png
   ```

   - 並べる順: `t<秒>.png`（edit.mjs が作る）は秒の順で、`thumb.png` は 0.0 秒として先頭。ほかの名前（record.mjs の `01-thinking.png` など）は名前の順。
   - 各絵の左上に「番号  名前」が出る。フォントは `C:/Windows/Fonts/arial.ttf`。無い PC では `--font <ttf>` を付ける。
   - 端末には番号・名前・秒・大きさの一覧が出る。大きさが揃っているかを見る。
   - `--expect-from $T/timeline.mjs`（`$T/edit.mjs` を渡しても隣の `timeline.mjs` を読む）は、`timeline.mjs` の `SHOTS` から `edit.mjs` と同じ式で静止画の秒を算出して比べる。`MISSING`（あるはずの秒の絵が無い）、`EXTRA`（計画に無い秒の絵）、`SAME TIME`（同じ秒の絵が 2 枚）が出たら、終了コードは 1。古い版の edit.mjs で作った静止画のときにも出る。
   - シートを Read で開き、番号の順に、話の流れ（タイトル → シーン）が合っているか、抜けた場面が無いかを見る。

## しないこと

- ポート 3939 のサーバーを使う・止める・再起動する。
- 本物のモデルや API を呼ぶ（`record.mjs` はモックだけを使う）。
- 動画・静止画・シート・ログをリポジトリの中に置く。
- 残ったブラウザやサーバーを、コマンド行の文字で探して止める。`record.mjs` は自分で起動した PID を自分で止める。残ったら、ログの `pid` の番号だけを止める。
