// The user's web-reader token estimate and grep-notes semantics, applied to host-owned documents.
import { fail, hash, id, MAX_BYTES, MiB } from './policy.js';
import { expression, fold, narrow, postings, relevance } from './terms.js';

export function tokensOf(text) {
  let ascii = 0, other = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

export function collectionOf(docs, buildIndex = false) {
  const collection = { id: id(), docs: [], rows: [], bytes: 0 };
  for (const { markdown, links, anchors, ...info } of docs) {
    const lines = markdown.split('\n');
    const offsets = new Uint32Array(lines.length + 1);
    const doc = { ...info, lines, offsets, sections: [] };
    collection.docs.push(doc);
    collection.bytes += 1024 + markdown.length * 2 + lines.length * 64 + offsets.byteLength;
    const trail = [];
    let heading = '', start = 0, pieces = [], size = 0;
    function flush() {
      if (pieces.length) {
        const folded = fold(pieces.join('\n'));
        collection.rows.push({ doc, heading, folded, start, end: start + pieces.length - 1 });
        collection.bytes += 160 + (folded.length + heading.length) * 2;
        pieces = [];
        size = 0;
      }
    }
    let fence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      offsets[i + 1] = offsets[i] + Buffer.byteLength(line) + 1;
      const header = !fence && /^#{1,6}\s/.test(line);
      if (header || size >= 350 || (!fence && !line.trim())) flush();
      if (header) {
        const depth = line.search(/\s/);
        trail.length = depth - 1;
        trail.push(line.slice(depth).trim().slice(0, 120));
        const title = trail.filter(Boolean).join(' / ').slice(-256);
        heading = fold(trail[depth - 1]);
        doc.sections.push({ start: i, title, anchor: anchors?.get(line) || undefined });
        collection.bytes += 192 + title.length * 2;
      }
      if (/^```/.test(line)) fence = !fence;
      if (!pieces.length && !line.trim()) continue;
      if (!pieces.length) start = i;
      pieces.push(line);
      size += tokensOf(line);
    }
    flush();
    if (collection.bytes > 64 * MiB) fail('quota_exceeded');
  }
  if (buildIndex) {
    collection.index = postings(collection.rows);
    collection.bytes += collection.index.bytes;
    if (collection.bytes > 64 * MiB) fail('quota_exceeded');
  }
  return collection;
}

export function reference(doc, start, end = start) {
  return doc.id + '.' + (start + 1) + '.' + (end + 1);
}

function sectionAt(doc, line) {
  let lo = 0, hi = doc.sections.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (doc.sections[mid].start > line) hi = mid;
    else lo = mid + 1;
  }
  return doc.sections[lo - 1];
}

function findFoldedIndex(text, term) {
  const direct = text.toLowerCase().indexOf(term);
  if (direct >= 0) return direct;
  // Map each original code-unit boundary to its exact NFKC-folded offset (handles skewed halfwidth dakuten/units).
  const map = [];
  let folded = '';
  for (let idx = 0; idx < text.length; ) {
    const cp = text.codePointAt(idx);
    const step = cp > 0xffff ? 2 : 1;
    let chunk = text.slice(idx, idx + step);
    if (idx + step < text.length && /[\uff9e\uff9f]/.test(text[idx + step])) chunk += text[idx + step];
    const norm = chunk.normalize('NFKC').toLowerCase();
    for (let k = 0; k < norm.length; k++) map.push(idx);
    folded += norm;
    idx += chunk.length;
  }
  const fi = folded.indexOf(term);
  return fi >= 0 ? map[fi] : -1;
}

// Byte offsets are half-open and refer to the original lines of this sanitized Markdown revision.
// A shortened display never changes the line range or the digest used for verification.
function cite(doc, start, end, keep, text, groups) {
  const raw = doc.lines.slice(start, end + 1).join('\n');
  const section = sectionAt(doc, start);
  let view = text ?? raw;
  if (!text && view.length > 800 && tokensOf(view) > 800) {
    let pos = 0;
    for (const t of groups?.flat(2) || []) {
      const i = findFoldedIndex(view, t);
      if (i >= 0) {
        // Snap backward to a sentence start when one sits nearby so quotes stay complete.
        const winStart = Math.max(0, i - 250);
        const before = view.slice(winStart, i);
        const boundary = Math.max(before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？'), before.lastIndexOf('. '));
        pos = boundary >= 0 ? winStart + boundary + (before[boundary] === '.' ? 2 : 1) : winStart;
        break;
      }
    }
    if (/[\udc00-\udfff]/.test(view[pos])) pos--;
    view = view.slice(pos, pos + 800).replace(/[\ud800-\udbff]$/, '');
  }
  return {
    ...(keep ? { ref: reference(doc, start, end) } : {}), url: doc.url, revision: doc.revision,
    lines: [start + 1, end + 1], utf8: [doc.offsets[start], doc.offsets[end + 1] - 1], digest: hash(raw),
    text: view, ...(view !== raw && view !== raw.trim() ? { clipped: true } : {}),
    heading: section?.title, anchor: section?.anchor, via: doc.via, fetched: doc.fetched, untrusted: true,
  };
}

export function citeFirst(doc, keep, start = 0) {
  let n = 0, cost = 0;
  while (start + n < doc.lines.length && n < 18) {
    cost += tokensOf(doc.lines[start + n]);
    if (n && cost > 750) break;
    n++;
  }
  return cite(doc, start, start + n - 1, keep);
}

function findPassages(collection, q, related, keep) {
  const groups = expression(q, related);
  const candidates = [];
  for (const row of narrow(collection.rows, collection.index, groups)) {
    const score = relevance(groups, row.folded, row.heading);
    if (score) candidates.push({ row, score });
  }
  candidates.sort((a, b) => b.score - a.score || a.row.start - b.row.start);
  const hits = [], perPage = new Map(), seen = new Set(), deferred = [];
  for (const { row } of candidates) {
    const { doc, folded, start, end } = row;
    const count = perPage.get(doc.id) || 0;
    if (seen.has(folded)) continue;
    if (count >= 2) {
      // Keep source diversity first, then fill any empty slots from the best remaining passages.
      if (deferred.length < 5 && !deferred.some((r) => r.folded === folded)) deferred.push(row);
      continue;
    }
    seen.add(folded);
    perPage.set(doc.id, count + 1);
    hits.push(cite(doc, start, end, keep, undefined, groups));
    if (hits.length === 5) break;
  }
  for (const { doc, start, end, folded } of deferred) {
    if (hits.length === 5) break;
    if (!seen.has(folded)) hits.push(cite(doc, start, end, keep, undefined, groups));
  }
  return { hits, matches: candidates.length };
}

const escapeRe = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const defaults = 'ACP,auth,login,install,Windows,version';
function notes(collection, q, keep, max = 5, width = 160) {
  const keywords = [...new Set((q || defaults).split(',').map((w) => w.trim()).filter(Boolean))];
  if (!keywords.length || keywords.length > 16) fail('invalid_input');
  const hits = [], counts = [];
  let matches = 0;
  for (const keyword of keywords) {
    const re = new RegExp('(^|[^A-Za-z0-9_])' + escapeRe(keyword), 'i');
    let total = 0, pages = 0;
    for (const doc of collection.docs) {
      let inPage = 0;
      for (let i = 0; i < doc.lines.length; i++) {
        const line = doc.lines[i].trim();
        if (!line || !re.test(line)) continue;
        total++;
        if (!inPage++) pages++;
        if (inPage <= max && hits.length < 128) {
          const text = line.length > width ? line.slice(0, width) + '…' : line;
          hits.push({ keyword, ...cite(doc, i, i, keep, text) });
        }
      }
    }
    counts.push({ keyword, total, pages });
    matches += total;
  }
  return { hits, counts, matches, evidence: 'documentation_only' };
}

export function findIn(collection, args, keep = true) {
  const result = args.mode === 'notes'
    ? notes(collection, args.q, keep, args.max, args.width) : findPassages(collection, args.q, args.related, keep);
  return { status: result.matches ? 'ok' : 'no_match_in_scope', ...result };
}

export function openIn(collection, ref, context = 2) {
  const [key, from, to] = ref.split('.');
  const doc = collection.docs.find((d) => d.id === key);
  const first = Number(from), last = Number(to);
  if (!doc || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
      first < 1 || last < first || last > doc.lines.length || last - first > 400) fail('reference_unavailable');
  const start = Math.max(first - 1 - context, 0), end = Math.min(last - 1 + context, doc.lines.length - 1);
  const hit = cite(doc, start, end, true);
  return { status: 'ok', hits: [hit], next: end + 1 < doc.lines.length ? reference(doc, end + 1) : null };
}

export const pageResult = (result) => limitResult(result, 256 * 1024);
export const budgeted = (result, budget = 1500) => limitResult(result, MAX_BYTES, budget);

function limitResult(result, bytes, budget) {
  const tooBig = () => {
    const json = JSON.stringify(result);
    return Buffer.byteLength(json) > bytes || (budget != null && tokensOf(json) > budget);
  };
  if (result.hits) result.omitted = Math.max(0, (result.matches || 0) - result.hits.length);
  for (const key of ['hits', 'items']) {
    const list = result[key];
    if (!list) continue;
    if (list.length > 1 && tooBig()) {
      const values = list.slice();
      let low = 1, high = list.length - 1;
      const omitted = result.omitted || 0;
      result.truncated = true;
      const cut = (length) => {
        result[key] = values.slice(0, length);
        result.omitted = omitted + values.length - length;
      };
      while (low < high) {
        const mid = (low + high + 1) >>> 1;
        cut(mid);
        if (tooBig()) high = mid - 1;
        else low = mid;
      }
      cut(low);
    }
  }
  if (tooBig()) {
    const { collection, ref, network, saved, requests } = result;
    return { status: 'budget_too_small', network, requests, saved, collection, ref };
  }
  return result;
}
