import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [expected, action, ...extra] = process.argv.slice(2);
if (expected === '--help') {
  console.log('Usage: node scripts/guard.mjs <expected-absolute-session-path> <--check|new-folder-name>');
  console.log('--check verifies CRUNCH_SCRATCH without writing. A name creates a fresh child and prints its path.');
  console.log('Usage: node scripts/guard.mjs <expected-absolute-session-path> --snapshot <existing-folder> <relative-file> ...');
  console.log('Print Name, SHA256 and Lines as TSV. Exit 2 for MISSING files, 1 for unsafe paths or read errors.');
  process.exit(0);
}
const snapshot = action === '--snapshot';
const [folder, ...files] = extra;
const validPart = part => /^[\p{L}\p{N}_@.-]+$/u.test(part) && !part.endsWith('.') &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part);
if (!expected || !action || (snapshot
  ? !folder || !validPart(folder) || !files.length ||
    files.some(file => !file.split('/').every(validPart)) ||
    new Set(files.map(file => file.toLowerCase())).size !== files.length
  : extra.length || (action !== '--check' && !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(action)))) {
  console.error('Invalid arguments. See --help.');
  process.exit(1);
}

// Pass paths as data, never as PowerShell source.
const command = String.raw`
$ErrorActionPreference = 'Stop'
$path = $env:CRUNCH_SCRATCH
$expected = $env:GUARD_EXPECTED
if (!$path -or ![IO.Path]::IsPathFullyQualified($expected) -or $path -cne $expected) {
  throw 'Unexpected scratch path'
}
$root = Get-Item -LiteralPath $path -Force
if ($root -isnot [IO.DirectoryInfo] -or $root.FullName -cne $expected -or
    $root.Name -cne [IO.Path]::GetFileName($expected) -or $root.Parent.Name -cne 'scratch' -or
    $root.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
    $root.Parent.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
  throw 'Invalid scratch directory'
}
if (!$env:GUARD_INPUT) { 'OK'; return }
$inputList = ConvertFrom-Json -InputObject $env:GUARD_INPUT
function Get-CheckedItem($parentPath, $part, $directory) {
  $item = Get-Item -LiteralPath (Join-Path $parentPath $part) -Force
  if ($item.PSIsContainer -ne $directory -or
      $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
    throw 'Invalid input path'
  }
  $item.FullName
}
$base = Get-CheckedItem $root.FullName $inputList.folder $true
foreach ($name in $inputList.files) {
  $parts = $name.Split('/')
  $file = $base
  try {
    for ($i = 0; $i -lt $parts.Length; $i++) {
      $file = Get-CheckedItem $file $parts[$i] ($i -lt $parts.Length - 1)
    }
  } catch [System.Management.Automation.ItemNotFoundException] {
    [string]::Join([char]9, @($name, 'MISSING', '-'))
    continue
  }
  # Hash and count the same bytes, including any final unterminated line.
  $bytes = [IO.File]::ReadAllBytes($file)
  $sha = [Security.Cryptography.SHA256]::Create()
  $reader = [IO.StreamReader]::new([IO.MemoryStream]::new($bytes))
  try {
    $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    $lines = 0
    while ($null -ne $reader.ReadLine()) { $lines++ }
    [string]::Join([char]9, @($name, $hash, [string]$lines))
  } finally {
    $reader.Dispose()
    $sha.Dispose()
  }
}
`;
const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
  env: { ...process.env, GUARD_EXPECTED: expected,
    GUARD_INPUT: snapshot ? JSON.stringify({ folder, files }) : '' },
  encoding: 'utf8',
});
if (result.status !== 0 || !result.stdout?.trim() || (!snapshot && result.stdout.trim() !== 'OK')) {
  console.error('Scratch guard failed. Check PowerShell 7, the session path, links and input files.');
  process.exit(1);
}
if (snapshot) {
  const rows = result.stdout.trimEnd().split(/\r?\n/);
  if (rows.length !== files.length || rows.some((row, i) => !row.startsWith(files[i] + '\t'))) {
    console.error('Incomplete snapshot.');
    process.exit(1);
  }
  console.log(['Name\tSHA256\tLines', ...rows].join('\n'));
  if (rows.some(row => row.endsWith('\tMISSING\t-'))) process.exitCode = 2;
} else if (action === '--check') {
  console.log('OK');
} else {
  const child = join(expected, action);
  try {
    mkdirSync(child);
  } catch {
    console.error('Cannot create a fresh child directory. Check the name and permissions.');
    process.exit(1);
  }
  console.log(child);
}
