<p align="center"><b>English</b> | <a href="README.ja.md">日本語</a></p>

<p align="center"><img src="web/assets/branding/logo/crunch-logo.png" alt="Crunch Code" width="600"></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0093A8?style=flat-square&amp;labelColor=101015" alt="License: MIT" /></a>
  <a href="docs/en/guide/start.md"><img src="https://img.shields.io/badge/node-16.17%2B-0093A8?style=flat-square&amp;labelColor=101015&amp;logo=nodedotjs&amp;logoColor=white" alt="Node 16.17 or newer" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/dependencies-0-0093A8?style=flat-square&amp;labelColor=101015" alt="No dependencies" /></a>
  <a href="docs/en/guide/privacy.md"><img src="https://img.shields.io/badge/telemetry-none-0093A8?style=flat-square&amp;labelColor=101015" alt="No telemetry" /></a>
  <img src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Grok%20Build%20%C2%B7%20Antigravity%20%2B10%20trial%20%C2%B7%20Gemini%20CLI-0093A8?style=flat-square&amp;labelColor=101015" alt="Agents it runs: Claude Code, Codex, Grok Build, Antigravity, 10 more on trial, and Gemini CLI" />
  <a href="docs/en/guide/start.md"><img src="https://img.shields.io/badge/runs%20on-PC%20%C2%B7%20phone-0093A8?style=flat-square&amp;labelColor=101015" alt="Runs in the browser on a PC or a phone" /></a>
  <a href="https://x.com/crunchcode_"><img src="https://img.shields.io/badge/X-@crunchcode__-0093A8?style=flat-square&amp;labelColor=101015&amp;logo=x&amp;logoColor=white" alt="X @crunchcode_" /></a>
  <br>
  <a href="https://narusenia.github.io/ai-slop-badge/"><img src="https://narusenia.github.io/ai-slop-badge/badges/ai-slop-deluxe.svg" alt="Certified AI Slop Pro Max" /></a>
</p>

<p align="center"><b>CODE · COMBO · CRUNCH</b> — Turn AI coding into play.</p>

<p align="center">
  Crunch Code is an app (a harness) that runs AI coding agents from a browser.<br>
  Your typing, the AI's work and every approval turn into combos, effects and Cr (credits).<br>
  Besides API models, it runs the Claude Code, Codex, Grok Build and Antigravity installed on your PC,<br>
  10 more agents on trial (ACP), and Gemini CLI.
</p>

<p align="center">
  <img src="docs/images/arena-boss.png" alt="The AI's work in the LOG, and a boss waiting for approval in the ARENA on the right. The screen has reached full colour." width="960" />
</p>

The user guide is in English in `docs/en/guide/` (the Japanese original is in `docs/guide/`). The developer documents in `docs/` are in Japanese.

## Features

<table>
<tr>
<td width="50%" valign="middle">

### One battle that climbs as you work

Tool successes, BOSS approvals, AI replies and taps on the ARENA raise the battle's multiplier. There is one battle for all sessions, and the PC and the phone show the same numbers. As the multiplier rises, the screen gains colour one stage at a time, from black and white to rainbow.

[More →](docs/en/guide/game.md#incremental-parts)

</td>
<td width="50%">
  <a href="docs/en/guide/game.md#incremental-parts"><img src="docs/images/feature-battle.png" alt="The LOG and the ARENA. The shared battle is at BATTLE 655 with a ×216 multiplier, and the screen has reached the rainbow stage." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### ARENA: a scene for each step of the AI's work

The ARENA changes with each step of the AI's work: waiting for the model, thinking, writing, using a tool. Each tool call becomes a card. In RAID and Swarm, heroes sweep through waves of enemies and finish with a final boss burst and dedicated boss sound effects. Tap the ARENA in any scene to earn Cr.

[ARENA taps](docs/en/guide/game.md#arena-taps-clicks) · [More →](docs/en/guide/game.md#arena-effects-for-each-phase-of-the-agent)

</td>
<td width="50%">
  <a href="docs/en/guide/game.md#arena-effects-for-each-phase-of-the-agent"><img src="docs/images/feature-arena.png" alt="SKILL CAST in the ARENA. The card of the list_dir tool appears as a NEW CARD." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Approvals are BOSS ENCOUNTERs

File writes and commands wait until you allow them. Choose PARRY (allow), ALWAYS (always allow in this session) or DODGE (refuse). ALWAYS on a command allows only commands that start the same way. Four permission modes (`Read-only`, `Ask`, `Auto edit`, `Full access`) control what asks first, and changed-file recording and protected-file guards cover Crunch Code's own loop, Claude Code, Codex and ACP normal sessions.

[Permission modes](docs/en/guide/approvals.md#permission-modes) · [More →](docs/en/guide/approvals.md#approvals-boss-encounter)

</td>
<td width="50%">
  <a href="docs/en/guide/approvals.md#approvals-boss-encounter"><img src="docs/images/feature-boss.png" alt="The SHELL DRAGON approval: the PARRY, ALWAYS and DODGE buttons, and the start of the command that ALWAYS would allow." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Rules and prohibitions

Write your working rules, and the things the AI must not do (prohibitions), in `.crunch-code/` in your repository. A prohibition is a command form (for example `git add -A`) or a path form. An action that matches one stops with a warning, even in full access mode.

[More →](docs/en/guide/approvals.md#rules-and-prohibitions--grimoire--rules)

</td>
<td width="50%">
  <a href="docs/en/guide/approvals.md#rules-and-prohibitions--grimoire--rules"><img src="docs/images/feature-rules.png" alt="A prohibition warning: the matched part git add -A, the AI's reason, and three buttons you hold down to choose." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### PARTY: SWARM & LAB

Switch the `⚔ PARTY` lever (`OFF · SWARM · LAB`) to run multiple AIs together. **SWARM** splits one implementation goal across agents on a shared board with kernel checks. **LAB (Preview)** is a preview feature in development that runs cognitive lenses and mixed providers across generations with a Scope Contract, Problem Swarm, 7-stage Verification Cascade, Chef → Taster feedback, Allowlist Proxy, `crunch-mouse` GUI evidence, and submission-ready VDP evidence bundles. Legacy RAID has moved to SWARM, LAB, and Pipeline workflows while past RAID LOGs stay readable.

[LAB (Preview)](docs/en/guide/party.md#lab-divergent-exploration-and-multi-stage-verification) · [Swarm](docs/en/guide/party.md#swarm) · [More →](docs/en/guide/party.md#the-3-party-modes-off--swarm--lab)

</td>
<td width="50%">
  <a href="docs/en/guide/party.md#the-3-party-modes-off--swarm--lab"><img src="docs/images/feature-party.png" alt="PARTY mode overview." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GameMaster: a session that runs the others

Ask GameMaster, and it creates sessions, sends them tasks, watches them and reads their reports. When a session ends, fails or waits for you, GameMaster wakes up by itself.

It can send a task as a **SWARM** or **LAB** turn, run Pipeline workflows (`workflow_run`), monitor progress with `party_read`, steer running turns with `session_tell`, and stop a single LAB branch with `party_stop_branch`. For work in a folder you have not registered, it registers the folder. It keeps the earlier conversation, also after you switch it to another AI.

You always answer yourself. BOSSes, LOOT and skill candidates of the sessions GameMaster runs show up in its chat as cards. A BOSS card carries GameMaster's reading in one to three lines. Answer on the card, without going to that session.

Adding a folder, restarting the server, deleting a workflow, stopping a LAB branch, and starting SWARM or LAB (Scope Contract confirmation card) ask you every time, in every mode. Deleting sessions asks once for all of them.

[Chat cards](docs/en/guide/gamemaster.md#chat-cards-answer-what-waits-here) · [PARTY (SWARM, LAB)](docs/en/guide/gamemaster.md#sending-as-a-party-swarm-lab) · [More →](docs/en/guide/gamemaster.md)

</td>
<td width="50%">
  <a href="docs/en/guide/gamemaster.md#chat-cards-answer-what-waits-here"><img src="docs/images/feature-gamemaster.png" alt="GameMaster's chat: the request, the lines for the session it made and the task it sent, its wake-up on the notice, and the SHELL DRAGON card of the session it made, with GameMaster's reading in two lines and the Allow, Deny and Open buttons." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Linked harnesses

Run the Claude Code, Codex, Grok Build and Antigravity installed on this PC from a Crunch Code session. Each harness runs its own tools, and its permission requests become BOSS ENCOUNTERs.

10 more agents that speak ACP run on trial: OpenCode, Kilo Code, Mistral Vibe, GitHub Copilot, Command Code, Cline, Goose, Kimi Code, oh-my-pi and Qwen Code. Their names carry a "trial" mark (not yet tried with their real CLIs).

Gemini CLI comes last. Since June 2026 it works only with an API key, not with a personal Google account sign-in. With a Google sign-in, use Antigravity.

[Trial agents](docs/en/guide/sessions.md#trial-ais-run-over-acp) · [More →](docs/en/guide/sessions.md#linked-harnesses-run-claude-code--codex--grok-build--gemini-cli-from-outside)

</td>
<td width="50%">
  <a href="docs/en/guide/sessions.md#linked-harnesses-run-claude-code--codex--grok-build--gemini-cli-from-outside"><img src="docs/images/feature-harness.png" alt="The linked harnesses in OPTIONS → MODELS: the login state, models and USAGE source of Claude Code, Codex and Grok Build, then Antigravity." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Send instructions while the AI works

You can write and send in the input box while the AI works. QUEUE sends it after the current turn (up to three can wait). TELL NOW adds it to the turn in progress. A queued instruction can also be told now, later.

[More →](docs/en/guide/play.md#sending-instructions-while-the-ai-works)

</td>
<td width="50%">
  <a href="docs/en/guide/play.md#sending-instructions-while-the-ai-works"><img src="docs/images/feature-queue.png" alt="The screen while the AI works: two queued instructions above the input box, and a line in the LOG for one told to the running turn." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Use it from your phone

`npm run tailnet` opens it on your own devices on Tailscale. Nothing is opened to the internet. Your phone can get a notification when a BOSS waits for approval or a turn ends.

[Phone notifications](docs/en/guide/start.md#phone-notifications-web-push) · [More →](docs/en/guide/start.md#using-it-from-a-phone-tailscale)

</td>
<td width="50%" align="center">
  <a href="docs/en/guide/start.md#using-it-from-a-phone-tailscale"><img src="docs/images/phone-log.png" alt="The LOG page on a phone: Cr in the top bar, and a SHELL DRAGON waiting for approval at the bottom." width="260" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Skills

Give the AI folders that hold written steps (`SKILL.md`) and scripts. A skill's card levels up with the number of times an AI uses it. After a turn that repeats the same steps, Crunch Code points out steps that could become a skill. Type `/` in the input box to call a skill by its name, with any AI.

[More →](docs/en/guide/extensions.md#skills-guild--skills-cards-of-how-to-do-things)

</td>
<td width="50%">
  <a href="docs/en/guide/extensions.md#skills-guild--skills-cards-of-how-to-do-things"><img src="docs/images/feature-skills.png" alt="GUILD → SKILLS: the skills of this repository as cards." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Equipment (MCP servers)

Add MCP servers as "equipment" for the AI to use. Paste the config JSON, or have the AI find one or write a new one. Each use of an equipment tool asks you with a BOSS ENCOUNTER.

[More →](docs/en/guide/extensions.md#equipment-guild--equipments-outside-tools-the-ai-can-use)

</td>
<td width="50%">
  <a href="docs/en/guide/extensions.md#equipment-guild--equipments-outside-tools-the-ai-can-use"><img src="docs/images/feature-equipment.png" alt="GUILD → EQUIPMENTS: the GitHub MCP server added as equipment." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Cr, SHOP and RECORDS

Lines you type, AI output, tool successes and ARENA taps earn Cr. Spend Cr in the SHOP: hold a buy button to keep buying, faster the longer you hold. RECORDS shows GOALS, STATS and the TOOL DEX (cards of the tools that have been used).

[More →](docs/en/guide/game.md#incremental-parts)

</td>
<td width="50%">
  <a href="docs/en/guide/game.md#incremental-parts"><img src="docs/images/feature-shop.png" alt="The Cr SHOP: each item shows its value now and its value after you buy it." width="100%" /></a>
</td>
</tr>
</table>

## More

Each name links to its part of the user guide.

- **[ULTIMATE CRUNCH UI MODE (Preview)](docs/en/guide/sessions.md#ultimate-crunch-ui-mode-tavern-and-record-player)**: A 3D tavern UI in development. The default is 2D, and you can switch in OPTIONS → VISUAL at any time (staying in 2D loads neither Three.js nor tavern assets). Talk with the host (Yaseki Kujira or a custom host made in GUILD → CHARACTERS), pick sessions on the board, use the record player, and play tavern games with combo drinks and coin effects ([controls and rendering details, Japanese](docs/ultimate.md)).
- **[Crunch Search](docs/en/guide/extensions.md#crunch-search)**: Built-in search with no setup required. Supports multi-source web search, page text retrieval, offline developer docs (64 built-in entries) and paper records (Crossref). Follows the permission mode (Read-only, Ask, Auto edit, Full access): Read-only blocks external requests, and Ask confirms sending and sharing with the AI separately.
- **[Crunch Mouse](docs/computer-use.md)** (Japanese): Isolated GUI automation that does not take over your physical mouse or window focus (primarily for Windows, also supports Linux and macOS; install and enable in OPTIONS → EXTENSIONS, off by default). Includes Lean 4 formal kernel checks, virtual cursors with character icons, per-agent concurrent cursors and exclusive window locks in SWARM, permission-mode guards and emergency stop. Works with your regular Chrome out of the box, and enabling Chrome remote debugging switches automatically to CDP without taking focus ([Chrome setup](docs/computer-use.md#chrome-などの-chromium-系ブラウザを操作するとき)).
- **[Record player](docs/en/guide/sessions.md#record-player-music-folder-setting-and-path-storage)**: Register a music folder on the server PC and play it in both 2D and ULTIMATE (and from other devices connected to the same server). Supports tags, embedded cover art, favorites, queue, custom playlists and M3U files; 2D idle ARENA LIVE and tavern lights react to bass.
- **[Monitor](docs/en/guide/sessions.md#monitor) and [HEROES activity](docs/en/guide/party.md#the-3-party-modes-off--swarm--lab)**: The Monitor tab next to TODO shows the open session's estimated output rate (`tok/s`) and the server's CPU, GPU, memory and free space. GUILD → HEROES shows each model's live activity and recent work across regular sessions, GameMaster and SWARM, kept separate from past RAID stats.
- **Diagrams, HTML preview and artifacts in the LOG**: Renders Mermaid diagrams (flowcharts and sequence diagrams) and text interval diagrams as SVG with source toggle and copy controls. The file viewer previews static HTML in isolation (scripts and network access disabled), and GameMaster can open artifacts from sessions it runs.
- **[TRACE (Agent Trace Recorder)](docs/trajectory-logging.md)** (Japanese): Local AI action recorder with automatic masking (OPTIONS → TRACE, off by default). Masks Windows, WSL, MSYS2, Cygwin and URI paths with one consistent mapping, supports in-app trace review, and runs mandatory secret/path audits and provider-policy checks before debug or training export.
- **[USAGE](docs/en/guide/sessions.md#linked-harnesses-run-claude-code--codex--grok-build--gemini-cli-from-outside)**: The usage and limits of Claude Code, Codex, Grok Build, Antigravity, Ollama Cloud, DeepSeek and OpenRouter on one screen, with a graph of the last 7 days and the time each limit will run out.
- **[Sessions and groups](docs/en/guide/sessions.md#sessions)**: Sessions run on the server and keep working after you close the browser. Organize session tabs into named groups that open as a list under the group button, with status marks and sounds for waiting approvals, errors and finished turns.
- **[Cards from other sessions](docs/en/guide/approvals.md#approvals-boss-encounter)**: Answer an approval in a session you are not looking at, without going to that session.
- **[What the AI reads](docs/en/guide/sessions.md#what-the-ai-reads-system-prompt-agentsmd-environment)**: 📜 GRIMOIRE shows the system prompt, AGENTS.md, environment and tools given to the AI, at any time.
- **[Input: files, images, voice](docs/en/guide/sessions.md#input-files-pictures-voice)**: Drop or paste files and images into the input box. For voice, use 🎙 VOICE or `Alt`+`V`.
- **[Characters](docs/en/guide/sessions.md#making-characters-guild--characters)**: Have an AI (Codex, Grok Build, Antigravity, Gemini CLI) draw a new character for the cut-ins and the ARENA hero. Also supports your own images and 3-pose hosts for ULTIMATE.
- **[One-line work fold in the LOG](docs/en/guide/sessions.md#sessions)**: Each turn's thinking, tool calls and commands fold under one expandable summary line, so the prompt, one work line and the final answer stay easy to read (WORKER LOG stays unfolded).
- **[Images and videos in the LOG](docs/en/guide/sessions.md#images-in-the-log)**: Images and videos (`mp4`, `webm`, `mov`, up to 500 MB) the AI made or read show as thumbnails in the LOG. Click to view full size or play.
- **[Dedicated shell (`crunch-sh`)](docs/en/guide/start.md#start)**: Optional Rust shell binary for running commands, parallel batches, background sessions, command guards and fast file/image helpers (`node scripts/sh-release.mjs fetch`). Falls back cleanly to Node.js when absent or `CRUNCH_SH=off`.
- **[Kernel (Lean 4 v0.5.0 · 37 theorems)](docs/en/guide/party.md#kernel-a-program-with-the-rules-for-tasks-and-resources-proved-in-lean)**: A program with the rules for tasks, resources, and LAB contracts proved in Lean 4 (`no sorry · standard axioms`: 31 Swarm/resource theorems + 6 LAB invariants L1–L6). Prebuilt binaries (`crunch-kernel` and `crunch-sh`) download via direct HTTPS first, falling back to OS `curl` (proxy and OS CA certificates) and `gh`, or a mirror URL (`CRUNCH_KERNEL_BASE_URL` / `CRUNCH_SH_BASE_URL`), always with SHA-256 verification.
- **[LAB (Preview)](docs/en/guide/party.md#lab-divergent-exploration-and-multi-stage-verification)** and **[Swarm](docs/en/guide/party.md#swarm)**: Swarm runs several AIs on a shared board under kernel enforcement and resumes across normal server restarts. LAB is a preview feature in development for multi-generation `audit` and `optimize` exploration with Scope Contract approval, Problem Swarm, Reference Vault, 7-stage Verification Cascade, Chef → Taster local persona feedback, Allowlist Proxy, `crunch-mouse` GUI evidence, `authorized_external` safeguards (requiring kernel v0.5.0+), and fail-closed VDP evidence bundles.
- **[CRUNCH](docs/en/guide/sessions.md#when-a-conversation-gets-long-crunch)**: For AIs on Crunch Code's own loop, when a conversation comes near the model's limit, the old turns become one summary. The turn goes on. `/compact` does it at once. When a linked harness compacts on its own, the LOG shows the same line.
- **[Maths in the LOG](docs/en/guide/sessions.md#maths-in-the-log)**: LaTeX in a reply (`$$ … $$`, `$ … $`) shows as maths in the LOG, drawn by the browser on a PC or a phone. `$5` and `$HOME` stay as text.
- **[Links in the LOG](docs/en/guide/sessions.md#links-in-the-log)**: URLs in an agent's answer (http and https) open in a new tab. URLs inside code stay text.
- **[New-version notice](docs/en/guide/start.md#when-a-new-version-is-out)**: Once a day the server reads crunchcode.app/latest.json (only that file is requested) and shows a bar when a newer Crunch Code is out. Turn it off in OPTIONS → DATA or with `CRUNCH_UPDATE_CHECK=off`.
- **[Screen language](docs/en/guide/sessions.md#screen-language-日本語--english)**: The screen is in Japanese and English. The language of the AI's replies is a separate choice, from 20 major languages.
- **[ARENA taps](docs/en/guide/game.md#arena-taps-clicks)**: Taps less than one second apart raise the tap count, and each step pays more Cr per tap.
- **[Cr games](docs/en/guide/game.md#arena-games)** are available while the AI works. The ARENA and tavern have DOUBLE UP, HOLD'EM and the slot game SHIP IT, dealt by the mascot. Cr can go below zero (debt). You cannot bet while in debt, and the next turn that ends successfully pays off the debt.

## Supported AI

| Type | AI | What runs the tools |
|---|---|---|
| Own loop | DeepSeek (built in). OpenAI, OpenRouter and Ollama (local, no key) can be added with one click. Other OpenAI-compatible APIs can be added too | Crunch Code |
| Linked harnesses | Claude Code, Codex, Grok Build, Antigravity (installed on this PC and logged in) | Each harness |
| Linked harnesses on trial (ACP) | OpenCode, Kilo Code, Mistral Vibe, GitHub Copilot, Command Code, Cline, Goose, Kimi Code, oh-my-pi, Qwen Code (installed on this PC and logged in; not yet tried with their real CLIs) | Each harness |
| Linked harness with an API key | Gemini CLI (installed on this PC, with `GEMINI_API_KEY`). A personal Google account sign-in no longer works since June 2026 | Gemini CLI |
| Mock | MOCK AGENT (no key; it returns fixed replies only; for trying things out) | Nothing (it does not touch files or run commands) |

Set models and keys in ⚙ OPTIONS → MODELS on the screen. When no model can be used, the mock runs. See [OPTIONS → MODELS](docs/en/guide/sessions.md#options--models) and [Linked harnesses](docs/en/guide/sessions.md#linked-harnesses-run-claude-code--codex--grok-build--gemini-cli-from-outside).

## Start

```sh
git clone https://github.com/balaena01/crunch-code
cd crunch-code
npm start            # open http://127.0.0.1:3939 in a browser (no dependencies / Node 16.17+)
npm run tailnet      # also open it from phones and tablets (Tailscale; prints the URL and a QR code)
```

You need Node.js 16.17 or newer. There are no dependencies (no `npm install`).

Windows desktop packaging (`desktop/`, Tauri v2 + NSIS `.exe` installer bundling Node 22 LTS, `crunch-sh.exe`, and the optional Lean kernel) is also included for running Crunch Code as a Windows desktop app.

The first time you open it, the SETUP screen appears. It checks which AIs are installed and logged in, then sets the default model, the backstage model and the screen effects in three steps. You can skip any step. See [First-run setup](docs/en/guide/start.md#first-run-setup-setup).

After you update the code, you can restart the server from the screen: "Restart the server" in ⚙ OPTIONS → DATA, or ask GameMaster. If the new code cannot start, the running server keeps going. See [Restarting the server](docs/en/guide/start.md#restarting-the-server-options--data).

Environment variables and phone settings: [docs/en/guide/start.md](docs/en/guide/start.md).

Crunch Code itself collects nothing. Every place it connects to is listed in [docs/en/guide/privacy.md](docs/en/guide/privacy.md).

## Documentation

The user guide is in English; the developer documents after it are in Japanese.

- [docs/en/guide/README.md](docs/en/guide/README.md): the user guide (table of contents). The Japanese original is [docs/guide/README.md](docs/guide/README.md)
- [docs/development.md](docs/development.md): URL parameters for development, adding a language
- [docs/testing.md](docs/testing.md): how to run the tests and what they check (screenshots with `npm run shot` too)
- [docs/skills.md](docs/skills.md): where skills live, how each AI gets them, use counts and LV
- [docs/architecture.md](docs/architecture.md): file layout, API, events, how the linked harnesses work, instructions sent during a turn (queue and inbox)
- [docs/character-sprites.md](docs/character-sprites.md): how character art is made, and its rules
- [docs/brand-guidelines.md](docs/brand-guidelines.md): logo, icons, colours
- [docs/ultimate.md](docs/ultimate.md): ULTIMATE CRUNCH UI MODE (Preview) controls, rendering design, asset updates and checks
- [docs/computer-use.md](docs/computer-use.md): Crunch Mouse (isolated GUI automation) integration, Lean 4 kernel checks and permission-mode guards
- [docs/trajectory-logging.md](docs/trajectory-logging.md): Agent Trace Recorder (TRACE) masking rules, policy controls and export formats

## Reporting problems

- Bugs and ideas: open one from [Issues](https://github.com/balaena01/crunch-code/issues/new/choose). Japanese or English is fine.
- Security holes: do not open an issue. Report them privately, as [SECURITY.md](SECURITY.md) says.

## Support Crunch Code

**Fund the dev, not the casino.**

Crunch Code is free, and it stays free. If it helps you, you can support its development on [GitHub Sponsors](https://github.com/sponsors/balaena01).

Cr is play money: real money buys nothing in the game.

| Plan | Per month | What you get |
|---|---|---|
| Adventurer | $5 | A sponsor badge on GitHub |
| Guild Member | $10 | Your name in the app's credits |
| Guild Master | $25 | Your name on a monster in the ARENA |
| Legendary Patron | $100 | Your name or logo on the website |
| Corporate Sponsor | $500 | Your logo on the website and in this README |

A sponsor gets honour and a name, nothing else. The app never checks who is a sponsor: there are no accounts and no telemetry.
