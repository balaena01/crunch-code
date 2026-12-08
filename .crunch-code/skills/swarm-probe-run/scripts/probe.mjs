#!/usr/bin/env node
// Run one mock Swarm goal on a throwaway test server, once per permission mode (default: full, then edit),
// print the lines a check needs (status, swarm.* events, each agent's calls and notes, the output files),
// then a table that compares the modes row by row (SAME / DIFF).
// Stops only the server process ids it started; removes only the temp folders it made.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `Usage: node <skill>/scripts/probe.mjs --goal "<goal with [marker]>" [options]

Runs the goal as a mock Swarm turn on a test server (fake CLIs, temp data folder),
once for each mode, and compares the results.

Options:
  --goal <text>     the goal; the mock picks its scenario from [marker] (server/swarm/mockagents.js)
  --repo <dir>      the Crunch Code repository (default: current folder)
  --port <n>        test server port (default 3946; never 3939)
  --modes <list>    permission modes, comma-separated (default full,edit)
  --files <list>    project files to print after the run (default b.txt,c.txt)
  --agents <list>   agent logs to print (default A,B,C)
  --wait <s>        seconds to wait for the Swarm to end (default 200)
  --link            make node_modules/dep and set linkIgnoredDirs (the [link-check] setup)
  --quiet           print only the status lines and the comparison table
  --help            this text`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const die = (msg) => {
  console.error(`swarm-probe: ${msg}`);
  process.exit(2);
};
const opts = {};
const VAL_FLAGS = new Set(['--goal', '--repo', '--port', '--modes', '--files', '--agents', '--wait']);
let link = false;
let quiet = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--link') { link = true; continue; }
  if (a === '--quiet') { quiet = true; continue; }
  if (VAL_FLAGS.has(a)) {
    const v = argv[++i];
    if (v === undefined || (a !== '--goal' && v.startsWith('-'))) die(`missing value for ${a}`);
    opts[a] = v;
    continue;
  }
  die(`unknown option or argument: ${a}`);
}
const opt = (name, def) => (opts[`--${name}`] !== undefined ? opts[`--${name}`] : def);
const list = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);
const goal = opt('goal', null);
if (!goal) die('--goal is needed (see --help)');
const root = path.resolve(opt('repo', process.cwd()));
const port = Number(opt('port', 3946));
const modes = list(opt('modes', 'full,edit'));
const files = list(opt('files', 'b.txt,c.txt'));
const agents = list(opt('agents', 'A,B,C'));
const waitS = Number(opt('wait', 200));
if (port === 3939) die('port 3939 is the server in daily use: use another port');
if (!Number.isInteger(port) || port < 1024 || port > 65535) die('--port wants an integer (1024-65535)');
if (!Number.isFinite(waitS) || waitS <= 0) die('--wait wants a positive number of seconds');
if (!modes.length) die('--modes must list at least one mode');
const lib = path.join(root, 'scripts', 'lib', 'testserver.mjs');
if (!fs.existsSync(lib)) {
  console.error(`not a Crunch Code repository (no scripts/lib/testserver.mjs): ${root}`);
  process.exit(2);
}
const { keeper, startServer, request } = await import(pathToFileURL(lib).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keep = keeper({ log: null });
const say = (...a) => {
  if (!quiet) console.log(...a);
};
const one = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').slice(0, n);

async function runMode(mode) {
  const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
  const world = fs.mkdtempSync(path.join(scratchBase, 'crunch-swprobe-'));
  keep.dirs.add(world);
  const out = { mode, status: '(none)', end: '', counts: {}, files: {} };
  let srv = null;
  try {
    srv = await startServer({ root, world, port, keep });
    const ws = srv.ws;
    const g = (...a) => execFileSync('git', a, { cwd: ws, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    g('init', '-q');
    g('checkout', '-q', '-b', 'main');
    g('config', 'user.name', 'Tester');
    g('config', 'user.email', 'tester.local'); // git does not check the form; no address in the skill
    g('config', 'commit.gpgsign', 'false');
    if (link) fs.writeFileSync(path.join(ws, '.gitignore'), 'node_modules/\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    if (link) {
      fs.mkdirSync(path.join(ws, 'node_modules', 'dep'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
      const put = await request(port, 'PUT', '/api/orchestrator/config', { linkIgnoredDirs: ['node_modules'] });
      if (!put || put.error) throw new Error(`config PUT failed: ${one(JSON.stringify(put), 200)}`);
      say('config linkIgnoredDirs:', JSON.stringify(put.linkIgnoredDirs));
    }
    const S = await request(port, 'POST', '/api/sessions', { workspace: ws, permission: mode, orch: { enabled: true, kind: 'swarm' } });
    if (!S || !S.id) throw new Error(`session not made: ${one(JSON.stringify(S), 200)}`);
    const turnRes = await request(port, 'POST', `/api/sessions/${S.id}/turn`, { content: goal, display: { text: goal } });
    if (!turnRes || turnRes.error || !turnRes.turnId) throw new Error(`turn not started: ${one(JSON.stringify(turnRes), 200)}`);
    let last = null;
    for (let i = 0; i < waitS * 2; i++) {
      const d = await request(port, 'GET', `/api/sessions/${S.id}`);
      last = d && d.turns ? d.turns[d.turns.length - 1] : null;
      if (last && last.swarm && last.swarm.status) break;
      await sleep(500);
    }
    if (!(last && last.swarm && last.swarm.status)) {
      out.status = '(no status: timed out or not a Swarm turn)';
      say('turn:', one(JSON.stringify(last && { outcome: last.outcome, kind: last.kind, n: (last.events || []).length, tail: (last.events || []).slice(-6) }), 1500));
    } else out.status = last.swarm.status;
    const evs = (last && last.events) || [];
    const start = evs.find((e) => e.type === 'swarm.start') || {};
    say(`status: ${out.status}  place: ${JSON.stringify(start.place)}`);
    for (const e of evs.filter((x) => ['swarm.status', 'swarm.refused', 'swarm.check', 'swarm.end'].includes(x.type))) {
      const text = one(JSON.stringify({ ...e, t: undefined, seq: undefined, verification: undefined, log: undefined }), 260);
      say(' ', e.type, text);
      // commit ids and the temp folder differ on every run: hide them so the modes compare
      if (e.type === 'swarm.end') out.end = one(JSON.stringify({ ...e, type: undefined, t: undefined, seq: undefined, id: undefined, verification: undefined, log: undefined }).replace(/\b[0-9a-f]{40}\b/g, '<sha>'), 200);
    }
    const count = (k) => (out.counts[k] = (out.counts[k] || 0) + 1);
    for (const e of evs) if (String(e.type).startsWith('swarm.')) count(e.type);
    for (const a of agents) {
      if (!start.id) continue;
      const l = await request(port, 'GET', `/api/sessions/${S.id}/swarm/agents/${a}?run=${start.id}`);
      say(`-- ${a}`);
      for (const e of (l && l.events) || []) {
        if (e.type === 'tool.call') say('   call', e.name, one(e.args, 120));
        else if (e.type === 'tool.result') {
          say('   ->', e.ok, one(e.output || e.summary, 220));
          if (e.ok === false) count(`${a} refused`);
        } else if (e.type === 'swarm.note' || e.type === 'swarm.turn') {
          say('  ', e.type, one(e.text || e.why, 220));
          count(`${a} ${e.type}`);
        }
      }
    }
    for (const f of files) {
      const p = path.join(ws, f);
      out.files[f] = fs.existsSync(p) ? one(JSON.stringify(fs.readFileSync(p, 'utf8')), 80) : '(missing)';
      say(`${f}: ${out.files[f]}`);
    }
    if (link) out.files['node_modules/dep'] = String(fs.existsSync(path.join(ws, 'node_modules', 'dep', 'index.js')));
  } catch (err) {
    out.status = `(error: ${one(err && err.message, 200)})`;
    console.log(`status: ${out.status}`);
  } finally {
    if (srv) await keep.stopAndWait(srv.pid);
    await keep.removeDir(world);
    if (fs.existsSync(world)) console.log(`(could not remove ${world})`);
  }
  return out;
}

const results = [];
for (const m of modes) {
  console.log(`\n==== mode ${m} ====`);
  const r = await runMode(m);
  if (quiet) console.log(`status: ${r.status}`);
  results.push(r);
}

// comparison: one row per thing, one column per mode
const rows = [['status', (r) => r.status], ['end (swarm.end)', (r) => r.end || '-']];
const keys = [...new Set(results.flatMap((r) => Object.keys(r.counts)))].sort();
for (const k of keys) rows.push([`n ${k}`, (r) => String(r.counts[k] || 0)]);
for (const f of [...new Set(results.flatMap((r) => Object.keys(r.files)))]) rows.push([f, (r) => r.files[f] || '-']);
const cell = (s) => String(s).replace(/\|/g, '\\|');
console.log(`\n## compare: ${one(goal, 80)}\n`);
console.log(`| row | ${results.map((r) => r.mode).join(' | ')} | same |`);
console.log(`|---|${results.map(() => '---').join('|')}|---|`);
let diff = 0;
for (const [name, get] of rows) {
  const v = results.map(get);
  const same = v.every((x) => x === v[0]);
  if (!same) diff++;
  console.log(`| ${cell(name)} | ${v.map(cell).join(' | ')} | ${same ? 'SAME' : 'DIFF'} |`);
}
console.log(`\nrows: ${rows.length}, DIFF: ${diff}`);
const bad = results.some((r) => r.status.startsWith('(error') || r.status.startsWith('(no status'));
process.exit(bad ? 1 : 0);
