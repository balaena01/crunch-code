// The screen's colour stage and the battle numbers the HUD shows. The battle itself is shared by every session and
// kept by the server (server/battle.js, arithmetic in battle-core.js): this page only shows it. Switching sessions
// changes nothing here; the PC and the phone show the same numbers.
//   1 INPUT   what you typed: POWER × MULT (composer.js). SEND carries it to the server with the colour stage the
//             typing reached (display.info.stage): the battle starts at that stage or keeps a higher one.
//   2 BATTLE  every session's work grows one multiplier (×1.00 on the HUD): tool hits, PARRY on a BOSS, a RAID member
//             cleared, the reply being written, your taps on the arena. Hits close together build the combo (the
//             big BATTLE number). While some AI works quietly the clock stops; while every running session waits for
//             you it runs, and the multiplier sags. Answering brings it back (BOSS DEFEAT BONUS).
//   3 RESULT  a turn's SCORE = POWER × MULT × the multiplier at its end × RANK (S ×3, A ×2, B ×1.5, C ×1) × STREAK.
//             A queued turn counts only the multiplier it added (battle-core.js scoreOf).
// The colour stage (style.css :root[data-tier], 0 black and white … 6 rainbow max) on the screen is the highest of:
// the typing's own stage while you type, the battle's stage, the STREAK floor (5 in a row: 4 COLOR, 10: 16 COLOR,
// 20: 256 COLOR), and an S rank's one stage more for a moment. Past RAINBOW MAX the battle's stage goes on: the
// label says "RAINBOW MAX +2". When every session has stopped the battle holds, then cools a stage at a time.
// What the screen shows of the stage can be fixed or kept from RAINBOW MAX (OPTIONS → VISUAL, look.js): data-tier
// follows that, the COMBO box's label and everything else the stage itself.
import { t } from './i18n.js';
import * as core from './battle-core.js';
import { lookStage } from './look.js';

export const RANK_MULT = core.RANK_MULT;
const MAX_STAGE = core.MAX_COLOR;

export class Heat {
  // onStageUp(stage, from, by): the battle raised its colour stage (stage may be past 6: "+N"). by: the session whose
  // hit did it ('you': a tap), from the server's battle event
  constructor({ root, stageLabel = null, onStageUp = () => {} } = {}) {
    this.root = root;
    this.stageLabel = stageLabel;
    this.onStageUp = onStageUp;
    this.typed = 0; // the composer's own stage while you type
    this.floor = 0; // the STREAK floor (setFloor)
    this.view = null; // the shared battle (server/battle.js view)
    this.flash = null; // an S rank: { stage, until }
    this.anim = null; // the BOSS DEFEAT BONUS count-up: { r, t0, dur, steps }
    this.local = null; // REPLAY: a battle kept on this page only
    this.now = 0;
    this.shown = -1;
    this.shownLook = -1; // the stage the screen shows (data-tier: look.js)
    this.shownLabel = '';
    this.total = 0; // the battle's own stage last seen (no top)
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

  // the server's battle event (or REPLAY's own battle)
  setBattle(v, by = null) {
    const first = !this.view;
    this.view = v || null;
    if (first) this.total = this.numbers().stage; // a page that just opened: where the battle is now is no climb
    this.apply(by);
  }

  // the HUD shows the battle: a turn runs somewhere, or the battle still holds / cools after the last one
  get on() {
    return !!this.view && this.view.state !== 'idle';
  }

  get live() {
    return !!this.view && this.view.state === 'live';
  }

  // the numbers on the HUD now (during a BOSS DEFEAT BONUS: the count-up)
  numbers() {
    if (this.anim) return core.restoreAt(this.anim.r, this.animP());
    const v = this.view;
    return v ? { mult: v.mult, combo: v.combo, stage: v.stage, color: v.color, over: v.over, power: v.power } : { mult: 1, combo: 0, stage: 0, color: 0, over: 0, power: 0 };
  }

  get battle() {
    return this.numbers().mult;
  }

  get combo() {
    return this.numbers().combo;
  }

  get power() {
    return this.numbers().power;
  }

  // what answering the waiting BOSS brings back (the server keeps it while every session waits for you), once the
  // multiplier or the colour stage has dropped below it; else null
  get held() {
    const v = this.view;
    if (!v || !v.held) return null;
    const lost = v.held.mult > v.mult * 1.01 || v.held.stage > v.stage;
    return lost ? v.held : null;
  }

  // the turn's result on this page: an S rank lifts the screen one stage for a moment
  result({ rank = 'C', ok = true } = {}) {
    if (ok && rank === 'S') this.flash = { stage: Math.min(MAX_STAGE, core.colorOf(this.numbers().stage) + 1), until: this.now + core.HOLD };
    this.apply();
  }

  // BOSS DEFEAT BONUS on this page: the HUD counts from r.from up to r.to after `delay` seconds. → its duration
  playRestore(r, delay = 0) {
    const dur = core.restoreDuration(r);
    this.anim = { r, t0: this.now + delay, dur };
    this.apply();
    return dur;
  }

  animP() {
    const A = this.anim;
    return A ? Math.max(0, Math.min(1, (this.now - A.t0) / A.dur)) : 1;
  }

  // ── REPLAY (web/dev/replay.json): no server turn, so a battle on this page ──
  localStart({ power = 0, mult = 1, stage = 0 } = {}) {
    if (!this.local) this.local = core.createBattle();
    core.laneStart(this.local, 'replay', { power, mult, stage });
    this.syncLocal();
  }

  localEvent(ev) {
    const L = this.local;
    if (!L) return;
    if (ev.type === 'text.delta' || ev.type === 'thinking.delta') core.write(L, Math.ceil(String(ev.text || '').length / 4), ev.type === 'thinking.delta', 'replay');
    else core.hit(L, core.eventWeight(ev), 'replay');
    this.syncLocal();
  }

  localTap(crit) {
    if (!this.local) return;
    core.tap(this.local, crit);
    this.syncLocal();
  }

  localEnd(outcome = 'ok') {
    if (!this.local) return null;
    const out = core.laneEnd(this.local, 'replay', outcome);
    this.syncLocal();
    return out;
  }

  syncLocal() {
    const L = this.local;
    const by = L.up ? L.up.by : null;
    L.up = null;
    this.setBattle(core.view(L), by);
  }

  // call every frame: the S rank's moment, the count-up, REPLAY's clock
  tick(dt, { quiet = 0 } = {}) {
    this.now += dt;
    if (this.flash && this.now >= this.flash.until) this.flash = null;
    if (this.anim && this.now - this.anim.t0 >= this.anim.dur) this.anim = null;
    if (this.local) {
      const L = this.local;
      if (core.tick(L, dt, L.state === 'live' ? [{ sid: 'replay', blocked: false, quiet, pending: [] }] : [])) this.syncLocal();
    }
    this.apply();
  }

  // 0..1 for the CSS --heat glow, so the battle warms the screen the way typing does
  heat() {
    const s = Math.max(this.numbers().color, this.flash ? this.flash.stage : 0, this.floor);
    return s / MAX_STAGE;
  }

  stage(n = this.numbers()) {
    return Math.max(this.typed, n.color, this.flash ? this.flash.stage : 0, this.floor);
  }

  // the battle's stage past RAINBOW MAX ("+2"), when that is what the screen shows
  over(n = this.numbers()) {
    return this.stage(n) >= MAX_STAGE ? n.over : 0;
  }

  // OPTIONS → VISUAL changed how the stage looks: the screen again, now
  relook() {
    this.shownLook = -1;
    this.apply();
  }

  // called on every change and every frame: it touches the page only when the stage or its "+N" changed
  apply(by = null) {
    const n = this.numbers();
    const s = this.stage(n);
    const over = this.over(n);
    const total = n.stage;
    const climbed = total > this.total;
    const from = this.total;
    this.total = total;
    const before = this.shown;
    this.shown = s;
    // the screen: how this stage looks (look.js), written only when that changed
    const v = lookStage(s);
    if (v !== this.shownLook) {
      this.shownLook = v;
      const root = this.root;
      root.dataset.tier = String(v);
      root.style.setProperty('--tier-color', v > 0 ? 'var(--acc)' : 'var(--line)');
      document.body.classList.toggle('tier-rainbow', v >= 5);
    }
    const key = `${s}+${over}`;
    if (key !== this.shownLabel) {
      this.shownLabel = key;
      if (this.stageLabel) this.stageLabel.textContent = t(`main.stage.${s}`) + (over ? ` +${over}` : '');
    }
    // only the battle's own climbs are announced (typing has its own tier-up banners), never the count-up of a BOSS
    // DEFEAT BONUS (those stages were reached before), and only when the screen shows it (a higher stage or "+N")
    if (climbed && before >= 0 && this.live && !this.anim && (s > before || over > 0) && total > this.typed) this.onStageUp(total, from, by);
  }
}
