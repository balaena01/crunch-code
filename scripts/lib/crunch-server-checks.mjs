// Checks for CrunchServer (docs/internal/crunch-server.md): outside AI partners as models. No real model, no outside
// service, no real Tailscale: the partner is played in this process (the unit checks) or by
// scripts/fixtures/fake-partner.mjs (the server checks).
//   crunchServerUnitChecks({ check, tmp })  the mailbox (server/crunch-server/relay.js) and our own loop with it
// The caller imports scripts/lib/test-env.mjs first (server modules read the data folder when they load).
//   crunchServerServerChecks({ check, root, tmp })  a test server (the mock model, a test door on 127.0.0.1, no
//     Tailscale) and the fake partner: the page's routes, the door's checks, turns through the partner (text, a tool
//     call through the BOSS, words merged while waiting, a dropped connection, the idle stop, STOP), the limits, and
//     the token kept out of every file and answer
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = (v) => JSON.stringify(v);
const caught = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};
const rejected = async (p) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
};

export const crunchServerStats = { checks: 0, failed: 0 };

// a phone for the notification check (as scripts/lib/gm-checks.mjs fakePhone): a push service on 127.0.0.1 (the test
// server runs with CRUNCH_PUSH_ALLOW_LOCAL=1) with the device's own keys, so it reads what arrives (RFC 8291).
// request(method, path, body) → { status, json }. → { got: [{ message }], close() }, or null when refused
async function fakePhone(request) {
  const crypto = await import('node:crypto');
  const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
  const ua = crypto.createECDH('prime256v1');
  const uaPublic = ua.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const got = [];
  const svc = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (x) => chunks.push(x));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      let message = null;
      try {
        const salt = body.subarray(0, 16);
        const idlen = body[20];
        const asPublic = body.subarray(21, 21 + idlen);
        const ikm = hmac(hmac(authSecret, ua.computeSecret(asPublic)), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
        const prk = hmac(salt, ikm);
        const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
        const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
        const ct = body.subarray(21 + idlen);
        const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
        d.setAuthTag(ct.subarray(ct.length - 16));
        const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
        message = JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString('utf8'));
      } catch (err) {
        message = { error: err.message };
      }
      got.push({ at: Date.now(), message });
      res.writeHead(201);
      res.end();
    });
  });
  await new Promise((r) => svc.listen(0, '127.0.0.1', r));
  const sub = await request('POST', '/api/push/subscribe', { subscription: { endpoint: `http://127.0.0.1:${svc.address().port}/push/cs-phone`, keys: { p256dh: b64u(uaPublic), auth: b64u(authSecret) } }, label: 'crunchserver test phone' });
  if (sub.status !== 201) {
    svc.close();
    return null;
  }
  return {
    got,
    close: async () => {
      await request('DELETE', `/api/push/${sub.json.id}`);
      svc.close();
    },
  };
}

// the relay's timers do not hold the process open (unref): this does, while the checks wait on them
export async function crunchServerUnitChecks(args) {
  const hold = setInterval(() => {}, 1000);
  try {
    await unitChecks(args);
  } finally {
    clearInterval(hold);
  }
}

async function unitChecks({ check: outer, tmp }) {
  const check = (ok, msg) => {
    crunchServerStats.checks++;
    if (!ok) crunchServerStats.failed++;
    outer(ok, `crunchserver: ${msg}`);
  };
  const { Relay } = await import('../../server/crunch-server/relay.js');
  const { PartnerRegistry } = await import('../../server/crunch-server/registry.js');
  const parallel = { a: 2, b: 2, one: 1 };
  const registry = { get: (id) => (parallel[id] ? { id, parallel: parallel[id] } : null) };
  const body = (text, extra = {}) => ({ model: 'a', messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: text }], ...extra });

  // 1. text in pieces, the answer as streamCompletion gives it; a repeated seq adds nothing; the ended job answers 409
  {
    const r = new Relay({ registry, waitShowMs: 20 });
    const notes = [];
    const deltas = [];
    let first = 0;
    const ans = r.ask('a', { conversation: 'c1', label: 'Muse', body: body('hi'), onFirst: () => first++, onDelta: (k, t) => deltas.push(`${k}:${t}`), onNote: (k) => notes.push(k) });
    await sleep(60);
    const job = await r.next('a', { waitMs: 1000 });
    r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'Hel' }] });
    r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'Hel' }] }); // the same piece again (a reconnection)
    r.events('a', job.job, { seq: 2, events: [{ type: 'thinking', text: 'hm' }, { type: 'text', text: 'lo' }] });
    r.done('a', job.job, { finish_reason: 'stop', usage: { prompt_tokens: 12, completion_tokens: 3 } });
    const out = await ans;
    const late = caught(() => r.events('a', job.job, { seq: 3, events: [] }));
    check(out.content === 'Hello' && out.reasoning === 'hm' && out.finishReason === 'stop' && out.usage.prompt_tokens === 12 && first === 1 && J(deltas) === J(['text:Hel', 'thinking:hm', 'text:lo']), `text in pieces, a repeated seq ignored (${J(out)} ${J(deltas)})`);
    check(J(notes) === J(['wait', 'picked']) && job.request.messages[1].content === 'hi' && job.kind === 'chat' && job.conversation === 'c1' && job.new_from === 0 && job.reset === false, `a job not taken at once gets its waiting line, then "picked" (${J(notes)})`);
    check(late && late.status === 409 && late.code === 'job_done', `an answered job takes no more pieces: 409 job_done (${late && late.code})`);
  }

  // 2. tool calls (in pieces), and the whole answer at once (an OpenAI chat.completion)
  {
    const r = new Relay({ registry });
    const ans = r.ask('a', { body: body('read it') });
    const job = await r.next('a', { waitMs: 1000 });
    r.events('a', job.job, { seq: 1, events: [{ type: 'tool_call', index: 0, id: 'call_1', name: 'read_file', arguments_delta: '{"path":' }, { type: 'tool_call', index: 0, arguments_delta: '"README.md"}' }] });
    r.done('a', job.job, {});
    const out = await ans;
    check(out.finishReason === 'tool_calls' && out.toolCalls.length === 1 && out.toolCalls[0].name === 'read_file' && out.toolCalls[0].arguments === '{"path":"README.md"}' && out.toolCalls[0].id === 'call_1', `a tool call in pieces (${J(out.toolCalls)})`);
    const ans2 = r.ask('a', { body: body('again') });
    const job2 = await r.next('a', { waitMs: 1000 });
    r.completion('a', job2.job, { choices: [{ message: { role: 'assistant', content: 'Sure.', tool_calls: [{ id: 'c9', type: 'function', function: { name: 'list_dir', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
    const out2 = await ans2;
    check(out2.content === 'Sure.' && out2.toolCalls[0].name === 'list_dir' && out2.finishReason === 'tool_calls', `the whole answer at once (${J(out2)})`);
  }

  // 3. STOP: the job is cancelled; the partner's next piece gets 410 job_cancelled; its state says cancelled
  {
    const r = new Relay({ registry });
    const ac = new AbortController();
    const ans = r.ask('a', { body: body('long'), signal: ac.signal });
    const job = await r.next('a', { waitMs: 1000 });
    ac.abort();
    const err = await rejected(ans);
    const e2 = caught(() => r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'x' }] }));
    check(err && /aborted/.test(err.message) && e2 && e2.status === 410 && e2.code === 'job_cancelled' && r.view('a', job.job).state === 'cancelled', `STOP cancels the job (${e2 && e2.code})`);
    // a waiting job STOPped before anyone took it leaves the mailbox
    const ac2 = new AbortController();
    const w = r.ask('a', { body: body('never taken'), signal: ac2.signal });
    ac2.abort();
    await rejected(w);
    check((await r.next('a', { waitMs: 0 })) === null, 'a job stopped while it waited leaves the mailbox');
  }

  // 4. the lease: the partner goes quiet, the job goes back to the mailbox with resume, the same partner goes on
  {
    const r = new Relay({ registry, leaseMs: 80, waitShowMs: 5 });
    const notes = [];
    const ans = r.ask('a', { body: body('x'), onNote: (k) => notes.push(k), label: 'Muse' });
    const job = await r.next('a', { waitMs: 1000 });
    r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'part one ' }] });
    await sleep(200);
    const again = await r.next('a', { waitMs: 1000 });
    r.events('a', again.job, { seq: 2, events: [{ type: 'text', text: 'part two' }] });
    r.done('a', again.job, {});
    const out = await ans;
    check(again.job === job.job && again.resume && again.resume.accepted_seq === 1 && again.resume.text_so_far === 'part one ' && out.content === 'part one part two' && notes.includes('lost') && notes[notes.length - 1] === 'picked', `after the lease ran out the job came back with resume and went on (${J(again.resume)} ${J(notes)})`);
    // the same partner may also go on with the job id it held, before it takes the job again
    const ans2 = r.ask('a', { body: body('y') });
    const j2 = await r.next('a', { waitMs: 1000 });
    await sleep(200);
    r.events('a', j2.job, { seq: 1, events: [{ type: 'text', text: 'back' }] });
    r.done('a', j2.job, {});
    check((await ans2).content === 'back', 'the same partner goes on with the job id it held after its lease ran out');
  }

  // 5. no answer for the idle time: the turn stops with err.partner.silent
  {
    const r = new Relay({ registry, idleMs: 120 });
    const ans = r.ask('a', { body: body('x'), label: 'Muse' });
    await r.next('a', { waitMs: 1000 });
    const err = await rejected(ans);
    check(err && err.key === 'err.partner.silent' && err.vars.label === 'Muse', `no answer for the idle time stops the turn (${err && err.key})`);
  }

  // 6. another partner's job is not there for it (404); a failure is the turn's error
  {
    const r = new Relay({ registry });
    const ans = r.ask('a', { body: body('x'), label: 'Muse' });
    const job = await r.next('a', { waitMs: 1000 });
    const other = caught(() => r.events('b', job.job, { seq: 1, events: [] }));
    const otherView = caught(() => r.view('b', job.job));
    const unknown = caught(() => r.view('a', 'j0000000000'));
    check((await r.next('b', { waitMs: 0 })) === null && other && other.status === 404 && other.code === 'job_unknown' && otherView && otherView.status === 404 && unknown && unknown.code === 'job_unknown', `another partner sees nothing of the job (${other && other.code})`);
    r.failed('a', job.job, { message: 'my machine is busy' });
    const err = await rejected(ans);
    check(err && err.key === 'err.partner.failed' && err.vars.why === 'my machine is busy', `the partner's failure is the turn's error (${err && err.key})`);
  }

  // 7. new_from: the messages already sent in this conversation; reset when they changed (CRUNCH shortened them)
  {
    const r = new Relay({ registry });
    const m1 = [{ role: 'system', content: 's' }, { role: 'user', content: 'a' }];
    const m2 = [...m1, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
    const m3 = [{ role: 'system', content: 's' }, { role: 'user', content: '[summary]' }, { role: 'user', content: 'd' }];
    const seqs = [];
    for (const msgs of [m1, m2, m3]) {
      const ans = r.ask('a', { conversation: 'cv', body: { model: 'a', messages: msgs } });
      const job = await r.next('a', { waitMs: 1000 });
      seqs.push([job.new_from, job.reset]);
      r.done('a', job.job, {});
      await ans;
    }
    check(J(seqs) === J([[0, false], [2, false], [0, true]]), `new_from marks the new messages; reset after they changed (${J(seqs)})`);
  }

  // 7b. the conversation in parts: the second job has only the new messages and no tool list while it is the same;
  //     whole() gives all of it; a changed tool list comes again; full forgets; a job with no conversation is whole
  {
    const r = new Relay({ registry });
    const tA = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    const tB = [...tA, { type: 'function', function: { name: 'write_file', parameters: {} } }];
    const m1 = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'a' }];
    const m2 = [...m1, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
    const m3 = [...m2, { role: 'assistant', content: 'd' }, { role: 'user', content: 'e' }];
    const m4 = [...m3, { role: 'assistant', content: 'f' }, { role: 'user', content: 'g' }];
    const run = async (messages, tools, { conversation = 'cp', full = false, beforeDone = null } = {}) => {
      const ans = r.ask('a', { conversation, body: { model: 'a', messages, tools } });
      const job = await r.next('a', { waitMs: 1000, full });
      const extra = beforeDone ? beforeDone(job) : null;
      r.done('a', job.job, {});
      await ans;
      return { job, extra };
    };
    const { job: j1 } = await run(m1, tA);
    const { job: j2, extra: j2w } = await run(m2, tA, { beforeDone: (j) => r.whole('a', j.job) });
    const { job: j3 } = await run(m3, tB);
    const { job: j4 } = await run(m4, tB, { full: true });
    const { job: n1 } = await run(m1, tA, { conversation: '' });
    const { job: n2 } = await run(m2, tA, { conversation: '' });
    const texts = (j) => j.request.messages.map((m) => m.content).join(',');
    check(j1.full && j1.new_from === 0 && texts(j1) === 'sys,a' && j1.request.tools.length === 1 && /whole conversation \(full\)/.test(j1.note) && /POST \/v1\/jobs\//.test(j1.note), `the first job is whole, with its note in a field (${texts(j1)})`);
    check(!j2.full && j2.new_from === 2 && j2.messages_total === 4 && texts(j2) === 'b,c' && !('tools' in j2.request) && j2.tools_unchanged && /only the messages after the first 2/.test(j2.note) && j2w.full && texts(j2w) === 'sys,a,b,c' && j2w.request.tools.length === 1, `the second job: only the new messages and no tool list; whole() gives all of it (${texts(j2)} / ${texts(j2w)})`);
    check(!j3.full && texts(j3) === 'd,e' && j3.request.tools.length === 2 && !j3.tools_unchanged && j4.full && !j4.reset && texts(j4).startsWith('sys,') && n1.full && n2.full && texts(n2) === 'sys,a,b,c', `a changed tool list comes again; full forgets (the next one is whole); a job with no conversation is always whole (${texts(j3)} ${j4.full} ${n2.full})`);
  }

  // 7c. on the safe side: a job back after its lease ran out is whole (reset); so is the next job after the partner was
  //     away and came back (it may have restarted meanwhile)
  {
    const r = new Relay({ registry, leaseMs: 120, seenMs: 60 });
    const m1 = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'a' }];
    const m2 = [...m1, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
    const m3 = [...m2, { role: 'assistant', content: 'd' }, { role: 'user', content: 'e' }];
    r.noteSeen('a', null);
    const a1 = r.ask('a', { conversation: 'cl', body: { model: 'a', messages: m1 } });
    const k1 = await r.next('a', { waitMs: 1000 });
    r.done('a', k1.job, {});
    await a1;
    const a2 = r.ask('a', { conversation: 'cl', body: { model: 'a', messages: m2 } });
    const k2 = await r.next('a', { waitMs: 1000 });
    await sleep(260); // no answer: the lease runs out and the job comes back
    const k2b = await r.next('a', { waitMs: 1000 });
    r.done('a', k2b.job, {});
    await a2;
    await sleep(120); // away (no request for longer than seenMs), then back
    r.noteSeen('a', null);
    const a3 = r.ask('a', { conversation: 'cl', body: { model: 'a', messages: m3 } });
    const k3 = await r.next('a', { waitMs: 1000 });
    r.done('a', k3.job, {});
    await a3;
    check(!k2.full && k2b.job === k2.job && k2b.full && k2b.reset && k2b.resume && k3.full, `a job back after its lease ran out is whole; so is the next one after the partner was away (${k2.full} ${k2b.full} ${k2b.reset} ${k3.full})`);
  }

  // 7d. the setup text (server/crunch-server/setup.js): the open doors' addresses, a placeholder without one
  {
    const { setupText, doorUrls } = await import('../../server/crunch-server/setup.js');
    const urls = doorUrls({ open: { name: { open: true, url: 'https://box.tail1.ts.net:8443' }, ip: { open: true, url: 'http://100.64.0.2:3950' } } });
    const ja = setupText({ kind: 'muse', lang: 'ja', urls, lease: 120 });
    const en = setupText({ kind: 'generic', lang: 'en', urls: [], lease: 120 });
    check(urls.length === 2 && ja.includes('`https://box.tail1.ts.net:8443/mcp`（名前の入口）') && ja.includes('`http://100.64.0.2:3950/mcp`（IP の入口）') && ja.includes('GET https://box.tail1.ts.net:8443/v1/me') && /約 120 秒/.test(ja) && /full: true/.test(ja) && /保存先のパスを文にも書く/.test(ja) && en.includes('<the address OPTIONS → MODELS → CrunchServer shows>/mcp') && /full=1/.test(en), 'the setup text has the open doors\' addresses (a placeholder without one), the parts rule, full and the saved path');
  }

  // 8. parallel: a partner holds at most its number of jobs; the next one waits until one is answered
  {
    const r = new Relay({ registry });
    const a1 = r.ask('one', { body: body('1') });
    const a2 = r.ask('one', { body: body('2') });
    const j1 = await r.next('one', { waitMs: 1000 });
    const none = await r.next('one', { waitMs: 0 });
    const waiting = r.next('one', { waitMs: 2000 });
    r.done('one', j1.job, {});
    const j2 = await waiting;
    r.done('one', j2.job, {});
    await Promise.all([a1, a2]);
    check(none === null && j2 && j2.request.messages[1].content === '2', `one job at a time for a partner with parallel 1 (${none})`);
  }

  // 9. too large an answer: 413, and the turn stops
  {
    const r = new Relay({ registry });
    const ans = r.ask('a', { body: body('x'), label: 'Muse' });
    const job = await r.next('a', { waitMs: 1000 });
    const big = 'x'.repeat(2 * 1024 * 1024 + 10);
    const e = caught(() => r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: big }] }));
    const err = await rejected(ans);
    check(e && e.status === 413 && err && err.key === 'err.partner.tooLong', `an answer over the limit: 413 and the turn stops (${e && e.status})`);
  }

  // 10. the registry: a token once, only its hash kept, found in constant time; a new token closes the old one
  {
    const dir = fs.mkdtempSync(path.join(tmp, 'cs-reg-'));
    const reg = new PartnerRegistry({ dataDir: dir });
    const { partner, token } = reg.add({ id: 'muse', label: 'Muse', vision: true });
    const text = fs.readFileSync(path.join(dir, 'crunch-server.json'), 'utf8');
    const badId = caught(() => reg.add({ id: 'Bad Id', label: 'x' }));
    const dup = caught(() => reg.add({ id: 'muse', label: 'x' }));
    const found = reg.find(token);
    const { token: t2 } = reg.newToken('muse');
    check(/^[0-9a-f]{64}$/.test(token) && !text.includes(token) && partner.ref === 'crunchserver/muse' && !('tokenHash' in partner) && found && found.id === 'muse' && !reg.find(token) && reg.find(t2) && reg.find(t2).id === 'muse' && !reg.find('0'.repeat(64)) && badId && badId.key === 'err.partner.id' && dup && dup.status === 409, 'the registry keeps only the hash, finds the token, and a new token closes the old one');
    reg.pin('muse', { ip: '100.64.0.5', name: 'muse-vm' });
    reg.pin('muse', { ip: '100.64.0.9', name: 'other' });
    const pinned = reg.get('muse').node;
    reg.update('muse', { unpin: true, enabled: false, parallel: 3 });
    const after = new PartnerRegistry({ dataDir: dir }).get('muse');
    check(pinned.ip === '100.64.0.5' && after.node === null && after.enabled === false && after.parallel === 3 && after.vision === true, `the first device is pinned, the pin comes off on request, and it is all kept (${J(pinned)})`);
  }

  // 11. our own loop with a partner (server/agent.js runAgentTurn, config.relay): text, a tool call the approval lets
  //     through and one it refuses, and words sent while the request still waited
  {
    const { runAgentTurn } = await import('../../server/agent.js');
    const r = new Relay({ registry, waitShowMs: 10 });
    const ws = fs.mkdtempSync(path.join(tmp, 'cs-ws-'));
    fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
    const asked = [];
    const approve = async (o) => {
      asked.push(o.tool);
      return /deny/.test(String(o.details && o.details.target)) ? 'deny' : 'allow';
    };
    const events = [];
    const inbox = { items: [], take() {
      const got = this.items;
      this.items = [];
      return got;
    }, get size() {
      return this.items.length;
    } };
    const config = { relay: { relay: r, partner: 'a', label: 'Muse', conversation: 'cz' }, model: 'a', vision: false, workspace: ws, maxSteps: 6, permission: 'ask' };
    const turn = runAgentTurn({ config, messages: [{ role: 'user', content: 'make two files' }], emit: (e) => events.push(e), signal: new AbortController().signal, approve, inbox });
    await sleep(60); // the request waits: words sent now go into it when the partner takes it
    inbox.items.push({ id: 'q1', content: 'and keep it short' });
    const seen = [];
    let job = await r.next('a', { waitMs: 2000 });
    seen.push(job);
    r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'Writing. ' }, { type: 'tool_call', id: 'w1', name: 'write_file', arguments: J({ path: 'ok.txt', content: 'yes' }) }, { type: 'tool_call', id: 'w2', name: 'write_file', arguments: J({ path: 'deny.txt', content: 'no' }) }] });
    r.done('a', job.job, { finish_reason: 'tool_calls' });
    job = await r.next('a', { waitMs: 5000 });
    seen.push(job);
    r.events('a', job.job, { seq: 1, events: [{ type: 'text', text: 'Done.' }] });
    r.done('a', job.job, {});
    await turn;
    const msgs1 = seen[0].request.messages;
    const tools1 = (seen[0].request.tools || []).map((t) => t.function.name);
    const results = seen[1].request.messages.filter((m) => m.role === 'tool');
    const merged = msgs1.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
    check(fs.existsSync(path.join(ws, 'ok.txt')) && !fs.existsSync(path.join(ws, 'deny.txt')) && J(asked) === J(['write_file', 'write_file']), `the tool calls went through the approval: one allowed, one refused (${J(asked)})`);
    check(results.length === 2 && results.some((m) => /denied|refused|not allowed/i.test(String(m.content))) && tools1.includes('read_file') && tools1.includes('write_file') && seen[1].new_from > 0, `the next request carries both results and the tool list (${results.map((m) => String(m.content).slice(0, 40)).join(' | ')})`);
    check(/make two files/.test(merged) && /keep it short/.test(merged) && events.some((e) => e.type === 'steer.read' && e.ids[0] === 'q1') && events.some((e) => e.type === 'notice' && e.key === 'srv.notice.partner.wait') && events.some((e) => e.type === 'partner' && e.state === 'picked'), 'words sent while the request waited went into it; the LOG heard "waiting" and "picked"');
    const said = events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
    check(said === 'Writing. Done.', `the answer reached the LOG as text (${said})`);
  }

  // 11b. pictures and files: a request over the size limit hands its pictures out as links; the partner's files go into
  //      the session's scratch folder, partner/, under a plain name, never outside it
  {
    const r = new Relay({ registry, jobBytes: 200 });
    const pic = `data:image/png;base64,${Buffer.from('fake png bytes').toString('base64')}`;
    const scratch = fs.mkdtempSync(path.join(tmp, 'cs-scratch-'));
    const notes = [];
    const ans = r.ask('a', { label: 'Muse', scratch, onNote: (k, v) => notes.push([k, v.name]), body: { model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'look '.repeat(60) }, { type: 'image_url', image_url: { url: pic } }] }] } });
    const job = await r.next('a', { waitMs: 1000 });
    const part = job.request.messages[0].content[1];
    const got = r.image('a', job.job, 0);
    const f1 = r.addFile('a', job.job, { name: '../../evil.txt', mime: 'text/plain', data: Buffer.from('x').toString('base64') });
    const f2 = r.addFile('a', job.job, { name: 'evil.txt', data: Buffer.from('y').toString('base64') });
    const big = caught(() => r.addFile('a', job.job, { name: 'big.bin', data: Buffer.alloc(20 * 1024 * 1024 + 1).toString('base64') }));
    const other = caught(() => r.image('b', job.job, 0));
    r.done('a', job.job, {});
    await ans;
    check(part.image_url.url === `/v1/jobs/${job.job}/images/0` && got.mime === 'image/png' && got.bytes.toString() === 'fake png bytes' && other && other.status === 404, `a request over the limit gets its picture as a link, for its partner only (${part.image_url.url})`);
    check(path.dirname(f1.path) === path.join(scratch, 'partner') && f1.name === 'evil.txt' && f2.name === 'evil-2.txt' && big && big.status === 413 && J(notes.map((n) => n[0])) === J(['file', 'file']), `the partner's files land in partner/ under plain names; over 20 MB: 413 (${f1.name} ${f2.name})`);
  }

  // 11c. the page's list reads no more by itself: a partner that comes is told at once, and again when "connected"
  //      ends (seenMs after its last request); another request in between moves that end
  {
    const r = new Relay({ registry, seenMs: 150 });
    const told = [];
    r.onChange((p) => told.push(r.status(p).connected));
    r.noteSeen('a', null);
    await sleep(80);
    r.noteSeen('a', null); // still connected: nothing to tell now
    const before = told.slice();
    await sleep(120);
    const mid = told.slice();
    await sleep(250);
    check(J(before) === J([true]) && J(mid) === J([true]) && J(told) === J([true, false]), `"connected" is told when it starts and when it ends (${J(before)} ${J(mid)} ${J(told)})`);
  }

  // 11d. the LOG's file buttons (server/crunch-server/files.js): which files open, and only from a partner/ folder of
  //      the session's own scratch folder (one folder down too: a RAID worker's)
  {
    const { openKindOf, partnerFileOf } = await import('../../server/crunch-server/files.js');
    const kinds = ['a.md', 'b.PNG', 'c.pdf', 'd.zip', 'e.html', 'f'].map(openKindOf);
    const scratch = fs.mkdtempSync(path.join(tmp, 'cs-files-'));
    const put = (rel, text = 'x') => {
      const f = path.join(scratch, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
      return f;
    };
    const ok = partnerFileOf(put('partner/notes.txt', 'hi'), { scratch });
    const worker = partnerFileOf(put('r123456-t1/partner/w.txt'), { scratch });
    const deep = partnerFileOf(put('a/b/partner/x.txt'), { scratch });
    const loose = partnerFileOf(put('loose.txt'), { scratch });
    const elsewhere = partnerFileOf(put('../cs-elsewhere/partner/y.txt'), { scratch });
    const rel = partnerFileOf('partner/notes.txt', { scratch });
    const dir = partnerFileOf(path.join(scratch, 'partner'), { scratch });
    check(J(kinds) === J(['text', 'image', 'pdf', '', 'text', '']) && ok.name === 'notes.txt' && ok.kind === 'text' && ok.size === 2 && worker.name === 'w.txt' && deep.status === 403 && loose.status === 403 && elsewhere.status === 403 && rel.status === 400 && dir.status === 403, `only partner/ files of the session's scratch folder (${J([deep.status, loose.status, elsewhere.status, rel.status, dir.status])} ${J(kinds)})`);
  }

  // 12. the doors (server/crunch-server/listen.js) with a fake tailscale CLI: no real Tailscale is touched
  {
    const { Doors, NAME_PORT } = await import('../../server/crunch-server/listen.js');
    const { deviceOf } = await import('../../server/crunch-server/api.js');
    const free = () =>
      new Promise((resolve) => {
        const s = http.createServer();
        s.listen(0, '127.0.0.1', () => {
          const p = s.address().port;
          s.close(() => resolve(p));
        });
      });
    const port = await free();
    const reg = { on: true, doors: { name: true, ip: true }, port, ids: () => ['muse'] };
    const host = { registry: reg };
    const fake = (ts) => {
      const calls = [];
      const run = async (args) => {
        calls.push(args.join(' '));
        if (args[0] === 'status') return ts ? { out: JSON.stringify(ts) } : { error: 'not found' };
        if (args[0] === 'serve' && args[1] === 'status') return { out: JSON.stringify(ts && ts.serve ? ts.serve : {}) };
        if (args[0] === 'whois') return { out: JSON.stringify({ Node: { ComputedName: 'muse-vm', Name: 'muse-vm.tail1234.ts.net.' } }) };
        return { out: '' };
      };
      return { run, calls };
    };
    const status = (more = {}) => ({ BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['127.0.0.2', 'fd7a::1'] }, CertDomains: ['box.tail1234.ts.net'], ...more });
    const handler = (req, res) => res.end('ok');
    const get = (address) =>
      new Promise((resolve) => {
        http.get({ host: address, port, path: '/v1/me' }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).on('error', () => resolve(0));
      });

    // no Tailscale: no door at all, and the reason says so
    const none = fake(null);
    const d0 = new Doors({ host, handler, run: none.run, log: () => {} });
    await d0.start();
    check(!d0.up() && d0.view().tailscale && d0.view().tailscale.found === false && (await get('127.0.0.1')) === 0, `no Tailscale: no door (${JSON.stringify(d0.view().tailscale)})`);

    // Tailscale with HTTPS: the name door on 127.0.0.1 with its serve entry, and the IP door on the Tailscale address
    const ok = fake(status());
    const d1 = new Doors({ host, handler, run: ok.run, log: () => {} });
    await d1.start();
    const v1 = d1.view();
    const both = [await get('127.0.0.1'), await get('127.0.0.2')];
    check(d1.up() && v1.name.open && v1.name.url === `https://box.tail1234.ts.net:${NAME_PORT}` && v1.ip.open && v1.ip.url === `http://127.0.0.2:${port}` && ok.calls.includes(`serve --bg --https=${NAME_PORT} ${port}`) && both[0] === 200 && both[1] === 200, `both doors open; the name door has its serve entry (${JSON.stringify(v1)} ${ok.calls.join(' / ')})`);
    check((await d1.whois('100.64.0.7')) === 'muse-vm', 'a device is named by tailscale whois');

    // the IP door switched off: only the name door; switched off as a whole: none, and the serve entry goes
    reg.doors.ip = false;
    await d1.start();
    const onlyName = [d1.view().name && d1.view().name.open, d1.view().ip, await get('127.0.0.2')];
    reg.on = false;
    await d1.start();
    check(onlyName[0] === true && onlyName[1] === null && onlyName[2] === 0 && !d1.up() && ok.calls.includes(`serve --https=${NAME_PORT} off`), `a door switched off closes; CrunchServer off closes all and takes its serve entry away (${ok.calls.slice(-3).join(' / ')})`);
    reg.on = true;
    reg.doors.ip = true;

    // the :8443 entry already proxies somewhere else: left alone, no name door; the IP door still opens
    const taken = fake(status({ serve: { Web: { [`box.tail1234.ts.net:${NAME_PORT}`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } } }));
    const d2 = new Doors({ host, handler, run: taken.run, log: () => {} });
    await d2.start();
    const v2 = d2.view();
    check(v2.note === 'nameTaken' && !v2.name.open && v2.ip.open && !taken.calls.some((c) => c.startsWith('serve --bg')), `someone else's :${NAME_PORT} entry is left alone (${JSON.stringify(v2)})`);
    await d2.close();

    // no HTTPS certificates on the tailnet: only the IP door
    const plain = fake(status({ CertDomains: [] }));
    const d3 = new Doors({ host, handler, run: plain.run, log: () => {} });
    await d3.start();
    check(d3.view().name === null && d3.view().ip.open && !plain.calls.some((c) => c.startsWith('serve --bg')), 'no HTTPS on the tailnet: the IP door only');
    // a restart keeps the serve entry (the new server opens the same one); a plain close takes it away
    await d3.close();
    await d1.start();
    const before = ok.calls.length;
    await d1.close({ keepServe: true });
    const kept = ok.calls.slice(before).every((c) => !c.includes('off'));
    await d1.start();
    await d1.close();
    check(kept && ok.calls[ok.calls.length - 1] === `serve --https=${NAME_PORT} off`, 'at a restart the serve entry stays; a plain close takes it away');

    // the test address is never the page's port
    const bad = new Doors({ host, handler, testListen: '127.0.0.1:3939', mainPort: 4350, log: () => {} });
    const badErr = await rejected(bad.open());
    check(badErr && /not 4350 or 3939/.test(badErr.message), `CRUNCH_SERVER_LISTEN refuses 3939 (${badErr && badErr.message})`);

    // a PC without Tailscale: the partner's model is not ready, and says why
    const { CrunchServer } = await import('../../server/crunch-server/host.js');
    const cs = new CrunchServer({ dataDir: fs.mkdtempSync(path.join(tmp, 'cs-host-')), doorOpts: { run: none.run, log: () => {} } });
    await cs.add({ id: 'muse', label: 'Muse' });
    const m = cs.models()[0];
    const resolved = cs.resolve('muse', 'crunchserver/muse');
    check(m.ready === false && m.reason === 'noTailscale' && cs.view().reason === 'noTailscale' && resolved.relay && !JSON.stringify(resolved).includes('relay'), `no Tailscale: the model is not ready (${m.reason}); the resolved model carries its relay out of JSON's sight`);
    await cs.doors.close();

    // where a request comes from: the IP door takes only a tailnet address; the name door only what serve forwarded
    const req = (remote, xff) => ({ socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {} });
    check(deviceOf(req('100.64.1.2'), 'ip') === '100.64.1.2' && deviceOf(req('::ffff:100.100.3.4'), 'ip') === '100.100.3.4' && deviceOf(req('192.168.1.9'), 'ip') === null && deviceOf(req('127.0.0.1', '100.64.0.7, 10.0.0.1'), 'name') === '100.64.0.7' && deviceOf(req('127.0.0.1'), 'name') === null && deviceOf(req('127.0.0.1', '192.168.1.5'), 'name') === null && deviceOf(req('100.64.1.2', '100.64.0.7'), 'name') === null, 'a request is taken only from the tailnet (each door its own way)');
  }
}

// ── a test server and the fake partner ─────────────────────────────────────
export async function crunchServerServerChecks({ check: outer, root, tmp }) {
  const check = (ok, msg) => {
    crunchServerStats.checks++;
    if (!ok) crunchServerStats.failed++;
    outer(ok, `crunchserver: ${msg}`);
  };
  const lib = (f) => import(pathToFileURL(path.join(root, 'scripts', 'lib', f)).href);
  const { keeper, startServer, portAnswers } = await lib('testserver.mjs');
  const { passFor, passHeaders, changes, forgetPass } = await lib('page-pass.mjs');
  let PORT = 4350;
  while (await portAnswers(PORT)) PORT++;
  const DOOR = PORT + 20;
  const keep = keeper({ log: null });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-srv-'));
  keep.dirs.add(world);
  const tokens = [];
  const once = (port, method, p, body, headers = {}) =>
    new Promise((resolve) => {
      const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => {
          let json = null;
          try {
            json = b ? JSON.parse(b) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json, text: b, headers: res.headers });
        });
      });
      r.on('error', (e) => resolve({ status: 0, error: e.message }));
      r.setTimeout(40000, () => r.destroy(new Error('timeout')));
      r.end(data || undefined);
    });
  // the page's API (with its pass), and a partner at the door (its token and the tailnet address serve would name)
  const api = async (method, p, body) => {
    const pass = changes(method) ? await passFor(PORT) : null;
    let r = await once(PORT, method, p, body, { ...passHeaders(pass), 'X-Crunch-Lang': 'en' });
    if (r.status === 403 && r.json && r.json.pass === 'needed') {
      forgetPass(PORT);
      r = await once(PORT, method, p, body, { ...passHeaders(await passFor(PORT)), 'X-Crunch-Lang': 'en' });
    }
    return r;
  };
  const door = (method, p, body, { token = '', xff = '100.64.0.7' } = {}) => once(DOOR, method, p, body, { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(xff ? { 'X-Forwarded-For': xff } : {}) });
  const waitFor = async (fn, ms = 30000, step = 200) => {
    const until = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > until) return null;
      await sleep(step);
    }
  };
  let partnerProc = null;
  const startPartner = (token, more = []) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'fixtures', 'fake-partner.mjs'), '--url', `http://127.0.0.1:${DOOR}`, '--xff', '100.64.0.7', ...more], { env: { ...process.env, FAKE_PARTNER_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.out = '';
    child.stdout.on('data', (c) => (child.out += c));
    child.stderr.on('data', (c) => (child.out += c));
    keep.track(child.pid, 'fake-partner', false);
    partnerProc = child;
    return child;
  };
  const stopPartner = async () => {
    if (!partnerProc) return;
    await keep.stopAndWait(partnerProc.pid);
    partnerProc = null;
  };
  // one turn: its answer text, its outcome, its error and its events
  // (text: the words, or content parts with pictures)
  const turn = async (sid, text, { during = null } = {}) => {
    const before = (await api('GET', `/api/sessions/${sid}`)).json.turnsTotal;
    const shown = typeof text === 'string' ? text : text.filter((p) => p.type === 'text').map((p) => p.text).join(' ');
    const r = await api('POST', `/api/sessions/${sid}/turn`, { content: text, display: { text: shown } });
    if (r.status !== 202) return { error: `start ${r.status} ${r.text}` };
    if (during) await during();
    const d = await waitFor(async () => {
      const x = (await api('GET', `/api/sessions/${sid}`)).json;
      return x && x.turnsTotal > before && !x.run ? x : null;
    }, 60000, 300);
    if (!d) return { error: 'the turn did not end' };
    const t = d.turns[d.turns.length - 1];
    const ev = t.events || [];
    return { answer: ev.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), outcome: t.outcome, error: (ev.find((e) => e.type === 'error') || {}).message || '', events: ev };
  };

  let srv = null;
  try {
    srv = await startServer({ root, world, port: PORT, keep, env: { CRUNCH_SERVER_LISTEN: `127.0.0.1:${DOOR}`, CRUNCH_PARTNER_LEASE: '3', CRUNCH_PARTNER_IDLE_TIMEOUT: '6', CRUNCH_KERNEL_FETCH: 'off', CRUNCH_PUSH_ALLOW_LOCAL: '1', CRUNCH_TEST_HARNESSES: 'off' } });
    const dataDir = path.join(world, 'data');

    // A. the page's routes: a partner with its token once, the models, the door open
    const add = await api('POST', '/api/crunch-server/partners', { id: 'muse', label: 'Muse', vision: true });
    const museToken = add.json && add.json.token;
    tokens.push(museToken);
    const add2 = await api('POST', '/api/crunch-server/partners', { id: 'other', label: 'Other' });
    const otherToken = add2.json && add2.json.token;
    tokens.push(otherToken);
    const view = (await api('GET', '/api/crunch-server')).json;
    const models = (await api('GET', '/api/models')).json.models;
    const museModel = models.find((m) => m.ref === 'crunchserver/muse');
    check(add.status === 201 && /^[0-9a-f]{64}$/.test(museToken || '') && view.partners.length === 2 && !JSON.stringify(view).includes(museToken) && view.open.open && view.open.name.url === `http://127.0.0.1:${DOOR}`, `a partner is added with its token once; the view never has it (${add.status})`);
    check(museModel && museModel.ready && museModel.providerLabel === 'CrunchServer' && museModel.vision === true && museModel.partner === true, `the partner is a model in the list (${JSON.stringify(museModel)})`);
    const dupe = await api('POST', '/api/crunch-server/partners', { id: 'muse', label: 'Again' });
    const badId = await api('POST', '/api/crunch-server/partners', { id: 'Bad Id!', label: 'x' });
    check(dupe.status === 409 && badId.status === 400 && /id/.test(badId.json.error), `a taken id: 409; a bad id: 400 (${dupe.status} ${badId.status})`);

    // O. each partner's own session (server/crunch-server/home.js): made when the partner was added, named as the
    //    partner, its model that partner, ASK, its folder <data>/partners/<id>; never archived or deleted, its title
    //    and model fixed; a new name of the partner is its new title
    const homes = async () => (await api('GET', '/api/sessions')).json.sessions.filter((s) => s.partner);
    const homeOf = async (id) => (await homes()).find((s) => s.partner === id) || null;
    const museHome = await homeOf('muse');
    const otherHome = await homeOf('other');
    check(museHome && otherHome && (await homes()).length === 2 && museHome.title === 'Muse' && otherHome.title === 'Other' && museHome.modelRef === 'crunchserver/muse' && museHome.permission === 'ask' && museHome.workspace === path.join(dataDir, 'partners', 'muse') && fs.existsSync(museHome.workspace), `adding a partner makes its own session, named as the partner (${J(museHome && { title: museHome.title, model: museHome.modelRef, perm: museHome.permission, ws: museHome.workspace })})`);
    const hid = museHome ? museHome.id : 'none';
    const noArchive = await api('PATCH', `/api/sessions/${hid}`, { archived: true });
    const noDelete = await api('DELETE', `/api/sessions/${hid}`);
    const noTitle = await api('PATCH', `/api/sessions/${hid}`, { title: 'Renamed' });
    const noModel = await api('PATCH', `/api/sessions/${hid}`, { modelRef: 'mock/mock-agent' });
    await api('PATCH', '/api/crunch-server/partners/muse', { label: 'Muse Two' });
    const renamed = await homeOf('muse');
    await api('PATCH', '/api/crunch-server/partners/muse', { label: 'Muse' });
    const named = await homeOf('muse');
    // no PARTY lever there (as GameMaster's): it reads off; turning it on is refused; an "off" form (what SESSION SETUP
    // sends) changes nothing
    const leverOn = await api('PATCH', `/api/sessions/${hid}`, { orch: { enabled: true, kind: 'raid', authority: 2 } });
    const leverOff = await api('PATCH', `/api/sessions/${hid}`, { orch: { enabled: false }, permission: 'ask' });
    check(museHome && museHome.orch.enabled === false && leverOn.status === 400 && /PARTY/.test((leverOn.json && leverOn.json.error) || '') && leverOff.status === 200 && leverOff.json.orch.enabled === false, `its session has no PARTY lever: turning it on is refused, an "off" form changes nothing (${leverOn.status} ${leverOff.status})`);
    // S. the setup text to paste into the partner's chat: the open door's addresses (MCP and HTTP), never a token; Muse's
    //    for a partner named Muse, the short one for any other (or as asked); in the page's language
    const su = await api('GET', '/api/crunch-server/partners/muse/setup?lang=ja');
    const sg = await api('GET', '/api/crunch-server/partners/muse/setup?kind=generic&lang=en');
    const so = await api('GET', '/api/crunch-server/partners/other/setup?lang=en');
    const sx = await api('GET', '/api/crunch-server/partners/nobody/setup');
    const allText = [su, sg, so].map((r) => (r.json && r.json.text) || '').join('\n');
    check(su.status === 200 && su.json.kind === 'muse' && su.json.text.includes(`\`http://127.0.0.1:${DOOR}/mcp\``) && su.json.text.includes(`GET http://127.0.0.1:${DOOR}/v1/me`) && /中継役/.test(su.json.text) && /full: true/.test(su.json.text) && sg.json.kind === 'generic' && /^I'd like you to connect/.test(sg.json.text) && /full=1/.test(sg.json.text) && so.json.kind === 'generic' && !tokens.some((tk) => tk && allText.includes(tk)) && !/[0-9a-f]{64}/.test(allText) && sx.status === 404, `the setup text has the door's addresses and no token; Muse's for Muse, the short one for others (${su.json && su.json.kind} ${sg.json && sg.json.kind} ${so.json && so.json.kind} ${sx.status})`);
    check(noArchive.status === 409 && noDelete.status === 409 && noTitle.status === 400 && noModel.status === 400 && renamed && renamed.id === hid && renamed.title === 'Muse Two' && named.title === 'Muse' && !named.archived && (await homes()).length === 2, `its session is never archived or deleted, its title and model are fixed; the partner's new name is its title (${noArchive.status} ${noDelete.status} ${noTitle.status} ${noModel.status} "${renamed && renamed.title}")`);

    // B. the door: tailnet only, the token, the device pin, only its own paths
    const noTok = await door('GET', '/v1/me');
    const badTok = await door('GET', '/v1/me', undefined, { token: 'a'.repeat(64) });
    const local = await door('GET', '/v1/me', undefined, { token: museToken, xff: '' });
    const lan = await door('GET', '/v1/me', undefined, { token: museToken, xff: '192.168.1.5' });
    check(noTok.status === 401 && badTok.status === 401 && local.status === 403 && local.json.error.code === 'not_tailnet' && lan.status === 403, `no token, a wrong token: 401; a program on this PC or the LAN: 403 not_tailnet (${noTok.status} ${badTok.status} ${local.status} ${lan.status})`);
    const me = await door('GET', '/v1/me', undefined, { token: museToken });
    const elsewhere = await door('GET', '/v1/me', undefined, { token: museToken, xff: '100.64.0.8' });
    const pinned = (await api('GET', '/api/crunch-server')).json.partners.find((p) => p.id === 'muse');
    check(me.status === 200 && me.json.partner.id === 'muse' && elsewhere.status === 403 && elsewhere.json.error.code === 'wrong_device' && pinned.node && pinned.node.ip === '100.64.0.7' && pinned.status.lastSeen, `the first device is pinned; another device: 403 wrong_device (${elsewhere.status})`);
    await api('PATCH', '/api/crunch-server/partners/muse', { unpin: true });
    const moved = await door('GET', '/v1/me', undefined, { token: museToken, xff: '100.64.0.8' });
    await api('PATCH', '/api/crunch-server/partners/muse', { unpin: true });
    const back = await door('GET', '/v1/me', undefined, { token: museToken });
    check(moved.status === 200 && back.status === 200, `with the pin taken off, the partner comes from a new device (${moved.status} ${back.status})`);
    const pagePath = await door('GET', '/api/sessions', undefined, { token: museToken });
    const onPage = await once(PORT, 'GET', '/v1/me', undefined, { Authorization: `Bearer ${museToken}` });
    const tokenAsPass = await once(PORT, 'POST', '/api/sessions', { title: 'x' }, { Authorization: `Bearer ${museToken}` });
    check(pagePath.status === 404 && onPage.status === 404 && tokenAsPass.status === 403, `the door has only its own paths; the token opens nothing on the page's port (${pagePath.status} ${onPage.status} ${tokenAsPass.status})`);

    // C. a session with the partner starts in ASK, whatever was asked
    const S = (await api('POST', '/api/sessions', { title: 'partner', modelRef: 'crunchserver/muse', permission: 'full', workspace: srv.ws })).json;
    check(S && S.permission === 'ask' && S.modelRef === 'crunchserver/muse', `a new partner session starts in ASK (${S && S.permission})`);
    const sid = S.id;

    // D. turns through the fake partner: text in pieces, all at once, a tool through the BOSS (allowed, then refused)
    startPartner(museToken);
    const t1 = await turn(sid, '[partner:text] hello');
    check(t1.answer === 'One, two, three.' && t1.outcome === 'ok', `text in pieces reached the LOG (${JSON.stringify(t1.answer)} ${t1.outcome} ${t1.error})`);
    const t2 = await turn(sid, '[partner:once]');
    check(t2.answer === 'All at once.', `the whole answer at once (${JSON.stringify(t2.answer)})`);
    // a picture and a file from the partner: in the session's scratch folder, partner/; the picture shows in the LOG
    const t8 = await turn(sid, '[partner:image]');
    const picPath = (/Here is the picture: (\S+)/.exec(t8.answer) || [])[1] || '';
    const pic = picPath ? await once(PORT, 'GET', `/api/sessions/${sid}/file?path=${encodeURIComponent(picPath)}`) : { status: 0 };
    check(picPath && fs.existsSync(picPath) && path.basename(path.dirname(picPath)) === 'partner' && pic.status === 200 && t8.events.some((e) => e.type === 'notice' && e.key === 'srv.notice.partner.file'), `a picture from the partner is in partner/ and the LOG can show it (${pic.status} ${path.basename(picPath)})`);
    const t9 = await turn(sid, '[partner:file]');
    const pdir = picPath ? path.dirname(picPath) : '';
    check(/Sent notes\.txt/.test(t9.answer) && pdir && fs.existsSync(path.join(pdir, 'notes.txt')) && !fs.existsSync(path.join(path.dirname(pdir), 'notes.txt')), `a file whose name climbs out stays in partner/ (${JSON.stringify(t9.answer)})`);
    // the file's LOG line (its 'partner' event) and its OPEN and SAVE buttons (GET /api/sessions/:id/partner-file)
    const fileEv = t9.events.find((e) => e.type === 'partner' && e.state === 'file') || {};
    const picEv = t8.events.find((e) => e.type === 'partner' && e.state === 'file') || {};
    check(fileEv.name === 'notes.txt' && fileEv.kind === 'text' && fileEv.path === path.join(pdir, 'notes.txt') && /KB$/.test(fileEv.size || '') && typeof fileEv.at === 'number' && picEv.kind === 'image', `the file's LOG event has its name, kind, path, size and time (${J(fileEv)} ${picEv.kind})`);
    const pf = (s, p, more = '') => `/api/sessions/${s}/partner-file?path=${encodeURIComponent(p)}${more}`;
    const open = await once(PORT, 'GET', pf(sid, fileEv.path || ''));
    const save = await once(PORT, 'GET', pf(sid, fileEv.path || '', '&save=1'));
    const head = await once(PORT, 'HEAD', pf(sid, fileEv.path || ''));
    const h = open.headers || {};
    check(open.status === 200 && open.text === 'notes from the partner\n' && /^text\/plain; charset=utf-8$/.test(h['content-type'] || '') && /sandbox/.test(h['content-security-policy'] || '') && h['x-content-type-options'] === 'nosniff' && /^inline;/.test(h['content-disposition'] || ''), `OPEN: a text file as plain text, sandboxed (${open.status} ${h['content-type']} ${h['content-disposition']})`);
    check(save.status === 200 && (save.headers || {})['content-type'] === 'application/octet-stream' && /^attachment; filename="notes\.txt"; filename\*=UTF-8''notes\.txt$/.test((save.headers || {})['content-disposition'] || '') && head.status === 200 && head.text === '', `SAVE: a download with its name; HEAD has no body (${save.status} ${(save.headers || {})['content-disposition']} ${head.status})`);
    const scratchDir = path.dirname(pdir);
    fs.writeFileSync(path.join(scratchDir, 'secret.txt'), 'not a partner file\n');
    fs.writeFileSync(path.join(pdir, 'data.zip'), 'PK fake zip');
    const outside = await once(PORT, 'GET', pf(sid, path.join(scratchDir, 'secret.txt')));
    const climb = await once(PORT, 'GET', pf(sid, `${pdir}${path.sep}..${path.sep}secret.txt`));
    const relPath = await once(PORT, 'GET', pf(sid, 'partner/notes.txt'));
    const zip = await once(PORT, 'GET', pf(sid, path.join(pdir, 'data.zip')));
    const S2 = (await api('POST', '/api/sessions', { title: 'another', workspace: srv.ws })).json;
    const otherSession = await once(PORT, 'GET', pf(S2.id, fileEv.path || ''));
    check(outside.status === 403 && climb.status === 403 && relPath.status === 400 && [403, 404].includes(otherSession.status) && zip.status === 200 && (zip.headers || {})['content-type'] === 'application/octet-stream' && /^attachment;/.test((zip.headers || {})['content-disposition'] || ''), `only a partner/ folder of the session's own scratch folder; a zip only downloads (${outside.status} ${climb.status} ${relPath.status} ${otherSession.status} ${(zip.headers || {})['content-type']})`);
    fs.rmSync(path.join(scratchDir, 'secret.txt'), { force: true });
    fs.rmSync(path.join(pdir, 'data.zip'), { force: true });
    await api('DELETE', `/api/sessions/${S2.id}`);
    const boss = async (decision) => {
      const p = await waitFor(async () => {
        const x = (await api('GET', `/api/sessions/${sid}`)).json;
        return x && x.session.pending && x.session.pending.tool === 'write_file' ? x.session.pending : null;
      }, 30000);
      if (p) await api('POST', '/api/approval', { id: p.id, decision });
      return p;
    };
    let bossSeen = null;
    const t3 = await turn(sid, '[partner:tool write_file a.txt]', { during: async () => (bossSeen = await boss('allow')) });
    const aText = fs.existsSync(path.join(srv.ws, 'a.txt')) ? fs.readFileSync(path.join(srv.ws, 'a.txt'), 'utf8') : '';
    check(bossSeen && aText === 'written by the partner\n' && /^Calling write_file\. Done: /.test(t3.answer), `the partner's write waited at the BOSS (ASK) and ran when allowed (${JSON.stringify(t3.answer.slice(0, 80))})`);
    const t4 = await turn(sid, '[partner:tool write_file b.txt]', { during: async () => boss('deny') });
    check(!fs.existsSync(path.join(srv.ws, 'b.txt')) && /denied/i.test(t4.answer), `a refused write did not run, and the partner heard it (${JSON.stringify(t4.answer.slice(0, 90))})`);

    // P. the partner's own messages (POST /v1/messages): to its own session only; a turn starts there (the session's
    //    permission switch decides its tools), or it waits in the queue; the phone hears the turn's end as for any turn
    const detail = async (id) => (await api('GET', `/api/sessions/${id}`)).json;
    const ended = (id, n) => waitFor(async () => {
      const x = await detail(id);
      return x && x.turnsTotal >= n && !x.run ? x : null;
    }, 60000, 250);
    const said = (t) => (t.events || []).filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
    const bossAt = (id, decision) => waitFor(async () => {
      const x = await detail(id);
      const p = x && x.session.pending && x.session.pending.tool === 'write_file' ? x.session.pending : null;
      if (p) await api('POST', '/api/approval', { id: p.id, decision });
      return p;
    }, 30000);
    const phone = await fakePhone(api);
    const send = (body, token = museToken, xff = '100.64.0.7') => door('POST', '/v1/messages', body, { token, xff });
    // P1. a message starts a turn in the partner's own session; the LOG shows it as the partner's; the partner gets its
    //     own words, said to be its own
    const n0 = (await detail(hid)).turnsTotal;
    const pm1 = await send({ text: 'hello there, I finished the draft' });
    const d1 = await ended(hid, n0 + 1);
    const r1 = d1 ? d1.turns[d1.turns.length - 1] : {};
    check(pm1.status === 202 && pm1.json.state === 'started' && pm1.json.session.id === hid && pm1.json.session.title === 'Muse' && r1.origin === 'partner' && r1.display.from === 'partner' && r1.display.partner === 'Muse' && r1.display.text === 'hello there, I finished the draft' && /sent on your own/.test(said(r1)) && /hello there, I finished the draft/.test(said(r1)), `the partner's own message starts a turn in its session, shown as the partner's (${pm1.status} ${J(pm1.json)} ${J(said(r1).slice(0, 90))})`);
    // P2. the notification of that turn's end, as for any turn
    const pushed = phone ? await waitFor(async () => phone.got.find((g) => g.message && g.message.tag === `end-${hid}`) || null, 8000) : null;
    check(phone && pushed && /Muse/.test(pushed.message.body || '') && pushed.message.url === `/#${hid}`, `the phone hears the end of that turn, as for any session (${phone ? J(phone.got.map((g) => g.message && g.message.tag)) : 'no phone'})`);
    // P3. its tools follow the session's permission switch: ASK waits at the BOSS (refused here); EDIT writes at once
    const pm2 = await send({ text: '[partner:tool write_file p1.txt]' });
    const asked = await bossAt(hid, 'deny');
    const d2 = await ended(hid, n0 + 2);
    await api('PATCH', `/api/sessions/${hid}`, { permission: 'edit' });
    const pm3 = await send({ text: '[partner:tool write_file p2.txt]' });
    const d3 = await ended(hid, n0 + 3);
    const p2 = path.join(dataDir, 'partners', 'muse', 'p2.txt');
    check(pm2.status === 202 && asked && d2 && !fs.existsSync(path.join(dataDir, 'partners', 'muse', 'p1.txt')) && pm3.status === 202 && d3 && fs.existsSync(p2) && !d3.turns[d3.turns.length - 1].events.some((e) => e.type === 'approval.request'), `its tools follow the permission switch: ASK waited at the BOSS and was refused; EDIT wrote in its folder without asking (${!!asked} ${fs.existsSync(p2)})`);
    await api('PATCH', `/api/sessions/${hid}`, { permission: 'ask' });
    // P4. while a turn runs, the messages wait in the queue (past the queue's usual 3) and become the next turns
    const s1 = await send({ text: '[partner:slow 3]' });
    const queued = [];
    for (const n of [1, 2, 3, 4]) queued.push(await send({ text: `queued message ${n}` }));
    const q = (await detail(hid)).session.queue || [];
    const d4 = await ended(hid, n0 + 8);
    const last4 = d4 ? d4.turns.slice(-4) : [];
    check(s1.json.state === 'started' && queued.every((r) => r.status === 202 && r.json.state === 'queued') && q.length === 4 && last4.length === 4 && last4.every((t, i) => t.origin === 'queue' && t.display.from === 'partner' && new RegExp(`queued message ${i + 1}`).test(said(t))), `while a turn runs, 4 messages wait in the queue and run in order (${J(queued.map((r) => r.json && r.json.state))} queue ${q.length})`);
    // P5. files and pictures: in its session's scratch partner/ folder, on the message's LOG row, opened by the buttons
    const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==';
    const pm5 = await send({ text: 'two files for you', files: [{ name: 'shot.png', mime: 'image/png', data: PNG2 }, { name: 'notes.md', mime: 'text/markdown', data: Buffer.from('# notes\n').toString('base64') }] });
    const d5 = await ended(hid, n0 + 9);
    const r5 = d5 ? d5.turns[d5.turns.length - 1] : { display: {} };
    const fl = r5.display.files || [];
    const pic5 = fl.find((f) => f.kind === 'image');
    const md5 = fl.find((f) => f.kind === 'text');
    const picGet = pic5 ? await once(PORT, 'GET', `/api/sessions/${hid}/file?path=${encodeURIComponent(pic5.path)}`) : { status: 0 };
    const mdGet = md5 ? await once(PORT, 'GET', `/api/sessions/${hid}/partner-file?path=${encodeURIComponent(md5.path)}`) : { status: 0 };
    const empty = await send({ text: '  ' });
    check(pm5.status === 202 && fl.length === 2 && pic5 && md5 && path.basename(path.dirname(md5.path)) === 'partner' && picGet.status === 200 && mdGet.status === 200 && mdGet.text === '# notes\n' && /Files you sent with it/.test(said(r5)) && empty.status === 400 && empty.json.error.code === 'bad_request', `a picture and a file ride with a message: in partner/, on its LOG row, opened by the buttons; an empty message: 400 (${fl.map((f) => f.name).join(',')} ${picGet.status} ${mdGet.status} ${empty.status})`);
    // P6. another partner's message goes to that partner's own session, never to this one (a session in the body is
    //     not read)
    const on = (await detail(hid)).turnsTotal;
    const other1 = await send({ text: 'hi from other', session: hid }, otherToken, '100.64.0.9');
    await sleep(500);
    const museAfter = (await detail(hid)).turnsTotal;
    if (otherHome) {
      await api('POST', `/api/sessions/${otherHome.id}/abort`, {});
      await waitFor(async () => !(await detail(otherHome.id)).run, 10000);
    }
    check(other1.status === 202 && otherHome && other1.json.session.id === otherHome.id && other1.json.session.id !== hid && museAfter === on, `another partner's message reaches its own session only (${other1.status} ${other1.json && other1.json.session && other1.json.session.title})`);
    // P7. a turn asked as a RAID there is a normal turn (no PARTY in a partner's own session)
    const nr = (await detail(hid)).turnsTotal;
    const asRaid = await api('POST', `/api/sessions/${hid}/turn`, { content: '[partner:once] as a raid?', display: { text: 'as a raid?' }, mode: 'orchestrate' });
    const dr = await ended(hid, nr + 1);
    const rr = dr ? dr.turns[dr.turns.length - 1] : {};
    check(asRaid.status === 202 && rr.kind !== 'orch' && rr.kind !== 'swarm' && said(rr) === 'All at once.', `a turn asked as a RAID in its session is a normal turn (${asRaid.status} ${rr.kind || 'turn'} ${J(said(rr))})`);
    if (phone) await phone.close();

    // E. a dropped connection: the job comes back and the partner goes on; the LOG says so
    const t5 = await turn(sid, '[partner:drop]');
    check(t5.answer === 'Before the drop. After the drop.' && t5.events.some((e) => e.type === 'notice' && e.key === 'srv.notice.partner.lost'), `after a dropped connection the partner went on from where it was (${JSON.stringify(t5.answer)})`);

    // F. no answer for the idle time (6 s here, 10 min by default): the turn stops and says why
    const t6 = await turn(sid, '[partner:silent]');
    check(t6.outcome === 'error' && /no answer from muse/i.test(t6.error), `a partner that keeps the job and says nothing: the turn stops (${t6.outcome} ${t6.error})`);

    // G. the partner is away: the turn waits and says so; words sent meanwhile go to the partner with the first ones
    await stopPartner();
    let phase = null;
    const t7 = await turn(sid, 'first words', {
      during: async () => {
        phase = await waitFor(async () => {
          const x = (await api('GET', `/api/sessions/${sid}`)).json;
          return x.session.phase === 'partner' ? x.session : null;
        }, 15000);
        await api('POST', `/api/sessions/${sid}/steer`, { content: 'second words', display: { text: 'second words' } });
        await sleep(300);
        startPartner(museToken);
      },
    });
    check(phase && /WAITING/.test(phase.activity) && /first words/.test(t7.answer) && /second words/.test(t7.answer) && t7.events.some((e) => e.type === 'notice' && e.key === 'srv.notice.partner.wait'), `while the partner was away the turn waited ("${phase && phase.activity}") and both words reached it (${JSON.stringify(t7.answer.slice(0, 120))})`);
    // the LOG counts the waiting time from these: the wait's time, then the pickup's (transcript.js partner)
    const waitEv = t7.events.find((e) => e.type === 'partner' && e.state === 'wait');
    const pickEv = t7.events.find((e) => e.type === 'partner' && e.state === 'picked');
    check(waitEv && pickEv && typeof waitEv.at === 'number' && pickEv.at - waitEv.at >= 300, `the waiting and the pickup carry their times (${waitEv && pickEv ? pickEv.at - waitEv.at : '?'} ms waited)`);

    // H. STOP while the partner holds the job; another partner sees none of it
    await stopPartner();
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==';
    await api('POST', `/api/sessions/${sid}/turn`, { content: [{ type: 'text', text: 'stop me' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` }, _name: 'red.png' }], display: { text: 'stop me' } });
    const otherWait = await door('GET', '/v1/jobs/next?wait=1', undefined, { token: otherToken, xff: '100.64.0.9' });
    const got = await door('GET', '/v1/jobs/next?wait=10', undefined, { token: museToken });
    const jobId = got.json && got.json.job;
    const peek = await door('GET', `/v1/jobs/${jobId}`, undefined, { token: otherToken, xff: '100.64.0.9' });
    check(otherWait.status === 204 && got.status === 200 && peek.status === 404 && /^c[0-9a-f]{12}$/.test(got.json.conversation) && got.json.conversation !== sid, `another partner gets no job and cannot see this one (${otherWait.status} ${peek.status}); the job's conversation mark is not the session id`);
    // this conversation's later job: only the new messages (no system message, no tool list), its words in note; the
    // whole of it (GET …/full) has the system message, which ends with the worker's rule (relay.js PARTNER_NOTE)
    const gj = got.json || { request: { messages: [] } };
    const fullGot = await door('GET', `/v1/jobs/${jobId}/full`, undefined, { token: museToken });
    const sysMsg = ((fullGot.json && fullGot.json.request && fullGot.json.request.messages) || [])[0] || {};
    check(gj.full === false && gj.new_from > 0 && (gj.request.messages[0] || {}).role !== 'system' && gj.tools_unchanged === true && !('tools' in gj.request) && /POST \/v1\/jobs\//.test(String(gj.note)) && fullGot.status === 200 && fullGot.json.full === true && fullGot.json.request.messages.length === gj.messages_total && Array.isArray(fullGot.json.request.tools), `a later job of a conversation has only its new messages and its note; GET …/full has all of them (${gj.full} ${gj.new_from}/${gj.messages_total} ${fullGot.status})`);
    check(sysMsg.role === 'system' && /your own machine and your own tools \(image generation/.test(String(sysMsg.content)) && /POST \/v1\/jobs\/<job>\/files, over MCP crunch_send_file/.test(String(sysMsg.content)) && /write its saved path/.test(String(sysMsg.content)), `the request's system message ends with the worker's rule (own machine and tools; files by /files or crunch_send_file; their saved path in the text)`);
    // the picture the user attached reaches a partner that takes images, inline
    const lastUser = got.json.request.messages.filter((m) => m.role === 'user').pop();
    const sentPic = Array.isArray(lastUser.content) && lastUser.content.find((p) => p.type === 'image_url');
    const bigFile = await door('POST', `/v1/jobs/${jobId}/files`, { name: 'big.bin', data: Buffer.alloc(20 * 1024 * 1024 + 1).toString('base64') }, { token: museToken });
    check(sentPic && sentPic.image_url.url === `data:image/png;base64,${PNG}` && bigFile.status === 413, `an attached picture went to the partner inline; a file over 20 MB: 413 (${bigFile.status})`);
    await api('POST', `/api/sessions/${sid}/abort`, {});
    await waitFor(async () => !(await api('GET', `/api/sessions/${sid}`)).json.run, 10000);
    const late = await door('POST', `/v1/jobs/${jobId}/events`, { seq: 1, events: [{ type: 'text', text: 'too late' }] }, { token: museToken });
    const state = await door('GET', `/v1/jobs/${jobId}`, undefined, { token: museToken });
    check(late.status === 410 && late.json.error.code === 'job_cancelled' && state.json.state === 'cancelled', `after STOP the partner's piece gets 410 job_cancelled (${late.status})`);

    // I. the limits: two waiting GETs at a time; a body over 8 MB
    const w1 = door('GET', '/v1/jobs/next?wait=4', undefined, { token: otherToken, xff: '100.64.0.9' });
    const w2 = door('GET', '/v1/jobs/next?wait=4', undefined, { token: otherToken, xff: '100.64.0.9' });
    await sleep(300);
    const w3 = await door('GET', '/v1/jobs/next?wait=4', undefined, { token: otherToken, xff: '100.64.0.9' });
    await Promise.all([w1, w2]);
    const big = await door('POST', '/v1/jobs/j0000000000/events', JSON.stringify({ seq: 1, events: [{ type: 'text', text: 'x'.repeat(8 * 1024 * 1024 + 10) }] }), { token: otherToken, xff: '100.64.0.9' });
    check(w3.status === 429 && w3.json.error.code === 'rate_limited' && big.status === 413, `a third waiting GET: 429; a body over 8 MB: 413 (${w3.status} ${big.status})`);

    // R. the conversation in parts, played by hand at the door: from the second job on only the new messages; the whole
    //    of it with full=1, with GET …/full, after GET /v1/me (a fresh start) and when a job comes back after its lease
    //    ran out (3 s here); over MCP the same, its answers one JSON each (crunch_full_request, initialize)
    const say = async (text) => {
      const before = (await detail(sid)).turnsTotal;
      await api('POST', `/api/sessions/${sid}/turn`, { content: text, display: { text } });
      return before;
    };
    const takeJob = async (q = '') => (await door('GET', `/v1/jobs/next?wait=10${q}`, undefined, { token: museToken })).json || {};
    const finishJob = async (j) => {
      await door('POST', `/v1/jobs/${j.job}/events`, { seq: 1, events: [{ type: 'text', text: 'ok' }] }, { token: museToken });
      await door('POST', `/v1/jobs/${j.job}/done`, {}, { token: museToken });
    };
    const settle = async (n) => ended(sid, n + 1);
    const roles = (j) => ((j.request && j.request.messages) || []).map((m) => m.role).join(',');
    let n = await say('parts one');
    const ja = await takeJob();
    await finishJob(ja);
    await settle(n);
    n = await say('parts two');
    const jb = await takeJob();
    const jbAll = (await door('GET', `/v1/jobs/${jb.job}/full`, undefined, { token: museToken })).json || {};
    await finishJob(jb);
    await settle(n);
    const newTexts = (jb.request.messages || []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('|');
    check(jb.full === false && jb.new_from === ja.messages_total && jb.request.messages.length === jb.messages_total - jb.new_from && !roles(jb).includes('system') && /ok/.test(newTexts) && /parts two/.test(newTexts) && jb.tools_unchanged && jbAll.full && jbAll.request.messages.length === jb.messages_total && roles(jbAll).startsWith('system') && Array.isArray(jbAll.request.tools), `HTTP: the second job has only what is new since the first (its answer and the new words); …/full has all of it (${jb.new_from}/${jb.messages_total} ${roles(jb)})`);
    n = await say('parts three');
    const jc = await takeJob('&full=1');
    await finishJob(jc);
    await settle(n);
    await door('GET', '/v1/me', undefined, { token: museToken });
    n = await say('parts four');
    const jd = await takeJob();
    await finishJob(jd);
    await settle(n);
    check(jc.full === true && jc.reset === false && roles(jc).startsWith('system') && Array.isArray(jc.request.tools) && jd.full === true && roles(jd).startsWith('system'), `HTTP: full=1 gives the whole conversation; after GET /v1/me (a fresh start) the next job is whole too (${jc.full} ${jd.full})`);
    n = await say('parts five');
    const je = await takeJob();
    await sleep(3600); // no answer: the lease (3 s here) runs out and the job comes back
    const je2 = await takeJob();
    await finishJob(je2);
    await settle(n);
    check(je.full === false && je2.job === je.job && je2.full === true && je2.reset === true && !!je2.resume, `HTTP: a job back after its lease ran out comes whole (${je.full} → ${je2.full}, reset ${je2.reset})`);
    // MCP: one JSON per answer (its words in note, the same object as structuredContent)
    const mrpc = async (method, params) => (await door('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { token: museToken })).json || {};
    const mjson = (r) => {
      try {
        return JSON.parse(((r.result && r.result.content) || [])[0].text);
      } catch {
        return null;
      }
    };
    n = await say('parts six');
    const r6 = await mrpc('tools/call', { name: 'crunch_next_request', arguments: { wait_seconds: 5 } });
    const j6 = mjson(r6) || {};
    const j6All = mjson(await mrpc('tools/call', { name: 'crunch_full_request', arguments: { job: j6.job } })) || {};
    const fin6 = mjson(await mrpc('tools/call', { name: 'crunch_finish', arguments: { job: j6.job, text: 'ok' } })) || {};
    await settle(n);
    check(j6.job && j6.full === false && /crunch_send_text/.test(String(j6.note)) && r6.result.structuredContent && r6.result.structuredContent.job === j6.job && j6All.full === true && roles(j6All).startsWith('system') && fin6.ok === true && typeof fin6.note === 'string', `MCP: the answer is one JSON (note inside, structuredContent the same); a later job has only the new messages; crunch_full_request gives all (${j6.full} ${j6All.full})`);
    await mrpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } });
    n = await say('parts seven');
    const j7 = mjson(await mrpc('tools/call', { name: 'crunch_next_request', arguments: { wait_seconds: 5 } })) || {};
    await mrpc('tools/call', { name: 'crunch_finish', arguments: { job: j7.job, text: 'ok' } });
    await settle(n);
    n = await say('parts eight');
    const j8 = mjson(await mrpc('tools/call', { name: 'crunch_next_request', arguments: { wait_seconds: 5, full: true } })) || {};
    await mrpc('tools/call', { name: 'crunch_finish', arguments: { job: j8.job, text: 'ok' } });
    await settle(n);
    const none = mjson(await mrpc('tools/call', { name: 'crunch_next_request', arguments: { wait_seconds: 0 } })) || {};
    check(j7.full === true && roles(j7).startsWith('system') && j8.full === true && none.job === null && typeof none.note === 'string', `MCP: after initialize (a fresh start) the next job is whole; full: true gives it whole; no job is { job: null, note } (${j7.full} ${j8.full} ${J(none).slice(0, 80)})`);

    // J. switched off, a new token, taken off
    await api('PATCH', '/api/crunch-server/partners/muse', { enabled: false });
    const off = await door('GET', '/v1/me', undefined, { token: museToken });
    const offModel = (await api('GET', '/api/models')).json.models.find((m) => m.ref === 'crunchserver/muse');
    await api('PATCH', '/api/crunch-server/partners/muse', { enabled: true });
    const nt = await api('POST', '/api/crunch-server/partners/muse/token', {});
    tokens.push(nt.json && nt.json.token);
    const oldTok = await door('GET', '/v1/me', undefined, { token: museToken });
    const newTok = await door('GET', '/v1/me', undefined, { token: nt.json.token });
    check(off.status === 403 && off.json.error.code === 'partner_off' && offModel && !offModel.ready && /switched off/.test(offModel.reason) && oldTok.status === 401 && newTok.status === 200, `switched off: 403 and the model is not ready; a new token closes the old one (${off.status} ${oldTok.status} ${newTok.status})`);
    const del = await api('DELETE', '/api/crunch-server/partners/other');
    const after = (await api('GET', '/api/models')).json.models.map((m) => m.ref);
    check(del.status === 200 && !after.includes('crunchserver/other') && after.includes('crunchserver/muse'), 'a partner taken off leaves the model list');
    // its own session becomes an ordinary archived one (its LOG stays, it may be deleted); the same id added again
    // gets that session back
    const offHome = otherHome ? (await detail(otherHome.id)).session : null;
    // (an ordinary session meanwhile: its PARTY lever may be turned on, and stays saved when it is pinned again)
    const leverSaved = offHome ? await api('PATCH', `/api/sessions/${otherHome.id}`, { orch: { enabled: true, kind: 'raid', authority: 2 } }) : { status: 0 };
    const again = await api('POST', '/api/crunch-server/partners', { id: 'other', label: 'Other' });
    tokens.push(again.json && again.json.token);
    const backHome = await homeOf('other');
    check(offHome && !offHome.partner && offHome.archived && offHome.turns >= 1 && backHome && backHome.id === otherHome.id && !backHome.archived && backHome.partner === 'other' && (await homes()).length === 2, `a partner taken off leaves its session as an ordinary archived one; added again, the same session comes back (${J(offHome && { partner: offHome.partner, archived: offHome.archived })} ${backHome && backHome.id === (otherHome && otherHome.id)})`);
    // a lever saved ON before is off there now, and a turn is a normal one (it waits for the partner: stopped here)
    const tb = backHome ? await api('POST', `/api/sessions/${backHome.id}/turn`, { content: 'a turn with the old lever', display: { text: 'a turn with the old lever' } }) : { status: 0 };
    const runB = backHome ? (await detail(backHome.id)).run : null;
    if (backHome) {
      await api('POST', `/api/sessions/${backHome.id}/abort`, {});
      await waitFor(async () => !(await detail(backHome.id)).run, 10000);
    }
    check(leverSaved.status === 200 && leverSaved.json.orch.enabled === true && backHome && backHome.orch.enabled === false && tb.status === 202 && runB && runB.kind === 'turn', `a PARTY lever saved ON before reads off once it is a partner's session again, and its turn is a normal one (${leverSaved.status} ${backHome && J(backHome.orch.enabled)} ${runB && runB.kind})`);

    // N. OPTIONS → MODELS is drawn from /api/events (it reads no more by itself): a partner's change comes as
    //    { type: 'crunchserver', view }
    const feed = await new Promise((resolve) => {
      const seen = [];
      let buf = '';
      const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data:'));
            buf = buf.slice(i + 2);
            try {
              if (line) seen.push(JSON.parse(line.slice(5)));
            } catch {
              /* not one of ours */
            }
          }
        });
      });
      req.on('error', () => resolve(seen));
      setTimeout(() => api('PATCH', '/api/crunch-server/partners/muse', { parallel: 3 }), 500);
      setTimeout(() => {
        req.destroy();
        resolve(seen);
      }, 2000);
    });
    const csEv = feed.find((e) => e.type === 'crunchserver' && e.view && e.view.partners.some((p) => p.id === 'muse' && p.parallel === 3));
    check(csEv && !JSON.stringify(csEv).includes(nt.json.token), `a partner's change reaches the page as a 'crunchserver' event, without its token (${feed.map((e) => e.type).join(',').slice(0, 120)})`);

    // L. the MCP door: the same work as 7 tools (initialize, tools/list, turns through the fake partner with --mcp)
    const mt = nt.json.token;
    const rpc = (method, params, token = mt) => door('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { token });
    const mGet = await door('GET', '/mcp', undefined, { token: mt });
    const mNo = await door('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const mInit = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } });
    const mList = await rpc('tools/list', {});
    const names = ((mList.json && mList.json.result && mList.json.result.tools) || []).map((x) => x.name);
    check(mGet.status === 405 && mNo.status === 401 && mInit.json.result.serverInfo.name === 'crunch-server' && names.length === 9 && names.includes('crunch_next_request') && names.includes('crunch_full_request') && names.includes('crunch_call_tools') && names.includes('crunch_send_message') && /your own machine and your own tools/.test(String(mInit.json.result.instructions || '')) && /full: true/.test(String(mInit.json.result.instructions || '')), `the MCP door: POST only, the token, 9 tools, the worker's rule and the parts rule in its instructions (${mGet.status} ${mNo.status} ${names.join(',')})`);
    startPartner(mt, ['--mcp']);
    const m1 = await turn(sid, '[partner:text] over mcp');
    const m2 = await turn(sid, '[partner:tool write_file m.txt]', { during: async () => boss('allow') });
    const mText = fs.existsSync(path.join(srv.ws, 'm.txt')) ? fs.readFileSync(path.join(srv.ws, 'm.txt'), 'utf8') : '';
    const m3 = await turn(sid, '[partner:image]');
    const mPic = (/Picture over MCP: (\S+)/.exec(m3.answer) || [])[1] || '';
    const m4 = await turn(sid, [{ type: 'text', text: 'look at this' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` }, _name: 'red.png' }]);
    check(m1.answer === 'Uno, dos, tres.' && /^MCP calls write_file\. Done over MCP: /.test(m2.answer) && mText === 'written over MCP\n', `turns over MCP: text in pieces, a tool through the BOSS (${JSON.stringify(m1.answer)} ${JSON.stringify(m2.answer.slice(0, 60))})`);
    check(mPic && fs.existsSync(mPic) && /look at this/.test(m4.answer) && /\+1 picture/.test(m4.answer), `over MCP: a picture to the user, and the user's picture to the partner as an image content (${path.basename(mPic)} ${JSON.stringify(m4.answer.slice(-40))})`);
    // over MCP, a message of its own (crunch_send_message) with a file: its session starts a turn, the partner answers it
    const mn = (await detail(hid)).turnsTotal;
    const mSend = await rpc('tools/call', { name: 'crunch_send_message', arguments: { text: '[partner:text] my own, over mcp', files: [{ name: 'mcp-note.txt', mime: 'text/plain', data_base64: Buffer.from('over mcp\n').toString('base64') }] } });
    const mSaid = (((mSend.json && mSend.json.result && mSend.json.result.content) || [])[0] || {}).text || '';
    const mObj = (() => {
      try {
        return JSON.parse(mSaid);
      } catch {
        return {};
      }
    })();
    const mDone = await ended(hid, mn + 1);
    const mRec = mDone ? mDone.turns[mDone.turns.length - 1] : { display: {} };
    check(/Sent to your session "Muse"/.test(String(mObj.note)) && mObj.state === 'started' && mRec.origin === 'partner' && mRec.display.from === 'partner' && (mRec.display.files || []).some((f) => f.name === 'mcp-note.txt') && said(mRec) === 'Uno, dos, tres.', `over MCP, crunch_send_message starts a turn in its session with the file (${JSON.stringify(mSaid.slice(0, 80))} ${JSON.stringify(said(mRec))})`);
    await stopPartner();

    // M. GameMaster's own model is never a partner at first: its start (named, or the default model when that is a
    //    partner), the model change of its session, a reset with a model. A plain session still may use one
    const ml = (await api('GET', '/api/models')).json;
    const mockRef = (ml.models.find((m) => m.provider === 'mock') || {}).ref;
    const gmBad = await api('POST', '/api/gm/start', { modelRef: 'crunchserver/muse', permission: 'edit' });
    const gmDefault = String(ml.defaultModel || '').startsWith('crunchserver/') ? await api('POST', '/api/gm/start', { permission: 'edit' }) : { status: 400 };
    const gmOk = await api('POST', '/api/gm/start', { modelRef: mockRef, permission: 'edit' });
    const gmId = gmOk.json && gmOk.json.session && gmOk.json.session.id;
    const gmPatch = await api('PATCH', `/api/sessions/${gmId}`, { modelRef: 'crunchserver/muse' });
    const gmReset = await api('POST', '/api/gm/reset', { modelRef: 'crunchserver/muse' });
    const gmNow = gmId ? (await api('GET', `/api/sessions/${gmId}`)).json : null;
    const plainS = await api('PATCH', `/api/sessions/${sid}`, { modelRef: 'crunchserver/muse' });
    check(gmBad.status === 400 && /自律型エージェント|autonomous agent/i.test((gmBad.json && gmBad.json.error) || '') && gmDefault.status === 400 && gmOk.status === 201 && gmPatch.status === 400 && gmReset.status === 400 && gmNow && gmNow.session.modelRef === mockRef && plainS.status === 200, `GameMaster refuses a partner as its model (start ${gmBad.status}, default ${gmDefault.status}, change ${gmPatch.status}, reset ${gmReset.status}); a plain session takes one (${plainS.status})`);
    // GameMaster's session_send to a partner's own session (gm/mock.js [gm-party]): a party is refused before anything
    // is asked; party "off" is a normal turn there; its title stays the partner's name
    const turnBy = (id, text) => waitFor(async () => ((await detail(id)) || { turns: [] }).turns.find((t) => t.display && t.display.text === text) || null, 30000, 300);
    if (gmId) {
      await api('POST', `/api/sessions/${gmId}/turn`, { content: `[gm-party] on=${museHome.seq} mode=draft task="look at this" title="Renamed by gm"`, display: { text: 'party to the partner' } });
      const gt1 = await turnBy(gmId, 'party to the partner');
      await waitFor(async () => !(await detail(gmId)).run, 20000);
      const hn = (await detail(hid)).turnsTotal;
      await api('POST', `/api/sessions/${gmId}/turn`, { content: `[gm-party] on=${museHome.seq} mode=off task="a normal one" title="Renamed by gm"`, display: { text: 'off to the partner' } });
      const gt2 = await turnBy(gmId, 'off to the partner');
      const homeRun = await waitFor(async () => (await detail(hid)).run || null, 10000);
      const homeTitle = (await detail(hid)).session.title;
      await api('POST', `/api/sessions/${hid}/abort`, {});
      await waitFor(async () => !(await detail(hid)).run, 10000);
      const said1 = gt1 ? said(gt1) : '';
      check(gt1 && new RegExp(`session_send: refused \\| #${museHome.seq} is the CrunchServer partner Muse's own session: it has no PARTY`).test(said1) && !gt1.events.some((e) => e.type === 'approval.request') && gt2 && /session_send: ok/.test(said(gt2)) && homeRun && homeRun.kind === 'turn' && homeTitle === 'Muse' && (await detail(hid)).turnsTotal >= hn, `GameMaster's session_send: a party for a partner's session is refused before asking; "off" is a normal turn there; its title stays (${J(said1.slice(said1.indexOf('session_send'), said1.indexOf('session_send') + 140))} ${homeRun && homeRun.kind} "${homeTitle}")`);
    } else check(false, 'GameMaster did not start: its session_send could not be checked');

    // K. no token in any file of the data folder, nor in the diagnostics
    const diag = (await api('GET', '/api/diagnostics')).json.text || '';
    const files = [];
    const walk = (d) => {
      let entries;
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch (err) {
        if (err && err.code === 'ENOENT') return;
        throw err;
      }
      for (const e of entries) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) {
          walk(f);
          continue;
        }
        let st;
        try {
          st = fs.statSync(f);
        } catch (err) {
          if (err && err.code === 'ENOENT') continue;
          throw err;
        }
        if (st.size < 20 * 1024 * 1024) files.push(f);
      }
    };
    walk(dataDir);
    const leaks = files.filter((f) => {
      let text;
      try {
        text = fs.readFileSync(f, 'latin1');
      } catch (err) {
        if (err && err.code === 'ENOENT') return false;
        throw err;
      }
      return tokens.some((t) => t && text.includes(t));
    });
    const reg = JSON.parse(fs.readFileSync(path.join(dataDir, 'crunch-server.json'), 'utf8'));
    check(!leaks.length && !tokens.some((t) => t && diag.includes(t)) && /^[0-9a-f]{64}$/.test(reg.partners.muse.tokenHash), `no token in the data folder's ${files.length} files or the diagnostics; only its hash is kept (${leaks.map((f) => path.basename(f)).join(', ')})`);
  } finally {
    await stopPartner();
    if (srv) await keep.stopAndWait(srv.pid);
    for (const d of [...keep.dirs]) await keep.removeDir(d).catch(() => {});
  }
}
