// Agent Trace Recorder — Path & Secret Masking Engine (Sections 5 & 6).
// - Deterministic within a single trajectory; distinct random aliases across trajectories.
// - Preserves directory hierarchy, relative relationships, OS path style across:
//     * Windows:  C:\..., C:/..., \\?\C:\..., file:///C:/...
//     * MSYS2 / Git Bash / Cygwin / crunch-sh: /c/Users/..., /d/work/..., /cygdrive/c/...
//     * macOS:    /Users/..., /private/Users/..., /var/folders/..., /private/var/folders/..., file:///Users/...
//     * Linux:    /home/..., /root/..., /tmp/..., /var/tmp/..., /opt/..., /srv/..., /workspace/...
//     * WSL:      /mnt/<drive>/..., \\wsl.localhost\<Distro>\..., \\wsl$\<Distro>\...,
//                 //wsl.localhost/<Distro>/..., file://wsl.localhost/<Distro>/...
// - Handles VAR=<path>, PATH=<p1>:<p2>, quotes, JSON-escaped backslashes, and stack-trace :line:col.
// - Strictly idempotent: re-masking already-masked placeholders (user_<hex>, proj_<hex>, wsl_<hex>,
//   tmp_<hex>, wt_<hex>, dir_<hex>) preserves them without corruption or double-masking.
// - NEVER persists the raw-to-masked mapping table to disk (in-memory only, discarded after masking).
// - Reuses server/keyfiles.js to exclude sensitive file contents.
// - Fail-closed: post-mask leak validation and auditTrajectory() reject unmasked secrets or raw paths.

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { keyShapeIn, holdsKeysIn, KEY_NAMES } from '../keyfiles.js';

export const PATH_MASK_MODES = ['randomized', 'normalized', 'relative'];
export const EXCLUDED_FILE_PLACEHOLDER = '[EXCLUDED_SENSITIVE_FILE_CONTENT]';
export const MAX_MASK_DEPTH = 32;
export const REDACTED_MAX_DEPTH = '[REDACTED_MAX_DEPTH]';

// ── Sensitive file detection ────────────────────────────────────────────
const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.htpasswd',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'credentials',
  'credentials.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'service-account.json',
  'kubeconfig',
  '.dockercfg',
]);

const SENSITIVE_BASENAME_RE = /^(?:\.env\.(?!example$|sample$|template$|dist$).+|.*(?:secret|credential|private[_-]?key|token).*\.(?:json|ya?ml|toml|ini|conf|txt))$/i;
const SENSITIVE_EXT_RE = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i;
const SENSITIVE_DIR_RE = /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.kube)(?:[\\/]|$)/i;

export function isSensitiveFilePath(filePath, dataDirs = []) {
  if (!filePath || typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  if (KEY_NAMES.test(trimmed)) return true;
  if (Array.isArray(dataDirs) && dataDirs.length > 0) {
    try {
      const resolved = path.isAbsolute(trimmed) ? trimmed : null;
      if (resolved && (keyShapeIn(dataDirs, resolved) || holdsKeysIn(dataDirs, resolved))) return true;
    } catch {
      /* ignore path resolution errors on foreign-OS paths */
    }
  }
  const norm = trimmed.replace(/\\/g, '/');
  if (SENSITIVE_DIR_RE.test(norm)) return true;
  const base = norm.split('/').filter(Boolean).pop() || '';
  const baseLower = base.toLowerCase();
  if (SENSITIVE_BASENAMES.has(baseLower)) return true;
  if (SENSITIVE_BASENAME_RE.test(base)) return true;
  if (SENSITIVE_EXT_RE.test(baseLower)) return true;
  return false;
}

// ── Idempotency recognizers for already-masked path tokens ──────────────
const MASKED_USER_RE = /^user(?:_[0-9a-f]{6,12})?$/i;
const MASKED_REPO_RE = /^(?:project|proj_[0-9a-f]{6,12})$/i;
const MASKED_DISTRO_RE = /^(?:distro|wsl_[0-9a-f]{6,12})$/i;
const MASKED_WT_RE = /^(?:wt1|wt_[0-9a-f]{6,12})$/i;
const MASKED_TMP_RE = /^(?:tmp|tmp_[0-9a-f]{6,12})$/i;
const MASKED_DIR_RE = /^(?:root_\d+|dir_[0-9a-f]{6,12})$/i;

// ── Path parsing regexes (Windows, Verbatim, file://, WSL, MSYS2/Cygwin, macOS, Linux) ──
// WIN_PATH_BODY keeps `\` for Windows paths (e.g. C:\Users\alice\new_dir); POSIX_PATH_BODY excludes `\` and `=`
// so escaped `\n` / `\r` / `\t` / `\"` and `KEY=/path` assignments cleanly delimit adjacent POSIX paths.
const WIN_PATH_BODY = `[^\\s"'\`<>|*?;\r\n,)}\\]:]+`;
const POSIX_PATH_BODY = `[^\\s"'\`<>|*?;\r\n,)}\\]:\\\\=]+`;
// Match at start, whitespace, quotes, =, :, ;, brackets, or escaped literal \n / \r / \t
const POSIX_BOUNDARY = `(?<=^|[\\s"'\`=:,;(\\[{]|\\\\[nrt])`;

// 1. file:// and file:/ URI paths (file:///C:/..., file:///Users/..., file://wsl.localhost/..., file:/wsl.localhost/...)
const FILE_URI_RE = new RegExp(
  `\\bfile:\\/{1,2}(?:\\/(?:[A-Za-z]:\\/${POSIX_PATH_BODY}|(?:home|Users|private\\/Users|private\\/var\\/folders|var\\/folders|tmp|var\\/tmp|mnt\\/[a-z]|cygdrive\\/[a-z]|opt|srv|workspace|workspaces)\\/${POSIX_PATH_BODY})|wsl(?:\\.localhost|\\$)\\/${POSIX_PATH_BODY})`,
  'gi',
);

// 2. WSL UNC paths: \\wsl.localhost\Distro\..., \\?\UNC\wsl.localhost\Distro\..., //?/UNC/wsl.localhost/Distro/...,
//    \\wsl$\Distro\..., //wsl.localhost/Distro/..., /wsl.localhost/Distro/..., wsl.localhost/Distro/..., JSON-escaped \\\\
const WSL_UNC_RE = new RegExp(
  `(?:\\\\{2,4}(?:\\?\\\\{1,2}UNC\\\\{1,2})?wsl(?:\\.localhost|\\$)(?:\\\\{1,2}${WIN_PATH_BODY})+|${POSIX_BOUNDARY}(?:\\/\\/\\?\\/UNC\\/)?\\/{0,2}wsl(?:\\.localhost|\\$)(?:\\/${POSIX_PATH_BODY})+|(?<=\\/)wsl(?:\\.localhost|\\$)(?:\\/${POSIX_PATH_BODY})+)`,
  'gi',
);

// 3. Windows verbatim prefix \\?\C:\... (and JSON-escaped \\\\?\\C:\\...)
const WIN_VERBATIM_RE = new RegExp(
  `\\\\{2,4}\\?\\\\{1,2}[A-Za-z]:(?:\\\\{1,2}|\\/)${WIN_PATH_BODY}`,
  'g',
);

// 4. Standard Windows drive paths: C:\..., C:/..., C:\\..., VAR=C:\...
const WIN_ABS_RE = new RegExp(
  `(?<![A-Za-z0-9_])([A-Za-z]):(\\\\{1,2}|\\/)${WIN_PATH_BODY}`,
  'g',
);

// 5. WSL /mnt/<drive>/... and Cygwin /cygdrive/<drive>/...
const WSL_MNT_RE = new RegExp(
  `${POSIX_BOUNDARY}(\\/mnt\\/[a-z](?:\\/${POSIX_PATH_BODY})*)`,
  'gi',
);
const CYGWIN_DRIVE_RE = new RegExp(
  `${POSIX_BOUNDARY}(\\/cygdrive\\/[a-z](?:\\/${POSIX_PATH_BODY})*)`,
  'gi',
);

// 6. MSYS2 / Git Bash / crunch-sh drive paths:
//    - /<drive>/Users/... (any drive letter)
//    - /<c-z>/<dir>/<subpath> or /<c-z>/<known-root-dir> (e.g. /d/work/repo, S=/c/Users/..., PATH=...:/c/Users/...)
const MSYS_USER_RE = new RegExp(
  `${POSIX_BOUNDARY}(\\/[a-z]\\/Users(?:\\/${POSIX_PATH_BODY})*)`,
  'gi',
);
const MSYS_DRIVE_RE = new RegExp(
  `${POSIX_BOUNDARY}(\\/[c-z]\\/(?:(?:work|workspaces|projects|repos|dev|src|code|temp|tmp|ProgramData|Windows)\\b(?:\\/${POSIX_PATH_BODY})*|(?!\\d+(?:$|[\\s"'\`:;,)}\\]\\\\]))[A-Za-z0-9._-]+\\/${POSIX_PATH_BODY}))`,
  'gi',
);

// 7. macOS / Linux POSIX paths: /Users/..., /private/Users/..., /var/folders/..., /private/var/folders/..., /home/..., /tmp/...
const POSIX_HOME_RE = new RegExp(
  `${POSIX_BOUNDARY}(\\/(?:home|Users|private\\/Users|root|tmp|var\\/tmp|var\\/folders|private\\/var\\/folders|opt|srv|workspace|workspaces)(?:\\/${POSIX_PATH_BODY})*)`,
  'g',
);

function cleanTrailingPunct(p) {
  let out = p;
  while (out.length > 1 && /[.,;:!?)}\]]$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

function splitSegments(p) {
  return String(p || '').split(/[\\/]+/).filter(Boolean);
}

function normalizeForMatch(p) {
  let s = String(p || '').trim();
  if (!s) return '';

  // Strip file:// or file:/ URI wrapper for root matching
  const fileUri = s.match(/^file:\/{1,2}(.*)$/i);
  if (fileUri) {
    const rest = fileUri[1];
    if (/^\/[A-Za-z]:\//.test(rest)) s = rest.slice(1);
    else if (/^wsl(?:\.localhost|\$)\//i.test(rest)) s = `//${rest}`;
    else s = rest;
  }

  // Strip Windows verbatim prefix \\?\
  const verb = s.match(/^\\{2,4}\?\\{1,2}([A-Za-z]:[\\/].*)$/);
  if (verb) s = verb[1];

  // Windows drive letter
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    return `${s[0].toLowerCase()}:/${s.slice(3).replace(/\\/g, '/').replace(/\/+$/, '')}`;
  }
  // WSL UNC \\wsl.localhost\Distro\..., \\?\UNC\wsl.localhost\Distro\..., //?/UNC/wsl.localhost/Distro/...,
  // //wsl.localhost/Distro/..., /wsl.localhost/Distro/..., wsl.localhost/Distro/...
  const wsl = s.match(/^(?:\\{2,4}(?:\?\\{1,2}UNC\\{1,2})?|(?:\/\/\?\/UNC\/)?\/{0,2})wsl(?:\.localhost|\$)(?:\\+|\/+)([^\\/]+)(?:[\\/](.*))?$/i);
  if (wsl) {
    const distro = wsl[1].toLowerCase();
    const rest = (wsl[2] || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return `//wsl/${distro}${rest ? `/${rest}` : ''}`;
  }
  // WSL /mnt/<drive>/..., Cygwin /cygdrive/<drive>/..., MSYS2 /<drive>/...
  const mnt = s.match(/^\/mnt\/([a-z])(?:\/(.*))?$/i);
  if (mnt) {
    const rest = (mnt[2] || '').replace(/\/+$/, '');
    return `/mnt/${mnt[1].toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  const cyg = s.match(/^\/cygdrive\/([a-z])(?:\/(.*))?$/i);
  if (cyg) {
    const rest = (cyg[2] || '').replace(/\/+$/, '');
    return `/cygdrive/${cyg[1].toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  const msys = s.match(/^\/([a-z])(?:\/(.*))?$/i);
  if (msys && msys[2]) {
    const rest = msys[2].replace(/\/+$/, '');
    return `/${msys[1].toLowerCase()}/${rest}`;
  }

  return s.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

// Convert any Windows-drive-equivalent normalized path (/mnt/c/..., /cygdrive/c/..., /c/...) to canonical `c:/...`
function toWindowsDriveCanonical(norm) {
  if (/^[a-z]:\//.test(norm)) return norm;
  const m = norm.match(/^(?:\/mnt|\/cygdrive)?\/([a-z])(?:\/(.*))?$/);
  if (!m) return null;
  return `${m[1]}:/${m[2] || ''}`;
}

function isPrefixMatch(normPath, normPrefix, caseInsensitive = false) {
  if (!normPrefix || normPrefix === '/') return false;
  const a = caseInsensitive ? normPath.toLowerCase() : normPath;
  const b = caseInsensitive ? normPrefix.toLowerCase() : normPrefix;
  return a === b || a.startsWith(`${b}/`);
}

function relativeSuffix(normPath, normPrefix) {
  if (normPath.length <= normPrefix.length) return '';
  return normPath.slice(normPrefix.length + 1);
}

// ── Secret detection patterns ───────────────────────────────────────────
const SECRET_FIELD_KEY_RE = /(?:api[_-]?key|secret|token|password|passwd|pwd|credential|private[_-]?key|access[_-]?key|client[_-]?secret|auth(?:orization)?|cookie|session[_-]?id|webhook|bearer|signing[_-]?key|refresh[_-]?token|id[_-]?token|pat)$/i;
// Top-level trajectory schema identifier keys are structural IDs, not HTTP session cookies
const SCHEMA_ID_KEYS = new Set(['session_id', 'trajectory_id', 'task_id', 'parent_task_id', 'turn_id', 'project_id', 'tool_call_id']);

const SECRET_RULES = [
  { kind: 'PRIVATE_KEY', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----/g },
  { kind: 'API_KEY', re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'API_KEY', re: /\bsk-(?:proj-|or-v1-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'API_KEY', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: 'TOKEN', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b/g },
  { kind: 'API_KEY', re: /\bxai-[A-Za-z0-9]{24,}\b/g },
  { kind: 'API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'API_KEY', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'TOKEN', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'TOKEN', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  // Auth headers (capture value)
  { kind: 'AUTH_HEADER', re: /(\bAuthorization\s*:\s*(?:Bearer|Basic|Token|ApiKey)\s+)([^\s'"`,;)}\]]{6,})/gi, group: 2 },
  { kind: 'AUTH_HEADER', re: /(\b(?:X-Api-Key|X-Auth-Token|Proxy-Authorization)\s*:\s*)([^\s'"`,;)}\]]{6,})/gi, group: 2 },
  // Cookies / session headers
  { kind: 'COOKIE', re: /(\b(?:Set-Cookie|Cookie)\s*:\s*)([^\r\n]+)/gi, group: 2 },
  // Credentialed URLs (https://user:pass@host/...)
  { kind: 'REPO_URL', re: /\bhttps?:\/\/[^\s/@:'"]+:[^\s/@'"]+@[^\s'"`<>)}\]]+/gi },
  // Private git SSH URLs (git@host:org/repo.git)
  { kind: 'REPO_URL', re: /\b(?:ssh:\/\/)?git@[A-Za-z0-9._-]+(?::\d+)?[:/][A-Za-z0-9._/-]+/g },
  // Email addresses
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g },
  // Private IPv4 addresses (RFC1918 + Tailscale CGNAT 100.64.0.0/10)
  { kind: 'PRIVATE_IP', re: /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/g },
  // Tailnet / internal hostnames
  { kind: 'HOST', re: /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:ts\.net|internal|corp|lan|localdomain|home\.arpa)\b/gi },
  // Structured env / assignment secrets: KEY=value or "key": "value"
  { kind: 'ENV', re: /((?:export\s+)?\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|COOKIE|SESSION_ID)\b\s*=\s*)(['"]?)([^\s'"`#;,)}\]]{6,})\2/g, group: 3 },
  { kind: 'PASSWORD', re: /(\b(?:password|passwd|pwd|api_key|apiKey|access_token|accessToken|refresh_token|secret_key|secretKey|client_secret|private_key|auth_token|session_token)\b\s*[:=]\s*['"]?)([^\s'"`,;)}\]]{6,})/gi, group: 2 },
];

// High-confidence patterns used in post-mask leak verification (must NEVER appear after masking)
const LEAK_CHECK_PATTERNS = [
  ['private_key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{16,}\b/],
  ['openai_key', /\bsk-(?:proj-|or-v1-|live-)?[A-Za-z0-9_-]{24,}\b/],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['xai_key', /\bxai-[A-Za-z0-9]{24,}\b/],
  ['google_key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['aws_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['email', /\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/],
];

const PLACEHOLDER_RE = /^<SECRET_[A-Z_]+_\d+>$/;
const HEX_SHA_RE = /^[0-9a-f]{40}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function shannonEntropy(str) {
  if (!str || !str.length) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let ent = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    ent -= p * Math.log2(p);
  }
  return ent;
}

function looksLikeHighEntropySecret(tok) {
  if (!tok || tok.length < 28 || tok.length > 256) return false;
  if (PLACEHOLDER_RE.test(tok) || HEX_SHA_RE.test(tok) || UUID_RE.test(tok)) return false;
  if (/^(?:https?:|\/|[A-Za-z]:\\|traj_|call_|toolu_|item_|fc_)/.test(tok)) return false;
  if (/[\\/\s]/.test(tok)) return false;
  let classes = 0;
  if (/[a-z]/.test(tok)) classes++;
  if (/[A-Z]/.test(tok)) classes++;
  if (/[0-9]/.test(tok)) classes++;
  if (/[-_+=/.]/.test(tok)) classes++;
  if (classes < 3) return false;
  return shannonEntropy(tok) >= 4.4;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function randomSlug(prefix, usedSet) {
  for (let i = 0; i < 64; i++) {
    const hex = crypto.randomBytes(3).toString('hex');
    const candidate = `${prefix}_${hex}`;
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
  }
  const fallback = `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  usedSet.add(fallback);
  return fallback;
}

// ── TrajectoryMasker ────────────────────────────────────────────────────
// Ephemeral per-trajectory masker. Holds in-memory maps for deterministic replacement
// within a single trajectory; NEVER writes mapping tables to disk.
export class TrajectoryMasker {
  constructor(opts = {}) {
    this.mode = PATH_MASK_MODES.includes(opts.mode) ? opts.mode : 'randomized';
    this.pathsOnly = !!opts.pathsOnly; // Used for safe in-memory legacy path cleanup without hiding secrets
    this.dataDirs = Array.isArray(opts.dataDirs) ? opts.dataDirs.filter(Boolean) : [];
    this.knownSecrets = Array.isArray(opts.knownSecrets)
      ? opts.knownSecrets.filter((s) => typeof s === 'string' && s.length >= 6)
      : [];
    this.personNames = Array.isArray(opts.personNames)
      ? opts.personNames.filter((s) => typeof s === 'string' && s.trim().length >= 3)
      : [];
    this.hostnames = Array.isArray(opts.hostnames)
      ? opts.hostnames.filter((s) => typeof s === 'string' && s.trim().length >= 3 && !/^(localhost|127\.0\.0\.1)$/i.test(s.trim()))
      : [];

    // Ephemeral in-memory collision-free alias state (NEVER persisted)
    this._usedAliases = new Set();
    this._userMap = new Map();
    this._repoMap = new Map();
    this._distroMap = new Map();
    this._rootMap = new Map();
    this._worktreeMap = new Map();
    this._tempMap = new Map();
    this._secretMap = new Map();
    this._secretCounters = new Map();
    this._pathCache = new Map();

    // Capture context roots (when opts.noHostContext is true, do not read host OS env)
    const noHost = !!opts.noHostContext;
    const rawHome = opts.homeDir !== undefined ? opts.homeDir : (noHost ? '' : os.homedir());
    const rawTmp = opts.tempDir !== undefined ? opts.tempDir : (noHost ? '' : os.tmpdir());
    const rawUser = opts.username !== undefined ? opts.username : (noHost ? '' : (() => {
      try {
        return os.userInfo().username;
      } catch {
        return path.basename(rawHome || '');
      }
    })());

    this.context = {
      homeDir: rawHome ? String(rawHome) : '',
      tempDir: rawTmp ? String(rawTmp) : '',
      username: rawUser ? String(rawUser) : '',
      workspace: opts.workspace ? String(opts.workspace) : '',
      worktree: opts.worktree ? String(opts.worktree) : '',
      scratch: opts.scratch ? String(opts.scratch) : '',
      hostname: opts.hostname !== undefined ? String(opts.hostname) : (noHost ? '' : os.hostname()),
      extraRoots: Array.isArray(opts.extraRoots) ? opts.extraRoots.filter(Boolean).map(String) : [],
    };

    if (!this.pathsOnly && this.context.hostname && !/^(localhost|127\.0\.0\.1)$/i.test(this.context.hostname) && !this.hostnames.includes(this.context.hostname)) {
      this.hostnames.push(this.context.hostname);
    }

    // Pre-register known roots ordered longest-first so nested paths match most specific root first
    this._knownRoots = [];
    this._registerKnownRoot('worktree', this.context.worktree);
    this._registerKnownRoot('scratch', this.context.scratch);
    this._registerKnownRoot('workspace', this.context.workspace);
    this._registerKnownRoot('temp', this.context.tempDir);
    this._registerKnownRoot('home', this.context.homeDir);
    for (const d of this.dataDirs) this._registerKnownRoot('data', d);
    for (const r of this.context.extraRoots) this._registerKnownRoot('extra', r);
    this._knownRoots.sort((a, b) => b.norm.length - a.norm.length);

    if (this.context.username) this._aliasUser(this.context.username);
  }

  _registerKnownRoot(kind, rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return;
    const norm = normalizeForMatch(rawPath);
    if (!norm || norm === '/') return;
    if (this._knownRoots.some((r) => r.norm.toLowerCase() === norm.toLowerCase())) return;
    const winCanon = toWindowsDriveCanonical(norm);
    const repoName = splitSegments(norm).pop() || kind;
    this._knownRoots.push({
      kind,
      raw: rawPath,
      norm,
      winCanon,
      caseInsensitive: !!winCanon,
      repoName,
    });
    if (kind === 'workspace') this._aliasRepo(repoName);
    if (kind === 'worktree') this._aliasWorktree(norm);
    if (kind === 'temp' || kind === 'scratch') this._aliasTemp(norm);
  }

  _aliasUser(raw) {
    const s = String(raw || '');
    if (!s) return 'user';
    if (MASKED_USER_RE.test(s)) return s; // Idempotent
    const key = s.toLowerCase();
    if (!this._userMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('user', this._usedAliases) : 'user';
      this._userMap.set(key, val);
    }
    return this._userMap.get(key);
  }

  _aliasRepo(raw) {
    const s = String(raw || '');
    if (!s) return 'project';
    if (MASKED_REPO_RE.test(s)) return s; // Idempotent
    const key = s.toLowerCase();
    if (!this._repoMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('proj', this._usedAliases) : 'project';
      this._repoMap.set(key, val);
    }
    return this._repoMap.get(key);
  }

  _aliasDistro(raw) {
    const s = String(raw || '');
    if (!s) return 'distro';
    if (MASKED_DISTRO_RE.test(s)) return s; // Idempotent
    const key = s.toLowerCase();
    if (!this._distroMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('wsl', this._usedAliases) : 'distro';
      this._distroMap.set(key, val);
    }
    return this._distroMap.get(key);
  }

  _aliasWorktree(norm, rawSeg = '') {
    if (rawSeg && MASKED_WT_RE.test(rawSeg)) return rawSeg; // Idempotent
    const key = String(norm || rawSeg).toLowerCase();
    if (!this._worktreeMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('wt', this._usedAliases) : 'wt1';
      this._worktreeMap.set(key, val);
    }
    return this._worktreeMap.get(key);
  }

  _aliasTemp(norm, rawSeg = '') {
    if (rawSeg && MASKED_TMP_RE.test(rawSeg)) return rawSeg; // Idempotent
    const key = String(norm || rawSeg).toLowerCase();
    if (!this._tempMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('tmp', this._usedAliases) : 'tmp';
      this._tempMap.set(key, val);
    }
    return this._tempMap.get(key);
  }

  _aliasGenericRoot(norm, rawSeg = '') {
    if (rawSeg && MASKED_DIR_RE.test(rawSeg)) return rawSeg; // Idempotent
    const key = String(norm || rawSeg).toLowerCase();
    if (!this._rootMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('dir', this._usedAliases) : `root_${this._rootMap.size + 1}`;
      this._rootMap.set(key, val);
    }
    return this._rootMap.get(key);
  }

  _placeholder(kind, rawValue) {
    const key = `${kind}\0${rawValue}`;
    if (this._secretMap.has(key)) return this._secretMap.get(key);
    const next = (this._secretCounters.get(kind) || 0) + 1;
    this._secretCounters.set(kind, next);
    const token = `<SECRET_${kind}_${next}>`;
    this._secretMap.set(key, token);
    return token;
  }

  // Format normalized path segments back into the original path's exact OS style
  _formatStyle(parts, style) {
    const clean = parts.filter((s) => s !== '' && s != null);
    let body;
    if (style.kind === 'win') {
      const sep = style.sep; // '\\', '\\\\', or '/'
      const winPrefix = style.verbatimPrefix || '';
      body = `${winPrefix}${style.drive}:${sep}${clean.join(sep)}`;
    } else if (style.kind === 'wsl_unc') {
      const sep = style.sep; // '\\', '\\\\', or '/'
      const prefix = style.prefix; // '\\wsl.localhost', '\\\\wsl.localhost', '//wsl.localhost', etc.
      body = `${prefix}${sep}${style.distro}${clean.length ? `${sep}${clean.join(sep)}` : ''}`;
    } else if (style.kind === 'wsl_mnt') {
      body = `/mnt/${style.drive.toLowerCase()}${clean.length ? `/${clean.join('/')}` : ''}`;
    } else if (style.kind === 'cygwin_drive') {
      body = `/cygdrive/${style.drive.toLowerCase()}${clean.length ? `/${clean.join('/')}` : ''}`;
    } else if (style.kind === 'msys_drive') {
      body = `/${style.drive.toLowerCase()}${clean.length ? `/${clean.join('/')}` : ''}`;
    } else if (style.kind === 'relative') {
      const sep = style.sep || '/';
      if (!clean.length) body = '.';
      else body = clean[0] === '~' || clean[0].startsWith('.') ? clean.join(sep) : `.${sep}${clean.join(sep)}`;
    } else {
      body = `/${clean.join('/')}`;
    }

    if (style.uriPrefix) {
      if (style.kind === 'wsl_unc') {
        // file://wsl.localhost/distro/... (strip leading //)
        return `${style.uriPrefix}${body.replace(/^\/+/, '')}`;
      }
      if (style.kind === 'win') {
        return `${style.uriPrefix}/${body}`;
      }
      return `${style.uriPrefix}${body}`;
    }
    return body;
  }

  _detectStyle(raw) {
    let s = raw;
    let uriPrefix = '';

    // 1. file:// or file:/ URI prefix
    const fileUri = s.match(/^(file:\/{1,2})(.*)$/i);
    if (fileUri) {
      uriPrefix = fileUri[1];
      s = fileUri[2];
      // file:///C:/... -> strip single leading slash before drive letter
      if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
      // file://wsl.localhost/... or file:/wsl.localhost/... -> normalize for wsl_unc parsing
      else if (/^wsl(?:\.localhost|\$)\//i.test(s)) s = `//${s}`;
    }

    // 2. WSL UNC (backslash or 0-2 forward slashes, with optional \\?\UNC\ or //?/UNC/ prefix)
    const wslBack = s.match(/^(\\{2,4}(?:\?\\{1,2}UNC\\{1,2})?wsl(?:\.localhost|\$))(\\{1,2})([^\\]+)(.*)$/i);
    if (wslBack) {
      return { kind: 'wsl_unc', prefix: wslBack[1], sep: wslBack[2], rawDistro: wslBack[3], uriPrefix };
    }
    const wslFwd = s.match(/^((?:\/\/\?\/UNC\/)?\/{0,2}wsl(?:\.localhost|\$))(\/)([^/]+)(.*)$/i);
    if (wslFwd) {
      return { kind: 'wsl_unc', prefix: wslFwd[1], sep: wslFwd[2], rawDistro: wslFwd[3], uriPrefix };
    }

    // 3. Windows verbatim \\?\C:\...
    const verb = s.match(/^(\\{2,4}\?\\{1,2})([A-Za-z]):(\\{1,2}|\/)/);
    if (verb) {
      return { kind: 'win', drive: verb[2].toUpperCase(), sep: verb[3], verbatimPrefix: verb[1], uriPrefix };
    }

    // 4. Standard Windows drive C:\... or C:/...
    const win = s.match(/^([A-Za-z]):(\\{1,2}|\/)/);
    if (win) {
      return { kind: 'win', drive: win[1].toUpperCase(), sep: win[2], verbatimPrefix: '', uriPrefix };
    }

    // 5. WSL /mnt/<drive>/...
    const mnt = s.match(/^\/mnt\/([a-z])(?:\/|$)/i);
    if (mnt) {
      return { kind: 'wsl_mnt', drive: mnt[1].toLowerCase(), sep: '/', uriPrefix };
    }

    // 6. Cygwin /cygdrive/<drive>/...
    const cyg = s.match(/^\/cygdrive\/([a-z])(?:\/|$)/i);
    if (cyg) {
      return { kind: 'cygwin_drive', drive: cyg[1].toLowerCase(), sep: '/', uriPrefix };
    }

    // 7. MSYS2 / Git Bash / crunch-sh /<drive>/...
    const msys = s.match(/^\/([a-z])\/.+$/i);
    if (msys) {
      return { kind: 'msys_drive', drive: msys[1].toLowerCase(), sep: '/', uriPrefix };
    }

    return { kind: 'posix', sep: '/', uriPrefix };
  }

  // Transform a single matched absolute path according to mode & OS style
  maskPath(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return rawPath;
    if (this._pathCache.has(rawPath)) return this._pathCache.get(rawPath);

    const style = this._detectStyle(rawPath);
    const unescaped = style.sep === '\\\\' ? rawPath.replace(/\\\\/g, '\\') : rawPath;
    const norm = normalizeForMatch(unescaped);
    if (!norm || norm === '/') return rawPath;
    const normWinCanon = toWindowsDriveCanonical(norm);

    let masked;

    // 1. Check known context roots (worktree, scratch, workspace, temp, home, data, extra)
    let matchedRoot = null;
    let matchedRel = '';
    for (const r of this._knownRoots) {
      if (isPrefixMatch(norm, r.norm, r.caseInsensitive)) {
        matchedRoot = r;
        matchedRel = relativeSuffix(norm, r.norm);
        break;
      }
      // Cross-style drive match: Windows C:\... matched from /mnt/c/..., /cygdrive/c/..., /c/..., \\?\C:\..., file:///C:/...
      if (r.winCanon && normWinCanon && isPrefixMatch(normWinCanon, r.winCanon, true)) {
        matchedRoot = r;
        matchedRel = relativeSuffix(normWinCanon, r.winCanon);
        break;
      }
    }

    const userAlias = this._aliasUser(this.context.username || 'user');
    const isDriveStyle = ['win', 'wsl_mnt', 'cygwin_drive', 'msys_drive'].includes(style.kind);

    if (matchedRoot) {
      const relParts = matchedRel ? matchedRel.split('/').filter(Boolean) : [];
      if (this.mode === 'relative' && !style.uriPrefix) {
        const sep = style.kind === 'win' ? style.sep : '/';
        if (matchedRoot.kind === 'workspace') {
          masked = relParts.length ? `.${sep}${relParts.join(sep)}` : '.';
        } else if (matchedRoot.kind === 'worktree') {
          masked = relParts.length ? `.${sep}worktree${sep}${relParts.join(sep)}` : `.${sep}worktree`;
        } else if (matchedRoot.kind === 'temp' || matchedRoot.kind === 'scratch') {
          masked = relParts.length ? `.${sep}tmp${sep}${relParts.join(sep)}` : `.${sep}tmp`;
        } else if (matchedRoot.kind === 'home') {
          masked = relParts.length ? `~${sep}${relParts.join(sep)}` : '~';
        } else if (matchedRoot.kind === 'data') {
          masked = relParts.length ? `.${sep}appdata${sep}${relParts.join(sep)}` : `.${sep}appdata`;
        } else {
          const alias = this._aliasGenericRoot(matchedRoot.norm);
          masked = relParts.length ? `.${sep}${alias}${sep}${relParts.join(sep)}` : `.${sep}${alias}`;
        }
      } else {
        const repoAlias = this._aliasRepo(matchedRoot.repoName);
        const wtAlias = this._aliasWorktree(matchedRoot.norm);
        const tmpAlias = this._aliasTemp(matchedRoot.norm);
        if (isDriveStyle) {
          let baseParts;
          if (matchedRoot.kind === 'workspace') baseParts = ['Users', userAlias, 'workspaces', repoAlias];
          else if (matchedRoot.kind === 'worktree') baseParts = ['Users', userAlias, 'worktrees', wtAlias];
          else if (matchedRoot.kind === 'temp' || matchedRoot.kind === 'scratch') baseParts = ['Users', userAlias, 'AppData', 'Local', 'Temp', tmpAlias];
          else if (matchedRoot.kind === 'data') baseParts = ['Users', userAlias, '.app-data'];
          else if (matchedRoot.kind === 'home') baseParts = ['Users', userAlias];
          else baseParts = ['Users', userAlias, 'workspaces', this._aliasGenericRoot(matchedRoot.norm)];
          masked = this._formatStyle([...baseParts, ...relParts], style);
        } else if (style.kind === 'wsl_unc') {
          const distro = this._aliasDistro(style.rawDistro);
          let baseParts;
          if (matchedRoot.kind === 'workspace') baseParts = ['home', userAlias, 'workspaces', repoAlias];
          else if (matchedRoot.kind === 'worktree') baseParts = ['home', userAlias, 'worktrees', wtAlias];
          else if (matchedRoot.kind === 'temp' || matchedRoot.kind === 'scratch') baseParts = ['tmp', tmpAlias];
          else if (matchedRoot.kind === 'data') baseParts = ['home', userAlias, '.app-data'];
          else if (matchedRoot.kind === 'home') baseParts = ['home', userAlias];
          else baseParts = ['home', userAlias, 'workspaces', this._aliasGenericRoot(matchedRoot.norm)];
          masked = this._formatStyle([...baseParts, ...relParts], { ...style, distro });
        } else {
          let baseParts;
          const homeHead = norm.startsWith('/Users/') || norm.startsWith('/private/Users/') ? 'Users' : 'home';
          if (matchedRoot.kind === 'workspace') baseParts = [homeHead, userAlias, 'workspaces', repoAlias];
          else if (matchedRoot.kind === 'worktree') baseParts = [homeHead, userAlias, 'worktrees', wtAlias];
          else if (matchedRoot.kind === 'temp' || matchedRoot.kind === 'scratch') baseParts = ['tmp', tmpAlias];
          else if (matchedRoot.kind === 'data') baseParts = [homeHead, userAlias, '.app-data'];
          else if (matchedRoot.kind === 'home') baseParts = [homeHead, userAlias];
          else baseParts = [homeHead, userAlias, 'workspaces', this._aliasGenericRoot(matchedRoot.norm)];
          masked = this._formatStyle([...baseParts, ...relParts], style);
        }
      }
    } else {
      // 2. General absolute path not inside registered context roots
      masked = this._maskGenericPath(unescaped, norm, style);
    }

    this._pathCache.set(rawPath, masked);
    return masked;
  }

  _maskGenericPath(raw, norm, style) {
    // Strip file:// or file:/ URI wrapper before extracting segments
    let body = raw;
    const fileUri = style.uriPrefix && body.match(/^file:\/{1,2}(.*)$/i);
    if (fileUri) {
      body = fileUri[1];
      if (/^\/[A-Za-z]:\//.test(body)) body = body.slice(1);
      else if (/^wsl(?:\.localhost|\$)\//i.test(body)) body = `//${body}`;
    }

    if (style.kind === 'wsl_unc') {
      const m = body.match(/^(?:\\{2,4}(?:\?\\{1,2}UNC\\{1,2})?|(?:\/\/\?\/UNC\/)?\/{0,2})wsl(?:\.localhost|\$)(?:\\+|\/+)([^\\/]+)(?:[\\/](.*))?$/i);
      const rawDistro = m ? m[1] : 'Linux';
      const distro = this._aliasDistro(rawDistro);
      const segs = splitSegments(m && m[2] ? m[2] : '');
      const maskedSegs = this._maskPosixSegments(segs);
      if (this.mode === 'relative' && !style.uriPrefix) {
        return maskedSegs.length ? `./${maskedSegs.join('/')}` : '.';
      }
      return this._formatStyle(maskedSegs, { ...style, distro });
    }

    if (['win', 'wsl_mnt', 'cygwin_drive', 'msys_drive'].includes(style.kind)) {
      let afterDrive = body;
      if (style.kind === 'win') {
        afterDrive = body.replace(/^\\{2,4}\?\\{1,2}/, '').slice(2);
      } else if (style.kind === 'wsl_mnt') {
        afterDrive = body.replace(/^\/mnt\/[a-z]/i, '');
      } else if (style.kind === 'cygwin_drive') {
        afterDrive = body.replace(/^\/cygdrive\/[a-z]/i, '');
      } else {
        afterDrive = body.replace(/^\/[a-z]/i, '');
      }
      const segs = splitSegments(afterDrive);
      if (!segs.length) return raw;

      const firstLower = segs[0].toLowerCase();
      if (firstLower === 'users' && segs.length >= 2) {
        const u = this._aliasUser(segs[1]);
        const rest = segs.slice(2);
        if (rest.length >= 3 && rest[0].toLowerCase() === 'appdata' && rest[2].toLowerCase() === 'temp') {
          const afterTmp = rest.slice(3);
          const alreadyMaskedTmp = afterTmp.length > 0 && MASKED_TMP_RE.test(afterTmp[0]);
          if (this.mode === 'relative' && !style.uriPrefix) {
            const sep = style.kind === 'win' ? style.sep : '/';
            const relAfter = alreadyMaskedTmp ? afterTmp.slice(1) : afterTmp;
            return relAfter.length ? `.${sep}tmp${sep}${relAfter.join(sep)}` : `.${sep}tmp`;
          }
          if (alreadyMaskedTmp) {
            return this._formatStyle(['Users', u, 'AppData', 'Local', 'Temp', ...afterTmp], style);
          }
          const tmpBase = `${segs[0]}/${segs[1]}/AppData/Local/Temp`;
          const tmpAlias = this._aliasTemp(tmpBase);
          return this._formatStyle(['Users', u, 'AppData', 'Local', 'Temp', tmpAlias, ...afterTmp], style);
        }
        if (this.mode === 'relative' && !style.uriPrefix) {
          const sep = style.kind === 'win' ? style.sep : '/';
          return rest.length ? `~${sep}${rest.join(sep)}` : '~';
        }
        const maskedRest = this._maskUserSubpath(rest);
        return this._formatStyle(['Users', u, ...maskedRest], style);
      }
      if (firstLower === 'windows' || firstLower === 'program files' || firstLower === 'program files (x86)') {
        return raw; // System binary paths do not expose personal info
      }
      const rootAlias = this._aliasGenericRoot(`${style.drive}:/${segs[0]}`, segs[0]);
      const rest = segs.slice(1);
      if (this.mode === 'relative' && !style.uriPrefix) {
        const sep = style.kind === 'win' ? style.sep : '/';
        return rest.length ? `.${sep}${rootAlias}${sep}${rest.join(sep)}` : `.${sep}${rootAlias}`;
      }
      return this._formatStyle([rootAlias, ...rest], style);
    }

    // POSIX path (/home/..., /Users/..., /private/Users/..., /var/folders/..., /private/var/folders/..., /tmp/..., /opt/...)
    const segs = splitSegments(norm);
    if (!segs.length) return raw;
    const maskedSegs = this._maskPosixSegments(segs);
    if (this.mode === 'relative' && !style.uriPrefix) {
      if (segs[0] === 'home' || segs[0] === 'Users') {
        const rest = segs.slice(2);
        return rest.length ? `~/${rest.join('/')}` : '~';
      }
      if (segs[0] === 'private' && segs[1] === 'Users') {
        const rest = segs.slice(3);
        return rest.length ? `~/${rest.join('/')}` : '~';
      }
      if (segs[0] === 'tmp' || (segs[0] === 'var' && segs[1] === 'tmp')) {
        const rest = segs[0] === 'tmp' ? segs.slice(1) : segs.slice(2);
        return rest.length ? `./tmp/${rest.join('/')}` : './tmp';
      }
      if ((segs[0] === 'var' && segs[1] === 'folders') || (segs[0] === 'private' && segs[1] === 'var' && segs[2] === 'folders')) {
        const drop = segs[0] === 'private' ? 5 : 4;
        const rest = segs.slice(drop);
        return rest.length ? `./tmp/${rest.join('/')}` : './tmp';
      }
      return `./${maskedSegs.join('/')}`;
    }
    return this._formatStyle(maskedSegs, style);
  }

  _maskPosixSegments(segs) {
    if (!segs.length) return segs;
    const head = segs[0];
    if ((head === 'home' || head === 'Users') && segs.length >= 2) {
      const u = this._aliasUser(segs[1]);
      const rest = this._maskUserSubpath(segs.slice(2));
      return [head, u, ...rest];
    }
    if (head === 'private' && segs[1] === 'Users' && segs.length >= 3) {
      const u = this._aliasUser(segs[2]);
      const rest = this._maskUserSubpath(segs.slice(3));
      return ['private', 'Users', u, ...rest];
    }
    if (head === 'tmp' && segs.length >= 2) {
      const tmpAlias = this._aliasTemp(`/tmp/${segs[1]}`, segs[1]);
      return ['tmp', tmpAlias, ...segs.slice(2)];
    }
    if (head === 'var' && segs[1] === 'tmp' && segs.length >= 3) {
      const tmpAlias = this._aliasTemp(`/var/tmp/${segs[2]}`, segs[2]);
      return ['var', 'tmp', tmpAlias, ...segs.slice(3)];
    }
    if (head === 'var' && segs[1] === 'folders' && segs.length >= 3) {
      if (MASKED_TMP_RE.test(segs[2])) return segs; // Already masked (idempotent)
      const key = `/var/folders/${segs.slice(2, 4).join('/')}`;
      const tmpAlias = this._aliasTemp(key);
      return ['var', 'folders', tmpAlias, ...segs.slice(4)];
    }
    if (head === 'private' && segs[1] === 'var' && segs[2] === 'folders' && segs.length >= 4) {
      if (MASKED_TMP_RE.test(segs[3])) return segs; // Already masked (idempotent)
      const key = `/private/var/folders/${segs.slice(3, 5).join('/')}`;
      const tmpAlias = this._aliasTemp(key);
      return ['private', 'var', 'folders', tmpAlias, ...segs.slice(5)];
    }
    if ((head === 'opt' || head === 'srv' || head === 'workspace' || head === 'workspaces') && segs.length >= 2) {
      const repoAlias = this._aliasRepo(segs[1]);
      return [head, repoAlias, ...segs.slice(2)];
    }
    return segs;
  }

  _maskUserSubpath(rest) {
    if (!rest.length) return rest;
    const first = rest[0];
    const firstLower = first.toLowerCase();
    if (['documents', 'desktop', 'projects', 'workspaces', 'repos', 'src', 'code', 'work', 'dev'].includes(firstLower)) {
      if (rest.length >= 2) {
        return [first, this._aliasRepo(rest[1]), ...rest.slice(2)];
      }
      return rest;
    }
    if (firstLower === 'worktrees' && rest.length >= 2) {
      return ['worktrees', this._aliasWorktree(`wt/${rest[1]}`, rest[1]), ...rest.slice(2)];
    }
    if (!first.startsWith('.')) {
      return [this._aliasRepo(first), ...rest.slice(1)];
    }
    return rest;
  }

  // Mask all secrets (unless pathsOnly) and paths in a single string
  maskText(input) {
    if (typeof input !== 'string' || !input) return input;
    let out = input;

    if (!this.pathsOnly) {
      // 1. Replace exact known runtime secrets first (longest first)
      if (this.knownSecrets.length) {
        const sorted = [...this.knownSecrets].sort((a, b) => b.length - a.length);
        for (const sec of sorted) {
          if (out.includes(sec)) {
            const ph = this._placeholder('API_KEY', sec);
            out = out.split(sec).join(ph);
          }
        }
      }

      // 2. Apply regex-based secret rules
      for (const rule of SECRET_RULES) {
        rule.re.lastIndex = 0;
        if (rule.group) {
          out = out.replace(rule.re, (...args) => {
            const full = args[0];
            const prefix = args[1];
            const val = args[rule.group];
            if (!val || PLACEHOLDER_RE.test(val)) return full;
            const ph = this._placeholder(rule.kind, val);
            if (rule.group === 3) {
              const quote = args[2] || '';
              return `${prefix}${quote}${ph}${quote}`;
            }
            return `${prefix}${ph}`;
          });
        } else {
          out = out.replace(rule.re, (match) => {
            if (PLACEHOLDER_RE.test(match)) return match;
            return this._placeholder(rule.kind, match);
          });
        }
      }

      // 3. Mask known personal names & machine hostnames
      for (const name of this.personNames) {
        const re = new RegExp(`\\b${escapeRegex(name)}\\b`, 'gi');
        out = out.replace(re, (m) => this._placeholder('PERSON', m.toLowerCase()));
      }
      for (const host of this.hostnames) {
        const re = new RegExp(`\\b${escapeRegex(host)}\\b`, 'gi');
        out = out.replace(re, (m) => this._placeholder('HOST', m.toLowerCase()));
      }
    }

    // 4. Mask paths across all OS styles (specific wrappers first, then general patterns)
    const replacePathMatch = (m) => {
      const cleaned = cleanTrailingPunct(m);
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    };
    // Skip matches immediately preceded by file:// or file:/// (already handled by step 4a)
    const replaceNonUriPathMatch = (m, ...args) => {
      const str = args[args.length - 1];
      const offset = args[args.length - 2];
      if (typeof offset === 'number' && typeof str === 'string' && offset >= 5) {
        const before = str.slice(Math.max(0, offset - 8), offset);
        if (/file:\/{0,3}$/i.test(before)) return m;
      }
      return replacePathMatch(m);
    };

    // 4a. file:// URI paths first (prevents inner drive/POSIX regex from breaking the URI prefix)
    out = out.replace(FILE_URI_RE, replacePathMatch);

    // 4b. Explicit known context roots (handles spaces / special chars + cross-style Windows equivalents)
    for (const r of this._knownRoots) {
      const variants = new Set([r.raw]);
      if (r.raw.includes('\\')) {
        variants.add(r.raw.replace(/\\/g, '/'));
        variants.add(r.raw.replace(/\\/g, '\\\\'));
      }
      if (r.winCanon) {
        const drive = r.winCanon[0];
        const rest = r.winCanon.slice(3);
        if (rest) {
          variants.add(`/${drive}/${rest}`);
          variants.add(`/mnt/${drive}/${rest}`);
          variants.add(`/cygdrive/${drive}/${rest}`);
        }
      }
      for (const v of variants) {
        if (v.length >= 4 && (r.caseInsensitive ? out.toLowerCase().includes(v.toLowerCase()) : out.includes(v))) {
          const escaped = escapeRegex(v);
          const sepClass = v.includes('\\\\') ? '\\\\' : v.includes('\\') ? '\\\\' : '/';
          const re = new RegExp(`${escaped}(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\:]*(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\:]*)*)?`, r.caseInsensitive ? 'gi' : 'g');
          out = out.replace(re, replaceNonUriPathMatch);
        }
      }
    }

    // 4c. WSL UNC (\\wsl.localhost\..., \\wsl$\..., //wsl.localhost/...)
    out = out.replace(WSL_UNC_RE, replaceNonUriPathMatch);

    // 4d. Windows verbatim \\?\C:\... before plain Windows C:\...
    out = out.replace(WIN_VERBATIM_RE, replaceNonUriPathMatch);

    // 4e. Standard Windows drive paths C:\..., C:/..., VAR=C:\...
    out = out.replace(WIN_ABS_RE, replaceNonUriPathMatch);

    // 4f. WSL /mnt/<drive>/... and Cygwin /cygdrive/<drive>/...
    out = out.replace(WSL_MNT_RE, replaceNonUriPathMatch);
    out = out.replace(CYGWIN_DRIVE_RE, replaceNonUriPathMatch);

    // 4g. MSYS2 / Git Bash / crunch-sh drive paths (/c/Users/..., /d/work/..., S=/c/Users/...)
    out = out.replace(MSYS_USER_RE, replaceNonUriPathMatch);
    out = out.replace(MSYS_DRIVE_RE, replaceNonUriPathMatch);

    // 4h. macOS / Linux POSIX paths (/Users/..., /private/Users/..., /var/folders/..., /home/..., /tmp/...)
    out = out.replace(POSIX_HOME_RE, replaceNonUriPathMatch);

    if (!this.pathsOnly) {
      // 5. High-entropy token heuristic (catches unknown vendor tokens/secrets)
      out = out.replace(/\b[A-Za-z0-9_+/=-]{28,128}\b/g, (tok) => {
        if (!looksLikeHighEntropySecret(tok)) return tok;
        return this._placeholder('HIGH_ENTROPY', tok);
      });
    }

    return out;
  }

  // Recursively mask any JSON-serializable value (objects, arrays, strings).
  // Fail-closed at MAX_MASK_DEPTH: never returns raw objects/arrays or unmasked strings past the limit.
  maskValue(value, keyHint = '', depth = 0) {
    if (value == null) return value;
    if (depth > MAX_MASK_DEPTH) {
      if (typeof value === 'number' || typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        if (!this.pathsOnly && keyHint && SECRET_FIELD_KEY_RE.test(keyHint) && value.trim().length >= 4 && !PLACEHOLDER_RE.test(value.trim())) {
          return this._placeholder('ENV', value.trim());
        }
        return this.maskText(value);
      }
      return REDACTED_MAX_DEPTH;
    }
    if (typeof value === 'string') {
      if (!this.pathsOnly) {
        const isSchemaId = depth <= 2 && SCHEMA_ID_KEYS.has(keyHint);
        if (keyHint && !isSchemaId && SECRET_FIELD_KEY_RE.test(keyHint) && value.trim().length >= 4 && !PLACEHOLDER_RE.test(value.trim())) {
          return this._placeholder('ENV', value.trim());
        }
      }
      const trimmed = value.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          const parsed = JSON.parse(value);
          return JSON.stringify(this.maskValue(parsed, '', depth + 1));
        } catch {
          /* not valid JSON; mask as plain text */
        }
      }
      return this.maskText(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.maskValue(item, '', depth + 1));
    }
    if (typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = this.maskValue(v, k, depth + 1);
      }
      return out;
    }
    return value;
  }

  // Post-mask leak validation (fail-closed): returns { ok: boolean, leaks: string[] }
  validateMasked(maskedObj) {
    let serialized;
    try {
      serialized = typeof maskedObj === 'string' ? maskedObj : JSON.stringify(maskedObj);
    } catch (err) {
      return { ok: false, leaks: [`serialize_error:${err.message}`] };
    }
    const leaks = [];

    if (!this.pathsOnly) {
      for (const sec of this.knownSecrets) {
        if (serialized.includes(sec)) leaks.push('known_secret');
      }
      for (const [name, re] of LEAK_CHECK_PATTERNS) {
        if (re.test(serialized)) leaks.push(`pattern:${name}`);
      }
    }

    const rawPathsToForbid = [this.context.homeDir, this.context.workspace, this.context.worktree]
      .filter((p) => typeof p === 'string' && p.length >= 5);
    const lowerSer = serialized.toLowerCase();
    for (const rawP of rawPathsToForbid) {
      const norm = normalizeForMatch(rawP);
      const winCanon = toWindowsDriveCanonical(norm);
      const variants = [rawP, rawP.replace(/\\/g, '/'), rawP.replace(/\\/g, '\\\\')];
      if (winCanon) {
        const d = winCanon[0];
        const rest = winCanon.slice(3);
        if (rest) variants.push(`/${d}/${rest}`, `/mnt/${d}/${rest}`, `/cygdrive/${d}/${rest}`);
      }
      for (const v of variants) {
        if (v.length >= 5 && lowerSer.includes(v.toLowerCase())) {
          leaks.push('raw_path');
          break;
        }
      }
    }

    return { ok: leaks.length === 0, leaks: [...new Set(leaks)] };
  }

  // Mask an entire trajectory object and verify zero leaks (fail-closed)
  maskTrajectory(trajectory) {
    try {
      const masked = this.maskValue(trajectory);
      const check = this.validateMasked(masked);
      if (!check.ok) {
        return { ok: false, reason: `leak_detected:${check.leaks.join(',')}`, leaks: check.leaks, masked: null };
      }
      return { ok: true, reason: null, leaks: [], masked };
    } catch (err) {
      return { ok: false, reason: `mask_error:${err && err.message ? err.message : String(err)}`, leaks: ['mask_error'], masked: null };
    }
  }
}

// Safe, idempotent in-memory path re-masking for previously saved traces (e.g. legacy /c/Users/...).
// Deliberately paths-only so leaked secrets on disk are NEVER silently papered over and remain caught by auditTrajectory().
export function remaskTrajectoryPaths(trajectory, { mode = 'randomized' } = {}) {
  if (!trajectory || typeof trajectory !== 'object') return trajectory;
  const masker = new TrajectoryMasker({
    mode,
    pathsOnly: true,
    noHostContext: true,
  });
  return masker.maskValue(trajectory);
}

// ── Pre-Export Fail-Closed Audit (Section 6) ────────────────────────────
// Scans a stored masked trajectory before export to warn or block on any
// residual credential or unmasked OS home / WSL / macOS / MSYS2 path patterns.
export const CRITICAL_AUDIT_KINDS = new Set([
  'invalid_json',
  'private_key',
  'anthropic_key',
  'openai_key',
  'github_token',
  'xai_key',
  'google_key',
  'aws_key',
  'slack_token',
  'jwt',
  'email',
  'raw_user_path',
]);

// Detect unmasked personal home / WSL / MSYS2 / Cygwin / macOS temp paths while allowing masked tokens (including with trailing ...)
// Username/distro segments must begin and end with alnum/_/- so literal ellipsis placeholders like `/Users/...` are never false-positived.
const UNMASKED_WIN_USER_RE = /[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)(?!user(?:_[0-9a-f]{6,12})?(?:\\|\/|\.{2,}|"|'|\s|:|;|,|\)|\}|\]|$))([A-Za-z0-9_-](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9_-])?)(?:\\{1,2}|\/|\.{2,}|"|'|\s|$)/gi;
const UNMASKED_DRIVE_USER_RE = /(?:\/cygdrive|\/mnt)?\/[a-z]\/Users\/(?!user(?:_[0-9a-f]{6,12})?(?:\/|\\|\.{2,}|"|'|\s|:|;|,|\)|\}|\]|$))([A-Za-z0-9_-](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9_-])?)(?:\/|\\|\.{2,}|"|'|\s|$)/gi;
const UNMASKED_POSIX_HOME_RE = /(?:\/private)?\/(?:home|Users)\/(?!user(?:_[0-9a-f]{6,12})?(?:\/|\\|\.{2,}|"|'|\s|:|;|,|\)|\}|\]|$))([A-Za-z0-9_-](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9_-])?)(?:\/|\\|\.{2,}|"|'|\s|$)/g;
const UNMASKED_WSL_UNC_RE = /(?:\\{2,4}(?:\?\\{1,2}UNC\\{1,2})?|(?<![A-Za-z0-9_.])\/{0,2})wsl(?:\.localhost|\$)(?:\\{1,2}|\/)(?!wsl_[0-9a-f]{6,12}(?:\\|\/|\.{2,}|"|'|\s|,|;|\)|\}|\]|$))(?!distro(?:\\|\/|\.{2,}|"|'|\s|,|;|\)|\}|\]|$))([A-Za-z0-9_-](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9_-])?)(?:\\{1,2}|\/|\.{2,}|"|'|\s|,|;|\)|\}|\]|$)/gi;
const UNMASKED_MACOS_VAR_FOLDERS_RE = /(?:\/private)?\/var\/folders\/(?!tmp(?:_[0-9a-f]{6,12})?(?:\/|\\|\.{2,}|"|'|\s|$))[A-Za-z0-9_-]{2}\/[A-Za-z0-9_=-]{8,}\//g;

export function auditTrajectory(trajectory) {
  const warnings = [];
  let text = '';
  try {
    text = JSON.stringify(trajectory);
  } catch {
    return {
      clean: false,
      hasCritical: true,
      criticalWarnings: [{ kind: 'invalid_json', severity: 'critical', detail: 'Trajectory cannot be serialized' }],
      warnings: [{ kind: 'invalid_json', severity: 'critical', detail: 'Trajectory cannot be serialized' }],
    };
  }

  for (const [name, re] of LEAK_CHECK_PATTERNS) {
    if (re.test(text)) {
      warnings.push({ kind: name, severity: 'critical', detail: `Matched credential pattern: ${name}` });
    }
  }

  // Check for unmasked OS home/WSL/MSYS2/Cygwin/macOS paths
  UNMASKED_WIN_USER_RE.lastIndex = 0;
  UNMASKED_DRIVE_USER_RE.lastIndex = 0;
  UNMASKED_POSIX_HOME_RE.lastIndex = 0;
  UNMASKED_WSL_UNC_RE.lastIndex = 0;
  UNMASKED_MACOS_VAR_FOLDERS_RE.lastIndex = 0;
  if (
    UNMASKED_WIN_USER_RE.test(text)
    || UNMASKED_DRIVE_USER_RE.test(text)
    || UNMASKED_POSIX_HOME_RE.test(text)
    || UNMASKED_WSL_UNC_RE.test(text)
    || UNMASKED_MACOS_VAR_FOLDERS_RE.test(text)
  ) {
    warnings.push({ kind: 'raw_user_path', severity: 'critical', detail: 'Detected unmasked OS home or WSL path' });
  }

  // Heuristic check for non-loopback IPv4 addresses
  const ipv4s = text.match(/\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
  const suspiciousIps = ipv4s.filter((ip) => ip.split('.').every((n) => Number(n) <= 255) && !/^(?:1|2)\.0\.0$/.test(ip));
  if (suspiciousIps.length > 0) {
    warnings.push({ kind: 'ip_address', severity: 'warning', detail: `Found ${suspiciousIps.length} IPv4-like address(es)` });
  }

  // Check for external URLs (excluding standard package registries & docs)
  const urls = text.match(/https?:\/\/[A-Za-z0-9.-]+/g) || [];
  const customHosts = urls.filter((u) => !/(?:localhost|127\.0\.0\.1|github\.com|npmjs\.org|pypi\.org|nodejs\.org|mozilla\.org|w3\.org|example\.com)/i.test(u));
  if (customHosts.length > 0) {
    warnings.push({ kind: 'external_url', severity: 'warning', detail: `Found ${customHosts.length} external URL reference(s)` });
  }

  // Check for suspicious high-entropy strings not already masked
  const tokens = text.match(/\b[A-Za-z0-9_+/=-]{32,128}\b/g) || [];
  const entHits = tokens.filter((tok) => looksLikeHighEntropySecret(tok));
  if (entHits.length > 0) {
    warnings.push({ kind: 'high_entropy', severity: 'warning', detail: `Found ${entHits.length} high-entropy token(s)` });
  }

  const criticalWarnings = warnings.filter((w) => w.severity === 'critical' || CRITICAL_AUDIT_KINDS.has(w.kind));
  return {
    clean: warnings.length === 0,
    hasCritical: criticalWarnings.length > 0,
    criticalWarnings,
    warnings,
  };
}
