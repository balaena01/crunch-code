// /api/sessions/:id/…: a session's pictures and text files (the LOG's file view), a CrunchServer partner's files, its rules and prohibitions (the GRIMOIRE page, the warning), the queue
// and steer, the choice card, a waiting item, and the session itself (Issue #8: moved from server/index.js as they
// were). server/index.js calls sessionRoute with deps (store, settings, gm, studio, readJson, sendJson, rulesFolder,
// rulesView); this file does not import server/index.js. → NEXT when none of these paths matched.
import path from 'node:path';
import { answerApproval, recheckProhibited, warningOfPending } from '../approvals.js';
import { rootOf, checkOperation, writeRules, addItem, updateItem, removeItem, saveFileText, LIMITS as RULE_LIMITS, builtinsOf, builtinPatch, rootKey } from '../prohibitions.js';
import { exampleMatches, sameAs, matchOperation } from '../prohibit-match.js';
import { suggestNow, stopScan, reviewOf, answerReview, jobNow } from '../rules-suggest.js';
import { HttpError, httpError, acceptsGzip } from '../sessions.js';
import { reqLang } from '../i18n.js';
import { WORKTREES_DIR } from '../orchestrator/worktree.js';
import { resolveMedia, sendMedia, codexImageDir, harnessPictureDirs, resolveText, readText } from '../media.js';
import { scratchDirOf, SCRATCH_ROOT, GM_ROOT, PARTNERS_ROOT, OFF_LIMITS } from '../tools.js';
import { redactSecrets } from '../boss-line.js';
import { isSecretPlaceholder } from '../secret-fields.js';
import { TOOL_IMAGE_DIR } from '../tool-images.js';
import { IMAGE_DIR as GROK_IMAGE_DIR } from '../harness/grok.js';
import { EQUIP_IMAGE_DIR } from '../equipments/index.js';
import { partnerFileOf, sendPartnerFile } from '../legacy-attachments.js';
import { NEXT } from './next.js';

// errors from server/prohibitions.js carry their status and key
const rulesCall = (fn) => {
  try {
    return fn();
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(err.status || 400, err.message, err.key || null, err.vars || null);
  }
};
// an item being written (the editor): does it match the waiting operation (approvalId), its examples, and what
// else its command shapes match → { matches, hit, examples: [bool], sameAs: { shape: [...] } }
function testProhibition(s, body, ws = s.workspace) {
  const root = rootOf(ws);
  const raw = body && body.item && typeof body.item === 'object' ? body.item : {};
  const item = { id: 'draft', text: String(raw.text || ''), commands: (Array.isArray(raw.commands) ? raw.commands : []).map(String).filter((x) => x.trim()).slice(0, RULE_LIMITS.shapes), paths: (Array.isArray(raw.paths) ? raw.paths : []).map(String).filter((x) => x.trim()).slice(0, RULE_LIMITS.shapes), reads: raw.reads === true };
  const w = body && body.approvalId ? warningOfPending(String(body.approvalId)) : null;
  // (GameMaster's warning, and the draft is not marked "stop GameMaster too": it no longer stops this operation)
  const skipped = raw.stopGameMaster !== true && s.kind === 'gm';
  // (home: the folder the warning came from, for the git shapes: GameMaster commits there from its own folder)
  const hits = w && w.scope === s.id && w.op && !skipped ? matchOperation(w.op, [item], { root: rootOf(w.op.cwd || s.workspace), home: w.root || root }) : [];
  const examples = (Array.isArray(raw.examples) ? raw.examples : []).slice(0, RULE_LIMITS.examples).map((ex) => exampleMatches(item, String(ex), { root }));
  return { matches: hits.length > 0, hit: hits[0] || null, examples, sameAs: Object.fromEntries(item.commands.map((c) => [c, sameAs(c)])) };
}

// Only the current GameMaster gets the registered projects and other sessions' artifacts. These roots are for
// the two LOG reads only. Never make scratch/ itself a root: it also contains private browser profiles.
function logScope(s, requested, media, { store, settings, gm, studio }) {
  const master = s.kind === 'gm' && gm?.session?.id === s.id;
  const base = s.workspace || scratchDirOf(s.id);
  const roots = harnessPictureDirs(s);
  const dataRoots = [WORKTREES_DIR];
  if (master) {
    // The default folder can still be the last workspace after the user removed it from the projects.
    const registered = new Set(settings.workspaces.map(rootKey));
    roots.push(...gm.mediaRoots().filter((r) => registered.has(rootKey(r))));
    dataRoots.push(GM_ROOT, studio.root);
  } else roots.push(s.workspace);
  if (s.kind === 'character' && s.character && studio.root && path.relative(studio.root, s.workspace) === s.character) dataRoots.push(s.workspace);
  if (s.legacyWorkspace && /^[a-z0-9][a-z0-9-]{0,31}$/.test(s.legacyWorkspace) &&
      path.relative(PARTNERS_ROOT, s.workspace) === s.legacyWorkspace) dataRoots.push(s.workspace);
  if (media) {
    roots.push(codexImageDir(), GROK_IMAGE_DIR);
    dataRoots.push(EQUIP_IMAGE_DIR, TOOL_IMAGE_DIR);
  }
  const first = path.relative(SCRATCH_ROOT, path.resolve(base, requested)).split(path.sep)[0];
  const id = process.platform === 'win32' ? first.toLowerCase() : first;
  const scratch = id === s.id || (master && /^[a-f0-9]{12}$/.test(id));
  const owner = scratch && (id === s.id ? s : store.sessions.get(id));
  if (owner) dataRoots.push(scratchDirOf(id));
  const allowRead = (abs, file, project) => {
    // A LOG view cannot approve a blocked read.
    const rule = checkOperation(project, { kind: 'read', paths: [abs, file], cwd: project }, { gm: master, readOnly: true });
    return !rule?.error && !rule?.hits.length;
  };
  return { base, roots, guard: { dataDirs: OFF_LIMITS, dataRoots, allowRead }, scratch, owner };
}

// Keep scans bounded on long lines such as an embedded image. Never look up the user's stored keys.
export function viewerText(text) {
  // redactSecrets scans escaped JSON and raw headers before the viewer's broader key rule.
  return redactSecrets(text)
    .replace(/\b([\w-]{0,64}(?:key|token|secret|password|passwd)[\w-]{0,32}["']?\s*:\s*)(["'`])((?:\\.|(?!\2)[^\\\r\n])+)\2/gi, (match, field, quote, value) => {
      if (isSecretPlaceholder(value)) return match;
      // Markdown shortcut labels overlap with "key". Only exempt literal key names.
      if (quote === '`' && /^(?:keyboard|hotkey)\s*:/i.test(field) &&
          /^(?:(?:Ctrl|Alt|Shift|Cmd|Meta)\+)*(?:Enter|Esc(?:ape)?|Tab|Space|Backspace|Delete|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2])|[A-Z0-9])$/i.test(value)) return match;
      return field + quote + '[secret]' + quote;
    })
    .replace(/(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '[email]');
}

export async function sessionRoute(req, res, url, p, m, { store, settings, gm, studio, readJson, sendJson, rulesFolder, rulesView }) {
  // LOG links, tool rows and thumbnails. Keep HTML behind the JSON endpoint, even on direct navigation.
  const fm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/(file|text)$/);
  if (fm && (m === 'GET' || (fm[2] === 'file' && m === 'HEAD'))) {
    const s = store.get(fm[1]);
    const requested = url.searchParams.get('path') || '';
    const media = fm[2] === 'file';
    const scope = logScope(s, requested, media, { store, settings, gm, studio });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'");
    const failure = (r) => sendJson(res, r.status, {
      error: r.error,
      ...(r.maxBytes ? { maxBytes: r.maxBytes } : {}),
      ...(scope.scratch && r.status === 404 ? { code: 'scratchMissing' } : {}),
    });
    if (scope.scratch && !scope.owner) return failure({ status: 404, error: 'no such file' });
    const hit = media ? resolveMedia(requested, scope) : resolveText(requested, scope);
    if (hit.status) return failure(hit);
    if (media) return sendMedia(req, res, hit);
    const got = readText(hit);
    if (got.status) return failure(got);
    // the place shown in the panel: below the work folder when it is there, else the whole path
    const rel = s.workspace ? path.relative(s.workspace, hit.file) : '';
    const shown = scope.owner?.seq ? `#${scope.owner.seq} · scratch/${path.relative(scratchDirOf(scope.owner.id), hit.file).replace(/\\/g, '/')}`
      : rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : hit.file;
    const text = viewerText(got.text);
    return sendJson(res, 200, { name: hit.name, path: hit.file, shown, size: hit.size, text, cut: got.cut, lossy: got.lossy, redacted: text !== got.text });
  }
  // Legacy LOG attachments remain confined to the owning session's scratch.
  const pfm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/partner-file$/);
  if (pfm && (m === 'GET' || m === 'HEAD')) {
    const s = store.get(pfm[1]);
    const hit = partnerFileOf(url.searchParams.get('path'), { scratch: scratchDirOf(s.id), dataDirs: OFF_LIMITS });
    if (hit.status) return sendJson(res, hit.status, { error: hit.error });
    return sendPartnerFile(req, res, hit, url.searchParams.get('save') === '1');
  }
  // the repository's rules and prohibitions (.crunch-code/, server/prohibitions.js): the GRIMOIRE page and the warning.
  // Every change is checked against the waiting warnings at once (approvals.js recheckProhibited)
  // (an id the page sent through encodeURIComponent: a built-in one's ":" comes as %3A)
  const rm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/(rules|prohibitions)(?:\/([\w.:%-]{1,60}))?$/);
  if (rm) {
    const [, id, what, rawSub] = rm;
    let sub = rawSub;
    try {
      sub = rawSub ? decodeURIComponent(rawSub) : rawSub;
    } catch {
      throw httpError(404, 'err.rules.notFound');
    }
    const s = store.get(id);
    // an edit made in a waiting warning (approvalId) goes to the list of the repository that warning came from: for
    // GameMaster, the user's folder it worked in (server/gm/host.js prohibitionFolders), not its own folder
    const warned = (aid) => {
      const w = aid ? warningOfPending(String(aid)) : null;
      return w && w.scope === s.id && w.root ? w.root : null;
    };
    // (GameMaster: the user's folder its GRIMOIRE picked, ?folder=)
    const ws = rulesFolder(s, url.searchParams.get('folder'));
    const root = rootOf(ws);
    const changed = (body, r = root) => ({ ...body, recheck: recheckProhibited(r) });
    if (what === 'rules' && !sub && m === 'GET') return sendJson(res, 200, rulesView(s, ws));
    // the suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js): the answer of a review (a first prompt's
    // gate, or one the GRIMOIRE page opened), the stop button of the waiting card, the GRIMOIRE page's "確認"
    if (what === 'rules' && sub === 'review' && m === 'POST') {
      const b = await readJson(req, 512 * 1024);
      const run = store.runs.get(id);
      if (run && run.gate && run.gate.kind === 'rules' && run.gate.id === String(b.gateId || '')) return sendJson(res, 200, rulesCall(() => store.answerGate(id, b, 'rules')));
      const rv = reviewOf(b.gateId);
      if (!rv || rv.sessionId !== id) throw httpError(409, 'err.rules.review.stale');
      const r = rulesCall(() => answerReview(rv, b));
      return sendJson(res, 200, { ok: true, ...r, view: rulesView(s, rv.root || ws) });
    }
    if (what === 'rules' && sub === 'scan-stop' && m === 'POST') return sendJson(res, 200, { stopped: stopScan(id) });
    if (what === 'rules' && sub === 'suggest' && m === 'POST') {
      await readJson(req, 4096);
      // closing the request (the page's stop button) stops the model
      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) ac.abort();
      });
      return sendJson(res, 200, await suggestNow({ who: { id: s.id, seq: s.seq, title: s.title }, workspace: ws, deps: store.rulesDeps, signal: ac.signal }));
    }
    if (what === 'rules' && sub === 'backstage' && m === 'GET') return sendJson(res, 200, jobNow(store.rulesDeps));
    if (what === 'rules' && !sub && m === 'PUT') {
      const b = await readJson(req, RULE_LIMITS.rules + 4096);
      rulesCall(() => writeRules(root, b.text));
      return sendJson(res, 200, rulesView(s, ws));
    }
    if (what === 'prohibitions' && !sub && m === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const item = rulesCall(() => addItem(root, b.item || {}));
      return sendJson(res, 200, changed({ item, ...rulesView(s, ws) }));
    }
    if (what === 'prohibitions' && sub === 'test' && m === 'POST') return sendJson(res, 200, testProhibition(s, await readJson(req, 64 * 1024), ws));
    if (what === 'prohibitions' && sub === 'file' && m === 'PUT') {
      // the whole file the user wrote (the warning's edit of the AI's proposal): saved, and the AI's own change is
      // not made (it hears that the user saved their version) — answered before the others are checked again
      const b = await readJson(req, RULE_LIMITS.file + 4096);
      const at = warned(b.approvalId) || root;
      rulesCall(() => saveFileText(at, b.text));
      const w = b.approvalId ? warningOfPending(String(b.approvalId)) : null;
      if (w && w.scope === s.id) answerApproval(String(b.approvalId), 'deny', { how: 'userApplied', reason: 'The user saved their own version of .crunch-code/prohibitions.json instead of your change. Read the file again before you continue.' });
      return sendJson(res, 200, changed(rulesView(s, ws), at));
    }
    if (what === 'prohibitions' && sub && m === 'PUT') {
      const b = await readJson(req, 64 * 1024);
      const at = warned(b.approvalId) || root;
      // a built-in item: only "on" and "stop GameMaster too", kept in config.json for this repository (builtin:keys:
      // 403); the waiting warnings are checked again at once, as after any change
      if (String(sub).startsWith('builtin')) {
        const patch = rulesCall(() => builtinPatch(sub, b.item || {}));
        settings.setBuiltinRule(rootKey(at), sub, patch);
        const now = builtinsOf(at).find((x) => x.id === sub);
        return sendJson(res, 200, changed({ item: { id: now.id, builtin: true, enabled: now.enabled, stopGameMaster: now.stopGameMaster }, ...rulesView(s, ws) }, at));
      }
      const item = rulesCall(() => updateItem(at, sub, b.item || {}));
      return sendJson(res, 200, changed({ item, ...rulesView(s, ws) }, at));
    }
    if (what === 'prohibitions' && sub && m === 'DELETE') {
      const at = warned(url.searchParams.get('approval')) || root;
      rulesCall(() => removeItem(at, sub));
      return sendJson(res, 200, changed(rulesView(s, ws), at));
    }
  }
  // prompts sent while a turn runs (sessions.js): A. the queue, sent as the next turn when this one ends with ok or
  // error; B. steer, read by the running turn before its next model call (queued as A when it cannot read them)
  //   POST   /api/sessions/:id/queue {content, display} → {mode:'queued', item} | {mode:'started', turnId} (no turn
  //          running); 409 err.queueFull (3 waiting), 409 err.queueCharacter (a character session)
  //   PATCH  /api/sessions/:id/queue/:qid {text} → {item}   the typed text only; 404 err.queueGone (already sent)
  //   DELETE /api/sessions/:id/queue/:qid → {ok}
  //   POST   /api/sessions/:id/queue/:qid/send → {turnId}    send it now; 409 err.turnRunning while a turn runs
  //   POST   /api/sessions/:id/queue/:qid/steer → {mode:'steer'|'desk'|'board'|'question', …, from: qid}   tell it
  //          to the running turn now (as POST /steer); it stays queued with 409 err.queueSteerNoTurn (no turn),
  //          err.queueSteerCannot (the turn takes no words mid-turn), err.queueSteerFiles (attachments, text-only way)
  //   POST   /api/sessions/:id/steer {content, display} → {mode:'steer', id} | {mode:'queued', item} | {mode:'started', turnId}
  const qm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/(queue|steer)(?:\/(q[0-9a-f]{6})(\/send|\/steer)?)?$/);
  if (qm) {
    const [, id, what, qid, sub] = qm;
    const started = (r) => sendJson(res, r.mode === 'started' ? 202 : 200, r);
    if (what === 'queue' && !qid && m === 'POST') {
      const receipt = store.gm?.inputReceipt(id, req);
      const body = await readJson(req);
      if (!store.runs.has(id)) await store.ensureModelReady(id);
      return started(store.enqueue(id, body, { uiLang: reqLang(req), receipt }));
    }
    if (what === 'steer' && !qid && m === 'POST') {
      const receipt = store.gm?.inputReceipt(id, req);
      const body = await readJson(req);
      if (!store.runs.has(id)) await store.ensureModelReady(id);
      return started(store.steer(id, body, { uiLang: reqLang(req), receipt }));
    }
    if (what === 'queue' && qid && !sub && m === 'PATCH') return sendJson(res, 200, store.editQueued(id, qid, await readJson(req, 256 * 1024)));
    if (what === 'queue' && qid && !sub && m === 'DELETE') return sendJson(res, 200, store.unqueue(id, qid));
    if (what === 'queue' && qid && sub === '/send' && m === 'POST') {
      await store.ensureModelReady(id);
      return sendJson(res, 202, store.sendQueued(id, qid, { uiLang: reqLang(req) }));
    }
    if (what === 'queue' && qid && sub === '/steer' && m === 'POST') return sendJson(res, 200, store.steerQueued(id, qid, { uiLang: reqLang(req) }));
  }
  // an AI's choice card (server/questions.js): the answer from the LOG
  //   POST /api/sessions/:id/question {id, answers?: {<question id>: {picked?, text?}}, notes?, chat?, skip?: true}
  //        → {ok, how}; 400 err.question.* (the card still waits), 404 err.question.gone (answered, or no such card)
  const am = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/question$/);
  if (am && m === 'POST') return sendJson(res, 200, store.answerQuestion(am[1], await readJson(req, 64 * 1024)));
  // one waiting item in full, for its card in GameMaster's chat (web/js/gm-cards.js; sessions.js pendingDetail)
  //   GET /api/sessions/:id/pending/:item → { session, pending, request }; 404 when it no longer waits
  const pdm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/pending\/([\w.:%-]{1,200})$/);
  if (pdm && m === 'GET') {
    const d = store.pendingDetail(pdm[1], decodeURIComponent(pdm[2]));
    return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: 'it no longer waits' });
  }
  // a LAB run (server/lab/host.js; docs/internal/lab-mode.md). Refusals of the LAB (LabError: a status and a key
  // err.lab.<code>) answer as they are
  //   POST /api/sessions/:id/lab {goal, track, scope: {approved: true, …}, models?, localModels?, refuters?}
  //        → 202 {turnId}; 409 err.lab.scopeNotApproved, 400 err.lab.prodPort / keyFile / badBudget / …
  //   GET  /api/sessions/:id/lab?run=                 → { lab } (the running one, or the newest, or run=; null: none)
  //   POST /api/sessions/:id/lab/stop                 → { stopped, run }  the LAB ends after its branches stop
  //   POST /api/sessions/:id/lab/branches/:branchId/stop → { stopped, run, branch } stop one running branch
  //   POST /api/sessions/:id/lab/adopt {run?, branch?} → { status, branch, files } (optimize; the best branch by default)
  //   GET  /api/sessions/:id/lab/report?run=&format=md|json|vdp → Markdown, JSON, or VDP bundle download (masked)
  //   GET  /api/sessions/:id/lab/evidence/:evId/image?run=  → PNG/JPEG image for gui_screenshot evidence (non-sensitive)
  const lbImg = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/lab\/evidence\/([A-Za-z0-9_-]{1,64})\/image$/);
  if (lbImg && m === 'GET' && store.lab) {
    const [, id, evId] = lbImg;
    const s = store.get(id);
    const img = store.lab.evidenceImage(s.id, url.searchParams.get('run') || null, evId);
    if (!img) return sendJson(res, 404, { error: 'evidence image not found' });
    res.writeHead(200, {
      'Content-Type': img.mimeType,
      'Content-Length': String(img.bytes.length),
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    return res.end(img.bytes);
  }
  const lbStop = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/lab\/branches\/([\w-]{1,40})\/stop$/);
  if (lbStop && m === 'POST' && store.lab) {
    const [, id, branchId] = lbStop;
    const s = store.get(id);
    try {
      return sendJson(res, 200, store.lab.stopBranch(s.id, branchId, { sessionId: s.id }));
    } catch (err) {
      throw err instanceof HttpError ? err : new HttpError(err.status || 400, err.message, err.key || null, err.vars || null);
    }
  }
  const lb = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/lab(?:\/(stop|adopt|report|meta))?$/);
  if (lb && store.lab) {
    const [, id, sub] = lb;
    const labCall = (fn) => {
      try {
        return fn();
      } catch (err) {
        throw err instanceof HttpError ? err : new HttpError(err.status || 400, err.message, err.key || null, err.vars || null);
      }
    };
    const s = store.get(id);
    if (!sub && m === 'POST') {
      const rawBody = await readJson(req, 64 * 1024);
      const { taster: _ignoredTaster, ...body } = rawBody && typeof rawBody === 'object' ? rawBody : {};
      if (!store.runs.has(id)) await store.ensureModelReady(id);
      return sendJson(res, 202, labCall(() => store.startLab(id, body, { uiLang: reqLang(req) })));
    }
    if (!sub && m === 'GET') return sendJson(res, 200, { lab: store.lab.view(s.id, url.searchParams.get('run') || null) });
    if (sub === 'stop' && m === 'POST') return sendJson(res, 200, labCall(() => store.lab.stop(s.id)));
    if (sub === 'adopt' && m === 'POST') {
      const body = await readJson(req, 4096);
      return sendJson(res, 200, labCall(() => store.lab.adopt(s.id, typeof body.run === 'string' ? body.run : null, typeof body.branch === 'string' ? body.branch : null)));
    }
    if (sub === 'meta' && m === 'GET') {
      return sendJson(res, 200, { meta: labCall(() => store.lab.meta(s.id, url.searchParams.get('run') || null)) });
    }
    if (sub === 'report' && m === 'GET') {
      const r = labCall(() => store.lab.report(s.id, url.searchParams.get('run') || null, url.searchParams.get('format') || 'md'));
      if (r.format === 'vdp') {
        const safeId = /^[A-Za-z0-9_-]{1,32}$/.test(String(r.runId || '')) ? r.runId : 'report';
        const payload = JSON.stringify(r.body, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="lab-${safeId}-vdp.json"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        return res.end(payload);
      }
      if (r.format === 'json') return sendJson(res, 200, r.body);
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      return res.end(r.body);
    }
  }
  // lean=1 (the session, its older turns, the running turn's replay): without what the LOG shows only when a row is
  // opened (sessions.js leanEvents); a left-out output: GET …/output?turn=<turn id>&tool=<tool call id> → {output}
  // GET …/diff?turn=<turn id>&tool=<tool call id> → the file change that call made, as lines (server/diffs.js)
  const sm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})(?:\/(turn|message|turns|stream|abort|stop|context|output|diff))?$/);
  if (sm) {
    const [, id, sub] = sm;
    const lean = url.searchParams.get('lean') === '1';
    if (!sub && m === 'GET') {
      await store.saved(id); // (a turn's end on its way to disk: answered once it is there)
      return sendJson(res, 200, store.detail(id, { last: Number(url.searchParams.get('last')) || 0, lean }));
    }
    if (sub === 'turns' && m === 'GET') return sendJson(res, 200, store.turns(id, { before: Number(url.searchParams.get('before')) || 0, limit: Number(url.searchParams.get('limit')) || 8, lean }));
    if (sub === 'output' && m === 'GET') return sendJson(res, 200, store.output(id, url.searchParams.get('turn') || '', url.searchParams.get('tool') || ''));
    if (sub === 'diff' && m === 'GET') return sendJson(res, 200, store.diff(id, url.searchParams.get('turn') || '', url.searchParams.get('tool') || ''));
    if (!sub && m === 'PATCH') return sendJson(res, 200, store.patch(id, await readJson(req, 64 * 1024)));
    if (!sub && m === 'DELETE') {
      store.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if ((sub === 'turn' || sub === 'message') && m === 'POST') {
      const s = store.get(id);
      if (s.kind === 'review') throw httpError(409, 'err.review.readOnly');
      const receipt = store.gm?.inputReceipt(id, req);
      const body = await readJson(req);
      await store.ensureModelReady(id);
      return sendJson(res, 202, store.startTurn(id, body, { uiLang: reqLang(req), receipt }));
    }
    if (sub === 'stream' && m === 'GET') return store.stream(id, Number(url.searchParams.get('from')) || 0, res, { gzip: acceptsGzip(req), lean, device: url.searchParams.get('device') });
    if (sub === 'context' && m === 'GET') return sendJson(res, 200, store.context(id, { uiLang: reqLang(req) }));
    if ((sub === 'abort' || sub === 'stop') && m === 'POST') return sendJson(res, 200, { aborted: store.abort(id, null, { user: true }) });
  }
  return NEXT;
}
