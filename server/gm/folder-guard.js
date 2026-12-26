// GameMaster's folder (tools.js GM_ROOT: <data folder>/gamemaster) holds its notes and the user's standing rules for it
// (instructions.md, read when preparing a turn in host.js). Only GameMaster writes there: a write, a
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
import { commandWrites, commandWritesFromParsed, codeWrites, PS_LOOK } from '../prohibit-match.js';

const WIN = process.platform === 'win32';
const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return WIN ? s.toLowerCase() : s;
};
// the folders kept for GameMaster, and the data folders that hold them
const FOLDERS = () => [...new Set([GM_ROOT, ...OFF_LIMITS.map((d) => path.join(d, 'gamemaster'))].map(norm))];
const HOLDERS = () => OFF_LIMITS.map(norm);
const GM_STATE_NAME = /^gm(?:-[^/]+)?\.json(?:\.[^/]+)?$/i;
// Strip Windows ADS (e.g. gm.json::$DATA) and trailing dots/spaces before matching.
const cleanStateBase = (name) => String(name || '').replace(/:.*$/, '').replace(/[. ]+$/, '');
const reaches = (abs) => {
  const a = norm(abs);
  return FOLDERS().some((g) => a === g || a.startsWith(`${g}/`)) || HOLDERS().includes(a);
};
const reachesState = (abs) => {
  const a = norm(abs);
  if (HOLDERS().includes(a)) return true;
  const slash = a.lastIndexOf('/');
  if (slash <= 0) return false;
  const dir = a.slice(0, slash);
  const base = cleanStateBase(a.slice(slash + 1));
  return HOLDERS().includes(dir) && GM_STATE_NAME.test(base);
};
// a path (as written, and where it really lands through a link) in the folder, the folder or the data folder itself
export const inGmFolder = (abs) => {
  const p = path.resolve(String(abs));
  return reaches(p) || reaches(realPathSync(p));
};
// a path to gm.json / gm-*.json directly inside Crunch Code's data folder (or the data folder itself)
export const isGmStateFile = (abs) => {
  const p = path.resolve(String(abs));
  return reachesState(p) || reachesState(realPathSync(p));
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

// the variables a text uses: $S, ${S}, %S% (not PowerShell's automatic/constant variables)
const NOT_VARS = new Set(['null', 'true', 'false', 'lastexitcode', 'erroractionpreference', 'psversiontable', 'psscriptroot', 'pid', 'matches', 'args', 'input', 'pscmdlet', 'iswindows', 'islinux', 'ismacos']);
const varsIn = (text) => [...String(text || '').matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g)].map((m) => m[1] || m[2]).filter((n) => !NOT_VARS.has(n.toLowerCase()));

// Statement-level taint tracking for unplaced writes to GameMaster's folder:
// tracks assigned variables (including chained assignments), pipeline feeds, PowerShell script blocks,
// and unresolved cd targets. An unassigned variable written directly to a target (e.g. `cat <gm>/notes.md > $OUT`)
// still asks when the command names the folder; a variable given only plain values elsewhere does not.
const PIPE_VARS = new Set(['_', 'psitem']);
const READS_FILE = /(^|[\s|;&(])(cat|head|tail|type|gc|get-content|less|more|tac|sed|awk|jq|sort|uniq|cut|grep|rg|findstr|select-string|xargs)\b|</i;
const callsVar = (command, n) => new RegExp(`(^|[\\s;|&({])(&|\\.|iex|Invoke-Expression)\\s+["']?\\$\\{?${n}\\b`, 'i').test(command);
const plain = (t) => t != null && !/[$%~]/.test(t);

function unplaced(w, ctx) {
  const given = new Set();
  const gmVars = new Set();
  const vals = new Map();
  for (const a of w.assigns || []) {
    a.names.forEach((n, k) => {
      const low = n.toLowerCase();
      given.add(low);
      const v = (a.vals || [])[k] || null;
      vals.set(low, [...(vals.get(low) || []), v && a.block ? { ...v, block: true } : v]);
      if (namesFolder(a.src)) gmVars.add(low);
    });
  }
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const a of w.assigns || []) {
      if (!varsIn(a.src).some((n) => gmVars.has(n.toLowerCase()))) continue;
      for (const n of a.names) {
        const low = n.toLowerCase();
        if (!gmVars.has(low)) {
          gmVars.add(low);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const mayReach = (n) => {
    const low = n.toLowerCase();
    if (!given.has(low)) return true;
    if (gmVars.has(low)) return true;
    return (vals.get(low) || []).some((v) => !v || /[$%`]/.test(v.text) || namesFolder(v.text) || namesFolder(v.alt));
  };
  const holdsFolder = (text) => namesFolder(text) || varsIn(text).some((n) => gmVars.has(n.toLowerCase()));
  const pipeHolds = (pipeFrom, cwd) => (pipeFrom || []).some((s) => holdsFolder(s) || (cwd && inGmFolder(cwd)));
  const taintedBlockCall = (w.blockCalls || []).some((bc) => (bc.args || []).some((a) => holdsFolder(a)));

  const word = (w.varWords || []).find((x) => {
    if (namesFolder(x.text) || (x.cwd && inGmFolder(x.cwd))) return true;
    if (x.sub) {
      const subs = x.subs || [];
      return !subs.length || subs.some((t) => holdsFolder(t) || READS_FILE.test(t));
    }
    const used = varsIn(x.text);
    if (used.some((n) => PIPE_VARS.has(n.toLowerCase()))) return pipeHolds(x.pipeFrom, x.cwd);
    if (taintedBlockCall && (x.via || []).includes('{ }') && used.some((n) => !given.has(n.toLowerCase()))) return true;
    return used.some(mayReach);
  });
  if (word) return `a word written: ${word.text}`;

  const prog = (w.varProgs || []).find((vp) => {
    const n = varsIn(vp.text)[0];
    if (!n) return false;
    const low = n.toLowerCase();
    const ranBy = (vp.via || []).some((v) => !['( )', '{ }', '$( )', '` `'].includes(v));
    if (ctx.ps && !ranBy && !vp.callOp && !callsVar(ctx.command, n)) return false;
    if (!given.has(low)) return (vp.args || []).some((a) => holdsFolder(a)) || pipeHolds(vp.pipeFrom, null);
    const list = vals.get(low) || [];
    if (list.length && list.every((v) => v && v.block)) return false;
    const oneWord = (v) => !!v && !/\s/.test(String(v.text || '').trim()) && !/\s/.test(String(v.alt || '').trim()) && !namesFolder(v.text) && !namesFolder(v.alt) && !varsIn(v.text).some((m) => gmVars.has(m.toLowerCase()));
    if (list.length && list.every(oneWord)) return (vp.args || []).some((a) => holdsFolder(a));
    if (list.some((v) => !v || !plain(v.text) || !plain(v.alt))) return gmVars.has(low) || (vp.args || []).some((a) => holdsFolder(a));
    return list.some((v) => /\s/.test(v.alt.trim()) && !!gmFolderWrite({ kind: 'command', command: [v.alt, ...(vp.args || [])].join(' '), dialect: 'posix', cwd: ctx.cwd, ...(ctx.vars ? { vars: ctx.vars } : {}) }));
  });
  if (prog) return `a program in a variable: ${prog.text}`;

  const fedHit = (w.fed || []).find((f) => {
    const pf = typeof f === 'string' ? [] : f.pipeFrom || [];
    const cwd = typeof f === 'string' ? null : f.cwd;
    if (cwd && inGmFolder(cwd)) return true;
    return pf.length ? pipeHolds(pf, cwd) : true;
  });
  if (fedHit) return `a program xargs feeds: ${typeof fedHit === 'string' ? fedHit : fedHit.prog}`;

  const cdTainted = (w.cdTargets || []).some((c) => holdsFolder(c.text));
  const relHit = (w.rels || []).find((r) => namesFolder(r) || /\bgamemaster\b/i.test(r) || cdTainted);
  if (relHit) return `a path after cd to a folder not known: ${relHit}`;

  const usesGm = (text) => [...gmVars].some((n) => new RegExp(`\\b${n}\\b`, 'i').test(text));
  const code = (w.codes || []).find((c) => codeWrites(c.text) && (namesFolder(c.text) || usesGm(c.text) || (c.cwd && inGmFolder(c.cwd))));
  if (code) return `code that writes: ${String(code.text).slice(0, 80)}`;

  const other = (w.others || []).find((t) => namesFolder(t) || usesGm(t));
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
    w = op.parsed
      ? commandWritesFromParsed(op.parsed, op.cwd || null)
      : commandWrites(op.command, op.dialect || 'both', op.cwd || null, { followVars: true, vars: op.vars });
  } catch {
    // a command we could not read: asked when it names the folder
    return named ? { paths: [GM_ROOT], why: 'unread' } : null;
  }
  const hit = (w.paths || []).filter(inGmFolder);
  if (op.cwd && inGmFolder(op.cwd)) for (const r of w.rels || []) hit.push(path.resolve(op.cwd, r));
  if (hit.length) return { paths: hit, why: 'path' };
  if (!named) return null;
  const why = unplaced(w, { ps: PS_LOOK.test(op.command), command: op.command, cwd: op.cwd || null, vars: op.vars || null });
  return why ? { paths: [GM_ROOT], why } : null;
}

const GM_STATE_TEXT = /(?:^|[/\\"'`\s;|&(=])gm(?:-[a-z0-9._-]+)?\.json(?=$|[/\\"'`\s;|&),*?`$}.:])/i;
function namesGmState(text) {
  return GM_STATE_TEXT.test(String(text || ''));
}

// Writes, deletions or renames targeting gm.json / gm-*.json in the data folder (applies to ALL sessions including GM).
export function gmStateWrite(op) {
  if (!op || typeof op !== 'object') return null;
  if (op.kind === 'write') {
    const hit = (op.paths || []).map((p) => path.resolve(op.cwd || '.', String(p))).filter(isGmStateFile);
    return hit.length ? { paths: hit, why: 'path' } : null;
  }
  if (op.kind !== 'command' || !op.command) return null;
  const named = namesGmState(op.command);
  let w;
  try {
    w = op.parsed
      ? commandWritesFromParsed(op.parsed, op.cwd || null)
      : commandWrites(op.command, op.dialect || 'both', op.cwd || null, { followVars: true, vars: op.vars });
  } catch {
    return named ? { paths: [path.join(OFF_LIMITS[0] || '', 'gm.json')], why: 'unread' } : null;
  }
  const hit = (w.paths || []).filter(isGmStateFile);
  if (op.cwd && HOLDERS().includes(norm(op.cwd))) {
    for (const r of w.rels || []) {
      const abs = path.resolve(op.cwd, r);
      if (isGmStateFile(abs)) hit.push(abs);
    }
  }
  if (hit.length) return { paths: hit, why: 'path' };
  if (!named) return null;
  const hasUnplaced =
    (w.varWords || []).some((x) => namesGmState(x.text) || (x.cwd && HOLDERS().includes(norm(x.cwd))) || (x.sub && (!x.subs?.length || x.subs.some((t) => namesGmState(t) || READS_FILE.test(t)))) || varsIn(x.text).length > 0) ||
    (w.varProgs || []).some((vp) => (vp.args || []).some((a) => namesGmState(a))) ||
    (w.fed || []).length > 0 ||
    (w.rels || []).some((r) => namesGmState(r)) ||
    (w.codes || []).some((c) => codeWrites(c.text) && namesGmState(c.text)) ||
    (w.others || []).some((t) => namesGmState(t));
  return hasUnplaced ? { paths: [path.join(OFF_LIMITS[0] || '', 'gm.json')], why: 'unplaced' } : null;
}
