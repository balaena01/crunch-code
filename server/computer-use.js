// Lazy-started stdio JSON-RPC 2.0 MCP client for crunch-mouse (`crunch-mouse mcp`)
// plus Crunch Code character cursor profile resolution (avatar PNG extraction + caching).
//
// Security & lifecycle guarantees:
// - Spawns the crunch-mouse binary directly via child_process.spawn (shell: false, windowsHide: true).
// - Never spawns on Crunch Code startup; starts lazily on the first tool call that requires live IPC.
// - Returns a clean unavailable status when crunch-mouse is not installed so Crunch Code runs normally.
// - Closes stdin and cleans up only its own spawned child PID on server exit/restart.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeEnv } from './tools.js';
import { DATA_DIR } from './settings.js';
import { SWARM_AGENT_RE } from './swarm/names.js';
import { decodePNG, encodePNG } from './characters/png.js';
import { readMouseRelease, verifyMouseFetched, mouseExeFor, PLATFORM as MOUSE_PLATFORM } from './mouse-release.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISABLED_VALUES = new Set(['off', '0', 'false', 'no', 'none']);
const TRUTHY_VALUES = new Set(['1', 'true', 'yes', 'on']);
const MCP_PROTOCOL_VERSION = '2024-11-05';

function kernelExeFor(platform = MOUSE_PLATFORM) {
  return String(platform || '').startsWith('win32-') ? 'crunch-mouse-kernel.exe' : 'crunch-mouse-kernel';
}

function isExistingFile(filePath) {
  if (!filePath) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(binName, env = process.env) {
  const raw = String((env && (env.PATH || env.Path)) || '');
  if (!raw) return null;
  for (const part of raw.split(path.delimiter)) {
    const dir = part.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    const candidate = path.join(dir, binName);
    if (isExistingFile(candidate)) return path.resolve(candidate);
  }
  return null;
}

export function discoverCrunchMouseKernel({
  env = process.env,
  kernel = null,
  binaryPath = null,
  rootDir = ROOT,
  platform = MOUSE_PLATFORM,
} = {}) {
  const explicit = kernel != null ? String(kernel).trim() : String((env && env.CRUNCH_MOUSE_KERNEL) || '').trim();
  if (explicit) {
    if (DISABLED_VALUES.has(explicit.toLowerCase())) return null;
    const resolved = path.resolve(explicit);
    return isExistingFile(resolved) ? resolved : null;
  }

  const kernelName = kernelExeFor(platform);
  const candidates = [];
  if (binaryPath) {
    const binDir = path.dirname(path.resolve(binaryPath));
    candidates.push(path.join(binDir, kernelName));
    candidates.push(path.resolve(binDir, '..', '..', 'kernel', '.lake', 'build', 'bin', kernelName));
  }
  candidates.push(path.join(rootDir, 'binaries', kernelName));
  candidates.push(path.resolve(rootDir, '..', 'crunch-mouse', 'kernel', '.lake', 'build', 'bin', kernelName));

  for (const c of candidates) {
    if (isExistingFile(c)) return path.resolve(c);
  }
  return null;
}

export function discoverCrunchMouse({
  env = process.env,
  binary = null,
  kernel = null,
  rootDir = ROOT,
  dataDir = DATA_DIR,
  release = undefined,
  platform = MOUSE_PLATFORM,
} = {}) {
  const binName = mouseExeFor(platform);
  const explicit = binary != null ? String(binary).trim() : String((env && env.CRUNCH_MOUSE_BIN) || '').trim();
  if (explicit) {
    if (DISABLED_VALUES.has(explicit.toLowerCase())) {
      return { available: false, reason: 'disabled by CRUNCH_MOUSE_BIN', binaryPath: null, kernelPath: null, source: 'disabled', tag: null };
    }
    const resolved = path.resolve(explicit);
    if (!isExistingFile(resolved)) {
      return { available: false, reason: `CRUNCH_MOUSE_BIN not found: ${resolved}`, binaryPath: null, kernelPath: null, source: 'env-missing', tag: null };
    }
    const kernelPath = discoverCrunchMouseKernel({ env, kernel, binaryPath: resolved, rootDir, platform });
    return { available: true, reason: null, binaryPath: resolved, kernelPath, source: binary != null ? 'explicit' : 'env', tag: null };
  }

  const candidates = [
    { source: 'staged', path: path.join(rootDir, 'binaries', binName) },
    { source: 'sibling', path: path.resolve(rootDir, '..', 'crunch-mouse', 'target', 'release', binName) },
  ];
  for (const c of candidates) {
    if (isExistingFile(c.path)) {
      const resolved = path.resolve(c.path);
      const kernelPath = discoverCrunchMouseKernel({ env, kernel, binaryPath: resolved, rootDir, platform });
      return { available: true, reason: null, binaryPath: resolved, kernelPath, source: c.source, tag: null };
    }
  }

  // Verified downloaded extension binary (DATA_DIR/extensions/crunch-mouse/<tag>/<platform>/crunch-mouse[.exe])
  const rel = release !== undefined ? release : readMouseRelease();
  const fetched = verifyMouseFetched({ release: rel, dataDir, platform });
  if (fetched.path) {
    const resolved = path.resolve(fetched.path);
    const kernelPath = discoverCrunchMouseKernel({ env, kernel, binaryPath: resolved, rootDir, platform });
    return { available: true, reason: null, binaryPath: resolved, kernelPath, source: 'release', tag: (rel && rel.tag) || null };
  }

  const fromPath = findInPath(binName, env);
  if (fromPath) {
    const kernelPath = discoverCrunchMouseKernel({ env, kernel, binaryPath: fromPath, rootDir, platform });
    return { available: true, reason: null, binaryPath: fromPath, kernelPath, source: 'path', tag: null };
  }

  return { available: false, reason: 'crunch-mouse binary not installed', binaryPath: null, kernelPath: null, source: 'none', tag: null };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// Extract the single top-left "normal" face cell from a 3x3 character portrait sprite sheet
// so crunch-mouse draws one clear circular portrait badge instead of a shrunk 3x3 grid.
function extractPortraitFace(portraitPath, cellSize, characterId, cacheDir) {
  if (!cacheDir || !isExistingFile(portraitPath) || !Number.isInteger(cellSize) || cellSize <= 0) return null;
  try {
    const safeId = String(characterId || 'avatar').replace(/[^a-z0-9_-]/gi, '_') || 'avatar';
    const outPath = path.join(cacheDir, `${safeId}.png`);
    const srcStat = fs.statSync(portraitPath);
    if (isExistingFile(outPath)) {
      const dstStat = fs.statSync(outPath);
      if (dstStat.mtimeMs >= srcStat.mtimeMs && dstStat.size > 0) return outPath;
    }
    const img = decodePNG(fs.readFileSync(portraitPath));
    if (!img || (img.width <= cellSize && img.height <= cellSize)) return portraitPath;
    const w = Math.min(cellSize, img.width);
    const h = Math.min(cellSize, img.height);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const srcOff = y * img.width * 4;
      const dstOff = y * w * 4;
      out.set(img.data.subarray(srcOff, srcOff + w * 4), dstOff);
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = `${outPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encodePNG({ width: w, height: h, data: out }));
    fs.renameSync(tmp, outPath);
    return outPath;
  } catch {
    return null;
  }
}

function firstPngInDir(dirPath) {
  try {
    const files = fs.readdirSync(dirPath).filter((f) => /\.png$/i.test(f)).sort();
    return files.length ? path.join(dirPath, files[0]) : null;
  } catch {
    return null;
  }
}

const SWARM_RUN_RE = /^s[0-9a-f]{6}$/;
const SESSION_ID_RE = /^[a-z0-9._-]{1,128}$/i;

export function normalizeSwarmMouseIdentity(swarm) {
  if (!swarm || typeof swarm !== 'object') return null;
  const runId = String(swarm.runId || '').trim();
  const agentId = String(swarm.agentId || '').trim().toUpperCase();
  if (!SWARM_RUN_RE.test(runId) || !SWARM_AGENT_RE.test(agentId)) return null;
  const sessionId = swarm.sessionId != null ? String(swarm.sessionId).trim() : '';
  if (sessionId && !SESSION_ID_RE.test(sessionId)) return null;
  return { runId, agentId, ...(sessionId ? { sessionId } : {}) };
}

// Stable, collision-free crunch-mouse agent_id scoped to (parent session, Swarm run, worker letter).
export function swarmMouseAgentId(swarm) {
  const norm = normalizeSwarmMouseIdentity(swarm);
  if (!norm || !norm.sessionId) return null;
  return `swarm:${norm.sessionId}:${norm.runId}:${norm.agentId}`;
}

const MAX_UI_NODES = 500;
const MAX_UI_DEPTH = 12;
const MAX_U64 = 18446744073709551615n;
const U64_DECIMAL_RE = /^(?:0|[1-9]\d{0,19})$/;

function cleanUiStr(v, maxLen) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

// Parse Rust Option<u64> pixel_digest strictly into a canonical string ("u64:<decimal>") or null.
// Rejects null, missing, unsafe JS floats (> 2^53 - 1 as Number), negatives, overflows (> u64::MAX), and arbitrary text.
export function normalizePixelDigest(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return `u64:${value}`;
  }
  if (typeof value === 'bigint') {
    if (value < 0n || value > MAX_U64) return null;
    return `u64:${value.toString(10)}`;
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!U64_DECIMAL_RE.test(s)) return null;
    try {
      const n = BigInt(s);
      if (n < 0n || n > MAX_U64) return null;
      return `u64:${n.toString(10)}`;
    } catch {
      return null;
    }
  }
  return null;
}

function parseTriBool(value) {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

function uiNodeEnabled(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.disabled === true) return false;
  if (typeof node.state === 'string' && /\bdisabled\b/i.test(node.state)) return false;
  const direct = parseTriBool(node.enabled);
  if (direct !== null) return direct;
  const alt = parseTriBool(node.is_enabled);
  if (alt !== null) return alt;
  // Unknown (e.g. Rust compact=true elements omit enabled): never assume enabled.
  return null;
}

function uiNodeOffscreen(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.hidden === true || node.visible === false) return true;
  const direct = parseTriBool(node.offscreen);
  if (direct !== null) return direct;
  const alt = parseTriBool(node.is_offscreen);
  if (alt !== null) return alt;
  return null;
}

function uiNodeRect(node) {
  if (!node || typeof node !== 'object') return { rect: null, hasRect: null };
  if (Array.isArray(node.rect) && node.rect.length === 4 && node.rect.every((n) => Number.isSafeInteger(n))) {
    const [l, t, r, b] = node.rect;
    const nonEmpty = r > l && b > t;
    return { rect: nonEmpty ? [l, t, r, b] : null, hasRect: nonEmpty };
  }
  const br = node.bounding_rect;
  if (br && typeof br === 'object' && [br.left, br.top, br.right, br.bottom].every((n) => Number.isSafeInteger(n))) {
    const nonEmpty = br.right > br.left && br.bottom > br.top;
    return { rect: nonEmpty ? [br.left, br.top, br.right, br.bottom] : null, hasRect: nonEmpty };
  }
  return { rect: null, hasRect: null };
}

function uiNodePatterns(node) {
  const raw = Array.isArray(node?.patterns)
    ? node.patterns
    : Array.isArray(node?.supported_patterns)
      ? node.supported_patterns
      : [];
  return raw.slice(0, 16).map((p) => cleanUiStr(p, 40)).filter(Boolean);
}

// Normalize compact (`elements`, Rust compact=true) or nested (`root`, Rust compact=false) get_ui_tree payloads.
// Produces:
//   - entries: normalized nodes with 3-state enabled/offscreen (null when absent)
//   - compactDigest: digest matching Rust's collect_compact_ui_elements projection (consistent across compact=true/false)
//   - fullDigest: digest including enabled/offscreen/rect across all nodes (non-null only for compact=false root trees)
//   - digest: fullDigest || compactDigest
export function normalizeUiTree(tree) {
  const entries = [];
  const compactEntries = [];
  const hasFullState = !!(tree?.root && typeof tree.root === 'object');

  const toCompactProjection = (e) => ({
    id: e.id,
    role: e.role,
    name: e.name,
    automationId: e.automationId,
    value: e.value,
    toggleState: e.toggleState,
    patterns: e.patterns,
    rect: e.rect,
  });

  const buildEntry = (node) => {
    const id = cleanUiStr(node.element_id ?? node.id ?? '', 80);
    const role = cleanUiStr(node.control_type ?? node.role ?? node.type ?? '', 40);
    const name = cleanUiStr(node.name ?? '', 200);
    const automationId = cleanUiStr(node.automation_id ?? '', 80);
    const value = cleanUiStr(node.value ?? node.text ?? '', 200);
    const toggleState = cleanUiStr(node.toggle_state ?? '', 40);
    const patterns = uiNodePatterns(node);
    const { rect, hasRect } = uiNodeRect(node);
    const enabled = uiNodeEnabled(node);
    const offscreen = uiNodeOffscreen(node);
    return { id, role, name, automationId, value, toggleState, patterns, rect, hasRect, enabled, offscreen };
  };

  if (Array.isArray(tree?.elements) && !hasFullState) {
    for (const el of tree.elements) {
      if (!el || typeof el !== 'object' || entries.length >= MAX_UI_NODES) continue;
      const e = buildEntry(el);
      if (e.id || e.name || e.automationId || e.value || e.role || e.patterns.length) {
        entries.push(e);
        compactEntries.push(toCompactProjection(e));
      }
    }
  } else if (hasFullState) {
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > MAX_UI_DEPTH || entries.length >= MAX_UI_NODES) return;
      const e = buildEntry(node);
      if (e.id || e.name || e.automationId || e.value || e.role || e.patterns.length) {
        entries.push(e);
        // Mirror Rust crates/crunch-mouse-mcp/src/tools.rs collect_compact_ui_elements exactly
        // so compact=true and compact=false produce the identical compactDigest for the same UI state.
        const isHiddenEmpty = e.offscreen === true && e.hasRect === false;
        const keepCompact = !isHiddenEmpty && (e.patterns.length > 0 || !!e.name || !!e.automationId || !!e.value);
        if (keepCompact) compactEntries.push(toCompactProjection(e));
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) walk(child, depth + 1);
      }
    };
    walk(tree.root, 0);
  }

  const haystack = entries
    .filter((e) => !(e.offscreen === true && e.hasRect === false))
    .map((e) => `${e.name}\n${e.value}`)
    .join('\n')
    .toLowerCase();
  const compactDigest = crypto.createHash('sha256').update(JSON.stringify(compactEntries)).digest('hex');
  const fullDigest = hasFullState ? crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex') : null;
  return {
    entries,
    haystack,
    hasFullState,
    compactDigest,
    fullDigest,
    digest: fullDigest || compactDigest,
  };
}

// Mouse displays character_name on the cursor. Its bitmap font lacks '#'.
export function cursorSessionLabel(session, swarm = null) {
  const seq = session?.seq;
  const base = Number.isSafeInteger(seq) && seq > 0
    ? `No.${seq}`
    : session?.kind === 'gm'
      ? 'GM'
      : 'AI';
  const rawWorker = typeof swarm === 'string'
    ? swarm.trim().toUpperCase()
    : typeof swarm?.agentId === 'string'
      ? swarm.agentId.trim().toUpperCase()
      : '';
  if (SWARM_AGENT_RE.test(rawWorker)) return `${rawWorker} ${base}`;
  return base;
}

// Resolve a Crunch Code session's active character profile for crunch-mouse virtual cursor branding.
// Priority: explicit characterId -> session.character -> 'kujira' (built-in mascot).
export function resolveSessionCharacter({
  session = null,
  characterId = null,
  studio = null,
  dataDir = DATA_DIR,
  rootDir = ROOT,
  cacheDir = undefined,
} = {}) {
  const requested = String(characterId || (session && session.character) || 'kujira').trim().toLowerCase() || 'kujira';
  const avatarCacheDir = cacheDir === undefined ? (dataDir ? path.join(dataDir, 'computer-use', 'avatars') : null) : cacheDir;

  const lookup = (id) => {
    if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
    if (studio && typeof studio.where === 'function') {
      const w = studio.where(id);
      if (w) return w;
    }
    const outDir = path.join(rootDir, 'web', 'assets', 'characters', id);
    const artDir = path.join(rootDir, 'art', 'characters', id);
    if (fs.existsSync(path.join(outDir, 'character.json')) || fs.existsSync(path.join(artDir, 'character.json'))) {
      return { id, dir: artDir, outDir, builtIn: true };
    }
    return null;
  };

  let targetId = requested;
  let loc = lookup(targetId);
  if (!loc && targetId !== 'kujira') {
    targetId = 'kujira';
    loc = lookup('kujira');
  }

  let characterName = targetId;
  let iconPath = null;

  if (loc) {
    const manifest = readJsonSafe(path.join(loc.outDir, 'character.json'));
    const sheet = readJsonSafe(path.join(loc.dir, 'character.json'));
    characterName = String((sheet && sheet.name) || (manifest && manifest.name) || targetId);

    const portraitRel = (manifest && manifest.portrait && manifest.portrait.file) || 'portrait.png';
    const portraitAbs = path.join(loc.outDir, portraitRel);
    const cell = manifest && manifest.portrait && Number.isInteger(manifest.portrait.cell) ? manifest.portrait.cell : 0;

    if (isExistingFile(portraitAbs)) {
      iconPath = (cell > 0 ? extractPortraitFace(portraitAbs, cell, loc.id, avatarCacheDir) : null) || portraitAbs;
    } else {
      const fallbacks = [
        path.join(loc.outDir, (manifest && manifest.cutins && manifest.cutins.go) || 'cutin-go.png'),
        path.join(loc.dir, 'preview.png'),
        firstPngInDir(path.join(loc.dir, 'ref')),
      ];
      iconPath = fallbacks.find((p) => isExistingFile(p)) || null;
    }
  }

  if (!iconPath) {
    const appIcon = path.join(rootDir, 'web', 'icons', 'icon-192.png');
    if (isExistingFile(appIcon)) iconPath = appIcon;
  }

  return {
    character_id: loc ? loc.id : targetId,
    character_name: characterName,
    icon_path: iconPath ? path.resolve(iconPath) : null,
  };
}

// Format a crunch-mouse WindowId object ({ hwnd, pid, process_start_time_100ns }) or string
// into canonical Rust form: "win:<hwnd_hex_lowercase>:<pid>:<process_start_time_100ns>".
export function formatWindowId(winId) {
  if (typeof winId === 'string') return winId;
  if (!winId || typeof winId !== 'object') return '';
  if (typeof winId.canonical_id === 'string' && winId.canonical_id) return winId.canonical_id;
  if (winId.hwnd !== undefined && winId.pid !== undefined && winId.process_start_time_100ns !== undefined) {
    let hwndHex;
    if (typeof winId.hwnd === 'number' && Number.isFinite(winId.hwnd)) {
      hwndHex = Math.trunc(winId.hwnd).toString(16);
    } else if (typeof winId.hwnd === 'bigint') {
      hwndHex = winId.hwnd.toString(16);
    } else {
      const raw = String(winId.hwnd).trim();
      hwndHex = /^[0-9]+$/.test(raw) ? BigInt(raw).toString(16) : raw.replace(/^0x/i, '').toLowerCase();
    }
    return `win:${hwndHex}:${winId.pid}:${winId.process_start_time_100ns}`;
  }
  return '';
}

// Normalize crunch-mouse get_state.state.window_owners into [{ window_id, agent_id }].
// Supports both:
//   - Rust tuple array: [ [ { hwnd, pid, process_start_time_100ns } | "win:...", agent_id ], ... ]
//   - Array of objects: [ { window_id, agent_id }, ... ]
//   - Plain object map: { "win:...": agent_id }
export function normalizeAssignedWindows(windowOwners) {
  if (!windowOwners || typeof windowOwners !== 'object') return [];
  if (Array.isArray(windowOwners)) {
    const out = [];
    for (const entry of windowOwners) {
      if (Array.isArray(entry) && entry.length >= 2) {
        const window_id = formatWindowId(entry[0]);
        if (window_id) out.push({ window_id, agent_id: String(entry[1] == null ? '' : entry[1]) });
      } else if (entry && typeof entry === 'object') {
        const rawWin = entry.window_id !== undefined ? entry.window_id : entry.window;
        const rawAgent = entry.agent_id !== undefined ? entry.agent_id : entry.agent;
        const window_id = formatWindowId(rawWin);
        if (window_id) out.push({ window_id, agent_id: String(rawAgent == null ? '' : rawAgent) });
      }
    }
    return out;
  }
  return Object.entries(windowOwners)
    .filter(([k]) => !!k)
    .map(([window_id, agent_id]) => ({ window_id: String(window_id), agent_id: String(agent_id == null ? '' : agent_id) }));
}

const U64_JSON_KEYS = new Set(['process_start_time_100ns', 'pixel_digest']);

// String-aware JSON scanner that quotes raw unsigned integer literals >= 16 digits
// for known Rust u64 fields (`process_start_time_100ns`, `pixel_digest`) so values >= 2^53
// never lose low bits to IEEE-754 double parsing, while leaving string contents untouched.
function preserveU64JsonFields(raw) {
  const s = String(raw);
  const len = s.length;
  let out = '';
  let i = 0;
  let last = 0;

  while (i < len) {
    if (s[i] !== '"') {
      i++;
      continue;
    }
    const strStart = i;
    i++;
    while (i < len) {
      const ch = s[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        break;
      }
      i++;
    }
    const keyToken = s.slice(strStart + 1, i - 1);
    if (!U64_JSON_KEYS.has(keyToken)) continue;

    // Check if this string is an object key followed by ':'.
    let j = i;
    while (j < len && (s[j] === ' ' || s[j] === '\t' || s[j] === '\r' || s[j] === '\n')) j++;
    if (j >= len || s[j] !== ':') continue;
    j++;
    while (j < len && (s[j] === ' ' || s[j] === '\t' || s[j] === '\r' || s[j] === '\n')) j++;

    const numStart = j;
    if (numStart < len && s[numStart] >= '0' && s[numStart] <= '9') {
      while (j < len && s[j] >= '0' && s[j] <= '9') j++;
      const next = j < len ? s[j] : '';
      const isPlainInt = next === '' || next === ',' || next === '}' || next === ']' ||
        next === ' ' || next === '\t' || next === '\r' || next === '\n';
      const digitLen = j - numStart;
      // Quote only exact 16+ digit unsigned integers (safe integers <= 2^53 - 1 keep exact JS precision;
      // decimals, exponents, negatives, and nulls are left untouched so validation can reject them).
      if (isPlainInt && digitLen >= 16) {
        out += s.slice(last, numStart) + '"' + s.slice(numStart, j) + '"';
        last = j;
        i = j;
      }
    }
  }
  return last === 0 ? s : out + s.slice(last);
}

// Preserve 64-bit u64 precision for process_start_time_100ns and pixel_digest (> Number.MAX_SAFE_INTEGER)
// when parsing crunch-mouse JSON payloads so canonical window_ids and pixel digests match Rust exactly.
export function parseToolJson(text) {
  return JSON.parse(preserveU64JsonFields(text));
}

export class ComputerUseClient {
  constructor({
    env = () => process.env,
    binary = null,
    kernel = null,
    noOverlay = false,
    noHotkey = false,
    noHumanMonitor = false,
    auditLog = null,
    initTimeoutMs = 8000,
    callTimeoutMs = 15000,
    rootDir = ROOT,
  } = {}) {
    this._envOf = typeof env === 'function' ? env : () => env;
    this._explicitBinary = binary;
    this._explicitKernel = kernel;
    this._noOverlay = !!noOverlay;
    this._noHotkey = !!noHotkey;
    this._noHumanMonitor = !!noHumanMonitor;
    this._auditLog = auditLog || null;
    this._initTimeoutMs = initTimeoutMs;
    this._callTimeoutMs = callTimeoutMs;
    this._rootDir = rootDir;

    this._proc = null;
    this._starting = null;
    this._serverInfo = null;
    this._activeDiscovery = null;
    this._buf = '';
    this._nextId = 1;
    // Invalidate pending observations even if a GM releases and reassigns the same cursor.
    this.observationEpoch = 0;
    this._pending = new Map();
    this._closed = false;
    this._hooked = false;
    this._onProcessExit = () => this._killSync();
  }

  discovery() {
    return discoverCrunchMouse({
      env: this._envOf(),
      binary: this._explicitBinary,
      kernel: this._explicitKernel,
      rootDir: this._rootDir,
    });
  }

  isAvailable() {
    return !this._closed && this.discovery().available;
  }

  isRunning() {
    return !!(this._proc && this._proc.exitCode === null && !this._proc.killed);
  }

  get pid() {
    return this.isRunning() ? this._proc.pid : null;
  }

  // Optional env hints exposed to agent sessions that wish to inspect or invoke crunch-mouse directly.
  sessionEnv() {
    const d = this.discovery();
    if (!d.available) return {};
    return {
      CRUNCH_MOUSE_BIN: d.binaryPath,
      ...(d.kernelPath ? { CRUNCH_MOUSE_KERNEL: d.kernelPath } : {}),
    };
  }

  _updateRef() {
    const p = this._proc;
    if (!p || p.exitCode !== null || p.killed) return;
    const busy = this._pending.size > 0 || !!this._starting;
    const fn = busy ? 'ref' : 'unref';
    if (typeof p[fn] === 'function') p[fn]();
    for (const s of [p.stdin, p.stdout, p.stderr]) {
      if (s && typeof s[fn] === 'function') s[fn]();
    }
  }

  _killSync() {
    const p = this._proc;
    this._proc = null;
    this._serverInfo = null;
    this._activeDiscovery = null;
    if (!p) return;
    this._rejectAll('crunch-mouse process killed');
    try {
      if (p.stdin && !p.stdin.writableEnded && !p.stdin.destroyed) p.stdin.end();
    } catch {
      /* stdin already closed */
    }
    if (p.exitCode === null) {
      try {
        p.kill();
      } catch {
        /* already exited */
      }
    }
  }

  _rejectAll(reason) {
    for (const [id, entry] of this._pending) {
      this._pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }

  _onStdout(chunk) {
    this._buf += chunk.toString('utf8');
    let nl;
    while ((nl = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, nl).trim();
      this._buf = this._buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) continue;
      const entry = this._pending.get(msg.id);
      if (!entry) continue;
      this._pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      this._updateRef();
      if (msg.error) {
        const m = typeof msg.error === 'object' ? msg.error.message || JSON.stringify(msg.error) : String(msg.error);
        entry.reject(new Error(`crunch-mouse RPC error: ${m}`));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  _buildSpawnSpec(d) {
    const env = this._envOf() || {};
    const flagOn = (val, key) => val || TRUTHY_VALUES.has(String(env[key] || '').trim().toLowerCase());
    const mcpArgs = ['mcp'];
    if (d.kernelPath) mcpArgs.push('--kernel', d.kernelPath);
    if (flagOn(this._noOverlay, 'CRUNCH_MOUSE_NO_OVERLAY')) mcpArgs.push('--no-overlay');
    if (flagOn(this._noHotkey, 'CRUNCH_MOUSE_NO_HOTKEY')) mcpArgs.push('--no-hotkey');
    if (flagOn(this._noHumanMonitor, 'CRUNCH_MOUSE_NO_HUMAN_MONITOR')) mcpArgs.push('--no-human-monitor');
    if (this._auditLog) mcpArgs.push('--audit-log', String(this._auditLog));

    // Support .mjs/.js mock fixtures cross-platform without ever invoking a shell.
    if (/\.(m?js)$/i.test(d.binaryPath)) {
      return { command: process.execPath, args: [d.binaryPath, ...mcpArgs] };
    }
    return { command: d.binaryPath, args: mcpArgs };
  }

  async ensureReady() {
    if (this._closed) throw new Error('crunch-mouse client is closed');
    if (this.isRunning() && this._serverInfo && this._proc.stdin && this._proc.stdin.writable && !this._proc.stdin.writableEnded && !this._proc.stdin.destroyed) {
      return this._serverInfo;
    }
    if (this._starting) return this._starting;
    if (this._proc) this._killSync();

    const d = this.discovery();
    if (!d.available) {
      const err = new Error(d.reason || 'crunch-mouse is not available');
      err.code = 'CRUNCH_MOUSE_UNAVAILABLE';
      throw err;
    }

    this._starting = (async () => {
      const { command, args } = this._buildSpawnSpec(d);
      const child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
        env: {
          ...safeEnv(),
          ...(d.kernelPath ? { CRUNCH_MOUSE_KERNEL: d.kernelPath } : {}),
        },
      });
      this._proc = child;
      const onStdinBroken = (reason) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._serverInfo = null;
        this._rejectAll(reason);
        if (child.exitCode === null) {
          try {
            child.kill();
          } catch {
            /* already exited */
          }
        }
      };
      child.stdin?.on('error', (err) => onStdinBroken(`crunch-mouse stdin error: ${err?.message || err}`));
      child.stdin?.on('close', () => {
        if (child.exitCode === null) onStdinBroken('crunch-mouse stdin closed');
      });
      this.observationEpoch++;
      this._activeDiscovery = d;
      this._buf = '';
      this._serverInfo = null;

      if (!this._hooked) {
        this._hooked = true;
        process.once('exit', this._onProcessExit);
      }

      let stderrTail = '';
      child.stdout.on('data', (chunk) => {
        if (this._proc !== child) return;
        this._onStdout(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (stderrTail.length < 4000) stderrTail += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._serverInfo = null;
        this._rejectAll(`crunch-mouse spawn error: ${err.message}`);
      });
      child.on('close', (code, sig) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._serverInfo = null;
        const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(0, 300)}` : '';
        this._rejectAll(`crunch-mouse exited (${sig || code})${detail}`);
      });

      const init = await this._sendRpc(
        'initialize',
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'crunch-code', version: '1.0' },
        },
        { timeoutMs: this._initTimeoutMs },
      );

      // Standard MCP initialized notification (no id -> no response expected).
      this._sendNotification('notifications/initialized', {});
      this._serverInfo = (init && init.serverInfo) || { name: 'crunch-mouse', version: '' };
      this._updateRef();
      return this._serverInfo;
    })();

    try {
      return await this._starting;
    } finally {
      this._starting = null;
      this._updateRef();
    }
  }

  _sendNotification(method, params = {}) {
    const p = this._proc;
    if (!p || p.exitCode !== null || !p.stdin || !p.stdin.writable || p.stdin.writableEnded || p.stdin.destroyed) return;
    try {
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    } catch {
      /* process closing */
    }
  }

  _sendRpc(method, params = {}, { timeoutMs = this._callTimeoutMs } = {}) {
    const p = this._proc;
    if (!p || p.exitCode !== null || !p.stdin || !p.stdin.writable || p.stdin.writableEnded || p.stdin.destroyed) {
      return Promise.reject(new Error('crunch-mouse process is not running'));
    }
    const id = this._nextId++;
    const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this._pending.delete(id)) return;
          this._updateRef();
          reject(new Error(`crunch-mouse ${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        if (entry.timer.unref) entry.timer.unref();
      }
      this._pending.set(id, entry);
      this._updateRef();
      const onWriteErr = (err) => {
        if (!err) return;
        if (!this._pending.delete(id)) return;
        if (entry.timer) clearTimeout(entry.timer);
        this._updateRef();
        reject(err);
      };
      try {
        p.stdin.write(payload, onWriteErr);
      } catch (err) {
        onWriteErr(err);
      }
    });
  }

  async callToolRaw(name, args = {}, opts = {}) {
    if (['assign_window', 'unassign_window', 'handoff_window', 'emergency_stop', 'pause', 'resume'].includes(name)) {
      this.observationEpoch++;
    }
    if (opts.observationEpoch !== undefined) {
      // An automatic observation must never start a replacement Mouse process.
      if (!this.isRunning() || opts.observationEpoch !== this.observationEpoch) throw new Error('Observation expired');
    } else {
      await this.ensureReady();
    }
    const res = await this._sendRpc('tools/call', { name, arguments: args || {} }, opts);
    const items = res && Array.isArray(res.content) ? res.content : [];
    const textItem = items.find((c) => c && c.type === 'text' && typeof c.text === 'string');
    const images = items.filter((c) => c && c.type === 'image' && typeof c.data === 'string');
    let parsed = null;
    if (textItem) {
      try {
        parsed = parseToolJson(textItem.text);
      } catch {
        parsed = null;
      }
    }
    if (res && res.isError) {
      const msg = (parsed && parsed.error) || (textItem && textItem.text) || `crunch-mouse tool '${name}' failed`;
      const err = new Error(String(msg));
      err.tool = name;
      err.data = parsed;
      throw err;
    }
    return {
      parsed,
      text: textItem ? textItem.text : '',
      images,
      content: items,
    };
  }

  async callTool(name, args = {}, opts = {}) {
    const raw = await this.callToolRaw(name, args, opts);
    if (raw.parsed !== null) return raw.parsed;
    return { text: raw.text, content: raw.content };
  }

  async getStatus({ ensureRunning = false } = {}) {
    const d = this.discovery();
    if (!d.available) {
      return {
        available: false,
        running: false,
        reason: d.reason,
        source: d.source,
        binary_path: null,
        kernel_path: null,
        kernel_mode: null,
        mode: null,
        emergency_stopped: false,
        emergency_stop_reason: null,
        cursors: [],
        window_owners: {},
        assigned_windows: [],
        overlay: null,
        hotkey_registered: false,
        kernel: null,
      };
    }

    if (!this.isRunning() && !ensureRunning) {
      return {
        available: true,
        running: false,
        reason: null,
        source: d.source,
        binary_path: d.binaryPath,
        kernel_path: d.kernelPath,
        kernel_mode: null,
        expected_kernel_mode: d.kernelPath ? 'lean4' : 'rust_mirror',
        mode: null,
        emergency_stopped: false,
        emergency_stop_reason: null,
        cursors: [],
        window_owners: {},
        assigned_windows: [],
        overlay: null,
        hotkey_registered: false,
        kernel: null,
      };
    }

    const [stateRes, kernelRes] = await Promise.all([
      this.callTool('get_state', {}),
      this.callTool('get_kernel_status', {}).catch(() => null),
    ]);
    const st = (stateRes && stateRes.state) || {};
    const assignedWindows = normalizeAssignedWindows(st.window_owners);
    const windowOwners = Object.fromEntries(assignedWindows.map((x) => [x.window_id, x.agent_id]));
    const kernelMode = (kernelRes && kernelRes.kernel_mode) || (stateRes && stateRes.kernel_mode) || null;

    return {
      available: true,
      running: this.isRunning(),
      pid: this.pid,
      reason: null,
      source: d.source,
      binary_path: d.binaryPath,
      kernel_path: (kernelRes && kernelRes.binary_path) || d.kernelPath,
      server_info: this._serverInfo,
      kernel_mode: kernelMode,
      mode: st.mode || null,
      emergency_stopped: !!st.emergency_stopped,
      emergency_stop_reason: st.emergency_stop_reason || null,
      cursors: Array.isArray(st.cursors) ? st.cursors : [],
      window_owners: windowOwners,
      assigned_windows: assignedWindows,
      overlay: (stateRes && stateRes.overlay) || null,
      hotkey_registered: !!(stateRes && stateRes.hotkey_registered),
      kernel: kernelRes || null,
    };
  }

  async listWindows({ include_invisible = false, verbose } = {}) {
    return this.callTool('list_windows', {
      include_invisible: !!include_invisible,
      ...(verbose !== undefined ? { verbose: !!verbose } : {}),
    });
  }

  async assignWindow(params) {
    return this.callTool('assign_window', params);
  }

  async unassignWindow(params) {
    return this.callTool('unassign_window', params);
  }

  async handoffWindow(params) {
    return this.callTool('handoff_window', params);
  }

  async updateTaskProgress(params) {
    return this.callTool('update_task_progress', params);
  }

  async emergencyStop({ reason = 'Crunch Code emergency stop', reset = false } = {}) {
    const d = this.discovery();
    if (!d.available) {
      return {
        ok: true,
        available: false,
        running: false,
        emergency_stopped: !reset,
        reason: reset ? null : reason,
        released_held_inputs: 0,
        note: d.reason,
      };
    }
    if (!this.isRunning() && !reset) {
      return {
        ok: true,
        available: true,
        running: false,
        emergency_stopped: true,
        reason,
        released_held_inputs: 0,
        note: 'crunch-mouse is not running',
      };
    }
    const res = await this.callTool('emergency_stop', { reason, reset: !!reset });
    return {
      ok: true,
      available: true,
      running: this.isRunning(),
      ...res,
    };
  }

  // Synchronous shutdown hook for server exit/restart (never orphans child cursors/locks).
  stop() {
    this._closed = true;
    this._rejectAll('crunch-mouse client stopped');
    this._killSync();
    if (this._hooked) {
      this._hooked = false;
      process.removeListener('exit', this._onProcessExit);
    }
  }

  // Graceful async close: sends EOF on stdin so crunch-mouse runs cleanup_agent, then kills if needed.
  async close({ timeoutMs = 1500 } = {}) {
    this._closed = true;
    this._rejectAll('crunch-mouse client closed');
    const p = this._proc;
    this._proc = null;
    this._serverInfo = null;
    this._activeDiscovery = null;
    if (this._hooked) {
      this._hooked = false;
      process.removeListener('exit', this._onProcessExit);
    }
    if (!p || p.exitCode !== null) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      if (typeof p.ref === 'function') p.ref();
      p.once('close', finish);
      const timer = setTimeout(() => {
        if (p.exitCode === null) {
          try {
            p.kill();
          } catch {
            /* already exited */
          }
        }
        finish();
      }, timeoutMs);
      try {
        if (p.stdin && !p.stdin.writableEnded && !p.stdin.destroyed) p.stdin.end();
      } catch {
        /* already closed */
      }
    });
  }
}

export function createComputerUseClient(opts = {}) {
  return new ComputerUseClient(opts);
}
