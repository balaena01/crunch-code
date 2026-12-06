// GameMaster's TODO (docs/guide/gamemaster.md "TODO"): what it wrote down for the user, beside its chat. Two kinds:
//   later  something put off ("tomorrow: the Japanese post", "next version: the supporters in the credits")
//   ask    a question GameMaster asked the user and waits on
// An open item may be "working" (workingAt: since when): the user sent it to GameMaster as a tag (host.js userTurn
// marks it), or GameMaster said so with todo_update; its session (sessionId) is the one doing it. Done clears it.
// The page shows them with what the sessions wait for and what runs (web/js/gm-todo.js; those two are read from the
// sessions, not kept here). GameMaster adds, changes, ticks and removes items with its tools (server/gm/tools.js
// todo_*); the user ticks or removes them on the page (PATCH / DELETE /api/gm/todo/:id). One list: its rules say
// that what is left goes here and its notes (notes/ in its folder) keep the history.
// Kept in the data folder (DATA_DIR/gm-todo.json, beside gm.json), not in GameMaster's own folder: its file tools
// write there, and the list is changed only through these tools and the page.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const TODO_KINDS = ['later', 'ask'];
const MAX = 100; // items kept (the oldest done ones go first)
const DONE_DAYS = 3; // a ticked item stays this long, then goes
const TEXT_MAX = 300;

const clip = (v, n) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

export class GmTodo {
  // file: where it is kept; onChange(): told after each change (host.js: the GameMaster session is sent to the pages)
  constructor(file, onChange = null) {
    this.file = file;
    this.onChange = onChange;
    this.items = this.load();
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x.id === 'string' && TODO_KINDS.includes(x.kind) && typeof x.text === 'string');
    } catch {
      return [];
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ items: this.items }, null, 1));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! GameMaster's TODO could not be saved: ${err.message}`);
    }
    if (this.onChange) this.onChange();
  }

  // the ticked items older than DONE_DAYS go; past MAX, the oldest ticked ones, then the oldest
  prune() {
    const cut = Date.now() - DONE_DAYS * 86400000;
    this.items = this.items.filter((x) => !x.done || (x.doneAt || 0) > cut);
    while (this.items.length > MAX) {
      const i = this.items.findIndex((x) => x.done);
      this.items.splice(i >= 0 ? i : 0, 1);
    }
  }

  // the open ones first (oldest first), then the ticked ones (newest first)
  list() {
    this.prune();
    const open = this.items.filter((x) => !x.done);
    const done = this.items.filter((x) => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    return [...open, ...done].map((x) => ({ ...x }));
  }

  get(id) {
    return this.items.find((x) => x.id === id) || null;
  }

  // { kind, text, sessionId?, tiedTitle? } → the item; throws a message for a bad one. tiedTitle: the session's title
  // when the item was tied to it (host.js: the done mark goes on that work's title only)
  add({ kind, text, sessionId = null, tiedTitle = null, by = 'gm' } = {}) {
    if (!TODO_KINDS.includes(kind)) throw new Error(`kind is ${TODO_KINDS.join(' or ')}.`);
    const t = clip(text, TEXT_MAX);
    if (!t) throw new Error('text is empty.');
    const item = { id: `t${crypto.randomBytes(3).toString('hex')}`, kind, text: t, sessionId: sessionId || null, ...(sessionId && tiedTitle ? { tiedTitle } : {}), done: false, at: Date.now(), by };
    this.items.push(item);
    this.prune();
    this.save();
    return { ...item };
  }

  // { text?, done?, working?, sessionId?, tiedTitle?, kind? } → the item, or null (no such id). working: true marks it
  // "working" (since now, unless it was already), false puts it back; done true clears it. sessionId with tiedTitle:
  // the session's title then (untied: none)
  update(id, body = {}) {
    const x = this.get(id);
    if (!x) return null;
    if (body.text != null) {
      const t = clip(body.text, TEXT_MAX);
      if (!t) throw new Error('text is empty.');
      x.text = t;
    }
    if (body.kind != null) {
      if (!TODO_KINDS.includes(body.kind)) throw new Error(`kind is ${TODO_KINDS.join(' or ')}.`);
      x.kind = body.kind;
    }
    if (body.sessionId !== undefined) {
      x.sessionId = body.sessionId || null;
      if (x.sessionId && body.tiedTitle) x.tiedTitle = body.tiedTitle;
      else delete x.tiedTitle;
    }
    if (body.working != null) {
      if (body.working && !x.working) {
        x.working = true;
        x.workingAt = Date.now();
      } else if (!body.working) {
        delete x.working;
        delete x.workingAt;
      }
    }
    if (body.done != null) {
      x.done = !!body.done;
      if (x.done) {
        x.doneAt = Date.now();
        delete x.working;
        delete x.workingAt;
      } else delete x.doneAt;
    }
    this.save();
    return { ...x };
  }

  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length === n) return false;
    this.save();
    return true;
  }

  // what the page gets with GameMaster's session (meta.gm.todo)
  view() {
    return this.list().map((x) => ({ id: x.id, kind: x.kind, text: x.text, sessionId: x.sessionId, done: x.done, at: x.at, ...(x.doneAt ? { doneAt: x.doneAt } : {}), ...(x.working ? { working: true, workingAt: x.workingAt } : {}) }));
  }
}
