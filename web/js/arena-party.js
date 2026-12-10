// The ARENA's PARTY RAID, its story and its frame (Issue #8: moved from arena.js as they were): an orchestrator turn's
// stages (WAR ROOM, the deal, the gate, the march), the lanes and their heroes, the per-frame update and the layout of
// the field and the war table. arena.js adds these methods to Arena with mixin(Arena, ArenaParty): `this` is the Arena.
import { C } from './theme.js';
import { TAU, pick, clamp, FINALE, STAGE_INFO, numId, HERO_PALETTE, heroName, SHARE, textUnits, monsterOf, providerOfRef, providerOfLabel, PROVIDERS, hashOf, RUNE_GLYPHS } from './arena-common.js';
import { typeInfo, BUILTIN_TYPES } from './orch.js';
import { arenaNames } from './sponsors.js';
import { RANK_COLORS } from './radar.js';

export class ArenaParty {
  // ══ party mode (orchestrator) ═══════════════════════════════════════
  // One orchestrator turn is one continuous story on the 'party' scene, told in stages:
  //   plan    WAR ROOM: the planner reads the objective; its words are written on the scroll
  //           (the planner's own stream when party-ui.js can tap it, else the objective's words)
  //   deal    the plan's task cards are dealt onto the table, one per beat, in columns by level
  //   gate    AWAITING ORDERS: PARTY SELECT is open; empty slots pulse, heroes idle on the bench
  //   field   RAID FIELD: the cards turn into monsters and the heroes march in. One lane per
  //           task, grouped by phase; later phases stay fogged until their dependencies finish
  //   judge   JUDGEMENT: the reviewer stamps ✓/✗ and the score on every lane
  //   merge   MERGE TITAN: the winning branches feed a titan; the merge BOSS decides its fate
  //   finale  RAID CLEAR / PARTIAL / FAILED / ABORTED / CANCELLED, then the result screen
  // Why it looks like this:
  //  - Waiting must never look frozen. Occupied time feels shorter than empty time, and
  //    unexplained waits feel longest (Maister, "The Psychology of Waiting Lines"), so every wait
  //    says what it waits for (the plan, your orders, t1, your call, the judge), keeps moving and
  //    leaves something to click. Showing the work itself makes a wait feel worth it ("labor
  //    illusion", Buell & Norton): the planner's words on the scroll, every tool call as a skill.
  //  - Progress stays honest, as in the RAID: a monster never drops before its worker is done;
  //    player hits push it to a LAST STAND at most. While a worker is alive its HP bar keeps
  //    flowing backward ribs (animated ribbing makes a bar feel faster: Harrison et al.,
  //    "Rethinking the Progress Bar").
  //  - Readability first: one lane = one task = "who vs. what". Hero colour = provider, monster
  //    shape and colour = task type, one status glyph per lane, running lanes get the most room,
  //    and idle loops are de-synchronised so a row of heroes never moves like one machine.
  //  - Escalation follows real weight: auto-attacks (soft ticks) < a tool call (a named skill) <
  //    a task done (loot + jangle) < a phase cleared (celebration) < MERGED / RAID CLEAR.

  pmInfo() {
    const P = this.pm;
    if (P && P.stage === 'finale' && P.finale) {
      const f = FINALE[P.finale.status] || FINALE.done;
      return { label: `PARTY · ${f.title.replace(/!+$/, '')}`, color: f.color };
    }
    return (P && STAGE_INFO[P.stage]) || STAGE_INFO.plan;
  }

  pmStage(stage) {
    const P = this.pm;
    if (!P || P.stage === stage) return;
    P.stage = stage;
    P.stageAt = this.t;
    if (this.scene !== 'party') return;
    if (!this.pmQuiet) this.wipe = Math.max(this.wipe, 0.55);
    if (this.onScene) this.onScene('party', this.pmInfo());
  }

  pmLanes() {
    const P = this.pm;
    return P ? P.order.map((id) => P.lanes.get(id)).filter(Boolean) : [];
  }

  pmSort() {
    const P = this.pm;
    P.order.sort((a, b) => P.lanes.get(a).level - P.lanes.get(b).level || numId(a) - numId(b));
    P.order.forEach((id, i) => (P.lanes.get(id).idx = i));
  }

  // the lane of task `id` (created on first sight); info may carry type, title, level, dependsOn, writes
  pmLane(id, info = {}) {
    const P = this.pm;
    id = String(id);
    let L = P.lanes.get(id);
    if (!L) {
      L = { id, type: 'implement', title: '', level: 0, deps: [], writes: true, status: 'pending', idx: P.order.length, hero: null, ghost: null, plan: null, mon: null, verdict: null, wait: null, card: null, h: 0, y: 0, runSince: 0, locked: false, unlockAt: -9, blockAt: -9, benched: false, label: '', phase: Math.random() * TAU, rank: null };
      P.lanes.set(id, L);
      P.order.push(id);
    }
    if (info.type) L.type = String(info.type);
    if (info.title != null) L.title = String(info.title);
    if (info.level != null) L.level = Number(info.level) || 0;
    if (Array.isArray(info.dependsOn)) L.deps = info.dependsOn.map(String);
    if (info.writes != null) L.writes = !!info.writes;
    L.tp = typeInfo(L.type, P.catalog);
    const def = monsterOf(L.type);
    if (!L.mon) L.mon = { name: def.name, shape: def.shape, color: L.tp.color, dealt: 0, inflight: 0, shown: 1, flash: 0, kx: 0, kv: 0, flinch: 0, shield: 0, dead: false, deadAt: 0, laugh: -9, phase: Math.random() * TAU, morphAt: null, morphed: false, sponsor: (P.named && P.named[L.idx]) || null };
    else if (!L.mon.dead) Object.assign(L.mon, { name: def.name, shape: def.shape, color: L.tp.color });
    this.pmSort();
    return L;
  }

  pmHero({ ref = null, label = '', attempt = 1 } = {}) {
    const provider = providerOfRef(ref) || providerOfLabel(label);
    const look = PROVIDERS[provider] || { color: HERO_PALETTE[hashOf(ref || label) % HERO_PALETTE.length], glyph: '◆' };
    return { ref, label, provider, color: look.color, glyph: look.glyph, name: heroName(label, ref), attempt, state: 'idle', enterAt: -9, phase: Math.random() * TAU, atkT: 0.16 + Math.random() * 0.35, dashT: 0.7 + Math.random() * 1.2, dx: 0, afterimages: [], buffs: new Map(), buffFlash: 0, cheer: 0, swingAt: -9, hurt: 0, tokens: 0, mana: 0, note: '', noteAt: -9, noteColor: C.ink, skill: null, koAt: -9, goneAt: -9, waitAt: -9 };
  }

  // who is planned for a lane: formation slots (modelRef), member labels, later the dispatch itself
  pmPlanHero(L, plan) {
    const prev = L.plan || {};
    L.plan = { ref: plan.ref || prev.ref || null, label: plan.label || prev.label || '' };
    if (/🪑/.test(L.plan.label) && !plan.ref) L.benched = true; // every candidate was benched
    if (L.benched && !plan.ref) return;
    if (!L.hero) {
      if (this.pm.marched) {
        L.hero = this.pmHero(L.plan);
        L.hero.enterAt = this.t;
      }
      return;
    }
    if (L.hero.state !== 'idle' && L.hero.state !== 'fight') return;
    const f = this.pmHero(L.plan);
    Object.assign(L.hero, { ref: f.ref, label: f.label, provider: f.provider, color: f.color, glyph: f.glyph, name: f.name });
  }

  pmTypeFromLabel(label) {
    const icon = String(label || '').split(' ')[0];
    const tp = (this.pm.catalog || []).find((x) => x.icon === icon) || BUILTIN_TYPES.find((x) => x.icon === icon);
    return tp ? tp.id : 'implement';
  }

  // orch.start: the WAR ROOM opens
  partyStart(run = {}) {
    this.armory.clear();
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    this.pm = {
      run,
      objective: String(run.objective || ''),
      authority: Number(run.authority) || 2,
      isolation: run.isolation || '',
      stage: 'plan',
      stageAt: this.t,
      born: this.t,
      done: false,
      lanes: new Map(),
      order: [],
      // a sponsor's name on each lane's monster, one name per lane while they last (sponsors.js)
      named: arenaNames(`${run.id || ''}${run.objective || ''}`),
      catalog: null,
      deck: [],
      nextDeal: 0,
      dealN: 0,
      swept: [],
      gate: null,
      gateWanted: false,
      bench: [],
      ink: { buf: '', seen: new Map(), pending: [], lines: [], cur: '', word: null, acc: 0, ideas: 0, energy: 0, glow: 0, doodle: 0 },
      runes: [],
      runeT: 0,
      marched: false,
      marchWanted: false,
      marchAt: -9,
      slamAt: -9,
      slam: null,
      phaseDone: {},
      shots: [],
      judge: null,
      stampQ: [],
      nextStamp: 0,
      titan: null,
      noMerge: false,
      integrator: null,
      finale: null,
      sparkQ: [],
      nextSpark: 0,
      doneCount: 0,
      lastEvent: this.t,
      cancelled: null,
    };
    this.pmInitFx(this.pm);
    this.pmInk(`${this.pm.objective} `);
    this.lockUntil = 0;
    this.queued = null;
    if (this.scene === 'party') {
      this.wipe = 1;
      if (this.onScene) this.onScene('party', this.pmInfo());
    } else this.setScene('party');
    if (!this.pmQuiet) this.sfx.warRoom();
  }

  // orchestrator events (orch.* and the approvals) → the party arena
  orchEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'orch.start') {
      this.partyStart(ev.run || {});
      return;
    }
    const P = this.pm;
    if (!P) return;
    P.lastEvent = this.t;
    switch (ev.type) {
      case 'orch.plan':
        this.pmPlan(ev);
        break;
      case 'orch.party.request':
        this.pmGate(ev.gate || {});
        break;
      case 'orch.party.resolved':
        this.pmResolved(ev);
        break;
      case 'orch.party':
        this.pmAuto(ev);
        break;
      case 'orch.task':
        this.pmTask(ev);
        break;
      case 'orch.dispatch.end':
        this.pmDispatchEnd(ev);
        break;
      case 'orch.review':
        this.pmReview();
        break;
      case 'orch.verdict':
        this.pmVerdict(ev);
        break;
      case 'orch.merge':
        this.pmMerge(ev);
        break;
      case 'orch.end':
        this.pmEnd(ev);
        break;
      case 'approval.request':
      case 'approval.resolved':
      case 'approval.auto':
        this.pmApproval(ev);
        break;
      default:
        break;
    }
  }

  // every party-relevant session event: live (main.js), catch-up, and the simulation
  partyFeed(ev) {
    if (!ev) return;
    if (ev.type === 'workflow.start') this.workflowStart(ev.workflow || {});
    else if (ev.type === 'workflow.update') this.workflowUpdate(ev);
    else if (ev.type === 'workflow.end') this.workflowEnd(ev);
    else if (ev.type === 'dev.planner') this.plannerDelta(ev.ev && ev.ev.text);
    else this.orchEvent(ev);
  }

  // joining a session mid-RAID: rebuild the party from the backlog without effects, then settle
  // every animation so the arena opens on the right stage. false = nothing (left) to show.
  orchRestore(events = []) {
    const i = events.findIndex((e) => e && e.type === 'orch.start');
    if (i < 0 || events.some((e) => e && e.type === 'orch.end')) return false;
    this.pmQuiet = true;
    try {
      for (const ev of events.slice(i)) this.partyFeed(ev);
      this.pmSettle();
    } finally {
      this.pmQuiet = false;
    }
    return true;
  }

  pmSettle() {
    const P = this.pm;
    if (!P) return;
    while (P.deck.length) {
      const L = P.lanes.get(P.deck.shift());
      if (L) L.card = { at: -9, landed: true };
    }
    if (P.marchWanted) this.pmMarch();
    if (P.gateWanted && P.stage === 'deal') this.pmStage('gate');
    for (const L of this.pmLanes()) {
      if (L.hero) L.hero.enterAt = -9;
      if (L.ghost) L.ghost.goneAt = -9;
      L.unlockAt = -9;
      L.locked = this.pmLocked(L);
      const M = L.mon;
      if (!M) continue;
      M.morphAt = -9;
      M.morphed = true;
      if (M.dead) M.deadAt = -9;
      else if (L.status === 'running') M.dealt = Math.min(SHARE * 0.95, this.pmTarget(L));
      M.shown = this.pmFrac(L);
    }
    while (P.stampQ.length) this.pmStamp(P.stampQ.shift());
    P.slamAt = -9;
    P.marchAt = -9;
    if (P.titan) P.titan.at = -9;
    if (P.judge) P.judge.at = -9;
    this.pops = [];
    this.parts = [];
    this.rings = [];
  }

  // ── WAR ROOM: the planner's words on the scroll ──
  pmInk(text) {
    const I = this.pm.ink;
    I.buf += String(text || '');
    this.harvestWords(I);
  }

  // the planner's own transcript (party-ui.js tapPlanner taps its dispatch stream; the replay carries it)
  plannerDelta(text) {
    const P = this.pm;
    if (!P || !text || P.stage !== 'plan') return;
    P.ink.energy = Math.min(1, P.ink.energy + String(text).length * 0.01);
    this.pmInk(text);
  }

  // cards on the table fly off (a replan), then the lanes start over
  pmSweep() {
    const P = this.pm;
    const tb = this.pmTable();
    P.swept = this.pmLanes()
      .filter((L) => L.card)
      .map((L) => ({ L, x: L.cx, y: L.cy, w: tb.cw, h: tb.ch, at: this.t }));
    P.lanes = new Map();
    P.order = [];
    P.deck = [];
  }

  pmPlan(ev) {
    const P = this.pm;
    const tasks = Array.isArray(ev.tasks) ? ev.tasks : [];
    if (P.lanes.size && !P.marched) this.pmSweep();
    for (const x of tasks) if (x && x.id != null) this.pmLane(x.id, x);
    P.summary = String(ev.summary || '');
    P.deck = this.pmLanes()
      .filter((L) => !L.card)
      .map((L) => L.id);
    P.nextDeal = this.t + (this.pmQuiet ? 0 : 0.35);
    if (P.stage === 'plan') this.pmStage('deal');
  }

  pmGate(gate) {
    const P = this.pm;
    if (Array.isArray(gate.catalog) && gate.catalog.length) {
      P.catalog = gate.catalog;
      for (const L of this.pmLanes()) this.pmLane(L.id, {});
    }
    if (!P.lanes.size && Array.isArray(gate.tasks)) {
      for (const x of gate.tasks) if (x && x.id != null) this.pmLane(x.id, x);
      P.deck = this.pmLanes()
        .filter((L) => !L.card)
        .map((L) => L.id);
    }
    P.gate = { at: this.t, slots: new Map() };
    for (const s of gate.slots || []) if (s && s.taskId != null && s.modelRef) P.gate.slots.set(String(s.taskId), this.pmHero({ ref: s.modelRef }));
    const models = ((gate.roster && gate.roster.models) || []).filter((m) => m && m.ready && !m.benched);
    P.bench = models.slice(0, 7).map((m) => {
      const h = this.pmHero({ ref: m.modelRef });
      h.name = heroName(` · ${m.label || ''}`, m.modelRef);
      return h;
    });
    P.gateWanted = true;
    if (P.stage === 'plan') this.pmStage(P.deck.length ? 'deal' : 'gate');
    else if (!P.deck.length && P.stage === 'deal') this.pmStage('gate');
  }

  pmResolved(ev) {
    const P = this.pm;
    P.gateWanted = false;
    if (ev.action === 'start') this.pmMarch();
    else if (ev.action === 'replan') {
      P.gate = null;
      this.pmSweep();
      P.ink.lines = [];
      P.ink.cur = '';
      P.ink.word = null;
      this.pmStage('plan');
    } else if (ev.action === 'cancel') {
      P.gate = null;
      P.cancelled = this.t;
    }
  }

  // orch.party (Ⅰ AUTO): the slots say who fights what; a task with no slot gets an empty chair
  pmAuto(ev) {
    const P = this.pm;
    for (const x of ev.tasks || []) if (x && x.id != null) this.pmLane(x.id, x);
    const slotted = new Set();
    for (const s of ev.slots || []) {
      const L = s && s.taskId != null && P.lanes.get(String(s.taskId));
      if (!L || !s.modelRef) continue;
      slotted.add(L.id);
      this.pmPlanHero(L, { ref: s.modelRef });
    }
    for (const L of this.pmLanes()) if (!slotted.has(L.id) && !(L.plan && L.plan.ref)) L.benched = true;
    P.deck = P.deck.filter((id) => P.lanes.has(id));
    for (const L of this.pmLanes()) if (!L.card && !P.deck.includes(L.id)) P.deck.push(L.id);
    this.pmMarch();
  }

  // the party marches in: cards fly to the right and become monsters, heroes run in from the left
  pmMarch() {
    const P = this.pm;
    if (P.marched) return;
    if (P.deck.length && !this.pmQuiet) {
      P.marchWanted = true; // let the deal finish first
      return;
    }
    P.marchWanted = false;
    P.marched = true;
    P.marchAt = this.t;
    P.gateWanted = false;
    this.pmTable(); // remember where every card lies, so it can fly from there
    const lanes = this.pmLanes();
    lanes.forEach((L, i) => {
      if (!L.card) L.card = { at: -9, landed: true };
      if (!L.hero && !L.benched) {
        L.hero = this.pmHero(L.plan || {});
        L.hero.enterAt = this.t + 0.25 + i * 0.12;
        if (L.status === 'running') L.hero.state = 'fight';
      }
      if (L.mon) L.mon.morphAt = this.t + 0.1 + i * 0.07;
    });
    P.slamAt = this.t + 0.95 + lanes.length * 0.12;
    this.pmStage('field');
    if (!this.pmQuiet) this.sfx.march(lanes.length);
  }

  // workflow.start (party): phases → levels, member labels → who fights
  pmWorkflow(wf) {
    const P = this.pm;
    P.wfId = wf.id || P.wfId;
    let li = 0;
    for (const p of wf.phases || []) {
      const members = p.members || [];
      if (p.id === 'REVIEW' || p.id === 'MERGE' || members.every((m) => String(m.id).startsWith('@'))) continue;
      const level = /^L\d+$/.test(String(p.id)) ? Number(String(p.id).slice(1)) : li;
      li++;
      for (const m of members) {
        const label = String(m.label || '');
        const info = { level };
        if (!P.lanes.has(String(m.id))) info.type = this.pmTypeFromLabel(label);
        const L = this.pmLane(m.id, info);
        L.label = label;
        this.pmPlanHero(L, { label });
      }
    }
    this.pmMarch();
  }

  pmWorkflowUpdate(ev) {
    const P = this.pm;
    P.lastEvent = this.t;
    if (!ev.memberId) {
      const pid = String(ev.phaseId || '');
      if (/^L\d+$/.test(pid) && (ev.status === 'done' || ev.status === 'failed') && !P.phaseDone[pid]) {
        P.phaseDone[pid] = ev.status;
        this.pmPhaseClear(Number(pid.slice(1)), ev.status);
      }
      if (pid === 'MERGE' && ev.status === 'running') this.pmTitanRise();
      return;
    }
    if (ev.memberId === '@review') {
      if (ev.status === 'running') this.pmReview();
      return;
    }
    if (ev.memberId === '@merge') {
      if (ev.status === 'running') this.pmTitanRise(ev.note);
      return;
    }
    const L = P.lanes.get(String(ev.memberId));
    if (!L) return;
    if (ev.tokens) this.pmTokens(L, Number(ev.tokens) || 0);
    const note = String(ev.note || '');
    if (note && ev.status === 'running') {
      if (note.startsWith('✦')) this.pmSkill(L, note.replace(/^✦\s*/, ''));
      else if (note.startsWith('✗')) this.pmHurt(L, note);
      else if (!note.startsWith('↻')) this.pmNote(L, note, C.ink);
    }
    if (ev.status === 'running' && L.status === 'pending') this.pmTask({ taskId: L.id, status: 'dispatched', attempt: 1 });
  }

  pmWorkflowEnd() {
    if (this.pm) this.pm.wfDone = true;
  }

  // a phase is over: the bigger beat between a task and the whole RAID
  pmPhaseClear(level, status) {
    const P = this.pm;
    if (this.pmQuiet || status !== 'done') return;
    const lanes = this.pmLanes().filter((L) => L.level === level);
    if (!lanes.some((L) => L.status === 'completed')) return;
    const levels = [...new Set(this.pmLanes().map((L) => L.level))].sort((a, b) => a - b);
    const n = levels.indexOf(level) + 1;
    const y = lanes.reduce((a, L) => a + L.y + L.h / 2, 0) / lanes.length;
    const lead = lanes.find((L) => L.hero && L.status === 'completed') || lanes[0];
    this.pmJolt(26, { zoom: 0.065, rot: 0.022, flash: 0.34, stop: 0.08 });
    this.pmTriggerCutin(lead, `PHASE ${n} CLEAR!!`, levels.length > 1 ? `PHASE ${n} / ${levels.length}` : 'ALL LANES CLEARED', 2);
    this.celebrate(2, 'PHASE CLEAR!', { sub: `PHASE ${n}${levels.length > 1 ? ` / ${levels.length}` : ''}`, color: C.mint, x: this.w / 2, y, kind: 'raid' });
    this.ring(this.w / 2, y, this.w * 0.45, C.mint, 0.55, 6);
    if (P.doneCount) this.pmUnlockFx();
  }

  pmUnlockFx() {
    const P = this.pm;
    for (const L of this.pmLanes()) {
      const lk = this.pmLocked(L);
      if (L.locked && !lk && L.status === 'pending') {
        L.unlockAt = this.t;
        this.sfx.unlock();
        // dependency hand-off: completed dependency heroes fire a buff beam to the unlocked lane
        if (!this.pmQuiet && L.hero) {
          for (const d of L.deps) {
            const D = P.lanes.get(d);
            if (D && D.hero && D.status === 'completed') {
              this.pmBuffAlly(D, L, 'atk', 10);
              this.pmApplyBuff(L, 'sync', 10, false);
              break;
            }
          }
        }
      }
      L.locked = lk;
    }
  }

  // ── per frame (background: true skips visual-only runes/dashes/beams/waves when ARENA is off-screen) ──
  pmUpdate(dt, { background = false } = {}) {
    const P = this.pm;
    const t = this.t;
    const W = this.w;
    const H = this.h;
    // the war table stays up until the party marches (a cancelled RAID ends on the table)
    const war = P.stage === 'plan' || P.stage === 'deal' || P.stage === 'gate' || !P.marched;
    // drifting runes over the war table
    if (war && dt > 0 && !background) {
      P.runeT -= dt * Math.max(0.25, this.density);
      if (P.runeT <= 0 && P.runes.length < 28) {
        P.runeT = 0.26 + Math.random() * 0.3;
        P.runes.push({ x: Math.random() * W, y: H * (0.5 + Math.random() * 0.45), vx: (Math.random() - 0.5) * 8, vy: -(8 + Math.random() * 14), born: t, life: 3 + Math.random() * 2.5, ch: pick(RUNE_GLYPHS), color: pick([C.grape, C.cyan, C.pink, C.lemon]), size: 9 + Math.random() * 5, spin: (Math.random() - 0.5) * 1.2 });
      }
      if (!this.pmQuiet && Math.random() < dt * 0.7 * this.density) this.sfx.crackle();
    }
    for (let i = P.runes.length - 1; i >= 0; i--) {
      const r = P.runes[i];
      r.x += r.vx * dt;
      r.y += r.vy * dt;
      if (t - r.born > r.life) P.runes.splice(i, 1);
    }
    // the quill writes the planner's words; with nothing new it keeps doodling
    const I = P.ink;
    I.energy *= Math.pow(0.6, dt);
    I.glow = Math.max(0, I.glow - dt * 1.5);
    if (P.stage === 'plan' && dt > 0) {
      const maxU = Math.max(14, (this.pmScroll().w - 44) / 6.6);
      if (!I.word && I.pending.length) {
        I.word = { text: I.pending.shift(), i: 0 };
        if (I.cur && textUnits(I.cur) + textUnits(I.word.text) + 2 > maxU) {
          I.lines.push(I.cur);
          I.cur = '';
          if (I.lines.length > 3) I.lines.shift();
        }
      }
      if (I.word) {
        I.doodle = 0;
        I.acc += dt * (15 + I.energy * 25);
        while (I.acc >= 1 && I.word) {
          I.acc -= 1;
          I.word.i++;
          if (!this.pmQuiet && !background) this.sfx.quill();
          if (I.word.i >= Array.from(I.word.text).length) {
            I.cur += (I.cur ? '  ' : '') + I.word.text;
            I.word = null;
            I.ideas++;
            I.glow = 1;
            if (!this.pmQuiet && !background) {
              const c = this.pmCrystal();
              for (let k = 0; k < 4; k++) this.inward(c.x, c.y, 50, pick([C.grape, C.cyan, C.lemon]), 0.45, 1.6);
            }
          }
        }
      } else {
        I.doodle += dt * 0.32;
        if (I.doodle > 1.3) I.doodle = 0;
        if (!this.pmQuiet && !background && Math.random() < dt * 5) this.sfx.quill();
      }
    }
    // dealing: one card per beat; the gate / the march wait for the deck
    if (P.deck.length && t >= P.nextDeal) {
      const L = P.lanes.get(P.deck.shift());
      if (L) {
        L.card = { at: t, landed: false };
        P.dealN++;
        if (!this.pmQuiet) this.sfx.cardDeal(P.dealN);
      }
      P.nextDeal = t + (P.authority === 1 || P.marchWanted ? 0.11 : 0.19);
    }
    if (!P.deck.length) {
      if (P.marchWanted) this.pmMarch();
      else if (P.gateWanted && P.stage === 'deal' && t >= P.nextDeal + 0.25) this.pmStage('gate');
    }
    if (war) {
      this.pmTable();
      for (const L of this.pmLanes()) {
        if (!L.card || L.card.landed || t < L.card.at + 0.3) continue;
        L.card.landed = true;
        if (!this.pmQuiet) this.spawn(L.cx, L.cy + 10, 6, { colors: ['rgba(255,255,255,0.6)', C.grape], speed: 70, g: 0, life: 0.35, size: 1.5, angle: 0, spread: TAU });
      }
    }
    if (war) return;

    // ── the field ──
    this.pmLayout(dt);
    const lanes = this.pmLanes();
    if (P.slamAt > 0 && t >= P.slamAt) {
      P.slamAt = -9;
      P.slam = { text: 'RAID START!', color: C.lemon, at: t };
      if (!this.pmQuiet) {
        this.sfx.raidHorn();
        this.pmJolt(18, { zoom: 0.045, flash: 0.22 });
      }
    }
    const liveN = lanes.filter((L) => this.pmLive(L)).length;
    const rateScale = liveN >= 5 ? Math.sqrt(liveN / 3.5) : 1;
    let running = 0;
    for (const L of lanes) {
      const lk = this.pmLocked(L);
      if (L.locked && !lk && L.status === 'pending' && P.stage === 'field' && !this.pmQuiet) {
        L.unlockAt = t;
        this.sfx.unlock();
      }
      L.locked = lk;
      const M = L.mon;
      if (M) {
        if (M.morphAt != null && !M.morphed && t >= M.morphAt + 0.45) {
          M.morphed = true;
          if (!this.pmQuiet && dt > 0) {
            const g = this.pmGeo(L);
            this.spawn(g.mx, g.mid, 12, { colors: [M.color, '#fff'], speed: 160, g: 0, life: 0.4 });
          }
        }
        const a = -260 * M.kx - 14 * M.kv; // knockback spring
        M.kv += a * dt;
        M.kx += M.kv * dt;
        M.flash = Math.max(0, M.flash - dt * 7);
        M.flinch = Math.max(0, M.flinch - dt * 5);
        M.shield = Math.max(0, M.shield - dt * 3);
        M.shown += (this.pmFrac(L) - M.shown) * Math.min(1, dt * 2.2);
      }
      const Hh = L.hero;
      if (!Hh) continue;
      Hh.hurt = Math.max(0, Hh.hurt - dt * 3);
      Hh.mana = Math.max(0, Hh.mana - dt * 0.12);
      if (!this.pmLive(L)) continue;
      running++;
      if (Hh.state !== 'fight' || t < Hh.enterAt + 0.75 || dt <= 0) continue;
      if (background) {
        // off screen: keep honest HP bar progressing smoothly without spawning beams, slashes, or afterimages
        if (M && !M.dead) {
          const target = Math.min(SHARE * 0.95, this.pmTarget(L));
          if (M.dealt < target) M.dealt += (target - M.dealt) * Math.min(1, dt * 1.5);
        }
        continue;
      }
      const haste = this.pmHasBuff(Hh, 'haste') ? 1.75 : 1;
      // snappy lunge dashes with afterimage trail
      Hh.dashT = (Hh.dashT || 0.8) - dt * haste;
      if (Hh.dashT <= 0) {
        Hh.dashT = (0.9 + Math.random() * 0.9) * rateScale;
        this.pmDashHero(L);
      }
      // high-speed autonomous combat: flashy neon lasers + rapid slash waves (respecting honest HP cap)
      Hh.atkT -= dt * haste;
      if (Hh.atkT > 0) continue;
      Hh.atkT = (0.24 + Math.random() * 0.22) * rateScale;
      const room = SHARE * 0.95 - M.dealt - M.inflight;
      const dmg = Math.max(0, Math.min(room, Math.max(0, this.pmTarget(L) - M.dealt - M.inflight) * 0.35 + 1.5 + Math.random() * 2.5));
      const hasAtk = this.pmHasBuff(Hh, 'atk');
      if (Math.random() < (hasAtk ? 0.58 : 0.48)) {
        this.pmFireBeam(L, { color: Hh.color, width: hasAtk ? 6.5 : 4.8, dur: 0.22, dmg });
        if (hasAtk) this.pmFireBeam(L, { color: C.pink, width: 4.5, dur: 0.2, dmg: 0, silent: true });
      } else {
        Hh.swingAt = t;
        M.inflight += dmg;
        P.shots.push({ L, kind: 'wave', color: hasAtk ? C.lemon : Hh.color, born: t + 0.04, dur: 0.22, dmg, weight: 'light' });
      }
    }
    this.pmUpdateFx(dt, { background });
    // projectiles: slash waves, skills, mana
    for (let i = P.shots.length - 1; i >= 0; i--) {
      const s = P.shots[i];
      if (t - s.born < s.dur) continue;
      P.shots.splice(i, 1);
      if (s.kind === 'mana') {
        if (s.L.mon && !s.L.mon.dead && !this.pmQuiet) {
          const m = this.pmMonPos(s.L);
          this.spawn(m.x - m.R * 0.5, m.y, 2, { colors: [s.color, '#fff'], speed: 60, g: 0, life: 0.25, size: 1.5 });
        }
        continue;
      }
      const m = this.pmMonPos(s.L);
      this.pmImpact(s.L, { x: m.x - m.R * 0.45, y: m.y + (Math.random() - 0.5) * m.R * 0.6, dmg: s.dmg, weight: s.weight, kind: s.kind, by: 'hero', color: s.color });
    }
    if (P.shots.length > 160) P.shots.splice(0, P.shots.length - 160);
    // verdict stamps land one per beat; rank-up sparkles at the finale
    if (P.stampQ.length && t >= P.nextStamp) {
      this.pmStamp(P.stampQ.shift());
      P.nextStamp = t + 0.34;
    }
    if (P.sparkQ.length && t >= P.nextSpark) {
      const d = P.sparkQ.shift();
      P.nextSpark = t + 0.45;
      const L = lanes.find((x) => x.hero && x.hero.ref === d.modelRef && x.type === d.type) || lanes.find((x) => x.hero && x.hero.ref === d.modelRef);
      if (L && L.hero) {
        L.rank = { from: d.before.rank || '?', to: d.after.rank || '?', at: t };
        if (!this.pmQuiet) {
          const g = this.pmGeo(L);
          this.spawn(g.hx, g.feet - 30 * g.s, 18, { colors: [RANK_COLORS[L.rank.to] || C.lemon, '#fff'], speed: 200, g: 60, life: 0.8 });
          this.sfx.rankSparkle(P.sparkQ.length);
        }
      }
    }
    if (!background && P.integrator && !P.integrator.endAt && P.titan && Math.random() < dt * 2.5) {
      const tp = this.pmTitanPos();
      this.spawn(tp.x - tp.R * 0.6, tp.y + tp.R * 0.3, 3, { colors: [C.lemon, C.orange, '#fff'], speed: 160, g: 400, life: 0.4 });
      if (!this.pmQuiet) this.sfx.weapon('hammer', 'light');
    }
    this.pc.pop = Math.max(0, this.pc.pop - dt * 4);
    if (!this.wf) {
      if (background) {
        if (this.armory.items && this.armory.items.length) this.armory.update(dt);
      } else {
        this.armory.update(dt, (x, y, kind) => {
          if (Math.random() < 0.6) this.spawn(x, y, 1, { colors: kind === 'rocket' ? ['rgba(255,255,255,0.7)', C.dim] : [C.orange, C.lemon, C.red], speed: 30, g: kind === 'rocket' ? -30 : -60, life: kind === 'meteor' ? 0.6 : 0.35, size: kind === 'meteor' ? 4 : 2 });
        });
      }
    }
  }

  // lane rectangles: running lanes get the most room; with a BOSS dialog open the whole field
  // squeezes into the strip above it (the dialog covers the lower part of the arena)
  pmLayout(dt) {
    const P = this.pm;
    const lanes = this.pmLanes();
    if (!lanes.length) return;
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    const top = 34;
    const bottom = E ? Math.max(top + lanes.length * 13 + 8, this.h * 0.36 - 4) : this.h - 26;
    const levels = new Set(lanes.map((L) => L.level)).size;
    const gap = 4;
    const avail = Math.max(20, bottom - top - gap * (levels - 1));
    const field = P.stage === 'field';
    const wOf = (L) => {
      if (E && E.taskId === L.id) return 7;
      if (E) return L.wait || L.status === 'running' ? 1.6 : 1;
      if (!field) return 1;
      if (L.wait) return 3.4;
      if (L.status === 'running') return 3;
      if (L.locked) return 0.85;
      if (L.status === 'completed' || L.status === 'failed') return 1.15;
      return 1.3;
    };
    const ws = lanes.map(wOf);
    const sum = ws.reduce((a, b) => a + b, 0) || 1;
    // ease between layouts; snap when the canvas itself changed size
    const k = this.h !== P.layH || this.w !== P.layW ? 1 : dt > 0 ? Math.min(1, dt * 7) : 0;
    P.layH = this.h;
    P.layW = this.w;
    let y = top;
    let prev = null;
    lanes.forEach((L, i) => {
      if (prev != null && L.level !== prev) y += gap;
      prev = L.level;
      const target = Math.max(12, (avail * ws[i]) / sum);
      L.h = L.h > 0 ? L.h + (target - L.h) * k : target;
      L.y = y;
      y += L.h;
    });
  }

  // where things sit in a lane: hero feet, monster centre, scale
  pmGeo(L) {
    const h = L.h || 40;
    const s = clamp(h / 48, 0.38, 1.45);
    const mid = (L.y || 0) + h / 2;
    return { s, hx: 62 + 10 * s, mx: this.w - 40 - 24 * s, mid, feet: mid + 15 * s, R: clamp(h * 0.3, 6, 27) };
  }

  pmScroll() {
    const w = Math.min(this.w * 0.74, 470);
    const h = clamp(this.h * 0.4, 70, 150);
    return { x: (this.w - w) / 2, y: 40, w, h };
  }

  pmCrystal() {
    const S = this.pmScroll();
    return { x: this.w / 2, y: Math.min(this.h - 40, S.y + S.h + 34) };
  }

  // card positions on the war table: columns by level (+ REVIEW / MERGE ghosts when wide enough)
  pmTable() {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const lanes = this.pmLanes();
    const levels = [...new Set(lanes.map((L) => L.level))].sort((a, b) => a - b);
    const ghosts = W >= 440 ? 2 : 0;
    const cols = Math.max(1, levels.length) + ghosts;
    const top = 62;
    const bottom = H - (P.gateWanted || P.stage === 'gate' ? 88 : 34);
    const colW = (W - 20) / cols;
    const per = Math.max(1, ...levels.map((l) => lanes.filter((L) => L.level === l).length));
    const gap = 8;
    let cw = Math.min(86, colW - 14);
    let ch = cw * 1.3;
    const room = Math.max(30, bottom - top);
    if (ch * per + gap * (per - 1) > room) {
      ch = Math.max(26, (room - gap * (per - 1)) / per);
      cw = Math.min(cw, ch / 1.12);
    }
    levels.forEach((lv, c) => {
      const col = lanes.filter((L) => L.level === lv);
      const tot = col.length * ch + (col.length - 1) * gap;
      const y0 = top + Math.max(0, (room - tot) / 2);
      col.forEach((L, r) => {
        L.cx = 10 + colW * (c + 0.5);
        L.cy = y0 + r * (ch + gap) + ch / 2;
      });
    });
    this.pmTableSize = { cw, ch };
    return { cols, colW, cw, ch, levels, top, bottom, ghosts, gap };
  }
}
