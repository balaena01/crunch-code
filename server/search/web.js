// Built-in multi-source web search. Only explicit web searches trigger outbound requests.
import { fail, MAX_BYTES, pageUrl, plain } from './policy.js';
import { analyze, rank, weakOnly } from './relevance.js';
import { webReferences } from './catalog.js';

export const FREESERP = Object.freeze({ provider: 'freeserp', endpoint: 'https://freeserp.ai/api.php' });
const WIKIPEDIA_JA = Object.freeze({ provider: 'wikipedia_ja', endpoint: 'https://api.wikimedia.org/core/v1/wikipedia/ja/search/page' });
const WIKIPEDIA_EN = Object.freeze({ provider: 'wikipedia_en', endpoint: 'https://api.wikimedia.org/core/v1/wikipedia/en/search/page' });
const HN = Object.freeze({ provider: 'hn', endpoint: 'https://hn.algolia.com/api/v1/search' });
const WIBY = Object.freeze({ provider: 'wiby', endpoint: 'https://wiby.me/json/' });
const GOURMETPRESS = Object.freeze({
  provider: 'gourmetpress',
  endpoint: 'https://gourmetpress.net/wp-json/wp/v2/search',
  kind: 'wp_search',
  scope: 'ja_topic',
});
const BUILTIN_META = Object.freeze({
  provider: 'meta',
  sources: Object.freeze([FREESERP, WIKIPEDIA_JA, WIKIPEDIA_EN, HN, WIBY, GOURMETPRESS]),
});
const BUILTIN_SINGLE = new Set(BUILTIN_META.sources);
const DEV_CONTEXT = /実装|関数|配列|変数|引数|構文|例外|コンパイル|ビルド|デバッグ|正規表現|非同期|リポジトリ|ソースコード/u;
const FOOD_PRODUCT_TERMS = /新商品|新製品|新発売|飲料|炭酸|ドリンク|フード|グルメ|菓子|スイーツ|食品|コンビニ|カフェ|レストラン|飲食店|ランチ|ディナー|定食|ラーメン|弁当|アイス|チョコ|ケーキ|コーヒー|紅茶|緑茶|抹茶|(?:新|限定|期間限定|季節|定番|裏|コラボ|ランチ|モーニング|ディナー|セット|ドリンク|フード|スイーツ|デザート|カフェ|サイド)メニュー/u;
const jaKatakana = /^[ァ-ヺー]{3,}$/u;
const jaSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' && Intl.Segmenter.supportedLocalesOf('ja').length
  ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

function isNovelKatakana(word) {
  if (!jaKatakana.test(word) || word.replace(/ー/g, '').length < 3) return false;
  if (!jaSegmenter) return true;
  const single = [...jaSegmenter.segment(word)].map(s => s.segment);
  const doubled = [...jaSegmenter.segment(word + word)].map(s => s.segment);
  if (doubled.length === 2 && doubled[0] === word && doubled[1] === word) return false;
  if (single.length >= 2 && single.every(part => part.length >= 3)) return false;
  return true;
}

export function matchesSourceScope(source, query, value, explicitLang) {
  if (!source?.scope || source.scope === 'all') return true;
  if (source.scope === 'ja_topic') {
    if (explicitLang === 'en' || !/[ぁ-ヿ一-鿿]/u.test(value)) return false;
    if (DEV_CONTEXT.test(value)) return false;
    if (FOOD_PRODUCT_TERMS.test(value)) return true;
    if (/[a-z]/i.test(value)) return false;
    const intent = analyze(query, { forRequest: true });
    return intent.focus.some(i => isNovelKatakana(intent.terms[i]));
  }
  return false;
}

export function defaultWebProvider() {
  return BUILTIN_META;
}

export function planWeb(plan, web = defaultWebProvider()) {
  if (web !== BUILTIN_META && !BUILTIN_SINGLE.has(web)) fail('invalid_input');
  if (plan.args.refresh || plan.args.related) fail('invalid_input');
  if (web === BUILTIN_META) {
    const query = plain(plan.args.q);
    if (!query) fail('invalid_input');
    const value = plain(query.normalize('NFKC').replace(/。/g, '.'));
    const activeSources = web.sources.filter(source => matchesSourceScope(source, query, value, plan.args.lang));
    if (!activeSources.length) fail('no_match_in_scope');
    const parts = activeSources.map(source => ({ ...planWeb(plan, source), metaMember: true }));
    const urls = parts.map(p => p.webUrl);
    const activeWeb = activeSources.length === web.sources.length ? web : Object.freeze({ provider: 'meta', sources: Object.freeze(activeSources) });
    return { ...plan, network: true, web, activeWeb, parts, urls, query: parts[0].query, ttl: 30000 };
  }
  const query = plain(plan.args.q);
  if (!query) fail('invalid_input');
  const value = plain(query.normalize('NFKC').replace(/。/g, '.'));
  const u = new URL(web.endpoint);
  if (web === FREESERP) {
    u.searchParams.set('q', query);
    u.searchParams.set('index', 'web');
    const intent = analyze(query, { forRequest: true });
    const allLanguages = !plan.args.lang && intent.single && intent.focus.length;
    const lang = !allLanguages && /[ぁ-ヿ一-鿿]/u.test(value) ? 'ja' : plan.args.lang;
    if (lang) u.searchParams.set('lang', lang);
    const recent = /最新|速報|直近|新着|本日|今週|\b(?:latest|recent|today)\b/iu.test(value);
    if (recent && !/\d{4}年|\d{4}[.-]\d{1,2}/.test(value)) u.searchParams.set('fresh', '1');
    const pool = intent.focus.length || intent.required.length || recent ? 20 : 10;
    u.searchParams.set('size', String(plan.args.limit || pool));
  } else if (web === WIKIPEDIA_JA || web === WIKIPEDIA_EN) {
    u.searchParams.set('q', query);
    u.searchParams.set('limit', String(plan.args.limit || 10));
  } else if (web === HN) {
    u.searchParams.set('query', query);
    u.searchParams.set('tags', 'story');
    u.searchParams.set('hitsPerPage', String(plan.args.limit || 10));
  } else if (web === WIBY) {
    u.searchParams.set('q', query);
  } else if (web.kind === 'wp_search') {
    u.searchParams.set('search', query);
    u.searchParams.set('type', 'post');
    u.searchParams.set('per_page', String(plan.args.limit || 10));
  } else fail('invalid_input');
  return { ...plan, network: true, web, host: u.hostname, query, webUrl: u.href, ttl: 30000 };
}

function titleOf(value, fallback) {
  if (typeof value !== 'string' || value.length > 512) return fallback;
  const text = value.replace(/&amp;/g, '&').replace(/&#(?:39|x27);/gi, "'").replace(/&quot;/g, '"');
  if (/[<>]|&(?:#\d+|#x[0-9a-f]+|lt|gt);/i.test(text)) return fallback;
  try { return plain(text, 512) || fallback; } catch { return fallback; }
}

export const isHttpStatusLabel = value => typeof value === 'string' && /^HTTP: [1-5][0-9]{2}$/i.test(value);

export function webExcerpt(text) {
  if (typeof text !== 'string' || text.length > 4096) return '';
  if (/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\ufffd]/u.test(text) ||
      /[<>]|&(?:#\d+|#x[\da-f]+|[a-z]\w*);/iu.test(text)) return '';
  const plainText = text.trim().replace(/\p{Zs}+/gu, ' ');
  return /[\p{L}\p{N}]/u.test(plainText) ? plainText : '';
}

const missing = value => value == null || (typeof value === 'string' && !value.trim());
const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'sentence' }) : null;
const transition = /^(?:ただし|但し|しかし|なお|それ|この場合|一方|ところが|実際は|例外|(?:except|however|but|unless|instead|only|yet)\b)/iu;
const qualification = /訂正|撤回|中止|延期|休[み業館園場止診校演]|閉[館店鎖場]|禁止|不可|ません|ない|対象外|取り消し|取消|除く|限り|\b(?:no|not|never|except|excluding|unless|closed|closure|shut|cancelled|canceled|postponed|correction|limited|restricted|unavailable)\b|n['’]t\b/iu;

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

function boundedExcerpt(text, limit) {
  const fits = value => Array.from(value).length <= limit;
  if (fits(text)) return text;
  let chosen = '', pastLimit = false;
  for (const { segment, index } of sentenceParts(text)) {
    const end = index + segment.trimEnd().length;
    if (!pastLimit && fits(text.slice(0, end))) {
      chosen = text.slice(0, end);
      continue;
    }
    pastLimit = true;
    const part = segment.trim();
    if (!fits(part) || !/[。！？!?.]$/u.test(part) || !/\p{L}/u.test(part)) continue;
    if (!chosen || /[\p{N}一二三四五六七八九十〇]+(?:[年月日時分円]|:\d)/u.test(part)) return webExcerpt(part);
  }
  return webExcerpt(chosen);
}

function globalFields(url, rows, limit, check) {
  const permitted = limit > 0;
  let name = '', excerpt = '', visibleTitle = '', visibleExcerpt = '';
  for (const row of rows) {
    const first = row === rows[0];
    const parsed = titleOf(row.title, '');
    const title = isHttpStatusLabel(parsed) && parsed !== row.title ? '' : parsed;
    const text = permitted ? webExcerpt(row.snippet) : '';
    const full = check(url.href, title, text);
    const label = full.title ? title : '';
    const short = full.excerpt ? boundedExcerpt(text, limit) : '';
    const visible = check(url.href, label, short);
    if (!first && (row.url !== rows[0].url || !visible.public ||
        (!missing(row.title) && !visible.title) || (permitted && !missing(row.snippet) && !visible.excerpt) ||
        (visibleTitle && visible.title && visibleTitle !== visible.title) ||
        (visibleExcerpt && visible.excerpt && visibleExcerpt !== visible.excerpt))) continue;
    if (!name && visible.title && (first || missing(rows[0].title))) {
      name = label;
      visibleTitle = visible.title;
    }
    if (!excerpt && visible.excerpt && (first || missing(rows[0].snippet))) {
      excerpt = short;
      visibleExcerpt = visible.excerpt;
    }
    if (!visible.public || (name && (excerpt || !permitted))) break;
    if (first && ((!visibleTitle && !missing(row.title)) ||
        (permitted && !visibleExcerpt && !missing(row.snippet)))) break;
  }
  return { name: name || url.hostname, ...(excerpt ? { excerpt } : {}) };
}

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
    const home = !!label && homepageHint(url, label, plan.query);
    item.homepage_hint = home;
    return { item, index, label, home, excerpt: visible?.excerpt };
  });
  if (!intent.active) return navigation();
  const remaining = (item, prefix) => project([...prefix, item]).items?.find(v => v.url === item.url)?.excerpt;
  const selected = rank(intent, rows, limit, remaining, new Date(checked).getUTCFullYear()).slice(0, limit);
  const projected = project(selected);
  const weak = projected.status === 'no_match_in_scope' || weakOnly(intent, projected.items);
  return { items: selected, ...(weak ? { match: 'no_match_in_scope' } : {}) };
}

function supplement(plan, data, groups, selected, limit, sharing) {
  const room = limit - selected.items.length;
  if (room <= 0 || selected.match || data.error || data.errors?.length ||
      data.partial || data.unresponsive_engines?.length) return;
  const empty = data.results.length === 0;
  if (empty ? (data.total != null && data.total !== 0) : !selected.items.length) return;
  const extra = webReferences(plan.args).filter(row => !groups.has(row.url) &&
    sharing.webFields(row.url, row.name, '').public).slice(0, room);
  if (!extra.length) return;
  if (!empty) {
    const prior = sharing.sharePreview(plan, { status: 'ok', scope: 'web', network: true, items: selected.items });
    if (prior.items?.length !== selected.items.length) return;
  }
  selected.items.push(...extra);
  if (empty) selected.web_status = 'no_match_in_scope';
}

export async function searchWeb(plan, request) {
  const { web, query } = plan;
  if (!BUILTIN_SINGLE.has(web)) fail('invalid_input');
  const wiby = web === WIBY;
  const wiki = web === WIKIPEDIA_JA || web === WIKIPEDIA_EN;
  const hn = web === HN;
  const wpSearch = web.kind === 'wp_search';
  const targetUrl = new URL(plan.webUrl);
  const { data, excerptsAllowed, shareLimit = MAX_BYTES } = await request.searchJson(targetUrl, { withPolicy: true });
  const limit = plan.metaMember ? Math.max(plan.args.limit || 10, 10) : (plan.args.limit || 10);
  if (wpSearch) {
    if (!Array.isArray(data)) fail('invalid_document', 'schema');
    const expectedOrigin = targetUrl.origin;
    const items = [], seen = new Set();
    for (const row of data.slice(0, 50)) {
      if (!row || typeof row !== 'object' || typeof row.url !== 'string' || typeof row.title !== 'string') continue;
      if (row.type !== 'post' || (row.subtype != null && row.subtype !== 'post')) continue;
      let url;
      try { url = pageUrl(row.url); } catch { continue; }
      if (url.origin !== expectedOrigin) continue;
      const name = titleOf(row.title, '');
      if (!name) continue;
      const pairKey = url.href + '\0' + name;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      items.push({ name, url: url.href, source: web.endpoint, via: web.provider, verified_body: false, homepage_hint: false });
    }
    const checked = request.now();
    const selected = selectCandidates(plan, items, limit, null, checked);
    return {
      status: selected.items.length ? 'ok' : data.length ? 'web_no_safe_results' : 'no_match_in_scope',
      scope: 'web', web, checked, sent_query: true, untrusted: true, received: data.length,
      ...selected,
    };
  }
  if (wiki) {
    const pages = data?.pages;
    if (!Array.isArray(pages)) fail('invalid_document', 'schema');
    const wikiOrigin = web === WIKIPEDIA_JA ? 'https://ja.wikipedia.org' : 'https://en.wikipedia.org';
    const items = [], seen = new Set();
    for (const row of pages.slice(0, 50)) {
      if (!row || typeof row !== 'object' || typeof row.key !== 'string' || !row.key || row.key.length > 512 ||
          typeof row.title !== 'string' || /[?#\\]/.test(row.key)) continue;
      const encoded = row.key.split('/').map(encodeURIComponent).join('/');
      const raw = wikiOrigin + '/wiki/' + encoded;
      let url;
      try { url = pageUrl(raw); } catch { continue; }
      if (url.origin !== wikiOrigin || !url.pathname.startsWith('/wiki/') || seen.has(url.href)) continue;
      seen.add(url.href);
      items.push({ name: titleOf(row.title, url.hostname), url: url.href, source: web.endpoint,
        via: web.provider, verified_body: false, homepage_hint: false });
    }
    const checked = request.now();
    const selected = selectCandidates(plan, items, limit, null, checked);
    return {
      status: selected.items.length ? 'ok' : pages.length ? 'web_no_safe_results' : 'no_match_in_scope',
      scope: 'web', web, checked, sent_query: true, untrusted: true, received: pages.length,
      ...selected,
    };
  }
  if (hn) {
    if (data?.query != null && data.query !== query) fail('invalid_document', 'schema');
    const hits = data?.hits;
    if (!Array.isArray(hits)) fail('invalid_document', 'schema');
    const items = [], seen = new Set();
    for (const row of hits.slice(0, 50)) {
      if (!row || typeof row !== 'object' || typeof row.url !== 'string') continue;
      let url;
      try { url = pageUrl(row.url); } catch { continue; }
      const name = titleOf(row.title, url.hostname);
      const pairKey = url.href + '\0' + name;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      items.push({ name, url: url.href, source: web.endpoint, via: 'hn', verified_body: false,
        homepage_hint: homepageHint(url, name, query) });
    }
    const checked = request.now();
    const selected = selectCandidates(plan, items, limit, null, checked);
    return {
      status: selected.items.length ? 'ok' : hits.length ? 'web_no_safe_results' : 'no_match_in_scope',
      scope: 'web', web, checked, sent_query: true, untrusted: true, received: hits.length,
      ...selected,
    };
  }
  if (web === FREESERP) {
    if (data?.engine_fallback || data?.ok === false) fail('unavailable', 'upstream_error');
    if (data?.ok !== true || data.index !== 'web' || (data.query != null && data.query !== query)) fail('invalid_document', 'schema');
  }
  const records = wiby ? data : data?.results;
  if (!Array.isArray(records)) fail('invalid_document', 'schema');
  const groups = new Map();
  for (const row of records.slice(0, 50)) {
    if (!row || typeof row !== 'object') continue;
    if (web === FREESERP && ((row.index != null && row.index !== 'web') ||
        (row.source_index != null && row.source_index !== 'web') ||
        (row.source?.index != null && row.source.index !== 'FreeSerp Global'))) fail('invalid_document', 'schema');
    const raw = wiby ? row.URL : row.url;
    let url;
    try { url = pageUrl(raw); } catch { continue; }
    if (!groups.has(url.href)) groups.set(url.href, { url, rows: [] });
    groups.get(url.href).rows.push(row);
  }
  const items = [];
  const sharing = web === FREESERP ? await import('./share.js') : null;
  const permitted = sharing && excerptsAllowed;
  for (const { url, rows } of groups.values()) {
    if (sharing) {
      const fields = globalFields(url, rows, permitted ? shareLimit : 0, sharing.webFields);
      items.push({ ...fields, url: url.href, source: web.endpoint, via: web.provider, verified_body: false,
        homepage_hint: false });
    } else {
      const seenNames = new Set();
      for (const row of rows) {
        const name = titleOf(wiby ? row.Title : row.title, url.hostname);
        if (seenNames.has(name)) continue;
        seenNames.add(name);
        items.push({ name, url: url.href, source: web.endpoint, via: web.provider, verified_body: false,
          homepage_hint: wiby && homepageHint(url, name, query) });
      }
    }
  }
  const checked = request.now();
  const selected = selectCandidates(plan, items, limit, sharing, checked);
  const supplementBlocked = web === FREESERP && Boolean(data.error || data.errors?.length || data.partial ||
    data.unresponsive_engines?.length || (records.length === 0 && data.total != null && data.total !== 0));
  if (!plan.metaMember && web === FREESERP && plan.args.source === 'web') supplement(plan, data, groups, selected, limit, sharing);
  return {
    status: selected.items.length ? 'ok' : records.length ? 'web_no_safe_results' : 'no_match_in_scope',
    scope: 'web', web, checked, sent_query: true, untrusted: true, received: records.length,
    ...(supplementBlocked ? { supplementBlocked: true } : {}),
    ...selected,
  };
}
