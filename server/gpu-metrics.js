// Driver counters for the server machine. No polling loop, device names or process data.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const query = ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];
const system = 'C:\\Windows\\System32';
const windowsTools = [system + '\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'];
const linuxTools = ['/usr/bin/nvidia-smi', '/usr/lib/wsl/lib/nvidia-smi'];
const drm = '/sys/class/drm';
const unsupported = { gpuUnsupported: 1 };
const denied = { gpuDenied: 1 };
const unavailable = {};
const SAMPLE_MS = 7000;
const RETRY_LIMIT_MS = 60000;

function failure(code) {
  // nvidia-smi exit codes 3 and 13 indicate missing support, 4 indicates insufficient permissions.
  if (code === 4 || code === 'EACCES' || code === 'EPERM') return denied;
  if (code === 3 || code === 13 || code === 'ENOENT' || code === 'ENOTSUP') return unsupported;
  return unavailable;
}

function numeric(text) {
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

function device(load, used, total, unit) {
  const gpuPercent = numeric(load);
  if (!(gpuPercent >= 0 && gpuPercent <= 100)) {
    if (/^\[?(?:N\/A|Not Supported)\]?$/i.test(load)) return unsupported;
    if (/^\[?(?:Insufficient Permissions|No Permission)\]?$/i.test(load)) return denied;
    return unavailable;
  }
  const vramUsed = numeric(used) * unit, vramTotal = numeric(total) * unit;
  if (Number.isSafeInteger(vramUsed) && Number.isSafeInteger(vramTotal) && vramTotal > 0 && vramUsed <= vramTotal) {
    return { gpuPercent, vramUsed, vramTotal };
  }
  return { gpuPercent };
}

async function nvidia(windows, files, run) {
  // Fixed system locations only. Never search PATH, the workspace or a user-supplied directory.
  for (const candidate of windows ? windowsTools : linuxTools) {
    let file;
    try {
      file = await files.realpath(candidate);
      if (windows ? file.toLowerCase() !== candidate.toLowerCase() :
        !/^\/usr\/(?:bin|lib(?:64)?)\/(?:[^/]+\/)*nvidia-smi$/.test(file)) continue;
      const stat = await files.stat(file);
      if (!stat.isFile() || (!windows && (stat.uid !== 0 || stat.mode & 0o022))) continue;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      return [failure(error.code)];
    }
    try {
      const { stdout } = await run(file, query, {
        cwd: windows ? system : '/usr/bin', shell: false, windowsHide: true,
        timeout: 1600, maxBuffer: 8192, encoding: 'utf8',
        // NVML also uses ProgramFiles to locate the installed driver on Windows.
        env: windows ? { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', PATH: system }
          : { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      });
      return stdout.trim().split(/\r?\n/).map((line) => {
        const fields = line.split(',').map((part) => part.trim());
        return fields.length === 3 ? device(...fields, 1024 ** 2) : unavailable;
      });
    } catch (error) {
      return [failure(error.code)];
    }
  }
  return [unsupported];
}

async function linuxCards(files) {
  // The amdgpu sysfs ABI reports utilization in percent and VRAM in bytes.
  const cards = (await files.readdir(drm)).filter((name) => /^card\d+$/.test(name));
  return Promise.all(cards.map(async (card) => {
    const read = async (field) => (await files.readFile(path.posix.join(drm, card, 'device', field), 'utf8')).trim();
    try {
      const load = await read('gpu_busy_percent');
      const [used, total] = await Promise.all(['mem_info_vram_used', 'mem_info_vram_total'].map((key) => read(key).catch(() => '')));
      return device(load, used, total, 1);
    } catch (error) {
      return failure(error.code);
    }
  }));
}

// The host sampler shares a single in-flight request. Keep failed probes on a separate
// cooldown so a working card doesn't cause repeated launches for a missing driver.
function cached(read) {
  let next = -Infinity, rows, retry = SAMPLE_MS;
  return async (now) => {
    if (now >= next) {
      try { rows = await read(); }
      catch (error) { rows = [failure(error.code)]; }
      const ok = rows.some((row) => row.gpuPercent != null);
      if (!ok && rows.includes(unavailable)) {
        // A transient error costs just one interval. Repeated errors back off to a minute.
        next = now + retry;
        retry = Math.min(retry * 2, RETRY_LIMIT_MS);
      } else {
        next = now + (ok ? SAMPLE_MS : RETRY_LIMIT_MS);
        retry = SAMPLE_MS;
      }
    }
    return rows;
  };
}

export function createGpuSampler({ platform = process.platform, files = fs, run = runFile } = {}) {
  const probes = [];
  if (platform === 'win32' || platform === 'linux') probes.push(cached(() => nvidia(platform === 'win32', files, run)));
  if (platform === 'linux') probes.push(cached(() => linuxCards(files)));
  return async (now) => {
    const rows = (await Promise.all(probes.map((probe) => probe(now)))).flat();
    const measured = rows.filter((row) => row.gpuPercent != null);
    // Select one complete row. A missing VRAM value must never be filled from another card.
    const best = measured.length ? measured.reduce((a, b) => a.gpuPercent >= b.gpuPercent ? a : b)
      : rows.includes(denied) ? denied : rows.includes(unavailable) ? unavailable : unsupported;
    const result = { gpuPercent: null, vramUsed: null, vramTotal: null, ...best };
    if (measured.length > 1) result.gpuMultiple = 1;
    return result;
  };
}
