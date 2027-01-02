// Prohibitions: does an operation match one? (server/prohibitions.js keeps the list, approvals.js asks here
// before anything else, whatever the permission mode or an ALWAYS says.)
//
// An operation (op) is the same shape for every harness (tools.js describeForApproval and each harness):
//   { kind: 'command', command, dialect: 'posix' | 'cmd' | 'both', cwd }
//   { kind: 'write', paths: [absolute…], cwd }      a file written, edited, deleted or moved
//   { kind: 'read',  paths: [absolute…], cwd }      a file read (only prohibitions with reads: true)
//
// A command shape (one line, written like a command):
//   - the first word is the program: case, .exe and the folder do not count; PowerShell's aliases are the same
//     program (rm / del / ri = Remove-Item, kill / spps = Stop-Process…)
//   - words that start with - (and short Windows switches like /F, /PID, Git Bash's //F) are options: anywhere
//     in the command, in any order. -vA holds -A; --x=v is --x; for PowerShell, case does not count and a
//     shortened name is the same (-Rec = -Recurse). SAME_OPTIONS lists options that mean the same (--all = -A)
//   - other words before the first option (subcommands): the command's first words, in this order (git's -C
//     <dir> and -c <x=y> are skipped); other words after the first option: anywhere in the command
//   - * inside a word is any characters
// A path shape: from the repository root, with / (\ counts as /; case does not count, on any OS); * within one
// folder, ** across folders; a shape without / (.env) is that name in any folder; absolute shapes (C:/…, ~/…)
// work too. A folder's shape covers the files in it.
//
// The command is split leniently into units (one simple command each): at ; && || | & and line breaks, and
// inside $( ), backticks, ( ), { }, bash -c "…", cmd /c, powershell -Command / -EncodedCommand, eval, iex,
// watch, ssh; a program in front (timeout, env, sudo, npx, xargs, find -exec…) gives a unit for what it runs.
// Quotes and escapes (\ ^ `) are taken off before words are compared. What can't be read for sure is read as text:
// a shape matches it when its program and words are all in that text.
//   - a variable as the program, among the words of a program that may write or run, or after > (not 2>$null):
//     that command and the commands that give its variables a value (c="git add -A"; $c), not the whole line
//   - code given as text to node -e / python -c / awk / sed …: a command shape only when the code starts a program
//     (runsPrograms), a path shape only when it may write (mayWrite); awk and sed always
//   - a heredoc: by what reads its body (heredocOf). Data (cat > x <<EOF, git commit -F -) is not read; a shell's
//     body is read as commands, a program's as code; the rest as text and as commands
//   - an unclosed quote
// This errs on the side of matching: a prohibition stops more, never less.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NULL_DEVICE, PS_LOOK, unitWriteTargets, isWriteUnit, stripCodeStrings } from './write-cmds.js';

export { PS_LOOK };

const WIN = process.platform === 'win32'; // only for Git Bash's /c/… paths (placeWord); never for matching
const MAX_DEPTH = 4;
const MAX_UNITS = 400;
const NUL = '\u0000';

// ── program names ───────────────────────────────────────────────────────
export function progNameOf(word) {
  const base = String(word || '').replace(/\\+/g, '/').split('/').pop() || '';
  return base.replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase();
}
const PS_GROUPS = [
  ['remove-item', 'rm', 'del', 'ri', 'rd', 'rmdir', 'erase'],
  ['stop-process', 'kill', 'spps'],
  ['copy-item', 'cp', 'copy', 'cpi'],
  ['move-item', 'mv', 'move', 'mi'],
  ['set-content', 'sc'],
  ['add-content', 'ac'],
  ['get-content', 'cat', 'type', 'gc'],
  ['invoke-expression', 'iex'],
  ['start-process', 'start', 'saps'],
  ['set-location', 'cd', 'chdir', 'sl'],
  ['get-childitem', 'ls', 'dir', 'gci'],
  ['new-item', 'ni'],
  ['rename-item', 'ren', 'rni'],
  ['clear-content', 'clc'],
  ['invoke-webrequest', 'iwr', 'curl', 'wget'],
];
const GROUP_OF = new Map();
for (const g of PS_GROUPS) for (const n of g) GROUP_OF.set(n, g[0]);
export const PS_ALIASES = PS_GROUPS.map((g) => ({ cmdlet: g[0], aliases: g.slice(1) }));
// a shape's program may have * (any program: "* --dangerously-skip-permissions")
const sameProgram = (a, b) => a === b || (GROUP_OF.has(a) && GROUP_OF.get(a) === GROUP_OF.get(b)) || (/[*?]/.test(a) && !!b && globRe(a).test(b));
const isCmdletName = (n) => /^[a-z]+-[a-z]+$/.test(n);

// options that mean the same, per program (and subcommand)
export const SAME_OPTIONS = {
  'git add': [['-A', '--all', '--no-ignore-removal']],
  'git push': [['-f', '--force', '--force-with-lease', '--force-if-includes']],
  'git commit': [['-a', '--all'], ['-n', '--no-verify']],
  'git clean': [['-f', '--force']],
  'git checkout': [['-f', '--force']],
  'git switch': [['-f', '--force', '--discard-changes']],
  rm: [['-r', '-R', '--recursive'], ['-f', '--force']],
};
const GIT_VALUES = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)$/;

// ── words ───────────────────────────────────────────────────────────────
// an option word: -x, --x, /X (a short Windows switch, letters only), //X (Git Bash)
const isOptWord = (w) => /^-/.test(w) || /^\/\/?[A-Za-z?][A-Za-z0-9:_-]*$/.test(w);
const slashOpt = (w) => w.replace(/^\/\//, '/');
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const hasVarText = (s) => /\$|%[^%\s]+%/.test(String(s || ''));
const globRe = (pat, flags = 'i') => new RegExp(`^${String(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, flags);
const variants = (w) => (w.text === w.alt ? [w.text] : [w.text, w.alt]);

// ── the variables Crunch Code gives a session's commands ────────────────
// Every variable Crunch Code puts in the environment of the commands an AI runs (server/harness/*.js, server/agent.js,
// server/swarm/*, server/gm/host.js), and whether it holds a folder. A folder's variable is read as its value where a
// shell puts it in (op.vars, given by server/tools.js describeForApproval): CRUNCH_SCRATCH is the session's scratch
// folder, so "$CRUNCH_SCRATCH/x.log" is a file there, not a place not known. scripts/lib/session-env-checks.mjs finds
// the variables in those files: a new one that is not listed here fails it, and a folder's one has to be given in
// op.vars and read here
export const SESSION_ENV = {
  CRUNCH_SCRATCH: 'folder', // the session's scratch folder (harness/claude.js, codex.js, acp.js, agent.js)
  CLAUDE_CODE_SDK_READS_SESSION_STATE: 'value', // 1 (harness/claude.js)
  CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: 'value', // a time (harness/claude.js)
  PORT: 'value', // a Swarm agent's port (swarm/agent.js)
  CRUNCH_SWARM_PORTS: 'value', // a Swarm agent's ports, from-to (swarm/agent.js)
  CRUNCH_SWARM_AGENT: 'value', // a Swarm agent's letter (swarm/agent.js, swarm/check.js)
  CRUNCH_SWARM_TOKEN: 'value', // the Swarm board's MCP token (swarm/mcp.js)
  CRUNCH_GM_TOKEN: 'value', // GameMaster's MCP token (gm/host.js)
  GOOSE_MODE: 'value', // a trial agent's setting (harness/acp-list.js)
  AGY_CLI_DISABLE_AUTO_UPDATE: 'value', // Antigravity setting (harness/acp-list.js)
  CRUNCH_PROC_NO_WINDOW: 'value', // 1 for hidden Windows background commands (swarm/commands.js)
};
// op.vars → Map(name → value): only the folders of SESSION_ENV, as absolute paths with /
function sessionVars(vars) {
  const m = new Map();
  for (const [k, v] of Object.entries(vars && typeof vars === 'object' ? vars : {})) {
    if (SESSION_ENV[k] !== 'folder' || typeof v !== 'string' || !v || /[\0\r\n]/.test(v) || !path.isAbsolute(v)) continue;
    m.set(k, path.resolve(v).replace(/\\/g, '/'));
  }
  return m;
}
// a value that one shell word holds as it is (no space, quote or character a shell reads): else it is put in only
// inside " " and in PowerShell, which do not split a value into words
const PLAIN_VALUE = /^[^\s"'`$%!*?[\]{}()<>|&;^]+$/;

// ── splitting a line into units ─────────────────────────────────────────
const SH_LEAD = /^(do|then|else|elif|if|while|until|!)$/;
const SH_END = /^(done|fi|esac)$/;
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
// back to the folder pushd / Push-Location left (the parse's own stack: nothing there, the folder is not known)
const POPD = new Set(['popd', 'pop-location']);
const PUSHD = new Set(['pushd', 'push-location']);
const WRAPPERS = new Set(['timeout', 'gtimeout', 'env', 'nice', 'ionice', 'nohup', 'setsid', 'unbuffer', 'builtin', 'command', 'time', 'exec', 'stdbuf', 'sudo', 'doas', 'start', 'start-process', 'saps', 'call', 'watch', 'wsl', 'npx', 'pnpx', 'bunx', 'uvx', 'xargs', 'parallel', 'nocorrect', 'noglob', 'chronic', 'caffeinate']);
const WRAPPERS2 = new Set(['npm exec', 'npm x', 'pnpm exec', 'pnpm dlx', 'yarn exec', 'yarn dlx', 'bun x', 'uv run', 'poetry run', 'pipenv run', 'pdm run', 'conda run', 'bundle exec']);
const SH = /^(bash|sh|zsh|dash|ksh|fish|ash|mksh|su)$/;
// code given as text: per program, the options whose value is code (sed and awk: their script)
const CODE_OPTS = [
  [/^(node|nodejs|bun)$/, /^(-e|-p|-pe|-ep|--eval|--print)(=|$)/],
  [/^(python[\d.]*|py|pythonw)$/, /^-[A-Za-z]*c$/],
  [/^(perl|ruby)$/, /^-[A-Za-z]*[eE]$/],
  [/^php$/, /^-[rR]$/],
  [/^(osascript|rscript|lua)$/, /^-e$/],
  [/^(sed|gsed)$/, /^(-e|--expression)(=|$)/],
  [/^(awk|gawk|mawk|nawk)$/, /^(-e|--source)(=|$)/],
];
// the code a program is given as text (not its file arguments), or []
function codeTexts(name, args) {
  const row = CODE_OPTS.find(([p]) => p.test(name));
  if (!row && name === 'deno') {
    const at = args.findIndex((w) => w.alt === 'eval');
    return at >= 0 ? args.slice(at + 1).map((w) => w.text) : [];
  }
  if (!row) return [];
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k].alt;
    if (!row[1].test(a)) continue;
    const eq = a.indexOf('=');
    if (eq > 0 && /^--/.test(a)) out.push(a.slice(eq + 1));
    else if (k + 1 < args.length) out.push(args[++k].text);
  }
  // sed and awk without -e: the first word that is not an option (or an option's value) is the script
  if (!out.length && /^(sed|gsed|awk|gawk|mawk|nawk)$/.test(name) && !args.some((w) => /^(-f|--file)/.test(w.alt))) {
    for (let k = 0; k < args.length; k++) {
      if (/^(-F|-v|--assign|--field-separator|-l)$/.test(args[k].alt)) k++;
      else if (!/^-/.test(args[k].alt)) {
        out.push(args[k].text);
        break;
      }
    }
  }
  return out;
}
const PWSH_COMMAND = /^[-/](c|co|com|comm|comma|comman|command)$/i;
const PWSH_ENCODED = /^[-/](e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/i;

// Shared by the command parser and the scan for a matching subshell parenthesis.
function caseWord(stack, token, command, followsParen, cwd) {
  const frame = stack.at(-1);
  if (frame?.state === 'word') frame.state = 'in';
  else if (frame?.state === 'in') {
    if (token !== 'in') {
      stack.pop();
      return 'invalid';
    }
    frame.state = 'pat';
    return 'header';
  } else if (frame && token === 'esac' && !followsParen && (frame.state === 'pat' ? !frame.patStarted : command)) {
    stack.pop();
    return 'end';
  } else if (frame?.state === 'pat') frame.patStarted = true;
  else if (command && token === 'case') {
    stack.push({ state: 'word', entryCwd: cwd, dirtyCwd: false, fallthroughDirty: false, patStarted: false });
  }
}

const caseBoundary = (c) => /[ \t\r\n;|&()<>]/.test(c);
const beforeParen = (text, k) => {
  while (text[k] === ' ' || text[k] === '\t') k++;
  return text[k] === ')';
};

function closeOf(text, at, open, close, dialect) {
  let depth = 0;
  const posix = dialect === 'posix' && open === '(' && close === ')';
  const scopes = [];
  let cases = [], command = true, start = -1;
  for (let k = at; k < text.length; k++) {
    const ch = text[k];
    if (posix) {
      if (caseBoundary(ch)) {
        const substitution = ch === '(' && text[k - 1] === '$';
        if (start >= 0 && !substitution) {
          const token = text.slice(start, k);
          // In a substitution the ')' after esac can also close the outer command.
          const pattern = token === 'esac' && beforeParen(text, k) && text.includes('esac', k)
            && !/^[ \t]*\)[ \t]*(?:;(?![;&])|[)|&]|$)/.test(text.slice(k));
          caseWord(cases, token, command, pattern, null);
          command = command && SH_LEAD.test(token);
          start = -1;
        }
        const frame = cases.at(-1);
        if (frame?.state === 'pat' && ch === ')') {
          frame.state = 'body';
          command = true;
          continue;
        }
        if (frame?.state === 'pat' && ((ch === '(' && !substitution && !frame.patStarted) || ch === '|')) {
          frame.patStarted = true;
          continue;
        }
        if (ch === ';' && frame?.state === 'body' && /[;&]/.test(text[k + 1])) {
          frame.state = 'pat';
          frame.patStarted = false;
        }
        if (ch === '(') {
          scopes.push(cases);
          cases = [];
          start = -1;
        } else if (ch === ')') {
          cases = scopes.pop();
          start = k;
        }
        if (/[;|&\r\n(]/.test(ch)) command = true;
      } else if (start < 0) start = k;
      if (ch === '\\') {
        k++;
        continue;
      }
      if (ch === '`') {
        const end = text.indexOf(ch, k + 1);
        if (end >= 0) k = end;
        continue;
      }
    }
    if (ch === '"') {
      k++;
      while (k < text.length && text[k] !== '"') k += dialect !== 'cmd' && text[k] === '\\' ? 2 : 1;
    } else if (ch === "'" && dialect !== 'cmd') {
      const e = text.indexOf("'", k + 1);
      k = e < 0 ? text.length : e;
    } else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return k;
  }
  return text.length;
}

export const PS_FILE_CALL = /(?:^|[;{(!\n]|-(?:and|or|not)\b)\s*(?:\$\w+\s*=\s*)?\[(?:System\.)?IO\.(?:File|Directory)\]::/i;
export const PS_FILE_METHOD = /\[(?:System\.)?IO\.(?:File|Directory)\]::\w+\s*\(/i;

// PowerShell can start a comment immediately after a complete expression.
// A quote or $(...) embedded in a bare argument still belongs to that word.
// Use the same boundaries for nested commands and for the Sh supplement.
function* psFileTokens(text) {
  const tokens = /`[\s\S]|<#[\s\S]*?#>|@(['"])[ \t]*\r?\n[\s\S]*?^\1@|'(?:''|[^'])*'|"(?:`[\s\S]|""|[^"`])*"|(\[(?:System\.)?IO\.(?:File|Directory)\]::\w+\s*\()|\$[({]|[(){}#]/gim;
  const groups = [];
  const expressionStart = /(?<=(?:^|[;\r\n({])[ \t]*(?:return[ \t]+|\$\w+[ \t]*=[ \t]*)?)/iy;
  let boundary = -1, m;
  while ((m = tokens.exec(text))) {
    const part = m[0], at = m.index;
    expressionStart.lastIndex = at;
    const expression = (part === '${' || text[at - 1] === '=') && expressionStart.test(text);
    const separate = expression || at === 0 || at === boundary || (/[\s;|&({]/.test(text[at - 1]) && text[at - 2] !== '`');
    if (part === '#') {
      if (!separate) continue;
      while (tokens.lastIndex < text.length && !/[\r\n]/.test(text[tokens.lastIndex])) tokens.lastIndex++;
      m[0] = text.slice(at, tokens.lastIndex);
    } else if (m[2] || /^\$?[({]$/.test(part)) {
      // A braced variable in argument mode can continue into a bare word.
      groups.push(part === '${' ? expression : part !== '$(' || separate);
      if (!m[2]) continue;
    } else if (part === ')' || part === '}') {
      if (groups.pop()) boundary = tokens.lastIndex;
      continue;
    } else if (separate && /^['"]/.test(part)) boundary = tokens.lastIndex;
    yield m;
  }
}

// A return value or comparison operand need not start a statement.
// Recover the invocation itself, not the surrounding text. Older Sh
// responses contain the decoded -Command argument but no PowerShell code.
export function withPowerShellFileCalls(parsed, command, cwd) {
  if (!PS_FILE_METHOD.test(command)) return parsed;
  const bodies = [];
  for (const u of parsed.units) {
    if (u.prog !== 'pwsh' && u.prog !== 'powershell') continue;
    const at = u.args.findIndex((a) => PWSH_COMMAND.test(a.alt));
    if (at >= 0) bodies.push({ text: u.args.slice(at + 1).map((a) => a.text).join(' '), cwd: u.cwd || cwd });
  }
  if (!bodies.length) bodies.push({ text: command, cwd });
  const extra = [];
  let opaque = parsed.opaque || [];
  const sources = [];
  for (const body of bodies) {
    const { text } = body;
    // Skip comments, quoted examples and literal here-strings. Keep the
    // original quotes in the arguments for inlinePaths and variable lookup.
    let clean = '', last = 0;
    for (const m of psFileTokens(text)) {
      if (!m[2]) {
        if (!PS_FILE_METHOD.test(m[0])) continue;
        // Only mask definite comments and displayed literals. A string
        // passed to an interpreter or containing a subexpression may run.
        const before = text.slice(0, m.index);
        const comment = m[0].startsWith('<#') || m[0].startsWith('#');
        const displayed = /(?:^|[;\n])\s*(?:Write-Output|echo)\s+$/i.test(before)
          && !m[0].includes('$(') && /^\s*(?:$|[;\n])/.test(text.slice(m.index + m[0].length));
        if (comment || displayed) {
          clean += text.slice(last, m.index) + ' ';
          last = m.index + m[0].length;
        }
        continue;
      }
      const end = closeOf(text, m.index + m[0].length - 1, '(', ')', 'pwsh');
      const call = text.slice(m.index, end + 1);
      if (parsed.opaque?.some((o) => o.code && o.prog === 'pwsh' && o.text.includes(call))) continue;
      extra.push({ code: true, prog: 'pwsh', text: call, cwd: body.cwd });
    }
    if (last) {
      clean += text.slice(last);
      opaque = opaque.map((o) => o.code && o.prog === 'pwsh' && o.text === text ? { ...o, fileCode: clean } : o);
    }
    sources.push(last ? clean : text);
  }
  return { ...parsed, opaque: [...opaque, ...extra], psFileSources: sources };
}

function parse(text, dialect, env, out) {
  if (dialect === 'both') {
    parse(text, 'posix', env, out);
    parse(text, 'cmd', env, out);
    return;
  }
  if (env.depth > MAX_DEPTH || out.units.length > MAX_UNITS) {
    out.opaque.push({ text, via: env.via });
    return;
  }
  const isPs = dialect === 'pwsh';
  // A .NET method call can otherwise leave just a quoted argument as the
  // parsed program, which looks like a print with no file access.
  if (isPs && out.followVars && PS_FILE_CALL.test(text)) {
    out.opaque.push({ text, cwd: env.cwd, via: env.via, code: true, prog: 'pwsh' });
  }
  const n = text.length;
  let i = 0;
  let words = [];
  let cur = null;
  let start = -1;
  let redirects = [];
  let pending = null;
  let pendingFd = null; // 2> file → '2', &> file → '&', > file → null
  let cwd = env.cwd;
  let callOp = false; // pwsh: leading & call operator (& $installer ...)
  // heredocs (<<EOF): a body starts on the line after its command and ends at the line that is its end word. The
  // bodies are skipped while reading the commands and judged at the end (heredocsOf): what reads the body decides
  const cmds = []; // each simple command read: { from, to (its units), cwd, here (its heredocs), piped (gets a | ) }
  let here = []; // the heredocs of the command being read
  let waiting = []; // the heredocs whose bodies start on the next line
  let piped = !!env.piped; // the command being read gets the output of the one before it (|)
  let pipeFrom = env.pipeFrom ? [...env.pipeFrom] : []; // upstream commands in the current pipeline
  let before = 'start'; // the separator before the command being read (assignAt)
  const dirs = []; // the folders pushd / Push-Location left, for popd / Pop-Location (this part of the line only)
  const word = () => (cur = cur || { text: '', alt: '', quoted: false, subs: [] });
  const add = (t, a = t) => {
    word();
    cur.text += t;
    cur.alt += a;
  };
  // a part read on its own ($( ), ` `, ( ), { }): the word holds its output, decided when it runs (NUL)
  const addSub = (inner) => {
    add(NUL);
    cur.subs.push(inner);
  };
  const flush = () => {
    if (!cur) return;
    if (pending) {
      redirects.push({ word: cur, mode: pending, fd: pendingFd });
      pending = null;
      pendingFd = null;
    } else words.push(cur);
    cur = null;
  };
  const finish = (end, pipeNext = false) => {
    flush();
    const after = sepAt(text, end);
    const src = text.slice(Math.max(0, start), end).trim();
    if (words.length || redirects.length || here.length) {
      const from = out.units.length;
      const at = cwd;
      if (words.length || redirects.length) cwd = emitCommand(words, redirects, src, dialect, { ...env, cwd, sep: [before, after], dirs, piped, pipeFrom: [...pipeFrom], callOp }, out);
      cmds.push({ from, to: out.units.length, cwd: at, here, piped });
    }
    // the line's own && chains (assignAt): a new one after ; a new line, || or &
    if (!(env.via || []).length && after !== '&&' && after !== '|') out.chain = (out.chain || 0) + 1;
    before = after;
    here = [];
    if (pipeNext) {
      if (src) pipeFrom.push(src);
    } else {
      pipeFrom = env.pipeFrom ? [...env.pipeFrom] : [];
    }
    piped = pipeNext;
    callOp = false;
    words = [];
    redirects = [];
    start = -1;
    pending = null;
    pendingFd = null;
  };
  // the bodies of the heredocs of the line that just ended → where reading goes on
  const readBodies = (from) => {
    let at = from;
    for (const h of waiting) {
      const lines = [];
      while (at < n) {
        let e = text.indexOf('\n', at);
        if (e < 0) e = n;
        const line = text.slice(at, e).replace(/\r$/, '');
        at = e + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) {
          h.closed = true;
          break;
        }
        lines.push(line);
      }
      h.body = lines.join('\n');
    }
    waiting = [];
    return Math.min(at, n);
  };
  const sub = (inner, via, d = dialect) => parse(inner, d, { depth: env.depth + 1, cwd, via: [...env.via, via], line: env.line, pipeFrom: via === '{ }' ? [...pipeFrom] : [] }, out);
  const unclosed = () => out.opaque.push({ text, via: env.via });
  // a variable of the session's (SESSION_ENV, op.vars) at text[at], where the shell puts its value in → { len, value }
  // or null. sh: $X and ${X} (not ${X:-…}; not inside ' ' or after \, which never reach here). PowerShell: $env:X and
  // ${env:X}, any case (not inside its ' ' or after its escape `; not when the line gives a variable named env a
  // value, which sh would read there). cmd: %X%, any case. Claude Code's PowerShell is read as sh too (posix): the
  // PowerShell forms count in both. quoted: inside " " (a value with spaces stays one word there)
  let psq = false; // (cmd: inside PowerShell's ' ')
  const knownVarAt = (at, quoted) => {
    if (!out.vars || !out.vars.size) return null;
    const rest = text.slice(at, at + 80);
    const escaped = !!cur && /`$/.test(cur.text);
    const find = (name, ci) => [...out.vars.keys()].find((k) => (ci ? k.toLowerCase() === name.toLowerCase() : k === name));
    const take = (m, name, ci, splits) => {
      const k = m && find(name, ci);
      if (!k) return null;
      const value = out.vars.get(k);
      if (splits && !quoted && !PLAIN_VALUE.test(value)) return null;
      return { len: m[0].length, value };
    };
    if (text[at] === '%') {
      const m = dialect === 'cmd' ? /^%([A-Za-z_][A-Za-z0-9_]*)%/.exec(rest) : null;
      return m ? take(m, m[1], true, true) : null;
    }
    if (text[at] !== '$' || escaped) return null;
    const ps = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}|^\$env:([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_])/i.exec(rest);
    if (ps) return (dialect === 'cmd' && psq) || out.envAssigned ? null : take(ps, ps[1] || ps[2], true, false);
    if (dialect !== 'posix') return null;
    const sh = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_])/.exec(rest);
    return sh ? take(sh, sh[1] || sh[2], false, true) : null;
  };
  let psComments;
  const caseStack = [];
  while (i <= n) {
    const c = text[i];
    if (dialect === 'posix' && (i === n || caseBoundary(c))) {
      const frame = caseStack.at(-1);
      if (cur && !pending) {
        const token = cur.quoted ? '' : cur.text;
        const command = (token === 'case' || token === 'esac') && words.every((w) => !w.quoted && SH_LEAD.test(w.text));
        const action = caseWord(caseStack, token, command, token === 'esac' && beforeParen(text, i), cwd);
        if (action === 'header') {
          cur = null;
          if (words.length) finish(i);
          start = -1;
        } else if (action === 'invalid') {
          if (words.length) {
            const next = cur;
            cur = null;
            finish(i);
            cur = next;
          }
          if (!env.via.length) out.nest = Math.max(0, (out.nest || 0) - 1);
        } else if (action === 'end') {
          if (frame.state === 'body' && cwd !== frame.entryCwd) frame.dirtyCwd = true;
          cwd = frame.dirtyCwd ? null : frame.entryCwd;
        }
      }
      const top = caseStack.at(-1);
      if (top?.state === 'in' && c === ';') {
        caseStack.pop();
        if (words.length) finish(i);
        if (!env.via.length) out.nest = Math.max(0, (out.nest || 0) - 1);
      }
      if (top?.state === 'pat') {
        if (c === ')') {
          cur = pending = pendingFd = null;
          words = [];
          redirects = [];
          start = -1;
          cwd = top.fallthroughDirty ? null : top.entryCwd;
          before = ';';
          piped = false;
          top.state = 'body';
          i++;
          continue;
        }
        if ((c === '(' && !top.patStarted) || (c === '|' && text[i + 1] !== '|')) {
          flush();
          top.patStarted = true;
          i++;
          continue;
        }
        if (c === '\n' || c === '\r') {
          flush();
          i++;
          continue;
        }
      }
      if (top?.state === 'body' && c === ';' && /[;&]/.test(text[i + 1])) {
        const len = text.startsWith(';;&', i) ? 3 : 2;
        finish(i);
        if (cwd !== top.entryCwd) top.dirtyCwd = true;
        top.fallthroughDirty = (text[i + 1] === '&' || len === 3) && cwd !== top.entryCwd;
        top.state = 'pat';
        top.patStarted = false;
        i += len;
        continue;
      }
    }
    if (i === n) break;
    // A parenthesis in a comment must not create a nested executable
    // unit. A hash joined to a word (including an escape) is literal.
    if (isPs && c === '#') {
      if (cur && !psComments && /[)}'"]/.test(text[i - 1])) {
        psComments = new Set();
        for (const token of psFileTokens(text)) if (token[0].startsWith('#')) psComments.add(token.index);
      }
      if (!cur || psComments?.has(i)) {
        while (i < n && text[i] !== '\n' && text[i] !== '\r') i++;
        continue;
      }
    }
    if (c === ' ' || c === '\t') {
      flush();
      i++;
      continue;
    }
    if (start < 0) start = i;
    if (c === '\n' || c === '\r' || c === ';') {
      finish(i);
      if (c !== ';' && waiting.length) {
        i = readBodies(c === '\r' && text[i + 1] === '\n' ? i + 2 : i + 1);
        continue;
      }
      i++;
      continue;
    }
    if (c === '&') {
      if (text[i + 1] === '>') {
        flush();
        pending = 'write';
        pendingFd = '&';
        i += text[i + 2] === '>' ? 3 : 2;
        continue;
      }
      // PowerShell call operator at the start of a command (& $installer ..., & "C:\...\tool.exe" ...)
      if (isPs && !words.length && !cur && text[i + 1] !== '&') {
        callOp = true;
        i++;
        continue;
      }
      finish(i);
      i += text[i + 1] === '&' ? 2 : 1;
      continue;
    }
    if (c === '|') {
      finish(i, text[i + 1] !== '|'); // | and |& give the next command this one's output; || does not
      i += text[i + 1] === '|' || text[i + 1] === '&' ? 2 : 1;
      continue;
    }
    if (c === '>' || c === '<') {
      let fd = null;
      if (cur && !cur.quoted && /^[\d*]$/.test(cur.text)) {
        fd = cur.text; // 2> file, *> file
        cur = null;
      }
      flush();
      i++;
      if (c === '<' && text[i] === '<') {
        i++;
        if (text[i] === '<') {
          // a here-string (<<< word): data or code, read as text
          out.opaque.push({ text, via: env.via, heredoc: true });
          i++;
          continue;
        }
        // a heredoc: its end word (<<EOF, <<'EOF', <<"EOF", <<-EOF); the body is read when the line ends
        const strip = text[i] === '-';
        if (strip) i++;
        while (text[i] === ' ' || text[i] === '\t') i++;
        let delim = '';
        if (text[i] === "'" || text[i] === '"') {
          const e = text.indexOf(text[i], i + 1);
          delim = text.slice(i + 1, e < 0 ? n : e);
          i = e < 0 ? n : e + 1;
        } else {
          const m = /^[^\s;|&<>()]+/.exec(text.slice(i));
          delim = m ? m[0] : '';
          i += delim.length;
          delim = delim.replace(/[\\"']/g, '');
        }
        const h = { delim, strip, body: null, closed: false };
        here.push(h);
        if (delim) waiting.push(h);
        continue;
      }
      if (text[i] === '>') i++;
      if (text[i] === '&') {
        i++;
        while (i < n && /[\d-]/.test(text[i])) i++;
        continue;
      }
      if (text[i] === '|') i++;
      pending = c === '>' ? 'write' : 'read';
      pendingFd = fd;
      continue;
    }
    if (c === '$' && text[i + 1] === '(') {
      const end = closeOf(text, i + 1, '(', ')', dialect);
      if (end >= n) unclosed();
      sub(text.slice(i + 2, end), '$( )');
      addSub(text.slice(i + 2, end));
      i = end + 1;
      continue;
    }
    if (c === '`' && dialect === 'posix') {
      let end = text.indexOf('`', i + 1);
      // no closing ` anywhere after it: PowerShell's escape (Claude Code's PowerShell commands are read as sh: `$, `n),
      // a character as it is. sh can't run such a line (no closing `), so no command hides behind it
      if (end < 0) {
        add(c, '');
        i++;
        continue;
      }
      sub(text.slice(i + 1, end), '` `');
      addSub(text.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    if (c === '(') {
      const end = closeOf(text, i, '(', ')', dialect);
      if (end >= n) unclosed();
      sub(text.slice(i + 1, end), '( )');
      addSub(text.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    if (c === '{') {
      if (cur && /\$$/.test(cur.text)) {
        // ${VAR}
        const end = text.indexOf('}', i);
        const seg = text.slice(i, end < 0 ? n : end + 1);
        add(seg);
        i = end < 0 ? n : end + 1;
        continue;
      }
      if (text[i + 1] === '}') {
        add('{}');
        i += 2;
        continue;
      }
      const end = closeOf(text, i, '{', '}', dialect);
      if (end >= n) unclosed();
      sub(text.slice(i + 1, end), '{ }');
      addSub(text.slice(i + 1, end));
      cur.blocks = (cur.blocks || 0) + 1; // a group or a PowerShell script block, not a $( ) output
      i = end + 1;
      continue;
    }
    if (c === ')' || c === '}') {
      flush();
      i++;
      continue;
    }
    if (c === '@' && (text[i + 1] === "'" || text[i + 1] === '"')) {
      // PowerShell here-string (@' ... '@ or @" ... "@): body runs until a closing '@ / "@ at start of a line
      const q = text[i + 1];
      const nl = /^[ \t]*\r?\n/.exec(text.slice(i + 2));
      if (nl) {
        word();
        cur.quoted = true;
        const bodyStart = i + 2 + nl[0].length;
        const closeRe = new RegExp(`(?:^|\\r?\\n)${q}@(?=$|[\\s;|&)<>])`);
        const tail = text.slice(bodyStart);
        const m = closeRe.exec(tail);
        if (!m) {
          unclosed();
          add(tail);
          i = n;
        } else {
          const body = tail.slice(0, m.index);
          if (q === '"') {
            for (let k = 0; k < body.length; k++) {
              if (body[k] === '$' && body[k + 1] === '(') {
                const end = closeOf(body, k + 1, '(', ')', dialect);
                if (end >= body.length) unclosed();
                sub(body.slice(k + 2, end), '$( )');
                k = end;
              }
            }
          }
          add(body);
          i = bodyStart + m.index + m[0].length;
        }
        continue;
      }
    }
    if (c === '"') {
      word();
      cur.quoted = true;
      i++;
      while (i < n) {
        const ch = text[i];
        if (ch === '"') {
          if (isPs && text[i + 1] === '"') {
            add('""', '"');
            i += 2;
            continue;
          }
          break;
        }
        if (dialect === 'posix' && ch === '\\' && i + 1 < n) {
          add(ch + text[i + 1], text[i + 1]);
          i += 2;
        } else if (isPs && ch === '`' && i + 1 < n) {
          add(ch + text[i + 1], text[i + 1]);
          i += 2;
        } else if ((dialect === 'posix' || isPs) && ch === '$' && text[i + 1] === '(') {
          const end = closeOf(text, i + 1, '(', ')', dialect);
          sub(text.slice(i + 2, end), '$( )');
          addSub(text.slice(i + 2, end));
          i = end + 1;
        } else if (dialect === 'posix' && ch === '`' && text.indexOf('`', i + 1) < 0) {
          // (no closing ` after it: PowerShell's escape, "`$" — as above)
          add(ch, '');
          i++;
        } else if (dialect === 'posix' && ch === '`') {
          const end = text.indexOf('`', i + 1);
          sub(text.slice(i + 1, end), '` `');
          addSub(text.slice(i + 1, end));
          i = end + 1;
        } else {
          // a variable of the session's: its value (knownVarAt)
          const v = ch === '$' || ch === '%' ? knownVarAt(i, true) : null;
          if (v) {
            add(v.value);
            i += v.len;
            continue;
          }
          add(ch, ch === '`' ? '' : ch);
          i++;
        }
      }
      if (i >= n) unclosed();
      i++;
      continue;
    }
    if (c === "'" && (dialect === 'posix' || isPs)) {
      word();
      cur.quoted = true;
      if (isPs) {
        i++;
        while (i < n) {
          if (text[i] === "'") {
            if (text[i + 1] === "'") {
              add("'");
              i += 2;
              continue;
            }
            break;
          }
          add(text[i++]);
        }
        if (i >= n) unclosed();
        i++;
      } else {
        const end = text.indexOf("'", i + 1);
        if (end < 0) unclosed();
        add(text.slice(i + 1, end < 0 ? n : end));
        i = end < 0 ? n : end + 1;
      }
      continue;
    }
    if (c === '\\' && dialect === 'posix' && i + 1 < n) {
      add(c + text[i + 1], text[i + 1]);
      i += 2;
      continue;
    }
    if (c === '^' && dialect === 'cmd' && i + 1 < n) {
      add(text[i + 1]);
      i += 2;
      continue;
    }
    if (c === '`' && isPs && i + 1 < n) {
      add(c + text[i + 1], text[i + 1]); // PowerShell escape outside quotes
      i += 2;
      continue;
    }
    if (c === '`' && dialect === 'cmd') {
      add(c, ''); // PowerShell's escape
      i++;
      continue;
    }
    // a variable of the session's: its value (knownVarAt)
    const v = c === '$' || c === '%' ? knownVarAt(i, false) : null;
    if (v) {
      add(v.value);
      i += v.len;
      continue;
    }
    if (c === "'" && dialect === 'cmd') psq = !psq;
    add(c);
    i++;
  }
  finish(n);
  // a heredoc's body: data (cat > notes.md <<EOF, git commit -F - <<EOF) is not read as commands or places; a shell's
  // commands (bash <<EOF, cat <<EOF | sh) are read as commands; code (node - <<EOF, python <<EOF) as code given as
  // text; the rest (git apply, a script that reads its input, a heredoc inside $( ) or bash -c, no end word) as text,
  // and its lines as commands too
  const heredocOf = (h, k) => {
    const at = cmds[k].cwd;
    const deeper = (via) => ({ depth: env.depth + 1, cwd: at, via: [...env.via, via], line: env.line });
    if (!h.closed) {
      out.opaque.push({ text: h.body || text, via: env.via, heredoc: true });
      if (h.body) parse(h.body, 'posix', deeper('<<'), out);
      return;
    }
    let reader = null;
    for (let j = k; j < cmds.length && (j === k || cmds[j].piped); j++) {
      const kind = stdinKind(consumerOf(out.units.slice(cmds[j].from, cmds[j].to), env.via.length));
      if (kind.what !== 'data') {
        reader = kind;
        break;
      }
    }
    if (!reader && !env.via.length) return;
    // data inside $( ) or ` `: decided by the command that gets the output (parseCommand, outerHeredocs)
    if (!reader && ['$( )', '` `'].includes(env.via[env.via.length - 1])) return void out.subHere.push({ h, sub: text, env: deeper('<<') });
    if (reader && reader.what === 'shell') return parse(h.body, reader.dialect, deeper(`${reader.prog} <<`), out);
    if (reader && reader.what === 'code') return void out.opaque.push({ text: h.body, via: [...env.via, reader.prog], code: true, cwd: at, prog: reader.prog });
    out.opaque.push({ text: h.body, via: env.via, heredoc: true });
    parse(h.body, 'posix', deeper('<<'), out);
  };
  for (const h of waiting) h.closed = false; // no line after the command: no body
  cmds.forEach((cmd, k) => cmd.here.forEach((h) => heredocOf(h, k)));
}

// what a command's input goes to: the first unit that is a program of its own (not timeout 60 …, sudo, env A=1)
// and runs at the command's level (not inside $( ) or bash -c)
function consumerOf(units, base) {
  for (const u of units) {
    if (!(u.via || []).slice(base).every((v) => WRAPPERS.has(v) || WRAPPERS2.has(v))) continue;
    if (!u.prog || NOT_A_PROGRAM.test(u.prog)) continue;
    if (WRAPPERS.has(u.prog) || (u.args[0] && WRAPPERS2.has(`${u.prog} ${u.args[0].alt.toLowerCase()}`))) continue;
    return u;
  }
  return null;
}
// programs that read their input as data (they print it, count it, write it to a file …): a heredoc given to them is
// not commands
const STDIN_DATA = new Set(['cat', 'tee', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq', 'wc', 'base64', 'jq', 'yq', 'tr', 'cut', 'nl', 'tac', 'column', 'fold', 'fmt', 'xxd', 'od', 'hexdump', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'less', 'more', 'sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk', 'diff', 'cmp', 'iconv', 'dos2unix', 'unix2dos', 'gzip', 'gunzip', 'bzip2', 'xz', 'zstd', 'clip', 'pbcopy', 'xclip', 'xsel', 'set-clipboard', 'out-file', 'set-content', 'add-content', 'tee-object', 'write-output', 'echo', 'printf', 'true', ':']);
const GIT_STDIN_DATA = new Set(['commit', 'tag', 'notes', 'hash-object']);
// → { what: 'data' } | { what: 'shell', prog, dialect } | { what: 'code', prog } | { what: 'other' }
function stdinKind(u) {
  if (!u) return { what: 'data' };
  const p = u.prog;
  const plain = u.args.filter((w) => !isOptWord(w.alt));
  const dash = u.args.some((w) => w.alt === '-');
  if (SH.test(p) || p === 'cmd') {
    // bash <<EOF, bash -s, bash -: the shell reads its commands from the input; bash x.sh, bash -c "…": a script
    // that reads its input
    const own = !u.args.some((w) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w.alt)) && (!plain.length || dash || u.args.some((w) => w.alt === '-s'));
    return own ? { what: 'shell', prog: p, dialect: p === 'cmd' ? 'cmd' : 'posix' } : { what: 'other' };
  }
  if (p === 'pwsh' || p === 'powershell') {
    const c = u.args.findIndex((w) => PWSH_COMMAND.test(w.alt));
    const own = c >= 0 ? !!u.args[c + 1] && u.args[c + 1].alt === '-' : !plain.length && !u.args.some((w) => /^[-/](f|file)$/i.test(w.alt));
    return own ? { what: 'shell', prog: p, dialect: 'pwsh' } : { what: 'other' };
  }
  if (RUNNERS.test(p)) return !codeTexts(p, u.args).length && (!plain.length || dash) ? { what: 'code', prog: p } : { what: 'other' };
  if (p === 'git') {
    const sub = u.args.find((w) => !isOptWord(w.alt));
    return sub && GIT_STDIN_DATA.has(sub.alt.toLowerCase()) ? { what: 'data' } : { what: 'other' };
  }
  return STDIN_DATA.has(p) || STDIN_DATA.has(GROUP_OF.get(p) || '') ? { what: 'data' } : { what: 'other' };
}

function pushUnit(out, unit) {
  if (out.units.length < MAX_UNITS && unit.progs.size && ![...unit.progs].every((p) => !p || p.includes(NUL))) out.units.push(unit);
}

function makeUnit(ws, redirects, src, env) {
  const progs = new Set([progNameOf(ws[0].text), progNameOf(ws[0].alt)].filter(Boolean));
  // first: the program word as written ($c: a command held in a variable)
  return { progs, prog: progNameOf(ws[0].alt) || progNameOf(ws[0].text), first: ws[0].text, firstQuoted: !!ws[0].quoted, args: ws.slice(1), redirects, src, cwd: env.cwd, via: env.via, piped: !!env.piped, pipeFrom: env.pipeFrom || [], callOp: !!env.callOp };
}

// the variables a command gives a value to (the home skills' guard, commandWrites): S=…, a for loop's name,
// export / declare / local / set, PowerShell's $S = … → { names, vals, src } (src: the words that give it; vals: each
// name's value as { text, alt } with a command's output shown as $( ), or null when it is not one word)
const DECLARES = new Set(['export', 'declare', 'local', 'typeset', 'readonly', 'set']);
const PS_ASSIGN = /^\$[A-Za-z_][A-Za-z0-9_]*$/;
const PS_ASSIGN_EQ = /^\$[A-Za-z_][A-Za-z0-9_]*=(?![=~])/;
const assignName = (w) => w.split('=')[0];
const subShown = (t) => String(t).split(NUL).join('$( )');
const assignValue = (w) => ({ text: subShown(w.text.slice(w.text.indexOf('=') + 1)), alt: subShown(w.alt.slice(w.alt.indexOf('=') + 1)) });
const wordValue = (w) => ({ text: subShown(w.text), alt: subShown(w.alt) });
// a variable in a word: $S, ${S} (sh, PowerShell); %S% only for cmd.exe (in sh, date +%H:%M:%S has none)
const hasVarIn = (s, dialect) => (dialect === 'cmd' ? hasVarText(s) : /\$/.test(String(s || '')));
const VAR_NAMES = /\$\{?([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/g;

// one simple command → its unit (and the units inside it); returns the folder the next command runs in
function emitCommand(words, redirects, src, dialect, env, out) {
  let ws = words;
  // how deep the line's own shell is inside if / while / until / for / case (an assignment there may not run)
  const top = (dialect === 'posix' || dialect === 'pwsh') && !(env.via || []).length;
  while (ws.length && !ws[0].quoted && SH_LEAD.test(ws[0].alt)) {
    if (top && /^(if|while|until)$/.test(ws[0].alt)) out.nest = (out.nest || 0) + 1;
    ws = ws.slice(1);
  }
  // PowerShell's param(...) at a script block's start ({ param($f) Set-Content $f 'x' }) names its parameters: the
  // command is what follows (read as one word with the ( ), it was a program name with its output in it, and dropped)
  if (ws.length && !ws[0].quoted && /^param\u0000?$/i.test(ws[0].text)) ws = ws.slice(ws[0].text.length === 5 && ws[1] && ws[1].text === NUL ? 2 : 1);
  if (!ws.length) {
    const only = { progs: new Set(), prog: '', args: [], redirects, src, cwd: env.cwd, via: env.via };
    if (redirects.length) out.units.push(only);
    if (redirects.some((r) => r.mode === 'write' && !NULL_DEVICE.test(r.word.alt) && hasVarIn(r.word.text, dialect))) out.opaque.push({ text: src, via: env.via, line: true, unit: only });
    return env.cwd;
  }
  const first = ws[0].alt.toLowerCase();
  if (!ws[0].quoted && first === 'foreach' && ws[1] && ws[1].subs && ws[1].subs.length) {
    // PowerShell: foreach ($f in $F) { ... }
    const m = /^\s*\$([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([\s\S]+)$/i.exec(ws[1].subs[0]);
    if (m) out.assigns.push({ names: [m[1]], vals: [null], src: `foreach (${ws[1].subs[0]})`, ...assignAt(dialect, env, out), ps: true });
    if (redirects.length) out.units.push({ progs: new Set(), prog: '', args: [], redirects, src, cwd: env.cwd, via: env.via });
    return env.cwd;
  }
  const caseKeyword = first === 'case' || first === 'esac';
  if (!ws[0].quoted && (!caseKeyword || dialect !== 'posix' || ws[0].text === first) && (SH_END.test(first) || first === 'for' || first === 'select' || first === 'case')) {
    if ((first === 'for' || first === 'select') && ws[1]) {
      // for f in a b c: f gets each word after "in" (no "in": the script's arguments, not known here)
      const at = ws.findIndex((w, k) => k >= 2 && w.alt === 'in');
      const list = at >= 0 ? ws.slice(at + 1) : [];
      if (list.length) for (const w of list) out.assigns.push({ names: [ws[1].alt], vals: [wordValue(w)], src, ...assignAt(dialect, env, out) });
      else out.assigns.push({ names: [ws[1].alt], vals: [null], src, ...assignAt(dialect, env, out) });
    }
    if (top) out.nest = Math.max(0, (out.nest || 0) + (SH_END.test(first) ? -1 : 1));
    if (redirects.length) out.units.push({ progs: new Set(), prog: '', args: [], redirects, src, cwd: env.cwd, via: env.via });
    return env.cwd;
  }
  if (dialect === 'cmd' && (first === 'if' || first === 'for')) {
    // cmd.exe's if / for: the command comes after a condition; every word may start it
    out.opaque.push({ text: src, via: env.via });
    for (let k = 1; k < ws.length && k < 12; k++) if (!isOptWord(ws[k].alt)) pushUnit(out, makeUnit(ws.slice(k), redirects, src, { ...env, via: [...env.via, first] }));
    return env.cwd;
  }
  let k = 0;
  while (k < ws.length - 1 && ASSIGN.test(ws[k].alt)) k++;
  if (ASSIGN.test(ws[k].alt) && k === ws.length - 1) {
    out.assigns.push({ names: ws.map((w) => assignName(w.alt)), vals: ws.map(assignValue), src, ...assignAt(dialect, env, out) });
    return env.cwd; // only assignments
  }
  // S=x cmd: the value is for that one command only
  if (k) out.assigns.push({ names: ws.slice(0, k).map((w) => assignName(w.alt)), vals: ws.slice(0, k).map(assignValue), src, ...assignAt(dialect, env, out), sure: false });
  ws = ws.slice(k);
  const unit = makeUnit(ws, redirects, src, env);
  if (!ws[0].quoted && unit.prog === 'function' && ws[1]) {
    // PowerShell / POSIX function declaration: function Size($p) { ... } (body commands are parsed as units)
    const fn = ws[1].alt.replace(/\u0000.*$/, '').replace(/\(.*/, '').toLowerCase();
    if (/^[a-z_][\w-]*$/i.test(fn)) out.funcs.add(fn);
    unit.funcDecl = true;
  }
  if (DECLARES.has(unit.prog)) {
    const given = unit.args.filter((w) => ASSIGN.test(w.alt));
    if (given.length) out.assigns.push({ names: given.map((w) => assignName(w.alt)), vals: given.map(assignValue), src, ...assignAt(dialect, env, out) });
  }
  if (unit.prog === 'read') {
    // POSIX `read [-r] [-p prompt] var1 var2`: variables filled from stdin (pipeFrom carries upstream taint)
    const names = [];
    for (let j = 0; j < unit.args.length; j++) {
      const a = unit.args[j].alt;
      if (/^-[pdtunN]$/.test(a)) {
        j++;
        continue;
      }
      if (a === '-a' && unit.args[j + 1]) {
        const nm = unit.args[++j].alt;
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(nm)) names.push(nm);
        continue;
      }
      if (/^-/.test(a)) continue;
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(a)) names.push(a);
    }
    if (names.length) {
      const pipeSrc = [...(env.pipeFrom || []), src].join(' | ');
      out.assigns.push({ names, vals: names.map(() => null), src: pipeSrc, ...assignAt(dialect, env, out), sure: false });
    }
  }
  // PowerShell's $S = … or $S=…: a value given, not a program run (its right side's commands are units of their own)
  if (PS_ASSIGN.test(ws[0].alt) && ws[1] && ws[1].alt === '=') {
    unit.assign = true;
    // (ps: PowerShell's \ is no escape: its value is the text as written, "$M\m1\repo". block: the value is a script
    // block, $get = { param($f) Get-Content $f }: its commands are units of their own, read here)
    const block = ws.length === 3 && ws[2].text === NUL && ws[2].blocks === 1;
    out.assigns.push({ names: [ws[0].alt.slice(1)], vals: [ws.length === 3 ? wordValue(ws[2]) : null], src, ...assignAt(dialect, env, out), ps: true, ...(block ? { block: true } : {}) });
  } else if (PS_ASSIGN_EQ.test(src) && PS_ASSIGN_EQ.test(ws[0].alt)) {
    unit.assign = true;
    const nm = ws[0].alt.slice(1, ws[0].alt.indexOf('='));
    const eq = ws[0].text.indexOf('=');
    const block = ws.length === 1 && ws[0].text.slice(eq + 1) === NUL && ws[0].blocks === 1;
    out.assigns.push({ names: [nm], vals: [ws.length === 1 ? assignValue(ws[0]) : null], src, ...assignAt(dialect, env, out), ps: true, ...(block ? { block: true } : {}) });
  }
  // git -C $r / --git-dir / --work-tree: resolve variables given a sure value before this git unit (followVars)
  if (out.followVars && unit.prog === 'git') {
    const a = unit.args;
    let j = 0;
    while (j < a.length && isOptWord(a[j].alt)) {
      const w = a[j].alt;
      if (w === '-C' || /^--(git-dir|work-tree)(=|$)/.test(w)) {
        const eq = w.indexOf('=');
        if (eq > 0 && /^--/.test(w)) {
          const valWord = { text: a[j].text.slice(a[j].text.indexOf('=') + 1), alt: w.slice(eq + 1) };
          const resolved = givenHere(valWord, dialect, env, out);
          if (resolved) (unit.gitVals = unit.gitVals || new Map()).set(j, resolved);
          j++;
        } else {
          if (a[j + 1]) {
            const resolved = givenHere(a[j + 1], dialect, env, out);
            if (resolved) (unit.gitVals = unit.gitVals || new Map()).set(j + 1, resolved);
          }
          j += 2;
        }
      } else j += GIT_VALUES.test(w) ? 2 : 1;
    }
  }
  pushUnit(out, unit);
  const descended = descend(unit, ws, dialect, env, out);
  // Scope line-level opaque text to units whose program is a variable, or whose write targets / write redirects hold
  // a variable. Shell wrappers already parsed by descend() do not emit an outer opaque blob.
  const varWord = (w) => hasVarIn(w.text, dialect);
  const rw = rightOf(unit);
  const progVar = varWord(ws[0]) && !unit.assign && !(dialect === 'pwsh' && !unit.callOp && /^\$/.test(ws[0].text));
  const writeVar = !descended && unitWriteTargets(rw, { includeGenericOut: true, placeWord }).targets.some((t) => varWord(t.word));
  const redirVar = redirects.some((r) => r.mode === 'write' && !NULL_DEVICE.test(r.word.alt) && varWord(r.word));
  if (progVar || writeVar || redirVar) out.opaque.push({ text: src, via: env.via, line: true, unit });
  if (POPD.has(unit.prog)) return env.dirs && env.dirs.length ? env.dirs.pop() : null;
  if (CD.has(unit.prog)) {
    if (PUSHD.has(unit.prog) && env.dirs) env.dirs.push(env.cwd);
    const rest = unit.args.filter((w) => !/^(\/d|-L|-P|--|-Path|-LiteralPath)$/i.test(w.alt));
    if (!rest.length) return PUSHD.has(unit.prog) ? null : os.homedir();
    if (rest.length > 1) return null;
    const p = placeWord(rest[0].text, env.cwd) || placeWord(givenHere(rest[0], dialect, env, out), env.cwd);
    return p || null;
  }
  return env.cwd;
}

// where an assignment was read (dialect) and whether it always runs before what comes after it in the line (sure):
// in the line's own shell (not inside ( ), $( ), bash -c, eval …), not inside if / while / until / for / case, not
// piped (a | b runs in subshells) or sent to the background (&), and first in the line, after ; or a new line, or
// after && (chain: then only for a cd in the same && chain: false && S=/x; cd $S runs cd without S)
const assignAt = (dialect, env, out) => {
  const [before, after] = env.sep || ['?', '?'];
  // (cmd.exe's single & runs the next command after this one, as ; does: not the background)
  const sure = !(env.via || []).length && !out.nest && ['start', ';', '\n', '&', '&&'].includes(before) && !['|', ...(dialect === 'cmd' ? [] : ['&'])].includes(after);
  return { dialect, sure, chain: before === '&&' ? out.chain || 0 : null };
};
// the separator at text[k] after a simple command (parse's finish)
const sepAt = (text, k) => {
  const c = text[k];
  if (c === undefined) return 'end';
  if (c === '&') return text[k + 1] === '&' ? '&&' : '&';
  if (c === '|') return text[k + 1] === '|' ? '||' : '|';
  return c === ';' ? ';' : '\n';
};
// a folder cd is given through variables this line gave a value before it (S=/c/x/scratch && …; cd $S/g1/after):
// the folder with the values put in, or null. Only when asked (parseCommand's followVars: the home skills' guard),
// only sh's $S and ${S}, with cd in the line's own shell or a subshell. Each variable: the line gives it one value,
// one plain word (no $, %, `, a command's output or a glob), with an assignment that always runs (assignAt: not
// S=x cmd, not after || or inside if …), before this cd; and the line names it nowhere else than that assignment
// and $S / ${S} (not read S, for S in a b, S+=…, ${S:-…}, unset S, a second S= or $S = …; names are compared
// without case, as PowerShell does). Not when the line runs source, . or eval (they can give any value).
const SUBSHELLS = new Set(['( )', '{ }', '$( )', '` `']);
const RUNS_OTHER = /(^|[;&|({\n]\s*|\b(then|do|else)\s+)(source|eval|\.)\s/;
function givenHere(word, dialect, env, out) {
  const text = String(word.text || '');
  if (!out.followVars || (dialect !== 'posix' && dialect !== 'pwsh') || !text.includes('$') || text.includes(NUL)) return null;
  // a word whose \ sh would take away ("$R\sub"): only with PowerShell's variables ($R = …), where \ is no escape
  if (text !== word.alt) {
    const names = [...text.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1].toLowerCase());
    if (!names.every((n) => (out.assigns || []).some((a) => a.ps && a.names.some((x) => x.toLowerCase() === n)))) return null;
  }
  if (!(env.via || []).every((v) => SUBSHELLS.has(v))) return null;
  const line = String(env.line || '');
  if (RUNS_OTHER.test(line)) return null;
  let known = true;
  const put = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
    const v = valueGiven(a || b, line, out);
    if (v == null) known = false;
    return v == null ? '' : v;
  });
  return known && !put.includes('$') ? put : null;
}
// (the name counted as a word of a command only: the m of "git commit -m" is not the variable M)
function valueGiven(name, line, out, depth = 0) {
  const count = (re) => (line.match(new RegExp(re, 'gi')) || []).length;
  const lead = '(?:^|[\\s;&|({])';
  const ps = count(`\\$${name}\\s*=(?![=~])`);
  const sets = count(`${lead}(?:(?:export|set|local|declare|typeset|readonly)\\s+)?${name}=`) + ps;
  const other = count(`${lead}${name}(?=$|[\\s;&|)}])`) + count(`${lead}${name}\\+=`) + count(`\\$\\{${name}[^}\\w]`);
  if (sets !== 1 || other) return null;
  const low = name.toLowerCase();
  const recs = (out.assigns || []).filter((a) => (a.dialect === 'posix' || a.dialect === 'pwsh') && a.names.some((x) => x.toLowerCase() === low));
  if (recs.length !== 1 || !recs[0].sure || (recs[0].chain != null && recs[0].chain !== (out.chain || 0))) return null;
  const v = recs[0].vals[recs[0].names.findIndex((x) => x.toLowerCase() === low)];
  // (PowerShell's value is its text: there \ is no escape)
  if (!v || !v.text || (!recs[0].ps && v.text !== v.alt) || /[%`*?[\]\u0000]/.test(v.text)) return null;
  if (!v.text.includes('$')) return v.text;
  // a value with variables of its own ($R = "$M\m1\repo"): each put in when it is sure too (3 deep at most)
  if (depth >= 3) return null;
  let known = true;
  const put = v.text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
    const x = valueGiven(a || b, line, out, depth + 1);
    if (x == null) known = false;
    return x == null ? '' : x;
  });
  return known && !put.includes('$') ? put : null;
}

// the units inside a unit: what a program in front runs, a shell's script, code given as text
function descend(unit, ws, dialect, env, out) {
  const name = unit.prog;
  const args = unit.args;
  const deeper = (via) => ({ ...env, depth: env.depth + 1, via: [...env.via, via] });
  const fromEach = (from, via) => {
    let n = 0;
    for (let k = from; k < args.length && n < 6; k++) {
      if (isOptWord(args[k].alt)) continue;
      pushUnit(out, makeUnit(args.slice(k), [], unit.src, deeper(via)));
      descend(makeUnit(args.slice(k), [], unit.src, deeper(via)), args.slice(k), dialect, deeper(via), out);
      n++;
    }
  };
  const restText = (from) => args.slice(from).map((w) => w.text).join(' ');
  const two = args.length ? `${name} ${args[0].alt.toLowerCase()}` : '';
  if (env.depth > MAX_DEPTH) return false;
  if (WRAPPERS2.has(two)) {
    fromEach(1, two);
    return false;
  }
  if (WRAPPERS.has(name)) {
    if (name === 'watch') parse(restText(0), 'posix', deeper('watch'), out);
    fromEach(0, name);
    return false;
  }
  if (name === 'find') {
    const at = args.findIndex((w) => /^-(exec|execdir|ok|okdir)$/.test(w.alt));
    if (at >= 0) fromEach(at + 1, 'find -exec');
    return false;
  }
  if (SH.test(name)) {
    const c = args.findIndex((w) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w.alt));
    if (c >= 0 && c + 1 < args.length) {
      parse(args[c + 1].text, 'posix', deeper(`${name} -c`), out);
      return true;
    }
    return false;
  }
  if (name === 'cmd') {
    const c = args.findIndex((w) => /^\/\/?[ck]$/i.test(w.alt));
    if (c >= 0) {
      parse(restText(c + 1), 'cmd', deeper('cmd /c'), out);
      return true;
    }
    return false;
  }
  if (name === 'powershell' || name === 'pwsh') {
    const e = args.findIndex((w) => PWSH_ENCODED.test(w.alt));
    if (e >= 0 && e + 1 < args.length) {
      let code = '';
      try {
        code = Buffer.from(args[e + 1].alt, 'base64').toString('utf16le');
      } catch {
        code = '';
      }
      if (code) {
        parse(code, 'pwsh', deeper(`${name} -EncodedCommand`), out);
        return true;
      }
      return false;
    }
    const c = args.findIndex((w) => PWSH_COMMAND.test(w.alt));
    if (c >= 0) {
      parse(restText(c + 1), 'pwsh', deeper(`${name} -Command`), out);
      return true;
    }
    const plain = args.findIndex((w) => !isOptWord(w.alt));
    if (plain >= 0 && name === 'powershell') {
      parse(restText(plain), 'pwsh', deeper(name), out);
      return true;
    }
    return false;
  }
  if (name === 'eval') {
    parse(restText(0), 'posix', deeper('eval'), out);
    return true;
  }
  if (name === 'iex' || name === 'invoke-expression') {
    parse(restText(0), 'pwsh', deeper(name), out);
    return true;
  }
  if (name === 'runas') {
    const last = args.filter((w) => !isOptWord(w.alt)).pop();
    if (last) {
      parse(last.text, 'cmd', deeper('runas'), out);
      return true;
    }
    return false;
  }
  if (name === 'ssh') {
    const host = args.findIndex((w) => !isOptWord(w.alt));
    if (host >= 0 && host + 1 < args.length) {
      parse(restText(host + 1), 'posix', deeper('ssh'), out);
      return true;
    }
    return false;
  }
  for (const code of codeTexts(name, args)) out.opaque.push({ text: code, via: [...env.via, name], code: true, cwd: env.cwd, prog: name });
  return false;
}

// → { units, opaque: [{ text, via, line? (the whole line: a variable among a program's words), code? (node -e …),
// heredoc? }], assigns: [{ names, vals, src }] }
// followVars: cd to a variable this line gave one plain value before it is followed (givenHere). Only the home
// skills' guard asks for it; the fence and the prohibitions keep such a folder not known
// vars: the folders Crunch Code gave the session's commands in their environment (op.vars, SESSION_ENV): read as
// their values where the shell puts them in (knownVarAt)
export function parseCommand(command, dialect = 'both', cwd = null, { followVars = false, vars = null } = {}) {
  const line = String(command || '');
  // (a line that gives a variable named env a value: sh would read $env:X as that value and ":X")
  const envAssigned = /(^|[^\w$-])env\s*=|\$env\s*=/i.test(line);
  const out = { units: [], opaque: [], assigns: [], funcs: new Set(), subHere: [], followVars, vars: sessionVars(vars), envAssigned };
  parse(line, dialect === 'posix' || dialect === 'cmd' || dialect === 'pwsh' ? dialect : 'both', { depth: 0, cwd: cwd ? path.resolve(cwd) : null, via: [], line }, out);
  // a heredoc given to cat inside $( ): its text is the $( )'s output. Data when every command that gets it neither
  // writes nor executes it (git commit -m "$(cat <<'EOF' …)", echo "$(…)"); else (rm "$(cat <<EOF …)", bash -c "$(…)")
  // read as text, and its lines as commands too
  const executesSub = (u) => isWriteUnit(u, { includeGenericOut: true, placeWord }) || SH.test(u.prog) || RUNNERS.test(u.prog) || u.prog === 'eval' || u.prog === 'iex' || u.prog === 'invoke-expression';
  for (const e of out.subHere) {
    const holders = out.units.filter((u) => u.args.some((w) => (w.subs || []).includes(e.sub)));
    if (holders.length && holders.every((u) => !executesSub(u))) continue;
    out.opaque.push({ text: e.h.body, via: e.env.via, heredoc: true });
    parse(e.h.body, 'posix', e.env, out);
  }
  delete out.subHere;
  // a command with a variable (line): its text, and the commands that give its variables a value
  for (const o of out.opaque) {
    if (!o.line) continue;
    const names = new Set([...o.text.matchAll(VAR_NAMES)].map((m) => m[1] || m[2]));
    const given = out.assigns.filter((a) => a.names.some((nm) => names.has(nm))).map((a) => a.src);
    o.text = [...new Set([o.text, ...given])].join('\n');
  }
  return out;
}

// ── paths ───────────────────────────────────────────────────────────────
// The path shapes match the same on every OS: case never counts and \ is /. On Linux this also stops a file whose
// name differs only in case (AGENTS.MD next to AGENTS.md): matching more is the safe side for a prohibition.
const slashes = (s) => String(s).replace(/\\+/g, '/');

// a path written in a command → its absolute path, or null (a variable, or relative with no known folder)
export function placeWord(word, cwd) {
  let s = String(word || '').replace(new RegExp(NUL, 'g'), '');
  if (!s || hasVarText(s) || s === '-') return null;
  // Git Bash writes C:\Users\… as /c/Users/…: only Windows reads it that way (elsewhere /c is a real folder)
  if (WIN) {
    const m = /^\/([a-zA-Z])(?=\/|$)/.exec(s);
    if (m) s = `${m[1]}:${s.slice(2) || '/'}`;
  }
  if (s === '~' || /^~[\\/]/.test(s)) s = path.join(os.homedir(), s.slice(1));
  s = slashes(s);
  if (path.isAbsolute(s) || /^[A-Za-z]:\//.test(s)) return path.resolve(s);
  return cwd ? path.resolve(cwd, s) : null;
}

const ABS_PATTERN = /^([A-Za-z]:\/|\/|~\/)/;
function patternRe(pat) {
  let re = '';
  const s = pat;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '*' && s[k + 1] === '*') {
      if (s[k + 2] === '/') {
        re += '(?:.*/)?';
        k += 2;
      } else {
        re += '.*';
        k += 1;
      }
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}(?:/.*)?$`, 'i'); // case never counts, on any OS
}

// does the absolute path abs (or, with no folder known, a relative rel) fall under the path shape?
export function pathMatches(pattern, abs, root, rel = null) {
  let pat = slashes(String(pattern || '').trim()).replace(/^\.\//, '');
  if (!pat) return false;
  if (pat.startsWith('~/')) pat = slashes(path.join(os.homedir(), pat.slice(2)));
  const nameOnly = !pat.replace(/\/+$/, '').includes('/');
  const re = patternRe(pat.replace(/\/+$/, ''));
  if (abs) {
    const a = slashes(path.resolve(abs));
    if (ABS_PATTERN.test(pat)) return re.test(a);
    const inside = root ? slashes(path.relative(root, abs)) : null;
    const within = inside != null && inside !== '' && !inside.startsWith('../') && !path.isAbsolute(inside) && inside !== '..';
    if (nameOnly) {
      const segs = within ? inside.split('/') : [a.split('/').pop()];
      return segs.some((seg) => re.test(seg));
    }
    return within && re.test(inside);
  }
  if (rel != null) {
    const r = slashes(rel).replace(/^(\.\.?\/)+/, '');
    if (nameOnly) return r.split('/').some((seg) => re.test(seg));
    if (ABS_PATTERN.test(pat)) return false;
    return re.test(r);
  }
  return false;
}

// the fixed part of a path shape, to look for in text that can't be read (AGENTS.md, .crunch-code/prohibitions.json)
function anchorOf(pattern) {
  const pat = slashes(String(pattern || '').trim()).replace(/^\.\//, '').replace(/^(\*\*\/)+/, '');
  const lit = pat.split(/[*?]/)[0];
  return lit.length >= 3 ? lit.toLowerCase() : null;
}
function textHasAnchor(text, anchor, whole) {
  const t = slashes(String(text || '')).toLowerCase();
  let at = t.indexOf(anchor);
  while (at >= 0) {
    const after = t[at + anchor.length];
    if (!whole || after === undefined || !/[\w.-]/.test(after)) return true;
    at = t.indexOf(anchor, at + 1);
  }
  return false;
}

// the words of a program's arguments that are code given as text, not files (codeTexts: sed -i 's/AGENTS.md/x/'
// README.md, perl -pi -e '…' f, node -e '…'): the script word, and an option word that holds it (--expression=…)
function codeWords(name, args) {
  const row = CODE_OPTS.find(([p]) => p.test(name));
  const out = new Set();
  if (!row) return out;
  for (let k = 0; k < args.length; k++) {
    if (!row[1].test(args[k].alt)) continue;
    if (args[k].alt.indexOf('=') > 0 && /^--/.test(args[k].alt)) out.add(args[k]);
    else if (k + 1 < args.length) out.add(args[++k]);
  }
  if (!out.size && /^(sed|gsed|awk|gawk|mawk|nawk)$/.test(name) && !args.some((w) => /^(-f|--file)/.test(w.alt))) {
    for (let k = 0; k < args.length; k++) {
      if (/^(-F|-v|--assign|--field-separator|-l)$/.test(args[k].alt)) k++;
      else if (!/^-/.test(args[k].alt)) {
        out.add(args[k]);
        break;
      }
    }
  }
  return out;
}

// Whitelist-based path classification (delegated to server/write-cmds.js unitWriteTargets).
// skipCode (matchOperation): exclude inline code arguments from read candidates.
function pathWords(unit, { skipCode = false } = {}) {
  const { targets, reads } = unitWriteTargets(unit, { includeGenericOut: true, placeWord });
  const code = skipCode && unit.prog ? codeWords(unit.prog, unit.args) : new Set();
  const out = [];
  for (const t of targets) out.push({ word: t.word, write: true, redirect: t.kind === 'redirect', from: t.from });
  for (const r of reads) if (!code.has(r.word)) out.push({ word: r.word, write: false, redirect: false });
  return out;
}

// ── the paths a command writes (the home skills' guard, server/skills/guard.js) ──
// Whitelist-based write extraction (unitWriteTargets). Exported both as commandWritesFromParsed(parsed, cwd)
// so future crunch-sh Phase 1B AST output ({ units, opaque, assigns }) plugs in directly, and as commandWrites().
const DIR_OPTION = /^(-C|--git-dir|--work-tree|--cwd|--directory|--prefix|--root|-WorkingDirectory|-wd)(=|$)/i;
const RUNNERS = /^(node|nodejs|deno|bun|python[\d.]*|py|pythonw|ruby|perl|php|bash|sh|zsh|dash|ksh|fish|pwsh|powershell|tsx|ts-node)$/;
const VAR_ONLY = /^"?(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[^%\s]+%)"?$/;
const NOT_A_PROGRAM = /^[\d.]+[smhd]?$|=|^-/;
const BLOCK_TAKERS = new Set(['foreach-object', '%', 'where-object', '?', 'sort-object', 'group-object', 'select-object', 'measure-object', 'invoke-command', 'icm', 'start-job', 'start-threadjob', 'measure-command', 'trace-command', 'foreach', 'where']);

export function commandWritesFromParsed(parsed, cwd = null) {
  const paths = [];
  const rels = [];
  const varWords = [];
  const varProgs = [];
  const fed = [];
  const blockCalls = [];
  const cdTargets = [];
  const words = [];
  const led = new Set(); // a program in front whose real program was taken already: its later units are that one's words
  for (const u of parsed.units || []) {
    if (u.assign || u.funcDecl) continue;
    if (CD.has(u.prog)) {
      const rest = (u.args || []).filter((w) => !/^(\/d|-L|-P|--|-Path|-LiteralPath)$/i.test(w.alt));
      if (rest.length === 1) {
        const t = rest[0].text;
        if (t.includes(NUL) || hasVarText(t)) cdTargets.push({ text: subShown(t), cwd: u.cwd, via: u.via || [] });
      }
    }
    // cd and a program in front change no file themselves; their redirects do (timeout 60 node a.mjs > out.txt)
    const front = !!(u.prog && (CD.has(u.prog) || WRAPPERS.has(u.prog) || (u.args[0] && WRAPPERS2.has(`${u.prog} ${u.args[0].alt.toLowerCase()}`))));
    let real = !front && (!u.prog || !NOT_A_PROGRAM.test(u.prog));
    const last = (u.via || [])[u.via.length - 1];
    if (real && last && (WRAPPERS.has(last) || WRAPPERS2.has(last) || last === 'find -exec')) {
      const key = `${u.src}\n${u.via.join('\n')}`;
      if (led.has(key)) real = false; // timeout 60 node "$S" web: "$S" is node's script, not a program
      else led.add(key);
    }
    if (real && u.prog && VAR_ONLY.test(u.first || '')) {
      varProgs.push({ text: u.first, args: u.args.map((w) => subShown(w.text)), via: u.via || [], callOp: !!u.callOp, pipeFrom: u.pipeFrom || [] });
    }
    const wt = unitWriteTargets(u, { includeGenericOut: true, placeWord });
    if (real && u.prog && wt.fed) fed.push({ prog: u.prog, pipeFrom: u.pipeFrom || [], cwd: u.cwd });
    // PowerShell's script block run from its variable (& $get "$s\a.log", $get = { param($f) Get-Content $f }): its
    // words only go to the block, whose commands were read as units of their own (a write there is judged there)
    const blockRun = !!(real && u.prog && VAR_ONLY.test(u.first || '') && blockVar(u.first, parsed.assigns));
    if (blockRun) blockCalls.push({ var: u.first, args: u.args.map((w) => subShown(w.text)) });
    let script = !!(u.prog && RUNNERS.test(u.prog));
    const coded = script && (codeTexts(u.prog, u.args).length > 0 || u.args.some((w) => (SH.test(u.prog) && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w.alt)) || PWSH_COMMAND.test(w.alt) || PWSH_ENCODED.test(w.alt)));
    const dirOpt = u.args.some((w) => DIR_OPTION.test(w.alt));
    const pws = [
      ...wt.targets.map((t) => ({ word: t.word, write: true, redirect: t.kind === 'redirect', from: t.from })),
      ...wt.reads.map((r) => ({ word: r.word, write: false, redirect: false })),
    ];
    for (const pw of pws) {
      const redirect = pw.redirect;
      if (front ? !redirect : !real) continue;
      if (redirect && NULL_DEVICE.test(pw.word.alt)) continue;
      if (!redirect && BLOCK_TAKERS.has(u.prog) && pw.word.text === NUL && pw.word.blocks === 1) continue;
      if (!redirect && blockRun) continue;
      const ran = script && !redirect && !pw.write; // the script a runner executes (first positional read word)
      if (ran) script = false;
      const text = pw.word.text;
      const baseCwd = pw.from !== undefined ? pw.from : u.cwd;
      const sub = text.includes(NUL);
      const abs = sub || hasVarText(text) ? [] : [...new Set([placeWord(text, baseCwd), placeWord(pw.word.alt, baseCwd)].filter(Boolean))];
      if (abs.length) words.push({ text, alt: pw.word.alt, abs, write: pw.write, cwd: baseCwd, script: ran && !coded, dirOpt, src: u.src });
      if (!pw.write) continue;
      if (abs.length) paths.push(...abs);
      else if (sub || hasVarText(text)) varWords.push({ text: subShown(text), cwd: baseCwd, sub, subs: pw.word.subs || [], pipeFrom: u.pipeFrom || [], via: u.via || [], prog: u.prog || '' });
      else if (pw.word.alt && !hasVarText(pw.word.alt)) rels.push(pw.word.alt);
    }
  }
  const codes = (parsed.opaque || []).filter((o) => o.code).map((o) => ({ text: o.text, cwd: o.cwd || null }));
  const others = (parsed.opaque || []).filter((o) => !o.code && !o.line).map((o) => o.text);
  const cwds = [...new Set([cwd ? path.resolve(cwd) : null, ...(parsed.units || []).map((u) => u.cwd)])];
  return { paths, rels, opaque: (parsed.opaque || []).map((o) => o.text), varWords, varProgs, fed, blockCalls, cdTargets, codes, others, assigns: parsed.assigns || [], words, cwds };
}

export function commandWrites(command, dialect = 'both', cwd = null, opts = {}) {
  const parsed = parseCommand(String(command || ''), dialect, cwd, opts);
  return commandWritesFromParsed(parsed, cwd);
}

// ── command shapes ──────────────────────────────────────────────────────
export function parseShape(line) {
  const out = parseCommand(String(line || ''), 'posix');
  const u = out.units[0];
  if (!u || !u.prog) return null;
  const positional = [];
  const options = [];
  const required = [];
  let seenOpt = false;
  for (const w of u.args) {
    const t = w.alt;
    if (isOptWord(t)) {
      options.push(slashOpt(t));
      seenOpt = true;
    } else if (!seenOpt) positional.push(t);
    else required.push(t);
  }
  // "cat > *": the command must put its output in a file
  const writes = (u.redirects || []).filter((r) => r.mode === 'write').map((r) => r.word.alt);
  return { prog: u.prog, positional, options, required, writes };
}

// a redirect that puts the command's output in a file: not 2> err.log, not > /dev/null
const outputRedirect = (r) => r.mode === 'write' && (!r.fd || r.fd === '1' || r.fd === '&' || r.fd === '*') && !NULL_DEVICE.test(r.word.alt);
// the same in text that can't be read for sure: a > that is not 2>, >&, => or -> and not to /dev/null
const OUTPUT_REDIRECT_TEXT = /(^|[^\d&>=-])(1|&|\*)?>>?(?![&>])\s*(?!(\/dev\/null|nul|\$null)(?![\w./-]))\S/i;

function optionGroup(shape, opt) {
  for (const key of [`${shape.prog} ${shape.positional[0] || ''}`.trim(), shape.prog]) {
    const groups = SAME_OPTIONS[key] || SAME_OPTIONS[GROUP_OF.get(key)] || [];
    const g = groups.find((x) => x.includes(opt));
    if (g) return g;
  }
  return [opt];
}

// the forms that mean the same as a shape (for the editor: "also matches")
export function sameAs(line) {
  const s = parseShape(line);
  if (!s) return [];
  const text = String(line).trim();
  const out = new Set();
  for (const o of s.options) {
    const at = new RegExp(`(^|\\s)${o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
    for (const alt of optionGroup(s, o)) if (alt !== o) out.add(text.replace(at, `$1${alt}`));
  }
  const g = GROUP_OF.get(s.prog);
  if (g) for (const n of PS_GROUPS.find((x) => x[0] === g)) if (n !== s.prog) out.add(text.replace(/^\S+/, n));
  return [...out].slice(0, 8);
}

function optEq(p, w, ps) {
  if (!w) return false;
  if (/[*?]/.test(p)) return globRe(p, '').test(w) || globRe(p, '').test(w.split('=')[0]);
  if (p.startsWith('/')) {
    const lw = w.toLowerCase();
    const lp = p.toLowerCase();
    return lw === lp || lw.startsWith(`${lp}:`);
  }
  if (w === p || w.startsWith(`${p}=`)) return true;
  // -vA holds -A (not a PowerShell name like -Force or -NoElement, and not for a cmdlet)
  if (/^-[A-Za-z0-9]$/.test(p) && /^-[A-Za-z0-9]{2,}$/.test(w) && !/^-[A-Z][a-z][A-Za-z]+$/.test(w) && !ps.cmdlet && w.slice(1).includes(p[1])) return true;
  if ((ps.cmdlet || ps.alias) && /^-[A-Za-z]/.test(p) && /^-[A-Za-z]/.test(w) && !p.startsWith('--') && !w.startsWith('--')) {
    const a = p.toLowerCase().split(/[:=]/)[0];
    const b = w.toLowerCase().split(/[:=]/)[0];
    if (a === b) return true;
    if (ps.cmdlet || /^-[A-Z][a-z]/.test(w) || a.length > 2) return b.startsWith(a) || a.startsWith(b);
  }
  return false;
}

function optionIn(shape, opt, words, ps) {
  for (const alt of optionGroup(shape, opt)) for (const w of words) for (const v of variants(w)) if (optEq(alt, slashOpt(v), ps)) return true;
  return false;
}

const wordEq = (p, w) => variants(w).some((v) => (/[*?]/.test(p) ? globRe(p).test(v) : v.toLowerCase() === p.toLowerCase()));

function unitMatches(shape, unit) {
  if (!unit.prog) return false;
  if (![...unit.progs].some((p) => sameProgram(shape.prog, p))) return false;
  for (const p of shape.writes || []) if (!(unit.redirects || []).some((r) => outputRedirect(r) && wordEq(p, r.word))) return false;
  const ps ={ cmdlet: isCmdletName(unit.prog) || isCmdletName(shape.prog), alias: GROUP_OF.has(unit.prog) };
  const args = unit.args;
  // the command's positional words (git's options before the subcommand skipped)
  let k = 0;
  if (unit.prog === 'git') while (k < args.length && isOptWord(args[k].alt)) k += GIT_VALUES.test(args[k].alt) ? 2 : 1;
  const pos = args.slice(k).filter((w) => !isOptWord(w.alt));
  // git add --dry-run / -n changes nothing: do not match write shapes unless the shape itself names --dry-run / -n
  if (unit.prog === 'git' && pos[0] && pos[0].alt.toLowerCase() === 'add' && !(shape.options || []).some((o) => o === '--dry-run' || o === '-n')) {
    const addAt = args.indexOf(pos[0], k);
    for (let i = addAt + 1; i < args.length; i++) {
      const a = args[i].alt;
      if (a === '--') break;
      if (a === '--dry-run' || a === '-n' || (/^-[A-Za-z]+$/.test(a) && !/^-[A-Z][a-z][A-Za-z]+$/.test(a) && a.slice(1).includes('n'))) return false;
    }
  }
  for (let i = 0; i < shape.positional.length; i++) if (!pos[i] || !wordEq(shape.positional[i], pos[i])) return false;
  for (const o of shape.options) if (!optionIn(shape, o, args, ps)) return false;
  const jsRunner = /^(node|nodejs|bun|deno|tsx|ts-node)$/.test(unit.prog);
  const cw = jsRunner && shape.required.length ? codeWords(unit.prog, args) : null;
  for (const r of shape.required) {
    const modPat = jsRunner && /\.(m?c?js|ts)/i.test(r);
    const matched = args.some((w) => {
      if (!wordEq(r, w)) return false;
      if (!modPat || !cw || !cw.has(w)) return true;
      // For `node -e *server/index.js*`: require loader/exec context, not a plain data object key
      const stripped = stripCodeStrings(w.alt);
      if (wordEq(r, { text: stripped, alt: stripped })) return true;
      return /\b(import|require|createRequire|eval|Function|vm)\b/.test(stripped) || STARTS_PROGRAM.test(stripped);
    });
    if (!matched) return false;
  }
  return true;
}

// text that can't be read for sure: the shape's program and every word in it
function tokensOf(text) {
  const t = String(text || '');
  const split = (s) => s.split(/[\s'"`,;()[\]{}|&<>]+/).filter(Boolean);
  const all = new Set([...split(t), ...split(t.replace(/[`^]/g, '')), ...split(t.replace(/\\(?=\S)/g, ''))]);
  return [...all].map((x) => ({ text: x, alt: x }));
}
function opaqueMatches(shape, tokens, text = '') {
  if (!tokens.some((w) => sameProgram(shape.prog, progNameOf(w.text)))) return false;
  if ((shape.writes || []).length && !OUTPUT_REDIRECT_TEXT.test(text)) return false;
  const ps = { cmdlet: isCmdletName(shape.prog), alias: GROUP_OF.has(shape.prog) };
  for (const p of shape.positional) if (!tokens.some((w) => wordEq(p, w))) return false;
  for (const o of shape.options) if (!optionIn(shape, o, tokens, ps)) return false;
  for (const r of shape.required) if (!tokens.some((w) => wordEq(r, w))) return false;
  return true;
}

const viaText = (via) => (via && via.length ? via.join(' › ') : '');

// code given as text in a programming language (node -e, python -c, perl -e …, node - <<EOF) runs a command only
// through a call that starts a program (child_process, subprocess, os.system, system(), backticks in perl / ruby /
// php …). Without one, a command shape written in it is text (a test's input, a message): not matched. awk and sed
// scripts keep being matched as text
const LANG_CODE = /^(node|nodejs|bun|deno|python[\d.]*|py|pythonw|perl|ruby|php|lua|rscript|osascript)$/;
const STARTS_PROGRAM = /child_process|subprocess|\b(exec|execSync|execFile|execFileSync|execa|spawn|spawnSync|fork|system|popen|passthru|shell_exec|proc_open|getoutput|getstatusoutput|check_output|check_call)\s*[("'`]|os\.(system|popen|exec\w*|spawn\w*|execute)|io\.popen|IO\.popen|Open3|\bqx\s*[{(\[/|]|%x\s*[{(\[]|Deno\.(run|Command)|Bun\.(spawn|\$)|\$`|pty\.spawn|Runtime\.getRuntime|ProcessBuilder|do shell script/i;
const runsPrograms = (o) => !o.code || !LANG_CODE.test(o.prog || '') || STARTS_PROGRAM.test(stripCodeStrings(o.text)) || (/^(perl|ruby|php)$/.test(o.prog) && /`/.test(o.text));
// code that writes a file or runs something (node, deno, bun, python, ruby, perl, php …). Printing is not a write
const WRITE_CALL = /\b(write\w*|append\w*|createWriteStream|copy\w*|cp(Sync)?|rename\w*|move\w*|unlink\w*|rm\w*|mkdir\w*|makedirs|mkdtemp\w*|symlink\w*|link(Sync)?|truncate\w*|chmod\w*|chown\w*|lchown\w*|utimes\w*|lutimes\w*|remove\w*|replace|touch|dump\w*|save\w*|delete\w*|del)\s*\(/i;
const OPEN_WRITE = /\bopen(Sync)?\s*\([^)]*['"`](?:[wax+>]|r[bt]?\+)/i;
// open(os.path.join("dir", "file"), "w") has a closing parenthesis
// before the mode. Restrict this extra case to known path constructors.
const OPEN_JOIN_WRITE = /\bopen(?:Sync)?\s*\(\s*(?:\w+\.)*(?:join|resolve|Path)\s*\([^()]*\)\s*,\s*['"`](?:[wax+>]|r[bt]?\+)/i;
const IO_CREATE = /\[(?:System\.)?IO\.(?:File|Directory)\]::(?:Create(?:Text|Directory|SymbolicLink)?|OpenWrite)\s*\(/i;
export const codeWrites = (code) => {
  const c = String(code || '').replace(/\b(process\.)?(stdout|stderr)\.write\s*\(/g, '');
  return WRITE_CALL.test(c) || OPEN_WRITE.test(c) || OPEN_JOIN_WRITE.test(c) || IO_CREATE.test(c) || STARTS_PROGRAM.test(c);
};

// Fold a joined literal source so the second path stays visible after chdir.
// Omit the source only for a known copy API with two plain path operands,
// and only in the skills write check. Moves and key checks need both.
const PATH_LITERAL = String.raw`(?:"[\p{L}\p{M}\p{N}_./\\ :-]+"|'[\p{L}\p{M}\p{N}_./\\ :-]+')`;
const COPY_API = String.raw`(?:\bfs\.(?:promises\.)?(?:copyFile|cp)(?:Sync)?|\bshutil\.copy(?:file|2|tree)?|\[(?:System\.)?IO\.File\]::Copy)`;
const MOVE_API = String.raw`(?:\bfs\.rename(?:Sync)?|\bshutil\.move|\bos\.(?:replace|rename)|\[(?:System\.)?IO\.(?:File|Directory)\]::Move)`;
const PATH_JOIN = String.raw`(?:path\.(?:join|resolve)|os\.path\.join|Path|\[(?:System\.)?IO\.Path\]::Combine)`;
const PATH_PAIR = new RegExp(String.raw`((?:(${COPY_API})|${MOVE_API})\s*\(\s*)(${PATH_LITERAL}|${PATH_JOIN}\s*\(\s*((?:${PATH_LITERAL}\s*,\s*)*${PATH_LITERAL})\s*\))(\s*,\s*${PATH_LITERAL}\s*[,)])`, 'giu');
export function inlineTransferCode(code, writesOnly) {
  return code.replace(PATH_PAIR, (match, head, copy, source, parts, tail) => {
    if (copy && writesOnly) return head + '""' + tail;
    if (!parts) return match;
    const joined = parts.split(',').map((p) => p.trim().slice(1, -1)).join('/');
    return head + '"' + joined + '"' + tail;
  });
}

// Literal path operands in inline code. Keep ".." until the guard checks
// links. Only path constructors join arguments. In particular, the second
// argument of writeFileSync is data. A computed suffix leaves the known prefix.
export function inlinePaths(code, writesOnly = false) {
  // Exclude only unambiguous reads from the additional write candidates.
  // The ordinary checks for keys and explicit protected paths still see them.
  if (!writesOnly) code = inlineTransferCode(code, false);
  if (writesOnly) {
    code = code.replace(/\bopen(?:Sync)?\s*\(\s*(?:["'][^"'\r\n]*["']|(?:\w+\.)*(?:join|resolve|Path)\s*\(\s*["'][^"'\r\n]*["'](?:\s*,\s*["'][^"'\r\n]*["'])*\s*\))\s*,\s*["']r[bt]?["']\s*\)/gi, '');
    if (!codeWrites(code)) return [];
  }
  const paths = [];
  const calls = /\b(chdir|SetCurrentDirectory|join|resolve|Path|Combine|copy(?:File(?:Sync)?|2|tree)?|cp(?:Sync)?|move|rename(?:Sync)?|os\.replace|IO\.File\]::Replace|IO\.(?:File|Directory)\]::Exists|create(?:WriteStream|Text|Directory|SymbolicLink)?|(?:read|write|append|open|unlink|rm|mkdir|remove|delete)\w*)\s*\(\s*(?:(\w+)\s*,\s*)?((?:["'`][^"'`\r\n]*["'`]|\$(?:env:)?\w+)(?:\s*,\s*(?:["'`][^"'`\r\n]*["'`]|\$(?:env:)?\w+))*)/gi;
  let dir = '';
  for (const m of code.matchAll(calls)) {
    if (writesOnly && /::Exists$/i.test(m[1])) continue;
    const args = [...m[3].matchAll(/["'`]([^"'`\r\n]*)["'`]|(\$(?:env:)?\w+)/gi)].map((a) => a[1] ?? a[2]);
    if (m[2]) args.unshift(''); // Unknown source, known second argument.
    const join = /^(join|resolve|Path|Combine)$/i.test(m[1]);
    if (join && m[2]) continue;
    if (writesOnly && (/^read/i.test(m[1]) || (join && /(?:\breadFile(?:Sync)?\s*\(|\b(?:write|append)File(?:Sync)?\s*\(\s*["'`][^"'`\r\n]*["'`]\s*,)\s*(?:\w+\.)*$/i.test(code.slice(0, m.index))))) continue;
    // File.Replace takes an optional third path for the backup.
    const count = /::Replace$/i.test(m[1]) ? 3 : /^(copy|cp|move|rename|os\.replace)/i.test(m[1]) ? 2 : 1;
    const operands = join ? [args.join('/')] : args.slice(0, count);
    for (const value of operands) {
      if (!value) continue;
      const target = dir && !ABS_PATTERN.test(slashes(value)) ? dir + '/' + value : value;
      if (/^(chdir|SetCurrentDirectory)$/i.test(m[1])) dir = target;
      paths.push(target);
    }
  }
  return paths;
}
// a path shape found in code given as text in a programming language counts only when the code may write or run
// something (a read, require(), JSON.parse, console.log of the file is not a write); awk and sed: always
// sed and awk: only a script that can write a file or run a command (sed's w / W / e, s///w; awk's >, | and
// system()): sed -i 's/AGENTS.md/CLAUDE.md/' README.md writes README.md, not the names in its script
const SED_WRITES = /(^|[;{}\s\d$/])[wWe](\s|$)|\/[gpIiMm\d]*[we](\s|$|;)/;
const AWK_WRITES = /[>|]|system\s*\(/;
const mayWrite = (o) => {
  if (!o.code) return true;
  if (/^(sed|gsed)$/.test(o.prog || '')) return SED_WRITES.test(o.text);
  if (/^(awk|gawk|mawk|nawk)$/.test(o.prog || '')) return AWK_WRITES.test(o.text);
  return !LANG_CODE.test(o.prog || '') || codeWrites(o.text) || (/^(perl|ruby|php)$/.test(o.prog) && /`|>/.test(o.text));
};

// PowerShell's $x = …, for a path item: the right side alone. A value ($f = 'AGENTS.md', 3, @(…)) writes nothing (only
// a redirect would); a command run for its output ($x = Remove-Item a, $c = Get-Content AGENTS.md) is read as that
// command (two words or more, or one plain word that can be a program's name). Other units: themselves
function rightOf(u) {
  if (!u.assign) return u;
  let right;
  if (u.args[0] && u.args[0].alt === '=') right = u.args.slice(1);
  else if (u.args.length && PS_ASSIGN_EQ.test(u.first || '')) {
    const eq = u.first.indexOf('=');
    const head = u.first.slice(eq + 1);
    right = [{ text: head, alt: head, quoted: false }, ...u.args];
  } else right = [];
  const command = right.length > 1 || (right.length === 1 && !right[0].quoted && /^[A-Za-z][\w.-]*$/.test(right[0].alt));
  return command ? makeUnit(right, u.redirects || [], u.src, { cwd: u.cwd, via: u.via || [] }) : { progs: new Set(), prog: '', args: [], redirects: u.redirects || [], src: u.src, cwd: u.cwd, via: u.via || [] };
}

// Use the parsed words for both "$p=Join-Path ..." and "$p = Join-Path ...".
export function joinedPath(u, previous) {
  if (u.prog !== 'join-path' && !u.assign) return null;
  const rhs = rightOf(u);
  if (rhs.prog !== 'join-path') return null;
  // Subcommands are parsed first. Only substitute an entire, known
  // Join-Path expression, never arbitrary command output.
  const parts = rhs.args.map((a) => a.text === NUL && a.subs?.length === 1
    ? previous.get(a.subs[0].trim()) || a.text : a.text);
  // PowerShell permits -ChildPath before -Path.
  const root = parts.findIndex((t) => /^-Path$/i.test(t));
  if (root > 0 && root + 1 < parts.length) parts.unshift(parts.splice(root + 1, 1)[0]);
  const value = parts.filter((t) => !/^-(Path|ChildPath|AdditionalChildPath)$/i.test(t)).join('/');
  if (value && !value.includes(NUL)) previous.set(u.src.trim(), value);
  return value || null;
}

// a command read as text because a word it writes holds a variable (parseCommand's line: git diff -- AGENTS.md >
// "$P/x.patch"): for a path item that stops only writes, what can reach a place it writes. Its words written with a
// variable or a command's output, with the values this command gives those variables (S=…; for S in …: texts to look
// for the item's name in, and paths when every variable in the word has plain values here). The words it only reads
// (a pathspec, cat's file, cp's source) were read already (pathWords). The whole text when the program itself is a
// variable ($c …: what runs is not known). → { texts, paths } or null (the whole text)
function lineWrites(o, assigns) {
  if (!o.unit) return null;
  const u = rightOf(o.unit);
  if (hasVarText(u.first || '')) return null;
  const written = pathWords(u, { skipCode: true }).filter((pw) => pw.write && !(pw.redirect && NULL_DEVICE.test(pw.word.alt)) && (hasVarText(pw.word.text) || pw.word.text.includes(NUL)));
  const texts = [];
  const paths = [];
  // names compared without case (PowerShell's $F is $f; for sh this only finds more values: the safe side)
  const valuesOf = (name) => assigns.flatMap((a) => a.names.map((x, k) => (x.toLowerCase() === name.toLowerCase() ? { v: (a.vals || [])[k], src: a.src } : null)).filter(Boolean));
  for (const pw of written) {
    const text = pw.word.text;
    texts.push(subShown(text), ...(pw.word.subs || []));
    const names = [...new Set([...text.matchAll(VAR_NAMES)].map((m) => m[1] || m[2]))];
    let forms = text.includes(NUL) ? [] : [text];
    for (const name of names) {
      const vals = valuesOf(name);
      for (const { v, src } of vals) texts.push(v && !hasVarText(v.text) ? v.text : src);
      const plainVals = vals.filter(({ v }) => v && !hasVarText(v.text) && !v.text.includes(NUL)).map(({ v }) => v.text);
      if (!vals.length || plainVals.length < vals.length) forms = [];
      const re = new RegExp(`\\$\\{${name}\\}|\\$${name}(?![A-Za-z0-9_])|%${name}%`, 'gi');
      forms = forms.flatMap((f) => plainVals.map((v) => f.replace(re, () => v))).slice(0, 20);
    }
    for (const f of forms) {
      const abs = placeWord(f, u.cwd);
      if (abs) paths.push({ abs, rel: null });
      else if (f && !hasVarText(f) && !f.includes(NUL)) paths.push({ abs: null, rel: f });
    }
  }
  return { texts, paths };
}

// a variable given only PowerShell script blocks in this line ($get = { … }; the word "$get" or $get)
function blockVar(word, assigns) {
  const m = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/.exec(String(word || ''));
  if (!m) return false;
  const low = m[1].toLowerCase();
  const recs = (assigns || []).filter((a) => a.names.some((x) => x.toLowerCase() === low));
  return recs.length > 0 && recs.every((a) => a.block);
}

// ── which repository a git command acts on (a folder's git shapes are for that folder) ──
const dirKey = (p) => {
  const s = slashes(path.resolve(String(p))).replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const dirWithin = (a, b) => a === b || a.startsWith(`${b}/`);
// the repository a folder belongs to: its common git folder (a worktree's .git file points into the main
// repository's .git/worktrees/<name>, whose commondir is that .git: a worktree anywhere is the same repository), or
// null when there is none above it (a folder not made yet is looked at from the first one above it that is there)
function commonDirOf(gitDir) {
  try {
    return dirKey(path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()));
  } catch {
    return dirKey(gitDir);
  }
}
function repoOf(dir) {
  let d = path.resolve(String(dir));
  for (let i = 0; i < 64; i++) {
    const dot = path.join(d, '.git');
    let st = null;
    try {
      st = fs.statSync(dot);
    } catch {
      st = null;
    }
    if (st && st.isDirectory()) return commonDirOf(dot);
    if (st && st.isFile()) {
      const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(dot, 'utf8'));
      if (m) return commonDirOf(path.resolve(d, m[1].trim()));
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}
// a repository's remotes (the url lines of its config), compared without case, a trailing / or .git
const urlKey = (u) => String(u).trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
function remotesOf(gitDir) {
  try {
    return [...fs.readFileSync(path.join(gitDir, 'config'), 'utf8').matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]);
  } catch {
    return [];
  }
}
// the folder a git unit acts in: -C <dir> (each from the one before), --git-dir / --work-tree, else the folder it runs
// in. → { dir } | { gitDir } | null when it can't be told (a variable, a folder not known, GIT_DIR / GIT_WORK_TREE /
// GIT_COMMON_DIR anywhere in the line)
function gitTarget(unit, line) {
  if (/\bGIT_(DIR|WORK_TREE|COMMON_DIR)\b/.test(line)) return null;
  let dir = unit.cwd || null;
  let gitDir = null;
  const a = unit.args;
  const valueAt = (k) => {
    const w = a[k].text;
    const eq = w.indexOf('=');
    return eq > 0 && /^--/.test(w)
      ? { text: (unit.gitVals && unit.gitVals.get(k)) || w.slice(eq + 1), next: k + 1 }
      : { text: (unit.gitVals && unit.gitVals.get(k + 1)) || (a[k + 1] ? a[k + 1].text : null), next: k + 2 };
  };
  let k = 0;
  while (k < a.length && isOptWord(a[k].alt)) {
    const w = a[k].alt;
    if (w === '-C' || /^--(git-dir|work-tree)(=|$)/.test(w)) {
      const v = valueAt(k);
      const at = v.text == null || hasVarText(v.text) || v.text.includes(NUL) ? null : placeWord(v.text, dir);
      if (!at) return null;
      if (w === '-C' || w.startsWith('--work-tree')) dir = at;
      else gitDir = at;
      k = v.next;
    } else k += GIT_VALUES.test(w) ? 2 : 1;
  }
  if (gitDir) return { gitDir, sub: a[k] ? a[k].alt.toLowerCase() : '', rest: a.slice(k + 1), dir };
  return dir ? { dir, sub: a[k] ? a[k].alt.toLowerCase() : '', rest: a.slice(k + 1) } : null;
}
// does a git unit act on another repository than the folders it is checked for (roots: the folder whose list the
// items are, home, and the repository the operation runs in, root; GameMaster runs in its own folder and commits in
// a user's folder with git -C)? A git init in a scratch folder, git -C <elsewhere>: yes. Not when the folder it acts
// in can't be told, is inside one of them, or is one's repository (a worktree of it anywhere is). A push also not
// when that repository's remotes, or a remote or path named after push, are their remotes or their repositories
// themselves (a clone, git push ../repo)
function otherRepo(unit, roots, line) {
  if (!roots.length) return false;
  const t = gitTarget(unit, line);
  if (!t) return false;
  const keys = roots.map(dirKey);
  if (!t.gitDir && keys.some((k) => dirWithin(dirKey(t.dir), k))) return false;
  const mine = roots.map(repoOf).filter(Boolean);
  const theirs = t.gitDir ? commonDirOf(t.gitDir) : repoOf(t.dir);
  if (theirs && mine.includes(theirs)) return false;
  if (t.sub === 'push') {
    const rootUrls = new Set(mine.flatMap((g) => remotesOf(g)).map(urlKey));
    const isRoot = (u) => {
      if (rootUrls.has(urlKey(u))) return true;
      if (/^[a-z][\w+.-]*:\/\//i.test(u) || /^[\w.-]+@[^:/]+:/.test(u)) return false; // a URL, user@host:path
      const at = placeWord(u, t.dir || null);
      return !!at && (keys.some((k) => dirWithin(dirKey(at), k)) || mine.includes(repoOf(at)));
    };
    const named = t.rest.filter((w) => !isOptWord(w.alt) && !hasVarText(w.text)).map((w) => w.alt);
    if ((theirs ? remotesOf(theirs) : []).some(isRoot) || named.some(isRoot)) return false;
  }
  return true;
}

// ── one operation against the list ──────────────────────────────────────
// items: [{ id, text, builtin?, commands: [], paths: [], reads }] (enabled ones only)
// → [{ id, text, builtin, kind: 'command' | 'path', pattern, unit?: { text, via }, path?, opaque? }]
// root: the repository the operation runs in (relative path shapes are read from it); home: the folder whose list
// the items are (prohibitions.js checkOperation; a git shape is for that folder's repository too)
// Entrypoint accepting a pre-parsed command ({ units, opaque, assigns }) so future crunch-sh Phase 1B
// `inspect` output plugs directly into prohibition matching without re-parsing.
export function matchOperationFromParsed(op, parsed, items, { root = null, home = null, gitUnits = null } = {}) {
  const hits = [];
  const shown = (abs) => {
    if (!root) return abs;
    const r = slashes(path.relative(root, abs));
    return r && !r.startsWith('../') && !path.isAbsolute(r) ? r : slashes(abs);
  };
  const base = (item) => ({ id: item.id, text: item.text, builtin: !!item.builtin });
  const opaque = (parsed.opaque || []).map((o) => ({ ...o, tokens: tokensOf(o.text) }));
  let resolvedGitUnits = gitUnits;
  const unitsFor = (shape) => {
    if (shape.prog !== 'git') return parsed.units;
    if (!resolvedGitUnits) {
      const f = parseCommand(op.command, op.dialect, op.cwd, { followVars: true, vars: op.vars }).units;
      resolvedGitUnits = f.length === parsed.units.length ? f : parsed.units;
    }
    return resolvedGitUnits;
  };
  for (const item of items) {
    let hit = null;
    for (const line of item.commands || []) {
      const shape = parseShape(line);
      if (!shape) continue;
      const u = unitsFor(shape).find((x) => unitMatches(shape, x) && !(shape.prog === 'git' && otherRepo(x, [root, home].filter(Boolean), op.command)));
      if (u) {
        hit = { ...base(item), kind: 'command', pattern: line, unit: { text: u.src, via: viaText(u.via) } };
        break;
      }
      const o = opaque.find((x) => runsPrograms(x) && opaqueMatches(shape, x.tokens, x.text));
      if (o) {
        hit = { ...base(item), kind: 'command', pattern: line, unit: { text: o.text.slice(0, 400), via: viaText(o.via) }, opaque: true };
        break;
      }
    }
    if (!hit && item.paths && item.paths.length) {
      outer: for (const unit of parsed.units) {
        const u = rightOf(unit);
        for (const pw of pathWords(u, { skipCode: true })) {
          if (!pw.write && !item.reads) continue;
          const abs = placeWord(pw.word.text, pw.from !== undefined ? pw.from : u.cwd);
          const rel = abs ? null : pw.word.alt;
          if (!abs && (!rel || hasVarText(rel))) continue;
          const pat = item.paths.find((x) => pathMatches(x, abs, root, rel));
          if (pat) {
            hit = { ...base(item), kind: 'path', pattern: pat, path: abs ? shown(abs) : rel, unit: { text: u.src, via: viaText(u.via) } };
            break outer;
          }
        }
      }
      const focus = new Map();
      if (!hit && !item.reads) {
        outer2: for (const x of opaque) {
          if (!x.line) continue;
          const lw = lineWrites(x, parsed.assigns);
          focus.set(x, lw ? lw.texts.join('\n') : x.text);
          for (const p of lw ? lw.paths : []) {
            const pat = item.paths.find((pp) => pathMatches(pp, p.abs, root, p.rel));
            if (pat) {
              hit = { ...base(item), kind: 'path', pattern: pat, path: p.abs ? shown(p.abs) : p.rel, unit: { text: x.text.slice(0, 400), via: viaText(x.via) } };
              break outer2;
            }
          }
        }
      }
      if (!hit) {
        for (const pat of item.paths) {
          const anchor = anchorOf(pat);
          if (!anchor) continue;
          const whole = !/[*?]/.test(pat);
          const o = opaque.find((x) => (item.reads || mayWrite(x)) && textHasAnchor(focus.has(x) ? focus.get(x) : x.text, anchor, whole));
          if (o) {
            hit = { ...base(item), kind: 'path', pattern: pat, path: anchor, unit: { text: o.text.slice(0, 400), via: viaText(o.via) }, opaque: true, ...(item.reads ? { reads: true } : {}) };
            break;
          }
        }
      }
    }
    if (hit) hits.push(hit);
  }
  return hits;
}

export function matchOperation(op, items, { root = null, home = null } = {}) {
  if (!op || !Array.isArray(items) || !items.length) return [];
  const hits = [];
  const shown = (abs) => {
    if (!root) return abs;
    const r = slashes(path.relative(root, abs));
    return r && !r.startsWith('../') && !path.isAbsolute(r) ? r : slashes(abs);
  };
  const base = (item) => ({ id: item.id, text: item.text, builtin: !!item.builtin });
  if (op.kind === 'write' || op.kind === 'read') {
    for (const item of items) {
      if (!item.paths || !item.paths.length) continue;
      if (op.kind === 'read' && !item.reads) continue;
      let hit = null;
      for (const p of op.paths || []) {
        const pat = item.paths.find((x) => pathMatches(x, p, root));
        if (pat) {
          hit = { ...base(item), kind: 'path', pattern: pat, path: shown(p) };
          break;
        }
      }
      if (hit) hits.push(hit);
    }
    return hits;
  }
  if (op.kind !== 'command') return hits;
  // (op.vars: the folders Crunch Code gave the session's commands, CRUNCH_SCRATCH: read as their values)
  const parsed = parseCommand(op.command, op.dialect, op.cwd, { vars: op.vars });
  return matchOperationFromParsed(op, parsed, items, { root, home });
}

// an example of an item ("$ git add --all" is a command, anything else a path written to) → does the item match it?
export function exampleMatches(item, example, { root = null, cwd = null } = {}) {
  const ex = String(example || '').trim();
  if (!ex) return false;
  const here = cwd || root;
  const op = /^\$\s/.test(ex) ? { kind: 'command', command: ex.replace(/^\$\s+/, ''), dialect: 'both', cwd: here } : { kind: item.reads ? 'read' : 'write', paths: [placeWord(ex, here) || path.resolve(here || '.', ex)], cwd: here };
  return matchOperation(op, [item], { root }).length > 0;
}

// is a command shape usable? → null or the reason
export function shapeProblem(line) {
  const s = String(line || '').trim();
  if (!s) return 'empty';
  if (/^-/.test(s)) return 'option';
  return parseShape(s) ? null : 'program';
}
