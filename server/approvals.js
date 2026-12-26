// Approval registry: mutating tools wait here until the browser answers.
// A request resolves with 'allow' | 'always' | 'deny'. Aborting the turn denies.
// Requests are scoped per session: ids are namespaced ("<session>:<tool call id>") because two
// sessions can produce the same tool-call id, and "always" only covers the session it was
// granted in. The session keeps its "always" list in its own file (sessions.js: onAlwaysChange, restoreAlways), so
// it stays across server restarts and goes with the session.
//
// Prohibitions come first (server/prohibitions.js, server/prohibit-match.js). A request whose operation
// (details.op) matches one waits for the user on the warning (web/js/hazard.js), whatever the permission mode,
// an ALWAYS or CRUNCH_AUTO_APPROVE says; an ALWAYS answer counts once and is never recorded. Only READ decides
// by itself: it refuses writes and commands anyway, so it refuses them without the warning. The warning's
// answers: 'allow' (this once), 'deny' (stop; the AI is told which prohibition), or the prohibition edited
// (recheckProhibited: an operation that no longer matches goes through, one that still does is shown again).
// check (checkProhibited) runs the prohibitions alone: our own loop's read tools and Claude Code's PreToolUse
// hook ask it before a tool that would not otherwise ask.
// Three built-in prohibitions are matched here, in every work folder (builtinHits):
//   builtin:keys    the app's key files (server/keyfiles.js; tools.js touchesKeys for a command): read, written,
//                   copied or deleted. Nothing of the file is shown: no diff, no proposal, no preview (hidden)
//   builtin:skills  a write, a removal or a rename in the person's own skills (server/skills/guard.js); its diff is
//                   shown like the other built-in items'
//   builtin:gamemaster  a write, a removal or a rename in GameMaster's folder by any other session
//                   (server/gm/folder-guard.js); never for GameMaster's own scope; its diff is shown
//
// Permission modes (per session), read when a request arrives:
//   read  everything that writes or runs is refused automatically (AUTO DODGE); a command that only reads, and only
//         inside the work folder and its scratch folder, goes through (readsInsideOnly: list, search, show files)
//   ask   every request waits for the user (BOSS ENCOUNTER) — the default
//   edit  file edits and commands that only read (readsOnlyCommand) go through automatically; other commands ask.
//         A watched session (watched: the outcome guard looks at its commands, server/outcome.js — our own loop,
//         Claude Code, Codex and the ACP CLIs in a session; not GameMaster, a RAID worker, a Swarm agent or the
//         mock): every command goes through
//         too, except a high-risk one and one that names the data folder; and a write whose place the text does not
//         tell is left to the guard (dropUnplaced, in EDIT and FULL)
//   full  everything goes through automatically (AUTO PARRY): only a prohibition (the warning) and a fence stop it
// A command that names the app's data folder outside its key files (details.sensitive, tools.js touchesDataDir):
// READ refuses it, ASK and EDIT ask every time (never ALWAYS, never CRUNCH_AUTO_APPROVE), FULL lets it through.
//
// The orchestrator's merge (merge_worktree, the MERGE TITAN) follows the same modes: read refuses
// it, ask shows the BOSS, edit and full let it through. It never offers "always" (noAlways).
// A worker profile can narrow the mode (cap): applyMode then never widens past the cap.
//
// What "always" covers:
//   a command (run_command: our own tool, Claude Code's Bash / PowerShell, Codex and the ACP CLIs'
//   commands)  only commands with the same head (tools.js commandHeads: the program and its first
//   argument, a path cut after its last /; options, a program in front like timeout, and git's options are
//   followed further, see there). details.heads lists a command's heads, one per part of a
//   line joined with && || ; | &; it goes through by "always" only when every head is allowed. A command
//   without heads (details.headsWhy: $( ), a redirection into a file, a variable, a process stop…) never
//   rides on "always".
//   any other tool  the tool itself (write_file, use_equipment:github/create_issue…)
// An ALWAYS answer also lets through the requests of the same session that were already waiting and that the
// list now covers (passCovered); high-risk ones, the data folder and prohibitions still wait one by one.

import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './settings.js';
import { envOf } from './env.js';
import { reviseSavedHead, keyShapeOf, touchesKeys, touchesKeysFromParsed, touchesDataDir, isHighRisk, mayUseDataLink, realPathSync, OFF_LIMITS, OFF_LIMITS_EXCEPT, SKILLS_ROOT, SKILL_LINKS_ROOT, READ_ONLY } from './tools.js';
import { checkOperation, loadProhibitions, changeTexts, lineDiff, LIMITS, BUILTINS, rootOf, builtinApplies, builtinsOf } from './prohibitions.js';
import { parseCommand, progNameOf, placeWord, PS_FILE_CALL, PS_FILE_METHOD, withPowerShellFileCalls, PS_LOOK } from './prohibit-match.js';
import { NULL_DEVICE } from './write-cmds.js';
import { holdsKeysIn, KEY_NAMES } from './keyfiles.js';
import { shortPathHint } from './data-root.js';
import { skillsHomeWrite } from './skills/guard.js';
import { gmFolderWrite, gmStateWrite } from './gm/folder-guard.js';
import { fenceWrites } from './fence.js';

export const PERMISSION_MODES = ['read', 'ask', 'edit', 'full'];
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'merge_worktree']);
const COMMAND_TOOLS = new Set(['run_command']);
const ORDER = ['read', 'ask', 'edit', 'full'];

// the narrower of a session mode and a profile ceiling (inherit | read | ask | edit)
export function narrow(mode, cap) {
  if (!cap || cap === 'inherit' || !ORDER.includes(cap)) return mode;
  return ORDER.indexOf(cap) < ORDER.indexOf(mode) ? cap : mode;
}

const pending = new Map(); // key -> { resolve, tool, scope, cap, risk?, warning? }
// scope -> Map(entry key -> { key, tool, head? }); entry key = the tool, or "run_command:<head>" for a command
const always = new Map();
const autoApprove = envOf('AUTO_APPROVE') === '1'; // CRUNCH_AUTO_APPROVE
const headKey = (tool, head) => `${tool}:${head}`;
// told when a scope's "always" list changes (sessions.js saves it with the session)
let alwaysListener = null;
export function onAlwaysChange(fn) {
  alwaysListener = typeof fn === 'function' ? fn : null;
}
const alwaysChanged = (scope) => {
  try {
    if (alwaysListener) alwaysListener(scope);
  } catch {
    // saving is never worth a failed approval
  }
};
// a saved list back into memory (at start): each entry checked, its key rebuilt from the tool and the head.
// A command's head is read again with today's rules (tools.js reviseSavedHead): heads that today's rules would
// not give are dropped (for d, do ls, mkdir -p $S/, taskkill //…), a value left out today is left out
// (timeout 300 node x.js → timeout node x.js). → true when the list changed (the caller saves it)
export function restoreAlways(scope, entries) {
  const map = new Map();
  let changed = false;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.tool !== 'string' || !e.tool || e.tool.length > 200) continue;
    let head = typeof e.head === 'string' && e.head && e.head.length <= 1000 ? e.head : null;
    if (COMMAND_TOOLS.has(e.tool)) {
      if (!head) continue; // a command entry is always a head
      const revised = reviseSavedHead(head);
      if (revised !== head) changed = true;
      if (!revised) continue;
      head = revised;
    }
    const entry = head ? { key: headKey(e.tool, head), tool: e.tool, head, ...(e.ro === true ? { ro: true } : {}) } : { key: e.tool, tool: e.tool };
    if (map.has(entry.key)) changed = true;
    map.set(entry.key, entry);
  }
  if (map.size) always.set(scope, map);
  else always.delete(scope);
  return changed;
}
// what "always" would record for this request: entries, or null when it records nothing
function entriesFor(tool, details) {
  if (!COMMAND_TOOLS.has(tool)) return [{ key: tool, tool }];
  const heads = details && Array.isArray(details.heads) ? details.heads.filter((h) => typeof h === 'string' && h) : [];
  // ro: the head of a read-only command (shown as such; the head alone decides what matches)
  const ro = new Set(Array.isArray(details.headsReadOnly) ? details.headsReadOnly : []);
  return heads.length ? heads.map((head) => ({ key: headKey(tool, head), tool, head, ...(ro.has(head) ? { ro: true } : {}) })) : null;
}

// what a mode decides on its own for this tool, or null when the user has to answer
export function modeDecision(mode, tool) {
  if (mode === 'read') return 'deny';
  if (mode === 'full') return 'allow';
  if (mode === 'edit' && EDIT_TOOLS.has(tool)) return 'allow';
  return null;
}
// the same for a request: one that names the app's data folder (details.sensitive) is decided by READ (refused) and
// FULL (let through) only; ASK and EDIT ask.
// GameMaster's tools (server/gm/tools.js): details.asEdit = an everyday one, decided like a file edit (EDIT and FULL
// let it through); details.alwaysAsk = a dangerous one (a child set to FULL, a session deleted): never decided by a
// mode, an ALWAYS or CRUNCH_AUTO_APPROVE, always asked (and a card of another session only opens it)
function decideByMode(mode, tool, details) {
  if (details && details.alwaysAsk) return null;
  if (details && details.sensitive && mode !== 'read' && mode !== 'full') return null;
  if (details && details.asEdit && mode === 'edit') return 'allow';
  // a command that only reads (readsOnlyCommand): EDIT lets it through like a file edit
  if (details && details.readsOnly && mode === 'edit' && COMMAND_TOOLS.has(tool) && details.risk !== 'high') return 'allow';
  // READ: a command that only reads, and only inside the work folder and its scratch folder (readsInsideOnly): listing,
  // searching and showing files go through; everything else is refused below
  if (details && details.readsOnly && details.readsInside && mode === 'read' && COMMAND_TOOLS.has(tool) && details.risk !== 'high' && !details.sensitive) return 'allow';
  // O6: any command of a watched session (the outcome guard looks at what it changes and stops on a protected file):
  // EDIT lets it through too, except a high-risk one and one that names the data folder (sensitive, above)
  if (details && details.watched && mode === 'edit' && COMMAND_TOOLS.has(tool) && details.risk !== 'high') return 'allow';
  return modeDecision(mode, tool);
}

// A command that only reads, which EDIT lets through (ASK still asks): every head of it is a read-only command's
// (tools.js commandHeads / READ_ONLY: grep, rg, cat, head, tail, wc, ls, sed -n, sed without -i / w / e, awk without
// system( / print > / pipes, git status / log / diff / show, find without -exec / -delete / -fprint, sort without -o,
// Get-Content, Get-ChildItem, Select-String …). Not when a head has VAR=value or a program in front other than timeout /
// time / nice / stdbuf (npx grep, PATH=… cat), when a part of the line is not read-only (&& ; | with node, npm …), when
// it writes its output into a file (> >> 2>; 2>&1 and the null device are fine), when it is high risk or names the
// app's data folder. Prohibitions and the fence come first (requestApproval).
const RO_ROOTS = new Set([...READ_ONLY, 'git', 'rg', 'find', 'sort', 'uniq', 'sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk']);
const RO_FRONT = new Set(['timeout', 'gtimeout', 'time', 'nice', 'stdbuf']);
const NULL_TARGET = /^(\/dev\/null|nul|\$null)$/i;
export function readsOnlyCommand(details) {
  const op = details && details.op;
  if (!op || op.kind !== 'command' || details.sensitive || details.risk === 'high') return false;
  if (details.shReadOnly) return true;
  const heads = Array.isArray(details.heads) ? details.heads.filter(Boolean) : [];
  const ro = new Set(Array.isArray(details.headsReadOnly) ? details.headsReadOnly : []);
  if (!heads.length || !heads.every((h) => ro.has(h))) return false;
  for (const h of heads) {
    const words = String(h).trim().split(/\s+/);
    if (words.some((w, i) => i === 0 && /=/.test(w))) return false;
    const first = progNameOf(words[0]);
    if (RO_ROOTS.has(first)) continue;
    if (RO_FRONT.has(first) && words[1] && RO_ROOTS.has(progNameOf(words[1]))) continue;
    return false;
  }
  try {
    const p = op.parsed || parseCommand(String(op.command || ''), op.dialect || 'both', op.cwd || null);
    if (p.units.some((u) => (u.redirects || []).some((r) => r.mode === 'write' && !NULL_TARGET.test(r.word.alt)))) return false;
  } catch {
    return false;
  }
  return true;
}
// ── READ mode: commands that list, search and show files ────────────────
// READ refuses what writes or runs. A command that only reads (readsOnlyCommand) goes through in READ too when
// readsInsideOnly says every place it reads is inside the session's work folder or its scratch folder: ls, find,
// grep, rg, cat, head, sed -n, Get-ChildItem, Select-String, Get-Content … Refused, as before:
//   - a place outside: an absolute path, .., ~, a cd out of the folder, a read redirect (< file) outside
//   - a word with a variable ($HOME, %USERPROFILE%, $env:…) or a part that cannot be read ($( ) …): its place is unknown
//   - forms that read or write more than their words say: git -c / --config-env / --exec-path / --output / --ext-diff,
//     find -exec / -ok / -delete / -fprint / -fls, uniq with an output file, sort -o, sed -f or a sed script other than
//     printing lines (N,Mp, /re/p, s/a/b/ with g, i, p or a number), awk -f or an awk program with getline, ENVIRON,
//     system( or a pipe
// A cmd.exe switch (dir /s) reads like a path at the root, so it is refused too (the safe side). Prohibitions (the key
// files among them) and the fence are checked first (requestApproval); a crunch-sh command runs with no write allowed
// (server/sh/gate.js)
const GREP_LIKE = new Set(['grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack']);
const GREP_VALUE = new Set(['-A', '-B', '-C', '-m', '--max-count', '-g', '--glob', '-t', '--type', '-T', '--type-not', '--include', '--exclude', '--exclude-dir', '-d', '-D', '--context', '--after-context', '--before-context', '--max-depth', '--maxdepth', '-M', '--max-columns', '-j', '--threads', '--color', '--colors']);
const SED_SAFE = (() => {
  const re = '\\/(?:[^/\\\\]|\\\\.)*\\/';
  const addr = `(?:\\d+|\\$|${re})`;
  const print = new RegExp(`^\\s*(?:${addr}(?:\\s*,\\s*${addr})?)?\\s*[pq]?\\s*$`);
  const subst = /^\s*(?:\d+(?:\s*,\s*\d+)?\s*)?s(.)(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[gip0-9]*\s*$/;
  // (cmd.exe keeps '…' as part of the word: the quotes around the whole script are not part of it)
  return (script) => String(script).replace(/^(['"])([\s\S]*)\1$/, '$2').split(/[;\n]/).every((part) => !part.trim() || print.test(part) || subst.test(part));
})();
const AWK_UNSAFE = /getline|ENVIRON|PROCINFO|system\s*\(|\|\s*["$\w]|close\s*\(|fflush|@load|@include/;

// the words of one unit that are no place (a grep pattern, a sed / awk script) → { skip: Set of indexes } | null (a
// form READ refuses)
function notPlaces(u) {
  const args = u.args || [];
  const alt = (w) => String((w && w.alt) || '');
  const skip = new Set();
  const prog = u.prog;
  if (prog === 'git' && args.some((w) => /^(-c|--config-env|--exec-path|--output|--ext-diff)(=|$)|^-c\S/.test(alt(w)))) return null;
  if (prog === 'find' && args.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(alt(w)))) return null;
  if (prog === 'sort' && args.some((w) => /^(-o|--output)(=|$)|^-o\S/.test(alt(w)))) return null;
  if (prog === 'uniq' && args.filter((w) => !/^-/.test(alt(w))).length > 1) return null;
  if (GREP_LIKE.has(prog)) {
    const given = args.some((w) => /^(-e|--regexp)(=|$)|^-e\S/.test(alt(w)));
    if (args.some((w) => /^(-f|--file)(=|$)/.test(alt(w)))) return null; // patterns from a file: its place is a read
    let pattern = given;
    for (let k = 0; k < args.length; k++) {
      const a = alt(args[k]);
      if (a === '-e' || a === '--regexp') skip.add(++k);
      else if (GREP_VALUE.has(a)) k++;
      else if (!pattern && !/^-/.test(a)) {
        skip.add(k);
        pattern = true;
      }
    }
    return { skip };
  }
  if (prog === 'select-string' || prog === 'sls') {
    const named = args.findIndex((w) => /^-pattern$/i.test(alt(w)));
    if (named >= 0) skip.add(named + 1);
    else {
      const k = args.findIndex((w) => !/^-/.test(alt(w)));
      if (k >= 0) skip.add(k);
    }
    return { skip };
  }
  if (prog === 'sed' || prog === 'gsed') {
    if (args.some((w) => /^(-f|--file)(=|$)/.test(alt(w)))) return null;
    const scripts = [];
    for (let k = 0; k < args.length; k++) {
      const a = alt(args[k]);
      if (a === '-e' || a === '--expression') {
        skip.add(k + 1);
        scripts.push(alt(args[++k]));
      } else if (/^--expression=/.test(a)) scripts.push(a.slice(a.indexOf('=') + 1));
    }
    if (!scripts.length) {
      const k = args.findIndex((w) => !/^-/.test(alt(w)));
      if (k >= 0) {
        skip.add(k);
        scripts.push(alt(args[k]));
      }
    }
    return scripts.every(SED_SAFE) ? { skip } : null;
  }
  if (/^(awk|gawk|mawk|nawk)$/.test(prog)) {
    if (args.some((w) => /^(-f|--file)(=|$)/.test(alt(w)))) return null;
    for (let k = 0; k < args.length; k++) {
      const a = alt(args[k]);
      if (/^(-F|-v|--assign|--field-separator)$/.test(a)) {
        skip.add(++k);
        continue;
      }
      if (/^-/.test(a)) continue;
      skip.add(k);
      return AWK_UNSAFE.test(a) ? null : { skip };
    }
    return { skip };
  }
  return { skip };
}

// is every place this command reads inside roots (the session's work folder, its scratch folder)? See above
export function readsInsideOnly(details, roots) {
  const op = details && details.op;
  if (!op || op.kind !== 'command') return false;
  const base = (Array.isArray(roots) ? roots : [roots]).filter(Boolean).map((r) => path.resolve(String(r)));
  if (!base.length) return false;
  const inside = (abs) => base.some((r) => {
    const rel = path.relative(r, abs);
    return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  });
  let p;
  try {
    p = op.parsed || parseCommand(String(op.command || ''), op.dialect || 'both', op.cwd || null);
  } catch {
    return false;
  }
  if (!p || !Array.isArray(p.units) || !p.units.length) return false;
  if (op.cwd && !inside(path.resolve(String(op.cwd)))) return false;
  const placeOk = (word, cwd) => {
    const s = String(word == null ? '' : word);
    if (!s || s === '-') return true;
    if (s.includes('\u0000') || /\$/.test(s) || /%[^%\s]+%/.test(s)) return false;
    const abs = placeWord(s, cwd);
    return !!abs && inside(abs);
  };
  for (const u of p.units) {
    const cwd = u.cwd || op.cwd || null;
    if (!cwd || !inside(path.resolve(String(cwd)))) return false;
    const np = notPlaces(u);
    if (!np) return false;
    const args = u.args || [];
    for (let k = 0; k < args.length; k++) {
      if (np.skip.has(k)) continue;
      for (const raw of new Set([args[k].text, args[k].alt].filter((x) => typeof x === 'string'))) {
        // an option: its value when it carries one (--file=x, -Path:x); a flag alone is no place
        const opt = /^--?[\w-]+[=:](.+)$/s.exec(raw);
        if (/^-/.test(raw) && !opt) continue;
        if (!placeOk(opt ? opt[1] : raw, cwd)) return false;
      }
    }
    for (const r of u.redirects || []) {
      const w = r && r.word ? r.word.alt : '';
      if (NULL_TARGET.test(String(w))) continue;
      if (!placeOk(w, cwd)) return false;
    }
  }
  return true;
}
// the places a READ-mode command may read: the session's work folder (or folders) and its scratch folder; the
// command's own folder only when no session is known
function readRootsOf(scope, details) {
  const op = (details && details.op) || {};
  let ws = null;
  try {
    ws = workspaceOf(scope, op);
  } catch {
    ws = null;
  }
  const list = (Array.isArray(ws) ? ws : [ws]).filter(Boolean);
  if (!list.length && op.cwd) list.push(op.cwd);
  const scratch = op.vars && op.vars.CRUNCH_SCRATCH;
  return [...list, ...(scratch ? [scratch] : [])];
}

// a command that changes no file, wherever it reads (cat, ls, grep … with no redirect into a file): the outcome guard
// opens no window for it and looks at nothing (server/outcome.js). Unlike readsOnlyCommand, a command that names the
// data folder or a place outside the work folder counts too: reading there changes nothing (whether it may read there
// is the approval's question, asked before it runs)
export function writesNothingCommand(details) {
  if (details && details.shReadOnly) return true;
  return !!details && readsOnlyCommand({ ...details, sensitive: false, risk: 'medium' });
}

// ── prohibitions ────────────────────────────────────────────────────────
// the session's work folder for a scope (sessions.js sets it): its repository keeps the prohibitions
let workspaceOf = () => null;
export function setWorkspaceOf(fn) {
  workspaceOf = typeof fn === 'function' ? fn : () => null;
}
// whether a scope is GameMaster's (sessions.js sets it): only the built-in items and the items marked stopGameMaster
// are checked for it (prohibitions.js checkOperation)
let isGameMaster = () => false;
export function setGameMasterOf(fn) {
  isGameMaster = typeof fn === 'function' ? fn : () => false;
}

// ── fences ──────────────────────────────────────────────────────────────
// a scope whose file writes may land only in some folders (a skill session: its scratch folder, where its draft
// is; server/skills/smith.js). fenceOf(scope) → { dirs: [absolute folders], why: 'skill' } or null; sessions.js sets
// it. A file write anywhere else is refused whatever the mode, an ALWAYS or CRUNCH_AUTO_APPROVE says, and the AI is
// told where it may write. So is a command that writes outside (server/fence.js: a redirection, cp / mv / rm / mkdir …,
// git or npm that change the work folder, code given as text that writes; a target that can't be placed). Other
// commands go as the mode says (a skill session starts in FULL: they go ahead).
let fenceOf = () => null;
export function setFenceOf(fn) {
  fenceOf = typeof fn === 'function' ? fn : () => null;
}
export function getFenceOf(scope) {
  try {
    return fenceOf(scope) || null;
  } catch {
    return null;
  }
}
const inDir = (dir, p) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
// → { reason, paths } when a write leaves the fence, else null
export function fenceRefusal(scope, details) {
  const op = details && details.op;
  if (!op || (op.kind !== 'write' && op.kind !== 'command')) return null;
  let fence = null;
  try {
    fence = fenceOf(scope);
  } catch {
    fence = null;
  }
  if (!fence || !Array.isArray(fence.dirs) || !fence.dirs.length) return null;
  const where = fence.dirs.map((d) => `"${d}"`).join(', ');
  if (op.kind === 'command') {
    let w;
    const pre = op._guard;
    const fenceKey = fence.dirs.map((d) => path.resolve(String(d))).join('\0');
    if (pre && pre.meta && pre.meta.sig.fenceKey === fenceKey) {
      w = pre.res.fence || null;
    } else {
      try {
        w = fenceWrites(op.command, op.dialect || 'both', op.cwd || null, fence.dirs, op.parsed || null);
      } catch {
        w = { paths: [], why: 'unknown' };
      }
    }
    if (!w) return null;
    const what = FENCE_WHY[w.why] || FENCE_WHY.writes;
    const named = w.paths.length ? ` (${w.paths.slice(0, 3).map((p) => `"${p}"`).join(', ')})` : '';
    return { paths: w.paths.length ? w.paths : [String(op.command || '').slice(0, 200)], why: 'skill', reason: `Crunch Code refused this command: this session makes a skill, and it may write files only in ${where} (the draft is there). This command ${what}${named}. Nothing is written in the repository before the user installs the skill. Write the draft with your file tools, or run the command so that it writes only there.` };
  }
  const out = (op.paths || []).map((p) => path.resolve(op.cwd || '.', String(p))).filter((p) => !fence.dirs.some((d) => inDir(d, p)));
  if (!out.length) return null;
  return { paths: out, why: 'skill', reason: `Crunch Code refused this write: this session makes a skill, and it may write files only in ${where} (the draft is there). Nothing is written in the repository before the user installs the skill. Write the draft there instead.` };
}
// what a fenced command does, for the AI (server/fence.js why)
const FENCE_WHY = {
  redirect: 'writes its output into a file outside it',
  writes: 'changes files outside it',
  git: 'runs git in a way that changes the work folder',
  packages: 'installs or changes packages in the work folder',
  code: 'runs code that writes files outside it',
  unknown: 'writes somewhere that cannot be read from the command (a variable, $( ), xargs, or code without a plain path)',
};
function refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced }) {
  const key = scope ? `${scope}:${id}` : String(id);
  if (onBlocked) onBlocked(fenced.reason, { tool, target: details.target || fenced.paths[0] });
  emit({ type: 'approval.auto', id: key, tool, reason: `fence:${fenced.why || 'skill'}`, decision: 'deny', ...publicOf(details) });
  return Promise.resolve('deny');
}

// details without the operation (it can hold a whole file) and the AI's reason: what an event carries. hidden (a key
// file, builtin:keys): without the preview too (a write's new text, Claude Code's input as JSON)
const publicOf = (details, hidden = false) => {
  const { op, why, ...rest } = details || {}; // eslint-disable-line no-unused-vars
  if (hidden) delete rest.preview;
  return rest;
};
const hidesFile = (hits) => (hits || []).some((h) => h.id === 'builtin:keys');

// ── the built-in prohibitions matched here (not path shapes of a repository) ──
const builtinText = (id) => (BUILTINS.find((b) => b.id === id) || { text: id }).text;
// programs that only list names / metadata / sizes, never a file's text (ls ~/.crunch-code)
const LISTS = new Set(['ls', 'dir', 'get-childitem', 'gci', 'tree', 'du', 'df', 'stat', 'cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'pwd', 'test-path', 'get-item', 'gi', 'get-psdrive', 'get-date', 'basename', 'dirname', 'realpath', 'resolve-path', 'join-path', 'split-path', 'echo', 'printf', 'write-output', 'write-host', 'true', ':']);
const PIPE_FILTERS = new Set(['where-object', 'where', '?', 'select-object', 'select', 'sort-object', 'measure-object', 'measure', 'group-object', 'group', 'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'fw', 'format-custom', 'fc', 'out-string', 'out-null', 'foreach-object', '%']);
const STDIN_ONLY_FILTERS = new Set(['grep', 'egrep', 'fgrep', 'sort', 'uniq', 'head', 'tail', 'wc', 'cut', 'tr']);
const FIND_UNSAFE = /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/i;

function stdinFilterHasNoFiles(u) {
  const p = u.prog;
  const args = u.args || [];
  if (p === 'tr') return true;
  if (p === 'grep' || p === 'egrep' || p === 'fgrep') {
    let hasPat = false;
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^-[a-zA-Z]*[frR]|^--(file|exclude-from|recursive)(=|$)/.test(a)) return false;
      if (a === '-e' || a === '--regexp') {
        hasPat = true;
        k++;
        continue;
      }
      if (/^--regexp=/.test(a)) {
        hasPat = true;
        continue;
      }
      if (/^(-[mABC]|--(max-count|after-context|before-context|context|label|color))$/.test(a)) {
        k++;
        continue;
      }
      if (/^-/.test(a)) continue;
      if (!hasPat) {
        hasPat = true;
        continue;
      }
      return false; // extra non-option argument is a file path
    }
    return true;
  }
  if (p === 'head' || p === 'tail') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^(-[nc]|--(lines|bytes))$/.test(a)) {
        k++;
        continue;
      }
      if (/^-/.test(a)) continue;
      return false;
    }
    return true;
  }
  if (p === 'sort') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^-[a-zA-Z]*o|^--(output|files0-from)(=|$)/.test(a)) return false;
      if (/^(-[ktTS]|--(key|field-separator|temporary-directory|buffer-size))$/.test(a)) {
        k++;
        continue;
      }
      if (/^-/.test(a)) continue;
      return false;
    }
    return true;
  }
  if (p === 'uniq') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^(-[fsw]|--(skip-fields|skip-chars|check-chars))$/.test(a)) {
        k++;
        continue;
      }
      if (/^-/.test(a)) continue;
      return false;
    }
    return true;
  }
  if (p === 'wc') {
    for (const w of args) {
      if (/^--files0-from(=|$)/.test(w.alt)) return false;
      if (!/^-/.test(w.alt)) return false;
    }
    return true;
  }
  if (p === 'cut') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^(-[bcfd]|--(bytes|characters|fields|delimiter|output-delimiter))$/.test(a)) {
        k++;
        continue;
      }
      if (/^-/.test(a)) continue;
      return false;
    }
    return true;
  }
  return false;
}

function unitReadsNoFiles(u, funcs, isPs) {
  for (const r of u.redirects || []) {
    if (r.mode === 'read') return false;
    if (r.mode === 'write' && !NULL_DEVICE.test(r.word.alt)) return false;
  }
  if (u.funcDecl) return true;
  if (u.assign) {
    // PowerShell `$x = <rhs>`: if rhs invokes a command (e.g. `$d = Get-Content config.json`), check that command too
    let right = [];
    if (u.args[0] && u.args[0].alt === '=') right = u.args.slice(1);
    else if (/^\$[A-Za-z_][A-Za-z0-9_]*=/.test(u.first || '')) {
      const head = u.first.slice(u.first.indexOf('=') + 1);
      right = [{ text: head, alt: head, quoted: false }, ...u.args];
    }
    if (!right.length) return true;
    const w0 = right[0];
    if (w0.quoted || /^\$|^@|^\u0000/.test(w0.text)) return true;
    if (right.length === 1 && !/^[A-Za-z][\w.-]*$/.test(w0.alt)) return true;
    const rhsProg = progNameOf(w0.alt) || progNameOf(w0.text);
    return unitReadsNoFiles({ prog: rhsProg, first: w0.text, firstQuoted: !!w0.quoted, args: right.slice(1), redirects: [], piped: false, pipeFrom: [], callOp: false, src: u.src }, funcs, isPs);
  }
  const p = u.prog;
  if (!p) return true;
  if (LISTS.has(p) || PIPE_FILTERS.has(p)) return true;
  if (p === 'find') return !(u.args || []).some((w) => FIND_UNSAFE.test(w.alt));
  if (p === 'read') return !!(u.piped || (u.pipeFrom || []).length);
  if (STDIN_ONLY_FILTERS.has(p)) return !!(u.piped || (u.pipeFrom || []).length) && stdinFilterHasNoFiles(u);
  if (funcs && funcs.has(p)) return true;
  if (isPs && !u.callOp) {
    if (/^\$/.test(u.first || '') && !/::|\b(ReadAll|OpenRead|StreamReader|Get-Content)\b/i.test(u.src || '')) return true;
    if (u.firstQuoted && (!(u.args || []).length || u.args[0].alt === '-f')) return true;
  }
  return false;
}

// A single file predicate over a list of literal, relative names inspects
// metadata. Keep direct key operands, unknown values and redirections on
// the ordinary path. Every other unit must still pass its own check.
function listedFileTest(u, parsed, command) {
  if (u.first !== 'test' && u.first !== '[') return false;
  const a = u.args || [], bracket = u.first === '[';
  if (u.callOp || u.firstQuoted || u.redirects?.length || a.length !== (bracket ? 3 : 2)
    || (bracket && a[2].text !== ']') || !/^-[efd]$/.test(a[0].text)) return false;
  const operand = a[1].text;
  if (!operand || operand !== a[1].alt || a[1].subs?.length) return false;
  const relative = (s) => s && !KEY_NAMES.test(s) && !/(?:^|\/)(?:\.\.?|run|crunch-server\.json)(?:\/|$)/i.test(s)
    && /^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*$/u.test(s);
  const at = command.indexOf(u.src);
  if (at < 0 || !operand.includes('$')) return false;
  // Only whole components from earlier loops. Appending a suffix or
  // joining two variable values can form a protected filename.
  return operand.split('/').every((part) => {
    const m = /^\$(?:\{([a-zA-Z_]\w*)\}|([a-zA-Z_]\w*))$/.exec(part);
    if (!m) return relative(part);
    const name = m[1] || m[2];
    // A pipeline's final read can update the current shell (e.g. Bash
    // lastpipe). Do not assume a subshell, even for an older Sh parse.
    if (parsed.units.some((unit) => {
      if (unit.prog === 'read' && (unit.piped || unit.pipeFrom?.length)) {
        const args = unit.args.map((w) => w.alt);
        const targets = args.filter((s) => !/^-(?:[ers]+|-)$/.test(s));
        if (!targets.length) return name === 'REPLY';
        return targets.some((s) => {
          const literal = /^([a-zA-Z_]\w*)(?:\[\d+\])?$/.exec(s);
          return !literal || literal[1] === name;
        });
      }
      if (unit.prog !== 'printf') return false;
      const [flag, next] = unit.args;
      if (!flag?.alt.startsWith('-v')) return false;
      const target = flag.alt.slice(2) || next?.alt;
      return !target || target === name || target.startsWith(name + '[') || /[$\0]/.test(target);
    })) return false;
    const inputs = (parsed.assigns || []).filter((v) => v.names.includes(name));
    return inputs.length && inputs.every((v) => v.dialect === 'posix' && /^(?:do\s+)?for\s/.test(v.src)
      && command.slice(0, at).includes(v.src) && v.vals?.[0]?.text === v.vals?.[0]?.alt && relative(v.vals?.[0]?.text));
  });
}
function readsNoFileContents(parsed, dialect, command) {
  if (!parsed || !parsed.units || !parsed.units.length) return false;
  const isPs = dialect === 'pwsh' || PS_LOOK.test(String(command || ''));
  // Older Sh results can contain just the variable inside a .NET call.
  if (PS_FILE_CALL.test(command)) return false;
  for (const o of parsed.opaque || []) {
    if (o.code || o.heredoc || !o.line) return false;
    if (o.unit && !unitReadsNoFiles(o.unit, parsed.funcs, isPs)) return false;
  }
  return parsed.units.every((u) => unitReadsNoFiles(u, parsed.funcs, isPs) || (!isPs && listedFileTest(u, parsed, command)));
}
// Sh compares lexical paths. A DOS name can occur on either side of
// that comparison, including a relative command's working directory.
function recheckShortPaths(op, roots) {
  if (process.platform !== 'win32') return false;
  if (shortPathHint(roots) || shortPathHint(op.cwd) || shortPathHint(op.command)) return true;
  if (!/CRUNCH_SCRATCH/i.test(op.command)) return false;
  if (op.vars?.CRUNCH_SCRATCH) return shortPathHint(op.vars.CRUNCH_SCRATCH);
  // A scratch path with another spelling may only be present in Sh's
  // expanded words, since describeForApproval selects roots lexically.
  const shortWord = (w) => shortPathHint(w?.text) || shortPathHint(w?.alt);
  return op.parsed?.units?.some((u) => shortPathHint(u.cwd) || u.args?.some(shortWord) || u.redirects?.some((r) => shortWord(r.word)));
}
// the key files (server/keyfiles.js): a file read or written, or a command that names one → a hit, or null.
// A read of a folder that holds them (a search: Claude Code's Grep) counts, except our own grep (op.skipsKeys:
// it never reads them). A command whose every part only lists names/sizes or filters piped metadata reads no file
// contents: it is not one. (exported for the recorded warnings' checks: scripts/lib/warnings-checks.mjs)
export function keyHit(op) {
  const hit = (p, extra = {}) => ({ id: 'builtin:keys', text: builtinText('builtin:keys'), builtin: true, kind: 'path', ...extra, pattern: extra.pattern || p });
  if (op.kind === 'write' || op.kind === 'read') {
    for (const raw of op.paths || []) {
      const abs = path.resolve(op.cwd || '.', String(raw));
      for (const p of [abs, realPathSync(abs)]) {
        const shape = keyShapeOf(p);
        if (shape) return hit(shape, { path: abs });
        if ((op.kind === 'write' || !op.skipsKeys) && holdsKeysIn(OFF_LIMITS, p)) return hit(abs, { path: abs });
      }
    }
    return null;
  }
  if (op.kind !== 'command' || !op.command) return null;
  const pre = op._guard;
  const checked = pre && pre.meta && pre.meta.sig.checkKeys && pre.meta.sig.offLimitsKey === OFF_LIMITS.join('\0');
  let namesChecked = false;
  if (checked) {
    const k = pre.res.keys;
    if (k) return hit(k.word, { unit: { text: k.word, via: '' } });
    // Older Sh versions do not know the backup/temp names or the LAB holder.
    // Keep name-based checks for these, but do not guess again from the outer
    // text of a nested script when Sh already checked its names.
    const src = op.command;
    namesChecked = !KEY_NAMES.test(src) && !/\blab\b|\.broken-|\.tmp\b/i.test(src);
    // A variable, glob or composed path can name a key without spelling it
    // out. Links and DOS aliases also need JS's filesystem-aware checks.
    const dynamicPath = /[$%*?`]|[\w.]["'][\w."'`]|\bJoin-Path\b|CRUNCH_DATA_DIR/i.test(src);
    if (namesChecked && !dynamicPath
        && !PS_FILE_CALL.test(src) && !PS_FILE_METHOD.test(src)
        && !mayUseDataLink(src, op.cwd) && !recheckShortPaths(op, pre.meta.sig.offLimitsKey)) return null;
  }
  const dialect = op.dialect || 'both';
  let parsed = op.parsed || null;
  if (!parsed || (checked && !parsed.units?.length)) {
    try {
      parsed = parseCommand(op.command, dialect, op.cwd || null, { followVars: true, vars: op.vars || null });
    } catch {
      parsed = null;
    }
  }
  if (parsed) parsed = withPowerShellFileCalls(parsed, op.command, op.cwd);
  if (parsed && readsNoFileContents(parsed, dialect, op.command)) return null;
  const t = parsed ? touchesKeysFromParsed(parsed, op.command, op.cwd || null, { namesChecked, scratch: op.vars?.CRUNCH_SCRATCH }) : touchesKeys(op.command, op.cwd || null, { dialect, vars: op.vars });
  if (!t) return null;
  return hit(t.word, { unit: { text: t.word, via: '' } });
}
// the person's own skills (server/skills/guard.js) → a hit, or null. unplaced: a command whose text names the folder
// but does not tell where it writes (O6: left to the outcome guard in EDIT and FULL, dropUnplaced)
export function skillsHit(op) {
  let home;
  const pre = op && op._guard;
  if (op && op.kind === 'command' && pre && pre.meta && pre.meta.sig.checkSkills && pre.meta.sig.dataDir === DATA_DIR) {
    home = pre.res.skills || null;
    if (!home && PS_FILE_CALL.test(op.command)) {
      // Older Sh results omit the PowerShell .NET call from opaque code.
      // Retain actual writes next to a script invocation in the same body.
      const hasCode = op.parsed?.opaque?.some((o) => o.code && o.prog === 'pwsh');
      home = skillsHomeWrite(hasCode ? op : { ...op, parsed: null });
      // The Sh adapter labels even a bare PowerShell body as POSIX.
      // Only supplement a negative result when the file call was missing.
      if (!home && !hasCode && op.dialect !== 'pwsh' && !op.parsed?.units?.some((u) => /^(pwsh|powershell)$/.test(u.prog))) {
        home = skillsHomeWrite({ ...op, dialect: 'pwsh', parsed: null });
      }
    } else if (!home && /\bJoin-Path\b/i.test(op.command) && /[\\/]skill(?:s|-links)[\\/]/i.test(op.command)) {
      // A joined skill path can be passed on as an unresolved output.
      home = skillsHomeWrite(op);
    } else if (!home && (recheckShortPaths(op, DATA_DIR) || /CRUNCH_SCRATCH|[\\/]scratch[\\/]/i.test(op.command) || (op.cwd && inDir(DATA_DIR, op.cwd)))) {
      home = skillsHomeWrite(op, { pathsOnly: true });
    }
  } else {
    home = skillsHomeWrite(op);
  }
  if (!home) return null;
  const first = home.paths[0];
  return { id: 'builtin:skills', text: builtinText('builtin:skills'), builtin: true, kind: 'path', pattern: first, path: first, ...(op.kind === 'command' && home.why !== 'path' ? { unplaced: true } : {}) };
}
// GameMaster's folder (server/gm/folder-guard.js) → a hit, or null (unplaced as above)
export function gmFolderHit(op) {
  const g = gmFolderWrite(op);
  if (!g) return null;
  const first = g.paths[0];
  return { id: 'builtin:gamemaster', text: builtinText('builtin:gamemaster'), builtin: true, kind: 'path', pattern: first, path: first, ...(op.kind === 'command' && g.why !== 'path' ? { unplaced: true } : {}) };
}
// GameMaster's state files (gm.json / gm-*.json in the data folder): fixed built-in guard for ALL sessions including GM.
export function gmStateHit(op) {
  const g = gmStateWrite(op);
  if (!g) return null;
  const first = g.paths[0];
  return { id: 'builtin:gm-state', text: "Do not change, delete or rename GameMaster's state files (gm.json, gm-*.json in the data folder).", builtin: true, kind: 'path', pattern: first, path: first, ...(op.kind === 'command' && g.why !== 'path' ? { unplaced: true } : {}) };
}

// O6 (docs/internal/outcome-guard.md 7, 15): in a session whose commands the outcome guard watches, in EDIT and FULL,
// a work-folder path write whose place the command's text does not tell (opaque, not reads) is left to the guard
// (it sees what really changed and can restore it). Kept before the command runs: command shapes (git push …), read
// prohibitions, the key files, and builtin:skills / builtin:gamemaster / builtin:gm-state (outcome.js only logs data-folder changes
// outside key files, so unplaced writes there must still stop before running).
const KEEP_UNPLACED = new Set(['builtin:keys', 'builtin:skills', 'builtin:gamemaster', 'builtin:gm-state']);
export function dropUnplaced(hits) {
  return (hits || []).filter((h) => KEEP_UNPLACED.has(h.id) || !(h.unplaced || (h.kind === 'path' && h.opaque && !h.reads)));
}
const leavesToGuard = (watched, mode) => !!watched && (mode === 'edit' || mode === 'full');
// gm: the operation is GameMaster's own (its folder is its own: builtin:gamemaster is not matched for it;
// builtin:gm-state applies to ALL sessions including GameMaster)
export function builtinHits(op, { gm = false } = {}) {
  try {
    return [keyHit(op), skillsHit(op), gm ? null : gmFolderHit(op), gmStateHit(op)].filter(Boolean);
  } catch (err) {
    console.warn(`  ! prohibitions: could not check the built-in items: ${String((err && err.message) || err).slice(0, 200)}`);
    return [];
  }
}

function guardItemsSig(items) {
  return items.map((i) => `${i.id}:${i.updatedAt || ''}:${i.reads ? 1 : 0}:${(i.commands || []).length}:${(i.paths || []).length}`).join('|');
}

// Build a single-roundtrip `crunch-guard` EvaluateRequest payload + validation metadata for
// resident `crunch-sh` (`evaluateGuardViaSh`). Callers attach the returned result with `attachGuardResult`,
// letting `fenceRefusal`, `keyHit`, `skillsHit`, and `guardOf` consume Rust results with zero JS re-parsing.
export function prepareGuardRequest(scope, op, { fenceDirs = null, includeParsed = true } = {}) {
  let got = null;
  try {
    got = workspaceOf(scope, op);
  } catch {
    got = null;
  }
  const wsList = (Array.isArray(got) ? got : [got]).filter(Boolean);
  let gm = false;
  try {
    gm = !!isGameMaster(scope);
  } catch {
    gm = false;
  }
  const resolvedFence = Array.isArray(fenceDirs) && fenceDirs.length
    ? fenceDirs.map((d) => path.resolve(String(d)))
    : (getFenceOf(scope)?.dirs || []).map((d) => path.resolve(String(d)));

  let root = null;
  let opRoot = null;
  let error = null;
  let viewItems = [];
  let activeItems = [];
  if (wsList.length === 1) {
    root = rootOf(wsList[0]);
    opRoot = rootOf(op.cwd || wsList[0]);
    const view = loadProhibitions(root);
    error = view.error;
    viewItems = view.items;
    activeItems = [
      ...builtinsOf(root).filter((b) => b.enabled && (!gm || b.stopGameMaster)),
      ...view.items.filter((i) => i.enabled && (!gm || i.stopGameMaster)),
    ];
  }

  const rustItems = activeItems.map((i) => ({
    id: i.id,
    text: i.text || '',
    builtin: !!i.builtin,
    commands: Array.isArray(i.commands) ? i.commands : [],
    paths: Array.isArray(i.paths) ? i.paths : [],
    reads: !!i.reads,
  }));

  const payload = {
    op: {
      kind: op.kind || 'command',
      command: op.command ?? null,
      dialect: op.dialect ?? 'both',
      cwd: op.cwd ?? null,
      paths: Array.isArray(op.paths) ? op.paths : [],
      vars: op.vars || {},
      skipsKeys: !!op.skipsKeys,
    },
    items: rustItems,
    root: opRoot,
    home: root,
    fence_dirs: resolvedFence,
    check_skills: true,
    check_keys: true,
    data_dir: DATA_DIR,
    skills_dir: SKILLS_ROOT,
    links_root: SKILL_LINKS_ROOT,
    off_limits: OFF_LIMITS,
    off_limits_except: OFF_LIMITS_EXCEPT,
    home_dir: os.homedir(),
    platform: process.platform,
    include_parsed: !!includeParsed,
  };

  const meta = {
    sig: {
      scope: String(scope || ''),
      gm,
      wsList: wsList.map((w) => String(w)),
      root,
      opRoot,
      fenceKey: resolvedFence.join('\0'),
      itemsKey: guardItemsSig(activeItems),
      dataDir: DATA_DIR,
      offLimitsKey: OFF_LIMITS.join('\0'),
      checkKeys: true,
      checkSkills: true,
    },
    root,
    error,
    viewItems,
  };
  return { payload, meta };
}

export function attachGuardResult(op, res, meta) {
  if (!op || !res) return op;
  op._guard = { res, meta };
  if (res.parsedJs) op.parsed = res.parsedJs;
  return op;
}

// workspaceOf(scope, op) → the folder whose prohibitions apply, or a list of them (GameMaster works in the user's
// folders: a file's own folder for a write or a read, each folder for a command). The first folder with a hit gives
// the warning (its repository's list is the one the warning edits); a file inside a folder is matched from it
function guardOf(scope, details) {
  const op = details && details.op;
  if (!op) return null;
  const got = workspaceOf(scope, op);
  const list = (Array.isArray(got) ? got : [got]).filter(Boolean);
  let gm = false;
  try {
    gm = !!isGameMaster(scope);
  } catch {
    gm = false;
  }
  // the key files, the home skills and GameMaster's folder: as the first folder's user set them (builtin:skills may be
  // off there, or not stop GameMaster; builtin:keys and builtin:gamemaster always apply)
  const home = list.length ? rootOf(list[0]) : null;
  const extra = builtinHits(op, { gm }).filter((h) => !home || builtinApplies(home, h.id, { gm }));
  let guard = null;
  const pre = op.kind === 'command' ? op._guard : null;
  if (
    pre &&
    pre.meta &&
    list.length === 1 &&
    pre.meta.sig.wsList.length === 1 &&
    pre.meta.sig.wsList[0] === String(list[0]) &&
    pre.meta.sig.gm === gm
  ) {
    const liveRoot = rootOf(list[0]);
    const liveView = loadProhibitions(liveRoot);
    const liveActive = [
      ...builtinsOf(liveRoot).filter((b) => b.enabled && (!gm || b.stopGameMaster)),
      ...liveView.items.filter((i) => i.enabled && (!gm || i.stopGameMaster)),
    ];
    if (
      pre.meta.sig.root === liveRoot &&
      pre.meta.sig.opRoot === rootOf(op.cwd || list[0]) &&
      pre.meta.sig.itemsKey === guardItemsSig(liveActive)
    ) {
      const hits = (pre.res.prohibitions || []).map((h) => (h.builtin ? h : { ...h, item: liveView.items.find((i) => i.id === h.id) || null }));
      guard = { root: liveRoot, hits, error: liveView.error };
    }
  }
  if (!guard) {
    for (const ws of list) {
      let g = null;
      try {
        const mine = op.kind !== 'command' && (op.paths || []).some((p) => inDir(ws, path.resolve(op.cwd || '.', String(p))));
        g = checkOperation(ws, mine && !inDir(ws, op.cwd || '.') ? { ...op, cwd: ws } : op, { gm });
      } catch (err) {
        console.warn(`  ! prohibitions: could not check an operation: ${String((err && err.message) || err).slice(0, 200)}`);
        g = null;
      }
      if (!g) continue;
      if (!guard || (g.hits.length && !guard.hits.length)) guard = g;
      if (guard.hits.length) break;
    }
  }
  if (!extra.length) return guard;
  return { root: guard ? guard.root : null, hits: [...extra, ...(guard ? guard.hits : [])], error: guard ? guard.error : null };
}

// what the AI is told when a prohibition stopped its action
export function blockedReason(hits) {
  const list = (hits || []).map((h) => `"${String(h.text).replace(/\s*\n\s*/g, ' ')}"`).join(', ');
  return `Crunch Code stopped this action: it matches the prohibition ${list} (.crunch-code/prohibitions.json). Do not try another way to do the same thing. Tell the user what you wanted to do and why.`;
}

// what the warning shows (approval.request's prohibited). A key file (builtin:keys): hidden, without its diff
function warningOf(guard, details, scope) {
  const op = details.op || {};
  const builtin = guard.hits.some((h) => h.builtin);
  const hidden = hidesFile(guard.hits);
  let diff = null;
  let proposal = null;
  // a change a command already made (askChanged): its diff, unless a key file is among them
  if (details.outcome && !hidden) diff = String(details.preview || '');
  else if (builtin && !hidden && op.kind === 'write') {
    const t = changeTexts(op);
    if (t && t.after != null) diff = lineDiff(t.before, t.after);
    else if (t && t.edits) diff = t.edits.map((e) => [...String(e.old ?? '').split('\n').map((l) => `- ${l}`), ...String(e.new ?? '').split('\n').map((l) => `+ ${l}`)].join('\n')).join('\n…\n');
    else if (op.change && op.change.type === 'diff') diff = String(op.change.text || '');
    // a change to the prohibitions file whose new text can be read: the user may edit it and save their version
    if (guard.hits.some((h) => h.id === 'builtin:prohibitions') && t && t.after != null && t.after.length <= LIMITS.file) {
      try {
        JSON.parse(t.after);
        proposal = t.after;
      } catch {
        proposal = null;
      }
    }
  }
  return {
    hits: guard.hits.map(({ item, ...h }) => h), // eslint-disable-line no-unused-vars
    items: guard.hits.filter((h) => !h.builtin && h.item).map((h) => h.item),
    builtin,
    ...(hidden ? { hidden: true } : {}),
    kind: op.kind || null,
    ...(details.outcome ? { outcome: details.outcome } : {}),
    diff: diff ? diff.slice(0, 16000) : null,
    proposal,
    why: details.why ? String(details.why).slice(0, 600) : null,
    error: guard.error || null,
    // the built-in items the user turned off in this repository (the warning shows them, marked)
    builtinsOff: guard.root ? builtinsOf(guard.root).filter((b) => !b.enabled).map((b) => b.id) : [],
    scope,
  };
}

// wait for the warning → 'allow' | 'deny'
function waitWarning({ key, id, tool, emit, signal, details, guard, scope, cap, eff = 'ask', watched = false, onBlocked }) {
  return new Promise((resolve) => {
    const entry = { resolve, tool, scope, cap, eff, watched: !!watched, warning: true, details, emit, hits: guard.hits, root: guard.root, how: null, reason: null };
    pending.set(key, entry);
    emit({ type: 'approval.request', id: key, tool, noAlways: true, ...publicOf(details, hidesFile(guard.hits)), prohibited: warningOf(guard, details, scope) });
    const onAbort = () => {
      if (pending.delete(key)) resolve('deny');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }).then((answer) => {
    const entry = { how: null, reason: null, note: null, hits: guard.hits, ...(lastWarning.get(key) || {}) };
    lastWarning.delete(key);
    const decision = answer === 'deny' ? 'deny' : 'allow';
    if (decision === 'deny' && onBlocked) onBlocked(entry.reason || blockedReason(entry.hits), { tool, target: details.target || '' });
    emit({ type: 'approval.resolved', id: key, tool, decision, prohibited: entry.how || (decision === 'deny' ? 'stopped' : 'once'), ...(entry.note ? { gmNote: entry.note } : {}) });
    return decision;
  });
}
// how a warning ended (fixed, userApplied) and the words for the AI, kept until its promise settles
const lastWarning = new Map();

// the prohibitions alone → null (nothing matches) | 'allow' | 'deny'
// watched: the session's commands are looked at by the outcome guard (sessions.js: our own loop, Claude Code, Codex,
// the ACP CLIs); in EDIT
// and FULL a write it cannot place is left to the guard (dropUnplaced)
export function checkProhibited({ id, tool, emit, signal, details = {}, scope = '', mode = 'ask', cap = null, autoReason = null, onBlocked = null, watched = false }) {
  details = details || {};
  const fenced = fenceRefusal(scope, details);
  if (fenced) return refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced });
  const eff = narrow(mode, cap);
  let guard = guardOf(scope, details);
  if (guard && leavesToGuard(watched, eff)) guard = { ...guard, hits: dropUnplaced(guard.hits) };
  if (!guard || !guard.hits.length) return Promise.resolve(null);
  const key = scope ? `${scope}:${id}` : String(id);
  if (eff === 'read' && details.op.kind !== 'read') {
    if (onBlocked) onBlocked(blockedReason(guard.hits), { tool, target: details.target || '' });
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || `mode:${eff}`, mode: eff, decision: 'deny', ...publicOf(details, hidesFile(guard.hits)), prohibited: { hits: guard.hits.map(({ item, ...h }) => h) } }); // eslint-disable-line no-unused-vars
    return Promise.resolve('deny');
  }
  return waitWarning({ key, id, tool, emit, signal, details, guard, scope, cap, eff, watched: !!watched, onBlocked });
}

// A command changed these files (server/outcome.js, the outcome guard): the prohibitions and built-in items that stop
// writing them, matched file by file. → null (none matches) | { decision: 'restore' | 'keep', hits, paths (the
// protected ones) }. The warning (the same as a prohibition's, marked outcome: the page says "put back" and "keep this
// once") waits for the user; READ and a key file (builtin:keys) put the files back without asking. A STOP of the turn
// puts them back too. paths: the work folder's changed files and the data folder's key files only (the rest of the
// data folder is recorded in the LOG and never asked about: server/outcome.js)
// onHit({ files }): told once a protected file is found, before the files are put back or the warning waits (a harness
// that cannot wait for the warning stops its turn there: Codex turn/interrupt, an ACP CLI session/cancel)
export function askChanged({ id, tool = 'run_command', emit, signal, scope = '', mode = 'ask', cap = null, paths = [], cwd = '', command = '', diff = '', why = '', onHit = null }) {
  const hits = [];
  const prot = [];
  let root = null;
  let error = null;
  for (const p of paths) {
    const g = guardOf(scope, { op: { kind: 'write', paths: [p], cwd } });
    const all = g ? g.hits : [];
    if (!all.length) continue;
    prot.push(p);
    root = root || (g && g.root);
    error = error || (g && g.error);
    for (const h of all) if (!hits.some((x) => x.id === h.id && x.path === (h.path || p))) hits.push({ ...h, path: h.path || p });
  }
  if (!hits.length) return Promise.resolve(null);
  const guard = { root, hits, error };
  const rel = (p) => path.relative(cwd || '.', p).replace(/\\/g, '/');
  const details = { target: command || prot.map(rel).join(', '), preview: diff, risk: 'high', outcome: { files: prot.map(rel), command: String(command || '').slice(0, 2000) }, op: { kind: 'write', paths: prot, cwd }, ...(why ? { why } : {}) };
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  const hidden = hidesFile(hits);
  if (typeof onHit === 'function') {
    try {
      onHit({ files: prot.map(rel) });
    } catch {
      /* the warning goes on */
    }
  }
  if (eff === 'read' || hidden) {
    emit({ type: 'approval.auto', id: key, tool, reason: hidden ? 'outcome:keys' : `outcome:${eff}`, mode: eff, decision: 'deny', ...publicOf(details, hidden), prohibited: { hits: hits.map(({ item, ...h }) => h), outcome: details.outcome } }); // eslint-disable-line no-unused-vars
    return Promise.resolve({ decision: 'restore', hits, paths: prot });
  }
  return waitWarning({ key, id, tool, emit, signal, details, guard, scope, cap, eff, watched: false, onBlocked: null }).then((d) => ({ decision: d === 'deny' ? 'restore' : 'keep', hits, paths: prot }));
}

// autoReason: what an automatic decision is shown as (default `mode:<mode>`), e.g. 'task:read'
// A high-risk request (details.risk === 'high': rm -rf, git push --force, a path outside the
// folder…) never rides on an earlier "always" and never records one: it asks every time,
// unless the session's mode decides it (FULL lets it through, READ refuses it).
// onBlocked(reason): told the words for the AI when a prohibition stopped the request
export function requestApproval({ id, tool, emit, signal, details = {}, scope = '', mode = 'ask', noAlways = false, cap = null, autoReason = null, onBlocked = null, watched = false }) {
  details = details || {};
  const fenced = fenceRefusal(scope, details);
  if (fenced) return refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced });
  const guard = guardOf(scope, details);
  const hits = guard ? (leavesToGuard(watched, narrow(mode, cap)) ? dropUnplaced(guard.hits) : guard.hits) : [];
  if (hits.length) return checkProhibited({ id, tool, emit, signal, details, scope, mode, cap, autoReason, onBlocked, watched });
  if (details.risk === 'high' || details.alwaysAsk) noAlways = true;
  // a command that only reads: EDIT lets it through (readsOnlyCommand); kept with a waiting request for a mode switch
  if (COMMAND_TOOLS.has(tool) && !details.readsOnly && readsOnlyCommand(details)) details = { ...details, readsOnly: true };
  const entries = entriesFor(tool, details);
  if (!entries) noAlways = true; // a command whose heads are unknown: asked every time
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  // READ: whether a command that only reads stays inside the work folder and its scratch folder (readsInsideOnly)
  if (eff === 'read' && COMMAND_TOOLS.has(tool) && details.readsOnly) details = { ...details, readsInside: readsInsideOnly(details, readRootsOf(scope, details)) };
  const pub = publicOf(details);
  const byMode = decideByMode(eff, tool, { ...details, watched });
  if (byMode) {
    const editCmd = byMode === 'allow' && eff === 'edit' && COMMAND_TOOLS.has(tool);
    const readCmd = byMode === 'allow' && eff === 'read';
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || (readCmd ? 'mode:read:read' : editCmd && details.readsOnly ? 'mode:edit:read' : editCmd && watched ? 'mode:edit:watched' : `mode:${eff}`), mode: eff, decision: byMode, ...pub });
    return Promise.resolve(byMode);
  }
  const trusted = always.get(scope);
  const covered = !noAlways && !!trusted && entries.every((e) => trusted.has(e.key));
  if ((autoApprove && details.risk !== 'high' && !details.sensitive && !details.alwaysAsk) || covered) {
    const decision = noAlways ? 'allow' : 'always';
    emit({ type: 'approval.auto', id: key, tool, reason: autoApprove ? 'CRUNCH_AUTO_APPROVE' : 'always', decision, ...pub });
    return Promise.resolve(decision);
  }
  // waiting.entries: what would let it through by "always" later (null: it never rides on "always")
  let waiting = null;
  return new Promise((resolve) => {
    // turnAll: it may be answered 'turn' (GameMaster's dangerous tools, server/gm/host.js permit: the same tool goes
    // through for the rest of that GameMaster turn). It stays with the caller: nothing is recorded here
    waiting = { resolve, tool, scope, cap, risk: details.alwaysAsk ? 'high' : details.risk || 'medium', sensitive: !!details.sensitive, alwaysAsk: !!details.alwaysAsk, asEdit: !!details.asEdit, readsOnly: !!details.readsOnly, watched: !!watched, turnAll: !!details.turnAll, entries: noAlways ? null : entries, passedBy: null };
    pending.set(key, waiting);
    emit({ type: 'approval.request', id: key, tool, ...(noAlways ? { noAlways: true } : {}), ...pub });
    const onAbort = () => {
      if (pending.delete(key)) resolve('deny');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }).then((answer) => {
    const decision = noAlways && answer === 'always' ? 'allow' : answer;
    if (decision === 'always' && !waiting.passedBy) {
      if (!always.has(scope)) always.set(scope, new Map());
      for (const e of entries) always.get(scope).set(e.key, e);
      alwaysChanged(scope);
      passCovered(scope, key);
    }
    emit({ type: 'approval.resolved', id: key, tool, decision, ...(waiting.passedBy ? { passedBy: waiting.passedBy } : {}) });
    return decision;
  });
}

// An ALWAYS answer (on the request `by`) also lets through the requests of the same session that were already
// waiting and that the session's list now covers. A high-risk request, one that touches the data folder, and a
// prohibition's warning never ride on "always" (their entries are null, or they are warnings): each still waits
// for its own answer. → how many went through
function passCovered(scope, by) {
  const trusted = always.get(scope);
  if (!trusted) return 0;
  let n = 0;
  for (const [key, p] of [...pending]) {
    if (key === by || p.scope !== scope || p.warning || !p.entries || p.risk === 'high') continue;
    if (!p.entries.every((e) => trusted.has(e.key))) continue;
    pending.delete(key);
    p.passedBy = by;
    p.resolve('always');
    n++;
  }
  return n;
}

// extra (a warning only): { how: 'userApplied', reason } — how it ended and the words for the AI
export function answerApproval(id, decision, extra = null) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  if (p.warning) {
    // a warning takes this once or stop: never "always"
    const d = decision === 'deny' ? 'deny' : decision === 'allow' || decision === 'always' ? 'allow' : 'deny';
    if (extra) lastWarning.set(id, { how: extra.how || null, reason: extra.reason || null, note: extra.note || null, hits: p.hits });
    p.resolve(d);
    return true;
  }
  // ('turn' only where it is offered: GameMaster's dangerous tools; anything else unknown denies)
  p.resolve(['allow', 'always', 'deny'].includes(decision) || (decision === 'turn' && p.turnAll) ? decision : 'deny');
  return true;
}

// The answer 'turn' ("allow all in this prompt") is taken only on a request that offers it (details.turnAll), and only
// on its own screen (a card of another session, the BOSS QUEUE and GameMaster's chat answer allow or deny only).
// → null when it may be taken, else { status, error }
export function turnRefusal(id) {
  const p = pending.get(id);
  if (!p) return { status: 404, error: 'no pending approval with that id' };
  if (!p.turnAll) return { status: 400, error: '"allow all in this prompt" is not offered for this request' };
  return null;
}

// An answer from the card of another session or from the BOSS QUEUE (web/js/xboss.js; POST /api/approval with
// from: 'card'). The card offers allow and deny only: never ALWAYS (its scope is read on the BOSS itself). A
// high-risk request (the BOSS asks for a hold there) and a prohibition's warning (its words, its hold) are
// answered on their own screen, so a card's answer to them is refused. → null when the answer may be taken,
// else { status, error }
export function cardRefusal(id, decision) {
  const p = pending.get(id);
  if (!p) return { status: 404, error: 'no pending approval with that id' };
  if (decision !== 'allow' && decision !== 'deny') return { status: 400, error: 'a card answers allow or deny only' };
  if (p.warning) return { status: 403, error: 'a prohibition warning is answered on its own screen' };
  if (p.risk === 'high') return { status: 403, error: 'a high-risk request is answered on its own screen' };
  return null;
}

// An answer from a waiting item's card in GameMaster's chat (web/js/gm-cards.js; POST /api/approval with from: 'gm').
// That card shows what the item's own screen shows (the whole command, the prohibition's words) and asks for the same
// holds (a high-risk BOSS 0.9 s, a warning 2 s), so it may answer those too: allow or deny, never ALWAYS (its scope is
// read on the BOSS itself). Only for a session GameMaster made or watches (watched(scope)). → null, or { status, error }
export function gmCardRefusal(id, decision, watched) {
  const p = pending.get(id);
  if (!p) return { status: 404, error: 'no pending approval with that id' };
  if (decision !== 'allow' && decision !== 'deny') return { status: 400, error: "GameMaster's chat answers allow or deny only" };
  if (!watched(p.scope)) return { status: 403, error: 'not a session GameMaster made or watches' };
  return null;
}

const isSoftRepoHit = (h) => Boolean(h && !h.builtin && !String(h.id || '').startsWith('builtin:') && h.item && !h.item.stopGameMaster);

// Live prohibition hits for a pending warning (re-checked against current prohibitions.json on disk).
export function warningLiveHits(id) {
  const p = pending.get(id);
  if (!p || !p.warning) return [];
  const live = guardOf(p.scope, p.details);
  return live && Array.isArray(live.hits) && live.hits.length ? live.hits : Array.isArray(p.hits) ? p.hits : [];
}

// An autonomous resolution by GameMaster (server/gm/tools.js boss_resolve, when autonomy.prohibitions is ON).
// Strictly limited to pre-execution prohibition warnings on eligible watched child sessions whose snapshot AND live
// hits are all non-builtin repository items that do not stop GameMaster itself. On 'allow', also enforces that the
// underlying action would not require a regular BOSS approval (blocks high-risk, sensitive/data-dir, alwaysAsk, and
// uncovered ASK-mode actions). -> null, or { status, error }
export function gmWarningRefusal(id, decision, { watched, gmId } = {}) {
  const p = pending.get(id);
  if (!p) return { status: 404, error: 'no pending approval with that id' };
  if (decision !== 'allow' && decision !== 'deny') return { status: 400, error: 'boss_resolve answers allow or deny only' };
  if (!p.warning || (p.details && p.details.outcome)) return { status: 403, error: 'boss_resolve only resolves pre-execution prohibition warnings' };
  if (typeof watched !== 'function' || !watched(p.scope) || !gmId || p.scope === gmId) return { status: 403, error: 'not an eligible watched child session of GameMaster' };
  if (hidesFile(p.hits) || !Array.isArray(p.hits) || !p.hits.length) return { status: 403, error: 'this warning cannot be resolved by GameMaster' };
  if (!p.hits.every(isSoftRepoHit)) {
    return { status: 403, error: 'built-in prohibitions and "stop GameMaster too" prohibitions require the user' };
  }
  const live = guardOf(p.scope, p.details);
  if (!live || !Array.isArray(live.hits) || !live.hits.length || hidesFile(live.hits) || !live.hits.every(isSoftRepoHit)) {
    return { status: 403, error: 'live prohibition check requires the user' };
  }
  if (decision === 'allow') {
    const det = p.details || {};
    const cmd = COMMAND_TOOLS.has(p.tool) && det.op && det.op.kind === 'command' ? String(det.op.command || '') : '';
    const cmdHighRisk = cmd ? isHighRisk(cmd) : false;
    const cmdSensitive = cmd ? touchesDataDir(cmd, det.op.cwd || null, det.op.vars?.CRUNCH_SCRATCH || null) : false;
    const writeSensitive =
      det.op && det.op.kind === 'write' && Array.isArray(det.op.paths)
        ? det.op.paths.some((fp) => {
            const abs = path.resolve(det.op.cwd || '.', String(fp));
            const scratch = det.op.vars?.CRUNCH_SCRATCH ? path.resolve(det.op.vars.CRUNCH_SCRATCH) : null;
            if (scratch && inDir(scratch, abs)) return false;
            if (OFF_LIMITS_EXCEPT.some((d) => inDir(d, abs))) return false;
            return OFF_LIMITS.some((d) => inDir(d, abs));
          })
        : false;
    if (det.risk === 'high' || det.sensitive || det.alwaysAsk || cmdHighRisk || cmdSensitive || writeSensitive) {
      return { status: 403, error: 'high-risk, sensitive, or always-ask actions require the user' };
    }
    const isPureReadTool = !COMMAND_TOOLS.has(p.tool) && det.op && det.op.kind === 'read';
    const readsOnly = !!(det.readsOnly || (COMMAND_TOOLS.has(p.tool) && readsOnlyCommand(det)));
    const eff = p.eff || 'ask';
    const readsInside = eff === 'read' && COMMAND_TOOLS.has(p.tool) && readsOnly ? readsInsideOnly(det, readRootsOf(p.scope, det)) : !!det.readsInside;
    const modeAllows = decideByMode(eff, p.tool, { ...det, readsOnly, readsInside, watched: !!p.watched }) === 'allow';
    const entries = entriesFor(p.tool, det);
    const noAlways = !!(det.noAlways || !entries);
    const trusted = always.get(p.scope);
    const alwaysCovered = !noAlways && !!trusted && entries.every((e) => trusted.has(e.key));
    if (!isPureReadTool && !modeAllows && !alwaysCovered) {
      return { status: 403, error: 'this action requires a regular BOSS approval in the session permission mode' };
    }
  }
  return null;
}

// a waiting warning (for the edit-and-save of the AI's proposal): { scope, tool } or null
export function warningOfPending(id) {
  const p = pending.get(id);
  return p && p.warning ? { scope: p.scope, tool: p.tool, root: p.root, op: p.details.op || null } : null;
}

// the prohibitions changed (root: the repository whose list changed; null = every one): each waiting warning
// is checked again. One that no longer matches goes through (the user saw it whole and held the button); one
// that still matches is shown again with its new matches. → { passed, again }
export function recheckProhibited(root = null) {
  let passed = 0;
  let again = 0;
  for (const [key, p] of [...pending]) {
    if (!p.warning || (root && p.root !== root)) continue;
    const guard = guardOf(p.scope, p.details);
    if (!guard || !guard.hits.length) {
      pending.delete(key);
      lastWarning.set(key, { how: 'fixed', reason: null, hits: p.hits });
      p.resolve('allow');
      passed++;
      continue;
    }
    p.hits = guard.hits;
    p.root = guard.root;
    p.emit({ type: 'approval.request', id: key, tool: p.tool, noAlways: true, again: true, ...publicOf(p.details), prohibited: warningOf(guard, p.details, p.scope) });
    again++;
  }
  return { passed, again };
}

// the session's mode changed: requests that the new mode decides by itself are answered now
// (switching to FULL while a boss waits lets it through; READ turns it away). A warning waits for the user
// whatever the mode; only READ turns away its writes and commands.
export function applyMode(scope, mode) {
  let n = 0;
  for (const [key, p] of pending) {
    if (p.scope !== scope) continue;
    if (p.warning) {
      const nextEff = narrow(mode, p.cap);
      p.eff = nextEff;
      if (nextEff !== 'read' || !p.details.op || p.details.op.kind === 'read') continue;
      pending.delete(key);
      p.resolve('deny');
      n++;
      continue;
    }
    // (GameMaster's dangerous requests, alwaysAsk, stay: a mode never answers them)
    const d = decideByMode(narrow(mode, p.cap), p.tool, { sensitive: p.sensitive, alwaysAsk: p.alwaysAsk, asEdit: p.asEdit, readsOnly: p.readsOnly, watched: p.watched, risk: p.risk });
    if (!d) continue;
    pending.delete(key);
    p.resolve(d);
    n++;
  }
  return n;
}

// always: [{ key, tool, head? }] — a command's entry carries its head; revokeAlways takes the key
export function approvalState(scope = '') {
  let n = 0;
  for (const p of pending.values()) if (p.scope === scope) n++;
  return { pending: n, always: [...(always.get(scope) || new Map()).values()].map((e) => ({ ...e })), autoApprove };
}

export function revokeAlways(scope, key) {
  const set = always.get(scope);
  const gone = !!(set && set.delete(key));
  if (gone) alwaysChanged(scope);
  return gone;
}

export function forgetScope(scope) {
  always.delete(scope);
}
