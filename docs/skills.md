# スキル

スキルは、手順の説明（`SKILL.md`）と、その手順で使うスクリプトを入れたフォルダ。書き方は Claude Code の SKILL.md と同じ。AI がスキルを使うたびに、そのスキルのカードの LV が上がる。

- 画面: GUILD → SKILLS（カードの一覧、中身、直す・移す・消す、AI ごとの渡し方）。
- ARENA: スキルを使ったツールの呼び出しは、SKILL CAST にスキルのカードで出る（金の内枠、スキルのアイコン、★LV、+N）。
- LOG: スキルを使った行に、スキルの名前と LV が出る。
- 仕組み: `server/skills/index.js`（場所と読み取り、ハーネスへの渡し方）、`server/skills/usage.js`（使われたことの見分け方と回数）、`server/skills/turn.js`（1ターンに1回数える）、`server/skills/api.js`（GUILD の API）、`web/js/skills.js`（GUILD → SKILLS）。

## 置き場所

| 種類 | 場所 | git | ここで直せるか |
|---|---|---|---|
| このリポジトリのスキル | `<リポジトリの一番上>/.claude/skills/<名前>/`（作業フォルダまでの途中のフォルダの `.claude/skills/` も） | 残る | 直せる |
| 自分だけのスキル | `<データフォルダ>/skills/home/.claude/skills/<名前>/` | 残らない | 直せる |
| Codex の場所 | `<リポジトリ>/.agents/skills/<名前>/` | 残る | 読むだけ |
| CLI の個人スキル | `~/.claude/skills/`、`~/.agents/skills/`、`~/.codex/skills/` | — | 読むだけ（回数は数える） |

- データフォルダは `CRUNCH_DATA_DIR`、なければ `~/.crunch-code`。
- 同じ名前が「このリポジトリ」と「自分だけ」の両方にあると、カードに ⚠ が出る。指示の文で渡すとき（下の `'text'` と `'tool'`）は、このリポジトリの分を渡す。
- 自分だけのスキルのフォルダは、データフォルダの中でも、AI が読んでスクリプトを動かしてよい場所として扱う（作業場所と同じ）。データフォルダのほかの場所（設定、キー、`skills/usage.json`）は今まで通り。

## SKILL.md

```markdown
---
name: screen-check
description: 画面をテスト用のサーバーで撮って確かめる。画面を変えたあとに使う。
metadata:
  crunch-icon: "📸"
  crunch-color: "#4fd8ff"
---

# 画面確認

1. `npm run shot -- --phone --desk --out <作業場所>`
2. 出た PNG を読む
```

- `name`: フォルダ名と同じ。英小文字・数字・`-` で 40 文字まで。
- `description`: AI はこれを読んで、いつ使うかを決める。1,000 文字まで読む（Claude Code は `when_to_use` と合わせて 1,536 文字で切る）。
- `metadata` の `crunch-icon`（絵文字1つ）と `crunch-color`（`#rrggbb`）: カードの見た目。ほかのハーネスは知らない項目を無視する。なければ 🃏 と黄色。
- スクリプトは同じフォルダの `scripts/` に置く。

## AI ごとの渡し方

ハーネスの「できること」（`CAPS.skills`）で分ける。新しいハーネスで何も言わないものは `'text'` として扱う。

| CAPS.skills | ハーネス | 渡し方 |
|---|---|---|
| `'claude'` | Claude Code | このリポジトリの `.claude/skills/` は自分で読む。自分だけのスキルは `--add-dir <データフォルダ>/skills/home`（Claude Code は、足したフォルダの `.claude/skills/` を読む） |
| `'roots'` | Codex | `.agents/skills/` は自分で読む。このリポジトリの `.claude/skills/` と自分だけのスキルは、app-server の `skills/extraRoots/set` で足す（その process の間だけ。`~/.codex/config.toml` は変えない） |
| `'text'` | Gemini CLI、Grok（ACP） | ACP にスキルを渡す決まりがないので、指示の文に「# Skills (Crunch Code)」の節を足す。1行に1つ、名前・説明・SKILL.md の場所。2,000 文字まで（多いときは、使われた回数の多い順に、説明付き → 名前と場所だけ → 載せない） |
| `'tool'` | 自前のループ（API のモデル）、モック | 一覧を `<system-reminder>` で渡す（変わったときだけ）。`use_skill` ツールが SKILL.md とファイルの一覧を返す。`file` でスキルのほかのファイルも読める |

- 裏方モデル（禁則事項の候補、BOSS の1行説明）と、キャラ作りの絵を描くターンには渡さない。
- GUILD → SKILLS →「AI ごとの渡し方」の「確かめる」: Claude Code は `initialize` の答え、Codex は `skills/list` で、見えているスキルを聞く。どちらもモデルは呼ばない。ACP の AI は答えられない。

## 使われた回数と LV

- 回数は `<データフォルダ>/skills/usage.json` に残す。リポジトリには書かない（使うたびに git の差分が出ないように）。
- 1つのターンで、1つのスキルは1回だけ数える（SKILL.md を読んで、スクリプトを2回動かしても1回）。
- 「使った」とみなすもの:

| ハーネス | 使った、とみなすもの |
|---|---|
| Claude Code | `Skill` ツール（`skill` の名前）。指示が `/名前` で始まる |
| Codex | コマンドに、スキルのフォルダのパスが入っている（`SKILL.md` を読む、`scripts/` を動かす） |
| Gemini CLI・Grok | `activate_skill`。読むツールやコマンドに、スキルのフォルダのパスがある |
| 自前のループ・モック | `use_skill` |

- 一覧にない名前の `Skill`（CLI のプラグインのスキルなど）は、`cli:<ハーネス>:<名前>` として数え、読むだけのカードで出す。
- LV は道具のカードと同じ段: 1・3・8・20・50・120・300 回で LV 1〜7。
- +N（強化）は、AI がスキルを直して、それを入れた回数。人が GUILD で直したときは増えない（履歴には残る）。

## GUILD → SKILLS

- デッキ: カードを押すと、中身（SKILL.md、ファイル、履歴、AI ごとの渡し方）が出る。スマホでは画面いっぱいに出て、← で閉じる。
- 直す: SKILL.md をその場で直す。`name` がフォルダ名と違う、`description` がないときは保存しない。
- 移す: このリポジトリ ↔ 自分だけ。移す先に同じ名前があれば断る。回数も一緒に移る。
- 消す: 確かめてから、フォルダを消す。このリポジトリのスキルは git に差分が出る。
- 画面からの直す・移す・消すは、ユーザー自身の操作として、禁則事項の検査を通さない（GRIMOIRE の編集と同じ）。

## 最初から入っているスキル（このリポジトリ）

- `screen-check`: 画面をスクリーンショットで確かめる。`npm run shot` を使う（[testing.md](testing.md) の「スクリーンショット」）。
- `run-tests`: 変えた場所に合うテストを選んで流す。
