// Shared by GameMaster and pipeline LAB gates. Any uncertain command requires confirmation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinHits } from '../approvals.js';
import { checkOperation } from '../prohibitions.js';
import { parseCommand } from '../prohibit-match.js';
import { gitRoot } from '../settings.js';
import { describeForApproval } from '../tools.js';
import { fenceWrites } from '../fence.js';
import { commandRefusal } from './evaluator.js';

const LAB_NET_PROGS = new Set([
  'curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod',
  'nc', 'ncat', 'netcat', 'ssh', 'scp', 'sftp', 'ftp', 'telnet',
]);
const LAB_NET_CMD_RE = /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|nc|ncat|netcat|ssh|scp|sftp|ftp|telnet)(?:\.exe)?\b/i;
const LAB_NET_URL_RE = /\b(?:https?|ftp):\/\//i;
const LAB_ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const LAB_CMD_SUB_RE = /\$\(|`/;
const LAB_SHELL_CTRL_RE = /[\r\n;|(){}<>`$\0]|(?:^|[^&])&(?:[^&]|$)/;
const LAB_RUNNER_LEAD_RE = /^(?:python|python3|py|pytest|node|npm|pnpm|yarn|cargo|go)$/i;
const LAB_NULL_TARGET_RE = /^(\/dev\/null|nul|\$null)$/i;
const LAB_UNSAFE_SCRIPT_RE = /(?:publish|release|deploy|push|install|prepublish)/i;
const LAB_NPM_SAFE_FLAGS = new Set(['--', '-q', '--quiet', '-s', '--silent', '-v', '--verbose', '--bail', '--run', '--color', '--no-color']);
const LAB_PYTEST_SAFE_FLAGS = new Set([
  '-q', '--quiet', '-v', '-vv', '--verbose', '-x', '--exitfirst', '-s',
  '--disable-warnings', '--no-header', '--no-summary', '--ff', '--lf',
  '--tb=short', '--tb=line', '--tb=no', '--tb=native', '--tb=auto',
  '--color=yes', '--color=no', '--color=auto',
]);
const LAB_PY_LEAD_FLAGS = new Set(['-u', '-B', '-O', '-OO', '-E', '-s', '-S']);
const LAB_UNITTEST_SAFE_FLAGS = new Set(['discover', '-v', '--verbose', '-q', '--quiet', '-f', '--failfast', '-b', '--buffer']);
const LAB_NODE_SAFE_FLAGS = new Set(['--test', '--check', '--no-warnings', '--expose-gc', '--enable-source-maps']);
const LAB_CARGO_SAFE_FLAGS = new Set([
  '--release', '--lib', '--bins', '--tests', '--benches', '--doc', '--all-targets', '--workspace',
  '--locked', '--offline', '--frozen', '-q', '--quiet', '-v', '--verbose', '--no-fail-fast',
  '--', '--nocapture', '--exact', '--include-ignored', '--ignored',
]);
const LAB_CARGO_VAL_FLAGS = new Set(['-p', '--package', '--test', '--bench', '--bin']);
const LAB_GO_SAFE_FLAGS = new Set(['-v', '-short', '-race', '-failfast', '-benchmem', '-vet=off']);
const hasPathEscape = (v) => {
  const s = String(v || '');
  return path.isAbsolute(s) || /^[A-Za-z]:[\\/]|^\\\\|^\/\/|^~(?:[\\/]|$)|^[/\\]/.test(s) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s);
};
const isInsideVirtualBranch = (virtualRoot, target) => {
  const raw = String(target || '').trim();
  if (!raw || /[$%`\0]/.test(raw) || LAB_ANY_SCHEME_RE.test(raw) || hasPathEscape(raw)) return false;
  const rel = path.relative(path.resolve(virtualRoot), path.resolve(virtualRoot, raw));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const isRelativeBranchScript = (virtualRoot, arg, exts) => {
  const raw = String(arg || '').trim();
  if (!raw || raw.startsWith('-')) return false;
  if (!isInsideVirtualBranch(virtualRoot, raw)) return false;
  const low = raw.toLowerCase();
  return exts.some((ext) => low.endsWith(ext));
};
const isSafeScriptArg = (virtualRoot, arg) => {
  const s = String(arg == null ? '' : arg);
  if (!s || s.startsWith('@') || /[$%`\0]/.test(s) || LAB_ANY_SCHEME_RE.test(s) || LAB_NET_URL_RE.test(s)) return false;
  if (s.startsWith('-')) {
    const eq = s.indexOf('=');
    const flag = eq >= 0 ? s.slice(0, eq) : s;
    const val = eq >= 0 ? s.slice(eq + 1) : null;
    if (!/^--?[A-Za-z0-9][A-Za-z0-9_-]*$/.test(flag)) return false;
    if (val !== null) {
      if (hasPathEscape(val) || LAB_ANY_SCHEME_RE.test(val) || LAB_NET_URL_RE.test(val)) return false;
      if (/[\\/]/.test(val) && !isInsideVirtualBranch(virtualRoot, val)) return false;
    }
    return true;
  }
  if (hasPathEscape(s)) return false;
  if (/[\\/]/.test(s) && !isInsideVirtualBranch(virtualRoot, s)) return false;
  return true;
};
const isSafePytestArgs = (virtualRoot, pArgs) => {
  for (let i = 0; i < pArgs.length; i++) {
    const a = pArgs[i];
    if (!a || /[$%`\0]/.test(a)) return false;
    if (LAB_PYTEST_SAFE_FLAGS.has(a)) continue;
    if (/^--maxfail=\d+$/.test(a) || /^--durations=\d+$/.test(a)) continue;
    if (a === '--maxfail') {
      const next = pArgs[++i];
      if (!next || !/^\d+$/.test(next)) return false;
      continue;
    }
    if (a === '-k' || a === '-m') {
      const next = pArgs[++i];
      if (!next || !/^[A-Za-z0-9_.* ()-]+$/.test(next)) return false;
      continue;
    }
    if (a.startsWith('-')) return false;
    if (a === '.') continue;
    const parts = a.split('::');
    if (!isInsideVirtualBranch(virtualRoot, parts[0])) return false;
    if (parts.length > 1 && parts.slice(1).some((p) => !p || /[$%`\0]|\.\./.test(p))) return false;
  }
  return true;
};
const isSafeUnittestArgs = (virtualRoot, uArgs) => {
  for (let i = 0; i < uArgs.length; i++) {
    const a = uArgs[i];
    if (!a || /[$%`\0]/.test(a)) return false;
    if (LAB_UNITTEST_SAFE_FLAGS.has(a) || a === '.') continue;
    if (a === '-k' || a === '-p') {
      const next = uArgs[++i];
      if (!next || !/^[A-Za-z0-9_.*-]+$/.test(next) || next.includes('..')) return false;
      continue;
    }
    if (a === '-s' || a === '-t') {
      const next = uArgs[++i];
      if (!next || (next !== '.' && !isInsideVirtualBranch(virtualRoot, next))) return false;
      continue;
    }
    if (a.startsWith('-')) return false;
    if (/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(a)) continue;
    if (isInsideVirtualBranch(virtualRoot, a)) continue;
    return false;
  }
  return true;
};
const isSafeNpmTail = (virtualRoot, tail) =>
  tail.every((a) => LAB_NPM_SAFE_FLAGS.has(a) || (!a.startsWith('-') && isInsideVirtualBranch(virtualRoot, a)));
const isSafeNpmRunTail = (virtualRoot, tail) => {
  let afterDash = false;
  for (const a of tail) {
    if (a === '--') {
      afterDash = true;
      continue;
    }
    if (!afterDash) {
      if (!LAB_NPM_SAFE_FLAGS.has(a)) return false;
    } else if (!LAB_NPM_SAFE_FLAGS.has(a) && (a.startsWith('-') || !isInsideVirtualBranch(virtualRoot, a))) {
      return false;
    }
  }
  return true;
};
const hasYarnPackageScript = (folder, script) => {
  if (!folder) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
    return !!(
      pkg &&
      typeof pkg === 'object' &&
      !Array.isArray(pkg) &&
      pkg.scripts &&
      typeof pkg.scripts === 'object' &&
      !Array.isArray(pkg.scripts) &&
      Object.prototype.hasOwnProperty.call(pkg.scripts, script) &&
      typeof pkg.scripts[script] === 'string'
    );
  } catch {
    return false;
  }
};
const isAllowedLocalEvaluatorUnit = (u, virtualRoot, folder) => {
  if (!u || !u.prog) return false;
  if ((u.via || []).length > 0 || u.assign || u.funcDecl || u.callOp) return false;
  const rawFirst = String(u.first || '').trim().replace(/^['"]|['"]$/g, '');
  const srcLead = String(u.src || '').trim().split(/\s+/)[0].replace(/^['"]|['"]$/g, '');
  if (!rawFirst || /[/\\:]/.test(rawFirst) || /[/\\:]/.test(srcLead)) return false;
  const rawArgs = Array.isArray(u.args) ? u.args : [];
  if (rawArgs.some((w) => w && (w.sub || (Array.isArray(w.subs) && w.subs.length)))) return false;
  for (const r of Array.isArray(u.redirects) ? u.redirects : []) {
    if (r && r.mode === 'write') {
      const dst = String(r.word?.alt ?? r.word?.text ?? '').trim();
      if (!LAB_NULL_TARGET_RE.test(dst) && !isInsideVirtualBranch(virtualRoot, dst)) return false;
    }
  }
  const args = rawArgs.map((w) => String(w?.alt ?? w?.text ?? ''));
  if (args.some((a) => a.startsWith('@'))) return false;
  const prog = String(u.prog || '').toLowerCase();
  if (LAB_NET_PROGS.has(prog)) return false;

  if (prog === 'pytest') return isSafePytestArgs(virtualRoot, args);

  if (prog === 'python' || prog === 'python3' || prog === 'py') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-m') {
        const mod = args[i + 1];
        if (mod === 'pytest') return isSafePytestArgs(virtualRoot, args.slice(i + 2));
        if (mod === 'unittest') return isSafeUnittestArgs(virtualRoot, args.slice(i + 2));
        return false;
      }
      if (LAB_PY_LEAD_FLAGS.has(a) || (prog === 'py' && /^-3(?:\.\d+)?$/.test(a))) continue;
      if (a.startsWith('-')) return false;
      return isRelativeBranchScript(virtualRoot, a, ['.py']) && args.slice(i + 1).every((x) => isSafeScriptArg(virtualRoot, x));
    }
    return false;
  }

  if (prog === 'node') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--test' || a === '--check') {
        return args.slice(i + 1).every((x) => {
          if (!x || /[$%`\0]/.test(x)) return false;
          if (LAB_NODE_SAFE_FLAGS.has(x) || /^--test-concurrency=\d+$/.test(x)) return true;
          if (x.startsWith('--test-name-pattern=')) {
            const pat = x.slice('--test-name-pattern='.length);
            return !!pat && !/[\\/]|\.\.|[$%`\0]/.test(pat) && !LAB_ANY_SCHEME_RE.test(pat);
          }
          return !x.startsWith('-') && isInsideVirtualBranch(virtualRoot, x);
        });
      }
      if (LAB_NODE_SAFE_FLAGS.has(a)) continue;
      if (a.startsWith('-')) return false;
      return isRelativeBranchScript(virtualRoot, a, ['.js', '.mjs', '.cjs']) && args.slice(i + 1).every((x) => isSafeScriptArg(virtualRoot, x));
    }
    return false;
  }

  if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn') {
    const sub = args[0];
    if (sub === 'test') return isSafeNpmTail(virtualRoot, args.slice(1));
    if (sub === 'run' || sub === 'run-script') {
      const script = args[1] || '';
      if (!/^[A-Za-z0-9][A-Za-z0-9:._-]*$/.test(script) || LAB_UNSAFE_SCRIPT_RE.test(script)) return false;
      if (prog === 'yarn' && !hasYarnPackageScript(folder, script)) return false;
      return isSafeNpmRunTail(virtualRoot, args.slice(2));
    }
    return false;
  }

  if (prog === 'cargo') {
    let idx = 0;
    if (args[0] && /^\+[A-Za-z0-9._-]+$/.test(args[0])) idx = 1;
    const sub = args[idx];
    if (sub !== 'test' && sub !== 'bench') return false;
    for (let i = idx + 1; i < args.length; i++) {
      const a = args[i];
      if (!a || /[$%`\0]/.test(a)) return false;
      if (LAB_CARGO_SAFE_FLAGS.has(a) || /^--test-threads=\d+$/.test(a)) continue;
      if (LAB_CARGO_VAL_FLAGS.has(a)) {
        const next = args[++i];
        if (!next || !/^[A-Za-z0-9_.-]+$/.test(next)) return false;
        continue;
      }
      const eq = a.indexOf('=');
      if (eq > 0 && LAB_CARGO_VAL_FLAGS.has(a.slice(0, eq))) {
        if (!/^[A-Za-z0-9_.-]+$/.test(a.slice(eq + 1))) return false;
        continue;
      }
      if (a.startsWith('-')) return false;
      if (!/^[A-Za-z0-9_:.*-]+$/.test(a) || /^[A-Za-z]:/.test(a) || a.includes('..')) return false;
    }
    return true;
  }

  if (prog === 'go') {
    if (args[0] !== 'test') return false;
    const safeGoPat = (p) => !!p && /^[A-Za-z0-9_.*^$|()[\]+?/-]+$/.test(p) && !p.includes('..') && !LAB_ANY_SCHEME_RE.test(p);
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (!a || /[$%`\0]/.test(a)) return false;
      if (LAB_GO_SAFE_FLAGS.has(a)) continue;
      if (/^-(?:count|parallel)=\d+$/.test(a) || /^-timeout=\d+(?:ms|[smh])$/.test(a)) continue;
      if (a === '-count' || a === '-parallel') {
        const next = args[++i];
        if (!next || !/^\d+$/.test(next)) return false;
        continue;
      }
      if (a === '-timeout') {
        const next = args[++i];
        if (!next || !/^\d+(?:ms|[smh])$/.test(next)) return false;
        continue;
      }
      if (a === '-run' || a === '-bench') {
        const next = args[++i];
        if (!safeGoPat(next)) return false;
        continue;
      }
      if (a.startsWith('-run=') || a.startsWith('-bench=')) {
        if (!safeGoPat(a.slice(a.indexOf('=') + 1))) return false;
        continue;
      }
      if (a.startsWith('-')) return false;
      if (a === '.' || a === './...') continue;
      if (a.startsWith('./')) {
        const base = a.endsWith('/...') ? a.slice(0, -4) : a;
        if (base === '.' || isInsideVirtualBranch(virtualRoot, base)) continue;
      }
      return false;
    }
    return true;
  }

  return false;
};

export const isLocalNonDestructiveLab = async (contract, folder) => {
  if (!contract || typeof contract !== 'object') return false;
  if (contract.searchAllowed !== false) return false;
  if (contract.targetKind !== 'local_repo' && contract.targetKind !== 'workspace') return false;
  if (!Array.isArray(contract.allowedWindows) || contract.allowedWindows.length !== 0) return false;
  if (!Array.isArray(contract.allowedOrigins) || contract.allowedOrigins.length !== 0) return false;
  if (contract.destructivePolicy !== 'read_only' && contract.destructivePolicy !== 'deny') return false;
  if (!Array.isArray(contract.allowedHttpMethods) || !contract.allowedHttpMethods.every((m) => m === 'GET' || m === 'HEAD' || m === 'OPTIONS')) return false;
  const cmds = [contract.evaluator?.test, contract.evaluator?.bench].map((c) => String(c || '').trim()).filter(Boolean);
  const repo = gitRoot(folder);
  // Use a virtual isolated branch path (never created on disk) so writes targeting the real workspace fail fence checks.
  const virtualRoot = path.join(os.tmpdir(), 'crunch-lab-branch-preview', 'b0');
  for (const cmd of cmds) {
    if (LAB_NET_URL_RE.test(cmd) || LAB_NET_CMD_RE.test(cmd) || LAB_CMD_SUB_RE.test(cmd) || LAB_SHELL_CTRL_RE.test(cmd)) return false;
    const segs = cmd.split('&&').map((s) => s.trim());
    if (!segs.length || segs.some((s) => !s)) return false;
    try {
      for (const seg of segs) {
        const lead = seg.split(/\s+/)[0];
        if (!LAB_RUNNER_LEAD_RE.test(lead)) return false;
        for (const dialect of ['posix', 'cmd']) {
          const segParsed = parseCommand(seg, dialect, virtualRoot);
          if (!segParsed || !Array.isArray(segParsed.units) || segParsed.units.length !== 1) return false;
          if (Array.isArray(segParsed.opaque) && segParsed.opaque.length > 0) return false;
          if (Array.isArray(segParsed.assigns) && segParsed.assigns.length > 0) return false;
          if (segParsed.funcs && segParsed.funcs.size > 0) return false;
          if (segParsed.nest) return false;
          if (!isAllowedLocalEvaluatorUnit(segParsed.units[0], virtualRoot, folder)) return false;
        }
      }
      const parsed = parseCommand(cmd, 'both', virtualRoot);
      if (!parsed || !Array.isArray(parsed.units) || parsed.units.length !== segs.length * 2) return false;
      if (Array.isArray(parsed.opaque) && parsed.opaque.length > 0) return false;
      if (Array.isArray(parsed.assigns) && parsed.assigns.length > 0) return false;
      if (parsed.funcs && parsed.funcs.size > 0) return false;
      if (parsed.nest) return false;
      if (!parsed.units.every((u) => isAllowedLocalEvaluatorUnit(u, virtualRoot, folder))) return false;
    } catch {
      return false;
    }
    if (commandRefusal(cmd, { root: virtualRoot, contract, repo }) !== null) return false;
    if (fenceWrites(cmd, 'both', virtualRoot, [virtualRoot]) !== null) return false;
    const op = { kind: 'command', command: cmd, cwd: folder };
    const repoGuard = checkOperation(folder, op, { gm: false });
    if (repoGuard && Array.isArray(repoGuard.hits) && repoGuard.hits.length) return false;
    if (builtinHits(op, { gm: false }).length || builtinHits(op, { gm: true }).length) return false;
    const desc = await describeForApproval('run_command', { command: cmd }, folder);
    if (!desc || desc.risk === 'high' || desc.sensitive || desc.alwaysAsk) return false;
  }
  return true;
};
