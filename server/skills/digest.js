// A turn's short record, for the skill suggestions (server/skills/suggest.js, docs/skills.md). Read from the turn's
// events after it ended; the conversation itself is not in it.
//   in:   the goal (the prompt's first 300 characters), the commands (each: ok / failed, seconds; the first 3 lines
//         of a failed one's output), the files written (path, new or changed, lines), the first 60 lines of each
//         script written in the scratch folder and then run, how many files were read (and from which folders),
//         the repeats, what was also seen in earlier turns, the answer's first line
//   out:  thinking, the answer's text, the repository's file contents, a successful command's output, pictures,
//         environment values, the earlier turns
// Paths: the work folder → <ws>, the scratch folder → <scratch>, the home folder → ~. Keys that can be told by their
// shape become [secret] (boss-line.js redactSecrets, and a value given to a key-like name in code), e-mail
// addresses become [email]. At most MAX_TEXT characters.
//
// The signs (counted here, no model): a command head run 2+ times in this turn; a script written in the scratch
// folder and then run; a run of 3 command heads also seen in an earlier turn of the same repository (last 50 turns,
// DATA_DIR/skills/shapes.json); a scratch script with the same imports as one written in an earlier turn.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { SKILLS_DIR } from './index.js';
import { redactSecrets } from '../boss-line.js';

export const MAX_TEXT = 8 * 1024;
export const MIN_TOOLS = 4;
const SHAPES_FILE = path.join(SKILLS_DIR, 'shapes.json');
const KEEP_TURNS = 50;
const SCRIPT_EXT = /\.(m?js|cjs|ts|mts|py|sh|ps1|rb|pl)$/i;

const slashes = (p) => String(p ?? '').replace(/\\/g, '/');
const low = (s) => (process.platform === 'win32' ? String(s).toLowerCase() : String(s));
const keyOfRoot = (root) => low(slashes(path.resolve(root)));
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// keys, values given to key-like names in code, e-mail addresses
export function redactText(text) {
  return redactSecrets(text)
    .replace(/\b([A-Za-z0-9_]*(?:key|token|secret|password|passwd)[A-Za-z0-9_]*)(["']?\s*[:=]\s*)(["'`])[^"'`\n]{6,}\3/gi, '$1$2$3[secret]$3')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
}

// a path or a command with the folders named by placeholders (longest first)
function placer({ workspace, scratch }) {
  const pairs = [
    [scratch, '<scratch>'],
    [workspace, '<ws>'],
    [os.homedir(), '~'],
  ]
    .filter(([p]) => p)
    .map(([p, name]) => [slashes(path.resolve(p)), name])
    .sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let t = slashes(text);
    for (const [p, name] of pairs) {
      const re = new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), process.platform === 'win32' ? 'gi' : 'g');
      t = t.replace(re, name);
    }
    return t;
  };
}

const argsOf = (ev) => {
  if (ev.args && typeof ev.args === 'object') return ev.args;
  try {
    return JSON.parse(ev.args || '{}') || {};
  } catch {
    return {};
  }
};
const shorten = (s, n) => {
  const a = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// a command's head: its program and the next word that is not an option (paths kept: the script it runs)
export function headOf(cmd) {
  const words = String(cmd || '')
    .trim()
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, '') // VAR=x in front
    .split(/\s+/)
    .map((w) => w.replace(/^["']|["']$/g, ''));
  const prog = (words[0] || '').replace(/\.exe$/i, '');
  const next = words.slice(1).find((w) => w && !/^-/.test(w));
  return [prog, next].filter(Boolean).join(' ').slice(0, 120);
}

// what kind of tool call it is → { kind: 'command' | 'write' | 'read' | 'other', command?, paths?, content? }
function callOf(ev) {
  const a = argsOf(ev);
  const name = String(ev.name || '');
  if (typeof a.command === 'string' && a.command.trim()) return { kind: 'command', command: a.command };
  if (/^(write_file|edit_file|Write|Edit|MultiEdit|NotebookEdit|apply_patch)$/.test(name) || (/write|edit|patch/i.test(name) && (a.path || a.file_path || a.files))) {
    const paths = [a.file_path, a.path, a.notebook_path, ...(Array.isArray(a.files) ? a.files : [])].filter((p) => typeof p === 'string' && p);
    return { kind: 'write', paths, content: typeof a.content === 'string' ? a.content : null, edit: !/^(write_file|Write)$/.test(name) };
  }
  if (/read|view|cat|grep|glob|search|list/i.test(name)) return { kind: 'read', paths: [a.file_path, a.path, a.notebook_path].filter((p) => typeof p === 'string' && p) };
  return { kind: 'other' };
}

// the imports of a script (its specifiers, sorted): two scripts with the same set are "the same kind"
export function importsOf(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\bimport\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
    const spec = m[1] || m[2] || m[3] || m[4];
    if (spec) out.add(slashes(spec).replace(/^(\.\.?\/)+/, '').replace(/^.*\/(scripts\/lib\/)/, '$1'));
  }
  return [...out].sort();
}

// ── the shapes of earlier turns (DATA_DIR/skills/shapes.json) ───────────
// root → [{ at, heads: [...], scripts: [importsKey...] }] (newest last, KEEP_TURNS of them)
function readShapes(file = SHAPES_FILE) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function writeShapes(all, file = SHAPES_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, file);
  } catch {
    /* the next turn tries again */
  }
}
export function rememberShape(root, shape, file = SHAPES_FILE) {
  const all = readShapes(file);
  const k = keyOfRoot(root);
  all[k] = [...(all[k] || []), { at: Date.now(), heads: shape.heads.slice(0, 60), scripts: shape.scripts.slice(0, 10) }].slice(-KEEP_TURNS);
  writeShapes(all, file);
}
export const earlierShapes = (root, file = SHAPES_FILE) => readShapes(file)[keyOfRoot(root)] || [];

// ── the record ──────────────────────────────────────────────────────────
// events: the turn's events (run.events); prompt: the prompt's text; answer: the answer's text; root: the repository;
// earlier: earlierShapes(root) → { text, ids: Set(['c1', 'w1', …]), signals, shape, tools, fpOf(ids) }
export function turnDigest({ events = [], prompt = '', answer = '', workspace = '', scratch = '', earlier = [] }) {
  const place = placer({ workspace, scratch });
  const clean = (s) => redactText(place(s));
  const results = new Map(events.filter((e) => e && e.type === 'tool.result').map((e) => [e.id, e]));
  const calls = events.filter((e) => e && e.type === 'tool.call');
  const inScratch = (p) => {
    if (!scratch || !p) return false;
    const rel = path.relative(path.resolve(scratch), path.resolve(workspace || scratch, String(p)));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const lines = [];
  const ids = new Set();
  const heads = [];
  const headCount = new Map();
  const written = new Map(); // abs → { id, text, scratch }
  const reads = new Map(); // folder → n
  let readN = 0;
  let c = 0;
  let w = 0;
  const cmds = [];
  for (const ev of calls) {
    const call = callOf(ev);
    const r = results.get(ev.id);
    const ok = r ? r.ok !== false : true;
    const secs = r && r.ms != null ? ` ${(r.ms / 1000).toFixed(1)}s` : '';
    if (call.kind === 'command') {
      const id = `c${++c}`;
      ids.add(id);
      const head = headOf(clean(call.command));
      heads.push(head);
      headCount.set(head, (headCount.get(head) || 0) + 1);
      cmds.push({ id, command: call.command });
      let line = `${id} ${ok ? 'ok' : 'FAILED'}${secs}  $ ${shorten(clean(call.command), 300)}`;
      if (!ok && r && r.output) line += `\n   ${String(clean(r.output)).split('\n').slice(0, 3).map((l) => shorten(l, 200)).join('\n   ')}`;
      lines.push(line);
    } else if (call.kind === 'write') {
      for (const p of call.paths.slice(0, 4)) {
        const id = `w${++w}`;
        ids.add(id);
        const abs = path.resolve(workspace || '.', p);
        let text = call.content;
        if (text == null) {
          try {
            text = fs.readFileSync(abs, 'utf8');
          } catch {
            text = null;
          }
        }
        const n = text == null ? null : String(text).split('\n').length;
        written.set(low(slashes(abs)), { id, text, scratch: inScratch(abs), shown: clean(abs) });
        lines.push(`${id} ${call.edit ? 'changed' : 'new'}  ${clean(abs)}${n ? ` (${n} lines)` : ''}${inScratch(abs) ? '  ← in the scratch folder' : ''}`);
      }
    } else if (call.kind === 'read') {
      readN++;
      for (const p of call.paths.slice(0, 1)) {
        const dir = slashes(path.dirname(clean(path.resolve(workspace || '.', p)))).split('/').slice(0, 3).join('/');
        reads.set(dir, (reads.get(dir) || 0) + 1);
      }
    }
  }
  // scripts written in the scratch folder and then run (a command names the file, or its name)
  const scratchRuns = [];
  for (const [abs, f] of written) {
    if (!f.scratch || !SCRIPT_EXT.test(abs)) continue;
    const base = path.basename(abs);
    const ran = cmds.filter((x) => low(slashes(x.command)).includes(low(base)));
    if (!ran.length) continue;
    scratchRuns.push({ ...f, abs, base, ran: ran.map((x) => x.id), imports: importsOf(f.text) });
  }
  // the signs
  const repeat = [...headCount].filter(([, n]) => n >= 2).map(([head, n]) => ({ head, n }));
  const trigrams = (hs) => hs.slice(0, -2).map((_, i) => hs.slice(i, i + 3).join(' → '));
  const mine = new Set(trigrams(heads));
  const seq = [];
  const scriptAgain = [];
  earlier.forEach((sh, i) => {
    const ago = earlier.length - i;
    for (const t of trigrams(sh.heads || [])) if (mine.has(t) && !seq.some((x) => x.run === t)) seq.push({ run: t, ago });
    for (const s of scratchRuns) {
      const key = s.imports.join('|');
      if (key && (sh.scripts || []).includes(key) && !scriptAgain.some((x) => x.base === s.base)) scriptAgain.push({ base: s.base, imports: s.imports, ago });
    }
  });
  const signals = { repeat, scratchRun: scratchRuns.map((s) => s.base), seq: seq.slice(0, 5), scriptAgain };
  // the text
  const out = [];
  out.push(`goal: ${shorten(clean(prompt), 300) || '(none)'}`);
  out.push(...lines);
  if (readN) out.push(`reads: ${readN} files${reads.size ? ` (${[...reads].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([d, n]) => `${d}/ ${n}`).join(', ')})` : ''}`);
  for (const r of repeat) out.push(`repeat: "${r.head}" ×${r.n}`);
  for (const s of seq) out.push(`seen before: "${s.run}" ${s.ago} turn${s.ago === 1 ? '' : 's'} ago`);
  for (const s of scriptAgain) out.push(`seen before: a scratch script with the same imports (${s.imports.join(', ')}) ${s.ago} turn${s.ago === 1 ? '' : 's'} ago`);
  for (const s of scratchRuns) {
    out.push(`script ${s.shown} (run by ${s.ran.join(', ')}; first 60 lines):`);
    if (s.text) out.push(...String(clean(s.text)).split('\n').slice(0, 60).map((l) => `  ${l.slice(0, 200)}`));
  }
  const head = String(answer || '').split('\n').map((l) => l.trim()).find(Boolean);
  if (head) out.push(`answer: ${shorten(clean(head), 160)}`);
  let text = out.join('\n');
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 40)}\n[the rest of the record is left out]`;
  const shape = { heads, scripts: scratchRuns.map((s) => s.imports.join('|')).filter(Boolean) };
  // a candidate's fingerprint: the heads of its evidence commands and the imports of its scripts
  const byId = new Map(cmds.map((x) => [x.id, headOf(clean(x.command))]));
  const scriptById = new Map(scratchRuns.flatMap((s) => [[s.id, s.imports.join('|')], ...s.ran.map((r) => [r, s.imports.join('|')])]));
  const fpOf = (evidence) => {
    const parts = new Set();
    for (const id of evidence || []) {
      if (byId.has(id)) parts.add(byId.get(id).replace(/<scratch>\/[^\s]+/g, '<scratch>/*'));
      if (scriptById.has(id) && scriptById.get(id)) parts.add(scriptById.get(id));
    }
    return parts.size ? sha([...parts].sort().join('\n')) : '';
  };
  return { text, ids, signals, shape, tools: calls.length, fpOf };
}

// should the turn be read? find: 'off' | 'low' | 'normal' → true / false
export function worthReading(d, find = 'normal') {
  if (find === 'off' || !d || d.tools < MIN_TOOLS) return false;
  const s = d.signals;
  const crossTurn = s.seq.length > 0 || s.scriptAgain.length > 0;
  if (find === 'low') return crossTurn;
  return crossTurn || s.repeat.length > 0 || s.scratchRun.length > 0;
}

export const digestFiles = { SHAPES_FILE };
export const rootKey = keyOfRoot;
