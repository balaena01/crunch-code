// The parts of Crunch Code's own MCP servers that Swarm (server/swarm/mcp.js) and GameMaster (server/gm/mcp.js)
// share: MCP's Streamable HTTP answered as plain JSON (no SSE stream), a token per caller.
//   readBody(req) · send(res, status, body) · rpcError(id, code, message)
//   Tokens: a table of tokens (32 random bytes, hex). Only a hash of each is kept, compared in constant time against
//   every entry; issue(owner, data) → token, find(token) → { owner, ...data } or null, revoke(owner)
//   serveMcp(req, res, { tokens, answer, isOver }): POST only (405 otherwise), "Authorization: Bearer <token>" (401
//   for none, a wrong one, or one whose owner is over), a JSON-RPC message or a batch; answer(msg, hit) → its answer
//   or null (a notification)
import crypto from 'node:crypto';

const BODY_MAX = 1024 * 1024;

export function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_MAX) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export const send = (res, status, body, head = {}) => {
  if (body == null) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...head });
    res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...head });
  res.end(text);
};

export const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } });

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

export class Tokens {
  constructor() {
    this.list = []; // { hash, owner, data }
  }

  issue(owner, data = {}) {
    const token = crypto.randomBytes(32).toString('hex');
    this.list.push({ hash: sha(token), owner, data });
    return token;
  }

  // every entry is compared (the time does not tell which one is close)
  find(token) {
    if (!token) return null;
    const h = sha(token);
    let hit = null;
    for (const e of this.list) if (crypto.timingSafeEqual(e.hash, h) && !hit) hit = e;
    return hit ? { owner: hit.owner, ...hit.data } : null;
  }

  revoke(owner) {
    this.list = this.list.filter((e) => e.owner !== owner);
  }

  revokeToken(token) {
    const h = sha(token);
    this.list = this.list.filter((e) => !crypto.timingSafeEqual(e.hash, h));
  }
}

// the token in "Authorization: Bearer <64 hex>", or ''
export const bearerOf = (req) => {
  const m = /^Bearer\s+([0-9a-f]{64})\s*$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1].toLowerCase() : '';
};

export async function serveMcp(req, res, { find, answer }) {
  if (req.method !== 'POST') {
    req.resume();
    return send(res, 405, { error: 'method' }, { Allow: 'POST' });
  }
  const hit = find(bearerOf(req));
  if (!hit) {
    req.resume();
    return send(res, 401, rpcError(null, -32001, 'unauthorized'));
  }
  let body;
  try {
    body = JSON.parse((await readBody(req)) || 'null');
  } catch (err) {
    return send(res, err && err.status === 413 ? 413 : 400, rpcError(null, -32700, 'parse error'));
  }
  const batch = Array.isArray(body);
  const out = [];
  for (const msg of batch ? body : [body]) {
    const a = await answer(msg, hit);
    if (a) out.push(a);
  }
  if (!out.length) return send(res, 202, null);
  return send(res, 200, batch ? out : out[0]);
}
