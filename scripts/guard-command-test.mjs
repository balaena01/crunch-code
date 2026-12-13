// Inspect synthetic operations only. Never execute the command strings.
// Pass --rust <crunch-sh> to check the same fixtures against evaluate_guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const previousCwd = process.cwd();
const rustArg = process.argv.indexOf('--rust');
if (rustArg !== -1) assert.ok(process.argv[rustArg + 1], 'expected --rust <crunch-sh>');
const binary = rustArg === -1 ? null : path.resolve(process.argv[rustArg + 1]);
// Windows TEMP can contain an 8.3 name (RUNNER~1). Use the same long
// spelling as the guards before building any command or link target.
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'guard-command-')));
// The skill/script suffix is ASCII, but the user's home may be Unicode.
const home = path.join(base, 'home-試験');
const data = path.join(home, '.crunch-code');
const scratch = path.join(data, 'scratch', 'synthetic');
const spaced = path.join(data, 'scratch', 'two words');
const workspace = path.join(home, 'repo');
const skill = path.join(data, 'skills', 'test-server-scenario');
const links = path.join(data, 'skill-links', 'turn', '.claude', 'skills');
const linked = path.join(links, 'test-server-scenario');
const script = path.join(linked, 'scripts', 'scenario.mjs');
const repoSkill = path.join(workspace, '.crunch-code', 'skills', 'repo-skill');
const unrelated = path.join(base, 'other', 'skills', 'unrelated');
const fwd = (s) => s.replaceAll('\\', '/');
const failures = [];
let checks = 0;
let client;
let compared = 0;

try {
  for (const dir of [scratch, spaced, path.join(links, 'escape'), path.join(data, 'run')]) fs.mkdirSync(dir, { recursive: true });
  const link = (src, dest) => fs.symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dir of [skill, repoSkill, unrelated, path.join(data, 'skills', '検査')]) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'scenario.mjs'), '');
    link(dir, path.join(links, path.basename(dir)));
  }
  link(data, path.join(scratch, 'back'));
  link(data, path.join(spaced, 'back'));
  link(skill, path.join(scratch, 'alias'));
  link(links, path.join(scratch, 'entries'));
  // The link points outside skills. Its physical parent contains protected
  // siblings that do not exist at the link's lexical parent in scratch.
  fs.mkdirSync(path.join(data, 'worktrees', 'build'), { recursive: true });
  fs.mkdirSync(path.join(scratch, 'ordinary', 'build'), { recursive: true });
  link(path.join(data, 'worktrees'), path.join(scratch, 'hop'));
  link(path.join(data, 'worktrees', 'build'), path.join(scratch, 'deep'));
  link(path.join(scratch, 'ordinary', 'build'), path.join(scratch, 'local'));
  link(skill, path.join(scratch, 'ordinary', 'entry'));
  link(skill, path.join(data, 'worktrees', 'also'));
  fs.writeFileSync(path.join(skill, 'scripts', '検査.mjs'), '');
  link(path.join(data, 'run'), path.join(links, 'escape', 'scripts'));
  fs.writeFileSync(path.join(data, 'config.json'), '{}');
  // Isolate both DATA_DIR and the default off-limits folder before loading any server module.
  process.chdir(home);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: data, CRUNCH_SCRATCH: scratch, CRUNCH_SH: 'off', CRUNCH_AUTO_APPROVE: '0' });
  const tools = await import('../server/tools.js');
  const ap = await import('../server/approvals.js');
  assert.deepEqual(tools.OFF_LIMITS, [data]);
  if (binary) {
    const { CrunchShClient } = await import('../server/sh/client.js');
    client = new CrunchShClient({ binary });
    // On Windows a child keeps its cwd locked until it exits. The client
    // closes asynchronously, so start it outside the disposable fixture.
    process.chdir(path.dirname(base));
    try {
      await client.ensureReady();
    } finally {
      process.chdir(home);
    }
    assert.ok(client.hasFeature('evaluate_guard'), 'missing evaluate_guard');
  }
  const describe = (command, cwd = workspace, root = scratch, dialect = 'posix') =>
    tools.describeForApproval('run_command', { command }, cwd, { dialect, roots: [root] });
  const check = (ok, name) => {
    checks++;
    if (!ok) failures.push(name);
  };
  const checkOp = async (name, op, keys, skills) => {
    const jsKeys = !!ap.keyHit(op);
    const jsSkills = !!ap.skillsHit(op);
    check(jsKeys === keys, `${name} (keys)`);
    check(jsSkills === skills, `${name} (skills)`);
    if (!client) return;
    const { payload } = ap.prepareGuardRequest('synthetic', op, { includeParsed: false });
    const result = await client.evaluateGuard(payload);
    assert.ok(Array.isArray(result?.prohibitions), `${name} (missing Rust result)`);
    check(!!result.keys === jsKeys, `${name} (Rust vs JS keys)`);
    check(!!result.skills === jsSkills, `${name} (Rust vs JS skills)`);
    compared++;
  };
  const inspect = async (name, command, { keys = false, skills = false, sensitive, cwd, root, dialect } = {}) => {
    const d = await describe(command, cwd, root, dialect);
    await checkOp(name, d.op, keys, skills);
    if (sensitive !== undefined) check(!!d.sensitive === sensitive, `${name} (data folder)`);
    return d;
  };

  // Codex displays the Windows argv as a POSIX command with adjacent quoted spans.
  const pwsh = (body) => `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${body}'`;
  // A repository outside the synthetic data tree is the usual shell cwd.
  // Cover both a direct PowerShell operation and a nested -Command.
  for (const [name, body, expected] of [
    ['read key', `[IO.File]::ReadAllText("${fwd(data)}/config.json")`, { keys: true, sensitive: true }],
    ['read relative key', '[IO.File]::ReadAllText("..\\.crunch-code\\config.json")', { keys: true, sensitive: true }],
    ['read combined key', '[IO.File]::ReadAllText([IO.Path]::Combine("..",".crunch-code","config.json"))', { keys: true, sensitive: true }],
    ['read key via scratch variable', '[IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/back/config.json")', { keys: true, sensitive: true }],
    ['write skill', `[System.IO.File]::WriteAllText("${fwd(skill)}/notes","x")`, { skills: true }],
    ['create in skills', `[IO.File]::Create("${fwd(skill)}/notes")`, { skills: true }],
    ['write combined skill', '[IO.File]::WriteAllText([IO.Path]::Combine("..",".crunch-code","skills","new"),"x")', { skills: true }],
    ['delete linked script', `[IO.File]::Delete("${fwd(script)}")`, { skills: true }],
    ['write through scratch link', `[IO.File]::WriteAllText("${fwd(scratch)}/alias/new","x")`, { skills: true }],
    ['write through assigned scratch root', '$root=$env:CRUNCH_SCRATCH; [IO.File]::WriteAllText("$root/alias/new","x")', { skills: true }],
    ['read skill', `[IO.File]::ReadAllText("${fwd(script)}")`, { sensitive: false }],
    ['copy from skill', `[IO.File]::Copy("${fwd(script)}","ordinary.txt")`, { sensitive: false }],
    ['read local key name', '[IO.File]::ReadAllText("config.json")', { sensitive: false }],
    ['write local file', '[IO.File]::WriteAllText("notes.txt","x")', { sensitive: false }],
    ['write scratch file', `[IO.File]::WriteAllText("${fwd(scratch)}/ordinary/new","x")`, { sensitive: false }],
    ['write via scratch variable', '[IO.File]::WriteAllText("$env:CRUNCH_SCRATCH/ordinary/out","x")', { sensitive: false }],
  ]) {
    await inspect(`workspace PowerShell ${name}`, body, { cwd: workspace, dialect: 'pwsh', ...expected });
    await inspect(`workspace nested PowerShell ${name}`, pwsh(body), { cwd: workspace, ...expected });
  }
  const expected = fwd(scratch).replaceAll('/', '\\\\') + '\\\\finish167';
  const setup = `$lab=Join-Path $env:CRUNCH_SCRATCH '"'finish167'; if ("'$lab -ne '"'${expected}') {throw 'unexpected folder'}; "'`
    + ['$env:TEMP="$lab\\tmp"', '$env:CRUNCH_DATA_DIR="$lab\\data"', '$env:CODEX_HOME="$lab\\codex"',
      '$env:CRUNCH_BROWSER_PROFILES="$lab\\browser-profiles"', '$env:USERPROFILE="$lab\\profile"', '$env:APPDATA="$lab\\appdata"',
      '$env:CRUNCH_CLAUDE_BIN="scripts/fixtures/fake-claude.mjs"', '$env:CRUNCH_CODEX_BIN="scripts/fixtures/fake-codex.mjs"'].join('; ') + '; ';
  const run = pwsh(setup + '$runner="node"; & $runner "$lab\\driver.mjs" --screen');
  const driver = await inspect('scratch driver', run, { sensitive: false });
  await inspect('edge diagnostic', pwsh(setup + 'node "$lab\\edge-diagnostic.mjs"'), { sensitive: false });
  await inspect('sandbox test', pwsh(setup + 'node scripts/codex-sandbox-test.mjs'), { sensitive: false });
  const scenario = pwsh(setup + `node "${fwd(script)}" --check "$lab\\check.mjs" --out "$lab\\shots"`);
  await inspect('linked skill script', scenario, { sensitive: false });
  const invoke = `& $runner "${fwd(script)}" --port 3944`;
  const viaRunner = `$runner="node"; ${invoke}`;
  const windowsInvoke = invoke.replaceAll('/', '\\\\');
  await inspect('linked script via literal runner', pwsh(setup + viaRunner), { sensitive: false });
  await inspect('current directory in script path', pwsh(setup + viaRunner.replace('/scripts/', '/./scripts/')), { sensitive: false });
  await inspect('linked repo script', pwsh(setup + viaRunner.replace('test-server-scenario', 'repo-skill')), { sensitive: false });
  await inspect('link to a lookalike folder', pwsh(setup + viaRunner.replace('test-server-scenario', 'unrelated')), { skills: true });
  await inspect('unknown runner with repeated slashes', pwsh(setup + invoke.replace('/skill-links/', '//skill-links//')), { skills: true });
  await inspect('adjacent quotes around runner', pwsh(setup + `$runner='"'node'; "'${invoke}`), { sensitive: false });
  if (process.platform === 'win32') {
    await inspect('doubled separators', pwsh(setup + `$runner="node"; ${windowsInvoke}`), { sensitive: false });
    await inspect('unknown runner with doubled separators', pwsh(setup + windowsInvoke), { skills: true });
  }
  await inspect('linked script via resolved runner', pwsh(setup + `$runner=(Get-Command node).Source; ${invoke}`), { sensitive: false });
  await inspect('environment setup using Join-Path', pwsh(setup + `$env:TMP=Join-Path $lab "tmp"; $env:LOCALAPPDATA="$lab\\local"; ${viaRunner}`), { sensitive: false });
  await inspect('plain PowerShell script', viaRunner, { dialect: 'pwsh', sensitive: false });
  const guarded = setup.replace('$lab -ne', '[IO.Path]::GetFullPath($lab) -ne');
  const wrapper = pwsh(guarded + viaRunner + '; exit $LASTEXITCODE').replace('-Command', '-NoProfile -NonInteractive -Command');
  await inspect('PowerShell flags and full path guard', wrapper, { sensitive: false });
  await inspect('outer environment assignment', `PATH=./tmp ${wrapper}`, { skills: true });
  await inspect('changed shell directory', wrapper.replace('-Command', '-WorkingDirectory elsewhere -Command'), { skills: true });
  for (const [name, body] of [
    ['changed executable search', `$env:Path="$lab"; ${viaRunner}`],
    ['changed executable suffix', `$env:PATHEXT=".test"; ${viaRunner}`],
    ['changed Node options', `$env:NODE_OPTIONS="--trace-warnings"; ${viaRunner}`],
    ['changed module search', `$env:NODE_PATH="$lab"; ${viaRunner}`],
    ['changed scratch', `$env:CRUNCH_SCRATCH="$lab"; ${viaRunner}`],
    ['computed setup value', `$env:TEMP="$lab" + $unknown; ${viaRunner}`],
    ['ambiguous smart quotes', `$env:TEMP="test” | Set-Alias node Remove-Item | echo “end"; ${viaRunner}`],
    ['unknown path source', `$env:TEMP="$unknown"; ${viaRunner}`],
    ['nested setup command', `$env:TEMP="$(Get-Command node)"; ${viaRunner}`],
    ['extra Join-Path arguments', `$env:TMP=Join-Path $lab "tmp" -Resolve; ${viaRunner}`],
    ['unknown condition', `if ($flag -eq $other) {throw "unknown"}; ${viaRunner}`],
    ['non-ASCII skill name', viaRunner.replace('test-server-scenario', '検査')],
    ['non-ASCII script name', viaRunner.replace('scenario.mjs', '検査.mjs')],
    ['non-ASCII name that lowercases to ASCII', viaRunner.replace('scenario.mjs', 'K.mjs')],
    ['non-ASCII argument', `${viaRunner} 検査`],
    ['unresolved runner', `$runner=$env:RUNNER; ${invoke}`],
    ['changed runner', `$runner="node"; $runner="Remove-Item"; ${invoke}`],
    ['shadowed runner', `Set-Alias node Remove-Item; ${viaRunner}`],
    ['readonly runner', `Set-Variable runner Remove-Item -Option ReadOnly; ${viaRunner}`],
    ['opaque prefix', `Invoke-Expression $unknown; ${viaRunner}`],
    ['conditional runner', `$false && ${viaRunner}`],
    ['late assignment', `${invoke}; $runner="node"`],
    ['different scope', `if ($flag) { $runner="node" }; ${invoke}`],
    ['unknown operation', `${viaRunner}; [IO.File]::Delete("${fwd(script)}")`],
    ['unclosed quote after script', `${viaRunner}; Write-Host "x`],
    ['inline code', `$runner="node"; & $runner -e "remove(${fwd(script)})"`],
    ['wrong program', `$runner="Remove-Item"; ${invoke}`],
    ['linked output', `${viaRunner} --out "${fwd(linked)}/bad"`],
    ['unknown output', `${viaRunner} --out $unknown`],
    ['linked redirect', `${viaRunner} > "${fwd(linked)}/bad"`],
    ['mixed deletion', `${viaRunner}; Remove-Item "${fwd(skill)}/SKILL.md"`],
  ]) await inspect(name, pwsh(setup + body), { skills: true });
  await inspect('path traversal', pwsh(setup + viaRunner.replace('scripts/scenario', 'scripts/../scripts/scenario')), { skills: true, keys: true });
  await inspect('setup traversal', pwsh(setup + `$env:TEMP="$lab\\..\\..\\..\\skills"; ${viaRunner}`), { skills: true, keys: true });

  const search = String.raw`rg -n '\.crunch-line|crunch-head' web/*.css`;
  const css = await inspect('CSS search', search, { sensitive: false });
  check(css.risk !== 'high', 'ordinary search risk');
  await inspect('JS search', pwsh('rg -n "\\.crunch-head|\\.crunch-sum" web/js/*.js'), { sensitive: false });
  await inspect('search in data', `${search} && rg x "${fwd(data)}/sessions"`, { sensitive: true });
  await inspect('data glob', `${search} && cat ~/.crunch*/config.json`, { keys: true, sensitive: true });
  await inspect('unknown base', 'cat "$unknown/.crunch-code/config.json"', { keys: true, sensitive: true });
  await inspect('mixed pattern', String.raw`rg '\.crunch-line|\.crunch-code/sessions' web/js`, { sensitive: true });
  await inspect('computed data name', 'cat "$base/.crunch-$name/sessions/log"', { sensitive: true });
  await inspect('linked key output', pwsh(setup + `node "${fwd(script)}" --out "$env:CRUNCH_SCRATCH/back/run/new.json"`), { keys: true });
  await inspect('script linked to key folder', pwsh(setup + viaRunner.replace('test-server-scenario', 'escape')), { keys: true, skills: true, sensitive: true });
  await inspect('linked skill output via scratch', `node "${fwd(script)}" --out "$CRUNCH_SCRATCH/back/skills/demo/output"`, { skills: true });
  await inspect('linked skill redirect', `echo x > "${fwd(scratch)}/back/skills/demo/new"`, { skills: true });
  await inspect('linked data via scratch', `${search} && cat "${fwd(scratch)}/back/sessions/log"`, { sensitive: true });
  await inspect('linked data glob', `${search} && cat "${fwd(scratch)}/back/sessions/*.json"`, { sensitive: true });
  await inspect('linked data via variable', `${search} && cat "$CRUNCH_SCRATCH/back/sessions/log"`, { sensitive: true });
  await inspect('data via traversal', `${search} && cat "$CRUNCH_SCRATCH/../../sessions/log"`, { sensitive: true });
  await inspect('opaque argument with traversal', 'inspect "@$CRUNCH_SCRATCH/../../sessions/log"', { sensitive: true });
  // Roots are resolved from the process directory, which can differ from the command's cwd.
  const root = path.relative(home, scratch);
  const fromRelative = await inspect('relative scratch root', 'cat "$CRUNCH_SCRATCH/back/sessions/log"', { root, sensitive: true });
  check(fromRelative.op.vars?.CRUNCH_SCRATCH === scratch, 'same absolute scratch for all checks');
  await inspect('ordinary relative scratch root', 'cat "$CRUNCH_SCRATCH/notes"', { root, sensitive: false });
  await inspect('space in scratch root', pwsh('Get-Content $env:CRUNCH_SCRATCH/back/sessions/log'), { root: spaced, sensitive: true });
  await inspect('space in safe scratch root', pwsh('Get-Content $env:CRUNCH_SCRATCH/notes'), { root: spaced, sensitive: false });
  await inspect('space in braced scratch path', 'cat "${CRUNCH_SCRATCH}/back/sessions/log"', { root: spaced, sensitive: true });
  await inspect('space in cmd scratch path', 'type "%CRUNCH_SCRATCH%/back/sessions/log"', { root: spaced, dialect: 'cmd', sensitive: true });
  const cwd = scratch;
  const alias = path.join(scratch, 'alias');
  const relativeWrite = await inspect('relative new output', 'echo x > alias/new.txt', { cwd, skills: true });
  await inspect('relative existing output', 'echo x >> alias/scripts/scenario.mjs', { cwd, skills: true });
  await inspect('relative link entry', 'echo x > entries/new.txt', { cwd, skills: true });
  await inspect('relative link through protected entry', 'echo x > entries/repo-skill/scripts/scenario.mjs', { cwd, skills: true });
  await inspect('relative cd', 'cd alias && echo x > new.txt', { cwd, skills: true });
  await inspect('linked parent', 'echo x > alias/../sibling.txt', { cwd, skills: true });
  await inspect('linked parent from cwd', 'echo x > ../sibling.txt', { cwd: alias, skills: true });
  await inspect('linked parent after cd', 'cd alias && echo x > ../sibling.txt', { cwd, skills: true });
  await inspect('ordinary parent', 'echo x > ordinary/../sibling.txt', { cwd, sensitive: false });
  await inspect('parent read and local output', 'cat alias/../sibling.txt > sibling.txt', { cwd, sensitive: false });
  const hop = path.join(cwd, 'hop');
  const sibling = await inspect('sibling through link parent', 'echo x > hop/../skills/demo/new.txt', { cwd, skills: true });
  await inspect('sibling from linked cwd', 'echo x > ../skills/demo/new.txt', { cwd: hop, skills: true });
  await inspect('sibling after cd', 'cd hop && echo x > ../skills/demo/new.txt', { cwd, skills: true });
  await inspect('parent in cd', 'cd hop/.. && echo x > skills/demo/new.txt', { cwd, skills: true });
  await inspect('inline write after parent in cd', `cd hop/.. && node -e 'fs.writeFileSync("skills/demo/new","ok")'`, { cwd, skills: true });
  await inspect('inline key after parent in cd', `cd hop/.. && node -e 'fs.readFileSync("config.json")'`, { cwd, keys: true, sensitive: true });
  await inspect('inline write after ordinary cd', `cd local/.. && node -e 'fs.writeFileSync("skills/demo/new","ok")'`, { cwd, sensitive: false });
  await inspect('two parents', 'rm deep/../../skill-links/turn/new.txt', { cwd, skills: true });
  await inspect('another link after parent', 'echo x > deep/../also/new.txt', { cwd, skills: true });
  await inspect('linked parent and unknown leaf', 'echo x > "hop/../skills/$name"', { cwd, skills: true });
  await inspect('sibling via known scratch', 'echo x > "$CRUNCH_SCRATCH/hop/../skills/demo/new.txt"', { skills: true });
  await inspect('PowerShell linked parent', 'Set-Content -LiteralPath "hop\\..\\skills\\demo\\new.txt" -Value x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell after Set-Location', 'Set-Location hop; Add-Content ../skills/demo/new.txt x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('sibling read', 'cat hop/../skills/demo/info.txt > local.txt', { cwd, sensitive: false });
  await inspect('unprotected sibling', 'echo x > local/../skills/demo/new.txt', { cwd, sensitive: false });
  await inspect('sibling key', 'cat hop/../config.json', { cwd, keys: true, sensitive: true });
  await inspect('sibling key with flag', 'node input.mjs --out=hop/../run/new.json', { cwd, keys: true, sensitive: true });
  await inspect('sibling via variable', 'x=hop; echo x > "$x/../skills/demo/new"', { cwd, skills: true });
  await inspect('sibling key via variable', 'x=hop; cat "$x/../config.json"', { cwd, keys: true, sensitive: true });
  await inspect('ordinary variable', 'x=local; cat "$x/../config.json"', { cwd, sensitive: false });
  await inspect('PowerShell sibling key via variable', '$p="hop"; Get-Content "$p/../config.json"', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('PowerShell sibling key after cd', 'Set-Location -LiteralPath hop; Get-Content ..\\config.json', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('sibling key folder', 'echo x > ../run/new.json', { cwd: hop, keys: true, sensitive: true });
  await inspect('sibling data', 'cat deep/../../sessions/log', { cwd, sensitive: true });
  await inspect('ordinary sibling key name', 'cat local/../config.json', { cwd, sensitive: false });
  await inspect('unknown file in linked folder', 'echo x > "alias/log-$name"', { cwd, skills: true });
  await inspect('unresolved cd before linked output', 'cd "$unclear"; echo x > "alias/$name"', { cwd, skills: true });
  await inspect('linked folder via known root and unknown file', 'echo x > "$CRUNCH_SCRATCH/alias/$name"', { skills: true });
  await inspect('unknown file in ordinary folder', 'echo x > "ordinary/$name"', { cwd, sensitive: false });
  await inspect('linked cwd', 'echo x > new.txt', { cwd: alias, skills: true });
  await inspect('linked cwd with unknown target', 'echo x > "$output"', { cwd: alias, skills: true });
  await inspect('relative PowerShell write', 'Set-Content -LiteralPath alias/new.txt -Value x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('relative PowerShell variable', 'Set-Content -LiteralPath "alias/$name" -Value x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('inline relative write', `node -e 'require("fs").writeFileSync("alias/new.txt","x")'`, { cwd, skills: true });
  await inspect('inline relative read', `node -e 'require("fs").readFileSync("alias/scripts/scenario.mjs")'`, { cwd, sensitive: false });
  await inspect('ordinary inline write', `node -e 'require("fs").writeFileSync("ordinary/new.txt","x")'`, { cwd, sensitive: false });
  // The destination can be the second argument. A move also mutates the source.
  for (const [name, command, dialect = 'posix'] of [
    ['node cp destination', `node -e 'fs.cpSync("source","alias",{recursive:true})'`],
    ['node copy after chdir', `node -e 'process.chdir("ordinary"); fs.copyFileSync("source","entry/new")'`],
    ['node copy unknown source', `node -e 'process.chdir("ordinary"); fs.copyFileSync(src,"entry/new")'`],
    ['node copy joined source', `node -e 'process.chdir("ordinary"); fs.copyFileSync(path.join("build","source"),"entry/new")'`],
    ['node copy and unsafe write', `node -e 'fs.copyFileSync("alias/in","ordinary/out"); fs.writeFileSync("alias/new","x")'`],
    ['unknown copy implementation', `node -e 'custom.copy("alias/in","ordinary/out")'`],
    ['unknown copy of linked directory', `node -e 'custom.copy("alias","ordinary")'`],
    ['node rename destination', `node -e 'process.chdir("ordinary"); fs.renameSync("source","entry/new")'`],
    ['node rename source', `node -e 'process.chdir("ordinary"); fs.renameSync("entry/file","local")'`],
    ['node create stream', `node -e 'process.chdir("ordinary"); fs.createWriteStream("entry/output")'`],
    ['python copy destination', `python -c 'shutil.copy2("source","alias")'`],
    ['python move destination', `python -c 'shutil.move("source","alias")'`],
    ['python replace destination', `python -c 'os.chdir("ordinary"); os.replace("source","entry/new")'`],
    ['PowerShell file copy', '[IO.Directory]::SetCurrentDirectory("ordinary"); [IO.File]::Copy("source","entry/out")', 'pwsh'],
    ['PowerShell file move', '[IO.Directory]::SetCurrentDirectory("ordinary"); [IO.File]::Move("source","entry/out")', 'pwsh'],
    ['PowerShell file create', '[IO.File]::Create("alias/new")', 'pwsh'],
    ['PowerShell create text', '[System.IO.File]::CreateText("alias/new")', 'pwsh'],
    ['PowerShell create directory', '[IO.Directory]::CreateDirectory("alias/new")', 'pwsh'],
    ['PowerShell create link', '[IO.File]::CreateSymbolicLink("alias/new","ordinary")', 'pwsh'],
    ['PowerShell open write', '[IO.File]::OpenWrite("alias/new")', 'pwsh'],
    ['PowerShell create after chdir', '[IO.Directory]::SetCurrentDirectory("ordinary"); [IO.File]::Create("entry/file")', 'pwsh'],
    ['PowerShell replace backup', '[IO.Directory]::SetCurrentDirectory("ordinary"); [IO.File]::Replace("source","dest","entry/backup")', 'pwsh'],
    ['PowerShell variable destination', '$dest="alias/new"; [IO.File]::Copy("source",$dest)', 'pwsh'],
    ['PowerShell variable root', '$root="alias"; [IO.File]::WriteAllText("$root/new","x")', 'pwsh'],
    ['PowerShell variable as argument', '$d="alias"; [IO.Directory]::Move("source",$d)', 'pwsh'],
    ['PowerShell variable in Combine', '$d="alias"; [IO.File]::WriteAllText([IO.Path]::Combine($d,"new"),"x")', 'pwsh'],
    ['PowerShell variable in Join-Path', '$d="alias"; Set-Content (Join-Path $d file) x', 'pwsh'],
    ['PowerShell reassigned variable', '$d="alias"; $d="ordinary"; [IO.File]::Create("$d/item")', 'pwsh'],
  ]) await inspect(name, command, { cwd, dialect, skills: true });
  await inspect('key as copy destination', `node -e 'process.chdir("hop"); fs.copyFileSync("local","../config.json")'`, { cwd, keys: true, sensitive: true });
  await inspect('key after joined source', `node -e 'process.chdir("hop"); fs.copyFileSync(path.join("a","b"),"../config.json")'`, { cwd, keys: true, sensitive: true });
  await inspect('key in joined copy source', `node -e 'process.chdir("hop"); fs.copyFileSync(path.join("..","config.json"),"out")'`, { cwd, keys: true, sensitive: true });
  await inspect('PowerShell key after directory change', '[IO.Directory]::SetCurrentDirectory("hop"); [IO.File]::Copy("file","../config.json")', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('PowerShell variable key', '$d="hop"; [IO.File]::ReadAllText("$d/../config.json")', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('key as copy source', `python -c 'os.chdir("hop"); shutil.copyfile("../config.json","local")'`, { cwd, keys: true, sensitive: true });
  await inspect('ordinary copy destination', `node -e 'process.chdir("ordinary"); fs.copyFileSync("source","build/new")'`, { cwd, sensitive: false });
  await inspect('ordinary move destination', `python -c 'shutil.move("source","ordinary")'`, { cwd, sensitive: false });
  await inspect('ordinary string replacement', `node -e 'fs.writeFileSync("ordinary/out","text".replace("text","alias"))'`, { cwd, sensitive: false });
  await inspect('read skill as copy source', `node -e 'fs.copyFileSync("alias/scripts/scenario.mjs","ordinary/out")'`, { cwd, sensitive: false });
  await inspect('read joined copy source', `node -e 'fs.copyFileSync(path.join("alias","in"),"ordinary/out")'`, { cwd, sensitive: false });
  await inspect('ordinary create', '[IO.File]::Create("ordinary/out")', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('ordinary variable destination', '$dest="ordinary/out"; [IO.File]::Copy("source",$dest)', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('ordinary variable root', '$d="ordinary"; [IO.File]::Create("$d/out")', { cwd, dialect: 'pwsh', sensitive: false });
  for (const [name, command] of [
    ['node chdir', `node -e 'process.chdir("alias"); require("fs").writeFileSync("new.txt","x")'`],
    ['node join', `node -e 'fs.writeFileSync(path.join("alias", "new.txt"), "x")'`],
    ['node resolve', `node -e 'fs.appendFileSync(path.resolve("alias", name), "x")'`],
    ['node split path', `node -e 'fs.writeFileSync(path.join("ordinary", "entry", "new.txt"), "x")'`],
    ['node parent from chdir', `node -e 'process.chdir("hop"); fs.writeFileSync("../skills/demo/new.txt","x")'`],
    ['node direct escape', `node -e 'fs.writeFileSync("../../skills/demo/new","ok")'`],
    ['node joined escape', `node -e 'fs.writeFileSync(path.join("..","..","skills","demo","new"),"ok")'`],
    ['node escape after chdir', `node -e 'process.chdir(".."); fs.writeFileSync("../skills/demo/new","ok")'`],
    ['python chdir', `python -c 'import os; os.chdir("alias"); open("new.txt","w")'`],
    ['python join', `python -c 'import os; open(os.path.join("alias", "new.txt"), "w")'`],
    ['python update after parent', `python -c 'open("hop/../skills/demo/file","r+")'`],
    ['python pathlib', `python -c 'from pathlib import Path; Path("alias", "new.txt").write_text("x")'`],
  ]) await inspect(name, command, { cwd, skills: true });
  // Naming the data root also retains the existing key-holder warning.
  await inspect('node join from data root', `node -e 'fs.writeFileSync(path.join("back","skills","demo","file"), "x")'`, { cwd, skills: true, keys: true });
  await inspect('node key after chdir', `node -e 'process.chdir("hop"); fs.readFileSync("../config.json")'`, { cwd, keys: true, sensitive: true });
  await inspect('python key after chdir', `python -c 'import os; os.chdir("deep"); open("../../run/new.json","w")'`, { cwd, keys: true, sensitive: true });
  await inspect('node joined data', `node -e 'fs.readFileSync(path.join("hop","..","sessions","log"))'`, { cwd, sensitive: true });
  await inspect('PowerShell Join-Path', 'Set-Content -LiteralPath (Join-Path "alias" "new.txt") -Value x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell reordered Join-Path', 'Set-Content (Join-Path -ChildPath output.txt -Path alias) x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell reordered joined key', 'Get-Content (Join-Path -ChildPath "../config.json" -Path hop)', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('PowerShell nested Join-Path', 'Set-Content (Join-Path (Join-Path alias demo) file) x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell nested local path', 'Set-Content (Join-Path (Join-Path ordinary demo) file) x', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('PowerShell join after parent in cd', 'Set-Location hop/..; Set-Content (Join-Path skills demo) x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell combined escape', '[IO.File]::WriteAllText([IO.Path]::Combine("..","..","skills","file"),"x")', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell nested shell', pwsh('Set-Content -LiteralPath (Join-Path "alias" "new.txt") -Value x'), { cwd, skills: true });
  await inspect('PowerShell assignment', '$p = Join-Path -Path alias -ChildPath new.txt; Set-Content -LiteralPath $p -Value x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell compact assignment', '$f=Join-Path alias leaf; Set-Content $f x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell joined sibling', 'Set-Content (Join-Path hop "../skills/demo/file") x', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell joined key', 'Get-Content (Join-Path hop "../config.json")', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('PowerShell dotnet', '[IO.File]::WriteAllText([IO.Path]::Combine("alias","new.txt"),"x")', { cwd, dialect: 'pwsh', skills: true });
  await inspect('PowerShell combined key', '[IO.File]::ReadAllText([IO.Path]::Combine("hop","..","config.json"))', { cwd, dialect: 'pwsh', keys: true, sensitive: true });
  await inspect('PowerShell path as data', 'Set-Content ordinary/new.txt -Value (Join-Path alias file)', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('PowerShell read Join-Path', 'Get-Content (Join-Path "alias" "file")', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('PowerShell local Join-Path', 'Set-Content -LiteralPath (Join-Path "ordinary" "new.txt") -Value x', { cwd, dialect: 'pwsh', sensitive: false });
  await inspect('inline read after chdir', `node -e 'process.chdir("alias"); fs.readFileSync("file")'`, { cwd, sensitive: false });
  await inspect('inline joined read', `python -c 'open(os.path.join("alias","file"),"r")'`, { cwd, sensitive: false });
  await inspect('inline joined update', `python -c 'open(os.path.join("alias","file"),"r+")'`, { cwd, skills: true });
  await inspect('inline read after Python chdir', `python -c 'os.chdir("alias"); open("work","r")'`, { cwd, sensitive: false });
  await inspect('inline joined read with local output', `node -e 'fs.writeFileSync("ordinary/out",fs.readFileSync(path.join("alias","info")))'`, { cwd, sensitive: false });
  await inspect('inline joined path as data', `node -e 'fs.writeFileSync("ordinary/out",path.join("alias","info"))'`, { cwd, sensitive: false });
  await inspect('inline chdir and join', `node -e 'process.chdir("ordinary"); fs.appendFileSync(path.join("entry","new.txt"),"x")'`, { cwd, skills: true });
  await inspect('inline ordinary chdir and join', `node -e 'process.chdir("ordinary"); fs.writeFileSync(path.join("build","file"), "alias")'`, { cwd, sensitive: false });
  await inspect('inline ordinary parent', `node -e 'fs.writeFileSync(path.join("ordinary","..","skills","demo","new"),"ok")'`, { cwd, sensitive: false });
  await inspect('inline unrelated string', `node -e 'fs.writeFileSync("ordinary.txt", "alias")'`, { cwd, sensitive: false });
  await inspect('inline ordinary key name', `node -e 'process.chdir("ordinary"); fs.readFileSync("config.json")'`, { cwd, sensitive: false });
  await inspect('relative scratch read', 'cat alias/scripts/scenario.mjs', { cwd, sensitive: false });
  await inspect('relative scratch script', 'node alias/scripts/scenario.mjs', { cwd, sensitive: false });
  await inspect('relative unknown program', '& $unknown "alias/scripts/scenario.mjs"', { cwd, dialect: 'pwsh', skills: true });
  await inspect('unknown program from linked cwd', '& $unknown "$arg"', { cwd: alias, dialect: 'pwsh', skills: true });
  await inspect('unknown program with linked argument', '& $unknown "$env:CRUNCH_SCRATCH/alias/scripts/scenario.mjs"', { dialect: 'pwsh', skills: true });
  await inspect('relative read and local output', 'cat alias/scripts/scenario.mjs > ordinary.txt', { cwd, sensitive: false });
  await inspect('ordinary scratch output', 'echo x > ordinary/new.txt', { cwd, sensitive: false });
  await inspect('relative key access', 'cat back/config.json', { cwd, keys: true, sensitive: true });
  await inspect('relative data access', 'cat back/sessions/log', { cwd, sensitive: true });
  await checkOp('relative file write', { kind: 'write', cwd, paths: ['alias/new.txt'] }, false, true);
  await checkOp('file write through linked parent', { kind: 'write', cwd: alias, paths: ['../sibling.txt'] }, false, true);
  await checkOp('sibling file write', { kind: 'write', cwd: hop, paths: ['../skills/demo/file'] }, false, true);
  await checkOp('local sibling file write', { kind: 'write', cwd, paths: ['local/../skills/demo/file'] }, false, false);
  for (const target of ['config.json', 'run/new.json', 'browser-profiles/profile', 'equipments/demo/env.json', 'scratch/synthetic/../../config.json', 'scratch/synthetic/back/run/new.json']) {
    await inspect(`mixed ${target}`, `${run}; cat "${fwd(data)}/${target}"`, { keys: true });
  }
  await inspect('direct skill write', `${scenario}; rm "${fwd(skill)}/SKILL.md"`, { skills: true });
  await inspect('linked output', `node "${fwd(script)}" --out "${fwd(linked)}/output"`, { skills: true });
  await inspect('skill traversal', 'rm "$CRUNCH_SCRATCH/../../skills/demo"', { skills: true });
  await inspect('unknown program', pwsh(`& $unknown "${fwd(script)}"`), { skills: true });
  await inspect('open quote', `node "${fwd(script)}`, { skills: true });

  // Only inspect the approval event and immediately deny the synthetic request.
  const ask = async (details, mode) => {
    let req;
    const emit = (ev) => { if (ev.type === 'approval.request') req = ev; };
    const answer = ap.requestApproval({ scope: 'synthetic', id: 'cmd', tool: 'run_command', details, mode, emit });
    if (req) ap.answerApproval(req.id, 'deny');
    check((await answer) === 'deny', `${mode} waits for the answer`);
    return req;
  };
  const ordinary = await ask(driver, 'ask');
  check(ordinary && !ordinary.prohibited, 'ordinary execution approval');
  const skillRun = await ask(await describe(pwsh(setup + viaRunner)), 'ask');
  check(skillRun && !skillRun.prohibited, 'ordinary skill execution approval');
  const cleanup = await ask(await describe(pwsh(setup + 'Remove-Item -LiteralPath "$lab\\old" -Recurse -Force')), 'edit');
  check(cleanup?.noAlways && cleanup.risk === 'high' && !cleanup.prohibited, 'ordinary recursive deletion approval');
  const protectedRead = await ask(await describe(`${scenario}; cat "${fwd(data)}/config.json"`), 'full');
  check(protectedRead?.prohibited?.hidden && protectedRead.noAlways && !protectedRead.preview, 'key warning in full mode');
  const protectedWrite = await ask(await describe(`echo x > "${fwd(scratch)}/back/skills/demo/new"`), 'full');
  check(protectedWrite?.prohibited?.hits.some((hit) => hit.id === 'builtin:skills') && protectedWrite.noAlways, 'skill warning in full mode');
  const relativeWarning = await ask(relativeWrite, 'full');
  check(relativeWarning?.prohibited?.hits.some((hit) => hit.id === 'builtin:skills') && relativeWarning.noAlways, 'relative skill warning in full mode');
  const siblingWarning = await ask(sibling, 'full');
  check(siblingWarning?.prohibited?.hits.some((hit) => hit.id === 'builtin:skills') && siblingWarning.noAlways, 'sibling skill warning in full mode');
  ap.forgetScope('synthetic');
} finally {
  client?.close();
  process.chdir(previousCwd);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  assert.ok(!fs.existsSync(base), 'the synthetic guard fixture was not removed');
}
if (binary) console.log(`guard-command: compared ${compared} operations with Rust`);
console.log(`guard-command: ${checks - failures.length}/${checks} passed`);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
