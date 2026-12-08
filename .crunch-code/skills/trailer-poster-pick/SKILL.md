---
name: trailer-poster-pick
description: トレーラーの camera 動画（リポジトリの scripts/trailer フォルダにある edit.mjs が作る work-<lang>/camera-<hash>.mp4）から候補の秒のフレームを抜き、番号つきの 1 枚のシートで選び、WebP の品質を数段で比べて、サイトのポスター（site/assets/img フォルダの trailer-poster.webp）を作り直す。トレーラーの版を上げたとき、英語版・日本語版を作り直したとき、サイトのポスター（▶ の前に出る静止画）を差し替えたいときに使う。ffmpeg と ffprobe のコマンドを毎回手で組まずに scripts/poster.mjs を使う。
metadata:
  crunch-icon: "🖼"
---

# トレーラーのポスターを選んで WebP にする

`scripts/poster.mjs` は 3 つのコマンドを持つ。`frames`（フレームを抜いてシートを作る）、`webp`（品質ごとの容量を比べる）、`install`（サイトのファイルを書く）。ffmpeg（libwebp 入り）と ffprobe が PATH に要る。下のコマンドの `<skill>` は、このスキルのフォルダ。

この中で「サイトのポスター」は、リポジトリの site/assets/img フォルダにある trailer-poster.webp のこと。`install` の書き先の初期値も、このファイル（リポジトリのフォルダで流したとき）。

一時ファイル（動画・PNG・試しの WebP）は、Crunch Code が伝える作業場所（scratch）に置く。`frames` と `webp` の `--out` は、リポジトリの中だと止まる。

## 手順

1. camera 動画を用意する。リポジトリの scripts/trailer フォルダにある edit.mjs を `--out <scratch>/trailer/out` で流したあと、`<scratch>/trailer/out/work-<lang>/` にできる。フォルダを渡すと、いちばん新しい `camera-*.mp4` を使う。
2. 候補の秒を決める。前回の候補は 0.30・12.30・12.50・27.40・27.56・27.75（英語版）。前回の採用は 27.56 秒（SKILL CAST と PERFECT! の光が ARENA に出ている所）。edit.mjs の `POSTER_AT`（拍 25.5）もその近く。台本が変わったら、秒も変わる。
3. フレームを抜き、シートを作る。
   ```
   node <skill>/scripts/poster.mjs frames --video "<scratch>/trailer/out/work-en" --times 0.30,12.30,12.50,27.40,27.56,27.75 --out "<scratch>/poster-en"
   ```
   出力の表（番号・秒・ファイル名）と `sheet.png` を見比べ、1 枚を選ぶ。シートは 3 枚ずつ横に並び、左上が 1。`sheet.png` は Read で開いて目で見る。
   - ポスターは camera だけの絵（字幕なし）。字幕が重なった絵を見たいときは、edit.mjs の `--frames` を使う（p<秒>.png）。
4. 選んだ PNG で、WebP の品質を比べる。
   ```
   node <skill>/scripts/poster.mjs webp --png "<scratch>/poster-en/c27.56.png" --out "<scratch>/poster-en"
   ```
   品質 68・75・82 で 1280x720 の `poster-q<N>.webp` を書き、KB の表を出す。`--q 82,90` のように段を変えられる。各ファイルを Read で開き、文字の縁と細い線がにじんでいないかを見る。前回は 68・75・82 を比べたあと、90 で入れた（2026-12 の英語版で 86.6 KB）。今のファイルの容量は `install --dry-run` が出す。
5. 品質を決めてサイトのポスターを書く。リポジトリのフォルダで流す。先に `--dry-run` で行き先と今の容量を確かめる。
   ```
   node <skill>/scripts/poster.mjs install --png "<scratch>/poster-en/c27.56.png" --q 90 --dry-run
   node <skill>/scripts/poster.mjs install --png "<scratch>/poster-en/c27.56.png" --q 90
   ```
   書いたあと ffprobe で幅・高さを読み直し、`1280x720 OK` と出る。`WRONG` なら終了コード 1。サイトの index.html の `<img>` は width=1280 height=720 なので、大きさは変えない。
6. サイトの見た目を確かめるために、screen-check スキルのサイト用の撮影（`site-shot.mjs`）を使う（`npm run check` は JS/CSS の構文検査のみで、`site/` の画像や `.webp` は検査しない）。

## しないこと

- 動画・PNG・試しの WebP をリポジトリの中に置かない。リポジトリに入るのはサイトのポスター 1 つだけ。
- コミットは頼まれたときだけ。するときは `git add` にサイトのポスターのパスを 1 つ指定する（`git add -A` は使わない）。
- ポスターの差し替えは site フォルダの中だけで終わる。docs や README は変えない。
