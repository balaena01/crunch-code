// /api/trajectory…: Agent Trace Recorder settings, provider policies, stats, viewer, delete,
// pre-export review, and dual-mode (debug/audit vs training) JSONL export.
// server/index.js calls trajectoryRoute with deps ({ trajectory, readJson, sendJson }); never imports server/index.js.
import { NEXT } from './next.js';

// Worker policy is server-owned, including the initial check before a retry.
const clientWorkerPolicy = body => body?.format === 'worker_only' && Object.hasOwn(body, 'overrides');

export async function trajectoryRoute(req, res, url, p, m, { trajectory, readJson, sendJson }) {
  if (!trajectory) return NEXT;
  if (p !== '/api/trajectory' && !p.startsWith('/api/trajectory/')) return NEXT;

  // GET /api/trajectory/settings
  if (p === '/api/trajectory/settings' && m === 'GET') {
    return sendJson(res, 200, trajectory.getSettingsView());
  }

  // PUT /api/trajectory/settings
  if (p === '/api/trajectory/settings' && m === 'PUT') {
    const body = await readJson(req, 64 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { error: 'invalid settings payload' });
    }
    return sendJson(res, 200, trajectory.updateSettings(body));
  }

  // GET /api/trajectory/policies (read-only provider policy & override manifest status)
  if (p === '/api/trajectory/policies' && m === 'GET') {
    return sendJson(res, 200, trajectory.getPolicies());
  }

  // GET /api/trajectory/overview (single-pass settings + stats + list for fast OPTIONS → TRACE load)
  if (p === '/api/trajectory/overview' && m === 'GET') {
    const limit = url.searchParams.get('limit');
    const offset = url.searchParams.get('offset');
    const agent = url.searchParams.get('agent') || '';
    const outcome = url.searchParams.get('outcome') || '';
    const role = url.searchParams.get('role') || '';
    return sendJson(res, 200, trajectory.getOverview({ limit, offset, agent, outcome, role }));
  }

  // GET /api/trajectory/stats
  if (p === '/api/trajectory/stats' && m === 'GET') {
    return sendJson(res, 200, trajectory.getStats());
  }

  // GET /api/trajectory/list
  if (p === '/api/trajectory/list' && m === 'GET') {
    const limit = url.searchParams.get('limit');
    const offset = url.searchParams.get('offset');
    const agent = url.searchParams.get('agent') || '';
    const outcome = url.searchParams.get('outcome') || '';
    const role = url.searchParams.get('role') || '';
    return sendJson(res, 200, trajectory.list({ limit, offset, agent, outcome, role }));
  }

  // DELETE /api/trajectory/items (delete all)
  if (p === '/api/trajectory/items' && m === 'DELETE') {
    const deletedCount = trajectory.deleteAll();
    return sendJson(res, 200, { ok: true, deletedCount });
  }

  // GET / DELETE /api/trajectory/items/:id
  const itemMatch = p.match(/^\/api\/trajectory\/items\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
      return sendJson(res, 400, { error: 'invalid trajectory id' });
    }
    if (m === 'GET') {
      const found = trajectory.getItem(id);
      if (!found) return sendJson(res, 404, { error: 'trajectory not found' });
      return sendJson(res, 200, found);
    }
    if (m === 'DELETE') {
      const deleted = trajectory.deleteItem(id);
      if (!deleted) return sendJson(res, 404, { error: 'trajectory not found' });
      return sendJson(res, 200, { ok: true, deleted: true, id });
    }
  }

  // The ticket is in the body, never in a URL. A late cancel cannot revoke a newer check.
  if (p === '/api/trajectory/export/review' && m === 'DELETE') {
    const body = await readJson(req, 1024);
    trajectory.cancelWorkerReview(body?.workerPathTicket);
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/trajectory/export/review (Pre-export policy & audit check)
  if (p === '/api/trajectory/export/review' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    if (clientWorkerPolicy(body)) return sendJson(res, 400, { error: 'Invalid Worker export options' });
    const rev = trajectory.reviewExport(body || {});
    if (rev.workerPathReview) res.setHeader('Cache-Control', 'no-store');
    if (rev.blocked && rev.code === 'TRAINING_EXPORT_DISABLED') {
      return sendJson(res, 403, { error: rev.error, code: rev.code, review: rev });
    }
    return sendJson(res, 200, rev);
  }

  // POST /api/trajectory/export (JSONL download; enforces trainingExportEnabled, Training Policy Gate & mandatory audit)
  if (p === '/api/trajectory/export' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    if (clientWorkerPolicy(body)) return sendJson(res, 400, { error: 'Invalid Worker export options' });
    const out = trajectory.exportJsonl(body || {});
    if (out.blocked) {
      if (out.workerPathReview) res.setHeader('Cache-Control', 'no-store');
      const status = out.code === 'TRAINING_EXPORT_DISABLED' ? 403 : 422;
      return sendJson(res, status, {
        error: out.error,
        code: out.code,
        ...(out.workerPathReview && { workerPathReview: out.workerPathReview }),
        criticalWarnings: out.criticalWarnings || [],
      });
    }
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="${out.filename}"`,
      'Cache-Control': 'no-store',
      'X-Trajectory-Count': String(out.trajectoryCount),
      'X-Trajectory-Lines': String(out.lineCount),
      ...(out.excludedByPathCount && { 'X-Worker-Path-Excluded': String(out.excludedByPathCount) }),
      'X-Export-Mode': out.exportMode,
      'X-Policy-Version': out.policyVersion,
    });
    res.end(out.jsonl);
    return;
  }

  return NEXT;
}
