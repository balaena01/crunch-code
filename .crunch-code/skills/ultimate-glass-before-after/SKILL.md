---
name: ultimate-glass-before-after
description: ULTIMATE の酒場でグラスの形や配置、割れる音を調整するときに使う。4種の画面上の位置と大きさ、音の周波数・長さ・音量設定を変更前後で比べ、目標との差も同じ表に出す。
metadata:
  crunch-icon: "🎵"
---

1. リポジトリのルートで、`$skill` にこの SKILL.md のあるフォルダの絶対パスを入れる。変更前に次を実行する。

   ```powershell
   $probe = Join-Path $skill 'scripts/glass.mjs'
   node $probe --save first
   ```

   `CRUNCH_SCRATCH` に数値だけを保存する。同名の記録は上書きしない。別の比較では両方のコマンドの `first` を未使用の英数字に変える。

2. 変更後に同じセッションで実行する。例の目標値は依頼に合わせる。目標がなければ `first` まで実行する。

   ```powershell
   node $probe --compare first mug.w=80 noise1.dur=60
   ```

   変更前の記録がない場合は `node $probe --check` で現状を2回測る。変更前後の差は不明と伝える。

3. 表の各行は `fields` の順に読む。差は「後 − 前」、目標欄の括弧は「後 − 目標」。変わった値と目標までの増減を単位付きで伝える。

   - `web/js/ultimate/drinks.js` の mug・cocktail・flute・goblet を正面の卓（1440×900）に並べる。左上の x・y、幅 w、高さ h は頂点を画面に映した範囲（px）。透明度や他の物による隠れは含まない。
   - `web/js/ultimate/sound.js` の glass と `web/js/audio.js` の _clink を乱数 0.5 で実行する。tone と noise の開始時刻・長さは ms、開始・終了周波数は Hz。gain は音量の設定値。追加や削除があれば呼び出し順と開始時刻を照合する。
   - サーバー起動や音の再生は不要。実際の聞こえ方や見やすさを数値だけで断定しない。
