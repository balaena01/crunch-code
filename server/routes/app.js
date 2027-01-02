// The app's own routes (Issue #8: moved from server/index.js as they were). appRoute: the config, a new version, this
// server, the harnesses, USAGE, the models and settings, the workspaces, the global AGENTS.md and the folder browser.
// pageRoute: the event feed, the diagnostics, the shared battle, Cr and the SHOP, the casino. server/index.js calls
// them with deps; this file does not import server/index.js. → NEXT when none of their paths matched.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, httpError } from '../sessions.js';
import { reqLang } from '../i18n.js';
import { isLocalRequest } from '../security.js';
import { usageList, usageItem, usageHistory } from '../usage.js';
import { DATA_DIR, listDirs } from '../settings.js';
import { createHostSampler } from '../host-metrics.js';
import { GLOBAL_INSTRUCTIONS, INSTRUCTION_BUDGET } from '../prompt.js';
import { ProgressError } from '../progress.js';
import { CasinoError } from '../casino.js';
import { musicRoute } from '../music.js';
import { NEXT } from './next.js';

const hostMetrics = createHostSampler(DATA_DIR);

// "Fetch available models": ask an OpenAI-compatible endpoint for GET /models
export function fetchModelIds(baseURL, apiKey) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(`${String(baseURL).replace(/\/+$/, '')}/models`);
    } catch {
      reject(httpError(400, 'err.baseUrlBad'));
      return;
    }
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const fail = (err) => finish(reject, httpError(502, 'err.connect', { message: err?.message ?? String(err) }));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: 'GET', headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, timeout: 12000 }, (res) => {
      res.on('error', fail);
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (!settled && buf.length < 4e6) buf += c;
      });
      res.on('end', () => {
        if (settled) return;
        if (res.statusCode >= 400) {
          finish(reject, httpError(502, 'err.discoverHttp', { status: res.statusCode }));
          return;
        }
        try {
          const j = JSON.parse(buf);
          const list = Array.isArray(j) ? j : j.data || j.models || [];
          finish(resolve, [...new Set(list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean))].slice(0, 500));
        } catch {
          finish(reject, httpError(502, 'err.discoverFormat'));
        }
      });
    });
    req.on('timeout', () => {
      const err = new Error('timeout');
      fail(err);
      req.destroy(err);
    });
    req.on('error', fail);
    req.end();
  });
}

// the user-global AGENTS.md (OPTIONS → AGENTS.md): read and written whole; empty removes it
function readGlobalInstructions() {
  let text = '';
  try {
    text = fs.readFileSync(GLOBAL_INSTRUCTIONS, 'utf8');
  } catch {
    text = '';
  }
  return { path: GLOBAL_INSTRUCTIONS, text, bytes: Buffer.byteLength(text), max: INSTRUCTION_BUDGET, exists: fs.existsSync(GLOBAL_INSTRUCTIONS) };
}

function writeGlobalInstructions(text) {
  if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
  const body = text.replace(/\r\n/g, '\n');
  if (Buffer.byteLength(body) > INSTRUCTION_BUDGET) throw httpError(400, 'err.tooLong', { kb: INSTRUCTION_BUDGET / 1024 });
  fs.mkdirSync(path.dirname(GLOBAL_INSTRUCTIONS), { recursive: true });
  if (!body.trim()) {
    fs.rmSync(GLOBAL_INSTRUCTIONS, { force: true });
  } else {
    const tmp = `${GLOBAL_INSTRUCTIONS}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body.endsWith('\n') ? body : `${body}\n`);
    fs.renameSync(tmp, GLOBAL_INSTRUCTIONS);
  }
  return readGlobalInstructions();
}

export async function appRoute(req, res, url, p, m, { store, settings, harnesses, restarter, updates, readJson, sendJson, wrap, publicConfig, publicSettings, workspaceList, localModels }) {
  if (p === '/api/health' && m === 'GET') return sendJson(res, 200, { ok: true, pid: process.pid, bootId: restarter.view().bootId });
  if (p === '/api/config' && m === 'GET') return sendJson(res, 200, publicConfig(req));
  // ── a new version of Crunch Code (server/update.js) ──
  //   GET    /api/update                  { on, locked, current, latest, newer, skipped, show, checkedAt, failed, root, mode, local, canInstall, installer, install }
  //   PUT    /api/update {on?, skip?}     OPTIONS → DATA's switch; the bar's "don't tell me about this version"
  //   POST   /api/update/check            read latest.json now (nothing while off)
  //   POST   /api/update/install {when?}  local PC only (403 remote): download + SHA-256 verify + launch desktop installer
  //   DELETE /api/update/install          local PC only (403 remote): cancel a waiting/downloading desktop update
  if (p === '/api/update' && m === 'GET') return sendJson(res, 200, { ...updates.view(), local: isLocalRequest(req) });
  if (p === '/api/update' && m === 'PUT') {
    const b = await readJson(req, 4096);
    return sendJson(res, 200, { ...wrap(() => updates.set({ on: b.on === undefined ? undefined : b.on === true, skip: b.skip })), local: isLocalRequest(req) });
  }
  if (p === '/api/update/check' && m === 'POST') return sendJson(res, 200, { ...(await updates.check()), local: isLocalRequest(req) });
  if (p === '/api/update/install' && m === 'POST') {
    if (!isLocalRequest(req)) throw httpError(403, 'update.localOnly');
    const b = await readJson(req, 4096);
    try {
      const view = updates.install({
        when: b.when || 'idle',
        runningCount: () => (store && store.runs ? store.runs.size : 0),
        runningList: () => restarter.running(),
      });
      return sendJson(res, 200, { ...view, local: true });
    } catch (err) {
      throw new HttpError(err.status || 400, err.message, err.key || null);
    }
  }
  if (p === '/api/update/install' && m === 'DELETE') {
    if (!isLocalRequest(req)) throw httpError(403, 'update.localOnly');
    const out = updates.cancelInstall();
    return sendJson(res, 200, { cancelled: out.cancelled, ...out.view, local: true });
  }
  // ── this server: its boot id, its running turns, its restart (server/restart.js) ──
  //   GET    /api/server                   { bootId, pid, startedAt, port, running: [{ id, seq, title }], restart }
  //   POST   /api/server/restart {when}    idle (after every running turn) | now; 409 while one runs
  //   DELETE /api/server/restart           a waiting (or failed) one is taken back → { cancelled, …view }
  //   POST   /api/server/handover {token}  from the new server only (the token it was given)
  if (p === '/api/server' && m === 'GET') return sendJson(res, 200, restarter.view());
  if (p === '/api/server/restart' && m === 'POST') {
    const b = await readJson(req, 4096);
    try {
      return sendJson(res, 200, restarter.request({ when: b.when || 'idle', by: 'user', test: b.test }));
    } catch (err) {
      throw new HttpError(err.status || 400, err.message, err.key || null);
    }
  }
  if (p === '/api/server/restart' && m === 'DELETE') return sendJson(res, 200, { cancelled: restarter.cancel(), ...restarter.view() });
  if (p === '/api/server/handover' && m === 'POST') {
    if (!isLocalRequest(req)) return sendJson(res, 403, { error: 'local request required' });
    const b = await readJson(req, 4096);
    if (!restarter.handover(b)) return sendJson(res, 403, { error: 'not the restart this server started' });
    res.on('finish', () => restarter.release()); // (the answer first, then the port)
    return sendJson(res, 200, { ok: true });
  }
  // ── models / settings ──
  // ── external harnesses (Claude Code, Codex) ──
  if (p === '/api/harnesses' && m === 'GET') {
    harnesses.refreshAll().catch(() => {}); // a stale entry re-checks in the background
    return sendJson(res, 200, { harnesses: harnesses.snapshot() });
  }
  const hm = p.match(/^\/api\/harnesses\/([a-z-]{2,20})\/(refresh|login|logout)$/);
  if (hm && m === 'POST') {
    const [, hid, action] = hm;
    if (!harnesses.has(hid)) throw httpError(404, 'err.harnessUnknown');
    if (action === 'refresh') await harnesses.refresh(hid, { force: true });
    if (action === 'login') {
      const body = await readJson(req, 16 * 1024);
      return sendJson(res, 200, { opened: harnesses.login(hid, body.method), harness: harnesses.get(hid) });
    }
    if (action === 'logout') await harnesses.logout(hid);
    return sendJson(res, 200, { harness: harnesses.get(hid) });
  }
  // ── USAGE: each agent's plan usage / balance, from official sources only (server/usage.js) ──
  if (p === '/api/usage' && m === 'GET') return sendJson(res, 200, usageList({ settings, harnesses }));
  if (p === '/api/usage/history' && m === 'GET') return sendJson(res, 200, usageHistory({ settings, harnesses }));
  if (p === '/api/usage/item' && m === 'GET') {
    const item = await usageItem({ settings, harnesses }, String(url.searchParams.get('key') || ''), url.searchParams.get('force') === '1');
    if (!item) throw httpError(404, 'err.usage.unknown');
    return sendJson(res, 200, item);
  }
  if (p === '/api/models' && m === 'GET') harnesses.refreshAll().catch(() => {});
  if (p === '/api/models' && m === 'GET') return sendJson(res, 200, { models: localModels(settings.models(), reqLang(req)), defaultModel: settings.defaultModel, defaultEffort: settings.defaultEffort, defaultPermission: settings.defaultPermission });
  if (p === '/api/settings' && m === 'GET') return sendJson(res, 200, publicSettings(req));
  if (p === '/api/settings' && m === 'PUT') {
    const body = await readJson(req, 64 * 1024);
    wrap(() => {
      if (body.maxSteps !== undefined) settings.setMaxSteps(body.maxSteps === null || body.maxSteps === '' ? 0 : body.maxSteps);
      if (body.usageAuto !== undefined) settings.setUsageAuto(body.usageAuto === true);
      if (body.crunchSh !== undefined) settings.setCrunchSh(body.crunchSh === true);
      if (body.computerUseMcp !== undefined) {
        if (!isLocalRequest(req)) throw httpError(403, 'computerUse.localOnly');
        settings.setComputerUseMcp(body.computerUseMcp === true);
      }
      if (body.bgLimitMin !== undefined) settings.setBgLimitMin(body.bgLimitMin);
      // the storage (server/storage.js): days a session's scratch is kept, and the free space that is told of
      if (body.cleanupDays !== undefined) settings.setCleanupDays(body.cleanupDays);
      if (body.lowDiskGb !== undefined) settings.setLowDiskGb(body.lowDiskGb);
      if (body.replyLang !== undefined) settings.setReplyLang(body.replyLang);
      if (body.defaultPermission !== undefined) settings.setDefaultPermission(body.defaultPermission);
      // the first-run setup: 'done' (its last step) or 'later' (put off); it no longer opens by itself
      if (body.setup !== undefined) settings.setSetup(body.setup);
      if (body.defaultModel !== undefined) {
        if (!settings.resolve(body.defaultModel)) throw httpError(400, 'err.modelUnknownDefault');
        settings.setDefaultModel(body.defaultModel, body.defaultEffort);
      }
    });
    return sendJson(res, 200, publicSettings(req));
  }
  const pm = p.match(/^\/api\/settings\/providers\/([a-z0-9-]{1,32})(\/discover)?$/);
  if (pm) {
    const [, id, discover] = pm;
    if (discover && m === 'POST') {
      // use the form's base URL / key, or the saved ones. A saved key only ever goes to the URL it was saved
      // for: with a changed URL the key has to be typed again (else the form could send it anywhere)
      const body = await readJson(req, 64 * 1024);
      const saved = settings.providers().find((x) => x.id === id);
      const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
      const baseURL = body.baseURL || (saved && saved.baseURL);
      const typed = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const sameURL = !!saved && norm(baseURL) === norm(saved.baseURL);
      if (!typed && saved && saved.apiKey && !sameURL) throw httpError(400, 'err.discoverKeyForUrl');
      const ids = await fetchModelIds(baseURL, typed || (sameURL ? saved.apiKey : '') || '');
      return sendJson(res, 200, { ids });
    }
    if (!discover && m === 'PUT') {
      const body = await readJson(req, 256 * 1024);
      wrap(() => settings.upsertProvider(id, body));
      if (store) store.broadcastSessions();
      return sendJson(res, 200, publicSettings(req));
    }
    if (!discover && m === 'DELETE') {
      wrap(() => settings.removeProvider(id));
      if (store) store.broadcastSessions();
      return sendJson(res, 200, publicSettings(req));
    }
  }
  // ── workspaces / folder browser ──
  if (p === '/api/music' || p.startsWith('/api/music/')) return musicRoute(req, res, p, m, { settings, readJson, sendJson });
  if (p === '/api/workspaces' && m === 'GET') return sendJson(res, 200, workspaceList());
  if (p === '/api/workspaces' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    wrap(() => settings.addWorkspace(body.path));
    return sendJson(res, 200, workspaceList());
  }
  if (p === '/api/workspaces' && m === 'DELETE') {
    settings.removeWorkspace(url.searchParams.get('path'));
    return sendJson(res, 200, workspaceList());
  }
  if (p === '/api/instructions' && m === 'GET') return sendJson(res, 200, readGlobalInstructions());
  if (p === '/api/instructions' && m === 'PUT') return sendJson(res, 200, writeGlobalInstructions((await readJson(req, 256 * 1024)).text));
  if (p === '/api/fs' && m === 'GET') return sendJson(res, 200, wrap(() => listDirs(url.searchParams.get('path') || '')));
  return NEXT;
}

export async function pageRoute(req, res, url, p, m, { store, battle, progress, casino, readJson, sendJson, diagnostics }) {
  if (p === '/api/events' && m === 'GET') return store.feed(res);
  if (p === '/api/monitor' && m === 'GET') return sendJson(res, 200, await hostMetrics());
  // OPTIONS → DATA: the diagnostics text a person reads and copies by hand (nothing is sent anywhere)
  if (p === '/api/diagnostics' && m === 'GET') return sendJson(res, 200, await diagnostics());
  // the shared battle (server/battle.js): its view, and the taps and loot of a page's arena
  if (p === '/api/battle' && m === 'GET') return sendJson(res, 200, { battle: battle.snapshot() });
  if (p === '/api/battle/input' && m === 'POST') {
    const body = await readJson(req, 4 * 1024);
    const n = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);
    const taps = n(body.taps ?? 0, 40);
    const crits = n(body.crits ?? 0, 40);
    const loot = n(body.loot ?? 0, 5);
    if (taps == null || crits == null || loot == null || crits > taps) return sendJson(res, 400, { error: 'taps 0–40, crits ≤ taps, loot 0–5 (whole numbers)' });
    return sendJson(res, 200, battle.input({ taps, crits, loot }));
  }
  // Cr, levels, the SHOP (server/progress.js): the record, a page's ops, a purchase, a turn's result, an old save
  if (p.startsWith('/api/progress')) {
    try {
      if (p === '/api/progress' && m === 'GET') return sendJson(res, 200, { progress: progress.view({ full: true }) });
      if (m !== 'POST') return sendJson(res, 404, { error: 'not found' });
      const body = await readJson(req, 512 * 1024);
      if (p === '/api/progress/ops') return sendJson(res, 200, { ...progress.ops(body.device, body.ops), progress: progress.view() });
      if (p === '/api/progress/buy') {
        const out = progress.buy(body.device, { n: body.n, id: body.id, from: body.from });
        return sendJson(res, out.status, { ...out, progress: progress.view() });
      }
      if (p === '/api/progress/result') {
        progress.device(body.device);
        return sendJson(res, 200, { result: progress.result(String(body.turnId || '')), progress: progress.view() });
      }
      if (p === '/api/progress/import') return sendJson(res, 200, { ...progress.import(body.device, body.save), progress: progress.view({ full: true }) });
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      if (err instanceof ProgressError) return sendJson(res, err.status, { error: err.message, progress: progress.view() });
      throw err;
    }
  }
  // the idle ARENA's Cr games (server/casino.js): the tables, and a move { game, action, step, pick }
  if (p === '/api/casino') {
    if (m === 'GET') return sendJson(res, 200, { casino: casino.view(), progress: progress.view() });
    if (m !== 'POST') return sendJson(res, 404, { error: 'not found' });
    const body = await readJson(req, 4 * 1024);
    try {
      return sendJson(res, 200, { casino: casino.act(body), progress: progress.view() });
    } catch (err) {
      if (err instanceof CasinoError) return sendJson(res, err.status, { error: err.message, casino: casino.view(), progress: progress.view() });
      throw err;
    }
  }
  return NEXT;
}
