// On-demand Tailnet connection endpoints (server/tailnet-door.js):
//   GET  /api/tailnet              → current Tailnet door state, URL, and server-side QR SVG
//   POST /api/tailnet { enabled }  → open or close the Tailnet door (HTTPS serve or Tailnet-IP HTTP fallback)
// Both endpoints strictly require a genuine local loopback PC request (403 for Tailnet/LAN/forwarded clients).
// POST also requires the page pass (server/pass.js) and JSON Content-Type + allowed Origin (server/security.js).
import { isLocalRequest } from '../security.js';
import { msg, reqLang } from '../i18n.js';
import { NEXT } from './next.js';

function errorMessage(lang, r) {
  switch (r.errorCode) {
    case 'notFound':
      return msg(lang, 'err.tailnet.notFound');
    case 'notRunning':
      return msg(lang, 'err.tailnet.notRunning');
    case 'serveConflict':
      return msg(lang, 'err.tailnet.serveConflict', { dns: r.dns || '', proxy: r.conflictProxy || '' });
    case 'serveFailed':
      return msg(lang, 'err.tailnet.serveFailed', { detail: r.errorDetail || '' });
    case 'noIp':
      return msg(lang, 'err.tailnet.noIp');
    case 'listenFailed':
      return msg(lang, 'err.tailnet.listenFailed', { detail: r.errorDetail || '' });
    case 'serveOffFailed':
      return msg(lang, 'err.tailnet.serveOffFailed', { detail: r.errorDetail || '' });
    default:
      return r.errorDetail || 'Tailnet error';
  }
}

export async function tailnetRoute(req, res, p, m, { tailnetDoor, readJson, sendJson }) {
  if (p !== '/api/tailnet') return NEXT;
  const lang = reqLang(req);
  if (!isLocalRequest(req)) {
    return sendJson(res, 403, { error: msg(lang, 'tailnet.localOnly') });
  }
  if (m === 'GET') {
    const view = await tailnetDoor.status();
    return sendJson(res, 200, view);
  }
  if (m === 'POST') {
    const body = await readJson(req, 4096);
    if (typeof body.enabled !== 'boolean') {
      return sendJson(res, 400, { error: 'enabled must be a boolean' });
    }
    const r = body.enabled ? await tailnetDoor.enable() : await tailnetDoor.disable();
    if (!r.ok && body.enabled) {
      const status = r.errorCode === 'serveConflict' ? 409 : 503;
      return sendJson(res, status, { ...r, error: errorMessage(lang, r) });
    }
    if (!r.ok && !body.enabled) {
      return sendJson(res, 500, { ...r, error: errorMessage(lang, r) });
    }
    return sendJson(res, 200, r);
  }
  return sendJson(res, 405, { error: 'method not allowed' });
}
