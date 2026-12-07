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

// ── data: the global feed of every session's state ─────────────────────
export class SessionHub {
  // onNote(ev): something found about a finished turn (a skill candidate: { type: 'skill.candidate', sessionId,
  // turnId, candidate, again? }, server/sessions.js noteTurn), or a queued prompt that could not be sent
  // ({ type: 'queue.error', sessionId, message })
  // onBattle(view): the shared battle of every session (server/battle.js), on connecting and as it changes.
  // onProgress(view): Cr, levels, the SHOP, STREAK (server/progress.js), on connecting and as it changes.
  // onGoal(goal): a GOAL step reached ({ id, step, threshold, next, reward })
  constructor({ onChange, onRemove, onStatus, onNote, onBattle, onProgress, onGoal }) {
    this.map = new Map();
    this.onChange = onChange || (() => {});
    this.onRemove = onRemove || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onNote = onNote || (() => {});
    this.onBattle = onBattle || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onGoal = onGoal || (() => {});
    this.online = false;
    this.attempt = 0;
    this.ready = new Promise((r) => (this.resolveReady = r));
  }

  start() {
    // leaving the page closes the feed (a browser allows only ~6 open connections to one server over
    // plain HTTP: feeds left open by reloads or a page kept in the back/forward cache would starve the
    // rest); coming back to a kept page opens it again
    window.addEventListener('pagehide', () => {
      this.leaving = true;
      if (this.ctl) this.ctl.abort();
    });
    window.addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      this.leaving = false;
      this.attempt = 0;
      this.connect();
    });
    this.connect();
  }

  async connect() {
    if (this.leaving) return;
    if (this.ctl) this.ctl.abort();
    const ctl = (this.ctl = new AbortController());
    try {
      await readSSE('/api/events', { signal: ctl.signal, onEvent: (ev) => this.onEvent(ev) });
    } catch {
      /* dropped */
    }
    if (ctl !== this.ctl) return; // a newer connection took over
    if (this.online) {
      this.online = false;
      this.onStatus(false);
    }
    if (this.leaving) return;
    setTimeout(() => this.connect(), Math.min(8000, 500 * 2 ** this.attempt++));
  }

  onEvent(ev) {
    if (ev.type === 'sessions') {
      const prev = this.map;
      this.map = new Map(ev.sessions.map((s) => [s.id, s]));
      this.attempt = 0;
      if (!this.online) {
        this.online = true;
        this.onStatus(true);
      }
      for (const s of ev.sessions) this.onChange(s, prev.get(s.id) || null, true);
      for (const id of prev.keys()) if (!this.map.has(id)) this.onRemove(id);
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
    } else if (ev.type === 'skill.candidate' || ev.type === 'queue.error' || ev.type === 'skill.candidate.state' || ev.type === 'skill.installed' || ev.type === 'gm.notice' || ev.type === 'server.restart' || ev.type === 'update' || ev.type === 'crunchserver' || ev.type === 'storage') {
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
  // partners' own sessions (meta.partner) come first, pinned (they are never archived)
  open() {
    const open = this.all().filter((s) => !s.archived && s.kind !== 'gm');
    return [...open.filter((s) => s.partner), ...open.filter((s) => !s.partner)];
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

// ── the tab strip ───────────────────────────────────────────────────────
export class SessionBar {
  // hasDraft(id): the session has a draft in the input (main.js drafts): a pencil on the corner of its sigil
  // onGm(): GameMaster's tab was pressed (open it, or start it); onGmMenu(anchor): its menu (right-click / long press)
  constructor(el, { hub, focused, onSelect, onNew, onClose, onRename, onSwitcher, onJump, hasDraft = () => false, onGm = () => {}, onGmMenu = () => {} }) {
    Object.assign(this, { el, hub, focused, onSelect, onNew, onClose, onRename, onSwitcher, onJump, hasDraft, onGm, onGmMenu });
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
    // a long press (a finger) opens its menu, and the click that follows the press is no pick: it neither opens
    // GameMaster nor, on a phone, turns to the LOG page (mobile.js listens for the click on the MENU)
    let press = 0;
    let touch = false;
    let held = false;
    this.gmTab.addEventListener('click', (e) => {
      if (held) {
        held = false;
        e.stopPropagation();
        return;
      }
      this.onGm();
    });
    this.gmTab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      clearTimeout(press);
      if (touch) {
        if (held) return; // the long press opened it already (some phones send both)
        held = true;
      }
      this.onGmMenu(this.gmTab);
    });
    this.gmTab.addEventListener('pointerdown', (e) => {
      held = false;
      touch = e.pointerType !== 'mouse';
      if (!touch) return;
      press = setTimeout(() => {
        held = true;
        this.onGmMenu(this.gmTab);
      }, 500);
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) this.gmTab.addEventListener(ev, () => clearTimeout(press));
    this.tabs = new Map();
    this.lastFocus = null;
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

  setOnline(on) {
    this.el.querySelector('.sbar-offline').hidden = on;
  }

  make(s) {
    const tab = document.createElement('div');
    tab.className = 'stab';
    tab.dataset.id = s.id;
    tab.setAttribute('role', 'tab');
    // stab-no: the session's number (#34, the one GameMaster writes), before what it does; stab-raid: the RAID mark on
    // the sigil's corner, where GameMaster's mark is (both: they take turns, see tick)
    tab.innerHTML = `<span class="stab-key"></span><span class="stab-sigil"></span><i class="stab-draft" aria-hidden="true">${ic('✎')}</i><i class="stab-gmaster" aria-hidden="true">${ic('gm')}</i><i class="stab-raid" aria-hidden="true">RAID</i><span class="stab-body"><span class="stab-title"></span><span class="stab-line"><b class="stab-no"></b><span class="stab-act"></span></span></span><span class="stab-state"></span><button class="stab-x" title="${t('ses.tab.close')}" aria-label="${t('ses.tab.closeAria')}">×</button><i class="stab-bar"></i>`;
    // (a partner's own session is never closed: its × is hidden, and the middle click does nothing there)
    const pinned = () => !!(this.hub.get(s.id) || s).partner;
    tab.addEventListener('click', (e) => {
      if (e.target.closest('.stab-x')) {
        if (!pinned()) this.onClose(s.id);
      } else this.onSelect(s.id);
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
    return tab;
  }

  rename(id) {
    const tab = this.tabs.get(id);
    const s = this.hub.get(id);
    if (!tab || !s || s.partner) return; // (a partner's session is named as the partner: OPTIONS → MODELS)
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
    tab.classList.toggle('stab-partner', !!s.partner); // a CrunchServer partner's own session: pinned, no ×
    tab.classList.toggle('by-gmaster',!!(s.gmBy || s.gmWatched)); // GameMaster made it or watches it: its mark on the corner
    tab.classList.toggle('raiding', s.runKind === 'orch'); // it runs a RAID: the RAID mark on the same corner
    const no = s.seq ? `#${s.seq}` : '';
    const noEl = tab.querySelector('.stab-no');
    if (noEl.textContent !== no) noEl.textContent = no;
    const title = tab.querySelector('.stab-title');
    if (!title.querySelector('input')) title.textContent = s.title;
    tab.querySelector('.stab-act').textContent = this.folderTag(s) + activityText(s);
    const draft = !!this.hasDraft(s.id);
    tab.classList.toggle('has-draft', draft);
    tab.title = `${no ? `${no} ` : ''}${s.title}${s.runKind === 'orch' ? ' · RAID' : ''}\n${st.label}\n📁 ${s.workspace || t('ses.tab.noFolder')}${s.branch ? `  ⎇ ${s.branch}` : ''}\n🤖 ${s.modelLabel}${s.permission === 'full' ? `\n⚡ ${t('common.perm.fullTab')}` : ''}${s.preview ? `\n${t('ses.tab.preview', { text: s.preview })}` : ''}${draft ? `\n${t('ses.tab.draft')}` : ''}${s.gmBy ? `\n${t('gmaster.child')}` : s.gmWatched ? `\n${t('gmaster.watched')}` : ''}${s.partner ? `\n${t('ses.tab.partner')}` : ''}\n${t('ses.tab.turns', { n: s.turns })}`;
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
    const ids = open.map((s) => s.id);
    for (const [id, tab] of this.tabs) {
      if (!ids.includes(id)) {
        tab.remove();
        this.tabs.delete(id);
      }
    }
    open.forEach((s, i) => {
      let tab = this.tabs.get(s.id);
      if (!tab) {
        tab = this.make(s);
        this.tabs.set(s.id, tab);
        this.list.appendChild(tab);
        tab.animate([{ transform: 'translateY(-14px) scale(0.85)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,1.5,.4,1)' });
      }
      this.fill(tab, s, i, s.id === fid);
    });
    if ([...this.list.children].map((x) => x.dataset.id).join() !== ids.join()) ids.forEach((id) => this.list.appendChild(this.tabs.get(id)));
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
      const tab = this.tabs.get(fid);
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

  tick() {
    // a tab that has both GameMaster's mark and the RAID mark shows them in turn, 3 s each (style.css .mark-swap;
    // with less motion, the OS's or CALM, the RAID mark stays)
    const swap = Math.floor(Date.now() / 3000) % 2 === 1;
    if (this.el.classList.contains('mark-swap') !== swap) this.el.classList.toggle('mark-swap', swap);
    for (const [id, tab] of this.tabs) {
      const s = this.hub.get(id);
      if (s) tab.querySelector('.stab-act').textContent = this.folderTag(s) + activityText(s);
    }
    const g = this.hub.gm();
    if (g && !this.gmTab.hidden) this.gmTab.querySelector('.gmaster-act').textContent = activityText(g);
  }

  ping(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(-7px) rotate(-2deg)' }, { transform: 'translateY(0) rotate(2deg)' }, { transform: 'translateY(-3px)' }, { transform: 'none' }],
      { duration: 520, easing: 'ease-out' },
    );
  }

  // the session's work just counted in the shared battle: its tab lights up for a moment (style.css .stab-hit)
  hit(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.classList.remove('stab-hit');
    void tab.offsetWidth;
    tab.classList.add('stab-hit');
  }

  rect(id) {
    const tab = this.tabs.get(id);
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
      <div class="sw-card" role="dialog" aria-label="SESSION SELECT">
        <div class="sw-head"><b>SESSION SELECT</b><input class="sw-q" placeholder="${t('ses.sw.search')}" spellcheck="false"><button class="chip sw-new">＋ NEW</button><button class="chip icon sw-close" type="button" title="${t('ses.sw.close')} (Esc)" aria-label="${t('ses.sw.close')}">✕</button></div>
        <div class="sw-list"></div>
        <div class="sw-foot"><span><kbd>↑</kbd><kbd>↓</kbd> ${t('ses.sw.select')}</span><span><kbd>Enter</kbd> ${t('ses.sw.open')}</span><span><kbd>F2</kbd> ${t('ses.sw.rename')}</span><span><kbd>Esc</kbd> ${t('ses.sw.close')}</span></div>
      </div>`;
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
    this.q.addEventListener('keydown', (e) => this.key(e));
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

  open() {
    this.el.hidden = false;
    this.q.value = '';
    const att = this.hub.attention()[0];
    this.layout = null; // made fresh, from the top
    this.render();
    this.listEl.scrollTop = 0;
    // start on what needs you first, else on the current session
    const target = att ? att.id : this.focused();
    this.sel = Math.max(0, this.rows.findIndex((r) => r.id === target));
    this.highlight(true);
    this.q.focus();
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
    const match = (s) => !q || (num && String(s.seq) === num[1]) || `${s.title} ${s.preview} ${s.activity} ${s.folder} ${s.modelLabel}`.toLowerCase().includes(q);
    const all = this.hub.all();
    const openIds = all.filter((s) => !s.archived && s.kind !== 'gm').map((s) => s.id);
    const g = this.hub.gm();
    const withGm = !q || 'gamemaster'.includes(q) || (g && match(g));
    const groups = GROUPS.map((gr) => [gr, all.filter((s) => gr.test(s) && match(s))]).filter(([, items]) => items.length);
    const layout = JSON.stringify([withGm, g ? g.id : null, groups.map(([gr, items]) => [gr.key, items.map((s) => `${s.id}:${s.archived ? 1 : 0}`)])]);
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
    for (const [gr, items] of groups) {
      const h = document.createElement('div');
      h.className = `sw-group g-${gr.key}`;
      h.textContent = `${gr.title} · ${items.length}`;
      this.listEl.appendChild(h);
      for (const s of items) {
        const row = document.createElement('div');
        row.className = 'sw-row';
        const id = s.id;
        const armed = (this.armed.get(id) || 0) > Date.now();
        // (a CrunchServer partner's own session: no rename, no archive: it is named as the partner and stays)
        const acts = s.partner ? `<span class="sw-pinned" title="${t('ses.tab.partner')}">${t('ses.sw.partner')}</span>` : `<button class="sw-btn ren" title="${t('ses.sw.renameBtn')}">✎</button>${s.archived ? `<button class="sw-btn arc" title="${t('ses.sw.unarchive')}">↶</button><button class="sw-btn del${armed ? ' armed' : ''}" title="${t('ses.sw.delete')}">${armed ? t('ses.sw.confirmDelete') : '🗑'}</button>` : `<button class="sw-btn arc" title="${t('ses.sw.archive')}">🗄</button>`}`;
        row.innerHTML = `<span class="sw-key"></span><span class="stab-sigil"></span><i class="stab-draft" title="${t('ses.tab.draft')}">${ic('✎')}</i><span class="sw-body"><span class="sw-title"></span><span class="sw-line"><b class="sw-no"></b><span class="sw-act"></span></span></span><span class="sw-meta"></span><span class="stab-state"></span><span class="sw-actions">${acts}</span>`;
        row.querySelector('.sw-title').dataset.current = t('ses.sw.current');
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
    row.dataset.state = s.state;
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
    text('.sw-meta', `📁 ${s.folder} · 🤖 ${s.modelLabel} · ${t('ses.sw.turns', { n: s.turns })} · ${ago(s.updatedAt)}`);
    row.querySelector('.sw-meta').title = s.workspace || '';
  }

  // GameMaster's row (g: its session, or null before it exists)
  fillGm(r, g) {
    const row = r.el;
    r.s = g;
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
