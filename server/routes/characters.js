// /api/characters…: the character studio (Issue #8: moved from server/index.js as it was). server/index.js calls
// characterRoute with deps (store, studio, readJson, sendJson); this file does not import server/index.js.
import { reqLang } from '../i18n.js';
import { MAX_SHARE_BYTES } from '../characters/share.js';
import { httpError } from '../sessions.js';

// /api/characters…: list, create (with its session), settings, reference images, draw-off pick,
// and studio actions (they run as the character session's turns)
export async function characterRoute(req, res, url, p, m, { store, studio, readJson, sendJson }) {
  if (p === '/api/characters' && m === 'GET') return sendJson(res, 200, { characters: studio.list(), backends: studio.backends() });
  if (p === '/api/characters' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const id = studio.create(body);
    const w = studio.where(id);
    const s = store.createCharacterSession({ characterId: id, dir: w.dir, title: studio.summary(id).name });
    studio.attachSession(id, s.id);
    return sendJson(res, 201, { character: studio.detail(id), session: store.meta(s) });
  }
  // a character someone shared (one .crunch-character.json file) → a new character of your own
  if (p === '/api/characters/import' && m === 'POST') {
    const id = studio.importShare(await readJson(req, MAX_SHARE_BYTES));
    return sendJson(res, 201, { character: studio.summary(id) });
  }
  const cm = p.match(/^\/api\/characters\/([a-z0-9-]{1,40})(?:\/(refs|adopt|run|session|export|art))?$/);
  if (!cm) return sendJson(res, 404, { error: 'not found' });
  const [, id, sub] = cm;
  if (!sub && m === 'GET') return sendJson(res, 200, studio.detail(id));
  if (!sub && m === 'PATCH') {
    studio.patch(id, await readJson(req, 256 * 1024));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'refs' && m === 'POST') {
    studio.addRef(id, await readJson(req, 12 * 1024 * 1024));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'refs' && m === 'DELETE') {
    studio.removeRef(id, String(url.searchParams.get('ref') || ''));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'art' && m === 'POST') {
    const body = await readJson(req, 12 * 1024 * 1024);
    if (store.runs.has(studio.summary(id).sessionId)) throw httpError(409, 'err.turnRunning');
    studio.replaceArt(id, body);
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'export' && m === 'GET') {
    const { name, body } = studio.shareFile(id, { full: url.searchParams.get('full') === '1' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(JSON.stringify(body));
  }
  if (sub === 'adopt' && m === 'POST') {
    studio.adopt(id, String((await readJson(req, 4096)).backend || ''));
    return sendJson(res, 200, studio.detail(id));
  }
  // the character's session (made again if it was deleted)
  const sessionOf = () => {
    const w = studio.must(id, { writable: true });
    const sid = studio.summary(id).sessionId;
    const known = sid && store.sessions.get(sid);
    if (known && known.kind === 'character' && known.character === id) return known; // a copied folder may name another character's session
    const s = store.createCharacterSession({ characterId: id, dir: w.dir, title: studio.summary(id).name });
    studio.attachSession(id, s.id);
    return s;
  };
  if (sub === 'session' && m === 'POST') {
    const session = sessionOf();
    if (!store.runs.has(session.id)) studio.preparePixels(id);
    return sendJson(res, 200, { session: store.meta(session) });
  }
  if (sub === 'run' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const s = sessionOf();
    const frame = Number.isInteger(body.frame) ? ` #${body.frame}` : '';
    const label = `🎨 ${String(body.action || '').toUpperCase()}${Array.isArray(body.assets) && body.assets.length ? ` · ${body.assets.join(', ')}` : ''}${frame}${body.note ? ` · ${String(body.note).slice(0, 80)}` : ''}`;
    const r = store.startTurn(s.id, { content: label, display: { text: label }, character: body }, { uiLang: reqLang(req) });
    return sendJson(res, 202, { ...r, sessionId: s.id });
  }
  return sendJson(res, 405, { error: 'method not allowed' });
}
