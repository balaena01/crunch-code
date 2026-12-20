// /api/orchestrator/…: the orchestrator's settings, stats and runs (Issue #8: moved from server/index.js as it was).
// server/index.js calls orchRoute with deps (store, settings, orchestrator, readJson, sendJson, wrap, backstageView);
// this file does not import server/index.js.
import { allowedWorkflowWorkspace } from '../orchestrator/store.js';
import { httpError } from '../sessions.js';
import { msg, reqLang } from '../i18n.js';
import { RUN_ID } from '../orchestrator/runlog.js';

// ── orchestrator settings / stats / runs ────────────────────────────────
export async function orchRoute(req, res, url, p, m, { store, settings, orchestrator, shHost, readJson, sendJson, wrap, backstageView }) {
  const o = orchestrator;
  const lang = reqLang(req);
  const sub = p.slice('/api/orchestrator/'.length);
  const body = () => readJson(req, 512 * 1024);
  if (sub === 'catalog' && m === 'GET') return sendJson(res, 200, { types: o.store.catalog });
  if (sub === 'catalog' && m === 'PUT') {
    const b = await body();
    const custom = wrap(() => o.store.setCustomTypes(b.custom));
    return sendJson(res, 200, { custom, types: o.store.catalog });
  }
  if (sub === 'config' && m === 'GET') return sendJson(res, 200, o.store.config);
  if (sub === 'backstage' && m === 'GET') return sendJson(res, 200, backstageView(lang));
  if (sub === 'config' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setConfig(b)));
  }
  if (sub === 'profiles' && m === 'GET') return sendJson(res, 200, o.store.profiles);
  if (sub === 'profiles' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setProfiles(b)));
  }
  if (sub === 'policy' && m === 'GET') return sendJson(res, 200, o.syncBench());
  if (sub === 'policy' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.setPolicy(b)));
  }
  const workflowWorkspace = () => {
    const values = url.searchParams.getAll('workspace');
    if (!values.length) return null;
    const ws = values.length === 1 && allowedWorkflowWorkspace(values[0], settings);
    if (!ws) throw httpError(403, 'err.orch.workflowReadOnly');
    return ws;
  };
  if (sub === 'workflows' && m === 'GET') {
    const list = o.store.workflows(workflowWorkspace()).map((w) => ({
      kind: w.kind || 'raid',
      requires: Array.isArray(w.requires) ? w.requires : [],
      ...w,
    }));
    const shAvailable = !!(settings && settings.crunchSh !== false && shHost && typeof shHost.isAvailable === 'function' && shHost.isAvailable());
    return sendJson(res, 200, { workflows: list, shAvailable });
  }
  // POST workflows/preview {workflow, objective} → { tasks, total, maxTasks }: what a RAID makes of it (GUILD → WORKFLOWS)
  if (sub === 'workflows/preview' && m === 'POST') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.previewWorkflow(b && b.workflow, b && b.objective)));
  }
  // PUT / DELETE workflows/:id; a "project:<id>" one is the file in the repository of ?workspace= (the session's folder)
  const wm = sub.match(/^workflows\/([^/]{1,60})$/);
  if (wm && m === 'PUT') {
    const workspace = workflowWorkspace();
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setWorkflow(decodeURIComponent(wm[1]), b, { workspace })));
  }
  if (wm && m === 'DELETE') {
    const workspace = workflowWorkspace();
    const gone = wrap(() => o.store.removeWorkflow(decodeURIComponent(wm[1]), { workspace }));
    return sendJson(res, gone ? 200 : 404, gone ? { ok: true } : { error: msg(lang, 'err.orch.workflowUnknown', { id: wm[1] }) });
  }
  if (sub === 'roster' && m === 'GET') {
    const sid = url.searchParams.get('session');
    const s = sid && store.sessions.get(sid);
    return sendJson(res, 200, o.roster({ sessionModelRef: s ? s.modelRef : settings.defaultModel, lang }));
  }
  if (sub === 'stats' && m === 'GET') return sendJson(res, 200, o.stats.view());
  if (sub === 'stats' && m === 'DELETE') {
    o.stats.reset(url.searchParams.get('modelRef') || null);
    return sendJson(res, 200, o.stats.view());
  }
  const rm = sub.match(/^runs\/(r[0-9a-f]{6})(?:\/dispatches\/([a-z]\d{1,4}))?$/);
  if (rm && m === 'GET' && RUN_ID.test(rm[1])) {
    if (rm[2]) {
      const d = o.dispatchEvents(rm[1], rm[2]);
      if (!d) throw httpError(404, 'err.orch.dispatchUnknown');
      return sendJson(res, 200, d);
    }
    const rec = o.runRecord(rm[1]);
    if (!rec) throw httpError(404, 'err.orch.runUnknown');
    return sendJson(res, 200, rec);
  }
  return sendJson(res, 404, { error: 'unknown endpoint' });
}
