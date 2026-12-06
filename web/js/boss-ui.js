// ── approval: BOSS ENCOUNTER ──────────────────────────────────────────
// The BOSS card that asks to allow a tool, and the prohibition's warning before it (hazard.js). Moved from main.js
// (Issue #8, stage M3). What ran when main.js loaded (the lines added to the card, its listeners, the warning made) is
// in initBossUi(), which main.js calls where that code was. main.js gives it the objects and functions it made; the
// moved code uses them by the same names. GameMaster's note on the card (paintGmNote) stays in main.js: the
// GameMaster parts move last (docs/internal/split-plan.md).
import { $ } from './dom.js';
import { t } from './i18n.js';
import { C, toVar } from './theme.js';
import { api } from './api.js';
import { quest } from './quest-log.js';
import { toast } from './toast.js';
import { GM_BOSS, isGmTool, gmToolName } from './gm-tool-names.js';
import { equipGlyph, isKrakenEquip } from './icons.js';
import { Hazard } from './hazard.js';
import { turn, focusId, settings } from './app-state.js';

// main.js's objects and functions (initBossUi)
let sfx = null;
let celebrate = null;
let arena = null;
let REPLAY = false;
let mobile = null;
let diffView = null;
let focusInput = null;
let paintGmNote = null;
// made in initBossUi
let encWorker = null;
export let encExplain = null;
let encScope = null;
export let hazard = null;

// main.js calls this once, where this code ran when it loaded (after the arena, the DIFF panel and the phone layout
// are made)
export function initBossUi(deps) {
  ({ sfx, celebrate, arena, REPLAY, mobile, diffView, focusInput, paintGmNote } = deps);
  // the worker that asked (orchestrator mode): an extra line under the boss name
  encWorker = document.createElement('div');
  encWorker.className = 'enc-worker';
  encWorker.hidden = true;
  $('enc-name').after(encWorker);
  // the backstage model's one line on what the command does (server/boss-line.js): "writing…" while it is written, then
  // the line. It comes a moment after the BOSS opens; the BOSS never waits for it
  encExplain = document.createElement('div');
  encExplain.className = 'enc-explain';
  encExplain.hidden = true;
  encWorker.after(encExplain);
  // what ALWAYS would allow, just above the buttons: a command by its heads (the program and its first
  // argument, server/tools.js commandHeads), any other tool as a whole — or why ALWAYS is not offered
  encScope = document.createElement('div');
  encScope.className = 'enc-scope';
  encScope.hidden = true;
  $('enc-body').appendChild(encScope); // the last thing in the part that scrolls; the buttons stay below it
  $('enc-body').addEventListener('scroll', encMore, { passive: true });
  window.addEventListener('resize', () => !$('encounter').hidden && encMore());
  // a prohibition's warning is not a BOSS: its own full-screen alarm (web/js/hazard.js), shown before any BOSS
  hazard = new Hazard({ sfx, quest, toast, calm: () => settings.fx === 2 || matchMedia('(prefers-reduced-motion: reduce)').matches, sessionId: () => (turn && turn.sessionId) || focusId });

  $('enc-allow').addEventListener('pointerdown', () => {
    if (encounter.active && encounter.active.risk === 'high') startHold();
  });
  ['pointerup', 'pointerleave'].forEach((t) => $('enc-allow').addEventListener(t, cancelHold));
  $('enc-allow').addEventListener('click', () => {
    if (encounter.active && encounter.active.risk !== 'high') decide('allow');
  });
  $('enc-always').addEventListener('click', () => decide('always'));
  $('enc-turn').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (encounter.active && encounter.active.turnAll) startHold('turn');
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((n) => $('enc-turn').addEventListener(n, cancelHold));
  $('enc-turn').addEventListener('contextmenu', (e) => e.preventDefault());
  $('enc-deny').addEventListener('click', () => decide('deny'));
  // while a decision is pending the dialog owns Enter / Esc (capture phase, before the composer)
  window.addEventListener(
    'keydown',
    (e) => {
      if (!encounter.active || hazard.isOpen || e.isComposing || e.keyCode === 229) return; // the warning has its own keys
      if (nativeModalOpen()) return;
      if (document.activeElement && document.activeElement.closest('#queue-list')) return; // a queued prompt being fixed has its own keys
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        decide('deny');
      } else if (e.key === 'Enter') {
        // Enter inside the prompt box stays a newline: approving needs focus outside of it
        if (document.activeElement === $('input')) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        if (encounter.active.risk === 'high') startHold();
        else decide(e.shiftKey ? 'always' : 'allow');
      }
    },
    true,
  );
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') cancelHold();
  }, true);
}

const BOSS_OF = {
  write_file: { name: 'FILE GOLEM', color: '#ff8a3d' },
  edit_file: { name: 'PATCH HYDRA', color: '#a37bff' },
  run_command: { name: 'SHELL DRAGON', color: '#ff3b5c' },
  merge_worktree: { name: 'MERGE TITAN', color: '#4fd8ff' }, // orchestrator: merge the RAID's branches
};
// what a request is called on screen: an equipment tool without its internal prefix ("use_equipment:calc/add" → "calc/add");
// a GameMaster tool by its name in the page's language ("gm:session_delete" → "Delete sessions": web/js/gm-tool-names.js)
export const toolShown = (tool) => gmToolName(tool) || String(tool || '').replace(/^(use_equipment|mcp):/, '');
// the tool and what it acts on, once (an equipment tool's target is its own name)
export const toolAndTarget = (ev) => {
  const shown = toolShown(ev.tool);
  return ev.target && ev.target !== shown ? `${shown} ${ev.target}` : shown;
};
// the boss for a request: the built-in ones by tool; an equipment's tool meets the RELIC WARDEN in the
// equipment's colour
export function bossOf(ev) {
  if (BOSS_OF[ev.tool]) return BOSS_OF[ev.tool];
  if (isGmTool(ev.tool)) return GM_BOSS;
  if (/^(use_equipment|mcp):/.test(String(ev.tool || ''))) return { name: isKrakenEquip(ev.equip) ? 'REPO KRAKEN' : 'RELIC WARDEN', color: (ev.equip && ev.equip.color) || '#00e5ff' };
  return { name: 'UNKNOWN BEAST', color: C.red };
}
const explainOf = new Map(); // approval id → its last approval.explain event
function paintExplain(ev) {
  encExplain.classList.toggle('pending', !!ev && ev.state === 'pending');
  if (!ev || ev.state === 'failed') {
    encExplain.hidden = true;
    encExplain.textContent = '';
    return;
  }
  encExplain.hidden = false;
  encExplain.textContent = ev.state === 'pending' ? t('main.enc.explainPending', { model: (ev.model && ev.model.label) || '' }) : `🤖 ${ev.text}`;
  encExplain.title = ev.state === 'done' ? t('main.enc.explainTitle') : '';
  requestAnimationFrame(encMore);
}
export function onExplain(ev) {
  explainOf.set(ev.id, ev);
  if (explainOf.size > 200) explainOf.delete(explainOf.keys().next().value);
  if (encounter.active && encounter.active.id === ev.id) paintExplain(ev);
}
// the scrolling part fades out at its bottom while more of the request is below (style.css .enc-body.more)
export function encMore() {
  const b = $('enc-body');
  b.classList.toggle('more', b.scrollHeight - b.scrollTop - b.clientHeight > 2);
}
// "… {heads} …" with each head as <code>, joined by "or"; a read-only command's head says so (ro: a Set of them)
function headsInto(node, key, heads, ro = new Set()) {
  const [before, after = ''] = t(key, { heads: '\u0000' }).split('\u0000');
  node.append(before);
  heads.forEach((h, i) => {
    if (i) node.append(t('main.enc.headsOr'));
    const c = document.createElement('code');
    c.textContent = h;
    node.append(c);
    if (ro.has(h)) node.append(t('main.enc.headRo'));
  });
  node.append(after);
}
const headsText = (heads) => heads.join(t('main.enc.headsOr'));
function renderScope(ev) {
  encScope.textContent = '';
  encScope.classList.toggle('warn', false);
  const high = ev.risk === 'high';
  // GameMaster's dangerous tools: what ALL (held) lets through, instead of ALWAYS
  if (ev.turnAll) {
    encScope.textContent = t('main.enc.scopeTurn', { tool: toolShown(ev.tool) });
  } else if (ev.tool === 'run_command' && high) {
    encScope.textContent = t('main.enc.scopeHigh');
    encScope.classList.add('warn');
  } else if (ev.tool === 'run_command' && Array.isArray(ev.heads) && ev.heads.length && !ev.noAlways) {
    headsInto(encScope, 'main.enc.scopeCmd', ev.heads, new Set(Array.isArray(ev.headsReadOnly) ? ev.headsReadOnly : []));
  } else if (ev.tool === 'run_command' && ev.headsWhy) {
    encScope.textContent = t(`main.enc.scopeWhy.${ev.headsWhy}`);
    encScope.classList.add('warn');
  } else if (ev.tool !== 'run_command' && !high && !ev.noAlways) {
    encScope.textContent = t('main.enc.scopeTool', { tool: toolShown(ev.tool) });
  }
  encScope.hidden = !encScope.textContent;
}
export const encounter = { active: null, queue: [], armedAt: 0, holdStart: 0, holding: false };
export const nativeModalOpen = () => !!document.querySelector('dialog[open]');

function renderPreview(text) {
  const pre = $('enc-preview');
  pre.textContent = '';
  for (const line of String(text || '').split('\n')) {
    const span = document.createElement('span');
    span.className = /^\+/.test(line) ? 'add' : /^-/.test(line) ? 'del' : /^\$/.test(line) ? 'cmd' : '';
    span.textContent = `${line}\n`;
    pre.appendChild(span);
  }
}

// the small line under PARRY / ALWAYS / DODGE, in two forms: what the button does with its key (.enc-long), and what
// it does only (.enc-short; a high-risk PARRY keeps "hold"). style.css shows the short one on a phone and on a
// narrow BOSS card (an open foldable, where English with the key was pressed into a column). Painted when a BOSS
// opens
function paintEncKeys() {
  const high = $('enc-allow-key').dataset.high === '1';
  const put = (id, long, short) => {
    const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
    $(id).replaceChildren(span('enc-long', long), span('enc-short', short));
  };
  put('enc-allow-key', t(high ? 'main.enc.allowHold' : 'main.enc.allowKey'), t(high ? 'main.enc.allowHoldTouch' : 'main.enc.allowTouch'));
  put('enc-always-key', t('html.enc.alwaysKey'), t('main.enc.alwaysTouch'));
  put('enc-turn-key', t('main.enc.turnKey'), t('main.enc.turnTouch'));
  put('enc-deny-key', t('html.enc.denyKey'), t('main.enc.denyTouch'));
}

export function openEncounter(ev) {
  diffView.close({ quiet: true }); // the BOSS is in the arena: the DIFF panel makes way
  if (ev.prohibited) return hazard.open(ev);
  if (encounter.active) {
    encounter.queue.push(ev);
    $('enc-queue').textContent = `+${encounter.queue.length} more waiting`;
    return;
  }
  encounter.active = ev;
  encounter.armedAt = performance.now() + 450; // ignore keys typed just before it appeared
  const boss = bossOf(ev);
  const high = ev.risk === 'high';
  const el = $('encounter');
  el.style.setProperty('--enc', toVar(high ? '#ff3b5c' : boss.color));
  $('enc-name').textContent = `${boss.name} · ${toolShown(ev.tool)}`;
  // (a GameMaster tool: its own name too, small, to look it up)
  if (gmToolName(ev.tool)) $('enc-name').appendChild(Object.assign(document.createElement('small'), { className: 'enc-raw', textContent: ev.tool }));
  $('enc-risk').textContent = `RISK ${String(ev.risk || 'medium').toUpperCase()}`;
  $('enc-note').textContent = [ev.target, ev.note].filter(Boolean).join(' — ');
  // who asks: a RAID worker, and / or the equipment whose tool it is
  const asks = [ev.worker && ev.worker.label ? t('party.enc.worker', { label: ev.worker.label }) : '', ev.equip ? t('main.enc.equip', { name: `${equipGlyph(ev.equip.icon)} ${ev.equip.name || ev.equip.id}` }) : ''].filter(Boolean);
  encWorker.hidden = !asks.length;
  encWorker.textContent = asks.join(' · ');
  paintExplain(explainOf.get(ev.id) || null);
  paintGmNote();
  renderPreview(ev.preview);
  $('enc-preview').classList.toggle('wrap', (Array.isArray(ev.list) && ev.list.length > 0) || ev.wrap === true);
  $('enc-always').hidden = high || !!ev.noAlways; // never offer "always" for destructive commands, nor where the server takes no "always" (a merge)
  // "allow all in this prompt": only GameMaster's dangerous tools offer it (server/gm/host.js permit), held 0.9 s
  $('enc-turn').hidden = !ev.turnAll;
  $('enc-turn-hold').style.transform = 'scaleX(0)';
  renderScope(ev);
  $('enc-body').scrollTop = 0; // a long request scrolls inside the card; it opens at its top
  $('enc-allow-key').dataset.high = high ? '1' : '';
  paintEncKeys();
  $('enc-queue').textContent = encounter.queue.length ? `+${encounter.queue.length} more waiting` : '';
  $('enc-hold').style.transform = 'scaleX(0)';
  el.hidden = false;
  requestAnimationFrame(encMore);
  setTimeout(encMore, 400); // again after the arena has grown (phones) and the card's entrance
  el.classList.add('arming');
  setTimeout(() => el.classList.remove('arming'), 450);
  if (!nativeModalOpen()) document.activeElement?.blur?.();
  // a decision must never sit behind a celebration: clear the banner (its resting state is hidden)
  $('banner').getAnimations({ subtree: true }).forEach((a) => a.cancel());
  arena.encounterStart({ tool: ev.tool, name: boss.name, color: high ? '#ff3b5c' : boss.color, risk: ev.risk, target: ev.target, worker: ev.worker || null, id: ev.id, equip: ev.equip || null });
  sfx.encounterStart(ev.risk);
  mobile.showStatus(); // on a phone the BOSS lives on the STATUS page: go there, and back once it is answered
  quest('☠', `BOSS: ${boss.name} · ${ev.worker && ev.worker.label ? `${ev.worker.label} · ` : ''}${toolAndTarget(ev)}`, boss.color);
}

// hide without deciding (you switched to another session; the request keeps waiting there)
export function hideEncounter() {
  encounter.active = null;
  encounter.queue = [];
  encounter.holding = false;
  $('encounter').hidden = true;
  arena.encounterDismiss();
  hazard.hide();
}

// hide the dialog; `local` = the user decided here (vs. resolved by the stream / turn end)
export function closeEncounter(decision, local) {
  const ev = encounter.active;
  if (!ev) return;
  mobile.restore();
  encounter.active = null;
  encounter.holding = false;
  $('encounter').hidden = true;
  // ('turn': allowed, and the same GameMaster tool for the rest of its turn)
  arena.encounterResolve(decision === 'turn' ? 'allow' : decision);
  if (turn) turn.view.approvalDone(ev.id, decision);
  if (local) {
    if (decision === 'deny') {
      sfx.dodge();
      celebrate(1, 'DODGE!', { kind: 'raid', color: C.cyan, sub: t('main.enc.deniedSub', { tool: toolShown(ev.tool) }) });
    } else {
      sfx.parry();
      const alwaysSub = Array.isArray(ev.heads) && ev.heads.length && ev.tool === 'run_command' ? t('main.enc.alwaysSubCmd', { heads: headsText(ev.heads) }) : t('main.enc.alwaysSub', { tool: toolShown(ev.tool) });
      const sub = decision === 'always' ? alwaysSub : decision === 'turn' ? t('main.enc.turnSub', { tool: toolShown(ev.tool) }) : t('main.enc.allowedSub', { tool: toolShown(ev.tool) });
      celebrate(1, decision === 'always' ? 'TRUSTED PARRY!' : 'PARRY!', { kind: 'raid', color: C.lemon, sub });
    }
  }
  quest(decision === 'deny' ? '↯' : '⚔', `${decision === 'deny' ? 'DODGE' : 'PARRY'} · ${toolShown(ev.tool)}${decision === 'always' ? ' (always)' : decision === 'turn' ? ` (${t('main.enc.turnQuest')})` : ''}`, decision === 'deny' ? C.cyan : C.lemon);
  focusInput();
  // the next waiting BOSS (it may have been answered elsewhere in the meantime)
  if (encounter.queue.length) setTimeout(() => encounter.queue.length && !encounter.active && openEncounter(encounter.queue.shift()), 450);
}

export function decide(decision, force = false) {
  const ev = encounter.active;
  if (!ev || (!force && performance.now() < encounter.armedAt)) return;
  if (decision === 'always' && (ev.risk === 'high' || ev.noAlways)) decision = 'allow'; // Shift+Enter where ALWAYS is not offered
  if (!REPLAY) {
    api('POST', '/api/approval', { id: ev.id, decision }).catch(() => {}); // (api: with the page pass, server/pass.js)
  }
  closeEncounter(decision, true);
}

// high-risk actions need Enter (or the button) held down for 0.9 s; ALL (kind 'turn') is held the same way, on its
// own button only
function startHold(kind = 'allow') {
  if (!encounter.active || encounter.holding || performance.now() < encounter.armedAt) return;
  encounter.holding = kind;
  encounter.holdStart = performance.now();
  const bar = $(kind === 'turn' ? 'enc-turn-hold' : 'enc-hold');
  const tick = () => {
    if (encounter.holding !== kind || !encounter.active) return;
    const k = Math.min(1, (performance.now() - encounter.holdStart) / 900);
    bar.style.transform = `scaleX(${k})`;
    if (Math.floor(k * 9) !== Math.floor((k - 0.02) * 9)) sfx.tick();
    if (k >= 1) {
      encounter.holding = false;
      decide(kind);
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function cancelHold() {
  if (!encounter.holding) return;
  encounter.holding = false;
  $('enc-hold').style.transform = 'scaleX(0)';
  $('enc-turn-hold').style.transform = 'scaleX(0)';
}
