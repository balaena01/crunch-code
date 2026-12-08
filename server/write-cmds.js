// Shared command write-target classification for prohibitions (server/prohibit-match.js),
// the skill fence (server/fence.js), home skills / GameMaster guards, and future crunch-sh
// inspect units ({ prog, args, redirects, cwd, via, piped }).
//
// Whitelist-based: only commands/options/redirections known to write files produce write
// targets. Arguments to arbitrary scripts (node, python, etc.) are not treated as write
// destinations unless passed via an explicit output option (--out, --output, -OutFile, etc.)
// or a redirection (> / >>).

export const NULL_DEVICE = /^(\/dev\/null|nul|\$null)$/i;

// Commands that only read files / metadata (re-exported by server/tools.js for commandHeads)
export const READ_ONLY = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'head', 'tail', 'cat', 'tac', 'wc', 'ls', 'nl', 'cut',
  'echo', 'printf', 'pwd', 'basename', 'dirname', 'realpath', 'which', 'where', 'stat',
  'du', 'df', 'diff', 'cmp', 'jq', 'findstr', 'type', 'dir',
  'get-content', 'gc', 'get-childitem', 'gci', 'select-string', 'sls', 'get-item', 'gi',
  'test-path', 'resolve-path',
]);

// Programs that write/delete/modify the files named in their positional arguments:
//   ALL   every positional argument
//   LAST  only the last positional argument (source(s) are read-only)
//   FIRST only the first positional argument
export const WRITE_ALL = new Set([
  'rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri',
  'mkdir', 'md', 'touch', 'tee',
  'mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni',
  'truncate', 'shred', 'chmod', 'chown', 'chgrp', 'attrib', 'icacls',
  'setfacl', 'chattr', 'cacls', 'xcacls', 'set-acl', 'takeown',
  'mklink', 'split', 'clear-content', 'clc',
]);
export const WRITE_LAST = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'rsync', 'scp', 'ln', 'install']);
export const WRITE_FIRST = new Set(['new-item', 'ni', 'set-content', 'sc', 'add-content', 'ac', 'out-file']);

// PowerShell writing cmdlets that can receive target paths from a pipeline (e.g. Join-Path $HOME $S | Remove-Item)
export const PS_PIPE_WRITERS = new Set([
  'remove-item', 'rm', 'del', 'ri', 'rd', 'rmdir', 'erase',
  'copy-item', 'cp', 'copy', 'cpi',
  'move-item', 'mv', 'move', 'mi',
  'rename-item', 'ren', 'rni',
  'clear-content', 'clc', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'new-item', 'ni',
]);

// cmd.exe built-ins whose /X words are switches, not paths
export const CMD_SWITCHES = new Set(['del', 'erase', 'rd', 'rmdir', 'md', 'mkdir', 'copy', 'xcopy', 'robocopy', 'move', 'ren', 'rename', 'attrib', 'icacls', 'mklink']);

// PowerShell parameters that name the file written vs. non-path parameter values
export const PS_PATH = /^-(path|literalpath|lp|filepath|destination|outfile|newname)$/i;
export const PS_VALUE = /^-(value|encoding|itemtype|type|name|filter|include|exclude|inputobject|delimiter|width|credential|stream|erroraction|ea|warningaction|informationaction|outvariable|pipelinevariable)$/i;

// Generic output-path options recognized on any command (including scripts: node run.mjs --out "$S/out")
export const WRITE_VALUE_OPTS = /^(--out|--output|--output-file|--output-dir|--dest|--destination|--save|-outfile|-destination)$/i;

export const READ_GIT = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'grep',
  'rev-parse', 'cat-file', 'describe', 'shortlog', 'whatchanged', 'annotate',
  'rev-list', 'show-ref', 'for-each-ref', 'help', 'version', '--version',
  'check-ignore', 'check-attr', 'merge-base', 'name-rev', 'cherry', 'range-diff',
  'count-objects', 'var', 'diff-tree', 'diff-index', 'diff-files', 'ls-remote',
]);
// git subcommands that modify named working-tree files in their arguments
export const GIT_WRITE_FILES = new Set(['checkout', 'restore', 'rm', 'mv', 'clean', 'reset']);
export const GIT_VALUES = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)$/;

export const PACKAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
export const PACKAGE_WRITES = new Set([
  'install', 'i', 'add', 'remove', 'rm', 'r', 'uninstall', 'un', 'unlink',
  'update', 'up', 'upgrade', 'ci', 'init', 'create', 'link', 'ln', 'prune',
  'dedupe', 'ddp', 'version', 'pkg', 'set-script', 'import',
]);

// Heuristic: does a command line look like PowerShell? (shared by skills guard and ACP dialect selection)
export const PS_LOOK = /\$[A-Za-z_]\w*\s*=(?![=~])|\b(Get|Set|New|Remove|Select|Where|ForEach|Test|Join|Split|Out|Write|Invoke|Copy|Move|Resolve|Measure|Sort|Format|Rename|ConvertTo|ConvertFrom|Compare|Start|Stop|Push|Pop)-(?:Item|Content|ChildItem|Location|Process|Path|Host|Output|Null|String|File|Object|WebRequest|RestMethod|CimInstance|PSDrive|FileHash|Date|Json|Table|List|Wide|Custom|Acl|NetTCPConnection)\b|\$_\b|\$PSItem\b|\$env:|\$LASTEXITCODE\b|\$ErrorActionPreference\b|-ErrorAction\b|-OutFile\b|-LiteralPath\b|@\(|@['"]\r?\n/;

// Extract option values matching `re` from a unit's args → [{ word }]
function optValues(args, re) {
  const got = [];
  for (let k = 0; k < args.length; k++) {
    const w = args[k];
    const eq = w.alt.indexOf('=');
    const key = eq > 0 && /^--/.test(w.alt) ? w.alt.slice(0, eq) : w.alt;
    if (!re.test(key)) continue;
    if (eq > 0 && /^--/.test(w.alt)) {
      const teq = w.text.indexOf('=');
      got.push({ text: teq >= 0 ? w.text.slice(teq + 1) : w.alt.slice(eq + 1), alt: w.alt.slice(eq + 1), subs: w.subs || [] });
    } else if (args[k + 1]) {
      got.push(args[k + 1]);
    }
  }
  return got;
}

const wordOf = (text) => ({ text, alt: text, subs: [] });

// Classify a parsed unit's write targets and read path candidates.
// opts:
//   includeGit      (fence.js) treat any non-read git subcommand as writing its repo folder
//   includePackages (fence.js) treat npm/pnpm/yarn/bun mutating subcommands as writing their folder
//   includeGenericOut (prohibit-match / guards) treat --out / --output / -OutFile on scripts as write targets
//   placeWord       optional (word, cwd) => abs, used for git -C resolution
// → { targets: [{ word, kind, from? }], reads: [{ word }], fed: boolean }
export function unitWriteTargets(unit, { includeGit = false, includePackages = false, includeGenericOut = false, placeWord = null } = {}) {
  const targets = [];
  const reads = [];
  let fed = false;
  if (!unit) return { targets, reads, fed };

  for (const r of unit.redirects || []) {
    if (r.mode === 'write') {
      if (!NULL_DEVICE.test(r.word.alt)) targets.push({ word: r.word, kind: 'redirect' });
    } else {
      reads.push({ word: r.word });
    }
  }

  const name = unit.prog;
  if (!name) return { targets, reads, fed };
  const args = unit.args || [];
  const cmdSwitch = CMD_SWITCHES.has(name);
  const isOpt = (w) => /^-/.test(w.alt) || /^\/\//.test(w.alt) || (cmdSwitch && /^\/[A-Za-z?][A-Za-z0-9:_-]*$/.test(w.alt));
  const viaXargs = (unit.via || []).some((v) => v === 'xargs' || v === 'parallel');

  const positional = [];
  const optEqReads = [];
  for (let k = 0; k < args.length; k++) {
    const w = args[k];
    if (PS_VALUE.test(w.alt) || PS_PATH.test(w.alt)) {
      k++;
      continue;
    }
    if (!isOpt(w)) {
      positional.push(w);
    } else if (/^--/.test(w.alt) && w.alt.includes('=')) {
      const eq = w.alt.indexOf('=');
      const teq = w.text.indexOf('=');
      optEqReads.push({ text: teq >= 0 ? w.text.slice(teq + 1) : w.alt.slice(eq + 1), alt: w.alt.slice(eq + 1), subs: w.subs || [] });
    }
  }

  const addTargets = (list, kind = 'writes', from = undefined) => {
    if (!list.length && viaXargs) fed = true;
    for (const w of list) targets.push(from !== undefined ? { word: w, kind, from } : { word: w, kind });
  };
  const addReads = (list) => {
    for (const w of list) reads.push({ word: w });
  };

  let handled = false;
  const psPaths = optValues(args, PS_PATH);
  if (psPaths.length && (WRITE_ALL.has(name) || WRITE_LAST.has(name) || WRITE_FIRST.has(name))) {
    handled = true;
    if (/^(copy-item|cpi)$/.test(name)) {
      const dests = optValues(args, /^-(destination|dest)$/i);
      const srcs = optValues(args, /^-(path|literalpath|lp)$/i);
      addReads(srcs);
      if (dests.length) addTargets(dests);
      else if (positional.length) addTargets([positional[positional.length - 1]]);
      else if (viaXargs || unit.piped) fed = true;
    } else {
      addTargets(psPaths);
      if (/^(move-item|mi)$/.test(name) && !optValues(args, /^-destination$/i).length && positional.length) {
        addTargets([positional[positional.length - 1]]);
      }
    }
  } else if (name === 'tar') {
    handled = true;
    for (const w of optValues(args, /^(-f|--file)$/)) targets.push({ word: w, kind: 'writes' });
    const into = optValues(args, /^(-C|--directory)$/);
    if (args.some((w) => /^(-[a-zA-Z]*x|--extract|--get|x[a-zA-Z]*)$/.test(w.alt))) {
      targets.push({ word: into.length ? into[0] : wordOf('.'), kind: 'writes' });
    }
    if (args.some((w) => /^(-[a-zA-Z]*c|--create|c[a-zA-Z]*)$/.test(w.alt)) && !optValues(args, /^(-f|--file)$/).length) {
      addTargets(positional);
    } else {
      addReads(positional);
    }
  } else if (WRITE_ALL.has(name)) {
    handled = true;
    addTargets(positional);
  } else if (WRITE_LAST.has(name)) {
    handled = true;
    const tdir = optValues(args, /^(-t|--target-directory)$/);
    if (tdir.length) {
      addTargets(tdir);
      addReads(positional);
    } else if (positional.length > 1) {
      addReads(positional.slice(0, -1));
      addTargets([positional[positional.length - 1]]);
    } else {
      addTargets(positional);
    }
  } else if (WRITE_FIRST.has(name)) {
    handled = true;
    addTargets(positional.slice(0, 1));
    addReads(positional.slice(1));
  } else if (name === 'robocopy') {
    handled = true;
    if (positional[0]) addReads([positional[0]]);
    addTargets(positional.slice(1, 2));
  } else if (name === 'unzip') {
    handled = true;
    const d = optValues(args, /^-d$/);
    targets.push({ word: d.length ? d[0] : wordOf('.'), kind: 'writes' });
    addReads(positional);
  } else if (name === 'patch') {
    handled = true;
    const o = optValues(args, /^(-o|--output|-d|--directory)$/);
    targets.push({ word: o.length ? o[0] : wordOf('.'), kind: 'writes' });
  } else if (name === 'dd') {
    handled = true;
    for (const w of args) {
      if (/^of=/.test(w.alt)) targets.push({ word: { text: w.text.slice(w.text.indexOf('=') + 1), alt: w.alt.slice(w.alt.indexOf('=') + 1), subs: w.subs || [] }, kind: 'writes' });
      else if (/^if=/.test(w.alt)) reads.push({ word: { text: w.text.slice(w.text.indexOf('=') + 1), alt: w.alt.slice(w.alt.indexOf('=') + 1), subs: w.subs || [] } });
    }
  } else if ((name === 'sed' || name === 'gsed') && args.some((w) => /^-[a-zA-Z]*i|^--in-place/.test(w.alt))) {
    handled = true;
    const hasScriptOpt = args.some((w) => /^(-e|--expression|-f|--file)(=|$)/.test(w.alt));
    addTargets(hasScriptOpt ? positional : positional.slice(1));
  } else if (name === 'perl' && args.some((w) => /^-[a-zA-Z]*i/.test(w.alt))) {
    handled = true;
    // Skip -e / -E script arguments when extracting target files
    const files = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k].alt;
      if (/^-[A-Za-z]*[eE]$/.test(a)) {
        k++;
        continue;
      }
      if (!isOpt(args[k])) files.push(args[k]);
    }
    addTargets(files);
  } else if (name === 'sort') {
    const out = optValues(args, /^(-o|--output)$/);
    for (const w of args) if (/^-o./.test(w.alt)) out.push({ text: w.text.slice(2), alt: w.alt.slice(2), subs: w.subs || [] });
    if (out.length) {
      handled = true;
      addTargets(out);
    }
    addReads(positional);
  } else if (name === 'uniq') {
    if (positional.length >= 2) {
      handled = true;
      addReads([positional[0]]);
      addTargets([positional[1]]);
    } else addReads(positional);
  } else if (name === 'find') {
    const fprints = optValues(args, /^-(fprint0?|fprintf|fls)$/);
    const del = args.some((w) => w.alt === '-delete');
    if (del || fprints.length) {
      handled = true;
      if (del) {
        const roots = [];
        for (const w of args) {
          if (/^[-(!]/.test(w.alt)) break;
          roots.push(w);
        }
        if (roots.length) addTargets(roots);
        else targets.push({ word: wordOf('.'), kind: 'writes' });
      }
      addTargets(fprints);
    } else addReads(positional);
  } else if (name === 'curl') {
    const out = optValues(args, /^(-o|--output)$/);
    const dir = optValues(args, /^--output-dir$/);
    const remote = args.some((w) => /^(-[a-zA-Z]*O|--remote-name(-all)?)$/.test(w.alt));
    if (out.length || remote) {
      handled = true;
      addTargets(out);
      if (remote) targets.push({ word: dir.length ? dir[0] : wordOf('.'), kind: 'writes' });
    }
  } else if (name === 'wget') {
    handled = true;
    const o = optValues(args, /^(-O|--output-document)$/);
    const d = optValues(args, /^(-P|--directory-prefix)$/);
    if (o.length) addTargets(o);
    else targets.push({ word: d.length ? d[0] : wordOf('.'), kind: 'writes' });
  } else if (/^(invoke-webrequest|iwr|invoke-restmethod|irm)$/.test(name)) {
    handled = true;
    addTargets(optValues(args, /^-outfile$/i));
  } else if (name === 'git') {
    let k = 0;
    let dir = '.';
    while (k < args.length && /^-/.test(args[k].alt)) {
      if (args[k].alt === '-C' && args[k + 1]) dir = args[k + 1].text;
      k += GIT_VALUES.test(args[k].alt) ? 2 : 1;
    }
    const sub = args[k] ? args[k].alt.toLowerCase() : '';
    const into = dir === '.' ? unit.cwd : placeWord ? placeWord(dir, unit.cwd) : unit.cwd;
    const diffOut = sub === 'diff' ? optValues(args, /^--output$/) : [];
    if (diffOut.length) {
      handled = true;
      addTargets(diffOut, 'git', into);
    } else if (includeGit && sub && !READ_GIT.has(sub)) {
      handled = true;
      targets.push({ word: wordOf(dir), kind: 'git' });
    } else if (GIT_WRITE_FILES.has(sub)) {
      handled = true;
      const rest = [];
      let afterDash = false;
      for (let j = k + 1; j < args.length; j++) {
        if (args[j].alt === '--') {
          afterDash = true;
          continue;
        }
        if (afterDash || !isOpt(args[j])) rest.push(args[j]);
      }
      if (rest.length) addTargets(rest, 'writes', into);
      else if (viaXargs) fed = true;
    } else {
      addReads(positional);
    }
  } else if (includePackages && PACKAGERS.has(name)) {
    const sub = positional[0] ? positional[0].alt.toLowerCase() : '';
    if ((name === 'yarn' && !sub) || PACKAGE_WRITES.has(sub)) {
      handled = true;
      const at = optValues(args, /^(--prefix|-C|--dir|--cwd)$/);
      targets.push({ word: at.length ? at[0] : wordOf('.'), kind: 'packages' });
    }
  } else {
    if (includeGenericOut) {
      const outs = optValues(args, WRITE_VALUE_OPTS);
      if (outs.length) addTargets(outs);
    }
    addReads(positional);
  }

  // Keep non-target --opt=value words as read candidates (for reads:true path prohibitions)
  if (optEqReads.length) {
    const targetTexts = new Set(targets.map((t) => t.word.text));
    for (const w of optEqReads) if (!targetTexts.has(w.text)) reads.push({ word: w });
  }

  // Pipeline-fed PowerShell write cmdlet with no explicit path targets (e.g. Join-Path $HOME $S | Remove-Item -Recurse)
  const nonRedirTargets = targets.filter((t) => t.kind !== 'redirect');
  if (unit.piped && PS_PIPE_WRITERS.has(name) && !nonRedirTargets.length) fed = true;
  if (viaXargs && handled && !nonRedirTargets.length) fed = true;

  return { targets, reads, fed };
}

// Does this unit run a command that writes files (ignoring non-writing scripts/read commands)?
export function isWriteUnit(unit, opts = {}) {
  const { targets, fed } = unitWriteTargets(unit, opts);
  return targets.length > 0 || fed;
}

// Mask string literals and comments in inline script code (JS / Python / Perl / Ruby / PHP)
// so data strings like `'child_process'` or `'git commit -m x'` in test arrays do not trigger
// code-execution or module-load detectors.
export function stripCodeStrings(code) {
  const s = String(code || '');
  const n = s.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const c = s[i];
    const next = s[i + 1];
    // line comments: // ... or # ...
    if ((c === '/' && next === '/') || c === '#') {
      while (i < n && s[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    // block comments: /* ... */
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    // triple-quoted Python strings
    if ((c === '"' || c === "'") && s[i + 1] === c && s[i + 2] === c) {
      const q3 = c + c + c;
      i += 3;
      while (i < n && !s.startsWith(q3, i)) i += s[i] === '\\' ? 2 : 1;
      i += 3;
      out += '""';
      continue;
    }
    // single/double/template strings
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      const keepSpecifier = q !== '`' && /(?:require|import|createRequire\([^)]*\))\s*\(\s*$|\b(?:from|import)\s+$/.test(out);
      const start = i;
      i++;
      while (i < n && s[i] !== q) {
        if (s[i] === '\\') {
          i += 2;
          continue;
        }
        // Keep ${...} code expressions inside JS template literals so `${execSync(...)}` is still inspected
        if (q === '`' && s[i] === '$' && s[i + 1] === '{') {
          out += ' ';
          i += 2;
          let depth = 1;
          while (i < n && depth > 0) {
            if (s[i] === '{') depth++;
            else if (s[i] === '}') depth--;
            if (depth > 0) out += s[i];
            i++;
          }
          out += ' ';
          continue;
        }
        i++;
      }
      i++;
      out += keepSpecifier ? s.slice(start, Math.min(i, n)) : '""';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
