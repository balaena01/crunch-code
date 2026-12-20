// LAB crunch-mouse GUI scope & evidence helpers (docs/internal/lab-mode.md 3-5, 4-3, D7(a)).
//   - D7(a): crunch-mouse is OFF by default; only audit runs with non-empty ScopeContract.allowedWindows connect it.
//   - Server-side window allowlist enforcement: refuses any window outside allowedWindows and always refuses Crunch Code's
//     own window / process / WebView / browser tab / port 3939. Fails closed when metadata is missing.
//   - Strict sensitive: true protection: never writes unredacted screenshot bytes when sensitive is true; only saves
//     redacted images when explicitly marked redactedImage: true, otherwise records a suppressed evidence entry.
//   - Evidence (kind: 'gui_screenshot') saved under runDir/evidence/ with base64 pre-decode cap, realpath symlink
//     escape check, PNG IHDR/IEND & JPEG header checks, and maskText applied to all metadata and UI tree diffs.
import fs from 'node:fs';
import path from 'node:path';
import { PROD_PORT, relInside } from './scope.js';
import { maskText } from './report.js';

export const GUI_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const PORT_WORD = new RegExp(`(^|[^\\d])${PROD_PORT}(?!\\d)`);
const SELF_WINDOW_RE = /\bcrunch[\s_-]*code\b|crunchcode|\bcrunch[\s_-]*server\b/i;
const SELF_URL_RE = new RegExp(`(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${PROD_PORT}(?!\\d)`, 'i');
const SENSITIVE_UI_RE = /(?:password|passwd|passcode|(?<![a-z0-9])pwd(?![a-z0-9])|secret|token|otp|(?<![a-z])pin(?![a-z])|api[_-]?key|credential|cookie|session|authorization|パスワード|パスコード|暗証番号|秘密鍵|シークレット|トークン)/i;
const CANONICAL_WIN_RE = /^(?:win|mac|macos|x11|way|wayland|native):([a-f0-9]{1,16}):(\d{1,10}):(\d{1,20})$/i;
const SAFE_EVIDENCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PNG_MAGIC = '89504e470d0a1a0a';
const PNG_IEND = '49454e44ae426082';
const MAX_PNG_DIM = 16384;

function canonicalKey(value) {
  const m = CANONICAL_WIN_RE.exec(String(value || '').trim());
  return m ? `${BigInt('0x' + m[1])}:${BigInt(m[2])}:${BigInt(m[3])}` : null;
}

function pidFromWindowId(value) {
  const m = CANONICAL_WIN_RE.exec(String(value || '').trim());
  return m ? Number(m[2]) : null;
}

// Always refuse Crunch Code's own UI / server process / browser tab / WebView2 / production port 3939 window.
export function isSelfCrunchWindow(winInfo = {}) {
  if (!winInfo || typeof winInfo !== 'object') return false;
  if (winInfo.is_self === true) return true;
  const title = String(winInfo.title || '');
  const proc = String(winInfo.process_name || winInfo.processName || winInfo.app || winInfo.exe || '');
  const url = String(winInfo.url || winInfo.document_url || '');
  const cls = String(winInfo.class_name || winInfo.window_class || winInfo.app_id || '');
  const wid = String(winInfo.window_id || winInfo.windowId || '');
  const pid = Number(winInfo.pid ?? pidFromWindowId(wid));
  if (Number.isFinite(pid) && pid > 0 && pid === process.pid) return true;
  if (SELF_WINDOW_RE.test(title) || PORT_WORD.test(title) || SELF_URL_RE.test(title)) return true;
  if (SELF_WINDOW_RE.test(proc) || SELF_WINDOW_RE.test(cls)) return true;
  if (url && (SELF_WINDOW_RE.test(url) || SELF_URL_RE.test(url) || PORT_WORD.test(url))) return true;
  return false;
}

// Match a window descriptor against one ScopeContract.allowedWindows entry:
//   - Canonical window_id (win:<hwnd>:<pid>:<start>) -> exact canonical identity match
//   - title:<needle>  -> case-insensitive substring on title
//   - app:<needle> / process:<needle> -> case-insensitive exact or basename match on process_name
//   - bare string -> exact canonical window_id OR case-insensitive substring on title OR process_name basename match
export function matchWindowPattern(winInfo = {}, rawPattern = '') {
  if (!winInfo || typeof winInfo !== 'object') return false;
  const pat = String(rawPattern || '').trim();
  if (!pat) return false;
  const title = String(winInfo.title || '');
  const proc = String(winInfo.process_name || winInfo.processName || winInfo.app || winInfo.exe || '');
  const procBase = proc ? path.basename(proc).toLowerCase() : '';
  const wid = String(winInfo.window_id || winInfo.windowId || '');

  const patKey = canonicalKey(pat);
  if (patKey) {
    const winK = canonicalKey(wid);
    return !!(winK && winK === patKey);
  }
  const tagged = /^(title|app|process):(.*)$/i.exec(pat);
  if (tagged) {
    const kind = tagged[1].toLowerCase();
    const needle = tagged[2].trim().toLowerCase();
    if (needle.length < 3) return false;
    if (kind === 'title') return title.toLowerCase().includes(needle);
    return proc.toLowerCase() === needle || procBase === needle;
  }
  if (pat.length < 3) return false;
  const needle = pat.toLowerCase();
  if (wid && wid.toLowerCase() === needle) return true;
  if (title && title.toLowerCase().includes(needle)) return true;
  if (procBase && procBase === needle) return true;
  return false;
}

// Server-side LAB window scope check (returns { allowed, code?, reason? }).
// Fails closed if winInfo is missing or has neither title nor process_name (so unknown windows cannot slip through).
export function checkLabWindowAccess(winInfo, allowedWindows = []) {
  if (!Array.isArray(allowedWindows) || allowedWindows.length === 0) {
    return { allowed: false, code: 'scope_denied', reason: 'crunch-mouse is disabled (allowedWindows is empty in Scope Contract)' };
  }
  if (!winInfo || typeof winInfo !== 'object') {
    return { allowed: false, code: 'scope_denied', reason: 'Target window metadata is unavailable (fail-closed)' };
  }
  const title = String(winInfo.title || '').trim();
  const proc = String(winInfo.process_name || winInfo.processName || winInfo.app || winInfo.exe || '').trim();
  if (!title && !proc) {
    return { allowed: false, code: 'scope_denied', reason: 'Target window title and process_name are unknown (fail-closed)' };
  }
  if (isSelfCrunchWindow(winInfo)) {
    return { allowed: false, code: 'scope_denied', reason: 'Crunch Code self window is refused by LAB Scope Contract' };
  }
  const matched = allowedWindows.some((p) => matchWindowPattern(winInfo, p));
  if (!matched) {
    return { allowed: false, code: 'scope_denied', reason: 'Target window is not permitted by Scope Contract allowedWindows' };
  }
  return { allowed: true };
}

// Mask every string inside a nested metadata/diff value with bounded depth and array lengths.
export function maskGuiData(value, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') return maskText(value).slice(0, 400);
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 24).map((x) => maskGuiData(x, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (++count > 24) break;
      if (SENSITIVE_UI_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = maskGuiData(v, depth + 1);
      }
    }
    return out;
  }
  return maskText(String(value)).slice(0, 200);
}

// Summarize compact UI tree diff between two get_ui_tree snapshots (safe, masked, bounded).
export function summarizeUiTreeDiff(prevTree, nextTree) {
  const listOf = (tree) => {
    const elems = Array.isArray(tree?.elements) ? tree.elements : [];
    const out = new Map();
    for (const e of elems.slice(0, 200)) {
      if (!e || typeof e !== 'object') continue;
      const rawRole = String(e.role || e.control_type || '');
      const rawName = String(e.name || '');
      const rawId = String(e.element_id || e.id || '');
      const isSensitive =
        e.sensitive === true ||
        e.is_password === true ||
        SENSITIVE_UI_RE.test(rawRole) ||
        SENSITIVE_UI_RE.test(rawName) ||
        SENSITIVE_UI_RE.test(rawId);
      const key = (rawId || `${rawRole || 'node'}:${isSensitive ? '[REDACTED]' : rawName}`).slice(0, 80);
      const name = isSensitive ? '[REDACTED]' : maskText(rawName).slice(0, 80);
      const val = isSensitive ? '[REDACTED]' : maskText(String(e.value ?? e.text ?? '')).slice(0, 120);
      out.set(key, {
        role: maskText(rawRole).slice(0, 40),
        name,
        value: val,
      });
    }
    return out;
  };
  const a = listOf(prevTree);
  const b = listOf(nextTree);
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, cur] of b) {
    if (!a.has(k)) {
      if (added.length < 15) added.push({ id: maskText(k), ...cur });
    } else {
      const prev = a.get(k);
      if (prev.name !== cur.name || prev.value !== cur.value) {
        if (changed.length < 15) changed.push({ id: maskText(k), before: prev.value || prev.name, after: cur.value || cur.name });
      }
    }
  }
  for (const [k, prev] of a) {
    if (!b.has(k) && removed.length < 15) removed.push({ id: maskText(k), role: prev.role, name: prev.name });
  }
  return { added, removed, changed, totalBefore: a.size, totalAfter: b.size };
}

function validImageBuffer(buf, mimeType) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return false;
  if (mimeType === 'image/png') {
    if (buf.length < 45) return false;
    if (buf.toString('hex', 0, 8) !== PNG_MAGIC) return false;
    if (buf.toString('ascii', 12, 16) !== 'IHDR') return false;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width <= 0 || height <= 0 || width > MAX_PNG_DIM || height > MAX_PNG_DIM) return false;
    if (buf.toString('hex', buf.length - 8) !== PNG_IEND) return false;
    return true;
  }
  if (mimeType === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
  }
  return false;
}

// Save a GUI screenshot / UI tree diff as Evidence (kind: 'gui_screenshot') under runDir/evidence/.
// Enforces sensitive: true suppression (no raw image written unless redactedImage: true), base64 pre-decode length cap,
// size caps, PNG IHDR/IEND & JPEG validation, realpath checks, and full metadata masking.
export function saveGuiScreenshotEvidence({
  runDir,
  id,
  branchId,
  evalDigest = null,
  imageBase64 = null,
  mimeType = 'image/png',
  windowId = '',
  windowTitle = '',
  snapshotId = '',
  uiTreeDiff = null,
  sensitive = false,
  redactedImage = false,
  caption = '',
  maxBytes = GUI_MAX_IMAGE_BYTES,
} = {}) {
  const evId = String(id || '').trim();
  if (!SAFE_EVIDENCE_ID.test(evId)) throw new Error(`Invalid GUI evidence id: ${evId}`);
  if (!runDir) throw new Error('runDir is required for GUI screenshot evidence');
  const evidenceDir = path.join(path.resolve(runDir), 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });

  const normalizedMime = /jpe?g/i.test(String(mimeType || '')) ? 'image/jpeg' : 'image/png';
  const ext = normalizedMime === 'image/jpeg' ? 'jpg' : 'png';
  const suppressed = sensitive === true && redactedImage !== true;

  let artifactPath = null;
  let bytes = 0;
  let savedMime = null;

  if (!suppressed && typeof imageBase64 === 'string' && imageBase64.trim()) {
    const cleanB64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/i, '').replace(/\s+/g, '');
    const maxB64Len = Math.ceil((maxBytes * 4) / 3) + 16;
    if (cleanB64.length > maxB64Len) {
      throw new Error(`GUI screenshot base64 payload exceeds size limit (${cleanB64.length} > ${maxB64Len})`);
    }
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length > maxBytes) {
      throw new Error(`GUI screenshot exceeds size limit (${buf.length} > ${maxBytes})`);
    }
    if (!validImageBuffer(buf, normalizedMime)) {
      throw new Error(`Invalid ${normalizedMime} image payload`);
    }
    const imgFile = path.join(evidenceDir, `${evId}.${ext}`);
    const relImg = relInside(evidenceDir, imgFile);
    if (!relImg) throw new Error('GUI screenshot path escaped evidence directory');
    fs.writeFileSync(imgFile, buf);
    artifactPath = `evidence/${relImg}`;
    bytes = buf.length;
    savedMime = normalizedMime;
  }

  const safeWindowId = maskText(String(windowId || '')).slice(0, 120);
  const safeWindowTitle = maskText(String(windowTitle || '')).slice(0, 160);
  const safeCaption = maskText(String(caption || '')).slice(0, 300);
  const safeDiff = uiTreeDiff ? maskGuiData(uiTreeDiff) : null;

  const summaryBits = [
    suppressed
      ? 'GUI screenshot suppressed (sensitive: true)'
      : sensitive && redactedImage
        ? `GUI screenshot saved (redacted, ${bytes} B)`
        : artifactPath
          ? `GUI screenshot saved (${bytes} B)`
          : 'GUI observation recorded (no image)',
    safeWindowTitle ? `window: ${safeWindowTitle}` : safeWindowId ? `window: ${safeWindowId}` : '',
    safeCaption,
  ].filter(Boolean);

  const evidence = {
    id: evId,
    branchId: String(branchId || ''),
    kind: 'gui_screenshot',
    commands: [],
    exitCode: 0,
    artifactPath,
    mimeType: savedMime,
    bytes,
    harnessExecuted: true,
    redacted: true,
    evalDigest,
    createdAt: Date.now(),
    metrics: {
      windowId: safeWindowId,
      windowTitle: safeWindowTitle,
      snapshotId: maskText(String(snapshotId || '')).slice(0, 64),
      sensitive: sensitive === true,
      imageSuppressed: suppressed,
      ...(sensitive === true && redactedImage === true ? { sensitiveRedacted: true } : {}),
      ...(safeDiff ? { uiTreeDiff: safeDiff } : {}),
    },
    outputTail: maskText(summaryBits.join(' · ')).slice(0, 500),
  };

  const jsonFile = path.join(evidenceDir, `${evId}.json`);
  if (!relInside(evidenceDir, jsonFile)) throw new Error('GUI evidence metadata path escaped evidence directory');
  fs.writeFileSync(jsonFile, JSON.stringify(evidence, null, 2));
  return evidence;
}

// Safely read a stored gui_screenshot image file strictly inside realpath(runDir/evidence/) (defeats intermediate symlinks).
export function readGuiEvidenceImage(runDir, artifactPath) {
  if (!runDir || typeof artifactPath !== 'string' || !artifactPath.trim()) return null;
  const cleanRel = artifactPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel.startsWith('evidence/')) return null;
  const evidenceDir = path.join(path.resolve(runDir), 'evidence');
  const abs = path.resolve(runDir, cleanRel);
  const inside = relInside(evidenceDir, abs);
  if (!inside) return null;
  const ext = path.extname(inside).toLowerCase();
  if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') return null;
  try {
    const lst = fs.lstatSync(abs);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > GUI_MAX_IMAGE_BYTES) return null;
    const realEvidenceDir = fs.realpathSync(evidenceDir);
    const realAbs = fs.realpathSync(abs);
    if (!relInside(realEvidenceDir, realAbs)) return null;
    const bytes = fs.readFileSync(realAbs);
    const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';
    if (!validImageBuffer(bytes, mimeType)) return null;
    return { abs: realAbs, mimeType, bytes };
  } catch {
    return null;
  }
}
