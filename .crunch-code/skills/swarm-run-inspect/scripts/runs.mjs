#!/usr/bin/env node
// Read-only table of Swarm run records (swarm/runs/*/run.json) and the
// swarm.verification of the matching session turn. Writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// a session in either form as one object (the new form: its head, messages.json and turn files)
import { readSession } from '../../../../server/session-files.js';

const HELP = `Usage: node <skill>/scripts/runs.mjs [count] [--id <runId>] [--data <dir>] [--json]

Lists the newest Swarm run records as a Markdown table.
  count        how many runs, newest first (default 5)
  --id <id>    only this run (folder name under swarm/runs, e.g. s46510b)
  --data <dir> data folder (default: CRUNCH_DATA_DIR, else ~/.crunch-code)
  --json       print the rows as JSON instead of a table

Columns: run, session, turn, status, timeLimitMin (cfg / limits), task and
turn limits, turns, active time, leader, agents folder, verification
(status and result count, from sessions/ via readSession), workspace.
"TIME=0" marks a run whose time limit is 0 (no time limit).`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const die = (msg) => { console.error(`runs: ${msg}`); process.exit(2); };
let count = 5, only = null, json = false;
let dataDir = process.env.CRUNCH_DATA_DIR || path.join(os.homedir(), '.crunch-code');
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = () => {
    const val = args[++i];
    if (val === undefined || val.startsWith('-')) die(`missing value for ${a}`);
    return val;
  };
  if (a === '--id') only = take();
  else if (a === '--data') dataDir = take();
  else if (a === '--json') json = true;
  else if (/^\d+$/.test(a)) {
    count = Number(a);
    if (count < 1) die('count must be >= 1');
  } else die(`Unknown argument: ${a} (see --help)`);
}

const runsDir = path.join(dataDir, 'swarm', 'runs');
if (!fs.existsSync(runsDir)) { console.error(`No runs folder: ${runsDir}`); process.exit(1); }

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const fmtMs = (ms) => {
  if (typeof ms !== 'number') return '-';
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};
const v = (x) => (x === undefined || x === null ? '-' : typeof x === 'object' ? JSON.stringify(x) : String(x)).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

let dirs = fs.readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory())
  .map((d) => {
    const file = path.join(runsDir, d.name, 'run.json');
    let mtime = 0;
    try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
    return { name: d.name, file, mtime };
  }).filter(Boolean)
  .sort((a, b) => b.mtime - a.mtime);
if (only) dirs = dirs.filter((d) => d.name === only);
else dirs = dirs.slice(0, count);
if (!dirs.length) { console.error(only ? `No run.json for ${only}` : 'No run.json found'); process.exit(1); }

const sessionCache = new Map();
function verificationOf(sessionId, turnId) {
  if (!sessionId) return '-';
  if (!sessionCache.has(sessionId)) {
    let s = null;
    try {
      s = readSession(path.join(dataDir, 'sessions'), sessionId, { events: false });
    } catch {
      s = null;
    }
    sessionCache.set(sessionId, s);
  }
  const s = sessionCache.get(sessionId);
  if (!s) return 'no session';
  const turns = Array.isArray(s.turns) ? s.turns : [];
  const t = turns.find((x) => x && x.id === turnId) || null;
  if (!t) return 'no turn';
  const ver = t.swarm && t.swarm.verification;
  if (!t.swarm) return 'no swarm';
  if (!ver) return 'none';
  const n = Array.isArray(ver.results) ? ver.results.length : 0;
  return `${ver.status || '?'} (${n} results${ver.check ? ', check' : ''})`;
}

const rows = dirs.map((d) => {
  const r = readJson(d.file);
  if (!r) return { run: d.name, status: 'unreadable run.json' };
  const cfgT = r.cfg ? r.cfg.timeLimitMin : undefined;
  const limT = r.limits ? r.limits.timeLimitMin : undefined;
  return {
    run: d.name,
    saved: new Date(d.mtime).toISOString().replace('T', ' ').slice(0, 16),
    sessionId: r.sessionId,
    turnId: r.turnId,
    status: r.status,
    limitReason: r.limitReason,
    cfgTimeLimitMin: cfgT,
    limits: r.limits,
    turns: r.turns,
    activeMs: r.activeMs,
    leader: r.leader,
    agentsDir: fs.existsSync(path.join(runsDir, d.name, 'agents')),
    verification: verificationOf(r.sessionId, r.turnId),
    workspace: r.workspace,
    timeZero: cfgT === 0 || limT === 0,
  };
});

if (json) { console.log(JSON.stringify(rows, null, 2)); process.exit(0); }

console.log(`runs folder: ${runsDir} (${rows.length} shown)\n`);
console.log('| run | saved | session | turn | status | limitReason | time cfg/limit | tasks | turn limit | turns | active | leader | agents/ | verification | workspace |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const x of rows) {
  const L = x.limits || {};
  const time = `${v(x.cfgTimeLimitMin)}/${v(L.timeLimitMin)}${x.timeZero ? ' TIME=0' : ''}`;
  console.log(`| ${x.run} | ${v(x.saved)} | ${v(x.sessionId)} | ${v(x.turnId)} | ${v(x.status)} | ${v(x.limitReason)} | ${time} | ${v(L.tasks)} | ${v(L.turns)} | ${v(x.turns)} | ${fmtMs(x.activeMs)} | ${v(x.leader)} | ${x.agentsDir ? 'yes' : 'no'} | ${v(x.verification)} | ${v(x.workspace)} |`);
}
const zero = rows.filter((x) => x.timeZero).length;
console.log(`\nTIME=0 (no time limit): ${zero} of ${rows.length}`);
