// Local-only REST API for crunch-mouse computer-use status and emergency stop:
//   GET  /api/computer-use/status          → availability, kernel_mode, cursors, assigned windows, emergency stop state
//   POST /api/computer-use/emergency-stop  → immediately trigger (or reset) crunch-mouse global emergency stop
// Strictly requires a genuine local loopback PC request via isLocalRequest(req) (403 for remote/Tailnet/LAN/forwarded clients).
// POST also requires Crunch Code's page pass (server/pass.js) and JSON Content-Type + allowed Origin (server/security.js).
import { isLocalRequest } from '../security.js';
import { msg, reqLang } from '../i18n.js';
import { NEXT } from './next.js';

export async function computerUseRoute(req, res, url, p, m, { computerUse, settings, store, readJson, sendJson }) {
  if (p !== '/api/computer-use/status' && p !== '/api/computer-use/emergency-stop') return NEXT;

  const lang = reqLang(req);
  if (!isLocalRequest(req)) {
    return sendJson(res, 403, { error: msg(lang, 'computerUse.localOnly') });
  }

  if (p === '/api/computer-use/status') {
    if (m !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const mcpFlags = {
      mcp_enabled: !!(settings && settings.computerUseMcp),
      mcp_locked: !!(settings && settings.env && settings.env.locks && settings.env.locks.computerUseMcp),
    };
    if (!computerUse) {
      return sendJson(res, 200, {
        available: false,
        running: false,
        reason: 'crunch-mouse integration is not configured',
        kernel_mode: null,
        emergency_stopped: false,
        cursors: [],
        assigned_windows: [],
        ...mcpFlags,
      });
    }
    const ensureRunning = url.searchParams.get('live') === '1';
    try {
      const status = await computerUse.getStatus({ ensureRunning });
      return sendJson(res, 200, { ...status, ...mcpFlags });
    } catch (err) {
      return sendJson(res, 503, {
        available: true,
        running: computerUse.isRunning(),
        error: String((err && err.message) || err),
        ...mcpFlags,
      });
    }
  }

  // POST /api/computer-use/emergency-stop
  if (m !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
  if (!computerUse) {
    return sendJson(res, 200, { ok: true, available: false, running: false, emergency_stopped: true });
  }
  const body = await readJson(req, 4096);
  const reset = body && body.reset === true;
  const reason = body && typeof body.reason === 'string' && body.reason.trim()
    ? body.reason.trim().slice(0, 200)
    : 'REST API emergency stop';
  try {
    const result = await computerUse.emergencyStop({ reason, reset });
    if (store && typeof store.tell === 'function') {
      store.tell({ type: 'computer_use', emergency_stopped: !!result.emergency_stopped });
    }
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
  }
}
