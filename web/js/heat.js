// The turn's score in three stages that multiply, and the screen's colour stage that follows it.
//   1 INPUT   what you typed: POWER × MULT (composer.js). SEND carries it into the battle, it is not lost.
//   2 BATTLE  what happens in the arena while the AI works grows a BATTLE multiplier: tool hits, PARRY on a
//             BOSS, a RAID member cleared, the reply being written, your taps on the arena. Hits close
//             together build a battle combo that makes each one count more; a quiet spell lets it sag.
//             Time spent waiting for the AI (no event for a few seconds) does not count: the clock stops.
//   3 RESULT  SCORE = POWER × MULT × BATTLE × RANK (S ×3, A ×2, B ×1.5, C ×1) × STREAK (clears in a row:
//             ×1, ×1.1, ×1.2 … up to ×3; economy.js keeps the count)
// The colour stage (style.css :root[data-tier], 0 black and white … 6 rainbow max) is never thrown away on SEND:
// the battle starts at the stage your typing reached and climbs one stage each time BATTLE doubles. The
// result holds the peak for a moment, then the screen cools a stage at a time; typing warms it again.
// A long STREAK sets a floor the screen never cools below (5 in a row: 4 COLOR, 10: 16 COLOR, 20: 256 COLOR).
// A prompt sent while the AI works (queued for the next turn, or told to this turn) never touches the battle: the
// queued turn goes on from where the last battle stopped (resume), not from the typing's POWER and MULT. Its
// SCORE counts only the BATTLE it gained in its own turn (the last turn's SCORE already paid for the rest), so a
// row of queued turns does not pay the same POWER × MULT × BATTLE again and again.
import { t } from './i18n.js';

export const RANK_MULT = { S: 3, A: 2, B: 1.5, C: 1 };
const MAX_STAGE = 6;
const COMBO_WINDOW = 6; // seconds between hits that still count as one battle combo
const QUIET = 10; // seconds without a hit before BATTLE starts to sag (never below 1, never below the start stage)
const HOLD = 3.2; // seconds the result keeps its peak colour
const COOL = 2.2; // seconds per stage while cooling

export class Heat {
  // onStageUp(stage, from): the battle (or the result) raised the screen a stage
  constructor({ root, stageLabel = null, onStageUp = () => {} } = {}) {
    this.root = root;
    this.stageLabel = stageLabel;
    this.onStageUp = onStageUp;
    this.typed = 0; // the composer's own stage while you type
    this.run = null; // the turn in progress (after SEND)
    this.last = null; // the run that ended last (finish / cancel): a queued turn goes on from it (resume)
    this.glow = null; // after the result: { stage, at }
    this.now = 0;
    this.shown = -1;
    this.floor = 0; // the STREAK floor (setFloor)
  }

  // the lowest stage the screen keeps while the streak lasts
  setFloor(stage) {
    this.floor = Math.max(0, Math.min(MAX_STAGE, stage | 0));
    this.apply();
  }

  // the composer's stage as you type (combo / chain tiers)
  typing(stage) {
    this.typed = stage;
    this.apply();
  }

  // SEND: the input's score and the stage it reached go into the battle
  start({ power = 0, mult = 1, stage = 0 } = {}) {
    this.run = { power: Math.max(1, Math.round(power)), mult: Math.max(1, mult), start: Math.max(stage, this.glowStage(), this.floor), battle: 1, combo: 0, lastHit: -99, writeAcc: 0 };
    this.glow = null;
    this.apply();
  }

  // a turn started from a queued prompt: the battle goes on from the run that ended last (its POWER, MULT, BATTLE,
  // battle combo and colour stage), not from what is typed now. With no run to go on from (the page was opened
  // after it ended), it starts from `fallback` as SEND would, or keeps the run it has (fallback null).
  resume(fallback = null) {
    const L = this.last;
    if (!L) {
      if (!this.run && fallback) this.start(fallback);
      return;
    }
    // a battle combo still alive when the last turn ended goes on (its clock starts again now).
    // resumed + gained: the SCORE of this turn counts only the BATTLE added from here (finish)
    const alive = L.endedCombo > 0;
    this.run = { ...L, start: Math.max(L.start, this.floor), combo: alive ? L.endedCombo : 0, lastHit: alive ? this.now : -99, writeAcc: 0, taps: 0, waited: 0, resumed: true, gained: 0 };
    delete this.run.endedCombo;
    this.glow = null;
    this.shown = -1; // the stage it goes on at is not a climb: no COLOR UP for it (apply)
    this.apply();
  }

  // something went well in the arena; weight ≈ how much (a tool call 0.06 … a PARRY or a RAID member 0.4).
  // Tuned so a plain turn earns about one stage, an eventful one (a RAID, BOSSes) two or three, and the top
  // (rainbow) takes good typing as well as a big battle.
  hit(weight) {
    const R = this.run;
    if (!R || !(weight > 0)) return;
    R.combo = this.now - R.lastHit <= COMBO_WINDOW ? R.combo + 1 : 1;
    R.lastHit = this.now;
    this.gain(R, weight * Math.min(1.5, 1 + R.combo / 40));
    this.apply();
  }

  // BATTLE grows; a resumed run also counts what it gained in this turn (its SCORE)
  gain(R, add) {
    R.battle += add;
    R.gained = (R.gained || 0) + add;
  }

  // your taps on the arena: each one counts a little less than the one before in this turn, and taps keep a
  // battle combo alive without building it (so tapping helps, but cannot carry the screen to the top alone)
  tap(crit = false) {
    const R = this.run;
    if (!R) return;
    R.taps = (R.taps || 0) + 1;
    if (this.now - R.lastHit <= COMBO_WINDOW) R.lastHit = this.now;
    this.gain(R, (crit ? 0.07 : 0.02) / (1 + R.taps / 40));
    this.apply();
  }

  // the reply being written counts too, a little at a time (tokens)
  write(tokens, thinking = false) {
    const R = this.run;
    if (!R) return;
    R.writeAcc += tokens * (thinking ? 0.5 : 1);
    while (R.writeAcc >= 400) {
      R.writeAcc -= 400;
      this.hit(0.04);
    }
  }

  // the turn went away without a result (send failed, you switched sessions): cool down from here
  cancel() {
    if (!this.run) return;
    this.glow = { stage: this.runStage(), at: this.now - HOLD };
    this.last = { ...this.run, endedCombo: this.combo };
    this.run = null;
    this.apply();
  }

  // the stage the battle has reached (never below where the typing left it)
  runStage() {
    const R = this.run;
    if (!R) return 0;
    return Math.min(MAX_STAGE, R.start + Math.floor(Math.log2(Math.max(1, R.battle))));
  }

  glowStage() {
    const G = this.glow;
    if (!G) return 0;
    const age = this.now - G.at;
    if (age < HOLD) return G.stage;
    return Math.max(0, G.stage - Math.floor((age - HOLD) / COOL) - 1);
  }

  get battle() {
    return this.run ? this.run.battle : 1;
  }

  get combo() {
    return this.run && this.now - this.run.lastHit <= COMBO_WINDOW ? this.run.combo : 0;
  }

  // the turn ended: the score, multiplied out, and the peak colour held for a moment. A resumed run (a queued
  // turn) scores only the BATTLE it gained in this turn (resumed: true; shown as "+0.84"): the BATTLE it started
  // with was in the last turn's SCORE already
  finish({ rank = 'C', ok = true, streak = 0, streakMult = 1 } = {}) {
    const R = this.run;
    if (!R) return null;
    this.last = { ...R, endedCombo: this.combo };
    this.run = null;
    const rankMult = ok ? RANK_MULT[rank] || 1 : 1;
    const resumed = !!R.resumed;
    const battle = Math.round((resumed ? R.gained || 0 : R.battle) * 100) / 100;
    const mult = Math.round(R.mult * 100) / 100;
    const sm = ok ? Math.max(1, streakMult) : 1;
    const score = ok ? Math.round(R.power * mult * battle * rankMult * sm) : 0;
    const peak = Math.min(MAX_STAGE, R.start + Math.floor(Math.log2(Math.max(1, R.battle))) + (ok && rank === 'S' ? 1 : 0));
    this.glow = { stage: ok ? peak : Math.min(peak, 1), at: this.now };
    this.apply();
    return { power: R.power, mult, battle, resumed, rank, rankMult, streak: ok ? streak : 0, streakMult: sm, score };
  }

  // call every frame: quiet spells let BATTLE sag, the afterglow cools.
  // waiting = the AI is quiet (no event for a few seconds: a long think, a long command). While it waits,
  // the battle clock stops: the COMBO does not run out and BATTLE does not sag (main.js decides when).
  tick(dt, { waiting = false } = {}) {
    this.now += dt;
    const R = this.run;
    if (R && waiting) {
      R.lastHit += dt;
      R.waited = (R.waited || 0) + dt;
    }
    if (R && R.battle > 1 && this.now - R.lastHit > QUIET) R.battle = Math.max(1, R.battle * (1 - 0.035 * dt));
    if (this.glow && this.glowStage() === 0 && this.now - this.glow.at > HOLD) this.glow = null;
    this.apply();
  }

  // 0..1 for the CSS --heat glow, so the battle warms the screen the way typing does
  heat() {
    const s = Math.max(this.runStage(), this.glowStage(), this.floor);
    return s / MAX_STAGE;
  }

  stage() {
    return Math.max(this.typed, this.runStage(), this.glowStage(), this.floor);
  }

  apply() {
    const s = this.stage();
    if (s === this.shown) return;
    const from = this.shown;
    this.shown = s;
    const root = this.root;
    root.dataset.tier = String(s);
    root.style.setProperty('--tier-color', s > 0 ? 'var(--acc)' : 'var(--line)');
    document.body.classList.toggle('tier-rainbow', s >= 5);
    if (this.stageLabel) this.stageLabel.textContent = t(`main.stage.${s}`);
    // only the battle's own climbs are announced (typing has its own tier-up banners)
    if (from >= 0 && s > from && s > this.typed && (this.run || this.glow)) this.onStageUp(s, from);
  }
}
