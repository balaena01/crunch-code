// The review of what GameMaster told you (docs/internal/gm-always-on.md 6; server/gm/review.js, host.js reviewView), on
// the page:
//   kindName(group)            a kind's words ("セッションの失敗")
//   menuLine(review)           its row's line in GameMaster's settings: "この 7 日: 伝えた 12 件 · 反応 5 件"
//   weekPanel(root, review, o) its page inside GameMaster's settings (web/js/gm-settings.js): the last 7 days (woken, told, nothing to tell,
//                              answered within 30 minutes, the phone, the buttons pressed), a table by kind (with the
//                              buttons' columns once one was pressed), the kinds kept for later with "Put back", the
//                              checks of its reports and the newest that did not match, when the next review comes and
//                              its rule. o: { onBack(), onPutBack(group) }
//   weekRows(card)             the weekly card's kinds as rows with a tick each (web/js/gm-cards.js makeWeek)
//   rateBar(v, onRate)         the "Useful" / "Noisy" buttons under a turn woken by notices (web/js/gm-cards.js syncRates)
//   paintRate(bar, v)          their state: v useful | noisy | '' (none pressed)
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
// "12/13 08:00"
const when = (at) => {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const kindName = (group) => t(`gmaster.week.kind.${group}`);

export function menuLine(review) {
  const w = review && review.week;
  return t('gmaster.menu.week', { told: w ? w.told + w.phone : 0, reacted: w ? w.reacted + w.phoneReacted : 0 });
}

export function weekPanel(root, review, { onBack, onPutBack } = {}) {
  const rv = review || {};
  const w = rv.week || { rows: [], told: 0, reacted: 0, quiet: 0, phone: 0, phoneReacted: 0, useful: 0, noisy: 0, claims: 0, unverified: 0, mismatched: 0 };
  root.textContent = '';
  const box = el('div', 'gmaster-week');
  const head = el('div', 'mm-head gmaster-week-head');
  head.appendChild(el('b', '', t('gmaster.week.title')));
  const back = el('button', 'gmaster-week-back', t('gmaster.week.back'));
  back.type = 'button';
  back.addEventListener('click', () => onBack && onBack());
  head.appendChild(back);
  box.appendChild(head);
  const woke = w.told + w.quiet;
  if (!woke && !w.phone) box.appendChild(el('p', 'gmaster-week-line dim', t('gmaster.week.none')));
  else {
    box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.woke', { n: woke, told: w.told, quiet: w.quiet })));
    box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.reacted', { n: w.reacted })));
    if (w.phone) box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.phone', { n: w.phone, r: w.phoneReacted })));
  }
  // the buttons under its reports ("Useful" / "Noisy"), once one was pressed in these days
  const rated = (w.useful || 0) + (w.noisy || 0) > 0;
  if (rated) box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.rated', { useful: w.useful || 0, noisy: w.noisy || 0 })));
  // the table by kind (the kinds that woke it in these days)
  if ((w.rows || []).length) {
    const table = el('table', `gmaster-week-table${rated ? ' rated' : ''}`);
    const tr = el('tr');
    const cols = ['woke', 'told', 'reacted', ...(rated ? ['useful', 'noisy'] : [])];
    tr.appendChild(el('th', '', t('gmaster.week.col.kind')));
    for (const k of cols) tr.appendChild(el('th', 'n', t(`gmaster.week.col.${k}`)));
    table.appendChild(tr);
    for (const r of w.rows) {
      const row = el('tr');
      row.appendChild(el('td', '', kindName(r.group)));
      for (const k of cols) row.appendChild(el('td', 'n', String(r[k] || 0)));
      table.appendChild(row);
    }
    box.appendChild(table);
  }
  // the kinds kept for later, each with "Put back"
  const digest = Array.isArray(rv.digest) ? rv.digest : [];
  if (!digest.length) box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.digestNone')));
  else {
    box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.digest')));
    const list = el('div', 'gmaster-week-digest');
    for (const g of digest) {
      const row = el('div', 'gmaster-week-kept');
      const b = el('button', 'gmaster-week-put', t('gmaster.week.putBack'));
      b.type = 'button';
      b.title = t('gmaster.week.putBackTitle');
      b.addEventListener('click', () => onPutBack && onPutBack(g));
      row.append(el('span', '', kindName(g)), b);
      list.appendChild(row);
    }
    box.appendChild(list);
  }
  // the checks of its reports, and the newest that did not match
  box.appendChild(el('p', 'gmaster-week-line', t('gmaster.week.checks', { claims: w.claims, bad: w.mismatched, unverified: w.unverified })));
  const mm = Array.isArray(rv.mismatches) ? rv.mismatches : [];
  if (mm.length) {
    const ul = el('ul', 'gmaster-week-mm');
    for (const m of mm) {
      const li = el('li');
      li.append(el('span', 'gmaster-week-at', when(m.at)), ` ${t(`gmaster.week.mm.${m.type}`, { n: m.n || '', sha: m.sha || '' })}`);
      if (m.line) li.appendChild(el('span', 'gmaster-week-said', m.line));
      ul.appendChild(li);
    }
    box.appendChild(ul);
  }
  if (rv.next) box.appendChild(el('p', 'gmaster-week-line dim', t('gmaster.week.next', { time: when(rv.next) })));
  if (rv.rule) box.appendChild(el('p', 'gmaster-week-line dim', t('gmaster.week.rule', { days: rv.rule.days, min: rv.rule.minWoke, pct: Math.round(rv.rule.maxShare * 100), noisy: rv.rule.noisy || 2 })));
  root.appendChild(box);
  return box;
}

// the weekly card's list: one row per kind proposed, ticked at first → the list element
export function weekRows(card) {
  const list = el('div', 'gmc-place gmc-week-list');
  for (const r of (card && card.rows) || []) {
    const lab = el('label', 'gmc-check gmc-week-row');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    box.value = r.group;
    const txt = el('span', 'gmc-radio-txt');
    // (proposed for "Noisy" pressed: that count first)
    const counts = r.why === 'noisy' ? t('gmaster.week.cardRowNoisy', { noisy: r.noisy || 0, woke: r.woke, reacted: r.reacted }) : t('gmaster.week.cardRow', { woke: r.woke, reacted: r.reacted });
    txt.append(el('b', '', kindName(r.group)), ' ', el('code', '', counts));
    lab.append(box, txt);
    list.appendChild(lab);
  }
  return list;
}

// The buttons under a turn of GameMaster's woken by notices that told you something: "Useful" and "Noisy". One press
// marks it (the button is filled, aria-pressed); a press on the marked one takes it off; a press on the other moves the
// mark. onRate(v): v useful | noisy | null (taken off) → a Promise (the page sends it: PATCH /api/gm { rate })
export function rateBar(v, onRate) {
  const bar = el('div', 'gmaster-rate');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('gmaster.rate.label'));
  for (const k of ['useful', 'noisy']) {
    const b = el('button', `gmaster-rate-btn ${k}`, t(`gmaster.rate.${k}`));
    b.type = 'button';
    b.dataset.v = k;
    b.title = t(`gmaster.rate.title.${k}`);
    b.addEventListener('click', async () => {
      if (bar.dataset.busy === '1') return;
      const was = bar.dataset.v || '';
      const next = was === k ? null : k;
      bar.dataset.busy = '1';
      paintRate(bar, next || ''); // (at once; put back when it was not sent)
      try {
        await onRate(next);
      } catch {
        paintRate(bar, was);
      } finally {
        delete bar.dataset.busy;
      }
    });
    bar.appendChild(b);
  }
  paintRate(bar, v);
  return bar;
}

export function paintRate(bar, v) {
  const val = v === 'useful' || v === 'noisy' ? v : '';
  bar.dataset.v = val;
  for (const b of bar.querySelectorAll('.gmaster-rate-btn')) b.setAttribute('aria-pressed', b.dataset.v === val ? 'true' : 'false');
}
