[日本語](../../guide/privacy.md)

# Where it connects, and what stays on this PC

Where Crunch Code connects to outside this PC, what stays on this PC (in the data folder), and how to stop and delete each. Everything here was checked in the code (2026-12-14). Contents: [README.md](README.md).

## Crunch Code itself collects nothing

- There is no code that sends how you use it, errors or screen actions anywhere. No telemetry, no analytics, no error reports are sent. It has no dependencies either (`package.json` has no `dependencies`).
- To report a problem, use "Diagnostics" in OPTIONS → DATA: you read the text yourself, then copy and paste it. The app sends nothing ([Diagnostics](#diagnostics)).

## What you send to a model company follows that company's rules

This splits into two.

- **What Crunch Code decides**: Crunch Code itself collects nothing. Where it sends what is as listed in "Where it connects" below.
- **What Crunch Code does not decide**: how a model company stores and uses what was sent to its model (instructions, file contents, command output, pictures). That depends on each company's terms and on your contract with the company (a contract not to store data, ZDR and so on).
- With the linked harnesses (Claude Code, Codex, Grok Build, Gemini CLI), each CLI talks to its own company with your login. What the CLI itself sends (its own usage records and so on) depends on that CLI's settings.

## Where it connects

| To | When | What is sent | How to stop it |
|---|---|---|---|
| [Model APIs](#model-apis-crunch-codes-own-loop) | Each step of a turn, PARTY, Swarm, finding and making equipment, the backstage model | Instructions, the conversation, attachments, tool results, the API key | Do not pick that model. The mock does not connect |
| [Linked harness CLIs](#linked-harness-clis) | The check at start, turns, USAGE, sign-in | What the CLI sends to its own company | Do not install the CLI, or do not sign in |
| [Backstage model](#backstage-model) | Prohibition candidates, the one-line description of a BOSS, skill candidates | The text of CLAUDE.md and AGENTS.md, command text, a short record of a turn | "Off" in GUILD → SETTINGS |
| [Official USAGE APIs](#official-usage-apis) | When USAGE is read, and the automatic record every 30 minutes | That provider's API key | `CRUNCH_USAGE_AUTO=off` (the automatic record only) |
| [Getting the kernel](#getting-the-kernel-github-releases) | Once at startup, when there is no usable kernel | A download request | `CRUNCH_KERNEL_FETCH=off` |
| [Getting `crunch-sh`](#getting-crunch-sh-github-releases) | Only when you run `scripts/sh-release.mjs` (not downloaded at startup) | A download request | Do not run the fetch script; `CRUNCH_SH=off` |
| [New version check](#new-version-check-crunchcodeapp) | One minute after start, then every 24 hours (once, by the server) | Only the request for `latest.json` | OFF in OPTIONS → DATA, `CRUNCH_UPDATE_CHECK=off` |
| [Web Push](#web-push-phone-notifications) | When a device that turned it on is told something | The encrypted notification text | Turn "Phone notifications" off |
| [Tailscale](#tailscale) | When started with `npm run tailnet` | Requests to this PC's Tailscale | Start with `npm start` |
| [CrunchServer](#crunchserver) | When you added an autonomous agent and send a turn in its session, or a message of the agent's own starts one | The requests the agent comes for (the conversation, the tool list, tool results, attachments). Crunch Code does not send them out itself | Add no agent, remove it, or turn off "Use CrunchServer" in OPTIONS → MODELS |
| [Equipment (MCP servers)](#equipment-mcp-servers) | When the AI uses an equipment tool, and "CHECK" | What the AI asked for, the values you entered | Do not wear it, or remove it |
| [Crunch Search](#crunch-search) | In Auto edit and Full access, AI searches on the default provider and single public HTTPS page reads without saving run without confirmation. Ask checks sending and sharing separately. Read-only stays offline | Terms to the provider, paths to sites you read. Eligible sources and short excerpts to the AI | Turn off AI search or switch to Read-only before asking |
| [Commands the AI runs](#commands-and-tools-the-ai-runs) | Commands and tools you allowed | Depends on the command | The permission mode, prohibitions |
| [The screen (browser)](#outside-things-the-screen-browser-reads) | Voice input, signing up for notifications, pressing a link. Opening the page alone connects nowhere | Voice, the browser's ordinary requests | See below |

### Model APIs (Crunch Code's own loop)

- To: the Base URL of the provider in OPTIONS → MODELS. The built-in DeepSeek is `https://api.deepseek.com`. One click adds OpenAI (`https://api.openai.com/v1`), OpenRouter (`https://openrouter.ai/api/v1`) or Ollama (`http://127.0.0.1:11434/v1`, only inside this PC). Others: a custom API and `CRUNCH_BASE_URL` (`server/settings.js`, `server/agent.js`).
- When: each step of a turn that uses that model. It is also used for a PARTY's plan, workers, desk and review, for the Swarm, for "Find by name" and "Make new" in GUILD → EQUIPMENTS, and for the backstage model (below).
- What is sent: the system prompt (the working folder's path, the OS, the reply language, the text of AGENTS.md and CLAUDE.md, the date and the git branch), the conversation, attached files and pictures, tool results (the contents of files read, command output), and the API key (the `Authorization` header).
- "🔍 Get available models" asks `<Base URL>/models` once, with the API key (`server/routes/app.js`).
- When a conversation gets long (CRUNCH, [sessions.md](sessions.md#when-a-conversation-gets-long-crunch)): a request for a summary of the old turns is sent to the same Base URL. What is sent: the text of the old turns being summarized (tool results and the like are cut short). If the backstage model is a model at the same Base URL, that model is asked. It is never sent to a different place (`server/crunch.js`).
- To know the model's limit, it asks before each step of a turn. It does not ask while it remembers the answer (`server/crunch.js`; it does not ask when the model's settings have `context`, or when `CRUNCH_CONTEXT_LIMIT` is set): Ollama gets `/api/ps` and `/api/show` (no key is sent; remembered for 60 seconds), ollama.com gets `/api/show` (with the key), OpenRouter gets `<Base URL>/models` (no key is sent; remembered for 6 hours). Only the model's name is sent.
- How to stop it: do not pick that model. The mock (MOCK AGENT) does not connect anywhere.

### Linked harness CLIs

Claude Code (`claude`), Codex (`codex`), Grok Build (`grok`) and Gemini CLI (`gemini`) run on this PC (`server/harness/`). Each CLI talks to its own company with your login.

- When the server starts, and when you open the model list (if the last check is more than 10 minutes old): it reads the version (`--version`), the sign-in state (Claude Code: `auth status`; Codex: the app-server's `account/read`) and the model list (Codex: `model/list`; Grok Build: `models`).
- Turns, PARTY, character making, the backstage model, finding and making equipment: the instructions and the conversation are passed to the CLI. They include the instructions Crunch Code adds (reply rules, the scratch folder, prohibitions).
- USAGE: Claude Code: `claude -p /usage`; Codex: the app-server's `account/rateLimits/read`; Grok Build: `_x.ai/billing` of `grok agent stdio` (Grok reads the plan's usage from grok.com; no prompt is sent). The server's automatic record reads it once every 30 minutes. Grok Build is also read once at the start of each turn (to tell you when the limit is near).
- Equipment: Grok Build and Gemini CLI are given the session's equipment as MCP servers (the values you entered go in the same request). The CLI starts the servers.
- Sign in and sign out: a button on the card opens the CLI's sign-in command in a new terminal.
- How to stop it: do not install the CLI, or do not sign in. A CLI that is not found is not run. `CRUNCH_CLAUDE_BIN`, `CRUNCH_CODEX_BIN`, `CRUNCH_GROK_BIN` and `CRUNCH_GEMINI_BIN` can point to other executables.
- **Trial AIs** ([sessions.md](sessions.md#trial-ais-run-over-acp)): Antigravity (`agy`, Google), OpenCode (`opencode`), Kilo Code (`kilo`), Mistral Vibe (`vibe-acp`, Mistral), GitHub Copilot (`copilot`, GitHub), Command Code (`cmdc`), Cline (`cline`), Goose (`goose`), Kimi Code (`kimi`, Moonshot), oh-my-pi (`omp`), Qwen Code (`qwen`). Only the ones installed are run. Each uses your login or key, and the CLI itself talks to its own company (or to the provider of the model picked in that CLI).
  - At start, and when you open the model list (if the last check is more than 10 minutes old): the version (`--version`), ACP's `initialize` and `session/list` (the sign-in state; no prompt is sent), and the model list (Antigravity, OpenCode and Kilo Code: `models`).
  - Turns: the instructions and the conversation are passed to that CLI's ACP (including the instructions Crunch Code adds). The session's equipment is passed to Antigravity only (that equipment's settings and values, as for the other harnesses). When GameMaster runs on that AI, it is given GameMaster's tools (the URL of this PC's Crunch Code MCP server, and a token for that turn only).
  - USAGE: only Antigravity, with `agy usage --json` (Antigravity reads the plan's usage from Google; no prompt is sent). When you open the page, and once every 30 minutes in the server's automatic record.
  - Antigravity is also used for a RAID's plan and review and for finding and making equipment (when the session's model, or the model you picked, is Antigravity). As the backstage model it is used only when you choose it in GUILD → SETTINGS or SETUP ("Auto" never picks it). Then the backstage job's words (the contents of CLAUDE.md / AGENTS.md, a BOSS's command and so on) go to Antigravity.
  - Character making (GUILD → CHARACTERS) with Antigravity picked as the "Drawing AI": the character's settings text and its reference images (attached, and as file paths) go to Antigravity. Antigravity saves the pictures it draws in `~/.gemini/antigravity-cli/brain/`, and Crunch Code reads them into the character's folder (it does not read the contents of the other files in that conversation's folder).
  - Other executables: `CRUNCH_ANTIGRAVITY_BIN`, `CRUNCH_OPENCODE_BIN` and so on (`binEnv` in `server/harness/acp-list.js`).

### Backstage model

The model used for small jobs (GUILD → SETTINGS; `server/backstage.js`). It sends through "Model APIs" or "Linked harness CLIs" above.

- Prohibition candidates: at the first prompt of a new session, if CLAUDE.md or AGENTS.md changed since the last check, their text is sent.
- The one-line description of a BOSS: when a command's BOSS shows, the command text is sent. Keys and tokens that can be recognized by their form are replaced with `[secret]` before it is sent.
- Skill candidates: after a turn that repeated the same command, for example, a short record of that turn (not the whole conversation) is sent. There is no daily limit (one session at most once every 20 minutes). With the frequency set to "Off", nothing is sent (GUILD → SKILLS → "Candidates").
- How to stop it: set the backstage model in GUILD → SETTINGS to "Off". Each job can also be stopped on its own.

### Official USAGE APIs

`server/usage.js`. The key is sent to an endpoint only when it is the provider's official host.

- Ollama Cloud: `https://ollama.com/api/balance`, `https://ollama.com/api/usage`
- DeepSeek: `https://api.deepseek.com/user/balance`
- OpenRouter: `https://openrouter.ai/api/v1/key`
- When: when you open USAGE, for the number on the USAGE button (5 seconds after the page opens, then every 15 minutes while it is on screen), and in the server's automatic record (every 30 minutes; the first one 2 minutes after start).
- How to stop it: for the automatic record, turn "Record USAGE every 30 minutes" in OPTIONS → DATA to OFF, or set `CRUNCH_USAGE_AUTO=off`. It is still read while a page is open. The three above are asked only when you have entered that provider's key.

### Getting the kernel (GitHub Releases)

`server/kernel/index.js`. If there is no usable kernel at startup, the server tries once to fetch the version in `kernel/release.json`. It uses a locally built kernel when its version matches.

- The current download source is the public `balaena01/crunch-code-kernel` repository. Older manifests without `repo` use `balaena01/crunch-code`. The repository is public, so no GitHub login is needed.
- Where to: github.com only (the file itself comes from GitHub's download host `*.githubusercontent.com`).
- The order (`server/release-fetch.js`). The next way is used only when the one before got no file.
  1. Node's HTTPS, from the public URL. No other program runs.
  2. The OS `curl` (`curl.exe` on Windows), run without a shell. curl uses `HTTPS_PROXY` / `HTTP_PROXY` and the OS's certificates. On a PC behind a company proxy, or with a company root certificate (SSL inspection), this way gets the file.
  3. `gh release download`. `--repo` names the host too (`github.com/<repo>`), and `GH_HOST` / `GH_REPO` are not passed to gh. Even when gh's default host is a company GitHub Enterprise server, it downloads from github.com.
- With `CRUNCH_KERNEL_BASE_URL=<URL>` set, the server downloads from `<URL>/<file name>` instead of GitHub, with ways 1 and 2 (for a company mirror; gh is not used).
- When all three fail, the server log shows each way's reason and how to place the file by hand (the URL, the SHA-256, `CRUNCH_KERNEL=<path>`). In the reasons, proxy host names and e-mail addresses are replaced with `<host>` / `<email>` first.
- The server checks the source fingerprint and the executable's SHA-256 against `kernel/release.json`, whichever way the file came. OPTIONS → DATA → Kernel shows the status.
- How to stop it: `CRUNCH_KERNEL_FETCH=off`. **`CRUNCH_KERNEL=off` alone does not stop the download at start** (it only stops using the kernel).

### Getting `crunch-sh` (GitHub Releases)

`server/sh/release.js`. The binary for the built-in Rust shell `crunch-sh` is **not downloaded automatically at startup**. It is fetched only when you run `node scripts/sh-release.mjs fetch` or `place`, which downloads the version pinned in `shell/release.json`.

- Download source: the public `balaena01/crunch-code` repository (`sh-v*` tags on GitHub Releases). Because the repository is public, no GitHub login is needed.
- Order: the same `server/release-fetch.js` fallback as the kernel (Node HTTPS → OS `curl` → `gh release download --repo github.com/balaena01/crunch-code`). `CRUNCH_SH_BASE_URL=<URL>` can point to a company mirror.
- Only binaries whose source fingerprint and SHA-256 match `shell/release.json` are used.
- While running, `crunch-sh` stays inside this PC. External CLIs talk to it through local HTTP MCP (`POST /api/sh/mcp` on `127.0.0.1`, with a per-turn Bearer token), and Crunch Code itself sends nothing outside (commands run inside it follow "Commands and tools the AI runs" below).
- How to stop it: do not run the fetch script. To stop using it, turn "Use dedicated shell (crunch-sh)" OFF in OPTIONS → DATA, or set `CRUNCH_SH=off` (it falls back to the standard shell).

### CI after a push (GitHub Actions, gh)

`server/gm/ci.js`. Only when "Watch CI after a push" is ON in GameMaster's menu. **OFF at first** (while it is OFF, gh never runs).

- Where to: GitHub only. It runs the GitHub CLI (`gh`) on this PC, without a shell. gh asks GitHub with your login. Crunch Code sends nothing anywhere else.
- When you turn it on: `gh --version` and `gh auth status` check that gh is there and logged in (the words of `gh auth status` name your account, so only its exit code is read).
- What it watches: after a `git push` by GameMaster or by a session it made or watches (or GameMaster's tool `ci_watch`), that commit's Actions runs. `gh run list --commit <commit>` once every 30 seconds (every 60 seconds after 10 minutes). It stops when every run has ended, when no run appears within 5 minutes, or after 2 hours. Five commits at most at a time.
- When it fails: `gh run view <run> --json jobs` for the failed jobs' names, `gh run view <run> --log-failed` for the last 15 lines of the log. Tokens, keys, e-mail addresses and credentials in URLs are replaced with `[secret]` and the like before it goes to GameMaster, as data.
- What the screen shows: the repository's name (never its owner), the branch, the first 7 characters of the commit, the runs' names and states.
- Public and private repositories alike. Actions minutes are used by the CI itself, not by the watching (its calls count towards GitHub's API limits).
- How to stop it: OFF in the menu (what is being watched stops too). GitLab and anything that is not GitHub is not watched.

### New version check (crunchcode.app)

`server/update.js`. The server checks whether a new version of Crunch Code is out. It is ON from the start.

- To: `https://crunchcode.app/latest.json` (one file on the project site; the site is served by Cloudflare Pages).
- When: one minute after the server starts, then every 24 hours. The server reads it once; it is not read once per page or per device. It is also read once when you press "Check now" in OPTIONS → DATA.
- What is sent: only the GET request for that file. The User-Agent is `crunch-code` (the same for every version and every person). The current version, IDs, settings and cookies are not sent.
- What Cloudflare keeps: as with any website, Cloudflare gets the request's IP address and time (under Cloudflare's own rules). The author of Crunch Code has set up nothing that counts who read it.
- When a new version is out, a banner shows at the top of the screen. It compares with the version in `package.json` on this PC. The result is kept in `update.json` in the data folder (the version read, and any version marked "Don't tell me about this version").
- Only when you press "Update" on this PC (`127.0.0.1`) in the Windows desktop app (`.exe`), the server downloads the installer (`.exe`) from `https://github.com/balaena01/crunch-code/releases/download/…` (trying Node HTTPS, then OS `curl.exe`, then `gh release download`; only the file request is sent). Both the server and the Tauri shell verify its SHA-256 against `latest.json` before saving it under `updates/` in the data folder and launching it. Any mismatched file or URL outside the allowlisted host is refused.
- When it cannot read it (no network, the site does not answer): one line in the server log, then it waits for the next time (24 hours later).
- How to stop it: turn "Check for new versions" in OPTIONS → DATA to OFF. `CRUNCH_UPDATE_CHECK=off` turns it off and fixes it there. A test server (`CRUNCH_PROVIDER=mock`) does not read it (it reads only when `CRUNCH_UPDATE_URL` points somewhere else).

### Web Push (phone notifications)

`server/push.js`. Sent only to devices where OPTIONS → ALERTS → "Phone notifications" is on.

- To: the push server the device's browser picked. Only `push.apple.com`, `fcm.googleapis.com`, `android.googleapis.com`, `push.services.mozilla.com` and `notify.windows.com` are accepted.
- When: a BOSS (waiting for approval), a PARTY waiting to be formed, a finished turn, a failure. A device where you have the app open and are looking at it gets nothing.
- What is sent: the notification text (the session's name, the tool and its target, the text of a prohibition and so on), encrypted with the device's key before it is sent (the Web Push standard: VAPID and aes128gcm). The push server also gets the sender's contact (`CRUNCH_PUSH_CONTACT`; `mailto:noreply@example.com` by default).
- How to stop it: turn "Phone notifications" off. Devices can be removed from the list.

### Tailscale

Only when started with `npm run tailnet` (`scripts/tailnet.mjs`, `server/tailnet.js`).

- It asks this PC's `tailscale` for `status` and `serve`. When a request comes through Tailscale, it checks the other side's account with `tailscale whois`.
- Tailscale's own traffic depends on Tailscale's settings. Nothing is opened to the internet (`tailscale funnel` is not used).
- How to stop it: start with `npm start` (it listens on `127.0.0.1` only).
- When opened to a LAN (`HOST=0.0.0.0`), devices other than this PC and Tailscale can use nothing until they sign in with the token ([Using it over your LAN](start.md#using-it-over-your-lan-sign-in)). Crunch Code sends the token nowhere. The QR code's URL carries it after `#`, so it does not reach the server either.

### CrunchServer

When an autonomous agent is one of your models ([CrunchServer](crunch-server.md), `server/crunch-server/`). With no agent added, it does nothing.

- Crunch Code does not send anything out itself: the agent comes over Tailscale for its requests (the endpoints open inside Tailscale only, never to the LAN or the internet).
- What the agent gets: the whole conversation of its session (the system words, with the work folder's path, the prohibitions and the AGENTS.md contents), the tool list, tool results and attachments (pictures only when "Takes images" is on). The same as what goes to an API model. What happens there depends on the agent service's own terms.
- Messages and files the agent sends on its own go to its session and stay in the data folder (the `partner/` folder of that session's scratch folder). The turn such a message starts goes to the agent like any other turn.
- It asks this PC's `tailscale` for `status`, `serve` (opening and closing the HTTPS endpoint on `:8443`), `ip` and `whois` (the name of the agent's device).
- How to stop it: remove the agent, or turn "Use CrunchServer" off in OPTIONS → MODELS (the endpoints close at once).

### Equipment (MCP servers)

`server/equipments/`. Only what you installed runs.

- Equipment that runs as a command: a program running on this PC. What it talks to depends on that program. It gets no environment variables such as API keys; only the values entered for that equipment.
- HTTP equipment: what the AI asked for, and the values you entered (tokens), are sent to the URL you set. The URL must be `https://` or this PC's `http://localhost`. Redirects are not followed.
- Equipment you made (GUILD → EQUIPMENTS → "Create new (AI)"): "Test" and "Install as equipment" run code the AI wrote on this PC. The code may make web requests with `request`.
- When: when the AI uses an equipment tool (when you allowed it in a BOSS), and when you press "CHECK" or "Test".
- How to stop it: do not wear it, or remove it.

### Crunch Search

**Web searches send terms to the provider. Reading a page sends its path to the site.** The AI can receive only eligible sources (titles and URLs) and short excerpts. Providers and sites may log IP addresses and URLs containing search terms. Keep personal details, keys, private names and private URLs out of your input.

- **Auto edit and Full access** automatically send requests and share eligible results with the AI when the AI searches FreeSerp Global or reads one public HTTPS page without saving. No confirmation cards appear.
- **Ask** lets you check the destination and terms or URL before sending and separately review what the AI will receive if there are eligible results. If you choose "Skip this request" or the request card expires, nothing is sent.
- **Read-only** blocks external requests. The built-in index and retained documents are searchable offline.
- **Manual searches** ask before connecting. No mode shares manual input or results with the AI.

The stricter of the current session mode and any limit set for the turn applies. Searches on Wiby or a self-managed index, paper searches, index refreshes, reads with retention and crawls still need confirmation in Auto edit and Full access. Changing settings sends no search terms. A failed search never sends your terms to another provider automatically.

| Destination | What Crunch Search sends |
|---|---|
| Default [FreeSerp Global](https://freeserp.ai/docs.php) (`https://freeserp.ai/api.php`) | Original search terms `q`, `index=web`, requested candidate count `size` and, when applicable, `lang` and `fresh=1`. Crunch Search discards responses that fall back to another index |
| Optional Wiby (`https://wiby.me/json/`) | Only the search terms `q`. [Wiby retains access logs for up to 48 hours](https://wiby.me/about/pp.html) |
| Your own SearXNG-compatible index (the public HTTPS origin you set) | First checks `/config` without the query. Only if the named index is the sole index listed and is enabled does it send the search terms `q`, `format=json` and index name `engines` to `/search` |
| Crossref for paper records (`https://api.crossref.org/works`) | Search terms in `query.bibliographic`, `rows=5` and `select=DOI,title`. Crunch Search does not automatically follow DOI redirects |
| Official indexes (`docs.python.org`, `developer.mozilla.org`) | A refresh requests `/robots.txt` and the Japanese and English index paths. No search terms are sent |
| The public HTTPS host of the page | `/robots.txt` and the requested page path. In-page search terms stay local. A Python standard library crawl makes up to 100 requests including linked pages, `llms-full.txt`, `llms.txt` and sitemaps |

**Options sent to FreeSerp Global**

- **Language.** Crunch Search sends `lang` when specified. Manual searches specify the interface language. Kana or kanji take precedence and set `lang=ja`. If no language was specified and Crunch Search detects a single name, it omits `lang`.
- **Freshness.** The terms 最新, 速報, 直近, 新着, 本日, 今週 or the words `latest`, `recent`, `today` set `fresh=1`. Crunch Search omits it when the query includes `YYYY年`, `YYYY-M` or `YYYY.M` (1 or 2 digits for the month).
- **Candidate count.** The default is `size=10`. A detected name, model number, full date or freshness term raises it to `size=20`. An explicit `limit` (1–10) from the AI takes precedence. The screen shows up to 10 candidates.

Crunch Search blocks suspected secrets it detects even in automatic requests. The server uses public HTTPS GET requests only. It sends no browser logins, cookies or API keys. If an anonymously accessible page sets a cookie during a temporary single-page read, Crunch Search discards the cookie and does not retain that page. Site rules can prevent reading a page or sharing an excerpt.

Requests include `User-Agent: CrunchSearch/1.0`, `Accept` and `Accept-Encoding`. Rechecking a retained document may add `If-None-Match` or `If-Modified-Since`. Crunch Search rejects search API redirects and follows up to 5 page redirects within the same origin and approved scope.

**The AI receives up to 3 sources per external search.** Each URL counts once. Excerpts total at most 240 characters. Crunch Search never shares whole pages or raw responses with the AI. If the AI gets no excerpt, check the [request log](extensions.md#reading-the-request-log).

- **Web search** leaves candidate pages unread. FreeSerp Global snippets are limited to 140 characters each. The AI may get sources alone if snippets are missing or excluded by provider restrictions, safety checks or length limits. Wiby and self-managed indexes provide sources only. Even with visible candidates, the AI may receive a no-match status if details such as a model number or date do not match.
- **Reading a page directly** gives the AI a source and up to 160 characters of page text only if Crunch Search can select a passage to share from the requested page. Otherwise the AI gets only a status.

- **Retention and sharing are separate.** The AI can receive excerpts even if the document is not retained. When a sharing card appears, choose "Share with AI once" or "View only on this device". If you choose the latter or the 90-second window expires, the AI receives only a status. This does not undo an earlier request or a decision to retain a document.
- When the AI searches the built-in index, it receives public entries without confirmation. Even if you allow a lookup in retained documents, the AI receives neither the content nor match counts.
- LOG and TRACE hide the details of Crunch Search tool arguments and results. What you type in chat and the sources and excerpts shared with the AI, including those shared automatically, may go to your AI provider and appear in replies or conversation history.

"Turn off web search" stops only general web search. To stop the AI from reading pages as well, uncheck "Allow AI search in this session (starts next turn when enabled)" before making a request. Choose "Read-only" to block all external requests by Crunch Search. See [Crunch Search](extensions.md#crunch-search) for instructions.

### Commands and tools the AI runs

- Commands the AI runs (`run_command`, each harness's Bash, `crunch-sh`'s `run` and so on) can connect to outside places (for example `npm install`, `curl`). So can tools that read the web (Claude Code's WebFetch, WebSearch and so on). A skill's scripts are run by the AI as commands too.
- How to stop it: with the permission mode (Read-only, Ask), check each one in a BOSS before it runs. Stop it with prohibitions. Crunch Code itself does not connect anywhere for skills.
- The key files in the data folder (`config.json`, `push.json`, `equipments/*/env.json`, `run/`, `browser-profiles/`, `signin.json`, `page-pass.json`, `crunch-server.json`) are protected by built-in prohibitions. In every mode, before the AI reads, writes, copies or removes them, a warning screen stops it. But Codex, Grok Build and Gemini CLI run read-only actions (including Codex's read-only commands such as `cat`) without asking Crunch Code, so **with these harnesses reading cannot be stopped** (writes, and commands they ask Crunch Code about, are stopped). More in [Permissions and approvals](approvals.md).
- A command the AI runs cannot answer a BOSS or change a setting by calling the server's API directly. A change is taken only with the pass that Crunch Code's page holds ("Answers come only from Crunch Code's page" in [Permissions and approvals](approvals.md)).

### Outside things the screen (browser) reads

Opening the page alone makes the browser request nothing from outside sites. Every file the page reads (HTML, CSS, JavaScript, pictures, fonts) comes from the Crunch Code server. The two fonts (DotGothic16, M PLUS 1 Code) are in this repository's `web/fonts/` too; nothing is requested from Google Fonts (checked inside `web/` on 2026-12-03).

- **Voice input**: only when you press 🎙 VOICE. The Web Speech API of Chrome and Edge turns speech into text in the browser company's cloud.
- **Signing up for Web Push**: when you turn "Phone notifications" on, the browser signs up with its push server.
- **Images in the LOG**: pictures on the internet are not read. A picture path written in a reply shows only when it is an image file inside the session's folders (the working folder, the session's own scratch folder, the RAID's worktrees, the folders where Codex and Grok save generated pictures, the folders of the pictures Antigravity made in this session's conversations, `~/.gemini/antigravity-cli/brain/<conversation id>/` (only the ids this session used), and the copies of pictures a tool handed over in `tool-images`). Inside the data folder only the session's own scratch, `tool-images`, the equipment pictures and the worktrees show; another session's scratch and a key file's place never do, even when the working folder holds the data folder. Links and junctions are checked where they lead. A picture over 25 MB does not show ([sessions.md](sessions.md#images-in-the-log)).
- **Videos in the LOG**: the same rules as pictures. Videos on the internet are not read. Only mp4 / webm / mov files inside the session's folders show; another session's scratch and a key file's place never do. A video over 500 MB does not play. Playing one only sends it from the Crunch Code server to this device, nothing goes out ([sessions.md](sessions.md#videos-in-the-log)).
- **Saving and sharing a picture or a video**: SAVE · SHARE on a large picture or video opens the phone's share menu (Web Share) or downloads it on a computer. Both happen on this device; Crunch Code sends nothing out. Once you hand the file to an app in the share menu, that app's own rules apply.
- **Maths in the LOG**: Temml, which draws the maths (`web/vendor/temml/`), and its CSS and font also come from the Crunch Code server. Commands in the maths that make pictures or links (`\includegraphics`, `\href` and so on) cannot be used, so the maths requests nothing from outside (2026-12-04).
- **ULTIMATE CRUNCH UI MODE** loads the bundled Three.js (`web/vendor/three/`) and tavern assets (`web/assets/ultimate/`) from the Crunch Code server only when you turn it on.
- The **[record player](sessions.md#record-player-music-folder-setting-and-path-storage)** reads the chosen folder without changing tracks or M3U files. The browser searches the library and analyses sound for the effects. The player sends no tracks or search terms to outside services. It never looks up cover art online or opens URLs in M3U files.
- **Other devices with access to the same server** receive the absolute folder path, subfolder names for tracks, M3U names and matching tracks when they fetch the track list (`GET /api/music`). They can use track IDs to fetch tags, embedded cover art and the original files, even for tracks you have never played.
- **Check subfolders before registering a folder.** Choose one containing only files you want to share. The server selects tracks by file extension. It includes `.m4a` files and skips `.mp4` files. Temporary playback on this device with an older server uploads no tracks.
- **Links to outside**: links such as the instructions for installing a CLI open only when you press them.

## What stays on this PC

The data folder is `~/.crunch-code` (`CRUNCH_DATA_DIR` changes it). The server's log goes only to the terminal in normal runs (only a restart handover writes `logs/server-restart.log`). The Windows desktop app (Tauri, `desktop/`) only opens the local server running on `127.0.0.1` in WebView2; it adds no telemetry or outside connections of its own.

| Where | What |
|---|---|
| `config.json` | Settings, providers, models, **API keys** (unencrypted JSON; on Mac and Linux it is written as 0600, readable by the owner only), and the record player music folder's absolute path (`musicFolder`, when set) |
| `sessions/` | Each session's header file (`<id>.json`) and folder (`<id>/index.jsonl`, `messages.json`, `turns/`, `edits.jsonl`), storing what you sent, attachments and pictures, the AI's replies, tool results and turn records |
| `sessions-v1/`, `sessions-trash/` | Pre-migration backups of the older single-JSON format (`sessions-v1/`) and deleted or orphaned session folders (`sessions-trash/`). Both can be removed from OPTIONS → DATA → STORAGE ("Clean now") |
| `groups.json` | Session tab groups (names and membership) |
| `scratch/<session id>/` | Each session's scratch folder (screenshots, logs and so on). The folder of a session not used for some days (7 by default) is deleted automatically ([start.md](start.md#work-folders-and-free-space-options--data--storage)) |
| `storage.json` | The record of deleted work folders (the last 20: time, automatic or by hand, size, count), and the Claude Code session ids Crunch Code's sessions used (to delete that Claude Code temporary folder after its session is deleted). To read the free space on Windows with a Node older than 18.15, PowerShell runs on this PC (nothing is sent anywhere) |
| `outcome/` | Outcome-guard snapshots taken before and after commands (`blobs/` and bare git repos for non-git folders; kept up to 7 days) |
| `worktrees/` | The git worktrees of RAID writing tasks and of Swarm AIs (removed when they end) |
| `savepoints/<id>/` | The SAVE POINTs of Swarm and RAID. When a Swarm or a RAID runs in a folder that is not git: the folder's contents when it started (see "SAVE POINT" below), the result of the AI's work, and the list of files written back (`meta.json`) |
| `orchestrator/` | PARTY settings, profiles, policy and workflows; the records of RAIDs (`runs/`) |
| `stats.json` | The number of successes per model × task type (the HEROES' stats) |
| `progress.json`, `battle.json` | Cr, LV, SHOP, STREAK, STATS, TOOL DEX, GOALS, the shared battle |
| `usage/` | The USAGE history (8 days) and the record of used-up windows (`holds.json`) |
| `update.json` | The new version check: the last `latest.json` read, its time, the versions marked "Don't tell me about this version", ON / OFF |
| `updates/` | Verified Windows desktop installer (`.exe`) saved during an in-app update after SHA-256 verification (older files are replaced on the next update) |
| `push.json` | The Web Push keys (including the private key) and the list of devices to notify (0600) |
| `equipments/` | Equipment settings, the values you entered (`env.json`, 0600), pictures returned by tools (`.images/`, the newest 300) |
| `run/` | Temporary MCP config for equipment and Crunch Search given to a Claude Code turn (with entered values or a per-turn token, 0600), and the words added to its system prompt when they are long (GameMaster's rules and the like, 0600). Removed when the turn ends |
| `signin.json` | The LAN sign-in token (0600). Made the first time a sign-in is needed from the LAN, or when you look at it in OPTIONS → DATA. The AI cannot read it |
| `page-pass.json` | The secret the page's pass is made from (0600). Made the first time a page asks for a pass. The AI cannot read it |
| `crunch-server.json` | CrunchServer's autonomous agents and the hashes of their tokens (the tokens themselves are not kept; 0600). Made when you add an agent. The AI cannot read it |
| `partners/` | The work folders of the CrunchServer autonomous agents' sessions (`partners/<id>/`). Made when you add an agent. It stays when you remove the agent |
| `forge/` | The code and design of equipment you made |
| `tool-images/` | Copies of pictures tools returned to the AI (for the LOG; the newest 400, up to 300 MB) |
| `skills/`, `skill-links/` | Personal skills; the links to skills made for each turn (removed when the turn ends) |
| `gm.json`, `gm-inbox.json`, `gm-timers.json`, `gamemaster/` | Which session is GameMaster, whether it is hidden, its wake-up settings, the sessions it watches. `gm-inbox.json` holds the notices GameMaster has not read yet (other sessions' titles and results, up to 7 days) and its wake counts. `gm-timers.json` holds GameMaster's schedule (times and what they are for). `gamemaster/` is GameMaster's working folder (notes GameMaster writes) |
| `backstage/` | The backstage model's records (the marks of the CLAUDE.md and AGENTS.md it checked, and so on) |
| `characters/` | The characters you made |
| `kernel/`, `kernel-stats.json` | The downloaded kernel; the counts per theorem |
| `sh/` | Downloaded `crunch-sh` binaries (`sh/<tag>/<platform>/`) |
| `swarm/` | The Swarm's records (moves sent to the kernel) |
| `logs/` | Server restart handover log (`server-restart.log`) |
| `server.lock` | Lock file written when started by the Windows desktop app (PID and port; removed on exit) |
| `AGENTS.md` | Instructions given to every session (OPTIONS → AGENTS.md) |
| `browser-profiles/` | The browser profiles the screen tests of earlier versions used (this version uses `scratch/_test-browsers/`). There only after development |
| `scratch/_test-browsers/` | The browser profiles used by the screen tests (`npm run sweep`, `npm run shot` and so on). Made only during development. Deleted after the browser closes; one that cannot be deleted is used again by the next test |

What stays in other places:

- **The browser**: your choices for sound, effects, language, ULTIMATE CRUNCH UI MODE ON / OFF and so on, pinned session IDs in ULTIMATE (up to 3; recent navigation IDs stay in `sessionStorage`), the device id, a backup of the previous version's records, and the draft in the input box (per session, for the newest 30 sessions) (`localStorage`).
- **Music** uses the browser's `localStorage` for volume. For each registered folder it stores the track ID and position, the current selection of tracks, favorites, the queue, playlist names and track order, shuffle and repeat settings, and the shuffled track order. An ID derived from the path identifies the folder. The player stores no audio files or cover art here. Selections and playlists for temporary playback last only until you close the page.
- The server keeps the **music library index and loaded tags** in memory. For each playback request (`GET / HEAD /api/music/track/<id>`), it checks that the track ID belongs to the library and the file is inside the registered folder and outside protected areas.
- **Crunch Search** keeps retained documents, the request log (up to 100 entries, without search terms) and any choice of Wiby or a self-managed provider in server memory only, separately for each session. Document retention is limited to 64 collections and 64 MiB per session (1,024 MiB overall) for up to 24 hours. Restarting the server, deleting the session or changing the working folder clears all three.
- **Saved search preferences** record whether you turned off AI search or general web search for the session. Each stays off across restarts. If general web search is on, it returns to the default FreeSerp Global provider after a restart.
- **Your repository**: `.crunch-code/` (rules, prohibitions, skills, workflows) is made only when you or the AI write there. Branches of failed RAID tasks that have commits (`crunch-code/<run>/<task>`) are kept.
- **Each harness**: Claude Code, Codex and the others keep their own conversation records in their own folders (`~/.claude`, `~/.codex` and so on). Crunch Code does not remove them.

### SAVE POINT (a Swarm or a RAID in a folder that is not git)

- **What is recorded**: the contents of the folder's files when the Swarm starts (for a RAID: after PARTY SELECT, when a task writes), in a git inside the data folder. Nothing is made inside the folder (no `.git` either).
- **What is not recorded**: dependencies and build output such as `node_modules`, `.venv`, `dist` and `build`, what `.gitignore` lists, files over 5 MB, other git repositories inside it, and folders left out at the "SAVE POINT check".
- **What else stays**: the result the AI made (branches inside the SAVE POINT), the list of files written back into the folder, and marks of their contents before and after (`meta.json`).
- **How long it stays**: 7 days after the last action (the end of the Swarm or RAID, a write-back, an undo) (1–90 days under SWARM in GUILD → SETTINGS). At most 5 per folder (the ones with the oldest last action go first). Removed when the server starts and every 6 hours. One whose Swarm or RAID is running is not removed.
- It is sent nowhere.

### How to delete

- A session: delete it in SESSION SELECT (`Ctrl`+`K`). Its scratch folder is deleted with everything in it.
- A key: remove that provider in OPTIONS → MODELS.
- A device that gets notifications: remove it from the list in OPTIONS → ALERTS.
- Equipment and skills: remove them in GUILD → EQUIPMENTS and GUILD → SKILLS.
- **To stop sharing music**, press "Forget folder" in the player and confirm. The server removes `musicFolder` from `config.json` and stops serving the folder. The original files and each browser's playback data remain.
- **To clear all local music data**, delete this site's data in each browser. This also removes other preferences and drafts.
- **Crunch Search retained documents** can be deleted with "Search and settings" → "Clear retained documents". This leaves the request log, search preferences and conversation history intact.
- A SAVE POINT: [Remove] in the list in OPTIONS → DATA. After that you can no longer go back to how the files were before the write-back (the files in the folder do not change).
- Everything: stop the server, then delete the data folder (`~/.crunch-code`, or `CRUNCH_DATA_DIR`). For the browser's records, delete this site's data in the browser's settings.

## Diagnostics

"Diagnostics" in OPTIONS → DATA makes a text for reporting a problem. Press it and the text to copy shows on the screen as it is. Read it, put it on the clipboard with "Copy", and paste it into an issue or the like yourself. The app sends it nowhere.

- What is in it: Crunch Code's version and git commit, the OS, the Node version, the browser, the harnesses found with their versions and whether they are signed in, the kinds of models set up, the first permission mode, the kernel's state, the number of sessions, and recent errors (kept only in the server's memory, at most 20).
- What is not in it: API keys and tokens, e-mail addresses, account, organization and plan names, the models' Base URLs. The path of the home folder is written as `~`, and the user name as `<user>`.
