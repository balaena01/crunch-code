// Talking to the harness server: JSON calls and SSE streams (read with fetch, so a finished
// stream simply ends instead of auto-reconnecting like EventSource would).
// Every request says which UI language to answer in (error messages come back translated).

import { lang } from './i18n.js';

// ── the page pass (server/pass.js) ──
// Every change through the API (an answer to a BOSS, a warning, PARTY SELECT, a card; a setting) carries the page's
// pass: a cookie the server set, and this value in the X-Crunch-Pass header. The page asks for it when it opens (and
// again when the server refuses it: a pass from before the data folder's secret changed). Other programs on this PC
// have neither, so the server takes no answer from them.
let pass = null;
let passing = null;
export function getPass(fresh = false) {
  if (fresh) pass = null;
  if (pass) return Promise.resolve(pass);
  if (!passing) {
    passing = fetch('/api/pass', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Crunch-Lang': lang }, body: '{}', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (pass = (j && j.pass) || null))
      .catch(() => null)
      .finally(() => (passing = null));
  }
  return passing;
}
// the header for a fetch made without api() (a keepalive one when the page goes away): {} until the pass is here
export const passHeader = () => (pass ? { 'X-Crunch-Pass': pass } : {});
const changes = (method) => !/^(GET|HEAD|OPTIONS)$/i.test(method || 'GET');
if (typeof window !== 'undefined' && typeof fetch === 'function') getPass();

// signal: stops the request (a long call the page lets you stop, e.g. the prohibition suggestions)
export async function api(method, path, body, { signal } = {}) {
  const init = { method, headers: { 'X-Crunch-Lang': lang }, ...(signal ? { signal } : {}) };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body); // a string is JSON already (a file read as text)
  }
  if (changes(method)) Object.assign(init.headers, { 'X-Crunch-Pass': (await getPass()) || '' });
  let res = await fetch(path, init);
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  // the pass was refused (the server's secret changed): a new one, and the same request once more
  if (res.status === 403 && json && json.pass === 'needed' && changes(method)) {
    init.headers['X-Crunch-Pass'] = (await getPass(true)) || '';
    res = await fetch(path, init);
    try {
      json = await res.json();
    } catch {
      json = null;
    }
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
export async function readSSE(url, { signal, onEvent, onChunk = null, method = 'GET', body } = {}) {
  const own = new AbortController();
  if (signal) {
    if (signal.aborted) own.abort();
    else signal.addEventListener('abort', () => own.abort(), { once: true });
  }
  liveStreams.add(own);
  try {
    return await readStream(url, { signal: own.signal, onEvent, onChunk, method, body });
  } finally {
    liveStreams.delete(own);
  }
}

async function readStream(url, { signal, onEvent, onChunk, method, body }) {
  const init = { method, signal, headers: { 'X-Crunch-Lang': lang } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (changes(method)) init.headers['X-Crunch-Pass'] = (await getPass()) || '';
  let res = await fetch(url, init);
  if (res.status === 403 && changes(method)) {
    init.headers['X-Crunch-Pass'] = (await getPass(true)) || '';
    res = await fetch(url, init);
  }
  if (res.status === 401) {
    let j = null;
    try {
      j = await res.json();
    } catch {
      j = null;
    }
    signedOut(401, j);
  }
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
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
}
