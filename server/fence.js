// A skill session's fence for commands (approvals.js fenceRefusal; server/skills/smith.js): may this command write
// outside the session's folders? A skill session starts in FULL, so its commands go ahead without a BOSS: the fence
// is what keeps the repository untouched before "install it?".
// Only forms known to write are read here (any other program runs as the mode says; what a script does inside is not
// seen, as for the prohibitions):
//   - a redirection into a file (> >> 2> &>), not to the null device
//   - programs that change the files they name: rm, del, rmdir, mkdir, touch, tee, mv, move, ren, cp, copy, xcopy,
//     robocopy, rsync, ln, install, chmod, attrib, icacls, truncate, unzip, tar, dd of=, patch, and PowerShell's
//     Remove-Item, New-Item, Set-Content, Add-Content, Out-File, Clear-Content, Copy-Item, Move-Item, Rename-Item
//   - sed -i and perl -i (their files), sort -o, uniq IN OUT, find -delete / -fprint, curl -o / -O, wget (its file, or
//     the folder it saves into), Invoke-WebRequest -OutFile
//   - git with a subcommand that is not a read (status, log, diff, show, blame, ls-files, grep …): the work folder
//     (git's -C); npm / pnpm / yarn / bun install, add, remove, update, ci, init …: their folder
//   - code given as text (node -e, python -c …) that writes (prohibit-match.js codeWrites): the paths written in it as
//     strings; none, or one outside, is refused
// A written word that can't be placed (a variable, $( ), a relative path after a cd this reading can't follow) and a
// writing program fed by xargs / parallel are refused too: where they write is not known.
// → null (nothing outside) | { paths: [absolute…], why: 'redirect' | 'writes' | 'git' | 'packages' | 'code' | 'unknown' }
import path from 'node:path';
import { parseCommand, placeWord, codeWrites } from './prohibit-match.js';

const NUL = '\u0000';
const NULL_DEVICE = /^(\/dev\/null|nul|\$null)$/i;
// the files a program writes, by its positional words: all of them, the last one, the second one, or the first one
const ALL = new Set(['rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'mkdir', 'md', 'touch', 'tee', 'mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni', 'truncate', 'shred', 'chmod', 'chown', 'chgrp', 'attrib', 'icacls', 'mklink', 'split', 'clear-content', 'clc', 'tar']);
const LAST = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'rsync', 'scp', 'ln', 'install']);
const FIRST = new Set(['new-item', 'ni', 'set-content', 'sc', 'add-content', 'ac', 'out-file']);
// cmd.exe's own programs: a /X word is a switch
const CMD_SWITCHES = new Set(['del', 'erase', 'rd', 'rmdir', 'md', 'mkdir', 'copy', 'xcopy', 'robocopy', 'move', 'ren', 'rename', 'attrib', 'icacls', 'mklink']);
// PowerShell's parameters that name the file written, and ones whose value is not a path
const PS_PATH = /^-(path|literalpath|lp|filepath|destination|outfile|newname)$/i;
const PS_VALUE = /^-(value|encoding|itemtype|type|name|filter|include|exclude|inputobject|delimiter|width|credential|stream)$/i;
const READ_GIT = new Set(['status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'grep', 'rev-parse', 'cat-file', 'describe', 'shortlog', 'whatchanged', 'annotate', 'rev-list', 'show-ref', 'for-each-ref', 'help', 'version', '--version']);
const GIT_VALUES = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)$/;
const PACKAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PACKAGE_WRITES = new Set(['install', 'i', 'add', 'remove', 'rm', 'r', 'uninstall', 'un', 'unlink', 'update', 'up', 'upgrade', 'ci', 'init', 'create', 'link', 'ln', 'prune', 'dedupe', 'ddp', 'version', 'pkg', 'set-script', 'import']);
// a path written as a string in code: a quoted word with a / or \ in it, or a file name with an extension
const STRINGS = /(['"`])((?:(?!\1)[^\n\\]|\\.){1,400})\1/g;
const PATHISH = /[\\/]|^\.{0,2}[\w.-]*\.[A-Za-z0-9]{1,8}$/;

const inside = (dirs, p) => dirs.some((d) => {
  const rel = path.relative(path.resolve(d), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
});

export function fenceWrites(command, dialect = 'both', cwd = null, dirs = []) {
  if (!dirs || !dirs.length) return null;
  const parsed = parseCommand(String(command || ''), dialect, cwd);
  const out = [];
  let why = null;
  let unknown = false;
  const note = (w) => {
    if (!why || why === 'unknown') why = w;
  };
  // a written word (or a folder) → outside the fence? (not placeable: unknown)
  const target = (text, from, kind) => {
    if (text == null) return;
    const t = String(text);
    if (NULL_DEVICE.test(t)) return;
    const abs = t.includes(NUL) ? null : placeWord(t, from);
    if (!abs) {
      unknown = true;
      return;
    }
    if (!inside(dirs, abs)) {
      out.push(abs);
      note(kind);
    }
  };
  for (const u of parsed.units) {
    if (u.assign) continue;
    for (const r of u.redirects || []) if (r.mode === 'write') target(r.word.text, u.cwd, 'redirect');
    const name = u.prog;
    if (!name) continue;
    const args = u.args || [];
    const cmdSwitch = CMD_SWITCHES.has(name);
    const isOpt = (w) => /^-/.test(w.alt) || /^\/\//.test(w.alt) || (cmdSwitch && /^\/[A-Za-z?][A-Za-z0-9:_-]*$/.test(w.alt));
    // the words that are not options (PowerShell: not a parameter's value either); option values asked for by name
    const positional = [];
    const valueOf = (re) => {
      const got = [];
      args.forEach((w, k) => {
        const eq = w.alt.indexOf('=');
        if (re.test(eq > 0 && /^--/.test(w.alt) ? w.alt.slice(0, eq) : w.alt)) {
          if (eq > 0 && /^--/.test(w.alt)) got.push(w.text.slice(w.text.indexOf('=') + 1));
          else if (args[k + 1]) got.push(args[k + 1].text);
        }
      });
      return got;
    };
    for (let k = 0; k < args.length; k++) {
      const w = args[k];
      if (PS_VALUE.test(w.alt) || PS_PATH.test(w.alt)) {
        k++;
        continue;
      }
      if (!isOpt(w)) positional.push(w);
    }
    const fed = (u.via || []).some((v) => v === 'xargs' || v === 'parallel');
    const writeAll = (list) => {
      if (!list.length && fed) unknown = true;
      for (const w of list) target(w.text, u.cwd, 'writes');
    };
    const psPaths = valueOf(PS_PATH);
    if (psPaths.length && (ALL.has(name) || LAST.has(name) || FIRST.has(name))) {
      for (const p of psPaths) target(p, u.cwd, 'writes');
      if (/^(copy-item|cpi|move-item|mi)$/.test(name) && !valueOf(/^-destination$/i).length && positional.length) target(positional[positional.length - 1].text, u.cwd, 'writes');
      continue;
    }
    if (name === 'tar') {
      for (const f of valueOf(/^(-f|--file)$/)) target(f, u.cwd, 'writes');
      const into = valueOf(/^(-C|--directory)$/);
      if (args.some((w) => /^(-[a-zA-Z]*x|--extract|--get|x[a-zA-Z]*)$/.test(w.alt))) target(into.length ? into[0] : '.', u.cwd, 'writes');
      if (args.some((w) => /^(-[a-zA-Z]*c|--create|c[a-zA-Z]*)$/.test(w.alt)) && !valueOf(/^(-f|--file)$/).length) writeAll(positional);
      continue;
    }
    if (ALL.has(name)) writeAll(positional);
    else if (LAST.has(name)) writeAll(positional.length > 1 ? [positional[positional.length - 1]] : positional);
    else if (FIRST.has(name)) writeAll(positional.slice(0, 1));
    else if (name === 'robocopy') writeAll(positional.slice(1, 2));
    else if (name === 'unzip') {
      const d = valueOf(/^-d$/);
      target(d.length ? d[0] : '.', u.cwd, 'writes');
    } else if (name === 'patch') {
      const o = valueOf(/^(-o|--output|-d|--directory)$/);
      target(o.length ? o[0] : '.', u.cwd, 'writes');
    } else if (name === 'dd') {
      for (const w of args) if (/^of=/.test(w.alt)) target(w.text.slice(w.text.indexOf('=') + 1), u.cwd, 'writes');
    } else if ((name === 'sed' || name === 'gsed') && args.some((w) => /^-[a-zA-Z]*i|^--in-place/.test(w.alt))) {
      const script = args.some((w) => /^(-e|--expression|-f|--file)(=|$)/.test(w.alt));
      writeAll(script ? positional : positional.slice(1));
    } else if (name === 'perl' && args.some((w) => /^-[a-zA-Z]*i/.test(w.alt))) {
      writeAll(positional);
    } else if (name === 'sort') {
      for (const o of valueOf(/^(-o|--output)$/)) target(o, u.cwd, 'writes');
      for (const w of args) if (/^-o./.test(w.alt)) target(w.text.slice(2), u.cwd, 'writes');
    } else if (name === 'uniq') {
      if (positional.length >= 2) target(positional[1].text, u.cwd, 'writes');
    } else if (name === 'find') {
      if (args.some((w) => w.alt === '-delete')) {
        const roots = [];
        for (const w of args) {
          if (/^[-(!]/.test(w.alt)) break;
          roots.push(w);
        }
        if (roots.length) writeAll(roots);
        else target('.', u.cwd, 'writes');
      }
      for (const v of valueOf(/^-(fprint0?|fprintf|fls)$/)) target(v, u.cwd, 'writes');
    } else if (name === 'curl') {
      for (const o of valueOf(/^(-o|--output)$/)) target(o, u.cwd, 'writes');
      const dir = valueOf(/^--output-dir$/);
      if (args.some((w) => /^(-[a-zA-Z]*O|--remote-name(-all)?)$/.test(w.alt))) target(dir.length ? dir[0] : '.', u.cwd, 'writes');
    } else if (name === 'wget') {
      const o = valueOf(/^(-O|--output-document)$/);
      const d = valueOf(/^(-P|--directory-prefix)$/);
      if (o.length) for (const f of o) target(f, u.cwd, 'writes');
      else target(d.length ? d[0] : '.', u.cwd, 'writes');
    } else if (/^(invoke-webrequest|iwr|invoke-restmethod|irm)$/.test(name)) {
      for (const f of valueOf(/^-outfile$/i)) target(f, u.cwd, 'writes');
    } else if (name === 'git') {
      let k = 0;
      let dir = '.';
      while (k < args.length && /^-/.test(args[k].alt)) {
        if (args[k].alt === '-C' && args[k + 1]) dir = args[k + 1].text;
        k += GIT_VALUES.test(args[k].alt) ? 2 : 1;
      }
      const sub = args[k] ? args[k].alt.toLowerCase() : '';
      const into = dir === '.' ? u.cwd : placeWord(dir, u.cwd);
      if (sub === 'diff') for (const o of valueOf(/^--output$/)) target(o, into, 'git');
      else if (sub && !READ_GIT.has(sub)) target(dir, u.cwd, 'git');
    } else if (PACKAGERS.has(name)) {
      const sub = positional[0] ? positional[0].alt.toLowerCase() : '';
      if ((name === 'yarn' && !sub) || PACKAGE_WRITES.has(sub)) {
        const at = valueOf(/^(--prefix|-C|--dir|--cwd)$/);
        target(at.length ? at[0] : '.', u.cwd, 'packages');
      }
    }
  }
  // code given as text that writes: where, by the paths written in it as strings
  for (const o of parsed.opaque || []) {
    if (!o.code || !codeWrites(o.text)) continue;
    const from = o.cwd || (cwd ? path.resolve(cwd) : null);
    const found = [];
    for (const m of String(o.text).matchAll(STRINGS)) if (PATHISH.test(m[2])) found.push(m[2]);
    if (!found.length) {
      unknown = true;
      continue;
    }
    for (const p of found) target(p, from, 'code');
  }
  if (!out.length && !unknown) return null;
  return { paths: [...new Set(out)], why: out.length ? why : 'unknown' };
}
