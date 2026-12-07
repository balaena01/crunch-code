// CrunchServer's partners (docs/internal/crunch-server.md): the outside AI partners that act as models of Crunch Code.
// One partner is one model, `crunchserver/<id>`. Kept in DATA_DIR/crunch-server.json (one of the app's key files:
// server/keyfiles.js), with the settings of the partner doors:
//   { v: 1, on, doors: { name, ip }, port, partners: { <id>: { label, vision, context, parallel, enabled, tokenHash,
//     node, createdAt } } }
// A partner's token (32 random bytes, hex) is made here and given back once (add, newToken); only its SHA-256 is
// kept. find(token) compares it with every partner's in constant time. node: the device the partner first came from
// (its Tailscale address and name); requests from another device are refused until the user takes the pin off.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FILE = 'crunch-server.json';
export const PROVIDER = 'crunchserver';
export const PROVIDER_LABEL = 'CrunchServer';
export const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const DEFAULT_PORT = 3950;
const LABEL_MAX = 40;
const PARALLEL = [1, 2, 3, 4];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const keyed = (status, key, vars = {}) => Object.assign(new Error(key), { status, key, vars });

function cleanPartner(p) {
  const context = Math.floor(Number(p && p.context));
  return {
    label: String((p && p.label) || '').trim().slice(0, LABEL_MAX),
    vision: !!(p && p.vision),
    context: context >= 1000 && context <= 1e7 ? context : null,
    parallel: PARALLEL.includes(Number(p && p.parallel)) ? Number(p.parallel) : 2,
    enabled: !(p && p.enabled === false),
    tokenHash: typeof (p && p.tokenHash) === 'string' && /^[0-9a-f]{64}$/.test(p.tokenHash) ? p.tokenHash : '',
    node: p && p.node && typeof p.node.ip === 'string' ? { ip: p.node.ip, name: String(p.node.name || '').slice(0, 80), at: Number(p.node.at) || 0 } : null,
    createdAt: Number(p && p.createdAt) || Date.now(),
  };
}

export class PartnerRegistry {
  // dataDir: where crunch-server.json is kept; port: the doors' port when the file names none (CRUNCH_SERVER_PORT)
  constructor({ dataDir, port = DEFAULT_PORT } = {}) {
    this.file = path.join(dataDir, FILE);
    this.defaultPort = port;
    this.data = this.read();
  }

  read() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      raw = null;
    }
    const partners = {};
    for (const [id, p] of Object.entries((raw && raw.partners) || {})) if (ID.test(id)) partners[id] = cleanPartner(p);
    return {
      v: 1,
      on: !(raw && raw.on === false),
      doors: { name: !(raw && raw.doors && raw.doors.name === false), ip: !(raw && raw.doors && raw.doors.ip === false) },
      port: Number.isInteger(raw && raw.port) && raw.port > 1024 && raw.port < 65536 ? raw.port : this.defaultPort,
      partners,
    };
  }

  // written whole, through a temporary file; readable by this user only
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get on() {
    return this.data.on;
  }

  get doors() {
    return { ...this.data.doors };
  }

  get port() {
    return this.data.port;
  }

  // { on?, doors?: { name?, ip? } }
  setState(body = {}) {
    if (typeof body.on === 'boolean') this.data.on = body.on;
    if (body.doors && typeof body.doors === 'object') {
      if (typeof body.doors.name === 'boolean') this.data.doors.name = body.doors.name;
      if (typeof body.doors.ip === 'boolean') this.data.doors.ip = body.doors.ip;
    }
    this.save();
  }

  ids() {
    return Object.keys(this.data.partners);
  }

  get(id) {
    const p = this.data.partners[id];
    return p ? { id, ...p } : null;
  }

  must(id) {
    const p = this.get(String(id || ''));
    if (!p) throw keyed(404, 'err.partner.unknown', { id: String(id || '').slice(0, 40) });
    return p;
  }

  // what the page and the model list see: never the token or its hash
  view(id) {
    const p = this.get(id);
    if (!p) return null;
    const { tokenHash, ...rest } = p; // eslint-disable-line no-unused-vars
    return { ...rest, ref: `${PROVIDER}/${id}`, hasToken: !!tokenHash };
  }

  list() {
    return this.ids().map((id) => this.view(id));
  }

  // → { partner, token } (the token: only here, once)
  add(body = {}) {
    const id = String(body.id || '').trim().toLowerCase();
    if (!ID.test(id)) throw keyed(400, 'err.partner.id');
    if (this.data.partners[id]) throw keyed(409, 'err.partner.taken', { id });
    const label = String(body.label || '').trim();
    if (!label) throw keyed(400, 'err.partner.label');
    const token = crypto.randomBytes(32).toString('hex');
    this.data.partners[id] = cleanPartner({ ...body, label, tokenHash: sha(token), node: null, enabled: true, createdAt: Date.now() });
    this.save();
    return { partner: this.view(id), token };
  }

  // a new token; the old one opens nothing from now on. The device pin stays (the same machine, a new token)
  newToken(id) {
    this.must(id);
    const token = crypto.randomBytes(32).toString('hex');
    this.data.partners[id].tokenHash = sha(token);
    this.save();
    return { partner: this.view(id), token };
  }

  // { label?, vision?, context?, parallel?, enabled?, unpin? }
  update(id, body = {}) {
    const p = this.must(id);
    const next = { ...p };
    if (typeof body.label === 'string') {
      const label = body.label.trim();
      if (!label) throw keyed(400, 'err.partner.label');
      next.label = label;
    }
    if (typeof body.vision === 'boolean') next.vision = body.vision;
    if (body.context !== undefined) next.context = body.context;
    if (body.parallel !== undefined) next.parallel = body.parallel;
    if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
    if (body.unpin === true) next.node = null;
    delete next.id;
    this.data.partners[id] = cleanPartner(next);
    this.save();
    return this.view(id);
  }

  remove(id) {
    this.must(id);
    delete this.data.partners[id];
    this.save();
  }

  // the first device a partner came from: kept, and every later request must come from it
  pin(id, node) {
    const p = this.data.partners[id];
    if (!p || p.node) return;
    p.node = { ip: String(node.ip), name: String(node.name || '').slice(0, 80), at: Date.now() };
    this.save();
  }

  // a token → { id, ...partner } or null. Every partner is compared (the time does not tell which one is close)
  find(token) {
    if (!/^[0-9a-f]{64}$/i.test(String(token || ''))) return null;
    const h = Buffer.from(sha(String(token).toLowerCase()), 'hex');
    let hit = null;
    for (const [id, p] of Object.entries(this.data.partners)) {
      if (!p.tokenHash) continue;
      if (crypto.timingSafeEqual(Buffer.from(p.tokenHash, 'hex'), h) && !hit) hit = id;
    }
    return hit ? this.get(hit) : null;
  }
}
