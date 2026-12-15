// Static counterpart of web-reader/extract.mjs. No DOM, scripting, resource loading or HTML output.
import { fail, hash, id, linked, rights, sensitive, sensitiveLocal, threadPage } from './policy.js';
import { textPolicy } from './robots.js';

const voids = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const drop = new Set('script style iframe object svg canvas nav aside footer template dialog form audio video button select'.split(' '));
const blocks = new Set('address article blockquote div dl dt dd figcaption h1 h2 h3 h4 h5 h6 hr li main ol p pre section table tr ul'.split(' '));
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', colon: ':', sol: '/', num: '#', copy: '©' };
const decode = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,12});/gi, (all, key) => {
  if (key[0] !== '#') return Object.hasOwn(entities, key) ? entities[key] : all;
  const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�';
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

// A discarded private destination must not turn its label into ordinary article text.
function privateLink(href, base) {
  if (href.length > 2048 || sensitive(href)) return true;
  try {
    const url = new URL(href, base);
    return !!(url.username || url.password) || sensitive(decodeURIComponent(url.pathname));
  } catch { return true; }
}

// Check access prompts before selecting the main article. Forms and overlays may otherwise be
// discarded as page furniture while the article behind them is still present in the HTML.
const gateMarker = /(?:^|[\s_./-])(?:age[-_]?(?:check|gate|verify|verification|confirm(?:ation)?|auth)|verify[-_]?age|(?:cookie|consent|privacy|login|auth)[-_]?(?:wall|gate|required)|paywall|cf-challenge|cf-turnstile|g-recaptcha|h-captcha)(?:$|[\s_./?#-])/i;
function accessControl(tag, a) {
  if (tag === 'input' && (/^password\/?$/i.test(a.type) || /\b(?:current-password|one-time-code)\b/i.test(a.autocomplete))) return true;
  if (tag === 'form' && /(?:^|\/)(?:login|signin|sign-in|auth|consent)(?:$|[./?#_-])/i.test(a.action)) return true;
  if (gateMarker.test(a.id) || gateMarker.test(a.class)) return true;
  if (tag === 'script' || tag === 'iframe') return gateMarker.test(a.src);
  return (tag === 'dialog' || a.role === 'dialog' || a['aria-modal'] === 'true') &&
    /consent|cookie[-_ ]?(?:accept|confirm)|age[-_ ]?(?:check|verif)|同意|年齢確認/i.test([a.id, a.class, a['aria-label']].join(' '));
}

function accessPrompt(text) {
  const s = text.normalize('NFKC').replace(/\s+/gu, ' ');
  // "Verify your agent(s)" is not an age check. Keep matching age before joined markup or non-English text.
  if (/\b(?:sign in|log in|login|authentication|consent|age verification) (?:is )?required\b/i.test(s) ||
      /(?:sign in|log in|accept (?:all )?cookies|enable cookies|confirm your age) to (?:continue|view|access|proceed)/i.test(s) ||
      /cookies (?:are required|required|must be enabled)|verify (?:your age(?!nts?\b)|you are human)|enter your (?:date of birth|birth date)/i.test(s) ||
      /(?:are you|you must be) (?:at least )?(?:18|20|21|of legal drinking age)\b/i.test(s)) return true;
  const compact = s.replace(/ /g, '');
  return /年齢(?:を確認して|認証が必要|確認が必要)|(?:18|20|21)(?:歳|才)以上(?:ですか|でしょうか)|生年月日を入力して/.test(compact) ||
    /(?:ログイン|サインイン|認証|同意)(?:が必要|してください)|同意して(?:進む|続行|入場)|(?:cookie|クッキー)(?:が必要|を有効にして)/i.test(compact);
}

export function extractHtml(html, url, allowExamples = false) {
  const stack = [], parts = [], links = [], ranges = [], headings = [];
  const examples = [];
  const screen = threadPage(url) ? sensitiveLocal : sensitive;
  let title = '', lang = '', pre = 0, hidden = 0, textSize = 0, count = 0, scripts = 0, robot = '';
  let promptTail = '', noSnippet = false;
  function push(s) {
    if (!hidden && s) parts.push(s);
  }
  function close(explicit = false) {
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
      if (!f.nofollow) links.push({ url: f.link, label });
      push('](' + f.link + ')');
    }
    if (f.code) push('`');
    if (f.tag === 'pre') {
      if (explicit && f.exampleStart != null) examples.push([f.exampleStart, parts.length]);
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
      if (!pre && raw.trim()) {
        // Include prompts split by inline markup, even inside a discarded form or dialog.
        const probe = promptTail + raw;
        if (accessPrompt(probe)) fail('not_public');
        if (/^(?:年齢確認|年齢認証|同意確認|age verification|verify age)$/i.test(raw.trim()) &&
            stack.some((f) => /^(?:h[1-3]|dialog|form)$/.test(f.tag) || f.modal)) fail('not_public');
        promptTail = probe.slice(-96);
      }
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
      if (at >= 0) while (stack.length > at) close(stack.length === at + 1);
      continue;
    }
    const a = attributes(raw.slice(m[0].length));
    if (tag === 'html' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(a.lang || '')) lang = a.lang;
    if (tag === 'meta' && /^(robots|crunchsearch)$/i.test(a.name)) robot += ', ' + (a.content || '');
    if (tag === 'meta' && /^refresh$/i.test(a['http-equiv'])) fail('redirect_denied');
    // Markdown no longer has DOM offsets. Withhold all quotes if a range may be protected.
    if ('data-nosnippet' in a) noSnippet = true;
    if (accessControl(tag, a)) fail('not_public');
    if (/^(style|script|title|textarea|iframe)$/.test(tag)) {
      const tail = new RegExp('</' + tag + '\\s*>', 'ig');
      tail.lastIndex = i;
      const found = tail.exec(html);
      if (tag === 'title' && found) title = decode(html.slice(i, found.index)).trim().slice(0, 256);
      if (tag === 'script') scripts++;
      i = found ? tail.lastIndex : html.length;
      continue;
    }
    const skip = hidden > 0 || drop.has(tag) || 'hidden' in a || a['aria-hidden'] === 'true' ||
      /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(a.style || '') || a.role === 'navigation';
    const anchor = /^[a-z0-9_.:-]{1,128}$/i.test(a.id || '') && !screen(a.id) ? a.id : '';
    const f = { tag, hidden: skip, anchor };
    if (a.role === 'dialog' || a['aria-modal'] === 'true') f.modal = true;
    stack.push(f);
    if (skip) hidden++;
    else {
      if (blocks.has(tag)) push('\n');
      // Sphinx gives class signatures a definition term rather than an h1-h6 element.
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
        if (allowExamples && pre === 1) f.exampleStart = parts.length;
      }
      if (tag === 'code' && !pre) { f.code = true; push('`'); }
      if (tag === 'img' && a.alt) push(a.alt);
      if (tag === 'a' && a.href && links.length < 5000) {
        f.link = linked(a.href, url);
        f.nofollow = /\b(?:nofollow|ugc|sponsored)\b/i.test(a.rel || '');
        if (f.link) { push('['); f.start = parts.length; }
        else if (privateLink(a.href, url)) {
          push('[redacted]');
          f.hidden = true;
          hidden++;
        }
      }
      if (/^(main|article|section|div|body)$/.test(tag) || a.role === 'main') {
        f.size = textSize;
        f.range = { start: parts.length, depth: stack.length, tag: a.role === 'main' ? 'main' : tag };
      }
    }
    if (voids.has(tag) || raw.endsWith('/')) close();
  }
  while (stack.length) close();
  // Keep the web-reader selection thresholds. A plain text response has no picked element.
  const biggest = (tag) => ranges.reduce((best, r) => r.tag === tag && r.size > (best?.size || 0) ? r : best, null);
  const main = biggest('main'), article = biggest('article'), body = biggest('body');
  const size = body?.size || textSize;
  const dense = ranges.filter((r) => /^(div|section)$/.test(r.tag) && r.size >= size * 0.7).sort((a, b) => b.depth - a.depth)[0];
  const chosen = main?.size >= 20 ? main : article?.size >= Math.max(50, size * 0.4) ? article : dense || body;
  // Only real, complete pre elements qualify. Markdown fences in ordinary text have no authority.
  const end = chosen?.end ?? parts.length;
  let start = chosen?.start || 0;
  const chunks = [];
  for (const [from, to] of examples) {
    if (from < start || to > end) continue;
    chunks.push(parts.slice(start, from).join(''), parts.slice(from, to).join(''));
    start = to;
  }
  chunks.push(parts.slice(start, end).join(''));
  const markdown = trimMarkdown(chunks.join(''));
  if (accessPrompt(title) || /(?:just a moment|captcha|access denied|age verification|consent required|年齢確認|年齢認証|同意確認|^(?:ログイン|サインイン|sign in|log in|login)(?:$|[\s|｜-]))/iu.test(title)) fail('not_public');
  if (scripts && size < 80 && (!size || /(?:javascript|enable js|loading|読み込み中)/i.test(markdown) || /id=["'](?:app|root|__next)["']\s*>\s*<\//i.test(html))) fail('needs_render');
  const anchors = new Map();
  for (const h of headings) {
    if (chosen && (h.start < chosen.start || h.start >= chosen.end)) continue;
    if (!screen(h.line)) anchors.set(h.line, anchors.has(h.line) ? null : h.anchor);
  }
  return { title, lang, markdown, anchors, links: links.slice(0, 5000), picked: chosen === dense && dense ? 'text' : chosen?.tag || 'body', robot, noSnippet,
    ...(chunks.length > 1 ? { exampleParts: chunks } : {}) };
}

// Only keep known public literals. For other paths retain the constructor, never the argument.
function pathExample(line, screen) {
  if (line.length > 512) return '[redacted]';
  const m = /^(\s*(?:>>>\s+)?(?:[a-z]\d?\s*=\s*)?(?:Pure)?(?:Windows|Posix)?Path\()(['"])([^'"]+)\2(,\s*['"]\/Program Files['"])?(\)(?:\.[a-z_]\w{0,23}(?:\(\))?)?\s*)$/u.exec(line);
  if (!m) return '[redacted]';
  const masked = m[1] + m[2] + '[…]' + m[2] + m[5];
  if (screen(masked)) return '[redacted]';
  const known = m[4] ? m[3] === 'c:/Windows' : /^c:\/(?:(?:Windows|Program Files)\/?)?$/.test(m[3]);
  return known ? line : masked;
}

function sanitize(s, screen, examples = false) {
  const text = s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '');
  return text.split('\n').map((line) => !screen(line) ? line : examples ? pathExample(line, screen) : '[redacted]').join('\n');
}

export function documentOf(page, via = 'http') {
  const { url, contentType, text, headers } = page;
  const html = /html/i.test(contentType) || /^\s*(?:<!doctype html|<html\b|<head\b|<body\b)/i.test(text);
  if (via !== 'http' && html) fail('invalid_document');
  const examples = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType) &&
    /^https:\/\/docs\.python\.org\/(?:ja\/)?3\/library\/pathlib\.html$/.test(url);
  const screen = threadPage(url) ? sensitiveLocal : sensitive;
  const out = html ? extractHtml(text, url, examples) : { title: '', markdown: text, links: [], picked: null, robot: '' };
  if (!html && accessPrompt(text.slice(0, 2048))) fail('not_public');
  const policy = textPolicy((headers['x-robots-tag'] || '') + ', ' + out.robot);
  if (policy.denied) fail('use_denied');
  if (out.markdown.length > 3000000 || out.markdown.split(/\r\n?|\n/, 120001).length > 120000) fail('too_large');
  const markdown = out.exampleParts
    ? trimMarkdown(out.exampleParts.map((s, i) => sanitize(s, screen, i % 2 === 1)).join(''))
    : sanitize(out.markdown, screen).trim();
  if (!markdown) fail('empty_document');
  const license = rights(new URL(url));
  return {
    id: id(), revision: hash(markdown), title: sanitize(out.title, screen), url, via, picked: out.picked,
    requested: page.requested || url, redirects: page.redirects || [], lang: out.lang || '', anchors: out.anchors,
    extractor: 'static-1',
    fetched: page.fetched, checked: page.checked, markdown, license, untrusted: true,
    shareLimit: page.excerptAllowed && !out.noSnippet ? policy.shareLimit : 0,
    storable: !!license && !policy.noarchive && page.storable,
    links: policy.nofollow ? [] : out.links,
  };
}
