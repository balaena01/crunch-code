// Local-only viewer. Never use the chat renderer, chat draft or a remote link preview for a search result.
import { api } from './api.js';
import { focusId } from './app-state.js';
import { lang, t } from './i18n.js';

const tr = (key, args) => t(`ext.search.${key}`, args);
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
function disclosure(notice, decide) {
  const card = el('section', null, 'cs-confirm');
  if (notice.local) {
    card.append(el('strong', tr('agentRequest') + ' · ' + tr(notice.tool)), el('p', tr('localRequest')),
      group(button('decline', () => decide(notice.ticket, false, false)),
        button('allowLocal', () => decide(notice.ticket, false, false, false, true), 'cs-primary')));
    return card;
  }
  card.append(el('strong', tr(notice.actor === 'page' ? 'pending' : 'agentRequest')),
    el('p', tr(notice.tool === 'search' ? (notice.query ? 'crossref' : 'refresh') : notice.tool) + ' · ' + tr('seconds', { n: notice.seconds })),
    el('b', tr('destination') + ' · ' + notice.host));
  for (const url of notice.urls) card.append(el('code', url));
  if (notice.pages) {
    card.append(el('code', notice.path), el('p', tr('bounds', { n: notice.pages, d: notice.depth })));
    if (notice.full) card.append(el('small', tr('includesFull')));
  }
  if (notice.unregistered) card.append(el('p', tr('unregistered')));
  if (notice.query) card.append(el('p', tr('query')), el('pre', notice.query), el('small', tr('paperTerms')));
  else card.append(el('p', tr('noQuery')));
  const storage = check('saveApproval');
  const allow = button('accept', () => decide(notice.ticket, true, notice.save && storage.input.checked), 'cs-primary');
  if (notice.save) {
    card.append(storage.label);
    allow.disabled = true;
    storage.input.onchange = () => { allow.disabled = !storage.input.checked; };
  } else card.append(el('small', tr('temporary')));
  const actions = group(button('decline', () => decide(notice.ticket, false, false)));
  if (notice.save) actions.append(button('once', () => decide(notice.ticket, true, false, true)));
  actions.append(allow);
  card.append(actions);
  return card;
}

export function mountSearch(input) {
  const bar = input?.closest?.('.composer')?.querySelector('.input-tools');
  if (!bar || document.getElementById('btn-crunch-search')) return;
  function makeLauncher(id) {
    const node = button('button', () => {
      if (!focusId) { node.title = tr('session_unavailable'); return; }
      const session = focusId;
      pause();
      openSearch(session, node, (forbidden) => {
        blocked = forbidden && session === focusId;
        if (blocked) show(0, !gm.hidden);
        else void poll();
      });
    }, 'tool-btn');
    node.id = id;
    node.title = tr('title');
    node.setAttribute('aria-haspopup', 'dialog');
    node.setAttribute('aria-live', 'polite');
    return node;
  }
  const launcher = makeLauncher('btn-crunch-search');
  bar.querySelector('#btn-voice')?.after(launcher);
  if (!launcher.isConnected) bar.prepend(launcher);
  const gm = makeLauncher('btn-crunch-search-gm');
  gm.hidden = true;
  document.getElementById('qtabs')?.after(gm);
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = new URL('../search.css', import.meta.url).href;
  document.head.append(css);
  let current = null, timer, version = 0, blocked = false;
  function pause() {
    clearTimeout(timer);
    version++;
  }
  function show(count, master) {
    gm.hidden = !master;
    for (const node of [launcher, gm]) {
      if (node.dataset.pending === String(count)) continue;
      node.dataset.pending = String(count);
      node.textContent = count ? tr('pendingN', { n: count }) : tr('button');
      node.title = count ? node.textContent : tr('title');
    }
  }
  // A new tab has no record of which session enabled AI. Poll counts only, never queries or tickets.
  async function poll() {
    pause();
    const session = focusId;
    if (current !== session) {
      current = session;
      blocked = false;
      show(0, false);
      document.querySelector('dialog.cs-panel')?.close();
    }
    if (!session || blocked || document.hidden || document.querySelector('dialog.cs-panel')) return;
    const check = version;
    let active = false;
    try {
      const result = await post(session, { action: 'pending' });
      if (session !== focusId || check !== version) return;
      show(result.count || 0, result.gm);
      active = result.enabled || result.count;
    } catch (error) {
      if (session !== focusId || check !== version) return;
      blocked = error.status === 403;
      if (blocked) show(0, !gm.hidden);
    } finally {
      if (check === version && !blocked && !document.hidden) timer = setTimeout(poll, checkDelay(active));
    }
  }
  // applySessionIdentity updates this label on focus changes. Only read focusId, never the label.
  const observer = new MutationObserver(() => { if (current !== focusId) void poll(); });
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
  const heading = el('small'), status = el('p'), output = el('div'), network = el('div'), waiting = el('div');
  status.setAttribute('role', 'status');
  const audit = el('details'), log = el('div');
  audit.append(el('summary', tr('audit')), log);
  const controller = new AbortController();
  let work, info, timer, pendingIds = '', activeTicket = '', lastState = 0, blocked = false;
  const available = () => dialog.open && session === focusId;
  const stop = button('stop', () => work?.abort());
  const search = (refresh) => invoke('search', { q: q.value, source: source.value, ...(refresh ? { refresh } : {}),
    related: related.input.checked && !related.input.disabled, lang });
  const docArgs = () => ({
    ...(within.value.trim() ? { q: within.value.trim() } : {}), mode: notes.input.checked ? 'notes' : 'passages',
    save: keep.input.checked ? 'session' : 'none', related: related.input.checked,
  });
  const read = button('read', () => invoke('read', { url: url.value.trim(), ...docArgs() }));
  const crawl = button('crawl', () => invoke('crawl', { url: url.value.trim(), ...docArgs() }));
  const update = button('refresh', () => search(true));
  function limitSource() {
    const head = q.value.trim().split(/\s+/, 1)[0].toLowerCase();
    const paper = source.value === 'crossref' || (source.value === 'auto' && info?.paperPrefixes?.includes(head));
    update.disabled = !!info?.readOnly || paper || source.value === 'web';
    related.input.disabled = paper;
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
  const tools = group(source, q, button('button', () => search(false), 'cs-primary'));
  stop.hidden = true;
  fields.append(el('p', tr('intro')), tools, el('small', tr('hint')), group(update, related.label), group(url, read, crawl),
    el('small', tr('range')), group(within, notes.label), el('small', tr('syntax')), keep.label,
    group(library, find, clear), enabled.label, el('small', tr('privacy')));
  dialog.append(group(el('h2', tr('title')), heading, button('close', () => dialog.close())), waiting,
    fields, group(status, stop), network, output, audit);
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key !== 'Enter' || event.isComposing || work) return;
    if (event.target === q) search(false);
    if (event.target === url) read.click();
    if (event.target === within) {
      if (library.value) find.click();
      else if (url.value) read.click();
    }
  });
  enabled.input.onchange = () => perform({ action: 'tools', enabled: enabled.input.checked });
  function invoke(tool, args) { return perform({ action: 'invoke', tool, args }); }
  function decide(ticket, allowNetwork, allowSave, transient = false, allowLocal = false) {
    if (work || !available()) return;
    if (ticket === activeTicket) activeTicket = '';
    return perform({ action: 'decide', ticket, allowNetwork, allowSave, transient, allowLocal });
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
      if (r.status !== 'ok') { fields.disabled = true; status.textContent = tr(r.status); return; }
      active = r.enabled || r.pending.length;
      info = r;
      fields.disabled = !!work;
      enabled.input.checked = r.enabled;
      enabled.input.disabled = r.readOnly && !r.enabled;
      heading.textContent = tr('index', { n: r.count, date: r.version }) + (r.readOnly ? ' · ' + tr('offline') : '');
      for (const node of [read, crawl, keep.input]) node.disabled = r.readOnly;
      limitSource();
      if (activeTicket && !r.pending.some((p) => p.ticket === activeTicket)) {
        activeTicket = '';
        network.replaceChildren();
        status.textContent = tr('confirmation_expired');
      }
      const other = r.pending.filter((p) => p.ticket !== activeTicket);
      const keys = other.map((p) => p.ticket).join(',');
      if (keys !== pendingIds) {
        waiting.replaceChildren(...other.map((p) => disclosure(p, decide)));
        pendingIds = keys;
      }
      const current = library.value;
      library.replaceChildren(...r.library.map((item) => new Option(date(item.fetched) + ' · ' + item.url, item.collection)));
      if (!r.library.length) library.add(new Option(tr('empty'), ''));
      else if (r.library.some((item) => item.collection === current)) library.value = current;
      library.disabled = find.disabled = clear.disabled = !r.library.length;
      log.replaceChildren(...r.audit.map((entry) => el('code', [date(entry.at), tr(entry.type), entry.host || tr('otherHost'),
        tr(entry.status || 'running'), entry.ms != null ? entry.ms + ' ms' : '', entry.bytes != null ? entry.bytes + ' B' : ''].filter(Boolean).join(' · '))));
    } catch (error) {
      if (!available() || version !== lastState) return;
      if (error.status === 403) forbidden();
      else status.textContent = tr('unavailable');
    } finally {
      if (available() && version === lastState && !blocked && !document.hidden) timer = setTimeout(updateStatus, checkDelay(active));
    }
  }

  function render(result) {
    status.textContent = tr(result.status) + (result.match === 'no_match_in_scope' ? ' · ' + tr(result.match) : '');
    if (result.notice) {
      activeTicket = result.notice.ticket;
      network.append(disclosure(result.notice, decide));
      network.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (result.requests != null) output.append(el('small', tr('network', { n: result.requests })));
    else if (result.network === false) output.append(el('small', tr('local')));
    if (result.suggested) output.append(el('p', tr('suggested')));
    if (result.updated != null) output.append(el('p', tr('updated', { n: result.updated }) + ' · ' + date(result.checked)));
    if (result.reasons?.length) output.append(el('p', result.reasons.map((reason) => tr(reason)).join(' · ')));
    if (result.retryAt) output.append(el('p', result.retryAt > 253402300799999
      ? tr('retryLong') : tr('retryAt', { time: date(result.retryAt) })));
    if (result.untrusted || result.hits?.some((hit) => hit.untrusted)) output.append(el('small', tr('untrusted')));
    for (const item of result.items || []) {
      const row = el('article');
      const use = button('read', () => { url.value = item.url; read.click(); });
      use.disabled = !!info?.readOnly;
      const choose = button('select', () => { url.value = item.url; within.focus(); });
      row.append(group(el('strong', item.name), el('small', [item.lang, tr('via.' + item.via)].filter(Boolean).join(' · ')), choose, use),
        el('code', item.url), el('small', tr('unknown')), el('code', tr('from') + ' · ' + item.source));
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

  async function perform(body) {
    if (work || !available() || blocked) return;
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
    let collection;
    try {
      const result = await post(session, body, work.signal);
      if (!available()) return;
      render(result);
      collection = result.collection;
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
        status.scrollIntoView({ block: 'nearest' });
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
    if (activeTicket) void post(session, { action: 'decide', ticket: activeTicket, allowNetwork: false }).catch(() => {});
    controller.abort();
    work?.abort();
    dialog.remove();
    launcher.focus();
    onClose(blocked);
  }, { once: true });
  fields.disabled = true;
  document.body.append(dialog);
  dialog.showModal();
  refreshStatus().then(() => { if (available()) q.focus(); });
}
