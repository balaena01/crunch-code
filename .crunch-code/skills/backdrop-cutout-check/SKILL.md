---
name: backdrop-cutout-check
description: 透明のない絵（JPEG、不透明の PNG）から、キャラの背景を縁から抜く処理（server/characters/pipeline.js の maskOf と backdropIssues）の結果を表で確かめる。作った絵（リポジトリの scripts フォルダの lib にある backdrop-checks.mjs）、偽の描画（リポジトリの scripts フォルダの fixtures にある fake-draw.mjs）、実際の絵のフォルダを同じ表に出し、--base で最後のコミットと「前 -> 後」で並べる。maskOf・backdropIssues・描画の背景の指示を変える前と後に使う。検査のスクリプトを毎回 scratch に書かずに scripts/backdrop-eval.mjs を使う。
metadata:
  crunch-icon: "🖼"
---

# 背景の抜け方を確かめる（backdrop-cutout-check）

maskOf は、透明のない絵では、絵の縁の色から背景を広げて抜く。
このスキルは、その結果を絵ごとに数字で出し、変更の前と後で並べる。
モデルは呼ばない。リポジトリのファイルは変えない。

## 1. 前と後を並べる

リポジトリのフォルダで流す。

```
node <このスキル>/scripts/backdrop-eval.mjs --base
```

- `--base`: 最後のコミットの `server/characters` と、リポジトリの scripts フォルダにある fixtures を `git show` で OS の一時フォルダに写し、同じ絵を通す。一時フォルダは最後に消す。
- 最後のコミットの pipeline.js が maskOf を export していないときは、一時フォルダの写しだけに export を足す（出力に `(base: exported ...)` と出る）。
- 最後のコミットに backdropIssues が無いときは、mark の列が `n/a` になる。

出る表は 3 つ。

1. made-up cases: リポジトリの scripts フォルダの lib にある backdrop-checks.mjs の作った絵（白、マゼンタ、緑、グラデーション、市松、キャラが縁に触れる、背景がキャラの色に近い、景色）。画素ごとの正解があるので、`bgOut`（背景を抜いた割合）と `kept`（キャラを残した割合）と `hole`（腕の内側の背景を抜いたか）が出る。
2. fake drawing AI: 偽の描画の 3 つの絵（cutin-go、arena-idle、portrait）を、背景 4 種（透明、マゼンタ、市松、景色）で。`kept%` は絵全体のうち残った割合。
3. unit checks: リポジトリのサーバーのテスト（scripts フォルダにある server-test.js）と同じ背景の検査。`all passed` になること。

## 2. 実際の絵も通す

Grok Build や Antigravity が返した JPEG など、実際の絵を 1 つのフォルダに集める。
置き場所は作業場所（scratch）にする。リポジトリの中に置かない。

```
node <このスキル>/scripts/backdrop-eval.mjs --base --images <絵のフォルダ> --png <作業場所>/cut
```

- ファイル名でマスの数を決める。`arena-*` は 3×2、`portrait*` は 3×3、ほかは 1 マス。
- `--png <dir>`: 絵ごとに `<名前>-in.png` と `<名前>-out.png`（抜いた所をマゼンタで塗る）を書く。数字が変わった絵は、この 2 枚を Read で開いて目で見る。

集めるとよい絵: 白一色、単色（マゼンタ・緑）、グラデーション、市松、キャラが縁に触れるもの、背景がキャラの縁の色に近いもの、景色。

## 3. 読み方と報告

- `WORSE`: 作った絵で、`bgOut` か `kept` が 1 点より多く下がった、または腕の内側が抜けなくなった。直すまで終わりにしない。
- `CHANGED`: 数字か mark が変わった。良くなったのか悪くなったのかを、`--png` の絵で確かめる。
- want が `mark` の絵（背景がキャラの色に近い、景色）は、mark の列に `character lost` か `background left` が出るのが正しい。
- 終了コード: `WORSE` が 1 行でもあるか、unit checks が落ちたら 1。

報告には、変わった行だけを「前 -> 後」で書く。`WORSE rows` の数と unit checks の結果も書く。

## やらないこと

- `server/index.js` を import しない。このスクリプトは pipeline.js・png.js・image.js・fake-draw.mjs だけを読む。
- 本物の描画 AI を呼んで絵を作らない。実際の絵は、すでにある絵を使う。
- 絵や結果の PNG をリポジトリの中に書かない。
- ほかにリポジトリの構文のテストやサーバーのテストを流すかは、run-tests のスキルで決める。
