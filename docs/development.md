# 開発メモ

Crunch Code を直す人向けのメモ。使い方は [README](../README.md)。

## URL パラメータ

- `?demo`: 自動で打鍵して送信するデモ
- `?replay`: `web/dev/replay.json` に記録したイベント列を元のタイミングで再生する（`?replay=2` で2倍速）。サーバー側のモデルなしで演出を調整できる
- `?switcher` / `?options=models` / `?newsession` / `?modelmenu` / `?folderbrowser`: それぞれの画面を開いた状態で起動する
- `#<セッションID>`: そのセッションを開く（表示中のセッションは常に URL に反映される）
- `/?raid=demo`: RAID の流れを最初から最後まで再生する（`&seek=14&hold` で途中の場面を止めて見られる）
- `?celebrate=1..5`: 指定した段階の当たり演出。`?tier=0..6`: 画面の色の段。`?finale=1..3`: 払い出しクライマックス
- `?replay&seek=12`: 録画したターンの12秒地点まで一気に早送りする（特定の演出だけ繰り返し確認したいとき用）

## 画面の言語を足す

- **画面の文字**: `web/js/locales/*.js` に日本語と英語を並べて持ち、`t('キー')` で表示する。言語を足すときは、各ファイルに辞書を1つ足す。

言語のチェックは `npm run i18n`（[testing.md](testing.md)）。
