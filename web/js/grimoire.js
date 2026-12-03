// GRIMOIRE: everything the model reads in this session besides the conversation — the system
// prompt, the tool list, the AGENTS.md instructions and the environment note. The strip on top
// mirrors the wall the prefill drill breaks through (same colours, same order); click a brick
// to jump to its page.

import { toVar } from './theme.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { scanCard } from './rules-review.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const fmtBytes = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`);
const folderOf = (p) => String(p || '').split(/[\\/]/).slice(-2, -1)[0] || '';

// the prefill wall order: SYSTEM, TOOLS, (history), CONTEXT = AGENTS.md + ENV; then the repository's rules and
// prohibitions (.crunch-code/, sent with the context)
const PAGES = [
  { id: 'system', label: 'SYSTEM', color: 'var(--grape)' },
  { id: 'tools', label: 'TOOLS', color: 'var(--cyan)' },
  { id: 'agents', label: 'AGENTS.md', color: 'var(--lemon)' },
  { id: 'env', label: 'ENV', color: 'color-mix(in srgb, var(--lemon) 55%, var(--orange))' },
  { id: 'rules', label: 'RULES', color: '#ff3b5c' },
];
const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);
// which operations each kind of harness lets us stop (docs/rules.md has the same table)
const COVERAGE = ['own', 'claude-code', 'codex', 'acp', 'all'];

export class Grimoire {
  // rulesReview: the review of the prohibition suggestions (web/js/rules-review.js), for the RULES page's "確認"
  constructor(root, { onEditGlobal, sfx, rulesReview = null }) {
    Object.assign(this, { root, onEditGlobal, sfx, rulesReview });
    root.innerHTML = `
      <div class="gm-card" role="dialog" aria-label="GRIMOIRE" tabindex="-1">
        <div class="gm-head"><b>📜 GRIMOIRE</b><span class="gm-sub"></span><button class="chip icon gm-close" aria-label="${t('gm.close')}">✕</button></div>
        <div class="gm-wall"></div>
        <div class="gm-body"></div>
        <div class="gm-foot"></div>
      </div>`;
    this.card = root.querySelector('.gm-card');
    this.sub = root.querySelector('.gm-sub');
    this.wall = root.querySelector('.gm-wall');
    this.body = root.querySelector('.gm-body');
    this.foot = root.querySelector('.gm-foot');
    root.querySelector('.gm-close').addEventListener('click', () => this.close());
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.close();
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  close() {
    this.root.hidden = true;
  }

  async open(session, { focus } = {}) {
    if (!session) return;
    this.root.hidden = false;
    this.card.focus();
    this.sub.textContent = `${session.sigil || ''} ${session.title || ''} · 📁 ${session.folder || ''}${session.branch ? ` ⎇ ${session.branch}` : ''} · 🤖 ${session.modelLabel || ''}`;
    this.wall.innerHTML = '';
    this.foot.innerHTML = '';
    this.body.innerHTML = `<div class="gm-loading">${t('gm.loading')}</div>`;
    if (this.sfx) this.sfx.scroll('open');
    let d;
    let rules = null;
    try {
      [d, rules] = await Promise.all([api('GET', `/api/sessions/${session.id}/context`), api('GET', `/api/sessions/${session.id}/rules`).catch(() => null)]);
    } catch (err) {
      this.body.innerHTML = '';
      this.body.appendChild(el('div', 'gm-error', t('gm.error', { msg: err.message })));
      return;
    }
    if (this.root.hidden) return;
    this.sessionId = session.id;
    this.rules = rules;
    this.render(d);
    if (focus) this.jump(focus, false);
  }

  jump(id, smooth = true) {
    const page = this.body.querySelector(`[data-page="${id}"]`);
    if (page) this.body.scrollTo({ top: page.offsetTop, behavior: smooth ? 'smooth' : 'instant' });
    for (const b of this.wall.children) b.classList.toggle('on', b.dataset.page === id);
  }

  // a session run by Claude Code / Codex: their own prompt, tools and instruction files; we only
  // add the reply rules
  renderHarness(d) {
    const h = d.harness;
    this.wall.innerHTML = '';
    const b = el('button', 'gm-brick ok');
    b.style.setProperty('--c', toVar('var(--cyan)'));
    b.innerHTML = `<b></b><small>${fmtK(d.system.tokens)} tok</small><em>${t('gm.hx.added')}</em>`;
    b.querySelector('b').textContent = h.label;
    this.wall.appendChild(b);
    this.body.innerHTML = '';
    const sec = this.page('system', t('gm.hx.title', { harness: h.label }), t('gm.hx.help', { harness: h.label }));
    sec.style.setProperty('--c', toVar('var(--cyan)'));
    sec.appendChild(this.pre(d.system.text, t('gm.hx.caption', { harness: h.label })));
    if (h.session) {
      const facts = el('div', 'gm-facts');
      const r = el('div', 'gm-fact');
      r.appendChild(el('span', '', t('gm.hx.session', { harness: h.label })));
      r.appendChild(el('code', '', h.session));
      facts.appendChild(r);
      sec.appendChild(facts);
    }
    this.body.appendChild(sec);
    // the repository's rules and prohibitions: the same page as for our own loop
    if (this.rules) {
      const rb = el('button', 'gm-brick ok');
      rb.dataset.page = 'rules';
      rb.style.setProperty('--c', toVar('#ff3b5c'));
      rb.innerHTML = '<b>RULES</b><small></small><em></em>';
      rb.querySelector('small').textContent = t('rules.gm.count', { n: this.rules.items.length + this.rules.builtins.length });
      rb.querySelector('em').textContent = t('rules.gm.brick');
      rb.addEventListener('click', () => this.jump('rules'));
      this.wall.appendChild(rb);
      b.dataset.page = 'system';
      b.addEventListener('click', () => this.jump('system'));
      this.body.appendChild(this.rulesPage(this.rules));
    }
    this.foot.innerHTML = '';
    this.foot.appendChild(el('span', '', t('gm.hx.foot', { harness: h.label })));
    this.foot.appendChild(el('span', 'gm-keys', t('gm.foot.keys')));
  }

  render(d) {
    if (d.harness) return this.renderHarness(d);
    const ins = d.instructions;
    const used = ins.files.filter((f) => !f.omitted);
    const r = this.rules;
    const tokens = { system: d.system.tokens, agents: ins.tokens, env: d.runtime.tokens, tools: d.tools.tokens, rules: r ? Math.round(r.aiText.length / 3.5) : 0 };
    const status = {
      system: { text: t('gm.st.system'), cls: 'ok' },
      agents: !used.length && !ins.pending ? { text: t('gm.st.none'), cls: 'none' } : ins.pending ? { text: t('gm.st.pending'), cls: 'pending' } : { text: t('gm.st.sent'), cls: 'ok' },
      env: d.runtime.pending ? { text: t('gm.st.pending'), cls: 'pending' } : { text: t('gm.st.sent'), cls: 'ok' },
      tools: { text: t('gm.st.tools', { n: d.tools.list.length }), cls: 'ok' },
      rules: { text: r ? t('rules.gm.count', { n: r.items.length + r.builtins.length }) : '', cls: r && r.file.error ? 'pending' : 'ok' },
    };

    // the wall strip
    this.wall.innerHTML = '';
    for (const p of PAGES) {
      if (p.id === 'rules' && !r) continue;
      const b = el('button', `gm-brick ${status[p.id].cls}`);
      b.dataset.page = p.id;
      b.style.setProperty('--c', toVar(p.color));
      b.style.flexGrow = String(Math.max(1, Math.log2(1 + tokens[p.id])));
      b.innerHTML = `<b>${p.label}</b><small>${tokens[p.id] ? `${fmtK(tokens[p.id])} tok` : '—'}</small><em>${status[p.id].text}</em>`;
      b.addEventListener('click', () => this.jump(p.id));
      this.wall.appendChild(b);
    }

    this.body.innerHTML = '';
    const pages = {};
    // SYSTEM
    const sys = (pages.system = this.page('system', 'SYSTEM PROMPT', t('gm.sys.help')));
    sys.appendChild(this.pre(d.system.text));

    // AGENTS.md
    const ag = (pages.agents = this.page('agents', t('gm.agents.title'), t('gm.agents.help', { files: d.projectFiles.join(' / '), budget: fmtBytes(d.budget) })));
    if (!ins.files.length) {
      const empty = el('div', 'gm-empty');
      empty.innerHTML = `<b>${t('gm.agents.empty')}</b>`;
      ag.appendChild(empty);
    }
    for (const f of ins.files) {
      const card = el('div', `gm-file ${f.scope}${f.omitted ? ' omitted' : ''}`);
      const head = el('div', 'gm-file-head');
      head.appendChild(el('span', `gm-scope ${f.scope}`, f.scope === 'global' ? t('gm.agents.global') : `📁 ${folderOf(f.path)}`));
      head.appendChild(el('code', 'gm-path', f.path));
      head.appendChild(el('span', 'gm-size', f.omitted ? t('gm.agents.omitted', { size: fmtBytes(f.size) }) : f.truncated ? `✂ ${fmtBytes(f.bytes)} / ${fmtBytes(f.size)}` : fmtBytes(f.size)));
      card.appendChild(head);
      ag.appendChild(card);
    }
    if (ins.text) ag.appendChild(this.pre(ins.text, t('gm.agents.caption')));
    const acts = el('div', 'gm-acts');
    const editGlobal = el('button', 'chip', t('gm.agents.edit'));
    editGlobal.addEventListener('click', () => {
      this.close();
      this.onEditGlobal();
    });
    acts.appendChild(editGlobal);
    const hint = el('span', 'gm-hint');
    hint.innerHTML = t('gm.agents.hint');
    hint.querySelector('code').textContent = `${d.workspace.replace(/[\\/]+$/, '')}${d.workspace.includes('\\') ? '\\' : '/'}AGENTS.md`;
    acts.appendChild(hint);
    ag.appendChild(acts);

    // ENV
    const env = (pages.env = this.page('env', 'ENVIRONMENT', t('gm.env.help')));
    env.appendChild(this.pre(d.runtime.text));
    const facts = el('div', 'gm-facts');
    for (const [k, v] of [['OS', d.os], [t('gm.env.shell'), d.shell], [t('gm.env.workspace'), d.workspace]]) {
      const r = el('div', 'gm-fact');
      r.appendChild(el('span', '', k));
      r.appendChild(el('code', '', v));
      facts.appendChild(r);
    }
    env.appendChild(facts);

    // TOOLS
    const tl = (pages.tools = this.page('tools', 'TOOLS', t('gm.tools.help')));
    const list = el('div', 'gm-tools');
    for (const tool of d.tools.list) {
      const r = el('div', `gm-tool${tool.approval ? ' gated' : ''}`);
      r.appendChild(el('code', '', `${tool.approval ? '🔒 ' : ''}${tool.name}`));
      r.appendChild(el('span', '', tool.description));
      list.appendChild(r);
    }
    tl.appendChild(list);
    // the equipment listing the AI reads (its tools stay out of the list above until it looks them up)
    if (d.equipments) tl.appendChild(this.pre(d.equipments.text, t('gm.tools.equip', { w: d.equipments.tokens })));

    if (r) pages.rules = this.rulesPage(r);
    for (const p of PAGES) if (pages[p.id]) this.body.appendChild(pages[p.id]);
    const total = tokens.system + tokens.agents + tokens.env + tokens.tools + tokens.rules;
    this.foot.innerHTML = '';
    this.foot.appendChild(el('span', '', t('gm.foot.total', { n: fmtK(total) })));
    this.foot.appendChild(el('span', 'gm-keys', t('gm.foot.keys')));
  }

  page(id, title, help) {
    const sec = el('section', 'gm-page');
    sec.dataset.page = id;
    const p = PAGES.find((x) => x.id === id);
    sec.style.setProperty('--c', toVar(p.color));
    const h = el('div', 'gm-title');
    h.appendChild(el('b', '', title));
    if (help) h.appendChild(el('small', '', help));
    sec.appendChild(h);
    return sec;
  }

  // "確認": the review of the suggestions now (no turn waits). The waiting card shows when the answer takes a moment;
  // its stop button closes the request (the server stops the model)
  async checkSuggestions(btn, msgEl, redraw) {
    btn.disabled = true;
    msgEl.hidden = true;
    let job = null;
    try {
      job = await api('GET', `/api/sessions/${this.sessionId}/rules/backstage`);
    } catch {
      job = null;
    }
    const ac = new AbortController();
    let wait = null;
    const timer = setTimeout(() => {
      const box = el('div', 'rv-wait');
      const card = scanCard({ model: job && job.model, files: null, onStop: () => ac.abort() });
      box.appendChild(card.el);
      document.body.appendChild(box);
      wait = { box, card };
    }, 300);
    const say = (text) => {
      msgEl.textContent = text;
      msgEl.hidden = false;
    };
    try {
      const res = await api('POST', `/api/sessions/${this.sessionId}/rules/suggest`, {}, { signal: ac.signal });
      if (res.review) {
        this.rulesReview.open(res.review, { sessionId: this.sessionId, standalone: true, onDone: (r) => redraw(r.view || this.rules) });
      } else {
        const m = res.model && res.model.label;
        say(t(`rules.sg.r.${res.outcome}`, { model: m || '?', error: res.error || '', seq: (res.other && res.other.seq) || '?', title: (res.other && res.other.title) || '' }));
        if (res.outcome === 'none') redraw(await api('GET', `/api/sessions/${this.sessionId}/rules`));
      }
    } catch (err) {
      say(ac.signal.aborted ? t('rules.sg.r.stopped') : t('rules.ed.failed', { error: err.message }));
    } finally {
      clearTimeout(timer);
      if (wait) wait.box.remove();
      btn.disabled = false;
    }
  }

  // ── the rules and prohibitions of the work folder's repository (.crunch-code/) ──
  // r: GET /api/sessions/:id/rules. Every change goes to the server and the page is drawn again from its answer
  rulesPage(r) {
    const sec = this.page('rules', t('rules.gm.title'), t('rules.gm.help', { dir: r.dir }));
    sec.classList.add('gm-rules');
    const redraw = (next) => {
      this.rules = next;
      const fresh = this.rulesPage(next);
      sec.replaceWith(fresh);
    };
    const call = async (method, url, body, errEl) => {
      try {
        const res = await api(method, `/api/sessions/${this.sessionId}${url}`, body);
        redraw(res.items ? res : await api('GET', `/api/sessions/${this.sessionId}/rules`));
        return true;
      } catch (err) {
        if (errEl) {
          errEl.textContent = t('rules.ed.failed', { error: err.message });
          errEl.hidden = false;
        }
        return false;
      }
    };
    if (r.file.error) sec.appendChild(el('div', 'gm-rules-error', t('rules.gm.unreadable', { error: r.file.error })));

    // the suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js): where they stand, and "確認" (open the
    // review now: a review kept by "later" opens at once, otherwise the backstage model writes it)
    if (r.suggest) {
      const st = r.suggest.state;
      const sg = el('div', `gm-suggest st-${st}`);
      sg.appendChild(el('b', '', `📜 ${t('rules.sg.title')}`));
      const at = r.suggest.at ? new Date(r.suggest.at).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      sg.appendChild(el('span', 'gm-suggest-state', t(`rules.sg.${st}`, { at, n: r.suggest.count || 0 })));
      const msgEl = el('p', 'gm-suggest-msg');
      msgEl.hidden = true;
      if (st !== 'noFiles' && st !== 'unreadable' && this.rulesReview) {
        const b = el('button', 'chip', t('rules.sg.check'));
        b.addEventListener('click', () => this.checkSuggestions(b, msgEl, redraw));
        sg.appendChild(b);
      }
      sg.appendChild(msgEl);
      sec.appendChild(sg);
    }

    // RULES (rules.md)
    sec.appendChild(el('h4', 'gm-rules-h', t('rules.gm.rules')));
    sec.appendChild(el('small', 'gm-rules-sub', t('rules.gm.rulesHelp')));
    const rulesBox = el('div', 'gm-rules-box');
    const showRules = () => {
      rulesBox.innerHTML = '';
      if (r.rules.text.trim()) rulesBox.appendChild(this.pre(r.rules.text, t('rules.gm.rulesFile')));
      else rulesBox.appendChild(el('div', 'gm-empty', t('rules.gm.noRules')));
      const b = el('button', 'chip', t('rules.gm.editRules'));
      b.addEventListener('click', () => {
        rulesBox.innerHTML = '';
        const a = el('textarea', 'gm-rules-text');
        a.rows = 8;
        a.value = r.rules.text || `${t('rules.gm.rulesStart')}\n`;
        const err = el('p', 'gm-rules-err');
        err.hidden = true;
        const row = el('div', 'gm-acts');
        const save = el('button', 'chip', t('rules.ed.save'));
        save.addEventListener('click', () => call('PUT', '/rules', { text: a.value }, err));
        const cancel = el('button', 'chip', t('rules.ed.back'));
        cancel.addEventListener('click', showRules);
        row.append(save, cancel);
        rulesBox.append(a, err, row);
        a.focus();
      });
      const row = el('div', 'gm-acts');
      row.appendChild(b);
      rulesBox.appendChild(row);
    };
    showRules();
    sec.appendChild(rulesBox);

    // PROHIBITIONS
    sec.appendChild(el('h4', 'gm-rules-h', t('rules.gm.items')));
    sec.appendChild(el('small', 'gm-rules-sub', t('rules.gm.itemsHelp')));
    const list = el('div', 'gm-rules-list');
    const editor = (item, host, onDone) => {
      host.innerHTML = '';
      const form = el('div', 'gm-rules-form');
      const field = (label, node, help) => {
        const row = el('label', 'gm-rules-field');
        row.appendChild(el('span', '', label));
        row.appendChild(node);
        if (help) row.appendChild(el('small', '', help));
        form.appendChild(row);
        return node;
      };
      const area = (v, rows) => {
        const a = el('textarea');
        a.rows = rows;
        a.value = v;
        a.spellcheck = false;
        return a;
      };
      const text = field(t('rules.ed.text'), area(item ? item.text : '', 2));
      const commands = field(t('rules.ed.commands'), area(item ? (item.commands || []).join('\n') : '', 3), t('rules.ed.commandsHelp'));
      const paths = field(t('rules.ed.paths'), area(item ? (item.paths || []).join('\n') : '', 2), t('rules.ed.pathsHelp'));
      const examples = field(t('rules.ed.examples'), area(item ? (item.examples || []).join('\n') : '', 2), t('rules.ed.examplesHelp'));
      const checks = el('div', 'gm-rules-checks');
      const box = (label, on, title) => {
        const l = el('label');
        const c = el('input');
        c.type = 'checkbox';
        c.checked = !!on;
        l.append(c, el('span', '', label));
        if (title) l.title = title;
        checks.appendChild(l);
        return c;
      };
      const reads = box(t('rules.ed.reads'), item && item.reads);
      const skipGm = box(t('rules.ed.skipGm'), item && item.skipGameMaster, t('rules.ed.skipGmHelp'));
      const enabled = box(t('rules.ed.enabled'), !item || item.enabled !== false);
      form.appendChild(checks);
      const note = el('p', 'gm-rules-note');
      form.appendChild(note);
      const err = el('p', 'gm-rules-err');
      err.hidden = true;
      form.appendChild(err);
      const draft = () => ({ text: text.value.trim(), commands: lines(commands.value), paths: lines(paths.value), examples: lines(examples.value), reads: reads.checked, skipGameMaster: skipGm.checked, enabled: enabled.checked });
      let timer = null;
      const test = () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const d = draft();
          const parts = [];
          if (!d.commands.length && !d.paths.length) parts.push(t('rules.ed.instruction'));
          try {
            const res = await api('POST', `/api/sessions/${this.sessionId}/prohibitions/test`, { item: d });
            const alts = Object.values(res.sameAs || {}).flat();
            if (alts.length) parts.push(t('rules.ed.sameAs', { list: alts.slice(0, 6).join(' / ') }));
            if (d.examples.length) parts.push(d.examples.map((ex, i) => `${res.examples[i] ? '✓' : '✗'} ${ex}`).join('   '));
          } catch {
            /* the note stays as it is */
          }
          note.textContent = parts.join('\n');
        }, 250);
      };
      for (const n of [text, commands, paths, examples]) n.addEventListener('input', test);
      for (const n of [reads, skipGm, enabled]) n.addEventListener('change', test);
      test();
      const row = el('div', 'gm-acts');
      const save = el('button', 'chip', t('rules.ed.save'));
      save.addEventListener('click', () => (item ? call('PUT', `/prohibitions/${encodeURIComponent(item.id)}`, { item: draft() }, err) : call('POST', '/prohibitions', { item: draft() }, err)));
      const cancel = el('button', 'chip', t('rules.ed.back'));
      cancel.addEventListener('click', onDone);
      row.append(save, cancel);
      form.appendChild(row);
      host.appendChild(form);
      text.focus();
    };
    const addRow = el('div', 'gm-acts');
    const addBtn = el('button', 'chip', t('rules.gm.add'));
    const addHost = el('div');
    addBtn.addEventListener('click', () => editor(null, addHost, () => (addHost.innerHTML = '')));
    addRow.appendChild(addBtn);
    list.append(addRow, addHost);
    const card = (it) => {
      const c = el('div', `gm-rule${it.builtin ? ' builtin' : ''}${it.enabled === false ? ' off' : ''}`);
      const head = el('div', 'gm-rule-head');
      head.appendChild(el('span', `gm-rule-kind ${it.checked ? 'is-stop' : 'is-note'}`, it.checked ? t('rules.gm.stops') : t('rules.gm.note')));
      if (it.builtin) head.appendChild(el('span', 'gm-rule-lock', t('rules.gm.builtin')));
      if (it.enabled === false) head.appendChild(el('span', 'gm-rule-off', t('rules.gm.off')));
      if (it.reads) head.appendChild(el('span', 'gm-rule-reads', t('rules.gm.reads')));
      if (it.skipGameMaster) head.appendChild(el('span', 'gm-rule-skipgm', t('rules.gm.skipGm')));
      c.appendChild(head);
      c.appendChild(el('p', 'gm-rule-text', it.builtin ? t(`rules.builtin.${it.id.replace('builtin:', '')}`) : it.text));
      const shapes = el('div', 'gm-rule-shapes');
      for (const s of it.commands || []) shapes.appendChild(el('code', 'cmd', `$ ${s}`));
      for (const s of it.paths || []) shapes.appendChild(el('code', 'path', s));
      if (shapes.children.length) c.appendChild(shapes);
      if (it.examples && it.examples.length) {
        const ex = el('div', 'gm-rule-ex');
        it.examples.forEach((x, i) => ex.appendChild(el('span', it.examplesOk && it.examplesOk[i] ? 'ok' : 'no', `${it.examplesOk && it.examplesOk[i] ? '✓' : '✗'} ${x}`)));
        c.appendChild(ex);
      }
      const meta = [];
      if (it.source && it.source.file) meta.push(t('rules.hz.source', { source: `${it.source.file}${it.source.line ? `:${it.source.line}` : ''}` }));
      if (it.by === 'ai') meta.push(t('rules.gm.byAi'));
      if (it.by === 'suggested') meta.push(t('rules.gm.bySuggested'));
      if (it.id && !it.builtin) meta.push(it.id);
      if (meta.length) c.appendChild(el('small', 'gm-rule-meta', meta.join(' · ')));
      if (!it.builtin) {
        const host = el('div');
        const row = el('div', 'gm-acts');
        const err = el('p', 'gm-rules-err');
        err.hidden = true;
        const toggle = el('button', 'chip', it.enabled === false ? t('rules.gm.enable') : t('rules.ed.disable'));
        toggle.addEventListener('click', () => call('PUT', `/prohibitions/${encodeURIComponent(it.id)}`, { item: { enabled: it.enabled === false } }, err));
        const edit = el('button', 'chip', t('rules.gm.edit'));
        edit.addEventListener('click', () => {
          row.hidden = true;
          editor(it, host, () => {
            host.innerHTML = '';
            row.hidden = false;
          });
        });
        const del = el('button', 'chip', t('rules.ed.remove'));
        del.addEventListener('click', () => confirm(t('rules.ed.removeConfirm', { text: it.text })) && call('DELETE', `/prohibitions/${encodeURIComponent(it.id)}`, null, err));
        row.append(toggle, edit, del);
        c.append(row, err, host);
      } else c.appendChild(el('small', 'gm-rule-meta', t('rules.gm.builtinNote')));
      return c;
    };
    if (!r.items.length) list.appendChild(el('div', 'gm-empty', t('rules.gm.noItems')));
    for (const it of r.items) list.appendChild(card(it));
    for (const it of r.builtins) list.appendChild(card(it));
    sec.appendChild(list);

    // what the AI reads
    sec.appendChild(el('h4', 'gm-rules-h', t('rules.gm.ai')));
    sec.appendChild(this.pre(r.aiText, t('rules.gm.aiCaption')));

    // what can be stopped, per harness (this session's row marked)
    sec.appendChild(el('h4', 'gm-rules-h', t('rules.gm.cover')));
    sec.appendChild(el('small', 'gm-rules-sub', t('rules.gm.coverHelp')));
    const here = r.harness.id === 'claude-code' ? 'claude-code' : r.harness.id === 'codex' ? 'codex' : r.harness.id === 'grok' || r.harness.id === 'gemini' ? 'acp' : 'own';
    const table = el('div', 'gm-cover');
    for (const k of COVERAGE) {
      const row = el('div', `gm-cover-row${k === here ? ' here' : ''}`);
      row.appendChild(el('b', '', `${k === here ? '▶ ' : ''}${t(`rules.cover.${k}.name`)}`));
      row.appendChild(el('span', 'yes', t(`rules.cover.${k}.yes`)));
      row.appendChild(el('span', 'no', t(`rules.cover.${k}.no`)));
      table.appendChild(row);
    }
    sec.appendChild(table);
    return sec;
  }

  pre(text, caption) {
    const w = el('div', 'gm-pre');
    const bar = el('div', 'gm-pre-bar');
    bar.appendChild(el('span', '', caption || t('gm.pre.lines', { n: text.split('\n').length })));
    const copy = el('button', 'chip mini', t('gm.copy'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = t('gm.copied');
      } catch {
        copy.textContent = t('gm.copyFail');
      }
      setTimeout(() => (copy.textContent = t('gm.copy')), 1400);
    });
    bar.appendChild(copy);
    w.appendChild(bar);
    w.appendChild(el('pre', '', text));
    return w;
  }
}
