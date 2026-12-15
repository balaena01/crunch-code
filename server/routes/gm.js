// /api/gm…: GameMaster's routes (Issue #8: moved from server/index.js as they were). server/index.js calls gmRoute
// with deps (store, gm, readJson, sendJson, wrap); this file does not import server/index.js. → NEXT when none of
// its paths matched.
import { httpError } from '../sessions.js';
import { reqLang } from '../i18n.js';
import { NEXT } from './next.js';

export async function gmRoute(req, res, url, p, m, { store, gm, readJson, sendJson, wrap }) {
  // GameMaster (server/gm/host.js)
  //   GET   /api/gm                                     → { gm, session } (session: its meta, or null)
  //   POST  /api/gm/start {modelRef, effort, permission: edit|full} → 201 { gm, session }; 409 when there is one. Its
  //         folder is fixed (DATA_DIR/gamemaster): a workspace in the body is not used
  //   POST  /api/gm/reset {modelRef?, effort?}          → { gm, session }: a new conversation, the LOG stays; 409 while it runs
  //   PATCH /api/gm {shown?, wake?: {on?, max?, overUsage?}, ci?: {on}} → { gm, session } (ci on: 409 without gh)
  //   POST  /api/gm/wake                                → { gm, session, woke }: the held notices are read now (the
  //         user's "Read now"; no hold stops this one wake)
  //   POST  /api/gm/mcp                                 its tools over MCP, for its own turn's token (server/mcp-serve.js)
  if (p === '/api/gm/mcp') return gm.route(req, res);
  //   GET /api/gm/todo → { todo }; PATCH /api/gm/todo/:id {done} → the user ticks one; PATCH /api/gm/todo/:id {at} → its
  //   time (a timer that wakes GameMaster about it; null: none); DELETE /api/gm/todo/:id → removes one (its TODO:
  //   server/gm/todo.js; GameMaster writes it with its tools)
  const gtm = p.match(/^\/api\/gm\/todo(?:\/(t[0-9a-f]{6}))?$/);
  if (gtm) {
    const r = gm.todoCall(m, gtm[1] || null, m === 'PATCH' ? await readJson(req, 4 * 1024) : null, reqLang(req));
    return sendJson(res, r.status, r.json);
  }
  //   GET /api/gm/timers → { timers }; DELETE /api/gm/timers/:id → the user takes one off (its timers: server/gm/timers.js;
  //   the morning summary's turns that setting off)
  const gti = p.match(/^\/api\/gm\/timers(?:\/(tm[0-9a-f]{6}))?$/);
  if (gti) {
    const r = gm.timerCall(m, gti[1] || null);
    return sendJson(res, r.status, r.json);
  }
  if (p === '/api/gm/observe') {
    if (m === 'GET') {
      const ref = gm.observation.reference({ generation: url.searchParams.get('generation'), check: url.searchParams.get('check') });
      return sendJson(res, ref ? 200 : 409, ref || { error: 'observation-unavailable' });
    }
    if (m === 'POST') {
      const input = await readJson(req, 4096);
      if (!input || !gm.observation.select(input)) return sendJson(res, 409, { error: 'observation-unavailable' });
      store.broadcast(gm.session);
      return sendJson(res, 200, { gm: gm.view(), session: store.meta(gm.session) });
    }
  }
  if (p === '/api/gm' || p === '/api/gm/start' || p === '/api/gm/reset' || p === '/api/gm/wake') {
    const out = (status, more = {}) => sendJson(res, status, { gm: gm.view(), session: gm.session ? store.meta(gm.session) : null, ...more });
    const keyed = (fn) => {
      try {
        return fn();
      } catch (err) {
        if (err && err.status && err.key) throw httpError(err.status, err.key);
        throw err;
      }
    };
    if (p === '/api/gm' && m === 'GET') return out(200);
    if (p === '/api/gm' && m === 'PATCH') {
      const body = await readJson(req, 16 * 1024);
      // ci: { on }: CI after a push (server/gm/ci.js); on asks gh first (409 with the reason without it)
      if (body.ci && typeof body.ci === 'object') {
        try {
          await gm.setCi(body.ci);
        } catch (err) {
          if (err && err.status && err.key) throw httpError(err.status, err.key);
          throw err;
        }
      }
      keyed(() => gm.setState(body));
      return out(200);
    }
    if (p === '/api/gm/start' && m === 'POST') {
      const body = await readJson(req, 64 * 1024);
      wrap(() => keyed(() => gm.start({ modelRef: body.modelRef, effort: body.effort, permission: body.permission || 'edit' })));
      return out(201);
    }
    if (p === '/api/gm/reset' && m === 'POST') {
      const body = await readJson(req, 16 * 1024);
      keyed(() => gm.reset({ modelRef: body.modelRef, effort: body.effort }));
      return out(200);
    }
    if (p === '/api/gm/wake' && m === 'POST') {
      const r = wrap(() => keyed(() => gm.wakeNow()));
      return out(200, { woke: r.woke });
    }
  }
  return NEXT;
}
