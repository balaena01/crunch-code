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
//       this command does not give a value (read, the environment) or a command's output ("$(…)"): asked
//     - a relative path it writes after cd to a folder not known here (cd "$X" && rm -rf .crunch-code/skills/x): asked
//     - a command held in a variable ($c), or a program xargs feeds: asked
//     - code given as text (node -e, python -c …) that writes or runs something (writeFileSync, rmSync, os.system,
//       child_process …) and names the folder, a variable given it, or runs inside it: asked. Code that only reads
//       (realpathSync, readFileSync, console.log) is not
//     - the rest that can't be read (a heredoc, an open quote …) that names the folder: asked
//   The variable the script itself is run from (S=$(ls -d …skills…/x.mjs); node "$S") is not a write.
//   A folder with the same name somewhere else (a repository's own .crunch-code/skills) is not the folder: a word
//   placed there that can't be joined to another folder does not name it (namedLeft). Those are the script a program
//   runs (timeout 240 node .crunch-code/skills/x/scripts/a.mjs --out "$T") and a path written in full with a folder
//   before the name (C:/work/repo/.crunch-code/skills/x). Then a value decided when the command runs ("$T",
//   "$(mktemp -d)") is not asked. A relative path given to anything else (S=.crunch-code/skills/x,
//   Join-Path $HOME .crunch-code/skills) still names it.
// Installing a skill there from the skill smith's "install?" and the GUILD's own edits are the server's own
// actions: they never come here.
import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { SKILLS_DIR, LINKS_ROOT } from './index.js';
import { commandWrites, placeWord } from '../prohibit-match.js';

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
// $HOME/.crunch-code/skill-links …: the data folder's name followed by skills / skill-links)
const NAME = path.basename(DATA_DIR).toLowerCase();
const namesHome = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  return ROOTS().some((r) => low.includes(r)) || low.toLowerCase().includes(`${NAME}/skill`);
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
// a word placed outside the home folders that names a folder of the same name, and can't be joined to another folder
// (see the head of this file): the script a program runs, or a path written in full
const elsewhere = (wd) => wd.abs.length > 0 && wd.abs.every((a) => !insideHome(a)) && (wd.script || (deepAbsolute(wd.text) && deepAbsolute(wd.alt)));
// a variable's value (S=C:/work/repo/.crunch-code/skills/x) placed the same way
const valueElsewhere = (v) => {
  if (!v || !plain(v.text) || !plain(v.alt) || !deepAbsolute(v.text) || !deepAbsolute(v.alt)) return false;
  const abs = [placeWord(v.text, null), placeWord(v.alt, null)];
  return abs.every((a) => a && !insideHome(a));
};

// does the command still name the home folders once the words that name a folder of the same name elsewhere are
// taken out? (each word as many times as the commands it was found in: the same text elsewhere in the line stays)
function namedLeft(command, w) {
  const found = new Map();
  const add = (text, src) => {
    if (!found.has(text)) found.set(text, new Set());
    found.get(text).add(src);
  };
  for (const wd of w.words || []) if (namesHome(wd.text) && elsewhere(wd)) add(wd.text, wd.src);
  for (const a of w.assigns || []) for (const v of a.vals || []) if (v && namesHome(v.text) && valueElsewhere(v)) add(v.text, a.src);
  let left = String(command || '');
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
  if (op.kind !== 'command' || !op.command || !namesHome(op.command)) return null;
  let w;
  try {
    w = commandWrites(op.command, op.dialect || 'both', op.cwd || null);
  } catch {
    return { paths: [SKILLS_DIR] }; // a command we could not read that names the folder: asked
  }
  const hit = w.paths.filter(insideHome);
  if (op.cwd && insideHome(op.cwd)) for (const r of w.rels) hit.push(path.resolve(op.cwd, r));
  if (hit.length) return { paths: hit };
  return unplaced(w, namedLeft(op.command, w)) ? { paths: [SKILLS_DIR] } : null;
}

// the variables a text uses: $S, ${S}, %S%
const varsIn = (text) => [...String(text || '').matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g)].map((m) => m[1] || m[2]);
// code that writes a file or runs something (node, deno, bun, python, ruby, perl, php …). Printing is not a write
const WRITE_CALL = /\b(write\w*|append\w*|createWriteStream|copy\w*|cp(Sync)?|rename\w*|move\w*|unlink\w*|rm\w*|mkdir\w*|makedirs|mkdtemp\w*|symlink\w*|link(Sync)?|truncate\w*|chmod\w*|chown\w*|lchown\w*|utimes\w*|lutimes\w*|remove\w*|touch|dump\w*|save\w*|delete\w*|del)\s*\(/i;
const OPEN_WRITE = /\bopen(Sync)?\s*\([^)]*['"`][wax+>]/i;
const RUNS = /child_process|subprocess|\bos\.(system|popen|exec\w*|spawn\w*)\b|\bexecSync\s*\(|\bexecFile(Sync)?\s*\(|\bspawn(Sync)?\s*\(|\bsystem\s*\(/;
export const codeWrites = (code) => {
  const c = String(code || '').replace(/\b(process\.)?(stdout|stderr)\.write\s*\(/g, '');
  return WRITE_CALL.test(c) || OPEN_WRITE.test(c) || RUNS.test(c);
};

// what a command writes that its text alone does not place (commandWrites): does it reach the folder?
// named: the command names the home folders (namedLeft). Only then does a value decided when it runs count: a
// variable this command does not give a value, a command's output ("$(…)"), a path in a folder cd can't tell
function unplaced(w, named) {
  const given = new Set();
  const home = new Set();
  const cut = new Set(); // given a value that names a folder of that name: ${S#…} can cut the home folder out of it
  for (const a of w.assigns || []) {
    a.names.forEach((n, k) => {
      given.add(n);
      if (!namesHome(a.src)) return;
      cut.add(n);
      if (!valueElsewhere((a.vals || [])[k])) home.add(n);
    });
  }
  const unknown = (n) => named && !given.has(n);
  const carved = (text) => [...String(text || '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[#%/]/g)].some((m) => cut.has(m[1]));
  // a word that names the folder, or uses a variable given it here — or one this command does not give a value
  const holdsHome = (text) => namesHome(text) || carved(text) || varsIn(text).some((n) => home.has(n) || unknown(n));
  if ((w.varWords || []).some((x) => (x.sub && named) || holdsHome(x.text) || (x.cwd && insideHome(x.cwd)))) return true;
  if ((w.varProgs || []).length || (w.fed || []).length) return true;
  // a relative path written after cd to a folder not known here (cd "$X" && rm -rf .crunch-code/skills/x)
  if (named && (w.rels || []).length) return true;
  const usesHome = (text) => [...home].some((n) => new RegExp(`\\b${n}\\b`).test(text));
  if ((w.codes || []).some((c) => codeWrites(c.text) && (namesHome(c.text) || usesHome(c.text) || carved(c.text) || varsIn(c.text).some(unknown) || (c.cwd && insideHome(c.cwd))))) return true;
  return (w.others || []).some((t) => namesHome(t) || usesHome(t));
}
