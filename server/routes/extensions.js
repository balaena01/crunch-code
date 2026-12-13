// Local-only REST API for optional extensions (Crunch Sh, Crunch Mouse):
//   GET    /api/extensions              → list extensions with installed/source/enabled/status
//   POST   /api/extensions/:id/install  → download + SHA-256 verify + atomic install
//   DELETE /api/extensions/:id/install  → remove downloaded extension binary
// Strictly restricted to genuine local loopback PC requests via isLocalRequest(req) (403 for remote/Tailnet/LAN).
// POST / DELETE also require Crunch Code's page pass (server/pass.js) and allowed Origin (server/security.js).
import { isLocalRequest } from '../security.js';
import { msg, reqLang } from '../i18n.js';
import { NEXT } from './next.js';
import { MCP_PATH, SEARCH_PATH, searchRoute } from '../search/mcp.js';

function errorText(lang, code) {
  switch (code) {
    case 'unknown':
      return msg(lang, 'err.ext.unknown');
    case 'busy':
      return msg(lang, 'err.ext.busy');
    case 'unsupportedPlatform':
      return msg(lang, 'err.ext.unsupportedPlatform');
    case 'unreleased':
      return msg(lang, 'err.ext.unreleased');
    case 'sha256Mismatch':
      return msg(lang, 'err.ext.sha256Mismatch');
    case 'sourceMismatch':
      return msg(lang, 'err.ext.sourceMismatch');
    default:
      return msg(lang, 'err.ext.downloadFailed');
  }
}

export async function extensionsRoute(req, res, url, p, m, { extensions, sendJson, store }) {
  if (p === SEARCH_PATH || p === MCP_PATH) return searchRoute(req, res, p, store);
  const isList = p === '/api/extensions';
  const match = !isList ? p.match(/^\/api\/extensions\/([a-z0-9-]{1,32})\/install$/) : null;
  if (!isList && !match) return NEXT;

  const lang = reqLang(req);
  if (!isLocalRequest(req)) {
    return sendJson(res, 403, { error: msg(lang, 'extensions.localOnly') });
  }

  if (!extensions) {
    return sendJson(res, 503, { error: 'extensions manager is not configured' });
  }

  if (isList) {
    if (m !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const liveMouse = url.searchParams.get('live') === '1';
    const data = await extensions.list({ liveMouse });
    return sendJson(res, 200, data);
  }

  const id = match[1];
  if (m === 'POST') {
    const r = await extensions.install(id);
    if (!r.ok) {
      return sendJson(res, r.status || 500, {
        ok: false,
        errorCode: r.errorCode || 'downloadFailed',
        error: errorText(lang, r.errorCode),
      });
    }
    return sendJson(res, 200, { ok: true, extension: r.extension });
  }

  if (m === 'DELETE') {
    const r = await extensions.uninstall(id);
    if (!r.ok) {
      return sendJson(res, r.status || 500, {
        ok: false,
        errorCode: r.errorCode || 'unknown',
        error: errorText(lang, r.errorCode),
      });
    }
    return sendJson(res, 200, { ok: true, removed: !!r.removed, extension: r.extension });
  }

  return sendJson(res, 405, { error: 'method not allowed' });
}
