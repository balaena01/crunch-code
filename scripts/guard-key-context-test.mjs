// Guard inputs only. Inspect and cancel each synthetic request without answering it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const previous = process.cwd();
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'guard-context-')));
const home = path.join(base, 'profile');
const repo = path.join(home, 'repo');
const data = path.join(home, '.crunch-code');
const scratch = path.join(data, 'scratch', 'session');
const skill = path.join(data, 'skills', 'demo');
const links = path.join(data, 'skill-links', 'fixture', '.claude', 'skills');
const fwd = (s) => s.replaceAll('\\', '/');
const mount = (s) => fwd(s).replace(/^([a-z]):/i, (_, drive) => '/mnt/' + drive.toLowerCase());
const failures = [];
let checks = 0;
function check(ok, name) {
  checks++;
  if (!ok) failures.push(name);
}

try {
  for (const dir of [scratch, repo, links, path.join(skill, 'scripts'), path.join(data, 'run')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, 'run', 'dummy.txt'), '', { flag: 'wx' });
  fs.writeFileSync(path.join(skill, 'scripts', 'check.mjs'), '', { flag: 'wx' });
  fs.symlinkSync(skill, path.join(links, 'demo'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [target, name] of [[path.join(data, 'run'), 'private'], [skill, 'alias']]) {
    fs.symlinkSync(target, path.join(scratch, name), process.platform === 'win32' ? 'junction' : 'dir');
  }
  process.chdir(repo);
  Object.assign(process.env, { USERPROFILE: home, HOME: home, CRUNCH_DATA_DIR: data, CRUNCH_SCRATCH: scratch, CRUNCH_SH: 'off', CRUNCH_AUTO_APPROVE: '0' });
  const tools = await import('../server/tools.js');
  const ap = await import('../server/approvals.js');
  const { parseCommand } = await import('../server/prohibit-match.js');
  const { buildCommandDetails } = await import('../server/sh/adapter.js');
  if (tools.OFF_LIMITS.length !== 1 || tools.OFF_LIMITS[0] !== data || os.homedir() !== home) throw new Error('Unisolated guard test');

  const ask = async (name, details, keys, skills) => {
    let req;
    const emit = (event) => { if (event.type === 'approval.request') req = event; };
    const controller = new AbortController();
    const result = ap.requestApproval({ scope: 'fixture', id: 'probe', tool: 'run_command', details, emit, mode: 'ask', signal: controller.signal });
    controller.abort();
    check((await result) === 'deny' && !!req, name + ' approval');
    const hits = req?.prohibited?.hits || [];
    check(hits.some((h) => h.id === 'builtin:keys') === keys, name + ' keys');
    check(hits.some((h) => h.id === 'builtin:skills') === skills, name + ' skills');
    if (skills) check(req.noAlways, name + ' skill approval');
    if (keys) check(req?.prohibited?.hidden && req.noAlways && !req.preview && !req.prohibited.diff && !req.prohibited.proposal, name + ' redaction');
    if (!keys && !skills) {
      check(!req?.prohibited && !!req?.preview && req.risk === details.risk, name + ' ordinary prompt');
      if (details.sensitive) check(req.sensitive && req.risk === 'high' && req.noAlways, name + ' sensitive prompt');
    }
    return req;
  };
  const inspect = async (name, command, { dialect = 'posix', cwd = repo, session = scratch, keys = false, skills = false, sh = false } = {}) => {
    const details = await tools.describeForApproval('run_command', { command }, cwd, { roots: session ? [session] : [], dialect });
    check(!!ap.keyHit(details.op) === keys && !!ap.skillsHit(details.op) === skills, name + ' JS');
    const prompt = await ask(name + ' native', details, keys, skills);
    if (sh) {
      const { meta } = ap.prepareGuardRequest('fixture', details.op);
      const parsed = parseCommand(command, dialect, cwd, { followVars: true, vars: details.op.vars });
      // Older guard responses can omit the .NET code block.
      parsed.opaque = parsed.opaque.filter((o) => !(o.prog === 'pwsh' && o.code));
      // A piped read may be present only as a unit in a negative result.
      if (parsed.units.some((u) => u.prog === 'read' && u.piped)) {
        parsed.assigns = parsed.assigns.filter((v) => !v.src.includes(' | '));
      }
      for (const positive of [false, true]) {
        const guardResult = { parsed, keys: positive ? { word: 'reported' } : null, skills: null };
        const shDetails = await buildCommandDetails(command, cwd, { scratch: session, guardResult, guardMeta: meta });
        const event = await ask(name + (positive ? ' Sh positive' : ' Sh negative'), shDetails, positive || keys, skills);
        if (positive) check(event?.prohibited?.hits.some((h) => h.id === 'builtin:keys' && h.pattern === 'reported'), name + ' preserved');
      }
      if (skills) {
        const guardResult = { parsed, keys: null, skills: { why: 'path', paths: ['reported-skill'] } };
        const shDetails = await buildCommandDetails(command, cwd, { scratch: session, guardResult, guardMeta: meta });
        const event = await ask(name + ' Sh skill', shDetails, false, true);
        check(event?.prohibited?.hits.some((h) => h.id === 'builtin:skills' && h.pattern === 'reported-skill'), name + ' skill preserved');
      }
    }
    return prompt;
  };

  // POSIX quoting of a Windows argv, including adjacent quoted spans.
  const head = '"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command ';
  const wrap = (s) => head + "'" + s.replaceAll("'", "'\"'\"'") + "'";
  const folders = 'docs docs/guide src web/js';
  const files = 'AGENTS.md CLAUDE.md .crunch-code/prohibitions.json';
  const loop = (body, choices = files) => `for dir in ${folders}; do for item in ${choices}; do ${body}; done; done`;
  const existence = 'if test -f "$dir/$item"; then echo "$dir/$item"; fi';
  await inspect('nested metadata', loop(existence), { sh: true });
  for (const [label, assignment] of [
    ['plain', 'dir="$HOME/.crunch-code/run"'],
    ['formatted', 'printf -v dir "%s" "$HOME/.crunch-code/run"'],
    ['attached', 'printf -vdir "%s" "$HOME/.crunch-code/run"'],
  ]) {
    await inspect('rebound ' + label, loop(assignment + '; ' + existence, 'dummy.txt ' + files), { keys: true, sh: true });
  }
  await inspect('independent variable', loop('printf -v other "%s" ok; ' + existence), { sh: true });
  const input = 'printf "%s\\n" "$HOME/.crunch-code/run" | ';
  for (const [scope, setup] of [['default', ''], ['lastpipe', 'shopt -s lastpipe; ']]) {
    for (const [label, target] of [['named', 'dir'], ['indexed', 'dir[0]'], ['dynamic', '"$target"']]) {
      const rebind = input + 'read -r ' + target + '; ' + existence;
      await inspect(scope + ' piped ' + label, setup + loop(rebind, 'dummy.txt ' + files), { keys: true, sh: true });
    }
    const implicit = `for REPLY in ${files}; do ${input}read -r; test -f "$REPLY/dummy.txt"; done`;
    await inspect(scope + ' piped implicit', setup + implicit, { keys: true, sh: true });
  }
  await inspect('independent pipe', loop('printf "%s\\n" fixture | read -r other; ' + existence), { sh: true });
  await inspect('independent index', loop('printf "%s\\n" fixture | read -r other[0]; ' + existence), { sh: true });
  await inspect('single metadata', 'for rel in .crunch-code/rules.json docs/file; do test -e "$rel"; done');
  await inspect('bracket metadata', loop('if [ -f "$dir/$item" ]; then printf "%s" "$dir/$item"; fi'));
  await inspect('literal metadata', 'test -f src/.crunch-code/rules.json');
  await inspect('direct key operand', 'test -f "$HOME/.crunch-code/config.json"', { keys: true });
  await inspect('unknown predicate source', 'test -f "$other/.crunch-code/$file"', { keys: true });
  await inspect('unknown predicate suffix', loop('test -f "$item/$other"'), { keys: true });
  await inspect('concatenated predicate', loop('test -f "$dir/$item.json"', '.crunch-code/config other'), { keys: true });
  await inspect('assignment after predicate', 'test -f "$item"; for item in .crunch-code/rules.json; do echo "$item"; done', { keys: true });
  await inspect('predicate with protected choice', loop('test -f "$item"', '"$HOME/.crunch-code/config.json" other'), { keys: true });
  await inspect('ordinary list', loop(existence, 'one.md two.md'));
  await inspect('mixed content', loop(existence) + '; cat "$HOME/.crunch-code/run/dummy.txt"', { keys: true });
  await inspect('redirected input', loop('test -f "$dir/$item" < "$HOME/.crunch-code/run/dummy.txt"'), { keys: true });
  await inspect('mixed variable', loop('if test -f "$dir/$item"; then cat "$dir/$item"; fi', '"$HOME/.crunch-code/config.json" other'), { keys: true });
  await inspect('unknown reader', loop('reader "$dir/$item"'), { keys: true });
  await inspect('other executable', loop('./tools/test -f "$dir/$item"'), { keys: true });
  await inspect('command substitution', loop('test -f "$(cat "$HOME/.crunch-code/config.json")"'), { keys: true });

  const setup = `$ErrorActionPreference = "Stop"
$base = $env:CRUNCH_SCRATCH
if (!$base -or ![System.IO.Path]::IsPathFullyQualified($base)) { throw 'Missing directory' }
$root = (Resolve-Path -LiteralPath $base).Path
if ((Split-Path -Leaf $root) -ne '${path.basename(scratch)}') { throw 'Wrong directory' }
$env:TEMP = $root
$env:TMP = $root
$env:TMPDIR = $root
$env:CRUNCH_DATA_DIR = Join-Path $root ('measure-' + [Guid]::NewGuid().ToString('N'))
$env:CRUNCH_WORKSPACE = $env:CRUNCH_DATA_DIR
$env:HOME = $env:CRUNCH_DATA_DIR
$env:USERPROFILE = $env:CRUNCH_DATA_DIR
$env:CODEX_HOME = $env:CRUNCH_DATA_DIR
$env:CLAUDE_CONFIG_DIR = $env:CRUNCH_DATA_DIR
$env:CRUNCH_PROVIDER = 'mock'`;
  const measure = `import assert from 'node:assert/strict';
globalThis.fetch = () => { throw Error('Offline'); };
const session = {workspace: process.env.CRUNCH_WORKSPACE, permission:'read'};
const db = {dir:process.env.CRUNCH_DATA_DIR, sessions:new Map()};
const count = s => ({bytes: Buffer.byteLength(s), estimate: Math.ceil(s.length/4)});
for (const item of ['a', 'b']) console.log(JSON.stringify(count(item)));
assert.ok(!db.sessions.size);`;
  const feed = (body) => `$script = @'
${body}
'@
$script | node --input-type=module -
exit $LASTEXITCODE`;
  const body = setup + '\n' + feed(measure);
  await inspect('native PowerShell', body, { dialect: 'pwsh', sh: true });
  const measurement = await inspect('wrapped measurement', wrap(body), { sh: true });
  check(measurement?.sensitive && measurement.risk === 'high', 'independent data folder prompt');
  await inspect('wrapped without expansion', wrap(body), { session: null });
  await inspect('joined spans', head + "'" + body.replace(/'[^$\n]*?(?=\n|$)/g, (s) => "'\"" + s + "\"'") + "'");
  await inspect('other estimate', wrap(body.replace('Math.ceil(s.length/4)', 'estimate(s)')), { sh: true });
  await inspect('member only', wrap(feed('console.log(process.env.CRUNCH_WORKSPACE);')));
  await inspect('plain identifier', wrap(body.replaceAll('.CRUNCH_', '.FIXTURE_')));
  await inspect('actual data operand', wrap(feed("fs.readFileSync(process.env.CRUNCH_DATA_DIR + '/config.json')")), { keys: true, sh: true });
  for (const source of [
    'const v = process.env.CRUNCH_DATA_DIR; consume(v);',
    'const v = {dir:process.env.CRUNCH_DATA_DIR}; consume(v);',
    'const v = {dir:process.env.CRUNCH_DATA_DIR}; consume(v.dir);',
    'consume({dir:process.env.CRUNCH_DATA_DIR});',
    'function later() { consume(v); } const v = {dir:process.env.CRUNCH_DATA_DIR}; later();',
  ]) {
    await inspect('unknown data use', wrap(feed(source)), { keys: true, sh: true });
    await inspect('direct unknown data use', feed(source), { dialect: 'pwsh', keys: true, sh: true });
  }
  const configured = body.replace('assert.ok(!db.sessions.size);', 'measure(db, session);');
  await inspect('isolated measurement settings', wrap(configured), { sh: true });
  await inspect('isolated direct settings', configured, { dialect: 'pwsh', sh: true });
  await inspect('unknown setup', wrap(configured.replace('$base = $env:CRUNCH_SCRATCH', '$base = $other')), { keys: true, sh: true });
  await inspect('reset after binding', wrap(configured.replace('$script |', '$env:CRUNCH_DATA_DIR = $other\n$script |')), { keys: true, sh: true });
  await inspect('directory operand', wrap(feed('fs.readdirSync(process.env.CRUNCH_DATA_DIR)')), { keys: true });
  await inspect('protected variable', wrap('$dir = "$HOME/.crunch-code"; Get-Content "$dir/run/dummy.txt"'), { keys: true });
  await inspect('relative protected', wrap(body + '\nGet-Content "../.crunch-code/config.json"'), { keys: true });
  await inspect('protected in script', wrap(feed(measure + `\nfs.readFileSync("${fwd(data)}/run/dummy.txt")`)), { keys: true });
  for (const [label, source] of [
    ['key', `fs.readFileSync("${fwd(data)}/config.json");`],
    ['relative key', 'fs.readFileSync("../.crunch-code/run/dummy.txt");'],
    ['linked key', `fs.readFileSync("${fwd(scratch)}/private/dummy.txt");`],
  ]) {
    await inspect('direct pipe ' + label, feed(source), { dialect: 'pwsh', keys: true });
    await inspect('wrapped pipe ' + label, wrap(feed(source)), { keys: true, sh: true });
  }
  await inspect('scratch escape', wrap(body + '\nGet-Content "$env:CRUNCH_SCRATCH/../../config.json"'), { keys: true });
  await inspect('scratch junction', wrap(body + '\nGet-Content "$env:CRUNCH_SCRATCH/private/dummy.txt"'), { keys: true, sh: true });
  await inspect('skill write', wrap(body + '\nSet-Content "$env:CRUNCH_SCRATCH/alias/note" test'), { skills: true, sh: true });
  await inspect('relative key', 'cat private/dummy.txt', { cwd: scratch, keys: true, sh: true });
  await inspect('relative ordinary', 'cat ordinary.txt', { cwd: scratch, sh: true });
  await inspect('indirect key', 'cat "$CRUNCH_SCRATCH/private/dummy.txt"', { keys: true, sh: true });
  await inspect('indirect ordinary', 'cat "$CRUNCH_SCRATCH/ordinary.txt"', { sh: true });
  await inspect('relative skill link', 'echo x > alias/report.txt', { cwd: scratch, skills: true, sh: true });
  await inspect('unknown variable', 'cat "$other/.crunch-code/$file"', { keys: true });

  // Only the synthetic root above is mounted. The shell and Python text
  // are arguments for the guards, including the nested quote boundaries.
  const preface = `$work = Join-Path $env:CRUNCH_SCRATCH 'offline'; $env:TEMP=$work; $env:TMP=$work`;
  const wsl = (text) => `${preface}
$source = @'
${text}
'@
wsl -d Ubuntu --exec bash -c ($source.Replace("\\r",""))`;
  const prefix = `export SC=${mount(scratch)}/offline
export TMPDIR="$SC" XDG_CACHE_HOME="$SC/cache"
export PATH="$HOME/.local/bin:$PATH"
cd "$SC"`;
  const python = (code) => wsl(`${prefix}
python - <<'PY'
from pathlib import Path
import hashlib, os, shutil
root = Path(os.environ['SC'])
${code}
PY`);
  const read = python('print(hashlib.sha256((root / "sample").read_bytes()).hexdigest())');
  const write = python('p=Path("LICENSE")\np.write_bytes(p.read_bytes().replace(b"\\r\\n", b"\\n"))');
  const copy = python('shutil.copyfile("inference/config.json", root / "copy")\nprint(sum(x*x for x in range(3)))');
  await inspect('temporary variables', wrap(preface));
  await inspect('WSL prefix', wrap(wsl(prefix)), { sh: true });
  await inspect('WSL hash', wrap(read), { sh: true });
  await inspect('WSL text write', wrap(write), { sh: true });
  await inspect('WSL local file', wrap(copy), { sh: true });
  const ps = { dialect: 'pwsh', sh: true };
  await inspect('WSL unwrapped', copy, ps);
  await inspect('WSL unwrapped POSIX input', copy, { sh: true });
  await inspect('WSL doubled separator', wrap(write.replace('/scratch/session', '//scratch//session')), { sh: true });
  await inspect('WSL simple read', wsl(prefix + '\ncat "$SC/report.txt"'), ps);
  await inspect('PowerShell simple read', preface + '; Get-Content "$work/summary.txt"', ps);
  await inspect('PowerShell simple write', preface + '; Set-Content "$work/summary.txt" data', ps);
  await inspect('PowerShell simple method', preface + '\n[IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/report.txt")', ps);
  for (const [name, command] of [
    ['parent', 'Get-Content "$work/../../../config.json"'],
    ['junction', 'Get-Content "$work/../private/dummy.txt"'],
    ['joined parent', 'Get-Content (Join-Path $work "../../../config.json")'],
    ['joined link', '$v=Join-Path $env:CRUNCH_SCRATCH "private/dummy.txt"; Get-Content $v'],
    ['joined home', '$v=Join-Path $HOME ".crunch-code/run/dummy.txt"; Get-Content $v'],
    ['joined file', '$v = Join-Path $HOME ".crunch-code/config.json"; [IO.File]::ReadAllText($v)'],
    ['file method', '[IO.File]::ReadAllText("$work/../../../config.json")'],
    ['session method', '[IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/private/dummy.txt")'],
    ['piped shell', "$s = @'\ncat $HOME/.crunch-code/config.json\n'@\n$s | bash"],
  ]) {
    const text = preface + '\n' + command;
    await inspect('PowerShell ' + name, text, { ...ps, keys: true });
    await inspect('POSIX input ' + name, text, { keys: true, sh: true });
    await inspect('wrapped ' + name, wrap(text), { keys: true, sh: true });
  }
  for (const [name, shell] of [
    ['direct', 'cat "$HOME/.crunch-code/config.json"'],
    ['home variable', 'export DIR="$HOME/.crunch-code/run"\ncat "$DIR/dummy.txt"'],
    ['absolute', `cat "${mount(data)}/run/dummy.txt"`],
    ['composed', prefix + "\npython - <<'PY'\nopen(Path.home()/'.crunch-code'/'config.json')\nPY"],
    ['assigned parent', prefix + '\nfile="$SC/../../../config.json"\ncat "$file"'],
  ]) await inspect('unwrapped shell ' + name, wsl(shell), { ...ps, keys: true });
  await inspect('WSL outer access', wrap(write + '\nGet-Content "$env:CRUNCH_SCRATCH/../../config.json"'), { keys: true });
  await inspect('WSL inner access', wrap(wsl(prefix + '\ncat "$HOME/.crunch-code/config.json"')), { keys: true });
  await inspect('WSL traversal', wrap(wsl(prefix + '\ncat "$SC/../../../config.json"')), { keys: true });
  if (process.platform === 'win32') {
    const direct = wsl(`cat "${mount(scratch)}/private/dummy.txt"`);
    await inspect('direct mount link', direct, { ...ps, keys: true });
    await inspect('direct mount link POSIX input', direct, { keys: true, sh: true });
    await inspect('direct mount link wrapped', wrap(direct), { keys: true, sh: true });
    const atSession = `export WORK=${mount(scratch)}\ncd "$WORK"\n`;
    for (const [name, input] of [
      ['variable link', 'cat "$WORK/private/dummy.txt"'],
      ['relative link', 'cat private/dummy.txt'],
      ['absolute link', `cat "${mount(scratch)}/private/dummy.txt"`],
      ['inline link', "python - <<'PY'\nopen('private/dummy.txt')\nPY"],
    ]) await inspect('WSL ' + name, wrap(wsl(atSession + input)), { keys: true, sh: true });
  }
  // A directory creation and a separate skill invocation in the same
  // PowerShell body do not necessarily have the same destination.
  const entry = `$entry = Join-Path $HOME '.crunch-code/skill-links/fixture/.claude/skills/demo/scripts/check.mjs'`;
  const job = `$job = Join-Path $env:CRUNCH_SCRATCH 'fresh'`;
  const create = '[IO.Directory]::CreateDirectory($job) | Out-Null';
  const screen = `node $entry --scratch $env:CRUNCH_SCRATCH
node $entry --css-only
node --check web/js/example.js`;
  const setupDir = `${job}\n${create}`;
  const scenario = `${entry}\n${setupDir}\n${screen}`;
  const discover = `$suite = Join-Path $HOME '.crunch-code/skill-links/fixture/.claude/skills'
$allocate = Join-Path $suite 'workspace/scripts/new.mjs'
$inspect = Join-Path $suite 'presentation/scripts/inspect.mjs'
node $allocate new --scratch $env:CRUNCH_SCRATCH
node $inspect --css-only
node --check web/js/example.js`;
  await inspect('two skill entries', wrap(discover), { sh: true });
  await inspect('two skill entries with write', wrap(discover + '\nSet-Content $inspect data'), { skills: true, sh: true });
  await inspect('joined entry', wrap(`${entry}\n${job}\nNew-Item -ItemType Directory -Path $job\n${screen}`), { sh: true });
  await inspect('scratch directory', scenario, ps);
  await inspect('scratch directory wrapped', wrap(scenario), { sh: true });
  await inspect('report output', wrap(`${setupDir}\n${entry}\nnode $entry --out "$job/measure.json"`), { sh: true });
  await inspect('directory through skill link', wrap(scenario.replace('fresh', 'alias')), { skills: true, sh: true });
  await inspect('unresolved directory', wrap(scenario.replace("'fresh'", '$inputPath')), { skills: true, sh: true });
  await inspect('changed directory', wrap(scenario.replace(create, '$job = $entry; ' + create)), { skills: true, sh: true });
  await inspect('conditional call', wrap(entry + '\nif ($ok) { [IO.File]::WriteAllText($entry, "data") }'), { skills: true, sh: true });
  await inspect('direct conditional call', entry + '\nif ($ok) { [IO.File]::WriteAllText($entry, "data") }', { ...ps, skills: true });
  await inspect('direct unresolved directory', scenario.replace("'fresh'", '$inputPath'), { ...ps, skills: true });
  await inspect('conditional key', wrap('if ($ok) { [IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/private/dummy.txt") }'), { keys: true, sh: true });
  await inspect('conditional local', wrap('if ($ok) { [IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/report.txt") }'), { sh: true });
  await inspect('condition expression', wrap('if ([IO.File]::Exists("$env:CRUNCH_SCRATCH/private/dummy.txt")) { echo ok }'), { keys: true, sh: true });
  await inspect('condition local', wrap('if ([IO.File]::Exists("$env:CRUNCH_SCRATCH/report.txt")) { echo ok }'), { sh: true });
  await inspect('compound condition', wrap('if ($ok -and [IO.File]::ReadAllText("$env:CRUNCH_SCRATCH/private/dummy.txt")) { echo ok }'), { keys: true, sh: true });
  const exists = (file) => `[IO.File]::Exists("$env:CRUNCH_SCRATCH/${file}")`;
  for (const [kind, encode, options] of [['direct', (s) => s, ps], ['wrapped', wrap, { sh: true }]]) {
    for (const [label, file, keys] of [['link', 'private/dummy.txt', true], ['ordinary', 'report.txt', false]]) {
      const call = exists(file);
      for (const [form, text] of [
        ['return', `return ${call}`],
        ['comparison', `if ($true -eq ${call}) { echo ok }`],
        ['reverse', `if (${call} -ne $false) { echo ok }`],
        ['assigned comparison', `$result = $false -ne ${call}`],
      ]) await inspect(`${kind} ${label} ${form}`, encode(text), { ...options, keys });
    }
    const inert = `return ${exists('private/dummy.txt')}`;
    // Expected comment boundaries checked with PowerShell Parser.ParseInput.
    for (const [label, prefix, comment] of [
      ['group', '(1)', true], ['block', 'if ($true) { 1 }', true],
      ['call', '[math]::Abs(1)', true], ['method', '"abc".ToString()', true],
      ['single', "Write-Output 'abc'", true], ['double', 'Write-Output "abc"', true],
      ['subexpression', 'Write-Output $(1)', true], ['variable', '${name}', true],
      ['assigned quote', '$n="abc"', true], ['assigned expression', '$n=$(1)', true],
      ['assigned variable', '$n=${name}', true], ['return variable', 'return ${name}', true],
      ['argument equals quote', 'Write-Output x="abc"', false], ['argument equals expression', 'Write-Output x=$(1)', false],
      ['invocation', '& { 1 }', true], ['invoked variable', '& ${name}', false],
      ['argument', 'Write-Output ${name}', false], ['joined quote', 'Write-Output abc"def"', false],
      ['joined expression', 'Write-Output abc$(1)', false],
    ]) {
      await inspect(kind + ' boundary ' + label, encode(`${prefix}#tag; ${inert}`), { ...options, keys: !comment });
      if (comment) await inspect(kind + ' nested ' + label, encode(`${prefix}# if (${exists('private/dummy.txt')}) { echo ok }`), options);
    }
    await inspect(kind + ' hash word', encode(`Write-Output track#1; ${inert}`), { ...options, keys: true });
    await inspect(kind + ' next line', encode(`Write-Output "abc"#tag\n${inert}`), { ...options, keys: true });
    await inspect(kind + ' hash word ordinary', encode(`Write-Output track#1; return ${exists('report.txt')}`), options);
    await inspect(kind + ' hash comment', encode(`Write-Output track #1; ${inert}`), options);
    await inspect(kind + ' separator comment', encode(`Write-Output track;# if (${exists('private/dummy.txt')}) { echo ok }`), options);
    await inspect(kind + ' quoted example', encode(`Write-Output '${inert}'`), options);
    await inspect(kind + ' line comment', encode(`# ${inert}\nWrite-Output ok`), options);
    await inspect(kind + ' block comment', encode(`<# ${inert} #>\nWrite-Output ok`), options);
    await inspect(kind + ' mixed comment', encode(`return ${exists('report.txt')} # ${inert}`), options);
    await inspect(kind + ' conditional comment', encode(`if (${exists('report.txt')}) { echo ok } # ${inert}`), options);
    await inspect(kind + ' conditional string', encode(`Write-Output 'if (${exists('private/dummy.txt')}) { echo ok }'`), options);
    await inspect(kind + ' literal block', encode(`$sample = @'\n${inert}\n'@\nWrite-Output ok`), options);
    await inspect(kind + ' music scratch', encode(`$job = Join-Path $env:CRUNCH_SCRATCH 'audio'\nreturn [System.IO.File]::Exists("$job/report.txt")`), options);
    await inspect(kind + ' full name', encode(`return [System.IO.File]::Exists("$env:CRUNCH_SCRATCH/private/dummy.txt")`), { ...options, keys: true });
  }
  await inspect('other file call', wrap(scenario + '\n[IO.File]::WriteAllText($entry, "data")'), { skills: true, sh: true });
  await inspect('other write', wrap(scenario + '\nSet-Content $entry data'), { skills: true, sh: true });
  await inspect('other removal', wrap(scenario + '\nRemove-Item $entry'), { skills: true, sh: true });
  await inspect('skill output', wrap(scenario + '\nnode $entry --out "$entry/report.json"'), { skills: true, sh: true });
  await inspect('unknown runner', wrap(entry + '\n& $runner $entry --css-only'), { skills: true, sh: true });
  await inspect('program output as destination', wrap(entry + '\n$target = (node $entry | ConvertFrom-Json).path\nmkdir "$target/log"'), { skills: true, sh: true });
  const removal = await inspect('ordinary deletion', 'rm -rf ./ordinary');
  // A configured data root need not have the default name. Use the
  // synthetic home variable so no ancestor of the fixture is a hint.
  const custom = path.join(home, 'fixture-state');
  fs.mkdirSync(path.join(custom, 'run'), { recursive: true });
  fs.writeFileSync(path.join(custom, 'run', 'dummy.txt'), '', { flag: 'wx' });
  tools.OFF_LIMITS.push(custom);
  try {
    for (const [label, child, keys] of [['protected', 'run/dummy.txt', true], ['ordinary', 'reports/dummy.txt', false]]) {
      const file = 'fixture-state/' + child;
      for (const [form, text] of [
        ['method', `return [IO.File]::Exists("$HOME/${file}")`],
        ['join', `$file = Join-Path $HOME '${file}'; Get-Content $file`],
      ]) {
        await inspect(`custom ${label} ${form}`, text, { ...ps, keys });
        await inspect(`wrapped custom ${label} ${form}`, wrap(text), { keys, sh: true });
      }
    }
  } finally {
    tools.OFF_LIMITS.pop();
  }
  check(removal?.risk === 'high' && removal.noAlways, 'deletion still requires approval');

  if (failures.length) throw new Error('Failed guard cases: ' + failures.join(', '));
  console.log(`guard-key-context: ${checks} checks passed`);
} finally {
  process.chdir(previous);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
}
