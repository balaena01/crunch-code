// Adapter between crunch-sh `inspect` AST output and Crunch Code's guard pipeline
// (`matchOperationFromParsed`, `commandWritesFromParsed`, `touchesKeysFromParsed`, `describeForApproval`).
import path from 'node:path';
import { parseCommand, progNameOf, PS_LOOK } from '../prohibit-match.js';
import { describeForApproval } from '../tools.js';

// Programs whose arguments may hide nested commands, inline code, or unwrapped executables.
// For these (or dynamic/assign/subshell/PowerShell commands), delegate to JS parseCommand so
// recursive unwrapping (sh -c, wsl -e bash -c, node -e, xargs, find -exec, timeout, env) is never lost.
const NESTED_PROGS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'cmd', 'pwsh', 'powershell', 'wsl',
  'eval', 'exec', 'source', '.', 'sudo', 'su', 'doas', 'nohup', 'env', 'timeout', 'gtimeout',
  'time', 'nice', 'ionice', 'stdbuf', 'setsid', 'chrt', 'taskset', 'xargs', 'parallel',
  'find', 'node', 'nodejs', 'deno', 'bun', 'tsx', 'ts-node', 'python', 'python3', 'py',
  'ruby', 'perl', 'php', 'awk', 'gawk', 'mawk', 'nawk', 'sed', 'gsed', 'ssh', 'docker',
  'kubectl', 'git', 'npx', 'npm', 'pnpm', 'yarn', 'bunx', 'uvx', 'pipx',
]);

// Static git subcommands do not hide nested commands unless `-c core.sshCommand=...` or aliases appear;
// allow plain git units to pass directly unless dynamic or running `-c`.
function hasNestedOrTrickyUnit(units) {
  for (const u of units) {
    const p = progNameOf(u.program || '');
    if (!p) return true;
    if (p === 'git') {
      if ((u.args || []).some((a) => a === '-c' || a.startsWith('--config-env'))) return true;
      continue;
    }
    if (NESTED_PROGS.has(p)) return true;
  }
  return false;
}

// Determine whether `inspect` produced a lossless static POSIX AST that maps directly
// to #100's `{ units, opaque, assigns, funcs }` shape with zero re-parsing.
export function canUseInspectDirectly(inspect, command) {
  if (!inspect || typeof inspect !== 'object') return false;
  if (inspect.dynamic || inspect.has_assigns || inspect.has_subshell) return false;
  if (PS_LOOK.test(String(command || ''))) return false;
  const units = Array.isArray(inspect.units) ? inspect.units : [];
  if (!units.length) return false;
  if (units.some((u) => u.has_dynamic_args)) return false;
  if (hasNestedOrTrickyUnit(units)) return false;
  const redirs = Array.isArray(inspect.redirects) ? inspect.redirects : [];
  if (redirs.some((r) => r.is_dynamic)) return false;
  return true;
}

function mapRedirect(r) {
  const raw = r.raw_target != null ? String(r.raw_target) : String(r.target || '');
  return {
    word: { text: raw, alt: raw, quoted: false },
    mode: r.kind === 'read' ? 'read' : 'write',
    fd: r.fd == null ? null : String(r.fd),
  };
}

// Convert crunch-sh `inspect` result into the exact `{ units, opaque, assigns, funcs }` shape
// expected by `matchOperationFromParsed`, `commandWritesFromParsed`, and `touchesKeysFromParsed`.
// Falls back to JS `parseCommand` whenever the command is dynamic, contains wrappers/inline code,
// PowerShell syntax, or failed to parse in deno_task_shell, guaranteeing zero dropped true hits.
export function inspectToParsed(inspect, command, cwd = null, { dialect = 'posix', vars = null, followVars = true } = {}) {
  const cmd = String(command || '');
  const baseCwd = cwd ? path.resolve(String(cwd)) : null;
  if (canUseInspectDirectly(inspect, cmd)) {
    const units = inspect.units.map((u) => {
      const first = String(u.program || '');
      const prog = progNameOf(first);
      const rawArgs = Array.isArray(u.args) ? u.args : [];
      const quotedFlags = Array.isArray(u.quoted_args) ? u.quoted_args : [];
      const args = rawArgs.map((a, idx) => {
        const s = String(a);
        return { text: s, alt: s, quoted: !!quotedFlags[idx] };
      });
      const redirects = Array.isArray(u.redirects) ? u.redirects.map(mapRedirect) : [];
      const progs = new Set(prog ? [prog] : []);
      return {
        progs,
        prog,
        first,
        firstQuoted: !!u.first_quoted,
        args,
        redirects,
        src: String(u.src || [first, ...rawArgs].join(' ')),
        cwd: u.cwd ? path.resolve(String(u.cwd)) : baseCwd,
        via: [],
        piped: !!u.piped,
        pipeFrom: Array.isArray(u.pipe_from) ? u.pipe_from : [],
        callOp: false,
      };
    });
    return {
      units,
      opaque: [],
      assigns: [],
      funcs: new Set(),
      _source: 'crunch-sh',
    };
  }
  const parsed = parseCommand(cmd, dialect, baseCwd, { followVars, vars });
  return { ...parsed, _source: 'js-fallback' };
}

// Build `details` for `requestApproval` / `outcome.before` using `describeForApproval`
// enriched with crunch-sh's `inspect` AST (`op.parsed` and `shReadOnly`).
export async function buildCommandDetails(command, workspace, { inspect = null, parsed = null, roots = [], scratch = null, why = null } = {}) {
  const cmd = String(command || '');
  const allRoots = [...new Set([scratch, ...(Array.isArray(roots) ? roots : [])].filter(Boolean))];
  const details = await describeForApproval('run_command', { command: cmd }, workspace, { dialect: 'posix', roots: allRoots });
  if (details.op && parsed) {
    details.op = { ...details.op, dialect: 'posix', parsed };
  }
  if (why) details.why = why;
  if (inspect && !inspect.dynamic && inspect.read_only) {
    details.shReadOnly = true;
    if (!details.sensitive && details.risk !== 'high') details.readsOnly = true;
  }
  return details;
}
