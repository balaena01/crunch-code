// Static HTML/text extractor. No DOM execution, scripting, or subresource loading.
import { fail, hash, id, linked, MAX_BYTES, rights } from './policy.js';

const voids = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const drop = new Set('script style iframe object svg canvas nav aside footer template dialog form audio video button select'.split(' '));
const blocks = new Set('address article blockquote div dl dt dd figcaption h1 h2 h3 h4 h5 h6 hr li main ol p pre section table tr ul'.split(' '));
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', colon: ':', sol: '/', num: '#', copy: '©' };
const decode = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,12});/gi, (all, key) => {
  if (key[0] !== '#') return Object.hasOwn(entities, key) ? entities[key] : all;
  const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
});

function attributes(raw) {
  const values = Object.create(null);
  for (const m of raw.matchAll(/([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = m[1].toLowerCase();
    if (!(key in values)) values[key] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return values;
}

// Bound both the number of tags and the length scanned for a closing bracket.
function tagEnd(s, pos) {
  let quoted = '';
  for (let i = pos; i < s.length && i < pos + 32768; i++) {
    const ch = s[i];
    if (quoted) { if (ch === quoted) quoted = ''; }
    else if (ch === '"' || ch === "'") quoted = ch;
    else if (ch === '>') return i;
  }
  fail('invalid_document');
}

function trimMarkdown(text) {
  return text.replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractHtml(html, url) {
  const stack = [], parts = [], links = [], ranges = [], headings = [];
  let title = '', lang = '', pre = 0, hidden = 0, textSize = 0, count = 0;
  function push(s) {
    if (!hidden && s) parts.push(s);
  }
  function close() {
    const f = stack.pop();
    if (f.hidden) { hidden--; return; }
    if (hidden) return;
    if (f.heading && headings.length < 4096) {
      const line = parts.slice(f.heading.start).join('').trim();
      if (line.length <= 512) headings.push({ ...f.heading, line });
    }
    if (f.range && textSize > f.size) ranges.push({ ...f.range, size: textSize - f.size, end: parts.length });
    if (f.link) {
      const label = parts.slice(f.start, f.start + 80).join('').slice(0, 1024).replace(/\s+/g, ' ').replace(/`/g, '').trim().slice(0, 256);
      links.push({ url: f.link, label });
      push('](' + f.link + ')');
    }
    if (f.code) push('`');
    if (f.tag === 'pre') {
      pre--;
      push('\n```\n');
    }
    if (f.tag === 'td' || f.tag === 'th') push(' | ');
    if (blocks.has(f.tag) || f.tag === 'br') push('\n');
  }
  let i = 0;
  while (i < html.length) {
    if (++count > 200000 || stack.length > 128) fail('too_large');
    if (html[i] !== '<' || !/[a-z/!?]/i.test(html[i + 1] || '')) {
      const end = html.indexOf('<', i + 1);
      let raw = html.slice(i, end < 0 ? undefined : end);
      i = end < 0 ? html.length : end;
      raw = decode(raw);
      if (hidden) continue;
      if (!pre) raw = raw.replace(/\s+/gu, ' ');
      textSize += raw.trim().length;
      push(raw);
      continue;
    }
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const end = tagEnd(html, i + 1), raw = html.slice(i + 1, end);
    i = end + 1;
    const m = /^(\/?)([a-z][\w:-]*)/i.exec(raw);
    if (!m) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let at = stack.length - 1;
      while (at >= 0 && stack[at].tag !== tag) at--;
      if (at >= 0) while (stack.length > at) close();
      continue;
    }
    const a = attributes(raw.slice(m[0].length));
    if (tag === 'html' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(a.lang || '')) lang = a.lang;
    if (/^(style|script|title|textarea|iframe)$/.test(tag)) {
      const tail = new RegExp('</' + tag + '\\s*>', 'ig');
      tail.lastIndex = i;
      const found = tail.exec(html);
      if (tag === 'title' && found) title = decode(html.slice(i, found.index)).trim().slice(0, 256);
      i = found ? tail.lastIndex : html.length;
      continue;
    }
    const f = { tag };
    const skip = hidden > 0 || drop.has(tag) || 'hidden' in a || a['aria-hidden'] === 'true' ||
      /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(a.style || '') || a.role === 'navigation';
    const anchor = /^[a-z0-9_.:-]{1,128}$/i.test(a.id || '') ? a.id : '';
    f.hidden = skip;
    f.anchor = anchor;
    stack.push(f);
    if (skip) hidden++;
    else {
      if (blocks.has(tag)) push('\n');
      if (tag === 'dt' && anchor === 'threading.local') {
        f.heading = { start: parts.length, anchor };
        push('#### ');
      } else if (/^h[1-6]$/.test(tag)) {
        const parent = stack[stack.length - 2];
        const target = anchor || (parent?.tag === 'section' ? parent.anchor : '');
        if (target) f.heading = { start: parts.length, anchor: target };
        push('#'.repeat(Number(tag[1])) + ' ');
      }
      if (tag === 'li') push('- ');
      if (tag === 'tr') push('| ');
      if (tag === 'pre') {
        pre++;
        push('```\n');
      }
      if (tag === 'code' && !pre) { f.code = true; push('`'); }
      if (tag === 'img' && a.alt) push(a.alt);
      if (tag === 'a' && a.href && links.length < 5000) {
        f.link = linked(a.href, url);
        if (f.link) { push('['); f.start = parts.length; }
      }
      if (/^(main|article|section|div|body)$/.test(tag) || a.role === 'main') {
        f.size = textSize;
        f.range = { start: parts.length, depth: stack.length, tag: a.role === 'main' ? 'main' : tag };
      }
    }
    if (voids.has(tag) || raw.endsWith('/')) close();
  }
  while (stack.length) close();
  const biggest = (tag) => ranges.reduce((best, r) => r.tag === tag && r.size > (best?.size || 0) ? r : best, null);
  const main = biggest('main'), article = biggest('article'), body = biggest('body');
  const size = body?.size || textSize;
  const dense = ranges.filter((r) => /^(div|section)$/.test(r.tag) && r.size >= size * 0.7).sort((a, b) => b.depth - a.depth)[0];
  const chosen = main?.size >= 20 ? main : article?.size >= Math.max(50, size * 0.4) ? article : dense || body;
  const end = chosen?.end ?? parts.length;
  const start = chosen?.start || 0;
  const markdown = trimMarkdown(parts.slice(start, end).join(''));
  const anchors = new Map();
  for (const h of headings) {
    if (chosen && (h.start < chosen.start || h.start >= chosen.end)) continue;
    anchors.set(h.line, anchors.has(h.line) ? null : h.anchor);
  }
  return { title, lang, markdown, anchors, links: links.slice(0, 5000), picked: chosen === dense && dense ? 'text' : chosen?.tag || 'body' };
}

function sanitize(s) {
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '');
}

export function documentOf(page, via = 'http') {
  const { url, contentType, text } = page;
  const html = /html/i.test(contentType) || /^\s*(?:<!doctype html|<html\b|<head\b|<body\b)/i.test(text);
  if (via !== 'http' && html) fail('invalid_document');
  const out = html ? extractHtml(text, url) : { title: '', markdown: text, links: [], picked: null };
  if (out.markdown.length > 3000000 || out.markdown.split(/\r\n?|\n/, 120001).length > 120000) fail('too_large');
  const markdown = sanitize(out.markdown).trim();
  if (!markdown) fail('empty_document');
  const license = rights(new URL(url));
  return {
    id: id(), revision: hash(markdown), title: sanitize(out.title), url, via, picked: out.picked,
    requested: page.requested || url, redirects: page.redirects || [], lang: out.lang || '', anchors: out.anchors,
    extractor: 'static-1',
    fetched: page.fetched, checked: page.checked, markdown, license, untrusted: true,
    shareLimit: MAX_BYTES,
    storable: true,
    links: out.links,
  };
}
