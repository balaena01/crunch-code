// /api/swarm/runs…: the Swarm's scripted demo (Issue #8: moved from server/index.js as it was). server/index.js calls
// swarmRoute with deps (readJson, sendJson); this file does not import server/index.js.
import { HttpError, sseHead, writeSSE } from '../sessions.js';
import { startSwarm, getRun as getDemoRun } from '../swarm/index.js';

// the Swarm's scripted demo (GUILD → KERNEL: mock agents, every move through the enforced kernel gate;
// server/swarm/index.js). The real Swarm runs as a session turn (⚔ PARTY → 🐝, server/swarm/host.js)
//   POST /api/swarm/runs {lang?, speed?} → {id}; 503 without a kernel
//   GET  /api/swarm/runs/:id/stream?from=N   its events (SSE)
//   GET  /api/swarm/runs/:id                 how it ended
export async function swarmRoute(req, res, p, m, url, { readJson, sendJson }) {
  if (p === '/api/swarm/runs' && m === 'POST') {
    const body = (await readJson(req).catch(() => null)) || {};
    const r = await startSwarm({ lang: body.lang, speed: body.speed });
    if (r.error) throw new HttpError(503, 'swarm: kernel', 'err.swarm.kernel');
    return sendJson(res, 201, r);
  }
  const mm = p.match(/^\/api\/swarm\/runs\/(s[0-9a-f]{6})(\/stream)?$/);
  const run = mm && getDemoRun(mm[1]);
  if (!run) return sendJson(res, 404, { error: 'not found' });
  if (mm[2] && m === 'GET') {
    sseHead(res);
    const off = run.subscribe((ev) => {
      writeSSE(res, ev);
      if (ev.type === 'swarm.end') res.end();
    }, Number(url.searchParams.get('from') || 0));
    req.on('close', off);
    return;
  }
  if (m === 'GET') {
    const s = run.summary;
    return sendJson(res, 200, { id: run.id, done: run.done, events: run.events.length, summary: s ? { ...s, log: undefined } : null, log: s ? s.log : null });
  }
  return sendJson(res, 405, { error: 'method' });
}
