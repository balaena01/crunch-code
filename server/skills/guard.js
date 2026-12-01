// The home skills (DATA_DIR/skills, server/skills/index.js) are used in every repository: a script written there by
// one session runs in all the others. So, while reading them and running their scripts goes through like the work
// folder (tools.js OFF_LIMITS_EXCEPT), writing, deleting or renaming anything there always asks the user
// (approvals.js: whatever the permission mode, and never with ALWAYS), with every harness. The same goes for the
// turns' folders of links (DATA_DIR/skill-links, links.js): a write through a link lands in the skill it points to.
//   a file write (our loop's file tools, Claude Code's Write / Edit, Codex's file change, an ACP edit): its paths
//   a command: the paths it writes (prohibit-match.js commandWrites: running a script there is not a write), and
//              any text that can't be read (node -e, a heredoc, a variable) that names the folder
// Installing a skill there from the skill smith's "install?" and the GUILD's own edits are the server's own
// actions: they never come here.
import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { SKILLS_DIR, LINKS_ROOT } from './index.js';
import { commandWrites } from '../prohibit-match.js';

const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const ROOTS = () => [norm(SKILLS_DIR), norm(LINKS_ROOT)];
const insideHome = (abs) => {
  const a = norm(abs);
  return ROOTS().some((r) => a === r || a.startsWith(`${r}/`));
};
// a quick look before reading the command: its text names the folders (the full path, or ~/.crunch-code/skills,
// $HOME/.crunch-code/skill-links …: the data folder's name followed by skills / skill-links)
const namesHome = (text) => {
  const t = String(text || '').replace(/\\/g, '/');
  const low = process.platform === 'win32' ? t.toLowerCase() : t;
  const name = path.basename(DATA_DIR).toLowerCase();
  return ROOTS().some((r) => low.includes(r)) || low.toLowerCase().includes(`${name}/skill`);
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
    return { paths: [SKILLS_DIR] }; // a command we could not read that names the folder: asked
  }
  const hit = w.paths.filter(insideHome);
  if (op.cwd && insideHome(op.cwd)) for (const r of w.rels) hit.push(path.resolve(op.cwd, r));
  if (!hit.length && w.opaque.some(namesHome)) hit.push(SKILLS_DIR);
  return hit.length ? { paths: hit } : null;
}

// the approval's details marked: asked whatever the mode (sensitive), never ALWAYS (risk high), and said on the BOSS
export function markSkillsHome(details, hit) {
  const note = 'writes to your own skills (used in every repository): always asked';
  return { ...details, risk: 'high', sensitive: true, skillsHome: hit.paths.slice(0, 5), note: details.note ? `${details.note} · ${note}` : note };
}
