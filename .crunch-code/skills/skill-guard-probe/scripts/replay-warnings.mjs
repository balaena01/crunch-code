#!/usr/bin/env node
// Replays the prohibition warnings real sessions got (approval.request events with "prohibited") through
// server/skills/guard.js skillsHomeWrite of two copies of the repository (before / after a fix), and counts
// false hits and misses on the cases a person labelled. The guard is imported in a child process whose
// CRUNCH_DATA_DIR is a throwaway folder; every path under the real home folder in a warning is moved there first,
// so the real data folder (and its key files) is never read by the guard. Only sessions/*.json is read for collect.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HELP = `usage:
  node replay-warnings.mjs collect [--data <dir>] [--since YYYY-MM-DD] [--item <id>|all] --out <warnings.json>
      reads <data>/sessions/*.json (default data: ~/.crunch-code) and writes each warning as
      { n, session, title, harness, workspace, t, items, answer, op }. --item: default builtin:skills.
      answer: once (the user let it through), stopped, fixed, none (not answered).
      op.dialect comes from the harness: claude-code / codex posix, ACP agents both, our own loop cmd on Windows.
  node replay-warnings.mjs cases --warnings <warnings.json> [--pick 3,5,7] --out <cases.json>
      writes [{ n, want, guess: true, command }] to fill in: want "read" (should pass) or "write" (should stop).
      The first want is a guess from answer (once -> read, stopped -> write); check each, then delete "guess".
  node replay-warnings.mjs head-copy --repo <dir> --out <dir>
      git archive HEAD of <repo> into <dir> (an empty or new folder outside the repository).
  node replay-warnings.mjs judge --before <repo copy> --after <repo> --warnings <warnings.json> [--cases <cases.json>]
                                 [--json] [--save <result.json>]
      judges every warning with both copies, prints the counts "before -> after", the rows that got worse
      (numbered) and the warnings whose verdict changed.
Exit code: judge 0 when no row got worse and the cases have no false hit or miss after, 1 otherwise, 2 on a usage error.`;

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const fail = (msg) => { console.error(msg); process.exit(2); };
if (!cmd || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(cmd ? 0 : 2); }
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const cut = (s, n = 140) => { const t = String(s).replace(/\n/g, '\\n'); return t.length > n ? `${t.slice(0, n)}…` : t; };

// ── collect ─────────────────────────────────────────────────────────────
const POSIX = new Set(['claude-code', 'codex']);
const ACP = new Set(['grok', 'gemini', 'antigravity', 'opencode', 'kilo', 'mistral-vibe', 'copilot', 'command-code', 'cline', 'goose', 'kimi', 'oh-my-pi', 'qwen']);
function dialectOf(harness) {
  if (POSIX.has(harness)) return 'posix';
  if (ACP.has(harness)) return 'both';
  return process.platform === 'win32' ? 'cmd' : 'posix';
}
function collect() {
  const data = path.resolve(opt('--data') || path.join(os.homedir(), '.crunch-code'));
  const out = opt('--out');
  if (!out) fail('collect needs --out <warnings.json>');
  const item = opt('--item') || 'builtin:skills';
  const since = opt('--since') ? new Date(`${opt('--since')}T00:00:00`).getTime() : 0;
  const dir = path.join(data, 'sessions');
  if (!fs.existsSync(dir)) fail(`no sessions folder under ${data}`);
  const list = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let s;
    try { s = readJson(path.join(dir, f)); } catch { continue; }
    const events = (s.turns || []).flatMap((t) => t.events || []);
    const answers = new Map(events.filter((e) => e.type === 'approval.resolved' && e.prohibited).map((e) => [e.id, e.prohibited === 'once' || e.prohibited === 'stopped' || e.prohibited === 'fixed' ? e.prohibited : e.decision]));
    const harness = String(s.modelRef || '').split('/')[0];
    for (const e of events) {
      if (e.type !== 'approval.request' || !e.prohibited || (e.t || 0) < since) continue;
      const items = (e.prohibited.hits || []).map((h) => h.id);
      if (item !== 'all' && !items.includes(item)) continue;
      const cwd = (/\n\(cwd: (.+)\)/.exec(e.preview || '') || [])[1] || s.workspace;
      const op = e.tool === 'run_command'
        ? { kind: 'command', command: e.target, dialect: dialectOf(harness), cwd }
        : { kind: 'write', paths: [e.target], cwd };
      list.push({ n: list.length + 1, session: s.id, title: s.title, harness, workspace: s.workspace, t: new Date(e.t).toISOString(), tool: e.tool, items, answer: answers.get(e.id) || 'none', op });
    }
  }
  fs.writeFileSync(out, JSON.stringify({ data, home: path.dirname(data), warnings: list }, null, 2));
  const by = (k) => Object.entries(list.reduce((a, w) => ({ ...a, [w[k]]: (a[w[k]] || 0) + 1 }), {})).map(([a, b]) => `${a} ${b}`).join(', ');
  console.log(`warnings: ${list.length} (${item})  answer: ${by('answer') || '-'}  harness: ${by('harness') || '-'}`);
  console.log(`written: ${out}`);
}

// ── cases ───────────────────────────────────────────────────────────────
function cases() {
  const w = opt('--warnings'); const out = opt('--out');
  if (!w || !out) fail('cases needs --warnings <warnings.json> --out <cases.json>');
  const { warnings } = readJson(w);
  const pick = opt('--pick') ? new Set(opt('--pick').split(',').map(Number)) : null;
  const list = warnings.filter((x) => !pick || pick.has(x.n)).map((x) => ({
    n: x.n,
    want: x.answer === 'once' ? 'read' : x.answer === 'stopped' ? 'write' : '?',
    guess: true,
    command: x.op.command || (x.op.paths || []).join(' '),
  }));
  fs.writeFileSync(out, JSON.stringify(list, null, 2));
  console.log(`cases: ${list.length} written to ${out} (want is a guess from the answer: check each and delete "guess")`);
}

// ── head-copy ───────────────────────────────────────────────────────────
function headCopy() {
  const repo = path.resolve(opt('--repo') || process.cwd()); const out = opt('--out');
  if (!out) fail('head-copy needs --out <dir>');
  const dest = path.resolve(out);
  const rel = path.relative(repo, dest);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) fail('--out must be outside the repository');
  fs.mkdirSync(dest, { recursive: true });
  if (fs.readdirSync(dest).length) fail(`${dest} is not empty`);
  const head = execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', repo, 'archive', '--format=tar', '-o', path.join(dest, 'head.tar'), 'HEAD']);
  execFileSync('tar', ['-xf', 'head.tar'], { cwd: dest });
  fs.rmSync(path.join(dest, 'head.tar'));
  console.log(`HEAD ${head} copied to ${dest}`);
}

// ── judge (the child: one repository, one throwaway data folder) ────────
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function judgeChild() {
  const repo = path.resolve(opt('--repo')); const { home, ops } = readJson(opt('--ops'));
  const guardFile = path.join(repo, 'server/skills/guard.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-replay-'));
  try {
    const data = path.join(base, '.crunch-code');
    for (const d of ['skills', 'skill-links']) fs.mkdirSync(path.join(data, d), { recursive: true });
    process.env.CRUNCH_DATA_DIR = data;
    // the real home folder in its written forms (C:\Users\x, C:\\Users\\x, C:/Users/x, /c/Users/x) -> the throwaway base
    const forms = (p) => {
      const f = p.replace(/\\/g, '/');
      const g = f.replace(/^([A-Za-z]):/, (_, l) => `/${l.toLowerCase()}`);
      return { b: f.replace(/\//g, '\\'), bb: f.replace(/\//g, '\\\\'), f, g };
    };
    const H = forms(home); const B = forms(base);
    const flags = process.platform === 'win32' ? 'gi' : 'g';
    const keys = process.platform === 'win32' ? ['bb', 'b', 'f', 'g'] : ['f'];
    const pairs = keys.map((k) => [new RegExp(esc(H[k]), flags), B[k]]);
    const move = (s) => pairs.reduce((t, [re, to]) => t.replace(re, () => to), String(s));
    const g = await import(pathToFileURL(guardFile).href);
    const verdicts = ops.map((op) => {
      const o = { ...op, cwd: op.cwd ? move(op.cwd) : base };
      if (o.command) o.command = move(o.command);
      if (o.paths) o.paths = o.paths.map(move);
      try { fs.mkdirSync(o.cwd, { recursive: true }); } catch { /* a cwd that can't be made: judged as is */ }
      try { return g.skillsHomeWrite(o) ? 'stop' : 'pass'; } catch (e) { return `error: ${String(e.message).slice(0, 120)}`; }
    });
    process.stdout.write(JSON.stringify(verdicts));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function runChild(repo, home, ops) {
  if (!fs.existsSync(path.join(repo, 'server/skills/guard.js'))) fail(`no server/skills/guard.js under ${repo}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-replay-ops-'));
  try {
    fs.writeFileSync(path.join(tmp, 'ops.json'), JSON.stringify({ home, ops }));
    const env = { ...process.env }; delete env.CRUNCH_DATA_DIR;
    const outText = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '_judge', '--repo', repo, '--ops', path.join(tmp, 'ops.json')], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(outText);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function judge() {
  const before = opt('--before'); const after = opt('--after') || process.cwd(); const w = opt('--warnings');
  if (!before || !w) fail('judge needs --before <repo copy> --warnings <warnings.json> (and --after, default: here)');
  const { home, warnings } = readJson(w);
  const cs = opt('--cases') ? readJson(opt('--cases')) : [];
  const want = new Map(cs.filter((c) => c.want === 'read' || c.want === 'write').map((c) => [c.n, c.want]));
  const unlabelled = cs.filter((c) => !want.has(c.n)).length;
  const guesses = cs.filter((c) => c.guess).length;
  const ops = warnings.map((x) => x.op);
  const vb = runChild(path.resolve(before), home, ops);
  const va = runChild(path.resolve(after), home, ops);
  const rows = warnings.map((x, i) => {
    const wt = want.get(x.n) || null;
    const ok = (v) => (wt ? (wt === 'read' ? v === 'pass' : v === 'stop') : null);
    return { n: x.n, session: x.session, harness: x.harness, answer: x.answer, want: wt, before: vb[i], after: va[i], okBefore: ok(vb[i]), okAfter: ok(va[i]), case: x.op.command || (x.op.paths || []).join(' ') };
  });
  const count = (k) => ({
    stopped: rows.filter((r) => r[k] === 'stop').length,
    errors: rows.filter((r) => String(r[k]).startsWith('error')).length,
    falseHits: rows.filter((r) => r.want === 'read' && r[k] !== 'pass').length,
    misses: rows.filter((r) => r.want === 'write' && r[k] !== 'stop').length,
  });
  const res = { before: count('before'), after: count('after'), total: rows.length, cases: want.size, worse: rows.filter((r) => r.okBefore === true && r.okAfter === false), changed: rows.filter((r) => r.before !== r.after), rows };
  if (opt('--save')) fs.writeFileSync(opt('--save'), JSON.stringify(res, null, 2));
  if (argv.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    const line = (label, k) => console.log(`${label.padEnd(26)}${String(res.before[k]).padStart(4)} -> ${res.after[k]}`);
    console.log(`warnings: ${res.total}  cases: ${res.cases}${unlabelled ? `  (not labelled: ${unlabelled})` : ''}${guesses ? `  (still guesses: ${guesses})` : ''}`);
    console.log(`${''.padEnd(26)}before -> after`);
    line('warnings still stopped', 'stopped');
    line('FALSE HITS (cases)', 'falseHits');
    line('MISSES (cases)', 'misses');
    if (res.before.errors || res.after.errors) line('errors', 'errors');
    console.log(`rows that got worse: ${res.worse.length}`);
    for (const r of res.worse) console.log(`  #${r.n} [want ${r.want}] ${r.before} -> ${r.after}: ${cut(r.case)}`);
    console.log(`changed verdicts: ${res.changed.length}`);
    for (const r of res.changed) console.log(`  #${r.n}${r.want ? ` [want ${r.want}]` : ''} ${r.before} -> ${r.after}: ${cut(r.case)}`);
  }
  process.exit(res.worse.length || res.after.falseHits || res.after.misses ? 1 : 0);
}

const CMDS = { collect, cases, 'head-copy': headCopy, judge, _judge: judgeChild };
if (!CMDS[cmd]) fail(`unknown command: ${cmd}\n\n${HELP}`);
await CMDS[cmd]();
