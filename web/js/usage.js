// USAGE: each agent's plan usage, limits and balance on one screen, read through official sources only
// (server/usage.js). Every card is drawn at once and filled as its own read comes back, so a slow one
// (Claude Code's /usage takes a few seconds) never holds the others.

import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const pad = (n) => String(n).padStart(2, '0');
const fmtNum = (n) => (n == null ? '?' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }));
const fmtTok = (n) => (n == null ? '?' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

// "12/1 12:59" (the year only when it is not this year)
export function fmtWhen(ms) {
  const d = new Date(ms);
  const y = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}/` : '';
  return `${y}${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// "3時間12分" / "2日5時間" / "40分"
function fmtLeft(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return t('usage.left.m', { m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('usage.left.hm', { h, m: m % 60 });
  return t('usage.left.dh', { d: Math.floor(h / 24), h: h % 24 });
}

export function windowName(b) {
  let name;
  if (b.label === 'session') name = t('usage.win.session');
  else if (b.label === 'period') name = t('usage.win.period');
  else if (b.label === 'month') name = t('usage.win.month');
  else if (b.label === 'total') name = t('usage.win.total');
  else if (b.label === 'requests') name = t('usage.win.requests');
  else if (b.label === 'tokens') name = t('usage.win.tokens');
  else if (b.minutes === 300) name = t('usage.win.h5');
  else if (b.minutes === 10080) name = t('usage.win.d7');
  else if (b.minutes === 1440) name = t('usage.win.d1');
  else if (b.minutes) name = b.minutes % 60 ? t('usage.win.min', { n: b.minutes }) : t('usage.win.hours', { n: b.minutes / 60 });
  else name = b.label || t('usage.win.other');
  const scope = b.scope === 'free' ? t('usage.scope.free') : b.scope;
  return scope ? t('usage.win.scoped', { name, scope }) : name;
}

function amountText(a) {
  if (!a) return '';
  if (a.unit === 'USD') return t('usage.amount.usd', { left: fmtNum(a.left), of: fmtNum(a.of) });
  if (a.unit === 'credits') return t('usage.amount.credits', { left: fmtNum(a.left), of: fmtNum(a.of) });
  if (a.unit === 'requests') return t('usage.amount.requests', { left: fmtNum(a.left), of: fmtNum(a.of) });
  if (a.unit === 'tokens') return t('usage.amount.tokens', { left: fmtTok(a.left), of: fmtTok(a.of) });
  return `${fmtNum(a.left)} / ${fmtNum(a.of)}`;
}

function lineText(l) {
  switch (l.key) {
    case 'credits':
      return t('usage.line.credits', { value: fmtNum(l.value) });
    case 'creditsUnlimited':
      return t('usage.line.creditsUnlimited');
    case 'resetCredits':
      return l.until && Number.isFinite(l.until) ? t('usage.line.resetCredits', { n: l.n, until: fmtWhen(l.until) }) : t('usage.line.resetCreditsNoDate', { n: l.n });
    case 'reached':
      return t('usage.line.reached', { value: l.value });
    case 'purchasedUsd':
      return t('usage.line.purchasedUsd', { value: fmtNum(l.value) });
    case 'used7d':
      return [t('usage.line.used7d', { requests: fmtNum(l.requests) }), l.usd != null ? t('usage.line.used7dUsd', { usd: l.usd }) : '', l.input != null || l.output != null ? t('usage.line.used7dTok', { input: fmtTok(l.input), output: fmtTok(l.output) }) : ''].filter(Boolean).join(' · ');
    case 'balance':
      return t('usage.line.balance', { value: fmtNum(l.value), currency: l.currency, granted: fmtNum(l.granted), toppedUp: fmtNum(l.toppedUp) });
    case 'unavailable':
      return t('usage.line.unavailable');
    case 'spent':
      return t('usage.line.spent', { day: fmtNum(l.day), week: fmtNum(l.week), month: fmtNum(l.month) });
    case 'freeTier':
      return t('usage.line.freeTier');
    default:
      return '';
  }
}

export class UsagePanel {
  constructor(root, { sfx } = {}) {
    Object.assign(this, { root, sfx });
    root.innerHTML = `
      <div class="us-card" role="dialog" aria-label="USAGE" tabindex="-1">
        <div class="us-head"><b>◔ USAGE</b><span class="us-sub"></span><button class="chip us-update"></button><button class="chip icon us-close">✕</button></div>
        <div class="us-body"></div>
        <div class="us-foot"></div>
      </div>`;
    this.card = root.querySelector('.us-card');
    this.body = root.querySelector('.us-body');
    this.updateBtn = root.querySelector('.us-update');
    root.querySelector('.us-sub').textContent = t('usage.sub');
    root.querySelector('.us-foot').textContent = t('usage.foot');
    this.updateBtn.textContent = `⟳ ${t('usage.update')}`;
    this.updateBtn.title = t('usage.updateHelp');
    const close = root.querySelector('.us-close');
    close.setAttribute('aria-label', t('usage.close'));
    close.addEventListener('click', () => this.close());
    this.updateBtn.addEventListener('click', () => this.load(true));
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.close();
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
    this.cards = new Map(); // key → element
    this.timer = null;
    this.values = new Map(); // key → the last value read (the button's number)
    this.labels = new Map(); // key → the agent's name
  }

  // the USAGE button shows the fullest window of all agents: read 5 s after the page opens, then every 15
  // minutes while the page is on screen (the server keeps a value 60 s, so several pages read once). The RAID
  // uses the same values to put a model near its limit last (server/usage.js nearLimit).
  startBadge(btn) {
    this.btn = btn;
    this.pct = document.createElement('b');
    this.pct.className = 'usage-pct';
    this.pct.hidden = true;
    btn.append(this.pct);
    this.baseTitle = btn.title;
    setTimeout(() => this.refreshBadge(), 5000);
    setInterval(() => {
      if (document.visibilityState === 'visible') this.refreshBadge();
    }, 15 * 60 * 1000);
  }

  async refreshBadge(force = false) {
    if (this.badgeBusy) return;
    this.badgeBusy = true;
    try {
      const list = await api('GET', '/api/usage');
      await Promise.all(
        (list.items || []).map(async (it) => {
          this.labels.set(it.key, it.label);
          let v = force ? null : it.value;
          if (!v) v = await api('GET', `/api/usage/item?key=${encodeURIComponent(it.key)}${force ? '&force=1' : ''}`).catch(() => null);
          if (v) this.values.set(it.key, v);
        }),
      );
    } catch {
      /* the button keeps what it shows */
    } finally {
      this.badgeBusy = false;
    }
    this.paintBadge();
  }

  paintBadge() {
    if (!this.btn) return;
    let top = null;
    for (const [key, v] of this.values) {
      if (!v || v.state !== 'ok') continue;
      for (const b of v.bars || []) {
        if (b.scope === 'free') continue;
        const p = Number(b.usedPercent);
        if (Number.isFinite(p) && (!top || p > top.p)) top = { p, b, name: this.labels.get(key) || v.label || key, at: v.at };
      }
    }
    this.btn.classList.toggle('warm', !!top && top.p >= 70 && top.p < 90);
    this.btn.classList.toggle('hot', !!top && top.p >= 90);
    this.pct.hidden = !top;
    if (!top) {
      this.btn.title = this.baseTitle;
      return;
    }
    this.pct.textContent = `${Math.round(top.p)}%`;
    this.btn.title = t('usage.badge.title', { name: top.name, win: windowName(top.b), pct: Math.round(top.p * 10) / 10, time: fmtWhen(top.at || Date.now()) });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    this.root.hidden = false;
    this.card.focus({ preventScroll: true });
    if (this.sfx) this.sfx.tick();
    this.load(false);
    // the "N minutes left" texts follow the clock while the screen is open
    clearInterval(this.timer);
    this.timer = setInterval(() => this.retime(), 30000);
  }

  close() {
    this.root.hidden = true;
    clearInterval(this.timer);
  }

  async load(force) {
    this.updateBtn.disabled = true;
    let list;
    try {
      list = await api('GET', '/api/usage');
    } catch (err) {
      this.body.replaceChildren(el('div', 'us-error', t('usage.state.error', { error: err.message })));
      this.updateBtn.disabled = false;
      return;
    }
    const items = list.items || [];
    if (!items.length) {
      this.body.replaceChildren(el('div', 'us-empty', t('usage.empty')));
      this.updateBtn.disabled = false;
      return;
    }
    // a card per agent, in the list's order; one already shown keeps its place and content while it reads
    const keep = new Map();
    const frag = [];
    for (const it of items) {
      let c = this.cards.get(it.key);
      if (!c) c = this.draw(it, it.value);
      keep.set(it.key, c);
      frag.push(c);
    }
    this.cards = keep;
    this.body.replaceChildren(...frag);
    await Promise.all(
      items.map(async (it) => {
        if (it.value && !force) {
          this.fill(it.key, it, it.value);
          return;
        }
        this.cards.get(it.key).classList.add('reading');
        try {
          const v = await api('GET', `/api/usage/item?key=${encodeURIComponent(it.key)}${force ? '&force=1' : ''}`);
          this.fill(it.key, it, v);
        } catch (err) {
          this.fill(it.key, it, { state: 'error', error: err.message });
        }
      }),
    );
    this.updateBtn.disabled = false;
  }

  fill(key, it, v) {
    if (v) {
      this.values.set(key, v);
      this.labels.set(key, it.label);
      this.paintBadge();
    }
    const old = this.cards.get(key);
    if (!old || !this.isOpen) return;
    const fresh = this.draw(it, v);
    old.replaceWith(fresh);
    this.cards.set(key, fresh);
  }

  // one agent's card: name, plan, the bars, the lines, where the numbers came from
  draw(it, v) {
    const card = el('section', `us-agent ${it.kind === 'harness' ? 'hx' : 'api'}`);
    card.dataset.key = it.key;
    const head = el('div', 'us-agent-head');
    head.append(el('b', 'us-name', `${it.kind === 'harness' ? '⛓' : '⚡'} ${it.label}`));
    if (v && v.plan) head.append(el('span', 'us-plan', v.plan));
    head.append(el('span', 'us-spacer'));
    const when = el('small', 'us-when', v && v.at ? t('usage.readAt', { time: fmtWhen(v.at) }) : t('usage.reading'));
    head.append(when);
    card.append(head);
    if (!v) {
      card.classList.add('reading');
      card.append(el('div', 'us-scan'));
      return card;
    }
    const note = (text, cls = 'us-note') => card.append(el('div', cls, text));
    switch (v.state) {
      case 'notLoggedIn':
        note(t('usage.state.notLoggedIn'));
        break;
      case 'notInstalled':
        note(t('usage.state.notInstalled'));
        break;
      case 'old':
        note(t('usage.state.old', { version: v.version, min: v.min }));
        break;
      case 'local':
        note(t('usage.state.local'));
        break;
      case 'none':
        note(t(it.kind === 'harness' ? 'usage.state.noneHarness' : 'usage.state.noneApi'));
        break;
      case 'error':
        note(t('usage.state.error', { error: v.error || '?' }), 'us-note err');
        break;
      default:
        break;
    }
    if (v.state === 'ok') {
      if (v.blocked) note(t('usage.blocked'), 'us-note err');
      for (const b of v.bars || []) card.append(this.bar(b));
      if (!(v.bars || []).length && !(v.lines || []).length && !v.detail) note(t('usage.state.noNumbers'));
      const lines = (v.lines || []).map(lineText).filter(Boolean);
      if (lines.length) {
        const ul = el('ul', 'us-lines');
        for (const s of lines) ul.append(el('li', null, s));
        card.append(ul);
      }
      if (v.seenAt) note(t('usage.seenAt', { time: fmtWhen(v.seenAt) }), 'us-note dim');
      if (v.detail) {
        const d = el('details', 'us-detail');
        d.append(el('summary', null, t('usage.detail', { name: it.label })), el('pre', null, v.detail));
        card.append(d);
      }
      if (v.source) card.append(el('div', 'us-source', t('usage.source', { source: v.source })));
    }
    return card;
  }

  bar(b) {
    const used = Math.max(0, Number(b.usedPercent) || 0);
    const row = el('div', `us-bar${used >= 90 ? ' hot' : used >= 70 ? ' warm' : ''}`);
    const top = el('div', 'us-bar-top');
    top.append(el('span', 'us-win', windowName(b)), el('b', 'us-pct', t('usage.used', { pct: Math.round(used * 10) / 10 })));
    const track = el('div', 'us-track');
    const fill = el('i');
    fill.style.width = `${Math.min(100, used)}%`;
    track.append(fill);
    row.append(top, track);
    const sub = [];
    const amt = amountText(b.amount);
    if (amt) sub.push(amt);
    if (b.resetsAt) {
      const s = el('span', 'us-reset');
      s.dataset.at = String(b.resetsAt);
      s.textContent = this.resetText(b.resetsAt);
      row.append(Object.assign(el('div', 'us-bar-sub'), { textContent: sub.join(' · ') }));
      row.lastChild.append(sub.length ? ' · ' : '', s);
    } else {
      if (b.resetsText) sub.push(t('usage.resetsRaw', { text: b.resetsText }));
      if (sub.length) row.append(el('div', 'us-bar-sub', sub.join(' · ')));
    }
    return row;
  }

  resetText(at) {
    const left = at - Date.now();
    return left > 0 ? t('usage.resets', { when: fmtWhen(at), left: fmtLeft(left) }) : t('usage.resetsPast', { when: fmtWhen(at) });
  }

  retime() {
    if (!this.isOpen) return;
    for (const s of this.body.querySelectorAll('.us-reset[data-at]')) s.textContent = this.resetText(Number(s.dataset.at));
  }
}
