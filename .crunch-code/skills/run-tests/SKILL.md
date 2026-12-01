---
name: run-tests
description: Crunch Code のテストを、変えた場所に合わせて選んで流す。コードを変えたあと、コミットの前、レビュー役に渡す前に使う。どのテストを流すか（構文・言葉・サーバー・オーケストレーター・ARENA の演出・画面）と、流してはいけないもの（本物のモデル）を決める。
metadata:
  crunch-icon: "🧪"
  crunch-color: "#7cf27c"
---

# テストを流す（run-tests）

変えた場所に合うテストだけを流す。全部を流すのは、カーネル（`kernel/`）と RAID の中身（`server/orchestrator/`、`server/swarm/`）を変えたときだけ。ほかは CI（GitHub）が全部を流す。

## 毎回流すもの

```sh
node scripts/check.js        # 構文
node scripts/i18n-check.js   # 画面の言葉（日本語と英語の両方があるか）
```

## 変えた場所ごと

| 変えた場所 | 流すもの |
|---|---|
| `server/`（セッション、ハーネス、承認、API） | `node scripts/server-test.js` |
| `server/orchestrator/`、RAID、PARTY | `node scripts/server-test.js --orch` |
| `web/js/arena.js`、`audio.js`、`fx.js`、`economy.js`（ARENA の演出・音・Cr） | `node scripts/simulate.js` |
| 画面の見た目（`web/*.css`、画面の JS） | スキル `screen-check`（`npm run shot`）。広く変えたら `SWEEP_ONLY=<画面> npm run sweep` |
| `kernel/` | `npm run kernel` と `node scripts/kernel-test.mjs` |
| 秘密の値が入りそうな変更（設定、ログ、例の文） | `node scripts/secrets-check.js` |
| 全部（カーネル・RAID の中身を変えたとき） | `npm test` |

## 守ること

- テストで本物のモデルや API を呼ばない。偽の CLI（`scripts/fixtures/`）とモックを使う。
- サーバーのテストは自分の一時サーバーを 4100〜4179 番で立てる。3939 には触らない。
- 失敗したら、出力をそのまま報告する。直さずに「通った」と書かない。
- 時間のかかるテスト（`server-test.js` は数分）は、裏で流してよい。
