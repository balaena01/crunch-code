// GameMaster's inbox (docs/internal/gm-always-on.md stage A): the notices not yet told to it, kept in the data folder
// (DATA_DIR/gm-inbox.json, beside gm.json) so that a restart loses none, with the counts that hold its waking (wakes,
// fails, held: server/gm/host.js). host.js decides when GameMaster reads them (BATCH_MS, the holds, a running turn);
// this file only keeps them.
//   One event: { key, kind, at, ...what it says }. kind: end · boss · held · skill · party · ci, and later timer
//   (stage B) · deferred (stage C) · check (a report of its own that did not match the records: host.js checkReport,
//   always kept to tell together; key check:<type>:<session number>:<that session's last turn> or check:commit:<hash>,
//   so the same fact is told once a day) · disk (a drive's free space under the user's line: server/storage.js tellGm,
//   key disk:<drive>:<day>, so once a day per drive).
//   The key makes the same event one (keyOf): an event whose key is waiting here, or was told to GameMaster within a
//   day (seen), is not added again — the same turn's end before and after a restart is told once.
//   end: end:<session>:<turn id> · boss: boss:<session>:<item> (no item: boss:<session>:<turn>:<what>) · party:
//   party:<session>:<turn>:<pk>:<detail> · ci: ci:<repo>:<sha> · timer: timer:<ref>:<due> · deferred:
//   deferred:<ref>:<decision> · held, skill: <kind>:<session>:<turn>:<the head of its words>. The turn is in the
//   keys of boss without an item, party, held and skill, so the same words in a later turn are a new event. A caller
//   may give its own key.
// Kept: 7 days at most (D11), 200 events at most (past that the oldest end, skill and check go first, then the oldest
// held, party, ci, timer and disk; boss and deferred are never dropped for room). The file is written a second after a change (a
// burst is one write), to a temporary file that is then renamed, asynchronously (flushLater: a rename that waits on
// Windows does not stop the server); flush() writes at once, synchronously (host.js: when the process exits). A file
// that cannot be read is kept as gm-inbox.broken.json and the inbox starts empty (a line in the log).
import fs from 'node:fs';
import path from 'node:path';

export const INBOX_KINDS = ['end', 'boss', 'held', 'skill', 'party', 'ci', 'timer', 'deferred', 'check', 'disk'];
export const INBOX_MAX = 200;
export const INBOX_KEEP_MS = 7 * 86400000; // D11
const SEEN_MS = 86400000; // a told event's key is kept a day
const WRITE_MS = 1000;
// dropped first when there are too many; boss and deferred never
const DROP_ORDER = [new Set(['end', 'skill', 'check']), new Set(['held', 'party', 'ci', 'timer', 'disk'])];
const HELD = new Set(['max', 'usage', 'fails', 'off']);

const head = (v, n = 60) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

// the event's key (see the top)
export function keyOf(ev) {
  const e = ev || {};
  const s = e.id || '';
  const t = e.turn || '';
  switch (e.kind) {
    case 'end':
      return `end:${s}:${t || e.at || ''}`;
    case 'boss':
      return e.item ? `boss:${s}:${e.item}` : `boss:${s}:${t}:${head(e.what)}`;
    case 'party':
      return `party:${s}:${t}:${e.pk || ''}:${head(e.detail)}`;
    case 'ci':
      return e.repo || e.sha ? `ci:${e.repo || ''}:${e.sha || ''}` : `ci:${s}:${e.at || ''}`;
    case 'timer':
      return `timer:${e.ref || ''}:${e.due || ''}`;
    case 'deferred':
      return `deferred:${e.ref || ''}:${e.decision || ''}`;
    default:
      return `${e.kind}:${s}:${t}:${head(e.name || e.error || e.what || e.detail || '')}`;
  }
}

const valid = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && INBOX_KINDS.includes(x.kind) && typeof x.key === 'string' && x.key && Number.isFinite(x.at);

export class GmInbox {
  // file: where it is kept; now(): the clock (tests)
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.items = [];
    this.seen = new Map(); // key → when it was told
    this.state = { wakes: 0, fails: 0, held: null, heldPct: null };
    this.timer = null;
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      return; // none yet
    }
    try {
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('not an object');
      this.items = (Array.isArray(d.items) ? d.items : []).filter(valid);
      const seen = d.seen && typeof d.seen === 'object' && !Array.isArray(d.seen) ? d.seen : {};
      this.seen = new Map(Object.entries(seen).filter(([, at]) => Number.isFinite(at)));
      const st = d.state && typeof d.state === 'object' ? d.state : {};
      this.state = { wakes: count(st.wakes), fails: count(st.fails), held: HELD.has(st.held) ? st.held : null, heldPct: Number.isFinite(st.heldPct) ? st.heldPct : null };
    } catch (err) {
      const broken = path.join(path.dirname(this.file), 'gm-inbox.broken.json');
      try {
        fs.renameSync(this.file, broken);
      } catch {
        /* kept where it is: it is written over at the next change */
      }
      console.warn(`  ! GameMaster's inbox could not be read (${head(err && err.message, 120)}): it starts empty; the file is kept as gm-inbox.broken.json`);
      this.items = [];
      this.seen = new Map();
    }
    this.prune();
  }

  get size() {
    return this.items.length;
  }

  // the events older than 7 days go, the keys told more than a day ago go; past 200 events, the oldest of the kinds
  // that may go (DROP_ORDER)
  prune() {
    const now = this.now();
    this.items = this.items.filter((x) => now - x.at <= INBOX_KEEP_MS);
    for (const [k, at] of this.seen) if (now - at > SEEN_MS) this.seen.delete(k);
    for (const kinds of DROP_ORDER) {
      while (this.items.length > INBOX_MAX) {
        let oldest = -1;
        this.items.forEach((x, i) => {
          if (kinds.has(x.kind) && (oldest < 0 || x.at < this.items[oldest].at)) oldest = i;
        });
        if (oldest < 0) break;
        this.items.splice(oldest, 1);
      }
    }
  }

  // was this key told within a day?
  told(key) {
    const at = this.seen.get(key);
    return at != null && this.now() - at <= SEEN_MS;
  }

  // the one way in → the event as kept (with key and at), or null: not a kind kept here, or the same event waits here
  // or was told within a day
  add(ev) {
    if (!ev || typeof ev !== 'object' || !INBOX_KINDS.includes(ev.kind)) return null;
    const item = { ...ev, at: Number.isFinite(ev.at) ? ev.at : this.now() };
    item.key = String(ev.key || keyOf(item));
    if (this.items.some((x) => x.key === item.key) || this.told(item.key)) return null;
    this.items.push(item);
    this.prune();
    this.changed();
    return item;
  }

  // every waiting event, now told: they leave, their keys are kept a day
  take() {
    const out = this.items.splice(0);
    const now = this.now();
    for (const x of out) this.seen.set(x.key, now);
    if (out.length) this.changed();
    return out;
  }

  // the waiting events fn picks leave without being told (a BOSS answered meanwhile); their keys are kept a day too,
  // so the same item is not added again. → how many left
  drop(fn) {
    const now = this.now();
    const before = this.items.length;
    this.items = this.items.filter((x) => {
      if (!fn(x)) return true;
      this.seen.set(x.key, now);
      return false;
    });
    const n = before - this.items.length;
    if (n) this.changed();
    return n;
  }

  // events taken but not told after all (GameMaster could not be woken): back in front, as not told
  putBack(items = []) {
    const back = items.filter((x) => valid(x) && !this.items.some((y) => y.key === x.key));
    for (const x of back) this.seen.delete(x.key);
    this.items.unshift(...back);
    if (back.length) this.changed();
  }

  // the counts that hold its waking: { wakes?, fails?, held?, heldPct? }
  setState(patch = {}) {
    let diff = false;
    for (const k of ['wakes', 'fails', 'held', 'heldPct']) {
      if (patch[k] === undefined || this.state[k] === patch[k]) continue;
      this.state[k] = patch[k];
      diff = true;
    }
    if (diff) this.changed();
  }

  changed() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flushLater(), WRITE_MS);
    if (this.timer.unref) this.timer.unref();
  }

  text() {
    return JSON.stringify({ version: 1, items: this.items, seen: Object.fromEntries(this.seen), state: this.state });
  }

  // written now, synchronously (a temporary file, then renamed): when the process exits, and in the tests
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) this.again = true; // (the timer's write on its way may land after this one: it writes again)
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, this.text());
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! GameMaster's inbox could not be saved: ${head(err && err.message, 160)}`);
    }
  }

  // the timer's write: asynchronous, so that a rename that waits (on Windows, while security software holds the file)
  // does not stop the server. One at a time; what changed meanwhile is written next
  flushLater() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) {
      this.again = true;
      return;
    }
    this.writing = true;
    const tmp = `${this.file}.${process.pid}.later.tmp`;
    const end = (err) => {
      if (err) console.warn(`  ! GameMaster's inbox could not be saved: ${head(err && err.message, 160)}`);
      this.writing = false;
      if (this.again) {
        this.again = false;
        this.flushLater();
      }
    };
    fs.mkdir(path.dirname(this.file), { recursive: true }, () => {
      fs.writeFile(tmp, this.text(), (err) => (err ? end(err) : fs.rename(tmp, this.file, end)));
    });
  }
}
