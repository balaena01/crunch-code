// Try other numbers on server/slot.js without editing it: each candidate runs scripts/slot-sim.mjs in its own
// child process, with some exported objects of server/slot.js changed in memory first. Prints one row per candidate.
//
//   node <skill>/scripts/tune.mjs --repo <repo> --try "QUOTAS.3=4500" --try "QUOTAS.3=5000,PATCH.testSuite.rarity=rare" -- --runs 1000
//
// Options:
//   --repo <dir>     the repository (default: the current folder)
//   --try "<sets>"   one candidate: comma-separated  path=value  (path into an export of server/slot.js).
//                    Give --try several times. "base" (or no --try) is the file as it is; it is always the first row.
//   --no-base        leave out the "base" row
//   --raw            also print each candidate's full slot-sim output
//   -- <args>        passed to scripts/slot-sim.mjs (for example --runs 1000, --check)
//
// Only a property of an exported object or array can change (QUOTAS.3, ODDS.epic, PRICES.rare, TICKETS.start,
// BUG_RATES.0, KINDS.full, PATCH.<id>.rarity, PATCH.<id>.fx.luck). A plain number export (SPINS, SLOTS, OFFERS ...)
// cannot be changed from outside: change it in the file. A path that does not exist yet is refused (typo guard).
// Values: a number, true/false, JSON ({...} or [...]), or else a string.
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const SELF = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);

const HELP = fs.readFileSync(SELF, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n');

function parseValue(s) {
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true' || s === 'false') return s === 'true';
  if (/^[[{]/.test(s)) return JSON.parse(s);
  return s;
}

function splitTopCommas(text) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < text.length) { cur += text[++i]; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '{' || ch === '[') { depth++; cur += ch; continue; }
    if (ch === '}' || ch === ']') { depth = Math.max(0, depth - 1); cur += ch; continue; }
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function parseSets(text) {
  if (!text || text === 'base') return [];
  return splitTopCommas(text).map((part) => {
    const i = part.indexOf('=');
    if (i < 1) throw new Error(`not path=value: "${part}"`);
    return [part.slice(0, i).trim(), parseValue(part.slice(i + 1).trim())];
  });
}

// ---- child: change the exports, then run slot-sim in this same process (same module instance)
if (argv[0] === '--child') {
  const repo = argv[1];
  const sets = JSON.parse(argv[2]);
  const rest = argv.slice(3);
  const slot = await import(pathToFileURL(path.join(repo, 'server', 'slot.js')).href);
  for (const [p, v] of sets) {
    const keys = p.split('.');
    if (keys.length < 2) throw new Error(`${p}: a plain export cannot be changed from outside; give a property path (for example QUOTAS.3)`);
    let o = slot;
    for (const k of keys.slice(0, -1)) {
      if (o == null || !(k in Object(o))) throw new Error(`${p}: "${k}" does not exist`);
      o = o[k];
    }
    const last = keys[keys.length - 1];
    if (typeof o !== 'object' || o === null || !(last in o)) throw new Error(`${p}: "${last}" does not exist`);
    o[last] = v;
  }
  process.argv = [process.argv[0], path.join(repo, 'scripts', 'slot-sim.mjs'), ...rest];
  await import(pathToFileURL(path.join(repo, 'scripts', 'slot-sim.mjs')).href);
} else {
  const dash = argv.indexOf('--');
  const own = dash >= 0 ? argv.slice(0, dash) : argv;
  const simArgs = dash >= 0 ? argv.slice(dash + 1) : [];
  if (own.includes('--help') || own.includes('-h')) {
    console.log(HELP);
    process.exit(0);
  }
  const die = (msg) => {
    console.error(`tune: ${msg}`);
    process.exit(2);
  };
  let repo = process.cwd();
  const tries = [];
  let base = true;
  let raw = false;
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    const take = () => {
      const v = own[++i];
      if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
      return v;
    };
    if (a === '--repo') repo = take();
    else if (a === '--try') tries.push(take());
    else if (a === '--no-base') base = false;
    else if (a === '--raw') raw = true;
    else die(`unknown option ${a} (see --help)`);
  }
  repo = path.resolve(repo);
  if (!fs.existsSync(path.join(repo, 'server', 'slot.js')) || !fs.existsSync(path.join(repo, 'scripts', 'slot-sim.mjs'))) {
    console.error(`✗ ${repo}: server/slot.js or scripts/slot-sim.mjs not found`);
    process.exit(2);
  }
  const cands = [...(base ? ['base'] : []), ...tries.filter((t) => t !== 'base')];
  try {
    for (const c of cands) parseSets(c); // fail early on a bad --try
  } catch (e) {
    die(e.message);
  }

  const run = (sets) =>
    new Promise((resolve) => {
      const ch = spawn(process.execPath, [SELF, '--child', repo, JSON.stringify(sets), ...simArgs], { cwd: repo, windowsHide: true });
      let out = '';
      ch.stdout.on('data', (d) => (out += d));
      ch.stderr.on('data', (d) => (out += d));
      ch.on('close', (code) => resolve({ code, out }));
    });

  const rows = [];
  for (const c of cands) {
    const r = await run(parseSets(c));
    const line = (bot) => r.out.split('\n').find((l) => l.startsWith(bot.padEnd(7) + ' '));
    const cols = (bot) => {
      const l = line(bot);
      if (!l) return null;
      const m = l.match(/^\S+\s+(\d+%)\s+(\d+%)\s+(\d+%)\s+(\d+%)\s+([\d.]+)\s+([\d.]+) \/ ([\d.]+) \/ ([\d.]+) min/);
      return m ? { reach: m.slice(1, 5), back: m[5], t50: m[6], tMax: m[8] } : null;
    };
    const g = cols('greedy');
    const rn = cols('random');
    const fails = r.out.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.slice(5).split(':')[0]);
    const warns = r.out.split('\n').filter((l) => l.startsWith('warn')).length;
    const checked = /SHIP IT estimate (in range|: \d+ number)/.test(r.out);
    const err = !g
      ? (r.out.split(/\r?\n/).find((l) => /^\w*Error: /.test(l)) || r.out.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || `exit ${r.code}`).trim()
      : '';
    rows.push({ c, g, rn, fails, warns, checked, err, code: r.code });
    if (raw) console.log(`===== ${c}\n${r.out.trim()}\n`);
  }

  const W = Math.max(9, ...rows.map((r) => r.c.length));
  console.log(`slot-sim ${simArgs.join(' ') || '(defaults)'}  repo ${path.basename(repo)}`);
  console.log(`${'candidate'.padEnd(W)}  greedy v0.1 v0.2 v0.3 v1.0  ret   | random ret | greedy p50/max min | check`);
  for (const r of rows) {
    if (r.err) {
      console.log(`${r.c.padEnd(W)}  ERROR ${r.err}`);
      continue;
    }
    const check = !r.checked ? '-' : r.fails.length ? `FAIL ${r.fails.join('; ')}` : 'ok';
    console.log(
      `${r.c.padEnd(W)}         ${r.g.reach.map((x) => x.padStart(4)).join(' ')}  ${r.g.back.padStart(4)}  |  ${(r.rn ? r.rn.back : '?').padStart(8)}  |  ${r.g.t50.padStart(5)} / ${r.g.tMax.padStart(4)}       | ${check}${r.warns ? ` (warn ${r.warns})` : ''}`,
    );
  }
  process.exit(rows.some((r) => r.err) ? 1 : 0);
}
