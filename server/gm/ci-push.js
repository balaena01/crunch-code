// Parse command events only. Never run command text, or keep it (it can contain credentials).
import crypto from 'node:crypto';
import path from 'node:path';
import { parseCommand, progNameOf } from '../prohibit-match.js';

const CMD_TOOLS = new Set(['run_command', 'Bash', 'PowerShell', 'shell', 'exec_command']);
const SH_TOOL_RE = /^(?:mcp(?:__|[_:]))?crunch[-_]sh(?:__|[_/:])(run|run_batch)$/i;
const dynamic = (s) => /[$`*?\[\x00-\x1f]|%[^%]+%/.test(s);
const head = (s) => s.replace(/^refs\/heads\//, '');

export function githubOf(url) {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^\s/@]+@)?github\.com(?::\d+)?\/|(?:git@)?github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m ? { slug: `${m[1]}/${m[2]}`, name: m[2] } : null;
}

export function branchName(s) {
  return typeof s === 'string' && s.length <= 255 && !dynamic(s) && !/^(?:-|\/|HEAD$|refs\/)|[\s~^:\\@\x7f]|\.\.|\/\/|\/(?:\.|$)|^\.|\.$|\.lock(?:\/|$)/.test(s) && s.length > 0;
}

// An empty source deletes a ref. Only a branch (or HEAD) implies a destination without a colon.
export function refOf(word) {
  const [src, dst, extra] = word.replace(/^\+/, '').split(':');
  if ((!src && dst) || /^refs\/tags\//.test(dst || src)) return null;
  if (!src || extra != null || dynamic(word)) return { error: 'unknownRef' };
  const branch = dst != null ? head(dst) : src === 'HEAD' ? null : head(src);
  if (branch != null && !branchName(branch)) return { error: 'unknownRef' };
  if (src === 'HEAD' || branchName(head(src))) return { source: src, branch, ...(dst != null && /^[0-9a-f]{7,40}$/i.test(src) ? { sha: src } : {}) };
  return { error: 'unknownRef', branch };
}

function gitCommand(unit, cwd) {
  const words = unit.args.map((w) => w.text);
  let dir = null;
  let error = null;
  let i = 0;
  while (words[i]?.startsWith('-')) {
    const opt = words[i++];
    if (opt.startsWith('-C')) {
      const sub = opt.slice(2) || words[i++];
      if (!sub || dynamic(sub)) error = 'unknownFolder';
      else dir = !dir || path.isAbsolute(sub) ? sub : path.join(dir, sub);
    } else if (opt.startsWith('-c')) {
      const setting = opt.slice(2) || words[i++];
      if (/^(?:remote|branch|push|url|include)/i.test(setting || '')) error = 'unknownRef';
    } else if (!['--no-pager', '-P', '--no-optional-locks', '--literal-pathspecs'].includes(opt)) {
      if (['--git-dir', '--work-tree', '--namespace', '--config-env'].includes(opt)) i++;
      error = 'unknownRef';
    }
  }
  if (!unit.cwd) error = 'unknownFolder';
  return { cwd, dir, error, command: words[i], args: words.slice(i + 1) };
}

function gitPush({ args: words, cwd, dir, error }) {
  const refs = [];
  let remote = null;
  let options = true;
  let skipped = false;
  let many = false;
  let quiet = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (options && word === '--') {
      options = false;
    } else if (options && word.startsWith('-')) {
      if (['--dry-run', '--delete', '--help', '-h'].includes(word) || (/^-[ufqvn4d6]+$/.test(word) && /[nd]/.test(word))) return null;
      if (word === '--tags') skipped = true;
      else if (word === '--quiet' || /^-[ufqv46]*q[ufqv46]*$/.test(word)) quiet = true;
      else if (/^--(?:all|branches|mirror)$/.test(word)) many = true;
      else if (/^--repo(?:=|$)/.test(word)) remote = word === '--repo' ? words[++i] : word.slice(7);
      else if (/^(?:-o|--push-option|--receive-pack|--exec)$/.test(word)) i++;
      else if (!/^(?:-[ufqv46]+|-o.+|--(?:set-upstream|force|verbose|progress|porcelain|atomic|thin|no-thin|no-verify|follow-tags|ipv4|ipv6|force-if-includes|(?:force-with-lease|signed|recurse-submodules)(?:=.*)?|(?:push-option|receive-pack|exec)=.*))$/.test(word)) error = 'unknownRef';
    } else if (remote == null) {
      remote = word;
    } else if (word === 'tag') {
      skipped = true;
      i++;
    } else {
      const ref = refOf(word);
      if (ref) refs.push(ref);
      else skipped = true;
    }
  }
  if (!refs.length && skipped && !many) return null;
  // A URL is never passed to git as an argument, nor kept with credentials.
  const repo = githubOf(remote);
  if (remote != null && !repo && !branchName(remote)) error = 'unknownRemote';
  return { cwd, dir, remote: repo || error ? null : remote, repo, refs, many, quiet, error };
}

function commandUnits(cmd, dialect, base) {
  let text = String(cmd || '').trim();
  if (Array.isArray(cmd)) {
    const name = progNameOf(cmd[0]);
    if (name === 'git') return [{ prog: 'git', args: cmd.slice(1).map((w) => ({ text: String(w) })), cwd: base, via: [] }];
    const index = cmd.findIndex((w) => /^(?:-(?:command|[a-z]*c)|\/c)$/i.test(w));
    if (index > 0 && /^(pwsh|powershell|sh|bash|zsh|cmd)$/.test(name)) {
      text = cmd.slice(index + 1).join(' ');
      dialect = /^(pwsh|powershell)$/.test(name) ? 'pwsh' : name === 'cmd' ? 'cmd' : 'posix';
    } else if (cmd.length === 1) text = String(cmd[0]);
    else return []; // argv for node -e, echo, etc. is data, even with newlines or shell separators
  }
  // Codex renders a Windows command line, sometimes without quotes around "Program Files".
  // Parse the actual script as PowerShell so quotes inside a here-string stay data.
  const wrapper = /^&?\s*["']?(?:[a-z]:[\\/][^"'\r\n;&|]*[\\/])?(?:pwsh|powershell)(?:\.exe)?["']?\s+(?:-(?:noprofile|nologo|noninteractive)\s+)*-(?:command|c)\s+([\s\S]+)$/i.exec(text);
  if (wrapper) {
    text = wrapper[1].trim();
    if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).replace(/\\"/g, '"');
    else if (text.startsWith("'") && text.endsWith("'")) text = text.slice(1, -1).replace(/''/g, "'");
    dialect = 'pwsh';
  }
  return parseCommand(text, dialect, base).units;
}

// One hit per command. Keep the first hit's cwd and dir for single-command callers.
function combined(hits) {
  return hits.length > 1 ? { ...hits[0], more: hits.slice(1) } : hits[0] || null;
}

export function matchPush(cmd, cwd = null, workspace = '.', dialect = 'posix') {
  if (!/\bpush\b/.test(String(cmd))) return null;
  if (cwd != null && typeof cwd !== 'string') return null;
  const base = path.resolve(workspace || '.', cwd || '.');
  const commands = commandUnits(cmd, dialect, base)
    .filter((u) => u.prog === 'git' && !u.via.some((v) => /^(?:ssh|find|xargs|<<)/.test(v)))
    .map((u) => ({ ...gitCommand(u, u.cwd === base ? cwd : u.cwd), block: u.via.includes('{ }') }));
  const pushes = commands.filter((c) => c.command === 'push');
  if (!pushes.length) return null;
  const queries = commands.filter((c) => c.command === 'ls-remote');
  const key = crypto.createHash('sha256').update(JSON.stringify([base, String(cmd).trim()])).digest('hex');
  const hits = [];
  for (const [index, command] of pushes.entries()) {
    const hit = gitPush(command);
    if (!hit) continue; // still count its report when matching several pushes in the same script
    if (/\bGIT_(?:DIR|WORK_TREE|COMMON_DIR)\s*=/i.test(String(cmd))) hit.error = 'unknownFolder';
    const later = commands.slice(commands.indexOf(command) + 1);
    const query = queries.length === 1 && queries[0];
    hit.verify = !!(query && later.includes(query) && query.cwd === hit.cwd && query.dir === hit.dir &&
      hit.remote && query.args.find((arg) => !arg.startsWith('-')) === hit.remote);
    // A fallback command can mask a failed/skipped push. A later checkout can change HEAD.
    hit.requireReport = hit.quiet || command.block || /\|\||\s\|\s/.test(String(cmd));
    hit.mayMove = later.some((c) => /^(?:checkout|switch|reset|commit|merge|rebase|branch|update-ref|pull)$/.test(c.command));
    hits.push({ ...hit, key: `${key}:${index}`, index, count: pushes.length, first: !hits.length });
  }
  return combined(hits);
}

function argsOf(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export function pushOf(ev, workspace = '.') {
  if (ev?.type !== 'tool.call') return null;
  let a = argsOf(ev.args);
  let name = String(ev.name || '').trim();
  if (CMD_TOOLS.has(name)) {
    return matchPush(a.command ?? a.cmd, a.cwd || a.workdir || null, workspace, name === 'PowerShell' ? 'pwsh' : 'posix');
  }
  if (name === 'call_mcp_tool') {
    name = `${a.ServerName || a.serverName || a.server}/${a.ToolName || a.toolName || a.tool}`;
    a = argsOf(a.Arguments ?? a.arguments);
  }
  const kind = name === 'run_batch' ? name : SH_TOOL_RE.exec(name)?.[1].toLowerCase();
  if (!kind) return null;
  const cwd = a.cwd || a.workdir || null;
  if (kind === 'run') return matchPush(a.cmd ?? a.command, cwd, workspace);
  const jobs = a.jobs || a.cmds;
  if (!Array.isArray(jobs)) return null;
  return combined(jobs.slice(0, 32).flatMap((job, index) => {
    const obj = typeof job === 'string' ? { cmd: job } : job || {};
    const hit = matchPush(obj.cmd ?? obj.command, obj.cwd || obj.workdir || cwd, workspace);
    return hit ? [hit, ...(hit.more || [])].map((p) => ({ ...p, job: index })) : [];
  }));
}

// The direct gate has one result per job. The API loop and other harnesses can instead send
// one combined result (including a failed sibling). Never apply that sibling's output to a push.
function outputOf(hit, result) {
  if (hit.job != null && result.results && !result.results[hit.job]) return result.ok ? undefined : null;
  const r = hit.job == null ? result : result.results?.[hit.job] || result;
  const text = [r.stdout, r.stderr].filter(Boolean).join('\n') || String(r.output || r.text || '');
  if (hit.job != null && r === result) {
    const sections = text.split(/(?=^=== \[\d+(?:[:/][^\]]*)?\] |^\[\d+\] .* \[exit -?\d+\]$)/m);
    const part = sections.find((s) => Number(/^(?:=== )?\[(\d+)[\]:/]/.exec(s)?.[1]) === hit.job + 1);
    if (part) {
      const exit = /\[exit (-?\d+)(?: · \d+ms)?\]/.exec(part);
      if (exit ? exit[1] !== '0' : !r.ok) return null;
      return part.slice(part.indexOf('\n') + 1);
    }
    const codes = /^\[exit codes: ([\d,-]+)\]/m.exec(text)?.[1].split(',');
    if (sections.length > 1 || codes || /^=== \[/m.test(text)) return (codes ? codes[hit.job] === '0' : r.ok) ? undefined : null;
  }
  if (r.ok === false || r.cancelled || r.timed_out || (r.exit_code != null && r.exit_code !== 0) || /^\[exit (?!0\b)-?\d+/m.test(text)) return null;
  return text;
}

// Git reports only changed refs by default. With --porcelain it prints full ref names and
// includes '=' rows. A range's right side is the pushed object, even if a later command moved HEAD.
function updatesIn(text) {
  const refs = [];
  let reported = false;
  for (const line of text.split(/[\r\n]+/)) {
    const porcelain = /^([ *+=!-])\t([^:\t]*):([^\t]+)\t(.+)$/.exec(line);
    const normal = /^\s*([*+=!-]?)\s*(\[[^\]]+\]|[a-f0-9]{4,40}\.{2,3}[a-f0-9]{4,40})\s+(\S+)?\s*->\s*(\S+)/i.exec(line);
    if (!porcelain && !normal) continue;
    const [, flag, src, dst, status] = porcelain || [null, normal[1], normal[3], normal[4], normal[2]];
    reported = true;
    if (/[=!-]/.test(flag) || !src || /tag|deleted|up.to.date|reject/i.test(status) || (porcelain && !dst.startsWith('refs/heads/'))) continue;
    const ref = refOf(`${src}:${dst}`);
    const sha = /\.\.\.?([0-9a-f]{4,40})\b/i.exec(status)?.[1];
    if (ref) refs.push(sha ? { ...ref, sha } : ref);
  }
  if (reported) return refs;
  if (/everything (?:is )?up[- ]to[- ]date|^\s*(?:fatal:|error: failed to push|! .*\[.*rejected|[-=]\s*\[(?:deleted|up.to.date)\])/im.test(text)) return [];
  return null;
}

export function pushTargets(hit, result) {
  const output = outputOf(hit, result);
  if (output === null) return [];
  if (output === undefined) return [{ error: 'unknownRef' }]; // successful job missing from a clipped batch
  let text = output.replace(/\x1b\[[0-9;]*m/g, '');
  if (hit.count > 1) {
    const reports = text.split(/(?=^To \S|^Everything up-to-date)/m).filter((s) => /^(?:To \S|Everything up-to-date)/.test(s));
    if (reports.length !== hit.count) return hit.first ? [{ error: 'unknownRef' }] : [];
    text = reports[hit.index];
  }
  const updates = updatesIn(text);
  if (updates?.length === 0) return [];
  if (hit.error) return [{ error: hit.error }];
  if (!updates && (hit.requireReport || hit.many || !hit.refs || /^To \S/m.test(text))) return [{ error: 'unknownRef' }];
  // A matching follow-up ls-remote can supply the object ID missing from a new-branch report.
  const verified = new Map();
  if (hit.verify) {
    for (const [, sha, name] of text.matchAll(/^([0-9a-f]{40})\s+refs\/heads\/(\S+)\s*$/gim)) verified.set(name, sha);
  }
  const targets = updates || (hit.refs.length ? hit.refs : [{ plain: true }]);
  return targets.map((ref) => {
    if (ref.error) return ref;
    if (updates && hit.refs?.length && !hit.many && !hit.refs.some((x) => x.branch === ref.branch || (x.source === 'HEAD' && !x.branch))) {
      return { error: 'unknownRef' };
    }
    const sha = ref.sha || verified.get(ref.branch);
    if (hit.mayMove && !sha) return { error: 'badSha', branch: ref.branch };
    return sha ? { ...ref, sha } : ref;
  });
}
