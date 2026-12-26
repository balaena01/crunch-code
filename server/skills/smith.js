// The skill smith (docs/skills.md, part C): a small session that makes one skill from a candidate ("スキル作成" on
// the candidate's card), or changes one from GUILD → SKILLS ("AI に直してもらう"), and then asks the user
// "install it?".
//   - the session: kind 'skill', parent (the session it was started from), skill { mode: make | fix, name, title,
//     candidateId?, key? (fix), place, request?, state: working | review | installed | cancelled, retried,
//     review?, tests? }. Same work folder and model as the parent (effort medium when the model has it),
//     permission FULL (the one kind of session that starts in it: the fence below and the prohibitions still stop it,
//     and the user decides on "install it?"), no RAID, no prohibition suggestions, no skill candidates (sessions.js)
//   - the draft: <scratch>/draft/<name>/ (SKILL.md and its files) and <scratch>/draft/tests.json. The session may
//     write files only in its scratch folder (approvals.js setFenceOf): a file write anywhere else is refused whatever
//     the mode, and so is a command that writes outside it (server/fence.js: a redirection, cp / mv / rm / mkdir …,
//     git or npm that change the work folder, code given as text that writes); the AI is told where to write. Other
//     commands go as the mode says. Nothing is written in the repository before "install"
//   - after each turn the server checks the draft (no model): SKILL.md's header (name = folder, description), the
//     scripts' syntax (node --check), text that looks like a secret, the size, the files SKILL.md names, the draft's
//     own path left in SKILL.md, tests.json. Problems after a finished turn: one more turn by itself, once. Then
//     the review opens: the session waits for the user (meta: state blocked, pending kind 'skill')
//   - install: the draft is copied to <repository>/.crunch-code/skills/<name> or DATA_DIR/skills/<name>. A skill of
//     the same name there is replaced only with replace; a repository path that matches a prohibition only with
//     confirm. The candidate becomes made; a change of a skill counts +1 (usage.js plus). Every page hears
//     skill.installed (the ARENA's NEW CARD, removed: true), then the session is deleted with its scratch folder.
//     A failed install (a problem, a skill there, a turn running, a copy error) deletes nothing
//   - ask: the user's words as the session's next turn. test: tests.json's commands, run from the work folder
//     only when the user presses the button (a command that matches a prohibition or names the data folder is
//     not run). cancel: the draft goes, the candidate is declined or back to new, the session is archived
//   - at start (sweep): installed skill sessions still there are removed; cancelled ones after KEEP_DAYS
// Server actions on the user's press: no prohibition warning screen (a hit on install is shown and confirmed on
// the review itself), no model call here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { listSkills, readSkill, parseFrontmatter, SKILLS_DIR, REPO_DIR, NAME, LIMITS as SKILL_LIMITS } from './index.js';
import { usage } from './usage.js';
import { publicCandidate } from './suggest.js';
import { redactText } from './digest.js';
import { scratchDirOf, executeTool, touchesDataDir } from '../tools.js';
import { checkOperation } from '../prohibitions.js';
import { msg } from '../i18n.js';
import { SKILL_ICONS, iconOf } from '../../web/js/icons.js';

export const LIMITS = { bytes: 200 * 1024, files: 30, tests: 5, command: 500, expect: 200, output: 4000, request: 2000, testMs: 120000 };
export const KEEP_DAYS = 7;
const STATES = ['working', 'review', 'installed', 'cancelled'];
const TEXT_EXT = /\.(md|mjs|cjs|js|ts|json|txt|sh|ps1|py|ya?ml|toml|html|css)$/i;
const SCRIPT_EXT = /\.(mjs|cjs|js)$/i;

const keyed = (status, key, vars = {}) => Object.assign(new Error(key), { status, key, vars });
const slashes = (p) => String(p).replace(/\\/g, '/');
const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const tail = (s, n) => (s.length > n ? `…${s.slice(-n)}` : s);

// ── the draft ───────────────────────────────────────────────────────────
export function draftOf(sessionId, name) {
  const root = path.join(scratchDirOf(sessionId), 'draft');
  return { root, dir: path.join(root, name), tests: path.join(root, 'tests.json') };
}

// tests.json → { tests: [{ command, expect }], error? } (missing: no tests, no error)
export function readTests(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { tests: [], missing: true };
  }
  let v;
  try {
    v = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { tests: [], error: 'json' };
  }
  if (!Array.isArray(v)) return { tests: [], error: 'shape' };
  const tests = [];
  for (const t of v.slice(0, LIMITS.tests)) {
    const command = t && typeof t.command === 'string' ? t.command.trim() : '';
    if (!command || command.length > LIMITS.command || /[\r\n]/.test(command)) return { tests: [], error: 'shape' };
    tests.push({ command, expect: t && typeof t.expect === 'string' ? t.expect.slice(0, LIMITS.expect) : '' });
  }
  return { tests, ...(v.length > LIMITS.tests ? { more: v.length - LIMITS.tests } : {}) };
}

function nodeCheck(file) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--check', file], { timeout: 15000, windowsHide: true }, (err, _out, errOut) => {
      if (!err) return resolve(null);
      const first = String(errOut || err.message || '')
        .split(/\r?\n/)
        .find((l) => /Error|error/.test(l));
      resolve(short(first || 'syntax error', 200));
    });
  });
}

// The draft checked (no model) → { skill (readSkill), text (SKILL.md), checks: [{ id, ok, items? }], problems:
// [{ key, vars }], tests, testsError?, notes: [key] }. problems decide whether it may be installed
export async function checkDraft(draft, name, { scratch = '' } = {}) {
  const problems = [];
  const add = (key, vars = {}) => problems.push({ key, vars });
  const has = fs.existsSync(path.join(draft.dir, 'SKILL.md'));
  const skill = has ? readSkill(draft.dir, { place: 'draft' }) : null;
  let text = '';
  if (has) {
    try {
      text = fs.readFileSync(path.join(draft.dir, 'SKILL.md'), 'utf8').slice(0, SKILL_LIMITS.file);
    } catch {
      text = '';
    }
  }
  // the header
  const header = [];
  if (!has) header.push({ key: 'skills.smith.problem.noSkill', vars: { name } });
  else {
    for (const p of skill.problems) {
      if (p === 'nameMismatch') header.push({ key: 'skills.smith.problem.nameMismatch', vars: { name, got: String(parseFrontmatter(text).data.name || '') } });
      else if (['noFrontmatter', 'noDescription', 'tooLarge', 'unreadable', 'badName'].includes(p)) header.push({ key: `skills.smith.problem.${p}`, vars: { name } });
    }
  }
  problems.push(...header);
  const files = skill ? skill.files : [];
  // the size
  const bytes = files.reduce((n, f) => n + (f.size || 0), 0);
  const size = [];
  if (files.length > LIMITS.files) size.push({ key: 'skills.smith.problem.files', vars: { n: files.length, max: LIMITS.files } });
  if (bytes > LIMITS.bytes) size.push({ key: 'skills.smith.problem.bytes', vars: { kb: Math.ceil(bytes / 1024), max: LIMITS.bytes / 1024 } });
  problems.push(...size);
  // the scripts' syntax, the secrets, the draft's own path
  const syntax = [];
  const secrets = [];
  const own = [];
  const scratchSlash = scratch ? slashes(scratch).toLowerCase() : '';
  for (const f of files) {
    const abs = path.join(draft.dir, f.path);
    if (SCRIPT_EXT.test(f.path) && f.size <= SKILL_LIMITS.file) {
      const err = await nodeCheck(abs);
      if (err) syntax.push({ key: 'skills.smith.problem.syntax', vars: { file: f.path, error: err } });
    }
    if (TEXT_EXT.test(f.path) && f.size <= SKILL_LIMITS.file) {
      let body = '';
      try {
        body = fs.readFileSync(abs, 'utf8');
      } catch {
        body = '';
      }
      if (redactText(body) !== body) secrets.push({ key: 'skills.smith.problem.secret', vars: { file: f.path } });
      if (scratchSlash && slashes(body).toLowerCase().includes(scratchSlash)) own.push({ key: 'skills.smith.problem.draftPath', vars: { file: f.path } });
    }
  }
  problems.push(...syntax, ...secrets, ...own);
  // the files SKILL.md names (scripts/…, references/…, assets/…) are in the draft
  const named = [...new Set([...text.matchAll(/(?:^|[\s(`'"/])((?:scripts|references|assets)\/[\w.\-/]+\.[A-Za-z0-9]+)/g)].map((m) => m[1]))];
  const have = new Set(files.map((f) => f.path));
  const missing = named.filter((p) => !have.has(p)).map((p) => ({ key: 'skills.smith.problem.missingFile', vars: { file: p } }));
  problems.push(...missing);
  // tests.json
  const t = readTests(draft.tests);
  const testsBad = t.error ? [{ key: 'skills.smith.problem.tests', vars: {} }] : [];
  problems.push(...testsBad);
  const notes = [];
  if (t.missing || (!t.error && !t.tests.length)) notes.push('skills.smith.note.noTests');
  if (t.more) notes.push('skills.smith.note.moreTests');
  // an icon the screen has no drawing for is shown as the plain card (web/js/icons.js skillGlyph): told, not a problem
  const icon = skill ? String(((parseFrontmatter(text).data || {}).metadata || {})['crunch-icon'] || '').trim() : '';
  if (icon && !iconOf(icon)) notes.push('skills.smith.note.icon');
  const checks = [
    { id: 'header', ok: !header.length, items: header },
    { id: 'syntax', ok: !syntax.length, items: syntax, n: files.filter((f) => SCRIPT_EXT.test(f.path)).length },
    { id: 'secrets', ok: !secrets.length, items: secrets },
    { id: 'size', ok: !size.length, items: size, files: files.length, kb: Math.ceil(bytes / 1024) },
    { id: 'paths', ok: !missing.length && !own.length, items: [...missing, ...own] },
    { id: 'tests', ok: !testsBad.length, items: testsBad, n: t.tests.length },
  ];
  return { skill, text, files, checks, problems, tests: t.tests, notes };
}

// ── what the session is told ────────────────────────────────────────────
function skillRules(name) {
  return [
    '## What a skill looks like',
    `- SKILL.md starts with a YAML header between --- lines: name: ${name} (the folder name), description: one or two sentences, what it does and when to use it (up to 1024 characters). Optional: metadata: with crunch-icon: "<one emoji>" for its card.`,
    `- crunch-icon: pick one emoji from this list only (the card draws each as its own pixel icon; any other emoji is shown as a plain card): ${SKILL_ICONS.map(([e, what]) => `${e} ${what}`).join(' · ')}.`,
    '- Then the procedure: short numbered steps, the exact commands, what to check, what not to do.',
    '- Scripts go in scripts/ and run with node (.mjs is best). Write a script only when the steps repeat code. Keep it small and give it --help.',
    '- In SKILL.md, name the skill\'s own files relative to its folder (scripts/x.mjs), and the repository\'s files relative to the repository. Never write the draft folder\'s path in the skill: the skill is moved when it is installed.',
    '- No secrets, keys, tokens, e-mail addresses or personal paths.',
    '- Follow the repository\'s own rules (AGENTS.md, CLAUDE.md) and its prohibitions.',
  ];
}
function endRules(draft) {
  return [
    '## Try it, then stop',
    `- Run each script at least once (--help, or a dry run that changes nothing). Then write ${draft.tests}: a JSON array of up to 5 objects { "command": "<a command run from the work folder>", "expect": "<text its output must contain>" }. Use the draft's absolute paths in these commands.`,
    '- When the draft and tests.json are written and tried, stop. Say in two or three sentences what the skill does. The user then looks at the draft and decides whether to install it.',
  ];
}

export function firstPrompt({ mode, name, cand = null, skill = null, request = '', draft, workspace, skills = [] }) {
  const lines = [];
  if (mode === 'fix') {
    lines.push(`# Change a skill (Crunch Code)`, '', `This small session changes the skill "${name}". A copy of it is in the draft folder; change the copy there.`, '');
    if (skill) lines.push(`- It is now: ${skill.description || '(no description)'}`);
    if (request) lines.push('', '## What the user asks for', request.slice(0, LIMITS.request));
    if (cand) lines.push('', '## From a skill candidate', `- ${cand.title}: ${cand.why || ''}`, ...(cand.steps || []).map((s, i) => `  ${i + 1}. ${s}`));
  } else {
    lines.push(`# Make a skill (Crunch Code)`, '', 'This small session makes one skill from a candidate. A skill is a folder with a SKILL.md (a short procedure with a header) and, when useful, scripts. Agents read the SKILL.md and follow it.', '');
    lines.push('## The candidate', `- name: ${name}`, `- title: ${cand ? cand.title : name}`);
    if (cand && cand.why) lines.push(`- why: ${cand.why}`);
    if (cand && (cand.steps || []).length) lines.push('- steps:', ...cand.steps.map((s, i) => `  ${i + 1}. ${s}`));
    if (cand && cand.script) lines.push(`- a script it may need: ${cand.script}`);
    if (cand && cand.seen > 1) lines.push(`- seen in ${cand.seen} turns`);
    if (cand && (cand.evidence || []).length) lines.push('- what the turn did (commands and files, secrets replaced):', '```', ...cand.evidence.slice(0, 30), '```');
  }
  lines.push(
    '',
    '## Where to write',
    `- Draft folder: ${draft.dir} — write SKILL.md and the skill's files here.`,
    `- Tests file: ${draft.tests}`,
    `- Work folder: ${workspace} — read it and run things in it, but do not change it.`,
    'Writes outside your scratch folder (the draft is in it) are refused: file writes, and commands that write elsewhere (> or >> into a file, cp, mv, rm, mkdir, git or npm commands that change the work folder, node -e or python -c code that writes). Write the draft with your file tools. Nothing goes into the repository until the user installs the skill.',
    'This session starts in full access: commands that only read, and running the draft\'s scripts, go ahead without asking (the user may change the mode).',
  );
  const others = skills.filter((s) => s.name !== name).slice(0, 40);
  if (others.length) {
    lines.push('', '## The skills there are now', ...others.map((s) => `- ${s.name}: ${short(s.description, 160)} (${s.place})`));
    if (mode !== 'fix') lines.push('If one of them already does this job, say so, and stop without writing a new skill.');
  }
  lines.push('', ...skillRules(name), '', ...endRules(draft));
  return lines.join('\n');
}

// the problems in the words the AI reads (the screens have their own: web/js/locales/skills.js smith.problem.*)
const PROBLEM_EN = {
  'skills.smith.problem.noSkill': 'There is no SKILL.md in the draft folder.',
  'skills.smith.problem.nameMismatch': 'The name in SKILL.md\'s header is "{got}"; it must be the folder name, "{name}".',
  'skills.smith.problem.noFrontmatter': 'SKILL.md has no header between --- lines with name and description.',
  'skills.smith.problem.noDescription': 'SKILL.md\'s header has no description.',
  'skills.smith.problem.tooLarge': 'SKILL.md is larger than 256 KB.',
  'skills.smith.problem.unreadable': 'SKILL.md cannot be read.',
  'skills.smith.problem.badName': 'The folder name "{name}" is not a skill name (lowercase letters, digits and -, up to 40).',
  'skills.smith.problem.files': 'The skill has {n} files; at most {max}.',
  'skills.smith.problem.bytes': 'The skill is {kb} KB; at most {max} KB.',
  'skills.smith.problem.syntax': '{file} does not pass node --check: {error}',
  'skills.smith.problem.secret': '{file} has text that looks like a secret (a key, a token, a password) or an e-mail address.',
  'skills.smith.problem.draftPath': '{file} names the draft folder; name the skill\'s files relative to its folder (it moves when installed).',
  'skills.smith.problem.missingFile': 'SKILL.md names {file}, which is not in the draft.',
  'skills.smith.problem.tests': 'tests.json is not a JSON array of { "command", "expect" } (one line each, up to 5).',
};
export const problemText = (p) => String(PROBLEM_EN[p.key] || p.key).replace(/\{(\w+)\}/g, (_, k) => String((p.vars || {})[k] ?? ''));

export function retryPrompt(check, draft) {
  const items = check.problems.map((p) => `- ${problemText(p)}`);
  return ['Crunch Code checked the draft (no model) and found these problems:', ...items, '', `Fix them in ${draft.dir} (and ${draft.tests}), try again, then stop.`].join('\n');
}

export function askPrompt(text, draft) {
  return `${String(text).slice(0, LIMITS.request)}\n\n(Change the draft in ${draft.dir} and ${draft.tests} for this, try it again, then stop.)`;
}

function sameDirectory(dir, staged) {
  const current = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
  return staged.ino !== 0n && current?.isDirectory() && staged.ino === current.ino && staged.dev === current.dev;
}

// A filesystem error message can include both paths. Only report known codes.
const INSTALL_CODES = new Set(['NOT_SKILL', 'ORIGINAL_CHANGED', 'STAGE_CHANGED', 'DEST_CHANGED', 'INVALID_SKILL', 'HASH_MISMATCH', 'RESTORE_CHANGED']);
const installError = (code) => Object.assign(new Error(code), { code });
// Windows error numbers for "the file exists" (ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS).
const WIN_EXISTS = new Set([80, 183]);
function fileCode(err) {
  if (err?.code === 'ERR_FS_CP_EEXIST') return 'EEXIST';
  // Node 22's native cpSync on Windows throws a conflict with no code, only syscall 'cp' and the Windows error number
  if (process.platform === 'win32' && !err?.code && err?.syscall === 'cp' && WIN_EXISTS.has(Math.abs(err.errno))) return 'EEXIST';
  return typeof err?.code === 'string' && (Object.hasOwn(os.constants.errno, err.code) || INSTALL_CODES.has(err.code)) ? err.code : 'UNKNOWN';
}

// A directory can keep its identity while someone edits a file inside it.
// Keep anything we cannot fully account for, including links and ignored files.
function cleanupEntries(dir) {
  const entries = new Map();
  const visit = (at) => {
    for (const name of fs.readdirSync(at)) {
      if (name.startsWith('.') || name === 'node_modules' || entries.size >= SKILL_LIMITS.files) return false;
      const file = path.join(at, name);
      const st = fs.lstatSync(file, { bigint: true });
      if (!st.ino || (!st.isDirectory() && !st.isFile())) return false;
      entries.set(path.relative(dir, file), st);
      if (st.isDirectory() && !visit(file)) return false;
    }
    return true;
  };
  try {
    return visit(dir) ? entries : null;
  } catch {
    return null;
  }
}

function unchanged(before, now) {
  return now && before.dev === now.dev && before.ino === now.ino && before.size === now.size &&
    before.mtimeNs === now.mtimeNs && before.ctimeNs === now.ctimeNs && before.isFile() === now.isFile();
}

function cleanupCopy(dir, identity, entries, removeFile, checked = null) {
  try {
    if (!entries || !sameDirectory(dir, identity)) return 'UNVERIFIED';
    const now = cleanupEntries(dir);
    if (!now || now.size !== entries.size) return 'UNVERIFIED';
    for (const [rel, st] of entries) if (!unchanged(st, now.get(rel))) return 'UNVERIFIED';
    // A file added during the copy is already in its first snapshot. Only
    // clean up a failed publication if the whole tree matches the draft.
    if (checked) {
      const expected = new Set();
      for (const file of checked.files) {
        const parts = file.path.split('/');
        while (parts.length) {
          expected.add(parts.join(path.sep));
          parts.pop();
        }
      }
      if (expected.size !== entries.size || [...entries.keys()].some((rel) => !expected.has(rel))) return 'UNVERIFIED';
      if (readSkill(dir, { place: 'draft' }).hash !== checked.hash) return 'UNVERIFIED';
    }
    // Work from the leaves up. A file added after the scan must survive.
    for (const [rel, st] of [...entries].reverse()) {
      if (!sameDirectory(dir, identity)) return 'UNVERIFIED';
      for (let p = path.dirname(rel); p !== '.'; p = path.dirname(p)) {
        if (!sameDirectory(path.join(dir, p), entries.get(p))) return 'UNVERIFIED';
      }
      const file = path.join(dir, rel);
      if (st.isDirectory()) {
        if (!sameDirectory(file, st)) return 'UNVERIFIED';
        fs.rmdirSync(file);
      } else {
        if (!unchanged(st, fs.lstatSync(file, { bigint: true }))) return 'UNVERIFIED';
        removeFile(file);
      }
    }
    if (!sameDirectory(dir, identity)) return 'UNVERIFIED';
    fs.rmdirSync(dir);
    return null;
  } catch (err) {
    return fileCode(err);
  }
}

// A Windows directory rename can give EPERM for a few ms after a file
// was written. Do not yield while the old skill is out of place.
function moveSkillDir(from, to, rename) {
  // A rename can otherwise replace an existing empty directory on POSIX.
  if (fs.lstatSync(to, { throwIfNoEntry: false })) throw installError('EEXIST');
  const source = process.platform === 'win32' && fs.lstatSync(from, { bigint: true });
  try {
    rename(from, to);
  } catch (err) {
    if (!source || !source.isDirectory() || err.code !== 'EPERM' || fs.existsSync(to)) throw err;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    if (!sameDirectory(from, source) || fs.lstatSync(to, { throwIfNoEntry: false })) throw err;
    rename(from, to);
  }
}

function copySkill(from, target, copy, restoring = false) {
  fs.mkdirSync(target.dir);
  target.created = true;
  target.identity = fs.lstatSync(target.dir, { bigint: true });
  copy(from, target.dir, { recursive: true, force: false, errorOnExist: true, ...(restoring && { verbatimSymlinks: true, preserveTimestamps: true }) });
  target.complete = true;
}

// A failed cpSync has no inventory of what it created. Only remove our
// empty directory. An incomplete copy may already contain another writer's files.
function copyLeftover(target) {
  if (!target.created) return '';
  const label = `, ${target.id}`;
  try {
    if (!fs.lstatSync(target.dir, { throwIfNoEntry: false })) return '';
    if (target.complete || !target.identity || !sameDirectory(target.dir, target.identity)) return `${label} unverified`;
    fs.rmdirSync(target.dir);
    return '';
  } catch (err) {
    if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') return `${label} partial`;
    return `${label} unverified: ${fileCode(err)}`;
  }
}

// An open file on Windows can block renaming the backup but allow reading it.
// In that case publish a complete copy and keep the original backup.
function restoreSkill(old, dir, rename, restore, copy) {
  try {
    if (!sameDirectory(old.dir, old.identity)) return { detail: `, backup unverified ${old.id}` };
    rename(old.dir, dir);
    return { restored: true, detail: '' };
  } catch (err) {
    const reason = `, restore: ${fileCode(err)}`;
    if (process.platform !== 'win32' || err.code !== 'EPERM' || fs.existsSync(dir)) return { detail: reason };
    try {
      if (!sameDirectory(old.dir, old.identity)) return { detail: `${reason}, backup unverified ${old.id}` };
      copySkill(old.dir, restore, copy, true);
      if (!sameDirectory(restore.dir, restore.identity)) throw installError('RESTORE_CHANGED');
      rename(restore.dir, dir);
      return { restored: true, detail: `${reason}, restored copy` };
    } catch (e) {
      return { detail: `${reason}, restore copy: ${fileCode(e)}${copyLeftover(restore)}` };
    }
  }
}

// Keep the swap synchronous. Only discard the previous directory after the
// published skill can be read and matches the draft that passed the checks.
export function installSkillFiles(checked, dir, where, renameSync = fs.renameSync, removeFile = fs.unlinkSync, copy = fs.cpSync) {
  const rename = (from, to) => moveSkillDir(from, to, renameSync);
  const parent = path.dirname(dir);
  // The suffix identifies the retained artifact without exposing a name or path.
  const tag = crypto.randomBytes(4).toString('hex');
  const slot = (role) => {
    const id = `${role}-${tag}`;
    return { id, dir: path.join(parent, `.${checked.name}.${id}`) };
  };
  const fresh = slot('new'), old = slot('old'), restore = slot('restore');
  let originalEntries, freshEntries, verification;
  let phase = 'copy';
  let installed;
  try {
    fs.mkdirSync(parent, { recursive: true });
    const original = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    if (original) {
      phase = 'backup';
      if (!original.isDirectory() || !fs.lstatSync(path.join(dir, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) throw installError('NOT_SKILL');
      originalEntries = cleanupEntries(dir);
    }
    phase = 'copy';
    copySkill(checked.dir, fresh, copy);
    if (!sameDirectory(fresh.dir, fresh.identity)) throw installError('STAGE_CHANGED');
    freshEntries = cleanupEntries(fresh.dir);
    if (original) {
      phase = 'backup';
      if (!sameDirectory(dir, original)) throw installError('ORIGINAL_CHANGED');
      rename(dir, old.dir);
      old.identity = original;
    }
    phase = 'publish';
    rename(fresh.dir, dir);
    phase = 'verify';
    if (!sameDirectory(dir, fresh.identity)) throw installError('DEST_CHANGED');
    installed = readSkill(dir, where);
    if (installed.problems.length || installed.hash !== checked.hash) {
      verification = installed.problems.length ? 'INVALID_SKILL' : 'HASH_MISMATCH';
      // Never displace a different directory created by another writer.
      if (sameDirectory(dir, fresh.identity) && !fs.lstatSync(fresh.dir, { throwIfNoEntry: false })) rename(dir, fresh.dir);
      throw installError(verification);
    }
  } catch (err) {
    let detail = `${phase}: ${verification || fileCode(err)}`;
    if (verification && err.code !== verification) detail += `, undo: ${fileCode(err)}`;
    if (phase === 'verify' || phase === 'publish') {
      try {
        const present = () => fs.lstatSync(dir, { throwIfNoEntry: false });
        const recovery = old.identity && !present() ? restoreSkill(old, dir, rename, restore, copy) : null;
        detail += recovery?.detail || '';
        if (!recovery?.restored) detail += present() ? ', destination unverified' : ', destination missing';
        if (old.identity && sameDirectory(old.dir, old.identity)) detail += `, backup retained ${old.id}`;
      } catch (e) {
        detail += `, destination unverified: ${fileCode(e)}`;
      }
    }
    // A mismatch after publication may include a concurrent edit.
    if (fresh.complete && phase !== 'verify') {
      const cleanup = cleanupCopy(fresh.dir, fresh.identity, freshEntries, removeFile, checked);
      if (cleanup) detail += `, ${fresh.id} cleanup: ${cleanup}`;
    } else detail += copyLeftover(fresh);
    throw keyed(500, 'err.skills.installFailed', { error: short(detail, 200) });
  }
  // The new skill is verified. A cleanup failure must not reopen the review.
  const cleanup = old.identity && cleanupCopy(old.dir, old.identity, originalEntries, removeFile);
  return { installed, had: !!old.identity, cleanup, ...(cleanup && { backupId: old.id }) };
}

// ── the smith ───────────────────────────────────────────────────────────
// deps: { store (sessions), scout (suggest.js; for the candidates), settings (the model registry) }
export class SkillSmith {
  constructor({ store, scout = null, settings = null }) {
    this.store = store;
    this.scout = scout;
    this.settings = settings || (store && store.settings) || null;
    this.checking = new Set();
  }

  // ── start ──
  // a candidate → { session, candidate }
  make({ fromSession, candidateId, uiLang = 'ja' }) {
    if (!this.scout) throw keyed(404, 'err.skills.noCandidate');
    const parent = this.store.get(String(fromSession || ''));
    const cand = this.scout.item(parent.workspace, candidateId);
    if (cand.state === 'made') throw keyed(409, 'err.skills.candidateMade');
    if (cand.state === 'making' && cand.session && this.store.sessions.has(cand.session)) throw keyed(409, 'err.skills.candidateMaking');
    // a candidate that improves a skill of the repository or yours changes that one
    const list = listSkills(parent.workspace, { cli: false });
    const base = cand.improves ? list.skills.find((s) => s.name === cand.improves && (s.place === 'repo' || s.place === 'home')) : null;
    const name = base ? base.name : cand.name;
    if (!NAME.test(name)) throw keyed(400, 'err.skills.badName');
    const s = this.open(parent, { mode: base ? 'fix' : 'make', name, title: cand.title || name, cand, skill: base, place: base ? base.place : cand.place === 'personal' ? 'home' : 'repo', skills: list.skills, uiLang });
    const updated = this.scout.setState(parent.workspace, cand.id, 'making', { session: s.id });
    return { session: s.id, candidate: updated };
  }

  // a skill of the repository or yours, changed as the user asks → { session }
  fix({ fromSession, key, request = '', uiLang = 'ja' }) {
    const parent = this.store.get(String(fromSession || ''));
    const words = String(request || '').trim();
    if (!words) throw keyed(400, 'err.skills.fixWords');
    const list = listSkills(parent.workspace, { cli: false });
    const base = list.skills.find((s) => s.key === String(key || ''));
    if (!base) throw keyed(404, 'err.skills.unknown');
    if (base.place !== 'repo' && base.place !== 'home') throw keyed(403, 'err.skills.readOnly');
    const s = this.open(parent, { mode: 'fix', name: base.name, title: base.name, skill: base, place: base.place, request: words, skills: list.skills, uiLang });
    return { session: s.id };
  }

  open(parent, { mode, name, title, cand = null, skill = null, place, request = '', skills = [], uiLang = 'ja' }) {
    const store = this.store;
    const s = store.create({ title: short(`${name}`, 38), workspace: parent.workspace, register: false });
    // the parent's model (a character session has none of its own: the default), effort medium when it has one
    const ref = parent.kind === 'character' ? s.modelRef : parent.modelRef || s.modelRef;
    const model = store.settings.resolve(ref);
    s.modelRef = model ? ref : s.modelRef;
    const efforts = (model && model.efforts) || [];
    s.effort = efforts.includes('medium') ? 'medium' : efforts.includes(parent.effort) ? parent.effort : null;
    // FULL from the start: a skill's tests and scripts ran into a BOSS each time in EDIT. The fence keeps every write
    // in the scratch folder, the prohibitions still stop it, and nothing reaches the repository before "install it?"
    s.permission = 'full';
    s.kind = 'skill';
    s.parent = parent.id;
    s.sigil = '🃏';
    s.title = short(`${mode === 'fix' ? '✎' : '+'} ${name}`, 40);
    s.equipments = typeof store.equippedOf === 'function' ? store.equippedOf(parent) : [];
    s.skill = { mode, name, title: short(title, 80), candidateId: cand ? cand.id : null, key: skill ? skill.key : null, place: place === 'home' ? 'home' : 'repo', request: short(request, 300), state: 'working', retried: 0, review: null, tests: null, at: Date.now() };
    // started from a session GameMaster made or watches: GameMaster watches this one too, so its "install it?" is a
    // card in GameMaster's chat (web/js/gm-cards.js)
    if (store.gm && typeof store.gm.watching === 'function' && store.gm.watching(parent.id)) {
      try {
        const by = typeof store.gm.canResolveWarning === 'function' && store.gm.canResolveWarning(parent.id) ? 'user' : 'gm';
        store.gm.watch(s.id, true, { by });
      } catch {
        /* its own screen still asks */
      }
    }
    const draft = draftOf(s.id, name);
    try {
      fs.rmSync(draft.root, { recursive: true, force: true });
      fs.mkdirSync(draft.dir, { recursive: true });
      if (mode === 'fix' && skill) fs.cpSync(skill.dir, draft.dir, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src) });
    } catch (err) {
      store.remove(s.id);
      throw keyed(500, 'err.skills.draftFailed', { error: short(err && err.message, 200) });
    }
    store.save(s, true);
    store.broadcast(s);
    const content = firstPrompt({ mode, name, cand, skill, request, draft, workspace: parent.workspace, skills });
    const display = { text: mode === 'fix' ? msg(uiLang, 'srv.smith.fix', { name, request: short(request, 120) }) : msg(uiLang, 'srv.smith.make', { name, title: short(title, 80) }) };
    try {
      store.startTurn(s.id, { content, display }, { uiLang });
    } catch (err) {
      // no turn (no key, the harness not logged in): the session goes, the error is the answer
      try {
        store.remove(s.id);
      } catch {
        /* gone already */
      }
      throw err;
    }
    return s;
  }

  // ── around a turn (sessions.js) ──
  // a turn starts (the user's own words, or ask): an open review closes until the turn is over
  beforeTurn(s) {
    if (s.kind !== 'skill' || !s.skill) return;
    if (s.skill.state === 'review') {
      s.skill.state = 'working';
      s.skill.review = null;
    }
  }

  // a turn ended: the draft is checked; problems → one more turn by itself (once), else the review opens
  afterTurn(s, run, outcome) {
    if (s.kind !== 'skill' || !s.skill || s.skill.state !== 'working' || this.checking.has(s.id)) return;
    this.checking.add(s.id);
    const uiLang = (run && run.uiLang) || 'ja';
    const draft = draftOf(s.id, s.skill.name);
    checkDraft(draft, s.skill.name, { scratch: scratchDirOf(s.id) })
      .then((check) => {
        if (this.store.sessions.get(s.id) !== s || s.skill.state !== 'working' || this.store.runs.has(s.id)) return;
        if (check.problems.length && outcome !== 'aborted' && (s.skill.retried || 0) < 1) {
          s.skill.retried = (s.skill.retried || 0) + 1;
          this.store.save(s, true);
          try {
            this.store.startTurn(s.id, { content: retryPrompt(check, draft), display: { text: msg(uiLang, 'srv.smith.retry', { n: check.problems.length }) } }, { uiLang });
            return;
          } catch {
            /* no turn: the review opens with the problems */
          }
        }
        s.skill.state = 'review';
        s.skill.review = { id: `r-${crypto.randomBytes(4).toString('hex')}`, at: Date.now(), problems: check.problems.length };
        this.store.save(s, true);
        this.store.broadcast(s);
      })
      .catch((err) => console.warn(`  ! skill draft check: ${short(err && err.message, 200)}`))
      .finally(() => this.checking.delete(s.id));
  }

  // ── the review ──
  sessionOf(id) {
    const s = this.store.get(String(id || ''));
    if (s.kind !== 'skill' || !s.skill) throw keyed(400, 'err.skills.notSmith');
    return s;
  }

  // where it would go: { root, repo: { rel, exists, prohibited }, home: { rel, exists } }
  places(s, files = []) {
    const root = listSkills(s.workspace, { cli: false }).root;
    const repoDir = path.join(root, REPO_DIR, 'skills', s.skill.name);
    const homeDir = path.join(SKILLS_DIR, s.skill.name);
    let prohibited = [];
    try {
      const paths = (files.length ? files.map((f) => f.path) : ['SKILL.md']).map((p) => path.join(repoDir, p));
      const g = checkOperation(s.workspace, { kind: 'write', paths, cwd: s.workspace, change: { type: 'write', content: '' } });
      prohibited = g && g.hits ? g.hits.map((h) => ({ id: h.id, text: h.text, builtin: !!h.builtin })) : [];
    } catch {
      prohibited = [];
    }
    return {
      root,
      repo: { dir: repoDir, rel: slashes(path.relative(root, repoDir)), exists: fs.existsSync(path.join(repoDir, 'SKILL.md')), prohibited },
      home: { dir: homeDir, rel: slashes(homeDir), exists: fs.existsSync(path.join(homeDir, 'SKILL.md')) },
    };
  }

  // GET: what the review shows
  async review(id) {
    const s = this.sessionOf(id);
    const draft = draftOf(s.id, s.skill.name);
    const check = await checkDraft(draft, s.skill.name, { scratch: scratchDirOf(s.id) });
    const pl = this.places(s, check.files);
    const files = check.files.map((f) => {
      let text = '';
      let lines = 0;
      if (TEXT_EXT.test(f.path) && f.size <= 64 * 1024) {
        try {
          text = fs.readFileSync(path.join(draft.dir, f.path), 'utf8');
          lines = text.split(/\r?\n/).length;
        } catch {
          text = '';
        }
      }
      return { path: f.path, size: f.size, lines, text: f.path === 'SKILL.md' ? '' : text };
    });
    let cand = null;
    if (s.skill.candidateId && this.scout) {
      try {
        cand = publicCandidate(this.scout.item(s.workspace, s.skill.candidateId));
      } catch {
        cand = null;
      }
    }
    return {
      session: s.id,
      parent: s.parent || null,
      running: this.store.runs.has(s.id),
      mode: s.skill.mode,
      name: s.skill.name,
      title: s.skill.title,
      state: s.skill.state,
      place: s.skill.place,
      key: s.skill.key,
      skill: check.skill ? { description: check.skill.description, look: check.skill.look } : null,
      text: check.text,
      files,
      checks: check.checks,
      problems: check.problems,
      notes: check.notes,
      tests: check.tests,
      testRun: s.skill.tests || null,
      places: { repo: { rel: pl.repo.rel, exists: pl.repo.exists, prohibited: pl.repo.prohibited }, home: { rel: pl.home.rel.replace(slashes(os.homedir()), '~'), exists: pl.home.exists } },
      candidate: cand,
    };
  }

  // POST: { action: install | ask | test | cancel, … }
  async act(id, body = {}, { uiLang = 'ja' } = {}) {
    const s = this.sessionOf(id);
    const action = String(body.action || '');
    if (!['install', 'ask', 'test', 'cancel'].includes(action)) throw keyed(400, 'err.skills.reviewAction');
    if (s.skill.state === 'installed' || s.skill.state === 'cancelled') throw keyed(409, 'err.skills.reviewOver');
    if (this.store.runs.has(s.id)) throw keyed(409, 'err.turnRunning');
    if (action === 'ask') return this.ask(s, body.text, uiLang);
    if (action === 'test') return this.test(s);
    if (action === 'cancel') return this.cancel(s, body.candidate === 'declined' ? 'declined' : 'new');
    if (this.installing) throw keyed(409, 'err.skills.reviewOver');
    this.installing = true;
    try {
      return await this.install(s, { place: body.place, replace: body.replace === true, confirm: body.confirm === true });
    } finally {
      this.installing = false;
    }
  }

  ask(s, text, uiLang) {
    const words = String(text || '').trim();
    if (!words) throw keyed(400, 'err.skills.fixWords');
    const draft = draftOf(s.id, s.skill.name);
    s.skill.retried = 0;
    this.store.startTurn(s.id, { content: askPrompt(words, draft), display: { text: short(words, 2000) } }, { uiLang });
    return { ok: true, state: 'working' };
  }

  async test(s) {
    const draft = draftOf(s.id, s.skill.name);
    const { tests, error } = readTests(draft.tests);
    if (error) throw keyed(400, 'err.skills.testsBad');
    const results = [];
    for (const t of tests) {
      const op = { kind: 'command', command: t.command, dialect: process.platform === 'win32' ? 'cmd' : 'posix', cwd: s.workspace };
      let hits = [];
      try {
        const g = checkOperation(s.workspace, op);
        hits = g && g.hits ? g.hits : [];
      } catch {
        hits = [];
      }
      if (hits.length) {
        results.push({ command: t.command, expect: t.expect, ok: false, skipped: 'prohibited', rule: short(hits[0].text, 200) });
        continue;
      }
      if (touchesDataDir(t.command, s.workspace)) {
        results.push({ command: t.command, expect: t.expect, ok: false, skipped: 'dataDir' });
        continue;
      }
      const started = Date.now();
      const r = await executeTool('run_command', { command: t.command, timeout_ms: LIMITS.testMs }, s.workspace, null);
      const out = String(r.output || '');
      const exit = (/\[exit (-?\d+|null)\]\s*$/.exec(out) || [])[1] ?? null;
      const found = !t.expect || out.includes(t.expect);
      results.push({ command: t.command, expect: t.expect, ok: !!r.ok && found, exit, found, ms: Date.now() - started, output: tail(redactText(out), LIMITS.output) });
    }
    s.skill.tests = { at: Date.now(), results };
    this.store.save(s, true);
    this.store.broadcast(s);
    return s.skill.tests;
  }

  async install(s, { place, replace = false, confirm = false }) {
    const to = place === 'home' ? 'home' : place === 'repo' ? 'repo' : s.skill.place;
    const draft = draftOf(s.id, s.skill.name);
    const name = s.skill.name;
    // checked again: the draft may have changed since the review was drawn
    const check = await checkDraft(draft, name, { scratch: scratchDirOf(s.id) });
    if (!check.skill || check.problems.length) throw keyed(409, 'err.skills.draftProblems', { n: check.problems.length || 1 });
    if (this.store.runs.has(s.id) || s.skill.state === 'installed' || s.skill.state === 'cancelled') throw keyed(409, 'err.skills.reviewOver');
    const pl = this.places(s, check.files);
    const dest = to === 'home' ? pl.home : pl.repo;
    if (dest.exists && !replace) throw keyed(409, 'err.skills.installExists', { name });
    if (to === 'repo' && pl.repo.prohibited.length && !confirm) return { needConfirm: true, prohibited: pl.repo.prohibited };
    const { installed, had, cleanup, backupId } = installSkillFiles(check.skill, dest.dir, { place: to, base: to === 'home' ? SKILLS_DIR : pl.root });
    if (cleanup) console.warn(`  ! skill install backup cleanup: ${cleanup} (${backupId})`);
    // a skill that was there (the one changed, or one replaced): its count stays with the name and place
    const fixed = s.skill.mode === 'fix' || had;
    if (s.skill.mode === 'fix' && s.skill.key && s.skill.key !== installed.key) usage.move(s.skill.key, installed.key);
    usage.mark(installed, fixed ? 'fixed' : 'made', { by: 'smith', sessionId: s.id, plus: fixed });
    let cand = null;
    if (s.skill.candidateId && this.scout) {
      try {
        cand = this.scout.setState(s.workspace, s.skill.candidateId, 'made', { skill: installed.key, session: s.id });
      } catch {
        cand = null;
      }
    }
    s.skill.state = 'installed';
    s.skill.review = null;
    s.skill.installed = { key: installed.key, place: to, at: Date.now() };
    s.archived = true;
    s.unseen = false;
    this.store.save(s, true);
    this.store.broadcast(s);
    fs.rmSync(draft.root, { recursive: true, force: true });
    const card = usage.cardOf(installed.key);
    // nothing is left to do in the session: it is deleted now (with its scratch folder). The skill, its usage line
    // ("made by smith") and the candidate's made state stay. Told first, so the page on it still celebrates
    const ev = { type: 'skill.installed', sessionId: s.id, parent: s.parent || null, key: installed.key, name, place: to, mode: fixed ? 'fix' : 'make', look: installed.look, plus: card.plus, level: card.level, removed: true };
    if (typeof this.store.tell === 'function') this.store.tell(ev);
    const removed = this.drop(s);
    return { installed: { key: installed.key, name, place: to, plus: card.plus }, candidate: cand, removed };
  }

  // an installed skill session goes; false when it cannot now (the sweep at the next start tries again)
  drop(s) {
    try {
      this.store.remove(s.id);
      return true;
    } catch {
      return false;
    }
  }

  cancel(s, candidateState) {
    const draft = draftOf(s.id, s.skill.name);
    fs.rmSync(draft.root, { recursive: true, force: true });
    let cand = null;
    if (s.skill.candidateId && this.scout) {
      try {
        cand = this.scout.setState(s.workspace, s.skill.candidateId, candidateState === 'declined' ? 'declined' : 'new', { session: null });
      } catch {
        cand = null;
      }
    }
    s.skill.state = 'cancelled';
    s.skill.review = null;
    s.archived = true;
    s.unseen = false;
    this.store.save(s, true);
    this.store.broadcast(s);
    return { cancelled: true, candidate: cand };
  }

  // the session was deleted (sessions.js remove) before it was installed or cancelled: its candidate is new again
  removed(s) {
    if (!s.skill || !s.skill.candidateId || !this.scout || s.skill.state === 'installed' || s.skill.state === 'cancelled') return;
    const it = this.scout.item(s.workspace, s.skill.candidateId);
    if (it.state === 'making' && it.session === s.id) this.scout.setState(s.workspace, it.id, 'new', { session: null });
  }

  // ── the screens: the session's line in its meta ──
  view(s) {
    if (s.kind !== 'skill' || !s.skill) return null;
    const k = s.skill;
    return { mode: k.mode, name: k.name, title: k.title, state: STATES.includes(k.state) ? k.state : 'working', candidateId: k.candidateId || null, key: k.key || null, reviewId: k.review ? k.review.id : null, problems: k.review ? k.review.problems || 0 : 0, installed: k.installed || null };
  }

  // installed skill sessions go at once (one left by an older version, or one install could not delete); other
  // archived skill sessions (cancelled) after KEEP_DAYS. With their scratch folder: sessions.js remove
  sweep(now = Date.now()) {
    let n = 0;
    for (const s of [...this.store.sessions.values()]) {
      if (s.kind !== 'skill' || !s.archived || this.store.runs.has(s.id)) continue;
      const done = s.skill && s.skill.state === 'installed';
      if (!done && now - (s.updatedAt || s.createdAt || 0) < KEEP_DAYS * 86400000) continue;
      try {
        this.store.remove(s.id);
        n++;
      } catch {
        /* tried again at the next start */
      }
    }
    return n;
  }
}
