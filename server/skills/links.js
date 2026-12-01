// The folder of links a turn gets (docs/skills.md): DATA_DIR/skill-links/<id>/.claude/skills/<name> → the skill's
// own folder (a junction on Windows, which needs no administrator rights; a symbolic link elsewhere). Claude Code
// reads <dir>/.claude/skills of a folder given with --add-dir, Codex takes <dir>/.claude/skills with
// skills/extraRoots/set: so each harness sees exactly the skills Crunch Code hands over (one per name), from the
// repository's .crunch-code/skills and DATA_DIR/skills, without copying them.
// Removing a folder never follows a link: each link is unlinked first (the skill it points to stays), then only the
// empty folders are removed (rmdir, never a recursive delete). A real folder found where a link should be is left
// alone. Folders left behind by a server that stopped are removed at start (sweepLinks).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LINKS_ROOT, linkedFor } from './index.js';

const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function unlinkOne(p) {
  try {
    fs.unlinkSync(p);
    return true;
  } catch {
    try {
      fs.rmdirSync(p); // a junction on Windows: removes the link itself, never what it points to
      return true;
    } catch {
      return false;
    }
  }
}

// → true when the folder is gone
export function removeLinkFolder(root) {
  if (!inside(LINKS_ROOT, path.resolve(root))) return false;
  const dir = path.join(root, '.claude', 'skills');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    names = [];
  }
  for (const n of names) {
    const p = path.join(dir, n);
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) unlinkOne(p); // (a junction reads as a link)
  }
  for (const d of [dir, path.join(root, '.claude'), root]) {
    try {
      fs.rmdirSync(d);
    } catch {
      /* not empty (something that is not ours), or gone */
    }
  }
  return !fs.existsSync(root);
}

// workspace: the turn's work folder; native: the place the harness reads by itself ('claude' | 'agents');
// tag: a name for the folder (the session's id) → { root, dir, names, dispose } or null (nothing to link)
export function linkSkills(workspace, { native, tag = '' } = {}) {
  let skills = [];
  try {
    skills = linkedFor(workspace, native);
  } catch {
    skills = [];
  }
  if (!skills.length) return null;
  const id = `${String(tag || 'turn').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 24) || 'turn'}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const root = path.join(LINKS_ROOT, id);
  const dir = path.join(root, '.claude', 'skills');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  const names = [];
  for (const s of skills) {
    try {
      fs.symlinkSync(s.dir, path.join(dir, s.name), 'junction');
      names.push(s.name);
    } catch (e) {
      console.warn(`  ! could not link the skill ${s.name}: ${String((e && e.message) || e).slice(0, 160)}`);
    }
  }
  if (!names.length) {
    removeLinkFolder(root);
    return null;
  }
  let done = false;
  return {
    root,
    dir,
    names,
    dispose() {
      if (done) return true;
      done = true;
      return removeLinkFolder(root);
    },
  };
}

// at start: the folders a stopped server left behind
export function sweepLinks() {
  let names = [];
  try {
    names = fs.readdirSync(LINKS_ROOT);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names) if (removeLinkFolder(path.join(LINKS_ROOT, name))) n++;
  return n;
}
