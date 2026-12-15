// Only the live session and turn can grant unattended access. Any required
// decision belongs to the page and cannot be supplied by model arguments.
import { prepare, disclosure } from './tools.js';
import { discover, catalogSize, paperPrefixes } from './catalog.js';
import { budgeted, pageResult } from './local.js';
import { Library } from './library.js';
import { Request } from './request.js';
import { readNetwork, searchNetwork } from './reader.js';
import { codeOf, diagnosticOf, fail, hash, id, VERSION } from './policy.js';
import { defaultWebProvider, webProvider } from './web.js';
import { publicRequest, sharePreview, statusOnly } from './share.js';

const ERROR = (status) => ({ status, network: false });
const known = new Set(['docs.python.org', 'developer.mozilla.org', 'dom.spec.whatwg.org', 'api.crossref.org', 'doi.org',
  'wiby.me', new URL(defaultWebProvider().endpoint).hostname]);
const eligible = (session) => session && !session.partner && (!session.kind || session.kind === 'gm');
const canNetwork = (mode) => ['ask', 'edit', 'full'].includes(mode);
const rank = (mode) => ['read', 'ask', 'edit', 'full'].indexOf(mode);
const DECISION_MS = 90000;
// Leave time to serialize a reply within a 30 s call. The caller's decisions have separate clocks.
const PUBLIC_CALL_MS = 30000 - 250;
const PROJECTED = Symbol('bounded search result');
// Bind an in-memory HTTP row to its exact result and ASK preview, outside both wire formats.
const readAudits = new WeakMap();
function preview(plan, response) {
  const projection = sharePreview(plan, response);
  const audit = readAudits.get(response);
  if (audit && projection.status === 'local_only') {
    // An empty match and an unshareable passage must look alike, even in the local log.
    const changed = response.source.url && response.source.url !== plan.url;
    audit.row.shareReason = audit.rule || (changed ? 'source_changed' : 'no_passage');
  } else if (audit && projection.items) {
    readAudits.set(projection, audit);
  }
  return projection;
}

const validChoice = (body, allowed) => Object.keys(body).every((key) => ['action', 'session', 'ticket'].includes(key) ||
  (allowed.includes(key) && typeof body[key] === 'boolean'));
// Share the original session limits. A running AI turn can never consume the screen's half.
const atCapacity = (state, actor, pending) => {
  const limit = pending ? 8 : 4;
  const all = pending ? state.pending : state.active;
  if (all.size >= limit) return true;
  if (!actor && !state.turn) return false;
  return [...all.values()].filter((entry) => !!entry.actor === !!actor).length >= limit / 2;
};

// Only locally authored catalog facts can bypass the shared network projection.
export function forModel(result) {
  if (['docs', 'python', 'http'].includes(result.scope) && result.network === false && result.items) {
    return { status: result.status, scope: result.scope, version: result.version, ...(result.suggested ? { suggested: true } : {}),
      items: result.items.map(({ id, name, url, lang }) => ({ id, name, url, lang, verified_body: false })) };
  }
  if (!result.items && !result.hits && !result.source) return statusOnly(result);
  // Never echo match counts, per-hit references or a content-dependent success status.
  return { status: 'local_only', network: result.network };
}

export class SearchHost {
  constructor(store, resources = {}) {
    this.store = store;
    this.resources = resources;
    this.now = resources.now || Date.now;
    this.pool = { bytes: 0 };
    this.sessions = new Map();
    this.enabledDuring = new WeakSet();
    this.reviews = new WeakMap();
  }

  eligible(session) {
    return !!eligible(session) && this.store.sessions.get(session.id) === session;
  }

  // Invalidate approvals immediately, even if the user switches back before
  // the next status poll. The next turn can still use the session preference.
  changed(session) {
    const state = this.sessions.get(session.id);
    if (!state) return;
    if (!this.eligible(session) || state.session !== session || state.workspace !== session.workspace) {
      this.forget(session.id);
      return;
    }
    if (state.modelRef !== session.modelRef) {
      this.stop(state, 'confirmation_expired');
      state.modelRef = session.modelRef;
    } else if (rank(session.permission) < rank(state.permission)) {
      state.permissionVersion++;
      const reason = canNetwork(session.permission) ? 'confirmation_expired' : 'read_mode_denied';
      for (const p of state.pending.values()) if (p.plan.network) p.end(ERROR(reason));
      for (const ac of state.active.keys()) ac.abort();
    }
    state.permission = session.permission;
  }

  state(session) {
    if (!this.eligible(session)) fail('session_unavailable');
    let state = this.sessions.get(session.id);
    if (state && (state.session !== session || state.workspace !== session.workspace)) {
      this.forget(session.id);
      state = null;
    }
    if (state && state.modelRef !== session.modelRef) {
      this.changed(session);
    }
    if (!state) {
      state = {
        session, workspace: session.workspace, modelRef: session.modelRef, library: new Library(this.pool, this.now),
        enabled: session.searchEnabled !== false, permission: session.permission, permissionVersion: 0, webVersion: 0,
        web: session.searchWebOff === true ? null : defaultWebProvider(),
        pending: new Map(), active: new Map(), flights: new Map(), audit: [], turn: null,
      };
      this.sessions.set(session.id, state);
    }
    return state;
  }

  stop(state, reason, aiOnly = false) {
    for (const p of state.pending.values()) if (!aiOnly || p.actor) p.end(ERROR(reason));
    for (const [ac, entry] of state.active) if (!aiOnly || entry.actor) ac.abort();
    state.turn?.dispose();
  }

  forget(sessionId) {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    this.sessions.delete(sessionId);
    this.stop(state, 'session_unavailable');
    state.library.clear();
    state.audit.length = 0;
  }

  mode(state) {
    let mode = state.session.permission;
    if (!canNetwork(mode)) return 'read';
    const run = this.store.runs?.get(state.session.id);
    for (const cap of new Set([state.turn?.mode, run?.searchMode])) {
      if (cap == null) continue;
      const value = cap();
      if (!canNetwork(value)) return 'read';
      if (rank(value) < rank(mode)) mode = value;
    }
    return mode;
  }

  check(state, actor, network = false) {
    const s = state.session;
    if (this.sessions.get(s.id) !== state || this.store.sessions.get(s.id) !== s ||
        !eligible(s) || s.workspace !== state.workspace) fail('session_unavailable');
    if (state.modelRef !== s.modelRef || (actor && (!state.enabled || state.turn !== actor || actor.signal.aborted || actor.over()))) fail('confirmation_expired');
    if (network && !canNetwork(this.mode(state))) fail('read_mode_denied');
  }

  // Called from the page route only, after the app's page pass, origin and loopback checks.
  async page(session, body, clientSignal, browser = null) {
    try {
      if (body.session != null && body.session !== session?.id) fail('session_unavailable');
      if (body.action === 'pending' && this.eligible(session) && !this.sessions.has(session.id)) {
        return { status: 'ok', count: 0, enabled: session.searchEnabled !== false, gm: session.kind === 'gm' };
      }
      const state = this.state(session);
      this.check(state);
      let notices;
      if (body.action === 'pending' || body.action === 'status') {
        notices = [];
        for (const pending of state.pending.values()) {
          try {
            this.checkDecision(state, pending);
            if (!pending.notice.share || pending.browser === browser) notices.push(pending.notice);
          }
          catch (err) { pending.end(ERROR(codeOf(err))); }
        }
      }
      switch (body.action) {
        case 'pending':
          return { status: 'ok', count: notices.length, enabled: state.enabled, gm: session.kind === 'gm' };
        case 'status': {
          const mode = this.mode(state);
          return {
            status: 'ok', enabled: state.enabled, mode, readOnly: !canNetwork(mode), count: catalogSize,
            version: VERSION, paperPrefixes, pending: notices,
            webProvider: state.web || null,
            library: state.library.list(), audit: state.audit.slice(-40).reverse(),
          };
        }
        case 'webProvider': {
          const web = webProvider(body);
          this.check(state, null, !!web);
          // Never let a ticket approved for an earlier configuration survive a change in another tab.
          for (const pending of state.pending.values()) {
            if (pending.plan.web) pending.end(ERROR('confirmation_expired'));
          }
          for (const [ac, entry] of state.active) if (entry.web) ac.abort();
          state.webVersion++;
          state.web = web;
          // Persist opt-outs only, never provider endpoints, credentials or tickets.
          if ((session.searchWebOff === true) !== (web === null)) {
            if (web) delete session.searchWebOff;
            else session.searchWebOff = true;
            this.store.save?.(session, true);
          }
          return { status: web ? 'web_configured' : 'web_disabled', webProvider: web };
        }
        case 'tools':
          if (typeof body.enabled !== 'boolean') fail('invalid_input');
          if (body.enabled && !canNetwork(this.mode(state))) fail('read_mode_denied');
          if (body.enabled !== state.enabled) {
            state.enabled = body.enabled;
            if (state.enabled) {
              delete session.searchEnabled;
              const running = this.store.runs?.get(session.id);
              if (running) this.enabledDuring.add(running);
            } else {
              session.searchEnabled = false;
              this.stop(state, 'cancelled', true);
            }
            this.store.save?.(session, true);
          }
          return { status: 'ok', enabled: state.enabled };
        case 'clear':
          this.stop(state, 'cancelled');
          state.library.clear();
          return { status: 'cleared' };
        case 'invoke':
          return await this.invoke(state, null, body.tool, body.args || {}, clientSignal);
        case 'decide':
          return await this.decide(state, body, clientSignal, browser);
        default:
          fail('invalid_input');
      }
    } catch (e) { return ERROR(codeOf(e)); }
  }

  async model(state, actor, tool, args, signal, started = this.now()) {
    if (!actor) return ERROR('confirmation_expired');
    try {
      this.check(state, actor);
      const result = await this.invoke(state, actor, tool, args, signal, started);
      this.check(state, actor);
      if (signal?.aborted) fail('cancelled');
      // A provider cannot attest to its own approval or choose the delivery channel.
      const reviewed = result[PROJECTED];
      if (reviewed) {
        this.checkDecision(state, reviewed);
        this.reviews.set(reviewed.projection, reviewed);
        return reviewed.projection;
      }
      return budgeted(forModel(result), args?.budget);
    } catch (e) { return ERROR(codeOf(e)); }
  }

  delivery(state, actor, result) {
    const review = this.reviews.get(result);
    if (!review) return result;
    try {
      if (actor !== review.actor) fail('confirmation_expired');
      this.checkDecision(state, review);
      return result;
    } catch (err) { return ERROR(codeOf(err)); }
  }

  async invoke(state, actor, tool, args, signal, started) {
    const plan = prepare(tool, args, state.web);
    this.check(state, actor, plan.network);
    if (signal?.aborted) fail('cancelled');
    if (!plan.network && (!actor || tool === 'search')) {
      const result = tool === 'search' ? discover(plan.args) : state.library.lookup(tool, plan.args);
      return pageResult({ ...result, ...(tool !== 'search' ? { untrusted: true } : {}), network: false });
    }
    if (actor && plan.network && publicRequest(plan, args) && ['builtin', 'mcp', 'gm'].includes(actor.kind)) {
      const access = this.access(state, actor, plan, signal);
      if (access.mode === 'edit' || access.mode === 'full') {
        const response = await this.network(state, access, plan, undefined, started);
        const projection = preview(plan, response);
        if (!projection.items) return projection;
        // Retain only the policy binding, never the query, URL arguments or raw response.
        return { [PROJECTED]: { ...access, plan: { network: true, web: plan.web }, projection,
          expires: this.now() + DECISION_MS } };
      }
    }
    if (atCapacity(state, actor, true) || (plan.network && atCapacity(state, actor, false))) fail('busy');
    let finish;
    const waiting = actor ? new Promise((resolve) => { finish = resolve; }) : null;
    const details = plan.network ? disclosure(plan) : { local: true, tool };
    if (details.urls) details.urls = Object.freeze([...details.urls]);
    const notice = this.prompt(state, { actor, plan, signal: actor ? signal : null, finish }, details);
    return waiting || { status: 'confirmation_required', notice, network: false, sent_query: false };
  }

  access(state, actor, plan, signal) {
    return { actor, plan, signal, mode: this.mode(state),
      webVersion: state.webVersion, permissionVersion: state.permissionVersion };
  }

  // The page receives a read-only view. Decisions supply only the one-time
  // ticket and a choice, never replacement input, output or caller identity.
  prompt(state, { actor, plan, signal, finish, projection, browser }, details) {
    const ticket = id(), expires = this.now() + DECISION_MS;
    const notice = Object.freeze({ ticket, expires, ...details, actor: actor?.kind || 'page' });
    const abandon = () => pending.end(ERROR('cancelled'));
    const timer = setTimeout(() => pending.end(ERROR('confirmation_expired')), DECISION_MS);
    timer.unref();
    const pending = {
      ...this.access(state, actor, plan, signal), notice, expires, finish, projection, browser,
      detach: () => {
        state.pending.delete(ticket);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abandon);
        actor?.signal.removeEventListener('abort', abandon);
      },
      end: (answer) => {
        pending.detach();
        finish?.(answer);
      },
    };
    state.pending.set(ticket, pending);
    signal?.addEventListener('abort', abandon, { once: true });
    actor?.signal.addEventListener('abort', abandon, { once: true });
    return notice;
  }

  checkPolicy(state, access) {
    const { plan, actor, mode } = access;
    this.check(state, actor, plan.network);
    if ((plan.web && (plan.web !== state.web || state.webVersion !== access.webVersion)) ||
        (plan.network && (state.permissionVersion !== access.permissionVersion ||
          rank(this.mode(state)) < rank(mode)))) fail('confirmation_expired');
  }

  checkDecision(state, pending, signal) {
    this.checkPolicy(state, pending);
    if (signal?.aborted || pending.signal?.aborted) fail('cancelled');
    if (pending.expires <= this.now()) fail('confirmation_expired');
  }

  finishNetwork(state, pending, response, browser) {
    const { actor, plan, signal, finish } = pending;
    if (!actor) return;
    try {
      if (response.status !== 'ok') return pending.end(statusOnly(response));
      this.checkPolicy(state, pending);
      if (signal?.aborted) fail('cancelled');
      const projection = preview(plan, response);
      if (!projection.items) return pending.end(projection);
      if (atCapacity(state, actor, true)) fail('busy');
      // Do not carry the query, page body or save permission into the second decision.
      this.prompt(state, { actor, plan: { network: true, web: plan.web }, signal, finish, projection, browser },
        { tool: plan.name, share: true, items: projection.items });
    } catch (err) { pending.end(ERROR(codeOf(err))); }
  }

  decideShare(state, pending, body, signal) {
    try {
      this.checkDecision(state, pending, signal);
      if (typeof body.allowShare !== 'boolean' || !validChoice(body, ['allowShare'])) fail('declined');
      if (!body.allowShare) {
        const audit = readAudits.get(pending.projection);
        // A shared GET cannot be labelled declined if a different reader accepted or cancelled.
        if (audit && ++audit.declined === audit.readers) audit.row.shareReason = 'declined';
        pending.end({ status: 'local_only', network: pending.projection.network });
        return { status: 'local_only' };
      }
      const { actor, plan, signal: caller, mode, permissionVersion, webVersion, projection, expires } = pending;
      pending.end({ [PROJECTED]: { actor, plan, signal: caller, mode, permissionVersion, webVersion, projection, expires } });
      return { status: 'ok', shared: true };
    } catch (err) {
      pending.end(ERROR(codeOf(err)));
      throw err;
    }
  }

  async decide(state, body, signal, browser) {
    const pending = state.pending.get(body.ticket);
    if (!pending || (pending.notice.share && pending.browser !== browser)) fail('confirmation_expired');
    pending.detach();
    const { notice } = pending;
    if (notice.share) return this.decideShare(state, pending, body, signal);
    if (notice.local) {
      let confirmed = false;
      try {
        this.checkDecision(state, pending, signal);
        if (body.allowLocal !== true || !validChoice(body, ['allowLocal'])) fail('declined');
        confirmed = true;
        return pageResult({ ...state.library.lookup(pending.plan.name, pending.plan.args), untrusted: true, network: false });
      } finally {
        // The result, including a missing reference or no matches, belongs to the confirming page alone.
        pending.end(ERROR(confirmed ? 'local_only' : 'declined'));
      }
    }
    const temporary = notice.save && body.transient === true && body.allowSave !== true;
    const plan = temporary
      ? { ...pending.plan, args: { ...pending.plan.args, save: 'none' } }
      : pending.plan;
    let response;
    try {
      this.checkDecision(state, pending, signal);
      if (body.allowNetwork !== true || !validChoice(body, ['allowNetwork', 'allowSave', 'transient', 'allowLocal']) ||
          body.allowLocal || (body.transient && body.allowSave) || (notice.save && !temporary && body.allowSave !== true)) {
        fail(plan.query ? 'query_not_sent' : 'declined');
      }
      response = await this.network(state, pending, plan, signal);
    } catch (err) {
      response = { ...ERROR(codeOf(err)), requests: 0 };
      if (plan.query) response.sent_query = false;
    }
    // A call that started with a card always keeps the explicit sharing step,
    // even if the user raised the session permission while the card was open.
    this.finishNetwork(state, pending, response, browser);
    return response;
  }

  async network(state, access, plan, signal, started = this.now()) {
    const { actor } = access;
    const ac = new AbortController();
    const cancel = () => ac.abort();
    const signals = [signal, access.signal, actor?.signal].filter(Boolean);
    let response, timer;
    const interactive = !!actor && ((plan.name === 'search' && plan.web === defaultWebProvider()) ||
      (plan.name === 'read' && (!plan.args.save || plan.args.save === 'none')));
    const deadline = Math.min(this.now() + plan.ttl, interactive ? started + PUBLIC_CALL_MS : Infinity);
    const expired = () => ac.signal.reason === 'timeout' || this.now() >= deadline;
    try {
      this.checkPolicy(state, access);
      if (signals.some((s) => s.aborted)) fail('cancelled');
      if (atCapacity(state, actor, false)) fail('busy');
      for (const s of signals) s.addEventListener('abort', cancel, { once: true });
      state.active.set(ac, { actor, web: plan.web });
      if (expired()) fail('timeout');
      timer = setTimeout(() => ac.abort('timeout'), deadline - this.now());
      response = await this.approved(state, access, plan, ac.signal, deadline, interactive);
      if (ac.signal.aborted || expired()) response = { status: expired() ? 'timeout' : 'cancelled',
        network: response.network, requests: response.requests };
      else this.checkPolicy(state, access);
    } catch (e) {
      const status = expired() ? 'timeout' : codeOf(e);
      response = { status, network: !!response?.network, requests: response?.requests || 0 };
      if (plan.query && !response.network) response.sent_query = false;
    } finally {
      clearTimeout(timer);
      for (const s of signals) s.removeEventListener('abort', cancel);
      state.active.delete(ac);
    }
    return response;
  }

  // Only combine identical reads in the same session, turn, permission and delivery channel.
  // No result or query is retained here after completion. Cancelling one subscriber cannot cancel another.
  async approved(state, access, plan, signal, deadline, interactive) {
    const { actor, mode, permissionVersion } = access;
    const { args } = plan;
    const key = plan.name === 'read' && !args.latest
      ? hash(JSON.stringify([actor?.kind, mode, permissionVersion, plan.url, plan.fragment, args.q, args.mode, args.related, args.save])) : null;
    // Only reads share a flight. Keep each standard search's policy with its own HTTP row.
    const excerptRules = plan.name === 'search' && plan.web === defaultWebProvider() ? [] : null;
    let indexRow;
    let flight = key && state.flights.get(key);
    if (!flight || flight.actor !== actor || flight.ctl.signal.aborted) {
      const ctl = new AbortController();
      const guard = () => this.checkPolicy(state, access);
      const readAudit = plan.name === 'read' && (!args.save || args.save === 'none') ? { readers: 0, declined: 0 } : null;
      const audit = ({ host, type }) => {
        const row = { host: known.has(host) ? host : null, type: plan.web ? 'web' : type, tool: plan.name, at: this.now() };
        if (excerptRules && type === 'api') indexRow = row;
        if (readAudit && type === 'page') readAudit.row = row;
        state.audit.push(row);
        if (state.audit.length > 100) state.audit.shift();
        return (status, bytes, diagnostic) => Object.assign(row, { status, bytes, ms: Math.max(0, this.now() - row.at) },
          diagnostic ? { diagnostic } : {});
      };
      const request = new Request({ ...this.resources, now: this.now, host: plan.host, path: plan.path, deadline, interactive,
        signal: ctl.signal, guard, audit, excerptRules, readAudit, library: state.library });
      flight = { actor, ctl, request, users: 0 };
      if (key) state.flights.set(key, flight);
      flight.result = this.execute(plan, request, state.library).finally(() => {
        if (key && state.flights.get(key) === flight) state.flights.delete(key);
      });
    }
    flight.users++;
    const { readAudit } = flight.request;
    if (readAudit) readAudit.readers++;
    let abort, detached = false;
    const release = () => {
      if (detached) return;
      detached = true;
      if (--flight.users === 0) {
        if (key && state.flights.get(key) === flight) state.flights.delete(key);
        flight.ctl.abort(signal.reason);
      }
    };
    try {
      const stopped = new Promise((resolve) => {
        abort = () => {
          release();
          const { requests } = flight.request;
          resolve({ status: 'cancelled', network: requests > 0, requests });
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
      const result = await Promise.race([flight.result, stopped]);
      if (indexRow?.status === 'ok' && result.status === 'ok' && excerptRules.length) {
        indexRow.excerptRules = Object.freeze(excerptRules);
        if (flight.request.excerptTagRules) indexRow.excerptTagRules = flight.request.excerptTagRules;
      }
      // The page GET and the later public-content check have separate outcomes.
      if (!signal.aborted && result.status === 'not_public' && readAudit?.row && readAudit.publicCheck) {
        readAudit.row.publicCheck = readAudit.publicCheck;
      }
      if (interactive && !signal.aborted && readAudit?.row?.status === 'ok') {
        if (result.status === 'ok' && result.source) readAudits.set(result, readAudit);
        else if (result.status === 'use_denied') readAudit.row.shareReason = 'site_rule';
        else if (result.status === 'redirect_denied') readAudit.row.shareReason = 'redirect_denied';
        else if (result.status === 'empty_document') readAudit.row.shareReason = 'no_passage';
      }
      return result;
    } finally {
      signal.removeEventListener('abort', abort);
      release();
    }
  }

  async execute(plan, request, library) {
    let result;
    try {
      result = plan.name === 'search' ? await searchNetwork(plan, request) : await readNetwork(plan, request, library);
      request.check();
    } catch (err) {
      result = { status: codeOf(err) };
      const diagnostic = diagnosticOf(err);
      if (diagnostic) result.diagnostic = diagnostic;
    }
    if (result.status === 'rate_limited' || result.reasons?.includes('rate_limited')) {
      result.retryAt = request.queue.retryAt?.(request.host);
    }
    return pageResult({ ...result, network: request.requests > 0, requests: request.requests });
  }
}

const instances = new WeakMap();
export function searchHost(store) {
  if (!instances.has(store)) instances.set(store, new SearchHost(store));
  return instances.get(store);
}
