// The planner: objective → tasks. Three sources:
//   model     the planner model answers PLAN_SCHEMA JSON (structured.js), then normalizePlan
//   workflow  a declarative workflow is expanded (keys → ids, {{objective}} filled in)
//   user      authority Ⅲ: the player builds the board; "specify" fills the empty specs
// normalizePlan makes any plan safe to run: ids t1…, known types, no cycles, at most maxTasks,
// and same-level writers that touch the same files are put one after the other.

import fs from 'node:fs';
import path from 'node:path';
import { gitBranch } from '../settings.js';

const TASK_ITEM = {
  type: 'object',
  required: ['type', 'title'],
  properties: {
    id: { type: 'string' },
    type: { type: 'string' },
    title: { type: 'string' },
    spec: { type: 'string' },
    dependsOn: { type: 'array', items: { type: 'string' } },
    files: { type: 'array', items: { type: 'string' } },
    acceptance: { type: 'string' },
    commitTitle: { type: 'string' },
  },
};
// commitTitle: the English title for the git commits (the RAID's merge, each task's commit and merge), whatever
// language the other fields are in
// brief: what every worker and the reviewer must know that is not in their own task (the session's agent writes it
// from its conversation with the user; they never see that conversation)
export const PLAN_SCHEMA = { type: 'object', required: ['tasks'], properties: { summary: { type: 'string' }, brief: { type: 'string' }, commitTitle: { type: 'string' }, workflowId: { type: 'string' }, tasks: { type: 'array', minItems: 1, items: TASK_ITEM } } };
export const SPECIFY_SCHEMA = {
  type: 'object',
  required: ['tasks'],
  properties: { brief: { type: 'string' }, commitTitle: { type: 'string' }, tasks: { type: 'array', items: { type: 'object', required: ['id', 'spec'], properties: { id: { type: 'string' }, title: { type: 'string' }, commitTitle: { type: 'string' }, spec: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, acceptance: { type: 'string' } } } } },
};
export const BRIEF_MAX = 4000;

// the words in front of a plan written by the session's own agent, in its conversation with the user (Raid.askSession)
const FROM_SESSION = [
  'You are the agent in this conversation with the user. The work the user just asked for will now be done by a party of other agents (workers), in parallel; then a reviewer judges it.',
  'The workers and the reviewer do NOT see this conversation. They see only the user\'s latest message, your "brief" and their own task. So:',
  '- Use what you and the user found and decided in this conversation: the files and lines, the problems, the order of priority, what the user ruled out.',
  `- "brief": what every worker must know that is not in its own task: what the user wants and why, the decisions made in this conversation, constraints, things not to do. At most ${BRIEF_MAX} characters, written for someone who has not read the conversation.`,
  '- Each task\'s "spec" stands on its own: which files and lines, what is wrong, what to change, and how to check it ("acceptance").',
  '- You may read files to check details. Do not change anything now: the workers do the changes.',
];

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// a commit title from the planner → one line of at most 70 characters, or null: empty, not a string, or not
// English (Japanese, Chinese or Korean letters in it). "Crunch Code:" in front is taken off (the commit adds it)
const CJK = /[ᄀ-ᇿ　-鿿가-힯豈-﫿＀-￯]/;
export function commitTitle(raw) {
  if (typeof raw !== 'string') return null;
  const line = (raw.split(/\r?\n/).find((l) => l.trim()) || '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  const t = short(line.replace(/^\s*crunch code\s*:\s*/i, ''), 70);
  return t && !CJK.test(t) ? t : null;
}
const QUESTION = /[?？]\s*$|^(what|why|how|where|which|who|explain|is|are|does|can)\b|教えて|とは[?？]?$|なぜ|どうやって|調べて|説明して/i;
export const isQuestion = (s) => QUESTION.test(String(s || '').replace(/\[[^\]]*\]/g, '').trim());

// words a model may use for a built-in type
const ALIASES = {
  implementation: 'implement', build: 'implement', code: 'implement', coding: 'implement', feature: 'implement', fix: 'debug', bugfix: 'debug',
  testing: 'test', tests: 'test', qa: 'test', documentation: 'docs', doc: 'docs', readme: 'docs', investigate: 'research', explore: 'research',
  analysis: 'research', plan: 'design', planning: 'design', architecture: 'design', frontend: 'ui', css: 'ui', cleanup: 'refactor', verify: 'review', audit: 'review',
};

function mapType(raw, known, readOnly) {
  const t = String(raw || '').trim().toLowerCase();
  if (known.has(t) && t !== 'integrate') return t;
  if (ALIASES[t] && known.has(ALIASES[t])) return ALIASES[t];
  return readOnly ? 'research' : 'implement';
}

// ── planner prompt ──────────────────────────────────────────────────────
function listing(workspace) {
  try {
    return fs
      .readdirSync(workspace, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') || e.name === '.github')
      .slice(0, 60)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .join('  ');
  } catch {
    return '(unreadable)';
  }
}

function readmeHead(workspace) {
  for (const n of ['README.md', 'readme.md', 'README.txt', 'README']) {
    try {
      return fs.readFileSync(path.join(workspace, n), 'utf8').split(/\r?\n/).slice(0, 40).join('\n');
    } catch {
      /* next */
    }
  }
  return '';
}

export const PLANNER_SYSTEM = [
  'You are the planner of Crunch Code, a harness that runs several coding agents in parallel (a RAID).',
  'Split the objective into a few focused tasks that different workers can do. Answer with one JSON object only.',
].join('\n');

const COMMIT_TITLE_RULE = '- "commitTitle": the title of the git commit, one line in English of at most 70 characters, saying what changes: one for the whole objective, and one for each task. Write it in English even when the other fields are in another language.';

// fromSession: written by the session's own agent, in its conversation (the conversation is its context); note:
// what the agent hears first (the last RAID's result it has not heard yet)
export function plannerPrompt({ objective, catalog, maxTasks, isolation, workflows = [], workspace, readOnly, hint, fromSession = false, note = '' }) {
  const types = catalog.map((t) => `| ${t.id} | ${t.writes ? 'yes' : 'no'} | ${short(t.role || t.label || '', 110)} |`);
  return [
    ...(note ? [note, ''] : []),
    '# Plan this objective',
    '',
    ...(fromSession ? [...FROM_SESSION, ''] : []),
    '## Objective',
    objective,
    ...(hint ? ['', '## Player hint for this plan', hint] : []),
    '',
    '## Task types',
    '| type | writes files | role |',
    '|---|---|---|',
    ...types,
    '',
    '## Rules',
    `- At most ${maxTasks} tasks. Fewer is better: one task per real piece of work.`,
    readOnly ? '- READ ONLY mode: use only types that do not write files.' : '- End with a review task when files change.',
    isolation === 'worktree' || isolation === 'savepoint'
      ? '- Writing tasks run in parallel, each in its own git worktree, and are merged at the end. Parallel writers must touch different files; if two tasks need the same file, make one depend on the other.'
      : '- Writing tasks run one at a time in the same folder.',
    '- List the files each writing task is expected to touch in "files".',
    '- "dependsOn" lists the ids of tasks that must finish first. Each spec says exactly what to do and how to tell it is done.',
    COMMIT_TITLE_RULE,
    '- Do not run tools that change anything. Reading files is fine.',
    ...(workflows.length ? ['', '## Saved workflows (set "workflowId" only if one fits much better than a custom plan)', ...workflows.map((w) => `- ${w.id}: ${w.title}${w.description ? ` — ${short(w.description, 100)}` : ''}`)] : []),
    '',
    '## The folder',
    `- Path: ${workspace}`,
    `- Git branch: ${gitBranch(workspace) || '(not a git repository)'}`,
    `- Top level: ${listing(workspace)}`,
    ...(readmeHead(workspace) ? ['- README (first 40 lines):', '```', readmeHead(workspace), '```'] : []),
    '',
    '## Answer',
    `One JSON object: {"summary": "one sentence",${fromSession ? ' "brief": "what every worker must know",' : ''} "commitTitle": "Add the login form", "tasks": [{"id": "t1", "type": "research", "title": "short title", "commitTitle": "Find where the login is handled", "spec": "what to do", "dependsOn": [], "files": [], "acceptance": "how to tell it is done"}]}`,
  ].join('\n');
}

export function specifyPrompt({ objective, tasks, fromSession = false, brief = '' }) {
  return [
    '# Write the missing task specs',
    '',
    ...(fromSession ? [...FROM_SESSION, ...(brief ? [] : ['- Also write "brief" (see above).']), ''] : []),
    '## Objective',
    objective,
    ...(brief ? ['', '## Brief (already written)', brief] : []),
    '',
    '## Tasks (fill in "spec" for each; keep ids)',
    ...tasks.map((t) => `- ${t.id} · ${t.type} · ${t.title || '(no title)'}${t.spec ? ` — current spec: ${short(t.spec, 200)}` : ''}${t.dependsOn && t.dependsOn.length ? ` (after ${t.dependsOn.join(', ')})` : ''}`),
    '',
    COMMIT_TITLE_RULE,
    '',
    'Answer with one JSON object: {"commitTitle": "Add the login form", "tasks": [{"id": "t1", "title": "short title", "commitTitle": "Find where the login is handled", "spec": "what to do", "files": [], "acceptance": "how to tell it is done"}]}',
  ].join('\n');
}

// ── fallback ────────────────────────────────────────────────────────────
// when the planner cannot give usable JSON: build + review, or one research task for a question
export function fallbackPlan(objective, { readOnly }) {
  const spec = short(objective, 4000);
  if (readOnly || isQuestion(objective)) return [{ id: 't1', type: 'research', title: short(objective, 60) || 'Research', spec, dependsOn: [] }];
  return [
    { id: 't1', type: 'implement', title: short(objective, 60) || 'Implement', spec, dependsOn: [] },
    { id: 't2', type: 'review', title: 'Review the change', spec: `Review the change made for: ${spec}`, dependsOn: ['t1'] },
  ];
}

// ── normalize ───────────────────────────────────────────────────────────
// raw tasks (model / client / workflow) → runnable tasks. Options:
//   catalog   type definitions;  maxTasks  cap;  readOnly  READ mode (writers become read-only)
export function normalizePlan(raw, { catalog, maxTasks = 6, readOnly = false } = {}) {
  const known = new Map(catalog.map((t) => [t.id, t]));
  const knownIds = new Set(known.keys());
  const list = (Array.isArray(raw) ? raw : []).filter((t) => t && typeof t === 'object').slice(0, Math.max(1, maxTasks));
  const idMap = new Map();
  const tasks = list.map((t, i) => {
    const id = `t${i + 1}`;
    if (t.id != null && !idMap.has(String(t.id))) idMap.set(String(t.id), id);
    const type = mapType(t.type, knownIds, readOnly);
    const def = known.get(type);
    const out = {
      id,
      type,
      title: short(t.title || `${type} ${i + 1}`, 80),
      spec: String(t.spec == null ? '' : t.spec).slice(0, 6000),
      acceptance: String(t.acceptance || '').slice(0, 1000),
      files: (Array.isArray(t.files) ? t.files : []).map((f) => String(f).replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean).slice(0, 30),
      dependsOn: (Array.isArray(t.dependsOn) ? t.dependsOn : []).map(String),
      writes: !!(def && def.writes) && !readOnly,
      level: 0,
      status: 'pending',
    };
    if (t.profile) out.profile = String(t.profile);
    const ct = commitTitle(t.commitTitle);
    if (ct) out.commitTitle = ct;
    return out;
  });
  // dependencies: old ids → new ids; unknown and self references are dropped
  for (const t of tasks) t.dependsOn = [...new Set(t.dependsOn.map((d) => idMap.get(d) || (tasks.some((x) => x.id === d) && !idMap.has(d) ? d : null)).filter((d) => d && d !== t.id))];
  breakCycles(tasks);
  addLevels(tasks);
  addFileDeps(tasks);
  return tasks;
}

// list order wins: a dependency on an earlier task can never close a loop, so those are all kept;
// a dependency on a later task is kept only when it does not close one. Unknown ids are dropped.
export function breakCycles(tasks) {
  const idx = new Map(tasks.map((t, i) => [t.id, i]));
  const kept = new Map(tasks.map((t) => [t.id, new Set()]));
  const reaches = (from, to, seen = new Set()) => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    for (const d of kept.get(from) || []) if (reaches(d, to, seen)) return true;
    return false;
  };
  let cut = 0;
  for (const t of tasks) for (const d of t.dependsOn) if (idx.has(d) && idx.get(d) < idx.get(t.id)) kept.get(t.id).add(d);
  for (const t of tasks) {
    for (const d of t.dependsOn) {
      if (!idx.has(d) || idx.get(d) < idx.get(t.id)) continue;
      if (reaches(d, t.id)) cut++;
      else kept.get(t.id).add(d);
    }
  }
  for (const t of tasks) t.dependsOn = t.dependsOn.filter((d) => kept.get(t.id).has(d));
  return cut;
}

export function hasCycle(tasks) {
  const copy = tasks.map((t) => ({ id: t.id, dependsOn: [...(t.dependsOn || [])] }));
  return breakCycles(copy) > 0;
}

// level = the longest chain of dependencies below a task (0 = can start at once)
export function addLevels(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map();
  const lv = (t, depth = 0) => {
    if (memo.has(t.id)) return memo.get(t.id);
    if (depth > tasks.length) return 0;
    const v = t.dependsOn.length ? 1 + Math.max(...t.dependsOn.map((d) => (byId.get(d) ? lv(byId.get(d), depth + 1) : 0))) : 0;
    memo.set(t.id, v);
    return v;
  };
  for (const t of tasks) t.level = lv(t);
}

// writers on the same level whose expected files overlap would conflict: the later one waits
export function addFileDeps(tasks) {
  for (let guard = 0; guard < tasks.length * tasks.length; guard++) {
    let changed = false;
    for (let i = 0; i < tasks.length && !changed; i++) {
      for (let j = i + 1; j < tasks.length && !changed; j++) {
        const a = tasks[i];
        const b = tasks[j];
        if (!a.writes || !b.writes || a.level !== b.level || !a.files.length || !b.files.length) continue;
        if (!a.files.some((f) => b.files.includes(f))) continue;
        b.dependsOn.push(a.id);
        addLevels(tasks);
        changed = true;
      }
    }
    if (!changed) return;
  }
}

// ── workflows ───────────────────────────────────────────────────────────
// phases → tasks. A task depends on every task of the previous phase unless dependsOn says
// otherwise; count makes copies; spec null is left empty for "specify"
export function expandWorkflow(wf, objective) {
  const keyIds = new Map();
  let prev = [];
  const out = [];
  for (const ph of wf.phases || []) {
    const phaseIds = [];
    for (const t of ph.tasks || []) {
      const ids = [];
      for (let c = 0; c < (t.count || 1); c++) {
        const id = `w${out.length + 1}`;
        ids.push(id);
        const deps = t.dependsOn ? t.dependsOn.flatMap((k) => keyIds.get(k) || []) : prev;
        out.push({
          id,
          type: t.type,
          title: t.title ? `${t.title}${t.count > 1 ? ` ${c + 1}` : ''}` : `${ph.title} · ${t.type}${t.count > 1 ? ` ${c + 1}` : ''}`,
          spec: t.spec ? String(t.spec).replace(/\{\{\s*objective\s*\}\}/g, objective) : '',
          dependsOn: [...deps],
          ...(t.profile ? { profile: t.profile } : {}),
        });
      }
      keyIds.set(t.key, ids);
      phaseIds.push(...ids);
    }
    prev = phaseIds;
  }
  return out;
}
