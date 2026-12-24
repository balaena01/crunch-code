// git for GameMaster's files_changed and commit_plan (server/gm/tools.js). git is run with execFile, never through a
// shell; nothing here changes the repository (its index, its files): commit_plan only writes patches in GameMaster's
// own folder, and GameMaster commits them with its own command tool (asked as its mode says, checked against the
// prohibitions like any command of it).
//   changedFiles(root)              git status: the files not committed
//   lastCommitTimes(root, files)    each file's last commit (ms); 0 for one never committed
//   hunksOf(root, file)             git diff -U0 HEAD: the file's change blocks, numbered from 0 (the same numbers in
//                                   files_changed and commit_plan)
//   editsOfEvents(events, ws, at)   what a turn's file tools wrote and took out, per file (for whose block is whose)
//   ownersOf(hunk, edits)           the sessions whose written lines are in a block
//   makePlan(root, commits, dir)    the patches and messages of a split, checked, and the one command that commits them
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const git = (root, args, { input = null, encoding = 'utf8', cwd = null } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile('git', [...(root ? ['-C', root] : []), '-c', 'core.quotepath=false', ...args], { cwd: cwd || undefined, windowsHide: true, timeout: 30000, maxBuffer: 64 * 1024 * 1024, encoding: encoding === 'buffer' ? 'buffer' : 'utf8' }, (err, out, errOut) => {
      // (git diff --no-index ends with 1 when the two differ)
      if (err && !(args.includes('--no-index') && err.code === 1)) return reject(Object.assign(new Error(String(errOut || err.message).trim().slice(0, 300)), { code: err.code }));
      resolve(out);
    });
    child.stdin?.on('error', () => {});
    if (input != null && child.stdin && !child.stdin.writableEnded && !child.stdin.destroyed) child.stdin.end(input);
  });
export const keyOf = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

// ── what is not committed ───────────────────────────────────────────────
// → [{ file (relative, "/"), status ("M", "A", "D", "R", "??"), staged (bool: something of it is in the index) }]
export async function changedFiles(root) {
  const out = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const parts = String(out).split('\0');
  const list = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    list.push({ file: e.slice(3), status: xy === '??' ? '??' : xy.replace(/ /g, '').slice(0, 1) || '?', staged: xy !== '??' && xy[0] !== ' ' });
    if (/[RC]/.test(xy)) i++; // a rename or a copy: the old name follows
  }
  return list;
}

// each file's last commit (ms), from one git log per 150 files; a file never committed (or not found in the last
// 1000 commits that touched these files) → 0
export async function lastCommitTimes(root, files) {
  const at = new Map();
  for (let i = 0; i < files.length; i += 150) {
    const part = files.slice(i, i + 150);
    let out = '';
    try {
      out = await git(root, ['log', '-n', '1000', '--format=%x01%ct', '--name-only', '--no-renames', '--', ...part]);
    } catch {
      out = '';
    }
    let t = 0;
    for (const line of String(out).split('\n')) {
      if (line.startsWith('\x01')) t = Number(line.slice(1)) * 1000 || 0;
      else if (line && !at.has(line)) at.set(line, t);
    }
  }
  return new Map(files.map((f) => [f, at.get(f) || 0]));
}

// ── change blocks ───────────────────────────────────────────────────────
// git diff -U0 → [{ oldStart, oldLen, newStart, newLen, del: [lines], add: [lines], endOld, endNew }]; a binary file
// → null. endOld / endNew: the block holds the file's last line, which has no line end in HEAD / now ("\ No newline at
// end of file" after its - / + lines)
export function parseHunks(out) {
  const hunks = [];
  let cur = null;
  let last = '';
  let binary = false;
  for (const l of String(out).split('\n')) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (m) {
      cur = { oldStart: Number(m[1]), oldLen: m[2] == null ? 1 : Number(m[2]), newStart: Number(m[3]), newLen: m[4] == null ? 1 : Number(m[4]), del: [], add: [] };
      hunks.push(cur);
      last = '';
      continue;
    }
    if (/^Binary files .* differ$/.test(l) || l.startsWith('GIT binary patch')) binary = true;
    if (!cur) continue;
    if (l.startsWith('-')) {
      cur.del.push(l.slice(1));
      last = '-';
    } else if (l.startsWith('+')) {
      cur.add.push(l.slice(1));
      last = '+';
    } else if (l.startsWith('\\')) {
      if (last === '-') cur.endOld = true;
      else if (last === '+') cur.endNew = true;
    }
  }
  return binary ? null : hunks;
}
export async function hunksOf(root, file) {
  return parseHunks(await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', 'HEAD', '--', file]));
}
// a block in short: "+12,3" (where it is in the file now, how many lines), "-12,3" when it only takes lines out
export const hunkWhere = (h) => (h.add.length ? `+${h.newStart},${h.newLen}` : `-${h.oldStart},${h.oldLen}`);

// ── whose block is whose ────────────────────────────────────────────────
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch', 'patch']);
const PATCH_TOOLS = new Set(['apply_patch', 'patch']);
const ADDED = /^(content|new_string|new_str|newText|new_text|new_source)$/;
const REMOVED = /^(old_string|old_str|oldText|old_text)$/;
// a line worth matching: not a brace or a blank line
const worth = (l) => String(l).trim().length >= 4;
// what each file tool call of a turn wrote and took out → [{ abs, at, added: Set, removed: Set }]. A patch tool's
// lines come from its result (Codex's apply_patch: the diff). Args cut short in the LOG give the path only
export function editsOfEvents(events, workspace, at) {
  const list = Array.isArray(events) ? events : [];
  const results = new Map(list.filter((e) => e.type === 'tool.result' && e.id).map((e) => [e.id, String(e.output || '')]));
  const out = [];
  for (const e of list) {
    if (e.type !== 'tool.call' || !FILE_TOOLS.has(e.name)) continue;
    let a = null;
    try {
      a = typeof e.args === 'string' ? JSON.parse(e.args) : e.args || {};
    } catch {
      const m = /"(?:file_path|path|notebook_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(e.args || ''));
      a = m ? { file_path: JSON.parse(`"${m[1]}"`) } : {};
    }
    const added = new Set();
    const removed = new Set();
    const pick = (v, k) => {
      if (typeof v === 'string') {
        if (ADDED.test(k)) for (const l of v.split('\n')) if (worth(l)) added.add(l.trim());
        if (REMOVED.test(k)) for (const l of v.split('\n')) if (worth(l)) removed.add(l.trim());
      } else if (Array.isArray(v)) v.forEach((x) => pick(x, k));
      else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) pick(vv, kk);
    };
    pick(a, '');
    if (PATCH_TOOLS.has(e.name)) {
      for (const l of (results.get(e.id) || '').split('\n')) {
        if (/^\+(?!\+\+)/.test(l) && worth(l.slice(1))) added.add(l.slice(1).trim());
        else if (/^-(?!--)/.test(l) && worth(l.slice(1))) removed.add(l.slice(1).trim());
      }
    }
    const files = [a.file_path || a.path || a.notebook_path, ...(Array.isArray(a.files) ? a.files : [])].filter((p) => typeof p === 'string' && p);
    for (const p of files) out.push({ abs: path.resolve(workspace || '.', p), at: e.t || at || 0, added, removed });
  }
  return out;
}
// a finished turn's file writes in short, kept per session (server/session-disk.js edits.jsonl) so files_changed does
// not read every turn: the files its file tools wrote, each with the time of its last write → { turn, at, files: [[abs,
// at], …] }
export function turnEditsOf(rec, workspace) {
  const at = rec.endedAt || rec.startedAt || 0;
  const last = new Map();
  for (const x of editsOfEvents(rec.events, workspace, at)) last.set(x.abs, Math.max(last.get(x.abs) || 0, x.at || 0));
  return { turn: rec.id, at, files: [...last.entries()] };
}

// Every session's file edits, by file (files_changed): keyOf(abs) → [{ who, at, turn? , added?, removed? }]. A finished
// turn gives one entry per file it wrote (its last write's time; no lines: withLines adds them when asked for), from
// store.turnEdits; a running turn one per write, with its lines (store.runs, run.events)
export function editsByFile(store, keyOf) {
  const out = new Map();
  const put = (abs, e) => {
    const k = keyOf(abs);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(e);
  };
  for (const s of store.sessions.values()) {
    for (const te of store.turnEdits(s)) for (const [abs, at] of te.files) put(abs, { who: s.id, at, turn: te.turn });
    const run = store.runs.get(s.id);
    if (run) for (const x of editsOfEvents(run.events, s.workspace, Date.now())) put(x.abs, { who: s.id, at: x.at, added: x.added, removed: x.removed });
  }
  return out;
}
// entries of one file (editsByFile) with their lines, for ownersOf: a finished turn's entry becomes its writes of that
// file at or after `since`, read from the turn (store.turnOf). memo: Map kept by the caller for one call
export function withLines(store, entries, fileKey, keyOf, since = 0, memo = new Map()) {
  const out = [];
  for (const e of entries) {
    if (e.added) {
      out.push(e);
      continue;
    }
    const memoKey = `${e.who}/${e.turn}`;
    if (!memo.has(memoKey)) {
      const s = store.sessions.get(e.who);
      const row = s && s.turns.find((t) => t.id === e.turn);
      const t = row ? store.turnOf(s, row) : null;
      memo.set(memoKey, t ? editsOfEvents(t.events, s.workspace, t.endedAt || t.startedAt || 0) : []);
    }
    for (const x of memo.get(memoKey)) if (keyOf(x.abs) === fileKey && (x.at || 0) >= since) out.push({ who: e.who, at: x.at, added: x.added, removed: x.removed });
  }
  return out;
}

// the sessions whose writes hold a block's lines: edits = [{ who, at, added, removed }] of the file (after its last
// commit) → [who] (most lines first, then the newest), or [] (by hand, a command, a session's LOG cut short)
export function ownersOf(hunk, edits) {
  const added = hunk.add.filter(worth).map((l) => l.trim());
  const lines = added.length ? added : hunk.del.filter(worth).map((l) => l.trim());
  const side = added.length ? 'added' : 'removed';
  if (!lines.length) return [];
  const score = new Map();
  for (const e of edits) {
    const n = lines.filter((l) => e[side].has(l)).length;
    if (n) {
      const s = score.get(e.who) || { n: 0, at: 0 };
      score.set(e.who, { n: Math.max(s.n, n), at: Math.max(s.at, e.at || 0) });
    }
  }
  return [...score.entries()].sort((x, y) => y[1].n - x[1].n || y[1].at - x[1].at).map(([who]) => who);
}

// ── a split into commits ────────────────────────────────────────────────
const err = (message) => Object.assign(new Error(message), { planError: true });
// git status letters: M changed, T type changed, D deleted (HEAD has them); ??, A, R, C new at this path
const IN_HEAD = new Set(['M', 'T', 'D']);
const HAS_BLOCKS = new Set(['M', 'T']);
const isText = (b) => !b.subarray(0, 8000).includes(0);
// the working file as git would store it: core.autocrlf true / input → CRLF read as LF in a text file. The result is
// checked against git hash-object (with the folder's filters) before a patch is made from it
async function storedOf(root, file, crlf) {
  const b = fs.readFileSync(path.join(root, file));
  return crlf && isText(b) ? Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : b;
}
// "3" → { n: 3 }; "3:1-4" → { n: 3, from: 1, to: 4 } (added lines 1 to 4 of block 3); "all" → 'all'
function refOf(r) {
  const s = String(r).trim();
  if (s === 'all') return 'all';
  const m = /^(\d{1,4})(?::(\d{1,5})-(\d{1,5}))?$/.exec(s);
  if (!m) return null;
  return m[2] ? { n: Number(m[1]), from: Number(m[2]), to: Number(m[3]) } : { n: Number(m[1]) };
}

// commits: [{ message, take: { file: 'all' | [ref…] } }] in the order they are made. dir: GameMaster's folder for
// the plan's files. → { id, dir, head, commits: [{ n, subject, files: ['a.js [0,2]', 'b.md (all)'] }], left: [...],
// run (one command line), staged (files already in the index: the command stops at its first step) }
export async function makePlan(root, commits, dir) {
  if (!Array.isArray(commits) || !commits.length) throw err('commits: give at least one commit.');
  if (commits.length > 30) throw err('commits: 30 at most.');
  const head = String(await git(root, ['rev-parse', '--short', 'HEAD']).catch(() => '')).trim();
  if (!head) throw err(`${root} has no commit yet (HEAD): make the first commit by hand.`);
  const status = await changedFiles(root);
  const byFile = new Map(status.map((c) => [c.file, c]));
  const autocrlf = String(await git(root, ['config', '--get', 'core.autocrlf']).catch(() => '')).trim().toLowerCase();
  const crlf = autocrlf === 'true' || autocrlf === 'input';
  // per file: what each block goes to
  const files = new Map(); // file → { c, hunks|null, segs: Map(n → [{ step, from, to }]), all: step|null }
  const takeOf = async (file) => {
    if (files.has(file)) return files.get(file);
    const c = byFile.get(file);
    if (!c) throw err(`${file}: not a changed file of ${root} (read files_changed).`);
    // blocks for a file HEAD has and the folder still has; a new, deleted or binary file is taken whole
    const hunks = HAS_BLOCKS.has(c.status) ? await hunksOf(root, file) : null;
    const f = { c, hunks, segs: new Map(), all: null };
    files.set(file, f);
    return f;
  };
  const messages = [];
  for (const [i, cm] of commits.entries()) {
    const step = i + 1;
    const msg = String((cm && cm.message) || '').replace(/\r\n/g, '\n').trim();
    if (!msg) throw err(`commit ${step}: no message.`);
    if (msg.length > 5000) throw err(`commit ${step}: the message is longer than 5000 characters.`);
    messages.push(msg);
    const take = cm && cm.take && typeof cm.take === 'object' ? cm.take : null;
    if (!take || !Object.keys(take).length) throw err(`commit ${step}: take names no file.`);
    for (const [rawFile, refs] of Object.entries(take)) {
      const file = String(rawFile).replace(/\\/g, '/').replace(/^\.\//, '');
      const f = await takeOf(file);
      const list = refs === 'all' || refs === true ? ['all'] : Array.isArray(refs) ? refs : [refs];
      for (const raw of list) {
        const r = refOf(raw);
        if (!r) throw err(`commit ${step}: ${file}: "${raw}" is not a block ("3", "3:1-4" or "all").`);
        if (r === 'all' || !f.hunks) {
          if (r !== 'all') throw err(`commit ${step}: ${file} is ${f.c.status === '??' ? 'new' : f.c.status === 'D' ? 'deleted' : 'binary'}: take it as "all".`);
          if (f.all || f.segs.size) throw err(`commit ${step}: ${file} is taken twice.`);
          f.all = step;
          continue;
        }
        if (f.all) throw err(`commit ${step}: ${file} is taken twice (all, and block ${r.n}).`);
        const h = f.hunks[r.n];
        if (!h) throw err(`commit ${step}: ${file} has no block ${r.n} (it has ${f.hunks.length}: 0-${f.hunks.length - 1}).`);
        const segs = f.segs.get(r.n) || [];
        if (r.from == null) {
          if (segs.length) throw err(`commit ${step}: ${file} block ${r.n} is taken twice.`);
          segs.push({ step, from: 1, to: h.add.length, whole: true });
        } else {
          if (h.del.length) throw err(`commit ${step}: ${file} block ${r.n} also takes lines out: take it whole.`);
          if (r.from < 1 || r.to < r.from || r.to > h.add.length) throw err(`commit ${step}: ${file} block ${r.n} has added lines 1-${h.add.length}.`);
          if (segs.some((s) => s.whole || !(r.to < s.from || r.from > s.to))) throw err(`commit ${step}: ${file} block ${r.n}: lines ${r.from}-${r.to} are taken twice.`);
          segs.push({ step, from: r.from, to: r.to });
        }
        f.segs.set(r.n, segs);
      }
    }
  }
  const N = commits.length;
  const NEVER = N + 1; // a part no commit takes: it stays in the working tree
  // each file's content after each commit (0: HEAD)
  const states = new Map();
  for (const [file, f] of files) {
    const inHead = IN_HEAD.has(f.c.status);
    const headBuf = inHead ? await git(root, ['show', `HEAD:${file}`], { encoding: 'buffer' }) : null;
    let nowBuf = null;
    if (f.c.status !== 'D') nowBuf = await storedOf(root, file, crlf);
    // taken whole: a new, deleted or binary file, or a changed one taken as "all" (as files_changed says for a file with
    // too many blocks to list): HEAD's content before its commit, the content now from it on
    if (!f.hunks || f.all) {
      states.set(file, Array.from({ length: N + 1 }, (_, k) => (k >= f.all ? nowBuf : headBuf)));
      if (f.all && nowBuf) {
        const want = String(await git(root, ['hash-object', '--', file])).trim();
        const got = String(await git(null, ['hash-object', '--no-filters', '--stdin'], { input: nowBuf })).trim();
        if (want !== got) throw err(`${file}: could not read it as git stores it (line endings): commit it by hand.`);
      }
      continue;
    }
    const segsOf = f.hunks.map((h, n) => {
      const taken = (f.segs.get(n) || []).slice().sort((x, y) => x.from - y.from);
      if (taken.length === 1 && taken[0].whole) return [{ step: taken[0].step, del: h.del.length, add: h.add.length }];
      const out = [];
      let line = 1;
      for (const s of taken) {
        if (s.from > line) out.push({ step: NEVER, del: 0, add: s.from - line });
        out.push({ step: s.step, del: 0, add: s.to - s.from + 1 });
        line = s.to + 1;
      }
      if (line <= h.add.length || (!taken.length && h.del.length)) out.push({ step: NEVER, del: h.del.length, add: h.add.length - line + 1 });
      return out;
    });
    const text = headBuf.toString('utf8');
    const eol = text.endsWith('\n');
    const old = (eol ? text.slice(0, -1) : text).split('\n');
    // a file whose last line has no line end (in HEAD, now, or both): the block that holds that line decides it. Taken,
    // the file ends as it does now; not taken, as in HEAD. That block goes whole (or not at all)
    const endAt = f.hunks.findIndex((h) => h.endOld || h.endNew);
    if (endAt >= 0 && segsOf[endAt].length > 1) throw err(`${file}: block ${endAt} holds the file's last line, which has no line end: take block ${endAt} whole.`);
    const eolAt = (k) => (endAt < 0 ? eol : segsOf[endAt][0].step <= k ? !f.hunks[endAt].endNew : !f.hunks[endAt].endOld);
    const at = (k) => {
      const out = [];
      let pos = 0;
      f.hunks.forEach((h, i) => {
        const start = h.oldLen === 0 ? h.oldStart : h.oldStart - 1;
        out.push(...old.slice(pos, start));
        let d = 0;
        let n = 0;
        for (const s of segsOf[i]) {
          out.push(...(s.step <= k ? h.add.slice(n, n + s.add) : h.del.slice(d, d + s.del)));
          d += s.del;
          n += s.add;
        }
        pos = start + h.oldLen;
      });
      out.push(...old.slice(pos));
      return Buffer.from(out.join('\n') + (eolAt(k) ? '\n' : ''), 'utf8');
    };
    const st = Array.from({ length: N + 1 }, (_, k) => at(k));
    if (!st[0].equals(headBuf)) throw err(`${file}: could not read its blocks back to HEAD: commit it by hand.`);
    // every block taken: the last commit must hold the file as git would store it now
    if (segsOf.every((ss) => ss.every((s) => s.step !== NEVER))) {
      const want = String(await git(root, ['hash-object', '--', file])).trim();
      const got = String(await git(null, ['hash-object', '--no-filters', '--stdin'], { input: st[N] })).trim();
      if (want !== got) throw err(`${file}: its blocks do not add up to the file now (it changed meanwhile, or its line endings): read files_changed again.`);
    }
    states.set(file, st);
  }
  // the patches: git diff --no-index between the states before and after each commit
  const id = `${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${crypto.randomBytes(2).toString('hex')}`;
  const out = path.join(dir, id);
  fs.mkdirSync(out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-plan-'));
  const made = [];
  try {
    for (let k = 1; k <= N; k++) {
      const work = path.join(tmp, String(k));
      const names = [];
      for (const [file, st] of states) {
        const a = st[k - 1];
        const b = st[k];
        if ((a === null && b === null) || (a && b && a.equals(b))) continue;
        names.push(file);
        for (const [side, buf] of [['a', a], ['b', b]]) {
          if (!buf) continue;
          const p = path.join(work, side, file);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, buf);
        }
      }
      if (!names.length) throw err(`commit ${k}: it changes nothing.`);
      for (const side of ['a', 'b']) fs.mkdirSync(path.join(work, side), { recursive: true });
      let diff = await git(null, ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--binary', '--full-index', '--no-renames', '--no-prefix', '--no-color', '--no-ext-diff', 'a', 'b'], { encoding: 'buffer', cwd: work });
      // a new file's header names its b side twice: the usual form is "diff --git a/<p> b/<p>"
      diff = Buffer.from(diff.toString('latin1').replace(/^diff --git b\/(\S+) b\/\1$/gm, 'diff --git a/$1 b/$1'), 'latin1');
      const nn = String(k).padStart(2, '0');
      fs.writeFileSync(path.join(out, `${nn}.patch`), diff);
      fs.writeFileSync(path.join(out, `${nn}.msg`), `${messages[k - 1]}\n`);
      made.push({ n: k, subject: messages[k - 1].split('\n')[0].slice(0, 120), files: names });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // the blocks each commit takes, and those none takes, in short
  const label = (file, pick) => {
    const f = files.get(file);
    if (!f.hunks || f.all) return `${file} (all)`;
    const ns = [];
    f.hunks.forEach((h, n) => {
      for (const s of f.segs.get(n) || []) if (pick(s.step)) ns.push(s.whole ? String(n) : `${n}:${s.from}-${s.to}`);
    });
    return `${file} [${ns.join(',')}]`;
  };
  for (const c of made) c.files = c.files.map((file) => label(file, (step) => step === c.n));
  const left = [];
  for (const c of status) {
    const f = files.get(c.file);
    if (!f) left.push(`${c.file} (all)`);
    else if (f.hunks && !f.all) {
      const ns = [];
      f.hunks.forEach((h, n) => {
        const segs = f.segs.get(n) || [];
        if (!segs.length) ns.push(String(n));
        else if (!segs.some((s) => s.whole) && segs.reduce((k, s) => k + s.to - s.from + 1, 0) < h.add.length) ns.push(`${n} (some lines)`);
      });
      if (ns.length) left.push(`${c.file} [${ns.join(',')}]`);
    }
  }
  const q = (p) => `"${p}"`;
  const steps = made.map((c) => {
    const nn = String(c.n).padStart(2, '0');
    return `git -C ${q(root)} apply --cached ${q(path.join(out, `${nn}.patch`))} && git -C ${q(root)} commit -F ${q(path.join(out, `${nn}.msg`))}`;
  });
  const run = [`git -C ${q(root)} diff --cached --quiet`, ...steps].join(' && ');
  const staged = status.filter((c) => c.staged).map((c) => c.file);
  return { id, dir: out, head, commits: made, left, run, staged };
}

// the plans kept in GameMaster's folder: the newest `keep`
export function prunePlans(dir, keep = 10) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^\d{14}-[0-9a-f]{4}$/.test(n)).sort();
  } catch {
    return;
  }
  for (const n of names.slice(0, Math.max(0, names.length - keep))) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
}
