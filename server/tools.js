import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { DATA_DIR } from './settings.js';
import { isCrunchShAvailable, getSharedShClient } from './sh/client.js';
import { buildPolicy, buildCommandEnv } from './sh/policy.js';
import { formatRunOutput } from './sh/gate.js';
import { keyShapeIn, holdsKeysIn, globReachesKeysIn, KEY_NAMES } from './keyfiles.js';
import { dataPath } from './data-root.js';
import { PS_LOOK, READ_ONLY } from './write-cmds.js';
import { codeWrites, inlinePaths, joinedPath, parseCommand, placeWord, PS_FILE_CALL } from './prohibit-match.js';

export { READ_ONLY };

// The app's own data folder (settings with saved API keys, sessions, push keys) is not the AI's to read or write
// (Issue #6), even when the work folder contains it (a work folder set to the home folder), except in FULL:
//   - its key files (server/keyfiles.js: config.json, push.json, equipments/*/env.json, run/, browser-profiles/) are a
//     built-in prohibition (builtin:keys, approvals.js): the warning in every mode, READ refuses without it
//   - a command that names the rest of it is high risk and sensitive (describeForApproval): READ refuses it, ASK and
//     EDIT ask every time (never ALWAYS), FULL lets it through
//   - the file tools refuse it, except in FULL (a session's own turn: approve.full, agent.js), where they may also
//     use it as a folder of their own; a key file then only after the warning's "allow once" (opts.keys)
// The default place (~/.crunch-code) is off limits too when this server keeps its data elsewhere (a test server):
// the keys saved there are the person's.
// Six exceptions: <data folder>/worktrees, where RAID workers do their tasks (each in its own folder,
// and the usual workspace check keeps a worker inside its own), <data folder>/scratch, where each
// session keeps its temporary files (scratch/<session id>, deleted with the session), <data folder>/skills, the
// person's own skills (server/skills/: an AI reads them and runs their scripts; a write there is the built-in
// prohibition builtin:skills, server/skills/guard.js), <data folder>/skill-links, the links a turn gets to them, and
// <data folder>/gamemaster, GameMaster's own work folder (server/gm/host.js: its notes; it writes files only there
// and in its scratch folder, approvals.js fence). Any other session's write there is the built-in prohibition
// builtin:gamemaster (server/gm/folder-guard.js). And <data folder>/partners, the work folders of the CrunchServer
// partners' own sessions (partners/<id>, server/crunch-server/home.js).
// A repository's own .crunch-code/ folder (rules, prohibitions, skills) is an ordinary folder of the repository.
export const DEFAULT_DATA_DIR = path.join(os.homedir(), '.crunch-code');
const sameDir = (a, b) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
export const OFF_LIMITS = sameDir(DATA_DIR, DEFAULT_DATA_DIR) ? [DATA_DIR] : [DATA_DIR, DEFAULT_DATA_DIR]; // (exported so the tests can add stand-in folders)
export const SCRATCH_ROOT = path.join(DATA_DIR, 'scratch');
export const SKILLS_ROOT = path.join(DATA_DIR, 'skills');
export const SKILL_LINKS_ROOT = path.join(DATA_DIR, 'skill-links');
export const GM_ROOT = path.join(DATA_DIR, 'gamemaster');
// a CrunchServer partner's own session works in partners/<id> (server/crunch-server/home.js)
export const PARTNERS_ROOT = path.join(DATA_DIR, 'partners');
export const OFF_LIMITS_EXCEPT = [path.join(DATA_DIR, 'worktrees'), SCRATCH_ROOT, SKILLS_ROOT, SKILL_LINKS_ROOT, GM_ROOT, PARTNERS_ROOT];
const EXCEPTION_NAMES = OFF_LIMITS_EXCEPT.map((p) => path.basename(p));
export const scratchDirOf = (sessionId) => path.join(SCRATCH_ROOT, String(sessionId));

const within = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
// Sh checks lexical paths. A junction under a data-folder exception can
// point back into a key folder. This hint does no filesystem work; only
// checkPlace below decides which paths can be followed.
const EXCEPTION_PATH = new RegExp(String.raw`(?:^|[\\/\s"'=])(?:${EXCEPTION_NAMES.join('|')})[\\/]`, 'i');
export function mayUseDataLink(text, cwd) {
  return /CRUNCH_SCRATCH/i.test(text) || EXCEPTION_PATH.test(text) || (cwd && within(DATA_DIR, cwd));
}
// A shell may apply ".." to the physical directory, while path.resolve
// removes it lexically. Keep both possibilities. Only start following
// links inside scratch, and map a linked DATA_DIR back to its configured name.
export function scratchParentTarget(word, cwd) {
  if (!word?.includes('..')) return null;
  const parts = word.split(/[\\/]/);
  let start = 0, base = cwd;
  for (const [i, part] of parts.entries()) {
    if (part !== '..') continue;
    const dir = placeWord(i === start ? '.' : parts.slice(start, i).join('/'), base);
    if (!dir || (!start && !within(SCRATCH_ROOT, dataPath(DATA_DIR, dir)))) continue;
    const real = realPathSync(dir);
    if (!start && sameDir(dir, real)) continue;
    base = path.dirname(real);
    start = i + 1;
  }
  if (!start) return null;
  const target = path.resolve(base, './' + parts.slice(start).join('/'));
  const root = realPathSync(DATA_DIR);
  return within(root, target) ? path.resolve(DATA_DIR, path.relative(root, target)) : target;
}
// is p (an absolute path) in the data folder, outside its exceptions?
function offLimits(p) {
  return OFF_LIMITS.some((d) => within(d, p)) && !OFF_LIMITS_EXCEPT.some((d) => within(d, p));
}
// Only resolve links for paths that would otherwise get a data-folder exception.
// Map a linked data root back to its configured name before checking the target.
function reachesData(p) {
  if (!OFF_LIMITS.some((d) => within(d, p))) return false;
  if (!OFF_LIMITS_EXCEPT.some((d) => within(d, p))) return true;
  const real = realPathSync(p);
  if (sameDir(p, real)) return false;
  const root = realPathSync(DATA_DIR);
  return offLimits(real) || (within(root, real) && offLimits(path.resolve(DATA_DIR, path.relative(root, real))));
}
// a file a harness writes (Claude Code's Write / Edit, harness/claude.js): in the data folder outside its exceptions,
// by its text or where it really lands (a link)? Asked every time then, except in FULL, as a command naming it is
export const inDataFolder = (p) => offLimits(path.resolve(p)) || offLimits(realPathSync(path.resolve(p)));
// is p (an absolute path) a key file (or in a key folder) of a data folder? → its shape (server/keyfiles.js) or null
export const keyShapeOf = (p) => keyShapeIn(OFF_LIMITS, p);
// a key file, or a folder that holds key files (the data folder itself, equipments/, equipments/<id>/)
const reachesKeys = (p) => !!keyShapeIn(OFF_LIMITS, p) || holdsKeysIn(OFF_LIMITS, p);

// ── does a command reach the data folder? ───────────────────────────────
// First by places: each word of the command that may be a path is made absolute (~, $HOME, %USERPROFILE% and
// $env:USERPROFILE are the home folder; Git Bash's /c/… is C:/…; a relative word from the work folder, from every
// folder a cd / pushd / Set-Location in the line names, and from the home folder when a cd names no folder) and
// checked against OFF_LIMITS. The words inside a quoted command (sh -c "…", node -e "…") are checked the same way. A
// glob is checked against the folders it could match (cat ~/.crunch*/config.json). A word that still holds an
// unknown variable and names the data folder's own name ($D/.crunch-code/config.json) counts too: what the variable
// holds can't be known.
// Then by the data folder's name (.crunch-code, also as a glob .crunch*), where the place can't be read from a word:
// - the name in a word that is not only a path: code (a call, a join, a +, a comma) or a variable;
// - a word that starts with /.crunch-code or \.crunch-code (what is left of a join: homedir() + '/.crunch-code/…');
// - the name in a relative word while the command also names the home folder (homedir, expanduser, $HOME,
//   USERPROFILE, getenv, GetFolderPath, a lone ~ …): Join-Path ~ .crunch-code.
// A word whose every mention of the name goes on into an exception (…/.crunch-code/scratch/<id>, with no ".." after
// it) is the exception, not the data folder: /c/Users/$USER/.crunch-code/scratch/<id>, homedir() + '/.crunch-code/
// scratch/<id>'. So is a repository's own .crunch-code/rules.md, named as a plain relative path from the work folder.
// touchesKeys reads a command the same way for the key files (server/keyfiles.js): a word that names a key file, a
// folder that holds them (the data folder itself, equipments/; not as the folder a cd goes to), or a glob that could
// match one; by the name, the data folder named where the place can't be read and a key file's name in the command.
const HOME_VARS = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%|%HOMEDRIVE%%HOMEPATH%|\$USERPROFILE)(?=[\\/]|$)/i;
const CD_WORDS = /(?:^|[\s;&|(])(?:cd|pushd|chdir|set-location|push-location|sl)\s+(?:(?:\/d|-L|-P|--|-Path|-LiteralPath)\s+)?(?:"([^"]*)"|'([^']*)'|([^\s;&|()]+))/gi;
// a cd that names no folder (bash: the home folder)
const CD_HOME = /(?:^|[\s;&|(])(?:cd|chdir|set-location|sl)\s*(?=$|[;&|)\r\n])/i;
// the default data folder's name, also as a glob (.crunch*). ".crunch" followed by a separator, a space, a quote, a
// comma or the end is a repository's old .crunch/ folder (server/prohibitions.js moves it), not the data folder
const NAME_WORD = /\.crunch(?![\\/\s"'`;&|)<>,]|$)/i;
// a word that is a path and nothing else (letters of any language, digits, _ . ~ : / \ - and a glob's * ?), or
// key=path
const PLAIN_WORD = /^(?:[\p{L}\p{N}_-]+=)?[\p{L}\p{N}_.~:\/\\*?-]+$/u;
// words that name the home folder in code or in a shell
const HOME_WORDS = /home_?dir|expanduser|userprofile|homepath|homedrive|getenv|getfolderpath|specialfolder|\benviron\b|user\.home|(?:path|dir)\.home\b|\$\{?home\b|env:home\b/i;
const HOME_WORDS_CASED = /\bHOME\b|(?:^|[\s(,='"])~(?=$|[\s),;|&'"])/;
const isAbs = (s) => path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s);
// (\ is read as / on every OS: a Windows path in a command run elsewhere is still caught)
function expandWord(word) {
  let s = String(word || '').replace(HOME_VARS, os.homedir()).replace(/\\/g, '/');
  if (process.platform === 'win32') {
    const m = /^\/([a-zA-Z])(?=\/|$)/.exec(s);
    if (m) s = `${m[1]}:${s.slice(2) || '/'}`;
  }
  return s;
}
// the words of a command line (quoted ones whole), and the part after "=" of a word (--out=…)
function commandWords(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/"([^"]*)"|'([^']*)'|([^\s"'`;&|()<>]+)/g)) {
    const w = m[1] ?? m[2] ?? m[3] ?? '';
    if (!w) continue;
    out.push(w);
    const eq = w.indexOf('=');
    if (eq > 0 && eq < w.length - 1) out.push(w.slice(eq + 1));
  }
  return out;
}
// a glob path (absolute) that could match one of the off-limits folders or something inside it
function globReaches(globAbs) {
  const segs = (p) => path.resolve(p).replace(/\\/g, '/').split('/').filter(Boolean);
  const g = String(globAbs).replace(/\\/g, '/').split('/').filter(Boolean);
  const flags = process.platform === 'win32' ? 'i' : '';
  const segRe = (s) => new RegExp(`^${s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, flags);
  // the fixed part before the first wildcard inside an exception (a worktree, a scratch folder, the skills), with no
  // ".." to climb out: everything the glob can match is inside it too (ls <worktree>/src/*.js)
  const lead = String(globAbs).replace(/\\/g, '/').startsWith('/') ? '/' : '';
  const fixed = g.slice(0, g.findIndex((s) => /[*?]/.test(s)));
  const parent = lead + fixed.join('/');
  if (fixed.length && !g.includes('..') && OFF_LIMITS_EXCEPT.some((d) => within(d, parent))) return reachesData(parent);
  return OFF_LIMITS.some((d) => {
    const ds = segs(d);
    if (g.length < ds.length) return false;
    return ds.every((seg, i) => segRe(g[i]).test(seg));
  });
}
// a word that names the data folder by its name only on the way into one of its exceptions
// (…/.crunch-code/scratch/<id>/…, …/.crunch-code/worktrees/…), with no ".." after it: the exception, not the data folder
function exceptOnly(word) {
  const w = String(word || '').replace(/[\\/]+/g, '/').toLowerCase();
  if (/\.crunch[^/\s"'`]*\*/.test(w)) return false; // a glob of the name (.crunch*) can be anything in it
  let seen = false;
  for (const d of OFF_LIMITS) {
    const name = path.basename(d).toLowerCase();
    const tails = OFF_LIMITS_EXCEPT.filter((e) => within(d, e) && !within(e, d)).map((e) => path.relative(d, e).replace(/\\/g, '/').toLowerCase());
    for (let at = w.indexOf(name); at >= 0; at = w.indexOf(name, at + 1)) {
      if (at > 0 && !/[/"'`=\s:;]/.test(w[at - 1])) continue;
      seen = true;
      const rest = w.slice(at + name.length);
      if (!rest.startsWith('/')) return false;
      const tail = tails.find((t) => rest.slice(1) === t || rest.slice(1).startsWith(`${t}/`));
      if (!tail || /(^|\/)\.\.(\/|$)/.test(rest)) return false;
    }
  }
  return seen;
}

// a command line read for places (the rules above). rule: { place(abs, cdTarget) → bool, glob(globAbs) → bool,
// named(src, part, names) → bool: is the name enough? } → the word that matched, or null
function scanCommand(text, cwd, rule, substitute = null) {
  const src = String(text || '');
  // The name fallback must still see the expanded command, even when a
  // token such as @<path> cannot be interpreted as a plain path.
  const namedSrc = substitute ? substitute(src) : src;
  const expand = substitute ? (word) => expandWord(substitute(word)) : expandWord;
  const names = OFF_LIMITS.map((d) => path.basename(d).toLowerCase());
  const bases = [];
  const cdWords = new Set(); // the folders a cd goes to, as written
  if (cwd) bases.push(path.resolve(cwd));
  if (CD_HOME.test(src)) bases.push(os.homedir());
  for (const m of src.matchAll(CD_WORDS)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    cdWords.add(raw);
    const w = expand(raw);
    if (!w || /[$%*?]/.test(w)) continue;
    const linked = scratchParentTarget(w, cwd);
    if (linked) bases.push(linked);
    if (isAbs(w)) bases.push(path.resolve(w));
    else if (cwd) bases.push(path.resolve(cwd, w));
  }
  const nameSaid = NAME_WORD.test(namedSrc);
  const homeSaid = HOME_WORDS.test(namedSrc) || HOME_WORDS_CASED.test(namedSrc);
  // a word without spaces: the data folder named by a variable or by its name (the rules above)
  const byName = (part) => {
    const w = expand(part);
    if (/\$|%[^%\s]+%/.test(w) && names.some((n) => w.toLowerCase().includes(`/${n}`))) return !exceptOnly(w);
    if (!nameSaid || !NAME_WORD.test(w) || exceptOnly(w)) return false;
    if (!PLAIN_WORD.test(w)) return true;
    const bare = w.replace(/^[\p{L}\p{N}_-]+=/u, '');
    if (/^\/\.crunch/i.test(bare) || /^~[^/]/.test(bare)) return true; // a join's remnant; another person's home (~name)
    return homeSaid && !isAbs(bare);
  };
  const byPlace = (word) => {
    const w = expand(word);
    const cdTarget = cdWords.has(word);
    const places = isAbs(w) ? [w] : bases.map((b) => path.join(b, w));
    if (w.includes('..')) {
      for (const base of isAbs(w) ? [null] : bases) {
        const linked = scratchParentTarget(w, base);
        if (linked) places.push(linked);
      }
    }
    for (const p of places) {
      if (/[*?]/.test(p)) {
        if (rule.glob(p)) return true;
        continue;
      }
      if (rule.place(path.resolve(p), cdTarget)) return true;
    }
    return false;
  };
  const io = /\[(?:System\.)?IO\.(?:File|Directory)\]::/i.test(src);
  if (io || bases.some((b) => within(SCRATCH_ROOT, b))) {
    const inline = inlinePaths(src);
    for (const p of inline) if (byPlace(p)) return p;
    if ((io && src.includes('$')) || /\bJoin-Path\b/i.test(src) || (src.includes('..') && /[$%]/.test(src))) {
      try {
        const parsed = parseCommand(src, io || PS_LOOK.test(src) ? 'pwsh' : 'both', cwd, { followVars: true });
        const { varMap } = assignedPaths(parsed);
        for (const p of inline) if (p.startsWith('$') && powerShellPaths(p, parsed).some(byPlace)) return p;
        const joins = new Map();
        for (const u of parsed.units) {
          const p = joinedPath(u, joins);
          if (p && powerShellPaths(p, parsed).some(byPlace)) return p;
          for (const { text } of [...u.args, ...u.redirects.map((r) => r.word)]) {
            if (!text.includes('..')) continue;
            for (const m of text.matchAll(KEY_VAR_RE)) {
              for (const val of varMap.get((m[1] || m[2]).toLowerCase()) || []) {
                if (byPlace(text.replace(m[0], () => val))) return text;
              }
            }
          }
        }
      } catch {
        return src;
      }
    }
  }
  for (const word of commandWords(src)) {
    if (byPlace(word)) return word;
    // the words of a quoted command, and the paths inside code (readFileSync('C:/…/config.json'))
    const parts = /\s/.test(word) ? word.split(/\s+/).filter(Boolean) : [word];
    for (const part of parts) {
      if (byName(part) && rule.named(namedSrc, part, names)) return part;
      if (part !== word && byPlace(part)) return part;
      if (PLAIN_WORD.test(part)) continue;
      for (const piece of part.split(/[\s"'`;&|()<>,+=[\]]+/)) if (piece && piece !== part && byPlace(piece)) return piece;
    }
  }
  return null;
}
// A literal selector such as \.crunch-line looks like a path after slash
// normalization. Only discount distinct identifiers, never paths or globs.
function dataName(_src, part, names) {
  // A quoted argument inside -Command still has its pair of quotes here.
  const word = /^(['"])(.*)\1$/.exec(part)?.[2] ?? part;
  return word.toLowerCase().split('|').some((s) => {
    if (!/^(?:\\*\.)?[\w-]+$/.test(s)) return true;
    const id = s.replace(/^\\+/, '');
    return names.some((n) => n.startsWith(id) || id.startsWith(n));
  });
}
export function touchesDataDir(text, cwd = null, scratch = null) {
  const rule = { place: reachesData, glob: globReaches, named: dataName };
  if (scanCommand(text, cwd, rule)) return true;
  // Resolve roots as for op.vars. Expand after splitting the command, so
  // spaces in the session path cannot split a linked target into two words.
  if (!scratch || !/CRUNCH_SCRATCH/i.test(text)) return false;
  const root = path.resolve(String(scratch));
  const variable = /\$(?:\{(?:env:)?CRUNCH_SCRATCH\}|(?:env:)?CRUNCH_SCRATCH\b)|%CRUNCH_SCRATCH%/gi;
  return !!scanCommand(text, cwd, rule, (word) => word.replace(variable, () => root));
}
// Does a parsed command (prohibit-match.js parseCommand, or future crunch-sh AST) reach a key file?
// Exported so approvals.js keyHit can parse once and pass the parsed command directly.
const KEY_CD_PROGS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl']);
// Include the physical cwd for commands following "cd link/..". Keep the
// original units for shells which use the logical cwd (and for other checks).
export function scratchParsed(parsed) {
  const extra = [], code = [];
  let logical, physical;
  for (const u of parsed?.units || []) {
    const alt = physical && u.cwd && sameDir(u.cwd, logical) ? physical : null;
    if (alt) {
      extra.push({ ...u, cwd: alt });
      for (const o of parsed.opaque || []) {
        if (o.code && o.cwd === u.cwd && u.args.some((a) => a.text === o.text)) code.push({ ...o, cwd: alt });
      }
    }
    if (!KEY_CD_PROGS.has(u.prog) && u.prog !== 'push-location') continue;
    const args = u.args.filter((a) => !/^(\/d|-L|-P|--|-Path|-LiteralPath)$/i.test(a.alt));
    const target = args.length === 1 ? args[0].text : '';
    logical = placeWord(target, u.cwd);
    physical = logical && (scratchParentTarget(target, alt || u.cwd) || (alt && placeWord(target, alt)));
  }
  return extra.length ? { ...parsed, units: parsed.units.concat(extra), opaque: (parsed.opaque || []).concat(code) } : parsed;
}
const KEY_VAR_RE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g;
const literalScript = (a) => a.ps && /^\$\w+\s*=\s*@'[ \t]*\r?\n/.test(a.src) && /\n'@$/.test(a.src) && a.vals?.[0]?.text;
const fromMount = (text) => text.replace(/(^|[\s"'=])\/mnt\/([a-zA-Z])\//g, '$1$2:/');

// A Windows host and a WSL script can spell the same session path with
// different drive prefixes. Check only local drive paths in literal
// assignments. Never infer an exception from a folder name alone.
function sessionKeyPaths(parsed, scratch) {
  if (process.platform !== 'win32' || !scratch || !/^[a-z]:[\\/]/i.test(scratch)) return null;
  const root = path.resolve(scratch);
  if (!sameDir(path.dirname(root), SCRATCH_ROOT) || !parsed.assigns?.some(literalScript)) return null;
  const safe = new Set();
  // Only inspect existing entries below this session. An unresolved link
  // or lookup error cannot establish that a new target stays here.
  const verified = new Set();
  const active = (p) => {
    const abs = dataPath(DATA_DIR, p);
    if (!within(root, abs)) return false;
    try {
      if (!verified.has(root)) {
        if (!fsSync.lstatSync(SCRATCH_ROOT).isDirectory() || !fsSync.lstatSync(root).isDirectory()) return false;
        verified.add(root);
      }
      let at = root;
      for (const segment of path.relative(root, abs).split(path.sep).filter(Boolean)) {
        at = path.join(at, segment);
        if (verified.has(at)) continue;
        const entry = fsSync.lstatSync(at, { throwIfNoEntry: false });
        if (!entry) return true;
        if (entry.isSymbolicLink()) return false;
        verified.add(at);
      }
      return true;
    } catch {
      return false;
    }
  };
  for (const a of parsed.assigns || []) {
    const code = literalScript(a);
    if (!code || !code.includes('/mnt/')) continue;
    const mount = /^(?:export[ \t]+)?([a-zA-Z_]\w*)=(["']?)(\/mnt\/[a-zA-Z]\/[\p{L}\p{N}_.~/-]+)\2[ \t]*\r?$/mu.exec(code);
    if (!mount) continue;
    const [, name, , value] = mount;
    const dir = path.resolve(fromMount(value));
    if (!within(root, dataPath(DATA_DIR, dir))) {
      if (reachesKeys(dir)) return { word: value };
      continue;
    }
    // Reuse the shell parser for cd, relative names, links and redirects.
    // This parse has no session variables and cannot recurse into this check.
    const shell = fromMount(code);
    const inner = parseCommand(shell, 'posix', null, { followVars: true });
    const hit = touchesKeysFromParsed(inner, shell, null, { namesChecked: true });
    if (hit) return hit;
    const bindings = inner.assigns.filter((v) => v.names.includes(name));
    if (bindings.length !== 1 || !bindings[0].sure || inner.opaque.some((o) => !o.line && !o.code)
      || /(?:^|[\\/\s"'=])\.\.(?=[\\/\s"';]|$)/.test(code) || !active(dir)) continue;
    const binding = bindings[0].vals[bindings[0].names.indexOf(name)];
    if (!binding || !sameDir(binding.text, dir) || new RegExp(`\\$\\{${name}\\b(?!\\})`).test(code)) continue;
    const use = new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)([^\\s"'\x60;|&)]*)`, 'g');
    if ([...code.matchAll(use)].every(([, tail]) => !tail || (/^\/[\p{L}\p{N}_./-]+$/u.test(tail) && active(path.join(dir, tail))))) safe.add(value);
  }
  // A variable expansion may also insert the session root itself into a
  // quoted script. Remove only those whole words from name-only guesses.
  const session = root.replaceAll('\\', '/');
  if (OFF_LIMITS.length > 1 && parsed.assigns?.some((a) => a.vals?.some((v) => v?.text === session)) && active(root)) safe.add(session);
  if (!safe.size) return null;
  const words = [...safe].map((s) => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(^|[\\s"'=(])(?:${words.join('|')})(?=$|[\\s"';,)])`, 'g');
  return { names: (s) => s.replace(re, '$1_') };
}
// Only trust a fresh child of the session root. Follow simple path
// bindings in the decoded PowerShell prefix, never arbitrary output.
function isolatedDataSetup(parsed, a, src) {
  const root = parsed.vars?.get?.('CRUNCH_SCRATCH');
  if (!root || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(root)) || !sameDir(path.dirname(root), SCRATCH_ROOT)) return false;
  const body = parsed.units.find((u) => /^(pwsh|powershell)$/.test(u.prog) && u.args.at(-1)?.text.includes(a.src))?.args.at(-1).text || src;
  const at = body.indexOf(a.src);
  if (at < 0 || !new RegExp(`^\\s*\\$${a.names[0]}\\s*\\|`, 'i').test(body.slice(at + a.src.length))) return false;
  const roots = new Set(['env:crunch_scratch']);
  let fresh = false;
  for (const line of body.slice(0, at).split(/[;\n]/)) {
    const s = line.trim().toLowerCase();
    if (!s || /^if \(!\$\w+ -or !\[system\.io\.path\]::ispathfullyqualified\(\$\w+\)\) \{ throw '[^']+' \}$/.test(s)
      || /^if \(\(split-path -leaf \$\w+\) -ne '[\w-]+'\) \{ throw '[^']+' \}$/.test(s)) continue;
    const bind = /^\$((?:env:)?\w+)\s*=\s*(.+)$/.exec(s);
    if (!bind || bind[1] === 'env:crunch_scratch') return false;
    const [, name, value] = bind;
    const from = /^\$([\w:]+)$/.exec(value) || /^\(resolve-path -literalpath \$(\w+)\)\.path$/.exec(value);
    if (name === 'env:crunch_data_dir') {
      const join = /^join-path \$([\w:]+) \('[\w-]+' \+ \[guid\]::newguid\(\)\.tostring\('n'\)\)$/.exec(value);
      if (!join || !roots.has(join[1]) || fresh) return false;
      fresh = true;
    } else if (from && roots.has(from[1])) roots.add(name);
    else if (!roots.has(name) && (/^(['"])[\w-]+\1$/.test(value) || (fresh && value === '$env:crunch_data_dir'))) continue;
    else return false;
  }
  if (!fresh) return false;
  try {
    return fsSync.lstatSync(SCRATCH_ROOT).isDirectory() && fsSync.lstatSync(root).isDirectory();
  } catch {
    return false;
  }
}

// A field in a local record is not a path operand. If the record or
// the field escapes to an unknown consumer, keep the warning.
function localDataField(code) {
  const field = /\bconst\s+(\w+)\s*=\s*\{[^{};]*?\b(\w+)\s*:\s*process\.env\.CRUNCH_DATA_DIR\s*[,}]/.exec(code);
  if (!field || code.split('process.env.CRUNCH_DATA_DIR').length !== 2) return false;
  const end = code.indexOf('}', field.index);
  if (end < 0 || !/^\s*;/.test(code.slice(end + 1))) return false;
  const rest = code.slice(0, field.index) + '\n' + code.slice(field.index + field[0].length);
  const uses = rest.replace(new RegExp(`^\\s*console\\.log\\(JSON\\.stringify\\(${field[1]}\\)\\);?\\s*$`, 'gm'), '');
  return !new RegExp(`\\b${field[1]}\\b(?!\\.(?!${field[2]}\\b)\\w+\\b(?!\\s*\\())`).test(uses);
}

// In a literal script, the dot in process.env.CRUNCH_* is a member
// operator. Do not turn the variable holding that script into a data
// directory just because the outer -Command argument refers to it.
function assignmentNamesData(a, session, parsed, command) {
  const code = literalScript(a);
  const src = code && session ? session.names(a.src) : a.src;
  if (!NAME_WORD.test(src) || exceptOnly(src)) return false;
  if (!code) return true;
  // A data root passed to an unknown consumer is still ambiguous. In
  // particular, a local binding can later supply a file operation.
  const rest = src.replace(/\bprocess\.env\.CRUNCH_\w+(?=\s*[,});])/g, (member, at) => {
    if (!member.endsWith('.CRUNCH_DATA_DIR')) return '';
    if (!/:\s*$/.test(src.slice(0, at))) return member;
    return localDataField(code) || isolatedDataSetup(parsed, a, command) ? '' : member;
  });
  // Keep real paths, composed paths and possible file operations in the
  // conservative check. The original words still go through checkPlace.
  return NAME_WORD.test(rest) || KEY_NAMES.test(code) || codeWrites(code)
    || /\b(?:fs|read\w*|open\w*|stat\w*|access\w*|chdir|glob(?:Sync)?|realpath\w*)\s*[.(]/i.test(code);
}
// Consider all assigned values. They can add a possible target but cannot
// discharge a warning for an unresolved command.
function assignedPaths(parsed, session = null, command = '') {
  const varMap = new Map(), dataVars = new Set();
  for (const a of parsed?.assigns || []) {
    a.names.forEach((n, k) => {
      const low = n.toLowerCase();
      const v = a.vals?.[k];
      if (v?.text) varMap.set(low, [...(varMap.get(low) || []), v.text]);
      if (assignmentNamesData(a, session, parsed, command)) dataVars.add(low);
    });
  }
  return { varMap, dataVars };
}
// Add candidates for a single PowerShell path prefix. Use only values the
// shell parser already collected, including its validated session folders.
export function powerShellPaths(word, parsed, known = null) {
  const paths = [word];
  if (!word.startsWith('$')) return paths;
  const head = word.split(/[\\/]/, 1)[0];
  const name = head.slice(1).replace(/^\{([^{}]+)\}$/, '$1').toLowerCase();
  const values = name === 'env:crunch_scratch' ? [parsed.vars?.get?.('CRUNCH_SCRATCH')] : (known || assignedPaths(parsed).varMap).get(name);
  for (const value of values || []) if (value) paths.push(value + word.slice(head.length));
  return paths;
}
export function touchesKeysFromParsed(parsed, text, cwd = null, { namesChecked = false, scratch = null } = {}) {
  const src = String(text || '');
  const names = OFF_LIMITS.map((d) => path.basename(d).toLowerCase());
  const nameSaid = NAME_WORD.test(src);
  const homeSaid = HOME_WORDS.test(src) || HOME_WORDS_CASED.test(src);
  let holder = false;

  let realRoots;
  const classify = (roots, abs, allowHolder) => {
    if (keyShapeIn(roots, abs)) return true;
    if (allowHolder && holdsKeysIn(roots, abs)) {
      holder = true;
      return true;
    }
    return false;
  };
  const checkPlace = (abs, allowHolder) => {
    if (classify(OFF_LIMITS, abs, allowHolder)) return true;
    // A short spelling of an exception must still be checked for links
    // into a key folder. It does not grant a data-folder exception.
    const mapped = dataPath(DATA_DIR, abs, EXCEPTION_NAMES);
    if (!OFF_LIMITS_EXCEPT.some((root) => within(root, abs) || within(root, mapped))) return false;
    realRoots ??= OFF_LIMITS.map(realPathSync);
    return classify(realRoots, realPathSync(abs), allowHolder);
  };
  const session = src.includes('\n') && /\/mnt\/|CRUNCH_SCRATCH/i.test(src) && sessionKeyPaths(parsed, scratch || parsed?.vars?.get?.('CRUNCH_SCRATCH'));
  if (session?.word) return session;
  const checkWord = (raw, baseCwd, allowHolder, concreteOnly = false) => {
    const s = String(raw || '').trim();
    if (!s) return false;
    let w = expandWord(s);
    if (/[*?]/.test(w)) {
      const p = isAbs(w) ? w : baseCwd ? path.join(baseCwd, w) : null;
      if (p && globReachesKeysIn(OFF_LIMITS, p)) return true;
    }
    const placed = placeWord(s, baseCwd);
    if (placed && checkPlace(placed, allowHolder)) return true;
    const linked = scratchParentTarget(w, baseCwd);
    if (linked && (checkPlace(linked, allowHolder) || (/[*?]/.test(linked) && globReachesKeysIn(OFF_LIMITS, linked)))) return true;
    if (!/[*?]/.test(w) && isAbs(w) && checkPlace(path.resolve(w), allowHolder)) return true;
    // A negative Sh result already covers name-only guesses. Supplement it
    // with concrete targets (including expanded variables and links) only.
    if (namesChecked || concreteOnly) return false;
    if (session && w.includes('\n')) w = session.names(w);
    // Variable / name reference to a data folder outside exceptions
    if (/\$|%[^%\s]+%/.test(w) && names.some((n) => w.toLowerCase().includes(`/${n}`) || w.toLowerCase().endsWith(n))) {
      if (!exceptOnly(w) && (KEY_NAMES.test(src) || allowHolder)) return true;
    }
    if (nameSaid && NAME_WORD.test(w) && !exceptOnly(w) && KEY_NAMES.test(src)) {
      if (!PLAIN_WORD.test(w)) return true;
      const bare = w.replace(/^[\p{L}\p{N}_-]+=/u, '');
      if (/^\/\.crunch/i.test(bare) || /^~[^/]/.test(bare) || (homeSaid && !isAbs(bare))) return true;
    }
    return false;
  };

  // Track variables assigned a data-dir / key-path reference in this command (e.g. $dc = "$h\.crunch-code"; Get-Content "$dc\config.json")
  parsed = scratchParsed(parsed);
  // Sh returns the expanded words but no session-variable map. A file
  // call in the original text can still refer directly to this root.
  if (scratch && !parsed.vars && /CRUNCH_SCRATCH/i.test(src)) {
    parsed = { ...parsed, vars: new Map([['CRUNCH_SCRATCH', scratch]]) };
  }
  const { varMap, dataVars } = assignedPaths(parsed, session, src);
  const joins = new Map();
  // A script passed down a pipeline or through a method call can be the
  // first word of a unit, not an argument of the outer shell.
  const scripts = new Map();
  const scanned = new Set();
  for (const a of parsed.assigns || []) {
    const code = literalScript(a);
    if (!code) continue;
    const name = a.names[0].toLowerCase();
    if (!scripts.has(name)) scripts.set(name, []);
    scripts.get(name).push(code);
  }

  for (const u of parsed?.units || []) {
    if (u.funcDecl) continue;
    const isCd = KEY_CD_PROGS.has(u.prog);
    const baseCwd = u.cwd || (cwd ? path.resolve(cwd) : null);
    if (scripts.size && !u.assign) {
      const inputs = [u.first, ...(u.pipeFrom || []), ...u.args.flatMap((a) => [a.text, ...(a.subs || [])])];
      for (const input of inputs) {
        const variable = /^\$(\w+)(?=$|\.\w+\b)/.exec(input?.trim())?.[1]?.toLowerCase();
        if (!scripts.has(variable)) continue;
        const key = variable + '\0' + baseCwd;
        if (scanned.has(key)) continue;
        scanned.add(key);
        for (const code of scripts.get(variable)) {
          for (const p of [...inlinePaths(code), ...commandWords(code)]) {
            if (checkWord(p, baseCwd, true, true)) return { word: p, holder };
            // A literal mount can be used directly, without an export.
            if (process.platform === 'win32' && p.startsWith('/mnt/')
              && checkWord(fromMount(p), null, true, true)) return { word: p, holder };
          }
          if (dataVars.has(variable) && (KEY_NAMES.test(code) || /\bprocess\.env\.CRUNCH_DATA_DIR\b/.test(code))) return { word: input, holder: true };
        }
      }
    }
    const joined = joinedPath(u, joins);
    if (joined) {
      const inData = baseCwd && within(DATA_DIR, dataPath(DATA_DIR, baseCwd));
      for (const p of powerShellPaths(joined, parsed, varMap)) {
        if ((inData || isAbs(expandWord(p))) && checkWord(p, baseCwd, !!inData || !u.assign, !inData)) return { word: joined, holder };
      }
      // Retain the literal join for a later use, even when the command
      // starts in a project directory. Do not substitute command output.
      const name = u.assign && /^\$(\w+)(?:=|$)/.exec(u.first)?.[1]?.toLowerCase();
      if (name && !joined.includes('\0')) varMap.set(name, [...(varMap.get(name) || []), joined]);
    }
    // For PowerShell `$x = <rhs>`, inspect rhs words (e.g. `$d = Get-Content config.json`).
    // A pure path assignment (`$dc = '<data>'`) does not itself read keys (allowHolder = false);
    // its variable is still tracked in varMap/dataVars for any command that uses it.
    let assignCmd = false;
    let argWords = isCd ? [] : u.args || [];
    if (u.assign) {
      const right = u.args[0] && u.args[0].alt === '=' ? u.args.slice(1) : u.args || [];
      assignCmd = right.length > 1 && !right[0].quoted && !/^\$|^@|^\u0000/.test(right[0].text);
      argWords = assignCmd ? right.slice(1) : [];
    }
    const allowHolder = !isCd && (!u.assign || assignCmd);
    const words = [
      ...argWords,
      ...(u.redirects || []).map((r) => r.word),
    ];
    for (const w of words) {
      for (const form of [w.text, w.alt]) {
        if (!form) continue;
        // Check a single literal predicate by its full path. The outer
        // argument would otherwise look like an unresolved data root.
        const operand = (u.prog === 'pwsh' || u.prog === 'powershell')
          && /^(?:return\s+)?\[(?:System\.)?IO\.(?:File|Directory)\]::Exists\(\s*"(\$HOME[\\/][\p{L}\p{N}_. \\/-]+)"\s*\)$/iu.exec(form);
        if (checkWord(operand?.[1] || form, baseCwd, allowHolder)) return { word: form, holder };
        // Expand --flag=value
        const eq = form.indexOf('=');
        if (eq > 0 && eq < form.length - 1 && checkWord(form.slice(eq + 1), baseCwd, allowHolder)) return { word: form, holder };
        // Expand assigned variables in the word
        if (/[$%]/.test(form)) {
          for (const m of form.matchAll(KEY_VAR_RE)) {
            const vn = (m[1] || m[2] || '').toLowerCase();
            if (!namesChecked && dataVars.has(vn) && (allowHolder || KEY_NAMES.test(form))) return { word: form, holder: true };
            for (const val of varMap.get(vn) || []) {
              const expanded = form.replace(m[0], () => val);
              if (checkWord(expanded, baseCwd, allowHolder)) return { word: form, holder };
              // One more literal prefix, e.g. a path assigned from a
              // mounted directory. Never recursively evaluate a variable.
              if (/^\$\{?\w+\}?[\\/]/.test(expanded)) {
                for (const p of powerShellPaths(expanded, parsed, varMap).slice(1)) {
                  if (checkWord(p, baseCwd, allowHolder, true)) return { word: form, holder };
                }
              }
            }
          }
        }
      }
    }
  }

  // Opaque regions (node -e, python -c, executable heredocs, variable commands)
  const fallbackBase = cwd ? path.resolve(cwd) : null;
  // A POSIX parse or an older Sh can retain the assignment but omit
  // the .NET invocation. Inspect just its literal operands in that case.
  if (PS_FILE_CALL.test(src) && !parsed.opaque?.some((o) => o.prog === 'pwsh' && o.code)) {
    for (const code of parsed.psFileSources || [src]) {
      for (const p of inlinePaths(code)) {
        if (powerShellPaths(p, parsed, varMap).some((s) => checkWord(s, fallbackBase, true, true))) return { word: p, holder };
      }
    }
  }
  for (const o of (parsed && parsed.opaque) || []) {
    const baseCwd = o.cwd || fallbackBase;
    if (o.code && baseCwd && (o.prog === 'pwsh' || within(DATA_DIR, dataPath(DATA_DIR, baseCwd)))) {
      for (const p of inlinePaths(o.fileCode ?? o.text)) {
        const paths = o.prog === 'pwsh' ? powerShellPaths(p, parsed, varMap) : [p];
        if (paths.some((s) => checkWord(s, baseCwd, true))) return { word: p, holder };
      }
    }
    for (const word of commandWords(o.text)) {
      if (checkWord(word, baseCwd, true)) return { word, holder };
      const parts = /\s/.test(word) ? word.split(/\s+/).filter(Boolean) : [word];
      for (const part of parts) {
        if (part !== word && checkWord(part, baseCwd, true)) return { word: part, holder };
        if (PLAIN_WORD.test(part)) continue;
        for (const piece of part.split(/[\s"'`;&|()<>,+=[\]]+/)) {
          if (piece && piece !== part && checkWord(piece, baseCwd, true)) return { word: piece, holder };
        }
      }
    }
  }
  return null;
}

// does a command reach a key file (server/keyfiles.js)? → { word, holder } (holder: it named a folder that holds key
// files, not a key file itself), or null
export function touchesKeys(text, cwd = null, opts = {}) {
  const src = String(text || '');
  if (!src) return null;
  try {
    const parsed = parseCommand(src, opts.dialect || 'both', cwd || null, { followVars: true, vars: opts.vars || null });
    return touchesKeysFromParsed(parsed, src, cwd || null);
  } catch {
    let holder = false;
    const word = scanCommand(src, cwd, {
      place: (p, cdTarget) => {
        if (keyShapeIn(OFF_LIMITS, p)) return true;
        if (!cdTarget && holdsKeysIn(OFF_LIMITS, p)) return (holder = true);
        return false;
      },
      glob: (g) => globReachesKeysIn(OFF_LIMITS, g),
      named: (s) => KEY_NAMES.test(s),
    });
    return word ? { word, holder } : null;
  }
}
// the real place of a path (links followed; a path that does not exist yet: through its nearest existing parent)
export function realPathSync(abs) {
  let cur = path.resolve(abs);
  const rest = [];
  for (;;) {
    try {
      return path.join(fsSync.realpathSync.native(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(abs);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}
// what a file tool's call shows in the LOG (tool.call): a write to a key file without what it writes
export function hideKeyArgs(file, args, workspace) {
  if (!file || !args || typeof args !== 'object') return args;
  const abs = path.resolve(workspace || '.', String(file));
  if (!keyShapeIn(OFF_LIMITS, abs) && !keyShapeIn(OFF_LIMITS, realPathSync(abs))) return args;
  const out = { ...args };
  for (const k of ['content', 'old_string', 'new_string', 'new_source', 'edits']) if (k in out) out[k] = '(not shown: a key file)';
  return out;
}

// Stop a command and everything it started (Issue #1). A shell command runs under cmd.exe / sh, and
// killing only that leaves its children running (a dev server, npm test's workers).
// For `crunch-sh wrap` children on Windows, terminating the wrapper closes its Job Object handle
// (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) and reaps the full tree including detached grandchildren;
// non-wrapped children fall back to `taskkill /T /F` (Windows) or process-group signaling (Unix).
export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    if (child._crunchWrapped) {
      try {
        process.kill(child.pid);
        return;
      } catch {
        /* fall through to taskkill */
      }
    }
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // the group is gone already
    }
  }, 2000).unref();
}

// Workspace tools. Everything is confined to the workspace root.
// Read-only tools run freely; write_file / edit_file / run_command need the user's approval
// (see approvals.js and the BOSS ENCOUNTER in the client).
export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List the entries of a directory inside the workspace.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Workspace-relative path. Defaults to ".".' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file inside the workspace. Returns numbered lines.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          offset: { type: 'integer', description: '1-based first line. Defaults to 1.' },
          limit: { type: 'integer', description: 'Maximum lines to return. Defaults to 400.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search workspace files with a JavaScript regular expression. Returns path:line: text matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Regular expression.' },
          path: { type: 'string', description: 'Workspace-relative directory to search. Defaults to ".".' },
          max_results: { type: 'integer', description: 'Defaults to 50.' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file inside the workspace. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          content: { type: 'string', description: 'Full file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace one exact, unique occurrence of old_string with new_string in a workspace file. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          old_string: { type: 'string', description: 'Exact text to replace; must occur exactly once.' },
          new_string: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in the workspace root and return its combined output and exit code. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command line to run.' },
          timeout_ms: { type: 'integer', description: 'Defaults to 60000, max 300000.' },
        },
        required: ['command'],
      },
    },
  },
];

// The two tools behind the equipment a session wears (server/equipments/): only sent when something is
// equipped. The equipped tools themselves stay out of the tool list (they are many, and they would make
// every request heavier): the AI reads a short listing, asks for a tool's parameters, then runs it.
export const EQUIP_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'equipment_tools',
      description: 'Show the tools of your equipment with their parameters. Give an equipment id, a word to search for, or both.',
      parameters: {
        type: 'object',
        properties: {
          equipment: { type: 'string', description: 'Equipment id from the equipped list (optional).' },
          query: { type: 'string', description: 'A word in the tool name or description (optional).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'use_equipment',
      description: 'Run one equipment tool. The user approves it first.',
      parameters: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: 'The tool as "<equipment>/<tool>", e.g. "github/create_issue".' },
          arguments: { type: 'object', description: 'The tool arguments, following the parameters equipment_tools showed.' },
        },
        required: ['tool'],
      },
    },
  },
];

// tools that change the machine; each call waits for the user's decision
const MUTATING = new Set(['write_file', 'edit_file', 'run_command', 'use_equipment']);
export const needsApproval = (name) => MUTATING.has(name);

// commands that get the "hold to parry" treatment and never an "always allow"
// High-risk commands (they ask every time and never ride on "always"). A list, so it errs on the side of
// asking: deleting trees in sh / cmd / PowerShell (and their short aliases), wiping disks and partitions,
// throwing away git history or uncommitted work, running code fetched from the net, stopping the machine.
const DANGER = new RegExp(
  [
    String.raw`\brm\s+-[a-z]*[rf]`, // rm -rf, rm -r, rm -f
    String.raw`\b(del|erase)\b[^\n|&;]*\s\/[sqf]\b`, // del /s /q … (the switches may come last)
    String.raw`\b(rd|rmdir)\b`, // rd /s, rmdir (any form)
    String.raw`\b(ri|rm|rmdir|del|erase|rd|remove-item)\b[^\n|&;]*\s-(r|re|rec|recu|recur|recurs|recurse|fo|for|forc|force)\b`, // PowerShell aliases, -r / -fo prefixes
    String.raw`(^|[;&|(]\s*)format(\.com)?\s+`, // format as a command (format D:), not the word in npm run format:check
    String.raw`\b(format-volume|clear-disk|remove-partition|initialize-disk|diskpart|mkfs\S*)\b`,
    String.raw`\bdd\s+if=`,
    String.raw`>\s*\/dev\/(sd|nvme|disk)`,
    String.raw`\b(cipher\s+\/w|vssadmin\b.*\bdelete|wbadmin\b.*\bdelete|reg\s+delete|bcdedit|takeown)\b`,
    String.raw`\b(shutdown|reboot|halt|poweroff|stop-computer|restart-computer)\b`,
    String.raw`\bgit\s+push\b[^\n]*(--force|--mirror|--delete|\s-f\b|\s\+\S)`, // force, mirror, delete, +refspec
    String.raw`\bgit\s+reset\s+--hard`,
    String.raw`\bgit\s+clean\s+-[a-z]*f`,
    String.raw`\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)`, // throw away every uncommitted change
    String.raw`\bgit\s+(branch\s+-D|stash\s+(drop|clear)|filter-branch|update-ref\s+-d)\b`,
    // (a download piped into sh / node / python…: runsDownloadedCode below)
    String.raw`\b(iex|invoke-expression)\b`,
    String.raw`\bfind\b[^\n]*\s-delete\b`,
    String.raw`\bxargs\b[^\n]*\brm\b`,
    // changing who may read or write files: chmod (+x too), chown, ACLs, icacls's switches that change them
    String.raw`\b(chmod|chown|chgrp|setfacl|chattr|cacls|xcacls|set-acl)\b`,
    String.raw`\bicacls\b[^\n|&;]*\s\/{1,2}(grant|deny|setowner|reset|remove|inheritance|setintegritylevel|restore|substitute)`,
    String.raw`:\(\)\s*\{[^}]*\};\s*:`, // fork bomb
  ].join('|'),
  'i',
);

// ── a download piped into a program that runs what it reads ──────────────
// High risk only when the program after the pipe reads its input as a program: "| sh", "| bash -s",
// "| node", "| python -", "| powershell". With the code or a script given as an argument ("| node -e …",
// "| python -c …", "| node file.js", "| python -m json.tool"), the download is only data: normal risk.
const FETCH_CMD = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i;
const RUNS_INPUT = /^(sh|bash|zsh|dash|ksh|fish|python[\d.]*|py|node|nodejs|deno|bun|ruby|perl|php|pwsh|powershell)$/;
// per program: options that take the code from the next argument, and options that take some other value
const CODE_OPTS = {
  sh: /^-[a-z]*c[a-z]*$/,
  python: /^(-[a-z]*[cm]|--command)$/i,
  node: /^(-e|--eval|-p|--print)$/,
  ruby: /^-[a-z]*e$/i,
  php: /^(-r|-f)$/,
  pwsh: /^-(c|co|com|comm|comma|comman|command|f|fi|fil|file|e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/i,
};
const VALUE_OPTS = {
  sh: /^[-+][oO]$/,
  python: /^-[WXQ]$/,
  node: /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--title|--input-type)$/,
  ruby: /^-[Ir]$/,
  php: /^-[cdz]$/,
  pwsh: /^-(ex|ep|executionpolicy|wd|workingdirectory|of|outputformat|if|inputformat|w|windowstyle|v|version|configurationname|settingsfile|psconsolefile)$/i,
};
const familyOf = (p) => (/^(sh|bash|zsh|dash|ksh|fish)$/.test(p) ? 'sh' : /^(python[\d.]*|py)$/.test(p) ? 'python' : /^(node|nodejs|deno|bun)$/.test(p) ? 'node' : /^(ruby|perl)$/.test(p) ? 'ruby' : p === 'php' ? 'php' : 'pwsh');
const progName = (tok) => path.basename(String(tok || '').replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();

// does this program, with these arguments, read its standard input as a program?
function readsInputAsCode(prog, args) {
  const fam = familyOf(prog);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-' || (fam === 'sh' && a === '-s')) return true; // "read the program from the input"
    if (a === '--') continue;
    if (CODE_OPTS[fam].test(a)) return args[i + 1] === '-'; // the code is the next argument (unless it is "-")
    if (VALUE_OPTS[fam].test(a)) {
      i++;
      continue;
    }
    if (/^[-+]/.test(a)) continue; // another option
    return false; // a script file or a command as an argument
  }
  return true; // no script and no code: the program reads its input
}

export function runsDownloadedCode(command) {
  const text = String(command || '');
  const m = FETCH_CMD.exec(text);
  if (!m) return false;
  // every program after a single | that follows the download
  const rest = text.slice(m.index);
  const pipes = /(?<!\|)\|&?(?!\|)([^|;&\n)]*)/g;
  let p;
  while ((p = pipes.exec(rest))) {
    const words = (p[1].match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, '$2'));
    let i = 0;
    // sudo, env and assignments before the program
    while (i < words.length && (/^(sudo|env|command|exec|nohup|time)$/i.test(words[i]) || /^-/.test(words[i]) || /^\w+=/.test(words[i]))) i++;
    const prog = progName(words[i]);
    if (RUNS_INPUT.test(prog) && readsInputAsCode(prog, words.slice(i + 1))) return true;
  }
  return false;
}

// ── "always" for a command: by the command's head ────────────────────────
// ALWAYS on a command allows later commands with the same head (approvals.js). The head of a command:
//   - the program and its first argument; an argument that is a path or a URL is cut after its last /
//     (node scripts/check.js → "node scripts/", git status → "git status", npm test → "npm test")
//   - when the first argument is an option (-…): the words up to the first one that is not an option
//     (curl -s http://h/api/usage → "curl -s http://h/api/", node --check scripts/a.js → "node --check scripts/",
//     ls -la → "ls -la"); an option known to take a value keeps it and the search goes on
//     (curl -s -d @file https://x/up → "curl -s -d @file https://x/")
//   - environment settings in front stay in it (CHECK_LIVE=1 node scripts/x.js → "CHECK_LIVE=1 node scripts/")
//   - a part that is only NAME=value, with no program, has no head (S=/x/y; ls $S → "ls"), except a name that
//     changes what the programs after it do (PATH=…, CDPATH=…, a name already in the environment: see STEERING_VARS)
//   - a program that runs the command after it (timeout, env, nice, nohup, time, exec, command, sudo, doas, start,
//     call, runas, watch, npx, npm exec, uv run…) keeps its options and their values, and the command after it gets
//     its own head. Values that only set a time, a priority, an interval or a buffer are left out of the head with
//     their option (timeout's seconds and -k -s, nice -n, ionice -c -n, watch -n, stdbuf -i -o -e):
//     timeout 580 node scripts/x.js → "timeout node scripts/"
//   - sh's keywords in front of a part (do, then, else, elif, if, while, until, !) are skipped; a part that is only
//     done / fi / esac, or a "for NAME in …" / "select NAME in …" clause, has no head
//   - Git Bash's //X (//PID, //T: an option that MSYS does not turn into a path) is an option
//   - git: its options before the subcommand (-C <dir>, -c <name=value>, --git-dir, --work-tree) and the subcommand
//     (git -C repo status → "git -C repo status")
//   - npm / pnpm / yarn / bun run, go run, deno run: the script too (npm run build → "npm run build")
//   - a shell with one quoted script (bash -lc '…', powershell -Command "…", cmd /c "…", the way Codex sends its
//     commands) is judged by the script inside
// A line joined with && || ; | & or a line break is split into its parts, one head each; ALWAYS covers a later
// command only when every part's head is one already allowed.
// commandHeads(command, { dialect }) → { heads: [...] } or { why } when no head is safe to give (then ALWAYS is
// not offered and it asks every time):
//   subst     $( … ), backticks, ( … ) — they run other commands inside the line
//   block     { … } — a script block or a brace group
//   redirect  > into a file (2>&1, >/dev/null, >nul and $null are fine)
//   quote     a quote escaped with \ or ^, an unclosed quote, or (cmd.exe) separators or " inside ' '
//   code      code given as an argument or as input: node / deno / bun -e -p, python -c, ruby / perl -e, php -r,
//             deno eval, eval, sh -c or powershell -Command whose script can't be taken out, powershell
//             -EncodedCommand, an interpreter reading its program from a pipe or a < redirection, a command run
//             on another machine over ssh
//   runs      runs commands built from what it receives: xargs, parallel, find -exec
//   var       a head with a variable in it ($S, ${X}, %X%, !X!), a variable in a value left out of the head, or a
//             variable among the arguments of a program whose options can make it run or write (find, sed, awk,
//             rg, sort, uniq, git): what the variable holds is decided later
//   kill      stops processes (taskkill, Stop-Process / kill / spps, pkill, killall, tskill, wmic process … delete,
//             kill-port): a PID or a name points at another process each time
//   block     (also) cmd.exe's if / for: the command after the condition can't be taken out for sure
//   empty     no command
// dialect: 'cmd' = cmd.exe reads the line (our run_command on Windows): ' is not a quote there, so a separator
// inside ' ' is not hidden. 'posix' = sh, bash, zsh or PowerShell: ' ' hides everything.

// split a line into its parts → { parts: [{ text, piped, redirects }] } or { why }
// piped: its input comes from a | before it. redirects: where its output goes (> file, >> file, 2> file, &> file);
// headsOf lets them through only into the session's scratch folder
function splitParts(line, dialect) {
  // harmless redirections first: 2>&1, >&2, >/dev/null, 2>nul, *>$null, &>/dev/null
  const s = String(line)
    .replace(/(?:\d|&|\*)?>>?&\d(?!\w)/g, ' ')
    .replace(/(?:\d|&|\*)?>>?\s*(?:\/dev\/null|nul|\$null)(?=\s|$|[;&|)])/gi, ' ');
  const parts = [];
  let cur = '';
  let piped = false;
  let redirects = [];
  let dq = false;
  let sq = false;
  const push = (nextPiped) => {
    if (cur.trim() || redirects.length) parts.push({ text: cur.trim(), piped, redirects });
    cur = '';
    piped = nextPiped;
    redirects = [];
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];
    if ((c === '\\' || c === '^') && (next === '"' || next === "'")) return { why: 'quote' };
    if (sq) {
      if (c === "'") sq = false;
      else if (dialect === 'cmd' && '"&|;<>\r\n'.includes(c)) return { why: 'quote' };
      cur += c;
      continue;
    }
    if (c === '`') return { why: 'subst' };
    if (dq) {
      if (c === '"') dq = false;
      else if (c === '$' && next === '(') return { why: 'subst' };
      else if (dialect === 'cmd' && (c === '\r' || c === '\n')) return { why: 'quote' };
      cur += c;
      continue;
    }
    if (c === '"') dq = true;
    else if (c === "'") sq = true;
    else if (c === '(' || c === ')') return { why: 'subst' };
    else if (c === '{' || c === '}') return { why: 'block' };
    else if (c === '>' || (c === '&' && next === '>')) {
      // an output redirection: its target is kept for headsOf, and the part's head is judged without it
      let j = i + (c === '&' ? 2 : 1);
      if (c === '>' && /(^|\s)[\d*]$/.test(cur)) cur = cur.slice(0, -1); // 2> file, *> file (PowerShell)
      if (s[j] === '>' || s[j] === '|') j++; // >> and >|
      while (s[j] === ' ' || s[j] === '\t') j++;
      let target = '';
      if (s[j] === '"' || (s[j] === "'" && dialect !== 'cmd')) {
        const k = s.indexOf(s[j], j + 1);
        if (k < 0) return { why: 'quote' };
        target = s.slice(j + 1, k);
        j = k + 1;
      } else {
        while (j < s.length && !/[\s;&|<>()"'`{}]/.test(s[j])) target += s[j++];
      }
      // the target must end here: "a"b or a"b" would be read by the shell as one longer name
      if (!target || (j < s.length && !/[\s;&|<>()]/.test(s[j]))) return { why: 'redirect' };
      redirects.push(target);
      i = j - 1;
      continue;
    } else if (c === '|') {
      // || runs the next part on failure; | and |& hand it this part's output
      if (next === '|') {
        i++;
        push(false);
      } else {
        if (next === '&') i++;
        push(true);
      }
      continue;
    } else if ('&;\r\n'.includes(c)) {
      if (c === '&' && next === '&') i++;
      push(false);
      continue;
    }
    cur += c;
  }
  if (dq || sq) return { why: 'quote' };
  push(false);
  return { parts };
}

// one part → its words, quotes kept (they are taken off by unquote)
const wordsOf = (part) => part.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || [];
const unquote = (w) => String(w).replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => (a !== undefined ? a : b));
// an option: -x, --x, or Git Bash's //X (MSYS turns //PID into /PID for the program instead of reading it as a path)
const isOpt = (w) => /^-/.test(w) || /^\/\/[A-Za-z?]/.test(w);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// NAME=value alone sets a shell variable. It changes what the programs after it do when the shell reads the name
// itself (CDPATH, IFS…) or passes it on to them: a name already in the environment, here or (common ones) in the
// agent's own shell. Such an assignment keeps its head.
const STEERING_VARS = /^(PATH|PATHEXT|COMSPEC|CDPATH|IFS|HOME|ENV|BASH_ENV|BASH\w*|SHELL\w*|GLOBIGNORE|PROMPT_COMMAND|PS[1-4]|TMPDIR|TEMP|TMP|LD_\w+|DYLD_\w+|NODE_\w+|NPM_CONFIG_\w+|PYTHON\w*|PERL\w*|RUBY\w*|GEM_\w+|BUNDLE_\w+|GIT_\w+|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|EDITOR|VISUAL|PAGER)$/i;
const inEnv = (name) => (process.platform === 'win32' ? Object.keys(process.env).some((k) => k.toUpperCase() === name.toUpperCase()) : Object.prototype.hasOwnProperty.call(process.env, name));
const steersLater = (assign) => {
  const name = assign.slice(0, assign.indexOf('='));
  return STEERING_VARS.test(name) || inEnv(name);
};
const quotedOnce = (w) => typeof w === 'string' && /^(["'])[\s\S]*\1$/.test(w) && unquote(w) === w.slice(1, -1);

// a path or a URL, cut after its last / (a URL keeps at least its host); anything else as it is
function cutPath(a) {
  if (/\s/.test(a)) return a;
  const url = /^[a-z][\w+.-]*:\/\/[^/?#]*/i.exec(a);
  if (url) {
    const rest = a.slice(url[0].length).split(/[?#]/)[0];
    const k = rest.lastIndexOf('/');
    return k < 0 ? url[0] : url[0] + rest.slice(0, k + 1);
  }
  if (!/[\\/]/.test(a)) return a;
  return a.slice(0, Math.max(a.lastIndexOf('/'), a.lastIndexOf('\\')) + 1);
}

const PWSH_COMMAND = /^-(c|co|com|comm|comma|comman|command)$/i;
const PWSH_ENCODED = /^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/i;
const PWSH_FILE = /^-(f|fi|fil|file)$/i;
const PWSH_VALUE = /^-(ex|ep|executionpolicy|w|windowstyle|wd|workingdirectory|if|inputformat|of|outputformat|v|version|configurationname|settingsfile|psconsolefile|custompipename)$/i;

// the programs whose first argument is a pattern or a program text, never a path: kept whole
const NO_CUT = new Set(['sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk', 'jq', 'grep', 'egrep', 'fgrep', 'rg']);
// options that take the next word as their value, per program family (the value is not the target)
const ARG_VALUES = {
  curl: /^(-[oKTdFHXuAebcEwxUmrCDYyzQP]|--(output|config|upload-file|data|data-raw|data-binary|data-urlencode|data-ascii|json|form|form-string|header|request|user|user-agent|referer|cookie|cookie-jar|cert|key|cacert|capath|write-out|proxy|proxy-user|max-time|connect-timeout|range|continue-at|resolve|connect-to|dump-header|retry|retry-delay|retry-max-time|limit-rate|interface|dns-servers|time-cond|url|ftp-port|quote|variable|output-dir|unix-socket))$/,
  wget: /^(-[OoaPeUitTQ]|--(output-document|output-file|append-output|directory-prefix|execute|user-agent|input-file|tries|timeout|header|post-data|post-file|body-data|body-file|method|user|password|referer|load-cookies|save-cookies))$/,
  node: /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--input-type|--title|--env-file)$/,
  python: /^-[mWXQ]$/,
  sh: /^([-+][oO]|--rcfile|--init-file)$/,
  ssh: /^-[bcDEeFIiJLlmOopQRSWwB]$/,
  scp: /^-[cFiJloPS]$/,
  make: /^(-[CfIjlOoW]|--(directory|file|include-dir|jobs|load-average|old-file|what-if))$/,
  npm: /^(--prefix|-w|--workspace|-C|--dir|--filter|--cwd)$/,
  docker: /^(-H|--host|-c|--context|--config|-l|--log-level)$/,
  ruby: /^-[Ir]$/,
  php: /^-[cdz]$/,
  pwsh: PWSH_VALUE,
};
const FAMILY = (name) =>
  /^(bash|sh|zsh|dash|ksh)$/.test(name) ? 'sh'
    : /^(python[\d.]*|py|pythonw)$/.test(name) ? 'python'
      : /^(node|nodejs|deno|bun)$/.test(name) ? 'node'
        : /^(ruby|perl)$/.test(name) ? 'ruby'
          : /^(pnpm|yarn)$/.test(name) ? 'npm'
            : /^(pwsh|powershell)$/.test(name) ? 'pwsh'
              : name;
// options that take the code itself as their value (and the program then runs it)
const CODE_ARG = {
  node: /^(-e|-p|-pe|-ep|--eval|--print)(=|$)/,
  python: /^-[A-Za-z]*c$/,
  ruby: /^-[A-Za-z]*[eE]$/,
  php: /^-[rRBE]$/,
  osascript: /^-e$/,
};
const READS_PROGRAM = new Set(['sh', 'python', 'node', 'ruby', 'php']); // from its input, without a script
const VERSION_OR_HELP = /^(-v|-V|--version|-h|--help|-VV)$/;

// a program that runs the command after it: its own options (value: those that take a value), a fixed number of
// words before the command (positional), VAR=value words (assigns), Windows /options (win), a quoted title first
// (title), an option that makes it run code (code), the command as one string for a shell (shell: watch without
// -x) or for cmd.exe (script: runas)
// drop: options (with their value) left out of the head; dropPositional: the positional words are left out too
// (they only set a time, a priority, an interval or a buffer)
const TIMEOUT = { value: /^(-s|--signal|-k|--kill-after)$/, positional: 1, drop: /^(-s|--signal|-k|--kill-after)/, dropPositional: true };
const NPX = { value: /^(-p|--package)$/, code: /^(-c|--call)(=|$)/ };
const START = { win: true, value: /^(\/d|-filepath|-argumentlist|-workingdirectory|-verb|-windowstyle|-redirectstandard\w*|-credential)$/i };
const WRAPPERS = {
  timeout: TIMEOUT,
  gtimeout: TIMEOUT,
  env: { value: /^(-u|--unset|-C|--chdir|-P)$/, code: /^(-S|--split-string)(=|$)/, assigns: true },
  nice: { value: /^(-n|--adjustment)$/, drop: /^(-n|--adjustment|-\d+$)/ },
  ionice: { value: /^(-c|--class|-n|--classdata)$/, drop: /^(-c|--class|-n|--classdata)/ },
  nohup: {},
  setsid: {},
  unbuffer: {},
  builtin: {},
  command: {},
  time: { value: /^(-o|--output|-f|--format)$/ },
  exec: { value: /^-a$/ },
  stdbuf: { value: /^-[ioe]$/, drop: /^(-[ioe]|--(input|output|error))/ },
  sudo: { value: /^(-u|--user|-g|--group|-p|--prompt|-C|--close-from|-D|--chdir|-r|--role|-t|--type|-U|--other-user|-T|--command-timeout|-h|--host)$/, assigns: true },
  doas: { value: /^-[uC]$/ },
  start: { ...START, title: true },
  'start-process': START,
  saps: START,
  call: {},
  runas: { win: true, script: true },
  watch: { value: /^(-n|--interval|-q|--equexit)$/, shell: true, drop: /^(-n|--interval)/ },
  npx: NPX,
  pnpx: NPX,
  bunx: { value: /^(-p|--package)$/ },
  uvx: { value: /^(--from|--with|-p|--python)$/ },
  'npm exec': NPX,
  'npm x': NPX,
  'pnpm exec': {},
  'pnpm dlx': { value: /^(-p|--package)$/ },
  'yarn exec': {},
  'yarn dlx': { value: /^(-p|--package)$/ },
  'bun x': {},
  'uv run': { value: /^(--with|-p|--python|--project|--directory|--package|--env-file|--extra|--group)$/ },
  'poetry run': {},
  'pipenv run': {},
  'pdm run': {},
  'conda run': { value: /^(-n|--name|-p|--prefix)$/ },
  'bundle exec': {},
};
// subcommands that run a script: the script is part of the head (npm run build → "npm run build")
const RUNS_SCRIPT = { npm: ['run', 'run-script'], pnpm: ['run', 'run-script'], yarn: ['run'], bun: ['run'], go: ['run'], deno: ['run'] };
const GIT_VALUES = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)$/;

// the program and the words after it → the head (rule for the first argument, see above)
function argHead(prog, fam, args) {
  const out = [prog];
  if (!args.length) return prog;
  const keep = NO_CUT.has(fam) ? (a) => a : cutPath;
  if (!isOpt(args[0])) return `${prog} ${keep(args[0])}`;
  const takes = ARG_VALUES[fam];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (isOpt(a)) {
      out.push(a);
      if (takes && takes.test(a) && i + 1 < args.length) out.push(args[++i]);
      continue;
    }
    out.push(keep(a));
    break;
  }
  return out.join(' ');
}

// does the program get its code as an argument? (only options before the script or the module count: what comes
// after them is the script's own)
function codeInArgs(fam, args) {
  const code = CODE_ARG[fam];
  if (!code) return false;
  const takes = ARG_VALUES[fam];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!isOpt(a)) return false;
    if (code.test(a)) return true;
    if (fam === 'python' && a === '-m') return false;
    if (takes && takes.test(a)) i++;
  }
  return false;
}

// the first word that is not an option (values of known options skipped), or -1
function firstPlain(fam, args) {
  const takes = ARG_VALUES[fam];
  for (let i = 0; i < args.length; i++) {
    if (!isOpt(args[i])) return i;
    if (takes && takes.test(args[i])) i++;
  }
  return -1;
}

// ── read-only commands: the head is the program (and its read-only options) ──
// grep -n "x" f, sed -n '1,40p' f, tail -6 → "grep", "sed -n", "tail": one ALWAYS covers other patterns, line numbers
// and files. Forms that write or run something are left out: they keep the usual head (sed -i, sed's w, awk's
// print >, git diff --output, find -fprint, sort -o) or ask every time (sed's e, awk's system( and pipes, rg --pre)
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show']);
// read-only commands that no option makes run or write anything: the only ones that keep their head with a
// variable among their arguments (rg --pre, find -exec, sed's e, awk's system( can hide behind a variable)
const SAFE_WITH_VARS = new Set([...READ_ONLY].filter((n) => n !== 'rg'));
// commands that stop processes: a PID or a name points at another process each time, so no ALWAYS
const KILLS = new Set(['taskkill', 'tskill', 'stop-process', 'spps', 'kill', 'pkill', 'killall', 'kill-port', 'fkill']);
export function stopsProcesses(name, args) {
  if (KILLS.has(name)) return true;
  return name === 'wmic' && args.some((a) => /^process$/i.test(a)) && args.some((a) => /^(delete|terminate)$/i.test(a));
}
// a variable in a word: $X ${X} $env:X (sh, PowerShell; inside ' ' it is text), %X% !X! (cmd.exe)
export function hasVar(word, dialect = 'posix') {
  const w = String(word || '');
  if (dialect === 'cmd') return /\$|%[^%\s]+%|![^!\s]+!/.test(w);
  return /\$/.test(w.replace(/'[^']*'/g, '').replace(/\\\$/g, ''));
}
// sh's keywords in front of a part: skipped; a part that is only an end keyword, or a for / select clause, has no
// command in it. → { words } | { skip: true } | { why }
const SH_LEAD = /^(do|then|else|elif|if|while|until|!)$/;
const SH_END = /^(done|fi|esac)$/;
export function stripKeywords(words, dialect) {
  if (!words.length) return { skip: true };
  if (dialect === 'cmd') {
    const w = String(words[0]).toLowerCase();
    return w === 'if' || w === 'for' ? { why: 'block' } : { words };
  }
  let k = 0;
  while (k < words.length && SH_LEAD.test(words[k])) k++;
  const rest = words.slice(k);
  if (!rest.length) return { skip: true };
  if (SH_END.test(rest[0])) return { skip: true }; // done, done < list.txt (an input redirection stays a word)
  if (/^(for|select)$/.test(rest[0])) return { skip: true };
  return { words: rest };
}

// a sed script → 'read' | 'runs' (the e command, s///e) | 'writes' (w, W, s///w) | 'unknown'
function sedScriptKind(script) {
  const s = String(script);
  const n = s.length;
  let i = 0;
  const closes = (d) => {
    while (i < n) {
      if (s[i] === '\\') i += 2;
      else if (s[i++] === d) return true;
    }
    return false;
  };
  const address = () => {
    if (/[0-9]/.test(s[i] || '')) {
      while (/[0-9~]/.test(s[i] || '')) i++;
      return true;
    }
    if (s[i] === '$') return ++i > 0;
    if (s[i] === '/' || s[i] === '\\') {
      const d = s[i] === '/' ? '/' : s[i + 1];
      i += s[i] === '/' ? 1 : 2;
      if (!d || !closes(d)) return null;
      while (/[IM]/.test(s[i] || '')) i++;
      return true;
    }
    return false;
  };
  for (;;) {
    while (i < n && /[\s;]/.test(s[i])) i++;
    if (i >= n) return 'read';
    let a = address();
    if (a === null) return 'unknown';
    if (a) {
      while (s[i] === ' ') i++;
      if (s[i] === ',') {
        i++;
        while (s[i] === ' ') i++;
        if (s[i] === '+' || s[i] === '~') {
          i++;
          while (/[0-9]/.test(s[i] || '')) i++;
        } else if (!(a = address())) return 'unknown';
      }
    }
    while (s[i] === ' ' || s[i] === '!') i++;
    const c = s[i++];
    if (c === undefined) return 'unknown';
    if (c === '{' || c === '}') continue;
    if (c === '#') {
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === 'e') return 'runs';
    if (c === 'w' || c === 'W') return 'writes';
    if (c === 's' || c === 'y') {
      const d = s[i++];
      if (!d || /[\s\\]/.test(d) || !closes(d) || !closes(d)) return 'unknown';
      while (c === 's' && /[gpiImMew0-9]/.test(s[i] || '')) {
        if (s[i] === 'e') return 'runs';
        if (s[i] === 'w') return 'writes';
        i++;
      }
      continue;
    }
    if ('pPdDnNgGhHxlq=QzF'.includes(c)) {
      while (/[0-9]/.test(s[i] || '')) i++; // q 5, l 70
      continue;
    }
    if ('rRbtT:aic'.includes(c)) {
      // a file to read (r, R), a label (b, t, T, :) or text (a, i, c): to the end of the line
      while (i < n && s[i] !== '\n' && (s[i] !== ';' || 'aic'.includes(c))) i++;
      continue;
    }
    return 'unknown';
  }
}

// an awk program → 'read' | 'runs' (system(, a pipe to or from a command, gawk's @) | 'writes' (print > file)
function awkProgramKind(program) {
  if (/\/inet[46]?\//.test(program)) return 'writes'; // gawk's network files
  // strings and regular expressions out: they may hold > | or the word system
  const t = String(program)
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/(^|[(,!~{};&|])(\s*)\/(?:\\.|[^/\\\n])+\//g, '$1$2//');
  if (/\bsystem\s*\(/.test(t) || /@/.test(t)) return 'runs';
  if (/\|/.test(t.replace(/\|\|/g, ''))) return 'runs'; // print | "cmd", "cmd" | getline, |&
  if (/\bprintf?\b[^;{}\n]*>/.test(t)) return 'writes';
  return 'read';
}

function sedHead(prog, args) {
  let quiet = false;
  let keep = false;
  const scripts = [];
  let plainSeen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      if (!scripts.length && i + 1 < args.length) scripts.push(args[i + 1]);
      break;
    }
    if (/^--(quiet|silent)$/.test(a)) quiet = true;
    else if (/^--in-place/.test(a) || /^--file/.test(a)) keep = true;
    else if (a === '--expression') scripts.push(args[++i] || '');
    else if (/^--expression=/.test(a)) scripts.push(a.slice(13));
    else if (/^--(regexp-extended|separate|unbuffered|null-data|posix|sandbox|debug|follow-symlinks|line-length=\d+)$/.test(a)) continue;
    else if (/^--/.test(a)) keep = true;
    else if (/^-./.test(a)) {
      // a cluster of short options: -n, -E, -r, -s, -u, -z, -i[SUFFIX], -e SCRIPT, -f FILE, -l N
      for (let k = 1; k < a.length; k++) {
        const o = a[k];
        if (o === 'n') quiet = true;
        else if ('Ersuz'.includes(o)) continue;
        else if (o === 'i' || o === 'f') {
          keep = true;
          break;
        } else if (o === 'e') {
          scripts.push(k + 1 < a.length ? a.slice(k + 1) : args[++i] || '');
          break;
        } else if (o === 'l') {
          if (k + 1 >= a.length) i++;
          break;
        } else {
          keep = true;
          break;
        }
      }
    } else if (!plainSeen && !scripts.length) {
      plainSeen = true;
      scripts.push(a); // the script; the words after it are files
    }
  }
  const plain = quiet ? `${prog} -n` : prog;
  if (keep || !scripts.length) return { keep: true, plain };
  const kinds = scripts.map(sedScriptKind);
  if (kinds.includes('runs')) return { why: 'code' };
  if (kinds.some((k) => k !== 'read')) return { keep: true, plain };
  return { head: plain };
}

function awkHead(prog, args) {
  let program = null;
  let fromSource = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      if (program === null && i + 1 < args.length) program = args[i + 1];
      break;
    }
    if (/^(-f|--file|-i|--include|-E|--exec)$/.test(a) || /^(-f.|-i.|-E.)/.test(a) || /^--(file|include|exec)=/.test(a)) return { keep: true, plain: prog };
    if (/^(-l|--load)$/.test(a) || /^-l./.test(a) || /^--load=/.test(a)) return { why: 'code' };
    if (/^(-e|--source)$/.test(a)) {
      program = `${fromSource ? `${program}\n` : ''}${args[++i] || ''}`;
      fromSource = true;
      continue;
    }
    if (/^(-v|-F|--assign|--field-separator)$/.test(a)) {
      i++;
      continue;
    }
    if (isOpt(a)) continue; // -F: and -vX=1 (glued), --posix…
    if (program === null) program = a; // the program; the words after it are files
    else if (!fromSource) break;
  }
  if (program === null) return { keep: true, plain: prog };
  const kind = awkProgramKind(program);
  if (kind === 'runs') return { why: 'code' };
  if (kind === 'writes') return { keep: true, plain: prog };
  return { head: prog };
}

// → { head } | { why } | { keep, plain } (a form that writes: the usual head, never equal to plain) | null
function readOnlyHead(prog, name, args) {
  if (name === 'git') {
    if (!args.length || !READ_ONLY_GIT.has(args[0])) return null; // options before the subcommand: the usual git head
    const head = `${prog} ${args[0]}`;
    return args.some((a) => /^--output(=|$)/.test(a)) ? { keep: true, plain: head } : { head };
  }
  if (name === 'rg') return args.some((a) => /^--pre(-glob)?(=|$)/.test(a)) ? { why: 'runs' } : { head: prog };
  if (name === 'find') return args.some((a) => /^-(fprint0?|fprintf|fls|delete)$/.test(a)) ? { keep: true, plain: prog } : { head: prog };
  if (name === 'sort') return args.some((a) => /^-[a-zA-Z]*o/.test(a) || /^--(output|compress-program)/.test(a) || /^\/o/i.test(a)) ? { keep: true, plain: prog } : { head: prog };
  if (name === 'uniq') {
    let files = 0;
    for (let i = 0; i < args.length; i++) {
      if (/^-[fsw]$/.test(args[i])) i++;
      else if (!isOpt(args[i])) files++;
    }
    return files >= 2 ? { keep: true, plain: prog } : { head: prog }; // uniq IN OUT writes OUT
  }
  if (name === 'sed' || name === 'gsed') return sedHead(prog, args);
  if (/^(awk|gawk|mawk|nawk)$/.test(name)) return awkHead(prog, args);
  return READ_ONLY.has(name) ? { head: prog } : null;
}

// words of one part → { heads } or { why }. ctx: { dialect, depth, piped (its input comes from a pipe), env }
function partHeads(raw, ctx) {
  // input redirections (< file, <<EOF, <<<text) are data for most programs, the program itself for an interpreter
  let input = false;
  const words = [];
  for (let i = 0; i < raw.length; i++) {
    if (/^\d?<{1,3}-?$/.test(raw[i])) {
      input = true;
      i++;
    } else if (/^\d?<{1,3}/.test(raw[i])) input = true;
    else words.push(raw[i]);
  }
  const stdin = ctx.piped || input;
  // environment settings in front stay in the head
  const assigns = [];
  let i = 0;
  while (i < words.length && ASSIGN.test(unquote(words[i]))) assigns.push(unquote(words[i++]));
  const withAssigns = (heads) => ({ heads: heads.map((h) => [...assigns, h].join(' ')) });
  // heads from an unwrapped script: the read-only ones stay marked (readOnly: the heads of read-only commands)
  const marked = (r) => ({ ...withAssigns(r.heads), ...(r.readOnly ? { readOnly: withAssigns(r.readOnly).heads } : {}) });
  if (i >= words.length) {
    if (!assigns.length) return { why: 'empty' };
    // only NAME=value, no program (S=/x/y; ls $S): no head; the other parts of the line decide. Kept as before
    // after a program that runs the command after it (timeout 5 X=1 runs a program named X=1) and for a name
    // that changes what the programs after it do (PATH=/tmp/x; npm test)
    return !ctx.wrapped && !assigns.some(steersLater) ? { heads: [] } : { heads: [assigns.join(' ')] };
  }
  const prog = unquote(words[i]);
  const rawArgs = words.slice(i + 1);
  const args = rawArgs.map(unquote);
  const name = progName(prog);
  const fam = FAMILY(name);
  if (/[$%]/.test(prog)) return { why: 'var' };
  if (stopsProcesses(name, args)) return { why: 'kill' };
  if (name === 'xargs' || name === 'parallel') return { why: 'runs' };
  if (name === 'find' && args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a))) return { why: 'runs' };
  if (/^(eval|iex|invoke-expression)$/.test(name)) return { why: 'code' };

  // a program that runs the command after it
  const two = args.length ? `${name} ${args[0].toLowerCase()}` : '';
  const wkey = WRAPPERS[two] ? two : WRAPPERS[name] ? name : null;
  if (wkey) {
    const w = WRAPPERS[wkey];
    const pre = wkey === two ? [prog, args[0]] : [prog];
    let k = wkey === two ? 1 : 0;
    let positional = w.positional || 0;
    let shell = !!w.shell;
    while (k < args.length) {
      const a = args[k];
      if (a === '--') {
        pre.push(a);
        k++;
        break;
      }
      if (w.code && w.code.test(a)) return { why: 'code' };
      if (isOpt(a) || (w.win && /^\//.test(a))) {
        if (w.shell && /^(-x|--exec)$/.test(a)) shell = false;
        // an option that only sets a time, a priority, an interval or a buffer: left out of the head with its value
        // (a variable there could still hold more words, so it asks)
        const drop = !!(w.drop && w.drop.test(a));
        if (drop && hasVar(a, ctx.dialect)) return { why: 'var' };
        if (!drop) pre.push(a);
        k++;
        if (w.value && w.value.test(a) && k < args.length) {
          const v = args[k++];
          if (drop && hasVar(v, ctx.dialect)) return { why: 'var' };
          if (!drop) pre.push(v);
        }
        continue;
      }
      if (w.title && k === 0 && /^"/.test(rawArgs[k])) {
        pre.push(rawArgs[k]);
        k++;
        continue;
      }
      if (w.assigns && ASSIGN.test(a)) {
        pre.push(a);
        k++;
        continue;
      }
      if (positional > 0) {
        if (w.dropPositional && hasVar(a, ctx.dialect)) return { why: 'var' };
        if (!w.dropPositional) pre.push(a);
        k++;
        positional--;
        continue;
      }
      break;
    }
    if (k >= args.length) return withAssigns([pre.join(' ')]); // nothing to run: the whole part is the head
    let inner;
    if (shell) inner = headsOf(args.slice(k).join(' '), 'posix', ctx.depth + 1, stdin, ctx.env); // watch: sh -c "<the rest>"
    else if (w.script) inner = rawArgs.length - k === 1 ? headsOf(args[k], 'cmd', ctx.depth + 1, stdin, ctx.env) : { why: 'code' }; // runas: one string
    else inner = partHeads(rawArgs.slice(k), { ...ctx, depth: ctx.depth + 1, piped: stdin, wrapped: true });
    if (inner.why) return inner;
    const wrap = (hs) => withAssigns(hs.map((h) => `${pre.join(' ')} ${h}`)).heads;
    return { heads: wrap(inner.heads), ...(inner.readOnly ? { readOnly: wrap(inner.readOnly) } : {}) };
  }

  // a variable among the arguments decides later what the command does (git push $X can be a force push): only
  // read-only commands that no option makes run or write keep their head
  if (!SAFE_WITH_VARS.has(name) && rawArgs.some((w) => hasVar(w, ctx.dialect))) return { why: 'var' };

  // a read-only command: the program (and its read-only options), whatever comes after
  const ro = readOnlyHead(prog, name, args);
  if (ro && ro.why) return ro;
  if (ro && ro.head) return { ...withAssigns([ro.head]), readOnly: withAssigns([ro.head]).heads };
  if (ro && ro.keep) {
    // a form that writes keeps the usual head; if that would read the same as the read-only head, the whole part
    const usual = name === 'git' ? `${prog} ${args[0]}` : argHead(prog, fam, args);
    return withAssigns([usual === ro.plain ? [prog, ...args].join(' ') : usual]);
  }

  // git: its options before the subcommand, with their values, and the subcommand
  if (name === 'git') {
    const out = [prog];
    let k = 0;
    while (k < args.length && isOpt(args[k])) {
      out.push(args[k]);
      if (GIT_VALUES.test(args[k]) && k + 1 < args.length) out.push(args[++k]);
      k++;
    }
    if (k < args.length) out.push(args[k]);
    return withAssigns([out.join(' ')]);
  }

  // a shell: the script inside when it can be taken out; code when it can't
  if (fam === 'sh' || name === 'pwsh' || name === 'powershell' || name === 'cmd') {
    const inner = (text, dialect) => (ctx.depth < 2 ? headsOf(text, dialect, ctx.depth + 1, stdin, ctx.env) : { why: 'code' });
    if (name === 'cmd') {
      // /c, or //c from Git Bash
      const c = args.findIndex((a) => /^\/\/?[ck]$/i.test(a));
      if (c >= 0 && args.slice(0, c).every((a) => /^\/\/?[a-z](:\w*)?$/i.test(a))) {
        const rest = rawArgs.slice(c + 1);
        if (!rest.length) return { why: 'empty' };
        const r = inner(rest.length === 1 && quotedOnce(rest[0]) ? rest[0].slice(1, -1) : rest.join(' '), 'cmd');
        return r.why ? r : marked(r);
      }
      if (stdin) return { why: 'code' };
    } else if (fam === 'sh') {
      let k = 0;
      let script = false;
      while (k < args.length && isOpt(args[k])) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(args[k])) script = true;
        if (ARG_VALUES.sh.test(args[k])) k++;
        k++;
      }
      if (script) {
        // bash -c '<script>' with nothing after it: the script; anything else can't be read for sure
        if (rawArgs.length - k === 1 && quotedOnce(rawArgs[k])) {
          const r = inner(rawArgs[k].slice(1, -1), 'posix');
          return r.why ? r : marked(r);
        }
        return { why: 'code' };
      }
    } else {
      // PowerShell: -Command '<script>', -EncodedCommand (can't be read), -File <script>; a bare argument is a
      // command for powershell (Windows PowerShell 5) and a script file for pwsh
      let k = 0;
      let mode = null;
      while (k < args.length && isOpt(args[k])) {
        if (PWSH_ENCODED.test(args[k])) return { why: 'code' };
        if (PWSH_COMMAND.test(args[k])) {
          mode = 'command';
          k++;
          break;
        }
        if (PWSH_FILE.test(args[k])) {
          mode = 'file';
          break;
        }
        if (PWSH_VALUE.test(args[k])) k++;
        k++;
      }
      if (!mode && k < args.length && name === 'powershell') mode = 'command';
      if (mode === 'command') {
        if (rawArgs.length - k === 1 && quotedOnce(rawArgs[k])) {
          const r = inner(rawArgs[k].slice(1, -1), 'posix');
          return r.why ? r : marked(r);
        }
        if (rawArgs.length - k === 1 && args[k] !== '-' && /^[\w.:\\/-]+$/.test(args[k])) {
          const r = inner(args[k], 'posix'); // one plain word: a command without arguments
          return r.why ? r : marked(r);
        }
        return { why: 'code' };
      }
      if (mode === 'file' && args[k + 1] === '-') return { why: 'code' };
      if (!mode && k >= args.length && stdin) return { why: 'code' };
    }
  }

  // an interpreter: code as an argument, or its program from the input
  if (codeInArgs(fam, args)) return { why: 'code' };
  if (name === 'deno' && args[0] === 'eval') return { why: 'code' };
  if (READS_PROGRAM.has(fam)) {
    const hasProgram = firstPlain(fam, args) >= 0 || (fam === 'python' && args.includes('-m'));
    const dash = args.includes('-') || (fam === 'sh' && args.some((a) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(a)));
    if (dash || (stdin && !hasProgram && !args.some((a) => VERSION_OR_HELP.test(a)))) return { why: 'code' };
  }
  // ssh with a command after the host: that command runs on the other machine
  if (name === 'ssh') {
    const host = firstPlain('ssh', args);
    if (host >= 0 && host < args.length - 1) return { why: 'code' };
  }
  // a subcommand that runs a script: the script too
  if (RUNS_SCRIPT[name] && args.length && RUNS_SCRIPT[name].includes(args[0])) {
    return withAssigns([argHead(`${prog} ${args[0]}`, FAMILY(name), args.slice(1))]);
  }
  return withAssigns([argHead(prog, fam, args)]);
}
// ── where a line runs, and where it may write ──
// env: { workspace, scratch: [the session's scratch folder], cwd, sure }. cwd: where the line runs now (a cd moves
// it); sure: an absolute cd in this line set it, so a relative path can be placed for sure.
const NO_ENV = { workspace: null, scratch: [], cwd: null, sure: false };
const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
// the real location (links followed); a path that does not exist yet through its nearest existing parent
function realOfSync(p) {
  let cur = p;
  const rest = [];
  for (let k = 0; k < 64; k++) {
    try {
      return path.join(fsSync.realpathSync(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return p;
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
  return p;
}
const insideReal = (dir, p) => inside(dir, p) && inside(realOfSync(dir), realOfSync(p));
// a path written in a command → { dir, abs } or null (a variable, a wildcard, or relative with no known cwd).
// Git Bash's /c/Users/… is C:\Users\… on Windows; ~ is the home folder
function placePath(p, here) {
  let s = String(p);
  if (!s || /[$%*?`]/.test(s) || s === '-') return null;
  if (process.platform === 'win32') {
    const m = /^\/([a-zA-Z])(?=\/|$)/.exec(s);
    if (m) s = `${m[1]}:${s.slice(2) || '\\'}`;
  }
  if (s === '~' || /^~[\\/]/.test(s)) s = path.join(os.homedir(), s.slice(1));
  if (path.isAbsolute(s)) return { dir: path.resolve(s), abs: true };
  return here.cwd ? { dir: path.resolve(here.cwd, s), abs: false } : null;
}
// > target: only into the session's scratch folder (a relative target only when the cwd is known for sure)
function writable(target, here) {
  const p = placePath(target, here);
  if (!p || (!p.abs && !here.sure)) return false;
  return here.scratch.some((d) => insideReal(d, p.dir));
}
// cd / pushd / Set-Location with one place → that place, or null
function cdTarget(words) {
  if (!words.length || !/^(cd|chdir|pushd|set-location|sl)$/.test(progName(unquote(words[0])))) return null;
  const rest = words.slice(1).map(unquote).filter((a) => !/^(\/d|-L|-P|--|-Path|-LiteralPath)$/i.test(a));
  return rest.length === 1 ? rest[0] : null;
}

// stdin: the line's input comes from outside (a shell wrapper that is itself fed by a pipe)
function headsOf(command, dialect, depth, stdin = false, env = NO_ENV) {
  const split = splitParts(command, dialect);
  if (split.why) return split;
  if (!split.parts.length) return { why: 'empty' };
  const here = { ...env };
  const heads = [];
  const readOnly = [];
  const skipped = [];
  for (const part of split.parts) {
    // output into the session's scratch folder is fine; anywhere else asks every time
    for (const t of part.redirects) if (!writable(t, here)) return { why: 'redirect' };
    if (!part.text) continue;
    // for d in a b; do ls $d; done → the parts "for d in a b" and "done" have no head, "do ls $d" is ls
    const kw = stripKeywords(wordsOf(part.text), dialect);
    if (kw.why) return kw;
    if (kw.skip) continue;
    const words = kw.words;
    // a cd into the workspace or into the scratch folder is not a head
    const to = cdTarget(words);
    if (to != null) {
      const p = placePath(to, here);
      if (p && [here.workspace, ...here.scratch].some((d) => d && insideReal(d, p.dir))) {
        here.cwd = p.dir;
        here.sure = p.abs || here.sure;
        skipped.push(words);
        continue;
      }
      here.cwd = p ? p.dir : null;
      here.sure = false;
    }
    const r = partHeads(words, { dialect, depth, piped: part.piped || stdin, env: here });
    if (r.why) return r;
    heads.push(...r.heads);
    if (r.readOnly) readOnly.push(...r.readOnly);
  }
  // a line that is only cd: those cd count after all
  if (!heads.length) {
    for (const w of skipped) {
      const r = partHeads(w, { dialect, depth, piped: false, env: here });
      if (r.why) return r;
      heads.push(...r.heads);
    }
  }
  if (!heads.length) return { why: 'empty' };
  // a head with a variable in it (mkdir -p $S/, F=$S\x, X=$HOME node x): what it points at is decided later
  if (heads.some((h) => hasVar(h, dialect))) return { why: 'var' };
  return { heads: [...new Set(heads)], ...(readOnly.length ? { readOnly: [...new Set(readOnly)] } : {}) };
}

// opts.cwd: the workspace (where the command starts); opts.writable: the session's scratch folder(s)
export function commandHeads(command, { dialect = process.platform === 'win32' ? 'cmd' : 'posix', cwd = null, writable: dirs = [] } = {}) {
  const ws = cwd ? path.resolve(cwd) : null;
  const env = { workspace: ws, scratch: (dirs || []).filter(Boolean).map((d) => path.resolve(d)), cwd: ws, sure: false };
  return headsOf(String(command || ''), dialect === 'cmd' ? 'cmd' : 'posix', 0, false, env);
}

// high risk: the DANGER list or a download piped into a program that runs it
export const isHighRisk = (command) => DANGER.test(String(command || '')) || runsDownloadedCode(command);

// a saved ALWAYS head read again with today's rules (approvals.js restoreAlways) → the head to keep, or null to
// drop it: sh keywords (for d, do ls, done), variables (mkdir -p $S/, icacls $F), a head cut from Git Bash's //X
// (taskkill //), high-risk forms (permission changes), commands that stop processes, only NAME=value
// (S=/c/Users/x/scratch: no head today). A program in front with a value left out of the head today
// (timeout 300 node x.js) gets today's head (timeout node x.js).
export function reviseSavedHead(head) {
  const h = String(head || '').trim();
  if (!h) return null;
  const words = h.split(/\s+/);
  if (SH_LEAD.test(words[0]) || SH_END.test(words[0]) || /^(for|select)$/.test(words[0])) return null;
  if (/\$/.test(h) || /%[^%\s]+%/.test(h)) return null;
  if (words.includes('//')) return null;
  if (isHighRisk(h)) return null;
  const r = commandHeads(h, { dialect: 'posix' });
  if (r.why === 'kill' || r.why === 'var' || r.why === 'block' || r.why === 'empty') return null;
  let i = 0;
  while (i < words.length && ASSIGN.test(words[i])) i++;
  const name = progName(words[i]);
  const wrapped = WRAPPERS[name] || (words[i + 1] && WRAPPERS[`${name} ${words[i + 1].toLowerCase()}`]);
  if (wrapped && r.heads && r.heads.length === 1) return r.heads[0];
  return h;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__']);
const MAX_OUTPUT = 24000;

const escapes = (root, abs) => {
  const r = path.relative(root, abs);
  return r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r);
};

// the real location of a path: links followed. A path that doesn't exist yet (a new file) is
// checked through its nearest existing parent folder.
async function realOf(abs) {
  let cur = abs;
  const rest = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(cur), ...rest);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const up = path.dirname(cur);
      if (up === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

// A workspace path → its absolute path, or an error when it leaves the workspace. Checked twice:
// by the text of the path, then by where it really lands, so a symlink or junction inside the
// folder can't lead outside it.
// extraRoots: more folders that count as inside (the session's scratch folder), reached by absolute paths
// access: { full: the session is in FULL (the data folder counts as inside too, and is no longer off limits),
//           keys: the approval or the prohibitions' check ran for this call (a key file got its warning) }
// A key file (server/keyfiles.js) is refused unless both are true: in FULL, after the warning's "allow once".
export async function resolveInside(workspace, rel = '.', extraRoots = [], access = {}) {
  const full = !!(access && access.full);
  const abs = path.resolve(workspace, String(rel || '.'));
  const roots = [path.resolve(workspace), ...(extraRoots || []).filter(Boolean).map((r) => path.resolve(r)), ...(full ? OFF_LIMITS : [])];
  const root = roots.find((r) => !escapes(r, abs));
  if (!root) throw new Error(`path escapes workspace: ${rel}`);
  const real = await realOf(abs);
  if (escapes(await realOf(root), real)) throw new Error(`path leads outside the workspace through a link: ${rel}`);
  if (!full && (offLimits(abs) || offLimits(real))) throw new Error(`the app's own data folder (settings, keys) is off limits: ${rel}`);
  if (full && !access.keys && (keyShapeOf(abs) || keyShapeOf(real))) throw new Error(`the app's key files (API keys, tokens) are off limits: ${rel}`);
  return abs;
}

// The environment for commands the AI runs: without API keys, tokens, passwords or other
// secrets, so a command can't print them (`set`, `env`, `echo %OPENAI_API_KEY%`).
// keep: names to leave in anyway (a harness CLI needs its own login variables).
const SECRET_NAME = /API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE[_-]?KEY/i;
export function safeEnv(keep = null) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (SECRET_NAME.test(k) && !(keep && keep.test(k))) continue;
    env[k] = v;
  }
  return env;
}

function clip(text) {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (truncated ${text.length - MAX_OUTPUT} chars)` : text;
}

// ctx.roots: folders besides the workspace that the file tools may use (the session's scratch folder)
// ctx.access: { full, keys } (resolveInside)
async function listDir(workspace, args, signal, ctx = {}) {
  const abs = await resolveInside(workspace, args.path, ctx.roots, ctx.access);
  const entries = await fs.readdir(abs, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  return { output: lines.join('\n') || '(empty)', summary: `${entries.length} entries` };
}

async function readFile(workspace, args, signal, ctx = {}) {
  const abs = await resolveInside(workspace, args.path, ctx.roots, ctx.access);
  const st = await fs.stat(abs);
  if (st.size > 2 * 1024 * 1024) throw new Error(`file too large (${st.size} bytes)`);
  const text = await fs.readFile(abs, 'utf8');
  if (text.includes('\u0000')) throw new Error('binary file');
  const all = text.split(/\r?\n/);
  const offset = Math.max(1, Number(args.offset) || 1);
  const limit = Math.max(1, Math.min(2000, Number(args.limit) || 400));
  const slice = all.slice(offset - 1, offset - 1 + limit);
  const body = slice.map((l, i) => `${String(offset + i).padStart(5)}  ${l}`).join('\n');
  return { output: clip(body), summary: `${slice.length}/${all.length} lines · ${st.size} B` };
}

function shSingleQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

// Fast linear-time search through crunch-sh's built-in `rg` (no ReDoS backtracking, no worker spawn).
// Returns null to fall back to grep-worker.js when crunch-sh is off/unavailable or rejects JS-only regex syntax.
async function grepWithCrunchSh({ pattern, root, workspace, shownFrom, max, access, ctx, signal, timeoutMs }) {
  if (ctx.crunchSh === false || !isCrunchShAvailable()) return null;
  // FULL-access searches inside or containing a Crunch Code data folder fall back to grep-worker.js,
  // which searches non-key data files while still strictly skipping KEY_FILES (keys-checks.mjs).
  const absRoot = path.resolve(root);
  if (access.full && (offLimits(absRoot) || OFF_LIMITS.some((d) => within(absRoot, d)))) return null;
  let client;
  try {
    client = ctx.sh || getSharedShClient();
  } catch {
    return null;
  }
  const rootIsFile = fsSync.statSync(absRoot, { throwIfNoEntry: false })?.isFile();
  const baseCwd = shownFrom ? path.resolve(shownFrom) : rootIsFile ? path.dirname(absRoot) : absRoot;
  const relTarget = path.relative(baseCwd, absRoot).split(path.sep).join('/') || '.';
  const policy = buildPolicy({
    workspace,
    scratch: ctx.scratch || null,
    roots: ctx.roots || [],
    allowKeys: false,
  });
  let res, structured;
  try {
    await client.ensureReady?.();
    structured = !!client.hasFeature?.('search_limits');
    const cmd = `rg -i -n --hidden --no-ignore ${structured ? '--json ' : ''}-- ${shSingleQuote(pattern)} ${shSingleQuote(relTarget)}`;
    res = await client.run(
      {
        cmd,
        cwd: baseCwd,
        env: {},
        policy,
        ...(structured ? { search_limits: { skip_dirs: [...SKIP_DIRS], max_results: Math.floor(max), preview_chars: 200 } } : {}),
        timeout_ms: timeoutMs,
        compact: false,
        max_output_bytes: 262144,
      },
      { signal },
    );
  } catch (err) {
    if ((signal && signal.aborted) || (err && err.code === 'ABORT_ERR')) throw err;
    return null;
  }
  if (res.timed_out) {
    throw new Error(`the search took longer than ${timeoutMs / 1000} s and was stopped (a simpler pattern, or a narrower path, will do)`);
  }
  // Exit code 2 indicates regex syntax unsupported by Rust `regex` (e.g. lookahead/backreference) or path error: fall back.
  if (res.exit_code !== 0 && res.exit_code !== 1) return null;
  const raw = String(res.stdout || '');
  const hits = [];
  const files = new Set();
  const inSkipDir = (absPath) => {
    const rel = path.relative(absRoot, absPath);
    if (!rel || rel.startsWith('..')) return false;
    const parts = rel.split(/[\\/]+/);
    // Check directory segments (exclude the filename itself).
    for (let i = 0; i < parts.length - 1; i++) {
      if (SKIP_DIRS.has(parts[i])) return true;
    }
    return false;
  };
  for (const line of raw.split(/\r?\n/)) {
    if (!line || hits.length >= max) break;
    let rawFile, lineNo, text;
    if (structured) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return null;
      }
      if (row.type !== 'match') continue;
      rawFile = row.data?.path?.text;
      lineNo = row.data?.line_number;
      text = row.data?.lines?.text;
      if (!rawFile || !Number.isInteger(lineNo) || typeof text !== 'string') return null;
    } else {
      // Older engines return <file>:<line>:<text>, including Windows drive prefixes.
      const m = /^((?:[A-Za-z]:)?[^:]+):(\d+):(.*)$/.exec(line);
      if (!m) continue;
      [, rawFile, lineNo, text] = m;
    }
    const absHit = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(baseCwd, rawFile);
    if (absHit !== absRoot && (rootIsFile || !within(absRoot, absHit))) continue;
    if (inSkipDir(absHit)) continue;
    if (!access.full && offLimits(absHit)) continue;
    if (keyShapeIn(OFF_LIMITS, absHit)) continue;
    const displayFile = shownFrom
      ? path.relative(shownFrom, absHit)
      : rootIsFile
        ? absRoot
        : absHit;
    files.add(absHit);
    const excerpt = text.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
    hits.push(`${displayFile}:${lineNo}: ${excerpt}`);
  }
  return { output: hits.join('\n') || '(no matches)', summary: `${hits.length} hits · ${files.size} files · crunch-sh` };
}

async function grep(workspace, args, signal, ctx = {}) {
  const pattern = String(args.pattern || '');
  if (pattern.length > 500) throw new Error('pattern too long (500 characters at most)');
  try {
    new RegExp(pattern, 'i'); // eslint-disable-line no-new
  } catch (err) {
    throw new Error(`bad regex: ${err.message}`);
  }
  // (a search of a folder reads the files in it: the key files are skipped below, so a key path itself is not given)
  const access = ctx.access && ctx.access.full ? { full: true } : {};
  const root = await resolveInside(workspace, args.path, ctx.roots, access);
  const shownFrom = escapes(path.resolve(workspace), root) ? null : workspace; // hits outside the workspace: absolute paths
  const max = Math.max(1, Math.min(200, Number(args.max_results) || 50));
  const GREP_MS = Math.max(1, Number(process.env.CRUNCH_GREP_TIMEOUT) || 10) * 1000; // seconds (CRUNCH_GREP_TIMEOUT)
  const fast = await grepWithCrunchSh({ pattern, root, workspace, shownFrom, max, access, ctx, signal, timeoutMs: GREP_MS });
  if (fast) return fast;
  // Fallback: run on its own thread with a time limit so catastrophic backtracking stops there (Issue #10)
  return new Promise((resolve, reject) => {
    // the data folder is skipped (FULL: only its key files, server/keyfiles.js)
    const worker = new Worker(new URL('./grep-worker.js', import.meta.url), { workerData: { pattern, root, workspace: shownFrom, max, skipDirs: [...SKIP_DIRS], offLimits: access.full ? [] : OFF_LIMITS, except: OFF_LIMITS_EXCEPT, keyRoots: OFF_LIMITS } });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error(`the search took longer than ${GREP_MS / 1000} s and was stopped (a simpler pattern, or a narrower path, will do)`));
    }, GREP_MS);
    worker.once('message', ({ hits, scanned }) => {
      clearTimeout(timer);
      worker.terminate();
      resolve({ output: hits.join('\n') || '(no matches)', summary: `${hits.length} hits · ${scanned} files` });
    });
    worker.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function writeFile(workspace, args, signal, ctx = {}) {
  const abs = await resolveInside(workspace, args.path, ctx.roots, ctx.access);
  const content = String(args.content ?? '');
  let existed = false;
  try {
    await fs.stat(abs);
    existed = true;
  } catch {
    existed = false;
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
  const lines = content.split(/\r?\n/).length;
  const verb = existed ? 'overwrote' : 'created';
  return { output: `${verb} ${args.path} (${lines} lines, ${Buffer.byteLength(content)} B)`, summary: `${verb} · ${lines} lines` };
}

async function editFile(workspace, args, signal, ctx = {}) {
  const abs = await resolveInside(workspace, args.path, ctx.roots, ctx.access);
  const text = await fs.readFile(abs, 'utf8');
  const oldS = String(args.old_string ?? '');
  const newS = String(args.new_string ?? '');
  if (!oldS) throw new Error('old_string is empty');
  const count = text.split(oldS).length - 1;
  if (count === 0) throw new Error('old_string not found in file');
  if (count > 1) throw new Error(`old_string occurs ${count} times; include more context to make it unique`);
  await fs.writeFile(abs, text.replace(oldS, () => newS), 'utf8');
  const minus = oldS.split(/\r?\n/).length;
  const plus = newS.split(/\r?\n/).length;
  return { output: `edited ${args.path}: -${minus} +${plus} lines`, summary: `+${plus} -${minus} lines` };
}

// ctx.env: more variables for the command (a Swarm agent's PORT and CRUNCH_SWARM_PORTS)
async function runCommand(workspace, args, signal, ctx = {}) {
  const command = String(args.command || '').trim();
  if (!command) throw new Error('empty command');
  const timeout = Math.max(1000, Math.min(300000, Number(args.timeout_ms) || 60000));
  if (ctx.crunchSh !== false && isCrunchShAvailable()) {
    try {
      const client = ctx.sh || getSharedShClient();
      const scratch = ctx.scratch || (ctx.env && ctx.env.CRUNCH_SCRATCH) || null;
      const env = buildCommandEnv({ scratch, extraEnv: ctx.env });
      const policy = buildPolicy({
        workspace,
        scratch,
        roots: ctx.roots || [],
        writeFence: ctx.writeFence || null,
        allowKeys: !!(ctx.access && ctx.access.keys),
      });
      const res = await client.run(
        {
          cmd: command,
          cwd: path.resolve(workspace),
          env,
          policy,
          timeout_ms: timeout,
          ...(scratch ? { spill_dir: path.resolve(String(scratch)) } : {}),
        },
        { signal },
      );
      return formatRunOutput(res, timeout, '', !!(signal && signal.aborted));
    } catch (err) {
      if ((signal && signal.aborted) || (err && err.code === 'ABORT_ERR')) {
        return { ok: false, output: '(no output)\n… aborted\n[exit 130]', summary: 'aborted' };
      }
      // Binary missing or crashed to start: fall back to legacy shell below.
    }
  }
  // UTF-8 console on Windows so Japanese output doesn't turn into mojibake
  const line = process.platform === 'win32' ? `chcp 65001>nul & ${command}` : command;
  return new Promise((resolve) => {
    const child = spawn(line, { cwd: workspace, shell: true, windowsHide: true, env: { ...safeEnv(), ...(ctx.env || {}) }, detached: process.platform !== 'win32' }); // its own process group, so the whole group can be stopped
    let out = '';
    let killed = '';
    const onData = (d) => {
      if (out.length < 60000) out += d.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      killed = `killed after ${timeout} ms`;
      killTree(child);
    }, timeout);
    const onAbort = () => {
      killed = 'aborted';
      killTree(child);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: `error: ${err.message}`, summary: err.message.slice(0, 80) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const body = clip(`${out || '(no output)'}${killed ? `\n… ${killed}` : ''}`);
      resolve({ ok: code === 0 && !killed, output: `${body}\n[exit ${code}]`, summary: killed || `exit ${code}` });
    });
  });
}

// What the approval dialog shows: target, a readable preview, and a risk level.
// A command also carries what ALWAYS would allow: heads (see commandHeads), or headsWhy when it can't.
// opts.roots: folders besides the workspace that count as inside (the session's scratch folder)
// opts.dialect: who reads a command line ('cmd' | 'posix'; by default cmd.exe on Windows, like run_command)
// opts.full: our loop's session is in FULL (its file tools reach the data folder: resolveInside)
export async function describeForApproval(name, rawArgs, workspace, opts = {}) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
  } catch {
    return { target: '(invalid arguments)', preview: String(rawArgs).slice(0, 2000), risk: 'medium' };
  }
  const roots = opts.roots || [];
  const access = { full: typeof opts.full === 'function' ? !!opts.full() : !!opts.full, keys: true };
  const outside = async (rel) => {
    try {
      await resolveInside(workspace, rel, roots, access);
      return false;
    } catch {
      return true;
    }
  };
  // op: the operation in the shape server/prohibit-match.js checks against the prohibitions (every harness gives
  // the same shape): a command with its dialect, or the files a write touches with what it writes
  const dialect = opts.dialect === 'posix' || opts.dialect === 'cmd' || opts.dialect === 'pwsh' ? opts.dialect : process.platform === 'win32' ? 'cmd' : 'posix';
  const absOf = (p) => path.resolve(workspace, String(p || ''));
  if (name === 'run_command') {
    const cmd = String(args.command || '');
    const h = commandHeads(cmd, { dialect: opts.dialect === 'pwsh' ? 'posix' : opts.dialect, cwd: workspace, writable: roots });
    const always = h.heads ? { heads: h.heads, ...(h.readOnly ? { headsReadOnly: h.readOnly } : {}) } : { headsWhy: h.why };
    // vars: the folders Crunch Code gives the session's commands in their environment (prohibit-match.js SESSION_ENV):
    // CRUNCH_SCRATCH is the session's scratch folder, the first root inside DATA_DIR/scratch (every harness gives it
    // first: harness/claude.js, codex.js, acp.js, agent.js)
    const scratch = roots.find((r) => r && within(SCRATCH_ROOT, path.resolve(String(r))) && path.resolve(String(r)) !== path.resolve(SCRATCH_ROOT));
    const op = { kind: 'command', command: cmd, dialect, cwd: workspace, ...(scratch ? { vars: { CRUNCH_SCRATCH: path.resolve(String(scratch)) } } : {}) };
    if (touchesDataDir(cmd, workspace, scratch)) return { target: cmd, preview: `$ ${cmd}\n(cwd: ${workspace})\n⚠ names the app's own data folder (sessions, settings): asked every time, except in FULL`, risk: 'high', sensitive: true, op, ...always };
    return { target: cmd, preview: `$ ${cmd}\n(cwd: ${workspace})`, risk: isHighRisk(cmd) ? 'high' : 'medium', op, ...always };
  }
  if (name === 'write_file') {
    const op = { kind: 'write', paths: [absOf(args.path)], cwd: workspace, change: { type: 'write', content: String(args.content ?? '') } };
    if (await outside(args.path)) return { target: String(args.path), preview: 'path escapes the workspace (the tool will refuse)', risk: 'high', op };
    let existed = false;
    try {
      await fs.stat(await resolveInside(workspace, args.path, roots, access));
      existed = true;
    } catch {
      existed = false;
    }
    const lines = String(args.content ?? '').split(/\r?\n/);
    const head = lines.slice(0, 40).map((l) => `+ ${l}`).join('\n');
    return {
      target: String(args.path),
      note: existed ? 'overwrites an existing file' : 'creates a new file',
      preview: `${head}${lines.length > 40 ? `\n… ${lines.length - 40} more lines` : ''}`,
      risk: existed ? 'medium' : 'low',
      op,
    };
  }
  if (name === 'edit_file') {
    const op = { kind: 'write', paths: [absOf(args.path)], cwd: workspace, change: { type: 'edit', old: String(args.old_string ?? ''), new: String(args.new_string ?? '') } };
    if (await outside(args.path)) return { target: String(args.path), preview: 'path escapes the workspace (the tool will refuse)', risk: 'high', op };
    const minus = String(args.old_string ?? '').split(/\r?\n/).slice(0, 24).map((l) => `- ${l}`);
    const plus = String(args.new_string ?? '').split(/\r?\n/).slice(0, 24).map((l) => `+ ${l}`);
    return { target: String(args.path), preview: [...minus, ...plus].join('\n'), risk: 'low', op };
  }
  return { target: '', preview: JSON.stringify(args, null, 2).slice(0, 2000), risk: 'medium' };
}

const IMPL = { list_dir: listDir, read_file: readFile, grep, write_file: writeFile, edit_file: editFile, run_command: runCommand };

// opts.roots: folders besides the workspace that the file tools may use (the session's scratch folder)
// opts.full: true (or a function saying so now) when the session is in FULL: the file tools reach the data folder
// opts.keys: the approval or the prohibitions' check ran for this call: a key file may be used after its warning
// opts.env: more variables for run_command (a Swarm agent's ports)
export async function executeTool(name, rawArgs, workspace, signal, opts = {}) {
  const impl = IMPL[name];
  if (!impl) return { ok: false, output: `unknown tool: ${name}`, summary: 'unknown tool' };
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
  } catch (err) {
    return { ok: false, output: `invalid JSON arguments: ${err.message}`, summary: 'bad args' };
  }
  try {
    const full = typeof opts.full === 'function' ? !!opts.full() : !!opts.full;
    const r = await impl(workspace, args, signal, { roots: opts.roots || [], access: { full, keys: !!opts.keys }, ...(opts.crunchSh === false ? { crunchSh: false } : {}), ...(opts.env ? { env: opts.env } : {}) });
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, output: `error: ${err.message}`, summary: err.message.slice(0, 80) };
  }
}
