---
name: guard-js-rust-parity
description: Crunch Code のスキル書き込み判定を直す前後に、同じ合成例で JS と Rust の警告数と片方だけが警告する例を比べる。相対パスや PowerShell の前置きで判定が変わるときや、Windows の CI だけで失敗するときに、長いパス・8.3 短い名前・連結点の差を調べる。
metadata:
  crunch-icon: "⚖"
---

# JS と Rust の禁則判定を比べる

1. 例を増やす場合は実行前に scripts/cases.json のコピーを scratch に用意し、下の `$table` を差し替える。リポジトリ直下で PowerShell を開く。下の `$skill` に、このスキルのフォルダを指定する。Node.js、rustc、Cargo と取得済みの依存が必要。例の文字列は実行しない。実データやログを表に入れない。

```powershell
$skill = (Resolve-Path '.crunch-code/skills/guard-js-rust-parity').Path
$env:TEMP = $env:CRUNCH_SCRATCH
$env:TMP = $env:CRUNCH_SCRATCH
$table = Join-Path $skill 'scripts/cases.json'
$run = Join-Path $skill 'scripts/parity.mjs'
$before = Join-Path $env:CRUNCH_SCRATCH 'before.json'
$after = Join-Path $env:CRUNCH_SCRATCH 'after.json'
node $run $table $before
```

2. 各行の `id` は固有にし、`input` は1行にする。`entry` は書き込み先なら `writesHome`、PowerShell 文なら `boundScriptCall`。同じ架空ホームの repo を long、8.3、junction の各経路で開く。`{data}` も同じ経路にする。Windows 以外や経路が使えない場合の SKIP は未検査として報告する。

3. `true` は警告あり。server/skills/guard.js の skillsHomeWrite と shell/crates/crunch-guard/src/skills.rs の skills_home_write を比べる。scripts/evaluate.mjs は経路ごとに別の Node で動く。scripts/check.rs は scratch でビルドする。server/tools.js の touchesDataDir は JS のみの参考値で、unpaired として警告数から外す。

4. jsWarnings と rustWarnings は経路ごとの警告数。jsOnly と rustOnly は片方だけの警告、same は一致。差の表の form と id を確認する。両方が同じように変わる例も Path differences に出る。リポジトリの `scripts` フォルダにある `guard-command-test.mjs` の期待値と照らし合わせる。ビルド失敗は一致に数えない。

5. 修正後に同じ表で再実行する。出力は scratch 直下の新しい名前にする。JSON の rows で経路と id を照合し、前後の件数と残った差を報告する。

```powershell
node $run $table $after $before
```

6. 実際の Windows CI で調べるときは、スキルを置いたランナーで、既存の Rust バイナリを用意した検査ステップに限って次のコマンドを使う。ワークフローを勝手に変更しない。

```powershell
$repoTest = Join-Path 'scripts' 'guard-rust-test.mjs'
node --require (Join-Path $skill 'scripts/ci.cjs') $repoTest
```

子の guard-command 行に親の parentNode と、RUNNER~1 が実際の短い名前かを記録する。yes は短い名前、no (junction) は代わりの連結点。unknown や行がない場合は未確認。手元の CI=false の値は実 CI の報告に使わない。
