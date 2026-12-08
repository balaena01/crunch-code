// Orchestrator mode: client glue shared by the composer chip, NEW SESSION, the PARTY SELECT
// screen (party.js), the worker log drawer and the RAID REPORT card (transcript.js).
//   AUTHORITIES    who forms the party: Ⅰ AUTO / Ⅱ DRAFT / Ⅲ MANUAL (0 = off, normal chat)
//   BUILTIN_TYPES  the task-type catalog as a fallback (the server's catalog wins when present)
//   orchChip       paints the ⚔ PARTY chip under the chat input
//   OrchMenu       the menu behind that chip (Alt+O): off / Ⅰ / Ⅱ / Ⅲ + a default workflow
//   orchSegment    the same choice as one row of buttons (NEW SESSION)
//   WorkerLog      the drawer that shows one worker's transcript (live SSE, or the stored one), and the files in
//                  the worker's scratch folder (📂: pictures open large, text opens under the list)
// This module renders nothing of the main transcript itself: main.js hands WorkerLog a view
// factory and its viewEvent(), so a worker's log looks exactly like the agent's own.

import { toVar } from './theme.js';
import { api, readSSE } from './api.js';
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { lightbox } from './media.js';

export const AUTHORITIES = [
  { id: 1, roman: 'Ⅰ', name: 'AUTO', color: '#4fffb0', icon: '⚡' },
  { id: 2, roman: 'Ⅱ', name: 'DRAFT', color: '#4fd8ff', icon: '✎' },
  { id: 3, roman: 'Ⅲ', name: 'MANUAL', color: '#ffb347', icon: '✋' },
];
export const authOf = (id) => AUTHORITIES.find((a) => a.id === Number(id)) || AUTHORITIES[1];
// the lever's fifth notch: the Swarm (no planner; the agents organise themselves on a board, server/swarm/)
export const SWARM = { id: 4, roman: '🐝', name: 'SWARM', color: '#ffd84f', icon: '🐝' };
// the Swarm is still a preview: every place that picks it says so (orch.swarm.trial)
export const trialBadge = () => el('em', 'om-trial', t('orch.swarm.trial'));
// a lever position (1–3: the RAID's authority, 4: the Swarm) → what it shows
export const levelInfo = (lv) => (Number(lv) === SWARM.id ? SWARM : authOf(lv));
export const authHelp = (id) => (Number(id) === SWARM.id ? t('orch.swarm.help') : id ? t(`orch.auth.${id}.help`) : t('orch.auth.off.help'));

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

// a session with no PARTY lever: GameMaster's, and a CrunchServer partner's own session (meta.partner). Their turns are
// always normal ones (server/sessions.js orchOf)
export const noParty = (s) => !!s && (s.kind === 'gm' || !!s.partner);

// 0 = off, 1..3 = the RAID's authority in effect for this session (null → the global default), 4 = the Swarm
export function orchLevel(session, config) {
  if (noParty(session)) return 0;
  const o = session && session.orch;
  if (!o || !o.enabled) return 0;
  if (o.kind === 'swarm') return SWARM.id;
  return Number(o.authority || (config && config.authority) || 2);
}

// a lever position → the session's orch setting to save
export const orchPatch = (lv) => (!lv ? { enabled: false } : Number(lv) === SWARM.id ? { enabled: true, kind: 'swarm' } : { enabled: true, kind: 'raid', authority: Number(lv) });

// the ⚔ PARTY chip under the chat input
// it is a lever with five notches, OFF · Ⅰ · Ⅱ · Ⅲ · 🐝; `level` shows a position that is still being turned
export function orchChip(btn, session, config, level = null) {
  const lv = level != null ? level : orchLevel(session, config);
  const info = levelInfo(lv);
  btn.className = `tool-btn orch-btn lever${lv ? ` on a-${lv}` : ''}`;
  if (!btn.querySelector('.lever-knob')) btn.innerHTML = '<span class="lever-track" aria-hidden="true"><i class="lever-knob"></i></span><span class="dial-text"><small>PARTY</small><b></b></span>';
  btn.querySelector('.lever-knob').style.setProperty('--lv', String(lv));
  btn.querySelector('.dial-text b').textContent = lv ? info.roman : 'OFF';
  // (the Swarm: "SWARM (preview)")
  const name = lv === SWARM.id ? `${info.name} (${t('orch.swarm.trial')})` : `${info.roman} ${info.name}`;
  btn.setAttribute('aria-label', `PARTY: ${lv ? name : 'OFF'}`);
  if (lv) btn.style.setProperty('--a', toVar(info.color));
  else btn.style.removeProperty('--a');
  btn.title = `${lv ? `${name} · ${authHelp(lv)}` : authHelp(0)}\n${t('orch.chip.hint')}`;
  return lv;
}

// ── the menu behind the chip ────────────────────────────────────────────
export class OrchMenu {
  // onPick(orch patch) · onWorkflow(id|null) · loadWorkflows(session) → [{id,title,source}]
  // onSwarm({agents, models}) · loadModels() → [{ref, label, providerLabel, ready, harness}] (the Swarm's agents)
  constructor(root, { anchor, onPick, onWorkflow, loadWorkflows, onSwarm, loadModels }) {
    Object.assign(this, { root, anchor, onPick, onWorkflow, loadWorkflows, onSwarm, loadModels });
    closeOnOutside(this); // keys, placement and focus: popover.js
  }

  // under the SWARM row: how many agents, and each one's model (the session's by default): models of our own loop, the
  // mock, Claude Code, Codex and Grok Build, mixed as you like (Gemini CLI not yet)
  swarmPanel(session, config) {
    const box = el('div', 'om-swarm');
    const cur = (session && session.orch && session.orch.swarm) || {};
    const def = Number((config && config.swarm && config.swarm.agents) || 3);
    const n = Number.isInteger(cur.agents) ? cur.agents : def;
    const models = Array.isArray(cur.models) ? cur.models.slice() : [];
    const head = el('div', 'om-swarm-n');
    head.append(el('span', 'om-wf-label', t('orch.swarm.agents')));
    for (const k of [2, 3, 4, 5]) {
      const b = el('button', `chip om-swarm-k${k === n ? ' on' : ''}`, String(k));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(k === n));
      b.addEventListener('click', () => this.onSwarm && this.onSwarm({ agents: k, models: models.slice(0, k) }));
      head.append(b);
    }
    box.append(head);
    const rows = el('div', 'om-swarm-models');
    const names = ['A', 'B', 'C', 'D', 'E'].slice(0, n);
    const selects = names.map((name, i) => {
      const row = el('label', 'om-swarm-row');
      const sel = el('select', 'opt-select om-swarm-sel');
      const self = el('option', '', t('orch.swarm.sessionModel'));
      self.value = '';
      sel.append(self);
      if (models[i]) {
        const o = el('option', '', models[i]);
        o.value = models[i];
        sel.append(o);
      }
      sel.value = models[i] || '';
      sel.disabled = true;
      sel.addEventListener('change', () => {
        const next = names.map((_, j) => models[j] || null);
        next[i] = sel.value || null;
        if (this.onSwarm) this.onSwarm({ agents: n, models: next });
      });
      row.append(el('span', 'om-swarm-name', name), sel);
      rows.append(row);
      return sel;
    });
    box.append(rows, el('small', 'om-swarm-note', t('orch.swarm.modelsNote')));
    Promise.resolve(this.loadModels ? this.loadModels() : [])
      .then((list) => {
        if (this.root.hidden) return;
        const usable = (list || []).filter((m) => !m.harness || m.provider === 'claude-code' || m.provider === 'codex' || m.provider === 'grok');
        selects.forEach((sel, i) => {
          const keep = models[i] || '';
          sel.innerHTML = '';
          const self = el('option', '', t('orch.swarm.sessionModel'));
          self.value = '';
          sel.append(self);
          for (const m of usable) {
            const o = el('option', '', `${m.providerLabel} · ${m.label}${m.ready ? '' : ` (${t('orch.swarm.notReady')})`}`);
            o.value = m.ref;
            sel.append(o);
          }
          if (keep && !usable.some((m) => m.ref === keep)) {
            const o = el('option', '', `⚠ ${keep}`);
            o.value = keep;
            sel.append(o);
          }
          sel.value = keep;
          sel.disabled = false;
        });
      })
      .catch(() => {
        selects.forEach((sel) => (sel.disabled = false));
      });
    return box;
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
    const rows = [{ id: 0, icon: '○', label: t('orch.menu.off'), color: '#8f84b8' }, ...AUTHORITIES.map((a) => ({ id: a.id, icon: a.roman, label: `${a.name}`, color: a.color })), { id: SWARM.id, icon: SWARM.icon, label: SWARM.name, color: SWARM.color }];
    for (const r of rows) {
      const row = el('button', `pm-row orch-row a-${r.id}${r.id === cur ? ' on' : ''}`);
      row.type = 'button';
      row.style.setProperty('--a', toVar(r.color));
      row.innerHTML = '<span class="mm-check"></span><i class="pm-icon"></i><span class="pm-text"><b></b><small></small></span>';
      row.querySelector('.mm-check').textContent = r.id === cur ? '✓' : '';
      row.querySelector('.pm-icon').textContent = r.icon;
      row.querySelector('b').textContent = r.label;
      if (r.id && r.id === def) row.querySelector('b').appendChild(el('em', 'om-def', t('orch.menu.default')));
      if (r.id === SWARM.id) row.querySelector('b').appendChild(trialBadge());
      row.querySelector('small').textContent = authHelp(r.id);
      row.addEventListener('click', () => {
        // the Swarm's row stays open on a second press: its settings are under it
        if (r.id === SWARM.id && cur === SWARM.id) return;
        this.close();
        if (r.id !== cur) this.onPick(orchPatch(r.id));
      });
      this.root.appendChild(row);
      if (r.id === SWARM.id && cur === SWARM.id) this.root.appendChild(this.swarmPanel(session, config));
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
    wf.hidden = cur === SWARM.id; // a workflow is a RAID's plan; the Swarm has none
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

// the five steps as one row of buttons (NEW SESSION); onPick(0..4)
export function orchSegment(current, onPick) {
  const w = el('div', 'perm-seg orch-seg');
  const rows = [{ id: 0, label: 'OFF', color: '#8f84b8' }, ...AUTHORITIES.map((a) => ({ id: a.id, label: `${a.roman} ${a.name}`, color: a.color })), { id: SWARM.id, label: `${SWARM.icon} ${SWARM.name}`, color: SWARM.color }];
  for (const r of rows) {
    const b = el('button', `a-${r.id}${r.id === current ? ' on' : ''}`, r.label);
    b.type = 'button';
    b.style.setProperty('--a', toVar(r.color));
    b.title = authHelp(r.id);
    if (r.id === SWARM.id) {
      b.appendChild(trialBadge());
      b.title = `${t('orch.swarm.trial')} · ${b.title}`;
    }
    b.addEventListener('click', () => onPick(r.id));
    w.appendChild(b);
  }
  return w;
}

// ── worker log drawer ───────────────────────────────────────────────────
// (a Swarm agent's log ends in the agent's last state: idle, stalled, error)
const STATE_GLYPH = { live: '●', connecting: '…', done: '✓', completed: '✓', failed: '✗', timeout: '⏱', aborted: '■', cancelled: '■', pending: '○', idle: '○', stalled: '■', error: '✗' };
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n || 0)));
const fmtSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const fmtClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const FILES_EVERY = 2000; // a live worker's file list is read again at most this often (after its tool results)

export class WorkerLog {
  // createView(bodyEl, label) → an AssistantView; viewEvent(view, ev) renders one event
  constructor(root, { createView, viewEvent, sfx }) {
    Object.assign(this, { root, createView, viewEvent, sfx });
    root.setAttribute('role', 'complementary');
    root.setAttribute('aria-label', 'WORKER LOG');
    root.innerHTML = `
      <div class="wl-head"><span class="wl-icon"></span><div class="wl-titles"><b>WORKER LOG</b><span class="wl-label"></span></div><span class="wl-state"></span><button class="chip icon wl-close" type="button">✕</button></div>
      <div class="wl-meta"><span class="wl-meta-text"></span><button class="chip wl-files-btn" type="button" aria-expanded="false" hidden></button></div>
      <div class="wl-files" hidden>
        <div class="wl-files-bar"><span class="wl-files-note"></span><button class="chip icon wl-files-reload" type="button">↻</button></div>
        <ul class="wl-files-list"></ul>
        <div class="wl-files-view" hidden></div>
      </div>
      <div class="wl-body transcript"></div>
      <div class="wl-foot"></div>`;
    this.body = root.querySelector('.wl-body');
    root.querySelector('.wl-close').setAttribute('aria-label', t('orch.wl.close'));
    root.querySelector('.wl-close').title = t('orch.wl.close');
    root.querySelector('.wl-close').addEventListener('click', () => this.close());
    root.querySelector('.wl-foot').textContent = t('orch.wl.foot');
    // the worker's scratch folder: the button shows how many files, the panel lists them
    this.filesBtn = root.querySelector('.wl-files-btn');
    this.filesBtn.title = t('orch.wl.files.title');
    this.filesBtn.addEventListener('click', () => this.toggleFiles());
    this.filesPanel = root.querySelector('.wl-files');
    const reload = root.querySelector('.wl-files-reload');
    reload.title = t('orch.wl.files.reload');
    reload.setAttribute('aria-label', t('orch.wl.files.reload'));
    reload.addEventListener('click', () => this.loadFiles(this.seq));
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
    if (m.agent && m.model) bits.push(m.model);
    if (m.turns) bits.push(t('orch.wl.turns', { n: m.turns }));
    if (m.attempt > 1) bits.push(t('orch.wl.attempt', { n: m.attempt }));
    if (m.tokens) bits.push(`${fmtK((m.tokens.in || 0) + (m.tokens.out || 0))} tok`);
    if (m.ms) bits.push(`${(m.ms / 1000).toFixed(1)}s`);
    if (this.tools) bits.push(t('orch.wl.tools', { n: this.tools }));
    this.root.querySelector('.wl-meta-text').textContent = bits.join(' · ');
    this.root.querySelector('.wl-meta').hidden = !bits.length && this.filesBtn.hidden;
  }

  // ── the scratch folder ──
  filesUrl(file = null) {
    const i = this.info || {};
    const more = file == null ? '' : `&path=${encodeURIComponent(file)}`;
    // a Swarm agent's (server/swarm/host.js scratchOf)
    if (i.agent) return `/api/sessions/${encodeURIComponent(i.sessionId)}/swarm/scratch${file == null ? '' : '/file'}?run=${encodeURIComponent(i.runId)}&agent=${encodeURIComponent(i.agent)}${more}`;
    return `/api/sessions/${encodeURIComponent(i.sessionId)}/orch/scratch${file == null ? '' : '/file'}?run=${encodeURIComponent(i.runId)}&dispatch=${encodeURIComponent(i.dispatchId)}${more}`;
  }

  // read the list; a worker without a scratch folder (planner, reviewer, an older RAID) gets no button
  async loadFiles(my) {
    const i = this.info || {};
    if (i.events) {
      // fixture data (?workerlog=demo): its own list, nothing asked of the server
      if (i.files) {
        this.files = i.files;
        this.filesBtn.hidden = false;
        this.filesBtn.textContent = `📂 ${t('orch.wl.files')} ${i.files.files.length}`;
        this.meta();
      }
      return;
    }
    if (!i.sessionId || !i.runId || !(i.dispatchId || i.agent)) return;
    this.filesAt = Date.now();
    let r;
    try {
      r = await api('GET', this.filesUrl());
    } catch (err) {
      if (my !== this.seq) return;
      if (err.status === 404) {
        this.files = null;
        this.filesBtn.hidden = true;
        this.filesPanel.hidden = true;
        this.meta();
      }
      return;
    }
    if (my !== this.seq) return;
    this.files = r;
    this.filesBtn.hidden = false;
    this.filesBtn.textContent = `📂 ${t('orch.wl.files')} ${r.files.length + (r.more || 0)}`;
    this.meta();
    if (!this.filesPanel.hidden) this.renderFiles();
  }

  // a live worker writes as it goes: its list is read again after its tool results (at most every FILES_EVERY)
  filesLater() {
    if (this.filesTimer || !this.files) return;
    const wait = Math.max(0, FILES_EVERY - (Date.now() - (this.filesAt || 0)));
    const my = this.seq;
    this.filesTimer = setTimeout(() => {
      this.filesTimer = null;
      if (my === this.seq) this.loadFiles(my);
    }, wait);
  }

  toggleFiles() {
    const open = this.filesPanel.hidden;
    this.filesPanel.hidden = !open;
    this.filesBtn.setAttribute('aria-expanded', String(open));
    this.filesBtn.classList.toggle('on', open);
    if (open) {
      this.renderFiles();
      this.loadFiles(this.seq);
    }
  }

  renderFiles() {
    const r = this.files || { files: [], more: 0 };
    this.root.querySelector('.wl-files-note').textContent = r.files.length ? t('orch.wl.files.note') : t('orch.wl.files.empty');
    const list = this.root.querySelector('.wl-files-list');
    list.innerHTML = '';
    for (const f of r.files) {
      const b = el('button', `wl-file${f.path === this.picked ? ' on' : ''}`);
      b.type = 'button';
      b.append(el('span', 'wl-file-name', `${f.image ? '🖼' : f.video ? '▶' : '📄'} ${f.path}`), el('span', 'wl-file-info', `${fmtSize(f.size)} · ${fmtClock(f.mtime)}`));
      b.addEventListener('click', () => this.openFile(f));
      const li = el('li');
      li.appendChild(b);
      list.appendChild(li);
    }
    if (r.more) list.appendChild(el('li', 'wl-files-more', t('orch.wl.files.more', { n: r.more })));
  }

  // a picture or a video opens large (the LOG's own viewer; a video plays there); a text file opens under the list, a
  // second click closes it
  async openFile(f) {
    const view = this.root.querySelector('.wl-files-view');
    if (f.image || f.video) {
      if (!this.info.events) lightbox(this.filesUrl(f.path), f.path); // (the demo has no picture to show)
      return;
    }
    if (this.picked === f.path && !view.hidden) {
      this.picked = null;
      view.hidden = true;
      this.renderFiles();
      return;
    }
    this.picked = f.path;
    this.renderFiles();
    const my = this.seq;
    view.hidden = false;
    view.innerHTML = '';
    view.appendChild(el('div', 'wl-file-head', f.path));
    const body = el('pre', 'wl-file-text', t('orch.wl.state.connecting'));
    view.appendChild(body);
    if (this.info.events) {
      body.textContent = ((this.files && this.files.texts) || {})[f.path] || ''; // the demo's own text
      return;
    }
    try {
      const d = await api('GET', this.filesUrl(f.path));
      if (my !== this.seq || this.picked !== f.path) return;
      if (d.binary) body.textContent = t('orch.wl.files.binary', { size: fmtSize(d.size) });
      else {
        body.textContent = d.text || '';
        if (d.cut) view.appendChild(el('div', 'wl-file-cut', t('orch.wl.files.cut')));
      }
    } catch (err) {
      if (my !== this.seq) return;
      body.textContent = t('orch.wl.files.failed', { error: err.message });
    }
  }

  feed(ev) {
    if (ev.type === 'tool.result' && this.root.dataset.s === 'live') this.filesLater();
    if (ev.type === 'tool.call') this.tools++;
    if (ev.type === 'swarm.turn') this.info.turns = ev.n;
    if (ev.type === 'usage' && (ev.prompt || ev.completion)) {
      this.info.tokens = { in: (this.info.tokens && this.info.tokens.in) || 0, out: (this.info.tokens && this.info.tokens.out) || 0 };
      this.info.tokens.in += ev.prompt || 0;
      this.info.tokens.out += ev.completion || 0;
    }
    this.viewEvent(this.view, ev);
  }

  // { sessionId, runId, dispatchId, taskId, label, icon, status, attempt, tokens, ms, live, events }
  // a Swarm agent's AGENT LOG: { sessionId, runId (the Swarm's id), agent ('A'…), label, model, live }
  async open(info) {
    this.close(true);
    const my = ++this.seq;
    this.info = { ...info };
    this.root.querySelector('.wl-titles b').textContent = info.agent ? 'AGENT LOG' : 'WORKER LOG';
    this.root.setAttribute('aria-label', info.agent ? 'AGENT LOG' : 'WORKER LOG');
    this.tools = 0;
    this.files = null;
    this.picked = null;
    this.filesBtn.hidden = true;
    this.filesBtn.classList.remove('on');
    this.filesBtn.setAttribute('aria-expanded', 'false');
    this.filesPanel.hidden = true;
    this.root.querySelector('.wl-files-view').hidden = true;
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
    this.loadFiles(my); // the 📂 button comes when the worker has a scratch folder
    // fixture data (?workerlog=demo)
    if (info.events) {
      for (const ev of info.events) this.feed(ev);
      this.setState(info.status || 'live');
      this.meta();
      return;
    }
    const S = (p) => `/api/sessions/${encodeURIComponent(info.sessionId)}/swarm/agents/${encodeURIComponent(info.agent)}${p}${p ? '&' : '?'}run=${encodeURIComponent(info.runId)}`;
    const stored = async () => {
      this.setState('connecting');
      const d = await api('GET', info.agent ? S('') : `/api/orchestrator/runs/${encodeURIComponent(info.runId)}/dispatches/${encodeURIComponent(info.dispatchId)}`);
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
      await readSSE(info.agent ? S('/stream?from=0') : `/api/sessions/${encodeURIComponent(info.sessionId)}/orch/dispatches/${encodeURIComponent(info.dispatchId)}/stream?from=0`, {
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
      if (this.files) this.loadFiles(my); // what the worker left at its end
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
    clearTimeout(this.filesTimer);
    this.filesTimer = null;
    if (this.ctl) {
      this.ctl.abort();
      this.ctl = null;
    }
    if (!quiet) this.root.hidden = true;
  }
}
