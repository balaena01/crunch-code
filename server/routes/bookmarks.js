// /api/bookmarks: list, create/update by (sessionId, turnId), rename title, and delete bookmarks (server/bookmarks.js).
import { NEXT } from './next.js';

export async function bookmarksRoute(req, res, url, p, m, { bookmarks, readJson, sendJson, wrap }) {
  if (p === '/api/bookmarks' && m === 'GET') {
    return sendJson(res, 200, { items: bookmarks.list() });
  }
  if (p === '/api/bookmarks' && m === 'POST') {
    const body = await readJson(req, 2 * 1024 * 1024);
    const { item, items, created } = wrap(() => bookmarks.upsert(body || {}));
    return sendJson(res, created ? 201 : 200, { item, items });
  }
  const bm = p.match(/^\/api\/bookmarks\/([a-zA-Z0-9_-]{4,64})$/);
  if (bm) {
    const id = bm[1];
    if (m === 'PATCH') {
      const body = await readJson(req, 16 * 1024);
      const { item, items } = wrap(() => bookmarks.rename(id, body && body.title));
      return sendJson(res, 200, { item, items });
    }
    if (m === 'DELETE') {
      const { ok, items } = wrap(() => bookmarks.remove(id));
      return sendJson(res, 200, { ok, items });
    }
  }
  return NEXT;
}
