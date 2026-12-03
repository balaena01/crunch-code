// One turn's skill uses (server/sessions.js): each tool.call is checked (usage.js callSkill); a skill used in this
// turn is counted once (usage.json), and every call that uses it carries the skill's card on the event
// (ev.skill: the ARENA shows the skill's card on the SKILL CAST, the LOG names it). The skills are read at the
// first tool call of the turn, not before.
//   const t = turnSkills({ workspace, harness, sessionId });
//   t.prompt(content)      a prompt that starts with /<name> (Claude Code runs the skill itself) → card or null
//   t.toolCall(ev)         → card or null; sets ev.skill
//   t.used()               the cards of the skills used in this turn
import { listSkills } from './index.js';
import { callSkill, promptSkill, usage as sharedUsage } from './usage.js';

// what an event carries (no paths, no file contents)
const cardOn = (c, again) => ({ key: c.key, name: c.name, place: c.place, level: c.level, plus: c.plus, uses: c.uses, next: c.next, levelUp: again ? false : !!c.levelUp, look: c.look || null, ...(again ? { again: true } : c.fresh ? { fresh: c.fresh } : {}) });

export function turnSkills({ workspace, harness = null, sessionId = null, usage = sharedUsage } = {}) {
  let list = null;
  const seen = new Map(); // key → card
  const skills = () => {
    if (!list) {
      try {
        list = listSkills(workspace);
      } catch {
        list = { skills: [] };
      }
    }
    return list.skills;
  };
  const count = (skill, how) => {
    const known = seen.get(skill.key);
    if (known) return { card: known, again: true };
    const card = { ...usage.note(skill, { sessionId }), how };
    seen.set(skill.key, card);
    return { card, again: false };
  };
  return {
    prompt(content) {
      // every AI runs a skill called by name: Claude Code itself, the others from the words command.js writes
      if (!workspace) return null;
      const s = promptSkill(content, skills());
      return s ? count(s, 'prompt').card : null;
    },
    toolCall(ev) {
      if (!ev || !workspace) return null;
      // a cheap look first: most calls name no skill and no skills/ folder
      const text = typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args || {});
      if (!/^(Skill|use_skill|activate_skill)$/.test(String(ev.name || '')) && !/skills[\\/]/.test(text)) return null;
      const hit = callSkill(ev, { skills: skills(), workspace, harness });
      if (!hit) return null;
      const { card, again } = count(hit.skill, hit.how);
      ev.skill = cardOn(card, again);
      return card;
    },
    used() {
      return [...seen.values()];
    },
  };
}
