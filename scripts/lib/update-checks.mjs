// Checks for the new-version notice (server/update.js). Called from scripts/server-test.js. It starts its own test
// servers (scripts/lib/testserver.mjs: fake CLIs, a temporary data folder, the mock model) and a fake latest.json on
// this computer (CRUNCH_UPDATE_URL); the real network is never used. Every process it started is stopped by its id.
//   - a newer version: GET /api/update says show, the pages hear { type: 'update' }; the fake was asked for the file
//     with the plain User-Agent and nothing of the user's (no query, no cookie)
//   - "don't tell me about this version": no bar, kept after a restart; a newer version shows again
//   - the same version: no bar
//   - a broken file: no bar, the last good answer is kept, the server goes on
//   - off in OPTIONS → DATA: nothing is read; CRUNCH_UPDATE_CHECK=off: off and locked
//   - a test server (the mock) without CRUNCH_UPDATE_URL reads nothing
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { keeper, startServer, portAnswers } from './testserver.mjs';
import { passFor, passHeaders, changes } from './page-pass.mjs';

const J = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const updateStats = { checks: 0, failed: 0 };

export async function updateChecks({ check, root }) {
  const c = (ok, msg) => {
    updateStats.checks++;
    if (!ok) updateStats.failed++;
    check(ok, msg);
  };
  let PORT = 4480;
  while (PORT < 4560 && (await portAnswers(PORT))) PORT++;
  const keep = keeper({ log: () => {} });
  const worlds = [];
  const world = () => {
    const w = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-update-'));
    keep.dirs.add(w);
    worlds.push(w);
    return w;
  };
  const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  // the fake site: /latest.json is `served` (an object, or a string for a broken file); every request is kept
  let served = null;
  const asked = [];
  const fake = http.createServer((q, res) => {
    asked.push({ url: q.url, headers: q.headers });
    if (q.url !== '/latest.json') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(typeof served === 'string' ? served : J(served));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const URL_ = `http://127.0.0.1:${fake.address().port}/latest.json`;
  const latest = (version) => ({ version, date: '2030-01-02', notes: { ja: ['一行目', '二行目'], en: ['line one', 'line two'] }, url: 'https://crunchcode.app/changelog' });
  // a POST always carries JSON (the server refuses one without: server/index.js guard); a change carries the page pass,
  // as from the page (scripts/lib/page-pass.mjs)
  const req = async (method, p, body = method === 'POST' ? {} : undefined) => {
    const pass = changes(method) ? await passFor(PORT).catch(() => null) : null;
    return new Promise((resolve) => {
      const data = body ? Buffer.from(J(body)) : null;
      const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout: 15000, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass) } }, (res) => {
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
  const until = async (fn, ms) => {
    for (let i = 0; i < ms / 100; i++) {
      const v = await fn();
      if (v) return v;
      await sleep(100);
    }
    return null;
  };
  // the page's event feed: the 'update' events it hears
  const heard = [];
  const listen = () => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        let at;
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, at);
          buf = buf.slice(at + 2);
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5));
            if (ev.type === 'update') heard.push(ev.update);
          } catch {
            /* not ours */
          }
        }
      });
    });
    r.on('error', () => {});
    return r;
  };
  let server = null;
  const start = async (w, env) => {
    server = await startServer({ root, world: w, port: PORT, keep, env: { CRUNCH_TEST_HOOKS: '1', CRUNCH_TEST_HARNESSES: 'off', ...env } });
  };
  const stop = async () => {
    if (server) await keep.stopAndWait(server.pid);
    server = null;
  };
  try {
    // ── a newer version, read 0.5 s after the start ──
    served = latest('9999.0.0');
    const w1 = world();
    await start(w1, { CRUNCH_UPDATE_URL: URL_, CRUNCH_TEST_UPDATE_FIRST: '500' });
    const feed = listen();
    const v1 = await until(async () => {
      const r = await req('GET', '/api/update');
      return r.json && r.json.latest ? r.json : null;
    }, 15000);
    c(v1 && v1.show === true && v1.newer === true && v1.current === current && v1.latest.version === '9999.0.0' && v1.latest.notes.ja.length === 2 && v1.latest.url === 'https://crunchcode.app/changelog' && v1.on === true && !v1.locked, `a newer version: the bar shows (${J(v1)})`);
    const first = asked[0];
    c(asked.length >= 1 && first.url === '/latest.json' && first.headers['user-agent'] === 'crunch-code' && !first.headers.cookie && !Object.keys(first.headers).some((h) => /^x-/i.test(h)), `the file is asked for with the plain User-Agent, no query, no cookie (${J(first && { url: first.url, headers: first.headers })})`);
    // the pages hear a check
    const before = heard.length;
    await req('POST', '/api/update/check');
    await until(() => heard.length > before, 3000);
    c(heard.length > before && heard[heard.length - 1].show === true, `every page hears the check ({ type: 'update' }: ${heard.length - before} event(s))`);
    // "don't tell me about this version": hidden, and still hidden after a restart
    const sk = await req('PUT', '/api/update', { skip: '9999.0.0' });
    c(sk.status === 200 && sk.json.show === false && sk.json.skipped === '9999.0.0' && sk.json.newer === true, `"don't tell me about this version" hides the bar (${J(sk.json)})`);
    feed.destroy();
    await stop();
    await start(w1, { CRUNCH_UPDATE_URL: URL_ });
    const v2 = (await req('GET', '/api/update')).json;
    c(v2 && v2.show === false && v2.skipped === '9999.0.0' && v2.latest && v2.latest.version === '9999.0.0', `after a restart the version stays hidden, and what was read is kept (${J(v2)})`);
    // a newer one shows again
    served = latest('9999.1.0');
    const v3 = (await req('POST', '/api/update/check')).json;
    c(v3 && v3.show === true && v3.latest.version === '9999.1.0', `a newer version than the hidden one shows again (${J(v3 && v3.latest)})`);
    // the same version as package.json: no bar
    served = latest(current);
    const v4 = (await req('POST', '/api/update/check')).json;
    c(v4 && v4.show === false && v4.newer === false && v4.latest.version === current, `the same version: no bar (${J(v4 && { show: v4.show, newer: v4.newer })})`);
    // a broken file: no bar, the last good answer kept, the server goes on
    served = '{ not json';
    const v5 = (await req('POST', '/api/update/check')).json;
    const alive = (await req('GET', '/api/server')).status === 200;
    c(v5 && v5.failed && v5.failed.why && v5.latest && v5.latest.version === current && v5.show === false && alive, `a broken file: no bar, the last good answer kept, the server goes on (${J(v5 && v5.failed)})`);
    // off in OPTIONS → DATA: nothing is read, no bar; on again
    served = latest('9999.2.0');
    const off = await req('PUT', '/api/update', { on: false });
    const n0 = asked.length;
    const v6 = (await req('POST', '/api/update/check')).json;
    c(off.status === 200 && off.json.on === false && v6 && v6.show === false && asked.length === n0, `off: nothing is read and no bar (${asked.length - n0} request(s))`);
    const on = await req('PUT', '/api/update', { on: true });
    c(on.status === 200 && on.json.on === true, 'on again');
    await stop();
    // ── CRUNCH_UPDATE_CHECK=off: off and locked, nothing read ──
    const n1 = asked.length;
    await start(world(), { CRUNCH_UPDATE_URL: URL_, CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_UPDATE_FIRST: '300' });
    await sleep(1200);
    const v7 = (await req('GET', '/api/update')).json;
    const put = await req('PUT', '/api/update', { on: true });
    await req('POST', '/api/update/check');
    c(v7 && v7.on === false && v7.locked === 'CRUNCH_UPDATE_CHECK' && put.status === 400 && asked.length === n1, `CRUNCH_UPDATE_CHECK=off: off, locked, nothing read (${put.status}, ${asked.length - n1} request(s))`);
    await stop();
    // ── a test server without CRUNCH_UPDATE_URL: reads nothing (not even crunchcode.app) ──
    await start(world(), { CRUNCH_TEST_UPDATE_FIRST: '300' });
    await sleep(1200);
    const v8 = (await req('POST', '/api/update/check')).json;
    c(v8 && v8.on === true && !v8.checkedAt && !v8.failed && !v8.latest, `a test server (the mock) without CRUNCH_UPDATE_URL reads nothing (${J(v8 && { checkedAt: v8.checkedAt, failed: v8.failed })})`);
  } catch (err) {
    c(false, `update checks threw: ${(err && err.stack) || err}`);
  } finally {
    await stop();
    fake.close();
    for (const w of worlds) await keep.removeDir(w);
  }
}
