// GRIMOIRE: everything the model reads in this session besides the conversation — the system
// prompt, the tool list, the AGENTS.md instructions and the environment note. The strip on top
// mirrors the wall the prefill drill breaks through (same colours, same order); click a brick
// to jump to its page.

import { toVar } from './theme.js';
import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const fmtBytes = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`);
const folderOf = (p) => String(p || '').split(/[\\/]/).slice(-2, -1)[0] || '';

// the prefill wall order: SYSTEM, TOOLS, (history), CONTEXT = AGENTS.md + ENV
const PAGES = [
  { id: 'system', label: 'SYSTEM', color: 'var(--grape)' },
  { id: 'tools', label: 'TOOLS', color: 'var(--cyan)' },
  { id: 'agents', label: 'AGENTS.md', color: 'var(--lemon)' },
  { id: 'env', label: 'ENV', color: 'color-mix(in srgb, var(--lemon) 55%, var(--orange))' },
];

export class Grimoire {
  constructor(root, { onEditGlobal, sfx }) {
    Object.assign(this, { root, onEditGlobal, sfx });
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
    try {
      d = await api('GET', `/api/sessions/${session.id}/context`);
    } catch (err) {
      this.body.innerHTML = '';
      this.body.appendChild(el('div', 'gm-error', t('gm.error', { msg: err.message })));
      return;
    }
    if (this.root.hidden) return;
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
    this.foot.innerHTML = '';
    this.foot.appendChild(el('span', '', t('gm.hx.foot', { harness: h.label })));
    this.foot.appendChild(el('span', 'gm-keys', t('gm.foot.keys')));
  }

  render(d) {
    if (d.harness) return this.renderHarness(d);
    const ins = d.instructions;
    const used = ins.files.filter((f) => !f.omitted);
    const tokens = { system: d.system.tokens, agents: ins.tokens, env: d.runtime.tokens, tools: d.tools.tokens };
    const status = {
      system: { text: t('gm.st.system'), cls: 'ok' },
      agents: !used.length && !ins.pending ? { text: t('gm.st.none'), cls: 'none' } : ins.pending ? { text: t('gm.st.pending'), cls: 'pending' } : { text: t('gm.st.sent'), cls: 'ok' },
      env: d.runtime.pending ? { text: t('gm.st.pending'), cls: 'pending' } : { text: t('gm.st.sent'), cls: 'ok' },
      tools: { text: t('gm.st.tools', { n: d.tools.list.length }), cls: 'ok' },
    };

    // the wall strip
    this.wall.innerHTML = '';
    for (const p of PAGES) {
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

    for (const p of PAGES) this.body.appendChild(pages[p.id]);
    const total = tokens.system + tokens.agents + tokens.env + tokens.tools;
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
