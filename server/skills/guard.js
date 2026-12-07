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
import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { SKILLS_DIR, LINKS_ROOT } from './index.js';
import { commandWrites, placeWord, codeWrites } from '../prohibit-match.js';

export { codeWrites };

const WIN = process.platform === 'win32';

const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/');
  return WIN ? s.toLowerCase() : s;
};
const ROOTS = () => [norm(SKILLS_DIR), norm(LINKS_ROOT)];
const insideHome = (abs) => {
  const a = norm(abs);
  return ROOTS().some((r) => a === r || a.startsWith(`${r}/`));
};
// a quick look before reading the command: its text names the folders (the full path, or ~/.crunch-code/skills,
// $HOME/.crunch-code/skill-links …: the data folder's name followed by skills / skill-links). Compared up to the
// folder's end (a separator, a quote, a space …): ~/.crunch-code/skills-old or skill-backup is another folder
const NAME = path.basename(DATA_DIR).toLowerCase();
const ENDS = '(?=$|[/"\'\\s;|&),*?`$}])';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesHome = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  if (ROOTS().some((r) => new RegExp(`${esc(r)}${ENDS}`).test(low))) return true;
  return new RegExp(`${esc(NAME)}/(skills|skill-links)${ENDS}`).test(low.toLowerCase());
};
// the text names the data folder itself (its full path, or its name as a folder: cd ~/.crunch-code && mkdir -p
// skills/z, C=~/.crunch-code && rm -rf $C/skills/y): the command is read too, and what it writes is placed
const namesData = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  const data = norm(DATA_DIR);
  if ([data, data.replace(/^([a-z]):/i, (_, l) => `/${l.toLowerCase()}`)].some((r) => new RegExp(`${esc(r)}${ENDS}`).test(low))) return true;
  return new RegExp(`(^|[\\s"'=(:/~])${esc(NAME)}${ENDS}`).test(low.toLowerCase());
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
export function skillsHomeWrite(op) {
  if (!op || typeof op !== 'object') return null;
  if (op.kind === 'write') {
    const hit = (op.paths || []).filter(insideHome);
    return hit.length ? { paths: hit } : null;
  }
  if (op.kind !== 'command' || !op.command) return null;
  const names = namesHome(op.command);
  // a command that names a folder variable Crunch Code gave it (op.vars: CRUNCH_SCRATCH, inside the data folder) is read
  // too: "$CRUNCH_SCRATCH/../../skills/x" names no folder, its value does
  const viaVars = Object.keys(op.vars && typeof op.vars === 'object' ? op.vars : {}).some((k) => new RegExp(`\\$\\{?(env:)?${k}(?![A-Za-z0-9_])|%${k}%`, 'i').test(op.command));
  if (!names && !namesData(op.command) && !viaVars) return null;
  let w;
  try {
    // (op.vars: the folders Crunch Code gave the session's commands, CRUNCH_SCRATCH: read as their values)
    w = commandWrites(op.command, op.dialect || 'both', op.cwd || null, { followVars: true, vars: op.vars });
  } catch {
    return names ? { paths: [SKILLS_DIR] } : null; // a command we could not read that names the folder: asked
  }
  const hit = w.paths.filter(insideHome);
  if (op.cwd && insideHome(op.cwd)) for (const r of w.rels) hit.push(path.resolve(op.cwd, r));
  // a word written with variables this command gave values (C=~/.crunch-code && mkdir -p $C/skills/z): any of them
  // that lands in the folders
  for (const x of w.varWords || []) hit.push(...valuePlaces(x, w).filter(insideHome));
  if (hit.length) return { paths: hit, why: 'path' };
  const ctx = { homeBase: homeBase(op.command), cwds: w.cwds || [op.cwd || null], ps: PS_LOOK.test(op.command), command: op.command, cwd: op.cwd || null, vars: op.vars || null };
  const why = unplaced(w, namedLeft(op.command, w, ctx), ctx);
  return why ? { paths: [SKILLS_DIR], why } : null;
}

// the variables a text uses: $S, ${S}, %S% (not PowerShell's $null, $true, $false)
const NOT_VARS = new Set(['null', 'true', 'false']);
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
  return forms.filter((f) => !/[$%`\u0000]/.test(f)).map((f) => placeWord(f, x.cwd || null)).filter(Boolean);
}
// a PowerShell command (Claude Code's PowerShell tool is read like sh): $s alone prints its value and $_ -match … is a
// test; a variable runs as a program only after &, . or iex
const PS_LOOK = /\$[A-Za-z_]\w*\s+=\s|\b(Get|Set|New|Remove|Select|Where|ForEach|Test|Join|Split|Out|Write|Invoke|Copy|Move|Resolve|Measure|Sort|Format|Rename)-[A-Z][A-Za-z]+\b|\$_\b|\$PSItem\b|\$env:|-ErrorAction\b|@\(/;
const callsVar = (command, n) => new RegExp(`(^|[\\s;|&({])(&|\\.|iex|Invoke-Expression)\\s+["']?\\$\\{?${n}\\b`, 'i').test(command);
// what a command writes that its text alone does not place (commandWrites): does it reach the folder?
// named: the command names the home folders (namedLeft). Only then does a value decided when it runs count: a
// variable this command does not give a value, a command's output ("$(…)") whose commands are not known, a path in a
// folder cd can't tell
function unplaced(w, named, ctx) {
  const given = new Set();
  const home = new Set();
  const cut = new Set(); // given a value that names a folder of that name: ${S#…} can cut the home folder out of it
  const values = new Map(); // each variable's values given here (null: not one plain word)
  for (const a of w.assigns || []) {
    a.names.forEach((n, k) => {
      given.add(n);
      const v = (a.vals || [])[k] || null;
      values.set(n, [...(values.get(n) || []), v && a.block ? { ...v, block: true } : v]);
      if (!namesHome(a.src)) return;
      cut.add(n);
      if (!valueElsewhere(v, ctx)) home.add(n);
    });
  }
  const unknown = (n) => named && !given.has(n);
  const carved = (text) => [...String(text || '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[#%/]/g)].some((m) => cut.has(m[1]));
  // a word that names the folder, or uses a variable given it here — or one this command does not give a value
  const holdsHome = (text) => namesHome(text) || carved(text) || varsIn(text).some((n) => home.has(n) || unknown(n));
  // a command's output ("$(dirname "$S")/out"): when the command names the home folders, and what runs inside names
  // them, uses such a variable, or reads a file whose text is not known here ("$(cat /tmp/list)"); not
  // "$(mktemp -d)", "$(whoami)"
  const READS_FILE = /(^|[\s|;&(])(cat|head|tail|type|gc|get-content|less|more|tac|sed|awk|jq|sort|uniq|cut|grep|rg|findstr|select-string|xargs)\b|</i;
  const subHome = (x) => named && (!(x.subs || []).length || x.subs.some((t) => holdsHome(t) || READS_FILE.test(t)));
  // (a word whose variables have sure values here is placed: skillsHomeWrite took it when it lands in the folders;
  // anywhere else it writes elsewhere, whatever its text: C=…/scratch/x && mkdir -p "$C/.crunch-code/skills")
  const word = (w.varWords || []).find((x) => !valuePlace(x, w, ctx.command) && ((x.sub && subHome(x)) || holdsHome(x.text) || (x.cwd && insideHome(x.cwd))));
  if (word) return `a word written: ${word.text}`;
  // a program held in a variable ($c): with values given here, a file's path runs that file (not a write) and a
  // command line is read like the command; a value not known is asked (when the command names the home folders)
  const progHome = (vp) => {
    const n = varsIn(vp.text)[0];
    if (!n) return false;
    // run by a program in front (sudo $c, iex $c, bash -c '$c'), not just inside ( ) or { }
    const ranBy = (vp.via || []).some((v) => !['( )', '{ }', '$( )', '` `'].includes(v));
    if (ctx.ps && !ranBy && !callsVar(ctx.command, n)) return false;
    if (!given.has(n)) return named;
    const vals = values.get(n) || [];
    // PowerShell's script block ($get = { param($f) Get-Content $f }; & $get "$s\a.log"): its commands were read here
    // as units of their own (a write in it is judged there), so running it is not a program not known
    if (vals.length && vals.every((v) => v && v.block)) return false;
    // one word that is a program's path, even with a variable in it (A="$LOCALAPPDATA/agy/bin/agy.exe"; "$A" --version):
    // running it is not a write; it can reach the folder only through what it is given (its arguments)
    const oneWord = (v) => !!v && !/\s/.test(String(v.text || '').trim()) && !/\s/.test(String(v.alt || '').trim()) && !namesHome(v.text) && !namesHome(v.alt) && !carved(v.text) && !varsIn(v.text).some((m) => home.has(m));
    if (vals.length && vals.every(oneWord)) return (vp.args || []).some((a) => holdsHome(a));
    if (vals.some((v) => !v || !plain(v.text) || !plain(v.alt))) return true;
    return vals.some((v) => /\s/.test(v.alt.trim()) && !!skillsHomeWrite({ kind: 'command', command: [v.alt, ...(vp.args || [])].join(' '), dialect: 'posix', cwd: ctx.cwd, ...(ctx.vars ? { vars: ctx.vars } : {}) }));
  };
  const prog = (w.varProgs || []).find(progHome);
  if (prog) return `a program in a variable: ${prog.text}`;
  if ((w.fed || []).length) return `a program xargs feeds: ${w.fed[0]}`;
  // a relative path written after cd to a folder not known here (cd "$X" && rm -rf .crunch-code/skills/x)
  if (named && (w.rels || []).length) return `a path after cd to a folder not known: ${w.rels[0]}`;
  const usesHome = (text) => [...home].some((n) => new RegExp(`\\b${n}\\b`).test(text));
  const code = (w.codes || []).find((c) => codeWrites(c.text) && (namesHome(c.text) || usesHome(c.text) || carved(c.text) || varsIn(c.text).some(unknown) || (c.cwd && insideHome(c.cwd))));
  if (code) return `code that writes: ${code.text.slice(0, 80)}`;
  const other = (w.others || []).find((t) => namesHome(t) || usesHome(t));
  return other ? `text that can't be read: ${other.slice(0, 80)}` : null;
}
