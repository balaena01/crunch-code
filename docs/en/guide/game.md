[日本語](../../guide/game.md)

# The game parts

Cr, LV, SHOP, RECORDS, GOALS and the shared battle (the incremental parts), the ARENA effects, ARENA taps, the Cr games while no AI is working (DOUBLE UP, HOLD'EM, SHIP IT), the player's attacks in a RAID, and the big-win effects. Contents: [README.md](README.md).

## Incremental parts

- **Cr ◆**: the currency (credits; it also reads as "crunch"). You earn it from lines you finish with Enter, AI tokens (thinking tokens with the Insight multiplier), tool successes, workflow progress and ARENA clicks
- **LV / XP**: goes up with the Cr you have earned in total
- **One record, on the server**: the server keeps Cr, LV, XP, what you bought in the SHOP, STREAK, STATS and the TOOL DEX (`server/progress.js`, `DATA_DIR/progress.json`). The PC and the phone show the same numbers, and earning or buying on either one adds to the same record
  - When two devices earn at the same time, the amounts are added; neither one is lost. When a request is sent again after a lost connection, it is not counted twice
  - When two devices watch the same turn, the Cr from the AI's events (coins from the reply text, tools, RAID and so on) counts only for the device that started watching first. The Cr from taps and typing counts for both devices
  - While the connection is lost or the server is down, the Cr from taps and typing still goes up on the spot, is kept on the device, and is sent once the connection is back (a reload does not lose it). Taps in that time do not count toward the shared battle's multiplier. The SHOP cannot sell anything ("Not connected to the server"). The COMBO box shows `OFFLINE`
  - **Carrying over your earlier record**: the first time a device opens the new version, it sends the earlier record left in the browser to the server, once. The server keeps whichever record has the larger total of Cr ever earned (the smaller one is not used). What you earned or bought on the server after an earlier carry-over is not lost. The earlier record stays in the browser (with a backup copy). The QUEST LOG says "Moved this device's record to the server" or "The server's record is larger, so this device's record was not used"
- **SHOP**: 11 items in four groups (INPUT, ARENA, PAYOUT, GOALS & BOSS). Click a group's heading to open or close it (at first, only the groups with something you can buy now are open). The heading's row sums up the group's current effects. A group whose items are all at MAX starts closed, with `ALL MAX` on its heading (click it to open)
  - Every line starts with what it changes. An item below MAX shows "now → after buying" (for example `Cr per tap ×2.8 → ×3.0`); an item at MAX shows its value and "(MAX)" (for example `Time a typing COMBO stays alive 7.2s (MAX)`). An item with no limit shows no maximum LV and always shows "now → after buying"
  - INPUT: Chain Window (the time a typing COMBO stays alive) / Mult Rate (the typing multiplier each character adds) / Crit Keys (the crit chance for keys and taps)
  - ARENA: Drill Power (damage to walls and bosses; no limit) / Tap Power (Cr per tap; no limit)
  - PAYOUT: Token Dividend (Cr from AI output; no limit) / Insight Mine (Cr from thinking tokens) / Battle Payout (Cr from SCORE; the line shows how much Cr the last turn's SCORE would give) / Loot Link (extra payout per colour stage for what comes in while you are not watching; no limit)
  - GOALS & BOSS: Goal Bounty (the multiplier on goal rewards; +0.1 per LV; no limit) / Boss Bounty (Cr per colour stage brought back by a BOSS DEFEAT BONUS; no limit)
  - Prices: the price of the next LV goes up by a fixed factor for each LV. The items with no limit (Drill Power, Tap Power, Token Dividend, Loot Link, Goal Bounty, Boss Bounty) go up 1.85 to 2 times per LV (a SKILL CAST chain can bring hundreds of millions of Cr in an hour)
  - The server does the buying. When two devices click at the same time, only the one that arrives first buys; the other shows "Bought on another device first"
  - **Hold to keep buying**: press a ◆ button to buy one. Keep holding it and it goes on buying from 0.42 seconds later, faster the longer you hold (each gap 0.78 times the one before, down to 0.05 seconds; the next purchase is never sent before the server answered). Each purchase plays a note one step higher than the last (on the same endlessly rising scale as the key sounds, so it never gets shrill however long you hold; a 5th joins from the 10th purchase and a 3rd from the 25th), with a burst and the count bought in this hold ("+1 LV", "+2 LV" …) at the button (with CALM or the setting that reduces motion: the note and the row's flash only). With the keyboard, hold Space or Enter on the button
  - It stops when: you release the finger, mouse button or key, the pointer leaves the button, there is not enough Cr, the item reaches MAX, there is no connection to the server, or another device bought it first. Then it shows "Tap Power +12 LV · ◆ Cr spent" once, with the reason when it stopped for anything other than a release. A long press on a phone opens no menu and selects no text
- **LOOT (a turn that ended while you were not looking)**: a session whose turn ended while you were not looking becomes "🎁 Done". Open it for **LOOT COLLECTED**: you get the Cr it earned in the background (60% of what watching it live would have paid, plus 25% for each colour stage at the end of the turn; SHOP's Loot Link raises it). The server pays it, once, whatever device opens it.
  - The LOOT of a session GameMaster made or watches can also be opened on a LOOT card in GameMaster's chat. The card shows the Cr you get and what it is made of. With two or more, "Open all (+N Cr in total)". A session opened there becomes "Idle" ([gamemaster.md](gamemaster.md), "LOOT cards").
- **RECORDS** (the button at the top; on a phone, in the menu): your records so far, on three pages, GOALS, STATS and TOOL DEX, one page at a time. The SHOP shows only the items
- **TOOL DEX** (in RECORDS): the tools that have been used are collected as cards. The page's tab shows the number of cards. A card gains a star at 1 / 3 / 8 / 20 / 50 / 120 / 300 uses, and a bar to the next star is always shown. The server does the counting, so tools in background sessions you are not watching count too (the same goes for TURNS, TOOLS and TOKENS in STATS)
- **GOALS**: the big numbers of the shared battle are the goals themselves. The steps (STEP) never end (only SHIP IT BEST RELEASE ends with its 4th step, v1.0). The server decides, so the PC and the phone show the same
  | Goal | What it measures | STEP |
  |---|---|---|
  | BATTLE multiplier | the top multiplier in one battle | ×10, ×100, ×1,000, ×10,000, ×100,000, then every ×10 |
  | COMBO | the top BATTLE (the combo count) in one battle | 50, 100, 250, 500, 1,000, then every ×2 |
  | Sessions at once | the number of sessions running at the same time | 2, 3, 4, 6, 8, then +4 each |
  | RAINBOW MAX held | how long RAINBOW MAX (colour stage 6 or more) lasted without a break | 30 s, 2 min, 10 min, 30 min, 1 h, then +1 h each |
  | Long battle | the length of one battle (from when any session starts working until all of them have stopped) | 10 min, 30 min, 1 h, 3 h, 8 h, then +8 h each |
  | Turns in one battle | the number of turns that ended within one battle | 5, 10, 25, 50, 100, then every ×2 |
  | Past RAINBOW MAX | the stages past RAINBOW MAX | +1, +3, +5, +10, then +5 each |
  | BOSS DEFEAT BONUS | the colour stages brought back by one BOSS DEFEAT BONUS | 1, 2, 3, 4, 6, then +2 each |
  | DOUBLE UP | DOUBLE UP wins in a row while no AI is working (separate from the battle) | 5, 7, 10, 15, then +5 each |
  | SHIP IT BEST RELEASE | The furthest version released in one SHIP IT run | v0.1, v0.2, v0.3, v1.0 (the last step) |
  | SHIP IT v1.0 SHIPPED | The SHIP IT runs that released v1.0 | 1, 2, 3, 5, 10, then +5 each |
  | SHIP IT BEST SPIN | The most PT in one SHIP IT spin | 300, 1,000, 2,500, 5,000, 10,000, then ×2 each |
  - When a goal is reached: the QUEST LOG shows one line like `🏆 GOAL · BATTLE multiplier ×100 · STEP 2 · +◆`, and a banner appears (bigger at higher STEPs; from STEP 5, Kujira cuts in). Goals reached while you were not watching (the page was closed or hidden) show the next time you look, as one "while away" line in the QUEST LOG only
  - Reward: 25% of the XP your current LV needs for the next LV (STEP 1), doubled at each STEP. Goal Bounty in the SHOP raises it. The server pays it once
  - When you are close: once the BATTLE multiplier or COMBO passes 90% of the next STEP, the QUEST LOG shows `NEXT GOAL · … · … to go`, once
  - GOALS in RECORDS: for each goal, a star (the first STEP), a bar to the next STEP, the best so far and the next value. A goal with every step reached (SHIP IT BEST RELEASE at v1.0) shows a full bar and "every step reached". STATS in RECORDS shows BEST BATTLE, BEST BATTLE COMBO, MOST AT ONCE, LONGEST RAINBOW, LONGEST BATTLE (each the best of all battles so far), BEST DOUBLE UP (the longest winning run), TABLE CLEAR (the number of HOLD'EM wins), BEST RELEASE (the furthest version released in one SHIP IT run), v1.0 SHIPPED (the SHIP IT runs that reached v1.0) and BEST SPIN (the most PT in one SHIP IT spin). Under the numbers: SHIP IT's RELEASE NOTES (see SHIP IT below)
- **Big numbers**: the multiplier shows as `×12.34` (below 100) → `×1,234` (below 100,000) → `×123K`, `×1.23M`, always within 7 characters. POWER, SCORE and Cr show 3 digits and a unit name. The unit changes every ×1,000: K (thousand) → M → B → T → Qa → Qi (10^18) → Sx (10^21) → Sp → Oc → No → Dc (10^33) → Ud → Dd → Td → Qad → Qid → Sxd → Spd → Ocd → Nod → Vg (10^63). Examples: `123K`, `1.23M`, `274Sx`. When rounding gives 1000, the next unit is used (`999.9…Qi` shows as `1.00Sx`). Numbers above Vg show as `1.23e66`. There is no upper limit
- **RANK**: S/A/B/C, decided when a turn ends (by the Cr earned during that turn). The server gives a turn's result (RANK, STREAK, SCORE and the Cr from it) once. Even when two devices watch the same turn, it is given once
- **SCORE (input × battle × rank × STREAK)**: a turn's score is a product (`web/js/battle-core.js`).
  1. Input: the POWER and MULT you build by typing. SEND does not clear them; they go into the battle
  2. Battle: **one for all sessions** (the shared battle). The server keeps it, so it does not drop when you switch sessions, the PC and the phone show the same numbers, and a reload does not clear it (`server/battle.js`, `DATA_DIR/battle.json`)
     - Events from every session raise the multiplier (`×1.00` in the HUD) with the same weight: tool successes, PARRY on a BOSS, a member defeated in a RAID, reply text, taps on the arena. Background sessions you are not watching count too. The more sessions run at once, the faster and higher the multiplier goes
     - Events close together (within 6 seconds) raise BATTLE (the combo count), and each one weighs more. The multiplier has no limit
     - Turns that count: normal sessions, skill-making sessions, character making (STUDIO), and RAID turns (a member defeated, a worker finished, a judgement, a worker's approval). Swarm does not count
     - Taps count only while some session is working. The more you tap, the less each tap weighs (taps alone cannot reach the top)
     - **It does not drop while you wait for the AI**: while the AI of any session is working and nothing has come from any session for 2 seconds or more (thinking that sends no text, a long command and so on), the battle's clock stops. BATTLE does not go back to 0, and the multiplier does not drop
     - **It drops while the AI waits for you**: while every working session is waiting for you (BOSS, PARTY SELECT, RULES REVIEW), the clock runs. After 6 seconds BATTLE goes to 0, and after 10 seconds the multiplier starts to drop little by little
     - **BOSS DEFEAT BONUS**: at the moment every session starts waiting for you, the server remembers the multiplier, BATTLE and colour stage. When you answer any of them, it brings them back to those values (then the PARRY is added). Under the dropping multiplier, the value it will come back to shows faintly, like `BONUS ×48.0`. When you answer in the session you are watching, the HUD counts up, the colour comes back one stage at a time, and a "BOSS DEFEAT BONUS!" banner appears ("DODGE BONUS!" when you refused). When you answer from a card of another session or on another device, there is no banner, only the HUD count-up and a small sound. An approval closed by STOP brings nothing back
     - A failed turn (STOP does not count as one) sets only BATTLE back to 0. The multiplier and colour stage stay
     - When every session has stopped, the battle holds for 3.2 seconds, then the colour cools one stage every 2.2 seconds. After a while the QUEST LOG shows one line: `BATTLE END · PEAK ×… · COMBO … · … TURNS · … SESSIONS · time`. If any session starts working while it cools, the battle goes on from there
  3. Result: SCORE = POWER × MULT × the multiplier at the end of the turn × rank (S ×3 / A ×2 / B ×1.5) × STREAK. POWER and MULT are that turn's. The TURN CLEAR screen applies them one by one, and SCORE also pays Cr (√SCORE × 2 × Token Dividend; Battle Payout raises it up to SCORE to the power of 0.7). If other sessions raised the multiplier, SCORE is larger by that much
  4. STREAK: the number of clears in a row. From the second one it is ×1.1, ×1.2 … up to ×3 at 21 in a row. It goes back to 0 when a turn fails, or when you send 30 minutes or more after the last clear (a turn you stopped yourself neither adds to it nor resets it). Under the COMBO box, "STREAK count ×next multiplier" is shown. While it lasts, the screen does not cool to black and white (the lowest stage is 4 COLORS at 5 in a row, 16 COLORS at 10, 256 COLORS at 20)
  - The screen's colour stage (MONO → 4 COLORS → 16 COLORS → 256 COLORS → FULL COLOR → RAINBOW → RAINBOW MAX; shown as COLOR in the COMBO box, in English on the Japanese screen too) does not go back to black and white on SEND. OPTIONS → VISUAL changes how it looks: Lock COLOR (the screen, the LOG colours, the COLOR UP banner and the cut-ins always use the stage you pick) and COLOR stages to show (4 COLORS to RAINBOW MAX can each be turned off; when the battle reaches a stage that is off, the screen keeps the colours of the checked stage below it; with RAINBOW and RAINBOW MAX off, it goes up to FULL COLOR; MONO is always shown). Both change only the look: the stage itself, the COMBO box text, the score and the sounds stay the same. The battle starts from the stage typing reached. It goes up one stage at ×2, ×4 and ×8, then one stage every ×3 (×24, ×72, ×216 …). Stages have no limit either: past the rainbow (RAINBOW MAX) they show as a number, like "RAINBOW MAX +2", and the rainbow colours turn a little faster
  - A finished turn in the LOG (the AI's text and the result line under it) keeps the colour stage it ended at. It does not change when the screen cools to black and white. A turn that ended in black and white shows in 4 colours. A turn that ended in the rainbow gets a rainbow-striped line on its left. When the screen's stage is higher, the screen's stage colours are used. A reload shows the same (the stage is in the turn's record)
  - When the LOG is in black and white or 4 colours, shapes tell things apart as well as colours: headings `##` and smaller are underlined, `#` headings are black text on white, inline code is in a grey box, code blocks have a thick line on the left, the rank is black text on white, and a failed tool has a dotted line on its left
  - When the stage goes up during a battle, COLOR UP: a sound that gets longer and higher with each stage, a banner in the new colour crosses the screen, and from FULL COLOR on, Kujira cuts in (no banner with the CALM setting or the setting that reduces motion). When an event in a session you are not watching raises it, the effect is smaller (half the sound, no Kujira and no screen shake, and the banner shows that session's name)
  - When an event in a session you are not watching is counted, that session's tab flashes for a moment. Next to POWER, marks show the working sessions counted in POWER
  - While the AI works, the COMBO box shows the battle's BATTLE and multiplier, even while you type in the input box. A turn started from a queued instruction carries over the POWER and MULT of the previous turn in the same session ([Sending instructions while the AI works](play.md#sending-instructions-while-the-ai-works))
- Progress is saved on the server ("One record, on the server" above). Preferences such as sound, FX and the mascot, and which SHOP groups are open, are kept per device (the browser's localStorage)

## ARENA: effects for each phase of the agent

| Phase | Effect |
|---|---|
| Typing | **CHARGE**: the POWER gem spins and grows; the floor grid speeds up with the combo |
| prefill (until the model starts to answer) | **BREAKTHROUGH**: a drill cuts through the SYSTEM / TOOLS / HISTORY / PROMPT walls. **A glass wall = the part likely to hit the prefix cache.** If the model has still not started to answer (to think or to write) after the planned walls are broken, the drill does not stop. **HOT walls** (HOT 1, HOT 2 …) keep coming from the right, and the drill keeps breaking them. Each HOT wall is thicker than the one before (from 0.45 s without taps, ×1.2 each, up to 2.4 s), wider, and changes colour red → orange → yellow → white. Lines stream behind it and the tip of the drill glows red. The top line shows the count, like `HOT 5`. When the model starts to answer, the drill breaks the remaining walls at once: PREFILL CLEAR! |
| reasoning | **DEEP DIVE**: thinking tokens grow into a 3D constellation. Words from the thinking (kanji compounds, katakana words, identifiers and paths) become glowing letters that spiral into the core and are counted as `IDEAS`. At thinking milestones: INSIGHT! → DEEP INSIGHT!! → EPIPHANY!!! → GALAXY BRAIN!!! → ENLIGHTENMENT!!!! (each gap twice the one before). The more you tap in a row, the faster the constellation turns (the stars leave trails in the direction they turn); when you stop tapping, its speed halves every 0.8 seconds. The sound behind it is a soft chord (C and G sine waves) that slowly gets louder and softer. Turning it fast makes the sound a little brighter and its wobble faster. **For models that send no thinking text** (such as Opus 5.5 in Claude Code; also Codex thinking without a summary), the elapsed seconds are shown instead of the constellation. The core pulses like breathing, with a small sound and a ring every 2.5 seconds. When it ends, the QUEST LOG and the LOG keep "THINKING 42.0s · text not sent" |
| decoding the reply | **LOOT STREAM**: output characters fall, turn into coins when they land, and pile up as treasure. A jackpot gauge (it shakes above 80%), a rare LUCKY gem, and when the pile crosses the CASH OUT line, it all turns into Cr at once |
| tool call | **SKILL CAST (spell theatre)**: tool calls line up in a queue and go on stage one card at a time. ① Summon: the portal's colour tells the rarity in advance (sometimes it is promoted with "RARITY UP!") ② Entrance: the card flips and slams down, and a NEW CARD or a card level-up is celebrated ③ Work: the card becomes the caster on the left and sends magic into the stage in the centre. On the stage, a work animation for each tool type keeps the beat (list_dir = radar, read_file = turning pages, grep = a magnifying-glass scan, bash = a terminal and a waveform, write/edit = an anvil, workflow = a summoning circle). On the caster's ring, an active-reload style needle: click the moment it is in the gold zone for GOOD / PERFECT (**CAST CHAIN**: the more hits in a row, the higher the multiplier; see "ARENA taps" below) ④ Highlight: the real output is counted up one item at a time (files line up in a grid, code is printed on a scroll, grep hits are highlighted where they match, test results get ✓ stamps one after another), faster and with rising pitch, ending with a completion stamp ⑤ Exit: the card goes to the deck. Cards that pile up are played faster, and cards whose result came before they reached the stage (replays) are played faster still. Workflow cards are played after the RAID ends. **A tool that runs for a long time** (a slow Bash command and so on) becomes a **GRAND CAST** (a spell that grows). Under the card, the elapsed seconds and the stage (LV) show in large type; every 2.5 seconds there is a small clock-like sound and the card shakes, and the outer ring fills toward the next stage. The stage goes up at 4 s, 10 s, 20 s, 35 s, 55 s, 1 min 25 s, 2 min 10 s, 3 min 20 s (then every 90 s), each time with a hit effect of the same size as the stage (`celebrate()` Lv1–5), an impact sound and a chord (the chord's pitch is the same at every stage; each stage adds one note). Each stage adds magic: 1 a magic circle at its feet → 2 a counter-rotating circle and a hexagram around the card → 3 a pillar of light → 4 a large circle over the whole arena → 5 lightning onto the stage → 6 and up, runes falling over the whole screen. While it runs, a quiet ambient sound plays (an open C chord of sine waves; five notes each fade in and out slowly on cycles of 10–33 seconds, with a small wind-like noise and a long reverb). The pitch and volume of this sound stay the same as the stage goes up. **When the tool ends, the card casts its spell**: balls of light fly from the caster to the stage, a magic circle appears where they hit, and the card's Cr comes in. The longer the tool ran, the bigger the spell (GRAND CAST stage p): from p1, one more ball of light per stage (up to 5) → p2 a pillar of light falls from above → p4 meteors fall (one more per stage) → p6 lightning and a magic circle over the whole arena → p8 falling stars. For a GRAND CAST, the hit is a **SPELL RELEASE!** that pays out the Cr for the stage it grew to, all at once (6 at LV1, 35 at LV3, 79 at LV5 … × Token Dividend). While a long command runs, incoming thinking events wait instead of interrupting the SKILL CAST stage (a BOSS approval still takes the stage at once) |
| workflow / parallel tools | **RAID**: the route of phases at the top, a boss fight for each phase below. The members attack on their own with their weapons (hammer / sword / lightning / missile / fireball), and progress notes show in speech bubbles. HP never reaches zero before the work is done (the bar never shows more progress than there is). When events stop coming, the boss gets angry and sends minions |
| end of turn | **TURN CLEAR**: time, TTFT, tokens, cache rate, the Cr earned and SCORE counted up, RANK |

**Short tool descriptions**: the description of a tool on cards, in the QUEST LOG, in the LOG and on the session tabs is the first of these arguments that has text: `file_path`, `path`, `notebook_path`, `command`, `pattern`, `url`, `query`, `name`, `title`, `description`, `prompt`, `skill`. If none has text, another text argument is used. Arguments that are only `true`, `false` or a number are not shown (Claude Code's Edit used to show as "Edit false"). Long paths keep their end (the file name).

**FIRST TOKEN and TTFT**: "FIRST TOKEN 12.08s" in the QUEST LOG is the time from the start of that step's PREFILL until the first content that can be shown (thinking text, reply text or a tool call) arrives. Thinking time that sends no text is included in it. TTFT on the result screen is the time from sending until the turn's first content arrives. Both are measured with the server's clock (so they do not become 0.00s when events arrive in a batch after the phone app was in the background).

**When nothing comes from the AI**: when no event comes from the AI for 3 seconds or more during a turn, the lower part of the ARENA shows "WAITING" and "Nothing from the AI for 12s", with a spinning mark and a small sound every 2 seconds (after the BREAKTHROUGH walls are broken, when a reply stops halfway, after a tool card ends, and so on). Thinking that sends no text and a running tool card each count their own seconds. A BOSS (a wait for approval) and PARTY SELECT are waiting for you, so it is not shown then. During WAITING, tapping the arena still earns Cr. With the setting that reduces motion (prefers-reduced-motion), the movement, rings and shaking while waiting stop, and only the seconds and the sound remain.

**The ARENA in party mode (RAID)** runs as one flow from the plan to the end.

| Scene | When | Effect |
|---|---|---|
| **WAR ROOM** | planning | A war table. A quill writes the planner's words on a scroll, and a plan crystal grows. The quill keeps moving even when no words come |
| Dealing the cards | the plan is ready | Task cards are dealt one at a time into the phase columns. Dependencies are joined by threads |
| **AWAITING ORDERS** | waiting for PARTY SELECT | Empty slots glow and the waiting heroes sit on a bench. Clicking the ARENA opens PARTY SELECT again |
| Setting out | the party is chosen | The cards turn into monsters, and the heroes run in: RAID START |
| **RAID FIELD** | the workers are running | One lane per task. Six diverse enemy types rush from the right in waves; heroes (their colour shows the provider) dash with afterimages and fire rapid piercing lasers shattering 3–8 enemies per shot, climbing `KILLS` and **CHAIN**. Real events (tool skills, lane clears, retries, phase clears) trigger thick super-lasers, full lane wipes (`LANE WIPE!!`), screen shake and zoom punch. Parallel work, dependency unlocks, skills and retries cast mutual buffs (`ATK UP`, `HASTE`, `CRIT UP`, `SYNC`, `SHIELD`); a full SYNC gauge unleashes a team **CROSSFIRE BURST** wiping every lane (`TOTAL WIPEOUT!!`). Major moments show an ARENA-local worker cut-in. Lane progress stays honest until completion. Approval waits stop with "!". Later phases stay in fog |
| **JUDGEMENT** | review | The judge lights up each lane and slams ✓/✗ stamps and a score with screen shake |
| **MERGE TITAN** | merge | A titan appears, and the successful branches flow into it. On merge, converged golden lasers and a cut-in shatter the titan and pay out the stored FINISH CHARGE. On a refusal or a conflict it roars and cracks |
| Final Boss & Finale | the end | Under a `WARNING // FINAL TITAN` alert, the Final Titan slams down and takes a converged **FINAL BURST!!** hyper-beam, collapsing through ~1.1 seconds of chained explosions and fracturing hull before a colossal detonation (`TITAN SHATTERED!!`). After it settles, `RAID TALLY` stamps task and merge rows one by one into **RAID CLEAR!!** and BIG WIN / MEGA WIN / GRAND JACKPOT payout (or a damaged retreat for PARTIAL CLEAR), with sparkles for rank-ups |

- Sound (RAID): no background music loop plays in RAID; crisp sound effects play for lasers, multi-kill bursts, buffs, cut-ins, crossfire volleys and judgement stamps, plus the dedicated heavy WebAudio boss synth (WaveShaper saturation, FM metallic roar, chained booms and a 55 ms silent suction duck before the colossal detonation).
- With `FX: CALM` and the setting that reduces motion, white flashes, screen shakes, zoom punches, tilts, hit stops, afterimages and speedlines are left out (the colours, sounds, numbers and text stay).

**The ARENA of a Swarm** sweeps through endless diverse enemy waves during active work, then drops the final boss **FINAL CORE** right before the goal finale to shatter it in one converged shot.

| Part | What it shows |
|---|---|
| Enemy waves (top) | Six enemy types (triangle darts, spinning rings, tumbling cubes, hex troopers, zigzag runners and elite cruisers) rush in varied formations; when few remain, the next wave (`WAVE 2`, `WAVE 3`…) floods right in. Each beam or blast shatters 3–12 enemies at once, popping `4 KILL!`, `WIPEOUT!!` and climbing `KILLS` and `CHAIN`. With 1 task left, the zone glows red-hot (`LAST!`) |
| Agents (middle) | The provider's colour and a mark for the role. With 6–10 agents, they switch to a 2-row staggered V-formation (compact labels from 7 up) so nothing overlaps. Working agents dash with afterimages and fire piercing lasers and blast volleys. Holding files shows a turning hex ring; messages show in bubbles. Real commands fire thick piercing rail-lasers clearing 6–12 foes; finished tasks trigger `WAVE BREAK!`; merges unleash a golden `MERGE DRIVE!!` mega-laser wiping the whole wave (`FULL WIPE!!`) and paying `FINISH CHARGE`. Hand-offs, messages, kernel move chains and parallel work cast mutual buffs (`ATK UP`, `HASTE`, `CRIT UP`, `SYNC`); a full `SYNC` gauge or `SYNERGY ×3+` fires a criss-cross **CROSSFIRE BURST** vaporizing every enemy on screen (`TOTAL WIPEOUT!!`). Refusals, fenced commands, stray files and failed merges deflect off a blue hexagon shield |
| Tasks and checklist (bottom) | Honest task progress stays visible in the top-right `TASKS done/total` readout, the task constellation DAG, the goal checklist and the check command gauge. A failed check with a fix task posts `FIX ROUND #1!` |
| Final Boss & end | When the goal concludes, leftover foes sweep clear and the giant polyhedron **FINAL CORE** slams down under a `WARNING // FINAL CORE` alert. All agents converge their energy and `FINISH CHARGE` into a single blinding **FINAL BURST!!** hyper-beam to one-shot the boss, followed by accelerating `✓ MET` / `△ UNMET` count-up stamps and the `GOAL CLEAR!!` BIG WIN / MEGA WIN / GRAND JACKPOT payout (or the cracked boss retreating for PARTIAL CLEAR and "N LEFT") |

- Sound: no background music loop plays in Swarm; crisp sound effects play for lasers, super-lasers, cascading multi-kill bursts, buffs, cut-ins, crossfire volleys, shield deflects, Final Boss warning/slam/FINAL BURST, count-up stamps and clear fanfares.
- When you open a Swarm already under way, only its state up to then is shown (no sounds, effects or Cr).
- With `FX: CALM` and the setting that reduces motion, the white flashes, shakes and short stops are left out (the colours, sounds, numbers and text stay).

## ARENA taps (clicks)

The line under the ARENA shows what a tap does in the current scene ("tap" on a phone, "click" on a PC; scenes where holding does something also list "hold"). The line changes with the scene. **A tap earns Cr in every scene** (in RAID and party fights, when the thrown weapon hits).

| Scene | Tap | Hold |
|---|---|---|
| IDLE (typing) · RESULT | tap for Cr (the POWER gem shakes) | — |
| PREFILL · BREAKTHROUGH | hit the wall in front of the drill (HOT walls too) for Cr; taps after all the walls are broken earn Cr too | rapid hits |
| THINKING · DEEP DIVE | pop a star near your finger (Cr 3); anywhere else, the core in the centre glows (Cr 2); either way, the constellation turns faster | — |
| DECODE · LOOT STREAM | coins fall onto the treasure pile (Cr) | — |
| TOOL · SKILL CAST | press when the needle on the caster's ring is over the gold (GOOD / PERFECT, CAST CHAIN); a miss still gives a little as GRAZE; with no card, a normal tap for Cr | — |
| WORKFLOW · RAID | a hammer on the boss; minions vanish when tapped (Cr); after the RAID, a normal tap for Cr | rush (about 12 hits a second) |
| PARTY · WAR ROOM | pop the glowing letters (Cr 3); taps anywhere else earn Cr too | — |
| PARTY · AWAITING ORDERS | open PARTY SELECT again (Cr too) | — |
| PARTY · RAID FIELD | throw area-blast weapons into the enemy waves to shatter groups at once (Cr). Lane progress stays honest until completion; tap damage stores **FINISH CHARGE** (×1.5 to ×5) paid on clear, merge or final burst. Tapping the gold orb (LUCKY DATA) pays Cr and cheers every hero. Tapping an ally cheers it | sweeping rush |
| PARTY · JUDGEMENT / MERGE TITAN / RAID CLEAR | tap for Cr | — |
| APPROVAL · BOSS ENCOUNTER | tap for Cr; allowing and refusing are the dialog's buttons | — |
| SWARM · RAID FIELD | throw area-blast weapons into the enemy waves to shatter groups at once (Cr) and store **FINISH CHARGE** (×1.5 to ×5), paid on the next merge or final burst. Tapping the gold orb (LUCKY DATA) pays Cr and cheers every agent. Tapping an AI cheers it. After the Swarm ends, a normal tap for Cr | sweeping rush |

**TAP RUSH (rapid taps)**: taps less than one second apart raise the tap count, and each stage pays more Cr per tap (a normal tap is 2 Cr). A critical hit is ×5 on top of that.

| Taps | Stage | Multiplier | Effect |
|---|---|---|---|
| 1– | — | ×1 | Where you tap: an impact flash (3 shapes; the same shape never comes twice in a row), a ring, sparks, coins. The screen is pushed away from your finger and stops for an instant (hit stop) |
| 8 | RUSH | ×1.5 | Hit effect Lv1. Hits look heavier from here on |
| 20 | BARRAGE | ×2 | Lv2 |
| 40 | FEVER | ×3 | Lv3 |
| 70 | OVERDRIVE | ×4 | Lv4 |
| 110 | GOD HAND | ×6 | Lv5 (rainbow) |

- The higher the stage, the more hit stop, shake, push, light, rings, sparks and coins, and the bigger the numbers. The colour goes blue → green → red → gold → rainbow.
- The sound is a sharp hit, a body tone and a low impact layered together (from the second stage, an even lower sound too). The body tone is wood, metal or glass, and the same one never comes twice in a row. Coins sound after it, and their pitch rises with the tap count (a bell every 15 taps). Each stage adds more coins. A critical hit adds a rising "kyuin" sound and a bell.
- Above the arena: "41 hits ×3", a bar for the time left before the run ends, and how many more taps reach the next stage.
- With the setting that reduces motion, the light, shake, push and hit stop are left out; only the numbers, the sounds and the tap count remain.

**CAST CHAIN (the SKILL CAST needle)**: press while the needle is on the gold for GOOD, or on the glowing white centre for PERFECT. Pressing in time with the needle earns more Cr than rapid tapping.

- One PERFECT or two GOODs is one step. Each step multiplies the hit's Cr and the card's payout by **1.2** (it compounds; there is no limit).

| Step | Multiplier |
|---|---|
| 1 | ×1.20 |
| 5 | ×2.49 (hit effect Lv1) |
| 10 | ×6.19 (Lv2) |
| 15 | ×15.4 (Lv3) |
| 20 | ×38.3 (Lv4) |
| 25 | ×95.4 (Lv5, rainbow) |

- A miss (GRAZE) takes you back 5 steps (not below 0). A GRAZE still gives a little Cr, and the ring stops for 0.25 seconds.
- The TAP RUSH multiplier still applies as before, separately from the needle's multiplier.
- A hit brings hit stop, a screen flash, rings and sparks, which get bigger every 5 steps. The pitch rises with the number of hits in a row, and every 5 steps a low sound and more coins are added.
- The needle gets a little faster with each hit, up to a fixed speed. The gold range also gets a little narrower, down to a fixed width.
- So that it can be seen on a phone, the ring is thick (with a black outline) and the needle is a thick bar with a round head. The gold gets brighter as the needle comes near it. The card shrinks to fit inside the ring, and the ring is drawn over the card. Five marks outside the ring show the steps to the next Lv (a GOOD fills half a mark). Under the card, the current multiplier shows, like `CAST ×2.99`.

## The ARENA while no AI is working: TAP, DOUBLE UP, HOLD'EM, SHIP IT

When no AI is working (the IDLE scene, and RESULT after a turn ends), and when the AI has answered and only work it started runs in the background (tests, training…; while the `STOP BACKGROUND` button shows), four buttons appear at the top left of the ARENA: `TAP` `DOUBLE UP` `HOLD'EM` `SHIP IT`.

- `TAP`: the usual ARENA. Taps earn Cr. Pressing it on RESULT closes RESULT and goes back to the usual ARENA (tapping on RESULT only earns Cr; it does not close RESULT).
- `DOUBLE UP`, `HOLD'EM` and `SHIP IT`: games where you bet Cr. The game's screen shows over the ARENA.
- When you start typing in the input box, it goes back to `TAP`. When an AI starts working, it also goes back to `TAP` and the buttons disappear.
- During background work, the buttons appear once the AI's tool cards have played out. While a game is open, the ARENA shows its IDLE scene; `TAP` brings back the AI's scene. When the AI goes on (the background work ends and the AI's next event comes), when the turn ends, or when you press `STOP BACKGROUND`, it goes back to `TAP`. The game stays on the server, and you can go on with it later.
- A game in progress is kept on the server. Press its button again to go on from where you were. The same game goes on across the PC and the phone. A button with a game in progress has a dot.
- Behind the game's screen, the ARENA draws a casino table: the sea background (darker), an oval table around the cards, light bulbs chasing around its edge, and lights from above. The more DOUBLE UP wins in a row, the faster the bulbs chase and the more lights there are, brighter; from 5 wins in a row, beams of light turn behind it.
- The dealer (your opponent in HOLD'EM) is the mascot chosen in GUILD → CHARACTERS. The character's full-body ARENA picture stands beside the table. It moves its hands when it deals, looks hurt when you win, is pleased when the dealer wins, uses a special move on ALL IN, and falls down on TABLE CLEAR. On your turn in HOLD'EM, it is shown waiting for you. A mascot with no full-body picture shows its face (the same face as Kujira next to the input box). Cut-ins appear at big moments.
- The dealer speaks in Kujira's speech bubble next to the input box: "All in!" on ALL IN, "Still going?!" from 5 DOUBLE UP wins in a row, "You got me!" on TABLE CLEAR, and "Come again!" when your chips run out.
- Winning and losing change only your Cr balance. LV (experience) neither goes up nor down (a GOALS reward still goes into LV, like any other GOALS reward).
- **The most you can bet is the most Cr you ever held.** You can bet up to your highest balance so far (`MOST Cr HELD` in RECORDS → STATS). Choices above it cannot be pressed. The `MAX` choice picks that amount. The highest balance before this record started (2026-12-04) is not known, so it counts from the balance at that time.
- **Up to that amount, you can bet even without enough Cr.** What you do not have becomes a debt, and the balance goes below zero. While it is below zero, the Cr on screen shows like `-94,000 Cr DEBT`. The SHOP still cannot sell when you do not have enough Cr.
- **While in debt, you cannot place a new bet** (BET in DOUBLE UP, SIT DOWN in HOLD'EM, BET in SHIP IT). A game already started can go on (COLLECT or the next DOUBLE UP, the hands of HOLD'EM, the spins and the shop of SHIP IT).
- **When the turn of any session ends successfully (DONE), the debt is paid off.** The balance becomes the Cr that turn had earned so far (its reward). Cr that comes in after that (the SCORE Cr of the result, coins that arrive late, the LOOT of turns you were not watching) is added on top. A stopped or failed turn does not pay off the debt. When it is paid off, a `DEBT CLEARED` banner appears and the dealer says "All paid off! Nice work".
- The server decides the cards and SHIP IT's board (random numbers from `node:crypto`). Cards that are not face up yet are not sent to the page. A SHIP IT spin is decided and saved by the server when you press it, so a reload shows the same board.

**DOUBLE UP**: there are only two buttons, `COLLECT` and `DOUBLE UP`.

1. Choose the BET (the amount to bet). The choices are `10%` `25%` `50%` of the Cr you hold now, and `MAX` (the most Cr you ever held). A share's amount is cut down to its first two digits (10% of 12,345 Cr is 1,200). Each button shows the share and the amount (`10% · 1,200`). A choice below 100 Cr cannot be pressed. While a share is chosen, its amount changes when your Cr go up or down. In the box beside them you can enter any whole number from 100 Cr up to the most Cr you ever held. The last amount you chose (or the share, if you chose one) is kept on that device.
2. Press `DOUBLE UP · 1,000 Cr` to place the BET. The dealer's card and your card are turned over, one each.
3. If your card is higher (A is the highest), the POT doubles. If they are equal, it stays. If yours is lower, you lose it.
4. While you are winning, take the POT with `COLLECT`, or go for double again with `DOUBLE UP`. You can win up to 40 times in a row (doubling is exact for numbers of any size).

The chance to win and the chance to lose are the same. On average, Cr neither goes up nor down.

The more wins in a row, the bigger the effects.

| Wins in a row | Effect |
|---|---|
| 1– | The POT number and the frame colour: blue → green (3–4) → red (5–6) → gold (7–8) → rainbow (9–). The frame shakes and glows with each win. The drum roll before your card is turned gets longer |
| 2– | A big-win effect (Lv = wins in a row − 1, up to Lv5) |
| 4– | The dealer's cut-in |
| 6– | Rainbow effects |

5 wins in a row reach the first step of the "DOUBLE UP" goal in GOALS (then 7, 10 and 15 wins in a row, then every 5 more). Reaching it pays Goal Bounty Cr. `BEST DOUBLE UP` in RECORDS → STATS keeps the longest winning run and its multiplier.

**HOLD'EM**: heads-up Texas Hold'em (no limit) against the dealer.

- Choose the BUY-IN (the chips you start with) and sit down with `SIT DOWN`. The choices are the same as DOUBLE UP's BET (`10%` `25%` `50%` of the Cr you hold now, and `MAX`). In the box beside them you can enter any whole number from 100 Cr up to the most Cr you ever held. The last amount you chose (or the share, if you chose one) is kept on that device.
- A very large BUY-IN (above about 1.1T = 2^40) is played with 2^40 chips. One chip is worth BUY-IN ÷ 2^40 Cr. The screen shows amounts in Cr. This keeps the table's arithmetic (adding and taking chips) in exact whole numbers for any amount.
- About big numbers: Cr in Crunch Code (a JavaScript number) can count up to about 1.8 × 10^308. Whole numbers are exact only up to about 9,007T (2^53); above that there are 15–16 significant digits (at a balance of 122Qa the step is 16 Cr, at 1Qi it is 128 Cr; the Cr from a few taps is rounded away). The screen shows only the top 3 digits, so it looks the same.
- The BUY-IN becomes your chips. The dealer sits down with the same number of chips.
- The blinds are 1/100 and 1/50 of the BUY-IN (10/20 for 1,000; 1,000/2,000 for 100K). The dealer button (`D`) moves every hand.
- Buttons: `FOLD` (give up the hand), `CHECK` / `CALL` (match), `BET` / `RAISE` (raise by the size of the pot; the button shows the amount), `ALL IN` (everything).
- Between hands: `NEXT HAND` or `LEAVE`. `LEAVE` turns the chips in front of you back into Cr.
- When the dealer's chips reach 0: TABLE CLEAR. Your chips go back into Cr. The count is kept as `TABLE CLEAR` in RECORDS → STATS. When your chips reach 0, the game ends.
- The dealer works out how likely it is to win from its two cards and the board cards (it deals the remaining cards at random and tries 300 times), and compares that with the amount needed to call. Sometimes it bluffs.

**SHIP IT**: a slot machine of 3 rows × 5 columns. In sprints up to a release, you earn the PT (points) of each quota. A run takes about 3–5 minutes.

1. Choose the BET (the same choices as DOUBLE UP's BET: `10%` `25%` `50%` `MAX`, or any amount from 100 Cr up to the most Cr you ever held). Press `SHIP IT · 1,000 Cr` to pay the BET and start.
2. Kickoff: pick one of three COMMON patches for free.
3. Press `SPIN` to turn the board. The same symbols in a pattern pay PT. A round is 5 spins, a sprint is 3 rounds.
4. After every round the shop opens. Patches cost TICKETs.
5. At the end of a sprint (the last spin of its third round), PT at or over the quota make a release. The next sprint counts PT from 0. Below the quota, the run ends there.
6. Past the 4th sprint the run is complete with v1.0. `LEAVE` (pressed twice) ends a run early.

When the run ends, the BET comes back by the number of releases.

| Releases | 0 | 1 (v0.1) | 2 (v0.2) | 3 (v0.3) | 4 (v1.0) |
|---|---|---|---|---|---|
| Cr back | 0 | BET × 0.5 | BET × 1 | BET × 2 | BET × 4 |

| Sprint | Quota | Release | BUG chance (per cell) |
|---|---|---|---|
| 1 | 200 PT | v0.1 | 2% |
| 2 | 760 PT | v0.2 | 4% |
| 3 | 2,450 PT | v0.3 | 6% |
| 4 | 5,600 PT | v1.0 | 8% |

- 7 symbols (value): `;` 2, `{}` 2, COFFEE 3, STAR 4, CHIP 5, CROWN 6, ROCKET 10. Each of the 15 cells is drawn on its own.
- Patterns (value): LINE 3 (3 in a row) 10, LINE 4 30, LINE 5 80, COLUMN (3 down) 10, DIAGONAL (3 diagonal) 10, BLOCK (2×2) 25, V 60, Λ (upside-down V) 60, ZIGZAG (5 cells going up and down between two rows) 60, FULL BOARD (all 15 cells the same) 300. In a row, only the longest run counts. Other patterns count on top of each other (a V also pays the two DIAGONALs inside it).
- A pattern's PT = (symbol value + added) × symbol multiplier × pattern value × pattern multiplier × all multiplier. The patterns' list shows this formula with its numbers (e.g. `LINE 3 10 × 1 · STAR 4 × 1 = 40`).
- **BUG**: a bad symbol that sits on a cell. The symbol under it stays visible. A pattern that uses a cell with a BUG pays 0 PT (a red dashed line and `BUG = 0`).
- **Luck (LUCK)**: after a spin, with the chance of your luck %, one cell takes the symbol of a neighbour (the one that adds the most PT). Above 100%, the rest is the chance of a second cell.
- **TICKET**: 2 at the start, 2 at the end of every round, 2 at a release, and 1 for each quarter of the quota a sprint went over (3 at most). Unused ones carry over.
- **Shop**: three patches (COMMON 3, RARE 4, EPIC 6 TICKETs). `REROLL` (1 TICKET) shows three others. Buying a patch you hold raises its level and adds its effect once more. You hold 5 patches at most. To buy a new one with 5 held, pick one to take off (1 TICKET back).
- **The dealer's favourite symbol**: each dealer (the mascot picked in GUILD → CHARACTERS) has one favourite symbol, whose value is +1. くじら's is COFFEE, Elena's is CHIP. A character made in the character studio gets one from its id (always the same symbol). The dealer at the moment you press START sets it, and it stays for that run even if you change the mascot. Before a run, a line `The dealer’s favourite symbol: COFFEE …` shows; during a run, `FAV`, the symbol and `+1` show at the right of the quota line.
- **RELEASE NOTES**: each run that releases v1.0 leaves one note under the numbers in RECORDS → STATS (the newest 10; from the 11th on, the oldest is taken off). A note says: when it ended and how long it took, the favourite symbol, the patches held at the end with their levels, the run's most PT in one spin (BEST SPIN), the bet and the Cr that came back.
- GOALS has "SHIP IT BEST RELEASE", "SHIP IT v1.0 SHIPPED" and "SHIP IT BEST SPIN" (the GOALS table above). Reaching a step pays the Goal Bounty Cr.

| Patch | Effect (per level) | Rarity |
|---|---|---|
| LINTER | Value of `;` and `{}` +1 | COMMON |
| ESPRESSO | COFFEE multiplier +2 | COMMON |
| STARGAZER | STAR multiplier +1 | COMMON |
| TALL MONITOR | COLUMN multiplier +2 | COMMON |
| ITALICS | DIAGONAL multiplier +2 | COMMON |
| RUBBER DUCK | Luck +30% | COMMON |
| DEBUGGER | Every spin, fixes the BUG that stops the most PT | COMMON |
| TEST SUITE | BUG chance −75% | COMMON |
| ULTRAWIDE | LINE 3 multiplier +1, LINE 4 and LINE 5 multipliers +2 | RARE |
| PIXEL ART | BLOCK, V, Λ and ZIGZAG multipliers +3 | RARE |
| PAIR PROGRAMMING | Luck +60% | RARE |
| OVERTIME | Spins per round +1 (from the next round) | RARE |
| CI PIPELINE | At every round's end, every pattern multiplier +0.25 | RARE |
| SCOPE CUT | Takes `{}` off the board (no longer drawn) and luck +30%. Bought once | EPIC |
| GREEN BUILD | All multiplier +1 | EPIC |

Effects:

- Press `SPIN` and the five reels start turning at once; they stop column by column from the left. When the last column finishes a pattern, it turns a little longer (a reach; it never shows for a pattern that does not come).
- A cell changed by luck turns over to its new symbol. DEBUGGER stamps a check on the BUG, and the BUG walks off the board.
- The patterns light up one by one, the smaller first: their cells light up, a line runs through them, their PT floats up.
- A spin worth 15% of the quota or more brings a banner, 35% the dealer's cut-in, 75% a rainbow banner and the table's beams of light. When a cut-in or bigger moment comes again within 6 seconds, the second one shows the banner only (so the effects do not pile up on a phone).
- A release sends a rocket up and shows a `v0.1 RELEASED` banner. Below the quota, the panel shakes in red and the `DEADLINE MISSED` cut-in appears.
- The symbols' colours follow the screen's colour stage (black and white at first, colours as COMBO earns them). With `FX: CALM` or "reduce motion", the turning reels, the bounces, the floating PT and the rocket are left out (the sounds and the lines stay).
- On a phone, the quota shows in two lines over the board, and the patterns in one line under it (the newest). Tap that line to open all the patterns over the board.

## The player's attacks in a RAID

| Action | Attack |
|---|---|
| Click (anywhere on the ARENA) | slams down a giant hammer (a heavy hit; a critical hit is heavier still) |
| Hold | rush: hammers and swords, about 12 a second |
| Typing | throws the letters you type at the boss (kana fly while you use an IME) |
| `Enter` (finishing a line) | LINE BREAKER: a 6-hit beam that matches that line's COMBO |
| Mouse wheel | a barrage of rockets |
| 10 / 25 / 50 / 100 hits in a row | special moves: HAMMER RAIN → THUNDER STORM → METEOR STRIKE → OMNI-STRIKE (again every 100 hits after that) |

The player's attacks can push a boss down to LAST STAND (its shield), but the final blow comes only when the agent has really finished.

`FX: FULL / LITE / CALM` in OPTIONS → VISUAL, and volume, mute and RAID BGM in OPTIONS → SOUND set how much stimulus you get (PARTY RAID and Swarm ARENAs play sound effects only, without a BGM loop).

## Big-win effects

The effect has 5 stages, by the size of the win. A small win is short and quiet; a big win is long and loud, in the order "build-up → impact → payout". The instrument, key, lighting and the way the banner appears change each time, so the same effect does not repeat.

- Within one turn it goes up: JACKPOT! → DOUBLE JACKPOT!! → TRIPLE JACKPOT!!!.
- When a turn ends with large earnings: BIG WIN → MEGA WIN → GRAND JACKPOT. During it, no other effect cuts in.
- With `FX: CALM`, only the sound and the banner remain.
