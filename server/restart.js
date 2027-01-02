// Crunch Code restarts its own server (OPTIONS → DATA, GameMaster's tool server_restart; docs/guide/start.md).
//   - when: 'idle' (after every turn that runs now has ended) or 'now'; after: a session whose turn must end first
//     (GameMaster's own, when it asked). While it waits, every page shows it and can take it back
//   - the old server (this process) starts the new one, detached (no window on Windows), with the same node, the same
//     arguments (but --open), the same folder and the same environment; the new one's output goes to
//     DATA_DIR/logs/server-restart.log
//   - the new one loads every module first (index.js: takeOver, right after its imports). A file that cannot load
//     ends it there: the old server goes on and says why (the end of that log)
//   - loaded, it asks the old one to hand over (POST /api/server/handover with the token only it was given). The old
//     one saves everything, stops writing, stops its running turns (they come back as interrupted, as after any
//     restart: their partial turn is what was saved), frees its port and waits. When the new server answers on the
//     port, the old one exits (0). When the new one ends first, or does not answer in time, the old one takes
//     its port again, writes what it holds, and says the restart failed: there is never no server at all
// The pages follow it: server.restart events (/api/events), then GET /api/server until its bootId changes.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA_DIR } from './settings.js';
import { envOf } from './env.js';

export const BOOT_ID = crypto.randomBytes(6).toString('hex');
export const BOOTED_AT = Date.now();
// after a handover the old server ends with 0 (npm start shows no error); a parent with a channel to it
// (scripts/tailnet.mjs) first gets { type: 'restarted', pid } and keeps tailscale serve
const START_MS = 90000; // the new server must ask for the handover within this…
const ANSWER_MS = 60000; // …and answer on the port within this after it
export const LOG_FILE = path.join(DATA_DIR, 'logs', 'server-restart.log');

// this process was started by a restart: how to reach the server it replaces ({ port, host, token, from }). Read once
// and taken out of the environment, so the processes it starts never see it
const HANDOVER = (() => {
  try {
    return process.env.CRUNCH_HANDOVER ? JSON.parse(process.env.CRUNCH_HANDOVER) : null;
  } catch {
    return null;
  }
})();
delete process.env.CRUNCH_HANDOVER;
// tests (CRUNCH_TEST_HOOKS=1): the new server fails 'before' the handover (as a file that cannot load) or 'after' it
const TEST_FAIL = process.env.CRUNCH_TEST_HOOKS === '1' ? process.env.CRUNCH_TEST_BOOT_FAIL || '' : '';
delete process.env.CRUNCH_TEST_BOOT_FAIL;
export const fromRestart = !!HANDOVER;

const loopback = (host) => (!host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host);
export function call(method, { host, port, path: p, body = null, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: loopback(host), port, path: p, method, timeout, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
      res.on('error', (err) => finish(reject, err));
      let text = '';
      res.on('data', (c) => {
        if (!settled) text += c;
      });
      res.on('end', () => {
        if (settled) return;
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        finish(resolve, { status: res.statusCode, json });
      });
    });
    req.on('error', (err) => finish(reject, err));
    req.on('timeout', () => {
      const err = new Error('timeout');
      finish(reject, err);
      req.destroy(err);
    });
    req.end(data || undefined);
  });
}

// the new server, after its modules have loaded: the old one hands over its port. A test can fail it before or after
export async function takeOver() {
  if (!HANDOVER) return;
  if (TEST_FAIL === 'before') throw new Error('test: the new code could not load');
  try {
    const r = await call('POST', { host: HANDOVER.host, port: HANDOVER.port, path: '/api/server/handover', body: { token: HANDOVER.token, pid: process.pid, bootId: BOOT_ID }, timeout: 60000 });
    if (r.status !== 200) console.warn(`  ! restart: the old server said ${r.status} to the handover; going on`);
  } catch (err) {
    console.warn(`  ! restart: the old server did not answer the handover (${err.message}); going on`);
  }
  if (TEST_FAIL === 'after') throw new Error('test: the new code failed after the handover');
}

// the new server's listen: the old one may hold the port a moment longer → try again (true: it will)
let tries = 0;
export function listenAgain(server, port, host) {
  if (!HANDOVER || tries++ > 80) return false;
  setTimeout(() => server.listen(port, host), 250);
  return true;
}

// the last lines of the restart log (what the new server printed before it ended)
function tail(file, n = 12) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.split('\n').filter(Boolean).slice(-n).join('\n').slice(-2000);
  } catch {
    return '';
  }
}

export class Restarter {
  // server: the http server; port, host: where it listens; store: SessionStore; saveAll(): everything else the
  // server keeps (the battle, the progress, the MCP servers' end); tell(ev): to every page;
  // releaseLock / acquireLock: data-folder single-instance lock hooks across handover and rollback
  constructor({ server, port, host, store, saveAll = () => {}, tell = () => {}, releaseLock = () => {}, acquireLock = () => true }) {
    Object.assign(this, { server, port, host, store, saveAll, tell, releaseLock, acquireLock });
    this.state = null; // { phase: waiting | starting | handing | waitNew | failed, when, by, after, since, why?, log? }
    this.sockets = new Set();
    server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
  }

  running() {
    const out = [...this.store.runs.keys()]
      .map((id) => this.store.sessions.get(id))
      .filter(Boolean)
      .map((s) => ({ id: s.id, seq: s.seq, title: s.title, kind: s.kind || null }));
    const wfRunner = this.store && this.store.workflows;
    if (!wfRunner || !wfRunner.active) return out;
    const seen = new Set(out.map((x) => x.id));
    for (const { run } of wfRunner.active.values()) {
      if (!run || run.status !== 'running') continue; // waiting_gate and waiting are safe to restart over
      const s = run.sessionId && this.store.sessions ? this.store.sessions.get(run.sessionId) : null;
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        out.push({ id: s.id, seq: s.seq, title: `${s.title} (${run.workflowTitle || run.workflowId})`, kind: 'workflow', runId: run.id });
      } else if (!s && !seen.has(run.id)) {
        seen.add(run.id);
        out.push({ id: run.id, seq: null, title: run.workflowTitle || run.workflowId, kind: 'workflow', runId: run.id });
      }
    }
    return out;
  }

  // GET /api/server
  view() {
    const st = this.state;
    return {
      bootId: BOOT_ID,
      pid: process.pid,
      startedAt: BOOTED_AT,
      port: this.port,
      running: this.running(),
      // why: in English (logs, tests); whyKey + detail: the page words it (ended · noAsk · noAnswer · spawn)
      restart: st ? { phase: st.phase, when: st.when, by: st.by, since: st.since, ...(st.after ? { after: st.after } : {}), ...(st.why ? { why: st.why, whyKey: st.whyKey || '', detail: st.detail || '', log: st.log || '' } : {}) } : null,
    };
  }

  announce() {
    this.tell({ type: 'server.restart', restart: this.view() });
  }

  busy() {
    return !!this.state && ['starting', 'handing', 'waitNew'].includes(this.state.phase);
  }

  // POST /api/server/restart { when } (and GameMaster's tool, with after: its own session). → view
  request({ when = 'idle', by = 'user', after = null, test = '' } = {}) {
    if (this.busy()) throw Object.assign(new Error('a restart runs already'), { status: 409, key: 'err.restart.busy' });
    if (!['idle', 'now'].includes(when)) throw Object.assign(new Error('when: idle or now'), { status: 400, key: 'err.restart.when' });
    this.state = { phase: 'waiting', when, by: by === 'gm' ? 'gm' : 'user', after: after || null, since: Date.now(), test: process.env.CRUNCH_TEST_HOOKS === '1' && ['before', 'after'].includes(test) ? test : '' };
    this.announce();
    this.tick();
    return this.view();
  }

  // DELETE /api/server/restart: a restart still waiting is taken back. → whether there was one
  cancel() {
    if (!this.state || (this.state.phase !== 'waiting' && this.state.phase !== 'failed')) return false;
    clearTimeout(this.timer);
    this.state = null;
    this.announce();
    return true;
  }

  // waiting: the session it must wait for, then (idle) every running turn and active running workflow
  tick() {
    clearTimeout(this.timer);
    const st = this.state;
    if (!st || st.phase !== 'waiting') return;
    const activeNow = this.running();
    const blocked = (st.after && this.store.runs.has(st.after)) || (st.when === 'idle' && activeNow.length > 0);
    if (blocked) {
      const n = activeNow.length;
      if (st.count !== n) {
        st.count = n;
        this.announce();
      }
      this.timer = setTimeout(() => this.tick(), 1000);
      return;
    }
    this.launch();
  }

  launch() {
    const st = this.state;
    st.phase = 'starting';
    st.token = crypto.randomBytes(16).toString('hex');
    let out = 'ignore';
    try {
      fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
      fs.appendFileSync(LOG_FILE, `\n── ${new Date().toISOString()} restart from pid ${process.pid} (${st.when}, by ${st.by})\n`, { mode: 0o600 });
      out = fs.openSync(LOG_FILE, 'a', 0o600);
    } catch (err) {
      console.warn(`  ! restart: no log file (${err.message})`);
    }
    const args = [...process.execArgv, ...process.argv.slice(1).filter((a) => a !== '--open')];
    const env = { ...process.env, CRUNCH_HANDOVER: JSON.stringify({ port: this.port, host: this.host, token: st.token, from: process.pid }), ...(st.test ? { CRUNCH_TEST_BOOT_FAIL: st.test } : {}) };
    let child;
    try {
      child = spawn(process.execPath, args, { cwd: process.cwd(), env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    } catch (err) {
      return this.fail(`could not start the new server: ${err.message}`, 'spawn', err.message);
    } finally {
      if (typeof out === 'number') fs.closeSync(out);
    }
    this.child = child;
    child.unref();
    child.on('error', (err) => this.fail(`could not start the new server: ${err.message}`, 'spawn', err.message));
    child.on('exit', (code, signal) => {
      const how = `exit ${code == null ? signal : code}`;
      if (this.state && ['starting', 'handing', 'waitNew'].includes(this.state.phase) && this.child === child) this.fail(`the new server ended before it answered (${how})`, 'ended', how);
    });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail('the new server did not ask for the port in time', 'noAsk'), START_MS);
    console.log(`  ⟳ restart: started the new server (pid ${child.pid}); waiting for it to load`);
    this.announce();
  }

  // POST /api/server/handover from the new server: everything saved, its turns stopped, then (after the answer is
  // sent: release) the port freed. → true when the token is the one it was given
  handover(body = {}) {
    const st = this.state;
    if (!st || st.phase !== 'starting' || !st.token || typeof body?.token !== 'string') return false;
    const expected = Buffer.from(st.token);
    const supplied = Buffer.from(body.token);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return false;
    clearTimeout(this.timer);
    st.phase = 'handing';
    this.announce(); // the pages show "restarting" (their feed drops in a moment)
    try {
      this.store.flushAll();
      this.saveAll();
    } catch (err) {
      console.warn(`  ! restart: saving: ${err.message}`);
    }
    // from now on this process writes no session: what is on disk is what the new server loads (a running turn as
    // its partial turn: it comes back as interrupted). Its turns stop (their harnesses end with them)
    this.store.freeze();
    // (the reason tells a Swarm this is no STOP: it keeps its branch, SAVE POINT and record for the new server)
    for (const id of [...this.store.runs.keys()]) this.store.abort(id, 'restart');
    try {
      this.releaseLock();
    } catch {
      /* new server will retry lock acquisition */
    }
    return true;
  }

  // after the handover's answer: free the port, then wait for the new server on it
  release() {
    const st = this.state;
    if (!st || st.phase !== 'handing') return;
    st.phase = 'waitNew';
    this.server.close();
    for (const s of this.sockets) s.destroy();
    const until = Date.now() + ANSWER_MS;
    const look = async () => {
      if (!this.state || this.state.phase !== 'waitNew') return;
      let r = null;
      try {
        r = await call('GET', { host: this.host, port: this.port, path: '/api/server', timeout: 1500 });
      } catch {
        r = null;
      }
      if (r && r.status === 200 && r.json && r.json.bootId && r.json.bootId !== BOOT_ID) {
        console.log(`  ⟳ restart: the new server answers (pid ${r.json.pid}, output in ${LOG_FILE}); this one ends`);
        const finish = () => {
          if (typeof process.send === 'function' && process.connected) process.send({ type: 'restarted', pid: r.json.pid }, () => process.exit(0));
          else process.exit(0);
        };
        if (envOf('SUPERVISOR') === 'desktop') {
          const line = `${JSON.stringify({ crunch: 'supervisor', type: 'restarted', pid: r.json.pid, bootId: r.json.bootId })}\n`;
          process.stdout.write(line, finish);
        } else finish();
        return;
      }
      if (Date.now() > until) return this.fail('the new server did not answer on the port in time', 'noAnswer');
      this.lookT = setTimeout(look, 300);
    };
    this.lookT = setTimeout(look, 300);
  }

  // the restart failed: the new server is stopped (it is ours), this one keeps or takes back its port, writes what it
  // holds, and every page hears why
  fail(why, whyKey = '', detail = '') {
    const st = this.state;
    if (!st || st.phase === 'failed') return;
    clearTimeout(this.timer);
    clearTimeout(this.lookT);
    const was = st.phase;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(child.pid);
      } catch {
        /* it ended */
      }
    }
    Object.assign(st, { phase: 'failed', why: String(why).slice(0, 300), whyKey, detail: String(detail || '').slice(0, 200), log: tail(LOG_FILE), token: null });
    console.warn(`  ✗ restart failed: ${st.why}`);
    if (was === 'handing' || was === 'waitNew') {
      try {
        this.acquireLock();
      } catch {
        /* best effort: port takeover proceeds */
      }
      this.store.thaw();
      try {
        this.store.flushAll();
      } catch {
        /* the next save tries again */
      }
      if (!this.server.listening) {
        // the port again (index.js: a busy port is tried again while relisting, never the end of this process)
        this.relisting = true;
        this.server.once('listening', () => {
          this.relisting = false;
          console.log(`  ⟳ restart: this server serves again on port ${this.port}`);
          this.announce();
        });
        this.server.listen(this.port, this.host);
        return;
      }
    }
    this.announce();
  }

  // index.js: the port is still busy while this server takes it back after a failed restart → try again (true)
  retryListen() {
    if (!this.relisting) return false;
    setTimeout(() => this.server.listen(this.port, this.host), 500);
    return true;
  }
}
