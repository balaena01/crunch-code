#!/usr/bin/env node
// Triage the failed jobs of one GitHub Actions run.
// Lists jobs, saves each failed job's log to a scratch folder, pulls the
// FAIL / ##[error] / Error / threw / "Process completed" lines, and prints a
// table of which failures happen on Windows only, Linux only, or both.
// Reads only. Writes only into the --out folder (default: $CRUNCH_SCRATCH/ci-logs/<run>).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HELP = `usage: node triage.mjs [run-id] [options]

  run-id            GitHub Actions run id. Default: the newest failed run
                    of --workflow on --branch.
  --branch <name>   branch for the default run (default: current git branch)
  --workflow <name> workflow for the default run (default: test)
  --list            only list the jobs (id, name, conclusion); save nothing
  --from <dir>      read logs saved earlier in <dir> (no network)
  --out <dir>       where to save logs (default: $CRUNCH_SCRATCH/ci-logs/<run>)
  --grep <regex>    extra pattern for key lines (added to the default one)
  --max <n>         key lines shown per job (default 25)
  --width <n>       cut each shown line to n characters (default 220)
  --help            this text

Output: JOBS table, KEY LINES per failed job, OS DIFF table
(Windows only / Linux only / both), and summary.txt in the out folder.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const flagged = new Set(['--branch', '--workflow', '--from', '--out', '--grep', '--max', '--width']);
const positional = args.filter((a, i) => !a.startsWith('--') && !flagged.has(args[i - 1]));
const MAX = Number(opt('--max', 25));
const WIDTH = Number(opt('--width', 220));
const FROM = opt('--from', null);

const run = (cmd, a) => new Promise((res, rej) => execFile(cmd, a, { maxBuffer: 256 * 1024 * 1024, windowsHide: true },
  (err, stdout, stderr) => err ? rej(new Error(`${cmd} ${a.join(' ')} failed: ${(stderr || err.message).trim().split('\n')[0]}`)) : res(stdout)));

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const osOf = (name, log) => {
  const img = /Image: (\S+)/.exec(log.slice(0, 20000))?.[1] || '';
  const s = `${img} ${name}`.toLowerCase();
  if (s.includes('windows')) return 'windows';
  if (s.includes('macos')) return 'macos';
  if (s.includes('ubuntu') || s.includes('linux')) return 'linux';
  return 'unknown';
};
const BASE = /\bFAIL\b|##\[error\]|\bError\b|\bthrew\b|Process completed with exit code/;
const EXTRA = opt('--grep', null) ? new RegExp(opt('--grep', null)) : null;
// "job<TAB>step<TAB>2026-...Z text" -> { step, text }
const parse = (line) => {
  const p = line.split('\t');
  const rest = p.length >= 3 ? p.slice(2).join('\t') : line;
  return { step: p.length >= 3 ? p[1] : '', text: rest.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '') };
};
const cut = (s) => s.length > WIDTH ? s.slice(0, WIDTH - 1) + '…' : s;
// Signature for comparing across OSes: drop paths, numbers, durations.
const sig = (t) => t.replace(/##\[error\]/, '').replace(/[A-Za-z]:\\[^\s'"]+|\/(?:home|tmp|Users|mnt)\/[^\s'"]+/g, '<path>')
  .replace(/\d+(\.\d+)?\s?(ms|s)\b/g, '<t>').replace(/\s+/g, ' ').trim().slice(0, 140);

async function main() {
  let runId = positional[0];
  let jobs; let meta = {};
  let outDir;
  if (FROM) {
    outDir = path.resolve(FROM);
    const m = JSON.parse(fs.readFileSync(path.join(outDir, 'jobs.json'), 'utf8'));
    jobs = m.jobs; meta = m; runId = m.runId;
  } else {
    if (!runId) {
      const branch = opt('--branch', null) || (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      const wf = opt('--workflow', 'test');
      const list = JSON.parse(await run('gh', ['run', 'list', '--branch', branch, '--workflow', wf, '--status', 'failure', '--limit', '1', '--json', 'databaseId']));
      if (!list.length) { console.log(`no failed "${wf}" run on ${branch}`); return; }
      runId = String(list[0].databaseId);
    }
    const v = JSON.parse(await run('gh', ['run', 'view', runId, '--json', 'jobs,headSha,headBranch,workflowName,createdAt,conclusion,status']));
    jobs = v.jobs.map((j) => ({ id: String(j.databaseId), name: j.name, conclusion: j.conclusion || j.status,
      failedSteps: (j.steps || []).filter((s) => s.conclusion === 'failure').map((s) => s.name),
      steps: (j.steps || []).map((s) => ({ name: s.name, conclusion: s.conclusion || s.status })) }));
    meta = { runId, sha: v.headSha, branch: v.headBranch, workflow: v.workflowName, created: v.createdAt, conclusion: v.conclusion || v.status };
  }

  console.log(`RUN ${runId}  ${meta.workflow || ''}  ${meta.branch || ''}  ${(meta.sha || '').slice(0, 7)}  ${meta.created || ''}  ${meta.conclusion || ''}`);
  console.log('\nJOBS');
  for (const j of jobs) console.log(`  ${j.id.padEnd(13)} ${(j.conclusion || '').padEnd(10)} ${j.name}${j.failedSteps?.length ? `  [failed step: ${j.failedSteps.join(', ')}]` : ''}`);
  if (args.includes('--list')) return;

  const failed = jobs.filter((j) => j.conclusion === 'failure');
  if (!failed.length) { console.log('\nno failed jobs'); return; }
  if (!FROM) {
    const base = opt('--out', null) || (process.env.CRUNCH_SCRATCH ? path.join(process.env.CRUNCH_SCRATCH, 'ci-logs', runId) : null);
    if (!base) { console.error('set CRUNCH_SCRATCH or pass --out <dir> (never inside the repository)'); process.exit(2); }
    outDir = path.resolve(base);
    fs.mkdirSync(outDir, { recursive: true });
  }

  const table = new Map(); // sig -> Set(os)
  const summary = [];
  for (const j of failed) {
    const file = path.join(outDir, `${j.id}-${slug(j.name)}.log`);
    let log;
    if (FROM) log = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    else {
      try { log = await run('gh', ['run', 'view', '--job', j.id, '--log']); }
      catch (e) { log = ''; console.log(`\n  ! ${j.name}: ${e.message}`); }
      fs.writeFileSync(file, log);
    }
    const os = osOf(j.name, log);
    j.os = os;
    const lines = log.split(/\r?\n/);
    const hits = [];
    lines.forEach((l, i) => {
      const { step, text } = parse(l);
      if (BASE.test(text) || (EXTRA && EXTRA.test(text))) hits.push({ n: i + 1, step, text });
    });
    const failSteps = [...new Set(hits.filter((h) => /Process completed with exit code/.test(h.text)).map((h) => h.step))];
    const head = `\n== ${j.name}  (${os})  ${path.basename(file)}  ${lines.length} lines, ${hits.length} key lines`;
    console.log(head); summary.push(head);
    if (failSteps.length) { const s = `   failed steps: ${failSteps.join(' | ')}`; console.log(s); summary.push(s); }
    for (const h of hits.slice(0, MAX)) {
      const s = `   ${String(h.n).padStart(6)}  [${cut(h.step).slice(0, 40)}] ${cut(h.text)}`;
      console.log(s); summary.push(s);
    }
    if (hits.length > MAX) { const s = `   … ${hits.length - MAX} more (--max to show more, or grep -n the file)`; console.log(s); summary.push(s); }
    const keys = new Map([
      ...failSteps.map((s) => [`step: ${s}`, s]),
      ...hits.filter((h) => /\bFAIL\b|\bthrew\b/.test(h.text)).map((h) => [sig(h.text), h.step]),
    ]);
    for (const [k, step] of keys) {
      if (!table.has(k)) table.set(k, { os: new Set(), step });
      table.get(k).os.add(os);
    }
  }
  if (!FROM) fs.writeFileSync(path.join(outDir, 'jobs.json'), JSON.stringify({ ...meta, runId, jobs }, null, 2));

  const oses = [...new Set(failed.map((j) => j.os))];
  const allOs = ['windows', 'linux', 'macos'].filter((o) => jobs.some((j) => osOf(j.name, '') === o) || oses.includes(o));
  const out = ['\nOS DIFF (failed step / FAIL / threw lines, paths and times masked)'];
  out.push(`   ${'where'.padEnd(13)} ${allOs.map((o) => o.padEnd(8)).join(' ')} line`);
  // For "X only" rows: on the other OS, did the same step run? A step that was
  // skipped (an earlier step failed) proves nothing about that OS.
  const notRun = (step, s) => jobs.filter((j) => j.conclusion === 'failure' && !s.has(j.os) && j.os && j.os !== 'unknown')
    .filter((j) => { const st = (j.steps || []).find((x) => x.name === step); return !st || st.conclusion === 'skipped'; })
    .map((j) => j.name);
  const rows = [...table.entries()].map(([k, v]) => {
    const where = v.os.size > 1 ? 'both' : `${[...v.os][0]} only`;
    const nr = v.os.size > 1 || !v.step ? [] : notRun(v.step, v.os);
    return { k, s: v.os, where, note: nr.length ? `  (step not run in: ${nr.join(', ')})` : '' };
  }).sort((a, b) => a.where.localeCompare(b.where));
  for (const r of rows) out.push(`   ${r.where.padEnd(13)} ${allOs.map((o) => (r.s.has(o) ? 'X' : '-').padEnd(8)).join(' ')} ${cut(r.k)}${r.note}`);
  if (!rows.length) out.push('   (no FAIL / threw / failed-step lines found: read the saved logs)');
  out.push(`\nlogs: ${outDir}`);
  console.log(out.join('\n')); summary.push(...out);
  if (!FROM) fs.writeFileSync(path.join(outDir, 'summary.txt'), summary.join('\n') + '\n');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
