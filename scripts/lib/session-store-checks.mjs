// The sessions on disk, form 2 (server/session-files.js, docs/internal/session-store.md): reading and writing, the
// index and its patch lines, the cache, the prompt cut to 400 characters, form 1 → form 2 (the sessions-v1/ copy, a
// head an older version still reads, what an older version wrote back taken in) and the half-written states of 4-7.
// Every check works in a temp folder of its own (never the data folder) and removes it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const sessionStoreStats = { checks: 0, failed: 0 };
const T0 = 1765000000000;

// ── sessions made up for the checks ──────────────────────────────────────
function makeTurn(sid, n, { events = 4, text = null, thumb = false, question = false } = {}) {
  const startedAt = T0 + n * 600000;
  let t = startedAt;
  const evs = [{ type: 'turn.start', t }];
  for (let i = 0; i < events; i++) {
    evs.push({ type: 'tool.call', id: `c${n}-${i}`, name: i % 2 ? 'Edit' : 'Bash', args: JSON.stringify({ command: `echo ${i}`, file_path: `f${i}.txt`, new_string: 'x'.repeat(40) }), t: (t += 400) });
    evs.push({ type: 'tool.result', id: `c${n}-${i}`, ok: true, output: 'line\n'.repeat(20), t: (t += 300) });
    evs.push({ type: 'text.delta', text: `answer ${i} — 答え `, t: (t += 100) });
  }
  if (question) evs.push({ type: 'question.request', id: `q${n}`, questions: [{ question: 'which?' }], t: (t += 50) });
  evs.push({ type: 'turn.end', t: (t += 10) });
  return {
    id: `${sid}-${n}-${t.toString(36)}`,
    startedAt,
    endedAt: t,
    display: { text: text == null ? `prompt ${n}` : text, info: { power: 1, mult: 1, lines: 1 }, attachments: thumb ? [{ kind: 'image', name: 'a.png', lines: 0, w: 8, h: 8, thumb: `data:image/png;base64,${'A'.repeat(600)}` }] : [] },
    model: { ref: 'claude-code/default', label: 'Claude Code' },
    effort: null,
    events: evs,
    outcome: 'ok',
    stats: { ms: t - startedAt, tokOut: 10 * n, tokThink: 0, tools: events, raid: null },
    clientStats: null,
  };
}
function makeSession(id, { turns = 3, kind = null, running = false, longText = false, thumb = false } = {}) {
  const list = Array.from({ length: turns }, (_, i) => makeTurn(id, i + 1, { text: longText && i === 0 ? `${'長い指示です。'.repeat(120)}😀end` : null, thumb: thumb && i === 0 }));
  const s = {
    v: 1,
    id,
    seq: 3,
    title: 'demo',
    titleSource: 'auto',
    sigil: '🗡',
    hue: 120,
    preview: '',
    workspace: '/tmp/demo',
    wsOk: true,
    branch: 'main',
    modelRef: 'claude-code/default',
    effort: null,
    permission: 'ask',
    orch: { enabled: false },
    equipments: [],
    createdAt: T0,
    updatedAt: list.length ? list[list.length - 1].endedAt : T0,
    archived: false,
    group: null,
    unseen: false,
    lastOutcome: 'ok',
    lastSummary: '✓ done',
    always: [],
    messages: list.flatMap((t, i) => [{ role: 'user', content: `prompt ${i + 1}` }, { role: 'assistant', content: `answer ${i + 1}` }]),
    turns: list,
    running: null,
    partial: null,
  };
  if (kind) s.kind = kind;
  if (running) {
    const p = makeTurn(id, turns + 1, { question: true });
    delete p.endedAt;
    delete p.outcome;
    s.running = { turnId: p.id, startedAt: p.startedAt };
    s.partial = { id: p.id, startedAt: p.startedAt, display: p.display, model: p.model, events: p.events.filter((e) => e.type !== 'turn.end'), stats: { ms: 5000, tokOut: 3, tokThink: 0, tools: 2, raid: null } };
    s.messages.push({ role: 'user', content: 'the prompt of the running turn' });
    s.updatedAt = p.startedAt + 5000;
  }
  return s;
}

// keys in one order, so two objects with the same content compare the same
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const canon = (v) => JSON.stringify(sortKeys(v));
const clone = (v) => JSON.parse(JSON.stringify(v));

export async function sessionStoreUnitChecks({ check: report }) {
  const F = await import('../../server/session-files.js');
  const check = (ok, msg) => {
    sessionStoreStats.checks++;
    if (!ok) sessionStoreStats.failed++;
    report(ok, `session store: ${msg}`);
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-store-'));
  let n = 0;
  // a data folder of its own for each check: <root>/<n>/sessions (sessions-v1/ and sessions-trash/ next to it)
  const world = () => {
    const dir = path.join(root, String(++n), 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const putV1 = (dir, s, name = `${s.id}.json`) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(s));
    return file;
  };
  const read = (f) => fs.readFileSync(f, 'utf8');
  const lines = (f) => read(f).split('\n').filter(Boolean);
  const turnFiles = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.endsWith('.json')).length : 0);
  // what form 1 looks like after its running turn is settled (as load() in server/sessions.js does)
  const settled = (s) => {
    const x = clone(s);
    if (x.running) {
      if (x.partial) x.turns.push(F.interruptedTurn(x.partial, x.updatedAt));
      F.markInterrupted(x, x.messages);
    }
    x.running = null;
    x.partial = null;
    return x;
  };
  // an older Crunch Code's load() takes a file when these hold (server/sessions.js load, before form 2)
  const oldReads = (h) => !!h && !!h.id && Array.isArray(h.messages) && Array.isArray(h.turns) && h.turns.every((t) => Array.isArray(t.events));

  try {
    // ── the module: no import of the app ──
    {
      const src = read(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'session-files.js'));
      const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
      check(imports.length > 0 && imports.every((m) => m.startsWith('node:')), `server/session-files.js imports only Node's own modules (${imports.join(', ')})`);
    }

    // ── rows, the 400-character cut, the head ──
    {
      const t = makeTurn('aaaaaaaaaaa1', 1, { text: `${'x'.repeat(399)}😀tail`, thumb: true });
      const r = F.rowOf(t);
      check(!('events' in r) && r.display.text.length === 399 && r.display.textCut === t.display.text.length && !('thumb' in r.display.attachments[0]) && r.display.attachments[0].name === 'a.png', `a row: no events, no thumbnail, the text cut at 400 without half an emoji (${r.display.text.length}, textCut ${r.display.textCut})`);
      check(canon(F.rowOf(r)) === canon(r), 'a row given again comes back the same');
      const short = F.rowOf(makeTurn('aaaaaaaaaaa1', 2));
      check(short.display.text === 'prompt 2' && !('textCut' in short.display), 'a prompt of 400 characters or fewer is not cut');
      check(t.events.length > 0 && 'thumb' in t.display.attachments[0], 'rowOf leaves the turn itself as it was');
      const s = makeSession('aaaaaaaaaaa2', { turns: 30 });
      const h = F.headOf(s);
      check(h.store === 2 && h.turnsTotal === 30 && h.turns.length === 20 && h.turns[19].id === s.turns[29].id && h.turns.every((x) => Array.isArray(x.events) && !x.events.length) && Array.isArray(h.messages) && !h.messages.length && h.partial === null && h.running === null, 'the head: store 2, the newest 20 rows with events [], messages [], turnsTotal');
      check(oldReads(h) && h.turns[h.turns.length - 1].outcome === 'ok' && !!h.turns[h.turns.length - 1].stats, 'an older version reads the head (id, messages and turns are arrays, every row has events) and finds the last turn\'s outcome and stats');
    }

    // ── turn files, the index and its patch lines ──
    {
      const dir = world();
      const t = makeTurn('aaaaaaaaaaa3', 1);
      F.writeTurnFile(dir, 'aaaaaaaaaaa3', t);
      check(canon(F.readTurnFile(dir, 'aaaaaaaaaaa3', t.id)) === canon(t) && F.readTurnFile(dir, 'aaaaaaaaaaa3', 'none-1-x') === null, 'a turn file comes back whole; no file → null');
      const idxFile = F.pathsOf(dir, 'aaaaaaaaaaa3').index;
      const rows = Array.from({ length: 10 }, (_, i) => F.rowOf(makeTurn('aaaaaaaaaaa3', i + 1)));
      F.appendIndex(idxFile, rows.slice(0, 4));
      F.appendIndex(idxFile, rows.slice(4));
      fs.appendFileSync(idxFile, `${JSON.stringify({ patch: rows[2].id, set: { clientStats: { rank: 'S', dopa: 9 } } })}\n`);
      const r1 = F.readIndex(idxFile);
      check(r1.rows.length === 10 && r1.patches === 1 && r1.rows[2].clientStats.rank === 'S' && !r1.torn && !r1.bad, `the index: rows in order, a patch line applied (${r1.rows.length} rows, ${r1.patches} patch)`);
      const state = { lines: r1.lines, patches: r1.patches };
      for (let i = 0; i < 3; i++) F.patchTurnRow(dir, 'aaaaaaaaaaa3', r1.rows, r1.rows[i].id, { result: { n: i } }, state);
      const r2 = F.readIndex(idxFile);
      // 10 rows + 4 patch lines would be 14 lines: the second patch makes them over a fifth, the index is written again
      // from the rows (10), and the third patch is appended (11)
      check(r2.rows[0].result.n === 0 && r2.rows[2].result.n === 2 && r2.rows[2].clientStats.rank === 'S' && lines(idxFile).length === 11 && r2.patches === 1, `patch lines over a fifth of the index: written again from the rows (${lines(idxFile).length} lines, ${r2.patches} patch)`);
    }

    // ── messages ──
    {
      const dir = world();
      const file = F.pathsOf(dir, 'aaaaaaaaaaa4').messages;
      F.writeMessages(file, [{ role: 'user', content: 'hi' }]);
      check(F.readMessages(file).messages[0].content === 'hi', 'messages.json comes back');
      fs.writeFileSync(file, '{not json');
      const bad = F.readMessages(file, 42);
      check(bad.bad && !bad.messages.length && fs.existsSync(`${file}.bad-42`) && !fs.existsSync(file), 'a messages.json that is not readable is kept aside (messages.json.bad-<time>), not overwritten');
      const m = [{ a: 1 }, { a: 2 }];
      const mark = F.messagesMark(m);
      const c0 = F.messagesChanged(mark, m);
      m.push({ a: 3 });
      const c1 = F.messagesChanged(mark, m);
      const m2 = [{ a: 1 }, { a: 2 }, { a: 3 }];
      const mark2 = F.messagesMark(m2);
      m2.splice(0, 2, { s: 'summary' });
      check(!c0 && c1 && F.messagesChanged(mark2, m2) && F.messagesChanged(mark2, [...m2]), 'messages changed: push, a CRUNCH splice at 0, a new array; unchanged: the same');
      const cur = [{ r: 1 }, { r: 2 }];
      const a1 = F.mergeMessages(cur, [{ r: 3 }]);
      const a2 = F.mergeMessages(a1.messages, [{ r: 3 }]);
      const f1 = F.mergeMessages(cur, [{ r: 1 }, { r: 2 }, { r: 3 }], { full: true });
      const f2 = F.mergeMessages(cur, [{ r: 1 }], { full: true });
      const f3 = F.mergeMessages(cur, [{ r: 9 }], { full: true });
      check(a1.messages.length === 3 && a2.messages.length === 3 && !a2.changed && f1.messages.length === 3 && f2.messages.length === 2 && !f2.changed && f3.messages.length === 2 && !!f3.problem, 'messages written back by an older version are added once; a whole form-1 file\'s replace only a shorter prefix, a different one is reported');
    }

    // ── the running turn's journal ──
    {
      const dir = world();
      const sid = 'aaaaaaaaaaa5';
      const header = { id: `${sid}-1-x`, startedAt: T0, display: { text: 'go' }, model: { ref: 'claude-code/default' } };
      F.startJournal(dir, sid, header);
      F.appendJournal(dir, sid, header.id, [{ type: 'text.delta', text: 'hel', t: T0 + 1 }, { type: 'text.delta', text: 'lo ', t: T0 + 2 }, { type: 'swarm.move', t: T0 + 2 }]);
      F.appendJournal(dir, sid, header.id, [{ type: 'text.delta', text: 'world', t: T0 + 3 }, { type: 'tool.call', id: 'c1', name: 'Bash', t: T0 + 4 }], { stats: { ms: 4, tokOut: 2, tokThink: 0, tools: 1, raid: null }, header: { handoffDeferred: true } });
      fs.appendFileSync(F.journalOf(dir, sid, header.id), '{"type":"tool.result","id":"c1","out');
      const j = F.readJournal(F.journalOf(dir, sid, header.id));
      check(j.header.id === header.id && j.header.handoffDeferred === true && j.events.length === 2 && j.events[0].text === 'hello world' && j.stats.tools === 1 && j.torn, `the journal: the header (and what a later _turn line adds), deltas joined across writes, an arena-only event left out, the stats, a cut last line skipped (${j.events.map((e) => e.type).join(',')})`);
    }

    // ── the cache ──
    {
      const c = new F.TurnCache(100);
      c.set('a', 'A', 40);
      c.set('b', 'B', 40);
      c.set('c', 'C', 40);
      const gone = c.get('a') === undefined;
      c.get('b');
      c.set('d', 'D', 40);
      const kept = c.get('b') === 'B' && c.get('c') === undefined && c.get('d') === 'D';
      c.set('e', 'E', 500);
      check(gone && kept && c.size === 1 && c.get('e') === 'E' && c.bytes === 500, 'the cache: over the limit the least recently used goes first; one entry bigger than the limit is kept alone');
      const dir = world();
      const t = makeTurn('aaaaaaaaaaa6', 1);
      F.writeTurnFile(dir, 'aaaaaaaaaaa6', t);
      const cache = new F.TurnCache(F.CACHE_BYTES);
      const e1 = F.turnEvents(dir, 'aaaaaaaaaaa6', t.id, cache);
      fs.rmSync(F.turnFileOf(dir, 'aaaaaaaaaaa6', t.id));
      const e2 = F.turnEvents(dir, 'aaaaaaaaaaa6', t.id, cache);
      check(F.CACHE_BYTES === 32 * 1024 * 1024 && e1.length === t.events.length && e2 === e1 && cache.bytes > 0, 'a turn\'s events through the cache (32 MB of files): read once, then from memory');
    }

    // ── form 1 → form 2 ──
    for (const [label, s] of [
      ['a plain session', makeSession('bbbbbbbbbbb1', { turns: 3 })],
      ['GameMaster with 45 turns', makeSession('bbbbbbbbbbb2', { turns: 45, kind: 'gm' })],
      ['a long prompt and a thumbnail', makeSession('bbbbbbbbbbb3', { turns: 2, longText: true, thumb: true })],
      ['no turns', makeSession('bbbbbbbbbbb4', { turns: 0 })],
      ['a running turn', makeSession('bbbbbbbbbbb5', { turns: 2, running: true })],
    ]) {
      const dir = world();
      const file = putV1(dir, s);
      const original = read(file);
      const r = F.loadSession(dir, file, { now: T0 });
      const p = F.pathsOf(dir, s.id);
      const head = JSON.parse(read(p.head));
      const back = F.readSession(dir, s.id);
      const expect = settled(s);
      check(r.ok && r.did.migrated && canon(back) === canon(expect), `${label}: form 1 → form 2 → read back is the same session (running turn settled as interrupted)`);
      check(read(path.join(F.backupDirOf(dir), `${s.id}.json`)) === original, `${label}: the form-1 file is copied to sessions-v1/ byte for byte`);
      check(head.store === 2 && oldReads(head) && head.turnsTotal === expect.turns.length && head.turns.length === Math.min(20, expect.turns.length) && !head.messages.length && turnFiles(p.turns) === expect.turns.length, `${label}: a head an older version reads, ${expect.turns.length} turn files`);
      if (label === 'a long prompt and a thumbnail') {
        const row = F.readIndex(p.index).rows[0];
        check(row.display.text.length === 400 && row.display.textCut > 400 && !('thumb' in row.display.attachments[0]) && back.turns[0].display.text === s.turns[0].display.text && back.turns[0].display.attachments[0].thumb === s.turns[0].display.attachments[0].thumb, 'the index keeps 400 characters and no thumbnail; the turn file keeps them whole');
      }
      if (label === 'a running turn') {
        const it = back.turns[back.turns.length - 1];
        check(it.outcome === 'interrupted' && it.events.some((e) => e.type === 'question.resolved' && e.how === 'aborted') && back.unseen === true && back.summaryKey === 'interrupted' && back.messages[back.messages.length - 1].role === 'assistant', 'a running turn: interrupted, its waiting card aborted, the prompt out of the messages, the tab says interrupted');
      }
      // again: nothing to do, the copy is not written again
      fs.writeFileSync(path.join(F.backupDirOf(dir), `${s.id}.json`), original);
      const before = fs.statSync(p.head).mtimeMs;
      const again = F.loadSession(dir, p.head, { now: T0 });
      check(again.ok && !again.did.migrated && !again.did.adopted && fs.statSync(p.head).mtimeMs === before && canon(F.readSession(dir, s.id)) === canon(expect), `${label}: loaded again in form 2, nothing is written`);
    }
    {
      // a stop part-way through the move (after the index, before messages.json and the head): done again in full
      const dir = world();
      const s = makeSession('bbbbbbbbbbb6', { turns: 4 });
      const file = putV1(dir, s);
      const r1 = F.loadSession(dir, file, { now: T0, stopAfter: 'index' });
      const midHead = JSON.parse(read(file));
      const r2 = F.loadSession(dir, file, { now: T0 });
      const p = F.pathsOf(dir, s.id);
      check(r1.stopped && midHead.store !== 2 && r2.ok && canon(F.readSession(dir, s.id)) === canon(settled(s)) && F.readIndex(p.index).rows.length === 4 && lines(p.index).length === 4, 'a move stopped before the head: the next load does it again, with no turn twice');
    }
    {
      // a form-1 file named otherwise: moved under its id, the old name gone (its copy kept under that name)
      const dir = world();
      const s = makeSession('bbbbbbbbbbb7', { turns: 1 });
      putV1(dir, s, 'renamed.json');
      const r = F.loadAll(dir);
      check(r.sessions.length === 1 && fs.existsSync(path.join(dir, `${s.id}.json`)) && !fs.existsSync(path.join(dir, 'renamed.json')) && fs.existsSync(path.join(F.backupDirOf(dir), 'renamed.json')), 'a form-1 file whose name is not its id: the head takes the id\'s name');
    }
    {
      // files that are not sessions stay as they are
      const dir = world();
      fs.writeFileSync(path.join(dir, 'x.json'), '{}');
      fs.writeFileSync(path.join(dir, 'y.json'), '{not json');
      putV1(dir, makeSession('bbbbbbbbbbb8', { turns: 1 }));
      const r = F.loadAll(dir);
      check(r.sessions.length === 1 && read(path.join(dir, 'x.json')) === '{}' && read(path.join(dir, 'y.json')) === '{not json' && r.problems.length === 2, `files that are not sessions are left as they are and reported (${r.problems.length})`);
    }

    // ── an older Crunch Code writes the head back ──
    {
      const dir = world();
      const s = makeSession('ccccccccccc1', { turns: 25 });
      F.loadSession(dir, putV1(dir, s), { now: T0 });
      const p = F.pathsOf(dir, s.id);
      // what the older version does: reads the head, adds a turn and its messages, a skill candidate to a turn it shows,
      // a turn's clientStats, renames the session, and writes the whole session back where it read it
      const old = JSON.parse(read(p.head));
      const added = makeTurn(s.id, 26);
      old.turns.push(added);
      old.messages.push({ role: 'user', content: 'asked in the old version' }, { role: 'assistant', content: 'answered in the old version' });
      const cand = { type: 'skill.candidate', candidate: { id: 'k1', name: 'tidy' }, t: T0 + 99 };
      old.turns[3].events.push(cand);
      old.turns[4].clientStats = { rank: 'A', dopa: 7, ttft: 120 };
      old.title = 'renamed in the old version';
      const writeBack = JSON.stringify(old);
      fs.writeFileSync(p.head, writeBack);
      const expect = settled(s);
      expect.turns.push(added);
      expect.messages.push(...old.messages);
      const tc = expect.turns.find((t) => t.id === old.turns[3].id);
      tc.events.push(cand);
      expect.turns.find((t) => t.id === old.turns[4].id).clientStats = old.turns[4].clientStats;
      expect.title = 'renamed in the old version';
      const r = F.loadSession(dir, p.head, { now: T0 });
      const head = JSON.parse(read(p.head));
      check(r.ok && r.did.adopted === 1 && r.did.merged === 1 && r.did.patched === 1 && canon(F.readSession(dir, s.id)) === canon(expect), `what an older version wrote back is taken in: its turn, its messages, the candidate it added, the clientStats and the title (adopted ${r.did.adopted}, merged ${r.did.merged}, patched ${r.did.patched})`);
      check(head.store === 2 && !head.messages.length && head.turnsTotal === 26 && head.turns.every((t) => !t.events.length), 'after that the head is in form 2 again');
      // the same write-back, stopped part-way the first time: nothing comes twice
      const dir2 = world();
      F.loadSession(dir2, putV1(dir2, s), { now: T0 });
      const p2 = F.pathsOf(dir2, s.id);
      fs.writeFileSync(p2.head, writeBack);
      F.loadSession(dir2, p2.head, { now: T0, stopAfter: 'index' });
      F.loadSession(dir2, p2.head, { now: T0 });
      const twice = F.readSession(dir2, s.id);
      check(canon(twice) === canon(expect) && twice.turns.find((t) => t.id === tc.id).events.filter((e) => e.type === 'skill.candidate').length === 1, 'the write-back taken in after a stop part-way: no turn, candidate or message twice');
      // an older version that stopped mid-turn: its running turn is an interrupted one
      const dir3 = world();
      F.loadSession(dir3, putV1(dir3, s), { now: T0 });
      const p3 = F.pathsOf(dir3, s.id);
      const old3 = JSON.parse(read(p3.head));
      const run = makeSession(s.id, { turns: 26, running: true });
      old3.running = run.running;
      old3.partial = run.partial;
      old3.messages.push({ role: 'user', content: 'the prompt it ran' });
      fs.writeFileSync(p3.head, JSON.stringify(old3));
      const r3 = F.loadSession(dir3, p3.head, { now: T0 });
      const b3 = F.readSession(dir3, s.id);
      const last = b3.turns[b3.turns.length - 1];
      check(r3.ok && last.id === run.partial.id && last.outcome === 'interrupted' && b3.summaryKey === 'interrupted' && b3.messages[b3.messages.length - 1].role === 'assistant', 'an older version stopped mid-turn: its turn comes in as interrupted, its prompt out of the messages');
      // an older version deleted the session: the head is gone, the folder goes to sessions-trash/ (not removed)
      const dir4 = world();
      F.loadSession(dir4, putV1(dir4, s), { now: T0 });
      fs.rmSync(F.pathsOf(dir4, s.id).head);
      const r4 = F.loadAll(dir4);
      check(!r4.sessions.length && r4.trashed.length === 1 && !fs.existsSync(F.pathsOf(dir4, s.id).folder) && fs.existsSync(path.join(F.trashDirOf(dir4), s.id, 'index.jsonl')), 'a folder with no head (deleted in an older version) is moved to sessions-trash/, not removed');
    }

    // ── a turn in form 2: start, events, end; a turn file changed later; a session removed ──
    {
      const dir = world();
      const s = makeSession('ddddddddddd1', { turns: 2 });
      F.loadSession(dir, putV1(dir, s), { now: T0 });
      const p = F.pathsOf(dir, s.id);
      const mem = settled(s);
      const t = makeTurn(s.id, 3, { text: 'y'.repeat(1000) });
      const header = { id: t.id, startedAt: t.startedAt, display: t.display, model: t.model };
      F.startTurnFiles(dir, mem, header);
      const mid = JSON.parse(read(p.head));
      F.appendJournal(dir, s.id, t.id, t.events.slice(0, 4));
      F.appendJournal(dir, s.id, t.id, t.events.slice(4), { stats: t.stats });
      mem.turns.push(t);
      mem.messages.push({ role: 'user', content: 'p3' }, { role: 'assistant', content: 'a3' });
      F.finishTurnFiles(dir, mem, t, { messages: true });
      const head = JSON.parse(read(p.head));
      const row = F.readIndex(p.index).rows[2];
      check(mid.running && mid.running.turnId === t.id && !head.running && !fs.existsSync(F.journalOf(dir, s.id, t.id)) && row.id === t.id && row.display.text.length === 400 && canon(F.readSession(dir, s.id)) === canon(mem), 'a turn: the head says it runs, the end writes its file, its row and the head, the journal goes');
      const others = mem.turns.slice(0, 2).map((x) => fs.statSync(F.turnFileOf(dir, s.id, x.id)).mtimeMs);
      const msgTime = fs.statSync(p.messages).mtimeMs;
      const changed = { ...t, events: [...t.events, { type: 'skill.candidate', candidate: { id: 'k2' }, t: T0 }] };
      F.rewriteTurnFile(dir, s.id, changed);
      check(mem.turns.slice(0, 2).every((x, i) => fs.statSync(F.turnFileOf(dir, s.id, x.id)).mtimeMs === others[i]) && fs.statSync(p.messages).mtimeMs === msgTime && F.readTurnFile(dir, s.id, t.id).events.length === t.events.length + 1, 'a skill candidate on a finished turn rewrites that turn\'s file only');
      check(canon(F.readSession(dir, s.id, { events: false }).turns.map((x) => x.id)) === canon(mem.turns.map((x) => x.id)) && !('events' in F.readSession(dir, s.id, { events: false }).turns[0]), 'reading without events gives the rows only');
      const gone = F.removeSessionFiles(dir, s.id);
      check(!gone.folderLeft && !fs.existsSync(p.head) && !fs.existsSync(p.folder), 'a session removed: its head, then its folder');
    }

    // ── the half-written states (docs/internal/session-store.md 4-7) ──
    const base = (id, turns = 3) => {
      const dir = world();
      const s = makeSession(id, { turns });
      F.loadSession(dir, putV1(dir, s), { now: T0 });
      return { dir, s, p: F.pathsOf(dir, id), mem: settled(s) };
    };
    {
      // 1. .tmp files left by a write that never took its name
      const { dir, p, mem } = base('eeeeeeeeeee1');
      fs.writeFileSync(`${p.head}.tmp`, 'half');
      fs.writeFileSync(`${p.messages}.tmp`, 'half');
      fs.writeFileSync(path.join(p.turns, 'x-1-a.json.tmp'), 'half');
      const r = F.loadSession(dir, p.head, { now: T0 });
      check(r.did.leftovers === 3 && !fs.readdirSync(p.turns).some((x) => x.endsWith('.tmp')) && !fs.existsSync(`${p.head}.tmp`) && canon(F.readSession(dir, mem.id)) === canon(mem), '4-7 (1) .tmp files are removed; the session is as it was');
    }
    {
      // 2. the index's last line cut short; a last line that is whole but has no newline is kept
      const { dir, p, mem } = base('eeeeeeeeeee2');
      fs.appendFileSync(p.index, '{"id":"eeeeeeeeeee2-9-z","outco');
      const r = F.loadSession(dir, p.head, { now: T0 });
      const ok1 = r.did.indexRepaired && read(p.index).endsWith('\n') && lines(p.index).length === 3;
      const extra = makeTurn(mem.id, 4);
      F.writeTurnFile(dir, mem.id, extra);
      fs.appendFileSync(p.index, JSON.stringify(F.rowOf(extra)));
      const r2 = F.loadSession(dir, p.head, { now: T0 });
      check(ok1 && r2.did.indexRepaired && lines(p.index).length === 4 && read(p.index).endsWith('\n') && F.readSession(dir, mem.id).turns.length === 4, '4-7 (2) a cut last index line is dropped; a whole one without its newline is kept and the newline added');
    }
    {
      // 3. a journal whose turn is in the index already (stopped before the journal was removed)
      const { dir, p, mem } = base('eeeeeeeeeee3');
      const t = mem.turns[2];
      F.startJournal(dir, mem.id, { id: t.id, startedAt: t.startedAt });
      const r = F.loadSession(dir, p.head, { now: T0 });
      check(r.did.journals.join() === 'committed' && !fs.existsSync(F.journalOf(dir, mem.id, t.id)) && canon(F.readSession(dir, mem.id)) === canon(mem), '4-7 (3) a journal of a turn in the index is removed, nothing else changes');
    }
    {
      // 4. a journal and the turn's file, no row (stopped before the row): the row comes from the file
      const { dir, p, mem } = base('eeeeeeeeeee4');
      const t = makeTurn(mem.id, 4);
      F.startJournal(dir, mem.id, { id: t.id, startedAt: t.startedAt });
      F.writeTurnFile(dir, mem.id, t);
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      check(r.did.journals.join() === 'finished' && back.turns.length === 4 && back.turns[3].outcome === 'ok' && !back.unseen && !fs.existsSync(F.journalOf(dir, mem.id, t.id)), '4-7 (4) a finished turn with no row: the row from its file, outcome as in the file');
    }
    {
      // 5. only the journal: the turn stopped while it ran
      const { dir, p, mem } = base('eeeeeeeeeee5');
      const t = makeTurn(mem.id, 4, { question: true });
      F.startTurnFiles(dir, mem, { id: t.id, startedAt: t.startedAt, display: t.display, model: t.model });
      F.appendJournal(dir, mem.id, t.id, [{ type: 'text.delta', text: 'part one ', t: T0 + 10 }]);
      F.appendJournal(dir, mem.id, t.id, [{ type: 'text.delta', text: 'part two', t: T0 + 20 }, ...t.events.filter((e) => e.type === 'question.request')], { stats: { ms: 30, tokOut: 4, tokThink: 0, tools: 0, raid: null } });
      fs.appendFileSync(F.journalOf(dir, mem.id, t.id), '{"type":"tool.call","id":"c9"');
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      const it = back.turns[3];
      const head = JSON.parse(read(p.head));
      check(r.did.journals.join() === 'running' && it.id === t.id && it.outcome === 'interrupted' && it.events[0].text === 'part one part two' && it.events.some((e) => e.type === 'question.resolved' && e.how === 'aborted') && it.stats.tokOut === 4 && it.display.text === t.display.text, '4-7 (5) a running turn from its journal: interrupted, deltas joined, its waiting card aborted, its stats, the cut last line left out');
      check(back.unseen && back.lastSummary === '✗ interrupted' && back.summaryKey === 'interrupted' && back.lastOutcome === 'error' && !head.running && !fs.existsSync(F.journalOf(dir, mem.id, t.id)) && r.problems.some((x) => /cut short/.test(x)), '4-7 (5) the tab says interrupted, the head no longer says it runs, the journal goes');
    }
    {
      // 6. the head says a turn runs, no journal (stopped before any event was written)
      const { dir, p, mem } = base('eeeeeeeeeee6');
      F.writeHead(dir, mem, { running: { turnId: `${mem.id}-4-x`, startedAt: T0 } });
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      check(r.did.cleared && !JSON.parse(read(p.head)).running && back.turns.length === 3 && back.summaryKey === 'interrupted', '4-7 (6) a head that says a turn runs, with no journal: cleared, no turn added, the tab says interrupted (as load() does today)');
    }
    {
      // 7. messages.json written, the turn not kept yet (stopped between the two): the messages stay as written
      const { dir, p, mem } = base('eeeeeeeeeee7');
      const t = makeTurn(mem.id, 4);
      F.startTurnFiles(dir, mem, { id: t.id, startedAt: t.startedAt, display: t.display, model: t.model });
      F.appendJournal(dir, mem.id, t.id, t.events);
      const answered = [...mem.messages, { role: 'user', content: 'p4' }, { role: 'assistant', content: 'a4' }];
      F.writeMessages(p.messages, answered);
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      check(r.did.journals.join() === 'running' && back.turns[3].outcome === 'interrupted' && canon(back.messages) === canon(answered), '4-7 (7) messages.json newer than the turns: the turn is interrupted, the messages stay (the model keeps the answer)');
    }
    {
      // 8. a head that cannot be read: built again from sessions-v1/ and the index; with neither, left alone
      const { dir, p, mem } = base('eeeeeeeeeee8');
      fs.writeFileSync(p.head, '{"id":"eeeeeeeeeee8","tit');
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      check(r.ok && r.did.rebuilt && back.turns.length === 3 && back.title === mem.title && back.messages.length === mem.messages.length && JSON.parse(read(p.head)).store === 2, '4-7 (8) an unreadable head is built again from the sessions-v1 copy and the index');
      const { dir: d2, p: p2 } = base('eeeeeeeeeee9');
      fs.rmSync(path.join(F.backupDirOf(d2), 'eeeeeeeeeee9.json'));
      fs.writeFileSync(p2.head, 'garbage');
      const r2 = F.loadAll(d2);
      check(!r2.sessions.length && r2.problems.length === 1 && !r2.trashed.length && read(p2.head) === 'garbage' && fs.existsSync(p2.index), '4-7 (8) with no copy to build from: reported, the head and the folder left as they are (not moved to the trash)');
    }

    // ── restore-v1 and the read-only path ──
    {
      const { dir, p, s } = base('fffffffffff1');
      const r = F.restoreV1(dir, s.id);
      check(r.ok && !fs.existsSync(p.folder) && fs.existsSync(path.join(r.trashed, 'index.jsonl')) && canon(JSON.parse(read(p.head))) === canon(s), 'restore-v1: the form-1 copy takes the head\'s place, the folder goes to sessions-trash/');
      const dir2 = world();
      const s2 = makeSession('fffffffffff2', { turns: 2 });
      putV1(dir2, s2);
      check(canon(F.readSession(dir2, s2.id)) === canon(s2) && !fs.existsSync(path.join(F.backupDirOf(dir2))), 'readSession reads form 1 as it is and writes nothing');
    }
    // ── a head that lists a turn whose end was being written (its file and journal there, no row): kept whole ──
    {
      const { dir, p, mem } = base('fffffffffff3');
      const t = makeTurn(mem.id, 4);
      F.startJournal(dir, mem.id, { id: t.id, startedAt: t.startedAt });
      F.appendJournal(dir, mem.id, t.id, t.events);
      F.writeTurnFile(dir, mem.id, t);
      mem.turns.push(t);
      F.writeHead(dir, mem); // (a head written while the end was on its way: it lists the turn, with events [])
      const r = F.loadSession(dir, p.head, { now: T0 });
      const back = F.readSession(dir, mem.id);
      check(r.ok && back.turns.length === 4 && back.turns[3].outcome === 'ok' && back.turns[3].events.length === t.events.length && lines(p.index).length === 4 && !fs.existsSync(F.journalOf(dir, mem.id, t.id)), 'a head that lists a turn being ended (file and journal there, no row): the turn is kept whole, once');
    }

    // ── server/session-disk.js: how the server writes form 2 ──
    await diskChecks({ F, check, world, makeSession, makeTurn, settled, canon, read, lines });
  } catch (err) {
    // an error part-way is one failure here, so the checks after these (server-test.js) still run
    check(false, `stopped by an error after ${sessionStoreStats.checks} checks: ${String((err && err.stack) || err).split('\n').slice(0, 3).join(' | ')}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// The same with the real server (scripts/session-store-test.mjs --server): test servers on port 3946 with data folders
// of their own in the system temp folder, the mock model, the fake CLIs. Never port 3939, never ~/.crunch-code.
//   - form-1 files are moved at the start (the sessions-v1/ copy; a running turn comes back interrupted)
//   - a turn's end: its file and row are on disk when the page hears stream.end
//   - the server stopped while a turn waits at its BOSS: after the start the turn is interrupted, from its journal
//   - a drive without room: the files stay in form 1 and a turn is still saved the old way
export async function sessionStoreServerChecks({ check: report, root }) {
  const F = await import('../../server/session-files.js');
  const { keeper, startServer, request } = await import('./testserver.mjs');
  const check = (ok, msg) => {
    sessionStoreStats.checks++;
    if (!ok) sessionStoreStats.failed++;
    report(ok, `session store (server): ${msg}`);
  };
  const keep = keeper({ log: null });
  const PORT = 3946;
  const MOCK = 'mock/mock-agent';
  const HOLD = '[skill-repeat]'; // the mock waits at a BOSS (scripts/lib/inflight-checks.mjs)
  const QUICK = '[img:README.md]'; // the mock answers at once
  const worlds = [];
  const newWorld = (sessions) => {
    const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-store-srv-'));
    worlds.push(world);
    const dir = path.join(world, 'data', 'sessions');
    const ws = path.join(world, 'project');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
    for (const s of sessions) fs.writeFileSync(path.join(dir, `${s.id}.json`), JSON.stringify({ ...s, workspace: ws, modelRef: MOCK }));
    return { world, dir, ws };
  };
  const get = (p) => request(PORT, 'GET', p);
  const turnsOf = async (id) => ((await get(`/api/sessions/${id}`)) || {}).turns || [];
  const runningOf = async (id) => !!(((await get(`/api/sessions/${id}`)) || {}).session || {}).running;
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await fn()) return true;
      if (Date.now() >= end) return false;
      await sleep(100);
    }
  };
  const turn = (id, text) => request(PORT, 'POST', `/api/sessions/${id}/turn`, { content: text, display: { text } });
  // the running turn's stream until stream.end; atEnd() runs the moment it arrives → its result
  const streamEnd = (id, atEnd) =>
    new Promise((resolve) => {
      let buf = '';
      let done = false;
      const req = http.get({ host: '127.0.0.1', port: PORT, path: `/api/sessions/${id}/stream?from=0` }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const m = /^data: (.*)$/m.exec(block);
            let ev = null;
            try {
              ev = m ? JSON.parse(m[1]) : null;
            } catch {
              ev = null;
            }
            if (!done && ev && (ev.type === 'stream.end' || ev.type === 'stream.idle')) {
              done = true;
              resolve({ type: ev.type, seen: ev.type === 'stream.end' ? atEnd() : null });
              req.destroy();
            }
          }
        });
        res.on('end', () => !done && resolve({ type: 'closed' }));
      });
      req.on('error', () => !done && resolve({ type: 'error' }));
    });

  try {
    // ── form 1 moved at the start; a turn's end on disk before stream.end; a stop at a BOSS ──
    const a = makeSession('a1a1a1a1a1a1', { turns: 3 });
    const b = makeSession('b2b2b2b2b2b2', { turns: 2, running: true });
    const w1 = newWorld([a, b]);
    // (CRUNCH_TEST_HOOKS=1: a stored turn's row throws when its events are read, so a read that was missed answers 500)
    const HOOKS = { CRUNCH_TEST_HOOKS: '1', CRUNCH_TEST_HARNESSES: 'off' };
    let srv = await startServer({ root, world: w1.world, port: PORT, keep, env: HOOKS });
    const listed = ((await get('/api/sessions')) || {}).sessions || [];
    const headA = JSON.parse(fs.readFileSync(path.join(w1.dir, `${a.id}.json`), 'utf8'));
    const bTurns = await turnsOf(b.id);
    check(headA.store === 2 && fs.existsSync(path.join(F.backupDirOf(w1.dir), `${a.id}.json`)) && listed.some((x) => x.id === a.id) && listed.some((x) => x.id === b.id) && (await turnsOf(a.id)).length === 3 && bTurns.length === 3 && bTurns[2].outcome === 'interrupted', `the old files are moved at the start (sessions-v1/ copy kept); the turn that ran comes back interrupted (${bTurns.map((t) => t.outcome).join(',')})`);

    const S = await request(PORT, 'POST', '/api/sessions', { workspace: w1.ws, modelRef: MOCK });
    await turn(S.id, QUICK);
    await until(async () => (await turnsOf(S.id)).length === 1 && !(await runningOf(S.id)));
    // (read the moment the API says the turn is over: GET waits for a turn's end on its way to disk)
    const headS = JSON.parse(fs.readFileSync(path.join(w1.dir, `${S.id}.json`), 'utf8'));
    const back = F.readSession(w1.dir, S.id);
    const t1 = back && back.turns[0];
    check(t1 && t1.events.length > 0 && back.messages.length >= 2 && fs.existsSync(F.turnFileOf(w1.dir, S.id, t1.id)) && !fs.existsSync(F.journalOf(w1.dir, S.id, t1.id)) && F.readIndex(F.pathsOf(w1.dir, S.id).index).rows.length === 1 && headS.turnsTotal === 1 && !headS.running, 'a turn is kept in the new form when the API says it is over: its file, its row, messages.json, the head, no journal left');

    // stream.end: the turn's file and row are there already
    await turn(S.id, HOLD);
    const blocked = await until(async () => (((await get(`/api/sessions/${S.id}`)) || {}).session || {}).state === 'blocked');
    const tid = ((((await get(`/api/sessions/${S.id}`)) || {}).session || {}).running || {}).turnId;
    const ended = streamEnd(S.id, () => fs.existsSync(F.turnFileOf(w1.dir, S.id, tid)) && F.readIndex(F.pathsOf(w1.dir, S.id).index).ids.has(tid));
    await sleep(300);
    await request(PORT, 'POST', `/api/sessions/${S.id}/abort`, {});
    const e = await ended;
    check(blocked && !!tid && e.type === 'stream.end' && e.seen === true, `the page hears stream.end only when the turn's file and row are on disk (${e.type}, on disk: ${e.seen})`);

    // the server stopped (killed) while a turn waits at its BOSS: the journal brings the turn back as interrupted
    await turn(S.id, HOLD);
    await until(async () => (((await get(`/api/sessions/${S.id}`)) || {}).session || {}).state === 'blocked');
    const held = ((((await get(`/api/sessions/${S.id}`)) || {}).session || {}).running || {}).turnId;
    const jfile = held && F.journalOf(w1.dir, S.id, held);
    const midHead = JSON.parse(fs.readFileSync(path.join(w1.dir, `${S.id}.json`), 'utf8'));
    const midJournal = !!jfile && fs.existsSync(jfile) && F.readJournal(jfile).events.some((x) => x.type === 'approval.request');
    await keep.stopAndWait(srv.pid);
    srv = await startServer({ root, world: w1.world, port: PORT, keep, env: HOOKS });
    const after = await turnsOf(S.id);
    const last = after[after.length - 1] || {};
    check(midHead.running && midHead.running.turnId === held && midJournal && last.id === held && last.outcome === 'interrupted' && (last.events || []).some((x) => x.type === 'approval.request') && !fs.existsSync(jfile) && !(await runningOf(S.id)), `the server stopped at a BOSS: the head said the turn ran, its journal had the BOSS; after the start the turn is interrupted with its events (${after.map((t) => t.outcome).join(',')})`);

    // stage 3: after a start the server holds rows; the LOG's pages read the turns whole (HISTORY_PAGE, then older)
    for (let i = 0; i < 3; i++) {
      const n = (await turnsOf(S.id)).length;
      await turn(S.id, QUICK);
      await until(async () => (await turnsOf(S.id)).length === n + 1 && !(await runningOf(S.id)));
    }
    await keep.stopAndWait(srv.pid);
    srv = await startServer({ root, world: w1.world, port: PORT, keep, env: HOOKS });
    const disk = F.readSession(w1.dir, S.id);
    const first = (await get(`/api/sessions/${S.id}?last=3&lean=1`)) || {};
    const older = (await get(`/api/sessions/${S.id}/turns?before=${first.turnsFrom}&limit=8&lean=1`)) || {};
    const paged = [...(older.turns || []), ...(first.turns || [])];
    const sig = (ts) => ts.map((t) => `${t.id}:${t.outcome}:${(t.events || []).length}:${t.display && t.display.text}`).join('|');
    const tool = disk.turns[0].events.find((x) => x.type === 'tool.result' && typeof x.output === 'string');
    const out = tool ? (await get(`/api/sessions/${S.id}/output?turn=${disk.turns[0].id}&tool=${tool.id}`)) || {} : {};
    check(first.turnsTotal === disk.turns.length && (first.turns || []).length === 3 && first.turnsFrom === disk.turns.length - 3 && sig(paged) === sig(disk.turns) && paged.every((t) => (t.events || []).length > 0) && !!tool && out.output === tool.output, `after a start the LOG's pages give the turns whole from their files: the newest 3, then the older ones, and a left-out output (${paged.length} turns; a read that was missed would have answered 500)`);

    // the storage screen deletes the old copies (by hand, whatever the days); the sessions stay
    const plan = (await request(PORT, 'POST', '/api/storage/plan', { days: 1, groups: ['v1', 'trash'] })) || {};
    const cleaned = (await request(PORT, 'POST', '/api/storage/clean', { days: 1, groups: ['v1'] })) || {};
    const still = ((await get('/api/sessions')) || {}).sessions || [];
    check((plan.items || []).some((x) => x.group === 'v1' && x.name === 'sessions-v1') && cleaned.count === 1 && !fs.existsSync(F.backupDirOf(w1.dir)) && still.length === listed.length + 1, `OPTIONS → DATA → STORAGE: the sessions' old copies are offered and deleted by hand; the sessions stay (${JSON.stringify({ planned: (plan.items || []).map((x) => x.group), deleted: cleaned.count, sessions: still.length })})`);
    await keep.stopAndWait(srv.pid);

    // ── a drive without room: the old form stays, and still keeps a turn ──
    const c = makeSession('c3c3c3c3c3c3', { turns: 1 });
    const w2 = newWorld([c]);
    srv = await startServer({ root, world: w2.world, port: PORT, keep, env: { CRUNCH_TEST_HOOKS: '1', CRUNCH_TEST_STORE_FREE: '1000', CRUNCH_TEST_HARNESSES: 'off' } });
    await turn(c.id, QUICK);
    await until(async () => (await turnsOf(c.id)).length === 2 && !(await runningOf(c.id)));
    const file = JSON.parse(fs.readFileSync(path.join(w2.dir, `${c.id}.json`), 'utf8'));
    check(file.store === undefined && file.turns.length === 2 && file.turns[1].events.length > 0 && !fs.existsSync(F.backupDirOf(w2.dir)) && !fs.existsSync(path.join(w2.dir, c.id)), `no room on the drive: the session stays one file in the old form and its new turn is saved there (${file.turns.length} turns)`);
    await keep.stopAndWait(srv.pid);
  } catch (err) {
    check(false, `stopped by an error: ${String((err && err.stack) || err).split('\n').slice(0, 3).join(' | ')}`);
  } finally {
    keep.stopAll();
    for (const w of worlds) await keep.removeDir(w);
  }
}

// Back to an older Crunch Code and forward again (scripts/session-store-test.mjs --server --old-root <a copy of an older
// commit>, e.g. `git archive HEAD` unpacked in a scratch folder): the new server moves the sessions; the older one,
// on the same data folder, still sees every session, deletes no session's scratch folder and saves a turn in its own
// way; the new server then takes that turn and its messages in.
export async function sessionStoreRollbackChecks({ check: report, root, oldRoot }) {
  const F = await import('../../server/session-files.js');
  const { keeper, startServer, request } = await import('./testserver.mjs');
  const check = (ok, msg) => {
    sessionStoreStats.checks++;
    if (!ok) sessionStoreStats.failed++;
    report(ok, `session store (back to an older version): ${msg}`);
  };
  const keep = keeper({ log: null });
  const PORT = 3946;
  const QUICK = '[img:README.md]';
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-store-old-'));
  try {
    const dir = path.join(world, 'data', 'sessions');
    const ws = path.join(world, 'project');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
    const a = makeSession('a7a7a7a7a7a7', { turns: 3 });
    fs.writeFileSync(path.join(dir, `${a.id}.json`), JSON.stringify({ ...a, workspace: ws, modelRef: 'mock/mock-agent' }));
    const scratchFile = path.join(world, 'data', 'scratch', a.id, 'keep.txt');
    fs.mkdirSync(path.dirname(scratchFile), { recursive: true });
    fs.writeFileSync(scratchFile, 'kept');
    const turnsOf = async () => (((await request(PORT, 'GET', `/api/sessions/${a.id}`)) || {}).turns || []);
    const idle = async (n) => {
      for (let i = 0; i < 200; i++) {
        const d = (await request(PORT, 'GET', `/api/sessions/${a.id}`)) || {};
        if ((d.turns || []).length >= n && !(d.session || {}).running) return true;
        await sleep(100);
      }
      return false;
    };
    // the new server: moved, and one turn in the new form
    const NO_HARNESS = { CRUNCH_TEST_HARNESSES: 'off' };
    let srv = await startServer({ root, world, port: PORT, keep, env: NO_HARNESS });
    await request(PORT, 'POST', `/api/sessions/${a.id}/turn`, { content: QUICK, display: { text: QUICK } });
    await idle(4);
    await keep.stopAndWait(srv.pid);
    const moved = JSON.parse(fs.readFileSync(path.join(dir, `${a.id}.json`), 'utf8'));
    // the older server on the same data: it sees the session (its old turns as rows with no events) and its scratch stays
    srv = await startServer({ root: oldRoot, world, port: PORT, keep, env: NO_HARNESS });
    const seen = ((await request(PORT, 'GET', '/api/sessions')) || {}).sessions || [];
    const oldTurns = await turnsOf();
    await request(PORT, 'POST', `/api/sessions/${a.id}/turn`, { content: `${QUICK} in the older version`, display: { text: 'asked in the older version' } });
    await idle(5);
    await keep.stopAndWait(srv.pid);
    const written = JSON.parse(fs.readFileSync(path.join(dir, `${a.id}.json`), 'utf8'));
    check(moved.store === 2 && seen.some((x) => x.id === a.id) && oldTurns.length === 4 && fs.existsSync(scratchFile) && written.turns.length === 5 && Array.isArray(written.turns[4].events) && written.turns[4].events.length > 0, `the older version reads the moved session (${oldTurns.length} turns, rows with no events), keeps its scratch folder and saves its own turn into the head (${written.turns.length} turns there)`);
    // the new server again: the older version's turn and messages are taken in, the head is form 2 again
    srv = await startServer({ root, world, port: PORT, keep, env: NO_HARNESS });
    const back = await turnsOf();
    const disk = F.readSession(dir, a.id);
    const head = JSON.parse(fs.readFileSync(path.join(dir, `${a.id}.json`), 'utf8'));
    const lastTurn = back[back.length - 1] || {};
    check(back.length === 5 && lastTurn.display && lastTurn.display.text === 'asked in the older version' && (lastTurn.events || []).length > 0 && disk.messages.some((m) => typeof m.content === 'string' && m.content.includes('in the older version')) && head.store === 2 && !head.messages.length && head.turns.every((t) => !t.events.length) && fs.existsSync(scratchFile), `forward again: the older version's turn (with its events) and its messages are taken in, the head is form 2 again (${back.length} turns)`);
    await keep.stopAndWait(srv.pid);
  } catch (err) {
    check(false, `stopped by an error: ${String((err && err.stack) || err).split('\n').slice(0, 3).join(' | ')}`);
  } finally {
    keep.stopAll();
    await keep.removeDir(world);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      if (fn()) return true;
    } catch {
      /* not yet */
    }
    if (Date.now() >= end) return false;
    await sleep(25);
  }
};

// server/session-disk.js with the maps of a made-up store: the head's timing, a turn's journal and its end, a stop
// while an end is on its way, a freeze, a removal, and the move at the start by the drive's free space
async function diskChecks({ F, check, world, makeSession, makeTurn, settled, canon, read, lines }) {
  const { SessionDisk, freeBytesSync } = await import('../../server/session-disk.js');
  const warned = [];
  const log = { log() {}, warn: (m) => warned.push(String(m)) };
  const setup = (s) => {
    const dir = world();
    const sessions = new Map([[s.id, s]]);
    const runs = new Map();
    const state = { frozen: false };
    return { dir, sessions, runs, state, disk: new SessionDisk({ dir, sessions, runs, frozen: () => state.frozen, log }), p: F.pathsOf(dir, s.id) };
  };
  const fresh = (id) => ({ ...makeSession(id, { turns: 0 }), messages: [] });
  const runOf = (t) => ({ turnId: t.id, startedAt: t.startedAt, display: t.display, model: t.model, events: [], tokOut: 0, tokThink: 0, tools: 0, raid: null, kind: 'turn' });
  // a whole turn through the disk: started, its events flushed, ended → the promise of its end
  const turnThrough = (env, s, n) => {
    const t = makeTurn(s.id, n);
    const run = runOf(t);
    env.runs.set(s.id, run);
    env.disk.turnStarted(s, run);
    run.events.push(...t.events);
    env.disk.event(s, run, true);
    s.turns.push(t);
    s.messages.push({ role: 'user', content: `p${n}` }, { role: 'assistant', content: `a${n}` });
    env.runs.delete(s.id);
    return { t, run, written: env.disk.turnEnded(s, run, t) };
  };

  // the head: at once; or 1.5 s after the first change, not the last
  {
    const s = fresh('99999999aaa1');
    const env = setup(s);
    env.disk.save(s, true);
    const head = JSON.parse(read(env.p.head));
    check(head.store === 2 && head.turnsTotal === 0 && fs.existsSync(env.p.messages), 'disk: a new session\'s head and messages.json are written at once');
    s.title = 'one';
    env.disk.save(s);
    await sleep(1000);
    s.title = 'two';
    env.disk.save(s);
    const inTime = await waitFor(() => JSON.parse(read(env.p.head)).title === 'two', 1100);
    check(inTime, 'disk: a save waits 1.5 s from the first change (a later change does not push it back)');
  }

  // a running turn: the head says so, the journal gets urgent events at once and the others within a second
  {
    const s = fresh('99999999aaa2');
    const env = setup(s);
    env.disk.save(s, true);
    const t = makeTurn(s.id, 1);
    const run = runOf(t);
    env.runs.set(s.id, run);
    env.disk.turnStarted(s, run);
    const h1 = JSON.parse(read(env.p.head));
    const jfile = F.journalOf(env.dir, s.id, t.id);
    run.events.push(t.events[0], t.events[1]);
    env.disk.event(s, run, false);
    const notYet = lines(jfile).length;
    run.events.push(t.events[2]);
    env.disk.event(s, run, true);
    const atOnce = lines(jfile).length;
    run.events.push(...t.events.slice(3));
    env.disk.event(s, run, false);
    await sleep(1300);
    const j = F.readJournal(jfile);
    check(h1.running && h1.running.turnId === t.id && notYet === 1 && atOnce === 5 && j.events.length === t.events.length && j.stats && j.stats.tools === 0, `disk: a running turn: the head says so; urgent events at once, the rest within a second (${notYet} → ${atOnce} lines, ${j.events.length} events)`);
    // its end: asynchronously, then everything in place
    s.turns.push(t);
    s.messages.push({ role: 'user', content: 'p1' }, { role: 'assistant', content: 'a1' });
    env.runs.delete(s.id);
    const written = env.disk.turnEnded(s, run, t);
    const before = fs.existsSync(F.turnFileOf(env.dir, s.id, t.id));
    await written;
    const head = JSON.parse(read(env.p.head));
    check(written instanceof Promise && !before && fs.existsSync(F.turnFileOf(env.dir, s.id, t.id)) && !fs.existsSync(jfile) && !head.running && head.turnsTotal === 1 && canon(F.readSession(env.dir, s.id)) === canon({ ...s, running: null, partial: null }), 'disk: a turn\'s end is written asynchronously: its file, its row, the head (not running), messages.json, the journal gone');

    // a stop while an end is on its way: finished at once, its row not written twice
    const two = turnThrough(env, s, 2);
    env.disk.flushAll();
    const atStop = fs.existsSync(F.turnFileOf(env.dir, s.id, two.t.id)) && !fs.existsSync(F.journalOf(env.dir, s.id, two.t.id)) && F.readIndex(env.p.index).rows.length === 2;
    await two.written;
    check(atStop && lines(env.p.index).length === 2 && canon(F.readSession(env.dir, s.id)) === canon({ ...s, running: null, partial: null }), 'disk: a stop (flushAll) finishes an end on its way at once; the end does not add its row again');

    // a head written while an end is on its way: the newer head stays
    const three = turnThrough(env, s, 3);
    s.title = 'renamed during the end';
    env.disk.save(s, true);
    await three.written;
    const h3 = JSON.parse(read(env.p.head));
    check(h3.title === 'renamed during the end' && h3.turnsTotal === 3 && h3.turns[2].id === three.t.id, 'disk: a head written while an end is on its way stays (the end does not write an older one over it)');

    // a finished turn changed afterwards: its file (a skill candidate), its row (clientStats) as a patch line
    const four = turnThrough(env, s, 4);
    four.t.events.push({ type: 'skill.candidate', candidate: { id: 'k9' }, t: 1 });
    env.disk.turnFileChanged(s, four.t);
    four.t.clientStats = { rank: 'S', dopa: 3 };
    env.disk.turnRowChanged(s, four.t, ['clientStats']);
    await four.written;
    await sleep(30);
    const back = F.readSession(env.dir, s.id);
    check(back.turns[3].events.some((e) => e.type === 'skill.candidate') && back.turns[3].clientStats.rank === 'S' && F.readIndex(env.p.index).patches === 1, 'disk: a finished turn changed afterwards: its file and a patch line, after its end is written');

    // frozen (a restart hands over): nothing is written
    env.state.frozen = true;
    s.title = 'frozen';
    env.disk.save(s, true);
    const run5 = runOf(makeTurn(s.id, 5));
    const w5 = env.disk.turnEnded(s, run5, makeTurn(s.id, 5));
    check(JSON.parse(read(env.p.head)).title === 'renamed during the end' && w5 === null, 'disk: frozen for a restart, nothing is written');
    env.state.frozen = false;
  }

  // removed while its end is on its way: nothing comes back
  {
    const s = fresh('99999999aaa3');
    const env = setup(s);
    env.disk.save(s, true);
    const one = turnThrough(env, s, 1);
    env.sessions.delete(s.id);
    env.disk.removed(s);
    await one.written;
    check(!fs.existsSync(env.p.head) && !fs.existsSync(env.p.folder), 'disk: a session removed while its end is on its way: its head and folder stay gone');
  }

  // the start: form 1 moved only when the drive holds it twice
  {
    const dir = world();
    const s = makeSession('99999999aaa4', { turns: 2, running: true });
    const file = path.join(dir, `${s.id}.json`);
    fs.writeFileSync(file, JSON.stringify(s));
    const was = { hooks: process.env.CRUNCH_TEST_HOOKS, free: process.env.CRUNCH_TEST_STORE_FREE };
    try {
      process.env.CRUNCH_TEST_HOOKS = '1';
      process.env.CRUNCH_TEST_STORE_FREE = '1000';
      warned.length = 0;
      const d1 = new SessionDisk({ dir, sessions: new Map(), runs: new Map(), log });
      const l1 = d1.load();
      const kept = l1.length === 1 && !d1.is2(l1[0]) && JSON.parse(read(file)).store === undefined && !fs.existsSync(F.backupDirOf(dir)) && warned.some((w) => /old form/.test(w));
      process.env.CRUNCH_TEST_STORE_FREE = String(10 * 1024 ** 4);
      const d2 = new SessionDisk({ dir, sessions: new Map(), runs: new Map(), log });
      const l2 = d2.load();
      // (form 2 keeps rows: the whole turns come from turnOf)
      const whole = l2[0] ? { ...l2[0], turns: l2[0].turns.map((r) => d2.turnOf(l2[0], r)) } : null;
      check(kept && l2.length === 1 && d2.is2(l2[0]) && JSON.parse(read(file)).store === 2 && fs.existsSync(path.join(F.backupDirOf(dir), `${s.id}.json`)) && canon(whole) === canon(settled(s)), 'disk: at the start, form 1 stays when the drive cannot hold it twice, and is moved (its running turn interrupted) when it can');
    } finally {
      for (const [k, v] of [['CRUNCH_TEST_HOOKS', was.hooks], ['CRUNCH_TEST_STORE_FREE', was.free]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    const free = freeBytesSync(dir);
    check(free === null || (typeof free === 'number' && free > 0), `disk: the free space of the drive is read (${free})`);
  }

  // ── stage 3: rows in memory, the whole turn when asked for ──
  const C = await import('../../server/gm/commits.js');
  const hooksWas = process.env.CRUNCH_TEST_HOOKS;
  process.env.CRUNCH_TEST_HOOKS = '1';
  try {
    const dir = world();
    const s0 = makeSession('99999999aaa5', { turns: 6, longText: true, thumb: true });
    fs.writeFileSync(path.join(dir, `${s0.id}.json`), JSON.stringify(s0));
    const sessions = new Map();
    const runs = new Map();
    const disk = new SessionDisk({ dir, sessions, runs, log });
    const [s] = disk.load();
    sessions.set(s.id, s);
    let threw = '';
    try {
      void s.turns[0].events;
    } catch (err) {
      threw = err.message;
    }
    const whole = s.turns.map((r) => disk.turnOf(s, r));
    check(s.turns.every((r) => !Object.keys(r).includes('events')) && /store\.turnOf/.test(threw) && canon(whole) === canon(s0.turns) && whole[0].display.text === s0.turns[0].display.text && s.turns[0].display.text.length === 400 && disk.cache.size === 6, 'stage 3: the start keeps rows (no events; reading them throws in the tests); turnOf gives each turn whole (its prompt not cut, its thumbnail), through the cache');
    // the cache's limit: over it the least recently used turns go, and come back from their files
    const small = new SessionDisk({ dir, sessions: new Map([[s.id, s]]), runs: new Map(), log, cacheBytes: 3000 });
    for (const r of s.turns) small.turnOf(s, r);
    const again = small.turnOf(s, s.turns[0]);
    check(small.cache.bytes <= 3000 + 2000 && small.cache.size < 6 && canon(again) === canon(s0.turns[0]), `stage 3: the cache keeps its limit (${small.cache.bytes} bytes, ${small.cache.size} turns) and a turn pushed out is read again whole`);
    // edits.jsonl: made once for turns that have no line (moved before it existed), then read from the file only
    let asked = 0;
    const sum = (t) => {
      asked++;
      return C.turnEditsOf(t, s.workspace);
    };
    const e1 = disk.edits(s, sum);
    const firstAsked = asked;
    const fresh2 = new SessionDisk({ dir, sessions: new Map([[s.id, s]]), runs: new Map(), log });
    const e2 = fresh2.edits(s, sum);
    const ref = s0.turns.map((t) => C.turnEditsOf(t, s.workspace));
    check(firstAsked === 6 && asked === 6 && canon(e1) === canon(ref) && canon(e2) === canon(ref) && e1.some((x) => x.files.length), `stage 3: edits.jsonl is made once for the turns that have no line, then read from it (asked ${firstAsked} then ${asked - firstAsked} times)`);
    // files_changed: the edits by file from edits.jsonl (and a running turn) are the ones of every turn's events
    const run = { turnId: `${s.id}-7-x`, startedAt: Date.now(), events: makeTurn(s.id, 7).events, kind: 'turn' };
    const store = { sessions: new Map([[s.id, s]]), runs: new Map([[s.id, run]]), turnEdits: (x) => disk.edits(x, sum), turnOf: (x, r) => disk.turnOf(x, r) };
    const keyOf = (p) => path.resolve(p).toLowerCase();
    const now = C.editsByFile(store, keyOf);
    const old = new Map();
    for (const tr of [...s0.turns.map((t) => ({ events: t.events, at: t.endedAt || t.startedAt })), { events: run.events, at: Date.now() }]) {
      for (const x of C.editsOfEvents(tr.events, s.workspace, tr.at)) {
        const k = keyOf(x.abs);
        if (!old.has(k)) old.set(k, []);
        old.get(k).push({ who: s.id, at: x.at, added: x.added, removed: x.removed });
      }
    }
    const whoOf = (list, since) => [...new Map(list.filter((e) => e.at >= since).sort((x, y) => y.at - x.at).map((e) => [e.who, true])).keys()];
    const lineSets = (list) => list.map((e) => `${e.at}:${[...e.added].sort().join('|')}:${[...e.removed].sort().join('|')}`).sort();
    let same = now.size === old.size;
    for (const [k, list] of old) {
      const mine = now.get(k) || [];
      for (const since of [0, s0.turns[3].startedAt]) {
        if (JSON.stringify(whoOf(mine, since)) !== JSON.stringify(whoOf(list, since))) same = false;
        const lined = C.withLines(store, mine.filter((e) => e.at >= since), k, keyOf, since);
        if (JSON.stringify(lineSets(lined)) !== JSON.stringify(lineSets(list.filter((e) => e.at >= since)))) same = false;
      }
    }
    check(same && now.size > 0, `stage 3: files_changed's edits by file from edits.jsonl give the same sessions, times and lines as reading every turn (${now.size} files)`);

    // GameMaster's earlier conversation (carryFor) on rows: newest first, only the turns the budget takes are read, and
    // the text is the one every turn read whole gives. (GameMaster's module reads the data folder when it loads: only
    // with a test data folder, scripts/lib/test-env.mjs)
    const { notTestDir } = await import('./test-paths.mjs');
    if (process.env.CRUNCH_DATA_DIR && !notTestDir(process.env.CRUNCH_DATA_DIR)) {
      const H = await import('../../server/gm/host.js');
      const gdir = world();
      const big = makeSession('99999999aaa6', { turns: 0, kind: 'gm' });
      big.turns = Array.from({ length: 40 }, (_, i) => ({ ...makeTurn(big.id, i + 1), display: { text: `ask ${i} ${'x'.repeat(2000)}` }, events: [{ type: 'text.delta', text: `answer ${i} ${'y'.repeat(2000)}`, t: T0 + i }] }));
      fs.writeFileSync(path.join(gdir, `${big.id}.json`), JSON.stringify(big));
      const gdisk = new SessionDisk({ dir: gdir, sessions: new Map(), runs: new Map(), log });
      const [rows] = gdisk.load();
      let reads = 0;
      const lazy = H.GmHost.prototype.carryFor.call({ data: {}, secrets: () => [], store: { turnOf: (x, r) => (reads++, gdisk.turnOf(x, r)) } }, rows, 'lost');
      const exact = H.GmHost.prototype.carryFor.call({ data: {}, secrets: () => [] }, big, 'lost');
      check(!!lazy && !!exact && lazy.text === exact.text && lazy.count === exact.count && lazy.total === exact.total && lazy.count < lazy.total && reads > 0 && reads < 40, `stage 3: GameMaster's carryFor on rows reads only the newest turns the budget takes (${reads} of 40) and gives the same text, ${lazy && lazy.count} of ${lazy && lazy.total}`);
    }
  } finally {
    if (hooksWas === undefined) delete process.env.CRUNCH_TEST_HOOKS;
    else process.env.CRUNCH_TEST_HOOKS = hooksWas;
  }
}
