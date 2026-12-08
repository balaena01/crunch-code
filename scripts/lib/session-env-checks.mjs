// The variables Crunch Code gives the commands of a session (server/prohibit-match.js SESSION_ENV). Called from
// rulesUnitChecks. It finds the upper-case keys of the objects in the files that start a session's processes (the
// harnesses, our own loop, the Swarm, GameMaster) and checks:
//   - each one is listed: in SESSION_ENV (what it holds: 'folder' or 'value') or in NOT_SESSION here (not given to an
//     AI's commands, with the reason). A new variable that is in neither fails: tell the matchers what it holds
//   - each one SESSION_ENV lists is still given somewhere (else take it out)
//   - a folder's one is given in op.vars by server/tools.js describeForApproval, and the matchers read it as its value
//     in every shell's form ("$X/a.log", ${X}, $env:X, %X%): the file written is placed, not a word not known
// Server modules are imported inside the function: CRUNCH_DATA_DIR is a test folder by then.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// the files that start the processes whose commands an AI runs (and the objects they give them)
const DIRS = ['server/harness', 'server/swarm'];
const FILES = ['server/agent.js', 'server/tools.js', 'server/gm/host.js'];
// upper-case keys in those files that are not variables of an AI's commands
export const NOT_SESSION = {
  INSTALL_HINT: 'a field of a trial agent\'s definition (harness/acp-agents.js), not a variable',
  GIT_INDEX_FILE: "the index of Crunch Code's own git for a SAVE POINT (swarm/savepoint.js), not given to an AI's commands",
  LC_ALL: "used when Crunch Code's own proc-tree.js runs ps (harness/proc-tree.js), not given to an AI's commands",
};

// → Map(name → [files]): the keys NAME: (UPPER_SNAKE, or PORT) of the objects, and [X_ENV]: with const X_ENV = 'NAME'
export function sessionEnvNames() {
  const files = [...DIRS.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`)), ...FILES];
  const found = new Map();
  const add = (name, file) => found.set(name, [...new Set([...(found.get(name) || []), file])]);
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\/.*$/gm, '');
    for (const m of text.matchAll(/[{,]\s*([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|PORT)\s*:/g)) add(m[1], f);
    for (const m of text.matchAll(/\[([A-Z][A-Z0-9_]*_ENV)\]\s*:/g)) {
      const c = new RegExp(`const ${m[1]} = '([A-Z0-9_]+)'`).exec(text);
      if (c) add(c[1], f);
    }
  }
  return found;
}

export async function sessionEnvChecks({ check }) {
  const { SESSION_ENV, commandWrites } = await import('../../server/prohibit-match.js');
  const { describeForApproval, scratchDirOf } = await import('../../server/tools.js');
  const found = sessionEnvNames();
  const unknown = [...found.keys()].filter((n) => !SESSION_ENV[n] && !NOT_SESSION[n]);
  check(!unknown.length, `the variables Crunch Code gives a session's commands are each listed (server/prohibit-match.js SESSION_ENV: a folder or a value; or not a session's): ${[...found.keys()].join(', ')}${unknown.length ? ` — NOT LISTED: ${unknown.map((n) => `${n} (${found.get(n).join(', ')})`).join('; ')}` : ''}`);
  const stale = Object.keys(SESSION_ENV).filter((n) => !found.has(n));
  check(!stale.length, `every variable SESSION_ENV lists is still given somewhere${stale.length ? ` — not found: ${stale.join(', ')}` : ''}`);
  // a folder's variable: given in op.vars, read as its value in each shell's form
  const scratch = scratchDirOf('abcdef012345');
  const d = await describeForApproval('run_command', { command: 'echo x' }, ROOT, { roots: [scratch], dialect: 'posix' });
  for (const [name, kind] of Object.entries(SESSION_ENV)) {
    if (kind !== 'folder') continue;
    const value = d.op && d.op.vars ? d.op.vars[name] : null;
    check(!!value && path.isAbsolute(value), `${name} (a folder) is given to the matchers in op.vars by describeForApproval (${value})`);
    if (!value) continue;
    const want = path.join(value, 'a.log').replace(/\\/g, '/').toLowerCase();
    const forms = [
      ['posix', `node x.mjs > "$${name}/a.log"`],
      ['posix', `node x.mjs > \${${name}}/a.log`],
      ['posix', `Set-Content -Path "$env:${name}\\a.log" -Value x`],
      ['both', `Set-Content -Path $env:${name}\\a.log -Value x`],
      ['cmd', `echo x > %${name}%\\a.log`],
    ];
    const bad = forms.filter(([dialect, command]) => {
      const w = commandWrites(command, dialect, ROOT, { vars: d.op.vars });
      return !w.paths.some((p) => p.replace(/\\/g, '/').toLowerCase() === want) || w.varWords.length > 0;
    });
    check(!bad.length, `${name}: the matchers read it as its folder in every shell's form ($X, \${X}, $env:X, %X%)${bad.length ? ` — not placed: ${bad.map((b) => b[1]).join(' | ')}` : ''}`);
  }
}
