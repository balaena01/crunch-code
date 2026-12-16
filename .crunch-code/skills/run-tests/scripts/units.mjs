// Run the in-process unit check groups of scripts/server-test.js (scripts/lib/*-checks.mjs) one by one, in an
// isolated temp folder: TEMP/TMP/TMPDIR point into the scratch folder, CRUNCH_DATA_DIR is unset so
// scripts/lib/test-env.mjs makes a fresh test data folder there. Only FAIL lines, "<group>: done" lines and the final
// "checks," line are printed; the full output goes to units.log in the run folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `Usage: node units.mjs <group...> --scratch <absolute-path> [options]

Run from the repository root (or pass --repo). Runs the named unit check groups of
scripts/server-test.js in a child node with TEMP/TMP/TMPDIR inside the scratch folder and
CRUNCH_DATA_DIR unset (scripts/lib/test-env.mjs makes a test data folder there).

Groups: ${'%GROUPS%'}
  all = every group above, in this order.

Options:
  --scratch <dir>   absolute path outside the repository (required, not with --list)
  --repo <dir>      repository root (default: current folder)
  --width <n>       cut printed lines to n characters (default 200)
  --show <regex>    also print output lines matching this regex
  --keep            keep the temp folder (default: removed; the log stays)
  --os-temp         make the temp folder in the OS temp folder instead of the scratch
                    folder (the log still goes to the scratch folder). The scratch folder
                    is inside ~/.crunch-code, so a few path checks (gm "a write in another
                    folder", skills "the data folder") fail there; this tells them apart.
  --list            print the groups and exit
  --help            this text

Prints FAIL lines, "<group>: done, N checks, M failed" and the final
"node vX: N checks, M failed" line, then "exit N", the failed groups and the log path.
Exit code: 0 all passed, 1 a check failed or a group threw, 2 bad arguments.`;

// group -> [file in scripts/lib, export name]; every function gets { check, sleep, tmp }
const GROUPS = {
  datadir: ['datadir-checks.mjs', 'dataDirChecks'],
  keys: ['keys-checks.mjs', 'keyFileUnitChecks'],
  perm: ['perm-checks.mjs', 'permUnitChecks'],
  signin: ['signin-checks.mjs', 'signinUnitChecks'],
  pass: ['pass-checks.mjs', 'passUnitChecks'],
  rules: ['rules-checks.mjs', 'rulesUnitChecks'],
  suggest: ['rules-suggest-checks.mjs', 'suggestUnitChecks'],
  backstage: ['backstage-checks.mjs', 'backstageUnitChecks'],
  crunch: ['crunch-checks.mjs', 'crunchUnitChecks'],
  'acp-agents': ['acp-agents-checks.mjs', 'acpAgentsUnitChecks'],
  backdrop: ['backdrop-checks.mjs', 'backdropUnitChecks'],
  skills: ['skills-checks.mjs', 'skillsUnitChecks'],
  inflight: ['inflight-checks.mjs', 'inflightUnitChecks'],
  question: ['question-checks.mjs', 'questionUnitChecks'],
  gm: ['gm-checks.mjs', 'gmUnitChecks'],
  diagnostics: ['diagnostics-checks.mjs', 'diagnosticsUnitChecks'],
  outcome: ['outcome-checks.mjs', 'outcomeUnitChecks'],
  'session-store': ['session-store-checks.mjs', 'sessionStoreUnitChecks'],
  casino: ['casino-checks.mjs', 'casinoUnitChecks'],
  slot: ['slot-checks.mjs', 'slotUnitChecks'],
  storage: ['storage-checks.mjs', 'storageUnitChecks'],
};
const help = HELP.replace('%GROUPS%', Object.keys(GROUPS).join(' '));

const argv = process.argv.slice(2);

// ── child: runs the groups ──
if (argv[0] === '--child') {
  const repo = argv[1];
  const groups = argv.slice(2);
  const u = (p) => pathToFileURL(path.join(repo, p)).href;
  await import(u('scripts/lib/test-env.mjs')); // first: sets CRUNCH_DATA_DIR to a test folder in TEMP
  process.env.CRUNCH_CLI_SKILLS = 'off';
  process.env.CRUNCH_SKILLS_FIND = 'off';
  const { checkDataDir } = await import(u('scripts/lib/test-paths.mjs'));
  await checkDataDir(u('server/settings.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-units-'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let n = 0;
  let failed = 0;
  let g = '';
  let gn = 0;
  let gf = 0;
  const check = (ok, msg) => {
    n++;
    gn++;
    if (!ok) {
      failed++;
      gf++;
      console.log(`FAIL [${g}] ${String(msg).replace(/\s+/g, ' ')}`);
    }
  };
  for (g of groups) {
    gn = 0;
    gf = 0;
    const [file, fn] = GROUPS[g];
    try {
      const mod = await import(u(`scripts/lib/${file}`));
      await mod[fn]({ check, sleep, tmp });
    } catch (e) {
      failed++;
      gf++;
      console.log(`FAIL [${g}] threw: ${String(e?.stack || e).split('\n').slice(0, 3).join(' | ')}`);
    }
    console.log(`${g}: done, ${gn} checks, ${gf} failed`);
  }
  console.log(`node ${process.version}: ${n} checks, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

// ── parent: checks arguments, isolates, filters ──
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
const bad = (msg) => {
  console.error(`${msg}\n\n${help}`);
  process.exit(2);
};
if (flag('--help') || flag('-h')) {
  console.log(help);
  process.exit(0);
}
if (flag('--list')) {
  for (const [k, [f, fn]] of Object.entries(GROUPS)) console.log(`${k.padEnd(14)} scripts/lib/${f} ${fn}`);
  process.exit(0);
}
const scratch = opt('--scratch');
const repo = path.resolve(opt('--repo') || '.');
const widthArg = opt('--width');
const width = widthArg === undefined ? 200 : Number(widthArg);
const showArg = opt('--show');
const keep = flag('--keep');
const osTemp = flag('--os-temp');
if (!Number.isInteger(width) || width < 40) bad('--width must be a number >= 40');
let show = null;
if (showArg !== undefined) {
  try {
    show = new RegExp(showArg);
  } catch {
    bad('--show is not a valid regex');
  }
}
const unknown = argv.filter((a) => a.startsWith('-'));
if (unknown.length) bad(`unknown option: ${unknown.join(' ')}`);
let groups = argv.includes('all') ? Object.keys(GROUPS) : argv;
if (!groups.length) bad('name at least one group');
const wrong = groups.filter((g) => !GROUPS[g]);
if (wrong.length) bad(`unknown group: ${wrong.join(' ')}`);
groups = [...new Set(groups)];
if (!fs.existsSync(path.join(repo, 'scripts', 'lib', 'test-env.mjs'))) bad(`not the repository root: ${repo}`);
if (!scratch || !path.isAbsolute(scratch)) bad('--scratch must be an absolute path');

const real = (p) => {
  try {
    return fs.realpathSync(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
};
const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
const rel = path.relative(cmp(real(repo)), cmp(real(scratch)));
if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) bad('--scratch must be outside the repository');

fs.mkdirSync(scratch, { recursive: true });
const runDir = fs.mkdtempSync(path.join(scratch, 'units-'));
let tmpDir = path.join(runDir, 'tmp');
if (osTemp) tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-units-run-'));
else fs.mkdirSync(tmpDir);
const logPath = path.join(runDir, 'units.log');
const log = fs.createWriteStream(logPath);

const env = { ...process.env, TEMP: tmpDir, TMP: tmpDir, TMPDIR: tmpDir, CRUNCH_KERNEL_FETCH: 'off' };
delete env.CRUNCH_DATA_DIR;
console.log(`groups: ${groups.join(' ')}`);
const child = spawn(process.execPath, [process.argv[1], '--child', repo, ...groups], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });

const failedGroups = new Set();
const cut = (s) => (s.length > width ? `${s.slice(0, width - 3)}...` : s);
const onLine = (line) => {
  log.write(`${line}\n`);
  const m = /^FAIL \[([^\]]+)\]/.exec(line);
  if (m) failedGroups.add(m[1]);
  if (/^FAIL|: done, |checks, /.test(line) || (show && show.test(line))) console.log(cut(line));
};
const pump = (stream) => {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    lines.forEach(onLine);
  });
  stream.on('end', () => buf && onLine(buf));
};
pump(child.stdout);
pump(child.stderr);
const code = await new Promise((resolve) => {
  child.on('error', (e) => {
    log.write(`node launch failed: ${e.message}\n`);
    resolve(1);
  });
  child.on('close', (c, sig) => {
    if (sig) log.write(`node stopped by ${sig}\n`);
    resolve(c ?? 1);
  });
});
await new Promise((r) => log.end(r));
fs.writeFileSync(path.join(runDir, 'exit-code.txt'), `${code}\n`);
let left = '';
if (!keep) {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    left = ` (temp folder left: ${e.code || e.message})`;
  }
}
console.log(`exit ${code}`);
console.log(`failed groups: ${failedGroups.size ? [...failedGroups].join(' ') : 'none'}`);
console.log(`log: ${logPath}${keep ? `\ntemp: ${tmpDir}` : left}`);
process.exitCode = code;
