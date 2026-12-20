// LAB Meta Layer — Post-run structured reflection & cross-run closed loop (Phase 4B, docs/internal/lab-mode.md 3-5, 6).
// Deterministic (0 extra model calls):
//   repoKeyOf(workspace)                       -> first 16 hex chars of SHA-256 over normalized workspace path (never raw path)
//   buildMetaReflection(state, opts)           -> structured reflection (lensStats, modelStats, recurringFailures,
//                                                 evaluatorStats, reviewSuggested/Reason/PromptDraft, suggestedActions)
//   saveMetaReflection(runDir, workspace, meta)-> atomic write to <runDir>/meta.json + rotate-append to DATA_DIR/lab/meta/<repoKey>.jsonl
//   loadRepoMetaHistory(workspace, opts)       -> last N valid history entries for this repo (corrupt lines skipped safely)
//   summarizePriorMeta(history, { track })     -> { runCount, priorPitfalls (top 5), lensWeights (gentle [0.75..1.35]) }
//   metaSummary(meta)                          -> compact summary for lab.end, run.json, and GameMaster party_read / partyEnd
//
// Security & Secret Protection:
//   - Proposals only: NEVER modifies prohibitions.json, AGENTS.md, skills/, notes/, or git.
//   - Every output string passes sanitizeMetaText(): masks API keys, tokens, emails, org identifiers, private Taster
//     persona text, home paths, workspace paths, and absolute filesystem paths.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { cleanText } from '../diagnostics.js';
import { maskText } from './report.js';
import { personaTextFilePath, MAX_PERSONA_BYTES } from './taster.js';

export const META_SCHEMA_VERSION = 1;
export const LAB_META_DIR = path.join(DATA_DIR, 'lab', 'meta');
export const MAX_REPO_HISTORY = 50;

const WIN = process.platform === 'win32';
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

const EXTRA_SECRET_PATTERNS = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: '[private-key]' },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replace: '[jwt]' },
  { re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, replace: '[secret]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: '[secret]' },
  { re: /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g, replace: '[secret]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[secret]' },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replace: '[secret]' },
  { re: /\bya29\.[0-9A-Za-z._-]{16,}\b/g, replace: '[secret]' },
  { re: /\b(?:glpat|npm|pypi)-[A-Za-z0-9_-]{16,}\b/g, replace: '[secret]' },
  { re: /\b(Bearer|Basic)\s+(?!\[secret\])[A-Za-z0-9._~+/=-]{8,}/gi, replace: '$1 [secret]' },
  { re: /\b([A-Za-z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD)\b)(\s*[:=]\s*)(["'`]?)(?!\[secret\])[^\s"'`,;\r\n]{6,}\3/gi, replace: '$1$2$3[secret]$3' },
  { re: /\borg-[A-Za-z0-9_-]{8,}\b/gi, replace: '[org]' },
  { re: /\b((?:x-openai-)?(?:organization|org_name|org_id)\b)(\s*[:=]\s*)(["'`]?)(?!\[org\])[^\s"'`,;\r\n]{2,}\3/gi, replace: '$1$2$3[org]$3' },
  { re: /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, replace: '[email]' },
  // Absolute file paths (Windows drive, UNC, and common POSIX root folders)
  { re: /(?:[A-Za-z]:[\\/]+[^\s"'`<>|;,)\]]+|\\\\[^\s"'`<>|;,)\]]+|(?<![A-Za-z0-9_.:])\/(?:Users|home|tmp|var|etc|opt|mnt|root|private|Volumes|c|d)\/[^\s"'`<>|;,)\]]+)/g, replace: '<path>' },
];

export function repoKeyOf(workspace) {
  const raw = typeof workspace === 'string' ? workspace.trim() : '';
  if (!raw) return crypto.createHash('sha256').update('unknown-workspace').digest('hex').slice(0, 16);
  const resolved = path.resolve(raw).replace(/\\/g, '/').replace(/\/+$/, '');
  const norm = WIN ? resolved.toLowerCase() : resolved;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

export function readPrivatePersonaForRedaction(dataDir = DATA_DIR) {
  const file = personaTextFilePath(dataDir);
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > MAX_PERSONA_BYTES) return [];
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return [];
    const parts = [raw];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (t.length >= 8) parts.push(t);
    }
    return parts;
  } catch {
    return [];
  }
}

function buildWorkspaceVariants(workspace) {
  const raw = typeof workspace === 'string' ? workspace.trim() : '';
  if (!raw || raw.length < 3) return [];
  const abs = path.resolve(raw);
  const fwd = abs.replace(/\\/g, '/').replace(/\/+$/, '');
  const back = fwd.replace(/\//g, '\\');
  const bash = /^[A-Za-z]:\//.test(fwd) ? `/${fwd[0].toLowerCase()}${fwd.slice(2)}` : null;
  return [...new Set([raw.replace(/[\\/]+$/, ''), abs, fwd, back, bash].filter((v) => v && v.length >= 3))].sort((a, b) => b.length - a.length);
}

function makeMetaSanitizer({ workspace = '', secrets = [], dataDir = DATA_DIR, home = os.homedir() } = {}) {
  const wsVariants = buildWorkspaceVariants(workspace);
  const personaParts = readPrivatePersonaForRedaction(dataDir);
  const allSecrets = [...new Set([...(Array.isArray(secrets) ? secrets : []), ...personaParts].map((v) => String(v == null ? '' : v)).filter((v) => v.length >= 6))].sort((a, b) => b.length - a.length);

  return (input) => {
    let s = String(input == null ? '' : input);
    if (!s) return '';
    for (const v of wsVariants) {
      s = s.replace(new RegExp(escRe(v), 'gi'), '<workspace>');
    }
    for (const sec of allSecrets) {
      s = s.replace(new RegExp(escRe(sec), 'gi'), '[secret]');
    }
    s = cleanText(s, { secrets: allSecrets, home });
    s = maskText(s);
    for (const pat of EXTRA_SECRET_PATTERNS) {
      s = s.replace(pat.re, pat.replace);
    }
    return s;
  };
}

export function sanitizeMetaText(text, opts = {}) {
  return makeMetaSanitizer(opts)(text);
}

function sanitizeDeep(node, san, skipKeys = new Set(['repoKey', 'runId', 'track', 'kind', 'priority', 'reason'])) {
  if (typeof node === 'string') return san(node);
  if (Array.isArray(node)) return node.map((x) => sanitizeDeep(x, san, skipKeys));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const sk = skipKeys.has(k) ? k : san(k);
      out[sk] = skipKeys.has(k) && typeof v === 'string' ? v : sanitizeDeep(v, san, skipKeys);
    }
    return out;
  }
  return node;
}

function resolveMetaDir({ runDir = null, metaDir = null, dataDir = DATA_DIR } = {}) {
  if (metaDir) return metaDir;
  if (runDir) {
    const parent = path.dirname(runDir);
    if (path.basename(parent) === 'runs') return path.join(path.dirname(parent), 'meta');
  }
  return path.join(dataDir || DATA_DIR, 'lab', 'meta');
}

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  }
}

function detectBetterDirection(state, opts, evidenceList) {
  if (opts && (opts.better === 'higher' || opts.better === 'lower')) return opts.better;
  if (opts && opts.evaluator && (opts.evaluator.better === 'higher' || opts.evaluator.better === 'lower')) return opts.evaluator.better;
  if (state && state.evaluator && (state.evaluator.better === 'higher' || state.evaluator.better === 'lower')) return state.evaluator.better;
  if (state && state.contract && state.contract.evaluator && (state.contract.evaluator.better === 'higher' || state.contract.evaluator.better === 'lower')) return state.contract.evaluator.better;
  for (const ev of evidenceList) {
    if (ev && ev.metrics && (ev.metrics.better === 'higher' || ev.metrics.better === 'lower')) return ev.metrics.better;
  }
  return 'lower';
}

function inferProviderFromModel(modelKey, fallback = '') {
  if (fallback) return String(fallback);
  const s = String(modelKey || '');
  const idx = s.indexOf('/');
  return idx > 0 ? s.slice(0, idx) : 'unknown';
}

export function buildMetaReflection(state = {}, opts = {}) {
  const s = state && typeof state === 'object' ? state : {};
  const workspace = opts.workspace || s.workspace || '';
  const dataDir = opts.dataDir || DATA_DIR;
  const san = makeMetaSanitizer({ workspace, secrets: opts.secrets || [], dataDir });
  const track = s.track === 'optimize' ? 'optimize' : 'audit';
  const isOpt = track === 'optimize';
  const runId = String(s.id || s.runId || '');
  const repoKey = repoKeyOf(workspace);
  const createdAt = typeof opts.now === 'function' ? opts.now() : Date.now();

  const branches = Array.isArray(s.branches) ? s.branches : [];
  const findings = Array.isArray(s.findings) ? s.findings : [];
  const closedDoors = Array.isArray(s.closedDoors) ? s.closedDoors : [];
  const evidenceMap = s.evidence instanceof Map ? s.evidence : new Map(Object.entries(s.evidence || {}));
  const evidenceList = [...evidenceMap.values()].filter((e) => e && typeof e === 'object');
  const priorHistory = Array.isArray(opts.priorHistory) ? opts.priorHistory : [];

  const branchById = new Map();
  for (const b of branches) {
    if (b && b.id) branchById.set(b.id, b);
  }

  // 1. lensStats & modelStats
  const baseline = s.baselineScore != null && Number.isFinite(Number(s.baselineScore)) ? Number(s.baselineScore) : null;
  const better = detectBetterDirection(s, opts, evidenceList);

  const lensAcc = new Map();
  const ensureLens = (lens) => {
    const k = String(lens || 'unknown').toLowerCase();
    if (!lensAcc.has(k)) lensAcc.set(k, { branches: 0, verified: 0, doors: 0, deltaSum: 0, deltaCount: 0 });
    return lensAcc.get(k);
  };

  const modelAcc = new Map();
  const ensureModel = (modelKey, provider) => {
    const k = clip(san(modelKey || provider || 'unknown'), 100) || 'unknown';
    if (!modelAcc.has(k)) modelAcc.set(k, { provider: clip(san(inferProviderFromModel(k, provider)), 40), branches: 0, verified: 0, doors: 0, failed: 0 });
    return modelAcc.get(k);
  };

  for (const b of branches) {
    if (!b || typeof b !== 'object') continue;
    const ls = ensureLens(b.lens);
    ls.branches++;
    if (b.status === 'verified') ls.verified++;
    if (isOpt && baseline != null && b.score != null && Number.isFinite(Number(b.score))) {
      const sc = Number(b.score);
      const delta = better === 'higher' ? sc - baseline : baseline - sc;
      ls.deltaSum += delta;
      ls.deltaCount++;
    }

    const mKey = b.modelRef || b.model || b.provider || 'unknown';
    const ms = ensureModel(mKey, b.provider);
    ms.branches++;
    if (b.status === 'verified') ms.verified++;
    else if (b.status === 'failed') ms.failed++;
  }

  for (const d of closedDoors) {
    if (!d || typeof d !== 'object') continue;
    const b = d.branchId ? branchById.get(d.branchId) : null;
    if (b) {
      ensureLens(b.lens).doors++;
      ensureModel(b.modelRef || b.model || b.provider || 'unknown', b.provider).doors++;
    } else if (d.approachTag) {
      ensureLens(d.approachTag).doors++;
    }
  }

  const lensStats = {};
  for (const [k, v] of lensAcc.entries()) {
    const row = { branches: v.branches, verified: v.verified, doors: v.doors };
    if (isOpt) {
      row.avgDelta = v.deltaCount > 0 ? Math.round((v.deltaSum / v.deltaCount) * 1000) / 1000 : null;
    }
    lensStats[k] = row;
  }

  const modelStats = {};
  for (const [k, v] of modelAcc.entries()) {
    modelStats[k] = {
      provider: v.provider,
      branches: v.branches,
      verified: v.verified,
      doors: v.doors,
      failed: v.failed,
    };
  }

  // 2. recurringFailures: aggregate Closed-Doors by (reason, targetSurface, approachTag)
  const failMap = new Map();
  for (const d of closedDoors) {
    if (!d || typeof d !== 'object') continue;
    const reason = String(d.reason || 'error');
    const targetSurface = clip(san(d.targetSurface || ''), 120);
    const approachTag = clip(san(d.approachTag || ''), 80);
    const key = `${reason.toLowerCase()}\t${targetSurface.toLowerCase()}\t${approachTag.toLowerCase()}`;
    const cur = failMap.get(key) || {
      reason,
      targetSurface,
      approachTag,
      count: 0,
      failedAtStage: Number(d.failedAtStage) || 0,
      sampleSummary: clip(san(d.summary || ''), 200),
    };
    cur.count++;
    if (!cur.sampleSummary && d.summary) cur.sampleSummary = clip(san(d.summary), 200);
    if (!cur.failedAtStage && d.failedAtStage) cur.failedAtStage = Number(d.failedAtStage) || 0;
    failMap.set(key, cur);
  }
  const recurringFailures = [...failMap.values()]
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason) || a.targetSurface.localeCompare(b.targetSurface))
    .slice(0, 12);

  // 3. evaluatorStats
  let evalRuns = 0;
  let timeouts = 0;
  let evTamper = 0;
  for (const ev of evidenceList) {
    const kind = String(ev.kind || 'command');
    if (ev.harnessExecuted === true && (kind === 'command' || kind === 'benchmark')) {
      evalRuns++;
    }
    const cmds = Array.isArray(ev.commands) ? ev.commands : [];
    const hadTimeout = cmds.some((c) => c && c.timedOut === true) || (ev.metrics && ev.metrics.matchMode === 'timeout');
    if (hadTimeout) timeouts++;
    if (Array.isArray(ev.changed) && ev.changed.length > 0) evTamper++;
  }
  const doorTamper = closedDoors.filter((d) => d && d.reason === 'tamper_detected').length;
  const doorScope = closedDoors.filter((d) => d && d.reason === 'scope_denied').length;
  const proxyDenied = s.proxy && typeof s.proxy === 'object' ? Number(s.proxy.denied) || 0 : 0;
  const evaluatorStats = {
    runs: evalRuns,
    tamperDetected: Math.max(doorTamper, evTamper),
    scopeDenied: doorScope + proxyDenied,
    timeouts,
  };

  // 4. reviewSuggested / reviewReason / reviewPromptDraft
  const verified = findings.filter((f) => f && f.state === 'verified');
  const disputed = findings.filter((f) => f && f.state === 'disputed');
  const highOrCrit = verified.filter((f) => ['critical', 'high'].includes(String(f.severity || '').toLowerCase()));
  const refutedFp = closedDoors.filter((d) => d && d.reason === 'refuted_fp').length;
  const totalOutcomes = verified.length + closedDoors.length;
  const fpRatio = totalOutcomes > 0 ? refutedFp / totalOutcomes : 0;
  const highFpRatio = (refutedFp >= 2 && fpRatio >= 0.4) || (refutedFp >= 1 && verified.length === 0 && closedDoors.length > 0 && refutedFp / closedDoors.length >= 0.5);

  const reviewReasons = [];
  if (highOrCrit.length > 0) reviewReasons.push(`${highOrCrit.length} critical/high verified finding(s)`);
  if (disputed.length > 0) reviewReasons.push(`${disputed.length} disputed finding(s)`);
  if (evaluatorStats.tamperDetected > 0) reviewReasons.push(`tamper_detected (${evaluatorStats.tamperDetected})`);
  if (evaluatorStats.scopeDenied > 0) reviewReasons.push(`scope_denied (${evaluatorStats.scopeDenied})`);
  if (highFpRatio) reviewReasons.push(`high refuted_fp ratio (${refutedFp}/${totalOutcomes})`);

  const reviewSuggested = reviewReasons.length > 0;
  const reviewReason = reviewSuggested ? clip(san(reviewReasons.join('; ')), 300) : '';
  let reviewPromptDraft = '';
  if (reviewSuggested) {
    const lines = [
      `Read-only independent audit of LAB run ${runId || '(current)'} (track: ${track}).`,
      `Triggers: ${reviewReason}.`,
    ];
    if (highOrCrit.length > 0) {
      const tops = highOrCrit.slice(0, 3).map((f) => `${f.id || 'F'} [${String(f.severity || '').toLowerCase()}] ${clip(san(f.title || ''), 80)}`);
      lines.push(`Verify severity, root cause, and reproduction validity for: ${tops.join('; ')}.`);
    }
    if (disputed.length > 0) {
      lines.push(`Check ${disputed.length} disputed finding(s) for false positives or missed edge cases.`);
    }
    if (evaluatorStats.tamperDetected > 0 || evaluatorStats.scopeDenied > 0) {
      lines.push('Inspect scope or protected-file boundary violations and confirm no untrusted changes remain.');
    }
    if (highFpRatio) {
      lines.push('Review why candidates failed cross-family refutation and suggest tighter reproduction criteria.');
    }
    lines.push('Do not edit files; report concrete mismatches, overclaims, and verified risks.');
    reviewPromptDraft = clip(san(lines.join(' ')), 600);
  }

  // 5. Evaluator command signatures (sanitized) for cross-run skill suggestions
  const evalCfg = (opts && opts.evaluator) || (s && s.evaluator) || (s && s.contract && s.contract.evaluator) || null;
  const evalSigs = [];
  if (evalCfg && typeof evalCfg === 'object') {
    for (const k of ['test', 'bench']) {
      if (typeof evalCfg[k] === 'string' && evalCfg[k].trim()) {
        const cleaned = clip(san(evalCfg[k].trim()), 120);
        if (cleaned && !evalSigs.includes(cleaned)) evalSigs.push(cleaned);
      }
    }
  }

  // 6. suggestedActions (proposals ONLY — never auto-applied)
  const suggestedActions = [];

  if (reviewSuggested) {
    suggestedActions.push({
      kind: 'review',
      priority: 'high',
      title: 'Run independent cross-provider gm_review audit',
      detail: clip(san(`Audit LAB ${runId || ''} with gm_review (read-only): ${reviewReason}`), 260),
    });
  }

  if (isOpt && s.bestBranchId) {
    suggestedActions.push({
      kind: 'commit',
      priority: 'medium',
      title: `Prepare commit_plan for candidate branch ${s.bestBranchId}`,
      detail: clip(san(`Review adopted diff from ${s.bestBranchId} (score ${s.bestScore ?? '-'}, baseline ${baseline ?? '-'}) and split cleanly with commit_plan after user approval.`), 260),
    });
  } else if (!isOpt && verified.length > 0) {
    const ids = verified.slice(0, 5).map((f) => f.id).filter(Boolean).join(', ');
    suggestedActions.push({
      kind: 'commit',
      priority: highOrCrit.length > 0 ? 'high' : 'medium',
      title: 'Organize verified findings and fix patches with commit_plan',
      detail: clip(san(`Verified reproduction evidence ready (${ids || `${verified.length} item(s)`}). Group fixes per finding with commit_plan after user approval.`), 260),
    });
  }

  // Note summary proposal for GameMaster notes/
  const topFail = recurringFailures[0];
  const noteParts = [
    `LAB ${runId || ''} (${track}): ${verified.length} verified, ${closedDoors.length} closed doors`,
    ...(isOpt && s.bestScore != null ? [`best ${s.bestScore} (baseline ${baseline ?? '-'})`] : []),
    ...(topFail ? [`top failure: ${topFail.reason}${topFail.approachTag ? ` [${topFail.approachTag}]` : ''} (${topFail.count}x)`] : []),
  ];
  suggestedActions.push({
    kind: 'note',
    priority: verified.length > 0 ? 'medium' : 'low',
    title: 'Record LAB outcome and lessons in GameMaster notes/',
    detail: clip(san(noteParts.join(' · ')), 260),
  });

  // Rule candidate: repeated failure patterns (>= 2 across this run or combined with prior history), tampering, or scope denials
  const combinedFailCounts = new Map();
  const addFailCount = (rf) => {
    if (!rf || !rf.reason) return;
    const key = `${String(rf.reason).toLowerCase()}\t${String(rf.targetSurface || '').toLowerCase()}\t${String(rf.approachTag || '').toLowerCase()}`;
    const cur = combinedFailCounts.get(key) || { reason: rf.reason, targetSurface: rf.targetSurface || '', approachTag: rf.approachTag || '', count: 0 };
    cur.count += Number(rf.count) || 1;
    combinedFailCounts.set(key, cur);
  };
  for (const rf of recurringFailures) addFailCount(rf);
  for (const h of priorHistory) {
    for (const rf of (h && Array.isArray(h.recurringFailures) ? h.recurringFailures : [])) addFailCount(rf);
  }
  const repeatedFails = [...combinedFailCounts.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count);

  if (evaluatorStats.tamperDetected >= 2 || evaluatorStats.scopeDenied >= 2 || repeatedFails.length > 0) {
    const topRep = repeatedFails[0] || null;
    const isSafety = evaluatorStats.tamperDetected >= 2 || evaluatorStats.scopeDenied >= 2 || (topRep && (topRep.reason === 'tamper_detected' || topRep.reason === 'scope_denied'));
    const detailText = evaluatorStats.tamperDetected >= 2
      ? `Protected file tampering occurred ${evaluatorStats.tamperDetected} times. Propose an explicit project rule / prohibition reminder (user approval required).`
      : evaluatorStats.scopeDenied >= 2
        ? `Scope contract violations were blocked ${evaluatorStats.scopeDenied} times. Propose tightening Scope Contract notes or project rules (user approval required).`
        : `Repeated failure pattern "${topRep.reason}"${topRep.approachTag ? ` (${topRep.approachTag})` : ''}${topRep.targetSurface ? ` on ${topRep.targetSurface}` : ''} occurred ${topRep.count} times. Consider proposing a project rule candidate (user approval required).`;
    suggestedActions.push({
      kind: 'rule',
      priority: isSafety ? 'high' : 'medium',
      title: 'Propose project rule candidate for recurring failures',
      detail: clip(san(detailText), 260),
    });
  }

  // Skill candidate: evaluator command effective across multiple runs, or recurring failure pattern across >= 2 runs
  const priorEvalCounts = new Map();
  for (const h of priorHistory) {
    if (!h || typeof h !== 'object') continue;
    const cmds = Array.isArray(h.evaluatorCommands) ? h.evaluatorCommands : [];
    for (const cmd of cmds) {
      if (typeof cmd === 'string' && cmd) priorEvalCounts.set(cmd, (priorEvalCounts.get(cmd) || 0) + 1);
    }
  }
  const reusableEval = verified.length > 0 ? evalSigs.find((cmd) => (priorEvalCounts.get(cmd) || 0) >= 1) : null;
  const crossRunRepeat = repeatedFails.find((rf) => {
    const inPrior = priorHistory.some((h) => Array.isArray(h?.recurringFailures) && h.recurringFailures.some((p) => p && p.reason === rf.reason && (p.approachTag || '') === rf.approachTag && (p.targetSurface || '') === rf.targetSurface));
    return inPrior;
  });
  if (reusableEval || crossRunRepeat) {
    const detailText = reusableEval
      ? `Evaluator command "${reusableEval}" produced verified results across multiple LAB runs. Consider drafting a reusable skill candidate (user approval required).`
      : `Failure pattern "${crossRunRepeat.reason}"${crossRunRepeat.approachTag ? ` (${crossRunRepeat.approachTag})` : ''} recurred across multiple runs (${crossRunRepeat.count}x). Consider saving a diagnostic or check skill candidate (user approval required).`;
    suggestedActions.push({
      kind: 'skill',
      priority: reusableEval ? 'medium' : 'low',
      title: reusableEval ? 'Propose reusable verification skill candidate' : 'Propose skill candidate for recurring failure check',
      detail: clip(san(detailText), 260),
    });
  }

  const rawMeta = {
    schemaVersion: META_SCHEMA_VERSION,
    runId,
    track,
    repoKey,
    createdAt,
    lensStats,
    modelStats,
    recurringFailures,
    evaluatorStats,
    reviewSuggested,
    reviewReason,
    reviewPromptDraft,
    suggestedActions,
    ...(evalSigs.length ? { evaluatorCommands: evalSigs } : {}),
  };

  return sanitizeDeep(rawMeta, san);
}

function readValidHistoryLines(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const parsed = JSON.parse(t);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.schemaVersion === META_SCHEMA_VERSION) {
        out.push(parsed);
      }
    } catch {
      /* corrupt line skipped safely */
    }
  }
  return out;
}

export function saveMetaReflection(runDir, workspace, meta, opts = {}) {
  if (!meta || typeof meta !== 'object') return null;
  const maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : MAX_REPO_HISTORY;
  const repoKey = meta.repoKey || repoKeyOf(workspace);
  const record = { ...meta, repoKey };

  if (runDir) {
    writeAtomic(path.join(runDir, 'meta.json'), `${JSON.stringify(record, null, 2)}\n`);
  }

  const metaDir = resolveMetaDir({ runDir, metaDir: opts.metaDir, dataDir: opts.dataDir });
  const histFile = path.join(metaDir, `${repoKey}.jsonl`);
  const existing = readValidHistoryLines(histFile);
  existing.push(record);
  const kept = existing.slice(-maxEntries);
  writeAtomic(histFile, `${kept.map((x) => JSON.stringify(x)).join('\n')}\n`);
  return { metaFile: runDir ? path.join(runDir, 'meta.json') : null, historyFile: histFile, repoKey };
}

export function loadRepoMetaHistory(workspace, { limit = 5, metaDir = null, dataDir = DATA_DIR } = {}) {
  const n = Math.max(0, Number(limit) || 0);
  if (n === 0 || !workspace) return [];
  const dir = resolveMetaDir({ metaDir, dataDir });
  const histFile = path.join(dir, `${repoKeyOf(workspace)}.jsonl`);
  const all = readValidHistoryLines(histFile);
  return all.slice(-n);
}

export function summarizePriorMeta(history, { track = null } = {}) {
  const list = Array.isArray(history) ? history.filter((h) => h && typeof h === 'object') : [];
  const matched = track ? list.filter((h) => !h.track || h.track === track) : list;
  const runCount = matched.length;
  if (!runCount) return { runCount: 0, priorPitfalls: [], lensWeights: {} };

  const pitMap = new Map();
  const lensAcc = new Map();

  for (const h of matched) {
    const seenInRun = new Set();
    for (const rf of Array.isArray(h.recurringFailures) ? h.recurringFailures : []) {
      if (!rf || !rf.reason || rf.reason === 'refuter_error') continue;
      const reason = String(rf.reason);
      const targetSurface = clip(maskText(rf.targetSurface || ''), 120);
      const approachTag = clip(maskText(rf.approachTag || ''), 80);
      const key = `${reason.toLowerCase()}\t${targetSurface.toLowerCase()}\t${approachTag.toLowerCase()}`;
      const cur = pitMap.get(key) || {
        reason,
        targetSurface,
        approachTag,
        count: 0,
        runs: 0,
        summary: clip(maskText(rf.sampleSummary || ''), 160),
      };
      cur.count += Number(rf.count) || 1;
      if (!seenInRun.has(key)) {
        seenInRun.add(key);
        cur.runs++;
      }
      if (!cur.summary && rf.sampleSummary) cur.summary = clip(maskText(rf.sampleSummary), 160);
      pitMap.set(key, cur);
    }

    const ls = h.lensStats && typeof h.lensStats === 'object' ? h.lensStats : {};
    for (const [lens, st] of Object.entries(ls)) {
      if (!st || typeof st !== 'object') continue;
      const br = Number(st.branches) || 0;
      if (br <= 0) continue;
      const cur = lensAcc.get(lens) || { branches: 0, verified: 0, doors: 0, deltaSum: 0, deltaCount: 0 };
      cur.branches += br;
      cur.verified += Number(st.verified) || 0;
      cur.doors += Number(st.doors) || 0;
      if (st.avgDelta != null && Number.isFinite(Number(st.avgDelta))) {
        cur.deltaSum += Number(st.avgDelta);
        cur.deltaCount++;
      }
      lensAcc.set(lens, cur);
    }
  }

  const priorPitfalls = [...pitMap.values()]
    .sort((a, b) => b.count - a.count || b.runs - a.runs || a.reason.localeCompare(b.reason))
    .slice(0, 5);

  // Gentle lens weight hints clamped to [0.75, 1.35] so diversity and exploration are never overridden.
  const lensWeights = {};
  for (const [lens, st] of lensAcc.entries()) {
    if (st.branches <= 0) continue;
    const successRate = st.verified / st.branches;
    const doorRate = st.doors / st.branches;
    const avgDelta = st.deltaCount > 0 ? st.deltaSum / st.deltaCount : 0;
    const raw = 1.0 + successRate * 0.3 - doorRate * 0.15 + (avgDelta > 0 ? 0.05 : 0);
    lensWeights[lens] = Math.round(Math.max(0.75, Math.min(1.35, raw)) * 100) / 100;
  }

  return { runCount, priorPitfalls, lensWeights };
}

export function formatPriorPitfallsBlock(priorPitfalls = []) {
  const list = Array.isArray(priorPitfalls) ? priorPitfalls.slice(0, 5) : [];
  if (!list.length) return '';
  const rows = list.map((p) => {
    const bits = [
      `[${p.reason}]`,
      p.approachTag ? `approach "${clip(maskText(p.approachTag), 60)}"` : '',
      p.targetSurface ? `surface "${clip(maskText(p.targetSurface), 80)}"` : '',
      `(${Number(p.count) || 1}x${p.runs > 1 ? ` across ${p.runs} runs` : ''})`,
    ].filter(Boolean);
    return `- ${bits.join(' ')}${p.summary ? `: ${clip(maskText(p.summary), 120)}` : ''}`;
  });
  return ['## Prior-run pitfalls in this repository (avoid repeating these dead ends)', ...rows].join('\n');
}

// Compact safe summary of meta reflection for lab.end events, run.json, and GameMaster party_read / partyEnd
export function metaSummary(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const actions = Array.isArray(meta.suggestedActions) ? meta.suggestedActions : [];
  const fails = Array.isArray(meta.recurringFailures) ? meta.recurringFailures : [];
  return {
    schemaVersion: meta.schemaVersion || META_SCHEMA_VERSION,
    runId: meta.runId || '',
    track: meta.track || 'audit',
    repoKey: meta.repoKey || '',
    reviewSuggested: !!meta.reviewSuggested,
    reviewReason: clip(maskText(meta.reviewReason || ''), 240),
    reviewPromptDraft: clip(maskText(meta.reviewPromptDraft || ''), 500),
    suggestedActionsCount: actions.length,
    suggestedActions: actions.slice(0, 5).map((a) => ({
      kind: a.kind || 'note',
      priority: a.priority || 'low',
      title: clip(maskText(a.title || ''), 120),
      detail: clip(maskText(a.detail || ''), 220),
    })),
    lensStats: meta.lensStats && typeof meta.lensStats === 'object' ? meta.lensStats : {},
    recurringFailures: fails.slice(0, 5).map((f) => ({
      reason: f.reason || 'error',
      targetSurface: clip(maskText(f.targetSurface || ''), 100),
      approachTag: clip(maskText(f.approachTag || ''), 60),
      count: Number(f.count) || 1,
      failedAtStage: Number(f.failedAtStage) || 0,
      sampleSummary: clip(maskText(f.sampleSummary || ''), 140),
    })),
    evaluatorStats: meta.evaluatorStats && typeof meta.evaluatorStats === 'object' ? meta.evaluatorStats : { runs: 0, tamperDetected: 0, scopeDenied: 0, timeouts: 0 },
  };
}
