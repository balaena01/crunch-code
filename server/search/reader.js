// Bounded, same-directory traversal. Pages are never followed during a single read or a search.
import { collectionOf, findIn, reference, citeFirst } from './local.js';
import { codeOf, fail, linked, MiB, sourceOf } from './policy.js';
import { discover, papers, refreshed } from './catalog.js';
import { parsePage } from './parser.js';
import { textPolicy } from './robots.js';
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
  const { url, rules, checked, fetched, headers, until } = page;
  const keep = {};
  for (const k of ['etag', 'last-modified', 'date', 'age', 'vary', 'expires', 'cache-control', 'x-robots-tag']) {
    if (headers[k]) keep[k] = headers[k];
  }
  return { url, rules: rules.until > checked ? rules : null, checked, fetched, headers: keep, until, storable: true, doc };
}

async function single(plan, request, library) {
  const save = plan.args.save === 'session';
  const old = save && library.previous(plan.url);
  let page;
  try {
    page = await request.page(plan.url, 'page', old, plan.args.latest, { oneOff: !save });
  } catch (err) {
    if (['not_found', 'not_public', 'robots_denied', 'use_denied'].includes(codeOf(err))) library.revoke(plan.url);
    throw err;
  }
  if (page.doc) {
    const policy = textPolicy(page.headers['x-robots-tag']);
    if (!page.storable || policy.noarchive || policy.denied) {
      library.revoke(plan.url);
      fail('storage_denied');
    }
    const doc = { ...page.doc, checked: page.checked, shareLimit: Math.min(page.doc.shareLimit || 0, policy.shareLimit) };
    return { docs: [doc], cache: cacheEntry(page, doc), cacheState: page.cached ? 'fresh' : 'validated' };
  }
  let doc;
  try { doc = await parsePage(page, request.signal); }
  catch (err) {
    const code = codeOf(err);
    if (!save && page.status === 200 && request.readAudit && code === 'not_public') request.readAudit.publicCheck = 'body';
    if (['use_denied', 'not_public'].includes(code)) library.revoke(plan.url);
    throw err;
  }
  // A zero limit after the response passed its checks comes from tag or document rules.
  if (request.readAudit && page.excerptAllowed && doc.shareLimit === 0) request.readAudit.rule = 'site_rule';
  if (!request.interactive || save) doc.links = [];
  if (!doc.storable) library.revoke(plan.url);
  return { docs: [doc], cache: save && doc.storable ? cacheEntry(page, doc) : null, cacheState: 'fetched' };
}

function sitemapLinks(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail('invalid_document');
  const links = [];
  for (const m of xml.matchAll(/<loc>\s*([^<\s]{1,2048})\s*<\/loc>/gi)) {
    links.push(m[1].replace(/&amp;/g, '&'));
    if (links.length >= 20000) break;
  }
  return links;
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
        for (const raw of request.rules.sitemaps) {
          const map = linked(raw, root);
          if (!map || !map.startsWith(root.origin + path) || !map.endsWith('.xml')) continue;
          const page = await optional(map, 'sitemap');
          if (page) for (const loc of sitemapLinks(page.text)) enqueue(loc, 1);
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
  const keep = args.save === 'session' && docs.every((d) => d.storable);
  const reused = keep && cache && library.reuse(cache);
  const c = reused || collectionOf(docs, keep);
  const first = c.docs[0];
  const anchor = !full && plan.fragment ? decodeURIComponent(plan.fragment.slice(1)) : '';
  const section = anchor ? first.sections.find((h) => h.anchor === anchor) : null;
  const search = args.q || args.mode === 'notes' ? findIn(c, args, keep) : { hits: [citeFirst(first, keep, section?.start)] };
  // Reused collections keep their original text. A new 304 may further limit what can be shared.
  const limits = new Map(docs.map((doc) => [doc.url, doc.shareLimit]));
  for (const hit of search.hits) hit.shareLimit = limits.get(hit.url) || 0;
  if (request.interactive && plan.name === 'read' && !keep && args.mode !== 'notes') {
    selectReadQuotes(plan, first, docs[0].links, search.hits);
  }
  const { status: match, ...passages } = search;
  const denied = args.save === 'session' && !keep;
  request.check();
  if (keep && !reused) library.retain(c, cache);
  return {
    status: denied ? 'storage_denied' : info.reasons?.length ? 'partial' : 'ok', match,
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
