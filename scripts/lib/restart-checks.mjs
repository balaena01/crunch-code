// Checks for the server's own restart (server/restart.js). Called from scripts/server-test.js; it starts its own test
// server (scripts/lib/testserver.mjs: fake CLIs, a temporary data folder, CRUNCH_TEST_HOOKS=1, a port of its own),
// because a restart replaces the process. Every process it started — the first server and each one a restart made —
// is stopped by its process id at the end.
//   - now, nothing running: a new server on the same port, with the same environment (an allowed host still gets in);
//     the old process has ended
//   - a new server that cannot load (before the handover): the old one goes on, with the reason and the log's end
//   - a new server that fails after the handover: the old one takes its port back and serves
//   - idle: it waits while a turn runs (and can be taken back); when the turn ends, it restarts
//   - now with a turn waiting at its BOSS: that turn comes back as interrupted, as after any restart
// No real model is called: the mock model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { keeper, startServer, portAnswers } from './testserver.mjs';
import { passFor, passHeaders, changes } from './page-pass.mjs';

const J = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const restartStats = { checks: 0, failed: 0 };

export async function restartChecks({ check, root }) {
  const c = (ok, msg) => {
    restartStats.checks++;
    if (!ok) restartStats.failed++;
    check(ok, msg);
  };
  let PORT = 4390;
  while (PORT < 4480 && (await portAnswers(PORT))) PORT++;
  const keep = keeper({ log: () => {} });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-restart-'));
  keep.dirs.add(world);
  const pids = new Set();
  // a change carries the page pass, as from the page (scripts/lib/page-pass.mjs; the data folder's secret stays across
  // the restart, so the same pass works on the new server)
  const req = async (method, p, body, headers = {}) => {
    const pass = changes(method) ? await passFor(PORT).catch(() => null) : null;
    return new Promise((resolve) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout: 5000, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass), ...headers } }, (res) => {
        let t = '';
        res.on('data', (x) => (t += x));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(t);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json });
        });
      });
      r.on('error', () => resolve({ status: 0, json: null }));
      r.on('timeout', () => r.destroy());
      r.end(data || undefined);
    });
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (fn, ms) => {
    for (let i = 0; i < ms / 250; i++) {
      const v = await fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  };
  // a new boot id on the port → its view (its process is ours to stop at the end)
  const nextBoot = async (bootId, ms = 60000) => {
    const v = await until(async () => {
      const r = await req('GET', '/api/server');
      return r.status === 200 && r.json && r.json.bootId !== bootId ? r.json : null;
    }, ms);
    if (v) {
      pids.add(v.pid);
      keep.track(v.pid, 'server', false);
    }
    return v;
  };
  const failedNow = (ms) =>
    until(async () => {
      const r = await req('GET', '/api/server');
      return r.json && r.json.restart && r.json.restart.phase === 'failed' ? r.json : null;
    }, ms);
  const waiting = (sid) => until(async () => ((await req('GET', `/api/sessions/${sid}`)).json.session.pendings || [])[0], 20000);
  try {
    const server = await startServer({ root, world, port: PORT, keep, env: { CRUNCH_TEST_HOOKS: '1', CRUNCH_ALLOWED_HOSTS: 'box.restart.test', CRUNCH_TEST_HARNESSES: 'off' } });
    pids.add(server.pid);
    const v1 = (await req('GET', '/api/server')).json;
    // now, nothing running
    const r1 = await req('POST', '/api/server/restart', { when: 'now' });
    const v2 = await nextBoot(v1.bootId);
    await sleep(300);
    const host = await req('GET', '/api/config', null, { Host: 'box.restart.test' });
    c(r1.status === 200 && v2 && v2.pid !== v1.pid && v2.port === PORT && !alive(v1.pid) && host.status === 200, `restart now: a new server on the same port with the same environment (an allowed host still gets in), the old process ended (${J({ status: r1.status, pid: v2 && v2.pid, oldAlive: alive(v1.pid), host: host.status })})`);
    if (!v2) return;
    // the new code cannot load
    await req('POST', '/api/server/restart', { when: 'now', test: 'before' });
    const f2 = await failedNow(60000);
    c(f2 && f2.bootId === v2.bootId && /ended before it answered/.test(f2.restart.why) && /could not load/.test(f2.restart.log), `a new server that cannot load: the old one goes on, with the reason and the end of the log (${J(f2 && f2.restart.why)})`);
    const busy = await req('POST', '/api/server/restart', { when: 'soon' });
    c(busy.status === 400, `"when" is idle or now (${busy.status})`);
    await req('DELETE', '/api/server/restart');
    // it fails after the handover
    await req('POST', '/api/server/restart', { when: 'now', test: 'after' });
    const f3 = await failedNow(90000);
    const works = await req('GET', '/api/sessions');
    c(f3 && f3.bootId === v2.bootId && works.status === 200, `a new server that fails after the handover: the old one takes its port back and serves (${J(f3 && f3.restart.why)})`);
    await req('DELETE', '/api/server/restart');
    // idle: it waits while a turn runs (a BOSS keeps it running); taken back; then again until the turn ends
    const s = (await req('POST', '/api/sessions', { workspace: server.ws, modelRef: 'mock/mock-agent', permission: 'ask' })).json;
    await req('POST', `/api/sessions/${s.id}/turn`, { content: 'go [skill-repeat]', display: { text: 'go' } });
    await waiting(s.id);
    await req('POST', '/api/server/restart', { when: 'idle' });
    await sleep(2500);
    const still = (await req('GET', '/api/server')).json;
    const taken = (await req('DELETE', '/api/server/restart')).json;
    c(still.bootId === v2.bootId && still.restart.phase === 'waiting' && still.running.some((x) => x.id === s.id) && taken.cancelled === true && taken.restart === null, `idle: it waits while a turn runs, and can be taken back (${J(still.restart)})`);
    await req('POST', '/api/server/restart', { when: 'idle' });
    for (let i = 0; i < 2; i++) {
      const p = await waiting(s.id);
      if (p) await req('POST', '/api/approval', { id: p.id, decision: 'deny' });
    }
    const v3 = await nextBoot(v2.bootId);
    const after = v3 ? (await req('GET', `/api/sessions/${s.id}`)).json : null;
    c(v3 && after && after.turns.length === 1 && after.turns[0].outcome !== 'interrupted', `idle: when the turn has ended, it restarts; the turn is whole (${J(after && after.turns.map((x) => x.outcome))})`);
    if (!v3) return;
    // now, with a turn at its BOSS: that turn comes back as interrupted
    await req('POST', `/api/sessions/${s.id}/turn`, { content: 'again [skill-repeat]', display: { text: 'again' } });
    await waiting(s.id);
    await req('POST', '/api/server/restart', { when: 'now' });
    const v4 = await nextBoot(v3.bootId);
    await sleep(300);
    const back = v4 ? (await req('GET', `/api/sessions/${s.id}`)).json : null;
    const last = back && back.turns[back.turns.length - 1];
    c(v4 && last && last.outcome === 'interrupted' && back.turns.length === 2 && fs.existsSync(path.join(world, 'data', 'logs', 'server-restart.log')), `now with a running turn: it comes back as interrupted (as after any restart); the new servers' output is in logs/server-restart.log (${J(last && last.outcome)})`);
  } catch (err) {
    c(false, `restart checks threw: ${(err && err.stack) || err}`);
  } finally {
    for (const pid of pids) if (alive(pid)) await keep.stopAndWait(pid);
    await keep.removeDir(world);
    const left = [...pids].filter(alive);
    c(!left.length, `every server the restarts made is stopped (${left.join(', ') || 'none left'})`);
  }
}
