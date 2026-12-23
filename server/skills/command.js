// A prompt that starts with /<name> asks for one skill by name (the input's slash menu, web/js/slash.js; docs/skills.md
// "スラッシュで呼ぶ"). The words the person typed stay in the LOG (display); what the AI gets depends on its harness
// (CAPS.skills, server/harness/*.js):
//   'claude'  Claude Code runs /<name> itself when it sees the skill (its .claude/skills, ~/.claude/skills, or the
//             folder of links it is given): the prompt goes as typed. A skill it does not see (one the AI may not start
//             itself: disable-model-invocation) gets the words below, with the path of its SKILL.md
//   'roots'   Codex: the skill as an input item of its own ({ type: 'skill', name, path }, codex.js) and the words
//   'text'    the ACP agents (Gemini CLI, Grok): the words, with the path of its SKILL.md to read
//   'tool'    our own loop and the mock: use_skill opens a skill it is given; another one comes inline (SKILL.md's text)
// A /<name> that is no skill (Claude Code's own /compact, a typo) goes as typed. /compact in a session of our own loop
// (or the mock) is no prompt at all: the session CRUNCHes its conversation (compactCommand, server/sessions.js).
import fs from 'node:fs';
import { listSkills, givenSkills, LIMITS } from './index.js';

const SLASH = /^\s*\/([a-z0-9][a-z0-9-]{0,39})(?:[ \t]+|\r?\n|$)/;

// the text of a prompt: a string, or the text parts of a list (images beside it)
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n') : '');

// the same prompt with its text replaced (the first text part of a list; images stay)
function withText(content, text) {
  if (!Array.isArray(content)) return text;
  let done = false;
  const out = [];
  for (const p of content) {
    if (p && p.type === 'text') {
      if (!done) out.push({ ...p, text });
      done = true;
    } else out.push(p);
  }
  if (!done) out.unshift({ type: 'text', text });
  return out;
}

// "/compact" or "/compact <what to keep>" (text only: no picture beside it) → { focus }, else null
export function compactCommand(content) {
  if (typeof content !== 'string' && !(Array.isArray(content) && content.every((p) => p && p.type === 'text'))) return null;
  const m = /^\s*\/compact(?:[ \t]+|\r?\n|$)([\s\S]*)$/.exec(textOf(content));
  return m ? { focus: m[1].trim() } : null;
}

// "/review" or "/review <target>" (text only: no picture beside it) → { target }, else null
export function reviewCommand(content) {
  if (typeof content !== 'string' && !(Array.isArray(content) && content.every((p) => p && p.type === 'text'))) return null;
  const m = /^\s*\/review(?:[ \t]+|\r?\n|$)([\s\S]*)$/.exec(textOf(content));
  return m ? { target: m[1].trim() } : null;
}

// built-in and harness-specific slash commands shown in SlashMenu (web/js/slash.js), ordered:
// Crunch Code common commands first, then commands for the session's current harness.
// Skill-smith, character-studio and review sessions do not offer slash commands.
// GameMaster sessions offer /btw only (not /compact, /rewind or /review).
const COMPACT_HARNESSES = new Set(['claude-code', 'codex', 'antigravity']);
const REVIEW_HARNESSES = { 'claude-code': 'Claude Code', codex: 'Codex' };
export function slashCommands({ kind = null, provider = 'openai', harness = null } = {}) {
  if (kind === 'skill' || kind === 'character' || kind === 'review') return [];
  const btwCmd = {
    name: 'btw',
    scope: 'common',
    icon: '💬',
    descKey: 'skills.slash.cmd.btw',
    hintKey: 'skills.slash.hint.btw',
  };
  if (kind === 'gm') return [btwCmd];
  const out = [];
  const isHarness = provider === 'harness';
  if (!isHarness || COMPACT_HARNESSES.has(harness)) {
    const codex = isHarness && harness === 'codex';
    out.push({
      name: 'compact',
      scope: 'common',
      icon: '🔨',
      descKey: codex ? 'skills.slash.cmd.compactCodex' : 'skills.slash.cmd.compact',
      ...(codex ? {} : { hintKey: 'skills.slash.hint.compact' }),
    });
  }
  out.push({
    name: 'rewind',
    scope: 'common',
    icon: '◀',
    descKey: 'skills.slash.cmd.rewind',
  });
  out.push(btwCmd);
  if (isHarness && REVIEW_HARNESSES[harness]) {
    out.push({
      name: 'review',
      scope: 'harness',
      harness,
      harnessLabel: REVIEW_HARNESSES[harness],
      icon: '🔍',
      descKey: 'skills.slash.cmd.review',
      hintKey: 'skills.slash.hint.review',
    });
  }
  return out;
}

// the skills a person can call by name: one per name, in the list's order (repo, home, claude, agents, then the CLIs'
// own folders), not those that say user-invocable: false, nor one that can't be read
export function callableSkills(list) {
  const seen = new Set();
  const out = [];
  for (const s of list.skills) {
    if (seen.has(s.name) || s.userInvocable === false) continue;
    if (s.problems.includes('unreadable') || s.problems.includes('noFrontmatter')) continue;
    seen.add(s.name);
    out.push(s);
  }
  return out;
}

// → { skill, rest } when the prompt starts with /<name> of a skill (rest: the words after the name), else null
export function slashSkill(content, list) {
  const text = textOf(content);
  const m = SLASH.exec(text);
  if (!m) return null;
  const skill = callableSkills(list).find((s) => s.name === m[1]);
  return skill ? { skill, rest: text.slice(m[0].length).trim() } : null;
}

// Claude Code sees a skill by itself: its own folders, or a link to it in the folder it is given (givenSkills)
const claudeSees = (s, given) => s.place === 'claude' || (s.place === 'cli' && s.where === 'claude') || given.has(s.key);

const fwd = (p) => String(p).replace(/\\/g, '/');
const askFor = (rest) => rest || '(Nothing more was asked: do what the skill is for.)';

// → { content, skill, call } for a turn: content is what this harness gets; skill the skill asked for (null: none);
// call { name, path } is the skill as Codex's own input item ('roots' only)
export function skillPrompt(content, { workspace, caps = 'text', list = null } = {}) {
  if (!workspace) return { content, skill: null, call: null };
  let all = list;
  if (!all) {
    try {
      all = listSkills(workspace);
    } catch {
      return { content, skill: null, call: null };
    }
  }
  const hit = slashSkill(content, all);
  if (!hit) return { content, skill: null, call: null };
  const { skill: s, rest } = hit;
  const given = new Set(givenSkills(all).map((x) => x.key));
  const file = fwd(s.file);
  const named = `Use the skill "${s.name}" for this request (the person called it by name: /${s.name}).`;
  const withPath = `${named} Read its instructions first — ${file} — and follow them. Its scripts are in ${fwd(s.dir)}.\n\n${askFor(rest)}`;
  if (caps === 'claude') return { content: claudeSees(s, given) ? content : withText(content, withPath), skill: s, call: null };
  if (caps === 'roots') return { content: withText(content, `${named}\n\n${askFor(rest)}`), skill: s, call: { name: s.name, path: s.file } };
  if (caps === 'tool') {
    if (given.has(s.key)) return { content: withText(content, `${named} Open it with use_skill first, then follow it.\n\n${askFor(rest)}`), skill: s, call: null };
    // one use_skill does not open (another CLI's folder, or one the AI may not start itself): its SKILL.md inline
    let text = '';
    try {
      text = fs.readFileSync(s.file, 'utf8').slice(0, LIMITS.file);
    } catch {
      return { content: withText(content, withPath), skill: s, call: null };
    }
    return { content: withText(content, `${named} Its instructions (SKILL.md, from ${fwd(s.dir)}):\n<skill name="${s.name}">\n${text}\n</skill>\n\n${askFor(rest)}`), skill: s, call: null };
  }
  return { content: withText(content, withPath), skill: s, call: null };
}
