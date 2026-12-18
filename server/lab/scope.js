// LAB Scope Contract (docs/internal/lab-mode.md 3-6, 4-3): what one LAB run may touch, fixed before it starts.
//   normalizeScope(raw, { workspace, track })  → a clean contract, or throws LabError (err.lab.<code>)
//   freezeContract(contract, digests)           → the contract with the immutable files' SHA-256, deep-frozen
//   hashFiles(root, rels)                       → { rel: sha256 | null } (null: the file is not there)
//   tamperOf(root, contract)                    → { ok, changed: [rel] } (a file differs from the contract)
//   evalDigestOf(contract, digests)             → one SHA-256 over the immutable files and the evaluator commands
//   checkCommand(cmd)                           → null, or { code, why } (port 3939, the app's key files)
//   checkOrigin(url)                            → null, or { code } (loopback only in Phase 1, never port 3939)
// Phase 1 keeps the target local: local_repo or local_service (127.0.0.1 / localhost / ::1). authorized_external
// waits for the Allowlist Proxy and kernel v0.5.0 (Phase 3).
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
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PORT_WORD = new RegExp(`(^|[^\\d])${PROD_PORT}(?!\\d)`);
const MAX_PATHS = 50;
const MAX_CMD = 2000;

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
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return slash(rel);
}

// a command an evaluator, a PoC or a branch may run: never the production server's port, never the app's key files
export function checkCommand(cmd) {
  const s = String(cmd || '');
  if (!s.trim()) return null;
  if (s.length > MAX_CMD) return { code: 'commandTooLong', why: 'the command is too long' };
  if (PORT_WORD.test(s)) return { code: 'prodPort', why: `port ${PROD_PORT} is the production server` };
  if (KEY_NAMES.test(s)) return { code: 'keyFile', why: "it names one of Crunch Code's key files" };
  return null;
}

// an origin a run may reach (Phase 1: loopback only, any port but 3939)
export function checkOrigin(origin) {
  let u;
  try {
    u = new URL(String(origin || ''));
  } catch {
    return { code: 'badOrigin' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { code: 'badOrigin' };
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (port === PROD_PORT) return { code: 'prodPort' };
  if (!LOOPBACK.has(u.hostname)) return { code: 'externalNotYet' };
  return null;
}

function budgetOf(raw, key) {
  const v = raw && raw[key] !== undefined ? Number(raw[key]) : BUDGET_DEFAULTS[key];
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
  const allowedPaths = [];
  for (const p of list(r.allowedPaths, 'allowedPaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    allowedPaths.push(rel);
  }
  const immutablePaths = [];
  for (const p of list(r.immutablePaths, 'immutablePaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    // (only read and hashed; the work folder itself is never the data folder, checked above)
    if (!immutablePaths.includes(rel)) immutablePaths.push(rel);
  }
  const allowedOrigins = [];
  for (const o of list(r.allowedOrigins, 'allowedOrigins')) {
    const bad = checkOrigin(o);
    if (bad) throw new LabError(bad.code, { origin: String(o).slice(0, 200) });
    allowedOrigins.push(new URL(String(o)).origin);
  }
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
    deniedOrigins: [`http://127.0.0.1:${PROD_PORT}`, `http://localhost:${PROD_PORT}`],
    evaluator,
    budgets,
    // D2 (a): one provider only is allowed; the refuter then has the same provider and the ledger says so
    allowSameProvider: r.allowSameProvider !== false,
    approvedAt: Number.isFinite(r.approvedAt) ? r.approvedAt : Date.now(),
  };
}

export function hashFiles(root, rels) {
  const out = {};
  for (const rel of rels) {
    try {
      out[rel] = sha(fs.readFileSync(path.join(root, rel)));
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
  parts.push(`test\t${contract.evaluator.test}`, `bench\t${contract.evaluator.bench}`);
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
