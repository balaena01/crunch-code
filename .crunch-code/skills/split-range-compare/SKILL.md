---
name: split-range-compare
description: 大きい JS ファイル（web/js/arena.js など）を分けた1段を確かめる。scripts/range-compare.mjs は、移した行の範囲を元のファイルの行と1行ずつ比べ、範囲ごとに違う行の数・差の行・CR/LF の数・\u と //u の行を出す（--ignore-export で、頭の export だけの違いは数えない）。scripts/line-map.mjs は、元のファイルの移した行の範囲（例 4534-4852）を移し先のファイルの行に1行ずつ対応づけ、元の範囲ごとに移し先の範囲（boss-ui.js:a-b <- 元の範囲）を出し、移し先だけの export を export added と印を付け、対応しない行を行番号つきで出して止める。scripts/stage-check.mjs は、分割前と分割後のコピーで split-check --moved（HEAD と分割前のリビジョン）、未使用 import と再エクスポートの数、simulate --coverage と i18n-check の件数、モジュールの深さとファイル数を1つの表にする。scripts/lp-load.mjs は、2つのコピーの読み込み時間を HTTP/1.1 と HTTP/2 で測る。scripts/route-wiring.mjs は、server/index.js から server/routes/ へルートを移した段の配線（import と export 名と呼び出しの引数、/api/ の path 文字列が前の index.js にあるか、段ごとの CR の数と node --check、未使用 import と使われない export）を表にする。scripts/space-scan.mjs は、移した範囲（a-b,c-d）で特殊な空白（NBSP・U+2000〜U+200B・U+FEFF など）がある行を行番号と文字コードつきで出し、移し先で同じ文字のままかを見る。分けた段の終わりに、PowerShell のループや使い捨てのスクリプトを毎回組まずに使う。読むだけで、リポジトリのファイルは変えない。
metadata:
  crunch-icon: "🔍"
---

# 分けた1段を、行の範囲と段全体で確かめる

読むだけの確認です。差や FAIL が見つかっても、ここでは直しません。計画の決まりは docs/internal/split-plan.md（2-3 節の「1 つの段の決まり」と 8 節の測り方）にあります。

## A0. 元の範囲が移し先のどこに行ったかを出す（line-map）

移し先の行番号が分からないとき、移すときに順番を入れ替えたとき、関数の中に入れて字下げが変わったときに、range-compare の前に使う。line-map.mjs を何度も流し直したり、export の追加を手で数えたりしない。

1. 元のファイルの移した行の範囲と、移し先のファイルを決める。
   - 範囲は元のファイルの行番号（例 `4534-4852`）。複数あれば `--range` を並べる。
   - 移し先は作業ツリーのファイル。行の一部だけなら `web/js/boss-ui.js:30-336` の形。
   - 元のファイルに残した行（呼び出しの行など）も対応させたいときは、元のファイルも `--to web/js/main.js:4260-4310` のように範囲を絞って足す。ファイル全体を渡すと「範囲の外」の行がたくさん出る。
2. リポジトリのフォルダで流す。元のファイルがもう行を失っているときは `--rev HEAD`。

   ```
   node <このスキル>/scripts/line-map.mjs --src web/js/main.js --rev HEAD \
     --range 5176-5505 --to web/js/boss-ui.js --ignore-indent
   ```

   - `--ignore-indent`: 行頭の空白を無視して比べる。コードを関数（`initBossUi()` など）の中に入れた段で付ける。字下げが変わった行は `indent changed` の数に出る。
   - 行は CR と行末の空白を除いて比べる。頭に `export `（`export default` は別）が付いただけの行は同じ行として対応させる。
3. 出力を読む。
   - `range a-b: N lines, M mapped, K unmatched`: 元の範囲ごとの行の数。
   - `<移し先>:c-d <- e-f`: 移し先の c〜d 行目が、元の e〜f 行目と対応する。元の行の順に並ぶ。`export added: 110,112` は、頭に `export ` が付いた移し先の行。
   - `UNMATCHED source lines`: 移し先に対応する行が無い元の行。`s:<行>` の下の `changed? <移し先>:<行>` は、同じ位置にある移し先の行（移すときに書き換えた行。例 `const x = …` → `x = …`）。
   - `target lines not from the ranges`: 元の範囲から来ていない移し先の行（import・コメント・空行・`export added`・`changed?`・other の数）。`export added (line only in the target)` は移し先だけにある export の行。`in the source outside the ranges` が出たら、範囲の取り違えを疑う。
   - `for range-compare.mjs`: そのまま A の range-compare に渡せる `--pair`。字下げが変わった範囲は range-compare では全部の行が違うと出るので、ここには出さない（数だけ出る）。
4. 終了コード 1（`FAIL: N non-blank source line(s) have no target line`）なら、UNMATCHED の行番号と `changed?` の行をそのまま報告して止める。直さない。対応しない空行は数えない（`blank unmatched` に出るだけ）。

## A. 行の範囲を元ファイルと1行ずつ比べる（range-compare）

1. 移した範囲を一覧にする。1つの範囲は `移し先:始め-終わり@元の開始行` の形。
   - 例 `web/js/arena-idle.js:9-218@391` は「arena-idle.js の 9〜218 行目が、元の 391 行目から始まる 210 行と同じはず」という意味。
   - 元の開始行が分からないときは `@auto` と書く。範囲の最初の 3 行が元のファイルで一致する場所が 1 か所だけなら、その行を使う。2 か所以上か 0 か所なら FAIL になり、候補の行番号が出るので、数字で書き直す。
   - 移し先の頭の import やクラスの行（`export class ... {`）は範囲に入れない。移した本体の行だけにする。
2. 元のファイルがもう行を失っているとき（分けたあとの作業ツリー）は `--rev HEAD` を付け、最後のコミットの元ファイルと比べる。まだ元のファイルに行が残っているときは `--rev` を付けない。
3. リポジトリのフォルダで流す（範囲の数だけ `--pair` を並べる）。

   ```
   node <このスキル>/scripts/range-compare.mjs --src web/js/arena.js --rev HEAD \
     --pair web/js/arena-idle.js:9-218@auto \
     --pair web/js/arena-prefill.js:7-400@auto \
     --pair web/js/arena-think.js:7-335@997
   ```

   差の行をもっと見たいときは `--show 20` を付ける。
   宣言を共有のファイルに移して頭に `export ` を付けた段（`main.js` の M0 の `let x` → `app-state.js` の `export let x` など）では `--ignore-export` を付ける。頭の `export `（`export default` は別）だけが違う行は同じと数え、`only by export` の行番号と、表の `only export` の列に数だけ出す。ほかの所が 1 文字でも違えば、今までどおり違う行になる。
4. 出力を読む。範囲ごとに次が出る。
   - `N lines, M differ`: 比べた行の数と、違う行の数。
   - `t:<行> "..."` と `s:<行> "..."`: 違う行の、移し先と元の中身（最初の 5 行）。
   - `LF` と `CR`: 行の数と、CR 付きの行の数（移し先 / 元）。違うと `<- differs`。
   - `\u lines`: `\u` の書き方がある行。`//u lines`: `\u` がコメントの `//u` に変わった行。数が違うと `<- count differs`。
   - 最後に全部の範囲の表と、`ok: ... (move only)` か `FAIL: ...`。
5. 全部の行がずれて違うとき（最初の行から違う）は、元の開始行の取り違えが多い。`@auto` で開始行を出し直す。

## B. 段全体を前後で比べる（stage-check と lp-load）

1. 作業場所（scratch）に2つのコピーを作る。リポジトリの中には作らない。
   - 前: その段の前のコミットを取り出す（例: `mkdir -p <scratch>/a3-before && git archive <段の前のコミット> server web scripts package.json | (cd <scratch>/a3-before && tar -x -f -)`。または `perf-before-after` スキルの `make-before.mjs`）。
   - 後: 前のコピーを丸ごと複製し、その段で変えたファイル（元のファイルと新しいファイル）だけを作業ツリーから上書きする。ほかのセッションの変更が混ざらない。
2. stage-check を、リポジトリのフォルダで流す。`--rev` には分割を始める前のコミットを渡す（arena.js なら `805cbde~1`）。

   ```
   node <このスキル>/scripts/stage-check.mjs --before <scratch>/a3-before --after <scratch>/a3-after \
     --file web/js/arena.js --rev 805cbde~1 --out <scratch>/a3-stage
   ```

   - 新しいファイルは、前のコピーに無い `<名前>-*.js` を自分で探す。別の名前なら `--new web/js/a.js,web/js/b.js` で渡す。
   - simulate は 1 コピーで約 1 分かかる。急ぐときだけ `--skip-sim`（報告では「simulate は流していない」と書く）。
3. 表を読む。
   - 1: `vs HEAD` と `vs <rev>` の両方で `split-check --moved` の全検査が ok（exit 0）。
   - 2: 未使用の import（unused）は 0 が目標。再エクスポート（re-exports）は数だけ記録する。
   - 3: i18n-check と simulate が両方 exit 0。simulate の「never」（一度も呼ばれないメソッド）が増えていないか。`ReferenceError!` が出たら import の落とし。
   - 4: max depth が増えたら FAIL。`new at depth` の行で、どのモジュールが深くなったかを見る。移すコードだけが import していたモジュールは、元のファイルに名前なしの import（`import './theater.js';`）を残すと深さが戻る。
   - modulepreload が増えたら FAIL。計画どおり足さない。
   - 各コマンドの全文は `--out` のフォルダの `.log` にある。
4. 読み込み時間を、HTTP/1.1 と HTTP/2 で1回ずつ測る（ヘッドレスの Chrome / Edge と、使い捨てのテストサーバーを使う。ポート 3980 から。3939 は使わない）。

   ```
   node <このスキル>/scripts/lp-load.mjs --rounds 9 before=<scratch>/a3-before after=<scratch>/a3-after
   node <このスキル>/scripts/lp-load.mjs --rounds 9 --h2 before=<scratch>/a3-before after=<scratch>/a3-after
   ```

   - 片道 100 ms・下り 10 Mbps・キャッシュなしが既定（8 節と同じ）。HTTP/2 は openssl で使い捨ての証明書を一時フォルダに作る。
   - 同じ版どうしでも ±40 ms ほどぶれる。その中の差は「変わらない」と書く。
   - `page error` の行が出たら、そのまま報告する。
5. 報告する。
   - stage-check の表と、lp-load の DOMContentLoaded・FCP・JS の数を「前 → 後」で並べる。docs/internal/split-plan.md の 8-4 節の表と同じ列（HTTP/1.1 前 → 後、HTTP/2 前 → 後、JS の数、モジュールの段）にする。
   - FAIL（終了コード 1）なら、表の FAIL の行とログの該当行をそのまま書いて止める。直さない。

## C. server/index.js から移したルートの配線を確かめる（route-wiring）

server/index.js のルートを server/routes/ へ移した段ごとに使う。range-compare は行の範囲しか見ないので、呼び出し・path・import はここで見る。grep や段ごとの検査を手で組み直さない。

1. リポジトリのフォルダで流す。`--rev` は前の index.js があるコミット（ルートがまだ index.js にあった版。既定 HEAD）。

   ```
   node <このスキル>/scripts/route-wiring.mjs --rev HEAD
   ```

   - 段を分けて見るときは `--stage O1=server/routes/push.js,server/routes/equip.js --stage O2=server/index.js` のように並べる。付けないと、index.js とルートのファイルが1つずつ別の段になる。
   - 前の index.js を git から取れないとき（コピーで比べるとき）は `--old <ファイル>`。コピーを見るときは `--index <コピー>/server/index.js --routes <コピー>/server/routes`。
   - 次の段に渡す一覧を残すときは `--out <scratch>/route-wiring.json`（作業場所に置く）。
2. 出力を読む。
   - `== 1. wiring`: index.js が `./routes/*.js` から import した名前ごとに、export があるか（`exported:yes`）、index.js の呼び出しの行と引数、移し先の関数の引数（`params`）。`FAIL not exported`・`FAIL never called`（import したのに呼ばない）・`FAIL no import`（`xxxRoute(` を呼ぶのに import が無い）・`FAIL not imported`（どこからも import されないルートのファイル）。`warn args` は引数の数か名前の並びが違う（例 `3:m≠p 4:p≠m` は p と m の取り違え）。`result not returned/assigned` は呼び出しの結果を return も代入もしていない。
   - `== 2. /api/ paths`: ルートのファイルの `/api/...` の文字列ごとに、前の index.js の行（`old:1042`）。`NEW` は前の index.js に無い文字列（移すときに書き換えた）。`LOST` は前の index.js にあって、今の index.js にもルートのファイルにも無い文字列。`(also in index.js now)` は index.js の振り分け（`p.startsWith('/api/push')` など）にも残っているという印で、FAIL ではない。
   - `== 3. stages`: ファイルごとの LF と CR の行の数と node --check。`MIXED-EOL` は1つのファイルに CRLF と LF が混ざっている。`failed stages` にどの段で落ちたかが出る。index.js が CRLF でルートのファイルが LF なのは、今のリポジトリのままなので FAIL にしない。
   - `== 4. for the next stage`: 未使用の import（リポジトリの scripts フォルダにある split-check.mjs の解析を使う）と、server/ のどのファイルからも使われないルートの export。FAIL にはしない。次の段で消すものとして報告する。
3. 終了コード 1 なら、最後の `FAIL:` の行をそのまま報告して止める。直さない。

## D. 移した範囲の特殊な空白を、移し先と比べる（space-scan）

移す範囲に特殊な空白（U+00A0 の NBSP、U+2000〜U+200B、U+202F、U+FEFF、U+180E など）が混ざるかを、移す前と移したあとに確かめる。range-compare の `\u lines` は `\u` の書き方しか見ないので、生の文字はここで見る。PowerShell や `node -e` の検査を手で組まない。コマンドに不可視の文字を直接書かない（引数で渡すのは行の範囲だけ）。

1. 移す前（どの行に混ざるかを知りたいとき）は、元のファイルと範囲だけを渡す。範囲は `a-b,c-d` で1つの `--range` にまとめられる。

   ```
   node <このスキル>/scripts/space-scan.mjs --src web/js/main.js --range 300-420,4534-4852
   ```

   - `s:318  U+00A0@38` は、元の 318 行目の 38 文字目が U+00A0 という意味。
   - `--whole` を付けると、範囲の外にある行も `318(U+00A0)` の形で出る。範囲の取り違えを見つけるのに使う。
2. 移したあとは、元のファイルを `--rev HEAD` で読み、移し先を `--to` で並べる。移し先の一部だけなら `--to web/js/celebrate.js:120-200`。どこへ移ったか分からないときは、候補のファイルを全部 `--to` に並べる。

   ```
   node <このスキル>/scripts/space-scan.mjs --src web/js/main.js --rev HEAD --range 300-420 \
     --to web/js/celebrate.js --to web/js/main.js
   ```

3. 出力を読む。
   - `-> <移し先>:<行> same`: 同じ文字のまま移った（CR と行末の空白は無視して比べる）。
   - `-> <移し先>:<行> SPACES DIFFER (target: ...)`: 特殊な空白を普通の空白に直すと同じになる行はあるが、文字が違う。移すときに NBSP が普通の空白になったか、別の文字になった。`target: none` は特殊な空白が全部消えた。
   - `-> MISSING in the targets`: 移し先に対応する行が無い。`--to` のファイルか範囲の取り違えを疑う。
   - `== count by character`: 文字コードごとの数（範囲 / 移し先）。違うと `<- differs`。移し先を範囲で絞らないと、移していない行の分だけ移し先の数が多くなる。
4. 終了コード 1（`FAIL: N missing, M with different spaces`）なら、FAIL の行の行番号と文字コードをそのまま報告して止める。直さない。行の中身は不可視の文字を含むので、報告には行番号と文字コードだけを書く。

## してはいけないこと

- 差を見つけても、移し先や元のファイルを書き換えない（報告だけ）。
- `index.html` に `<link rel="modulepreload">` を足さない（8 節で測って、足さないと決めた）。
- コピー・ログ・結果のファイルを、リポジトリの中に作らない。作業場所（scratch）に置く。
- `server/index.js` を node で import しない。lp-load はリポジトリの scripts フォルダの lib にある testserver.mjs で、コピーの server/index.js を別のプロセスとして起こし、終わったら覚えた PID だけを止める。
- ポート 3939 を使わない（lp-load の `--port` は 3939 に重ならないようにする）。
