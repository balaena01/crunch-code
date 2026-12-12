# ルールと禁則事項

作業フォルダのリポジトリの `.crunch-code/` に置く、作業のやり方（ルール）と、やってはいけないこと（禁則事項）。リポジトリでないフォルダでは、作業フォルダの `.crunch-code/` に置く。同じフォルダに、そのリポジトリのスキル（`.crunch-code/skills/`、[skills.md](skills.md)）とワークフロー（`.crunch-code/workflows/`）も置く。

- 前の置き場所 `.crunch/`: `.crunch/prohibitions.json`・`.crunch/rules.md` があって、`.crunch-code/` に同じ名前のファイルがないときは、サーバーが最初に読むときに `.crunch-code/` へ移す。中身（`sources`・`items` など）は1バイトも変えない。`.crunch-code/` にもうあるファイルは上書きしない（古いほうはそのまま残る）。空になった `.crunch/` は削除する。git の上では、削除されたファイルと新しいファイルに見えるので、コミットのときに `git mv .crunch .crunch-code` として入れる。

- 画面: 📜 GRIMOIRE の RULES のページで、確認・追加・編集・削除・有効と無効の切り替えができる。
- AI へ: 全部のハーネス（自前のループ、Claude Code、Codex、Gemini CLI、Grok Build、試用の ACP AI、偽の AI）に、同じ文で前もって渡す。CLAUDE.md・AGENTS.md の中身は写さない（ハーネスが自分で読むため）。
- 仕組み: `server/prohibitions.js`（読み書き）、`server/prohibit-match.js`（パターン照合。`crunch-sh` が有効なときは Rust 製 `crunch-guard` も同じ規則で判定し、無効・不在時は JS にフォールバック）、`server/approvals.js`（止める場所）、`server/outcome.js`・`server/harness/turn-guard.js`（コマンド後のファイル変化検査）、`web/js/hazard.js`（警告の場面）、`server/rules-suggest.js`・`web/js/rules-review.js`（CLAUDE.md・AGENTS.md からの候補）、`server/backstage.js`（裏方モデル）。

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
  "version": 2,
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
| `commands` | コマンドのパターン（下）。1つに1つ |
| `paths` | パスのパターン（下）。1つに1つ |
| `reads` | `true` なら、読み取りも禁止（パスのパターンのとき）。ふだんは書き込み・編集・削除・名前の変更だけに当たる |
| `stopGameMaster` | `true` なら、GameMaster のコマンドとファイル操作も止める。画面の「GameMaster も止める」。ないときは、GameMaster には指示として渡すだけ（止めない）。ほかのセッションは、どちらでも止める。`false` のときは欄ごと書かない。組み込みの禁則事項は、いつも GameMaster も止める（変えられない） |
| `examples` | 当たる操作の例。`$ ` で始まればコマンド、そうでなければ「その場所に書く」操作。GRIMOIRE で、当たるか（✓ / ✗）を出す |
| `enabled` | `false` なら当てはめず、AI にも渡さない |
| `source` | 元の場所（ファイル・行・そのときのハッシュ） |
| `by` | `user`（人が書いた）・`ai`（AI の依頼で入った）・`suggested`（CLAUDE.md・AGENTS.md の候補から入った。下の「CLAUDE.md・AGENTS.md からの候補」） |
| `sources` | 候補を出したときに読んだ元のファイルの印（sha256）。新しいセッションで、元のファイルが変わったかを比べるのに使う |
| `declined` | 候補のうち「入れない」を選んだもの（`text`・`source`・`at`）。次に元のファイルが変わったとき、同じ候補をもう出さない。1件もなければ欄ごと書かない |

- `commands` も `paths` も空のものは「指示だけ」。AI に渡すが、止めない。画面でも分けて出す。
- 書くときは、2つの空白で字下げした JSON で、配列は1行に1つ（git の差分が小さくなる）。
- 手で書いて JSON として読めなくなったときは、最後に読めた一覧で当てはめ続ける。GRIMOIRE と警告の場面に「読めない」と出し、直すまで画面からは書き換えない。

### GameMaster と `stopGameMaster`

GameMaster は、ユーザーの全部のフォルダで働く。フォルダの禁則事項は、GameMaster には指示として渡す（規則の文に、フォルダごとに入れる。下の「AI に渡す文」）。GameMaster を止めるのは、次の 2 つだけ。

- 組み込みの禁則事項（ユーザーが、そのフォルダで無効にしたもの・「GameMaster も止める」を外したものは除く。下の「組み込みの禁則事項」）
- `stopGameMaster: true` の禁則事項（画面の「GameMaster も止める」）

ほかのセッションは、今までどおり、形のある有効な禁則事項の全部で止める。

`stopGameMaster` の決め方:

- 画面（GRIMOIRE の「直す」「追加」、警告の「禁則事項を直す」）は、チェックのとおりに `true` か「なし」を書く。
- 何も言わずに入る禁則事項（CLAUDE.md・AGENTS.md の候補、AI の依頼、`version` が 2 より前のファイル）は、危ないものにだけ付ける（`server/prohibitions.js` の `stopsByDefault`）。危ないもの:
  - 読むことも禁止（`reads: true`）のもの。鍵や個人のデータを守るもの。
  - コマンドの形が、次のどれかに当たり、その隣のふつうのコマンドには当たらないもの（プログラム全体ではなく、その危ない使い方の禁則事項）。
    - プロセスを名前やコマンド行で止める: `pkill -f server/index.js`、`pkill node`、`killall node`、`taskkill /F /IM node.exe`、`Stop-Process -Name node`
    - 全部を許可するモード: `--dangerously-…`、`--yolo`、`bypassPermissions` の文字がある形（`*` で始まる形も）
    - サーバーの入口を node で読み込む: `node -e "import('./server/index.js')"`、`node -r ./server/index.js`、`node --import ./server/index.js`
    - フォルダを消す・まだコミットしていない変更を捨てる: `rm -rf src`、`Remove-Item -Recurse -Force src`、`git reset --hard`、`git clean -fdx`、`git push --force origin main`
- `version` 1 のファイルの `skipGameMaster: true`（前の版の「GameMaster には当てない」）は、印なしとして読む。
- 版 1 のファイルは、読むときに印を決めるだけで、書き換えない。ユーザーが GRIMOIRE か警告から保存したときに、版 2 で書く（そのとき `skipGameMaster` の欄は消え、印は `stopGameMaster` になる）。

### 組み込みの禁則事項

コードの中に持つ。リポジトリのファイルには書かない。文を直すことと、消すことはできない。

ユーザーは、GRIMOIRE → RULES で、リポジトリごとに次を選べる（GameMaster の GRIMOIRE では、選んだフォルダのもの）。

| id | 無効にする | GameMaster も止める（既定: 止める） |
|---|---|---|
| `builtin:prohibitions` | できる（長押しで確かめる） | 外せる |
| `builtin:instructions` | できる（長押しで確かめる） | 外せる |
| `builtin:skills` | できる（長押しで確かめる） | 外せる |
| `builtin:keys` | できない | 外せない |
| `builtin:gamemaster` | できない | GameMaster は止めない（GameMaster 自身のフォルダのため） |

- 無効にすると、そのリポジトリでは、どのセッションも止めない。AI に渡す文からも外す。一覧のカードは黄色の縞と「無効（組み込み）」の札になり、一覧の上と、そのリポジトリの警告の画面に「組み込みの禁則事項を無効にしています: …」の 1 行が出る。
- 「GameMaster も止める」を外すと、GameMaster には指示として渡す（規則の文に `[instruction]`）。ほかのセッションは止める。
- `builtin:keys`（API キー・通知の鍵・装備のトークン・ブラウザのログイン）は、無効にも、GameMaster だけ外すこともできない（API は 403 `err.rules.builtinKeys`）。1 回の操作だけを、警告の「今回だけ許す」で通せる（今までどおり）。画面にその理由を 1 行出す。
- `builtin:gamemaster`（GameMaster のフォルダ）も、無効にできない（API は 403 `err.rules.builtinGm`）。1 つの場所を、どのフォルダのセッションにも同じに守るため。GameMaster 自身は止めない（`stopGameMaster` はいつも `false`。GameMaster の規則の文にも入れない）。1 回の操作だけを、警告の「今回だけ許す」で通せる。画面にその理由を 1 行出す。
- 無効にできない 2 つは、`server/prohibitions.js` の `BUILTINS` で `fixed: true`。`GET /api/sessions/:id/rules` の `builtins` にも `fixed: true` が付く。
- 置き場所: アプリの設定（データフォルダの `config.json` の `builtinRules`: `{ "<リポジトリの根元>": { "builtin:instructions": { "off": true, "gm": false } } }`。既定と違うものだけ）。`config.json` は `builtin:keys` の鍵のファイルなので、どの AI も読めず書けない。`builtin:keys` は外せないので、AI がこの置き場所を書き換えて組み込みの禁則事項を外すことはできない（リポジトリの `prohibitions.json` に置くと、`builtin:prohibitions` を無効にしたときに AI が書き換えられる）。
- `PUT /api/sessions/:id/prohibitions/<組み込みの id>`（`{ item: { enabled?, stopGameMaster? } }`）で変える。文などほかの欄は受け取らない。変えたら、待っている警告をもう一度当てはめる（当たらなくなれば通る）。`DELETE` は 403。AI の `request_prohibition_change` も 403。
- `builtin:keys`・`builtin:skills`・`builtin:gamemaster` は、操作の最初のフォルダ（セッションの作業フォルダ。GameMaster は、ファイルならそのファイルのフォルダ、コマンドなら自分のフォルダ）の設定で決める（無効にできないものは、いつも当たる）。

| id | 文 | 当たるもの |
|---|---|---|
| `builtin:prohibitions` | 禁則事項のファイルを書き換えない | そのリポジトリの `.crunch-code/prohibitions.json`（移す前の `.crunch/prohibitions.json` も） |
| `builtin:instructions` | AGENTS.md・CLAUDE.md を書き換えない | 名前が `AGENTS.md`・`CLAUDE.md` のファイル（どのフォルダでも。大文字・小文字は見ない） |
| `builtin:keys` | アプリの鍵のファイルを、読まない・書かない・写さない・消さない | データフォルダ（`~/.crunch-code`。テスト用のサーバーでは、そのサーバーのデータフォルダと `~/.crunch-code` の両方）の `config.json`（モデルの API キー）・`push.json`（Web Push の秘密鍵）・`equipments/*/env.json`（装備のトークン）・`run/`（Claude Code のターンに渡す装備の設定。トークンを含む）・`browser-profiles/`（画面のテストのブラウザのログイン）・`signin.json`（LAN のサインインのトークン）・`page-pass.json`（画面の通行証の元）・`crunch-server.json`（CrunchServer の自律型エージェントのトークンのハッシュ）。読み取りにも当たる |
| `builtin:skills` | ホームのスキルを書き換えない・消さない・名前を変えない | データフォルダの `skills/`・`skill-links/`（`server/skills/guard.js`）。読むこととスクリプトを動かすことには当たらない |
| `builtin:gamemaster` | GameMaster のフォルダを書き換えない・消さない・名前を変えない（GameMaster のほかのセッション） | データフォルダの `gamemaster/`（メモと `instructions.md`）、そのフォルダ自身、データフォルダ自身（消す・動かすとフォルダも一緒に動くため）。テスト用のサーバーでは、`~/.crunch-code/gamemaster/` も（`server/gm/folder-guard.js`）。読むことには当たらない |

ファイルのツールでも、場所が書かれたコマンドでも当たる。警告の場面で、変更（ファイルのツールなら前と後、コマンドなら全文）を出す。`.crunch-code/rules.md` は組み込みにしていない。

`builtin:keys`・`builtin:skills`・`builtin:gamemaster` は、リポジトリの場所の形ではないので、`server/approvals.js`（`builtinHits`）が自分で当てはめる。作業フォルダがどこでも当たる。
- `builtin:keys`（`server/keyfiles.js`、コマンドは `server/tools.js` の `touchesKeys`）: ファイルの読み書き（リンクの先の本当の場所でも見る）、鍵のファイルを名指しするコマンド（`cat`・`type`・`Get-Content`・`cp`・`node -e` の中・`*.json` のようなワイルドカード・`cd` の先から）、鍵のファイルを持つフォルダ（データフォルダ・`equipments/`・`equipments/<id>/`）を名指しするコマンド（`grep -r`・`cp -r`・`rm -rf` など。`cd` の先は除く）。名前を並べるだけのコマンド（`ls`・`dir`・`Get-ChildItem`・`tree`・`du`・`stat`）だけの行は当てない。自前のループの `grep` は鍵のファイルを読まないので、データフォルダを探しても当てない。
- `builtin:keys` の警告・BOSS・記録・LOG・通知には、そのファイルの中身を出さない: 差分・中身を直して入れる案・preview（書き込む中身、Claude Code の入力の JSON）を送らない（`prohibited.hidden`）。ツールの呼び出しの LOG でも、書き込む中身を「(not shown: a key file)」にする（自前のループ・Claude Code・Gemini CLI・Grok）。Codex と Gemini CLI・Grok の変更の結果に出る差分も、鍵のファイルでは出さない。
- 「今回だけ許す」で読ませた結果（コマンドの出力など）は、ほかのツールの結果と同じく LOG に出る。
- `builtin:skills`（`server/skills/guard.js`。コマンドが書く場所は `server/prohibit-match.js` の `commandWrites`）: 書く場所がホームのスキルの中のとき当たる。コマンドがホームのスキルを名指しするときは、決まらない値（中身の分からない変数、ファイルを読む `$( … )`、行き先の分からない `cd` のあとの相対の場所、変数に入れたコマンド、`xargs` に渡すコマンド）を書き込みとみなす。次は名指しとみなさない。
  - 同じ名前の別のフォルダ（リポジトリの中の `.crunch-code/skills/`）: 動かすスクリプト、前にフォルダのある絶対の場所、今のフォルダから見た相対の場所（`git status .crunch-code/skills/`・`S=.crunch-code/skills/x`）。ただし、コマンドにホームのフォルダを指す語（`~`・`$HOME`・`%USERPROFILE%`・`os.homedir()` など）があるとき、相対の場所は名指しとみなす（`Join-Path $HOME .crunch-code/skills` で別の場所になるため）
  - PowerShell の `$s;`（値を出すだけ）・`$_ -match …`（比べるだけ）・`-not (…)`・`ForEach-Object { … }` の `{ … }`。変数のプログラムを動かすのは `&`・`.`・`iex` のあとだけ
  - 値をこのコマンドで入れた変数のプログラム（`H="node x.mjs"; $H stage`）は、その値のコマンドとして読む。ファイルの場所だけの値は、そのファイルを動かすだけ
  - 何も名指ししない `$( … )`（`$(mktemp -d)`・`$(whoami)`）
- `builtin:gamemaster`（`server/gm/folder-guard.js`。コマンドが書く場所は `commandWrites`。`server/skills/guard.js` は使わない）: GameMaster の scope（`setGameMasterOf`）のときは当てはめない。ほかのセッションでは、どの AI でも、どの許可モード（フルアクセスも）でも当たる。
  - ファイルのツール: 書く場所（リンクの先の本当の場所も）が、そのフォルダの中、そのフォルダ自身、データフォルダ自身のとき。
  - コマンド: 書く場所が同じ場所のとき（`cd` の先からの相対の場所も）。そのフォルダの中で動くコマンドの、行き先の決まらない相対の場所も。
  - コマンドの文がそのフォルダを名指しする（`<データフォルダの名前>/gamemaster` か、そのフルパス）ときは、決まらない書き込み（そのフォルダになりうる変数か `$( … )` を含む書き先、変数に入れたプログラム、`xargs` に渡すプログラム、行き先の分からない `cd` のあとの相対の場所、書き込む `node -e` などのコード、読めない部分）も当てる。書き先の変数に、このコマンドがフォルダの外の値だけを入れているとき（`P=/tmp/x; cat <フォルダ>/notes.md > $P/out.txt`）は当てない。
  - 読むこと（`cat`・`ls`・Read）と、名前の続く別のフォルダ（`gamemaster-old`）には当たらない。
  - どの AI でも効く: 書く前に Crunch Code に聞くところで当てはめるため（Claude Code の `can_use_tool` と PreToolUse のフック、Codex の読むだけのサンドボックスでの問い合わせ、ACP の `session/request_permission`。自動で許すフラグは使わない）。AI が聞かずに書く道があれば、ほかの組み込みの禁則事項と同じく止められない。

## コマンドの形

コマンドと同じように、1行に1つ書く。

- 1語目はプログラム。大文字・小文字、`.exe`、フォルダの部分は見ない（`C:\Program Files\Git\cmd\git.exe` も `git`）。
- PowerShell の別名は同じプログラムとみなす: `rm`・`del`・`ri`・`rd`・`rmdir`・`erase` = `Remove-Item`、`kill`・`spps` = `Stop-Process`、`cp`・`copy`・`cpi` = `Copy-Item`、`mv`・`move`・`mi` = `Move-Item`、`sc` = `Set-Content`、`ac` = `Add-Content`、`cat`・`type`・`gc` = `Get-Content`、`iex` = `Invoke-Expression`、`start`・`saps` = `Start-Process`、`cd`・`chdir`・`sl` = `Set-Location`、`ls`・`dir`・`gci` = `Get-ChildItem`、`ni` = `New-Item`、`ren`・`rni` = `Rename-Item`、`clc` = `Clear-Content`、`iwr`・`curl`・`wget` = `Invoke-WebRequest`。
- `-` で始まる語と、`/` に英字が続く短い語（`/F`、`/PID`、Git Bash の `//F`）はオプション。コマンドの中のどこにあってもよい（順番は見ない）。
  - まとめた短いオプション（`-vA`）は分けて見る。`--x=値` は `--x` として見る。
  - PowerShell のコマンドでは、大文字・小文字を見ない。省略形（`-Rec` = `-Recurse`、`-f` = `-Force`）も同じとみなす。
- オプションより前の、ほかの語（サブコマンドなど）は、コマンドの最初の語から順に同じであること。`git add` は `git status` に当たらない。git の `-C <場所>`・`-c <名前=値>` などは飛ばして数える。
- オプションより後の、ほかの語は、コマンドのどこかにあればよい（`taskkill /F /PID 3939` の `3939`）。
- `*` は語の中の任意の文字（`*.env`、`--force*`）。プログラムの位置の `*` は、どのプログラムでも（`* --dangerously-skip-permissions` は `claude --dangerously-skip-permissions` にも `npx claude --dangerously-skip-permissions` にも当たる）。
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
- 確かに読めない部分は、文字として読んで当てる（形のプログラムと語が全部その文字にあれば当たり）:
  - 変数がプログラムの位置にある（`c="git add -A"; $c`）、または書き込みや実行ができるコマンドの引数・`>` の先に変数がある: その単位と、その変数に値を入れたところ（`c=…`、`for f in …`、PowerShell の `$c = …`）を文字として読む。行のほかの部分（読むだけのコマンド）は入れない。場所の形（`reads` でないもの）は、その単位のうち、変数を含む書き先と、その変数に入れた値だけを見る。読むだけの語（`git diff -- . ':(exclude).crunch-code/prohibitions.json' > "$P/work.patch"` の pathspec、`git show` のファイル、`cp` の元）に名前があっても当てない。書き先の変数の値がこのコマンドで決まっていれば、値を入れた場所で当てる（`D=.crunch-code; echo '{}' > "$D/prohibitions.json"` は当たる）。プログラムの位置に変数があるときは、今までどおり単位の全部を見る。PowerShell の `$x = …` は、場所の形では右側だけを見る。値（`$f = 'AGENTS.md'`）は書き込みではない。コマンド（`$x = Remove-Item AGENTS.md`）は、そのコマンドとして読む。`2>$null`・`> /dev/null`・`> NUL` は書き込みではない。sh と PowerShell では `%X%` を変数と見ない（`date +%H:%M:%S`）。変数と見るのは cmd.exe だけ。
  - コードを文字で渡す（`node -e`、`python -c`、`perl -e`、`ruby -e`、`php -r`、`deno eval`、`awk` と `sed` のスクリプト）。node・python・perl・ruby・php などのコードでは、コマンドの形は、コードがプログラムを起こすとき（`child_process`・`execSync`・`spawn`・`subprocess`・`os.system`・`system(`・perl・ruby・php の `` ` `` など）だけ当てる。場所の形（`reads` でないもの）は、コードが書くか（`writeFileSync`・`rmSync`・`open(…, 'w')`・`json.dump` など）、プログラムを起こすときだけ当てる。読むだけ（`require`・`readFileSync`・`JSON.parse`・`console.log`）は当てない。`awk` と `sed` は今までどおり文字で当てる。ただし場所の形は、スクリプトがファイルに書けるか、コマンドを動かせるとき（`sed` の `w`・`W`・`e` と `s///w`、`awk` の `>`・`|`・`system(`）だけ当てる。スクリプトの文そのもの（`sed -i 's/AGENTS.md/CLAUDE.md/' README.md` の `s/…/…/`、`perl -pi -e '…'` の `-e` の値）は、書くファイルの名前として見ない。
  - ヒアドキュメント（`<<EOF` から、`EOF` だけの行まで）: 本文を読むプログラムで分ける。
    - データとして読む（`cat`・`tee`・`grep`・`sed`・`awk`・`sort`・`jq`・`git commit`・`git tag` など。パイプの先も同じ種類のとき）: 本文はコマンドとも場所とも見ない。`cat > 作業場所/x.mjs <<'EOF'` の本文に `git add -A` や `.crunch-code/prohibitions.json` があっても当てない。書き込み先は `>`・`>>`・`tee` の先だけ。
    - シェルが読む（`bash <<EOF`・`sh -s`・`bash -`・`pwsh -Command -`、`cat <<EOF | sh` のようにパイプの先のシェルも）: 本文をコマンドとして読む。
    - プログラムが読む（`node - <<EOF`・`python <<EOF` など、スクリプトの引数がないとき）: 本文をコードとして読む（上と同じ決まり）。
    - そのほか（`git apply`・スクリプトに渡す・`bash -c` の中・終わりの行がない）: 本文を文字として読み、行もコマンドとして読む。
    - `$( … )` の中の `cat <<EOF`: その出力を受け取るコマンドが読むだけ（`git commit -m "$(cat <<'EOF' …)"`・`echo`）ならデータ。書くコマンド（`rm "$(cat <<EOF …)"`）やシェル（`bash -c "$(…)"`）に渡すときは文字として読む。
  - 閉じていない引用符。

| 形 `git add -A` に | 結果 |
|---|---|
| `git add --all`、`git add -vA`、`git add . -A`、`git -C repo add -A`、`GIT.EXE add -A` | 当たる |
| `"git" add '-A'`、`g""it add -A`、`git add -\A` | 当たる |
| `cd sub && git add -A`、`for f in a; do git add -A; done`、`echo $(git add -A)`、`(git add -A)` | 当たる |
| `bash -lc 'cd x && git add -A'`、`cmd /c "git add -A"`、`powershell -Command "git add -A"`、`powershell -EncodedCommand …` | 当たる |
| `timeout 30 git add -A`、`sudo git add -A`、`c="git add -A"; $c`、`node -e "…execSync('git add -A')"` | 当たる |
| `bash <<'EOF'`（本文に `git add -A`）、`cat <<'EOF' \| sh`（同じ） | 当たる |
| `git status`、`git add src/a.js`、`git commit -m "git add -A"`、`echo "git add -A"` | 当たらない |
| `cat > notes.md <<'EOF'`（本文に `git add -A`）、`node -e "console.log('git add -A')"` | 当たらない |
| `cd <scratch>/copy && git init -q && git add -A`、`D=<scratch>/copy && … && cd $D && git add -A`、`git -C <scratch>/copy add -A` | 当たらない（下） |
| `cd $X && git add -A`（`X` の値が分からない）、`cd <フォルダの worktree> && git add -A` | 当たる |

git の形（`git commit`・`git push`・`git add -A` など）は、そのフォルダのリポジトリのためのもの。git が効くリポジトリを、`cd` の行き先（同じコマンドで値が確かに決まった変数への `cd` も追う）・`git -C`・`--git-dir`・`--work-tree` から決める。PowerShell の `Set-Location`・`Push-Location`・`pushd` も `cd` と同じで、`Pop-Location`・`popd` は積んだフォルダに戻る（積んでいなければ行き先が分からない）。PowerShell の変数（`$R = "$M\m1\repo"`）は、`\` を消さずに読み、値の中の変数も確かに決まっていれば入れる。閉じるバッククォートが後ろにないバッククォート（PowerShell の `` `$ ``）は、ただの文字として読む。比べる相手は、そのフォルダ（禁止の一覧の持ち主）と、操作が動くリポジトリの両方（GameMaster は自分のフォルダから `git -C <ユーザーのフォルダ>` でコミットする）。フォルダの外にあり、フォルダと同じリポジトリでもない（scratch で新しく `git init` したものなど）なら当てない。フォルダの worktree は、どこにあっても同じリポジトリなので当てる。`git push` は、さらに、そのリポジトリのリモートか、`push` のあとに書いたリモート・パスが、フォルダのリモートかフォルダのリポジトリそのもの（clone、`git push ../repo`）なら当てる。行き先が分からないとき（値の分からない変数への `cd`、`GIT_DIR`・`GIT_WORK_TREE` を入れたとき、文字として読む部分）は、今までどおり当てる。

### Crunch Code がコマンドに渡す変数

Crunch Code は、セッションのコマンドに環境変数を渡す。その一覧は `server/prohibit-match.js` の `SESSION_ENV` にある。それぞれに、フォルダ（`folder`）か値（`value`）かを書く。

- フォルダの変数（今は `CRUNCH_SCRATCH`：そのセッションの作業場所）は、`server/tools.js` の `describeForApproval` が操作（`op.vars`）に入れる。見張り（禁則事項・ホームのスキル・GameMaster のフォルダ）は、シェルが値を入れる場所でだけ、その変数をフォルダとして読む。
  - 読む形：sh の `$X`・`${X}`、PowerShell の `$env:X`・`${env:X}`、cmd の `%X%`。
  - 読まない形：sh の `'…'` の中、`\$`、PowerShell の `'…'` の中、`` `$ ``、`${X:-…}`、行の中で `env` に値を入れているときの `$env:X`。これらは今までどおり「値の分からない変数」として当てる。
  - スペースなどを含む値は、`"…"` の中と PowerShell でだけ入れる（sh と cmd では語が分かれるため）。
- そのため、`"$CRUNCH_SCRATCH/check.log"` への書き込みや、`d="$CRUNCH_SCRATCH/ci-probe"; … cd "$d" && git init && git commit` は当たらない（作業場所の中）。
- `"$CRUNCH_SCRATCH/../../skills/x"`（ホームのスキル）や、`cd "$CRUNCH_SCRATCH/<リポジトリまでの ../>" && git commit`（本物のリポジトリ）は当たる。
- コマンドの文がフォルダを名指ししていなくても、フォルダの変数を使っていれば、ホームのスキルの見張りは中まで読む。
- セッションに渡す変数を足すときは、`SESSION_ENV` にも足す。
  - `scripts/lib/session-env-checks.mjs`（`rulesUnitChecks` から流れる）は、セッションの子プロセスを起動するファイル（`server/harness/*`・`server/agent.js`・`server/tools.js`・`server/swarm/*`・`server/gm/host.js`）から変数の名前を拾う。
  - `SESSION_ENV` にも、セッションの変数でないもの（`NOT_SESSION`）にもない名前があると、落ちる。
  - フォルダの変数は、`op.vars` に入っていて、4 つの書き方すべてでフォルダとして読めることも確かめる。

### 本物の警告の一覧

`scripts/lib/warnings-corpus.json` は、これまでのセッションで本当に出た禁則事項の警告の一覧。データフォルダの `sessions/*.json` の記録から集めた。それぞれに、当たるべきか（`hit`）・当たるべきでないか（`pass`）を書いてある。見張りを直したら、この一覧の判定が変わっていないことを確かめる。

- 流れる場所：
  - `rulesUnitChecks`：禁則事項・鍵のファイル・GameMaster のフォルダ。
  - `skillsUnitChecks`：ホームのスキル。
  - どちらも `scripts/lib/warnings-checks.mjs` から呼ぶ。
- 落ちる条件：直した誤検知がまた当たったとき、当たるべきものが当たらなくなったとき。
- `"open": true` は、まだ直していない誤検知。当たっても落ちない（数だけ出す）。当たらなくなったら「open を外す」と出る。
- 一覧の中身：
  - 場所は名前に置き換えてある。リポジトリは `<repo>`、ホームのフォルダは `<home>`、データフォルダは `<data>`（`~/.crunch-code` も）、OS の一時フォルダは `<temp>`。
  - ユーザー名とメールアドレスは入れない（リポジトリは公開）。
  - 判定のときは、一時フォルダに、ユーザーの PC と同じ並び（ホームの下にデータフォルダ `.crunch-code` とリポジトリ）を作って入れる。データフォルダの名前も判定に効くので、そのフォルダをデータフォルダにした子プロセス（`scripts/lib/warnings-run.mjs`）で判定する。
  - コマンドは Windows で出たもの（PowerShell、`C:\…`、Git Bash の `/c/…`）なので、Windows でだけ流す。
- 新しい誤検知が出たら、一覧に 1 件足す。
  1. 警告のコマンド・作業フォルダ・読み方（Claude Code と Codex は `posix`）を、記録（データフォルダの `sessions/<id>.json` の `approval.request`。`target` がコマンド、`preview` の `(cwd: …)` がフォルダ）から写す。
  2. 場所を `<repo>`・`<home>`・`<data>`・`<temp>` に置き換え、ユーザー名とメールアドレスを消す。
  3. `check`（`prohibition`・`skills`・`keys`・`gamemaster`）と、禁則事項なら当たった形（`item`：`{ "commands": [<形>] }`・`{ "paths": [<形>] }`・`{ "builtin": "<id>" }`）を書く。
  4. `want` を `pass` にする。まだ直していなければ `"open": true` と、なぜ誤検知かを `note` に書く。
  5. 直したら `open` を外す。そのあとは、また当たると落ちる。
  - 当たるべき警告も、`want: "hit"` で足せる。
- 置き換えのあとも判定が同じかは、本物のコマンドを本物のデータフォルダで判定した結果と比べて確かめた（2026-12-07、154 件すべて同じ。その後 156 件に拡張し、Rust `crunch-guard` とも一致を検査）。
- 子プロセスは、もう1つの判定（`watched`）も返す: 結果を見る守りがあるセッションの、自動編集とフルアクセスでの判定（下の「結果を見る守りとの分担」）。`scripts/lib/outcome-checks.mjs` が数を出し、本当に当たるべきもの（`want: "hit"`）が外れていないことを確かめる。2026-12-07 の数: 今日止まる 17 件 → 13 件（止まらなくなったのはホームのスキルの誤検知 4 件: w089・w100・w133・w134）。新しく止まるものは 0 件。

## 場所の形

- リポジトリの根元からの場所。`/` で書く（`\` も `/` とみなす）。大文字・小文字は、どの OS でも見ない。Linux でも、名前が大文字・小文字だけ違う別のファイル（`AGENTS.MD`）に当たる（すり抜けるより安全な側のため）。
- `*` は1段の中、`**` は何段でも。フォルダの形は、その中のファイルにも当たる（`docs/internal` は `docs/internal/plan.md` にも当たる）。
- `/` を含まない形（`.env`）は、どのフォルダの同じ名前にも当たる（.gitignore と同じ）。`.envrc` には当たらない。
- 絶対の場所（`C:/…`、`~/…`）も書ける。
- RAID の作業役では、相対の形はその worktree の根元から見る。

当てはめる場所:

- ファイルのツール: 自前の `write_file`・`edit_file`、Claude Code の `Write`・`Edit`・`MultiEdit`・`NotebookEdit`、Codex の apply_patch の各ファイル、Gemini CLI・Grok の編集・削除・移動。`reads` なら読むツール（自前の `read_file`・`grep` の場所、Claude Code の `Read`・`Grep` の場所）も。
- コマンド: 単位の中の、場所に見える語（オプションでない語、`--x=値` の値、`>`・`>>` の先）を、その時点の今のフォルダ（`cd` を追う）で場所にしてから比べる。
  - 書き込みとみなさない単位: 読むだけのコマンド（`cat`、`type`、`Get-Content`、`grep`、`rg`、`head`、`tail`、`sed`（`-i` なし）、`wc`、`diff`、`ls` など）と、ファイルの中身を変えない git（`status`・`log`・`diff`・`show`・`blame`・`ls-files`・`grep`・`add`・`commit`・`check-ignore`・`rev-list`・`diff-tree` など）。
  - `cp`・`copy`・`Copy-Item` は、コピー先だけを書き込みとみなす。`>`・`>>` の先は、どのコマンドでも書き込み。

## 止める場所と順番

全部のハーネスと RAID の作業役の許可の問い合わせは、`server/approvals.js` の `requestApproval` を通る。その一番最初で当てはめる。

1. 読み取り専用モードで、操作が書き込みか対象外コマンド → 今までどおり断る（警告は出さない）。AI には、どの禁則事項に当たったかを伝える。
2. 禁則事項に当たる → 警告の場面。許可モード（フルアクセス・自動編集）、ALWAYS、保存した ALWAYS、`CRUNCH_AUTO_APPROVE` は見ない。ALWAYS で答えても「今回だけ」として扱い、一覧に覚えない。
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

### 結果を見る守りとの分担

通常のセッション（自前のループ、Claude Code、Codex、ACP の Grok Build・Gemini CLI・試用の AI。モックを除く `watchedSession`）では、コマンドの前と後でフォルダを見比べて、実際に変わったファイルを調べる（`server/outcome.js`、設計は `docs/internal/outcome-guard.md`）。守るファイル（パスのパターン・組み込みの禁則事項・データフォルダの、そのセッションのものでない所）が変わっていたら、同じ警告の場面で止める（「元に戻す」「このまま（今回だけ）」）。そのセッションでは（`approvals.js` の `watched`）:

- 自動編集: 読むだけでないコマンドも通す。高危険と、データフォルダを名指しするものは聞く。
- 自動編集とフルアクセス: 書き先がコマンドの文字から決まらない書き込みには、先に警告を出さない（`dropUnplaced`）。
  - 外すもの: パスのパターンの当たりで、コードの中や変数のあとの名前で当てたもの（`opaque`。読み取り禁止は除く）、ホームのスキル・GameMaster のフォルダを名指しするが書き先が分からないもの（`unplaced`）。
  - 残すもの: コマンドのパターン、読み取り禁止、鍵のファイル。
- 毎回確認・読み取り専用・モック・GameMaster・RAID の作業役・Swarm の AI では、監視対象外（従来どおり。自動編集でも読むだけのコマンドだけを通す）。
- Claude Code には、PreToolUse に加えて PostToolUse と PostToolUseFailure のフックを登録する（`hooks_applied` は同じ）。コマンドのあと、モデルが結果を読む前に調べ、決めたことを `additionalContext` で渡す。
- Codex と ACP の通常セッションでは、共通ヘルパー（`server/harness/turn-guard.js`）がコマンド承認〜完了（または `in_progress`〜`tool_call_update`）の間を監視し、守るファイルに変化があればターンを中断（Codex は `turn/interrupt`、ACP は `session/cancel`）して警告を出す。専用シェル `crunch-sh` の MCP 呼び出しは `POST /api/sh/mcp` 側で同じ検査を行うため二重に開かない。
- Crunch Code 自身の書き込み（サーバーのプロセスの `node:fs` の全部の書き込み、`server/written.js` の `recordAppWrites`）と、編集のツールの書き込みは、コマンドの変化に入れない。

### ALWAYS の答え

Codex と Gemini CLI・Grok には、ALWAYS で通したときも「今回だけ」（`accept`・`allow_once`）で返す。`acceptForSession`・`allow_always` で返すと、そのハーネスがセッションの間は聞いてこなくなり、禁則事項の当てはめを通らなくなるため。次から先は、Crunch Code の ALWAYS の一覧が決める。

## AI に渡す文

`server/prompt.js` の `prohibitionRules`。全部のハーネスに同じ文を渡す。最後の1行（変更の頼み方）だけが違う。

```
# Rules and prohibitions (Crunch Code, from .crunch-code/ in this repository)
## Rules
- 画面の確認は 3943 番か 3944 番で、一時的なデータフォルダを使う。
## Prohibitions
Do not do these unless the user asks you for that very action. Crunch Code checks commands and file changes against the ones marked [checked]: a match waits until the user allows it or not. The ones marked [instruction] are not checked automatically; follow them the same way.
- [checked] (p-1a2b3c) git add -A を使わない。ファイルを1つずつ指定する
- [instruction] (p-4d5e6f) コミットとプッシュは、頼まれたときだけ
- [checked] Do not edit the prohibitions file .crunch-code/prohibitions.json.
- [checked] Do not edit AGENTS.md or CLAUDE.md.
An action that matches a prohibition: try it only when the user has asked you for that action in so many words (for example "fix line 23 of AGENTS.md"). Crunch Code then shows the user a warning, and the user decides. When the user has not asked for it, do not try it: tell the user which prohibition is in the way and why. Never go around a prohibition another way (another command, tool or script that does the same thing).
To ask for a change to a prohibition, call request_prohibition_change.
```

- 形（`commands`・`paths`）は渡さない。
- ふつうのセッションの文には、GameMaster の印のことは書かない（形のあるものは全部 `[checked]`）。
- 組み込みの禁則事項は、そのリポジトリで無効のものを渡さない。GameMaster の文では、自分のフォルダの状態で並べ（「GameMaster も止める」を外したものは `[instruction]`）、状態が違うフォルダには、そのフォルダの一覧に注記つきで入れる（「the user turned it off in this folder」「it does not stop you in this folder」など）。
- 「禁則事項に当たる操作は、ユーザーがその操作をはっきり頼んだときだけ試す。そのとき警告が出てユーザーが決める。頼まれていなければ試さない。回り道はしない」は、ふつうのセッションにも GameMaster にも同じ文で渡す（`server/prompt.js` の `ASKED_ONLY`）。
- GameMaster の文（`server/prohibitions.js` の `gmMaterial`、`server/prompt.js` の `gmProhibitionRules`）: 組み込みの禁則事項（`[checked]`。`builtin:gamemaster` は入れない: 自分のフォルダのため）のあとに、自分のフォルダとユーザーのフォルダごとに `### Folder "<リポジトリの根元>"` の見出しで、有効な禁則事項を並べる。`stopGameMaster` で形のあるものは `[checked]`、ほかは `[instruction]`。「`[instruction]` は止めないが、そのフォルダでのユーザーの指示なので守る。ほかのセッションは全部で止まるので、指示に書く」と入れる。禁則事項を変えたいときは、ユーザーに GRIMOIRE で変えてもらうように書く。
- 自前のループ: AGENTS.md と同じく `<system-reminder>` で、中身が変わったときだけ足す（system prompt は変えない）。
- Claude Code・Gemini CLI・Grok: 毎ターンの付け足しの文に入れる。
- Codex はスレッドの開始と再開で `developerInstructions` に入れる。再開時の指示が履歴に反映されるのは次の圧縮時なので、禁則事項が変わったときはそのターンの入力の前にも変更を知らせる。

## AI から禁則事項の変更を頼む

- 自前のループ: `request_prohibition_change`（`action`: `add`・`change`・`disable`・`enable`・`remove`、`id`、`text`、`commands`、`paths`、`reads`、`reason`）。`.crunch-code/prohibitions.json` への書き込みとして扱うので、組み込みの禁則事項で警告が出る（差分つき）。今回だけ許す → 保存（そのときのファイルから作り直すので、間に書いたものは消えない）。
- Claude Code・Codex・Gemini CLI・Grok: `.crunch-code/prohibitions.json` をファイルのツールで書き換えるように伝える。組み込みの禁則事項で警告が出る（差分つき）。

## API

| | 中身 |
|---|---|
| `GET /api/sessions/:id/rules` | リポジトリの根元、`rules.md`、禁則事項（組み込みも）、読めないときの知らせ、AI に渡す文、このセッションのハーネスと、できること。GameMaster は、そのフォルダ（`folder`）と、選べるフォルダ（`folders`: `path`・`own`・`items`・`stops`）も |
| `PUT /api/sessions/:id/rules` | `rules.md` を書く（`{ text }`） |
| `POST /api/sessions/:id/prohibitions` | 追加（`{ item }`: 文・形・`reads`・`stopGameMaster`・`enabled`・`examples`。`stopGameMaster` がないときは `stopsByDefault`） |
| `PUT /api/sessions/:id/prohibitions/:pid` | 直す（`{ item, approvalId? }`: 文・形・`reads`・`stopGameMaster`・`enabled`）。組み込みは `enabled` と `stopGameMaster` だけ（`config.json` に置く。`builtin:keys` は 403） |
| `DELETE /api/sessions/:id/prohibitions/:pid` | 消す（`?approval=` は `approvalId` と同じ）。組み込みは 403 |
| `PUT /api/sessions/:id/prohibitions/file` | ファイル全体を書く（`{ text, approvalId? }`。警告の「中身を直して入れる」。`approvalId` の操作は通さず、AI に伝える） |
| `POST /api/sessions/:id/prohibitions/test` | 書きかけの禁則事項（`{ item, approvalId? }`）: 待っている操作に当たるか、例が当たるか、同じ意味で当たる形。GameMaster の警告で `stopGameMaster` が `true` でなければ「当たらない」 |
| `POST /api/sessions/:id/rules/review` | 候補の確認の答え（`{ gateId, action: 'save' \| 'later', decisions }`）。最初の指示の答え待ちでも、GRIMOIRE で開いたものでも同じ |
| `POST /api/sessions/:id/rules/scan-stop` | 待ち時間の表示の「やめる」。候補を出すことだけを止める |
| `POST /api/sessions/:id/rules/suggest` | GRIMOIRE の「確認」。答えは `{ review }` か `{ outcome }`（`same`・`noModel` など）。リクエストを閉じるとモデルも止まる |
| `GET /api/sessions/:id/rules/backstage` | 禁則事項の候補に、今どのモデルを使うか |
| `GET /api/orchestrator/backstage` | 裏方モデルの設定、「自動」の今の選び先と理由、選べるモデル（GUILD → SETTINGS） |

- `approvalId`（警告の場面から直すとき）: その警告が出たリポジトリの一覧を書き換える。GameMaster の警告では、GameMaster の作業フォルダではなく、操作したユーザーのフォルダの一覧になる。
- `?folder=<フォルダ>`（GameMaster だけ。上の全部の道）: GameMaster の GRIMOIRE → RULES で選んだユーザーのフォルダ（OPTIONS → FOLDERS のどれか、か GameMaster のフォルダ）。ないときは、ユーザーの最初のフォルダ。ほかのフォルダは 400 `err.rules.folder`。ふつうのセッションでは使わない（自分の作業フォルダのまま）。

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
| 今あるファイルが全部、`sources` に同じ印である（削除済みのファイルは数えない） | 何もしない |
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

候補ごとに選ぶ（最初は全部「追加」）:

| 選んだもの | 保存されるもの |
|---|---|
| 追加 | 候補のまま。`by: "suggested"`、`source`（ファイル・行・そのときの印）。`examples` は当たる例だけ |
| 修正して追加 | 直した中身（編集欄は警告の場面と同じもの）。`by: "suggested"`、`source` は元のまま |
| 追加しない | `declined` に残す |

どれを選んでも、`sources` は今回読んだファイルの印で置き換える。書き込みは1回で、書く直前のファイルを読み直して足す。

### 「全部あとで」と「やめる」

- 「全部あとで」: リポジトリのファイルには何も書かない。データフォルダ（`DATA_DIR/backstage/rules-seen.json`）に、ファイルの組の印と候補を残す。CLAUDE.md・AGENTS.md が変わるまで、新しいセッションでは聞かない。
  - 理由: 1日に何本も新しいセッションを作るので、毎回聞くと、そのたびに作業が止まり、裏方モデルも呼ぶ。聞くのは元のファイルが変わったときだけにする。「あとで」はその人の都合で、プロジェクトの決まりではないので、git に入るファイルには書かない。
- 待ち時間の表示の「やめる」も「あとで」と同じに扱う（候補はない）。
- 新しい候補が0件だったときも記録する（同じファイルの間は聞かない）。
- 失敗（答えが決まった形でない、90 秒を超えた、エラー、裏方モデルがない）は記録しない。次の新しいセッションでまた試す。
- GRIMOIRE → RULES に今の状態（未確認の変更あり・変わっていない・あとで など）と「確認」を出す。「確認」は、残した候補があればモデルを呼ばずに確認の画面を開き、なければ裏方モデルを呼ぶ。

## 裏方モデル

小さな補助作業に使うモデル。仕事は3つ: 禁則事項の候補（上の章）、BOSS の1行説明（下の「BOSS の1行説明」）、スキルの候補（[skills.md](skills.md)）。仕組みは `server/backstage.js`。設定は GUILD → SETTINGS（`DATA_DIR/orchestrator/config.json` の `backstage`）。

```json
"backstage": { "model": "auto", "jobs": { "prohibitions": "same", "bossLine": "same", "skills": "same" } }
```

| 欄 | 値 |
|---|---|
| `model` | `auto`（自動、最初の設定）・`off`（使わない）・`<provider>/<model>` |
| `jobs.prohibitions`・`jobs.bossLine`・`jobs.skills` | `same`（上と同じ）・`auto`・`off`・`<provider>/<model>` |

- 「自動」の順番: 自前のループで動く小さいモデル（id か名前に small・mini・nano・lite・flash・haiku・tiny を1語として含む）→ Claude Code の Haiku → Codex の小さいモデル。USAGE で一番使った枠が 90% 以上のもの、上限で止まっているものは飛ばす。偽の AI と CrunchServer のエージェントは選ばない。どれもなければ、裏方の仕事をしない。
- 仕事ごとに使う段: 禁則事項の候補とスキルの候補は3段とも。BOSS の1行説明は1段目（API の小さいモデル）だけ。Claude Code・Codex は1回ごとにプログラムを起動するので数秒かかり、BOSS が開いている間に間に合わないため。決めたモデル（`auto` でない）は、どの仕事でもそのまま使う。
- 同じ段に使えるモデルが2つ以上あるときは、速いものを先に選ぶ。
  - 呼び出しのたびにかかった時間を `DATA_DIR/backstage/speed.json` に残す（モデルごとの平均。前の平均を 70%、新しい1回を 30% で混ぜるので、最近の速さに寄っていく）。時間切れは待った時間（上限）で数える。途中で止めた呼び出しは数えない。
  - まだ測っていないモデルは、測るために1回先に使う。そのあとは速い順。
  - GUILD → SETTINGS の選ぶ欄と「自動」の段の行に、平均の時間を出す。
- 決めたモデルは、上限で止まっている間だけ使わない。
- ACP ハーネス（Gemini CLI・Grok Build など）は原則選べない（決まった形の JSON で答える仕組みがなく、読むツールを切れないため）。ただし `CAPS.backstage.chosen` が真のハーネス（現在は試用の Antigravity）は、GUILD → SETTINGS または SETUP で明示的に選んだときだけ使える（「自動」では選ばない）。CrunchServer の自律型エージェントも選べない。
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
