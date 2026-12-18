// LAB's output (Cascade stage 7, docs/internal/lab-mode.md 5-2):
//   maskText(s)                     secrets, e-mail addresses, the home folder and the user name taken out
//   auditReport(state, 'md'|'json') the Verified ledger with its evidence and reproduction steps (masked)
//   optimizeSummary(state)          score per generation and the surviving branches
//   readPatch(runDir, branchId)     the change a branch made (kept by branch.js collect)
//   applyPatch({ patch, workspace }) the change written into the user's folder; refused file by file when the user's
//                                   file is no longer what the branch started from (a conflict), all-or-nothing
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanText } from '../diagnostics.js';
import { relInside } from './scope.js';

const EMAIL = /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
export const maskText = (s) => cleanText(String(s == null ? '' : s)).replace(EMAIL, '[email]');

// Shared masked excerpt for branch/finding evidence (used by both run.js snapshot() and host.js view())
export function evidenceExcerpt(e) {
  if (!e || typeof e !== 'object') return '';
  const bits = [];
  const lastCmd = Array.isArray(e.commands) && e.commands.length ? e.commands[e.commands.length - 1]?.command : e.cmd || '';
  if (lastCmd) bits.push(`$ ${lastCmd}`);
  const tailText = e.outputTail || e.stdout || e.stderr || e.summary || '';
  if (tailText) bits.push(String(tailText).trim().slice(0, 260));
  return maskText(bits.join('\n')).slice(0, 320);
}

// Shared generation summary matching persisted generations.jsonl keys (escaped, branchIds, newFindingIds, newClosedDoorIds, bestScoreAfter)
export function generationSummary(g) {
  if (!g || typeof g !== 'object') return null;
  return {
    gen: g.gen,
    escape: !!(g.escaped ?? g.escape),
    branches: Array.isArray(g.branchIds) ? g.branchIds.length : Number(g.branches) || 0,
    verified: Array.isArray(g.newFindingIds) ? g.newFindingIds.length : Number(g.verified) || 0,
    doors: Array.isArray(g.newClosedDoorIds) ? g.newClosedDoorIds.length : Number(g.doors) || 0,
    bestScore: g.bestScoreAfter ?? g.bestScore ?? null,
  };
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const mdCell = (s) => maskText(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fence = (s) => maskText(s).replace(/```/g, "'''");

const SEVERITY = ['critical', 'high', 'medium', 'low', ''];
const sevRank = (s) => {
  const i = SEVERITY.indexOf(String(s || '').toLowerCase());
  return i < 0 ? SEVERITY.length : i;
};

function findingJson(f, evidence) {
  const e = evidence.get(f.evidenceId) || {};
  return {
    id: f.id,
    title: maskText(f.title),
    severity: f.severity || '',
    state: f.state,
    summary: maskText(f.summary),
    provenance: f.provenance,
    checks: {
      ...f.checks,
      refutation: f.checks && f.checks.refutation ? { ...f.checks.refutation, reason: maskText(f.checks.refutation.reason) } : null,
      ...(f.checks && f.checks.confirmation ? { confirmation: { ...f.checks.confirmation, reason: maskText(f.checks.confirmation.reason || '') } } : {}),
    },
    ...(f.novelty ? { novelty: { ...f.novelty, reason: maskText(f.novelty.reason || '') } } : {}),
    ...(Array.isArray(f.chainedFrom) && f.chainedFrom.length ? { chainedFrom: f.chainedFrom } : {}),
    reproPath: f.reproPath ? maskText(f.reproPath) : '',
    expect: f.expect ? maskText(f.expect) : '',
    evidence: { id: e.id || f.evidenceId, commands: e.commands || [], exitCode: e.exitCode, metrics: e.metrics || {}, harnessExecuted: e.harnessExecuted === true, outputTail: maskText(e.outputTail || '') },
  };
}

// state: { id, goal, track, findings: [...], evidence: Map | {id→e}, closedDoors: [...], generations: [...] }
export function auditReport(state, format = 'md') {
  const evidence = state.evidence instanceof Map ? state.evidence : new Map(Object.entries(state.evidence || {}));
  const verified = (state.findings || []).filter((f) => f.state === 'verified').sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  const disputed = (state.findings || []).filter((f) => f.state === 'disputed');
  if (format === 'json') {
    return {
      kind: 'crunch-code-lab-report',
      version: 1,
      runId: state.id,
      track: state.track,
      goal: maskText(state.goal),
      generatedAt: new Date().toISOString(),
      verified: verified.map((f) => findingJson(f, evidence)),
      disputed: disputed.map((f) => ({ id: f.id, title: maskText(f.title), reason: maskText(f.checks?.refutation?.reason || '') })),
      closedDoors: (state.closedDoors || []).map((d) => ({ id: d.id, gen: d.gen, reason: d.reason, approachTag: maskText(d.approachTag), summary: maskText(d.summary), ...(d.sameProvider ? { sameProvider: true } : {}) })),
      masked: true,
    };
  }
  const L = [`# LAB report — ${mdCell(state.goal)}`, '', `- Run: \`${state.id}\` · track: ${state.track} · generations: ${(state.generations || []).length}`, `- Verified: ${verified.length} · disputed: ${disputed.length} · closed doors: ${(state.closedDoors || []).length}`, '- Every finding below was reproduced by the harness itself and passed a refuter. Secrets, e-mail addresses and the home folder are masked.', ''];
  if (!verified.length) L.push('No finding was verified.', '');
  for (const f of verified) {
    const j = findingJson(f, evidence);
    const ref = j.checks.refutation || {};
    L.push(`## ${j.id} — ${mdCell(j.title)}`, '');
    L.push(`- Severity: ${j.severity || '-'} · lens: ${j.provenance?.lens || '-'} · model: ${mdCell(j.provenance?.originRef || '-')}`);
    L.push(`- Refuted by: ${mdCell(ref.refuterRef || '-')} (${ref.refuterProvider || '-'})${ref.sameProvider ? ' — **same_provider**: no other provider was available' : ''}`);
    if (j.summary) L.push('', j.summary);
    if (j.reproPath) L.push('', '### Reproduce', '', '```', fence(j.reproPath), '```');
    if (j.expect) L.push('', `Expected in the output: \`${mdCell(j.expect)}\``);
    if (j.evidence.outputTail) L.push('', '### Evidence (harness run, end of output)', '', '```', fence(j.evidence.outputTail).slice(-1500), '```');
    L.push('');
  }
  if ((state.closedDoors || []).length) {
    L.push('## Closed doors', '', '| id | gen | reason | approach | summary |', '|---|---|---|---|---|');
    for (const d of state.closedDoors) L.push(`| ${d.id} | ${d.gen} | ${d.reason}${d.sameProvider ? ' (same_provider)' : ''} | ${mdCell(d.approachTag)} | ${mdCell(d.summary)} |`);
    L.push('');
  }
  return L.join('\n');
}

export function optimizeSummary(state) {
  return {
    baselineScore: state.baselineScore,
    bestScore: state.bestScore,
    bestBranchId: state.bestBranchId,
    generations: (state.generations || []).map((g) => ({ gen: g.gen, bestScoreBefore: g.bestScoreBefore, bestScoreAfter: g.bestScoreAfter, escaped: g.escaped })),
    survivors: (state.branches || []).filter((b) => b.status === 'verified').map((b) => ({ id: b.id, lens: b.lens, kind: b.kind, score: b.score, files: (b.files || []).map((f) => f.rel) })),
  };
}

export function readPatch(runDir, branchId) {
  if (!/^g\d{1,3}-b\d{1,3}$/.test(String(branchId))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir, 'patches', `${branchId}.json`), 'utf8'));
  } catch {
    return null;
  }
}

const hashOf = (abs) => {
  try {
    return sha(fs.readFileSync(abs));
  } catch {
    return null;
  }
};

// all files checked first; nothing is written when one of them conflicts → { status: 'applied' | 'conflict' |
// 'empty', files, conflicts }. immutablePaths (optional): defense-in-depth refusal if a patch touches a protected path
const WIN = process.platform === 'win32';
const normRel = (r) => (WIN ? String(r).toLowerCase() : String(r));
const isSymlink = (abs) => {
  try {
    return fs.lstatSync(abs).isSymbolicLink();
  } catch {
    return false;
  }
};
const touchesImmutable = (rel, immutables) => {
  if (!immutables || !immutables.length) return false;
  const nr = normRel(rel);
  return immutables.some((im) => {
    const ni = normRel(im);
    return nr === ni || nr.startsWith(`${ni}/`);
  });
};

export function applyPatch({ patch, workspace, immutablePaths = [] }) {
  if (!patch || !Array.isArray(patch.files) || !patch.files.length) return { status: 'empty', files: [], conflicts: [] };
  if (patch.cut) return { status: 'conflict', files: [], conflicts: ['(the change was too large to keep whole)'] };
  const conflicts = [];
  const plan = [];
  const seen = new Set();
  for (const f of patch.files) {
    const rel = relInside(workspace, f.rel);
    if (!rel || touchesImmutable(rel, immutablePaths)) {
      conflicts.push(String(f.rel));
      continue;
    }
    const rk = normRel(rel);
    if (seen.has(rk)) {
      conflicts.push(rel);
      continue;
    }
    seen.add(rk);
    const abs = path.join(workspace, rel);
    if (isSymlink(abs) || f.baseHash === 'dirty' || hashOf(abs) !== f.baseHash) conflicts.push(rel);
    else plan.push({ abs, rel, f });
  }
  if (conflicts.length) return { status: 'conflict', files: [], conflicts };
  for (const { abs, f } of plan) {
    if (f.status === 'D') {
      try {
        fs.rmSync(abs, { force: true });
      } catch {
        /* already gone */
      }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(f.content || '', 'base64'));
    }
  }
  return { status: 'applied', files: plan.map((p) => p.rel), conflicts: [] };
}
