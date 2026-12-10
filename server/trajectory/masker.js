// Masked Trajectory Logging — Path & Secret Masking Engine (Sections 5 & 6).
// - Deterministic within a single trajectory; distinct random aliases across trajectories.
// - Preserves directory hierarchy, relative relationships, OS path style (Windows / WSL / Linux), and command/JSON validity.
// - NEVER persists the raw-to-masked mapping table to disk (in-memory only, discarded after masking).
// - Reuses server/keyfiles.js to exclude sensitive file contents.
// - Fail-closed: post-mask leak validation rejects any trajectory containing unmasked secrets or raw home/workspace paths.

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { keyShapeIn, holdsKeysIn, KEY_NAMES } from '../keyfiles.js';

export const PATH_MASK_MODES = ['randomized', 'normalized', 'relative'];
export const EXCLUDED_FILE_PLACEHOLDER = '[EXCLUDED_SENSITIVE_FILE_CONTENT]';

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

// ── Path parsing helpers (Windows, WSL UNC, WSL /mnt, Linux/macOS) ──────
const WIN_ABS_RE = /(?<![A-Za-z0-9_])([A-Za-z]):(\\{1,2}|\/)([^\s"'`<>|*?;\r\n,)}\]]+)/g;
const WSL_UNC_RE = /(\\\\wsl(?:\.localhost|\$)(?:\\{1,2}[^\s"'`<>|*?;\r\n,)}\]]+)+)/gi;
const WSL_MNT_RE = /(?<![A-Za-z0-9_])(\/mnt\/[a-z](?:\/[^\s"'`<>|*?;\r\n,)}\]]*)*)/gi;
const POSIX_HOME_RE = /(?<![A-Za-z0-9_])(\/(?:home|Users|root|tmp|var\/tmp|private\/var\/folders|opt|srv|workspace|workspaces)(?:\/[^\s"'`<>|*?;\r\n,)}\]]*)*)/g;

function cleanTrailingPunct(p) {
  let out = p;
  while (out.length > 1 && /[.,;:!?)}\]]$/.test(out)) {
    // Keep trailing char only if balanced (unlikely for paths)
    out = out.slice(0, -1);
  }
  return out;
}

function splitSegments(p) {
  return String(p || '').split(/[\\/]+/).filter(Boolean);
}

function normalizeForMatch(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  // Detect Windows drive letter
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    return `${s[0].toLowerCase()}:/${s.slice(3).replace(/\\/g, '/').replace(/\/+$/, '')}`;
  }
  // Detect WSL UNC \\wsl.localhost\Distro\... or \\wsl$\Distro\...
  const wsl = s.match(/^\\{2,4}wsl(?:\.localhost|\$)\\+([^\\]+)(?:\\(.*))?$/i);
  if (wsl) {
    const distro = wsl[1].toLowerCase();
    const rest = (wsl[2] || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return `//wsl/${distro}${rest ? `/${rest}` : ''}`;
  }
  // Detect /mnt/c/...
  const mnt = s.match(/^\/mnt\/([a-z])(?:\/(.*))?$/i);
  if (mnt) {
    const rest = (mnt[2] || '').replace(/\/+$/, '');
    return `/mnt/${mnt[1].toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  return s.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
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
  // Require at least 3 character classes (upper, lower, digit, symbol)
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
    this._userMap = new Map(); // raw username (lower) -> masked username
    this._repoMap = new Map(); // raw repo/project name (lower) -> masked repo name
    this._distroMap = new Map(); // raw wsl distro (lower) -> masked distro
    this._rootMap = new Map(); // normalized root -> masked root descriptor
    this._worktreeMap = new Map(); // normalized worktree -> masked worktree alias
    this._tempMap = new Map(); // normalized temp dir -> masked temp alias
    this._secretMap = new Map(); // raw secret -> placeholder
    this._secretCounters = new Map(); // kind -> count
    this._pathCache = new Map(); // raw path string -> masked path string

    // Capture context roots
    const rawHome = opts.homeDir != null ? opts.homeDir : os.homedir();
    const rawTmp = opts.tempDir != null ? opts.tempDir : os.tmpdir();
    const rawUser = opts.username != null ? opts.username : (() => {
      try {
        return os.userInfo().username;
      } catch {
        return path.basename(rawHome || '');
      }
    })();

    this.context = {
      homeDir: rawHome ? String(rawHome) : '',
      tempDir: rawTmp ? String(rawTmp) : '',
      username: rawUser ? String(rawUser) : '',
      workspace: opts.workspace ? String(opts.workspace) : '',
      worktree: opts.worktree ? String(opts.worktree) : '',
      scratch: opts.scratch ? String(opts.scratch) : '',
      hostname: opts.hostname != null ? String(opts.hostname) : os.hostname(),
      extraRoots: Array.isArray(opts.extraRoots) ? opts.extraRoots.filter(Boolean).map(String) : [],
    };

    if (this.context.hostname && !/^(localhost|127\.0\.0\.1)$/i.test(this.context.hostname) && !this.hostnames.includes(this.context.hostname)) {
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

    // Pre-seed username mapping so standalone username inside paths is consistent
    if (this.context.username) this._aliasUser(this.context.username);
  }

  _registerKnownRoot(kind, rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return;
    const norm = normalizeForMatch(rawPath);
    if (!norm || norm === '/') return;
    if (this._knownRoots.some((r) => r.norm.toLowerCase() === norm.toLowerCase())) return;
    const winDrive = /^[a-z]:\//.test(norm);
    const repoName = splitSegments(norm).pop() || kind;
    this._knownRoots.push({
      kind,
      raw: rawPath,
      norm,
      caseInsensitive: winDrive || norm.startsWith('/mnt/'),
      repoName,
    });
    if (kind === 'workspace') this._aliasRepo(repoName);
    if (kind === 'worktree') this._aliasWorktree(norm);
    if (kind === 'temp' || kind === 'scratch') this._aliasTemp(norm);
  }

  _aliasUser(raw) {
    const key = String(raw || '').toLowerCase();
    if (!key) return 'user';
    if (!this._userMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('user', this._usedAliases) : 'user';
      this._userMap.set(key, val);
    }
    return this._userMap.get(key);
  }

  _aliasRepo(raw) {
    const key = String(raw || '').toLowerCase();
    if (!key) return 'project';
    if (!this._repoMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('proj', this._usedAliases) : 'project';
      this._repoMap.set(key, val);
    }
    return this._repoMap.get(key);
  }

  _aliasDistro(raw) {
    const key = String(raw || '').toLowerCase();
    if (!key) return 'distro';
    if (!this._distroMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('wsl', this._usedAliases) : 'distro';
      this._distroMap.set(key, val);
    }
    return this._distroMap.get(key);
  }

  _aliasWorktree(norm) {
    const key = norm.toLowerCase();
    if (!this._worktreeMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('wt', this._usedAliases) : 'wt1';
      this._worktreeMap.set(key, val);
    }
    return this._worktreeMap.get(key);
  }

  _aliasTemp(norm) {
    const key = norm.toLowerCase();
    if (!this._tempMap.has(key)) {
      const val = this.mode === 'randomized' ? randomSlug('tmp', this._usedAliases) : 'tmp';
      this._tempMap.set(key, val);
    }
    return this._tempMap.get(key);
  }

  _aliasGenericRoot(norm) {
    const key = norm.toLowerCase();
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

  // Format a normalized path (forward slashes) back into the original path's OS style
  _formatStyle(parts, style) {
    const clean = parts.filter((s) => s !== '' && s != null);
    if (style.kind === 'win') {
      const sep = style.sep; // '\\', '\\\\', or '/'
      return `${style.drive}:${sep}${clean.join(sep)}`;
    }
    if (style.kind === 'wsl_unc') {
      const sep = style.sep; // '\\' or '\\\\'
      const prefix = style.prefix; // '\\wsl.localhost' or '\\\\wsl.localhost'
      return `${prefix}${sep}${style.distro}${clean.length ? `${sep}${clean.join(sep)}` : ''}`;
    }
    if (style.kind === 'wsl_mnt') {
      return `/mnt/${style.drive.toLowerCase()}${clean.length ? `/${clean.join('/')}` : ''}`;
    }
    if (style.kind === 'relative') {
      const sep = style.sep || '/';
      if (!clean.length) return '.';
      return clean[0] === '~' || clean[0].startsWith('.') ? clean.join(sep) : `.${sep}${clean.join(sep)}`;
    }
    return `/${clean.join('/')}`;
  }

  _detectStyle(raw) {
    const wslUnc = raw.match(/^(\\{2,4}wsl(?:\.localhost|\$))(\\{1,2})([^\\]+)(.*)$/i);
    if (wslUnc) {
      return { kind: 'wsl_unc', prefix: wslUnc[1], sep: wslUnc[2], rawDistro: wslUnc[3] };
    }
    const win = raw.match(/^([A-Za-z]):(\\{1,2}|\/)/);
    if (win) {
      return { kind: 'win', drive: win[1].toUpperCase(), sep: win[2] };
    }
    const mnt = raw.match(/^\/mnt\/([a-z])(?:\/|$)/i);
    if (mnt) {
      return { kind: 'wsl_mnt', drive: mnt[1].toLowerCase(), sep: '/' };
    }
    return { kind: 'posix', sep: '/' };
  }

  // Transform a single matched absolute path according to mode & OS style
  maskPath(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return rawPath;
    if (this._pathCache.has(rawPath)) return this._pathCache.get(rawPath);

    const style = this._detectStyle(rawPath);
    const unescaped = style.sep === '\\\\' ? rawPath.replace(/\\\\/g, '\\') : rawPath;
    const norm = normalizeForMatch(unescaped);
    if (!norm || norm === '/') return rawPath;

    let masked;

    // 1. Check known context roots (worktree, scratch, workspace, temp, home, data, extra)
    let matchedRoot = null;
    for (const r of this._knownRoots) {
      if (isPrefixMatch(norm, r.norm, r.caseInsensitive)) {
        matchedRoot = r;
        break;
      }
      // Also match Windows workspace accessed via WSL /mnt/<drive>/...
      if (/^[a-z]:\//.test(r.norm) && norm.startsWith('/mnt/')) {
        const wslEquiv = `/mnt/${r.norm[0]}/${r.norm.slice(3)}`;
        if (isPrefixMatch(norm, wslEquiv, true)) {
          matchedRoot = { ...r, norm: wslEquiv, caseInsensitive: true };
          break;
        }
      }
    }

    const userAlias = this._aliasUser(this.context.username || 'user');

    if (matchedRoot) {
      const rel = relativeSuffix(norm, matchedRoot.norm);
      const relParts = rel ? rel.split('/').filter(Boolean) : [];
      if (this.mode === 'relative') {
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
        // randomized or normalized: preserve OS style & hierarchy
        const repoAlias = this._aliasRepo(matchedRoot.repoName);
        const wtAlias = this._aliasWorktree(matchedRoot.norm);
        const tmpAlias = this._aliasTemp(matchedRoot.norm);
        if (style.kind === 'win' || style.kind === 'wsl_mnt') {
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
          if (matchedRoot.kind === 'workspace') baseParts = ['home', userAlias, 'workspaces', repoAlias];
          else if (matchedRoot.kind === 'worktree') baseParts = ['home', userAlias, 'worktrees', wtAlias];
          else if (matchedRoot.kind === 'temp' || matchedRoot.kind === 'scratch') baseParts = ['tmp', tmpAlias];
          else if (matchedRoot.kind === 'data') baseParts = ['home', userAlias, '.app-data'];
          else if (matchedRoot.kind === 'home') baseParts = ['home', userAlias];
          else baseParts = ['home', userAlias, 'workspaces', this._aliasGenericRoot(matchedRoot.norm)];
          masked = this._formatStyle([...baseParts, ...relParts], style);
        }
      }
    } else {
      // 2. General absolute path not inside registered context roots (e.g. Windows/WSL/Linux paths from logs/errors)
      masked = this._maskGenericPath(unescaped, norm, style);
    }

    this._pathCache.set(rawPath, masked);
    return masked;
  }

  _maskGenericPath(raw, norm, style) {
    // Parse segments after drive / wsl / root
    if (style.kind === 'wsl_unc') {
      const m = raw.match(/^\\{2,4}wsl(?:\.localhost|\$)\\+([^\\]+)(?:\\(.*))?$/i);
      const rawDistro = m ? m[1] : 'Linux';
      const distro = this._aliasDistro(rawDistro);
      const segs = splitSegments(m && m[2] ? m[2] : '');
      const maskedSegs = this._maskPosixSegments(segs);
      if (this.mode === 'relative') {
        return maskedSegs.length ? `./${maskedSegs.join('/')}` : '.';
      }
      return this._formatStyle(maskedSegs, { ...style, distro });
    }

    if (style.kind === 'win' || style.kind === 'wsl_mnt') {
      const segs = style.kind === 'win'
        ? splitSegments(raw.slice(2))
        : splitSegments(raw.replace(/^\/mnt\/[a-z]/i, ''));
      if (!segs.length) return raw;
      const firstLower = segs[0].toLowerCase();
      if (firstLower === 'users' && segs.length >= 2) {
        const u = this._aliasUser(segs[1]);
        const rest = segs.slice(2);
        // Check for AppData/Local/Temp or project folder under user
        if (rest.length >= 3 && rest[0].toLowerCase() === 'appdata' && rest[2].toLowerCase() === 'temp') {
          const tmpBase = `${segs[0]}/${segs[1]}/AppData/Local/Temp`;
          const tmpAlias = this._aliasTemp(tmpBase);
          const afterTmp = rest.slice(3);
          if (this.mode === 'relative') {
            const sep = style.kind === 'win' ? style.sep : '/';
            return afterTmp.length ? `.${sep}tmp${sep}${afterTmp.join(sep)}` : `.${sep}tmp`;
          }
          return this._formatStyle(['Users', u, 'AppData', 'Local', 'Temp', tmpAlias, ...afterTmp], style);
        }
        if (this.mode === 'relative') {
          const sep = style.kind === 'win' ? style.sep : '/';
          return rest.length ? `~${sep}${rest.join(sep)}` : '~';
        }
        // Mask top-level folder under user if it looks like a project/worktree root
        const maskedRest = this._maskUserSubpath(rest);
        return this._formatStyle(['Users', u, ...maskedRest], style);
      }
      // Other absolute drive path e.g. D:\work\myrepo\src\app.js
      if (firstLower === 'windows' || firstLower === 'program files' || firstLower === 'program files (x86)') {
        return raw; // System binary paths do not expose personal info
      }
      const rootAlias = this._aliasGenericRoot(`${style.drive}:/${segs[0]}`);
      const rest = segs.slice(1);
      if (this.mode === 'relative') {
        const sep = style.kind === 'win' ? style.sep : '/';
        return rest.length ? `.${sep}${rootAlias}${sep}${rest.join(sep)}` : `.${sep}${rootAlias}`;
      }
      return this._formatStyle([rootAlias, ...rest], style);
    }

    // POSIX path (/home/..., /Users/..., /tmp/..., /opt/...)
    const segs = splitSegments(norm);
    if (!segs.length) return raw;
    const maskedSegs = this._maskPosixSegments(segs);
    if (this.mode === 'relative') {
      if (segs[0] === 'home' || segs[0] === 'Users') {
        const rest = segs.slice(2);
        return rest.length ? `~/${rest.join('/')}` : '~';
      }
      if (segs[0] === 'tmp' || (segs[0] === 'var' && segs[1] === 'tmp')) {
        const rest = segs[0] === 'tmp' ? segs.slice(1) : segs.slice(2);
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
    if (head === 'tmp' && segs.length >= 2) {
      const tmpAlias = this._aliasTemp(`/tmp/${segs[1]}`);
      return ['tmp', tmpAlias, ...segs.slice(2)];
    }
    if (head === 'var' && segs[1] === 'tmp' && segs.length >= 3) {
      const tmpAlias = this._aliasTemp(`/var/tmp/${segs[2]}`);
      return ['var', 'tmp', tmpAlias, ...segs.slice(3)];
    }
    if (head === 'private' && segs[1] === 'var' && segs[2] === 'folders') {
      const tmpAlias = this._aliasTemp('/private/var/folders');
      return ['tmp', tmpAlias, ...segs.slice(5)];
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
    // Preserve standard container folders, mask the repo/worktree inside them
    if (['documents', 'desktop', 'projects', 'workspaces', 'repos', 'src', 'code', 'work', 'dev'].includes(firstLower)) {
      if (rest.length >= 2) {
        return [first, this._aliasRepo(rest[1]), ...rest.slice(2)];
      }
      return rest;
    }
    if (firstLower === 'worktrees' && rest.length >= 2) {
      return ['worktrees', this._aliasWorktree(`wt/${rest[1]}`), ...rest.slice(2)];
    }
    // Otherwise mask top-level repo folder if not a dot-config directory
    if (!first.startsWith('.')) {
      return [this._aliasRepo(first), ...rest.slice(1)];
    }
    return rest;
  }

  // Mask all secrets and paths in a single string
  maskText(input) {
    if (typeof input !== 'string' || !input) return input;
    let out = input;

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
          // Rebuild preserving any surrounding quote if group === 3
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

    // 4. Mask paths (WSL UNC first, then Windows drive, then WSL /mnt, then POSIX home/tmp)
    // Also explicitly replace known exact raw roots (in case they have spaces or unusual chars)
    for (const r of this._knownRoots) {
      const variants = new Set([r.raw]);
      if (r.raw.includes('\\')) {
        variants.add(r.raw.replace(/\\/g, '/'));
        variants.add(r.raw.replace(/\\/g, '\\\\'));
      }
      for (const v of variants) {
        if (v.length >= 4 && out.includes(v)) {
          // Match the root plus any contiguous path characters following it
          const escaped = escapeRegex(v);
          const sepClass = v.includes('\\\\') ? '\\\\' : v.includes('\\') ? '\\\\' : '/';
          const re = new RegExp(`${escaped}(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\]*(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\]*)*)?`, r.caseInsensitive ? 'gi' : 'g');
          out = out.replace(re, (m) => {
            const cleaned = cleanTrailingPunct(m);
            const tail = m.slice(cleaned.length);
            return `${this.maskPath(cleaned)}${tail}`;
          });
        }
      }
    }

    out = out.replace(WSL_UNC_RE, (m) => {
      const cleaned = cleanTrailingPunct(m);
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    });

    out = out.replace(WIN_ABS_RE, (m) => {
      const cleaned = cleanTrailingPunct(m);
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    });

    out = out.replace(WSL_MNT_RE, (m) => {
      const cleaned = cleanTrailingPunct(m);
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    });

    out = out.replace(POSIX_HOME_RE, (m) => {
      const cleaned = cleanTrailingPunct(m);
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    });

    // 5. High-entropy token heuristic (catches unknown vendor tokens/secrets)
    out = out.replace(/\b[A-Za-z0-9_+/=-]{28,128}\b/g, (tok) => {
      if (!looksLikeHighEntropySecret(tok)) return tok;
      return this._placeholder('HIGH_ENTROPY', tok);
    });

    return out;
  }

  // Recursively mask any JSON-serializable value (objects, arrays, strings)
  maskValue(value, keyHint = '', depth = 0) {
    if (depth > 32 || value == null) return value;
    if (typeof value === 'string') {
      // If property key itself indicates a secret field, mask entire non-empty value
      const isSchemaId = depth <= 2 && SCHEMA_ID_KEYS.has(keyHint);
      if (keyHint && !isSchemaId && SECRET_FIELD_KEY_RE.test(keyHint) && value.trim().length >= 4 && !PLACEHOLDER_RE.test(value.trim())) {
        return this._placeholder('ENV', value.trim());
      }
      // If this looks like a JSON-encoded arguments string, parse, mask structured fields, and re-stringify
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

    // 1. Check no known secret survived
    for (const sec of this.knownSecrets) {
      if (serialized.includes(sec)) leaks.push('known_secret');
    }

    // 2. Check high-confidence credential regexes
    for (const [name, re] of LEAK_CHECK_PATTERNS) {
      if (re.test(serialized)) leaks.push(`pattern:${name}`);
    }

    // 3. Check raw home directory / raw workspace root did not leak
    const rawPathsToForbid = [this.context.homeDir, this.context.workspace, this.context.worktree]
      .filter((p) => typeof p === 'string' && p.length >= 5);
    for (const rawP of rawPathsToForbid) {
      const variants = [rawP, rawP.replace(/\\/g, '/'), rawP.replace(/\\/g, '\\\\')];
      for (const v of variants) {
        if (v.length >= 5 && serialized.toLowerCase().includes(v.toLowerCase())) {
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

// ── Pre-Export Heuristic Audit (Section 6) ──────────────────────────────
// Scans a stored masked trajectory before export to warn or block on any
// residual credential or unmasked raw path patterns.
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

// Detect obviously unmasked personal home paths (while allowing masked user_<hex> / user / wsl_<hex> / distro)
const UNMASKED_WIN_USER_RE = /[A-Za-z]:\\{1,2}Users\\{1,2}(?!user(?:_[0-9a-f]{6,12})?(?:\\|\/|"|'|\s|$))([A-Za-z0-9._-]{2,40})\\{1,2}/g;
const UNMASKED_POSIX_HOME_RE = /\/(?:home|Users)\/(?!user(?:_[0-9a-f]{6,12})?(?:\/|"|'|\s|$))([A-Za-z0-9._-]{2,40})\//g;
const UNMASKED_WSL_UNC_RE = /\\{2,4}wsl(?:\.localhost|\$)\\{1,2}(?!wsl_[0-9a-f]{6,12}\b)(?!distro\b)([A-Za-z0-9._-]{2,40})\\{1,2}/gi;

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

  // Check for unmasked OS home/WSL paths (only flagged if not masked to user / user_<hex> / wsl_<hex>)
  UNMASKED_WIN_USER_RE.lastIndex = 0;
  UNMASKED_POSIX_HOME_RE.lastIndex = 0;
  UNMASKED_WSL_UNC_RE.lastIndex = 0;
  if (UNMASKED_WIN_USER_RE.test(text) || UNMASKED_POSIX_HOME_RE.test(text) || UNMASKED_WSL_UNC_RE.test(text)) {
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
