// Local-only AI confirmation bar. Never use the chat renderer, chat draft or a remote link preview for a search result.
import { api } from './api.js';
import { busy, focusId } from './app-state.js';
import { hasKey, t } from './i18n.js';

const tr = (key, args) => {
  const name = `ext.search.${key}`;
  return hasKey(name) ? t(name, args) : t('ext.search.unavailable');
};
// An HTTP error from the local app is separate from a site's response to a page GET.
export function searchStatusKey({ status, diagnostic }) {
  if (status === 'not_public' && (diagnostic === 'page_http_403' || diagnostic === 'page_auth_required')) {
    return diagnostic;
  }
  return status;
}
// Tickets last 90 seconds. An inactive visible tab still checks for approvals from other tabs.
const checkDelay = (active) => active ? 2000 : 30000;

async function post(session, data, signal) {
  return api('POST', '/api/extensions/search', { ...data, session },
    { signal, timeout: data.action === 'decide' ? 550000 : 10000 });
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function button(key, action, cls) {
  const node = el('button', tr(key), cls);
  node.type = 'button';
  node.dataset.action = key;
  node.addEventListener('click', action);
  return node;
}
function check(key) {
  const input = el('input');
  input.dataset.field = key;
  input.type = 'checkbox';
  const label = el('label');
  label.append(input, document.createTextNode(tr(key)));
  return { input, label };
}
function group(...nodes) {
  const row = el('div', null, 'cs-row');
  row.append(...nodes);
  return row;
}
function providerName(web) {
  if (!web?.provider) return '';
  if (hasKey(`ext.search.via.${web.provider}`)) return tr('via.' + web.provider);
  if (web.endpoint) {
    try { return new URL(web.endpoint).hostname; } catch {}
  }
  return String(web.provider);
}
function destination(web) {
  if (!web) return '';
  return [providerName(web), web.endpoint].filter(Boolean).join(' · ');
}
function validWeb(web) {
  if (!web) return true;
  if (web.provider === 'meta') {
    return Array.isArray(web.sources) && web.sources.length >= 1 && web.sources.every((s) => !!s?.endpoint);
  }
  return !!web.endpoint;
}
function metaStatsList(result) {
  const stats = result?.metaStats;
  if (!Array.isArray(stats) || !stats.length) return null;
  const rows = stats.filter((s) => s && typeof s === 'object' && typeof s.status === 'string');
  if (!rows.length) return null;
  const box = el('div', null, 'cs-meta-stats');
  let succeeded = 0, failed = 0;
  for (const s of rows) {
    const isOk = s.status === 'ok';
    const isZero = s.status === 'no_match_in_scope' || s.status === 'web_no_safe_results';
    if (isOk || isZero) succeeded++;
    else failed++;
  }
  const shown = Array.isArray(result.items) ? result.items.length
    : rows.reduce((sum, s) => sum + (Number.isInteger(s.count) && s.count > 0 ? s.count : 0), 0);
  const summaryKey = failed === 0
    ? (shown > 0 ? 'metaSummaryAllOk' : 'metaSummaryAllEmpty')
    : succeeded === 0
      ? 'metaSummaryAllFailed'
      : (shown > 0 ? 'metaSummaryPartial' : 'metaSummaryPartialEmpty');
  box.append(el('small', tr(summaryKey, { ok: succeeded, total: rows.length, fail: failed, n: shown }),
    'cs-meta-summary' + (failed > 0 ? (succeeded > 0 ? ' is-partial' : ' is-fail') : '')));
  const list = el('ul');
  for (const s of rows) {
    const li = el('li');
    const isOk = s.status === 'ok';
    const isZero = s.status === 'no_match_in_scope' || s.status === 'web_no_safe_results';
    const notSent = s.query_sent === false;
    li.className = isOk ? 'is-ok' : isZero ? 'is-empty' : notSent ? 'is-fail is-not-sent' : 'is-fail';
    const count = Number.isInteger(s.count) && s.count >= 0 ? s.count : 0;
    const statusText = tr(searchStatusKey(s));
    const detail = notSent
      ? statusText + ' · ' + tr('metaQueryNotSent')
      : (isOk || isZero)
        ? statusText + ' · ' + tr('metaSourceCount', { n: count })
        : statusText;
    li.append(
      el('code', destination(s) || s.endpoint || tr('otherHost')),
      el('small', detail),
    );
    list.append(li);
  }
  box.append(list);
  return box;
}
function sourceLabel(item) {
  if (item.via === 'catalog') return tr('catalogCandidate');
  if (item.excerpt) return tr(item.verified_body ? 'bodyExcerpt' : 'searchExcerpt');
  return tr(item.verified_body ? 'verified' : 'unverified');
}

function canPreview(items) {
  return Array.isArray(items) && items.length > 0 && items.every((item) =>
    typeof item?.title === 'string' && typeof item.url === 'string' && item.url &&
    typeof item.verified_body === 'boolean' && (item.excerpt === undefined || typeof item.excerpt === 'string'));
}

function preview(items) {
  const list = el('div', null, 'cs-preview');
  for (const item of items) {
    const row = el('article');
    row.append(el('strong', item.title), el('code', item.url),
      el('small', sourceLabel(item)));
    if (item.excerpt) row.append(el('pre', item.excerpt));
    list.append(row);
  }
  return list;
}

function shareOutcome(body, result) {
  if (body.allowShare === true && result.status === 'ok' && result.shared === true) return 'shared';
  if (body.allowShare === false && result.status === 'local_only') return 'notShared';
  return ['ok', 'shared', 'local_only'].includes(result.status) ? 'connectionFailed' : result.status;
}

function disclosure(notice, decide, readOnly) {
  const card = el('section', null, 'cs-confirm');
  const body = el('div', null, 'cs-body');
  const finish = (actions) => {
    card.append(body, actions);
    return card;
  };
  const send = (choice) => {
    if (!card.isConnected || document.hidden || card.inert) return;
    if (!(notice.expires > Date.now())) {
      card.replaceChildren(el('p', tr('confirmation_expired')));
      return;
    }
    card.inert = true;
    decide({ action: 'decide', ticket: notice.ticket, ...choice });
  };
  if (notice.share === true) {
    const items = notice.items;
    const valid = canPreview(items);
    const metaNode = metaStatsList(notice);
    if (valid) {
      const excerptChars = items.reduce((sum, item) => sum + (item.excerpt ? Array.from(item.excerpt).length : 0), 0);
      const heading = !excerptChars && notice.web?.provider === 'meta' ? 'shareTitleHtml' : 'shareTitle';
      body.append(el('strong', tr(heading, { n: items.length })), el('small', tr('shareHelp')));
      if (excerptChars > 0) body.append(el('small', tr('shareExcerptTotal', { n: excerptChars }), 'cs-share-total'));
      body.append(preview(items));
      if (metaNode) {
        const local = el('details', null, 'cs-meta-local');
        const hasFail = notice.metaStats.some((s) => !['ok', 'no_match_in_scope', 'web_no_safe_results'].includes(s?.status));
        local.append(el('summary', tr(hasFail ? 'metaLocalPartial' : 'metaLocalResults')), metaNode);
        body.append(local);
      }
    } else body.append(el('p', tr('unavailable')));
    if (readOnly) body.append(el('small', tr('read_mode_denied')));
    const actions = group(button('keepLocal', () => send({ allowShare: false })));
    if (valid && !readOnly) actions.append(button('shareOnce', (event) => {
      if (event.detail <= 1) send({ allowShare: true });
    }, 'cs-primary'));
    return finish(actions);
  }
  const decline = button('decline', () => send({ allowNetwork: false }));
  if (notice.local) {
    body.append(el('strong', tr('agentRequest') + ' · ' + tr(notice.tool)), el('p', tr('localRequest')));
    return finish(group(decline, button('allowLocal', () => send({ allowLocal: true }), 'cs-primary')));
  }
  const hasTarget = notice.web ? validWeb(notice.web) : !!notice.host;
  if (readOnly || !hasTarget || (!notice.query && !notice.urls?.length)) {
    body.append(el('p', tr(readOnly ? 'read_mode_denied' : 'unavailable')));
    return finish(group(decline));
  }
  const operation = notice.web ? 'web' : notice.tool === 'search' ? (notice.query ? 'crossref' : 'refresh') : notice.tool;
  if (notice.web?.provider === 'meta') {
    body.append(el('strong', tr('agentRequest') + ' · ' + tr(operation)));
    if (notice.query) body.append(el('small', tr('query')), el('pre', notice.query));
    body.append(el('small', tr('metaDestinations', { n: notice.web.sources.length })));
    for (const src of notice.web.sources) {
      body.append(el('code', destination(src)));
    }
  } else {
    const name = notice.web ? providerName(notice.web) : '';
    body.append(el('strong', tr('agentRequest') + ' · ' + tr(operation)),
      el('small', tr('destination') + (name ? ' · ' + name : '')),
      el('code', notice.web?.endpoint || notice.host));
    if (notice.query) body.append(el('small', tr('query')), el('pre', notice.query));
  }
  if (notice.web && notice.urls?.length) {
    const request = el('details');
    request.append(el('summary', tr('requestUrl')), ...notice.urls.map((url) => el('code', url)));
    body.append(request);
  } else for (const url of notice.urls || []) body.append(el('code', url));
  if (notice.pages) {
    body.append(el('code', notice.path), el('p', tr('bounds', { n: notice.pages, d: notice.depth })));
    if (notice.full) body.append(el('small', tr('includesFull')));
  }
  if (notice.unregistered) body.append(el('small', tr('unregistered')));
  if (notice.query) {
    const terms = !notice.web ? 'paperTerms'
      : notice.web.provider === 'meta' ? 'metaTerms' : 'webTerms';
    body.append(el('small', tr(terms)));
  } else body.append(el('small', tr('noQuery')));
  body.append(el('small', tr('separate')));
  const storage = check('saveApproval');
  const allow = button('accept', () => send({ allowNetwork: true, allowSave: !!notice.save && storage.input.checked }), 'cs-primary');
  if (notice.save) {
    body.append(storage.label);
    allow.disabled = true;
    storage.input.onchange = () => { allow.disabled = !storage.input.checked; };
  }
  const actions = group(decline);
  if (notice.save) actions.append(button('once', () => send({ allowNetwork: true, allowSave: false, transient: true })));
  actions.append(allow);
  if (notice.seconds) body.append(el('small', tr('seconds', { n: notice.seconds })));
  return finish(actions);
}

export function mountSearch() {
  // (no page: the composer also runs in node checks with a small stand-in document)
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || typeof document.querySelector !== 'function') return;
  const transcript = document.getElementById('transcript');
  if (!transcript || document.querySelector('.cs-inbox')) return;
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = new URL('../search.css', import.meta.url).href;
  document.head.append(css);

  // This sibling is transient confirmation UI for AI search requests only; never part of the transcript or composer.
  const inbox = el('aside', null, 'cs-inbox');
  const title = el('b'), cards = el('div', null, 'cs-queue'), results = el('div');
  const next = button('nextRequest', () => {
    if (cards.childElementCount < 2) return;
    cards.append(cards.firstElementChild);
    update();
  });
  title.setAttribute('role', 'status');
  inbox.setAttribute('aria-label', tr('title'));
  inbox.hidden = true;
  inbox.append(group(title, next), cards, results);
  transcript.after(inbox);
  const pending = new Map();
  let current, version = 0, timer, blocked = false, working = busy;
  let shown = null, lastChange = -Infinity, unlock;

  function update() {
    const text = pending.size ? tr('pendingN', { n: pending.size }) : tr('title');
    if (title.textContent !== text) title.textContent = text;
    next.hidden = pending.size < 2;
    results.hidden = pending.size > 0;
    const first = cards.firstElementChild;
    if (first !== shown) {
      // A second tap must not approve the ticket replacing the previous one.
      clearTimeout(unlock);
      if (shown) lastChange = performance.now();
      shown = first;
      inbox.scrollTop = 0;
      if (first) {
        first.querySelector('.cs-body')?.scrollTo(0, 0);
        first.inert = performance.now() - lastChange < 500;
        if (first.inert) unlock = setTimeout(() => { first.inert = false; }, 500);
      }
    }
    inbox.hidden = !pending.size && !results.childElementCount;
  }
  function message(key, content) {
    const note = el('div', null, 'cs-message');
    const close = () => { note.remove(); update(); };
    note.append(group(el('span', tr(key)), button('close', close)));
    if (content) note.append(content);
    else setTimeout(close, 8000);
    results.append(note);
    update();
  }
  function clear() {
    cards.replaceChildren();
    pending.clear();
    results.replaceChildren();
    update();
  }
  async function answer(notice, body) {
    const session = current;
    if (session !== focusId || pending.get(notice.ticket) !== shown || document.hidden) return;
    pending.get(notice.ticket).remove();
    pending.delete(notice.ticket);
    const progress = el('small', tr('running'));
    results.append(progress);
    update();
    clearTimeout(timer);
    version++;
    timer = setTimeout(poll, checkDelay(true));
    try {
      const result = await post(session, body);
      if (session !== focusId || !progress.isConnected) return;
      if (notice.share) {
        const outcome = shareOutcome(body, result);
        message(outcome, outcome === 'notShared' && canPreview(notice.items) ? preview(notice.items) : null);
      } else {
        const detailNode = metaStatsList(result);
        const hasShareItems = result.status === 'partial' && Array.isArray(result.items) && result.items.length > 0;
        if (result.match === 'no_match_in_scope') {
          message('no_match_in_scope', detailNode);
        } else if (notice.local && result.hits?.length) {
          const text = el('div');
          for (const hit of result.hits) text.append(el('code', hit.url), el('pre', hit.text));
          message('local', text);
        } else if (!result.notice && !hasShareItems && !['ok', 'confirmation_required', 'share_required'].includes(result.status)) {
          message(searchStatusKey(result), detailNode);
        }
      }
    } catch (error) {
      if (progress.isConnected) message(error.status === 403 ? 'local_only' : 'connectionFailed');
    } finally {
      if (progress.isConnected) {
        progress.remove();
        update();
        void poll();
      }
    }
  }
  function reconcile(notices, readOnly) {
    const live = new Set();
    for (const notice of notices) {
      if (!notice.ticket || !(notice.expires > Date.now())) continue;
      live.add(notice.ticket);
      const old = pending.get(notice.ticket);
      if (old && old.readOnly === readOnly) continue;
      const card = disclosure(notice, (body) => answer(notice, body), readOnly);
      card.readOnly = readOnly;
      if (old) old.replaceWith(card);
      else cards.append(card);
      pending.set(notice.ticket, card);
    }
    for (const [ticket, card] of pending) {
      if (live.has(ticket)) continue;
      card.remove();
      pending.delete(ticket);
      message('confirmation_expired');
    }
    update();
  }
  // Idle tabs only need a count. Fetch ticket contents for the focused session on demand.
  async function poll() {
    clearTimeout(timer);
    const check = ++version, session = focusId;
    if (current !== session) {
      current = session;
      blocked = false;
      clear();
    }
    if (!session || blocked || document.hidden) {
      clear();
      return;
    }
    const valid = () => check === version && session === focusId && !document.hidden;
    let active = false;
    try {
      if (!pending.size) {
        const summary = await post(session, { action: 'pending' });
        if (!valid()) return;
        active = busy;
        if (!summary.count) return;
      }
      const info = await post(session, { action: 'status' });
      if (!valid()) return;
      if (info.status !== 'ok') {
        clear();
        message(info.status);
        return;
      }
      reconcile(info.pending, info.readOnly);
      active = pending.size > 0 || busy;
    } catch (error) {
      if (!valid()) return;
      blocked = error.status === 403;
      if (pending.size || active) {
        clear();
        message(blocked ? 'local_only' : 'connectionFailed');
      }
    } finally {
      if (valid() && !blocked) timer = setTimeout(poll, checkDelay(active));
    }
  }
  const observer = new MutationObserver(() => {
    if (current !== focusId || working !== busy) { working = busy; void poll(); }
  });
  observer.observe(document.body, { attributeFilter: ['class'] });
  for (const id of ['log-session', 'sessions']) {
    const node = document.getElementById(id);
    if (node) observer.observe(node, { childList: true, attributeFilter: ['hidden'] });
  }
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('pageshow', (event) => { if (event.persisted) void poll(); });
  void poll();
}
