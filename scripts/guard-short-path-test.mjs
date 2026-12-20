// Exercise a configured data folder with a real DOS name, independently of junctions.
// Inspect synthetic operations only. The command strings are never executed.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const modes = ['long', 'long-data', 'short-parent', 'short-data', 'short-dot-data', 'short-symbol', 'short-japanese', 'junction', 'literal'];
const mode = process.argv[2];
if (process.platform !== 'win32') {
  console.log('guard-short-path: Windows only');
} else if (!mode) {
  for (const name of modes) {
    // The guard reads the configured paths at module load.
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: 'inherit', windowsHide: true });
    if (child.status !== 0) process.exitCode = 1;
  }
} else {
  if (!modes.includes(mode)) throw new Error('Unknown fixture');
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'short-guard-')));
  const previous = process.cwd();
  try {
    await inspect(base);
  } finally {
    process.chdir(previous);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function inspect(base) {
  const sub = mode.endsWith('-data');
  // Also cover a custom data root inside scratch. The outer .crunch-code
  // keeps its conservative key warning for a nested command in both spellings.
  const parent = sub ? path.join(base, '.crunch-code', 'scratch') : base;
  const dot = mode === 'short-dot-data';
  const special = mode === 'short-symbol' ? ['Tag!Detector', 'TAG!DE~1'] : mode === 'short-japanese' ? ['日本語ガード用', '日本語~1'] : null;
  const long = path.join(parent, special ? special[0] : dot ? '.crunch-code' : 'RunnerProfileForGuard');
  fs.mkdirSync(long, { recursive: true });
  let profile = long;
  if (mode.startsWith('short-')) {
    // No link is created as a substitute if 8.3 generation is disabled.
    profile = path.join(parent, special ? special[1] : dot ? 'CRUNCH~1' : 'RUNNER~1');
    const a = fs.lstatSync(long, { bigint: true });
    const b = fs.lstatSync(profile, { bigint: true, throwIfNoEntry: false });
    if (!b) return console.log(`${mode}: skipped (no generated short name)`);
    if (!b.isDirectory() || !a.ino || a.ino !== b.ino || a.dev !== b.dev || fs.realpathSync.native(profile) !== long) throw new Error('Not a DOS alias');
  } else if (mode === 'junction' || mode === 'literal') {
    profile = path.join(base, 'LOOKAL~1');
    if (mode === 'junction') fs.symlinkSync(long, profile, 'junction');
    else fs.mkdirSync(profile);
    if (fs.lstatSync(profile).isSymbolicLink() !== (mode === 'junction')) throw new Error('Unexpected fixture type');
  }
  const data = sub ? profile : path.join(profile, '.crunch-code');
  const repo = path.join(base, 'repo');
  const home = path.join(data, 'skills', 'demo');
  const repoSkill = path.join(repo, '.crunch-code', 'skills', 'project');
  const outside = path.join(base, 'other', 'skills', 'wrong');
  const link = path.join(data, 'skill-links', 'turn', '.claude', 'skills');
  const scratch = path.join(data, 'scratch', 'session');
  const script = (dir) => path.join(dir, 'scripts', 'check.mjs').replaceAll('\\', '/');
  const run = (dir) => `$runner="node"; & $runner "${script(dir)}" --check`;
  for (const dir of [repo, scratch, link, path.join(data, 'run', 'scripts'), path.join(data, 'equipments'), path.join(data, 'worktrees')]) fs.mkdirSync(dir, { recursive: true });
  for (const skill of [home, repoSkill, outside]) {
    fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true });
    fs.writeFileSync(script(skill), '');
    fs.symlinkSync(skill, path.join(link, path.basename(skill)), 'junction');
  }
  fs.writeFileSync(script(path.join(data, 'run')), '');
  fs.writeFileSync(path.join(data, 'run', 'plain.txt'), '', { flag: 'wx' });
  fs.writeFileSync(path.join(scratch, 'notes.txt'), '', { flag: 'wx' });
  fs.symlinkSync(path.join(data, 'run'), path.join(link, 'private'), 'junction');
  fs.symlinkSync(path.join(data, 'run'), path.join(scratch, 'private'), 'junction');
  fs.symlinkSync(path.join(data, 'worktrees'), path.join(scratch, 'hop'), 'junction');
  fs.symlinkSync(home, path.join(link, 'renamed'), 'junction');
  fs.symlinkSync(home, path.join(scratch, 'alias'), 'junction');
  process.chdir(repo);
  const user = dot ? parent : profile;
  Object.assign(process.env, { HOME: user, USERPROFILE: user, CRUNCH_DATA_DIR: data, CRUNCH_SCRATCH: scratch, CRUNCH_SH: 'off', CRUNCH_AUTO_APPROVE: '0' });
  const { describeForApproval, OFF_LIMITS, SCRATCH_ROOT } = await import('../server/tools.js');
  if (os.homedir() !== user || OFF_LIMITS[0] !== data || SCRATCH_ROOT !== path.dirname(scratch)
    || OFF_LIMITS.some((root) => root !== data && root !== path.join(user, '.crunch-code'))
    || [user, data, scratch].some((root) => !fs.realpathSync.native(root).startsWith(base + path.sep))) {
    throw new Error('Unisolated short path test');
  }
  const { keyHit, skillsHit, requestApproval, answerApproval, prepareGuardRequest } = await import('../server/approvals.js');
  const { buildCommandDetails } = await import('../server/sh/adapter.js');
  const { parseCommand } = await import('../server/prohibit-match.js');
  let count = 0;
  const check = async (name, command, skills, keys = false, dialect = 'pwsh', sensitive = keys) => {
    const d = await describeForApproval('run_command', { command }, repo, { roots: [scratch], dialect });
    const hit = !!skillsHit(d.op), key = !!keyHit(d.op);
    count++;
    const approval = sensitive ? d.sensitive && d.risk === 'high' : skills || (!d.sensitive && d.risk === 'medium');
    if (hit !== skills || key !== keys || !approval) {
      console.error(`${mode} ${name} skills=${hit} keys=${key} data=${!!d.sensitive} risk=${d.risk}`);
      process.exitCode = 1;
    }
  };
  // Check the actual prohibition, independently of skill or high-risk warnings.
  // These are inert strings. Deny the synthetic request without running a command.
  const checkApproval = async (name, details, expected, reported = false, skill = false, write = false) => {
    let req;
    const emit = (ev) => { if (ev.type === 'approval.request') req = ev; };
    const result = requestApproval({ scope: 'fixture', id: 'key', tool: 'run_command', details, mode: 'ask', emit });
    if (req) answerApproval(req.id, 'deny');
    const hits = req?.prohibited?.hits || [];
    const key = hits.find((h) => h.id === 'builtin:keys');
    const label = `${mode} ${name}`;
    if (await result !== 'deny' || !req || !!key !== expected) throw new Error(`${label}: unexpected key decision`);
    if (key && (!req.noAlways || !req.prohibited.hidden || req.preview)) throw new Error(`${label}: unsafe key warning`);
    if (reported && key?.pattern !== 'sh-warning') throw new Error(`${label}: replaced Sh warning`);
    const skillHit = hits.find((h) => h.id === 'builtin:skills');
    if (skill && skillHit?.pattern !== 'entry') throw new Error(`${label}: replaced Sh skill warning`);
    if (write && (!skillHit || skillHit.unplaced || !req.noAlways)) throw new Error(`${label}: missing skill write warning`);
    if (!expected && !skill && !write && req.prohibited) throw new Error(`${label}: spurious prohibition`);
    count++;
  };
  const keyWarning = async (name, command, cwd = repo) => {
    const details = await describeForApproval('run_command', { command }, cwd, { roots: [scratch], dialect: 'pwsh' });
    await checkApproval(name, details, true);
  };
  // Use the Sh adapter with synthetic results, including its parsed words.
  // No Sh process is started and no command is executed.
  const shCheck = async (name, command, expected, { cwd = repo, session = scratch, reported = false, skill = false, write = false, empty = false, fast = false, fastSkills = fast } = {}) => {
    const vars = { CRUNCH_SCRATCH: session };
    const { meta } = prepareGuardRequest('fixture', { kind: 'command', command, dialect: 'posix', cwd, vars });
    const parsed = empty ? { units: [] } : parseCommand(command, 'posix', cwd, { followVars: true, vars });
    const guardResult = { parsed, keys: reported ? { word: 'sh-warning' } : null, skills: skill ? { why: 'path', paths: ['entry'] } : null };
    const details = await buildCommandDetails(command, cwd, { scratch: session, guardResult, guardMeta: meta });
    if (reported || skill || fast || fastSkills) {
      // A positive or an unrelated workspace command needs no JS scan.
      // A long skill path can still link to keys, so only skills can skip it.
      const probe = { ...details.op, get parsed() { throw new Error(`${mode} ${name}: redundant JS scan`); } };
      if ((reported || fast) && !!keyHit(probe) !== expected) throw new Error(`${mode} ${name}: unexpected Sh result`);
      if ((skill || fastSkills) && !!skillsHit(probe) !== skill) throw new Error(`${mode} ${name}: unexpected Sh skill result`);
      count++;
    }
    await checkApproval(name, details, expected, reported, skill, write);
  };
  const suspect = mode === 'junction' || mode === 'literal';
  if (suspect) {
    const { dataPath } = await import('../server/data-root.js');
    const other = path.join(long, '.crunch-code');
    const child = path.join(data, 'ENTRY~1');
    if (mode === 'junction') fs.symlinkSync(path.join(data, 'skill-links'), child, 'junction');
    else fs.mkdirSync(child);
    if (dataPath(other, data) !== data || dataPath(data, other) !== other || dataPath(data, child, ['skill-links']) !== child) {
      throw new Error('A different directory entry was accepted as a DOS alias');
    }
    count += 3;
  }
  const linked = path.join(link, 'demo');
  const line = run(linked);
  const ordinary = `node "${script(linked)}" --check`;
  const writeTo = (file) => `echo sample > "${file.replaceAll('\\', '/')}"`;
  await shCheck('Sh positive', ordinary, true, { reported: true });
  await shCheck('Sh positive skill write', writeTo(script(linked)), false, { skill: true });
  await shCheck('Sh ordinary workspace', 'node scripts/check.mjs', false, { fast: mode === 'long' && !/~\d/.test(base) });
  if (mode === 'long') {
    await shCheck('Sh quoted workspace', 'node "scripts/check.mjs"', false, { fast: !/~\d/.test(base) });
    // Older binaries can return a negative verdict even with complete parsed words.
    for (const leaf of ['config.json.broken-1', 'push.json.2.tmp', 'equipments/demo/env.json.tmp',
      'lab', 'lab/taster-persona.txt', 'lab/taster-persona.txt.1.tmp', 'CONFIG~1.BRO', 'PUSH~1.TMP', 'lab/TASTER~1.TXT']) {
      await shCheck('Sh legacy ' + leaf, 'cat "' + path.join(data, leaf).replaceAll('\\', '/') + '"', true);
    }
    await shCheck('Sh legacy glob', 'cat *.tmp', true, { cwd: data });
    await shCheck('Sh legacy missing words', 'cat config.json.tmp', true, { cwd: data, empty: true });
    await shCheck('Sh unrelated temp file', 'cat notes.tmp', false, { cwd: data });
  }
  await shCheck('Sh safe script', ordinary, false, { fastSkills: mode === 'long' && !/~\d/.test(base) });
  await shCheck('Sh safe nested script', `pwsh.exe -NoProfile -Command '${line}'`, false);
  await shCheck('Sh scratch', 'cat "$CRUNCH_SCRATCH/notes.txt"', false);
  await shCheck('Sh scratch link', `cat "${scratch.replaceAll('\\', '/')}/private/plain.txt"`, true);
  await shCheck('Sh relative scratch link', 'cat private/plain.txt', true, { cwd: scratch });
  await shCheck('Sh scratch variable', 'cat "$CRUNCH_SCRATCH/private/plain.txt"', true);
  await shCheck('Sh scratch output', writeTo(path.join(scratch, 'ordinary.txt')), false);
  await shCheck('Sh linked key', `node "${script(path.join(link, 'private'))}"`, true);
  if (mode === 'short-dot-data' || mode === 'long-data') {
    // In these fixtures the configured data root and the default root
    // have different spellings. A quoted script can contain both.
    const mounted = fs.realpathSync.native(scratch).replaceAll('\\', '/').replace(/^([a-z]):/i, (_, d) => '/mnt/' + d.toLowerCase());
    const wrap = (body) => `pwsh.exe -Command '${body.replaceAll("'", "'\"'\"'")}'`;
    const native = async (name, command, expected) => {
      const d = await describeForApproval('run_command', { command }, repo, { roots: [scratch], dialect: 'posix' });
      await checkApproval(name, d, expected);
    };
    const shell = (dir, code) => wrap(`$work = Join-Path $env:CRUNCH_SCRATCH 'offline'
$source = @'
export JOB="${dir}"
export TMPDIR="$JOB" XDG_CACHE_HOME="$JOB/cache"
cd "$JOB"
${code}
'@
wsl --exec bash -c ($source.Replace("\\r",""))`);
    await native('script field', wrap(`$base = $env:CRUNCH_SCRATCH
$code = @'
const view = {workspace:process.env.CRUNCH_WORKSPACE, dir:process.env.CRUNCH_DATA_DIR};
console.log(JSON.stringify(view));
'@
$code | node --input-type=module -
Write-Output $base`), false);
    await native('mount prefix', shell(mounted, ''), false);
    const doubled = mounted.replace(/\/scratch\/session$/, '//scratch//session');
    await native('mount doubled separators', shell(doubled, 'cat "$JOB/notes.txt"'), false);
    await native('mount doubled link', shell(doubled, 'cat "$JOB/private/plain.txt"'), true);
    await shCheck('Sh mounted ordinary output', shell(mounted, 'echo test > "$JOB/notes.txt"'), false);
    await shCheck('Sh mounted doubled link', shell(doubled, 'cat "$JOB/private/plain.txt"'), true);
    await shCheck('Sh mounted warning', shell(mounted, ''), true, { reported: true });
    await native('mount local file', shell(mounted, "python - <<'PY'\nopen('inference/config.json')\nPY"), false);
    await native('mount local write', shell(mounted, "python - <<'PY'\nopen('LICENSE', 'w')\nPY"), false);
    await native('mount relative junction', shell(mounted, 'cat private/plain.txt'), true);
    await native('mount junction', shell(mounted + '/private', 'cat plain.txt'), true);
    await native('mount parent', shell(mounted, 'cat "$JOB/../../config.json"'), true);
    await native('mount reassigned', shell(mounted, 'JOB="$other"\ncat "$JOB/config.json"'), true);
    await native('mount unresolved', shell(mounted, 'cat "$JOB/$part"'), true);
    await native('mount outside session', shell(mounted.replace(/\/session$/, '/elsewhere'), 'cat plain.txt'), true);
  }
  if (suspect) {
    await shCheck('Sh keeps skill warning', ordinary, false, { skill: true });
  }
  // When the configured root is the DOS alias of the default data root,
  // tools.js independently flags the resolved home path as sensitive.
  await check('home', run(home), suspect || !!special, false, 'pwsh', dot);
  await check('linked', line, suspect || !!special, false, 'pwsh', dot);
  await check('repo link', run(path.join(link, 'project')), suspect || !!special);
  await check('nested PowerShell', `pwsh.exe -NoProfile -Command '${line}'`, suspect || !!special, sub, 'posix');
  await check('unknown runner', line.split('; ')[1], true);
  await check('lookalike', run(path.join(link, 'wrong')), true);
  await check('wrong skill name', run(path.join(link, 'renamed')), true);
  if (mode.startsWith('short-')) await check('unverified file', line.replace('check.mjs', 'absent.mjs'), true);
  await check('key link', run(path.join(link, 'private')), true, true);
  await check('unknown output', line + ' --out $maybe', true);
  await check('unsafe setup', '$env:NODE_OPTIONS="--trace-warnings"; ' + line, true);
  await check('tilde below the root', line.replace('/turn/', '/TURN~1/'), true);
  await check('changed runner', '$runner="other"; ' + line, true);
  await check('write', `Set-Content "${script(home)}" x`, true);
  await check('mixed write', `${line}; Remove-Item "${script(linked)}"`, true);
  await check('scratch link', `Set-Content "${script(path.join(scratch, 'alias'))}" x`, true);
  await check('mixed key', `${line}; Get-Content "${data.replaceAll('\\', '/')}/config.json"`, true, true);
  // The application and the shell can use different spellings of the same root.
  const alternate = mode.startsWith('short-') ? fs.realpathSync.native(data)
    : path.join(parent, 'RUNNER~1', sub ? '' : '.crunch-code');
  if (!suspect && fs.existsSync(alternate)) {
    if (fs.realpathSync.native(alternate) !== fs.realpathSync.native(data)) throw new Error('Unexpected alternate root');
    const entry = path.join(alternate, path.relative(data, linked));
    const alt = run(entry);
    await check('alternate script', alt, !!special, false, 'pwsh', dot);
    await check('alternate unknown runner', alt.split('; ')[1], true);
    await check('alternate write', `Set-Content "${script(entry)}" x`, true);
    await check('alternate mixed write', `${alt}; Remove-Item "${script(entry)}"`, true);
    await check('alternate scratch link', `Set-Content "${script(path.join(alternate, 'scratch', 'session', 'alias'))}" x`, true);
    if (!skillsHit({ kind: 'write', paths: [script(entry)] })) throw new Error('Unprotected alternate file write');
    const wrong = run(path.join(path.dirname(entry), 'private'));
    if (!skillsHit({ kind: 'command', dialect: 'pwsh', command: wrong, cwd: repo })) throw new Error('Unprotected alternate link target');
    count += 2;
    await keyWarning('link to protected folder', wrong);
    const direct = path.join(alternate, 'run', 'plain.txt').replaceAll('\\', '/');
    await keyWarning('read', `Get-Content "${direct}"`);
    await keyWarning('mixed read', `${line}; Get-Content "${direct}"`);
    await keyWarning('glob', `Get-Content "${direct.replace('plain', '*')}"`);
    const cwd = path.join(alternate, 'scratch', 'session');
    await shCheck('Sh mixed-root write', writeTo(script(entry)), false, { write: true });
    await shCheck('Sh mixed-root write without parsed words', writeTo(script(entry)), false, { write: true, empty: true });
    await shCheck('Sh mixed-root scratch write', writeTo(path.join(cwd, 'plain.txt')), false);
    await shCheck('Sh alternate script', `node "${script(entry)}" --check`, false);
    await shCheck('Sh alternate nested script', `pwsh.exe -NoProfile -Command '${alt}'`, false);
    await shCheck('Sh alternate read', `cat "${direct}"`, true);
    await shCheck('Sh mixed operation', `${ordinary}; cat "${direct}"`, true);
    await shCheck('Sh incomplete parse', `cat "${direct}"`, true, { empty: true });
    await shCheck('Sh relative link', 'cat private/plain.txt', true, { cwd });
    await shCheck('Sh expanded scratch link', 'cat "$CRUNCH_SCRATCH/private/plain.txt"', true, { session: cwd });
    await shCheck('Sh ordinary scratch', 'node check.mjs --scratch "$CRUNCH_SCRATCH"', false, { session: cwd });
    await shCheck('Sh alternate skill link', `node "${script(path.join(path.dirname(entry), 'private'))}"`, true, { skill: true });
    await keyWarning('relative link', 'Get-Content "private/plain.txt"', cwd);
    await keyWarning('physical parent', 'Get-Content "hop/../run/plain.txt"', cwd);
    if (!skillsHit({ kind: 'command', dialect: 'posix', cwd, command: `node -e "require('fs').writeFileSync('alias/next', 'x')"` })) throw new Error('Unprotected alternate cwd');
    for (const kind of ['read', 'write']) {
      if (!keyHit({ kind, paths: [direct] }) || !keyHit({ kind, paths: [alternate] })) throw new Error(`Unprotected alternate ${kind}`);
    }
    if (!keyHit({ kind: 'read', paths: [direct], skipsKeys: true }) || keyHit({ kind: 'read', paths: [alternate], skipsKeys: true })
      || keyHit({ kind: 'read', paths: [path.join(cwd, 'plain.txt')] })) throw new Error('Unexpected alternate file classification');
    count += 8;
  }
  const spellings = new Set([data, ...(!suspect && fs.existsSync(alternate) ? [alternate] : [])]);
  if (mode === 'long') {
    const shortRoot = path.join(long, 'CRUNCH~1');
    if (fs.existsSync(shortRoot)) {
      if (fs.realpathSync.native(shortRoot) !== data) throw new Error('Unexpected short data root');
      await shCheck('Sh short data root write', writeTo(script(path.join(shortRoot, path.relative(data, linked)))), false, { write: true });
    }
  }
  if (mode === 'long' || mode === 'short-parent') {
    for (const name of ['plain.jso', 'NEUTRA~1.TXT']) {
      await shCheck('Sh unrelated file name', `cat "${path.join(data, name).replaceAll('\\', '/')}"`, false);
    }
    // The same empty dummy has a .JSO alias at every level. Only the two
    // locations that can contain a key file should add a warning.
    for (const [sub, expected] of [['', true], ['equipments/demo', true], ['equipments/demo/nested', false],
      ['scratch/session', false], ['skills/demo/scripts', false]]) {
      const dir = path.join(data, sub);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'neutral-document.json');
      fs.writeFileSync(file, '', { flag: 'wx' });
      const alias = path.join(dir, 'NEUTRA~1.JSO');
      const a = fs.lstatSync(file, { bigint: true });
      const b = fs.lstatSync(alias, { bigint: true, throwIfNoEntry: false });
      if (b && (!b.isFile() || !a.ino || a.ino !== b.ino || a.dev !== b.dev)) throw new Error('Unexpected file alias');
      // If 8.3 generation is off, still test a possible short name as text.
      if (keyHit({ kind: 'read', paths: [file] })) throw new Error('Unexpected long dummy warning');
      count++;
      for (const root of spellings) {
        const leaf = path.join(root, sub, 'neutra~1.jso');
        const command = `cat "${leaf.replaceAll('\\', '/')}"`;
        if (!!keyHit({ kind: 'write', paths: [leaf] }) !== expected ||
            !!keyHit({ kind: 'command', command, dialect: 'posix', cwd: repo }) !== expected) throw new Error('Unexpected short file classification');
        count += 2;
        await shCheck('Sh short file name', command, expected);
      }
    }
  }
  // The first directory below the root can independently have a short name.
  for (const root of spellings) {
    const shortLinks = path.join(root, 'SKILL-~1');
    if (fs.existsSync(shortLinks)) {
      if (fs.realpathSync.native(shortLinks) !== fs.realpathSync.native(path.join(data, 'skill-links'))) throw new Error('Unexpected links alias');
      const dir = path.join(shortLinks, path.relative(path.join(data, 'skill-links'), link));
      const file = script(path.join(dir, 'demo'));
      await shCheck('Sh short links write', writeTo(file), false, { write: true });
      await check('short links root', `Set-Content "${path.join(shortLinks, 'plain.txt')}" x`, true);
      await check('short links write', `Set-Content "${file}" x`, true, false, 'pwsh', root === data || dot);
      if (!skillsHit({ kind: 'write', paths: [file] })) throw new Error('Unprotected short links directory');
      count++;
      await keyWarning('short links target', run(path.join(dir, 'private')));
      await shCheck('Sh short links target', `node "${script(path.join(dir, 'private'))}"`, true);
    }
    const holder = path.join(root, 'EQUIPM~1');
    if (fs.existsSync(holder)) {
      if (fs.realpathSync.native(holder) !== fs.realpathSync.native(path.join(data, 'equipments'))) throw new Error('Unexpected holder alias');
      if (!keyHit({ kind: 'read', paths: [holder] })) throw new Error('Unprotected short holder');
      count++;
    }
  }
  console.log(`${mode}: ${count} operations`);
}
