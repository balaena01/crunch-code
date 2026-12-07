// CrunchServer's mailboxes (docs/internal/crunch-server.md 2 and 3). Our own loop (server/agent.js) puts each step's
// request here instead of calling a model's API (relayCompletion: the same answer as streamCompletion), and the
// partner comes for it (server/crunch-server/api.js: GET /v1/jobs/next) and sends its answer back in pieces.
//   job states: waiting (in its partner's queue) → taken (a partner has it, for a lease) → done | cancelled | gone
//   lease: every call of the partner about the job renews it (LEASE_MS). When it runs out, the job goes back to the
//          front of the queue with `resume` (the last piece taken and the text so far); the same partner may go on
//   idle: after the job is taken, the first piece of the answer, and every next one, must come within IDLE_MS
//         (CRUNCH_PARTNER_IDLE_TIMEOUT, seconds); else the turn stops (err.partner.silent)
//   waiting has no limit: STOP (the turn's signal) cancels the job
//   refresh(): words the user sent while the job still waited (steer) are put into it before it is handed out
//   new_from / reset / full: from the second job of a conversation on, only the messages new since the partner's last
//                job of it (and the tool list only when it changed); the whole conversation on the safe side (take)
//   the job's JSON carries its words for the partner in `note` (never text after the JSON)
// Only the job's partner can see it: a job id of another partner, or one this server does not know, is job_unknown.
//   images: a request over LIMITS.jobBytes gets its pictures as links (GET /v1/jobs/:id/images/<n>), not inline
//   files: what the partner sends (POST /v1/jobs/:id/files) goes into the session's scratch folder, partner/
import crypto from 'node:crypto';
import path from 'node:path';
import { envOf } from '../env.js';
import { saveFile, PARTNER_FOLDER } from './files.js';

const secs = (name, d, min = 5) => Math.max(min, Number(envOf(name)) || d) * 1000;
// CRUNCH_PARTNER_LEASE / CRUNCH_PARTNER_IDLE_TIMEOUT (seconds): shorter in the tests
export const LEASE_MS = secs('PARTNER_LEASE', 120, 2);
export const IDLE_MS = secs('PARTNER_IDLE_TIMEOUT', 600);
export const LIMITS = { answerBytes: 2 * 1024 * 1024, argBytes: 4 * 1024 * 1024, jobBytes: 32 * 1024 * 1024, fileBytes: 20 * 1024 * 1024, filesPerJob: 10 };
const KEEP_ENDED_MS = 10 * 60 * 1000; // an ended job answers 409 / 410 for this long, then job_unknown
// what a partner is told first, at the end of the system message of its requests (server/agent.js) and in the MCP
// door's instructions (mcp.js): the worker's rule recommended in docs/guide/crunch-server.md
export const PARTNER_NOTE = "You work for this user through CrunchServer. Besides the tools in this request (Crunch Code runs them on the user's PC, as its permission settings say), you may freely use your own machine and your own tools (image generation and the like). Send the pictures and files you make with your answer, as files: over HTTP POST /v1/jobs/<job>/files, over MCP crunch_send_file. When you send a file, also write its saved path (the answer to the upload gives it) in your answer text: the user's screen shows the file from there.";
const SEEN_MS = 60 * 1000; // "connected": a waiting GET now, or a request this recently

// a job's `note`: how to answer it, and what its messages are (a field of the JSON, never words after it)
function jobNote(id, from, how) {
  const answer = how === 'mcp' ? `Answer with crunch_send_text, then crunch_call_tools or crunch_finish, giving job "${id}".` : `Answer with POST /v1/jobs/${id}/events, then POST /v1/jobs/${id}/done (or /completion at once).`;
  const part = from > 0 ? `request.messages are only the messages after the first ${from} of this conversation (new_from): add them to what you have. If you no longer have the earlier ones, ${how === 'mcp' ? 'call crunch_full_request with this job' : `GET /v1/jobs/${id}/full`}.` : 'request.messages are the whole conversation (full); if reset is true, drop what you had of it.';
  return `${answer} ${part} When you send a file, also write its saved path in your answer text.`;
}

// an error of the partner's request: its HTTP status and code (api.js answers { error: { code, message } })
export const callError = (status, code, message = code) => Object.assign(new Error(message), { status, code });
// a turn error with a key (sessions.js words it in the reader's language)
const keyed = (key, vars, text) => Object.assign(new Error(text), { key, vars });
const hashOf = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex');
const later = (fn, ms) => {
  const t = setTimeout(fn, ms);
  if (t.unref) t.unref();
  return t;
};

export class Relay {
  // registry: the partners (registry.js); waitShowMs: a job not taken this long gets its "waiting" line
  // seenMs: how long after its last request a partner still counts as connected (SEEN_MS; shorter in the tests)
  constructor({ registry, leaseMs = LEASE_MS, idleMs = IDLE_MS, waitShowMs = 1500, jobBytes = LIMITS.jobBytes, seenMs = SEEN_MS, now = () => Date.now() } = {}) {
    this.registry = registry;
    this.seenMs = seenMs;
    this.jobBytes = jobBytes;
    this.leaseMs = leaseMs;
    this.idleMs = idleMs;
    this.waitShowMs = waitShowMs;
    this.now = now;
    this.jobs = new Map(); // id → job (live, and ended ones for KEEP_ENDED_MS)
    this.queues = new Map(); // partner → [job] waiting, oldest first
    this.waiters = new Map(); // partner → [{ resolve, alive, timer }]
    this.seen = new Map(); // partner → { at, node }
    this.seenTimers = new Map(); // partner → the timer that tells the page when "connected" ends (noteSeen)
    this.convs = new Map(); // partner|conversation → { len, hash }
    this.listeners = new Set(); // (partner) → a partner's status changed (the page's list)
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(partner) {
    for (const fn of this.listeners) {
      try {
        fn(partner);
      } catch {
        /* a listener's trouble is its own */
      }
    }
  }

  queue(partner) {
    if (!this.queues.has(partner)) this.queues.set(partner, []);
    return this.queues.get(partner);
  }

  takenCount(partner) {
    let n = 0;
    for (const j of this.jobs.values()) if (j.partner === partner && j.state === 'taken') n++;
    return n;
  }

  // ── our loop's side ───────────────────────────────────────────────────
  // → the answer as streamCompletion gives it: { content, reasoning, toolCalls, usage, finishReason }
  // scratch: the session's scratch folder (the partner's files go into its partner/ folder), or null
  ask(partner, { kind = 'chat', conversation = '', label = partner, step = 1, body, refresh = null, signal = null, onFirst = () => {}, onDelta = () => {}, onNote = () => {}, scratch = null }) {
    return new Promise((resolve, reject) => {
      const job = {
        id: `j${crypto.randomBytes(5).toString('hex')}`,
        partner,
        kind,
        conversation,
        label,
        step,
        body,
        refresh,
        state: 'waiting',
        createdAt: this.now(),
        takenAt: 0,
        accepted: 0,
        tries: 0,
        resume: null,
        newFrom: 0,
        reset: false,
        waitShown: false,
        first: true,
        out: { content: '', reasoning: '', toolCalls: [], usage: null, finishReason: null },
        bytes: 0,
        scratch,
        images: null, // the pictures handed out as links (a request over jobBytes)
        files: 0,
        resolve,
        reject,
        onFirst,
        onDelta,
        onNote,
        lease: null,
        idle: null,
        show: null,
      };
      const onAbort = () => this.cancel(job);
      job.offAbort = () => signal && signal.removeEventListener('abort', onAbort);
      if (signal) {
        if (signal.aborted) return reject(new Error('aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.jobs.set(job.id, job);
      this.queue(partner).push(job);
      job.show = later(() => {
        if (job.state !== 'waiting' || job.waitShown) return;
        job.waitShown = true;
        job.onNote('wait', { label });
      }, this.waitShowMs);
      this.feed(partner);
      this.changed(partner);
    });
  }

  // the turn was stopped
  cancel(job) {
    if (job.state === 'done' || job.state === 'cancelled' || job.state === 'gone') return;
    this.end(job, 'cancelled');
    job.reject(new Error('aborted'));
  }

  end(job, state) {
    const wasQueued = job.state === 'waiting';
    job.state = state;
    for (const t of ['lease', 'idle', 'show']) clearTimeout(job[t]);
    if (job.offAbort) job.offAbort();
    if (wasQueued) {
      const q = this.queue(job.partner);
      const i = q.indexOf(job);
      if (i >= 0) q.splice(i, 1);
    }
    job.body = null; // the conversation is not kept past the step
    job.refresh = null;
    job.images = null;
    later(() => this.jobs.delete(job.id), KEEP_ENDED_MS);
    this.changed(job.partner);
    this.feed(job.partner);
  }

  fail(job, err) {
    if (job.state !== 'waiting' && job.state !== 'taken') return;
    this.end(job, 'gone');
    job.reject(err);
  }

  // ── handing jobs out ──────────────────────────────────────────────────
  feed(partner) {
    const waiters = this.waiters.get(partner) || [];
    const q = this.queue(partner);
    const p = this.registry ? this.registry.get(partner) : null;
    const max = p ? p.parallel : 2;
    while (waiters.length && q.length && this.takenCount(partner) < max) {
      const w = waiters.shift();
      clearTimeout(w.timer);
      if (!w.alive()) continue;
      const job = q.shift();
      this.take(job);
      w.resolve(this.publicJob(job, { how: w.how }));
    }
  }

  // full: the partner asked for the whole conversation (GET /v1/jobs/next?full=1, crunch_next_request full)
  take(job, { fresh = true } = {}) {
    if (fresh && job.refresh && job.tries === 0) {
      const b = job.refresh();
      if (b) job.body = b;
    }
    if (job.tries === 0) this.linkImages(job);
    // what this partner already has of the conversation: from the second request on, only the messages after it
    // (new_from) and the tool list only when it changed. The whole of it, on the safe side, when: the conversation is
    // new to it (or Crunch Code restarted), its messages changed (CRUNCH shortened them: reset), the job comes back
    // after its lease ran out, the partner asked (full), or it came back / restarted (forget: GET /v1/me, MCP
    // initialize, back after being away). A job with no conversation (a summary, a RAID's planner) is always whole
    const msgs = (job.body && job.body.messages) || [];
    const tools = hashOf((job.body && job.body.tools) || []);
    const key = job.conversation ? `${job.partner}|${job.conversation}` : '';
    const prev = key ? this.convs.get(key) : null;
    job.newFrom = 0;
    job.reset = false;
    job.sameTools = false;
    if (prev && job.tries === 0 && prev.len <= msgs.length && hashOf(msgs.slice(0, prev.len)) === prev.hash) {
      job.newFrom = prev.len;
      job.sameTools = prev.tools === tools;
    } else job.reset = !!prev;
    if (key) this.convs.set(key, { len: msgs.length, hash: hashOf(msgs), tools });
    job.state = 'taken';
    job.takenAt = this.now();
    clearTimeout(job.show);
    if (job.waitShown) job.onNote('picked', { label: job.label });
    job.waitShown = false;
    this.renew(job);
    this.quiet(job);
    this.changed(job.partner);
  }

  // a request over jobBytes: its pictures (image_url data URLs) become links the partner fetches with its token
  // (GET /v1/jobs/:id/images/<n>); a smaller one keeps them inline
  linkImages(job) {
    if (!job.body || !Array.isArray(job.body.messages)) return;
    if (Buffer.byteLength(JSON.stringify(job.body)) <= this.jobBytes) return;
    const images = [];
    const messages = job.body.messages.map((m) => {
      if (!m || !Array.isArray(m.content)) return m;
      return {
        ...m,
        content: m.content.map((p) => {
          const url = p && p.type === 'image_url' && p.image_url && String(p.image_url.url || '');
          if (!url || !url.startsWith('data:')) return p;
          images.push(url);
          return { type: 'image_url', image_url: { url: `/v1/jobs/${job.id}/images/${images.length - 1}` } };
        }),
      };
    });
    if (!images.length) return;
    job.images = images;
    job.body = { ...job.body, messages };
  }

  // GET /v1/jobs/:id/images/<n> → { mime, bytes }
  image(partner, id, n) {
    const job = this.own(partner, id);
    const url = job.images && job.images[Number(n)];
    const m = url && /^data:([\w/+.-]+);base64,(.*)$/s.exec(url);
    if (!m) throw callError(404, 'not_found', 'no such picture in this job');
    this.renew(job);
    return { mime: m[1], bytes: Buffer.from(m[2], 'base64') };
  }

  // POST /v1/jobs/:id/files { name, mime, data (base64) } → { path, name, bytes }: into the session's scratch folder,
  // partner/ (a name already there gets -2, -3 …). The LOG gets its line (onNote 'file')
  addFile(partner, id, body = {}) {
    const job = this.own(partner, id);
    this.claim(job);
    if (!job.scratch) throw callError(409, 'no_place', 'this job has no folder for files');
    if (job.files >= LIMITS.filesPerJob) throw callError(429, 'rate_limited', `at most ${LIMITS.filesPerJob} files a job`);
    const data = typeof body.data === 'string' ? Buffer.from(body.data, 'base64') : null;
    if (!data || !data.length) throw callError(400, 'bad_request', 'data (base64) is missing');
    if (data.length > LIMITS.fileBytes) throw callError(413, 'too_large', `a file is at most ${LIMITS.fileBytes} bytes`);
    const f = saveFile(path.join(job.scratch, PARTNER_FOLDER), { name: body.name, mime: body.mime, data });
    job.files++;
    job.onNote('file', { label: job.label, name: f.name, kind: f.kind, size: f.size, path: f.file });
    return { path: f.file, name: f.name, bytes: data.length };
  }

  // the lease: any call about the job renews it; when it runs out the job goes back to the queue
  renew(job) {
    clearTimeout(job.lease);
    job.lease = later(() => {
      if (job.state !== 'taken') return;
      clearTimeout(job.idle);
      job.state = 'waiting';
      job.tries++;
      job.resume = { accepted_seq: job.accepted, text_so_far: job.out.content };
      job.waitShown = true;
      job.onNote('lost', { label: job.label });
      this.queue(job.partner).unshift(job);
      this.changed(job.partner);
      this.feed(job.partner);
    }, this.leaseMs);
  }

  // the answer's next piece must come within idleMs
  quiet(job) {
    clearTimeout(job.idle);
    job.idle = later(() => {
      if (job.state !== 'taken') return;
      const min = Math.round(this.idleMs / 60000) || 1;
      this.fail(job, keyed('err.partner.silent', { label: job.label, min }, `no answer from ${job.label} for ${min} min`));
    }, this.idleMs);
  }

  // the job as the partner gets it. JSON only: the words for the partner are in `note` (never after the JSON).
  // request.messages: the messages from new_from on (full: the whole conversation, the system message first);
  // request.tools: left out when tools_unchanged. whole: give the whole conversation now (GET /v1/jobs/:id/full)
  publicJob(job, { whole = false, how = 'http' } = {}) {
    const msgs = (job.body && job.body.messages) || [];
    const from = whole ? 0 : job.newFrom;
    const sameTools = !whole && from > 0 && job.sameTools;
    const request = from > 0 || sameTools ? { ...job.body, messages: msgs.slice(from) } : job.body;
    if (sameTools && request) delete request.tools;
    return {
      job: job.id,
      kind: job.kind,
      conversation: job.conversation,
      step: job.step,
      created_at: new Date(job.createdAt).toISOString(),
      full: from === 0,
      new_from: from,
      messages_total: msgs.length,
      reset: !whole && job.reset,
      tools_unchanged: sameTools,
      resume: job.resume,
      request,
      limits: { lease_seconds: Math.round(this.leaseMs / 1000), answer_bytes: LIMITS.answerBytes, argument_bytes: LIMITS.argBytes },
      note: jobNote(job.id, from, how),
    };
  }

  // GET /v1/jobs/:id/full, crunch_full_request: the whole conversation of a job the partner holds (it lost its own
  // copy). The next jobs of the conversation go on from this one
  whole(partner, id, how = 'http') {
    const job = this.own(partner, id);
    this.renew(job);
    return this.publicJob(job, { whole: true, how });
  }

  // the partner came back or restarted (GET /v1/me, MCP initialize, back after being away): it may have lost what it
  // had, so every conversation of it starts whole again
  forget(partner) {
    for (const k of [...this.convs.keys()]) if (k.startsWith(`${partner}|`)) this.convs.delete(k);
  }

  // ── the partner's side ────────────────────────────────────────────────
  // a request of this partner came (from node): for its status on the page
  noteSeen(partner, node) {
    const was = this.status(partner).connected;
    this.seen.set(partner, { at: this.now(), node: node || null });
    // "connected" ends seenMs after its last request when no wait is open: the page's list is told then (it reads no
    // more by itself), and now when the partner was away
    clearTimeout(this.seenTimers.get(partner));
    this.seenTimers.set(
      partner,
      later(() => {
        this.seenTimers.delete(partner);
        this.changed(partner);
      }, this.seenMs + 100),
    );
    if (!was) {
      // (back after being away: it may have restarted meanwhile, so its conversations start whole again)
      this.forget(partner);
      this.changed(partner);
    }
  }

  openWaits(partner) {
    return (this.waiters.get(partner) || []).length;
  }

  // the next job, or null after waitMs. alive(): the request is still open (a job is never handed to a closed one).
  // full: the partner lost its conversations (it restarted): every one starts whole again (forget). how: 'http' or
  // 'mcp', for the job's note
  next(partner, { waitMs = 0, alive = () => true, full = false, how = 'http' } = {}) {
    if (full) this.forget(partner);
    const q = this.queue(partner);
    const p = this.registry ? this.registry.get(partner) : null;
    const max = p ? p.parallel : 2;
    if (q.length && this.takenCount(partner) < max) {
      const job = q.shift();
      this.take(job);
      return Promise.resolve(this.publicJob(job, { how }));
    }
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const list = this.waiters.get(partner) || [];
      this.waiters.set(partner, list);
      const w = { resolve, alive, how };
      w.timer = later(() => {
        const i = list.indexOf(w);
        if (i >= 0) list.splice(i, 1);
        this.changed(partner);
        resolve(null);
      }, waitMs);
      list.push(w);
      this.changed(partner);
    });
  }

  // a closed request's wait: taken out at once
  dropWaits(partner, alive) {
    const list = this.waiters.get(partner) || [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].alive === alive) {
        clearTimeout(list[i].timer);
        list.splice(i, 1);
      }
    }
    this.changed(partner);
  }

  // the job, when it is this partner's; its ended states answer as errors (except for view)
  own(partner, id, { ended = false } = {}) {
    const job = this.jobs.get(String(id || ''));
    if (!job || job.partner !== partner) throw callError(404, 'job_unknown', 'no such job for this partner');
    if (ended) return job;
    if (job.state === 'cancelled') throw callError(410, 'job_cancelled', 'the user stopped this turn');
    if (job.state === 'gone') throw callError(410, 'job_gone', 'this job ended without an answer');
    if (job.state === 'done') throw callError(409, 'job_done', 'this job has its answer already');
    return job;
  }

  // the same partner goes on with a job whose lease ran out (it came back before anyone else took it)
  claim(job) {
    if (job.state === 'waiting') {
      const q = this.queue(job.partner);
      const i = q.indexOf(job);
      if (i >= 0) q.splice(i, 1);
      this.take(job, { fresh: false });
    }
    if (job.state !== 'taken') throw callError(409, 'job_taken', 'this job is not open for an answer');
    this.renew(job);
  }

  view(partner, id) {
    const job = this.own(partner, id, { ended: true });
    if (job.state === 'taken') this.renew(job);
    return { job: job.id, state: job.state, accepted_seq: job.accepted, resume: job.state === 'waiting' ? job.resume : null };
  }

  started(job) {
    if (!job.first) return;
    job.first = false;
    job.onFirst();
  }

  addText(job, kind, text) {
    const t = String(text == null ? '' : text);
    if (!t) return;
    job.bytes += Buffer.byteLength(t);
    if (job.bytes > LIMITS.answerBytes) {
      this.fail(job, keyed('err.partner.tooLong', { label: job.label }, `${job.label} sent more than ${LIMITS.answerBytes} bytes in one step`));
      throw callError(413, 'too_large', 'the answer of this step is too large');
    }
    this.started(job);
    if (kind === 'thinking') job.out.reasoning += t;
    else job.out.content += t;
    job.onDelta(kind, t);
  }

  addCall(job, c) {
    const calls = job.out.toolCalls;
    let i = Number.isInteger(c.index) ? c.index : -1;
    if (i < 0 && c.id) i = calls.findIndex((x) => x.id === c.id);
    if (i < 0) i = calls.length;
    const slot = (calls[i] = calls[i] || { id: '', name: '', arguments: '' });
    if (c.id) slot.id = String(c.id).slice(0, 80);
    if (c.name) slot.name = String(c.name).slice(0, 120);
    const args = c.arguments !== undefined ? (typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments)) : '';
    const delta = c.arguments_delta !== undefined ? String(c.arguments_delta) : '';
    if (args) slot.arguments = args;
    if (delta) slot.arguments += delta;
    if (Buffer.byteLength(slot.arguments) > LIMITS.argBytes) {
      this.fail(job, keyed('err.partner.tooLong', { label: job.label }, `${job.label} sent a tool call larger than ${LIMITS.argBytes} bytes`));
      throw callError(413, 'too_large', 'a tool call is too large');
    }
    this.started(job);
  }

  // an OpenAI chat.completion.chunk: its delta, as streamCompletion reads it
  addChunk(job, chunk) {
    if (chunk && chunk.usage) job.out.usage = chunk.usage;
    const choice = chunk && chunk.choices && chunk.choices[0];
    if (!choice) return;
    if (choice.finish_reason) job.out.finishReason = choice.finish_reason;
    const d = choice.delta || {};
    if (d.reasoning_content) this.addText(job, 'thinking', d.reasoning_content);
    if (d.content) this.addText(job, 'text', d.content);
    for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
      const i = Number.isInteger(tc.index) ? tc.index : job.out.toolCalls.length;
      const slot = (job.out.toolCalls[i] = job.out.toolCalls[i] || { id: '', name: '', arguments: '' });
      if (tc.id) slot.id = String(tc.id).slice(0, 80);
      if (tc.function && tc.function.name) slot.name += String(tc.function.name);
      if (tc.function && tc.function.arguments) slot.arguments += String(tc.function.arguments);
      this.started(job);
    }
  }

  // POST /v1/jobs/:id/events { seq, events } → { accepted_seq }. A seq at or below the last one taken is a repeat
  // (a reconnection sending again): nothing is added
  events(partner, id, body = {}) {
    const job = this.own(partner, id);
    this.claim(job);
    const seq = Number(body.seq);
    if (!Number.isInteger(seq) || seq < 1) throw callError(400, 'bad_request', 'seq must be a whole number from 1');
    if (!Array.isArray(body.events)) throw callError(400, 'bad_request', 'events must be a list');
    if (seq <= job.accepted) return { accepted_seq: job.accepted };
    let content = false;
    for (const ev of body.events.slice(0, 500)) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'text' || ev.type === 'thinking') {
        this.addText(job, ev.type, ev.text);
        content = true;
      } else if (ev.type === 'tool_call') {
        this.addCall(job, ev);
        content = true;
      } else if (ev.type === 'usage') job.out.usage = { prompt_tokens: Number(ev.prompt_tokens) || 0, completion_tokens: Number(ev.completion_tokens) || 0 };
      else if (ev.type === 'openai_chunk') {
        this.addChunk(job, ev.chunk);
        content = true;
      }
      // heartbeat: the lease is renewed by the call itself
    }
    job.accepted = seq;
    if (content) this.quiet(job);
    return { accepted_seq: job.accepted };
  }

  // the next piece with no number of its own (the MCP tools, mcp.js): one after the last one taken
  append(partner, id, events) {
    const job = this.own(partner, id);
    return this.events(partner, id, { seq: job.accepted + 1, events });
  }

  finish(job) {
    const out = job.out;
    out.toolCalls = out.toolCalls.filter((tc) => tc && tc.name);
    if (!out.finishReason) out.finishReason = out.toolCalls.length ? 'tool_calls' : 'stop';
    this.started(job);
    this.end(job, 'done');
    job.resolve(out);
  }

  // POST /v1/jobs/:id/done { finish_reason?, usage? }
  done(partner, id, body = {}) {
    const job = this.own(partner, id);
    this.claim(job);
    if (['stop', 'tool_calls', 'length'].includes(body.finish_reason)) job.out.finishReason = body.finish_reason;
    if (body.usage && typeof body.usage === 'object') job.out.usage = { prompt_tokens: Number(body.usage.prompt_tokens) || 0, completion_tokens: Number(body.usage.completion_tokens) || 0 };
    this.finish(job);
    return { ok: true };
  }

  // POST /v1/jobs/:id/completion: an OpenAI chat.completion (no stream), the whole answer at once
  completion(partner, id, body = {}) {
    const job = this.own(partner, id);
    this.claim(job);
    const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
    const m = choice && choice.message;
    if (!m || typeof m !== 'object') throw callError(400, 'bad_request', 'choices[0].message is missing');
    if (m.reasoning_content) this.addText(job, 'thinking', m.reasoning_content);
    const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.type === 'text' ? p.text : '')).join('') : '';
    if (text) this.addText(job, 'text', text);
    (Array.isArray(m.tool_calls) ? m.tool_calls : []).forEach((tc, index) => this.addCall(job, { index, id: tc && tc.id, name: tc && tc.function && tc.function.name, arguments: tc && tc.function && tc.function.arguments }));
    if (choice.finish_reason) job.out.finishReason = choice.finish_reason;
    if (body.usage) job.out.usage = body.usage;
    this.finish(job);
    return { ok: true };
  }

  // POST /v1/jobs/:id/fail { message }: the partner cannot answer
  failed(partner, id, body = {}) {
    const job = this.own(partner, id);
    const why = String((body && body.message) || 'no reason given').replace(/\s+/g, ' ').trim().slice(0, 300);
    this.fail(job, keyed('err.partner.failed', { label: job.label, why }, `${job.label} could not answer: ${why}`));
    return { ok: true };
  }

  // the page's view of a partner
  status(partner) {
    const s = this.seen.get(partner);
    const waits = this.openWaits(partner);
    let taken = 0;
    for (const j of this.jobs.values()) if (j.partner === partner && j.state === 'taken') taken++;
    return {
      connected: waits > 0 || !!(s && this.now() - s.at < this.seenMs),
      lastSeen: s ? s.at : null,
      from: s && s.node ? s.node.name || s.node.ip : null,
      waiting: this.queue(partner).length,
      taken,
    };
  }

  // a partner taken off (or switched off): its waiting jobs fail, its open waits end
  closePartner(partner, err) {
    for (const j of [...this.jobs.values()]) if (j.partner === partner) this.fail(j, err);
    for (const w of this.waiters.get(partner) || []) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.waiters.delete(partner);
    this.changed(partner);
  }
}

// streamCompletion's twin for a CrunchServer model (server/agent.js): config.relay = { relay, partner, conversation,
// label }. refresh(): a newer request (the words sent while it waited), or null; onNote(kind, vars): the lines of
// the LOG (wait, picked, lost)
export function relayCompletion({ config, body, signal, onFirst, onDelta, refresh = null, onNote = () => {}, kind = 'chat', step = 1 }) {
  const r = config.relay;
  return r.relay.ask(r.partner, { kind, conversation: r.conversation, label: r.label, step, body, refresh, signal, onFirst, onDelta, onNote, scratch: config.scratch || null });
}
