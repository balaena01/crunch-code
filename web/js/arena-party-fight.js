// The ARENA's PARTY RAID fight (Issue #8: moved from arena.js as they were): dispatches, skills, defeats and KOs on the
// RAID FIELD, approvals on the field, the JUDGEMENT, the MERGE TITAN, the finale, and the player's attacks on the lanes.
// arena.js adds these methods to Arena with mixin(Arena, ArenaPartyFight): `this` is the Arena.
import { C, rarityOf, fmtBig } from './theme.js';
import { clamp, SHARE, TITAN_COLOR, FINALE, pick, WEIGHTS, fmtK, RUNE_GLYPHS, SPECIAL_INFO, DISPLAY } from './arena-common.js';
import { t } from './i18n.js';

export class ArenaPartyFight {
  // ── RAID FIELD: dispatches, skills, defeats ──
  pmTask(ev) {
    const P = this.pm;
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    const st = ev.status;
    if (st === 'dispatched') {
      if (ev.note === 'integrate') {
        P.integrator = { id: L.id, dispatchId: ev.dispatchId, at: this.t, endAt: null, hero: this.pmHero({ ref: ev.modelRef, label: L.label }) };
        P.integrator.hero.state = 'fight';
        this.pmTitanRise();
        return;
      }
      if (!P.marched) this.pmMarch();
      const attempt = Number(ev.attempt) || 1;
      const wasLocked = L.locked;
      L.dispatchId = ev.dispatchId || L.dispatchId;
      L.attempt = attempt;
      L.status = 'running';
      L.benched = false;
      L.locked = false;
      L.runSince = this.pmQuiet && ev.t ? this.t - clamp((Date.now() - ev.t) / 1000, 0, 1800) : this.t;
      const retry = attempt > 1 || (L.hero && (L.hero.state === 'ko' || L.hero.state === 'gone'));
      if (retry) {
        if (L.hero) {
          L.ghost = L.hero;
          L.ghost.goneAt = this.t;
        }
        L.hero = this.pmHero({ ref: ev.modelRef || (L.plan && L.plan.ref), label: ev.modelRef ? '' : L.label, attempt });
        L.hero.enterAt = this.t;
        L.hero.state = 'fight';
        if (L.mon) L.mon.laugh = -9;
        if (!this.pmQuiet) {
          const g = this.pmGeo(L);
          this.pop(g.hx + 30, g.mid - 10, `RETRY #${attempt}`, C.orange, 16);
          this.sfx.heroArrive();
          this.pmApplyBuff(L, 'atk', 10, false);
          this.pmApplyBuff(L, 'haste', 10, false);
          this.pmTriggerCutin(L, `COUNTER RETRY #${attempt}!`, L.title || L.id, 2);
        }
        return;
      }
      if (!L.hero && P.marched) {
        L.hero = this.pmHero({ ref: ev.modelRef, label: (L.plan && L.plan.label) || L.label });
        L.hero.enterAt = this.t;
      }
      if (L.hero) {
        if (ev.modelRef && L.hero.ref !== ev.modelRef) {
          const f = this.pmHero({ ref: ev.modelRef, label: (L.plan && L.plan.label) || L.label });
          Object.assign(L.hero, { ref: f.ref, provider: f.provider, color: f.color, glyph: f.glyph, name: f.name });
        }
        L.hero.state = 'fight';
        if (!this.pmQuiet && !P.startedCutin) {
          P.startedCutin = true;
          this.pmTriggerCutin(L, 'RAID ASSAULT!', L.title || P.objective || L.id, 1);
        }
      }
      if (wasLocked && !this.pmQuiet) {
        L.unlockAt = this.t;
        this.sfx.unlock();
      }
      return;
    }
    if (st === 'blocked') {
      L.status = 'blocked';
      L.blockAt = this.t;
      if (L.hero && L.hero.state !== 'ko') L.hero.state = 'idle';
      if (!this.pmQuiet) this.sfx.chainLock();
      return;
    }
    if (st === 'cancelled') {
      L.status = 'cancelled';
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'gone';
        L.hero.goneAt = this.t;
      }
      return;
    }
    if (st === 'completed') {
      if (L.mon && !L.mon.dead) this.pmDefeat(L, null);
      L.status = 'completed';
      if (L.hero && L.hero.state !== 'gone') L.hero.state = 'win';
      return;
    }
    if (st === 'failed' || st === 'timeout') {
      if (!L.dispatchId) L.benched = L.benched || !L.hero || !!(L.label && /🪑/.test(L.label));
      if (L.benched && L.hero && !L.dispatchId) L.hero = null; // never ran: an empty chair
      if (L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone') this.pmKO(L, st);
      L.status = 'failed';
      if (L.mon) L.mon.laugh = this.t;
    }
  }

  pmDispatchEnd(ev) {
    const P = this.pm;
    if (P.integrator && P.integrator.dispatchId === ev.dispatchId) {
      P.integrator.endAt = this.t;
      P.integrator.ok = ev.outcome === 'completed';
      return;
    }
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    if (ev.outcome === 'completed') this.pmDefeat(L, ev);
    else if (ev.outcome === 'failed' || ev.outcome === 'timeout') this.pmKO(L, ev.outcome);
    else if (L.hero && L.hero.state !== 'ko') {
      L.hero.state = 'gone';
      L.hero.goneAt = this.t;
    }
  }

  pmDefeat(L, ev) {
    const P = this.pm;
    const M = L.mon;
    if (!M || M.dead) return;
    M.dead = true;
    M.deadAt = this.t;
    M.dealt = SHARE;
    M.inflight = 0;
    L.status = 'completed';
    if (L.wait) L.wait = null;
    if (L.hero && L.hero.state !== 'gone') {
      L.hero.state = 'win';
      L.hero.winAt = this.t;
      L.hero.swingAt = this.t;
    }
    P.doneCount++;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    const x = g.mx;
    const y = g.mid;
    // real completion: blinding finisher super-laser + full lane enemy wipe + heavy jolt + ally victory buffs
    if (L.hero) this.pmFireBeam(L, { color: C.mint, width: 18, dur: 0.44, superBeam: true, silent: true });
    this.pmWipeLane(L, { color: C.mint, label: 'LANE WIPE', big: true });
    this.spawn(x, y, 48, { colors: [M.color, C.lemon, C.mint, '#fff'], speed: 360, g: 260, life: 0.85 });
    this.spawn(x, y, 24, { colors: ['#ffd23f', '#fff3a8'], speed: 320, g: 650, life: 1.3, kind: 'coin' });
    this.ring(x, y, 52 + 44 * g.s, M.color, 0.48, 6);
    this.ring(x, y, 30 + 26 * g.s, '#ffffff', 0.34, 4);
    this.pmJolt(24, { zoom: 0.06, rot: 0.02, flash: 0.3, stop: 0.075 });
    this.pop(x, y - g.R - 6, 'CLEAR!!', C.mint, 19);
    if (ev && ev.tokens) {
      const tok = (Number(ev.tokens.in) || 0) + (Number(ev.tokens.out) || 0);
      const sec = ev.ms ? ` · ${Math.round(ev.ms / 1000)}s` : '';
      if (tok) this.pop(x, y + g.R + 12, `${fmtK(tok)} tok${sec}`, C.dim, 11);
    }
    const sws = this.pmSfx();
    if (sws) sws.superLaser(1.1);
    this.sfx.monsterDown(P.doneCount);
    this.loot(Math.ceil(3 * this.econ.effect('dividend')), x, y, 6);
    this.pmHitChain(3);
    this.pmAddOverdrive(22, L);
    this.pmReleaseCharge('defeat', { x, y });
    // send victory buff beams to running teammates
    const allies = this.pmLanes().filter((A) => A.id !== L.id && this.pmLive(A));
    allies.slice(0, 2).forEach((ally, idx) => this.pmBuffAlly(L, ally, idx === 0 ? 'atk' : 'crit', 8.5));
    if (L.hero && this.t - P.cutinAt >= 2.6) this.pmTriggerCutin(L, 'LANE CLEAR!!', `✓ ${L.id} ${L.title || ''}`.trim(), 2);
  }

  pmKO(L, outcome) {
    const H = L.hero;
    if (!H || H.state === 'ko') return;
    H.state = 'ko';
    H.koAt = this.t;
    if (L.wait) L.wait = null;
    if (L.mon) L.mon.laugh = this.t;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    this.spawn(g.hx, g.feet - 14 * g.s, 22, { colors: [C.red, '#5a1020', H.color], speed: 240, g: 500, life: 0.75, kind: 'debris', size: 2.5 });
    this.ring(g.hx, g.feet - 14 * g.s, 36, C.red, 0.4, 4);
    this.pop(g.hx + 12, g.feet - 34 * g.s, outcome === 'timeout' ? 'TIME UP' : 'KO!', C.red, 18);
    this.pmJolt(18, { zoom: 0.04, flash: 0.22, stop: 0.06 });
    this.sfx.heroKO();
  }

  pmNote(L, text, color) {
    const H = L.hero;
    if (!H) return;
    H.note = String(text);
    H.noteAt = this.t;
    H.noteColor = color;
  }

  pmHurt(L, note) {
    const H = L.hero;
    if (!H) return;
    H.hurt = 1;
    this.pmNote(L, note, C.red);
    if (!this.pmQuiet) this.sfx.bark();
  }

  // a real tool call = a named skill: wind-up, a projectile in the tool's rarity colour, a chunk of HP
  pmSkill(L, text) {
    const H = L.hero;
    if (!H || H.state === 'ko' || H.state === 'gone') return;
    const name = String(text).split(/\s+/)[0] || '';
    const r = rarityOf(name);
    H.skill = { name, icon: r.icon, color: r.color, tier: r.tier, at: this.t };
    this.pmNote(L, text, r.color);
    if (this.pmQuiet) return;
    H.swingAt = this.t;
    const M = L.mon;
    if (!M || M.dead) return;
    const room = SHARE * 0.95 - M.dealt - M.inflight;
    const dmg = Math.max(0, Math.min(room, room * 0.16 + 10));
    M.inflight += dmg;
    const kind = r.tier >= 4 ? 'bolt' : r.tier >= 3 ? 'hammer' : r.tier >= 2 ? 'missile' : 'orb';
    // real tool call: thick super rail-laser sweeping 6-10 lane enemies + heavy rarity projectile + strong jolt
    const hc = this.pmHeroCenter(L);
    const tgt = this.pmPickLaneTarget(L);
    this.pmFireBeam(L, { color: r.color, width: 13 + r.tier, dur: 0.36, superBeam: true, silent: true });
    this.pmPierceLane(L, hc.x, hc.y, tgt.x, tgt.y, { width: 34, splash: 66, maxKills: 10, color: r.color, power: 2, big: true });
    this.pmJolt(14, { zoom: 0.034, flash: 0.14, stop: 0.04 });
    const sws = this.pmSfx();
    if (sws) sws.superLaser(0.95);
    this.pm.shots.push({ L, kind, color: r.color, born: this.t + 0.06, dur: 0.24, dmg, weight: 'heavy', tier: r.tier });
    this.sfx.heroSkill(r.tier);
    this.pmHitChain(2);
    this.pmAddOverdrive(10, L);
    // skilled cast shares HASTE with a live teammate
    const ally = this.pmLanes().find((A) => A.id !== L.id && this.pmLive(A));
    if (ally) this.pmBuffAlly(L, ally, 'haste', 7.5);
  }

  // streamed tokens = mana flowing from the hero into the fight
  pmTokens(L, tokens) {
    const H = L.hero;
    if (!H) return;
    const d = tokens - H.tokens;
    H.tokens = Math.max(H.tokens, tokens);
    if (d <= 0 || this.pmQuiet) return;
    H.mana = Math.min(1, H.mana + Math.min(0.5, d / 1500));
    const n = Math.min(5, 1 + Math.floor(Math.log2(1 + d / 40)));
    for (let i = 0; i < n; i++) this.pm.shots.push({ L, kind: 'mana', color: H.color, born: this.t + i * 0.07, dur: 0.5 + Math.random() * 0.25, dmg: 0, jit: Math.random() });
  }

  // honest progress: where the worker's HP chip should be by now (time and tokens), never the kill
  pmTarget(L) {
    const el = Math.max(0, this.t - (L.runSince || this.t));
    const tok = L.hero ? L.hero.tokens : 0;
    return SHARE * 0.9 * Math.max(1 - Math.exp(-el / 45), 1 - Math.exp(-tok / 6000));
  }

  pmFrac(L) {
    const M = L.mon;
    return M ? clamp(1 - M.dealt / SHARE, 0, 1) : 1;
  }

  pmLocked(L) {
    if (L.status !== 'pending') return false;
    const P = this.pm;
    if (L.deps.length) {
      return L.deps.some((d) => {
        const D = P.lanes.get(d);
        return D && D.status !== 'completed';
      });
    }
    const open = (D) => D.status === 'pending' || D.status === 'running';
    return L.level > 0 && this.pmLanes().some((D) => D.level < L.level && open(D));
  }

  pmLive(L) {
    return L.status === 'running' && !!L.mon && !L.mon.dead && !!L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone';
  }

  pmFighting() {
    const P = this.pm;
    if (!P || P.done || this.scene !== 'party' || P.stage !== 'field') return false;
    return this.pmLanes().some((L) => this.pmLive(L));
  }

  // ── approvals on the field ──
  pmApproval(ev) {
    const P = this.pm;
    const w = ev.worker;
    if (ev.tool === 'merge_worktree' && !w) {
      if (ev.type === 'approval.request') {
        this.pmTitanRise();
        P.titan.wait = { id: ev.id, at: this.t };
      } else if (P.titan) {
        P.titan.wait = null;
        if (ev.decision && ev.decision !== 'deny') P.titan.stagger = this.t;
      }
      return;
    }
    const L = w && w.taskId != null && P.lanes.get(String(w.taskId));
    if (!L) return;
    if (ev.type === 'approval.request') {
      L.wait = { id: ev.id, tool: ev.tool, risk: ev.risk, at: this.t };
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'wait';
        L.hero.waitAt = this.t;
      }
    } else if (ev.type === 'approval.resolved') {
      if (L.wait && L.wait.id === ev.id) this.pmUnwait(L, ev.decision);
    } else if (ev.type === 'approval.auto' && !this.pmQuiet) this.pmFlourish(L, ev.decision === 'deny' ? 'dodge' : 'parry', true);
  }

  pmUnwait(L, decision) {
    L.wait = null;
    if (L.hero && L.hero.state === 'wait') L.hero.state = L.status === 'running' ? 'fight' : 'idle';
    if (!this.pmQuiet) this.pmFlourish(L, decision === 'deny' ? 'dodge' : 'parry', false);
  }

  pmFlourish(L, kind, auto) {
    const g = this.pmGeo(L);
    const x = g.hx + 14 * g.s;
    const y = g.feet - 18 * g.s;
    if (kind === 'parry') {
      this.ring(x, y, 22 + 26 * g.s, C.lemon, 0.38, 4);
      this.spawn(x, y, auto ? 8 : 18, { colors: [C.lemon, '#fff'], speed: 230, g: 120, life: 0.45 });
      this.pop(x + 18, y - 16 * g.s, auto ? 'AUTO-PARRY' : 'PARRY!', C.lemon, auto ? 11 : 16);
      if (!auto) this.pmJolt(12, { zoom: 0.028, flash: 0.14 });
      this.pmApplyBuff(L, 'shield', 8, false);
      if (L.hero) L.hero.swingAt = this.t;
    } else {
      this.spawn(x, y, auto ? 6 : 14, { colors: [C.cyan, '#fff'], speed: 240, g: 0, life: 0.42, angle: Math.PI, spread: 0.9 });
      this.pop(x + 18, y - 16 * g.s, auto ? 'AUTO-DODGE' : 'DODGE', C.cyan, auto ? 11 : 15);
    }
  }

  // the BOSS dialog opened for a worker (or the merge): the boss stands on that lane, the field
  // squeezes into the strip above the dialog and keeps fighting
  pmEncounter(o) {
    const P = this.pm;
    if (o.auto) return; // the lane flourish comes with approval.auto
    const L = o.worker && o.worker.taskId != null ? P.lanes.get(String(o.worker.taskId)) : null;
    this.enc = { tool: o.tool, name: o.name, color: o.color, risk: o.risk, target: o.target, born: this.t, state: 'wait', resolvedAt: 0, decision: null, beatT: 0.2, auto: false, party: true, taskId: L ? L.id : null, titan: o.tool === 'merge_worktree' };
    if (L) {
      if (!L.wait) L.wait = { id: o.id, tool: o.tool, risk: o.risk, at: this.t };
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'wait';
        L.hero.waitAt = this.t;
      }
    }
    if (this.enc.titan) {
      this.pmTitanRise();
      if (!P.titan.wait) P.titan.wait = { id: o.id, at: this.t };
    }
    if (!this.pmQuiet) {
      this.pmJolt(o.risk === 'high' ? 14 : 9, { zoom: o.risk === 'high' ? 0.032 : 0.02, flash: 0.16 });
    }
  }

  pmEncounterDone(E, decision) {
    const P = this.pm;
    if (!P) return;
    const L = E.taskId && P.lanes.get(E.taskId);
    if (L && L.wait) this.pmUnwait(L, decision);
    if (E.titan && P.titan) {
      P.titan.wait = null;
      if (decision !== 'deny') P.titan.stagger = this.t;
    }
  }

  // ── JUDGEMENT ──
  pmReview() {
    const P = this.pm;
    if (P.judge) return;
    P.judge = { at: this.t, bonk: -9 };
    for (const L of this.pmLanes()) if (L.hero && (L.hero.state === 'fight' || L.hero.state === 'wait')) L.hero.state = 'idle';
    this.pmStage('judge');
    if (!this.pmQuiet) this.sfx.judgeAppear();
  }

  pmVerdict(ev) {
    const P = this.pm;
    if (!P.judge) this.pmReview();
    if (this.pmQuiet) this.pmStamp(ev);
    else P.stampQ.push(ev);
  }

  pmStamp(ev) {
    const P = this.pm;
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    L.verdict = { success: !!ev.success, score: ev.score, at: this.t };
    if (P.judge) P.judge.bonk = this.t;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    const x = this.w - 24;
    this.sfx.stamp(!!ev.success);
    this.pmJolt(ev.success ? 11 : 14, { zoom: 0.026, flash: ev.success ? 0.1 : 0.14 });
    this.ring(x, g.mid, 32, ev.success ? C.mint : C.red, 0.36, 4);
    if (ev.success) {
      this.spawn(x, g.mid, 10, { colors: ['#ffd23f', '#fff3a8'], speed: 200, g: 600, life: 1.0, kind: 'coin' });
      this.sfx.jangle(8, 0.3, 0.04, 0.06);
      this.loot(Math.ceil(5 * this.econ.effect('dividend')), x, g.mid, 4);
    } else this.spawn(x, g.mid, 10, { colors: [C.red, '#5a1020'], speed: 160, g: 500, life: 0.7, kind: 'debris', size: 2 });
  }

  // ── MERGE TITAN ──
  pmTitanRise(note) {
    const P = this.pm;
    if (!P.titan) {
      P.titan = { at: this.t, status: 'rising', wait: null, crack: 0, roarAt: -9, stagger: -9, shatterAt: null, wall: null, n: 0, commit: '' };
      if (!this.pmQuiet) {
        this.sfx.titanRise();
        this.pmJolt(11, { zoom: 0.024 });
      }
    }
    const m = /⛙\s*(\d+)/.exec(String(note || ''));
    if (m) P.titan.n = Number(m[1]);
    if (P.stage !== 'finale') this.pmStage('merge');
  }

  pmMerge(ev) {
    const P = this.pm;
    const st = ev.status;
    if (st === 'none') {
      P.noMerge = true;
      return;
    }
    this.pmTitanRise();
    const T = P.titan;
    T.status = st;
    if (st === 'pending') {
      T.n = (ev.tasks || []).length || T.n;
      return;
    }
    // written: a SAVE POINT's files went back into the folder (a folder that is not a git repository)
    if (st === 'merged' || st === 'written') {
      this.pmTitanShatter(ev);
      return;
    }
    T.wait = null;
    T.roarAt = this.t;
    if (st === 'conflict' || st === 'failed') T.crack = 1;
    if (st === 'blocked-dirty') T.wall = this.t;
    if (this.pmQuiet) return;
    const tp = this.pmTitanPos();
    const key = { denied: 'party.arena.denied', conflict: 'party.arena.conflict', 'blocked-dirty': 'party.arena.dirty', kept: 'party.arena.kept' }[st] || 'party.arena.mergeFailed';
    this.pop(tp.x, tp.y - tp.R - 10, t(key), st === 'denied' ? C.cyan : C.orange, 13);
    this.sfx.titanRoar();
    this.pmJolt(15, { zoom: 0.034, flash: 0.12 });
    this.ring(tp.x, tp.y, tp.R * 2.4, st === 'denied' ? C.cyan : C.orange, 0.6, 5);
  }

  pmTitanShatter(ev) {
    const P = this.pm;
    const T = P.titan;
    if (T.shatterAt != null) return;
    T.shatterAt = this.t;
    T.status = 'merged';
    T.wait = null;
    T.commit = String(ev.commit || '').slice(0, 7);
    if (this.pmQuiet) return;
    const tp = this.pmTitanPos();
    // converged golden mega-lasers from every winning hero shatter the MERGE TITAN
    const winners = this.pmLanes().filter((L) => L.hero && L.status === 'completed');
    winners.forEach((L) => this.pmFireBeam(L, { color: TITAN_COLOR, width: 22, dur: 0.56, superBeam: true, titan: true, silent: true }));
    if (winners.length) this.pmTriggerCutin(winners[0], 'MERGE BREAK!!', T.commit ? `COMMIT ${T.commit}` : 'BRANCHES MERGED', 3);
    this.spawn(tp.x, tp.y, 58, { kind: 'debris', colors: ['#2b3f66', '#4a6aa0', TITAN_COLOR], speed: 460, g: 800, life: 1.6, size: 4, w: tp.R, h: tp.R });
    this.spawn(tp.x, tp.y, 74, { colors: [TITAN_COLOR, C.lemon, '#fff'], speed: 500, g: 200, life: 1.15 });
    this.spawn(tp.x, tp.y, 44, { colors: ['#ffd23f', '#fff3a8'], speed: 400, g: 650, life: 1.6, kind: 'coin' });
    this.ring(tp.x, tp.y, tp.R * 3.5, TITAN_COLOR, 0.65, 9);
    this.ring(tp.x, tp.y, tp.R * 2.2, '#ffffff', 0.45, 6);
    this.pmJolt(34, { zoom: 0.085, rot: 0.03, flash: 0.55, stop: 0.12 });
    const sws = this.pmSfx();
    if (sws) sws.superLaser(1.4);
    this.sfx.titanShatter();
    this.celebrate(3, 'MERGED!', { sub: T.commit, color: TITAN_COLOR, x: tp.x, y: tp.y, kind: 'raid', award: 'merge' });
    this.loot(Math.ceil(15 * this.econ.effect('dividend')), tp.x, tp.y, 14);
    this.pmReleaseCharge('merge', { x: tp.x, y: tp.y });
  }

  pmTitanPos() {
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    if (E) {
      const R = Math.max(18, Math.min(this.h * 0.12, this.w * 0.1));
      return { x: this.w * 0.74, y: 30 + R * 1.15, R };
    }
    const R = Math.max(24, Math.min(this.h * 0.22, this.w * 0.15));
    return { x: this.w * 0.72, y: 34 + (this.h - 60) / 2, R };
  }

  // ── finale ──
  pmEnd(ev) {
    const P = this.pm;
    const s = ev.summary || {};
    const tasks = Array.isArray(s.tasks) ? s.tasks : [];
    const won = (x) => (x.verdict ? !!x.verdict.success : x.status === 'completed');
    const ok = tasks.filter(won).length;
    while (P.stampQ.length) {
      const v = P.stampQ.shift();
      const L = P.lanes.get(String(v.taskId));
      if (L) L.verdict = { success: !!v.success, score: v.score, at: this.t };
    }
    for (const x of tasks) {
      const L = P.lanes.get(String(x.id));
      if (L && x.verdict && !L.verdict) L.verdict = { success: !!x.verdict.success, score: x.verdict.score, at: this.t };
    }
    const status = FINALE[ev.status] ? ev.status : ok && ok === tasks.length ? 'done' : ok ? 'partial' : 'failed';
    P.finale = { at: this.t, status, ok, total: tasks.length, merge: s.merge || null, tokens: ev.tokens || null };
    for (const L of this.pmLanes()) {
      if (L.wait) L.wait = null;
      const H = L.hero;
      if (!H || H.state === 'ko' || H.state === 'gone') continue;
      H.state = L.verdict ? (L.verdict.success ? 'win' : 'idle') : L.status === 'completed' ? 'win' : 'idle';
      H.winAt = this.t + Math.random() * 0.3; // everyone hops at the finale
    }
    // rank-ups from this RAID's stats: a sparkle over each hero who earned one
    const ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
    P.sparkQ = (Array.isArray(s.statsDelta) ? s.statsDelta : []).filter((d) => d && d.before && d.after && (ORDER[d.after.rank] || 0) > (ORDER[d.before.rank] || 0));
    P.nextSpark = this.t + 0.9;
    P.cutin = null;
    P.crossfire = null;
    this.pmStage('finale');
    this.pmStartFinalBoss(P.finale);
    const T = this.pmStartTally(P.finale);
    if (this.pmQuiet) return;
    this.lockUntil = Math.max(this.lockUntil, this.t + T.span);
  }

  // ── player attacks on the field ──
  pmMonPos(L) {
    const g = this.pmGeo(L);
    return { x: g.mx + (L.mon ? L.mon.kx : 0), y: g.mid, R: g.R };
  }

  pmOnMon(m, x, y, frac = 0.85) {
    const dx = x - m.x;
    const dy = y - m.y;
    const d = Math.hypot(dx, dy);
    const lim = m.R * frac;
    return d > lim ? [m.x + (dx / d) * lim, m.y + (dy / d) * lim] : [x, y];
  }

  // the lane under the pointer, else the nearest lane with a fight on
  pmPickLane(x, y) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return null;
    const under = live.find((L) => y >= L.y && y <= L.y + L.h);
    if (under) return under;
    return live.reduce((a, b) => (Math.abs(b.y + b.h / 2 - y) < Math.abs(a.y + a.h / 2 - y) ? b : a));
  }

  pmClick(x, y, crit, repeat) {
    const P = this.pm;
    if (!P) return repeat ? null : { base: this.tapBase() };
    if (P.stage === 'gate' || (P.stage === 'deal' && P.gateWanted)) {
      // the table is the PARTY SELECT screen's handle: clicking it opens the screen again (and still pays)
      if (repeat) return null;
      if (this.onPartyClick) this.onPartyClick();
      return { base: this.tapBase() };
    }
    if (P.stage === 'plan' || P.stage === 'deal') {
      if (repeat) return null;
      let best = -1;
      let bd = 28 * 28;
      P.runes.forEach((r, i) => {
        const d = (r.x - x) ** 2 + (r.y - y) ** 2;
        if (d < bd) {
          bd = d;
          best = i;
        }
      });
      if (best >= 0) {
        const r = P.runes.splice(best, 1)[0];
        this.spawn(r.x, r.y, 14, { colors: [r.color, '#fff'], speed: 170, g: 0, life: 0.5 });
        this.sfx.pop();
        return { base: Math.ceil(3 * this.econ.effect('insight')) };
      }
      return { base: this.tapBase() };
    }
    // LUCKY DATA gold orb tap on the RAID FIELD
    if (P.stage === 'field' && P.orbs && P.orbs.length) {
      const orb = P.orbs.find((o) => Math.hypot(o.x - x, o.y - y) <= Math.max(24, o.r * 2.4));
      if (orb) {
        this.pmGrabOrb(orb);
        return { base: this.tapBase(), fx: 'light' };
      }
    }
    // hero cheer tap on the RAID FIELD
    if (P.stage === 'field' && !repeat) {
      const hl = this.pmHeroAt(x, y);
      if (hl) {
        this.pmCheerHero(hl);
        return { base: this.tapBase(), fx: 'light' };
      }
    }
    const L = P.stage === 'field' ? this.pmPickLane(x, y) : null;
    if (!L) return repeat ? null : { base: this.tapBase() }; // JUDGEMENT, MERGE TITAN, the finale: a plain strike
    if (repeat) this.pmFlurry(L, x, y);
    else this.pmSmash(L, x, y, crit);
    return null; // paid on impact
  }

  pmSmash(L, x, y, crit) {
    const m = this.pmMonPos(L);
    const [ix, iy] = this.pmOnMon(m, x, y);
    const dmg = 12 * this.econ.effect('drill') * (crit ? 4 : 1);
    const k = clamp(m.R / 20, 0.55, 1.1);
    this.armory.hammer({ x: m.x, y: m.y, R: m.R, ix, iy, size: (crit ? 1.7 : 1.3) * k, color: crit ? '#fff3a8' : C.lemon, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: crit ? 'ultra' : 'heavy', kind: 'hammer', by: 'player', color: C.lemon, crit }) });
  }

  pmFlurry(L, x, y) {
    const m = this.pmMonPos(L);
    const crit = Math.random() < this.econ.effect('crit');
    const n = (this.flurryN = (this.flurryN || 0) + 1);
    const dmg = 4 * this.econ.effect('drill') * (crit ? 4 : 1);
    const weight = crit ? 'heavy' : n % 4 === 0 ? 'medium' : 'light';
    const onImpact = (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight, kind: it.kind, by: 'player', color: it.color, crit });
    const [ix, iy] = this.pmOnMon(m, x + (Math.random() - 0.5) * 30, y + (Math.random() - 0.5) * 30);
    const k = clamp(m.R / 20, 0.5, 1);
    if (n % 2) this.armory.hammer({ x: m.x, y: m.y, R: m.R, ix, iy, size: (crit ? 1.2 : 0.75) * k, wind: 0.08, color: '#ffd23f', onImpact });
    else this.armory.sword({ x: ix, y: iy, R: m.R * 0.8, color: C.pink, flip: n % 4 === 0, onLaunch: () => this.sfx.swing('sword'), onImpact });
  }

  pmType(key, crit) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const L = pick(live);
    const m = this.pmMonPos(L);
    const ch = key && key.length === 1 && key.trim() ? key : pick(RUNE_GLYPHS);
    const dmg = (crit ? 10 : 3) * this.econ.effect('drill');
    this.armory.glyph({ x0: this.w * (0.2 + Math.random() * 0.4), y0: this.h + 10, x: m.x, y: m.y, R: m.R, ch, big: crit, onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: crit ? 'heavy' : 'light', kind: 'glyph', by: 'player', color: C.mint, crit }) });
  }

  pmLine(combo) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const total = (clamp(combo * 0.9, 6, 90) * this.econ.effect('drill')) / live.length;
    const ticks = 6;
    this.sfx.swing('beam');
    this.pop(this.w * 0.4, live[0].y + 10, `LINE BREAKER ×${combo}`, C.pink, 16);
    for (const L of live) {
      const m = this.pmMonPos(L);
      this.armory.beam({ x0: 0, y0: m.y, x: m.x, y: m.y, R: m.R, ticks, onImpact: (it, idx, last) => this.pmImpact(L, { x: it.hx + (Math.random() - 0.5) * 14, y: it.hy + (Math.random() - 0.5) * m.R * 0.5, dmg: total / ticks, weight: last ? 'heavy' : 'light', kind: 'beam', by: 'player', color: C.pink }) });
    }
  }

  pmWheel(y) {
    const L = this.pmPickLane(0, y);
    if (!L) return;
    const m = this.pmMonPos(L);
    const dmg = 2 * this.econ.effect('drill');
    this.armory.rocket({ x0: -10, y0: clamp(y, 40, this.h - 20), x: m.x, y: m.y, R: m.R, dur: 0.32, color: C.cyan, onLaunch: () => this.sfx.swing('rocket'), onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: 'light', kind: 'rocket', by: 'player', color: C.cyan }) });
  }

  // hit-streak specials hit every lane with a fight on
  pmSpecial(name) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const info = SPECIAL_INFO[name];
    const drill = this.econ.effect('drill');
    this.celebrate({ rain: 2, storm: 3, meteor: 4, omni: 5 }[name] || 2, info.label, { color: info.color, rainbow: name === 'omni', x: this.w / 2, y: this.h / 2, kind: 'special' });
    this.pmJolt(18, { zoom: 0.042, flash: 0.28 });
    live.forEach((L, li) => {
      const m = this.pmMonPos(L);
      const hit = (dmg, weight) => (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg: dmg * drill, weight, kind: it.kind, by: 'player', color: it.color });
      const o = { x: m.x, y: m.y, R: m.R };
      const k = clamp(m.R / 20, 0.5, 1);
      if (name === 'rain') for (let i = 0; i < 3; i++) this.armory.hammer({ ...o, size: 1.1 * k, delay: li * 0.05 + i * 0.08, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: hit(5, 'medium') });
      else if (name === 'storm') for (let i = 0; i < 3; i++) this.armory.lightning({ ...o, delay: li * 0.05 + i * 0.07, onImpact: hit(4, 'medium') });
      else if (name === 'meteor') this.armory.meteor({ W: this.w, ...o, delay: li * 0.12, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(30, 'ultra') });
      else {
        for (let i = 0; i < 6; i++) this.armory.fireball({ ...o, x0: -10, y0: 40 + Math.random() * (this.h - 80), delay: li * 0.04 + i * 0.06, onImpact: hit(3, 'light') });
        this.armory.meteor({ W: this.w, ...o, delay: 0.5 + li * 0.1, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(22, 'ultra') });
      }
    });
  }

  // every hit on a lane's monster lands here: damage (capped while the worker is alive), juice,
  // numbers, sound and — for the player — the hit streak and Cr
  pmImpact(L, { x, y, dmg, weight = 'light', kind, by, color = '#fff', crit = false }) {
    const M = L.mon;
    if (!M) return;
    if (by === 'hero') M.inflight = Math.max(0, M.inflight - dmg);
    if (M.dead) {
      this.spawn(x, y, 5, { colors: [color, '#fff'], speed: 120, g: 200, life: 0.3 });
      return;
    }
    const W8 = WEIGHTS[weight] || WEIGHTS.light;
    const room = Math.max(0, SHARE * 0.95 - M.dealt - (by === 'hero' ? 0 : M.inflight));
    const applied = Math.min(room, dmg);
    const shielded = dmg > 0 && applied < dmg * 0.2;
    M.dealt += applied;
    const lf = this.lowFlash ? 0.3 : 1;
    if (shielded) {
      M.shield = 1;
      this.spawn(x, y, by === 'player' ? 10 : 3, { colors: [C.cyan, '#fff'], speed: 200, g: 0, life: 0.3 });
      if (by === 'player') {
        this.sfx.shieldHit();
        if (Math.random() < 0.3) this.pop(x, y - 14, 'GUARD', C.cyan, 11);
      }
    } else {
      M.kv += W8.knock * 0.45;
      M.flash = Math.max(M.flash, W8.flash * lf * (by === 'hero' ? 0.6 : 1));
      M.flinch = Math.min(1, M.flinch + W8.flinch);
      if (by === 'player') {
        this.pmJolt(Math.max(4, W8.shake * 1.15), { zoom: weight === 'ultra' ? 0.045 : weight === 'heavy' ? 0.025 : 0.008, flash: W8.flashAll ? W8.flashAll * 0.6 : 0, stop: W8.stop });
      }
      this.spawn(x, y, Math.round(W8.sparks * (by === 'hero' ? 0.45 : 0.8)), { colors: [color, '#fff', C.lemon], speed: 150 + W8.shake * 25, g: 250, life: 0.4 });
      if (weight === 'heavy' || weight === 'ultra') {
        this.spawn(x, y, weight === 'ultra' ? 18 : 9, { kind: 'debris', colors: [M.color, '#2a1a4d'], speed: 260, g: 900, life: 1.0, size: 2.5 });
        this.ring(x, y, weight === 'ultra' ? 110 : 60, color, 0.4, weight === 'ultra' ? 6 : 4);
      } else if (weight === 'medium') this.ring(x, y, 30, color, 0.25, 3);
    }
    if (!(dmg > 0)) return;
    if (!(by === 'hero' && shielded)) {
      const shown = Math.max(1, Math.round(dmg * DISPLAY * (0.8 + Math.random() * 0.4)));
      const size = { light: 10, medium: 13, heavy: 18, ultra: 25 }[weight] + (crit ? 5 : 0);
      const col = shielded ? C.cyan : crit ? C.lemon : weight === 'ultra' ? C.orange : weight === 'heavy' ? C.lemon : by === 'player' ? C.pink : L.hero ? L.hero.color : C.ink;
      this.pop(x + (Math.random() - 0.5) * 20, y - 10 - Math.random() * 8, `${fmtBig(shown)}${crit ? '!' : ''}`, col, size, crit ? -0.22 : (Math.random() - 0.5) * 0.3);
      if (by === 'player') {
        const rad = weight === 'ultra' ? 92 : weight === 'heavy' ? 72 : weight === 'light' ? 50 : 62;
        const killed = this.pmBlastArea(x, y, { radius: rad, maxKills: weight === 'ultra' ? 12 : weight === 'light' ? 5 : 8, color: crit ? '#fff3a8' : C.lemon, power: 2, big: weight === 'ultra' });
        this.sfx.weapon(kind, weight, this.pc.n);
        if (!killed) this.pmHitChain(1);
        this.pmAddCharge(dmg + killed * 2);
        this.playerHit(shown, x, y, weight, crit);
        return;
      }
    }
    if (by === 'hero') {
      if (weight === 'light') this.sfx.heroHit(L.idx);
      else this.sfx.weapon(kind === 'bolt' ? 'lightning' : kind === 'hammer' ? 'hammer' : kind === 'missile' ? 'rocket' : 'sword', 'medium');
    }
  }
}
