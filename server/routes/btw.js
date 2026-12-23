// POST /api/sessions/:id/btw: ephemeral side question (SSE streaming).
// server/index.js calls btwRoute with deps; does not import server/index.js.
import { NEXT } from './next.js';
import { sseHead, writeSSE } from '../sessions.js';
import { reqLang, msg } from '../i18n.js';
import { redactText } from '../skills/digest.js';
import { BTW_MAX_QUESTION, BtwController, canBtwSession, runBtw } from '../btw.js';

const defaultController = new BtwController();

const safeError = (err, lang) => {
  const raw = err && err.key ? msg(lang, err.key, err.vars || {}) : String((err && err.message) || err);
  return redactText(raw).slice(0, 2000);
};

// Await waitProbe() while waking immediately if the request is disconnected or superseded.
function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve();
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

export async function btwRoute(req, res, url, p, m, { store, settings, harnesses, readJson, sendJson, btw = defaultController }) {
  const bm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/btw$/);
  if (!bm || m !== 'POST') return NEXT;
  const [, id] = bm;
  const lang = reqLang(req);

  let s;
  try {
    s = store.get(id);
  } catch (err) {
    return sendJson(res, (err && err.status) || 404, { error: safeError(err, lang) });
  }
  if (!canBtwSession(s)) {
    return sendJson(res, 400, { error: msg(lang, 'err.btw.unsupported'), code: 'unsupported' });
  }

  let body;
  try {
    body = await readJson(req, 64 * 1024);
  } catch (err) {
    return sendJson(res, (err && err.status) || 400, { error: safeError(err, lang) });
  }
  const question = String((body && body.question) || '').trim();
  if (!question) {
    return sendJson(res, 400, { error: msg(lang, 'err.btw.empty'), code: 'empty' });
  }
  if (question.length > BTW_MAX_QUESTION) {
    return sendJson(res, 400, { error: msg(lang, 'err.btw.tooLong', { n: BTW_MAX_QUESTION }), code: 'tooLong' });
  }

  // Acquire the per-session slot and attach disconnect listeners BEFORE any async waitProbe()
  // so client disconnects or newer /btw requests abort this wait instead of racing or clobbering.
  const slot = btw.begin(s.id);
  const { id: btwId, ac } = slot;
  let clientClosed = false;
  const abortClient = () => {
    clientClosed = true;
    if (!res.writableEnded) ac.abort('client-closed');
  };
  // In Node 16+, req emits 'close' as soon as the POST body finishes (req.complete === true).
  // Use res 'close' (when !res.writableEnded) for real HTTP disconnects, and req 'close' only
  // when req.complete !== true (premature body close or minimal test doubles).
  const onReqClose = () => {
    if (req && req.complete === true) return;
    abortClient();
  };
  if (req && typeof req.on === 'function') req.on('close', onReqClose);
  if (res && typeof res.on === 'function') res.on('close', abortClient);

  let heartbeat = null;
  let sseStarted = false;
  let streamed = '';
  const sendEvent = (ev) => {
    if (sseStarted && !res.writableEnded && !res.destroyed) writeSSE(res, { t: Date.now(), ...ev });
  };
  // When superseded before SSE started while the client is still connected, send a terminal
  // aborted event instead of an empty EOF so the old tab does not treat it as a network cut-off.
  const sendAborted = () => {
    if (clientClosed || res.writableEnded || res.destroyed) return;
    if (!sseStarted) {
      sseHead(res);
      sseStarted = true;
    }
    sendEvent({ type: 'btw.done', id: btwId, text: streamed, aborted: true });
  };

  try {
    const effectiveSettings = settings || store.settings;
    const effectiveHarnesses = harnesses || (effectiveSettings && effectiveSettings.harness) || null;
    const modelRef = s.modelRef || (effectiveSettings && effectiveSettings.defaultModel);
    let model = effectiveSettings && typeof effectiveSettings.resolve === 'function' ? effectiveSettings.resolve(modelRef) : null;
    if (model && model.provider === 'harness' && !model.ready && model.reason === 'checking' && effectiveHarnesses && typeof effectiveHarnesses.waitProbe === 'function') {
      await raceAbort(effectiveHarnesses.waitProbe(model.harness, 5000).catch(() => null), ac.signal);
      if (ac.signal.aborted) {
        sendAborted();
        return;
      }
      model = effectiveSettings.resolve(modelRef);
    }
    if (ac.signal.aborted) {
      sendAborted();
      return;
    }
    if (!model) {
      return sendJson(res, 400, { error: msg(lang, 'err.modelUnknownDefault'), code: 'noModel' });
    }
    if (!model.ready) {
      return sendJson(res, 400, { error: msg(lang, 'err.btw.modelNotReady', { model: model.label || model.ref }), code: 'modelNotReady' });
    }

    sseHead(res);
    sseStarted = true;
    heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': hb\n\n');
    }, 15000);
    if (heartbeat.unref) heartbeat.unref();

    const runningMain = !!(store.runs && typeof store.runs.has === 'function' && store.runs.has(s.id));
    const toolPolicy = model.provider === 'harness' && model.harness !== 'claude-code' && model.harness !== 'codex'
      ? 'deny-approval'
      : 'none';
    sendEvent({
      type: 'btw.start',
      id: btwId,
      sessionId: s.id,
      question,
      model: { ref: model.ref, label: model.label },
      toolPolicy,
      runningMain,
    });

    const result = await runBtw({
      store,
      harnesses: effectiveHarnesses,
      settings: effectiveSettings,
      session: s,
      question,
      uiLang: lang,
      signal: ac.signal,
      resolvedModel: model,
      onDelta: (chunk) => {
        streamed += chunk;
        sendEvent({ type: 'text.delta', id: btwId, text: chunk });
      },
    });
    sendEvent({ type: 'btw.done', id: btwId, text: ac.signal.aborted ? streamed : result.text, aborted: !!ac.signal.aborted });
  } catch (err) {
    if (ac.signal.aborted) {
      sendEvent({ type: 'btw.done', id: btwId, text: streamed, aborted: true });
    } else if (sseStarted) {
      sendEvent({ type: 'btw.error', id: btwId, error: safeError(err, lang) });
    } else if (!res.writableEnded) {
      sendJson(res, (err && err.status) || 400, { error: safeError(err, lang) });
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    slot.end();
    if (req && typeof req.off === 'function') req.off('close', onReqClose);
    if (res && typeof res.off === 'function') res.off('close', abortClient);
    if (!res.writableEnded) res.end();
  }
}
