// Talking to the harness server: JSON calls and SSE streams (read with fetch, so a finished
// stream simply ends instead of auto-reconnecting like EventSource would).
// Every request says which UI language to answer in (error messages come back translated).

import { lang } from './i18n.js';

// ── the page pass (server/pass.js) ──
// Every change through the API (an answer to a BOSS, a warning, PARTY SELECT, a card; a setting) carries the page's
// pass: a cookie the server set, and this value in the X-Crunch-Pass header. The page asks for it when it opens (and
// again when the server refuses it: a pass from before the data folder's secret changed). Other programs on this PC
// have neither, so the server takes no answer from them.
const PASS_TIMEOUT_MS = 8000;
const GET_TIMEOUT_MS = 30000;
const SSE_CONNECT_TIMEOUT_MS = 15000;

// Combine an optional caller signal with a timeout so dead mobile/Tailnet sockets never hang forever.
function makeSignal(signal, timeoutMs) {
  const ctl = new AbortController();
  let timedOut = false;
  let timer = 0;
  const onAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs > 0 && !ctl.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, timeoutMs);
  }
  return {
    signal: ctl.signal,
    isTimedOut: () => timedOut,
    clearTimer: () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
    },
    done: () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

let pass = null;
let passing = null;
export function getPass(fresh = false) {
  if (fresh) {
    pass = null;
    passing = null;
  }
  if (pass) return Promise.resolve(pass);
  if (!passing) {
    const cur = (async () => {
      const t = makeSignal(null, PASS_TIMEOUT_MS);
      try {
        const r = await fetch('/api/pass', { method: 'POST', cache: 'no-store', signal: t.signal, headers: { 'Content-Type': 'application/json', 'X-Crunch-Lang': lang }, body: '{}', credentials: 'same-origin' });
        const j = r.ok ? await r.json() : null;
        return (pass = (j && j.pass) || null);
      } catch {
        return null;
      } finally {
        t.done();
        if (passing === cur) passing = null;
      }
    })();
    passing = cur;
  }
  return passing;
}
// the header for a fetch made without api() (a keepalive one when the page goes away): {} until the pass is here
export const passHeader = () => (pass ? { 'X-Crunch-Pass': pass } : {});
const changes = (method) => !/^(GET|HEAD|OPTIONS)$/i.test(method || 'GET');
if (typeof window !== 'undefined' && typeof fetch === 'function') getPass();

// signal: stops the request (a long call the page lets you stop, e.g. the prohibition suggestions)
// timeout: ms before aborting a hung request (GET/HEAD default 30 s; mutations 0 unless passed so long AI/install calls stay alive)
export async function api(method, path, body, { signal, timeout } = {}) {
  const ms = timeout !== undefined ? timeout : changes(method) ? 0 : GET_TIMEOUT_MS;
  const runOnce = async (freshPass = false) => {
    const t = makeSignal(signal, ms);
    try {
      const init = { method, cache: 'no-store', signal: t.signal, headers: { 'X-Crunch-Lang': lang } };
      if (body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = typeof body === 'string' ? body : JSON.stringify(body); // a string is JSON already (a file read as text)
      }
      if (changes(method)) Object.assign(init.headers, { 'X-Crunch-Pass': (await getPass(freshPass)) || '' });
      const res = await fetch(path, init);
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      return { res, json };
    } catch (err) {
      if (t.isTimedOut()) {
        const te = new Error('request timed out');
        te.code = 'TIMEOUT';
        te.timeout = true;
        throw te;
      }
      throw err;
    } finally {
      t.done();
    }
  };
  let { res, json } = await runOnce(false);
  // the pass was refused (the server's secret changed): a new one, and the same request once more
  if (res.status === 403 && json && json.pass === 'needed' && changes(method)) {
    ({ res, json } = await runOnce(true));
  }
  if (!res.ok) {
    signedOut(res.status, json);
    const err = new Error((json && json.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

// opened from the LAN and no longer signed in (a new token was made on the PC, or the cookie is gone: server/signin.js):
// the server says 401 with signin: true; the page goes to the sign-in page, once
let leaving = false;
function signedOut(status, json) {
  if (status !== 401 || !json || json.signin !== true || leaving || typeof location === 'undefined') return;
  leaving = true;
  location.assign('/signin');
}

// every open stream, closed when the page goes away: over plain HTTP a browser keeps only ~6 connections
// to one server, and streams left open by reloads (or a page kept in the back/forward cache) would starve
// every other request
const liveStreams = new Set();
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => liveStreams.forEach((c) => c.abort()));

// onChunk: called for every piece that arrives, heartbeats included (to tell a live connection from a dead one)
export async function readSSE(url, { signal, onEvent, onChunk = null, method = 'GET', body, connectTimeout = SSE_CONNECT_TIMEOUT_MS } = {}) {
  const own = new AbortController();
  const onAbort = () => own.abort();
  if (signal) {
    if (signal.aborted) own.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  liveStreams.add(own);
  try {
    return await readStream(url, { signal: own.signal, onEvent, onChunk, method, body, connectTimeout });
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    liveStreams.delete(own);
  }
}

async function readStream(url, { signal, onEvent, onChunk, method, body, connectTimeout }) {
  const t = makeSignal(signal, connectTimeout);
  let res;
  try {
    const init = { method, cache: 'no-store', signal: t.signal, headers: { 'X-Crunch-Lang': lang } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (changes(method)) init.headers['X-Crunch-Pass'] = (await getPass()) || '';
    res = await fetch(url, init);
    if (res.status === 403 && changes(method)) {
      init.headers['X-Crunch-Pass'] = (await getPass(true)) || '';
      res = await fetch(url, init);
    }
    // Headers received: stop the connect timer; stream stays bound to caller/own signal.
    t.clearTimer();
    let errJson = null;
    if (!res.ok) {
      try {
        errJson = await res.json();
      } catch {
        errJson = null;
      }
      if (res.status === 401) signedOut(401, errJson);
    }
    if (!res.ok || !res.body) {
      const msg = errJson && typeof errJson.error === 'string' && errJson.error.trim() ? errJson.error.trim() : '';
      const err = new Error(msg || `HTTP ${res.status}`);
      err.status = res.status;
      err.body = errJson;
      throw err;
    }
    if (onChunk) onChunk();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (onChunk) onChunk();
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let ev;
          try {
            ev = JSON.parse(line.slice(5));
          } catch {
            continue;
          }
          try {
            onEvent(ev);
          } catch (err) {
            console.error('event handler failed', ev.type, err);
          }
        }
      }
    }
  } catch (err) {
    if (t.isTimedOut()) {
      const te = new Error('stream connect timed out');
      te.code = 'TIMEOUT';
      te.timeout = true;
      throw te;
    }
    throw err;
  } finally {
    t.done();
  }
}
