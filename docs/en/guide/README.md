[日本語](../../guide/README.md)

# Crunch Code

The user guide for Crunch Code, one file per topic. The entry pages are [README.md](../../../README.md) (English) and [README.ja.md](../../../README.ja.md) (Japanese).

**code · combo · crunch** — an agent harness that turns AI coding into play. The more you build (crunch), the more **Cr** (credits) you collect. Its old name was ADHD Herness.

Keystrokes become combos, sending starts a drill that breaks through walls, the AI's thinking becomes a constellation, and tool calls become cards.
Two things come first in its design: time spent waiting should not feel like waiting, and the more you do, the better it should feel.

![The AI's work in the LOG, and a boss waiting for approval in the ARENA on the right. The screen has reached full colour.](../../images/arena-boss.png)

## Contents

- [start.md](start.md): starting it (including Windows desktop `.exe`, `crunch-sh`, and prebuilt binary fetch), restarting the server, new-version notices, work folders and free space (STORAGE), first-run setup (SETUP), using it from a phone (Tailscale), using it over your LAN (sign-in), phone notifications (Web Push), the list of environment variables
- [play.md](play.md): how to play (typing, sending, keys), sending instructions while the AI works (QUEUE, TELL NOW, ASK)
- [sessions.md](sessions.md): new sessions, OPTIONS → MODELS, linked harnesses (and USAGE), what the AI reads, sessions (groups and one-line work fold in the LOG), OPTIONS, ULTIMATE CRUNCH UI MODE and record player, screen language, input, making characters, images and videos in the LOG, links in the LOG, code blocks in the LOG (COPY), quotes in the LOG (COPY), maths in the LOG
- [crunch-server.md](crunch-server.md): CrunchServer (autonomous agents), the doors (inside Tailscale only), tokens, the device pin, the agent's side (HTTP, MCP)
- [gamemaster.md](gamemaster.md): GameMaster (a session that creates, instructs and watches other sessions, and reads, writes and deletes workflows), notices, what it cannot do
- [approvals.md](approvals.md): permission modes, recording changed files and protected files, approvals (BOSS ENCOUNTER, what ALWAYS covers, cards from other sessions, scratch folders), rules and prohibitions
- [party.md](party.md): the orchestrator (PARTY / RAID), the desk, the kernel, Swarm
- [extensions.md](extensions.md): equipment (MCP servers), skills, [Crunch Search](extensions.md#crunch-search) (how to ask for a web search without setup and when requests and sharing with the AI are automatic)
- [game.md](game.md): the incremental parts (Cr, SHOP, RECORDS, GOALS, the shared battle), the ARENA effects, ARENA taps, the player's attacks in a RAID, the big-win effects
- [privacy.md](privacy.md): where it connects (when, what is sent, how to stop it), what stays on your PC, how to delete it, diagnostics

## More detail (Japanese)

- [docs/development.md](../../development.md): URL parameters for development, adding a language
- [docs/testing.md](../../testing.md): how to run the tests and what they check (screenshots with `npm run shot` too)
- [docs/skills.md](../../skills.md): where skills live, how each AI gets them, use counts and LV
- [docs/architecture.md](../../architecture.md): file layout, API, events, how the linked harnesses work, instructions sent during a turn (queue and inbox)
- [docs/character-sprites.md](../../character-sprites.md): how character art is made, and its rules
- [docs/brand-guidelines.md](../../brand-guidelines.md): logo, icons, colours
- [docs/ultimate.md](../../ultimate.md): ULTIMATE CRUNCH UI MODE (tavern) controls, rendering design, asset updates and checks
