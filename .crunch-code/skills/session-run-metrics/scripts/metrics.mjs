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

const COMMANDS = new Set(['Bash', 'PowerShell', 'Monitor', 'run_command', 'shell', 'command', 'commandExecution', 'execute']);
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'edit_file', 'write_file', 'apply_patch', 'fileChange', 'edit']);
const READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'read_file', 'grep', 'list_files', 'read', 'search']);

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
    commands: calls.filter((c) => COMMANDS.has(c.name)).length,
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
  return Number.isFinite(t) ? t : 0;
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
      s = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      continue;
    }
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

export function table(rows, { titles = false } = {}) {
  const head = ['#', 'model', ...(rows.some((r) => r.label) ? ['group'] : []), ...(titles ? ['title'] : []), 'time', 'steps', 'tools (cmd/edit/read)', 'in', 'out', 'cache', 'peak ctx', 'asked', 'warn', 'files', 'outcome'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const r of rows) lines.push(`| ${[`#${r.seq}`, r.model, ...(rows.some((x) => x.label) ? [r.label] : []), ...(titles ? [String(r.title).slice(0, 40)] : []), sec(r.ms), r.steps, `${r.tools} (${r.commands}/${r.edits}/${r.reads})`, k(r.input), k(r.output), k(r.cache), `${k(r.peak)}${r.peakFrom === 'estimate' ? '~' : ''}`, r.asked, r.warnings, r.filesChanged + (r.restored ? ` (${r.restored} back)` : ''), r.outcome].join(' | ')} |`);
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
  for (const [label, list] of by) lines.push(`| ${[label, list.length, sec(mean(list, 'ms')), mean(list, 'steps').toFixed(1), mean(list, 'tools').toFixed(1), mean(list, 'commands').toFixed(1), mean(list, 'edits').toFixed(1), k(Math.round(mean(list, 'input'))), k(Math.round(mean(list, 'output'))), k(Math.round(mean(list, 'peak'))), mean(list, 'asked').toFixed(1), mean(list, 'warnings').toFixed(1), `${list.filter((r) => r.outcome === 'done' || r.outcome === 'ok' || r.outcome === 'success').length}/${list.length}`].join(' | ')} |`);
  return lines.join('\n');
}

function selftest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-metrics-'));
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
    const rows = collect({ dir, group: /\[(\w+)\]/ });
    const r = rows[0] || {};
    const want = { ms: 12500, steps: 2, tools: 3, commands: 1, edits: 1, reads: 1, input: 4000, output: 300, cache: 1000, peak: 3100, peakFrom: 'cli', asked: 1, warnings: 1, auto: 1, filesChanged: 2, restored: 1, label: 'new' };
    const bad = Object.entries(want).filter(([key, v]) => r[key] !== v);
    console.log(table(rows));
    console.log(groups(rows));
    if (bad.length) {
      console.log(`selftest FAIL: ${bad.map(([key, v]) => `${key}=${r[key]} (want ${v})`).join(', ')}`);
      process.exit(1);
    }
    console.log(`selftest OK (${Object.keys(want).length} numbers)`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);
if (argv.includes('--selftest')) {
  selftest();
  process.exit(0);
}
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const ids = argv.flatMap((a, i) => (a === '--id' && argv[i + 1] ? [argv[i + 1]] : []));
const dir = sessionsDir(opt('--dir'));
const rows = collect({ dir, ids, since: parseSince(opt('--since')), model: opt('--model') ? new RegExp(opt('--model'), 'i') : null, title: opt('--title') ? new RegExp(opt('--title'), 'i') : null, group: opt('--group') ? new RegExp(opt('--group')) : null, last: Number(opt('--last')) || 0 });
if (argv.includes('--json')) {
  console.log(JSON.stringify(rows.map(({ title, ...r }) => (argv.includes('--titles') ? { title, ...r } : r)), null, 1));
} else {
  console.log(`sessions folder: ${dir} · ${rows.length} turn(s)`);
  if (rows.length) console.log(table(rows, { titles: argv.includes('--titles') }));
  if (rows.some((r) => r.label)) console.log(`\n${groups(rows)}`);
}
