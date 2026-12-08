#!/usr/bin/env node
// Replay the stages of a split in a separate git repository in the scratch folder, so that each stage can be checked
// against "HEAD = the stage before" (split-check --moved) without touching the real repository.
// Node 16 compatible. git runs through execFileSync (no shell).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HELP = `node <skill>/scripts/stage-replay.mjs <command> [options]

Commands:
  init     --dir <replay> [--repo <repo>] [--rev HEAD] [--autocrlf true|false|input]
           Clone <repo> into <replay> (an empty or missing folder in the scratch folder), check out <rev> on a
           branch "replay", set a local user, and run verify. autocrlf defaults to the real repository's setting,
           so worktree files copied in later get the same line endings in the index.
  verify   --dir <replay> [--repo <repo>] [--rev HEAD]
           Compare the replay's HEAD tree with <rev> in <repo>: tree ids, ls-tree counts, differing paths, files whose
           index has CRLF, and "git status" of the replay (files changed only by line endings show up here).
  renormalize --dir <replay>
           git add --renormalize . in the replay, then show how many files changed (staged, not committed).
  commit   --dir <replay> --files a,b,... --msg "<message>" [--from <folder>] [--repo <repo>] [--expect <rev>]
           Copy the files from <from> (default: the working folder of <repo>) into the replay, delete the ones
           missing in <from>, node --check the .js/.mjs files, then git add those files only and commit.
           --expect <rev>: after the commit, the replay's tree must equal <rev>'s tree in <repo> (exit 1 if not).
  moved    --dir <replay> --file <path> [--into a,b] [--files c,d] [--rev HEAD] [--repo <repo>]
           Copy <file>, --into and --files from the working folder of <repo> into the replay (not committed),
           copy the working folder's scripts/split-check.mjs too, node --check the .js files, then run
           split-check <file> --moved [--into ...] --rev <rev> inside the replay. Exit code = split-check's.

Common: --repo defaults to the current folder. Paths in --files/--into/--file are relative to the repository.
Exit code: 0 ok, 1 a check failed, 2 bad arguments.`;

function args(argv) {
  const o = { cmd: argv[0], repo: process.cwd(), rev: 'HEAD', files: [], into: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) { console.error(`${a} needs a value`); process.exit(2); }
      return argv[++i];
    };
    if (a === '--dir') o.dir = path.resolve(v());
    else if (a === '--repo') o.repo = path.resolve(v());
    else if (a === '--rev') o.rev = v();
    else if (a === '--autocrlf') o.autocrlf = v();
    else if (a === '--files') o.files.push(...v().split(',').filter(Boolean));
    else if (a === '--into') o.into.push(...v().split(',').filter(Boolean));
    else if (a === '--file') o.file = v();
    else if (a === '--msg') o.msg = v();
    else if (a === '--from') o.from = path.resolve(v());
    else if (a === '--expect') o.expect = v();
    else if (a === '--help' || a === '-h') o.help = true;
    else { console.error(`unknown argument: ${a}`); process.exit(2); }
  }
  return o;
}

const git = (cwd, a, opt = {}) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...opt });
const gitTry = (cwd, a) => { try { return git(cwd, a).trim(); } catch { return null; } };
const lines = (s) => s.split('\n').filter(Boolean);

function nodeCheck(dir, files) {
  let bad = 0;
  for (const f of files) {
    if (!/\.(m?js)$/.test(f) || !fs.existsSync(path.join(dir, f))) continue;
    const r = spawnSync(process.execPath, ['--check', path.join(dir, f)], { encoding: 'utf8' });
    console.log(`node --check ${f}: ${r.status === 0 ? 'ok' : 'FAIL'}`);
    if (r.status !== 0) { bad++; console.log((r.stderr || '').split('\n').slice(0, 6).join('\n')); }
  }
  return bad;
}

function copyIn(from, dir, files) {
  const gone = [];
  for (const f of files) {
    const s = path.join(from, f);
    const t = path.join(dir, f);
    if (fs.existsSync(s)) {
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.copyFileSync(s, t);
    } else if (fs.existsSync(t)) gone.push(f);
    else console.log(`warn ${f}: in neither ${from} nor the replay`);
  }
  return gone;
}

function verify(o) {
  const a = gitTry(o.dir, ['rev-parse', 'HEAD^{tree}']);
  const b = gitTry(o.repo, ['rev-parse', `${o.rev}^{tree}`]);
  if (!a || !b) { console.log(`FAIL cannot read the trees (replay ${a}, ${o.rev} ${b})`); return 1; }
  const la = lines(git(o.dir, ['ls-tree', '-r', 'HEAD']));
  const lb = lines(git(o.repo, ['ls-tree', '-r', o.rev]));
  const sb = new Set(lb);
  const sa = new Set(la);
  const onlyA = la.filter((x) => !sb.has(x)).map((x) => x.split('\t')[1]);
  const onlyB = lb.filter((x) => !sa.has(x)).map((x) => x.split('\t')[1]);
  const crlf = (cwd) => lines(git(cwd, ['ls-files', '--eol'])).filter((x) => x.startsWith('i/crlf')).length;
  const status = lines(git(o.dir, ['status', '--porcelain', '--untracked-files=no']));
  console.log(`tree   replay ${a}  ${o.rev} ${b}  ${a === b ? 'same' : 'DIFFERENT'}`);
  console.log(`ls-tree replay ${la.length}  ${o.rev} ${lb.length}`);
  const diff = [...new Set([...onlyA, ...onlyB])];
  console.log(`differing paths: ${diff.length}`);
  for (const p of diff.slice(0, 15)) console.log(`  ${p}${onlyA.includes(p) && onlyB.includes(p) ? ' (content)' : onlyA.includes(p) ? ' (replay only)' : ` (${o.rev} only)`}`);
  if (diff.length > 15) console.log(`  ... ${diff.length - 15} more`);
  console.log(`index with CRLF: replay ${crlf(o.dir)}  repo ${crlf(o.repo)}`);
  console.log(`replay status (tracked files changed): ${status.length}`);
  for (const s of status.slice(0, 10)) console.log(`  ${s}`);
  if (status.length) console.log('  -> if these differ only in line endings: run "renormalize", then verify again');
  return a === b ? 0 : 1;
}

function realOrResolve(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch { return abs; }
}

function insideRepo(target, repo) {
  const a = realOrResolve(repo);
  const b = realOrResolve(target);
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(norm(a), norm(b));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function main() {
  const o = args(process.argv.slice(2));
  if (o.help || !o.cmd || o.cmd.startsWith('-')) { console.log(HELP); process.exit(o.help || o.cmd === '--help' || o.cmd === '-h' ? 0 : 2); }
  if (!o.dir) { console.error('--dir is required'); process.exit(2); }
  if (insideRepo(o.dir, o.repo)) {
    console.error('--dir must be outside the repository (use the scratch folder)'); process.exit(2);
  }

  if (o.cmd === 'init') {
    if (fs.existsSync(o.dir) && fs.readdirSync(o.dir).length) { console.error(`${o.dir} is not empty`); process.exit(2); }
    const sha = gitTry(o.repo, ['rev-parse', `${o.rev}^{commit}`]);
    if (!sha) { console.error(`no such commit: ${o.rev}`); process.exit(2); }
    const crlf = o.autocrlf || gitTry(o.repo, ['config', 'core.autocrlf']) || 'false';
    execFileSync('git', ['clone', '-q', '--no-checkout', '--no-hardlinks', '-c', `core.autocrlf=${crlf}`, o.repo, o.dir], { stdio: 'inherit' });
    git(o.dir, ['config', 'user.name', 'stages']);
    git(o.dir, ['config', 'user.email', 'stages.invalid']);
    git(o.dir, ['config', 'commit.gpgsign', 'false']);
    git(o.dir, ['checkout', '-q', '-b', 'replay', sha]);
    console.log(`init ${o.dir}: ${o.rev} = ${sha.slice(0, 7)}, core.autocrlf=${crlf}`);
    process.exit(verify(o));
  }
  if (o.cmd === 'verify') process.exit(verify(o));
  if (o.cmd === 'renormalize') {
    git(o.dir, ['add', '--renormalize', '.']);
    const st = lines(git(o.dir, ['diff', '--cached', '--name-only']));
    console.log(`renormalize: ${st.length} file(s) staged`);
    for (const s of st.slice(0, 15)) console.log(`  ${s}`);
    process.exit(0);
  }
  if (o.cmd === 'commit') {
    if (!o.files.length || !o.msg) { console.error('commit needs --files and --msg'); process.exit(2); }
    const from = o.from || o.repo;
    // Clear any leftover staged entries (e.g. from renormalize) so only --files are committed.
    git(o.dir, ['reset', '-q']);
    const gone = copyIn(from, o.dir, o.files);
    for (const f of gone) git(o.dir, ['rm', '-q', '--', f]);
    if (nodeCheck(o.dir, o.files)) { console.log('FAIL node --check; nothing committed'); process.exit(1); }
    const keep = o.files.filter((f) => fs.existsSync(path.join(o.dir, f)));
    if (keep.length) git(o.dir, ['add', '--', ...keep]);
    if (!lines(git(o.dir, ['diff', '--cached', '--name-only'])).length) { console.log('FAIL nothing to commit (the files equal the replay HEAD)'); process.exit(1); }
    git(o.dir, ['commit', '-q', '-m', o.msg]);
    console.log(git(o.dir, ['show', '--stat', '--oneline', 'HEAD']).trimEnd());
    if (o.expect) process.exit(verify({ ...o, rev: o.expect }));
    process.exit(0);
  }
  if (o.cmd === 'moved') {
    if (!o.file) { console.error('moved needs --file'); process.exit(2); }
    const files = [...new Set([o.file, ...o.into, ...o.files])];
    const checkTool = 'scripts/split-check.mjs';
    const checkToolInFiles = files.includes(checkTool);
    const checkToolTracked = !checkToolInFiles && gitTry(o.dir, ['ls-files', '--error-unmatch', checkTool]) !== null;
    const gone = copyIn(o.repo, o.dir, files);
    for (const f of gone) fs.rmSync(path.join(o.dir, f), { force: true });
    if (!checkToolInFiles) copyIn(o.repo, o.dir, [checkTool]);
    try {
      if (nodeCheck(o.dir, files)) { console.log('FAIL node --check; split-check not run'); process.exit(1); }
      const a = [path.join(o.dir, 'scripts', 'split-check.mjs'), o.file, '--moved', '--rev', o.rev];
      if (o.into.length) a.push('--into', o.into.join(','));
      console.log(`$ node scripts/split-check.mjs ${a.slice(1).join(' ')}   (in the replay)`);
      const r = spawnSync(process.execPath, a, { cwd: o.dir, stdio: 'inherit' });
      process.exitCode = r.status == null ? 1 : r.status;
    } finally {
      if (!checkToolInFiles) {
        if (checkToolTracked) gitTry(o.dir, ['checkout', '-q', '--', checkTool]);
        else fs.rmSync(path.join(o.dir, checkTool), { force: true });
      }
    }
    process.exit(process.exitCode ?? 0);
  }
  console.error(`unknown command: ${o.cmd}`); process.exit(2);
}

main();
