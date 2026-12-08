#!/usr/bin/env node
// Per-turn numbers from saved sessions (the data folder's sessions/*.json), as a Markdown table: time, model steps,
// tool calls (commands / edits / reads), input and output tokens, cache hits, the largest request (peak context, from
// the prefill estimate), approvals asked, prohibition warnings, and the files commands changed (files.changed, the
// outcome guard). Read only: nothing is written, and no instruction, output or file text is printed (titles only with
// --titles). Made for comparing the same work before and after a rule change (docs/internal/outcome-guard.md 10).
//
//   node metrics.mjs [--dir <sessions folder>] [--id <session id>]… [--since 2h|<ISO date>] [--model <regex>]
//                    [--title <regex>] [--group <regex with one capture>] [--last N] [--titles] [--json]
//   node metrics.mjs --selftest
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// a session in either form as one object (the new form: its head, messages.json and turn files)
import { readSession } from '../../../../server/session-files.js';

const HELP = `Usage: node <skill>/scripts/metrics.mjs [options]

  --dir <path>      sessions folder (default: CRUNCH_DATA_DIR/sessions or ~/.crunch-code/sessions)
  --id <id>         session id to include (repeatable)
  --since <2h|ISO>  only turns started at or after this time
  --model <regex>   filter by session modelRef
  --title <regex>   filter by session title
  --group <regex>   capture group (1) from title to build a per-group mean table
  --last <N>        keep only the last N turns per session
  --titles          include session titles in the table (omitted by default)
  --json            print JSON instead of Markdown
  --selftest        run a self-test against temp v1 + v2 fixtures
  -h, --help        this text`;

const COMMANDS = new Set(['Bash', 'PowerShell', 'Monitor', 'run_command', 'shell', 'command', 'commandExecution', 'execute', 'run', 'run_batch', 'mcp__crunch-sh__run', 'mcp__crunch-sh__run_batch']);
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'edit_file', 'write_file', 'apply_patch', 'fileChange', 'edit']);
const READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'read_file', 'grep', 'list_files', 'list_dir', 'read', 'search']);
const isCommandTool = (name) => COMMANDS.has(name) || /^mcp__crunch-sh__run/.test(String(name || ''));

// one turn's numbers
export function turnMetrics(turn) {
  const ev = Array.isArray(turn.events) ? turn.events : [];
  const calls = ev.filter((e) => e.type === 'tool.call');
  const usage = ev.filter((e) => e.type === 'usage');
  const sum = (k) => usage.reduce((s, e) => s + (Number(e[k]) || 0), 0);
  // the largest request: Claude Code's own number for each request (usage.step) when the record has it, else Crunch
  // Code's estimate of what it sent (prefill.start)
  const real = ev.filter((e) => e.type === 'usage.step').reduce((m, e) => Math.max(m, Number(e.prompt) || 0), 0);
  const est = ev.filter((e) => e.type === 'prefill.start').reduce((m, e) => Math.max(m, (e.segments || []).reduce((s, x) => s + (Number(x.tokens) || 0), 0)), 0);
  const peak = real || est;
  const asks = ev.filter((e) => e.type === 'approval.request' && !e.again);
  const files = ev.filter((e) => e.type === 'files.changed');
  const byName = {};
  for (const c of calls) byName[c.name] = (byName[c.name] || 0) + 1;
  const ms = turn.endedAt && turn.startedAt ? turn.endedAt - turn.startedAt : (turn.stats && turn.stats.ms) || 0;
  return {
    id: turn.id,
    ms,
    steps: ev.filter((e) => e.type === 'step.start').length,
    tools: calls.length,
    commands: calls.filter((c) => isCommandTool(c.name)).length,
    edits: calls.filter((c) => EDITS.has(c.name)).length,
    reads: calls.filter((c) => READS.has(c.name)).length,
    input: sum('prompt'),
    output: sum('completion'),
    cache: sum('cacheHit'),
    peak,
    peakFrom: real ? 'cli' : 'estimate',
    asked: asks.filter((e) => !e.prohibited).length,
    warnings: asks.filter((e) => e.prohibited).length,
    auto: ev.filter((e) => e.type === 'approval.auto').length,
    filesChanged: files.reduce((s, e) => s + (Array.isArray(e.files) ? e.files.length : 0) + (e.more || 0), 0),
    restored: files.reduce((s, e) => s + (Array.isArray(e.files) ? e.files.filter((f) => f.restored).length : 0), 0),
    outcome: turn.outcome || '',
    byName,
  };
}

const parseSince = (v) => {
  if (!v) return 0;
  const m = /^(\d+)([mhd])$/.exec(v);
  if (m) return Date.now() - Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]];
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const k = (n) => (n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;

// the sessions folder: --dir, else CRUNCH_DATA_DIR/sessions, else ~/.crunch-code/sessions
function sessionsDir(given) {
  if (given) return path.resolve(given);
  const data = process.env.CRUNCH_DATA_DIR || path.join(os.homedir(), '.crunch-code');
  return path.join(data, 'sessions');
}

export function collect({ dir, ids = [], since = 0, model = null, title = null, group = null, last = 0 }) {
  const rows = [];
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => /^[\w-]+\.json$/.test(f));
  } catch {
    return rows;
  }
  for (const f of names) {
    const p = path.join(dir, f);
    if (since && fs.statSync(p).mtimeMs < since) continue;
    let s;
    try {
      s = readSession(dir, f.replace(/\.json$/, ''));
    } catch {
      continue;
    }
    if (!s) continue;
    if (ids.length && !ids.includes(s.id)) continue;
    if (model && !model.test(String(s.modelRef || ''))) continue;
    if (title && !title.test(String(s.title || ''))) continue;
    const label = group ? (group.exec(String(s.title || '')) || [])[1] || '' : '';
    if (group && !label) continue;
    let turns = Array.isArray(s.turns) ? s.turns : [];
    if (since) turns = turns.filter((t) => (t.startedAt || 0) >= since);
    if (last > 0) turns = turns.slice(-last);
    for (const t of turns) rows.push({ seq: s.seq, session: s.id, model: (t.model && (t.model.ref || t.model.label)) || s.modelRef || '', title: s.title || '', label, ...turnMetrics(t) });
  }
  return rows.sort((a, b) => (a.label || '').localeCompare(b.label || '') || a.seq - b.seq);
}

const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function table(rows, { titles = false } = {}) {
  const head = ['#', 'model', ...(rows.some((r) => r.label) ? ['group'] : []), ...(titles ? ['title'] : []), 'time', 'steps', 'tools (cmd/edit/read)', 'in', 'out', 'cache', 'peak ctx', 'asked', 'warn', 'files', 'outcome'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const r of rows) lines.push(`| ${[`#${r.seq}`, r.model, ...(rows.some((x) => x.label) ? [r.label] : []), ...(titles ? [String(r.title).slice(0, 40)] : []), sec(r.ms), r.steps, `${r.tools} (${r.commands}/${r.edits}/${r.reads})`, k(r.input), k(r.output), k(r.cache), `${k(r.peak)}${r.peakFrom === 'estimate' ? '~' : ''}`, r.asked, r.warnings, r.filesChanged + (r.restored ? ` (${r.restored} back)` : ''), r.outcome].map(cell).join(' | ')} |`);
  return lines.join('\n');
}

// the mean of each group (--group): the numbers to compare before and after
export function groups(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.label) continue;
    if (!by.has(r.label)) by.set(r.label, []);
    by.get(r.label).push(r);
  }
  const mean = (list, key) => list.reduce((s, r) => s + r[key], 0) / list.length;
  const head = ['group', 'turns', 'time', 'steps', 'tools', 'commands', 'edits', 'in', 'out', 'peak ctx', 'asked', 'warn', 'ok'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const [label, list] of by) lines.push(`| ${[label, list.length, sec(mean(list, 'ms')), mean(list, 'steps').toFixed(1), mean(list, 'tools').toFixed(1), mean(list, 'commands').toFixed(1), mean(list, 'edits').toFixed(1), k(Math.round(mean(list, 'input'))), k(Math.round(mean(list, 'output'))), k(Math.round(mean(list, 'peak'))), mean(list, 'asked').toFixed(1), mean(list, 'warnings').toFixed(1), `${list.filter((r) => r.outcome === 'done' || r.outcome === 'ok' || r.outcome === 'success').length}/${list.length}`].map(cell).join(' | ')} |`);
  return lines.join('\n');
}

function selftest() {
  const base = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
  const dir = fs.mkdtempSync(path.join(base, 'crunch-metrics-'));
  try {
    const ev = [
      { type: 'turn.start', t: 1 },
      { type: 'step.start', step: 1 },
      { type: 'prefill.start', segments: [{ tokens: 1000 }, { tokens: 500 }] },
      { type: 'tool.call', id: 'a', name: 'Bash' },
      { type: 'approval.request', id: 'x:a' },
      { type: 'files.changed', id: 'a', files: [{ path: 'a.txt' }, { path: 'AGENTS.md', restored: true }] },
      { type: 'tool.call', id: 'b', name: 'Edit' },
      { type: 'approval.auto', id: 'x:b' },
      { type: 'tool.call', id: 'c', name: 'Read' },
      { type: 'approval.request', id: 'x:outcome-a', prohibited: { hits: [] } },
      { type: 'usage.step', prompt: 1800 },
      { type: 'step.start', step: 2 },
      { type: 'prefill.start', segments: [{ tokens: 2500 }] },
      { type: 'usage.step', prompt: 3100 },
      { type: 'usage', prompt: 4000, completion: 300, cacheHit: 1000 },
      { type: 'turn.end' },
    ];
    const session = { id: 'mtest01', seq: 7, title: 'rename [new]', modelRef: 'claude-code/haiku', turns: [{ id: 't1', startedAt: 1000, endedAt: 13500, outcome: 'done', events: ev }] };
    fs.writeFileSync(path.join(dir, 'mtest01.json'), JSON.stringify(session));
    // v2 fixture: head json (store: 2) + sessions/<id>/{index.jsonl,messages.json,turns/<tid>.json}
    const v2Row = { id: 't1', startedAt: 2000, endedAt: 7000, outcome: 'done' };
    const v2Head = { store: 2, id: 'mtest02', seq: 8, title: 'rename [v2]', modelRef: 'claude-code/haiku', turns: [{ ...v2Row, events: [] }], messages: [] };
    const v2Turn = { ...v2Row, events: [{ type: 'step.start', step: 1 }, { type: 'tool.call', id: 'r1', name: 'mcp__crunch-sh__run' }, { type: 'tool.call', id: 'r2', name: 'list_dir' }] };
    fs.writeFileSync(path.join(dir, 'mtest02.json'), JSON.stringify(v2Head));
    fs.mkdirSync(path.join(dir, 'mtest02', 'turns'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'mtest02', 'index.jsonl'), JSON.stringify(v2Row) + '\n');
    fs.writeFileSync(path.join(dir, 'mtest02', 'messages.json'), '[]');
    fs.writeFileSync(path.join(dir, 'mtest02', 'turns', 't1.json'), JSON.stringify(v2Turn));
    const rows = collect({ dir, group: /\[(\w+)\]/ });
    const r = rows.find((x) => x.session === 'mtest01') || {};
    const r2 = rows.find((x) => x.session === 'mtest02') || {};
    const want = { ms: 12500, steps: 2, tools: 3, commands: 1, edits: 1, reads: 1, input: 4000, output: 300, cache: 1000, peak: 3100, peakFrom: 'cli', asked: 1, warnings: 1, auto: 1, filesChanged: 2, restored: 1, label: 'new' };
    const bad = Object.entries(want).filter(([key, v]) => r[key] !== v);
    if (r2.ms !== 5000 || r2.commands !== 1 || r2.reads !== 1) bad.push(['v2', `got ms=${r2.ms} cmd=${r2.commands} read=${r2.reads}`]);
    console.log(table(rows));
    console.log(groups(rows));
    if (bad.length) {
      console.log(`selftest FAIL: ${bad.map(([key, v]) => `${key}=${r[key]} (want ${v})`).join(', ')}`);
      process.exit(1);
    }
    console.log(`selftest OK (${Object.keys(want).length} numbers + v2)`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function startedAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const a = real(process.argv[1]);
  const b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (startedAsScript()) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    process.exit(0);
  }
  const die = (msg) => {
    console.error(`metrics: ${msg}`);
    process.exit(2);
  };
  let runSelf = false;
  let dirArg = null;
  let sinceArg = null;
  let modelArg = null;
  let titleArg = null;
  let groupArg = null;
  let last = 0;
  let showTitles = false;
  let asJson = false;
  const ids = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = (allowDash = false) => {
      const v = argv[++i];
      if (v === undefined || (!allowDash && v.startsWith('-'))) die(`missing value for ${a}`);
      return v;
    };
    if (a === '--selftest') runSelf = true;
    else if (a === '--dir') dirArg = take();
    else if (a === '--id') ids.push(take());
    else if (a === '--since') sinceArg = take();
    else if (a === '--model') modelArg = take(true);
    else if (a === '--title') titleArg = take(true);
    else if (a === '--group') groupArg = take(true);
    else if (a === '--last') {
      const n = Number(take());
      if (!Number.isInteger(n) || n < 0) die('--last wants a non-negative integer');
      last = n;
    } else if (a === '--titles') showTitles = true;
    else if (a === '--json') asJson = true;
    else die(`unknown option or argument: ${a} (see --help)`);
  }
  if (runSelf) {
    selftest();
    process.exit(0);
  }
  const since = parseSince(sinceArg);
  if (since === null) die(`invalid --since value: ${sinceArg}`);
  const mkRe = (flag, pat, f) => {
    if (!pat) return null;
    try { return new RegExp(pat, f); } catch (e) { die(`invalid regex for ${flag}: ${e.message}`); }
  };
  const modelRe = mkRe('--model', modelArg, 'i');
  const titleRe = mkRe('--title', titleArg, 'i');
  const groupRe = mkRe('--group', groupArg);
  const dir = sessionsDir(dirArg);
  const rows = collect({ dir, ids, since, model: modelRe, title: titleRe, group: groupRe, last });
  if (asJson) {
    console.log(JSON.stringify(rows.map(({ title, ...r }) => (showTitles ? { title, ...r } : r)), null, 1));
  } else {
    console.log(`sessions folder: ${dir} · ${rows.length} turn(s)`);
    if (rows.length) console.log(table(rows, { titles: showTitles }));
    if (rows.some((r) => r.label)) console.log(`\n${groups(rows)}`);
  }
}
