// GUILD → SKILLS (web/js/skills.js): the HTTP side. Every request names a session (its work folder decides the
// repository's skills). A skill is named by its key (server/skills/index.js), in the query or the body.
//   GET    /api/skills?session=<id>                 the deck: the skills, their cards, how each harness gets them
//   GET    /api/skills/item?session=&key=           one skill: SKILL.md, its files, its card and history
//   GET    /api/skills/file?session=&key=&path=     one file of a skill (text, up to 256 KB)
//   PUT    /api/skills/item {session, key, text}    SKILL.md written by hand (repo and home only); not a +N
//   DELETE /api/skills/item?session=&key=           the folder removed (repo and home only)
//   POST   /api/skills/move {session, key, to}      repo ↔ home (the folder is moved; its count goes with it)
//   POST   /api/skills/probe {session, harness}     which skills the harness sees, asked without a model call
//   GET    /api/skills/candidates?session=          the candidates (suggest.js): open, declined, made, the last read
//   GET    /api/skills/gm                           the new candidates from the sessions GameMaster made or watches
//   POST   /api/skills/candidates/act {session, id, action: make | decline | restore}
//                                                   make: a skill session starts (smith.js) → { session, candidate }
//   POST   /api/skills/fix {session, key, text}     a skill session that changes this skill → { session }
//   GET    /api/skills/review?session=<skill session>    its "install?": the draft, the checks, where it can go
//   POST   /api/skills/review {session, action: install | ask | test | cancel, place?, replace?, confirm?, text?,
//                               candidate?: declined | new}
//   PUT    /api/skills/settings {find: off | low | normal}   how often a turn is read for candidates
// The page's own action: no prohibition check (like the GRIMOIRE editors). Nothing here calls a model (make, fix
// and ask start a turn of the skill session, like sending a prompt).
import fs from 'node:fs';
import path from 'node:path';
import { listSkills, givenSkills, publicSkill, parseFrontmatter, readSkill, HOME_SKILLS, SKILLS_DIR, REPO_DIR, NAME, LIMITS } from './index.js';
import { slashCommands } from './command.js';
import { usage } from './usage.js';
import { readTextFile } from '../scratch-files.js';
import { redactText } from './digest.js';
import { HttpError } from '../sessions.js';
import { msg, reqLang } from '../i18n.js';

const keyed = (status, key, vars = {}) => Object.assign(new Error(key), { status, key, vars });
const slashes = (p) => String(p).replace(/\\/g, '/');
const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function viewerSkill(s, root) {
  const skill = publicSkill(s, root);
  return { ...skill, description: redactText(skill.description), whenToUse: redactText(skill.whenToUse), card: usage.cardOf(s.key) };
}

// the deck for a work folder
export function deckOf(workspace, { harnesses = null, commands = null } = {}) {
  const list = listSkills(workspace);
  // given: the one skill of its name that is handed over (repo, home, claude, agents: the first)
  const given = new Set(givenSkills(list).map((s) => s.key));
  const skills = list.skills.map((s) => ({ ...viewerSkill(s, list.root), given: given.has(s.key) }));
  const known = new Set(skills.map((s) => s.key));
  // a CLI's own skill used by name that is not in its folder (a plugin's skill): counted, shown read only
  const standIns = usage.standIns(known).map((x) => ({ ...x, rel: '', description: '', look: { icon: '🃏', color: '#ffe14f' }, files: [], problems: [], editable: false, standIn: true, card: usage.cardOf(x.key) }));
  const hx = harnesses && harnesses.snapshot ? harnesses.snapshot().map((h) => ({ id: h.id, label: h.label, ready: !!(h.installed && h.loggedIn), skills: harnesses.caps(h.id).skills })) : [];
  return { root: list.root, workspace, skills: [...skills, ...standIns], same: list.same, harnesses: hx, homeDir: slashes(HOME_SKILLS), ...(Array.isArray(commands) ? { commands } : {}) };
}

// the skill with this key in the work folder's list (throws 404)
function find(workspace, key) {
  const list = listSkills(workspace);
  const s = list.skills.find((x) => x.key === String(key || ''));
  if (!s) throw keyed(404, 'err.skills.unknown');
  return { s, list };
}
const editable = (s) => {
  if (s.place !== 'repo' && s.place !== 'home') throw keyed(403, 'err.skills.readOnly');
};

// SKILL.md written by hand: a header with name (= the folder) and description, at most LIMITS.file
export function checkSkillText(name, text) {
  const t = String(text == null ? '' : text);
  if (Buffer.byteLength(t) > LIMITS.file) throw keyed(400, 'err.skills.tooLarge');
  const fm = parseFrontmatter(t);
  if (fm.error) throw keyed(400, 'err.skills.noFrontmatter');
  if (fm.data.name && String(fm.data.name) !== name) throw keyed(400, 'err.skills.nameMismatch', { name });
  if (!String(fm.data.description || '').trim()) throw keyed(400, 'err.skills.noDescription');
  return t;
}

export function readItem(workspace, key) {
  const { s, list } = find(workspace, key);
  const { text = '' } = readTextFile(s.dir, 'SKILL.md');
  return { skill: viewerSkill(s, list.root), text };
}

export function readFile(workspace, key, rel) {
  const { s } = find(workspace, key);
  const want = slashes(String(rel || '')).replace(/^\.?\//, '');
  const f = s.files.find((x) => x.path === want);
  if (!f) throw keyed(404, 'err.skills.noFile');
  const result = readTextFile(s.dir, f.path);
  if (result.status) throw keyed(404, 'err.skills.noFile');
  if (result.size > LIMITS.file) return { path: f.path, size: result.size, text: '', tooLarge: true };
  if (result.binary) return { path: f.path, size: result.size, text: '', binary: true };
  return { path: f.path, size: result.size, text: result.text };
}

export function writeItem(workspace, key, text, { sessionId = null } = {}) {
  const { s } = find(workspace, key);
  editable(s);
  const t = checkSkillText(s.name, text);
  const tmp = `${s.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, t);
  fs.renameSync(tmp, s.file);
  usage.mark(s, 'edited', { by: 'user', sessionId });
  return readItem(workspace, key);
}

export function removeItem(workspace, key) {
  const { s, list } = find(workspace, key);
  editable(s);
  const base = s.place === 'home' ? HOME_SKILLS : path.dirname(s.dir);
  // only a folder right inside a skills folder (<repo>/.crunch-code/skills/<name>, DATA_DIR/skills/<name>)
  if (path.basename(base) !== 'skills' || !inside(base, s.dir) || path.dirname(s.dir) !== base || !NAME.test(s.name)) throw keyed(400, 'err.skills.badPlace');
  fs.rmSync(s.dir, { recursive: true, force: true });
  usage.move(s.key, null);
  return { removed: s.key, root: list.root };
}

// repo ↔ home: the folder is copied, then the old one removed; a name already there is refused
export function moveItem(workspace, key, to) {
  const { s, list } = find(workspace, key);
  editable(s);
  if (to !== 'home' && to !== 'repo') throw keyed(400, 'err.skills.badPlace');
  if (to === s.place) throw keyed(400, 'err.skills.samePlace');
  const destBase = to === 'home' ? HOME_SKILLS : path.join(list.root, REPO_DIR, 'skills');
  const dest = path.join(destBase, s.name);
  if (fs.existsSync(dest)) throw keyed(409, 'err.skills.exists', { name: s.name });
  fs.mkdirSync(destBase, { recursive: true });
  fs.cpSync(s.dir, dest, { recursive: true, errorOnExist: true });
  fs.rmSync(s.dir, { recursive: true, force: true });
  const moved = readSkill(dest, { place: to, base: to === 'home' ? SKILLS_DIR : list.root });
  usage.move(s.key, moved.key);
  usage.mark(moved, 'moved', { by: 'user' });
  return { key: moved.key };
}

// which skills a harness sees (Claude Code: initialize; Codex: skills/list) → { harness, names, can }
export async function probe(workspace, harnessId, harnesses) {
  if (!harnesses || !harnesses.has(harnessId)) throw keyed(404, 'err.harnessUnknown');
  const caps = harnesses.caps(harnessId);
  let seen = null;
  try {
    seen = await harnesses.seenSkills(harnessId, { cwd: workspace });
  } catch (err) {
    return { harness: harnessId, how: caps.skills, can: true, error: String((err && err.message) || err).slice(0, 200) };
  }
  if (!seen) return { harness: harnessId, how: caps.skills, can: false };
  return { harness: harnessId, how: caps.skills, can: true, names: [...new Set(seen.map((x) => x.name.split(':').pop()))] };
}

// the route; deps: { store (sessions), harnesses, scout (suggest.js SkillScout), smith (smith.js SkillSmith),
// readJson, sendJson }
export async function skillsRoute(req, res, url, p, m, { store, harnesses, scout = null, smith = null, readJson, sendJson }) {
  const q = url.searchParams;
  const sessionOf = (id) => store.get(String(id || ''));
  const uiLang = reqLang(req);
  // a keyed error becomes an HTTP error in the requester's language (index.js writes it)
  const asHttp = (err) => {
    if (err instanceof HttpError) return err;
    if (err && err.key) return new HttpError(err.status || 400, msg('ja', err.key, err.vars || {}), err.key, err.vars || {});
    return new HttpError(400, String((err && err.message) || err));
  };
  const call = (fn) => {
    try {
      return fn();
    } catch (err) {
      throw asHttp(err);
    }
  };
  const callAsync = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      throw asHttp(err);
    }
  };
  if (p === '/api/skills' && m === 'GET') {
    const s = sessionOf(q.get('session'));
    const model = store.settings && typeof store.settings.resolve === 'function' ? store.settings.resolve(s.modelRef) || store.settings.resolve(store.settings.defaultModel) : null;
    const commands = slashCommands({ kind: s.kind, provider: model ? model.provider : 'openai', harness: model && model.provider === 'harness' ? model.harness : null });
    return sendJson(res, 200, deckOf(s.workspace, { harnesses, commands }));
  }
  if (p === '/api/skills/item' && m === 'GET') return sendJson(res, 200, call(() => readItem(sessionOf(q.get('session')).workspace, q.get('key'))));
  if (p === '/api/skills/file' && m === 'GET') return sendJson(res, 200, call(() => readFile(sessionOf(q.get('session')).workspace, q.get('key'), q.get('path'))));
  if (p === '/api/skills/item' && m === 'PUT') {
    const b = await readJson(req, LIMITS.file + 8192);
    const s = sessionOf(b.session);
    return sendJson(res, 200, call(() => writeItem(s.workspace, b.key, b.text, { sessionId: s.id })));
  }
  if (p === '/api/skills/item' && m === 'DELETE') return sendJson(res, 200, call(() => removeItem(sessionOf(q.get('session')).workspace, q.get('key'))));
  if (p === '/api/skills/move' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    return sendJson(res, 200, call(() => moveItem(sessionOf(b.session).workspace, b.key, b.to)));
  }
  // the candidates (part B, suggest.js): the list, an answer (later / decline / restore), how often to look
  if (p === '/api/skills/candidates' && m === 'GET') {
    if (!scout) return sendJson(res, 200, { find: 'off', items: [], declined: [], made: [], last: null });
    return sendJson(res, 200, scout.list(sessionOf(q.get('session')).workspace));
  }
  // GameMaster's chat (web/js/gm-cards.js): the candidates still to answer (state new) that came from a session it
  // made or watches, each with that session (its card says "#3 title"); answered with candidates/act like GUILD
  if (p === '/api/skills/gm' && m === 'GET') {
    const gm = store.gm;
    if (!scout || !gm || typeof gm.watching !== 'function') return sendJson(res, 200, { items: [] });
    const kids = [...store.sessions.values()].filter((s) => s.kind !== 'gm' && s.kind !== 'skill' && gm.watching(s.id));
    const seen = new Map(); // candidate id → item
    const byRoot = new Map(); // a repository read once
    for (const s of kids) {
      let list = byRoot.get(s.workspace);
      if (!list) {
        try {
          list = scout.list(s.workspace).items || [];
        } catch {
          list = [];
        }
        byRoot.set(s.workspace, list);
      }
      for (const c of list) {
        if (c.state !== 'new' || seen.has(c.id) || !(c.from || []).some((f) => f && f.sessionId === s.id)) continue;
        seen.set(c.id, { candidate: c, session: { id: s.id, seq: s.seq, title: s.title, sigil: s.sigil, hue: s.hue } });
      }
    }
    return sendJson(res, 200, { items: [...seen.values()] });
  }
  if (p === '/api/skills/candidates/act' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    const ws = sessionOf(b.session).workspace;
    if (!scout) throw new HttpError(404, 'no candidates');
    if (String(b.action || '') === 'make') {
      if (!smith) throw new HttpError(404, 'no skill sessions');
      return sendJson(res, 200, call(() => smith.make({ fromSession: b.session, candidateId: b.id, uiLang })));
    }
    return sendJson(res, 200, { candidate: call(() => scout.act(ws, b.id, String(b.action || ''))) });
  }
  // the skill sessions (part C, smith.js)
  if (p === '/api/skills/fix' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    if (!smith) throw new HttpError(404, 'no skill sessions');
    return sendJson(res, 200, call(() => smith.fix({ fromSession: b.session, key: b.key, request: b.text, uiLang })));
  }
  if (p === '/api/skills/review' && m === 'GET') {
    if (!smith) throw new HttpError(404, 'no skill sessions');
    return sendJson(res, 200, await callAsync(() => smith.review(q.get('session'))));
  }
  if (p === '/api/skills/review' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    if (!smith) throw new HttpError(404, 'no skill sessions');
    return sendJson(res, 200, await callAsync(() => smith.act(b.session, b, { uiLang })));
  }
  if (p === '/api/skills/settings' && m === 'PUT') {
    const b = await readJson(req, 4096);
    if (!scout) throw new HttpError(404, 'no candidates');
    return sendJson(res, 200, call(() => scout.setSettings(b)));
  }
  if (p === '/api/skills/probe' && m === 'POST') {
    const b = await readJson(req, 16 * 1024);
    const ws = sessionOf(b.session).workspace;
    let r;
    try {
      r = await probe(ws, String(b.harness || ''), harnesses);
    } catch (err) {
      return call(() => {
        throw err;
      });
    }
    return sendJson(res, 200, r);
  }
  return sendJson(res, 404, { error: 'unknown endpoint' });
}
