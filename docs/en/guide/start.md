[日本語](../../guide/start.md)

# Starting it, and using it from a phone

How to start it, how to use it from a phone (Tailscale), how to use it over your LAN (sign-in), notifications on the phone (Web Push), and the environment variables. Contents: [README.md](README.md).

## Start

```sh
npm start            # open http://127.0.0.1:3939 in the browser (no dependencies / Node 16.17+)
npm run tailnet      # also open it from phones and tablets (Tailscale; prints the URL and a QR code)
```

- **Windows desktop app (`.exe`)**: `desktop/` includes Tauri v2 + NSIS `.exe` installer packaging that bundles SHA-256-verified Node 22 LTS, `crunch-sh.exe`, and the optional Lean kernel. On install and uninstall, it stops only the running server whose PID is recorded in `server.lock`.
- **Dedicated shell (`crunch-sh`) and prebuilt binary fetch**: The optional Rust shell `crunch-sh` speeds up command execution, parallel batches, background sessions, command guards, and file/image helpers (`node scripts/sh-release.mjs fetch`; falls back cleanly to Node.js when absent or `CRUNCH_SH=off`). Prebuilt downloads for both `crunch-kernel` and `crunch-sh` try direct HTTPS first, then OS `curl` (respecting `HTTPS_PROXY` / `HTTP_PROXY` and OS CA certificates), and `gh release download` targeting `github.com` as a last resort — always with SHA-256 verification. Set `CRUNCH_KERNEL_BASE_URL` or `CRUNCH_SH_BASE_URL` to use an internal mirror.

## Restarting the server (OPTIONS → DATA)

After you update the code, you can start the server again from Crunch Code's screen. Press "Restart the server" in OPTIONS → DATA, and a confirmation screen opens.

- It lists the sessions that are working.
- **Restart when every running session has ended** (the default): until then, a "Restart waiting" banner shows at the top of the screen. "Take back" on the banner cancels it.
- **Restart now**: normal running turns stop and stay as "interrupted" after the restart (the same as any restart). A running Swarm keeps its shared branch, SAVE POINT and record so it can resume after the new server starts (unlike STOP). Queued instructions, ALWAYS and the GameMaster conversation stay.
- During the restart, a "Restarting…" screen shows. Once the new server answers, the page reloads by itself.
- The new server starts on the same port, with the same node, the same arguments, the same folder and the same environment variables (`CRUNCH_ALLOWED_HOSTS`, `CRUNCH_DATA_DIR` and so on). It opens no window, and writes its output to `logs/server-restart.log` in the data folder.
- **When the new code cannot start** (a syntax error, for example), the server running now goes on. A red banner at the top of the screen shows the reason and the end of the log.
- You can also ask GameMaster (the tool `server_restart`; it asks you every time; [gamemaster.md](gamemaster.md#what-it-can-do)).
- It also works for a server started with `npm start` or with `nohup` in Git Bash. After the restart, the new server runs apart from the first terminal (`Ctrl`+`C` in that terminal does not stop it). When the server was started with `npm run tailnet`, the original script ends and leaves `tailscale serve` as it is (it prints the number of the new server).
- Tailscale keeps the `tailscale serve --bg 3939` setting, so a server restart does not remove it. When the new server starts on the same port, the phone opens it as before.
- A server from before this feature (an older version) is restarted from outside, as before, the first time only.

## When a new version is out

When a new version of Crunch Code is out, a "New version vX.Y.Z is out" banner shows. On a computer it is one line between the HUD (Cr, LV and the row of buttons) and the session tabs, and it does not hide the buttons (on a short screen it moves out of the way only while a BOSS waits). On a phone it shows at the very top of the screen.

- The server reads `https://crunchcode.app/latest.json` one minute after it starts and every 24 hours after that, and compares it with the version in `package.json` on this PC. It sends only the request for that file ([privacy.md](privacy.md#new-version-check-crunchcodeapp)).
- "What changed · how to update" on the banner: the list of changes, a link to the release notes, and the steps to update.
- "Don't tell me about this version" on the banner: no device shows the banner for that version. When the next version is out, the banner shows again.
- "×" on the banner: closes it on that page only (it shows again when you reload).
- "Check for new versions" in OPTIONS → DATA: ON / OFF (ON by default), "Check now", and the result of the last check. `CRUNCH_UPDATE_CHECK=off` turns it off and fixes it there.

How to update:

- **Windows desktop app (`.exe`)**:
  1. On this PC (`127.0.0.1`), press "Update" on the banner or in the update dialog (remote devices such as phones cannot start an update).
  2. The server downloads the installer (`.exe`) from `https://github.com/balaena01/crunch-code/releases/download/…`, verifies its SHA-256 against `latest.json`, and saves it under `updates/` in the data folder.
  3. If any sessions are running, it waits until they finish (or starts right away if you press "Update now"), then closes Crunch Code and opens the installer. Sessions, settings and Cr stay in the data folder (`~/.crunch-code`).
  4. When a release has no SHA-256 installer entry yet, or when download or verification fails, nothing unverified is run and a link to the release page is shown.
- **git / Node.js install**:
  1. Run `git pull` in the Crunch Code folder (the banner's screen has the command with the folder, and a copy button).
  2. Use "Restart the server" in OPTIONS → DATA to switch to a server with the new code ("Restart the server…" on the banner's screen opens it too).
  3. If you did not install it with git, get the new version again and put it in place of the current folder. Sessions, settings and Cr are in the data folder (`~/.crunch-code`), so they stay.

## Work folders and free space (OPTIONS → DATA → STORAGE)

The AI's work leaves temporary files (copies of test repositories, screenshots, test browser folders). When they pile up, the drive runs out of free space and sessions can no longer write files. STORAGE in OPTIONS → DATA shows their size and deletes them.

- **Sizes and free space**: the free space of the drives that hold the data folder and the temporary folder, the size of the places below, the sessions with the biggest work folders (when each was last used, and why it is kept if it is), and the last delete. Counted when it opens; "Recalculate" counts again.
  - The sessions' work folders (`~/.crunch-code/scratch/<session id>/`)
  - Claude Code's temporary folders (`%TEMP%\claude\…\<Claude Code session id>\`: Claude Code's own work folder and the output of its background tasks)
  - Test temporary folders (`%TEMP%\crunch-*`: folders and browser folders the test scripts left)
  - WSL crash logs (`%TEMP%\wsl-crashes`: WSL writes one each time a program in it crashes)
  - Only when there are some: copies of sessions before migration (`~/.crunch-code/sessions-v1/`: a copy of the old files, made when the session records were moved to the new form) and folders of deleted sessions (`~/.crunch-code/sessions-trash/`)
- **Auto-delete work folders of unused sessions**: OFF, 1, 3, 7, 14 or 30 days (7 days by default). Every hour (the first time 10 minutes after the server starts), deletes the work folder of each session not used for this many days, with that session's Claude Code temporary folder. The Claude Code temporary folder of a deleted session is deleted after a day.
  - "Used" is the later of the session's last turn and the newest file in its work folder.
  - Kept: running sessions, sessions waiting for the BOSS, sessions making a skill (their draft is in the work folder) and GameMaster.
  - Only temporary files are deleted. The sessions themselves and their LOG stay.
  - What was deleted goes to the server's log ("storage: deleted 1.2 GB …") and shows as "Last delete" in STORAGE.
- **Warn when free space is low**: OFF, 2, 5, 10 or 20 GB (5 GB by default). Checked every 5 minutes. Below it, a bar shows on the screen (bottom right on a computer, right under the top row on a phone) and GameMaster's inbox is told (once a day per drive). GameMaster decides whether the phone hears of it. When 1 GB or more comes back, the bar closes. "×" on the bar hides it on that page only.
- **Clean up now**: pick the days (1, 3, 7, 14 or 30) and press "Show what would be deleted": a list by group. Groups you uncheck are not deleted. Nothing is deleted until you press "Delete".
  - Besides what the automatic delete takes, it also offers Claude Code temporary folders used outside Crunch Code (by the days), test temporary folders older than a day, and WSL crash logs older than 10 minutes.
  - Copies of sessions before migration and folders of deleted sessions are offered whatever the days. They start unchecked and are deleted only when you check them. They are never deleted automatically.
  - When you press it, the server looks again (a session that started meanwhile is not touched).
  - What could not be deleted completely is shown with its count and the size left. The security software (ESET and others) may block reading and deleting a test browser folder; while it does, the folder cannot be deleted ([docs/testing.md](../../testing.md), in Japanese).
- "Test browsers (reused folders)" only shows a size (`scratch/_test-browsers/`). The test browsers reuse these folders, so there are never more of them than browsers that ran at the same time.
- The WSL settings (`.wslconfig`) are not changed. To stop WSL crash logs from piling up, fix the program that crashes in WSL.

## First-run setup (SETUP)

The first time you open it (when the data folder has no settings file and no session), the SETUP screen opens by itself. In three steps, it sets only what you need to start.

1. **Connect your AI**: shows whether Claude Code, Codex, Grok Build, Antigravity (trial) and other linked harnesses are installed and signed in (the same as "Linked harnesses" in OPTIONS → MODELS). One that is not installed gets a one-line way to install it; one that is not signed in gets a sign-in button (it opens a terminal). "Check again" reads them again. When none is ready, an API model works too (enter an API key in OPTIONS → MODELS).
2. **Models**: the default model for new sessions (ready models only), and the backstage model (Auto, Off, Pick a model). The backstage model receives the text of CLAUDE.md and AGENTS.md, the text of BOSS commands, and short turn records used to find skill candidates ("Backstage model" in [approvals.md](approvals.md#rules-and-prohibitions--grimoire--rules)). When you pick the default model, the first session, if nothing has been sent in it yet, also gets that model.
3. **Screen effects**: FULL (Full), LITE (Reduced) or CALM (Sound and banners only), and "Reduce strong flashes". A choice applies at once, and "Try it" plays one hit effect. These two are saved on that device (browser) only (the same as OPTIONS → VISUAL).

- A choice is saved at once. "Next" skips that step.
- When you close it with "Later" (`Esc`), it does not open by itself again. "Start" at the end does the same. Whether setup is done is kept in the server's settings file, so the PC and the phone do not both ask.
- To open it again: **SETUP** at the top of OPTIONS.
- Under the first step you can switch the screen language (日本語 / English). The page reloads and opens again on the same step.
- With a data folder already in use (it has a settings file or a session), it does not open by itself.
- You can go through it with the keyboard only: `Tab` for the next item, `Enter` or `Space` to press or pick, `Esc` for "Later".

## Using it from a phone (Tailscale)

<img src="../../images/phone-log.png" alt="The LOG page on a phone: Cr in the top bar, and a SHELL DRAGON waiting for approval at the bottom." width="260">

`npm run tailnet` lets your own devices on Tailscale open it. Nothing is opened to the internet (`tailscale funnel` is not used).

- When **MagicDNS** and **HTTPS Certificates** are on in the Tailscale admin console: the server stays on `127.0.0.1`, and `tailscale serve` connects `https://<this machine>.<tailnet>.ts.net/` to it. It is HTTPS, so the phone can use the microphone (voice input) too.
- When they are off: the server listens only on this machine's Tailscale address (`http://100.x.y.z:3939`). It is not opened to the LAN.
- Read the QR code it prints with the phone's camera to open it. On an iPhone, Share → "Add to Home Screen" opens it full screen, like an app (the icon is the official C and spiral; `node scripts/app-icons.mjs <character>` changes it to a character's face, and `--brand` puts the official one back). The rules for the logo, icons and colours are in [docs/brand-guidelines.md](../../brand-guidelines.md) (Japanese); the files are in `web/assets/branding/`.
- `Ctrl`+`C` stops the server together with the `tailscale serve` it added. If a `tailscale serve` for something else is there, it stops without overwriting it.
- Over Tailscale, only the devices of the Tailscale account that owns this PC get in (other accounts get 403; `CRUNCH_TAILNET_USERS` adds more). No sign-in is needed.
- On a phone:
  - No screen moves sideways (long lines wrap; code scrolls sideways inside its own box). A label that does not fit (a session name, a state, a model name and so on) slides slowly sideways to show all of it (not when you have set the device to reduce motion). The session name written on the LOG frame does not slide (the same name slides in the line above).
  - The QUEST LOG in STATUS shows the newest lines, as many as fit in its box. Older lines are cut off at the top, and it does not scroll. A line that does not fit does not slide; it ends in "…" (on a computer screen you can scroll to older lines).
  - The input box uses 16px text (so iOS does not zoom the screen at every input). Zooming with a double tap is turned off (tapping fast on the arena, the tap line under it, the connection display, the whale or the COMBO box does not zoom). On an iPhone, parts laid over the screen (the arena picture) can still zoom while ignoring `touch-action`, so the default action of a second tap within 350 milliseconds is turned off too. You can still zoom with a pinch.
  - Pressing and holding the arena, or the whale and the COMBO box beside it, does not select text or open the copy menu (press and hold is the rush control).
  - The menu on the left (the session list and buttons such as SHOP and RECORDS) scrolls as one long page. However many sessions there are, the buttons do not overlap.
  - Sound: on an iPhone, sound comes back when you touch the screen (when your finger leaves it). Sound that stopped after the app went to the background, or after a call or another app's sound, also comes back at the next touch. It is silent while the phone is in silent mode.
  - The pages are MENU → LOG → STATUS (the whale, COMBO, the QUEST LOG and the arena), and they go round. Swipe left on STATUS and MENU comes in from the right (STATUS shows a little, darkened, on its left; tap it to go back to STATUS). Swipe right on MENU and STATUS comes in from the left.
  - Cr shows in MENU, in the bar above the LOG, and in the COMBO box in STATUS (under COLOR). Coins fly to the number you can see.
  - The arena is the page on the right. When you send a prompt, "ARENA ▶" shows at the right edge of the LOG (tap or swipe to move). When the turn ends while you watch the arena, "◀ RESULT" shows at the left edge. Turn on "Phone: go to the arena after sending" in OPTIONS → VISUAL to move to the arena by itself when you send, and back to the LOG when the turn ends.
  - You can write in the input box while the AI works. QUEUE sends it after the current turn. With an AI that can take a message in the middle of a turn, TELL NOW shows too ([Sending instructions while the AI works](play.md#sending-instructions-while-the-ai-works)). While the input box is shrunk to one line (before you tap it), only the number of queued instructions shows and TELL NOW is hidden. Tap the input box and the list and the buttons come back.
  - In a new session, the LOG explains only what you can do with a tap (tap the ARENA; allow or deny a BOSS). No key lines show. The SEND and STOP buttons and the input box hints show no keys either (`Ctrl`+`Enter`, `Esc`). The small text under the BOSS buttons is only "Allow", "Always allow" and "Deny" (no keys; the high-risk PARRY shows "Allow · press and hold").

## Using it over your LAN (sign-in)

You can also open it from other computers and phones on the same LAN (your home or office network), without Tailscale. They sign in with a token.

Replace `192.168.1.10` with this PC's LAN IP address (how to find it: on Windows, check the IPv4 address in `ipconfig`; on Mac or Linux, run `ifconfig` or `ip a`).

- Mac / Linux / Git Bash:

```sh
HOST=0.0.0.0 CRUNCH_ALLOWED_HOSTS=192.168.1.10:3939 npm start
```

- Windows PowerShell:

```powershell
$env:HOST="0.0.0.0"; $env:CRUNCH_ALLOWED_HOSTS="192.168.1.10:3939"; npm start
```

- Windows Command Prompt (cmd):

```cmd
set "HOST=0.0.0.0" && set "CRUNCH_ALLOWED_HOSTS=192.168.1.10:3939" && npm start
```

- **Important: put the IP address or hostname of the machine running Crunch Code (the server address opened in the browser's URL bar) in `CRUNCH_ALLOWED_HOSTS` — not the client device's IP.** This restricts allowed Host headers to the server's own address to block DNS Rebinding attacks from untrusted websites.
- `HOST=0.0.0.0` (or `CRUNCH_HOST=0.0.0.0`) makes the server listen on the LAN too. Opening an address not in `CRUNCH_ALLOWED_HOSTS` gets 421.
- Wildcards (`*`) and CIDR ranges (such as `192.168.1.0/24`) are not allowed. Omitting `:3939` (such as `192.168.1.10`) or including `http://` (such as `http://192.168.1.10:3939/`) is interpreted automatically. When using a port other than the server's listening port, include the port (such as `192.168.1.10:8080`).
- This PC (`127.0.0.1`) and Tailscale need no sign-in, as before.
- Anything else gets the sign-in page for every page until it signs in. The API, the event streams and `/api/fs` (the folder lists) answer 401.
- **The token**: on this PC, open OPTIONS → DATA → "LAN sign-in". It is hidden at first; "Show" shows it. "Copy" copies it; paste it on the other computer's sign-in page.
- **Headless Linux / Ubuntu (no browser on the server)**: run `ssh -L 3939:127.0.0.1:3939 <user>@<server-address>` from your local PC to open `http://127.0.0.1:3939` directly. To sign in over the LAN, check the `token` field in `~/.crunch-code/signin.json` on the server (or under `CRUNCH_DATA_DIR` if changed).
- **A phone**: press "Show the QR code" there and scan it with the phone's camera. The QR code's URL is `http://<address>:<port>/signin#<token>`. The part after `#` is never sent to a server, so no log keeps it, and the sign-in page removes it from the address bar at once. Only addresses in `CRUNCH_ALLOWED_HOSTS` can be a QR code.
- A browser that signed in stays signed in with a cookie (HttpOnly, SameSite=Strict, 400 days). The cookie's value is made from the token; it is not the token itself.
- **Regenerate**: with a new token, the old token and every browser signed in with it are no longer valid (they must sign in again).
- After 5 wrong tokens, that device waits 5 seconds. Each more wrong try doubles the wait (up to 5 minutes). 50 wrong tries from anywhere within 10 minutes make every device wait one minute.
- The token, a new token and the QR code are only on this PC's screen (a page opened over the LAN or Tailscale does not show them).
- The token is in `signin.json` in the data folder (0600 on Mac and Linux: only the owner can read it). It is one of the app's key files, so the AI cannot read it (its file tools and commands stop at the built-in prohibition). The server log never shows it.
- LAN traffic is not encrypted (HTTP). Use it only on a LAN you trust. From outside, use Tailscale.

If you cannot connect, check:

- **421 (`unexpected Host "..."`)**: check the spelling of `CRUNCH_ALLOWED_HOSTS` and that the value inside `"..."` (the server's address, not the client IP) is included as shown.
- **Page does not open or times out**: check that the server started with `HOST=0.0.0.0` (or `CRUNCH_HOST=0.0.0.0`), and that incoming connections to port 3939 are not blocked by Windows Firewall or Ubuntu's UFW (`sudo ufw allow 3939/tcp`).
- **401 or the sign-in screen appears**: on the server PC, open OPTIONS → DATA → "LAN sign-in", copy the token and paste it, or scan the QR code (on headless Linux, use an SSH tunnel or check `~/.crunch-code/signin.json`).

## Phone notifications (Web Push)

OPTIONS → ALERTS → "Phone notifications" sends a notification to that device for a BOSS (waiting for approval), a PARTY waiting to be formed, a finished turn, a failure, and a message GameMaster chose to send. Which of them each device gets can be chosen. Tap the notification and that session opens.

- The finished and failed turns of the sessions GameMaster made or watches are not sent (GameMaster tells them). How GameMaster tells you and its quiet time: "How it tells you, and the quiet time" in [gamemaster.md](gamemaster.md).

- On an iPhone or iPad, turn it on from inside the app added to the Home Screen (iOS 16.4 or later; it cannot be turned on from a Safari tab). It needs HTTPS, so open it with `npm run tailnet`.
- A device where you have the app open and are looking at it gets nothing (while you look, that device tells the server so).
- Notifications go through push servers such as Apple's and Google's. The content is encrypted with the device's key before it is sent (the Web Push standard: VAPID and aes128gcm). It is sent only to known push servers.
- The sender's contact (the VAPID sub) is `mailto:noreply@example.com` by default. To change it, set `CRUNCH_PUSH_CONTACT`. The keys and the list of devices are in `push.json` in the data folder.

| Environment variable | Default | What it does |
|---|---|---|
| `CRUNCH_BASE_URL` | none | An OpenAI-compatible endpoint. It becomes the locked `env` provider and the default model. Keys and models are usually entered in OPTIONS → MODELS. When no model can be used, the mock agent runs |
| `CRUNCH_API_KEY` / `CRUNCH_MODEL` | none / `default` | The key and the model name of the `env` provider (used with `CRUNCH_BASE_URL`) |
| `CRUNCH_WORKSPACE` | the current directory | The folder it starts in. The first working folder offered for a new session |
| `CRUNCH_VISION` | none | `1` makes the `env` provider's model read images (for other models, use 🖼 in OPTIONS → MODELS) |
| `CRUNCH_AUTO_APPROVE` | none | `1` skips approvals (not for high-risk commands; not recommended except in a throwaway setup of your own) |
| `PORT` / `CRUNCH_PORT` | `3939` | Listening port of the server (when both are set, `CRUNCH_PORT` takes precedence) |
| `HOST` / `CRUNCH_HOST` | `127.0.0.1` | The address the server listens on. `0.0.0.0` also listens on the LAN (when both are set, `CRUNCH_HOST` takes precedence; other devices sign in with the token: [Using it over your LAN](#using-it-over-your-lan-sign-in)) |
| `CRUNCH_DATA_DIR` | `~/.crunch-code` | Where sessions and settings files are saved |
| `CRUNCH_ALLOWED_HOSTS` | none | Server hosts allowed when you open it with a Host other than `127.0.0.1` / `localhost` (comma-separated; omitting the port or adding `http://` also works) |
| `CRUNCH_TAILNET_USERS` | the owner of this PC's Tailscale | The accounts that can come in through Tailscale (comma-separated). Devices of other accounts get 403 |
| `CRUNCH_FIRST_BYTE_TIMEOUT` / `CRUNCH_STREAM_IDLE_TIMEOUT` | 180 / 90 (seconds) | How long to wait before a turn is stopped: until the model's answer starts, and when the answer stops in the middle (you can make them longer for slow local models) |
| `CRUNCH_MCP_MAX` / `CRUNCH_MCP_IDLE` | 4 / 10 (minutes) | The most equipment (MCP servers) running at once, and how long before an unused one is stopped |
| `CRUNCH_GREP_TIMEOUT` | 10 (seconds) | The time limit of the AI's grep search. A heavy regular expression is cut off here, and the server does not stop |
| `CRUNCH_USAGE_AUTO` | none (ON) | `off` stops the server from reading and recording USAGE every 30 minutes (it records only while a page is open). Any other value is ON. Either way, the switch in OPTIONS → DATA is fixed |
| `CRUNCH_UPDATE_CHECK` | none (ON) | `off` stops the new version check (reading `latest.json` once a day). Any other value is ON. Either way, the switch in OPTIONS → DATA is fixed |
| `CRUNCH_UPDATE_URL` | `https://crunchcode.app/latest.json` | The file the new version check reads (for tests, to read a fake file on this PC). A server with `CRUNCH_PROVIDER=mock` reads it only when this is set |
| `CRUNCH_SETUP` | none | `on` always opens the first-run setup (SETUP) by itself. `off` never opens it by itself (SETUP in OPTIONS still opens it) |
| `CRUNCH_SH` | auto-detected | Path to the Rust `crunch-sh` binary; `off` disables it and falls back to Node.js |
| `CRUNCH_SH_BASE_URL` / `CRUNCH_KERNEL_BASE_URL` | none | Mirror base URL for downloading `crunch-sh` or the Lean kernel (`<URL>/<file name>`, with the same SHA-256 check) |
| `CRUNCH_KERNEL` / `CRUNCH_KERNEL_FETCH` / `CRUNCH_KERNEL_MODE` | auto-detected / ON / `shadow` | Path to the Lean kernel binary (`off` disables it), stop automatic downloads (`off`), and mode (`shadow` / `enforced`) |
| `CRUNCH_FS` / `CRUNCH_IMG` | auto (on) | `off` disables `crunch-sh` file-watch/storage helpers (`CRUNCH_FS`) or image helpers (`CRUNCH_IMG`) and falls back to Node.js |
| `CRUNCH_CLAUDE_BIN` / `CRUNCH_CODEX_BIN` / `CRUNCH_GROK_BIN` / `CRUNCH_GEMINI_BIN` | looked up in PATH | The executables of Claude Code / Codex / Grok Build / Gemini CLI. One that points to a `.js` / `.mjs` file runs with node (for the fake CLIs in tests) |

Set models and providers in **⚙ OPTIONS → MODELS** on the screen (saved in `~/.crunch-code/config.json`). A value set by an environment variable wins and cannot be changed on the screen (it shows as locked).

URL parameters for development (demos, replaying recordings, starting with a screen open) are in [docs/development.md](../../development.md) (Japanese).
