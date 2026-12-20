// How SessionStore (server/sessions.js) keeps its sessions on disk (docs/internal/session-store.md). Form 2 is the files
// of server/session-files.js: a head, the turn index, messages.json, a file per finished turn and a journal for the
// running turn. Form 1 (one JSON per session, written by server/sessions.js write/writeNow) is kept only for sessions
// that could not be moved yet: moving needs the drive to hold them twice (the sessions-v1/ copy and form 2).
// For a form-2 session:
//   - the head (save): at once, or 1.5 s after the first change (not the last); messages.json with it when they changed
//   - a running turn: its journal gets its new events at most once a second, at once for the urgent ones (a BOSS, a
//     choice card, an error …: sessions.js onEvent); the head only when its own fields changed (the queue,
//     harnessSessions …)
//   - a turn's end: the journal flushed, then, asynchronously and one end after another per session: messages.json, the
//     turn's file, its row in the index (from here on the turn is kept), the head, and the journal removed.
//     SessionStore tells the pages the turn is over only when this is done (stream.end)
//   - a stop or a restart's handover (flushAll): the journals, the ends still being written and every head, at once
// A stop at any point leaves files server/session-files.js loadSession sets right at the next start.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as F from './session-files.js';

const HEAD_MS = 1500;
const JOURNAL_MS = 1000;
const MB = 1024 * 1024;
const MARGIN = 64 * MB; // room left over after a move
const mb = (n) => Math.round(n / MB);

// the free bytes of the drive that holds dir → a number, or null (not known: a move is not tried). Node 18.15+ has
// statfsSync; Node 16 asks PowerShell (Windows) or df. Tests: CRUNCH_TEST_STORE_FREE (bytes, with CRUNCH_TEST_HOOKS=1)
export function freeBytesSync(dir) {
  if (process.env.CRUNCH_TEST_HOOKS === '1' && process.env.CRUNCH_TEST_STORE_FREE) {
    const n = Number(process.env.CRUNCH_TEST_STORE_FREE);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const abs = path.resolve(dir);
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(abs);
      return Number(st.bavail) * Number(st.bsize);
    }
  } catch {
    /* the next way */
  }
  try {
    if (process.platform === 'win32') {
      const m = /^([A-Za-z]):/.exec(abs);
      if (!m) return null; // a network path
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object System.IO.DriveInfo('${m[1].toUpperCase()}')).AvailableFreeSpace`], { windowsHide: true, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
      const n = Number(String(out).trim());
      return Number.isFinite(n) ? n : null;
    }
    const out = execFileSync('df', ['-kP', abs], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
    const f = String(out).trim().split('\n')[1].trim().split(/\s+/);
    const n = Number(f[3]) * 1024;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

// the head's own fields as text, to see whether they changed (updatedAt changes with every event: left out)
const sigOf = (s) => {
  const m = F.metaOf(s);
  delete m.updatedAt;
  return JSON.stringify(m);
};

// A form-2 session keeps its finished turns as rows (no events, the prompt cut to 400 characters): the whole turn comes
// from SessionDisk.turnOf (sessions.js turnOf / eventsOf). In the tests (CRUNCH_TEST_HOOKS=1) reading a row's events
// throws, so code that still reads them from s.turns is found
export function guardRow(row) {
  if (process.env.CRUNCH_TEST_HOOKS === '1' && row && typeof row === 'object' && !Object.getOwnPropertyDescriptor(row, 'events')) {
    Object.defineProperty(row, 'events', {
      enumerable: false,
      configurable: true,
      get() {
        throw new Error(`turn ${row.id}: a stored turn's row has no events: read them with store.turnOf / eventsOf (server/session-disk.js)`);
      },
    });
  }
  return row;
}
export const rowOfTurn = (rec) => guardRow(F.rowOf(rec));

export class SessionDisk {
  // sessions, runs: SessionStore's maps; frozen(): a restart hands over (nothing is written from then on)
  constructor({ dir, sessions, runs, frozen = () => false, log = console, cacheBytes = F.CACHE_BYTES }) {
    this.dir = dir;
    this.sessions = sessions;
    this.runs = runs;
    this.frozen = frozen;
    this.log = log;
    this.form = new Map(); // id → 1 (only form-1 sessions are listed: everything else is form 2)
    this.marks = new Map(); // id → what messages.json holds (session-files.js messagesMark)
    this.sigs = new Map(); // id → the head's own fields as last written
    this.gens = new Map(); // id → a number that grows with every head written at once (an older write never wins)
    this.idx = new Map(); // id → { lines, patches } of its index.jsonl
    this.timers = new Map(); // id → the head's 1.5 s timer
    this.ends = new Map(); // id → { chain, list: [end] }: its turns' ends being written
    this.cache = new F.TurnCache(cacheBytes); // "<id>/<turn id>" → a turn's file as read (the most recently used kept)
    this.editLists = new Map(); // id → Map(turn id → { turn, at, files }) as edits.jsonl holds it
  }

  is2(s) {
    return this.form.get(s.id) !== 1;
  }
  live(s) {
    return this.sessions.get(s.id) === s && !this.frozen();
  }
  gen(id) {
    return this.gens.get(id) || 0;
  }
  runningOf(s) {
    const run = this.runs.get(s.id);
    return run ? { turnId: run.turnId, startedAt: run.startedAt } : null;
  }

  // ── the start ──────────────────────────────────────────────────────────
  // can the form-1 files be moved: room on the drive for them twice and a margin
  canMigrate() {
    let need = 0;
    let n = 0;
    try {
      for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
        if (!e.isFile() || !e.name.endsWith('.json') || fs.existsSync(path.join(this.dir, e.name.slice(0, -5)))) continue;
        need += fs.statSync(path.join(this.dir, e.name)).size;
        n++;
      }
    } catch {
      return true;
    }
    if (!need) return true;
    const free = freeBytesSync(this.dir);
    if (free != null && free >= need * 2 + MARGIN) {
      this.log.log(`  ▶ sessions : moving ${n} file(s) (${mb(need)} MB) to the new form; the old files stay in ${F.backupDirOf(this.dir)}`);
      return true;
    }
    this.log.warn(`  ! sessions: kept in the old form for now: moving them needs ${mb(need * 2 + MARGIN)} MB free, the drive has ${free == null ? 'an amount that could not be read' : `${mb(free)} MB`}`);
    return false;
  }

  // every session, set right and moved (when there is room) → [session] as the server keeps them: { …, messages,
  // turns (rows: their events stay on disk until asked for), running: null, partial: null }; a form-1 one as read
  // (sessions.js settles it; its turns are whole)
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    const r = F.loadAll(this.dir, { migrate: this.canMigrate() });
    for (const p of r.problems) this.log.warn(`  ! sessions: ${p}`);
    for (const t of r.trashed) this.log.warn(`  ! sessions: the folder ${t.id}/ had no head file; moved to ${t.to}`);
    const out = [];
    for (const x of r.sessions) {
      if (x.form === 1) {
        this.form.set(x.raw.id, 1);
        out.push(x.raw);
        continue;
      }
      const id = x.session.id;
      const s = { ...x.session, messages: x.messages, turns: x.rows.map(guardRow), running: null, partial: null };
      this.marks.set(id, F.messagesMark(s.messages));
      this.sigs.set(id, sigOf(s));
      this.idx.set(id, { ...x.index });
      out.push(s);
    }
    return out;
  }

  // ── the head ───────────────────────────────────────────────────────────
  head(s) {
    if (this.frozen()) return;
    clearTimeout(this.timers.get(s.id));
    this.timers.delete(s.id);
    const m = Array.isArray(s.messages) ? s.messages : [];
    try {
      if (F.messagesChanged(this.marks.get(s.id), m)) {
        F.writeMessages(F.pathsOf(this.dir, s.id).messages, m);
        this.marks.set(s.id, F.messagesMark(m));
      }
      F.writeHead(this.dir, s, { running: this.runningOf(s) });
      this.sigs.set(s.id, sigOf(s));
      this.gens.set(s.id, this.gen(s.id) + 1);
    } catch (err) {
      this.log.warn(`  ! could not save session ${s.id}: ${err.message}`);
    }
  }
  // now: at once; else 1.5 s after the first change
  save(s, now = false) {
    if (now) return this.head(s);
    if (this.timers.has(s.id)) return;
    this.timers.set(
      s.id,
      setTimeout(() => {
        this.timers.delete(s.id);
        if (this.sessions.get(s.id) === s) this.head(s);
      }, HEAD_MS),
    );
  }

  // ── a running turn ─────────────────────────────────────────────────────
  turnStarted(s, run) {
    run.jr = { flushed: 0, timer: null, deferred: false };
    if (this.frozen()) return;
    try {
      // (as form 1's partial: what an interrupted turn keeps)
      F.startJournal(this.dir, s.id, { id: run.turnId, startedAt: run.startedAt, display: run.display, model: run.model, ...(run.origin ? { origin: run.origin } : {}), ...(run.kind === 'swarm' ? { kind: 'swarm' } : {}) });
    } catch (err) {
      this.log.warn(`  ! could not start the journal of ${s.id}: ${err.message}`);
    }
    this.head(s);
  }
  // an event of the running turn (already in run.events): written within a second, or at once when urgent
  event(s, run, urgent = false) {
    if (!run.jr || this.frozen()) return;
    if (urgent) return this.flush(s, run);
    if (run.jr.timer) return;
    run.jr.timer = setTimeout(() => {
      run.jr.timer = null;
      if (this.runs.get(s.id) === run) this.flush(s, run);
    }, JOURNAL_MS);
  }
  // the events not yet in the journal, its counts, a header field set meanwhile; the head when its fields changed
  flush(s, run, { head = true } = {}) {
    if (!run.jr || this.frozen()) return;
    clearTimeout(run.jr.timer);
    run.jr.timer = null;
    const events = run.events.slice(run.jr.flushed);
    const header = run.handoffDeferred && !run.jr.deferred ? { handoffDeferred: true } : null;
    if (events.length || header) {
      try {
        F.appendJournal(this.dir, s.id, run.turnId, events, { stats: { ms: Date.now() - run.startedAt, tokOut: run.tokOut, tokThink: run.tokThink, tools: run.tools, raid: run.raid }, header });
        run.jr.flushed = run.events.length;
        if (header) run.jr.deferred = true;
      } catch (err) {
        this.log.warn(`  ! could not write the journal of ${s.id}: ${err.message}`);
      }
    }
    if (head && sigOf(s) !== this.sigs.get(s.id)) this.head(s);
  }

  // ── a turn's end ───────────────────────────────────────────────────────
  // rec: the whole turn (its row is in s.turns already). edits: its line of edits.jsonl ({ turn, at, files }: the files
  // its file tools wrote; gm/commits.js turnEditsOf), or null. → a promise, done when the end is on disk (or null:
  // frozen, nothing written)
  turnEnded(s, run, rec, { edits = null } = {}) {
    if (run.jr) clearTimeout(run.jr.timer);
    if (this.frozen()) return null;
    this.flush(s, run, { head: false }); // the journal whole: a stop from here on is set right from it
    clearTimeout(this.timers.get(s.id));
    this.timers.delete(s.id);
    const q = this.ends.get(s.id) || { chain: Promise.resolve(), list: [] };
    this.ends.set(s.id, q);
    const end = { rec, edits, steps: new Set(), done: false };
    q.list.push(end);
    const p = q.chain
      .then(() => this.writeEnd(s, end))
      .catch((err) => this.log.warn(`  ! could not save the end of a turn of ${s.id}: ${err && err.message}`))
      .then(() => {
        end.done = true;
        q.list = q.list.filter((x) => x !== end);
        if (this.ends.get(s.id) === q && !q.list.length) this.ends.delete(s.id);
      });
    q.chain = p;
    return p;
  }
  async writeEnd(s, end) {
    const id = s.id;
    const ok = () => !end.done && this.live(s);
    if (!ok()) return;
    const g0 = this.gen(id);
    const p = F.pathsOf(this.dir, id);
    const rec = end.rec;
    const m = Array.isArray(s.messages) ? s.messages : [];
    const mChanged = F.messagesChanged(this.marks.get(id), m);
    // (the texts now: the session goes on changing while they are written)
    const mText = mChanged ? JSON.stringify(m) : null;
    const mMark = mChanged ? F.messagesMark(m) : null;
    const turnText = JSON.stringify(rec);
    const rowText = `${JSON.stringify(F.rowOf(rec))}\n`;
    // 1. messages.json (a head written meanwhile has written them, newer)
    if (mText != null && (await F.writeAtomicAsync(p.messages, mText, () => ok() && this.gen(id) === g0))) this.marks.set(id, mMark);
    end.steps.add('messages');
    if (!ok()) return;
    // 2. the turn's file (kept in the cache too: it is the one the LOG opens next)
    if (await F.writeAtomicAsync(F.turnFileOf(this.dir, id, rec.id), turnText, ok)) this.cache.set(`${id}/${rec.id}`, rec, turnText.length);
    end.steps.add('turn');
    if (!ok()) return;
    // 3. its row: the turn is kept from here on
    await fs.promises.appendFile(p.index, rowText, { mode: 0o600 });
    end.steps.add('row');
    const st = this.idx.get(id) || { lines: 0, patches: 0 };
    st.lines++;
    this.idx.set(id, st);
    if (!ok()) return;
    // 3b. its files written, for files_changed (a stop before this: the line is made again when it is asked for)
    if (end.edits) {
      await fs.promises.appendFile(path.join(p.folder, 'edits.jsonl'), `${JSON.stringify(end.edits)}\n`, { mode: 0o600 });
      this.noteEdits(id, end.edits);
    }
    end.steps.add('edits');
    if (!ok()) return;
    // 4. the head (a head written meanwhile has this turn already)
    if (this.gen(id) === g0) {
      const text = JSON.stringify(F.headOf(s, { running: this.runningOf(s) }));
      if (await F.writeAtomicAsync(p.head, text, () => ok() && this.gen(id) === g0)) {
        this.sigs.set(id, sigOf(s));
        this.gens.set(id, this.gen(id) + 1);
      }
    }
    end.steps.add('head');
    if (!ok()) return;
    // 5. the journal goes
    await fs.promises.rm(F.journalOf(this.dir, id, rec.id), { force: true });
    end.done = true;
  }
  // an end still on its way, finished at once (flushAll): the steps it has not done
  finishSync(s, end) {
    if (end.done) return;
    end.done = true;
    try {
      if (!end.steps.has('turn')) F.writeTurnFile(this.dir, s.id, end.rec);
      if (!end.steps.has('row')) F.appendIndex(F.pathsOf(this.dir, s.id).index, [F.rowOf(end.rec)]);
      if (end.edits && !end.steps.has('edits')) {
        fs.appendFileSync(path.join(F.pathsOf(this.dir, s.id).folder, 'edits.jsonl'), `${JSON.stringify(end.edits)}\n`, { mode: 0o600 });
        this.noteEdits(s.id, end.edits);
      }
      fs.rmSync(F.journalOf(this.dir, s.id, end.rec.id), { force: true });
    } catch (err) {
      this.log.warn(`  ! could not save the end of a turn of ${s.id}: ${err.message}`);
    }
  }
  // done when the session's turn ends on their way are on disk (at most ms: a drive that hangs does not hang the caller)
  idle(id, ms = 2000) {
    const q = this.ends.get(id);
    if (!q) return Promise.resolve();
    return Promise.race([
      q.chain,
      new Promise((r) => {
        const t = setTimeout(r, ms);
        if (t.unref) t.unref();
      }),
    ]);
  }
  idleAll(ms = 2000) {
    return Promise.all([...this.ends.keys()].map((id) => this.idle(id, ms)));
  }
  // fn after the session's ends being written (or now)
  afterEnds(s, fn) {
    const q = this.ends.get(s.id);
    const run = () => {
      if (this.live(s)) fn();
    };
    if (q) q.chain.then(run);
    else run();
  }

  // ── a finished turn, whole ─────────────────────────────────────────────
  // a row of s.turns → the whole turn: its file (through the cache; or the turn itself while its end is being written)
  // with the row's fields over it (a later change is in the row only) and its whole display. The row alone (a copy,
  // with no events) when the file is gone. The events array is the cached one: a change to it is kept (turnFileChanged
  // writes it)
  turnOf(s, row) {
    if (!row) return row;
    const key = `${s.id}/${row.id}`;
    const q = this.ends.get(s.id);
    const pending = q && q.list.find((x) => x.rec.id === row.id);
    let file = pending ? pending.rec : this.cache.get(key);
    if (!file) {
      try {
        const text = fs.readFileSync(F.turnFileOf(this.dir, s.id, row.id), 'utf8');
        file = JSON.parse(text);
        this.cache.set(key, file, text.length);
      } catch {
        file = null;
      }
    }
    const { display, ...fields } = row; // (own enumerable fields: never the guard of guardRow)
    if (!file) return { ...fields, display };
    return { ...file, ...fields, display: file.display !== undefined ? file.display : display };
  }

  // ── what each turn's file tools wrote (files_changed) ──────────────────
  noteEdits(id, line) {
    const m = this.editLists.get(id);
    if (m) m.set(line.turn, line);
  }
  // → [{ turn, at, files: [[abs, at], …] }] for every finished turn of s, from edits.jsonl. A turn not there yet (moved
  // before it existed, or a stop between its row and its line) is read once from its file and added. summarize(turn) →
  // its line (gm/commits.js turnEditsOf)
  edits(s, summarize) {
    const p = F.pathsOf(this.dir, s.id);
    const file = path.join(p.folder, 'edits.jsonl');
    let have = this.editLists.get(s.id);
    if (!have) {
      have = new Map();
      let text = '';
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        text = '';
      }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const x = JSON.parse(line);
          if (x && F.validId(x.turn) && Array.isArray(x.files)) have.set(x.turn, x);
        } catch {
          /* a line cut short: made again below */
        }
      }
      this.editLists.set(s.id, have);
    }
    const q = this.ends.get(s.id);
    const pendingOf = (r) => q && q.list.find((x) => x.rec.id === r.id);
    const missing = s.turns.filter((r) => !have.has(r.id));
    if (missing.length) {
      const add = [];
      for (const r of missing) {
        const pend = pendingOf(r);
        if (pend) {
          // (its end is being written: its line comes with it)
          have.set(r.id, pend.edits || summarize(pend.rec));
          continue;
        }
        // (read straight from the file: a one-time pass over old turns does not push the LOG's turns out of the cache)
        let t = null;
        try {
          t = F.readTurnFile(this.dir, s.id, r.id);
        } catch {
          t = null;
        }
        const line = summarize({ ...(t || {}), ...F.rowOf(r), events: (t && t.events) || [] });
        have.set(r.id, line);
        add.push(line);
      }
      if (add.length && !this.frozen()) {
        try {
          fs.mkdirSync(p.folder, { recursive: true });
          fs.appendFileSync(file, add.map((x) => `${JSON.stringify(x)}\n`).join(''), { mode: 0o600 });
        } catch (err) {
          this.log.warn(`  ! could not save the edits of ${s.id}: ${err.message}`);
        }
      }
    }
    return s.turns.map((r) => have.get(r.id)).filter(Boolean);
  }

  // ── a finished turn changed afterwards ─────────────────────────────────
  // its events (a skill candidate): its file only
  turnFileChanged(s, rec) {
    this.afterEnds(s, () => {
      try {
        F.rewriteTurnFile(this.dir, s.id, rec);
      } catch (err) {
        this.log.warn(`  ! could not save a turn of ${s.id}: ${err.message}`);
      }
    });
  }
  // its row's fields (result, clientStats): a patch line in the index, then the head
  turnRowChanged(s, rec, keys) {
    const set = {};
    for (const k of keys) if (rec[k] !== undefined) set[k] = rec[k];
    if (!Object.keys(set).length) return;
    this.afterEnds(s, () => {
      const st = this.idx.get(s.id) || { lines: s.turns.length, patches: 0 };
      this.idx.set(s.id, st);
      try {
        F.patchTurnRow(this.dir, s.id, s.turns, rec.id, set, st);
      } catch (err) {
        this.log.warn(`  ! could not save a turn of ${s.id}: ${err.message}`);
      }
      this.head(s);
    });
  }

  // a session rewound or undone: rewrite index.jsonl, messages.json, head, and any restored turn files
  rewound(s, { restoreTurns = [] } = {}) {
    if (this.frozen()) return;
    clearTimeout(this.timers.get(s.id));
    this.timers.delete(s.id);
    try {
      for (const rec of restoreTurns) {
        if (rec && F.validId(rec.id)) {
          F.writeTurnFile(this.dir, s.id, rec);
          this.cache.set(`${s.id}/${rec.id}`, rec, JSON.stringify(rec).length);
        }
      }
      const p = F.pathsOf(this.dir, s.id);
      F.writeIndex(p.index, s.turns.map(F.rowOf));
      this.idx.set(s.id, { lines: s.turns.length, patches: 0 });
      this.editLists.delete(s.id);
      this.marks.delete(s.id);
      this.head(s);
    } catch (err) {
      this.log.warn(`  ! could not save rewound session ${s.id}: ${err.message}`);
    }
  }

  // ── a session removed, a stop, a file put back ─────────────────────────
  // (s is out of SessionStore's list already: its ends being written stop)
  removed(s) {
    clearTimeout(this.timers.get(s.id));
    this.timers.delete(s.id);
    for (const m of [this.form, this.marks, this.sigs, this.gens, this.idx, this.editLists]) m.delete(s.id);
    for (const key of [...this.cache.map.keys()]) if (key.startsWith(`${s.id}/`)) this.cache.delete(key);
    try {
      F.removeSessionFiles(this.dir, s.id);
    } catch {
      /* a file still open (Windows): the next start moves the folder to sessions-trash/ */
    }
  }
  // everything at once (a stop, a restart's handover): the running turns' journals, the ends still on their way, the heads
  flushAll() {
    if (this.frozen()) return;
    for (const s of this.sessions.values()) {
      if (!this.is2(s)) continue;
      const run = this.runs.get(s.id);
      if (run) this.flush(s, run, { head: false });
      const q = this.ends.get(s.id);
      if (q) for (const end of q.list) this.finishSync(s, end);
      this.head(s);
    }
  }
  // a file of a form-2 session a command changed or removed (the outcome guard, server/written.js onRestore): written
  // again from memory. → true when it was
  restore(s, abs) {
    const rel = path.relative(this.dir, abs).split(/[\\/]/);
    if (rel[1] === 'turns') {
      const row = rel[2] && s.turns.find((x) => `${x.id}.json` === rel[2]);
      if (!row) return false;
      // only a turn whose events are in memory (the cache, or its end being written): the file on disk is not to be
      // trusted now
      const q = this.ends.get(s.id);
      const pending = q && q.list.find((x) => x.rec.id === row.id);
      const file = pending ? pending.rec : this.cache.get(`${s.id}/${row.id}`);
      if (!file || !Array.isArray(file.events)) return false;
      const { display, ...fields } = row;
      F.rewriteTurnFile(this.dir, s.id, { ...file, ...fields, display: file.display !== undefined ? file.display : display });
      return true;
    }
    if (rel[1] === 'index.jsonl') {
      F.writeIndex(F.pathsOf(this.dir, s.id).index, s.turns.map(F.rowOf));
      this.idx.set(s.id, { lines: s.turns.length, patches: 0 });
      return true;
    }
    this.marks.delete(s.id); // (messages.json written again even if they did not change)
    this.head(s);
    return true;
  }
}
