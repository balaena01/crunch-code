// Adapter between crunch-sh (`inspect` / `evaluate_guard`) AST output and Crunch Code's guard pipeline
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

function hydrateGuardUnit(u, baseCwd) {
  const progsArr = Array.isArray(u.progs) ? u.progs : u.prog ? [u.prog] : [];
  const out = {
    progs: new Set(progsArr),
    prog: String(u.prog || ''),
    first: String(u.first || ''),
    firstQuoted: !!u.firstQuoted,
    args: Array.isArray(u.args) ? u.args : [],
    redirects: Array.isArray(u.redirects) ? u.redirects : [],
    src: String(u.src || ''),
    cwd: u.cwd ? path.resolve(String(u.cwd)) : baseCwd,
    via: Array.isArray(u.via) ? u.via : [],
    piped: !!u.piped,
    pipeFrom: Array.isArray(u.pipeFrom) ? u.pipeFrom : [],
    callOp: !!u.callOp,
  };
  if (u.assign) out.assign = true;
  if (u.funcDecl) out.funcDecl = true;
  if (u.gitVals && typeof u.gitVals === 'object' && !(u.gitVals instanceof Map)) {
    const entries = Object.entries(u.gitVals);
    if (entries.length) out.gitVals = new Map(entries.map(([k, v]) => [Number(k), String(v)]));
  } else if (u.gitVals instanceof Map && u.gitVals.size) {
    out.gitVals = u.gitVals;
  }
  return out;
}

// Convert Rust `crunch-guard` ParsedCommand JSON into the exact JS `{ units, opaque, assigns, funcs }`
// shape consumed by `matchOperationFromParsed`, `commandWritesFromParsed`, and `touchesKeysFromParsed`
// without re-parsing in JS.
export function guardParsedToJs(parsed, cwd = null) {
  if (!parsed || typeof parsed !== 'object') return null;
  const baseCwd = cwd ? path.resolve(String(cwd)) : null;
  const units = Array.isArray(parsed.units) ? parsed.units.map((u) => hydrateGuardUnit(u, baseCwd)) : [];
  const opaque = Array.isArray(parsed.opaque)
    ? parsed.opaque.map((o) => (o && o.unit ? { ...o, unit: hydrateGuardUnit(o.unit, baseCwd) } : o))
    : [];
  const assigns = Array.isArray(parsed.assigns) ? parsed.assigns : [];
  const funcs = new Set(Array.isArray(parsed.funcs) ? parsed.funcs : []);
  return {
    units,
    opaque,
    assigns,
    funcs,
    _source: 'crunch-guard',
  };
}

// Evaluate all Crunch Code guards (prohibitions, write fence, key files, home skills) in 1 NDJSON roundtrip
// through resident `crunch-sh` (`crunch-guard`). Returns `null` when CRUNCH_SH=off, the binary is absent,
// an older binary lacks the `evaluate_guard` feature, or the RPC errors — callers then fall back to JS.
export async function evaluateGuardViaSh(client, payload, { signal = null, timeoutMs = 10000, env = process.env } = {}) {
  if (env && String(env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return null;
  if (!client || typeof client.evaluateGuard !== 'function' || !client.isAvailable()) return null;
  try {
    await client.ensureReady();
    if (typeof client.hasFeature === 'function' && !client.hasFeature('evaluate_guard')) return null;
    const res = await client.evaluateGuard(payload, { signal, timeoutMs });
    if (!res || typeof res !== 'object') return null;
    const cwd = payload?.op?.cwd || null;
    return {
      ...res,
      parsedJs: res.parsed ? guardParsedToJs(res.parsed, cwd) : null,
      _source: 'crunch-guard',
    };
  } catch {
    return null;
  }
}

// Convert crunch-sh `inspect` (or `evaluate_guard`) result into the exact `{ units, opaque, assigns, funcs }`
// shape expected by `matchOperationFromParsed`, `commandWritesFromParsed`, and `touchesKeysFromParsed`.
// Falls back to JS `parseCommand` whenever `CRUNCH_SH=off`, binary is absent, or `inspect` could not
// represent dynamic/nested/PowerShell syntax without a `guardParsed` payload.
export function inspectToParsed(inspect, command, cwd = null, { dialect = 'posix', vars = null, followVars = true, guardParsed = null } = {}) {
  const cmd = String(command || '');
  const baseCwd = cwd ? path.resolve(String(cwd)) : null;
  const rustGuard = guardParsed || (inspect && inspect.guard_parsed) || null;
  if (rustGuard) {
    return guardParsedToJs(rustGuard, baseCwd);
  }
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
export async function buildCommandDetails(command, workspace, { inspect = null, parsed = null, guardResult = null, guardMeta = null, roots = [], scratch = null, why = null } = {}) {
  const cmd = String(command || '');
  const allRoots = [...new Set([scratch, ...(Array.isArray(roots) ? roots : [])].filter(Boolean))];
  const effectiveParsed = parsed || (guardResult && (guardResult.parsedJs || guardParsedToJs(guardResult.parsed, workspace))) || null;
  const details = await describeForApproval('run_command', { command: cmd }, workspace, { dialect: 'posix', roots: allRoots });
  if (details.op) {
    const nextOp = { ...details.op, dialect: 'posix' };
    if (effectiveParsed) nextOp.parsed = effectiveParsed;
    if (guardResult && guardMeta) nextOp._guard = { res: guardResult, meta: guardMeta };
    details.op = nextOp;
  }
  if (guardResult) details.guardResult = guardResult;
  if (why) details.why = why;
  if (inspect && !inspect.dynamic && inspect.read_only) {
    details.shReadOnly = true;
    if (!details.sensitive && details.risk !== 'high') details.readsOnly = true;
  }
  return details;
}
