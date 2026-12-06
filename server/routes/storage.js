// /api/storage…: the storage (server/storage.js): the sizes, the free space, what "clean now" would delete, and the
// delete itself. server/index.js calls storageRoute with deps (storage, readJson, sendJson); this file does not import
// server/index.js. A delete is asked again on the server from the days and the groups: the page never names a path.
// → NEXT when none of its paths matched.
import { NEXT } from './next.js';

export async function storageRoute(req, res, url, p, m, { storage, readJson, sendJson }) {
  //   GET  /api/storage              → the sizes (scratch, Claude Code's folders, the test leftovers, WSL's dumps),
  //                                    the free space, the settings, the last deletes (?fresh=1: measured now)
  //   GET  /api/storage/status       → the free space only, as last looked at (the bar on a page that opens)
  //   POST /api/storage/plan         { days, groups } → { items, bytes, count }: what would be deleted
  //   POST /api/storage/clean        { days, groups } → { bytes, count, failed, failedCount }
  if (!p.startsWith('/api/storage')) return NEXT;
  if (p === '/api/storage' && m === 'GET') return sendJson(res, 200, await storage.report({ fresh: url.searchParams.get('fresh') === '1' }));
  if (p === '/api/storage/status' && m === 'GET') return sendJson(res, 200, storage.status());
  if ((p === '/api/storage/plan' || p === '/api/storage/clean') && m === 'POST') {
    let ask;
    try {
      ask = storage.parseAsk(await readJson(req, 16 * 1024));
    } catch (err) {
      if (err.status === 400) return sendJson(res, 400, { error: err.message });
      throw err;
    }
    if (p === '/api/storage/plan') return sendJson(res, 200, await storage.preview(ask));
    return sendJson(res, 200, await storage.clean({ ...ask, by: 'user' }));
  }
  return NEXT;
}
