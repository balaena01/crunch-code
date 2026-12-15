// Checks for the skills (server/skills/, docs/skills.md). Called from scripts/server-test.js:
//   skillsUnitChecks    in-process: SKILL.md's header, the places and their keys, the words and roots each harness
//                       gets, use_skill, telling a use from each harness's tool call, one count per turn, levels,
//                       the GUILD's edits (write, move, remove), the home skills not being the data folder, the
//                       listing reminder of our own loop, the options of scripts/shot.mjs
//   skillsServerChecks  against the test server with the fake CLIs: a skill used from Claude Code (Skill tool),
//                       Codex (a shell command), Grok (a read) and the mock (use_skill) carries its card and is
//                       counted once per turn; Claude Code gets the home skills with --add-dir, Codex the extra
//                       folders, an ACP agent the words; the GUILD's API (deck, item, edit, move, remove, probe)
// No real model is called. Server modules are imported inside the functions: CRUNCH_DATA_DIR is set first.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// (a folder from the data folder is checked before a check removes it: never ~/.crunch-code. docs/testing.md)
import { testPath, checkDataDir } from './test-paths.mjs';
import { warningCorpusChecks } from './warnings-checks.mjs';

const skillMd = (name, description, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# ${name}\n\nThe steps of ${name}.\n`;
function makeSkill(dir, name, description, { extra = '', files = {} } = {}) {
  const d = path.join(dir, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), skillMd(name, description, extra));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), text);
  }
  return d;
}

// ── in-process ──────────────────────────────────────────────────────────
export async function skillsUnitChecks({ check }) {
  // the skills' folders below come from this process's data folder: a test folder, or the run stops before a write
  await checkDataDir();
  const sk = await import('../../server/skills/index.js');
  const us = await import('../../server/skills/usage.js');
  const { turnSkills } = await import('../../server/skills/turn.js');
  const api = await import('../../server/skills/api.js');

  // SKILL.md's header: plain, quoted, folded and literal text, one level of nested keys; none at all
  const fm = sk.parseFrontmatter('---\nname: a-skill\ndescription: >\n  Takes two\n  lines.\nwhen_to_use: "after a \\"change\\""\nnotes: |\n  one\n  two\nmetadata:\n  crunch-icon: "📸"\n  crunch-color: \'#4FD8FF\'\n---\nBody\n');
  check(fm.data.name === 'a-skill' && fm.data.description === 'Takes two lines.' && fm.data.when_to_use === 'after a "change"' && fm.data.notes === 'one\ntwo' && fm.data.metadata['crunch-icon'] === '📸' && fm.body === 'Body\n', `SKILL.md's header is read (${JSON.stringify(fm.data)})`);
  check(sk.parseFrontmatter('# no header').error === 'noFrontmatter' && sk.lookOf({ 'crunch-icon': '📸', 'crunch-color': '#4FD8FF' }).color === '#4fd8ff' && sk.lookOf({ 'crunch-icon': 'abc', 'crunch-color': 'red' }).icon === '🃏', 'a SKILL.md without a header is told; the card look takes an emoji and a #rrggbb colour only');

  // the places: a repository (git) with skills in .crunch-code/skills at its root and in a sub folder, the home
  // skills (DATA_DIR/skills), Claude Code's and Codex's own places (read only)
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-skills-'));
  fs.mkdirSync(path.join(repo, '.git'));
  const work = path.join(repo, 'app');
  const RS = (base) => path.join(base, '.crunch-code', 'skills');
  makeSkill(RS(repo), 'shot', 'Take screenshots.', { extra: 'metadata:\n  crunch-icon: "📸"\n', files: { 'scripts/shot.mjs': 'console.log(1)\n', 'scripts/blob.bin': Buffer.from([1, 0, 2]) } });
  makeSkill(RS(work), 'app-only', 'Only in the app folder.');
  makeSkill(RS(repo), 'bad-name', 'x').toString();
  fs.writeFileSync(path.join(RS(repo), 'bad-name', 'SKILL.md'), '---\nname: other\n---\nno description\n');
  makeSkill(sk.HOME_SKILLS, 'my-notes', 'My own notes.');
  makeSkill(sk.HOME_SKILLS, 'shot', 'A home skill with the same name.');
  makeSkill(path.join(repo, '.claude', 'skills'), 'claude-only', 'In Claude Code’s place.');
  makeSkill(path.join(repo, '.agents', 'skills'), 'codex-one', 'In Codex’s place.');
  const list = sk.listSkills(work, { cli: false });
  const by = (key) => list.skills.find((s) => s.key === key);
  const kp = (p) => path.resolve(p).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']();
  const rk = (name, base = repo) => `repo:${kp(base)}:${name}`;
  check(sk.HOME_SKILLS === sk.SKILLS_DIR && path.resolve(list.root) === path.resolve(repo) && list.skills.map((s) => s.place).join() === 'repo,repo,repo,home,home,claude,agents' && by(rk('shot')) && by(rk('app-only', work)) && by('home:my-notes') && by(`claude:${kp(repo)}:claude-only`), `the places, outermost first: .crunch-code/skills of the repository's root and sub folder, DATA_DIR/skills, .claude/skills, .agents/skills (${list.skills.map((s) => s.key).join(' | ')})`);
  const shot = by(rk('shot'));
  check(shot.look.icon === '📸' && shot.files.map((f) => f.path).join() === 'SKILL.md,scripts/blob.bin,scripts/shot.mjs' && /^[0-9a-f]{16}$/.test(shot.hash) && shot.problems.join() === 'sameName' && by('home:shot').problems.includes('sameName'), `a skill's look, files and mark; the same name in repo and home is marked on both (${JSON.stringify(shot.problems)})`);
  check(by(rk('bad-name')).problems.includes('nameMismatch') && by(rk('bad-name')).problems.includes('noDescription'), `a header whose name is not the folder's, and no description, are told (${by(rk('bad-name')).problems})`);

  // what each harness gets: one per name (repo, home, claude, agents)
  const given = sk.givenSkills(list).map((s) => s.key);
  check(given.includes(rk('shot')) && !given.includes('home:shot') && given.includes('home:my-notes') && given.includes(`claude:${kp(repo)}:claude-only`) && given.includes(`agents:${kp(repo)}:codex-one`), `the skills handed over: one per name, the repo's first (${given.length})`);
  const text = sk.skillsText(work);
  check(text.startsWith('# Skills (Crunch Code)') && text.includes(`- shot: Take screenshots. — ${path.join(RS(repo), 'shot', 'SKILL.md')}`) && text.includes('- my-notes: My own notes.') && !text.includes('A home skill with the same name'), `the words for an ACP agent: name, description and the SKILL.md's path`);
  // the folders of links (server/skills/links.js): Claude Code gets all but .claude/skills, Codex all but .agents
  const lk = await import('../../server/skills/links.js');
  const lc = lk.linkSkills(work, { native: 'claude', tag: 'unit' });
  const lx = lk.linkSkills(work, { native: 'agents', tag: 'unit' });
  const target = (link) => fs.realpathSync(link);
  const lcShot = lc && path.join(lc.dir, 'shot');
  check(lc && lc.names.sort().join() === 'app-only,bad-name,codex-one,my-notes,shot' && lx && lx.names.sort().join() === 'app-only,bad-name,claude-only,my-notes,shot' && fs.lstatSync(lcShot).isSymbolicLink() && target(lcShot) === fs.realpathSync(path.join(RS(repo), 'shot')) && fs.readFileSync(path.join(lcShot, 'SKILL.md'), 'utf8').includes('Take screenshots.') && lc.root.startsWith(sk.LINKS_ROOT), `a turn's folder of links: Claude Code's leaves out .claude/skills, Codex's leaves out .agents/skills; the same name links the repo's one; a link reads through to the real skill (${lc && lc.names} / ${lx && lx.names})`);
  // a real folder in a folder of links (not ours) is left alone; removing never touches what a link points to
  fs.mkdirSync(path.join(lx.dir, 'not-a-link'));
  fs.writeFileSync(path.join(lx.dir, 'not-a-link', 'keep.txt'), 'x');
  const goneC = lc.dispose();
  const goneX = lx.dispose();
  check(goneC && !fs.existsSync(lc.root) && !goneX && fs.existsSync(path.join(lx.dir, 'not-a-link', 'keep.txt')) && !fs.existsSync(path.join(lx.dir, 'shot')) && fs.existsSync(path.join(RS(repo), 'shot', 'SKILL.md')) && fs.existsSync(path.join(RS(repo), 'shot', 'scripts', 'shot.mjs')) && fs.existsSync(path.join(sk.HOME_SKILLS, 'my-notes', 'SKILL.md')), `removing the links: the folder goes, the skills stay; a real folder found there is kept (${goneC} ${goneX})`);
  fs.rmSync(path.join(lx.dir, 'not-a-link'), { recursive: true, force: true });
  const left = lk.linkSkills(work, { native: 'claude', tag: 'left' });
  check(left && lk.sweepLinks() >= 1 && !fs.existsSync(left.root) && fs.existsSync(path.join(RS(repo), 'shot', 'SKILL.md')), 'at start, the folders a stopped server left behind are removed (the skills stay)');
  // the same name in .claude/skills: Claude Code reads its own one, so the repository's is not linked for it
  makeSkill(path.join(repo, '.claude', 'skills'), 'shot', 'Claude Code’s own shot.');
  const lc2 = lk.linkSkills(work, { native: 'claude', tag: 'unit' });
  check(lc2 && !lc2.names.includes('shot') && sk.listSkills(work, { cli: false }).skills.filter((s) => s.name === 'shot').every((s) => s.problems.includes('sameName')), `a name Claude Code reads in .claude/skills is not linked again (it would see two); every one of that name is marked (${lc2 && lc2.names})`);
  lc2.dispose();
  fs.rmSync(path.join(repo, '.claude', 'skills', 'shot'), { recursive: true, force: true });
  for (let i = 0; i < 30; i++) makeSkill(RS(work), `many-${String(i).padStart(2, '0')}`, `A long description number ${i} `.repeat(11).trim());
  // Try two many-29 description lengths (160 chars apart): depending on os.tmpdir()'s path length, a single fixed
  // length can leave less than one bare line of room after the last full line; at least one of the two always lands
  // in the name-only band.
  const runs = [40, 200].map((len) => {
    makeSkill(RS(work), 'many-29', (`A long description number 29 ` + 'x'.repeat(300)).slice(0, len));
    const text = sk.skillsText(work, { usesOf: (k) => (k.endsWith(':many-29') ? 50 : 0) });
    const order = [...text.matchAll(/^- (many-\d\d)/gm)].map((m) => m[1]);
    return { text, order };
  });
  const okAll = runs.every(({ text, order }) => text.length <= sk.LIMITS.text && /- many-29: A long description number 29/.test(text) && /more skills not listed here/.test(text) && order.join() === [...order].sort().join());
  const sawBare = runs.some(({ text }) => /^- many-\d\d — /m.test(text));
  check(okAll && sawBare, `past ${sk.LIMITS.text} characters: the most used keep their description, then names only, then left out (said in a last line); the list keeps its order (${runs.map((r) => r.text.length).join('/')} characters)`);
  for (let i = 0; i < 30; i++) fs.rmSync(path.join(RS(work), `many-${String(i).padStart(2, '0')}`), { recursive: true });

  // use_skill
  const u1 = sk.useSkill(work, { name: 'shot' });
  const u2 = sk.useSkill(work, { name: 'shot', file: 'scripts/shot.mjs' });
  const u3 = sk.useSkill(work, { name: 'nope' });
  const u4 = sk.useSkill(work, { name: 'shot', file: '../../.git/config' });
  check(u1.ok && u1.output.includes('The steps of shot.') && u1.output.includes('scripts/shot.mjs') && u2.ok && u2.output.includes('console.log(1)') && !u3.ok && /The skills are: .*shot/.test(u3.output) && !u4.ok, 'use_skill opens SKILL.md or one of the skill\'s own files, and names the skills for an unknown name; a path out of the folder is not opened');

  // telling a use from each harness's tool call
  const skills = list.skills;
  const abs = (rel) => path.join(RS(repo), 'shot', rel);
  const C = (name, args, harness) => us.callSkill({ name, args: JSON.stringify(args) }, { skills, workspace: work, harness });
  const hits = {
    claude: C('Skill', { skill: 'shot' }, 'claude-code'),
    plugin: C('Skill', { skill: 'some-plugin:shot' }, 'claude-code'),
    unknown: C('Skill', { skill: 'treg' }, 'claude-code'),
    codex: C('shell', { command: `cat '${abs('SKILL.md')}'`, cwd: '.' }, 'codex'),
    codexRel: C('shell', { command: `node ../.crunch-code/skills/shot/scripts/shot.mjs --phone` }, 'codex'),
    linked: C('shell', { command: `cat '${path.join(sk.LINKS_ROOT, 'abc-1', '.claude', 'skills', 'my-notes', 'SKILL.md')}'` }, 'codex'),
    acp: C('Read', { path: abs('SKILL.md') }, 'grok'),
    gemini: C('activate_skill', { name: 'my-notes' }, 'gemini'),
    own: C('use_skill', { name: 'shot' }, null),
    none: C('shell', { command: 'npm test' }, 'codex'),
    other: C('Read', { file_path: path.join(repo, 'README.md') }, 'claude-code'),
  };
  check(hits.claude.skill.key === rk('shot') && hits.plugin.skill.key === rk('shot') && hits.unknown.skill.key === 'cli:claude:treg' && hits.unknown.skill.standIn, `Claude Code's Skill tool: a listed name, a plugin's name, a name not listed (a CLI's own skill) (${hits.unknown.skill.key})`);
  check(hits.codex && hits.codex.skill.key === rk('shot') && hits.codex.how === 'path' && hits.codexRel && hits.codexRel.skill.key === rk('shot') && hits.linked && hits.linked.skill.key === 'home:my-notes' && hits.acp && hits.acp.skill.key === rk('shot') && hits.gemini.skill.key === 'home:my-notes' && hits.own.skill.key === rk('shot') && !hits.none && !hits.other, 'Codex (a command naming the folder, absolute, relative or through a folder of links), an ACP read, activate_skill and use_skill are uses; other commands and reads are not');
  check(us.promptSkill('/shot --phone', skills).name === 'shot' && !us.promptSkill('please /shot', skills) && !us.promptSkill('/nope', skills), 'a prompt that starts with /<name> is a use of that skill');

  // the counts: once per turn, the level steps, +N, a move, a removal
  const ufile = path.join(repo, 'usage.json');
  const counts = new us.SkillUsage(ufile);
  const t1 = turnSkills({ workspace: work, harness: 'claude-code', usage: counts });
  const e1 = { name: 'Skill', args: JSON.stringify({ skill: 'shot' }) };
  const e2 = { name: 'Read', args: JSON.stringify({ file_path: abs('SKILL.md') }) };
  const e3 = { name: 'Bash', args: JSON.stringify({ command: 'npm test' }) };
  t1.toolCall(e1);
  t1.toolCall(e2);
  t1.toolCall(e3);
  check(e1.skill && e1.skill.uses === 1 && e1.skill.level === 1 && !e1.skill.again && e2.skill && e2.skill.again && !e3.skill && counts.usesOf(rk('shot')) === 1 && t1.used().length === 1, `one turn: the Skill call and the Read of the same skill count once; the second call carries the card marked "again" (${JSON.stringify(e1.skill)})`);
  for (let i = 0; i < 2; i++) turnSkills({ workspace: work, harness: 'claude-code', usage: counts }).toolCall({ name: 'Skill', args: JSON.stringify({ skill: 'shot' }) });
  const e4 = { name: 'Skill', args: JSON.stringify({ skill: 'shot' }) };
  turnSkills({ workspace: work, harness: 'claude-code', usage: counts }).toolCall(e4);
  check(counts.usesOf(rk('shot')) === 4 && us.levelOf(3) === 2 && us.levelOf(8) === 3 && e4.skill.level === 2 && !e4.skill.levelUp && counts.cardOf(rk('shot')).next === 8, `the level steps (${us.CARD_LEVELS.join(', ')}): 4 uses → LV 2, next at 8 (${JSON.stringify(counts.cardOf(rk('shot')))})`);
  const tp = turnSkills({ workspace: work, harness: 'claude-code', usage: counts });
  // every AI runs a skill called by name (Claude Code itself, the others from server/skills/command.js's words)
  check(tp.prompt('/shot now') && counts.usesOf(rk('shot')) === 5 && turnSkills({ workspace: work, harness: 'codex', usage: counts }).prompt('/shot now') && counts.usesOf(rk('shot')) === 6 && !turnSkills({ workspace: work, harness: 'codex', usage: counts }).prompt('shot now'), 'a /shot prompt counts as a use whatever the AI (Claude Code, Codex …); words without the "/" do not');
  counts.mark(shot, 'fixed', { by: 'smith', plus: true });
  counts.mark(shot, 'edited', { by: 'user' });
  check(counts.cardOf(rk('shot')).plus === 1 && counts.cardOf(rk('shot')).history.map((x) => x.what).join() === 'fixed,edited' && JSON.parse(fs.readFileSync(ufile, 'utf8')).skills[rk('shot')].uses === 6, 'an AI fix is +1, a hand edit only a line in the history; the counts are on disk');

  // the GUILD's edits (in the real usage file: the API module uses it)
  const bad = (() => {
    try {
      api.writeItem(work, rk('shot'), '---\nname: other\ndescription: x\n---\n');
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  const noDesc = (() => {
    try {
      api.checkSkillText('shot', '---\nname: shot\n---\n');
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  const w = api.writeItem(work, rk('shot'), skillMd('shot', 'Take screenshots, written by hand.'));
  check(bad === 'err.skills.nameMismatch' && noDesc === 'err.skills.noDescription' && w.text.includes('written by hand') && w.skill.card.history.some((x) => x.what === 'edited' && x.by === 'user'), `a hand edit is checked (name = folder, a description) and kept in the history (${bad}, ${noDesc})`);
  const ro = (() => {
    try {
      api.writeItem(work, `agents:${path.resolve(repo).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']()}:codex-one`, skillMd('codex-one', 'x'));
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  const roClaude = (() => {
    try {
      api.removeItem(work, `claude:${kp(repo)}:claude-only`);
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  const f1 = api.readFile(work, rk('shot'), 'scripts/blob.bin');
  check(ro === 'err.skills.readOnly' && roClaude === 'err.skills.readOnly' && fs.existsSync(path.join(repo, '.claude', 'skills', 'claude-only', 'SKILL.md')) && f1.binary === true && api.readFile(work, rk('shot'), 'scripts/shot.mjs').text === 'console.log(1)\n', 'Codex\'s and Claude Code\'s places are read only; a binary file is not shown, a script is');
  const moved = api.moveItem(work, rk('app-only', work), 'home');
  const after = sk.listSkills(work, { cli: false });
  check(moved.key === 'home:app-only' && after.skills.some((s) => s.key === 'home:app-only') && fs.existsSync(path.join(sk.SKILLS_DIR, 'app-only', 'SKILL.md')) && !fs.existsSync(path.join(RS(work), 'app-only')), `a skill moved to home is in DATA_DIR/skills and gone from the repo (${moved.key})`);
  const back = api.moveItem(work, 'home:app-only', 'repo');
  check(back.key === rk('app-only') && fs.existsSync(path.join(RS(repo), 'app-only', 'SKILL.md')), `moved back to the repository: its .crunch-code/skills (${back.key})`);
  api.moveItem(work, back.key, 'home');
  const dup = (() => {
    try {
      api.moveItem(work, 'home:shot', 'repo');
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  api.removeItem(work, 'home:app-only');
  check(dup === 'err.skills.exists' && !fs.existsSync(path.join(sk.HOME_SKILLS, 'app-only')), `a move onto a name that is there is refused; a removal takes the folder away (${dup})`);
  const deck = api.deckOf(work, { harnesses: { snapshot: () => [{ id: 'claude-code', label: 'Claude Code', installed: true, loggedIn: true }], caps: () => ({ skills: 'claude' }) } });
  check(deck.skills.some((s) => s.name === 'shot' && s.place === 'repo' && s.editable && s.card && s.given) && deck.skills.some((s) => s.key === 'home:shot' && s.given === false) && deck.harnesses[0].skills === 'claude' && deck.same.shot && deck.same.shot.length === 2 && deck.homeDir === sk.SKILLS_DIR.replace(/\\/g, '/'), 'the deck: skills with their cards, which one of a name is handed over, how each harness gets them, where your own skills are');

  // harnesses say how they take skills
  const { HarnessRegistry } = await import('../../server/harness/index.js');
  const hr = new HarnessRegistry();
  check(hr.caps('claude-code').skills === 'claude' && hr.caps('codex').skills === 'roots' && hr.caps('grok').skills === 'text' && hr.caps('gemini').skills === 'text', 'CAPS.skills: Claude Code reads them, Codex takes folders, the ACP agents get words');

  // the data folder is decided by places, not by the words ".crunch-code": the repository's own .crunch-code/ is an
  // ordinary folder; DATA_DIR/skills is read and run like the work folder; the rest of the data folder (and the
  // default ~/.crunch-code of the person, when this server keeps its data elsewhere) asks
  const tools = await import('../../server/tools.js');
  const { DATA_DIR } = await import('../../server/settings.js');
  const dataCases = [
    ['cat .crunch-code/rules.md', repo, false],
    ['cat .crunch-code/prohibitions.json && node .crunch-code/skills/shot/scripts/shot.mjs', work, false],
    [`node ${path.join(sk.HOME_SKILLS, 'my-notes', 'scripts', 'x.mjs')}`, repo, false],
    [`cat "${path.join(sk.SKILLS_DIR, 'usage.json')}"`, repo, false],
    [`cat ${path.join(DATA_DIR, 'config.json')}`, repo, true],
    ['cat ~/.crunch-code/config.json', repo, true],
    ['cat $D/.crunch-code/config.json', repo, true],
    ['cat .crunch-code/config.json', os.homedir(), true],
    [`cd ${sk.SKILLS_DIR} && cat ../config.json`, repo, true],
    ['type %USERPROFILE%\\.crunch-code\\config.json', repo, true],
    ['cat ~/.crunch*/config.json', repo, true],
    // the name in code, joined to the home folder, or after a cd to the home folder: asks
    ["node -e \"console.log(require('fs').readFileSync(require('os').homedir()+'/.crunch-code/settings.json','utf8'))\"", repo, true],
    ["node -e \"const p=require('path').join(require('os').homedir(),'.crunch-code','settings.json')\"", repo, true],
    ["python -c \"import os; print(open(os.path.join(os.path.expanduser('~'), '.crunch-code', 'settings.json')).read())\"", repo, true],
    ["$p = [Environment]::GetFolderPath('UserProfile'); Get-Content ($p + '/.crunch-code/settings.json')", repo, true],
    ["Get-Content (Join-Path $HOME '.crunch-code/settings.json')", repo, true],
    ['Get-Content (Join-Path ~ .crunch-code/settings.json)', repo, true],
    ['cd && cat .crunch-code/settings.json', repo, true],
    ['cd; cat .crunch-code/settings.json', repo, true],
    ['cd ~ && cat .crunch-code/settings.json', repo, true],
    ['sh -c "cat ~/.crunch-code/settings.json"', repo, true],
    [`node -e "require('fs').readFileSync('${path.join(DATA_DIR, 'config.json').replace(/\\/g, '/')}')"`, repo, true],
    // the repository's own .crunch-code/ named as a plain path: passes
    ['node .crunch-code/skills/x/run.mjs', repo, false],
    ['ls .crunch-code/skills/* && git mv .crunch .crunch-code', repo, false],
    ['git commit -m "Read the rules from .crunch-code/ (was .crunch/)"', repo, false],
    ['cd app && cat ../.crunch-code/rules.md', repo, false],
    ['node -e "console.log(1+2)"', repo, false],
    // a glob inside an exception (a worker's worktree, the skills) passes; one that can reach the rest asks
    ['ls src/*.js && grep -n x web/js/*.js', path.join(DATA_DIR, 'worktrees', 'r1', 't1'), false],
    [`ls ${path.join(sk.SKILLS_DIR, '*', 'SKILL.md').replace(/\\/g, '/')}`, repo, false],
    [`cat ${path.join(DATA_DIR, 's*', 'x').replace(/\\/g, '/')}`, repo, true],
    [`cat ${path.join(DATA_DIR, 'worktrees').replace(/\\/g, '/')}/../*.json`, repo, true],
    ['cat ../../../*.json', path.join(DATA_DIR, 'worktrees', 'r1', 't1'), true],
  ];
  const dataWrong = dataCases.filter(([c, cwd, want]) => tools.touchesDataDir(c, cwd) !== want).map(([c]) => c);
  check(!dataWrong.length && tools.DEFAULT_DATA_DIR === path.join(os.homedir(), '.crunch-code'), `the data folder: the repository's .crunch-code/ and DATA_DIR/skills pass; the saved keys (by path, ~, a variable, a relative path from home, climbing out, a glob, a cd with no folder, the name in code or joined to the home folder) ask (wrong: ${dataWrong.join(' | ') || 'none'})`);

  // our own loop: the listing reminder once, again only when it changes; GRIMOIRE's tool list has use_skill
  const prompt = await import('../../server/prompt.js');
  const c1 = prompt.contextUpdate([], work);
  const msgs = [...c1.add, { role: 'user', content: 'hi' }];
  const c2 = prompt.contextUpdate(msgs, work);
  check(c1.add.some((m) => m._kind === 'skills' && /use_skill/.test(m.content) && /- shot: /.test(m.content)) && c1.event.skills.status === 'loaded' && !c2.add.some((m) => m._kind === 'skills') && prompt.inspect({ workspace: work }).tools.list.some((t) => t.name === 'use_skill'), 'our own loop reads the skills listing once (and use_skill is in its tools)');

  // scripts/shot.mjs: its options
  const { parseArgs } = await import('../shot.mjs');
  const o = parseArgs(['--phone', '--desk', '--size', '1280x800', '--query', '?guild=skills', '--click', '#a', '--click', '#b', '--lang', 'en']);
  const err = (a) => {
    try {
      parseArgs(a);
      return '';
    } catch (e) {
      return e.message;
    }
  };
  check(o.sizes.map((s) => s.label).join() === 'phone,desk,1280x800' && o.query === 'guild=skills' && o.clicks.length === 2 && o.port === 3944 && parseArgs([]).sizes[0].label === 'desk' && /unknown option/.test(err(['--bogus'])) && /--size/.test(err(['--size', 'big'])) && /--lang/.test(err(['--lang', 'fr'])), `npm run shot: sizes, query, clicks, port 3944 by default; bad options are refused (${o.sizes.map((s) => s.label)})`);

  fs.rmSync(testPath(path.join(sk.HOME_SKILLS, 'my-notes')), { recursive: true, force: true });
  fs.rmSync(testPath(path.join(sk.HOME_SKILLS, 'shot')), { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
  await skillsGuardChecks({ check });
  await skillsCandidateChecks({ check });
  await skillsMoveChecks({ check });
  await skillsSmithChecks({ check });
  await skillsSlashChecks({ check });
  // CRUNCH_SCRATCH (12-07): the session's scratch folder (op.vars) is no place of the home skills: a log written there
  // passes. Up from it into the home skills (…/../../skills) hits, also when the command names no folder itself
  {
    const { skillsHomeWrite } = await import('../../server/skills/guard.js');
    const { scratchDirOf } = await import('../../server/tools.js');
    const sc = scratchDirOf('abcdef012345');
    const op = (command, dialect = 'posix', vars = { CRUNCH_SCRATCH: sc }) => ({ kind: 'command', command, dialect, cwd: os.tmpdir(), ...(vars ? { vars } : {}) });
    const pass = [op('node scripts/check.js > "$CRUNCH_SCRATCH/check6.log" 2>&1; node ~/.crunch-code/skills/mark/scripts/x.mjs'), op('Set-Content -Path "$env:CRUNCH_SCRATCH\\a.log" -Value x', 'both'), op('echo x > "$CRUNCH_SCRATCH/../bbbbbbbbbbbb/x.log"')].filter((o) => skillsHomeWrite(o));
    const stop = [op('echo x > "$CRUNCH_SCRATCH/../../skills/my-skill/SKILL.md"'), op('Set-Content -Path "$env:CRUNCH_SCRATCH\\..\\..\\skills\\my-skill\\SKILL.md" -Value x', 'both')].filter((o) => !skillsHomeWrite(o));
    check(!pass.length && !stop.length, `the home skills: a write in the session's scratch (CRUNCH_SCRATCH) passes; up from it into the home skills hits (false: ${pass.map((o) => o.command.slice(0, 60)).join(' | ') || 'none'}; missed: ${stop.map((o) => o.command.slice(0, 60)).join(' | ') || 'none'})`);
  }
  // the recorded warnings of the home skills (scripts/lib/warnings-corpus.json, scripts/lib/warnings-checks.mjs)
  await warningCorpusChecks({ check, which: 'skills' });
}

// ── /<name>: a skill called by name, written for each AI (server/skills/command.js) ──
async function skillsSlashChecks({ check }) {
  const cmd = await import('../../server/skills/command.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-slash-'));
  const mk = (name, extra = {}) => {
    const d = path.join(dir, name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} test\n---\n\n# ${name}\n\nStep one of ${name}.\n`);
    return { key: `${extra.place || 'repo'}:x:${name}`, name, place: 'repo', where: null, dir: d, file: path.join(d, 'SKILL.md'), userInvocable: true, modelInvocation: true, problems: [], ...extra };
  };
  const list = {
    skills: [
      mk('shot'),
      mk('only-me', { place: 'home', key: 'home:only-me', modelInvocation: false }), // the AI may not start it itself: not given
      mk('hidden', { userInvocable: false }),
      mk('cc-own', { place: 'claude', key: 'claude:x:cc-own' }),
      mk('shot', { place: 'agents', key: 'agents:x:shot' }), // the same name later: the first one wins
    ],
  };
  const p = (content, caps) => cmd.skillPrompt(content, { workspace: dir, caps, list });
  const textOf = (c) => (typeof c === 'string' ? c : c.filter((x) => x.type === 'text').map((x) => x.text).join('\n'));
  const parsed = cmd.slashSkill('/shot take the phone screen', list);
  check(parsed && parsed.skill.key === 'repo:x:shot' && parsed.rest === 'take the phone screen' && cmd.slashSkill('/shot', list).rest === '' && !cmd.slashSkill('/hidden go', list) && !cmd.slashSkill('please /shot', list) && !cmd.slashSkill('/compact', list) && cmd.callableSkills(list).map((s) => s.name).join() === 'shot,only-me,cc-own',
    `/<name>: the first skill of the name, the words after it; not a skill with user-invocable: false, nor "/" later in the text, nor a name that is no skill (${cmd.callableSkills(list).map((s) => s.name).join()})`);
  const claudeSeen = p('/cc-own check it', 'claude');
  const claudeGiven = p('/shot', 'claude');
  const claudeNot = p('/only-me now', 'claude');
  check(claudeSeen.content === '/cc-own check it' && claudeGiven.content === '/shot' && textOf(claudeNot.content).includes('Use the skill "only-me"') && textOf(claudeNot.content).includes('only-me/SKILL.md') && textOf(claudeNot.content).endsWith('now'),
    'Claude Code: a skill it sees goes as typed (/<name>, it runs it itself); one it is not given gets the words with the path of its SKILL.md');
  const codex = p([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: '/shot the login page' }], 'roots');
  check(codex.call && codex.call.name === 'shot' && codex.call.path.endsWith(path.join('shot', 'SKILL.md')) && codex.content[0].type === 'image_url' && textOf(codex.content).includes('Use the skill "shot"') && textOf(codex.content).endsWith('the login page'),
    "Codex: the skill as its own input item (name and SKILL.md's path), the words, and the picture beside them");
  const acp = p('/shot', 'text');
  check(textOf(acp.content).includes('shot/SKILL.md') && textOf(acp.content).includes('Nothing more was asked') && !acp.call, 'Gemini CLI / Grok: the words with the path of its SKILL.md (and what to do when nothing more was asked)');
  const loopGiven = p('/shot go', 'tool');
  const loopNot = p('/only-me go', 'tool');
  check(textOf(loopGiven.content).includes('use_skill') && !textOf(loopGiven.content).includes('<skill') && textOf(loopNot.content).includes('<skill name="only-me">') && textOf(loopNot.content).includes('Step one of only-me.'),
    'our own loop: use_skill for a skill it is given; SKILL.md inline for one use_skill does not open');
  check(p('just words', 'roots').content === 'just words' && !p('just words', 'roots').call && p('/compact', 'claude').content === '/compact', 'a prompt with no skill named goes as it is (Claude Code\'s own /compact too)');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── the old places: <repo>/.crunch/ → <repo>/.crunch-code/, DATA_DIR/skills/home/.claude/skills → DATA_DIR/skills ──
async function skillsMoveChecks({ check }) {
  const pr = await import('../../server/prohibitions.js');
  const sk = await import('../../server/skills/index.js');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-move-'));
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(path.join(repo, '.crunch'));
  // the bytes as they were (a CRLF and a key order the writer would not use) and a workflows folder already there
  const oldText = '{\r\n  "version": 1,\r\n  "sources": [ { "file": "AGENTS.md", "sha256": "abcdef12", "size": 3 } ],\r\n  "items": [ { "id": "p-aaaaaa", "text": "git add -A を使わない", "enabled": true, "commands": ["git add -A"], "paths": [] } ]\r\n}\r\n';
  fs.writeFileSync(path.join(repo, '.crunch', 'prohibitions.json'), oldText);
  fs.writeFileSync(path.join(repo, '.crunch', 'rules.md'), '# ルール\n\n- 3943 番で確かめる\n');
  fs.mkdirSync(path.join(repo, '.crunch-code', 'workflows'), { recursive: true });
  pr.forgetMigrated();
  const view = pr.loadProhibitions(repo);
  const rules = pr.readRules(repo);
  check(view.items.length === 1 && view.items[0].id === 'p-aaaaaa' && view.sources[0].sha256 === 'abcdef12' && rules.text.includes('3943') && fs.readFileSync(path.join(repo, '.crunch-code', 'prohibitions.json'), 'utf8') === oldText && fs.existsSync(path.join(repo, '.crunch-code', 'rules.md')) && !fs.existsSync(path.join(repo, '.crunch')) && fs.existsSync(path.join(repo, '.crunch-code', 'workflows')), `the old .crunch/: moved to .crunch-code/ the first time it is read, the bytes unchanged (sources, items), next to the workflows folder; .crunch/ goes when empty`);
  // a repository that has both: the new file wins and the old one stays where it is
  const both = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-move-'));
  fs.mkdirSync(path.join(both, '.git'));
  fs.mkdirSync(path.join(both, '.crunch'));
  fs.mkdirSync(path.join(both, '.crunch-code'));
  fs.writeFileSync(path.join(both, '.crunch', 'prohibitions.json'), '{"version":1,"items":[]}');
  fs.writeFileSync(path.join(both, '.crunch-code', 'prohibitions.json'), '{"version":1,"items":[{"id":"p-bbbbbb","text":"new one","commands":["rm -rf dist"],"paths":[]}]}');
  check(pr.loadProhibitions(both).items[0].id === 'p-bbbbbb' && fs.existsSync(path.join(both, '.crunch', 'prohibitions.json')), 'both places: .crunch-code/ is read, the old file is not overwritten or removed');
  check(pr.BUILTINS[0].paths.includes('.crunch-code/prohibitions.json') && pr.BUILTINS[0].paths.includes('.crunch/prohibitions.json') && /\.crunch-code\/prohibitions\.json/.test(pr.BUILTINS[0].text), 'the built-in prohibition covers the prohibitions file in .crunch-code/ (and in the old .crunch/)');
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(both, { recursive: true, force: true });

  // the person's own skills in the old place
  const oldHome = path.join(sk.SKILLS_DIR, 'home', '.claude', 'skills');
  makeSkill(oldHome, 'old-one', 'An own skill in the old place.', { files: { 'scripts/a.mjs': 'console.log(1)\n' } });
  makeSkill(oldHome, 'kept', 'Already in the new place too.');
  makeSkill(sk.SKILLS_DIR, 'kept', 'The new place wins.');
  sk.forgetHomeMoved();
  const moved = sk.migrateHome();
  const list = sk.listSkills(os.tmpdir(), { cli: false });
  check(moved.join() === 'old-one' && fs.existsSync(path.join(sk.SKILLS_DIR, 'old-one', 'scripts', 'a.mjs')) && !fs.existsSync(path.join(oldHome, 'old-one')) && fs.existsSync(path.join(oldHome, 'kept')) && list.skills.some((s) => s.key === 'home:old-one') && list.skills.find((s) => s.key === 'home:kept').description === 'The new place wins.', `your own skills move from skills/home/.claude/skills to skills/ (a name already there stays in the old place) (${moved})`);
  fs.rmSync(testPath(path.join(sk.SKILLS_DIR, 'home')), { recursive: true, force: true });
  fs.rmSync(testPath(path.join(sk.SKILLS_DIR, 'old-one')), { recursive: true, force: true });
  fs.rmSync(testPath(path.join(sk.SKILLS_DIR, 'kept')), { recursive: true, force: true });
}

// ── the home skills: reading and running pass, writing / removing / renaming is the built-in prohibition ──
async function skillsGuardChecks({ check }) {
  const sk = await import('../../server/skills/index.js');
  const { skillsHomeWrite } = await import('../../server/skills/guard.js');
  const ap = await import('../../server/approvals.js');
  const d = path.join(sk.HOME_SKILLS, 'my-home');
  const fwd = d.replace(/\\/g, '/');
  const cases = [
    [`rm -rf "${d}"`, 'posix', true],
    [`node "${path.join(d, 'scripts', 'run.mjs')}" --phone`, 'posix', false],
    [`Remove-Item -Recurse "${d}"`, 'both', true],
    [`cd ${fwd} && node scripts/a.mjs`, 'posix', false],
    [`cd ${fwd} && echo x > out.txt`, 'posix', true],
    [`cat "${path.join(d, 'SKILL.md')}"`, 'posix', false],
    [`mv ${fwd} ${fwd}-old`, 'posix', true],
    [`cp a.mjs ${fwd}/scripts/`, 'posix', true],
    [`node -e "require('fs').writeFileSync('${fwd}/x','1')"`, 'posix', true],
    [`npx tsx ${fwd}/scripts/a.ts`, 'posix', false],
    [`del "${path.join(d, 'SKILL.md')}"`, 'cmd', true],
    [`type "${path.join(d, 'SKILL.md')}"`, 'cmd', false],
    ['npm test', 'posix', false],
  ];
  const wrong = cases.filter(([c, dl, want]) => !!skillsHomeWrite({ kind: 'command', command: c, dialect: dl, cwd: os.tmpdir() }) !== want).map(([c]) => c.slice(0, 60));
  check(!wrong.length, `the home skills: writing, removing, moving and code that names the folder are writes; reading, running a script and cd are not (wrong: ${wrong.join(' | ') || 'none'})`);
  // a variable that holds the folder, code that only reads it, a program in front: reading, listing and running a
  // script are still not writes (two of these stopped sessions on 2026-12-04); a write through a variable, a command's
  // output, xargs, a loop or code that writes still is
  const L = sk.LINKS_ROOT.replace(/\\/g, '/');
  const notWrites = [
    `timeout 300 node scripts/simulate.js 2>&1 | tail -1; node scripts/i18n-check.js 2>&1 | tail -1; S=$(ls -d ${L}/50373ce7c241-*/.claude/skills/ui-emoji-audit/scripts/emoji-audit.mjs 2>/dev/null | head -1); for m in web locales; do node "$S" $m 2>&1 | grep "TOTAL"; done`,
    `git status --short web/js/screen.js; git log --oneline -1; S=$(node -e "console.log(require('fs').realpathSync('${L}/7205157d3731-mx7e85hj-af4a3f/.claude/skills/perf-before-after/scripts'))"); echo $S; node "$S/make-before.mjs" --out /tmp/scratch/before 2>&1 | tail -3`,
    `ls ${fwd}`,
    `realpath ${L}/abc/.claude/skills/my-home`,
    `S=${fwd}; node "$S/scripts/run.mjs"`,
    `S=$(ls -d ${fwd}/scripts/run.mjs); timeout 60 node "$S" web`,
    `S=$(ls -d ${fwd}); grep -r foo "$S"`,
    `for f in ${fwd}/*.md; do head -3 "$f"; done`,
    `node -e "console.log(require('fs').readFileSync('${fwd}/SKILL.md','utf8'))"`,
    `python -c "print(open('${fwd}/SKILL.md').read())"`,
    `$S = Resolve-Path ${fwd}; node "$S/scripts/run.mjs"`,
    `cp ${fwd}/SKILL.md /tmp/copy.md`,
  ];
  const writes = [
    `S=${fwd}; rm -rf "$S"`,
    `S=${fwd}; echo hi > "$S/SKILL.md"`,
    `S=$(realpath ${L}/a/.claude/skills/my-home); cp new.md "$S/SKILL.md"`,
    `S=${fwd}; node "$S/scripts/run.mjs" --out "$S/out"`,
    `ls ${fwd} | while read f; do rm -rf "$f"; done`,
    `ls -d ${fwd}/* | xargs rm -rf`,
    `rm -rf "$(ls -d ${fwd})"`,
    `for f in ${fwd}/*; do rm -rf "$f"; done`,
    `S=${fwd} node -e "require('fs').rmSync(process.env.S,{recursive:true})"`,
    `c="rm -rf ${fwd}"; $c`,
    `cd ${fwd} && node -e "require('fs').writeFileSync('a','1')"`,
    `python -c "import shutil; shutil.rmtree('${fwd}')"`,
    `python -c "open('${fwd}/SKILL.md','w').write('x')"`,
    `node -e "require('child_process').execSync('rm -rf ${fwd}')"`,
    `$S = '${fwd}'; Remove-Item -Recurse $S`,
    `sed -i 's/a/b/' ${fwd}/SKILL.md`,
  ];
  const as = (c) => !!skillsHomeWrite({ kind: 'command', command: c, dialect: 'both', cwd: os.tmpdir() });
  const wronglyHit = notWrites.filter(as).map((c) => c.slice(0, 70));
  const missed = writes.filter((c) => !as(c)).map((c) => c.slice(0, 70));
  check(!wronglyHit.length && !missed.length, `the home skills through a variable, a loop, xargs, a command's output and code: reading and running are not writes, writing is (wrongly asked: ${wronglyHit.join(' | ') || 'none'}; missed: ${missed.join(' | ') || 'none'})`);
  // a folder with the data folder's name somewhere else (a repository's own .crunch-code/skills): running its script
  // or naming it in full does not make a value decided when the command runs ("$T", "$(mktemp -d)") a write; a
  // relative path, cd, Git Bash's /c/… or a program in front that reaches the home folder still is (five commands
  // stopped sessions on 2026-12-03)
  const dataName = path.basename(path.dirname(sk.SKILLS_DIR));
  const repoNext = path.join(path.dirname(path.dirname(sk.SKILLS_DIR)), 'some-repo'); // a repository next to the data folder
  const G = (process.platform === 'win32' ? path.dirname(sk.SKILLS_DIR).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, l) => `/${l.toLowerCase()}`) : path.dirname(sk.SKILLS_DIR)); // as Git Bash writes it
  const repoScript = `${dataName}/skills/test-server-scenario/scripts/scenario.mjs`;
  const repoReads = [
    `S=${G}/scratch/c79; timeout 240 node ${repoScript} --root $S/head-copy --check $S/rotate-check.mjs 2>&1 | grep "passed\\|failed"; timeout 240 node ${repoScript} --check $S/rotate-check.mjs 2>&1 | tail -12`,
    `S=${G}/skill-links/a-b-c/.claude/skills/screen-check/scripts/studio-shot.mjs; ls "$S"; timeout 400 node "$S" --out ${G}/scratch/s1/shots --char x -- --phone; echo "exit=$?"`,
    `R=$(node -e "console.log(require('fs').realpathSync('${L}/a-b-c/.claude/skills/screen-check/scripts/studio-shot.mjs'))"); timeout 400 node "$R" --out "${G}/scratch/s1" 2>&1 | tail -8`,
    `timeout 240 node ${repoScript} --check $SCRATCH/rotate-check.mjs 2>&1 | tail -12`,
    `node scripts/check.js 2>&1 | grep -v "^ok " | head -3; node ${repoScript} --out "$(mktemp -d)"`,
    `node ${repoNext.replace(/\\/g, '/')}/${repoScript} --out "$OUT"`,
    `timeout 60 node ${fwd}/scripts/run.mjs --phone`,
  ];
  const repoWrites = [
    `rm -rf ../${dataName}/skills/x`,
    `cd .. && rm -rf ${dataName}/skills/x`,
    `S=${dataName}/skills/x; cd ..; rm -rf "$S"`,
    `cd "$X" && rm -rf ${dataName}/skills/x`,
    `S=${G}/skills/x; rm -rf "$S"`,
    `S=${G}/skill-links/a/.claude/skills/x/scripts/a.mjs; timeout 60 node "$S" --out "$(dirname "$S")/out"`,
    `S=${dataName}/skills/x; Join-Path $HOME $S | Remove-Item -Recurse`,
    `timeout 60 node a.mjs > ${fwd}/out.txt`,
    `node -e "console.log(require('path').join(require('os').homedir(), '${dataName}/skills/x'))" > /tmp/p; rm -rf "$(cat /tmp/p)"`,
  ];
  // 2026-12-04: PowerShell through Claude Code (read like sh), the repository's own skills given to git status, $( )
  // that names nothing, a relative path in a variable; and what still writes: a heredoc a shell or a program reads,
  // $_ given to Remove-Item, iex, a relative read next to a $HOME write, rm of a heredoc's text
  const W = path.dirname(sk.SKILLS_DIR); // the data folder with \ on Windows
  const posixReads = [
    `$s = '${W}\\skill-links\\a-b-c\\.claude\\skills\\wsl-linux-ci-repro\\scripts\\wsl-ci.mjs'; if (-not (Test-Path $s)) { $s = (Get-ChildItem -Recurse ${W}\\skill-links -Filter wsl-ci.mjs -ErrorAction SilentlyContinue | Select-Object -First 1).FullName }; $s; node $s copy 2>&1 | Select-Object -Last 2; node $s push scripts/kernel-release.mjs 2>&1 | Select-Object -Last 2`,
    `git log -12 --format='%h %ci %s' && git status --short server/ ${dataName}/skills/skill-guard-probe/ && powershell.exe -NoProfile -Command "Get-NetTCPConnection -LocalPort 3939 -State Listen | ForEach-Object { (Get-Process -Id \\$_.OwningProcess).StartTime }"`,
    `$s = '${W}\\skill-links\\a-b-c\\.claude\\skills\\wsl-linux-ci-repro\\scripts\\wsl-ci.mjs'; $files = @(git status --porcelain | Where-Object { $_ -notmatch '^D' } | ForEach-Object { $_.Substring(3) }); node $s push @files 2>&1 | Select-Object -Last 5`,
    `S="${G}/skill-links/a-b-c/.claude/skills/wsl-linux-ci-repro/scripts/wsl-ci.mjs"; node "$S" run ${G}/scratch/s1/probe.mjs -- /home/$(wsl.exe -e bash -lc 'whoami' | tr -d '\\r')/crunch-ci/x.js 2>&1 | tail -8`,
    `cat ${dataName}/skills/x/SKILL.md 2>$null; Get-ChildItem ${dataName}/skills | ForEach-Object { $_.Name }`,
    `S=${dataName}/skills/test-server-scenario/scripts; node $S/scenario.mjs --check $S/checks/rotate.mjs`,
  ];
  repoWrites.push(
    `bash <<'EOF'\nrm -rf ${fwd}\nEOF`,
    `cat <<'EOF' | sh\nrm -rf ${fwd}\nEOF`,
    `python - <<'EOF'\nimport shutil; shutil.rmtree('${fwd}')\nEOF`,
    `Get-ChildItem ${path.dirname(fwd)} | ForEach-Object { Remove-Item -Recurse $_ }`,
    `$c = 'rm -rf ${fwd}'; iex $c`,
    `git status ${dataName}/skills; rm -rf "$HOME/${dataName}/skills/x"`,
    `rm -rf "$(cat <<EOF\n../${dataName}/skills/x\nEOF\n)"`,
  );
  const fromRepo = (c, dialect = 'both') => !!skillsHomeWrite({ kind: 'command', command: c, dialect, cwd: repoNext });
  const repoHit = [...repoReads.filter((c) => fromRepo(c)), ...posixReads.filter((c) => fromRepo(c, 'posix'))].map((c) => c.slice(0, 70));
  const repoMissed = [...repoWrites.filter((c) => !fromRepo(c)), ...repoWrites.filter((c) => !fromRepo(c, 'posix'))].map((c) => c.slice(0, 70));
  check(!repoHit.length && !repoMissed.length, `a repository's own skills folder: running its script with a value decided at run time is not a write; a path that reaches the home folder is (wrongly asked: ${repoHit.join(' | ') || 'none'}; missed: ${repoMissed.join(' | ') || 'none'})`);
  // 2026-12-05 (two commands stopped sessions): a skill's script run through skill-links next to a program held in a
  // variable whose value is one path with a variable in it (A="$LOCALAPPDATA/agy/bin/agy.exe"; "$A" --version), and
  // PowerShell's foreach over the repository's own skills' scripts ('a','b' is read as the one word a,b), are not
  // writes; such a program given the home folder, and a write in skills or through skill-links, still are
  const reads05 = [
    `S=${L}/abc-1/.claude/skills/binary-string-dig; A="$LOCALAPPDATA/agy/bin/agy.exe"; "$A" --version 2>&1 | head -2; node $S/scripts/dig.mjs hits "$A" generate_image --max 2 2>&1 | head -40`,
    `agy --version; node ${L}/abc-1/.claude/skills/binary-string-dig/scripts/dig.mjs hits agy.exe generate_image --max 2`,
    `A="$LOCALAPPDATA/agy/bin/agy.exe"; "$A" --version; node ${L}/abc-1/.claude/skills/binary-string-dig/scripts/dig.mjs hits "$A" x`,
    `node scripts/check.js 2>&1 | Select-String -Pattern '^(?!ok )' | Select-Object -First 20; foreach ($f in '${dataName}/skills/screen-check/scripts/dom-compare.mjs','${dataName}/skills/lan-signin-check/scripts/lan-signin.mjs') { node --check $f; "checked $f exit $LASTEXITCODE" }`,
    `cat ${fwd}/SKILL.md; ls ${fwd}`,
  ];
  const writes05 = [
    `A="$LOCALAPPDATA/tools/rm.exe"; "$A" -rf ${fwd}`,
    `S=${fwd}; A="$LOCALAPPDATA/tools/rm.exe"; "$A" -rf "$S"`,
    `S=${fwd}; A="$X"; "$A" "$S"`,
    `rm -rf ${L}/abc-1/.claude/skills/my-home`,
    `mv ${fwd} ${fwd}-old`,
    `echo hi > ${fwd}/SKILL.md`,
  ];
  const hit05 = reads05.filter((c) => fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
  const missed05 = writes05.filter((c) => !fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
  check(!hit05.length && !missed05.length, `a program in a variable that is one path, and PowerShell's foreach over a repository's skill scripts, are not writes; a write in the home skills or through skill-links still is (wrongly asked: ${hit05.join(' | ') || 'none'}; missed: ${missed05.join(' | ') || 'none'})`);
  // 2026-12-05 (a command stopped a session): cd to a variable this command gave one plain value (S=…/scratch/x;
  // cd $S/g1/after) is followed, so the relative paths after it (mkdir -p ../shots-after) and the repository's own
  // skills given relatively before it (DC=.crunch-code/skills/…) are placed. cd into the home skills (~, Git Bash's
  // /c/…, a variable given it) and a write there still are writes; a variable whose value is not sure still asks
  const repoNextG = process.platform === 'win32' ? repoNext.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, l) => `/${l.toLowerCase()}`) : repoNext;
  const reads05b = [
    `S=${G}/scratch/7aa788e4d27b && export CRUNCH_BROWSER_PROFILES=$S/profiles && DC=${dataName}/skills/screen-check/scripts/dom-compare.mjs && for v in "desk ja" "phone en"; do set -- $v; node $DC --check $S/g1/check-workflows.mjs --before $S/g1/before --root $S/g1/after --$1 --lang $2 > $S/g1/dom-$1-$2.log 2>&1; echo "dom $1 $2 exit $? changed=$(grep -c CHANGED $S/g1/dom-$1-$2.log) same=$(grep -c '  same' $S/g1/dom-$1-$2.log)"; done; cd $S/g1/after && SK=${repoNextG}/${dataName}/skills/screen-check/scripts && mkdir -p ../shots-after && for L in ja en; do node $SK/isolated-shot.mjs ../shots-after -- --desk --phone --lang $L --port 3951 > ../shots-after/shot-$L.log 2>&1; echo "shot $L exit $?"; done; node scripts/simulate.js --coverage > ../sim-cov-after.log 2>&1; grep -A2 "Arena coverage" ../sim-cov-after.log`,
    `S=${G}/scratch/x; node ${dataName}/skills/a/b.mjs; cd "\${S}/out" && mkdir -p ../logs`,
    `S=${G}/scratch/x; node ${dataName}/skills/a/b.mjs; (cd $S && mkdir -p new)`,
    `cd ${repoNextG} && S=${G}/scratch/x && DC=${dataName}/skills/a/b.mjs && node $DC && cd $S && mkdir -p ../logs`,
  ];
  const writes05b = [
    `cd ~/${dataName}/skills/x && rm -rf ../y`,
    `cd ~/${dataName}/skills && mkdir new`,
    `cd ${G}/skills && mkdir new`,
    `S=${G}/skills; cd $S && mkdir new`,
    `S=~/${dataName}/skills/x; cd $S/.. && rm -rf y`,
    `S=${G}/scratch; read S; cd $S && rm -rf ${dataName}/skills/x`,
    `S=${G}/scratch; cd $S && rm -rf ${dataName}/skills/x; S=${G}`,
    `S=${G}/scratch cd $S && rm -rf ${dataName}/skills/x`,
    `S=${G}/scratch; cd \${S:-~} && rm -rf ${dataName}/skills/x`,
    `bash -c 'S=/tmp/x'; cd $S && rm -rf ${dataName}/skills/x`,
    // an assignment that may not run: cd $S then goes to the home folder
    `false && S=${G}/scratch; cd $S && rm -rf ${dataName}/skills/x`,
    `if [ -d x ]; then S=${G}/scratch; fi; cd $S && rm -rf ${dataName}/skills/x`,
    `S=${G}/scratch | cat; cd $S && rm -rf ${dataName}/skills/x`,
  ];
  // ~ is the data folder's parent here, as ~/.crunch-code is the data folder on a person's PC (set and put back
  // with nothing else running in between)
  const homeWas = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  let hit05b;
  let missed05b;
  try {
    process.env.HOME = path.dirname(path.dirname(sk.SKILLS_DIR));
    process.env.USERPROFILE = process.env.HOME;
    hit05b = reads05b.filter((c) => fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
    missed05b = [...writes05b.filter((c) => !fromRepo(c, 'posix')), ...writes05b.filter((c) => !fromRepo(c))].map((c) => c.slice(0, 70));
  } finally {
    for (const [k, v] of Object.entries(homeWas)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  check(!hit05b.length && !missed05b.length, `cd to a variable given one plain value in the command is followed (the repository's skills and scratch paths after it pass); cd into the home skills and a variable not sure still ask (wrongly asked: ${hit05b.join(' | ') || 'none'}; missed: ${missed05b.join(' | ') || 'none'})`);
  // 2026-12-06 (a command stopped a session): a folder named <data folder name>/skills somewhere else (a copy in a
  // scratch folder: C=…/scratch/…/noguard && mkdir -p $C/.crunch-code/skills) is not the home skills: a written word
  // with variables given a sure value here is placed and judged by where it lands. A write in the home skills, also
  // through cd into the data folder or a variable given it (any of its values), still is one
  const reads06 = [
    `C=${G}/scratch/7205157d3731/datadir/noguard && rm -rf $C && mkdir -p $C/${dataName}/skills $C/kernel && cd ${repoNextG} && cp -r server scripts web package.json $C/ && cp -r ${dataName}/skills/run-tests $C/${dataName}/skills/ && cp kernel/release.json $C/kernel/ 2>/dev/null; ls $C; ls $C/scripts/lib/test-paths.mjs`,
    `cd ~/${dataName} && ls skills && cat skills/x/SKILL.md`,
    `cd ~/${dataName}/scratch/s1 && mkdir -p out/${dataName}/skills`,
  ];
  const writes06 = [
    `mkdir -p ~/${dataName}/skills/x`,
    `cp -r a ~/${dataName}/skills/`,
    `rm -rf ~/${dataName}/skills/y`,
    `cd ~/${dataName} && mkdir -p skills/z`,
    `C=~/${dataName} && mkdir -p $C/skills/z`,
    `C=${G}/scratch/s1 && rm -rf $C; C=~/${dataName} && mkdir -p $C/skills/x`,
    `false && C=${G}/scratch/s1; rm -rf $C/${dataName}/skills/x`,
  ];
  let hit06;
  let missed06;
  try {
    process.env.HOME = path.dirname(path.dirname(sk.SKILLS_DIR));
    process.env.USERPROFILE = process.env.HOME;
    hit06 = reads06.filter((c) => fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
    missed06 = [...writes06.filter((c) => !fromRepo(c, 'posix')), ...writes06.filter((c) => !fromRepo(c))].map((c) => c.slice(0, 70));
  } finally {
    for (const [k, v] of Object.entries(homeWas)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  check(!hit06.length && !missed06.length, `a <data folder name>/skills inside a scratch copy is placed by its variable's value and passes; mkdir, cp, rm in the home skills, cd into the data folder and a variable given it still ask (wrongly asked: ${hit06.join(' | ') || 'none'}; missed: ${missed06.join(' | ') || 'none'})`);
  // 2026-12-06 (a command stopped a session): PowerShell that only reads a scratch file through a script block held in
  // a variable ($get = { param($f) Get-Content $f -Raw }; $B = & $get "$s\a.log") is not a write: the block's commands
  // are read as commands (param(...) at its start too), and the words given to it only go to it. Set-Content,
  // Out-File, >, Remove-Item, Copy-Item into the home skills, and a block that writes the path it is given, still are
  const psReads = [
    `$s = '${W}\\scratch\\7aa788e4d27b\\m1\\stage'; $get = { param($f) $t = Get-Content $f -Raw; $i = $t.IndexOf('never called'); $t.Substring($i, [Math]::Min(1200, $t.Length - $i)) }; $B = & $get "$s\\simulate-before.log"; $A = & $get "$s\\simulate-after.log"; $bn = ($B -split '[\\s,]+') ; $an = ($A -split '[\\s,]+'); "only after: " + (($an | Where-Object { $bn -notcontains $_ }) -join ' '); "only before: " + (($bn | Where-Object { $an -notcontains $_ }) -join ' ')`,
    `$r = { param($f) Get-Content $f -Raw }; & $r '${W}\\skills\\x\\SKILL.md'`,
    `Get-ChildItem ${W}\\skills | Select-Object Name`,
  ];
  const psWrites = [
    `Set-Content ${W}\\skills\\x\\SKILL.md 'x'`,
    `'x' | Out-File ${W}\\skills\\x\\a.md`,
    `'x' > ${W}\\skills\\x\\a.md`,
    `Remove-Item -Recurse ${W}\\skills\\x`,
    `Copy-Item a.md ${W}\\skills\\x\\`,
    `$w = { param($f) Set-Content $f 'x' }; & $w '${W}\\skills\\x\\a.md'`,
    `$rm = { Remove-Item -Recurse ${W}\\skills\\x }; & $rm`,
  ];
  const psHit = psReads.filter((c) => fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
  const psMissed = psWrites.filter((c) => !fromRepo(c, 'posix')).map((c) => c.slice(0, 70));
  check(!psHit.length && !psMissed.length, `PowerShell that reads through a script block in a variable passes; Set-Content, Out-File, >, Remove-Item, Copy-Item into the home skills and a block that writes its path still ask (wrongly asked: ${psHit.join(' | ') || 'none'}; missed: ${psMissed.join(' | ') || 'none'})`);
  // 2026-12-08 (#89, #98, xargs sibling, dropUnplaced safety): Write-Host with $LASTEXITCODE next to a home skill
  // run, & $installer / Start-Process in scratch with no skills word, and xargs in scratch with no skills word pass;
  // real writes (xargs with skills, scratch/../skills, Get-ChildItem | Remove-Item, variable-held rm of skills) still
  // stop, and dropUnplaced keeps builtin:skills unplaced hits so watched EDIT/FULL does not drop them
  {
    const sc = path.join(path.dirname(sk.SKILLS_DIR), 'scratch', '93d7cb6e575c');
    const scF = sc.replace(/\\/g, '/');
    const op = (command, dialect = 'both') => ({ kind: 'command', command, dialect, cwd: repoNext, vars: { CRUNCH_SCRATCH: sc } });
    const pass08 = [
      `node "${path.join(d, 'scripts', 'check-links.mjs')}" .; Write-Host "done $LASTEXITCODE"`,
      `$ErrorActionPreference = 'Stop'; $scratch = $env:CRUNCH_SCRATCH; if (-not $scratch) { $scratch = '${sc}' }; $installer = Join-Path $scratch 'rustup-init.exe'; Invoke-WebRequest -Uri 'https://win.rustup.rs/x86_64' -OutFile $installer; & $installer -y`,
      `$scratch = '${sc}'; $installer = Join-Path $scratch 'rustup-init.exe'; Start-Process -FilePath $installer -ArgumentList '-y' -Wait`,
      `find "${scF}" -name '*.tmp' | xargs rm -f`,
    ];
    const stop08 = [
      `cd "${W}" && echo skills/my-home | xargs rm -rf`,
      `cd "${scF}" && rm -rf ../../skills/my-home`,
      `C="${W}"; c="rm -rf $C/skills/my-home"; $c`,
      `Get-ChildItem "${fwd}" | Remove-Item -Recurse`,
      `S=$(ls -d "${fwd}"); rm -rf "$S"`,
    ];
    const false08 = pass08.filter((c) => !!skillsHomeWrite(op(c))).map((c) => c.slice(0, 70));
    const miss08 = stop08.filter((c) => !skillsHomeWrite(op(c))).map((c) => c.slice(0, 70));
    const unp = ap.skillsHit(op(`S=$(ls -d "${fwd}"); rm -rf "$S"`, 'posix'));
    const kept = ap.dropUnplaced([unp].filter(Boolean));
    check(!false08.length && !miss08.length && !!unp && unp.unplaced === true && kept.length === 1, `2026-12-08 short-term fixes: #89 Write-Host+$LASTEXITCODE, #98 & $installer / Start-Process and xargs in scratch pass; indirect skills writes still stop and survive dropUnplaced (false: ${false08.join(' | ') || 'none'}; missed: ${miss08.join(' | ') || 'none'}; kept: ${kept.length})`);
    // 2026-12-08 mid-term: whitelist write detection + statement-level taint tracking (w089, w092, w100)
    const passMid = [
      `SK=${L}/abc-1/.claude/skills/probe/scripts && node $SK/replay.mjs judge --before $OLDPWD/head --after . --warnings $OLDPWD/w.json`,
      `node chain.mjs ${L}/abc-1/.claude/skills/run-tests/scripts/gm-run.mjs | head -8`,
      `node "${fwd}/scripts/run.mjs" --out "$UNRELATED_OUT/res"`,
      `$R = '${sc}'; $F = @('scripts/a.mjs','${dataName}/skills/s1/SKILL.md'); foreach ($f in $F) { Copy-Item $f (Join-Path $R $f) }`,
    ];
    const stopMid = [
      `S=${fwd}; T="$S/sub"; rm -rf "$T"`,
      `S=${fwd}; node "$S/scripts/run.mjs" --out "$S/out"`,
      `ls ${fwd} | while read f; do rm -rf "$f"; done`,
      `Get-ChildItem ${path.dirname(fwd)} | ForEach-Object { Remove-Item -Recurse $_ }`,
      `$w = { param($f) Set-Content $f 'x' }; & $w '${W}\\skills\\x\\a.md'`,
    ];
    const falseMid = passMid.filter((c) => !!skillsHomeWrite(op(c, 'posix'))).map((c) => c.slice(0, 70));
    const missMid = stopMid.filter((c) => !skillsHomeWrite(op(c, 'posix'))).map((c) => c.slice(0, 70));
    check(!falseMid.length && !missMid.length, `2026-12-08 mid-term: non-write script args, unrelated env vars, and repo-local PowerShell skill arrays pass; chained taint, piped read/ForEach-Object, --out to tainted var, and tainted block calls stop (false: ${falseMid.join(' | ') || 'none'}; missed: ${missMid.join(' | ') || 'none'})`);
  }
  const viaLink =path.join(sk.LINKS_ROOT, 'abc-1', '.claude', 'skills', 'my-home', 'SKILL.md');
  const repoSkill = path.join(os.tmpdir(), 'some-repo', '.crunch-code', 'skills', 'x', 'SKILL.md');
  check(!!skillsHomeWrite({ kind: 'write', paths: [path.join(d, 'SKILL.md')] }) && !!skillsHomeWrite({ kind: 'write', paths: [viaLink] }) && !!skillsHomeWrite({ kind: 'command', command: `rm -rf ${path.join(sk.SKILLS_DIR, 'my-home').replace(/\\/g, '/')}`, dialect: 'posix', cwd: os.tmpdir() }) && !skillsHomeWrite({ kind: 'write', paths: [repoSkill] }) && !skillsHomeWrite({ kind: 'command', command: 'rm -rf .crunch-code/skills/x', dialect: 'posix', cwd: path.join(os.tmpdir(), 'some-repo') }) && !skillsHomeWrite({ kind: 'write', paths: [path.join(os.tmpdir(), 'x.txt')] }) && !skillsHomeWrite({ kind: 'read', paths: [path.join(d, 'SKILL.md')] }), 'a file write in the home skills (or through a folder of links) is one; a repository\'s .crunch-code/skills, elsewhere, or a read, is not');

  // the approval: the built-in prohibition builtin:skills (the warning) in EDIT and in FULL, never ALWAYS (an ALWAYS
  // answer counts once and records nothing)
  const S = 'unit-skills-home';
  const evs = [];
  const emit = (e) => evs.push(e);
  const write = { target: path.join(d, 'SKILL.md'), risk: 'low', op: { kind: 'write', paths: [path.join(d, 'SKILL.md')], cwd: os.tmpdir() } };
  const p1 = ap.requestApproval({ id: 'h1', tool: 'write_file', emit, details: write, scope: S, mode: 'edit' });
  const r1 = evs.find((e) => e.type === 'approval.request' && e.id === `${S}:h1`);
  ap.answerApproval(`${S}:h1`, 'always');
  const d1 = await p1;
  const p2 = ap.requestApproval({ id: 'h2', tool: 'run_command', emit, details: { target: `rm -rf ${fwd}`, risk: 'medium', heads: ['rm'], op: { kind: 'command', command: `rm -rf ${fwd}`, dialect: 'posix', cwd: os.tmpdir() } }, scope: S, mode: 'full' });
  const r2 = evs.find((e) => e.type === 'approval.request' && e.id === `${S}:h2`);
  ap.answerApproval(`${S}:h2`, 'deny');
  const d2 = await p2;
  const auto = await ap.requestApproval({ id: 'h3', tool: 'write_file', emit, details: { target: 'a.txt', risk: 'low', op: { kind: 'write', paths: [path.join(os.tmpdir(), 'a.txt')], cwd: os.tmpdir() } }, scope: S, mode: 'edit' });
  const isSkillsWarning = (r) => !!(r && r.noAlways && r.prohibited && r.prohibited.hits[0].id === 'builtin:skills');
  check(isSkillsWarning(r1) && d1 === 'allow' && isSkillsWarning(r2) && d2 === 'deny' && auto === 'allow' && !ap.approvalState(S).always.length, `a write in the home skills is the warning in EDIT, a removal in FULL, no ALWAYS (answered ALWAYS → this once); a write elsewhere still goes through in EDIT (${JSON.stringify({ r1: r1 && r1.prohibited && r1.prohibited.hits.map((h) => h.id), d1, d2, auto })})`);
  // the hook's check (Claude Code: a command its own settings allow): the warning too; running a script there is not
  const p4 = ap.checkProhibited({ id: 'h4', tool: 'run_command', emit, details: { target: 'mv', risk: 'medium', op: { kind: 'command', command: `mv ${fwd} ${fwd}2`, dialect: 'posix', cwd: os.tmpdir() } }, scope: S, mode: 'full' });
  const r4 = evs.find((e) => e.type === 'approval.request' && e.id === `${S}:h4`);
  ap.answerApproval(`${S}:h4`, 'always');
  const d4 = await p4;
  const d5 = await ap.checkProhibited({ id: 'h5', tool: 'run_command', emit, details: { target: 'node', risk: 'medium', op: { kind: 'command', command: `node ${fwd}/scripts/run.mjs`, dialect: 'posix', cwd: os.tmpdir() } }, scope: S, mode: 'full' });
  check(isSkillsWarning(r4) && d4 === 'allow' && d5 === null && !ap.approvalState(S).always.length, `the hook's check shows the warning for a move in the home skills (ALWAYS counts once), and says nothing for running a script there (${d4}, ${d5})`);
  ap.forgetScope(S);
}

// ── the skill smith (part C): the draft's check (no model), the prompts, the fence on a skill session's writes ──
async function skillsSmithChecks({ check }) {
  const smith = await import('../../server/skills/smith.js');
  const appr = await import('../../server/approvals.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-smith-'));
  const draft = { root: path.join(base, 'draft'), dir: path.join(base, 'draft', 'hello-tool'), tests: path.join(base, 'draft', 'tests.json') };
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(draft.dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(draft.dir, rel), text);
  };
  // an empty draft: no SKILL.md
  fs.mkdirSync(draft.dir, { recursive: true });
  const none = await smith.checkDraft(draft, 'hello-tool', { scratch: base });
  check(none.problems.length === 1 && none.problems[0].key === 'skills.smith.problem.noSkill' && none.notes.includes('skills.smith.note.noTests'), `an empty draft: "no SKILL.md" (${none.problems.map((p) => p.key)})`);
  // every problem at once
  const fakeKey = ['sk', 'live', 'abcdefghijklmnopqrstu'].join('_');
  write('SKILL.md', `---\nname: hello-other\ndescription: Say hello.\n---\n\n1. Run scripts/hello.mjs and scripts/gone.mjs.\n2. The draft is at ${base.replace(/\\/g, '/')}/draft.\n`);
  write('scripts/hello.mjs', 'console.log("hello"\n');
  write('notes.md', `token = "${fakeKey}"\n`);
  fs.writeFileSync(draft.tests, '{ not json');
  const bad = await smith.checkDraft(draft, 'hello-tool', { scratch: base });
  const keys = bad.problems.map((p) => p.key).sort();
  const want = ['skills.smith.problem.draftPath', 'skills.smith.problem.missingFile', 'skills.smith.problem.nameMismatch', 'skills.smith.problem.secret', 'skills.smith.problem.syntax', 'skills.smith.problem.tests'];
  check(JSON.stringify(keys) === JSON.stringify(want) && bad.checks.filter((c) => !c.ok).map((c) => c.id).sort().join() === 'header,paths,secrets,syntax,tests' && !JSON.stringify(bad).includes(fakeKey), `a draft with problems: the wrong name, a syntax error, a secret, a missing file, the draft's own path, a bad tests.json (${keys.join(', ')})`);
  const retry = smith.retryPrompt(bad, draft);
  check(/must be the folder name, "hello-tool"/.test(retry) && /does not pass node --check/.test(retry) && retry.includes(draft.dir), 'the turn that fixes them is told each problem in words, and where the draft is');
  // a good draft
  write('SKILL.md', '---\nname: hello-tool\ndescription: Say hello with scripts/hello.mjs.\nmetadata:\n  crunch-icon: "👋"\n---\n\n1. Run `node scripts/hello.mjs`.\n');
  write('scripts/hello.mjs', 'console.log("hello");\n');
  fs.rmSync(path.join(draft.dir, 'notes.md'));
  fs.writeFileSync(draft.tests, JSON.stringify([{ command: 'node scripts/hello.mjs', expect: 'hello' }]));
  const good = await smith.checkDraft(draft, 'hello-tool', { scratch: base });
  check(!good.problems.length && good.checks.every((c) => c.ok) && good.tests.length === 1 && good.skill.look.icon === '👋', `a good draft passes every check (${good.problems.map((p) => p.key)})`);
  // an icon the screen has no drawing for (👋) is a note, not a problem; one from the list (🧪) is not mentioned
  write('SKILL.md', '---\nname: hello-tool\ndescription: Say hello with scripts/hello.mjs.\nmetadata:\n  crunch-icon: "🧪"\n---\n\n1. Run `node scripts/hello.mjs`.\n');
  const listed = await smith.checkDraft(draft, 'hello-tool', { scratch: base });
  check(good.notes.includes('skills.smith.note.icon') && !listed.notes.includes('skills.smith.note.icon') && !listed.problems.length, `crunch-icon: one not in the icon list is noted (${good.notes}), one in it is not (${listed.notes})`);
  // Fail only the named step of the real directory swap. Never patch global fs.
  const windows = process.platform === 'win32';
  const read = (dir) => fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const identified = (detail, folder) => {
    const id = path.basename(folder).split('.').at(-1);
    return /^(old|new|restore)-[0-9a-f]{8}$/.test(id) && detail.includes(id);
  };
  for (const fault of ['publish', 'missing', 'hash', 'occupied', 'replaced', 'unverified', ...(windows ? ['locked', 'lost', 'transient', 'io'] : [])]) {
    const dest = makeSkill(path.join(base, fault), 'hello-tool', 'Original.', { files: { 'scripts/old.txt': 'previous' } });
    const original = read(dest);
    let backup, fresh, restore, failure;
    let attempts = 0;
    let restores = 0;
    const rename = (from, to) => {
      if (from === dest && !backup) backup = to;
      if (from === dest && to !== backup && fault === 'unverified') throw Object.assign(new Error(from), { code: 'EBUSY' });
      if (to === dest && path.basename(from).startsWith('.hello-tool.new-')) {
        fresh = from;
        attempts++;
        if (fault === 'missing') {
          if (attempts === 1) fs.unlinkSync(path.join(from, 'SKILL.md'));
        } else if (fault === 'replaced') {
          fs.renameSync(from, to);
          fs.renameSync(to, `${to}.displaced`);
          makeSkill(path.dirname(dest), 'hello-tool', 'Other writer.');
          return;
        } else if (fault === 'hash') {
          fs.writeFileSync(path.join(from, 'scripts/hello.mjs'), 'changed');
        } else if (fault === 'unverified') fs.writeFileSync(path.join(from, 'SKILL.md'), 'Unreviewed edit.');
        else if (fault === 'occupied') makeSkill(path.dirname(dest), 'hello-tool', 'Other writer.');
        else if (fault !== 'transient' || attempts === 1) throw Object.assign(new Error('publish'), { code: fault === 'io' ? 'EIO' : 'EPERM' });
      }
      if ((fault === 'locked' || fault === 'lost') && to === dest) {
        if (from === backup) throw Object.assign(new Error(from), { code: 'EPERM' });
        if (path.basename(from).includes('.restore-')) {
          restore = from;
          restores++;
          if (fault === 'lost' || restores === 1) throw Object.assign(new Error(from), { code: 'EPERM' });
        }
      }
      fs.renameSync(from, to);
    };
    try {
      smith.installSkillFiles(listed.skill, dest, { place: 'repo', base }, rename);
    } catch (err) {
      failure = err;
    }
    if (fault === 'transient') {
      check(!failure && attempts === 2 && read(dest) === listed.text && !fs.existsSync(backup), 'a short Windows lock on the staged copy clears before publication');
      continue;
    }
    const previous = ['occupied', 'replaced', 'unverified', 'lost'].includes(fault) ? backup : dest;
    const stage = ['missing', 'hash', 'replaced', 'unverified'].includes(fault) ? 'verify' : 'publish';
    const detail = failure?.vars?.error || '';
    const failedAtStage = failure?.key === 'err.skills.installFailed' && failure.status === 500 && detail.startsWith(stage) && !/UNKNOWN|hello-tool|[\\/]/.test(detail);
    check(failedAtStage && read(draft.dir) === listed.text && read(previous) === original && fs.readFileSync(path.join(previous, 'scripts/old.txt'), 'utf8') === 'previous', `failed replace (${fault}) keeps the draft and the whole original skill`);
    if (fault === 'publish') check(attempts === (windows ? 2 : 1), 'a persistent publish error stops after at most one Windows retry');
    if (fault === 'io') check(attempts === 1, 'an I/O error is not retried');
    if (fault === 'occupied') check(attempts === 1 && read(dest).includes('Other writer.'), 'rollback leaves the other directory alone');
    if (fault === 'missing' || fault === 'hash') {
      const reason = fault === 'missing' ? 'INVALID_SKILL' : 'HASH_MISMATCH';
      check(detail.includes(reason) && identified(detail, fresh) && fs.existsSync(fresh), `verification reports ${reason} and identifies the unverified copy`);
    }
    if (fault === 'replaced') check(detail.includes('DEST_CHANGED') && identified(detail, backup) && read(dest).includes('Other writer.'), 'verification preserves the replacement directory and identifies the original');
    if (fault === 'unverified') check(read(dest) === 'Unreviewed edit.' && detail.includes('INVALID_SKILL, undo: EBUSY') && detail.includes('destination unverified') && detail.includes('backup retained') && identified(detail, backup), 'a failed undo reports both the verification error and the unverified destination');
    if (fault === 'locked') check(restores === 2 && read(backup) === original, 'a locked backup stays intact after restoring a copy');
    if (fault === 'lost') check(restores === 2 && !fs.existsSync(dest) && detail.includes('restore copy: EPERM') && detail.includes('destination missing') && detail.includes('backup retained') && identified(detail, backup) && identified(detail, restore) && read(restore) === original, 'when both restore paths fail, distinguish the original from the unverified restore copy');
  }
  // Exercise real copy conflicts and inject ENOSPC without filling the disk.
  for (const fault of ['not-skill', 'original', 'new-empty', 'new-partial', 'new-swapped', 'new-exists', 'extra', 'edited-copy',
    ...(windows ? ['restore-empty', 'restore-partial', 'restore-swapped', 'restore-combined', 'restore-exists'] : [])]) {
    const parent = path.join(base, fault);
    const dest = makeSkill(parent, 'hello-tool', 'Original.');
    const original = read(dest);
    const moved = path.join(parent, 'moved');
    const restoring = fault.startsWith('restore-');
    const combined = fault === 'restore-combined';
    const fail = (code) => { throw Object.assign(new Error(`private ${parent}`), { code }); };
    let backup, fresh, target, failure;
    if (fault === 'not-skill') {
      fs.renameSync(dest, moved);
      fs.writeFileSync(dest, 'other');
    }
    const rename = (from, to) => {
      if (from === dest && !backup) backup = to;
      if (from === fresh) {
        if (!combined) fail('EBUSY');
        fs.writeFileSync(path.join(from, 'SKILL.md'), listed.text + 'not reviewed');
      }
      if (restoring && from === backup) fail('EPERM');
      fs.renameSync(from, to);
    };
    const copy = (from, to, options) => {
      if (from === draft.dir) fresh = to;
      if (restoring ? from === backup : fault.startsWith('new-')) {
        target = to;
        if (fault.endsWith('-exists')) {
          fs.writeFileSync(path.join(to, 'SKILL.md'), 'other');
          return fs.cpSync(from, to, options);
        }
        if (combined || fault.endsWith('-partial')) {
          fs.writeFileSync(path.join(to, 'SKILL.md'), 'partial');
          fs.writeFileSync(path.join(to, 'extra.txt'), 'other');
        } else if (fault.endsWith('-swapped')) {
          fs.renameSync(to, moved);
          fs.mkdirSync(to);
        }
        fail('ENOSPC');
      }
      fs.cpSync(from, to, options);
      if (fault === 'original') {
        fs.renameSync(dest, moved);
        makeSkill(parent, 'hello-tool', 'Other writer.');
      }
      if (fault === 'extra') fs.writeFileSync(path.join(to, 'extra.txt'), 'other');
      if (fault === 'edited-copy') fs.writeFileSync(path.join(to, 'SKILL.md'), 'other');
    };
    try {
      smith.installSkillFiles(listed.skill, dest, { place: 'repo', base }, rename, undefined, copy);
    } catch (err) {
      failure = err;
    }
    const detail = failure?.vars?.error || '';
    const prior = restoring ? backup : ['not-skill', 'original'].includes(fault) ? moved : dest;
    check(failure?.status === 500 && failure.key === 'err.skills.installFailed' && !/UNKNOWN|private|hello-tool|[\\/]/.test(detail) &&
      read(prior) === original && read(draft.dir) === listed.text, `${fault} preserves the original and the draft without exposing paths`);
    if (fault === 'not-skill') check(detail === 'backup: NOT_SKILL' && fs.readFileSync(dest, 'utf8') === 'other', 'do not replace an unrelated file');
    else if (fault === 'original') check(detail === 'backup: ORIGINAL_CHANGED' && read(dest).includes('Other writer.') && !fs.existsSync(fresh), 'detect a changed original and clean up the verified new copy');
    else if (fault === 'extra' || fault === 'edited-copy') {
      const file = fault === 'extra' ? 'extra.txt' : 'SKILL.md';
      check(detail.includes('UNVERIFIED') && identified(detail, fresh) && fs.readFileSync(path.join(fresh, file), 'utf8') === 'other', `a change during the copy survives publication failure (${fault})`);
    } else {
      const conflict = fault.endsWith('-exists');
      check(detail.includes(conflict ? 'copy: EEXIST' : 'ENOSPC') && (!restoring || (identified(detail, backup) && !fs.existsSync(dest) && fs.existsSync(fresh) === combined)), `${fault} reports the copy failure and any retained original`);
      if (combined) check(detail.includes('HASH_MISMATCH') && identified(detail, fresh) && read(fresh) === listed.text + 'not reviewed', 'all three retained folders can be identified after a failed verification and partial restore');
      if (conflict) check(identified(detail, target) && detail.includes('partial') && read(target) === 'other', `${fault} preserves the conflicting file and identifies its directory`);
      else if (fault.endsWith('-empty')) check(!fs.existsSync(target) && !/\b(?:new|restore)-/.test(detail), `${fault} removes only the empty directory it created`);
      else if (fault.endsWith('-swapped')) check(identified(detail, target) && detail.includes('unverified') && fs.existsSync(target), `${fault} leaves a different empty directory alone`);
      else check(identified(detail, target) && detail.includes('partial') && read(target) === 'partial' && fs.readFileSync(path.join(target, 'extra.txt'), 'utf8') === 'other', `${fault} identifies the incomplete copy and preserves other files`);
    }
  }
  // Cleanup cannot turn an already verified install into a failed review.
  for (const fault of ['EPERM', 'EBUSY', 'swapped', 'added', 'edited', 'ignored', 'late']) {
    const dest = makeSkill(path.join(base, fault), 'hello-tool', 'Original.');
    if (fault === 'ignored') fs.writeFileSync(path.join(dest, '.keep'), 'not part of the review');
    let backup;
    const removed = [];
    const rename = (from, to) => {
      if (from === dest) {
        backup = to;
        if (fault === 'swapped') {
          fs.renameSync(from, `${to}.saved`);
          makeSkill(path.dirname(to), path.basename(to), 'Other writer.');
          return;
        }
      }
      fs.renameSync(from, to);
      if (from === dest && fault === 'added') fs.writeFileSync(path.join(to, 'extra.txt'), 'other');
      if (from === dest && fault === 'edited') fs.writeFileSync(path.join(to, 'SKILL.md'), 'Other writer.');
    };
    const removeFile = (at) => {
      removed.push(at);
      if (fault === 'late') {
        fs.writeFileSync(path.join(backup, 'late.txt'), 'other');
        return fs.unlinkSync(at);
      }
      throw Object.assign(new Error(at), { code: fault });
    };
    const result = smith.installSkillFiles(listed.skill, dest, { place: 'repo', base }, rename, removeFile);
    const locked = fault === 'EPERM' || fault === 'EBUSY';
    const attempted = locked || fault === 'late' ? removed.length === 1 && removed[0] === path.join(backup, 'SKILL.md') : !removed.length;
    const reported = fault === 'late'
      ? ['ENOTEMPTY', 'EEXIST'].includes(result.cleanup) && fs.readFileSync(path.join(backup, 'late.txt'), 'utf8') === 'other'
      : result.cleanup === (locked ? fault : 'UNVERIFIED');
    check(result.had && result.installed.hash === listed.skill.hash && read(dest) === listed.text && reported && attempted && fs.existsSync(backup) && identified(result.backupId, backup), `verified install survives backup cleanup (${fault}) without deleting unknown files or reporting a path`);
  }
  const tooMany = JSON.stringify(Array.from({ length: 7 }, () => ({ command: 'node -v', expect: 'v' })));
  fs.writeFileSync(draft.tests, tooMany);
  const more = smith.readTests(draft.tests);
  fs.writeFileSync(draft.tests, JSON.stringify([{ command: 'node a\nnode b' }]));
  check(more.tests.length === 5 && more.more === 2 && smith.readTests(draft.tests).error === 'shape', 'tests.json: at most 5 tests; a command on two lines is refused');
  // the words of the first turn
  const p1 = smith.firstPrompt({ mode: 'make', name: 'hello-tool', cand: { title: 'Say hello', why: 'it repeats', steps: ['run it'], evidence: ['c1 ok 0.1s  $ node hello.mjs'], seen: 2 }, draft, workspace: base, skills: [{ name: 'other', description: 'Another skill.', place: 'repo' }] });
  const p2 = smith.firstPrompt({ mode: 'fix', name: 'hello-tool', skill: { description: 'Say hello.' }, request: 'add --name', draft, workspace: base });
  check(p1.includes(`Draft folder: ${draft.dir}`) && p1.includes('$ node hello.mjs') && /- other: Another skill/.test(p1) && /Never write the draft folder's path/.test(p1) && p2.startsWith('# Change a skill') && p2.includes('add --name') && [p1, p2].every((p) => /crunch-icon: pick one emoji from this list only/.test(p) && p.includes('📸 screenshots')), 'the first turn: the candidate, the draft folder, the skills there are, the rules (with the icon list); a change: what the user asks for');
  // the fence: a skill session writes files only in its folders; a command that writes inside them passes (the commands
  // that write outside: scripts/lib/perm-checks.mjs)
  appr.setFenceOf((scope) => (scope === 'smith-s' ? { dirs: [base], why: 'skill' } : null));
  const evs = [];
  const emit = (e) => evs.push(e);
  let reason = null;
  const inside = await appr.requestApproval({ id: 'a', tool: 'write_file', emit, details: { op: { kind: 'write', paths: [path.join(draft.dir, 'x.md')] } }, scope: 'smith-s', mode: 'edit' });
  const outside = await appr.requestApproval({ id: 'b', tool: 'write_file', emit, details: { op: { kind: 'write', paths: [path.join(os.tmpdir(), 'elsewhere.txt')] } }, scope: 'smith-s', mode: 'full', onBlocked: (r) => (reason = r) });
  const hook = await appr.checkProhibited({ id: 'c', tool: 'write_file', emit, details: { op: { kind: 'write', paths: ['../up.txt'], cwd: base } }, scope: 'smith-s', mode: 'full' });
  const other = await appr.requestApproval({ id: 'd', tool: 'write_file', emit, details: { op: { kind: 'write', paths: [path.join(os.tmpdir(), 'elsewhere.txt')] } }, scope: 'chat-s', mode: 'edit' });
  const cmd = appr.fenceRefusal('smith-s', { op: { kind: 'command', command: 'echo hi > out.txt', cwd: base } });
  appr.setFenceOf(() => null);
  // the first use since a skill session installed or changed a skill is marked once (fresh: the QUEST LOG line)
  const { SkillUsage } = await import('../../server/skills/usage.js');
  const u = new SkillUsage(path.join(base, 'usage.json'));
  const sk = { key: 'repo:x:hello-tool', name: 'hello-tool', place: 'repo' };
  u.mark(sk, 'made', { by: 'smith' });
  const n1 = u.note(sk);
  const n2 = u.note(sk);
  u.mark(sk, 'edited', { by: 'user' });
  const n3 = u.note(sk);
  u.mark(sk, 'fixed', { by: 'smith', plus: true });
  const n4 = u.note(sk);
  check(n1.fresh === 'made' && !n2.fresh && !n3.fresh && n4.fresh === 'fixed' && n4.plus === 1 && n4.uses === 4, `the first use after a skill session installed (made) or changed (fixed) it is marked once; a change by hand is not (${[n1.fresh, n2.fresh, n3.fresh, n4.fresh]})`);
  // a skill session deleted while it made its candidate: the candidate is new again (not when it was installed)
  const calls = [];
  const scout = { item: (ws, id) => ({ id, state: 'making', session: 's1' }), setState: (ws, id, state, extra) => calls.push([id, state, extra.session]) };
  const sm = new smith.SkillSmith({ store: { sessions: new Map(), runs: new Map(), settings: null }, scout });
  sm.removed({ id: 's1', workspace: base, skill: { candidateId: 'k-1', state: 'review' } });
  sm.removed({ id: 's2', workspace: base, skill: { candidateId: 'k-2', state: 'installed' } });
  check(calls.length === 1 && calls[0][0] === 'k-1' && calls[0][1] === 'new' && calls[0][2] === null, `a deleted skill session gives its candidate back (${JSON.stringify(calls)})`);
  // the sweep at start: an installed skill session goes whatever its age; a draft stays; a cancelled one after
  // KEEP_DAYS; one with a turn running stays
  {
    const now = Date.now();
    const old = now - (smith.KEEP_DAYS + 1) * 86400000;
    const gone = [];
    const sk = (id, state, archived, at) => [id, { id, kind: 'skill', archived, updatedAt: at, skill: { state } }];
    const sessions = new Map([sk('inst', 'installed', true, now), sk('draft', 'review', false, old), sk('work', 'working', false, old), sk('canc-new', 'cancelled', true, now), sk('canc-old', 'cancelled', true, old), sk('inst-run', 'installed', true, now), ['chat', { id: 'chat', kind: 'chat', archived: true, updatedAt: old }]]);
    const store = { sessions, runs: new Map([['inst-run', {}]]), settings: null, remove: (id) => (gone.push(id), sessions.delete(id)) };
    const n = new smith.SkillSmith({ store, scout: null }).sweep(now);
    check(n === 2 && gone.sort().join() === 'canc-old,inst', `the sweep at start: an installed skill session goes at once, a cancelled one after ${smith.KEEP_DAYS} days; drafts, a running one and other sessions stay (${gone.join(', ')})`);
  }
  check(inside === 'allow' && outside === 'deny' && hook === 'deny' && other === 'allow' && cmd === null && /may write files only in/.test(reason || '') && evs.some((e) => e.type === 'approval.auto' && e.reason === 'fence:skill' && e.decision === 'deny'), `the fence: a write in the draft passes (EDIT), one outside is refused even in FULL and by the hook check, with words for the AI; other sessions and commands are not fenced (${inside} ${outside} ${hook} ${other})`);
  fs.rmSync(base, { recursive: true, force: true });
}

// ── the skill candidates: the turn's record, the signs, the backstage model (the mock), no repeats, the limits ──
async function skillsCandidateChecks({ check }) {
  const dg = await import('../../server/skills/digest.js');
  const sg = await import('../../server/skills/suggest.js');
  const { scratchDirOf } = await import('../../server/tools.js');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-cands-'));
  fs.mkdirSync(path.join(work, '.git'));
  const sid = 'aaaaaaaaaaaa';
  const scratch = scratchDirOf(sid);
  // the fake keys are put together when the check runs, so no key-shaped text sits in this file (the secret scan)
  const fakeOpenAi = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');
  const fakeGitHub = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123'].join('');
  const code = `import { launchBrowser } from '../scripts/lib/cdp.mjs';\nconst apiKey = 'abcdef123456';\nconsole.log('owner@example.com', '${fakeOpenAi}');\n`;
  let n = 0;
  const call = (name, args, ok = true, output = '') => {
    const id = `t${++n}`;
    return [{ type: 'tool.call', id, name, args: JSON.stringify(args) }, { type: 'tool.result', id, ok, ms: 1200, output, summary: '' }];
  };
  // a turn's events in a session: a script written in its own scratch folder and run twice
  const eventsOf = (sessionId) => {
    const script = path.join(scratchDirOf(sessionId), 'shot.mjs');
    return [
      ...call('Read', { file_path: path.join(work, 'web', 'a.js') }),
      ...call('Write', { file_path: script, content: code }),
      ...call('Bash', { command: `node ${script} --port 3944 --token=${fakeGitHub}` }),
      ...call('Edit', { file_path: path.join(work, 'web', 'a.css') }),
      ...call('Bash', { command: `node ${script} --port 3944` }, false, 'Error: no browser\n  at x\n  at y\n  at z'),
    ];
  };
  const events = eventsOf(sid);
  const digest = dg.turnDigest({ events, prompt: `GUILD の画面をスマホ幅で確かめて直して。キーは ${fakeOpenAi}`, answer: '直しました\n詳しくは…', workspace: work, scratch, earlier: [] });
  const t = digest.text;
  check(t.startsWith('goal: GUILD の画面') && /^w1 new {2}<scratch>\/shot\.mjs \(4 lines\) {2}← in the scratch folder$/m.test(t) && /^c1 ok 1\.2s {2}\$ node <scratch>\/shot\.mjs --port 3944 --token=\[secret\]$/m.test(t) && /^c2 FAILED 1\.2s/m.test(t) && /Error: no browser/.test(t) && /^w2 changed {2}<ws>\/web\/a\.css$/m.test(t) && /^reads: 1 files/m.test(t) && /^repeat: "node <scratch>\/shot\.mjs" ×2$/m.test(t) && /^script <scratch>\/shot\.mjs \(run by c1, c2; first 60 lines\):$/m.test(t) && /apiKey = '\[secret\]'/.test(t) && /\[email\]/.test(t) && ![fakeOpenAi.slice(0, 9), fakeGitHub.slice(0, 4), 'owner@example'].some((s) => t.includes(s)) && /^answer: 直しました$/m.test(t), `the turn's record: the goal, commands with their result, files written, the scratch script's lines, repeats; keys and e-mail addresses taken out, folders named <ws> / <scratch>:\n${t}`);
  check(digest.ids.has('c1') && digest.ids.has('w1') && digest.signals.repeat.length === 1 && digest.signals.scratchRun.join() === 'shot.mjs' && dg.worthReading(digest, 'normal') && !dg.worthReading(digest, 'low') && !dg.worthReading(digest, 'off') && digest.fpOf(['c1']) && digest.fpOf(['c1']) === digest.fpOf(['c2']), `the signs: a repeat and a scratch script run → read at "normal", not at "low" (nothing from an earlier turn); the same head gives the same fingerprint (${JSON.stringify(digest.signals)})`);
  const later = dg.turnDigest({ events, prompt: 'again', workspace: work, scratch, earlier: [digest.shape] });
  check(later.signals.scriptAgain.length === 1 && dg.worthReading(later, 'low') && /seen before: a scratch script with the same imports/.test(later.text), `a script with the same imports as one in an earlier turn: read even at "low" (${JSON.stringify(later.signals.scriptAgain)})`);
  const few = dg.turnDigest({ events: events.slice(0, 4), prompt: 'x', workspace: work, scratch });
  check(!dg.worthReading(few, 'normal') && dg.headOf('FOO=1 npm run shot -- --phone') === 'npm run' && dg.headOf('"C:/x/node.exe" -v') === 'C:/x/node', `fewer than ${dg.MIN_TOOLS} tools: not read; a command's head`);

  // the answer's check
  const skills = [{ name: 'screen-check', place: 'repo' }, { name: 'run-tests', place: 'repo' }];
  const raw = {
    candidates: [
      { name: 'Shot Tool!', title: 'スクショの道具', why: 'w', steps: ['a', 'b'], evidence: ['w1', 'c1', 'c9'] },
      { name: 'no-evidence', title: 'x', why: 'w', steps: [], evidence: ['c9'] },
      { name: 'screen-check', title: 'same as a skill', why: 'w', steps: [], evidence: ['c1'] },
      { name: 'screen-check', title: 'fix a skill', why: 'w', steps: [], evidence: ['c2'], improves: 'screen-check' },
    ],
  };
  const cl = sg.cleanSuggestions(raw, { digest, skills, items: [] });
  check(cl.fresh.length === 2 && cl.fresh[0].name === 'shot-tool' && cl.fresh[0].evidence.length === 2 && cl.fresh[0].evidence[0].startsWith('w1 new') && cl.fresh[1].improves === 'screen-check' && cl.dropped.bad === 1 && cl.dropped.known === 1, `the answer's check: a name made a folder name, evidence kept to the record's lines, no evidence dropped, an existing skill's name dropped unless it improves it (${JSON.stringify(cl.dropped)})`);

  // the scout with the mock backstage model
  const notes = [];
  const mock = { ref: 'mock/mock-agent', provider: 'mock', id: 'mock-agent', label: 'MOCK AGENT', ready: true };
  const deps = {
    config: () => ({ backstage: { model: 'mock/mock-agent', jobs: { prohibitions: 'off', bossLine: 'off', skills: 'same' } } }),
    settings: { models: () => [mock], resolve: (ref) => (ref === mock.ref ? mock : null) },
    harnesses: { caps: () => null, snapshot: () => [] },
    store: { noteTurn: (sessionId, turnId, ev) => notes.push({ sessionId, turnId, ev }) },
  };
  const scout = new sg.SkillScout(deps, { file: path.join(work, 'cands.json'), settingsFile: path.join(work, 'skills-settings.json') });
  scout.setSettings({ find: 'normal' });
  const turn = (id, extra = {}) => ({ s: { id, workspace: work, kind: 'chat', ...extra.s }, run: { kind: 'turn', events: eventsOf(id), answer: 'ok', uiLang: 'ja', ...extra.run }, rec: { id: `${id}-turn`, display: { text: 'GUILD の画面を直して' } }, outcome: extra.outcome || 'ok' });
  const q1 = scout.afterTurn(turn(sid));
  await scout.idle();
  const l1 = scout.list(work);
  check(q1 === 'queued' && l1.items.length === 1 && l1.items[0].name === 'shot' && l1.items[0].state === 'new' && l1.items[0].seen === 1 && notes.length === 1 && notes[0].ev.type === 'skill.candidate' && notes[0].turnId === `${sid}-turn` && !notes[0].ev.again && l1.last.outcome === 'candidates' && l1.today.scans === 1, `a turn with signs is read in the background; one candidate (from the scratch script), told to its turn (${q1}, ${JSON.stringify(l1.items.map((x) => x.name))}, ${l1.last && l1.last.outcome})`);
  check(scout.afterTurn(turn(sid)) === 'recent', 'the same session again within 20 minutes: not read');
  const q2 = scout.afterTurn(turn('bbbbbbbbbbbb'));
  await scout.idle();
  const l2 = scout.list(work);
  check(q2 === 'queued' && l2.items.length === 1 && l2.items[0].seen === 2 && notes.length === 2 && notes[1].ev.again === true && l2.last.outcome === 'again', `the same candidate from another turn: not a new one; counted and told as "again" (${l2.items[0].seen})`);
  const dec = scout.act(work, l2.items[0].id, 'decline');
  const q3 = scout.afterTurn(turn('cccccccccccc'));
  await scout.idle();
  const l3 = scout.list(work);
  check(dec.state === 'declined' && q3 === 'queued' && !l3.items.length && l3.declined.length === 1 && l3.declined[0].seen === 3 && notes.length === 2, `a declined candidate is never shown again (only counted: ${l3.declined[0] && l3.declined[0].seen})`);
  const back = scout.act(work, l3.declined[0].id, 'restore');
  const bad = (() => {
    try {
      scout.act(work, 'k-none', 'later');
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  check(back.state === 'new' && scout.act(work, back.id, 'later').state === 'later' && bad === 'err.skills.noCandidate', 'a declined one can be brought back, then kept for later; an unknown one is refused');
  check(scout.afterTurn(turn('dddddddddddd', { outcome: 'aborted' })) === 'outcome' && scout.afterTurn(turn('dddddddddddd', { s: { kind: 'skill' } })) === 'kind' && scout.afterTurn(turn('dddddddddddd', { run: { kind: 'orch' } })) === 'kind', 'a stopped turn, a skill mini session and a RAID turn are not read');
  scout.setSettings({ find: 'low' });
  check(scout.afterTurn(turn('eeeeeeeeeeee', { run: { events: eventsOf('eeeeeeeeeeee').filter((e) => !/Write/.test(JSON.stringify(e))) } })) === 'quiet', '"low": a turn whose signs are only from itself is not read');
  scout.setSettings({ find: 'normal' });
  // no cap a day: after many reads today, a session is still stopped only by its own 20 minutes (recent), not by the day
  const all = scout.read();
  for (const r of Object.values(all.repos)) r.scans = 500;
  scout.write(all);
  check(scout.afterTurn(turn(sid)) === 'recent' && scout.list(work).today.scans === 500 && !('max' in scout.list(work).today) && !('perDay' in sg.LIMITS), 'no cap a day: 500 reads today do not stop the next one (only the same session within 20 minutes waits)');
  scout.setSettings({ find: 'off' });
  check(scout.afterTurn(turn('gggggggggggg')) === 'off', '"off": nothing is read');
  const off = new sg.SkillScout({ ...deps, config: () => ({ backstage: { model: 'auto', jobs: { skills: 'off' } } }) }, { file: path.join(work, 'c2.json'), settingsFile: path.join(work, 's2.json') });
  off.setSettings({ find: 'normal' });
  check(off.afterTurn(turn('hhhhhhhhhhhh')) === 'noModel' && off.list(work).last.outcome === 'off', 'the backstage job turned off: not read, and said so');
  const badFind = (() => {
    try {
      scout.setSettings({ find: 'always' });
      return null;
    } catch (e) {
      return e.key;
    }
  })();
  check(badFind === 'err.skills.find', 'how often: off, low or normal only');
  fs.rmSync(work, { recursive: true, force: true });
}

// ── against the test server ─────────────────────────────────────────────
// tmp: the tests' work folder; dataDir: the test server's data folder
export async function skillsServerChecks({ check, request, sse, sessionTurn, said, sleep, tmp, dataDir }) {
  testPath(dataDir); // the test server's data folder: in the temp folder, never ~/.crunch-code
  const ws = path.join(tmp, 'skills-proj');
  fs.mkdirSync(ws, { recursive: true });
  makeSkill(path.join(ws, '.crunch-code', 'skills'), 'demo-skill', 'A demo skill for the tests.', { files: { 'scripts/run.mjs': 'console.log("demo")\n' } });
  const home = path.join(dataDir, 'skills');
  const links = path.join(dataDir, 'skill-links');
  makeSkill(home, 'my-home', 'A home skill for the tests.');
  // the turns' folders of links are gone once their processes ended (the skills stay)
  const linksGone = async () => {
    for (let i = 0; i < 60; i++) {
      let left = [];
      try {
        left = fs.readdirSync(links);
      } catch {
        left = [];
      }
      if (!left.length) return true;
      await sleep(100);
    }
    return false;
  };
  const turn = async (modelRef, text) => {
    const S = (await request('POST', '/api/sessions', { workspace: ws, modelRef })).json;
    const t = await sessionTurn(S.id, text, () => 'allow');
    await t.st.done;
    return { S, t, calls: t.evs.filter((e) => e.type === 'tool.call') };
  };
  const skillKey = (name) => `repo:${path.resolve(ws).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']()}:${name}`;

  // Claude Code: the Skill tool, then a Read of the same SKILL.md (one use); the skills come in a folder of links
  // given with --add-dir (Claude Code reads <dir>/.claude/skills of it: the fake lists them in its answer)
  const cc = await turn('claude-code/default', 'use it [skill:demo-skill]');
  const ccSkill = cc.calls.filter((e) => e.skill);
  const ccSaid = said(cc.t);
  check(ccSkill.length === 2 && ccSkill[0].name === 'Skill' && ccSkill[0].skill.key === skillKey('demo-skill') && ccSkill[0].skill.uses === 1 && !ccSkill[0].skill.again && ccSkill[1].skill.again && ccSaid.includes(`adddirs=`) && ccSaid.includes(links) && /linked=demo-skill,my-home\b/.test(ccSaid), `Claude Code: the Skill call carries the card (once counted, the Read of its SKILL.md marked again); the repo's and your own skills come as links in a folder given with --add-dir (${JSON.stringify(ccSkill.map((e) => e.skill))} ${ccSaid.slice(-260)})`);
  check((await linksGone()) && fs.existsSync(path.join(ws, '.crunch-code', 'skills', 'demo-skill', 'SKILL.md')) && fs.existsSync(path.join(home, 'my-home', 'SKILL.md')), 'after the turn its folder of links is gone; the skills themselves stay');

  // Codex: the folder of links, and a shell command reading the SKILL.md through it is a use
  const cx = await turn('codex/fake-codex', 'use it [skill:demo-skill]');
  const cxSkill = cx.calls.find((e) => e.skill);
  check(said(cx.t).includes(links) && /listed=demo-skill,my-home\b/.test(said(cx.t)) && cxSkill && cxSkill.name === 'shell' && cxSkill.skill.key === skillKey('demo-skill') && cxSkill.skill.uses === 2, `Codex: skills/extraRoots/set gets the folder of links (both skills in it); its command on the SKILL.md is a use (${said(cx.t).slice(0, 220)} · ${cxSkill && JSON.stringify(cxSkill.skill)})`);
  check(await linksGone(), 'Codex\'s folder of links is gone after its process ended');

  // an ACP agent: the words list both skills; its read of a SKILL.md is a use
  const gk = await turn('grok/grok-fake-1', 'use it [skill:demo-skill]');
  const gkSkill = gk.calls.find((e) => e.skill);
  check(said(gk.t).includes('skills=2') && gkSkill && gkSkill.skill.key === skillKey('demo-skill') && gkSkill.skill.uses === 3, `Grok (ACP): the "# Skills" words name the two skills, and its read of the SKILL.md is a use (${said(gk.t)} · ${gkSkill && JSON.stringify(gkSkill.skill)})`);

  // the mock: use_skill (our own loop's tool)
  const mk = await turn('mock/mock-agent', 'skill:demo-skill');
  const mkSkill = mk.calls.find((e) => e.name === 'use_skill');
  check(mkSkill && mkSkill.skill && mkSkill.skill.uses === 4 && mkSkill.skill.level === 2 && mk.t.evs.some((e) => e.type === 'tool.result' && /The steps of demo-skill/.test(e.output || '')), `the mock's use_skill opens the skill and carries its card: 4 uses → LV 2 (${mkSkill && JSON.stringify(mkSkill.skill)})`);

  // the GUILD's API
  const deck = (await request('GET', `/api/skills?session=${cc.S.id}`)).json;
  const demo = (deck.skills || []).find((s) => s.key === skillKey('demo-skill'));
  check(demo && demo.card.uses === 4 && demo.card.level === 2 && demo.rel === '.crunch-code/skills/demo-skill' && (deck.skills || []).some((s) => s.key === 'home:my-home') && deck.harnesses.some((h) => h.id === 'codex' && h.skills === 'roots'), `GET /api/skills: the deck with the counts and how each harness gets them (${demo && JSON.stringify(demo.card)})`);
  const item = await request('GET', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}`);
  const file = await request('GET', `/api/skills/file?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}&path=scripts/run.mjs`);
  check(item.status === 200 && item.json.text.includes('A demo skill') && file.json.text === 'console.log("demo")\n', 'GET /api/skills/item and /file: SKILL.md and a script');

  // /<name> (the input's slash menu; server/skills/command.js): Codex gets the skill as its own input item and the words
  // that name it; the turn keeps what was typed; it counts as a use
  const sl = await turn('codex/fake-codex', '/demo-skill check the login page');
  const slSaid = said(sl.t);
  const slMeta = (await request('GET', `/api/sessions/${sl.S.id}`)).json;
  const slTurns = (slMeta.session || slMeta).turns || [];
  const slDeck = (await request('GET', `/api/skills?session=${sl.S.id}`)).json;
  const slDemo = (slDeck.skills || []).find((s) => s.key === skillKey('demo-skill'));
  check(slSaid.includes('skill=demo-skill@demo-skill/SKILL.md') && slSaid.includes('Use the skill "demo-skill"') && slSaid.includes('check the login page') && (!slTurns.length || /^\/demo-skill check the login page/.test((slTurns[slTurns.length - 1].display || {}).text || '')) && slDemo && slDemo.card.uses === 5,
    `/<name> with Codex: the skill input item (skill=…), the words naming it, the typed text kept, one more use (${slSaid.slice(0, 160)} · uses ${slDemo && slDemo.card.uses})`);
  const badPut = await request('PUT', '/api/skills/item', { session: cc.S.id, key: skillKey('demo-skill'), text: '---\nname: wrong\ndescription: x\n---\n' }, { 'X-Crunch-Lang': 'en' });
  const okPut = await request('PUT', '/api/skills/item', { session: cc.S.id, key: skillKey('demo-skill'), text: skillMd('demo-skill', 'Changed by hand.') });
  check(badPut.status === 400 && /folder name/.test(badPut.json.error) && okPut.status === 200 && okPut.json.text.includes('Changed by hand.'), `PUT /api/skills/item: a wrong name is refused in the requester's language, a good one is written (${badPut.json.error})`);
  const probeC = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'claude-code' })).json;
  const probeX = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'codex' })).json;
  const probeG = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'grok' })).json;
  check(probeC.can && probeC.names.includes('demo-skill') && probeC.names.includes('my-home') && probeX.can && probeX.names.includes('demo-skill') && probeX.names.includes('my-home') && probeG.can === false && probeG.how === 'text', `the check asks Claude Code (initialize) and Codex (skills/list) without a model call; an ACP agent cannot say (${JSON.stringify({ c: probeC.names, x: probeX.names, g: probeG })})`);
  const mv = await request('POST', '/api/skills/move', { session: cc.S.id, key: skillKey('demo-skill'), to: 'home' });
  const rm = await request('DELETE', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent('home:demo-skill')}`);
  check(mv.status === 200 && mv.json.key === 'home:demo-skill' && rm.status === 200 && !fs.existsSync(path.join(home, 'demo-skill')) && !fs.existsSync(path.join(ws, '.crunch-code', 'skills', 'demo-skill')), 'POST /api/skills/move and DELETE /api/skills/item: moved to home, then removed');
  const gone = await request('GET', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}`);
  check(gone.status === 404, `a skill that is gone: 404 (${gone.status})`);

  // the home skills from Claude Code in FULL mode: writing a SKILL.md there and removing a skill there are the warning
  // of the built-in prohibition (no ALWAYS), running its script is not (the PreToolUse hook sees each one first)
  makeSkill(home, 'my-home', 'A home skill for the tests.');
  {
    const H = (await request('POST', '/api/sessions', { workspace: ws, modelRef: 'claude-code/default', permission: 'full' })).json;
    const t = await sessionTurn(H.id, '[home-skills]', (ev) => (ev.tool === 'run_command' ? 'deny' : 'allow'));
    await t.st.done;
    const asks = t.evs.filter((e) => e.type === 'approval.request');
    const ans = said(t);
    check(asks.length === 2 && asks.every((e) => e.noAlways && e.prohibited && e.prohibited.hits[0].id === 'builtin:skills') && asks[0].tool === 'write_file' && asks[1].tool === 'run_command' && /Write:allow:ran \| Bash:none:ran \| Bash:deny:stopped/.test(ans), `the home skills in FULL mode: the write and the removal are the warning (no ALWAYS), the script runs without asking (${asks.map((e) => e.tool).join(', ')} · ${ans.slice(0, 160)})`);
    await request('DELETE', `/api/sessions/${H.id}`);
  }

  // the skill candidates: the mock backstage model reads a turn that ran the same command twice
  const put = await request('PUT', '/api/orchestrator/config', { backstage: { model: 'mock/mock-agent', jobs: { prohibitions: 'off', bossLine: 'off', skills: 'same' } } });
  const on = await request('PUT', '/api/skills/settings', { find: 'normal' });
  check(put.status === 200 && put.json.backstage.jobs.skills === 'same' && on.status === 200 && on.json.find === 'normal', `the backstage job "skills" and how often are saved (${put.status} ${JSON.stringify(put.json && put.json.backstage)})`);
  const feed = [];
  const fs1 = sse('GET', '/api/events', undefined, (ev) => ev.type === 'skill.candidate' && feed.push(ev));
  const candTurn = async () => {
    const S = (await request('POST', '/api/sessions', { workspace: ws, modelRef: 'mock/mock-agent' })).json;
    const tt = await sessionTurn(S.id, 'スクショを撮って [skill-repeat]', () => 'allow');
    await tt.st.done;
    return S;
  };
  const cands = async (S, until, ms = 15000) => {
    const end = Date.now() + ms;
    let r = null;
    while (Date.now() < end) {
      r = (await request('GET', `/api/skills/candidates?session=${S.id}`)).json;
      if (until(r)) return r;
      await sleep(150);
    }
    return r;
  };
  const S1 = await candTurn();
  const c1 = await cands(S1, (r) => r.items && r.items.length);
  const d1 = (await request('GET', `/api/sessions/${S1.id}`)).json;
  const rec1 = d1.turns[d1.turns.length - 1];
  const inRec = rec1.events.filter((e) => e.type === 'skill.candidate');
  for (let i = 0; i < 40 && !feed.length; i++) await sleep(50);
  check(c1.items.length === 1 && c1.items[0].name === 'npm-run' && c1.items[0].evidence.some((l) => /npm run shot/.test(l)) && inRec.length === 1 && inRec[0].candidate.id === c1.items[0].id && feed.length === 1 && feed[0].sessionId === S1.id && feed[0].turnId === rec1.id && c1.last.outcome === 'candidates', `a candidate after the turn: in GUILD's list, in the turn's record (the LOG) and on the feed (${JSON.stringify(c1.items.map((x) => x.name))}, record ${inRec.length}, feed ${feed.length})`);
  const S2 = await candTurn();
  const c2 = await cands(S2, (r) => r.items && r.items[0] && r.items[0].seen === 2);
  const d2 = (await request('GET', `/api/sessions/${S2.id}`)).json;
  const again = d2.turns[d2.turns.length - 1].events.filter((e) => e.type === 'skill.candidate');
  check(c2.items.length === 1 && c2.items[0].seen === 2 && again.length === 1 && again[0].again === true, `the same procedure in another session: not a new candidate, one line "again" in that turn (seen ${c2.items[0] && c2.items[0].seen})`);
  const dec = await request('POST', '/api/skills/candidates/act', { session: S2.id, id: c2.items[0].id, action: 'decline' });
  const S3 = await candTurn();
  const c3 = await cands(S3, (r) => r.declined && r.declined[0] && r.declined[0].seen === 3);
  const d3 = (await request('GET', `/api/sessions/${S3.id}`)).json;
  check(dec.status === 200 && dec.json.candidate.state === 'declined' && !c3.items.length && c3.declined[0].seen === 3 && !d3.turns[d3.turns.length - 1].events.some((e) => e.type === 'skill.candidate'), 'a declined candidate: never shown again, only counted');
  const back = await request('POST', '/api/skills/candidates/act', { session: S3.id, id: c3.declined[0].id, action: 'restore' }, { 'X-Crunch-Lang': 'en' });
  const badAct = await request('POST', '/api/skills/candidates/act', { session: S3.id, id: c3.declined[0].id, action: 'make-it' }, { 'X-Crunch-Lang': 'en' });
  const badFind = await request('PUT', '/api/skills/settings', { find: 'always' }, { 'X-Crunch-Lang': 'en' });
  check(back.status === 200 && back.json.candidate.state === 'new' && badAct.status === 400 && /not known/.test(badAct.json.error) && badFind.status === 400, `restore; an unknown answer and an unknown setting are refused in the requester's language (${badAct.json.error})`);

  // ── the skill smith (part C): "make" starts a skill session; the mock writes the draft in its scratch folder ──
  const told = [];
  // "make" is sent only once the feed is open (its first event, the session list, has come): the server tells
  // "making" to the pages listening at that moment, and on a busy PC a feed opened just before could join after it
  let feedOpen = null;
  const feedReady = new Promise((resolve) => (feedOpen = resolve));
  const fs2 = sse('GET', '/api/events', undefined, (ev) => {
    if (ev.type === 'sessions') feedOpen();
    if (ev.type === 'skill.installed' || ev.type === 'skill.candidate.state' || ev.type === 'session.removed') told.push(ev);
  });
  await Promise.race([feedReady, sleep(15000)]);
  const metaUntil = async (id, until, ms = 20000) => {
    const end = Date.now() + ms;
    let response;
    do {
      response = await request('GET', `/api/sessions/${id}`);
      const d = response.json;
      if (response.status !== 200 || (d?.session && until(d.session, d))) break;
      await sleep(150);
    } while (Date.now() < end);
    return response;
  };
  const candId = back.json.candidate.id;
  const make = await request('POST', '/api/skills/candidates/act', { session: S3.id, id: candId, action: 'make' });
  const M = make.json.session;
  // (a busy PC may take longer than 20 s to write the draft)
  const dm = (await metaUntil(M, (m) => m.skill && m.skill.state === 'review', 60000)).json;
  const draftDir = path.join(dataDir, 'scratch', M, 'draft', 'npm-run');
  const repoSkill = path.join(ws, '.crunch-code', 'skills', 'npm-run');
  const repoFile = path.join(repoSkill, 'SKILL.md');
  // check() reports at the end. Stop at a failed prerequisite before a later
  // read hides its cause or we start polling a nonexistent session.
  const requireStep = (stage, response, ok) => {
    if (response.status === 200 && ok) return;
    fs2.close();
    fs1.close();
    const codes = String(response.json?.error || '').match(/\b(?:(?:old|new|restore)-[0-9a-f]{8}|copy|backup retained|backup|publish|verify|undo|restore|destination unverified|destination missing|unverified|partial|cleanup|UNVERIFIED|NOT_SKILL|ORIGINAL_CHANGED|STAGE_CHANGED|DEST_CHANGED|INVALID_SKILL|HASH_MISMATCH|RESTORE_CHANGED|EPERM|EACCES|EBUSY|ENOENT|EEXIST|ENOSPC|EIO)\b/g) || [];
    throw new Error(`npm-run ${stage} failed (HTTP ${response.status}, SKILL.md ${fs.existsSync(repoFile) ? 'present' : 'missing'}, ${codes.join(' ') || 'no error code'})`);
  };
  const installedText = (stage, response, reviewed) => {
    requireStep(stage, response, response.json?.installed?.key === skillKey('npm-run') && fs.existsSync(repoFile));
    const text = fs.readFileSync(repoFile, 'utf8');
    check(text === reviewed, `${stage} publishes the reviewed SKILL.md`);
    return text;
  };
  const d1b = (await request('GET', `/api/sessions/${S1.id}`)).json;
  const cardNow = d1b.turns[d1b.turns.length - 1].events.find((e) => e.type === 'skill.candidate');
  // each condition by name: a failure says which ones were not met
  const ms = (dm && dm.session) || {};
  const makeConds = {
    status: make.status === 200,
    making: !!(make.json && make.json.candidate && make.json.candidate.state === 'making'),
    session: !!(make.json && make.json.candidate && make.json.candidate.session === M),
    kind: ms.kind === 'skill',
    parent: ms.parent === S3.id,
    full: ms.permission === 'full',
    sigil: ms.sigil === '🃏',
    blocked: ms.state === 'blocked',
    pending: !!(ms.pending && ms.pending.kind === 'skill'),
    draft: fs.existsSync(path.join(draftDir, 'SKILL.md')),
    notInRepo: !fs.existsSync(repoSkill),
    card: !!(cardNow && cardNow.candidate && cardNow.candidate.state === 'making'),
    told: told.some((e) => e.type === 'skill.candidate.state' && e.candidate.state === 'making'),
  };
  const makeOff = Object.keys(makeConds).filter((k) => !makeConds[k]);
  check(!makeOff.length, `"make": a skill session (kind skill, its parent, FULL, 🃏) writes the draft in its scratch folder, nothing in the repository; then it waits on "install?"; the candidate's card on its turn says making (${make.status} ${ms.state} ${ms.skill && ms.skill.state}${makeOff.length ? `; not met: ${makeOff.join(', ')}` : ''})`);
  const rv = (await request('GET', `/api/skills/review?session=${M}`)).json;
  check(rv.name === 'npm-run' && rv.mode === 'make' && rv.checks.every((c) => c.ok) && !rv.problems.length && rv.tests.length === 1 && rv.places.repo.rel === '.crunch-code/skills/npm-run' && !rv.places.repo.exists && rv.text.includes('name: npm-run') && rv.files.some((f) => f.path === 'scripts/hello.mjs' && f.lines >= 2) && rv.candidate && rv.candidate.state === 'making', `GET /api/skills/review: the draft, every check passed, the test, where it would go (${JSON.stringify(rv.checks.map((c) => [c.id, c.ok]))})`);
  const again2 = await request('POST', '/api/skills/candidates/act', { session: S3.id, id: candId, action: 'decline' }, { 'X-Crunch-Lang': 'en' });
  const tried = (await request('POST', '/api/skills/review', { session: M, action: 'test' })).json;
  check(again2.status === 409 && tried.results && tried.results.length === 1 && tried.results[0].ok && tried.results[0].found, `while a session makes it, the candidate is answered there; "test" runs tests.json from the work folder (${again2.status} ${JSON.stringify(tried.results && tried.results.map((r) => [r.ok, r.exit]))})`);
  const inst = await request('POST', '/api/skills/review', { session: M, action: 'install', place: 'repo' });
  const original = installedText('install', inst, rv.text);
  const after1 = await request('GET', `/api/sessions/${M}`);
  const deck2 = (await request('GET', `/api/skills?session=${S3.id}`)).json;
  const made = deck2.skills.find((s) => s.key === skillKey('npm-run'));
  for (let i = 0; i < 40 && !told.some((e) => e.type === 'session.removed' && e.id === M); i++) await sleep(50);
  const inEv = told.find((e) => e.type === 'skill.installed');
  const inAt = told.indexOf(inEv);
  const rmAt = told.findIndex((e) => e.type === 'session.removed' && e.id === M);
  const listed1 = (await request('GET', '/api/sessions')).json;
  const candAfter = (await request('GET', `/api/skills/candidates?session=${S3.id}`)).json;
  check(inst.status === 200 && inst.json.installed.key === skillKey('npm-run') && inst.json.removed === true && fs.existsSync(path.join(repoSkill, 'scripts', 'hello.mjs')) && !fs.existsSync(draftDir) && after1.status === 404 && !fs.existsSync(path.join(dataDir, 'sessions', `${M}.json`)) && !fs.existsSync(path.join(dataDir, 'scratch', M)) && !JSON.stringify(listed1).includes(M) && made && made.card.history.some((h) => h.what === 'made' && h.by === 'smith') && inEv && inEv.parent === S3.id && inEv.name === 'npm-run' && inEv.removed === true && rmAt > inAt && candAfter.made.some((c) => c.id === candId && c.skill === skillKey('npm-run')), `"install": the draft goes to the repository's .crunch-code/skills, the deck has it (made by the smith), every page hears skill.installed (removed), then the skill session is deleted with its scratch folder; the candidate stays made (${inst.status} ${JSON.stringify(inst.json)} · GET ${after1.status} · events ${inAt} ${rmAt})`);
  // its first use after install says so once (fresh: made); the next turn's use does not
  const useT = async () => {
    const tt = await sessionTurn(S3.id, 'skill:npm-run', () => 'allow');
    await tt.st.done;
    return tt.evs.find((e) => e.type === 'tool.call' && e.skill && e.skill.name === 'npm-run');
  };
  const use1 = await useT();
  const use2 = await useT();
  check(use1 && use1.skill.fresh === 'made' && use1.skill.uses === 1 && use2 && !use2.skill.fresh && use2.skill.uses === 2, `the installed skill's first use is marked once (the QUEST LOG line) (${use1 && JSON.stringify(use1.skill)})`);
  const remake = await request('POST', '/api/skills/candidates/act', { session: S3.id, id: candId, action: 'make' }, { 'X-Crunch-Lang': 'en' });
  check(remake.status === 409 && /already made/.test(remake.json.error), `a made candidate is not made again (${remake.status})`);

  // a change from the GUILD: the first draft is wrong (one more turn by itself), a write outside is refused
  const fixR = await request('POST', '/api/skills/fix', { session: S3.id, key: skillKey('npm-run'), text: 'add --name (smith-bad smith-outside)' });
  requireStep('start first fix', fixR, fixR.json?.session);
  const F = fixR.json.session;
  const reviewF = await metaUntil(F, (m) => m.skill && m.skill.state === 'review' && m.turns >= 2);
  const df = reviewF.json || {};
  requireStep('first fix review', reviewF, df.session?.skill?.state === 'review' && df.session.turns >= 2);
  if (!Array.isArray(df.turns)) df.turns = [];
  const fevs = df.turns.flatMap((t) => t.events || []);
  const fenced = fevs.find((e) => e.type === 'approval.auto' && e.reason === 'fence:skill');
  const rvF = (await request('GET', `/api/skills/review?session=${F}`)).json;
  const noReplace = await request('POST', '/api/skills/review', { session: F, action: 'install', place: 'repo' }, { 'X-Crunch-Lang': 'en' });
  check(fs.readFileSync(repoFile, 'utf8') === original, 'refusing an install without replace keeps the original SKILL.md');
  // a failed install deletes nothing: the session still waits on "install?" with its draft
  const keptF = await request('GET', `/api/sessions/${F}`);
  const keptFSession = (keptF.json && keptF.json.session) || {};
  check(noReplace.status === 409 && keptF.status === 200 && keptFSession.skill && keptFSession.skill.state === 'review' && !keptFSession.archived && fs.existsSync(path.join(dataDir, 'scratch', F, 'draft', 'npm-run', 'SKILL.md')) && !told.some((e) => e.type === 'session.removed' && e.id === F), `a failed install (a skill of that name there, no "replace"): the session and its draft stay (${noReplace.status} · GET ${keptF.status} ${keptFSession.skill && keptFSession.skill.state})`);
  const withReplace = await request('POST', '/api/skills/review', { session: F, action: 'install', place: 'repo', replace: true });
  const replaced = installedText('replace', withReplace, rvF.text);
  const goneF = await request('GET', `/api/sessions/${F}`);
  const card2 = (await request('GET', `/api/skills?session=${S3.id}`)).json.skills.find((s) => s.key === skillKey('npm-run'));
  // the session starts in FULL: the mock's command that writes into the work folder is refused by the fence (no BOSS),
  // its command that runs the draft's script goes through by the mode
  const cmdFenced = fevs.find((e) => e.type === 'approval.auto' && e.id === `${F}:c-out`);
  const cmdRan = fevs.find((e) => e.type === 'approval.auto' && e.id === `${F}:c-run`);
  const cmdBoss = fevs.filter((e) => e.type === 'approval.request');
  check(cmdFenced && cmdFenced.reason === 'fence:skill' && cmdFenced.decision === 'deny' && cmdRan && cmdRan.reason === 'mode:full' && cmdRan.decision === 'allow' && !cmdBoss.length, `a skill session in FULL: a command that writes into the work folder is refused by the fence, running the draft's script goes ahead, no BOSS (${JSON.stringify({ out: cmdFenced && [cmdFenced.reason, cmdFenced.decision], run: cmdRan && [cmdRan.reason, cmdRan.decision], boss: cmdBoss.map((e) => e.tool) })})`);
  check(fixR.status === 200 && df.turns.length === 2 && fenced && fenced.decision === 'deny' && !fs.existsSync(path.join(ws, 'smith-outside.txt')) && rvF.mode === 'fix' && !rvF.problems.length && rvF.places.repo.exists && noReplace.status === 409 && /Replace/.test(noReplace.json.error) && withReplace.status === 200 && withReplace.json.removed === true && goneF.status === 404 && !fs.existsSync(path.join(dataDir, 'scratch', F)) && card2.card.plus === 1 && card2.card.history.some((h) => h.what === 'fixed'), `"change": a wrong first draft gets one more turn by itself; a write in the work folder is refused (the fence); the same name is replaced only with "replace"; +1; the change's session is deleted after install (fix ${fixR.status} ${JSON.stringify(fixR.json).slice(0, 160)}, ${df.turns.length} turns, ${noReplace.status} ${noReplace.json && noReplace.json.error}, GET ${goneF.status}, plus ${card2 && card2.card.plus})`);

  // cancel: the draft goes, nothing is installed
  const fixC = await request('POST', '/api/skills/fix', { session: S3.id, key: skillKey('npm-run'), text: 'another change' });
  requireStep('start next fix', fixC, fixC.json?.session);
  const C = fixC.json.session;
  const reviewC = await metaUntil(C, (m) => m.skill && m.skill.state === 'review');
  requireStep('next fix review', reviewC, reviewC.json?.session?.skill?.state === 'review');
  check(fs.readFileSync(repoFile, 'utf8') === replaced, 'the next fix changes only its draft');
  const cancel = await request('POST', '/api/skills/review', { session: C, action: 'cancel' });
  const afterC = (await request('GET', `/api/sessions/${C}`)).json.session;
  const lateInstall = await request('POST', '/api/skills/review', { session: C, action: 'install' });
  check(cancel.status === 200 && afterC && afterC.archived && afterC.skill.state === 'cancelled' && !fs.existsSync(path.join(dataDir, 'scratch', C, 'draft')) && fs.readFileSync(repoFile, 'utf8') === replaced && lateInstall.status === 409, `"cancel": the draft goes, the skill stays as it was, nothing more can be installed (${fixC.status} ${cancel.status} ${lateInstall.status})`);
  fs2.close();
  // M and F were deleted by their install; the cancelled one stays (archived) until the sweep's KEEP_DAYS
  await request('DELETE', `/api/sessions/${C}`);
  fs.rmSync(repoSkill, { recursive: true, force: true });
  await request('PUT', '/api/skills/settings', { find: 'off' });
  const before = (await request('GET', `/api/skills/candidates?session=${S3.id}`)).json.last;
  const S4 = await candTurn();
  await sleep(600);
  const after = (await request('GET', `/api/skills/candidates?session=${S4.id}`)).json.last;
  check(after && before && after.at === before.at && after.turnId === before.turnId, '"off": the turn is not read');
  fs1.close();
  await request('PUT', '/api/orchestrator/config', { backstage: { model: 'auto', jobs: { prohibitions: 'same', bossLine: 'same', skills: 'off' } } });
  for (const S of [S1, S2, S3, S4]) await request('DELETE', `/api/sessions/${S.id}`);

  for (const x of [cc, cx, gk, mk, sl]) await request('DELETE', `/api/sessions/${x.S.id}`);
  // the home skills would go to every later turn: taken away
  fs.rmSync(path.join(home, 'my-home'), { recursive: true, force: true });
  await sleep(10);
}
