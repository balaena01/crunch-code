// Session tabs. Three jobs:
//   1. what is it?   a stable number, an auto sigil + colour, a title from your first prompt
//   2. where is it?  Alt+1..9, Alt+J (next session that needs you), Ctrl+K (SESSION SELECT)
//   3. how is it?    a state glyph + motion per state, and a live activity line
// Identity (hue, sigil, title) and state (glyph, colour, motion) are kept on separate channels so
// a tab can be recognised and read at a glance at the same time.

import { readSSE } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { waitCount } from './gm-todo.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { groupHue } from './group-menu.js';
import { matchesTag, paintTags, reviewBadge, sessionTags, tagText } from './session-tags.js';

function paintReviewChip(chipEl, s) {
  if (!chipEl) return;
  if (!s || s.kind !== 'review') {
    if (!chipEl.hidden) {
      chipEl.hidden = true;
      chipEl.textContent = '';
      chipEl.className = 'stab-review-chip';
    }
    return;
  }
  const badge = reviewBadge(s.review || {});
  const label = tagText(badge);
  const cls = badge.verdict ? `stab-review-chip closed v-${badge.verdict}` : 'stab-review-chip';
  if (chipEl.hidden) chipEl.hidden = false;
  if (chipEl.textContent !== label) chipEl.textContent = label;
  if (chipEl.className !== cls) chipEl.className = cls;
}

function reviewTooltipLine(s) {
  if (!s || s.kind !== 'review') return '';
  const rev = s.review || {};
  const badge = reviewBadge(rev);
  return `\n🔒 ${badge.hint}${badge.verdict && rev.summary ? `\n${rev.summary}` : ''}`;
}

export const STATES = {
  blocked: { label: t('ses.state.blocked'), tag: 'NEEDS YOU', glyph: '☠', color: '#ff4f5e', rank: 0 },
  error: { label: t('ses.state.error'), tag: 'FAILED', glyph: '⚠', color: '#ff8a3d', rank: 1 },
  done: { label: t('ses.state.done'), tag: 'LOOT READY', glyph: '🎁', color: '#4fd8ff', rank: 2 },
  working: { label: t('ses.state.working'), tag: 'WORKING', glyph: '', color: '#ffe14f', rank: 3 },
  idle: { label: t('ses.state.idle'), tag: 'IDLE', glyph: '○', color: '#8f84b8', rank: 4 },
};
export const isAttention = (s) => !!s && (s.state === 'blocked' || s.state === 'done' || s.state === 'error');
export const isRunning = (s) => !!s && (s.state === 'working' || s.state === 'blocked');

export function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 45) return t('ses.ago.now');
  if (s < 3600) return t('ses.ago.min', { n: Math.round(s / 60) });
  if (s < 86400) return t('ses.ago.hour', { n: Math.round(s / 3600) });
  return t('ses.ago.day', { n: Math.round(s / 86400) });
}
const elapsed = (ts) => {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
};
// same trimming the server used for the approval target (40 chars, ends in …)
const short = (str, n) => {
  const a = Array.from(String(str == null ? '' : str).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

export function activityText(s) {
  if (!s) return '';
  if (s.state === 'working') return `${s.activity || '…'} · ${elapsed(s.startedAt || Date.now())}`;
  if (s.state === 'blocked') {
    // orchestrator: the PARTY SELECT gate waits for you to pick heroes ("<n> slots")
    if (s.pending && s.pending.kind === 'party') {
      const n = parseInt(s.pending.target, 10);
      return n > 0 ? t('party.act.gate', { n }) : t('party.act.gate0');
    }
    // the review of the prohibition suggestions on a first prompt (server/rules-suggest.js)
    if (s.pending && s.pending.kind === 'rules') return `📜 ${t('main.xb.rules', { n: s.pending.count || parseInt(s.pending.target, 10) || 0 })}`;
    // a skill session's "install it?" (server/skills/smith.js)
    if (s.pending && s.pending.kind === 'skill') return t('skills.smith.waiting', { name: s.pending.target || '' });
    // an AI's choice card (web/js/question.js): its question
    if (s.pending && s.pending.kind === 'question') return `${t('ask.xboss', { q: short(s.pending.target, 40) })}${s.pendingCount > 1 ? ` (+${s.pendingCount - 1})` : ''}`;
    const what = s.pending ? t(s.pending.prohibited ? 'ses.act.prohibited' : 'ses.act.blocked', { tool: s.pending.tool || '', target: short(s.pending.target, 40) }).trim() : s.activity;
    return `${what}${s.pendingCount > 1 ? ` (+${s.pendingCount - 1})` : ''}`;
  }
  if (!s.turns) return t('ses.act.empty');
  // a stopped turn's summary comes as a key so it follows the UI language
  const last = s.summaryKey && !isRunning(s) ? t(`srv.summary.${s.summaryKey}`) : s.activity;
  return `${last || ''} · ${ago(s.updatedAt)}`;
}

// Heartbeat watchdog constants for /api/events (server sends ': hb\n\n' every 15 s).
// Uses wall-clock Date.now() so iOS/Android sleep suspension time is counted accurately.
const HUB_STALE_MS = 45000;
const HUB_RESUME_STALE_MS = 18000;
const HUB_HIDDEN_RECONNECT_MS = 3000;

// ── data: the global feed of every session's state ─────────────────────
export class SessionHub {
  // onNote(ev): something found about a finished turn (a skill candidate: { type: 'skill.candidate', sessionId,
  // turnId, candidate, again? }, server/sessions.js noteTurn), or a queued prompt that could not be sent
  // ({ type: 'queue.error', sessionId, message })
  // onBattle(view): the shared battle of every session (server/battle.js), on connecting and as it changes.
  // onProgress(view): Cr, levels, the SHOP, STREAK (server/progress.js), on connecting and as it changes.
  // onGoal(goal): a GOAL step reached ({ id, step, threshold, next, reward })
  // onSync(sessions, previous): called once after all initial changes and removals, including empty snapshots.
  constructor({ onChange, onRemove, onStatus, onNote, onBattle, onProgress, onGoal, onGroups, onSync }) {
    this.map = new Map();
    this.groups = [];
    this.groupMap = new Map();
    this.onChange = onChange || (() => {});
    this.onRemove = onRemove || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onNote = onNote || (() => {});
    this.onBattle = onBattle || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onGoal = onGoal || (() => {});
    this.onGroups = onGroups || (() => {});
    this.onSync = onSync || (() => {});
    this.online = false;
    this.attempt = 0;
    this.leaving = false;
    this.retryTimer = 0;
    this.watchdogTimer = 0;
    this.lastChunkAt = Date.now();
    this.hiddenAt = 0;
    this.ready = new Promise((r) => (this.resolveReady = r));
  }

  start() {
    // leaving the page closes the feed (a browser allows only ~6 open connections to one server over
    // plain HTTP: feeds left open by reloads or a page kept in the back/forward cache would starve the
    // rest); coming back to a kept/backgrounded page opens it again.
    window.addEventListener('pagehide', () => {
      this.leaving = true;
      clearTimeout(this.retryTimer);
      this.retryTimer = 0;
      if (this.ctl) this.ctl.abort();
    });
    window.addEventListener('pageshow', (e) => {
      // On iOS Safari / PWA, pagehide can fire when backgrounded and pageshow may return with persisted=false.
      this.leaving = false;
      if (e.persisted || !this.online || !this.ctl) this.reconnect({ force: true });
      else this.checkResume();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.hiddenAt = Date.now();
        return;
      }
      this.leaving = false;
      this.checkResume();
    });
    window.addEventListener('online', () => {
      this.leaving = false;
      this.reconnect({ force: true });
    });
    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        if (this.leaving || document.visibilityState === 'hidden') return;
        if (this.ctl && Date.now() - this.lastChunkAt > HUB_STALE_MS) this.reconnect({ force: true });
      }, 5000);
    }
    this.connect();
  }

  checkResume() {
    const awayMs = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
    this.hiddenAt = 0;
    const staleMs = Date.now() - this.lastChunkAt;
    if (!this.online || !this.ctl || awayMs >= HUB_HIDDEN_RECONNECT_MS || staleMs >= HUB_RESUME_STALE_MS) {
      this.reconnect({ force: true });
    }
  }

  reconnect({ force = false } = {}) {
    if (this.leaving) return;
    if (!force && this.online && this.ctl && Date.now() - this.lastChunkAt < HUB_RESUME_STALE_MS) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    this.attempt = 0;
    this.connect();
  }

  async connect() {
    if (this.leaving) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    if (this.ctl) this.ctl.abort();
    const ctl = (this.ctl = new AbortController());
    this.lastChunkAt = Date.now();
    try {
      await readSSE('/api/events', {
        signal: ctl.signal,
        onChunk: () => (this.lastChunkAt = Date.now()),
        onEvent: (ev) => this.onEvent(ev),
      });
    } catch {
      /* dropped */
    }
    if (ctl !== this.ctl) return; // a newer connection took over
    this.ctl = null;
    if (this.online) {
      this.online = false;
      this.onStatus(false);
    }
    if (this.leaving) return;
    const delay = Math.min(8000, 500 * 2 ** this.attempt++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = 0;
      this.connect();
    }, delay);
  }

  onEvent(ev) {
    this.lastChunkAt = Date.now();
    if (ev.type === 'groups' && Array.isArray(ev.groups)) {
      this.setGroups(ev.groups);
      return;
    }
    if (ev.type === 'sessions') {
      const prev = this.map;
      this.map = new Map(ev.sessions.map((s) => [s.id, s]));
      this.attempt = 0;
      if (!this.online) {
        this.online = true;
        this.onStatus(true);
      }
      for (const s of ev.sessions) this.onChange(s, prev.get(s.id) || null, true);
      for (const id of prev.keys()) if (!this.map.has(id)) this.onRemove(id, true);
      this.onSync(ev.sessions, prev);
      this.resolveReady();
    } else if (ev.type === 'session') {
      this.upsert(ev.session);
    } else if (ev.type === 'session.removed') {
      this.map.delete(ev.id);
      this.onRemove(ev.id);
    } else if (ev.type === 'battle' && ev.battle) {
      this.onBattle(ev.battle);
    } else if (ev.type === 'progress' && ev.progress) {
      this.onProgress(ev.progress);
    } else if (ev.type === 'goal' && ev.goal) {
      this.onGoal(ev.goal);
    } else if (ev.type === 'skill.candidate' || ev.type === 'queue.error' || ev.type === 'skill.candidate.state' || ev.type === 'skill.installed' || ev.type === 'gm.notice' || ev.type === 'server.restart' || ev.type === 'update' || ev.type === 'crunchserver' || ev.type === 'storage' || ev.type === 'workflow.run.start' || ev.type === 'workflow.run.update' || ev.type === 'workflow.run.end') {
      // storage: free space or the cleanup changed ({ storage: GET /api/storage/status's view }: server/storage.js → storage-bar.js)
      // crunchserver: CrunchServer's partners changed ({ view: GET /api/crunch-server's view }: OPTIONS → MODELS)
      // server.restart: this server's restart ({ restart: GET /api/server's view }: server/restart.js)
      // update: a new version of Crunch Code ({ update: GET /api/update's view }: server/update.js)
      // queue.error: a queued prompt could not be sent as the next turn ({ sessionId, message }); a candidate's
      // state changed ({ candidate }); a skill was installed from a skill session ({ sessionId, parent, name, … });
      // gm.notice: a line in GameMaster's chat while it does not run ({ sessionId, notices }: server/gm/host.js)
      this.onNote(ev);
    }
  }

  setGroups(list) {
    this.groups = Array.isArray(list) ? list.slice() : [];
    this.groupMap = new Map(this.groups.map((g) => [g.id, g]));
    this.onGroups(this.groups);
  }

  groupList() {
    return this.groups;
  }

  group(id) {
    return (id && this.groupMap.get(id)) || null;
  }

  groupName(id) {
    const g = this.group(id);
    return g ? g.name : null;
  }

  upsert(meta) {
    const prev = this.map.get(meta.id) || null;
    this.map.set(meta.id, meta);
    this.onChange(meta, prev, false);
  }

  get(id) {
    return (id && this.map.get(id)) || null;
  }

  // by number; a skill session (kind 'skill', server/skills/smith.js) right after the session it was started from
  all() {
    const list = [...this.map.values()].sort((a, b) => a.seq - b.seq);
    const kids = new Map();
    for (const s of list) {
      if (s.kind !== 'skill' || !s.parent || !this.map.has(s.parent) || s.parent === s.id) continue;
      if (!kids.has(s.parent)) kids.set(s.parent, []);
      kids.get(s.parent).push(s);
    }
    if (!kids.size) return list;
    const out = [];
    const put = (s, depth) => {
      out.push(s);
      if (depth < 3) for (const k of kids.get(s.id) || []) put(k, depth + 1);
    };
    for (const s of list) if (!(s.kind === 'skill' && s.parent && this.map.has(s.parent) && s.parent !== s.id)) put(s, 0);
    return out.length === list.length ? out : list;
  }

  // the numbered tabs: GameMaster (kind 'gm') has its own place at the left end, outside them. The CrunchServer
  // partners' own sessions (meta.partner) come first, pinned (they are never archived); then grouped sessions in
  // group order; then ungrouped sessions
  open() {
    const open = this.all().filter((s) => !s.archived && s.kind !== 'gm');
    const partners = open.filter((s) => s.partner);
    const rest = open.filter((s) => !s.partner);
    if (!this.groups.length) return [...partners, ...rest];
    const byGroup = new Map();
    const ungrouped = [];
    for (const s of rest) {
      if (s.group && this.groupMap.has(s.group)) {
        if (!byGroup.has(s.group)) byGroup.set(s.group, []);
        byGroup.get(s.group).push(s);
      } else ungrouped.push(s);
    }
    const grouped = [];
    for (const g of this.groups) {
      const members = byGroup.get(g.id);
      if (members) grouped.push(...members);
    }
    return [...partners, ...grouped, ...ungrouped];
  }

  // GameMaster's session (server/gm/), or null
  gm() {
    for (const s of this.map.values()) if (s.kind === 'gm') return s;
    return null;
  }

  attention() {
    return this.all()
      .filter(isAttention)
      .sort((a, b) => STATES[a.state].rank - STATES[b.state].rank || a.updatedAt - b.updatedAt);
  }
}

// click-to-edit a title in place
function inlineEdit(span, initial, commit) {
  if (span.querySelector('input')) return;
  const input = document.createElement('input');
  input.className = 'inline-edit';
  input.value = initial;
  input.maxLength = 40;
  const old = span.textContent;
  span.textContent = '';
  span.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    span.textContent = save && v ? v : old;
    if (save && v && v !== initial) commit(v);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  input.addEventListener('click', (e) => e.stopPropagation());
}

function stateNode(s) {
  const st = STATES[s.state] || STATES.idle;
  // a prohibition's warning waits: ☣ instead of the BOSS's ☠
  if (s.state === 'blocked' && s.pending && s.pending.prohibited) return '☣'; // i18n-ok
  // an AI's choice card waits (web/js/question.js): the question icon instead of the BOSS's ☠
  if (s.state === 'blocked' && s.pending && s.pending.kind === 'question') return '❓'; // i18n-ok
  return s.state === 'working' ? '<i class="spin"></i>' : st.glyph;
}

// Right-click (mouse) or 500 ms long-press (touch): opens the element's menu and swallows the following click so a
// touch long-press neither selects the tab nor flips mobile.js back to the LOG page
export function bindContext(el, onMenu, { signal, resolve = () => el } = {}) {
  let press = 0;
  let touch = false;
  let held = false;
  let sx = 0;
  let sy = 0;
  const cancel = () => {
    clearTimeout(press);
    press = 0;
  };
  signal?.addEventListener('abort', cancel, { once: true });
  el.addEventListener('contextmenu', (e) => {
    const target = resolve(e);
    if (!target) return;
    e.preventDefault();
    cancel();
    if (touch) {
      if (held) return; // the long press opened it already (some phones send both)
      held = true;
    }
    onMenu(target, e);
  }, { signal });
  el.addEventListener('pointerdown', (e) => {
    cancel();
    held = false;
    touch = e.pointerType !== 'mouse';
    if (!touch || !e.isPrimary) return;
    const target = resolve(e);
    if (!target) return;
    sx = e.clientX;
    sy = e.clientY;
    press = setTimeout(() => {
      held = true;
      if (el.isConnected) onMenu(target, e);
    }, 500);
  }, { signal });
  el.addEventListener('pointermove', (e) => {
    if (!press) return;
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel();
  }, { signal });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
    el.addEventListener(ev, cancel, { signal });
  }
  return () => {
    if (!held) return false;
    held = false;
    return true;
  };
}

// ── the tab strip ───────────────────────────────────────────────────────
export class SessionBar {
  // hasDraft(id): the session has a draft in the input (main.js drafts): a pencil on the corner of its sigil
  // onGm(): GameMaster's tab was pressed (open it, or start it); onGmMenu(anchor): its menu (right-click / long press)
  // onSessionMenu(id, anchor) / onGroupMenu(gid, anchor): right-click / long-press menus; onSetGroup(id, gid): drag & drop
  constructor(el, { hub, focused, onSelect, onNew, onClose, onRename, onSwitcher, onJump, hasDraft = () => false, onGm = () => {}, onGmMenu = () => {}, onSessionMenu = () => {}, onGroupMenu = () => {}, onSetGroup = () => {} }) {
    Object.assign(this, { el, hub, focused, onSelect, onNew, onClose, onRename, onSwitcher, onJump, hasDraft, onGm, onGmMenu, onSessionMenu, onGroupMenu, onSetGroup });
    el.innerHTML = `
      <button class="gmaster-tab" type="button" title="${t('gmaster.tab.title')}"><span class="gmaster-ic">${ic('gm')}</span><span class="gmaster-body"><b>GameMaster</b><small class="gmaster-act"></small></span><span class="stab-state gmaster-state"></span><span class="gmaster-badges"><em class="gmaster-wait" hidden></em><em class="gmaster-badge" hidden></em></span><i class="stab-bar"></i></button>
      <div class="stabs" role="tablist" aria-label="${t('ses.bar.aria')}"></div>
      <button class="stab-new" title="${t('ses.bar.new')}" aria-label="${t('ses.bar.newAria')}">＋</button>
      <div class="sbar-spacer"></div>
      <span class="sbar-offline" hidden>${t('ses.bar.offline')}</span>
      <button class="attn" hidden title="${t('ses.bar.attn')}"></button>
      <button class="sbar-all" title="${t('ses.bar.all')}">☰ SESSIONS<small></small></button>`;
    this.list = el.querySelector('.stabs');
    this.attn = el.querySelector('.attn');
    this.gmTab = el.querySelector('.gmaster-tab');
    const gmHeld = bindContext(this.gmTab, () => this.onGmMenu(this.gmTab));
    this.gmTab.addEventListener('click', (e) => {
      if (gmHeld()) {
        e.stopPropagation();
        return;
      }
      this.onGm();
    });
    this.tabs = new Map();
    this.popTabs = new Map(); // sessionId → row element inside the open group popover
    this.groupEls = new Map(); // groupId → { wrap, head, statesHtml }
    this.openGroupId = null;
    this.draggingId = null;
    this.dragFromPop = false;
    this.draggingEl = null;
    this.lastFocus = null;
    // Floating vertical session list popover for the active group button (mounted on document.body via popover.js)
    const popRoot = document.createElement('div');
    popRoot.className = 'model-menu sgrp-pop';
    popRoot.hidden = true;
    popRoot.setAttribute('role', 'menu');
    popRoot.innerHTML = `<div class="mm-head sgrp-pop-head"><i class="sgrp-pop-dot"></i><b class="sgrp-pop-title"></b><small class="sgrp-pop-count"></small><button type="button" class="sgrp-pop-more" title="${t('grp.pop.more')}" aria-label="${t('grp.pop.more')}">⋯</button></div><div class="sgrp-pop-list"></div>`;
    this.popList = popRoot.querySelector('.sgrp-pop-list');
    popRoot.querySelector('.sgrp-pop-more').addEventListener('click', (e) => {
      e.stopPropagation();
      const gid = this.openGroupId;
      const rec = gid && this.groupEls.get(gid);
      if (gid && rec) this.onGroupMenu(gid, rec.head);
    });
    document.body.appendChild(popRoot);
    this.groupPop = {
      root: popRoot,
      close: (refocus = false, opts = {}) => this.closeGroupPop({ refocus, force: !!opts.force }),
    };
    closeOnOutside(this.groupPop);
    // Drop target shown while dragging a grouped session, so you can drag it out even when no ungrouped tab exists
    this.ungroupDrop = document.createElement('div');
    this.ungroupDrop.className = 'stab-ungroup-drop';
    this.ungroupDrop.textContent = t('grp.drop.ungroup');
    this.ungroupDrop.hidden = true;
    this.ungroupDrop.addEventListener('dragover', (e) => {
      if (!this.draggedId(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      this.ungroupDrop.classList.add('drop-over');
    });
    this.ungroupDrop.addEventListener('dragleave', () => this.ungroupDrop.classList.remove('drop-over'));
    this.ungroupDrop.addEventListener('drop', (e) => {
      const sid = this.draggedId(e);
      if (!sid) return;
      e.preventDefault();
      e.stopPropagation();
      const fromPop = this.dragFromPop;
      this.endDrag();
      const s = this.hub.get(sid);
      if (s && s.group) this.onSetGroup(sid, null);
      if (fromPop) this.closeGroupPop({ force: true });
    });
    // Dropping a grouped tab onto the strip outside any group also removes it from its group
    this.list.addEventListener('dragover', (e) => {
      if (e.target.closest('.stab-group') || e.target.closest('.stab-ungroup-drop')) return;
      const sid = this.draggedId(e);
      const s = sid && this.hub.get(sid);
      if (!s || !s.group) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    this.list.addEventListener('drop', (e) => {
      if (e.target.closest('.stab-group') || e.target.closest('.stab-ungroup-drop')) return;
      const sid = this.draggedId(e);
      const s = sid && this.hub.get(sid);
      if (!s || !s.group) return;
      e.preventDefault();
      const fromPop = this.dragFromPop;
      this.endDrag();
      this.onSetGroup(sid, null);
      if (fromPop) this.closeGroupPop({ force: true });
    });
    el.querySelector('.stab-new').addEventListener('click', () => this.onNew());
    el.querySelector('.sbar-all').addEventListener('click', () => this.onSwitcher());
    this.attn.addEventListener('click', () => this.onJump());
    this.list.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        this.list.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    setInterval(() => this.tick(), 1000);
  }

  draggedId(e) {
    if (this.draggingId) return this.draggingId;
    try {
      const id = e.dataTransfer && (e.dataTransfer.getData('text/crunch-session') || e.dataTransfer.getData('text/plain'));
      return id && this.hub.get(id) ? id : null;
    } catch {
      return null;
    }
  }

  clearDropOver() {
    this.ungroupDrop.classList.remove('drop-over');
    for (const g of this.groupEls.values()) g.wrap.classList.remove('drop-over');
  }

  beginDrag(s, el, e, { fromPop = false } = {}) {
    const cur = this.hub.get(s.id) || s;
    this.draggingId = s.id;
    this.dragFromPop = fromPop;
    this.draggingEl = el;
    el.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/crunch-session', s.id);
      e.dataTransfer.setData('text/plain', s.id);
    }
    this.ungroupDrop.hidden = !cur.group;
  }

  endDrag(el = null) {
    const target = el || this.draggingEl;
    if (target) target.classList.remove('dragging');
    this.draggingId = null;
    this.dragFromPop = false;
    this.draggingEl = null;
    this.ungroupDrop.hidden = true;
    this.clearDropOver();
  }

  openGroupPop(gid) {
    const g = this.hub.group(gid);
    const rec = this.groupEls.get(gid);
    if (!g || !rec) return;
    if (this.openGroupId === gid && !this.groupPop.root.hidden) {
      this.closeGroupPop({ force: true });
      return;
    }
    this.openGroupId = gid;
    this.renderGroupPop();
    showPopover(this.groupPop, rec.head);
    this.render();
  }

  closeGroupPop({ refocus = false, force = false } = {}) {
    if (this.draggingId && !force) return;
    const wasOpen = !this.groupPop.root.hidden || this.openGroupId != null;
    this.openGroupId = null;
    this.popTabs.clear();
    this.popList.innerHTML = '';
    if (!this.groupPop.root.hidden) hidePopover(this.groupPop, refocus);
    if (wasOpen) this.render();
  }

  renderGroupPop() {
    const gid = this.openGroupId;
    if (!gid) return;
    const g = this.hub.group(gid);
    const open = this.hub.open();
    const fid = this.focused();
    const members = [];
    open.forEach((s, i) => {
      if (!s.partner && s.group === gid) members.push({ s, i });
    });
    if (!g || !members.length) {
      this.closeGroupPop({ force: true });
      return;
    }
    const root = this.groupPop.root;
    root.style.setProperty('--ghue', groupHue(g.id));
    root.setAttribute('aria-label', g.name);
    const titleEl = root.querySelector('.sgrp-pop-title');
    if (titleEl.textContent !== g.name) titleEl.textContent = g.name;
    const countEl = root.querySelector('.sgrp-pop-count');
    const cnt = String(members.length);
    if (countEl.textContent !== cnt) countEl.textContent = cnt;

    const wantIds = members.map((m) => m.s.id);
    for (const [id, row] of this.popTabs) {
      if (!wantIds.includes(id)) {
        row.remove();
        this.popTabs.delete(id);
      }
    }
    const desired = [];
    for (const { s, i } of members) {
      let row = this.popTabs.get(s.id);
      if (!row) {
        row = this.make(s, { inPop: true });
        this.popTabs.set(s.id, row);
      }
      this.fill(row, s, i, s.id === fid);
      desired.push(row);
    }
    const cur = [...this.popList.children];
    if (cur.length !== desired.length || cur.some((n, idx) => n !== desired[idx])) {
      desired.forEach((n) => this.popList.appendChild(n));
    }
  }

  setOnline(on) {
    this.el.querySelector('.sbar-offline').hidden = on;
  }

  make(s, { inPop = false } = {}) {
    const tab = document.createElement('div');
    tab.className = inPop ? 'stab sgrp-row' : 'stab';
    tab.dataset.id = s.id;
    tab.setAttribute('role', inPop ? 'menuitem' : 'tab');
    tab.draggable = !s.partner;
    // stab-no: the session's number (#34, the one GameMaster writes), before what it does; stab-raid: the RAID mark on
    // the sigil's corner, where GameMaster's mark is (both: they take turns, see tick)
    tab.innerHTML = `<span class="stab-key"></span><span class="stab-sigil"></span><i class="stab-draft" aria-hidden="true">${ic('✎')}</i><i class="stab-gmaster" aria-hidden="true">${ic('gm')}</i><i class="stab-raid" aria-hidden="true">RAID</i><span class="stab-body"><span class="stab-title"></span><span class="stab-line"><b class="stab-no"></b><span class="stab-review-chip" hidden></span><span class="stab-act"></span></span></span><span class="stab-state"></span><button class="stab-x" title="${t('ses.tab.close')}" aria-label="${t('ses.tab.closeAria')}">×</button><i class="stab-bar"></i>`;
    // (a partner's own session is never closed: its × is hidden, and the middle click does nothing there)
    const pinned = () => !!(this.hub.get(s.id) || s).partner;
    const held = bindContext(tab, () => {
      if (pinned()) return;
      if (inPop) {
        // Anchor to the visible group button in the tab bar so the context menu stays positioned after popover.js closes the list
        const cur = this.hub.get(s.id) || s;
        const rec = cur.group && this.groupEls.get(cur.group);
        this.onSessionMenu(s.id, (rec && rec.head) || tab);
      } else {
        this.onSessionMenu(s.id, tab);
      }
    });
    tab.addEventListener('click', (e) => {
      if (held()) {
        e.stopPropagation();
        return;
      }
      if (e.target.closest('.stab-x')) {
        if (!pinned()) this.onClose(s.id);
      } else {
        if (inPop) this.closeGroupPop({ force: true });
        this.onSelect(s.id);
      }
    });
    tab.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        if (!pinned()) this.onClose(s.id);
      }
    });
    tab.querySelector('.stab-title').addEventListener('dblclick', (e) => {
      e.stopPropagation();
      this.rename(s.id);
    });
    tab.addEventListener('dragstart', (e) => {
      if (pinned()) {
        e.preventDefault();
        return;
      }
      this.beginDrag(s, tab, e, { fromPop: inPop });
    });
    tab.addEventListener('dragend', () => {
      this.endDrag(tab);
    });
    return tab;
  }

  makeGroup(g) {
    const wrap = document.createElement('div');
    wrap.className = 'stab-group';
    wrap.dataset.group = g.id;
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'sgrp-head';
    head.innerHTML = `<span class="sgrp-body"><span class="sgrp-top"><span class="sgrp-caret"></span><span class="sgrp-name"></span><span class="sgrp-count"></span></span><span class="sgrp-active" hidden></span></span><span class="sgrp-states"></span><i class="stab-bar"></i>`;
    wrap.append(head);
    const held = bindContext(head, () => this.onGroupMenu(g.id, head));
    head.addEventListener('click', (e) => {
      e.stopPropagation();
      if (held()) return;
      this.openGroupPop(g.id);
    });
    wrap.addEventListener('dragover', (e) => {
      const sid = this.draggedId(e);
      const s = sid && this.hub.get(sid);
      if (!s || s.partner) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      wrap.classList.add('drop-over');
    });
    wrap.addEventListener('dragleave', (e) => {
      if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('drop-over');
    });
    wrap.addEventListener('drop', (e) => {
      const sid = this.draggedId(e);
      const s = sid && this.hub.get(sid);
      if (!s || s.partner) return;
      e.preventDefault();
      e.stopPropagation();
      const fromPop = this.dragFromPop;
      this.endDrag();
      if (s.group !== g.id) this.onSetGroup(sid, g.id);
      if (fromPop) this.closeGroupPop({ force: true });
    });
    return { wrap, head, statesHtml: '' };
  }

  fillGroup(rec, g, members, fid) {
    const isOpen = this.openGroupId === g.id && !this.groupPop.root.hidden;
    const { wrap, head } = rec;
    wrap.style.setProperty('--ghue', groupHue(g.id));
    head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    head.classList.toggle('pop-open', isOpen);
    head.querySelector('.sgrp-caret').textContent = isOpen ? '▴' : '▾';
    const nameEl = head.querySelector('.sgrp-name');
    if (nameEl.textContent !== g.name) nameEl.textContent = g.name;
    const countEl = head.querySelector('.sgrp-count');
    const cnt = String(members.length);
    if (countEl.textContent !== cnt) countEl.textContent = cnt;

    const active = members.find((s) => s.id === fid) || null;
    head.classList.toggle('has-active', !!active);
    const activeEl = head.querySelector('.sgrp-active');
    const activeTxt = active ? `${active.seq ? `#${active.seq} ` : ''}${active.title}` : '';
    activeEl.hidden = !active;
    if (activeEl.textContent !== activeTxt) activeEl.textContent = activeTxt;

    const blocked = members.filter((s) => s.state === 'blocked');
    const errors = members.filter((s) => s.state === 'error');
    const dones = members.filter((s) => s.state === 'done');
    const working = members.filter((s) => s.state === 'working');
    const topState = blocked.length ? 'blocked' : errors.length ? 'error' : dones.length ? 'done' : working.length ? 'working' : 'idle';
    head.dataset.state = topState;

    const parts = [];
    if (blocked.length) {
      const icon = blocked.every((x) => x.pending && x.pending.prohibited) ? '☣' : blocked.every((x) => x.pending && x.pending.kind === 'question') ? '❓' : '☠'; // i18n-ok
      parts.push(`<span class="sgrp-st sgrp-st-blocked">${icon}${blocked.length}</span>`);
    }
    if (errors.length) parts.push(`<span class="sgrp-st sgrp-st-error">⚠${errors.length}</span>`);
    if (dones.length) parts.push(`<span class="sgrp-st sgrp-st-done">🎁${dones.length}</span>`);
    if (working.length) parts.push(`<span class="sgrp-st sgrp-st-working"><i class="spin"></i>${working.length}</span>`);
    const html = parts.join('');
    if (rec.statesHtml !== html) {
      rec.statesHtml = html;
      head.querySelector('.sgrp-states').innerHTML = html;
    }

    const summary = [
      blocked.length ? t('grp.tab.blocked', { n: blocked.length }) : '',
      errors.length ? t('grp.tab.error', { n: errors.length }) : '',
      dones.length ? t('grp.tab.done', { n: dones.length }) : '',
      working.length ? t('grp.tab.working', { n: working.length }) : '',
    ].filter(Boolean);
    head.title = `${g.name} (${members.length})${summary.length ? `\n${summary.join(' · ')}` : ''}\n${isOpen ? t('grp.tab.closeList') : t('grp.tab.openList')} · ${t('grp.tab.menuHint')}`;
  }

  rename(id) {
    const s = this.hub.get(id);
    if (!s || s.partner) return; // (a partner's session is named as the partner: OPTIONS → MODELS)
    let tab = this.tabs.get(id);
    if (!tab && s.group && this.hub.group(s.group)) {
      if (this.openGroupId !== s.group || this.groupPop.root.hidden) this.openGroupPop(s.group);
      tab = this.popTabs.get(id);
    }
    if (!tab) return;
    inlineEdit(tab.querySelector('.stab-title'), s.title, (v) => this.onRename(id, v));
  }

  fill(tab, s, i, active) {
    const st = STATES[s.state] || STATES.idle;
    if (tab.dataset.state !== s.state) {
      tab.dataset.state = s.state;
      tab.querySelector('.stab-state').innerHTML = stateNode(s);
    }
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.style.setProperty('--hue', s.hue);
    tab.querySelector('.stab-key').textContent = i < 9 ? String(i + 1) : '';
    tab.querySelector('.stab-sigil').textContent = s.sigil || '◆';
    // FULL ACCESS shows on the tab itself: that session acts without asking
    tab.classList.toggle('perm-full', s.permission === 'full');
    tab.classList.toggle('perm-read', s.permission === 'read');
    tab.classList.toggle('stab-skill', s.kind === 'skill'); // a skill session: a smaller tab after its parent
    tab.classList.toggle('stab-review', s.kind === 'review'); // GM Audit/Review session (read-only)
    tab.classList.toggle('rv-closed', s.kind === 'review' && !!(s.review && s.review.state === 'closed'));
    tab.classList.toggle('stab-partner', !!s.partner); // a CrunchServer partner's own session: pinned, no ×
    tab.classList.toggle('by-gmaster', !!s.gmWatched); // GameMaster watches it: its mark on the corner
    tab.classList.toggle('raiding', s.runKind === 'orch'); // it runs a RAID: the RAID mark on the same corner
    const no = s.seq ? `#${s.seq}` : '';
    const noEl = tab.querySelector('.stab-no');
    if (noEl.textContent !== no) noEl.textContent = no;
    paintReviewChip(tab.querySelector('.stab-review-chip'), s);
    const title = tab.querySelector('.stab-title');
    if (!title.querySelector('input')) title.textContent = s.title;
    tab.querySelector('.stab-act').textContent = this.folderTag(s) + activityText(s);
    const draft = !!this.hasDraft(s.id);
    tab.classList.toggle('has-draft', draft);
    tab.title = `${no ? `${no} ` : ''}${s.title}${s.runKind === 'orch' ? ' · RAID' : ''}${reviewTooltipLine(s)}\n${st.label}\n📁 ${s.workspace || t('ses.tab.noFolder')}${s.branch ? `  ⎇ ${s.branch}` : ''}\n🤖 ${s.modelLabel}${s.permission === 'full' ? `\n⚡ ${t('common.perm.fullTab')}` : ''}${s.preview ? `\n${t('ses.tab.preview', { text: s.preview })}` : ''}${draft ? `\n${t('ses.tab.draft')}` : ''}${s.gmWatched ? `\n${t(s.gmBy ? 'gmaster.child' : 'gmaster.watched')}` : ''}${s.partner ? `\n${t('ses.tab.partner')}` : ''}\n${t('ses.tab.turns', { n: s.turns })}`;
  }

  // the folder only earns tab space when sessions span more than one folder
  folderTag(s) {
    return this.multiFolder ? `📁${s.folder} · ` : '';
  }

  // GameMaster's own tab at the left end: its state like any tab, the notices it holds, or "START" before it exists
  renderGm(fid) {
    const g = this.hub.gm();
    const tab = this.gmTab;
    const hidden = !!(g && g.gm && g.gm.shown === false);
    tab.hidden = hidden;
    if (hidden) return;
    tab.classList.toggle('active', !!g && g.id === fid);
    tab.classList.toggle('none', !g);
    tab.classList.toggle('perm-full', !!g && g.permission === 'full');
    const state = g ? g.state : 'idle';
    if (tab.dataset.state !== state || tab.dataset.kind !== (g && g.pending ? g.pending.kind || '' : '')) {
      tab.dataset.state = state;
      tab.dataset.kind = g && g.pending ? g.pending.kind || '' : '';
      tab.querySelector('.gmaster-state').innerHTML = g ? stateNode(g) : '';
    }
    tab.querySelector('.gmaster-act').textContent = g ? activityText(g) : t('gmaster.tab.start');
    const info = g && g.gm ? g.gm : null;
    // the notices not told to it yet, less the ones already in its chat (a waiting item's card, a skill line)
    const count = info ? (info.badge != null ? info.badge : info.notices) : 0;
    const badge = tab.querySelector('.gmaster-badge');
    badge.hidden = !count;
    badge.textContent = count ? t('gmaster.tab.notices', { n: count }) : '';
    // what waits for the user (its TODO's "waiting for you": web/js/gm-todo.js)
    const waits = g ? waitCount(this.hub) : 0;
    const wait = tab.querySelector('.gmaster-wait');
    wait.hidden = !waits;
    wait.textContent = waits ? t('gmaster.tab.waits', { n: waits }) : '';
    // (no folder: GameMaster's is fixed, server/gm/host.js)
    // (held for usage with its %: the same number as the line above its input, gm.js heldLine)
    const heldKey = info && info.held === 'usage' && Number.isFinite(info.heldPct) ? 'usagePct' : info && info.held;
    tab.title = g ? `${t('gmaster.tab.title')}${info && info.held ? `\n${t(`gmaster.tab.held.${heldKey}`, { n: info.wake ? info.wake.max : 10, pct: info.heldPct })}` : ''}\n🤖 ${g.modelLabel}` : t('gmaster.tab.startTitle');
  }

  render() {
    const open = this.hub.open();
    const fid = this.focused();
    this.renderGm(fid);
    this.multiFolder = new Set(open.map((s) => s.workspace)).size > 1;

    const indexById = new Map(open.map((s, i) => [s.id, i]));
    const partners = open.filter((s) => s.partner);
    const rest = open.filter((s) => !s.partner);
    const byGroup = new Map();
    const ungrouped = [];
    for (const s of rest) {
      if (s.group && this.hub.group(s.group)) {
        if (!byGroup.has(s.group)) byGroup.set(s.group, []);
        byGroup.get(s.group).push(s);
      } else ungrouped.push(s);
    }
    const barSessions = [...partners, ...ungrouped];
    const barIds = new Set(barSessions.map((s) => s.id));
    for (const [id, tab] of this.tabs) {
      if (!barIds.has(id)) {
        tab.remove();
        this.tabs.delete(id);
      }
    }
    for (const s of barSessions) {
      let tab = this.tabs.get(s.id);
      if (!tab) {
        tab = this.make(s);
        this.tabs.set(s.id, tab);
        tab.animate([{ transform: 'translateY(-14px) scale(0.85)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,1.5,.4,1)' });
      }
      this.fill(tab, s, indexById.get(s.id) ?? 0, s.id === fid);
    }

    const activeGroups = this.hub.groupList().filter((g) => byGroup.has(g.id));
    const activeGids = new Set(activeGroups.map((g) => g.id));
    for (const [gid, rec] of this.groupEls) {
      if (!activeGids.has(gid)) {
        rec.wrap.remove();
        this.groupEls.delete(gid);
      }
    }

    const desiredTop = [];
    for (const s of partners) desiredTop.push(this.tabs.get(s.id));
    for (const g of activeGroups) {
      let rec = this.groupEls.get(g.id);
      if (!rec) {
        rec = this.makeGroup(g);
        this.groupEls.set(g.id, rec);
      }
      this.fillGroup(rec, g, byGroup.get(g.id), fid);
      desiredTop.push(rec.wrap);
    }
    for (const s of ungrouped) desiredTop.push(this.tabs.get(s.id));
    desiredTop.push(this.ungroupDrop);

    const curTop = [...this.list.children];
    if (curTop.length !== desiredTop.length || curTop.some((n, idx) => n !== desiredTop[idx])) {
      desiredTop.forEach((n) => this.list.appendChild(n));
    }

    if (this.openGroupId && !this.groupPop.root.hidden) {
      if (!activeGids.has(this.openGroupId)) this.closeGroupPop({ force: true });
      else this.renderGroupPop();
    }

    // attention pill: what needs you, by kind
    const att = this.hub.attention();
    const n = (k) => att.filter((s) => s.state === k).length;
    const parts = [];
    if (n('blocked')) parts.push(`<b class="a-blocked">☠ ${n('blocked')}</b>`);
    if (n('error')) parts.push(`<b class="a-error">⚠ ${n('error')}</b>`);
    if (n('done')) parts.push(`<b class="a-done">🎁 ${n('done')}</b>`);
    this.attn.hidden = !parts.length;
    this.attn.innerHTML = `${parts.join('')}<small>Alt+J</small>`;
    this.attn.classList.toggle('hot', n('blocked') > 0);
    const archived = this.hub.all().length - open.length;
    this.el.querySelector('.sbar-all small').textContent = archived ? ` +${archived}` : '';
    if (fid !== this.lastFocus) {
      this.lastFocus = fid;
      const tab = this.visibleEl(fid);
      // scroll only the tab strip: scrollIntoView would also move the page around it (the phone pager)
      const strip = tab && tab.closest('.stabs');
      if (strip) {
        const a = strip.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        if (b.left < a.left) strip.scrollLeft -= a.left - b.left;
        else if (b.right > a.right) strip.scrollLeft += b.right - a.right;
      }
    }
  }

  // Visible tab element for a session: its own tab when ungrouped, or its group button in the tab bar when grouped
  visibleEl(id) {
    const s = this.hub.get(id);
    if (s && !s.partner && s.group) {
      const rec = this.groupEls.get(s.group);
      if (rec) return rec.head;
    }
    return this.tabs.get(id) || null;
  }

  tick() {
    // a tab that has both GameMaster's mark and the RAID mark shows them in turn, 3 s each (style.css .mark-swap;
    // with less motion, the OS's or CALM, the RAID mark stays)
    const swap = Math.floor(Date.now() / 3000) % 2 === 1;
    if (this.el.classList.contains('mark-swap') !== swap) this.el.classList.toggle('mark-swap', swap);
    if (this.groupPop.root.classList.contains('mark-swap') !== swap) this.groupPop.root.classList.toggle('mark-swap', swap);
    for (const [id, tab] of this.tabs) {
      const s = this.hub.get(id);
      if (s) tab.querySelector('.stab-act').textContent = this.folderTag(s) + activityText(s);
    }
    if (!this.groupPop.root.hidden) {
      for (const [id, row] of this.popTabs) {
        const s = this.hub.get(id);
        if (s) row.querySelector('.stab-act').textContent = this.folderTag(s) + activityText(s);
      }
    }
    const g = this.hub.gm();
    if (g && !this.gmTab.hidden) this.gmTab.querySelector('.gmaster-act').textContent = activityText(g);
  }

  ping(id) {
    const tab = this.visibleEl(id);
    if (!tab) return;
    tab.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(-7px) rotate(-2deg)' }, { transform: 'translateY(0) rotate(2deg)' }, { transform: 'translateY(-3px)' }, { transform: 'none' }],
      { duration: 520, easing: 'ease-out' },
    );
  }

  // the session's work just counted in the shared battle: its tab lights up for a moment (style.css .stab-hit)
  hit(id) {
    const tab = this.visibleEl(id);
    if (!tab) return;
    tab.classList.remove('stab-hit');
    void tab.offsetWidth;
    tab.classList.add('stab-hit');
  }

  rect(id) {
    const tab = this.visibleEl(id);
    return tab ? tab.getBoundingClientRect() : null;
  }
}

// ── SESSION SELECT: every session grouped by what it needs from you ─────
// (GameMaster is not in the groups: it has its own row on top)
const GROUPS = [
  { key: 'blocked', title: t('ses.group.blocked'), test: (s) => !s.archived && s.state === 'blocked' },
  { key: 'loot', title: t('ses.group.loot'), test: (s) => !s.archived && (s.state === 'done' || s.state === 'error') },
  { key: 'working', title: t('ses.group.working'), test: (s) => !s.archived && s.state === 'working' },
  { key: 'idle', title: t('ses.group.idle'), test: (s) => !s.archived && s.state === 'idle' },
  { key: 'archived', title: t('ses.group.archived'), test: (s) => s.archived },
].map((g) => ({ ...g, test: (s) => s.kind !== 'gm' && g.test(s) }));

export class Switcher {
  // onGm(): GameMaster's row (open it; start it; show it again when hidden)
  constructor(el, { hub, focused, onSelect, onRename, onArchive, onDelete, onNew, hasDraft = () => false, onGm = () => {} }) {
    Object.assign(this, { el, hub, focused, onSelect, onRename, onArchive, onDelete, onNew, hasDraft, onGm });
    el.innerHTML = `
      <div class="sw-card" role="dialog" aria-label="SESSION SELECT" tabindex="-1">
        <div class="sw-head"><b>SESSION SELECT</b><input class="sw-q" placeholder="${t('ses.sw.search')}" spellcheck="false"><button class="chip sw-new">＋ NEW</button><button class="chip icon sw-close" type="button" title="${t('ses.sw.close')} (Esc)" aria-label="${t('ses.sw.close')}">✕</button></div>
        <div class="sw-list"></div>
        <div class="sw-foot"><span><kbd>↑</kbd><kbd>↓</kbd> ${t('ses.sw.select')}</span><span><kbd>Enter</kbd> ${t('ses.sw.open')}</span><span><kbd>F2</kbd> ${t('ses.sw.rename')}</span><span><kbd>Esc</kbd> ${t('ses.sw.close')}</span></div>
      </div>`;
    this.card = el.querySelector('.sw-card');
    this.q = el.querySelector('.sw-q');
    this.listEl = el.querySelector('.sw-list');
    this.sel = 0;
    this.rows = [];
    this.layout = null; // which rows there are, in what order (render: the same layout only rewrites the rows' words)
    this.armed = new Map(); // session id → when its "delete?" ends (it outlives the list being made again)
    this.refreshing = 0;
    // the search: the list made again from its top, the first row picked
    this.q.addEventListener('input', () => {
      this.sel = 0;
      this.render();
      this.listEl.scrollTop = 0;
    });
    this.card.addEventListener('keydown', (e) => {
      if (e.target === this.card || e.target === this.q) this.key(e);
    });
    el.querySelector('.sw-new').addEventListener('click', () => {
      this.close();
      this.onNew();
    });
    // a phone has no Esc: the ✕ closes it (as Esc and a tap outside the card do)
    el.querySelector('.sw-close').addEventListener('click', () => this.close());
    el.addEventListener('pointerdown', (e) => {
      if (e.target === el) this.close();
    });
  }

  get isOpen() {
    return !this.el.hidden;
  }

  open({ focusSearch = !document.documentElement.hasAttribute('data-tavern-phone') } = {}) {
    this.el.hidden = false;
    this.q.value = '';
    this.q.placeholder = document.documentElement.hasAttribute('data-tavern') ? t('ult.findAll') : t('ses.sw.search');
    const att = this.hub.attention()[0];
    this.layout = null; // made fresh, from the top
    this.render();
    this.listEl.scrollTop = 0;
    // start on what needs you first, else on the current session
    const target = att ? att.id : this.focused();
    this.sel = Math.max(0, this.rows.findIndex((r) => r.id === target));
    this.highlight(true);
    // Opening from GameMaster's status bar should dismiss the composer keyboard, even while typing.
    if (focusSearch) this.q.focus();
    else this.card.focus({ preventScroll: true });
  }

  close() {
    this.el.hidden = true;
  }

  // The list: GameMaster's row on top, then the groups. A session at work changes many times a second (what it does
  // now, its numbers): while the same rows stand in the same order (this.layout), only their words are written
  // again, so nothing moves and the list keeps its scroll. A new order (a session moved group, one came or went, the
  // search changed) makes the list again, at the same scroll. scroll: bring the picked row into view; a refresh
  // never does
  render({ scroll = false } = {}) {
    const q = this.q.value.trim().toLowerCase();
    // "34" or "#34": the session numbered 34 (the number GameMaster writes), besides any whose words have it
    const num = /^#?(\d+)$/.exec(q);
    const tavern = document.documentElement.hasAttribute('data-tavern');
    const tagQuery = tavern && q.normalize('NFKC');
    const match = (s) => !q || (num && String(s.seq) === num[1])
      || `${s.title} ${s.preview} ${s.activity} ${s.folder} ${s.modelLabel} ${s.kind === 'review' ? 'audit review' : ''} ${this.hub.groupName(s.group) || ''}`.toLowerCase().includes(q)
      || (tagQuery && matchesTag(s, tagQuery, this.hasDraft(s.id)));
    const all = this.hub.all();
    const openIds = this.hub.open().map((s) => s.id);
    const g = this.hub.gm();
    const withGm = !q || 'gamemaster'.includes(q) || (g && match(g));
    const userGroups = this.hub.groupList();
    let sections;
    if (userGroups.length) {
      const openNonGm = all.filter((s) => !s.archived && s.kind !== 'gm' && match(s));
      const sortByState = (arr) => arr.sort((a, b) => (STATES[a.state] || STATES.idle).rank - (STATES[b.state] || STATES.idle).rank || a.seq - b.seq);
      sections = [];
      for (const ug of userGroups) {
        const items = sortByState(openNonGm.filter((s) => s.group === ug.id));
        if (items.length) sections.push([{ key: `ug-${ug.id}`, title: ug.name, userGroup: ug }, items]);
      }
      const ungrouped = sortByState(openNonGm.filter((s) => !s.group || !this.hub.group(s.group)));
      if (ungrouped.length) sections.push([{ key: 'ungrouped', title: t('grp.sw.ungrouped') }, ungrouped]);
      const archived = all.filter((s) => s.archived && s.kind !== 'gm' && match(s));
      if (archived.length) sections.push([{ key: 'archived', title: t('ses.group.archived') }, archived]);
    } else {
      sections = GROUPS.map((gr) => [gr, all.filter((s) => gr.test(s) && match(s))]).filter(([, items]) => items.length);
    }
    const layout = JSON.stringify([withGm, g ? g.id : null, sections.map(([gr, items]) => [gr.key, gr.title, items.map((s) => `${s.id}:${s.archived ? 1 : 0}:${s.group || ''}`)])]);
    if (layout === this.layout && this.rows.length) {
      for (const r of this.rows) {
        if (r.gm) this.fillGm(r, g);
        else this.fillRow(r, this.hub.get(r.id) || r.s, openIds);
      }
      this.highlight(scroll);
      return;
    }
    this.layout = layout;
    const top = this.listEl.scrollTop;
    this.listEl.innerHTML = '';
    this.rows = [];
    // GameMaster: one row on top, outside the groups (no archive, no delete)
    if (withGm) {
      const row = document.createElement('div');
      row.className = 'sw-row sw-gmaster';
      row.innerHTML = `<span class="sw-key">0</span><span class="stab-sigil gmaster-sigil">${ic('gm')}</span><span class="sw-body"><span class="sw-title"></span><span class="sw-act"></span></span><span class="sw-meta"></span><span class="stab-state"></span>`;
      row.querySelector('.sw-title').textContent = t('gmaster.sw.row');
      if (tavern) {
        const number = document.createElement('b');
        number.className = 'sw-no';
        row.querySelector('.sw-title').before(number);
      }
      row.querySelector('.sw-title').dataset.current = t('ses.sw.current');
      row.addEventListener('click', () => {
        this.close();
        this.onGm();
      });
      const r = { id: g ? g.id : null, el: row, s: g, gm: true };
      this.fillGm(r, g);
      this.listEl.appendChild(row);
      this.rows.push(r);
    }
    for (const [gr, items] of sections) {
      const h = document.createElement('div');
      if (gr.userGroup) {
        h.className = 'sw-group g-user';
        h.dataset.groupId = gr.userGroup.id;
        h.style.setProperty('--ghue', groupHue(gr.userGroup.id));
        const dot = document.createElement('i');
        dot.className = 'sw-group-dot';
        h.append(dot, document.createTextNode(`${gr.title} · ${items.length}`));
      } else {
        h.className = `sw-group g-${gr.key}`;
        h.textContent = `${gr.title} · ${items.length}`;
      }
      this.listEl.appendChild(h);
      for (const s of items) {
        const row = document.createElement('div');
        row.className = 'sw-row';
        const id = s.id;
        row.dataset.sessionId = id;
        const armed = (this.armed.get(id) || 0) > Date.now();
        // (a CrunchServer partner's own session: no rename, no archive: it is named as the partner and stays)
        const acts = s.partner ? `<span class="sw-pinned" title="${t('ses.tab.partner')}">${t('ses.sw.partner')}</span>` : `<button class="sw-btn ren" title="${t('ses.sw.renameBtn')}">✎</button>${s.archived ? `<button class="sw-btn arc" title="${t('ses.sw.unarchive')}">↶</button><button class="sw-btn del${armed ? ' armed' : ''}" title="${t('ses.sw.delete')}">${armed ? t('ses.sw.confirmDelete') : '🗑'}</button>` : `<button class="sw-btn arc" title="${t('ses.sw.archive')}">🗄</button>`}`;
        row.innerHTML = `<span class="sw-key"></span><span class="stab-sigil"></span><i class="stab-draft" title="${t('ses.tab.draft')}">${ic('✎')}</i><span class="sw-body"><span class="sw-title"></span><span class="sw-line"><b class="sw-no"></b><span class="stab-review-chip" hidden></span><span class="sw-act"></span></span></span><span class="sw-meta"></span><span class="stab-state"></span><span class="sw-actions">${acts}</span>`;
        const title = row.querySelector('.sw-title');
        title.dataset.current = t('ses.sw.current');
        if (tavern) title.before(row.querySelector('.sw-no'));
        // (what the buttons act on is read when they are pressed: the row is rewritten in place)
        const now = () => this.hub.get(id) || s;
        row.addEventListener('click', (e) => {
          const btn = e.target.closest('.sw-btn');
          if (!btn) {
            this.close();
            this.onSelect(id);
            return;
          }
          if (btn.classList.contains('ren')) inlineEdit(row.querySelector('.sw-title'), now().title, (v) => this.onRename(id, v));
          else if (btn.classList.contains('arc')) this.onArchive(id, !now().archived);
          else if (btn.classList.contains('del')) {
            if ((this.armed.get(id) || 0) > Date.now()) this.onDelete(id);
            else this.arm(id, btn);
          }
        });
        const r = { id, el: row, s };
        this.fillRow(r, s, openIds);
        this.listEl.appendChild(row);
        this.rows.push(r);
      }
    }
    if (!this.rows.length) this.listEl.innerHTML = `<div class="sw-empty">${t('ses.sw.empty')}</div>`;
    this.listEl.scrollTop = top;
    this.sel = Math.min(this.sel, Math.max(0, this.rows.length - 1));
    this.highlight(scroll);
  }

  // a session's row, written with what the session is now (only what changed is touched)
  fillRow(r, s, openIds) {
    const row = r.el;
    r.s = s;
    row.classList.toggle('current', s.id === this.focused());
    row.classList.toggle('has-draft', !!this.hasDraft(s.id));
    row.classList.toggle('sw-review', s.kind === 'review');
    row.dataset.state = s.state;
    const tavern = document.documentElement.hasAttribute('data-tavern');
    paintReviewChip(row.querySelector('.stab-review-chip'), tavern ? null : s);
    const tags = tavern ? sessionTags(s, this.hasDraft(s.id)) : [];
    if (tags.length) {
      if (!r.tags) {
        r.tags = document.createElement('span');
        r.tags.className = 'ult-tags';
        row.querySelector('.sw-line').prepend(r.tags);
      }
      paintTags(r.tags, tags);
    } else if (r.tags) {
      r.tags.remove();
      r.tags = null;
    }
    const node = stateNode(s);
    if (r.node !== node) {
      r.node = node;
      row.querySelector('.stab-state').innerHTML = node; // (only when it changed: the spinner keeps turning)
    }
    row.style.setProperty('--hue', s.hue);
    const idx = openIds.indexOf(s.id);
    const text = (sel, v) => {
      const e = row.querySelector(sel);
      if (e.textContent !== v) e.textContent = v;
    };
    text('.sw-key', idx >= 0 && idx < 9 ? String(idx + 1) : '');
    text('.stab-sigil', s.sigil || '◆');
    if (!row.querySelector('.sw-title input')) text('.sw-title', s.title); // (not over a rename being typed)
    text('.sw-no', s.seq ? `#${s.seq}` : '');
    text('.sw-act', activityText(s));
    const gName = s.archived ? this.hub.groupName(s.group) : null;
    text('.sw-meta', `${gName ? `${t('grp.sw.archivedGroup', { name: gName })} · ` : ''}📁 ${s.folder} · 🤖 ${s.modelLabel} · ${t('ses.sw.turns', { n: s.turns })} · ${ago(s.updatedAt)}`);
    row.querySelector('.sw-meta').title = s.workspace || '';
  }

  // GameMaster's row (g: its session, or null before it exists)
  fillGm(r, g) {
    const row = r.el;
    r.s = g;
    const number = row.querySelector('.sw-no');
    if (number) number.textContent = g?.seq ? '#' + g.seq : '';
    row.classList.toggle('current', !!g && g.id === this.focused());
    row.dataset.state = g ? g.state : 'idle';
    const node = g ? stateNode(g) : '';
    if (r.node !== node) {
      r.node = node;
      row.querySelector('.stab-state').innerHTML = node;
    }
    const act = !g ? t('gmaster.sw.none') : g.gm && g.gm.shown === false ? t('gmaster.sw.hidden') : activityText(g);
    const meta = g ? `🤖 ${g.modelLabel} · ${t('ses.sw.turns', { n: g.turns })} · ${ago(g.updatedAt)}` : '';
    if (row.querySelector('.sw-act').textContent !== act) row.querySelector('.sw-act').textContent = act;
    if (row.querySelector('.sw-meta').textContent !== meta) row.querySelector('.sw-meta').textContent = meta;
  }

  // the trash of an archived session: one press asks "delete?" for 3 s, a second press deletes. The 3 s are kept by
  // session (this.armed), so the list made again in between keeps the question
  arm(id, btn) {
    const end = Date.now() + 3000;
    this.armed.set(id, end);
    btn.classList.add('armed');
    btn.textContent = t('ses.sw.confirmDelete');
    setTimeout(() => {
      if (this.armed.get(id) !== end) return; // armed again meanwhile: that press has its own 3 s
      this.armed.delete(id);
      const r = this.rows.find((x) => x.id === id);
      const b = r && r.el.querySelector('.sw-btn.del');
      if (b) {
        b.classList.remove('armed');
        b.textContent = '🗑';
      }
    }, 3000);
  }

  // a session changed (main.js): the open list follows, once per frame, without moving its scroll or the pick's view
  refresh() {
    if (!this.isOpen || this.refreshing) return;
    this.refreshing = requestAnimationFrame(() => {
      this.refreshing = 0;
      if (!this.isOpen || this.listEl.querySelector('input')) return; // don't clobber an inline rename
      const keep = this.rows[this.sel] && this.rows[this.sel].id;
      this.render();
      const i = this.rows.findIndex((r) => r.id === keep);
      if (i >= 0 && i !== this.sel) {
        this.sel = i;
        this.highlight(false);
      }
    });
  }

  // the picked row is marked; scroll: brought into view (open, ↑↓)
  highlight(scroll = true) {
    this.rows.forEach((r, i) => r.el.classList.toggle('sel', i === this.sel));
    const r = this.rows[this.sel];
    if (r && scroll) r.el.scrollIntoView({ block: 'nearest' });
  }

  key(e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.rows.length) return;
      this.sel = (this.sel + (e.key === 'ArrowDown' ? 1 : -1) + this.rows.length) % this.rows.length;
      this.highlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = this.rows[this.sel];
      if (r) {
        this.close();
        if (r.gm) this.onGm();
        else this.onSelect(r.id);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    } else if (e.key === 'F2') {
      e.preventDefault();
      const r = this.rows[this.sel];
      if (r && !r.gm && !(r.s && r.s.partner)) inlineEdit(r.el.querySelector('.sw-title'), r.s.title, (v) => this.onRename(r.id, v));
    }
  }
}
