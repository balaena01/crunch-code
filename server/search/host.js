// Network confirmation is local to the page. A model cannot manufacture or answer one.
import { prepare, disclosure } from './tools.js';
import { discover, catalogSize, paperPrefixes } from './catalog.js';
import { budgeted, pageResult } from './local.js';
import { Library } from './library.js';
import { Request } from './request.js';
import { readNetwork, searchNetwork } from './reader.js';
import { codeOf, fail, hash, id, VERSION } from './policy.js';

const ERROR = (status) => ({ status, network: false });
const known = new Set(['docs.python.org', 'developer.mozilla.org', 'dom.spec.whatwg.org', 'api.crossref.org', 'doi.org']);
const eligible = (session) => session && !session.partner && (!session.kind || session.kind === 'gm');
const canNetwork = (mode) => ['ask', 'edit', 'full'].includes(mode);
// Share the original session limits. A running AI turn can never consume the screen's half.
const atCapacity = (state, actor, pending) => {
  const limit = pending ? 8 : 4;
  const all = pending ? state.pending : state.active;
  if (all.size >= limit) return true;
  if (!actor && !state.turn) return false;
  return [...all.values()].filter((entry) => !!entry.actor === !!actor).length >= limit / 2;
};

// No origin grants model retention of excerpts in B. Only locally authored catalog facts cross this boundary.
export function forModel(result) {
  if (result.scope && result.network === false && result.scope !== 'crossref' && result.items) {
    return { status: result.status, scope: result.scope, version: result.version, ...(result.suggested ? { suggested: true } : {}),
      items: result.items.map(({ id, name, url, lang }) => ({ id, name, url, lang, verified_body: false })) };
  }
  const { status, collection, ref, network } = result;
  if (!result.items && !result.hits && !result.source) return { status, network };
  // Never echo match counts, per-hit references or a content-dependent success status.
  return { status: 'local_only', network, ...(collection ? { collection, ref } : {}) };
}

export class SearchHost {
  constructor(store, resources = {}) {
    this.store = store;
    this.resources = resources;
    this.now = resources.now || Date.now;
    this.pool = { bytes: 0 };
    this.sessions = new Map();
  }

  state(session) {
    if (!eligible(session) || this.store.sessions.get(session.id) !== session) fail('session_unavailable');
    let state = this.sessions.get(session.id);
    if (state && (state.session !== session || state.workspace !== session.workspace)) {
      this.forget(session.id);
      state = null;
    }
    if (state && state.modelRef !== session.modelRef) {
      this.stop(state, 'confirmation_expired');
      state.modelRef = session.modelRef;
      state.enabled = false;
    }
    if (!state) {
      state = {
        session, workspace: session.workspace, modelRef: session.modelRef, library: new Library(this.pool, this.now),
        enabled: false, pending: new Map(), active: new Map(), flights: new Map(), audit: [], turn: null,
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
    if (!canNetwork(state.session.permission)) return 'read';
    return state.turn?.mode?.() || this.store.runs?.get(state.session.id)?.searchMode?.() || state.session.permission;
  }

  check(state, actor, network = false) {
    const s = state.session;
    if (this.sessions.get(s.id) !== state || this.store.sessions.get(s.id) !== s ||
        !eligible(s) || s.workspace !== state.workspace) fail('session_unavailable');
    if (state.modelRef !== s.modelRef || (actor && (!state.enabled || state.turn !== actor || actor.signal.aborted || actor.over()))) fail('confirmation_expired');
    if (network && !canNetwork(this.mode(state))) fail('read_mode_denied');
  }

  // Called from the page route only, after the app's page pass, origin and loopback checks.
  async page(session, body, clientSignal) {
    try {
      if (body.action === 'pending' && eligible(session) && this.store.sessions.get(session.id) === session && !this.sessions.has(session.id)) {
        return { status: 'ok', count: 0, enabled: false, gm: session.kind === 'gm' };
      }
      const state = this.state(session);
      this.check(state);
      switch (body.action) {
        case 'pending':
          return { status: 'ok', count: state.pending.size, enabled: state.enabled, gm: session.kind === 'gm' };
        case 'status':
          return {
            status: 'ok', enabled: state.enabled, readOnly: !canNetwork(this.mode(state)), count: catalogSize,
            version: VERSION, paperPrefixes, pending: [...state.pending.values()].map((p) => p.notice),
            library: state.library.list(), audit: state.audit.slice(-40).reverse(),
          };
        case 'tools':
          if (typeof body.enabled !== 'boolean') fail('invalid_input');
          if (body.enabled && !canNetwork(this.mode(state))) fail('read_mode_denied');
          state.enabled = body.enabled;
          if (!state.enabled) this.stop(state, 'cancelled', true);
          return { status: 'ok', enabled: state.enabled };
        case 'clear':
          this.stop(state, 'cancelled');
          state.library.clear();
          return { status: 'cleared' };
        case 'invoke':
          return await this.invoke(state, null, body.tool, body.args || {}, clientSignal);
        case 'decide':
          return await this.decide(state, body, clientSignal);
        default:
          fail('invalid_input');
      }
    } catch (e) { return ERROR(codeOf(e)); }
  }

  async model(state, actor, tool, args, signal) {
    if (!actor) return ERROR('confirmation_expired');
    try {
      this.check(state, actor);
      const result = await this.invoke(state, actor, tool, args, signal);
      this.check(state, actor);
      return budgeted(forModel(result), args?.budget);
    } catch (e) { return ERROR(codeOf(e)); }
  }

  async invoke(state, actor, tool, args, signal) {
    const plan = prepare(tool, args);
    this.check(state, actor, plan.network);
    if (signal?.aborted) fail('cancelled');
    if (!plan.network && (!actor || tool === 'search')) {
      const result = tool === 'search' ? discover(plan.args) : state.library.lookup(tool, plan.args);
      return pageResult({ ...result, ...(tool !== 'search' ? { untrusted: true } : {}), network: false });
    }
    if (atCapacity(state, actor, true) || (plan.network && atCapacity(state, actor, false))) fail('busy');
    const ticket = id(), expires = this.now() + 90000;
    const notice = { ticket, expires, ...(plan.network ? disclosure(plan) : { local: true, tool }), actor: actor?.kind || 'page' };
    let finish;
    const waiting = actor ? new Promise((resolve) => { finish = resolve; }) : null;
    const abandon = () => pending.end(ERROR('cancelled'));
    const timer = setTimeout(() => pending.end(ERROR('confirmation_expired')), 90000);
    timer.unref();
    const pending = {
      actor, plan, notice, signal: actor ? signal : null,
      detach: () => {
        state.pending.delete(ticket);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abandon);
      },
      end: (answer) => {
        pending.detach();
        finish?.(answer);
      },
    };
    state.pending.set(ticket, pending);
    if (actor) signal?.addEventListener('abort', abandon, { once: true });
    return waiting || { status: 'confirmation_required', notice, network: false, sent_query: false };
  }

  async decide(state, body, signal) {
    const pending = state.pending.get(body.ticket);
    if (!pending) fail('confirmation_expired');
    pending.detach();
    const { actor, notice } = pending;
    if (notice.local) {
      let confirmed = false;
      try {
        if (notice.expires <= this.now()) fail('confirmation_expired');
        this.check(state, actor);
        if (signal?.aborted || pending.signal?.aborted) fail('cancelled');
        if (body.allowLocal !== true || body.allowNetwork || body.allowSave) fail('declined');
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
    const ac = new AbortController();
    const cancel = () => ac.abort();
    const signals = [signal, pending.signal, actor?.signal].filter(Boolean);
    let response, timer;
    const started = this.now();
    try {
      if (notice.expires <= started) fail('confirmation_expired');
      if (body.allowNetwork !== true || (notice.save && !temporary && body.allowSave !== true)) {
        fail(plan.query ? 'query_not_sent' : 'declined');
      }
      if (atCapacity(state, actor, false)) fail('busy');
      this.check(state, actor, true);
      if (signals.some((s) => s.aborted)) fail('cancelled');
      for (const s of signals) s.addEventListener('abort', cancel, { once: true });
      state.active.set(ac, { actor });
      timer = setTimeout(cancel, plan.ttl);
      response = await this.approved(state, actor, plan, ac.signal);
      if (ac.signal.aborted) response = { status: this.now() - started >= plan.ttl ? 'timeout' : 'cancelled',
        network: response.network, requests: response.requests };
      else this.check(state, actor, true);
    } catch (e) {
      const status = this.now() - started >= plan.ttl ? 'timeout' : codeOf(e);
      response = { status, network: !!response?.network, requests: response?.requests || 0 };
      if (plan.query && !response.network) response.sent_query = false;
    } finally {
      clearTimeout(timer);
      for (const s of signals) s.removeEventListener('abort', cancel);
      state.active.delete(ac);
      pending.end(response);
    }
    return response;
  }

  // Only combine identical, individually confirmed reads in the same session, turn and delivery channel.
  // No result or query is retained here after completion. Cancelling one subscriber cannot cancel another.
  async approved(state, actor, plan, signal) {
    const { args } = plan;
    const key = plan.name === 'read' && !args.latest
      ? hash(JSON.stringify([actor?.kind, plan.url, plan.fragment, args.q, args.mode, args.related, args.save])) : null;
    let flight = key && state.flights.get(key);
    if (!flight || flight.actor !== actor || flight.ctl.signal.aborted) {
      const ctl = new AbortController();
      const guard = () => this.check(state, actor, true);
      const audit = ({ host, type }) => {
        const row = { host: known.has(host) ? host : null, type, tool: plan.name, at: this.now() };
        state.audit.push(row);
        if (state.audit.length > 100) state.audit.shift();
        return (status, bytes) => Object.assign(row, { status, bytes, ms: Math.max(0, this.now() - row.at) });
      };
      const request = new Request({ ...this.resources, host: plan.host, path: plan.path, ttl: plan.ttl,
        signal: ctl.signal, guard, audit, library: state.library });
      flight = { actor, ctl, request, users: 0 };
      if (key) state.flights.set(key, flight);
      flight.result = this.execute(plan, request, state.library).finally(() => {
        if (key && state.flights.get(key) === flight) state.flights.delete(key);
      });
    }
    flight.users++;
    let abort, detached = false;
    const release = () => {
      if (detached) return;
      detached = true;
      if (--flight.users === 0) {
        if (key && state.flights.get(key) === flight) state.flights.delete(key);
        flight.ctl.abort();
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
      return await Promise.race([flight.result, stopped]);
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
    } catch (err) { result = { status: codeOf(err) }; }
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
