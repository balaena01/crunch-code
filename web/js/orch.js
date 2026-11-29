// Orchestrator mode: client glue shared by the composer chip, NEW SESSION, the PARTY SELECT
// screen (party.js), the worker log drawer and the RAID REPORT card (transcript.js).
//   AUTHORITIES    who forms the party: Ⅰ AUTO / Ⅱ DRAFT / Ⅲ MANUAL (0 = off, normal chat)
//   BUILTIN_TYPES  the task-type catalog as a fallback (the server's catalog wins when present)
//   orchChip       paints the ⚔ PARTY chip under the chat input
//   OrchMenu       the menu behind that chip (Alt+O): off / Ⅰ / Ⅱ / Ⅲ + a default workflow
//   orchSegment    the same choice as one row of buttons (NEW SESSION)
//   WorkerLog      the drawer that shows one worker's transcript (live SSE, or the stored one)
// This module renders nothing of the main transcript itself: main.js hands WorkerLog a view
// factory and its viewEvent(), so a worker's log looks exactly like the agent's own.

import { toVar } from './theme.js';
import { api, readSSE } from './api.js';
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';

export const AUTHORITIES = [
  { id: 1, roman: 'Ⅰ', name: 'AUTO', color: '#4fffb0', icon: '⚡' },
  { id: 2, roman: 'Ⅱ', name: 'DRAFT', color: '#4fd8ff', icon: '✎' },
  { id: 3, roman: 'Ⅲ', name: 'MANUAL', color: '#ffb347', icon: '✋' },
];
export const authOf = (id) => AUTHORITIES.find((a) => a.id === Number(id)) || AUTHORITIES[1];
export const authHelp = (id) => (id ? t(`orch.auth.${id}.help`) : t('orch.auth.off.help'));

export const BUILTIN_TYPES = [
  { id: 'research', icon: '🔍', color: '#4fd8ff', writes: false, rank: 0, builtin: true },
  { id: 'design', icon: '📐', color: '#a37bff', writes: false, rank: 1, builtin: true },
  { id: 'implement', icon: '🔨', color: '#ffb347', writes: true, rank: 2, builtin: true },
  { id: 'ui', icon: '🎨', color: '#ff4fa3', writes: true, rank: 2, builtin: true },
  { id: 'refactor', icon: '🧹', color: '#4fffb0', writes: true, rank: 2, builtin: true },
  { id: 'debug', icon: '🐛', color: '#ff6b6b', writes: true, rank: 2, builtin: true },
  { id: 'test', icon: '🧪', color: '#ffe14f', writes: true, rank: 3, builtin: true },
  { id: 'docs', icon: '📜', color: '#c9b8ff', writes: true, rank: 3, builtin: true },
  { id: 'review', icon: '👁', color: '#ff8a3d', writes: false, rank: 4, builtin: true },
];
const INTEGRATE = { id: 'integrate', icon: '⛙', color: '#4fd8ff', writes: true, rank: 5, builtin: true };

export function typeInfo(id, catalog) {
  return (catalog || []).find((x) => x.id === id) || BUILTIN_TYPES.find((x) => x.id === id) || (id === 'integrate' ? INTEGRATE : null) || { id, icon: '◆', color: '#8f84b8', writes: true, rank: 2 };
}
export function typeLabel(tp) {
  if (!tp) return '';
  if (tp.label) return tp.label;
  if (tp.id === 'integrate' || BUILTIN_TYPES.some((b) => b.id === tp.id)) return t(`party.type.${tp.id}`);
  return tp.id;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// 0 = off, 1..3 = the authority in effect for this session (null → the global default)
export function orchLevel(session, config) {
  const o = session && session.orch;
  if (!o || !o.enabled) return 0;
  return Number(o.authority || (config && config.authority) || 2);
}

// the ⚔ PARTY chip under the chat input
// it is a lever with four notches, OFF · Ⅰ · Ⅱ · Ⅲ; `level` shows a position that is still being turned
export function orchChip(btn, session, config, level = null) {
  const lv = level != null ? level : orchLevel(session, config);
  btn.className = `tool-btn orch-btn lever${lv ? ` on a-${lv}` : ''}`;
  if (!btn.querySelector('.lever-knob')) btn.innerHTML = '<span class="lever-track" aria-hidden="true"><i class="lever-knob"></i></span><span class="dial-text"><small>PARTY</small><b></b></span>';
  btn.querySelector('.lever-knob').style.transform = `translateX(${lv * 10}px)`;
  btn.querySelector('.dial-text b').textContent = lv ? authOf(lv).roman : 'OFF';
  btn.setAttribute('aria-label', `PARTY: ${lv ? `${authOf(lv).roman} ${authOf(lv).name}` : 'OFF'}`);
  if (lv) btn.style.setProperty('--a', toVar(authOf(lv).color));
  else btn.style.removeProperty('--a');
  btn.title = `${lv ? `${authOf(lv).roman} ${authOf(lv).name} · ${authHelp(lv)}` : authHelp(0)}\n${t('orch.chip.hint')}`;
  return lv;
}

// ── the menu behind the chip ────────────────────────────────────────────
export class OrchMenu {
  // onPick({enabled, authority}) · onWorkflow(id|null) · loadWorkflows(session) → [{id,title,source}]
  constructor(root, { anchor, onPick, onWorkflow, loadWorkflows }) {
    Object.assign(this, { root, anchor, onPick, onWorkflow, loadWorkflows });
    closeOnOutside(this); // keys, placement and focus: popover.js
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(session, config, opts = {}) {
    const cur = orchLevel(session, config);
    const def = Number((config && config.authority) || 2);
    this.root.innerHTML = '';
    const head = el('div', 'mm-head');
    head.innerHTML = '<b>⚔ PARTY MODE</b><small></small>';
    head.querySelector('small').textContent = t('orch.menu.sub');
    this.root.appendChild(head);
    const rows = [{ id: 0, icon: '○', label: t('orch.menu.off'), color: '#8f84b8' }, ...AUTHORITIES.map((a) => ({ id: a.id, icon: a.roman, label: `${a.name}`, color: a.color }))];
    for (const r of rows) {
      const row = el('button', `pm-row orch-row a-${r.id}${r.id === cur ? ' on' : ''}`);
      row.type = 'button';
      row.style.setProperty('--a', toVar(r.color));
      row.innerHTML = '<span class="mm-check"></span><i class="pm-icon"></i><span class="pm-text"><b></b><small></small></span>';
      row.querySelector('.mm-check').textContent = r.id === cur ? '✓' : '';
      row.querySelector('.pm-icon').textContent = r.icon;
      row.querySelector('b').textContent = r.label;
      if (r.id && r.id === def) row.querySelector('b').appendChild(el('em', 'om-def', t('orch.menu.default')));
      row.querySelector('small').textContent = authHelp(r.id);
      row.addEventListener('click', () => {
        this.close();
        if (r.id !== cur) this.onPick(r.id ? { enabled: true, authority: r.id } : { enabled: false });
      });
      this.root.appendChild(row);
    }
    // the default workflow for this session's raids
    const wf = el('label', 'om-wf');
    wf.innerHTML = '<span class="om-wf-label"></span><select class="opt-select om-wf-select"></select>';
    wf.querySelector('.om-wf-label').textContent = t('orch.menu.workflow');
    const sel = wf.querySelector('select');
    const curWf = (session && session.orch && session.orch.workflowId) || '';
    const free = el('option', '', t('orch.menu.wfNone'));
    free.value = '';
    sel.appendChild(free);
    if (curWf) {
      const o = el('option', '', curWf);
      o.value = curWf;
      sel.appendChild(o);
    }
    sel.value = curWf;
    sel.disabled = true;
    sel.addEventListener('change', () => this.onWorkflow(sel.value || null));
    this.root.appendChild(wf);
    Promise.resolve(this.loadWorkflows ? this.loadWorkflows(session) : [])
      .then((list) => {
        if (this.root.hidden) return;
        sel.innerHTML = '';
        sel.appendChild(free);
        for (const w of list || []) {
          const o = el('option', '', `${w.source === 'project' ? '🔒 ' : ''}${w.title || w.id}`);
          o.value = w.id;
          sel.appendChild(o);
        }
        sel.value = curWf;
        sel.disabled = false;
      })
      .catch(() => {
        const note = el('small', 'om-wf-err', t('orch.menu.wfError'));
        wf.appendChild(note);
      });
    this.root.appendChild(el('div', 'pm-note', t('orch.menu.note')));
    showPopover(this, opts.anchor || this.anchor);
    const first = this.root.querySelector('.pm-row.on') || this.root.querySelector('.pm-row');
    if (first) first.focus();
  }

  close(refocus = false) {
    hidePopover(this, refocus);
  }

  toggle(session, config, opts) {
    if (this.isOpen) this.close();
    else this.open(session, config, opts);
  }
}

// the four steps as one row of buttons (NEW SESSION); onPick(0..3)
export function orchSegment(current, onPick) {
  const w = el('div', 'perm-seg orch-seg');
  const rows = [{ id: 0, label: 'OFF', color: '#8f84b8' }, ...AUTHORITIES.map((a) => ({ id: a.id, label: `${a.roman} ${a.name}`, color: a.color }))];
  for (const r of rows) {
    const b = el('button', `a-${r.id}${r.id === current ? ' on' : ''}`, r.label);
    b.type = 'button';
    b.style.setProperty('--a', toVar(r.color));
    b.title = authHelp(r.id);
    b.addEventListener('click', () => onPick(r.id));
    w.appendChild(b);
  }
  return w;
}

// ── worker log drawer ───────────────────────────────────────────────────
const STATE_GLYPH = { live: '●', connecting: '…', done: '✓', completed: '✓', failed: '✗', timeout: '⏱', aborted: '■', cancelled: '■', pending: '○' };
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n || 0)));

export class WorkerLog {
  // createView(bodyEl, label) → an AssistantView; viewEvent(view, ev) renders one event
  constructor(root, { createView, viewEvent, sfx }) {
    Object.assign(this, { root, createView, viewEvent, sfx });
    root.setAttribute('role', 'complementary');
    root.setAttribute('aria-label', 'WORKER LOG');
    root.innerHTML = `
      <div class="wl-head"><span class="wl-icon"></span><div class="wl-titles"><b>WORKER LOG</b><span class="wl-label"></span></div><span class="wl-state"></span><button class="chip icon wl-close" type="button">✕</button></div>
      <div class="wl-meta"></div>
      <div class="wl-body transcript"></div>
      <div class="wl-foot"></div>`;
    this.body = root.querySelector('.wl-body');
    root.querySelector('.wl-close').setAttribute('aria-label', t('orch.wl.close'));
    root.querySelector('.wl-close').title = t('orch.wl.close');
    root.querySelector('.wl-close').addEventListener('click', () => this.close());
    root.querySelector('.wl-foot').textContent = t('orch.wl.foot');
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
    this.ctl = null;
    this.seq = 0;
  }

  get isOpen() {
    return !this.root.hidden;
  }

  setState(state) {
    const s = this.root.querySelector('.wl-state');
    s.className = `wl-state s-${state}`;
    s.textContent = `${STATE_GLYPH[state] || '·'} ${t(`orch.wl.state.${state}`) === `orch.wl.state.${state}` ? String(state).toUpperCase() : t(`orch.wl.state.${state}`)}`;
    this.root.dataset.s = state;
    if (this.view && state !== 'live' && state !== 'connecting') {
      this.view.thinkingEnd();
      this.view.root.classList.remove('live');
    }
  }

  meta() {
    const m = this.info || {};
    const bits = [];
    if (m.dispatchId) bits.push(m.dispatchId);
    if (m.attempt > 1) bits.push(t('orch.wl.attempt', { n: m.attempt }));
    if (m.tokens) bits.push(`${fmtK((m.tokens.in || 0) + (m.tokens.out || 0))} tok`);
    if (m.ms) bits.push(`${(m.ms / 1000).toFixed(1)}s`);
    if (this.tools) bits.push(t('orch.wl.tools', { n: this.tools }));
    this.root.querySelector('.wl-meta').textContent = bits.join(' · ');
  }

  feed(ev) {
    if (ev.type === 'tool.call') this.tools++;
    if (ev.type === 'usage' && (ev.prompt || ev.completion)) {
      this.info.tokens = { in: (this.info.tokens && this.info.tokens.in) || 0, out: (this.info.tokens && this.info.tokens.out) || 0 };
      this.info.tokens.in += ev.prompt || 0;
      this.info.tokens.out += ev.completion || 0;
    }
    this.viewEvent(this.view, ev);
  }

  // { sessionId, runId, dispatchId, taskId, label, icon, status, attempt, tokens, ms, live, events }
  async open(info) {
    this.close(true);
    const my = ++this.seq;
    this.info = { ...info };
    this.tools = 0;
    this.root.querySelector('.wl-icon').textContent = info.icon || '⚔';
    this.root.querySelector('.wl-label').textContent = info.label || info.taskId || '';
    this.body.innerHTML = '';
    this.view = this.createView(this.body, info.label || info.taskId || 'WORKER');
    this.root.hidden = false;
    this.root.classList.remove('wl-in');
    void this.root.offsetWidth;
    this.root.classList.add('wl-in');
    this.root.querySelector('.wl-close').focus();
    if (this.sfx) this.sfx.scroll('open');
    this.meta();
    // fixture data (?workerlog=demo)
    if (info.events) {
      for (const ev of info.events) this.feed(ev);
      this.setState(info.status || 'live');
      this.meta();
      return;
    }
    const stored = async () => {
      this.setState('connecting');
      const d = await api('GET', `/api/orchestrator/runs/${encodeURIComponent(info.runId)}/dispatches/${encodeURIComponent(info.dispatchId)}`);
      if (my !== this.seq) return;
      for (const ev of d.events || []) this.feed(ev);
      this.setState(info.status === 'running' ? 'done' : info.status || 'done');
      this.meta();
    };
    const live = async () => {
      this.setState('connecting');
      const ctl = new AbortController();
      this.ctl = ctl;
      let end = null;
      await readSSE(`/api/sessions/${encodeURIComponent(info.sessionId)}/orch/dispatches/${encodeURIComponent(info.dispatchId)}/stream?from=0`, {
        signal: ctl.signal,
        onEvent: (ev) => {
          if (my !== this.seq) return;
          if (ev.type === 'stream.live') this.setState('live');
          else if (ev.type === 'stream.end' || ev.type === 'stream.idle') end = ev;
          else {
            this.feed(ev);
            this.meta();
          }
        },
      });
      if (my !== this.seq) return;
      this.ctl = null;
      this.setState((end && end.outcome) || 'done');
      this.meta();
    };
    try {
      if (info.live && info.sessionId) {
        try {
          await live();
        } catch (err) {
          if (my !== this.seq || (this.ctl && this.ctl.signal.aborted)) return;
          await stored(); // the run already moved on: the stored transcript has it
        }
      } else {
        try {
          await stored();
        } catch (err) {
          if (my !== this.seq || !info.sessionId) throw err;
          await live(); // not written yet: it is still running on the server
        }
      }
    } catch (err) {
      if (my !== this.seq) return;
      this.setState('failed');
      const e = el('div', 'err', t('orch.wl.loadFailed', { error: err.message }));
      this.view.blocks.appendChild(e);
    }
  }

  close(quiet = false) {
    this.seq++;
    if (this.ctl) {
      this.ctl.abort();
      this.ctl = null;
    }
    if (!quiet) this.root.hidden = true;
  }
}
