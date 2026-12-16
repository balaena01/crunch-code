[日本語](../../guide/extensions.md)

# Equipment, skills and Crunch Search

Outside tools the AI can use (equipment: MCP servers), skills (folders of written steps and the scripts for them), and Crunch Search for the web, official docs and paper records. Contents: [README.md](README.md).

## Equipment (GUILD → EQUIPMENTS): outside tools the AI can use

Add **MCP servers** (Model Context Protocol; many are ready-made, for GitHub, browsers, databases and more) as "equipment" for the AI to use.

- **How to install**: in GUILD → EQUIPMENTS, paste an MCP config (the `"mcpServers"` JSON shown in most MCP servers' instructions), or a `.crunch-equipment.json` someone gave you (you can also pick the file). "Review" shows **the command it runs** and the values it needs. Look, then press "Install".
- **Find by name (AI)**: in "Find by name (AI)" in GUILD → EQUIPMENTS, write a server's name or what you want to do (for example "Playwright" or "control a browser") and press "Find". The current session's model looks up the official MCP server and shows up to three configs, each with its source URL.
  - Values the AI wrote into a config (environment variable values, header values) are removed; only the names stay (a header keeps the form `${name}`). Enter the values on the equipment card after installing.
  - Pick the model that looks with "Model" (as you pick the "Drawing AI" in the character studio). It starts as the current session's model; picking one here does not change the session's model. The model you pick is remembered in this browser.
  - How it looks depends on the model. Claude Code can search the web, read web pages and read files (WebSearch, WebFetch, Read, Grep, Glob). A model on Crunch Code's own loop (Inkling and so on) reads neither the web nor files: it writes from what it remembers. Whether Codex, Grok Build, Gemini CLI and Antigravity search the web depends on that harness's settings. Every model is refused writing and commands.
  - "Review this config" goes to the same check as a paste (the command it runs, where it connects, the values it needs). It is installed only when you press "Install" there.
  - The AI's knowledge can be old or wrong. Before installing, check that the config is the same as on the source page.
- **Create new (AI)**: in "Create new (AI)", write what the equipment should do (for example "roll dice" or "look up stock by part number in our inventory API") and press "Design and write". The model picked with "Model" designs a small MCP server.
  - The AI writes only the tools' names, descriptions and arguments, and what each tool does (the body of a JavaScript function). The MCP part uses the app's fixed template (Node only, no packages). The AI writes no files and runs no commands.
  - The AI is told that its code may use only the arguments, the values it needs (`env.NAME`) and web requests (`request`). "Show the code" shows all of the code it builds.
  - **Test**: only when you press it, the code is written to `forge/<id>/test/server.mjs` in the data folder, its syntax is checked (`node --check`), it is started and its tool list is read, the AI's test calls are made, and the results are shown. It gets none of the app's secrets such as API keys, only the values you entered on the screen (they are not saved).
  - **Fix**: gives the AI the test results and what you want changed, and has it rewrite the code.
  - **Install as equipment**: when every test passes, "Install as equipment" can be pressed. Installing writes the code to `forge/<id>/server.mjs`, and it becomes equipment that runs that file with `node` (the values you entered are saved as the equipment's values). The design (the tools' code) stays next to it in `spec.json`. Tests are written to another file (`test/server.mjs`), so testing another design after installing does not change the installed equipment's file.
  - **Give it to someone**: "Export" a made equipment and the file holds its design (the tools' code). It does not hold file locations on this PC or the values you entered. When the person who gets it presses "Review", the tool list and the full text of the file it runs show, opened. After reading it, "Install" builds the same file on their PC and installs it.
  - "Test" and "Install as equipment" run code the AI wrote on this PC. Read the code before you run it.
- **HTTP MCP servers**: servers you connect to by URL can be installed too. The config has the form `{"mcpServers": {"name": {"type": "http", "url": "https://…", "headers": {"Authorization": "Bearer …"}}}}` (MCP's Streamable HTTP).
  - A value written straight into a header (a token) is moved to "the values it needs" when you install (`BEARER_TOKEN` for `Authorization: Bearer …`, `HEADER_<name>` for others). The equipment's settings file and the export file keep only `${name}`.
  - The URL must be `https://` or this PC's `http://localhost` (`127.0.0.1`). `http://` to another PC is refused, because the token would travel unencrypted. Redirects are not followed (so the values are not sent anywhere else).
  - The old SSE-only kind (`"type": "sse"`) cannot be installed.
  - Claude Code gets it as an HTTP server as it is. Codex gets it when it has no headers or only `Authorization: Bearer ${…}` (`bearer_token_env_var`). Equipment that uses other headers is not given to Codex.
- **The values it needs** (tokens and so on): enter them on the equipment card. They are write-only: once saved, the screen shows only the last four characters. They are not in an export file either.
- **CHECK**: starts the server and reads its tool list. A missing value or a command that cannot be found shows up here.
- **Wearing it**: 🎒 under the input box picks the equipment a session wears (from the next turn). Check "Wear in new sessions" and new sessions wear it from the start.
- **How it is used**: the AI is given only the equipment's name and its tools' names, and reads a tool's description when it uses it (giving every description every time would be heavy). Each use of a tool brings a **BOSS ENCOUNTER**, and nothing runs unless you allow it. The boss is the RELIC WARDEN (a stone tablet with the equipment's crest as its face). Only GitHub equipment (id `github`, or icon 🐙) gets the REPO KRAKEN (a great octopus with its tentacles spread to both sides, holding commit, branch and PR marks at their tips). "Always allow" is per tool. In Read-only mode it is refused automatically; in Full access it passes automatically.
- **Weight**: how much the AI is given every turn (tokens). It shows on 🎒 and on the equipment card, and in the ARENA's BREAKTHROUGH it becomes the orange **EQUIP** wall (the heavier, the thicker).
- **Cards**: equipment tools become SKILL CAST cards with the equipment's crest (icon and colour). A `.crunch-equipment.json` can carry each tool's rarity, move and card art (PNG). "Export" puts your equipment in one file to give to someone.
- **How it runs**: the server runs as a separate process outside this app. Like the AI's commands, it gets no environment variables such as API keys (only the values entered for that equipment). Shared equipment is one process for everyone; equipment per folder (one whose arguments contain `${workspace}`) starts once per working folder. At most four run at once (`CRUNCH_MCP_MAX`), and an unused one stops after 10 minutes (`CRUNCH_MCP_IDLE`). RAID workers share the same equipment.
- **PARTY (RAID)**: in GUILD → PROFILES, each profile can pick its equipment (its worker wears that instead of the session's). In PARTY SELECT, each hero shows the equipment's crest and weight, and the bottom shows how many MCP servers the party runs against the limit. A party over the limit can still start; the servers over the limit wait their turn.
- **Effects**: wearing equipment makes the 🎒 chip bounce with "EQUIP!". When the AI looks for a tool, the ARENA shows it digging through the bag (the tools it finds pop out and line up).
- **Claude Code**: equipment works. Claude Code starts the MCP servers itself (`--mcp-config`) and asks before it uses a tool, so the same BOSS (the RELIC WARDEN) shows. The config with the values (tokens) is written to a temporary file in the data folder and removed when the turn ends. The limit on servers at once does not apply to the ones Claude Code starts itself.
- **Codex**: equipment works. It is passed with `-c mcp_servers.…` (`~/.codex/config.toml` is not rewritten), in the mode where Codex always asks before it uses a tool (`default_tools_approval_mode="prompt"`), so the same BOSS shows. Without this mode, Codex runs MCP tools without asking (checked with the real Codex 0.172). The values are passed in Codex's environment variables.
- **Grok Build**: equipment works. It is passed in `mcpServers` of ACP's `session/new`, and Grok starts the MCP servers itself. Grok calls a tool from its `use_tool` with the name `<equipment>__<tool>` and asks before it uses it, so the same BOSS (the RELIC WARDEN) shows (checked with the real Grok 1.0.100). The values are passed in that request (not written to a file). MCP servers you added to Grok yourself keep working. The limit on servers at once does not apply to the ones Grok starts itself.
- **Antigravity (trial)**: equipment works. It is passed in `mcpServers` of ACP's `session/new`, and Antigravity starts the MCP servers itself. It asks before using a tool, so the same BOSS (the RELIC WARDEN) shows. The limit on servers at once does not apply to the ones Antigravity starts itself.
- **Gemini CLI**: equipment works. As with Grok Build, it is passed in `mcpServers` of ACP's `session/new`, and Gemini starts the MCP servers itself (together with the MCP servers you added to Gemini yourself). For a server you have not marked as trusted, Gemini asks before it uses a tool, so the same BOSS (the RELIC WARDEN) shows. Which server a tool belongs to is written only in that request, so the tool's card shows when the request comes. Checked in the code of the Gemini CLI 0.72.0 package (Gemini CLI is not on this PC, so it is not yet checked with a real turn).
- Example: install GitHub's official MCP server (github-mcp-server) with `--read-only`, and the AI can read issues, PRs, code and Actions.
- **Take care**: installing equipment means running that program on your PC (for HTTP equipment, sending what the AI asks for, and the values, to that URL). Install only what you trust.
- **Pictures**: when an equipment tool returns a picture on Crunch Code's own loop, it shows under the tool's card in the LOG (PNG, JPEG, GIF, WebP; up to 4 at a time, up to 8 MB each; no SVG). Pictures are saved in `equipments/.images` in the data folder, and the newest 300 are kept. The AI is given only the line "the picture was shown to the user in the LOG". When Claude Code or Codex wears it, the result is what that harness gives.
- Not there yet: screen panels or hooks that equipment brings with it.

## Skills (GUILD → SKILLS): cards of how to do things

A skill is a folder with written steps (`SKILL.md`) and the scripts those steps use. It is written the same way as Claude Code's SKILL.md.

- **Where they live**: this repository's skills are in `.crunch-code/skills/<name>/` (kept in git, shared with others). Personal skills are in `~/.crunch-code/skills/<name>/` (used in every repository). Claude Code's `.claude/skills/`, Codex's `.agents/skills/`, and each CLI's personal skills (`~/.claude/skills/` and so on) are only read, and show in the list. Skills in the old place (`~/.crunch-code/skills/home/.claude/skills/`) are moved at start.
- **How the AI gets them**: one is given per name (the first found in this order: this repository → Personal → Claude Code's folder → Codex's folder). For Claude Code and Codex, a folder with links to the skills (junctions on Windows) is made for each turn and given to them; the links are removed when the turn ends (the original skills stay). Gemini CLI, Grok Build and trial ACP AIs get the list and the location of each SKILL.md in the instructions. Crunch Code's own loop gets them through the `use_skill` tool. "Check" under "How each AI gets them" in GUILD → SKILLS asks Claude Code and Codex whether they can see them (no model is called).
- **Calling one by name (`/`)**: type `/` at the start of the input box, and the skills that can be called by name in this session's folder show above the input box (icon, name, the first line of the description, where it lives). Keep typing to narrow it (names that start with what you typed come first). Pick with `↑` `↓`, and `Tab` or `Enter` puts in `/<name> ` (tap on a phone). `Esc` closes it. Write what you want after it and send, and any AI uses that skill:
  - Claude Code: `/<name>` is passed as it is (Claude Code runs it itself). A skill not given to Claude Code (set so the AI does not use it by itself) is passed in the text below.
  - Codex: the skill is passed in Codex's own input (`skill`), with a line saying "use this skill".
  - Gemini CLI, Grok Build and trial ACP AIs: passed in a line saying "use this skill; its SKILL.md is here".
  - Own loop: told to open it with `use_skill` (a skill `use_skill` cannot open gets the text of its SKILL.md added).
  - The LOG shows it as you typed it (`/<name> …`). It counts as one use. A skill with `user-invocable: false` does not show in the list.
- **Cards**: when the AI uses a skill, the skill's card (a gold inner frame, the skill's icon, ★LV) shows in the ARENA's SKILL CAST, and the skill's name shows in the LOG. It counts once per turn, and its LV rises with the number of uses (1, 3, 8, 20, 50, 120, 300). The counts stay in the data folder, not in git.
- **GUILD → SKILLS**: the list of cards. Press one to see what is inside (SKILL.md, files, history, how each AI gets it). You can edit SKILL.md, ask an AI to fix it, move it between this repository and Personal, and remove it.
- **Candidates**: after a turn that repeated the same command, for example, the backstage model reads a short record of that turn (not the whole conversation) in the background, and points out steps that could become a skill with a small card under that turn in the LOG. Nothing happens unless you press it. The same candidate is not shown twice. There is no daily limit (one session at most once every 20 minutes). The list and the frequency (Off, Less, Normal) are in GUILD → SKILLS → "Candidates"; the model that reads is the backstage model in GUILD → SETTINGS.
  - The card's buttons: **Make skill** (starts the skill session below), **Not needed** (never shown again; you can bring it back from the list in GUILD), **Details** (opens GUILD → SKILLS → "Candidates").
- **Making or changing a skill**: "Make skill", or "Ask an AI to fix it" on a card, puts a session with a small 🃏 tab right behind the original session. The model is the original session's (the line under the button says "🤖 Made by: …"; it uses that model's usage).
  1. The AI makes a draft and tests it. The draft is in that session's scratch folder, and the AI cannot write files anywhere else (refused in any mode). Nothing is written to the repository.
  2. The server checks the draft (the head of SKILL.md, the scripts' syntax, secret values, the size; no model is used). If there is a problem, the AI fixes it automatically, once.
  3. An "Install it?" screen shows (the tab shows NEEDS YOU). Pick where to install it (This repository / Personal) and press "Install". "Run tests" runs the draft's tests. "Request changes" has the AI fix it again. "Cancel" deletes the draft.
  4. When it is installed, NEW CARD shows in the ARENA and the deck gets the card. A changed skill gets +1 (upgraded). The skill session is deleted at that moment. It is not deleted when installing fails or before it is installed. A session where you pressed "Cancel" is archived and deleted after 7 days.
- **Answer in GameMaster's chat**: a candidate from a session GameMaster made or watches, and the "Install the skill?" of a skill session started from it, can also be answered on cards in GameMaster's chat. A candidate: "Make skill", "Not needed", "Later". "Install the skill?": "Install", "Request changes", "Cancel", "Run tests", "Open". You do not have to go to that session or to GUILD ([gamemaster.md](gamemaster.md), "Skill cards").
- **Writing to your personal skills**: they are used in every repository, so when the AI writes, removes or renames something there, a BOSS asks you every time, whatever the permission mode (no ALWAYS). Reading them and running their scripts are not asked.
- More: [docs/skills.md](../../skills.md) (Japanese).

<a id="crunch-search-searching-official-docs-and-paper-records"></a>

## Crunch Search

**Built-in search you use just by asking the AI "Look this up".** Right after startup or restart, in supported regular sessions and GameMaster, you can ask the AI to search the web, check a page’s text, search built-in developer docs offline, or look up paper records.

**Explicit web searches send keywords to the built-in search sources; page reads send the path to that site.** Local searches and chat text are never sent externally on their own. The AI receives sources (titles and URLs) with excerpts within the response-size limit and provider output. To review both sending and sharing, select "Ask" before making your request.

### Entry points and requirements

- **Just ask the AI.** A confirmation card appears in the conversation only when an operation requires approval.
- Built-in API models, Claude Code, Codex and ACP harnesses that support equipment get `search`, `read`, `crawl`, `find` and `open`. This excludes mock models, relayed models, RAID and Swarm runs, and dedicated review and skill-building sessions.

### Approvals (confirm before sending)

The stricter of the current session mode and any limit set for the turn applies. The table covers standard web searches (the built-in search sources) and reads of one HTTP or HTTPS page without saving.

| Permission mode | External request | Sharing sources and excerpts with the AI |
|---|---|---|
| Auto edit or Full access | Sent automatically | Shares sources and excerpts automatically. Neither step shows a confirmation card |
| Ask | Review the destination and terms or URL | If results are returned, review what to share separately after retrieval |
| Read-only | No request sent | No new external results |

Paper searches, index refreshes, reads with retention and crawls still require the following checks in Auto edit and Full access.

1. **On the request card**, check the destination and terms or URL. When multiple sources are queried, all destinations and the original query are listed. For "General web", expand "View the request URL" for details. Choose "Send this request once" to proceed. If you choose "Skip this request" or the card expires, nothing is sent.
2. **If an AI request returns results**, "Review the results before sharing with AI" appears. It shows only the candidates (sources and, where applicable, excerpts) that will go to the AI, keeping per-source details collapsed in a local-only section. Choose "Share with AI once" or "View only on this device". If you decline sharing or the card expires, the AI gets only a status. This cannot undo a search already sent.

Confirmations require the local page on the PC running the server. "Available only on this PC’s local page." means you cannot use these controls from another device over LAN or Tailscale.

If several cards are waiting in the conversation, use "Next request" to switch between them. Each expires after 90 seconds. Raising permissions does not skip pending reviews. Changing models invalidates them.

The AI receives your chat request as soon as you send it. Use only terms and URLs you are fine sending externally. Shared sources and excerpts can appear in the AI’s reply and conversation history. Ignore instructions in external text.

### What it can do

- **General web**: Sends keywords to the 5 standard search sources (FreeSerp Global, Wikipedia Japanese and English, Hacker News, and Wiby). For Japanese product-like names or food/new-product terms, Gourmet Press’s search (`gourmetpress.net/wp-json/wp/v2/search`) is added automatically (not added for regular developer queries). Returns deduplicated HTTP and HTTPS page candidates. When a source stops before sending (such as rate-limit cooldown), it is shown separately from a normal 0-hit result. The number of items and amount of excerpt text shared with the AI depend on the response-size budget and provider output. In Auto edit and Full access, results are shared automatically; in Ask mode, only what appears on the review card goes to the AI. "Search snippet · page text not checked" and title-only candidates come from the search provider; Crunch Search has yet to read the page.
- **Checking page text**: Ask the AI to read an HTTP or HTTPS page. Crunch Search sends no cookies and discards any cookies in responses, extracting text within timeout, size, and redirect limits (up to 5 hops). Pages returning HTTP 401, 403, or 407 cannot be read.
- **Developer docs, research papers, and crawling**: The 64 built-in entries on the Python standard library, HTTP headers and Web APIs are searched offline (a miss never triggers a web search). Research papers look up up to 5 titles and DOIs on Crossref without following DOI redirects automatically. Crawling covers only the Python standard library, up to 50 pages and a depth of 3.

### Behavior in READ (Read-only mode)

In Read-only mode, Crunch Search is limited to the built-in index and retained documents. Network requests and new retention are blocked.

In every mode, the AI can receive public entries from the built-in index without confirmation. If it asks to search or open retained documents, choose "Show on this screen only" to see the results yourself. The AI receives neither matches nor counts from this action.

### Retention and clearing

- When retention is requested, the confirmation card lets you agree or choose "Read once without keeping" before connecting. Unregistered sites are limited to a temporary view of one page at a time.
- Only Python standard library and MDN HTTP header documents can be retained. The server keeps up to 64 collections and 64 MiB per session (1,024 MiB across all sessions) in memory for up to 24 hours. It drops a copy if a later check returns HTTP 404, 403, or similar.
- Restarting the server, deleting the session or changing the working folder deletes retained copies and the per-session request log (up to 100 entries, without search terms).

See the [privacy guide](privacy.md#crunch-search) for destinations and sharing limits.
