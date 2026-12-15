---
name: ultimate-eye-pixel-probe
description: ULTIMATE のカスタムキャラのまばたきや視線を変更するときに使う。原画と描画の同じ範囲で白目・虹彩・前髪の画素、島、縦幅、接触数を測り、変更前後を比べる。
metadata:
  crunch-icon: "👁"
---

1. リポジトリのルートで PowerShell を使う。`<skill>` はこのスキルのフォルダに置き換える。`CRUNCH_SCRATCH` が今回指定された作業場所と一致することを確認する。原画は許可された 1536×1024 の PNG を scratch に用意する。練習には原画の代わりに `--demo` を使える。

   ```powershell
   $cap = Join-Path '<skill>' 'scripts/capture.mjs'
   $measure = Join-Path '<skill>' 'scripts/eye-metrics.mjs'
   $art = Join-Path $env:CRUNCH_SCRATCH 'host.png'
   $before = node $cap $art
   if ($LASTEXITCODE) { throw 'Capture failed' }
   ```

2. 変更後も同じ原画で撮る。撮影ごとに scratch 内で TEMP、CRUNCH_DATA_DIR、ブラウザの保存先を分ける。Chrome または Edge の WebGL2 で `web/js/ultimate/host-eyes.js` の eyeProfile と `web/js/ultimate/shaders.js` の workshopEyes を使う。原画 art、基準 base、視線 left / right、閉じた目 blink が残る。照明と頭の動きは含まない。本番の3939、実モデル、外部APIは使わない。

   ```powershell
   $after = node $cap $art
   if ($LASTEXITCODE) { throw 'Capture failed' }
   ```

3. art.png を等倍で見て、各目と前髪の境界を囲む。左上を原点に x,y,幅,高さ を指定する。横に並ぶ3枚のポーズは各幅512。必要な目ごとに `--rect` を足す。例は合成画像用。色は原画に合わせ、各RGB成分の下限と上限を16進数で指定する。前後で同じ設定を使う。

   ```powershell
   $opts = @('--rect','180,174,61,48','--rect','266,174,61,48',
             '--white','e6e6e6-ffffff','--iris','0080a0-5fe0ff','--fringe','605080-a09fd0')
   node $measure $before $after @opts
   ```

   撮影済みならフォルダの代わりに同じ大きさの PNG を1枚または前後2枚渡せる。撮影前の記録がなければ現状だけ報告する。

4. 表を「前 → 後」で示す。色ごとに不透明度230以上の画素を数える。島は上下左右でつながる範囲。X・Y は両端を含む。art と base のずれ、虹彩の mean X が left・base・right の順に増えるかを確認する。
5. contacts は矩形内で上下左右の前髪に触れる白目の画素数。複数方向に触れても1回数える。blink shrink は白目と虹彩を合わせた縦幅が base より縮めば YES。SAME は前後の値が同じ、DIFF は変化あり。NO が続いても SAME になる。基準が空の N/A、矩形で目が切れる場合、白髪と白目など色で区別できない場合は判定を保留する。
