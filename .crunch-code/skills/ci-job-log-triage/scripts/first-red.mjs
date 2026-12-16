#!/usr/bin/env node
// Find where CI went red: the last green run and the first red run of a workflow,
// the commits between them that touch the paths a failed job reads, and whether
// the failed steps already existed in the workflow file at the green commit.
// Reads only (gh run list / gh run view / git log / git show). Writes nothing.
import { execFile } from 'node:child_process';

const HELP = `usage: node first-red.mjs [options]

  --workflow <name>  workflow name or file (default: test)
  --file <path>      workflow file in the repo (default: .github/workflows/<workflow>.yml)
  --branch <name>    branch (default: current git branch)
  --limit <n>        runs to read from gh run list (default 30)
  --paths <a,b,...>  paths for git log (default: web/js,scripts,.github/workflows)
  --green <sha>      use this commit as the last green one (skip the run search)
  --red <sha>        use this commit as the first red one (skip the run search)
  --help             this text

Output: RUNS (newest first, LAST GREEN / FIRST RED marked), FAILED JOBS of the
first red run, COMMITS in green..red on --paths (plus how many others), DIFF STAT,
WORKFLOW AT GREEN (did each failed step exist then), and NEXT commands.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };

const sh = (cmd, a) => new Promise((res, rej) => execFile(cmd, a, { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  (err, stdout, stderr) => err ? rej(new Error(`${cmd} ${a.join(' ')} failed: ${(stderr || err.message).trim().split('\n')[0]}`)) : res(stdout)));
const short = (s) => (s || '').slice(0, 7);
const has = async (sha) => { try { await sh('git', ['cat-file', '-e', `${sha}^{commit}`]); return true; } catch { return false; } };

// Step names as GitHub shows them: "name:", else "Run <first line of run>", else "Run <uses>".
function stepNames(yml) {
  const out = []; const lines = yml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)-\s+(name|run|uses):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const ind = m[1].length; const fields = {};
    const take = (k, v, j) => {
      if (k === 'run' && /^[|>][-+]?\s*$/.test(v)) v = (lines[j + 1] || '').trim();
      fields[k] = fields[k] || v.trim().replace(/^['"]|['"]$/g, '');
    };
    take(m[2], m[3], i);
    for (let j = i + 1; j < lines.length; j++) {
      const f = /^(\s*)(name|run|uses):\s*(.*)$/.exec(lines[j]);
      const lead = (/^(\s*)/.exec(lines[j]) || ['', ''])[1].length;
      if (lines[j].trim() && lead <= ind) break;
      if (f && f[1].length === ind + 2) take(f[2], f[3], j);
    }
    out.push(fields.name || (fields.run ? `Run ${fields.run}` : `Run ${fields.uses}`));
  }
  return out;
}

async function main() {
  const wf = opt('--workflow', 'test');
  const file = opt('--file', wf.endsWith('.yml') || wf.endsWith('.yaml') ? (wf.includes('/') ? wf : `.github/workflows/${wf}`) : `.github/workflows/${wf}.yml`);
  const branch = opt('--branch', null) || (await sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const paths = opt('--paths', 'web/js,scripts,.github/workflows').split(',').map((s) => s.trim()).filter(Boolean);
  let green = opt('--green', null); let red = opt('--red', null); let redRun = null;

  if (!green || !red) {
    const limit = opt('--limit', '30');
    const runs = JSON.parse(await sh('gh', ['run', 'list', '--workflow', wf, '--branch', branch, '--limit', limit,
      '--json', 'databaseId,headSha,conclusion,status,createdAt,event']));
    // newest first; only completed success/failure decide the boundary
    let firstRed = null; let lastGreen = null;
    for (const r of runs) {
      if (r.status !== 'completed') continue;
      if (r.conclusion === 'failure') { if (!lastGreen) firstRed = r; continue; }
      if (r.conclusion === 'success') {
        if (!firstRed) { console.log(`newest completed "${wf}" run on ${branch} is green (${short(r.headSha)} ${r.createdAt}). Nothing to narrow.`); }
        lastGreen = r; break;
      }
    }
    console.log(`RUNS  ${wf} on ${branch}  (newest first, ${runs.length} read)`);
    for (const r of runs) {
      const mark = r === firstRed ? '  <- FIRST RED' : r === lastGreen ? '  <- LAST GREEN' : '';
      console.log(`  ${String(r.databaseId).padEnd(12)} ${short(r.headSha)}  ${(r.conclusion || r.status).padEnd(10)} ${r.createdAt}  ${r.event}${mark}`);
      if (r === lastGreen) break;
    }
    if (!firstRed) return;
    if (!lastGreen) { console.log(`\nno green run in the last ${runs.length}: raise --limit or pass --green <sha>`); return; }
    green = green || lastGreen.headSha; red = red || firstRed.headSha; redRun = firstRed;
  }

  console.log(`\nRANGE  ${short(green)} (green) .. ${short(red)} (red)`);
  for (const s of [green, red]) if (!(await has(s))) { console.log(`  commit ${short(s)} is not in this clone: git fetch, then run again`); return; }

  let failedSteps = [];
  if (redRun) {
    const v = JSON.parse(await sh('gh', ['run', 'view', String(redRun.databaseId), '--json', 'jobs']));
    console.log(`\nFAILED JOBS of run ${redRun.databaseId}`);
    for (const j of v.jobs.filter((x) => x.conclusion === 'failure')) {
      const st = (j.steps || []).filter((s) => s.conclusion === 'failure').map((s) => s.name);
      failedSteps.push(...st);
      console.log(`  ${j.name}  [failed step: ${st.join(', ') || '?'}]`);
    }
    failedSteps = [...new Set(failedSteps)];
  }

  const all = (await sh('git', ['log', '--oneline', `${green}..${red}`])).trim().split('\n').filter(Boolean);
  const hit = (await sh('git', ['log', '--format=%h %ad %s', '--date=short', `${green}..${red}`, '--', ...paths])).trim().split('\n').filter(Boolean);
  console.log(`\nCOMMITS on ${paths.join(' ')}  (${hit.length} of ${all.length} in the range)`);
  for (const l of hit) console.log(`  ${l.slice(0, 160)}`);
  if (!hit.length) console.log('  (none: the change came from outside these paths, the runner, or a dependency; widen --paths)');
  const hitIds = new Set(hit.map((l) => l.split(' ')[0]));
  const others = all.filter((l) => !hitIds.has(l.split(' ')[0]));
  if (others.length) {
    console.log(`\nOTHER COMMITS  (top folders they touch; add one to --paths if the failed job reads it)`);
    for (const l of others.slice(0, 20)) {
      const files = (await sh('git', ['show', '--name-only', '--format=', l.split(' ')[0]])).trim().split('\n').filter(Boolean);
      const dirs = [...new Set(files.map((f) => f.includes('/') ? f.split('/')[0] + '/' : f))].slice(0, 6).join(' ');
      console.log(`  ${l.slice(0, 100)}  [${dirs}]`);
    }
    if (others.length > 20) console.log(`  … ${others.length - 20} more`);
  }
  if (hit.length) {
    const stat = (await sh('git', ['diff', '--stat=120', `${green}..${red}`, '--', ...paths])).trim().split('\n');
    console.log('\nDIFF STAT');
    for (const l of stat.slice(-40)) console.log(`  ${l}`);
  }

  console.log(`\nWORKFLOW AT GREEN  ${file}`);
  let oldYml = '';
  try { oldYml = await sh('git', ['show', `${green}:${file}`]); } catch { console.log(`  ${file} did not exist at ${short(green)}`); }
  if (oldYml) {
    const names = stepNames(oldYml);
    const changed = (await sh('git', ['diff', '--stat', `${green}..${red}`, '--', file])).trim();
    console.log(`  ${names.length} steps then; file ${changed ? 'changed' : 'unchanged'} in the range`);
    for (const s of failedSteps) {
      const cmd = s.replace(/^Run /, '');
      const there = names.includes(s) || oldYml.includes(cmd);
      console.log(`  ${there ? 'EXISTED' : 'NEW    '}  ${s}`);
    }
    if (!failedSteps.length) console.log('  (no failed step names: pass the run search, or read the file with git show)');
  }

  console.log('\nNEXT');
  if (redRun) console.log(`  node scripts/triage.mjs ${redRun.databaseId}`);
  console.log(`  git show ${short(green)}:${file}`);
  console.log(`  git diff ${short(green)}..${short(red)} -- ${paths.join(' ')}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
