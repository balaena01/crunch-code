import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [binary, limit = '5000'] = process.argv.slice(2);
if (binary === '--help') {
  console.log('Usage: node scripts/watch.mjs [crunch-sh-path] [deadline-ms]\nRequires CRUNCH_SCRATCH. Defaults to shell/target/debug/crunch-sh and 5000 ms.');
  process.exit(0);
}

const rows = {};
const fields = ['watched_roots', 'file_count', 'file_hits', 'file_misses',
  'invalidations', 'literal_skips', 'literal_index_bytes'];
const check = (ok, reason) => { if (!ok) throw new Error(reason); };

async function probe() {
  const scratch = process.env.CRUNCH_SCRATCH;
  const ms = Number(limit);
  check(scratch && isAbsolute(scratch), 'Set an absolute CRUNCH_SCRATCH');
  check(Number.isInteger(ms) && ms > 0 && ms <= 120000, 'Expected 1..120000 ms');
  const exe = resolve(binary || 'shell/target/debug/crunch-sh' + (process.platform === 'win32' ? '.exe' : ''));
  const base = mkdtempSync(join(scratch, 'watch-'));
  const [cwd, data, home, tmp] = ['ws', 'data', 'home', 'tmp'].map(name => {
    const dir = join(base, name);
    mkdirSync(dir);
    return dir;
  });
  const file = join(cwd, 'file');
  const content = 'abc\n'.repeat(4096);
  writeFileSync(file, content);
  const { SystemRoot, PATH } = process.env;
  const child = spawn(exe, ['serve'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: { SystemRoot, PATH, CRUNCH_DATA_DIR: data, CRUNCH_SCRATCH: tmp,
      HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp }
  });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  child.on('error', () => lines.close());
  child.stdin.on('error', () => lines.close());
  let id = 0;
  async function call(method, params = {}, timeout = 10000) {
    child.stdin.write(JSON.stringify({ id: ++id, method, params }) + '\n');
    let timer;
    try {
      const expiry = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(method + ' response timeout')), Math.ceil(timeout));
      });
      const { value, done } = await Promise.race([replies.next(), expiry]);
      check(!done, 'Check executable and serve support');
      const reply = JSON.parse(value);
      check(reply.id === id && reply.result, method + ' failed');
      return reply.result;
    } finally { clearTimeout(timer); }
  }
  async function stats(timeout) {
    const result = await call('cache_stats', {}, timeout);
    return Object.fromEntries(fields.map(key => {
      check(Number.isSafeInteger(result[key]), 'Missing counter ' + key + ' (check crunch-sh version)');
      return [key, result[key]];
    }));
  }
  async function search(stage, match) {
    const r = await call('run', { cwd, cmd: 'rg --literal-index -F 日本 file' });
    const s = rows[stage] = await stats();
    check(match ? r.exit_code === 0 && r.stdout.includes('日本語') : r.exit_code === 1,
      stage + ' search mismatch');
    return s;
  }
  try {
    console.log(process.platform, process.arch, 'deadline_ms=' + ms);
    const cold = await search('cold', false);
    check(cold.watched_roots && cold.file_count && cold.file_misses, 'No watched cache');
    const warm = await search('warm', false);
    check(warm.literal_skips === cold.literal_skips + 1 && warm.literal_index_bytes === 512,
      'Initial index mismatch');

    writeFileSync(file, content + '日本語\n');
    const start = performance.now();
    const end = start + ms;
    let polls = 0;
    for (let remaining; (remaining = end - performance.now()) > 0;) {
      const s = rows.poll = await stats(remaining);
      polls++;
      const now = performance.now();
      if (now > end || s.invalidations <= warm.invalidations) continue;
      console.log('observed_ms=' + (now - start).toFixed(2), 'polls=' + polls);
      check(s.file_count === 0 && s.literal_index_bytes === 0, 'Stale cache after event');
      const reload = await search('reload', true);
      const hit = await search('recheck', true);
      check(reload.file_misses > warm.file_misses && hit.file_hits > reload.file_hits &&
        hit.literal_skips === warm.literal_skips && hit.literal_index_bytes === 512,
        'Rebuilt index mismatch');
      console.log('PASS');
      return;
    }
    throw new Error('No invalidation by deadline');
  } finally {
    lines.close();
    child.stdin.end();
    if (child.pid && child.exitCode === null) child.kill();
  }
}

try { await probe(); }
catch (err) {
  console.error('FAIL', err.code || (err instanceof SyntaxError ? 'Invalid serve response' : err.message));
  process.exitCode = 1;
} finally { if (Object.keys(rows).length) console.table(rows); }
