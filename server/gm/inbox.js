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
// burst is one write). The delayed body is written asynchronously, the final fenced rename is synchronous so
// an older write cannot replace a newer STOP. flush() writes immediately on STOP, resume and process exit. A file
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
    this.state = { wakes: 0, fails: 0, held: null, heldPct: null, usageRef: null, noticePaused: false, noticeEpoch: 0, noticeUnknown: 0 };
    this.writeVersion = 0;
    this.pauseUnsaved = false;
    this.reserved = new Set();
    this.sending = new Set();
    this.order = new WeakMap();
    this.nextOrder = 0;
    this.timer = null;
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') this.pauseUnsaved = this.state.noticePaused = true;
      return; // none yet
    }
    try {
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('not an object');
      this.items = (Array.isArray(d.items) ? d.items : []).filter(valid);
      for (const item of this.items) this.order.set(item, this.nextOrder++);
      const seen = d.seen && typeof d.seen === 'object' && !Array.isArray(d.seen) ? d.seen : {};
      this.seen = new Map(Object.entries(seen).filter(([, at]) => Number.isFinite(at)));
      const st = d.state && typeof d.state === 'object' ? d.state : {};
      this.state = {
        wakes: count(st.wakes), fails: count(st.fails), held: HELD.has(st.held) ? st.held : null, heldPct: Number.isFinite(st.heldPct) ? st.heldPct : null,
        noticePaused: st.noticePaused === true, noticeEpoch: count(st.noticeEpoch), noticeUnknown: count(st.noticeUnknown),
        usageRef: typeof st.usageRef === 'string' ? st.usageRef : null,
      };
    } catch (err) {
      const broken = path.join(path.dirname(this.file), 'gm-inbox.broken.json');
      let kept = false;
      try {
        fs.renameSync(this.file, broken);
        kept = true;
      } catch {
        /* kept where it is: it is written over at the next change */
      }
      this.pauseUnsaved = this.state.noticePaused = true;
      // (no parser message: it can quote the file's text)
      const where = kept ? 'the file is kept as gm-inbox.broken.json' : 'the file could not be moved and is written over at the next change';
      console.warn(`  ! GameMaster's inbox could not be read and starts empty; ${where}. Automatic notices are paused.`);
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
    this.order.set(item, this.nextOrder++);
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

  // Several reserved batches can come back in any order, even with equal
  // timestamps. Persist their original order without adding fields to events.
  ordered(items) {
    return items.sort((a, b) => (this.order.get(a) ?? -1) - (this.order.get(b) ?? -1));
  }

  // events taken but not told after all (GameMaster could not be woken): back in front, as not told
  putBack(items = []) {
    const back = items.filter((x) => valid(x) && !this.items.some((y) => y.key === x.key));
    for (const x of back) this.seen.delete(x.key);
    if (back.length) {
      this.items.unshift(...back);
      this.ordered(this.items);
      this.changed();
    }
  }

  // Until the transport takes responsibility these are still unread on disk.
  reserve() {
    const items = this.take();
    for (const item of items) this.reserved.add(item);
    return items;
  }

  release(items, back) {
    const held = items.filter((item) => this.reserved.delete(item));
    if (back) this.putBack(held);
    if (held.length) this.changed();
  }

  // Publish the keys before handing the packet to the transport. A restart
  // before the reply is recorded must not turn it into an unread notification.
  beginDelivery(items) {
    if (!items.length || items.some((q) => !this.reserved.has(q))) return false;
    this.release(items, false);
    this.sending.add(items);
    if (this.flush()) return true;
    this.sending.delete(items);
    for (const q of items) this.reserved.add(q);
    this.pauseUnsaved = true;
    this.setState({ noticePaused: true, noticeEpoch: this.state.noticeEpoch + 1 });
    return false;
  }

  endDelivery(items, accepted) {
    if (!this.sending.delete(items)) return;
    if (!accepted) this.setState({ noticeUnknown: this.state.noticeUnknown + 1 });
    this.changed();
  }

  // Acknowledging past uncertainty never reopens a key or acknowledges a
  // request that is still in flight. A reset leaves STOP in force.
  acknowledge({ resume = false } = {}) {
    const unpause = resume && this.state.noticePaused;
    if (!unpause && !this.state.noticeUnknown) return true;
    return this.saveControl({ noticeUnknown: 0, ...(unpause ? { noticePaused: false } : {}) });
  }

  setPaused(paused) {
    return this.saveControl({ noticePaused: paused });
  }

  // Publish the control change and any unread-key changes in the same write.
  saveControl(patch) {
    const { noticeEpoch, noticeUnknown } = this.state;
    this.setState({ ...patch, ...(patch.noticePaused != null ? { noticeEpoch: noticeEpoch + 1 } : {}) });
    this.pauseUnsaved = !this.flush();
    if (this.pauseUnsaved) this.setState({ noticePaused: true, noticeEpoch: noticeEpoch + 1, noticeUnknown });
    return !this.pauseUnsaved;
  }

  setState(patch = {}) {
    let diff = false;
    for (const k of ['wakes', 'fails', 'held', 'heldPct', 'usageRef', 'noticePaused', 'noticeEpoch', 'noticeUnknown']) {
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
    const seen = new Map(this.seen);
    for (const item of this.reserved) seen.delete(item.key);
    const state = { ...this.state, noticeUnknown: this.state.noticeUnknown + this.sending.size };
    const items = this.reserved.size ? this.ordered([...this.reserved, ...this.items]) : this.items;
    return JSON.stringify({ version: 1, items, seen: Object.fromEntries(seen), state });
  }

  // written now, synchronously (a temporary file, then renamed): when the process exits, and in the tests
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    this.writeVersion++;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, this.text(), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      return true;
    } catch (err) {
      console.warn(`  ! GameMaster's inbox could not be saved: ${head(err && err.message, 160)}`);
      return false;
    }
  }

  // Only one delayed write at a time. Check the version and publish without yielding.
  flushLater() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) {
      this.again = true;
      return;
    }
    this.writing = true;
    const version = this.writeVersion;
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
      fs.writeFile(tmp, this.text(), { mode: 0o600 }, (err) => {
        if (err) return end(err);
        try {
          if (version === this.writeVersion) fs.renameSync(tmp, this.file);
          else fs.unlinkSync(tmp);
        } catch (error) {
          return end(error);
        }
        end();
      });
    });
  }
}
