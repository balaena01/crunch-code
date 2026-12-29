// LAB's output (Cascade stage 7, docs/internal/lab-mode.md 5-2):
//   maskText(s)                     secrets, e-mail addresses, the home folder and the user name taken out
//   auditReport(state, 'md'|'json') the Verified ledger with its evidence and reproduction steps (masked)
//   vdpBundle(state, opts)          submission-ready VDP evidence bundle (Verified only, self-scanned, fail-closed)
//   optimizeSummary(state)          score per generation and the surviving branches
//   readPatch(runDir, branchId)     the change a branch made (kept by branch.js collect)
//   applyPatch({ patch, workspace }) the change written into the user's folder; refused file by file when the user's
//                                   file is no longer what the branch started from (a conflict), all-or-nothing
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanText } from '../diagnostics.js';
import { hasSecretField, redactSecretFields } from '../secret-fields.js';
import { LabError, relInside } from './scope.js';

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
export function auditReport(state, format = 'md', { secrets = [] } = {}) {
  const clean = text => cleanText(text, { secrets });
  const report = renderReport(state, format, clean);
  if (format === 'json' && state.track === 'optimize') report.optimize = optimizeSummary(state);
  if (!secrets.length) return report;
  // Nested metadata may be shared with the live run. Only change the export.
  if (typeof report === 'string') return clean(report);
  return JSON.parse(JSON.stringify(report, (_, value) => typeof value === 'string' ? clean(value) : value));
}

function renderReport(state, format, clean) {
  // Escape Markdown and trim excerpts only after matching complete secret values.
  const mdCell = s => clean(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const fence = s => clean(s).replace(/```/g, "'''");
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
      ...(state.meta && typeof state.meta === 'object' ? { meta: state.meta } : {}),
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

// ── VDP submission evidence bundle (Phase 4A-2, docs/internal/lab-mode.md 6) ──
export const VDP_BUNDLE_SCHEMA_VERSION = '1.0';

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const VDP_PATTERNS = [
  { kind: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: '[private-key]' },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replace: '[jwt]' },
  { kind: 'api_key', re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\bya29\.[0-9A-Za-z._-]{16,}\b/g, replace: '[secret]' },
  { kind: 'api_key', re: /\b(?:(?:glpat-|xai-|github_pat_)[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{32,})/g, replace: '[secret]' },
  { kind: 'bearer', re: /\b(Bearer|Basic)\s+(?!\[secret\])[A-Za-z0-9._~+/=-]{8,}/gi, replace: '$1 [secret]' },
  { kind: 'cookie', re: /\b((?:connect\.sid|sessionid|jsessionid|phpsessid|csrftoken|auth_session)\s*=\s*)(?!\[(?:redacted|secret)\](?=$|[\s;,'"&]))[^\s;,'"&]+/gi, replace: '$1[redacted]' },
  { kind: 'email', re: /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, replace: '[email]' },
  { kind: 'home_path', re: /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>|]+|\/(?:home|Users)\/[^/\s"'`<>|]+|\/[a-z]\/Users\/[^/\s"'`<>|]+)/gi, replace: '~' },
  { kind: 'private_ip', re: /(?<![0-9.])(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?![0-9.])/g, replace: '[private-ip]' },
  { kind: 'private_ip', re: /(?<![A-Fa-f0-9:])(?:f[cd][0-9a-f]{2}:|fe80:)[0-9a-f:]+/gi, replace: '[private-ip]' },
  { kind: 'key_file', re: /(?:\.crunch-code[\\/]+(?:config\.json|push\.json|signin\.json|page-pass\.json|crunch-server\.json|equipments[\\/]+[^\\/\s]+[\\/]+env\.json|lab[\\/]+taster-persona\.txt))/gi, replace: '[key-file]' },
  { kind: 'key_file', re: /(?<![A-Za-z0-9_-])(?:id_rsa|id_ed25519|id_ecdsa|id_dsa|signin\.json|page-pass\.json|crunch-server\.json|taster-persona\.txt)(?![A-Za-z0-9_-])/gi, replace: '[key-file]' },
  { kind: 'key_file', re: /(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]+\.(?:pem|p12|pfx|jks|ppk)(?![A-Za-z0-9_-])/gi, replace: '[key-file]' },
  { kind: 'key_file', re: /(^|[\s"'`(\\/])(\.env(?:\.[A-Za-z0-9_-]+)?|[A-Za-z0-9_.-]+\.key)(?=$|[\s"'`),:;])/gim, replace: '$1[key-file]' },
];

function buildWorkspacePatterns(workspace) {
  const raw = typeof workspace === 'string' ? workspace.trim() : '';
  if (!raw || raw.length < 4) return [];
  const fwd = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  const back = fwd.replace(/\//g, '\\');
  const bash = /^[A-Za-z]:\//.test(fwd) ? `/${fwd[0].toLowerCase()}${fwd.slice(2)}` : null;
  const variants = [...new Set([raw.replace(/[\\/]+$/, ''), fwd, back, bash].filter((v) => v && v.length >= 4))].sort((a, b) => b.length - a.length);
  return variants.map((v) => ({ kind: 'workspace_path', re: new RegExp(escRe(v), 'gi'), replace: '<workspace>' }));
}

function buildExtraSecretPatterns(secrets = []) {
  const list = [...new Set((Array.isArray(secrets) ? secrets : []).map((v) => String(v == null ? '' : v)).filter((v) => v.length >= 6))].sort((a, b) => b.length - a.length);
  return list.map((v) => ({ kind: 'extra_secret', re: new RegExp(escRe(v), 'gi'), replace: '[secret]' }));
}

function makeVdpSanitizer({ workspace = '', secrets = [], home = os.homedir() } = {}) {
  const byKind = {};
  let total = 0;
  const record = (kind, n = 1) => {
    if (!n) return;
    byKind[kind] = (byKind[kind] || 0) + n;
    total += n;
  };
  const wsPatterns = buildWorkspacePatterns(workspace);
  const extraPatterns = buildExtraSecretPatterns(secrets);
  const allPatterns = [...wsPatterns, ...extraPatterns, ...VDP_PATTERNS];

  const sanitize = (value) => {
    let s = String(value == null ? '' : value);
    if (!s) return '';
    s = redactSecretFields(s, () => {
      record('api_key');
      return '[secret]';
    });
    // Apply workspace & explicit VDP patterns first so redaction counts are tracked per category.
    for (const pat of allPatterns) {
      let hits = 0;
      s = s.replace(pat.re, (...args) => {
        hits++;
        if (typeof pat.replace === 'function') return pat.replace(...args);
        // Expand $1, $2, $3 capture placeholders
        return String(pat.replace).replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? '');
      });
      if (hits) record(pat.kind, hits);
    }
    // Apply shared cleanText/maskText for OS home dir, OS username, URL credentials, and remaining secret shapes.
    const before = s;
    s = cleanText(s, { secrets, home }).replace(EMAIL, '[email]');
    if (s !== before) record('system_clean', 1);
    return s;
  };

  const scanString = (value) => {
    const s = String(value == null ? '' : value);
    if (!s) return [];
    const hits = [];
    if (hasSecretField(s)) hits.push('api_key');
    for (const pat of allPatterns) {
      pat.re.lastIndex = 0;
      if (pat.re.test(s)) hits.push(pat.kind);
      pat.re.lastIndex = 0;
    }
    return hits;
  };

  return {
    sanitize,
    scanString,
    stats: () => ({ total, byKind: { ...byKind } }),
  };
}

function walkBundleStrings(node, fn, skipKeys = new Set(['sanitization'])) {
  if (typeof node === 'string') return fn(node);
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = walkBundleStrings(node[i], fn, skipKeys);
    return node;
  }
  if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (skipKeys.has(k)) continue;
      node[k] = walkBundleStrings(node[k], fn, skipKeys);
    }
  }
  return node;
}

function collectScanHits(node, scanString, out = [], skipKeys = new Set(['sanitization'])) {
  if (typeof node === 'string') {
    for (const kind of scanString(node)) out.push(kind);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectScanHits(item, scanString, out, skipKeys);
    return out;
  }
  if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (skipKeys.has(k)) continue;
      collectScanHits(node[k], scanString, out, skipKeys);
    }
  }
  return out;
}

function isSensitiveUnmaskedGui(e) {
  if (!e || e.kind !== 'gui_screenshot') return false;
  const m = e.metrics || {};
  if (m.imageSuppressed === true) return true;
  if (m.sensitive === true && m.sensitiveRedacted !== true) return true;
  return false;
}

function buildReproScript({ id, title, reproPath, expect, expectExit }) {
  const lines = [
    '#!/usr/bin/env sh',
    'set -eu',
    `# Finding: ${id} — ${String(title || '').replace(/\r?\n/g, ' ')}`,
  ];
  if (expect) lines.push(`# Expected output substring: ${String(expect).replace(/\r?\n/g, ' ')}`);
  lines.push(`# Expected exit: ${expectExit === 'nonzero' ? 'nonzero' : '0'}`);
  if (reproPath) lines.push(reproPath);
  else lines.push('# (no reproduction command recorded)');
  return `${lines.join('\n')}\n`;
}

function formatVdpMarkdown(bundle) {
  const L = [
    `# VDP Evidence Bundle — ${bundle.run.id}`,
    '',
    `- Schema: \`${bundle.schemaVersion}\` · generated: ${bundle.generatedAt}`,
    `- Track: ${bundle.run.track} · target: ${bundle.run.targetKind}${bundle.run.kernelVersion ? ` · kernel: v${bundle.run.kernelVersion}` : ''}`,
    ...(bundle.run.scopeDigest ? [`- Scope digest: \`${bundle.run.scopeDigest}\``] : []),
    ...(bundle.run.evalDigest ? [`- Eval digest: \`${bundle.run.evalDigest}\``] : []),
    `- Verified findings: ${bundle.findings.length}`,
    '',
    'Only Verified findings reproduced by the harness and confirmed through Verification Cascade are included. Unverified candidates, closed doors, private personas, and sensitive unmasked screenshots are excluded.',
    '',
  ];
  if (!bundle.findings.length) {
    L.push('No Verified finding is available for submission.', '');
    return L.join('\n');
  }
  for (const f of bundle.findings) {
    L.push(`## ${f.id} — ${f.title.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')}`, '');
    L.push(`- Severity: **${f.severity}**`);
    if (f.affected && f.affected.targetSurface) L.push(`- Affected surface: \`${f.affected.targetSurface}\``);
    L.push(`- Verification: Stage 1 harness=${f.verification.verify.ok ? 'pass' : 'fail'} · Stage 2 refutation=${f.verification.refutation.passed ? 'pass' : 'fail'}${f.verification.refutation.sameProvider ? ' (same_provider)' : ''} · Stage 3 confirmation=${f.verification.confirmation.ok ? 'pass' : 'fail'}`);
    if (f.summary) L.push('', f.summary);
    if (f.reproduction.reproPath) {
      L.push('', '### Minimal Reproduction', '', '```sh', f.reproduction.reproPath.replace(/```/g, "'''"), '```');
    }
    if (f.reproduction.expect) {
      L.push('', `- Expected output: \`${f.reproduction.expect.replace(/\r?\n/g, ' ')}\``);
    }
    L.push(`- Expected exit: \`${f.reproduction.expectExit}\``);
    if (f.evidence.length) {
      L.push('', '### Sanitized Evidence');
      for (const ev of f.evidence) {
        if (ev.kind === 'http_trace') {
          L.push(`- \`${ev.id}\` (http_trace): ${ev.metrics.allowed} allowed, ${ev.metrics.denied} blocked`);
        } else if (ev.kind === 'gui_screenshot') {
          L.push(`- \`${ev.id}\` (gui_screenshot): ${ev.artifactName || 'metadata'} (${ev.bytes} B) · window: ${ev.windowTitle || '-'}`);
        } else {
          L.push(`- \`${ev.id}\` (${ev.kind}): exit=${ev.exitCode ?? '-'}`);
        }
        if (ev.excerpt) L.push('', '```', ev.excerpt.replace(/```/g, "'''").slice(-1200), '```');
      }
    }
    L.push('');
  }
  return L.join('\n');
}

// Submission-ready VDP bundle (Verified findings only; no candidates/rejected/closedDoors/tasting/persona;
// fail-closed post-build secret self-scan).
export function vdpBundle(state = {}, opts = {}) {
  const s = state && typeof state === 'object' ? state : {};
  const evidenceMap = s.evidence instanceof Map ? s.evidence : new Map(Object.entries(s.evidence || {}));
  const san = makeVdpSanitizer({ workspace: s.workspace || opts.workspace || '', secrets: opts.secrets || [], home: opts.home });
  const generatedAt = new Date().toISOString();

  const allFindings = Array.isArray(s.findings) ? s.findings : [];
  const verified = allFindings
    .filter((f) => f && f.state === 'verified')
    .sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  const excludedFindings = allFindings.length - verified.length;
  let excludedSensitiveImages = 0;

  const bundleFindings = verified.map((f) => {
    const primaryEv = f.evidenceId ? evidenceMap.get(f.evidenceId) || null : null;
    const ref = (f.checks && f.checks.refutation) || {};
    const conf = (f.checks && f.checks.confirmation) || {};
    const ver = (f.checks && f.checks.verify) || {};

    const reproPath = san.sanitize(f.reproPath || '');
    const expect = san.sanitize(f.expect || '');
    const rawExit = f.expectExit !== undefined ? f.expectExit : primaryEv && primaryEv.metrics ? primaryEv.metrics.expectExit : 0;
    const expectExit = rawExit === 'nonzero' ? 'nonzero' : 0;
    const title = san.sanitize(f.title || '');
    const summary = san.sanitize(f.summary || '');
    const targetSurface = san.sanitize(f.targetSurface || (f.provenance && f.provenance.targetSurface) || '');
    const fallbackCmd =
      !reproPath && primaryEv && Array.isArray(primaryEv.commands) && primaryEv.commands.length
        ? san.sanitize(primaryEv.commands[primaryEv.commands.length - 1]?.command || '')
        : reproPath;

    const evidenceItems = [];
    const seenEv = new Set();
    const pushEvidence = (ev) => {
      if (!ev || !ev.id || seenEv.has(ev.id)) return;
      seenEv.add(ev.id);
      if (ev.kind === 'gui_screenshot') {
        if (isSensitiveUnmaskedGui(ev)) {
          excludedSensitiveImages++;
          return;
        }
        const m = ev.metrics || {};
        evidenceItems.push({
          id: ev.id,
          kind: 'gui_screenshot',
          harnessExecuted: ev.harnessExecuted === true,
          redacted: true,
          mimeType: ev.mimeType || 'image/png',
          bytes: Number(ev.bytes) || 0,
          artifactName: typeof ev.artifactPath === 'string' && ev.artifactPath ? san.sanitize(path.basename(ev.artifactPath)) : null,
          windowTitle: san.sanitize(m.windowTitle || ''),
          ...(m.uiTreeDiff && typeof m.uiTreeDiff === 'object'
            ? {
                uiTreeDiff: {
                  added: Array.isArray(m.uiTreeDiff.added) ? m.uiTreeDiff.added.length : Number(m.uiTreeDiff.added) || 0,
                  changed: Array.isArray(m.uiTreeDiff.changed) ? m.uiTreeDiff.changed.length : Number(m.uiTreeDiff.changed) || 0,
                  removed: Array.isArray(m.uiTreeDiff.removed) ? m.uiTreeDiff.removed.length : Number(m.uiTreeDiff.removed) || 0,
                },
              }
            : {}),
        });
        return;
      }
      if (ev.kind === 'http_trace') {
        const m = ev.metrics || {};
        evidenceItems.push({
          id: ev.id,
          kind: 'http_trace',
          harnessExecuted: ev.harnessExecuted === true,
          redacted: true,
          metrics: {
            total: Number(m.total) || (Number(m.allowed) || 0) + (Number(m.denied) || 0),
            allowed: Number(m.allowed) || 0,
            denied: Number(m.denied) || 0,
            deniedByReason: m.deniedByReason && typeof m.deniedByReason === 'object' ? { ...m.deniedByReason } : {},
          },
          traces: Array.isArray(ev.traces)
            ? ev.traces.slice(-20).map((t) => ({
                method: String(t.method || ''),
                url: san.sanitize(t.url || ''),
                status: Number(t.status) || 0,
                allowed: !!t.allowed,
                ...(t.reason ? { reason: san.sanitize(t.reason) } : {}),
              }))
            : [],
          excerpt: san.sanitize(ev.outputTail || '').slice(-1200),
        });
        return;
      }
      evidenceItems.push({
        id: ev.id,
        kind: ev.kind || 'command',
        harnessExecuted: ev.harnessExecuted === true,
        redacted: true,
        exitCode: ev.exitCode ?? null,
        commands: Array.isArray(ev.commands)
          ? ev.commands.slice(-10).map((c) => ({
              command: san.sanitize(c && c.command ? c.command : ''),
              exitCode: c && c.exitCode !== undefined ? c.exitCode : null,
            }))
          : [],
        excerpt: san.sanitize(ev.outputTail || '').slice(-1500),
      });
    };

    if (primaryEv) pushEvidence(primaryEv);
    if (conf.evidenceId && conf.evidenceId !== f.evidenceId) pushEvidence(evidenceMap.get(conf.evidenceId));
    if (Array.isArray(f.extraEvidenceIds)) {
      for (const id of f.extraEvidenceIds) pushEvidence(evidenceMap.get(id));
    }
    if (f.branchId) {
      for (const ev of evidenceMap.values()) {
        if (ev && ev.branchId === f.branchId && (ev.kind === 'http_trace' || ev.kind === 'gui_screenshot')) pushEvidence(ev);
      }
    }

    return {
      id: f.id,
      title,
      severity: String(f.severity || '').toLowerCase() || 'unspecified',
      summary,
      affected: {
        targetSurface,
        ...(Array.isArray(f.chainedFrom) && f.chainedFrom.length ? { chainedFrom: f.chainedFrom.slice() } : {}),
      },
      reproduction: {
        reproPath,
        expect,
        expectExit,
        oneLiner: fallbackCmd,
        script: buildReproScript({ id: f.id, title, reproPath: fallbackCmd, expect, expectExit }),
      },
      verification: {
        verify: {
          ok: ver.ok === true || (primaryEv ? primaryEv.harnessExecuted === true : false),
          evidenceId: ver.evidenceId || f.evidenceId || null,
          exitCode: primaryEv ? primaryEv.exitCode ?? null : null,
          harnessExecuted: primaryEv ? primaryEv.harnessExecuted === true : false,
        },
        refutation: {
          passed: ref.passed === true,
          verdict: String(ref.verdict || ''),
          originProvider: String((f.provenance && f.provenance.originProvider) || ''),
          refuterProvider: String(ref.refuterProvider || ''),
          sameProvider: Boolean(ref.sameProvider || (Array.isArray(f.tags) && f.tags.includes('same_provider'))),
          reason: san.sanitize(ref.reason || ''),
        },
        confirmation: {
          ok: conf.ok === true,
          narrowed: conf.narrowed === true,
          evidenceId: conf.evidenceId || null,
          reason: san.sanitize(conf.reason || ''),
        },
      },
      evidence: evidenceItems,
    };
  });

  const bundle = {
    kind: 'crunch-code-lab-vdp-bundle',
    schemaVersion: VDP_BUNDLE_SCHEMA_VERSION,
    generatedAt,
    run: {
      id: String(s.id || ''),
      track: String(s.track || 'audit'),
      targetKind: String(s.targetKind || 'local_repo'),
      kernelVersion: s.kernelVersion ? String(s.kernelVersion) : null,
      scopeDigest: s.scopeDigest ? String(s.scopeDigest) : null,
      evalDigest: s.evalDigest ? String(s.evalDigest) : null,
      goal: san.sanitize(s.goal || ''),
      generations: Array.isArray(s.generations) ? s.generations.length : 0,
    },
    findings: bundleFindings,
    reproductionScripts: bundleFindings.map((f) => ({
      findingId: f.id,
      title: f.title,
      reproPath: f.reproduction.reproPath,
      expect: f.reproduction.expect,
      expectExit: f.reproduction.expectExit,
      script: f.reproduction.script,
    })),
    markdownReport: '',
    sanitization: null,
  };

  bundle.markdownReport = san.sanitize(formatVdpMarkdown(bundle));

  // Optional test hook for verifying fail-closed post-build self-scan behavior
  if (typeof opts._mutateBeforeScan === 'function') opts._mutateBeforeScan(bundle);

  // Post-build self-scan across the entire bundle (fail-closed)
  let reMasked = 0;
  let remaining = collectScanHits(bundle, san.scanString);
  if (remaining.length > 0) {
    walkBundleStrings(bundle, (str) => {
      const cleaned = san.sanitize(str);
      if (cleaned !== str) reMasked++;
      return cleaned;
    });
    remaining = collectScanHits(bundle, san.scanString);
    if (remaining.length > 0) {
      throw new LabError('vdpSanitizationFailed', { kinds: [...new Set(remaining)].join(', ') }, 500);
    }
  }

  const st = san.stats();
  bundle.sanitization = {
    passed: true,
    redactions: st.total,
    byKind: st.byKind,
    reMasked,
    findingsCount: bundleFindings.length,
    excludedFindings,
    excludedSensitiveImages,
    scannedAt: generatedAt,
  };
  return bundle;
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
const unsafeEntry = (abs, status) => {
  try {
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    return status === 'A' ? !!st : st?.isSymbolicLink();
  } catch {
    return true;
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
    if (unsafeEntry(abs, f.status) || f.baseHash === 'dirty' || hashOf(abs) !== f.baseHash) conflicts.push(rel);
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
