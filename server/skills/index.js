// Skills (docs/skills.md): a procedure written in SKILL.md (Claude Code's format) and the scripts it uses, kept in a
// folder of its own. Where they are (the same idea as Claude Code's ~/.claude and <repo>/.claude):
//   repo    <repository root>/.crunch-code/skills/<name>/, and the same folder in every folder from the root down to
//           the work folder (shared with people, kept in git)
//   home    DATA_DIR/skills/<name>/ (~/.crunch-code/skills/<name>/) — this person's own skills, for every repository.
//           Files in DATA_DIR/skills itself (usage.json, candidates.json…) are not skills
//   claude  <repository>/.claude/skills/<name>/ — Claude Code's own place; shown, read only here
//   agents  <repository>/.agents/skills/<name>/ — Codex's own place; shown, read only here
//   cli     ~/.claude/skills, ~/.agents/skills, ~/.codex/skills — each CLI reads its own; shown read only, counted
// One skill per name is handed over (givenSkills): repo, then home, then claude, then agents. The others with the
// same name are marked on their cards ('sameName').
// How each harness gets them (its CAPS.skills, server/harness/*.js):
//   'claude'  Claude Code reads .claude/skills itself and <dir>/.claude/skills of a folder given with --add-dir. A
//             turn gets a folder of its own (DATA_DIR/skill-links/<turn>/.claude/skills/<name>) holding a link to
//             each skill it does not read by itself (links.js); the links are removed when the turn's process ends
//   'roots'   Codex reads .agents/skills itself; the others the same way, as one folder of links given with
//             skills/extraRoots/set
//   'text'    the ACP agents (Gemini CLI, Grok) and any harness that says nothing: a "# Skills" part in the words
//             appended to its prompt, one line per skill with the path of its SKILL.md (skillsText)
//   'tool'    our own loop and the mock: a listing reminder and the use_skill tool (listing, readSkill)
// The old places (DATA_DIR/skills/home/.claude/skills/<name>, and .claude/skills as the repository's own place)
// are moved over by migrateHome / shown as 'claude'. Nothing here calls a model.

import fs from 'node:fs';
import { isPrivateFileName } from '../keyfiles.js';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, gitRoot } from '../settings.js';

export const SKILLS_DIR = path.join(DATA_DIR, 'skills');
export const HOME_SKILLS = SKILLS_DIR; // the person's own skills: DATA_DIR/skills/<name>
export const LINKS_ROOT = path.join(DATA_DIR, 'skill-links'); // the folders of links a turn gets (links.js)
export const REPO_DIR = '.crunch-code'; // <repository>/.crunch-code/skills
export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const LIMITS = { file: 256 * 1024, description: 1024, files: 50, text: 2000 };
const PLACES = ['repo', 'home', 'claude', 'agents', 'cli'];

// ── the old home place (DATA_DIR/skills/home/.claude/skills/<name>) → DATA_DIR/skills/<name> ──
// Moved once per process, the first time skills are listed. A name already in the new place stays where it was.
let homeMoved = false;
export function migrateHome() {
  if (homeMoved) return [];
  homeMoved = true;
  const oldRoot = path.join(SKILLS_DIR, 'home');
  const oldSkills = path.join(oldRoot, '.claude', 'skills');
  const moved = [];
  let names = [];
  try {
    names = fs.readdirSync(oldSkills, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return moved;
  }
  for (const n of names) {
    const from = path.join(oldSkills, n);
    const to = path.join(SKILLS_DIR, n);
    if (fs.existsSync(to)) {
      console.warn(`  ! skill ${n}: ${to} is there already; ${from} stays where it is`);
      continue;
    }
    try {
      fs.renameSync(from, to);
      moved.push(n);
    } catch (e) {
      console.warn(`  ! could not move the skill ${from}: ${String((e && e.message) || e).slice(0, 200)}`);
    }
  }
  // the old folders go when they are empty
  for (const d of [oldSkills, path.join(oldRoot, '.claude'), oldRoot]) {
    try {
      if (!fs.readdirSync(d).length) fs.rmdirSync(d);
    } catch {
      /* not empty, or gone */
    }
  }
  if (moved.length) console.log(`  ✓ moved your own skills ${moved.join(', ')} to ${SKILLS_DIR}`);
  return moved;
}
// tests: look again
export const forgetHomeMoved = () => {
  homeMoved = false;
};

const slashes = (p) => String(p).replace(/\\/g, '/');
const keyPath = (p) => {
  const s = slashes(path.resolve(p));
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// ── SKILL.md: the frontmatter ───────────────────────────────────────────
// A small YAML reader for the header between the --- lines: "key: value" (plain, '…' or "…"), block text (| or >)
// and one level of nested keys (metadata:). Anything else is left out. → { data, body } or { error }
const unquote = (v) => {
  const s = String(v).trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  return s.replace(/\s+#.*$/, '');
};
export function parseFrontmatter(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(\n|$)/.exec(src);
  if (!m) return { error: 'noFrontmatter', body: src };
  const lines = m[1].split('\n');
  const data = {};
  const indentOf = (l) => l.length - l.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line) || indentOf(line) > 0) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, rest] = kv;
    const block = /^([|>])([+-]?)\s*$/.exec(rest);
    if (block) {
      const out = [];
      let j = i + 1;
      for (; j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > 0); j++) out.push(lines[j]);
      const pad = Math.min(...out.filter((l) => l.trim()).map(indentOf), Infinity);
      const body = out.map((l) => (Number.isFinite(pad) ? l.slice(pad) : l.trim()));
      data[key] = (block[1] === '|' ? body.join('\n') : body.join(' ').replace(/\s+/g, ' ')).trim();
      i = j - 1;
      continue;
    }
    if (rest.trim() === '') {
      // nested keys (one level), or an empty value
      const map = {};
      let j = i + 1;
      for (; j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > 0); j++) {
        const sub = /^\s+([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(lines[j]);
        if (sub) map[sub[1]] = unquote(sub[2]);
      }
      data[key] = Object.keys(map).length ? map : '';
      i = j - 1;
      continue;
    }
    data[key] = unquote(rest);
  }
  return { data, body: src.slice(m[0].length) };
}

const ICON = /^\p{Extended_Pictographic}[️‍\p{Extended_Pictographic}]{0,6}$/u;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const truthy = (v) => v === true || /^(true|yes|on)$/i.test(String(v || '').trim());

// the card look from metadata: crunch-icon / crunch-color (other harnesses ignore the field)
export function lookOf(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const icon = String(m['crunch-icon'] || '').trim();
  const color = String(m['crunch-color'] || '').trim();
  return { icon: ICON.test(icon) ? icon : '🃏', color: COLOR.test(color) ? color.toLowerCase() : '#ffe14f' };
}

// ── one skill folder ────────────────────────────────────────────────────
// the files in a skill folder (relative, '/'), up to LIMITS.files, without dot folders and node_modules
function filesOf(dir) {
  const out = [];
  const walk = (d, rel, depth) => {
    if (out.length >= LIMITS.files || depth > 4) return;
    let names = [];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    // SKILL.md first, then by name
    names.sort((a, b) => (a.name === 'SKILL.md' ? -1 : b.name === 'SKILL.md' ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of names) {
      if (out.length >= LIMITS.files) return;
      if (e.name.startsWith('.') || e.name === 'node_modules' || isPrivateFileName(e.name)) continue;
      const abs = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(abs, r, depth + 1);
      else if (e.isFile()) {
        let size = 0;
        try {
          const st = fs.lstatSync(abs);
          if (!st.isFile() || st.nlink !== 1) continue;
          size = st.size;
        } catch {
          continue;
        }
        out.push({ path: r, size });
      }
    }
  };
  walk(dir, '', 0);
  return out;
}

// the mark of a skill's contents (SKILL.md and every file, by path and bytes): it changes when anything in it does
function hashOf(dir, files) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(`${f.path}\0`);
    try {
      if (f.size <= 1024 * 1024) h.update(fs.readFileSync(path.join(dir, f.path)));
      else h.update(String(f.size));
    } catch {
      h.update('?');
    }
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

// place: 'repo' | 'home' | 'agents' | 'cli'; base: the folder that holds the skills folder (the repo folder, the
// home root, the CLI's home); where: for cli, 'claude' | 'agents' | 'codex'
export function readSkill(dir, { place, base = '', where = '' } = {}) {
  const folder = path.basename(dir);
  const file = path.join(dir, 'SKILL.md');
  const key = place === 'home' ? `home:${folder}` : place === 'cli' ? `cli:${where}:${folder}` : `${place}:${keyPath(base)}:${folder}`;
  const skill = { key, name: folder, place, where: where || null, dir, file, description: '', whenToUse: '', look: lookOf(null), userInvocable: true, modelInvocation: true, files: [], hash: '', problems: [] };
  let text = '';
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.nlink !== 1 || !fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe skill path');
    if (st.size > LIMITS.file) skill.problems.push('tooLarge');
    text = fs.readFileSync(file, 'utf8').slice(0, LIMITS.file);
  } catch {
    skill.problems.push('unreadable');
    return skill;
  }
  const fm = parseFrontmatter(text);
  if (fm.error) skill.problems.push(fm.error);
  const d = fm.data || {};
  if (!NAME.test(folder)) skill.problems.push('badName');
  if (d.name && String(d.name) !== folder) skill.problems.push('nameMismatch');
  skill.description = String(d.description || '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.description);
  if (!skill.description) skill.problems.push('noDescription');
  skill.whenToUse = String(d.when_to_use || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  skill.look = lookOf(d.metadata);
  if (d['user-invocable'] !== undefined) skill.userInvocable = truthy(d['user-invocable']);
  if (d['disable-model-invocation'] !== undefined) skill.modelInvocation = !truthy(d['disable-model-invocation']);
  skill.files = filesOf(dir);
  skill.hash = hashOf(dir, skill.files);
  return skill;
}

// every skill folder (one with a SKILL.md) in a skills folder
function readSkillsDir(skillsDir, opts) {
  if (!isDir(skillsDir)) return [];
  let names = [];
  try {
    names = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return names
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && fs.existsSync(path.join(skillsDir, e.name, 'SKILL.md')))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => readSkill(path.join(skillsDir, e.name), opts));
}

// the folders from the repository root down to the work folder (outermost first); outside a repository only the
// work folder
export function chainOf(workspace) {
  const ws = path.resolve(String(workspace || '.'));
  const root = gitRoot(ws);
  if (!root) return { root: ws, dirs: [ws] };
  const dirs = [];
  let d = ws;
  for (let i = 0; i < 32; i++) {
    dirs.unshift(d);
    if (keyPath(d) === keyPath(root)) break;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return { root, dirs };
}

// the CLIs' own folders (their own users' skills); CRUNCH_CLI_SKILLS=off leaves them out (the tests)
export function cliDirs(env = process.env) {
  if (String(env.CRUNCH_CLI_SKILLS || '').toLowerCase() === 'off') return [];
  const home = os.homedir();
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  return [
    { where: 'claude', base: home, dir: path.join(home, '.claude', 'skills') },
    { where: 'agents', base: home, dir: path.join(home, '.agents', 'skills') },
    { where: 'codex', base: codexHome, dir: path.join(codexHome, 'skills') },
  ];
}

// ── the skills a work folder sees ───────────────────────────────────────
// → { root, skills: [skill], same: { name: [keys] } }
// Order: repo (outermost first), home, claude, agents, cli. A name in more than one of repo / home / claude / agents
// is marked on each (problems 'sameName'); the first one is the one handed over (givenSkills).
export function listSkills(workspace, { cli = true } = {}) {
  migrateHome();
  const { root, dirs } = chainOf(workspace);
  const skills = [];
  for (const d of dirs) skills.push(...readSkillsDir(path.join(d, REPO_DIR, 'skills'), { place: 'repo', base: d }));
  skills.push(...readSkillsDir(HOME_SKILLS, { place: 'home', base: SKILLS_DIR }));
  for (const d of dirs) skills.push(...readSkillsDir(path.join(d, '.claude', 'skills'), { place: 'claude', base: d }));
  for (const d of dirs) skills.push(...readSkillsDir(path.join(d, '.agents', 'skills'), { place: 'agents', base: d }));
  if (cli) for (const c of cliDirs()) skills.push(...readSkillsDir(c.dir, { place: 'cli', base: c.base, where: c.where }));
  const same = {};
  for (const s of skills) {
    if (s.place === 'cli') continue;
    (same[s.name] = same[s.name] || []).push(s.key);
  }
  for (const s of skills) if (same[s.name] && same[s.name].length > 1 && same[s.name].includes(s.key)) s.problems.push('sameName');
  for (const n of Object.keys(same)) if (same[n].length < 2) delete same[n];
  return { root, skills, same };
}

// one skill per name, the first in the list's order (repo, home, claude, agents); a CLI's own folders are each
// CLI's business; a skill the AI may not start itself (disable-model-invocation) or that can't be read is left out
export function givenSkills(list) {
  const seen = new Set();
  const out = [];
  for (const s of list.skills) {
    if (s.place === 'cli' || !s.modelInvocation || seen.has(s.name)) continue;
    if (s.problems.includes('unreadable') || s.problems.includes('noFrontmatter')) continue;
    seen.add(s.name);
    out.push(s);
  }
  return out;
}

// ── handing them over ───────────────────────────────────────────────────
// the skills a harness needs links to: the given ones it does not read by itself. native: the place it reads
// ('claude' for Claude Code, 'agents' for Codex); a name it already reads there is not linked again (it would see
// two)
export function linkedFor(workspace, native) {
  const list = listSkills(workspace, { cli: false });
  const own = new Set(list.skills.filter((s) => s.place === native).map((s) => s.name));
  return givenSkills(list).filter((s) => s.place !== native && !own.has(s.name));
}

// 'text': the part appended to the harness's prompt, or '' when there is no skill. At most LIMITS.text characters:
// the most used come first in the budget (usesOf(key) → number): each with its description if it fits, else its
// name and path only, else left out (a last line says how many were left out). The lines keep the list's order.
export function skillsText(workspace, { usesOf = () => 0 } = {}) {
  const list = givenSkills(listSkills(workspace, { cli: false }));
  if (!list.length) return '';
  const head = [
    '# Skills (Crunch Code)',
    'A skill is a saved procedure, often with scripts, in its own folder. When a task matches a skill below, read its SKILL.md first with your file reading tool, then follow it. Its scripts are in the same folder. Do not guess what a skill says: read it.',
  ].join('\n');
  const full = (s) => `- ${s.name}: ${s.description.slice(0, 300)} — ${s.file}`;
  const bare = (s) => `- ${s.name} — ${s.file}`;
  const byUse = list.map((s, i) => ({ s, i })).sort((a, b) => usesOf(b.s.key) - usesOf(a.s.key) || a.i - b.i);
  let left = LIMITS.text - head.length - 100; // 100: room for the "left out" line
  const lineOf = new Map();
  for (const { s } of byUse) {
    for (const line of [full(s), bare(s)]) {
      if (line.length + 1 <= left) {
        lineOf.set(s.key, line);
        left -= line.length + 1;
        break;
      }
    }
  }
  const lines = list.filter((s) => lineOf.has(s.key)).map((s) => lineOf.get(s.key));
  const out = list.length - lines.length;
  if (out) lines.push(`- (${out} more skill${out === 1 ? '' : 's'} not listed here: their folders are next to the ones above)`);
  return [head, ...lines].join('\n');
}

// 'tool': the listing reminder for our own loop (sent like the equipment listing, only when it changed)
// → { key, text } or null
export function listing(workspace) {
  const list = givenSkills(listSkills(workspace, { cli: false }));
  if (!list.length) return null;
  const text = [
    'Skills you can use (saved procedures with scripts). When a task matches one, call use_skill with its name first, read what it returns, then follow it. Its scripts run with run_command (the user approves them as usual).',
    ...list.map((s) => `- ${s.name}: ${s.description.slice(0, 300)}`),
  ].join('\n');
  return { key: crypto.createHash('sha1').update(text).digest('hex').slice(0, 16), text };
}

export const SKILL_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'use_skill',
      description: 'Open a skill from the skills list: returns its SKILL.md (the procedure), the files in its folder and the folder path. Give file to read another file of the skill (a script or a reference).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The skill name from the skills list.' },
          file: { type: 'string', description: 'Optional: a file of the skill, relative to its folder, e.g. "scripts/shot.mjs".' },
        },
        required: ['name'],
      },
    },
  },
];

// use_skill → { ok, summary, output, skill? }
export function useSkill(workspace, args) {
  const a = args && typeof args === 'object' ? args : {};
  const name = String(a.name || '').trim();
  const list = givenSkills(listSkills(workspace, { cli: false }));
  const s = list.find((x) => x.name === name);
  if (!s) return { ok: false, summary: 'unknown skill', output: `Unknown skill "${name}". The skills are: ${list.map((x) => x.name).join(', ') || '(none)'}.` };
  const want = a.file ? slashes(String(a.file)).replace(/^\.?\//, '') : 'SKILL.md';
  const f = want === 'SKILL.md' ? { path: 'SKILL.md' } : s.files.find((x) => x.path === want);
  if (!f) return { ok: false, summary: 'no such file', output: `The skill ${s.name} has no file "${want}". Its files: ${s.files.map((x) => x.path).join(', ')}.`, skill: s };
  let text = '';
  try {
    text = fs.readFileSync(path.join(s.dir, f.path), 'utf8').slice(0, LIMITS.file);
  } catch (err) {
    return { ok: false, summary: 'unreadable', output: String((err && err.message) || err), skill: s };
  }
  const head = want === 'SKILL.md' ? [`Skill ${s.name} — folder: ${s.dir}`, `Files: ${s.files.map((x) => x.path).join(', ')}`, ''] : [`${s.name}/${want}`, ''];
  return { ok: true, summary: `${s.name}${want === 'SKILL.md' ? '' : ` · ${want}`}`, output: [...head, text].join('\n'), skill: s };
}

// ── what the screen shows ───────────────────────────────────────────────
// a skill for the GUILD (no file contents; the card's numbers come from usage.js)
export function publicSkill(s, root) {
  const rel = s.place === 'repo' || s.place === 'claude' || s.place === 'agents' ? slashes(path.relative(root, s.dir)) : slashes(s.dir).replace(slashes(os.homedir()), '~');
  return { key: s.key, name: s.name, place: s.place, where: s.where, rel, description: s.description, whenToUse: s.whenToUse, look: s.look, userInvocable: s.userInvocable, modelInvocation: s.modelInvocation, files: s.files, hash: s.hash, problems: s.problems, editable: s.place === 'repo' || s.place === 'home' };
}

export const placeOrder = (p) => PLACES.indexOf(p);
