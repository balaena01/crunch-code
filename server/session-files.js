// The sessions on disk, form 2 (docs/internal/session-store.md). A module with no import of the app: loading it reads
// and writes nothing, so the server, the tests and scripts/session-store.mjs use the same code on any folder.
//
//   sessions/<id>.json                 the head: the session's settings and state, its newest HEAD_ROWS turn rows (each
//                                      with events: []), messages: [] and partial: null. An older Crunch Code (form 1)
//                                      still reads it: it sees every session, with no events in the old turns
//   sessions/<id>/index.jsonl          every finished turn's row (the turn without its events, the prompt's text cut to
//                                      TEXT_CUT, no attachment thumbnails), one per line, appended. A later change to a
//                                      row is a patch line {"patch": <turn id>, "set": {…}}
//   sessions/<id>/messages.json        what the model reads (s.messages)
//   sessions/<id>/turns/<turn>.json    a finished turn, whole
//   sessions/<id>/turns/<turn>.jsonl   the running turn: a header line {"type":"_turn",…}, then its events, appended;
//                                      {"type":"_stats",…} lines carry its counts, a later _turn line adds to the header
//   sessions-v1/<file>                 a form-1 file as it was before it was moved (the app never removes it)
//   sessions-trash/<id>/               a session folder whose head is gone (moved there, never removed)
//
// Form 1 is one JSON per session: { …, messages, turns: [{ …, events }], running, partial }.
import fs from 'node:fs';
import path from 'node:path';

export const STORE = 2;
export const HEAD_ROWS = 20;
export const TEXT_CUT = 400;
export const CACHE_BYTES = 32 * 1024 * 1024;
const PATCH_SHARE = 0.2; // the index is written again when this share of its lines are patch lines
const ID = /^[\w-]{1,80}$/; // a session's or a turn's id that can be a file's name (no dot, no slash)
export const validId = (id) => typeof id === 'string' && ID.test(id);

// ── places ───────────────────────────────────────────────────────────────
export function pathsOf(dir, id) {
  const folder = path.join(dir, id);
  return { head: path.join(dir, `${id}.json`), folder, index: path.join(folder, 'index.jsonl'), messages: path.join(folder, 'messages.json'), turns: path.join(folder, 'turns') };
}
export const turnFileOf = (dir, id, turnId) => path.join(dir, id, 'turns', `${turnId}.json`);
export const journalOf = (dir, id, turnId) => path.join(dir, id, 'turns', `${turnId}.jsonl`);
export const backupDirOf = (dir) => path.join(path.dirname(path.resolve(dir)), 'sessions-v1');
export const trashDirOf = (dir) => path.join(path.dirname(path.resolve(dir)), 'sessions-trash');

// ── small helpers ────────────────────────────────────────────────────────
const exists = (f) => {
  try {
    fs.statSync(f);
    return true;
  } catch {
    return false;
  }
};
const readText = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
};
// written whole or not at all: a temporary file that then takes the name. When the name cannot be taken (Windows: another
// program holds the file a moment), the text is written straight into the file, as server/sessions.js does today
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, text, { mode: 0o600 });
    fs.rmSync(tmp, { force: true });
  }
  return Buffer.byteLength(text);
}
// the same, asynchronously (a turn's end: server/session-disk.js). ok() is asked before the name is taken: false (a
// newer write was made meanwhile, the server froze for a restart) leaves the file as it is. → true when written
export async function writeAtomicAsync(file, text, ok = () => true) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.async.tmp`; // (never the name writeAtomic uses: the two can run at once)
  await fs.promises.writeFile(tmp, text, { mode: 0o600 });
  if (!ok()) {
    await fs.promises.rm(tmp, { force: true });
    return false;
  }
  try {
    await fs.promises.rename(tmp, file);
  } catch {
    if (!ok()) {
      await fs.promises.rm(tmp, { force: true });
      return false;
    }
    await fs.promises.writeFile(file, text, { mode: 0o600 });
    await fs.promises.rm(tmp, { force: true });
  }
  return true;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── events ───────────────────────────────────────────────────────────────
// The same rules as compact() in server/sessions.js (that one moves here in stage 2): a Swarm's arena-only events and a
// CRUNCH's progress are not kept, consecutive thinking/text deltas are one event, a desk answer's pieces are one event
const ARENA_ONLY = new Set(['swarm.move', 'swarm.lock', 'swarm.flow']);
export function compactEvents(events) {
  const out = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue;
    if (ARENA_ONLY.has(ev.type)) continue;
    if (ev.type === 'context' && ev.crunch && ev.crunch.phase === 'progress') continue;
    const last = out[out.length - 1];
    const delta = ev.type === 'thinking.delta' || ev.type === 'text.delta';
    if (ev.type === 'desk.delta') {
      let open = null;
      for (let i = out.length - 1; i >= 0 && !open; i--) if (out[i].type === 'desk.delta' && out[i].id === ev.id) open = out[i];
      if (open) open.text += ev.text || '';
      else out.push({ ...ev });
      continue;
    }
    if (delta && last && last.type === ev.type) {
      last.text += ev.text;
      if (Number.isFinite(ev.t)) last.tEnd = ev.t;
    } else out.push(delta ? { ...ev } : ev);
  }
  return out;
}

// ── rows and the head ────────────────────────────────────────────────────
// a turn → its row in the index: no events, no attachment thumbnails, the prompt's text cut to TEXT_CUT characters
// (display.textCut: its whole length). A row given again comes back the same
export function rowOf(rec) {
  const row = {};
  for (const [k, v] of Object.entries(rec || {})) if (k !== 'events') row[k] = v;
  const d = rec && rec.display;
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const display = { ...d };
    if (Array.isArray(d.attachments)) {
      display.attachments = d.attachments.map((a) => {
        if (!a || typeof a !== 'object' || !('thumb' in a)) return a;
        const { thumb, ...rest } = a; // eslint-disable-line no-unused-vars
        return rest;
      });
    }
    if (typeof d.text === 'string' && d.text.length > TEXT_CUT) {
      let n = TEXT_CUT;
      const c = d.text.charCodeAt(n - 1);
      if (c >= 0xd800 && c <= 0xdbff) n--; // never half of a surrogate pair
      display.text = d.text.slice(0, n);
      display.textCut = d.text.length;
    }
    row.display = display;
  }
  return row;
}

const NOT_HEAD = new Set(['turns', 'messages', 'partial', 'running', 'turnsTotal', 'store']);
// the session's own fields (what the head holds besides its rows)
export function metaOf(s) {
  const out = {};
  for (const [k, v] of Object.entries(s || {})) if (!NOT_HEAD.has(k)) out[k] = v;
  return out;
}
// s: a session as the server keeps it ({ …, turns, messages }; turns whole or rows). running: { turnId, startedAt } or
// null. total: the number of turns when s.turns holds only some of them
export function headOf(s, { running = null, total = null } = {}) {
  const turns = Array.isArray(s.turns) ? s.turns : [];
  return {
    ...metaOf(s),
    store: STORE,
    turnsTotal: total == null ? turns.length : total,
    turns: turns.slice(-HEAD_ROWS).map((t) => ({ ...rowOf(t), events: [] })),
    messages: [],
    running: running || null,
    partial: null,
  };
}

// ── the index ────────────────────────────────────────────────────────────
// → { rows, ids: Map(turn id → row), lines, patches, torn, bad, dups }. A last line cut short (no newline and not JSON:
// the write stopped part-way) is dropped (torn); a line that is JSON but has no newline is kept (a JSON object's prefix
// is never JSON) and marked torn so the file is written again; any other line that is not JSON is skipped (bad); a row
// whose turn is there already (a turn's end finished at once by a stop while its own write was on its way) too (dups)
export function readIndex(file) {
  const out = { rows: [], ids: new Map(), lines: 0, patches: 0, torn: false, bad: 0, dups: 0 };
  const text = readText(file);
  if (text == null || text === '') return out;
  const parts = text.split('\n');
  const ends = text.endsWith('\n');
  if (ends) parts.pop();
  parts.forEach((line, i) => {
    if (!line.trim()) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      if (!ends && i === parts.length - 1) out.torn = true;
      else out.bad++;
      return;
    }
    if (!ends && i === parts.length - 1) out.torn = true;
    if (obj && typeof obj.patch === 'string') {
      out.patches++;
      out.lines++;
      const row = out.ids.get(obj.patch);
      if (row && obj.set && typeof obj.set === 'object') Object.assign(row, obj.set);
      return;
    }
    if (obj && validId(obj.id) && out.ids.has(obj.id)) {
      out.dups++;
      return;
    }
    if (!obj || !validId(obj.id)) {
      out.bad++;
      return;
    }
    out.rows.push(obj);
    out.ids.set(obj.id, obj);
    out.lines++;
  });
  return out;
}
const linesOf = (list) => (list.length ? `${list.map((x) => JSON.stringify(x)).join('\n')}\n` : '');
export const writeIndex = (file, rows) => writeAtomic(file, linesOf(rows));
export function appendIndex(file, rows) {
  const text = linesOf(rows);
  if (!text) return 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, text, { mode: 0o600 });
  return Buffer.byteLength(text);
}

// ── messages ─────────────────────────────────────────────────────────────
// → { messages, bad }: a file that is not a JSON array is kept aside (messages.json.bad-<time>) and [] comes back
export function readMessages(file, now = Date.now()) {
  const text = readText(file);
  if (text == null) return { messages: [], bad: false };
  try {
    const m = JSON.parse(text);
    if (Array.isArray(m)) return { messages: m, bad: false };
  } catch {
    /* kept aside below */
  }
  try {
    fs.renameSync(file, `${file}.bad-${now}`);
  } catch {
    /* left where it is: read again next time */
  }
  return { messages: [], bad: true };
}
export const writeMessages = (file, messages) => writeAtomic(file, JSON.stringify(Array.isArray(messages) ? messages : []));
// did the messages change since mark (messagesMark): push, a shorter length, a CRUNCH's splice at 0, a new array
export const messagesMark = (m) => ({ arr: m, len: m.length, first: m[0], last: m[m.length - 1] });
export const messagesChanged = (mark, m) => !mark || mark.arr !== m || mark.len !== m.length || mark.first !== m[0] || mark.last !== m[m.length - 1];
// what an older Crunch Code wrote into a head's messages, put together with messages.json. full: the head is a whole
// form-1 file (its messages are the whole conversation); else they are only what came after (it started from [])
export function mergeMessages(current, incoming, { full = false } = {}) {
  const cur = Array.isArray(current) ? current : [];
  const inc = Array.isArray(incoming) ? incoming : [];
  if (!inc.length) return { messages: cur, changed: false, problem: null };
  const startsWith = (a, b) => b.length <= a.length && b.every((x, i) => same(x, a[i]));
  if (full) {
    if (!cur.length) return { messages: inc, changed: true, problem: null };
    if (startsWith(cur, inc)) return { messages: cur, changed: false, problem: null };
    if (startsWith(inc, cur)) return { messages: inc, changed: true, problem: null };
    return { messages: cur, changed: false, problem: 'messages: the form-1 file and messages.json differ; messages.json kept' };
  }
  const tail = cur.slice(cur.length - inc.length);
  if (tail.length === inc.length && startsWith(tail, inc)) return { messages: cur, changed: false, problem: null };
  return { messages: [...cur, ...inc], changed: true, problem: null };
}

// ── turn files ───────────────────────────────────────────────────────────
// → the turn, or null (no file). A file that is not JSON throws
export function readTurnFile(dir, id, turnId) {
  const text = readText(turnFileOf(dir, id, turnId));
  return text == null ? null : JSON.parse(text);
}
export const writeTurnFile = (dir, id, rec) => writeAtomic(turnFileOf(dir, id, rec.id), JSON.stringify(rec));

// ── the running turn's journal ───────────────────────────────────────────
export function startJournal(dir, id, header) {
  const file = journalOf(dir, id, header.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = `${JSON.stringify({ ...header, type: '_turn' })}\n`;
  fs.writeFileSync(file, text, { mode: 0o600 });
  return Buffer.byteLength(text);
}
// events: the turn's events since the last call (their deltas joined here); stats: { ms, tokOut, tokThink, tools, raid };
// header: fields to add to the header (handoffDeferred). → the bytes appended
export function appendJournal(dir, id, turnId, events, { stats = null, header = null } = {}) {
  const lines = [];
  if (header) lines.push(JSON.stringify({ ...header, type: '_turn' }));
  for (const e of compactEvents(events)) lines.push(JSON.stringify(e));
  if (stats) lines.push(JSON.stringify({ ...stats, type: '_stats' }));
  if (!lines.length) return 0;
  const text = `${lines.join('\n')}\n`;
  fs.appendFileSync(journalOf(dir, id, turnId), text, { mode: 0o600 });
  return Buffer.byteLength(text);
}
// → { header, events, stats, torn, bad } (events joined again: the deltas of one write and the next)
export function readJournal(file) {
  const out = { header: null, events: [], stats: null, torn: false, bad: 0 };
  const text = readText(file);
  if (!text) return out;
  const parts = text.split('\n');
  const ends = text.endsWith('\n');
  if (ends) parts.pop();
  const events = [];
  parts.forEach((line, i) => {
    if (!line.trim()) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      if (!ends && i === parts.length - 1) out.torn = true;
      else out.bad++;
      return;
    }
    if (!obj || typeof obj !== 'object') return;
    if (obj.type === '_turn') {
      const { type, ...h } = obj; // eslint-disable-line no-unused-vars
      out.header = { ...(out.header || {}), ...h };
    } else if (obj.type === '_stats') {
      const { type, ...st } = obj; // eslint-disable-line no-unused-vars
      out.stats = st;
    } else events.push(obj);
  });
  out.events = compactEvents(events);
  return out;
}

// ── a turn that did not finish ───────────────────────────────────────────
// a running turn as it stood (form 1's partial, or a journal) → the turn the LOG keeps: interrupted, its choice cards
// that still waited ended as aborted (as load() in server/sessions.js does)
export function interruptedTurn(partial, endedAt) {
  const events = Array.isArray(partial.events) ? partial.events.slice() : [];
  const done = new Set(events.filter((e) => e && e.type === 'question.resolved').map((e) => e.id));
  for (const e of events.filter((x) => x && x.type === 'question.request' && !done.has(x.id))) events.push({ type: 'question.resolved', id: e.id, how: 'aborted', t: endedAt });
  return { ...partial, events, endedAt, outcome: 'interrupted', stats: partial.stats || null };
}
// the session after a turn it did not finish: its prompt and reminders leave the messages, it says it was interrupted
export function markInterrupted(s, messages) {
  while (messages.length && messages[messages.length - 1] && messages[messages.length - 1].role === 'user') messages.pop();
  s.unseen = true;
  s.lastOutcome = 'error';
  s.lastSummary = '✗ interrupted';
  s.summaryKey = 'interrupted'; // the browser words it in its language
}

// ── one session, read and set right ──────────────────────────────────────
const firstFree = (base) => {
  if (!exists(base)) return base;
  for (let i = 2; ; i++) if (!exists(`${base}-${i}`)) return `${base}-${i}`;
};
// the temporary files a write left when the server stopped part-way (4-7: they never took a name)
function removeLeftovers(head, folder, turns) {
  let n = 0;
  const rm = (f) => {
    try {
      fs.rmSync(f, { force: true });
      n++;
    } catch {
      /* in use: next time */
    }
  };
  for (const f of [`${head}.tmp`, `${head}.now.tmp`, `${head}.async.tmp`]) if (exists(f)) rm(f);
  for (const d of [folder, turns]) {
    let names = [];
    try {
      names = fs.readdirSync(d);
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith('.tmp')) rm(path.join(d, name));
  }
  return n;
}
const journalsIn = (turns) => {
  try {
    return fs.readdirSync(turns).filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -6));
  } catch {
    return [];
  }
};

// A session's head file (form 1 or 2) → the session in form 2, everything on disk set right first:
//   - form 1 (no store: 2): copied to sessions-v1/ (once), its turns to turn files and the index, its messages to
//     messages.json, then the head written in form 2 (the last step: a stop before it does it all again next time)
//   - a head an older Crunch Code wrote back: its new turns, the events it added to a turn (a skill candidate), the
//     result/clientStats it changed, its messages and its running turn are taken in
//   - the half-written states of 4-7: leftover .tmp files, a torn index line, journals (committed, finished, running)
// → { ok: true, form: 2, session (the head's own fields), rows (every turn's row), messages, index: { lines, patches },
//   problems, did } or { ok: false, problem } (not a session, or a head that cannot be read or rebuilt: nothing is
//   changed). did: what was done (migrated, adopted, leftovers, indexRepaired, journals: [case], cleared).
// migrate: false leaves a form-1 file as it is → { ok: true, form: 1, raw: the session as read } (the drive has no room
// to move it: server/session-disk.js). stopAfter (tests): 'index' stops after the index is written, before
// messages.json and the head
export function loadSession(dir, file, { now = Date.now(), stopAfter = null, migrate = true } = {}) {
  const problems = [];
  const did = { migrated: false, adopted: 0, merged: 0, patched: 0, leftovers: 0, indexRepaired: false, journals: [], cleared: false, rebuilt: false };
  let s;
  const text = readText(file);
  try {
    s = text == null ? null : JSON.parse(text);
  } catch {
    s = null;
  }
  if (!s) {
    // a head that cannot be read: built again from the form-1 copy and the index, when both are there
    const name = path.basename(file);
    const id = name.replace(/\.json$/, '');
    const backup = path.join(backupDirOf(dir), name);
    const p = validId(id) ? pathsOf(dir, id) : null;
    let b = null;
    try {
      b = p && exists(p.index) ? JSON.parse(readText(backup) || 'null') : null;
    } catch {
      b = null;
    }
    if (!b || b.id !== id) return { ok: false, problem: `${name}: the head cannot be read${p && exists(p.folder) ? ' and cannot be built again (no sessions-v1 copy or no index)' : ''}` };
    s = { ...metaOf(b), store: STORE, turns: [], messages: [], running: null, partial: null };
    did.rebuilt = true;
    problems.push(`${name}: the head could not be read; built again from sessions-v1/ and the index`);
  }
  if (!s || typeof s !== 'object' || !validId(s.id) || !Array.isArray(s.messages) || !Array.isArray(s.turns)) return { ok: false, problem: `${path.basename(file)}: not a session` };
  const p = pathsOf(dir, s.id);
  const form1 = s.store !== STORE;
  if (form1 && !migrate) return { ok: true, form: 1, raw: s, problems: [], did };
  did.leftovers = removeLeftovers(p.head, p.folder, p.turns);

  // the index as it is (a torn, bad or doubled line: written again before anything is added)
  const idx = readIndex(p.index);
  if (idx.torn || idx.bad || idx.dups) {
    writeIndex(p.index, idx.rows);
    did.indexRepaired = true;
    if (idx.bad) problems.push(`${s.id}: ${idx.bad} unreadable line(s) in index.jsonl left out`);
  }
  let lines = idx.rows.length;

  // the messages: messages.json, with what the head carries (form 1: all of them; an older version's write-back: its
  // new ones)
  const mfile = readMessages(p.messages, now);
  if (mfile.bad) problems.push(`${s.id}: messages.json was not readable; kept aside as messages.json.bad-${now}`);
  const merged = mergeMessages(mfile.messages, s.messages, { full: form1 });
  if (merged.problem) problems.push(`${s.id}: ${merged.problem}`);
  const messages = merged.messages.slice();
  let messagesDirty = merged.changed || (form1 && !exists(p.messages));

  // form 1 (or a write-back) with a running turn: it becomes an interrupted turn at the end
  if (s.partial || (form1 && s.running)) {
    if (s.partial) s.turns.push(interruptedTurn(s.partial, s.updatedAt || now));
    markInterrupted(s, messages);
    messagesDirty = true;
  }
  if (form1) {
    const backup = path.join(backupDirOf(dir), path.basename(file));
    if (!exists(backup)) {
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(file, backup);
    }
    did.migrated = true;
  }

  // the head's turns: new ones (not in the index) become turn files and rows; one already there with events (an older
  // version added a skill candidate) gives the turn file the events it lacks; result / clientStats changed → patches
  const fresh = [];
  const patches = [];
  for (const t of s.turns) {
    if (!t || !validId(t.id)) {
      problems.push(`${s.id}: a turn without a usable id left out`);
      continue;
    }
    const row = idx.ids.get(t.id);
    if (!row) {
      if (fresh.some((x) => x.id === t.id)) continue;
      if (!form1 && !(Array.isArray(t.events) && t.events.length)) {
        // a row the head lists, with no events, that the index does not have: a turn whose end was being written when
        // the server stopped (the journals below take it, from its file or its journal), never written over here
        let file = null;
        try {
          file = readTurnFile(dir, s.id, t.id);
        } catch {
          file = null;
        }
        if (exists(journalOf(dir, s.id, t.id))) continue;
        if (file) {
          fresh.push(rowOf(file));
          did.adopted++;
          continue;
        }
      }
      writeTurnFile(dir, s.id, t);
      fresh.push(rowOf(t));
      did.adopted++;
      continue;
    }
    if (Array.isArray(t.events) && t.events.length) {
      let rec = null;
      try {
        rec = readTurnFile(dir, s.id, t.id);
      } catch {
        rec = null;
      }
      if (!rec) {
        writeTurnFile(dir, s.id, t);
        did.merged++;
      } else {
        const have = new Set((rec.events || []).map((e) => JSON.stringify(e)));
        const add = t.events.filter((e) => !have.has(JSON.stringify(e)));
        if (add.length) {
          rec.events = [...(rec.events || []), ...add];
          writeTurnFile(dir, s.id, rec);
          did.merged++;
        }
      }
    }
    const set = {};
    for (const k of ['result', 'clientStats']) if (t[k] !== undefined && !same(t[k], row[k])) set[k] = t[k];
    if (Object.keys(set).length) {
      patches.push({ patch: t.id, set });
      Object.assign(row, set);
      did.patched++;
    }
  }
  if (fresh.length || patches.length) {
    if (form1 && !idx.rows.length) writeIndex(p.index, fresh);
    else appendIndex(p.index, [...fresh, ...patches]);
    for (const r of fresh) {
      idx.rows.push(r);
      idx.ids.set(r.id, r);
    }
    lines += fresh.length + patches.length;
  }
  if (stopAfter === 'index') return { ok: true, form: 2, stopped: true, session: metaOf(s), rows: idx.rows, messages, index: { lines, patches: 0 }, problems, did };

  // journals: a committed turn's (removed), a finished turn's whose row was not added (added from its file), a running
  // turn's (an interrupted turn)
  const journals = journalsIn(p.turns)
    .filter(validId)
    .map((tid) => ({ tid, j: readJournal(journalOf(dir, s.id, tid)) }))
    .sort((a, b) => ((a.j.header && a.j.header.startedAt) || 0) - ((b.j.header && b.j.header.startedAt) || 0));
  for (const { tid, j } of journals) {
    const jfile = journalOf(dir, s.id, tid);
    if (idx.ids.has(tid)) {
      fs.rmSync(jfile, { force: true });
      did.journals.push('committed');
      continue;
    }
    let rec = null;
    try {
      rec = readTurnFile(dir, s.id, tid);
    } catch {
      rec = null;
    }
    if (rec) {
      const row = rowOf(rec);
      appendIndex(p.index, [row]);
      idx.rows.push(row);
      idx.ids.set(row.id, row);
      lines++;
      fs.rmSync(jfile, { force: true });
      did.journals.push('finished');
      continue;
    }
    const lastT = j.events.reduce((m, e) => (typeof e.t === 'number' && e.t > m ? e.t : m), 0);
    const header = { ...(j.header || {}), id: tid };
    const turn = interruptedTurn({ ...header, events: j.events, stats: j.stats || null }, lastT || header.startedAt || now);
    writeTurnFile(dir, s.id, turn);
    const row = rowOf(turn);
    appendIndex(p.index, [row]);
    idx.rows.push(row);
    idx.ids.set(row.id, row);
    lines++;
    markInterrupted(s, messages);
    messagesDirty = true;
    s.updatedAt = Math.max(Number(s.updatedAt) || 0, turn.endedAt || 0);
    fs.rmSync(jfile, { force: true });
    did.journals.push('running');
    if (j.torn) problems.push(`${s.id}: the running turn's last line was cut short and left out`);
  }
  // a head that says a turn runs, with no journal for it: it stopped before any event was written
  if (!s.partial && s.running && !form1) {
    if (!journals.some((x) => x.tid === s.running.turnId)) {
      markInterrupted(s, messages);
      messagesDirty = true;
      did.cleared = true;
    }
  }

  // the index written again when patch lines are many (only the rows are kept)
  let patchLines = idx.patches + patches.length;
  if (lines >= 10 && patchLines / lines > PATCH_SHARE) {
    writeIndex(p.index, idx.rows);
    lines = idx.rows.length;
    patchLines = 0;
  }
  if (messagesDirty) writeMessages(p.messages, messages);
  const session = metaOf(s);
  const changed = form1 || did.rebuilt || did.adopted || did.merged || did.patched || did.journals.length || did.cleared || messagesDirty || !!s.running || !!s.partial || s.turnsTotal !== idx.rows.length || (Array.isArray(s.messages) && s.messages.length > 0) || s.turns.length !== Math.min(HEAD_ROWS, idx.rows.length);
  if (changed) writeAtomic(p.head, JSON.stringify(headOf({ ...session, turns: idx.rows }, { running: null })));
  if (path.resolve(file) !== path.resolve(p.head)) fs.rmSync(file, { force: true }); // (a form-1 file named otherwise)
  return { ok: true, form: 2, session, rows: idx.rows, messages, index: { lines, patches: patchLines }, problems, did };
}

// Every session in a sessions folder → { sessions: [loadSession results that are ok], problems, trashed }. A folder
// with no head (an older Crunch Code deleted the session, or a delete stopped part-way) is moved to sessions-trash/.
// opts: as loadSession's (migrate: false keeps the form-1 files as they are)
export function loadAll(dir, opts = {}) {
  const out = { sessions: [], problems: [], trashed: [] };
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  const heads = new Set();
  for (const e of names) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    let r;
    try {
      r = loadSession(dir, path.join(dir, e.name), opts);
    } catch (err) {
      r = { ok: false, problem: `${e.name}: ${err && err.message}` };
    }
    heads.add(e.name.replace(/\.json$/, ''));
    if (r.ok) {
      heads.add((r.session || r.raw).id);
      out.sessions.push(r);
      out.problems.push(...r.problems);
    } else out.problems.push(r.problem);
  }
  for (const e of names) {
    if (!e.isDirectory() || !validId(e.name) || heads.has(e.name) || exists(path.join(dir, `${e.name}.json`))) continue;
    const to = firstFree(path.join(trashDirOf(dir), e.name));
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(path.join(dir, e.name), to);
      out.trashed.push({ id: e.name, to });
    } catch (err) {
      out.problems.push(`${e.name}/: a folder with no head could not be moved to sessions-trash (${err && err.code})`);
    }
  }
  return out;
}

// ── reading only (scripts, tests, export) ────────────────────────────────
// a row and its turn file → the whole turn: the file's events and whole display, the row's other fields (a later change
// is in the row only). No file (or one that cannot be read): the row alone
export function assembleTurn(dir, id, row) {
  let f = null;
  try {
    f = readTurnFile(dir, id, row.id);
  } catch {
    f = null;
  }
  if (!f) return { ...row };
  const { display, ...fields } = row;
  return { ...f, ...fields, display: f.display !== undefined ? f.display : display };
}
// A session as form 1 ({ …, messages, turns: [{ …, events }], running, partial }) from either form, writing nothing: the
// turns from the index and their files (the index's fields win), a running turn's journal as partial. events: false
// leaves the turns' events out (rows only). → the session, or null
export function readSession(dir, id, { events = true } = {}) {
  if (!validId(id)) return null;
  const p = pathsOf(dir, id);
  let s;
  try {
    s = JSON.parse(readText(p.head) || 'null');
  } catch {
    return null;
  }
  if (!s || s.store !== STORE) return s;
  const idx = readIndex(p.index);
  let messages = [];
  try {
    messages = JSON.parse(readText(p.messages) || '[]');
  } catch {
    messages = [];
  }
  const turns = idx.rows.map((r) => (events ? assembleTurn(dir, id, r) : { ...r }));
  let partial = null;
  if (s.running && s.running.turnId) {
    const j = readJournal(journalOf(dir, id, s.running.turnId));
    if (j.header) partial = { ...j.header, id: s.running.turnId, events: events ? j.events : [], stats: j.stats || null };
  }
  return { ...metaOf(s), messages, turns, running: s.running || null, partial };
}

// ── writing (the server, from stage 2) ───────────────────────────────────
// the head; s.turns may be whole turns or rows (only the newest HEAD_ROWS are written)
export const writeHead = (dir, s, opts = {}) => writeAtomic(pathsOf(dir, s.id).head, JSON.stringify(headOf(s, opts)));
// a turn starts: its journal's header, the head that says it runs
export function startTurnFiles(dir, s, header) {
  startJournal(dir, s.id, header);
  return writeHead(dir, s, { running: { turnId: header.id, startedAt: header.startedAt } });
}
// a turn ended (rec is in s.turns already): messages.json when they changed, the turn's file, its row (the turn is kept
// from here on), the head, then the journal goes. In this order a stop part-way is set right by loadSession (4-7)
export function finishTurnFiles(dir, s, rec, { messages = true } = {}) {
  const p = pathsOf(dir, s.id);
  if (messages) writeMessages(p.messages, s.messages || []);
  writeTurnFile(dir, s.id, rec);
  appendIndex(p.index, [rowOf(rec)]);
  writeHead(dir, s, { running: null });
  fs.rmSync(journalOf(dir, s.id, rec.id), { force: true });
}
// a finished turn changed afterwards (a skill candidate's event): its file only
export const rewriteTurnFile = (dir, id, rec) => writeTurnFile(dir, id, rec);
// a finished turn's row changed afterwards (result, clientStats): a patch line, and the index written again from rows
// when patch lines are many. state: { lines, patches } kept by the caller
export function patchTurnRow(dir, id, rows, turnId, set, state) {
  const row = rows.find((r) => r.id === turnId);
  if (!row) return false;
  Object.assign(row, set);
  const file = pathsOf(dir, id).index;
  state.lines = (state.lines || rows.length) + 1;
  state.patches = (state.patches || 0) + 1;
  if (state.lines >= 10 && state.patches / state.lines > PATCH_SHARE) {
    writeIndex(file, rows.map(rowOf)); // (rows may be whole turns: the server keeps them so until stage 3)
    state.lines = rows.length;
    state.patches = 0;
  } else appendIndex(file, [{ patch: turnId, set }]);
  return true;
}
// a session deleted: its head first (it is gone from then on), then its folder. → { folderLeft } (a file still open on
// Windows: the next loadAll moves the folder to sessions-trash/)
export function removeSessionFiles(dir, id) {
  const p = pathsOf(dir, id);
  fs.rmSync(p.head, { force: true });
  try {
    fs.rmSync(p.folder, { recursive: true, force: true });
    return { folderLeft: exists(p.folder) };
  } catch {
    return { folderLeft: true };
  }
}
// back to the form-1 copy (scripts/session-store.mjs restore-v1, with the server stopped): the folder goes to
// sessions-trash/, the copy takes the head's place. → { ok, problem?, trashed? }
export function restoreV1(dir, id) {
  if (!validId(id)) return { ok: false, problem: 'not a session id' };
  const p = pathsOf(dir, id);
  const backup = path.join(backupDirOf(dir), `${id}.json`);
  if (!exists(backup)) return { ok: false, problem: `no sessions-v1/${id}.json` };
  let trashed = null;
  if (exists(p.folder)) {
    trashed = firstFree(path.join(trashDirOf(dir), id));
    fs.mkdirSync(path.dirname(trashed), { recursive: true });
    fs.renameSync(p.folder, trashed);
  }
  writeAtomic(p.head, fs.readFileSync(backup, 'utf8'));
  return { ok: true, trashed };
}

// ── the turns' events kept in memory (stage 3) ───────────────────────────
// The most recently used first out when the files' bytes go over the limit. One entry bigger than the limit is kept
// alone (it is the one in use).
export class TurnCache {
  constructor(maxBytes = CACHE_BYTES) {
    this.max = maxBytes;
    this.map = new Map(); // key → { value, bytes }, the oldest first
    this.bytes = 0;
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }
  set(key, value, bytes) {
    this.delete(key);
    this.map.set(key, { value, bytes });
    this.bytes += bytes;
    for (const [k, e] of this.map) {
      if (this.bytes <= this.max || k === key) break;
      this.map.delete(k);
      this.bytes -= e.bytes;
    }
  }
  delete(key) {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    this.bytes -= e.bytes;
  }
  get size() {
    return this.map.size;
  }
}
// a turn's events through the cache (the file read when it is not there). → the events ([] for no file)
export function turnEvents(dir, id, turnId, cache) {
  const key = `${id}/${turnId}`;
  const hit = cache && cache.get(key);
  if (hit) return hit;
  const text = readText(turnFileOf(dir, id, turnId));
  const events = text ? JSON.parse(text).events || [] : [];
  if (cache) cache.set(key, events, text ? Buffer.byteLength(text) : 0);
  return events;
}
