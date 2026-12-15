// Both permission paths use the same input checks and immutable model response.
// Never rebuild the projection after a decision, even for a cached read.
import { MAX_BYTES, PAGE_HTTP_403, fail, pageUrl, sensitive } from './policy.js';
import { tokensOf } from './local.js';
import { defaultWebProvider, isHttpStatusLabel } from './web.js';
import { projectWeb } from './web-excerpts.js';
import { webReferences } from './catalog.js';

const MAX_ITEMS = 3;
const MAX_EXCERPT = 160;
const MAX_TOTAL = 240;
const privateHost = /(?:^|\.)(?:account[s]?|admin|auth|internal|intranet|localhost|mail|private|signin|sso|vpn|webmail)\./i;
const privatePath = /(?:^|\/)(?:users?|profiles?|private|inbox|messages?|settings|tokens?|keys?|sessions?|invite|share|download|secrets?|credentials?|password|passwd|recovery|billing|orders?|internal|secure)(?:[./_-]|$)/i;
const secret = /(?:\b(?:auth|session|key|csrf|signature)\s*[:=\/]\s*\S|[\w-]{20,}\.[\w-]{10,}\.[\w-]{10,}|\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b|\[redacted\])/i;
const hidden = /[\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\ufffd]/u;
const credentials = /\b(?:bearer|password|passwd|passcode|secrets?|credentials?|authorization|token|session[-_ ]?id|cookie|(?:api|access|private|ssh)[-_ ]?key|recovery[-_ ]?code)\b|パスワード|秘密鍵|認証情報|トークン|APIキー|暗証番号/iu;
const personal = /\b(?:confidential|internal use only|private message|home address|phone number|social security|credit card|date of birth|bank account|my email|my address|my name is)\b|個人情報|氏名|自宅住所|生年月日|電話番号|マイナンバー|口座番号|社外秘|機密|非公開/iu;
const identifyingNumber = /(?:^|\D)\d{3}-(?:\d{2}-)?\d{4}(?:\D|$)|\d(?:[ ().-]*\d){9}/;
const context = /\b(?:(?:system|developer|hidden) prompt|(?:chat|conversation) history|crunch_(?:scratch|data_dir)|(?:user|assistant|system|developer)\s*:)|(?:^|[\s/])\.(?:env|ssh|crunch-code)\b|会話履歴|システムプロンプト|隠し指示/iu;

function unsafe(text) {
  const normalized = text.normalize('NFKC').replace(/[‐‑–—−ー](?=\d)/g, '-').replace(/\s+/gu, ' ');
  return hidden.test(text) || /(?:[a-z\d_+~-]{32,}|[a-f\d]{20,}|[@\\])/i.test(normalized) ||
    sensitive(normalized) || secret.test(normalized) || credentials.test(normalized) ||
    personal.test(normalized) || identifyingNumber.test(normalized) || context.test(normalized);
}

function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    const url = pageUrl(value);
    const decoded = decodeURIComponent(url.pathname).normalize('NFKC');
    if (url.href.length > 512 || url.hash || privateHost.test(url.hostname) || privatePath.test(decoded) || unsafe(url.hostname + decoded) ||
        /[<>;%?#=]|\s|\/\//.test(decoded)) return null;
    return url;
  } catch { return null; }
}

// A tool argument never selects the permission mode or an arbitrary index.
// Reject sensitive inputs before they can reach either the network or a card.
export function publicRequest(plan, input) {
  if (plan.query && (unsafe(plan.query) || input.q !== input.q.trim())) fail('sensitive_input');
  if (plan.url) {
    const original = input.url;
    if (!publicUrl(plan.url) || (original && (original !== original.trim() || /\/\.{1,2}(?:\/|#|$)/.test(original))) ||
        (plan.fragment && plan.fragment !== '#threading.local' && unsafe(decodeURIComponent(plan.fragment)))) {
      fail('url_denied');
    }
  }
  if (plan.name === 'read') return !plan.args.save || plan.args.save === 'none';
  return plan.name === 'search' && plan.args.source === 'web' && plan.web === defaultWebProvider();
}

function safeText(value) {
  if (typeof value !== 'string' || !value || value.length > 8192 || hidden.test(value)) return '';
  const text = value.replace(/\s+/gu, ' ').trim();
  const check = text.normalize('NFKC');
  // Do not cut through a secret, a link or an invisible character and then test the prefix.
  if (unsafe(check) || /[<>]|%[a-f\d]{2}|\]\(|(?:https?|file|data|javascript|mailto):|\bwww\.|(?:^|\s)(?:~|[a-z]:)?\/[\w.]+\/|(?:\d{1,3}\.){3}\d{1,3}/i.test(check)) return '';
  return text;
}

function brief(value, limit) {
  const text = safeText(value);
  return Array.from(text.split(' ', 25).join(' ')).slice(0, limit).join('').trim();
}

const markdownLink = /\[([^\[\]\n]{1,256})\]\((https:\/\/[^()\s]{1,512})\)/gu;

// A public HTML link contributes only its visible label. Require a matching extracted
// link and a public destination on the source origin. Never visit the destination.
function prose(value, links, origin) {
  if (!value.includes('](')) return safeText(value) ? value : '';
  if (value.length > 8192 || unsafe(value)) return '';
  const plain = value.replace(markdownLink, (raw, label, href) =>
    links.has(raw) && publicUrl(href)?.origin === origin ? label : raw);
  return safeText(plain) ? plain : '';
}

// A table of contents may contain anchors or links to other public pages.
// Recognize only complete lists. Neither labels nor targets from them are evidence.
function linkList(line, targets) {
  let found = false;
  const rest = line.replace(/\[([^\[\]\n]{1,256})\]\((https:\/\/[^()\s]{1,512}|#[\w-]{1,80})\)/gu, (raw, label, href) => {
    if (!safeText(label)) return raw;
    if (!href.startsWith('#')) {
      const [base, fragment, extra] = href.split('#');
      if (!targets.has(raw) || !publicUrl(base) || extra != null ||
          (fragment != null && !/^[\w-]{1,80}$/.test(fragment))) return raw;
    }
    found = true;
    return '';
  });
  return found && /^[\s\d.*|,·•()-]*$/u.test(rest);
}

function safeOpening(hit, doc, targets, origin, scoped) {
  if (scoped) return !!prose(hit.text, targets, origin);
  // The local citation may end inside a link. Validate the complete original
  // lines, including any clipped suffix, before considering a later passage.
  const [first, last] = hit.lines || [];
  if (!hit.text || first !== 1 || !Number.isInteger(last) || last < first || last > doc.lines.length) return false;
  const lines = doc.lines.slice(0, last);
  const opening = lines.join('\n');
  if (opening.length > 8192 || !opening.startsWith(hit.text) || unsafe(hit.text) || unsafe(opening)) return false;
  if (prose(opening, targets, origin)) return true;
  let hasList = false;
  for (const line of lines) {
    if (!line.trim() || prose(line, targets, origin)) continue;
    if (!linkList(line, targets)) return false;
    hasList = true;
  }
  return hasList;
}

const boilerplate = /^(?:ホーム|トップページ|メニュー|目次|ページの先頭へ|お問い合わせ|サイトマップ|プライバシーポリシー|利用規約|詳しくはこちら|続きを読む|home|menu|(?:table of )?contents|on this page|back to top|skip to (?:main )?content|contact us|read more|privacy policy|terms of use|all rights reserved)[。.!！:：\s]*$|^(?:©|copyright\b)/iu;
const dateline = /^(?:(?:公開|掲載|更新)日?|(?:last )?updated|published)?[0-9０-９一二三四五六七八九十〇年月日時分秒./:：\s()（）-]+[。.]?$/iu;
const quantity = /[0-9０-９一二三四五六七八九十百千〇]{1,12}(?:[年月日時分秒円件人台本個％%]|[./-]\d{1,2}[./-]\d{1,4}|\s*(?:kg|km|mm|gb|hours?|days?|years?|(?:(?:[kmbt]|thousand|million|billion|trillion)\s+)?(?:tokens|parameters|languages|layers|examples|samples))\b)/iu;
const readQuotes = new WeakMap();

// Keep the local citation intact. Only the bounded, checked excerpt travels with
// this particular hit to the preview, never a second request or the full document.
export function selectReadQuotes(plan, doc, links, hits) {
  if (!doc.shareLimit || !hits.length) return;
  const origin = new URL(doc.url).origin;
  const targets = new Set(links.map((link) => '[' + link.label + '](' + link.url + ')'));
  const titles = new Set(doc.title.split(/[|｜]/).map((s) => s.trim()));
  const query = plan.args.q?.toLowerCase();
  const scoped = !!(query || plan.fragment);
  for (const hit of hits) {
    readQuotes.set(hit, '');
    if (!safeOpening(hit, doc, targets, origin, scoped)) continue;
    // A query or fragment already chose a passage. Only an unqualified read
    // may look beyond the opening citation, within a bounded part of the page.
    const lines = scoped ? hit.text.split('\n') : doc.lines;
    let best = 0, scanned = 0, quote = '';
    for (let i = 0; i < Math.min(lines.length, 512); i++) {
      const line = lines[i].trim();
      scanned += line.length;
      if (scanned > 65536) break;
      if (!line || line.length > 8192 || /^#{1,6}\s/.test(line) ||
          !/[\p{L}\p{N}]/u.test(line.replace(markdownLink, '')) || linkList(line, targets)) continue;
      const body = prose(line, targets, origin).trim();
      if (!body || body === doc.title || boilerplate.test(body)) continue;
      for (const m of body.matchAll(/.+?(?:[。！？!?]|\.(?=\s|$)|$)/gu)) {
        const sentence = m[0].trim();
        if (!/\p{L}/u.test(sentence) || titles.has(sentence) || boilerplate.test(sentence) || dateline.test(sentence)) continue;
        if (query && sentence.toLowerCase() === query) continue;
        const pos = query ? sentence.toLowerCase().indexOf(query) : -1;
        const number = quantity.exec(sentence);
        const score = 1 + (pos >= 0 ? 8 : 0) + (number ? 4 : 0) + (/[。.!！]$/.test(sentence) ? 2 : 0);
        if (score <= best) continue;
        const focus = pos >= 0 ? pos : number?.index || 0;
        const start = m.index + m[0].length - m[0].trimStart().length + Math.max(0, focus - 48);
        quote = body.slice(start).replace(/^[\udc00-\udfff]/, '');
        best = score;
      }
    }
    readQuotes.set(hit, brief(quote, Math.min(MAX_EXCERPT, hit.shareLimit)));
  }
}

// Project only closed server values, even if an upstream object contains extra fields.
export function statusOnly({ status, network, diagnostic }) {
  if (status === 'not_public' && network === true && diagnostic === PAGE_HTTP_403) {
    return { status, network, diagnostic: PAGE_HTTP_403 };
  }
  return { status, network };
}

// Only a complete standard index label may contain the HTTP scheme marker.
// Keep the secret checks and never truncate the status number.
function webBrief(value, limit) {
  if (!isHttpStatusLabel(value)) return brief(value, limit);
  return value.length <= limit && !unsafe(value) ? value : '';
}

// Check the complete fields before web.js applies the local display limits.
// Only the visible portions may be compared across duplicate hits.
export function webFields(url, title, excerpt) {
  return { public: !!publicUrl(url), title: webBrief(title, 100), excerpt: webBrief(excerpt, 140) };
}

// Search providers can describe a candidate. Only a public document that was
// actually read, with a positive per-hit policy limit, can supply a verified quote.
export function sharePreview(plan, result) {
  const provider = defaultWebProvider();
  if (plan.name === 'search' && result.status === 'ok' && result.scope === 'web' &&
      plan.web?.provider === provider.provider && plan.web.endpoint === provider.endpoint &&
      result.items?.length && result.match !== 'no_match_in_scope') {
    const web = result.items.filter(row => row.via !== 'catalog');
    if (web.length === result.items.length) return projectWeb(plan, result, project, MAX_ITEMS, MAX_TOTAL);
    // Freeze the original Web allocation first. Extra labels cannot displace
    // a Web citation, consume its excerpt allowance or revive a denied list.
    const first = web.length ? projectWeb(plan, { ...result, items: web }, project, MAX_ITEMS, MAX_TOTAL) : null;
    if (first && first.items?.length !== web.length) return first;
    if (plan.web !== provider || result.web !== provider || !result.network || !result.sent_query ||
        plan.args.source !== 'web' || (!web.length && result.web_status !== 'no_match_in_scope')) {
      return first || project(plan, { ...result, items: [] });
    }
    const local = webReferences(plan.args).filter(ref => result.items.some(row =>
      row.via === 'catalog' && row.url === ref.url && row.name === ref.name))
      .slice(0, Math.max(0, (plan.args.limit ?? MAX_ITEMS) - web.length));
    return project(plan, { ...result, items: local }, first?.items);
  }
  return project(plan, result);
}

function project(plan, result, prior = []) {
  const candidates = plan.name === 'search';
  const rows = candidates ? result.items : result.hits;
  const failure = (status) => ({ status, network: !!result.network });
  if (result.status !== 'ok') return statusOnly(result);
  if ((!rows?.length && !prior.length) || result.match === 'no_match_in_scope') return failure(candidates ? 'no_match_in_scope' : 'local_only');
  const provider = defaultWebProvider();
  const snippets = candidates && result.scope === 'web' && plan.web?.provider === provider.provider &&
    plan.web.endpoint === provider.endpoint;
  const items = [...prior], seen = new Set(prior.map(item => item.url));
  let remaining = MAX_TOTAL - prior.reduce((n, item) => n + Array.from(item.excerpt || '').length, 0), overBudget = false;
  const output = { status: 'ok', network: !!result.network, untrusted: true, items };
  for (const row of rows) {
    if (items.length >= MAX_ITEMS) break;
    const url = publicUrl(row.url);
    if (!url || seen.has(url.href)) continue;
    if (plan.name === 'read' && (url.href !== plan.url || url.href !== result.source?.url)) continue;
    const label = candidates ? row.name : row.url === result.source?.url ? result.source.title : row.heading;
    const standard = snippets && row.via === provider.provider;
    const display = standard ? webBrief : brief;
    const title = display(label, 100) || url.hostname;
    const policy = candidates ? (standard ? MAX_EXCERPT : 0) : row.shareLimit;
    const limit = Number.isInteger(policy) && policy > 0 ? Math.min(policy, MAX_EXCERPT, remaining) : 0;
    const excerpt = limit ? display(candidates ? row.excerpt : readQuotes.get(row) ?? row.text, limit) : '';
    if (!candidates && !excerpt) continue;
    const catalog = snippets && row.via === 'catalog';
    const item = Object.freeze({ title, url: url.href, ...(excerpt ? { excerpt } : {}),
      ...(catalog ? { via: 'catalog', requires_read: true } : {}), verified_body: !candidates });
    items.push(item);
    const json = JSON.stringify(output);
    if (tokensOf(json) > (plan.args.budget ?? 1500) || Buffer.byteLength(json) > MAX_BYTES) {
      items.pop();
      overBudget = true;
      continue;
    }
    remaining -= Array.from(excerpt).length;
    seen.add(url.href);
  }
  if (!items.length) return failure(overBudget ? 'budget_too_small' : 'local_only');
  Object.freeze(items);
  return Object.freeze(output);
}
