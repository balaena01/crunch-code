// Cr, levels, the SHOP, STREAK, STATS and the TOOL DEX, kept by the server (DATA_DIR/progress.json) so the PC and
// the phone show the same. The arithmetic is web/js/progress-core.js (the pages use the same file).
//
// How a page changes it, without two pages ever undoing each other:
//   ops   POST /api/progress/ops { device, ops: [{ n, kind: 'earn' | 'stat', … }] }. A page sends only how much was
//         added, never "the balance is now X", so two pages adding at once simply add up. n counts up per device;
//         the server keeps the last n it took from each device (devices), so a batch sent again (a lost answer, a
//         restart in between) is never counted twice. The answer comes after the record is on disk.
//   buy   POST /api/progress/buy { device, n, id, from }: from = the level the page showed. It buys only when the
//         level is still that and the Cr is there (else 409 changed / cr / max); the same n again gets the first
//         answer again (n counts the device's purchases, apart from the ops' n). Two pages pressing at once: the
//         first one buys, the second gets 409 changed.
//   import  POST /api/progress/import { device, save }: an old browser save (choice A, progress-core importSave)
// The same turn watched on two pages: both arenas turn the same AI events into the same coins. Only the page that
// joined the turn's stream first (its owner, server/sessions.js stream) has its automatic Cr (auto: true) counted;
// what you do yourself (taps, typing; auto: false) counts from every page.
// What the server pays itself, once per turn: a watched turn's result (rank, STREAK, SCORE and its Cr), asked for by
// the page that showed it (result) or worked out alone RESULT_WAIT_MS after the end; a turn nobody watched pays its
// loot when its session is opened (collect). Boss Bounty pays at a BOSS DEFEAT BONUS.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as P from '../web/js/progress-core.js';
import { scoreOf, GOALS, goalOf, goalStepOf, goalThreshold } from '../web/js/battle-core.js';

const PUBLISH_MS = 200;
const SAVE_MS = 400; // the server's own changes (cards, results); a page's ops are written before the answer
// a watched turn's result nobody asked for is worked out alone after this long (tests can move it:
// CRUNCH_TEST_HOOKS=1 and CRUNCH_TEST_RESULT_WAIT in ms)
const RESULT_WAIT_MS = process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env.CRUNCH_TEST_RESULT_WAIT) > 0 ? Number(process.env.CRUNCH_TEST_RESULT_WAIT) : 15000;
const OWNER_KEEP_MS = 120000; // a turn's owner is remembered this long after it ended (late batches)
// tests that count Cr exactly turn the GOALS off (their rewards would land at any moment): CRUNCH_TEST_HOOKS=1 and
// CRUNCH_TEST_GOALS=off
const GOALS_OFF = process.env.CRUNCH_TEST_HOOKS === '1' && process.env.CRUNCH_TEST_GOALS === 'off';
const CLIENT_STATS = new Set(['keys', 'lines', 'crits', 'perfects', 'bestCombo', 'bestMult']);
const DEVICE = /^[a-z0-9]{8,40}$/i;

export class ProgressError extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
  }
}

export class Progress {
  // file: where it is kept. tell(ev): to every page (/api/events). findTurn(turnId) → { s, rec } of a stored turn.
  // saveSession(s, rec): keep a session's turn rec, whose result and clientStats were just written into it
  constructor({ file, tell = () => {}, findTurn = () => null, saveSession = () => {} } = {}) {
    this.file = file;
    this.tell = tell;
    this.findTurn = findTurn;
    this.saveSession = saveSession;
    this.owners = new Map(); // turnId → device whose automatic Cr counts
    this.earned = new Map(); // turnId → Cr earned in that turn (its rank)
    this.waiting = new Map(); // turnId → timer: a watched turn whose result nobody has asked for yet
    this.changedCards = new Set();
    this.lastPublish = 0;
    this.publishTimer = null;
    this.saveTimer = null;
    this.R = this.load();
  }

  // ── the record ──────────────────────────────────────────────────────────
  fresh() {
    return { v: 1, id: crypto.randomBytes(8).toString('hex'), rev: 0, ...P.emptyRecord(), devices: {}, imports: { base: null, devices: [], prints: [] } };
  }

  load() {
    if (!this.file) return this.fresh();
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!d || d.v !== 1 || typeof d.id !== 'string') return this.fresh();
      const R = { ...this.fresh(), ...d };
      R.stats = { ...P.emptyRecord().stats, ...(d.stats || {}) };
      R.imports = { base: null, devices: [], prints: [], ...(d.imports || {}) };
      R.goals = d.goals && typeof d.goals === 'object' ? d.goals : {};
      R.records = d.records && typeof d.records === 'object' ? d.records : {};
      // the most Cr ever held (records.peakCr: the idle ARENA's games bet up to it). A record from before it was kept
      // starts at the balance it has now
      if (!(Number(R.records.peakCr) >= 0)) R.records = { ...R.records, peakCr: Math.max(0, Number(R.dopa) || 0) };
      return R;
    } catch {
      return this.fresh();
    }
  }

  // on disk now, synchronously: the moments a page must not hear before they are saved, and a stop
  write() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.file) return;
    // (a timer's write on its way may land after this one with an older record: it writes the record again then)
    if (this.writing) this.writeAgain = true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.R));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! could not save the progress: ${err.message}`);
    }
  }

  // the timers' save (save, slowSave): asynchronous, so that a rename that waits (on Windows, while security software
  // holds the file) does not stop the server. One at a time; what changed meanwhile is written next
  writeLater() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.file) return;
    if (this.writing) {
      this.writeAgain = true;
      return;
    }
    this.writing = true;
    const tmp = `${this.file}.later.tmp`;
    const end = (err) => {
      if (err) console.warn(`  ! could not save the progress: ${err.message}`);
      this.writing = false;
      if (this.writeAgain) {
        this.writeAgain = false;
        this.writeLater();
      }
    };
    fs.mkdir(path.dirname(this.file), { recursive: true }, () => {
      fs.writeFile(tmp, JSON.stringify(this.R), (err) => (err ? end(err) : fs.rename(tmp, this.file, end)));
    });
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.writeLater(), SAVE_MS);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  // what the pages get. full: every card (a page that just connected); else only the cards that changed
  view({ full = false } = {}) {
    const R = this.R;
    const acks = {};
    for (const [d, D] of Object.entries(R.devices)) acks[d] = D.n;
    const cards = {};
    for (const name of full ? Object.keys(R.cards) : this.changedCards) if (R.cards[name]) cards[name] = R.cards[name];
    // debtClear: the last debt a finished turn cleared ({ at, debt, kept }: the page shows it once)
    return { id: R.id, rev: R.rev, dopa: R.dopa, lifetime: R.lifetime, level: P.levelOf(R.lifetime), levels: R.levels, stats: R.stats, streak: R.streak, goals: R.goals, records: R.records, debtClear: R.debtClear || null, acks, cards, full };
  }

  // the most Cr ever held: kept as the balance grows (add, payout)
  notePeak() {
    const R = this.R;
    if (R.dopa > (Number(R.records.peakCr) || 0)) R.records = { ...R.records, peakCr: R.dopa };
  }

  peak() {
    return Number(this.R.records.peakCr) || 0;
  }

  // ── the GOALS (web/js/battle-core.js GOALS) ─────────────────────────────
  // m: the running battle's records (server/battle.js, a few times a second). The best of every battle is kept
  // (records); a step reached for the first time pays its reward once (goalRewardOf, Goal Bounty) and every page
  // hears it ({ type: 'goal', goal })
  goalsCheck(m) {
    if (!m || GOALS_OFF) return [];
    const R = this.R;
    let better = false;
    const reached = [];
    for (const g of GOALS) {
      const v = Number(m[g.id]) || 0;
      if (v > (Number(R.records[g.id]) || 0)) {
        R.records = { ...R.records, [g.id]: v };
        better = true;
      }
      const prev = Number(R.goals[g.id]) || 0;
      const step = goalStepOf(g.id, v);
      if (step <= prev) continue;
      for (let s = prev + 1; s <= step; s++) {
        const reward = this.add(P.goalRewardOf(s, R.levels, R.lifetime));
        reached.push({ id: g.id, step: s, threshold: goalThreshold(g.id, s), next: goalThreshold(g.id, s + 1), reward, at: Date.now() });
      }
      R.goals = { ...R.goals, [g.id]: step };
    }
    if (reached.length) {
      this.changed();
      this.write();
      for (const goal of reached) this.tell({ type: 'goal', goal });
      this.publish(true);
    } else if (better) {
      // a record a little better (a long battle grows every second): kept with the next save, told now and then
      this.slowSave();
      if (Date.now() - (this.recordsTold || 0) > 5000) {
        this.recordsTold = Date.now();
        this.changed();
        this.publish();
      }
    }
    return reached;
  }

  slowSave() {
    if (this.slowTimer) return;
    this.slowTimer = setTimeout(() => {
      this.slowTimer = null;
      this.writeLater();
    }, 10000);
    if (this.slowTimer.unref) this.slowTimer.unref();
  }

  publish(now = false) {
    const t = Date.now();
    if (!now && t - this.lastPublish < PUBLISH_MS) {
      if (!this.publishTimer) this.publishTimer = setTimeout(() => this.flush(), PUBLISH_MS - (t - this.lastPublish));
      return;
    }
    this.flush();
  }

  flush() {
    clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.lastPublish = Date.now();
    const v = this.view();
    this.changedCards.clear();
    this.tell({ type: 'progress', progress: v });
  }

  changed() {
    this.R.rev++;
  }

  add(amount) {
    if (!(amount > 0) || !Number.isFinite(amount)) return 0;
    const dopa = this.R.dopa + amount;
    const life = this.R.lifetime + amount;
    if (!Number.isFinite(dopa) || !Number.isFinite(life)) return 0; // never a broken value (no game limit)
    this.R.dopa = dopa;
    this.R.lifetime = life;
    this.notePeak();
    this.changed();
    return amount;
  }

  // the idle ARENA's games (server/casino.js): Cr taken for a bet, and Cr paid back. Only the balance moves; the
  // level (lifetime) counts what was earned, not what was won. A bet larger than the balance takes it below 0 (a
  // debt; casino.js lets no new game start then, and clearDebt clears it). stake → false only for an amount that is
  // not a number above 0
  stake(amount) {
    if (!(amount > 0) || !Number.isFinite(amount)) return false;
    const dopa = this.R.dopa - amount;
    if (!Number.isFinite(dopa)) return false;
    this.R.dopa = dopa;
    this.changed();
    return true;
  }

  // a record of the games (RECORDS): the best is kept (count: the number goes up by value). A record that is also a
  // GOAL (web/js/battle-core.js GOALS) pays its new steps (goalsCheck)
  casinoRecord(id, value, { count = false } = {}) {
    const R = this.R;
    const old = Number(R.records[id]) || 0;
    const v = count ? old + value : Math.max(old, value);
    if (v !== old) {
      R.records = { ...R.records, [id]: v };
      this.changed();
    }
    return goalOf(id) ? this.goalsCheck({ [id]: v }) : [];
  }

  payout(amount) {
    if (!(amount > 0) || !Number.isFinite(amount)) return 0;
    const dopa = this.R.dopa + amount;
    if (!Number.isFinite(dopa)) return 0;
    this.R.dopa = dopa;
    this.notePeak();
    this.changed();
    return amount;
  }

  device(device) {
    if (typeof device !== 'string' || !DEVICE.test(device)) throw new ProgressError(400, 'device: 8–40 letters and digits');
    const D = this.R.devices[device] || { n: 0, b: 0, buys: {} };
    this.R.devices[device] = D;
    return D;
  }

  // ── what a page sends ───────────────────────────────────────────────────
  ops(device, list) {
    if (!Array.isArray(list) || list.length > 500) throw new ProgressError(400, 'ops: a list of at most 500');
    const D = this.device(device);
    // the whole batch is checked first: a bad one is refused whole (400), nothing of it is taken
    for (const op of list) {
      if (!op || typeof op !== 'object' || !Number.isInteger(op.n) || op.n < 1) throw new ProgressError(400, 'ops: every op needs a whole number n from 1');
      if (op.kind === 'earn') {
        const amount = Number(op.amount);
        if (!(amount > 0) || !Number.isFinite(amount)) throw new ProgressError(400, 'earn: amount must be a number above 0');
      } else if (op.kind === 'stat') {
        const v = Number(op.value);
        if (!CLIENT_STATS.has(op.key) || !(v >= 0) || !Number.isFinite(v)) throw new ProgressError(400, 'stat: a known key and a number from 0');
      } else throw new ProgressError(400, `ops: unknown kind ${String(op.kind).slice(0, 20)}`);
    }
    const level = P.levelOf(this.R.lifetime);
    // one op is never more than a hundred levels' worth: a broken page, not a game limit
    const cap = Math.max(1e6, P.xpFor(level) * 100);
    let took = 0;
    for (const op of [...list].sort((a, b) => a.n - b.n)) {
      if (op.n <= D.n) continue; // taken already
      if (op.kind === 'earn') {
        const turnId = typeof op.turnId === 'string' ? op.turnId.slice(0, 80) : null;
        const owner = op.auto && turnId ? this.owners.get(turnId) : null;
        // the same turn on two pages: the coins of the AI's events count from its owner only
        if (!owner || owner === device) {
          const a = this.add(Math.min(Number(op.amount), cap));
          if (turnId && a) this.earned.set(turnId, (this.earned.get(turnId) || 0) + a);
        }
      } else {
        const v = Number(op.value);
        const S = this.R.stats;
        S[op.key] = op.mode === 'max' || P.STAT_BEST.includes(op.key) ? Math.max(S[op.key] || 0, v) : (S[op.key] || 0) + v;
        this.changed();
      }
      D.n = op.n;
      D.at = Date.now();
      took++;
    }
    this.write(); // on disk before the page hears it was taken
    if (took) this.publish();
    return { ack: D.n, rev: this.R.rev, id: this.R.id };
  }

  // n: the device's own count of purchases (apart from the ops' n, so Cr earned while a purchase is on its way are
  // never mistaken for old ones)
  buy(device, { n, id, from } = {}) {
    const D = this.device(device);
    if (!Number.isInteger(n) || n < 1) throw new ProgressError(400, 'buy: n must be a whole number from 1');
    if (n <= (D.b || 0)) {
      const again = D.buys[n];
      if (again) return again; // the same press sent again: the same answer
      throw new ProgressError(409, 'stale');
    }
    const u = P.upgradeOf(id);
    if (!u) throw new ProgressError(400, 'buy: unknown upgrade');
    const R = this.R;
    const lvl = Math.floor(Number(R.levels[id]) || 0);
    let out;
    if (from !== lvl) out = { status: 409, error: 'changed', level: lvl };
    else if (P.maxedOf(R.levels, id)) out = { status: 409, error: 'max', level: lvl };
    else {
      const cost = P.costOf(R.levels, id);
      if (R.dopa < cost) out = { status: 409, error: 'cr', level: lvl, cost };
      else {
        R.dopa -= cost;
        R.levels = { ...R.levels, [id]: lvl + 1 };
        this.changed();
        out = { status: 200, ok: true, id, level: lvl + 1, cost };
      }
    }
    D.b = n;
    D.at = Date.now();
    D.buys[n] = out;
    const keys = Object.keys(D.buys).map(Number).sort((a, b) => a - b);
    for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete D.buys[k];
    this.write();
    this.publish(true);
    return out;
  }

  // an old browser save (choice A): used whole when its lifetime is larger than the save used before; what the
  // server gained since stays on top. A device, or the same save from another id, is taken once
  import(device, save) {
    this.device(device);
    const I = this.R.imports;
    const rec = P.normalizeSave(save);
    const print = P.fingerprint(rec);
    if (I.devices.includes(device) || I.prints.includes(print)) return { used: false, already: true, id: this.R.id };
    const r = P.importSave(this.R, I.base, save);
    Object.assign(this.R, r.record);
    this.notePeak();
    I.base = r.base;
    I.devices.push(device);
    I.prints.push(print);
    this.changed();
    this.write();
    this.publish(true);
    return { used: r.used, already: false, id: this.R.id, level: P.levelOf(rec.lifetime), dopa: rec.dopa };
  }

  // ── what the server pays itself ─────────────────────────────────────────
  // a turn's stream: who joined first is its owner (watchers: the devices in the order they joined)
  setOwner(turnId, device) {
    if (device) this.owners.set(turnId, device);
    else this.owners.delete(turnId);
  }

  // a turn ended (server/sessions.js finish): the counts every turn adds, and a watched turn's result is due
  turnEnded(run, rec, { watched = false } = {}) {
    const S = this.R.stats;
    S.turns = (S.turns || 0) + 1;
    S.tokensOut = (S.tokensOut || 0) + (run.tokOut || 0) + (run.tokThink || 0);
    S.tokensIn = (S.tokensIn || 0) + run.events.reduce((a, e) => a + (e.type === 'usage' ? Number(e.prompt) || 0 : 0), 0);
    S.tools = (S.tools || 0) + (run.tools || 0);
    this.changed();
    this.clearDebt(rec);
    this.save();
    this.publish();
    const owner = this.owners.get(rec.id);
    if (owner) setTimeout(() => this.owners.get(rec.id) === owner && this.owners.delete(rec.id), OWNER_KEEP_MS).unref?.();
    if (watched && !this.R.paid.includes(rec.id)) {
      const timer = setTimeout(() => this.result(rec.id), RESULT_WAIT_MS);
      if (timer.unref) timer.unref();
      this.waiting.set(rec.id, timer);
    }
  }

  // A debt (the balance below 0, from the idle ARENA's games, server/casino.js) is cleared when a turn of any session
  // ends done (outcome ok): the balance becomes what this turn has earned so far (the debt is gone, the turn's reward
  // stays), and what it still pays (its result's SCORE Cr, the coins a page sends late, its loot) comes on top.
  // R.debtClear tells the pages once ({ at, debt, kept }); written to disk at once
  clearDebt(rec) {
    const R = this.R;
    if (!rec || rec.outcome !== 'ok' || !(R.dopa < 0)) return null;
    const debt = -R.dopa;
    const kept = Math.max(0, Math.round(this.earned.get(rec.id) || 0));
    R.dopa = kept;
    R.debtClear = { at: Date.now(), debt, kept, turnId: rec.id };
    this.notePeak();
    this.changed();
    this.write();
    this.publish(true);
    return R.debtClear;
  }

  // a watched turn's result, once: rank, STREAK, SCORE (the shared battle at its end) and the Cr of the SCORE
  result(turnId) {
    const found = this.findTurn(turnId);
    if (!found || !found.rec) return null;
    const { s, rec } = found;
    clearTimeout(this.waiting.get(turnId));
    this.waiting.delete(turnId);
    if (rec.result) return rec.result;
    if (this.R.paid.includes(turnId)) return null; // its loot was paid already (nobody watched it)
    const R = this.R;
    const outcome = rec.outcome;
    const cleared = outcome === 'ok';
    const aborted = outcome === 'aborted';
    const failed = !cleared && !aborted;
    const earned = Math.round(this.earned.get(turnId) || 0);
    const { rank, ratio } = P.rankOf(earned, P.levelOf(R.lifetime));
    const bestBefore = R.streak.best || 0;
    let streak = 0;
    let lostStreak = 0;
    if (cleared) {
      streak = P.streakNow(R.streak, rec.startedAt) + 1;
      R.streak = { n: streak, at: Math.max(rec.startedAt || 0, R.streak.at || 0), best: Math.max(bestBefore, streak) };
    } else if (failed) {
      lostStreak = P.streakNow(R.streak, Date.now());
      R.streak = { n: 0, at: 0, best: bestBefore };
    }
    const score = scoreOf(rec.battle || null, { rank, ok: cleared, streak, streakMult: P.streakMult(streak) });
    const scoreBonus = cleared && score ? this.add(P.scoreBonusOf(score.score, R.levels)) : 0;
    const res = { turnId, rank: cleared ? rank : '✗', ratio, earned, cleared, failed, aborted, streak, lostStreak, bestBefore, score, scoreBonus };
    rec.result = res;
    rec.clientStats = { ...(rec.clientStats || {}), rank: res.rank, dopa: earned };
    R.paid = [...R.paid, turnId].slice(-300);
    this.earned.delete(turnId);
    this.changed();
    this.saveSession(s, rec);
    this.write();
    this.publish(true);
    return res;
  }

  // what collect would pay now, nothing paid (the LOOT card in GameMaster's chat, server/sessions.js meta lootDue):
  // → { turnId, amount, base, bonus, stage } or null (paid already, a watched result due, failed, no stats)
  lootPreview(s) {
    const rec = s.turns[s.turns.length - 1];
    if (!rec || rec.result || rec.outcome !== 'ok' || !rec.stats || this.R.paid.includes(rec.id) || this.waiting.has(rec.id)) return null;
    const stage = (rec.battle && rec.battle.stage) || 0;
    const loot = P.lootOf(rec.stats, stage, this.R.levels);
    return { turnId: rec.id, amount: loot.amount, base: loot.base, bonus: loot.bonus, stage };
  }

  // a session opened after its last turn ended unwatched: that turn's loot, once (none while a watched turn's result
  // is due). → { turnId, amount, bonus, stage, failed } or null
  collect(s) {
    const rec = s.turns[s.turns.length - 1];
    if (!rec || rec.result || this.R.paid.includes(rec.id) || this.waiting.has(rec.id)) return null;
    this.R.paid = [...this.R.paid, rec.id].slice(-300);
    this.changed();
    if (rec.outcome !== 'ok' || !rec.stats) {
      this.write();
      return { turnId: rec.id, amount: 0, failed: true };
    }
    const stage = (rec.battle && rec.battle.stage) || 0;
    const loot = P.lootOf(rec.stats, stage, this.R.levels);
    this.add(loot.amount);
    this.write();
    this.publish(true);
    return { turnId: rec.id, amount: loot.amount, bonus: loot.bonus, stage };
  }

  // BOSS DEFEAT BONUS with Boss Bounty (server/battle.js): Cr for every colour stage that came back
  bossBounty(stages) {
    const cr = this.add(P.bossBountyOf(stages, this.R.levels));
    if (cr) {
      this.write();
      this.publish(true);
    }
    return cr;
  }

  // the TOOL DEX: a tool call is a card used (every session counts); the result says how it went
  cardUse(name) {
    if (typeof name !== 'string' || !name) return null;
    const C = this.R.cards;
    const c = (C[name] = C[name] || { uses: 0, ok: 0, fail: 0 });
    const before = P.cardLevel(c.uses);
    c.uses++;
    const level = P.cardLevel(c.uses);
    this.changedCards.add(name);
    this.changed();
    this.save();
    this.publish();
    return { isNew: c.uses === 1, levelUp: c.uses > 1 && level > before, level, uses: c.uses, next: P.CARD_LEVELS[level] || null };
  }

  cardResult(name, ok) {
    const c = typeof name === 'string' && this.R.cards[name];
    if (!c) return;
    if (ok) c.ok++;
    else c.fail++;
    this.changedCards.add(name);
    this.changed();
    this.save();
    this.publish();
  }
}
