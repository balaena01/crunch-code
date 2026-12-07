// GameMaster's folder (tools.js GM_ROOT: <data folder>/gamemaster) holds its notes and the user's standing rules for it
// (instructions.md, given to it as rules every turn: host.js instructions). Only GameMaster writes there: a write, a
// removal or a rename by any other session, with any AI and in any permission mode, is the built-in prohibition
// builtin:gamemaster (approvals.js builtinHits: the warning in every mode, FULL too; an ALWAYS answer counts once and
// is never kept; READ refuses it without the warning). GameMaster itself is never stopped by it (approvals.js leaves
// it out for GameMaster's scope). Reading the folder is fine. The server's own writes never come here.
// When this server keeps its data elsewhere (a test server, CRUNCH_DATA_DIR), the default place's folder
// (~/.crunch-code/gamemaster) is covered too, as tools.js OFF_LIMITS covers the default data folder.
//   a file write (our loop's file tools, Claude Code's Write / Edit, Codex's file change, an ACP edit): a path in the
//   folder, the folder itself, or the data folder itself (removing or moving it takes the folder along)
//   a command (prohibit-match.js commandWrites; reading the folder and listing it are not writes):
//     - a path it writes in the folder, the folder itself or the data folder itself (cd ~/.crunch-code && rm -rf
//       gamemaster is followed like any cd)
//     - a relative path it writes while it runs in the folder
//     - when its text names the folder (<data folder name>/gamemaster, or its full path): a write the text alone
//       can't place (a word with a variable that can be the folder or a command's output, a program in a variable, a
//       program xargs feeds, a path after cd to a folder not known, code given as text that writes, a part that
//       can't be read): asked. A variable this command gives only plain values elsewhere is placed (unplaced)
import path from 'node:path';
import { GM_ROOT, OFF_LIMITS, realPathSync } from '../tools.js';
import { commandWrites, codeWrites } from '../prohibit-match.js';

const WIN = process.platform === 'win32';
const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return WIN ? s.toLowerCase() : s;
};
// the folders kept for GameMaster, and the data folders that hold them
const FOLDERS = () => [...new Set([GM_ROOT, ...OFF_LIMITS.map((d) => path.join(d, 'gamemaster'))].map(norm))];
const HOLDERS = () => OFF_LIMITS.map(norm);
const reaches = (abs) => {
  const a = norm(abs);
  return FOLDERS().some((g) => a === g || a.startsWith(`${g}/`)) || HOLDERS().includes(a);
};
// a path (as written, and where it really lands through a link) in the folder, the folder or the data folder itself
export const inGmFolder = (abs) => {
  const p = path.resolve(String(abs));
  return reaches(p) || reaches(realPathSync(p));
};

// does the text name the folder? Its full path (C:/…, Git Bash's /c/…, with \ or /) or <data folder name>/gamemaster,
// up to the folder's end (gamemaster-old is another folder)
const ENDS = '(?=$|[/"\'\\s;|&),*?`$}])';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function namesFolder(text) {
  const t = String(text || '').replace(/\\/g, '/');
  const low = WIN ? t.toLowerCase() : t;
  const full = FOLDERS().flatMap((g) => [g, g.replace(/^([a-z]):/i, (_, l) => `/${l.toLowerCase()}`)]);
  if (full.some((g) => new RegExp(`${esc(g)}${ENDS}`).test(low))) return true;
  const names = [...new Set(OFF_LIMITS.map((d) => path.basename(d).toLowerCase()))];
  return names.some((n) => new RegExp(`${esc(n)}/gamemaster${ENDS}`).test(low.toLowerCase()));
}

// the variables a text uses: $S, ${S}, %S% (not PowerShell's $null, $true, $false)
const NOT_VARS = new Set(['null', 'true', 'false']);
const varsIn = (text) => [...String(text || '').matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g)].map((m) => m[1] || m[2]).filter((n) => !NOT_VARS.has(n.toLowerCase()));

// what a command writes that its text alone does not place (commandWrites) → why it is asked, or null.
// A word written with a variable is asked when it can be in the folder: it names the folder, holds a command's
// output, is written while the command runs in the folder, or uses a variable this command gives no value, or a
// value that names the folder or is not one plain word. A variable given only plain values elsewhere is not
// (P=/tmp/x; cat <folder>/notes.md > $P/out.txt: the folder is only read)
function unplaced(w) {
  const vals = new Map();
  for (const a of w.assigns || []) a.names.forEach((n, k) => vals.set(n, [...(vals.get(n) || []), (a.vals || [])[k] || null]));
  const mayReach = (n) => !vals.has(n) || vals.get(n).some((v) => !v || /[$%`]/.test(v.text) || namesFolder(v.text) || namesFolder(v.alt));
  const word = (w.varWords || []).find((x) => x.sub || namesFolder(x.text) || (x.cwd && inGmFolder(x.cwd)) || varsIn(x.text).some(mayReach));
  if (word) return `a word written: ${word.text}`;
  const prog = (w.varProgs || [])[0];
  if (prog) return `a program in a variable: ${prog.text}`;
  if ((w.fed || []).length) return `a program xargs feeds: ${w.fed[0]}`;
  if ((w.rels || []).length) return `a path after cd to a folder not known: ${w.rels[0]}`;
  const code = (w.codes || []).find((c) => codeWrites(c.text));
  if (code) return `code that writes: ${String(code.text).slice(0, 80)}`;
  const other = (w.others || [])[0];
  return other ? `text that can't be read: ${String(other).slice(0, 80)}` : null;
}

// op: an approval's details.op (tools.js describeForApproval and each harness) → { paths: [shown…], why? } or null
export function gmFolderWrite(op) {
  if (!op || typeof op !== 'object') return null;
  if (op.kind === 'write') {
    const hit = (op.paths || []).map((p) => path.resolve(op.cwd || '.', String(p))).filter(inGmFolder);
    return hit.length ? { paths: hit, why: 'path' } : null;
  }
  if (op.kind !== 'command' || !op.command) return null;
  const named = namesFolder(op.command);
  let w;
  try {
    // (op.vars: the folders Crunch Code gave the session's commands, CRUNCH_SCRATCH: read as their values)
    w = commandWrites(op.command, op.dialect || 'both', op.cwd || null, { followVars: true, vars: op.vars });
  } catch {
    // a command we could not read: asked when it names the folder
    return named ? { paths: [GM_ROOT], why: 'unread' } : null;
  }
  const hit = (w.paths || []).filter(inGmFolder);
  if (op.cwd && inGmFolder(op.cwd)) for (const r of w.rels || []) hit.push(path.resolve(op.cwd, r));
  if (hit.length) return { paths: hit, why: 'path' };
  if (!named) return null;
  const why = unplaced(w);
  return why ? { paths: [GM_ROOT], why } : null;
}
