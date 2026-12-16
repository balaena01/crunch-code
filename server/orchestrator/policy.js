// Who does a task (GUILD → POLICY).
//   candidates  preferred profiles, then profiles good at the type, then the default worker, then
//               (pool 'all-ready') the default worker's settings on every other ready model
//   filter      ready; tools for writing tasks; vision when the task needs it
//   score       (ok + 2m)/(n + 2) with m = the model's overall rate (a prior), plus a UCB
//               exploration bonus (at most maxExplorePerRun untried picks per run), a good-at and a
//               preferred-order bonus, minus a reuse penalty and a provider-limit penalty
//   strategies  fixed (first preferred) · round-robin (state.json pointer) · best (score)
//   tie-break   score → larger n → prefer index → shorter mean duration → candidate order → modelRef
//   bench       policy.bench lists models the policy never picks by itself ("provider/id", or
//               "provider/*" for a whole provider): no candidate, no suggestion, no retry, no
//               workflow pin. The player can still put one in a slot by hand.

import { msg, keyed } from '../i18n.js';
import { retiredModel } from '../settings.js';

export const providerOf = (ref) => String(ref || '').split('/')[0] || '?';
const pct = (x) => `${Math.round(x * 100)}%`;

// bench → (modelRef) => true when that model is on the bench
export function benchMatcher(bench) {
  const list = (Array.isArray(bench) ? bench : []).filter((x) => typeof x === 'string');
  const exact = new Set(list.filter((x) => !x.endsWith('/*')));
  const whole = new Set(list.filter((x) => x.endsWith('/*')).map((x) => x.slice(0, -2)));
  return (ref) => !!ref && (exact.has(ref) || whole.has(providerOf(ref)));
}

// the bench as a RAID uses it. The app puts the mock on the bench by itself (autoBench); in a session on the
// mock that entry does not count (the mock is the only model there: the demo, a first start without keys, the
// tests). A mock the user benched by hand ("mock/*", or benched again after bringing it back) stays benched.
// held(ref): a model whose plan window is used up (server/usage.js limitHolds) is benched until it resets.
export function raidBench(bench, sessionModelRef, held = null, autoBench = []) {
  const list = Array.isArray(bench) ? bench : [];
  const on = benchMatcher(list);
  const auto = new Set(autoBench || []);
  const byHand = benchMatcher(list.filter((x) => !(auto.has(x) && providerOf(x) === 'mock')));
  const mockSession = providerOf(sessionModelRef) === 'mock';
  return (ref) => (mockSession && providerOf(ref) === 'mock' ? byHand(ref) : on(ref)) || !!(held && ref && held(ref));
}

// "Opus 4.8" → { family: "opus", version: [4, 8] }: the first number with dots is the version, the rest of the
// label (letters and digits, lower case) is the name. null when the label has no version.
export function familyOf(label) {
  const s = String(label || '');
  const m = s.match(/\d+(?:\.\d+)*/);
  if (!m) return null;
  const family = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!/[a-z]/.test(family)) return null;
  return { family, version: m[0].split('.').map(Number) };
}

const newer = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
};

// models that have a newer version with the same name from the same provider → Map(ref → the newest
// { ref, label }) (models: [{ ref, provider, label }]); "Opus 4.8" and "Opus 5" → Opus 4.8 → Opus 5;
// "GPT-6-Sol" and "GPT-6.2-Sol" → GPT-6-Sol → GPT-6.2-Sol
export function newestVersions(models) {
  const best = new Map(); // provider|family → { version, ref, label } of the newest
  const parsed = [];
  for (const m of models || []) {
    const f = familyOf(m.label);
    if (!f || !m.ref) continue;
    const key = `${m.provider || providerOf(m.ref)}|${f.family}`;
    parsed.push({ ref: m.ref, key, version: f.version });
    const top = best.get(key);
    if (!top || newer(f.version, top.version)) best.set(key, { version: f.version, ref: m.ref, label: m.label });
  }
  const out = new Map();
  for (const p of parsed) {
    const top = best.get(p.key);
    if (newer(top.version, p.version)) out.set(p.ref, { ref: top.ref, label: top.label });
  }
  return out;
}

// the refs of the older versions (see newestVersions)
export const olderVersions = (models) => new Set(newestVersions(models).keys());

// a profile with its model filled in (null = the session's model)
function candidate(profile, modelRef, extra = {}) {
  return { profileId: profile.id, modelRef, effort: profile.effort || null, profile, ...extra };
}

export function candidatesFor(type, ctx) {
  const { profiles, policy, sessionModelRef } = ctx;
  const rule = (policy.rules && (policy.rules[type] || policy.rules['*'])) || { strategy: 'best' };
  const byId = new Map(profiles.profiles.map((p) => [p.id, p]));
  const benched = raidBench(policy.bench, sessionModelRef, ctx.held, policy.autoBench);
  const out = [];
  const seen = new Set();
  const push = (c) => {
    const key = `${c.profileId}|${c.modelRef}`;
    if (!c.modelRef || seen.has(key) || benched(c.modelRef)) return;
    seen.add(key);
    out.push({ ...c, order: out.length });
  };
  (rule.prefer || []).forEach((id, i) => {
    const p = byId.get(id);
    if (p) push(candidate(p, p.modelRef || sessionModelRef, { preferIdx: i }));
  });
  if (rule.allowOthers !== false || !(rule.prefer || []).length) {
    for (const p of profiles.profiles) if ((p.goodAt || []).includes(type)) push(candidate(p, p.modelRef || sessionModelRef));
    const def = byId.get(profiles.defaultWorker) || profiles.profiles[0];
    if (def) push(candidate(def, def.modelRef || sessionModelRef));
    // the mock answers with canned output: never pick it for a real-model session by itself
    const mockOk = providerOf(sessionModelRef) === 'mock';
    if (policy.pool !== 'profiles' && def) for (const m of ctx.models) if (m.ready && (mockOk || providerOf(m.ref) !== 'mock')) push(candidate(def, m.ref, { adhoc: true }));
  }
  return { rule, list: out };
}

// eligible candidates for a task, scored and sorted (best first)
export function rankCandidates(task, ctx, run = newRunState(), { exclude = [] } = {}) {
  const { stats, policy, providerLimits = {} } = ctx;
  const def = ctx.typeDef(task.type) || { writes: !!task.writes };
  const writes = !!task.writes;
  const { rule, list } = candidatesFor(task.type, ctx);
  const models = new Map(ctx.models.map((m) => [m.ref, m]));
  const eligible = list.filter((c) => {
    const m = models.get(c.modelRef) || (ctx.resolve && ctx.resolve(c.modelRef));
    if (!m || !m.ready) return false;
    if (writes && c.profile.tools === false) return false;
    if (task.needsVision && !m.vision) return false;
    if (exclude.some((x) => x.profileId === c.profileId && x.modelRef === c.modelRef)) return false;
    c.model = m;
    return true;
  });
  const N = eligible.reduce((a, c) => a + stats.bucket('models', c.modelRef, task.type).n, 0);
  const exploreOn = policy.explore > 0 && (!writes || policy.exploreWrites) && run.explored < policy.maxExplorePerRun;
  const anyTried = eligible.some((c) => stats.bucket('models', c.modelRef, task.type).n > 0);
  const scored = eligible.map((c) => {
    const b = stats.bucket('models', c.modelRef, task.type);
    const tot = stats.totals('models', c.modelRef);
    const m = (tot.ok + 1) / (tot.n + 2);
    const base = (b.ok + 2 * m) / (b.n + 2);
    let score = base;
    // UCB: a model tried less often for this type gets a bonus; untried picks are budgeted per run
    if (policy.explore > 0 && (b.n > 0 || exploreOn)) score += policy.explore * Math.sqrt(Math.log(N + 2) / (b.n + 1));
    const goodAt = (c.profile.goodAt || []).includes(task.type);
    if (goodAt) score += 0.08;
    if (c.preferIdx != null) score += 0.12 * (1 - c.preferIdx / Math.max(1, (rule.prefer || []).length));
    score -= 0.04 * (run.assigned.get(c.modelRef) || 0);
    const prov = providerOf(c.modelRef);
    const limit = providerLimits[prov] || providerLimits['*'] || 99;
    if ((run.providers.get(prov) || 0) >= limit) score -= 0.1;
    // a model whose plan is 90 % used or more (USAGE) goes after every other candidate
    const nearLimit = ctx.nearLimit ? ctx.nearLimit(c.modelRef) : null;
    return { ...c, n: b.n, ok: b.ok, meanMs: b.n ? b.ms / b.n : Infinity, base, score, goodAt, untried: b.n === 0, explores: b.n === 0 && anyTried, nearLimit };
  });
  scored.sort(
    (a, b) =>
      (a.nearLimit ? 1 : 0) - (b.nearLimit ? 1 : 0) ||
      b.score - a.score ||
      b.n - a.n ||
      (a.preferIdx == null ? Infinity : a.preferIdx) - (b.preferIdx == null ? Infinity : b.preferIdx) ||
      a.meanMs - b.meanMs ||
      a.order - b.order ||
      String(a.modelRef).localeCompare(String(b.modelRef)),
  );
  return { rule, list: scored, def };
}

export const newRunState = () => ({ explored: 0, assigned: new Map(), providers: new Map() });

export function reasonOf(c, lang = 'ja') {
  const parts = [];
  if (c.preferIdx != null) parts.push(msg(lang, 'orch.reason.preferred'));
  if (c.goodAt) parts.push(msg(lang, 'orch.reason.goodAt'));
  parts.push(c.n ? `${pct(c.base)} · ${c.ok}/${c.n}` : msg(lang, 'orch.reason.untried'));
  if (c.nearLimit) parts.push(msg(lang, 'orch.reason.nearLimit', { pct: c.nearLimit.pct }));
  return parts.join(' · ');
}

export function suggestionOf(c, lang) {
  const n = c.n || 0;
  const rate = n ? (c.ok + 1) / (n + 2) : null;
  const rank = !n ? '?' : rate >= 0.85 && n >= 5 ? 'S' : rate >= 0.7 ? 'A' : rate >= 0.55 ? 'B' : rate >= 0.4 ? 'C' : 'D';
  return { modelRef: c.modelRef, profileId: c.profileId, label: c.model ? c.model.label : c.modelRef, score: Math.round(c.score * 100) / 100, reason: reasonOf(c, lang), rank, ...(c.nearLimit ? { nearLimit: c.nearLimit.pct } : {}) };
}

// pick one candidate by the rule's strategy; bumpRR(type) → the round-robin pointer
// (a model near its plan's limit is picked only when nothing else is left)
function pick(task, ranked, ctx, { bumpRR }) {
  const { rule } = ranked;
  if (!ranked.list.length) return null;
  const room = ranked.list.filter((c) => !c.nearLimit);
  const list = room.length ? room : ranked.list;
  if (rule.strategy === 'fixed') return list.filter((c) => c.preferIdx != null).sort((a, b) => a.preferIdx - b.preferIdx)[0] || list[0];
  if (rule.strategy === 'round-robin') {
    const pool = list.some((c) => c.preferIdx != null) ? list.filter((c) => c.preferIdx != null).sort((a, b) => a.preferIdx - b.preferIdx) : list.slice().sort((a, b) => a.order - b.order);
    const i = bumpRR ? bumpRR(task.type) : 0;
    return pool[i % pool.length];
  }
  return list[0];
}

function note(run, c) {
  run.assigned.set(c.modelRef, (run.assigned.get(c.modelRef) || 0) + 1);
  const prov = providerOf(c.modelRef);
  run.providers.set(prov, (run.providers.get(prov) || 0) + 1);
  if (c.explores) run.explored++;
}

// → { slots, suggestions } for every task. `pinned` (workflow profiles) and `existing` slots win;
// fill=false only computes suggestions (authority Ⅱ leaves the slots to the player)
export function assign(tasks, ctx, { lang = 'ja', fill = true, existing = [], bumpRR } = {}) {
  const run = newRunState();
  const benched = raidBench(ctx.policy && ctx.policy.bench, ctx.sessionModelRef, ctx.held, ctx.policy && ctx.policy.autoBench);
  const slots = [];
  const suggestions = {};
  for (const t of tasks) {
    const ranked = rankCandidates(t, ctx, run);
    suggestions[t.id] = ranked.list.slice(0, 3).map((c) => suggestionOf(c, lang));
    const have = existing.find((s) => s.taskId === t.id);
    if (have) {
      if (retiredModel(have.modelRef)) throw keyed('err.modelUnknown', { ref: have.modelRef });
      slots.push(have);
      continue;
    }
    // a workflow's profile pin is applied by the policy too, so a benched model is skipped here
    if (t.profile) {
      const p = ctx.profiles.profiles.find((x) => x.id === t.profile);
      const ref = p && (p.modelRef || ctx.sessionModelRef);
      if (retiredModel(ref)) throw keyed('err.modelUnknown', { ref });
      const m = ref && !benched(ref) && ctx.resolve(ref);
      if (p && m && m.ready) {
        slots.push({ taskId: t.id, profileId: p.id, modelRef: ref, effort: p.effort || null, assignedBy: 'workflow', reason: p.name });
        continue;
      }
    }
    if (!fill) continue;
    const rule = ctx.policy.rules?.[t.type] || ctx.policy.rules?.['*'];
    for (const id of rule?.prefer || []) {
      const ref = ctx.profiles.profiles.find(p => p.id === id)?.modelRef;
      if (retiredModel(ref)) throw keyed('err.modelUnknown', { ref });
    }
    const c = pick(t, ranked, ctx, { bumpRR });
    if (!c) continue;
    note(run, c);
    slots.push({ taskId: t.id, profileId: c.profileId, modelRef: c.modelRef, effort: c.effort, assignedBy: 'policy', reason: reasonOf(c, lang) });
  }
  return { slots, suggestions };
}

// a retry: the best candidate not tried yet for this task, else the same one again
export function nextCandidate(task, ctx, tried) {
  const ranked = rankCandidates(task, ctx, newRunState(), { exclude: tried });
  const c = ranked.list[0];
  return c ? { profileId: c.profileId, modelRef: c.modelRef, effort: c.effort, assignedBy: 'policy', reason: 'retry' } : null;
}
