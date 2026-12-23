// Ephemeral /btw side-question card above the composer input.
// Keeps per-session state in memory only (survives session switches until closed; cleared on reload).
import { readSSE } from './api.js';
import { renderLogMarkdown } from './markdown.js';
import { t } from './i18n.js';

export function parseBtwCommand(text) {
  const m = /^\s*\/btw(?:[ \t]+|\r?\n|$)([\s\S]*)$/i.exec(String(text || ''));
  return m ? { question: m[1].trim() } : null;
}

export function canBtwSession(s) {
  return !!s && s.kind !== 'skill' && s.kind !== 'character' && s.kind !== 'review';
}

export function toolPolicyForSession(s) {
  if (!s || !s.modelHarness) return 'none';
  const ref = String(s.modelRef || '');
  if (ref.startsWith('claude-code/') || ref.startsWith('codex/')) return 'none';
  return 'deny-approval';
}

export class BtwPanel {
  constructor({ el, onLayout = () => {}, onFocusInput = () => {} }) {
    this.el = el;
    this.onLayout = onLayout;
    this.onFocusInput = onFocusInput;
    this.entries = new Map(); // sessionId -> entry
    this.currentSessionId = null;
    this._raf = 0;
    this._build();
    if (typeof ResizeObserver !== 'undefined' && this.el) {
      this._ro = new ResizeObserver(() => this.onLayout());
      this._ro.observe(this.el);
    }
  }

  _build() {
    if (!this.el) return;
    this.el.textContent = '';

    const head = document.createElement('div');
    head.className = 'btw-head';

    const badge = document.createElement('span');
    badge.className = 'btw-badge';
    badge.textContent = t('main.btw.badge');

    const q = document.createElement('span');
    q.className = 'btw-q';

    const model = document.createElement('span');
    model.className = 'btw-model';

    const acts = document.createElement('div');
    acts.className = 'btw-acts';

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'btw-btn btw-stop';
    stopBtn.textContent = t('main.btw.stop');
    stopBtn.title = t('main.btw.stopTitle');
    stopBtn.setAttribute('aria-label', t('main.btw.stopTitle'));
    stopBtn.hidden = true;
    stopBtn.addEventListener('click', () => this.stop());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btw-btn btw-close';
    closeBtn.textContent = '×';
    closeBtn.title = t('main.btw.closeTitle');
    closeBtn.setAttribute('aria-label', t('main.btw.close'));
    closeBtn.addEventListener('click', () => {
      this.close();
      this.onFocusInput();
    });

    acts.append(stopBtn, closeBtn);
    head.append(badge, q, model, acts);

    const body = document.createElement('div');
    body.className = 'btw-body md';

    const status = document.createElement('div');
    status.className = 'btw-status';
    status.hidden = true;

    const foot = document.createElement('div');
    foot.className = 'btw-foot';
    foot.textContent = t('main.btw.foot');

    this.el.append(head, body, status, foot);
    this._ui = { q, model, stopBtn, closeBtn, body, status, foot };
  }

  isOpen() {
    return !!(this.el && !this.el.hidden && this.currentSessionId && this.entries.has(this.currentSessionId));
  }

  showSession(sessionId) {
    this.currentSessionId = sessionId || null;
    this._renderNow();
  }

  stop(sessionId = this.currentSessionId) {
    if (!sessionId) return;
    const entry = this.entries.get(sessionId);
    if (!entry || entry.status !== 'running') return;
    entry.status = 'stopped';
    const ac = entry.ac;
    entry.ac = null;
    if (ac) {
      try {
        ac.abort();
      } catch {
        /* already aborted */
      }
    }
    if (sessionId === this.currentSessionId) this._renderNow();
  }

  close(sessionId = this.currentSessionId) {
    if (!sessionId) return;
    const entry = this.entries.get(sessionId);
    if (entry) {
      const ac = entry.ac;
      entry.ac = null;
      this.entries.delete(sessionId);
      if (ac) {
        try {
          ac.abort();
        } catch {
          /* already aborted */
        }
      }
    }
    if (sessionId === this.currentSessionId) this._renderNow();
  }

  async ask(sessionId, question, { modelLabel = '', toolPolicy = 'none' } = {}) {
    if (!sessionId || !question) return;
    const prev = this.entries.get(sessionId);
    if (prev && prev.ac) {
      try {
        prev.ac.abort();
      } catch {
        /* already aborted */
      }
    }
    const ac = new AbortController();
    const entry = {
      sessionId,
      id: null,
      question,
      modelLabel: modelLabel || '',
      toolPolicy: toolPolicy === 'deny-approval' ? 'deny-approval' : 'none',
      status: 'running',
      text: '',
      error: '',
      ac,
    };
    this.entries.set(sessionId, entry);
    this.currentSessionId = sessionId;
    this._renderNow();

    const isCurrent = () => this.entries.get(sessionId) === entry;
    let gotTerminal = false;
    try {
      await readSSE(`/api/sessions/${encodeURIComponent(sessionId)}/btw`, {
        method: 'POST',
        body: { question },
        signal: ac.signal,
        onEvent: (ev) => {
          if (!isCurrent() || !ev) return;
          if (ev.type === 'btw.start') {
            entry.id = ev.id || null;
            if (ev.model && ev.model.label) entry.modelLabel = ev.model.label;
            if (ev.toolPolicy === 'deny-approval' || ev.toolPolicy === 'none') entry.toolPolicy = ev.toolPolicy;
            if (sessionId === this.currentSessionId) this._renderNow();
          } else if (ev.type === 'text.delta' && ev.text) {
            entry.text += ev.text;
            if (sessionId === this.currentSessionId) this._scheduleRender();
          } else if (ev.type === 'btw.done') {
            gotTerminal = true;
            if (ev.text && !entry.text) entry.text = ev.text;
            entry.status = ev.aborted ? 'stopped' : 'done';
            entry.ac = null;
            if (sessionId === this.currentSessionId) this._renderNow();
          } else if (ev.type === 'btw.error') {
            gotTerminal = true;
            entry.status = 'error';
            entry.error = ev.error || '?';
            entry.ac = null;
            if (sessionId === this.currentSessionId) this._renderNow();
          }
        },
      });
      if (isCurrent() && entry.status === 'running') {
        entry.ac = null;
        if (ac.signal.aborted) {
          entry.status = 'stopped';
        } else if (!gotTerminal) {
          // Stream hit EOF without a terminal btw.done / btw.error event: keep partial text and surface error.
          entry.status = 'error';
          entry.error = t('main.btw.cutOff');
        } else {
          entry.status = 'done';
        }
        if (sessionId === this.currentSessionId) this._renderNow();
      }
    } catch (err) {
      if (!isCurrent()) return;
      entry.ac = null;
      if (ac.signal.aborted) {
        entry.status = 'stopped';
      } else {
        entry.status = 'error';
        entry.error = String((err && err.message) || err);
      }
      if (sessionId === this.currentSessionId) this._renderNow();
    }
  }

  _scheduleRender() {
    if (this._raf) return;
    if (typeof requestAnimationFrame !== 'function') {
      this._renderNow();
      return;
    }
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._renderNow();
    });
  }

  _renderNow() {
    if (this._raf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    if (!this.el || !this._ui) return;
    const entry = this.currentSessionId ? this.entries.get(this.currentSessionId) : null;
    if (!entry) {
      if (!this.el.hidden) {
        this.el.hidden = true;
        this.onLayout();
      }
      return;
    }
    const { q, model, stopBtn, body, status, foot } = this._ui;
    const oneLine = entry.question.replace(/\s+/g, ' ').trim();
    q.textContent = oneLine;
    q.title = entry.question;
    model.textContent = entry.modelLabel || '';
    model.hidden = !entry.modelLabel;
    stopBtn.hidden = entry.status !== 'running';
    foot.textContent = t(entry.toolPolicy === 'deny-approval' ? 'main.btw.footAcp' : 'main.btw.foot');

    const wasAtBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 28;
    if (entry.text) {
      body.hidden = false;
      renderLogMarkdown(body, entry.text);
    } else {
      body.textContent = '';
      body.hidden = true;
    }

    status.classList.toggle('err', entry.status === 'error');
    if (entry.status === 'running' && !entry.text) {
      status.textContent = t('main.btw.thinking');
      status.hidden = false;
    } else if (entry.status === 'stopped') {
      status.textContent = t('main.btw.stopped');
      status.hidden = false;
    } else if (entry.status === 'error') {
      status.textContent = t('main.btw.failed', { error: entry.error || '?' });
      status.hidden = false;
    } else {
      status.textContent = '';
      status.hidden = true;
    }

    this.el.classList.toggle('running', entry.status === 'running');
    this.el.classList.toggle('error', entry.status === 'error');
    this.el.hidden = false;
    if (wasAtBottom && !body.hidden) body.scrollTop = body.scrollHeight;
    this.onLayout();
  }
}
