// Bounded, same-directory traversal for crawl, and single-page read without custom content restrictions.
import { collectionOf, findIn, reference, citeFirst } from './local.js';
import { codeOf, fail, linked, MAX_BYTES, MiB, sourceOf } from './policy.js';
import { discover, papers, refreshed } from './catalog.js';
import { parsePage } from './parser.js';
import { selectReadQuotes } from './share.js';
import { searchWeb } from './web.js';

const stopped = new Set(['cancelled', 'timeout', 'limit', 'rate_limited', 'read_mode_denied', 'confirmation_expired', 'quota_exceeded']);

export async function searchNetwork(plan, request) {
  if (plan.web) return searchWeb(plan, request);
  if (plan.query) {
    const data = await request.bibliography(plan.query);
    const result = papers(data, plan.args.limit || 5);
    if (!result) fail('invalid_document');
    return result;
  }
  const additions = [], reasons = [];
  for (const url of plan.urls) {
    try {
      const page = await request.page(url, 'toc');
      const doc = await parsePage(page, request.signal);
      additions.push(...refreshed(url, doc.links));
    } catch (err) {
      const code = codeOf(err);
      reasons.push(code);
      if (stopped.has(code)) break;
    }
  }
  request.check();
  const result = discover(plan.args, additions);
  return { ...result, updated: new Set(additions.map((entry) => entry.url)).size, checked: request.now(), reasons,
    ...(reasons.length ? { status: 'partial' } : {}), untrusted: true };
}

function cacheEntry(page, doc) {
  const { url, checked, fetched, headers, until } = page;
  const keep = {};
  for (const k of ['etag', 'last-modified', 'date', 'age', 'vary', 'expires', 'cache-control']) {
    if (headers[k]) keep[k] = headers[k];
  }
  return { url, checked, fetched, headers: keep, until, storable: true, doc };
}

async function single(plan, request, library) {
  const save = plan.args.save === 'session';
  const old = save && library.previous(plan.url);
  let page;
  try {
    page = await request.page(plan.url, 'page', old, plan.args.latest, { oneOff: !save });
  } catch (err) {
    if (['not_found', 'not_public'].includes(codeOf(err))) library.revoke(plan.url);
    throw err;
  }
  if (page.doc) {
    const doc = { ...page.doc, checked: page.checked, shareLimit: MAX_BYTES };
    return { docs: [doc], cache: cacheEntry(page, doc), cacheState: page.cached ? 'fresh' : 'validated' };
  }
  const doc = await parsePage(page, request.signal);
  if (!request.interactive || save) doc.links = [];
  return { docs: [doc], cache: save ? cacheEntry(page, doc) : null, cacheState: 'fetched' };
}

async function crawl(plan, request) {
  const { url, path, args } = plan;
  const root = new URL(url), limit = args.max_pages || 50, depth = args.depth ?? 3;
  const queue = [], queued = new Set([url]), seen = new Set(), docs = [], reasons = new Set();
  let skipped = 0, used = 0, links = 0, duplicates = 0, full = false;
  const enqueue = (candidate, level, base = url) => {
    if (level > depth || !candidate) return;
    if (queued.size >= 20000) { reasons.add('limit'); return; }
    const href = linked(candidate, base);
    if (!href) return;
    const u = new URL(href);
    u.hash = '';
    if (u.origin !== root.origin || !u.pathname.startsWith(path) || sourceOf(u) !== plan.source || queued.has(u.href)) return;
    queued.add(u.href);
    queue.push({ href: u.href, level });
  };
  const take = (doc, level) => {
    if (seen.has(doc.revision)) { duplicates++; return; }
    used += doc.markdown.length * 2;
    if (used > 48 * MiB) fail('quota_exceeded');
    seen.add(doc.revision);
    for (const ref of doc.links) { links++; enqueue(ref.url, level + 1, doc.url); }
    doc.links = [];
    docs.push(doc);
  };
  const optional = async (target, kind) => {
    try { return await request.page(target, kind); }
    catch (err) {
      const code = codeOf(err);
      if (stopped.has(code)) throw err;
      if (code !== 'not_found') reasons.add(code);
      return null;
    }
  };
  if (depth && !args.pages) {
    const page = await optional(new URL(path + 'llms-full.txt', root).href, 'full');
    if (page && /^(text\/plain|text\/markdown)$/.test(page.contentType)) {
      try {
        const doc = await parsePage(page, request.signal, 'llms-full.txt');
        if (doc.markdown.length >= 200 && /^#+\s/m.test(doc.markdown)) {
          take(doc, 0);
          full = true;
        }
      } catch (err) { if (stopped.has(codeOf(err))) throw err; reasons.add(codeOf(err)); }
    }
  }
  if (!full) {
    const first = await parsePage(await request.page(url), request.signal);
    const initial = first.links;
    first.links = [];
    take(first, 0);
    try {
      if (depth && limit > 1) {
        const list = await optional(new URL(path + 'llms.txt', root).href, 'list');
        if (list && /^text\/(plain|markdown)$/.test(list.contentType)) {
          for (const m of list.text.matchAll(/\]\(([^)\s]{1,2048})\)/g)) enqueue(m[1], 1, list.url);
        }
        for (const ref of initial) { links++; enqueue(ref.url, 1, first.url); }
      }
      let cursor = 0;
      while (cursor < queue.length && docs.length < limit) {
        const { href, level } = queue[cursor++];
        try {
          const page = await request.page(href);
          take(await parsePage(page, request.signal), level);
        } catch (err) {
          const code = codeOf(err);
          if (stopped.has(code)) throw err;
          skipped++;
          reasons.add(code);
        }
      }
      if (cursor < queue.length) reasons.add('limit');
    } catch (err) {
      request.check();
      reasons.add(codeOf(err));
    }
  }
  return { docs, skipped, duplicates, reasons: [...reasons], links, inScope: queued.size - 1, full };
}

export async function readNetwork(plan, request, library) {
  const { args } = plan;
  const result = plan.name === 'crawl' ? await crawl(plan, request) : await single(plan, request, library);
  request.check();
  const { docs, cache, full, ...info } = result;
  const keep = args.save === 'session';
  const reused = keep && cache && library.reuse(cache);
  const c = reused || collectionOf(docs, keep);
  const first = c.docs[0];
  const anchor = !full && plan.fragment ? decodeURIComponent(plan.fragment.slice(1)) : '';
  const section = anchor ? first.sections.find((h) => h.anchor === anchor) : null;
  const search = args.q || args.mode === 'notes' ? findIn(c, args, keep) : { hits: [citeFirst(first, keep, section?.start)] };
  for (const hit of search.hits) hit.shareLimit = MAX_BYTES;
  if (request.interactive && plan.name === 'read' && !keep && args.mode !== 'notes') {
    selectReadQuotes(plan, first, docs[0].links, search.hits);
  }
  const { status: match, ...passages } = search;
  request.check();
  if (keep && !reused) library.retain(c, cache);
  return {
    status: info.reasons?.length ? 'partial' : 'ok', match,
    pages: full ? 0 : docs.length, ...info, ...passages, saved: keep,
    ...(keep ? { collection: c.id, ref: reference(first, section?.start || 0) } : {}),
    source: {
      url: first.url, requested: first.requested, redirects: first.redirects, title: first.title, lang: first.lang,
      ...(anchor ? { fragment: plan.fragment, located: !!section } : {}),
      fetched: first.fetched, checked: first.checked, via: first.via, picked: first.picked, extractor: first.extractor,
      license: first.license, revision: first.revision,
    },
    untrusted: true,
  };
}
