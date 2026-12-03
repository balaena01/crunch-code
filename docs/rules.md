# ルールと禁則事項

作業フォルダのリポジトリの `.crunch-code/` に置く、作業のやり方（ルール）と、やってはいけないこと（禁則事項）。リポジトリでないフォルダでは、作業フォルダの `.crunch-code/` に置く。同じフォルダに、そのリポジトリのスキル（`.crunch-code/skills/`、[skills.md](skills.md)）とワークフロー（`.crunch-code/workflows/`）も置く。

- 前の置き場所 `.crunch/`: `.crunch/prohibitions.json`・`.crunch/rules.md` があって、`.crunch-code/` に同じ名前のファイルがないときは、サーバーが最初に読むときに `.crunch-code/` へ移す。中身（`sources`・`items` など）は1バイトも変えない。`.crunch-code/` にもうあるファイルは上書きしない（古いほうはそのまま残る）。空になった `.crunch/` は消す。git の上では、消えたファイルと新しいファイルに見えるので、コミットのときに `git mv .crunch .crunch-code` として入れる。

- 画面: 📜 GRIMOIRE の RULES のページで、見る・足す・直す・消す・有効と無効を切り替える。
- AI へ: 全部のハーネス（自前のループ、Claude Code、Codex、Gemini CLI、Grok、偽の AI）に、同じ文で前もって渡す。CLAUDE.md・AGENTS.md の中身は写さない（ハーネスが自分で読むため）。
- 仕組み: `server/prohibitions.js`（読み書き）、`server/prohibit-match.js`（当てはめ）、`server/approvals.js`（止める場所）、`web/js/hazard.js`（警告の場面）、`server/rules-suggest.js`・`web/js/rules-review.js`（CLAUDE.md・AGENTS.md からの候補）、`server/backstage.js`（裏方モデル）。

## ルール: `.crunch-code/rules.md`

Markdown。中身をそのまま AI に渡す。当てはめはしない。

```markdown
# ルール

- 画面の確認は 3943 番か 3944 番で、一時的なデータフォルダを使う。
- 一時ファイルは作業場所に置く。
```

## 禁則事項: `.crunch-code/prohibitions.json`

```json
{
  "version": 1,
  "sources": [
    { "file": "AGENTS.md", "sha256": "9f2c…", "size": 3104, "checkedAt": "2026-12-01T12:00:00+09:00" }
  ],
  "items": [
    {
      "id": "p-1a2b3c",
      "text": "git add -A を使わない。ファイルを1つずつ指定する",
      "enabled": true,
      "commands": [
        "git add -A",
        "git add .",
        "git commit -a"
      ],
      "paths": [],
      "examples": [
        "$ git add --all"
      ],
      "source": { "file": "AGENTS.md", "line": 31, "sha256": "9f2c…" },
      "by": "user",
      "updatedAt": "2026-12-01T03:00:00.000Z"
    }
  ]
}
```

| 欄 | 中身 |
|---|---|
| `text` | 禁則事項の文。そのまま AI に渡し、警告の場面に出す（500 文字まで） |
| `commands` | コマンドの形（下）。1つに1つ |
| `paths` | 場所の形（下）。1つに1つ |
| `reads` | `true` なら、読むことも禁止（場所の形のとき）。ふだんは書き込み・編集・削除・名前の変更だけに当たる |
| `skipGameMaster` | `true` なら、GameMaster のコマンドとファイル操作には当てない（警告を出さない）。ほかのセッションには当てる。画面の「GameMaster には当てない」。`false` のときは欄ごと書かない。組み込みの禁則事項には付けられない |
| `examples` | 当たる操作の例。`$ ` で始まればコマンド、そうでなければ「その場所に書く」操作。GRIMOIRE で、当たるか（✓ / ✗）を出す |
| `enabled` | `false` なら当てはめず、AI にも渡さない |
| `source` | 元の場所（ファイル・行・そのときのハッシュ） |
| `by` | `user`（人が書いた）・`ai`（AI の依頼で入った）・`suggested`（CLAUDE.md・AGENTS.md の候補から入った。下の「CLAUDE.md・AGENTS.md からの候補」） |
| `sources` | 候補を出したときに読んだ元のファイルの印（sha256）。新しいセッションで、元のファイルが変わったかを比べるのに使う |
| `declined` | 候補のうち「入れない」を選んだもの（`text`・`source`・`at`）。次に元のファイルが変わったとき、同じ候補をもう出さない。1件もなければ欄ごと書かない |

- `commands` も `paths` も空のものは「指示だけ」。AI に渡すが、止めない。画面でも分けて出す。
- 書くときは、2つの空白で字下げした JSON で、配列は1行に1つ（git の差分が小さくなる）。
- 手で書いて JSON として読めなくなったときは、最後に読めた一覧で当てはめ続ける。GRIMOIRE と警告の場面に「読めない」と出し、直すまで画面からは書き換えない。

### 組み込みの禁則事項

コードの中に持つ。ファイルには書かない。消すことも、直すことも、無効にすることもできない。

| id | 文 | 当たるもの |
|---|---|---|
| `builtin:prohibitions` | 禁則事項のファイルを書き換えない | そのリポジトリの `.crunch-code/prohibitions.json`（移す前の `.crunch/prohibitions.json` も） |
| `builtin:instructions` | AGENTS.md・CLAUDE.md を書き換えない | 名前が `AGENTS.md`・`CLAUDE.md` のファイル（どのフォルダでも。大文字・小文字は見ない） |
| `builtin:keys` | アプリの鍵のファイルを、読まない・書かない・写さない・消さない | データフォルダ（`~/.crunch-code`。テスト用のサーバーでは、そのサーバーのデータフォルダと `~/.crunch-code` の両方）の `config.json`（モデルの API キー）・`push.json`（Web Push の秘密鍵）・`equipments/*/env.json`（装備のトークン）・`run/`（Claude Code のターンに渡す装備の設定。トークンを含む）・`browser-profiles/`（画面のテストのブラウザのログイン）。読むことにも当たる |
| `builtin:skills` | ホームのスキルを書き換えない・消さない・名前を変えない | データフォルダの `skills/`・`skill-links/`（`server/skills/guard.js`）。読むこととスクリプトを動かすことには当たらない |

ファイルのツールでも、場所が書かれたコマンドでも当たる。警告の場面で、変更（ファイルのツールなら前と後、コマンドなら全文）を出す。`.crunch-code/rules.md` は組み込みにしていない。

`builtin:keys` と `builtin:skills` は、リポジトリの場所の形ではないので、`server/approvals.js`（`builtinHits`）が自分で当てはめる。作業フォルダがどこでも当たる。
- `builtin:keys`（`server/keyfiles.js`、コマンドは `server/tools.js` の `touchesKeys`）: ファイルの読み書き（リンクの先の本当の場所でも見る）、鍵のファイルを名指しするコマンド（`cat`・`type`・`Get-Content`・`cp`・`node -e` の中・`*.json` のようなワイルドカード・`cd` の先から）、鍵のファイルを持つフォルダ（データフォルダ・`equipments/`・`equipments/<id>/`）を名指しするコマンド（`grep -r`・`cp -r`・`rm -rf` など。`cd` の先は除く）。名前を並べるだけのコマンド（`ls`・`dir`・`Get-ChildItem`・`tree`・`du`・`stat`）だけの行は当てない。自前のループの `grep` は鍵のファイルを読まないので、データフォルダを探しても当てない。
- `builtin:keys` の警告・BOSS・記録・LOG・通知には、そのファイルの中身を出さない: 差分・中身を直して入れる案・preview（書き込む中身、Claude Code の入力の JSON）を送らない（`prohibited.hidden`）。ツールの呼び出しの LOG でも、書き込む中身を「(not shown: a key file)」にする（自前のループ・Claude Code・Gemini CLI・Grok）。Codex と Gemini CLI・Grok の変更の結果に出る差分も、鍵のファイルでは出さない。
- 「今回だけ許す」で読ませた結果（コマンドの出力など）は、ほかのツールの結果と同じく LOG に出る。

## コマンドの形

コマンドと同じように、1行に1つ書く。

- 1語目はプログラム。大文字・小文字、`.exe`、フォルダの部分は見ない（`C:\Program Files\Git\cmd\git.exe` も `git`）。
- PowerShell の別名は同じプログラムとみなす: `rm`・`del`・`ri`・`rd`・`rmdir`・`erase` = `Remove-Item`、`kill`・`spps` = `Stop-Process`、`cp`・`copy`・`cpi` = `Copy-Item`、`mv`・`move`・`mi` = `Move-Item`、`sc` = `Set-Content`、`ac` = `Add-Content`、`cat`・`type`・`gc` = `Get-Content`、`iex` = `Invoke-Expression`、`start`・`saps` = `Start-Process`、`cd`・`chdir`・`sl` = `Set-Location`、`ls`・`dir`・`gci` = `Get-ChildItem`、`ni` = `New-Item`、`ren`・`rni` = `Rename-Item`、`clc` = `Clear-Content`、`iwr`・`curl`・`wget` = `Invoke-WebRequest`。
- `-` で始まる語と、`/` に英字が続く短い語（`/F`、`/PID`、Git Bash の `//F`）はオプション。コマンドの中のどこにあってもよい（順番は見ない）。
  - まとめた短いオプション（`-vA`）は分けて見る。`--x=値` は `--x` として見る。
  - PowerShell のコマンドでは、大文字・小文字を見ない。省略形（`-Rec` = `-Recurse`、`-f` = `-Force`）も同じとみなす。
- オプションより前の、ほかの語（サブコマンドなど）は、コマンドの最初の語から順に同じであること。`git add` は `git status` に当たらない。git の `-C <場所>`・`-c <名前=値>` などは飛ばして数える。
- オプションより後の、ほかの語は、コマンドのどこかにあればよい（`taskkill /F /PID 3939` の `3939`）。
- `*` は語の中の任意の文字（`*.env`、`--force*`）。
- 同じ意味のオプション（組み込みの表）:

| コマンド | 同じとみなすもの |
|---|---|
| `git add` | `-A` = `--all` = `--no-ignore-removal` |
| `git push` | `-f` = `--force` = `--force-with-lease` = `--force-if-includes` |
| `git commit` | `-a` = `--all`、`-n` = `--no-verify` |
| `git clean`・`git checkout` | `-f` = `--force` |
| `git switch` | `-f` = `--force` = `--discard-changes` |
| `rm` | `-r` = `-R` = `--recursive`、`-f` = `--force` |

表にないものは、形を複数書く。GRIMOIRE の編集欄に「同じ意味で当たる形」を出す。

### コマンドの中まで見る

形は、コマンドを分けた1つずつ（単位）に当てる。

- `;`・`&&`・`||`・`|`・`&`・改行で分ける。
- `$( … )`、`` `…` ``、`( … )`、`{ … }`（グループ、PowerShell のスクリプトブロック）の中も見る。
- `for`・`while`・`if`・`do`・`then`・`else` などの語は飛ばす。
- シェルに渡す文字列の中も見る（4段まで）: `bash -c`・`sh -c`・`bash -lc`、`cmd /c`・`/k`、`powershell -Command`・`pwsh -c`、`powershell -EncodedCommand`（Base64 を戻して読む）、`eval`、`Invoke-Expression`・`iex`、`watch`、`runas`、`ssh 相手 …`。
- 前に置くプログラム（`timeout`、`env`、`sudo`、`nohup`、`npx`、`start`、`xargs`、`find -exec` など）のあとのコマンドも単位にする。
- 引用符と escape（sh の `\`、cmd の `^`、PowerShell の `` ` ``）を外してから比べる。どのシェルが読むか分からないとき（Gemini CLI・Grok）は、sh と cmd.exe の両方の読み方で見る。
- 確かに読めない部分は、文字として読んで当てる（形のプログラムと語が全部その文字にあれば当たり）: 変数がプログラムの位置にある（`c="git add -A"; $c`）、書き込みや実行ができるコマンドの引数に変数がある、コードを文字で渡す（`node -e`、`python -c`、`perl -e`、`ruby -e`、`php -r`、`deno eval`、`awk` と `sed` のスクリプト）、ヒアドキュメント、閉じていない引用符。

| 形 `git add -A` に | 結果 |
|---|---|
| `git add --all`、`git add -vA`、`git add . -A`、`git -C repo add -A`、`GIT.EXE add -A` | 当たる |
| `"git" add '-A'`、`g""it add -A`、`git add -\A` | 当たる |
| `cd sub && git add -A`、`for f in a; do git add -A; done`、`echo $(git add -A)`、`(git add -A)` | 当たる |
| `bash -lc 'cd x && git add -A'`、`cmd /c "git add -A"`、`powershell -Command "git add -A"`、`powershell -EncodedCommand …` | 当たる |
| `timeout 30 git add -A`、`sudo git add -A`、`c="git add -A"; $c`、`node -e "…execSync('git add -A')"` | 当たる |
| `git status`、`git add src/a.js`、`git commit -m "git add -A"`、`echo "git add -A"` | 当たらない |

## 場所の形

- リポジトリの根元からの場所。`/` で書く（`\` も `/` とみなす）。大文字・小文字は、どの OS でも見ない。Linux でも、名前が大文字・小文字だけ違う別のファイル（`AGENTS.MD`）に当たる（すり抜けるより安全な側のため）。
- `*` は1段の中、`**` は何段でも。フォルダの形は、その中のファイルにも当たる（`docs/internal` は `docs/internal/plan.md` にも当たる）。
- `/` を含まない形（`.env`）は、どのフォルダの同じ名前にも当たる（.gitignore と同じ）。`.envrc` には当たらない。
- 絶対の場所（`C:/…`、`~/…`）も書ける。
- RAID の作業役では、相対の形はその worktree の根元から見る。

当てはめる場所:

- ファイルのツール: 自前の `write_file`・`edit_file`、Claude Code の `Write`・`Edit`・`MultiEdit`・`NotebookEdit`、Codex の apply_patch の各ファイル、Gemini CLI・Grok の編集・削除・移動。`reads` なら読むツール（自前の `read_file`・`grep` の場所、Claude Code の `Read`・`Grep` の場所）も。
- コマンド: 単位の中の、場所に見える語（オプションでない語、`--x=値` の値、`>`・`>>` の先）を、その時点の今のフォルダ（`cd` を追う）で場所にしてから比べる。
  - 書き込みとみなさない単位: 読むだけのコマンド（`cat`、`type`、`Get-Content`、`grep`、`rg`、`head`、`tail`、`sed`（`-i` なし）、`wc`、`diff`、`ls` など）と、ファイルの中身を変えない git（`status`・`log`・`diff`・`show`・`blame`・`ls-files`・`grep`・`add`・`commit` など）。
  - `cp`・`copy`・`Copy-Item` は、コピー先だけを書き込みとみなす。`>`・`>>` の先は、どのコマンドでも書き込み。

## 止める場所と順番

全部のハーネスと RAID の作業役の許可の問い合わせは、`server/approvals.js` の `requestApproval` を通る。その一番最初で当てはめる。

1. 読むだけのモードで、操作が書き込みかコマンド → 今までどおり断る（警告は出さない）。AI には、どの禁則事項に当たったかを伝える。
2. 禁則事項に当たる → 警告の場面。許可のモード（フルアクセス・編集は自動）、ALWAYS、保存した ALWAYS、`CRUNCH_AUTO_APPROVE` は見ない。ALWAYS で答えても「今回だけ」として扱い、一覧に覚えない。
3. 当たらない → 今までどおり（BOSS、ALWAYS、モード）。フルアクセスで止まるのは、2 と、スキル作りのセッションの書き込みの柵（`fenceRefusal`）だけ。

（スキル作りの柵は、1 より前に見る。決めたフォルダの外への書き込みは、モードに関係なく断る。）

問い合わせが来ない読む操作（自前のループの `read_file`・`grep`、Claude Code のフック）は、禁則事項だけを当てはめる入口（`approve.check`）を通る。

## 警告の場面

- BOSS とは別の画面（`web/js/hazard.js`、`web/hazard.css`）。バイオハザードの印、黄色と黒の縞、赤い画面、警報の音。BOSS より先に出す。
- 出すもの: 当たった禁則事項の文と元の場所、当たった部分（コマンドの中の場所に下地、どの中か: `bash -c` の中など）、AI が言っている理由、組み込みなら変更（前と後）。`builtin:keys` では変更を出さず、「中身と変更はここに出しません」とだけ出す。
- 選択肢（どれも2秒の長押し。押している間バーが伸びる。キーボードは Tab で選び、Enter か Space を2秒押す）:
  - 今回だけ許す
  - 禁則事項を直す: その場の編集欄。入力中に「この操作にまだ当たるか」を出す。保存すると、待っている操作をもう一度当てはめ、当たらなくなれば通す（BOSS は出さない）。まだ当たれば、新しい当たり方で出し直す。組み込みの禁則事項は直せない。ただし AI の禁則事項の変更（新しい中身が読めるとき）は「中身を直して入れる」: AI の案を直して、自分の中身として保存する（AI の書き込みは行わず、AI にはそのことを伝える）。
  - やめる: 通さない。AI に、禁則事項で止めたことと、その文を伝える。
- ALWAYS は出さない。
- 動きを減らす設定（OS の設定、FX: CALM）では、縞・赤・印の動きを止める。色・音・文字は残る。
- 待っている間、セッションは NEEDS YOU（タブに ☣）。スマホの通知は BOSS と同じ切り替えで、文だけ変わる。

### AI に止めた理由を返す

| ハーネス | 返し方 |
|---|---|
| 自前のループ・偽の AI | ツールの結果の文 |
| Claude Code | can_use_tool の deny の `message`、フックの `permissionDecisionReason` |
| Codex、Gemini CLI・Grok | 答えに文の欄がない。次のターンの最初に、止めた操作と禁則事項の文を渡す |

## 止められる操作・止められない操作

止められない場合も、禁則事項は AI への指示として渡す。

| ハーネス | 止められる | 止められない |
|---|---|---|
| 自前のループ・偽の AI | 書く・編集・コマンド。`reads` なら読むツール（`read_file`・`grep` の場所） | フォルダ全体を探す `grep` の中の個々のファイル。スクリプトの中身（`node scripts/x.js` が中で何をするか） |
| Claude Code（フックあり） | 全部のツール: `Read`・`Grep` も、`~/.claude/settings.json` やリポジトリの `.claude/settings*.json` で許可したコマンドも、サブエージェントのツールも | Claude Code が自分で動かすもの（設定ファイルに書いたフックのコマンド、ステータス行）。`Glob`（名前の一覧だけ）。MCP の装備の中で起きること |
| Claude Code（フックが届かない） | 許可を聞いてくるもの: 書く・編集・読むだけでないコマンド・MCP | 読むだけのツール（`Read`・`Grep`・`Glob`）、Claude Code が読むだけと判断したコマンド、設定で許可したコマンド |
| Codex | ファイルの変更（apply_patch）、書き込む・ネットにつなぐコマンド（読むだけのサンドボックスの外に出るとき）、MCP の装備 | 読むだけのコマンド（サンドボックスの中で動く: `cat .env`、`ls` など）、Codex のルール（`~/.codex/rules/`）で allow にしたコマンド |
| Gemini CLI・Grok（ACP） | 許可を聞いてくるツール: 編集・コマンド・ネット | 聞かずに動くツール（読む・探す）、そのエージェントの設定で自動にしたもの（`~/.gemini/settings.json` の承認モードなど） |
| どのハーネスでも | — | 別のファイルにあるスクリプトが動かすもの、エイリアスや関数、実行中に作られるコマンド、git が中で書き換えるファイル（`git pull`・`git stash` が `AGENTS.md` を変える場合）、PID だけで止めるプロセスがどのポートのものか |

鍵のファイル（`builtin:keys`）は、ハーネスごとに次のとおり。

| ハーネス | 止められる | 止められない |
|---|---|---|
| 自前のループ | `read_file`・`write_file`・`edit_file`・`run_command`（`grep` は鍵のファイルを読まない。`list_dir` は名前だけ） | — |
| Claude Code（フックあり） | `Read`・`Grep`（鍵のファイルか、それを持つフォルダを指すとき）・`Bash`・`PowerShell`・`Write`・`Edit` | `Glob`（名前だけ）。データフォルダより上のフォルダ（ホームなど）を `Grep` で探すとき |
| Codex | 書き込む・ネットにつなぐコマンド、apply_patch | 読むだけのコマンド（`cat ~/.crunch-code/config.json` など）。読み取り専用のサンドボックスの中で、聞かずに動く |
| Gemini CLI・Grok（ACP） | 許可を聞いてくるコマンドと編集 | 聞かずに動く読むツール |

### Claude Code のフック

Claude Code には、Agent SDK と同じやり方で、`initialize` のときに PreToolUse のフックを登録する（`hooks: { PreToolUse: [{ hookCallbackIds: ['crunch-pre'], timeout: 86400, onFailure: 'block' }] }`）。ツールを使う前に `hook_callback` が届く。

- 禁則事項に当たらない: 何も決めずに返す。Claude Code は、必要なら can_use_tool で許可を聞いてくる（BOSS）。
- 当たる: 警告の場面。今回だけ許す → `permissionDecision: 'allow'`、やめる → `'deny'` と禁則事項の文。
- 答えに失敗したとき（時間切れなど）は `onFailure: 'block'` でツールが止まる。
- Claude Code 2.1.318 で確かめた（`initialize` だけを送り、モデルは呼ばない）: 登録を受け付け、答えに `hooks_applied: true`・`hook_on_failure_supported: true` が入る。形の違う登録は `initialize: hooks must map hook events …` で断られる。
- `hooks_applied` が `false` のとき（フックを受け付けない CLI）は、ターンに「許可を聞いてくる操作だけ止められる」と出す。

### ALWAYS の答え

Codex と Gemini CLI・Grok には、ALWAYS で通したときも「今回だけ」（`accept`・`allow_once`）で返す。`acceptForSession`・`allow_always` で返すと、そのハーネスがセッションの間は聞いてこなくなり、禁則事項の当てはめを通らなくなるため。次から先は、Crunch Code の ALWAYS の一覧が決める。

## AI に渡す文

`server/prompt.js` の `prohibitionRules`。全部のハーネスに同じ文を渡す。最後の1行（変更の頼み方）だけが違う。

```
# Rules and prohibitions (Crunch Code, from .crunch-code/ in this repository)
## Rules
- 画面の確認は 3943 番か 3944 番で、一時的なデータフォルダを使う。
## Prohibitions
Never do these. Crunch Code checks commands and file changes against the ones marked [checked] and stops a match until the user decides. The ones marked [instruction] are not checked automatically; follow them anyway.
- [checked] (p-1a2b3c) git add -A を使わない。ファイルを1つずつ指定する
- [instruction] (p-4d5e6f) コミットとプッシュは、頼まれたときだけ
- [checked] Do not edit the prohibitions file .crunch-code/prohibitions.json.
- [checked] Do not edit AGENTS.md or CLAUDE.md.
If a prohibition is in the way, stop and tell the user which one and why. Do not try another way to do the same thing.
To ask for a change to a prohibition, call request_prohibition_change.
```

- 形（`commands`・`paths`）は渡さない。
- `skipGameMaster` の禁則事項は、行の終わりに `[not for GameMaster: it binds every other session]` を付けて渡す（どのセッションにも同じ文）。
- GameMaster は、ユーザーのフォルダの禁則事項を `.crunch-code/prohibitions.json` から自分で読む。GameMaster の規則の文に「`"skipGameMaster": true` の禁則事項は GameMaster には当たらない。ほかのセッションには当たるので、指示に書く」と入れている（`server/gm/prompts.js`）。
- 自前のループ: AGENTS.md と同じく `<system-reminder>` で、中身が変わったときだけ足す（system prompt は変えない）。
- Claude Code・Gemini CLI・Grok: 毎ターンの付け足しの文に入れる。
- Codex: スレッドの最初は `developerInstructions` に入る。途中で変わったら、そのターンの入力の前に足す。

## AI から禁則事項の変更を頼む

- 自前のループ: `request_prohibition_change`（`action`: `add`・`change`・`disable`・`enable`・`remove`、`id`、`text`、`commands`、`paths`、`reads`、`reason`）。`.crunch-code/prohibitions.json` への書き込みとして扱うので、組み込みの禁則事項で警告が出る（差分つき）。今回だけ許す → 保存（そのときのファイルから作り直すので、間に書いたものは消えない）。
- Claude Code・Codex・Gemini CLI・Grok: `.crunch-code/prohibitions.json` をファイルのツールで書き換えるように伝える。組み込みの禁則事項で警告が出る（差分つき）。

## API

| | 中身 |
|---|---|
| `GET /api/sessions/:id/rules` | リポジトリの根元、`rules.md`、禁則事項（組み込みも）、読めないときの知らせ、AI に渡す文、このセッションのハーネスと、できること |
| `PUT /api/sessions/:id/rules` | `rules.md` を書く（`{ text }`） |
| `POST /api/sessions/:id/prohibitions` | 追加（`{ item }`: 文・形・`reads`・`skipGameMaster`・`enabled`・`examples`） |
| `PUT /api/sessions/:id/prohibitions/:pid` | 直す（`{ item, approvalId? }`: 文・形・`reads`・`skipGameMaster`・`enabled`）。組み込みは 403 |
| `DELETE /api/sessions/:id/prohibitions/:pid` | 消す（`?approval=` は `approvalId` と同じ）。組み込みは 403 |
| `PUT /api/sessions/:id/prohibitions/file` | ファイル全体を書く（`{ text, approvalId? }`。警告の「中身を直して入れる」。`approvalId` の操作は通さず、AI に伝える） |
| `POST /api/sessions/:id/prohibitions/test` | 書きかけの禁則事項（`{ item, approvalId? }`）: 待っている操作に当たるか、例が当たるか、同じ意味で当たる形。GameMaster の警告で `skipGameMaster: true` なら「当たらない」 |

- `approvalId`（警告の場面から直すとき）: その警告が出たリポジトリの一覧を書き換える。GameMaster の警告では、GameMaster の作業フォルダではなく、操作したユーザーのフォルダの一覧になる。
| `POST /api/sessions/:id/rules/review` | 候補の確認の答え（`{ gateId, action: 'save' \| 'later', decisions }`）。最初の指示の答え待ちでも、GRIMOIRE で開いたものでも同じ |
| `POST /api/sessions/:id/rules/scan-stop` | 待ち時間の表示の「やめる」。候補を出すことだけを止める |
| `POST /api/sessions/:id/rules/suggest` | GRIMOIRE の「確認」。答えは `{ review }` か `{ outcome }`（`same`・`noModel` など）。リクエストを閉じるとモデルも止まる |
| `GET /api/sessions/:id/rules/backstage` | 禁則事項の候補に、今どのモデルを使うか |
| `GET /api/orchestrator/backstage` | 裏方モデルの設定、「自動」の今の選び先と理由、選べるモデル（GUILD → SETTINGS） |

追加・直す・消すのあとは、そのリポジトリで待っている警告を全部当てはめ直す。

## CLAUDE.md・AGENTS.md からの候補

新しいセッションに最初の指示が届いたら、AI に渡す前に、CLAUDE.md・AGENTS.md から禁則事項の候補を出す。仕組みは `server/rules-suggest.js`、画面は `web/js/rules-review.js`。

### 比べるファイル

- リポジトリの根元から作業フォルダまでの、各フォルダの `CLAUDE.md` と `AGENTS.md`（両方。空のファイルは数えない）。
- 印は sha256。先頭の BOM を外し、CRLF を LF にしてから取る（Windows と Linux で取り出した同じファイルが同じ印になる）。
- CLAUDE.md の `@ファイル`（読み込み）の先、`CLAUDE.local.md`、`.claude/CLAUDE.md` は見ない。

### 候補を出す・出さない

上から順に見て、最初に当てはまった行のとおりにする。比べるのはファイルを読むだけなので、待たせない。

| 状態 | すること |
|---|---|
| 裏方モデルの「禁則事項の候補」が「使わない」 | 何もしない |
| CLAUDE.md も AGENTS.md もない | 何もしない |
| `.crunch-code/prohibitions.json` が読めない | 何もしない。LOG に1行 |
| 今あるファイルが全部、`sources` に同じ印である（消えたファイルは数えない） | 何もしない |
| ファイルの組が、データフォルダの記録（「あとで」「やめる」「新しい候補なし」）と同じ | 何もしない |
| 別のセッションが同じリポジトリで、候補を出している・確認の画面を出している | 何もしない。LOG に1行 |
| 裏方モデルがない | 候補を出さない。LOG に1行 |
| それ以外（一覧がない、ファイルが増えた・変わった） | 候補を出す |

### 流れ

1. タブは WORKING。LOG に待ち時間のカード（読ませているファイルと行数、モデル、秒数、受け取った文字数、「やめる」）。
2. 裏方モデルが、決まった形の JSON で候補を返す（20 件まで）。サーバーが確かめてから出す:
   - コマンドの形は、当てはめで読めないものを外す。形が1つもなければ「指示だけ」。
   - モデルが写した元の文をファイルの中で探して、行番号をサーバーが決める。見つからなければ行番号なし。
   - 当たる例・当たらない例を、本物の当てはめにかける。合わないものに ⚠。
   - 今の一覧・`declined`・組み込みの禁則事項と同じ文のものは出さない。
3. 確認の画面。答えるまでセッションは NEEDS YOU（タブに 📜）。別のセッションのカードでは「開く」だけ。スマホの通知は BOSS と同じ切り替え。
4. 保存してから AI の作業が始まる。入れた禁則事項は、最初のターンから AI に渡る。

候補ごとに選ぶ（最初は全部「入れる」）:

| 選んだもの | 保存されるもの |
|---|---|
| 入れる | 候補のまま。`by: "suggested"`、`source`（ファイル・行・そのときの印）。`examples` は当たる例だけ |
| 直して入れる | 直した中身（編集欄は警告の場面と同じもの）。`by: "suggested"`、`source` は元のまま |
| 入れない | `declined` に残す |

どれを選んでも、`sources` は今回読んだファイルの印で置き換える。書き込みは1回で、書く直前のファイルを読み直して足す。

### 「全部あとで」と「やめる」

- 「全部あとで」: リポジトリのファイルには何も書かない。データフォルダ（`DATA_DIR/backstage/rules-seen.json`）に、ファイルの組の印と候補を残す。CLAUDE.md・AGENTS.md が変わるまで、新しいセッションでは聞かない。
  - 理由: 1日に何本も新しいセッションを作るので、毎回聞くと、そのたびに作業が止まり、裏方モデルも呼ぶ。聞くのは元のファイルが変わったときだけにする。「あとで」はその人の都合で、プロジェクトの決まりではないので、git に入るファイルには書かない。
- 待ち時間の表示の「やめる」も「あとで」と同じに扱う（候補はない）。
- 新しい候補が0件だったときも記録する（同じファイルの間は聞かない）。
- 失敗（答えが決まった形でない、90 秒を超えた、エラー、裏方モデルがない）は記録しない。次の新しいセッションでまた試す。
- GRIMOIRE → RULES に今の状態（未確認の変更あり・変わっていない・あとで など）と「確認」を出す。「確認」は、残した候補があればモデルを呼ばずに確認の画面を開き、なければ裏方モデルを呼ぶ。

## 裏方モデル

小さな仕事に使うモデル。仕事は2つ: 禁則事項の候補（上の章）と、BOSS の1行説明（下の「BOSS の1行説明」）。仕組みは `server/backstage.js`。設定は GUILD → SETTINGS（`DATA_DIR/orchestrator/config.json` の `backstage`）。

```json
"backstage": { "model": "auto", "jobs": { "prohibitions": "same", "bossLine": "same" } }
```

| 欄 | 値 |
|---|---|
| `model` | `auto`（自動、最初の設定）・`off`（使わない）・`<provider>/<model>` |
| `jobs.prohibitions`・`jobs.bossLine` | `same`（上と同じ）・`auto`・`off`・`<provider>/<model>` |

- 「自動」の順番: 自前のループで動く小さいモデル（id か名前に small・mini・nano・lite・flash・haiku・tiny を1語として含む）→ Claude Code の Haiku → Codex の小さいモデル。USAGE で一番使った枠が 90% 以上のもの、上限で止まっているものは飛ばす。偽の AI は選ばない。どれもなければ、裏方の仕事をしない。
- 仕事ごとに使う段: 禁則事項の候補は3段とも。BOSS の1行説明は1段目（API の小さいモデル）だけ。Claude Code・Codex は1回ごとにプログラムを起動するので数秒かかり、BOSS が開いている間に間に合わないため。決めたモデル（`auto` でない）は、どの仕事でもそのまま使う。
- 同じ段に使えるモデルが2つ以上あるときは、速いものを先に選ぶ。
  - 呼び出しのたびにかかった時間を `DATA_DIR/backstage/speed.json` に残す（モデルごとの平均。前の平均を 70%、新しい1回を 30% で混ぜるので、最近の速さに寄っていく）。時間切れは待った時間（上限）で数える。途中で止めた呼び出しは数えない。
  - まだ測っていないモデルは、測るために1回先に使う。そのあとは速い順。
  - GUILD → SETTINGS の選ぶ欄と「自動」の段の行に、平均の時間を出す。
- 決めたモデルは、上限で止まっている間だけ使わない。
- Gemini CLI・Grok（ACP）は選べない（決まった形の JSON で答える仕組みがなく、読むツールを切れない）。
- モデルにはツールを渡さない。作業フォルダは空のフォルダ（`DATA_DIR/backstage/room/`）で、ハーネスがリポジトリの CLAUDE.md・設定を自分で読まない。仕事に要る文はプロンプトに入れる。
  - 自前のループ: もともとツールを渡さない。`response_format: json_object`。
  - Claude Code: `--tools ""`（組み込みのツールを全部切る）、`--strict-mcp-config`、`--no-session-persistence`、`--json-schema`。許可の問い合わせは全部断る。
  - Codex: `thread/start` の `config` で `features.shell_tool`・`features.apps`・`features.web_search_request` を切り、`web_search` を `disabled`、`~/.codex/config.toml` の MCP サーバーとプラグインを全部 `enabled: false`。`ephemeral: true`、読むだけのサンドボックス、`outputSchema`。許可の問い合わせは全部断る。
- 待つのは 90 秒まで。
- 候補を出すモデルには、CLAUDE.md・AGENTS.md の中身が渡る。API のモデルなら、そのモデルの会社のサーバーに届く。確認の画面の上と、GUILD → SETTINGS に書いてある。
- 新しいハーネスは、`CAPS` に `structured: 'schema'` と `backstage: { small: /…/ }` を持てば、「自動」の3段の後ろに入る。

### BOSS の1行説明

コマンドの BOSS が出ると、裏方モデルが「何をするコマンドか、何が変わるか」を1行で書く。仕組みは `server/boss-line.js`。

- BOSS は待たない。BOSS が出たあと、BOSS の画面に「🤖 何をするコマンドかを … が書いています…」と出て、届いたら1行に変わる。届かなかったときは何も出さない。
- コマンドの BOSS だけ（ファイルの書き込みは、どのファイルかが出ているので書かない）。禁則事項の警告にも書かない。
- 別のセッションのカードと BOSS QUEUE にも、届いた1行が出る。
- 同じコマンド（同じ画面の言葉）は、前に書いた1行を使い回す（サーバーが動いている間、新しい 300 件まで）。モデルは呼ばない。
- BOSS に先に答えたときは、呼び出しを止める。待つのは 20 秒まで。
- 言葉は、そのターンを送った画面の言葉（日本語か英語）。
- 送る前に、見て分かる形の鍵・トークンを `[secret]` に置き換える（`sk-…`・`ghp_…`・`Bearer …`・`…KEY=…`・`--password …` など）。形で分からないものは、そのまま送られる。
- イベント: `approval.explain`（`{ id, state: 'pending', model }` → `{ id, state: 'done', text, ms, cached? }` か `{ id, state: 'failed' }`）。待っている承認の一覧（`meta.pendings`）の `explain` にも入る。
