import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node scripts/check.mjs [--dry-run]\nWindows: check CHROME_PATH, Chrome and Edge. Launch once in CRUNCH_SCRATCH and verify DevToolsActivePort against /json/version. --dry-run only lists candidates and previous profiles.');
  process.exit(0);
}
const env = process.env;
const root = env.CRUNCH_SCRATCH;
const dry = args[0] === '--dry-run';
const result = { status: 'FAIL', stage: 'scratch', port: '-', exit: '-', profile: '-' };
const folder = p => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory();

function record(dir) {
  const file = path.join(dir, 'DevToolsActivePort');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 2048) return [];
  const [port, endpoint] = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  return /^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535 ? [+port, endpoint] : [];
}

function previous(dir, depth = 0) {
  const name = path.basename(dir);
  if (depth && (name === 'profile' || /^(chrome|edge)$/i.test(path.basename(path.dirname(dir))) && /^\d+$/.test(name))) {
    console.log('Previous', path.relative(root, dir), 'port', record(dir)[0] ?? '-');
    return;
  }
  if (depth >= 4) return;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.isDirectory() && !item.isSymbolicLink() && !['draft','node_modules','.git','Default'].includes(item.name))
      previous(path.join(dir, item.name), depth + 1);
  }
}

function choose() {
  const rows = [];
  function inspect(source, bin) {
    let version = 'missing';
    if (bin && /^[a-z]:[\\/]/i.test(bin) && /^(chrome|msedge)\.exe$/i.test(path.basename(bin)) && fs.statSync(bin, { throwIfNoEntry: false })?.isFile()) {
      const value = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '[Diagnostics.FileVersionInfo]::GetVersionInfo($env:CHECK_BIN).ProductVersion'],
        { windowsHide: true, timeout: 5000, encoding: 'utf8', env: { ...env, CHECK_BIN: bin } }).trim();
      version = /^\d+(\.\d+)+$/.test(value) ? value : 'unknown';
    }
    rows.push({ source, version, bin });
  }
  if (env.CHROME_PATH) inspect('CHROME_PATH', env.CHROME_PATH);
  for (const [name, suffix] of [['Chrome','Google/Chrome/Application/chrome.exe'], ['Edge','Microsoft/Edge/Application/msedge.exe']]) {
    for (const key of ['ProgramFiles','ProgramFiles(x86)','LOCALAPPDATA'])
      inspect(name + ' ' + key, env[key] && path.join(env[key], suffix));
  }
  const selected = (env.CHROME_PATH ? rows.slice(0, 1) : rows).find(r => /^\d/.test(r.version));
  console.table(rows.map(r => ({ source: r.source, version: r.version, selected: r === selected })));
  return selected?.bin;
}

function getVersion(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/version', agent: false }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', part => { body += part; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    const timer = setTimeout(() => req.destroy(Object.assign(new Error(), { code: 'TIMEOUT' })), 800);
    req.on('close', () => clearTimeout(timer));
  });
}

async function run() {
  if (args.length !== Number(dry) || process.platform !== 'win32' || !root || !path.isAbsolute(root) || !folder(root)) return;
  const work = dry ? null : fs.mkdtempSync(path.join(root, 'cdp-'));
  if (work) {
    env.TMP = env.TEMP = path.join(work, 'tmp');
    env.CRUNCH_DATA_DIR = path.join(work, 'data');
    env.CRUNCH_BROWSER_PROFILES = path.join(work, 'profiles');
    for (const dir of [env.TMP, env.CRUNCH_DATA_DIR, env.CRUNCH_BROWSER_PROFILES]) fs.mkdirSync(dir);
    console.log('Work', path.basename(work));
  }
  previous(root);
  result.stage = 'browser';
  const bin = choose();
  if (!bin) return;
  if (dry) { result.status = 'DRY RUN'; return; }
  const profile = path.join(work, 'profile');
  fs.mkdirSync(profile);
  result.profile = path.relative(root, profile);
  result.stage = 'spawn';
  const child = spawn(bin, ['--headless=new','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
    '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank'],
    { cwd: work, windowsHide: true, stdio: 'ignore' });
  let ended = false;
  const closed = new Promise(resolve => {
    child.on('error', e => { result.error = e.code; });
    child.once('close', (code, signal) => { ended = true; result.exit = code ?? signal; resolve(); });
  });
  try {
    result.stage = 'DevToolsActivePort';
    const deadline = Date.now() + 15000;
    while (!ended && Date.now() < deadline) {
      await sleep(150);
      const [port, endpoint] = record(profile);
      if (port) result.port = port;
      if (ended || !port || port === 3939 || !endpoint?.startsWith('/devtools/browser/')) continue;
      result.stage = '/json/version';
      try {
        const response = await getVersion(port);
        if (response.status !== 200) { result.error = response.status; continue; }
        const data = JSON.parse(response.body);
        const url = new URL(data.webSocketDebuggerUrl);
        if (ended || !data.Browser || url.port !== String(port) || url.pathname !== endpoint) {
          result.error = 'mismatch';
          continue;
        }
        delete result.error;
        result.status = 'CDP OK';
        return;
      } catch (e) { result.error = e.code || e.name; }
    }
  } finally {
    if (!ended && child.pid) {
      result.stop = 'probe';
      child.kill();
      await Promise.race([closed, sleep(3000, undefined, { ref: false })]);
      if (!ended) { result.status = 'FAIL'; result.stage = 'stop'; result.pid = child.pid; child.unref(); }
    }
    if (!folder(profile)) result.profile = '-';
  }
}

try { await run(); } catch (e) { result.status = 'FAIL'; result.error = e.code || e.name; }
console.table([result]);
if (result.status === 'FAIL') process.exitCode = 1;
