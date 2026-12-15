// ── orchestrator: ⚔ PARTY chip · PARTY SELECT · RAID events · worker log ───
// The PARTY / RAID screen's functions: the ⚔ PARTY chip and its mode, the PARTY SELECT and rules gates, a RAID's
// events (the QUEST lines, the formation, the planner's words, the rank-ups), a worker's log and the crew line. Moved
// from main.js (Issue #8, stage M4). main.js keeps what runs when it loads (the PARTY menu made and its dial, the crew
// menu) and gives this file the objects and functions it uses with initPartyUi(), once they are all made; the moved
// code uses them by the same names.
import { $ } from './dom.js';
import { C, toVar } from './theme.js';
import { t } from './i18n.js';
import { api, readSSE } from './api.js';
import { quest } from './quest-log.js';
import { toast } from './toast.js';
import { SWARM, levelInfo, authOf, typeInfo, typeLabel, orchChip, orchLevel, noParty } from './orch.js';
import { RANK_COLORS } from './radar.js';
import { refusalText } from './relics.js';
import { rankUp, PARTY_DEMO } from './party.js';
import { crewLine } from './crew.js';
import { ic } from './icons.js';
import { focusId, orchConfig, setOrchConfig, turn, leverTurn, setLeverTurn, busy } from './app-state.js';

// main.js's objects and functions (initPartyUi)
let sfx = null;
let arena = null;
let party = null;
let hub = null;
let REPLAY = false;
let cutin = null;
let root = null;
let workerLog = null;
let transcript = null;
let fx = null;
let reward = null;
let econ = null;
let celebrate = null;
let pushPrompt = null;
let updateComposerMeta = null;
let paintSendBtn = null;
let paintInputHint = null;
let renderQueue = null;
let backToInput = null;
let params = null;
let rulesReview = null;
let orchMenu = null;
let crewMenu = null;
// main.js calls this once, after the session hub and the rules review are made: nothing here runs before (these
// functions run from events, from the stream and from boot)
export function initPartyUi(deps) {
  ({ sfx, arena, party, hub, REPLAY, cutin, root, workerLog, transcript, fx, reward, econ, celebrate, pushPrompt, updateComposerMeta, paintSendBtn, paintInputHint, renderQueue, backToInput, params, rulesReview, orchMenu, crewMenu } = deps);
}

export async function loadOrchConfig() {
  try {
    setOrchConfig({ ...orchConfig, ...(await api('GET', '/api/orchestrator/config')) });
  } catch {
    /* engine not there yet: defaults */
  }
  const s = hub.get(focusId);
  if (s) updateComposerMeta(s);
}

// the ⚔ PARTY chip + the SEND button follow the session's orchestrator mode
export function updateOrchChip(s) {
  if (leverTurn && leverTurn.id !== s.id) setLeverTurn(null);
  // GameMaster has no PARTY lever: its turns are never a RAID or a Swarm (it starts those in other sessions); and no
  // folder button: its folder is fixed (server/gm/host.js). A CrunchServer partner's own session (meta.partner) has no
  // PARTY lever either: its turns are always normal ones
  $('btn-orch').style.display = noParty(s) ? 'none' : '';
  $('btn-ws').style.display = s.kind === 'gm' ? 'none' : '';
  const lv = orchChip($('btn-orch'), s, orchConfig, leverTurn ? leverTurn.level : null);
  $('btn-orch').title = `${$('btn-orch').title.split('\n')[0]}\n${t('main.party.leverHint')}`;
  const send = $('btn-send');
  if (send.dataset.raid !== String(lv)) {
    send.dataset.raid = String(lv);
    if (lv) send.style.setProperty('--a', toVar(levelInfo(lv).color));
  }
  paintSendBtn();
  paintInputHint();
  renderQueue(s);
}

export async function pickOrch(patch) {
  const id = focusId;
  if (!id) return;
  try {
    const meta = await api('PATCH', `/api/sessions/${id}`, { orch: patch });
    hub.upsert(meta);
    // checked before the workflow toast: GUILD's "Start a PARTY with this workflow" sends both in one patch
    if (patch.enabled && !(meta.orch && meta.orch.enabled)) {
      toast(t('party.toast.notSaved'), C.red);
      sfx.deny();
      return;
    }
    if (patch.workflowId !== undefined) {
      sfx.scroll('equip');
      toast(patch.workflowId ? t('party.toast.workflow', { id: patch.workflowId }) : t('party.toast.workflowNone'), C.mint);
      return;
    }
    if (patch.swarm !== undefined) {
      sfx.tick();
      return; // the Swarm's agents or models: the menu shows the new setting
    }
    const lv = orchLevel(meta, orchConfig);
    const r = $('btn-orch').getBoundingClientRect();
    if (lv) {
      const a = levelInfo(lv);
      const name = lv === SWARM.id ? a.name : `${a.roman} ${a.name}`;
      sfx.equip();
      sfx.cardSlam(2);
      fx.burst(r.left + r.width / 2, r.top, { count: 44, colors: [a.color, C.lemon, '#fff'], speed: 420, life: 0.7 });
      fx.ring(r.left + r.width / 2, r.top + r.height / 2, { color: a.color, radius: 200, width: 6, life: 0.5 });
      toast(t(lv === SWARM.id ? 'orch.swarm.toastOn' : 'party.toast.on', { mode: name }), a.color);
      quest(lv === SWARM.id ? '🐝' : '⚔', `PARTY MODE ${name}`, a.color);
    } else {
      sfx.tick();
      toast(t('party.toast.off'), C.dim);
      quest('○', t('party.toast.off'), C.dim);
    }
  } catch (err) {
    toast(err.message, C.red);
  }
}

export function toggleOrchMenu() {
  const s = hub.get(focusId);
  if (s && noParty(s)) return; // (no lever there: its menu does not open either)
  sfx.init();
  orchMenu.toggle(s, orchConfig);
}

export function openPartyGate(gate, sessionId) {
  if (!gate) return;
  if (party.pendingGate && party.pendingGate.gateId === gate.gateId) {
    party.reopen(); // the same gate again (re-join): keep what you already arranged
    return;
  }
  const s = hub.get(sessionId || focusId);
  party.open(gate, { sessionId: sessionId || focusId, sessionModelRef: s && s.modelRef, workspace: s && s.workspace, demo: REPLAY });
  if (params.has('mini')) setTimeout(() => party.minimize(), 60); // dev: screenshots of the arena behind it
  quest('⚑', t('party.quest.gate', { n: (gate.tasks || []).length }), authOf(gate.authority).color);
}

export async function fetchPartyGate(id) {
  try {
    const d = await api('GET', `/api/sessions/${id}/orch`);
    if (id === focusId && d && d.gate && d.gate.kind !== 'rules' && !party.pendingGate) openPartyGate(d.gate, id);
  } catch {
    /* the gate will come with the stream */
  }
}

// the review of the prohibition suggestions (web/js/rules-review.js): the session's gate on its first prompt
export function openRulesReview(gate, sessionId) {
  if (!gate || REPLAY) return;
  if ((sessionId || focusId) !== focusId) return; // another session's: its card says "open"
  rulesReview.open(gate, { sessionId: sessionId || focusId });
  quest('📜', t('rules.tr.gate', { n: (gate.candidates || []).length }), '#e3c27a');
}
// say: the LOG button was pressed (tell when it is already over)
export async function fetchRulesGate(id, say = false) {
  try {
    const d = await api('GET', `/api/sessions/${id}/orch`);
    if (id === focusId && d && d.gate && d.gate.kind === 'rules') openRulesReview(d.gate, id);
    else if (say) toast(t('rules.tr.gateGone'), C.dim);
  } catch {
    if (say) toast(t('rules.tr.gateGone'), C.dim);
  }
}

// formation (Ⅰ AUTO): show who was picked for a moment; needs the roster for the hero cards
async function playFormation(ev, T) {
  if (orchConfig.formationAnimation === false) return;
  const s = hub.get(T.sessionId);
  let roster = null;
  try {
    roster = await Promise.race([api('GET', `/api/orchestrator/roster?session=${encodeURIComponent(T.sessionId || '')}`), new Promise((r) => setTimeout(() => r(null), 700))]);
  } catch {
    roster = null;
  }
  if (turn !== T) return;
  party.formation(ev, { sessionModelRef: s && s.modelRef, roster: roster && { models: roster.models, profiles: roster.profiles, defaultWorker: roster.defaultWorker }, catalog: roster && roster.types, objective: (T.orch && T.orch.run.objective) || '', isolation: T.orch && T.orch.run.isolation });
}

// The planner's own transcript streams on its dispatch (p1, then p2… for a replan). Its words go
// on the WAR ROOM scroll, so planning shows real work. Best effort: when there is nothing to tap
// (yet), the scroll writes the objective's words and doodles.
export async function tapPlanner(T, k = 1) {
  if (REPLAY || !T || !T.sessionId) return;
  if (T.plannerTap) T.plannerTap.abort();
  const ctl = new AbortController();
  T.plannerTap = ctl;
  const alive = () => turn === T && !ctl.signal.aborted && arena.pm && arena.pm.stage === 'plan';
  for (let tries = 0; tries < 60 && alive(); tries++) {
    let seen = false;
    try {
      await readSSE(`/api/sessions/${T.sessionId}/orch/dispatches/p${k}/stream?from=0`, {
        signal: ctl.signal,
        onEvent: (ev) => {
          if (ev.type === 'stream.idle') return;
          seen = true;
          if (turn === T && (ev.type === 'thinking.delta' || ev.type === 'text.delta')) arena.plannerDelta(ev.text);
        },
      });
    } catch {
      if (ctl.signal.aborted) return;
    }
    if (seen) {
      T.plannerK = k;
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

const memberLabel = (T, id) => T.members[id] || id;

// live orchestrator events: quest log lines, sounds, PARTY SELECT, celebrations
export function orchEvent(T, ev) {
  switch (ev.type) {
    case 'orch.start': {
      T.orch = { run: ev.run || {}, dispatches: {} };
      T.raid = true;
      const a = authOf((ev.run && ev.run.authority) || 2);
      quest('⚔', `RAID · ${a.roman} ${a.name} · ${{ serial: 'SERIAL', savepoint: 'SAVE POINT' }[ev.run && ev.run.isolation] || 'WORKTREE'}`, a.color);
      cutin.show('go', { stage: Number(root.dataset.tier || 0), text: 'RAID START' });
      if (!arena.pm) sfx.encounterStart('low'); // the party arena opens the WAR ROOM with its own sound
      tapPlanner(T);
      break;
    }
    case 'orch.plan':
      quest('🔮', `PLAN · ${(ev.tasks || []).length} tasks${ev.source && ev.source !== 'model' ? ` · ${ev.source}` : ''}`, C.grape);
      if (!arena.pm) sfx.scroll('equip'); // the arena deals the cards (a flick per card)
      if (T.plannerTap) T.plannerTap.abort(); // the plan is in: stop listening to the planner
      break;
    case 'orch.party':
      quest('⚔', `FORMATION · ${(ev.slots || []).length} heroes`, C.mint);
      playFormation(ev, T);
      break;
    case 'orch.party.request':
      openPartyGate(ev.gate, T.sessionId);
      break;
    case 'orch.party.resolved':
      party.resolved(ev.gateId, ev.action);
      if (ev.action === 'cancel') quest('■', 'RAID CANCELLED', C.dim);
      else if (ev.action === 'replan') {
        quest('🔮', 'REPLAN…', C.grape);
        tapPlanner(T, (T.plannerK || 1) + 1);
      }
      break;
    case 'orch.task':
      if (ev.status === 'dispatched') {
        quest(ev.attempt > 1 ? '↻' : '▶', `${ev.attempt > 1 ? `RETRY #${ev.attempt} · ` : ''}${memberLabel(T, ev.taskId)}`, ev.attempt > 1 ? C.orange : C.cyan);
        sfx.nodeRun();
      } else if (ev.status === 'blocked') quest('⛓', `${memberLabel(T, ev.taskId)} · BLOCKED`, C.dim);
      else if (ev.status === 'cancelled') quest('■', `${memberLabel(T, ev.taskId)} · CANCELLED`, C.dim);
      break;
    case 'orch.kernel.refused': {
      // the kernel refused an operation as it happened: the rule's shield (web/js/relics.js names the rule)
      const why = refusalText(ev.error);
      arena.shield(why);
      sfx.shield();
      quest('✗', t('main.kernel.refused', { op: ev.move, why }), C.mint);
      break;
    }
    case 'orch.kernel':
      // the Lean kernel checked every operation of this RAID (server/kernel/witness.js)
      if (ev.broken) quest('✗', `KERNEL · ${ev.broken}`, C.dim);
      else if (ev.rejected || ev.mismatches) {
        quest('✗', `KERNEL REJECT · ${ev.first ? `${ev.first.move} · ${ev.first.error}` : `${ev.mismatches} mismatch`}`, C.red);
        sfx.stuck();
      } else quest('✓', t('main.kernel.ok', { n: ev.checked, th: ev.theorems }), C.mint);
      break;
    case 'orch.dispatch.end':
      if (T.orch) T.orch.dispatches[ev.dispatchId] = ev;
      if (ev.outcome === 'timeout') quest('⏱', `${memberLabel(T, ev.taskId)} · TIMEOUT`, C.orange);
      break;
    case 'orch.review':
      quest('👁', 'REVIEW · JUDGE', C.grape);
      if (!arena.pm) sfx.scroll('open'); // the arena's judge knocks the gavel
      break;
    case 'orch.verdict': {
      const score = ev.score != null ? ` ${Math.round(ev.score * 100)}` : '';
      quest(ev.success ? '✓' : '✗', `VERDICT ${memberLabel(T, ev.taskId)}${score}`, ev.success ? C.mint : C.red);
      // party mode: the judge stamps each lane in turn and the coins drop there
      if (!arena.pm) {
        sfx.stamp(!!ev.success);
        if (ev.success) reward(5 * econ.effect('dividend'), 'raid', true);
      }
      break;
    }
    case 'orch.merge': {
      const st = ev.status;
      if (st === 'pending') quest('⛙', 'MERGE TITAN', '#4fd8ff');
      else if (st === 'merged' || st === 'written') {
        // written: a SAVE POINT's files went back into the folder (a folder that is not a git repository)
        const sub = st === 'written' ? `${ev.n || 0} FILES` : ev.commit ? String(ev.commit).slice(0, 7) : '';
        quest('⛙', `${st === 'written' ? 'WRITTEN BACK' : 'MERGED'}${sub ? ` · ${sub}` : ''}`, C.mint);
        if (!arena.pm) {
          // party mode: the MERGE TITAN shatters (sound, celebration and loot come from the arena)
          sfx.chestOpen();
          celebrate(3, 'MERGED!', { kind: 'raid', color: '#4fd8ff', sub });
          reward(15 * econ.effect('dividend'), 'raid', true);
        }
      } else if (st === 'kept') quest('💾', 'SAVE POINT · KEPT', C.orange);
      else if (st === 'conflict') quest('⚠', `MERGE CONFLICT · ${(ev.conflicts || []).map((c) => c.taskId).join(', ')}`, C.orange);
      else if (st === 'denied') quest('↯', 'MERGE DENIED', C.cyan);
      else if (st === 'blocked-dirty') quest('⚠', t('party.quest.dirty'), C.orange);
      else if (st === 'failed') quest('✗', 'MERGE FAILED', C.red);
      break;
    }
    case 'orch.end': {
      if (T.plannerTap) T.plannerTap.abort();
      const s = ev.summary || {};
      const tasks = s.tasks || [];
      const ok = tasks.filter((x) => (x.verdict ? x.verdict.success : x.status === 'completed')).length;
      quest('★', `RAID REPORT · ✓${ok} ✗${tasks.length - ok}`, ok === tasks.length ? C.lemon : C.orange);
      if (tasks.length && ok === tasks.length) cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'RAID CLEAR' });
      else if (tasks.length && !ok) cutin.show('oops', { stage: Number(root.dataset.tier || 0), text: 'RAID FAILED' });
      raidRankUps(T, s.statsDelta || []);
      break;
    }
    default:
      break;
  }
}

// a hero ranked up in the RAID: the loudest moment of the report
function raidRankUps(T, deltas) {
  const ups = deltas.filter((d) => d.before && d.after && rankUp(d.before.rank || '?', d.after.rank || '?'));
  if (!ups.length) return;
  const ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
  ups.sort((a, b) => ORDER[b.after.rank] - ORDER[a.after.rank]);
  const best = ups[0];
  const tp = typeInfo(best.type);
  for (const d of ups) quest('⬆', `RANK UP · ${d.label || d.modelRef} ${typeInfo(d.type).icon} ${d.before.rank} → ${d.after.rank}`, RANK_COLORS[d.after.rank] || C.lemon);
  const big = best.after.rank === 'S' || best.after.rank === 'A';
  T.holdFinale = 2200;
  celebrate(big ? 4 : 3, best.after.rank === 'S' ? 'S RANK HERO!!' : 'RANK UP!', {
    kind: 'rank',
    color: RANK_COLORS[best.after.rank] || C.lemon,
    sub: `${best.label || best.modelRef} · ${tp.icon} ${typeLabel(tp)} ${best.before.rank} → ${best.after.rank}${ups.length > 1 ? `  +${ups.length - 1}` : ''}`,
  });
}

// a workflow card member (= a RAID task) → its worker's transcript
export function openWorkerFromMember(m) {
  const card = m.closest('.wf');
  const label = (m.querySelector('.ml') || m).textContent;
  const first = label.split(' ')[0];
  const T = turn;
  const live = !!(T && T.sessionId === focusId && T.view.root.contains(m));
  const end = T && T.orch && T.orch.dispatches[m.dataset.did];
  const info = {
    sessionId: focusId,
    runId: card ? card.dataset.run : '',
    dispatchId: m.dataset.did,
    taskId: m.dataset.m,
    label,
    icon: /[\w]/.test(first) ? '⚔' : first,
    status: m.dataset.s || 'running',
    attempt: Number(m.dataset.attempt) || 1,
    live: live && m.dataset.s !== 'done' && m.dataset.s !== 'failed',
    tokens: end && end.tokens,
    ms: end && end.ms,
  };
  if (card && card.dataset.demo) info.events = PARTY_DEMO.workerEvents();
  sfx.init();
  workerLog.open(info);
}

// The crew of the LOG's newest turn (a RAID's workers, a Swarm's agents: transcript.js AssistantView.crew): one line
// above the input in the look of GameMaster's line ("RAID 3: 作業中 2 · 完了 1"), which opens the list of them
// (web/js/crew.js); picking one opens its log. Shown while that turn is the newest on the page: during the RAID, and
// after it until another turn starts. No new tab
let crewView = null; // the turn's view whose crew the line counts
let crewQueued = false;
export function paintCrewSoon() {
  if (crewQueued) return;
  crewQueued = true;
  requestAnimationFrame(() => {
    crewQueued = false;
    paintCrew();
  });
}
function paintCrew() {
  const s = hub.get(focusId);
  const v = transcript.view;
  const crew = s && s.kind !== 'gm' && v && v.root.isConnected && v.crew ? v.crew : null;
  const text = crew ? crewLine(crew) : '';
  let el = $('crew-line');
  if (!text) {
    crewView = null;
    if (crewMenu.isOpen) crewMenu.close();
    if (el && !el.hidden) {
      el.hidden = true;
      pushPrompt();
    }
    return;
  }
  crewView = v;
  const shown = !!el && !el.hidden;
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'crew-line';
    el.className = 'gmaster-kids crew-line';
    el.setAttribute('aria-haspopup', 'menu');
    el.addEventListener('click', () => {
      sfx.init();
      if (crewView) crewMenu.toggle(crewView, el);
    });
    const q = $('queue-list');
    if (q && q.parentNode) q.parentNode.insertBefore(el, q);
    else return;
  }
  const key = `${crew.kind}|${text}`;
  el.hidden = false;
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.innerHTML = `${ic(crew.kind === 'swarm' ? '🐝' : '⚔')}<span></span>`;
    el.querySelector('span').textContent = text;
    el.title = t('main.crew.title');
  }
  if (!shown) pushPrompt();
  crewMenu.refresh(v);
}
// a crew member picked in the list: its log, as a task in the RAID card (openWorkerFromMember) or an agent's name in a
// Swarm's card opens it
export function openCrewMember(m, c) {
  const T = turn;
  const live = !!(T && T.sessionId === focusId && T.view === crewView && busy);
  sfx.init();
  if (c.kind === 'swarm') {
    workerLog.open({ sessionId: focusId, runId: c.runId, agent: m.id, label: `🐝 ${m.id}`, model: m.model || '', icon: '🐝', live, status: m.status });
    return;
  }
  const first = String(m.label || '').split(' ')[0];
  const end = T && T.orch && T.orch.dispatches[m.did];
  workerLog.open({
    sessionId: focusId,
    runId: c.runId,
    dispatchId: m.did,
    taskId: m.id,
    label: m.label || m.id,
    icon: /[\w]/.test(first) ? '⚔' : first,
    status: m.status,
    attempt: m.attempt || 1,
    live: live && m.status === 'running',
    tokens: end && end.tokens,
    ms: m.ms != null ? m.ms : end && end.ms,
  });
}
