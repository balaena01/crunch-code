// How often each skill is used: its card's LV (docs/skills.md). Kept in DATA_DIR/skills/usage.json, never in the
// repository (a count in git would change with every use).
//   uses   one per turn in which the skill was used (reading its SKILL.md and running its script twice is one use)
//   plus   how many times an AI changed it and the change was taken (+N on the card; written by the skill smith)
//   level  from uses, the same steps as the tool cards (web/js/economy.js CARD_LEVELS)
// A use is told from a tool call (callSkill), the same way for every harness:
//   Claude Code   the Skill tool ({ skill: "<name>" } or "<plugin>:<name>"); a prompt that starts with /<name>
//   Codex         a shell command that names a skill's SKILL.md or a file in its folder (it has no skill tool)
//   ACP agents    activate_skill ({ name }) (Gemini CLI), or a read / command naming a skill's files
//   our loop      use_skill ({ name })
// A Skill call for a name Crunch Code does not list (a CLI's own skill, e.g. from ~/.claude/skills of a plugin) is
// counted as cli:<harness>:<name>.

import fs from 'node:fs';
import path from 'node:path';
import { SKILLS_DIR } from './index.js';

export const USAGE_FILE = path.join(SKILLS_DIR, 'usage.json');
export const CARD_LEVELS = [1, 3, 8, 20, 50, 120, 300];
export const levelOf = (uses) => CARD_LEVELS.filter((n) => uses >= n).length;
const MAX_HISTORY = 30;

const slashes = (p) => String(p).replace(/\\/g, '/');
const low = (s) => (process.platform === 'win32' ? String(s).toLowerCase() : String(s));

// ── telling a use from a tool call ──────────────────────────────────────
const argsOf = (ev) => {
  if (ev.args && typeof ev.args === 'object') return ev.args;
  try {
    return JSON.parse(ev.args || '{}') || {};
  } catch {
    return { _text: String(ev.args || '') };
  }
};

// the text of a call's arguments where paths may be (a command, file paths, ACP locations)
function pathText(args) {
  const parts = [];
  const add = (v) => {
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === 'object') Object.values(v).forEach(add);
  };
  add(args);
  return low(slashes(parts.join('\n')));
}

// a skill's folder as it may be written in a command: absolute (first pass), through a turn's folder of links
// (skill-links/<id>/.claude/skills/<name>/, links.js), or by the end of its path from the repository
// (".crunch-code/skills/<name>/", ".claude/skills/<name>/", ".agents/skills/<name>/": a path from the root, or
// "../.crunch-code/…" from a sub folder; last pass)
const absForm = (skill) => `${low(slashes(path.resolve(skill.dir)))}/`;
const LINKED = /skill-links\/[^/\s'"]+\/\.claude\/skills\/([a-z0-9][a-z0-9-]{0,39})\//;
function tailForm(skill) {
  if (skill.place === 'repo') return `.crunch-code/skills/${low(skill.name)}/`;
  if (skill.place === 'claude') return `.claude/skills/${low(skill.name)}/`;
  if (skill.place === 'agents') return `.agents/skills/${low(skill.name)}/`;
  return null;
}
const hasTail = (text, tail) => text.startsWith(tail) || text.includes(`/${tail}`) || new RegExp(`(^|[\\s'"=(])${tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text);

// ev: a tool.call event; skills: listSkills(...).skills; harness: 'claude-code' | 'codex' | … | null
// → { skill, how } (skill may be a stand-in { key, name, place: 'cli' } for a name not listed) or null
export function callSkill(ev, { skills = [], workspace = null, harness = null } = {}) {
  if (!ev || !ev.name) return null;
  const name = String(ev.name);
  const a = argsOf(ev);
  const byName = (n) => {
    const want = String(n || '').trim().replace(/^\//, '');
    const bare = want.includes(':') ? want.split(':').pop() : want;
    if (!bare) return null;
    // the one handed over first (repo, home, claude, agents: the list's order), else a CLI's own
    const hit = skills.find((s) => s.name === bare && s.place !== 'cli') || skills.find((s) => s.name === bare);
    if (hit) return hit;
    const where = harness === 'claude-code' ? 'claude' : harness || 'agent';
    return { key: `cli:${where}:${want.toLowerCase().slice(0, 80)}`, name: want.slice(0, 80), place: 'cli', where, look: { icon: '🃏', color: '#ffe14f' }, standIn: true };
  };
  if (name === 'Skill' && a && typeof a.skill === 'string') return { skill: byName(a.skill), how: 'tool' };
  if ((name === 'use_skill' || name === 'activate_skill') && a && typeof a.name === 'string') {
    const s = byName(a.name);
    return s && !s.standIn ? { skill: s, how: 'tool' } : null;
  }
  // a path in the arguments: SKILL.md read, or a file of the folder used
  const text = pathText(a);
  if (!text || !/skills\//.test(text)) return null;
  for (const s of skills) if (!s.standIn && text.includes(absForm(s))) return { skill: s, how: 'path' };
  const linked = LINKED.exec(text);
  if (linked) {
    const s = byName(linked[1]);
    if (s && !s.standIn) return { skill: s, how: 'path' };
  }
  for (const s of skills) {
    const tail = tailForm(s);
    if (tail && hasTail(text, tail)) return { skill: s, how: 'path' };
  }
  return null;
}

// a prompt that starts with /<name> (Claude Code runs the skill itself) → the skill, or null
export function promptSkill(content, skills = []) {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n') : '';
  const m = /^\s*\/([a-z0-9][a-z0-9-]{0,39})(\s|$)/.exec(text);
  if (!m) return null;
  return skills.find((s) => s.name === m[1] && s.userInvocable !== false) || null;
}

// ── the counts ──────────────────────────────────────────────────────────
// key → { uses, lastAt, plus, name, place, history: [{ at, what: 'used' | 'made' | 'fixed' | 'edited', by?, sessionId? }] }
export class SkillUsage {
  constructor(file = USAGE_FILE) {
    this.file = file;
    this.data = null;
  }

  load() {
    if (this.data) return this.data;
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = v && typeof v === 'object' && !Array.isArray(v) && v.skills && typeof v.skills === 'object' ? v : { v: 1, skills: {} };
    } catch {
      this.data = { v: 1, skills: {} };
    }
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
      fs.renameSync(tmp, this.file);
    } catch {
      /* a count we could not keep: the next one tries again */
    }
  }

  get(key) {
    return this.load().skills[key] || null;
  }

  usesOf(key) {
    const r = this.get(key);
    return r ? r.uses || 0 : 0;
  }

  // one use (the caller counts a skill once per turn) → the card: { key, name, place, uses, level, levelUp, plus }
  note(skill, { sessionId = null } = {}) {
    const all = this.load().skills;
    const r = (all[skill.key] = all[skill.key] || { uses: 0, plus: 0, history: [] });
    const before = levelOf(r.uses || 0);
    r.uses = (r.uses || 0) + 1;
    r.lastAt = new Date().toISOString();
    r.name = skill.name;
    r.place = skill.place;
    // the first use since a skill session installed it (made) or changed it (fixed): said once (the QUEST LOG)
    const fresh = r.fresh === 'made' || r.fresh === 'fixed' ? r.fresh : null;
    delete r.fresh;
    this.save();
    const level = levelOf(r.uses);
    return { key: skill.key, name: skill.name, place: skill.place, uses: r.uses, level, levelUp: level > before && r.uses > 1, plus: r.plus || 0, next: CARD_LEVELS[level] || null, look: skill.look || null, sessionId, ...(fresh ? { fresh } : {}) };
  }

  // a line in the skill's history (made, fixed by an AI: plus +1, edited by hand)
  mark(skill, what, { by = null, sessionId = null, plus = false } = {}) {
    const all = this.load().skills;
    const r = (all[skill.key] = all[skill.key] || { uses: 0, plus: 0, history: [] });
    if (plus) r.plus = (r.plus || 0) + 1;
    // installed or changed by a skill session (smith.js): its next use is told as the first one since (note)
    if (by === 'smith' && (what === 'made' || what === 'fixed')) r.fresh = what;
    r.name = skill.name;
    r.place = skill.place;
    r.history = [...(r.history || []), { at: new Date().toISOString(), what, ...(by ? { by } : {}), ...(sessionId ? { sessionId } : {}) }].slice(-MAX_HISTORY);
    this.save();
    return r;
  }

  // a skill moved or removed: its record goes with it (to: the new key) or away
  move(fromKey, toKey = null) {
    const all = this.load().skills;
    const r = all[fromKey];
    if (!r) return;
    delete all[fromKey];
    if (toKey) all[toKey] = r;
    this.save();
  }

  // the card's numbers for the screen
  cardOf(key) {
    const r = this.get(key) || {};
    const uses = r.uses || 0;
    const level = levelOf(uses);
    return { uses, level, next: CARD_LEVELS[level] || null, plus: r.plus || 0, lastAt: r.lastAt || null, history: (r.history || []).slice(-MAX_HISTORY) };
  }

  // the counted skills that are not in the list (a CLI's own skill used by name): shown read only
  standIns(knownKeys) {
    const all = this.load().skills;
    return Object.keys(all)
      .filter((k) => k.startsWith('cli:') && !knownKeys.has(k))
      .map((k) => ({ key: k, name: all[k].name || k.split(':').pop(), place: 'cli', where: k.split(':')[1] || null }));
  }
}

export const usage = new SkillUsage();
