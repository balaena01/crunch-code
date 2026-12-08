---
name: http-cache-probe
description: 静的ファイルの配信（server/index.js の serveStatic・sendFile・ETag）を、使い捨てのテストサーバーで確かめる。主なパス（/、JS、CSS、web/fonts の CSS とフォント）の状態・ETag・Cache-Control・バイト数、If-None-Match での 304（GET と HEAD）、HEAD に本文が無いこと、/api/config、../ を含むパスの拒否を1つの表にする。ETag・Cache-Control・静的配信のパスの扱いを変える前と後に使う。検査のスクリプトを毎回 scratch に書かずに scripts/probe.mjs を使う。
metadata:
  crunch-icon: "🌐"
---

# 使い捨てサーバーで ETag・304・HEAD・パス走査を確かめる

`scripts/probe.mjs` は、リポジトリの scripts フォルダの lib にある testserver.mjs でテスト用のサーバーを立てる（OS の一時フォルダにデータ、偽の CLI、モデルは呼ばない）。検査が終わると、そのサーバーを止めて一時フォルダを消す。ポート 3939 は使わない（毎日使っている本番）。

## 手順

1. 空いているテスト用ポートを選ぶ（3943・3986 など）。そのポートで別のサーバーが応えていると、probe.mjs は始める前に止まる（そのときは別のポートにする）。
2. 作業フォルダ（リポジトリ）から流す。

   ```
   node <このスキル>/scripts/probe.mjs --port 3986
   ```

   - パスを足すとき: `--path /js/arena.js --path /manifest.webmanifest`
   - 結果を残すとき: `--json <scratch>/probe.json`（scratch フォルダに置く。リポジトリの中に作らない）
3. 表を読む。1行が1つの検査で、最後の列が `OK` か `FAIL`。最後の行は `RESULT: <n> OK, <m> FAIL`。終了コードは 0 = 全部 OK、1 = FAIL あり、2 = 動かせなかった。
4. 変更の前と後で比べたいときは、perf-before-after スキルの `make-before.mjs` で最後のコミットのコピーを scratch に作り（または `mkdir -p <scratch>/base && git archive HEAD | (cd <scratch>/base && tar -x -f -)`）、`--root <scratch>/base` で同じ検査を流して2つの表を並べる。

## 検査の中身

| check | 送るもの | OK の条件 |
|---|---|---|
| 200+ETag | GET | 200、ETag あり、Cache-Control あり、本文あり |
| 304 GET | GET + If-None-Match（取った ETag） | 304、本文 0 バイト、同じ ETag |
| 304 HEAD | HEAD + If-None-Match | 304、本文 0 バイト |
| HEAD no body | HEAD | 200、本文 0 バイト、同じ ETag |
| 304 weak/list | If-None-Match: `"x", W/<ETag>` | 304 |
| 200 other tag | 違う ETag | 200、GET と同じバイト数 |
| folder | `/fonts/` | 404（フォルダの中身を出さない） |
| api | `/api/config` | 200、JSON、`Cache-Control: no-store` |
| traversal | `/../`・`%2f`・`%2e%2e`・`%5c` を含むパス | 200 以外（403 か 404） |
| bad % | 壊れた % の並び | 400 |

Cache-Control の値も表に出る。今の決まりは、web/fonts の名前にハッシュが入ったファイルが `public, max-age=31536000, immutable`、それ以外の静的ファイルが `no-cache`、API が `no-store`。この決まりを変えたときは、表の値が新しい決まりと合うかを目で見る（スクリプトは値そのものを OK / FAIL にしない）。

## しないこと

- ポート 3939 のサーバーに送らない。止めない。
- `server/index.js` を node で直接 import しない（スクリプトは別プロセスで起動する）。
- サーバーを止めるときにコマンド行の文字でプロセスを探さない。スクリプトは自分で起動した PID だけを止める。途中で止めた場合も、testserver.mjs の見張りのプロセスがそのサーバーを止める。
