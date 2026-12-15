// Local-only viewer. Never use the chat renderer, chat draft or a remote link preview for a search result.
import { api } from './api.js';
import { busy, focusId } from './app-state.js';
import { hasKey, lang, t } from './i18n.js';

const tr = (key, args) => {
  const name = `ext.search.${key}`;
  return hasKey(name) ? t(name, args) : t('ext.search.unavailable');
};
// An HTTP error from the local app is separate from a site's response to a page GET.
export function searchStatusKey({ status, diagnostic }) {
  return status === 'not_public' && diagnostic === 'page_http_403' ? 'page_http_403' : status;
}
export function searchAuditStatus(entry) {
  const status = tr(searchStatusKey(entry) || 'running');
  if (entry.type === 'page' && entry.tool === 'read' && !entry.diagnostic) {
    if (entry.status === 'not_public' && entry.publicCheck === 'headers') return tr('publicCheck.headers');
    if (entry.status === 'ok' && entry.publicCheck === 'body') return tr('publicCheck.body');
  }
  if (entry.status !== 'ok') return status;
  if (entry.type === 'page' && entry.tool === 'read') {
    const reasons = ['no_store', 'vary', 'response_policy', 'site_rule', 'source_changed', 'redirect_denied', 'no_passage', 'declined'];
    return reasons.includes(entry.shareReason) ? status + ' · ' + tr('readShare.' + entry.shareReason) : status;
  }
  if (entry.type !== 'web' || entry.tool !== 'search' || !Array.isArray(entry.excerptRules)) return status;
  const rules = ['no_store', 'vary', 'robots_tag'].filter((key) => entry.excerptRules.includes(key));
  if (!rules.length) return status;
  const labels = rules.map((key) => {
    if (key === 'robots_tag' && Array.isArray(entry.excerptTagRules)) {
      const details = ['snippet', 'index', 'ai_use', 'archive', 'limit', 'other']
        .filter((name) => entry.excerptTagRules.includes(name)).map((name) => tr('tagRule.' + name));
      if (details.length) return tr('tagCheck', { details: details.join(' / ') });
    }
    return tr('excerptRule.' + key);
  });
  return status + ' · ' + tr('excerptExcluded', { rules: labels.join(' / ') });
}
const date = (ms) => new Date(ms).toLocaleString(lang);
// Tickets last 90 seconds. An inactive visible tab still checks for approvals from other tabs.
const checkDelay = (active) => active ? 2000 : 30000;
const post = (session, data, signal) => api('POST', '/api/extensions/search', { ...data, session },
  { signal, timeout: data.action === 'decide' ? 550000 : 10000 });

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
function textField(key, limit = 256) {
  const node = el('input');
  node.dataset.field = key;
  node.type = 'text';
  node.autocomplete = 'off';
  node.spellcheck = false;
  node.maxLength = limit;
  node.placeholder = tr(key);
  node.setAttribute('aria-label', tr(key));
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
function destination(web) {
  const name = hasKey(`ext.search.via.${web.provider}`) ? tr('via.' + web.provider) : '';
  return [name, web.endpoint, web.engine].filter(Boolean).join(' · ');
}
function webSettings(perform) {
  const node = el('section', null, 'cs-web');
  const current = el('b'), own = el('details');
  current.setAttribute('aria-live', 'polite');
  const origin = textField('webOrigin', 262), engine = textField('webEngine', 40);
  const permitted = check('webPermission');
  const configure = (provider, extra = {}) => perform({ action: 'webProvider', provider, ...extra });
  const standard = button('useDefault', () => configure('auto'));
  const wiby = button('useWiby', () => configure('wiby'));
  const disable = button('disableWeb', () => configure('off'));
  const save = button('useIndex', () => configure('searxng', {
    origin: origin.value.trim(), engine: engine.value.trim(), permitted: permitted.input.checked,
  }));
  let offline = true;
  const validate = () => {
    save.disabled = offline || !origin.value.trim() || !engine.value.trim() || !permitted.input.checked;
  };
  origin.oninput = engine.oninput = () => { permitted.input.checked = false; validate(); };
  permitted.input.onchange = validate;
  own.append(el('summary', tr('webOwn')), el('small', tr('webSetup')), group(origin, engine), permitted.label, save);
  const advanced = el('details');
  advanced.append(el('summary', tr('advanced')), el('small', tr('webSession')),
    group(standard, disable, wiby), el('small', tr('wibyScope')), own);
  node.append(current, advanced);
  node.hidden = true;
  return {
    node,
    update({ webProvider: web, readOnly }) {
      current.textContent = web ? destination(web) : tr('webChoose');
      standard.disabled = readOnly;
      if (!web && !readOnly) advanced.open = true;
      wiby.disabled = readOnly || web?.provider === 'wiby';
      disable.hidden = !web;
      offline = readOnly;
      validate();
    },
    reset() {
      origin.value = engine.value = '';
      permitted.input.checked = false;
      own.open = false;
      advanced.open = false;
      validate();
    },
  };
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
    if (valid) body.append(el('strong', tr('shareTitle', { n: items.length })), el('small', tr('shareHelp')), preview(items));
    else body.append(el('p', tr('unavailable')));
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
  if (readOnly || !notice.host || (!notice.query && !notice.urls?.length) || (notice.web && !notice.web.endpoint)) {
    body.append(el('p', tr(readOnly ? 'read_mode_denied' : 'unavailable')));
    return finish(group(decline));
  }
  const operation = notice.web ? 'web' : notice.tool === 'search' ? (notice.query ? 'crossref' : 'refresh') : notice.tool;
  body.append(el('strong', tr(notice.actor === 'page' ? 'pending' : 'agentRequest') + ' · ' + tr(operation)),
    el('small', tr('destination') + (notice.web?.provider === 'freeserp' ? ' · ' + tr('via.freeserp') : '')),
    el('code', notice.web?.endpoint || notice.host));
  if (notice.query) body.append(el('small', tr('query')), el('pre', notice.query));
  if (notice.web?.config) body.append(el('code', notice.web.config));
  if (notice.web?.engine) body.append(el('code', notice.web.engine));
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
    const terms = !notice.web ? 'paperTerms' : notice.web.config ? 'indexTerms'
      : notice.web.provider === 'wiby' ? 'wibyTerms' : 'webTerms';
    body.append(el('small', tr(terms)));
  } else body.append(el('small', tr('noQuery')));
  if (notice.actor !== 'page') body.append(el('small', tr('separate')));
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

let syncInbox = () => {};

// Permissions are enforced by the host. Never infer an approval from the selected mode.
function modeHelp({ mode, readOnly, enabled }) {
  if (!enabled) return tr('agentOff');
  if (readOnly) mode = 'read';
  if (!['read', 'ask', 'edit', 'full'].includes(mode)) return tr('settingsHint');
  const help = mode === 'read' ? 'modeRead' : mode === 'ask' ? 'modeAsk' : 'modeAuto';
  return t(`common.perm.${mode}`) + ' · ' + tr(help);
}

export function searchSettings(parent) {
  const hint = el('small', tr('settingsHint'));
  const modes = el('details', null, 'cs-modes');
  modes.append(el('summary', tr('modes')), el('small', tr('routing')),
    el('small', t('common.perm.edit') + ' / ' + t('common.perm.full') + ' · ' + tr('modeAuto')),
    el('small', t('common.perm.ask') + ' · ' + tr('modeAsk')),
    el('small', t('common.perm.read') + ' · ' + tr('modeRead')),
    el('small', tr('privacy')));
  const open = button('manual', () => {
    if (!focusId) { hint.textContent = tr('session_unavailable'); return; }
    const session = focusId;
    openSearch(session, open, (blocked) => { if (session === focusId) syncInbox(blocked); });
    syncInbox();
  }, 'chip');
  open.setAttribute('aria-haspopup', 'dialog');
  const label = el('div', null, 'opt-label');
  label.append(el('b', tr('title')), hint, modes);
  const row = el('div', null, 'opt-row');
  row.append(label, open);
  parent.append(row);
}

export function mountSearch() {
  const transcript = document.getElementById('transcript');
  if (!transcript || document.querySelector('.cs-inbox')) return;
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = new URL('../search.css', import.meta.url).href;
  document.head.append(css);

  // This sibling is transient UI, never part of the transcript or composer.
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
      } else if (result.match === 'no_match_in_scope') {
        message('no_match_in_scope');
      } else if (notice.local && result.hits?.length) {
        const text = el('div');
        for (const hit of result.hits) text.append(el('code', hit.url), el('pre', hit.text));
        message('local', text);
      } else if (!result.notice && !['ok', 'confirmation_required', 'share_required'].includes(result.status)) {
        message(searchStatusKey(result));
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
      if (notice.actor === 'page' || !notice.ticket || !(notice.expires > Date.now())) continue;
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
      document.querySelector('dialog.cs-panel')?.close();
    }
    if (!session || blocked || document.hidden || document.querySelector('dialog.cs-panel')) {
      clear();
      return;
    }
    const valid = () => check === version && session === focusId && !document.hidden;
    let active = false;
    try {
      if (!pending.size) {
        const summary = await post(session, { action: 'pending' });
        if (!valid()) return;
        active = busy && summary.enabled;
        if (!summary.count) return;
      }
      const info = await post(session, { action: 'status' });
      if (!valid()) return;
      if (info.status !== 'ok') { clear(); message(info.status); return; }
      reconcile(info.pending, info.readOnly);
      active = pending.size > 0 || (busy && info.enabled);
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
  syncInbox = (forbidden = false) => { blocked = forbidden; void poll(); };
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

function openSearch(session, launcher, onClose) {
  if (document.querySelector('dialog.cs-panel')) return;
  const dialog = el('dialog', null, 'cs-panel');
  dialog.setAttribute('aria-label', tr('title'));
  const q = textField('term'), url = textField('url', 2048), within = textField('within');
  q.placeholder = tr('example');
  const source = el('select'), library = el('select');
  source.setAttribute('aria-label', tr('scope'));
  library.setAttribute('aria-label', tr('library'));
  for (const key of ['auto', 'docs', 'python', 'http', 'crossref', 'web']) source.add(new Option(tr(key), key));
  const keep = check('keep'), notes = check('notes'), related = check('related'), enabled = check('agent');
  source.value = 'web';
  const heading = el('small'), status = el('p'), output = el('div'), network = el('div'), waiting = el('div');
  status.setAttribute('role', 'status');
  const audit = el('details', null, 'cs-audit'), log = el('div');
  audit.append(el('summary', tr('audit')), el('small', tr('auditHint')), log);
  const controller = new AbortController();
  let work, info, timer, pendingIds = '', activeTicket = '', lastState = 0, blocked = false;
  let previousWeb = null;
  const available = () => dialog.open && session === focusId;
  const stop = button('stop', () => work?.abort());
  const search = (refresh) => invoke('search', { q: q.value, source: source.value, ...(refresh ? { refresh } : {}),
    related: related.input.checked && !related.input.disabled, lang });
  const docArgs = () => ({
    ...(within.value.trim() ? { q: within.value.trim() } : {}), mode: notes.input.checked ? 'notes' : 'passages',
    save: keep.input.checked ? 'session' : 'none', related: related.input.checked && !related.input.disabled,
  });
  const read = button('read', () => invoke('read', { url: url.value.trim(), ...docArgs() }));
  const crawl = button('crawl', () => invoke('crawl', { url: url.value.trim(), ...docArgs() }));
  const update = button('refresh', () => search(true));
  const submit = button('button', () => search(false), 'cs-primary');
  const web = webSettings(perform);
  const localOptions = el('div');
  localOptions.append(el('small', tr('hint')), group(update, related.label));
  function limitSource() {
    const head = q.value.trim().split(/\s+/, 1)[0].toLowerCase();
    const paper = source.value === 'crossref' || (source.value === 'auto' && info?.paperPrefixes?.includes(head));
    const external = source.value === 'web';
    web.node.hidden = !external;
    localOptions.hidden = external;
    submit.disabled = (info?.readOnly && (external || paper)) || (external && !info?.webProvider);
    submit.textContent = tr(external ? 'webReview' : 'button');
    q.placeholder = tr(external ? 'webExample' : 'example');
    update.disabled = !!info?.readOnly || paper || external;
    related.input.disabled = paper || external;
  }
  source.onchange = q.oninput = limitSource;
  const find = button('find', () => {
    const { save, ...args } = docArgs();
    invoke('find', { collection: library.value, ...args });
  });
  const clear = button('clear', () => {
    if (window.confirm(tr('confirmClear'))) perform({ action: 'clear' });
  });
  const fields = el('fieldset');
  const mode = el('small', null, 'cs-mode'), intro = el('p');
  const tools = group(source, q, submit);
  stop.hidden = true;
  fields.append(enabled.label, mode, intro, tools, web.node, localOptions, group(url, read, crawl),
    el('small', tr('range')), group(within, notes.label), el('small', tr('syntax')), keep.label,
    group(library, find, clear));
  dialog.append(group(el('h2', tr('title')), heading, button('close', () => dialog.close())), waiting,
    fields, group(status, stop), network, output, audit);
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key !== 'Enter' || event.isComposing || work) return;
    if (event.target === q) submit.click();
    if (event.target === url) read.click();
    if (event.target === within) {
      if (library.value) find.click();
      else if (url.value) read.click();
    }
  });
  enabled.input.onchange = () => perform({ action: 'tools', enabled: enabled.input.checked });
  function invoke(tool, args) { return perform({ action: 'invoke', tool, args }); }
  function decide(body) {
    if (work || !available() || blocked) return;
    const notice = info.pending.find((p) => p.ticket === body.ticket);
    if (body.ticket === activeTicket) activeTicket = '';
    waiting.replaceChildren();
    pendingIds = '';
    return perform(body, notice);
  }

  function forbidden() {
    blocked = true;
    clearTimeout(timer);
    fields.disabled = true;
    waiting.replaceChildren();
    network.replaceChildren();
    library.replaceChildren();
    output.replaceChildren();
    log.replaceChildren();
    web.reset();
    web.node.hidden = true;
    mode.textContent = '';
    previousWeb = null;
    activeTicket = '';
    status.textContent = tr('local_only') + ' ' + tr('pollStopped');
  }
  async function refreshStatus() {
    clearTimeout(timer);
    const version = ++lastState;
    let active = false;
    try {
      const r = await post(session, { action: 'status' }, controller.signal);
      if (!available() || version !== lastState) return;
      if (r.status !== 'ok') {
        fields.disabled = true;
        mode.textContent = '';
        waiting.replaceChildren();
        network.replaceChildren();
        activeTicket = pendingIds = '';
        status.textContent = tr(r.status);
        return;
      }
      active = r.pending.length || (r.enabled && busy);
      if (!info && r.readOnly) source.value = 'auto';
      info = r;
      fields.disabled = !!work;
      enabled.input.checked = r.enabled;
      enabled.input.disabled = r.readOnly && !r.enabled;
      mode.textContent = modeHelp(r);
      intro.textContent = tr(r.readOnly ? 'privacy' : 'intro');
      web.update(r);
      if (previousWeb && (!r.webProvider || destination(previousWeb.web) !== destination(r.webProvider))) {
        previousWeb = null;
        output.querySelector('[data-action=backWeb]')?.remove();
      }
      heading.textContent = tr('index', { n: r.count, date: r.version }) + (r.readOnly ? ' · ' + tr('offline') : '');
      for (const node of [read, crawl, keep.input]) node.disabled = r.readOnly;
      limitSource();
      if (activeTicket && !r.pending.some((p) => p.ticket === activeTicket && p.expires > Date.now() && !r.readOnly)) {
        activeTicket = '';
        network.replaceChildren();
        status.textContent = tr('confirmation_expired');
      }
      const other = r.pending.filter((p) => p.ticket !== activeTicket && p.expires > Date.now());
      const keys = [r.readOnly, ...other.map((p) => p.ticket)].join(',');
      if (keys !== pendingIds) {
        waiting.replaceChildren(...other.map((p) => disclosure(p, decide, r.readOnly)));
        pendingIds = keys;
      }
      const current = library.value;
      library.replaceChildren(...r.library.map((item) => new Option(date(item.fetched) + ' · ' + item.url, item.collection)));
      if (!r.library.length) library.add(new Option(tr('empty'), ''));
      else if (r.library.some((item) => item.collection === current)) library.value = current;
      library.disabled = find.disabled = clear.disabled = !r.library.length;
      log.replaceChildren(...r.audit.map((entry) => el('code', [date(entry.at), tr(entry.type), entry.host || tr('otherHost'),
        searchAuditStatus(entry), entry.ms != null ? entry.ms + '\u00a0ms' : '', entry.bytes != null ? entry.bytes + '\u00a0B' : ''].filter(Boolean).join(' · '))));
    } catch (error) {
      if (!available() || version !== lastState) return;
      if (error.status === 403) forbidden();
      else {
        mode.textContent = '';
        waiting.replaceChildren();
        network.replaceChildren();
        pendingIds = activeTicket = '';
        status.textContent = tr('connectionFailed');
      }
    } finally {
      if (available() && version === lastState && !blocked && !document.hidden) timer = setTimeout(updateStatus, checkDelay(active));
    }
  }

  function render(result) {
    status.textContent = tr(searchStatusKey(result)) + (result.match === 'no_match_in_scope' ? ' · ' + tr(result.match) : '');
    if (result.notice?.share) { status.textContent = tr('share_required'); return; }
    if (result.notice) {
      activeTicket = result.notice.ticket;
      network.append(disclosure(result.notice, decide, info?.readOnly));
      return;
    }
    if (previousWeb && !result.web) {
      output.append(button('backWeb', () => {
        if (!previousWeb || work || !available()) return;
        const prior = previousWeb;
        previousWeb = null;
        output.replaceChildren();
        render({ ...prior, requests: undefined, network: false });
        output.scrollIntoView({ block: 'start' });
      }));
    }
    if (result.requests != null) output.append(el('small', tr('network', { n: result.requests })));
    else if (result.network === false) output.append(el('small', tr('local')));
    if (result.status === 'web_configured' || result.status === 'web_disabled') web.reset();
    if (!info?.readOnly && result.status === 'no_match_in_scope' && result.scope && result.network === false) {
      output.append(button('tryWeb', () => {
        source.value = 'web';
        limitSource();
        q.focus();
        web.node.scrollIntoView({ block: 'nearest' });
      }));
    }
    if (result.web) {
      const credit = group(el('b', tr('from')), el('code', destination(result.web)), el('small', date(result.checked)));
      if (result.web.provider === 'wiby') {
        // Attribution required by Wiby. Never put a query, a returned URL or other remote data into a link.
        const link = el('a', tr('wibyCredit'));
        link.href = 'https://wiby.me/';
        link.rel = 'noopener noreferrer nofollow';
        link.target = '_blank';
        credit.append(link);
      }
      output.append(credit, el('small', tr(result.web_status === 'no_match_in_scope' ? 'catalogOnly' : 'webResults')));
    }
    if (result.suggested) output.append(el('p', tr('suggested')));
    if (result.updated != null) output.append(el('p', tr('updated', { n: result.updated }) + ' · ' + date(result.checked)));
    if (result.reasons?.length) output.append(el('p', result.reasons.map((reason) => tr(reason)).join(' · ')));
    if (result.retryAt) output.append(el('p', result.retryAt > 253402300799999
      ? tr('retryLong') : tr('retryAt', { time: date(result.retryAt) })));
    if (result.untrusted || result.hits?.some((hit) => hit.untrusted)) output.append(el('small', tr('untrusted')));
    for (const item of result.items || []) {
      const row = el('article');
      const pick = () => {
        url.value = item.url;
        if (result.web) {
          // Preserve the visible list only while inspecting a candidate in this dialog.
          previousWeb = result;
          keep.input.checked = false;
        }
      };
      const use = button('read', () => { pick(); read.click(); });
      use.disabled = !!info?.readOnly;
      const choose = button('select', () => { pick(); within.focus(); });
      if (item.homepage_hint) row.append(el('b', tr('webCandidate'), 'cs-candidate'));
      const origin = item.via === 'catalog' ? tr('via.index') : result.web ? destination(result.web) : tr('via.' + item.via);
      row.append(group(el('strong', item.name), el('small', [item.lang, origin].filter(Boolean).join(' · ')), choose, use),
        el('code', item.url), el('small', sourceLabel(item)));
      if (item.excerpt) row.append(el('pre', item.excerpt));
      if (!result.web || item.via === 'catalog') row.append(el('code', tr('from') + ' · ' + item.source));
      if (item.sourceRights) {
        const credit = el('details');
        credit.append(el('summary', [tr('indexRights'), item.sourceRights.license, item.indexDate].filter(Boolean).join(' · ')),
          el('code', item.sourceRights.terms));
        row.append(credit);
      }
      if (item.via === 'doi') row.append(el('small', tr('doiNotice')));
      output.append(row);
    }
    if (result.source) {
      const origin = result.source;
      output.append(el('b', result.pages ? tr('pageCount', { n: result.pages }) : tr('full')),
        el('code', origin.url), el('small', [origin.title, date(origin.fetched), origin.license?.license, origin.revision.slice(0, 12)].filter(Boolean).join(' · ')),
        el('p', tr(result.saved ? 'saved' : 'temporary')));
      if (origin.license) output.append(el('code', origin.license.terms));
      if (origin.fragment && !origin.located) output.append(el('p', tr('missingSection')));
      const details = el('details');
      details.append(el('summary', tr('evidence')), el('code', origin.revision),
        el('small', [origin.lang, origin.extractor, origin.picked, origin.via, date(origin.checked)].filter(Boolean).join(' · ')));
      if (origin.redirects?.length) details.append(el('code', [origin.requested, ...origin.redirects].join(' → ')));
      output.append(details);
    }
    if (result.cacheState) output.append(el('small', tr(result.cacheState)));
    if (result.saved && !result.source) output.append(el('small', tr('saved')));
    for (const count of result.counts || []) output.append(el('p', count.keyword + ' · ' + tr('counts', { n: count.total, p: count.pages })));
    const show = (ref) => invoke('open', { ref, context: 6 });
    for (const hit of result.hits || []) {
      const row = el('article');
      if (hit.heading) row.append(el('strong', hit.heading));
      row.append(el('code', hit.url + (hit.anchor ? '#' + hit.anchor : '')), el('small', [hit.keyword, date(hit.fetched), hit.revision.slice(0, 12), tr('line', { n: hit.lines.join('–') })].filter(Boolean).join(' · ')),
        el('pre', hit.text));
      if (hit.clipped) row.append(el('small', tr('clipped')));
      const proof = el('details');
      proof.append(el('summary', tr('evidence')), el('code', tr('revision') + ' · ' + hit.revision),
        el('code', tr('rangeDigest', { a: hit.utf8[0], b: hit.utf8[1] }) + ' · ' + hit.digest));
      row.append(proof);
      if (hit.ref) row.append(button('open', () => show(hit.ref)));
      output.append(row);
    }
    if (result.omitted) output.append(el('p', tr('omitted', { n: result.omitted })));
    if (result.next) output.append(button('next', () => show(result.next)));
  }

  async function perform(body, notice) {
    if (work || !available() || blocked) return;
    if (body.action !== 'decide' && body.tool !== 'read') previousWeb = null;
    clearTimeout(timer);
    if (activeTicket && body.action !== 'decide') {
      void post(session, { action: 'decide', ticket: activeTicket, allowNetwork: false }).catch(() => {});
    }
    activeTicket = '';
    work = new AbortController();
    lastState++;
    fields.disabled = true;
    stop.hidden = false;
    network.replaceChildren();
    output.replaceChildren();
    status.textContent = tr('running');
    let collection, configured;
    try {
      const result = await post(session, body, work.signal);
      if (!available()) return;
      if (notice?.share) {
        const outcome = shareOutcome(body, result);
        status.textContent = tr(outcome);
        if (outcome === 'notShared' && canPreview(notice.items)) output.append(preview(notice.items));
      } else render(result);
      collection = result.collection;
      configured = result.status === 'web_configured';
    } catch (error) {
      if (available() && error.status === 403) forbidden();
      else if (available()) status.textContent = tr(work.signal.aborted ? 'cancelled' : error.body?.status || 'unavailable');
    } finally {
      work = null;
      fields.disabled = blocked;
      stop.hidden = true;
      if (available() && !blocked) {
        await refreshStatus();
        if (collection && available()) library.value = collection;
        if (activeTicket) network.scrollIntoView({ block: 'nearest' });
        else if (configured && !blocked && info?.webProvider && !web.node.hidden) q.focus();
        else status.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  const updateStatus = () => {
    clearTimeout(timer);
    if (focusId !== session) dialog.close();
    else if (!document.hidden && !work && !blocked) void refreshStatus();
  };
  document.addEventListener('visibilitychange', updateStatus);
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', updateStatus);
    if (activeTicket && session === focusId) void post(session, { action: 'decide', ticket: activeTicket, allowNetwork: false }).catch(() => {});
    controller.abort();
    work?.abort();
    dialog.remove();
    if (launcher.isConnected && session === focusId) launcher.focus();
    onClose(blocked);
  }, { once: true });
  fields.disabled = true;
  document.body.append(dialog);
  dialog.showModal();
  void refreshStatus();
}
