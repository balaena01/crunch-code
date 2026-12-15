[日本語](../../guide/party.md)

# PARTY, RAID, kernel, Swarm

How several AIs split the work (the orchestrator: PARTY / RAID), the desk during a RAID, the kernel proved in Lean, and Swarm. Contents: [README.md](README.md).

## The orchestrator: PARTY / RAID

![PARTY SELECT: heroes (models) go into the task columns](../../images/party-select.png)

Give one instruction, and several AIs split the work. Switch it on with `⚔ PARTY` under the input box (`Alt`+`O`). You can also choose it in NEW SESSION.

- **Flow**: instruction → plan (split into tasks) → PARTY SELECT (who does what) → RAID (run in parallel) → review → merge. All of it is one turn.
- **The session's AI writes the plan**: the AI of the session you have been talking to writes the plan as a continuation of that conversation (Claude Code and Codex continue their own conversation). The workers and the reviewer do not see this conversation, so the AI writes what they need into the plan:
  - For each task: the files, the lines, what is wrong, how to fix it, how to check it.
  - The brief: what you want, what was decided in the conversation, what must not be done. It goes to every worker and to the reviewer. You can read it in PARTY SELECT, under "Brief for the workers".
  - While it writes the plan, it only reads (writes and commands are refused automatically). It uses the session's model.
- **After the RAID**: an AI with its own conversation, such as Claude Code or Codex, gets the RAID's result (each task's result, the merge, the branches kept) once, at the start of the next turn. So it can answer "how did that go?".
- **Task types**: research 🔍 · design 📐 · implement 🔨 · ui 🎨 · refactor 🧹 · debug 🐛 · test 🧪 · docs 📜 · review 👁. Some types write files and some only read. You can add your own types in the GUILD.
- **Authority**:

| Level | Who decides |
|---|---|
| Ⅰ AUTO | The plan and the assignment are automatic. It starts at once |
| Ⅱ DRAFT | The plan is automatic. In PARTY SELECT, you put models into the slots |
| Ⅲ MANUAL | You choose the tasks and the models. The session's AI writes any empty descriptions |

- **Workers**: any model that is ready can be a worker (own loop, mock, Claude Code, Codex, Grok Build, Gemini CLI, Antigravity and other trial AIs). Click a task on a RAID card to see that worker's log. "📂 Scratch" in the log shows the files the worker left in its scratch folder (screenshots, logs and so on).
- **The worker list**: during a RAID, and after it until the next turn starts, a line like "RAID 4: 1 working · 3 waiting" shows above the input box (in the same place and form as GameMaster's line for its sessions). Click it to open the list of workers. Each row shows the task (the type's mark, its number and title), the model, the state (waiting, working, done, failed, blocked, cancelled) and the time (the time taken for finished ones, the time so far for working ones). Choose a row to open that worker's log. A task that has not started cannot be chosen (it has no log). No new tabs open. Swarm shows a line of the same form, "SWARM 3: …", and choosing an agent opens its AGENT LOG.
- **The RAID mark**: the tab of a session that is running a RAID gets a "RAID" mark at the bottom right of its sigil ([sessions.md](sessions.md#sessions)).
- **Tasks that write use git worktrees**: each task that writes runs in its own worktree and branch: `~/.crunch-code/worktrees/<run>/<task>`, on the branch `crunch-code/<run>/<task>`. In a folder that is not git, the folder is recorded as a SAVE POINT, and the tasks run in parallel the same way, in worktrees of that record ("💾 SAVE POINT" below). In Read-only mode, when git is not installed, and at the top of a drive, in the home folder or inside the data folder, the tasks that write run one at a time in the original folder.
- **Approvals**: writes and commands from workers are BOSS ENCOUNTERs too. The dialog shows which worker asks.
  - The permission mode is read each time a request comes.
  - Tasks of a read-only type always run in Read-only mode.
  - A profile can narrow the mode but not widen it.
  - Writes and commands from the session's AI while it writes the plan, from the desk and from the reviewer are always refused automatically (AUTO-DODGE).
- **Time limits**: a task's time limit stops while a boss is waiting.
- **Retries**: a failed task is tried again with the next candidate from the policy. The number of tries is set in the settings. Tasks that come after a failed task stop (blocked).
- **Review**: the reviewer judges each task (success, score, reason). These judgements become the hero stats.
- **Merge**:
  1. The successful branches are first combined in a private `int` worktree.
  2. On a conflict, an integrator worker resolves it. If it cannot, that task is left out.
  3. If a file the RAID touched has uncommitted changes, it stops there (blocked-dirty). It never stashes them on its own.
  4. **MERGE TITAN** (the boss for `merge_worktree`) appears once. Read-only → refused; Ask → a boss; Auto edit or Full access → automatic. "Always allow" is not offered.
  5. It merges into your folder once, with `--no-ff`.
- **Commit messages**: the session's AI that writes the plan also writes short English titles (one line, up to 70 characters), for the whole RAID and for each task. The RAID's merge is `Crunch Code: <English title> (<RAID id>)`, a task's merge is `Crunch Code: merge t1 (<English title>)`, and a task's commit is `t1: <English title>`. When there is no English title (the plan failed, it was written in Japanese, an old RAID), the first line of the instruction and the task titles are used.
- **Cleaning up**: worktrees are removed. Merged branches are removed. Failed branches that have commits are kept (this can be changed in the settings). Only branches it created and recorded itself are removed.
- **STOP**: stops everything. Waiting bosses are refused. Unfinished changes are kept on the branch as a WIP commit, and the worktree is removed.

### The desk: ask the session's AI during a RAID

While the PARTY works, you can still talk to the session's AI. The PARTY does the work; the session's AI is the desk.

1. During a RAID, write in the input box and press ASK (`Ctrl`+`Shift`+`Enter`). QUEUE (`Ctrl`+`Enter`) still sends after the RAID, as before.
2. The session's AI answers as a continuation of the same conversation. Before your question, Crunch Code adds the current state of the RAID (no model is used for this):
   - For each task: its state, the model on it, which try it is, the time taken, the files it changes, the worker's last few steps, the worker's folder.
   - What is waiting: PARTY SELECT, the workers' BOSSes, the merge.
3. Questions and answers show in the LOG under the RAID, in a "🛎" section. They stay in the RAID turn's record.
- The desk only reads. It does not change the PARTY's work (writes and commands are refused automatically).
- It answers one question at a time. A question asked while the plan is being written is answered after the plan.
- If the RAID ends before the answer, the question becomes the next turn (a normal turn, not a PARTY one).
- The session's model is used for one turn, and only when you ask.
- **Restart**: if the server stops partway, the next start cleans up the worktrees and marks the RAID "Interrupted".
- **Model activity (GUILD → HEROES)** shows work in progress and requests for input. Each chat or GM session counts once. SWARM counts each agent separately. Jobs waiting for input count only under Needs input.
  - Select a model to see all its current work and up to three recent activities. Times are local to your device. When a SWARM ends, each agent shows the end time of the group and its own turn count.
  - Recent activity uses the last three turns of each unarchived session. Only records that identify the model that did the work appear. Switching models leaves earlier work with its original model.
- **RAID stats (GUILD → HEROES)** are separate. Everyday work and its completion have no effect on success rates, Lv or team selection. Resetting RAID stats leaves model activity intact.
  - Successes are counted per model × task type. rate = (successes+1)/(tries+2). S (.85 or more, with 5 or more tries), A (.70), B (.55), C (.40), D, ? (no tries yet). Lv is the total number of successes.
- **Policy (GUILD → POLICY)**: the candidates, in this order: favourite profiles → profiles good at the type → the default worker → every model that is ready. It picks by success rate, plus a share for trying models with no record yet (up to a set number per RAID) and bonuses for "good at" and favourites. The way to pick is `best` / `fixed` / `round-robin`.
- **Bench (🪑 in GUILD → POLICY / HEROES)**: a model on the bench is never picked automatically (assignment in Ⅰ, suggestions in Ⅱ, retries). You can still drag it in by hand in PARTY SELECT. One model at a time (`claude-code/opus`) or a whole provider (`codex/*`). If all the candidates in Ⅰ are on the bench, the default worker is used (if that model is on the bench too, the task fails).
  - **The mock is on the bench from the start**: the mock agent (it gives only fixed answers; for trying the app) goes onto the bench automatically and is listed last in HEROES. In a RAID of a mock session this automatic bench does not apply (only the mock is there). A mock you benched yourself (`mock/*` and so on) stays on the bench in mock sessions too.
  - **Older versions are on the bench from the start**: of the models from the same provider whose names are the same once the version numbers are taken out (for example Opus 5.5 and Opus 4.8, GPT-6.2-Sol and GPT-6-Sol), all but the newest go onto the bench automatically. When a newer version comes out, the ones before it go too. A model you took off the bench yourself is remembered and not benched again automatically. A card benched automatically says "Benched automatically: Opus 5.5 is here" (cards you benched yourself do not).
  - **Older versions in HEROES**: the cards of older versions are hidden under the card of the newest version. "+ Show N older versions" on the newest card lists them right after it (the other cards do not move). When some older versions are not on the bench, the button says "(N not on the bench)".
  - 🪑 in HEROES changes only the card you clicked, on the spot (no re-sorting, and the cards' entrance effect does not play again). Saving happens in the background, in the order you clicked.
- **Workflows (GUILD → WORKFLOWS)**: templates of a RAID's steps, saved as phases → tasks. Pick one under "📜 Workflow" in the PARTY menu (right-click or press and hold PARTY under the input box, `Alt`+`O`), and the RAID's tasks are made from it instead of by the planner. GameMaster can also read, save and delete workflows with `workflow_read`, `workflow_save` and `workflow_delete` ([gamemaster.md](gamemaster.md)).
  - **The list**: split into "All repositories" (`orchestrator/workflows/` in the data folder) and "This repository" (`.crunch-code/workflows/` in the repository of the session that is open; kept in git), with each one's title, number of phases and tasks, and description.
  - **Making and changing one**: "New workflow" or "Duplicate". Add, reorder and remove phases. A task has a type (from the current list of types), a title, its instructions, a count (×1–×4: the same task in parallel), who takes it (a profile; none = POLICY picks), and what it waits for (none = the whole previous phase). "+ {{objective}}" next to the instructions adds the place where the instruction you send goes. It can also be written as JSON.
  - **The check**: before saving, it checks duplicate IDs, waiting for a task that does not exist, dependency cycles, the limits (8 phases, 12 tasks) and so on. With a problem, it cannot be saved.
  - **Preview**: write an "Example instruction", and it shows the tasks a RAID makes (t1…, titles, what each waits for, the instructions with `{{objective}}` filled in). The server makes them with the same steps as a RAID. You do not need to save first. A task with empty instructions gets them from the session's AI when the RAID starts.
  - **Save to**: picked when you make a new one (and when you duplicate). "This repository" can be written from GUILD too (your own action; the file shows in the git diff). A session with no folder can use "All repositories" only. To move one, duplicate it, pick the other place, then delete the old one.
  - **Start a PARTY with this workflow**: a button on a saved workflow. It turns PARTY under the input box ON (RAID) with that workflow picked. Write an instruction and send it to start the RAID.
  - A RAID always ends with REVIEW and MERGE, added automatically.
- **Where it is saved**: `~/.crunch-code/orchestrator/` (config, profiles, policy, catalog, state, workflows, `runs/<run>/run.json` and `workers/*.json`) and `~/.crunch-code/stats.json`.

## Kernel: a program with the rules for tasks and resources, proved in Lean

`kernel/` is a program with the rules for task states, dependencies and resources written in Lean, and theorems proved about those rules. It takes the AIs' operations (take a task, start, finish, take a resource and so on) one at a time; it accepts an operation that follows the rules and refuses one that does not. It does not decide which AI does what.

- **The main properties proved** (they hold whatever accepted operations are applied from the empty state, in any order and any number of times):
  1. Following dependencies never leads from a task back to the same task. The same holds when dependencies are added later. A task that existed before may depend on a task made later
  2. A task does not become running until all its dependencies are met. The kind of dependency is one of: "the other task is done", "the other task published an artifact (it may still be running)", "the other task was merged", "record only (no waiting)"
  3. A task that is claimed, running or blocked has exactly one holder; in any other state it has none
  4. Resources being held never conflict. A conflict is when the same path, or a path under the other, is held by two tasks and at least one of them holds it for writing. Two reads never conflict. Each worktree has its own paths, so the same relative path in different worktrees does not conflict
  5. Following "a waits for b" (b is an unfinished dependency of a / a is waiting to merge and b holds the merge resource / b holds a resource that conflicts with one a asked for) never leads from a task back to the same task. If any task is unfinished, there is always an unfinished task that waits for no other task, and either an operation that changes its state (claim, start, resume, finish, retry) is accepted, or there is a reason it cannot move on (the claim limit, a dependency that was cancelled and so on)
  6. A task whose holder's lease has expired can be put back to todo by anyone. An operation with an epoch other than the task's current epoch is not accepted
  7. The number of claims on one task is at most the limit set when it was posted
- **Proof that it does not refuse too much**: two claimed tasks whose dependencies are met can both be started, one after the other. Operations that do not depend on each other are both accepted in either order and end in the same state. Adding a dependency is refused only when it would create a path back to the same task.
- **You do not need Lean**: a prebuilt kernel (Windows, Linux, Mac) is downloaded from GitHub Releases automatically and used after its hash is checked (`npm run kernel:fetch` also downloads it). The repository is public, so no login is needed. It first uses Node's HTTPS. If that gets no file, it uses the OS `curl` (which can use a company proxy and certificates), and then `gh` (with github.com named as the host). If none gets the file, the server log shows the reason and how to place it by hand. The order in detail: [privacy.md](privacy.md#getting-the-kernel-github-releases).
- **In a RAID**: two modes (`kernelMode` in GUILD → SETTINGS).
  - **Record only (shadow, the default)** sends each RAID operation to the kernel too. A refusal leaves the RAID running as before. A RAID can also run without the kernel.
  - **Enforced**: each operation waits for the kernel's answer, and a refused operation is not carried out (the worker is not started, the result is not taken, nothing is written, nothing is merged). If there is no kernel, or it stops partway, the RAID stops. If nothing comes from a worker for `kernelLeaseMs`, the task goes back to todo and the worker is stopped.
- **GUILD → KERNEL**: shows one card per theorem (name, theorem name, the condition that holds, and how many operations were refused under that condition). It counts the operations of RAIDs and of Swarms where the AIs choose their own operations (a scripted mock Swarm is not counted). When the kernel refuses an operation, a shield icon and the reason appear in the arena. If you’re watching that session live, [Monitor](sessions.md#monitor) also shows a `KERNEL REFUSED` warning.
- **Settings**: `CRUNCH_KERNEL=off` turns it off. `CRUNCH_KERNEL=<path>` uses another kernel. `CRUNCH_KERNEL_MODE=enforced` sets Enforced mode. `CRUNCH_KERNEL_FETCH=off` stops the automatic download. `CRUNCH_KERNEL_BASE_URL=<URL>` downloads from `<URL>/<file name>` instead of GitHub (for a company mirror; the SHA-256 check is the same). To build it yourself, install Lean (elan, from https://lean-lang.org) and run `npm run kernel`.
- The assumptions of each theorem, and the list of what it does not guarantee: [docs/kernel.md](../../kernel.md) (Japanese).

## Swarm

A mode with no planner: several AIs post tasks, take them, wait and hand over artifacts on their own, toward one goal. The kernel checks every operation (Enforced).

### Starting

1. Set the ⚔ PARTY lever under the input box to the rightmost position, 🐝 SWARM (each press goes OFF → Ⅰ → Ⅱ → Ⅲ → SWARM; right-click or hold for the menu). SEND becomes "SWARM ▶".
2. Write the goal and send it. The instruction becomes the Swarm's goal as it is. The Swarm runs as one turn of the session.
- **The number of AIs and their models**: choose SWARM in the ⚔ PARTY menu, and under it you can choose the number (2–5) and each AI's model. At first, all of them use the session's model. You can choose own-loop models, Claude Code, Codex, Grok Build and the mock, and mix them (for example A Claude Code, B Codex, C Grok Build). In a Claude Code session, starting without choosing makes them all Claude Code.
- **When it does not start** (the turn ends as failed, and the LOG gives the reason): there is no kernel; the permission mode is Read-only; an AI's model is Gemini CLI (it cannot be a Swarm agent yet); a model is not ready; every AI is resting at its usage limit; git is not installed; a git repository that is not on a branch (or is in the middle of a merge); a folder that is not git, at the top of a drive, in the home folder or inside the data folder.
- **Started by GameMaster**: ask GameMaster, and it starts one with `party: { mode: "swarm", swarm: { agents, models } }` in `session_send` (it picks the number and each AI's model; A leads). Before it starts, you are asked every time on the "Confirm SWARM start" card (the goal, the AIs and their number, usage, limits on time, tasks and total turns, and where). Gemini CLI and the trial ACP agents cannot be picked as AIs: they are not supported in a Swarm yet. As for a RAID, an instruction to a session whose lever is on must say its form with `party` each time (without it, it is refused). See "Sending as a PARTY (RAID, Swarm)" in [gamemaster.md](gamemaster.md).
- **GameMaster watches it**: GameMaster watches the RAIDs and Swarms it sent. It reads the plan in PARTY SELECT and writes a note on the card (you answer it). It reads the progress with `party_read` (tasks, worker or owner, each AI's state and usage). A failed task, a failed merge, a stalled Swarm AI, no AI that can work, and 80% of the time limit start it. Its tool that stops one RAID task (`party_cancel_task`) asks you every time. The "In progress" part of its TODO shows a line of the progress ("RAID: 3/6 tasks done · waiting for MERGE" and so on). See "Watching a PARTY" in [gamemaster.md](gamemaster.md).

### LOG and AGENT LOG

- The SWARM card in the LOG shows the goal, a badge for each AI, the branch, kernel version, lease and all three limits.
- Under it, what happens on the board shows one line at a time:
  - Messages: `A → B: …`, `A → everyone: …`, `YOU → B: …`, `B → YOU: …`. A message to someone gets "✓ read" when they read it.
  - Tasks: posted, taken, started, waiting, finished ✓/✗, put back, artifact published, taken back after the lease expired. A "finished" line shows how many files went into the shared branch.
  - Operations the kernel refused (whose, which operation, why).
  - The check command (the one the leader set), a line while it runs, and its result (✓ passed / ✗ failed, the exit code, the last output). A "Fix" task Crunch Code posted because it failed.
  - The final status, the limit reached, the check's result, each goal criterion with its verdict and evidence, and the merge or write-back result.
- Click an AI's name (on its badge or in a line) to open its AGENT LOG: its tool calls, the breaks between its turns (why it was woken) and the notices it was given (whether they arrived while it worked, came with an operation's result, or came at the start of a turn). 📂 shows the files in that AI's scratch folder.
- The board's lines stay in the turn's record. They look the same after a reload and from another device. A device that opens partway also shows the board on the arena.

### Writing on the board

- During a Swarm, the button beside the input box becomes WRITE ON BOARD (`Ctrl`+`Shift`+`Enter`).
  - `@B …` is for B, and reaches B even while it works. `@A @B …` sends one message each to A and B. With no `@`, it is for everyone.
  - Text only (no images or files). A name of an AI that is not in the Swarm is refused.
- QUEUE (`Ctrl`+`Enter`) still sends to the next turn, after the Swarm, as before.
- AIs can write to the user too (`to: you`). The LOG shows `B → YOU: …`, and a short notice appears at the bottom of the screen.

### How the agents work

- **Long turns**: each AI works in one long turn until it has no work left. The step limit of one turn is "Steps per turn" in GUILD → SETTINGS (80 at first). When it is used up, that turn ends, and if there is still work, it goes on in the next turn (the conversation continues).
- **Notices during work (interrupts)**: these three reach a working AI the same way as TELL NOW:
  1. a message to that AI
  2. what that AI's task was waiting for (a dependency finished, an artifact) is ready
  3. that AI's task was taken back because its lease expired
  - A notice not yet delivered also comes with the result of that AI's next swarm_* operation.
  - Messages to everyone and changes to unrelated tasks do not interrupt. The AI sees them when it reads the board.
- **Waking idle AIs**: an AI that ended its turn (including one that called swarm_done) is woken in a new turn when:
  - one of the three notices above comes.
  - free work appears. For each free task, only one AI is woken (the one woken longest ago first), leaving out the share that working AIs holding nothing are likely to take. An AI that was woken but did not take the task is never woken again for the same task.
  - it ended its turn while holding a task (one reminder). If it does nothing in the reminder turn either (reading the board and swarm_done count as nothing), it becomes STALLED and is not woken again. Once the lease expires, other AIs can take that task.
  - Free work wakes an AI only for a task whose dependencies are met and can start. A task still waiting for another one wakes nobody (it does once that one is done).
  - Messages between AIs wake them only while some task is unfinished. Waking the same AI by messages alone, while the kernel accepts none of its operations, happens at most 3 times in a row. The user's messages always wake.
- **swarm_done** is refused while the AI holds a task that can run ("finish it, wait for the task it needs with swarm_await, or give it back").
- **Giving a task back (swarm_release)**: what was written for the task is undone.
  - A task with nothing written (only taken) goes back by its holder, as before.
  - Only the leader (A) gives back a task with written changes, and it needs a reason (`reason`). The leader can give back another AI's task the same way; that AI gets the reason.
  - When another AI tries to give back a task with written changes, it is refused. The refusal says: "to keep the work, finish it with swarm_finish; to undo it, ask the leader with swarm_say and say why". Trying to give back another AI's task gets the same advice to ask the leader.
  - The reason stays on the board (the task's `given_back`), in the LOG ("The leader A gave B's t2 back (B's written changes undone). Reason: …") and in the Swarm's record.
- **The first one**: A works alone first. It puts the checklist, the check command and the result's title on the board ("The end" below), and posts the goal split into tasks that can run in parallel (it takes at most one itself). When A does anything other than post, read and write (or ends its turn), the other AIs start.
- **A task's detail**: a task has a title (up to 120 characters) and a detail (up to 1500 characters): what whoever takes it must know (its files, the names, arguments and return shapes of functions, rules for edge cases). The detail shows on the board and in the notice that wakes an AI for a free task. The rest of a title over 120 characters goes into the detail. The leader is told: when code and its tests are separate tasks, write the same rules in both details, and make the tests task depend on the code task.
- **A task with the same title** cannot be posted again (the app checks this, not the kernel).
- **Other names**: names AIs often use instead (`task_id`, `message` in `swarm_say`, `path` in `swarm_acquire`) are taken as they are. An operation without a task number is refused before the kernel (it does not count as a kernel refusal). The kernel's most common refusals (a task takes all its paths at once, dependencies not met, not the holder) come back with what to do next.

### Commands

- An AI can run commands inside its own workspace (its worktree). Permission follows the session's permission mode, BOSS and prohibitions (Ask: a BOSS for each command; Auto edit: a BOSS for commands other than read-only ones; the BOSS shows which AI asks; Full access: everything passes except what matches a prohibition).
- In a Swarm, these commands are refused whatever the permission mode (the AI gets the reason; the LOG shows "✗ …'s command refused"):
  - git that writes: commit, add, checkout, switch, reset, rebase, merge, cherry-pick, push, pull, fetch, stash, clean, worktree and so on. The app runs git (it commits when a task finishes ok). Read-only git (status, diff, log, show, blame, grep, ls-files, rev-parse, listing branches / tags, `config --get` and so on) can be used.
  - commands that name another AI's workspace, the shared branch's workspace, the original folder or a git folder (`.git`) (an absolute path, or a relative one like `cd ../agent-B`). A place written as a variable cannot be detected.
- **Files no task holds**: after a command, the files changed in that AI's workspace are checked. If a file that no task holds has changed, the AI is told, and the LOG shows "⚠ … changed files no task of its holds".
  - That file does not go into the shared branch (not even if it is in the index; a commit holds only the paths held by the finished task).
  - If it is needed, the AI holds it with swarm_acquire. If not, swarm_revert puts it back (a new file is removed).
  - When a finished task's version is brought in, any unheld changes it would overwrite are put back first, and the AI is told.
- **Ports**: each AI gets 10 ports (from 4300, in steps of 10; a range that contains a port in use is skipped). Commands get `PORT` (the first of the range), `CRUNCH_SWARM_PORTS` (for example `4310-4319`) and `CRUNCH_SWARM_AGENT`. They are in the first instruction too.
- **Background work**: an own-loop AI keeps a command running like a server when `run_command` has `background: true`. It returns the first few seconds of output, and the rest goes to `bg-<number>.log` in that AI's workspace. Up to 3 at once. They stop when the AI calls `stop_background`, when the Swarm ends (before the merge into your folder) and on STOP. The LOG shows one line each for the start, the stop and the end. For background work in Claude Code, Codex and Grok Build, see the next section, "Claude Code, Codex, Grok Build".
- **When the server stops partway**: the process ID and start time of each background job are written in the Swarm's record folder (`<data folder>/swarm/runs/<id>/bg.json`). On the next start, only the jobs whose process ID and start time both match are stopped (with their child processes), and then the worktrees are cleaned up. Entries that do not match or no longer exist are only removed from the record. What was stopped shows as one line each in the server's log and in the LOG of the interrupted turn.

### Claude Code, Codex, Grok Build

- Claude Code, Codex and Grok Build agents use the Swarm operations (swarm_board, swarm_claim and so on) as tools of Crunch Code's MCP server `crunch` (`POST /api/swarm/mcp`). Grok Build finds them with `search_tool` and calls them with `use_tool`, like `crunch__swarm_board`. Each AI has its own token, so it can act only as itself. The tokens are never shown on the screen, in logs, in AGENT LOGs or in records. They stop working when the Swarm ends.
- Swarm operations get no BOSS. File writes and commands follow the session's permission mode, BOSS and prohibitions.
- **A check before writing**: Claude Code's Write and Edit, Codex's file changes and Grok Build's edits ask the kernel, before writing, whether that AI's task holds the path. If it does not, the write is refused. How the reason arrives:
  - Claude Code: the refusal carries the reason text.
  - Codex: it arrives the same way as TELL NOW.
  - Grok Build: it is added after the result of the next swarm_* call.
  - The refusals show in that AI's AGENT LOG. Writes to other AIs' folders and to the original folder are refused too.
- **Notices during work**: to Claude Code, one line is written to the input of its running process. To Codex, it is added to the running turn (turn/steer). Grok Build has no way to get one while it works; the notice comes after the result of its next swarm_* call or at the start of its next turn (its rules tell it to read swarm_board at each break in its work).
- **Waking**: an AI is woken as a continuation of its last turn's conversation (Claude Code with `--resume`, Codex by resuming the thread, Grok Build with `session/load`).
- **Ports**: Claude Code and Grok Build commands inherit the process's environment variables (`PORT` and the others). Codex commands get `PORT` and the others through `shell_environment_policy.set`, with the token's variable left empty. Grok Build's token is not put in an environment variable (it is only in `session/new`).
- **Background work**:
  - Claude Code: runs with Bash's `run_in_background`. While background work runs after the answer, the process stays and that AI counts as IDLE. To wake it, a line is written to that process's input. When the Swarm ends (before the merge), the process is stopped with its work.
  - Codex, Grok Build: the process closes when the turn ends. Work cannot keep running across turns (their rules say so).
- **Usage**:
  - An AI near its limit (90% or more) is woken for free tasks after the other AIs. One line in the LOG.
  - An AI that has used up its window (when Claude Code, Codex or Grok Build says so, or when it was used up before the start) rests until the window comes back. The tasks it held go back on the board (its changes are removed), and other AIs can take them. The LOG says "B has used up its usage (… until …), so it rests".
  - When every AI is resting and tasks are left, the Swarm ends (some left). If every AI is resting before the start, it does not start.

### Files

- In a git repository folder (on a branch, with at least one commit), it runs in git worktrees of that repository. In a folder that is not git, it makes a SAVE POINT and runs on it ("💾 SAVE POINT" below). Either way, each AI writes in its own git worktree (under the data folder), and nothing is written to your folder while it runs. If git is not installed, it does not start.
- **Shared folders** (a git folder): the folders in GUILD → SETTINGS "Shared folders" (the same setting as a RAID's; `node_modules` at first), such as `node_modules`, are linked from your folder into each AI's workspace and into the check's (a junction on Windows; nothing is copied). Only a folder at the top of the folder that git ignores is linked. The SWARM card says "linked into the worktrees: …".
  - A file inside a linked folder cannot be taken by a task (writing it would change your folder). The AIs are told not to reinstall dependencies.
  - When the workspaces are removed at the end, the links are taken off first. What is inside your folder is never removed.
  - Saved empty, nothing is linked (in a project with dependencies, a check such as `npm test` then fails for want of them).
  - Settings saved by the versions whose default was empty hold an empty list. It reads as today's default (`node_modules`); the settings file is not rewritten. An empty list you save yourself from this version on stays empty (the saved settings' version number `v` tells them apart: from 2 on, the list is your choice).
  - In a folder that is not git (a SAVE POINT), an empty setting or the default alone (`node_modules`) links `node_modules`, `.venv` and `venv`, as before. Any other list is linked as it is.
- Writes follow the session's permission mode (Ask: a BOSS for each write of an AI, and the BOSS shows which AI asks; Auto edit and above: they pass). Prohibitions apply too.
- An AI can write only the paths the kernel has allowed its task to hold. The own loop and the mock check just before writing, and the check and the write are one operation. Claude Code, Codex and Grok Build check before writing (the check and the write are not one operation; only the paths held by a task that finished ok go into the shared branch). Paths are judged relative to the folder, so two AIs never hold the same file at the same time.
- Temporary files go in each AI's scratch folder (`scratch/<session id>/<Swarm id>-<AI>/`). Writes there are not checked and do not go into the shared branch.
- When a task finishes ok, only the changes to the paths it held are committed and put into the shared branch (recorded in the kernel as a merge). Other AIs bring the shared branch into their own worktree when they read the board, start a task or take a path. The changes of failed and put-back tasks are removed.

### Leases

- Taking a task gives it a lease on the kernel's clock ("Task lease" in GUILD → SETTINGS, 180 seconds at first).
- The lease is extended when: the holder's turn is running and something (a tool, text, an approval) comes from it; the holder's BOSS is waiting for an answer; the task is waiting for a dependency or an await (even when the holder is idle).
- If the lease expires while the holder is not working and holds a task that can run, another AI can take the task over (the kernel checks that the lease has expired before taking it back; the changes the original holder wrote for that task are removed, and its later operations are refused; the original holder gets a notice).

### The end

- In GUILD → SETTINGS, you can change the time (60 minutes by default), tasks posted to the board (30), and total turns (20 per participating AI). Goal verification counts as one turn. Clear the time to remove its limit. Clear the turn limit to restore the per-agent default. Settings saved before the limits came (before Swarm stage 4) hold that time's default, "no time limit": it reads as today's default (60 minutes). A "no time limit" saved by clearing the field after stage 4 is kept.
- Reaching a limit ends the run with `limit`. The time and task limits stop ongoing turns. At the total turn limit, turns that already started can finish. The report, LOG and GameMaster's `party_read` show which limit was reached.
- The leader first puts three things on the board with `swarm_set_criteria`:
  - The checklist: 3–7 checkable lines for the goal. When the goal lists numbered conditions, each becomes a line. The leader is prompted to post it; work can proceed without it.
  - The check command (`check`): the command that checks the whole result (`npm test`, `cd app && npm test` and so on; the one the goal names, if it names one).
  - The result's title (`title`): a short English title, the merge commit's subject.
- **The check command**: when every task is done, Crunch Code runs it on the shared branch's result (every finished task merged).
  - When the leader gave none, a real `test` script in `package.json` at the top of the folder makes it `npm test`. With neither, nothing runs (the report says nobody ran the tests).
  - It runs in a separate worktree made from the shared branch (not an AI's workspace), removed afterwards.
  - Permission is the same as for an AI's command (the permission mode, BOSS, prohibitions). The BOSS says "🐝 CHECK". When it is refused, the check does not run. It is stopped after 5 minutes.
  - When it fails (a nonzero exit code), Crunch Code posts a task `Fix: the check "…" fails (round 1)` on the board. Its detail has the command, the exit code and the end of the output. An idle AI takes it; once it is done, the check runs again on the shared result. One Swarm posts at most 2 fix tasks (and only within the task limit).
  - If it still fails, the Swarm ends as it is. The final status is never `met`, and the report says "✗ Check `…`: failing (exit code N)" near the top.
- The goal check is one read-only call on the leader's model. It reads: the list of every changed file, the diff (up to 24000 characters, and whether it was cut), the check command's result with the end of its output, and the task reports. It is told whether the folder is git or a SAVE POINT. Its rules: tests or a build count as passing only when the check output shows it; when the check failed, an item that needs it to pass is unmet; reading the code alone is no proof that it works. Each item gets a verdict (Met, Unmet, or Unknown) and evidence.
- **Final status**. `met` means every criterion was met and the check did not fail. `partial` means at least one was unmet or unknown, or the check failed. `done` means all tasks finished and the goal was unchecked. This includes a missing checklist and a Grok Build leader, which cannot run a read-only review. If verification finishes on the last allowed turn, the LOG shows `limit` and the results. It also identifies unfinished tasks, an empty board, STOP and failures.
- When all tasks finish, tasks are left, or the run reaches a limit, finished changes from the shared branch are merged once with `--no-ff`. The commit subject is `Crunch Code Swarm: <the result's title> (<Swarm id>)`. Without a title, it is the goal's first line that says something (a short heading such as "## Goal" is skipped, asides in brackets are left out, up to the end of its first sentence). The body lists the finished tasks' titles.
- MERGE TITAN follows the session's permission mode. Its card starts with the check's result and the criteria counts. A failing check or an unmet item makes it high risk.
- **When the check still fails** (after the fix tasks, the last run of the check ended with a nonzero exit code), MERGE TITAN asks even with Full access (a SAVE POINT's write-back too). Its card says why, and shows the check command, its exit code and the end of its output (up to 1200 characters). ALWAYS does not let it through. When the check passed, did not run, or was denied at the BOSS, the permission mode decides as before.
- If you refuse, no answer arrives for 10 minutes, or the Swarm touched the same file as uncommitted changes in your folder, the result stays on the branch. A SAVE POINT writes back files (see "💾 SAVE POINT" below).
- **STOP**: the session's STOP. Each AI's turn is interrupted, and nothing is merged into your folder (what went into the shared branch stays on the branch).
- The turn's answer is the Swarm's report: the final status, each AI's model (which AI A, B and C are), the check's result, the criteria counts, each criterion's verdict and evidence, each task's result, what the AIs wrote to you (the newest 5), and the merge or write-back result. In Claude Code and Codex sessions, that report is given once, at the start of the next turn.
- **Restart**: on a normal restart (graceful handover), a running Swarm suspends cleanly without dropping its shared branch or SAVE POINT, so **Continue Swarm** can resume it after restart. If the server stops unexpectedly partway, the next start stops the recorded background work, cleans up the worktrees and marks that turn "Interrupted".

### Continuing after the server stops

Select **Continue Swarm** on the interrupted turn's LOG card (after a normal restart or an unexpected stop) to continue in the same session. The Swarm uses its original AIs, models, goal and checklist. It keeps finished tasks and changes merged into its shared branch. Crunch Code rebuilds the worktrees and returns the previous workers' unfinished tasks to the board. It discards uncommitted work from those worktrees.

The original limits apply. Turns already used and tasks already posted count toward them. The time budget carries forward through the last saved checkpoint. Time while the server is down does not count. A SAVE POINT can also continue with its original snapshot and shared branch.

The LOG explains why a run cannot continue when the folder or shared branch has changed, records are missing or corrupt, the kernel version or replayed answers differ, an original model is unavailable, or a limit was reached. A run whose final merge or write-back had already begun cannot continue.

### 💾 SAVE POINT (a folder that is not git)

When you start a Swarm or a RAID in a folder that is not git, Crunch Code records the folder's contents in the data folder (a SAVE POINT). Nothing is created in your folder (not even `.git`).

- **Folders where it is not made**: the top of a drive, your home folder, inside the data folder (or a folder that contains the data folder). A Swarm does not start there. A RAID runs its tasks that write one at a time in the original folder.
- **For a RAID**: the record is made after PARTY SELECT, only when there are tasks that write (not when there are only read-only tasks). Tasks that write run in parallel in worktrees of the record and are written back at the MERGE. A read-only task with no task that writes before it reads the original folder. If the record cannot be made because of a git error, the LOG shows a notice, and the tasks that write run one at a time in the original folder.
- **What is not recorded**:
  - Dependency, build output and cache folders (at any depth): `node_modules`, `.venv`, `venv`, `__pycache__`, `dist`, `build`, `.next`, `target`, `coverage` and so on.
  - What the folder's `.gitignore` lists. `.DS_Store`, `Thumbs.db`. Other git repositories inside it.
  - Files over 5 MB (this can be changed in GUILD → SETTINGS). The AI's first instruction lists where they are in the original folder. They can be read but not written (Swarm: swarm_acquire cannot take them; RAID: writes to them are not recorded, so they are not written back).
- **Dependency folders**: `node_modules`, `.venv` and `venv` at the top level are linked into each AI's workspace from the original folder (a junction on Windows). Writes into a linked folder go into the original folder, so the AIs are told not to run commands that reinstall dependencies.
- **SAVE POINT check**: when the files to record are more than 20,000, or more than 500 MB (both can be changed in GUILD → SETTINGS), a "SAVE POINT check" appears in the LOG before the start, and the turn waits.
  - The folders with the most files are listed first. A checked folder is not recorded and is not in the AIs' workspaces (it can be read, not written). The count "after leaving out" changes on the spot.
  - "Leave out and start" starts it. If it is still over the limit, the check appears again. "Stop" ends the turn, and nothing is left.
  - The folders you left out are remembered, and are already checked the next time you start in the same folder.
- **Writing back** (at the end): of the files the AI changed (added, changed, removed), **only the ones you did not change while the AI worked** are written to your folder. A file that had changed is not written; yours is kept, and it is listed in the LOG and the report. In a RAID, the work of the tasks that succeeded and were merged (the `int` branch) is written back.
  - MERGE TITAN appears before writing (following the session's permission mode; when a Swarm's check still fails, it asks even with Full access: "The end" above). It shows the files to write back, the files not written back and the files to remove. If any file would be removed, it is high risk. Files that changed while MERGE TITAN waited are checked again just before writing, and left out.
  - On a refusal, no answer, or STOP: nothing is written. The result stays in the SAVE POINT. The RAID's report lists no branches (the branches are in the record inside the data folder, not in your repository).
- **Undo the write-back**: "💾 Undo the write-back" on the LOG's end line, or [Undo] in the SAVE POINT list in OPTIONS → DATA.
  - Only the files that were written back are put back. A file that changed after the write-back is not put back; it is listed on the confirmation screen.
  - No BOSS appears (it is your own action). Press "Undo" again on the confirmation screen.
- **How long it is kept**: 7 days from the last action (the end of the Swarm or RAID, a write-back or an undo) (1–90 days in GUILD → SETTINGS). Up to 5 per folder. You can also [Delete] one in the list in OPTIONS → DATA. "Show files" in the list shows the files written back (+ added, ~ changed, − removed), the files not written back and the files put back.

### Kernel and ARENA

- **The kernel checks every operation (Enforced)**: for example, when two AIs claim the same task at the same time, the second one is refused, and a start before the task it depends on is done is refused. Each refusal shows a shield icon and the reason on the arena. Without a kernel, Swarm does not run.
- **Replay**: the operations a Swarm sends to the kernel are always saved in `<data folder>/swarm/runs/<id>/kernel.jsonl`. `node scripts/kernel-replay.mjs` sends RAID and Swarm records to a new kernel again and checks that the answers are the same.
- **The arena**: during work, 6 enemy types arrive in waves at the top; the AIs fight in the centre (provider colour, held task, rotating hex ring while holding files, speech bubbles, blue hex shield on kernel refusals); the bottom shows honest task progress (`TASKS done/total`), the constellation DAG and the goal checklist. Before the end, the final boss **FINAL CORE** arrives for the finale (see [game.md](game.md) for effects and tap details).
- In the shared battle, finished tasks, merges into the shared branch and artifacts are counted.
