// Basic input, URL scheme and error code policy for Crunch Search.
import { createHash, randomBytes } from 'node:crypto';

export class SearchFault extends Error {
  constructor(code, reason) {
    super(code);
    if (isSourceReason(reason)) this.sourceReason = reason;
  }
}

const sourceReasons = new Set([
  'empty', 'filtered_match', 'filtered_unsafe',
  'http_401', 'http_403', 'http_404', 'http_407', 'http_429', 'http_5xx', 'http_status',
  'content_type', 'json_parse', 'schema',
  'upstream_error', 'network', 'cooldown', 'deadline', 'redirect', 'policy', 'size',
]);
export const isSourceReason = (code) => sourceReasons.has(code);
export const fail = (code, reason) => { throw new SearchFault(code, reason); };
export const codeOf = (e) => e instanceof SearchFault ? e.message : 'unavailable';
export const reasonOf = (e) => e instanceof SearchFault && isSourceReason(e.sourceReason) ? e.sourceReason : undefined;

export const PAGE_HTTP_403 = 'page_http_403';
const readDiagnostics = new Set([PAGE_HTTP_403, 'page_auth_required']);
export const isReadDiagnostic = (code) => readDiagnostics.has(code);
class PageForbidden extends SearchFault {}
export const refusePage = (diagnostic = PAGE_HTTP_403) => {
  const error = new PageForbidden('not_public');
  if (isReadDiagnostic(diagnostic)) error.diagnostic = diagnostic;
  throw error;
};
export const diagnosticOf = (error) => error instanceof PageForbidden ? error.diagnostic : undefined;

export const id = () => randomBytes(12).toString('hex');
export const hash = (text) => createHash('sha256').update(text).digest('hex');
export const MiB = 1024 * 1024;
export const VERSION = '2026-12-14';
export const ABORT_ARTICLE = 'https://developer.mozilla.org/en-US/docs/Web/API/AbortController';
export const threadPage = (url) => /^https:\/\/docs\.python\.org\/(?:ja\/)?3\/library\/threading\.html$/.test(url);
export const MAX_BYTES = 24 * 1024;
export const COLLECTION_TTL = 24 * 3600 * 1000;
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;

export const isLanguageKey = key => /^(?:hl|lang(?:uage)?|locale)$/i.test(key);

export function plain(value, max = 256) {
  if (typeof value !== 'string' || value.length > max || CONTROL.test(value)) fail('invalid_input');
  return value.trim();
}

export function pageUrl(input, base = undefined) {
  if (typeof input !== 'string' || input.length > 2048 || CONTROL.test(input)) fail('invalid_input');
  const s = input.trim();
  if (!s || /[\s\\]/.test(s)) fail('url_denied');
  let u;
  try {
    u = new URL(s, base);
  } catch {
    fail('url_denied');
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.href.length > 2048) {
    fail('url_denied');
  }
  return u;
}

export function linked(href, base) {
  try { return pageUrl(href, base).href; } catch { return null; }
}

export function sourceOf(u) {
  if (u.search) return null;
  if (u.origin === 'https://docs.python.org' && /^\/(?:ja\/)?3\/library\/(?:[a-z0-9_.-]+\.html)?$/.test(u.pathname)) return 'python';
  if (u.origin === 'https://developer.mozilla.org' &&
      /^\/(?:ja|en-US)\/docs\/Web\/HTTP\/Reference\/Headers(?:\/[A-Za-z0-9-]+)?$/.test(u.pathname)) return 'http';
  return null;
}

export function rights(u) {
  const source = sourceOf(u);
  if (source === 'python') return { license: 'PSF-2.0', terms: 'https://docs.python.org/3/license.html' };
  if (source === 'http') return { license: 'CC BY-SA 2.5+', terms: 'https://developer.mozilla.org/ja/docs/MDN/Writing_guidelines/Attrib_copyright_license' };
  return null;
}

export function bibliographic(q) {
  const term = plain(q);
  if (!term) fail('invalid_input');
  const u = new URL('https://api.crossref.org/works');
  u.search = new URLSearchParams({ 'query.bibliographic': term, rows: '5', select: 'DOI,title' }).toString();
  return u;
}
