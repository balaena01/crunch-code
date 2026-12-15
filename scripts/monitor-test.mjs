// node scripts/monitor-test.mjs. In-memory machine counters and page stream snapshots only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHostSampler } from '../server/host-metrics.js';
import { createGpuSampler } from '../server/gpu-metrics.js';
import { OutputRate, WINDOW_MS } from '../web/js/output-rate.js';
import { MonitorNotices } from '../web/js/monitor-notices.js';

const core = (user, idle) => ({ times: { user, idle, sys: 0, nice: 0, irq: 0 } });

test('one machine sample across clients, all CPU cores, used RAM and available volume blocks', async () => {
  let now = 0, reads = 0, diskReads = 0, gpuReads = 0;
  let cores = [core(60, 40), core(20, 80)];
  const sample = createHostSampler('fixture', {
    clock: () => now,
    gpu: async () => { gpuReads++; return { gpuPercent: 25 }; },
    system: { cpus: () => { reads++; return cores; }, totalmem: () => 80, freemem: () => 30 },
    statfs: async (dir) => {
      diskReads++;
      return dir === 'fixture' ? { bsize: 512, blocks: 40, bavail: 24, bfree: 28 } : null;
    },
  });
  const snapshots = await Promise.all(Array.from({ length: 8 }, () => sample()));
  const initial = snapshots[0];
  assert.deepEqual(initial, {
    cpuPercent: null, cpuPending: 1, gpuPercent: 25, memoryUsed: 50, memoryTotal: 80, diskFree: 12288, diskTotal: 20480,
  });
  assert(snapshots.every((s) => s === initial));
  now = 2999;
  assert.equal(await sample(), initial);
  assert.equal(reads, 1);
  assert.equal(diskReads, 1);
  assert.equal(gpuReads, 1);
  cores = [core(80, 120), core(70, 130)];
  now = 4000;
  assert.equal((await sample()).cpuPercent, 35);
  assert.equal(reads, 2);
  assert.equal(diskReads, 2);
  now += 4000;
  cores = [core(80, 220), core(70, 230)];
  assert.equal((await sample()).cpuPercent, 0);
  now += 4000;
  cores.pop();
  assert.equal((await sample()).cpuPending, 1);
  now += 20000;
  cores = [core(200, 300)];
  assert.equal((await sample()).cpuPending, 1);
});

test('unavailable values stay distinct from zero and OS error details never reach the client', async () => {
  let now = 0;
  const fail = () => { throw Error('private fixture'); };
  const system = { cpus: fail, totalmem: () => 1, freemem: () => 2 };
  const sample = createHostSampler('fixture', { clock: () => now, system, statfs: fail, gpu: async () => ({}) });
  assert.deepEqual(await sample(), { cpuPercent: null, memoryUsed: null, memoryTotal: null, diskFree: null, diskTotal: null });
  now += 4000;
  system.cpus = () => [core(10, 30)];
  system.totalmem = () => 2;
  const next = await sample();
  assert.equal(next.cpuPending, 1);
  assert.equal(next.memoryUsed, 0);
  assert.equal(next.diskTotal, null);
  now += 4000;
  assert.equal((await sample()).cpuPercent, null);
});

const mib = 1024 ** 2;
const noGpu = { gpuPercent: null, vramUsed: null, vramTotal: null };
const missing = (code) => { throw Object.assign(new Error('private fixture'), { code }); };
const files = {
  realpath: async (name) => name,
  stat: async () => ({ isFile: () => true, uid: 0, mode: 0o755 }),
  readdir: async () => [],
};
const driver = (stdout) => createGpuSampler({ platform: 'win32', files, run: async () => ({ stdout }) });

test('a stalled volume never blocks other counters or queues more reads', { timeout: 3000 }, async () => {
  let release, now = 0, reads = 0;
  const sample = createHostSampler('fixture', {
    clock: () => now,
    system: { cpus: () => [core(now, now)], totalmem: () => 64, freemem: () => 32 },
    gpu: async () => ({ gpuPercent: now / 1000 }),
    statfs: () => ++reads === 1 ? new Promise((resolve) => { release = resolve; }) : { bsize: 2, bavail: 7, blocks: 10 },
  });
  const first = await sample();
  assert.equal(first.diskTotal, null);
  for (now = 4000; now <= 20000; now += 4000) {
    const snapshot = await sample();
    assert.equal(snapshot.diskTotal, null);
    assert.equal(snapshot.cpuPercent, 50);
    assert.equal(snapshot.memoryUsed, 32);
    assert.equal(snapshot.gpuPercent, now / 1000);
  }
  assert.equal(reads, 1);
  release({ bsize: 2, bavail: 4, blocks: 5 });
  await Promise.resolve();
  assert.equal(first.diskFree, null);
  assert.equal((await sample()).diskFree, 14);
  assert.equal(reads, 2);
});

test('fixed NVIDIA query, no shell or inherited path, bounded execution and cached numbers', async () => {
  const calls = [];
  const sample = createGpuSampler({ platform: 'win32', files, run: async (...args) => {
    calls.push(args);
    return { stdout: '0, 0, 8192\r\n', stderr: 'private fixture' };
  } });
  const first = await sample(0);
  assert.deepEqual(first, { gpuPercent: 0, vramUsed: 0, vramTotal: 8192 * mib });
  await sample(4000);
  assert.equal(calls.length, 1);
  const [file, args, options] = calls[0];
  assert.equal(file, 'C:\\Windows\\System32\\nvidia-smi.exe');
  assert.deepEqual(args, ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits']);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.equal(options.cwd, 'C:\\Windows\\System32');
  assert.equal(options.env.PATH, options.cwd);
  assert.deepEqual(Object.keys(options.env).sort(), ['PATH', 'ProgramFiles', 'SystemRoot']);
  assert(options.timeout > 0 && options.timeout < 3000 && options.maxBuffer > 0 && options.maxBuffer <= 16384);
  await sample(8000);
  assert.equal(calls.length, 2);
});

test('the busiest reporting GPU owns both VRAM figures, even for ties or missing memory', async () => {
  assert.deepEqual(await driver('22, 5000, 6000\n74, 1400, 8000\n74, 34, 90\n[N/A], 10, 80')(0),
    { gpuMultiple: 1, gpuPercent: 74, vramUsed: 1400 * mib, vramTotal: 8000 * mib });
  assert.deepEqual(await driver('0, 40, 50\n8, [N/A], 8000')(0), { ...noGpu, gpuMultiple: 1, gpuPercent: 8 });
  assert.deepEqual(await driver('100, 101, 100')(0), { ...noGpu, gpuPercent: 100 });
  assert.deepEqual(await driver('private fixture\n, 10, 20\n101, 10, 20\n-1, 0, 0\n0, 0, 0, 1')(0), noGpu);
  assert.deepEqual(await driver('[Not Supported], 10, 100')(0), { ...noGpu, gpuUnsupported: 1 });
  assert.deepEqual(await driver('[Insufficient Permissions], 10, 100')(0), { ...noGpu, gpuDenied: 1 });
});

test('unsupported and denied queries wait one minute without leaking errors', async () => {
  for (const [code, flags] of [[3, { gpuUnsupported: 1 }], [4, { gpuDenied: 1 }], ['EPERM', { gpuDenied: 1 }]]) {
    let calls = 0;
    const read = createGpuSampler({ platform: 'win32', files, run: async () => ++calls === 1 ? missing(code) : { stdout: '0, 0, 1' } });
    assert.deepEqual(await read(0), { ...noGpu, ...flags });
    assert.deepEqual(await read(59000), { ...noGpu, ...flags });
    assert.equal(calls, 1);
    assert.equal((await read(61000)).gpuPercent, 0);
    assert.equal(calls, 2);
  }
});

test('a timeout after success retries after seven seconds, repeated errors back off and success resets the delay', async () => {
  let calls = 0;
  const read = createGpuSampler({ platform: 'win32', files, run: async () => {
    const code = [0, 'ETIMEDOUT', 0, 255, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 9, 9, 9, 0][calls++];
    return code ? missing(code) : { stdout: '22, 1, 4' };
  } });
  assert.equal((await read(0)).gpuPercent, 22);
  assert.deepEqual(await read(7000), noGpu);
  assert.deepEqual(await read(13999), noGpu);
  assert.equal((await read(14000)).gpuPercent, 22);
  let now = 21000;
  for (const seconds of [7, 14, 28, 56, 60]) {
    assert.deepEqual(await read(now), noGpu);
    const attempts = calls;
    now += seconds * 1000;
    assert.deepEqual(await read(now - 1), noGpu);
    assert.equal(calls, attempts);
  }
  assert.equal((await read(now)).gpuPercent, 22);
  assert.equal(calls, 9);
});

test('no PATH fallback, directory redirects, untrusted Linux executables or launches on other platforms', async () => {
  let launches = 0;
  for (const [platform, override] of [
    ['win32', { realpath: async () => 'D:\\local\\nvidia-smi.exe' }],
    ['win32', { realpath: async () => missing('ENOENT') }],
    ['linux', { realpath: async () => '/home/fixture/nvidia-smi' }],
    ['linux', { stat: async () => ({ isFile: () => true, uid: 1000, mode: 0o755 }) }],
    ['linux', { stat: async () => ({ isFile: () => true, uid: 0, mode: 0o777 }) }],
    ['darwin', {}],
  ]) {
    const read = createGpuSampler({ platform, files: { ...files, ...override }, run: async () => { launches++; } });
    assert.deepEqual(await read(0), { ...noGpu, gpuUnsupported: 1 });
  }
  assert.equal(launches, 0);
});

test('Linux combines reporting drivers without mixing cards and cools down a failing tool', async () => {
  const usage = { gpu_busy_percent: '42\n', mem_info_vram_used: '4096\n', mem_info_vram_total: '8192\n' };
  const names = [];
  const deviceFiles = {
    ...files,
    readdir: async () => ['card0', 'card1', 'card0-HDMI-A-1', 'renderD128'],
    readFile: async (file) => {
      names.push(file);
      if (file.startsWith('/sys/class/drm/card0/device/')) return usage[file.split('/').pop()];
      return missing('ENOENT');
    },
  };
  let launches = 0;
  const read = createGpuSampler({ platform: 'linux', files: deviceFiles, run: async () => {
    if (++launches === 1) return missing(3);
    return { stdout: '67, 5, 13' };
  } });
  assert.deepEqual(await read(0), { gpuPercent: 42, vramUsed: 4096, vramTotal: 8192 });
  assert.equal(names.length, 4);
  usage.gpu_busy_percent = '0';
  assert.equal((await read(8000)).gpuPercent, 0);
  assert.equal(launches, 1);
  assert.deepEqual(await read(61000), { gpuMultiple: 1, gpuPercent: 67, vramUsed: 5 * mib, vramTotal: 13 * mib });
  const restricted = createGpuSampler({ platform: 'linux', files: { ...deviceFiles, realpath: async () => missing('ENOENT'),
    readFile: async () => missing('EACCES') } });
  assert.deepEqual(await restricted(0), { ...noGpu, gpuDenied: 1 });
});

function stream() {
  const rate = new OutputRate();
  const turn = { sessionId: 'a', turnId: 't', tokOut: 0, link: { sub: new AbortController(), atLiveEdge: true }, live: true };
  const page = { focusId: 'a', busy: true, turn };
  let now = 0;
  const sample = (ms = 1000) => rate.sample(page, now += ms);
  return { page, turn, rate, sample };
}

test('warning cursors admit only unseen events from a previously observed turn', () => {
  const book = new MonitorNotices();
  book.select('A');
  assert(!book.advance('A', 'past', 16, false));
  assert(book.advance('A', 'running', 20, true));
  assert(!book.advance('A', 'running', 19, false));
  assert(book.advance('A', 'running', 21, true));
  assert(book.warn('timeout'));
  assert(book.warn('merge'));
  book.current.instructions = 'updated';
  book.select('B');
  assert(!book.advance('A', 'running', 22, true));
  assert.equal(book.current.warnings.length, 0);
  assert(!book.current.instructions);
  book.select('A');
  assert(!book.advance('A', 'running', 21, false));
  assert(book.advance('A', 'running', 22, false));
  assert.deepEqual(book.current.warnings, ['timeout', 'merge']);
  assert.equal(book.current.instructions, 'updated');
  book.current.warnings.shift();
  assert(!book.advance('A', 'running', 22, false));
  assert(!book.advance('A', 'older', 30, false));
  assert(book.advance('A', 'new', 0, true));
  assert(book.warn('timeout'));
  book.select(null);
  assert(!book.warn('unfocused'));
});

test('matching warnings coalesce until dismissed, then only a new sequence can notify again', () => {
  const book = new MonitorNotices();
  const timeout = (id, seq, live) => book.advance(id, 'running', seq, live) && book.warn('timeout');
  book.select('A');
  assert(timeout('A', 1, true));
  assert(!timeout('A', 2, true));
  assert.deepEqual(book.current.warnings, ['timeout']);
  book.current.warnings.shift();
  book.select('B');
  assert(timeout('B', 2, true));
  book.select('A');
  assert(!timeout('A', 1, false));
  assert(!timeout('A', 2, false));
  assert.deepEqual(book.current.warnings, []);
  assert(timeout('A', 3, true));
  assert.equal(book.current.warnings.shift(), 'timeout');
  assert(!timeout('A', 3, true));
  assert(timeout('A', 4, false));
  book.select('B');
  assert.deepEqual(book.current.warnings, ['timeout']);
});

test('warning storage is bounded by session count, item count and text length', () => {
  const book = new MonitorNotices();
  for (let i = 0; i < 20; i++) {
    book.select('session-' + i);
    for (let j = 0; j < 100; j++) book.warn(j + 'x'.repeat(512));
  }
  assert.equal(book.sessions.size, 16);
  assert(!book.sessions.has('session-0'));
  assert.equal(book.current.warnings.length, 8);
  assert(book.current.warnings.every((value) => value.length <= 240));
  assert(book.current.warnings[0].startsWith('92'));
});

test('only live reply growth counts, timed by elapsed seconds, then quiet and idle are zero', () => {
  const { page, turn, sample } = stream();
  assert.equal(sample().state, 'waiting');
  Object.assign(turn, { tokThink: 900, tools: 18, usage: { completion: 1000 }, tokIn: 1000 });
  assert.equal(sample().rate, null);
  turn.tokOut = 33;
  assert.equal(sample(1500).rate, 22);
  assert.equal(sample().state, 'quiet');
  assert.equal(sample().rate, 0);
  turn.tokOut = 65;
  assert.equal(sample().state, 'live');
  page.busy = false;
  page.turn = null;
  assert.equal(sample().state, 'idle');
  assert.equal(sample().rate, 0);
  page.disconnected = true;
  assert.equal(sample().state, 'unavailable');
  assert.equal(sample().rate, null);
});

test('no backlog, reconnect, old turn, stale session, suspended tab or replay spikes', () => {
  const { page, turn, sample, rate } = stream();
  turn.live = false;
  turn.link.atLiveEdge = false;
  turn.tokOut = 3000;
  assert.equal(sample().rate, null);
  turn.live = true;
  turn.tokOut += 1000;
  assert.equal(sample().rate, null);
  turn.link.atLiveEdge = true;
  turn.tokOut += 500;
  assert.equal(sample().rate, null);
  turn.tokOut += 10;
  assert.equal(sample().rate, 10);
  turn.link.cut = true;
  assert.equal(sample().state, 'unavailable');
  turn.link.cut = false;
  page.catchingUp = true;
  turn.tokOut += 10000;
  assert.equal(sample().rate, null);
  page.catchingUp = false;
  assert.equal(sample().rate, null);
  turn.link.sub = new AbortController();
  turn.tokOut += 1500;
  assert.equal(sample().rate, null);
  turn.tokOut += 8;
  assert.equal(sample().rate, 8);
  turn.tokOut += 130;
  assert.equal(sample(15000).rate, null);
  turn.turnId = 'new';
  turn.tokOut += 570;
  assert.equal(sample().rate, null);
  page.focusId = 'b';
  const stale = sample();
  assert.equal(stale.state, 'unavailable');
  assert.equal(stale.points.length, 1);
  turn.sessionId = 'b';
  assert.equal(sample().rate, null);
  turn.tokOut += 4;
  assert.equal(sample().rate, 4);
  rate.reset();
  assert.equal(sample().rate, null);
  turn.link.sub.abort();
  assert.equal(sample().rate, null);
  // finishTurn clears the subscription before clearing busy.
  turn.link.sub = null;
  assert.equal(sample().rate, null);
  page.busy = false;
  assert.equal(sample().state, 'idle');
  page.busy = true;
  page.turn = { tokOut: 1000, live: true };
  assert.equal(sample().state, 'unavailable');
});

test('history is limited in both time and size, including frequent lifecycle changes', () => {
  const { turn, sample } = stream();
  for (let i = 0; i < 300; i++) {
    turn.tokOut++;
    const { points } = sample(i < 100 ? 500 : 1100);
    assert(points.length <= 31);
    assert(points.at(-1).at - points[0].at <= WINDOW_MS);
  }
  assert.equal(sample(2 * WINDOW_MS).points.length, 1);
});
