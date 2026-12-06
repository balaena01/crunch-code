// /api/push…: phone notifications (Issue #8: moved from server/index.js as it was). server/index.js calls pushRoute
// with deps (push, readJson, sendJson); this file does not import server/index.js.
import { msg, reqLang } from '../i18n.js';

// phone notifications: the VAPID key for subscribing, the devices, a test, and "I am on screen"
export async function pushRoute(req, res, p, m, { push, readJson, sendJson }) {
  if (p === '/api/push' && m === 'GET') return sendJson(res, 200, { publicKey: push.publicKey, devices: push.devices() });
  if (p === '/api/push/subscribe' && m === 'POST') {
    const r = push.subscribe({ ...(await readJson(req, 16 * 1024)), lang: reqLang(req) });
    return r.error ? sendJson(res, 400, { error: msg(reqLang(req), `err.push.${r.error}`) }) : sendJson(res, 201, { id: r.id, devices: push.devices() });
  }
  if (p === '/api/push/test' && m === 'POST') {
    const { id } = await readJson(req, 4096);
    const results = await push.notify('test', (lang) => ({ title: msg(lang, 'push.test.title'), body: msg(lang, 'push.test.body'), tag: 'test', url: '/' }), { only: id ? String(id) : null, force: true });
    return sendJson(res, 200, { results });
  }
  if (p === '/api/push/presence' && m === 'POST') {
    const { id, visible } = await readJson(req, 4096);
    push.presence(String(id || ''), !!visible);
    return sendJson(res, 200, { ok: true });
  }
  const pm = p.match(/^\/api\/push\/([0-9a-f]{16})$/);
  if (pm && m === 'PATCH') return push.update(pm[1], await readJson(req, 4096)) ? sendJson(res, 200, { devices: push.devices() }) : sendJson(res, 404, { error: 'not found' });
  if (pm && m === 'DELETE') return push.remove(pm[1]) ? sendJson(res, 200, { devices: push.devices() }) : sendJson(res, 404, { error: 'not found' });
  return sendJson(res, 404, { error: 'not found' });
}
