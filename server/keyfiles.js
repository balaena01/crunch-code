// The files in the app's data folder that hold keys (the built-in prohibition builtin:keys, server/approvals.js):
//   config.json             the model providers' API keys (server/settings.js)
//   push.json               the Web Push private key and the devices (server/push.js)
//   equipments/*/env.json   the values given to an equipment (tokens; server/equipments/index.js)
//   run/                    the MCP config a Claude Code turn reads (it carries the equipment's values;
//                           server/equipments/index.js harnessConfig)
//   browser-profiles/       the browser profiles of the screen tests (logins; scripts/lib/cdp.mjs)
//   signin.json             the LAN sign-in token (server/signin.js)
//   page-pass.json          the secret the page passes are made from (server/pass.js)
//   crunch-server.json      CrunchServer's partners and the hashes of their tokens (server/crunch-server/registry.js)
// No app settings here: the grep worker (server/grep-worker.js) imports it too. The data folders come from the caller
// (tools.js OFF_LIMITS: this server's data folder, and ~/.crunch-code when the server keeps its data elsewhere).
// Case never counts on Windows (its file system ignores it).
import path from 'node:path';
import { dataPath, isShortName } from './data-root.js';

const WIN = process.platform === 'win32';
// relative to a data folder, / separated; * = one folder name (not one that starts with a dot); a trailing / = the
// folder and everything in it
export const KEY_FILES = ['config.json', 'push.json', 'equipments/*/env.json', 'run/', 'browser-profiles/', 'signin.json', 'page-pass.json', 'crunch-server.json'];
// folders that hold key files: a search, a copy or a removal of one reaches them
const HOLDERS = ['', 'equipments', 'equipments/*'];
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

// → the key shape the absolute path falls under, or null
export function keyShapeIn(roots, abs) {
  for (const r of roots || []) {
    const s = below(r, abs);
    if (!s || !s.length) continue;
    // Windows truncates .json to .JSO. The generated stem can vary, so
    // protect possible aliases only at key-file locations, without opening them.
    if (WIN && /\.jso$/i.test(s.at(-1)) && isShortName(s.at(-1))) {
      if (s.length === 1) return '*.jso';
      if (s.length === 3 && same(s[0], 'equipments') && segEq('*', s[1])) return 'equipments/*/*.jso';
    }
    for (const shape of KEY_FILES) {
      const folder = shape.endsWith('/');
      const ps = segsOf(shape);
      if (folder ? s.length >= ps.length && ps.every((p, i) => segEq(p, s[i])) : s.length === ps.length && ps.every((p, i) => segEq(p, s[i]))) return shape;
    }
  }
  return null;
}

// is the absolute path a folder that holds key files (the data folder itself, equipments/, equipments/<id>/)?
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
    const shapes = [...KEY_FILES.map((k) => ({ segs: [...rs, ...segsOf(k)], folder: k.endsWith('/') })), ...HOLDERS.map((h) => ({ segs: [...rs, ...segsOf(h)], folder: false }))];
    for (const { segs, folder } of shapes) {
      for (const candidate of candidates) {
        if (candidate.length < segs.length || (candidate.length > segs.length && !folder)) continue;
        if (segs.every((ps, i) => meet(candidate[i], ps))) return true;
      }
    }
  }
  return false;
}

// the key files' names, to look for in a command whose places can't be read (code, a variable)
export const KEY_NAMES = /(?:^|[^\w.-])(?:config\.json|push\.json|env\.json|browser-profiles|signin\.json|page-pass\.json)(?![\w-])|\.crunch[\w-]*["'`\s,+/\\]+run(?![\w.-])/i;
