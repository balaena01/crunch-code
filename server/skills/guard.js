// The home skills (DATA_DIR/skills, server/skills/index.js) are used in every repository: a script written there by
// one session runs in all the others. So, while reading them and running their scripts goes through like the work
// folder (tools.js OFF_LIMITS_EXCEPT), writing, deleting or renaming anything there is the built-in prohibition
// builtin:skills (approvals.js builtinHits: the warning, whatever the permission mode; READ refuses it without the
// warning), with every harness. The same goes for the turns' folders of links (DATA_DIR/skill-links, links.js): a
// write through a link lands in the skill it points to.
//   a file write (our loop's file tools, Claude Code's Write / Edit, Codex's file change, an ACP edit): its paths
//   a command whose text names the folder (prohibit-match.js commandWrites; reading it, listing it and running a
//   script there are not writes):
//     - a path it writes that is in the folder
//     - a word it writes that holds a variable given the folder in this command (S=…skills…; rm -rf "$S"), or one
//       this command does not give a value (read, the environment, PowerShell's $_), or a command's output whose
//       commands name the folder, use such a variable or read a file ("$(dirname "$S")", "$(cat /tmp/list)"): asked
//     - a relative path it writes after cd to a folder not known here (cd "$X" && rm -rf .crunch-code/skills/x): asked.
//       cd to a variable this command gave one plain value before it (S=/c/x/scratch && cd $S/out && mkdir ../logs)
//       is followed like cd to that folder (prohibit-match.js givenHere)
//     - a command held in a variable ($c) whose value is not known here, or one given here that writes there
//       (c="rm -rf …skills/x"; $c), or a program xargs feeds: asked. In PowerShell ($s = …, Get-…, $_), $s alone prints
//       its value and $_ -match … is a test: only & $s, . $s and iex $s run it
//     - code given as text (node -e, python -c …) that writes or runs something (writeFileSync, rmSync, os.system,
//       child_process …) and names the folder, a variable given it, or runs inside it: asked. Code that only reads
//       (realpathSync, readFileSync, console.log) is not
//     - the rest that can't be read (a heredoc a shell or an unknown program reads, an open quote …) that names the
//       folder: asked. A heredoc written to a file (cat > x <<EOF) is data (prohibit-match.js heredocOf)
//   The variable the script itself is run from (S=$(ls -d …skills…/x.mjs); node "$S") is not a write.
//   A folder with the same name somewhere else (a repository's own .crunch-code/skills) is not the folder: a word
//   placed there that can't be joined to another folder does not name it (namedLeft). Those are the script a program
//   runs (timeout 240 node .crunch-code/skills/x/scripts/a.mjs --out "$T"), a path written in full with a folder
//   before the name (C:/work/repo/.crunch-code/skills/x), and a relative path from a folder known here
//   (git status .crunch-code/skills/, S=.crunch-code/skills/x) when the command has no word for the home folder
//   (~, $HOME, %USERPROFILE%, os.homedir(), the data folder's parent: homeBase) and tells no program another folder
//   (git -C). Then a value decided when the command runs ("$T", "$(mktemp -d)") is not asked.
//   Join-Path $HOME .crunch-code/skills still names it.
// Installing a skill there from the skill smith's "install?" and the GUILD's own edits are the server's own
// actions: they never come here.
import fs from 'node:fs';
import path from 'node:path';
import { dataPath, sameDataRoot, shortPathHint } from '../data-root.js';
import { DATA_DIR } from '../settings.js';
import { SKILLS_DIR, LINKS_ROOT } from './index.js';
import { parseCommand, commandWritesFromParsed, placeWord, codeWrites, inlinePaths, inlineTransferCode, joinedPath, PS_FILE_CALL, PS_LOOK } from '../prohibit-match.js';
import { realPathSync, SCRATCH_ROOT, scratchParentTarget, scratchParsed, powerShellPaths } from '../tools.js';

export { codeWrites };

const WIN = process.platform === 'win32';

const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/');
  return WIN ? s.toLowerCase() : s;
};
const DATA_DEPTH = DATA_DIR.split(path.sep).length;
// Keep the narrower character set for allowing a bound script call.
const DOS_NAME = /^(?=[^.]{1,8}(?:\.|$))[a-z0-9_-]{1,6}~[1-9]\d*(?:\.[a-z0-9_-]{1,3})?$/i;
const configuredPath = (abs) => dataPath(DATA_DIR, abs, ['skill-links']);

const ROOTS = () => [norm(SKILLS_DIR), norm(LINKS_ROOT)];
const insideHome = (abs) => {
  const a = norm(configuredPath(abs));
  return ROOTS().some((r) => a === r || a.startsWith(`${r}/`));
};
const inScratch = (abs) => {
  const a = norm(configuredPath(abs));
  const root = norm(SCRATCH_ROOT);
  return a === root || a.startsWith(`${root}/`);
};
const inData = (abs) => {
  const a = norm(configuredPath(abs));
  return a === norm(DATA_DIR) || a.startsWith(norm(DATA_DIR) + '/');
};
// A new output can still go through a junction in scratch. Resolve the
// existing parent and the roots, including a data folder that is itself linked.
function linkedHome(abs) {
  abs = configuredPath(abs);
  if (!norm(abs).startsWith(norm(DATA_DIR) + '/')) return null;
  const roots = [SKILLS_DIR, LINKS_ROOT].map((d) => [d, norm(realPathSync(d))]);
  // A second link inside skill-links can point back out to a repo skill.
  // Check the entry as well as the final destination.
  for (let p = path.resolve(abs); norm(p) !== norm(DATA_DIR); p = path.dirname(p)) {
    const real = norm(realPathSync(p));
    for (const [dir, r] of roots) if (real === r || real.startsWith(`${r}/`)) return dir;
    if (real === norm(p)) break;
  }
  return null;
}
const writesHome = (abs) => insideHome(abs) || (inScratch(abs) && !!linkedHome(abs));
// placeWord collapses ".." before resolving links. A shell can follow a
// scratch link first, so keep a protected directory that would disappear.
function linkedParent(text, cwd) {
  if (!text.includes('..')) return null;
  const target = scratchParentTarget(text, cwd);
  if (target) {
    if (insideHome(target)) return target;
    const linked = linkedHome(target);
    if (linked) return linked;
  }
  const parts = text.split(/[\\/]/);
  for (const [i, part] of parts.entries()) {
    if (part !== '..') continue;
    const dir = placeWord(i ? parts.slice(0, i).join('/') : '.', cwd);
    if (dir && inScratch(dir) && writesHome(dir)) return dir;
  }
  return null;
}
// For an unresolved filename, a directory before the first expansion can
// already resolve into the protected tree. Leave other scratch paths alone.
function scratchTarget(text, cwd) {
  const at = text.search(/[$%`]/);
  const end = at < 0 ? text.length : Math.max(text.lastIndexOf('/', at), text.lastIndexOf('\\', at)) + 1;
  const fixed = text.slice(0, end) || '.';
  if (linkedParent(fixed, cwd)) return true;
  const abs = placeWord(fixed, cwd);
  if (!abs) return false;
  if (inScratch(abs)) return writesHome(abs);
  // A joined path or a preceding "cd link/.." can leave scratch.
  return insideHome(abs) || (!!cwd && inData(cwd) && !!linkedHome(abs));
}
// a quick look before reading the command: its text names the folders (the full path, or ~/.crunch-code/skills,
// $HOME/.crunch-code/skill-links …: the data folder's name followed by skills / skill-links). Compared up to the
// folder's end (a separator, a quote, a space …): ~/.crunch-code/skills-old or skill-backup is another folder
const NAME = path.basename(DATA_DIR).toLowerCase();
const ENDS = '(?=$|[/"\'\\s;|&),*?`$}])';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesHome = (text) => {
  const t = String(text || '').replace(/[\\/]+/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  if (ROOTS().some((r) => new RegExp(`${esc(r)}${ENDS}`).test(low))) return true;
  return new RegExp(`${esc(NAME)}/(skills|skill-links)${ENDS}`).test(low.toLowerCase());
};
// the text names the data folder itself (its full path, or its name as a folder: cd ~/.crunch-code && mkdir -p
// skills/z, C=~/.crunch-code && rm -rf $C/skills/y): the command is read too, and what it writes is placed.
// A non-skill exception by itself does not taint a variable. For writes
// under scratch, writesHome also checks where the target lands.
const DATA_EXCEPT = new Set(['scratch', 'worktrees', 'gamemaster', 'partners']);
const HAS_DOTDOT = /(?:^|[\\/"'\s;|&(,=])\.\.(?=$|[\\/"'\s;|&),*?`$}])/;
const HAS_SKILL_WORD = /(?:^|[\\/"'\s;|&(,=])(skills|skill-links)(?=$|[\\/"'\s;|&),*?`$}])/i;
const namesData = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  const data = norm(DATA_DIR);
  const forms = [data, data.replace(/^([a-z]):/i, (_, l) => `/${l.toLowerCase()}`)];
  const hasFull = forms.some((r) => new RegExp(`${esc(r)}${ENDS}`).test(low));
  const hasName = new RegExp(`(^|[\\s"'=(:/~])${esc(NAME)}${ENDS}`).test(low.toLowerCase());
  if (!hasFull && !hasName) return false;
  if (HAS_DOTDOT.test(t)) return true;
  // check every mention of the data folder name: if every one goes straight into a non-skill exception folder, skip
  const lowAll = t.toLowerCase();
  const re = new RegExp(`(^|[\\s"'=(:/~])${esc(NAME)}(?=$|[/"'\\s;|&),*?\`$}])`, 'g');
  let saw = false;
  let m;
  while ((m = re.exec(lowAll))) {
    saw = true;
    const after = lowAll.slice(m.index + m[0].length);
    const sub = /^\/([a-z0-9_-]+)(?=$|[/"'\s;|&),*?`$}])/.exec(after);
    if (!sub || !DATA_EXCEPT.has(sub[1])) return true;
  }
  return !saw;
};

// a path written in full with a folder before the data folder's name (C:/work/repo/.crunch-code/…, Git Bash's
// /c/work/repo/.crunch-code/…). A drive or / alone before it is not enough: such a value can be put after another
// folder ("$HOME$S"). Git Bash's other folders (/tmp, /usr) are elsewhere on the disk: not placed here
const ROOT = WIN ? /^([A-Za-z]:\/|\/[A-Za-z]\/)/ : /^\//;
const deepAbsolute = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const root = ROOT.exec(t);
  if (!root) return false;
  const at = t.toLowerCase().indexOf(`/${NAME}/`);
  return at < 0 || at + 1 > root[0].length;
};
const plain = (t) => t != null && !/[$%~]/.test(t);
const isAbs = (t) => /^([A-Za-z]:[\\/]|[\\/])/.test(String(t || ''));

// a word for the user's home folder, where the data folder is by default: a relative path joined to it
// (Join-Path $HOME .crunch-code/skills, "$HOME/$S", os.homedir()) can reach the home skills. Also the data folder's
// parent written alone (C:/Users/me, /c/Users/me $S), not followed by a folder name
const HOME_WORDS = /(^|[\s"'=(:;|&,])~(?=[\\/"'\s;|&),]|$)|\$\{?HOME\b|\$env:(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH)\b|%(USERPROFILE|HOMEPATH|HOMEDRIVE|HOME)%|\$\{?USERPROFILE\b|homedir|expanduser|Path\.home|GetFolderPath|getenv\(\s*['"](HOME|USERPROFILE)|environ(\.get\(|\[)\s*['"](HOME|USERPROFILE)|env\.(HOME|USERPROFILE)\b/i;
function homeBase(text) {
  const t = String(text || '').replace(/\\/g, '/');
  if (HOME_WORDS.test(t)) return true;
  const low = t.toLowerCase();
  const parent = path.dirname(DATA_DIR).replace(/\\/g, '/').toLowerCase();
  const forms = [parent, parent.replace(/^([a-z]):/, (_, l) => `/${l}`)];
  for (const p of forms) {
    for (let at = low.indexOf(p); at >= 0; at = low.indexOf(p, at + 1)) {
      if (/^\/?(?=["'\s;|&),$%]|$)/.test(low.slice(at + p.length))) return true;
    }
  }
  return false;
}

// a word placed outside the home folders that names a folder of the same name, and can't be joined to another folder
// (see the head of this file): the script a program runs, a path written in full, or a relative path from a folder
// known here (the repository's own .crunch-code/skills given to git status, cat, cp …) when the command has no word
// for the home folder and does not tell the program another folder (git -C)
const elsewhere = (wd, ctx) => {
  if (!wd.abs.length || !wd.abs.every((a) => !insideHome(a))) return false;
  if (wd.script || (deepAbsolute(wd.text) && deepAbsolute(wd.alt))) return true;
  return !isAbs(wd.text) && !isAbs(wd.alt) && plain(wd.text) && !wd.dirOpt && !ctx.homeBase;
};
// a variable's value (S=C:/work/repo/.crunch-code/skills/x, S=.crunch-code/skills/x) placed the same way: a relative
// value from every folder the command runs in (S=…; cd ..; rm -rf "$S" is another place)
const valueElsewhere = (v, ctx) => {
  if (!v || !plain(v.text) || !plain(v.alt)) return false;
  if (deepAbsolute(v.text) && deepAbsolute(v.alt)) return [placeWord(v.text, null), placeWord(v.alt, null)].every((a) => a && !insideHome(a));
  if (isAbs(v.text) || isAbs(v.alt) || ctx.homeBase || !ctx.cwds.length || ctx.cwds.some((c) => !c)) return false;
  return ctx.cwds.every((c) => [v.text, v.alt].every((t) => {
    const a = placeWord(t, c);
    return a && !insideHome(a);
  }));
};

// does the command still name the home folders once the words that name a folder of the same name elsewhere are
// taken out? (each word as many times as the commands it was found in: the same text elsewhere in the line stays)
function namedLeft(command, w, ctx) {
  const found = new Map();
  const add = (text, src) => {
    if (!found.has(text)) found.set(text, new Set());
    found.get(text).add(src);
  };
  for (const wd of w.words || []) if (namesHome(wd.text) && elsewhere(wd, ctx)) add(wd.text, wd.src);
  for (const a of w.assigns || []) for (const v of a.vals || []) if (v && namesHome(v.text) && valueElsewhere(v, ctx)) add(v.text, a.src);
  // the words are read without their quotes ('a','b' in PowerShell's foreach is the one word a,b): so is the command
  let left = String(command || '').replace(/["']/g, '');
  for (const [text, srcs] of found) {
    for (let k = 0; k < srcs.size; k++) {
      const at = left.indexOf(text);
      if (at < 0) break;
      left = left.slice(0, at) + left.slice(at + text.length);
    }
  }
  return namesHome(left);
}

// op: an approval's details.op (tools.js describeForApproval and each harness) → { paths: [shown…] } or null
export function skillsHomeWrite(op, { pathsOnly = false } = {}) {
  if (!op || typeof op !== 'object') return null;
  if (op.kind === 'write') {
    const hit = (op.paths || []).map((p) => linkedParent(p, op.cwd) || (op.cwd ? path.resolve(op.cwd, p) : p)).filter(writesHome);
    return hit.length ? { paths: hit } : null;
  }
  if (op.kind !== 'command' || !op.command) return null;
  const names = namesHome(op.command);
  // a command that names a folder variable Crunch Code gave it (op.vars: CRUNCH_SCRATCH, inside the data folder) is read
  // too: "$CRUNCH_SCRATCH/../../skills/x" names no folder, its value does
  const viaVars = Object.keys(op.vars && typeof op.vars === 'object' ? op.vars : {}).some((k) => new RegExp(`\\$\\{?(env:)?${k}(?![A-Za-z0-9_])|%${k}%`, 'i').test(op.command));
  // A relative write through a scratch link need not name either folder.
  const possibleAlias = shortPathHint(op.command) || (WIN && DATA_DIR.includes('~') && HAS_SKILL_WORD.test(op.command))
    || ((shortPathHint(op.cwd) || shortPathHint(DATA_DIR)) && op.cwd && inData(op.cwd));
  if (!names && !viaVars && !possibleAlias && !namesData(op.command) && !/[\\/]scratch[\\/]/i.test(op.command)
    && !(op.cwd && (inScratch(op.cwd) || insideHome(op.cwd)))) return null;
  let parsed, w;
  try {
    // (op.vars: the folders Crunch Code gave the session's commands, CRUNCH_SCRATCH: read as their values)
    parsed = op.parsed;
    if (!parsed || (pathsOnly && !parsed.units?.length)) {
      parsed = parseCommand(op.command, op.dialect || 'both', op.cwd || null, { followVars: true, vars: op.vars });
    }
    parsed = scratchParsed(parsed);
    w = commandWritesFromParsed(parsed, op.cwd || null);
  } catch {
    if (pathsOnly) return null;
    return names || (op.cwd && writesHome(op.cwd)) ? { paths: [SKILLS_DIR] } : null;
  }
  const hit = w.paths.filter(writesHome);
  for (const wd of w.words) {
    if (!wd.write) continue;
    const dir = linkedParent(wd.text, wd.cwd) || (wd.alt !== wd.text && linkedParent(wd.alt, wd.cwd));
    if (dir) hit.push(dir);
  }
  if (op.cwd && w.rels.length) {
    const fromHome = writesHome(op.cwd);
    for (const r of w.rels) {
      const abs = path.resolve(op.cwd, r);
      if (fromHome || writesHome(abs) || linkedParent(r, op.cwd)) hit.push(abs);
    }
  }
  // a word written with variables this command gave values (C=~/.crunch-code && mkdir -p $C/skills/z): any of them
  // that lands in the folders
  for (const x of w.varWords || []) hit.push(...valuePlaces(x, w).filter(writesHome));
  if (hit.length) return { paths: hit, why: 'path' };
  // Sh already checked unplaced writes. A second guess based on the name
  // alone would flag a script invocation that uses a DOS alias.
  if (pathsOnly) return null;
  const ctx = { parsed, homeBase: homeBase(op.command), cwds: w.cwds || [op.cwd || null], ps: PS_LOOK.test(op.command), command: op.command, cwd: op.cwd || null, vars: op.vars || null };
  const why = unplaced(w, namedLeft(op.command, w, ctx), ctx);
  return why ? { paths: [SKILLS_DIR], why } : null;
}

// the variables a text uses: $S, ${S}, %S% (not PowerShell's automatic/constant variables)
const NOT_VARS = new Set(['null', 'true', 'false', 'lastexitcode', 'erroractionpreference', 'psversiontable', 'psscriptroot', 'pid', 'matches', 'args', 'input', 'pscmdlet', 'iswindows', 'islinux', 'ismacos']);
const varsIn = (text) => [...String(text || '').matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g)].map((m) => m[1] || m[2]).filter((n) => !NOT_VARS.has(n.toLowerCase()));

// a variable's value that is sure when the command runs: given here once, in the line's own shell and not after
// && or inside if / a loop / a pipe (prohibit-match.js assignAt: sure, no chain), one plain word, set before its first
// use, and named nowhere else in the line than that assignment and $S / ${S} / %S% (not read S, S+=…, ${S:-…}); names
// compared without case. → the value, or null
function sureValue(name, assigns, line) {
  const low = name.toLowerCase();
  const recs = (assigns || []).filter((a) => a.names.some((x) => x.toLowerCase() === low));
  if (!recs.length || recs.some((a) => !a.sure || a.chain != null)) return null;
  const vals = new Set(recs.map((a) => {
    const v = (a.vals || [])[a.names.findIndex((x) => x.toLowerCase() === low)];
    return v && v.text === v.alt && v.text && !/[$%`*?[\]\u0000]/.test(v.text) ? v.text : null;
  }));
  if (vals.size !== 1 || vals.has(null)) return null; // ('both': the same assignment read as sh and as cmd)
  const count = (re) => (line.match(new RegExp(re, 'gi')) || []).length;
  // (as a word of a command only: the c of Git Bash's /c/Users is not the variable C)
  const lead = '(?:^|[\\s;&|(])';
  const sets = count(`${lead}(?:(?:export|set|local|declare|typeset|readonly)\\s+)?${name}=`);
  const other = count(`${lead}${name}(?=$|[\\s;&|)])`) + count(`${lead}${name}\\+=`) + count(`\\$\\{${name}[^}\\w]`) + count(`\\$${name}\\s*=(?!=)`);
  if (sets !== 1 || other) return null;
  const setAt = line.search(new RegExp(`${lead}(?:(?:export|set|local|declare|typeset|readonly)\\s+)?${name}=`, 'i'));
  const useAt = line.search(new RegExp(`\\$\\{?${name}(?!\\w)|%${name}%`, 'i'));
  return setAt >= 0 && setAt < useAt ? [...vals][0] : null;
}
// a word written with variables (varWords: mkdir -p "$C/.crunch-code/skills") put together from their sure values and
// placed from the folder it is written in: where it writes, or null when a value is not sure here
function valuePlace(x, w, line) {
  if (x.sub) return null;
  const names = varsIn(x.text);
  if (!names.length) return null;
  let out = x.text;
  for (const n of names) {
    const v = sureValue(n, w.assigns, String(line || ''));
    if (v == null) return null;
    out = out.replace(new RegExp(`\\$\\{${n}\\}|\\$${n}(?![A-Za-z0-9_])|%${n}%`, 'gi'), () => v);
  }
  return /[$%`\u0000]/.test(out) ? null : placeWord(out, x.cwd || null);
}
// every place the word can write with the plain values this command gives its variables (sure or not: C=a; …; C=b,
// for C in a b): to stop a write that any of them puts in the folders. [] when a variable has no plain value here
function valuePlaces(x, w) {
  if (x.sub) return [];
  let forms = [x.text];
  for (const n of varsIn(x.text)) {
    const low = n.toLowerCase();
    const vals = [...new Set((w.assigns || []).flatMap((a) => a.names.map((nm, k) => (nm.toLowerCase() === low ? (a.vals || [])[k] : null)).filter(Boolean)).filter((v) => v.text === v.alt && v.text && !/[$%`*?[\]\u0000]/.test(v.text)).map((v) => v.text))];
    if (!vals.length) return [];
    const re = new RegExp(`\\$\\{${n}\\}|\\$${n}(?![A-Za-z0-9_])|%${n}%`, 'gi');
    forms = forms.flatMap((f) => vals.map((v) => f.replace(re, () => v))).slice(0, 16);
  }
  return forms.filter((f) => !/[$%`\u0000]/.test(f)).map((f) => linkedParent(f, x.cwd) || placeWord(f, x.cwd || null)).filter(Boolean);
}
// Does every home-like path token inside an assignment source resolve outside the home skills folders?
// (e.g. PowerShell `$F = @('scripts/a.mjs', '.crunch-code/skills/x/SKILL.md')` in a repo without $HOME / ~ / ..)
function srcElsewhere(src, ctx) {
  if (homeBase(src) || ctx.homeBase || HAS_DOTDOT.test(src)) return false;
  const tokens = String(src || '').split(/[\s'"`,;()[\]{}|&<>=]+/).filter(Boolean);
  const refs = tokens.filter((t) => namesHome(t));
  if (!refs.length) return false;
  return refs.every((t) => {
    if (!plain(t)) return false;
    if (deepAbsolute(t)) {
      const a = placeWord(t, null);
      return !!a && !insideHome(a);
    }
    if (isAbs(t) || !ctx.cwds.length || ctx.cwds.some((c) => !c)) return false;
    return ctx.cwds.every((c) => {
      const a = placeWord(t, c);
      return !!a && !insideHome(a);
    });
  });
}

// a PowerShell command: $s alone prints its value and $_ -match … is a test; only &, . or iex run it
const callsVar = (command, n) => new RegExp(`(^|[\\s;|&({])(&|\\.|iex|Invoke-Expression)\\s+["']?\\$\\{?${n}\\b`, 'i').test(command);
const PIPE_VARS = new Set(['_', 'psitem']);
const READS_FILE = /(^|[\s|;&(])(cat|head|tail|type|gc|get-content|less|more|tac|sed|awk|jq|sort|uniq|cut|grep|rg|findstr|select-string|xargs)\b|</i;

// Check complete statements in the decoded prefix, including text the parser
// may have split into nested units. Keep executable lookup and Node options
// out of the setup. A reference must come from an earlier simple assignment.
function safeScriptSetup(text, known = new Set(['env:crunch_scratch'])) {
  // PowerShell also treats smart quotes as delimiters.
  if (HAS_DOTDOT.test(text) || /[\u2018-\u201f]/.test(text)) return false;
  const env = /^env:(?:temp|tmp|tmpdir|home|userprofile|appdata|localappdata|codex_home|crunch_(?:data_dir|browser_profiles|claude_bin|codex_bin))$/;
  const literal = /^(?:"[^"$]+"|'[^'$]+')$/;
  for (const raw of text.split(/[;\n]/)) {
    const s = raw.trim();
    if (!s) continue;
    const guard = /^if\s*\(\s*(?:\$(\w+)|\[(?:System\.)?IO\.Path\]::GetFullPath\(\$(\w+)\))\s+-[ci]?ne\s+("[^"$]+"|'[^'$]+')\s*\)\s*\{\s*throw\s+("[^"$]+"|'[^'$]+')\s*\}$/i.exec(s);
    if (guard) {
      if (!known.has((guard[1] || guard[2]).toLowerCase())) return false;
      continue;
    }
    const assignment = /^\$((?:env:)?[a-z_]\w*)\s*=\s*(.+)$/i.exec(s);
    if (!assignment) return false;
    const name = assignment[1].toLowerCase();
    if (name.startsWith('env:') && !env.test(name)) return false;
    const value = assignment[2];
    if (!literal.test(value)) {
      const source = /^\$((?:env:)?\w+)$/i.exec(value)
        || /^"\$((?:env:)?\w+)(?:[\\/][^"$]+)?"$/i.exec(value)
        || /^Join-Path\s+\$((?:env:)?\w+)\s+(.+)$/i.exec(value);
      if (!source || !known.has(source[1].toLowerCase()) || (source[2] && !literal.test(source[2]))) return false;
    }
    known.add(name);
  }
  return true;
}

// A .NET file call makes the parser keep the entire PowerShell body as
// code. Do not attribute the name of a later script to a directory creation
// with a separately verified target. All other writes are still inspected.
function createsSessionDirectory(text, ctx) {
  const root = ctx.vars?.CRUNCH_SCRATCH;
  if (!root || (WIN && !/^[a-z]:[\\/]/i.test(root)) || norm(path.dirname(root)) !== norm(SCRATCH_ROOT) || ctx.parsed.funcs?.size) return false;
  const pair = /(?:^|[;\n])\s*\$([a-z_]\w*)\s*=\s*Join-Path\s+\$env:CRUNCH_SCRATCH\s+(["'])([\w-]+)\2\s*[;\n]\s*\[(?:System\.)?IO\.Directory\]::CreateDirectory\(\s*\$\1\s*\)\s*(?:\|\s*Out-Null\s*)?(?=[;\n]|$)/i.exec(text);
  if (!pair || codeWrites(text.slice(pair.index + pair[0].length))) return false;
  if (!safeScriptSetup(text.slice(0, pair.index), new Set(['env:crunch_scratch', 'home', 'env:userprofile']))) return false;
  const target = path.join(root, pair[3]);
  try {
    if (!fs.lstatSync(SCRATCH_ROOT).isDirectory() || !fs.lstatSync(root).isDirectory()) return false;
    const entry = fs.lstatSync(target, { throwIfNoEntry: false });
    return (!entry || entry.isDirectory()) && inScratch(realPathSync(target)) && !writesHome(target);
  } catch {
    return false;
  }
}

// Accept a DOS name only in the configured data root. A literal tilde or
// a junction with the same spelling is not an alias for the directory.
function shortScriptTarget(script) {
  if (!WIN || !/^[a-z]:[\\/]/i.test(DATA_DIR) || !/^[a-z]:[\\/]/i.test(script)) return null;
  const parts = path.resolve(script).split('\\');
  if (parts.slice(DATA_DEPTH).some((p) => p.includes('~'))) return null;
  try {
    const root = fs.realpathSync.native(DATA_DIR);
    if (!/^[\p{L}\p{N}_ .:\\-]+$/u.test(root)) return null;
    if (!sameDataRoot(root, DATA_DIR, DOS_NAME) || !sameDataRoot(root, parts.slice(0, DATA_DEPTH).join('\\'), DOS_NAME)) return null;
    // Do not infer a missing script from the nearest existing parent.
    return fs.statSync(script).isFile() ? norm(fs.realpathSync.native(script)) : null;
  } catch {
    return null;
  }
}

// PowerShell: $r = "node"; & $r "<skill script>" ... . Only the first argument is
// the script. Require one unconditional binding immediately before this call in
// the same shell. Keep unknown programs, outputs, redirections and opaque text.
function boundScriptCall(vp, w, ctx) {
  if (!vp.callOp || vp.pipeFrom.length || !/^\$\w+$/.test(vp.text)) return false;
  if (w.paths.length || w.rels.length || w.varWords.length || w.others.length || w.codes.length || ctx.parsed.funcs?.size) return false;
  const [script, ...args] = vp.args;
  if (!script || !path.isAbsolute(script) || !insideHome(script) || HAS_DOTDOT.test(script)) return false;
  if (!/^[\p{L}\p{N}_ .:/\\~-]+\.[cm]?js$/iu.test(script) || args.some((a) => !/^[\w.-]+$/.test(a))) return false;
  // A turn's link may point to a repository skill. It must still lead to
  // the same script in that skill, including through any nested links.
  // Check the ASCII suffix before case folding. The parent path may be Unicode.
  const suffix = path.resolve(script).replace(/[\\/]+/g, '/').match(/\/skills\/[\w-]+\/scripts\/[\w.-]+$/i)?.[0];
  if (!suffix) return false;
  const tail = WIN ? suffix.toLowerCase() : suffix;
  const abs = norm(script);
  const real = script.includes('~') || (WIN && DATA_DIR.includes('~')) ? shortScriptTarget(script) : norm(realPathSync(script));
  if (!real) return false;
  if (real !== abs && real !== norm(realPathSync(DATA_DIR)) + tail
    && (!ctx.cwd || real !== norm(realPathSync(ctx.cwd)) + '/.crunch-code' + tail)) return false;
  // Test adjacency on the decoded -Command argument, not the outer shell's quoting.
  let body = ctx.command;
  if (vp.via.length) {
    if (vp.via.length !== 1 || !/^(pwsh|powershell) -Command$/.test(vp.via[0])) return false;
    const outer = ctx.parsed.units.filter((u) => !u.via?.length);
    if (outer.length !== 1 || outer[0].args.at(-2)?.alt?.toLowerCase() !== '-command') return false;
    if (w.assigns.some((a) => a.dialect !== 'pwsh')
      || outer[0].args.slice(0, -2).some((a) => !/^-(?:NoProfile|NoLogo|NonInteractive)$/i.test(a.alt))) return false;
    body = outer[0].args.at(-1).text;
  }
  // Another use of the protected path (including syntax the write scanner
  // does not understand) must keep the original warning.
  const call = ctx.parsed.units.find((u) => u.callOp && u.first === vp.text);
  const line = body.trimEnd().replace(/;(\s*exit\s+\$LASTEXITCODE)?$/i, '').trimEnd();
  if (!call?.src || !line.endsWith(call.src) || /[#`]/.test(line)) return false;
  const before = line.slice(0, -call.src.length);
  if (namesHome(before)) return false;
  const name = vp.text.slice(1).toLowerCase();
  const bindings = w.assigns.filter((a) => a.names.some((n) => n.toLowerCase() === name));
  if (bindings.length !== 1 || bindings[0].dialect !== 'pwsh' || !bindings[0].ps) return false;
  const binding = bindings[0].src;
  if (!/^\$\w+\s*=\s*(?:"node(?:\.exe)?"|'node(?:\.exe)?'|\(Get-Command\s+node(?:\.exe)?\)\.Source)$/i.test(binding)) return false;
  if ((line.match(new RegExp(`\\$${name}\\b`, 'gi')) || []).length !== 2) return false;
  const last = new RegExp(`(?:^|;)\\s*${esc(binding)}\\s*[;\\n]\\s*$`).exec(before);
  return !!last && safeScriptSetup(before.slice(0, last.index));
}

// Statement-level taint tracking for unplaced writes (commandWrites):
// only variables, pipes, block calls, or command substitutions tainted by the home skills folders
// trigger an unplaced write warning. Unrelated environment variables ($OLDPWD, $SCRATCH, etc.)
// are not tainted merely because a home skill script was named earlier on the line.
function unplaced(w, named, ctx) {
  const given = new Set(); // lowercased variable names assigned anywhere in the command
  const home = new Set(); // lowercased variable names tainted by home skills
  const dataVars = new Set(); // lowercased variable names tainted by DATA_DIR itself
  const cut = new Set(); // lowercased variable names whose assignment mentioned a skills folder (for ${S#...})
  const values = new Map(); // lowercased name -> [value | null]
  // A PowerShell Join-Path is an expression. Only a subsequent write of
  // its result, directly or via an assignment, is relevant here.
  const joins = new Set(), paths = new Map();
  for (const u of ctx.parsed.units) {
    const joined = joinedPath(u, paths);
    if (joined && powerShellPaths(joined, ctx.parsed).some((p) => scratchTarget(p, u.cwd))) joins.add(u.src.trim());
  }
  for (const a of w.assigns || []) {
    a.names.forEach((n, k) => {
      const low = n.toLowerCase();
      given.add(low);
      if (joins.has(a.src.trim())) home.add(low);
      const v = (a.vals || [])[k] || null;
      values.set(low, [...(values.get(low) || []), v && a.block ? { ...v, block: true } : v]);
      if (namesHome(a.src)) {
        cut.add(low);
        if (!valueElsewhere(v, ctx) && !srcElsewhere(a.src, ctx)) home.add(low);
      } else if (namesData(a.src)) {
        dataVars.add(low);
        if (HAS_SKILL_WORD.test(a.src)) home.add(low);
      }
    });
  }
  // Propagate taint through chained assignments (e.g. C=$DATA; c="rm -rf $C/skills/x"; foreach ($f in $S))
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const a of w.assigns || []) {
      const used = varsIn(a.src).map((n) => n.toLowerCase());
      const hitsHome = used.some((u) => home.has(u)) || (used.some((u) => dataVars.has(u)) && HAS_SKILL_WORD.test(a.src));
      const hitsData = used.some((u) => dataVars.has(u));
      for (const n of a.names) {
        const low = n.toLowerCase();
        if (hitsHome && !home.has(low)) {
          home.add(low);
          changed = true;
        }
        if (hitsData && !dataVars.has(low)) {
          dataVars.add(low);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const carved = (text) => [...String(text || '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[#%/]/g)].some((m) => cut.has(m[1].toLowerCase()));
  const holdsHome = (text) => namesHome(text) || carved(text) || varsIn(text).some((n) => {
    const low = n.toLowerCase();
    return home.has(low) || (dataVars.has(low) && HAS_SKILL_WORD.test(text));
  });
  const dataRoot = norm(DATA_DIR);
  const pipeHoldsHome = (pipeFrom, cwd) => {
    const list = pipeFrom || [];
    return list.some((s) => holdsHome(s) || (namesData(s) && HAS_SKILL_WORD.test(s)) || (cwd && norm(configuredPath(cwd)) === dataRoot && HAS_SKILL_WORD.test(s)));
  };
  const taintedBlockCall = (w.blockCalls || []).some((bc) => (bc.args || []).some((a) => holdsHome(a)));
  const subHome = (x) => (x.subs || []).some((t) => joins.has(t.trim()) || holdsHome(t) || (named && READS_FILE.test(t))) || (!(x.subs || []).length && named);

  const word = (w.varWords || []).find((x) => {
    if (valuePlace(x, w, ctx.command)) return false;
    if (holdsHome(x.text) || (x.cwd && writesHome(x.cwd)) || scratchTarget(x.text, x.cwd || ctx.cwd)) return true;
    if (x.sub && subHome(x)) return true;
    const used = varsIn(x.text).map((n) => n.toLowerCase());
    if (used.some((n) => PIPE_VARS.has(n)) && pipeHoldsHome(x.pipeFrom, x.cwd)) return true;
    if (taintedBlockCall && (x.via || []).includes('{ }') && used.some((n) => !given.has(n))) return true;
    return false;
  });
  if (word) return `a word written: ${word.text}`;

  const progHome = (vp) => {
    const n = varsIn(vp.text)[0];
    if (!n) return false;
    const low = n.toLowerCase();
    const ranBy = (vp.via || []).some((v) => !['( )', '{ }', '$( )', '` `'].includes(v));
    if (ctx.ps && !ranBy && !vp.callOp && !callsVar(ctx.command, n)) return false;
    const homeArg = () => vp.args.some((a) => holdsHome(a) || ctx.cwds.some((c) => scratchTarget(a, c)));
    if (!given.has(low)) return homeArg() || pipeHoldsHome(vp.pipeFrom, null);
    const vals = values.get(low) || [];
    if (vals.length && vals.every((v) => v && v.block)) return false;
    if (boundScriptCall(vp, w, ctx)) return false;
    const oneWord = (v) => !!v && !/\s/.test(String(v.text || '').trim()) && !/\s/.test(String(v.alt || '').trim()) && !namesHome(v.text) && !namesHome(v.alt) && !carved(v.text) && !varsIn(v.text).some((m) => home.has(m.toLowerCase()));
    if (vals.length && vals.every(oneWord)) return homeArg();
    if (vals.some((v) => !v || !plain(v.text) || !plain(v.alt))) return home.has(low) || homeArg();
    return vals.some((v) => /\s/.test(v.alt.trim()) && !!skillsHomeWrite({ kind: 'command', command: [v.alt, ...(vp.args || [])].join(' '), dialect: 'posix', cwd: ctx.cwd, ...(ctx.vars ? { vars: ctx.vars } : {}) }));
  };
  const prog = (w.varProgs || []).find(progHome);
  if (prog) return `a program in a variable: ${prog.text}`;

  const fedHit = (w.fed || []).find((f) => {
    const pf = typeof f === 'string' ? [] : f.pipeFrom || [];
    const cwd = typeof f === 'string' ? null : f.cwd;
    if (cwd && writesHome(cwd)) return true;
    if (pf.length) return pipeHoldsHome(pf, cwd);
    return named || (namesData(ctx.command) && HAS_SKILL_WORD.test(ctx.command));
  });
  if (fedHit) return `a program xargs feeds: ${typeof fedHit === 'string' ? fedHit : fedHit.prog}`;

  // Relative write after an unresolved cd: block if the relative path names skills or cd target was tainted
  const cdTainted = (w.cdTargets || []).some((c) => holdsHome(c.text) || namesData(c.text));
  const relHit = (w.rels || []).find((r) => namesHome(r) || (HAS_SKILL_WORD.test(r) && (namesData(ctx.command) || named)) || cdTainted);
  if (relHit) return `a path after cd to a folder not known: ${relHit}`;

  const usesHome = (text) => [...home].some((n) => new RegExp(`\\b${n}\\b`, 'i').test(text));
  const code = (w.codes || []).find((c) => {
    if (!codeWrites(c.text)) return false;
    if (PS_FILE_CALL.test(c.text) && !w.others.length
      && ctx.parsed.opaque?.some((o) => o.prog === 'pwsh' && o.code && o.text === c.text)
      && createsSessionDirectory(c.text, ctx)) return false;
    const text = inlineTransferCode(c.text, true);
    if (namesHome(text) || usesHome(text) || carved(text) || (c.cwd && writesHome(c.cwd))) return true;
    const ps = PS_FILE_CALL.test(text);
    if (!c.cwd || (!inData(c.cwd) && !ps && !shortPathHint(text) && !(shortPathHint(DATA_DIR) && HAS_SKILL_WORD.test(text)))) return false;
    for (const p of inlinePaths(text, true)) {
      const paths = ps ? powerShellPaths(p, ctx.parsed) : [p];
      if (paths.some((s) => scratchTarget(s, c.cwd))) return true;
    }
    return [...text.matchAll(/["'`]([^"'`\r\n]+)["'`]/g)].some((m) => /[\\/]/.test(m[1]) && scratchTarget(m[1], c.cwd));
  });
  if (code) return `code that writes: ${code.text.slice(0, 80)}`;

  const other = (w.others || []).find((t) => namesHome(t) || usesHome(t));
  return other ? `text that can't be read: ${other.slice(0, 80)}` : null;
}
