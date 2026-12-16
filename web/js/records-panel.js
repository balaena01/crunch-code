// ── RECORDS: GOALS, STATS and TOOL DEX ───────────────────────────────
// The RECORDS panel and the GOALS. Moved from main.js (Issue #8, stage M2). main.js gives the objects and functions it
// made (the economy, the cut-in, the celebration, the flying coins …) with initRecordsPanel(), where the GOALS code
// was; the moved code uses them by the same names.
import { $ } from './dom.js';
import { C, fmt, fmtBig, fmtMult, rarityOf, toVar } from './theme.js';
import { t } from './i18n.js';
import { CARD_LEVELS, cardLevel } from './economy.js';
import { goalThreshold, GOALS } from './battle-core.js';
import { quest } from './quest-log.js';
import { recPage, setRecPage } from './app-state.js';
import { patchName, symMark, symName } from './slot.js';

// main.js's objects and functions (initRecordsPanel)
let econ = null;
let celebrate = null;
let cutin = null;
let root = null;
let flyCoins = null;
let arenaCenter = null;
let sfx = null;
let focusInput = null;
// main.js calls this once, where the GOALS code was (after the cut-in is made), before anything here runs
export function initRecordsPanel(deps) {
  ({ econ, celebrate, cutin, root, flyCoins, arenaCenter, sfx, focusInput } = deps);
}

// ── GOALS (web/js/battle-core.js GOALS; the server judges them and pays the reward: server/progress.js) ──
// A step reached: a QUEST line, a band (bigger for higher steps; くじら from step 5), the reward's coins. Reached
// while this page was hidden or closed: only a QUEST line ("while away"), the next time it is shown.
const GOALS_SEEN_KEY = 'crunch:goals-seen';
const SLOT_VERSIONS = ['v0.1', 'v0.2', 'v0.3', 'v1.0']; // SHIP IT's releases (server/slot.js VERSIONS)
const goalName = (id) => t(`main.goal.name.${id}`);
function durText(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  if (sec < 60) return t('main.goal.dur.s', { n: sec });
  if (sec < 3600) return t('main.goal.dur.m', { n: Math.floor(sec / 60) });
  return t('main.goal.dur.h', { n: Number((sec / 3600).toFixed(sec % 3600 ? 1 : 0)) });
}
function goalValue(id, v) {
  switch (id) {
    case 'battle':
      return `×${fmtMult(v)}`;
    case 'combo':
      return `${fmtBig(v)} COMBO`;
    case 'parallel':
      return t('main.goal.unit.sessions', { n: fmt(v) });
    case 'rainbow':
    case 'marathon':
      return durText(v);
    case 'turns':
      return t('main.goal.unit.turns', { n: fmt(v) });
    case 'over':
      return `RAINBOW MAX +${fmt(v)}`;
    case 'bonus':
      return t('main.goal.unit.stages', { n: fmt(v) });
    case 'doubleUp':
      return t('main.goal.unit.wins', { n: fmt(v) });
    case 'slotBest':
      return SLOT_VERSIONS[v - 1] || fmt(v);
    case 'slotShips':
      return t('main.goal.unit.ships', { n: fmt(v) });
    case 'slotSpin':
      return `${fmtBig(v)} PT`;
    default:
      return fmtBig(v);
  }
}
function goalsSeen() {
  try {
    const v = JSON.parse(localStorage.getItem(GOALS_SEEN_KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
function markGoalsSeen(map) {
  try {
    localStorage.setItem(GOALS_SEEN_KEY, JSON.stringify(map));
  } catch {
    /* this page only */
  }
}
export function onGoal(g) {
  const seen = goalsSeen() || {};
  seen[g.id] = Math.max(Number(seen[g.id]) || 0, g.step);
  markGoalsSeen(seen);
  const text = `${goalName(g.id)} ${goalValue(g.id, g.threshold)} · STEP ${g.step}${g.reward ? ` · +${fmtBig(g.reward)} ◆` : ''}`;
  if (document.hidden) {
    quest('🏆', `GOAL (${t('main.goal.away')}) · ${text}`, C.lemon);
    return;
  }
  quest('🏆', `GOAL · ${text}`, C.lemon);
  const level = g.step >= 5 ? 4 : g.step >= 3 ? 3 : 2;
  celebrate(level, `GOAL · ${goalName(g.id)}`, { sub: `${goalValue(g.id, g.threshold)} · STEP ${g.step}${g.reward ? ` · +${fmtBig(g.reward)} ◆` : ''}`, color: C.lemon, kind: 'rank', award: 'goal', receipt: `goal:${g.id}:${g.step}` });
  if (g.step >= 5) cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'GOAL' });
  if (g.reward > 0) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(g.reward + 1))), arenaCenter(), C.lemon), 500);
  if (!$('records').hidden) renderRecords();
}
// steps the server reached while this page was not there to hear it: one QUEST line each
export function goalsAway() {
  const seen = goalsSeen();
  const now = econ.goals;
  if (!seen) {
    markGoalsSeen({ ...now }); // the first time on this device: what is there already is not news
    return;
  }
  let changed = false;
  for (const [id, step] of Object.entries(now)) {
    for (let s = (Number(seen[id]) || 0) + 1; s <= step; s++) {
      quest('🏆', `GOAL (${t('main.goal.away')}) · ${goalName(id)} ${goalValue(id, goalThreshold(id, s))} · STEP ${s}`, C.lemon);
      changed = true;
    }
    if (step > (Number(seen[id]) || 0)) seen[id] = step;
  }
  if (changed) markGoalsSeen(seen);
}
// NEXT GOAL: the battle is past 90% of the next step of BATTLE or COMBO: one QUEST line (once per step)
const goalNudged = new Set();
export function goalNudge(v) {
  if (!v || v.state !== 'live') return;
  for (const [id, value] of [['battle', v.mult], ['combo', v.combo]]) {
    const step = (Number(econ.goals[id]) || 0) + 1;
    const target = goalThreshold(id, step);
    const key = `${id}:${step}`;
    if (!(target > 0) || value < target * 0.9 || value >= target || goalNudged.has(key)) continue;
    goalNudged.add(key);
    const left = id === 'battle' ? `×${fmtMult(target - value)}` : fmt(target - value);
    quest('🏆', t('main.goal.next', { name: goalName(id), target: goalValue(id, target), left }), C.dim);
  }
}

// RECORDS → GOALS: each goal's stars (its first steps), STEP past them, a bar to the next step, and the best of every
// battle
let goalsKey = '';
function renderGoals() {
  const el = $('rec-goals');
  if (!el) return;
  const steps = econ.goals;
  const rec = econ.records;
  const key = JSON.stringify([steps, rec]);
  if (key === goalsKey && el.childElementCount) return;
  goalsKey = key;
  el.textContent = '';
  for (const g of GOALS) {
    const step = Number(steps[g.id]) || 0;
    const best = Number(rec[g.id]) || 0;
    const prev = step ? goalThreshold(g.id, step) : 0;
    const next = goalThreshold(g.id, step + 1);
    // a goal with no step after its last one (SHIP IT's v1.0): a full bar and "every step reached"
    const end = !Number.isFinite(next);
    // a goal whose steps grow ten times or more (BATTLE) fills its bar on a log scale
    const logScale = prev > 0 && next / prev >= 5;
    const frac = end ? 1 : Math.max(0, Math.min(1, logScale ? Math.log(Math.max(best, prev) / prev) / Math.log(next / prev) : (best - prev) / Math.max(1e-9, next - prev)));
    const shown = Math.min(step, g.table.length);
    const row = document.createElement('div');
    row.className = `goal-row${step ? ' got' : ''}`;
    row.innerHTML = `<div class="goal-top"><b class="goal-name"></b><span class="goal-stars">${'★'.repeat(shown)}<span>${'☆'.repeat(g.table.length - shown)}</span>${step > g.table.length ? ` +${step - g.table.length}` : ''}</span></div><div class="goal-bar"><i style="transform:scaleX(${frac.toFixed(3)})"></i></div><small class="goal-meta"></small>`;
    row.querySelector('.goal-name').textContent = goalName(g.id);
    row.querySelector('.goal-meta').textContent = `${t('main.goal.best', { v: best ? goalValue(g.id, best) : '—' })} · ${end ? t('main.goal.allSteps') : t('main.goal.nextTo', { v: goalValue(g.id, next) })}`;
    el.appendChild(row);
  }
}

// RECORDS → STATS (written again only when a number changed)
let statsKey = '';
function renderStats() {
  const s = econ.stats;
  const rows = [
    ['KEYS', fmt(s.keys)],
    ['LINES', fmt(s.lines)],
    ['BEST COMBO', fmt(s.bestCombo)],
    ['BEST MULT', `x${(s.bestMult || 1).toFixed(2)}`],
    ['BEST STREAK', `${fmt(econ.streak.best || 0)}${econ.streakNow() ? ` · NOW ${econ.streakNow()}` : ''}`],
    ['CRITS', fmt(s.crits)],
    ['TURNS', fmt(s.turns)],
    ['TOOLS', fmt(s.tools)],
    ['TOKENS', `${fmtBig(s.tokensIn)} in / ${fmtBig(s.tokensOut)} out`],
    ['LIFETIME', `◆ ${fmtBig(econ.lifetime)}`],
    // the best of every shared battle (server/progress.js records)
    ['BEST BATTLE', `×${fmtMult(econ.records.battle || 1)}`],
    ['BEST BATTLE COMBO', fmtBig(econ.records.combo || 0)],
    ['MOST AT ONCE', fmt(econ.records.parallel || 0)],
    ['LONGEST RAINBOW', durText(econ.records.rainbow || 0)],
    ['LONGEST BATTLE', durText(econ.records.marathon || 0)],
    // the idle ARENA's games (server/casino.js)
    ['BEST DOUBLE UP', econ.records.doubleUp ? `×${fmtBig(2 ** econ.records.doubleUp)} · ${t('main.goal.unit.wins', { n: fmt(econ.records.doubleUp) })}` : '—'],
    ['TABLE CLEAR', fmt(econ.records.tableClears || 0)],
    // SHIP IT (server/slot.js): the most releases in one run as its version, the runs that reached v1.0, the most PT
    // in one spin
    ['BEST RELEASE', SLOT_VERSIONS[(econ.records.slotBest || 0) - 1] || '—'],
    ['v1.0 SHIPPED', fmt(econ.records.slotShips || 0)],
    ['BEST SPIN', econ.records.slotSpin ? `${fmtBig(econ.records.slotSpin)} PT` : '—'],
    ['MOST Cr HELD', `◆ ${fmtBig(econ.records.peakCr || 0)}`], // the idle ARENA's games bet up to it (server/progress.js)
  ]
    .map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`)
    .join('');
  const notes = Array.isArray(econ.records.slotNotes) ? econ.records.slotNotes : [];
  const key = rows + JSON.stringify(notes);
  if (key === statsKey) return;
  statsKey = key;
  $('rec-stats').innerHTML = rows;
  $('rec-stats').appendChild(notesEl(notes));
}

// RECORDS → STATS, under the numbers: SHIP IT's release notes (records.slotNotes, server/casino.js releaseNote: the
// newest SLOT_NOTES runs that reached v1.0). One note: v1.0, when and how long; the dealer's favourite symbol and the
// patches held at the end; the biggest spin; the bet and what came back
const SLOT_NOTES = 10;
const pad2 = (n) => String(n).padStart(2, '0');
function stampOf(ms) {
  const d = new Date(Number(ms) || 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function notesEl(notes) {
  const box = document.createElement('section');
  box.className = 'rec-notes';
  const head = document.createElement('h4');
  head.textContent = `SHIP IT · RELEASE NOTES`;
  box.appendChild(head);
  if (!notes.length) {
    const p = document.createElement('p');
    p.className = 'rn-empty';
    p.textContent = t('main.rec.notesEmpty', { n: SLOT_NOTES });
    box.appendChild(p);
    return box;
  }
  for (const n of notes.slice(0, SLOT_NOTES)) {
    if (!n || typeof n !== 'object') continue;
    const p = document.createElement('p');
    p.className = 'rn';
    const top = document.createElement('span');
    top.className = 'rn-top';
    const ver = document.createElement('b');
    ver.textContent = 'v1.0';
    top.append(ver, ` ${stampOf(n.at)} · ${durText(n.secs)}`);
    const build = document.createElement('span');
    build.className = 'rn-build';
    if (typeof n.fav === 'string' && n.fav) build.append('FAV ', symMark(n.fav), ` ${symName(n.fav)} · `);
    const patches = Array.isArray(n.patches) ? n.patches.filter((x) => Array.isArray(x) && typeof x[0] === 'string') : [];
    build.append(patches.length ? patches.map(([id, lv]) => `${patchName(id)}${lv > 1 ? ` Lv${fmt(lv)}` : ''}`).join(', ') : 'NO PATCH');
    const nums = document.createElement('span');
    nums.className = 'rn-nums';
    nums.textContent = `BEST SPIN ${fmtBig(Number(n.best) || 0)} PT · BET ${fmtBig(Number(n.bet) || 0)} → ${fmtBig(Number(n.paid) || 0)} Cr`;
    p.append(top, build, nums);
    box.appendChild(p);
  }
  return box;
}

// RECORDS → TOOL DEX: each tool is a card that levels up with use; the bar shows the way to the next star
// (written again only when a card changed)
let dexKey = '';
function renderDex() {
  const dex = $('rec-dex');
  const key = JSON.stringify(econ.cards);
  if (key === dexKey && dex.childElementCount) return;
  dexKey = key;
  const names = Object.keys(econ.cards).sort((a, b) => rarityOf(b).tier - rarityOf(a).tier || econ.cards[b].uses - econ.cards[a].uses);
  if (!names.length) {
    dex.innerHTML = `<div class="dex-empty">${t('main.dex.empty')}</div>`;
    return;
  }
  dex.innerHTML = '';
  for (const name of names) {
    const c = econ.cards[name];
    const r = rarityOf(name);
    const lvl = cardLevel(c.uses);
    const prev = CARD_LEVELS[lvl - 1] || 0;
    const next = CARD_LEVELS[lvl];
    const frac = next ? (c.uses - prev) / (next - prev) : 1;
    const tile = document.createElement('div');
    tile.className = 'dex-card';
    tile.style.setProperty('--rar', toVar(r.color));
    tile.innerHTML = `
      <div class="dex-top"><span class="dex-ico">${r.icon}</span><span class="dex-rar">${r.label}</span></div>
      <div class="dex-name"></div>
      <div class="dex-stars">${'★'.repeat(lvl)}<span>${'☆'.repeat(Math.max(0, CARD_LEVELS.length - lvl))}</span></div>
      <div class="dex-bar"><i style="transform:scaleX(${frac.toFixed(3)})"></i></div>
      <div class="dex-meta">${fmt(c.uses)} uses · ${next ? `next ★ at ${next}` : 'MAX'} · ✓${fmt(c.ok)} ✗${fmt(c.fail)}</div>`;
    tile.querySelector('.dex-name').textContent = name;
    dex.appendChild(tile);
  }
}

// RECORDS (the button next to the SHOP): GOALS, STATS and TOOL DEX, one page at a time. Only the page in sight is
// written; the tab of TOOL DEX shows how many cards there are
const REC_PAGES = ['goals', 'stats', 'dex'];
export function renderRecords() {
  for (const b of document.querySelectorAll('#records .rec-tab')) {
    const on = b.dataset.page === recPage;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const p of document.querySelectorAll('#records .rec-page')) p.hidden = p.dataset.page !== recPage;
  $('dex-count').textContent = fmt(Object.keys(econ.cards).length);
  if (recPage === 'goals') renderGoals();
  else if (recPage === 'stats') renderStats();
  else renderDex();
}

export function openRecords(open, page = '') {
  $('records').hidden = !open;
  if (open) {
    if (REC_PAGES.includes(page)) setRecPage(page);
    renderRecords();
    sfx.tick();
  } else focusInput();
}
