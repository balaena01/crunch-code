// /api/groups: list, create, rename and remove session groups (server/groups.js).
import { NEXT } from './next.js';

export async function groupRoute(req, res, url, p, m, { store, readJson, sendJson }) {
  if (p === '/api/groups' && m === 'GET') {
    return sendJson(res, 200, { groups: store.groups.list() });
  }
  if (p === '/api/groups' && m === 'POST') {
    const body = await readJson(req, 16 * 1024);
    const { group, created } = store.groups.create(body && body.name);
    return sendJson(res, created ? 201 : 200, { group, created, groups: store.groups.list() });
  }
  const gm = p.match(/^\/api\/groups\/(g[0-9a-f]{8})$/);
  if (gm) {
    const id = gm[1];
    if (m === 'PATCH') {
      const body = await readJson(req, 16 * 1024);
      const group = store.groups.rename(id, body && body.name);
      return sendJson(res, 200, { group, groups: store.groups.list() });
    }
    if (m === 'DELETE') {
      store.removeGroup(id);
      return sendJson(res, 200, { ok: true, groups: store.groups.list() });
    }
  }
  return NEXT;
}
