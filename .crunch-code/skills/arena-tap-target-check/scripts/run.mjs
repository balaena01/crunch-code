#!/usr/bin/env node
// Runs coin-check.mjs through test-server-scenario's scenario.mjs (test server, mock model, headless browser) and
// prints one line per view: ◆ pixels / "Cr" pixels and ✓ or ✗. With --base it also runs the same check on a copy of
// the last commit (git archive HEAD) and prints "before -> after". Only the processes scenario.mjs starts are stopped.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELP = `Usage: node <skill>/scripts/run.mjs [options]   (run from the Crunch Code repository folder)

Checks where the coins of a TAP on the idle ARENA land: on the ◆ of the Cr counter, or on its "Cr" label.
Views: desk (1440x900), phone (390x844, upright), phone-landscape (844x390).
Pass: pixels at ◆ > 50 and > 3 x pixels at "Cr".

  --port <n>       test server port (default 3955; 3939 is refused)
  --work <dir>     your scratch folder: shots go to <dir>/coin-shots, the HEAD copy to <dir>/coin-head
  --base           also run on a copy of the last commit and print "before -> after" (needs --work)
  --root <dir>     the repository (default: the current folder)
  --dry-run        print the commands, start nothing
  --help           this text
`;

function parseArgs(argv) {
  const o = { port: 3955, work: null, base: false, root: process.cwd(), dry: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--port') o.port = Number(take());
    else if (a === '--work') o.work = path.resolve(take());
    else if (a === '--base') o.base = true;
    else if (a === '--root') o.root = path.resolve(take());
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65534) throw new Error('--port needs an integer from 1024 to 65534');
  if (o.port === 3939 || (o.base && o.port + 1 === 3939)) throw new Error('port 3939 is the main server: use another port');
  if (o.base && !o.work) throw new Error('--base needs --work <your scratch folder>');
  if (o.work) {
    const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const rel = path.relative(norm(real(o.root)), norm(real(o.work)));
    if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
      throw new Error('--work must be outside the repository');
    }
  }
  return o;
}

// one run of scenario.mjs; returns { view: { ok, gem, label } } and the exit code
function runOnce(o, root, port, label) {
  const scenario = path.join(o.root, '.crunch-code', 'skills', 'test-server-scenario', 'scripts', 'scenario.mjs');
  const args = [scenario, '--root', root, '--port', String(port), '--prompt', '[skill-repeat] first', '--check', path.join(HERE, 'coin-check.mjs')];
  const env = { ...process.env };
  if (o.work) {
    env.COIN_CHECK_SHOTS = path.join(o.work, 'coin-shots', label);
    if (!o.dry) fs.mkdirSync(env.COIN_CHECK_SHOTS, { recursive: true });
  }
  console.log(`[${label}] node ${args.map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' ')}`);
  if (o.dry) return { views: {}, code: 0 };
  if (!fs.existsSync(scenario)) throw new Error(`no ${scenario} (the test-server-scenario skill is needed)`);
  const r = spawnSync(process.execPath, args, { cwd: o.root, env, encoding: 'utf8', timeout: 290000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const views = {};
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^([✓✗]) ([\w-]+): the coins land .*pixels at ◆ (\d+), at "Cr" (\d+)/);
    if (m) views[m[2]] = { ok: m[1] === '✓', gem: Number(m[3]), label: Number(m[4]) };
    else if (/^✗ |^\d+ failed|^all passed/.test(line)) console.log(`[${label}] ${line}`);
  }
  if (r.error) console.error(`[${label}] spawn error: ${r.error.code || r.error.message}`);
  else if ((r.status ?? 1) !== 0 && !Object.keys(views).length) {
    const tail = out.trim().split(/\r?\n/).slice(-5).join('\n');
    if (tail) console.error(`[${label}] ${tail}`);
  }
  return { views, code: r.error ? 1 : (r.status ?? 1) };
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (o.help) return void process.stdout.write(HELP);
  if (!fs.existsSync(path.join(o.root, 'scripts', 'lib', 'testserver.mjs'))) {
    console.error(`error: ${o.root} is not the Crunch Code repository (run from it, or give --root)`);
    process.exit(2);
  }

  let before = null;
  if (o.base) {
    const copy = path.join(o.work, 'coin-head');
    console.log(`[before] git archive HEAD -> ${copy}`);
    if (!o.dry) {
      fs.rmSync(copy, { recursive: true, force: true });
      fs.mkdirSync(copy, { recursive: true });
      const g = spawnSync('git', ['archive', '--format=tar', '-o', path.join(copy, 'head.tar'), 'HEAD'], { cwd: o.root, encoding: 'utf8' });
      if (g.status !== 0) throw new Error(`git archive: ${g.stderr}`);
      const t = spawnSync('tar', ['-xf', 'head.tar'], { cwd: copy, encoding: 'utf8' });
      if (t.status !== 0) throw new Error(`tar: ${t.stderr}`);
      fs.rmSync(path.join(copy, 'head.tar'), { force: true });
    }
    before = runOnce(o, copy, o.port + 1, 'before');
  }
  const after = runOnce(o, o.root, o.port, 'after');
  if (o.dry) return void console.log('(dry run: nothing started)');

  const fmt = (v) => (v ? `◆ ${v.gem} / Cr ${v.label} ${v.ok ? '✓' : '✗'}` : '(no result)');
  console.log('\nview             ' + (before ? 'before (HEAD)              -> ' : '') + 'after (working tree)');
  for (const view of ['desk', 'phone', 'phone-landscape']) {
    console.log(`${view.padEnd(17)}${before ? fmt(before.views[view]).padEnd(27) + '-> ' : ''}${fmt(after.views[view])}`);
  }
  const passed = ['desk', 'phone', 'phone-landscape'].every((v) => after.views[v]?.ok) && after.code === 0;
  console.log(passed ? 'RESULT all views pass' : 'RESULT some views fail (read the ✗ lines above)');
  process.exitCode = passed ? 0 : 1;
}

try {
  main();
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exitCode = 2;
}
