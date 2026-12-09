# カーネル: 何を保証し、何を保証しないか

`kernel/`（Lean 4）は、タスクの状態・依存・資源の規則を書き、その規則について定理を証明したプログラム。エージェントの操作を1つずつ受け取り、規則に合えば受け付け、合わなければ拒否する。操作を待つことも、どのエージェントに何をさせるかを決めることもない。ここでは、その保証を「証明したこと」「実行時に確かめていること」「テストで確かめていること」「保証しないこと」に分けて書く。

## 1. 定理の一覧

定理は `kernel/Kernel/Proofs/` にある。`kernel/Kernel/Audit.lean` は、31個すべてが Lean の標準の3つの公理（propext・Classical.choice・Quot.sound）だけを使い、`sorry` がないことをビルドのたびに確かめる。カーネル v0.4.0 は `hello` で同じ31個を返し、GUILD → KERNEL と Swarm の出発カードはこの数を表示する。「到達可能」は、空の状態から何かの操作の列で届く状態（`Reachable`。断られた操作は `exec_refused` により状態を変えない）。

| 定理 | 保証する性質 | 前提 | 対象外 | 実行時に使う所 |
|---|---|---|---|---|
| `reachable_inv` | **Safety**。不変条件 `Inv` の8項目: 依存は存在し、待つ向きに rank が下がる／持ち主は claimed・running・blocked の間だけ／running と done は待つものがそろっている／merged は done だけ／claim は上限まで／資源を持つのは running だけ／持っている資源はぶつからない／欲しがるタスクは running で何も持たない | 到達可能 | カーネルの外の副作用。入出力の解析（`Protocol.lean`） | 受け付けた全部の操作（RAID の shadow・enforced、Swarm の enforced） |
| `exec_refused` | 断られた操作は状態を何も変えない | 操作が断られた | — | 全部 |
| `no_dep_cycle` | soft 以外の依存をたどって、あるタスクから同じタスクに戻る経路はない。依存を後から追加しても同じ | 到達可能 | soft 依存（待たないので、たどって戻る経路があってもよい） | RAID の計画、`adddep`・`await` |
| `refuses_only_cycles` `await_refuses_only_cycles` | タスク i への依存の追加を `wouldCycle` で拒否するのは、依存先のタスクから依存をたどって i に到達できるときだけ | 断られた理由が `wouldCycle` | 内部の検査が終わらないとき（`internal`）が起きないことは証明していない（テストでは起きない） | `adddep`・`await` |
| `no_wait_cycle` | **Deadlock freedom**。「a が b を待つ」を、a の未完了の依存先が b（タスク・成果物・マージ）／a がマージ待ちで b がマージ資源を保持／a が要求した資源と衝突する資源を b が保持（ファイル・マージ・ワーカー枠）のどれかとする。この関係をたどって、あるタスクから同じタスクに戻る経路はない | 到達可能 | カーネルに伝えていない待ち（他のエージェントへの質問、外のハーネスの中の待ち、ネットワーク） | RAID、Swarm |
| `someone_free` `deadlock_free` | 終わっていない仕事があれば、だれも待っていないタスクが必ずある | 到達可能、終わっていないタスクがある | — | 同上 |
| `progress` | **実質的な進行**。終わっていない仕事があれば: そのタスクの状態を変える操作（claim・持ち主の start・resume・finish、retry）が今すぐ通る。そうでなければ、上限まで claim 済み（取り消すだけ）か、待つものがもう来ない（`DeadDep`）か、だれもしていないマージを待っている（マージ役を始められる）。時計を進めるだけの操作、何も変えない操作は数えない | 到達可能、終わっていないタスクがある | エージェントが実際に動くか（Liveness） | Swarm の割り当ての土台 |
| `dead_stays` `step_final_frozen` | 来なくなった依存は、この先も来ない。終わったタスク（done・cancelled）の状態と成果物は変わらず、cancelled はマージされない | 到達可能 | — | `progress` の「待つものが来ない」の根拠 |
| `free_needs` | だれも待っていないタスクの依存は、そろっているか、終わったタスクのもの | — | — | 同上 |
| `claim_ok` `start_ok` `finish_ok` `acquire_ok` `merge_ok` | **止めすぎない**。持ち主の操作が通る条件は、そのタスク自身と待つものだけ。全体の上限・順番待ちはない。`merge_ok`: マージ役がマージ資源を持ち、タスクが done なら、マージの記録は必ず通る | 書いてある条件 | — | RAID enforced（ワーカー開始・結果・マージの記録） |
| `parallel_start` | 待つものがそろった claimed のタスク2つは、続けて両方とも始められる | 別々のタスク | — | 並列実行 |
| `two_workers_same_file` | 2人が同時に走り、それぞれ自分の worktree の `src/app.js` を exclusive で持つ状態に届く | （具体的な操作の列。`decide` で検査） | — | worktree ごとのロック |
| `two_workers_same_relative_file` | 2人が同じ相対キー `fs:src/app.js` を要求すると、先のタスクが exclusive で持ち、後のタスクは待つ | 具体的な操作の列を `decide` で検査 | — | Swarm のファイルロック |
| `local_comm` | 別々のタスクへの1タスクの操作は、両方の順が通るなら同じ状態 | 別々のタスク | タスク追加・依存追加・時計・期限切れの組 | — |
| `independent_comm` | **可換性**。ワーカーの操作（claim・start・finish など）で、互いを待たないなら、両方の順が通り同じ状態: T_A(T_B(s)) = T_B(T_A(s)) | 別々のタスク、どちらも今通る、互いを（blocking で）待たない | 上と同じ | 並列実行の順番は結果に関係ない |
| `acquire_comm` | ぶつからない資源の取得は、どちらの順でも通り、持つ資源は同じ（並び順だけ違う） | 互いにも、持たれている資源ともぶつからない | — | 同上 |
| `covers_live` | `covers` が真なら、タスクは実行中で、epoch が一致し、カーネルの現在時刻が期限以下 | `covers` が真 | カーネルの外で進む時計や、許可を受けた外部ツールが実際に書く時刻 | RAID と Swarm の書き込み確認 |
| `start_refusal_needed` `claim_cap_needed` `acquire_clash_needed` | **拒否は必要なときだけ**。待つものがないのに始める、上限を超えて claim する、ぶつかる資源を渡す、を受け付けると、不変条件のうち「running と done は依存が満たされている」「claim 回数は上限以下」「保持中の資源は衝突しない」のどれかが成り立たなくなる | 書いてある条件 | 持ち主違い・古い epoch の拒否は「権限の方針」で、不変条件からは出てこない | — |
| `stale_refused` `stale_refused_more` | **フェンシング**。古い epoch の操作は断る（持ち主の操作全部、資源の取得・返却、await） | タスクの epoch と違う | 古いエージェントがカーネルの外でもうしてしまった副作用（下の 3 を参照） | RAID enforced の結果受け取り |
| `step_counters` | epoch は下がらず claim と handoff で上がる。claim 回数は claim でちょうど1上がる。上限は変わらない | — | — | フェンシング、Termination |
| `claims_bounded` | **Termination**。どんな操作の列でも、1つのタスクの claim は上限回まで | 不変条件 | 1回の claim の中の操作（publish・renew）の回数 | RAID の再試行、Swarm |

**Liveness**（どのタスクもいつか終わる）は証明していない。エージェントが動き続けることと、黙った持ち主の期限が切れることが前提で、カーネルだけでは約束できない。カーネルが約束する分は `progress`（いつでも実質的な操作がある）・`*_ok`（持ち主の操作は他人を必要としない）・`claims_bounded`（いつまでも繰り返さない）と、`expire`（黙った持ち主のタスクは戻せる）。

## 2. 保証の種類

| 種類 | 中身 |
|---|---|
| **証明した**（Lean） | 上の表の全部。対象は Lean の `step` と `covers`（`Kernel/Model.lean`） |
| **実行時に確かめる**（アプリ） | enforced モードの Gate: 操作ごとにカーネルの返事を待ち、断られたら動かない／カーネルがない・落ちた・答えない → RAID を止める（検証なしに続けない）／自前のループとモックの書き込みは、書く直前に `covers`（このタスクがこの epoch でこのパスを持つか）を聞き、確認と書き込みを1操作として行う／期限切れのワーカーはプロセスを止める／マージはカーネルが done とするタスクだけ／ダウンロードしたカーネルはハッシュと指紋が合うときだけ使う |
| **テストで確かめる** | 入出力の解析と JSON（`kernel-test.mjs` の話とランダムな 4000 操作を JS 側で検査）／RAID の操作をカーネルの操作に写す部分（`server/kernel/witness.js`）／enforced の通常実行、カーネル不在・停止、ワーカーの期限切れ／Replay（同じ版の答えの一致と旧版のスキップ）／ビルドの再現性（`kernel.yml` で Linux・Windows のビルドを同じソースから作った配布物と比較する。macOS は `kernel-release.yml` でビルドしてテストする） |
| **保証しない** | Liveness／外のハーネス（Claude Code・Codex）の中の副作用（下の 3）／`run_command`（シェル）の書き込み先／MCP 装備やネットワークの副作用／マージ中に人がフォルダでコミットすること／カーネルの状態の保存（プロセスの中だけ。記録は run の終わりに書く）／Lean のコンパイラと C コンパイラ自体の正しさ（信頼の土台）／`internal` が起きないこと |

## 3. TOCTOU とフェンシング（調べた結果）

期限が切れた古いエージェントが、どこまで何かをできるか。

| 経路 | 結果 | 守っているもの |
|---|---|---|
| 結果を送る（finish・publish） | タスクを取り戻したあとに届いた結果は断られる | 持ち主と epoch（`stale_refused`）。enforced では断られた結果は失敗扱い |
| 自前のループのファイル書き込み | `expire` の前でも、カーネルの現在時刻が期限を過ぎたら拒否される | RAID と Swarm は書く直前に `tick` で時計を進め、`covers` を聞く。確認から書き込みの完了まで、同じタスクの `expire` は待つ（`withTask`） |
| 外のハーネスのファイル書き込み | 自分の worktree の中にだけ残る | 期限切れでプロセスを止める（プロセスツリーごと）。止まるまでの書き込みは、その試行専用の worktree（`t1`・`t1-a2`）の中。その試行の結果はカーネルに断られるので、マージされない。資源（フォルダのロック）は、プロセスが終わってから返す |
| 共有のフォルダへのマージ | できない | マージ資源 `merge:<repo>` を持つマージ役だけ。マージするのは、カーネルが done とするタスク（受け付けられた epoch の結果）のブランチだけ。確認 → git のマージ → 記録の順で、記録は必ず通る（`merge_ok`。done は変わらず、マージ資源は1人だけなので、確認と記録の間に状態は変わらない） |
| Swarm の AI のコマンドや外のハーネスの書き込み | 自分の作業場所の中に書ける | 外のハーネスの編集許可では時計を進めて `covers` を聞く。実際の書き込みはハーネスが行う。共有ブランチに入るのは、`finish` の直前に `held` が返した exclusive の資源に含まれるパスだけ。`await` で返したパスは取り直す必要がある。自分の作業場所の外（ほかの AI・共有ブランチ・元のフォルダ・`.git`・SAVE POINT のフォルダ）を名指しするコマンドと書く git は断る。変数で書いた場所は見分けない |
| SAVE POINT（git でないフォルダの Swarm と RAID）の書き戻し | フォルダに書くのは、AI の作業の間にユーザーが変えていないファイルだけ | 各ファイルを、基準（始めたときの記録）の blob とフォルダの今の中身（`hash-object`、`add` と同じ決まりで）で比べる。MERGE TITAN のあと、書く直前にもう一度比べる。比べてから書くまでの間（ミリ秒）にユーザーが書いたものは上書きしうる。書いたあとに中身を確かめ、違えば「書けなかった」として一覧に出す。記録しない場所（大きいファイル・除いたフォルダ・依存とビルドのフォルダ・`.gitignore`）は swarm_acquire で取れないので、カーネルが押さえさせない。RAID では、そこに書いてもコミットに入らないので書き戻さない（カーネルは見ない）。つないだ依存のフォルダ（`node_modules` など）にコマンドで書いたものは、元のフォルダに入る（git リポジトリの RAID と同じ） |
| SAVE POINT の「戻す」 | 書き戻したファイルのうち、書き戻したままのものだけを、書き戻す前の中身に戻す | 書き戻したときの blob とフォルダの今の中身を比べる。変わっていたら戻さずに一覧にする。AI が触っていないファイルには触らない |
| Swarm の外のハーネス（Claude Code・Codex・Grok Build）のファイル書き込み | 書く前に `covers` を聞く。確認と書き込みは1操作ではないので、確認のあと書くまでに期限が切れると、古い持ち主の作業場所に遅れた書き込みが残りうる | 共有ブランチに入るのは、ok で終えたタスクが押さえていたパスだけ（終えるときに epoch を確かめる）。取り戻したときに古い持ち主の作業場所のそのファイルを戻し、そのあとの遅れた書き込みは、古い持ち主が同じパスをまた押さえるときに HEAD に戻す（`lostPaths`）。Claude Code は PreToolUse の hook で、自分の設定で聞かずに通すツールも含めて確かめる。Codex は、ファイルの変更の承認（読むだけのサンドボックスの外に出るもの）で確かめる |
| Swarm の Codex のコマンドのうち、読むだけのサンドボックスで聞かずに動くもの | Swarm の柵（書く git・ほかのフォルダの名指し）を通らない | 読むだけのサンドボックスなので、書けない（Codex の承認を求めるコマンドは、柵と許可モードを通る）。ほかの AI のフォルダを読むことは止められない |
| Swarm の Grok Build の編集・コマンド | `grok agent` は「ask」のモードで始まり、編集と、読むだけでないコマンドは `session/request_permission` で聞く。そこで `covers` と柵を確かめる | Grok 自身が聞かずに通すものは止められない: 読むだけのコマンド（`ls`・`cat`・読むだけの git など）と、中身のない `mkdir`・`touch`（Grok 1.0.100 の同梱の説明「Operations That Never Prompt by Default」）。ユーザーの `~/.grok/config.toml` の `permission_mode = "always-approve"`・`acceptEdits`・allow の決まりで通るものも聞かれない。Crunch Code は ACP で yoloMode を送らず、許可は「1回だけ」で答える（覚えさせない）。コマンドのあとの確認（押さえていないファイル）は効く |
| git でないフォルダ（serial モード） | 期限切れのプロセスが止まるまでの書き込みは共有フォルダに入る | worktree の分離がない。ロックはプロセスが終わってから返すので、次の書き手と重ならない |
| 外のハーネスの、ファイル以外の副作用 | 止められない | 承認（BOSS）、サンドボックス、装備の読むだけ設定。カーネルは関与しない |

**外のハーネスで制御できない副作用**（明記）: worktree の外への書き込み（サンドボックスがフルアクセスのとき）・ネットワークへの送信（API、`git push`、Web）・MCP 装備の書き込み系のツール・ハーネス自身の設定やキャッシュへの書き込み・止める信号からプロセスが終わるまでの書き込み。

**Swarm の Claude Code・Codex に渡す環境変数**（段2で確かめたこと）:
- Claude Code: プロセスの環境に `PORT`・`CRUNCH_SWARM_PORTS`・`CRUNCH_SWARM_AGENT` を入れる。Bash はそれを受け継ぐ。トークンは環境変数に入れず、`--mcp-config` のファイル（`DATA_DIR/run/`、組み込みの禁則事項 `builtin:keys` で守る）にだけ書く。
- Codex: トークンは app-server の環境変数 `CRUNCH_SWARM_TOKEN`（`bearer_token_env_var`）。Codex がコマンドに渡す環境は `shell_environment_policy` で決まり、公式の設定の説明では `ignore_default_excludes` の既定が true（名前に KEY・SECRET・TOKEN を含む変数も落とさない）。そこで `-c shell_environment_policy.set.CRUNCH_SWARM_TOKEN=""` で、コマンドの中では空にする。`PORT` など3つも `set` で渡す（`set` は除外のあとに当たるので、ユーザーの `inherit` が狭くても入る）。Codex 0.172 で、モデルを呼ばずに `config/read` で、この上書きが受け付けられ、ユーザーの `set` に足されることを確かめた。
- Grok Build: トークンは ACP の `session/new`・`session/load` の MCP サーバーのヘッダー（`Authorization`）にだけ入れる。ファイルにも環境変数にも入れない。`PORT` など3つはプロセスの環境に入れる。Grok 1.0.100 の同梱の説明では、コマンドの環境の既定は `inherit = "all"`・`ignore_default_excludes = true`（何も落とさない）なので、コマンドに届く。`GROK_CONFIG` の上書きでは `set` を使えない（許されているのは選ぶほうの設定だけ）ので、ユーザーが `include_only` などを決めていると届かないことがある。
- 念のため、AI の作業ログに入るイベントからは、その AI のトークンを伏せる（`[token hidden]`。コマンドが環境を表示したときのため）。トークンで操作できるのは、その AI 自身としてだけ。Swarm が終わると 401。

## 4. 実行時の強制（Gate）

- `server/kernel/gate.js` が、RAID と Swarm 共通の入口。
  - **shadow**（今の既定）: 操作を待たずに送る。断られても RAID は止めず `KERNEL REJECT` を出す。カーネルがなければ Gate もなく、RAID はそのまま動く。
  - **enforced**: 操作ごとに返事を待つ。断られたらその行動をしない（ワーカーを始めない・結果を受け取らない・書き込まない・マージしない）。カーネルがない・落ちた・答えないときは `GateDown` で RAID を止め、動いているワーカーも止める。
- **Swarm**（`server/swarm/index.js` は台本のモック、`server/swarm/run.js` は AI がツールで操作を選ぶ版。セッションの1ターンとして動く）は Gate を enforced だけで使う。AI がツールで操作を選ぶ版は AI ごとの git worktree で書く。書き込みは、その AI が保持するタスクのどれかについて `covers` が真のときだけ行い、確認と書き込みを `withTask` で1操作にする（Claude Code・Codex の AI は自分のツールで書くので、書く前の承認で `covers` を聞く。1操作にはならない: 上の表）。`fs:` のキーはフォルダからの相対パスなので、worktree が違っても同じファイルは同じキーになる。ok で終えたタスクは、持っていたパスだけをコミットして（index を空にしてから、そのパスだけを add する）共有ブランチに cherry-pick し、run の間ずっと `merge:<repo>` を持つマージ役タスクが `merge` 操作で記録する。共有ブランチからフォルダへのマージ（終わりに1回）はアプリが行い、カーネルは関わらない。タスクの期限はカーネルの時計（アプリが `tick` で進める）で、最初は180秒（GUILD → SETTINGS）。`renew` で延ばすのは、持ち主のターンからイベントが来たとき、持ち主の BOSS が答えを待っている間、タスクが依存や await を待っている間。期限が過ぎたタスクをほかの AI が取るときは、先に `expire`（期限が過ぎていなければ `notExpired` で拒否される）を送る。操作の記録は `swarm/runs/<id>/kernel.jsonl`。
- RAID の設定は GUILD → SETTINGS の `kernelMode`（`shadow` / `enforced`）と `kernelLeaseMs`（enforced で、黙ったワーカーを止めるまでの時間。話している間は期限を延ばす）。環境変数 `CRUNCH_KERNEL_MODE` でも変えられる。Swarm は enforced だけで動かす。
- **見える化**: Gate は断られた操作をその場で `orch.kernel.refused`（操作・理由）として出し、アリーナはそのルールの盾を出す。RAID ごとの操作の数と理由ごとの拒否は `DATA_DIR/kernel-stats.json` に積み、`GET /api/kernel`（GUILD → KERNEL）で見せる。
- **期限の境界**はカーネルの現在時刻と期限が等しいときまで有効。現在時刻が期限を過ぎると `covers` は偽、`held` は空、`renew` は `expired` を返す。`held ID EPOCH` は実行中かつ有効な epoch の資源をキーとモードで返す読み取り操作。RAID の heartbeat は時計を進めてから `renew` を送り、期限切れで拒否されたワーカーを `expire` して止める。
- **Replay**: run の終わりに `runs/<run>/kernel.jsonl` の先頭行にカーネルの版を、残りに操作と返事を書く。`node scripts/kernel-replay.mjs` は同じ版の記録を再生して答えを照合する。版が違う記録と版がない旧記録は、理由を表示してスキップする。

## 5. 動的な依存

- **走っているタスクに依存を足す**: `await`（running → blocked。資源は返し、持ち主と期限は残る）。依存がすべて満たされたら `resume`。追加を拒否するのは、追加するとたどって同じタスクに戻る経路ができるときだけ（証明済み）。
- **成果物の更新**: 成果物は名前ごとに不変。更新は新しい名前で出す（`schema@2`）。`schema@2` を待つタスクはそれを待ち、`schema@1` で始めたタスクの入力は変わらない。成果物は削除されない（`step_final_frozen`、ランダムテスト）。
- **成果物の無効化**: しない。走っている、または終わったタスクが使った成果物を消すと「running と done のタスクは依存がすべて満たされている」が成り立たなくなる。代わりに、作り直しのタスクと新しい名前の成果物を出し、やり直しが要る下流は新しいタスクにする（始まる前なら `adddep` で作り直しを待たせる）。
- **終わったタスクの再作業**: done は変わらない（`step_final_frozen`）。再作業は新しいタスクで、古いタスクに依存してよい。古い結果は記録として残り、マージ済みなら取り消さない。

## 6. ビルドと配布

- Lean のソース、ツールチェーンの固定（`kernel/lean-toolchain`）、証明、テストはリポジトリに置く。ビルド済みの実行ファイルは置かない。
- `balaena01/crunch-code` に `kernel-v<版>` のタグを push すると、`.github/workflows/kernel-release.yml` が Linux・Windows・macOS でビルドと検査をする。3つの実行ファイルと `SHA256SUMS`・`SOURCE`（ソースの指紋）は、公開リポジトリ `balaena01/crunch-code-kernel` の GitHub Release に載せる。配布先のタグは `main` を対象に作る。
- 初回に、GitHub の **Settings → Developer settings → Personal access tokens → Fine-grained tokens** で PAT を作る。Resource owner を `balaena01`、Repository access を `Only select repositories` にし、`crunch-code-kernel` だけを選ぶ。Repository permissions の **Contents** を **Read and write** にする。次に `crunch-code` の **Settings → Secrets and variables → Actions → New repository secret** で、PAT を `KERNEL_RELEASE_TOKEN` として保存する。secret がないとワークフローはビルド前に止まる。
- `node scripts/kernel-release.mjs pin <タグ>` は `kernel/release.json` の `repo` にある配布先から取得し、タグ・指紋・各ファイルのハッシュを記録する。`repo` がない旧形式は `balaena01/crunch-code` を使う。旧版のアプリが参照する配布物は `crunch-code` に残す。
- サーバーは `kernel/.lake/build/bin/` の実行ファイルに `hello` を送り、ソースが示す版と一致したときに使う。手元のビルドが古いか応答しなければログに1行出し、配布先の実行ファイルを使う。ダウンロードには、ソースの指紋とその OS の実行ファイルの SHA-256 の一致が必要。`npm run kernel:fetch` でも取得できる。取得の順番は、Node の HTTPS、取れなければ OS の `curl`、それでも取れなければ `gh`（`--repo github.com/<repo>`）（`server/release-fetch.js`）。`CRUNCH_KERNEL_BASE_URL` で社内のミラーから取れる。
- OPTIONS → DATA の「カーネル」で必要な版、取得済みか手元で作ったものか、手元のビルドが古いかを確認できる。手元のビルドは `npm run kernel` で作り直せる。`CRUNCH_KERNEL` で実行ファイルのパスを指定した場合は、その指定が優先される。
- 通常の CI は、自分でビルドしたものと pin したリリースのファイルを1バイトずつ比べる（Windows はリンカーの時刻を入れない設定）。
- Lean ソースを変えた版は、ソースのコミットにタグを付けて配布物を作り、その版を pin したコミットまで揃えてから `main` に反映する。enforced の RAID と Swarm は v0.4.0 以降のリース確認を使うため、Lean がない環境では新しい pin が必要になる。
