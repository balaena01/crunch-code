// Like web-reader, use the most specific match. Also merge agent groups and respect longer delays.
import { fail } from './policy.js';

// Apply the same rules to the original response and a later 304. A preview size is not a standalone "none".
export function textPolicy(value) {
  const rules = String(value || '').replace(/\bmax-(?:image|video)-preview\s*:\s*none\b/gi, ' ');
  const denied = /\b(?:none|nosnippet|noindex|noai|max-snippet\s*:\s*0)\b/i.test(rules);
  const noarchive = /\bnoarchive\b/i.test(rules);
  let shareLimit = denied || noarchive ? 0 : 160;
  // Apply the tightest limit across all headers and meta tags. A malformed cap never grants a preview.
  for (const m of rules.matchAll(/\bmax-snippet\b(?:\s*:\s*([^,\s]*))?/gi)) {
    if (m[1] === '-1') continue;
    shareLimit = /^\d+$/.test(m[1]) ? Math.min(shareLimit, Number(m[1])) : 0;
  }
  return {
    denied, noarchive, shareLimit,
    nofollow: /\bnofollow\b/i.test(rules),
  };
}

function normalized(s) {
  return encodeURI(s).replace(/%25([0-9a-f]{2})/gi, (_, pair) => {
    const c = String.fromCharCode(parseInt(pair, 16));
    return /[a-z0-9._~-]/i.test(c) ? c : '%' + pair.toUpperCase();
  });
}

// Literal pieces rather than compiling a regular expression supplied by a site.
function matches(path, rule) {
  const end = rule.endsWith('$');
  const pattern = end ? rule.slice(0, -1) : rule;
  const chunks = pattern.split('*');
  if (chunks.length === 1) return end ? path === pattern : path.startsWith(pattern);
  if (!path.startsWith(chunks[0])) return false;
  let offset = chunks[0].length;
  for (let i = 1; i < chunks.length; i++) {
    const part = chunks[i];
    if (end && i === chunks.length - 1) return path.length - part.length >= offset && path.endsWith(part);
    const pos = path.indexOf(part, offset);
    if (pos < 0) return false;
    offset = pos + part.length;
  }
  return true;
}

export function parseRobots(text) {
  if (/^\s*</.test(text) || /[\0�]/.test(text)) fail('robots_unavailable');
  const groups = [], sitemaps = [];
  let group, directives = 0;
  for (const line of text.split(/\r\n?|\n/)) {
    const row = line.split('#', 1)[0].trim();
    if (!row) continue;
    const pos = row.indexOf(':');
    if (pos < 1 || row.length > 8192) fail('robots_unavailable');
    const name = row.slice(0, pos).trim().toLowerCase(), value = row.slice(pos + 1).trim();
    if (++directives > 8192) fail('robots_unavailable');
    if (!group && ['allow', 'disallow', 'content-signal', 'crawl-delay'].includes(name)) fail('robots_unavailable');
    if (name === 'sitemap') {
      if (sitemaps.length < 20) sitemaps.push(value);
    } else if (name === 'user-agent') {
      if (!value) fail('robots_unavailable');
      if (!group || group.started) groups.push(group = { agents: [], rules: [], delay: 0 });
      group.agents.push(value.toLowerCase());
    } else if (group) {
      if (name === 'content-signal' && /(?:search|ai-input)\s*=\s*no/i.test(value)) group.denied = true;
      if (name === 'crawl-delay') {
        const ms = Math.ceil(Number(value) * 1000);
        if (!Number.isSafeInteger(ms) || ms < 0) fail('robots_unavailable');
        group.delay = Math.max(group.delay, ms);
        group.started = true;
      }
      if (name !== 'allow' && name !== 'disallow') continue;
      group.started = true;
      if (value) {
        if (!/^[/*]/.test(value)) fail('robots_unavailable');
        group.rules.push({ pattern: normalized(value), allow: name === 'allow' });
      }
    }
  }
  const ours = groups.filter((g) => g.agents.includes('crunchsearch'));
  const active = ours.length ? ours : groups.filter((g) => g.agents.includes('*'));
  const rules = active.flatMap((g) => g.rules);
  if (active.some((g) => g.denied)) fail('robots_denied');
  return {
    delay: active.reduce((d, g) => Math.max(d, g.delay), 1000),
    sitemaps,
    allows(u) {
      const path = normalized(u.pathname + u.search);
      let best = -1, accepted = true;
      for (const { pattern, allow } of rules) {
        if (!matches(path, pattern)) continue;
        const length = pattern.replace(/[*$]/g, '').length;
        if (length > best || (allow && length === best)) { accepted = allow; best = length; }
      }
      return accepted;
    },
  };
}
