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
  if (e.kind === 'http_trace') {
    const m = e.metrics || {};
    const head = `HTTP proxy trace: ${Number(m.allowed) || 0} allowed, ${Number(m.denied) || 0} blocked`;
    const tailText = e.outputTail || (Array.isArray(e.traces) ? e.traces.slice(-3).map((t) => `${t.method} ${t.url} -> ${t.status}${t.allowed ? '' : ` [${t.reason || 'blocked'}]`}`).join('\n') : '');
    return maskText([head, String(tailText).trim().slice(0, 240)].filter(Boolean).join('\n')).slice(0, 320);
  }
  if (e.kind === 'gui_screenshot') {
    const m = e.metrics || {};
    const status = m.imageSuppressed ? 'suppressed (sensitive: true)' : e.artifactPath ? `${Number(e.bytes) || 0} B` : 'no image';
    const win = m.windowTitle || m.windowId || '-';
    const diff = m.uiTreeDiff && typeof m.uiTreeDiff === 'object'
      ? ` · UI diff +${(m.uiTreeDiff.added || []).length}/~${(m.uiTreeDiff.changed || []).length}/-${(m.uiTreeDiff.removed || []).length}`
      : '';
    return maskText(`GUI screenshot [${status}] · window: ${win}${diff}`).slice(0, 320);
  }
  const bits = [];
  const lastCmd = Array.isArray(e.commands) && e.commands.length ? e.commands[e.commands.length - 1]?.command : e.cmd || '';
  if (lastCmd) bits.push(`$ ${lastCmd}`);
  const tailText = e.outputTail || e.stdout || e.stderr || e.summary || '';
  if (tailText) bits.push(String(tailText).trim().slice(0, 260));
  return maskText(bits.join('\n')).slice(0, 320);
}

// Safe view summary of one evidence item for UI / API snapshots (supports command, benchmark, http_trace, gui_screenshot)
export function evidenceSummaryItem(e) {
  if (!e || typeof e !== 'object') return null;
  const kind = String(e.kind || 'command');
  const m = e.metrics && typeof e.metrics === 'object' ? e.metrics : {};
  const item = {
    id: e.id || '',
    kind,
    harnessExecuted: e.harnessExecuted === true,
    redacted: e.redacted !== false,
    excerpt: evidenceExcerpt(e),
  };
  if (kind === 'http_trace') {
    item.allowed = Number(m.allowed) || 0;
    item.denied = Number(m.denied) || 0;
    item.total = Number(m.total) || (item.allowed + item.denied);
    item.deniedByReason = m.deniedByReason && typeof m.deniedByReason === 'object' ? { ...m.deniedByReason } : {};
  } else if (kind === 'gui_screenshot') {
    item.artifactPath = typeof e.artifactPath === 'string' && !m.imageSuppressed ? e.artifactPath : null;
    item.hasImage = !!(item.artifactPath && !m.imageSuppressed);
    item.imageSuppressed = m.imageSuppressed === true;
    item.sensitive = m.sensitive === true;
    item.bytes = Number(e.bytes) || 0;
    item.windowTitle = maskText(m.windowTitle || '').slice(0, 120);
    item.windowId = maskText(m.windowId || '').slice(0, 120);
    if (m.uiTreeDiff && typeof m.uiTreeDiff === 'object') {
      item.uiTreeDiff = {
        added: Array.isArray(m.uiTreeDiff.added) ? m.uiTreeDiff.added.length : 0,
        changed: Array.isArray(m.uiTreeDiff.changed) ? m.uiTreeDiff.changed.length : 0,
        removed: Array.isArray(m.uiTreeDiff.removed) ? m.uiTreeDiff.removed.length : 0,
      };
    }
  }
  return item;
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

function extraEvidenceList(f, evidence) {
  const out = [];
  const seen = new Set([f.evidenceId].filter(Boolean));
  const push = (e) => {
    if (!e || !e.id || seen.has(e.id)) return;
    seen.add(e.id);
    out.push({
      id: e.id,
      kind: e.kind || 'command',
      harnessExecuted: e.harnessExecuted === true,
      redacted: e.redacted !== false,
      ...(e.artifactPath ? { artifactPath: maskText(e.artifactPath) } : {}),
      ...(e.mimeType ? { mimeType: e.mimeType } : {}),
      ...(Number.isFinite(e.bytes) ? { bytes: e.bytes } : {}),
      metrics: e.metrics || {},
      ...(Array.isArray(e.traces) ? { traces: e.traces.slice(-20).map((t) => ({ method: t.method, url: maskText(t.url), status: t.status, allowed: !!t.allowed, ...(t.reason ? { reason: t.reason } : {}) })) } : {}),
      outputTail: maskText(e.outputTail || ''),
    });
  };
  if (Array.isArray(f.extraEvidenceIds)) {
    for (const id of f.extraEvidenceIds) push(evidence.get(id));
  }
  if (f.branchId) {
    for (const e of evidence.values()) {
      if (e && e.branchId === f.branchId && (e.kind === 'http_trace' || e.kind === 'gui_screenshot')) push(e);
    }
  }
  return out;
}

function findingJson(f, evidence) {
  const e = evidence.get(f.evidenceId) || {};
  const extra = extraEvidenceList(f, evidence);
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
    evidence: {
      id: e.id || f.evidenceId,
      kind: e.kind || 'command',
      commands: e.commands || [],
      exitCode: e.exitCode,
      metrics: e.metrics || {},
      ...(e.artifactPath ? { artifactPath: maskText(e.artifactPath) } : {}),
      harnessExecuted: e.harnessExecuted === true,
      redacted: e.redacted !== false,
      outputTail: maskText(e.outputTail || ''),
    },
    ...(extra.length ? { attachments: extra } : {}),
  };
}

// state: { id, goal, track, findings: [...], evidence: Map | {id→e}, closedDoors: [...], generations: [...], proxy? }
export function auditReport(state, format = 'md') {
  const evidence = state.evidence instanceof Map ? state.evidence : new Map(Object.entries(state.evidence || {}));
  const verified = (state.findings || []).filter((f) => f.state === 'verified').sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  const disputed = (state.findings || []).filter((f) => f.state === 'disputed');
  const httpTraces = [...evidence.values()].filter((e) => e && e.kind === 'http_trace');
  const guiShots = [...evidence.values()].filter((e) => e && e.kind === 'gui_screenshot');
  const proxyInfo = state.proxy && typeof state.proxy === 'object'
    ? {
        total: Number(state.proxy.total) || 0,
        allowed: Number(state.proxy.allowed) || 0,
        denied: Number(state.proxy.denied) || 0,
        deniedByReason: state.proxy.deniedByReason && typeof state.proxy.deniedByReason === 'object' ? { ...state.proxy.deniedByReason } : {},
      }
    : null;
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
      ...(proxyInfo ? { proxy: proxyInfo } : {}),
      ...(httpTraces.length ? { httpTraces: httpTraces.map((e) => evidenceSummaryItem(e)) } : {}),
      ...(guiShots.length ? { guiEvidence: guiShots.map((e) => evidenceSummaryItem(e)) } : {}),
      masked: true,
    };
  }
  const L = [`# LAB report — ${mdCell(state.goal)}`, '', `- Run: \`${state.id}\` · track: ${state.track} · generations: ${(state.generations || []).length}`, `- Verified: ${verified.length} · disputed: ${disputed.length} · closed doors: ${(state.closedDoors || []).length}`];
  if (proxyInfo) {
    L.push(`- Allowlist Proxy: ${proxyInfo.allowed} allowed · ${proxyInfo.denied} blocked (${proxyInfo.total} total)`);
  }
  if (guiShots.length) {
    L.push(`- GUI evidence: ${guiShots.length} record(s) (redacted / sensitive-protected)`);
  }
  L.push('- Every finding below was reproduced by the harness itself and passed a refuter. Secrets, e-mail addresses and the home folder are masked.', '');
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
    if (Array.isArray(j.attachments) && j.attachments.length) {
      L.push('', '### Additional harness evidence');
      for (const att of j.attachments) {
        if (att.kind === 'http_trace') {
          L.push(`- \`${att.id}\` (http_trace): ${Number(att.metrics?.allowed) || 0} allowed, ${Number(att.metrics?.denied) || 0} blocked`);
          if (att.outputTail) L.push('', '```', fence(att.outputTail).slice(-1000), '```');
        } else if (att.kind === 'gui_screenshot') {
          const note = att.metrics?.imageSuppressed
            ? 'image suppressed (sensitive: true)'
            : att.artifactPath
              ? `artifact: \`${mdCell(att.artifactPath)}\` (${Number(att.bytes) || 0} B)`
              : 'no image';
          L.push(`- \`${att.id}\` (gui_screenshot): ${note} · window: ${mdCell(att.metrics?.windowTitle || att.metrics?.windowId || '-')}`);
        }
      }
    }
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
