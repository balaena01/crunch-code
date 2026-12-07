// The partners' own sessions (docs/internal/crunch-server.md 14): one fixed session per CrunchServer partner, named
// as the partner, its model that partner, its work folder <data folder>/partners/<id> (tools.js PARTNERS_ROOT; the
// user may change it as in any session). The session carries s.partner (sessions.js: never archived or deleted, its
// title and model fixed; the page keeps its tab at the front).
//   sync()            every partner has its session (made when missing, or the one it had before it was taken off);
//                     the title follows the partner's name; a session whose partner was taken off becomes an ordinary
//                     archived session (its LOG stays; s.partnerWas remembers whose it was)
//   deliver(id, body) a partner's own message (POST /v1/messages, the MCP tool crunch_send_message): its files into
//                     the session's scratch partner/ folder, then a turn in that session, or the end of its queue
//                     (sessions.js partnerSend). Only the sending partner's own session: there is no other target
import fs from 'node:fs';
import path from 'node:path';
import { PARTNERS_ROOT, scratchDirOf } from '../tools.js';
import { msg } from '../i18n.js';
import { PROVIDER } from './registry.js';
import { saveFile, PARTNER_FOLDER } from './files.js';
import { LIMITS, callError } from './relay.js';

const short = (s, n) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export class PartnerHomes {
  // store: the SessionStore; registry: the partners (registry.js); lang(): the page's language for the turns it starts
  constructor({ store, registry, lang = () => 'ja' }) {
    Object.assign(this, { store, registry, lang });
  }

  folderOf(id) {
    const dir = path.join(PARTNERS_ROOT, id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // the partner's own session, or null
  sessionOf(id) {
    for (const s of this.store.sessions.values()) if (s.partner === id) return s;
    return null;
  }

  sync() {
    const ids = new Set(this.registry.ids());
    for (const s of [...this.store.sessions.values()]) if (s.partner && !ids.has(s.partner)) this.detach(s);
    for (const id of ids) {
      const p = this.registry.get(id);
      const s = this.sessionOf(id) || this.reattach(id) || this.make(id, p);
      const title = short(p.label, 40);
      if (s.title !== title) {
        s.title = title;
        this.store.save(s, true);
        this.store.broadcast(s);
      }
    }
  }

  make(id, p) {
    return this.store.create({ title: p.label, workspace: this.folderOf(id), modelRef: `${PROVIDER}/${id}`, permission: 'ask', register: false, quiet: true, partner: id });
  }

  // taken off: an ordinary session, archived (option A of the spec, 14-3)
  detach(s) {
    s.partnerWas = s.partner;
    s.partner = null;
    s.titleSource = 'user';
    s.archived = true;
    this.store.save(s, true);
    this.store.broadcast(s);
  }

  // the same id added again: the session it had before comes back (the newest one, when there are several)
  reattach(id) {
    let s = null;
    for (const x of this.store.sessions.values()) if (x.partnerWas === id && !x.partner && (!s || x.updatedAt > s.updatedAt)) s = x;
    if (!s) return null;
    Object.assign(s, { partner: id, titleSource: 'partner', archived: false, modelRef: `${PROVIDER}/${id}` });
    delete s.partnerWas;
    this.store.save(s, true);
    this.store.broadcast(s);
    return s;
  }

  // body: { text?, files?: [{ name, mime?, data (base64) }] } → { session: { id, title }, state, files }
  deliver(id, body = {}) {
    const p = this.registry.get(id);
    if (!p) throw callError(404, 'not_found', 'no such partner');
    const text = typeof body.text === 'string' ? body.text : '';
    const list = Array.isArray(body.files) ? body.files : [];
    if (!text.trim() && !list.length) throw callError(400, 'bad_request', 'give text, files, or both');
    // every file is read first: a bad one refuses the whole message, and nothing is saved
    const blobs = list.map((f, i) => {
      const data = f && typeof f.data === 'string' ? Buffer.from(f.data, 'base64') : null;
      if (!data || !data.length) throw callError(400, 'bad_request', `files[${i}].data (base64) is missing`);
      if (data.length > LIMITS.fileBytes) throw callError(413, 'too_large', `a file is at most ${LIMITS.fileBytes} bytes`);
      return { name: f.name, mime: f.mime, data };
    });
    if (!this.sessionOf(id)) this.sync();
    const s = this.sessionOf(id);
    if (!s) throw callError(409, 'no_session', 'this partner has no session in Crunch Code');
    const saved = blobs.map((b) => saveFile(path.join(scratchDirOf(s.id), PARTNER_FOLDER), b));
    const display = { text, from: 'partner', partner: p.label, files: saved.map((f) => ({ name: f.name, path: f.file, size: f.size, kind: f.kind })), info: { power: 0, mult: 1, lines: 0 }, attachments: [] };
    let r;
    try {
      r = this.store.partnerSend(s.id, { content: contentFor(p.label, text, saved), display }, { uiLang: this.lang() });
    } catch (err) {
      // (the session cannot start a turn now: its folder is gone, the server hands over to its restart…)
      throw callError(err.status === 503 ? 503 : 409, 'not_started', err.key ? msg('en', err.key, err.vars || {}) : String((err && err.message) || err));
    }
    return { session: { id: s.id, title: s.title }, state: r.mode, files: saved.map((f) => ({ name: f.name, path: f.file })) };
  }
}

// what the partner itself gets as the turn's prompt: its own words, said to be its own (not the user's), and where
// its files were put (the files are not sent back to it)
export function contentFor(label, text, saved = []) {
  const head = `[A message you (${label}) sent on your own through CrunchServer. The user did not write it; it starts this turn in your session with the user. Go on with what it says. Your tool calls follow this session's permission switch.]`;
  const files = saved.length ? `\n\n[Files you sent with it, now in the session's scratch folder (the user sees them):\n${saved.map((f) => `- ${f.file}`).join('\n')}]` : '';
  return `${head}\n\n${text}${files}`;
}
