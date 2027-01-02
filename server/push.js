// Web Push to your own devices (OPTIONS → ALERTS → "notify this device"), for the moments worth coming
// back for: a BOSS waits for your answer, a PARTY waits to be formed, a turn finished or failed.
// Standard Web Push, no library:
//   - VAPID (RFC 8292): a key pair made once and kept in DATA_DIR/push.json; each request carries a
//     short-lived ES256 token so the push service knows who is sending
//   - the message is encrypted for the device (RFC 8291, aes128gcm): the push service in between
//     (Apple, Google, Mozilla, Microsoft) only carries ciphertext
// Only the known push services are ever called (a device hands us the address, so it is checked), and
// a device that has the app open and visible right now is skipped (it sees the BOSS already).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
// gm: a message GameMaster chose to send you (its tool notify_user, server/gm/host.js notifyUser)
export const EVENTS = ['boss', 'party', 'done', 'fail', 'gm'];
const VISIBLE_MS = 45 * 1000; // a device that said "I am on screen" this recently gets no push
const MAX_DEVICES = 12;

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// RFC 8291: one aes128gcm record for the device's key (p256dh) and secret (auth)
export function encryptPayload(payload, p256dh, auth) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 16) throw new Error('bad subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, body]);
}

export class Push {
  // contact: the VAPID "sub" claim, how a push service could reach whoever runs this server
  constructor({ dataDir, contact = 'mailto:noreply@example.com', allowLocal = false }) {
    this.file = path.join(dataDir, 'push.json');
    this.contact = contact;
    this.allowLocal = allowLocal; // tests only: a push service on 127.0.0.1
    this.seen = new Map(); // device id → when it last said it was on screen
    this.data = { vapid: null, devices: [] };
    try {
      this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      // first start: made below
    }
    if (!this.data.vapid) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const jwk = publicKey.export({ format: 'jwk' });
      this.data.vapid = { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])), privateJwk: privateKey.export({ format: 'jwk' }) };
      this.save();
    }
    this.key = crypto.createPrivateKey({ key: this.data.vapid.privateJwk, format: 'jwk' });
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get publicKey() {
    return this.data.vapid.publicKey;
  }

  // what the settings page shows: never the push address or the keys
  devices() {
    return this.data.devices.map((d) => ({ id: d.id, label: d.label, lang: d.lang, events: d.events, createdAt: d.createdAt, lastOk: d.lastOk || null, service: new URL(d.endpoint).hostname }));
  }

  okEndpoint(endpoint) {
    let u;
    try {
      u = new URL(String(endpoint));
    } catch {
      return false;
    }
    if (this.allowLocal && u.protocol === 'http:' && u.hostname === '127.0.0.1') return true;
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  }

  subscribe({ subscription, label = '', events = {}, lang = 'ja' } = {}) {
    const sub = subscription || {};
    const keys = sub.keys || {};
    if (!this.okEndpoint(sub.endpoint)) return { error: 'endpoint' };
    if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' || unb64u(keys.p256dh).length !== 65 || unb64u(keys.auth).length < 16) return { error: 'keys' };
    const id = crypto.createHash('sha256').update(sub.endpoint).digest('hex').slice(0, 16);
    const prev = this.data.devices.find((d) => d.id === id);
    const device = { id, endpoint: sub.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, label: String(label || 'device').slice(0, 40), lang: lang === 'en' ? 'en' : 'ja', events: cleanEvents(events, prev && prev.events), createdAt: prev ? prev.createdAt : Date.now() };
    this.data.devices = [device, ...this.data.devices.filter((d) => d.id !== id)].slice(0, MAX_DEVICES);
    this.save();
    return { id };
  }

  update(id, { events, label } = {}) {
    const d = this.data.devices.find((x) => x.id === id);
    if (!d) return false;
    if (events) d.events = cleanEvents(events, d.events);
    if (typeof label === 'string' && label.trim()) d.label = label.trim().slice(0, 40);
    this.save();
    return true;
  }

  remove(id) {
    const n = this.data.devices.length;
    this.data.devices = this.data.devices.filter((d) => d.id !== id);
    this.seen.delete(id);
    if (this.data.devices.length !== n) this.save();
    return this.data.devices.length !== n;
  }

  presence(id, visible) {
    if (visible) this.seen.set(id, Date.now());
    else this.seen.delete(id);
  }

  // kind: boss | party | done | fail | gm | test; make(lang) → { title, body, tag, url }
  async notify(kind, make, { only = null, force = false } = {}) {
    const now = Date.now();
    const targets = this.data.devices.filter((d) => (only ? d.id === only : true) && (kind === 'test' || d.events[kind] !== false) && (force || now - (this.seen.get(d.id) || 0) > VISIBLE_MS));
    return Promise.all(targets.map(async (d) => {
      const r = await this.send(d, make(d.lang)).catch((err) => ({ status: 0, error: err.message }));
      if (r.status === 404 || r.status === 410) this.remove(d.id); // the device unsubscribed (or reinstalled)
      else if (r.status >= 200 && r.status < 300) {
        d.lastOk = Date.now();
        this.save();
      }
      return { id: d.id, label: d.label, status: r.status, error: r.error || null };
    }));
  }

  send(device, message) {
    const u = new URL(device.endpoint);
    const body = encryptPayload(JSON.stringify(message).slice(0, 3000), device.keys.p256dh, device.keys.auth);
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud: u.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.contact }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: this.key, dsaEncoding: 'ieee-p1363' });
    const headers = {
      Authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${this.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Content-Length': body.length,
      TTL: '3600',
      Urgency: 'high',
    };
    const lib = u.protocol === 'http:' ? http : https;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const req = lib.request(u, { method: 'POST', headers, timeout: 15000 }, (res) => {
        res.on('error', (err) => finish(reject, err));
        res.resume();
        res.on('end', () => finish(resolve, { status: res.statusCode }));
      });
      req.on('timeout', () => {
        const err = new Error('push service timed out');
        finish(reject, err);
        req.destroy(err);
      });
      req.on('error', (err) => finish(reject, err));
      req.end(body);
    });
  }
}

function cleanEvents(v, prev) {
  const out = {};
  for (const k of EVENTS) out[k] = v && typeof v[k] === 'boolean' ? v[k] : prev && typeof prev[k] === 'boolean' ? prev[k] : true;
  return out;
}
