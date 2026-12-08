---
name: slot-balance-sweep
description: SHIP IT スロット（server/slot.js）の数値（QUOTAS のノルマ、ODDS・PRICES、TICKETS、BUG_RATES、パッチの rarity や fx など）を、ファイルを書き換えずに数通り試し、リポジトリの scripts フォルダにある slot-sim.mjs の結果（greedy の到達率 v0.1〜v1.0、ベットの戻り、random の戻り、時間、--check の判定）を候補ごとに1行の表で比べる。slot.js のバランスを直す前に使う。値を決めてから slot.js に1回だけ書き込み、slot-sim --check で確かめる。差し替えのスクリプトを毎回 scratch に書かずに scripts/tune.mjs を使う。
metadata:
  crunch-icon: "🧮"
---

# slot-balance-sweep

server/slot.js を何度も直して slot-sim を流し直す代わりに、候補の値を先に表で比べる。

## 手順

1. 変えたい数値の場所を server/slot.js で確かめる（`QUOTAS`、`ODDS`、`PRICES`、`TICKETS`、`BUG_RATES`、`RETURNS`、`KINDS`、`FAVORITES`、`PATCHES` / `PATCH` など）。
2. リポジトリのフォルダで、候補を `--try` で並べて流す。最初の行 `base` は今のファイルのまま。

   ```
   node <このスキル>/scripts/tune.mjs --try "QUOTAS.3=4500" --try "QUOTAS.3=5000,PATCH.testSuite.rarity=rare" -- --runs 1000 --check
   ```

   - `--try` 1つが候補1つ。1つの候補で複数の値を変えるときはカンマでつなぐ。
   - `--` の後ろは、リポジトリの scripts フォルダにある slot-sim.mjs（以下 slot-sim）にそのまま渡す。比べるときは `--runs 1000`、範囲の判定も見るときは `--check`、ディーラーの推し絵柄を変えるときは `--fav <symbol|none>` を付ける。
   - 候補ごとに別の子プロセスで流すので、前の候補の値は残らない。
   - 全部の出力を見たいときは `--raw`。
3. 表を読む。列は greedy の到達率（v0.1〜v1.0）・greedy の戻り・random の戻り・greedy の時間（p50 / max 分）・check（`ok`、外れた項目の `FAIL ...`、`--check` なしは `-`）。範囲は slot-sim の `ranges` にある。
4. 値を決めたら、server/slot.js に1回だけ書き込む（編集のツールで）。
5. 確かめる。slot-sim を直接、リポジトリの scripts フォルダで流す（slot-sim は自分の場所から server/slot.js を読むので、フォルダを移っても同じ結果になる）。

   ```
   cd scripts
   node slot-sim.mjs --runs 1000
   node slot-sim.mjs --check
   ```

   表の最後の候補の行と、手順5の数字が同じになることを見る（種は固定なので、同じ値・同じ `--runs` なら同じ数字が出る）。

## 変えられるもの・変えられないもの

- 変えられる：export されたオブジェクトや配列の中身（`QUOTAS.3`、`ODDS.epic`、`TICKETS.start`、`BUG_RATES.0`、`KINDS.full`、`FAVORITES.kujira`、`PATCH.<id>.rarity`、`PATCH.<id>.fx.luck`）。`PATCH` と `PATCHES` は同じオブジェクトなので、`PATCH.<id>` を変えれば両方に効く。
- 変えられない：数だけの export（`SPINS`、`ROUNDS`、`SPRINTS`、`SLOTS`、`OFFERS`、`FAVORITE_BONUS`）。tune.mjs は ERROR の行を出す。これを試すときは、リポジトリの外（作業場所）に slot.js をコピーして直す。
- ない名前（打ち間違い）は ERROR の行になり、終了コードは 1。
- 読み込みの時に1回だけ計算される値（`SHAPES` など）は、元の値を変えても計算し直されない。

## しないこと

- 比べるために server/slot.js を何度も書き換えない。書き込みは決めた値の1回だけ。
- 一時スクリプトをリポジトリの中に置かない。
- slot-sim の `ranges`（合格の範囲）を、数字を通すために広げない。広げるなら理由をユーザーに伝える。
