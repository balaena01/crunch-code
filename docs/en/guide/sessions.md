[日本語](../../guide/sessions.md)

# Sessions and AI settings

New sessions, models and providers (OPTIONS → MODELS), the linked harnesses (Claude Code, Codex, Grok Build, Gemini CLI), what the AI reads, moving between sessions and their states, OPTIONS, ULTIMATE CRUNCH UI MODE and record player, the screen language, input, making characters, images and videos in the LOG, links in the LOG, code blocks in the LOG, quotes in the LOG, and maths in the LOG. Contents: [README.md](README.md).

## New sessions: pick a working folder and a model

Open **NEW SESSION** with `Alt`+`N` or `＋`, pick a working folder and a model, and press START.

- **Working folder**: pick one of the folders you added. `＋ Add a folder…` opens a folder browser (jumps to drives and home, typing a path, a mark on git repositories). If you pick the top of a drive or your home folder, it warns that this covers too much.
  - When it is fixed: a session's folder is fixed when its first turn is sent. To work in another folder, use a new session.
  - Reach: the tools do not read or write outside that folder.
- **Model**: grouped by AI, in this order: Claude Code → Codex → Grok Build → Antigravity → Trial AIs → Gemini CLI → API models → For testing. 🖼 marks image input, and ◎ marks a model where you can pick the thinking level (off / low / medium / high). A model with no key set, or not signed in, cannot be picked.
  - **Group headings**: press one to open or fold it. A heading shows how many models the group has ("Claude Code · 2") and, when none of them can run, why (not installed, not signed in, no API key). In "Trial AIs" and "API models" each row also says whose model it is.
  - **The group open first**: only the group of the model you have picked (else the first group with a model that can run). The groups you open or fold stay that way in this browser.
  - **Search field**: type in the field above the list to see only the models, from every group, whose name, id or group name has a word starting with what you typed (all groups open while you type; `Enter` picks the first model that can run; `Esc` empties the field).
  - **MOCK (for testing)**: a model for testing that answers with set words. It is at the bottom, under "For testing". It never becomes the default model (only when no other model can run).
  - The model menu under the input box (`🤖 model ▾`) has the same groups, search field and order.
  - **Thinking level**: press a model's row and that model's levels (low / medium / high and so on) open right under the row. Only one row is open at a time. When the list opens, the current model's row has its levels open.
    - The press switches to that model at once. The level is kept from the model before: the level with the same name if the new model has it (even another AI). In the same AI without that name, the nearest level in the order (when two are as near, the stronger one). Another AI without that name: that AI's default (not set). A model with no levels has none.
    - Press a level to choose it. The menu closes and you are back in the input box (in NEW SESSION, the levels' row closes and START is selected). To keep the level as it is, close with `Esc`, a press outside the menu, or the chip again (the kept level stays).
    - A model with no levels is chosen with one press (the menu closes).
    - The "… equipped" notice appears once, when the menu closes. It does not appear while the menu is open.
    - The chosen model's row shows its level, such as "◎ high". When no level is set, the levels' row says "Not set: the AI runs at its own default level".
    - Keyboard: `Enter` on a model's row opens its levels, and `↓` moves to the current level. Pick with `←`/`→` and choose with `Enter`; `↑` goes back to the model's row. `Enter` in the search field (the first model that can run) works the same way.
- **Quick start**: `Enter` starts with the same folder and model as last time (`Alt`+`N` → `Enter`). If the current session is still empty, no new tab is made; that session's settings change instead.
- **Group (optional)**: when creating a new session, you can place it in an existing group or choose "+ Create new group…" to make a new group and add it there.
- **The chips under the input box**: `📁 folder ⎇ branch` and `🤖 model ▾`. Click the model chip or press `Alt`+`M` to change the model at any time; it is used from the next turn. The model you pick also becomes the default for new sessions.
  - **Switch to another CLI**. A CLI used for the first time in a session, such as Codex after Claude Code, gets the earlier conversation from the LOG. When you return to a CLI, it gets the turns since its last answer. Changing models within the same CLI continues its own conversation.
  - Crunch Code copies the user's prompts, the AI's name and final reply, and the names of changed files recorded in the LOG. It selects the newest turns up to about 10,000 tokens and shortens long messages. The CLI gets this as a record. The LOG says “Earlier conversation passed to this AI (N turns)”.
- **Chip menus** (⚔ PARTY, 🛡 permission, 🤖 model, 📁 folder): a menu opens right above the chip you pressed, and the chip lights up while it is open. Pick with `↑`/`↓` and `Enter`; `Esc` closes it and goes back to the chip. After you pick, you are back in the input box and can keep typing. Only one menu is open at a time.
- **The 📁 chip**: before the first message is sent, it opens the folder picker. After that (also while the first turn runs), it shows the path, "New session in another folder" and "📋 Copy path".
- **Turn record**: each turn records the model that answered, and the log shows it.
- **When it cannot send**: when the folder is not found, or the model has no key, it stops before sending and opens a screen to pick again (the draft stays).
- **A draft per session**: the text written in the input box and the files attached stay with that session. Move to another session and the input box shows that session's draft (or nothing). The text stays after a reload (for the newest 30 sessions). Files stay only while the page is open. Sending clears that session's draft. A session with a draft gets a yellow pencil mark at the bottom right of its mark on the tab (MENU on a phone) and in SESSION SELECT.

## OPTIONS → MODELS

- **Provider cards**: providers are shown as cards. DeepSeek (`deepseek-chat` / `deepseek-reasoner`) and the mock are built in (in the model lists the mock shows as "MOCK (for testing)", at the bottom).
- **Adding a provider**: OpenAI / OpenRouter / Ollama (local, no key needed) can be added with one click. In **Custom API (OpenAI-compatible)**, set the Provider ID, the display name, the Base URL, the API key and the models.
- **Getting the model list**: `🔍 Get available models` calls the endpoint's `GET /models`, and you can pick models to add. If it cannot get the list, you can still type an id by hand.
- **Settings per model**: the display name, 🖼 image input, ◎ thinking level. The thinking level is sent as `reasoning_effort` (off sends nothing).
- **API key**: write-only; after saving, only the last four characters come back to the screen.
- **Defaults**: the default model for new sessions and the max steps are set here too.
- **Retired models (such as legacy CrunchServer)**: Existing sessions require explicitly choosing another model. Old queued messages are not sent automatically and remain manual send only ("SEND NOW" or cancel).
- **How USAGE is read**: under each card, "USAGE: …" says how USAGE reads that provider's (or linked harness's) usage. The provider is decided by the host of its Base URL, not by its name: this PC (`127.0.0.1`, `localhost`) is "no limit"; `ollama.com`, `api.deepseek.com` and `openrouter.ai` use their official API when there is a key; anything else uses the limit information that came with the last answer (`x-ratelimit-*`). A custom provider pointed at `https://ollama.com/v1` is also read with the Ollama Cloud API.

**OPTIONS → FOLDERS**: the list of working folders you added. You can add folders or choose "Remove from list" (the folders themselves are not deleted).

## Linked harnesses: run Claude Code / Codex / Grok Build / Gemini CLI from outside

Run the **Claude Code**, **Codex**, **Grok Build**, **Antigravity** and **Gemini CLI** installed on this PC, and the 10 trial agents (see "Trial AIs" below), from a Crunch Code session, as they are. Each harness runs its own tools (reading and writing files, commands); Crunch Code handles the screen, the effects and the approvals.

- **Picking a model**: "Linked harnesses" in OPTIONS → MODELS shows each one's sign-in state and model list. The model menu (under the input box, and in NEW SESSION) has groups such as `Claude Code` / `Codex` with the models that harness can use now. Pick one and that session runs on the harness, and the chip under the input box reads like `🤖 Claude Code · Opus 5.5`.
- **Order**: every screen lists them as Claude Code → Codex → Grok Build → Antigravity → the 10 trial agents → Gemini CLI. OPTIONS → MODELS, SETUP, the model menus and PARTY SELECT (when the records are equal) use the same order.
  - The trial agents that are not installed on this PC fold into one line, "Other AIs (trial, not on this PC)". That line stands where the folded agents are (Gemini CLI comes after it).
  - Gemini CLI is last because since June 2026 it no longer works with a personal Google account sign-in. It works with an API key (`GEMINI_API_KEY`). To use a Google sign-in, use Antigravity. The Gemini CLI card (OPTIONS → MODELS and SETUP) says the same.
- **Approvals**: an action that needs permission (an edit, a command and so on) comes from the harness as a request and becomes a **BOSS ENCOUNTER**. Nothing runs unless you allow it. "Always allow" holds only inside that session. "Always allow" for a command is per head ([Approvals: BOSS ENCOUNTER](approvals.md#approvals-boss-encounter)). The harness itself is not told to remember "Always allow" for commands, so Crunch Code decides on the next command too.
  - Claude Code: permission mode `default` (it asks for edits and commands). Requests come through `can_use_tool`. `Bash` and `PowerShell` are both treated as commands.
  - Codex: sandbox `read-only` and approval policy `on-request`. It asks for file changes, and for commands that need to write or use the network. For a wrapped command such as `bash -lc '…'`, the head is taken from the command inside. The added instructions tell Codex to request escalated permissions up front for commands that write, use the network, or run builds, tests, `node`, `npm`, or `npx` on Windows (which otherwise fail with EPERM in the sandbox); the sandbox itself stays `read-only` and approval rules do not change.
  - Grok Build / Gemini CLI: requests come through ACP's `session/request_permission`. Crunch Code lends them no files or terminal, so the agent works with its own tools, and everything that needs permission becomes a request.
- **Scratch folder**: each session's scratch folder (`scratch/<session id>/` in the data folder) is given in the added instructions. Claude Code also gets it with `--add-dir`, so it reads files there without asking (writing asks, as in the working folder).
- **Changing files**: the added instructions say how to change files.
  - Ordinary sessions (Claude Code, Codex, Grok Build, Gemini CLI, trial AIs): "Usually with the editing tools (Edit, Write, Codex's `apply_patch` and so on). You may also change files with commands or scripts. The files a command changes are recorded, and a change to a protected file stops the turn." Crunch Code checks the files a command changes ([approvals.md](approvals.md), "Recording changed files, and protected files").
  - GameMaster, RAID workers and Swarm agents: "Change files with the editing tools (Codex's `apply_patch` and so on). Do not change files with commands such as `node -e`, `sed -i` or `cat >>`." The editing tools follow the permission mode (in "Auto edit" they pass without asking), but changing a file with a command asks every time.
  - Modes that allow everything (`--dangerously-skip-permissions`, `--yolo`, `--always-approve` and so on) are not used.
- **STOP (stopping the process tree)**: pressing STOP (`Ctrl+Shift+.`) snapshots the descendant processes under the turn's CLI process by PID and start time (never by command line), asks the CLI to stop politely, and after the CLI exits (or a short grace period) stops any recorded descendants whose start time still matches. An unresponsive ACP cancel is also marked as aborted.
  - Using STOP on GameMaster itself also [pauses automatic notices](gamemaster.md#automatic-notices-after-stop).
- **Continuing the conversation**: each harness keeps its own conversation. Crunch Code remembers the harness's session ID (Claude Code's session_id, Codex's thread id) and resumes it in the next turn (`--resume` / `thread/resume`).
- **Background work (Claude Code)**: work the AI started (a long test, training a model and so on) can go on in the background after the AI answers.
  - Time does not stop it (the first setting). Claude Code is also told "no limit". Even work that takes 10 hours keeps the turn open until it ends.
  - Meanwhile the tab shows "⏳ BACKGROUND <work>", and the STOP button becomes "STOP BACKGROUND". Press it to stop the turn together with that work.
  - During regular work and background work, you can also play the Cr games (DOUBLE UP, HOLD'EM, SHIP IT) in the ARENA ([game.md](game.md#arena-games)).
  - When the work ends and the AI answers again, you are told as at the end of any turn.
  - To stop it by time, pick 1 / 3 / 10 hours in "Background work limit" in OPTIONS → MODELS (`CRUNCH_BG_LIMIT_MIN` can fix it).
  - An instruction sent the normal way during background work (QUEUE) waits until the turn ends. To tell the AI something meanwhile, use TELL NOW.
- **Reply rules**: the writing rules for ADHD readers and the reply language (OPTIONS → LANGUAGE) are added after the harness's system prompt (Claude Code: `--append-system-prompt`; past 4,000 characters, a file kept only for the turn, with `--append-system-prompt-file`, since Windows starts no program whose command line passes about 32,000 characters; Codex: `developerInstructions`). You can see the added text in 📜 GRIMOIRE. Each harness reads its own instruction files (CLAUDE.md / AGENTS.md), so Crunch Code does not send its AGENTS.md reminder.
- **Sign-in**: a button on the card opens the harness's own sign-in command in a new terminal (`claude auth login --claudeai` / `--console`, `codex login` / `--device-auth`). When you are signed in, the card updates by itself. You can sign out from the card too. Account details such as e-mail addresses are not shown; only the sign-in method and the plan.
- **Usage and limits (◔ USAGE in the header)**: one screen shows each agent's usage, limits and balance. It reads them only with official commands and APIs; no model runs.
  - Claude Code: `claude -p /usage` (the same as the CLI's `/usage`: the 5-hour window, the 1-week window, and when each resets). It is not read from Claude Code older than 2.1.318 (an older version can send `/usage` to the model as a question).
  - Codex: the app-server's `account/rateLimits/read` (the 5-hour window, the 1-week window, the credit balance, and how many times a window can be reset to 0%).
  - Grok Build: the extension method `_x.ai/billing` of `grok agent stdio` (the same values as the TUI's `/usage`: the plan's name, the 1-week or 1-month window and when it resets, the amount used and the limit of pay-as-you-go, and the credits you bought that are left). No prompt is sent and no model runs. The `grok usage` command shows the plan's usage only when set to use Grok's backend service (leader), so it is not used.
  - Gemini CLI: not read. Neither ACP nor the CLI's subcommands have an official way to read usage (checked in the code of the 0.72.0 package). Gemini's TUI `/stats` reads it with a Google internal API, which Crunch Code does not call.
  - Ollama Cloud: `GET https://ollama.com/api/balance` (the session window and the 1-week window, or the plan's credits) and `/api/usage` (requests in the last 7 days). DeepSeek: `GET https://api.deepseek.com/user/balance`. OpenRouter: `GET https://openrouter.ai/api/v1/key`. The key is sent to an endpoint only when it is the provider's official host.
  - Other providers: there is no official API, so it shows the limit information that came with the last answer this app got (`x-ratelimit-*` headers), if any. Anything running inside this PC (`localhost`) is "no limit".
  - E-mail addresses, organizations and account IDs are not shown. Values read are remembered for 60 seconds, and "Read again" asks the same place at most once every 15 seconds.
  - **The number on the button**: the USAGE button shows the % of the most-used window of all (it changes colour at 70% or more, and gets "!" at 90% or more). It is read again 5 seconds after the page opens, then every 15 minutes while it is on screen. On a phone, the list fits the screen, and scrolls up and down when there are more agents.
  - **Notices during a turn**: when Claude Code (`rate_limit_event`) or Codex (`account/rateLimits/updated`) says in the middle of a turn that a window is nearly used up or used up, it shows at once in the ARENA, a toast and the LOG (once per turn for the same window). Press the toast to open USAGE.
    - Grok Build does not tell by itself, so `_x.ai/billing` is read once at the start of each turn, and a window at 90% or more shows the same way ("used up" at 100%). When Grok refuses a prompt for a reason such as "weekly limit reached", that window counts as used up, and a RAID does not pick it automatically until it resets.
    - Gemini CLI's usage cannot be read, so "used up" shows only when it refuses a prompt because the quota is used up ("exhausted your daily quota" and the like). The reset time is not known, so the RAID's automatic choice does not change.
  - **After a reset**: 30 seconds after a window's reset time, only that one is read again (while a page is open). Old values of a window past its reset time are not used for RAID decisions either.
  - **When used up**: a model that was reported "used up" during a turn is not picked automatically for a RAID until that window resets (as if benched; you can still drag it in by hand). Its HEROES card says "Codex used up its 5-hour window: not picked automatically until 22:14". The record is `usage/holds.json`.
  - **The last 7 days as a graph**: the values read are recorded (at most once every 10 minutes, 8 days; `usage/history/`) and drawn on the USAGE card as one line per window (0–100%, divided by day; the lines are solid, dashed or dotted). Put a finger on it, or hover the mouse, to see the value at that time. The graph's heading says who records (the server every 30 minutes / only while a page is open). Where two values are more than 65 minutes apart, the line breaks.
  - **The server's automatic record**: even with no page open, the server reads every agent's usage every 30 minutes and keeps it in the history (the first one 2 minutes after start). For Claude Code it runs `claude -p /usage` once every 30 minutes (no model runs). It asks Codex's app-server, Grok Build's `_x.ai/billing`, and the API providers' balance APIs once every 30 minutes. An agent the page read in the last 15 minutes is skipped. To stop it, turn "Record USAGE every 30 minutes" in OPTIONS → DATA to OFF, or start with `CRUNCH_USAGE_AUTO=off`. While it is stopped, it records only while a page is open.
  - **When it will be used up**: under each window on the USAGE card, from how it has been rising, it says "At this pace: 100% at about 12/3 18:00 (in 2d 9h)". If it is not expected to reach 100% before the reset: "At this pace: not 100% before the reset (about 78% at the reset)". In small text it also shows the values the forecast used ("from 49 points in the last 24 h (+0.52% an hour)").
    - The values used: those since the current window started (reset time − the window's length), after the value last went down (a reset), within a recent span (2 hours for a 5-hour window, 9.6 hours for a 1-day window, 24 hours for a 1-week window and for a window with no length). The rate is the least-squares slope of those values.
    - With too few values (fewer than 3 points, or less than a quarter of that span), there is no forecast: "No forecast: not enough values yet (needs 3 points over 6 h)". It is not shown for request counts of free models or for `x-ratelimit-*` windows.
  - **RAID**: a model whose window is at 90% or more (for Claude Code's "1-week window (Fable)", only the Fable models) comes last in automatic assignment. It is used only when there is no other candidate. PARTY SELECT's suggestion shows "near its limit 92%". Only the last value read is used (within 45 minutes: the server's automatic record runs every 30 minutes and skips agents the page read in the last 15 minutes).
- **Image generation**: Codex and Grok Build have built-in image generation (`image_gen`) (Grok needs a sign-in plus SuperGrok or X Premium+). Antigravity also has a built-in `generate_image`. Gemini CLI has it not built in, but through the nanobanana extension (needs a Gemini API key). The images made show in the LOG.

### Trial AIs (run over ACP)

Among the AIs run from outside over ACP (Agent Client Protocol), **Antigravity** is a regular supported harness checked with its real CLI (no trial mark). The remaining 10 are added as **trial** and are not checked with their real CLIs yet. Those 10 carry a "trial" mark next to their names (in OPTIONS → MODELS, SETUP and the model menu).

| AI | Start command | How to install (Windows) |
|---|---|---|
| Antigravity (supported) | `agy acp --process-per-session` | `irm https://antigravity.google/cli/install.ps1 \| iex` |
| OpenCode | `opencode acp` | `npm i -g @opencode/cli` |
| Kilo Code | `kilo acp` | `npm i -g @kilocode/cli` |
| Mistral Vibe | `vibe-acp` | `uv tool install mistral-vibe` |
| GitHub Copilot | `copilot --acp --stdio` | `npm i -g @github/copilot` |
| Command Code | `cmdc acp` | `npm i -g command-code` |
| Cline | `cline --acp` | `npm i -g cline` |
| Goose | `goose acp` (with `GOOSE_MODE=approve`) | the steps on goose-docs.ai |
| Kimi Code | `kimi acp` | `npm i -g @moonshot-ai/kimi-code` |
| oh-my-pi | `omp acp` | `irm https://omp.sh/install.ps1 \| iex` |
| Qwen Code | `qwen --acp` | `npm i -g @qwen-code/qwen-code` |

- **Where they show**: an AI that is installed shows as a card, like the other harnesses. AIs that are not installed are gathered in one line, "Other AIs (trial, not on this PC)", in OPTIONS → MODELS and in SETUP; press it to see how to install them. The models of an AI that is not installed do not show in the model menu.
- **Sign-in**: a button on the card opens that AI's sign-in command in a new terminal (Antigravity: `agy acp --login`). Whether it is signed in is checked by asking `session/list` over ACP (when not signed in, "Authentication required" comes back).
- **Models**: for Antigravity, OpenCode and Kilo Code, the CLI's model list (`agy models` and so on) shows in the model menu. The others have only "(default)", and the AI picks for itself. The model you pick is passed every turn with ACP's `session/set_model` (when that AI lists `availableModels`) or `session/set_config_option`.
- **What was checked with the real Antigravity** (agy 1.5.23, 2026-12-04; short prompts, 2 the first time and 5 the second time):
  - About 5 seconds from start to the first answer, about 6.5 seconds to the first BOSS.
  - The models were `gemini-4-hydrogen-high` / `xhigh` / `medium` / `low` (an account on the free tier). No Claude or GPT showed. Picking `low` and so on changes Antigravity's thinking level. This choice is not kept in the conversation, so it is picked again every turn.
  - A write becomes a BOSS. Denied, nothing is written; allowed, it is written.
  - USAGE can be read with `agy usage --json` (the weekly window; about 4.5 seconds to read).
  - Equipment (MCP): it used the MCP servers given in `session/new`, both one that runs on this PC (the shape of equipment) and an HTTP one with a header (the shape of GameMaster's tools). A tool call comes named "Run mcp_<server>_<tool>" and asks permission before it runs.
  - Instructions during a turn: a second prompt sent during a turn is taken. Antigravity goes on with its work and reads the new words before it next asks its model (it finished a long list, then answered the new words).
  - Compaction: sending `/compact` makes Antigravity shorten its own conversation (at the next call the conversation went from 12830 to 11200 tokens). No notice says it is done.
- **Permissions**: as with Grok Build, ACP's `session/request_permission` becomes a BOSS ENCOUNTER. For Antigravity, Command Code, Qwen Code and Mistral Vibe, the AI's own permission mode is fixed to `default` (the mode that asks), because Antigravity's `auto` runs some actions without asking. Goose starts with `GOOSE_MODE=approve` (without it, it asks nothing).
- **When a session does not open**: the error text and code Antigravity or a trial AI sent show as they are (for example `Antigravity did not open the session. It said "…" (code -32000)`). Code -32000 is used for many errors, so it alone does not show "not signed in". "Not signed in (sign in from OPTIONS → MODELS)" shows only when that AI's session list asks for a sign-in too. Grok Build and Gemini CLI keep their way: they sign in again by themselves and open once more.
- **When the work folder is a network path such as WSL's (`\\wsl.localhost\Ubuntu\…`)**: Antigravity (agy 1.5.25), started inside that folder, answers `session/new` with "Authentication required" even when it is signed in (checked 2026-12-07). So Crunch Code starts Antigravity in the session's scratch folder (`scratch/<session id>/` in the data folder) and gives the work folder through `session/new`. It then works in that folder.
- **What works with Antigravity** (checked with the real one):
  - Instructions during a turn (TELL NOW): they reach the running turn.
  - Choice cards: Antigravity's `ask_question` (ACP `elicitation/create`) appears as a Crunch Code choice card in the LOG ([approvals.md](approvals.md), "Choice cards").
  - Equipment: the session's equipment is given to it. A call to an equipment's tool shows as that equipment's tool and asks with a BOSS.
  - The CRUNCH line: sending `/compact` shows one CRUNCH line in the LOG (with the size before; the size after does not show, because Antigravity does not say it). `/compact` is sent as it is, with no other words (Antigravity reads a command only at the start of a prompt).
- **Not working yet** (shown on the card):
  - USAGE: only Antigravity is read, with `agy usage --json` (1.5.22 or later). The others are not read.
  - Instructions during a turn: except for Antigravity, they wait for the next turn (as with Gemini CLI and Grok Build).
  - The CRUNCH line: except for Antigravity, that AI's compaction does not show in the LOG. Antigravity's own automatic compaction does not show either, because no notice comes.
  - Equipment: not given to the AIs other than Antigravity. When GameMaster runs on that AI, GameMaster's tools (Crunch Code's MCP server) are given (not checked for each AI other than Antigravity).
- **Where Antigravity can be used**: normal turns, RAID workers, GameMaster, a RAID's planner and reviewer, and finding and making equipment. As the backstage model it is used only when you choose Antigravity in GUILD → SETTINGS or SETUP. "Auto" never picks it (so it does not quietly use your Antigravity plan for every BOSS and every turn). In every case, the job goes to the Antigravity agent (with its own tools and permission asks). Antigravity's terms of use (section 6) allow calling it as a tool or subagent from another harness, and forbid relaying its model as it is. Crunch Code does not touch its tokens, does not change `agy`, and does not put it in `auto` mode.
- **Environment variables**: as with the other harnesses, variables that look like API keys are not passed. Each keeps only the ones for its own sign-in (Antigravity: `GEMINI_*`, `GOOGLE_*`, `AGY_*`; Copilot: `COPILOT_*`, `GH_TOKEN`, `GITHUB_TOKEN` and so on; the list is in `server/harness/acp-list.js`).
- **Using another executable**: `CRUNCH_ANTIGRAVITY_BIN`, `CRUNCH_OPENCODE_BIN` and so on (`binEnv` in the list).

## What the AI reads: system prompt, AGENTS.md, environment

Besides the conversation, four things go to the AI. You can see them at any time in **📜 GRIMOIRE**. Open it with `📜 AGENTS ×N` under the input box, `Alt`+`I` or the 📜 line in the LOG. In [Monitor](#monitor), select "System prompt" or "AGENTS.md" to open that section directly. The row of blocks at the top has the same colours and order as the prefill wall.

| What | How it is sent |
|---|---|
| **SYSTEM** | The persona, the working rules, the working folder, the OS, and the real shell of `run_command`. On Windows it is cmd.exe, so it says to use dir / type / findstr or `powershell -Command` instead of Unix commands. It states that replies must be **written so that people with ADHD do not get tired** (the answer first, short sentences, everyday words, no AI-sounding phrases, no repeated preamble or summary, one recommended option). It writes the reply language as set in OPTIONS → LANGUAGE. It is fixed for the session and comes first in every turn. Nothing that changes, such as the date, is put in it, so the provider's prefix cache keeps working |
| **TOOLS** | The API's `tools` parameter. 🔒 needs approval |
| **AGENTS.md** | Reads the global `~/.crunch-code/AGENTS.md` (edited in OPTIONS → AGENTS.md), then the `AGENTS.md` (or `CLAUDE.md` if there is none) of each folder from the repository root down to the working folder. The later one wins. The limit is 64KB each for the global one and the project ones; the rest is cut off, with a note of what was cut |
| **ENV** | The date, the time zone, the git branch |

- **Effects**: in a turn that reads them, the log shows `📜 Instructions equipped ×3` and a scroll sound plays. A yellow **CONTEXT** block is added to the prefill wall.

## When a conversation gets long: CRUNCH

When the conversation sent to the model comes near the model's limit, its old part is made shorter. This is called **CRUNCH**. It shows as one line in the LOG.

- **When**: for an AI running on Crunch Code's own loop (Ollama, DeepSeek, OpenRouter and so on), when what is sent goes over 75% of the limit. It is checked at the start of a turn and before each step in a turn. When the model refuses because the request is too long, it is done once at that moment, and the same request is sent again.
- **What it does**: the current turn stays as it is. The 2 turns before it also stay as they are when they fit in half of the limit. Turns older than that become one summary. The newest notices of AGENTS.md, prohibitions, the date, skills and equipment are kept. If it is still too much, old tool results are sent shortened (the results of the last 2 steps stay as they are).
- **The model that writes the summary**: the backstage model in GUILD → SETTINGS, if it is a model of your own at the same Base URL as the session's model. Otherwise, the session's model itself. The conversation is never sent to a place it was not already sent to.
- **LOG**: `CRUNCH · 182k → 24k tok · summarized 12 old turns`. Press a line that has a summary to see the summary. While the summary is written, it shows `CRUNCH… · compacting 182k tok · summary 1,234 chars`, and the tab shows `CRUNCH…` too.
- **What stays**: the lines in the LOG are not deleted. Only the conversation sent to the model (`messages` in the session's folder) gets shorter. The original conversation that was summarized is kept nowhere.
- **When it fails**: it shows `CRUNCH · couldn't compact (reason). The conversation continues unchanged`, and the turn goes on.
- **`/compact`**: type `/compact` in the input box to put all the turns so far into one summary at once (the model gives no answer). You can write what to keep after it, like `/compact keep the API rules`. In a Claude Code session, `/compact` goes to Claude Code as it is, and Claude Code compacts by itself.

**How the limit is decided**

| Model | Limit |
|---|---|
| Ollama | The length of the model loaded now (`context_length` in `/api/ps`). Ollama drops what goes over its limit without telling. Crunch Code uses the OpenAI-compatible API, so it cannot send `num_ctx`; instead, the length Ollama really uses is the limit. To make it longer, set `OLLAMA_CONTEXT_LENGTH` on the Ollama side |
| OpenRouter | `context_length` in the model list (`/models`) |
| DeepSeek | 128,000 |
| Others | 128,000. When the model refuses because the request is too long, it is lowered to 90% of that length |

- Write `"context": 32000` for a model in `~/.crunch-code/config.json` to use that value. The environment variable `CRUNCH_CONTEXT_LIMIT` applies to every model on Crunch Code's own loop.

**Compaction by a linked harness**: when Claude Code, Codex or Grok Build compacts its conversation by itself, the same CRUNCH line shows (for example `CRUNCH · Claude Code · auto · 156k → 31k tok`). Codex does not say the size after compaction, so only the size before shows. Gemini CLI sends no notice over ACP, so no line shows.

### Restore instructions lost during Codex compaction

An older version of Crunch Code could lose instructions when Codex compacted a conversation. These include GameMaster's role, when to delegate work and how to run shell commands. Once the server is running the fixed version, the next manual or automatic compaction restores the current instructions. Resuming alone does not restore them. If the conversation has already been compacted on the fixed version, you can skip these steps.

To restore the instructions now, compact only the affected conversation. Compaction counts toward your model's usage limit. Save any important details first because the summary may leave them out.

Notices about the last RAID's result or actions blocked by prohibitions stay pending during manual compaction. Crunch Code sends them once on the next regular turn.

1. Check that the server is running the fixed version. If you only updated the code, wait for the [server restart](start.md#restarting-the-server-options--data) to finish. Select Codex in the same conversation.
2. In GameMaster, if **Read now** appears above the input box, press it and wait for that turn to finish. Remove any TODO tags from the input box. If a report or a tag adds text before the command, Codex treats it as a regular prompt.
3. When the current turn ends, type `/compact` on its own and send it with no attachments. GameMaster's menu does not list this command. **TELL NOW** cannot compact a running turn. Codex ignores extra instructions after the command.
4. When the turn ends, click **show** on that turn's **WORK** row in the LOG. Look for `Codex · /compact` on the CRUNCH line. Continue your work if the turn finished without an error or a “There is no Codex conversation to compact yet” notice. The compaction turn has no regular reply.

If you only get a regular reply, manual compaction did not start. Even when **Read now** is missing, GameMaster may add a batch of unread reports before the command. Wait for the reply to finish, remove any TODO tags and attachments, and send `/compact` on its own again.

If you see “There is no Codex conversation to compact yet”, Codex could not resume a conversation on that turn. A new Codex conversation gets its instructions from the start.

## Sessions

Sessions run on the server. Switch tabs or close the browser, and the sessions in the background keep working (when one waits for approval, it waits until you answer). Each session has its own working folder and model. Each session is stored as its own folder (`~/.crunch-code/sessions/<id>/`: header, index, `messages`, and one file per turn), so opening, saving and switching sessions read only the needed turns. Old single-file sessions are migrated automatically: copies stay in `sessions-v1/` and deleted sessions' folders go to `sessions-trash/` (both are listed in OPTIONS → DATA → STORAGE and deleted only when you tick them).

**1. What a session is**
- **Title**: made from the first line of the first request. Double-click or `F2` to change it.
- **Sigil**: picked from what the request is about (🐛 bug / 🧪 test / 🔍 research / 🎨 UI / 📜 docs / 🔨 build and so on).
- **Colour**: each session gets a colour by the golden angle, so tabs side by side never share a colour. The colour of the session shown is also on the edge and the heading of the LOG panel. The pitch of the switch sound also comes from the session's colour.
- **Folder**: when sessions of several folders are open, the tab shows `📁folder name`. The tooltip and SESSION SELECT always show the folder, the branch and the model.
- **Number**: 1–9 are fixed to the order of the tabs. Tabs are in the order they were opened, and activity does not reorder them (so the habit of `Alt`+number keeps working). 0 is GameMaster (the tab fixed at the left end).
- **Session number**: shown like "#34" at the start of the tab's second line and on each row of SESSION SELECT. It is a number in the order sessions were made, and changing the title does not change it. When GameMaster writes "#34", you can find the session by this number. Type "34" or "#34" in the search box of SESSION SELECT and that session shows. The small number at the top left of a tab (1–9) is the `Alt`+number order and has no "#".
- **The GM mark**: a session GameMaster made or watches gets a "GM" mark at the bottom right of its sigil ([gamemaster.md](gamemaster.md#screen)).
- **The RAID mark**: a session running a RAID gets a "RAID" mark in the same place. When it also has the "GM" mark, the two take turns every 3 seconds. When motion is reduced (the OS setting, or CALM effects), they do not take turns, and only the "RAID" mark shows. The list in MENU on a phone does the same.
- **Session groups**: you can group session tabs. The list of groups and each session's group are saved on the server (`~/.crunch-code/groups.json`).
  - **Vertical list menu**: click a group button to open a floating vertical list of its sessions right below it (LOG and ARENA do not shift). The group button always shows its name, count, the open session if it is inside, and marks for sessions that are working (spinner), waiting for you (☠ / ☣ / ❓), failed (⚠), or done and unread (🎁).
  - **Drag and drop**: drag a session tab (or a row inside a group's vertical menu) onto an existing group button to move it there. Drop it outside any group (or on the "Drop here to remove from group" area shown while dragging) to remove it from its group.
  - **Right-click (long-press on phone) menu**: on a normal session tab or a row in the vertical menu, "Put in group", "Create new group and add…", "Remove from group", "Rename session", and "Close (archive)". On a group button (or `⋯` at the top right of the vertical menu), "Rename group…" and "Delete group…" (its sessions are not deleted; they move outside the group).
  - **GameMaster and archive**: GameMaster's tab is never put in a group (it stays at the left end). Archived sessions remember their group.
  - **SESSION SELECT (`Ctrl`+`K`)**: when groups exist, sessions are shown under group headings (and search matches group names too). Archived rows show the group they belonged to.

**2. Moving between them is easy**

| Key | What it does |
|---|---|
| `Alt`+`1–9` | Go to the Nth tab |
| `Alt`+`0` | Go to GameMaster's tab (starts it if there is none yet; [gamemaster.md](gamemaster.md#starting-it)) |
| `Alt`+`J` | Go to a session that needs you (☠ waiting for approval → ⚠ error → 🎁 done, oldest first) |
| `Alt`+`[` / `Alt`+`]` | Previous / next tab |
| `Alt`+`N` | New session (pick a folder and a model) |
| `Alt`+`M` | Change the model |
| `Alt`+`P` | Permission mode (Read-only / Ask / Auto edit / Full access) |
| `Alt`+`I` | 📜 GRIMOIRE (the system prompt, AGENTS.md, environment and tools given to the AI) |
| `Alt`+`W` / middle click | Close the tab (it goes to the archive; a running one cannot be closed) |
| `Ctrl`+`K` | **SESSION SELECT**: every session in groups "NEEDS YOU / LOOT / WORKING / IDLE / ARCHIVED", with search (title, request, folder, model, number "#34"). Archived sessions are restored and deleted here too. The top row is GameMaster (a hidden GameMaster comes back from here too) |

**3. What state it is in**: the state is shown on its own channel (symbol, colour, motion), apart from the sigil and the title.

| State | How it shows | What it means |
|---|---|---|
| ☠ Waiting for approval | Blinks red, the skull shakes | A BOSS ENCOUNTER is waiting for you (first priority) |
| ⚠ Error | Orange | It failed while you were not looking |
| 🎁 Done | Light blue, the chest bounces | It ended while you were not looking. Open it for **LOOT COLLECTED**: you collect the Cr it earned in the background (60% of what you would have got watching it live, plus 25% for each colour stage at the end of the turn; SHOP's Loot Link raises it). Only once, whichever device opens it. For a session GameMaster made or watches, a LOOT card in GameMaster's chat can open it too (it becomes Idle) |
| Working | A yellow spinner, light runs under the tab | Shows the current phase in one line (⛏ PREFILL / ◎ THINKING / ✎ WRITING / ✦ tool name / ⚑ RAID 3/6) and the time so far |
| ○ Idle | An open circle | You have seen the result (shows the first line of the last answer) |

- "Done" is **a state that asks for attention**. Once you look, it goes back to "Idle".
- When a session you are not looking at changes state, you are told with a toast (click to go there), an alert sound for each state, and a shake of the tab. You can also press `☠1 🎁2` at the right of the header to go there.
- The counts also show in the browser tab's name and icon. While the browser is in the background, it can show desktop notifications too (turn them on in OPTIONS → ALERTS).
- A long session shows only its newest 3 turns when opened. Scroll up and the earlier log loads 3 turns at a time (the place you were reading does not move).
- **One-line turn work folding**: each turn's work (thinking, tool calls, commands, edits, approvals) is folded under one expandable line by default (`▸ WORK · 4 tools · 2 thinking · show`; while running: `▸ WORKING · … · now: … · show`). By default the LOG shows the user prompt, one work line, and the final answer (choice cards — including answered ones and the explanation right before them — pending approvals and errors stay visible while folded). Click the line to show or hide the work (the line stays in place on screen). WORKER LOG stays unfolded.
- Inside an expanded turn too, only the newest 40 items (tools, text, thinking, approvals and so on) show. Earlier ones are folded into "+ Show the work so far (116 more, 40 at a time)" above the turn. Press it, or scroll up to it, and 40 more show at a time. A running turn works the same (while you read above, what you read is not folded; back at the bottom, it folds).
- A tool line that changed a file (Edit, Write, MultiEdit, edit_file, a Codex patch and so on) gets "± DIFF". Press it to open the DIFF, which shows the changed lines with "−" (removed lines, a dotted line on the left) and "+" (added lines, a solid line on the left). On a computer it comes in from the side, in the place of the right column (the ARENA and the panel with the TODO and Monitor tabs); on a phone it moves to the STATUS page and shows there. ✕, Esc or the phone's "back" closes it (on a phone you go back to the page you opened it from). While it is open, the ARENA is not drawn. It closes when a BOSS shows and when you switch to another session. Edit shows only the replaced part, with no line numbers of the file; Write keeps no earlier content, so it shows all the new content as "+". It shows 400 lines at a time.
- The format of the AI's text: headings, bold and italic, code, tables, lists, quotes (a `>` at the start of a line; [Quotes in the LOG](#quotes-in-the-log-copy)). Lists nest by indent, and numbers start from the number written (with small items or blank lines between, `2.` stays 2). `- [ ]` and `- [x]` become square boxes, and the `[x]` box gets a check mark.
- While you are at the bottom, the LOG follows new lines. When you scroll up yourself, it stops following. If new lines come after that, "▼ NEWEST" shows under the LOG (press it to go back to the bottom and follow again). Scrolling back down to the bottom yourself also makes it follow again.
- **Width of the LOG and the right column** (a computer only): drag the thin line between the LOG and the right column to change the right column's width. While you drag, only the line moves; the width changes when you let go (Esc cancels). A double-click brings back the default width. With the keyboard, `Tab` to the line: `←` makes the right column wider and `→` narrower (24 px a press, 96 px with `Shift`), `Enter` brings back the default. The right column is never narrower than 300 px, nor the LOG than 360 px. The right column can take up to 60 % of the row. The width is kept per browser; when the window gets narrower, it shrinks to keep both minimums.
- **When the connection drops**: putting the app in the background on a phone, hiding the page, or losing the network cuts the turn's stream. The server does not stop the turn, so it is not a TURN FAILED. The ARENA and the LOG show "Connection lost. Reconnecting", and it reconnects from what it already got (at once, when you come back to the screen, when the network comes back, and otherwise after 0.5 / 1 / 2 / 4 / 8 / 15 seconds). A connection that gets nothing for 15 seconds or more (the server sends a signal every 15 seconds) is reconnected too. After 6 failures it shows "The connection is not back" and a "Reconnect" button. What happened while it reconnected goes into the LOG and the ARENA without sounds or banners. TURN FAILED shows only when the server says the turn ended in failure. If the turn had already ended when it reconnects, the result screen shows from the saved result of the turn (clear, failed, interrupted), and the whole LOG is drawn again.
- When you join a running session in the middle, what happened so far is written into the log quietly. The ARENA takes over a RAID in progress, tools and approvals that wait.
- If the server stops in the middle, the session comes back as an "interrupted" error (the log so far stays; the turn is not resumed).

### Monitor

Select Monitor in the right column in 2D (on a phone, open STATUS) or under Status in ULTIMATE. The TODO tab opens GameMaster’s shared list.

- **Session output** estimates tokens per second (`tok/s`) from the character count of replies your browser receives for the current session. It excludes input, thinking and tool calls.
- Output speed updates about once a second. The graph and peak cover the last 30 seconds. "Sampling" and "Unavailable" show `—`. "Idle" and "No output" show `0`. Hiding Monitor or switching sessions resets the graph.
- **Server machine** shows "CPU usage", "GPU usage" and "RAM used" for the computer running the Crunch Code server. RAM is shown as used / total in GiB.
- If several GPUs report usage, "Busiest GPU" shows the one with the highest utilization. "VRAM used" shows values in GiB only when both used and total GPU memory are available for that same GPU.
- On Windows and Linux, Crunch Code looks for NVIDIA’s `nvidia-smi` in fixed locations. On Linux it also reads `gpu_busy_percent` from drivers such as `amdgpu`. "Unsupported", "Access denied" and "Unavailable" mean there is no reading. `0%` is a measured value.
- While Monitor is visible, it checks CPU and RAM about every 4 seconds. Each GPU data source has its own wait time. After a successful reading or the first temporary failure, Monitor waits at least 7 seconds before checking again. Repeated temporary failures increase the wait in steps up to 60 seconds. For "Unsupported" or "Access denied", the wait is 60 seconds.
- "Data drive free" is an extra row. It shows free space / total capacity in GiB when the panel is tall enough and the data is available.

## OPTIONS (⚙ / `Ctrl`+`,`)

All settings are in one place, like a game's pause menu. Changes to sound and looks apply at once. MODELS providers apply per card, and AGENTS.md applies with 💾 save.

| Item | What it holds |
|---|---|
| LANGUAGE | The screen language: Auto (the browser's language) / 日本語 / English. Changing it reloads the page (running turns go on on the server). **AI reply language**: Same as the UI (the default) / Match what I write / pick one of 20 major languages. It is written into the system prompt |
| SOUND | Volume, Mute, RAID BGM, Typing sound. **Sound state** (Playing / Interrupted / Stopped / Not started yet) and the "Play a test sound" button (see "When an iPhone plays no sound" below) |
| VISUAL | **ULTIMATE CRUNCH UI MODE (Preview)** (switch between the 3D tavern preview in development and 2D; 2D is the default; see "[ULTIMATE CRUNCH UI MODE (tavern) and record player](#ultimate-crunch-ui-mode-tavern-and-record-player)" below), Effect strength (FULL / LITE / CALM), Hide ARENA, Screen shake, Reduce strong flashes (for people sensitive to light), Cut-ins and banners, Lock COLOR (AUTO follows the battle's stage; pick MONO to RAINBOW MAX and the screen always has that stage's colours), COLOR stages to show (checks for 4 COLORS to RAINBOW MAX: when the battle reaches a stage without a check, the screen keeps the colours of the checked stage below it. For example, without RAINBOW and RAINBOW MAX it goes up to FULL COLOR. MONO always shows), Show Yaseki Kujira, Phone: go to the arena after sending. Lock COLOR and the stage checks change only the looks: the battle's stage, the words in the COMBO box (RAINBOW MAX +2 and so on) and the score do not change |
| ALERTS | How you are told about sessions in the background: Toast, Alert sound (with a test), Other sessions' approval cards (ON / OFF), OS notifications, Count in the tab title |
| MODELS | Providers and models (above), the default model, Max steps, Background work limit |
| AGENTS.md | Write the instructions shared by every session (`~/.crunch-code/AGENTS.md`). Up to 64KB. `Ctrl`+`S` saves; saving it empty deletes the file |
| FOLDERS | The working folders you added |
| SAFETY | Permissions for new sessions; what you allowed with "Always allow" in this session (commands per head, other tools per tool), with removal; the tools that need approval and the rules for dangerous commands; the state of automatic approval |
| INPUT | Voice recognition language |
| KEYS | The list of shortcuts |
| DATA | Where sessions are saved; LAN sign-in (token and QR code); ⬇ Export as Markdown (the current session); Record USAGE every 30 minutes (ON / OFF; `CRUNCH_USAGE_AUTO` can fix it); Use dedicated shell (`crunch-sh`) (ON / OFF; `CRUNCH_SH=off` disables it); STORAGE (work folders, free space, `sessions-v1` and `sessions-trash` cleanup); Kernel status; SAVE POINT list and undo; Diagnostics (makes and shows a text for reporting a problem, which you copy yourself; the app sends nothing; [privacy.md](privacy.md#diagnostics)) |
| CREDITS | Who made it; what it uses (Temml for formulas, the fonts DotGothic16 and M PLUS 1 Code, Lean 4 for the kernel) and their licences; the sponsors (the usernames of people who sponsor in public on GitHub Sponsors at Guild Member, $10 a month, or more). The list ships with the app, and the app does not ask GitHub. With nobody yet it says "None yet.". The GitHub Sponsors link opens in the browser only when pressed. The names of Guild Master ($25 a month) and up also go on monsters in the ARENA's RAIDs |

**When an iPhone plays no sound (OPTIONS → SOUND)**: "Sound state" shows the state of the app's sound (the Web Audio AudioContext) every second.

1. Press "▶ Play". Two short notes play.
2. When the state is "Playing" and you hear nothing: the app is playing sound. Check the iPhone's settings (silent mode: the switch on the side or Control Center; the volume buttons; the output: Bluetooth earphones and so on). The iPhone's silent mode also silences Web Audio.
3. When the state is "Interrupted": the iPhone stopped the sound after a call, another app's sound, or putting the app in the background. Tap the screen to bring it back. If it does not come back, close the app and open it again.
4. When the state is "Stopped" or "Not started yet": the browser plays sound only after you tap the screen. Tap the screen.

To save battery, when no sound plays for 10 seconds, the app pauses its sound system (the AudioContext). The next sound brings it back by itself and plays from its start (the wait to come back is tens of milliseconds on a computer). It pauses only while no AI is working. While it is paused, "Sound state" still says "Playing".
5. When Mute is ON, or the master volume is 0%, it says so too.

## ULTIMATE CRUNCH UI MODE (tavern) and record player

Use **ULTIMATE CRUNCH UI MODE (Preview)** in OPTIONS → VISUAL to switch between the standard 2D interface and the 3D tavern interface. This mode is a preview in development. The default is 2D (OFF), and you can switch back and forth at any time.

- **Switching and storage**: OFF (2D) by default. Turning it ON closes OPTIONS and loads the tavern. In the tavern, press "2D" to return to the 2D interface. The ON / OFF choice is stored per browser (`localStorage`) and is not sent to the server. While you stay in 2D, Three.js (bundled under `web/vendor/three/`) and the tavern assets are not loaded.
- **Motion and fallback**: In the tavern, camera and character motion stay on regardless of the device's reduced-motion setting or 2D effects settings (FX: CALM / LITE, "Hide ARENA"). "Reduce strong flashes" lowers flash intensity and coin counts. Switching back to 2D restores the 2D settings. When WebGL 2 is unavailable, the tavern switches to a static lightweight view; if loading fails, it returns to 2D.
- **Main controls**: Drag to look around the bar and tap Yaseki Kujira to earn Cr via TAP. Press "Talk" to chat with GameMaster, use the board on the left to pick groups and sessions, and use the cards or the slot machine on the right to play games. The radio opens OPTIONS and the back door opens GUILD. Full controls and rendering details: [docs/ultimate.md](../../ultimate.md) (Japanese).

### Record player (music folder setting and path storage)

1. In 2D, press "MUSIC" (the record icon) at the top of the screen. On a phone, open ☰ → "MUSIC". In the tavern, press the turntable on the right of the counter or "VINYL". In chat, use "…" → "VINYL".
2. Press "Choose folder", open the music folder on the server PC and press "Choose this folder". Each server has one music folder. The list includes tracks in subfolders. **Other devices with access to the same server can play any listed track and retrieve its original file.**
3. Press a track title to play it. Playback continues when you close the player or switch between 2D and the tavern. Each device controls its own playback and volume.

| Task | How to do it |
|---|---|
| Use the mini player | Pause, play or skip to the next track at the top of the LOG or at the tavern counter. Press the title to open the player. × only hides the mini player. |
| Listen in another tab | When tabs can communicate, starting playback in another tab on the same site in the same browser pauses the first tab. If browser storage is available, the tabs also share favorites and your playlists for the same registered folder. |
| Resume playback | If the browser saved your position in a registered track, the mini player shows "Resume" when you reopen the page in that browser. Playback does not start automatically. Press the play button beside the title. Drag the position slider to jump within a track. |
| Find a track | In "Tracks", search all file and folder names. Title, artist and album searches cover the tags loaded so far. Press "Load more" to read more tags. |
| Browse albums and favorites | "Albums" groups tracks by folder if the album name is missing. Cover art must be an embedded JPEG or PNG up to 4 MiB and 4,096 pixels on each side. Press the star to add a track to "Favorites". Press it again to remove it. |
| Queue and reorder tracks | Press + to add a track at the end or … → "Play next" to put it first. In "Queue", use the arrows to reorder tracks and × to remove one. |
| Change playback order | Use "Shuffle" to randomise the order. Press the repeat button to cycle through "Repeat off" → "Repeat all" → "Repeat one". Queued tracks take priority. |
| When tracks are skipped | When advancing automatically, the player skips up to 5 consecutive tracks with unsupported formats or decoding errors. If the next track also fails, playback stops. This does not apply to manual selections or "Repeat one". |
| Create a playlist | On a track, press … → "Add to playlist" and choose an existing playlist or "Create playlist with this track". You can also use "Lists" → "New playlist" or "Save queue as playlist". In your own playlists, use the arrows to reorder tracks and × to remove one. |
| Use M3U files | Open `.m3u` and `.m3u8` files from the registered folder in "Lists". Only tracks in the library play. The player skips URLs. Press "Copy to my playlists" to edit a copy and keep the original file intact. |

When 2D is idle, pixel characters from the studio and the built-in cast dance in [ARENA LIVE](game.md#arena-effects-for-each-phase-of-the-agent). The usual effects return while the AI works. In the 3D tavern, the lights respond to bass. If the player is muted or the browser cannot analyse the audio, the live show does not start and the lights do not respond to bass.

**To reduce motion**, set "Effect strength" to CALM in OPTIONS → VISUAL or enable reduced motion on your device. This hides the live stage and the thin bar shown while the AI works. The tavern lights also stop reacting to bass. "Reduce strong flashes" dims the effects.

- The server saves the **music folder** separately from working folders, as an absolute path in `musicFolder` in `config.json`. After adding tracks, press "Reload tracks".
- **To stop sharing**, press "Forget folder" and confirm. The server stops serving the folder to all devices. Tracks, M3U files and [playlists saved in the browser](privacy.md#what-stays-on-this-pc) remain.
- **Temporary playback on this device** is available on older servers without the music feature (`/api/music`). Choose a folder on this device. The browser never uploads the tracks. Search covers file and folder names. Selections and playlists last until you close the page.
- The **scan limits** are 8 subfolder levels, 20,000 tracks and 100,000 files and folders combined. The server skips names starting with `.`, links and folders such as `node_modules`. Each page shows up to 80 tracks. The server reads up to 256 M3U files of up to 2 MiB each, with a combined limit of 8 MiB and 100,000 entries.
- **Supported formats** are MP3, M4A, AAC, WAV, FLAC, OGG, OGA, Opus, WebA, AIFF and AIF. The player also displays track details and embedded cover art it can read from `.m4a` files in the registered folder. It skips `.mp4` files. Playback support depends on the browser.

## Screen language (日本語 / English)

- **How it is decided**: at first it follows the browser's language (Japanese if Japanese, English otherwise). Change it at any time in OPTIONS → LANGUAGE.
- **AI reply language**: pick it in OPTIONS → LANGUAGE; it is written under "# Reply language" in the system prompt. It is saved in the server's `config.json`.
  - **Same as the UI** (the default): when the screen is Japanese, replies are in Japanese. Pasting only code or logs still gets a reply in that language.
  - **Match what I write**: replies in the language the user wrote. When the language cannot be told (only code, only a picture and so on), replies in the screen language.
  - **Pick a language**: pick from 20 languages, such as Japanese, English, Chinese (Simplified, Traditional), Korean, Spanish, French and German. It switches only when another language is asked for in the conversation.
  - The mock agent has scripts only in Japanese and English, so it answers in Japanese when Japanese is picked, and in English otherwise. With "Match what I write", it answers a prompt with no Japanese in English.

## Input: files, pictures, voice

| Input | How | How it is sent |
|---|---|---|
| Files | 📎 FILE, drop on the input box, paste | Text files (up to 400KB each) are put into the prompt as `<attachment name="…">` blocks. Binary files are refused |
| Pictures | The same (pasting a screenshot works too) | Shrunk to 1600px on the long side and sent as an OpenAI-compatible `image_url`. A model without image input (🖼 OFF in OPTIONS → MODELS) gets a text note instead, and you are told |
| Voice | 🎙 VOICE or `Alt+V` | Turned into text with the browser's Web Speech API. The words being spoken show in a bubble; each confirmed phrase is committed as one line and added to COMBO. The gem in the ARENA reacts to the microphone's volume |

- Up to 8 attachments. Each gives an ITEM BONUS of +40 POWER when sent. An `ATTACH` wall rises in PREFILL.
- **Where speech is processed**: the Web Speech API of Chrome / Edge is processed by a cloud service the browser provides.

## Making characters (GUILD → CHARACTERS)

You can pick the character (mascot) that shows in cut-ins, as the face next to the input box, and as heroes in the arena. 夜汐くじら (Kujira) and エレナ (Elena) are there from the start. You can add your own characters too, drawn by an AI (Codex, Grok Build, Antigravity, Gemini CLI).

- "New character" opens a dedicated session. The studio appears above the LOG. You can use your own images without an AI.
- "2D sprites" groups 13 parts into up to six sheets. Trial drawings and drawing parts separately are optional. If you stop, the next run fills only the gaps.
- "ULTIMATE host" makes a single sheet with three full-body poses. For your own sheet, use three equal columns on a transparent or solid background. From left to right, show the character standing, taking a ticket and giving a report. "Set as host" leaves the 2D mascot unchanged.
- Once all three poses are ready, the studio checks the finished sheet for both eyes in each pose. Expand "Eyes detected · Check blink" and use "Close eyes" and "Open eyes" to compare. If the studio cannot find both eyes, it marks that pose in yellow and turns off blinking for it. Use "Redraw" to fix just that pose.
- Add correction notes and redraw the selected parts together. In "Fix one frame", choose an animation frame or expression to redraw, replace with your own image or restore from a previous revision.
- You pick the drawing AI in the studio's "Drawing AI". The order is Codex → Grok Build → Antigravity → Gemini CLI. An AI that is not installed or not signed in cannot be picked (the reason shows next to it).
  - Antigravity: it draws with its own image generation (`generate_image`). Antigravity hands the job to a drawing helper (a subagent) and saves a JPEG in `~/.gemini/antigravity-cli/brain/<conversation id>/`. Crunch Code turns it into a PNG in the character's folder. The reference images go both attached and as file paths (given to `generate_image`; 3 at most). It is used only when you pick it. Checked with the real agy 1.5.24 (2026-12-04).
  - Gemini CLI: needs the nanobanana extension and a Gemini API key.
- The pictures' background: Codex draws on a transparent background. The AIs whose pictures have no transparency (Grok Build, Antigravity, Gemini CLI) are asked for one background colour the character does not use (magenta or green), and to keep the character away from the picture's edges. When the picture is imported, that background is taken out, and so is a checkerboard (grey and white squares) an AI paints when it means "transparent". A character touching the picture's edge is not cut from there.
  - A picture whose background did not come out shows "background left" on the review board. A picture where almost nothing was left after the background was taken out shows "almost nothing left after the background was taken out". Both turn yellow and are also said at the end of the turn. Draw them again with "redraw".
- Draw-off: when two AIs can draw, each draws one trial picture side by side, and the one you like draws the full set.
- The AI is allowed only to draw and to read (it writes only inside that character's folder).
- Who fights as which character: RAID heroes can be drawn as different characters per company or per model (for example Claude Code as Kujira, Codex as your own character).
- Use "Export" to save a `.crunch-character.json` file and "Import from a file" to add it. Open a "Light" copy in the studio to edit the finished pixel art and three host poses without generating them again. "Art and references" includes the latest originals for all parts and the reference images.
- How it works, how to make one with commands, and the rules are in [docs/character-sprites.md](../../character-sprites.md) (Japanese).

## Images in the LOG

When the AI makes or reads a picture, a small picture of it shows in the LOG. Click it to show it large. A large picture can be zoomed with a pinch or a double tap on a phone, and with a click or the wheel on a PC (pixel art does not blur when zoomed; drag to move while zoomed). Tap or click outside it, or press ✕ or Esc, to close it.

| When it shows | Example |
|---|---|
| A tool wrote or read an image file | `write_file`, Claude Code's `Write` / `Read`, Codex's `apply_patch` on a png and so on |
| Codex or Grok generated a picture | Image generation (shows as an `image_gen` card). Gemini's nanobanana writes to `nanobanana-output/` in the working folder, so those show too |
| A reply pointed to a picture | `![description](art/x.png)`, `art/x.png` (a path in backquotes), or a path written in the text ("Made it: `C:\…\shot.png`", "out/shot.png"). A path in the text is taken only for png / jpg / jpeg / gif / webp, and never from inside a code block or a URL |
| A reply pointed to a picture with `file:///` | `[name](file:///C:/…/x.jpg)`, `![description](file:///…)`, or `file:///…/x.png` in the text (Antigravity writes it this way). It is read as a path (`file:///C:/…` becomes `C:/…`, and `%20` and other codes become the characters they stand for). Only when the extension is a picture's (png / jpg / jpeg / gif / webp / bmp / avif). `file://name/…` on another computer is not read |

- Formats: png / jpg / gif / webp / bmp / avif. SVG does not show (opened directly, it could run scripts). A picture over 25 MB does not show.
- **Only files inside the session's folders are read**: the working folder, the session's own scratch folder, the RAID's worktrees, the folders where Codex and Grok save generated pictures (`~/.codex/generated_images`, `~/.grok/sessions`), the folders of the pictures Antigravity made in this session's conversations (`~/.gemini/antigravity-cli/brain/<conversation id>/`: only the ids this session used, never the other folders in brain), and the copies of pictures a tool handed to the AI (`tool-images` in the data folder). The server's `/api/sessions/<id>/file` checks where symbolic links and junctions lead before it returns a file. Other places, and pictures on the internet, are not read (so that a picture URL planted in a reply cannot send information out).
- **Inside the data folder (`~/.crunch-code`), only set places**: the session's own scratch, `tool-images`, the equipment pictures and the RAID's worktrees. Even when the working folder holds the data folder (a home folder as the working folder, for example), another session's scratch, a key file's place (`browser-profiles/` and so on) and the rest of the data folder do not show, even if a reply names them.
- The same picture shows only once per reply, and one reply shows 8 pictures at most. A picture that cannot be read (not found, deleted, outside the folders, not a picture, refused) shows nothing.
- **Save · share** (SAVE · SHARE at the top right of the large picture): a phone opens the share menu ("Save Image" puts it in Photos on an iPhone). Where the share menu is not there (a LAN page without https, for example), the picture opens in a new tab: long-press it there to save it. A computer downloads it.
- **Long press on a phone**: long-press the large picture to get the browser's usual menu (Save to Photos, Share, Download image and so on). Pinch, double tap and drag work as before.

### Videos in the LOG

When a reply points to a video, a small preview shows in the same place as a picture's.

- **Formats**: mp4 / webm / mov (what the browser plays as it is; nothing is converted; mkv, avi and so on do not show).
- **Named the same ways as a picture**: `![description](out/demo.mp4)`, a path in backquotes, a path in the text, a `file:///` link. A video file a tool wrote, a video in a WORKER LOG, and a video in GameMaster's chat show the same way. Together with the pictures, one reply shows 8 at most.
- **The preview**: the video's first frame with a ▶ mark. It does not play by itself. Under it: the name, the size and the length (for example `0:12`).
- **Playing**: press the preview to show it large and play it (with the browser's usual controls; a phone plays it inside the page). Tap or click outside it, or press ✕ or Esc, to close it. Closing stops it.
- **Save · share**: SAVE · SHARE at the top right. A phone opens the share menu ("Save Video" puts it in Photos on an iPhone). A video over 100 MB, or a page where the share menu is not there, opens the video in a new tab instead. A computer downloads it.
- **Size**: up to 500 MB (a picture: up to 25 MB). A video over 500 MB does not play; the LOG shows one line instead ("… is a video over 500 MB, so the LOG does not play it").
- **Read from the same places as pictures**: only inside the session's folders. Another session's scratch and a key file's place are refused. Videos on the internet are not read.
- While it plays, only the part being watched is read, a little at a time (skip ahead, and it reads from there).

## Links in the LOG

URLs in a reply become links you can press. Pressed, they open in a new tab.

- What becomes a link: `https://…` and `http://…` URLs, `[text](https://…)`, `<https://…>`.
- What does not: anything other than `http` and `https` (`javascript:`, `data:`, `file:` and so on), URLs inside code (`` `…` `` and ``` blocks), and URLs inside maths.
- Where a URL ends: at a space, at full-width punctuation and brackets (`。`, `、`, `）` and so on), and before hiragana. A `.`, `,` or `)` at the end of a sentence (when the URL has no opening bracket) is not part of the URL.
- The page opened is not told where you came from (no Referer; `rel="noopener noreferrer"`).
- A long URL wraps at the width of the LOG.

## Code blocks in the LOG (COPY)

A code block in a reply (the part between ``` lines) has a COPY button at its top right. GameMaster's chat has it too.

- Pressed, it puts the code on the clipboard exactly as it is (spaces at the start of lines and blank lines included). For about 1.6 s the button then says COPIED.
- When nothing reached the clipboard, it says "Could not copy" and selects the code: copy it with `Ctrl`+`C`, or with the long-press menu on a phone.
- On a page opened over `http://` (a phone using Tailscale without https, for example), the browser's clipboard API may not be there. Then the button copies with the browser's older copy command.
- The button sits in a band above the code's first line, so it never covers the code. When the code scrolls sideways, the button stays at the top right.
- On a computer the button lights up when the mouse is on the block. On a phone it is always there, big enough for a finger.
- A block still coming in (its closing ``` has not arrived yet) has the button too: it copies what has come so far. Its place is kept from the start, so the block does not move when it closes.
- Inline code (`` `…` ``) has no button.

## Quotes in the LOG (COPY)

In a reply, lines that start with `>` are a quote. It has a thin line on its left, and its text is a little dimmer. GameMaster's chat has it too.

- What is a quote: lines that start with `>`, one after another (the one space after `>` is dropped). A blank line ends the quote.
- Inside it you can write paragraphs, lists, bold, code, links and maths. A line that is only `>` starts a new paragraph inside the quote. `>>` is a quote inside the quote.
- What is not a quote: a `>` inside a code block (```), and a `>` in the middle of a line.
- A quote has a COPY button at its top right. It looks and works like a code block's button. A quote inside a quote has no button of its own.
- **The text COPY gives**: ready to paste as it is, into an X post for example.
  - The `>` at the start of each line is removed, at every depth.
  - The marks of bold, italic and inline code (`**`, `*`, `` ` ``) and the `#` of a heading are removed.
  - `[text](https://…)` becomes "text (https://…)". When the text is the URL, it becomes the URL alone. A picture becomes its alt text.
  - List marks stay (`- ` and numbers such as `1.`; `* ` becomes `- `).
  - Paragraphs, and a quote inside the quote, are one blank line apart. There is no blank line at the start or the end. Spaces at the end of a line are removed.
  - A code block inside the quote is copied as it is, without its ``` lines.
- While the text is still coming in, the quote's box and its button show from the first `>` line, and they do not move.

## Maths in the LOG

When a reply has LaTeX maths, the LOG shows it as maths (MathML; the browser draws it, in Safari on an iPhone and in Chrome on a PC alike).

| How to write | How it shows |
|---|---|
| `$$ … $$`, `\[ … \]` | Large, in the middle of its own line (display maths). It can be written on one line, or split over the lines above and below |
| `$ … $`, `\( … \)` | Inside the sentence (inline maths) |

- **`$` is judged strictly**: `$` often appears in text that is not maths (a shell variable `$S`, a price `$5`). `$ … $` becomes maths only when:
  - The character right before the opening `$` is not a letter, a digit or `\`, and the character right after it is not a space.
  - The closing `$` is the first `$` after the opening one. The character right before it is not a space, and the character right after it is not a letter, a digit, `{` or `$`.
  - So `$S and $T`, `$5 and $10`, and `$HOME/$USER` show as plain text. `\$` does not start or end maths.
- Inside code (`` `…` `` and ``` blocks), nothing becomes maths.
- `$$ … $$` written over several lines shows as plain text until the closing line comes (it does not break while the text is still streaming in). With a blank line or ``` between, it does not become maths.
- Maths that cannot be read (a mistake, a command that cannot be used) shows as the text written. Commands that make pictures or links (`\includegraphics`, `\href` and so on) cannot be used.
- **Copy**: select a part that has maths and copy it, and you get the LaTeX as written (`$…$` and so on). Select only inside one formula, and you get that whole formula.
- **Wide maths**: when display maths is wider than the LOG, only that formula can be moved sideways (with a finger on a phone). The LOG does not move sideways.
- **Loading**: Temml (MIT licence), which turns maths into MathML, is in this repository's `web/vendor/temml/`. It is loaded the first time a message with maths comes. Nothing is requested from outside sites. A LOG with no maths loads nothing more.
