// LAB Scope Contract (docs/internal/lab-mode.md 3-6, 4-3): what one LAB run may touch, fixed before it starts.
//   normalizeScope(raw, { workspace, track })  → a clean contract, or throws LabError (err.lab.<code>)
//   freezeContract(contract, digests)           → the contract with the immutable files' SHA-256, deep-frozen
//   hashFiles(root, rels)                       → { rel: sha256 | null } (null: the file is not there)
//   tamperOf(root, contract)                    → { ok, changed: [rel] } (a file differs from the contract)
//   evalDigestOf(contract, digests)             → one SHA-256 over the immutable files, evaluator and scope rules
//   checkCommand(cmd)                           → null, or { code, why } (port 3939, the app's key files)
//   checkOrigin(url)                            → null, or { code } (loopback only in Phase 1–3B, never port 3939)
//   checkWindowPattern(pattern)                 → null, or { code, detail } (D7: crunch-mouse window allowlist)
// Phase 1–3B keeps the target local: local_repo or local_service (127.0.0.1 / localhost / ::1). authorized_external
// waits for Lean 4 kernel v0.5.0 (Phase 3C).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { KEY_NAMES } from '../keyfiles.js';
import { inDataFolder, keyShapeOf } from '../tools.js';

export const PROD_PORT = 3939;
export const TRACKS = ['audit', 'optimize'];
// hard caps of a contract's budgets (a request over them is refused, never cut down silently)
export const BUDGET_CAPS = { maxGenerations: 10, branchWidth: 5, maxTotalBranches: 60, timeLimitMin: 240, stagnationLimit: 5 };
export const BUDGET_DEFAULTS = { maxGenerations: 3, branchWidth: 3, maxTotalBranches: 12, timeLimitMin: 30, stagnationLimit: 2 };
export const VALID_HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];
export const DEFAULT_HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS'];
export const DESTRUCTIVE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const DESTRUCTIVE_POLICIES = ['read_only', 'allow_mutating'];
export const RATE_LIMIT_DEFAULTS = { requestsPerMin: 60, maxBodyBytes: 1024 * 1024 };
export const RATE_LIMIT_CAPS = { requestsPerMin: 600, maxBodyBytes: 10 * 1024 * 1024 };
const WIN = process.platform === 'win32';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PORT_WORD = new RegExp(`(^|[^\\d])${PROD_PORT}(?!\\d)`);
const EXTRA_KEY_NAMES = /(?:^|[^\w.-])crunch-server\.json(?![\w-])/i;
const SELF_WINDOW_RE = /\bcrunch[\s_-]*code\b|crunchcode/i;
const CANONICAL_WIN_RE = /^(?:win|mac|macos|x11|way|wayland|native):([a-f0-9]{1,16}):(\d{1,10}):(\d{1,20})$/i;
const WIN_PREFIX_RE = /^(?:win|mac|macos|x11|way|wayland|native):/i;
const MAX_PATHS = 50;
const MAX_WINDOWS = 20;
const MAX_CMD = 2000;
const HASH_SKIP = new Set(['.git', 'node_modules']);
const HASH_MAX_FILES = 5000;

export class LabError extends Error {
  // status: the HTTP status the routes answer with; key: err.lab.<code> (server/i18n.js)
  constructor(code, vars = {}, status = 400) {
    super(`LAB: ${code}${vars && vars.detail ? ` (${vars.detail})` : ''}`);
    this.code = code;
    this.key = `err.lab.${code}`;
    this.vars = vars;
    this.status = status;
  }
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const slash = (p) => String(p).replace(/\\/g, '/');

// a path relative to the work folder that stays inside it → 'a/b.js'; anything else → null
export function relInside(root, p) {
  const s = String(p || '').trim();
  if (!s || s.length > 500 || s.includes('\0')) return null;
  const abs = path.resolve(root, s);
  const rel = path.relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  return slash(rel);
}

// a command an evaluator, a PoC or a branch may run: never the production server's port, never the app's key files
export function checkCommand(cmd) {
  const s = String(cmd || '');
  if (!s.trim()) return null;
  if (s.length > MAX_CMD) return { code: 'commandTooLong', why: 'the command is too long' };
  if (PORT_WORD.test(s)) return { code: 'prodPort', why: `port ${PROD_PORT} is the production server` };
  if (KEY_NAMES.test(s) || EXTRA_KEY_NAMES.test(s)) return { code: 'keyFile', why: "it names one of Crunch Code's key files" };
  return null;
}

// an origin a run may reach (Phase 1–2: loopback only, any port but 3939, no embedded credentials)
export function checkOrigin(origin) {
  let u;
  try {
    u = new URL(String(origin || ''));
  } catch {
    return { code: 'badOrigin' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { code: 'badOrigin' };
  if (u.username || u.password) return { code: 'badOrigin' };
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (port === PROD_PORT) return { code: 'prodPort' };
  if (!LOOPBACK.has(u.hostname)) return { code: 'externalNotYet' };
  return null;
}

// a window pattern allowed for crunch-mouse in a LAB run (D7: default OFF, never Crunch Code itself or port 3939)
export function checkWindowPattern(raw) {
  if (typeof raw !== 'string') return { code: 'badWindow', detail: 'window pattern must be a string' };
  const s = raw.trim();
  if (!s || s.length > 200) return { code: 'badWindow', detail: 'window pattern is empty or too long' };
  if (/[\x00-\x1f\x7f]/.test(s)) return { code: 'badWindow', detail: 'window pattern contains control characters' };
  if (/^[*?.\s:_-]+$/.test(s) || /^\.\*$/.test(s)) return { code: 'badWindow', detail: 'wildcard-only window pattern is not allowed' };
  if (PORT_WORD.test(s)) return { code: 'prodPort', detail: `port ${PROD_PORT} is the production server` };
  if (SELF_WINDOW_RE.test(s)) return { code: 'badWindow', detail: 'Crunch Code window cannot be included in allowedWindows' };
  const tagged = /^(title|app|process):(.*)$/i.exec(s);
  if (tagged) {
    const val = tagged[2].trim();
    if (!val || val.length < 3 || /^[*?.\s:_-]+$/.test(val) || /^\.\*$/.test(val)) return { code: 'badWindow', detail: `${tagged[1]} window pattern must be at least 3 characters` };
    if (PORT_WORD.test(val)) return { code: 'prodPort', detail: `port ${PROD_PORT} is the production server` };
    if (SELF_WINDOW_RE.test(val)) return { code: 'badWindow', detail: 'Crunch Code window cannot be included in allowedWindows' };
    return null;
  }
  if (WIN_PREFIX_RE.test(s)) {
    const m = CANONICAL_WIN_RE.exec(s);
    if (!m) return { code: 'badWindow', detail: 'invalid canonical window_id format' };
    if (Number(m[2]) === process.pid) return { code: 'badWindow', detail: 'Crunch Code process window cannot be allowed' };
    return null;
  }
  if (s.length < 3) return { code: 'badWindow', detail: 'window pattern must be at least 3 characters' };
  return null;
}

function normalizeHttpMethods(rawMethods, rawPolicy) {
  let policy = null;
  if (rawPolicy !== undefined) {
    if (typeof rawPolicy !== 'string') throw new LabError('badScope', { field: 'destructivePolicy' });
    const p = rawPolicy.trim().toLowerCase();
    if (p === 'read_only' || p === 'none') policy = 'read_only';
    else if (p === 'allow_mutating' || p === 'allow' || p === 'explicit') policy = 'allow_mutating';
    else throw new LabError('badScope', { field: 'destructivePolicy' });
  }
  if (rawMethods === undefined) {
    return { allowedHttpMethods: DEFAULT_HTTP_METHODS.slice(), destructivePolicy: policy || 'read_only' };
  }
  if (!Array.isArray(rawMethods) || rawMethods.length === 0 || rawMethods.length > VALID_HTTP_METHODS.length) {
    throw new LabError('badScope', { field: 'allowedHttpMethods' });
  }
  const seen = new Set();
  const methods = [];
  for (const m of rawMethods) {
    if (typeof m !== 'string') throw new LabError('badScope', { field: 'allowedHttpMethods' });
    const up = m.trim().toUpperCase();
    if (!VALID_HTTP_METHODS.includes(up)) throw new LabError('badScope', { field: 'allowedHttpMethods' });
    if (!seen.has(up)) {
      seen.add(up);
      methods.push(up);
    }
  }
  const hasDestructive = methods.some((m) => DESTRUCTIVE_HTTP_METHODS.has(m));
  if (policy === 'read_only' && hasDestructive) {
    throw new LabError('badScope', { field: 'allowedHttpMethods', detail: 'destructive HTTP methods conflict with destructivePolicy read_only' });
  }
  return { allowedHttpMethods: methods, destructivePolicy: policy || (hasDestructive ? 'allow_mutating' : 'read_only') };
}

function isBadNumericInput(raw) {
  return typeof raw === 'boolean' || raw === null || (typeof raw === 'string' && !raw.trim());
}

function normalizeRateLimit(rawRate) {
  if (rawRate === undefined) return { ...RATE_LIMIT_DEFAULTS };
  if (!rawRate || typeof rawRate !== 'object' || Array.isArray(rawRate)) throw new LabError('badScope', { field: 'rateLimit' });
  if (rawRate.requestsPerMin !== undefined && isBadNumericInput(rawRate.requestsPerMin)) {
    throw new LabError('badBudget', { field: 'rateLimit.requestsPerMin', max: RATE_LIMIT_CAPS.requestsPerMin });
  }
  const rpm = rawRate.requestsPerMin !== undefined ? Number(rawRate.requestsPerMin) : RATE_LIMIT_DEFAULTS.requestsPerMin;
  if (!Number.isInteger(rpm) || rpm <= 0 || rpm > RATE_LIMIT_CAPS.requestsPerMin) {
    throw new LabError('badBudget', { field: 'rateLimit.requestsPerMin', max: RATE_LIMIT_CAPS.requestsPerMin });
  }
  if (rawRate.maxBodyBytes !== undefined && isBadNumericInput(rawRate.maxBodyBytes)) {
    throw new LabError('badBudget', { field: 'rateLimit.maxBodyBytes', max: RATE_LIMIT_CAPS.maxBodyBytes });
  }
  const maxBodyBytes = rawRate.maxBodyBytes !== undefined ? Number(rawRate.maxBodyBytes) : RATE_LIMIT_DEFAULTS.maxBodyBytes;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0 || maxBodyBytes > RATE_LIMIT_CAPS.maxBodyBytes) {
    throw new LabError('badBudget', { field: 'rateLimit.maxBodyBytes', max: RATE_LIMIT_CAPS.maxBodyBytes });
  }
  return { requestsPerMin: rpm, maxBodyBytes };
}

function budgetOf(raw, key) {
  const rawVal = raw && raw[key] !== undefined ? raw[key] : undefined;
  if (rawVal !== undefined && isBadNumericInput(rawVal)) throw new LabError('badBudget', { field: key, max: BUDGET_CAPS[key] });
  const v = rawVal !== undefined ? Number(rawVal) : BUDGET_DEFAULTS[key];
  const intKey = key !== 'timeLimitMin';
  if (!Number.isFinite(v) || v <= 0 || v > BUDGET_CAPS[key] || (intKey && !Number.isInteger(v))) throw new LabError('badBudget', { field: key, max: BUDGET_CAPS[key] });
  return v;
}

// raw (the request's scope) → the contract. workspace: the session's folder (absolute)
export function normalizeScope(raw, { workspace, track }) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (r.approved !== true) throw new LabError('scopeNotApproved', {}, 409);
  if (!TRACKS.includes(track)) throw new LabError('badTrack');
  const ws = path.resolve(String(workspace || ''));
  if (!workspace || !fs.existsSync(ws)) throw new LabError('noWorkspace');
  // the work folder may not be (in) the app's data folder, and may not hold its key files
  if (inDataFolder(ws) || keyShapeOf(ws)) throw new LabError('keyFile', { detail: 'the work folder is in the data folder' });
  const targetKind = r.targetKind === undefined ? 'local_repo' : r.targetKind;
  if (targetKind === 'authorized_external') throw new LabError('externalNotYet');
  if (!['local_repo', 'local_service'].includes(targetKind)) throw new LabError('badScope', { field: 'targetKind' });
  const list = (v, field) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_PATHS) throw new LabError('badScope', { field });
    return v;
  };
  const pathKey = (rel) => (WIN ? rel.toLowerCase() : rel);
  const allowedPaths = [];
  const allowedSeen = new Set();
  for (const p of list(r.allowedPaths, 'allowedPaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    const k = pathKey(rel);
    if (!allowedSeen.has(k)) {
      allowedSeen.add(k);
      allowedPaths.push(rel);
    }
  }
  const immutablePaths = [];
  const immSeen = new Set();
  for (const p of list(r.immutablePaths, 'immutablePaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    // (only read and hashed; the work folder itself is never the data folder, checked above)
    const k = pathKey(rel);
    if (!immSeen.has(k)) {
      immSeen.add(k);
      immutablePaths.push(rel);
    }
  }
  const allowedOrigins = [];
  const originSeen = new Set();
  for (const o of list(r.allowedOrigins, 'allowedOrigins')) {
    const bad = checkOrigin(o);
    if (bad) throw new LabError(bad.code, { origin: String(o).slice(0, 200) });
    const normalized = new URL(String(o)).origin;
    if (!originSeen.has(normalized)) {
      originSeen.add(normalized);
      allowedOrigins.push(normalized);
    }
  }
  const { allowedHttpMethods, destructivePolicy } = normalizeHttpMethods(r.allowedHttpMethods, r.destructivePolicy);
  const rateLimit = normalizeRateLimit(r.rateLimit);
  // D7 (a): crunch-mouse GUI access is OFF by default (allowedWindows = []); only explicit non-empty allowlist enables it for audit runs
  const rawWindows = list(r.allowedWindows, 'allowedWindows');
  if (rawWindows.length > MAX_WINDOWS) throw new LabError('badScope', { field: 'allowedWindows' });
  const allowedWindows = [];
  const winSeen = new Set();
  for (const w of rawWindows) {
    const bad = checkWindowPattern(w);
    if (bad) throw new LabError(bad.code, { field: 'allowedWindows', window: String(w || '').slice(0, 120), detail: bad.detail });
    const clean = String(w).trim();
    const wk = clean.toLowerCase();
    if (!winSeen.has(wk)) {
      winSeen.add(wk);
      allowedWindows.push(clean);
    }
  }
  const mouseAllowed = track === 'audit' && allowedWindows.length > 0;
  const ev = r.evaluator && typeof r.evaluator === 'object' ? r.evaluator : {};
  const evaluator = {
    test: typeof ev.test === 'string' ? ev.test.trim() : '',
    bench: typeof ev.bench === 'string' ? ev.bench.trim() : '',
    better: ev.better === 'higher' ? 'higher' : 'lower',
    runs: Number.isInteger(ev.runs) && ev.runs >= 1 && ev.runs <= 7 ? ev.runs : 3,
    timeoutSec: Number.isInteger(ev.timeoutSec) && ev.timeoutSec >= 1 && ev.timeoutSec <= 1800 ? ev.timeoutSec : 120,
    minGain: typeof ev.minGain === 'number' && ev.minGain >= 0 && ev.minGain < 1 ? ev.minGain : 0.01,
  };
  for (const c of [evaluator.test, evaluator.bench]) {
    const bad = checkCommand(c);
    if (bad) throw new LabError(bad.code, { detail: bad.why });
  }
  if (track === 'optimize' && !evaluator.bench) throw new LabError('needBench');
  const budgets = {};
  for (const k of Object.keys(BUDGET_DEFAULTS)) budgets[k] = budgetOf(r.budgets, k);
  // D7 (a): Reference Vault external search (crunch-search) is OFF by default; only runs with explicit searchAllowed: true
  const searchAllowed = r.searchAllowed === true;
  const openProblems = list(r.openProblems, 'openProblems')
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, 240) : ''))
    .filter(Boolean)
    .slice(0, 20);
  const searchQueries = list(r.searchQueries, 'searchQueries')
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, 200) : ''))
    .filter(Boolean)
    .slice(0, 10);
  return {
    version: 1,
    approved: true,
    track,
    targetKind,
    workspace: ws,
    allowedRoots: [ws, ...allowedPaths.map((p) => path.join(ws, p))],
    allowedPaths,
    immutablePaths,
    immutableDigests: null, // set by freezeContract, from the base every branch starts from
    allowedOrigins,
    deniedOrigins: [
      `http://127.0.0.1:${PROD_PORT}`,
      `http://localhost:${PROD_PORT}`,
      `https://127.0.0.1:${PROD_PORT}`,
      `https://localhost:${PROD_PORT}`,
      `http://[::1]:${PROD_PORT}`,
      `https://[::1]:${PROD_PORT}`,
    ],
    allowedHttpMethods,
    destructivePolicy,
    rateLimit,
    allowedWindows,
    mouseAllowed,
    evaluator,
    budgets,
    searchAllowed,
    ...(openProblems.length ? { openProblems } : {}),
    ...(searchQueries.length ? { searchQueries } : {}),
    // D2 (a): one provider only is allowed; the refuter then has the same provider and the ledger says so
    allowSameProvider: r.allowSameProvider !== false,
    approvedAt: Number.isFinite(r.approvedAt) ? r.approvedAt : Date.now(),
  };
}

// hash one file or a whole directory (sorted relative entries) so protecting a directory in immutablePaths catches edits inside it
function hashTarget(abs) {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return `symlink:${sha(fs.readlinkSync(abs))}`;
  if (st.isFile()) return sha(fs.readFileSync(abs));
  if (!st.isDirectory()) return null;
  const h = crypto.createHash('sha256');
  const stats = { files: 0 };
  const walkHash = (dir, prefix = '') => {
    const ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (HASH_SKIP.has(e.name)) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        h.update(`L\t${rel}\t${fs.readlinkSync(full)}\n`);
      } else if (e.isDirectory()) {
        h.update(`D\t${rel}\n`);
        walkHash(full, rel);
      } else if (e.isFile()) {
        if (++stats.files > HASH_MAX_FILES) throw new Error('immutable directory too large');
        h.update(`F\t${rel}\t${sha(fs.readFileSync(full))}\n`);
      }
    }
  };
  walkHash(abs);
  return `dir:${h.digest('hex')}`;
}

export function hashFiles(root, rels) {
  const out = {};
  for (const rel of rels) {
    try {
      out[rel] = hashTarget(path.join(root, rel));
    } catch {
      out[rel] = null;
    }
  }
  return out;
}

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

export function evalDigestOf(contract, digests) {
  const parts = Object.keys(digests || {}).sort().map((k) => `${k}\t${digests[k] || '-'}`);
  parts.push(
    `test\t${contract.evaluator.test}`,
    `bench\t${contract.evaluator.bench}`,
    `origins\t${(contract.allowedOrigins || []).slice().sort().join(',')}`,
    `methods\t${(contract.allowedHttpMethods || DEFAULT_HTTP_METHODS).slice().sort().join(',')}`,
    `destructive\t${contract.destructivePolicy || 'read_only'}`,
    `rate\t${contract.rateLimit ? `${contract.rateLimit.requestsPerMin}:${contract.rateLimit.maxBodyBytes}` : `${RATE_LIMIT_DEFAULTS.requestsPerMin}:${RATE_LIMIT_DEFAULTS.maxBodyBytes}`}`,
    `windows\t${(contract.allowedWindows || []).slice().sort().join(',')}`,
  );
  return sha(parts.join('\n'));
}

// the contract as it is locked (L1): with the immutable files' digests and one digest over itself
export function freezeContract(contract, digests) {
  const c = JSON.parse(JSON.stringify(contract));
  c.immutableDigests = { ...digests };
  c.evalDigest = evalDigestOf(c, c.immutableDigests);
  c.digest = contractDigest(c);
  return deepFreeze(c);
}

// JSON with the keys of every object sorted: the same contract gives the same text
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

export function contractDigest(c) {
  const { digest, ...rest } = c;
  return sha(stableJson(rest));
}

// a branch's folder against the contract: any immutable file changed, added or removed is tampering
export function tamperOf(root, contract) {
  const now = hashFiles(root, contract.immutablePaths);
  const changed = contract.immutablePaths.filter((rel) => now[rel] !== contract.immutableDigests[rel]);
  return { ok: changed.length === 0, changed, digests: now };
}
