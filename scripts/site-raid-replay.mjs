// Turn a recorded RAID (DATA_DIR/orchestrator/runs/<run>) into site/assets/raid-replay.json for the website's
// replay player. Only what the page shows goes in: task titles, model names, tool names with bare file names
// (never a path), the BOSS moments, the verdicts, the merge and the kernel's count. Times are milliseconds
// from the start of the run; the player speeds them up.
//
//   node scripts/site-raid-replay.mjs <run dir> [english.json] [out name]
//
// english.json (optional): { "objective": "...", "titles": { "t1": "..." }, "reasons": { "t2": "..." },
// "summary": "..." } for the English page. out name: the file under site/assets/ (default raid-replay.json).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [dir, enFile, outName = 'raid-replay.json'] = process.argv.slice(2);
if (!dir) {
  console.error('usage: site-raid-replay.mjs <run dir> [english.json]');
  process.exit(2);
}
const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
const en = enFile ? JSON.parse(fs.readFileSync(enFile, 'utf8')) : {};
const worker = (id) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'workers', `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
};
const t0 = run.startedAt;
const at = (t) => Math.max(0, Math.round(t - t0));

// a file name, a glob or a short command; never a folder path
const bare = (v) => {
  const s = String(v == null ? '' : v);
  if (/[\\/]/.test(s) && !/[*?\s]/.test(s)) return s.split(/[\\/]/).filter(Boolean).pop() || '';
  return short(s);
};
const short = (s, max = 40) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
// a command line: a leading "cd <folder> &&" goes, and every absolute path inside becomes its last part (a BOSS line keeps more of it: what was refused matters)
const command = (v, max = 40) => {
  const s = String(v == null ? '' : v)
    .replace(/^\s*cd\s+("[^"]*"|\S+)\s*&&\s*/, '')
    .replace(/"?(?:[A-Za-z]:)?[\\/](?:[^\s"\\/]+[\\/])+([^\s"\\/]*)"?/g, (_, last) => last || '.');
  return short(s, max);
};
const argOf = (name, args) => {
  let a = args;
  try {
    a = typeof args === 'string' ? JSON.parse(args) : args;
  } catch {
    return '';
  }
  if (!a || typeof a !== 'object') return '';
  const file = Array.isArray(a.files) ? a.files[0] : null; // Codex's apply_patch names the files it changes
  if (a.command) return command(a.command);
  return bare(a.file_path || file || a.pattern || a.query || a.path || '');
};
// the name the app showed for the worker ("🔨 t1 · Codex · GPT-6.2-Sol" → "Codex · GPT-6.2-Sol")
const shown = (label) => String(label || '').split(' · ').slice(1).join(' · ').replace(/\s*\(recommended\)/i, '');
const modelName = (ref) => {
  const [prov, id] = String(ref || '').split('/');
  const P = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', grok: 'Grok Build' };
  const name = P[prov] || prov;
  return id && id !== 'default' ? `${name} · ${id[0].toUpperCase()}${id.slice(1)}` : `${name} · default`;
};

const events = [];
const p1 = worker('p1');
if (p1) {
  events.push({ t: at(p1.startedAt), k: 'plan' });
  events.push({ t: at(p1.endedAt), k: 'tasks' });
}
const first = Math.min(...run.dispatches.map((d) => d.startedAt));
events.push({ t: at(first) - 300, k: 'party', authority: run.authority });
for (const d of run.dispatches) {
  events.push({ t: at(d.startedAt), k: 'dispatch', task: d.taskId, model: shown(d.label) || modelName(d.modelRef), attempt: d.attempt || 1 });
  const w = worker(d.id);
  for (const e of (w && w.events) || []) {
    if (e.type === 'tool.call') events.push({ t: at(e.t), k: 'tool', task: d.taskId, name: e.name, arg: argOf(e.name, e.args) });
    else if (e.type === 'approval.request') events.push({ t: at(e.t), k: 'boss', task: d.taskId, tool: e.tool, arg: e.tool === 'run_command' ? command(e.target, 110) : bare(e.target) });
    else if (e.type === 'approval.resolved') events.push({ t: at(e.t), k: 'parry', task: d.taskId, decision: e.decision });
    else if (e.type === 'approval.auto') events.push({ t: at(e.t), k: 'auto', task: d.taskId, tool: e.tool, arg: bare(e.target), decision: e.decision });
  }
  events.push({ t: at(d.endedAt), k: 'done', task: d.taskId, outcome: d.outcome, out: d.tokens.out, ms: d.ms });
}
const v = run.dispatches.length ? worker(`v${run.dispatches.length - 1}`) || worker('v2') : null;
const reviewAt = v ? v.startedAt : Math.max(...run.dispatches.map((d) => d.endedAt));
const verdictAt = v ? v.endedAt : reviewAt + 1000;
events.push({ t: at(reviewAt), k: 'review' });
// a task that did not pass keeps the reviewer's reason (it is the story of the run)
for (const t of run.tasks) {
  if (!t.verdict) continue;
  const v = { t: at(verdictAt), k: 'verdict', task: t.id, ok: !!t.verdict.success, score: t.verdict.score };
  if (!v.ok) Object.assign(v, { reason: t.verdict.reason || '', reason_en: (en.reasons && en.reasons[t.id]) || null });
  events.push(v);
}
events.push({ t: at(verdictAt) + 200, k: 'merge', status: run.merge.status, tasks: run.merge.tasks || [], commit: (run.merge.commit || '').slice(0, 7) });
const ok = run.tasks.filter((t) => t.verdict && t.verdict.success).length;
events.push({ t: at(run.endedAt), k: 'end', ok, n: run.tasks.length, tokens: run.tokens });
events.sort((a, b) => a.t - b.t);
// a long quiet stretch (a person choosing the party, say) is shortened to a few seconds, so the clock shows
// the time the work took
const IDLE = 20000;
let shift = events.length && events[0].t > IDLE ? 1500 - events[0].t : 0;
if (events.length) events[0].t += shift;
// only before the work starts: once workers run, their time is real time
const firstWork = events.findIndex((e) => e.k === 'dispatch');
for (let i = 1; i < events.length; i++) {
  const gap = events[i].t + shift - events[i - 1].t;
  if (i <= firstWork && gap > IDLE) shift -= gap - 3000;
  events[i].t += shift;
}

const out = {
  objective: run.objective,
  objective_en: en.objective || null,
  authority: run.authority,
  isolation: run.isolation,
  // the report's bold first sentence: what the run ended with, in one line
  summary: ((String(run.report || '').match(/\*\*([^*]+)\*\*/) || [])[1] || '').trim() || null,
  summary_en: en.summary || null,
  kernel: run.kernel ? { mode: run.kernel.mode, checked: run.kernel.checked, rejected: run.kernel.rejected, theorems: (run.kernel.theorems || []).length } : null,
  tasks: run.tasks.map((t) => ({ id: t.id, type: t.type, title: t.title, title_en: (en.titles && en.titles[t.id]) || null, level: t.level, deps: t.dependsOn })),
  events,
};
const file = path.join(ROOT, 'site', 'assets', path.basename(outName));
fs.writeFileSync(file, `${JSON.stringify(out)}\n`);
const leak = /[A-Za-z]:\\|\/Users\/|\\Users\\|scratchpad|AppData/.test(JSON.stringify(out));
console.log(`wrote ${path.relative(ROOT, file)}: ${events.length} events, ${Math.round(events[events.length - 1].t / 1000)} s, paths: ${leak ? 'FOUND (fix before publishing)' : 'none'}`);
