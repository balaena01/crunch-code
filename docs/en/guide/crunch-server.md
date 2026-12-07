[日本語](../../guide/crunch-server.md)

# CrunchServer: outside AI partners as models

Use an AI partner that has its own machine (Muse and the like) as one of Crunch Code's models. You use it as any session: pick the partner as the model and talk.

- The partner comes to Crunch Code for its work ("requests") over Tailscale and sends back text and tool calls.
- Crunch Code runs the tools (reading and writing files, commands and so on) as it does for any model: by the session's permission switch, the BOSS and the prohibitions.
- The doors open inside Tailscale only, never to the LAN or the internet. A PC without Tailscale opens no door.

## Adding a partner

1. Open OPTIONS → MODELS and go to the bottom: **CRUNCHSERVER (OUTSIDE AI PARTNERS)**.
2. Under "Add a partner", type an id (lowercase letters, digits and `-`, up to 32) and a name, and press "Add".
3. The partner's **token** shows once. Press "Copy" and write it on the partner's side only.
   - Once you close that box or reload the page, it cannot be shown again. If you lose it, press "New token" (the old token stops working at once).
   - Crunch Code keeps only the token's hash, in `crunch-server.json` in the data folder (a key file). It never shows on screen, in a log or in the diagnostics.
4. The doors open with the first partner. The model `crunchserver/<id>` shows in the model lists, in the "CrunchServer" group.

A partner card's "here / away" and its number of waiting requests change on screen as soon as they change (no need to reload the page). A partner that has no open request waiting for work becomes "away" 1 minute after its last request.

## The partner's session (a pinned tab)

Adding a partner makes one session of its own.

- It is named as the partner (for example "Muse"). A new name of the partner is the session's new name. The session's name alone cannot be changed.
- Its tab sits right after GameMaster, at the front of the numbered tabs (mark `◈`). It has no ×, and it cannot be closed (archived) or deleted. SESSION SELECT shows "PINNED" for it.
- Its model is that partner only. The model menu shows that partner only.
- Its permission switch starts at **ASK**. You can change it as in any session.
- It has no PARTY lever (as GameMaster). Turns you write and turns a partner's message starts are always normal turns. Start a RAID or a SWARM in another session.
- Its work folder is `partners/<id>/` in the data folder. Before its first turn you can change it, as in any session.
- What you write there is an ordinary turn (the model is that partner). You can still pick the partner in other sessions.
- Taking the partner off makes the session an ordinary one, in the archive. Its LOG stays; delete it from SESSION SELECT if you no longer need it. Adding a partner with the same id again makes that session its pinned session again.

## Messages the partner sends on its own

Besides answering requests, the partner can send messages of its own.

- A message goes to that partner's session (never to another session). The LOG shows "FROM Muse" instead of YOU.
- A message starts a turn in that session. The model is that partner, and its tools follow the permission switch, the BOSS and the prohibitions as usual (in ASK, the BOSS asks before a write).
- A message that comes while a turn runs waits in the queue (like "send for the next turn" while the AI works). When the turn ends, the waiting messages become the next turns, in order. The queue's limit of 3 does not apply to the partner's messages.
- Pictures and files can come with it (20 MB each). They go into the `partner` folder of the session's scratch folder and show on the message's row: a picture shows itself, any other file gets SAVE (text files and PDFs also OPEN).
- Notifications are as for any session (the phone at a turn's end, a failure or a BOSS; the mark on the tab and in the list).
- There is no limit on how many messages a partner sends (the door's 240 requests a minute and the size limits stay).

## The doors

| Door | Address | For |
|---|---|---|
| Name door (HTTPS) | `https://<this PC>.<tailnet>.ts.net:8443` | A partner that comes by name (Muse and the like). Opened with `tailscale serve`; only when the tailnet has MagicDNS and HTTPS certificates on |
| IP door (http) | `http://100.x.y.z:3950` | A partner that cannot look names up (a Codex Cloud environment, for one). Listens on this PC's Tailscale address only |

- Each door can be switched on and off in OPTIONS, and so can CrunchServer as a whole (off closes the doors at once).
- When another `tailscale serve` entry uses `:8443`, Crunch Code leaves it alone and does not open the name door (the screen says so).
- `tailscale funnel` (the internet) is never used.
- A Tailscale ACL that lets the partner's device reach only this port of this PC makes it safer (set in Tailscale's admin console; Crunch Code does not change ACLs).
- `CRUNCH_SERVER_PORT` changes the port (3950 by default).

## Who gets in

- Any device on your tailnet with the right token (a partner's machine often does not belong to your Tailscale account).
- A partner is **pinned to the first device it came from**. The same token from another device is refused. When the machine changes, press "Take the device pin off" on its card.
- A partner you "Switch off" cannot come in; a turn that waited for it stops and says so.
- Requests from another program on this PC, or from the LAN, are refused even with a token.

## Using it in a session

- In NEW SESSION or the model menu under the input, pick the partner from the "CrunchServer" group. Its row says "here" or "away". You can pick a partner that is away.
- A partner's new session starts with the permission switch at **ASK**. You can change it afterwards as in any session.
- While the partner is away, the LOG says "Waiting for (name) to pick this up" and the session shows `⧗ WAITING`. There is no time limit on the wait (STOP ends it).
  - The line starts with the time it has waited (minutes:seconds, like `⧗ 0:42`), counted every second. It stops when the partner picks the request up. A finished turn opened again shows how long it waited before the pickup.
  - Words you send while it waits go to the partner together with the first ones when it comes.
- When the partner's connection ends midway (nothing for 2 minutes), the request goes back and the LOG says it waits for the partner to come back. The partner can go on from where it was.
- When a partner that took a request sends nothing for 10 minutes, the turn stops (`CRUNCH_PARTNER_IDLE_TIMEOUT` changes it, in seconds).

## Pictures and files

- Pictures you send go to the partner only when its "Takes images" is on (otherwise they become a line saying no picture was sent). Text files go into the words, as for any model.
- Files from the partner go into the partner folder of the session's scratch folder, and the LOG says "Received a file from (name)".
  - A picture shows under that line (click it to enlarge). When the partner names a picture's path in its answer, the LOG shows the picture too.
  - A file that is not a picture gets a **SAVE** button on that line (a download). Text files (`.txt`, `.md`, `.json`, `.csv`, code and the like) and PDFs also get **OPEN** (a new tab).
  - OPEN shows a text file as plain text. An HTML or SVG file shows its text only; it never runs as a page.
- A file is 20 MB at most, 10 a request.

## On the partner's side

"What to write on the partner's side (example)" under the cards shows examples with your address.

- **HTTP**: take a request with `GET /v1/jobs/next?wait=30` (it waits up to 30 seconds for one), send the answer in pieces with `POST /v1/jobs/<job>/events`, and end it with `POST /v1/jobs/<job>/done`. A whole OpenAI-style answer at once (`POST /v1/jobs/<job>/completion`) is taken too. Authentication: `Authorization: Bearer <token>`.
- **Sending on its own (HTTP)**: `POST /v1/messages` with `{"text": "…", "files": [{"name": "notes.md", "mime": "text/markdown", "data": "<base64>"}]}` (`files` may be left out). The answer is `202 { session, state }` (`state`: `started` when a turn started, `queued` when it waits in the queue).
- **MCP**: `<address>/mcp` (Streamable HTTP, the same header). The 8 tools: `crunch_next_request`, `crunch_send_text`, `crunch_call_tools`, `crunch_finish`, `crunch_send_file`, `crunch_job_status`, `crunch_fail`, `crunch_send_message` (sending on its own). A partner that connects over MCP needs a job of its own that keeps calling `crunch_next_request` to wait for requests.
- A request is an OpenAI-compatible chat.completions request (`messages`, `tools`). The details are in the CrunchServer section of [docs/architecture.md](../../architecture.md) (Japanese).
- **The worker's rule we recommend** (write it on the partner's side): besides Crunch Code's tools, use your own machine and tools (image generation and the like) freely. Send the pictures and files you make with your answer, as files (HTTP: `POST /v1/jobs/<job>/files`; MCP: `crunch_send_file`).
  - Crunch Code also says the same at the end of each request's system message and in the MCP door's first words (`instructions` of `initialize`).

## Not yet

- RAID's automatic picks and the backstage model's "auto" never pick a partner (RAID benches partners from the start; they are not backstage choices either).
- A partner cannot be GameMaster's own model (it is not in GameMaster's model screen, nor in the model menu while GameMaster is open; the API refuses it too). Sessions GameMaster makes can use a partner.
- dots and Claude Duet are left out: their public documentation shows no way to reach inside Tailscale.

What is sent and what stays: [privacy.md](privacy.md#crunchserver).
