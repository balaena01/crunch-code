---
name: ultimate-table-occlusion-check
description: ULTIMATE のカメラ、丸窓や卓の機材、HOLD'EM の看板を変えるときに使う。通常の卓では丸窓の ARENA と手前の棒・メーターの重なりを、BUY-IN とハンド中は標準キャラの顔と看板の重なりや頭の切れを画面別に数え、変更前後の座標と画像を比べる。
metadata:
  crunch-icon: "📐"
---

1. Windows の PowerShell でリポジトリのルートを開く。`<skill>` はこのスキルのフォルダ、`<expected>` は今回案内された Scratch folder の絶対パスに置き換える。環境変数から期待値を作らない。案内がなければ書き込まない。

   ```powershell
   $check = Join-Path '<skill>' 'scripts/table-check.mjs'
   $scratch = '<expected>'
   node $check --test
   ```

2. 変更前に通常の卓なら `--bar`、HOLD'EM なら `--shots` を選ぶ。最後に出る `before.json` の絶対パスを控える。両方調べるときは記録を分ける。

   ```powershell
   $mode = '--bar'  # Use '--shots' for HOLD'EM
   node $check --scratch $scratch $mode
   ```

   毎回 `scratch-root-guard` で作業場所を確認する。新しいフォルダ内に `CRUNCH_DATA_DIR`、`TEMP`、`CRUNCH_WORKSPACE` を設定する。偽の CLI で 3974 にテストサーバーを起動し、ヘッドレス Chrome で撮影する。終了時に自分で起動したテスト環境を閉じる。使用中や起動失敗なら中止する。3939、本物のモデルや外部 API は使わない。

3. 変更後に同じセッションの記録を指定する。変更前の記録がない場合は手順 2 の単独測定として報告する。

   ```powershell
   node $check --scratch $scratch $mode --before '<before.json>'
   ```

4. 1440×900、390×844、844×390 の3画面を確認する。PNG は保存後に読み直し、指定寸法と一致したものだけを報告する。欠測やエラーを0件と扱わない。`after.json` に座標と比較結果が残る。

5. 通常の卓は `desk` の3行を見る。`overlap` は画面内で丸窓の外接矩形と重なる機材の数。`hits` は重なった機材、`outside` は完全に画面外の機材。レコードプレーヤーの針を支える棒が `rod`、左と右のメーターが `meter1` と `meter2`。前後の `barready-*.png` を開き、窓の縁やボタンに隠れていないか確認する。画面別に件数の前後、画面外の機材、目視結果と画像の場所を伝える。

   3D のため、キャンバスの位置とカメラから `port` と `parts` を画面座標に変換する。丸窓は `web/js/ultimate/industry.js` の内枠を近似し、棒とメーターは `web/js/ultimate/turntable.js` の形を使う。丸窓の中心や半径を変えたら `scripts/table-check.mjs` の `barRects` と照合する。矩形の角だけの重なりや他の物による遮りは画像で判断する。

6. HOLD'EM は着席後の `buy-in` と `hand` の計6行を見る。表の `dx`、`dy` は両目の中点の移動量（右と下が正、CSS px）。`pitch` はカメラの角度、`dPitch` は差（ラジアン）。
   `issues` は画面と状態ごとの前後の件数。目から顎までの矩形が奥の看板の矩形に触れると `sign`、頭の上端が画面かキャンバスから出ると `top` を各1件数える。表の `table-after-*.png` と同じ状態の変更前画像で目視する。

DOM で着席、操作ボタン、キャンバスの範囲を確認する。看板は `web/js/ultimate/tables.js` の奥の枠を描画時に取得し、顔は標準キャラの静止時の推定点を同じカメラで投影する。髪の動きや別のキャラの輪郭は測れない。看板の形や素材を変えたら画像と座標が合うか確認する。
