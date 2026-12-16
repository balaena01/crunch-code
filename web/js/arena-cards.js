// The ARENA's SKILL CAST (Issue #8: moved from arena.js as they were): the tool cards (summon, reveal, the caster, the
// stage, the deck) and the needle game on the caster's ring. arena.js adds these methods to Arena with
// mixin(Arena, ArenaCards): `this` is the Arena.
import { C, FONT_DISPLAY, FONT_MONO, rarityOf, rarityColor, argsLabel } from './theme.js';
import { TAU, clamp, roundRect, ease, stepColor, fmtMult, castMult, CAST_STAGE, castSteps, glyph, castStage, CAST_GRAZE, fitText, grandAt, skillRarity, cardArt, makeCracks, grandBonus, LONG_PULSE, fmtSecs, drawGlow } from './arena-common.js';
import { actKind, createAct } from './theater.js';
import { t } from './i18n.js';
import { equipGlyph } from './icons.js';

export class ArenaCards {
  // ── tools: skill cast (spell theater) ───────────────────────────────
  // Tool calls queue up and take the stage one at a time:
  //   SUMMON  the card rises from a portal whose colour foretells the rarity
  //           (high tiers sometimes start low and upgrade: "RARITY UP!")
  //   REVEAL  flip + slam; NEW CARD / CARD LV UP are celebrated
  //   WORK    the card becomes the caster on the left and channels into the stage,
  //           where a tool-specific act loops with a beat while the tool runs
  //           (sonar, page flips, lens scan, terminal, anvil, summoning circle...).
  //           An active-reload needle on the caster ring pays GOOD / PERFECT clicks.
  //   PAYOFF  the real output is revealed item by item with accelerating, climbing
  //           ticks until it all snaps into order and a stamp lands; loot pays out then
  //   EXIT    the card files into the deck
  // A backlog speeds the theater up so fast bursts still read as rapid combos.
  toolCall(ev, info = {}) {
    const T = this.tl;
    // a skill's use shows the skill's card: its name, LV and uses (the server counts them, server/skills/usage.js)
    const sk = ev.skill && ev.skill.name ? ev.skill : null;
    const r = sk ? skillRarity(sk) : rarityOf(ev.name);
    let args = {};
    try {
      args = typeof ev.args === 'string' ? JSON.parse(ev.args || '{}') : ev.args || {};
    } catch {
      args = {};
    }
    const pending = T.queue.length > 0 || (T.cur && !T.cur.result);
    T.chain = this.t - T.lastResultAt < 1.2 || pending ? T.chain + 1 : 1;
    T.multi = this.t - T.lastCallAt < 0.35 ? T.multi + 1 : 1;
    T.lastCallAt = this.t;
    const label = argsLabel(ev.args);
    T.queue.push({
      id: ev.id,
      name: sk ? sk.name : ev.name,
      skill: sk,
      label,
      args,
      r,
      kind: actKind(ev.name),
      equip: ev.equip || null, // the equipment it came from: emblem and inner frame on the card
      art: ev.card && ev.card.art ? cardArt(ev.card.art) : null,
      created: this.t,
      phase: 'queued',
      summonDur: [0.25, 0.32, 0.42, 0.55, 0.75, 0.95][r.tier],
      fake: r.tier >= 3 && Math.random() < 0.4 ? { from: Math.max(1, r.tier - 1 - Math.floor(Math.random() * 2)), at: 0, done: false } : null,
      result: null,
      needle: Math.random() * TAU,
      omega: 3.2,
      zone: { a: Math.random() * TAU, w: 0.95, core: 0.32 },
      charge: 0,
      streak: 0,
      lockUntil: 0,
      level: sk ? sk.level || 0 : info.level || 0,
      isNew: sk ? false : !!info.isNew,
      levelUp: sk ? !!sk.levelUp : !!info.levelUp,
      uses: sk ? sk.uses || 0 : info.uses || 0,
      runes: `${ev.name}${label}`.replace(/\s+/g, '').slice(0, 26) || '◆◆◆◆',
      cracks: makeCracks(),
      chain: T.chain,
      multi: T.multi,
      kick: 0,
      act: null,
      px: 0,
      py: 0,
      ts: 1,
    });
    // a backlog that never gets stage time settles silently
    while (T.queue.length > 8) this.settleCard(T.queue.find((c) => c.result) || T.queue[0]);
  }

  toolResult(ev) {
    const T = this.tl;
    const card = [T.cur, ...T.queue].find((c) => c && c.id === ev.id && !c.result);
    if (card) card.result = { ok: !!ev.ok, summary: String(ev.summary || ''), output: String(ev.output || ''), at: this.t };
  }

  settleCard(c) {
    const T = this.tl;
    const i = T.queue.indexOf(c);
    if (i >= 0) T.queue.splice(i, 1);
    if (T.cur === c) T.cur = null;
    T.inv.push({ r: c.r, ok: !c.result || c.result.ok, born: this.t, level: c.level, skill: !!c.skill });
    if (T.inv.length > 16) T.inv.shift();
  }

  // particle that streams inward toward (cx, cy)
  inward(cx, cy, dist, color, life = 0.35, size = 2) {
    if (!this.isDrawing()) return;
    const a = Math.random() * TAU;
    const d = dist * (0.8 + Math.random() * 0.4);
    this.parts.push({ x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d, vx: (-Math.cos(a) * d) / life, vy: (-Math.sin(a) * d) / life, life, max: life, size, color, g: 0, kind: 'spark', rot: 0, vr: 0 });
  }

  // particle flowing from the caster into the stage
  stream(x0, y0, x1, y1, color) {
    if (!this.isDrawing()) return;
    const life = 0.32 + Math.random() * 0.12;
    const jy = (Math.random() - 0.5) * 40;
    this.parts.push({ x: x0, y: y0 + jy * 0.2, vx: (x1 - x0) / life, vy: (y1 + jy - y0) / life, life, max: life, size: 1.8, color, g: 0, kind: 'spark', rot: 0, vr: 0 });
  }

  // real results are still waiting to be shown (whatever scene is up right now)
  theaterBusy() {
    const T = this.tl;
    return !!((T.cur && T.cur.phase !== 'exit') || T.queue.some((c) => c.result));
  }

  get theaterSpeed() {
    return Math.min(3, 1 + 0.7 * this.tl.queue.length);
  }

  // the caster stands far enough from the left edge for its whole needle ring (on a phone 17 % of the width is not)
  casterPos() {
    const R = this.castRing();
    return { x: Math.max(this.w * 0.17, R + this.needleWidth(R) + 14), y: this.h * 0.54 };
  }

  stageBox() {
    const R = this.castRing();
    const x = Math.max(this.w * 0.34, this.casterPos().x + R + this.needleWidth(R) + 16);
    const y = 40;
    const w = this.w - x - 12;
    const h = this.h - y - 40;
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  }

  cardSize() {
    const s = clamp((this.h - 70) / 190, 0.5, 0.85);
    return { cw: 118 * s, ch: 156 * s };
  }

  // the caster's ring (the needle game): at least 42 px, so it reads on a phone
  castRing() {
    const { ch } = this.cardSize();
    return Math.max(42, Math.min(ch * 0.72, this.w * 0.17));
  }

  focusCast() {
    const c = this.tl.cur;
    return c && (c.phase === 'work' || c.phase === 'payoff') ? c : null;
  }

  startCard(c) {
    // cards whose tool already finished are recaps: play them brisker
    const ts = Math.min(3.5, this.theaterSpeed * (c.result ? 1.5 : 1));
    const p = this.casterPos();
    c.px = p.x;
    c.py = p.y;
    c.ts = ts;
    c.phase = 'summon';
    c.born = this.t;
    c.revealAt = this.t + c.summonDur / ts;
    c.workAt = c.revealAt + 0.3 / ts;
    if (c.fake) c.fake.at = this.t + (c.summonDur / ts) * 0.6;
    c.act = createAct(c, {
      sfx: this.sfx,
      spawn: (x, y, n, o) => this.spawn(x, y, n, o),
      pop: (x, y, s, col, size) => this.pop(x, y, s, col, size),
      beat: (power) => {
        c.kick = Math.max(c.kick, power);
      },
      complete: (ok) => this.completeCard(c, ok),
    });
    this.sfx.summonCharge(c.fake ? c.fake.from : c.r.tier, c.summonDur / ts);
    if (c.chain >= 2) {
      this.pop(this.w * 0.62, 30, `CHAIN ×${c.chain}`, C.cyan, 18);
      this.sfx.chain(c.chain);
    }
    if (c.multi >= 2) this.pop(this.w * 0.62, 52, `MULTICAST ×${c.multi}`, C.pink, 20);
  }

  // the stamp landed: the card fires its spell (castSpell), which pays out where it lands
  completeCard(c, ok) {
    const T = this.tl;
    T.lastResultAt = this.t;
    const b = this.stageBox();
    if (ok) {
      const res = c.result;
      const bytes = res.output.length;
      const el = Math.max(0, res.at - (c.workStart || res.at));
      const over = el > 3 ? 1 + Math.min(2, (el - 3) * 0.2) : 1;
      const castM = castMult(T.cast.steps); // the CAST CHAIN raises every card's release too
      const mult = (1 + 0.5 * c.charge) * (1 + 0.15 * (c.chain - 1)) * over * castM;
      const size = Math.min(1, Math.log2(1 + bytes / 64) / 8);
      const amount = Math.ceil((3 + Math.log2(1 + bytes / 64)) * this.econ.effect('dividend') * mult);
      this.ring(c.px, c.py, 70, c.r.color, 0.35, 4);
      const tags = [c.charge >= 0.5 ? `CHARGE ×${(1 + 0.5 * c.charge).toFixed(1)}` : '', over > 1 ? `OVERCHANNEL ×${over.toFixed(1)}` : '', c.chain >= 2 ? `CHAIN ×${(1 + 0.15 * (c.chain - 1)).toFixed(2)}` : '', castM > 1 ? `CAST ×${fmtMult(castM)}` : ''].filter(Boolean).join('  ');
      if (tags) this.pop(b.cx, b.y + b.h - 6, tags, C.lemon, 11);
      const grand = c.grand || 0;
      this.castSpell(c, { amount, size, tier: c.r.tier, color: c.r.color, grand, bonus: grand ? grandBonus(grand, this.econ.effect('dividend')) : 0 });
    } else {
      this.sfx.fizzle();
      this.shake = Math.max(this.shake, 7);
      this.ring(c.px, c.py, 90, C.red, 0.35, 4);
      this.spawn(c.px, c.py, 30, { kind: 'debris', colors: ['#3a3456', '#5c5578', '#2a2540'], speed: 200, g: 900, life: 1.2, size: 4 });
    }
  }

  updateTools(dt) {
    const T = this.tl;
    const live = this.scene === 'tool';
    // a workflow card waits for its result: the RAID scene is its live show
    const next = !T.cur && live ? T.queue.find((k) => k.result || k.kind !== 'summon') : null;
    if (next) {
      T.queue.splice(T.queue.indexOf(next), 1);
      T.cur = next;
      this.startCard(next);
    }
    const c = T.cur;
    // the GRAND CAST's drone: on while a growing spell is on the stage, heavier with each stage, off otherwise
    this.sfx.castDrone(live && c && c.phase === 'work' && !c.result ? c.grand || 0 : 0);
    if (!c) return;
    const ts = c.ts || 1;
    if (!live) {
      // the theater pauses while another scene holds the arena; a card on its way out still files away
      if (c.phase === 'exit') this.settleCard(c);
      return;
    }
    // keep the stage while a card is mid-show (a stuck tool stops renewing the lock after 8 s; the scenes asked for
    // meanwhile still wait while its card is on: Arena.theaterKeeps. A BOSS takes the stage at once either way)
    if (c.phase !== 'exit' && !(c.phase === 'work' && this.t - c.workStart > 8)) this.lockUntil = Math.max(this.lockUntil, this.t + 0.3);
    c.kick = Math.max(0, c.kick - dt * 5);
    const box = this.stageBox();
    if (c.phase === 'summon') {
      const shown = c.fake && !c.fake.done ? c.fake.from : c.r.tier;
      if (Math.random() < 0.55 + shown * 0.1) this.inward(c.px, c.py, 80, rarityColor(shown, this.t), 0.35, 2 + shown * 0.3);
      if (c.fake && !c.fake.done && this.t >= c.fake.at) {
        c.fake.done = true;
        this.sfx.rarityUp(c.r.tier);
        this.pop(c.px, c.py - 80, 'RARITY UP!', rarityColor(c.r.tier, this.t), 18);
        this.celebrate(2, 'RARITY UP!', { sub: c.r.label, color: c.r.color, rainbow: c.r.tier >= 5, x: c.px, y: c.py, kind: 'card' });
        this.spawn(c.px, c.py, 40, { colors: [c.r.color, '#fff'], speed: 320, g: 0, life: 0.6 });
        this.ring(c.px, c.py, 110, c.r.color, 0.4, 5);
        this.flashAll = Math.max(this.flashAll, 0.25);
      }
      if (this.t >= c.revealAt) {
        c.phase = 'reveal';
        this.sfx.cardReveal(c.r.tier);
        if (c.r.tier >= 4) this.shake = Math.max(this.shake, 6 + (c.r.tier - 4) * 6);
        this.spawn(c.px, c.py, 20 + c.r.tier * 12, { colors: [c.r.color, '#fff'], speed: 240 + c.r.tier * 50, g: 0, life: 0.7 });
      }
    }
    if (c.phase === 'reveal') {
      if (!c.slammed && this.t >= c.revealAt + 0.18 / ts) {
        c.slammed = true;
        const { ch } = this.cardSize();
        this.sfx.cardSlam(c.r.tier);
        this.ring(c.px, c.py + ch * 0.4, 70 + c.r.tier * 16, c.r.color, 0.4, 4);
        this.spawn(c.px, c.py + ch * 0.45, 14, { colors: ['#8f84b8', '#fff'], speed: 170, g: 300, life: 0.5, angle: -Math.PI / 2, spread: Math.PI });
        if (c.r.tier >= 3) this.pop(c.px, c.py - ch * 0.72, `${c.r.label}${'!'.repeat(c.r.tier - 2)}`, rarityColor(c.r.tier, this.t), 14 + c.r.tier * 2);
        // EPIC has an in-scene rarity callout only. Higher tiers use the
        // page banner. Never serve twice for a teaser and its reveal.
        if (c.r.tier === 3 && !this.covered) this.tavernServe?.({ rarity: 3, id: c.id, title: c.r.label + '!', sub: c.name });
        if (c.r.tier >= 4) this.celebrate(c.r.tier - 1, `${c.r.label}${'!'.repeat(c.r.tier - 2)}`, { sub: c.name, color: c.r.color, rainbow: c.r.tier >= 5, x: c.px, y: c.py, kind: 'card', drink: { rarity: c.r.tier, id: c.id } });
        if (c.skill && !c.skill.again) this.pop(c.px, c.py - ch * 0.72 - 16, 'SKILL!', C.lemon, 16);
        if (c.isNew) {
          this.pop(c.px, c.py + ch * 0.72, 'NEW CARD!', C.lemon, 18);
          this.celebrate(2, 'NEW CARD!', { sub: c.name, color: C.lemon, x: c.px, y: c.py, kind: 'card' });
          this.loot(Math.ceil(10 * this.econ.effect('dividend')), c.px, c.py, 8);
        } else if (c.levelUp) {
          const up = `${c.skill ? 'SKILL' : 'CARD'} LV UP ★${c.level}`;
          this.pop(c.px, c.py + ch * 0.72, up, C.mint, 16);
          this.celebrate(2, up, { sub: c.name, color: C.mint, x: c.px, y: c.py, kind: 'card' });
        }
      }
      if (this.t >= c.workAt) {
        c.phase = 'work';
        c.workStart = this.t;
      }
    }
    if (c.phase === 'work' || c.phase === 'payoff') {
      c.needle = (((c.needle + c.omega * dt) % TAU) + TAU) % TAU;
      if (Math.random() < 0.45 + c.kick) this.stream(c.px + 24, c.py, box.cx, box.cy, c.r.color);
      if (c.phase === 'work' && !c.result) this.updateLongCast(c);
      c.act.update(dt * ts, box);
      if (c.phase === 'work' && c.result && this.t - c.workStart >= 0.35 / ts) {
        c.phase = 'payoff';
        c.payoffAt = this.t;
        c.act.startPayoff(c.result);
      } else if (c.phase === 'payoff' && c.act.finished) {
        c.phase = 'exit';
        c.exitAt = this.t;
      }
    }
    if (c.phase === 'exit' && this.t - c.exitAt > 0.35 / ts) {
      T.inv.push({ r: c.r, ok: c.result.ok, born: this.t, level: c.level, skill: !!c.skill });
      if (T.inv.length > 16) T.inv.shift();
      T.cur = null;
    }
  }

  // the needle game on the caster's ring. A hit (GOOD in the zone, PERFECT in its core) adds to the CAST CHAIN:
  // a GOOD half a step, a PERFECT a whole step, and each whole step multiplies the hits' Cr and the card's
  // release by CAST_STEP. The hit gets heavier with the stage (hit-stop, flash, rings, a bigger label, a sound
  // that climbs and fills out). The needle speeds up a little and stops at an easy pace; the zone narrows a
  // little. A miss (GRAZE) takes CAST_GRAZE steps away and still pays a little. A tap while the ring is locked
  // (just after a hit or miss), or with no card on the ring, is a plain strike.
  clickTool(x, y) {
    const c = this.focusCast();
    if (!c || this.t < c.lockUntil) return { base: this.tapBase() };
    const K = this.tl.cast;
    const R = this.castRing();
    const nx = c.px + Math.cos(c.needle) * R;
    const ny = c.py + Math.sin(c.needle) * R;
    const d = Math.abs(((((c.needle - c.zone.a) % TAU) + TAU * 1.5) % TAU) - Math.PI);
    const div = this.econ.effect('dividend');
    if (d <= c.zone.w / 2) {
      const perfect = d <= c.zone.core / 2;
      K.half += perfect ? 2 : 1;
      K.row++;
      const steps = castSteps(K.half);
      const stepUp = steps > K.steps;
      K.steps = steps;
      K.best = Math.max(K.best, steps);
      const m = castMult(steps);
      const stage = castStage(steps);
      const up = stage > K.stage;
      K.stage = stage;
      const s = Math.min(5, stage); // the size of the effects and the sound stop growing at stage 5
      c.streak = perfect ? c.streak + 1 : 0;
      c.charge = Math.min(6, c.charge + (perfect ? 1 : 0.5));
      // next zone lands a little ahead of the needle (in its direction of travel) so attempts come quickly
      c.zone.a = (((c.needle + Math.sign(c.omega) * Math.PI * (0.35 + Math.random() * 0.45)) % TAU) + TAU) % TAU;
      c.omega = Math.min(4.2, Math.abs(c.omega) * 1.05) * (Math.random() < 0.25 ? -Math.sign(c.omega) : Math.sign(c.omega));
      c.zone.w = Math.max(0.6, c.zone.w * 0.97);
      c.zone.core = Math.max(0.24, c.zone.core * 0.98);
      c.lockUntil = this.t + 0.12;
      c.kick = 1;
      c.hitAt = this.t;
      c.hitPerfect = perfect;
      const col = perfect ? C.lemon : stepColor(s, this.t);
      this.sfx.castHit(perfect ? 'perfect' : 'good', K.row, s);
      if (!this.reduceMotion) {
        this.hitstopReq(perfect ? 0.09 : 0.05);
        this.flashAll = Math.max(this.flashAll, perfect ? 0.22 : 0.1);
        this.shake = Math.max(this.shake, (perfect ? 6 : 4) + s * 1.5);
        this.spawn(nx, ny, (perfect ? 34 : 18) + s * 8, { colors: perfect ? [C.lemon, '#fff', c.r.color] : [col, '#fff'], speed: (perfect ? 340 : 220) + s * 40, g: 0, life: 0.55 });
        this.ring(nx, ny, (perfect ? 70 : 40) + s * 12, col, 0.35, 4 + s);
        this.ring(c.px, c.py, R + 18 + s * 6, col, 0.4, 3);
        if (perfect) this.ring(nx, ny, 120 + s * 20, '#fff', 0.45, 2);
      }
      this.pop(nx, ny - 40, perfect ? 'PERFECT!' : 'GOOD', col, (perfect ? 20 : 16) + s * 3);
      if (stepUp) this.pop(c.px, Math.max(24, c.py - R - 22), `CAST ×${fmtMult(m)}`, stepColor(s, this.t), 14 + s * 2);
      if (perfect) this.econ.stat('perfects', 1);
      if (up) this.celebrate(s, `CAST CHAIN ×${fmtMult(m)}!`, { sub: t('arena.cast.steps', { n: steps }), color: stepColor(s, this.t), rainbow: s >= 5, x: c.px, y: c.py, kind: s % 2 ? 'card' : 'special' });
      return { base: (perfect ? 3 + c.charge : 2) * div, mult: m, at: { x: nx, y: ny }, fx: 'light' };
    }
    // a miss: CAST_GRAZE steps are taken away (not below 0), a small GRAZE still pays, the ring locks briefly
    const lost = K.steps - castSteps(K.half - CAST_GRAZE * 2);
    K.half = Math.max(K.half % 2, K.half - CAST_GRAZE * 2);
    K.steps = castSteps(K.half);
    K.stage = castStage(K.steps);
    K.row = 0;
    c.streak = 0;
    c.lockUntil = this.t + 0.25;
    this.sfx.castHit('miss', 0, Math.min(5, K.stage));
    this.pop(nx, ny - 40, 'GRAZE', C.dim, 14);
    if (lost > 0) this.pop(c.px, Math.max(24, c.py - R - 22), `CAST ×${fmtMult(castMult(K.steps))}`, C.dim, 14);
    return { base: Math.ceil(div), at: { x: nx, y: ny }, fx: 'light' };
  }

  drawCardBack(g, c, w, h) {
    roundRect(g, -w / 2, -h / 2, w, h, 10);
    g.fillStyle = '#231546';
    g.fill();
    g.strokeStyle = rarityColor(c.r.tier, this.t);
    g.lineWidth = 3;
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.lineWidth = 1;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(-w / 2 + 6, (i * h) / 8);
      g.lineTo(w / 2 - 6, (i * h) / 8 + h / 10);
      g.stroke();
    }
    g.fillStyle = rarityColor(c.r.tier, this.t);
    g.font = `${Math.round(h * 0.3)}px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('◆', 0, 0);
  }

  drawCard(g, c, w, h) {
    const border = rarityColor(c.r.tier, this.t);
    const name = c.equip ? c.name.slice(c.name.indexOf('/') + 1) : c.name;
    const glowAmt = 10 + c.r.tier * 5 + c.charge * 4 + (c.kick || 0) * 14;
    g.save();
    // Layered translucent outer strokes give the same neon card aura without per-frame 30-50px Gaussian shadowBlur
    roundRect(g, -w / 2, -h / 2, w, h, 10);
    g.strokeStyle = border;
    g.globalAlpha = 0.14;
    g.lineWidth = Math.min(20, 6 + glowAmt * 0.35);
    g.stroke();
    g.globalAlpha = 0.28;
    g.lineWidth = Math.min(11, 4 + glowAmt * 0.16);
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = '#150d2c';
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = border;
    g.stroke();
    if (c.charge > 0 || c.kick > 0) {
      g.globalAlpha = Math.min(0.4, c.charge * 0.06 + (c.kick || 0) * 0.15);
      g.fillStyle = c.r.color;
      g.fill();
      g.globalAlpha = 1;
    }
    g.restore();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `8px ${FONT_DISPLAY}`;
    g.fillStyle = border;
    g.fillText(c.r.label, 0, -h / 2 + 12);
    if (c.art && c.art.complete && c.art.naturalWidth) {
      // the equipment's own card art, whole pixels (pixel art stays sharp)
      const s = Math.round(h * 0.36);
      g.save();
      g.imageSmoothingEnabled = false;
      g.drawImage(c.art, -s / 2, -h * 0.14 - s / 2, s, s);
      g.restore();
    } else {
      g.font = `${Math.round(h * 0.25)}px ${FONT_DISPLAY}`;
      g.fillStyle = c.r.color;
      glyph(g, c.r.icon, 0, -h * 0.14);
    }
    if (c.skill) {
      // a skill's card: a second, gold frame inside, and its upgrades (+N) under the stars
      g.save();
      roundRect(g, -w / 2 + 5, -h / 2 + 5, w - 10, h - 10, 7);
      g.lineWidth = 1.5;
      g.strokeStyle = C.lemon;
      g.stroke();
      g.restore();
      if (c.skill.plus) {
        g.font = `8px ${FONT_MONO}`;
        g.fillStyle = C.mint;
        g.fillText(`+${c.skill.plus}`, w / 2 - 14, h / 2 - 9);
      }
    }
    if (c.equip) {
      const ec = c.equip.color || C.cyan;
      g.save();
      g.globalAlpha = 0.75;
      roundRect(g, -w / 2 + 5, -h / 2 + 5, w - 10, h - 10, 7);
      g.lineWidth = 1;
      g.strokeStyle = ec;
      g.stroke();
      g.globalAlpha = 1;
      // the emblem: the equipment's icon on a disc of its colour
      g.translate(-w / 2 + 11, -h / 2 + 11);
      g.beginPath();
      g.arc(0, 0, 8, 0, TAU);
      g.fillStyle = ec;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = '#150d2c';
      g.stroke();
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = '#150d2c';
      glyph(g, equipGlyph(c.equip.icon), 0, 1);
      g.restore();
    }
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = C.ink;
    g.fillText(fitText(g, name, w - 12), 0, h * 0.12);
    g.font = `8px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(fitText(g, c.label || '—', w - 12), 0, h * 0.23);
    g.font = `8px ${FONT_DISPLAY}`;
    g.fillStyle = C.lemon;
    g.fillText('★'.repeat(Math.min(7, Math.max(1, c.level))), 0, h / 2 - 20);
    g.font = `7px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`#${c.uses}`, 0, h / 2 - 9);
    if (c.isNew) {
      g.save();
      g.translate(w / 2 - 8, -h / 2 + 6);
      g.rotate(0.35);
      g.fillStyle = C.pink;
      g.fillRect(-18, -7, 36, 14);
      g.fillStyle = '#fff';
      g.font = `8px ${FONT_DISPLAY}`;
      g.fillText('NEW', 0, 1);
      g.restore();
    }
  }

  drawSummon(g, c, cw, ch) {
    const age = this.t - c.born;
    const k = clamp(age / (c.summonDur / (c.ts || 1)), 0, 1);
    const tier = c.fake && !c.fake.done ? c.fake.from : c.r.tier;
    const col = rarityColor(tier, this.t);
    if (tier >= 4) {
      g.globalAlpha = 0.3 * k;
      g.fillStyle = col;
      g.fillRect(c.px - cw * 0.3 * k, 0, cw * 0.6 * k, c.py);
      g.globalAlpha = 1;
    }
    g.save();
    g.translate(c.px, c.py);
    const rx = cw * 0.42 * ease(k);
    const ry = ch * 0.55 * ease(k);
    g.save();
    g.globalCompositeOperation = 'lighter';
    drawGlow(g, 0, 0, Math.max(4, ry * 1.45), col, 0.48);
    g.restore();
    g.globalAlpha = 0.35;
    g.fillStyle = col;
    g.beginPath();
    g.ellipse(0, 0, Math.max(1, rx), Math.max(1, ry), 0, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
    g.fillStyle = '#fff';
    g.beginPath();
    g.ellipse(0, 0, Math.max(1, rx * 0.3), Math.max(1, ry * 0.3), 0, 0, TAU);
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const a0 = this.t * (4 + i * 1.5);
      g.beginPath();
      g.ellipse(0, 0, Math.max(1, rx * (0.6 + i * 0.22)), Math.max(1, ry * (0.6 + i * 0.22)), 0, a0, a0 + Math.PI * 0.8);
      g.stroke();
    }
    if (tier >= 5) {
      for (let i = 0; i < 3; i++) {
        g.strokeStyle = `hsl(${(this.t * 200 + i * 120) % 360},100%,65%)`;
        g.beginPath();
        g.arc(0, 0, Math.max(1, ry * (1.1 + i * 0.25)), 0, TAU);
        g.stroke();
      }
    }
    g.restore();
  }

  drawReveal(g, c, cw, ch) {
    const age = (this.t - c.revealAt) * (c.ts || 1);
    const flipK = clamp(age / 0.18, 0, 1);
    const scaleX = Math.max(0.03, flipK < 0.5 ? 1 - flipK * 2 : (flipK - 0.5) * 2);
    const slamK = clamp((age - 0.18) / 0.12, 0, 1);
    const sc = age < 0.18 ? 1.25 : 1.25 - 0.25 * ease(slamK);
    const squash = age >= 0.18 && age < 0.36 ? Math.sin(clamp((age - 0.18) / 0.18, 0, 1) * Math.PI) * 0.12 : 0;
    g.save();
    g.translate(c.px, c.py - (age < 0.18 ? 18 : 18 * (1 - ease(slamK))));
    g.scale(scaleX * sc * (1 + squash), sc * (1 - squash));
    if (flipK < 0.5) this.drawCardBack(g, c, cw, ch);
    else this.drawCard(g, c, cw, ch);
    g.restore();
  }

  // the caster: rune ring with the active-reload needle, the card leaning into the stage
  drawCaster(g, c, cw, ch) {
    const el = this.t - c.workStart;
    const hot = c.phase === 'work' && el > 3;
    const col = hot ? C.orange : rarityColor(c.r.tier, this.t);
    const R = this.castRing();
    g.save();
    g.translate(c.px, c.py);
    g.save();
    g.rotate(this.t * (0.6 + c.charge * 0.15));
    g.strokeStyle = col;
    g.globalAlpha = hot ? 0.6 + 0.3 * Math.sin(this.t * 12) : 0.55;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(0, 0, R, 0, TAU);
    g.stroke();
    g.beginPath();
    g.arc(0, 0, R - 12, 0, TAU);
    g.stroke();
    g.fillStyle = col;
    g.font = `8px ${FONT_MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const runes = c._runes || (c._runes = Array.from(c.runes));
    const stepA = TAU / runes.length;
    for (let i = 0; i < runes.length; i++) {
      g.save();
      g.rotate(i * stepA);
      g.translate(0, -(R - 6));
      g.fillText(runes[i], 0, 0);
      g.restore();
    }
    g.restore();
    g.globalAlpha = 1;
    g.restore();
    // the card leans toward the stage and thrusts on every beat (a little smaller while it casts, so the
    // needle ring around it stays clear)
    g.save();
    g.translate(c.px + c.kick * 10, c.py + Math.sin(this.t * 3) * 2);
    g.rotate(0.06 + c.kick * 0.08);
    g.scale(0.8 + c.kick * 0.05, 0.8 + c.kick * 0.05);
    this.drawCard(g, c, cw, ch);
    if (c.phase === 'payoff' && !c.result.ok) {
      const k = clamp((this.t - c.payoffAt) / 0.35, 0, 1);
      roundRect(g, -cw / 2, -ch / 2, cw, ch, 10);
      g.globalAlpha = 0.7 * k;
      g.fillStyle = '#2a2540';
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = '#fff';
      g.lineWidth = 1.5;
      for (let i = 0; i < Math.ceil(k * c.cracks.length); i++) {
        g.beginPath();
        c.cracks[i].forEach(([px, py], j) => (j ? g.lineTo(-cw / 2 + px * cw, -ch / 2 + py * ch) : g.moveTo(-cw / 2 + px * cw, -ch / 2 + py * ch)));
        g.stroke();
      }
    }
    g.restore();
    // the needle game, over the card so nothing hides it
    this.drawNeedle(g, c, R);
    const lw = this.needleWidth(R);
    // a long run: a ring filling toward the next GRAND CAST stage
    const long = c.phase === 'work' && !c.result && el >= LONG_PULSE;
    if (long) {
      const i = c.grand || 0;
      const prev = i ? grandAt(i - 1) : 0;
      const k = clamp((el - prev) / (grandAt(i) - prev), 0, 1);
      g.save();
      g.translate(c.px, c.py);
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      g.beginPath();
      g.arc(0, 0, R + lw + 12, 0, TAU);
      g.stroke();
      g.strokeStyle = stepColor(Math.min(5, Math.ceil(i * 0.66)), this.t);
      g.beginPath();
      g.arc(0, 0, R + lw + 12, -Math.PI / 2, -Math.PI / 2 + TAU * k);
      g.stroke();
      g.restore();
    }
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const tags = [c.phase === 'work' ? (el < 10 ? `${el.toFixed(1)}s` : fmtSecs(el)) : 'RESOLVING'];
    if (c.grand) tags.push(`LV ${c.grand}`);
    if (this.tl.cast.steps > 0) tags.push(`CAST ×${fmtMult(castMult(this.tl.cast.steps))}`);
    if (c.charge > 0) tags.push(`${'◆'.repeat(Math.floor(c.charge))}${c.charge % 1 ? '◇' : ''}`);
    // the running time grows with the wait, so it can be read from across the room (or on a phone)
    const big = c.phase === 'work' && el >= 3;
    g.font = big ? `${Math.round(clamp(R * 0.32, 12, 17))}px ${FONT_DISPLAY}` : `9px ${FONT_MONO}`;
    g.fillStyle = big ? stepColor(Math.min(5, Math.ceil((c.grand || 0) * 0.66)), this.t) : hot ? C.orange : C.dim;
    g.fillText(tags.join('  '), c.px, Math.min(this.h - 34, c.py + R + lw + (long ? 30 : 18)));
    if (hot) {
      g.globalAlpha = 0.6 + 0.4 * Math.sin(this.t * 10);
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillText('OVERCHANNEL', c.px, c.py - R - 6);
      g.globalAlpha = 1;
    }
  }

  needleWidth(R) {
    return clamp(R * 0.17, 7, 13);
  }

  // the needle ring, drawn to read on a phone: a dark backing and a wide track; the zone glows brighter as the
  // needle comes near; the core is white-hot; the needle is a bar with a round head and a short trail; around it
  // a meter fills toward the next CAST CHAIN step; a hit flashes the whole ring
  drawNeedle(g, c, R) {
    const K = this.tl.cast;
    const s = K.stage;
    const lw = this.needleWidth(R);
    const col = stepColor(s, this.t);
    const d = Math.abs(((((c.needle - c.zone.a) % TAU) + TAU * 1.5) % TAU) - Math.PI);
    const near = clamp(1 - (d - c.zone.w / 2) / 0.9, 0, 1);
    const locked = this.t < c.lockUntil;
    const arc = (r, a0, a1) => {
      g.beginPath();
      g.arc(0, 0, r, a0, a1);
      g.stroke();
    };
    g.save();
    g.translate(c.px, c.py);
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,0.78)';
    g.lineWidth = lw + 7;
    arc(R, 0, TAU);
    g.strokeStyle = 'rgba(255,255,255,0.3)';
    g.lineWidth = lw;
    arc(R, 0, TAU);
    g.strokeStyle = C.lemon;
    g.globalAlpha = 0.5 + 0.5 * near;
    g.lineWidth = lw + 3 * near;
    arc(R, c.zone.a - c.zone.w / 2, c.zone.a + c.zone.w / 2);
    // Soft lemon halo arc behind the white-hot core replaces per-frame shadowBlur
    g.strokeStyle = C.lemon;
    g.globalAlpha = 0.32 + 0.25 * near;
    g.lineWidth = lw + 12 + 6 * near;
    arc(R, c.zone.a - c.zone.core / 2, c.zone.a + c.zone.core / 2);
    g.globalAlpha = 1;
    g.strokeStyle = '#fff';
    g.lineWidth = lw + 4;
    arc(R, c.zone.a - c.zone.core / 2, c.zone.a + c.zone.core / 2);
    // the CAST CHAIN meter around the outside: one slot per step of the stage (CAST_STAGE); a GOOD fills half a
    // slot, a PERFECT a whole one
    const inStage = (K.steps % CAST_STAGE) + (K.half % 2) * 0.5;
    const gap = 0.12;
    const span = TAU / CAST_STAGE - gap;
    g.lineWidth = 4;
    for (let i = 0; i < CAST_STAGE; i++) {
      const a0 = -Math.PI / 2 + (i / CAST_STAGE) * TAU + gap / 2;
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      arc(R + lw / 2 + 5, a0, a0 + span);
      const f = clamp(inStage - i, 0, 1);
      if (f > 0) {
        g.strokeStyle = col;
        arc(R + lw / 2 + 5, a0, a0 + span * f);
      }
    }
    // the needle: trail, a dark-outlined bar, a round head
    const dir = Math.sign(c.omega) || 1;
    for (let i = 3; i >= 1; i--) {
      const a = c.needle - dir * 0.08 * i;
      g.globalAlpha = 0.28 / i;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(Math.cos(a) * R, Math.sin(a) * R, lw * 0.6, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
    const x0 = Math.cos(c.needle) * (R - lw - 7);
    const y0 = Math.sin(c.needle) * (R - lw - 7);
    const x1 = Math.cos(c.needle) * (R + lw + 7);
    const y1 = Math.sin(c.needle) * (R + lw + 7);
    g.strokeStyle = '#0b0717';
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.strokeStyle = locked ? C.dim : '#fff';
    g.lineWidth = 4.5;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.fillStyle = locked ? C.dim : '#fff';
    g.strokeStyle = '#0b0717';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(Math.cos(c.needle) * R, Math.sin(c.needle) * R, lw * 0.75, 0, TAU);
    g.fill();
    g.stroke();
    // a hit: the ring flashes in the chain's colour
    const hk = c.hitAt ? (this.t - c.hitAt) / 0.25 : 1;
    if (hk < 1 && !this.reduceMotion) {
      g.globalAlpha = 1 - hk;
      g.strokeStyle = c.hitPerfect ? '#fff' : col;
      g.lineWidth = lw + 8;
      arc(R, 0, TAU);
    }
    g.restore();
  }

  drawTools(g) {
    const T = this.tl;
    const { h: H } = this;
    const { cw, ch } = this.cardSize();
    const box = this.stageBox();
    g.save();
    g.strokeStyle = 'rgba(143,132,184,0.16)';
    g.setLineDash([4, 6]);
    g.strokeRect(box.x, box.y, box.w, box.h);
    g.restore();
    const c = T.cur;
    if (c) this.drawGrand(g, c, false); // a long tool's growing spell, behind everything else
    if (c && c.act && (c.phase === 'work' || c.phase === 'payoff' || c.phase === 'exit')) {
      g.save();
      if (c.phase === 'exit') g.globalAlpha = 1 - clamp((this.t - c.exitAt) / (0.35 / c.ts), 0, 1);
      c.act.draw(g);
      g.restore();
    }
    if (c) {
      if (c.phase === 'summon') this.drawSummon(g, c, cw, ch);
      else if (c.phase === 'reveal') this.drawReveal(g, c, cw, ch);
      else if (c.phase === 'work' || c.phase === 'payoff') {
        this.drawCaster(g, c, cw, ch);
        this.drawGrand(g, c, true);
      }
      else if (c.phase === 'exit' && c.result.ok) {
        const k = clamp((this.t - c.exitAt) / (0.35 / c.ts), 0, 1);
        g.save();
        g.translate(c.px + (22 + T.inv.length * 24 - c.px) * ease(k), c.py + (H - 20 - c.py) * ease(k));
        g.scale(1 - 0.85 * k, 1 - 0.85 * k);
        this.drawCard(g, c, cw, ch);
        g.restore();
      }
    }
    // queued cards wait face-down, glowing their rarity (anticipation)
    T.queue.forEach((q, i) => {
      const x = 16 + i * 20;
      const y = 44 + Math.sin(this.t * 4 + i) * 2;
      const qc = rarityColor(q.r.tier, this.t);
      g.save();
      g.translate(x, y);
      roundRect(g, -7, -10, 14, 20, 3);
      g.strokeStyle = qc;
      g.globalAlpha = 0.28;
      g.lineWidth = 5;
      g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = '#231546';
      g.fill();
      g.strokeStyle = qc;
      g.lineWidth = 1.5;
      g.stroke();
      g.restore();
    });
    if (T.queue.length) {
      g.textAlign = 'left';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(`+${T.queue.length} QUEUED${c && c.ts > 1 ? ` · x${c.ts.toFixed(1)} SPEED` : ''}`, 16 + T.queue.length * 20, 47);
    }
    // deck
    T.inv.forEach((it, i) => {
      const x = 12 + i * 24;
      const y = H - 30;
      const a = ease((this.t - it.born) / 0.3);
      g.save();
      g.globalAlpha = a;
      g.translate(x + 10, y + 10 - (1 - a) * 20);
      roundRect(g, -10, -10, 20, 20, 4);
      g.fillStyle = '#1d1238';
      g.fill();
      g.strokeStyle = it.ok ? rarityColor(it.r.tier, this.t) : C.red;
      g.lineWidth = 1.5;
      g.stroke();
      if (it.skill && it.ok) {
        roundRect(g, -7, -7, 14, 14, 3);
        g.strokeStyle = C.lemon;
        g.lineWidth = 1;
        g.stroke();
      }
      g.fillStyle = it.ok ? it.r.color : C.red;
      g.font = `10px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      glyph(g, it.ok ? it.r.icon : '✗', 0, 1);
      g.restore();
    });
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.cyan;
    g.fillText('SKILL CAST', 12, 24);
    // what a tap does (the needle) is said under the arena (syncTapHint)
  }
}
