import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const { join, resolve } = path;
const [expected, mode, ...extra] = process.argv.slice(2);
const crate = 'shell/crates/crunch-guard';
const node = fs.realpathSync.native(process.execPath);
const env = process.env;
const run = (bin, args) => execFileSync(bin, args, {
  encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
}).trim();
const ensure = (ok, message) => { if (!ok) throw new Error(message); };
const mkdir = dir => { fs.mkdirSync(dir, { recursive: true }); return dir; };

function preflight() {
  ensure(expected && !extra.length && (!mode || mode === '--check'), 'arguments');
  ensure(expected === env.CRUNCH_SCRATCH && path.isAbsolute(expected) &&
    fs.realpathSync.native(expected) === expected && path.basename(path.dirname(expected)) === 'scratch', 'scratch');
  ensure(run('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $r = Get-Item -LiteralPath $env:CRUNCH_SCRATCH -Force -ErrorAction Stop
    if ($r.PSIsContainer -and $r.FullName -ceq $env:CRUNCH_SCRATCH -and
        !(($r.Attributes -bor $r.Parent.Attributes) -band [IO.FileAttributes]::ReparsePoint)) { 'OK' }
  `]) === 'OK', 'scratch links');
  ensure(path.basename(node).toLowerCase() === 'node.exe', 'node');
  for (const file of [crate + '/src/lib.rs', crate + '/tests/powershell_context.rs',
    'shell/Cargo.lock', 'server/sh/client.js']) ensure(fs.statSync(file).isFile(), 'repo root');
}

// Copy only the sparse index entries and archives selected by the lockfile.
function registry(home) {
  const source = join(env.CARGO_HOME || join(env.USERPROFILE, '.cargo'), 'registry');
  const index = fs.readdirSync(join(source, 'index')).find(n => n.startsWith('index.crates.io-'));
  ensure(index, 'registry');
  function copy(file) {
    const dest = join(home, 'registry', file);
    mkdir(path.dirname(dest));
    fs.copyFileSync(join(source, file), dest);
  }
  copy(join('index', index, 'config.json'));
  const lock = fs.readFileSync('shell/Cargo.lock', 'utf8');
  for (const [, name, version] of lock.matchAll(/^name = "([\w-]+)"\r?\nversion = "([^"\/\\]+)"\r?\nsource = "registry/gm)) {
    const n = name.toLowerCase();
    const prefix = n.length < 3 ? String(n.length) : n.length === 3 ? '3/' + n[0] : n.slice(0,2) + '/' + n.slice(2,4);
    for (const file of [join('index', index, '.cache', prefix, n), join('cache', index, name + '-' + version + '.crate')]) {
      if (fs.existsSync(join(source, file))) copy(file);
    }
  }
}

function stage(work, head) {
  const dir = mkdir(join(work, head ? 'head' : 'tree'));
  for (const file of ['Cargo.lock', 'Cargo.toml']) fs.copyFileSync(join('shell', file), join(dir, file));
  for (const name of ['crunch-guard', 'crunch-sh', 'crunch-proc', 'crunch-img', 'crunch-fs']) {
    const from = 'shell/crates/' + name;
    const to = mkdir(join(dir, 'crates', name));
    fs.copyFileSync(from + '/Cargo.toml', join(to, 'Cargo.toml'));
    const copy = part => fs.cpSync(from + '/' + part, join(to, part), {
      recursive: true, filter(file) {
        ensure(!fs.lstatSync(file).isSymbolicLink(), 'source link');
        return true;
      }
    });
    if (name === 'crunch-guard') copy('tests');
    if (!head || name !== 'crunch-guard') copy('src');
    else {
      const files = run('git', ['ls-tree', '-r', '--name-only', head, '--', crate + '/src']).split('\n');
      for (const file of files) {
        ensure(/^shell\/crates\/crunch-guard\/src\/(?:[\w-]+\/)*[\w-]+\.rs$/.test(file), 'HEAD file');
        const dest = join(dir, file.slice(6));
        mkdir(path.dirname(dest));
        fs.writeFileSync(dest, execFileSync('git', ['show', head + ':' + file], { stdio: ['ignore','pipe','ignore'] }));
      }
    }
  }
  return dir;
}

function cases(home) {
  const data = join(home, '.crunch-code');
  const session = mkdir(join(data, 'scratch/session'));
  const repo = mkdir(join(home, 'repo'));
  for (const [link, target] of [['private','run'], ['alias','skills'], ['local','scratch/other']])
    fs.symlinkSync(mkdir(join(data, target)), join(session, link), 'junction');
  for (const file of [join(session,'ordinary.txt'), join(data,'run/dummy.txt'), join(data,'skills/demo/scripts/check.mjs')]) {
    mkdir(path.dirname(file));
    fs.writeFileSync(file, '');
  }
  const rows = [];
  for (const wrapped of [false, true]) {
    function add(id, body, want, scratch = session) {
      const op = { kind: 'command', cwd: repo, dialect: wrapped ? 'posix' : 'pwsh',
        command: wrapped ? "pwsh -Command '" + body.replaceAll("'", "'\"'\"'") + "'" : body,
        vars: scratch ? { CRUNCH_SCRATCH: scratch } : {} };
      rows.push({ id: (wrapped ? 'wrapped/' : 'direct/') + id, want, payload: {
        op, root: repo, home: repo, home_dir: home, data_dir: data, platform: 'win32',
        check_keys: true, check_skills: true
      } });
    }
    for (const [file, want] of [['ordinary.txt','none'], ['private/dummy.txt','keys']]) {
      const call = '[IO.File]::Exists("$env:CRUNCH_SCRATCH/' + file + '")';
      add(file + '/condition', 'if (' + call + ') { echo ok }', want);
      add(file + '/return', 'return ' + call, want);
      add(file + '/comparison', '$ok = $true -eq ' + call, want);
      add(file + '/description', "Write-Output 'Example: " + call + "'", 'none');
    }
    const body = `$entry = Join-Path $HOME '.crunch-code/skill-links/fixture/.claude/skills/demo/scripts/check.mjs'
$job = Join-Path $env:CRUNCH_SCRATCH 'music'
[IO.Directory]::CreateDirectory($job) | Out-Null
node $entry --scratch $env:CRUNCH_SCRATCH`;
    add('short', body, 'none');
    add('read', body.replace(/node .+$/, 'Get-Content $entry'), 'none');
    add('missing', body, 'skills', null);
    add('other', body, 'skills', repo);
    for (const [id, value] of [['unknown','$inputPath'], ['linked',"'alias'"], ['sibling',"'local'"], ['escape',"'../other'"]])
      add(id, body.replace("'music'", value), 'skills');
    add('changed', body.replace('[IO.', '$JOB = $entry; [IO.'), 'skills');
    add('write', body + '\nSet-Content $entry data', 'skills');
    add('extra', body + "\n[IO.File]::WriteAllText($entry, 'data')", 'skills');
    add('output', body + ' --out $entry', 'skills');
  }
  ensure(rows.length === 40, 'case count');
  return rows;
}

async function main() {
  preflight();
  if (mode) return console.log('OK scratch, node.exe, repository');
  const head = run('git', ['rev-parse', 'HEAD']);
  const clientURL = pathToFileURL(resolve('server/sh/client.js'));
  const work = fs.mkdtempSync(join(expected, 'rust-key-review-'));
  const report = line => {
    fs.appendFileSync(join(work, 'result.log'), line + '\n');
    console.log(line);
  };
  report(path.basename(work));
  const cargo = mkdir(join(work, 'cargo'));
  registry(cargo);
  const temp = mkdir(join(work, 'tmp'));
  const home = mkdir(join(work, 'home'));
  const rows = cases(home);
  Object.assign(env, { RUSTUP_HOME: env.RUSTUP_HOME || join(env.USERPROFILE, '.rustup'),
    CARGO_HOME: cargo, CARGO_NET_OFFLINE: 'true', TEMP: temp, TMP: temp, TMPDIR: temp,
    HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: join(home, '.crunch-code'),
    CRUNCH_SCRATCH: join(home, '.crunch-code/scratch/session'), PATH: path.dirname(node) + ';' + env.PATH });
  const { CrunchShClient } = await import(clientURL);
  async function evaluate(rev) {
    const dir = stage(work, rev);
    const label = rev ? 'HEAD' : 'WORK';
    function cargoRun(action, ...args) {
      const res = spawnSync('cargo.exe', [action, '--offline', '--locked', ...args], {
        cwd: dir, env: { ...env, CARGO_TARGET_DIR: join(dir, 'target') },
        encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024
      });
      report(label + ' cargo ' + action + ' exit=' + res.status);
      for (const [, name] of (res.stdout || '').matchAll(/^test ([\w:]+) \.\.\. FAILED\r?$/gm))
        report('FAIL ' + label + ' ' + name);
      return res.status;
    }
    const tests = cargoRun('test', '-p', 'crunch-guard', '--no-fail-fast');
    ensure(cargoRun('build', '-p', 'crunch-sh') === 0, 'offline build');
    const client = new CrunchShClient({ binary: join(dir, 'target/debug/crunch-sh.exe') });
    let failed = 0;
    try {
      await client.ensureReady();
      ensure(client.hasFeature('evaluate_guard'), 'Sh feature');
      for (const row of rows) {
        const result = await client.evaluateGuard(row.payload);
        ensure(Array.isArray(result?.prohibitions), 'Sh response');
        row[label] = result.skills ? 'skills' : result.keys ? 'keys' : 'none';
        if (row[label] !== row.want) {
          failed++;
          report('FAIL ' + label + ' ' + row.id);
        }
      }
    } finally { client.close(); }
    report(label + ' Sh ' + (40 - failed) + '/40 exit=' + Number(!!failed));
    return tests !== 0 || failed > 0;
  }
  if (await evaluate(null)) {
    process.exitCode = 1;
    await evaluate(head);
    report('case\texpected\tHEAD\tWORK');
    for (const r of rows) if (r.HEAD !== r.want || r.WORK !== r.want)
      report([r.id, r.want, r.HEAD, r.WORK].join('\t'));
  }
}

if (expected === '--help') console.log('Usage: node scripts/isolated-build.mjs <expected-session-path> [--check]\nOffline cargo test and 40 Sh checks. --check performs read-only preflight.');
else main().catch(error => {
  console.error('STOP', error.code || (error.constructor === Error && /^[\w .-]{1,32}$/.test(error.message) ? error.message : 'preflight or execution failed'));
  process.exitCode = 2;
});
