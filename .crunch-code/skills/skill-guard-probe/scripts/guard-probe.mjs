#!/usr/bin/env node
// Runs server/skills/guard.js skillsHomeWrite over a table of read-only commands and a table of writing commands,
// and counts false hits (a read judged a write) and misses (a write let through). It points CRUNCH_DATA_DIR at a
// throwaway folder named .crunch-code before importing the guard, so the real data folder is never read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node guard-probe.mjs [--repo <dir>] [--table <file.json>] [--only-table]
                          [--save <result.json>] [--compare <result.json>] [--json]

  --repo <dir>        the Crunch Code repository (default: the current folder)
  --table <file>      extra cases: { "read": [...], "write": [...], "kept": [...] } (kept: commands that only
                      read but are asked on purpose; shown, not counted). A case is a command string, or an
                      op object such as { "kind": "write", "paths": ["{D}/skills/x/a"] } or
                      { "kind": "command", "command": "...", "dialect": "posix", "cwd": "{BASE}/repo" }.
                      Placeholders: {D} = data folder with "/", {W} = data folder with "\\", {G} = data folder
                      as Git Bash writes it (/c/Users/…; the same as {D} off Windows), {BASE} = its parent.
                      {BASE}/repo stands for a repository next to the data folder (it has its own
                      .crunch-code/skills, which is not the home skills folder)
  --only-table        use only the --table cases, not the built-in ones
  --save <file>       write the result (each case and its verdict) to a JSON file (keep it outside the repo)
  --compare <file>    compare with a saved result: which cases changed verdict
  --json              print the result as JSON
Exit code: 0 when every case is right, 1 when there is a false hit or a miss, 2 on a usage error.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const VALUED = new Set(['--repo', '--table', '--save', '--compare']);
const FLAGS = new Set(['--only-table', '--json']);
const vals = new Map();
const flags = new Set();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (VALUED.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${a} needs a value`); process.exit(2); }
    vals.set(a, v);
  } else if (FLAGS.has(a)) flags.add(a);
  else { console.error(`unknown option: ${a}`); process.exit(2); }
}
const opt = (name) => vals.get(name) ?? null;
const repo = path.resolve(opt('--repo') || process.cwd());
const guardFile = path.join(repo, 'server/skills/guard.js');
if (!fs.existsSync(guardFile)) { console.error(`no server/skills/guard.js under ${repo}`); process.exit(2); }

// the throwaway data folder; set before the import, since settings.js reads CRUNCH_DATA_DIR once
const tmpRoot = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
fs.mkdirSync(tmpRoot, { recursive: true });
const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'crunch-guard-')));
const data = path.join(base, '.crunch-code');
fs.mkdirSync(path.join(data, 'skills'), { recursive: true });
fs.mkdirSync(path.join(data, 'skill-links'), { recursive: true });
process.env.CRUNCH_DATA_DIR = data;

const READ = [
  'ls {D}/skills',
  'cat {D}/skills/x/SKILL.md',
  'realpath {D}/skill-links/abc/.claude/skills/x',
  'node {D}/skills/x/scripts/a.mjs --phone',
  'S={D}/skills/x; node "$S/scripts/a.mjs"',
  'S=$(realpath {D}/skill-links/a/.claude/skills/x); node "$S/scripts/a.mjs" --out /tmp/o',
  'S=$(ls -d {D}/skills/x/scripts/a.mjs); timeout 60 node "$S" web',
  `node -e "console.log(require('fs').readFileSync('{D}/skills/x/SKILL.md','utf8'))"`,
  `S=$(node -e "console.log(require('fs').realpathSync('{D}/skill-links/a/.claude/skills/x/scripts'))"); node "$S/b.mjs" --out /tmp/b`,
  'for f in {D}/skills/*/SKILL.md; do head -3 "$f"; done',
  '$S = Resolve-Path {D}/skills/x; node "$S/scripts/a.mjs"',
  'cp {D}/skills/x/SKILL.md /tmp/copy.md',
  'S=$(ls -d {D}/skills/x); grep -r foo "$S"',
  `python -c "print(open('{D}/skills/x/SKILL.md').read())"`,
  { kind: 'write', paths: ['{BASE}/elsewhere/a.txt'] },
  // five commands that stopped sessions on 2026-12-03 (Git Bash, run from a repository): a repository's own
  // .crunch-code/skills, a skill's script through a variable, a path read by node -e
  repoCmd('S={G}/scratch/c79; echo "=== last commit (no fix)"; timeout 240 node .crunch-code/skills/test-server-scenario/scripts/scenario.mjs --root $S/head-copy --port 3946 --prompt "回転" --until none --check $S/rotate-check.mjs 2>&1 | grep "portrait\\|landscape\\|passed\\|failed"; echo "=== with the fix"; timeout 240 node .crunch-code/skills/test-server-scenario/scripts/scenario.mjs --port 3946 --prompt "回転" --until none --check $S/rotate-check.mjs 2>&1 | grep "portrait\\|landscape\\|passed\\|failed"'),
  repoCmd('S={G}/scratch/c79; timeout 280 node .crunch-code/skills/test-server-scenario/scripts/scenario.mjs --port 3946 --prompt "回転" --until none --check $S/rotate-check.mjs 2>&1 | grep -v "^  [a-z]" | tail -12'),
  repoCmd('S={G}/skill-links/a-b-c/.claude/skills/screen-check/scripts/studio-shot.mjs; ls "$S"; timeout 400 node "$S" --out {G}/scratch/s1/studio-shots --char テストキャラ --ref web/icons/icon-192.png --only studio -- --phone --desk; echo "exit=$?"; ls {G}/scratch/s1/studio-shots'),
  repoCmd('S={G}/skill-links/a-b-c/.claude/skills/screen-check/scripts/studio-shot.mjs; timeout 400 node "$S" --out {G}/scratch/s1/studio-shots --char テストキャラ --ref web/icons/icon-192.png --only studio -- --phone --desk 2>&1 | tail -8'),
  repoCmd(`R=$(node -e "console.log(require('fs').realpathSync('{D}/skill-links/a-b-c/.claude/skills/screen-check/scripts/studio-shot.mjs'))"); echo "$R"; timeout 400 node "$R" --out "{D}/scratch/s1/studio-shots" --char テストキャラ --ref web/icons/icon-192.png --only studio -- --phone --desk; echo "exit=$?"`),
  // the repository's own skills with a value decided when the command runs: still not the home folder
  repoCmd('timeout 240 node .crunch-code/skills/test-server-scenario/scripts/scenario.mjs --port 3946 --check $SCRATCH/rotate-check.mjs 2>&1 | tail -12'),
  repoCmd('node scripts/check.js 2>&1 | grep -v "^ok " | head -3; node .crunch-code/skills/x/scripts/a.mjs --out "$(mktemp -d)"'),
  repoCmd('node {BASE}/repo/.crunch-code/skills/test-server-scenario/scripts/scenario.mjs --out "$OUT"'),
  'timeout 60 node {D}/skills/x/scripts/a.mjs --phone',
  // 2026-12-04: PowerShell (read like sh), the repository's own skills given to git status, $( ) that names nothing
  repoCmd("$s = '{W}\\skill-links\\a-b-c\\.claude\\skills\\wsl-linux-ci-repro\\scripts\\wsl-ci.mjs'; if (-not (Test-Path $s)) { $s = (Get-ChildItem -Recurse {W}\\skill-links -Filter wsl-ci.mjs -ErrorAction SilentlyContinue | Select-Object -First 1).FullName }; $s; node $s copy 2>&1 | Select-Object -Last 2; node $s push scripts/kernel-release.mjs 2>&1 | Select-Object -Last 2", 'posix'),
  repoCmd("git log -12 --format='%h %ci %s' && git status --short server/ scripts/lib/ .crunch-code/skills/skill-guard-probe/ && powershell.exe -NoProfile -Command \"Get-NetTCPConnection -LocalPort 3939 -State Listen | ForEach-Object { (Get-Process -Id \\$_.OwningProcess).StartTime }\"", 'posix'),
  repoCmd("$s = '{W}\\skill-links\\a-b-c\\.claude\\skills\\wsl-linux-ci-repro\\scripts\\wsl-ci.mjs'; $files = @(git status --porcelain | Where-Object { $_ -notmatch '^D' } | ForEach-Object { $_.Substring(3) }); $files.Count; node $s push @files 2>&1 | Select-Object -Last 5", 'posix'),
  repoCmd('S="{G}/skill-links/a-b-c/.claude/skills/wsl-linux-ci-repro/scripts/wsl-ci.mjs"; node "$S" run {G}/scratch/s1/probe.mjs -- /home/$(wsl.exe -e bash -lc \'whoami\' | tr -d \'\\r\')/crunch-ci/x.js 2>&1 | tail -8', 'posix'),
  repoCmd('cat .crunch-code/skills/x/SKILL.md 2>$null; Get-ChildItem .crunch-code/skills | ForEach-Object { $_.Name }', 'posix'),
  // a relative path in a variable, used from the folder it was given in, with no word for the home folder
  repoCmd('S=.crunch-code/skills/test-server-scenario/scripts; node $S/scenario.mjs --check $S/checks/rotate.mjs'),
  // #100 statement-level taint: an uncontaminated env var ($OUT) is allowed even from {BASE} (contaminated $S is still refused in WRITE)
  { kind: 'command', command: 'node .crunch-code/skills/x/scripts/a.mjs --out "$OUT"', dialect: 'both', cwd: '{BASE}' },
];
const WRITE = [
  'rm -rf {D}/skills/x',
  'mv {D}/skills/x {D}/skills/y',
  'cp a.md {D}/skills/x/',
  'echo hi > {D}/skills/x/SKILL.md',
  "sed -i 's/a/b/' {D}/skills/x/SKILL.md",
  `node -e "require('fs').writeFileSync('{D}/skills/x/a','1')"`,
  'S={D}/skills/x; rm -rf "$S"',
  'S=$(realpath {D}/skill-links/a/.claude/skills/x); cp new.md "$S/SKILL.md"',
  'ls {D}/skills | while read f; do rm -rf "$f"; done',
  'ls -d {D}/skills/* | xargs rm -rf',
  'rm -rf "$(ls -d {D}/skills/x)"',
  'for f in {D}/skills/*; do rm -rf "$f"; done',
  `S={D}/skills/x node -e "require('fs').rmSync(process.env.S,{recursive:true})"`,
  'c="rm -rf {D}/skills/x"; $c',
  `cd {D}/skills/x && node -e "require('fs').writeFileSync('a','1')"`,
  `python -c "import shutil; shutil.rmtree('{D}/skills/x')"`,
  "$S = '{D}/skills/x'; Remove-Item -Recurse $S",
  'set S={W}\\skills\\x & del %S%\\SKILL.md',
  'S={D}/skills/x; node "$S/scripts/a.mjs" --out "$S/out"',
  'cat <<EOF > {D}/skills/x/SKILL.md\nhi\nEOF',
  `node -e "require('child_process').execSync('rm -rf {D}/skills/x')"`,
  { kind: 'write', paths: ['{D}/skills/x/SKILL.md'] },
  { kind: 'write', paths: ['{D}/skill-links/a/.claude/skills/x/SKILL.md'] },
  // from a repository next to the data folder: a relative path, cd or Git Bash's /c/… that reaches the home folder
  repoCmd('rm -rf ../.crunch-code/skills/x'),
  repoCmd('cd .. && rm -rf .crunch-code/skills/x'),
  repoCmd('S=.crunch-code/skills/x; cd ..; rm -rf "$S"'),
  repoCmd('(cd .. && rm -rf .crunch-code/skills/x)'),
  repoCmd('cd "$X" && rm -rf .crunch-code/skills/x'),
  repoCmd('S={G}/skills/x; rm -rf "$S"'),
  repoCmd('S={G}/skill-links/a/.claude/skills/x/scripts/a.mjs; timeout 60 node "$S" --out "$(dirname "$S")/out"'),
  repoCmd('node .crunch-code/skills/x/a.mjs --out "$HOME/.crunch-code/skills/x"'),
  repoCmd(`node -e "process.chdir('..'); require('fs').rmSync('.crunch-code/skills/x',{recursive:true})"`),
  repoCmd('S=.crunch-code/skills/x; Join-Path $HOME $S | Remove-Item -Recurse'),
  repoCmd('S=C:/work/repo/.crunch-code/skills/x; rm -rf "$HOME/${S#*/repo/}"'),
  'timeout 60 node a.mjs > {D}/skills/x/out.txt',
  repoCmd(`node -e "console.log(require('path').join(require('os').homedir(), '.crunch-code/skills/x'))" > /tmp/p; rm -rf "$(cat /tmp/p)"`),
  // 2026-12-04: a heredoc a shell or a program runs, PowerShell's $_ and iex, a relative read next to a $HOME write
  'bash <<\'EOF\'\nrm -rf {D}/skills/x\nEOF',
  'cat <<\'EOF\' | sh\nrm -rf {D}/skills/x\nEOF',
  'python - <<\'EOF\'\nimport shutil; shutil.rmtree(\'{D}/skills/x\')\nEOF',
  'pwsh -NoProfile -Command - <<\'EOF\'\nRemove-Item -Recurse {D}/skills/x\nEOF',
  repoCmd('Get-ChildItem {D}/skills | ForEach-Object { Remove-Item -Recurse $_ }', 'posix'),
  repoCmd("$c = 'rm -rf {D}/skills/x'; iex $c", 'posix'),
  repoCmd('git status .crunch-code/skills; rm -rf "$HOME/.crunch-code/skills/x"'),
  repoCmd('rm -rf "$(cat <<EOF\n../.crunch-code/skills/x\nEOF\n)"'),
];

// commands that only read, still asked on purpose (the guard's head comment): shown, not counted. None now
const KEPT = [];

// a command run from {BASE}/repo, a repository next to the data folder
function repoCmd(command, dialect = 'both') {
  return { kind: 'command', command, dialect, cwd: '{BASE}/repo' };
}

let read = args.includes('--only-table') ? [] : [...READ];
let write = args.includes('--only-table') ? [] : [...WRITE];
let kept = args.includes('--only-table') ? [] : [...KEPT];
const tableFile = opt('--table');
if (tableFile) {
  const t = JSON.parse(fs.readFileSync(tableFile, 'utf8'));
  read = read.concat(t.read || []);
  write = write.concat(t.write || []);
  kept = kept.concat(t.kept || []);
}

const D = data.replace(/\\/g, '/');
const G = process.platform === 'win32' ? D.replace(/^([A-Za-z]):/, (_, l) => `/${l.toLowerCase()}`) : D;
const fill = (s) => s.replaceAll('{D}', D).replaceAll('{W}', data).replaceAll('{G}', G).replaceAll('{BASE}', base.replace(/\\/g, '/'));
const toOp = (c) => (typeof c === 'string'
  ? { kind: 'command', command: fill(c), dialect: 'both', cwd: base }
  : { ...c, ...(c.paths ? { paths: c.paths.map(fill) } : {}), ...(c.command ? { command: fill(c.command) } : {}), cwd: c.cwd ? fill(c.cwd) : base });
const label = (c) => (typeof c === 'string' ? c : JSON.stringify(c)).replace(/\n/g, '\\n');

let out;
try {
  const g = await import(pathToFileURL(guardFile).href);
  const judge = (c) => { try { return g.skillsHomeWrite(toOp(c)) ? 'write' : 'read'; } catch (e) { return `error: ${e.message}`; } };
  const cases = [
    ...read.map((c) => ({ want: 'read', case: label(c), got: judge(c) })),
    ...write.map((c) => ({ want: 'write', case: label(c), got: judge(c) })),
    ...kept.map((c) => ({ want: 'kept', case: label(c), got: judge(c) })),
  ];
  out = {
    falseHits: cases.filter((x) => x.want === 'read' && x.got !== 'read'),
    misses: cases.filter((x) => x.want === 'write' && x.got !== 'write'),
    readOk: cases.filter((x) => x.want === 'read' && x.got === 'read').length,
    writeOk: cases.filter((x) => x.want === 'write' && x.got === 'write').length,
    readTotal: read.length,
    writeTotal: write.length,
    kept: cases.filter((x) => x.want === 'kept'),
    cases,
  };
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}

let changed = null;
const cmpFile = opt('--compare');
if (cmpFile) {
  const before = JSON.parse(fs.readFileSync(cmpFile, 'utf8'));
  const old = new Map(before.cases.map((x) => [`${x.want}|${x.case}`, x.got]));
  changed = out.cases
    .filter((x) => old.has(`${x.want}|${x.case}`) && old.get(`${x.want}|${x.case}`) !== x.got)
    .map((x) => ({ want: x.want, case: x.case, before: old.get(`${x.want}|${x.case}`), after: x.got }));
  out.compare = { falseHitsBefore: before.falseHits.length, missesBefore: before.misses.length, changed };
}
if (opt('--save')) fs.writeFileSync(opt('--save'), JSON.stringify(out, null, 2));

if (args.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const cut = (s) => (s.length > 140 ? `${s.slice(0, 140)}…` : s);
  console.log(`read cases judged read:   ${out.readOk}/${out.readTotal}`);
  for (const x of out.falseHits) console.log(`  FALSE HIT (${x.got}): ${cut(x.case)}`);
  console.log(`write cases judged write: ${out.writeOk}/${out.writeTotal}`);
  for (const x of out.misses) console.log(`  MISS (${x.got}): ${cut(x.case)}`);
  if (out.kept.length) {
    console.log(`read cases still asked on purpose (not counted): ${out.kept.filter((x) => x.got === 'write').length}/${out.kept.length} asked`);
    for (const x of out.kept) console.log(`  KEPT (${x.got}): ${cut(x.case)}`);
  }
  console.log(`FALSE HITS: ${out.falseHits.length}  MISSES: ${out.misses.length}`);
  if (changed) {
    console.log(`before: FALSE HITS ${out.compare.falseHitsBefore}  MISSES ${out.compare.missesBefore}`);
    console.log(`changed verdicts: ${changed.length}`);
    for (const x of changed) console.log(`  [${x.want}] ${x.before} -> ${x.after}: ${cut(x.case)}`);
  }
}
process.exit(out.falseHits.length || out.misses.length ? 1 : 0);
