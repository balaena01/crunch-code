---
name: ultimate-combo-notice-probe
description: Ultimate のコンボ通知、改行チェーン、段階上げを変更したときや、通知の瞬間に画面が止まるときに使う。通知文、提供されたグラスと通知アイコンの種類、表示前後のフレーム間隔と長い処理の件数を一表で確認する。
metadata:
  crunch-icon: "🔔"
---

1. リポジトリのルートで実行する。Node.js と Chrome または Edge が必要。`CRUNCH_SCRATCH` はセッション用の絶対パスを使う。`$skill` にこの SKILL.md があるフォルダを指定する。

   ```powershell
   node "$skill/scripts/combocheck.mjs" --help
   node "$skill/scripts/combocheck.mjs"
   ```

2. 同梱の `scripts/combocheck.mjs` はリポジトリのテスト用関数 `featureWorld`、`startServer`、`launchBrowser` で一時環境を作る。3944 番と偽 CLI を使い、画面から別の接続先への fetch は 403 にする。キー入力を再現し、送信はしない。3939 番、本物の API、普段のブラウザーは使わない。3944 番が使用中なら他のサーバーを止めず、空いてから再実行する。
3. `TEST` 表の先頭の FAIL から確認する。10 コンボ、17 打で改行して CHAIN ×1.5、再び 10、25、50、100 コンボの計 6 件。新しい段階だけ色数が付く。酒名は画面に文字で出ないため、提供したグラス（drink~）と通知の絵（icon~）から推定する。ジョッキは beer、逆三角は cocktail、フルートは champagne、ゴブレットは wine と読む。
4. 数字は通知を起こすキーの前後各 600 ms を「前>後」で示す。maxMs は最大フレーム間隔、gaps50 は 50 ms 以上の間隔の回数、longTasks は長い処理の開始件数。増えた行は同じ条件で再測定する。入力処理も含むため、1 回で原因を決めない。
5. 終了コード 0 は一致、1 は表示の違いか計測欠け、2 は実行エラー。違いがあれば `web/js/composer.js`、`web/js/ultimate/flight.js`、`web/js/ultimate/drinks.js` と照合し、実測と期待値を報告する。
