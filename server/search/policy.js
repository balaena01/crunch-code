// Policy is independent of the UI, provider and transport. Only closed error codes leave the host.
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export class SearchFault extends Error {}
export const fail = (code) => { throw new SearchFault(code); };
export const codeOf = (e) => e instanceof SearchFault ? e.message : 'unavailable';
// Keep the existing denial code for cache revocation and older clients.
export const PAGE_HTTP_403 = 'page_http_403';
class PageForbidden extends SearchFault {}
export const refusePage = () => { throw new PageForbidden('not_public'); };
export const diagnosticOf = (error) => error instanceof PageForbidden ? PAGE_HTTP_403 : undefined;
export const id = () => randomBytes(12).toString('hex');
export const hash = (text) => createHash('sha256').update(text).digest('hex');
export const MiB = 1024 * 1024;
export const VERSION = '2026-12-14';
export const ABORT_ARTICLE = 'https://developer.mozilla.org/en-US/docs/Web/API/AbortController';
export const threadPage = (url) => /^https:\/\/docs\.python\.org\/(?:ja\/)?3\/library\/threading\.html$/.test(url);
const THREAD_FRAGMENT = '#threading.local';
export const MAX_BYTES = 24 * 1024;
export const COLLECTION_TTL = 24 * 3600 * 1000;
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
export const SECRET = /(?:[\w.+-]{1,80}@[\w.-]{1,254}\.[a-z]{2,}|(?:^|[\s"'])(?:[a-z]:[\\/]|\\\\|~\/|\/(?:Users|home|etc|private|var)\/)|\b(?:bearer|basic)\s+[a-z0-9.+/_=-]{6,}|(?:api[-_ ]?key|access[-_ ]?token|password|passwd|secret|authorization|signature|cookie|sessionid|private[-_ ]?key)\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY|(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[a-z\d_-]{12,}|[\da-f]{32,}|[\w.-]{1,80}\.(?:local|internal|intranet|lan|corp|home\.arpa|ts\.net)\b)/i;

export function sensitive(value) {
  const s = String(value).normalize('NFKC');
  if (SECRET.test(s)) return true;
  return (s.match(/[a-zA-Z0-9_=-]{36,}/g) || []).some((t) => /[A-Z]/.test(t) && /[a-z]/.test(t) && /\d/.test(t));
}

// Only for local search and the official threading chapter. Never use for a network destination or query.
export function sensitiveLocal(value) {
  return sensitive(value.replace(/(?<![\w.:/@-])threading\.local(?![\w.-])/g, 'threading_local'));
}

export function plain(value, max = 256, screen = sensitive) {
  if (typeof value !== 'string' || value.length > max || CONTROL.test(value)) fail('invalid_input');
  if (screen(value)) fail('sensitive_input');
  return value.trim();
}

// Adapted from the user's web-reader/net.mjs. No private/test-address override.
export function publicAddress(ip) {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (kind !== 6 || /[%\.]/.test(ip)) return false;
  const [a, b] = ip.split(':').map((s) => parseInt(s || '0', 16));
  // Allow global unicast only. Exclude translation, tunnelling and special allocations.
  return a >= 0x2000 && a < 0x4000 && a !== 0x2002 && (a & 0xfff0) !== 0x3ff0 &&
    !(a === 0x2001 && (b < 0x200 || b === 0xdb8));
}

const PRIVATE_NAME = /(?:^|\.)(?:local|localhost|localdomain|invalid|internal|intranet|corp|test|example|onion|lan|home|home\.arpa|ts\.net|arpa|alt)$/;
const BLOCKED_SITE = /(?:^|\.)(?:qiita\.com|google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.[a-z.]+|api\.crossref\.org|api\.github\.com|tavily\.com)$/;
const ACTION = /(?:^|\/)(?:api|graphql|search|admin|account|auth|login|logout|signin|signout|oauth|consent|unsubscribe|reset|checkout|callback|delete|\.git|\.env|\.well-known)(?:[./_-]|$)/i;

function publicHost(h) {
  return /^[a-z\d.-]+\.[a-z]{2,63}$/.test(h) && h.length <= 253 && !isIP(h) &&
    !h.split('.').some((x) => !x || x.length > 63 || /^-|-$|^xn--/.test(x)) &&
    !PRIVATE_NAME.test(h) && !BLOCKED_SITE.test(h) && !/^(?:api|admin|login|auth|sso|vpn|private|mail)\./.test(h);
}

// A user-managed index may live on search.*. Only the adapter can add the fixed /search path.
export function indexOrigin(input) {
  const value = plain(input, 262);
  if (!/^https:\/\/[a-z0-9.-]+\/?$/i.test(value)) fail('url_denied');
  let u;
  try { u = new URL(value); } catch { fail('url_denied'); }
  if (!publicHost(u.hostname) || /(?:^|\.)(?:wiby\.(?:me|org)|mwmbl\.org|freeserp\.ai)$/i.test(u.hostname)) fail('url_denied');
  return u.origin;
}

export function pageUrl(input, base = undefined) {
  // A Sphinx anchor is stripped before the request. Keep all host, path and unrelated fragment checks strict.
  const chapter = typeof input === 'string' && input.endsWith(THREAD_FRAGMENT);
  const s = chapter
    ? plain(input.slice(0, -THREAD_FRAGMENT.length), 2048 - THREAD_FRAGMENT.length) + THREAD_FRAGMENT
    : plain(input, 2048);
  if (!s || /[\s\\?]|%(?:2f|2e|5c|25|3f|23|00)/i.test(s) || (!base && !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[\/#]|$)/i.test(s))) fail('url_denied');
  let u, decoded;
  try {
    u = new URL(s, base);
    decoded = decodeURIComponent(u.pathname + (chapter ? '' : u.hash)).normalize('NFKC');
  } catch { fail('url_denied'); }
  const h = u.hostname;
  if (chapter && (u.hash !== THREAD_FRAGMENT || !threadPage(u.origin + u.pathname))) fail('url_denied');
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search ||
      !publicHost(h) || /^search\./.test(h) ||
      (ACTION.test(decoded) && u.href !== ABORT_ARTICLE) ||
      CONTROL.test(decoded) || sensitive(decoded) || /[?@\\=]/.test(decoded) || u.href.length > 2048) fail('url_denied');
  return u;
}

export function linked(href, base) {
  try { return pageUrl(href, base).href; } catch { return null; }
}

export function sourceOf(u) {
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

// Search strings may never become arbitrary request URLs, even via an adapter.
export function bibliographic(q) {
  const term = plain(q);
  if (!term || /(?:[":@\/\\?=]|\bOR\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/u.test(term)) fail('invalid_input');
  const u = new URL('https://api.crossref.org/works');
  u.search = new URLSearchParams({ 'query.bibliographic': term, rows: '5', select: 'DOI,title' }).toString();
  return u;
}
