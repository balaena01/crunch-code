// The files in the app's data folder that hold keys (the built-in prohibition builtin:keys, server/approvals.js):
//   config.json             the model providers' API keys (server/settings.js)
//   push.json               the Web Push private key and the devices (server/push.js)
//   equipments/*/env.json   the values given to an equipment (tokens; server/equipments/index.js)
//   run/                    the MCP config a Claude Code turn reads (it carries the equipment's values;
//                           server/equipments/index.js harnessConfig)
//   browser-profiles/       the browser profiles of the screen tests (logins; scripts/lib/cdp.mjs)
//   signin.json             the LAN sign-in token (server/signin.js)
//   page-pass.json          the secret the page passes are made from (server/pass.js)
//   crunch-server.json      Legacy credential hashes remain protected after retirement.
// No app settings here: the grep worker (server/grep-worker.js) imports it too. The data folders come from the caller
// (tools.js OFF_LIMITS: this server's data folder, and ~/.crunch-code when the server keeps its data elsewhere).
// Case never counts on Windows (its file system ignores it).
import path from 'node:path';
import { dataPath, isShortName } from './data-root.js';

// A single path component in a file viewer, including Windows aliases and streams.
export function isPrivateFileName(name) {
  const base = name.replace(/[. ]+$/, '');
  return !base || base.includes(':') || isShortName(base) || KEY_NAMES.test(base) ||
    /\.(?:env|pem|key|p12|pfx|jks|ppk|npmrc|netrc)(?:\.|$)|^(?:credentials|id_rsa|id_dsa|id_ed25519|id_ecdsa)(?:\.|$)/i.test(base);
}

const WIN = process.platform === 'win32';
// relative to a data folder, / separated; * = one folder name (not one that starts with a dot); a trailing / = the
// folder and everything in it
export const KEY_FILES = ['config.json', 'push.json', 'equipments/*/env.json', 'run/', 'browser-profiles/', 'signin.json', 'page-pass.json', 'crunch-server.json', 'lab/taster-persona.txt'];
// folders that hold key files: a search, a copy or a removal of one reaches them
const HOLDERS = ['', 'equipments', 'equipments/*', 'lab'];
// Check these directory aliases by identity. Match short file names by spelling only.
const KEY_DIRS = ['equipments', 'browser-profiles'];

const segsOf = (p) => String(p).split(/[\\/]+/).filter(Boolean);
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
const segEq = (pat, seg) => (pat === '*' ? !seg.startsWith('.') : same(pat, seg));
// abs inside root → its segments below root ([] for root itself), else null
function below(root, abs) {
  const rel = path.relative(path.resolve(root), path.resolve(dataPath(root, abs, KEY_DIRS)));
  if (rel === '') return [];
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return segsOf(rel);
}

// Keep partial wildcards out of the shapes sent to older shell binaries.
// A variant has one arbitrary middle. Compare the fixed ends up to a glob star.
function reachesVariant(leaf, base, glob) {
  const name = WIN ? leaf.toLowerCase() : leaf;
  const matches = (prefix, suffix) => {
    if (!glob) return name.startsWith(prefix) && name.endsWith(suffix);
    if (!name.includes('*') && name.length < prefix.length + suffix.length) return false;
    const fits = (edge, part) => [...edge].every((c, i) => i >= part.length || part[i] === '?' || part[i] === c);
    const parts = name.split('*');
    return fits(prefix, parts[0]) && fits([...suffix].reverse(), [...parts.at(-1)].reverse());
  };
  if (matches(base, '.tmp') || (base === 'config.json' && matches('config.json.broken-', ''))) return true;
  if (!WIN || !isShortName(name)) return false;
  return name.endsWith('.tmp') || name.endsWith(base.endsWith('.txt') ? '.txt' : '.jso') ||
    (base === 'config.json' && name.endsWith('.bro'));
}

// → the key shape the absolute path falls under, or null
export function keyShapeIn(roots, abs) {
  for (const r of roots || []) {
    const s = below(r, abs);
    if (!s || !s.length) continue;
    for (const shape of KEY_FILES) {
      const folder = shape.endsWith('/');
      const ps = segsOf(shape);
      if (folder ? s.length < ps.length : s.length !== ps.length) continue;
      if (ps.every((p, i) => segEq(p, s[i]) ||
          (!folder && i === ps.length - 1 && reachesVariant(s[i], p, false)))) return shape;
    }
  }
  return null;
}

// Is the absolute path a folder that holds key files?
export function holdsKeysIn(roots, abs) {
  for (const r of roots || []) {
    const s = below(r, abs);
    if (!s) continue;
    if (HOLDERS.some((h) => {
      const ps = segsOf(h);
      return ps.length === s.length && ps.every((p, i) => segEq(p, s[i]));
    })) return true;
  }
  return false;
}

// could a glob (an absolute path with * or ?) match a key file or a folder that holds them?
export function globReachesKeysIn(roots, globAbs) {
  const g = segsOf(String(globAbs).replace(/\\/g, '/'));
  const segRe = (s) => new RegExp(`^${s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, WIN ? 'i' : '');
  // a glob segment against a shape segment (a shape's * is any name)
  const meet = (gs, ps) => ps === '*' || segRe(gs).test(ps);
  for (const r of roots || []) {
    const rs = segsOf(path.resolve(r));
    const alt = dataPath(r, globAbs, KEY_DIRS);
    const candidates = alt === globAbs ? [g] : [g, segsOf(alt)];
    const shapes = [...KEY_FILES.map((k) => ({ segs: [...rs, ...segsOf(k)], variant: !k.endsWith('/'), folder: k.endsWith('/') })), ...HOLDERS.map((h) => ({ segs: [...rs, ...segsOf(h)], folder: false }))];
    for (const { segs, folder, variant } of shapes) {
      for (const candidate of candidates) {
        if (candidate.length < segs.length || (candidate.length > segs.length && !folder)) continue;
        if (segs.every((ps, i) => meet(candidate[i], ps))) return true;
        if (variant && segs.slice(0, -1).every((ps, i) => meet(candidate[i], ps)) &&
            reachesVariant(candidate.at(-1), segs.at(-1), true)) return true;
      }
    }
  }
  return false;
}

// the key files' names, to look for in a command whose places can't be read (code, a variable)
export const KEY_NAMES = /(?:^|[^\w.-])(?:config\.json|push\.json|env\.json|browser-profiles|signin\.json|page-pass\.json|crunch-server\.json|taster-persona\.txt)(?![\w-]|\.(?:example|sample|template|dist)(?![\w.-]))|\.crunch[\w-]*["'`\s,+/\\]+run(?![\w.-])/i;
