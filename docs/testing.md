# テスト

```sh
npm test        # 構文チェック + 秘密の混入チェック + 言語チェック + 回帰シミュレーション + カーネルテスト + サーバーテスト
npm run sweep   # 全画面をスマホの幅（390px）で開いて、はみ出し・横スクロール・切れた文字・縦書きを探す。続けて、開いた折りたたみ端末の大きさ（720×620・890×626、PC の画面）で一部の画面と BOSS・警告を開き、同じ検査に加えて ARENA とモーダルの位置を見る。どの画面でも、ページの JS のエラーで落ちる（Chrome / Edge が要る）
npm run secrets # API キー・トークン・秘密鍵・個人のメールアドレスがリポジトリに入っていないか
npm run i18n    # 日本語・英語の辞書のチェックだけ
npm run links   # README.md・README.ja.md・SECURITY.md・docs 配下の相対リンクと GitHub 規則の #アンカーを検査（node scripts/links-check.mjs）
npm run sim     # シミュレーションの詳細出力（--trace でシーン遷移を1秒ごとに表示。--coverage で一度も呼ばれない ARENA のメソッドを出す）
node scripts/split-check.mjs web/js/arena.js --moved   # 大きいファイルを分けたあと、名前の行き先と import を確かめる（下の「大きいファイルを分けるとき」）
node scripts/server-test.js --casino   # AI が止まっているときの Cr のゲーム（DOUBLE UP・HOLD'EM・SHIP IT）の検査だけ（下の「カジノ」）
node scripts/server-test.js --storage  # 作業場所の自動の削除・大きさ・空きの知らせの検査だけ（下の「作業場所と空き」）
node scripts/session-store-test.mjs --server   # セッションの保存（新しい形・移し・書きかけの直し）の検査だけ（下の「セッションの保存」）
node scripts/server-test.js --media    # LOG の画像と動画（/api/sessions/:id/file: 出す場所・断る場所・種類・大きさ・動画の Range）の検査だけ（scripts/lib/media-checks.mjs。動画のファイルはテストの中で一時フォルダに作る）
node scripts/slot-sim.mjs --check      # SHIP IT のつり合いと 1 回の長さの見積もり（下の「カジノ」）
node scripts/lib/acp-checks.mjs        # ACP の READ モードと Antigravity の選択肢カード（19 件）
node scripts/harness-abort-test.mjs    # STOP 時に CLI の子・孫プロセスごと止まるか（26 件）
node scripts/codex-sandbox-test.mjs    # Codex の read-only サンドボックス案内（12 件）
node scripts/kernel-fetch-test.mjs     # カーネル配布物の取得フォールバック（HTTPS → curl → gh）と SHA-256 検証
node scripts/desktop-test.mjs          # CRUNCH_SUPERVISOR=desktop の起動・再起動・ロックと grep / crunch-proc（31 件）
node scripts/sh-test.mjs               # 専用シェル crunch-sh の統合検査（バイナリが無ければ警告でスキップ、CRUNCH_SH_REQUIRE=1 で必須）
node scripts/guard-rust-test.mjs       # crunch-guard と JS ガードの一致検査（81 件。バイナリ不在時は同上）
node scripts/fs-img-rust-test.mjs      # crunch-fs・crunch-img と JS の一致検査（68 件。バイナリ不在時は同上）
npm run record  # 全承認のデモターンを録画して web/dev/replay.json を更新
node scripts/perf.mjs  # 画面の重さを測る（Chrome / Edge が要る。CI では動かさない。下の「画面の重さ」）
npm run shot -- --phone --desk --query guild=skills   # 画面のスクリーンショット（下の「スクリーンショット」）
node scripts/readme-shots.mjs  # README と docs/guide の画像を撮り直す（Chrome / Edge が要る。CI では動かさない。下の「README の画像」）
```

## テストのデータフォルダ

テストは、本物のデータフォルダ（`~/.crunch-code`）に触れない。サーバーのモジュールは、読み込まれた最初の 1 回だけ `CRUNCH_DATA_DIR` を読んで、データフォルダ（`server/settings.js` の `DATA_DIR`）を決める。そのあとの import も、その値を使う。そのため、サーバーのモジュールを読むテストのプロセスは、**最初の import** を `scripts/lib/test-env.mjs` にする。静的な import は書いた順に動くので、ほかのモジュールより先に `CRUNCH_DATA_DIR` が決まる。`test-env.mjs` は、`CRUNCH_DATA_DIR` がテスト用のフォルダならそのまま使い、入っていないときや、テスト用でないときは、OS の一時フォルダに新しいフォルダを作って入れる。テスト用のフォルダとは、OS の一時フォルダの中にあり、`~/.crunch-code` でも、それを含むフォルダでも、その中（`scratch/` のほかは）でもないもの（`scripts/lib/test-paths.mjs` の `notTestDir`）。サーバーのモジュールを読んだあと、テストは `checkDataDir()` を呼ぶ。`DATA_DIR` がそのフォルダでなければ、何も書かずに理由を出して止まる（終了コード 3）。検査がデータフォルダから来たパス（`GM_ROOT`・`SKILLS_DIR` など）を消す・書く前には `testPath()` を通す。`scripts/lib/testserver.mjs` の `startServer` も、データフォルダがテスト用のフォルダでなければサーバーを起こさない。`scripts/lib/datadir-checks.mjs` は、わざと順番を間違えたテストのプロセス（ホームを一時フォルダに向けた子プロセス）が止まり、何も書かないことを確かめる。2026-12-06 に、データフォルダを決める前にサーバーのモジュールを読んだテストが、ユーザーの `gamemaster/instructions.md` を消したため。

## スクリーンショット

`npm run shot` は、テスト用のサーバー（偽の AI、一時的なデータフォルダ、`CRUNCH_USAGE_AUTO=off`）を自分で立てて、ヘッドレスの Chrome / Edge で画面を撮る。撮った PNG のパスを1行ずつ出す（進み具合は stderr）。本物のモデルは呼ばない。スキル `screen-check`（`.crunch-code/skills/screen-check/SKILL.md`）が、AI に使い方を伝える。

```sh
npm run shot -- --phone --desk --query guild=skills --out <作業場所>
npm run shot -- --phone --prompt "テストを流して" --wait 2500      # 先にモックで1ターン動かしてから撮る
npm run shot -- --attach --port 3943 --size 1280x800 --click "#btn-guild" --wait .gd-tabs
```

- `--port`（最初 3944）: 3939 は断る。ポートがもう答えるときは断る（`--attach` で、そのテスト用サーバーを使う。止めない）。
- 大きさ: `--phone`（390×844、DPR 2）、`--desk`（1440×900、最初の値）、`--size 1280x800`。並べると1つにつき1枚。
- 開く画面: `--query`（`?` の後ろ。`guild=<タブ>`、`options=sound`、`grimoire` など）、`--hash`、`--prompt`（新しいセッションに指示を送り、ターンが終わるか BOSS が出るまで最大60秒待つ）、`--click <css>`（何回でも、順に）。
- `--wait <ミリ秒か CSS>`（最初 1500）、`--lang ja|en`（最初 ja）、`--name`（ファイル名の頭）、`--out`（最初は OS の一時フォルダの新しいフォルダ）。
- 共通バトルと SHOP を見る開発用の表示（どれもサーバーには何も送らない）: `--query battle=123456789`（HUD にとても大きなバトルを出す。大きな数が箱に収まるか）、`--query bonus=demo`（BOSS DEFEAT BONUS の数え上げだけを流す。`bonus=dodge` で DODGE BONUS）、`--query econ=max --click "#btn-shop"`（SHOP の全部の売り物を最大の LV で出す）、`--query records`（RECORDS を開く。`records=stats`・`records=dex` でそのページ）。スマホの HUD は STATUS のページにあるので `--click "#m-open-side"` を足す。
- 立てたサーバーとブラウザは、起動したときに覚えたプロセス ID だけで止める（普通の終わり、失敗、Ctrl+C、3分の時間切れ。スクリプトが外から止められたときも、横の見張りのプロセスが止める）。サーバーとブラウザの立て方は `scripts/lib/testserver.mjs`（`scripts/perf.mjs` と共通）。
- 終わりのコード: 0 撮れた、2 オプションの間違い、3 ポートを断った・使われている、4 ブラウザがない、1 そのほか。

## API に変更を送るスクリプト（画面の通行証）

サーバーは、`/api/` への GET 以外を、画面の通行証（`server/pass.js`）がないと 403 で断る。テストの道具がテスト用のサーバーに変更を送るときは、`scripts/lib/page-pass.mjs` で、画面と同じ取り方（`Origin` 付きの `POST /api/pass`）で通行証を受け取り、クッキーとヘッダーを付けて送る。

- `scripts/lib/testserver.mjs` の `request`、`server-test.js` の `request`・`sse`、`sweep.mjs`・`readme-shots.mjs`・`restart-checks.mjs`・`update-checks.mjs`・`signin-checks.mjs` は、もうそうしている。断られたら（別のデータフォルダのサーバー）、1 回だけ受け取り直す。
- 通行証のない変更が断られることは、`scripts/lib/pass-checks.mjs` が確かめる。そこでは、わざと通行証なしで送る。
- 3939 には通行証を取りに行かない（`fetchPass` が断る）。

## README の画像

`node scripts/readme-shots.mjs` は、README と `docs/guide/` が使う画像（`docs/images/` の PNG）を撮り直す。**画面を変えたら、このコマンドで README の画像を撮り直す。** CI では動かさない。

```sh
node scripts/readme-shots.mjs                    # 全部の画像
node scripts/readme-shots.mjs hero phone         # 名前で選ぶ（名前と画像の一覧は --help）
node scripts/readme-shots.mjs --out <作業場所>     # 別のフォルダに書く（今の画像と比べてから入れ替えるとき）
```

- テスト用のサーバーを、ポート 3948 で立てる（`--port` で変えられる。3939 は断る）。データフォルダ・試しのプロジェクト・ホームフォルダは、OS の一時フォルダに作る。偽の CLI の環境変数 4 つ（`CRUNCH_CLAUDE_BIN`・`CRUNCH_CODEX_BIN`・`CRUNCH_GROK_BIN`・`CRUNCH_GEMINI_BIN`）は、スクリプトの中で必ず指定する。本物のモデルは呼ばない。
- 画像ごとに、前の画像のセッションを止めて消してから撮る。どの画像も同じ状態から始まる。
- 頭の画像（`hero`）とスマホの画像（`phone`）は、Cr を 2,578 にしてから撮る。Cr は、ページがタップの Cr を送るのと同じ `/api/progress/ops` で入れる。色の段・BOSS・警告・録画の再生は、開発用の表示（`?battle=`・`?boss=`・`?hazard=`・`?replay` など。[development.md](development.md)）を使う。
- 画面の言語は日本語（日英の README で同じ画像を使う）。GameMaster の画像（`gamemaster`、`feature-gamemaster.png`）だけは英語の画面で撮る。偽の GM（`server/gm/mock.js` の `[gm-boss]` と、撮影用の `title=`・`task=`・`say=`・`note=`・`then=`）がセッションを作って指示を送る。そのセッションが SHELL DRAGON で止まり、通知で起きた GM がカードに見立てを書いたところを、LOG の上からカードの下まで切り出す。GameMaster は消せないので、この画像はいつも最後に撮る（名前で選んでも、表の順に撮る）。
- GameMaster の画像の LOG には、試しのプロジェクトのパス（一時フォルダ）が出る。撮る前に、画面の文字のそのパスだけを作り物の `~/projects/crunch-demo` に置き換える（`demoDir`）。ほかのパスは置き換えないので、写れば失敗になる。
- ユーザー名の入ったパス（一時フォルダ・ホームフォルダ）が出る場所（空のセッションの LOG、GUILD → SKILLS の一番下の行）は、画像ごとの切り出しで外す。書く前に、写る範囲の文字にそのパスがないかを調べる。ダイアログの下に隠れている文字は数えない。パスが写るときは、その画像を書かずに失敗にする。
- 400 KB を超えた画像は、行の終わりに `(over 400 KB)` と出す。
- 立てたサーバーとブラウザは、起動したときに覚えたプロセス ID だけで止め、一時フォルダを消す（失敗・Ctrl+C・10 分の時間切れのときも）。
- 画面が変わっていない画像は撮り直さない（git に同じような画像が増えるため）。撮り直したら画像を開いて中身を確かめ、README（英語の `README.md` と日本語の `README.ja.md` の両方）と `docs/guide/` の alt の文が合っているかも見る。
- 終わりのコード: 0 書けた、1 書けない画像があった（画像ごとに理由を出す）、2 オプションの間違い、3 ポートを断った・使われている、4 ブラウザがない。

GitHub Actions のワークフローは、通常のテスト用 3 つ（`test.yml`・`kernel.yml`・`sh.yml`）と、リリース・ビルド用 3 つ（`kernel-release.yml`・`sh-release.yml`・`desktop-build.yml`）の計 6 つに分かれている。

- `.github/workflows/test.yml`: ブランチへの push と pull request のたびに、**Linux（`test`、Node 22）と Windows（`test-windows`、Node 22、PowerShell 7）の 2 ジョブを並列**で動かす（Rust ビルドはしない）。タグの push では動かない。Windows ジョブは、8.3 短縮パスを避けるため `TEMP`/`TMP` を `RUNNER_TEMP` に向け、`sweep` の直前に Chrome / Edge が見つかることを明示的に確認する。各ジョブは次の順に動く。
  1. `node scripts/kernel-release.mjs place`: `kernel/release.json` の `repo`（現在は `balaena01/crunch-code-kernel`）にあるリリースから各 OS 用カーネルを取得する。取得の順番は、Node の HTTPS、取れなければ `curl`、それでも取れなければ `gh`（`--repo github.com/<repo>`）（`server/release-fetch.js`）。pin がこのソースのもので、SHA-256 が合うときだけ、ビルドと同じ場所（`kernel/.lake/build/bin/`）に置く。合わないときは警告を出して、カーネルなしで進む。
  2. `node scripts/sh-release.mjs place`: `shell/release.json` に pin された `crunch-sh` がこのソースに合うときだけ取得する（取得の順番はカーネルと同じ）。一致すれば `shell/target/release/` にも配置する。未 pin またはソース変更直後は警告を出してそのまま進む。
  3. `npm test`（`CRUNCH_TEST_NO_ORCH=1`。カーネルがあれば `kernel-test.mjs` も動く。RAID / Swarm は後ろの `--orch` で 1 回だけ流す）。
  4. `node scripts/slot-sim.mjs --check`。
  5. Node だけで動く個別テスト 5 本: `scripts/lib/acp-checks.mjs`、`scripts/harness-abort-test.mjs`、`scripts/codex-sandbox-test.mjs`、`scripts/kernel-fetch-test.mjs`、`scripts/desktop-test.mjs`。
  6. Rust バイナリを使う 3 本: `scripts/sh-test.mjs`、`scripts/guard-rust-test.mjs`、`scripts/fs-img-rust-test.mjs`。一致する `crunch-sh` バイナリがあれば全部流し、無ければ警告を出して終了コード 0 で飛ばす（`test.yml` は赤くならない）。
  7. `node scripts/server-test.js --orch`（RAID と Swarm。カーネルがないと、カーネルの確認と Swarm の確認は飛ばす）。
  8. `npm run sweep`。
  9. `node scripts/links-check.mjs`（Linux ジョブのみ、`if: ${{ !cancelled() }}`。前のステップが落ちても Markdown のリンク切れを同じ実行で報告する）。
- `.github/workflows/kernel.yml`: カーネルに関わるファイルが変わった push と pull request のときだけ、Linux と Windows で動く。Actions の画面から手で動かすこともできる（`workflow_dispatch`）。Mac のビルドは、リリースのとき（`kernel-v*` のタグ、`kernel-release.yml`）だけ動く。Mac は分数が 10 倍で数えられるため。
  - 関わるファイル: `kernel/**`（Lean のソース・`lean-toolchain`・`lakefile.lean`・`lake-manifest.json`・`release.json`）、`.gitattributes`（カーネルのファイルの改行）、`server/kernel/**`（指紋 `sourceHash`・カーネルの起動と形式・RAID と Swarm のゲート）、`scripts/kernel-*.mjs`、`kernel.yml` 自身。
  - 中身: `lake build`、`kernel-release.mjs verify`、`kernel-test.mjs`。Linux では、ビルドしたものが pin したカーネルと違うとき（カーネルのソースが変わったとき）と、手で動かしたときだけ `server-test.js --orch` も流す。pin がこのソースのものなら、`verify` でビルドと pin が同じバイトだと分かっていて、`test.yml` が同じカーネルで流しているため。
- `.github/workflows/sh.yml`: Rust の専用シェル（`shell/`）やデスクトップ版（`desktop/`）に関わるファイルが変わった push・pull request と、`workflow_dispatch` で Linux・Windows の両方で動く（`kernel.yml` の姉妹ワークフロー）。Mac のリリースビルドは `sh-v*` タグの `sh-release.yml` だけ。
  - 関わるファイル: `shell/**`、`desktop/**`、`server/sh/**`、`server/approvals.js`、`server/outcome.js`、`server/storage.js`、`server/characters/**`、`scripts/sh-test.mjs`、`scripts/lib/sh-*.mjs`、`scripts/*rust-test.mjs`、`scripts/desktop-test.mjs`、`.github/workflows/sh.yml`。
  - 中身: `shell/` で `cargo clippy --all-targets --locked -- -D warnings`・`cargo test --locked --workspace`・`cargo build --release --locked`、`scripts/sh-release.mjs verify` のあと、`CRUNCH_SH_REQUIRE=1` 付きで `sh-test.mjs`・`guard-rust-test.mjs`・`fs-img-rust-test.mjs`（バイナリ不在なら必ず失敗）と `desktop-test.mjs` を流す。Windows ジョブでは続けて `desktop/` の `cargo clippy --all-targets --locked -- -D warnings` と `cargo test --locked` も流す（Linux では Tauri のシステム依存を避けて飛ばす）。
- リリース・ビルド用ワークフロー:
  - `.github/workflows/kernel-release.yml`（`kernel-v*` タグ）: Linux・Windows・macOS で Lean カーネルをビルドし、`KERNEL_RELEASE_TOKEN` を使って `balaena01/crunch-code-kernel` の GitHub Release に公開する（[カーネルの配布](kernel.md#6-ビルドと配布)）。
  - `.github/workflows/sh-release.yml`（`sh-v*` タグ）: Linux・Windows・macOS で `crunch-sh` をビルド・検査し、`GITHUB_TOKEN` でこのリポジトリ（`balaena01/crunch-code`）の GitHub Release に公開する（`--latest=false`）。公開後、`node scripts/sh-release.mjs pin <タグ>` で `shell/release.json` を更新する。
  - `.github/workflows/desktop-build.yml`（`workflow_dispatch` / タグ）: Windows で `crunch-sh` をビルドし、`scripts/desktop-stage.mjs` で公式 Node 22 LTS・ランタイム一式をステージング、`CRUNCH_DESKTOP_REQUIRE=1 node scripts/desktop-test.mjs` で E2E 検査を通したあと、Tauri v2 の NSIS インストーラー（`*-setup.exe`）と `SHA256SUMS` を作成する。
- どのワークフローも、同じブランチに新しい push が来たら古い run を止める（`concurrency`）。
- 1回の push の分数の目安（非公開のリポジトリの数え方: Linux 1倍・Windows 2倍・Mac 10倍、ジョブごとに分を切り上げ）:
  - `test.yml` は Linux と Windows の 2 ジョブが並列に動く。カーネルや `shell/` が変わったときだけ `kernel.yml` / `sh.yml` が追加で動く。
  - カーネル・`crunch-sh` のリリース（`kernel-v*`・`sh-v*` のタグ）は Mac を含むため、Mac だけで約 20 分かかる。

`npm run sweep` は偽の AI と使い捨てのデータフォルダで自分のサーバーを立てるので、本物の設定やモデルには触らない。`SWEEP_ONLY=guild,options` で画面を絞れて、`SWEEP_CSS="..."` でわざと崩した CSS を足して、検査が崩れを見つけることを確かめられる。`SWEEP_LANG=en`（または `ja`）で画面の言語を決められる。決めないときはブラウザの言語になる（CI は英語、日本語の Windows は日本語）。英語の単語は途中で折り返せないので、狭い所で先に押しつぶされる。画面を直したときは、英語でも通すこと。字の幅に余裕があるかは、`SWEEP_CSS='body * { letter-spacing: 0.1em !important; }'` で字の間を広げて確かめられる。

`scripts/server-test.js` は、一時ワークスペースで書き込み・置換・コマンド実行・ワークスペース外の拒否・危険コマンドの判定を確かめる。続けてモックサーバーに添付ファイルと画像付きのターンを送り、承認に「許可、拒否」と答えて両方の流れを検証する。さらに次の項目を確かめる。

- 外部サイトからのリクエストを拒否すること（別オリジン、JSON 以外、見知らぬ Host）
- 2つのセッションが並列に走ること
- 共通バトル: `/api/events` は最初に `battle`（idle）を送り、2つのセッションのターンが1つのバトル（レーン 2 つ）で倍率を育て、`hitsBy` に両方のセッションが出ること。`stream.live` にターンのレーン、`stream.end` と保存したターンにターンの終わりのバトル（POWER・MULT・倍率）があること。`POST /api/battle/input` のタップは、ターンが動いている間だけ数え、形が違う中身は 400 になること。入力の段は 6 までに丸めて残ること。再起動のあとも `battle.json` が残り、動いていないターンはバトルに入っていないこと
- Cr・LV・SHOP（`server/progress.js`。2つの端末は2つの id と2本の `/api/events` で作る）: 端末 A の Cr が両方の画面に同じ記録で届くこと。2台が同時に足すと合計になること。同じ組を送り直しても1回だけ数えること。サーバーが数える STATS は画面から足せないこと。負の数・壊れた数・形の違う端末 id・知らない売り物は 400。2台が同時に同じ売り物を買うと 200 と 409 changed が1つずつで、Cr は1回分だけ減ること。同じ押しを送り直すと最初の返事が返ること。Cr が足りないと 409 cr、MAX は 409 max。引き継ぎ A: 合計の大きい記録をそのまま使い、それまでにサーバーで増えた分が上に乗ること、同じ端末・同じ記録は1回だけ、小さい記録は使わないこと。同じターンを2台で見ると、持ち主でない端末の AI の Cr は入らずタップは入ること、持ち主が離れると `stream.owner` でもう1台に移ること。見ていたターンの結果は2台が聞いても1回だけ払うこと、見ていなかったターンの配当は開いたときに1回だけ払うこと、配当のあとに結果を聞いても何も払わないこと。再起動のあとも記録が残り、前の組を送り直しても数えないこと
- GOALS（4e。ここまでは `CRUNCH_TEST_GOALS=off` で判定を止め、ここで入れて立て直す）: 作業中のターンに ARENA の宝箱の当たりを送ると、BATTLE ×10 と COMBO 50 の STEP 1 が1回ずつ届き、`goal` の知らせが来て、ごほうびの Cr がちょうどその分入り、記録が残ること。届いたあとの当たりでは何も払わないこと。再起動のあとも GOALS と記録が残ること
- 「常に許可」がセッション内だけで効くこと
- コマンドの「常に許可」が先頭ごとに効くこと（先頭が違うコマンドは聞く、つないだコマンドの一部が違えば聞く、高危険は ALWAYS 後も聞く、`$( )` などを含むコマンドは ALWAYS を出さない）
- 先頭が広すぎないこと: `node -e`・`python -c`・`xargs` などは ALWAYS を出さない、`timeout 580 …` は後ろのコマンドまで、`CHECK_LIVE=1 …` は環境変数の指定ごと、`curl -s <URL>` は URL まで、`git -C repo status` はサブコマンドまでが先頭になり、広い形（`timeout 580 curl …`、`NODE_OPTIONS=… node …`、`curl -s -d @file https://…`、`git -C repo push`）は当たらない
- 読むだけのコマンド（`grep`・`sed -n`・`awk`・`tail`・`git diff` など）はパターンや行数が変わっても通り、書いたり動かしたりする形（`sed -i`・`sed` の `w` と `e`・`awk` の `system(` と `print >`・`git diff --output`・`rg --pre`）は通らないこと
- 作業場所への `>` の書き出しは通り、作業フォルダや作業場所の外への書き出しは毎回聞くこと。作業フォルダか作業場所への `cd` は先頭に数えないこと（Git Bash の `/c/…` も）
- 変数に入れるだけの部分（`S=/x/y; ls $S`、`B=/a/b.exe; dd if="$B" …`）は先頭にならず、ほかの部分だけで決まること。`PATH=/tmp/x; npm test` の `PATH=…` は先頭に残ること
- 「常に許可」がサーバーの再起動のあとも残り、取り消しも残ること
- テスト用サーバーのポートは 4100〜4179 から、使われていないものを選ぶ（ほかの作業が使っているポートは避ける）
- `curl … | sh` は高危険、`curl … | node -e "…"` は普通の扱いになること
- セッションの作業場所（`scratch/<id>`）を作業フォルダと同じに扱い、作業場所の外のデータフォルダ（保存したキー）は今まで通り拒否・確認すること。セッションを削除すると作業場所も削除されること
- 状態の流れ（作業中 → 承認待ち → 完了 → 見たら待機中）
- タイトルとシジルが自動で付くこと
- 再起動を挟んでも保存されていること
- 承認待ちの途中でサーバーを止めると「中断」として戻ること
- プロバイダとモデルを追加できること、API キーが画面に戻らないこと
- フォルダとモデルを指定してセッションを作れること、途中でモデルを持ち替えられること
- 一度作業したセッションのフォルダは変えられないこと
- キーのないモデルではターンを始められないこと
- system prompt に作業フォルダと実際のシェルが入ること
- AGENTS.md を全体用、リポジトリのルート、作業フォルダの順に読み、ターンの最初に知らせること
- 指示書と環境は変わったときだけ履歴に足し、過去の分を書き換えないこと（編集すると「更新」として送り直す）
- 64KB を超えた指示書は切り詰めて、そのことを書き添えること
- 続けて並んだ user メッセージを API 用に1つにまとめ、クライアント用のフィールドを送らないこと
- `X-Crunch-Lang: en` を付けるとエラーが英語で返ること
- 許可モード: 自動編集（編集と監視対象のコマンドを自動で通す）、ボスが待っている最中にフルアクセスへ切り替えると進むこと、フルアクセスが既定にならないこと、読み取り専用で書き込みと対象外コマンドを断ること、system prompt にモードが入ること
- 連携ハーネス（`scripts/fixtures/` の偽 Claude Code / 偽 Codex / 偽 ACP エージェント（Grok Build・Gemini CLI 役）を使う）: 状態とモデル一覧、メールアドレスを出さないこと、承認が BOSS ENCOUNTER になること、拒否が届くこと、次のターンで会話を再開すること、返答のルールを足すこと、承認待ちで STOP すると中断になること
- USAGE: 偽 Claude Code の `/usage` の文と偽 Codex の `account/rateLimits/read` が枠・リセット時刻・クレジットになること、メールアドレス・組織・アカウント ID・クレジットの ID が出ないこと、モックは一覧に出ないこと。Ollama Cloud・DeepSeek・OpenRouter の答えと x-ratelimit-* ヘッダーの形は、プロセスの中で関数を呼んで確かめる（本物の API は呼ばない）。ターン中の知らせ（偽 Claude Code の `[limit]` で `rate_limit_event` を2回送り、`limit` のイベントが1回だけ届く）、Codex の `account/rateLimits/updated` の形、上限が近いモデルを RAID の割り当てで最後に回すこと、リセット時刻を過ぎた枠を数えないこと、「使い切った」知らせでその枠のモデルだけを止めること、読んだ値が履歴に残ること、モックの自動ベンチがモックのセッションでは効かず、手で入れたベンチは効くこと
- USAGE の自動記録: テストのサーバーは `CRUNCH_TEST_HOOKS=1` と `CRUNCH_TEST_USAGE_FIRST=1000` で、1回目の自動の読み取りを起動の1秒後（ハーネスの確認が終わったあと）にする。テストが USAGE を1回も読む前に、履歴に偽 Claude Code と偽 Codex の点があること。OPTIONS → DATA の設定（`PUT /api/settings {usageAuto}`）で止めて戻せること。`CRUNCH_USAGE_AUTO=off` で止まり、スイッチが固定になること。15分以内に読んだエージェントを飛ばすこと（`autoDue`）
- 使い切る時刻の予測（`forecastBar` をプロセスの中で呼ぶ）: 1時間に 1% なら約48時間後に 100%、0.5% ならリセット（72時間後）までに届かず約88%、2点では予測を出さないこと、リセットで値が下がる前の点を使わないこと、5時間の枠は直近2時間だけ見て、枠が始まる前の点を使わないこと、増えていなくてリセットのない枠は「30日以内に届かない」、無料モデル・x-ratelimit・100% の枠・リセット時刻を過ぎた枠には出さないこと。HTTP では、1点しかない枠が「値が足りません」になること
- AI の返答の言語: 既定は表示言語、指定した言語は表示言語より優先、「書いた言語に合わせる」は表示言語に戻ること、知らない言語は断ること

`scripts/simulate.js` は、本物の ARENA / 音 / FX / 経済のモジュールを、canvas と WebAudio のスタブの上で動かす。`web/dev/replay.json` の1ターンを 60fps で再生しつつ、あらゆる入力を連打する「プレイヤー」に遊ばせ、最後に全種類 × 全段階の当たり演出の音と払い出しクライマックスを鳴らす。次の条件が崩れたら失敗する。

- 全ツールカードが完成スタンプまで届く
- 上演待ちのカードが残らない
- RAID が完了する
- プレイヤーの攻撃だけでボスが倒れない
- ジャックポットが出る
- 思考から言葉が拾われる
- BGM が止まる
- 同時発音数が上限内に収まる
- FX のオブジェクトが残らない
- AI を待つ場面（Opus 5.5 のターンをまねる）: 壁が割れたあと3秒で WAITING と2秒ごとの音、中身のない思考は THINK の場面で2.5秒ごとの音と核のタップで Cr、65秒動く Bash は2.5秒ごとの音と GRAND CAST の段階（4・10・20・35・55秒、それぞれ `celebrate()` の Lv1〜5）、持続音、結果が来ればスタンプまで届き、段階に応じた Cr（`grandBonus`）が払い出され、持続音が止まる。BOSS の間は WAITING を出さない
- ARENA の下のタップの行が、場面ごとに正しいキーを出し、そのキーが言語ファイルにある
- TAP RUSH: 0.1秒おきの25回のタップで RUSH → BARRAGE に上がり（`celebrate()` の Lv1・Lv2）、1回の Cr が増える。1秒あけると連打が1から数え直しになる。IDLE・RESULT・BOSS・SWARM・LOOT STREAM・DEEP DIVE・カードのない SKILL CAST のどれでもタップで Cr が入る。動きを減らす設定では、Cr は入るが衝撃の光と揺れは出ない
- DEEP DIVE: 0.1秒おきの12回のタップで星座の回る速さが 3 rad/s を超え（上限 `THINK_SPIN.max` まで）、3秒叩かないと 15% より下まで落ちる
- BREAKTHROUGH: 300 トークンの壁を割り終えてもモデルが答え始めないと、ドリルは止まらず HOT の壁を割り続ける（8秒で4枚以上、いつも3枚が待っていて、後ろの壁ほど厚い）。数えたトークンは予定の壁の分だけ。答え始めると残りの HOT の壁が割れる
- CAST CHAIN: GOOD 1回は0段、GOOD 2回で1段、続けて PERFECT 9回で10段（Lv1・Lv2 の演出）、当たりの Cr は1段ごとに 1.2 倍で増える。外すと5段もどり（10 → 5）、GRAZE で少し入る。0段より下にはならず、GOOD の半段は残る。針は ω 4.2 を超えず、金色の範囲は 0.6 rad より狭くならない。ツールが終わるとカードが魔法を撃ち、魔法は4秒以内に消える
- 共通バトル（`web/js/battle-core.js` を偽の時計で動かす）: 2つのセッションの当たりで1つのコンボと1つの倍率が育ち、どちらの当たりも同じ重み。片方のターンが終わっても倍率と色の段は続き、POWER は残ったターンの分になる。AI が静かに作業している 45 秒は COMBO も倍率も下がらない。全部があなた待ちの間は、6 秒で COMBO が切れ、10 秒で倍率が下がり始め、答えると待つ前の値まで戻る（BOSS DEFEAT BONUS。DODGE でも戻る。ほかの AI が作業中なら下がらないので戻らない。答えのないまま待ちが消えたら戻らない）。全部止まると 3.2 秒保って、そのあと1段ずつ冷める（1回で2段下がらない）。冷めている間に始まったターンはそこから続く。預かった指示のターンは前のターンの POWER から始まり、SCORE は増えた分だけ。100 万回の当たりでも上限なく足し算どおりに増える。色の段の境目（×8、×24、×648）。失敗はコンボだけを切り、STOP は何も変えない。タップは1回ごとに少し軽くなり、ターンが動いていなければ数えない。BOSS DEFEAT BONUS の数え上げは1段ずつ上がり、答えの値で終わる
- `fmtMult`・`fmtBig`: 倍率は 7 文字以内（`12.35`・`99,999`・`123K`）、10^21 から上は `1.00e21`
- GOALS（`battle-core.js`）: 表とそのあとの決まり（BATTLE ×10 ごと、COMBO ×2 ごと、同時に動かす +4 …）、値が届く STEP の境目、1つのバトルの記録（同時に動いた数、RAINBOW MAX の時間は冷めて虹より下になると止まる、ターンの数、虹の先、BOSS DEFEAT BONUS で戻った段）。ごほうびは LV 1 の STEP 1 で 30 Cr、STEP ごとに倍、Goal Bounty LV 10 で ×2、LV に合わせて大きくなる。引き継ぎ A は GOALS と記録を消さない
- 言語: CI（node 22）は画面の言語が英語になる（`navigator` が en-US）。手元の node 16 は日本語。SHOP の行の確かめは今の言語の辞書で見るので、どちらでも通る。手元で英語にするには、`globalThis.navigator = { language: 'en-US', languages: ['en-US'] }` を `node -r` で先に読み込ませて流す
- Cr・SHOP（`web/js/progress-core.js`・`web/js/economy.js`）: SHOP は 11 個・4 つのまとまり。どの行も「何が」から始まり、上限のある売り物は MAX の行に値と「（MAX）」、上限のない売り物は LV 100 でも MAX を出さない（英語の文の型もある）。LV は前と同じ計算。配当は 6 割と色の段ごとの上乗せ、SCORE の Cr は √SCORE × 2 から Battle Payout で 0.7 乗まで。引き継ぎ A は、どちらの順でも合計の大きい記録を使い、先の引き継ぎのあとにサーバーで増えた分を残す。画面の写し: つながっていない間の Cr はすぐ数に出て、操作はまとまって localStorage に残り、読み込み直しても残る。つながると1回だけ受け付けられ、同じ組を送り直しても数えない。ほかの端末が持ち主のターンでは、AI の出来事の Cr は足さず、タップは足す
- SKILL CAST の鍛冶（FORGING）で、ハンマーが拍のときに金床に当たり、その間は金床の上にある（下から上へ振らない）
- ツールの短い説明（`argsLabel`）: Claude Code の Edit はファイル名を出し、`false` を出さない。command・url が優先され、true / false / 数だけの引数は出さない。長いパスは後ろを残す
- 画面の外の ARENA（スマホの別のページ）: 1フレームも描かない。それでも RESULT の SCORE の数だけコインの音が鳴り、WAITING の音が2秒ごとに鳴り、場面の切り替えの演出（ワイプ）は時間どおりに終わる。画面に戻った次のフレームで描く

サーバーテストでは、偽 Claude Code の思考が `prefill.end → thinking.start → thinking.delta → thinking.end` の順で届くこと、プロンプトに `[hidden-think]` があると中身のない思考（`thinking.start` から約300ms後に `thinking.end`、delta なし）になること、偽 Codex の reasoning が `thinking.start` から始まることを確かめる。ターンのストリームを途中で切って（`thinking.start` のあとで閉じ、0.8秒あける）、最後に受け取った番号の次から `?from=` でつなぎ直すと、抜けも重なりもなく続きが届き、間に出た BOSS にも答えられて、最後に `stream.end`（outcome: ok）が来ることを確かめる。終わったあとにつなぎ直すと `stream.idle` が来て、保存されたターンに結果が入っていることも確かめる。偽 Claude Code は、画面を見るための目印 `[hidden-think:ミリ秒]`・`[slow-tooluse:ミリ秒]`・`[slow-tool:ミリ秒]` で、思考・ツール呼び出し・コマンドの結果を遅らせられる。

Claude Code は `result` のあとも動き続けることがある（裏の作業の知らせで自分でターンを始める、再開したセッションが最初にモデルを使わない `result` を出す）。サーバーテストでは、そのあとのツールでも PreToolUse のフックと許可の問い合わせに答えられ、ツールが動くことを確かめる（偽 Claude Code の目印 `[bg-task]`・`[orphan-notice]`。`[nostate]` を足すと、状態の知らせ `session_state_changed` を出さない古い CLI になる）。偽 Claude Code は本物と同じく、入力が閉じたあとの問い合わせを「The user doesn't want to take this action right now」で取り消すので、入力を早く閉じるとテストが落ちる。ほかに、裏の作業が終わってもターンが続かないとき約3秒でターンが終わること（`[bg-task-silent]`）、裏の作業を待つ間の STOP（`[bg-task-forever]`。`[bg-ms=N]` を足すと、`[bg-task]`・`[bg-task-silent]` の裏の作業が 0.4 秒ではなく N ミリ秒かかる。裏の作業中に ARENA で Cr のゲームを遊ぶ画面の確かめに使う）、Claude Code が自分で取り消したツールに「ユーザーが断ったのではない」の LOG が出ること（`[cli-cancel]`）、同じセッションの前のプロセスが動いているときは止めてから次のターンを始めることを確かめる。

## OpenAI 互換 API

`scripts/server-test.js` の最後で `scripts/lib/openai-checks.mjs` を呼ぶ。カスタムプロバイダの Base URL を、ループバック上の `scripts/fixtures/fake-openai.mjs` に向ける。偽のサーバーは `/v1/models` と `/v1/chat/completions` を持ち、指定した順に SSE または JSON の応答を返す。検査はテスト用キーとローカル通信だけで動く。

- 文章と思考が LOG に届き、トークン数がターンに残る。応答ヘッダーのトークン上限と残りは USAGE に出る。
- 引数が分割されたツール呼び出しや複数の呼び出しに、BOSS で許可または拒否を返す。モデルに結果が届き、次の返答が来る。
- 401・429・500、途中で切れた SSE、応答前と途中の時間切れは失敗で終わる。待ち時間は各5秒。これらの失敗でリクエストを送り直すことはない。STOP は接続を閉じて中断になる。
- モデル一覧の取得で、保存したキーは保存先にだけ送る。HTTP エラー本文に含まれたキーは LOG・エラー・診断・サーバー出力に残らない。

CI の `.github/workflows/test.yml` は `npm test` から通常の `server-test.js` を流すため、この検査も動く。

## 支援者の一覧（`scripts/sponsors.mjs`）

`scripts/server-test.js` の最後で `scripts/lib/sponsors-checks.mjs` を呼ぶ。本物の GitHub は呼ばない。一時フォルダに偽の gh を書き、`--gh` で渡す。

- 分け方: 公開の月ごとの支援だけ。$10 以上はクレジット、$25 以上は ARENA。カスタムの $12 はクレジットだけ。非公開・1 回きり・ユーザー名の形でないもの・除外した人は書かない。
- 偽の gh が `read:user` の権限の誤りを返すと、終わりのコード 3 で `gh auth refresh -s read:user` と出し、ファイルを書かない。ほかの誤りは 1 で、書かない。答えに `privacyLevel` がないときも書かない。
- 2 ページの答えを `endCursor` でたどる。非公開の人の名前は、ファイルにも出力にも出ない。同じ答えでもう一度流すと、ファイルは変わらない。
- `--exclude` は名前を両方の一覧から外し、ハッシュだけを残す。除外した人がまだ支援していても、次の作り直しで載らない。`--include` でハッシュを消す。
- リポジトリの `web/sponsors.json` が JSON で、ユーザー名の形の名前だけを持つ。

画面の側は `scripts/simulate.js` で確かめる: ユーザー名の形だけを残す（`<img …>` は出さない）、モンスターの名前は 16 文字で切る、RAID のモンスターとワークフローの BOSS に 1 人 1 回ずつ付く、支援者がいなければ付かない、名前の付いたレーンと BOSS を描いても落ちない。

## カジノ（DOUBLE UP・HOLD'EM・SHIP IT）

`scripts/server-test.js` は、`scripts/lib/casino-checks.mjs`（DOUBLE UP・HOLD'EM）と `scripts/lib/slot-checks.mjs`（SHIP IT）を呼ぶ。`--casino` を付けると、テスト用サーバーを立ててこの検査だけを流す（テスト用の記録に Cr を入れてから。SHIP IT は、サーバーを止めて立て直したあとも同じゲームが続くかも見る）。

- SHIP IT の単体の検査（`slotUnitChecks`）: 決まった盤で役と PT が合う（横は長い並びだけ、V の中の DIAGONAL も数える、FULL BOARD は 29 の役）、BUG のマスを使う役は 0、払いの式とかけた数 `f`、パッチの数（TEST SUITE・SCOPE CUT・Lv）、運と DEBUGGER（決まった乱数で）、精算の倍率と TICKET、同じ種なら同じ 1 回、断る操作は何も変えない、店の珍しさの割合、締め切り（リリース・届かない・v1.0・LEAVE）、`server/casino.js` を通した BET と払い戻しと RECORDS、借金と最高残高、ディーラーの好きな絵柄（くじら COFFEE・エレナ CHIP・キャラ工房のキャラは id から、ページの `favoriteOf` と同じ答え）、v1.0 のリリースノート（新しい 10 件）と SHIP IT の GOALS。
- SHIP IT のサーバーの検査（`slotServerChecks`）: `/api/casino` の START（ディーラーの好きな絵柄も）・二重の SPIN・読み直し・断る操作・最後まで遊んだときの払い戻し・LEAVE。
- `scripts/slot-sim.mjs` は、`server/slot.js` の手順をそのまま使い、3 つの bot（買わない・でたらめに買う・考えて買う）を決まった種で遊ばせる。好きな絵柄は既定でくじらの COFFEE（`--fav star` などで変える。`--fav none` で無し）。`--check` で、到達の割合・平均の戻り・1 回の長さ（画面の演出の時間 `web/js/slot.js` の `TIMING` と同じ数）が範囲を外れたら失敗する。CI（`.github/workflows/test.yml`）も `npm test` のあとに流す。
- 画面は `npm run sweep` が、準備で SHIP IT を始めて 2 回スピンした状態（`?casino=slot`）を、スマホと折りたたみの幅で調べる。

## 画面の重さ（`scripts/perf.mjs`）

画面を開いている間の、メインのスレッドの忙しさを測る。ヘッドレスの Chrome / Edge と、スクリプトが自分で立てる使い捨てのサーバーを使う（偽の AI、出力フォルダの中のデータフォルダ、`CRUNCH_USAGE_AUTO=off`）。本物のモデルは呼ばず、本物のデータフォルダにも触らない。ブラウザが要り、数字が PC によって変わるので、CI では動かさない。

```sh
node scripts/perf.mjs                       # 何も起きていない画面（パソコン、スマホ幅の LOG のページと ARENA のページ）
node scripts/perf.mjs --only all            # 下の全部の画面
node scripts/perf.mjs --only turn-phone     # 画面を選ぶ（カンマ区切り）
node scripts/perf.mjs --base <フォルダ>      # 前の版を先に測り、続けて今の版を測って並べる
```

- 画面: `idle-desk`、`idle-phone`（LOG のページ → ARENA のページ）、`turn-phone`（長いコマンドの間の LOG のページ → ARENA のページに戻る → ARENA のページ）、`tool-desk`、`think-desk`、`wait-desk`、`result-desk`、`taps-phone`、`boss-desk`。
- 確かめ用（`all` に入らない）: `react`（静かな画面でタップしたら次のフレームで描くか、色の段階だけが変わったときは GPU に送らずに描くか）、`profile`（何も起きていない画面の CPU プロファイル。時間を使っている関数の上位）、`anims`（動いている CSS のアニメ）。
- 1つの画面で測るもの: 8秒の間（`--window` ミリ秒）の CDP `Performance.getMetrics` から、1秒あたりの `TaskDuration`（1コアの何%）、`ScriptDuration`、`LayoutCount`、`RecalcStyleCount`。続く2秒で、ARENA を GPU に送った回数（`texImage2D`）、モニターを描いた回数（`drawArrays`）、フレームの数。最後にスクリーンショット。
- `turn-phone` は、ARENA のページに戻るときの `sameFrame` を出す。ARENA が画面に入った最初のフレームで描いたら `true`。スクリーンショットも2枚撮る。
- 結果: 出力フォルダ（`--out`。既定は、システムの一時フォルダに新しく作るフォルダ）に `results.jsonl` とスクリーンショットが残る。Crunch Code のセッションから測るときは、`--out` に作業場所を渡す。
- ポート: 既定は 3943（`--port` で変える）。3939（毎日使っているサーバー）は断る。ポートがすでに応答するときは始めない。
- 止め方: ブラウザは、下の「ブラウザのプロフィール」の閉じ方で閉じる。サーバーは、起動したときに覚えたプロセス ID で、子プロセスごと止める。どちらも、終わったとき・途中で失敗したとき・Ctrl+C のとき・時間切れ（`PERF_LIMIT` ミリ秒、既定は20分）のときに行う。スクリプト自体が外から強制終了されたときは、プロセスごとに付けた小さな見張りのプロセスが止める。サーバーのデータフォルダは出力フォルダの中に作り、最後に消す。消せなかったときは、その場所を表示する。ブラウザは、下の「ブラウザのプロフィール」のフォルダを使う。
- 数字は PC の混み具合で動く。前と後は、`--base` で続けて測って比べる。

### 前の版と比べる

前の版のコピーを一時フォルダに作る（リポジトリは変わらない。Git Bash などで）。

```sh
mkdir /tmp/crunch-before
git archive HEAD~1 server web scripts package.json | tar -x -C /tmp/crunch-before
node scripts/perf.mjs --base /tmp/crunch-before --only idle-phone,turn-phone
```

最後に、画面ごとに「前 → 後」の表（`task %`、`layout /s`、`upload /s`）が出る。測るのはコピーの `server/` と `web/` で、偽の AI はコピーの `scripts/fixtures/` を使う（なければ今のリポジトリのもの）。

## ブラウザのプロフィール（`scripts/lib/cdp.mjs`）

`npm run sweep` と `scripts/perf.mjs` は、ヘッドレスの Chrome / Edge を `scripts/lib/cdp.mjs` の `launchBrowser` で起動する。

- どのブラウザ: Chrome を先に使い、Chrome がないときだけ Edge を使う。Windows 11 の Alt+Tab は Edge のタブを1つずつ並べるので、ヘッドレスの Edge が開いた「Crunch Code」のページが、テストのあとも Alt+Tab に残った。`CHROME_PATH` で別のブラウザを指定できる。
- 閉じ方: `close()` は、まず CDP の `Browser.close` を送り、ブラウザに自分でページを閉じさせる。5秒たっても終わらなければ、起動したときのプロセス ID で、子プロセスごと止める（Windows は `taskkill /PID <pid> /T /F`）。そのあと、ロックを持ったままプロフィールのフォルダを削除し（子プロセスがファイルを放すのを待って数回試す）、ロックのファイルを消す。`close()` は `{ removed }` を返す（`false`: 削除できずに残った）。`npm run sweep` と `scripts/perf.mjs` は、終わったとき・失敗したとき・Ctrl+C のときに、この `close()` を通る。
- 場所: `CRUNCH_BROWSER_PROFILES` か `launchBrowser({ profiles })`。ただし OS の一時フォルダ（`%TEMP%`・`/tmp`）の中なら使わない。それ以外は、全部のスクリプトとセッションで共有する `<データフォルダ>/scratch/_test-browsers`（データフォルダは、OS の一時フォルダの中でない `CRUNCH_DATA_DIR`、なければ `~/.crunch-code`。テストが書いてよいのは `scratch/` の中だけ）。その下はブラウザごとに分かれる: `chrome/1`、`2`…、`edge/1`…。Edge と Chrome のプロフィールは混ぜない。2026-12-06 まで、AI のテストは鍵の場所 `browser-profiles/` を避けて OS の一時フォルダに作り、`%TEMP%\crunch-*` が 109 個・2.3 GB たまって C ドライブの空きがなくなった。
- 共有の 1 か所にする理由（削除できないフォルダ）: この PC（Windows 11、ESET Security）では、ヘッドレスの Chrome を起動して約 36〜48 秒たつと、そのプロフィールのフォルダ（`Default`。`--profile-directory` で名前を変えても同じ）が、Chrome 以外のプログラム（node、PowerShell、エクスプローラー）から読めず、書けず、削除もできなくなる（`ACCESS_DENIED`）。Chrome が終わったあとも続く。36 秒より前に閉じれば削除できる。2026-12-06 に調べたこと:
  - そのファイルとフォルダのアクセス権（SDDL）は、自分で作った消せるファイルと同じで、ユーザー本人に「フル コントロール」がある。整合性ラベルも、プロセスの信頼ラベルもない。
  - 開いているプロセスはない（再起動マネージャー）。削除待ちでもない（持ち主と属性は読める）。許されるのは属性と権限情報を読むことだけで、中身を読む・書く・削除・権限を変える・持ち主を変えるは、すべて拒否される。そのフォルダに新しいファイルを作ることもできない。
  - Claude Code のシェルから起動した Chrome でも起きる。`%TEMP%` にある Codex の Windows サンドボックスの項目（`CodexSandboxUsers` と 2 つの SID。中のファイルにも受け継がれる）は、本人の権限を減らしておらず、原因ではない。
  - 権限情報に何も付かずに開くことだけを止めるのは、ファイルシステムのフィルターの動き。この PC では ESET Security のブラウザのデータを守る働きの見込みが高い。管理者の権限がないので、フィルターの一覧（`fltmc`）と ESET の記録は見ていない。アクセス権を先に付けても、起動の引数でフォルダ名を変えても防げない。防ぐには、ESET の設定でこのフォルダを対象から外す（ユーザーが決める）。
  - そのため、削除できないフォルダは、そのまま残して次の起動で使い回す（ロックが空いていれば番号の小さいほうを選ぶ。Chrome 自身は読み書きできる）。共有の 1 か所なので、増えるのは同時に動いたブラウザの数まで。セッションごとの作業場所に作ると、セッションの数だけ増える。
- 選び方: 番号の小さいほうから、使われていないフォルダを選ぶ。フォルダの横のロックのファイル（`1.lock`）に、スクリプトとブラウザのプロセス ID を書く。ロックのファイルは「同じ名前のファイルがあれば失敗する」形で作るので、2つのスクリプトが同時に動いても同じフォルダを使わない。スクリプトとブラウザの両方が止まっていれば、そのフォルダはまた使える。12時間より古いロックも使える（プロセス ID が別のプログラムに使い回された場合）。`close()` を通らずにブラウザが止まったときも、ロックのファイルを消す（フォルダは残り、次の起動で使い回す）。
- ページは、フォルダとは別のブラウザのコンテキスト（プライベートウィンドウと同じもの）で開く。クッキーとサイトの保存データはメモリーにだけ置くので、使い回したフォルダでも、毎回まっさらな状態から始まる。

## 作業場所と空き（`scripts/lib/storage-checks.mjs`）

`server/storage.js`（OPTIONS → DATA の STORAGE、[docs/guide/start.md](guide/start.md#作業場所と空きoptions--data--storage)）の検査。通常の `server-test.js` の中で流れ、`--storage` でこれだけ流す。

- 決まりの検査は、自分の一時フォルダの中に、偽のデータフォルダ（作業場所）・偽の一時フォルダ（`claude`・`crunch-*`・`wsl-crashes`）・偽のセッションの一覧を作って流す。本物の `~/.crunch-code` と本物の `%TEMP%` は見ない。消すのは、その一時フォルダの中だけ。
- 移す前のセッションの写し（`sessions-v1/`）と削除済みのセッションのフォルダ（`sessions-trash/`）: 画面に大きさが出る、自動では削除しない、手で選べば日数によらず出て削除する、`sessions/` そのものは削除できない。
- 確かめること: 古い使っていないセッションの作業場所とその Claude Code の一時フォルダが削除される。動いているセッション・BOSS を待っているセッション・スキルを作っているセッション・GameMaster・最近書いたファイルがあるセッションは残る。日数が効く。OFF なら何も削除しない。削除済みのセッションの Claude Code の一時フォルダは削除され、知らないものは手で選んだときだけ。テストの一時フォルダと WSL の記録は手で選んだときだけ。中のリンクは外すだけで、指す先は残る。読み取り専用のファイルも削除される。`storage.json` とサーバーのログに残る。空きが少ないと画面と GameMaster に 1 回だけ知らせ、戻ったことも知らせる。
- API の検査は、テスト用サーバーで `GET /api/storage`・`/api/storage/status`・設定・`POST /api/storage/plan`・`/clean`（画面の通行証つき）を流す。テスト用サーバーは、`CRUNCH_TEST_TEMP_ROOT`（`scripts/lib/testserver.mjs`・`server-test.js`・`sweep.mjs` が渡す）で自分の一時フォルダだけを見る。
- テスト用の環境変数（`CRUNCH_TEST_HOOKS=1` のとき）: `CRUNCH_TEST_DISK_FREE`（空きのバイト数を決める。帯を出して撮るとき）、`CRUNCH_TEST_DISK_FIRST_MS`・`CRUNCH_TEST_DISK_EVERY_MS`（空きを確かめる時刻）、`CRUNCH_TEST_STORAGE_FIRST_MS`・`CRUNCH_TEST_STORAGE_EVERY_MS`（自動の削除の時刻）。

## セッションの保存（`scripts/lib/session-store-checks.mjs`）

`server/session-files.js` と `server/session-disk.js`（[architecture.md](architecture.md) の「セッションの保存」）の検査。単体の検査は通常の `server-test.js` の中でも流れる。

```sh
node scripts/session-store-test.mjs            # 単体の検査だけ（一時フォルダ。サーバーなし）
node scripts/session-store-test.mjs --server   # テスト用サーバー（ポート 3946、自分の一時のデータフォルダ、mock、偽の CLI）でも
node scripts/session-store-test.mjs --server --old-root <前のコミットの写し>   # 前の版に戻ってまた戻る検査も
```

- `--old-root` の写しは、たとえば `git archive --format=tar -o <scratch>/head.tar HEAD` を scratch のフォルダに展開して作る（Windows の Git Bash の `tar` は `C:` を相手のホストと読むので、`%SystemRoot%\System32\tar.exe` を使う）。

- 単体: 読み書き・一覧と上書きの行・キャッシュの上限・400 字の切り・古い形からの移し（`sessions-v1/` の写し、前の版が読める見出し、前の版が書き戻したターン・候補・会話の取り込み）・書きかけで落ちたときの直し・`SessionDisk`（見出しの 1.5 秒、追記の 1 秒とすぐ、非同期のターンの終わり、止めるときの書き切り、凍結、削除、起動時の空きによる移しの有無）。
- 単体（段 3）: 起動時は行だけを持ち、行の `events` を読むと例外（`CRUNCH_TEST_HOOKS=1`）、`turnOf` で全部が戻る（400 字で切った指示も）、キャッシュの上限、`edits.jsonl` を 1 回だけ作る、`files_changed` の結果が全部のターンを読んだときと同じ、GameMaster の `carryFor` が予算の分のターンだけを読んで同じ文を作る。
- サーバー: 起動時に古い形を移す。`stream.end` が届いたときに、ターンのファイルと一覧の行がもうある。BOSS で待つ間にサーバーを止めて起動し直すと、そのターンが追記のファイルから「中断」で戻る。起動し直したあと、LOG の頁（新しい 3 ターン、その前、省いた出力）がターンのファイルから全部そろう（テスト用サーバーは `CRUNCH_TEST_HOOKS=1` なので、読み漏れがあれば 500 になる）。ストレージの API で `sessions-v1/` を削除でき、セッションは残る。空きが足りないときは古い形のまま動く。
- 前の版（`--old-root`）: 新しいサーバーで移したデータを前の版のサーバーで開くと、セッションが見え、作業場所は残り、前の版のターンが見出しに書かれる。新しいサーバーに戻すと、そのターンと会話が取り込まれる。
- テスト用の環境変数（`CRUNCH_TEST_HOOKS=1` のとき）: `CRUNCH_TEST_STORE_FREE`（起動時の移しで使う空きのバイト数）。
- テストがセッションの中身を確かめるときは、`sessions/<id>.json` を直接読まず、`readSession(<sessions フォルダ>, id)`（`server/session-files.js`）を使う。新しい形では、見出しに `messages` と古いターンのイベントがない。
- 本物のデータの写しで確かめるとき（手元だけ。本物のフォルダは読むだけ）: `node scripts/session-store.mjs verify --from <写しの sessions> --work <新しいフォルダ>`（移して組み立て直し、元と同じか）、`bench --work <同じフォルダ>`（読み込みと保存の止まり）。

## 大きいファイルを分けるとき（Issue #8）

分ける計画は `docs/internal/split-plan.md`（git に入らない）。1 つの段では、コードを移すだけにする。確かめは次の 4 つ。

### 名前の行き先と import（`scripts/split-check.mjs`）

移した関数やメソッドが import を書き忘れると、そのコードが動いたときに初めて `ReferenceError` になる。`split-check` は、分ける前（git のコミット）と後（作業ツリー）の文字を比べて、動かす前に見つける。モデルもサーバーも使わない。

```sh
node scripts/split-check.mjs web/js/arena.js --moved     # 前 = HEAD、後 = 作業ツリー
node scripts/split-check.mjs web/js/arena.js --rev HEAD~1 --into web/js/mixin.js --verbose
node scripts/split-check.mjs web/js/arena.js --root <コピーのフォルダ>   # 後 = そのコピー
node scripts/split-check.mjs --free web/js/main.js       # 宣言も import もしていない名前（ページか Node のグローバルだけのはず）
```

- 後のファイル: 元のファイル、その横の新しい `<名前>-*.js`、元のファイルが import する新しいファイル（その先も）、`--into` で足したもの。「新しい」は、`--rev` のコミットにないファイル。
- そのコミットにもうある分けたファイル（前の段で分け、前のファイルが `mixin()` で足すクラスのファイル）は、そのコミットから読み、3 と 5 の前と後の両方で数える。だから段ごとに、`--rev` なしで HEAD と比べられる。
- 確かめること。どれかが FAIL なら、終わりのコードは 1（warn だけなら 0）:
  1. 前のファイルの一番外側の名前が、後のどれか 1 つのファイルの一番外側にある。2 つ以上にあれば警告（移したのではなく写した）。
  2. 後のファイルが、前のファイルの名前（一番外側の名前と、import した名前）を使うなら、そのファイルで宣言か import をしている。手元のファイルからの import は、そのファイルが export している。分けた先のファイルが元のファイルを import していれば警告（import の循環）。
  3. 前のクラスのメソッドが、後でも同じ。`mixin(Target, ...Sources)` で足したクラスのメソッドも数える。なくなったメソッド・新しいメソッド・2 か所にあるメソッドは FAIL。
  4. 元のファイルが前に export していた名前を、後も export している（`export … from` と `export *` も数える）。
  5. `--moved`: 前のファイル（とコミットにもうある分けたファイル）から減った行と、後のファイルに増えた行が同じ。字下げ、行頭の `export `、コメント、空行、import・export・mixin の文、mixin のクラスの最初と最後の行は数えない。前のファイルの行を 1 つも含まない新しいファイル（`mixin.js` など）は、警告で名前を出し、数えない。
  6. ページのファイル（上のフォルダに `index.html` がある）なら、ページのモジュールの段の数を前と後で数える。段の数は、ブラウザがページの `<script type="module">` から、import を何回続けてたどると全部のモジュールがそろうか。増えたら warn で、深くなったモジュールと、そこまでの import のつながりを出す。段が 1 つ増えると、遅い回線では往復 1 回ぶん遅くなる（段 A3: HTTP/2・片道 100 ms で +130 ms）。分けたファイルだけが import するモジュールは、元のファイルからも名前なしで import する（`import './theater.js';`）と、前と同じ段で見つかる。
  7. 後のどのファイルも、import した名前に書き込まない（`x = …`・`x += …`・`x++`・`--x`・`[x] = …`・`({ x } = …)`・`for (x of …)`）。import した名前は読めるが書けない。書くと、その行が動いたときに初めて `TypeError` になる。別のファイルに移した共有の `let` は、そのファイルの関数で書く（`web/js/app-state.js` の `setFocusId` など）。関数の引数や中の変数に同じ綴りがあれば、それは別の名前なので数えない。
- 作り: 字句を区切り、スコープ（名前の見える範囲）を追う。JS を全部読む作りではない。関数の中で宣言した名前は、その関数とその中で見える。`var` も区切りの中だけと見なす。迷う所は「報告しない」側に倒す。
- 2026-12-05 の試し: 作業場所のコピーで、`arena.js` を計画どおりに分けた（定数を `arena-common.js` に、THINK のメソッドを `arena-think.js` に mixin で）。正しい分け方は通り、そのコピーで `simulate.js` も通った。`THINK_SPIN` の import を書き忘れた版は「`arena-think.js:107 uses THINK_SPIN but neither declares nor imports it`」で落ちた（`simulate.js` も、その版では `ReferenceError` で落ちる）。移したメソッドに 1 行足した版は、5 で落ちた。
- 見本での確かめ: リポジトリのスキル `split-moved-selftest`（`.crunch-code/skills/split-moved-selftest/scripts/selftest.mjs`）が、`--rev` のコミットから見本を 5 つ作り、終わりのコードを期待と並べる（good 0、bad 1、extra 1、deep 0 と warn 6、write 1 と FAIL 7）。`split-check.mjs` を直したら流す。

### sweep のページのエラー

`npm run sweep` は画面ごとに、次のものを数える。1 つでもあれば `PAGE ERROR` で、その画面を落とす。

- ページが投げて、誰も捕まえなかったエラー（ない export を import したときの `SyntaxError` もここに出る）
- JS のエラーの形の `console.error` とブラウザのログ（`ReferenceError`・`TypeError` など）
- `.js`・`.mjs` のファイルの読み込みの失敗（404 など）。分けたファイルの名前のまちがいや、ファイルの入れ忘れはこの形になる。Chrome は、この場合「Failed to load module script」を出さず、ネットワークの「Failed to load resource」の行だけを出す

それ以外の `console.error`（アプリが自分で書くもの）とネットワークの失敗（`favicon.ico` の 404 など）は、大きさごとに「console errors that do not fail」として並べるだけ。sweep が開く画面で動くコードの書き忘れを拾う。画面を開いただけでは動かないコードは拾えない。

2026-12-05 に、作業場所の試しのページで確かめた: 捕まえないエラー・`TypeError` の `console.error`・404 のモジュール・ない export は落ち、アプリの `console.error` と `favicon.ico` の 404 は並べるだけになった。

### ARENA のメソッドの穴（`simulate.js --coverage`）

`node scripts/simulate.js --coverage` は、`Arena` のメソッドが呼ばれた回数を数え、最後に一度も呼ばれなかったメソッドを並べる。ここに出るメソッドは、`arena.js` を分けたあと `simulate.js` では確かめられない（`split-check` だけが頼り）。分ける前と後で、同じ一覧になることを確かめる。`simulate.js` には乱数があり、呼ばれたり呼ばれなかったりするメソッドがある（2026-12-05 には `luckyLand`）。

2026-12-05 の一覧（240 のうち 21。`luckyLand` を入れると 22）: `casinoBurst` `casinoPose` `checkSeen` `clickPrefill` `dealerSprite` `drawCasino` `drawHeroSprite` `drawKraken` `drawWarden` `encounterClose` `encounterDismiss` `limit` `loadHero` `pmTypeFromLabel` `setCasino` `setCast` `setCovered` `setDraft` `settleCard` `shield` `stuck`。

### 大きさの警告（`scripts/check.js`）

`node scripts/check.js` は最後に、`server/` と `web/js/` の中で 2000 行を超えるコードのファイルを `warn` で並べる。落とさない。言葉の表（`web/js/locales/`）、アイコンの表（`web/js/icons.js`）、`scripts/` は数えない。分け終わったら、大きいファイルが増えたときに落とす形に変える（計画の D4）。

## 言語

- **チェック**: `npm run i18n` で、日本語と英語のキーがそろっていること、使っているキーがあること、画面のコードに日本語が残っていないことを確かめる（`npm test` にも入っている）。

## 装備（MCP）

- `scripts/fixtures/fake-mcp.mjs`: テスト用の MCP サーバー（echo / add / slow / env_check / roots / fail）。
- サーバーテストでは、偽の LLM が `equipment_tools` → `use_equipment` と呼び、承認（RELIC WARDEN）・カード・EQUIP の壁・一覧を毎回は送らないこと・読み取り専用モードの拒否を確かめる。プロセスの上限・使わないものの停止・秘密を渡さないことも確かめる。
- シミュレーションでは、装備のカードが紋章の色・カード絵・ツール名で描かれることを確かめる。

## カーネル

- `npm run kernel`（`kernel/` で `lake build`）がビルドで、ここで全部の証明が検査される。`Kernel/Audit.lean` が `sorry` を見つけるとビルドが落ちる。
- `node scripts/kernel-fetch-test.mjs` はループバックの偽配布先で、現行と旧形式の配布先、SHA-256 と指紋の拒否を確認する。カーネルを起動できる環境では、古い手元のビルドを外して配布物を優先することも確認する。
  - 取得の順番も、偽の HTTPS・curl・gh で確かめる（`scripts/lib/release-fetch-checks.mjs`。本物のネットと curl・gh は使わない）: 直接の HTTPS で取れたら curl も gh も動かさない。HTTPS が失敗したら curl で取り、SHA-256 を照合する。HTTPS と curl が失敗したら、`--repo github.com/<repo>` を付け、`GH_HOST`・`GH_REPO` を外して gh を動かす。全部失敗したときの理由に `private repository`・`gh auth login` が出ず、方法ごとの失敗と手で置く方法（`CRUNCH_KERNEL=<パス>`）が入る。プロキシのホスト名が理由に出ない。`CRUNCH_KERNEL_BASE_URL` のミラーでは gh を使わない。
  - `node scripts/sh-test.mjs` も、同じ検査を `crunch-sh`（`fetchShBinary`、`CRUNCH_SH=<パス>`、`CRUNCH_SH_BASE_URL`）で流す。
- `node scripts/kernel-test.mjs`（`npm test` に入っている。この機械用のカーネルがなければ飛ばす）:
  - 外から見た形式（hello、壊れた行、知らない操作）
  - Swarm の話: 調査役が DB の分析を頼む → B が引き受け、途中で成果物を出す → C はその成果物だけを待って、B が走っている間に始める → 別の worktree の同じファイルを2人が書く → 古いタスクが新しいベンチマークを待って一時停止し、終わったら再開 → マージ役だけがマージでき、マージ待ちのタスクはマージで始まる → 黙った持ち主の期限切れ、古い epoch の拒否、handoff 後の遅れた結果の拒否 → 読むだけは同時に、書くのは待つ（欲しい資源が記録される）
  - 断られるべき手: 2人目の claim、輪になる待ち、持ったままの追加取得、マージ役でない merge、まだない依存、上限を超える claim、終わったタスクの finish
  - 決まった種で 4000 手のランダムな手（ときどきマージ役が入る）。1手ごとに: 状態の変化が決まった道筋か、断られた手が何も変えていないか、epoch・claim 回数が下がらないか、done が変わらないか、成果物とマージが消えないか。25手ごとに: 不変条件の全部、依存グラフと待ちグラフ（資源の待ちも入れる）に輪がないかを、JS 側でも確かめる（Lean とは別に）。
- `server-test.js` のオーケストレーターの確認の最後で、カーネルがあれば、全部の RAID の記録を見て「断られた操作が0・最後の状態が RAID と同じ」を確かめる。スケジューラーの依存チェックをわざと外すと、カーネルが `depsNotMet` で断り、このテストが落ちることを確かめた。
- enforced モード（`server-test.js`）: 通常（ワーカーはカーネルの「はい」で始まり、書き込みは `covers` で確かめ、マージは記録される）・カーネルなし（ワーカーを1つも始めずに止まる）・途中で落ちる（止まり、マージしない）・黙ったワーカー（期限切れで取り戻して止める）。カーネルの故障は `CRUNCH_TEST_HOOKS=1` のときだけ効く `DATA_DIR/test-kernel-fault` で起こす。
- Replay（`scripts/kernel-replay.mjs`）: 記録の先頭行でカーネルの版を確認し、同じ版なら答えの一致を確かめる。版が違う記録と版がない旧記録はスキップする。
- CI の kernel ジョブ（`.github/workflows/kernel.yml`。Linux・Windows。カーネルに関わるファイルが変わったときだけ。Mac はリリースの `kernel-release.yml` だけ）は、自分でビルドしたものが `kernel/release.json` で pin したリリースのファイルと1バイトも違わないかを `scripts/kernel-release.mjs verify` で確かめる。
- `test.yml` は、pin したカーネルを `scripts/kernel-release.mjs place` で置いてから、`npm test` と `server-test.js --orch` を流す。手元で Lean なしにカーネルを使うときも同じコマンドが使える。版の合うビルドがあれば取得不要。古いビルドがある場合は、取得した方をキャッシュから使う。

## オーケストレーター

- `node scripts/server-test.js --orch` で、オーケストレーターの確認だけを動かす（CI の `test.yml` では `npm test` に `CRUNCH_TEST_NO_ORCH=1` を付けて省き、後ろの `--orch` で 1 回だけ流す）。

## 専用シェル・ハーネス・デスクトップの個別テスト

本物のモデル・API・ポート 3939・`~/.crunch-code` には触れず、一時フォルダと偽の CLI で動かす。

- `node scripts/lib/acp-checks.mjs`（19 件）: ACP エージェントの READ モード（作業フォルダと作業場所の中の読むコマンドだけ通し、書き込みや外への読みは拒否、禁止事項を優先、拒否後の無言終了をエラーにする）と、Antigravity の `elicitation/create` 選択肢カード（`ask_question` → カード → 回答・スキップ・入力欄からの返答、Grok Build には出さない）。
- `node scripts/harness-abort-test.mjs`（26 件）: 偽の Claude Code / Codex / Grok Build に子・孫プロセスを生ませ、STOP（abort）で CLI・子・孫ごと止まり、テスト外の別プロセスには触れないことを確かめる（`server/harness/proc-tree.js`）。
- `node scripts/codex-sandbox-test.mjs`（12 件）: `server/harness/codex.js` の read-only サンドボックス案内がツールありのスレッドだけに届き、テストコマンドが最初から昇格許可を求めて承認を通ることを確かめる。
- `node scripts/desktop-test.mjs`（31 件、Linux では Windows 専用 1 件を除く 30 件）: `CRUNCH_SUPERVISOR=desktop` の起動・ping/pong・`server.lock` 排他と古いロック回収・自己再起動・`quit-<pid>` 終了・通常モード非破壊・`tools.js` の `crunch-sh` grep とフォールバック・`swarm/commands.js` の `crunch-proc` とフォールバックを確かめる。
- `node scripts/sh-test.mjs`（104 件）・`node scripts/guard-rust-test.mjs`（81 件）・`node scripts/fs-img-rust-test.mjs`（68 件）: Rust 製 `crunch-sh` の MCP・ガード一致（`warnings-corpus.json` 全 156 件含む）・`crunch-fs`（容量・空き・`outcome` スナップショット・監視）・`crunch-img`（背景抜き・キャラ取り込み）と `CRUNCH_SH=off` / `CRUNCH_FS=off` / `CRUNCH_IMG=off` フォールバックを確かめる。`crunch-sh` バイナリが無い環境では警告を出して終了コード 0 でスキップし、`CRUNCH_SH_REQUIRE=1`（または `--require-bin`）を付けるとバイナリ不在で失敗する。
- `CHECK_LIVE=1` を付けると、落ちた確認をその場で1行ずつ出す（途中で例外で止まったときに、それまでに落ちたものが分かる）。
- 一時的な git リポジトリと、偽の Claude Code / Codex を使う。
- モックの動きは、指示の中の印で決める: `[tasks: research, implement*2, review]` `[conflict]` `[fail:t2@1]` `[hang:t1]` `[file:t2=app.txt]` `[badjson]` `[commit:Add the login form]`（計画役が英語のコミットの題を書く。印がなければ書かない）。
- モックのワーカーは、worktree の中にしか書かない。
- マージのコミット文: `[commit:…]` があれば計画役の英語の題、なければ指示の1行目とタスクの題を使うこと。日本語の題は使わないこと。
- 作業場所: 偽 Claude Code のワーカーが、自分の作業場所（`scratch/<セッション id>/<run id>-t2`）を `--add-dir` と指示の文で受け取ること。セッションを削除すると一緒に削除されること。
- ワーカーのログの 📂: 作業場所の一覧・画像・テキスト（キーとメールアドレスが伏せてある）・NUL を含むファイル（中身を返さない）が返ること。フォルダの外のパス、別のセッション、作業場所のない計画役には返さないこと。
- Swarm の作業場所: 偽の runner（モックではないモデルの代わり）が `scratch/<セッション id>/<swarm id>-<A・B>` を受け取り、そこへの書き込みは通り、作業フォルダの外への書き込みは断られること（カーネルがあるときだけ）。
- セッションの AI が書く計画: 偽 Claude Code のセッションで普通のターンのあとに RAID を始めると、計画の呼び出しが前のターンの会話の続き（`--resume`）で来て、指示に「ワーカーはこの会話を見ない」があり、答えの `brief` が `orch.plan` と `run.json` に残ること。次の普通のターンで RAID の結果を1回だけ受け取ること。モック（自前のループ）では、計画の `brief` が前の答えから始まること。
- 窓口: RAID の最中（`[hang:t1]` で止めておく）の `POST /steer` が `mode: 'desk'` を返し、`desk.ask`・`desk.delta`・`desk.end` が流れ、答えに状態（`t1: dispatched`）が入り、RAID は終わらないこと。STOP のあと、ターンの記録に窓口のイベントが残り、答えのかけらが1つにまとまっていること。
