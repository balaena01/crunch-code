// Each member keeps its own host-bound Request, prerequisites and transport budget.
import { sharePreview, webFields } from './share.js';
import { focusedWebItems, matchesRequired, rank, weakOnly, webIntent } from './relevance.js';
import { pageResult } from './local.js';
import { webReferences } from './catalog.js';
import { defaultWebProvider } from './web.js';
import { isSourceReason } from './policy.js';

export async function searchMeta(plan, signal, deadline, now, run) {
  const group = new AbortController();
  const cancel = () => group.abort(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const timer = setTimeout(() => group.abort('timeout'), Math.max(0, deadline - now()));
  try {
    const results = await Promise.all(plan.parts.map(part => run(part, group.signal, deadline)));
    return merge(plan, results, now());
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    group.abort();
  }
}

function merge(plan, results, checked) {
  const groups = new Map(), metaStats = [];
  const intent = webIntent(plan.query);
  const project = items => sharePreview(plan, { status: 'ok', network: true, scope: 'web', items }).items || [];
  const year = new Date(checked).getUTCFullYear();
  const order = (rows, limit) => rank(intent, rows, limit, (item, prior) =>
    project([...prior, item]).find(v => v.url === item.url)?.excerpt, year);
  for (const [i, result] of results.entries()) {
    const { provider, endpoint } = plan.parts[i].web;
    const source = { provider, endpoint };
    const status = result.match || result.status;
    const observed = ['ok', 'no_match_in_scope', 'web_no_safe_results'].includes(status) && Number.isInteger(result.received);
    const received = observed ? result.received : null;
    const reason = isSourceReason(result.reason) ? result.reason : undefined;
    const query_sent = result.sent_query === true || (result.sent_query !== false && observed);
    const stat = { ...source, status, ...(reason ? { reason } : {}), query_sent, received, matched: observed ? 0 : null };
    metaStats.push(stat);
    if (stat.status !== 'ok') continue;
    const seen = new Set();
    for (const [position, row] of result.items.entries()) {
      const pairKey = row.url + '\0' + (row.name || '');
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      if (!groups.has(row.url)) groups.set(row.url, []);
      groups.get(row.url).push({ row, position, source, stat });
    }
  }

  const ranked = [];
  for (const entries of groups.values()) {
    const variants = [];
    for (const { row, position, source, stat } of entries) {
      // A duplicate may carry a conflicting title or a stricter policy.
      // Never stitch fields together or move an excerpt between indexes.
      const item = { ...row, sources: [source] };
      const [visible] = project([item]);
      if (!visible) continue;
      if (!matchesRequired(intent, visible)) {
        stat.unmatched = true;
        continue;
      }
      stat.safe = true;
      item.name = visible.title;
      const label = visible.title === new URL(visible.url).hostname ? '' : visible.title;
      variants.push({ item, index: position, label, excerpt: visible.excerpt, home: Boolean(label) && item.homepage_hint });
    }
    if (!variants.length) continue;
    const uniqueSources = [];
    const seenEndpoints = new Set();
    for (const v of variants) {
      const src = v.item.sources[0];
      if (!seenEndpoints.has(src.endpoint)) {
        seenEndpoints.add(src.endpoint);
        uniqueSources.push({ src, index: v.index });
      }
    }
    const multiSource = uniqueSources.length > 1;
    const cleaned = variants.map((v) => {
      if (!multiSource || !v.item.excerpt) return v;
      const stripped = { ...v.item };
      delete stripped.excerpt;
      return { ...v, item: stripped, excerpt: undefined };
    });
    const best = order(cleaned.map(v => ({ ...v })), 1)[0];
    const winner = cleaned.find(v => v.item === best);
    best.sources = uniqueSources.map(entry => entry.src);
    // Reciprocal ranks break relevance ties across distinct sources without overriding an exact name.
    winner.index = -uniqueSources.reduce((sum, entry) => sum + 1 / (10 + entry.index), 0);
    ranked.push(winner);
  }
  const limit = plan.args.limit || 10;
  const ordered = intent.active
    ? order(ranked, ranked.length)
    : ranked.sort((a, b) => Number(b.home) - Number(a.home) || a.index - b.index).map(row => row.item);
  const visible = ordered.map(row => project([row])[0]);
  const focused = focusedWebItems(intent, visible);
  const weak = weakOnly(intent, focused);
  const keep = weak ? new Set() : new Set(focused.map(item => item.url));
  const surviving = ordered.filter(row => keep.has(row.url));
  const items = surviving.slice(0, limit);
  // Count matched URLs before applying limit, and displayed URLs after limit.
  // Keep received/matched as null for failed sources so unobserved failures are never confused with 0 hits.
  for (const stat of metaStats) {
    if (stat.received !== null) {
      stat.matched = surviving.filter(item => item.sources?.some(s => s.endpoint === stat.endpoint)).length;
      if (stat.status === 'ok' && !stat.matched) {
        stat.status = (stat.unmatched || stat.safe) ? 'no_match_in_scope' : 'web_no_safe_results';
      }
    }
    if (stat.status === 'no_match_in_scope') stat.reason = stat.received === 0 ? 'empty' : 'filtered_match';
    else if (stat.status === 'web_no_safe_results') stat.reason = 'filtered_unsafe';
    else if (stat.status === 'ok') delete stat.reason;
    else if (!stat.reason) {
      if (stat.status === 'timeout') stat.reason = 'deadline';
      else if (stat.status === 'unavailable') stat.reason = 'network';
    }
    delete stat.unmatched;
    delete stat.safe;
  }
  const failures = metaStats.filter(s => !['ok', 'no_match_in_scope', 'web_no_safe_results'].includes(s.status));
  const requests = results.reduce((n, r) => n + r.requests, 0);
  const sent_query = results.some(r => r.sent_query);
  const sharedUrls = items.length ? new Set(project(items).map(item => item.url)) : new Set();
  const sharedItems = items.filter(item => sharedUrls.has(item.url));
  let web_status;
  const blocked = results.some(r => r.supplementBlocked);
  if (!failures.length && !blocked && plan.web === defaultWebProvider() && plan.args.source === 'web' && items.length < limit) {
    const empty = !items.length;
    const eligible = empty
      ? metaStats.every(s => s.status === 'no_match_in_scope' && s.received === 0)
      : sharedItems.length === items.length;
    if (eligible) {
      const extra = webReferences(plan.args).filter(row => !groups.has(row.url) &&
        webFields(row.url, row.name, '').public).slice(0, limit - items.length);
      if (extra.length) {
        items.push(...extra);
        if (empty) web_status = 'no_match_in_scope';
      }
    }
  }
  const status = items.length ? 'ok' : failures.length ?
    (failures.length === results.length && failures.every(s => s.status === failures[0].status) ? failures[0].status : 'unavailable') :
    metaStats.some(s => s.status === 'web_no_safe_results') ? 'web_no_safe_results' : 'no_match_in_scope';
  return pageResult({ status, scope: 'web', web: plan.web, checked, items, untrusted: true,
    network: requests > 0, requests, sent_query, metaStats: displayedStats(metaStats, items, sharedItems),
    ...(web_status ? { web_status } : {}),
    ...(failures.length && failures.length < results.length ? { partial: true } : {}) });
}

export function displayedStats(stats, items, sharedItems = items) {
  return Object.freeze(stats.map(stat => {
    const count = items.filter(item => item.sources?.some(s => s.endpoint === stat.endpoint)).length;
    const shared = sharedItems.filter(item => item.sources?.some(s => s.endpoint === stat.endpoint)).length;
    return Object.freeze({ ...stat, count, shared });
  }));
}
