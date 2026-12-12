#!/usr/bin/env node
// A fake GitHub CLI for the tests (CRUNCH_GH_BIN): never asks GitHub. GameMaster's CI watching (server/gm/ci.js) runs
//   gh --version · gh auth status · gh run list -R o/r --commit <sha> --json … · gh run view <id> -R o/r --json jobs
//   gh run view <id> -R o/r --log-failed
// What it answers comes from FAKE_GH_DIR/plan.json, by commit (or "*" for any):
//   { "<sha>": { "appear": 1, "runs": [ { "id": 11, "name": "test", "polls": 2, "conclusion": "failure",
//                 "jobs": [ { "name": "test (ubuntu-latest)", "conclusion": "failure" } ], "log": "…" } ] },
//     "loggedOut": false, "missing": false }
//   appear: the lists before its runs show up (0: at once); polls: the lists a run is in progress before it completes
//   (null: it never completes). Each run list of a commit is counted in FAKE_GH_DIR/count-<sha>; every call is written
//   to FAKE_GH_DIR/calls.log (the repository owner is omitted).
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.FAKE_GH_DIR || '';
const args = process.argv.slice(2);
const out = (s) => process.stdout.write(s);
const fail = (s, code = 1) => {
  process.stderr.write(`${s}\n`);
  process.exit(code);
};
let plan = {};
try {
  plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
} catch {
  plan = {};
}
if (dir) {
  try {
    const safe = args.map((arg, i) => args[i - 1] === '-R' ? arg.split('/').pop() : arg);
    fs.appendFileSync(path.join(dir, 'calls.log'), `${safe.join(' ')}\n`);
  } catch {
    /* no log */
  }
}
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const planOf = (sha) => plan[sha] || Object.entries(plan).find(([k]) => k.length >= 7 && sha && sha.startsWith(k))?.[1] || plan['*'] || { runs: [] };

// ("missing": true acts as a gh that is not there: it cannot even say its version)
if (plan.missing) fail('gh: not found', 127);
if (args[0] === '--version') {
  out('gh version 9.9.9 (fake)\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  if (plan.loggedOut) fail('You are not logged into any GitHub hosts. To log in, run: gh auth login');
  process.stderr.write('github.com\n  ✓ Logged in to github.com account fake-user (keyring)\n  - Token: gho_************************************\n');
  process.exit(0);
}
if (args[0] === 'run' && args[1] === 'list') {
  const sha = opt('--commit') || '';
  const p = planOf(sha);
  if (p.fail) fail(p.fail);
  const countFile = path.join(dir, `count-${sha.slice(0, 12)}`);
  let n = 0;
  try {
    n = Number(fs.readFileSync(countFile, 'utf8')) || 0;
  } catch {
    n = 0;
  }
  n++;
  try {
    fs.writeFileSync(countFile, String(n));
  } catch {
    /* not counted */
  }
  const seen = n - (p.appear || 0);
  const branch = opt('--branch');
  const runs = seen <= 0 ? [] : (p.runs || []).filter((r) => !branch || !r.branch || r.branch === branch).map((r) => {
    const done = r.polls != null && seen > r.polls;
    return { databaseId: r.id, name: r.name, workflowName: r.name, headBranch: r.branch || branch, headSha: r.sha || sha, status: done ? 'completed' : 'in_progress', conclusion: done ? r.conclusion : '' };
  });
  out(`${JSON.stringify(runs)}\n`);
  process.exit(0);
}
if (args[0] === 'run' && args[1] === 'view') {
  const id = Number(args[2]);
  const run = Object.values(plan).flatMap((p) => (p && Array.isArray(p.runs) ? p.runs : [])).find((r) => r.id === id);
  if (!run) fail(`could not find any workflow run with ID ${args[2]}`);
  if (args.includes('--log-failed')) {
    out(String(run.log || ''));
    process.exit(0);
  }
  if (opt('--json') === 'jobs') {
    out(`${JSON.stringify({ jobs: run.jobs || [] })}\n`);
    process.exit(0);
  }
}
fail(`unknown command "${args.join(' ')}" for the fake gh`);
