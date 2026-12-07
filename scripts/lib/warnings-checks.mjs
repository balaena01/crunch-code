// The recorded warnings (scripts/lib/warnings-corpus.json): real prohibition warnings from earlier sessions, each
// with what it should be: hit (the warning was right) or pass (a false warning, fixed). rulesUnitChecks runs the
// prohibitions, the key files and GameMaster's folder; skillsUnitChecks runs the home skills. Every time the matchers
// change (server/prohibit-match.js, server/skills/guard.js, server/gm/folder-guard.js, server/approvals.js keyHit),
// these run again: a fixed false warning that comes back fails, and so does a right warning that goes away.
//   open: true  a false warning not fixed yet: it may still hit (counted, not failed); when it stops hitting, the
//               line says so (take open off then)
// The commands keep their shape, with the places put as names: <repo> (the repository the session worked in),
// <home> (the user's home folder), <data> (the data folder, ~/.crunch-code), <temp> (the OS temp folder). They are
// judged in a world laid out as on the user's PC: a home folder in the OS temp folder with the data folder .crunch-code
// (its name counts: a repository's own .crunch-code/skills looks like it) and the repository (a git repository) in
// it, by a child process whose data folder that is (scripts/lib/warnings-run.mjs). scratch: the session's scratch
// folder (CRUNCH_SCRATCH, op.vars). The commands come from Windows (PowerShell, C:\…, Git Bash's /c/…): elsewhere this
// is skipped. How to add a new false warning: docs/rules.md "Recorded warnings".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const warningStats = { checks: 0, failed: 0, open: 0, nowPassing: 0, skipped: 0 };
export const CORPUS = fileURLToPath(new URL('./warnings-corpus.json', import.meta.url));
const RUNNER = fileURLToPath(new URL('./warnings-run.mjs', import.meta.url));
const PLACES = /<(repo|home|data|temp)>/g;
const KINDS = { rules: ['prohibition', 'keys', 'gamemaster'], skills: ['skills'], all: ['prohibition', 'keys', 'gamemaster', 'skills'] };

export function loadCorpus(file = CORPUS) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).entries;
}

// the names of a world (base: its home folder) → { map, expand(text) }
export function placesOf(base, dataDir) {
  const fwd = (p) => path.resolve(p).replace(/\\/g, '/');
  const map = { repo: fwd(path.join(base, 'repo')), home: fwd(base), data: fwd(dataDir), temp: fwd(path.join(base, 'temp')) };
  return { map, expand: (t) => (t == null ? t : String(t).replace(PLACES, (_, k) => map[k])) };
}

// the checks the entries name, from this process's server modules (in the child: its data folder is the world's)
export async function corpusChecks() {
  const pm = await import('../../server/prohibit-match.js');
  const pr = await import('../../server/prohibitions.js');
  const guard = await import('../../server/skills/guard.js');
  const gmf = await import('../../server/gm/folder-guard.js');
  const ap = await import('../../server/approvals.js');
  const prohibitionHits = (op, e) => {
    const item = e.item.builtin ? pr.BUILTINS.find((b) => b.id === e.item.builtin) : { id: 'recorded', text: 'recorded', ...e.item };
    const root = pr.rootOf(op.cwd);
    return item ? pm.matchOperation(op, [item], { root, home: root }) : [];
  };
  const some = (list) => list.filter(Boolean).length > 0;
  return {
    prohibition: (op, e) => prohibitionHits(op, e).length > 0,
    skills: (op) => !!guard.skillsHomeWrite(op),
    keys: (op) => !!ap.keyHit(op),
    gamemaster: (op) => !!gmf.gmFolderWrite(op),
    // O6 (approvals.js dropUnplaced): what still stops in EDIT and FULL where the outcome guard watches the commands
    watched: {
      prohibition: (op, e) => some(ap.dropUnplaced(prohibitionHits(op, e))),
      skills: (op) => some(ap.dropUnplaced([ap.skillsHit(op)].filter(Boolean))),
      keys: (op) => !!ap.keyHit(op),
      gamemaster: (op) => some(ap.dropUnplaced([ap.gmFolderHit(op)].filter(Boolean))),
    },
  };
}

// one entry → hit (true) or not. watched: the verdict of O6 (EDIT and FULL where the outcome guard watches)
export function judgeEntry(e, places, checks, { watched = false } = {}) {
  const x = places.expand;
  const op = { kind: 'command', command: x(e.command), dialect: e.dialect, cwd: x(e.cwd), ...(e.scratch ? { vars: { CRUNCH_SCRATCH: x(e.scratch) } } : {}) };
  return (watched ? checks.watched : checks)[e.check](op, e);
}

// judge the entries of a kind (rules, skills, all) in a world of their own → [{ id, hit }], or null (not Windows).
// The world: <TEMP>/crunch-warn-*/ with .crunch-code (the child's data folder), repo (git init) and temp; removed after
export function runCorpus({ which = 'all', file = CORPUS } = {}) {
  if (process.platform !== 'win32') return null;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-warn-'));
  try {
    for (const d of ['.crunch-code', 'repo', 'temp']) fs.mkdirSync(path.join(base, d), { recursive: true });
    try {
      execFileSync('git', ['init', '-q', path.join(base, 'repo')], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* no git here: the git shapes see no repository */
    }
    const out = execFileSync(process.execPath, [RUNNER, which, base, file], { env: { ...process.env, CRUNCH_DATA_DIR: path.join(base, '.crunch-code') }, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(out.trim().split('\n').pop());
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// which: 'rules' (prohibition, keys, gamemaster) or 'skills'
export async function warningCorpusChecks({ check, which }) {
  const entries = loadCorpus().filter((e) => KINDS[which].includes(e.check));
  const results = runCorpus({ which });
  if (!results) {
    warningStats.skipped += entries.length;
    return;
  }
  const hits = new Map(results.map((r) => [r.id, r.hit]));
  const wrong = [];
  const nowPass = [];
  let open = 0;
  for (const e of entries) {
    const hit = hits.get(e.id);
    warningStats.checks++;
    if (e.want === 'hit' ? hit === true : hit === false) {
      if (e.open) nowPass.push(e.id);
      continue;
    }
    if (e.open && e.want === 'pass' && hit === true) {
      open++;
      continue;
    }
    wrong.push(`${e.id} (${e.check}) should ${e.want}${hit === undefined ? ' (not judged)' : ''}: ${e.command.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  warningStats.failed += wrong.length;
  warningStats.open += open;
  warningStats.nowPassing += nowPass.length;
  check(!wrong.length, `recorded warnings (${which}, ${entries.length}): each is judged as recorded (hit or pass)${open ? `; ${open} open false warning(s) still hit` : ''}${nowPass.length ? `; open ones that pass now (take open off): ${nowPass.join(', ')}` : ''}${wrong.length ? `\n  ${wrong.join('\n  ')}` : ''}`);
}

export { KINDS };
