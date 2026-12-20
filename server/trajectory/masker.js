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
const SHARED_TMP_RE = /^\/(?:var\/)?tmp\/?$/;
const MASKED_DIR_RE = /^(?:root_\d+|dir_[0-9a-f]{6,12})$/i;

// ── Path parsing regexes (Windows, Verbatim, file://, WSL, MSYS2/Cygwin, macOS, Linux) ──
// WIN_PATH_BODY keeps `\` for Windows paths (e.g. C:\Users\alice\new_dir); POSIX_PATH_BODY excludes `\` and `=`
// so escaped `\n` / `\r` / `\t` / `\"` and `KEY=/path` assignments cleanly delimit adjacent POSIX paths.
// A one-letter Windows folder such as \n\ is valid. Require a new path
// prefix before interpreting the same characters as an escaped line break.
const ESCAPED_PATH_BREAK = String.raw`[nrt](?:[a-zA-Z]:[\\/]|file:\/|[\\/]{2,}wsl|\/(?:home|Users|mnt|cygdrive)\/)`;
const WIN_PATH_BODY = `(?:(?!&&)[^\\s"'\`<>|*?;\r\n,)}\\]:\\\\]|\\\\(?!${ESCAPED_PATH_BREAK}))+`;
const POSIX_PATH_BODY = `(?:(?!&&)[^\\s"'\`<>|*?;\r\n,)}\\]:\\\\=])+`;
// Only a complete literal ANSI SGR sequence separates paths. Folders such as
// \env and \033data still belong to a mixed WSL path.
const ESCAPED_SGR = String.raw`(?:x1[bB]|033|e)\[[0-9;:]*m`;
const AFTER_SGR = String.raw`(?<=\\${ESCAPED_SGR})`;
const POSIX_BOUNDARY = `(?:(?<=^|[\\s"'\`=:,;(\\[{]|\\\\[nrt])|${AFTER_SGR})`;

// 1. Local file URIs. WSL file URIs use the same parser as UNC paths below.
const FILE_URI_RE = new RegExp(
  `(?:\\b|${AFTER_SGR})file:\\/{2,3}(?:[A-Za-z]:\\/${POSIX_PATH_BODY}|(?:home|Users|private\\/Users|private\\/var\\/folders|var\\/folders|tmp|var\\/tmp|mnt\\/[a-z]|cygdrive\\/[a-z]|opt|srv|workspace|workspaces)\\/${POSIX_PATH_BODY})`,
  'gi',
);

// 2. Older traces can contain the internal /wsl/<distro>/home/... form with extra
// slashes from repeated escaping. Only recognize the short host with a home root.
const WSL_SEGMENT = `(?:(?!&&)[^\\s"'\`<>|*?;\r\n,)}\\]:\\\\/=])+`;
const WSL_HOME = String.raw`(?:home|(?:private[\\/]+)?Users|(?:mnt|cygdrive)[\\/]+[a-z][\\/]+Users)`;
const WSL_HOME_PATH = String.raw`[\\/]+(${WSL_SEGMENT})[\\/]+${WSL_HOME}[\\/]+(${WSL_SEGMENT})`;
const WSL_HOST = String.raw`(?:\\{2,}\?\\+UNC\\+|(?:\/\/\?\/UNC\/)?[\\/]*)wsl(?:\.localhost|\$)`;
const WSL_SHORT = String.raw`[\\/]+wsl(?=${WSL_HOME_PATH})`;
const WSL_PREFIX = String.raw`(?<uriPrefix>file:)?(?<prefix>${WSL_HOST}|${WSL_SHORT})`;
const WSL_PARTS_RE = new RegExp(
  String.raw`^${WSL_PREFIX}(?<sep>[\\/]+)(?<rawDistro>[^\\/]+)(?:[\\/]+(?<rest>.*))?$`,
  'i',
);
// Read the entire home before handling the suffix. Shell output can mix both
// separators, including JSON-escaped forward slashes, in the same path.
const WSL_FORWARD_SEGMENT = String.raw`\\*\/+${WSL_SEGMENT}`;
const WSL_BACK_SEGMENT = String.raw`\\+(?![nrtbf]|u[0-9a-f]{4}|${ESCAPED_SGR})${WSL_SEGMENT}`;
const WSL_BACK_FILE = String.raw`\\+[nrtbf]${WSL_SEGMENT}\.[\w-]+(?![\w/-]|\.[\w-])`;
const WSL_BACK_PATH = String.raw`${WSL_BACK_SEGMENT}(?:${WSL_BACK_FILE})?`;
const WSL_SUFFIX = String.raw`(?:${WSL_FORWARD_SEGMENT}|${WSL_BACK_PATH})`;
// Only treat a possible escape as a project when another backslash identifies
// the parent (\work\repo) or a child (\repo\src). Preserve \rdocs/guide,
// \n.\doc and consecutive text escapes after a forward path.
const PROJECT_PARENTS = ['documents', 'desktop', 'projects', 'workspaces', 'repos', 'src', 'code', 'work', 'dev'];
const WSL_PARENT = `(?:${PROJECT_PARENTS.join('|')}|worktrees)`;
const WSL_AMBIGUOUS_DIR = String.raw`\\+[nrtbf](?!\.{1,2}\\)${WSL_SEGMENT}`;
const WSL_BACK_PROJECT = String.raw`\\+${WSL_PARENT}(?:${WSL_AMBIGUOUS_DIR}|${WSL_SUFFIX})`;
// Keep masking a project immediately before the color reset without consuming it.
const WSL_BACK_DIR = String.raw`(?:\\*\/+${WSL_PARENT})?(?:${WSL_AMBIGUOUS_DIR}){1,2}(?:${WSL_BACK_PATH}|${WSL_BACK_FILE}|(?=\\+${ESCAPED_SGR}))`;
const WSL_FORWARD_BODY = String.raw`(?:${WSL_HOME_PATH}(?:${WSL_BACK_PROJECT}|${WSL_BACK_DIR})?|${WSL_FORWARD_SEGMENT})${WSL_SUFFIX}*`;
const WSL_BOUNDARY = String.raw`(?:${POSIX_BOUNDARY}|(?<=\/)(?=wsl)|(?<![\\/])(?=[\\/]{2})|\b(?=file:))`;
const WSL_UNC_BODY = String.raw`(?=\\*\/)${WSL_FORWARD_BODY}|\\+${WIN_PATH_BODY}`;
const WSL_UNC_RE = new RegExp(String.raw`${WSL_BOUNDARY}${WSL_PREFIX}(?:${WSL_UNC_BODY})`, 'gi');

// JSON fragments inside prose are not necessarily parseable as a whole.
// Accept only escaped home roots here. Audit mixed or incomplete encodings too.
const JSON_SEPARATOR = String.raw`\\+(?:\/|u002f|u005c)`;
const JSON_SEPARATOR_RE = new RegExp(String.raw`(?<!\\)${JSON_SEPARATOR}`, 'gi');
const JSON_OR_SLASH = String.raw`(?:\/|${JSON_SEPARATOR})`;
const JSON_HOME = String.raw`(?:home|Users|private${JSON_OR_SLASH}Users|(?:(?:mnt|cygdrive)${JSON_OR_SLASH})?[a-z]${JSON_OR_SLASH}Users)`;
const JSON_HOME_RE = new RegExp(
  String.raw`${POSIX_BOUNDARY}(?:[a-z]:(?=${JSON_OR_SLASH}Users))?(${JSON_OR_SLASH})${JSON_HOME}(?:${JSON_OR_SLASH}${WSL_SEGMENT})+`,
  'gi',
);

// Logs and quoted examples can join a home to another word, URI or drive.
// Keep the WSL wrapper and project with the identity. Capture a single-slash
// file URI separately so its final letter cannot be read as a drive.
const EMBEDDED_HOME_RE = new RegExp(
  String.raw`(\bfile:)?(?:[\\/]wsl${WSL_HOME_PATH}|(?:[a-z]:[\\/]+Users[\\/]+|(?<!\\)${JSON_OR_SLASH}${JSON_HOME}${JSON_OR_SLASH})${WSL_SEGMENT})`
    + String.raw`(?:${WSL_BACK_PROJECT}|${WSL_BACK_DIR})?(?:${WSL_SUFFIX}|\\+u00(?:2f|5c)${WSL_SEGMENT})*`,
  'gi',
);

// A home name can contain spaces or punctuation that normally ends a path
// in prose. Read just that directory, never across a line or an adjacent path.
const HOME_SEP = String.raw`(?:\\+u00(?:2f|5c)|[\\/]+)`;
// A closing bracket before a serialized tab or newline can look like part
// of the account. Only delimit complete home literals with paired markers.
const HOME_MARKERS = new Map([['*', '*'], ['**', '**'], ['(', ')'], ['[', ']'], ['{', '}']]);
const WRAPPED_HOME_RE = new RegExp(
  String.raw`(?<!\S)(\*{1,2}|[([{])((?:[a-z]:[\\/]+Users|(?:/|(?:${WSL_HOST}|[\\/]+wsl)[\\/]+${WSL_SEGMENT}[\\/]+)${WSL_HOME})`
    + String.raw`[\\/]+[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.+-]{0,254})(\*{1,2}|[)\]}])(?=$|[\s,.;!)\]])`,
  'giu',
);
// An operator, option, assignment or explicit relative path starts a new
// shell token. A quoted directory remains bounded by its closing quote.
const ARG_BOUNDARY_RE = /&&|[ \t]+(?:[&|;<>]|[0-9]+[<>]|--?\S|[\w.-]+=|(?:\.{1,2}|~)(?=[\\/])|[\\/])/;
const NAME_CHAR = String.raw`[^\s\\/"'<>|\x60?:;*]`;
const NAME_INNER = String.raw`(?:[^\\/"'<>|\x60?:;*\r\n]|(?<=[\p{L}\p{N}])[';](?=[\p{L}\p{N}])|\\+ )`;
// A project directory can bound an account containing shell punctuation.
// Do not cross another separator, a line break or a separate path argument.
const PROJECT_CHILD = new RegExp(String.raw`^[\\/]+${WSL_PARENT}[\\/]`, 'i');
const PROJECT_INNER = String.raw`(?:[^\\/<>:,\x60{}\[\]\r\n"';]|["'](?=[\p{L}\p{N}])|;(?=[ \t]*[^\s\\/]+[\\/]))`;
const PROJECT_ACCOUNT = String.raw`${NAME_CHAR}${PROJECT_INNER}{0,253}[^\s\\/<>:,\x60{}\[\]](?=[\\/]+${WSL_PARENT}[\\/])`;
const HOME_NAME_RE = new RegExp(
  String.raw`((?<![\\/])${HOME_SEP}(?:home|Users)${HOME_SEP})(${PROJECT_ACCOUNT}|${NAME_CHAR}(?:${NAME_INNER}{0,253}${NAME_CHAR})?)(?=[ \t]*(?:[\\/"'\x60|;<>\r\n]|$)|[*?]|(?<=[ \t][a-zA-Z]):[\\/])`,
  'giu',
);
const TEXT_ESCAPE_RE = new RegExp(String.raw`^\\+(?:[nrtbf]|["'\x60]|u(?!002f|005c)[0-9a-f]{4}|${ESCAPED_SGR})`, 'i');
const MIXED_DIR_RE = new RegExp(String.raw`^(?:${WSL_BACK_PROJECT}|${WSL_BACK_DIR})`, 'i');
const QUERY_VALUE_RE = /[?&][^\s"'\x60?&#=]+=$/;
const NEXT_HOME_RE = /^[\\/]+(?:wsl(?:\.localhost|\$)?|home|Users|private[\\/]+Users|mnt|cygdrive)(?=[\\/\s"'\x60]|$)/i;
const ACCOUNT_END = String.raw`(?=$|[\s\\/"'\x60:;<>|]|&&|[.,!?)}\]](?=\s|$))`;

// A registered home identifies the whole account, including literal shell
// characters. A stored workspace can also prove the suffix of a partial alias.
function knownAccounts(roots) {
  const accounts = [];
  for (const { kind, norm, winCanon } of roots) {
    if (!['home', 'workspace', 'worktree'].includes(kind)) continue;
    const [, parent, name] = (winCanon || norm).match(/^([a-z]:\/Users|(?:\/\/wsl\/[^/]+)?\/(?:home|(?:private\/)?Users))\/([^/]+)/i) || [];
    if (!name || name.length > 255 || MASKED_USER_RE.test(name) || /[\r\n\0]/.test(name)) continue;
    if (kind !== 'home' && !/[^\p{L}\p{N}_.-]/u.test(name)) continue;
    const sep = HOME_SEP;
    let prefix = parent.split('/').map(escapeRegex).join(sep);
    if (winCanon) {
      const drive = winCanon[0];
      prefix = String.raw`(?:${drive}:|${sep}(?:(?:mnt|cygdrive)${sep})?${drive})${sep}Users`;
    } else if (parent.startsWith('//wsl/')) {
      prefix = String.raw`(?:${WSL_HOST}|[\\/]+wsl)${sep}` + parent.slice(6).split('/').map(escapeRegex).join(sep);
    }
    const tail = name.match(/^\S+(\s.+)$/u)?.[1];
    const legacy = tail ? String.raw`(?<alias>user(?:_[0-9a-f]{6,12})?)${escapeRegex(tail)}|` : '';
    const pattern = new RegExp(
      String.raw`${POSIX_BOUNDARY}(?<root>${prefix}${sep})(?:${legacy}${escapeRegex(name)})${ACCOUNT_END}`,
      'giu',
    );
    accounts.push({ name, pattern });
  }
  return accounts.sort((a, b) => b.name.length - a.name.length);
}

function extendedHomeName(text, offset, root, name) {
  if (!/[\s"';=,)}\]#&|?]/.test(name) || /^\.{2,}\s/.test(name)) return null;
  // A reference followed by prose and another relative path is two tokens.
  if (isReferencePath(text, offset)) return null;
  let start = offset;
  while (start && !/[\s"'\x60<>]/.test(text[start - 1])) start--;
  const prefix = text.slice(start, offset);
  const quote = text[start - 1];
  const quoted = /["'\x60]/.test(quote) && !(quote === '"' && /[:,\[]/.test(text[start - 2]));
  const base = offset + root.length;
  // A separate drive starts another argument, just like a POSIX path.
  // Keep its separator and drive letter outside the account.
  const stop = text[base + name.length];
  const driveList = stop === ':' && /,[ \t]+[a-zA-Z]$/.test(name);
  if (stop === ':') name = name.replace(/,?[ \t]+[a-zA-Z]$/, '');
  // Never replace only the first word before ambiguous markup or punctuation.
  if ((driveList || stop === '*' || stop === '?') && /\s/.test(name) && !ARG_BOUNDARY_RE.test(name)) {
    return { name, start, prefix, ambiguous: true, keepAlias: true };
  }
  const standalone = !start || (quote === '"' && /[:,\[]/.test(text[start - 2]));
  if (/["';|?&=]|\s-\S/.test(name) && PROJECT_CHILD.test(text.slice(base + name.length)) && !/^https?:\/\//i.test(prefix)
    && (quoted || /\s-[^-\s]\S*$/.test(name) || (standalone && !/(?:&&\s|\s(?:\.{1,2}|~)|\s--|\s\|\|)/.test(name)))) {
    return { name, start, prefix, ambiguous: false };
  }
  // In a path-valued query parameter, '=' may belong to the account.
  // A real parameter separator or fragment must remain outside the path.
  if (/^https?:\/\//i.test(prefix)) {
    if (!QUERY_VALUE_RE.test(prefix)) return null;
    name = name.split(/[\s&#]/, 1)[0];
  } else if (!quoted) {
    const arg = text.slice(base, base + name.length + 1).search(ARG_BOUNDARY_RE);
    if (arg >= 0) name = name.slice(0, arg);
  }
  if (!/[\s';=,)}\]#&]/.test(name)) return null;
  const end = base + name.length;
  const next = text[end];
  // A complete alias can be followed by unrelated words. A folder directly
  // after the next word can still be the tail of a partially masked account.
  const first = name.split(/\s/, 1)[0];
  if (!quoted && name !== first && MASKED_USER_RE.test(cleanTrailingPunct(first))) {
    if (first !== cleanTrailingPunct(first)) return null;
    // The JSON audit also sees a separator at a line break. Keep the same
    // ambiguous span before relative mode can replace its home with "~".
    const multipleWords = /^\S+\s+\S+\s+/.test(name);
    if (next !== '/' && next !== '\\' && !(multipleWords && (next === '\n' || next === '\r'))) return null;
    // A second home is a separate match. Never absorb the intervening
    // sentence into the previous alias or skip the next identity.
    if (NEXT_HOME_RE.test(text.slice(end))) return null;
    if (multipleWords) return { name, start, prefix, ambiguous: true, keepAlias: true };
  }
  const component = { name, start, prefix, ambiguous: false };
  if (next === '/') return component;
  if (next === '\\') {
    const tail = text.slice(end);
    if (quoted && tail.match(/^\\+(["'\x60])/)?.[1] === quote) return component;
    if (root.endsWith('\\') || !TEXT_ESCAPE_RE.test(tail) || MIXED_DIR_RE.test(tail)) return component;
    // A text escape can end a multiword account. Do not let the generic
    // path matcher replace just its first word and leave a partial alias.
    if (name !== first && !MASKED_USER_RE.test(first)) return { ...component, ambiguous: true };
    return null;
  }
  if ((!next && !start) || (quoted && quote === next)) return component;
  return { name, start, prefix, ambiguous: /\s/.test(name) };
}

function decodePathSeparators(text) {
  return text.replace(JSON_SEPARATOR_RE, sep => /u005c$/i.test(sep) ? '\\' : '/');
}

// 3. Windows verbatim prefix \\?\C:\... (and JSON-escaped \\\\?\\C:\\...)
const WIN_VERBATIM_RE = new RegExp(
  `(?<!\\\\)\\\\{2,}\\?\\\\+[A-Za-z]:(?:\\\\+|\\/)${WIN_PATH_BODY}`,
  'g',
);

// 4. Standard Windows drive paths: C:\..., C:/..., C:\\..., VAR=C:\...
const WIN_ABS_RE = new RegExp(
  `(?:(?<![A-Za-z0-9_])|(?<=\\\\[nrt])|${AFTER_SGR})([A-Za-z]):(\\\\+|\\/)${WIN_PATH_BODY}`,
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
  while (out.length > 1 && /[.,;:!?)}\]\u3001\u3002\uff01\uff1f]$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

function splitSegments(p) {
  return String(p || '').split(/[\\/]+/).filter(Boolean);
}

// A host or file extension alone cannot distinguish a reference from a home.
function isReferencePath(text, offset) {
  if (!offset || !/[\w.~-]/.test(text[offset - 1])) return false;
  const boundary = /[\s"'\`<>()\[\]{},;=\\]/;
  let start = offset;
  let end = offset;
  while (start && !boundary.test(text[start - 1])) start--;
  while (end < text.length && !boundary.test(text[end]) && !/[?#]/.test(text[end])) end++;
  // The audit sees serialized line breaks. Keep a backslash followed by a
  // directory ambiguous unless the reference is delimited by escaped breaks.
  const afterBreak = text[start - 1] === '\\' && /[nrt]/.test(text[start]);
  if (afterBreak) start++;
  if (text[end] === '\\' && !/^\\(?:[nrt]|\\*["'])/.test(text.slice(end))
    && !(afterBreak && /^\\+[nrt]/.test(text.slice(end)))) return false;
  const token = cleanTrailingPunct(text.slice(start, end));
  const origin = token.match(/^https?:\/\/(?!wsl\.localhost\b)(?:(?:[\w-]+\.)+[\w-]+|localhost)(?::\d+)?\//i);
  const route = origin ? token.slice(origin[0].length) : token.replace(/^\.\//, '');
  const parts = route.replace(/\/$/, '').split('/');
  if (!parts.every(part => /^[\w~-][\w.~-]*$/.test(part))) return false;
  parts.pop();
  if (!['home', 'Users'].includes(parts.pop())) return false;
  if (parts.some(part => /^(?:home|Users|private|mnt|cygdrive|wsl\.localhost)$/i.test(part))) return false;
  // Source files require a relative source root and an immediate file leaf.
  // Exclude URI parameters, mixed drive paths, UNC and short WSL wrappers.
  if (!origin && /^(?:src|app)$/.test(parts[0]) && /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(route)) {
    if (parts.some(part => /^wsl$/i.test(part)) || /\/$/.test(route)) return false;
    return !start || afterBreak || /[\s"'\x60([{]/.test(text[start - 1]);
  }
  if (!/\.(?:md|mdx|rst|adoc|html?)$/i.test(route)) return false;
  return !!origin || (parts.length > 0 && !/^wsl\//i.test(route));
}

// A name may already be an alias while the project beneath it is still raw.
function hasEmbeddedProject(path) {
  const parts = splitSegments(path);
  const user = parts.findIndex((part, i) => MASKED_USER_RE.test(part) && /^(?:home|Users)$/i.test(parts[i - 1]));
  if (user < 0 || !parts[user + 1] || parts[user + 1].startsWith('.')) return false;
  const parent = parts[user + 1].toLowerCase();
  const child = parts[user + 2];
  if (parent === 'worktrees') return !!child && !MASKED_WT_RE.test(cleanTrailingPunct(child));
  const project = PROJECT_PARENTS.includes(parent) ? child : parts[user + 1];
  return !!project && !MASKED_REPO_RE.test(cleanTrailingPunct(project));
}

// Only a quoted literal or a delimited example in prose gives us a span
// to repair. Standalone ambiguous routes still go to the mandatory audit.
function maskEmbeddedHomes(text, replacePath) {
  if (!/(?:home|Users)/i.test(text)) return text;
  const first = text.search(/\S/);
  const boundary = /[\s"'\x60<>]/;
  return text.replace(EMBEDDED_HOME_RE, (match, scheme = '', ...args) => {
    const offset = args.at(-2);
    const path = match.slice(scheme.length).split(/[&#]/, 1)[0];
    const decoded = path.replace(JSON_SEPARATOR_RE, '/');
    if ((!hasRawPath(decoded) && !hasEmbeddedProject(decoded)) || isReferencePath(text, offset)) return match;
    let start = offset;
    while (start > first && !boundary.test(text[start - 1])) start--;
    const prefix = text.slice(start, offset);
    if (/^https?:\/\//i.test(prefix)) {
      const quote = text[start - 1];
      if (/["'\x60]/.test(quote)) {
        let end = offset + match.length;
        while (end < text.length && !boundary.test(text[end])) end++;
        if (text[end] !== quote) return match;
      } else if (start === first || cleanTrailingPunct(match) === match) {
        return match;
      }
    } else if (start === first && /^[\w./:~-]+$/.test(prefix)) {
      return match;
    }

    // Preserve URI fragments, query parameters and the original separator.
    let masked = replacePath(decoded);
    if (decoded.startsWith('/') && !masked.startsWith('/')) masked = '/' + masked;
    const sep = path.match(/^(?:[a-z]:)?(\\+(?:\/|u002f|u005c))/i);
    if (sep) masked = masked.replace(/\//g, () => sep[1]);
    return scheme + masked + match.slice(scheme.length + path.length);
  });
}

function parseWslPath(raw) {
  const match = raw.match(WSL_PARTS_RE);
  if (!match) return null;
  return { kind: 'wsl_unc', ...match.groups };
}

// Match the whole registered directory before the generic WSL pattern can
// stop at a space or quote. Keep the WSL wrapper attached for relative mode.
function wslPatternForRoots(roots) {
  const known = [];
  const escapePart = part => escapeRegex(part).replace(/["']/g, quote => String.raw`\\*${quote}`);
  for (const { raw } of roots) {
    if (!/[\s"'`]/.test(raw)) continue;
    const wsl = parseWslPath(raw);
    if (!wsl && !/^\/(?:home|Users|mnt|cygdrive)\//.test(raw)) continue;
    const distro = wsl ? escapeRegex(wsl.rawDistro) : WSL_SEGMENT;
    const parts = splitSegments(wsl ? wsl.rest : raw);
    known.push([distro, ...parts.map(escapePart)].join(String.raw`[\\/]+`));
  }
  if (!known.length) return WSL_UNC_RE;
  const root = String.raw`[\\/]+(?:${known.join('|')})(?=[.!\u3001\u3002\uff01\uff1f]*(?!${WSL_SEGMENT}))`;
  const forward = String.raw`(?=\\*\/)${root}(?:${WSL_FORWARD_SEGMENT})*`;
  const back = String.raw`${root}(?:\\+${WSL_SEGMENT})*`;
  return new RegExp(String.raw`${WSL_BOUNDARY}${WSL_PREFIX}(?:${forward}|${back}|${WSL_UNC_BODY})`, 'gi');
}

function normalizeForMatch(p) {
  let s = String(p || '').trim();
  if (!s) return '';

  const wsl = parseWslPath(s);
  if (wsl) {
    const rest = splitSegments(wsl.rest).join('/');
    return `//wsl/${wsl.rawDistro.toLowerCase()}${rest ? `/${rest}` : ''}`;
  }

  // Strip file:// or file:/ URI wrapper for root matching
  const fileUri = s.match(/^file:\/{1,2}(.*)$/i);
  if (fileUri) {
    const rest = fileUri[1];
    if (/^\/[A-Za-z]:\//.test(rest)) s = rest.slice(1);
    else s = rest;
  }

  // Strip Windows verbatim prefix \\?\
  const verb = s.match(/^\\{2,}\?\\+([A-Za-z]:[\\/].*)$/);
  if (verb) s = verb[1];

  // Windows drive letter
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    return `${s[0].toLowerCase()}:/${splitSegments(s.slice(2)).join('/')}`;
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
  { kind: 'TOKEN', re: /\b(?:(?:ya29\.|glpat-)[A-Za-z0-9._~-]{8,}=*|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{32,})/g },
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
  ['service_token', /\b(?:(?:ya29\.|glpat-)[A-Za-z0-9._~-]{8,}=*|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{32,})/],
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
    this._accounts = knownAccounts(this._knownRoots);
    // Matching a registered workspace must still work after a parent account
    // with spaces has been aliased. Keep both spellings local to this masker.
    for (const { kind, raw } of [...this._knownRoots]) {
      const withAlias = this._maskExtendedNames(raw);
      if (withAlias !== raw) this._registerKnownRoot(kind, withAlias);
    }
    this._knownRoots.sort((a, b) => b.norm.length - a.norm.length);
    this._wslPattern = wslPatternForRoots(this._knownRoots);

    if (this.context.username) this._aliasUser(this.context.username);
  }

  _registerKnownRoot(kind, rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return;
    const norm = normalizeForMatch(rawPath);
    if (!norm || norm === '/') return;
    // The shared system temp folder (Linux os.tmpdir() is /tmp) is not one run's folder: the general /tmp rule aliases
    // its first folder (/tmp/<alias>/...). As a root it would keep that folder's name and mask its own output again.
    if ((kind === 'temp' || kind === 'scratch') && SHARED_TMP_RE.test(norm)) return;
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
      const sep = style.sep;
      const winPrefix = style.verbatimPrefix || '';
      body = `${winPrefix}${style.drive}:${sep}${clean.join(sep)}`;
    } else if (style.kind === 'wsl_unc') {
      const sep = style.sep;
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
      if (style.kind === 'win') {
        return `${style.uriPrefix}/${body}`;
      }
      return `${style.uriPrefix}${body}`;
    }
    return body;
  }

  _detectStyle(raw) {
    const wsl = parseWslPath(raw);
    if (wsl) return wsl;
    let s = raw;
    let uriPrefix = '';

    // 1. file:// or file:/ URI prefix
    const fileUri = s.match(/^(file:\/{1,2})(.*)$/i);
    if (fileUri) {
      uriPrefix = fileUri[1];
      s = fileUri[2];
      // file:///C:/... -> strip single leading slash before drive letter
      if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
    }

    // 3. Windows verbatim \\?\C:\...
    const verb = s.match(/^(\\{2,}\?\\+)([A-Za-z]):(\\+|\/)/);
    if (verb) {
      return { kind: 'win', drive: verb[2].toUpperCase(), sep: verb[3], verbatimPrefix: verb[1], uriPrefix };
    }

    // 4. Standard Windows drive C:\... or C:/...
    const win = s.match(/^([A-Za-z]):(\\+|\/)/);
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
    const norm = normalizeForMatch(rawPath);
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
      const parts = matchedRel ? matchedRel.split('/').filter(Boolean) : [];
      const relParts = matchedRoot.kind === 'home' ? this._maskUserSubpath(parts) : parts;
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
      masked = this._maskGenericPath(rawPath, norm, style);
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
    }

    if (style.kind === 'wsl_unc') {
      const distro = this._aliasDistro(style.rawDistro);
      const segs = splitSegments(style.rest);
      const maskedSegs = this._maskPosixSegments(segs);
      if (this.mode === 'relative' && !style.uriPrefix) {
        return maskedSegs.length ? `./${maskedSegs.join('/')}` : '.';
      }
      return this._formatStyle(maskedSegs, { ...style, distro });
    }

    if (['win', 'wsl_mnt', 'cygwin_drive', 'msys_drive'].includes(style.kind)) {
      let afterDrive = body;
      if (style.kind === 'win') {
        afterDrive = body.replace(/^\\{2,}\?\\+/, '').slice(2);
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
        const maskedRest = this._maskUserSubpath(rest);
        if (this.mode === 'relative' && !style.uriPrefix) {
          const sep = style.kind === 'win' ? style.sep : '/';
          return maskedRest.length ? `~${sep}${maskedRest.join(sep)}` : '~';
        }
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
        const rest = maskedSegs.slice(2);
        return rest.length ? `~/${rest.join('/')}` : '~';
      }
      if (segs[0] === 'private' && segs[1] === 'Users') {
        const rest = maskedSegs.slice(3);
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
    if (/^(?:mnt|cygdrive)$/i.test(head) && /^[a-z]$/i.test(segs[1]) && /^Users$/i.test(segs[2]) && segs.length >= 4) {
      return [...segs.slice(0, 3), this._aliasUser(segs[3]), ...this._maskUserSubpath(segs.slice(4))];
    }
    if (/^(?:home|Users)$/i.test(head) && segs.length >= 2) {
      const u = this._aliasUser(segs[1]);
      const rest = this._maskUserSubpath(segs.slice(2));
      return [head, u, ...rest];
    }
    if (/^private$/i.test(head) && /^Users$/i.test(segs[1]) && segs.length >= 3) {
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
    if (PROJECT_PARENTS.includes(firstLower)) {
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

  _maskExtendedNames(text) {
    if (!/(?:home|Users)/i.test(text)) return text;
    for (const { name, pattern } of this._accounts) {
      text = text.replace(pattern, (match, ...args) => {
        const { root, alias } = args.at(-1);
        // A longer account may share this exact first word. Without a
        // sentence boundary, let the full component go through normal masking.
        const offset = args.at(-3);
        const end = offset + match.length;
        if (!alias && /[ \t]/.test(text[end])) {
          const suffix = text.slice(end, end + 256);
          const next = suffix.search(/[ \t][\\/]/);
          if (!/^\s+["'\x60]/.test(suffix) && suffix.search(ARG_BOUNDARY_RE) !== 0
            && !(next >= 0 && NEXT_HOME_RE.test(suffix.slice(next + 1)))
            && !/[.!?\u3002\uff01\uff1f](?=\s|$)/.test(suffix)) return match;
          // Quote only the home we just recognized at capture. Its boundary
          // then survives JSON escaping without trusting any existing alias.
          if (!this.pathsOnly && match === this.context.homeDir && (!offset || /\s/.test(text[offset - 1]))
            && /^(?:[ \t]+[\p{L}\p{M}]+){2,}[.!?\u3002\uff01\uff1f]\r?\n/u.test(suffix)) {
            return `"${root}${this._aliasUser(name)}"`;
          }
        }
        return root + (alias || this._aliasUser(name));
      });
    }
    const first = text.search(/\S/);
    let unresolved = false;
    const masked = text.replace(HOME_NAME_RE, (match, root, value, offset) => {
      const span = extendedHomeName(text, offset, root, value);
      if (!span) return match;
      const { start, prefix, name } = span;
      if (span.ambiguous && (this.pathsOnly || span.keepAlias)) unresolved = true;
      // Leave ambiguous routes to the same audit as single-word accounts.
      if (start === first && /^[\w./:~-]+$/.test(prefix)
        && !/^(?:[a-z]:|file:|\/|wsl\.localhost)/i.test(prefix)) return match;
      return root + this._aliasUser(name) + value.slice(name.length);
    });
    // Never turn an unresolved name into an apparently safe partial alias.
    return unresolved && hasRawPath(JSON.stringify(text)) ? null : masked;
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
      // Preserve trailing separators, including the escape on a closing quote.
      const cleaned = cleanTrailingPunct(m.endsWith('\\') ? m.replace(/\\+$/, '') : m);
      if (/^[a-z]:$/i.test(cleaned)) return m;
      const tail = m.slice(cleaned.length);
      return `${this.maskPath(cleaned)}${tail}`;
    };
    // Skip matches immediately preceded by file:// or file:/// (already handled by step 4a)
    const replaceNonUriPathMatch = (m, ...args) => {
      const str = args[args.length - 1];
      const offset = args[args.length - 2];
      if (m.startsWith('/') && isReferencePath(str, offset)) return m;
      const param = m.search(/&[\w.-]+$/);
      if (param > 0 && str[offset + m.length] === '=' && QUERY_VALUE_RE.test(str.slice(0, offset))) {
        return replacePathMatch(m.slice(0, param)) + m.slice(param);
      }
      if (typeof offset === 'number' && typeof str === 'string' && offset >= 5) {
        const before = str.slice(Math.max(0, offset - 8), offset);
        if (/file:\/{0,3}$/i.test(before)) return m;
      }
      // A Unicode separator after a drive is not a folder named "u002fUsers".
      // Leave escaped drive separators intact for the independent audit.
      if (/\\+(?:\/|u002f|u005c)/i.test(m) && /^[a-z]:[\\/]+Users[\\/]+/i.test(decodePathSeparators(m))) return m;
      return replacePathMatch(m);
    };

    // Protect names before any of the OS-specific patterns can stop halfway.
    if (/(?:home|Users)/i.test(out)) {
      out = out.replace(WRAPPED_HOME_RE, (match, open, home, close) =>
        HOME_MARKERS.get(open) === close ? `${open}"${home}"${close}` : match);
    }
    const protectedNames = this._maskExtendedNames(out);
    if (protectedNames === null) return out;
    out = protectedNames;
    // 4a. Match the wrapper before an inner home or drive can be made relative.
    out = out.replace(FILE_URI_RE, replacePathMatch);
    // Only a registered root can match an interior quote. Unescape it before
    // splitting the root into folders so the project stays a single segment.
    out = out.replace(this._wslPattern, m => replacePathMatch(m.replace(/(?<=[^\\/])\\+(?=["'])/g, '')));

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
          // A registered home is not the prefix of another account or alias.
          const escaped = r.kind === 'home' ? POSIX_BOUNDARY + escapeRegex(v) + ACCOUNT_END : escapeRegex(v);
          const sepClass = v.includes('\\\\') ? '\\\\' : v.includes('\\') ? '\\\\' : '/';
          const re = new RegExp(`${escaped}(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\:]*(?:${sepClass}[^\\s"'\`<>|*?;\r\n,)}\\]\\\\:]*)*)?`, r.caseInsensitive ? 'gi' : 'g');
          out = out.replace(re, replaceNonUriPathMatch);
        }
      }
    }

    // Match the entire escaped path before a plain path pattern can consume
    // only its prefix. Use its first separator consistently in mixed fragments.
    if (out.includes('\\')) {
      out = out.replace(JSON_HOME_RE, (m, sep) => {
        if (!m.includes('\\')) return m;
        const decoded = m.replace(JSON_SEPARATOR_RE, '/');
        return replacePathMatch(decoded).replace(/\//g, () => sep);
      });
    }

    // 4c. Windows verbatim \\?\C:\... before plain Windows C:\...
    out = out.replace(WIN_VERBATIM_RE, replaceNonUriPathMatch);

    // 4d. Standard Windows drive paths C:\..., C:/..., VAR=C:\...
    out = out.replace(WIN_ABS_RE, replaceNonUriPathMatch);

    // 4e. WSL /mnt/<drive>/... and Cygwin /cygdrive/<drive>/...
    out = out.replace(WSL_MNT_RE, replaceNonUriPathMatch);
    out = out.replace(CYGWIN_DRIVE_RE, replaceNonUriPathMatch);

    // 4f. MSYS2 / Git Bash / crunch-sh drive paths (/c/Users/..., /d/work/..., S=/c/Users/...)
    out = out.replace(MSYS_USER_RE, replaceNonUriPathMatch);
    out = out.replace(MSYS_DRIVE_RE, replaceNonUriPathMatch);

    // 4g. macOS / Linux POSIX paths (/Users/..., /private/Users/..., /var/folders/..., /home/..., /tmp/...)
    out = out.replace(POSIX_HOME_RE, replaceNonUriPathMatch);
    out = maskEmbeddedHomes(out, replacePathMatch);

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

    if (hasExtendedHome(serialized, true)) leaks.push('raw_path');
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
  // Stored roots are untrusted. Use only bounded, explicit home paths that
  // require a complete match across whitespace or quotes. Never resolve them.
  const storedRoot = value => {
    if (typeof value !== 'string' || value.length > 4096 || /[\r\n\0]/.test(value) || !/[\s"'`;?&|]/.test(value)) return '';
    return /^(?:(?:\/\/wsl\/[^/]+)?\/(?:home|(?:private\/)?Users|mnt|cygdrive)|(?:[a-z]:|\/[a-z])\/Users)\/[^/]+\//.test(normalizeForMatch(value)) ? value : '';
  };
  const masker = new TrajectoryMasker({
    mode,
    pathsOnly: true,
    noHostContext: true,
    workspace: storedRoot(trajectory.environment?.workspace),
    worktree: storedRoot(trajectory.environment?.worktree),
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
  'service_token',
  'aws_key',
  'slack_token',
  'jwt',
  'email',
  'raw_user_path',
]);

// Detect unmasked personal home / WSL / MSYS2 / Cygwin / macOS temp paths while allowing masked tokens (including with trailing ...)
// Accept complete aliases and literal ellipses, not just an alias prefix.
// A real account can contain punctuation, symbols or Unicode characters.
const USER_END = String.raw`(?=[.,;!)}\]\u3001\u3002\uff01\uff1f]*(?:[\\/"'\s:?#&<>\x60]|$))`;
const RAW_USER = String.raw`(?!user(?:_[0-9a-f]{6,12})?${USER_END})(?!\.{2,}${USER_END})[^\s\\/"'<>|\x60?:;*,)}\]]`;
const UNMASKED_WIN_USER_RE = new RegExp(String.raw`[A-Za-z]:[\\/]+Users[\\/]+${RAW_USER}`, 'iu');
const UNMASKED_DRIVE_USER_RE = new RegExp(String.raw`(?:\/cygdrive|\/mnt)?\/[a-z]\/Users\/${RAW_USER}`, 'iu');
const UNMASKED_POSIX_HOME_RE = new RegExp(String.raw`(?:\/private)?\/(?:home|Users)\/${RAW_USER}`, 'gu');
const UNMASKED_WSL_UNC_RE = /(?:\\{2,4}(?:\?\\{1,2}UNC\\{1,2})?|(?<![A-Za-z0-9_.])\/{0,2})wsl(?:\.localhost|\$)[\\/]+(?!wsl_[0-9a-f]{6,12}(?:\\|\/|\.{2,}|"|'|\s|,|;|\)|\}|\]|$))(?!distro(?:\\|\/|\.{2,}|"|'|\s|,|;|\)|\}|\]|$))([A-Za-z0-9_-](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9_-])?)(?:[\\/]|\.{2,}|"|'|\s|,|;|\)|\}|\]|$)/gi;
const UNMASKED_MACOS_VAR_FOLDERS_RE = /(?:\/private)?\/var\/folders\/(?!tmp(?:_[0-9a-f]{6,12})?(?:\/|\\|\.{2,}|"|'|\s|$))[A-Za-z0-9_-]{2}\/[A-Za-z0-9_=-]{8,}\//g;

// Check both identities independently, even when the other is already masked.
// The serialized input may have more than one layer of JSON escaping.
const WSL_HOME_AUDIT_RE = new RegExp(
  String.raw`(?:\bwsl(?:\.localhost|\$)|[\\/]wsl)${WSL_HOME_PATH}`,
  'gi',
);

function hasRawWslHome(text) {
  for (const match of text.matchAll(WSL_HOME_AUDIT_RE)) {
    if (isReferencePath(text, match.index)) continue;
    const [, distro, user] = match;
    if (!MASKED_DISTRO_RE.test(distro) || !MASKED_USER_RE.test(cleanTrailingPunct(user))) return true;
  }
  return false;
}

function hasExtendedHome(text, ambiguousOnly = false) {
  for (const m of text.matchAll(HOME_NAME_RE)) {
    const span = extendedHomeName(text, m.index, m[1], m[2]);
    if (span && (!ambiguousOnly || span.ambiguous)) return true;
  }
  return false;
}

function hasRawPath(text) {
  if (hasExtendedHome(text)) return true;
  UNMASKED_WSL_UNC_RE.lastIndex = 0;
  UNMASKED_MACOS_VAR_FOLDERS_RE.lastIndex = 0;
  if (UNMASKED_WIN_USER_RE.test(text) || UNMASKED_DRIVE_USER_RE.test(text)
    || UNMASKED_WSL_UNC_RE.test(text) || hasRawWslHome(text)
    || UNMASKED_MACOS_VAR_FOLDERS_RE.test(text)) return true;
  for (const match of text.matchAll(UNMASKED_POSIX_HOME_RE)) {
    if (!isReferencePath(text, match.index)) return true;
  }
  return false;
}

export function auditTrajectory(trajectory, { beforeRemask = trajectory, checkControlBoundaries = false } = {}) {
  const warnings = [];
  let text = '';
  let originalText = '';
  try {
    text = JSON.stringify(trajectory);
    if (beforeRemask !== trajectory) originalText = JSON.stringify(beforeRemask);
  } catch {
    return {
      clean: false,
      hasCritical: true,
      criticalWarnings: [{ kind: 'invalid_json', severity: 'critical', detail: 'Trajectory cannot be serialized' }],
      warnings: [{ kind: 'invalid_json', severity: 'critical', detail: 'Trajectory cannot be serialized' }],
    };
  }

  // A serialized newline can put a word character directly before a credential.
  // Keep the original checks and also test the control boundaries for Worker exports.
  const atBoundaries = s => checkControlBoundaries ? s.replace(/\\(?:[nrtbf]|u00[01][\da-f])/g, ' ') : s;
  const bounded = atBoundaries(text);
  const boundedOriginal = atBoundaries(originalText);
  // A path alias must never hide a credential that was part of a directory name.
  for (const [name, re] of LEAK_CHECK_PATTERNS) {
    if (re.test(text) || re.test(originalText) ||
        (bounded !== text && re.test(bounded)) ||
        (boundedOriginal !== originalText && re.test(boundedOriginal))) {
      warnings.push({ kind: name, severity: 'critical', detail: `Matched credential pattern: ${name}` });
    }
  }

  // Also inspect embedded JSON fragments without rewriting the message.
  const decoded = decodePathSeparators(text);
  if (hasRawPath(text) || (decoded !== text && hasRawPath(decoded))) {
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
