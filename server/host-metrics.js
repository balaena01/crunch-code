// One on-demand snapshot for all open monitors. No polling loop or session data.
import os from 'node:os';
import fs from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createGpuSampler } from './gpu-metrics.js';

const CACHE_MS = 3000;
const MAX_GAP_MS = 15000;
const DISK_WAIT_MS = 120;

function ticks(cores) {
  if (!cores?.length) return null;
  let total = 0, idle = 0;
  for (const { times } of cores) {
    const { user, nice, sys, irq, idle: rest } = times;
    total += user + nice + sys + irq + rest;
    idle += rest;
  }
  return Number.isFinite(total) && Number.isFinite(idle) ? { total, idle, n: cores.length } : null;
}

function validBytes(part, total) {
  return Number.isFinite(total) && total > 0 && Number.isFinite(part) && part >= 0 && part <= total;
}

export function createHostSampler(dir, { clock = () => performance.now(), system = os, statfs = fs.statfs, gpu = createGpuSampler() } = {}) {
  let prev = null, sampledAt = -Infinity, cached, pending, diskBusy = false;

  async function volume() {
    if (!statfs || diskBusy) return null;
    diskBusy = true;
    // statfs cannot be cancelled. Stop waiting, but keep its slot until the OS actually returns.
    const read = async () => {
      try {
        const { bavail, blocks, bsize } = await statfs(dir);
        const diskFree = bavail * bsize, diskTotal = blocks * bsize;
        if (validBytes(diskFree, diskTotal)) return { diskFree, diskTotal };
      } catch { /* Never send an OS error or path to the page. */ }
      finally { diskBusy = false; }
      return null;
    };
    let timer;
    try {
      return await Promise.race([read(), new Promise((resolve) => { timer = setTimeout(resolve, DISK_WAIT_MS); })]);
    } finally { clearTimeout(timer); }
  }

  async function sample(at) {
    const out = { cpuPercent: null, memoryUsed: null, memoryTotal: null, diskFree: null, diskTotal: null };
    let next = null;
    try {
      next = ticks(system.cpus());
    } catch { /* This host does not expose CPU times. */ }
    if (next) {
      if (!prev || prev.n !== next.n || at - sampledAt > MAX_GAP_MS) {
        out.cpuPending = 1;
      } else {
        const total = next.total - prev.total;
        const idle = next.idle - prev.idle;
        if (total > 0 && idle >= 0 && idle <= total) out.cpuPercent = Math.round(1000 * (total - idle) / total) / 10;
      }
    }
    prev = next;
    sampledAt = at;
    try {
      const total = system.totalmem();
      const free = system.freemem();
      if (validBytes(free, total)) {
        out.memoryUsed = total - free;
        out.memoryTotal = total;
      }
    } catch { /* Keep other measurements available. */ }
    const [disk, graphics] = await Promise.all([volume(), gpu(at)]);
    return { ...out, ...disk, ...graphics };
  }

  return async () => {
    if (pending) return pending;
    const now = clock();
    if (cached && now - sampledAt < CACHE_MS) return cached;
    pending = sample(now);
    try {
      cached = await pending;
      return cached;
    } finally {
      pending = null;
    }
  };
}
