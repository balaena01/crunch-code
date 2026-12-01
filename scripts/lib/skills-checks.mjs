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
  const sk = await import('../../server/skills/index.js');
  const us = await import('../../server/skills/usage.js');
  const { turnSkills } = await import('../../server/skills/turn.js');
  const api = await import('../../server/skills/api.js');

  // SKILL.md's header: plain, quoted, folded and literal text, one level of nested keys; none at all
  const fm = sk.parseFrontmatter('---\nname: a-skill\ndescription: >\n  Takes two\n  lines.\nwhen_to_use: "after a \\"change\\""\nnotes: |\n  one\n  two\nmetadata:\n  crunch-icon: "📸"\n  crunch-color: \'#4FD8FF\'\n---\nBody\n');
  check(fm.data.name === 'a-skill' && fm.data.description === 'Takes two lines.' && fm.data.when_to_use === 'after a "change"' && fm.data.notes === 'one\ntwo' && fm.data.metadata['crunch-icon'] === '📸' && fm.body === 'Body\n', `SKILL.md's header is read (${JSON.stringify(fm.data)})`);
  check(sk.parseFrontmatter('# no header').error === 'noFrontmatter' && sk.lookOf({ 'crunch-icon': '📸', 'crunch-color': '#4FD8FF' }).color === '#4fd8ff' && sk.lookOf({ 'crunch-icon': 'abc', 'crunch-color': 'red' }).icon === '🃏', 'a SKILL.md without a header is told; the card look takes an emoji and a #rrggbb colour only');

  // the places: a repository (git) with a skill at its root and one in a sub folder, the home skills, Codex's place
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-skills-'));
  fs.mkdirSync(path.join(repo, '.git'));
  const work = path.join(repo, 'app');
  makeSkill(path.join(repo, '.claude', 'skills'), 'shot', 'Take screenshots.', { extra: 'metadata:\n  crunch-icon: "📸"\n', files: { 'scripts/shot.mjs': 'console.log(1)\n', 'scripts/blob.bin': Buffer.from([1, 0, 2]) } });
  makeSkill(path.join(work, '.claude', 'skills'), 'app-only', 'Only in the app folder.');
  makeSkill(path.join(repo, '.claude', 'skills'), 'bad-name', 'x').toString();
  fs.writeFileSync(path.join(repo, '.claude', 'skills', 'bad-name', 'SKILL.md'), '---\nname: other\n---\nno description\n');
  makeSkill(sk.HOME_SKILLS, 'my-notes', 'My own notes.');
  makeSkill(sk.HOME_SKILLS, 'shot', 'A home skill with the same name.');
  makeSkill(path.join(repo, '.agents', 'skills'), 'codex-one', 'In Codex’s place.');
  const list = sk.listSkills(work, { cli: false });
  const by = (key) => list.skills.find((s) => s.key === key);
  const rk = (name, base = repo) => `repo:${path.resolve(base).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']()}:${name}`;
  check(path.resolve(list.root) === path.resolve(repo) && list.skills.map((s) => s.place).join() === 'repo,repo,repo,home,home,agents' && by(rk('shot')) && by(rk('app-only', work)) && by('home:my-notes') && list.repoDirs.length === 2, `the places, outermost first: the repository's root and sub folder, home, Codex's place (${list.skills.map((s) => s.key).join(' | ')})`);
  const shot = by(rk('shot'));
  check(shot.look.icon === '📸' && shot.files.map((f) => f.path).join() === 'SKILL.md,scripts/blob.bin,scripts/shot.mjs' && /^[0-9a-f]{16}$/.test(shot.hash) && shot.problems.join() === 'sameName' && by('home:shot').problems.includes('sameName'), `a skill's look, files and mark; the same name in repo and home is marked on both (${JSON.stringify(shot.problems)})`);
  check(by(rk('bad-name')).problems.includes('nameMismatch') && by(rk('bad-name')).problems.includes('noDescription'), `a header whose name is not the folder's, and no description, are told (${by(rk('bad-name')).problems})`);

  // what each harness gets
  const given = sk.givenSkills(list).map((s) => s.key);
  check(given.includes(rk('shot')) && !given.includes('home:shot') && given.includes('home:my-notes') && given.includes('agents:' + path.resolve(repo).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']() + ':codex-one'), `the skills handed over by words or use_skill: one per name, the repo's first (${given.length})`);
  const text = sk.skillsText(work);
  check(text.startsWith('# Skills (Crunch Code)') && text.includes(`- shot: Take screenshots. — ${path.join(repo, '.claude', 'skills', 'shot', 'SKILL.md')}`) && text.includes('- my-notes: My own notes.') && !text.includes('A home skill with the same name'), `the words for an ACP agent: name, description and the SKILL.md's path`);
  check(sk.codexRoots(work).join('|') === [path.join(repo, '.claude', 'skills'), path.join(work, '.claude', 'skills'), sk.HOME_SKILLS].join('|') && sk.homeRoot() === sk.HOME_ROOT, `Codex gets the repo's .claude/skills folders and the home folder; Claude Code gets the home root for --add-dir (${sk.codexRoots(work).length})`);
  for (let i = 0; i < 30; i++) makeSkill(path.join(work, '.claude', 'skills'), `many-${String(i).padStart(2, '0')}`, `A long description number ${i} `.repeat(6).trim());
  const long = sk.skillsText(work, { usesOf: (k) => (k.endsWith(':many-29') ? 50 : 0) });
  const order = [...long.matchAll(/^- (many-\d\d)/gm)].map((m) => m[1]);
  check(long.length <= sk.LIMITS.text && /- many-29: A long description number 29/.test(long) && /^- many-\d\d — /m.test(long) && /more skills not listed here/.test(long) && order.join() === [...order].sort().join(), `past ${sk.LIMITS.text} characters: the most used keep their description, then names only, then left out (said in a last line); the list keeps its order (${long.length} characters)`);
  for (let i = 0; i < 30; i++) fs.rmSync(path.join(work, '.claude', 'skills', `many-${String(i).padStart(2, '0')}`), { recursive: true });

  // use_skill
  const u1 = sk.useSkill(work, { name: 'shot' });
  const u2 = sk.useSkill(work, { name: 'shot', file: 'scripts/shot.mjs' });
  const u3 = sk.useSkill(work, { name: 'nope' });
  const u4 = sk.useSkill(work, { name: 'shot', file: '../../.git/config' });
  check(u1.ok && u1.output.includes('The steps of shot.') && u1.output.includes('scripts/shot.mjs') && u2.ok && u2.output.includes('console.log(1)') && !u3.ok && /The skills are: .*shot/.test(u3.output) && !u4.ok, 'use_skill opens SKILL.md or one of the skill\'s own files, and names the skills for an unknown name; a path out of the folder is not opened');

  // telling a use from each harness's tool call
  const skills = list.skills;
  const abs = (rel) => path.join(repo, '.claude', 'skills', 'shot', rel);
  const C = (name, args, harness) => us.callSkill({ name, args: JSON.stringify(args) }, { skills, workspace: work, harness });
  const hits = {
    claude: C('Skill', { skill: 'shot' }, 'claude-code'),
    plugin: C('Skill', { skill: 'some-plugin:shot' }, 'claude-code'),
    unknown: C('Skill', { skill: 'treg' }, 'claude-code'),
    codex: C('shell', { command: `cat '${abs('SKILL.md')}'`, cwd: '.' }, 'codex'),
    codexRel: C('shell', { command: `node ../.claude/skills/shot/scripts/shot.mjs --phone` }, 'codex'),
    acp: C('Read', { path: abs('SKILL.md') }, 'grok'),
    gemini: C('activate_skill', { name: 'my-notes' }, 'gemini'),
    own: C('use_skill', { name: 'shot' }, null),
    none: C('shell', { command: 'npm test' }, 'codex'),
    other: C('Read', { file_path: path.join(repo, 'README.md') }, 'claude-code'),
  };
  check(hits.claude.skill.key === rk('shot') && hits.plugin.skill.key === rk('shot') && hits.unknown.skill.key === 'cli:claude:treg' && hits.unknown.skill.standIn, `Claude Code's Skill tool: a listed name, a plugin's name, a name not listed (a CLI's own skill) (${hits.unknown.skill.key})`);
  check(hits.codex && hits.codex.skill.key === rk('shot') && hits.codex.how === 'path' && hits.codexRel && hits.codexRel.skill.key === rk('shot') && hits.acp && hits.acp.skill.key === rk('shot') && hits.gemini.skill.key === 'home:my-notes' && hits.own.skill.key === rk('shot') && !hits.none && !hits.other, 'Codex (a command naming the folder, absolute or relative), an ACP read, activate_skill and use_skill are uses; other commands and reads are not');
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
  check(tp.prompt('/shot now') && counts.usesOf(rk('shot')) === 5 && !turnSkills({ workspace: work, harness: 'codex', usage: counts }).prompt('/shot now'), 'a /shot prompt counts for Claude Code (which runs it itself), not for another harness');
  counts.mark(shot, 'fixed', { by: 'smith', plus: true });
  counts.mark(shot, 'edited', { by: 'user' });
  check(counts.cardOf(rk('shot')).plus === 1 && counts.cardOf(rk('shot')).history.map((x) => x.what).join() === 'fixed,edited' && JSON.parse(fs.readFileSync(ufile, 'utf8')).skills[rk('shot')].uses === 5, 'an AI fix is +1, a hand edit only a line in the history; the counts are on disk');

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
  const f1 = api.readFile(work, rk('shot'), 'scripts/blob.bin');
  check(ro === 'err.skills.readOnly' && f1.binary === true && api.readFile(work, rk('shot'), 'scripts/shot.mjs').text === 'console.log(1)\n', 'Codex\'s place is read only; a binary file is not shown, a script is');
  const moved = api.moveItem(work, rk('app-only', work), 'home');
  const after = sk.listSkills(work, { cli: false });
  check(moved.key === 'home:app-only' && after.skills.some((s) => s.key === 'home:app-only') && !fs.existsSync(path.join(work, '.claude', 'skills', 'app-only')), `a skill moved to home is there and gone from the repo (${moved.key})`);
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
  check(deck.skills.some((s) => s.name === 'shot' && s.editable && s.card) && deck.harnesses[0].skills === 'claude' && deck.same.shot && deck.same.shot.length === 2, 'the deck: skills with their cards, the same names, how each harness gets them');

  // harnesses say how they take skills
  const { HarnessRegistry } = await import('../../server/harness/index.js');
  const hr = new HarnessRegistry();
  check(hr.caps('claude-code').skills === 'claude' && hr.caps('codex').skills === 'roots' && hr.caps('grok').skills === 'text' && hr.caps('gemini').skills === 'text', 'CAPS.skills: Claude Code reads them, Codex takes folders, the ACP agents get words');

  // the home skills are not the data folder (an AI runs their scripts); the rest of it still is
  const tools = await import('../../server/tools.js');
  check(!tools.touchesDataDir(`node ${path.join(sk.HOME_SKILLS, 'my-notes', 'scripts', 'x.mjs')}`) && tools.touchesDataDir(`type ${path.join(sk.SKILLS_DIR, 'usage.json')}`) && tools.touchesDataDir(`cd ${sk.HOME_SKILLS} && type ..\\..\\..\\config.json`), 'a command on the home skills is not a data-folder command; usage.json and climbing out are');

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

  fs.rmSync(path.join(sk.HOME_SKILLS, 'my-notes'), { recursive: true, force: true });
  fs.rmSync(path.join(sk.HOME_SKILLS, 'shot'), { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
}

// ── against the test server ─────────────────────────────────────────────
// tmp: the tests' work folder; dataDir: the test server's data folder
export async function skillsServerChecks({ check, request, sessionTurn, said, sleep, tmp, dataDir }) {
  const ws = path.join(tmp, 'skills-proj');
  fs.mkdirSync(ws, { recursive: true });
  makeSkill(path.join(ws, '.claude', 'skills'), 'demo-skill', 'A demo skill for the tests.', { files: { 'scripts/run.mjs': 'console.log("demo")\n' } });
  const home = path.join(dataDir, 'skills', 'home');
  makeSkill(path.join(home, '.claude', 'skills'), 'my-home', 'A home skill for the tests.');
  const turn = async (modelRef, text) => {
    const S = (await request('POST', '/api/sessions', { workspace: ws, modelRef })).json;
    const t = await sessionTurn(S.id, text, () => 'allow');
    await t.st.done;
    return { S, t, calls: t.evs.filter((e) => e.type === 'tool.call') };
  };
  const skillKey = (name) => `repo:${path.resolve(ws).replace(/\\/g, '/')[process.platform === 'win32' ? 'toLowerCase' : 'toString']()}:${name}`;

  // Claude Code: the Skill tool, then a Read of the same SKILL.md (one use); the home skills by --add-dir
  const cc = await turn('claude-code/default', 'use it [skill:demo-skill]');
  const ccSkill = cc.calls.filter((e) => e.skill);
  check(ccSkill.length === 2 && ccSkill[0].name === 'Skill' && ccSkill[0].skill.key === skillKey('demo-skill') && ccSkill[0].skill.uses === 1 && !ccSkill[0].skill.again && ccSkill[1].skill.again && said(cc.t).includes(`adddirs=`) && said(cc.t).includes(home), `Claude Code: the Skill call carries the card (once counted, the Read of its SKILL.md marked again), and the home skills come with --add-dir (${JSON.stringify(ccSkill.map((e) => e.skill))} ${said(cc.t).slice(-200)})`);

  // Codex: the extra folders, and a shell command reading the SKILL.md is a use
  const cx = await turn('codex/fake-codex', 'use it [skill:demo-skill]');
  const cxSkill = cx.calls.find((e) => e.skill);
  check(said(cx.t).includes(path.join(ws, '.claude', 'skills')) && said(cx.t).includes(path.join(home, '.claude', 'skills')) && cxSkill && cxSkill.name === 'shell' && cxSkill.skill.key === skillKey('demo-skill') && cxSkill.skill.uses === 2, `Codex: skills/extraRoots/set gets the repo's .claude/skills and the home skills; its command on the SKILL.md is a use (${said(cx.t).slice(0, 160)} · ${cxSkill && JSON.stringify(cxSkill.skill)})`);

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
  check(demo && demo.card.uses === 4 && demo.card.level === 2 && demo.rel === '.claude/skills/demo-skill' && (deck.skills || []).some((s) => s.key === 'home:my-home') && deck.harnesses.some((h) => h.id === 'codex' && h.skills === 'roots'), `GET /api/skills: the deck with the counts and how each harness gets them (${demo && JSON.stringify(demo.card)})`);
  const item = await request('GET', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}`);
  const file = await request('GET', `/api/skills/file?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}&path=scripts/run.mjs`);
  check(item.status === 200 && item.json.text.includes('A demo skill') && file.json.text === 'console.log("demo")\n', 'GET /api/skills/item and /file: SKILL.md and a script');
  const badPut = await request('PUT', '/api/skills/item', { session: cc.S.id, key: skillKey('demo-skill'), text: '---\nname: wrong\ndescription: x\n---\n' }, { 'X-Crunch-Lang': 'en' });
  const okPut = await request('PUT', '/api/skills/item', { session: cc.S.id, key: skillKey('demo-skill'), text: skillMd('demo-skill', 'Changed by hand.') });
  check(badPut.status === 400 && /folder name/.test(badPut.json.error) && okPut.status === 200 && okPut.json.text.includes('Changed by hand.'), `PUT /api/skills/item: a wrong name is refused in the requester's language, a good one is written (${badPut.json.error})`);
  const probeC = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'claude-code' })).json;
  const probeX = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'codex' })).json;
  const probeG = (await request('POST', '/api/skills/probe', { session: cc.S.id, harness: 'grok' })).json;
  check(probeC.can && probeC.names.includes('demo-skill') && probeC.names.includes('my-home') && probeX.can && probeX.names.includes('demo-skill') && probeX.names.includes('my-home') && probeG.can === false && probeG.how === 'text', `the check asks Claude Code (initialize) and Codex (skills/list) without a model call; an ACP agent cannot say (${JSON.stringify({ c: probeC.names, x: probeX.names, g: probeG })})`);
  const mv = await request('POST', '/api/skills/move', { session: cc.S.id, key: skillKey('demo-skill'), to: 'home' });
  const rm = await request('DELETE', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent('home:demo-skill')}`);
  check(mv.status === 200 && mv.json.key === 'home:demo-skill' && rm.status === 200 && !fs.existsSync(path.join(home, '.claude', 'skills', 'demo-skill')) && !fs.existsSync(path.join(ws, '.claude', 'skills', 'demo-skill')), 'POST /api/skills/move and DELETE /api/skills/item: moved to home, then removed');
  const gone = await request('GET', `/api/skills/item?session=${cc.S.id}&key=${encodeURIComponent(skillKey('demo-skill'))}`);
  check(gone.status === 404, `a skill that is gone: 404 (${gone.status})`);

  for (const x of [cc, cx, gk, mk]) await request('DELETE', `/api/sessions/${x.S.id}`);
  // the home skills would go to every later turn: taken away
  fs.rmSync(path.join(home, '.claude', 'skills', 'my-home'), { recursive: true, force: true });
  await sleep(10);
}
