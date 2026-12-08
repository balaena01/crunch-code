// The sessions on disk, form 2 (server/session-files.js, docs/internal/session-store.md): look, move a copy and compare,
// write a session back in form 1, measure.
//   node scripts/session-store.mjs check --dir <sessions>              each session's form, turns, journals, missing files
//                                                                      (reads only)
//   node scripts/session-store.mjs verify --from <sessions> --work <new folder>
//        copies the form-1 files of --from into <work>/sessions, moves them to form 2 there, and compares each session
//        read back with the original (its running turn settled as the server does). --from is only read
//   node scripts/session-store.mjs export-v1 --dir <sessions> --id <id> --out <file>   one session as one form-1 JSON
//   node scripts/session-store.mjs restore-v1 --dir <sessions> --id <id> --yes
//        the sessions-v1/ copy back in the head's place, the folder to sessions-trash/ (the turns since the move are
//        lost to this session). Only with Crunch Code stopped
//   node scripts/session-store.mjs bench --work <a folder verify made>
//        times and memory: loading form 1 against form 2 (each in a fresh process), and the longest stop of the event
//        loop for one save: form 1's whole file against form 2's journal append and a turn's end
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import * as F from '../server/session-files.js';

const SELF = fileURLToPath(import.meta.url);
const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : null;
};
const flag = (name) => rest.includes(`--${name}`);
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const mb = (n) => (n / 1048576).toFixed(1);
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const canon = (v) => JSON.stringify(sortKeys(v));
// form 1 with its running turn settled (as the server's load and loadSession do)
function settled(s) {
  const x = JSON.parse(JSON.stringify(s));
  if (x.running) {
    if (x.partial) x.turns.push(F.interruptedTurn(x.partial, x.updatedAt));
    F.markInterrupted(x, x.messages);
  }
  x.running = null;
  x.partial = null;
  return x;
}
const isSession = (s) => !!s && F.validId(s.id) && Array.isArray(s.messages) && Array.isArray(s.turns);
const jsonFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name);

if (cmd === 'check') {
  const dir = opt('dir') || fail('--dir <sessions folder>');
  const rows = [];
  for (const name of jsonFiles(dir)) {
    let s;
    try {
      s = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      rows.push(`${name.padEnd(18)} not readable`);
      continue;
    }
    if (!isSession(s)) {
      rows.push(`${name.padEnd(18)} not a session`);
      continue;
    }
    if (s.store !== F.STORE) {
      rows.push(`${name.padEnd(18)} form 1 · ${s.turns.length} turns${s.running ? ' · running' : ''}`);
      continue;
    }
    const p = F.pathsOf(dir, s.id);
    const idx = F.readIndex(p.index);
    const missing = idx.rows.filter((r) => !fs.existsSync(F.turnFileOf(dir, s.id, r.id))).length;
    const journals = fs.existsSync(p.turns) ? fs.readdirSync(p.turns).filter((n) => n.endsWith('.jsonl')).length : 0;
    const old = s.turns.some((t) => Array.isArray(t.events) && t.events.length) || s.messages.length > 0 || !!s.partial;
    const notes = [missing && `${missing} turn file(s) missing`, idx.torn && 'index: last line cut', idx.bad && `index: ${idx.bad} bad line(s)`, journals && `${journals} journal(s)`, s.running && 'says a turn runs', old && 'written back by an older version'].filter(Boolean);
    rows.push(`${name.padEnd(18)} form 2 · ${idx.rows.length} turns${s.turnsTotal !== idx.rows.length ? ` (head says ${s.turnsTotal})` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
  }
  const orphans = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !fs.existsSync(path.join(dir, `${e.name}.json`))).map((e) => e.name);
  console.log(rows.join('\n') || '(no session files)');
  if (orphans.length) console.log(`folders with no head (loadAll moves them to sessions-trash/): ${orphans.join(', ')}`);
} else if (cmd === 'verify') {
  const from = opt('from') || fail('--from <a sessions folder with form-1 files>');
  const work = opt('work') || fail('--work <a new folder>');
  if (fs.existsSync(work) && fs.readdirSync(work).length) fail(`${work} is not empty`);
  if (path.resolve(work).startsWith(path.resolve(from))) fail('--work must not be inside --from');
  const dir = path.join(work, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const originals = [];
  for (const name of jsonFiles(from)) {
    fs.copyFileSync(path.join(from, name), path.join(dir, name));
    originals.push(name);
  }
  let t0 = performance.now();
  const r = F.loadAll(dir);
  const moveMs = performance.now() - t0;
  let diff = 0;
  const lines = [];
  for (const name of originals) {
    const text = fs.readFileSync(path.join(from, name), 'utf8');
    let s;
    try {
      s = JSON.parse(text);
    } catch {
      lines.push(`${name.padEnd(18)} not JSON: left as it is`);
      continue;
    }
    if (!isSession(s)) {
      lines.push(`${name.padEnd(18)} not a session: left as it is`);
      continue;
    }
    t0 = performance.now();
    const back = F.readSession(dir, s.id);
    const readMs = performance.now() - t0;
    const same = canon(back) === canon(settled(s));
    const copy = fs.existsSync(path.join(F.backupDirOf(dir), name)) && fs.readFileSync(path.join(F.backupDirOf(dir), name), 'utf8') === text;
    const head = JSON.parse(fs.readFileSync(F.pathsOf(dir, s.id).head, 'utf8'));
    const oldReads = Array.isArray(head.messages) && Array.isArray(head.turns) && head.turns.every((t) => Array.isArray(t.events));
    if (!same || !copy || !oldReads) diff++;
    lines.push(`${name.padEnd(18)} ${mb(Buffer.byteLength(text)).padStart(6)} MB ${String(s.turns.length).padStart(4)} turns · read back ${same ? 'SAME' : 'DIFFERENT'} · sessions-v1 copy ${copy ? 'ok' : 'MISSING'} · head an older version reads: ${oldReads ? 'yes' : 'NO'} · whole read ${readMs.toFixed(0)} ms`);
  }
  console.log(lines.join('\n'));
  console.log(`\nmoved ${r.sessions.length} session(s) in ${moveMs.toFixed(0)} ms${r.problems.length ? `; problems:\n  ${r.problems.join('\n  ')}` : ''}`);
  if (diff) fail(`${diff} session(s) differ`);
  console.log('✓ every session reads back the same');
} else if (cmd === 'export-v1') {
  const dir = opt('dir') || fail('--dir <sessions folder>');
  const id = opt('id') || fail('--id <session id>');
  const out = opt('out') || fail('--out <file>');
  if (fs.existsSync(out) && !flag('force')) fail(`${out} exists (--force to overwrite)`);
  const s = F.readSession(dir, id);
  if (!s) fail(`no session ${id} in ${dir}`);
  fs.writeFileSync(out, JSON.stringify(s));
  console.log(`✓ ${id}: ${s.turns.length} turns → ${out}`);
} else if (cmd === 'restore-v1') {
  const dir = opt('dir') || fail('--dir <sessions folder>');
  const id = opt('id') || fail('--id <session id>');
  if (!flag('yes')) fail('restore-v1 puts the sessions-v1/ copy back (the turns since the move are lost to the session): run it with Crunch Code stopped, and add --yes');
  const r = F.restoreV1(dir, id);
  if (!r.ok) fail(r.problem);
  console.log(`✓ ${id}: the form-1 copy is back${r.trashed ? `; its form-2 folder is in ${r.trashed}` : ''}`);
} else if (cmd === 'bench') {
  const work = opt('work') || fail('--work <a folder verify made>');
  const dir = path.join(work, 'sessions');
  const v1 = F.backupDirOf(dir);
  if (!fs.existsSync(v1)) fail(`${v1} is missing: run verify first`);
  const one = (mode) => {
    const r = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=4096', SELF, 'bench-one', mode, '--work', work], { encoding: 'utf8' });
    return (r.stdout || r.stderr || '').trim();
  };
  console.log('loading (each in a fresh process):');
  for (const m of ['form1', 'form2', 'form2-open']) console.log(`  ${one(m)}`);
  // the longest stop of the event loop while one save runs (a setImmediate chain notes the gaps)
  const files = jsonFiles(v1).map((n) => ({ n, size: fs.statSync(path.join(v1, n)).size })).sort((a, b) => b.size - a.size);
  const sessions = files.map((f) => JSON.parse(fs.readFileSync(path.join(v1, f.n), 'utf8'))).filter(isSession);
  const biggest = sessions[0];
  const chatty = sessions.slice().sort((a, b) => JSON.stringify(b.messages).length - JSON.stringify(a.messages).length)[0];
  const stop = async (fn) => {
    let last = performance.now();
    let max = 0;
    let on = true;
    const tick = () => {
      const n = performance.now();
      max = Math.max(max, n - last);
      last = n;
      if (on) setImmediate(tick);
    };
    await new Promise((r) => setTimeout(r, 50));
    last = performance.now();
    setImmediate(tick);
    await fn();
    await new Promise((r) => setTimeout(r, 20));
    on = false;
    return max;
  };
  const bdir = path.join(work, 'bench', 'sessions');
  fs.rmSync(path.join(work, 'bench'), { recursive: true, force: true });
  fs.mkdirSync(bdir, { recursive: true });
  const round = async (label, fn) => {
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await stop(fn));
    console.log(`  ${label}: ${r.map((x) => x.toFixed(1)).join(' / ')} ms`);
  };
  console.log(`the longest stop of the event loop in one save (3 rounds):`);
  const f1 = path.join(bdir, 'form1.json');
  await round(`form 1, the biggest session (${mb(files[0].size)} MB): stringify + writeFile + rename`, () => new Promise((r) => { const text = JSON.stringify(biggest); fs.writeFile(`${f1}.tmp`, text, () => fs.rename(`${f1}.tmp`, f1, r)); }));
  for (const s of [biggest, chatty]) {
    const turn = s.turns.slice().sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
    if (!turn) continue;
    const mem = { ...s, turns: s.turns.slice(), messages: s.messages.slice(), running: null, partial: null };
    const evs = turn.events.slice(0, 50);
    F.startJournal(bdir, s.id, { id: turn.id, startedAt: turn.startedAt });
    const kb = (JSON.stringify(evs).length / 1024).toFixed(0);
    await round(`form 2, ${s.id.slice(0, 6)}: append 50 events (${kb} KB) to the journal`, () => F.appendJournal(bdir, s.id, turn.id, evs));
    await round(`form 2, ${s.id.slice(0, 6)}: a turn's end (turn ${mb(JSON.stringify(turn).length)} MB, messages ${mb(JSON.stringify(s.messages).length)} MB, head)`, () => F.finishTurnFiles(bdir, mem, turn, { messages: true }));
  }
  fs.rmSync(path.join(work, 'bench'), { recursive: true, force: true });
} else if (cmd === 'bench-one') {
  const mode = rest[0];
  const work = opt('work');
  const dir = path.join(work, 'sessions');
  const gc = () => global.gc && global.gc();
  gc();
  const m0 = process.memoryUsage();
  const t0 = performance.now();
  const keep = [];
  let label = '';
  if (mode === 'form1') {
    const v1 = F.backupDirOf(dir);
    for (const n of jsonFiles(v1)) keep.push(JSON.parse(fs.readFileSync(path.join(v1, n), 'utf8')));
    label = `form 1: every file read and parsed (${keep.length})`;
  } else {
    const r = F.loadAll(dir);
    keep.push(r);
    label = `form 2: loadAll (heads, indexes, messages; ${r.sessions.length} sessions)`;
    if (mode === 'form2-open') {
      const big = r.sessions.slice().sort((a, b) => b.rows.length * 0 + fs.statSync(path.join(F.backupDirOf(dir), `${b.session.id}.json`)).size - fs.statSync(path.join(F.backupDirOf(dir), `${a.session.id}.json`)).size)[0];
      const t1 = performance.now();
      const cache = new F.TurnCache();
      for (const row of big.rows.slice(-3)) keep.push(F.turnEvents(dir, big.session.id, row.id, cache));
      label += ` + the newest 3 turns of the biggest session ${(performance.now() - t1).toFixed(1)} ms`;
    }
  }
  const ms = performance.now() - t0;
  gc();
  const m1 = process.memoryUsage();
  console.log(`${label}: ${ms.toFixed(0)} ms · heap ${mb(m1.heapUsed - m0.heapUsed)} MB more · rss ${mb(m1.rss)} MB`);
} else {
  console.log(fs.readFileSync(SELF, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(cmd ? 1 : 0);
}
