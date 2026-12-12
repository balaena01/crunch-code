// Inspect synthetic command lines only. No shell, server, CLI or model is run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'guard-command-'));
const home = path.join(base, 'home');
const data = path.join(home, '.crunch-code');
const scratch = path.join(data, 'scratch', 'synthetic');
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

try {
  for (const dir of [scratch, path.join(links, 'escape'), path.join(data, 'run')]) fs.mkdirSync(dir, { recursive: true });
  const link = (src, dest) => fs.symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dir of [skill, repoSkill, unrelated]) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'scenario.mjs'), '');
    link(dir, path.join(links, path.basename(dir)));
  }
  link(data, path.join(scratch, 'back'));
  link(path.join(data, 'run'), path.join(links, 'escape', 'scripts'));
  fs.writeFileSync(path.join(data, 'config.json'), '{}');
  // Isolate both DATA_DIR and the default off-limits folder before loading any server module.
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: data, CRUNCH_SCRATCH: scratch, CRUNCH_SH: 'off', CRUNCH_AUTO_APPROVE: '0' });
  const tools = await import('../server/tools.js');
  const ap = await import('../server/approvals.js');
  assert.deepEqual(tools.OFF_LIMITS, [data]);
  const describe = (command) => tools.describeForApproval('run_command', { command }, workspace, { dialect: 'posix', roots: [scratch] });
  const check = (ok, name) => {
    checks++;
    if (!ok) failures.push(name);
  };
  const inspect = async (name, command, { keys = false, skills = false, sensitive } = {}) => {
    const d = await describe(command);
    check(!!ap.keyHit(d.op) === keys, `${name} (keys)`);
    check(!!ap.skillsHit(d.op) === skills, `${name} (skills)`);
    if (sensitive !== undefined) check(!!d.sensitive === sensitive, `${name} (data folder)`);
    return d;
  };

  // Codex displays the Windows argv as a POSIX command with adjacent quoted spans.
  const pwsh = (body) => `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${body}'`;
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
  await inspect('linked repo script', pwsh(setup + viaRunner.replace('test-server-scenario', 'repo-skill')), { sensitive: false });
  await inspect('link to a lookalike folder', pwsh(setup + viaRunner.replace('test-server-scenario', 'unrelated')), { skills: true });
  await inspect('unknown runner with repeated slashes', pwsh(setup + invoke.replace('/skill-links/', '//skill-links//')), { skills: true });
  await inspect('adjacent quotes around runner', pwsh(setup + `$runner='"'node'; "'${invoke}`), { sensitive: false });
  if (process.platform === 'win32') {
    await inspect('doubled separators', pwsh(setup + `$runner="node"; ${windowsInvoke}`), { sensitive: false });
    await inspect('unknown runner with doubled separators', pwsh(setup + windowsInvoke), { skills: true });
  }
  await inspect('linked script via resolved runner', pwsh(setup + `$runner=(Get-Command node).Source; ${invoke}`), { sensitive: false });
  for (const [name, body] of [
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
  ap.forgetScope('synthetic');
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
console.log(`guard-command: ${checks - failures.length}/${checks} passed`);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
