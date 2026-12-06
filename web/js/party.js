// PARTY SELECT: the screen where a RAID's tasks get their heroes (orchestrator mode).
//   Ⅱ DRAFT   the planner's task board arrives; you put a hero in every slot, then START RAID.
//   Ⅲ MANUAL  the board starts empty; you add the tasks (＋) and the heroes yourself.
//   Ⅰ AUTO    nothing to decide: formation() plays a short "the party lines up" animation.
// Assigning: drag a hero card onto a slot, or click a hero and then a slot (or a slot and then a
// hero). Enter / Space do the same from the keyboard. The ghost in an empty slot is the policy's
// top suggestion: click it to accept. Esc hides the screen (the run keeps waiting); the log line
// "⚑ PARTY SELECT" opens it again. Fixtures for ?party=demo|manual|auto|report live at the bottom.

import { toVar } from './theme.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { equipGlyph } from './icons.js';
import { placeNear } from './popover.js';
import { radarSVG, rankOf, RANK_COLORS } from './radar.js';
import { authOf, BUILTIN_TYPES, typeInfo, typeLabel } from './orch.js';
import { faceCanvas } from './faces.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const cssq = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
const PROVIDER_ICON = { 'claude-code': '✻', codex: '◎', grok: '✕', gemini: '✦', mock: '🤖', openai: '◇', deepseek: '🐋', ollama: '🦙' };
const PALETTE = ['#4fd8ff', '#ff4fa3', '#ffe14f', '#4fffb0', '#a37bff', '#ff8a3d', '#7af0ff', '#ff6b6b'];
const colorOf = (s) => {
  let h = 7;
  for (const c of String(s || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
const providerOf = (ref) => String(ref || '').split('/')[0];
const RANK_ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
export const rankUp = (a, b) => (RANK_ORDER[b] || 0) > (RANK_ORDER[a] || 0);
const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── stats helpers ───────────────────────────────────────────────────────
function rateOf(hero, type) {
  const b = hero && hero.stats && hero.stats.byType && hero.stats.byType[type];
  if (!b || !b.n) return { rate: null, rank: '?', n: 0, ok: 0 };
  const r = rankOf(b.n, b.ok);
  return { rate: b.rate != null ? b.rate : r.rate, rank: b.rank || r.rank, n: b.n, ok: b.ok };
}
function overallOf(hero) {
  const tot = (hero && hero.stats && hero.stats.total) || { n: 0, ok: 0 };
  const r = rankOf(tot.n, tot.ok);
  return { rate: r.rate, rank: r.rank, n: tot.n, ok: tot.ok };
}
const levelOf = (hero) => (hero.stats && hero.stats.level != null ? hero.stats.level : (hero.stats && hero.stats.total && hero.stats.total.ok) || 0);
const fracText = (r) => (r.n ? `${Math.round((r.ok / r.n) * 100)}% · ${r.ok}/${r.n}` : t('party.hero.untried'));

// heroes = the roster's profiles + models, as one list of draggable cards
function buildHeroes(gate, sessionModelRef) {
  const roster = gate.roster || {};
  const models = roster.models || [];
  const profiles = roster.profiles || [];
  const def = roster.defaultWorker || gate.defaultWorker || (profiles.find((p) => p.id === 'default') ? 'default' : (profiles[0] && profiles[0].id) || 'default');
  const byRef = new Map(models.map((m) => [m.modelRef, m]));
  const heroes = [];
  for (const p of profiles) {
    const ref = p.modelRef || sessionModelRef || null;
    const m = byRef.get(ref) || null;
    heroes.push({
      key: `p:${p.id}`,
      kind: 'profile',
      profileId: p.id,
      modelRef: ref,
      label: p.name || p.id,
      icon: p.icon || '🗡',
      sub: m ? m.label : p.modelRef || t('party.hero.sessionModel'),
      providerLabel: m ? m.providerLabel : '',
      ready: m ? m.ready !== false : true,
      reason: m ? m.reason || '' : '',
      efforts: (m && m.efforts) || null,
      stats: p.stats || null,
      color: colorOf(`p${p.id}`),
      isDefault: p.id === def,
      tools: p.tools !== false,
      goodAt: p.goodAt || [],
      equipments: p.equipments || [],
      equipWorks: m ? m.equipWorks !== false : true,
      sessionModel: !p.modelRef,
      benched: !!p.benched, // on the policy's bench: never picked automatically, still draggable
    });
  }
  for (const m of models) {
    heroes.push({
      key: `m:${m.modelRef}`,
      kind: 'model',
      profileId: def,
      modelRef: m.modelRef,
      label: m.label || m.modelRef,
      icon: PROVIDER_ICON[providerOf(m.modelRef)] || '◆',
      sub: m.providerLabel || providerOf(m.modelRef),
      providerLabel: m.providerLabel || providerOf(m.modelRef),
      ready: m.ready !== false,
      reason: m.reason || '',
      efforts: m.efforts || null,
      stats: m.stats || null,
      color: colorOf(m.providerLabel || providerOf(m.modelRef)),
      tools: true,
      equipWorks: m.equipWorks !== false,
      goodAt: [],
      benched: !!m.benched,
    });
  }
  return { heroes, def };
}

// level = longest chain of dependencies in front of a task (columns of the board)
function computeLevels(tasks) {
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const memo = new Map();
  const lv = (id, seen) => {
    if (memo.has(id)) return memo.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const deps = (byId.get(id).dependsOn || []).filter((d) => byId.has(d) && d !== id);
    const v = deps.length ? 1 + Math.max(...deps.map((d) => lv(d, seen))) : 0;
    seen.delete(id);
    memo.set(id, v);
    return v;
  };
  for (const x of tasks) lv(x.id, new Set());
  return memo;
}
// does task a (transitively) wait for task b?
function waitsFor(tasks, a, b) {
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const stack = [a];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (id === b) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const x = byId.get(id);
    if (x) stack.push(...(x.dependsOn || []));
  }
  return false;
}
const normTask = (x, catalog) => ({
  id: String(x.id),
  type: x.type,
  title: x.title || '',
  spec: x.spec || '',
  acceptance: x.acceptance || '',
  files: x.files || [],
  dependsOn: [...(x.dependsOn || [])].map(String),
  writes: x.writes != null ? !!x.writes : typeInfo(x.type, catalog).writes,
  isNew: !!x.isNew,
});
const cloneTasks = (list) => list.map((x) => ({ ...x, dependsOn: [...x.dependsOn], files: [...(x.files || [])] }));

// a workflow (phases → tasks with count / dependsOn keys / profile) as a task board
function expandWorkflow(wf, objective, firstN) {
  const tasks = [];
  const pre = [];
  const byKey = {};
  let n = firstN;
  let prev = [];
  for (const ph of wf.phases || []) {
    const cur = [];
    for (const tt of ph.tasks || []) {
      const count = Math.max(1, Math.min(4, Number(tt.count) || 1));
      for (let i = 0; i < count; i++) {
        const id = `n${n++}`;
        const deps = Array.isArray(tt.dependsOn) ? tt.dependsOn.flatMap((k) => byKey[k] || []) : prev.map((x) => x.id);
        const label = typeLabel(typeInfo(tt.type));
        const task = { id, type: tt.type, title: `${ph.title || ''} · ${label}${count > 1 ? ` #${i + 1}` : ''}`.replace(/^ · /, ''), spec: tt.spec ? String(tt.spec).replace(/\{\{objective\}\}/g, objective || '') : '', dependsOn: deps, isNew: true };
        if (!byKey[tt.key]) byKey[tt.key] = [];
        byKey[tt.key].push(id);
        cur.push(task);
        tasks.push(task);
        if (tt.profile) pre.push({ taskId: id, profileId: tt.profile });
      }
    }
    prev = cur;
  }
  return { tasks, pre, next: n };
}

// ── PARTY SELECT ────────────────────────────────────────────────────────
export class PartySelect {
  // onStarted({tasks}) after START RAID succeeds · onGuild() opens the GUILD (optional)
  // faceOf(modelRef) → the character that hero is drawn as in the arena ({ name, portrait, … }) or null
  // equipInfo() → { list, max, session }: the installed equipment, the MCP cap, what the session wears
  constructor(root, { sfx, fx, toast, onStarted, onGuild, faceOf, equipInfo } = {}) {
    Object.assign(this, { root, sfx, fx, toast: toast || (() => {}), onStarted, onGuild, faceOf: faceOf || (() => null), equipInfo: equipInfo || (() => ({ list: [], max: 4, session: [] })) });
    this.timers = [];
    this.gate = null;
    root.addEventListener('keydown', (e) => this.onKey(e));
    root.addEventListener('pointerdown', (e) => {
      if (e.target !== root) return;
      if (this.mode === 'formation') this.endFormation();
      else this.minimize();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.picker && !this.picker.contains(e.target) && !e.target.closest('[data-act="add"]')) this.closePicker();
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // the gate still waiting for a decision (null once it is answered)
  get pendingGate() {
    return this.gate && !this.done && this.mode !== 'formation' ? this.gate : null;
  }

  $(sel) {
    return this.root.querySelector(sel);
  }

  later(ms, fn) {
    this.timers.push(setTimeout(fn, ms));
  }

  clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  // gate = GatePublic. opts: { sessionId, sessionModelRef, workspace, demo }
  open(gate, { sessionId = null, sessionModelRef = null, workspace = '', demo = false, mode = 'select' } = {}) {
    this.clearTimers();
    this.closePicker();
    this.gate = gate;
    this.done = false;
    this.launching = false;
    this.mode = mode;
    Object.assign(this, { sessionId, sessionModelRef, workspace, demo });
    this.authority = Number(gate.authority) || 2;
    this.catalog = (gate.catalog && gate.catalog.length ? gate.catalog : BUILTIN_TYPES).filter((x) => x.id !== 'integrate');
    const { heroes, def } = buildHeroes(gate, sessionModelRef);
    this.heroes = heroes;
    this.heroMap = new Map(heroes.map((h) => [h.key, h]));
    this.defaultWorker = def;
    this.suggestions = gate.suggestions || {};
    this.tasks = (gate.tasks || []).map((x) => normTask(x, this.catalog));
    this.slots = new Map();
    if (mode !== 'formation') {
      for (const s of gate.slots || []) {
        const h = s && s.taskId ? this.heroFor(s) : null;
        if (h) this.slots.set(String(s.taskId), { heroKey: h.key, effort: s.effort || null, by: s.assignedBy || 'policy' });
      }
    }
    this.planTasks = cloneTasks(this.tasks);
    this.planSlots = new Map(this.slots);
    this.workflowId = gate.workflowId || null;
    this.dirty = false;
    this.nextN = 1;
    this.selTask = null;
    this.held = null;
    this.filterType = null;
    this.hoverType = null;
    this.error = '';
    this.busy = false;
    this.cancelArmed = false;
    this.replanOpen = false;
    this.build();
    this.renderAll();
    this.root.hidden = false;
    if (mode === 'formation') return;
    if (this.sfx) this.sfx.cardReveal(2);
    const first = this.root.querySelector('.ps-drop.ghost, .ps-drop.empty') || this.root.querySelector('.ps-add-big') || this.$('.ps-start');
    if (first) setTimeout(() => first.focus({ preventScroll: true }), 60);
  }

  // hide without deciding: the run keeps waiting; the log line or the tab brings it back
  minimize() {
    if (!this.isOpen) return;
    this.closePicker();
    this.root.hidden = true;
    if (this.pendingGate) this.toast(t('party.toast.minimized'));
  }

  reopen() {
    if (!this.pendingGate) return false;
    this.root.hidden = false;
    if (this.sfx) this.sfx.tick();
    return true;
  }

  // forget everything (the turn ended, you switched sessions, or the gate was answered)
  close() {
    this.clearTimers();
    this.closePicker();
    this.root.hidden = true;
    this.root.innerHTML = '';
    document.querySelectorAll('.ps-fly').forEach((n) => n.remove());
    this.mode = 'closed';
    this.gate = null;
  }

  // orch.party.resolved: answered here, in another tab, or by a REPLAN
  resolved(gateId, action) {
    if (!this.gate || this.gate.gateId !== gateId) return;
    this.done = true;
    if (this.launching) return;
    if (action === 'replan') {
      if (this.isOpen) this.showReplanning();
      return;
    }
    if (this.mode !== 'formation') this.close();
  }

  // {profileId, modelRef} → hero card. "default worker + model X" is the model X card; any other
  // profile is its own card.
  heroFor(slot) {
    if (!slot) return null;
    const p = this.heroes.find((h) => h.kind === 'profile' && h.profileId === slot.profileId && (!slot.modelRef || h.modelRef === slot.modelRef));
    const m = slot.modelRef ? this.heroes.find((h) => h.kind === 'model' && h.modelRef === slot.modelRef) : null;
    const pick = slot.profileId === this.defaultWorker || !slot.profileId ? m || p : p || m;
    if (pick) return pick;
    if (!slot.modelRef && !slot.profileId) return null;
    // not in the roster (an old gate, or the roster is missing): make a card so the slot still shows who it is
    const key = slot.modelRef ? `m:${slot.modelRef}` : `p:${slot.profileId}`;
    const h = {
      key,
      kind: slot.modelRef ? 'model' : 'profile',
      profileId: slot.profileId || this.defaultWorker,
      modelRef: slot.modelRef || null,
      label: slot.label || (slot.modelRef ? slot.modelRef.split('/').pop() : slot.profileId),
      icon: PROVIDER_ICON[providerOf(slot.modelRef)] || '◆',
      sub: providerOf(slot.modelRef) || slot.profileId || '',
      providerLabel: providerOf(slot.modelRef),
      ready: true,
      reason: '',
      efforts: null,
      stats: null,
      color: colorOf(providerOf(slot.modelRef) || slot.profileId),
      tools: true,
      goodAt: [],
    };
    this.heroes.push(h);
    this.heroMap.set(h.key, h);
    return h;
  }

  task(id) {
    return this.tasks.find((x) => x.id === id);
  }

  levels() {
    return computeLevels(this.tasks);
  }

  // board order: by column, then as listed
  ordered() {
    const lv = this.levels();
    return [...this.tasks].sort((a, b) => lv.get(a.id) - lv.get(b.id) || this.tasks.indexOf(a) - this.tasks.indexOf(b));
  }

  // the policy's top pick (server suggestions first, else the best rate for this type)
  suggestFor(tk) {
    for (const s of this.suggestions[tk.id] || []) {
      const h = this.heroFor(s);
      if (h && h.ready) return { hero: h, reason: s.reason || fracText(rateOf(h, tk.type)), rank: s.rank || rateOf(h, tk.type).rank };
    }
    const tp = typeInfo(tk.type, this.catalog);
    const lv = this.levels();
    const myL = lv.get(tk.id);
    const usedHere = new Set(this.tasks.filter((x) => x.id !== tk.id && lv.get(x.id) === myL && this.slots.has(x.id)).map((x) => this.slots.get(x.id).heroKey));
    let best = null;
    for (const h of this.heroes) {
      if (!h.ready || h.benched || (tp.writes && h.tools === false)) continue;
      const r = rateOf(h, tk.type);
      const score = (r.n ? (r.ok + 1) / (r.n + 2) : 0.45) + (h.goodAt.includes(tk.type) ? 0.15 : 0) + (h.isDefault ? 0.02 : 0) - (usedHere.has(h.key) ? 0.25 : 0) + Math.min(r.n, 10) * 0.002;
      if (!best || score > best.score) best = { hero: h, score, reason: fracText(r), rank: r.rank };
    }
    return best;
  }

  focusType() {
    const sel = this.selTask && this.task(this.selTask);
    return (sel && sel.type) || this.filterType || null;
  }

  // ── skeleton (built once per open; the parts re-render) ──
  build() {
    const r = this.root;
    r.innerHTML = `
      <div class="ps-card" role="dialog" aria-modal="true" aria-label="PARTY SELECT">
        <div class="ps-head">
          <div class="ps-title"><b class="ps-name">⚔ PARTY SELECT</b><span class="ps-auth"></span></div>
          <div class="ps-obj"><small>OBJECTIVE</small><span class="ps-obj-text"></span></div>
          <label class="ps-wf"><span class="ps-wf-label">📜 WORKFLOW</span><select class="ps-wf-select"></select></label>
          <button class="chip icon ps-close" type="button">✕</button>
        </div>
        <div class="ps-info"></div>
        <div class="ps-main">
          <section class="ps-board-wrap">
            <div class="ps-sec"><b>TASK BOARD</b><small class="ps-board-hint"></small></div>
            <div class="ps-board"></div>
          </section>
          <aside class="ps-roster">
            <div class="ps-sec"><b>HEROES</b><small class="ps-roster-hint"></small><button class="ps-guild" type="button" hidden>⚔ GUILD ▸</button></div>
            <div class="ps-filter"></div>
            <div class="ps-heroes"></div>
          </aside>
        </div>
        <div class="ps-error" role="alert" hidden></div>
        <div class="ps-replan" hidden><span class="ps-replan-label">🔮</span><input class="ps-replan-input" maxlength="300" spellcheck="false"><button class="ps-btn go" type="button" data-act="replan-go">REPLAN ▶</button><button class="ps-btn ghosty" type="button" data-act="replan-close">✕</button></div>
        <div class="ps-foot">
          <button class="ps-btn auto" type="button" data-act="autofill">⚡ AUTO FILL<small></small></button>
          <button class="ps-btn replan" type="button" data-act="replan">🔮 REPLAN<small></small></button>
          <div class="ps-progress"><span class="ps-pips"></span><b class="ps-count"></b><small class="ps-count-label"></small><small class="ps-equip" hidden></small></div>
          <button class="ps-btn cancel" type="button" data-act="cancel">CANCEL<small></small></button>
          <button class="ps-start" type="button" data-act="start"><span>START RAID ▶</span><small>Ctrl + ⏎</small></button>
        </div>
        <div class="ps-overlay" hidden></div>
      </div>`;
    r.querySelector('.ps-close').title = t('party.close');
    r.querySelector('.ps-close').setAttribute('aria-label', t('party.close'));
    r.querySelector('.ps-close').addEventListener('click', () => (this.mode === 'formation' ? this.endFormation() : this.minimize()));
    r.querySelector('.ps-obj small').textContent = t('party.head.objective');
    r.querySelector('.ps-wf-label').title = t('party.wf.title');
    r.querySelector('.ps-replan-input').placeholder = t('party.replan.placeholder');
    r.querySelector('.ps-replan-label').title = t('party.replan.title');
    r.querySelector('.ps-btn.auto small').textContent = t('party.foot.autoSub');
    r.querySelector('.ps-btn.replan small').textContent = t('party.foot.replanSub');
    r.querySelector('.ps-btn.cancel small').textContent = t('party.foot.cancelSub');
    r.querySelector('.ps-btn.auto').title = t('party.foot.autoTitle');
    r.querySelector('.ps-btn.replan').title = t('party.foot.replanTitle');
    r.querySelector('.ps-btn.cancel').title = t('party.foot.cancelTitle');
    r.querySelector('.ps-count-label').textContent = t('party.foot.set');
    const guild = r.querySelector('.ps-guild');
    guild.hidden = !this.onGuild;
    guild.title = t('party.roster.guild');
    guild.addEventListener('click', () => {
      this.minimize();
      this.onGuild();
    });
    // one set of delegated listeners; the board and roster re-render freely underneath
    const card = r.querySelector('.ps-card');
    card.addEventListener('click', (e) => this.onClick(e));
    card.addEventListener('input', (e) => this.onInput(e));
    card.addEventListener('change', (e) => this.onChange(e));
    card.addEventListener('focusin', (e) => {
      const c = e.target.closest('.ps-task');
      if (c && e.target.matches('input, textarea, select, summary') && this.selTask !== c.dataset.task && this.mode === 'select') this.selectTask(c.dataset.task, { toggle: false, quiet: true });
    });
    const board = r.querySelector('.ps-board');
    board.addEventListener('mouseover', (e) => {
      const c = e.target.closest('.ps-task');
      const type = c ? this.task(c.dataset.task) && this.task(c.dataset.task).type : null;
      if (type !== this.hoverType) {
        this.hoverType = type;
        this.paintRanks();
      }
    });
    board.addEventListener('mouseleave', () => {
      this.hoverType = null;
      this.paintRanks();
    });
    card.addEventListener('dragstart', (e) => this.onDragStart(e));
    card.addEventListener('dragend', () => this.onDragEnd());
    card.addEventListener('dragover', (e) => this.onDragOver(e));
    card.addEventListener('dragleave', (e) => {
      const z = e.target.closest && e.target.closest('.ps-drop, .ps-roster');
      if (z && !z.contains(e.relatedTarget)) z.classList.remove('over');
    });
    card.addEventListener('drop', (e) => this.onDrop(e));
  }

  renderAll() {
    this.renderHead();
    this.renderInfo();
    this.renderBoard();
    this.renderFilter();
    this.renderRoster();
    this.renderFoot();
    this.renderError();
  }

  renderHead() {
    const a = authOf(this.authority);
    const formation = this.mode === 'formation';
    this.root.querySelector('.ps-card').classList.toggle('formation', formation);
    this.root.querySelector('.ps-card').style.setProperty('--a', toVar(a.color));
    this.$('.ps-name').textContent = formation ? '⚔ FORMATION' : '⚔ PARTY SELECT';
    const badge = this.$('.ps-auth');
    badge.textContent = `${a.roman} ${a.name}`;
    badge.title = t(`orch.auth.${a.id}.help`);
    this.$('.ps-obj-text').textContent = this.gate.objective || '—';
    this.$('.ps-obj-text').title = this.gate.objective || '';
    const wfBox = this.$('.ps-wf');
    const wfs = this.gate.workflows || [];
    wfBox.hidden = formation || (!wfs.length && !this.workflowId);
    const sel = this.$('.ps-wf-select');
    sel.innerHTML = '';
    const free = el('option', '', this.authority === 3 ? t('party.wf.none3') : t('party.wf.none'));
    free.value = '';
    sel.appendChild(free);
    for (const w of wfs) {
      const o = el('option', '', `${w.source === 'project' ? '🔒 ' : ''}${w.title || w.id}`);
      o.value = w.id;
      o.title = w.description || '';
      sel.appendChild(o);
    }
    sel.value = this.workflowId || '';
  }

  renderInfo() {
    const box = this.$('.ps-info');
    box.innerHTML = '';
    const g = this.gate;
    const chip = (cls, text, title) => {
      const c = el('span', `ps-chip ${cls}`, text);
      if (title) c.title = title;
      box.appendChild(c);
      return c;
    };
    if (g.isolation === 'serial') chip('serial', `🐢 ${t('party.info.serial')}`, g.isolationReason || '');
    else if (g.isolation === 'savepoint') chip('wt sp', `💾 ${t('party.info.savepoint')}`, t('party.info.savepointTitle'));
    else if (g.isolation) chip('wt', `🌿 ${t('party.info.worktree')}`, t('party.info.worktreeTitle'));
    if (g.plannerSource) chip(`src src-${g.plannerSource}`, `🔮 ${t(`party.info.src.${g.plannerSource}`) === `party.info.src.${g.plannerSource}` ? g.plannerSource : t(`party.info.src.${g.plannerSource}`)}`);
    for (const w of g.warnings || []) chip('warn', `⚠ ${w}`);
    if (g.summary && this.mode !== 'formation') {
      const s = el('span', 'ps-summary', g.summary);
      s.title = g.summary;
      box.appendChild(s);
    }
    // what the session's own agent wrote for the workers, who never see the conversation (folded)
    if (g.brief && this.mode !== 'formation') {
      const d = el('details', 'ps-brief');
      d.appendChild(el('summary', '', `📜 ${t('party.info.brief')}`));
      d.appendChild(el('div', 'ps-brief-text', g.brief));
      box.appendChild(d);
    }
    box.hidden = !box.children.length;
  }

  renderBoard() {
    const board = this.$('.ps-board');
    const keepScroll = board.scrollLeft;
    board.innerHTML = '';
    const lv = this.levels();
    const maxL = this.tasks.length ? Math.max(...lv.values()) : -1;
    const editable = this.mode === 'select';
    board.classList.toggle('holding', !!this.held);
    for (let L = 0; L <= maxL; L++) {
      board.appendChild(this.renderColumn(L, this.tasks.filter((x) => lv.get(x.id) === L), editable));
      board.appendChild(el('div', 'ps-arrow', '›'));
    }
    if (editable) {
      const col = el('div', `ps-col add${maxL < 0 ? ' first' : ''}`);
      const b = el('button', maxL < 0 ? 'ps-add-big' : 'ps-add-next');
      b.type = 'button';
      b.dataset.act = 'add';
      b.dataset.level = String(maxL + 1);
      b.innerHTML = maxL < 0 ? '<i>＋</i><b></b><small></small>' : '<i>＋</i><b></b>';
      b.querySelector('b').textContent = maxL < 0 ? t('party.board.addFirst') : t('party.board.addNext');
      if (maxL < 0) b.querySelector('small').textContent = t('party.board.addFirstSub');
      b.title = maxL < 0 ? t('party.board.addFirstSub') : t('party.board.addNextTitle');
      col.appendChild(b);
      board.appendChild(col);
      board.appendChild(el('div', 'ps-arrow', '›'));
    }
    board.appendChild(this.renderFixed('review'));
    board.appendChild(el('div', 'ps-arrow', '›'));
    board.appendChild(this.renderFixed('merge'));
    board.scrollLeft = keepScroll;
    const hint = this.$('.ps-board-hint');
    const heldHero = this.held && this.heroMap.get(this.held);
    hint.classList.toggle('hot', !!heldHero);
    hint.textContent = heldHero ? t('party.board.holding', { name: heldHero.label }) : this.mode === 'formation' ? t('party.board.formation') : this.authority === 3 && !this.tasks.length ? t('party.board.hint3') : t('party.board.hint');
  }

  renderColumn(L, list, editable) {
    const col = el('div', 'ps-col');
    col.dataset.level = String(L);
    const head = el('div', 'ps-col-head');
    head.innerHTML = '<b></b><small></small>';
    head.querySelector('b').textContent = `PHASE ${L + 1}`;
    head.querySelector('small').textContent = list.length > 1 ? t('party.col.parallel', { n: list.length }) : t('party.col.one');
    col.appendChild(head);
    const body = el('div', 'ps-col-body');
    for (const x of list) body.appendChild(this.renderTask(x, editable));
    col.appendChild(body);
    if (editable) {
      const add = el('button', 'ps-add', '＋');
      add.type = 'button';
      add.dataset.act = 'add';
      add.dataset.level = String(L);
      add.title = t('party.col.add');
      add.setAttribute('aria-label', t('party.col.add'));
      col.appendChild(add);
    }
    return col;
  }

  renderFixed(kind) {
    const col = el('div', `ps-col fixed ${kind}`);
    const head = el('div', 'ps-col-head');
    head.innerHTML = '<b></b><small>🔒</small>';
    head.querySelector('b').textContent = kind === 'review' ? 'REVIEW' : 'MERGE';
    head.querySelector('small').title = t('party.col.locked');
    col.appendChild(head);
    const card = el('div', 'ps-fixed-card');
    const writes = this.tasks.some((x) => typeInfo(x.type, this.catalog).writes);
    if (kind === 'review') {
      card.innerHTML = '<i>👁</i><b>JUDGE</b><small></small>';
      card.querySelector('small').textContent = t('party.col.reviewHelp');
    } else {
      card.innerHTML = '<i>⛙</i><b>MERGE TITAN</b><small></small>';
      card.querySelector('small').textContent = !writes && this.tasks.length ? t('party.col.mergeNone') : this.gate.isolation === 'serial' ? t('party.col.mergeSerial') : t('party.col.mergeHelp');
      card.classList.toggle('idle', !writes && this.tasks.length > 0);
    }
    col.appendChild(card);
    return col;
  }

  renderTask(x, editable) {
    const tp = typeInfo(x.type, this.catalog);
    const slot = this.slots.get(x.id);
    const card = el('article', `ps-task${this.selTask === x.id ? ' sel' : ''}${slot ? ' filled' : ''}`);
    card.dataset.task = x.id;
    card.style.setProperty('--tc', toVar(tp.color));
    const head = el('header', 'tt-head');
    head.innerHTML = '<span class="tt-icon"></span><span class="tt-type"></span><span class="tt-badges"></span><code class="tt-id"></code>';
    head.querySelector('.tt-icon').textContent = tp.icon;
    head.querySelector('.tt-type').textContent = typeLabel(tp);
    const badges = head.querySelector('.tt-badges');
    if (tp.writes) {
      const b = el('span', 'tt-wt', this.gate.isolation === 'serial' ? '✎' : '🌿');
      b.title = this.gate.isolation === 'serial' ? t('party.task.writesSerial') : t('party.task.writes');
      badges.appendChild(b);
    }
    head.querySelector('.tt-id').textContent = x.id;
    if (editable) {
      for (const [act, glyph, tip] of [
        ['dup', '⧉', t('party.task.dup')],
        ['del', '✕', t('party.task.del')],
      ]) {
        const b = el('button', `tt-btn ${act}`, glyph);
        b.type = 'button';
        b.dataset.act = act;
        b.title = tip;
        b.setAttribute('aria-label', tip);
        head.appendChild(b);
      }
    }
    card.appendChild(head);
    const title = el('input', 'tt-title');
    title.value = x.title;
    title.placeholder = typeLabel(tp);
    title.maxLength = 120;
    title.spellcheck = false;
    title.readOnly = !editable;
    title.setAttribute('aria-label', t('party.task.titleAria'));
    card.appendChild(title);
    const spec = el('details', 'tt-spec');
    if (x.openSpec) spec.open = true;
    spec.innerHTML = '<summary><span>SPEC</span><em></em></summary><textarea class="tt-spec-text" rows="4" spellcheck="false"></textarea>';
    spec.querySelector('em').textContent = x.spec ? x.spec.replace(/\s+/g, ' ').slice(0, 60) : t('party.task.specEmpty');
    const ta = spec.querySelector('textarea');
    ta.value = x.spec;
    ta.placeholder = t('party.task.specPlaceholder');
    ta.readOnly = !editable;
    card.appendChild(spec);
    // dependencies
    const deps = el('div', 'tt-deps');
    deps.appendChild(el('small', 'tt-deps-label', t('party.task.after')));
    const ids = new Set(this.tasks.map((y) => y.id));
    const mine = x.dependsOn.filter((d) => ids.has(d));
    if (!mine.length) deps.appendChild(el('span', 'tt-dep none', t('party.task.noDeps')));
    for (const d of mine) {
      const chip = el('span', 'tt-dep');
      const dt = this.task(d);
      chip.style.setProperty('--dc', toVar(typeInfo(dt && dt.type, this.catalog).color));
      chip.appendChild(el('span', '', `${typeInfo(dt && dt.type, this.catalog).icon} ${d}`));
      chip.title = dt ? dt.title || typeLabel(typeInfo(dt.type, this.catalog)) : d;
      if (editable) {
        const xb = el('button', '', '×');
        xb.type = 'button';
        xb.dataset.act = 'dep-x';
        xb.dataset.dep = d;
        xb.title = t('party.task.depRemove');
        chip.appendChild(xb);
      }
      deps.appendChild(chip);
    }
    if (editable) {
      const cands = this.tasks.filter((y) => y.id !== x.id && !x.dependsOn.includes(y.id) && !waitsFor(this.tasks, y.id, x.id));
      if (cands.length) {
        const s = el('select', 'tt-dep-add');
        s.title = t('party.task.depAdd');
        s.setAttribute('aria-label', t('party.task.depAdd'));
        const o0 = el('option', '', '＋');
        o0.value = '';
        s.appendChild(o0);
        for (const y of cands) {
          const o = el('option', '', `${typeInfo(y.type, this.catalog).icon} ${y.id} · ${y.title || typeLabel(typeInfo(y.type, this.catalog))}`);
          o.value = y.id;
          s.appendChild(o);
        }
        deps.appendChild(s);
      }
    }
    card.appendChild(deps);
    card.appendChild(this.renderDrop(x, slot, editable));
    return card;
  }

  renderDrop(x, slot, editable) {
    const zone = el('div', 'ps-drop');
    zone.dataset.task = x.id;
    zone.dataset.act = 'zone';
    zone.tabIndex = 0;
    zone.setAttribute('role', 'button');
    if (slot) {
      const h = this.heroMap.get(slot.heroKey);
      const r = rateOf(h, x.type);
      zone.classList.add('filled');
      zone.style.setProperty('--hc', toVar(h.color));
      zone.setAttribute('aria-label', t('party.drop.filledAria', { name: h.label }));
      const mini = el('div', 'hero-mini');
      mini.draggable = editable;
      mini.dataset.hero = h.key;
      mini.dataset.from = x.id;
      mini.innerHTML = '<span class="hm-ico"></span><span class="hm-text"><b class="hm-name"></b><small class="hm-sub"></small></span><span class="hm-rank"></span>';
      mini.querySelector('.hm-ico').textContent = h.icon;
      mini.querySelector('.hm-name').textContent = h.label;
      mini.querySelector('.hm-sub').textContent = `${h.kind === 'profile' ? h.sub : h.providerLabel} · ${fracText(r)}`;
      this.addFace(mini, h, 'hm-face', mini.querySelector('.hm-rank'));
      const rk = mini.querySelector('.hm-rank');
      rk.textContent = r.rank;
      rk.style.setProperty('--rk', toVar(RANK_COLORS[r.rank]));
      rk.title = t('party.hero.rankFor', { type: typeLabel(typeInfo(x.type, this.catalog)) });
      if (slot.by && slot.by !== 'user') {
        const by = el('em', 'hm-by', slot.by === 'workflow' ? '📜' : '🔮');
        by.title = slot.by === 'workflow' ? t('party.drop.byWorkflow') : t('party.drop.byPolicy');
        mini.appendChild(by);
      }
      zone.appendChild(mini);
      const row = el('div', 'hm-row');
      if (h.efforts && h.efforts.length) {
        const s = el('select', 'hm-effort');
        s.title = t('party.drop.effort');
        s.setAttribute('aria-label', t('party.drop.effort'));
        s.disabled = !editable;
        const o0 = el('option', '', t('party.drop.effortDefault'));
        o0.value = '';
        s.appendChild(o0);
        for (const e of h.efforts) {
          const o = el('option', '', `◎ ${e}`);
          o.value = e;
          s.appendChild(o);
        }
        s.value = slot.effort || '';
        row.appendChild(s);
      }
      if (editable) {
        const xb = el('button', 'hm-x', t('party.drop.remove'));
        xb.type = 'button';
        xb.dataset.act = 'hero-x';
        row.appendChild(xb);
      }
      if (row.children.length) zone.appendChild(row);
    } else if (this.mode === 'formation') {
      zone.classList.add('empty', 'wait');
      zone.appendChild(el('div', 'drop-empty', '· · ·'));
    } else {
      const sug = this.suggestFor(x);
      if (sug) {
        zone.classList.add('ghost');
        zone.style.setProperty('--hc', toVar(sug.hero.color));
        zone.setAttribute('aria-label', t('party.drop.ghostAria', { name: sug.hero.label, reason: sug.reason }));
        const g = el('div', 'hero-ghost');
        g.innerHTML = '<span class="hm-ico"></span><span class="hm-text"><b class="hm-name"></b><small class="hm-sub"></small></span><span class="hm-rank"></span><em class="hg-tap"></em>';
        g.querySelector('.hm-ico').textContent = sug.hero.icon;
        g.querySelector('.hm-name').textContent = sug.hero.label;
        g.querySelector('.hm-sub').textContent = sug.reason;
        g.querySelector('.hm-rank').textContent = sug.rank || '?';
        g.querySelector('.hm-rank').style.setProperty('--rk', toVar(RANK_COLORS[sug.rank || '?']));
        g.querySelector('.hg-tap').textContent = t('party.drop.tap');
        g.title = t('party.drop.ghostTitle');
        zone.appendChild(g);
      } else {
        zone.classList.add('empty');
        zone.setAttribute('aria-label', t('party.drop.emptyAria'));
        zone.appendChild(el('div', 'drop-empty', t('party.drop.empty')));
      }
    }
    return zone;
  }

  renderFilter() {
    const box = this.$('.ps-filter');
    box.innerHTML = '';
    const all = el('button', `ps-ft${!this.filterType ? ' on' : ''}`, 'ALL');
    all.type = 'button';
    all.dataset.act = 'filter';
    all.dataset.type = '';
    all.title = t('party.roster.filterAll');
    box.appendChild(all);
    for (const tp of this.catalog) {
      const b = el('button', `ps-ft${this.filterType === tp.id ? ' on' : ''}`, tp.icon);
      b.type = 'button';
      b.dataset.act = 'filter';
      b.dataset.type = tp.id;
      b.style.setProperty('--tc', toVar(tp.color));
      b.title = t('party.roster.filterType', { type: typeLabel(tp) });
      b.setAttribute('aria-label', b.title);
      box.appendChild(b);
    }
  }

  sortedHeroes(type) {
    const list = [...this.heroes];
    const key = (h) => {
      const r = type ? rateOf(h, type) : overallOf(h);
      return [h.ready ? 1 : 0, type ? (r.rate == null ? -1 : r.rate) + (h.goodAt.includes(type) ? 0.05 : 0) : h.kind === 'profile' ? 1 : 0, r.n, levelOf(h)];
    };
    // ties keep the server's order (profiles, API models, then the harnesses in their own order)
    return list
      .map((h, at) => ({ h, k: key(h), at }))
      .sort((a, b) => {
        for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return b.k[i] - a.k[i];
        return a.at - b.at;
      })
      .map((x) => x.h);
  }

  renderRoster(flip = false) {
    const box = this.$('.ps-heroes');
    const before = new Map();
    if (flip && !reducedMotion()) box.querySelectorAll('.hero').forEach((n) => before.set(n.dataset.hero, n.getBoundingClientRect()));
    const scroll = box.scrollTop;
    box.innerHTML = '';
    const type = this.focusType();
    const used = new Map();
    for (const s of this.slots.values()) used.set(s.heroKey, (used.get(s.heroKey) || 0) + 1);
    const list = this.sortedHeroes(type);
    const top = type ? list.filter((h) => h.ready && rateOf(h, type).n > 0).slice(0, 3).map((h) => h.key) : [];
    const hint = this.$('.ps-roster-hint');
    if (this.mode === 'formation') hint.textContent = '';
    else if (type) hint.textContent = t('party.roster.bestFor', { type: `${typeInfo(type, this.catalog).icon} ${typeLabel(typeInfo(type, this.catalog))}` });
    else hint.textContent = t('party.roster.hint');
    let lastKind = null;
    for (const h of list) {
      if (!type && h.kind !== lastKind && h.ready) {
        box.appendChild(el('div', 'ps-hgroup', h.kind === 'profile' ? 'PROFILES' : 'MODELS'));
        lastKind = h.kind;
      } else if (!h.ready && lastKind !== 'off') {
        box.appendChild(el('div', 'ps-hgroup', t('party.roster.notReady')));
        lastKind = 'off';
      }
      box.appendChild(this.renderHero(h, type, top.indexOf(h.key), used.get(h.key) || 0));
    }
    box.scrollTop = flip ? 0 : scroll;
    this.paintRanks();
    if (before.size) {
      box.querySelectorAll('.hero').forEach((n) => {
        const a = before.get(n.dataset.hero);
        if (!a) return;
        const b = n.getBoundingClientRect();
        const dx = a.left - b.left;
        const dy = a.top - b.top;
        if (Math.abs(dx) + Math.abs(dy) < 2) return;
        n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,1.2,.4,1)' });
      });
    }
  }

  // the hero's character face (GUILD → CHARACTERS → who plays whom), before `before` or at the end
  addFace(box, h, cls, before = null) {
    const c = h.modelRef ? this.faceOf(h.modelRef) : null;
    if (!c || !c.portrait) return;
    const cv = faceCanvas(c, cls);
    cv.title = t('party.hero.playsAs', { name: c.name });
    box.insertBefore(cv, before);
  }

  renderHero(h, type, topIdx, usedN) {
    const card = el('div', `hero k-${h.kind}${h.ready ? '' : ' off'}${this.held === h.key ? ' held' : ''}${topIdx >= 0 ? ` top top${topIdx + 1}` : ''}`);
    card.dataset.hero = h.key;
    card.style.setProperty('--hc', toVar(h.color));
    if (h.ready && this.mode === 'select') {
      card.draggable = true;
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-pressed', this.held === h.key ? 'true' : 'false');
    } else {
      card.setAttribute('aria-disabled', 'true');
    }
    card.title = h.ready ? `${h.label} · ${h.kind === 'profile' ? `${t('party.hero.profile')} → ${h.sub}` : h.providerLabel}\n${t('party.hero.dragHint')}` : `${h.label}: ${h.reason || t('party.hero.notReady')}`;
    const ov = overallOf(h);
    card.innerHTML = `
      <div class="hc-top"><span class="hc-ico"></span><b class="hc-name"></b></div>
      <div class="hc-prov"><i class="hc-kind"></i><span class="hc-sub"></span><span class="hc-lv"></span></div>
      <div class="hc-mid"><div class="hc-radar"></div><div class="hc-big"><b></b><small></small></div></div>
      <div class="hc-ranks"></div>`;
    card.querySelector('.hc-ico').textContent = h.icon;
    card.querySelector('.hc-name').textContent = h.label;
    this.addFace(card.querySelector('.hc-top'), h, 'hc-face');
    card.querySelector('.hc-lv').textContent = `Lv ${levelOf(h)}`;
    card.querySelector('.hc-kind').textContent = h.kind === 'profile' ? (h.isDefault ? '★ PROFILE' : 'PROFILE') : (h.providerLabel || 'MODEL').toUpperCase();
    card.querySelector('.hc-sub').textContent = h.kind === 'profile' ? h.sub : ov.n ? t('party.hero.record', { ok: ov.ok, n: ov.n }) : t('party.hero.fresh');
    if (h.kind === 'profile' && h.sessionModel) card.querySelector('.hc-sub').title = t('party.hero.session');
    const axes = this.catalog.map((tp) => ({ id: tp.id, label: typeLabel(tp), icon: tp.icon }));
    const values = {};
    for (const tp of this.catalog) values[tp.id] = rateOf(h, tp.id).rate;
    card.querySelector('.hc-radar').appendChild(radarSVG({ axes, values, size: 58, color: h.color, showLabels: false, rings: 3 }));
    const ranks = card.querySelector('.hc-ranks');
    for (const tp of this.catalog) {
      const r = rateOf(h, tp.id);
      const s = el('span', 'hr');
      s.dataset.type = tp.id;
      s.style.setProperty('--rk', toVar(RANK_COLORS[r.rank]));
      s.innerHTML = '<i></i><b></b>';
      s.querySelector('i').textContent = tp.icon;
      s.querySelector('b').textContent = r.rank;
      s.title = `${typeLabel(tp)}: ${r.rank} · ${fracText(r)}`;
      ranks.appendChild(s);
    }
    if (!h.ready) card.appendChild(el('div', 'hc-reason', `⛔ ${h.reason || t('party.hero.notReady')}`));
    if (h.benched) {
      const b = el('span', 'hc-bench', '🪑');
      b.title = t('party.hero.benched');
      card.querySelector('.hc-top').appendChild(b);
      card.title += `\n🪑 ${t('party.hero.benched')}`;
    }
    if (usedN) {
      const u = el('span', 'hc-used', `×${usedN}`);
      u.title = t('party.hero.used', { n: usedN });
      card.querySelector('.hc-top').appendChild(u);
    }
    if (topIdx >= 0) card.appendChild(el('span', 'hc-crown', ['👑', '②', '③'][topIdx]));
    // the equipment this hero would wear: emblems and its weight
    const eq = this.heroEquip(h);
    if (eq.length) {
      const row = el('div', 'hc-equip');
      for (const e of eq) {
        const b = el('i', '', equipGlyph(e.icon));
        b.style.setProperty('--eq', toVar(e.color));
        b.title = e.name;
        row.appendChild(b);
      }
      row.appendChild(el('small', '', `🎒 ${eq.reduce((s, e) => s + (e.weight || 0), 0)}`));
      card.appendChild(row);
    }
    return card;
  }

  // what a hero would wear: its profile's own equipment, else (a plain model plays the default profile) that
  // profile's, else the session's
  heroEquip(h) {
    const info = this.equipInfo();
    if (!h || !info.list.length) return [];
    // Codex and the ACP CLIs keep their own MCP setup: equipment does nothing for them (Claude Code takes it)
    if (h.equipWorks === false) return [];
    const byId = new Map(info.list.map((e) => [e.id, e]));
    let ids = h.equipments && h.equipments.length ? h.equipments : [];
    if (!ids.length && h.kind === 'model') {
      const def = this.heroes.find((x) => x.kind === 'profile' && x.profileId === h.profileId);
      if (def && def.equipments && def.equipments.length) ids = def.equipments;
    }
    if (!ids.length) ids = info.session || [];
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  // how many MCP servers the party would run: a shared equipment once, a folder one per task that uses it
  equipLoad() {
    const info = this.equipInfo();
    if (!info.list.length) return null;
    const shared = new Set();
    let folder = 0;
    for (const x of this.tasks) {
      const s = this.slots.get(x.id);
      if (!s) continue;
      for (const e of this.heroEquip(this.heroes.find((h) => h.key === s.heroKey))) {
        if (e.scope === 'folder') folder++;
        else shared.add(e.id);
      }
    }
    return { n: shared.size + folder, max: info.max };
  }

  // the big rank letter follows the hovered / selected slot's type (cheap, no re-sort)
  paintRanks() {
    const type = this.hoverType || this.focusType();
    const label = type ? typeInfo(type, this.catalog) : null;
    const top = new Set(type ? this.sortedHeroes(type).filter((h) => h.ready && rateOf(h, type).n > 0).slice(0, 3).map((h) => h.key) : []);
    this.root.querySelectorAll('.ps-heroes .hero').forEach((n) => {
      const h = this.heroMap.get(n.dataset.hero);
      if (!h) return;
      const r = type ? rateOf(h, type) : overallOf(h);
      const big = n.querySelector('.hc-big');
      big.style.setProperty('--rk', toVar(RANK_COLORS[r.rank]));
      big.querySelector('b').textContent = r.rank;
      big.querySelector('small').textContent = type ? `${label.icon} ${r.n ? `${r.ok}/${r.n}` : '—'}` : 'ALL';
      big.title = type ? `${typeLabel(label)}: ${fracText(r)}` : t('party.hero.overall');
      n.classList.toggle('hot', top.has(h.key));
      n.querySelectorAll('.hr').forEach((s) => s.classList.toggle('on', s.dataset.type === type));
    });
  }

  renderFoot() {
    const total = this.tasks.length;
    const filled = this.tasks.filter((x) => this.slots.has(x.id)).length;
    const pips = this.$('.ps-pips');
    pips.innerHTML = '';
    for (const x of this.ordered()) {
      const p = el('i', this.slots.has(x.id) ? 'on' : '');
      p.style.setProperty('--tc', toVar(typeInfo(x.type, this.catalog).color));
      p.title = `${x.id} · ${x.title || typeLabel(typeInfo(x.type, this.catalog))}`;
      pips.appendChild(p);
    }
    this.$('.ps-count').textContent = `${filled}/${total}`;
    // the MCP gauge: over the cap is allowed, but the extra servers wait their turn (slower)
    const load = this.equipLoad();
    const gauge = this.$('.ps-equip');
    gauge.hidden = !load || !load.n;
    if (load && load.n) {
      gauge.textContent = `🎒 MCP ${load.n}/${load.max}`;
      gauge.classList.toggle('over', load.n > load.max);
      gauge.title = load.n > load.max ? t('party.foot.equipOver', { n: load.n, max: load.max }) : t('party.foot.equip', { n: load.n, max: load.max });
    }
    const start = this.$('.ps-start');
    const ready = total > 0 && filled === total;
    start.classList.toggle('ready', ready);
    start.setAttribute('aria-disabled', ready ? 'false' : 'true');
    start.title = ready ? t('party.foot.startReady') : total ? t('party.foot.startNeed', { n: total - filled }) : t('party.foot.startNoTasks');
    start.querySelector('span').textContent = this.busy === 'start' ? 'STARTING…' : 'START RAID ▶';
    const formation = this.mode === 'formation';
    const canAuto = !formation && this.tasks.some((x) => !this.slots.has(x.id) && this.suggestFor(x));
    this.$('.ps-btn.auto').disabled = !canAuto;
    this.$('.ps-btn.replan').hidden = formation || this.authority === 3 || !this.gate.gateId;
    const cancel = this.$('.ps-btn.cancel');
    cancel.classList.toggle('armed', this.cancelArmed);
    cancel.firstChild.textContent = formation ? 'SKIP' : this.cancelArmed ? t('party.foot.cancelSure') : 'CANCEL';
    cancel.querySelector('small').textContent = formation ? t('party.foot.skipSub') : t('party.foot.cancelSub');
    this.root.querySelector('.ps-foot').classList.toggle('formation', formation);
  }

  renderError() {
    const e = this.$('.ps-error');
    e.hidden = !this.error;
    e.textContent = this.error ? `✗ ${this.error}` : '';
  }

  // ── interaction ──
  onClick(e) {
    if (this.mode === 'formation') {
      if (e.target.closest('[data-act="cancel"], .ps-close')) this.endFormation();
      return;
    }
    if (this.mode === 'replanning') return;
    if (e.target.closest('select, input, textarea, summary')) return; // their own change / input events
    const act = e.target.closest('[data-act]');
    const card = e.target.closest('.ps-task');
    const heroEl = e.target.closest('.ps-heroes .hero');
    if (heroEl && !act) {
      this.activateHero(heroEl.dataset.hero);
      return;
    }
    if (act) {
      const a = act.dataset.act;
      const id = card && card.dataset.task;
      if (a === 'zone') this.activateZone(id);
      else if (a === 'hero-x') this.unassign(id);
      else if (a === 'dup') this.duplicate(id);
      else if (a === 'del') this.removeTask(id);
      else if (a === 'dep-x') this.setDeps(id, this.task(id).dependsOn.filter((d) => d !== act.dataset.dep));
      else if (a === 'add') this.openPicker(act, Number(act.dataset.level));
      else if (a === 'pick') this.addTask(act.dataset.type, this.pickLevel);
      else if (a === 'filter') this.setFilter(act.dataset.type || null);
      else if (a === 'autofill') this.autoFill();
      else if (a === 'replan') this.openReplan();
      else if (a === 'replan-go') this.replan();
      else if (a === 'replan-close') this.closeReplan();
      else if (a === 'cancel') this.cancel();
      else if (a === 'start') this.start();
      return;
    }
    if (card && !e.target.closest('input, textarea, select, summary, details, button')) {
      if (this.held) {
        const k = this.held;
        this.held = null;
        this.assign(card.dataset.task, k, { fly: true });
      } else this.selectTask(card.dataset.task);
    }
  }

  onInput(e) {
    const card = e.target.closest('.ps-task');
    if (!card) return;
    const x = this.task(card.dataset.task);
    if (!x) return;
    if (e.target.matches('.tt-title')) {
      x.title = e.target.value;
      this.dirty = true;
    } else if (e.target.matches('.tt-spec-text')) {
      x.spec = e.target.value;
      this.dirty = true;
      const em = card.querySelector('.tt-spec em');
      if (em) em.textContent = x.spec ? x.spec.replace(/\s+/g, ' ').slice(0, 60) : t('party.task.specEmpty');
    }
  }

  onChange(e) {
    if (e.target.matches('.ps-wf-select')) {
      this.applyWorkflow(e.target.value || null);
      return;
    }
    const card = e.target.closest('.ps-task');
    if (!card) return;
    const id = card.dataset.task;
    if (e.target.matches('.tt-dep-add') && e.target.value) this.setDeps(id, [...this.task(id).dependsOn, e.target.value]);
    else if (e.target.matches('.hm-effort')) {
      const s = this.slots.get(id);
      if (s) s.effort = e.target.value || null;
      if (this.sfx) this.sfx.tick();
    }
  }

  onKey(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const inField = e.target.matches && e.target.matches('input, textarea, select');
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.mode === 'formation') this.endFormation();
      else if (this.picker) this.closePicker(true);
      else if (this.replanOpen) this.closeReplan();
      else if (this.held) {
        this.held = null;
        this.renderBoard();
        this.renderRoster();
      } else this.minimize();
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      this.start();
      return;
    }
    if (e.key === 'Enter' && e.target.matches('.ps-replan-input')) {
      e.preventDefault();
      this.replan();
      return;
    }
    if (!inField && (e.key === 'Enter' || e.key === ' ') && e.target.matches('.hero, .ps-drop')) {
      e.preventDefault();
      if (e.target.matches('.hero')) this.activateHero(e.target.dataset.hero);
      else this.activateZone(e.target.dataset.task);
      return;
    }
    // arrow keys walk the hero grid / the slots
    if (!inField && /^Arrow/.test(e.key) && e.target.matches('.hero, .ps-drop')) {
      const list = [...this.root.querySelectorAll(e.target.matches('.hero') ? '.ps-heroes .hero[tabindex]' : '.ps-drop')];
      const i = list.indexOf(e.target);
      const step = e.target.matches('.hero') ? (e.key === 'ArrowDown' ? 2 : e.key === 'ArrowUp' ? -2 : e.key === 'ArrowRight' ? 1 : -1) : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      const next = list[i + step];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    }
    e.stopPropagation(); // keep the app's global shortcuts out while this screen has focus
  }

  selectTask(id, { toggle = true, quiet = false } = {}) {
    if (this.mode !== 'select') return;
    const next = toggle && this.selTask === id ? null : id;
    if (next === this.selTask) return;
    this.selTask = next;
    this.root.querySelectorAll('.ps-task').forEach((c) => c.classList.toggle('sel', c.dataset.task === next));
    this.renderRoster(true);
    if (!quiet && this.sfx) this.sfx.tick();
  }

  setFilter(type) {
    this.filterType = type;
    if (type) this.selTask = null;
    this.root.querySelectorAll('.ps-task.sel').forEach((c) => c.classList.remove('sel'));
    this.renderFilter();
    this.renderRoster(true);
    if (this.sfx) this.sfx.tick();
  }

  activateHero(key) {
    const h = this.heroMap.get(key);
    if (!h || this.mode !== 'select') return;
    if (!h.ready) {
      this.toast(`${h.label}: ${h.reason || t('party.hero.notReady')}`);
      if (this.sfx) this.sfx.deny();
      return;
    }
    if (this.selTask) {
      const id = this.selTask;
      const fromKeyboard = document.activeElement && document.activeElement.matches && document.activeElement.matches('.hero');
      this.flyHero(key, id).then(() => {
        if (!this.assign(id, key)) return;
        this.advanceSel(id);
        if (fromKeyboard) {
          const first = this.root.querySelector('.ps-heroes .hero[tabindex]');
          if (first) first.focus({ preventScroll: true });
        }
      });
      return;
    }
    this.held = this.held === key ? null : key;
    this.root.querySelectorAll('.ps-heroes .hero').forEach((n) => {
      n.classList.toggle('held', n.dataset.hero === this.held);
      if (n.hasAttribute('aria-pressed')) n.setAttribute('aria-pressed', n.dataset.hero === this.held ? 'true' : 'false');
    });
    this.renderBoard();
    if (this.sfx) this.sfx.tick();
  }

  activateZone(id) {
    if (!id || this.mode !== 'select') return;
    if (this.held) {
      const k = this.held;
      this.held = null;
      this.assign(id, k, { fly: true });
      return;
    }
    if (!this.slots.has(id)) {
      const sug = this.suggestFor(this.task(id));
      if (sug) {
        this.flyHero(sug.hero.key, id).then(() => this.assign(id, sug.hero.key, { by: 'policy', refocus: true }));
        return;
      }
    }
    this.selectTask(id);
  }

  // select the next task that still has no hero (keyboard / click flow: slot, hero, slot, hero…)
  advanceSel(fromId) {
    const order = this.ordered();
    const i = order.findIndex((x) => x.id === fromId);
    const next = [...order.slice(i + 1), ...order.slice(0, i)].find((x) => !this.slots.has(x.id));
    this.selTask = next ? next.id : null;
    this.root.querySelectorAll('.ps-task').forEach((c) => c.classList.toggle('sel', c.dataset.task === this.selTask));
    this.renderRoster(true);
  }

  assign(taskId, heroKey, { by = 'user', effort, quiet = false, refocus = false, fly = false } = {}) {
    const h = this.heroMap.get(heroKey);
    const x = this.task(taskId);
    if (!h || !x) return false;
    if (!h.ready) {
      this.toast(`${h.label}: ${h.reason || t('party.hero.notReady')}`);
      if (this.sfx) this.sfx.deny();
      return false;
    }
    if (typeInfo(x.type, this.catalog).writes && h.tools === false) {
      this.toast(t('party.err.noTools', { name: h.label }));
      if (this.sfx) this.sfx.deny();
      return false;
    }
    if (fly) {
      this.flyHero(heroKey, taskId).then(() => this.assign(taskId, heroKey, { by, effort, quiet, refocus }));
      return true;
    }
    const prev = this.slots.get(taskId);
    let eff = effort !== undefined ? effort : prev && prev.heroKey === heroKey ? prev.effort : null;
    if (eff && !(h.efforts || []).includes(eff)) eff = null;
    this.slots.set(taskId, { heroKey, effort: eff, by });
    this.error = '';
    this.renderBoard();
    this.renderRoster();
    this.renderFoot();
    this.renderError();
    const zone = this.root.querySelector(`.ps-drop[data-task="${cssq(taskId)}"]`);
    if (zone) {
      zone.classList.add('pop');
      if (refocus) zone.focus({ preventScroll: true });
      if (this.fx) {
        const r = zone.getBoundingClientRect();
        this.fx.burst(r.left + r.width / 2, r.top + r.height / 2, { count: quiet ? 14 : 26, colors: [h.color, '#fff', '#ffe14f'], speed: 300, life: 0.55 });
      }
    }
    if (this.sfx) {
      this.sfx.equip();
      if (!quiet) this.sfx.cardSlam(1);
    }
    const all = this.tasks.length && this.tasks.every((y) => this.slots.has(y.id));
    if (all && !quiet && this.mode === 'select') {
      const s = this.$('.ps-start');
      s.classList.remove('flash');
      void s.offsetWidth;
      s.classList.add('flash');
      if (this.sfx) this.sfx.rarityUp(1);
    }
    return true;
  }

  unassign(taskId) {
    if (!this.slots.delete(taskId)) return;
    this.renderBoard();
    this.renderRoster();
    this.renderFoot();
    if (this.sfx) this.sfx.tick();
  }

  // a copy of the hero card flies from the roster into the slot
  flyHero(key, taskId, { dur = 300 } = {}) {
    const src = this.root.querySelector(`.ps-heroes .hero[data-hero="${cssq(key)}"]`);
    const dst = this.root.querySelector(`.ps-drop[data-task="${cssq(taskId)}"]`);
    if (!src || !dst || reducedMotion() || this.root.hidden) return Promise.resolve();
    const a = src.getBoundingClientRect();
    const b = dst.getBoundingClientRect();
    const h = this.heroMap.get(key);
    const ghost = el('div', 'ps-fly');
    ghost.style.setProperty('--hc', toVar(h.color));
    ghost.innerHTML = '<span class="hm-ico"></span><b></b>';
    ghost.querySelector('.hm-ico').textContent = h.icon;
    ghost.querySelector('b').textContent = h.label;
    Object.assign(ghost.style, { left: `${a.left}px`, top: `${a.top + 8}px`, width: `${Math.max(120, Math.min(a.width, b.width))}px` });
    document.body.appendChild(ghost);
    const dx = b.left - a.left;
    const dy = b.top - a.top;
    const anim = ghost.animate(
      [
        { transform: 'translate(0, 0) scale(1) rotate(0deg)', opacity: 0.85 },
        { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 70}px) scale(1.18) rotate(-7deg)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${dx}px, ${dy}px) scale(1) rotate(0deg)`, opacity: 0.9 },
      ],
      { duration: dur, easing: 'cubic-bezier(.45,0,.25,1)' },
    );
    if (this.sfx) this.sfx.tick();
    return anim.finished.then(
      () => ghost.remove(),
      () => ghost.remove(),
    );
  }

  autoFill() {
    if (this.mode !== 'select') return;
    const todo = this.ordered().filter((x) => !this.slots.has(x.id));
    let n = 0;
    todo.forEach((x, i) => {
      const sug = this.suggestFor(x);
      if (!sug) return;
      n++;
      this.later(i * 140, () => {
        if (this.slots.has(x.id) || this.mode !== 'select') return;
        const s = this.suggestFor(x); // re-ask: earlier picks change the reuse penalty
        if (s) this.flyHero(s.hero.key, x.id, { dur: 260 }).then(() => this.assign(x.id, s.hero.key, { by: 'policy', quiet: i < todo.length - 1 }));
      });
    });
    if (!n) {
      if (this.sfx) this.sfx.deny();
      return;
    }
    if (this.sfx) this.sfx.scroll('equip');
  }

  // ── editing the board ──
  newId() {
    const ids = new Set(this.tasks.map((x) => x.id));
    while (ids.has(`n${this.nextN}`)) this.nextN++;
    return `n${this.nextN++}`;
  }

  openPicker(anchor, level) {
    this.closePicker();
    this.pickLevel = level;
    const p = el('div', 'ps-picker');
    p.setAttribute('role', 'menu');
    p.appendChild(el('div', 'ps-picker-head', t('party.picker.title')));
    const grid = el('div', 'ps-picker-grid');
    for (const tp of this.catalog) {
      const b = el('button', 'ps-pick');
      b.type = 'button';
      b.dataset.act = 'pick';
      b.dataset.type = tp.id;
      b.style.setProperty('--tc', toVar(tp.color));
      b.innerHTML = '<i></i><b></b><small></small>';
      b.querySelector('i').textContent = tp.icon;
      b.querySelector('b').textContent = typeLabel(tp);
      b.querySelector('small').textContent = tp.writes ? (this.gate.isolation === 'serial' ? `✎ ${t('party.picker.writes')}` : `🌿 ${t('party.picker.writes')}`) : `👁 ${t('party.picker.reads')}`;
      grid.appendChild(b);
    }
    p.appendChild(grid);
    const card = this.root.querySelector('.ps-card');
    card.appendChild(p);
    // next to the + button: below it, or above it when the card has no room below (never over it)
    const cr = card.getBoundingClientRect();
    const pos = placeNear(anchor.getBoundingClientRect(), p.offsetWidth || 300, p.offsetHeight, cr, { gap: 6 });
    p.style.left = `${Math.round(pos.left - cr.left)}px`;
    if (pos.above) {
      p.style.top = 'auto';
      p.style.bottom = `${Math.round(pos.bottom)}px`;
    } else p.style.top = `${Math.round(pos.top - cr.top)}px`;
    p.style.maxHeight = `${pos.maxHeight}px`;
    p.style.overflowY = 'auto';
    this.picker = p;
    this.pickerAnchor = anchor;
    const first = p.querySelector('.ps-pick');
    if (first) first.focus();
    if (this.sfx) this.sfx.tick();
  }

  closePicker(refocus = false) {
    if (!this.picker) return;
    this.picker.remove();
    this.picker = null;
    if (refocus && this.pickerAnchor && this.pickerAnchor.isConnected) this.pickerAnchor.focus();
  }

  addTask(type, level) {
    this.closePicker();
    const lv = this.levels();
    const deps = level > 0 ? this.tasks.filter((x) => lv.get(x.id) === level - 1).map((x) => x.id) : [];
    const tp = typeInfo(type, this.catalog);
    const x = normTask({ id: this.newId(), type, title: '', spec: '', dependsOn: deps, isNew: true }, this.catalog);
    this.tasks.push(x);
    this.dirty = true;
    this.selTask = x.id;
    this.renderBoard();
    this.renderRoster(true);
    this.renderFoot();
    const card = this.root.querySelector(`.ps-task[data-task="${cssq(x.id)}"]`);
    if (card) {
      card.classList.add('born');
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const input = card.querySelector('.tt-title');
      if (input) input.focus({ preventScroll: true });
      if (this.fx) {
        const r = card.getBoundingClientRect();
        this.fx.burst(r.left + r.width / 2, r.top + 20, { count: 22, colors: [tp.color, '#fff'], speed: 260, life: 0.5 });
      }
    }
    if (this.sfx) this.sfx.cardReveal(1);
  }

  duplicate(id) {
    const x = this.task(id);
    if (!x) return;
    const copy = { ...x, id: this.newId(), dependsOn: [...x.dependsOn], files: [...(x.files || [])], isNew: true, openSpec: false };
    this.tasks.splice(this.tasks.indexOf(x) + 1, 0, copy);
    this.dirty = true;
    this.selTask = copy.id;
    this.renderBoard();
    this.renderRoster(true);
    this.renderFoot();
    const card = this.root.querySelector(`.ps-task[data-task="${cssq(copy.id)}"]`);
    if (card) card.classList.add('born');
    if (this.sfx) this.sfx.cardReveal(1);
  }

  removeTask(id) {
    const x = this.task(id);
    if (!x) return;
    // whoever waited for it now waits for what it waited for (keeps the order)
    for (const y of this.tasks) {
      if (!y.dependsOn.includes(id)) continue;
      y.dependsOn = [...new Set([...y.dependsOn.filter((d) => d !== id), ...x.dependsOn])];
    }
    this.tasks = this.tasks.filter((y) => y.id !== id);
    this.slots.delete(id);
    if (this.selTask === id) this.selTask = null;
    this.dirty = true;
    this.renderBoard();
    this.renderRoster();
    this.renderFoot();
    if (this.sfx) this.sfx.tick();
  }

  setDeps(id, deps) {
    const x = this.task(id);
    if (!x) return;
    x.dependsOn = [...new Set(deps)].filter((d) => d !== id && !waitsFor(this.tasks, d, id));
    this.dirty = true;
    this.renderBoard();
    this.renderFoot();
    const card = this.root.querySelector(`.ps-task[data-task="${cssq(id)}"]`);
    if (card) {
      card.classList.add('moved');
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const s = card.querySelector('.tt-dep-add');
      if (s) s.focus({ preventScroll: true });
    }
    if (this.sfx) this.sfx.tick();
  }

  async applyWorkflow(id) {
    if (!id) {
      this.tasks = cloneTasks(this.planTasks);
      this.slots = new Map(this.planSlots);
      this.workflowId = null;
      this.dirty = false;
    } else {
      let wf = (this.gate.workflows || []).find((w) => w.id === id);
      if (!wf || !wf.phases) {
        try {
          const d = await api('GET', `/api/orchestrator/workflows?workspace=${encodeURIComponent(this.workspace || '')}`);
          wf = (d.workflows || []).find((w) => w.id === id) || wf;
        } catch (err) {
          this.error = t('party.err.workflow', { error: err.message });
          this.renderError();
        }
      }
      if (!wf || !wf.phases) {
        this.$('.ps-wf-select').value = this.workflowId || '';
        if (this.sfx) this.sfx.deny();
        return;
      }
      const { tasks, pre, next } = expandWorkflow(wf, this.gate.objective, 1);
      this.nextN = next;
      this.tasks = tasks.map((x) => normTask(x, this.catalog));
      this.slots = new Map();
      for (const p of pre) {
        const h = this.heroes.find((x) => x.kind === 'profile' && x.profileId === p.profileId);
        if (h && h.ready) this.slots.set(p.taskId, { heroKey: h.key, effort: null, by: 'workflow' });
      }
      this.workflowId = id;
      this.dirty = true;
    }
    this.selTask = null;
    this.held = null;
    this.error = '';
    this.renderBoard();
    this.renderRoster(true);
    this.renderFoot();
    this.renderError();
    const board = this.$('.ps-board');
    board.classList.remove('swap');
    void board.offsetWidth;
    board.classList.add('swap');
    if (this.sfx) this.sfx.scroll('equip');
  }

  // ── drag & drop ──
  onDragStart(e) {
    const src = e.target.closest && e.target.closest('.ps-heroes .hero, .hero-mini');
    if (!src || this.mode !== 'select') return;
    const key = src.dataset.hero;
    const h = this.heroMap.get(key);
    if (!h || !h.ready) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData('application/x-hero', key);
    e.dataTransfer.setData('text/plain', h.label);
    if (src.dataset.from) e.dataTransfer.setData('application/x-from', src.dataset.from);
    e.dataTransfer.effectAllowed = src.dataset.from ? 'move' : 'copy';
    this.dragKey = key;
    this.dragFrom = src.dataset.from || null;
    this.root.querySelector('.ps-card').classList.add('dragging');
    src.classList.add('lifted');
    this.held = null;
  }

  onDragEnd() {
    this.dragKey = null;
    this.dragFrom = null;
    const card = this.root.querySelector('.ps-card');
    if (card) card.classList.remove('dragging');
    this.root.querySelectorAll('.over, .lifted').forEach((n) => n.classList.remove('over', 'lifted'));
  }

  onDragOver(e) {
    if (!this.dragKey) return;
    const z = e.target.closest('.ps-drop') || (this.dragFrom && e.target.closest('.ps-roster'));
    if (!z) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = this.dragFrom ? 'move' : 'copy';
    z.classList.add('over');
  }

  onDrop(e) {
    const key = this.dragKey;
    const from = this.dragFrom;
    if (!key) return;
    const z = e.target.closest('.ps-drop');
    if (z) {
      e.preventDefault();
      const to = z.dataset.task;
      if (from && from !== to) {
        // move between slots: swap with whoever was there
        const there = this.slots.get(to);
        const mine = this.slots.get(from);
        if (there) this.slots.set(from, there);
        else this.slots.delete(from);
        this.assign(to, key, { effort: mine ? mine.effort : undefined });
      } else if (!from) this.assign(to, key);
    } else if (from && e.target.closest('.ps-roster')) {
      e.preventDefault();
      this.unassign(from); // dropped back on the roster
    }
    this.onDragEnd();
  }

  // ── decisions ──
  bodyFor(action, extra = {}) {
    const b = { gateId: this.gate.gateId, action, ...extra };
    if (this.workflowId) b.workflowId = this.workflowId;
    if (action !== 'start') return b;
    const ids = new Set(this.tasks.map((x) => x.id));
    if (this.authority === 3 || this.dirty) {
      b.tasks = this.tasks.map((x) => ({ id: x.id, type: x.type, count: 1, title: x.title.trim() || typeLabel(typeInfo(x.type, this.catalog)), spec: x.spec, dependsOn: x.dependsOn.filter((d) => ids.has(d)) }));
    }
    b.slots = this.tasks.map((x) => {
      const s = this.slots.get(x.id);
      const h = this.heroMap.get(s.heroKey);
      return { taskId: x.id, profileId: h.profileId, modelRef: h.modelRef, effort: s.effort || null };
    });
    return b;
  }

  async post(body) {
    if (this.demo) return { ok: true };
    return api('POST', `/api/sessions/${encodeURIComponent(this.sessionId)}/orch/party`, body);
  }

  failed(err) {
    this.busy = false;
    if (err.status === 409) {
      this.toast(t('party.err.stale'));
      this.done = true;
      this.close();
      return;
    }
    this.error = err.message;
    this.renderError();
    this.renderFoot();
    const e = this.$('.ps-error');
    e.animate([{ transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(-4px)' }, { transform: 'none' }], { duration: 260 });
    if (this.sfx) this.sfx.deny();
  }

  async start() {
    if (this.busy || this.mode !== 'select') return;
    const empty = this.ordered().filter((x) => !this.slots.has(x.id));
    if (!this.tasks.length || empty.length) {
      const s = this.$('.ps-start');
      s.classList.remove('shake');
      void s.offsetWidth;
      s.classList.add('shake');
      if (this.sfx) this.sfx.deny();
      if (!this.tasks.length) {
        this.error = t('party.err.noTasks');
        this.renderError();
        const add = this.root.querySelector('.ps-add-big, .ps-add-next');
        if (add) add.classList.add('need');
        return;
      }
      this.root.querySelectorAll('.ps-drop.need').forEach((n) => n.classList.remove('need'));
      for (const x of empty) {
        const z = this.root.querySelector(`.ps-drop[data-task="${cssq(x.id)}"]`);
        if (z) z.classList.add('need');
      }
      const first = this.root.querySelector(`.ps-drop[data-task="${cssq(empty[0].id)}"]`);
      if (first) {
        first.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        first.focus({ preventScroll: true });
      }
      this.error = t('party.err.emptySlots', { n: empty.length });
      this.renderError();
      return;
    }
    this.busy = 'start';
    this.renderFoot();
    try {
      await this.post(this.bodyFor('start'));
    } catch (err) {
      this.failed(err);
      return;
    }
    this.launch();
  }

  launch() {
    this.busy = false;
    this.done = true;
    // the server's orch.party.resolved came before the answer to START and closed the card (resolved → close): the RAID
    // has started all the same, so its sound and main.js's banner and QUEST line (onStarted) still come; only the card's
    // own launch (its flash, the bursts, closing it later) is skipped, there is no card any more
    const card = this.root.querySelector('.ps-card');
    if (!card) {
      if (this.sfx) this.sfx.cardSlam(3);
      if (this.onStarted) this.onStarted({ tasks: this.tasks.length, demo: this.demo });
      return;
    }
    this.launching = true;
    // the party charges out: every slot flashes, the screen lifts away; main.js shows the banner
    card.classList.add('launch');
    if (this.sfx) this.sfx.cardSlam(3);
    if (this.fx) {
      const zones = [...this.root.querySelectorAll('.ps-drop')];
      zones.forEach((z, i) =>
        this.later(i * 50, () => {
          const r = z.getBoundingClientRect();
          this.fx.burst(r.left + r.width / 2, r.top + r.height / 2, { count: 18, colors: [getComputedStyle(z).getPropertyValue('--hc').trim() || '#ffe14f', '#fff'], speed: 380, life: 0.6 });
        }),
      );
      const s = this.$('.ps-start').getBoundingClientRect();
      this.fx.ring(s.left + s.width / 2, s.top + s.height / 2, { color: '#ffe14f', radius: 260, width: 7, life: 0.5 });
    }
    if (this.onStarted) this.onStarted({ tasks: this.tasks.length, demo: this.demo });
    this.later(760, () => {
      this.launching = false;
      this.close();
    });
  }

  openReplan() {
    if (this.mode !== 'select') return;
    this.replanOpen = true;
    const row = this.$('.ps-replan');
    row.hidden = false;
    row.querySelector('input').focus();
    if (this.sfx) this.sfx.tick();
  }

  closeReplan() {
    this.replanOpen = false;
    this.$('.ps-replan').hidden = true;
    this.$('.ps-btn.replan').focus();
  }

  async replan() {
    if (this.busy) return;
    const hint = this.$('.ps-replan-input').value.trim();
    this.busy = 'replan';
    try {
      await this.post(this.bodyFor('replan', { hint }));
    } catch (err) {
      this.failed(err);
      return;
    }
    this.busy = false;
    this.done = true;
    this.replanOpen = false;
    this.$('.ps-replan').hidden = true;
    this.showReplanning();
    if (this.sfx) this.sfx.scroll('equip');
    if (this.demo) this.later(1400, () => this.open({ ...this.gate, summary: hint || this.gate.summary }, { sessionId: this.sessionId, sessionModelRef: this.sessionModelRef, workspace: this.workspace, demo: true }));
  }

  showReplanning() {
    this.mode = 'replanning';
    this.closePicker();
    const ov = this.$('.ps-overlay');
    if (!ov) return;
    ov.hidden = false;
    ov.className = 'ps-overlay busy';
    ov.innerHTML = '<div class="ps-orb">🔮</div><b>REPLANNING…</b><small></small>';
    ov.querySelector('small').textContent = t('party.replan.wait');
  }

  async cancel() {
    if (this.mode === 'formation') {
      this.endFormation();
      return;
    }
    if (this.busy || this.mode !== 'select') return;
    if (!this.cancelArmed) {
      this.cancelArmed = true;
      this.renderFoot();
      if (this.sfx) this.sfx.tick();
      this.later(2600, () => {
        this.cancelArmed = false;
        if (this.mode === 'select') this.renderFoot();
      });
      return;
    }
    this.busy = 'cancel';
    try {
      await this.post(this.bodyFor('cancel'));
    } catch (err) {
      if (err.status !== 409) {
        this.failed(err);
        return;
      }
    }
    this.busy = false;
    this.done = true;
    if (this.sfx) this.sfx.dodge();
    this.close();
  }

  // ── Ⅰ AUTO: the formation animation ──
  // ev = orch.party {auto, tasks, slots}. Non-blocking: it closes itself (click to skip).
  formation(ev, { sessionModelRef = null, roster = null, catalog = null, objective = '', isolation = null, hold = false } = {}) {
    if (this.pendingGate && this.isOpen) return; // never cover a real decision
    const slots = ev.slots || [];
    const gate = {
      gateId: null,
      authority: 1,
      objective: ev.objective || objective,
      tasks: ev.tasks || [],
      slots: [],
      roster: roster || { models: [], profiles: [] },
      catalog: catalog || ev.catalog || null,
      isolation: ev.isolation || isolation,
    };
    this.open(gate, { sessionModelRef, mode: 'formation' });
    const heroOf = slots.map((s) => [String(s.taskId), this.heroFor(s)]).filter(([id, h]) => h && this.task(id));
    this.renderRoster(); // heroes made up from the slots need their cards too
    const order = new Map(this.ordered().map((x, i) => [x.id, i]));
    heroOf.sort((a, b) => order.get(a[0]) - order.get(b[0]));
    const gap = Math.min(170, 900 / Math.max(1, heroOf.length));
    if (this.sfx) this.sfx.cardReveal(3);
    heroOf.forEach(([id, h], i) =>
      this.later(260 + i * gap, () => {
        if (this.mode !== 'formation') return;
        this.flyHero(h.key, id, { dur: 340 }).then(() => {
          if (this.mode !== 'formation') return;
          const s = slots.find((x) => String(x.taskId) === id);
          this.slots.set(id, { heroKey: h.key, effort: (s && s.effort) || null, by: (s && s.assignedBy) || 'policy' });
          this.renderBoard();
          this.renderFoot();
          const zone = this.root.querySelector(`.ps-drop[data-task="${cssq(id)}"]`);
          if (zone) {
            zone.classList.add('pop');
            if (this.fx) {
              const r = zone.getBoundingClientRect();
              this.fx.burst(r.left + r.width / 2, r.top + r.height / 2, { count: 16, colors: [h.color, '#fff'], speed: 280, life: 0.5 });
            }
          }
          if (this.sfx) this.sfx.equip();
        });
      }),
    );
    const end = 260 + heroOf.length * gap + 380;
    this.later(end, () => {
      if (this.mode !== 'formation') return;
      const ov = this.$('.ps-overlay');
      ov.hidden = false;
      ov.className = 'ps-overlay stamp';
      ov.innerHTML = '<div class="ps-stamp"><b>RAID START!</b><small>Ⅰ AUTO</small></div>';
      if (this.sfx) this.sfx.cardSlam(3);
    });
    if (!hold) this.later(end + 700, () => this.mode === 'formation' && this.close());
  }

  endFormation() {
    if (this.mode === 'formation') this.close();
  }
}

// ── fixtures (dev params ?party=demo|manual|auto|report and ?workerlog=demo) ──────────────
const stat = (level, byType) => {
  const total = Object.values(byType).reduce((a, b) => ({ n: a.n + b.n, ok: a.ok + b.ok }), { n: 0, ok: 0 });
  const out = {};
  for (const [k, v] of Object.entries(byType)) out[k] = { ...v, ...rankOf(v.n, v.ok), avgMs: 30000 + v.n * 4100, avgTok: 9000 + v.ok * 1300 };
  return { level, total, byType: out };
};
function demoRoster() {
  return {
    defaultWorker: 'default',
    models: [
      { modelRef: 'claude-code/opus', label: 'Opus 5.5', providerLabel: 'Claude Code', harness: true, ready: true, reason: '', efforts: ['low', 'medium', 'high'], vision: true, stats: stat(14, { research: { n: 4, ok: 4 }, design: { n: 3, ok: 3 }, implement: { n: 7, ok: 5 }, debug: { n: 3, ok: 2 }, review: { n: 9, ok: 8 } }) },
      { modelRef: 'claude-code/sonnet', label: 'Sonnet 5', providerLabel: 'Claude Code', harness: true, ready: true, reason: '', efforts: ['low', 'high'], vision: true, stats: stat(11, { implement: { n: 9, ok: 6 }, ui: { n: 6, ok: 5 }, test: { n: 5, ok: 4 }, refactor: { n: 3, ok: 2 }, docs: { n: 2, ok: 1 } }) },
      { modelRef: 'codex/gpt-5.2-codex', label: 'GPT-5.2 Codex', providerLabel: 'Codex', harness: true, ready: true, reason: '', efforts: ['low', 'medium', 'high'], vision: false, stats: stat(9, { implement: { n: 6, ok: 5 }, test: { n: 6, ok: 5 }, debug: { n: 4, ok: 3 }, refactor: { n: 3, ok: 1 } }) },
      { modelRef: 'mock/mock-agent', label: 'Mock agent', providerLabel: 'Mock', harness: false, ready: true, reason: '', efforts: null, vision: true, stats: stat(3, { research: { n: 3, ok: 2 }, docs: { n: 2, ok: 2 } }) },
      { modelRef: 'deepseek/deepseek-v4', label: 'DeepSeek V4', providerLabel: 'DeepSeek', harness: false, ready: false, reason: t('party.demo.noKey'), efforts: null, vision: false, stats: stat(0, {}) },
    ],
    profiles: [
      { id: 'default', name: 'Default worker', icon: '🗡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], tools: true, stats: stat(6, { implement: { n: 4, ok: 3 }, research: { n: 2, ok: 2 }, ui: { n: 1, ok: 1 } }) },
      { id: 'codex-coder', name: 'Codex coder', icon: '🔧', modelRef: 'codex/gpt-5.2-codex', effort: 'medium', permission: 'edit', rolePrompt: '', goodAt: ['implement', 'test'], tools: true, stats: stat(8, { implement: { n: 8, ok: 7 }, test: { n: 4, ok: 3 } }) },
      { id: 'opus-reviewer', name: 'Opus reviewer', icon: '🦉', modelRef: 'claude-code/opus', effort: 'high', permission: 'read', rolePrompt: '', goodAt: ['review', 'design'], tools: true, stats: stat(10, { review: { n: 11, ok: 10 }, design: { n: 2, ok: 2 } }) },
    ],
  };
}
function demoTasks() {
  return [
    { id: 't1', type: 'research', title: t('party.demo.t1'), spec: t('party.demo.t1spec'), dependsOn: [], files: [], level: 0, status: 'pending' },
    { id: 't2', type: 'implement', title: t('party.demo.t2'), spec: t('party.demo.t2spec'), dependsOn: ['t1'], files: ['src/login.js'], level: 1, status: 'pending' },
    { id: 't3', type: 'ui', title: t('party.demo.t3'), spec: '', dependsOn: ['t1'], files: ['src/login.css'], level: 1, status: 'pending' },
    { id: 't4', type: 'test', title: t('party.demo.t4'), spec: '', dependsOn: ['t2', 't3'], files: ['test/login.test.js'], level: 2, status: 'pending' },
    { id: 't5', type: 'docs', title: t('party.demo.t5'), spec: '', dependsOn: ['t2'], files: ['README.md'], level: 2, status: 'pending' },
  ];
}
const DEMO_WORKFLOWS = [
  {
    id: 'feature-basic',
    title: 'Research → build → verify',
    description: 'Scout the code, build it twice in parallel, then test and review.',
    source: 'global',
    phases: [
      { id: 'scout', title: 'SCOUT', tasks: [{ key: 'r', type: 'research', spec: 'Map the code for: {{objective}}' }] },
      { id: 'build', title: 'BUILD', tasks: [{ key: 'i', type: 'implement', count: 2, profile: 'codex-coder', spec: null }] },
      { id: 'verify', title: 'VERIFY', tasks: [{ key: 't', type: 'test' }, { key: 'v', type: 'review', dependsOn: ['i', 't'] }] },
    ],
  },
  {
    id: 'bugfix',
    title: 'Bug hunt',
    description: 'Find the cause, fix it, prove it with a test.',
    source: 'global',
    phases: [
      { id: 'find', title: 'FIND', tasks: [{ key: 'd', type: 'debug' }] },
      { id: 'prove', title: 'PROVE', tasks: [{ key: 't', type: 'test' }] },
    ],
  },
  { id: 'project:docs-sweep', title: 'Docs sweep', description: 'Project workflow (read-only).', source: 'project', readOnly: true, phases: [{ id: 'docs', title: 'DOCS', tasks: [{ key: 'd', type: 'docs', count: 2 }] }] },
];

export const PARTY_DEMO = {
  sessionModelRef: 'claude-code/sonnet',
  gate(authority = 2) {
    const manual = authority === 3;
    return {
      gateId: 'g-demo',
      runId: 'r1a2b3c',
      authority,
      objective: t('party.demo.objective'),
      tasks: manual ? [] : demoTasks(),
      slots: manual
        ? []
        : [
            { taskId: 't1', profileId: 'default', modelRef: 'mock/mock-agent', effort: null, assignedBy: 'policy', reason: '67% · 2/3' },
            { taskId: 't2', profileId: 'codex-coder', modelRef: 'codex/gpt-5.2-codex', effort: 'medium', assignedBy: 'user', reason: '' },
          ],
      suggestions: manual
        ? {}
        : {
            t3: [{ modelRef: 'claude-code/sonnet', profileId: 'default', label: 'Sonnet 5', score: 0.75, reason: '83% · 5/6 ui', rank: 'A' }],
            t4: [{ modelRef: 'codex/gpt-5.2-codex', profileId: 'codex-coder', label: 'Codex coder', score: 0.7, reason: '75% · 3/4 test', rank: 'B' }],
            t5: [{ modelRef: 'mock/mock-agent', profileId: 'default', label: 'Mock agent', score: 0.6, reason: '100% · 2/2 docs', rank: 'A' }],
          },
      roster: demoRoster(),
      catalog: BUILTIN_TYPES,
      workflows: DEMO_WORKFLOWS,
      warnings: [t('party.demo.warnDirty')],
      isolation: 'worktree',
      isolationReason: null,
      plannerSource: manual ? 'user' : 'model',
      summary: manual ? '' : t('party.demo.summary'),
    };
  },
  autoParty() {
    return {
      auto: true,
      tasks: demoTasks(),
      slots: [
        { taskId: 't1', profileId: 'default', modelRef: 'mock/mock-agent', assignedBy: 'policy' },
        { taskId: 't2', profileId: 'codex-coder', modelRef: 'codex/gpt-5.2-codex', assignedBy: 'policy' },
        { taskId: 't3', profileId: 'default', modelRef: 'claude-code/sonnet', assignedBy: 'policy' },
        { taskId: 't4', profileId: 'codex-coder', modelRef: 'codex/gpt-5.2-codex', assignedBy: 'policy' },
        { taskId: 't5', profileId: 'default', modelRef: 'claude-code/opus', assignedBy: 'policy' },
      ],
    };
  },
  roster: demoRoster,
  // a finished RAID as session events (for ?party=report): plan, workflow card, verdicts, report
  raidEvents() {
    const runId = 'r1a2b3c';
    const L = { t1: '🔍 t1 · Mock agent', t2: '🔨 t2 · Codex coder', t3: '🎨 t3 · Sonnet 5', t4: '🧪 t4 · Codex coder', t5: '📜 t5 · Opus 5.5' };
    return [
      { type: 'orch.start', run: { id: runId, objective: t('party.demo.objective'), authority: 2, isolation: 'worktree', isolationReason: null, branch: 'main', dirty: 3 } },
      { type: 'orch.plan', tasks: demoTasks(), source: 'model', summary: t('party.demo.summary') },
      { type: 'orch.party.request', gate: { gateId: 'g-demo', authority: 2, tasks: demoTasks(), slots: [] } },
      { type: 'orch.party.resolved', gateId: 'g-demo', action: 'start' },
      {
        type: 'workflow.start',
        workflow: {
          id: runId,
          title: 'RAID',
          phases: [
            { id: 'L0', title: 'PHASE 1', members: [{ id: 't1', label: L.t1 }] },
            { id: 'L1', title: 'PHASE 2', members: [{ id: 't2', label: L.t2 }, { id: 't3', label: L.t3 }] },
            { id: 'L2', title: 'PHASE 3', members: [{ id: 't4', label: L.t4 }, { id: 't5', label: L.t5 }] },
            { id: 'REVIEW', title: 'REVIEW', members: [{ id: 'review', label: '👁 JUDGE' }] },
            { id: 'MERGE', title: 'MERGE', members: [{ id: 'merge', label: '⛙ MERGE TITAN' }] },
          ],
        },
      },
      ...['t1', 't2', 't3', 't4', 't5'].flatMap((id, i) => [
        { type: 'orch.task', taskId: id, status: 'dispatched', dispatchId: `d${i + 1}`, attempt: 1 },
        { type: 'workflow.update', id: runId, phaseId: ['L0', 'L1', 'L1', 'L2', 'L2'][i], memberId: id, status: id === 't4' ? 'failed' : 'done', tokens: 4000 + i * 2100, note: id === 't4' ? '2 tests fail' : undefined },
      ]),
      { type: 'workflow.update', id: runId, phaseId: 'REVIEW', memberId: 'review', status: 'done' },
      { type: 'workflow.update', id: runId, phaseId: 'MERGE', memberId: 'merge', status: 'done' },
      { type: 'workflow.end', id: runId, status: 'done' },
      {
        type: 'orch.end',
        status: 'partial',
        tokens: { in: 48210, out: 12940 },
        summary: {
          tasks: [
            { id: 't1', type: 'research', title: t('party.demo.t1'), modelRef: 'mock/mock-agent', modelLabel: 'Mock agent', status: 'completed', verdict: { success: true, score: 0.92, reason: '' } },
            { id: 't2', type: 'implement', title: t('party.demo.t2'), modelRef: 'codex/gpt-5.2-codex', modelLabel: 'Codex coder', status: 'completed', verdict: { success: true, score: 0.86, reason: '' } },
            { id: 't3', type: 'ui', title: t('party.demo.t3'), modelRef: 'claude-code/sonnet', modelLabel: 'Sonnet 5', status: 'completed', verdict: { success: true, score: 0.8, reason: '' } },
            { id: 't4', type: 'test', title: t('party.demo.t4'), modelRef: 'codex/gpt-5.2-codex', modelLabel: 'Codex coder', status: 'failed', verdict: { success: false, score: 0.3, reason: t('party.demo.failReason') } },
            { id: 't5', type: 'docs', title: t('party.demo.t5'), modelRef: 'claude-code/opus', modelLabel: 'Opus 5.5', status: 'completed', verdict: { success: true, score: 0.77, reason: '' } },
          ],
          merge: { status: 'merged', commit: '4f2a9c1e77d0b3' },
          branchesKept: ['crunch-code/r1a2b3c/t4'],
          statsDelta: [
            { modelRef: 'claude-code/sonnet', label: 'Sonnet 5', type: 'ui', before: { rank: 'B', rate: 0.66, n: 5 }, after: { rank: 'A', rate: 0.75, n: 6 } },
            { modelRef: 'codex/gpt-5.2-codex', label: 'Codex coder', type: 'implement', before: { rank: 'A', rate: 0.8, n: 7 }, after: { rank: 'S', rate: 0.86, n: 8 } },
            { modelRef: 'codex/gpt-5.2-codex', label: 'Codex coder', type: 'test', before: { rank: 'A', rate: 0.71, n: 4 }, after: { rank: 'B', rate: 0.66, n: 5 } },
            { modelRef: 'claude-code/opus', label: 'Opus 5.5', type: 'docs', before: { rank: '?', rate: null, n: 0 }, after: { rank: 'B', rate: 0.67, n: 1 } },
          ],
        },
      },
    ];
  },
  workerEvents() {
    return [
      { type: 'turn.start' },
      { type: 'thinking.delta', text: 'The login form lives in src/login.js. Read it first, then add the email + password fields with validation, and keep the old submit handler.' },
      { type: 'thinking.end' },
      { type: 'tool.call', id: 'c1', name: 'read_file', args: { path: 'src/login.js' } },
      { type: 'tool.result', id: 'c1', ok: true, summary: '84 lines', output: "export function login(form) {\n  const data = new FormData(form);\n  return fetch('/api/login', { method: 'POST', body: data });\n}\n" },
      { type: 'text.delta', text: 'The form has no validation yet. I will add **email** and **password** checks before the request, and show the error under each field.\n' },
      { type: 'approval.auto', id: 'd2.a1', tool: 'edit_file', target: 'src/login.js', decision: 'allow', reason: 'mode', risk: 'medium', worker: { taskId: 't2', dispatchId: 'd2', type: 'implement', attempt: 1, modelRef: 'codex/gpt-5.2-codex', label: '🔨 t2 · Codex coder' } },
      { type: 'tool.call', id: 'c2', name: 'edit_file', args: { path: 'src/login.js' } },
      { type: 'tool.result', id: 'c2', ok: true, summary: '+42 −3', output: "+function validate(data) {\n+  const errors = {};\n+  if (!/^[^@]+@[^@]+$/.test(data.get('email'))) errors.email = 'Enter a valid email';\n" },
      { type: 'tool.call', id: 'c3', name: 'run_command', args: { command: 'npm test -- login' } },
    ];
  },
  // the worker's scratch folder in the same demo (?workerlog=demo): the list, and the text of each file
  workerFiles() {
    const now = Date.now();
    return {
      files: [
        { path: 'test-output.log', size: 1843, mtime: now - 20000, image: false },
        { path: 'notes/plan.md', size: 412, mtime: now - 95000, image: false },
        { path: 'shots/login-form-with-a-long-name-for-the-phone-width.png', size: 48211, mtime: now - 140000, image: true },
      ],
      more: 0,
      texts: {
        'test-output.log': '> npm test -- login\n\n  login\n    ✓ refuses an empty email (4 ms)\n    ✓ refuses a short password (2 ms)\n    ✗ sends the form when both fields are valid\n\n  2 passed, 1 failed\n',
        'notes/plan.md': '# Plan\n\n1. Read src/login.js\n2. Add validate() before fetch\n3. Show the error under each field\n',
      },
    };
  },
};
