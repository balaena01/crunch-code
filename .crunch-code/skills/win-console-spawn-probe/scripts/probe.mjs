import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const usage = 'Usage: node <skill>/scripts/probe.mjs --scratch <absolute path> [--stdio ignore|pipe|inherit] [--case label:0,1,0]... [--dry-run] [--help|-h]';
const flags = ['detached', 'windowsHide', 'shell'];
const unknown = { Session: 'unknown', Console: 'unknown', ConsoleVisible: 'unknown', MainWindow: 'unknown' };
const payload = `
const fs = require('node:fs');
fs.writeFileSync('node.pid', String(process.pid));
const deadline = Date.now() + 12000;
const timer = setInterval(() => {
  if (Date.now() >= deadline || fs.existsSync('stop')) clearInterval(timer);
}, 50);
`;
const observer = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ProbeConsole {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")]
    public static extern bool FreeConsole();
    [DllImport("kernel32.dll")]
    public static extern uint GetConsoleProcessList([Out] uint[] pids, uint count);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hwnd);
}
'@
function Measure-Process([int] $targetId) {
    $target = Get-Process -Id $targetId
    $result = @{
        Session = $target.SessionId
        Console = 'unknown'
        ConsoleVisible = 'unknown'
        MainWindow = $target.MainWindowHandle -ne [IntPtr]::Zero
    }
    [void][ProbeConsole]::FreeConsole()
    if ([ProbeConsole]::AttachConsole($targetId)) {
        try {
            $members = [uint32[]]::new(16)
            $count = [ProbeConsole]::GetConsoleProcessList($members, $members.Length)
            if ($count -gt $members.Length) {
                $members = [uint32[]]::new($count)
                $count = [ProbeConsole]::GetConsoleProcessList($members, $members.Length)
            }
            if ($count -gt 0 -and $count -le $members.Length) {
                $result.Console = if ($members -contains [uint32]$env:PROBE_PARENT) { 'shared' } else { 'separate' }
            }
            $window = [ProbeConsole]::GetConsoleWindow()
            $result.ConsoleVisible = $window -ne [IntPtr]::Zero -and [ProbeConsole]::IsWindowVisible($window)
        } finally {
            [void][ProbeConsole]::FreeConsole()
        }
    } else {
        $result.AttachError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($result.AttachError -eq 6) {
            $result.Console = 'none'
            $result.ConsoleVisible = $false
        }
    }
    $result
}
$nodeId = [int](Get-Content -LiteralPath 'node.pid')
$launcherId = [int]$env:PROBE_LAUNCHER
$parent = Get-Process -Id ([int]$env:PROBE_PARENT)
$node = Measure-Process $nodeId
$launcher = if ($launcherId -eq $nodeId) { $node } else { Measure-Process $launcherId }
$json = @{ ParentSession = $parent.SessionId; Node = $node; Launcher = $launcher } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path (Get-Location).Path 'observation.json'), $json)
`;

function parseCase(value) {
  const match = /^([a-z0-9][a-z0-9_-]{0,31}):([01]),([01]),([01])$/i.exec(value);
  if (!match) throw new Error('--case requires label:0,1,0 in detached,windowsHide,shell order.');
  const [, label, ...values] = match;
  return { label, ...Object.fromEntries(flags.map((flag, i) => [flag, values[i] === '1'])) };
}

async function measure(runDir, entry, stdio, systemRoot) {
  const { label, detached, windowsHide, shell } = entry;
  const cwd = path.join(runDir, 'case-' + label);
  const temp = path.join(cwd, 'temp');
  const data = path.join(cwd, 'data');
  mkdirSync(temp, { recursive: true });
  mkdirSync(data);
  writeFileSync(path.join(cwd, 'child.cjs'), payload);
  const system = path.join(systemRoot, 'System32');
  const env = {
    SystemRoot: systemRoot, WINDIR: systemRoot, PATH: system,
    TEMP: temp, TMP: temp, CRUNCH_DATA_DIR: data,
    PROBE_NODE: process.execPath, PROBE_PARENT: String(process.pid),
  };
  const command = shell ? '"%PROBE_NODE%" child.cjs' : process.execPath;
  const options = { cwd, env, stdio, detached, windowsHide, shell: shell ? path.join(system, 'cmd.exe') : false };
  const launcher = spawn(command, shell ? [] : ['child.cjs'], options);
  let finished = false;
  let spawnError;
  const completion = new Promise(resolve => {
    launcher.once('error', error => { spawnError = error.code || 'spawn error'; });
    launcher.once('close', () => { finished = true; resolve(); });
  });

  let nodePid;
  try {
    const pidFile = path.join(cwd, 'node.pid');
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !finished) {
      if (existsSync(pidFile)) {
        nodePid = Number(readFileSync(pidFile, 'utf8'));
        if (Number.isSafeInteger(nodePid) && nodePid > 0) break;
      }
      await delay(40);
    }
    if (!nodePid) throw new Error(spawnError || 'Node PID unavailable');
    const encoded = Buffer.from(observer, 'utf16le').toString('base64');
    const inspection = spawnSync(path.join(system, 'WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { cwd, env: { ...env, PROBE_LAUNCHER: String(launcher.pid) }, windowsHide: true, timeout: 15000, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    if (inspection.error) throw inspection.error;
    if (inspection.status !== 0) {
      const errText = String(inspection.stderr || '').trim().split(/\r?\n/).slice(0, 3).join(' | ');
      throw new Error('PowerShell observer exited with status ' + inspection.status + (errText ? ': ' + errText : ''));
    }
    const observation = JSON.parse(readFileSync(path.join(cwd, 'observation.json'), 'utf8'));
    return { ...entry, nodePid, launcherPid: launcher.pid, ...observation };
  } catch (error) {
    return { ...entry, nodePid, launcherPid: launcher.pid, Node: unknown, Launcher: unknown, error: error.code || error.message };
  } finally {
    writeFileSync(path.join(cwd, 'stop'), '');
    await Promise.race([completion, delay(1000, undefined, { ref: false })]);
    if (!finished) {
      const killTree = (pid) => {
        if (!Number.isSafeInteger(pid) || pid <= 0) return;
        spawnSync(path.join(system, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      };
      killTree(launcher.pid);
      if (nodePid && nodePid !== launcher.pid) killTree(nodePid);
      try { launcher.kill(); } catch {}
      await Promise.race([completion, delay(3000, undefined, { ref: false })]);
    }
  }
}

function findGitRoot(startDir) {
  let cur = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function realOrParent(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  while (!existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const baseReal = existsSync(cur) ? realpathSync(cur) : cur;
  return path.join(baseReal, ...tail);
}

function isInsideDir(base, target) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(realOrParent(base)), norm(realOrParent(target)));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' },
    scratch: { type: 'string' },
    stdio: { type: 'string' },
    case: { type: 'string', multiple: true },
    'dry-run': { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
    console.log('--case order: detached,windowsHide,shell (0 or 1). Omit --case to try all eight combinations.');
    return;
  }
  if (!values.scratch || !path.isAbsolute(values.scratch)) throw new Error(usage);
  const gitRoot = findGitRoot(process.cwd());
  if (gitRoot && isInsideDir(gitRoot, values.scratch)) throw new Error('--scratch must be outside the git repository.');
  const stdio = values.stdio ?? 'ignore';
  if (!['ignore', 'pipe', 'inherit'].includes(stdio)) throw new Error('Invalid --stdio.');
  const config = values.case ?? Array.from({ length: 8 }, (_, i) => {
    const bits = i.toString(2).padStart(3, '0');
    return 'case-' + bits + ':' + [...bits].join(',');
  });
  const cases = config.map(parseCase);
  if (new Set(cases.map(entry => entry.label.toLowerCase())).size !== cases.length) throw new Error('Duplicate case label.');
  if (values['dry-run']) {
    console.table(cases);
    console.log('Dry run: ' + cases.length + ' cases, stdio=' + stdio);
    return;
  }
  if (process.platform !== 'win32') throw new Error('Live measurement requires Windows.');
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error('SystemRoot is required.');
  mkdirSync(values.scratch, { recursive: true });
  const runDir = mkdtempSync(path.join(realpathSync(values.scratch), 'win-console-'));
  const rows = [];
  for (const entry of cases) rows.push(await measure(runDir, entry, stdio, systemRoot));

  console.table(rows.map(row => ({
    Case: row.label, detached: row.detached, windowsHide: row.windowsHide, shell: row.shell,
    Session: row.Node.Session, Console: row.Node.Console, ConsoleVisible: row.Node.ConsoleVisible,
    NodeWindow: row.Node.MainWindow, LauncherWindow: row.Launcher.MainWindow,
    LauncherConsoleVisible: row.Launcher.ConsoleVisible, Error: row.error ?? '',
  })));
  const report = path.join(runDir, 'report.json');
  writeFileSync(report, JSON.stringify({ nodeVersion: process.version, stdio, rows }, null, 2) + '\n');
  console.log('Report: ' + report);
  if (rows.some(row => row.error || row.Node.Console === 'unknown' || row.Launcher.Console === 'unknown')) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
