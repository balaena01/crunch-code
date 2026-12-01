// The home skills (DATA_DIR/skills/home, server/skills/index.js) are used in every repository: a script written
// there by one session runs in all the others. So, while reading them and running their scripts goes through like
// the work folder (tools.js OFF_LIMITS_EXCEPT), writing, deleting or renaming anything there always asks the user
// (approvals.js: whatever the permission mode, and never with ALWAYS), with every harness:
//   a file write (our loop's file tools, Claude Code's Write / Edit, Codex's file change, an ACP edit): its paths
//   a command: the paths it writes (prohibit-match.js commandWrites: running a script there is not a write), and
//              any text that can't be read (node -e, a heredoc, a variable) that names the folder
// Installing a skill there from the skill smith's "install?" (part C) and the GUILD's own edits are the server's
// own actions: they never come here.
import path from 'node:path';
import { HOME_ROOT } from './index.js';
import { commandWrites } from '../prohibit-match.js';

const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const ROOT = () => norm(HOME_ROOT);
const insideHome = (abs) => {
  const a = norm(abs);
  const r = ROOT();
  return a === r || a.startsWith(`${r}/`);
};
// the folder's path as text in a command (either slash, any case on Windows)
const namesHome = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  return (process.platform === 'win32' ? t.toLowerCase() : t).includes(ROOT());
};

// op: an approval's details.op (tools.js describeForApproval and each harness) → { paths: [shown…] } or null
export function skillsHomeWrite(op) {
  if (!op || typeof op !== 'object') return null;
  if (op.kind === 'write') {
    const hit = (op.paths || []).filter(insideHome);
    return hit.length ? { paths: hit } : null;
  }
  if (op.kind !== 'command' || !op.command || !namesHome(op.command)) return null;
  let w;
  try {
    w = commandWrites(op.command, op.dialect || 'both', op.cwd || null);
  } catch {
    return { paths: [HOME_ROOT] }; // a command we could not read that names the folder: asked
  }
  const hit = w.paths.filter(insideHome);
  if (op.cwd && insideHome(op.cwd)) for (const r of w.rels) hit.push(path.resolve(op.cwd, r));
  if (!hit.length && w.opaque.some(namesHome)) hit.push(HOME_ROOT);
  return hit.length ? { paths: hit } : null;
}

// the approval's details marked: asked whatever the mode (sensitive), never ALWAYS (risk high), and said on the BOSS
export function markSkillsHome(details, hit) {
  const note = 'writes to your own skills (used in every repository): always asked';
  return { ...details, risk: 'high', sensitive: true, skillsHome: hit.paths.slice(0, 5), note: details.note ? `${details.note} · ${note}` : note };
}
