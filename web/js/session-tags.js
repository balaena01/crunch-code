// The tab strip, switcher and paper slips must agree on the audit counter.
import { t } from './i18n.js';
import { reviewVerdictKey, reviewVerdictLabel, reviewVerdictShort } from './review-lock.js';

export function reviewBadge(rev = {}) {
  const closed = rev.state === 'closed';
  const round = Number(rev.round) || 1;
  const max = Number(rev.maxRounds) || 4;
  return {
    text: t('ses.review.badge.short'),
    detail: closed ? reviewVerdictShort(rev.verdict) : `${round}/${max}`,
    verdict: closed ? reviewVerdictKey(rev.verdict) : '',
    hint: closed ? t('ses.review.tab.tooltipClosed', { verdict: reviewVerdictLabel(rev.verdict) })
      : t('ses.review.tab.tooltip', { round, max }),
  };
}

// Each pair is a paper stamp and its lettering. Use the same inks on the HUD.
const colors = {
  amber: ['#462e10', '#ffda80'],
  violet: ['#36254e', '#e4caff'],
  mint: ['#073d36', '#95ffdc'],
  cyan: ['#0a354a', '#9aefff'],
  rose: ['#4d1931', '#ffbede'],
  red: ['#521c22', '#ffb5a5'],
  steel: ['#293546', '#d9e6ff'],
};

export function sessionTags(s, draft = false) {
  const tags = [];
  if (!s) return tags;
  function add(key, tone, text, hint = '', detail = '') {
    const [paper, ink] = colors[tone];
    tags.push({ key, paper, ink, text, hint, detail });
  }
  if (s.kind === 'review') {
    const r = reviewBadge(s.review || {});
    add('audit', !r.verdict ? 'violet' : r.verdict === 'aborted' ? 'red' : 'mint', r.text, r.hint, r.detail);
  }
  if (s.kind === 'skill') add('skill', 'mint', t('ult.tagSkill'), t('ult.skillSession'));
  if (s.kind === 'character') add('studio', 'rose', t('ult.tagStudio'), t('ult.studioSession'));
  if (s.gmWatched) add('gm', 'amber', t('ult.gmShort'), t(s.gmBy ? 'gmaster.child' : 'gmaster.watched'));
  if (s.runKind === 'orch') add('raid', 'rose', t('ult.tagRaid'));
  if (s.runKind === 'swarm') add('swarm', 'violet', t('ult.tagSwarm'));
  if (s.partner) add('partner', 'cyan', t('ult.tagAgent'), t('ses.tab.partner'));
  if (s.permission === 'full') add('full', 'red', t('ult.tagFull'), t('common.perm.fullTab'));
  if (s.permission === 'read' && s.kind !== 'review') add('read', 'steel', t('ult.tagRead'), t('common.perm.read'));
  if (draft) add('draft', 'cyan', t('ult.tagDraft'), t('ses.tab.draft'));
  return tags;
}

export function tagText(tag) {
  return tag.detail ? tag.text + ' ' + tag.detail : tag.text;
}

export function matchesTag(s, query, draft) {
  if (/^#?\d+$/.test(query)) return false;
  return sessionTags(s, draft).some(tag => tagText(tag).toLowerCase().includes(query)
    || (tag.key === 'audit' && (t('ult.auditSession').toLowerCase().includes(query) || 'review'.includes(query)))
    || (tag.key === 'skill' && t('ult.skillSession').toLowerCase().includes(query)));
}

// Do not replace live menu anchors or rebuild the tags on every activity update.
const painted = new WeakMap();
export function paintTags(container, tags) {
  const key = JSON.stringify(tags);
  if (painted.get(container) === key) return;
  painted.set(container, key);
  container.replaceChildren(...tags.map(tag => {
    const el = document.createElement('span');
    el.className = 'ult-tag';
    el.dataset.tag = tag.key;
    el.style.setProperty('--stamp', tag.paper);
    el.style.setProperty('--letter', tag.ink);
    el.textContent = tag.text;
    if (tag.hint) el.title = tag.hint;
    if (tag.detail) {
      const detail = document.createElement('span');
      detail.textContent = ' ' + tag.detail;
      el.append(detail);
    }
    return el;
  }));
}
