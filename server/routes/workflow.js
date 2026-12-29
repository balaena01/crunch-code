// /api/workflow-runs… & /api/sessions/:id/workflow-run: persistent Pipeline Workflow HTTP routes (Phase 1A).
// server/index.js calls workflowRoute with deps (store, workflows, readJson, sendJson); does not import server/index.js.
import { NEXT } from './next.js';
import { msg, reqLang } from '../i18n.js';

export async function workflowRoute(req, res, url, p, m, { workflows, readJson, sendJson }) {
  if (!workflows) return NEXT;
  const lang = reqLang(req);
  const replyErr = (err) => {
    const status = (err && err.status) || 400;
    const error = err && err.key ? msg(lang, err.key, err.vars || {}) : String((err && err.message) || err);
    return sendJson(res, status, {
      error,
      ...(err && err.errorCode ? { errorCode: err.errorCode } : {}),
      ...(err && err.requiredExtension ? { requiredExtension: err.requiredExtension } : {}),
    });
  };

  // POST /api/sessions/:id/workflow-run { workflowId?, workflow?, objective?, inputs?, dryRun? }
  const startMatch = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/workflow-run$/);
  if (startMatch && m === 'POST') {
    try {
      const b = await readJson(req, 256 * 1024);
      if (b && b.dryRun === true) {
        const preview = await workflows.previewRun({
          sessionId: startMatch[1],
          workflowId: b.workflowId || null,
          workflow: b.workflow || null,
          workflowSource: b.workflowSource,
          objective: b.objective || '',
          inputs: b.inputs || {},
        });
        return sendJson(res, 200, { dryRun: true, preview });
      }
      const run = await workflows.start({
        sessionId: startMatch[1],
        workflowId: b && b.workflowId,
        objective: (b && b.objective) || '',
        inputs: (b && b.inputs) || {},
      });
      return sendJson(res, 201, { run });
    } catch (err) {
      return replyErr(err);
    }
  }

  // POST /api/workflow-runs/preview { sessionId?, folder?, workflow, workflowId?, objective?, inputs? }
  if (p === '/api/workflow-runs/preview' && m === 'POST') {
    try {
      const b = await readJson(req, 256 * 1024);
      const preview = await workflows.previewRun({
        sessionId: (b && b.sessionId) || null,
        folder: (b && b.folder) || null,
        workflow: (b && b.workflow) || null,
        workflowSource: b?.workflowSource,
        workflowId: (b && b.workflowId) || null,
        objective: (b && b.objective) || '',
        inputs: (b && b.inputs) || {},
      });
      return sendJson(res, 200, { dryRun: true, preview });
    } catch (err) {
      return replyErr(err);
    }
  }

  // GET /api/workflow-runs?sessionId=...
  if (p === '/api/workflow-runs' && m === 'GET') {
    const sessionId = url.searchParams.get('sessionId') || null;
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
    return sendJson(res, 200, { runs: workflows.list({ sessionId, limit }) });
  }

  // GET /api/workflow-runs/:runId | POST /api/workflow-runs/:runId/(gate|resume|cancel|fix-with-ai)
  const runMatch = p.match(/^\/api\/workflow-runs\/(wr-[a-z0-9-]{4,40})(?:\/(gate|resume|cancel|fix-with-ai))?$/);
  if (runMatch) {
    const [, runId, action] = runMatch;
    try {
      if (!action && m === 'GET') {
        const run = workflows.get(runId);
        if (!run) return sendJson(res, 404, { error: msg(lang, 'err.workflow.runUnknown', { id: runId }) });
        return sendJson(res, 200, { run });
      }
      if (action === 'gate' && m === 'POST') {
        const b = await readJson(req, 64 * 1024);
        const run = workflows.answerGate(runId, {
          decision: b && b.decision,
          choice: b && b.choice,
          note: b && b.note,
        });
        return sendJson(res, 200, { run });
      }
      if (action === 'resume' && m === 'POST') {
        const b = await readJson(req, 64 * 1024);
        const run = workflows.resume(runId, {
          fromStepId: (b && b.fromStepId) || null,
          retryFailedJobsOnly: !!(b && b.retryFailedJobsOnly),
        });
        return sendJson(res, 200, { run });
      }
      if (action === 'cancel' && m === 'POST') {
        const run = workflows.cancel(runId);
        return sendJson(res, 200, { run });
      }
      if (action === 'fix-with-ai' && m === 'POST') {
        const b = await readJson(req, 64 * 1024);
        const out = workflows.fixWithAi(runId, {
          stepId: (b && b.stepId) || null,
          note: (b && b.note) || '',
        });
        return sendJson(res, 200, out);
      }
    } catch (err) {
      return replyErr(err);
    }
  }

  return NEXT;
}
