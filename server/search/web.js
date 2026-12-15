// Only explicit web searches use the default. A local miss never authorizes a network request.
import { codeOf, fail, indexOrigin, pageUrl, plain, sensitive } from './policy.js';
import { analyze, rank, weakOnly } from './relevance.js';
import { webReferences } from './catalog.js';

const GLOBAL = Object.freeze({ provider: 'freeserp', endpoint: 'https://freeserp.ai/api.php' });
const WIBY = 'https://wiby.me/json/';
// A private suffix can follow a non-ASCII host label in Japanese text.
const privateTarget = /(?:\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:localhost|localdomain)\b|\.(?:local|internal|intranet|lan|corp|ts\.net|arpa|onion|home|alt|test|invalid|example)\b)/i;

export function defaultWebProvider() {
  return GLOBAL;
}

export function webProvider({ provider, origin, engine, permitted }) {
  if (provider === 'off') return null;
  if (provider === 'auto') return defaultWebProvider();
  if (provider === 'wiby') return Object.freeze({ provider, endpoint: WIBY });
  if (provider !== 'searxng' || permitted !== true) fail('invalid_input');
  // One operator-approved index. No list of public instances, credentials, paths or configurable query parameters.
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(plain(engine, 40)) || engine !== engine.trim()) fail('invalid_input');
  const site = indexOrigin(origin);
  return Object.freeze({ provider, endpoint: site + '/search', config: site + '/config', engine });
}

export function planWeb(plan, web = defaultWebProvider()) {
  // null is the user's explicit OFF. It must survive default-argument handling.
  if (!web) fail('provider_not_configured');
  if (plan.args.refresh || plan.args.related) fail('invalid_input');
  const query = plain(plan.args.q);
  // Check compatibility characters too. Never turn a search operator into a redirect, language or engine change.
  const value = plain(query.normalize('NFKC').replace(/。/g, '.'));
  const words = web.provider === 'freeserp' ? value.replace(/[・、「」『』]/g, ' ').replace(/\?$/, '') : value;
  if (!/[\p{L}\p{N}]/u.test(words) || /[^\p{L}\p{M}\p{N} ._+#'’-]/u.test(words) || privateTarget.test(value)) {
    fail('web_keywords_only');
  }
  // Build the exact URL once for both the approval card and the request. Send the original words.
  const u = new URL(web.endpoint);
  u.searchParams.set('q', query);
  if (web.provider === 'freeserp') {
    // The default index is site profiles with generated summaries. Request only the full web index.
    u.searchParams.set('index', 'web');
    const intent = analyze(query, { forRequest: true });
    // A kana name is already distinctive. An implicit language filter can exclude
    // a multilingual or unclassified page containing that exact name.
    const allLanguages = !plan.args.lang && intent.single && intent.focus.length;
    const lang = !allLanguages && /[ぁ-ヿ一-鿿]/u.test(value) ? 'ja' : plan.args.lang;
    if (lang) u.searchParams.set('lang', lang);
    const recent = /最新|速報|直近|新着|本日|今週|\b(?:latest|recent|today)\b/iu.test(value);
    if (recent && !/\d{4}年|\d{4}[.-]\d{1,2}/.test(value)) u.searchParams.set('fresh', '1');
    // One request, unchanged keywords and explicit limits. Only widen the internal
    // candidate pool for focused requests. Screen and sharing budgets stay fixed.
    const pool = intent.focus.length || intent.required.length || recent ? 20 : 10;
    u.searchParams.set('size', String(plan.args.limit || pool));
  } else if (web.provider === 'searxng') {
    u.searchParams.set('format', 'json');
    u.searchParams.set('engines', web.engine);
  } else if (web.provider !== 'wiby') fail('invalid_input');
  return { ...plan, network: true, web, host: u.hostname, query, webUrl: u.href, ttl: 30000 };
}

function titleOf(value, fallback) {
  if (typeof value !== 'string' || value.length > 512) return fallback;
  const text = value.replace(/&amp;/g, '&').replace(/&#(?:39|x27);/gi, "'").replace(/&quot;/g, '"');
  if (/[<>]|&(?:#\d+|#x[0-9a-f]+|lt|gt);/i.test(text)) return fallback;
  try { return plain(text, 512) || fallback; } catch { return fallback; }
}

// Match the original field only. A space separates a status label from a URI.
export const isHttpStatusLabel = value => typeof value === 'string' && /^HTTP: [1-5][0-9]{2}$/i.test(value);

// Only the search engine's own plain snippet is eligible. Inspect the entire value before
// clipping, including compatibility characters. Drop the field rather than attempting repairs.
export function webExcerpt(text) {
  if (typeof text !== 'string' || text.length > 4096) return '';
  const value = text.normalize('NFKC');
  const addresses = value.replace(/。/g, '.');
  // Only a leading protocol version in a status line can contain a slash.
  // Inspect the original text for every other hazard and return it verbatim.
  if (value.includes('/') && !/^HTTP\/\d{1,2}(?:\.\d{1,2})? +\d{3}(?: +[a-z]+)*[.]?$/i.test(value)) return '';
  if (/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\ufffd]/u.test(text) ||
      /[<>@\\`*_\[\]~|{}]|&(?:#\d+|#x[\da-f]+|[a-z]\w*);|%[\da-f]{2}|(?:^|\s)#{1,6}\s/iu.test(value) ||
      /(?:\b(?:token|password|passwd|secret|authorization|cookie|api[- ]?key|bearer|sessionid)\b|パスワード|秘密鍵|アクセストークン|APIキー|[a-z\d-]{32,})/iu.test(value) ||
      (/https?:/iu.test(value) && !isHttpStatusLabel(text)) ||
      /(?:\b(?:auth|key|csrf|session|signature|passcode)\s*[:=]|(?:javascript|data|file|mailto):|\bwww\.|(?:\d{1,3}\.){3}\d{1,3}|\d(?:[ ()-]*\d){9})/iu.test(value) ||
      privateTarget.test(addresses) || sensitive(addresses)) return '';
  const plainText = text.trim().replace(/\p{Zs}+/gu, ' ');
  return /[\p{L}\p{N}]/u.test(plainText) ? plainText : '';
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
function clip(text, limit) {
  if (text.length <= limit) return text;
  const edge = graphemes?.segment(text).containing(limit);
  if (edge) return text.slice(0, edge.index);
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
}

const missing = value => value == null || (typeof value === 'string' && !value.trim());
const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'sentence' }) : null;
const transition = /^(?:ただし|但し|しかし|なお|それ|この場合|一方|ところが|実際は|例外|(?:except|however|but|unless|instead|only|yet)\b)/iu;
const qualification = /訂正|撤回|中止|延期|休[み業館園場止診校演]|閉[館店鎖場]|禁止|不可|ません|ない|対象外|取り消し|取消|除く|限り|\b(?:no|not|never|except|excluding|unless|closed|closure|shut|cancelled|canceled|postponed|correction|limited|restricted|unavailable)\b|n['’]t\b/iu;

// Keep qualifications attached to the preceding statement at both budget
// boundaries. Each part is a contiguous span of the checked source.
export function sentenceParts(text) {
  const parts = [];
  for (const { index, segment } of sentences?.segment(text) || []) {
    const previous = parts.at(-1);
    if (previous && (transition.test(segment.trimStart()) || qualification.test(segment))) {
      previous.segment = text.slice(previous.index, index + segment.length);
      previous.qualified = true;
    } else parts.push({ index, segment });
  }
  return parts;
}

// The complete value has passed both screens. Never let the character or
// word cap turn a qualification or a price into a different statement.
function boundedExcerpt(text) {
  const fits = value => value.length <= 140 && value.split(' ', 26).length <= 25;
  if (fits(text)) return text;
  let chosen = '', pastLimit = false;
  for (const { segment, index } of sentenceParts(text)) {
    const end = index + segment.trimEnd().length;
    if (!pastLimit && fits(text.slice(0, end))) {
      chosen = text.slice(0, end);
      continue;
    }
    pastLimit = true;
    // A self-contained later sentence can carry a date, time or quantity
    // missing from a generic introduction. Never expose a mid-sentence tail.
    const part = segment.trim();
    if (!fits(part) || !/[。！？!?.]$/u.test(part) || !/\p{L}/u.test(part)) continue;
    if (!chosen || /[\p{N}一二三四五六七八九十〇]+(?:[年月日時分円]|:\d)/u.test(part)) return webExcerpt(part);
  }
  return webExcerpt(chosen);
}

const capped = (text, max) => Array.from(text).length >= max || text.split(' ').length >= 25;

// All rows in a group have already passed pageUrl and have the same complete
// href. A restriction on any occurrence rules out snippets for this source.
function globalFields(url, rows, allow, check) {
  const permitted = allow && !rows.some(row => row.robots || row.source?.robots);
  let name = '', excerpt = '', visibleTitle = '', visibleExcerpt = '';
  for (const row of rows) {
    const first = row === rows[0];
    const parsed = titleOf(row.title, '');
    const title = isHttpStatusLabel(parsed) && parsed !== row.title ? '' : parsed;
    const text = permitted ? webExcerpt(row.snippet) : '';
    const full = check(url.href, title, text);
    const label = full.title ? clip(title, 180) : '';
    const short = full.excerpt ? boundedExcerpt(text) : '';
    const visible = check(url.href, label, short);
    // Never compare hidden tails or infer equality from a capped prefix.
    if (!first && (row.url !== rows[0].url || !visible.public || row.robots || row.source?.robots ||
        (!missing(row.title) && !visible.title) || (permitted && !missing(row.snippet) && !visible.excerpt) ||
        (visibleTitle && visible.title && (visibleTitle !== visible.title || capped(visibleTitle, 100))) ||
        (visibleExcerpt && visible.excerpt && (visibleExcerpt !== visible.excerpt || capped(visibleExcerpt, 140))))) continue;
    if (!name && visible.title && (first || missing(rows[0].title))) {
      name = label;
      visibleTitle = visible.title;
    }
    if (!excerpt && visible.excerpt && (first || missing(rows[0].snippet))) {
      excerpt = short;
      visibleExcerpt = visible.excerpt;
    }
    if (!visible.public || (name && (excerpt || !permitted))) break;
    // A rejected field is not a blank waiting for a replacement.
    if (first && ((!visibleTitle && !missing(row.title)) ||
        (permitted && !visibleExcerpt && !missing(row.snippet)))) break;
  }
  return { name: name || url.hostname, ...(excerpt ? { excerpt } : {}) };
}

// This is a navigation hint, never evidence of ownership.
function homepageHint(url, title, query) {
  if (!/^\/(?:(?:ja|en)(?:-[a-z]{2})?\/?)?(?:index\.html?)?$/i.test(url.pathname)) return false;
  const fold = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const term = fold(query.replace(/(?:公式(?:ホームページ|サイト|ページ)?|\bofficial(?:\s+(?:web)?site)?\b)/gi, ''));
  if (term.length < 2 || /(?:非公式|ファンサイト|\bunofficial\b|\bfan\s*site\b)/i.test(title)) return false;
  const label = fold(title);
  const site = url.hostname.replace(/^www\./, '').split('.')[0];
  return label === term || (label.includes(term) && (fold(site) === term || /公式|\bofficial\b/i.test(title)));
}

function selectCandidates(plan, items, limit, sharing, checked) {
  const navigation = () => {
    items.sort((a, b) => Number(b.homepage_hint) - Number(a.homepage_hint));
    return { items: items.slice(0, limit) };
  };
  if (!items.length || !sharing) return navigation();

  const intent = analyze(plan.query);
  const project = list => sharing.sharePreview(plan, { status: 'ok', network: true, scope: 'web', items: list });
  const rows = items.map((item, index) => {
    const visible = project([item]).items?.[0];
    const url = visible && new URL(visible.url);
    const label = visible && visible.title !== url.hostname ? visible.title : '';
    // At either title boundary in share.js an unseen suffix could negate a hint.
    // Use only projected text, including when deciding whether to suppress a hint.
    const home = !!label && !capped(label, 100) && homepageHint(url, label, plan.query);
    item.homepage_hint = home;
    return { item, index, label, home, excerpt: visible?.excerpt };
  });
  if (!intent.active) return navigation();
  const remaining = (item, prefix) => project([...prefix, item]).items?.find(v => v.url === item.url)?.excerpt;
  const selected = rank(intent, rows, limit, remaining, new Date(checked).getUTCFullYear()).slice(0, limit);
  // Leave the original leads on screen. The existing match signal prevents sharing
  // a list that only names another product, model or date as if it matched the request.
  const projected = project(selected);
  const weak = projected.status === 'no_match_in_scope' || weakOnly(intent, projected.items);
  return { items: selected, ...(weak ? { match: 'no_match_in_scope' } : {}) };
}

function supplement(plan, data, groups, selected, limit, sharing) {
  const room = Math.min(3, limit) - selected.items.length;
  if (room <= 0 || selected.match || data.error || data.errors?.length ||
      data.partial || data.unresponsive_engines?.length) return;
  const empty = data.results.length === 0;
  if (empty ? (data.total != null && data.total !== 0) : !selected.items.length) return;
  const extra = webReferences(plan.args).filter(row => !groups.has(row.url) &&
    sharing.webFields(row.url, row.name, '').public).slice(0, room);
  if (!extra.length) return;
  // A restriction on snippets alone still permits independent catalog labels.
  // If any existing lead was withheld, leave the original decision intact.
  if (!empty) {
    const prior = sharing.sharePreview(plan, { status: 'ok', scope: 'web', network: true, items: selected.items });
    if (prior.items?.length !== selected.items.length) return;
  }
  selected.items.push(...extra);
  if (empty) selected.web_status = 'no_match_in_scope';
}

export async function searchWeb(plan, request) {
  const { web, query } = plan;
  const wiby = web.provider === 'wiby';
  const managed = web.provider === 'searxng';
  if (managed) {
    // SearXNG can fall back to configured categories when an engine is missing or locked.
    // Check the public inventory without a query on every approval. Never expose its contents.
    try {
      const config = await request.searchJson(new URL(web.config));
      const engines = config?.engines;
      if (!Array.isArray(engines) || engines.length !== 1 || engines[0]?.enabled !== true || engines[0].name !== web.engine) {
        return { status: 'web_index_unconfirmed', sent_query: false };
      }
    } catch (e) {
      return { status: 'web_index_unconfirmed', sent_query: false, reasons: [codeOf(e)] };
    }
  }
  const { data, excerptsAllowed } = await request.searchJson(new URL(plan.webUrl), { withPolicy: true });
  if (web.provider === 'freeserp') {
    // The service may answer a web request with site profiles during an outage. Never use or retry them.
    if (data?.engine_fallback || data?.ok === false) fail('unavailable');
    if (data?.ok !== true || data.index !== 'web' || (data.query != null && data.query !== query)) fail('invalid_document');
  }
  const records = wiby ? data : data?.results;
  if (!Array.isArray(records)) fail('invalid_document');
  if (managed && data.unresponsive_engines?.length) fail('unavailable');
  const groups = new Map();
  for (const row of records.slice(0, 50)) {
    if (!row || typeof row !== 'object') continue;
    if (managed && ((row.engine && row.engine !== web.engine) ||
        (Array.isArray(row.engines) && row.engines.some((name) => name !== web.engine)))) fail('invalid_document');
    if (web.provider === 'freeserp' && ((row.index != null && row.index !== 'web') ||
        (row.source_index != null && row.source_index !== 'web') ||
        (row.source?.index != null && row.source.index !== 'FreeSerp Global'))) fail('invalid_document');
    const raw = wiby ? row.URL : row.url;
    let url;
    try { url = pageUrl(raw); } catch { continue; }
    if (/\/\.{1,2}(?:\/|#|$)/.test(raw)) continue;
    if (!groups.has(url.href)) groups.set(url.href, { url, rows: [] });
    groups.get(url.href).rows.push(row);
  }
  const items = [];
  // share.js also uses the provider definition here. Load its projection at call time.
  const sharing = web.provider === 'freeserp' ? await import('./share.js') : null;
  const permitted = sharing && excerptsAllowed && !data.robots && !data.source?.robots;
  for (const { url, rows } of groups.values()) {
    // No page text, site summaries, highlighted markup, images, or raw search responses.
    const fields = sharing ? globalFields(url, rows, permitted, sharing.webFields) :
      { name: clip(titleOf(wiby ? rows[0].Title : rows[0].title, url.hostname), 180) };
    items.push({ ...fields, url: url.href, source: web.endpoint, via: web.provider, verified_body: false,
      homepage_hint: (wiby || managed) && homepageHint(url, fields.name, query) });
  }
  const limit = plan.args.limit || 10;
  const checked = request.now();
  const selected = selectCandidates(plan, items, limit, sharing, checked);
  if (web === GLOBAL && plan.args.source === 'web') supplement(plan, data, groups, selected, limit, sharing);
  return {
    status: selected.items.length ? 'ok' : records.length ? 'web_no_safe_results' : 'no_match_in_scope',
    scope: 'web', web, checked, sent_query: true, untrusted: true,
    ...selected,
  };
}
