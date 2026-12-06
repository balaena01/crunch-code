// /api/savepoints…: the SAVE POINTs of Swarms and RAIDs (Issue #8: moved from server/index.js as they were).
// server/index.js calls savepointRoute with deps (swarms, sendJson); this file does not import server/index.js.
// → NEXT when none of its paths matched.
import { msg, reqLang } from '../i18n.js';
import { NEXT } from './next.js';

export async function savepointRoute(req, res, url, p, m, { swarms, sendJson }) {
  // ── the SAVE POINTs of Swarms and RAIDs (a folder that is not a git repository: server/swarm/savepoint.js) ──
  //   GET    /api/savepoints?folder=        → { savepoints }
  //   GET    /api/savepoints/:id?plan=1     → { savepoint } (plan: what a restore would put back, and what not)
  //   POST   /api/savepoints/:id/restore    → { restored, skipped }
  //   DELETE /api/savepoints/:id            → { ok }
  if (p === '/api/savepoints' && m === 'GET') return sendJson(res, 200, { savepoints: swarms.savePoints(url.searchParams.get('folder') || null) });
  const spm = p.match(/^\/api\/savepoints\/([sr][0-9a-f]{6})(\/restore)?$/);
  if (spm && !spm[2] && m === 'GET') {
    const sp = await swarms.savePoint(spm[1], { plan: url.searchParams.get('plan') === '1' });
    return sp ? sendJson(res, 200, { savepoint: sp }) : sendJson(res, 404, { error: msg(reqLang(req), 'err.sp.missing') });
  }
  if (spm && spm[2] && m === 'POST') return sendJson(res, 200, await swarms.restoreSavePoint(spm[1]));
  if (spm && !spm[2] && m === 'DELETE') return sendJson(res, 200, swarms.removeSavePoint(spm[1]));
  return NEXT;
}
