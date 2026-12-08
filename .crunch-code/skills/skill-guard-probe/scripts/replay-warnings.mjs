#!/usr/bin/env node
// Collects real prohibition warnings (approval.request events with "prohibited") from saved sessions (v1/v2 via
// readSession) so new cases can be sanitized and added to scripts/lib/warnings-corpus.json, copies HEAD for before/after
// checks, and runs the official corpus check (scripts/lib/warnings-checks.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HELP = `usage:
  node <skill>/scripts/replay-warnings.mjs collect [--data <dir>] [--repo <dir>] [--since YYYY-MM-DD] [--item <id>|all] --out <warnings.json>
      reads <data>/sessions/ via readSession (v1 and v2; default data: ~/.crunch-code) and writes each warning as
      { n, session, title, harness, workspace, t, items, answer, op }. --item: default builtin:skills.
      answer: once (the user let it through), stopped, fixed, none (not answered).
      op.dialect comes from the harness and command shape (pwsh, posix, both, cmd).
      To add a new warning to the official corpus, sanitize paths to <repo>/<home>/<data>/<temp> and add it to
      scripts/lib/warnings-corpus.json (see docs/rules.md "Recorded warnings").
  node <skill>/scripts/replay-warnings.mjs judge [--repo <dir>] [--which all|skills|rules] [--corpus <file.json>] [--json]
      runs the official recorded-warnings corpus check (scripts/lib/warnings-checks.mjs runCorpus).
  node <skill>/scripts/replay-warnings.mjs head-copy --repo <dir> --out <dir>
      git archive HEAD of <repo> into <dir> (an empty or new folder outside the repository).
Exit code: judge 0 when every corpus entry matches its expected verdict (or open), 1 on mismatches, 2 on usage error.`;

const argv = process.argv.slice(2);
const cmd = argv[0];
const fail = (msg) => { console.error(msg); process.exit(2); };
if (!cmd || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(cmd ? 0 : 2); }
const VALUED = new Set(['--data', '--repo', '--since', '--item', '--out', '--which', '--corpus']);
const FLAGS = new Set(['--json']);
const vals = new Map();
const flags = new Set();
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (VALUED.has(a)) {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) fail(`${a} needs a value`);
    vals.set(a, v);
  } else if (FLAGS.has(a)) flags.add(a);
  else fail(`unknown option: ${a}`);
}
const opt = (name) => vals.get(name) ?? null;
const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const isInside = (parent, child) => {
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(parent)), cmp(realOrResolve(child)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

function findInRepo(relPath) {
  const candidates = [
    opt('--repo') && path.join(path.resolve(opt('--repo')), relPath),
    path.join(process.cwd(), relPath),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../', relPath),
  ].filter(Boolean);
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) fail(`cannot find ${relPath} (pass --repo <crunch-code repo>)`);
  return hit;
}

async function loadReadSession() {
  const mod = await import(pathToFileURL(findInRepo(path.join('server', 'session-files.js'))).href);
  return mod.readSession;
}

// ── collect ─────────────────────────────────────────────────────────────
const POSIX = new Set(['claude-code', 'codex']);
const ACP = new Set(['grok', 'gemini', 'antigravity', 'opencode', 'kilo', 'mistral-vibe', 'copilot', 'command-code', 'cline', 'goose', 'kimi', 'oh-my-pi', 'qwen']);
const PS_LOOK = /\b(?:Get|Set|New|Remove|Copy|Move|Rename|Clear|Add|Select|Where|ForEach|Out|Write|Test|Resolve|Join|Split|Start|Stop|Invoke)-[A-Z][A-Za-z]+\b|\$env:|\$PSVersionTable\b/;
function dialectOf(harness, command, tool) {
  if (tool === 'PowerShell' || PS_LOOK.test(String(command || ''))) return 'pwsh';
  if (POSIX.has(harness)) return 'posix';
  if (ACP.has(harness)) return 'both';
  return process.platform === 'win32' ? 'cmd' : 'posix';
}
async function collect() {
  const readSession = await loadReadSession();
  const data = path.resolve(opt('--data') || path.join(os.homedir(), '.crunch-code'));
  const out = opt('--out');
  if (!out) fail('collect needs --out <warnings.json>');
  const item = opt('--item') || 'builtin:skills';
  let since = 0;
  if (opt('--since')) {
    since = new Date(`${opt('--since')}T00:00:00`).getTime();
    if (!Number.isFinite(since)) fail(`bad --since date: ${opt('--since')} (use YYYY-MM-DD)`);
  }
  const dir = path.join(data, 'sessions');
  if (!fs.existsSync(dir)) fail(`no sessions folder under ${data}`);
  const list = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let s;
    try { s = readSession(dir, f.replace(/\.json$/, '')); } catch { continue; }
    if (!s) continue;
    const events = (s.turns || []).flatMap((t) => t.events || []);
    const answers = new Map(events.filter((e) => e.type === 'approval.resolved' && e.prohibited).map((e) => [e.id, e.prohibited === 'once' || e.prohibited === 'stopped' || e.prohibited === 'fixed' ? e.prohibited : e.decision]));
    const harness = String(s.modelRef || '').split('/')[0];
    const scratch = path.join(data, 'scratch', s.id);
    for (const e of events) {
      if (e.type !== 'approval.request' || !e.prohibited || (e.t || 0) < since) continue;
      const items = (e.prohibited.hits || []).map((h) => h.id);
      if (item !== 'all' && !items.includes(item)) continue;
      const cwd = (/\n\(cwd: (.+)\)/.exec(e.preview || '') || [])[1] || s.workspace;
      const isOutcomeWrite = e.prohibited.kind === 'write' || !!e.prohibited.outcome;
      const op = e.tool === 'run_command' && !isOutcomeWrite
        ? { kind: 'command', command: e.target, dialect: dialectOf(harness, e.target, e.tool), cwd, vars: { CRUNCH_SCRATCH: scratch } }
        : { kind: 'write', paths: Array.isArray(e.prohibited.paths) ? e.prohibited.paths : [e.target], cwd };
      list.push({ n: list.length + 1, session: s.id, title: s.title, harness, workspace: s.workspace, t: new Date(e.t).toISOString(), tool: e.tool, items, answer: answers.get(e.id) || 'none', op });
    }
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ data, home: path.dirname(data), warnings: list }, null, 2));
  const by = (k) => Object.entries(list.reduce((a, w) => ({ ...a, [w[k]]: (a[w[k]] || 0) + 1 }), {})).map(([a, b]) => `${a} ${b}`).join(', ');
  console.log(`warnings: ${list.length} (${item})  answer: ${by('answer') || '-'}  harness: ${by('harness') || '-'}`);
  console.log(`written: ${out}`);
}

// ── head-copy ───────────────────────────────────────────────────────────
function headCopy() {
  const repo = path.resolve(opt('--repo') || process.cwd()); const out = opt('--out');
  if (!out) fail('head-copy needs --out <dir>');
  const dest = path.resolve(out);
  if (isInside(repo, dest)) fail('--out must be outside the repository');
  fs.mkdirSync(dest, { recursive: true });
  if (fs.readdirSync(dest).length) fail(`${dest} is not empty`);
  const head = execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', repo, 'archive', '--format=tar', '-o', path.join(dest, 'head.tar'), 'HEAD']);
  execFileSync('tar', ['-xf', 'head.tar'], { cwd: dest });
  fs.rmSync(path.join(dest, 'head.tar'));
  console.log(`HEAD ${head} copied to ${dest}`);
}

// ── judge (delegates to official scripts/lib/warnings-checks.mjs) ───────
async function judge() {
  const which = opt('--which') || 'all';
  if (!['all', 'skills', 'rules'].includes(which)) fail(`--which must be all, skills, or rules (got ${which})`);
  const mod = await import(pathToFileURL(findInRepo(path.join('scripts', 'lib', 'warnings-checks.mjs'))).href);
  const file = opt('--corpus') ? path.resolve(opt('--corpus')) : mod.CORPUS;
  if (!fs.existsSync(file)) fail(`corpus file not found: ${file}`);
  const entries = mod.loadCorpus(file).filter((e) => mod.KINDS[which].includes(e.check));
  const results = mod.runCorpus({ which, file });
  if (!results) {
    console.log(`skipped (${entries.length} entries; official corpus check runs on Windows)`);
    process.exit(0);
  }
  const hits = new Map(results.map((r) => [r.id, r]));
  const wrong = [];
  const nowPass = [];
  let open = 0;
  for (const e of entries) {
    const r = hits.get(e.id);
    const hit = r ? r.hit : undefined;
    if (e.want === 'hit' ? hit === true : hit === false) {
      if (e.open) nowPass.push(e.id);
      continue;
    }
    if (e.open && e.want === 'pass' && hit === true) { open++; continue; }
    wrong.push({ id: e.id, check: e.check, want: e.want, hit, command: String(e.command || '').replace(/\s+/g, ' ').slice(0, 140) });
  }
  const summary = { which, file, total: entries.length, failed: wrong.length, open, nowPassing: nowPass, wrong };
  if (flags.has('--json')) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`official corpus (${which}): ${entries.length} entries, ${wrong.length} failed, ${open} open`);
    if (nowPass.length) console.log(`open entries now passing (remove open): ${nowPass.join(', ')}`);
    for (const w of wrong) console.log(`  FAIL ${w.id} (${w.check}) want ${w.want} got ${w.hit}: ${w.command}`);
  }
  process.exit(wrong.length ? 1 : 0);
}

const CMDS = { collect, judge, 'head-copy': headCopy };
if (!CMDS[cmd]) fail(`unknown command: ${cmd}\n\n${HELP}`);
await CMDS[cmd]();
