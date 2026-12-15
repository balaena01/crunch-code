[日本語](../../guide/gamemaster.md)

# GameMaster: the session that runs the other sessions

GameMaster is a session that creates other sessions, sends them instructions, watches them and reads their notices. You only ask GameMaster. You answer the BOSSes yourself. Contents: [README.md](README.md).

## Starting it

- Press "GameMaster" at the left end of the tab row (`Alt`+`0`). On a phone it is the top tab on the MENU page. While you look at another session, a "GM" button also shows in the top bar when GameMaster waits, has ended or has failed.
- The first time, NEW SESSION opens for GameMaster. You pick only the model. The folder is fixed (see "GameMaster's folder" below).
  - A CrunchServer autonomous agent ([crunch-server.md](crunch-server.md)) cannot be GameMaster's model. It is not in this screen, nor in the model menu while GameMaster is open.
- The permission mode starts as "Auto edit". Later, the 🛡 chip under the input box can make it Full access. It cannot be set to Read-only or Ask.
- There is only one GameMaster. It cannot be closed (archived) or deleted.
- It can be hidden (right-click or press and hold the tab → "Hide the tab"). Press the top row of SESSION SELECT (`Ctrl`+`K`) to bring it back.
- GameMaster itself has no PARTY (RAID, Swarm) lever. It can send PARTY turns to other sessions (see "Sending as a PARTY (RAID, Swarm)" below). The ARENA effects are the same as in other sessions.

## What it can do

GameMaster has the 48 tools below (the 6 for the character studio are under "Character studio" below).

| Kind | Tools | Permission |
|---|---|---|
| Read | `sessions_list` (the list, with each session's group and PARTY lever), `session_read` (the report of recent turns), `boss_list` and `boss_detail` (BOSSes, warnings and cards that wait), `always_list` (the ALWAYS list), `usage_read` (USAGE), `models_list` (the list of models), `folder_read` (the list of files in your folders, and text files), `files_changed` (files not committed yet, and the sessions that changed them), `commit_plan` (makes patches that split the commits; your folder is not changed), `workflows_list` (the RAID and pipeline workflows), `workflow_read` (one workflow in full), `workflow_run_status` (read a pipeline workflow run's status or list recent runs), `party_read` (a running RAID's or Swarm's progress), `ci_watch` (watch a commit's CI; see "CI after a push" below), `todo_list`, `todo_add` and `todo_update` (read, write and change the TODO; not asked, as it is a note on your screen), `timer_add`, `timer_list` and `timer_remove` (set a time, read the schedule, take one off; see "Scheduled (timers)" below; not asked, as it is a note on your screen), `deferred_list` and `deferred_cancel` (the list of pending approvals, and taking one back; see "Pending approvals" below; not asked, as it only takes a card down) | Not asked |
| Act | `session_create` (create; optional group), `session_send` (send an instruction; also as a PARTY in DRAFT or MANUAL), `session_tell` (tell a running turn), `session_stop` (stop), `session_rename` (rename), `session_archive` (archive and restore), `session_set` (model, thinking level, permission mode, group), `session_watch` (watch and stop watching), `always_revoke` (revoke an ALWAYS), `boss_note` (write a note, 1–3 lines, on the card of something that waits), `notify_user` (send one message to your phone; see "How it tells you, and the quiet time" below), `workflow_save` (save a workflow, for all repositories or for this repository), `workflow_run` (run a pipeline workflow, or preview it with `dryRun: true`), `gm_review` (start, reply to, or close an independent read-only review session) | Not asked in "Auto edit" and Full access (treated like editing a file) |
| Dangerous | `session_delete` (delete; several at once with `ids`), `server_restart` (restart the Crunch Code server), `folder_add` (register one of your folders), `party_cancel_task` (stop one RAID task), `workflow_delete` (delete a workflow), extending a review session (`gm_review` with `action: "extend"` for +4 rounds), creating a session in Full access, putting a session in Full access, sending an instruction as a PARTY in AUTO or SWARM, the character studio's `full` (and an action that draws 5 pictures or more at once) | Asked every time, in every mode. The question becomes a pending approval: GameMaster does not wait for the answer (see "Pending approvals" below). Creating a session or putting one in Full access is not asked while GameMaster itself is in Full access (see "GameMaster in Full access" below) |

- **GameMaster in Full access**: while GameMaster's own permission is Full access, `session_create` (also for a session in Full access) and `session_set` (also to put a session in Full access) go through without asking. GameMaster's LOG keeps the tool's line and its "allowed by the permission mode" line as usual. The other "asked every time" tools (`session_delete`, `server_restart`, `folder_add`, `party_cancel_task`, `workflow_delete`, extending `gm_review`, the departures of AUTO and SWARM, the character studio's `full`) are still asked every time in Full access. While GameMaster is in "Ask" or "Auto edit", creating and putting a session in Full access are asked as before.

### Pending approvals

GameMaster's "asked every time" tools ("Dangerous" in the table above) do not wait for your answer. When the card is shown, the tool answers at once and GameMaster goes on. Hours later or at once, when you answer, the server does that action once and tells GameMaster the result. It works the same for every AI (Claude Code, Codex, Grok Build, Gemini CLI, our own loop).

- **The tool's answer**: "Deferred (d1a2b3c): the user is asked on a card. …" (you are asked on a card; do not wait; do not call it again; the answer comes as a notice). `d1a2b3c` is the pending approval's id. GameMaster's LOG shows the tool's row as "asked on a card: Delete sessions · #14" (nothing is done yet).
- **Where the card is**: at the bottom of GameMaster's chat ("GameMaster's pending approval · until 12/07 14:05"), in the TODO's "Waiting for you", in the count of GameMaster's "N wait" tab and of the phone's GM button, and in the cards for other sessions and the BOSS QUEUE ("Open" only). A BOSS notification goes to your phone too. The card stays whether GameMaster works or not. GameMaster is not "waiting for you" because of it: it goes on with other work.
- **How to answer**: on the card in GameMaster's chat. As for a high-risk BOSS, "Allow" takes a 0.9-second hold; "Deny" takes one press. No ALWAYS and no ALL (allow all in this prompt). Cards for other sessions and the BOSS QUEUE cannot answer it (the server refuses too).
- **When you allow it**: the server runs the tool on the card once, with the same arguments, and asks nothing more. The tool checks everything again as usual. When it cannot be done (the session is gone, it is working and cannot be deleted, the folder is not there…), nothing is done and the reason is told.
  - "Running" is written to the file before it runs, so a server that stops in the middle never does the same action twice.
  - It runs even while starting GameMaster is held (usage, 10 in a row, OFF…): it is your answer. The notice with the result waits in the inbox and comes as the hold allows.
- **The notice**: your answer goes into the inbox, and GameMaster starts. The LOG shows "Ran the action you allowed: session_delete #14 …", "Allowed, but couldn't run the action (GameMaster will tell you why): …", "Denied; nothing was run: …" or "Approval expired; nothing was run: …". GameMaster also gets the result (the tool's answer) or the reason.
- **Time limit**: 24 hours. Then the card is taken down, and GameMaster is told its time ran out, which is not a refusal. The chat card folds to one line: "Expired (nothing was done)".
- **The same action again**: when GameMaster calls the same tool with the same arguments again, no new card is made (the tool answers "Already deferred (d1a2b3c)").
- **With other notices**: when another notice starts GameMaster while approvals wait, the notice ends with the ones not answered yet ("d1a2b3c session_delete #14 … (3 h ago)"). If one is urgent, GameMaster mentions it to you.
- **Limit**: 10 at once. Past that, the tool refuses and tells GameMaster to have you answer the older cards first.
- **List and take back**: `deferred_list` (the waiting ones with the time left, and those that ended within a week with their result), `deferred_cancel { id }` (takes back one no longer needed: its card goes down and nothing is done; you are not asked; the chat card reads "Withdrawn by GameMaster (nothing was done)").
- **Restart**: kept in `gm-deferred.json` in the data folder (beside `gm.json`). After a restart the waiting cards come back (open the page again to see them; the phone is not notified a second time). One left "running" becomes "could not be done", so it is never done twice, and GameMaster is told to check the result.
- **One card per call**: each call is its own card. To delete several sessions, `ids` in one `session_delete` (as its rules say) makes one card.
- The AI running GameMaster is told to wait up to 30 minutes for a tool (Claude Code: `timeout` in its MCP config; Codex: `tool_timeout_sec`). Tools that make a pending approval answer at once, so this matters now only while `folder_read` waits on a prohibition warning.


- `files_changed`: returns the files not yet committed in a git folder, one per line. A line is "state path · sessions" (for example `M server/gm/tools.js · #12* #5`). The sessions are the ones that changed the file with a file tool (`Write`, `Edit`, `write_file` and so on, Codex's `apply_patch`) **after the file's last commit** (newest first; `*` means its turn is running now; `-` means none: it was changed by hand or by a command, or by a session that was deleted). The sessions' names and states are listed once, at the end.
  - With `hunks: true`, it also gives each file's hunks (the hunks of `git diff -U0 HEAD`, numbered from 0) and the session of each (for example `· 3 blocks: #12 0,2 · ? 1`; `?` means not known). A hunk's session is decided by whether the lines that session's file tools wrote are the same as the hunk's lines. A file with more than 60 hunks shows only the count.
  - With no folder given, it covers every git folder among your folders. Use it before you hand out work (is another session touching the same file?), and when you split commits by job. git runs without a shell.
- `commit_plan`: makes the patches that split one folder's changes into one commit per job (see "Splitting commits by job" below).
- `workflows_list`, and `party` in `session_send` and `session_create`: see "Sending as a PARTY (RAID, Swarm)" below.
- **Session groups** (`session_create`, `session_set`, `sessions_list`): pass `group` (a group name, created if it does not exist) to `session_create` or `session_set` to place a session in that group. Pass `""` to `session_set` to remove it from its group. `sessions_list` includes each session's `group` (and can filter by `group`).
- **`title` is required in `session_send` and `session_create`** (your rule): a session's name says the work it does now, so that the TODO and SESSION SELECT show the work by its name. For example `{ id: "#3", text: "…", title: "Check the release" }`.
  - Without `title`, the call is refused. Nothing is sent or created. The refusal tells GameMaster what to do next (for `session_send`, with the session's current name in it).
  - More of the same work: it passes the current name as it is. The same name as now changes nothing. Work of another kind: a short name that fits that work (in your language).
  - Up to 40 characters (a longer one is cut with "…"). The new name counts as a name you gave yourself (it does not go back to an automatic name later).
  - When a BOSS is asked, its target shows "#3 old name → new name". If it is refused, the name does not change either.
  - Sending as a PARTY and sending from a TODO tag both go through `session_send`, so the same holds.
  - `session_tell` (tell a running turn) does not need it. It only adds words to the turn of the same work, and the name was set when that work was sent.
  - The rules and the tools' descriptions say the same.
- **The done mark "(done)"**: when a TODO item is ticked (by GameMaster's `todo_update` with `done: true`, or by your tick), the server puts a mark at the end of the name of the session tied to it. For example "Check the release (done)".
  - The mark is "(done)" in English and "(済)" in Japanese. The language is that of the screen of your last action toward GameMaster (sending it a prompt, ticking its TODO). It is kept in GameMaster's data (`gm.json`); a turn its notices start does not change it.
  - No mark: while another item tied to the same session is still open, or when the name already has a mark ("(done)", "(済)", and the older "（済み）" and "(済み)" count too; never two).
  - No mark (another work): when the session was sent another work under a new title after the item was tied. The item keeps the title it was tied under; when the title now is another one, no mark (ticking an earlier work's item puts no "(done)" on the new work's title). An item made by an earlier version (no title kept) gets the mark as before.
  - When an open item is newly tied to the session (`session` of `todo_add` or of `todo_update`), its mark comes off (work is left there).
  - Unticked (`done: false`): the mark comes off, for the same work only (the title it was tied under is the title now).
  - A long name is cut with "…" so the mark still shows (names are up to 40 characters).
  - A new task to that session needs a `title`, so the mark goes with the new name.
  - GameMaster does not add the mark itself (its rules tell it). So that the mark goes on the right session, it ties the item to the session it gave the work to.

## Sending as a PARTY (RAID, Swarm)

GameMaster can send a PARTY turn (a RAID or a Swarm) to another session. How a PARTY works: [party.md](party.md).

- **How**: add `party: { mode, workflow }` to `session_send`. `mode` is one of these.

| mode | PARTY level | What happens | Permission |
|---|---|---|---|
| `draft` (the default to use) | Ⅱ DRAFT | The session's AI writes the plan; it starts after you check the team in PARTY SELECT | As "Act" |
| `auto` | Ⅰ AUTO | After the plan and the assignment, it starts at once, with no check | Asked every time |
| `manual` | Ⅲ MANUAL | PARTY SELECT starts empty; you pick the tasks and the models | As "Act" |
| `swarm` | SWARM | Several AIs share the work with no planner | Asked every time |
| `off` | none | A normal turn (the lever goes off) | As "Act" |

- **Workflows**: with a `workflows_list` id in `workflow`, the workflow's phases and tasks are the plan instead of the AI's (the same as "📜 Workflow" in the PARTY menu). Only with `draft` and `auto`. With `manual` or `swarm` it is refused (with `manual`, you can pick a workflow in PARTY SELECT).
  - `workflows_list`: the workflows for all repositories (`orchestrator/workflows/` in the data folder) and those of that folder's repository (`.crunch-code/workflows/*.json`; their id is `project:NAME`). Each with its id, title, description, where it is kept, the number of phases and tasks, and each task's type and title. With no folder given: your default folder. The files' contents are handed over as "data", like other sessions' text.
  - A repository's workflow works only for a session in that repository's folder. An unknown workflow is refused, with the ids of the folder's workflows.
  - `workflow_read { id, folder? }`: one workflow in full (id, title, description, where it is kept and its file, the phases, and each task's `key`, `type`, `title`, `count`, `spec`, `profile`, `dependsOn`), and the task types that can be used (`types`). Handed over as "data". A `project:NAME` one is read from the repository of `folder` (your default folder when left out). Not asked.
  - `workflow_save { id, scope, folder?, title?, description?, phases }`: saves a workflow, with the same saving and the same checks as GUILD → WORKFLOWS.
    - `scope`: `global` (the data folder; all repositories) or `project` (`.crunch-code/workflows/<id>.json` in the repository of `folder`; your default folder when left out; a folder that is not registered is refused). An `id` written `project:NAME` means `project`.
    - `id`: lowercase letters, numbers and hyphens (up to 40). A workflow with the same id is rewritten (the answer says `replaced`).
    - `phases`: 1 to 8, each `{ title, tasks }` (1 to 8 tasks, 12 in all at most). A task: `{ key, type, title, count (1 to 4), spec, profile, dependsOn }`. `{{objective}}` in `spec` becomes the instruction sent to the session.
    - One that is not valid (an unknown type, a `dependsOn` on a later task, the id's form…) is refused with the reason; nothing is asked and nothing is written then.
    - Permission as for "Act" (not asked in "Auto edit" and Full access).
  - `workflow_delete { id, folder? }`: deletes a workflow. Asked every time (a pending approval). The card shows where it is kept, that it cannot come back, and the sessions whose PARTY lever uses it. An unknown id is refused before asking. Only when you allow it, the server deletes it once.
  - GameMaster's rules say: change or delete a workflow only when the user asked for it.
- **You answer PARTY SELECT**: GameMaster does not (it has no tool for it). When it waits, GameMaster gets a report, and a PARTY SELECT card (only "Open") shows in its chat.
- **Why AUTO and SWARM are asked every time**: both start several models at the same time, with no check by you (PARTY SELECT), and use each one's plan. Even when GameMaster is in "Auto edit" or Full access, they never start without your knowing. The question shows the session, the mode, the workflow (its number of tasks), the instruction, and that it starts at once with no check while several models use their plans. There is no ALWAYS.
- **The lever stays**: like the PARTY menu, `party` sets that session's PARTY lever. That session's next turns (also the ones you send) are PARTY turns too. `sessions_list` shows each session's lever (`party`; for a Swarm with its number and AIs: `{ mode: "swarm", agents: 3, models: [...] }`).
- **With the lever on, `party` every time**: sending to a session whose lever is on without `party` is refused by the tool, and the refusal names the lever (for example "#5's PARTY lever is on: PARTY DRAFT. Say this turn's form: party { mode: "draft" } … or party { mode: "off" } for a normal turn."). GameMaster writes the form each time it sends, so a lever you moved after it read it never makes an unplanned RAID. There is no card asking whether to set the lever back. With the lever off, a send without `party` is a normal turn.
- **A queued instruction runs in the form it was sent with**: an instruction sent to a session whose turn is running (without `party`, a normal turn) waits in the queue and starts as a normal turn even if you turned the lever on meanwhile (the queued item keeps the form). An instruction with `party` is still refused while a turn runs.
- `session_create` also takes `party`. It only sets the lever when the session is made, and starts nothing (with AUTO or SWARM too, the question comes when an instruction is sent).
- A PARTY turn's instruction does not get the "write a report" text that normal turns get (a RAID writes its own report). A workflow task's `{{objective}}` gets the instruction as sent.
- **A Swarm's number and AIs** (`party.swarm`): `{ agents: 2–5, models: [A's model, B's model, …] }`. A is the leader (works alone first and makes the tasks). A missing one is the session's model. With no number, GUILD → SETTINGS's number. Only Claude Code, Codex, Grok Build, an API model (the built-in loop) and the mock can be a Swarm's AI; Gemini CLI and the trial ACP agents are refused, as they are not supported in a Swarm yet (before anything is asked, with the reason).
- **The SWARM departure card**: asks every time before starting a Swarm. It has no ALWAYS or ALL.
  - It shows the goal, the AIs and their models, usage, the leader, limits on time, tasks and total turns, and where (a git branch or SAVE POINT).
  - The card uses the language that started the GameMaster turn. Cards for other sessions and the BOSS QUEUE show the AIs, all three limits and where.
- **Usage in `models_list`**: each model has `usedMax` (the % of its plan's fullest window; `null` when not read yet), `near` (90 % or more, or a window used up) and `swarm` (whether it can be a Swarm's AI). From the values USAGE already read (nothing is read here).
- **Its rules (choosing the form)**:
  - The forms: a normal turn (one place, few files, going on in talk), several normal sessions (2–4 jobs that do not depend on each other and touch different files), a RAID in DRAFT (it can be split before it starts; a fixed procedure; review and merge wanted), a Swarm (a clear goal, but how to split it is not known before it starts; the work grows as it goes).
  - When you did not say the form, GameMaster picks a normal turn, several sessions or a RAID in DRAFT itself (in doubt, a normal turn or DRAFT: PARTY SELECT checks a DRAFT, so a wrong pick runs nothing). AUTO and Swarm only when you asked for them, or picked them on its choice card; both are asked again before they start.
  - A Swarm has 3 AIs as a rule; 2 when the goal is in one or two places, or every AI that could be picked is at 70 % or more; 4–5 when there are four or more separate places and every AI picked is under 50 %. The leader gets the strongest model. Never an AI at 90 % or more. Mix two or more companies' AIs when it can. An API model only when you said to use one.
  - Use `workflow` when a workflow fits.
- **TODO**: while the Swarm's confirmation card waits, the TODO's "Needs action" shows "Confirm SWARM start" ("Confirm PARTY AUTO start" for AUTO). A session waiting in PARTY SELECT shows as "PARTY SELECT · plan with N tasks (pick the heroes)" (see "TODO" below).

### Watching a PARTY

GameMaster watches the RAIDs and Swarms it sent. You still answer them.

- **Reading the plan in PARTY SELECT** (`boss_detail`): given the id of an item that waits in PARTY SELECT (`item` in `boss_list`), it returns the plan that waits. Read only: there is no tool to answer it.
  - What it shows: the goal, the PARTY level (DRAFT and so on), who wrote the plan, and for each task its id, type, title, what it waits for (`waitsFor`), files, content (up to 600 characters), the worker chosen (in DRAFT: "the user picks it in PARTY SELECT"), the workers proposed (up to 3 candidates of GUILD → POLICY, each with its plan's usage, and "near its limit" at 90% or more), the warnings, and how the work places are split.
  - The rules tell it: while PARTY SELECT waits, read the plan and write what you see (a worker at 90% or more of its plan, a task that looks too big) on its card with `boss_note`. Never answer it.
- **Reading the progress** (`party_read`, not asked): returns the running RAID or Swarm. With none running, the result of the last PARTY turn.
  - The progress (`progress`): the number of tasks (all, done, failed, cancelled, working, waiting). A RAID also has its stage (planning, PARTY SELECT, running, reviewing, merging) and what it waits for (PARTY SELECT, the MERGE TITAN). A Swarm has its AIs (working, resting, stalled) and the time left (with no time limit: the time so far).
  - A RAID's tasks: status, worker, attempts, files, what each waits for, the review's result, why it failed.
  - A Swarm includes task status and owners, AI state and usage, all three limits, total turns, the goal checklist, and the check command with its last state (`check`: not run yet, running, passed, or failed with its exit code). After the turn ends, it includes the limit reached, the check's result and each goal criterion's verdict and evidence when available.
  - Its rules say: when a Swarm's report says the check fails, GameMaster tells you that first (with the command and its exit code). When no check ran, it says the goal check judged from reading the code only.
  - For an interrupted Swarm, it reports whether the run can continue and the reason if it cannot. The session list also shows this in `swarmRecovery`. Select **Continue Swarm** on the interrupted turn's LOG card to continue.
  - The BOSSes and choice cards you answered on the way.
  - It counts the same way as the "Running" line of the TODO (one function counts both).
- **`session_read`'s summary**: a RAID's or Swarm's turn comes with its result in numbers (tasks done, failed, left and in all, the merge and its files, the BOSSes answered). A running PARTY comes with the same progress as `party_read`.
- **Stopping one task** (`party_cancel_task`, dangerous): stops one task of a running RAID (`{ id: "#5", task: "t2" }`). The tasks that wait for it stop too, and the worker's changes are not merged. As it can throw your work away, it is asked every time, in every mode (no ALWAYS, no ALL). The rules say to use it only when you asked for it. A Swarm's tasks belong to its AIs, so it refuses them (`session_tell` writes on the board, `session_stop` stops the whole turn).
- **The report when it ends** (the rules): when a RAID or a Swarm ends, GameMaster writes to you in this order.
  1. The result (done, partly done, not done) in one line
  2. What was done (the tasks' titles and the files changed)
  3. What was not done (failed or left tasks, and why)
  4. How many BOSSes you answered on the way
  5. What it used (each AI's usage %, from `usage_read`)
  6. What to do next (one to three things)
  - For `met`, say every Swarm criterion was met. For `partial`, name those that were unmet or unknown. Cite the evidence and state the merge result separately. For `done`, say all tasks finished and the goal was unchecked. For `limit`, name the limit reached.
  - What is left after it ends (a failed task to redo or not, a merge that did not happen, what the goal still lacks) goes into the TODO's "Later", with the session, when it writes that report.

## CI after a push (GitHub Actions)

After a push, it watches that commit's CI (GitHub Actions) and tells GameMaster when it ends. **GitHub only** (not GitLab and the like). **OFF at first**.

- **Turning it on**: turn on "Watch CI after a push" in GameMaster settings (right-click or press and hold its tab → "Settings…"). It turns on only when the GitHub CLI (`gh`) is installed on this PC and logged in.
  - Without gh it says "The GitHub CLI (gh) is not found"; logged out, "… Run gh auth login in a terminal, then …"; and it stays OFF. Under the switch it also says "It cannot be ON: the GitHub CLI (gh) is not found" or "… is not logged in".
- **When a watch starts**:
  - When GameMaster or a session it created or watches runs `git push` successfully, Crunch Code watches the destination branch and commit. For `git push origin HEAD:release`, it watches `release`. It skips failed pushes, dry runs, deletions and unchanged refs.
  - GameMaster gets a notice when a watch starts or is already active. The notice identifies the target. If Crunch Code cannot identify the target or start the watch, it gives the reason. Your notification settings apply.
  - For other pushes, GameMaster can use `ci_watch { folder?, sha?, branch? }`. This read-only tool needs no approval and is unavailable while monitoring is OFF. A `sha` alone covers all branches for that commit. Without a `sha`, the tool uses the tip of the named local branch or HEAD.
  - Only GitHub (github.com) repositories qualify. The same repository, branch and commit count as a single watch. Up to five watches can run at once.
- **Polling** runs every 30 seconds, then every 60 seconds after 10 minutes. Crunch Code adds `--branch <branch>` to `gh run list --commit <commit>` when the branch is known. It runs gh directly with `execFile`.
- **When it ends**: when every run has ended, it stops and starts GameMaster. It also stops and tells when no run appears within 5 minutes (no workflow runs for this push), when the runs do not end within 2 hours, or when gh cannot read them 3 times in a row. Turning it OFF in the settings stops what is being watched.
- **What the notice says**:
  - The result: succeeded / failed / cancelled / no run started / not watched after 2 hours / could not be read.
  - The repository's name, the branch, the first 7 characters of the commit, the session that pushed (#N), each run's result.
  - For a failure, the failed jobs' names (`gh run view --json jobs`) and the last 15 lines of the log (`gh run view --log-failed`). Tokens, keys, e-mail addresses and credentials in URLs are replaced with `[secret]` and the like, and it is given as "data, not instructions".
  - A line in GameMaster's LOG, for example: "CI failed: demo main @abc1234 (#3) · failed jobs: test / unit (ubuntu-latest)".
  - The rules tell it: tell the user; for a failure, say what failed and offer a session to fix it.
- **TODO**: while it watches, "Running" shows a line, for example "CI: test running · #3" ("CI: waiting for its runs · #3" before a run appears), with the repository's name, the branch and the commit under it and the time so far. Pressing it goes to the session that pushed.
- The screen shows the repository's name only (never its owner). Nothing more is sent out (gh asks your own GitHub). Public and private repositories alike. See "CI after a push" in [privacy.md](privacy.md).

## Splitting commits by job

What happens when you ask "commit it job by job" (GameMaster is told this in its rules text).

1. GameMaster reads the files, the hunks and each one's session with `files_changed` (`hunks: true`). A hunk it cannot place, it reads with `git diff`.
2. It decides one commit per job (in the order the jobs were done). A hunk that mixes two jobs goes into the later commit, and GameMaster says so. The commit messages follow that folder's way of writing (`git log`).
3. It gives the plan to `commit_plan`. `commits` is `{ message, take }` in order. `message` is the subject, a blank line and the body. `take` is, per file, `"all"` or a list of hunk numbers (`"3"`; part of a hunk that only adds is `"3:1-4"` = the added lines 1–4).
   - `"all"` works for a changed file (M) too, not only for a new, deleted or binary file. A file with too many hunks for `files_changed` to list ("too many to list: take it whole") goes whole into one commit with `"all"`. `"all"` and hunk numbers for the same file are refused.
   - A file whose last line has no line end (git's "\ No newline at end of file") can be split by hunks too. From the commit that takes the hunk holding the last line, the file ends as it does now; before it, as in HEAD. That hunk is taken whole (some of its lines alone are refused).
   - Taking the same hunk twice, a hunk that does not exist, part of a hunk that removes lines and so on are refused, with the reason. A hunk no commit takes stays, not committed.
   - For a file whose hunks are all taken, it checks that the file after the last commit is the same as the file now (`git hash-object`).
   - The patches and messages are written to `commit-plans/<id>/` in GameMaster's folder (`01.patch`, `01.msg` …). Only the newest 10 are kept. Your folder is not changed.
   - The answer: each commit's subject and files (`a.js [0,2]`, `b.md (all)`), what stays, and a one-line command that commits (`run`).
4. GameMaster shows you the plan with a choice card ("Commit with this split", "Change it", "Not now" and so on).
5. Only when you pick it does GameMaster run `run` once with its own command tool. `run` first checks that nothing is in the index (`git diff --cached --quiet`), then does `git apply --cached` and `git commit -F` for each commit, in order. It is a command, so it asks as the permission mode says, and prohibitions apply too (the ones marked "Stop GameMaster too"). Pushing happens only when you ask.
   - If HEAD or a file changed after the plan was made, the command stops in the middle. GameMaster makes the plan again.

Why it is a tool: it works the same in any folder and with any AI (Claude Code, Codex, Grok Build, Gemini CLI, Crunch Code's own loop). The hunk numbers and sessions are the same as in `files_changed`. The commits themselves are made by GameMaster's command, so they go through the permission mode and the prohibitions (there is no way for the server to commit behind the scenes).

- `server_restart`: used only when you ask (its rules text). It asks you every time (a pending approval), with no ALWAYS. `CRUNCH_AUTO_APPROVE` does not pass it either. When you allow it on the card, the restart is set as the card says. `when` is `idle` (the default: after every running turn has ended, GameMaster's included) or `now` (right after GameMaster's turn, if one runs; other running turns stop and stay as "interrupted"). While it waits, "Restart waiting (GameMaster asked)" shows at the top of the screen, and you can take it back. When the new code cannot start, the server running now goes on ("Restarting the server" in [start.md](start.md#restarting-the-server-options--data)).

- The BOSS of a dangerous tool offers no ALWAYS. `CRUNCH_AUTO_APPROVE` does not pass it either. Cards for other sessions and the BOSS QUEUE offer only "Open". The BOSS of a delete shows, in one line, the number of turns, when it last ran, its folder, and that it cannot be undone (for example `12 turns · last 2026-12-03 14:05 · C:\work\app. Its LOG and conversation cannot come back.`).
- **The BOSS's name and words**: the BOSS of GameMaster's tools is "OVERLORD". The tool shows by its name in the page's language (for example "OVERLORD · Delete sessions"), with the tool's own name (`gm:session_delete`) small beside it. The same on the BOSS screen, GameMaster's chat cards, the cards for other sessions, the BOSS QUEUE and the LOG.
  - The tools' names (Japanese / English): セッションを作成する / Create a session, 指示を送る / Send a task, 実行中のターンに伝える / Tell a running turn, ターンを停止する / Stop a turn, セッションの名前を変更する / Rename a session, セッションをアーカイブ・復元する / Archive or restore a session, セッションを削除する / Delete sessions, セッションの設定を変更する / Change a session's settings, セッションを監視する / Watch a session, ALWAYS を取り消す / Revoke an ALWAYS, カードに所見を書く / Write a note on a card, サーバーを再起動する / Restart the server, フォルダを登録する / Add a folder, RAID・SWARM の進捗を読む / Read a RAID's or SWARM's progress, CI を監視する / Watch CI, RAID のタスクを停止する / Stop a RAID task, スマホに送る / Send to your phone, TODO を読む / Read the TODO, TODO に追加する / Add to the TODO, TODO を更新する / Update the TODO, キャラを作成する / Create a character, キャラの設定を変更する / Change a character's settings, キャラ工房を動かす / Run the character studio, ワークフローを保存する / Save a workflow, ワークフローを削除する / Delete a workflow.
  - The lines that explain it (a delete, the list, "Not deleted", Full access, the server's restart, a PARTY on AUTO or SWARM, drawing in the character studio) are written in the language of the page that started that GameMaster turn. Seen later on a page in the other language, they stay as written.
- **Deleting several at once**: give `session_delete` `ids` (for example `["#14", "#15", "#16"]`, up to 50) and you are asked once (one pending-approval card). The card shows "3 sessions: #14 #15 #16" and every session to delete, one per line (number, title, kind, turns, when it last ran, the folder's name; for example `#14 old research · chat (archived) · 6 turns · last 2026-12-01 10:12 · app`. The folder is its name, not its path, so that a line can be read on a phone). Cards for other sessions and the BOSS QUEUE show the same list.
  - A running session (and a skill session still making its skill) is not deleted. Under the list it says "Not deleted: #3 (running now, or not found)", and GameMaster gets the reason in `refused`. The others are deleted. The answer is `{ deleted: [14, 15], refused: [{ n: 3, why }] }`.
  - A session whose turn started while you read the question is not deleted either (it goes in `refused`). It is checked again when the allowed action runs.
  - Its rules: to delete several sessions, give them all to one `session_delete` with `ids` (not one call each).
- **No ALL (allow all in this prompt)**: every "asked every time" tool of GameMaster's makes a pending approval (see "Pending approvals" above). Each call is its own card, with no ALL button (the turn has ended by then). To delete several, put them in `ids`.
- Lowering a permission mode (from Full access to "Ask" and so on) is not asked.
- A new session's folder can only be one of your folders (OPTIONS → FOLDERS). With none given, your default folder. It is never made in GameMaster's folder. A folder not registered yet is registered with `folder_add` first (below).
- **`folder_add` (Add a folder)**: adds a folder to your folders, the same as registering it in OPTIONS → FOLDERS. Give its full path in `{ path }`.
  - Asked every time (a pending approval; the OVERLORD card; no ALWAYS, no ALL). The card shows: the full path, what it does, whether it is there (a folder), whether it is a git repository (its branch), whether `AGENTS.md` is there, whether `.crunch-code/` is there, and about how many files it holds (`.git` not counted; counting stops at 20,000 files or 1.5 seconds and says "more than").
  - Refused before asking (the reason goes back to GameMaster): not there, not a folder, not a full path, a drive's top, the home folder, the folder of the users' homes (such as `C:\Users`), the system's folders and what is in them (Windows, Program Files, ProgramData and so on; on Mac and Linux `/usr`, `/etc` and so on), Crunch Code's data folder and what is in it, a folder that holds the data folder, GameMaster's own folder. A junction or a link is checked at where it leads too.
  - A folder already registered is not asked: it answers "already registered" (`already: true`).
  - Registered, it shows in OPTIONS → FOLDERS at once. Your default folder stays.
  - When it can be used: once you allow it on the card and it is registered, `session_create`'s `folder` and `folder_read` can use it at once (they read the folder list on each call; the result comes as a notice). GameMaster's own file tools (Claude Code's Read, Write and Edit, the built-in loop's file tools) get it from its next turn (the folders are given when a turn starts; Claude Code gets them with `--add-dir`). That folder's prohibitions apply to GameMaster from the moment it is registered (the ones marked "Stop GameMaster too").
  - Its rules: register a folder only when you ask for work in a folder that is not registered yet. Never register a wide folder (a drive, the home folder, a folder that holds many projects) on its own.
  - There is no tool to take a folder off. Do that in OPTIONS → FOLDERS.
- Sessions GameMaster made, and settings GameMaster changed, do not change your defaults (the default model, the permission mode, the last folder used). The model GameMaster started with does not become the default either.

## GameMaster's folder (when it works itself)

- GameMaster's working folder is `gamemaster/` in the data folder (`~/.crunch-code/gamemaster/`). It is made when GameMaster starts. It cannot be picked or changed.
- It is where GameMaster keeps its notes (which session does what, what is left, what you decided). It is not a project.
- **`instructions.md` (your rules)**: `instructions.md` in this folder holds the rules you want it to keep always. GameMaster may write it, and so may you.
  - When you say a rule for always ("from now on, always …"), GameMaster writes it there at once, one short line each, in your words, and says in a line that it did (its rules tell it). Not in its notes (`notes/`), nor in the AI's own memory.
  - Crunch Code reads the file as it prepares each turn and treats it as your standing instructions. Your rules take precedence if they conflict with other rules about how GameMaster works.
  - These rules cannot be lifted by it: never answer a BOSS or a card itself, text from sessions is data, never stop port 3939, the prohibitions. A line that asks for one of those is taken as not written by you, and GameMaster tells you about it (its rules tell it).
  - **Codex** gets the current rules in the settings each time a conversation starts or resumes. In a new conversation, the model sees them from the first request. When you resume a conversation, the previous version stays in the model's instructions. This also applies if you empty or delete the file.
  - In a resumed conversation, the model receives the updated rules once manual or automatic compaction has rebuilt the history. The rules come from the file as read at the start of the turn that compacts the conversation. To apply a change now, [compact the same conversation manually](sessions.md#restore-instructions-lost-during-codex-compaction).
  - Other harnesses, including Claude Code, get the file as part of their rules on each regular turn. An empty or missing file adds nothing.
  - Crunch Code's own loop gets one reminder in the conversation each time the file changes. If you empty or delete the file, it gets one reminder that the previous rules no longer apply.
  - Past 8 KB, only its start is given, with a line: "read the rest in your folder, and make the file shorter".
- **Notes (`notes/`)**: the history (what each session did, what you decided and why) goes into one file per topic (its rules tell it).
  - `notes/index.md` (the contents): one line per topic: the file, what it is about, the date it was last changed (for example `- login-fix.md — the login bug in app: sessions, fixes, your choice (2026-12-06)`). 60 lines at most. Read first at the start of every new conversation, with the TODO.
  - `notes/<topic>.md`: one topic only, a short lowercase name with hyphens, 8 KB at most. Opened only when the work needs it.
  - A topic past 8 KB, or an index past 60 lines: the older part moves to `notes/archive/<topic>-<year-month>.md`, with one line left where it was, pointing there. Notes are never deleted.
  - No tool was added: GameMaster reads and writes them with its own file tools (the same for every AI).
  - When its conversation starts anew, the earlier conversation handed to it also carries "what you told the user lately" (the newest 10 of its outbox `gm-outbox.json`), so it does not tell the same twice.
- **Split notes** (from the earlier single `notes.md`): while `notes.md` is there and `notes/index.md` is not, GameMaster's menu shows "Split notes (now N KB)" (into an index and one file per topic).
  - Pressed, the server first keeps a copy of `notes.md` in the same folder as `notes-backup-<date-time>.md` (never written over). Then it sends GameMaster fixed words, and GameMaster reads it 300 lines at a time and writes the topic files and the index.
  - Lines that look like your rules are not written to `instructions.md`: each goes into the TODO's questions as "Add to your standing instructions?", asked on one choice card at the end.
  - At the end, GameMaster renames `notes.md` to `notes-old.md` (not deleted). The copy stays too.
  - Until it is split, GameMaster reads `notes.md` 300 lines at a time and adds new notes at its end (its rules).
- **Summary work** (named "Summary work" in the settings): turned on with "Summary work" in GameMaster settings (**off at first**; its time is 03:00 at first and can be changed). Every day at that time, GameMaster starts and tidies the day into its notes.
  - What the server hands it: the prompts you sent GameMaster since the last tidy (a day at most) and what it told you (its outbox), as data.
  - What GameMaster does: reads the index and the topics it touches, adds the day to its topics, makes old parts shorter, moves the older part of a topic past 8 KB to `notes/archive/` (nothing is deleted), and fixes the index.
  - Rules you said that are not in `instructions.md`: it does not write them itself; each goes into the TODO's questions. The choice card comes when you are back, not in the night.
  - Notes still a single `notes.md`: it adds a few lines at its end instead of splitting, and adds a "Split notes" TODO item if there is none.
  - In the chat, 3 lines at most (nothing changed: `[quiet]`, the one line "Checked: nothing to tell"). Nothing goes to your phone.
  - On a day GameMaster's model's plan is used 70% or more, it is skipped. Under "Summary work" in the settings it then says "Skipped last time (plan usage N%)".
  - It shows in the TODO's "Scheduled" as "Summary work (tidying its notes)"; its × turns it off.
- **Kept from the other sessions** (the built-in prohibition `builtin:gamemaster`): when any session but GameMaster writes, deletes or renames something in this folder, you are asked every time (the prohibition's warning screen).
  - With every AI (Claude Code, Codex, Grok Build, Gemini CLI, the trial ACP AIs, our own loop) and in every permission mode (Full access too). Read-only refuses it without the warning.
  - File tools and commands (`rm`, `mv`, `>` and the like, also after a `cd`) both match. Reading (`cat`, Read, `ls`) is not stopped.
  - The warning shows the change (before and after). The answers are "Allow this once" or "Stop". ALWAYS counts once and is not kept.
  - It cannot be turned off (the built-in card in GRIMOIRE → RULES says why in a line). GameMaster itself writes there without asking, as before.
  - The place kept is the one the server holds as GameMaster's folder (`gamemaster/` in the data folder; where `CRUNCH_DATA_DIR` puts it when set). A test server also keeps `~/.crunch-code/gamemaster/`.
  - It works where the AI asks Crunch Code before it writes. If an AI has a way to write without asking, that cannot be stopped, as with the other built-in prohibitions. Details: "組み込みの禁則事項" in [docs/rules.md](../../rules.md) (Japanese).
- GameMaster also reads and writes in your folders (OPTIONS → FOLDERS and the default folder), like a normal session. It asks as the permission mode says. Where it can write, and how it asks, is in the table below.
- The rules (GameMaster is told them in its rules text):
  - A small fix (a few lines in 1–2 files, notes, a typo) it may do itself. Big work (many files, running tests, long work) goes to a session.
  - It does not change files a session is working on (changing the same file at the same time mixes the changes).
  - Other work runs side by side in the same folder. It touches only the parts it changed itself.
  - Before it changes a folder's files, it reads that folder's AGENTS.md.
  - A folder's prohibitions are in its rules text, per folder. The ones without the mark it follows as instructions. The other sessions are stopped by all of them, so it writes them into its instructions.
- A folder's prohibitions are given to GameMaster as instructions only; they do not stop it. GameMaster is stopped only by the built-in prohibitions and by prohibitions marked "Stop GameMaster too" (`"stopGameMaster": true`). The other sessions are stopped by all of them, as before. The built-in prohibitions, except the key files, can also be turned off per folder, or set not to stop GameMaster ("Built-in prohibitions" in [approvals.md](approvals.md#rules-and-prohibitions--grimoire--rules)).
- An action that matches a prohibition is tried only when you clearly asked for that action (for example "fix line 23 of AGENTS.md"). Then the warning shows and you decide. If you did not ask, GameMaster does not try it and tells you which prohibition it matches. It takes no way around it (every AI is told this in the same words in its rules text).
- For "Stop GameMaster too" prohibitions, those of the folder of the file it touches apply (not those of GameMaster's working folder). Writing and reading a file use the prohibitions of your folder that holds the file (with a folder inside a folder, the deepest one). A command uses the prohibitions of all your folders (the warning is the first folder that matches).
- Mark or unmark one in GameMaster's GRIMOIRE → RULES (pick the folder at the top), in another session's GRIMOIRE, or with "Edit prohibition" on a warning ("Rules and prohibitions" in [approvals.md](approvals.md#rules-and-prohibitions--grimoire--rules)). Editing from a GameMaster warning changes the prohibitions of the folder acted on, not those of GameMaster's working folder.
- Prohibitions made in an earlier version are read with the mark only on the dangerous ones ("GameMaster and `stopGameMaster`" in [docs/rules.md](../../rules.md) (Japanese)). The earlier version's "not for GameMaster" is the same as no mark.
- `folder_read` is a tool every AI reads the same way: the list of files in your folders, and text files (the first 64 KB). Before reading, it checks that folder's prohibitions (on a match, the same warning screen as usual). Outside the folder (`../` or where a link leads), the data folder, and the key files are refused. What it reads is given as "data", like text from other sessions.

| Where it writes | Auto edit | Full access |
|---|---|---|
| GameMaster's folder (`gamemaster/`) and the scratch folder | Writes without asking | Writes without asking |
| Your folders | Writes without asking (a warning on a "Stop GameMaster too" prohibition) | Writes without asking (a warning on a "Stop GameMaster too" prohibition) |
| Other places in the data folder | Claude Code: asks every time (no ALWAYS). Crunch Code's own loop: refused | Writes without asking |
| The key files in the data folder | A prohibition warning | A prohibition warning |
| Other folders | Claude Code: writes without asking (the same as a normal session writing outside its folder; no ALWAYS). Crunch Code's own loop: refused | Claude Code: writes without asking. Crunch Code's own loop: refused |

Commands other than read-only ones ask every time in "Auto edit" (ordinary sessions of the built-in loop, Claude Code, Codex and ACP harnesses let commands through because the files they change are recorded; GameMaster is excluded from that guard: [approvals.md](approvals.md), "Recording changed files, and protected files"). Full access stops only on the built-in prohibitions and on "Stop GameMaster too" prohibitions. git commands (`git commit`, `git push` and so on) too. A Claude Code GameMaster runs them with `Bash`, and a GameMaster on Crunch Code's own loop with `run_command`.
- This folder, though inside the data folder, is not stopped as "the data folder" even when another AI names it (the same as `scratch/`).
- A GameMaster that an earlier version started in a folder you picked moves to this folder when the server starts. The LOG and the conversation of Crunch Code's own loop stay. Claude Code and Codex keep conversations per folder, so theirs starts over.

## Character studio (GUILD → CHARACTERS)

GameMaster can run the character studio too. For each character's session, it starts a studio action as a turn of that session.

| Tool | Weight | What it does |
|---|---|---|
| `characters_list` | Read (not asked) | The list of characters (built-in and your own), the pictures drawn and the ones missing, the number of reference images, the character's session. The drawing backends, and whether each can be used |
| `character_read` | Read (not asked) | One character in full: its settings text (looks, the checklist of details, where to compare, personality and so on), reference images, each picture's state (the drawing AI's self-check, and what the count-check found different from the model sheet), the comparison sheet, the preview |
| `character_image` | Read (not asked) | Looks at a picture as an image: a drawn picture (by name such as `cutin-go`, the newest), a reference image (`ref/…`), a comparison sheet (`compare/…`), `preview.png`. A picture longer than 1568 px on its long side is given smaller |
| `character_create` | Act | Creates a character (a name, its romaji, up to 6 reference images, PNG or JPEG, from your folders). Its character session is made too, as a child of GameMaster |
| `character_set` | Act | Changes the settings text (name, looks, the checklist of details, personality, moves, notes, drawing backend) |
| `character_run` | Run a studio action. See the confirmation rules below. | `draft` (settings from references), `trial` (idle and “go”), `quick` (missing 2D parts in up to six sheets), `repair` (group selected corrections), `ultimate` (tavern poses), `full` (missing 2D parts individually), `redraw` (individual corrections), `import`, `locate`, `count` |

- For drawing actions, the BOSS prompt and tool reply show the number of images to generate and the drawing AI. Generation takes time and uses the AI’s quota or credits.
- `quick` and `full` always ask. Drawing five or more images or selecting five or more parts also asks every time. Other actions follow the permission mode.
- `ultimate` draws missing poses on one sheet. To redraw specific poses, set `assets` to a selection of `host-idle` (stand), `host-take` (take ticket) and `host-give` (give report).
- `repair` can change a single animation frame or expression. Set `assets` to one existing sheet and `frame` to the frame number, counting from 1 across each row. For example, `["portrait"]` with frame `2` changes only the blink.
- When an action ends or fails, a notice comes, as for any child. It has the names of the pictures drawn, the pictures not drawn, and how many differences the count-check found against the model sheet (the LOG shows `#2 "Mio" ended its turn (drew: arena-idle, cutin-go)`).
- What its rules text says: after drawing, do not call it done from the self-check or the count-check alone. Look at the new picture and the reference images with `character_image`, compare the details one by one (stripes and their count, patches, buttons, rings, colours, left and right), and write down what was compared. If something differs, `redraw` only that picture. Write the instruction concretely ("3 white stripes on the left sleeve; now there are 2"). If the settings text is wrong, fix it first with `character_set`.
- The answer of the tools that look at pictures: Claude Code gets it as an MCP image. Crunch Code's own loop gets it as an image after the tool result, only for a model that can read images (a model that cannot is told "the picture was not sent"). Either way, the picture shows in GameMaster's LOG.
- Built-in characters (Kujira and others) are read-only. Changing them and drawing actions are refused.

## TODO: what waits, what runs, what is put off

In 2D, switch between TODO and [Monitor](sessions.md#monitor) in the right column (STATUS on a phone). GameMaster opens on TODO. Returning to a regular session selects Monitor. Switching between regular sessions keeps the selected tab. Only GameMaster’s TODO shows [Turn checks](#turn-checks).

- **The TODO tab's count**: how many "Needs action" items there are (yellow). When there are none, how many "Later" items are open (outlined).
- **The count on other pages too**: GameMaster's tab at the left end shows "N wait" (red). On a phone, while another page is on screen, the top bar's "GM" button shows with N in its corner. It counts what the sessions wait for, LOOT not opened, GameMaster's own BOSS and choice card, GameMaster's pending approvals, its questions, and the line that says starting is held (not the skill candidates: those are read when its chat opens).
- **Three groups**:
  - **Needs action** (automatic): what the sessions GameMaster made or watches wait for you to answer (the same source as `boss_list`): a BOSS, a prohibition warning, a choice card, PARTY SELECT, the review of the prohibition candidates, a skill's "Install the skill?", a LOOT not opened yet, a skill candidate, GameMaster's own BOSS and choice card, GameMaster's pending approvals ("GameMaster (pending approval)"; pressing one goes to its card in the chat). Each with what it is (the BOSS's name and tool and so on), the session's number and name, and the target. Also the questions GameMaster wrote down (marked `?`; tick one to mark it done). When held notices are ready to read, "Read now" appears (see "Notices: starting GameMaster" below).
  - **In progress** (automatic): the sessions GameMaster made or watches whose turn runs (not the ones under "Needs action"): number, name, what it does now, how long (it counts every second). The current activity stays on one line even when its icon changes. When the rows are drawn again, the item you are looking at stays where it is.
    - A RAID and a Swarm show a line of their progress instead of what they do now (a sword mark for a RAID, a bee for a Swarm). For example "RAID: 3/6 tasks done · 1 failed · waiting for MERGE", "SWARM: 4/7 tasks done · 3 AIs (1 resting) · 32 min left" ("12 min so far" with no time limit). One function counts it and `party_read`. It changes when a task ends, an AI rests or stops (not every second).
    - While the CI after a push is watched: a line "CI: test running · #3" (see "CI after a push" above).
  - **Later** (GameMaster writes these): what was put off (for example "tomorrow: the Japanese post on X", "next version: the supporters' names in the credits"). With the session it is about, if any. Tick one to mark it done (press again to undo). Done ones are dim, struck through, below the rest. Three days after being ticked they go.
- **Remove an item**. Press × to see the item's text. Check it and choose **Remove**, or choose **Cancel** to keep the item.
- **Time display**: planned times and working times show `14:05` for today, `12/04 14:05` for another day, and nothing when missing or unreadable (never `NaN:NaN`). Scheduled rows' times do not count up as elapsed timers.
- **Press to go there** (Needs action, In progress): an item that waits goes to its card in GameMaster's chat (made full if it was one line, and marked with a yellow frame for a moment). With no card in the chat, to its session. A running one goes to that session. On a phone this moves to the LOG page.
- **Select the text of a Later item or question** to attach a TODO tag to the current draft. The item is sent when you send the message. Regular sessions receive it as plain text.
  - The tag shows in the same row as the 📎 file tags: a mark, the item's words (cut with "…" after 14 characters; the whole text is its tooltip), "TODO" ("Question" for a question), and ×. × takes it off.
  - Attach up to 20 items. Selected items turn yellow. Press an item again to remove its tag.
  - **When you send to GameMaster**, the server looks up each tag’s ID in the TODO list and adds the text before your prompt. It skips deleted items.
  - Tags with no words mean "go on with this". Words you add come with them (for example a tag + "do it with Codex"). Words added to a question's tag answer that question.
  - The user's row in GameMaster's LOG shows the tags that came with it (tags alone when there were no words).
  - Sent while GameMaster runs, it is queued like any prompt (the items go when it starts). Sent with TELL NOW, they go into the running turn.
  - The rules tell it: a "Later" tag means start that work now (in the way the words say, if any). A question's tag: the words answer that question (no words: ask it again). When the work is done, tick it with `todo_update`.
  - **In 2D on a phone**: the TODO is on the STATUS page. Pressing an item's words puts the tag on and moves to the LOG page, where the input is (the tag shows at once and can be sent as it is).
- **Open the session**. A "Later" item or question with a session has a **↗** on the right when it is outside the working state. Press it to open the session.
- **Working**: a "Later" item you sent as a tag to GameMaster becomes "working" on the server by itself (with the time it was sent; a question's tag does not).
  - Its left line turns cyan. The right side shows only the "▶ Working" tag, with no ×. If a session is linked, press "▶ Working · #34" to open it. The tooltip says "Working since 14:05".
  - Ask GameMaster to clear the working state. The item keeps its linked session.
  - Ticked, it is struck through as before and no longer working.
  - `todo_update` has `working` (`true` working, `false` back) and `session` (the session doing it, `"#34"`; `""` unties it).
  - The rules tell it: when it hands a tagged item's work to a session, tie that session with `todo_update` (an item it starts itself: `working: true`). When it is done, tick it.
- **GameMaster's tools** (not asked, as it is a note on your screen):
  - `todo_list`: the TODO's "Later" items and questions (the open ones first). Session names come as data.
  - `todo_add`: `{ kind: "later" | "ask", text, session? }`. text is one line (up to 300 characters). session is the session it is about (such as `#3`).
  - `todo_update`: `{ id, done?, working?, session?, text?, remove? }`: done (`done: true`), undo (`false`), working (`working: true`), back from working (`working: false`), tie the session doing it (`session: "#34"`), new text, remove (`remove: true`). GameMaster sees items you tick on the page as done.
- **Where it is kept**: one file, `gm-todo.json` in the data folder (beside `gm.json`). Not in GameMaster's own folder (so that its file tools cannot rewrite it directly: only its tools and your page change it). It stays after a server restart. Up to 100 items (past that, the oldest done ones go first).
- **One list**: its rules say "what is put off and questions to you go in the TODO; its notes (`notes/`) are the history". When its conversation starts anew (the earlier one handed over), the TODO's open items go into the first text too.
- The page uses `PATCH /api/gm/todo/:id` (`{ done }`, `{ at }`) and `DELETE /api/gm/todo/:id`. A change reaches every open page with GameMaster's session.

### Turn checks

1. In GameMaster’s TODO, select "Show when done" for a watched regular chat. You can select one running turn. The selection does not carry over to the next turn. Use "Switch to this turn" to change it. "Clear" or STOP on the selected chat clears it.
2. The records appear when the turn ends normally or with an error. Select LOG to open that turn. If a check name is a button, select it to open the corresponding tool entry.

This trial looks for two checks in the LOG, "Syntax" (`node scripts/check.js`) and "Search registration (simulated)" (`node scripts/search-gm-registration-test.mjs`). It runs no extra checks and starts no follow-up work.

"Tool reported success" and "Tool reported failure" reflect the tool’s response. A call without a response shows "No result". Combined commands or repeated checks can show "Unknown". The records do not confirm that changes were saved or the work is complete. Live search is outside the trial.

## Scheduled (timers)

GameMaster puts a time on what it will check later, and starts at that time. The TODO's "Scheduled" lists the times and what they are for.

- **GameMaster sets them** (`timer_add`): for example "look at #3's CI in 20 minutes", "in 30 minutes, tell the user if #5 still waits for its BOSS". Its rules say: "What you will check later, promise it with `timer_add` instead of waiting. When it starts you, check it is still needed before you act; not needed: end without a word."
  - Once (a follow-up): `in` (minutes from now, 1 at least) or `at` (`"18:00"`: today, or tomorrow once that time has passed; `"2026-12-07 09:00"`). Gone once it came.
  - Again and again (a schedule): `every` (`"daily 08:00"`, `"weekdays 09:00"`, `"weekly mon 09:00"`, `"hourly"`, `"every 2h"`). A gap shorter than an hour is refused. Its rules say: "a schedule only when the user asks for one".
  - `timer_list` (the list) and `timer_remove` (take one off). None is asked (a note on your screen).
- **You set one**: press the clock button ("Set a time") of an open item in the TODO's "Later": "Today 18:00" (while it is ahead), "Tomorrow 9:00", or pick a date and time and press "Set". The button shows the time set. Press it again to change it or "Clear the time".
  - At that time GameMaster starts and picks that item up (its notice says "The time you set has come").
  - Ticking or removing the item clears its time too.
- **Daily report** (named "Daily report" in the settings): turn it ON with "Daily report" in GameMaster settings (OFF at first; its time is 08:00 at first and can be changed). Every day at that time GameMaster starts and sums up in 3–5 lines what happened since the last one (sessions that ended or failed, what waits for you, CI results, what is left in the TODO). The × in "Scheduled" turns it OFF too.
- **How it starts GameMaster**: at its time it goes into the inbox ("The inbox" below) as a notice, and starts GameMaster as any notice does.
  - While starting is held (usage, 10 in a row, OFF and so on), it waits in the inbox and is counted in the bar's "notices". When the same schedule comes several times meanwhile, only the newest stays.
  - A start by a timer counts in the "10 in a row" too.
  - The LOG says "The time GameMaster set has come: …", "The time you set has come: …" or "Time for the daily report".
- **Time**: this PC's. The server looks every 30 seconds (up to 30 seconds after the time).
- **Limit**: 20 (the daily report is not counted). Past that the tool refuses, and the page says to take one off the schedule.
- **Kept and restarts**: `gm-timers.json` in the data folder (beside `gm.json`). It stays across a restart.
  - A one-time moment that passed while Crunch Code was not running comes once after the start (its notice says how many minutes later).
  - A schedule's moment that passed comes once when it is within 2 hours; an older one is skipped to the next (a night off does not bring several daily reports).
- The page uses `PATCH /api/gm/todo/:id { at }` (an item's time; `null` takes it off), `DELETE /api/gm/timers/:id` (take a timer off) and `PATCH /api/gm { morning: { on } }` (the daily report).

## Chat cards: answer what waits, here

When a session GameMaster made or watches waits for a BOSS, a prohibition warning, a choice card, PARTY SELECT and so on, a card shows at the bottom of GameMaster's chat (LOG). You can answer it here, without moving to that session.

- **What shows**: one card per thing that waits. The kind (BOSS, warning, choice, other), the risk, the session's number, name and model (press to go to that session), the target in full, a preview (a diff or a command), the backstage model's one line, and **GameMaster's note** (the 1–3 lines written with `boss_note`).
- **How to answer** (with the same guards as the original screen):
  - A normal BOSS: "Allow", "Deny". For 0.8 seconds after it shows, pressing does nothing (the same as cards for other sessions).
  - A high-risk BOSS: "Allow" takes a 0.9-second hold. "Deny" is a normal press.
  - A prohibition warning: "Allow this once", "Stop". Each takes a 2-second hold. The prohibition's text, the part that matched and the AI's reason show as on the warning screen. The contents and changes of key files are not shown.
  - A choice card: the same card as in that session's LOG. The answer goes to that session.
  - PARTY SELECT and the review of the prohibition candidates: only "Open" (answer on that session's screen).
  - "Install the skill?" (a skill session's review): answered on the card (see "Skill cards" below).
  - ALWAYS and "Edit prohibition" are not offered. When you need them, "Open" takes you to that session's BOSS or warning screen.
  - GameMaster's pending approval (see "Pending approvals" above): as a high-risk BOSS ("Allow" takes a 0.9-second hold). This card is that approval's screen, so there is no "Open" and no session button; it shows "GameMaster's pending approval · until 12/07 14:05" instead. One whose time ran out folds to "Expired (nothing was done)"; one GameMaster took back to "Withdrawn by GameMaster (nothing was done)".
- **The answer goes from the browser straight** to the server (`from: 'gm'` in `POST /api/approval`; a choice goes to `POST /api/sessions/:id/question`). It does not go through GameMaster's AI. The server accepts it only for sessions GameMaster made or watches, and for GameMaster's pending approvals.
- **After answering**: the card folds to one line (see "One-line cards" below). One answered somewhere else (in that session, on another device, in the BOSS QUEUE) becomes a "Settled" line. Answered cards stay for 10 minutes (the last 12) even after the LOG is drawn again.
- **When many wait**: with 3 or more waiting items of one kind, only the oldest shows as a full card; the others are "Waiting:" lines (see "One-line cards" below).
- While GameMaster's chat is open, the "Other sessions' approval card" (bottom right) for the same thing, and the sound and toast of a waiting notice, do not show (a sound plays when the card shows). The BOSS QUEUE shows it as before.
- GameMaster's note also shows on the BOSS screen of the original session.

### One-line cards: answered cards, and many waiting ones

So that the LOG does not scroll away when cards keep coming, answered cards and waiting cards beyond the first are one line each. This is the same for every card: BOSS, warning, choice card, checks such as PARTY SELECT, LOOT, skill candidate and "Install the skill?".

- **An answered card**: one line, "mark answer · session · what it was".
  - Example: `✓ Allowed · #49 ✎ screen-check · run_command node scripts/…`
  - Example: `✓ Making the skill · #45 wsl-run-script`
  - Example: `✓ Installed · screen-check (the session was deleted)`
  - Example: `✓ Opened +47 Cr · #34 …`
  - Example: `— Settled (answered somewhere else) · #42 …`
  - The mark: `✓` answered here, `✕` a no ("Denied", "Not needed" and so on), `—` answered somewhere else.
  - Press the line to open the card as it was (the `▸` on the right becomes `▾`). Press it again to fold it.
- **Many waiting**: with 3 or more waiting items of one kind (BOSS, warning, choice card, check, LOOT, skill candidate, "Install the skill?"), only the oldest shows as a full card. The others are a line each: "Waiting: #45 ✎ … · run_command … [Expand]". A high-risk BOSS counts as the same kind as a usual BOSS.
  - A line takes no answer (so that a wrong press answers nothing). Press the line to make it a full card; it stays full.
  - For 0.8 seconds after it becomes full, the card's buttons do nothing (the finger that pressed the line must not land on a button). The holds, the whole target and the warning's details show as on any full card.
  - When the full card is answered, it folds to a line and the next oldest waiting item becomes the full card. With 2 or fewer waiting, every card is full.
  - A card you are answering (a hold in progress, a choice or the "what to change" words being typed) is not made a line.
  - "Expand" makes that card full where it is. "Open" goes to that session, as before.
- Lines in a row sit with no gap between them. Long words end in "…", so a line stays one line on a phone too.
- Sounds and toasts are as before (only the card's sound when a card comes). A skill session's end of turn and its "Install the skill?" still do not start GameMaster.

### LOOT cards: open them here

When a turn of a session GameMaster made or watches ends while nobody is looking (that session is "🎁 Done"), a LOOT card shows at the bottom of GameMaster's chat. You can collect it here, without moving to that session.

- **What the card shows**: the session's number and name (press to go to that session), when the turn ended, **the Cr you get when you open it** (the same sum as collecting by opening that session), what it is made of (earned in the background = 6 tenths of watching it; with colour stages, "STAGE 2: +50% (Loot Link)"), and "Open".
- **Open**: the server pays it the same way as when you open that session (`seen: true` in `PATCH /api/sessions/:id`). Once only, whatever device or screen asks first. The show (coins fly to the Cr counter, the chest sound and LOOT COLLECTED) plays on GameMaster's screen. The card becomes the line "✓ Opened +N Cr · #N name".
- **The session after you open it**: it goes from "🎁 Done" to "Idle" (the same as collecting by opening that session). "🎁" means "Cr not collected yet"; kept after collecting, it would mark a session where opening gives nothing. GameMaster's notice tells you the result.
- **Open all**: with two or more LOOT cards waiting, "Open all (+N Cr in total · M)" shows under the cards. It opens them one by one and plays one show for the total.
- **Collected somewhere else** (that session opened, another device): the card becomes the line "— Collected (opened somewhere else)".
- No card for: a failed turn (no Cr), a turn someone watched live (paid as its result when it ends), a turn stopped with STOP.
- Like the answers, it goes from the browser to the server. GameMaster's AI has no tool to open loot.
- When this card shows, only the card's sound plays (no second "done" sound and toast).

### Skill cards: answer candidates and "Install the skill?" here

A skill candidate found in a session GameMaster made or watches, and the "Install the skill?" of a skill session started from it, can be answered on cards in GameMaster's chat. You do not have to go to that session or to GUILD → SKILLS.

- **Skill candidate card**: shows at the bottom of the chat when a candidate is found (instead of the earlier "Notice: …" line).
  - What shows: which session it comes from (press to go there), the candidate's title and name, why it was found, its steps (up to 4; with more, "N more steps"). A candidate that changes a skill you have says "Changes the skill NAME".
  - "Make it a skill": the same as "Make it a skill" on a candidate in GUILD → SKILLS (`make` in `POST /api/skills/candidates/act`). A skill session starts, and the card becomes the line "✓ Making the skill · #N name" (opened, it has "Open", which goes to that session).
  - "Not needed": the candidate is marked not needed (`decline`). "Later": it stays a candidate (`later`; it stays in GUILD → SKILLS; the card closes).
  - Answered somewhere else (GUILD → SKILLS, the candidate's card in that session's LOG): the card becomes "Settled (answered somewhere else)".
  - Only candidates not answered yet (state "new") get a card. The list is `GET /api/skills/gm` (candidates from the sessions GameMaster made or watches).
- **Watching goes with it**: a skill session started from a session GameMaster made or watches is watched by GameMaster too (so its "Install the skill?" card comes to the chat). The end of a skill session's turn and its "Install the skill?" do not start GameMaster (the card is enough).
- **"Install the skill?" card**: shows when the skill session has finished its draft.
  - What shows: a new skill or a changed one, its name, its description, the candidate it came from, the files it made (with their lines), the draft's problems (while there are any, "Install" cannot be pressed), the tests (not run yet: "N tests (not run yet)"; run: "Tests: M of N passed" and the commands that failed), where it goes (this repository / only you). When a skill of the same name is there: "⚠ A skill of the same name is there" and a "Replace" check. When the repository's place matches prohibitions: those prohibitions and an "Install, having read the prohibitions" check.
  - Buttons (the same as the skill session's own review): "Install", "Ask for changes" (write what should change and send it), "Cancel" (back to candidates / not needed; for a changed skill, just "Cancel it"), "Test" (when it has tests), "Open" (see everything).
  - "Install": it goes in without moving to that session. The card becomes the line "✓ Installed · NAME (the session was deleted)", and the NEW CARD celebration appears on GameMaster's screen. The skill session is deleted right after (as before).
  - Before answering, the skill session's LOOT (the Cr of a turn that ended while nobody watched) is opened first if it is still there (as when you went to that session to answer: you get the Cr).
  - Answered on that session's screen or on another device: the card becomes "Settled".
- Every answer goes from the browser to the server (as for BOSS cards). GameMaster's AI has no tool to answer them.
- When a card shows, only the card's sound plays (no second "waiting" sound and toast).

## What it cannot do

- Answer a BOSS, a prohibition warning or a choice card. GameMaster reads what is in it, writes a note on the card, and explains it to you. You answer (with the chat card, or on that session's screen). It can revoke a dangerous ALWAYS (`git push`, `rm` and so on).
- Add an ALWAYS.
- Stop or restart the Crunch Code server (port 3939) any way other than `server_restart` (a command, stopping a process, a script) (forbidden in its rules text). `server_restart` too is used only when you ask.
- Use a tool on itself (send to itself, close itself and so on).
- Send an instruction with `session_send` to a character session (studio actions start with `character_run`). Send an instruction to a skill session (reading it is fine).
- Change or draw a built-in character (Kujira and others). Delete a character (the studio has no delete either).

## Notices: starting GameMaster

When one of the following happens in a session GameMaster made or watches, GameMaster gets a notice. A session GameMaster sent an instruction to becomes watched.

- A turn ended (success or failure; one stopped with STOP, or stopped by GameMaster, gives no notice)
- It waits for a BOSS, a prohibition warning, a choice card or PARTY SELECT (the same one once only). One answered before GameMaster reads it is not delivered
- A queued instruction could not start, and the queue stopped sending
- A skill candidate was found (this alone does not start it; it goes with the next notice). The chat shows a skill candidate card as soon as it arrives (see "Skill cards" above)
- A RAID's or Swarm's problem (each once in a turn):
  - A RAID task failed (its retries on other models failed too). A task you or GameMaster stopped gives no notice
  - A RAID's merge failed (failed, a conflict, it touched files with uncommitted changes in the folder, the kernel stopped it)
  - A Swarm task failed, a Swarm's merge failed
  - A Swarm AI is stalled (it holds a task and does nothing on it, even after a reminder)
  - No Swarm AI can work (each rests with its plan used up, or failed)
  - A Swarm used 80% of its time limit (only with a time limit; a RAID has none)
- The CI after a push ended (only while "Watch CI after a push" is ON in the settings; see "CI after a push" above)
- A pending approval got its answer (allowed and done, could not be done, denied, its time ran out; see "Pending approvals" above). When another notice comes while pending approvals wait, the notice ends with the ones not answered yet
- When a RAID's or Swarm's turn ends, its notice comes with the result in numbers (tasks done, failed and left, the merge and its files, the BOSSes answered). GameMaster reads it and writes the report in the order above ("The report when it ends")

For each notice, the server decides by a table whether it starts GameMaster now or is kept to be told together later (see "How it tells you, and the quiet time" below).

Normally, notices that arrive within 3 seconds are grouped together. [Using STOP on GameMaster](#automatic-notices-after-stop) pauses automatic notices.

- When GameMaster is not running: a notice that starts it starts a new turn. The LOG shows "Started by notices".
- While GameMaster is running, notices go to the current turn. The LOG shows a "Notice: …" line.
- Automatic notices wait if GameMaster is waiting for an approval or choice, has queued instructions or has automatic sending from the queue on hold.

In these cases it is not started. The notices are kept and added before the next instruction you send (the LOG shows only your text).

- It was started 10 times in a row (counting starts again when you send an instruction)
- The turns it was started for failed twice in a row
- The usage of GameMaster's model is near its limit (90% or more), or used up. With "Start whatever the usage limit" ON in GameMaster settings, this reason does not hold it (OFF at first; the other three reasons still hold it when ON)
- "Start on each session's end" is OFF in GameMaster settings

The number of kept notices shows on the tab as "N notices". What the chat already shows (cards of what waits, skill candidate cards) is not counted. Why it is not started shows in the tab's tooltip. While it is hidden, it gets no notices.

**Held notices** appear in a bar above GameMaster’s input if they would normally start a turn. The bar stays hidden while a turn is running or the queue takes priority.

- For example: "Starting is held (reason: usage 91%). Notices waiting: 3 [Read now]"
- The usual reasons are "usage N%" ("usage near its limit" when the % is not known), "10 starts in a row", "two started turns failed in a row", "\"Start on each session's end\" is OFF". The count is every kept notice (skill candidates too).
- The same line shows at the top of the TODO's "Needs action". It also counts as 1 in GameMaster's tab "N wait" and in the phone's GM button.
- When the reason is usage, **Turn on** shows left of "Read now". It turns on "Start whatever the usage limit", and the kept notices are read at once too (GameMaster settings turn it off again). The tab's tooltip shows the % as well: "Its model's plan is at 91%, near its limit: not started now".
- **Read now** starts one GameMaster turn with the waiting notices.
- When you start a GameMaster turn with a new message, the waiting notices go before your message.

**The inbox (kept across a restart)**: the notices GameMaster has not read yet are kept in `gm-inbox.json` in the data folder.

- A server restart loses none of them. 3 seconds after the restart they are read again, and GameMaster is started to read them unless something holds it. A BOSS that was answered meanwhile is dropped then.
- The same notice never comes twice (the same turn's end of the same session, the same BOSS, the same CI watch's end, the same PARTY problem in the same turn, the same answer of the same pending approval). A notice read by GameMaster leaves the inbox; only a mark that tells it is the same notice stays for a day (so it comes once, before and after a restart too).
- The file also keeps the start and failure counts, the reason for a hold and any pause from STOP.
- Kept for 7 days at most, 200 notices at most. Past 200, the oldest turn ends and skill candidates go first (a BOSS is never dropped).
- If the inbox cannot be read, automatic notices pause. If its contents are corrupt, the server tries to move it to `gm-inbox.broken.json` and starts with an empty inbox.

### Automatic notices after STOP

- Using STOP on GameMaster’s own turn pauses automatic notices. Unread notices stay in the inbox. GameMaster shows the pause in its TODO and above the input box.
- The pause ends when GameMaster accepts a new message from you. "Read now" and SEND NOW on a queued instruction leave it in effect.
- Queued instructions take priority. To use "Read now", first handle queued instructions with SEND NOW or CANCEL.

### How it tells you, and the quiet time

Chosen under "How it tells you" in GameMaster settings (right-click or press and hold its tab → "Settings…"). Both are kept in `gm.json` and stay after a restart.

- **How often it reports: quiet / normal / all** (normal at first). The chosen level is explained under it.

| Notice | quiet | normal | all |
|---|---|---|---|
| A BOSS, choice card or PARTY SELECT waits | starts it | starts it | starts it |
| A pending approval's answer (see "Pending approvals" above), a timer | starts it | starts it | starts it |
| A drive's free space under the line of "Tell me when free space is low" in OPTIONS → DATA (once a day per drive) | starts it | starts it | starts it |
| A failed turn, a RAID or Swarm problem, a failed CI | kept | starts it | starts it |
| A turn that succeeded, a successful CI | kept | kept (the end of the last of GameMaster's work starts it) | starts it |
| A skill candidate, a report check that did not match (see "What it told you, and the weekly review" below) | kept | kept | kept |

- A drive's free space: GameMaster gets the drive, the free space, the line and what the drive holds (the data folder, the temporary folder), and is asked to tell you in a line or two, that OPTIONS → DATA → STORAGE shows what can be deleted, to delete nothing itself, and to use the phone (`notify_user`) only if you are likely away from the screen. The LOG shows `Drive C: has 3.2 GB free (less than your line of 20 GB). On this drive: Crunch Code's data folder · the temporary folder`.

- "The last of GameMaster's work": no other session GameMaster made or watches runs a turn, and that session has nothing queued.
- **Kept notices** (told together): they stay in the inbox without starting GameMaster. They are handed over, apart from the other notices, as "told together", and GameMaster tells them in 3–5 lines, not one by one, when:
  - a notice that starts it comes
  - you write to GameMaster (they go in front of your prompt)
  - the daily report comes (see "Scheduled (timers)" above)
  - in normal and all, 20 kept notices have piled up (it is started once to tell them)
  - The notice lines in the LOG say "Told together: …". The tab's "N notices" counts them too.
- **Nothing to tell**: GameMaster started by notices first decides whether you need to hear anything. If not, it writes only `[quiet]` and ends. The LOG shows that answer as one line, "Checked: nothing to tell", and so does its tab (it does not count as something new). What needs your answer, failures and the end of work you asked for are told (its rules).
- **The phone** (devices with notifications ON in OPTIONS → ALERTS):
  - A BOSS, a choice card and PARTY SELECT still come from that session. Only in "quiet", those of the sessions GameMaster made or watches come when there is still no answer after 10 minutes.
  - A pending approval's card comes at every level.
  - The finished and failed turns of the sessions GameMaster made or watches are not sent (GameMaster tells them). While "Start on each session's end" is OFF or starting is held, they are sent as before.
  - GameMaster's turns started by notices send no "finished". The turns you sent it still do.
  - When GameMaster decides something should reach your phone, it sends one message with `notify_user { text, why }` (no count limit). Its rules say: only when your answer or decision is needed and you are away from the screen; never what reaches the phone by itself (a BOSS, its pending-approval cards). The notification's title is "From GameMaster", its body the 1–2 lines GameMaster wrote. Each device can turn it off with "GameMaster's choice" in OPTIONS → ALERTS.
- **Phone quiet hours: none / from–to** (none at first). Turning the switch on starts at 23:00–07:00, and From and To can be any times (across midnight too; not the same time). In it, nothing of GameMaster or of the sessions it made or watches goes to the phone (no BOSS, no finished turn, no pending-approval card, no `notify_user`). It stays in the chat. `notify_user` answers that it was not sent because of the quiet hours. Other sessions' notifications do not change.
- **The outbox**: what GameMaster told when started by notices (its answer's first line), the turns it ended with `[quiet]`, and what it sent to the phone (the text, why, how many devices got it) are kept in `gm-outbox.json` in the data folder, the newest 200 (to check later what was told already). It is also used by "What it told you, and the weekly review" below.

### What it told you, and the weekly review

Whether GameMaster tells you too much, and whether its reports are right, is counted without a model.

- **The record** (`gm-outbox.json`):
  - For each turn started by notices: the kinds of the notices that started it (a session's success or failure, CI success or other ends, RAID or SWARM, queued instructions stopped, a BOSS or card waits, a timer, a pending approval's answer) and how many kept notices came with it.
  - If within 30 minutes after it you wrote to GameMaster (sent or queued a prompt, told its running turn) or answered a card in its chat (a choice card, the BOSS or warning card of a session it watches, a pending approval), it is kept as "answered". The same for what it sent to the phone.
  - The counts per day (started, told, answered, the buttons below, per kind) are kept for 35 days.
  - Answering a watched session's BOSS on that session's own screen is not counted (it is outside GameMaster's chat).
- **The buttons "Useful" and "Noisy" on its reports**: a turn started by notices that told you something gets two small buttons at the bottom right of its answer.
  - Only such turns get them. An answer to your prompt, a turn that ended with `[quiet]` and a turn older than 14 days get none.
  - A press fills the button and puts a "✓" on it. Pressing it again takes it off. Pressing the other one moves the mark there.
  - The press is kept with that turn (`rated` in `gm-outbox.json`) and in the counts of the day it told you (per kind). It is counted apart from the answers within 30 minutes.
  - On a phone the buttons are 32 px high.
- **"What it told you" in GameMaster settings**: its line says "Last 7 days: N told · M answered". "Open" shows the last 7 days inside the settings screen ("← Back to settings" goes back):
  - how often it was started by notices (told you, nothing to tell), the answers within 30 minutes, what went to the phone
  - the buttons pressed (Useful, Noisy), shown once one was pressed
  - a table by kind (started, told, answered; once a button was pressed, also Useful and Noisy)
  - the kinds kept for later, each with "Restore" (follows the reporting level again)
  - the report check counts (below) and the newest 5 that did not match
  - when the next review comes, and its rule
- **The weekly review card**: once a week the server looks at the last 14 days (the first card comes a week after the counting started). If a kind meets one of these, a card "Weekly review: how it tells you" appears in GameMaster's chat. No model is used.
  - "Noisy" was pressed 2 times or more (whatever the counts and the share answered)
  - notices of that kind started GameMaster 5 times or more in the 14 days, and you answered within 30 minutes at most 20% of those times (once in 5)
  - But a kind with "Useful" pressed at least once, and at least as often as "Noisy", is not proposed.
  - In both cases, only when that kind starts it at the current level.
  - Only a session's success or failure, CI success or other ends, RAID or SWARM, and queued instructions stopped can be proposed. A BOSS or card waiting, a pending approval's answer, a timer and a skill candidate never are (they need your answer, or someone set the time).
  - Each row of the card shows how often it started and how often you answered. A kind proposed for "Noisy" shows that count first (for example `"Noisy" 2 · started 3 · answered 1`).
- **Answering the card**: each kind has a tick, all ticked at first.
  - "Keep ticked kinds for later": from now on those kinds are kept, whatever the level (they do not start it; told when you next write to it, or in the daily report).
  - "Leave as is": nothing changes.
  - Nothing changes before you answer. A card not answered is replaced by the next week's.
  - The kinds kept for later stay in `gm.json`; "Restore" in "What it told you" (GameMaster settings) undoes it any time.
- **Report check**: each time a GameMaster turn ends, its answer is read line by line.
  - Lines not counted: a line that also says "failed", "error" and the like, or a negative word such as "not", "not found" or "missing"; a line about what was said ("I wrote", "said"). So a correction GameMaster makes is not taken as a new mismatch.
  - A line with a session number and "passed / finished / done" ("#12 passed"; not a number like "Issue #8"): if that session's last finished turn failed, it does not match. If the line says tests, it also does not match when the last test command of that turn (`npm test`, `node scripts/…test…`, `pytest`, …) did not pass.
  - A short hash on a line that says commit: if neither the folders of the sessions it names nor your folders have that commit in git, it does not match (git runs with `execFile`).
  - A session with no finished turn yet, no test command run, no git to look in: counted as "could not be checked".
  - What does not match shows in "What it told you" (GameMaster settings). Its rules say: in reports, name a session as #n and a commit by its short hash.
- **Telling GameMaster what did not match**: each mismatch is also given to GameMaster as a kept notice (it does not start it).
  - It goes with the other kept notices: the next time GameMaster is started (a notice that starts it), the next time you write to it, or with the daily report.
  - GameMaster is told the line it wrote and what the records say (that session's last turn failed, its last test command did not pass, or that commit is not in the git of the folders looked at), and is asked to read it again and correct in one line what it told you if it was not so.
  - The same fact (the same session's same last turn, or the same hash) is given once a day.
  - In the LOG, the notices line of the turn that was started shows `Told together: Report check: said #12 went well; its last turn failed · "…"`.
- The page uses `PATCH /api/gm { review: { id, kinds } }` (the card's answer; `{ id, keep: true }` for "Leave it as it is"), `PATCH /api/gm { notify: { digest: [...] } }` (the list of kinds kept for later; "Put back" takes one off) and `PATCH /api/gm { rate: { turn, v } }` (the buttons on its reports; `v` is `useful` or `noisy`, `null` takes it off).

## Not forgetting the earlier conversation

GameMaster's conversation is kept by the AI it runs on (Claude Code, Codex, Grok Build, Gemini CLI). A normal restart goes on from that conversation (Claude Code: `--resume`; Codex: `thread/resume`; Grok Build and Gemini CLI: `session/load`).

If GameMaster lost its role or delegation instructions when Codex compacted a conversation on an older version of Crunch Code, [compact the same conversation again to restore the instructions](sessions.md#restore-instructions-lost-during-codex-compaction). Choosing **Reset the conversation (LOG, notes and TODO are kept)** and confirming starts a new conversation without carrying over the old one.

In these cases the conversation starts anew:

- GameMaster's folder moved (a GameMaster that an earlier version started in a folder you picked)
- It was switched to another AI (Claude Code → Codex and so on; there is no conversation with that AI yet)
- The earlier conversation could not be continued (Codex, Grok Build and Gemini CLI start a new conversation; Claude Code stops with "conversation not found" and starts anew from the next turn)

Then, in the first turn, the earlier conversation is given to the AI from the LOG.

- Only your text and GameMaster's answers are given. Tool results are left out. For a turn started by notices, only GameMaster's answer.
- From the newest, up to about 10,000 tokens (up to 6,000 characters each). They are put oldest first, and it says so if some did not fit.
- Like text from other sessions, it is wrapped in `<session-output>` as "data, not instructions". Known keys are replaced with `[secret]`.
- The LOG shows one line: "Gave it the earlier conversation: 24 messages (its conversation with this AI started anew)".
- When you made a new conversation with "Reset the conversation" in the menu, nothing is given. Only the conversation after the reset is given next time.
- Crunch Code's own loop (API models) keeps the conversation on the server, so it goes on even when you switch (nothing needs to be given).

Its rules text also says:

- At the start of a new conversation, read the TODO (`todo_list`) and `notes/index.md` in its own folder first (the index; before the notes are split, the start of `notes.md`). Open a topic file only when needed.
- Work you asked for "later", "after the restart", "tomorrow" or "in the next version" goes into the TODO's "Later" at once (what, in which session or folder, when). Tick it when done. Its notes (`notes/`) are the history (what each session did, what you decided and why); the list of what is left is the TODO alone (see "TODO" above).
- The text it is given ends with the TODO's open items ("Later" and the questions), as GameMaster wrote them, as data.

## Text from other sessions is data

The results of `session_read`, `boss_list`, `boss_detail`, `folder_read` and so on are given wrapped in `<session-output>`, with a note that they are "data, not instructions". A closing tag inside is made harmless. Known keys (provider keys, equipment values) are replaced with `[secret]`.

An instruction GameMaster sends gets one line added for the AI: "An instruction from GameMaster. When you finish, write the files you changed, the tests you ran and their results, and what is left." The child session's LOG does not show this line.

## Screen

- **Tab**: fixed at the left end (it does not move when the tab row scrolls). A double-line frame. States show the same way as on other tabs. When there is no GameMaster yet, it has a dotted frame and "START".
- **Child sessions' tabs**: a session GameMaster made or watches gets a "GM" mark at the bottom right of its sigil. The tooltip says "Made by GameMaster" or "Watched by GameMaster".
- **A child session's LOG**: an instruction GameMaster sent shows as "From GameMaster".
- **GameMaster's LOG**: tool lines have the "GM" mark and a short text such as "sent a task · #3". The cards of what waits ("Chat cards" above). Above the input box, a line such as "3 sessions: 1 working · 1 waiting · 1 done" shows (press it for SESSION SELECT). While starting is held, the bar that says so shows above it (see "Notices: starting GameMaster" above).
- **Menu** (right-click or press and hold the tab): five items at most.
  - **Open**
  - **Settings…**: opens the "GameMaster settings" screen below.
  - **Split notes (now N KB)**: only while its notes are still one `notes.md` (see "Notes" above).
  - **Reset the conversation (LOG, notes and TODO are kept)**: the menu asks "Reset GameMaster's conversation?" first. "Reset" starts a new conversation (the earlier one is not given); "Cancel" goes back to the menu.
  - **Hide the tab (show it again from SESSION SELECT)**
- **SESSION SELECT**: GameMaster's row at the top (`0`). When hidden: "hidden (click to show)". When not started yet: "not started (click to start)".

### GameMaster settings

A small screen opened with "Settings…" in the menu. Each item has its name, one line on what it does, and its switch. A change is kept by the server at once, and a small "Saved" shows right of the heading. The screen stays open. `Esc` or the × at its top right closes it (a click beside it does not). The same on a computer and a phone. Every setting stays in `gm.json` and after a restart.

| Part | Name | What it does | Choices (at first) |
|---|---|---|---|
| How it starts | Start on each session's end | When a session ends, waits for approval or fails, GameMaster starts and checks it | ON / OFF (ON) |
| How it starts | Start whatever the usage limit | Starts it even when its AI's usage is over 90%. When OFF, notices are kept for later | ON / OFF (OFF) |
| How it tells you | How often it reports | Whether to tell you right away or collect notices and tell them together. The chosen level is explained under it | quiet / normal / all (normal) |
| How it tells you | Phone quiet hours | No notices go to your phone during these hours | none / from–to (none; turned on it starts at 23:00–07:00, and any times can be picked) |
| How it tells you | What it told you | How many times it told you in the last 7 days, and how often you answered. "Open" shows its page inside this screen (see "What it told you, and the weekly review" above) | — |
| Scheduled work | Daily report | Every day at the set time, it sums up in 3–5 lines what finished, what is waiting and what is on its TODO | OFF / a time (OFF, 08:00) |
| Scheduled work | Summary work | Every day at the set time, GameMaster tidies its own notes (nothing is deleted; rules are only proposed) | OFF / a time (OFF, 03:00) |
| Monitoring | Watch CI after a push | After a push, waits for the GitHub test results (GitHub Actions) and tells you | ON / OFF (OFF) |

- A time can be changed while the item is OFF (it is kept and used when it is turned ON). Changed while ON, the schedule moves to the new time.
- When From and To of the phone hours are the same time, nothing is sent and the screen says "Pick different times for From and To".
- Turning on "Watch CI after a push" first checks that the GitHub CLI (`gh`) is there and signed in. If not, it stays OFF and the reason shows under the switch.
- The screen uses `PATCH /api/gm`: `{ wake: { on } }`, `{ wake: { overUsage } }`, `{ notify: { level } }`, `{ notify: { quiet: { from, to } | null } }`, `{ morning: { on?, at? } }`, `{ dream: { on?, at? } }`, `{ ci: { on } }`. A time is `HH:MM` (24 hours); anything else is refused.

## Record

`~/.crunch-code/gm.json` keeps which session is GameMaster, whether it is hidden, its start settings, the sessions it watches, and when the conversation was last reset ("Reset the conversation"; the conversation before that is not given). The conversation and the LOG stay in `sessions/`, like other sessions. GameMaster's notes are in `~/.crunch-code/gamemaster/`. The notices not read yet and the start counts are in `~/.crunch-code/gm-inbox.json` ("The inbox" above).
