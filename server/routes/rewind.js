// /api/sessions/:id/rewind…: turn-boundary rewind plan, execute, undo, and turn list (Phase 2: /rewind).
// server/index.js calls rewindRoute with deps (store, readJson, sendJson); does not import server/index.js.
import { NEXT } from './next.js';

export async function rewindRoute(req, res, url, p, m, { store, readJson, sendJson }) {
  const rm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/rewind(?:\/(plan|undo))?$/);
  if (!rm) return NEXT;
  const [, id, sub] = rm;
  try {
    if (!sub && m === 'GET') {
      return sendJson(res, 200, store.rewindTurns(id));
    }
    if (sub === 'plan' && m === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const plan = await store.planRewind(id, { turnId: b && b.turnId });
      const { _filePlan, _idx, ...pub } = plan; // eslint-disable-line no-unused-vars
      return sendJson(res, 200, pub);
    }
    if (!sub && m === 'POST') {
      const b = await readJson(req, 256 * 1024);
      const out = await store.executeRewind(id, {
        turnId: b && b.turnId,
        mode: (b && b.mode) || 'both',
        allowExternal: Array.isArray(b && b.allowExternal) ? b.allowExternal : [],
      });
      return sendJson(res, 200, out);
    }
    if (sub === 'undo' && m === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const out = await store.undoRewind(id, { rewindId: b && b.rewindId });
      return sendJson(res, 200, out);
    }
  } catch (err) {
    const status = (err && err.status) || 400;
    return sendJson(res, status, {
      error: String((err && err.message) || err),
      ...(err && err.code ? { code: err.code } : {}),
      ...(err && err.conflict ? { conflict: err.conflict } : {}),
      ...(err && err.reason ? { reason: err.reason } : {}),
    });
  }
  return NEXT;
}
