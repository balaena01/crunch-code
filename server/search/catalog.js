// Original bilingual search terms and technical identifiers, not copies of documentation.
// See each entry's source and version. Refresh requests only the fixed public tables of contents.
import { ABORT_ARTICLE, CONTROL, hash, plain, rights, sensitive, sourceOf, VERSION } from './policy.js';
import { fold, relevance, expression, questionTerms, postings, narrow } from './terms.js';

const python = 'https://docs.python.org/';
const mdn = 'https://developer.mozilla.org/';
// Snapshot identifiers were checked in BOTH language indexes. A new locale requires its own TOC check.
// Python links track /3/. Date the local index without claiming a specific interpreter release.
const compatibility = 'https://github.com/mdn/browser-compat-data/blob/main/api/AbortController.json';
const compatibilityTerms = 'https://github.com/mdn/browser-compat-data/blob/main/LICENSE';
export const contents = {
  python: [python + 'ja/3/library/index.html', python + '3/library/index.html'],
  http: [mdn + 'ja/docs/Web/HTTP/Reference/Headers', mdn + 'en-US/docs/Web/HTTP/Reference/Headers'],
};

const subjects = {
  python: [
    ['pathlib', 'ファイルシステムパス パス操作 ファイルパス filesystem paths directories Path'],
    ['concurrent.futures', '並列 タスク実行 並列処理 parallel tasks thread pool executor'],
    ['asyncio', '非同期処理 イベントループ async await asynchronous event loop coroutine'],
    ['threading', 'スレッド 並行処理 threads locks synchronization'],
    ['subprocess', 'サブプロセス 外部コマンド実行 run child processes commands'],
    ['json', '変換 形式 読み書き シリアライズ serialization encode decode loads dumps'],
    ['csv', '表 データ ファイル 読み書き tabular file reader writer'],
    ['tomllib', '設定ファイル 読み込み TOML parser configuration'],
    ['sqlite3', 'データベース SQL database connection queries'],
    ['datetime', '日付 時刻 時間 タイムゾーン date time timezone calendar'],
    ['re', '正規表現 パターン 検索 regex regular expressions pattern match'],
    ['logging', 'ログ 出力 記録 log messages handlers'],
    ['argparse', 'コマンドライン 引数 オプション CLI command line argument parser'],
    ['hashlib', 'ハッシュ ダイジェスト hash digest sha256'],
    ['urllib.parse', 'URL 解析 エンコード query string encoding parsing'],
    ['zipfile', '圧縮 解凍 アーカイブ zip archives compression'],
    ['unittest', '単体テスト unit testing assertions'],
    ['unittest.mock', 'モック テスト mock patch tests'],
  ],
  http: [
    ['Cache-Control', 'キャッシュ制御 有効期限 cache control max-age no-store no-cache'],
    ['ETag', 'エンティティタグ バージョン 識別子 entity tag validator'],
    ['If-None-Match', '条件付きリクエスト 再検証 conditional request revalidation 304'],
    ['If-Modified-Since', '条件付き 更新日時 conditional modified 304'],
    ['Last-Modified', '最終更新日時 last modified date'],
    ['Expires', '有効期限 expiration freshness'],
    ['Age', '経過時間 cache age seconds'],
    ['Vary', 'キャッシュ キー コンテントネゴシエーション caching negotiation'],
    ['Accept', 'メディア型 コンテンツ形式 media type negotiation'],
    ['Accept-Encoding', '圧縮 エンコーディング compression gzip'],
    ['Accept-Language', '言語 優先 language locale'],
    ['Authorization', '認証 authentication credentials'],
  ],
};

function item(url, name, lang, source, terms, via = 'index') {
  const sourceRights = source === compatibility ? { license: 'CC0-1.0', terms: compatibilityTerms } : rights(new URL(source));
  return {
    id: hash(url).slice(0, 24), name, url, source, lang, via, verified_body: false,
    sourceRights, ...(via !== 'toc' ? { indexDate: VERSION } : {}),
    heading: fold(name), folded: fold(name + ' ' + terms),
  };
}

function build() {
  const rows = [];
  for (const [kind, topics] of Object.entries(subjects)) {
    for (const [i, source] of contents[kind].entries()) {
      for (const [name, terms] of topics) {
        const url = kind === 'python' ? new URL(name + '.html', source).href : source + '/' + name;
        rows.push(item(url, name, i ? 'en' : 'ja', source, terms));
        if (name === 'threading') {
          rows.push(item(url + '#threading.local', 'threading.local', i ? 'en' : 'ja', url, 'スレッドローカル thread local data', 'chapter'));
        }
      }
    }
  }
  // Identifiers and links from the CC0 browser compatibility data, not the linked articles.
  rows.push(item(ABORT_ARTICLE, 'AbortController', 'en', compatibility, 'リクエスト中断 キャンセル abort request fetch', 'bcd'));
  rows.push(item('https://dom.spec.whatwg.org/#interface-abortcontroller', 'AbortController', 'en', compatibility, '仕様 DOM specification リクエスト中断 abort', 'spec'));
  return rows;
}

const entries = build();
const index = postings(entries);
export const catalogUrl = (id) => entries.find((x) => x.id === id)?.url;
export const catalogSize = entries.length;

// Only the shipped, attributed snapshot can supplement a Web search. Match a
// whole identifier or a complete authored term, never a substring or an OR arm.
export function webReferences({ q, lang }) {
  const scope = scopeFor({ q, lang });
  const topic = fold(scope.terms);
  const sources = contents[scope.kind];
  if (!topic || scope.kind === 'crossref') return [];
  const code = scope.kind === 'http' && /^[1-5]\d{2}$/.test(topic);
  const japanese = /^[ぁ-ヿ一-鿿]{4,}$/u.test(topic);
  const matches = entries.filter(row => {
    if (row.via !== 'index' || !row.sourceRights?.license || row.lang !== scope.lang ||
        (sources && !sources.includes(row.source))) return false;
    if (row.heading === topic) return !!sources || (topic.length >= 5 && /[.-]/.test(topic));
    return (code || japanese) && row.folded.split(' ').includes(topic);
  });
  if (!code && matches.length !== 1) return [];
  return matches.slice(0, 2).map(({ heading, folded, ...row }) => ({ ...row, via: 'catalog' }));
}

export const paperPrefixes = ['paper', '論文'];
export function scopeFor({ q, source = 'auto', lang }) {
  const head = q.split(/\s+/, 1)[0].toLowerCase();
  const hint = paperPrefixes.includes(head) ? 'crossref' : Object.hasOwn(contents, head) ? head : null;
  const kind = source === 'auto' && hint ? hint : source;
  const terms = hint && kind === hint ? q.slice(head.length).trimStart() : q;
  return {
    kind: kind === 'auto' ? 'docs' : kind,
    terms,
    lang: /[ぁ-ヿ一-鿿]/.test(q) ? 'ja' : lang || 'en',
  };
}

export function refreshed(source, links) {
  const kind = sourceOf(new URL(source));
  const lang = source.includes('/ja/') ? 'ja' : 'en';
  const rows = [];
  for (const { url, label } of links) {
    const u = new URL(url);
    u.hash = '';
    if (!kind || kind !== sourceOf(u) || source === u.href || !label || CONTROL.test(label) || sensitive(label)) continue;
    if (kind === 'python' ? !u.href.startsWith(new URL('.', source).href) : !u.href.startsWith(source + '/')) continue;
    const found = item(u.href, label.slice(0, 96), lang, source, label.slice(0, 256), 'toc');
    // Dynamic candidates can be reopened by URL only. No private query-to-URL registry.
    if (!catalogUrl(found.id)) delete found.id;
    rows.push(found);
  }
  return rows;
}

export function discover(request, refreshedRows = []) {
  const { kind, terms, lang } = scopeFor(request);
  let scope = kind;
  const found = new Map();
  function collect(groups) {
    const base = groups ? narrow(entries, index, groups) : entries;
    for (const list of [base, refreshedRows]) for (const row of list) {
      if (scope !== 'docs' && !contents[scope]?.includes(row.source) && !(scope === 'python' && row.via === 'chapter')) continue;
      const weight = groups ? relevance(groups, row.folded, row.heading) : 1;
      if (!weight) continue;
      const score = weight + (row.lang === lang ? 2 : 0);
      if (!found.has(row.url) || score > found.get(row.url).score) found.set(row.url, { row, score });
    }
  }
  collect(terms ? expression(terms, request.related) : null);
  const retry = !found.size && terms && kind !== 'crossref' && kind !== 'web' && questionTerms(terms);
  if (retry) {
    // A source name adjacent to a Japanese particle can narrow local matches, never enable a provider.
    const first = retry[0];
    if (retry.length > 1 && Object.hasOwn(contents, first) && (scope === 'docs' || scope === first)) scope = retry.shift();
    collect(expression(retry.join(' '), request.related));
  }
  const sorted = [...found.values()].sort((a, b) => b.score - a.score || a.row.url.localeCompare(b.row.url));
  const items = sorted.slice(0, request.limit || 5).map(({ row: { heading, folded, ...visible } }) => visible);
  return { status: items.length ? 'ok' : 'no_match_in_scope', scope, version: VERSION, sent_query: false,
    ...(retry && items.length ? { suggested: true } : {}), items };
}

export function papers(data, limit) {
  const records = data?.message?.items;
  if (!Array.isArray(records)) return null;
  const items = [], seen = new Set();
  for (const record of records.slice(0, 5)) {
    const doi = record?.DOI;
    if (typeof doi !== 'string' || !/^10\.\d{4,9}\/[a-z0-9._;()/:+-]{1,180}$/i.test(doi) ||
        doi.split('/').some((p) => !p || p === '.' || p === '..') || sensitive(doi) || seen.has(fold(doi))) continue;
    seen.add(fold(doi));
    const url = 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/');
    let title = doi;
    try { title = plain(record.title[0], 512) || doi; } catch { /* Discard unsafe metadata. */ }
    items.push({ name: title, url, via: 'doi', derived_from_doi: true, source: 'https://api.crossref.org/works', verified_body: false });
    if (items.length >= limit) break;
  }
  return { status: items.length ? 'ok' : 'no_match_in_scope', scope: 'crossref', sent_query: true, items, untrusted: true };
}
