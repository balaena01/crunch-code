// Conversation log bookmarks:
//   - Toggle SVG button on the bottom-right of every finished .msg.ai turn (normal & GameMaster sessions)
//   - Header button + count badge sync (#btn-bookmarks / #bookmarks-count)
//   - Wide two-column modal (single-column list/detail toggle on mobile) for search, viewing,
//     inline title editing, Markdown Q&A copy, jumping to the source session/turn, and deletion.
import { api } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { renderLogMarkdown } from './markdown.js';

const pad2 = (n) => String(n).padStart(2, '0');
const fmtDate = (ms) => {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const norm = (s) => String(s || '').normalize('NFKC').toLowerCase();

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    ta.remove();
  }
}

export class BookmarksUi {
  constructor({ modal, btn, countEl, transcript, hub, focused, openSession, sfx, toast, colors, replay = false }) {
    this.modal = modal;
    this.btn = btn;
    this.countEl = countEl;
    this.transcript = transcript;
    this.hub = hub;
    this.focused = focused;
    this.openSession = openSession;
    this.sfx = sfx;
    this.toast = toast;
    this.colors = colors || {};
    this.replay = replay;

    this.items = [];
    this.byKey = new Map();
    this.mutSeq = 0;
    this.pendingMutations = 0;
    this.mutChain = Promise.resolve();
    this.isOpen = false;
    this.selectedId = null;
    this.query = '';
    this.scope = 'all'; // 'all' | 'session'
    this.editingId = null;
    this.mobileView = 'list'; // 'list' | 'detail'
    this.copyTimer = 0;
    this.built = false;

    if (this.btn) {
      const slot = this.btn.querySelector('.log-bm-ic');
      if (slot) slot.innerHTML = ic('bookmark');
      if (this.replay) this.btn.hidden = true;
      else this.btn.addEventListener('click', () => {
        if (this.sfx && this.sfx.init) this.sfx.init();
        this.open();
      });
    }
    if (this.transcript) {
      this.transcript.onTurnFinish = (view) => this.attachTurn(view.root);
    }
    if (this.modal) {
      this.modal.addEventListener('click', (e) => {
        if (e.target === this.modal) this.close();
      });
    }
  }

  keyOf(sessionId, turnId) {
    return `${sessionId}\0${turnId}`;
  }

  setItems(list) {
    this.items = Array.isArray(list) ? list.slice() : [];
    this.byKey.clear();
    for (const it of this.items) {
      if (it && it.sessionId && it.turnId) this.byKey.set(this.keyOf(it.sessionId, it.turnId), it);
    }
    this.paintHeaderBadge();
    this.syncTurnButtons();
    if (this.isOpen) this.render();
  }

  paintHeaderBadge() {
    const n = this.items.length;
    if (this.countEl) {
      this.countEl.textContent = String(n);
      this.countEl.hidden = n === 0;
    }
    if (this.btn) this.btn.classList.toggle('has-items', n > 0);
  }

  async load() {
    if (this.replay) return;
    const seq = this.mutSeq;
    try {
      const d = await api('GET', '/api/bookmarks');
      if (this.pendingMutations > 0 || this.mutSeq !== seq) return;
      this.setItems(Array.isArray(d && d.items) ? d.items : []);
    } catch {
      /* keep current in-memory list */
    }
  }

  enqueueMutation(fn) {
    this.mutSeq++;
    this.pendingMutations++;
    const run = async () => {
      try {
        return await fn();
      } finally {
        this.mutSeq++;
        this.pendingMutations = Math.max(0, this.pendingMutations - 1);
      }
    };
    const next = this.mutChain.then(run, run);
    this.mutChain = next.catch(() => {});
    return next;
  }

  // ── Per-turn SVG toggle button on every finished .msg.ai ──────────────────
  extractTurn(root) {
    const sessionId = (root && root.dataset && root.dataset.session) || (this.transcript && this.transcript.sid) || (this.focused && this.focused()) || '';
    const turnId = (root && root.dataset && root.dataset.turn) || '';
    let prompt = '';
    let prev = root ? root.previousElementSibling : null;
    while (prev && !prev.classList.contains('msg')) prev = prev.previousElementSibling;
    if (prev && prev.classList.contains('user')) {
      const body = prev.querySelector('.msg-body');
      prompt = body && !body.hidden ? (body.textContent || '') : '';
      if (!prompt.trim()) {
        const tags = [...prev.querySelectorAll('.todo-tag span')].map((n) => n.textContent || '').filter(Boolean);
        if (tags.length) prompt = tags.join('\n');
      }
    }
    const blocks = root ? root.querySelector(':scope > .blocks') : null;
    let mds = blocks ? [...blocks.querySelectorAll(':scope > .md.final')] : [];
    if (!mds.length && blocks) mds = [...blocks.querySelectorAll(':scope > .md')];
    const answer = mds
      .map((m) => (typeof m.src === 'string' ? m.src : (m.textContent || '')))
      .filter((s) => s.trim())
      .join('\n\n');
    const s = sessionId && this.hub ? this.hub.get(sessionId) : null;
    const modelEl = root ? root.querySelector(':scope > .msg-head .model') : null;
    return {
      sessionId,
      turnId,
      sessionTitle: (s && s.title) || '',
      sessionKind: (s && s.kind) || '',
      folder: (s && s.folder) || '',
      model: (modelEl && modelEl.textContent.trim()) || (s && s.modelLabel) || '',
      prompt,
      answer,
    };
  }

  attachTurn(root) {
    if (this.replay || !root || !root.dataset || !root.dataset.turn) return;
    const sid = root.dataset.session || (this.transcript && this.transcript.sid) || (this.focused && this.focused()) || '';
    if (!sid) return;
    root.dataset.session = sid;
    let bar = root.querySelector(':scope > .msg-bm-bar');
    let btn = bar ? bar.querySelector('.msg-bm-btn') : null;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'msg-bm-bar';
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'msg-bm-btn';
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = `<i class="msg-bm-ic" aria-hidden="true">${ic('bookmark')}</i><span class="msg-bm-label"></span>`;
      btn.addEventListener('click', () => this.toggleTurn(root, btn));
      bar.appendChild(btn);
      root.appendChild(bar);
    }
    this.paintTurnBtn(root, btn);
  }

  paintTurnBtn(root, btn) {
    if (!root || !btn || btn.dataset.busy === '1') return;
    const sid = (root.dataset && root.dataset.session) || (this.transcript && this.transcript.sid) || (this.focused && this.focused()) || '';
    const tid = root.dataset.turn || '';
    const saved = !!(sid && tid && this.byKey.has(this.keyOf(sid, tid)));
    btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
    const lbl = btn.querySelector('.msg-bm-label');
    if (lbl) lbl.textContent = t(saved ? 'bm.btn.saved' : 'bm.btn.save');
    const tip = t(saved ? 'bm.btn.removeTitle' : 'bm.btn.saveTitle');
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
  }

  syncTurnButtons() {
    if (!this.transcript || !this.transcript.root) return;
    for (const root of this.transcript.root.querySelectorAll('.msg.ai[data-turn]')) {
      this.attachTurn(root);
    }
  }

  async toggleTurn(root, btn) {
    if (!btn || btn.dataset.busy === '1') return;
    const snap = this.extractTurn(root);
    if (!snap.sessionId || !snap.turnId) return;
    btn.dataset.busy = '1';
    btn.disabled = true;
    try {
      await this.enqueueMutation(async () => {
        const turnId = (root && root.dataset && root.dataset.session === snap.sessionId && root.dataset.turn) || snap.turnId;
        const payload = turnId === snap.turnId ? snap : { ...snap, turnId };
        const existing = this.byKey.get(this.keyOf(snap.sessionId, turnId));
        if (existing) {
          const res = await api('DELETE', `/api/bookmarks/${encodeURIComponent(existing.id)}`);
          this.setItems(Array.isArray(res && res.items) ? res.items : this.items.filter((x) => x.id !== existing.id));
          if (this.sfx && this.sfx.tick) this.sfx.tick();
        } else {
          const res = await api('POST', '/api/bookmarks', payload);
          if (res && res.item && res.item.turnId && root && root.dataset && root.dataset.session === snap.sessionId && root.dataset.turn !== res.item.turnId) {
            root.dataset.turn = res.item.turnId;
          }
          this.setItems(Array.isArray(res && res.items) ? res.items : (res && res.item ? [res.item, ...this.items] : this.items));
          if (this.sfx && this.sfx.tick) this.sfx.tick();
        }
      });
    } catch (err) {
      if (this.toast) this.toast(t('bm.err.save', { error: err.message }), this.colors.red);
    } finally {
      delete btn.dataset.busy;
      btn.disabled = false;
      if (root && btn && root.isConnected && btn.isConnected) this.paintTurnBtn(root, btn);
    }
  }

  // ── Wide Bookmarks Modal ──────────────────────────────────────────────────
  buildModal() {
    if (this.built || !this.modal) return;
    this.built = true;
    this.modal.innerHTML = `
      <div class="modal-card bm-card" role="dialog" aria-modal="true" aria-labelledby="bm-modal-title">
        <div class="modal-head bm-head">
          <div class="bm-head-left">
            <i class="bm-head-ic" aria-hidden="true">${ic('bookmark')}</i>
            <b id="bm-modal-title"></b>
            <span class="bm-total" id="bm-total"></span>
          </div>
          <button type="button" class="chip icon bm-close" id="bm-close"></button>
        </div>
        <div class="bm-body" data-view="list">
          <div class="bm-list-pane">
            <div class="bm-search-row">
              <i class="bm-search-ic" aria-hidden="true">${ic('search')}</i>
              <input type="search" class="bm-search" id="bm-search" spellcheck="false" autocomplete="off">
            </div>
            <div class="bm-filters" role="group">
              <button type="button" class="bm-filter" data-scope="all" aria-pressed="true"></button>
              <button type="button" class="bm-filter" data-scope="session" aria-pressed="false"></button>
            </div>
            <div class="bm-list" id="bm-list" role="listbox"></div>
          </div>
          <div class="bm-detail-pane" id="bm-detail"></div>
        </div>
      </div>
    `;
    this.titleEl = this.modal.querySelector('#bm-modal-title');
    this.totalEl = this.modal.querySelector('#bm-total');
    this.closeBtn = this.modal.querySelector('#bm-close');
    this.bodyEl = this.modal.querySelector('.bm-body');
    this.searchEl = this.modal.querySelector('#bm-search');
    this.filtersEl = this.modal.querySelector('.bm-filters');
    this.filterAllBtn = this.modal.querySelector('.bm-filter[data-scope="all"]');
    this.filterSessionBtn = this.modal.querySelector('.bm-filter[data-scope="session"]');
    this.listEl = this.modal.querySelector('#bm-list');
    this.detailEl = this.modal.querySelector('#bm-detail');

    this.titleEl.textContent = t('bm.modal.title');
    this.closeBtn.innerHTML = ic('cross');
    this.closeBtn.title = t('html.close.aria');
    this.closeBtn.setAttribute('aria-label', t('html.close.aria'));
    this.closeBtn.addEventListener('click', () => this.close());

    this.searchEl.placeholder = t('bm.search.placeholder');
    this.searchEl.setAttribute('aria-label', t('bm.search.placeholder'));
    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value;
      this.render();
    });

    this.filtersEl.setAttribute('aria-label', t('bm.filter.aria'));
    for (const b of [this.filterAllBtn, this.filterSessionBtn]) {
      b.addEventListener('click', () => {
        const next = b.dataset.scope;
        if (this.scope === next) return;
        this.scope = next;
        this.mobileView = 'list';
        this.editingId = null;
        this.render();
      });
    }
  }

  async open() {
    if (this.replay || !this.modal) return;
    this.buildModal();
    this.isOpen = true;
    this.editingId = null;
    this.mobileView = 'list';
    this.modal.hidden = false;
    this.render();
    if (this.searchEl && !window.matchMedia('(pointer: coarse)').matches) {
      this.searchEl.focus({ preventScroll: true });
    }
    await this.load();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.editingId = null;
    clearTimeout(this.copyTimer);
    if (this.modal) this.modal.hidden = true;
  }

  filtered() {
    const curSid = this.focused ? this.focused() : '';
    const q = norm(this.query).trim();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    return this.items.filter((it) => {
      if (this.scope === 'session' && it.sessionId !== curSid) return false;
      if (!terms.length) return true;
      const hay = norm(`${it.title}\n${it.prompt}\n${it.answer}\n${it.sessionTitle}\n${it.model}`);
      return terms.every((term) => hay.includes(term));
    });
  }

  render() {
    if (!this.built) return;
    const curSid = this.focused ? this.focused() : '';
    const sessionCount = curSid ? this.items.filter((x) => x.sessionId === curSid).length : 0;
    this.totalEl.textContent = t('bm.count', { n: this.items.length });

    this.filterAllBtn.textContent = `${t('bm.filter.all')} (${this.items.length})`;
    this.filterAllBtn.setAttribute('aria-pressed', this.scope === 'all' ? 'true' : 'false');
    this.filterSessionBtn.textContent = `${t('bm.filter.session')} (${sessionCount})`;
    this.filterSessionBtn.setAttribute('aria-pressed', this.scope === 'session' ? 'true' : 'false');
    this.filterSessionBtn.disabled = !curSid;

    const list = this.filtered();
    if (!list.some((x) => x.id === this.selectedId)) {
      this.selectedId = list.length ? list[0].id : null;
      if (!this.selectedId) this.mobileView = 'list';
    }
    this.bodyEl.dataset.view = this.mobileView;

    this.renderList(list);
    const active = list.find((x) => x.id === this.selectedId) || null;
    this.renderDetail(active);
  }

  renderList(list) {
    this.listEl.textContent = '';
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'bm-empty';
      const key = !this.items.length
        ? 'bm.empty.none'
        : this.query.trim()
          ? 'bm.empty.search'
          : 'bm.empty.session';
      empty.textContent = t(key);
      this.listEl.appendChild(empty);
      return;
    }
    for (const it of list) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'bm-item';
      row.setAttribute('role', 'option');
      const selected = it.id === this.selectedId;
      row.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) row.classList.add('active');

      const title = document.createElement('div');
      title.className = 'bm-item-title';
      title.textContent = it.title || t('bm.untitled');

      const meta = document.createElement('div');
      meta.className = 'bm-item-meta';
      const ses = document.createElement('span');
      ses.className = 'bm-item-ses';
      ses.textContent = it.sessionTitle || (it.sessionKind === 'gm' ? 'GameMaster' : t('bm.unknownSession'));
      const time = document.createElement('time');
      time.className = 'bm-item-time';
      time.textContent = fmtDate(it.createdAt);
      meta.append(ses, time);

      row.append(title, meta);
      row.addEventListener('click', () => {
        this.selectedId = it.id;
        this.editingId = null;
        this.mobileView = 'detail';
        this.render();
      });
      this.listEl.appendChild(row);
    }
  }

  renderDetail(item) {
    this.detailEl.textContent = '';
    if (!item) {
      const empty = document.createElement('div');
      empty.className = 'bm-detail-empty';
      empty.textContent = t(this.items.length ? 'bm.detail.pick' : 'bm.detail.hint');
      this.detailEl.appendChild(empty);
      return;
    }

    const top = document.createElement('div');
    top.className = 'bm-detail-top';

    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'bm-back';
    back.innerHTML = `<i aria-hidden="true">${ic('back')}</i><span></span>`;
    back.querySelector('span').textContent = t('bm.back');
    back.addEventListener('click', () => {
      this.mobileView = 'list';
      this.editingId = null;
      this.bodyEl.dataset.view = 'list';
    });
    top.appendChild(back);

    // Title row (view or inline edit)
    const head = document.createElement('div');
    head.className = 'bm-detail-head';
    if (this.editingId === item.id) {
      const form = document.createElement('form');
      form.className = 'bm-title-form';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'bm-title-input';
      input.maxLength = 120;
      input.value = item.title || '';
      input.setAttribute('aria-label', t('bm.edit.placeholder'));
      input.placeholder = t('bm.edit.placeholder');

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'bm-act primary';
      saveBtn.innerHTML = `<i aria-hidden="true">${ic('check')}</i><span></span>`;
      saveBtn.querySelector('span').textContent = t('bm.edit.save');

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'bm-act';
      cancelBtn.innerHTML = `<i aria-hidden="true">${ic('cross')}</i><span></span>`;
      cancelBtn.querySelector('span').textContent = t('bm.edit.cancel');
      cancelBtn.addEventListener('click', () => {
        this.editingId = null;
        this.renderDetail(item);
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.editingId = null;
          this.renderDetail(item);
        }
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const next = input.value.replace(/\s+/g, ' ').trim();
        if (!next) {
          input.focus();
          return;
        }
        saveBtn.disabled = true;
        try {
          await this.enqueueMutation(async () => {
            const res = await api('PATCH', `/api/bookmarks/${encodeURIComponent(item.id)}`, { title: next });
            this.editingId = null;
            this.setItems(Array.isArray(res && res.items) ? res.items : this.items);
            if (this.sfx && this.sfx.tick) this.sfx.tick();
          });
        } catch (err) {
          saveBtn.disabled = false;
          if (this.toast) this.toast(t('bm.err.rename', { error: err.message }), this.colors.red);
        }
      });

      form.append(input, saveBtn, cancelBtn);
      head.appendChild(form);
      requestAnimationFrame(() => {
        if (input.isConnected) {
          input.focus();
          input.select();
        }
      });
    } else {
      const h = document.createElement('h3');
      h.className = 'bm-detail-title';
      h.textContent = item.title || t('bm.untitled');

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'bm-icon-btn';
      editBtn.innerHTML = ic('pencil');
      editBtn.title = t('bm.edit.title');
      editBtn.setAttribute('aria-label', t('bm.edit.title'));
      editBtn.addEventListener('click', () => {
        this.editingId = item.id;
        this.renderDetail(item);
      });

      head.append(h, editBtn);
    }
    top.appendChild(head);

    // Meta row (session, model, timestamp)
    const meta = document.createElement('div');
    meta.className = 'bm-meta';
    const liveSession = this.hub ? this.hub.get(item.sessionId) : null;
    const sesName = item.sessionTitle || (item.sessionKind === 'gm' ? 'GameMaster' : t('bm.unknownSession'));
    const sesChip = document.createElement('span');
    sesChip.className = 'bm-meta-chip';
    sesChip.textContent = sesName;
    meta.appendChild(sesChip);
    if (!liveSession) {
      const gone = document.createElement('span');
      gone.className = 'bm-meta-chip deleted';
      gone.textContent = t('bm.sessionDeletedBadge');
      meta.appendChild(gone);
    }
    if (item.model) {
      const mod = document.createElement('span');
      mod.className = 'bm-meta-chip';
      mod.textContent = item.model;
      meta.appendChild(mod);
    }
    const ts = document.createElement('time');
    ts.className = 'bm-meta-time';
    ts.textContent = fmtDate(item.createdAt);
    meta.appendChild(ts);
    top.appendChild(meta);

    // Action bar (all SVG icons, no emoji)
    const acts = document.createElement('div');
    acts.className = 'bm-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'bm-act';
    copyBtn.innerHTML = `<i aria-hidden="true">${ic('file')}</i><span></span>`;
    copyBtn.querySelector('span').textContent = t('bm.copy');
    copyBtn.addEventListener('click', async () => {
      const md = `# ${item.title || t('bm.untitled')}\n\n## YOU\n\n${item.prompt || ''}\n\n## AGENT\n\n${item.answer || ''}\n`;
      try {
        await copyText(md);
        if (this.sfx && this.sfx.tick) this.sfx.tick();
        copyBtn.classList.add('ok');
        copyBtn.querySelector('i').innerHTML = ic('check');
        copyBtn.querySelector('span').textContent = t('bm.copied');
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => {
          if (!copyBtn.isConnected) return;
          copyBtn.classList.remove('ok');
          copyBtn.querySelector('i').innerHTML = ic('file');
          copyBtn.querySelector('span').textContent = t('bm.copy');
        }, 1600);
      } catch {
        if (this.toast) this.toast(t('bm.err.copy'), this.colors.red);
      }
    });

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'bm-act';
    openBtn.innerHTML = `<i aria-hidden="true">${ic('play')}</i><span></span>`;
    openBtn.querySelector('span').textContent = t('bm.openSession');
    if (!liveSession) {
      openBtn.disabled = true;
      openBtn.title = t('bm.sessionDeleted');
      openBtn.setAttribute('aria-label', t('bm.sessionDeleted'));
    } else {
      openBtn.title = t('bm.openSessionTitle');
      openBtn.addEventListener('click', () => {
        this.close();
        if (this.openSession) this.openSession(item.sessionId, item.turnId);
      });
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'bm-act danger';
    delBtn.innerHTML = `<i aria-hidden="true">${ic('trash')}</i><span></span>`;
    delBtn.querySelector('span').textContent = t('bm.delete');
    delBtn.addEventListener('click', async () => {
      delBtn.disabled = true;
      const before = this.filtered();
      const idx = before.findIndex((x) => x.id === item.id);
      const nextItem = before[idx + 1] || before[idx - 1] || null;
      try {
        await this.enqueueMutation(async () => {
          const res = await api('DELETE', `/api/bookmarks/${encodeURIComponent(item.id)}`);
          this.selectedId = nextItem ? nextItem.id : null;
          if (!this.selectedId) this.mobileView = 'list';
          this.setItems(Array.isArray(res && res.items) ? res.items : this.items.filter((x) => x.id !== item.id));
          if (this.sfx && this.sfx.tick) this.sfx.tick();
          if (this.toast) this.toast(t('bm.deleted'), this.colors.cyan);
        });
      } catch (err) {
        delBtn.disabled = false;
        if (this.toast) this.toast(t('bm.err.delete', { error: err.message }), this.colors.red);
      }
    });

    acts.append(copyBtn, openBtn, delBtn);
    top.appendChild(acts);
    this.detailEl.appendChild(top);

    // Scrollable Q&A body
    const content = document.createElement('div');
    content.className = 'bm-content';

    const youSec = document.createElement('section');
    youSec.className = 'bm-sec bm-you';
    const youLab = document.createElement('div');
    youLab.className = 'bm-sec-label';
    youLab.textContent = 'YOU';
    const promptEl = document.createElement('div');
    promptEl.className = 'bm-prompt';
    promptEl.textContent = item.prompt || t('bm.emptyPrompt');
    if (!item.prompt) promptEl.classList.add('dim');
    youSec.append(youLab, promptEl);

    const agentSec = document.createElement('section');
    agentSec.className = 'bm-sec bm-agent';
    const agentLab = document.createElement('div');
    agentLab.className = 'bm-sec-label';
    agentLab.textContent = 'AGENT';
    const ansEl = document.createElement('div');
    ansEl.className = 'md bm-answer';
    if (item.answer && item.answer.trim()) {
      renderLogMarkdown(ansEl, item.answer);
    } else {
      ansEl.textContent = t('bm.emptyAnswer');
      ansEl.classList.add('dim');
    }
    agentSec.append(agentLab, ansEl);

    content.append(youSec, agentSec);
    this.detailEl.appendChild(content);
  }
}
