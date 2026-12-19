// LAB Problem Swarm (docs/internal/lab-mode.md 3-2, 3-6): evolves the population of exploration questions and
// hypotheses (Q1..Qk) across generations using verified progress as fitness and Closed-Doors failure reasons as
// negative constraints.
//   seed({ goal, openProblems, width })       -> initial generation-1 questions
//   recordOutcome(questionId, result)         -> updates fitness (= verified progress) and records failureReasons
//   evolve({ gen, width, closedDoors, findings, notes, targetRegistry, stagnant })
//                                             -> selection / crossover / mutation (+ user/GM notes) for gen >= 2
//   top(n) / list() / forGeneration(gen)      -> view helpers for prompts, snapshot() and GM party_read
// Persisted as append-only JSONL in DATA_DIR/lab/runs/<id>/questions.jsonl.
import fs from 'node:fs';
import { maskText } from './report.js';

export const AUDIT_CLASSES = ['boundary-input', 'authz-bypass', 'state-desync', 'race-condition', 'parser-confusion', 'resource-abuse'];
export const OPTIMIZE_CLASSES = ['algorithmic', 'caching-memo', 'data-layout', 'allocation-cut', 'fast-path', 'batching-io'];

const ZERO_REASONS = new Set(['tamper_detected', 'scope_denied', 'known_spec', 'duplicate', 'not_reproduced', 'refuted_fp', 'no_claim']);
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// quantitative fitness (= verified progress) for one branch outcome (docs/internal/lab-mode.md 3-2)
export function scoreProgress({ verifyPassed = false, refutePassed = false, confirmPassed = false, verified = false, chained = false, scoreGain = 0, failureReason = '' } = {}) {
  if (failureReason && ZERO_REASONS.has(failureReason)) return 0;
  let score = 0;
  if (verifyPassed) score += 0.4;
  if (refutePassed) score += 0.2;
  if (confirmPassed) score += 0.15;
  if (verified) score += 1.0;
  if (verified && chained) score += 0.5;
  if (Number.isFinite(scoreGain) && scoreGain > 0) score += Math.min(1.5, Number(scoreGain) * 2);
  return Math.round(score * 1000) / 1000;
}

export class ProblemSwarm {
  constructor({ track = 'audit', goal = '', file = null } = {}) {
    this.track = track === 'optimize' ? 'optimize' : 'audit';
    this.goal = clip(goal, 400);
    this.file = file;
    this.questions = [];
    this.seq = 0;
    this.classIdx = 0;
  }

  classes() {
    return this.track === 'optimize' ? OPTIMIZE_CLASSES : AUDIT_CLASSES;
  }

  nextClass(exclude = new Set()) {
    const pool = this.classes();
    for (let i = 0; i < pool.length; i++) {
      const c = pool[(this.classIdx + i) % pool.length];
      if (!exclude.has(c)) {
        this.classIdx = (this.classIdx + i + 1) % pool.length;
        return c;
      }
    }
    const c = pool[this.classIdx % pool.length];
    this.classIdx++;
    return c;
  }

  add({ gen, parentIds = [], operator = 'seed', title, targetSurface = '', hypothesisClass = '', constraints = [], prompt = '' }) {
    const q = {
      id: `Q${++this.seq}`,
      gen,
      parentIds: Array.isArray(parentIds) ? parentIds.slice(0, 4) : [],
      operator,
      title: clip(title || this.goal, 180),
      targetSurface: clip(targetSurface, 120),
      hypothesisClass: clip(hypothesisClass || this.nextClass(), 60),
      constraints: [...new Set((constraints || []).map((c) => clip(c, 160)).filter(Boolean))].slice(0, 12),
      prompt: clip(prompt, 400),
      fitness: 0,
      failureReasons: [],
      status: 'active',
      branches: [],
      createdAt: Date.now(),
    };
    this.questions.push(q);
    this.persist(q);
    return q;
  }

  persist(q) {
    if (!this.file) return;
    try {
      fs.appendFileSync(this.file, `${JSON.stringify(q)}\n`);
    } catch {
      /* folder gone */
    }
  }

  get(id) {
    return this.questions.find((q) => q.id === id) || null;
  }

  // generation 1 seed population from the goal, Target Registry open problems, and optional prior-run pitfalls
  seed({ width = 3, openProblems = [], priorPitfalls = [] } = {}) {
    const n = Math.max(1, Number(width) || 3);
    const pitfallConstraints = (Array.isArray(priorPitfalls) ? priorPitfalls : [])
      .slice(0, 5)
      .map((p) => {
        if (!p || typeof p !== 'object') return '';
        const target = clip(maskText(p.approachTag || p.targetSurface || p.reason || ''), 80);
        const why = String(p.reason || 'failed');
        const cnt = Number(p.count) || 1;
        return `Avoid prior-run dead end: ${target} (${why}, ${cnt}x)`;
      })
      .filter(Boolean);
    const out = [];
    for (let i = 0; i < n; i++) {
      const prob = openProblems[i] || null;
      const cls = this.nextClass();
      const surface = prob ? prob.surface || prob.description || '' : '';
      const title = prob
        ? `${prob.description || prob.surface} (${cls})`
        : `${clip(this.goal, 110)} — ${cls}`;
      const prompt = this.track === 'optimize'
        ? `Investigate ${surface || 'the main hot path'} using a ${cls} optimization angle.`
        : `Probe ${surface || 'the target code'} for ${cls} defects with a minimal harness reproduction.`;
      out.push(this.add({ gen: 1, parentIds: [], operator: 'seed', title, targetSurface: surface, hypothesisClass: cls, constraints: pitfallConstraints, prompt }));
    }
    return out;
  }

  // record Cascade feedback for one branch assigned to questionId
  recordOutcome(questionId, outcome = {}) {
    const q = this.get(questionId);
    if (!q) return null;
    if (outcome.branchId && !q.branches.includes(outcome.branchId)) q.branches.push(outcome.branchId);
    const delta = scoreProgress(outcome);
    if (delta > 0) {
      q.fitness = Math.round(Math.max(q.fitness, delta) * 1000) / 1000;
      if (outcome.verified) q.status = 'verified';
    }
    if (outcome.failureReason) {
      q.failureReasons.push({
        reason: String(outcome.failureReason),
        stage: Number(outcome.stage) || 0,
        branchId: outcome.branchId || null,
        targetSurface: clip(outcome.targetSurface || q.targetSurface, 120),
        approachTag: clip(outcome.approachTag || '', 80),
        summary: clip(maskText(outcome.summary || ''), 180),
      });
      if (q.fitness === 0) q.status = 'stalled';
    }
    this.persist(q);
    return q;
  }

  // evolve the next generation's questions (gen >= 2) using selection, crossover, mutation, user/GM notes, and Taster feedback
  evolve({ gen, width = 3, closedDoors = [], findings = [], notes = [], targetRegistry = null, stagnant = false, tasterFeedback = '' } = {}) {
    const n = Math.max(1, Number(width) || 3);
    const prev = this.questions.filter((q) => q.gen === gen - 1);
    const allSorted = this.questions.slice().sort((a, b) => b.fitness - a.fitness || b.gen - a.gen);
    const parents = allSorted.filter((q) => q.fitness > 0);
    const failed = prev.filter((q) => q.fitness === 0);
    // mark zero-fitness questions from the previous generation as closed so mutation avoids repeating them
    for (const fq of failed) {
      if (fq.status !== 'closed') {
        fq.status = 'closed';
        this.persist(fq);
      }
    }
    const failConstraints = [];
    for (const d of (closedDoors || []).slice(-8)) {
      const tag = d.approachTag || d.targetSurface || d.branchId;
      failConstraints.push(`Avoid ${tag} (${d.reason}${d.summary ? `: ${clip(d.summary, 80)}` : ''})`);
    }
    for (const fq of failed) {
      for (const fr of fq.failureReasons.slice(-2)) {
        failConstraints.push(`Prior failure on ${fr.targetSurface || fq.hypothesisClass}: ${fr.reason}`);
      }
    }
    const tasterNote = clip(maskText(tasterFeedback || ''), 240);
    if (tasterNote) failConstraints.push(`Taster direction: ${clip(tasterNote, 140)}`);
    const baseConstraints = [...new Set(failConstraints)].slice(0, 7);
    const next = [];

    // 1. User / GM TELL NOW notes become directed questions for this generation
    for (const rawNote of (notes || []).slice(-2)) {
      if (next.length >= n) break;
      const text = clip(maskText(rawNote), 240);
      if (!text) continue;
      next.push(
        this.add({
          gen,
          parentIds: parents[0] ? [parents[0].id] : [],
          operator: 'note',
          title: `Steer: ${clip(text, 140)}`,
          targetSurface: parents[0]?.targetSurface || '',
          hypothesisClass: this.nextClass(),
          constraints: baseConstraints,
          prompt: `Follow this user/GM guidance for generation ${gen}: ${text}`,
        }),
      );
    }

    // 1b. Chef → Taster orthogonal push from the previous generation
    if (tasterNote && next.length < n) {
      const tasterOpen = targetRegistry && typeof targetRegistry.nextOpen === 'function' ? targetRegistry.nextOpen(1)[0] || null : null;
      next.push(
        this.add({
          gen,
          parentIds: parents[0] ? [parents[0].id] : [],
          operator: 'taster',
          title: `Taster shift: ${clip(tasterNote, 130)}`,
          targetSurface: tasterOpen ? tasterOpen.surface : '',
          hypothesisClass: this.nextClass(new Set(next.map((q) => q.hypothesisClass))),
          constraints: baseConstraints,
          prompt: `Orthogonal push from previous generation's Taster feedback: ${tasterNote}`,
        }),
      );
    }

    // 2. Crossover: combine two promising parents or two verified findings into a compound / hybrid question
    const verifiedFindings = (findings || []).filter((f) => f.state === 'verified');
    if (next.length < n && !stagnant) {
      if (parents.length >= 2) {
        const [p1, p2] = parents;
        const surf = [p1.targetSurface, p2.targetSurface].filter(Boolean).join(' + ') || 'cross-boundary';
        next.push(
          this.add({
            gen,
            parentIds: [p1.id, p2.id],
            operator: 'crossover',
            title: this.track === 'optimize'
              ? `Combine ${clip(p1.hypothesisClass, 30)} + ${clip(p2.hypothesisClass, 30)} on ${clip(surf, 60)}`
              : `Chain ${p1.id} (${clip(p1.targetSurface || p1.hypothesisClass, 40)}) with ${p2.id} (${clip(p2.targetSurface || p2.hypothesisClass, 40)})`,
            targetSurface: surf,
            hypothesisClass: this.track === 'optimize' ? 'hybrid-design' : 'compound-chain',
            constraints: [...baseConstraints, `Build on progress from ${p1.id} (fitness ${p1.fitness}) and ${p2.id} (fitness ${p2.fitness})`],
            prompt: this.track === 'optimize'
              ? `Cross over the winning mechanisms from ${p1.id} (${p1.title}) and ${p2.id} (${p2.title}) into a single cleaner optimization.`
              : `Test whether the surfaces from ${p1.id} (${p1.title}) and ${p2.id} (${p2.title}) combine into a higher-impact defect or exploit chain.`,
          }),
        );
      } else if (verifiedFindings.length >= 2) {
        const [f1, f2] = verifiedFindings.slice(-2);
        const surf = [f1.provenance?.targetSurface || f1.targetSurface || f1.id, f2.provenance?.targetSurface || f2.targetSurface || f2.id].join(' + ');
        next.push(
          this.add({
            gen,
            parentIds: [f1.questionId, f2.questionId].filter(Boolean),
            operator: 'crossover',
            title: `Chain ${f1.id} + ${f2.id}: ${clip(f1.title, 50)} × ${clip(f2.title, 50)}`,
            targetSurface: surf,
            hypothesisClass: 'compound-chain',
            constraints: baseConstraints,
            prompt: `Attempt to chain verified findings ${f1.id} and ${f2.id} into a compound defect (record chainedFrom: ["${f1.id}", "${f2.id}"]).`,
          }),
        );
      }
    }

    // 3. Selection: retain and refine the strongest parent question
    if (next.length < n && parents.length >= 1 && !stagnant) {
      const elite = parents[0];
      elite.status = elite.status === 'verified' ? 'verified' : 'selected';
      const eliteFailures = elite.failureReasons.slice(-3).map((fr) => `Resolve ${fr.reason} on ${fr.targetSurface || elite.targetSurface}`);
      next.push(
        this.add({
          gen,
          parentIds: [elite.id],
          operator: 'select',
          title: `Deepen ${elite.id}: ${clip(elite.title, 120)}`,
          targetSurface: elite.targetSurface,
          hypothesisClass: elite.hypothesisClass,
          constraints: [...eliteFailures, ...baseConstraints],
          prompt: this.track === 'optimize'
            ? `Deepen the winning direction from ${elite.id} (fitness ${elite.fitness}): push ${elite.targetSurface || 'the target'} further without regressing tests.`
            : `Deepen the promising lead from ${elite.id} (fitness ${elite.fitness}) around ${elite.targetSurface || 'the same surface'} and check adjacent edge cases.`,
        }),
      );
    }

    // 4. Mutation: fill remaining slots by shifting surface (Target Registry open problems) and hypothesis class
    const usedClasses = new Set([...failed.map((f) => f.hypothesisClass), ...next.map((q) => q.hypothesisClass)]);
    const open = targetRegistry && typeof targetRegistry.nextOpen === 'function' ? targetRegistry.nextOpen(n) : [];
    let openIdx = 0;
    while (next.length < n) {
      const deadParent = failed[next.length % Math.max(1, failed.length)] || prev[0] || null;
      const cls = this.nextClass(usedClasses);
      usedClasses.add(cls);
      const target = open[openIdx++] || null;
      const surface = target ? target.surface : '';
      const mutConstraints = [
        ...(deadParent ? [`Mutated away from zero-fitness ${deadParent.id} (${deadParent.hypothesisClass}${deadParent.targetSurface ? ` @ ${deadParent.targetSurface}` : ''})`] : []),
        ...baseConstraints,
      ];
      next.push(
        this.add({
          gen,
          parentIds: deadParent ? [deadParent.id] : [],
          operator: 'mutate',
          title: surface ? `Explore ${clip(surface, 90)} via ${cls}` : `Pivot to ${cls} for ${clip(this.goal, 90)}`,
          targetSurface: surface,
          hypothesisClass: cls,
          constraints: mutConstraints,
          prompt: this.track === 'optimize'
            ? `Mutate strategy: avoid prior dead ends and try a ${cls} change${surface ? ` targeting ${surface}` : ''}.`
            : `Mutate hypothesis: pivot away from failed classes and probe ${surface || 'an unexplored surface'} for ${cls} issues.`,
        }),
      );
    }
    return next;
  }

  forGeneration(gen) {
    return this.questions.filter((q) => q.gen === gen);
  }

  list() {
    return this.questions.slice();
  }

  top(n = 5) {
    return this.questions
      .slice()
      .sort((a, b) => b.fitness - a.fitness || b.gen - a.gen)
      .slice(0, n)
      .map((q) => ({
        id: q.id,
        gen: q.gen,
        operator: q.operator,
        parentIds: q.parentIds,
        title: maskText(q.title),
        targetSurface: maskText(q.targetSurface),
        hypothesisClass: q.hypothesisClass,
        fitness: q.fitness,
        failures: q.failureReasons.length,
        status: q.status,
      }));
  }
}
