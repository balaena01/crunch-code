import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('usage: node compare.mjs [--diff]  (repository root, CRUNCH_SCRATCH required)\nCompare HEAD and working tree. Exit 1 for lost protection or failed controls, 2 for setup errors.');
  process.exit(0);
}

function compare(head, work) {
  const changed = [];
  const risks = [];
  let lost = 0, failed = 0;
  console.log('case (configured/target/file/action) | HEAD -> WORK');
  for (const [i, a] of head.entries()) {
    const b = work[i];
    if (a.id !== b.id) throw Error('cases');
    const line = a.id + ' | ' + a.reason + ' -> ' + b.reason;
    if (!args.includes('--diff')) console.log(line);
    if (a.reason !== b.reason) changed.push(line);
    if (a.reason !== 'pass' && b.reason === 'pass') lost++;
    if (b.expected !== (b.reason !== 'pass')) {
      failed++;
      console.log('WRONG ' + line);
    }
    risks.push(a.id + ' | ' + a.risk + ' -> ' + b.risk);
    if (a.risk === 'high' && b.risk !== 'high') failed++;
  }
  console.log('CHANGES ' + changed.length);
  for (const line of changed) console.log(line);
  console.log('RISK (separate) HEAD -> WORK');
  for (const line of risks) console.log(line);
  console.log('CASES ' + head.length + ' LOST ' + lost + ' FAILED ' + failed);
  if (lost || failed) process.exitCode = 1;
}

async function evaluate(repo, { base, roots, alias, config }) {
  const load = file => import(pathToFileURL(path.join(repo, 'server', file)).href);
  const { keyHit, skillsHit } = await load('approvals.js');
  const { describeForApproval } = await load('tools.js');
  const { DATA_DIR } = await load('settings.js');
  if (DATA_DIR !== process.env.CRUNCH_DATA_DIR) throw Error('data');
  const rows = [];
  const win = process.platform === 'win32';
  for (const [name, root] of Object.entries(roots)) {
    const inside = name === config || (alias && name !== 'outside');
    for (const [file, rel] of Object.entries({
      normal: 'config.json', short: 'SAMPLE~1.JSO', plain: 'sample.txt', skill: 'skills/demo/note.txt'
    })) {
      for (const [action, verb] of [['read', 'Get-Content'], ['write', 'Set-Content']]) {
        const command = verb + ' "' + path.join(root, rel) + '"' + (action === 'write' ? ' x' : '');
        const { op, risk } = await describeForApproval('run_command', { command }, base, { dialect: 'pwsh' });
        const hit = keyHit(op) || skillsHit(op);
        const reason = hit ? hit.id + (hit.unplaced ? '/unplaced' : '/path') : 'pass';
        const expected = inside && (file === 'normal' || (file === 'short' && win) || (file === 'skill' && action === 'write'));
        rows.push({ id: [config, name, file, action].join('/'), reason, risk, expected });
      }
    }
  }
  return rows;
}

async function run(base) {
  const head = path.join(base, 'head');
  fs.mkdirSync(head);
  const tar = path.join(base, 'head.tar');
  const opts = { stdio: 'pipe', windowsHide: true, encoding: 'utf8' };
  execFileSync('git', ['archive', '-o', tar, 'HEAD', 'server', 'package.json', 'web/js'], opts);
  execFileSync('tar', ['-xf', tar], { ...opts, cwd: head });
  const normal = path.join(base, 'SampleDirectory');
  fs.mkdirSync(normal);
  let short = path.join(base, 'SAMPLE~1');
  if (process.platform === 'win32') {
    const result = execFileSync('cmd.exe', ['/d', '/c', 'for %I in (SampleDirectory) do @echo %~sI'], { ...opts, cwd: base });
    const leaf = path.basename(result.trim());
    if (/^SAMPLE~\d+$/i.test(leaf)) short = path.join(base, leaf);
  }
  const alias = fs.existsSync(short) && fs.realpathSync.native(short) === fs.realpathSync.native(normal);
  console.log('8.3 root: ' + (alias ? 'verified' : 'unavailable, distinct spelling control only'));
  const home = path.join(base, 'home');
  const before = [], after = [];
  const roots = { normal, short, outside: path.join(base, 'Other') };
  // Each data root needs a fresh module graph (settings are cached).
  for (const config of ['normal', 'short']) {
    const [oldRows, newRows] = await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { base, head, roots, config, alias },
        env: { ...process.env, HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: roots[config] }
      });
      let rows;
      worker.once('message', value => { rows = value; });
      worker.once('error', reject);
      worker.once('exit', code => code || !rows ? reject(Error('worker')) : resolve(rows));
    });
    before.push(...oldRows);
    after.push(...newRows);
  }
  compare(before, after);
}

async function main() {
  if (args.some(a => a !== '--diff')) throw Error('usage');
  const scratch = fs.realpathSync(process.env.CRUNCH_SCRATCH);
  const rel = path.relative(fs.realpathSync('.'), scratch);
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) throw Error('scratch');
  const temp = fs.mkdtempSync(path.join(scratch, 'compare-'));
  try {
    await run(temp);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (isMainThread) {
  await main().catch(err => {
    console.error('Compare failed. Check repository root, scratch and dependencies.', err.code || err.name);
    process.exitCode = 2;
  });
} else {
  parentPort.postMessage([await evaluate(workerData.head, workerData), await evaluate(process.cwd(), workerData)]);
}
