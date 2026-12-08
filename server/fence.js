// A skill session's fence for commands (approvals.js fenceRefusal; server/skills/smith.js): may this command write
// outside the session's folders? A skill session starts in FULL, so its commands go ahead without a BOSS: the fence
// is what keeps the repository untouched before "install it?".
// Uses the shared write-command whitelist in server/write-cmds.js.
// → null (nothing outside) | { paths: [absolute…], why: 'redirect' | 'writes' | 'git' | 'packages' | 'code' | 'unknown' }
import path from 'node:path';
import { parseCommand, placeWord, codeWrites } from './prohibit-match.js';
import { unitWriteTargets } from './write-cmds.js';

const NUL = '\u0000';
// a path written as a string in code: a quoted word with a / or \ in it, or a file name with an extension
const STRINGS = /(['"`])((?:(?!\1)[^\n\\]|\\.){1,400})\1/g;
const PATHISH = /[\\/]|^\.{0,2}[\w.-]*\.[A-Za-z0-9]{1,8}$/;

const inside = (dirs, p) => dirs.some((d) => {
  const rel = path.relative(path.resolve(d), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
});

export function fenceWrites(command, dialect = 'both', cwd = null, dirs = [], preParsed = null) {
  if (!dirs || !dirs.length) return null;
  const parsed = preParsed || parseCommand(String(command || ''), dialect, cwd);
  const out = [];
  let why = null;
  let unknown = false;
  const note = (w) => {
    if (!why || why === 'unknown') why = w;
  };
  // a written word (or a folder) → outside the fence? (not placeable: unknown)
  const target = (text, from, kind) => {
    if (text == null) return;
    const t = String(text);
    const abs = t.includes(NUL) ? null : placeWord(t, from);
    if (!abs) {
      unknown = true;
      return;
    }
    if (!inside(dirs, abs)) {
      out.push(abs);
      note(kind);
    }
  };
  for (const u of parsed.units) {
    if (u.assign) continue;
    const res = unitWriteTargets(u, { includeGit: true, includePackages: true, placeWord });
    if (res.fed) unknown = true;
    for (const t of res.targets) target(t.word.text, t.from !== undefined ? t.from : u.cwd, t.kind);
  }
  // code given as text that writes: where, by the paths written in it as strings
  for (const o of parsed.opaque || []) {
    if (!o.code || !codeWrites(o.text)) continue;
    const from = o.cwd || (cwd ? path.resolve(cwd) : null);
    const found = [];
    for (const m of String(o.text).matchAll(STRINGS)) if (PATHISH.test(m[2])) found.push(m[2]);
    if (!found.length) {
      unknown = true;
      continue;
    }
    for (const p of found) target(p, from, 'code');
  }
  if (!out.length && !unknown) return null;
  return { paths: [...new Set(out)], why: out.length ? why : 'unknown' };
}
