// The running MCP servers, shared by every session and RAID worker:
//   - a shared equipment runs once, whoever uses it; a folder equipment runs once per work folder
//     (a RAID's worktrees each get their own)
//   - at most `max` run at once (CRUNCH_MCP_MAX, default 4): to start one more, the one used longest ago that
//     is not busy is stopped; when all are busy, the caller waits for one to finish
//   - a server nobody used for `idleMs` (CRUNCH_MCP_IDLE minutes, default 10) is stopped; it starts again on
//     the next call
import path from 'node:path';
import { envOf } from '../env.js';
import { McpClient, McpHttpClient, fillHeaders } from './mcp.js';

const num = (name, dflt) => {
  const v = Number(envOf(name));
  return Number.isFinite(v) && v > 0 ? v : dflt;
};

export class McpPool {
  constructor({ max = num('MCP_MAX', 4), idleMs = num('MCP_IDLE', 10) * 60 * 1000 } = {}) {
    this.max = Math.max(1, Math.round(max));
    this.idleMs = idleMs;
    this.running = new Map(); // key → { client, equipId, root, starting: Promise|null }
    this.waiters = [];
    this.sweep = setInterval(() => this.stopIdle(), Math.min(30000, Math.max(1000, this.idleMs / 4)));
    this.sweep.unref();
  }

  keyOf(equip, workspace) {
    return equip.mcp.scope === 'folder' ? `${equip.id}@${path.resolve(workspace || '.').toLowerCase()}` : equip.id;
  }

  // → a started client for this equipment (and folder); the caller must release(key) when done
  async acquire(equip, { workspace, env = {}, cwd, signal } = {}) {
    const key = this.keyOf(equip, workspace);
    for (;;) {
      const have = this.running.get(key);
      if (have) {
        if (have.starting) await have.starting;
        const again = this.running.get(key);
        if (again && again.client.alive) {
          again.client.busy++;
          again.client.lastUsed = Date.now();
          return { key, client: again.client };
        }
        continue;
      }
      if (this.running.size >= this.max && !this.evictOne()) {
        await this.wait(signal);
        continue;
      }
      const root = equip.mcp.scope === 'folder' ? path.resolve(workspace || '.') : null;
      const client =
        equip.mcp.transport === 'http'
          ? new McpHttpClient({ url: equip.mcp.url, env, headers: fillHeaders(equip.mcp.headers, env), label: equip.id })
          : new McpClient({ command: equip.mcp.command, args: equip.mcp.args.map((a) => (root ? a.split('${workspace}').join(root) : a)), env, cwd: root || cwd, root, label: equip.id });
      const entry = { client, equipId: equip.id, root, starting: null };
      client.onExit = () => {
        if (this.running.get(key) === entry) this.running.delete(key);
        this.wake();
      };
      entry.starting = client.start().then(
        () => {
          entry.starting = null;
        },
        (err) => {
          entry.starting = null;
          client.stop();
          if (this.running.get(key) === entry) this.running.delete(key);
          this.wake();
          throw err;
        },
      );
      this.running.set(key, entry);
      await entry.starting;
      client.busy++;
      client.lastUsed = Date.now();
      return { key, client };
    }
  }

  release(key) {
    const e = this.running.get(key);
    if (e) {
      e.client.busy = Math.max(0, e.client.busy - 1);
      e.client.lastUsed = Date.now();
    }
    this.wake();
  }

  // stop the least recently used server that nobody is using → true if one was stopped
  evictOne() {
    let pick = null;
    for (const [key, e] of this.running) {
      if (e.starting || e.client.busy) continue;
      if (!pick || e.client.lastUsed < pick[1].client.lastUsed) pick = [key, e];
    }
    if (!pick) return false;
    this.running.delete(pick[0]);
    pick[1].client.stop();
    return true;
  }

  wait(signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(new Error('aborted'));
      const w = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new Error('aborted'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(w);
    });
  }

  wake() {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  stopIdle(now = Date.now()) {
    for (const [key, e] of this.running) {
      if (!e.starting && !e.client.busy && now - e.client.lastUsed > this.idleMs) {
        this.running.delete(key);
        e.client.stop();
      }
    }
    this.wake();
  }

  stopEquip(id) {
    for (const [key, e] of this.running) {
      if (e.equipId === id) {
        this.running.delete(key);
        e.client.stop();
      }
    }
    this.wake();
  }

  stopAll() {
    for (const e of this.running.values()) e.client.stop();
    this.running.clear();
    clearInterval(this.sweep);
    this.wake();
  }

  // what runs now, for GUILD → EQUIPMENTS
  status() {
    return [...this.running.entries()].map(([key, e]) => ({ key, equipId: e.equipId, folder: e.root ? path.basename(e.root) : null, busy: e.client.busy, starting: !!e.starting, lastUsed: e.client.lastUsed }));
  }
}
