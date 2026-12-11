// GameMaster temporary Audit / Review session lock bar (kind: 'review', Part B UI).
// Mirrors studio.js's composer locking pattern (html.review-mode + input.readOnly) while rendering
// a dedicated READ ONLY status bar with Round counter, closed verdict/summary, and emergency STOP.
import { t } from './i18n.js';
import { ic } from './icons.js';

const VALID_VERDICTS = new Set(['lgtm', 'fixed', 'aborted']);

export function reviewVerdictKey(verdict) {
  const v = String(verdict || '').toLowerCase();
  return VALID_VERDICTS.has(v) ? v : 'done';
}

export function reviewVerdictLabel(verdict) {
  return t(`ses.review.verdict.${reviewVerdictKey(verdict)}`);
}

export function reviewVerdictShort(verdict) {
  return t(`ses.review.verdictShort.${reviewVerdictKey(verdict)}`);
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

export class ReviewLockBar {
  constructor({ input, onStop = null } = {}) {
    this.input = input || null;
    this.placeholder = input ? input.placeholder : '';
    this.onStop = onStop;
    this.meta = null;
    this.stoppingId = null;

    this.el = el('div', 'rv-lockbar');
    this.el.hidden = true;
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', t('ses.review.lock.aria'));

    if (input && input.parentNode) {
      input.parentNode.insertBefore(this.el, input);
    }
  }

  get active() {
    return !!(this.meta && this.meta.kind === 'review');
  }

  sync(meta) {
    const was = this.meta;
    const isReview = !!(meta && meta.kind === 'review');
    this.meta = isReview ? meta : null;

    if (!isReview) {
      if (was) this.leave();
      return;
    }

    const running = meta.state === 'working' || meta.state === 'blocked';
    if (!running && this.stoppingId === meta.id) this.stoppingId = null;

    document.documentElement.classList.add('review-mode');
    if (this.input) {
      this.input.readOnly = true;
      this.input.placeholder = t('ses.review.composer.locked');
      this.input.setAttribute('aria-disabled', 'true');
    }

    this.render(meta);
    this.el.hidden = false;
  }

  leave() {
    document.documentElement.classList.remove('review-mode');
    this.stoppingId = null;
    this.el.hidden = true;
    this.el.replaceChildren();
    if (this.input && !document.documentElement.classList.contains('studio-mode')) {
      this.input.readOnly = false;
      this.input.placeholder = this.placeholder;
      this.input.removeAttribute('aria-disabled');
    }
  }

  render(meta) {
    const rev = (meta && meta.review) || {};
    const state = rev.state === 'closed' ? 'closed' : 'active';
    const round = Number(rev.round) || 1;
    const maxRounds = Number(rev.maxRounds) || 4;
    const verdict = rev.verdict || null;
    const summary = String(rev.summary || '').trim();
    const running = meta.state === 'working' || meta.state === 'blocked';
    const stopping = this.stoppingId === meta.id;

    this.el.dataset.reviewState = state;
    this.el.dataset.running = running ? '1' : '0';

    const head = el('div', 'rv-head');
    const badges = el('div', 'rv-badges');

    const lockIco = el('span', 'rv-lock-ico');
    lockIco.innerHTML = ic('lock');
    badges.append(
      lockIco,
      el('span', 'rv-badge kind', t('ses.review.badge.title')),
      el('span', 'rv-badge ro', t('ses.review.badge.readOnly')),
      el('span', 'rv-badge round', t('ses.review.badge.round', { round, max: maxRounds })),
    );

    if (state === 'closed') {
      const vk = reviewVerdictKey(verdict);
      badges.append(el('span', `rv-badge verdict v-${vk}`, reviewVerdictLabel(verdict)));
      if (meta.archived) {
        badges.append(el('span', 'rv-badge archived', t('ses.review.badge.archived')));
      }
    }

    const stopBtn = el('button', `chip rv-stop-btn${running ? ' live' : ''}`, stopping ? t('ses.review.lock.stopping') : `■ ${t('ses.review.lock.stop')}`);
    stopBtn.type = 'button';
    stopBtn.disabled = !running || stopping;
    stopBtn.title = running ? t('ses.review.lock.stopTitle') : t('ses.review.lock.stopIdleTitle');
    if (state === 'closed' && !running) stopBtn.hidden = true;
    stopBtn.addEventListener('click', async () => {
      if (!running || this.stoppingId === meta.id || !this.onStop) return;
      this.stoppingId = meta.id;
      this.render(meta);
      try {
        await this.onStop(meta.id);
      } finally {
        if (this.meta && this.meta.id === meta.id) {
          this.stoppingId = null;
          this.render(this.meta);
        }
      }
    });

    head.append(badges, stopBtn);

    const desc = el('div', 'rv-desc', t(state === 'closed' ? 'ses.review.lock.closedDesc' : 'ses.review.lock.activeDesc'));
    const children = [head, desc];

    if (state === 'closed' && summary) {
      children.push(el('div', 'rv-summary', summary));
    }

    this.el.replaceChildren(...children);
  }
}
