// /api/crunch-server…: CrunchServer on the page (OPTIONS → MODELS; docs/internal/crunch-server.md 7). The changes
// need the page pass, as every change does (server/pass.js). A partner's token is in the answer of the request that
// made it (POST …/partners, POST …/partners/:id/token) and nowhere else: the page shows it once.
//   GET    /api/crunch-server                      { on, doors, port, open, reason, partners: [... status] }
//   PUT    /api/crunch-server {on?, doors?}        the doors open again as these say
//   POST   /api/crunch-server/partners {id, label, vision?, context?, parallel?} → 201 { partner, token, view }
//   POST   /api/crunch-server/partners/:id/token   → { partner, token, view } (the old token opens nothing now)
//   PATCH  /api/crunch-server/partners/:id {label?, vision?, context?, parallel?, enabled?, unpin?} → { partner, view }
//   DELETE /api/crunch-server/partners/:id         → { view }
//   GET    /api/crunch-server/partners/:id/setup?kind=muse|generic&lang=ja|en → { kind, lang, text }: the setup text
//          to paste into the partner's chat (the doors' addresses; never the token)
import { HttpError } from '../sessions.js';
import { setupText, doorUrls } from '../crunch-server/setup.js';
import { NEXT } from './next.js';

// the registry's errors carry their status and key
const call = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(e.status || 400, e.message, e.key || null, e.vars || null);
  }
};

export async function crunchServerRoute(req, res, url, p, m, { crunchServer, readJson, sendJson }) {
  const cs = crunchServer;
  if (p === '/api/crunch-server' && m === 'GET') return sendJson(res, 200, cs.view());
  if (p === '/api/crunch-server' && m === 'PUT') {
    const b = await readJson(req, 4096);
    await call(() => cs.setState({ on: b.on, doors: b.doors }));
    return sendJson(res, 200, cs.view());
  }
  if (p === '/api/crunch-server/partners' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    const r = await call(() => cs.add({ id: b.id, label: b.label, vision: b.vision, context: b.context, parallel: b.parallel }));
    return sendJson(res, 201, { partner: r.partner, token: r.token, view: cs.view() });
  }
  const pm = p.match(/^\/api\/crunch-server\/partners\/([a-z0-9][a-z0-9-]{0,31})(\/token)?$/);
  if (pm && pm[2] && m === 'POST') {
    const r = await call(() => cs.newToken(pm[1]));
    return sendJson(res, 200, { partner: r.partner, token: r.token, view: cs.view() });
  }
  if (pm && !pm[2] && m === 'PATCH') {
    const b = await readJson(req, 16 * 1024);
    const partner = await call(() => cs.update(pm[1], b));
    return sendJson(res, 200, { partner, view: cs.view() });
  }
  if (pm && !pm[2] && m === 'DELETE') {
    await call(() => cs.remove(pm[1]));
    return sendJson(res, 200, { view: cs.view() });
  }
  // the setup text to paste into the partner's own chat (server/crunch-server/setup.js): the open doors' addresses,
  // never the token. kind: muse | generic (default: muse when the partner's id or name says Muse); lang: ja | en
  const sm = p.match(/^\/api\/crunch-server\/partners\/([a-z0-9][a-z0-9-]{0,31})\/setup$/);
  if (sm && m === 'GET') {
    const partner = await call(() => cs.registry.must(sm[1]));
    const asked = url.searchParams.get('kind');
    const kind = ['muse', 'generic'].includes(asked) ? asked : /muse/i.test(`${partner.id} ${partner.label}`) ? 'muse' : 'generic';
    const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ja';
    return sendJson(res, 200, { kind, lang, text: setupText({ kind, lang, urls: doorUrls(cs.view()), lease: Math.round(cs.relay.leaseMs / 1000) }) });
  }
  return NEXT;
}
