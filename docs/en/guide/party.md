[日本語](../../guide/party.md)

# PARTY (SWARM, LAB) and kernel

The 3-way PARTY mode (`OFF · SWARM · LAB`), LAB (Preview) for multi-generation verified exploration, Swarm for parallel teamwork, the Lean 4 kernel v0.5.0 (37 theorems), and migration from legacy RAID. Contents: [README.md](README.md).

## The 3 PARTY modes (OFF · SWARM · LAB)

Switch between three modes with the `⚔ PARTY` lever under the input box (`Alt`+`O`; right-click or press and hold for the menu).

| Mode | Best for | How it works |
|---|---|---|
| **OFF** | Regular work | One AI works with you turn by turn |
| **SWARM (convergent)** | Finishing one implementation or fix goal in parallel | No planner: several AIs post, take, and finish tasks on a board and merge into a shared branch |
| **LAB (divergent, Preview)** | Finding defects or optimizing a metric | Preview feature in development. Runs different cognitive lenses and mixed model providers across generations; keeps only candidates that pass real execution and cross-family refutation |

For fixed step-by-step procedures, use **Pipeline workflows (`steps[]`)** in GUILD → WORKFLOWS. Starting new legacy RAID runs (`Ⅰ AUTO`, `Ⅱ DRAFT`, `Ⅲ MANUAL`) has been retired in favor of SWARM, LAB, and Pipeline workflows (see "Migration from legacy RAID and past LOG compatibility" below).

- **Model activity (GUILD → HEROES)**: shows work in progress and requests for input. Each regular or GameMaster session counts once; SWARM counts each agent separately. Waiting-for-input items do not count as working. Select a model to see all current work and up to three recent activities (in local device time). Past RAID stats remain separate.
- **Bench (🪑 in GUILD → HEROES / GUILD → SETTINGS)**: benched models are excluded from automatic selection. The mock agent and older versions from the same provider are benched automatically; models you unbench stay unbenched.

## LAB (divergent exploration and multi-stage verification)

> LAB is a **Preview** feature in development. The UI marks it as Preview in the PARTY menu, Scope Contract, LOG cards, detail modal, and GUILD → SETTINGS. Details and behavior may change in upcoming releases.

Runs multiple cognitive lenses (`leap`, `attack`, `deep`, `invent`, `test`, `check`, `lit`) and models from different providers across generations. Only candidates that pass the multi-stage Verification Cascade are kept. Oral claims without harness-run evidence are never accepted.

### Two tracks

| Track | Goal | Verification and output |
|---|---|---|
| **Audit (`audit`)** | Find reproducible bugs, security flaws, and multi-step chains | The harness runs each reproduction command directly; candidates that pass cross-family refutation and confirmation enter the **Verified ledger**. Exports Markdown, JSON, or a **VDP evidence bundle** |
| **Optimize (`optimize`)** | Improve performance, benchmarks, or design scores | Runs the required benchmark command (`bench`) and optional tests repeatedly; launches `escape` branches with tried approaches forbidden when stagnant. Adopt the best surviving branch in 1 click |

### Starting and the Scope Contract

1. Set the `⚔ PARTY` lever under the input box to **LAB**, enter your exploration goal, and send (or click "Open Scope Contract setup…" in the menu).
2. A **Scope Contract confirmation card** opens before launch. LAB does not start until you review these items and press "Approve Scope Contract & Start LAB":
   - **Target folder and protected files (`immutablePaths`)**: locks evaluators, tests, `AGENTS.md`, `CLAUDE.md`, `.crunch-code/prohibitions.json`, and other specified paths. SHA-256 hashes are checked before and after verification; changing even 1 byte disqualifies the branch as `tamper_detected`.
   - **Target scope (`targetKind`)**: `local_repo` (local folder only), `local_service` (explicit `127.0.0.1` / `localhost` ports; production port 3939 is always refused), or `authorized_external` (approved public host).
   - **Budgets**: max generations, branches per generation, total branches, and time limit. Presets: `Light (3g · 3br)`, `Standard (5g · 4br)`, and `Deep (10g · 5br)`.
   - **Model lineup**: combines models from different providers. When local models (such as Ollama) are ready, they can auto-mix into divergent `leap` / `lit` slots (can be turned off).
   - **External search and GUI access (default OFF)**: Reference Vault (`crunch-search`) and `crunch-mouse` (`allowedWindows`) are both OFF by default and enabled only when explicitly approved in the Scope Contract.

#### Three conditions for `authorized_external`

Targeting an approved external host (`authorized_external`) requires all three conditions:

1. **Per-run Scope Contract approval**: explicit approval of public `https://` or `http://` origins, HTTP methods, and rate limits for each run. There is no `ALWAYS` external approval, and external origins are never persisted as defaults.
2. **Allowlist Proxy restrictions**: blocks loopback, private IPs, link-local, cloud metadata, internal hosts, port 3939, and DNS rebinding, allowing only explicit `allowedOrigins` within `rateLimit` (`requestsPerMin`).
3. **Lean 4 kernel v0.5.0+**: requires kernel v0.5.0 with the 6 LAB theorems. Launch is refused when the kernel is missing or older.

### Problem Swarm and Reference Vault

- **Problem Swarm**: evolves the questions (`Q1..Qk`) across generations using selection, crossover, and mutation based on cascade `fitness` and `failure reasons`. Dead areas move into the Closed-Doors Index so later generations shift to new surfaces.
- **Reference Vault (default OFF)**: when `searchAllowed` is turned on in the Scope Contract, gathers specifications and known issues via `crunch-search` and repository docs. Search results are treated as untrusted data, never instructions. The `Lit` lens filters `known_spec` and `duplicate` items early.

### 7-stage Verification Cascade

1. **Adversarial / Lit Check**: drops unsupported logic, known specifications, and duplicates of existing Verified findings early.
2. **Cross-family Check**: a model from a different provider attempts to refute false positives, missing assumptions, or test shortcuts. When only one provider is available, the same provider refutes and the ledger marks `same_provider`.
3. **Confirmation**: narrows conditions and re-runs the check to confirm repeatability and absence of side effects.
4. **Independent Verifier**: the harness executes the PoC, tests, or benchmark directly in an isolated worktree through the Allowlist Proxy and checks SHA-256 integrity on `immutablePaths` (runs before stage 2 as a zero-token fast-fail when mechanically reproducible).
5. **Lean 4 Kernel (v0.5.0)**: enforces the 6 LAB theorems (contract immutability, evidence requirement, distinct refuter provider, immutable path protection, budget/rate bounds, and allowed targets).
6. **Claims / Findings Ledger (`findings.jsonl`)**: records only verified items that passed verification and the kernel. Rejected items go to the **Closed-Doors Index** and are injected into the next generation's prompts.
7. **Report / Apply**: outputs Markdown / JSON reports, a VDP evidence bundle, or 1-click Adopt for `optimize`.

### Chef → Taster (per-generation feedback) and local persona settings

- At the end of each generation, **Chef** compresses the generation's results, bias, failures, and score movement into a free-form non-natural-language "dish" (flavor representation). **Taster** reads it and returns abstract next-generation guidance from a different angle.
- Configure enable/disable, Chef / Taster models, and Taster persona (built-in default prompt, direct text input, or local file path) in **GUILD → SETTINGS (LAB (Preview))**.
- Custom persona text and file paths are stored **only locally in `~/.crunch-code/`** (never in the repository). Crunch Code key files and files over 32 KB are rejected. Custom persona text is never written to LOG, reports, VDP bundles, or TRACE.

### Allowlist Proxy and `crunch-mouse` GUI evidence

- **Allowlist Proxy**: when `allowedOrigins` is set on `audit` or `authorized_external`, starts a per-branch loopback allowlist proxy (`HTTP_PROXY` / `HTTPS_PROXY`). Default allowed methods are `GET`, `HEAD`, and `OPTIONS`; `POST`, `PUT`, `PATCH`, and `DELETE` are allowed only when explicitly selected in the Scope Contract. Out-of-scope hosts, port 3939, and rate limit violations return 403 / 429, and sanitized traces are saved as `http_trace` evidence.
  - Note: Allowlist Proxy is an environment-variable cooperative proxy, not OS-level network isolation.
- **`crunch-mouse` GUI evidence (default OFF)**: connects only on `audit` runs with explicit `allowedWindows` (one pattern per line). Crunch Code's own window and port 3939 are always refused. Captured screenshots and UI tree diffs are saved as `gui_screenshot` evidence; `sensitive: true` screens suppress unredacted images.

### Cascade detail modal and VDP evidence bundle

Click "Details (4 tabs) ▸" on a LAB LOG card to open the 4-tab live and completed view:

1. **Generation tree / Cascade**: branches per generation, cascade gate reached, logs and diff details, plus per-branch "Stop branch" while running.
2. **Claims / Findings ledger**: filterable `Verified` / disputed list, provenance, passed cascade gates, HTTP trace and GUI evidence, plus "Send to fix" on `audit` Verified items.
3. **Score progression**: baseline score, per-generation best, surviving branches, and 1-click "Adopt Best Branch" or per-branch "Adopt" after completion (refuses to overwrite files changed in your folder since launch).
4. **Closed-Doors log**: each rejected attempt with its gate and failure reason.

Completed runs show **Markdown**, **JSON**, and **VDP Bundle** export buttons in the header. **VDP Bundle** (enabled on `audit` runs or when Verified >= 1; `GET /api/sessions/:id/lab/report?format=vdp`) downloads a submission-ready JSON bundle (`Content-Disposition: attachment; filename="lab-<runId>-vdp.json"`, `Cache-Control: no-store`):

- **Included scope**: `verified` findings only. Excludes `candidate`, `disputed`, and `rejected` items, Closed-Doors, Chef/Taster output, private Taster persona text/paths, and unmasked `sensitive: true` screenshots.
- **Contents**: `schemaVersion`, `generatedAt`, masked `run` metadata (`id`, `track`, `targetKind`, `kernelVersion`, `scopeDigest`, `evalDigest` — workspace absolute paths, usernames, and emails masked), affected surface, minimal reproduction commands and scripts, 3-stage verification records, sanitized evidence (command excerpts, `http_trace`, non-sensitive `gui_screenshot` metadata), and a sanitized `markdownReport`.
- **Fail-closed secret self-scan**: scans the entire generated bundle for API keys, JWTs, Bearer/Basic auth, Cookies, email addresses, user home/workspace paths, private IPs, and key filenames (`id_rsa`, `*.pem`, `.env`, Crunch Code key files, etc.) and records `sanitization.passed: true`. Any remaining match is re-masked; if an unmasked item still remains, export fails closed with an error.

### Steering during a run and GameMaster integration

- Sending text while a LAB runs adds a next-generation steering note to Problem Swarm and branch prompts.
- GameMaster starts LAB with `party: { mode: "lab", lab: { ... } }` (always asks via a Scope Contract confirmation card), reads status with `party_read`, and stops a single branch with `party_stop_branch` (always asks). See [gamemaster.md](gamemaster.md).

## Kernel: a program with the rules for tasks and resources, proved in Lean

`kernel/` is a program with the rules for task states, dependencies, resources, and LAB contracts written in Lean 4, with theorems proved about those rules. The current version is **v0.5.0 with 37 theorems** (`no sorry · standard axioms`, using only Lean's three standard axioms). It takes operations one at a time, accepting those that follow the rules and refusing those that do not. It does not decide which AI does what.

- **Main task and resource properties (31 theorems)** (hold after any sequence of accepted operations from the empty state):
  1. Following dependencies never leads from a task back to the same task. The same holds when dependencies are added later. A task that existed before may depend on a task made later
  2. A task does not become running until all its dependencies are met. The kind of dependency is one of: "the other task is done", "the other task published an artifact (it may still be running)", "the other task was merged", "record only (no waiting)"
  3. A task that is claimed, running or blocked has exactly one holder; in any other state it has none
  4. Resources being held never conflict. A conflict is when the same path, or a path under the other, is held by two tasks and at least one of them holds it for writing. Two reads never conflict. Each worktree has its own paths, so the same relative path in different worktrees does not conflict
  5. Following "a waits for b" (b is an unfinished dependency of a / a is waiting to merge and b holds the merge resource / b holds a resource that conflicts with one a asked for) never leads from a task back to the same task. If any task is unfinished, there is always an unfinished task that waits for no other task, and either an operation that changes its state (claim, start, resume, finish, retry) is accepted, or there is a reason it cannot move on (the claim limit, a dependency that was cancelled and so on)
  6. A task whose holder's lease has expired can be put back to todo by anyone. An operation with an epoch other than the task's current epoch is not accepted
  7. The number of claims on one task is at most the limit set when it was posted
- **LAB invariants (6 theorems added in v0.5.0)**:
  1. `lab_contract_immutable`: once `lab_init` locks a Scope Contract, no later step changes it
  2. `lab_finding_requires_evidence`: every promoted Finding has passing harness evidence (`ok = true`) matching `evalDigest` and a passing refutation (`passed = true`)
  3. `lab_refuter_distinct_provider`: when distinct-provider refutation is required by contract, every Finding has `originProvider ≠ refuterProvider`
  4. `lab_immutable_paths_protected`: exclusive acquire and `covers` on any key overlapping `immutableKeys` are always refused / `false`
  5. `lab_budget_bounded`: in every reachable state, generation, branch count, spent cost, and in-window request rate stay within contract bounds
  6. `lab_scope_target_allowed`: every target accepted by `lab_check_target` is in `allowedTargets` and not in `deniedTargets`
- **Proof that it does not refuse too much**: two claimed tasks whose dependencies are met can both be started, one after the other. Operations that do not depend on each other are both accepted in either order and end in the same state. Adding a dependency is refused only when it would create a path back to the same task.
- **You do not need Lean**: a prebuilt kernel (Windows, Linux, Mac) is downloaded from GitHub Releases automatically and used after its SHA-256 hash is checked (`npm run kernel:fetch` also downloads it). The repository is public, so no login is needed. It first uses Node's HTTPS. If that gets no file, it uses the OS `curl` (which can use a company proxy and certificates), and then `gh` (with github.com named as the host). If none gets the file, the server log shows the reason and how to place it by hand. The order in detail: [privacy.md](privacy.md#getting-the-kernel-github-releases).
- **In Swarm and LAB**: Swarm checks every operation in Enforced mode. LAB connects to kernel v0.5.0 when available and falls back to the JS gate for local runs when absent (`authorized_external` requires kernel v0.5.0+).
- **GUILD → KERNEL**: shows one card per theorem (name, theorem name, the condition that holds, and how many operations were refused under that condition). When the kernel refuses an operation, a shield icon and the reason appear in the arena. If you’re watching that session live, [Monitor](sessions.md#monitor) also shows a `KERNEL REFUSED` warning.
- **Settings**: `CRUNCH_KERNEL=off` turns it off. `CRUNCH_KERNEL=<path>` uses another kernel. `CRUNCH_KERNEL_MODE=enforced` sets Enforced mode. `CRUNCH_KERNEL_FETCH=off` stops the automatic download. `CRUNCH_KERNEL_BASE_URL=<URL>` downloads from `<URL>/<file name>` instead of GitHub (for a company mirror; the SHA-256 check is the same). To build it yourself, install Lean (elan, from https://lean-lang.org) and run `npm run kernel`.
- The assumptions of each theorem, and the list of what it does not guarantee: [docs/kernel.md](../../kernel.md) (Japanese).

## Swarm

A mode with no planner: several AIs post tasks, take them, wait and hand over artifacts on their own, toward one goal. The kernel checks every operation (Enforced).

### Starting

1. Set the ⚔ PARTY lever under the input box to **🐝 SWARM** (each press cycles `OFF → SWARM → LAB`; right-click or hold for the menu). SEND becomes "SWARM ▶".
2. Write the goal and send it. The instruction becomes the Swarm's goal as it is. The Swarm runs as one turn of the session.
- **The number of AIs and their models**: choose SWARM in the ⚔ PARTY menu, and under it you can choose the number (2–5) and each AI's model. At first, all of them use the session's model. You can choose own-loop models, Claude Code, Codex, Grok Build and the mock, and mix them (for example A Claude Code, B Codex, C Grok Build). In a Claude Code session, starting without choosing makes them all Claude Code.
- **When it does not start** (the turn ends as failed, and the LOG gives the reason): there is no kernel; the permission mode is Read-only; an AI's model is Gemini CLI (it cannot be a Swarm agent yet); a model is not ready; every AI is resting at its usage limit; git is not installed; a git repository that is not on a branch (or is in the middle of a merge); a folder that is not git, at the top of a drive, in the home folder or inside the data folder.
- **Started by GameMaster**: ask GameMaster, and it starts one with `party: { mode: "swarm", swarm: { agents, models } }` in `session_send` (it picks the number and each AI's model; A leads). Before it starts, you are asked every time on the "Confirm SWARM start" card (the goal, the AIs and their number, usage, limits on time, tasks and total turns, and where). Gemini CLI and the trial ACP agents cannot be picked as AIs: they are not supported in a Swarm yet. An instruction to a session whose lever is on must say its form with `party` each time (without it, it is refused). See "Sending as a PARTY (SWARM, LAB)" in [gamemaster.md](gamemaster.md).
- **GameMaster watches it**: GameMaster watches the Swarms and LAB runs it sent. It reads progress with `party_read` (tasks, owners, AI state and usage for Swarm; generations, branches, Cascade counts, Verified findings, scores, Closed-Doors, and budgets for LAB). A stalled Swarm AI, no AI that can work, 80% of the time limit, or LAB events wake GameMaster. The "Running" part of its TODO shows one progress line. See "Watching a PARTY" in [gamemaster.md](gamemaster.md).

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

<a id="the-orchestrator-party--raid"></a>
<a id="the-desk-ask-the-sessions-ai-during-a-raid"></a>

## Migration from legacy RAID and past LOG compatibility

Starting new legacy RAID runs (pre-planned PARTY SELECT and single merge: `Ⅰ AUTO`, `Ⅱ DRAFT`, `Ⅲ MANUAL`) has been retired.

- **Replacements**: use **SWARM** for convergent parallel work on one goal, **LAB** for multi-generation auditing and optimization, and **Pipeline workflows (`steps[]`)** in GUILD → WORKFLOWS for fixed procedures.
- **Saved sessions**: sessions saved with legacy RAID settings load safely with PARTY turned OFF instead of throwing an error.
- **Past LOGs and stats**: past RAID turn cards, RAID REPORTs, worker logs, and past RAID stats in GUILD → HEROES stay readable.
- **Legacy `phases[]` workflows**: saved legacy RAID workflows appear as read-only in GUILD → WORKFLOWS. Only Pipeline (`steps[]`) workflows can be newly created and run.
- **Where runs are saved**: LAB runs are stored in `~/.crunch-code/lab/runs/<id>/`, Swarm runs in `~/.crunch-code/swarm/runs/<id>/`, and past RAID records remain in `~/.crunch-code/orchestrator/`.
