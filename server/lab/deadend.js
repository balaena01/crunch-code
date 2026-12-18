// LAB's Closed-Doors Index (DeadEnd ledger, docs/internal/lab-mode.md 3-1, 3-6): every candidate that fell at a gate,
// with why and what to learn from it. The next generation's prompts get promptBlock(); an escape branch gets
// forbiddenPatterns() as the things it must not try again.
import fs from 'node:fs';

export const REASONS = ['not_reproduced', 'refuted_fp', 'refuter_error', 'known_spec', 'duplicate', 'not_confirmed', 'test_failed', 'score_regressed', 'tamper_detected', 'scope_denied', 'no_claim', 'error'];
// what each reason teaches the next generation (English: the prompts are in English)
const LESSON = {
  not_reproduced: 'the harness ran the claimed reproduction and it did not reproduce; a claim without a working command is not evidence',
  refuted_fp: 'an independent refuter showed it was a false positive',
  refuter_error: 'the refuter harness failed to return a usable verdict (infra error, not a false positive; this surface remains open)',
  known_spec: 'it is documented, intended behaviour',
  duplicate: 'the same surface and defect was already recorded; look for a distinct surface or compound chain',
  not_confirmed: 'the candidate did not hold up under narrowed confirmation re-verification',
  test_failed: 'the fixed tests failed with this change',
  score_regressed: 'the measured score did not improve',
  tamper_detected: 'it changed a protected evaluator or test file; such a branch is disqualified',
  scope_denied: 'it used something outside the Scope Contract (port 3939, key files, origins)',
  no_claim: 'the branch gave no usable claim',
  error: 'the branch stopped with an error',
};
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

export class ClosedDoors {
  // file: closed-doors.jsonl of the run (appended as doors close), or null
  constructor(file = null) {
    this.file = file;
    this.doors = [];
  }

  add({ gen, branchId, questionId = null, targetSurface = '', approachTag = '', failedAtStage = 4, reason, summary = '', evidenceId = null, refutedByProvider = null, sameProvider = false }) {
    const why = REASONS.includes(reason) ? reason : 'error';
    const door = {
      id: `CD-${String(this.doors.length + 1).padStart(3, '0')}`,
      gen,
      branchId,
      questionId,
      targetSurface: clip(targetSurface, 120),
      approachTag: clip(approachTag, 80),
      failedAtStage,
      reason: why,
      summary: clip(summary, 300),
      lesson: LESSON[why],
      evidenceId,
      refutedByProvider,
      ...(sameProvider ? { sameProvider: true } : {}),
      at: Date.now(),
    };
    this.doors.push(door);
    if (this.file) {
      try {
        fs.appendFileSync(this.file, `${JSON.stringify(door)}\n`);
      } catch {
        /* the run's folder is gone: the index stays in memory */
      }
    }
    return door;
  }

  list() {
    return this.doors.slice();
  }

  get size() {
    return this.doors.length;
  }

  // the approaches and surfaces already closed: an escape branch may not use them again
  // (refuter_error is an infra failure, not a dead end, so it does not forbid the surface or approach)
  forbiddenPatterns() {
    const out = [];
    for (const d of this.doors) {
      if (d.reason === 'refuter_error') continue;
      if (d.approachTag && !out.includes(d.approachTag)) out.push(d.approachTag);
      if (d.targetSurface && !out.includes(`surface:${d.targetSurface}`)) out.push(`surface:${d.targetSurface}`);
    }
    return out.slice(0, 40);
  }

  // the block that goes into every prompt of the next generation ('' when no door is closed)
  promptBlock(max = 20) {
    if (!this.doors.length) return '';
    const rows = this.doors.slice(-max).map((d) => `- ${d.id} [${d.reason}] gen ${d.gen}, ${d.branchId}${d.approachTag ? `, approach "${d.approachTag}"` : ''}${d.targetSurface ? `, surface "${d.targetSurface}"` : ''}: ${d.summary || '-'} — lesson: ${d.lesson}${d.sameProvider ? ' (refuted by the same provider)' : ''}`);
    return ['## Closed doors (dead ends already tried — do not repeat them)', ...rows].join('\n');
  }
}
