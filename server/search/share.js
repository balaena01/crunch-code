// Common projection and permission eligibility for search and read results.
import { MAX_BYTES, isReadDiagnostic, isSourceReason, pageUrl } from './policy.js';
import { tokensOf } from './local.js';
import { expression, fold, relevance } from './terms.js';
import { defaultWebProvider, FREESERP, isHttpStatusLabel, sentenceParts } from './web.js';
import { projectWeb } from './web-excerpts.js';
import { webReferences } from './catalog.js';

const itemLimit = plan => plan.args.limit ?? (plan.name === 'search' ? 10 : Infinity);
const hidden = /[\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\ufffd]/gu;
const markdownLink = /\[([^\[\]\n]{1,256})\]\((https?:\/\/[^()\s]{1,2048})\)/gu;

function cleanText(value) {
  if (typeof value !== 'string' || !value) return '';
  return value.replace(hidden, '').replace(/\s+/gu, ' ').trim().slice(0, 8192);
}

function clipChars(text, limit) {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit).join('').trimEnd();
}

function publicUrl(value) {
  try { return pageUrl(value); } catch { return null; }
}

// Determine whether a request qualifies for unattended execution in EDIT/FULL.
// Saving, crawling, refreshing, crossref, find, and open always require confirmation.
export function publicRequest(plan) {
  if (plan.name === 'read') return !plan.args.save || plan.args.save === 'none';
  return plan.name === 'search' && plan.args.source === 'web' && plan.web === defaultWebProvider();
}

function prose(value) {
  if (!value.includes('](')) return cleanText(value);
  return cleanText(value.replace(markdownLink, (_, label) => label));
}

const boilerplate = /^(?:ホーム|トップページ|メニュー|目次|ページの先頭へ|お問い合わせ|サイトマップ|プライバシーポリシー|利用規約|詳しくはこちら|続きを読む|home|menu|(?:table of )?contents|on this page|back to top|skip to (?:main )?content|contact us|read more|privacy policy|terms of use|all rights reserved)[。.!！:：\s]*$|^(?:©|copyright\b)/iu;
const dateline = /^(?:(?:公開|掲載|更新)日?|(?:last )?updated|published)?[0-9０-９一二三四五六七八九十〇年月日時分秒./:：\s()（）-]+[。.]?$/iu;
const quantity = /[0-9０-９一二三四五六七八九十百千〇]{1,12}(?:[年月日時分秒円件人台本個％%]|[./-]\d{1,2}[./-]\d{1,4}|\s*(?:kg|km|mm|gb|hours?|days?|years?|(?:(?:[kmbt]|thousand|million|billion|trillion)\s+)?(?:tokens|parameters|languages|layers|examples|samples))\b)/iu;
const readQuotes = new WeakMap();

function fitQuote(text, limit) {
  const cleaned = cleanText(text);
  if (!cleaned) return '';
  if (Array.from(cleaned).length <= limit) return cleaned;
  const body = cleaned.replace(/^(?:(?:ご案内|お知らせ|ご参考までに)[：:、]|(?:for your information|as a reminder|please note)[:,])\s*/iu, '');
  if (Array.from(body).length <= limit) return body;
  const short = body.replace(/です。?$/u, '');
  return Array.from(short).length <= limit ? short : '';
}

function quoteGroups(args) {
  const groups = expression(args.q, args.related);
  const source = args.q.normalize('NFKC').replace(/\s+/gu, ' ');
  return groups.map(group => {
    const phrase = group.map(terms => terms[0]).join(' ');
    if (!/^[a-z]+(?: [a-z]+)+$/.test(phrase)) return { group };
    const whole = word => new RegExp('(?<![\\p{Script=Latin}0-9_+#-])' + word + '(?![\\p{Script=Latin}0-9_+#-])', 'u');
    const strict = group.length === 1 || source.includes(phrase.toUpperCase());
    return { group, phrase: whole(phrase), words: strict && group.map(terms => whole(terms[0])) };
  });
}

const qualification = /未定|未確定|要確認|に限る|のみです|限定です|条件付|\b(?:undecided|unconfirmed|pending|only)\b/iu;

function queryQuote(body, groups, hit, chosen, titles) {
  const parts = sentenceParts(body);
  if (!parts.length) parts.push({ index: 0, segment: body });
  const limit = hit.shareLimit || MAX_BYTES;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    while (parts[i + 1] && qualification.test(parts[i + 1].segment.split(/[。！？!?]|\.(?=\s)/u, 1)[0])) i++;
    const checked = cleanText(body.slice(part.index, parts[i].index + parts[i].segment.length));
    if (!checked || titles.has(checked) || (hit.clipped && !/[。！？!?.]$/u.test(checked))) continue;
    let text = fitQuote(checked, limit);
    if (!text || titles.has(text) || boilerplate.test(text) || dateline.test(text) || !/\p{L}/u.test(text)) continue;
    const normalized = fold(text);
    const index = groups.findIndex(({ group, words }) => relevance([group], normalized) &&
      (!words || words.every(word => word.test(normalized))));
    if (index < 0) continue;
    const { group, phrase, words } = groups[index];
    if (group.some(terms => terms.includes(normalized))) continue;
    if (part.qualified) {
      for (const boundary of text.matchAll(/[。！？!?]|\.(?=\s)/gu)) {
        const start = boundary.index + 1;
        if (relevance([group], fold(text.slice(0, start)))) break;
        const tail = text.slice(start).trimStart();
        const key = fold(tail);
        if (group[0].some(term => key.startsWith(term)) && relevance([group], key) &&
            (!words || words.every(word => word.test(key)))) {
          text = tail;
          break;
        }
      }
    }
    const score = (phrase?.test(fold(text)) ? 8 : 0) + (quantity.test(text) ? 4 : 0) + (/[。.!！]$/.test(text) ? 2 : 0);
    if (!chosen || index < chosen.index || (index === chosen.index && score > chosen.score)) {
      chosen = { hit, text, index, score };
    }
  }
  return chosen;
}

export function selectReadQuotes(plan, doc, _links, hits) {
  if (!hits.length) return;
  const titles = new Set((doc.title || '').split(/[|｜]/).map((s) => s.trim()));
  const groups = plan.args.q && quoteGroups(plan.args);
  const scoped = !!(groups || plan.fragment);
  let chosen;
  for (const hit of hits) {
    const lines = scoped ? hit.text.split('\n') : doc.lines;
    let best = 0, scanned = 0, quote = '';
    for (let i = 0; i < Math.min(lines.length, 512); i++) {
      const line = lines[i].trim();
      scanned += line.length;
      if (scanned > 65536) break;
      if (!line || line.length > 8192 || /^#{1,6}\s/.test(line)) continue;
      const body = prose(line).trim();
      if (!body || body === doc.title || boilerplate.test(body)) continue;
      if (groups) {
        chosen = queryQuote(body, groups, hit, chosen, titles);
        continue;
      }
      const parts = sentenceParts(body);
      for (const { segment } of parts.length ? parts : [{ segment: body }]) {
        const sentence = segment.trim();
        if (!/\p{L}/u.test(sentence) || titles.has(sentence) || boilerplate.test(sentence) || dateline.test(sentence)) continue;
        const number = quantity.exec(sentence);
        const score = 1 + (number ? 4 : 0) + (/[。.!！]$/.test(sentence) ? 2 : 0);
        if (score <= best) continue;
        const complete = fitQuote(sentence, hit.shareLimit || MAX_BYTES);
        if (!complete) continue;
        quote = complete;
        best = score;
      }
    }
    if (!groups && quote) readQuotes.set(hit, quote);
  }
  if (chosen) readQuotes.set(chosen.hit, chosen.text);
}

const sourceStatuses = new Set([
  'ok', 'no_match_in_scope', 'web_no_safe_results', 'not_public', 'rate_limited',
  'timeout', 'invalid_document', 'redirect_denied', 'too_large', 'unavailable', 'cancelled',
]);
const observedStatuses = new Set(['ok', 'no_match_in_scope', 'web_no_safe_results']);
const countOf = (value) => Number.isInteger(value) && value >= 0 ? value : 0;
const observedCount = (status, value) => observedStatuses.has(status) && Number.isInteger(value) && value >= 0 ? value : null;

function buildSourceSummary(rows, sharedItems = null, rawItems = null, web = null) {
  if (!Array.isArray(rows) || !rows.length) return undefined;
  const sources = web?.sources || defaultWebProvider().sources;
  const allowed = new Set(sources.map(s => s.provider));
  const sharedUrls = sharedItems ? new Set(sharedItems.map(item => item.url)) : null;
  const matchedShared = sharedUrls && Array.isArray(rawItems)
    ? rawItems.filter(item => sharedUrls.has(item.url))
    : null;
  const out = [];
  for (const row of rows) {
    if (!row || !allowed.has(row.provider) || !sourceStatuses.has(row.status)) continue;
    const shared = matchedShared && row.endpoint
      ? matchedShared.filter(item => item.sources?.some(s => s.endpoint === row.endpoint)).length
      : countOf(row.shared);
    const reason = isSourceReason(row.reason) ? row.reason : undefined;
    const query_sent = typeof row.query_sent === 'boolean' ? row.query_sent : observedStatuses.has(row.status);
    out.push(Object.freeze({
      provider: row.provider, status: row.status, ...(reason ? { reason } : {}), query_sent,
      received: observedCount(row.status, row.received),
      matched: observedCount(row.status, row.matched),
      shared,
    }));
  }
  return out.length ? Object.freeze(out) : undefined;
}

export function statusOnly({ status, network, diagnostic, metaStats, source_summary, web }) {
  if (status === 'not_public' && network === true && isReadDiagnostic(diagnostic)) {
    return { status, network, diagnostic };
  }
  if (network === true && status !== 'local_only' && status !== 'query_not_sent' &&
      status !== 'read_mode_denied' && status !== 'confirmation_expired' &&
      status !== 'invalid_input' && status !== 'budget_too_small') {
    const summary = buildSourceSummary(Array.isArray(metaStats) ? metaStats : source_summary, null, null, web);
    if (summary) return { status, network, source_summary: summary };
  }
  return { status, network };
}

function webBrief(value, limit) {
  if (isHttpStatusLabel(value)) return value.length <= limit ? value : '';
  const text = cleanText(value);
  return Array.from(text).length <= limit ? text : '';
}

export function webFields(url, title, excerpt) {
  return { public: !!publicUrl(url), title: webBrief(title, MAX_BYTES), excerpt: webBrief(excerpt, MAX_BYTES) };
}

export function sharePreview(plan, result) {
  const provider = defaultWebProvider();
  const isMeta = plan.web?.provider === 'meta';
  const isFreeserp = plan.web?.provider === FREESERP.provider && plan.web.endpoint === FREESERP.endpoint;
  if (plan.name === 'search' && result.status === 'ok' && result.scope === 'web' &&
      (isMeta || isFreeserp) && result.items?.length && result.match !== 'no_match_in_scope') {
    const web = result.items.filter(row => row.via !== 'catalog');
    if (web.length === result.items.length) return projectWeb(plan, result, project, itemLimit(plan));
    const first = web.length ? projectWeb(plan, { ...result, items: web }, project, itemLimit(plan)) : null;
    if (first && first.items?.length !== web.length) return first;
    const builtin = plan.web === provider || plan.web === FREESERP;
    if (!builtin || result.web !== plan.web || !result.network || !result.sent_query ||
        plan.args.source !== 'web' || (!web.length && result.web_status !== 'no_match_in_scope')) {
      return first || project(plan, { ...result, items: [] });
    }
    const local = webReferences(plan.args).filter(ref => result.items.some(row =>
      row.via === 'catalog' && row.url === ref.url && row.name === ref.name))
      .slice(0, Math.max(0, (itemLimit(plan)) - web.length));
    return project(plan, { ...result, items: local }, first?.items);
  }
  return project(plan, result);
}

// Validate that the final read source matches the requested URL or followed valid http(s) redirects (up to 5 hops).
export function readSource(plan, source) {
  if (!source || source.requested !== plan.url || !Array.isArray(source.redirects)) return false;
  if (!source.redirects.length) return source.url === plan.url;
  if (source.redirects.length > 5 || source.redirects.at(-1) !== source.url) return false;
  return !!publicUrl(source.url) && source.redirects.every(value => !!publicUrl(value));
}

function fitToBudget(output, item, budget) {
  const fits = () => {
    const json = JSON.stringify(output);
    return tokensOf(json) <= budget && Buffer.byteLength(json) <= MAX_BYTES;
  };
  if (fits()) return true;
  if (!item.excerpt) return false;
  const chars = Array.from(item.excerpt);
  let low = 1, high = chars.length - 1, best = 0;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    item.excerpt = chars.slice(0, mid).join('').trimEnd();
    if (item.excerpt && fits()) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (!best) return false;
  item.excerpt = chars.slice(0, best).join('').trimEnd();
  return fits();
}

function project(plan, result, prior = []) {
  const candidates = plan.name === 'search';
  const rows = candidates ? result.items : result.hits;
  const failure = (status) => ({ status, network: !!result.network });
  if (result.status !== 'ok') return statusOnly(result);
  if (plan.name === 'read' && !readSource(plan, result.source)) return failure('redirect_denied');
  if ((!rows?.length && !prior.length) || result.match === 'no_match_in_scope') {
    return statusOnly({ status: 'no_match_in_scope', network: !!result.network, metaStats: result.metaStats, web: result.web || plan.web });
  }
  const provider = defaultWebProvider();
  const snippets = candidates && result.scope === 'web' && plan.web?.provider === FREESERP.provider &&
    plan.web.endpoint === FREESERP.endpoint;
  const items = [...prior], seen = new Set(prior.map(item => item.url));
  const budget = plan.args.budget ?? 1500;
  let overBudget = false;
  const output = { status: 'ok', network: !!result.network, untrusted: true, items };
  const orderedRows = !candidates && rows.some(row => readQuotes.get(row))
    ? [...rows.filter(row => readQuotes.get(row)), ...rows.filter(row => !readQuotes.get(row))]
    : rows;
  for (const row of orderedRows) {
    if (items.length >= itemLimit(plan)) break;
    const url = publicUrl(row.url);
    if (!url || seen.has(url.href)) continue;
    if (plan.name === 'read' && url.href !== result.source.url) continue;
    const label = candidates ? row.name : row.url === result.source?.url ? result.source.title : row.heading;
    const uniqueDefault = candidates && plan.web?.provider === 'meta' && plan.web.sources.includes(FREESERP) &&
      row.sources?.length === 1 && row.sources[0].endpoint === FREESERP.endpoint && row.source === FREESERP.endpoint;
    const standard = (snippets || uniqueDefault) && row.via === FREESERP.provider;
    const title = (standard ? webBrief(label, MAX_BYTES) : clipChars(cleanText(label), MAX_BYTES)) || url.hostname;
    let excerpt = '';
    if (candidates) {
      excerpt = standard && row.excerpt ? webBrief(row.excerpt, MAX_BYTES) : '';
    } else {
      const selected = readQuotes.get(row);
      const raw = selected || prose(row.text || '');
      excerpt = clipChars(cleanText(raw), row.shareLimit || MAX_BYTES);
    }
    if (!candidates && !excerpt) continue;
    const catalog = (snippets || plan.web === provider) && row.via === 'catalog';
    const item = { title, url: url.href, ...(excerpt ? { excerpt } : {}),
      ...(catalog ? { via: 'catalog', requires_read: true } : {}), verified_body: !candidates };
    items.push(item);
    const ok = candidates
      ? (tokensOf(JSON.stringify(output)) <= budget && Buffer.byteLength(JSON.stringify(output)) <= MAX_BYTES)
      : fitToBudget(output, item, budget);
    if (!ok) {
      items.pop();
      overBudget = true;
      continue;
    }
    Object.freeze(item);
    seen.add(url.href);
  }
  if (!items.length) return failure(overBudget ? 'budget_too_small' : 'no_match_in_scope');
  Object.freeze(items);
  if (candidates && result.scope === 'web' && plan.web === provider &&
      result.network === true && Array.isArray(result.metaStats)) {
    const summary = buildSourceSummary(result.metaStats, items, result.items, plan.web);
    if (summary) {
      const withSummary = { ...output, source_summary: summary };
      const json = JSON.stringify(withSummary);
      if (tokensOf(json) <= budget && Buffer.byteLength(json) <= MAX_BYTES) {
        return Object.freeze(withSummary);
      }
    }
  }
  return Object.freeze(output);
}
