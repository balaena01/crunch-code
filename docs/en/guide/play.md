[日本語](../../guide/play.md)

# How to play, and instructions while the AI works

What typing, sending and the keys do (COMBO, the multiplier, POWER), and how to send instructions while the AI works (QUEUE and TELL NOW). Contents: [README.md](README.md).

## How to play

| Action | Effect |
|---|---|
| Type a character | **COMBO +1** (+5 on a critical). Sparks fly from the caret. The key sound gets higher the more you type, and chords stack as the combo grows. Backspace lowers it |
| `Enter` | Commits the line: **gain = COMBO × multiplier**. Then **multiplier += COMBO × rate**, and the next line is counted with this multiplier |
| Stop typing | After the chain window, the multiplier slowly goes back to x1 (the COMBO stays, so time spent thinking is not punished) |
| Paste | PASTE BOMB (a bonus of √characters × 2) |
| `Ctrl`+`Enter` | Send. The draft's total score becomes the drill's **POWER** as it is |
| `Ctrl`+`Enter` / `Ctrl`+`Shift`+`Enter` while the AI works | Queues the instruction for the next turn / tells it to the current turn ([Sending instructions while the AI works](#sending-instructions-while-the-ai-works)) |
| Click the ARENA while the AI works | Earn Cr in a mini-game for each phase. The line under the ARENA says what happens ([ARENA taps](game.md#arena-taps-clicks)) |
| `Esc` | Close the current panel or go back. The turn keeps running. |
| `Ctrl` + `Shift` + `.` | Stop the current turn. On Mac, you can use `⌘` instead of `Ctrl`. |

IME (Japanese input) works: key presses during conversion count as typing, and the Enter that confirms a conversion does not commit the line.

## Sending instructions while the AI works

You can write and send in the input box while the AI works. There are two ways to send.

| Button | Key | Where it goes |
|---|---|---|
| **QUEUE** (SEND while the AI works) | `Ctrl`+`Enter` | Sent as the next turn, after the current turn ends |
| **TELL NOW** | `Ctrl`+`Shift`+`Enter` | Added to the current turn's AI. The AI reads it from its next step |
| **ASK** (during a RAID) | `Ctrl`+`Shift`+`Enter` | Asks the session's AI (the desk). The PARTY does not stop |

- **Typing does not change the HUD**: what you type while the AI works is only a draft. COMBO, the multiplier, POWER and the colour stage of the screen stay as the battle has them. No key sounds, no sparks and no paste bonus either. When the turn ends, the input COMBO counts again from 0, even if a draft is left.

**QUEUE**

- While the AI works, the SEND button becomes QUEUE. Press it and the instruction is kept in the queue, and the input box is cleared. Attached files and pictures are kept with it.
- When the current turn ends, whether it worked or failed, the first instruction is sent as the next turn. One per turn, from the top.
- Nothing is sent while a BOSS waits for approval. Answer the BOSS; it is sent after the turn ends.
- If a turn started from the queue fails with no text and no tool call (the network went down, a key stopped working and so on), the queue stops sending by itself. The other instructions stay, and the list and the LOG show the reason. When you send a turn or press SEND NOW, it sends by itself again.
- After STOP, nothing is sent; the instructions stay in the queue. After a server restart, nothing is sent by itself either.
- After STOP the queue stays, and it is sent when the next turn ends. CANCEL removes what you do not want to send.
- The queue holds **up to three**. A fourth is refused with the reason; the text and the attachments stay in the input box.
- Queued instructions show above the input box, one per line, as "⏭ QUEUED 2/3". When a TELL NOW that was not read comes back and makes four or more, every line still shows ("⏭ QUEUED 4/3"). The buttons on each line:
  - "EDIT": edit the text in place. "SAVE" (`Ctrl`+`Enter`) keeps it. "BACK" (`Esc`) goes back without the change. Only the text can be edited; the attachments stay as they are. `Esc` while editing does not stop the turn.
  - "CANCEL": removes that instruction.
  - "TELL NOW": shows only while a turn runs and its AI can take a message in the middle of a turn (the same rule as TELL NOW at the input box; the table below). Press it and the instruction leaves the queue and goes to the current turn's AI. As with TELL NOW at the input box, the LOG shows "↪ Told this turn: …". Attachments go with it.
    - During a PARTY (RAID) turn it is "ASK", and during a Swarm it is "TO BOARD". Both pass text only, so an instruction with attachments is not passed: it stays in the queue, with the reason.
    - If the turn had ended when you pressed it, or the current turn could not take a message in the middle, it also stays in the queue, with the reason.
    - If the turn ends before the AI reads it, it goes back to the top of the queue, as with TELL NOW at the input box.
  - "SEND NOW": shows only while no turn runs (after STOP, while the queue is not sending by itself, and so on). It sends that instruction at once.
- The queue is kept on the server. Reload the page or open it on another device, and the same list shows.
- When it cannot be sent (the working folder is not found, the model has no key and so on), the instruction goes back to the top. The reason shows under the list and in the LOG.
- If the turn has just ended when you press it, it is sent as a new turn.

**TELL NOW**

- The button shows only while the AI works and the session's AI can take a message in the middle of a turn (in a RAID turn it is "ASK"; see below).
- An instruction already in the queue can still go to the current turn with TELL NOW on its line ("The buttons on each line" above).
- The LOG shows "↪ Told this turn: …". When it reaches the AI, that line gets "the AI read it".
- If the turn ends before the AI reads it, the instruction goes to the top of the queue (that line in the LOG says "the turn ended before the AI read it, so it was queued for the next turn"). It goes there even past the limit of three. After that it works like QUEUE.

| AI | TELL NOW | When the AI reads it |
|---|---|---|
| Own loop (API models) | Yes | At the start of the next step. If it arrives while the AI writes its answer, one step is added to read it (within the maximum steps) |
| Claude Code | Yes | With the next tool result, in the same turn. If Claude Code had already finished its answer, it goes on to answer the instruction (one more step) |
| Codex | Yes | The next time Codex asks the model |
| Antigravity (trial) | Yes | Sends a second `session/prompt` into the running turn; read before its next model call |
| Mock | Yes | At the start of step 2 or 3. If it arrives after the answer, a step is added to read it |
| Grok Build, Gemini CLI, other trial AIs (ACP) | No | The button does not show; it goes to the next turn (in Grok Build 1.0.100, `grok agent stdio` itself keeps a message that arrives during a turn for its next turn. Only Grok's own backend service can add one in the middle) |

- During a PARTY (RAID) turn, the button in the same place is "ASK" (and so is `Ctrl`+`Shift`+`Enter`). The session's AI (the desk) answers from the PARTY's current state. The PARTY does not stop ([The desk](party.md#the-desk-ask-the-sessions-ai-during-a-raid)).
- With an AI that cannot take it, `Ctrl`+`Shift`+`Enter` queues the instruction, as QUEUE does. It says "The current turn cannot take a message in its middle, so it was queued for the next turn".
- In a character session you cannot send instructions while the AI works (both QUEUE and TELL NOW are refused, with the reason).

**The game side**

- An instruction sent while the AI works (QUEUE or TELL NOW) does not become the drill's POWER, and does not use the input combo.
- A turn that starts from the queue takes over the POWER and MULT of the session's previous turn. The battle (the multiplier, BATTLE, the colour stage) is one for all sessions, so it goes on as it is. A new COLOR UP shows only when the stage rises from there.
- The SCORE at the end of that turn (and the Cr it brings) counts only the multiplier gained during that turn. RESULT and the LOG show it with a "+", like "× +0.84". The part it continued from was already counted in the previous turn's SCORE, so it is not counted twice.
- The YOU line in the LOG shows "⏭ started from the queue" instead of the typing score.
