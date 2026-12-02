// The shared battle on the server: one for every session, so the PC and the phone show the same numbers and a
// reload loses nothing. The arithmetic is web/js/battle-core.js (the pages use the same file); this file adds the
// clock, the saving (DATA_DIR/battle.json), and telling the pages (/api/events: { type: 'battle', battle }).
//
// What counts: every turn the session store runs (a chat session, a skill session, a character's studio action, a
// RAID turn with its members done, its dispatches and verdicts, and the approvals of its workers), from the events
// the turn emits (server/sessions.js onEvent → event). The Swarm runs its own agents outside the sessions and does
// not count. The pages send only what happens on them: taps and loot on the arena (input).
//
// Telling the pages: at most every 0.15 s while hits come in; at once when the colour stage, the state, the held
// numbers or a lane changes, a combo breaks, or a BOSS DEFEAT BONUS happens. A battle event is a few hundred bytes.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as core from '../web/js/battle-core.js';
import { estimateTokens } from './tokens.js';

const TICK_MS = 250;
const PUBLISH_MS = 150;
const SAVE_MS = 2000;
const END_TELL_AFTER = 1; // seconds of AFTER before BATTLE END is told (a queued turn often starts at once)
const TAP_BUDGET = 30; // taps per second from all pages together

export class Battle {
  // file: where it is saved. tell(ev): to every page. runs(): [{ sid, blocked, quiet, pending }] of the running turns
  constructor({ file, tell = () => {}, runs = () => [] } = {}) {
    this.file = file;
    this.tell = tell;
    this.runs = runs;
    this.B = core.createBattle();
    this.clock = performance.now();
    this.seq = 0;
    this.lastPublish = 0;
    this.publishTimer = null;
    this.saveTimer = null;
    this.timer = null;
    this.restore = null; // the BOSS DEFEAT BONUS told with the next battle event
    this.ended = null; // BATTLE END told with the next battle event
    this.tapBudget = { at: 0, left: TAP_BUDGET };
    this.onRestore = null; // (restore) → Cr paid for it (index.js: Boss Bounty)
    this.onMetrics = null; // (this battle's records) → the GOALS (index.js: server/progress.js goalsCheck)
    this.load();
  }

  // the clock moves on to now (every change first catches up, so times stay exact). keep: an id being answered
  advance(keep = null) {
    const t = performance.now();
    const dt = Math.max(0, (t - this.clock) / 1000);
    this.clock = t;
    return core.tick(this.B, dt, this.runs(), { keep: keep ? [keep] : [] });
  }

  // ── what happens ─────────────────────────────────────────────────────────
  // a turn started (server/sessions.js startTurn / startStudioTurn). Returns its lane: the POWER and MULT the arena uses
  laneStart(sid, run) {
    this.advance();
    const info = (run.display && run.display.info) || {};
    const lane = core.laneStart(this.B, sid, { turnId: run.turnId, power: info.power, mult: info.mult, stage: info.stage, queued: run.origin === 'queue' });
    this.running();
    this.publish(true);
    return { power: lane.power, mult: lane.mult, resumed: lane.resumed };
  }

  // a turn ended: what its SCORE needs (battle-core laneEnd)
  laneEnd(sid, outcome) {
    this.advance();
    const out = core.laneEnd(this.B, sid, outcome);
    this.publish(true);
    return out;
  }

  // a session event (server/sessions.js onEvent, after its own bookkeeping). stopped: the turn was stopped (STOP
  // closes its waiting approvals as denied: that is no answer, and no hit)
  event(sid, ev, { stopped = false } = {}) {
    if (!ev || !ev.type || stopped) return;
    const t = ev.type;
    if (t === 'text.delta' || t === 'thinking.delta') {
      if (this.B.state !== 'live') return;
      this.advance();
      core.write(this.B, estimateTokens(ev.text), t === 'thinking.delta', sid);
      this.publish(false);
      return;
    }
    // an answer to what a session waited for: the held numbers may come back (BOSS DEFEAT BONUS)
    if (t === 'approval.resolved' || t === 'orch.party.resolved' || t === 'rules.review.resolved') {
      const id = t === 'approval.resolved' ? ev.id : ev.gateId;
      this.advance(id);
      const decision = t === 'approval.resolved' ? (ev.decision === 'deny' ? 'deny' : 'allow') : 'allow';
      const r = core.answered(this.B, { id, sid, decision, weight: core.eventWeight(ev) });
      if (r) {
        // Boss Bounty (server/progress.js): Cr for every colour stage that came back; the page flies the coins
        let cr = 0;
        try {
          cr = this.onRestore ? this.onRestore(r) || 0 : 0;
        } catch (err) {
          console.warn(`  ! progress: ${err && err.message}`);
        }
        this.restore = { ...r, cr, id: ++this.seq };
      }
      this.publish(true);
      return;
    }
    const w = core.eventWeight(ev);
    if (!w || this.B.state !== 'live') return;
    this.advance();
    const before = core.stageOf(this.B);
    core.hit(this.B, w, sid);
    this.publish(core.stageOf(this.B) !== before);
  }

  // taps and loot from a page's arena: { taps, crits, loot }. Only while a turn runs somewhere
  input({ taps = 0, crits = 0, loot = 0 } = {}) {
    this.advance();
    if (this.B.state !== 'live') return { ok: true, counted: 0 };
    const now = Date.now();
    if (now - this.tapBudget.at >= 1000) this.tapBudget = { at: now, left: TAP_BUDGET };
    const n = Math.min(taps, this.tapBudget.left);
    this.tapBudget.left -= n;
    const before = core.stageOf(this.B);
    for (let i = 0; i < n; i++) core.tap(this.B, i < crits);
    for (let i = 0; i < loot; i++) core.hit(this.B, core.HIT.loot, 'you');
    this.publish(core.stageOf(this.B) !== before);
    return { ok: true, counted: n + loot };
  }

  // ── the clock: only while a battle is on ────────────────────────────────
  running() {
    if (this.timer || this.B.state === 'idle') return;
    this.timer = setInterval(() => this.onTick(), TICK_MS);
    if (this.timer.unref) this.timer.unref();
  }

  onTick() {
    const was = { state: this.B.state, held: !!this.B.held, mult: this.B.battle };
    const changed = this.advance();
    const B = this.B;
    // BATTLE END: told once, a moment after every session stopped (a queued turn usually starts at once)
    if (B.state === 'after' && !B.announced && B.now - B.endedAt >= END_TELL_AFTER) {
      B.announced = true;
      this.ended = { peak: core.view(B).peak, maxCombo: B.maxCombo, turns: B.turns, sessions: B.sessions.length, ms: Math.round((B.endedAt - B.startedAt) * 1000) };
    }
    const urgent = was.state !== B.state || was.held !== !!B.held || !!this.ended;
    if (changed || urgent || Math.abs(was.mult - B.battle) >= 0.005) this.publish(urgent);
    this.goals(); // the time-long goals (RAINBOW MAX held, a long battle) grow with the clock
    if (B.state === 'idle') {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ── telling the pages ───────────────────────────────────────────────────
  view() {
    const B = this.B;
    const v = core.view(B);
    const wall = Date.now();
    const ago = (sec) => Math.round(wall - (B.now - sec) * 1000);
    v.startedAt = B.state === 'idle' ? null : ago(B.startedAt);
    v.endedAt = B.state === 'after' && B.endedAt != null ? ago(B.endedAt) : null;
    v.seq = this.seq;
    return v;
  }

  // the view for one page (the first one it gets: no hits, no BONUS, no END to replay)
  snapshot() {
    return { ...this.view(), hitsBy: {}, upBy: null };
  }

  publish(urgent = false) {
    this.save();
    const now = Date.now();
    if (!urgent && now - this.lastPublish < PUBLISH_MS) {
      if (!this.publishTimer) this.publishTimer = setTimeout(() => this.flush(), PUBLISH_MS - (now - this.lastPublish));
      return;
    }
    this.flush();
  }

  // this battle's records go to the GOALS (server/progress.js)
  goals() {
    if (!this.onMetrics || this.B.state === 'idle') return;
    try {
      this.onMetrics(core.metrics(this.B));
    } catch (err) {
      console.warn(`  ! goals: ${err && err.message}`);
    }
  }

  flush() {
    this.goals();
    clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.lastPublish = Date.now();
    this.seq++;
    const B = this.B;
    const v = this.view();
    v.hitsBy = B.hits;
    v.upBy = B.up ? B.up.by : null;
    if (B.broke) v.broke = B.broke;
    if (this.restore) v.restore = this.restore;
    if (this.ended) v.ended = this.ended;
    B.hits = {};
    B.up = null;
    B.broke = null;
    this.restore = null;
    this.ended = null;
    this.tell({ type: 'battle', battle: v });
  }

  // ── saving ──────────────────────────────────────────────────────────────
  save() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.write();
    }, SAVE_MS);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  write() {
    if (!this.file) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const B = this.B;
    const data = { v: 1, savedAt: Date.now(), B: { ...B, lanes: {}, hits: {}, up: null, broke: null } };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! could not save the battle: ${err.message}`);
    }
  }

  // After a restart no turn runs (they end with the server): a battle that was on is cooling, from the moment the
  // server stopped. The time it was down is cooled at once
  load() {
    if (!this.file) return;
    let d = null;
    try {
      d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    if (!d || d.v !== 1 || !d.B || typeof d.B !== 'object') return;
    const B = Object.assign(core.createBattle(), d.B, { lanes: {}, hits: {}, up: null, broke: null, held: null });
    if (!Number.isFinite(B.battle) || B.battle < 1) B.battle = 1;
    if (B.state === 'live') {
      B.state = 'after';
      B.endedAt = B.now;
      B.cooled = 0;
      B.announced = true;
    }
    this.B = B;
    const down = Math.max(0, (Date.now() - (Number(d.savedAt) || Date.now())) / 1000);
    core.tick(B, down, []);
    this.running();
  }
}
