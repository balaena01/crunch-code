// Offline adapter for evaluating a separate, exact-label discovery route. It has
// no transport and is deliberately absent from the production provider registry.
// https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/API
import { fail, pageUrl, plain } from './policy.js';
import { publicRequest, sharePreview } from './share.js';

const endpoint = 'https://query-next.wikidata.org/sparql';
const labelText = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} 　・-]+$/u;

export function websiteLookup(input) {
  const q = plain(input, 96);
  if (input !== q || !labelText.test(q) || !labelText.test(q.normalize('NFKC'))) fail('web_keywords_only');
  const plan = { name: 'search', query: q, args: { q, source: 'website' } };
  // Apply the same sensitive-input checks. This route must never qualify for unattended use.
  if (publicRequest(plan, plan.args)) fail('invalid_input');
  const language = /[ぁ-ヿ一-鿿]/u.test(q.normalize('NFKC')) ? 'ja' : 'en';
  const url = new URL(endpoint);
  // P856 also records former sites. Ignore ended statements and avoid personal profiles.
  url.searchParams.set('query', [
    'SELECT DISTINCT ?item ?label ?site WHERE {',
    'VALUES ?label { "' + q + '"@' + language + ' }',
    '?item rdfs:label ?label ; p:P856 ?claim .',
    '?claim a wikibase:BestRank ; ps:P856 ?site .',
    'FILTER NOT EXISTS { ?claim pq:P582 ?end }',
    'FILTER NOT EXISTS { ?item wdt:P31 wd:Q5 }',
    '} LIMIT 10',
  ].join(' '));
  url.searchParams.set('timeout', '5s');
  return {
    endpoint, query: q, url: url.href, requiresConfirmation: true,
    candidates(data) {
      const rows = data?.results?.bindings;
      if (!Array.isArray(rows) || rows.length > 10 || data.error || data.exception) fail('invalid_document');
      const items = [], seen = new Set();
      for (const row of rows) {
        if (row?.label?.type !== 'literal' || row.label.value !== q || row.label['xml:lang'] !== language ||
            row.item?.type !== 'uri' || typeof row.item.value !== 'string' || row.site?.type !== 'uri') continue;
        const entity = /^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})$/.exec(row.item.value);
        if (!entity) continue;
        let link;
        try { link = pageUrl(row.site.value); } catch { continue; }
        link.hash = '';
        if (seen.has(link.href)) continue;
        const candidate = { name: q, url: link.href, source: 'https://www.wikidata.org/wiki/' + entity[1],
          via: 'wikidata', verified_body: false, homepage_hint: false };
        if (!sharePreview(plan, { status: 'ok', items: [candidate] }).items?.length) continue;
        items.push(candidate);
        seen.add(link.href);
      }
      return { status: items.length ? 'ok' : rows.length ? 'web_no_safe_results' : 'no_match_in_scope',
        untrusted: true, items };
    },
  };
}
