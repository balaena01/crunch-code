#!/usr/bin/env node
// Builds a detached worktree of HEAD, applies the working tree's uncommitted changes to it as a binary patch
// (minus local-only files), copies chosen untracked files, and checks that the worktree now matches what will be
// committed. Also removes that worktree afterwards. Runs git with execFile (no shell). Never commits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node precommit-overlay.mjs <make|check|sh-prep|remove> [options]

  make     create a detached worktree of HEAD at --dir, apply "git diff --binary HEAD" (minus --exclude),
           copy the --add files, then run "check"
  check    compare the worktree with the repository: every changed path (minus --exclude) must have the
           same content (git hash-object, so line-ending filters apply the same way); print the worktree's
           "git status --short"
  sh-prep  prepare shell/target/release/crunch-sh(.exe) inside --dir: reuse a matching binary when shell/
           has no changes, or run cargo clippy + test + release build using a shared CARGO_TARGET_DIR
  remove   "git worktree remove --force" the folder (only a folder listed by "git worktree list")

  --repo <dir>          repository (default: current folder)
  --dir <dir>           the worktree folder (must not exist for make; put it in your scratch folder)
  --logs <dir>          where head.txt, work.patch and the lists go (default: <dir>-logs)
  --cargo-target <dir>  shared CARGO_TARGET_DIR for sh-prep (default: env CARGO_TARGET_DIR, or sibling cargo-target)
  --force-build         sh-prep: run cargo clippy + test + build even when shell/ is unchanged
  --exclude <path>      leave this path out of the patch (repeatable). Default: .crunch-code/prohibitions.json
  --no-default-exclude  drop the default exclude
  --add <path>          also copy this untracked file or folder (repeatable). Untracked files are NOT in the patch
  --add-all-untracked   copy every untracked file (git ls-files --others --exclude-standard) except --exclude
  --dry-run             make/sh-prep: print what would happen, create nothing
  --help                this text

Exit code: 0 = ok (check: every path SAME), 1 = a step failed or a path differs, 2 = bad arguments.`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(argv.length ? 0 : 2); }
const cmd = argv[0];
const VALUED = new Set(['--repo', '--dir', '--logs', '--exclude', '--add', '--cargo-target']);
const FLAGS = new Set(['--no-default-exclude', '--add-all-untracked', '--dry-run', '--force-build']);
const vals = new Map();
const flagSet = new Set();
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (VALUED.has(a)) {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${a} needs a value`); process.exit(2); }
    if (!vals.has(a)) vals.set(a, []);
    vals.get(a).push(v);
  } else if (FLAGS.has(a)) {
    flagSet.add(a);
  } else {
    console.error(`unknown argument: ${a}`); process.exit(2);
  }
}
const many = (name) => vals.get(name) || [];
const one = (name) => many(name)[0];
const has = (name) => flagSet.has(name);

const repo = path.resolve(one('--repo') || '.');
const dir = one('--dir') ? path.resolve(one('--dir')) : null;
const logs = path.resolve(one('--logs') || (dir ? dir + '-logs' : '.'));
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
const excludes = [...(has('--no-default-exclude') ? [] : ['.crunch-code/prohibitions.json']), ...many('--exclude')].map(norm);
const adds = many('--add').map(norm);
const dry = has('--dry-run');

const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const insideDir = (base, target) => {
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(base)), cmp(realOrResolve(target)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const insideRepo = (target) => insideDir(repo, target);

if (!['make', 'check', 'sh-prep', 'remove'].includes(cmd)) { console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exit(2); }
if (!dir) { console.error('--dir is required'); process.exit(2); }
if (insideRepo(dir)) {
  console.error('--dir must be outside the repository (use your scratch folder)'); process.exit(2);
}
if (insideRepo(logs)) {
  console.error('--logs must be outside the repository (use your scratch folder)'); process.exit(2);
}

const git = (cwd, args, opts = {}) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: opts.buffer ? null : 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
const lines = (s) => s.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
const excluded = (p) => excludes.some((e) => p === e || p.startsWith(e + '/'));
const listedWorktrees = () => lines(git(repo, ['worktree', 'list', '--porcelain']))
  .filter((l) => l.startsWith('worktree ')).map((l) => path.resolve(l.slice(9)).toLowerCase());

function changedPaths() {
  // Tracked changes vs HEAD (with deletions), plus the untracked files that will be copied.
  const tracked = lines(git(repo, ['diff', '--name-status', '--no-renames', 'HEAD'])).map((l) => {
    const [st, p] = l.split('\t'); return { st: st[0], p: norm(p) };
  });
  const untracked = lines(git(repo, ['ls-files', '--others', '--exclude-standard'])).map(norm);
  // "check" after "make": reuse the list "make" copied, unless --add / --add-all-untracked is given again.
  const saved = path.join(logs, 'copied-untracked.txt');
  const want = adds.length || has('--add-all-untracked') || !fs.existsSync(saved) ? adds : lines(fs.readFileSync(saved, 'utf8'));
  const chosen = has('--add-all-untracked') ? untracked
    : untracked.filter((u) => want.some((a) => u === a || u.startsWith(a + '/')));
  return {
    tracked: tracked.filter((t) => !excluded(t.p)),
    skipped: [...tracked.filter((t) => excluded(t.p)).map((t) => t.p), ...untracked.filter((u) => excluded(u))],
    added: chosen.filter((u) => !excluded(u)),
    leftOut: untracked.filter((u) => !excluded(u) && !chosen.includes(u)),
  };
}

function hashes(cwd, files) {
  const out = new Map();
  for (let i = 0; i < files.length; i += 200) {
    const part = files.slice(i, i + 200);
    const h = lines(git(cwd, ['hash-object', '--', ...part]));
    part.forEach((f, k) => out.set(f, h[k]));
  }
  return out;
}

function check() {
  const c = changedPaths();
  const rows = [];
  const present = [...c.tracked.filter((t) => t.st !== 'D').map((t) => t.p), ...c.added];
  const inW = present.filter((p) => fs.existsSync(path.join(dir, p)));
  const hr = hashes(repo, present);
  const hw = hashes(dir, inW);
  for (const p of present) rows.push([hw.has(p) ? (hw.get(p) === hr.get(p) ? 'SAME' : 'DIFF') : 'MISSING', p]);
  for (const t of c.tracked.filter((x) => x.st === 'D')) rows.push([fs.existsSync(path.join(dir, t.p)) ? 'NOT-DELETED' : 'SAME', `${t.p} (deleted)`]);
  for (const p of c.skipped) rows.push([fs.existsSync(path.join(dir, p)) && fs.existsSync(path.join(repo, p))
    && hashes(dir, [p]).get(p) === hashes(repo, [p]).get(p) ? 'EXCL-BUT-SAME' : 'EXCLUDED', p]);
  const bad = rows.filter((r) => !['SAME', 'EXCLUDED', 'EXCL-BUT-SAME'].includes(r[0]));
  console.log('state        path');
  for (const r of rows) console.log(`${r[0].padEnd(12)} ${r[1]}`);
  if (c.leftOut.length) {
    console.log(`\nuntracked in the repository, NOT copied (${c.leftOut.length}; use --add to include):`);
    for (const p of c.leftOut) console.log(`  ${p}`);
  }
  const st = git(dir, ['status', '--short', '--untracked-files=all']);
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, 'worktree-status.txt'), st);
  console.log(`\nworktree git status --short: ${lines(st).length} lines (saved to ${path.join(logs, 'worktree-status.txt')})`);
  const counts = rows.reduce((m, r) => (m[r[0]] = (m[r[0]] || 0) + 1, m), {});
  console.log(`summary: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(bad.length ? `CHECK FAIL: ${bad.length} path(s) differ` : 'CHECK OK');
  return bad.length ? 1 : 0;
}

function make() {
  if (fs.existsSync(dir)) { console.error(`STOP: ${dir} already exists. Pick a new --dir, or run "remove" on the old one first.`); return 1; }
  if (listedWorktrees().includes(dir.toLowerCase())) { console.error(`STOP: git still lists a worktree at ${dir}. Run "git worktree prune" after checking it.`); return 1; }
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  const c = changedPaths();
  const spec = ['diff', '--binary', 'HEAD', '--', '.', ...excludes.map((e) => `:(exclude)${e}`)];
  console.log(`repo    ${repo}\nHEAD    ${head}\nworktree ${dir}\nlogs    ${logs}`);
  console.log(`excluded: ${excludes.join(', ') || '(none)'}`);
  console.log(`tracked changes in the patch: ${c.tracked.length}; untracked to copy: ${c.added.length}; untracked left out: ${c.leftOut.length}`);
  if (dry) {
    console.log(`\nDRY RUN, nothing created. Would run:\n  git worktree add --detach "${dir}" ${head}\n  git ${spec.join(' ')} > "${path.join(logs, 'work.patch')}"\n  git -C "${dir}" apply --whitespace=nowarn work.patch`);
    for (const p of c.added) console.log(`  copy ${p}`);
    for (const p of c.skipped) console.log(`  skip ${p} (excluded)`);
    return 0;
  }
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, 'head.txt'), head + '\n');
  const patch = git(repo, spec, { buffer: true });
  const patchFile = path.join(logs, 'work.patch');
  fs.writeFileSync(patchFile, patch);
  const patchStr = patch.toString('latin1');
  const leaked = excludes.filter((e) => patchStr.includes(`diff --git a/${e} `) || patchStr.includes(`diff --git a/${e}/`));
  if (leaked.length) { console.error(`STOP: the patch still contains ${leaked.join(', ')} (the exclude did not work). Nothing created.`); return 1; }
  console.log(`patch: ${patch.length} bytes, excluded paths not in it`);
  git(repo, ['worktree', 'add', '--detach', dir, head]);
  if (patch.length) {
    try { git(dir, ['apply', '--whitespace=nowarn', patchFile]); }
    catch (e) {
      console.error(`git apply failed:\n${String(e.stderr || e.message).trim()}\nThe worktree is left at ${dir}; run "remove" to delete it.`);
      return 1;
    }
  }
  for (const p of c.added) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.copyFileSync(path.join(repo, p), path.join(dir, p));
  }
  fs.writeFileSync(path.join(logs, 'copied-untracked.txt'), c.added.join('\n') + '\n');
  console.log(`applied the patch, copied ${c.added.length} untracked file(s)\n`);
  return check();
}

function isFile(p) {
  try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
}

function readStamp(p) {
  try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; }
}

function newestMtimeMs(baseDir, relFiles) {
  let max = 0;
  for (const rel of relFiles) {
    try {
      const m = fs.statSync(path.join(baseDir, rel)).mtimeMs;
      if (m > max) max = m;
    } catch {}
  }
  return max;
}

function findCargo() {
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const homeBin = path.join(os.homedir(), '.cargo', 'bin');
  const homeCargo = path.join(homeBin, exe);
  const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const p = path.join(dir, exe);
    if (isFile(p)) return { bin: p, extraDir: null };
  }
  if (isFile(homeCargo)) return { bin: homeCargo, extraDir: homeBin };
  return { bin: 'cargo', extraDir: null };
}

function defaultCargoTarget() {
  if (one('--cargo-target')) return path.resolve(one('--cargo-target'));
  if (process.env.CARGO_TARGET_DIR && process.env.CARGO_TARGET_DIR.trim()) {
    return path.resolve(process.env.CARGO_TARGET_DIR.trim());
  }
  if (process.env.CRUNCH_SCRATCH && process.env.CRUNCH_SCRATCH.trim()) {
    return path.join(path.resolve(process.env.CRUNCH_SCRATCH.trim()), 'cargo-target');
  }
  return path.join(path.dirname(dir), 'cargo-target');
}

async function shPrep() {
  const workSh = path.join(dir, 'shell');
  const releaseMod = path.join(dir, 'server', 'sh', 'release.js');
  if (!fs.existsSync(path.join(workSh, 'Cargo.toml'))) {
    console.error(`STOP: ${path.join(workSh, 'Cargo.toml')} not found (run "make" first).`);
    return 1;
  }
  if (!fs.existsSync(releaseMod)) {
    console.error(`STOP: ${releaseMod} not found.`);
    return 1;
  }
  const cargoTarget = defaultCargoTarget();
  if (insideRepo(cargoTarget) || insideDir(dir, cargoTarget)) {
    console.error(`STOP: --cargo-target (${cargoTarget}) must be outside both --repo and --dir.`);
    return 2;
  }
  const { sourceHash, shSources, EXE } = await import(pathToFileURL(releaseMod).href);
  const wantHash = sourceHash(workSh);
  const shortHash = wantHash.slice(0, 12);
  const shellChanges = lines(git(dir, ['status', '--porcelain', '--', 'shell']));
  const shellChanged = shellChanges.length > 0;
  const workDesktop = path.join(dir, 'desktop');
  const desktopChanges = fs.existsSync(path.join(workDesktop, 'Cargo.toml'))
    ? lines(git(dir, ['status', '--porcelain', '--', 'desktop']))
    : [];
  const desktopChanged = desktopChanges.length > 0;
  const forceBuild = has('--force-build');

  const destBin = path.join(workSh, 'target', 'release', EXE);
  const destStamp = `${destBin}.source-hash`;
  const cachedBin = path.join(cargoTarget, 'release', EXE);
  const cachedStamp = `${cachedBin}.source-hash`;
  const repoSh = path.join(repo, 'shell');
  const repoBin = path.join(repoSh, 'target', 'release', EXE);

  console.log(`worktree     ${dir}`);
  console.log(`cargo-target ${cargoTarget}`);
  console.log(`sourceHash   ${shortHash}`);
  console.log(`shell/ diff  ${shellChanged ? `${shellChanges.length} path(s)` : 'none'}`);
  if (fs.existsSync(path.join(workDesktop, 'Cargo.toml'))) {
    console.log(`desktop/ diff ${desktopChanged ? `${desktopChanges.length} path(s)` : 'none'}`);
  }

  const runDesktopChecks = () => {
    if (!fs.existsSync(path.join(workDesktop, 'Cargo.toml'))) return;
    if (!desktopChanged && !forceBuild) return;
    if (process.platform !== 'win32') {
      console.log('sh-prep: SKIP desktop/ Rust checks on non-Windows (Tauri v2 dependencies are Windows-only in sh.yml)');
      return;
    }
    const desktopSteps = [
      ['clippy', '--all-targets', '--locked', '--', '-D', 'warnings'],
      ['test', '--locked'],
    ];
    if (dry) {
      console.log(`DRY RUN: would run in ${workDesktop} with CARGO_TARGET_DIR=${cargoTarget}:`);
      for (const args of desktopSteps) console.log(`  cargo ${args.join(' ')}`);
      return;
    }
    const { bin: cargoBin, extraDir } = findCargo();
    const cargoPath = extraDir ? `${extraDir}${path.delimiter}${process.env.PATH || ''}` : process.env.PATH;
    const cargoEnv = { ...process.env, CARGO_TARGET_DIR: cargoTarget, ...(cargoPath ? { PATH: cargoPath } : {}) };
    console.log(`sh-prep: desktop/ Rust check (${forceBuild ? '--force-build' : `desktop/ changed (${desktopChanges.length} path(s))`})`);
    for (const args of desktopSteps) {
      console.log(`$ (desktop) cargo ${args.join(' ')}`);
      execFileSync(cargoBin, args, { cwd: workDesktop, env: cargoEnv, stdio: 'inherit' });
    }
    console.log('sh-prep: desktop/ CHECK OK');
  };

  let reuseFrom = null;
  let reuseLabel = '';
  if (!shellChanged && !forceBuild) {
    if (isFile(destBin) && readStamp(destStamp) === wantHash) {
      reuseFrom = destBin;
      reuseLabel = 'existing worktree binary';
    } else if (isFile(cachedBin) && readStamp(cachedStamp) === wantHash) {
      reuseFrom = cachedBin;
      reuseLabel = 'shared CARGO_TARGET_DIR cache';
    } else if (isFile(repoBin) && fs.existsSync(path.join(repoSh, 'Cargo.toml'))) {
      const repoHash = sourceHash(repoSh);
      const binMtime = fs.statSync(repoBin).mtimeMs;
      const srcMtime = newestMtimeMs(repoSh, shSources(repoSh));
      if (repoHash === wantHash && binMtime >= srcMtime) {
        reuseFrom = repoBin;
        reuseLabel = 'repo shell/target/release build';
      }
    }
  }

  if (reuseFrom) {
    console.log(`sh-prep: SKIP Rust build (shell/ unchanged, ${shortHash} matched ${reuseLabel})`);
    if (dry) {
      if (reuseFrom !== destBin) console.log(`DRY RUN: would copy ${reuseFrom} -> ${destBin}`);
      runDesktopChecks();
      return 0;
    }
    if (reuseFrom !== destBin) {
      fs.mkdirSync(path.dirname(destBin), { recursive: true });
      fs.copyFileSync(reuseFrom, destBin);
      fs.writeFileSync(destStamp, wantHash + '\n');
    }
    if (reuseFrom === repoBin && (!isFile(cachedBin) || readStamp(cachedStamp) !== wantHash)) {
      fs.mkdirSync(path.dirname(cachedBin), { recursive: true });
      fs.copyFileSync(reuseFrom, cachedBin);
      fs.writeFileSync(cachedStamp, wantHash + '\n');
    }
    console.log(`sh-prep: placed ${destBin}`);
    runDesktopChecks();
    return 0;
  }

  const reason = forceBuild ? '--force-build' : shellChanged ? `shell/ changed (${shellChanges.slice(0, 5).join(', ')})` : `no cached binary for ${shortHash}`;
  console.log(`sh-prep: FULL Rust check+build (${reason})`);
  const cargoSteps = [
    ['clippy', '--all-targets', '--locked', '--', '-D', 'warnings'],
    ['test', '--locked', '--workspace'],
    ['build', '--release', '--locked'],
  ];
  if (dry) {
    console.log(`DRY RUN: would run in ${workSh} with CARGO_TARGET_DIR=${cargoTarget}:`);
    for (const args of cargoSteps) console.log(`  cargo ${args.join(' ')}`);
    console.log(`  copy ${cachedBin} -> ${destBin}`);
    runDesktopChecks();
    return 0;
  }
  const { bin: cargoBin, extraDir } = findCargo();
  const cargoPath = extraDir ? `${extraDir}${path.delimiter}${process.env.PATH || ''}` : process.env.PATH;
  const cargoEnv = { ...process.env, CARGO_TARGET_DIR: cargoTarget, ...(cargoPath ? { PATH: cargoPath } : {}) };
  for (const args of cargoSteps) {
    console.log(`$ cargo ${args.join(' ')}`);
    execFileSync(cargoBin, args, { cwd: workSh, env: cargoEnv, stdio: 'inherit' });
  }
  if (!isFile(cachedBin)) {
    console.error(`STOP: expected built binary at ${cachedBin}, not found.`);
    return 1;
  }
  fs.writeFileSync(cachedStamp, wantHash + '\n');
  fs.mkdirSync(path.dirname(destBin), { recursive: true });
  fs.copyFileSync(cachedBin, destBin);
  fs.writeFileSync(destStamp, wantHash + '\n');
  console.log(`sh-prep: BUILD OK (${shortHash}) -> ${destBin}`);
  runDesktopChecks();
  return 0;
}

function remove() {
  if (!listedWorktrees().includes(dir.toLowerCase())) { console.error(`STOP: git does not list a worktree at ${dir}; nothing removed.`); return 1; }
  git(repo, ['worktree', 'remove', '--force', dir]);
  console.log(`removed worktree ${dir}${fs.existsSync(dir) ? ' (git is done, but the folder is still there: a file is held open; it is now an ordinary folder in scratch)' : ''}`);
  return 0;
}

try {
  const code = cmd === 'make' ? make() : cmd === 'check' ? check() : cmd === 'sh-prep' ? await shPrep() : remove();
  process.exit(code);
} catch (e) {
  console.error(`ERROR: ${String(e.stderr || e.message).trim()}`);
  process.exit(1);
}
