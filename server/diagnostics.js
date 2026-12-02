// Diagnostics: a text a person reads and then copies into an issue by hand (OPTIONS → DATA). Nothing here sends
// anything anywhere: GET /api/diagnostics only hands the text to the page (server/index.js builds the facts).
//   - in: the app's version and git commit, the OS, Node, each harness (found? its version, signed in?), the kinds of
//     models set up, the default permission, the kernel, the number of sessions, and the recent errors (kept in
//     memory only, the newest MAX_ERRORS)
//   - out: keys and tokens (by their shape, and every value we know: the providers' keys, the equipments' values,
//     secret-named environment variables), e-mail addresses, account names and plans, base URLs; the home folder
//     becomes "~" and the user name "<user>"
import os from 'node:os';
import { redactText } from './skills/digest.js';

export const MAX_ERRORS = 20;
const MAX_MESSAGE = 400;
const errors = [];

// one recent error. where: 'turn' (a turn's error) or 'server' (what the server printed as a warning or an error);
// harness: the kind of AI the turn used (claude-code, deepseek, custom …), never a name the user gave
export function recordError({ where = 'server', harness = '', message = '' } = {}) {
  const text = String(message ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE);
  if (!text) return;
  errors.push({ at: Date.now(), where: String(where).slice(0, 20), harness: String(harness || '').slice(0, 40), message: text });
  if (errors.length > MAX_ERRORS) errors.splice(0, errors.length - MAX_ERRORS);
}
export const recentErrors = () => errors.map((e) => ({ ...e }));

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function userName() {
  try {
    return os.userInfo().username || '';
  } catch {
    return '';
  }
}

// free text (an error, a harness's message) → text that can be pasted anywhere.
// secrets: values to take out wherever they appear; urls: base URLs and their hosts (→ "<base url>")
export function cleanText(text, { secrets = [], urls = [], home = os.homedir(), user = userName() } = {}) {
  // a URL with a user (and a password) before its host: first, before "pw@host" would pass for an e-mail address
  let s = String(text ?? '').replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[secret]@');
  s = redactText(s);
  // values we know, longest first (a key that holds another one is taken out whole)
  const known = (list, mark) =>
    [...new Set(list.map((v) => String(v ?? '')).filter((v) => v.length >= 6))].sort((a, b) => b.length - a.length).map((v) => [v, mark]);
  for (const [v, mark] of [...known(secrets, '[secret]'), ...known(urls, '<base url>')]) s = s.replace(new RegExp(esc(v), 'gi'), mark);
  // the home folder, written with either slash, and the way Git Bash writes it (/c/Users/…)
  if (home && home.length > 3) {
    const fwd = home.replace(/\\/g, '/');
    const bash = /^[A-Za-z]:\//.test(fwd) ? `/${fwd[0].toLowerCase()}${fwd.slice(2)}` : null;
    for (const h of [home, fwd, bash].filter(Boolean).sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(esc(h), 'gi'), '~');
  }
  // the user name, as a word of its own
  if (user && user.length >= 2) s = s.replace(new RegExp(`(?<![A-Za-z0-9_])${esc(user)}(?![A-Za-z0-9_])`, 'gi'), '<user>');
  return s;
}

// facts → the text. f: { version, commit, platform, release, arch, node, harnesses: [{ label, installed, loggedIn,
// version, error }], models: [{ kind, models, key }], defaultModel, permission, kernel: { available, source,
// release, version, mode }, sessions: { total, archived, running }, errors: [{ at, where, harness, message }] }.
// clean: cleanText bound to the server's known secrets. The page adds the browser after the "- node:" line.
export function diagnosticsText(f, clean = (s) => s, now = Date.now()) {
  const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const L = [];
  L.push(`Crunch Code diagnostics · ${iso(now)}`);
  L.push(`- version: ${f.version || '?'}${f.commit ? ` (commit ${f.commit})` : ''}`);
  L.push(`- os: ${[f.platform, f.release, f.arch].filter(Boolean).join(' ')}`);
  L.push(`- node: ${f.node}`);
  L.push('- harnesses:');
  for (const h of f.harnesses || []) {
    const state = !h.installed ? 'not found' : `found${h.version ? ` ${clean(h.version).slice(0, 60)}` : ''}, ${h.loggedIn ? 'signed in' : 'not signed in'}`;
    L.push(`  - ${h.label}: ${state}${h.error ? ` · error: ${clean(h.error).slice(0, 200)}` : ''}`);
  }
  const models = (f.models || []).map((m) => `${m.kind} (${m.models} model${m.models === 1 ? '' : 's'}${m.key ? `, ${m.key}` : ''})`);
  L.push(`- models: ${models.join(', ') || 'none'}`);
  L.push(`- default model: ${f.defaultModel || '?'}`);
  L.push(`- default permission: ${f.permission || '?'}`);
  const k = f.kernel || {};
  L.push(`- kernel: ${k.available ? `available (${[k.source, k.release, k.version && `v${k.version}`].filter(Boolean).join(', ')})` : 'not available'}, mode ${k.mode || 'shadow'}`);
  const s = f.sessions || {};
  L.push(`- sessions: ${s.total || 0} (${s.archived || 0} archived, ${s.running || 0} running)`);
  const errs = f.errors || [];
  L.push(`- recent errors: ${errs.length ? `${errs.length} (newest last)` : 'none'}`);
  for (const e of errs) L.push(`  - ${iso(e.at)} ${e.where}${e.harness ? ` [${e.harness}]` : ''}: ${clean(e.message)}`);
  return L.join('\n');
}
