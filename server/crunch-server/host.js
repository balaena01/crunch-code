// CrunchServer (docs/internal/crunch-server.md): outside AI partners as models of Crunch Code. This ties the parts:
//   registry.js  the partners and their tokens (DATA_DIR/crunch-server.json, a key file)
//   relay.js     the mailboxes: each step's request of a session whose model is `crunchserver/<id>` waits there
//   api.js       what a partner calls (GET /v1/jobs/next, POST /v1/jobs/:id/events, …)
//   mcp.js       the same as MCP tools (POST /mcp)
//   listen.js    the doors the partners come in by (tailnet only)
//   home.js      each partner's own session, and the messages a partner sends on its own (setHome)
// For settings.js it gives the partners' models (models, resolve); for index.js runTurn the relay of a turn
// (relayFor); for the page (server/routes/crunch-server.js) the view and the changes. A resolved model carries its
// relay as a property that JSON does not see (model.relay), so the callers that run a model of our own loop (the
// CRUNCH summary, a RAID's planner) pass it on as they are.
import crypto from 'node:crypto';
import { PartnerRegistry, PROVIDER, PROVIDER_LABEL, DEFAULT_PORT } from './registry.js';
import { Relay } from './relay.js';
import { partnerApi } from './api.js';
import { Doors, NAME_PORT } from './listen.js';
import { partnerMcp } from './mcp.js';

const keyed = (key, vars, text) => Object.assign(new Error(text), { key, vars });

export class CrunchServer {
  // relayOpts: the relay's times (tests); doorOpts: { run, testListen, mainPort } for the doors (listen.js)
  constructor({ dataDir, port = DEFAULT_PORT, version = '', relayOpts = {}, doorOpts = {} } = {}) {
    this.registry = new PartnerRegistry({ dataDir, port });
    this.relay = new Relay({ registry: this.registry, ...relayOpts });
    this.doors = new Doors({ host: this, handler: (req, res, door) => this.api(req, res, door), ...doorOpts });
    this.api = partnerApi({ host: this, version, whois: (ip) => this.doors.whois(ip), extra: (req, res, ctx) => this.extra(req, res, ctx) });
    this.extras = [partnerMcp({ host: this, version })]; // (req, res, ctx) → true when answered: POST /mcp
    this.listeners = new Set(); // () → the page's view changed
    this.relay.onChange(() => this.changed());
    this.home = null; // the partners' own sessions (home.js PartnerHomes), set by index.js once the sessions are there
  }

  // index.js: the partners' own sessions; each partner gets its session now (server start), and on every change below
  setHome(home) {
    this.home = home;
    this.syncHomes();
  }

  syncHomes() {
    if (!this.home) return;
    try {
      this.home.sync();
    } catch (err) {
      console.warn(`  ! CrunchServer sessions: ${String((err && err.message) || err).slice(0, 200)}`);
    }
  }

  async extra(req, res, ctx) {
    for (const fn of this.extras) if (await fn(req, res, ctx)) return true;
    return false;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // told at most every 300 ms (a partner's every request changes "last seen")
  changed() {
    if (this.changeT) return;
    this.changeT = setTimeout(() => {
      this.changeT = null;
      for (const fn of this.listeners) {
        try {
          fn();
        } catch {
          /* the listener's own */
        }
      }
    }, 300);
    if (this.changeT.unref) this.changeT.unref();
  }

  // no way in for any partner: CrunchServer off, no partner yet, no Tailscale → a reason code, else null
  notReady() {
    if (this.doors.up()) return null;
    const ts = this.doors.state.tailscale;
    if (!this.doors.state.test && (!ts || !ts.found || !ts.running)) return 'noTailscale';
    return 'noDoor';
  }

  // a partner's model as it is ready now
  readiness(p) {
    if (!this.registry.on) return { ready: false, reason: 'crunchServerOff' };
    if (!p.enabled) return { ready: false, reason: 'partnerOff' };
    const why = this.notReady();
    return why ? { ready: false, reason: why } : { ready: true, reason: '' };
  }

  // settings.js models(): one model per partner, after the API models
  models() {
    return this.registry.ids().map((id) => {
      const p = this.registry.get(id);
      const r = this.readiness(p);
      return { ref: `${PROVIDER}/${id}`, provider: PROVIDER, providerLabel: PROVIDER_LABEL, id, label: p.label, vision: p.vision, efforts: null, ready: r.ready, reason: r.reason, partner: true, ...(p.context ? { context: p.context } : {}), status: this.relay.status(id) };
    });
  }

  // settings.js resolve('crunchserver/<id>') → the model, or null (a partner that was taken off)
  resolve(id, ref) {
    const p = this.registry.get(id);
    if (!p) return null;
    const r = this.readiness(p);
    const m = { ref, label: p.label, provider: PROVIDER, providerLabel: PROVIDER_LABEL, partner: id, model: id, vision: p.vision, efforts: null, ready: r.ready, reason: r.reason, ...(p.context ? { contextLimit: p.context } : {}) };
    Object.defineProperty(m, 'relay', { value: { relay: this.relay, partner: id, label: p.label, conversation: '' }, enumerable: false });
    return m;
  }

  // a session's mark for this partner (the partner keeps its memory per conversation): not the session's id
  conversationOf(partner, sessionId) {
    if (!sessionId) return '';
    return `c${crypto.createHash('sha256').update(`${partner}:${sessionId}`).digest('hex').slice(0, 12)}`;
  }

  // the relay of one turn of a session (index.js runTurn)
  relayFor(model, sessionId) {
    const base = model && model.relay;
    if (!base) return null;
    return { ...base, conversation: this.conversationOf(base.partner, sessionId) };
  }

  // ── the page (server/routes/crunch-server.js) ───────────────────────────
  view() {
    const reg = this.registry;
    const doors = this.doors.view();
    return {
      on: reg.on,
      doors: reg.doors,
      port: reg.port,
      namePort: NAME_PORT,
      open: doors,
      reason: this.notReady(),
      partners: reg.list().map((p) => ({ ...p, status: this.relay.status(p.id) })),
    };
  }

  // { on?, doors?: { name?, ip? } }: the doors open again as they say
  async setState(body = {}) {
    this.registry.setState(body);
    await this.doors.start();
    this.changed();
  }

  // → { partner, token }: the token only here, once (the page shows it once)
  async add(body) {
    const first = !this.registry.ids().length;
    const r = this.registry.add(body);
    if (first) await this.doors.start(); // the doors open with the first partner
    this.syncHomes(); // its own session (home.js)
    this.changed();
    return r;
  }

  newToken(id) {
    const r = this.registry.newToken(id);
    this.changed();
    return r;
  }

  // switched off: its waiting requests end (the turns stop and say why); the pin can come off here too
  update(id, body = {}) {
    const p = this.registry.update(id, body);
    if (body.enabled === false) this.relay.closePartner(id, keyed('err.partner.off', { label: p.label }, `${p.label} is switched off`));
    this.syncHomes(); // (a new name: its session's title)
    this.changed();
    return p;
  }

  async remove(id) {
    const p = this.registry.must(id);
    this.relay.closePartner(id, keyed('err.partner.removed', { label: p.label }, `${p.label} was taken off`));
    this.registry.remove(id);
    if (!this.registry.ids().length) await this.doors.start(); // no partner: no door
    this.syncHomes(); // its session becomes an ordinary archived one (home.js detach)
    this.changed();
  }
}
