import http from 'node:http';
import { parseRequestUrl, safeRequestHandler } from './http-url.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { exec, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMockTurn } from './mock.js';
import { runAgentTurn } from './agent.js';
import { answerApproval, approvalState, askChanged, cardRefusal, gmCardRefusal, turnRefusal, writesNothingCommand } from './approvals.js';
import { outcomeGuard } from './outcome.js';
import { rootOf, loadProhibitions, readRules, promptMaterial, LIMITS as RULE_LIMITS, DIR as PROHIBITIONS_DIR, setBuiltinState, builtinsOf } from './prohibitions.js';
import { exampleMatches, sameAs } from './prohibit-match.js';
import { suggestState } from './rules-suggest.js';
import { pickAuto, backstageOf, canBackstage, destinationOf, jobView, speedOf, JOBS as BACKSTAGE_JOBS } from './backstage.js';
import { BossLines } from './boss-line.js';
import { SessionStore, HttpError, httpError, sseHead, writeSSE, acceptsGzip } from './sessions.js';
import { msg, reqLang } from './i18n.js';
import { resolveReplyLang } from './languages.js';
import { HarnessRegistry, HARNESS_IDS } from './harness/index.js';
import { setBgLimit } from './harness/claude.js';
import { usageList, noteLimit, startAutoRecord, nearLimit, limitHolds } from './usage.js';
import { Settings, retiredModel, DATA_DIR, CONFIG_NOTE, DEFAULT_WORKSPACE, PRESETS, gitBranch } from './settings.js';
import { envOf } from './env.js';
import { replyRules, scratchRules, editRules, prohibitionRules, crunchShRules, computerUseMcpRules, GLOBAL_INSTRUCTIONS } from './prompt.js';
import { Orchestrator } from './orchestrator/index.js';
import { resolveMedia, sendMedia, MEDIA_TYPES } from './media.js';
import { listFiles, readTextFile } from './scratch-files.js';
import { CharacterStudio } from './characters/studio.js';
import { Push } from './push.js';
import { TailnetGate } from './tailnet.js';
import { RequestGuard, isLocalRequest, isLoopbackBindHost, lanStartupWarnings } from './security.js';
import { TailnetDoor, createStubTailscaleRunner } from './tailnet-door.js';
import { SignIn, whereFrom } from './signin.js';
import { PagePass, needsPass } from './pass.js';
import { Equipments } from './equipments/index.js';
import { skillsRoute } from './skills/api.js';
// the routes in files of their own (Issue #8): route() calls them with deps (made once, below)
import { pushRoute } from './routes/push.js';
import { equipRoute } from './routes/equip.js';
import { characterRoute } from './routes/characters.js';
import { orchRoute } from './routes/orch.js';
import { workflowRoute } from './routes/workflow.js';
import { WorkflowRunner } from './workflow/index.js';
import { swarmRoute } from './routes/swarm.js';
import { sessionRoute } from './routes/sessions.js';
import { groupRoute } from './routes/groups.js';
import { bookmarksRoute } from './routes/bookmarks.js';
import { Bookmarks } from './bookmarks.js';
import { appRoute, pageRoute } from './routes/app.js';
import { gmRoute } from './routes/gm.js';
import { savepointRoute } from './routes/savepoints.js';
import { rewindRoute } from './routes/rewind.js';
import { btwRoute } from './routes/btw.js';
import { storageRoute } from './routes/storage.js';
import { trajectoryRoute } from './routes/trajectory.js';
import { createTrajectoryService } from './trajectory/index.js';
import { ownLoopToolDefs, harnessToolDefs } from './trajectory/turn-tools.js';
import { tailnetRoute } from './routes/tailnet.js';
import { computerUseRoute } from './routes/computer-use.js';
import { createComputerUseClient, swarmMouseAgentId } from './computer-use.js';
import { ComputerUseHost, computerUseKit } from './computer-use-mcp.js';
import { ExtensionsManager } from './extensions.js';
import { extensionsRoute } from './routes/extensions.js';
import { configureSearch } from './search/mcp.js';
import { NEXT } from './routes/next.js';
import { Storage } from './storage.js';
import { SCRATCH_ROOT } from './tools.js';
import { SkillScout } from './skills/suggest.js';
import { SkillSmith } from './skills/smith.js';
import { Battle } from './battle.js';
import { Progress } from './progress.js';
import { Casino } from './casino.js';
import { sweepLinks } from './skills/links.js';
import { migrateHome } from './skills/index.js';
import { kernelSelection, readRelease, fetchKernel, Kernel } from './kernel/index.js';
import { readKernelStats } from './kernel/stats.js';
import { SwarmHost } from './swarm/host.js';
import { LabHost } from './lab/host.js';
import { mcpRoute } from './swarm/mcp.js';
import { ShHost, shKit, shBinaryStatus } from './sh/index.js';
import { GmHost } from './gm/host.js';
import { userFolders } from './gm/tools.js';
import { BOOT_ID, fromRestart, takeOver, listenAgain, Restarter } from './restart.js';
import { UpdateCheck } from './update.js';
import { recordError, recentErrors, cleanText, diagnosticsText } from './diagnostics.js';
import { installCrashHandlers } from './crash-log.js';
import { installChildStdioGuard } from './child-stdio.js';
import { recordAppWrites, onRestore } from './written.js';

installChildStdioGuard();

// the diagnostics' recent errors (OPTIONS → DATA): what the server prints as a warning or an error is also kept,
// in memory only (server/diagnostics.js)
for (const level of ['warn', 'error']) {
  const print = console[level].bind(console);
  console[level] = (...args) => {
    print(...args);
    try {
      const one = (a) => {
        if (a instanceof Error) return a.message;
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      };
      recordError({ where: 'server', message: args.map(one).join(' ') });
    } catch {
      /* printing goes on */
    }
  };
}

// GUILD → KERNEL: is there a kernel, which one, what it proves, what it has done (hello is cached a minute)
let kernelHello = { file: null, at: 0, info: null };
async function kernelInfo() {
  const selection = kernelSelection();
  const file = selection.path;
  if (file && (file !== kernelHello.file || Date.now() - kernelHello.at > 60000)) {
    const k = await Kernel.open().catch(() => null);
    kernelHello = { file, at: Date.now(), info: k ? k.info : null };
    if (k) k.close();
  }
  const info = file ? kernelHello.info : null;
  const rel = readRelease();
  return {
    available: !!info,
    source: selection.source,
    release: rel ? rel.tag : null,
    version: info ? info.version : null,
    expectedVersion: selection.expectedVersion,
    matches: !!info && info.version === selection.expectedVersion,
    staleLocal: selection.staleLocal,
    disabled: !!selection.disabled,
    theorems: info ? info.theorems : [],
    mode: process.env.CRUNCH_KERNEL_MODE || orchestrator.store.config.kernelMode || 'shadow',
    stats: readKernelStats(),
  };
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(ROOT, 'web');
const PORT = Number(envOf('PORT') || process.env.PORT || 3939);
const HOST = String(envOf('HOST') || process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';

// ── diagnostics (OPTIONS → DATA; server/diagnostics.js): GET /api/diagnostics → { text }. Only the facts a person
// would paste into an issue: no key, token, e-mail, account, plan or base URL; nothing is sent anywhere ──
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
  } catch {
    return '';
  }
})();
const PRESET_IDS = new Set(PRESETS.map((p) => p.id));
// a provider id → its kind: the built-in, one-click and harness ones by their id, any other one "custom" (its id is
// a name the user chose)
function providerKind(id) {
  if (id === 'mock' || id === 'deepseek' || id === 'env' || PRESET_IDS.has(id) || HARNESS_IDS.includes(id)) return id;
  return id ? 'custom' : '?';
}
let commitOnce = null;
function gitCommit() {
  if (!commitOnce) commitOnce = new Promise((resolve) => execFile('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? '' : String(out).trim().slice(0, 40))));
  return commitOnce;
}
const SECRET_ENV = /API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE[_-]?KEY/i; // as server/tools.js safeEnv
function collectKnownSecrets() {
  const devices = push.data?.devices;
  return [
    ...settings.providers().map((p) => p.apiKey),
    ...equipments.list().flatMap((e) => Object.values(equipments.envOf(e.id) || {})),
    ...Object.entries(process.env).filter(([k]) => SECRET_ENV.test(k)).map(([, v]) => v),
    signin.peekToken(),
    pagePass.peekSecret(),
    push.data?.vapid?.privateJwk?.d,
    ...(Array.isArray(devices) ? devices.flatMap((d) => [d?.endpoint, d?.keys?.auth, d?.keys?.p256dh]) : []),
  ].filter((value) => typeof value === 'string' && value.length > 0);
}

async function diagnostics() {
  const providers = settings.providers();
  const hostOf = (u) => {
    try {
      return new URL(u).host;
    } catch {
      return '';
    }
  };
  const secrets = collectKnownSecrets();
  const urls = providers.flatMap((p) => [p.baseURL, hostOf(p.baseURL)]).filter(Boolean);
  const clean = (t) => cleanText(t, { secrets, urls });
  const k = await kernelInfo().catch(() => ({}));
  const all = [...store.sessions.values()];
  const facts = {
    version: PKG_VERSION,
    commit: await gitCommit(),
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    node: process.version,
    harnesses: harnesses.snapshot().map((h) => ({ label: h.label, installed: !!h.installed, loggedIn: !!h.loggedIn, version: h.version || '', error: h.error || '' })),
    models: providers.map((p) => ({ kind: providerKind(p.id), models: p.models.length, key: p.id === 'mock' ? '' : p.noKey ? 'no key needed' : p.apiKey ? 'key set' : 'no key' })),
    defaultModel: providerKind(String(settings.defaultModel || '').split('/')[0]),
    permission: settings.defaultPermission,
    kernel: { available: !!k.available, source: k.source || '', release: k.release || '', version: k.version || '', mode: k.mode || 'shadow' },
    sessions: { total: all.length, archived: all.filter((s) => s.archived).length, running: store.runs.size },
    errors: recentErrors(),
  };
  return { text: diagnosticsText(facts, clean) };
}

// Desktop supervisor mode (CRUNCH_SUPERVISOR=desktop, docs/internal/tauri-rust.md):
//   - emits 1-line JSON control events to stdout ({ crunch: 'supervisor', type, ... })
//   - accepts `quit` / `{"type":"quit"}` or EOF on stdin for graceful shutdown on Windows
//   - suppresses `--open` (the desktop window opens the URL itself)
const DESKTOP_SUPERVISED = envOf('SUPERVISOR') === 'desktop';
function supervisorSend(ev) {
  if (!DESKTOP_SUPERVISED) return;
  try {
    process.stdout.write(`${JSON.stringify({ crunch: 'supervisor', ...ev })}\n`);
  } catch {
    /* stdout closed */
  }
}

// Single-instance lock per DATA_DIR (server.lock): prevents two servers on different ports
// (e.g. desktop exe and `npm start`) from writing the same data folder concurrently.
const DATA_LOCK_FILE = path.join(DATA_DIR, 'server.lock');
let ownsDataLock = false;
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return !!(err && err.code === 'EPERM');
  }
}
function readDataLock() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_LOCK_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}
function tryAcquireDataLock() {
  if (ownsDataLock) return { ok: true };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const supPid = Number(envOf('SUPERVISOR_PID'));
  const payload = `${JSON.stringify({ pid: process.pid, port: PORT, host: HOST, bootId: BOOT_ID, startedAt: Date.now(), supervisor: envOf('SUPERVISOR') || '', ...(Number.isInteger(supPid) && supPid > 0 ? { supervisorPid: supPid } : {}) })}\n`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(DATA_LOCK_FILE, 'wx');
      try {
        fs.writeFileSync(fd, payload, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      ownsDataLock = true;
      return { ok: true };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') return { ok: true }; // unreadable/RO edge case: do not break startup
      const existing = readDataLock();
      if (existing && existing.pid === process.pid) {
        ownsDataLock = true;
        return { ok: true };
      }
      if (existing && pidAlive(existing.pid)) {
        return { ok: false, holder: existing };
      }
      // Stale lock from a crashed process (or corrupt file): remove once and retry.
      try {
        fs.rmSync(DATA_LOCK_FILE, { force: true });
      } catch {
        return { ok: false, holder: existing };
      }
    }
  }
  return { ok: false, holder: readDataLock() };
}
function releaseDataLock() {
  if (!ownsDataLock) return;
  ownsDataLock = false;
  try {
    const existing = readDataLock();
    if (!existing || existing.pid === process.pid) fs.rmSync(DATA_LOCK_FILE, { force: true });
  } catch {
    /* already removed */
  }
}

function buildCrashCleaner() {
  try {
    const providers = settings.providers();
    const hostOf = (u) => {
      try {
        return new URL(u).host;
      } catch {
        return '';
      }
    };
    const secrets = collectKnownSecrets();
    const urls = providers.flatMap((p) => [p.baseURL, hostOf(p.baseURL)]).filter(Boolean);
    return (t) => cleanText(t, { secrets, urls });
  } catch {
    const secrets = Object.entries(process.env)
      .filter(([k]) => SECRET_ENV.test(k))
      .map(([, v]) => v)
      .filter((value) => typeof value === 'string' && value.length > 0);
    return (t) => cleanText(t, { secrets });
  }
}

// a restart (server/restart.js): this process was started by the server it replaces. Every module above has loaded
// (a file that cannot load ends it before this line, and the old server goes on); now the old one saves and frees the
// port, and only then is anything read from the data folder
await takeOver();

// Acquire the per-DATA_DIR lock after handover (on restart, retry briefly while the old server releases its lock).
if (envOf('DATA_LOCK') !== 'off') {
  let lockRes = tryAcquireDataLock();
  if (!lockRes.ok && fromRestart) {
    for (let i = 0; i < 20 && !lockRes.ok; i++) {
      await new Promise((r) => setTimeout(r, 100));
      lockRes = tryAcquireDataLock();
    }
  }
  if (!lockRes.ok) {
    const h = lockRes.holder || {};
    supervisorSend({ type: 'lock_busy', pid: h.pid || null, port: h.port || null, dataDir: DATA_DIR });
    console.error(`\n  ✗ data folder ${DATA_DIR} is already in use by Crunch Code (pid ${h.pid || '?'}, port ${h.port || '?'})\n`);
    process.exit(1);
  }
  process.on('exit', releaseDataLock);
}

// every write of this process is the app's own, never a session command's (server/written.js; the outcome guard
// leaves it out of a command's window)
recordAppWrites();
installCrashHandlers({
  dataDir: DATA_DIR,
  getClean: buildCrashCleaner,
  recordError,
  version: PKG_VERSION,
  onFatal: () => releaseDataLock(),
});
const settings = new Settings();
// a key file a command changed is put back from what the app keeps (server/outcome.js, builtin:keys)
onRestore(path.join(DATA_DIR, 'config.json'), () => {
  settings.save();
  return true;
});
// the built-in prohibitions each repository's user changed: kept in config.json (server/prohibitions.js builtinsOf)
setBuiltinState((key) => settings.builtinRules(key));
// Claude Code / Codex: their status and model lists load in the background
const harnesses = new HarnessRegistry();
// how long Claude Code's background work may go on after its answer (OPTIONS → MODELS; none by default): read when
// each turn starts, so a change needs no restart
setBgLimit(() => settings.bgLimitMin * 60000);
settings.harness = harnesses;
const bootHarnessRefresh = harnesses.refreshAll().catch(() => {});
// Test and demo servers must never run Tailscale Serve for the page.
const noTailscale = envOf('PROVIDER') === 'mock' || envOf('SERVER_TAILSCALE') === 'off';
// one turn with a resolved model in a given folder. The orchestrator's workers add:
//   maxSteps  a profile's step limit;  system  the worker rules (a harness gets them appended to
//   its system prompt; our loop reads them from the <system-reminder> in messages)
//   worker    { taskId, attempt, type, writes, objective, conflicts }: the mock plays a RAID worker
//   scratch   the session's scratch folder (DATA_DIR/scratch/<id>): our loop's file tools may use it, and
//             the agent is told to put its temporary files there (a RAID worker gets its own inside it:
//             DATA_DIR/scratch/<id>/<run id>-<task id>, orchestrator/index.js workerScratch)
// notice: words a harness hears before the prompt (sessions.js harnessNotice: actions a prohibition stopped last turn)
// inbox: the steers you send while the turn runs (sessions.js makeInbox; only for a turn that can read them)
// swarmTools: a Swarm agent's run_command (with background), and what is added after a command's result (our loop
// only: server/swarm/run.js modelTurn)
// env: variables for a harness's process (a Swarm agent's ports and name: server/swarm/run.js harnessTurn)
// ask: the session's choice cards (sessions.js ask, server/questions.js): only a turn someone answers gives it
// skillCall: { name, path } of a skill the prompt called by name (/<name>, server/skills/command.js): Codex gets it as
// an input item of its own; the other harnesses get it in the prompt's words already
// folders: more folders the AI works in besides its own (GameMaster: the user's folders, server/gm/host.js): Claude
// Code gets them with --add-dir, our loop's file tools may use them. Each write there is asked as the mode says
// sessionId: the session the turn belongs to
// watched: the outcome guard looks at this turn's commands (sessions.js: our own loop, Claude Code, Codex and the ACP
// CLIs in a session): the rules for changing files allow commands and scripts (with the harness's own tool names), and
// AUTO EDIT lets them through (approvals.js O6)
async function runTurn({ messages, emit, signal, approve, workspace = DEFAULT_WORKSPACE, model, effort, replyLang, harnessSession, resumeSessionAt = null, forkSession = false, onHarnessSession, onCheckpoint = null, permission = 'ask', maxSteps = null, system = '', worker = null, equipKit = null, guardWrite = null, extraTools = null, scratch = null, notice = '', carryHistory = null, inbox = null, swarmTools = null, swarmAgent = null, env = null, ask = null, skillCall = null, folders = null, sessionId = null, watched = false, labBranch = null, allowMouse = null, turnId = null, parentTaskId = null, participants = null }) {
  const m = model || settings.resolve(settings.defaultModel);
  if (!m) throw httpError(400, 'err.modelUnknownDefault');
  const useSh = settings.crunchSh && shHost.isAvailable();
  // Agent Trace Recorder (server/trajectory/): OFF by default; completely isolated from normal turn execution
  let trajCaptureId = null;
  let trajEmit = emit;
  let trajAborted = false;
  let trajError = null;
  if (trajectory && trajectory.isActiveFor(workspace)) {
    try {
      const sess = sessionId ? store.sessions.get(sessionId) : null;
      const isGmTurn = !!(sess && sess.kind === 'gm') || (Array.isArray(folders) && folders.length > 0);
      const isSwarmTurn = !!(swarmTools || (env && env.CRUNCH_SWARM_AGENT));
      const agentRole = isGmTurn ? 'gm' : worker ? 'worker' : isSwarmTurn ? 'swarm_worker' : 'solo';
      const taskId = (worker && worker.taskId) || turnId || undefined;
      const resolvedParentTaskId = parentTaskId || (worker && worker.parentTaskId) || (sess && (sess.parent || sess.parentSessionId)) || null;
      // the tools this turn really has (server/trajectory/turn-tools.js): our loop's list now; a harness's Crunch Code
      // MCP tools are set below, once its kit is built (trajectory.collector.setTools)
      const rawToolDefs = m.provider === 'harness' ? [] : ownLoopToolDefs({ workspace, extraTools, ask, equipKit, swarmTools, crunchSh: useSh });
      const traceParticipants = Array.isArray(participants) ? participants.slice() : [];
      if (worker && Array.isArray(worker.participants)) traceParticipants.push(...worker.participants);
      // Track upstream GM / parent session model for strict mixed-model provenance
      if (sess && sess.kind !== 'gm' && gm && gm.watching && gm.watching(sess.id)) {
        const gmSess = [...store.sessions.values()].find((x) => x && x.kind === 'gm');
        if (gmSess && gmSess.modelRef) {
          try {
            traceParticipants.push({ role: 'gm', model: settings.resolve(gmSess.modelRef) });
          } catch {
            /* ignore */
          }
        }
      }
      if (sess && sess.parent) {
        const parentSess = store.sessions.get(sess.parent);
        if (parentSess && parentSess.modelRef) {
          try {
            traceParticipants.push({ role: parentSess.kind === 'gm' ? 'gm' : 'parent', model: settings.resolve(parentSess.modelRef) });
          } catch {
            /* ignore */
          }
        }
      }
      trajCaptureId = trajectory.collector.startCapture({
        sessionId: sessionId || '',
        taskId,
        parentTaskId: resolvedParentTaskId,
        turnId,
        agentRole,
        model: m,
        workspace,
        worktree: worker || isSwarmTurn ? workspace : null,
        gitBranch: gitBranch(workspace),
        permission,
        systemPrompt: system || '',
        inputMessages: Array.isArray(messages) ? messages : [],
        tools: rawToolDefs,
        taskDependencies: worker && Array.isArray(worker.dependsOn) ? worker.dependsOn : [],
        participants: traceParticipants,
        scratch,
      });
      if (trajCaptureId) {
        trajEmit = (ev) => {
          emit(ev);
          trajectory.collector.recordEvent(trajCaptureId, ev);
        };
      }
    } catch {
      trajCaptureId = null;
      trajEmit = emit;
    }
  }
  const runBody = async () => {
  if (m.provider === 'harness') {
    const caps = harnesses.caps(m.harness);
    const supportsHttpMcp = m.harness === 'claude-code' || m.harness === 'codex' || !!(caps && caps.acp && caps.equip !== false);
    const sess = sessionId ? store.sessions.get(sessionId) : null;
    const isGmTurn = !!(sess && sess.kind === 'gm') || (Array.isArray(folders) && folders.length > 0);
    const liveSwarm = !isGmTurn && sessionId && sess && swarmAgent && typeof swarmAgent === 'object' ? swarms.swarmOf(sessionId) : null;
    const swarmMouse = liveSwarm && !liveSwarm.over && liveSwarm.id === swarmAgent.runId && liveSwarm.agents.has(swarmAgent.agentId)
      ? { sessionId, runId: liveSwarm.id, agentId: swarmAgent.agentId }
      : null;
    const canShMcp = useSh && supportsHttpMcp;
    const mouseDenied = allowMouse === false || (!!labBranch && !(typeof labBranch === 'object' && labBranch.mouseAllowed === true));
    // Never fall back to the parent session's Mouse identity if a Swarm worker identity cannot be authenticated.
    // D7: LAB branches never attach crunch-mouse MCP unless explicitly allowed by the scope contract.
    const canCuMcp = settings.computerUseMcp && computerUseHost.isAvailable() && supportsHttpMcp && (!swarmAgent || !!swarmMouse) && !mouseDenied;
    // the harness runs its own loop and tools in the folder; we add the scratch folder, the repository's rules
    // and prohibitions (.crunch-code/) and our reply rules to its prompt
    const appended = [
      ...(system ? [system, ''] : []),
      ...(scratch ? [...scratchRules(scratch), ''] : []),
      ...(canShMcp ? [...crunchShRules(), ''] : []),
      ...(canCuMcp ? [...computerUseMcpRules({ swarm: swarmMouse }), ''] : []),
      ...editRules(undefined, { watched, harness: m.harness }),
      '',
      ...prohibitionRules(promptMaterial(workspace)),
      '',
      ...replyRules(replyLang),
    ];
    // a limit notice of the harness: a used-up window holds its models until it resets (server/usage.js)
    const emitH = (ev) => {
      if (ev && ev.type === 'limit') noteLimit(ev);
      trajEmit(ev);
    };
    let shLease = null;
    let ownOutcome = null;
    let shTurnId = null;
    let onShAbort = null;
    let cuLease = null;
    let onCuAbort = null;
    let kit = equipKit;
    const liveMode = () => {
      try {
        return (sessionId && store.sessions.get(sessionId)?.permission) || permission;
      } catch {
        return permission;
      }
    };
    if (canShMcp) {
      shTurnId = `sh-${sessionId || 'anon'}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      // Reuse the session's outcome guard when present (a session's turn: Claude Code, Codex, an ACP CLI; the guard
      // then sees each crunch-sh command once, here, and the harness opens no second window for it); for a turn without
      // one (a RAID worker, a Swarm agent), attach a per-turn outcome guard inside POST /api/sh/mcp so protected-file
      // changes are detected and restored synchronously before the MCP tool result returns.
      let shOutcome = approve && approve.outcome ? approve.outcome : null;
      if (!shOutcome && !isGmTurn && workspace) {
        ownOutcome = outcomeGuard({
          scope: sessionId || shTurnId,
          workspace,
          scratch,
          emit: emitH,
          readsOnly: writesNothingCommand,
          askChanged: (o) => askChanged({ ...o, emit: emitH, scope: sessionId || shTurnId, mode: liveMode() }),
          patrolMs: 0,
        });
        shOutcome = ownOutcome;
      }
      shLease = shHost.issue(shTurnId, {
        scope: sessionId || '',
        turnId: shTurnId,
        workspace,
        scratch,
        roots: [...(scratch ? [scratch] : []), ...(Array.isArray(folders) ? folders : [])],
        env,
        approve,
        emit: emitH,
        outcome: shOutcome,
        signal,
      });
      kit = shKit({ url: shLease.url, token: shLease.token, base: kit });
      if (signal) {
        onShAbort = () => shHost.cancelTurn(shTurnId);
        if (signal.aborted) onShAbort();
        else signal.addEventListener('abort', onShAbort, { once: true });
      }
    }
    if (canCuMcp) {
      const labMouseScope = labBranch && typeof labBranch === 'object' && labBranch.mouseAllowed === true
        ? {
            runId: labBranch.runId || '',
            branchId: labBranch.branchId || '',
            allowedWindows: Array.isArray(labBranch.allowedWindows) ? labBranch.allowedWindows : [],
            onScopeDenied: typeof labBranch.onScopeDenied === 'function' ? labBranch.onScopeDenied : null,
            onScreenshot: typeof labBranch.onScreenshot === 'function' ? labBranch.onScreenshot : null,
            onUiTree: typeof labBranch.onUiTree === 'function' ? labBranch.onUiTree : null,
          }
        : null;
      const cuTurnId = `cu-${swarmMouse ? `${swarmMouse.runId}-${swarmMouse.agentId}` : labMouseScope ? `${labMouseScope.runId}-${labMouseScope.branchId}` : (sessionId || 'anon')}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const cuAgentId = swarmMouse ? swarmMouseAgentId(swarmMouse) : labMouseScope ? `lab:${labMouseScope.runId}:${labMouseScope.branchId}` : (isGmTurn ? 'gamemaster' : (sessionId || cuTurnId));
      cuLease = computerUseHost.issue(cuTurnId, {
        turnId: cuTurnId,
        sessionId: sessionId || '',
        session: sess,
        agentId: cuAgentId,
        ...(swarmMouse ? { swarm: swarmMouse } : {}),
        ...(labMouseScope ? { labScope: labMouseScope } : {}),
        scratch,
        permission,
        getPermission: liveMode,
        approve,
        emit: emitH,
        signal,
      });
      kit = computerUseKit({ url: cuLease.url, token: cuLease.token, base: kit });
      if (signal) {
        onCuAbort = () => { computerUseHost.cancelTurn(cuTurnId).catch(() => {}); };
        if (signal.aborted) onCuAbort();
        else signal.addEventListener('abort', onCuAbort, { once: true });
      }
    }
    const cuEnv = mouseDenied ? {} : computerUse.sessionEnv();
    const turnEnv = Object.keys(cuEnv).length || env ? { ...cuEnv, ...(env || {}) } : null;
    if (trajCaptureId) {
      try {
        trajectory.collector.setTools(trajCaptureId, harnessToolDefs({ ids: kit && Array.isArray(kit.ids) ? kit.ids : [], swarm: !!swarmAgent }));
      } catch {
        /* the trace never changes the turn */
      }
    }
    try {
      return await harnesses.runTurn(m.harness, { messages, emit: emitH, signal, approve, workspace, model: m.model, effort, appendSystemPrompt: appended.join('\n'), resume: harnessSession, resumeSessionAt, forkSession, onSession: onHarnessSession, onCheckpoint, permission, maxTurns: maxSteps, equipKit: kit, scratch, notice, carryHistory, inbox, ...(turnEnv ? { env: turnEnv } : {}), ...(ask ? { ask } : {}), ...(skillCall ? { skillCall } : {}), ...(folders && folders.length ? { addDirs: folders } : {}) });
    } finally {
      if (signal && onCuAbort) signal.removeEventListener('abort', onCuAbort);
      if (cuLease) {
        if (labBranch && typeof labBranch === 'object' && labBranch.mouseAllowed === true) {
          await computerUseHost.releaseAgent(cuLease.agentId).catch(() => {});
        }
        cuLease.revoke();
      }
      if (signal && onShAbort) signal.removeEventListener('abort', onShAbort);
      if (shLease) shLease.revoke();
      if (ownOutcome) await ownOutcome.end({ signal }).catch(() => {});
    }
  }
  if (m.provider === 'mock') return runMockTurn({ messages, emit: trajEmit, signal, approve, replyLang, equipKit, workspace, inbox, ask, extraTools });
  const config = { apiKey: m.apiKey, baseURL: m.baseURL, model: m.model, vision: m.vision, workspace, maxSteps: maxSteps ?? settings.maxSteps, effort, replyLang, permission, equipKit, guardWrite, extraTools, scratch, sessionId, shClient: shHost.client, crunchSh: useSh, ...(folders && folders.length ? { folders } : {}), ...(swarmTools || {}), ...(ask ? { ask } : {}), ...(watched ? { watched: true } : {}) };
  return runAgentTurn({ config, messages, emit: trajEmit, signal, approve, inbox });
  };
  try {
    return await runBody();
  } catch (err) {
    trajError = err && err.message ? err.message : String(err);
    throw err;
  } finally {
    if (trajCaptureId) {
      trajAborted = !!(signal && signal.aborted);
      trajectory.collector.finishCapture(trajCaptureId, {
        aborted: trajAborted,
        error: trajAborted ? null : trajError,
        gitBranch: gitBranch(workspace),
      });
    }
  }
}

// sessions used to live under workspaces/<folder>-<hash>/sessions; fold them into one list
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
function migrateLegacySessions() {
  const base = path.join(DATA_DIR, 'workspaces');
  if (!fs.existsSync(base)) return;
  const slug = `${path.basename(DEFAULT_WORKSPACE).replace(/[^\w.-]+/g, '_') || 'root'}-${crypto.createHash('sha1').update(DEFAULT_WORKSPACE).digest('hex').slice(0, 8)}`;
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  for (const d of fs.readdirSync(base)) {
    const dir = path.join(base, d, 'sessions');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        // only the current folder's sessions can be matched to a path; the rest ask for a folder
        if (!s.workspace) s.workspace = d === slug ? DEFAULT_WORKSPACE : null;
        fs.writeFileSync(path.join(SESSIONS_DIR, f), JSON.stringify(s));
        fs.unlinkSync(path.join(dir, f));
      } catch (err) {
        console.warn(`  ! could not migrate ${f}: ${err.message}`);
      }
    }
  }
}
migrateLegacySessions();
const store = new SessionStore({ dir: SESSIONS_DIR, runner: runTurn, settings });
// Bookmarks (DATA_DIR/bookmarks.json): independent snapshots of bookmarked AI replies
const bookmarks = new Bookmarks(path.join(DATA_DIR, 'bookmarks.json'), { store });
onRestore(bookmarks.file, () => bookmarks.save());
// Re-broadcast sessions to connected /api/events clients when background harness probing
// finishes or readiness changes, so idle clients reconnected right after a restart do not
// stay stuck with stale modelReady: false.
harnesses.onChange(({ id } = {}) => {
  if (!id || store.usesModelPrefix(`${id}/`)) store.broadcastSessions();
});
bootHarnessRefresh.then(() => store.broadcastSessions());
// orchestrator mode: a RAID is a session turn whose workers are child dispatches of runTurn
const orchestrator = new Orchestrator({ settings, harnesses, runner: runTurn });
store.orchestrator = orchestrator;
// dedicated Rust shell host (server/sh/): resident crunch-sh process and Streamable HTTP MCP at /api/sh/mcp
const shHost = new ShHost({
  mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/sh/mcp`,
  onPush: (info) => gm && gm.seeShPush(info.scope, info),
});
// crunch-mouse computer-use bridge (server/computer-use.js) and shared Streamable HTTP MCP host at /api/computer-use/mcp
const computerUse = createComputerUseClient();
store.computerUse = computerUse;
const computerUseHost = new ComputerUseHost({
  client: computerUse,
  mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/computer-use/mcp`,
  getStudio: () => store.characters,
  onTell: (ev) => store.tell(ev),
});
store.computerUseHost = computerUseHost;
// optional extensions manager (server/extensions.js): Crunch Sh & Crunch Mouse install/uninstall/status
const extensions = new ExtensionsManager({ settings, shHost, computerUse, dataDir: DATA_DIR });
// a Swarm (⚔ PARTY → 🐝): one session turn whose agents organise themselves on a board (server/swarm/host.js)
// (its Claude Code / Codex agents reach the board over MCP at mcpUrl: server/swarm/mcp.js)
const swarms = new SwarmHost({ settings, harnesses, runner: runTurn, config: () => orchestrator.store.config, mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/swarm/mcp`, mouse: computerUseHost });
store.swarm = swarms;
swarms.turnOf = (s, row) => store.turnOf(s, row); // (a stored turn whole: its events are read when asked for)
// a LAB run (server/lab/host.js): one session turn of diverging branches, the harness's own verification and a refuter
// from another provider; started by POST /api/sessions/:id/lab (server/routes/sessions.js). A run cut off by a stop
// of this server leaves no worktree: recover() removes them at the start
const labs = new LabHost({ settings, harnesses, runner: runTurn, secrets: collectKnownSecrets, tasterConfig: () => orchestrator.store.labTasterRuntime(), mouse: computerUseHost });
store.lab = labs;
labs
  .recover()
  .then((n) => n && console.log(`  ✓ LAB: ${n} cut-off run(s) cleaned up`))
  .catch((err) => console.warn(`  ! lab recovery: ${err.message}`));
// GameMaster (server/gm/): one session that runs the others; its Claude Code / Codex / Grok turns reach its tools over
// MCP at mcpUrl. secrets(): what it never passes on from another session (the providers' keys, the equipment's values)
const gm = new GmHost({
  store,
  settings,
  mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/gm/mcp`,
  usage: () => usageList({ settings, harnesses }).items.map((x) => ({ label: x.label, kind: x.kind, bars: x.value && Array.isArray(x.value.bars) ? x.value.bars.map((b) => ({ label: b.label, usedPercent: b.usedPercent, resetsAt: b.resetsAt || null, scope: b.scope || '' })) : null, read: !!x.value })),
  // (called while a GameMaster turn runs, long after `equipments` below is made)
  secrets: collectKnownSecrets,
  // → { pct } of its fullest window at 90 % or more (a window used up: 100), or null
  isNear: (ref) => {
    const models = settings.models();
    const near = nearLimit(models)(ref);
    if (near) return { pct: near.pct };
    return limitHolds(models)(ref) ? { pct: 100 } : null;
  },
  // its tool server_restart (the user is asked first, every time): this server's restart, after its own turn
  restart: (o) => restarter.request(o),
});
store.gm = gm;
// the storage (server/storage.js, OPTIONS → DATA): the scratch of sessions not used for some days is deleted by itself,
// the sizes on the screen, and a low free space told to every page and to GameMaster
const storage = new Storage({ store, settings, gm, scratchRoot: SCRATCH_ROOT, dataDir: DATA_DIR, tell: (ev) => store.tell(ev) });
// Masked Trajectory Logging (server/trajectory/, OPTIONS → TRAJECTORY): OFF by default, strictly local
const trajectory = createTrajectoryService({
  dataDir: DATA_DIR,
  settings,
  getSecrets: collectKnownSecrets,
});
// character sessions (GUILD → CHARACTERS): the studio runs their turns (server/characters/studio.js)
const studio = new CharacterStudio({ dataDir: DATA_DIR, harnesses });
store.characters = studio;
// equipment (GUILD → EQUIPMENTS): MCP servers a session can wear, run as their own processes
const equipments = new Equipments();
store.equipments = equipments;
// a turn's error, for the diagnostics: the kind of AI it used, never a name the user gave a provider
store.onError = (s, ev) => recordError({ where: 'turn', harness: providerKind(String(s.modelRef || '').split('/')[0]), message: ev.message });
// the prohibition suggestions on a new session's first prompt: the backstage model of GUILD → SETTINGS
// (server/rules-suggest.js, server/backstage.js)
store.rulesDeps = { config: () => orchestrator.store.config, settings, harnesses };
// the BOSS's one-line description of a command (server/boss-line.js), the same backstage setting
store.bossLines = new BossLines(store.rulesDeps);
// the skill candidates after a turn (backstage job 'skills', server/skills/suggest.js)
const scout = new SkillScout({ ...store.rulesDeps, store });
store.scout = scout;
// the skill sessions: a candidate made into a skill, a skill changed, "install?" (server/skills/smith.js)
const smith = new SkillSmith({ store, scout, settings });
store.smith = smith;
// persistent pipeline workflow runner (server/workflow/): cmd / sh_batch / sh_probe / agent / gate / wait
const workflows = new WorkflowRunner({
  runsDir: path.join(DATA_DIR, 'workflow-runs'),
  orchStore: orchestrator.store,
  sessionStore: store,
  shHost,
  settings,
  secrets: collectKnownSecrets,
});
store.workflows = workflows;
// the shared battle of every session: one multiplier, combo, POWER and colour stage for the PC and the phone alike
// (server/battle.js; its arithmetic is web/js/battle-core.js). Saved in DATA_DIR/battle.json
const battle = new Battle({ file: path.join(DATA_DIR, 'battle.json'), tell: (ev) => store.tell(ev), runs: () => store.battleRuns() });
store.battle = battle;
// Cr, levels, the SHOP, STREAK, STATS and the TOOL DEX: one record for every page (server/progress.js; its
// arithmetic is web/js/progress-core.js). Saved in DATA_DIR/progress.json
const progress = new Progress({ file: path.join(DATA_DIR, 'progress.json'), tell: (ev) => store.tell(ev), findTurn: (id) => store.findTurn(id), saveSession: (s, rec) => store.turnChanged(s, rec, ['result', 'clientStats']) });
store.progress = progress;
// the idle ARENA's Cr games, DOUBLE UP and HOLD'EM (server/casino.js): the tables are kept in progress.json
const casino = new Casino(progress);
// a BOSS DEFEAT BONUS pays Boss Bounty's Cr for every colour stage that came back
battle.onRestore = (r) => progress.bossBounty(Math.max(0, r.to.stage - r.from.stage));
// the battle's records (top multiplier, longest combo, sessions at once …) reach the GOALS
battle.onMetrics = (m) => progress.goalsCheck(m);
// the skills' folders of links a stopped server left behind (server/skills/links.js), the person's own skills
// still in their old place (DATA_DIR/skills/home/.claude/skills → DATA_DIR/skills), skill sessions archived long ago
sweepLinks();
migrateHome();
smith.sweep();
// phone notifications (OPTIONS → ALERTS): a BOSS waiting, a PARTY to form, a turn done or failed
const push = new Push({ dataDir: DATA_DIR, contact: envOf('PUSH_CONTACT') || undefined, allowLocal: envOf('PUSH_ALLOW_LOCAL') === '1' });
onRestore(path.join(DATA_DIR, 'push.json'), () => {
  push.save();
  return true;
});
// a prohibition's warning goes out with the BOSS switch, in its own words (extra.prohibited: the rule's text), and so
// do the review of the prohibition suggestions (extra.rules: how many) and an AI's choice card (extra.question: the
// first question, server/questions.js). gm: a message GameMaster chose to send (its tool notify_user: extra.text), each
// its own (its tag has the time)
store.notify = (kind, s, extra = {}) =>
  push.notify(kind, (lang) => {
    const words = kind === 'boss' && extra.rules != null ? 'rules' : kind === 'boss' && extra.prohibited != null ? 'prohibited' : kind === 'boss' && extra.question != null ? 'question' : kind;
    const rule = extra.builtin ? msg(lang, `push.rule.${extra.builtin}`) : extra.prohibited || '';
    return {
      title: msg(lang, `push.${words}.title`),
      body: msg(lang, `push.${words}.body`, { session: `${s.sigil || ''} ${s.title || ''}`.trim(), tool: extra.tool || '', target: extra.target || '', summary: extra.summary || '', rule, n: extra.rules == null ? '' : String(extra.rules), question: extra.question || '', text: extra.text || '' }).trim(),
      tag: kind === 'gm' ? `gm-${Date.now()}` : `${kind === 'done' || kind === 'fail' ? 'end' : kind}-${s.id}`,
      url: `/#${s.id}`,
    };
  });
orchestrator.recover().catch((err) => console.warn(`  ! orchestrator recovery: ${err.message}`));
// a Swarm cut off by a stop of this server: its background commands (only those whose process id still has the start
// time the record kept) and its worktrees go; each command stopped gets a line here and in that Swarm's turn
swarms
  .recover()
  .then((runs) => {
    for (const r of runs || []) {
      for (const b of r.background || []) {
        console.log(`  ${b.stopped ? '✓ stopped' : '· not running any more'}: Swarm ${r.id}, agent ${b.agent}'s background #${b.n} (pid ${b.pid})`);
        if (b.stopped && r.sessionId && r.turnId) store.noteTurn(r.sessionId, r.turnId, { type: 'swarm.bg', agent: b.agent, n: b.n, state: 'stopped', why: 'restart', command: b.command });
      }
    }
  })
  .catch((err) => console.warn(`  ! swarm recovery: ${err.message}`));
// the Swarm's SAVE POINTs (a folder that is not a git repository): the old ones go every 6 hours too (and at the start,
// in recover above)
setInterval(() => swarms.pruneSavePoints(), 6 * 3600 * 1000).unref();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ── request guard (server/security.js) ───────────────────────────────────
// Dynamic hosts (added/revoked at runtime by server/tailnet-door.js) share this live Set.
const hostGuard = new RequestGuard({ port: PORT, extraHosts: String(envOf('ALLOWED_HOSTS') || '').split(',') });
const allowedHosts = hostGuard.allowedHosts;
const guard = (req) => hostGuard.check(req);

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new HttpError(400, `invalid JSON: ${err.message}`);
  }
}

// An answer of GZIP_MIN bytes or more goes gzip-compressed when the request accepts it (Accept-Encoding): a long
// session's turns are megabytes of JSON, compressed about a quarter, and a phone over Tailscale waits for every byte.
// The compression runs off the main thread (zlib.gzip); smaller answers are sent as they are.
const GZIP_MIN = 32 * 1024;
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  const head = { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' };
  if (Buffer.byteLength(text, 'utf8') < GZIP_MIN || !acceptsGzip(res.req)) {
    res.writeHead(status, head);
    res.end(text);
    return;
  }
  zlib.gzip(text, { level: 4 }, (err, buf) => {
    if (res.headersSent || res.destroyed) return;
    if (err) {
      res.writeHead(status, head);
      res.end(text);
      return;
    }
    res.writeHead(status, { ...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    res.end(buf);
  });
}

// ── rules and prohibitions (the GRIMOIRE page, the warning) ──
// the folder whose rules a request reads and edits: the session's work folder. GameMaster works in every one of the
// user's folders: its GRIMOIRE → RULES picks one of them (?folder=; none: the first one), or its own folder
function rulesFolder(s, folder) {
  if (s.kind !== 'gm') return s.workspace;
  if (!folder) return userFolders(settings)[0] || s.workspace;
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const hit = [s.workspace, ...userFolders(settings)].find((d) => key(d) === key(String(folder)));
  if (!hit) throw new HttpError(400, 'not one of the user folders', 'err.rules.folder', { path: String(folder).slice(0, 200) });
  return hit;
}
// what the page shows: the files, the items with their examples checked, the built-in items, the words the AI
// reads, and what this session's harness can do for them. ws: the folder (rulesFolder). GameMaster's also lists the
// folders it can pick, each with its number of items
function rulesView(s, ws = s.workspace) {
  const root = rootOf(ws);
  const view = loadProhibitions(root);
  const rules = readRules(root);
  const model = settings.resolve(s.modelRef);
  const harness = model && model.provider === 'harness' ? { id: model.harness, label: model.providerLabel, caps: harnesses.caps(model.harness) } : { id: model && model.provider === 'mock' ? 'mock' : 'own', label: model ? model.label || '' : '', caps: { preToolHook: true, reasons: true, instructionsEachTurn: true } };
  const items = view.items.map((it) => ({ ...it, checked: it.commands.length + it.paths.length > 0, examplesOk: (it.examples || []).map((ex) => exampleMatches(it, ex, { root })), sameAs: Object.fromEntries(it.commands.map((c) => [c, sameAs(c)])) }));
  return {
    root,
    dir: path.join(root, PROHIBITIONS_DIR),
    file: { path: view.path, exists: view.exists, error: view.error, sources: view.sources },
    rules: { path: rules.path, exists: rules.exists, text: rules.text },
    items,
    // (each with this repository's state: enabled, stopGameMaster; fixed: builtin:keys and builtin:gamemaster, which
    // cannot be changed)
    builtins: builtinsOf(root).map((b) => ({ id: b.id, builtin: true, enabled: b.enabled, stopGameMaster: b.stopGameMaster, ...(b.fixed ? { fixed: true } : {}), checked: true, commands: [], paths: b.shown || b.paths, ...(b.reads ? { reads: true } : {}) })),
    aiText: prohibitionRules(promptMaterial(s.workspace), { ownLoop: harness.id === 'own' || harness.id === 'mock' }).join('\n'),
    harness,
    limits: RULE_LIMITS,
    // the suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js): new / same / later / stopped / none …
    suggest: suggestState(ws),
    declined: view.declined || [],
    ...(s.kind === 'gm' ? { folder: ws, folders: [...userFolders(settings), s.workspace].map((d) => ({ path: d, own: d === s.workspace, items: loadProhibitions(rootOf(d)).items.length, stops: loadProhibitions(rootOf(d)).items.filter((i) => i.enabled && i.stopGameMaster).length })) } : {}),
  };
}

// GET /api/orchestrator/backstage: what 'auto' picks now and why, each job's model, and the models that can be
// picked (GUILD → SETTINGS)
function backstageView(lang) {
  const config = orchestrator.store.config;
  const models = settings.models();
  const capsOf = (id) => harnesses.caps(id);
  const pickOpts = { near: nearLimit(models), held: limitHolds(models), capsOf, harnessIds: harnesses.snapshot().map((h) => h.id) };
  const auto = pickAuto(models, pickOpts);
  return {
    setting: backstageOf(config),
    auto,
    // what "auto" picks for each job (a job may use fewer steps: the BOSS line only small API models)
    autoJobs: Object.fromEntries(BACKSTAGE_JOBS.map((j) => [j, pickAuto(models, { ...pickOpts, job: j })])),
    // each job: the model it uses now (a job's own "auto" steps: the BOSS line uses only small API models)
    jobs: Object.fromEntries(BACKSTAGE_JOBS.map((j) => [j, jobView(j, store.rulesDeps)])),
    // ms: the average time of its calls so far (null: not measured yet)
    choices: models.filter((m) => canBackstage(m, capsOf)).map((m) => ({ ref: m.ref, label: m.label, providerLabel: m.providerLabel, ready: !!m.ready, reason: m.reason ? msg(lang, `reason.${m.reason}`) : '', mock: m.provider === 'mock', dest: destinationOf(settings.resolve(m.ref)), ms: speedOf(m.ref) })),
  };
}

// settings errors are user errors
const wrap = (fn) => {
  try {
    return fn();
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(400, err.message, err.key, err.vars);
  }
};

// stateless turn: the caller sends the whole history (scripts / recordings)
async function handleTurn(req, res) {
  const payload = await readJson(req);
  if (retiredModel(payload.modelRef) || retiredModel(payload.model)) throw httpError(400, 'err.modelUnknownDefault');
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  sseHead(res);
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });
  const emit = (event) => writeSSE(res, { t: Date.now(), ...event });
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': hb\n\n');
  }, 15000);
  try {
    await runTurn({ messages, emit, signal: ac.signal, replyLang: resolveReplyLang(settings.replyLang, reqLang(req)) });
  } catch (err) {
    if (!ac.signal.aborted) emit({ type: 'error', message: String((err && err.message) || err) });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
}

// A served file's ETag: a hash of its bytes, kept per path with its size and the time it was changed, and made again
// when either of them changes. The page asks again every time (Cache-Control: no-cache, as before); when its copy is
// the same (If-None-Match), the answer is 304 with no body, else 200 with the file. The same bytes keep the same tag
// after a restart, or a checkout that only touched the file
const etags = new Map(); // absolute path → { size, mtimeMs, etag }
const ETAGS_MAX = 2000;
const etagOf = (buf) => `"${crypto.createHash('sha256').update(buf).digest('base64url').slice(0, 27)}"`;
// If-None-Match: "a", W/"b" (a weak tag is compared by its value: the bytes are the same either way) or *
function sameCopy(req, etag) {
  const h = req.headers['if-none-match'];
  return !!h && String(h).split(',').some((t) => {
    const x = t.trim();
    return x === '*' || x.replace(/^W\//, '') === etag;
  });
}
// a file with its ETag: 304 when the page's copy is the same, else the file (the bytes just hashed when the tag was
// made now, else read again). HEAD gets the same head and no body (node sends none for HEAD)
function sendFile(req, res, abs, st, headers) {
  const answer = (etag, buf) => {
    if (sameCopy(req, etag)) {
      res.writeHead(304, { ...headers, ETag: etag });
      res.end();
    } else {
      res.writeHead(200, { ...headers, ETag: etag });
      if (buf) res.end(buf);
      else fs.createReadStream(abs).pipe(res);
    }
  };
  const known = etags.get(abs);
  if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) return answer(known.etag, null);
  fs.readFile(abs, (err, buf) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    const etag = etagOf(buf);
    etags.delete(abs);
    if (etags.size >= ETAGS_MAX) etags.delete(etags.keys().next().value);
    etags.set(abs, { size: st.size, mtimeMs: st.mtimeMs, etag });
    answer(etag, buf);
  });
}

// true only when `file` resolves strictly inside `root` (case-insensitive on Windows, without relaxing traversal checks)
function isInsideDir(root, file) {
  const r = path.resolve(root);
  const f = path.resolve(file);
  if (process.platform === 'win32') {
    const rl = r.toLowerCase();
    const fl = f.toLowerCase();
    return fl.startsWith(rl.endsWith(path.sep) ? rl : rl + path.sep);
  }
  return f.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: 'bad path' });
    return;
  }
  if (rel === '/') rel = '/index.html';
  if (rel === '/favicon.ico') rel = '/icons/favicon.ico'; // asked for by browsers before (or without) the page's own <link>
  const ca = rel.match(/^\/assets\/characters\/([a-z0-9-]{1,40})\/([\w.-]{1,80})$/);
  const own = ca && studio.assetFile(ca[1], ca[2]);
  if (own && !isInsideDir(WEB_ROOT, own)) {
    fs.stat(own, (err, st) => {
      if (err || !st.isFile()) return sendJson(res, 404, { error: 'not found' });
      sendFile(req, res, own, st, { 'Content-Type': MIME[path.extname(own).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    });
    return;
  }
  const abs = path.resolve(WEB_ROOT, `.${rel}`);
  if (!isInsideDir(WEB_ROOT, abs)) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    // web/fonts: every file name carries its content's hash (scripts/fetch-fonts.mjs), so a browser keeps it for a year
    const named = /^\/fonts\/.+\.[0-9a-f]{8}\.(woff2|css)$/.test(rel);
    sendFile(req, res, abs, st, {
      'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': named ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  });
}

const publicConfig = (req) => {
  const m = settings.resolve(settings.defaultModel) || { label: '—', ref: settings.defaultModel, provider: 'unknown', vision: false };
  // setup: the page opens the first-run setup by itself (web/js/setup.js; server/settings.js setupPending)
  // local: true only on genuine PC loopback requests (used to show PC-only Tailnet toggle without remote 403 noise)
  return { model: m.label, modelRef: m.ref, provider: m.provider, workspace: path.basename(DEFAULT_WORKSPACE), vision: m.vision, approvals: approvalState(), setup: settings.setupPending, local: req ? isLocalRequest(req) : false };
};

function workspaceList() {
  const counts = {};
  for (const s of store.sessions.values()) if (s.workspace) counts[s.workspace] = (counts[s.workspace] || 0) + 1;
  return {
    list: settings.workspaces.map((p) => ({ path: p, name: path.basename(p) || p, exists: fs.existsSync(p), branch: gitBranch(p), sessions: counts[p] || 0, isDefault: p === DEFAULT_WORKSPACE })),
    last: settings.lastWorkspace,
    default: DEFAULT_WORKSPACE,
  };
}

// model.reason is a code ('noKey'); say it in the requester's language. The mock is named as what it is, a model for
// testing ("MOCK (for testing)"; its ref mock/mock-agent stays, the tests and the screen scripts pick it by that)
const localModels = (models, lang) =>
  models.map((x) => {
    const y = x.reason ? { ...x, reason: msg(lang, `reason.${x.reason}`) } : x;
    return y.provider === 'mock' ? { ...y, label: msg(lang, 'model.mock'), providerLabel: msg(lang, 'model.mockGroup') } : y;
  });
// sessionsDir: where the sessions are saved (OPTIONS → DATA shows the place only, never what is in it)
const publicSettings = (req) => {
  const pub = settings.public();
  return { ...pub, crunchShStatus: shBinaryStatus(), models: localModels(pub.models || [], reqLang(req)), sessionsDir: SESSIONS_DIR };
};

async function route(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  // the config, a new version, this server, the harnesses, USAGE, the models and settings, the workspaces, the global
  // AGENTS.md and the folder browser (server/routes/app.js); NEXT: none of its paths matched
  const ar = await appRoute(req, res, url, p, m, deps);
  if (ar !== NEXT) return ar;
  // ── approvals / turns / sessions ──
  if (p.startsWith('/api/push')) return pushRoute(req, res, p, m, deps);
  if (p === '/api/approval' && m === 'POST') {
    const { id, decision, from } = await readJson(req, 64 * 1024);
    // from: 'card' = the card of another session or the BOSS QUEUE: allow / deny only, not high risk, not a warning
    if (from === 'card') {
      const no = cardRefusal(String(id), String(decision));
      if (no) return sendJson(res, no.status, { error: no.error });
    }
    // from: 'gm' = a waiting item's card in GameMaster's chat (a session it made or watches, or GameMaster's own deferred
    // approval: its only screen is that card): allow / deny, high risk and warnings included (that card holds as their
    // own screens do)
    if (from === 'gm') {
      const no = gmCardRefusal(String(id), String(decision), (scope) => gm.watching(scope) || gm.isDeferredCard(String(id)));
      if (no) return sendJson(res, no.status, { error: no.error });
    }
    // 'turn' = "allow all in this prompt": only on a GameMaster's dangerous request, on its own BOSS screen
    if (String(decision) === 'turn') {
      const no = turnRefusal(String(id));
      if (no) return sendJson(res, no.status, { error: no.error });
    }
    const ok = answerApproval(String(id), String(decision));
    // (answered on its card in GameMaster's chat or GameMaster's own BOSS card: counts as user activity & resets wakes)
    const gmSession = gm.session;
    if (ok && (from === 'gm' || (gmSession && String(id || '').startsWith(`${gmSession.id}:`)))) gm.userActed('card');
    return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'no pending approval with that id' });
  }
  if (p === '/api/turn' && m === 'POST') return handleTurn(req, res);
  // the event feed, the diagnostics, the shared battle, Cr and the SHOP, the casino (server/routes/app.js); NEXT: none
  // of its paths matched
  const pr = await pageRoute(req, res, url, p, m, deps);
  if (pr !== NEXT) return pr;
  if (p === '/api/sessions' && m === 'GET') {
    await store.savedAll(); // (turn ends on their way to disk: answered once they are there)
    return sendJson(res, 200, { sessions: store.list(), groups: store.groups.list() });
  }
  if (p === '/api/sessions' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const s = wrap(() => store.create({ title: body.title, workspace: body.workspace, modelRef: body.modelRef, effort: body.effort, permission: body.permission, orch: body.orch, group: body.group, groupName: body.groupName }));
    return sendJson(res, 201, store.meta(s));
  }
  if (p === '/api/groups' || p.startsWith('/api/groups/')) {
    const gr2 = await groupRoute(req, res, url, p, m, deps);
    if (gr2 !== NEXT) return gr2;
  }
  if (p === '/api/bookmarks' || p.startsWith('/api/bookmarks/')) {
    const bmr = await bookmarksRoute(req, res, url, p, m, deps);
    if (bmr !== NEXT) return bmr;
  }
  if (p.startsWith('/api/orchestrator/')) return orchRoute(req, res, url, p, m, deps);
  // ── a session's RAID: snapshot, party gate, task cancel, live worker transcripts ──
  const om = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/orch(?:\/(party|tasks\/(t\d{1,3})\/cancel|dispatches\/([a-z]\d{1,4})\/stream))?$/);
  if (om) {
    const [, id, sub, taskId, did] = om;
    if (!sub && m === 'GET') {
      store.get(id);
      return sendJson(res, 200, { run: orchestrator.snapshot(id), gate: store.gate(id) });
    }
    if (sub === 'party' && m === 'POST') return sendJson(res, 200, store.answerGate(id, await readJson(req, 512 * 1024)));
    if (taskId && m === 'POST') {
      store.get(id);
      return sendJson(res, 200, { ok: true, cancelled: orchestrator.cancelTask(id, taskId) });
    }
    if (did && m === 'GET') {
      store.get(id);
      return orchestrator.streamDispatch(id, did, Number(url.searchParams.get('from')) || 0, res, url.searchParams.get('run'));
    }
  }
  // ── a RAID worker's scratch folder, for the WORKER LOG (server/scratch-files.js) ──
  //   GET /api/sessions/:id/orch/scratch?run=&dispatch=             → { files, more } (newest first)
  //   GET /api/sessions/:id/orch/scratch/file?run=&dispatch=&path=  → a picture or a video (Range: a part of it), or
  //                                                                   { path, size, text, cut } / { binary }
  const scm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/orch\/scratch(\/file)?$/);
  if (scm && m === 'GET') {
    const s = store.get(scm[1]);
    const dir = orchestrator.scratchOf(s.id, url.searchParams.get('run'), url.searchParams.get('dispatch'));
    if (!dir) return sendJson(res, 404, { error: 'this worker has no scratch folder' });
    if (!scm[2]) return sendJson(res, 200, listFiles(dir));
    const want = url.searchParams.get('path');
    if (MEDIA_TYPES[path.extname(String(want || '')).toLowerCase()]) {
      const hit = resolveMedia(want, { base: dir, roots: [dir] });
      if (hit.status) return sendJson(res, hit.status, { error: hit.error });
      return sendMedia(req, res, hit);
    }
    const r = readTextFile(dir, want);
    return sendJson(res, r.status || 200, r.status ? { error: r.error } : r);
  }
  // ── a session's Swarm (server/swarm/host.js): what runs now, an agent's transcript (the AGENT LOG), its scratch folder
  //   GET /api/sessions/:id/swarm                                 → { swarm } (the running one, or null)
  //   GET /api/sessions/:id/swarm/agents/:A/stream?run=&from=N    → the agent's events (SSE: replay, stream.live, live)
  //   GET /api/sessions/:id/swarm/agents/:A?run=                  → { agent, label, model, state, events }
  //   GET /api/sessions/:id/swarm/scratch?run=&agent=             → { files, more }
  //   GET /api/sessions/:id/swarm/scratch/file?run=&agent=&path=  → a picture or a video, or { path, size, text, cut } /
  //                                                                 { binary }
  //   POST /api/sessions/:id/savepoint/gate {gateId, action: start|cancel, exclude} → the SAVE POINT check's answer
  //                                         (a Swarm's or a RAID's)
  const swg = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/savepoint\/gate$/);
  if (swg && m === 'POST') return sendJson(res, 200, swarms.gate(store.get(swg[1]), await readJson(req)));
  const swr = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/swarm\/resume$/);
  if (swr && m === 'GET') {
    const recovery = await swarms.recoveryOf(store.get(swr[1]), url.searchParams.get('turn'));
    if (recovery?.reason) recovery.message = msg(reqLang(req), `err.swarm.resume.${recovery.reason}`);
    return sendJson(res, 200, { recovery });
  }
  if (swr && m === 'POST') {
    const body = await readJson(req);
    return sendJson(res, 202, await swarms.continueTurn(store, store.get(swr[1]), body?.turn, reqLang(req)));
  }
  const swm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/swarm(?:\/agents\/([A-Z]{1,2})(\/stream)?|\/scratch(\/file)?)?$/);
  if (swm && m === 'GET') {
    const [, id, agentId, stream, file] = swm;
    const s = store.get(id);
    const runId = url.searchParams.get('run') || '';
    if (!agentId && !p.includes('/scratch')) {
      const sw = swarms.swarmOf(s.id);
      return sendJson(res, 200, { swarm: sw ? sw.snapshot() : null });
    }
    if (agentId && stream) return swarms.streamAgent(s.id, runId, agentId, Number(url.searchParams.get('from')) || 0, res);
    if (agentId) {
      const log = swarms.agentLog(s.id, runId, agentId);
      return log ? sendJson(res, 200, log) : sendJson(res, 404, { error: 'no such agent log' });
    }
    const dir = swarms.scratchOf(s.id, runId, url.searchParams.get('agent'));
    if (!dir) return sendJson(res, 404, { error: 'this agent has no scratch folder' });
    if (!file) return sendJson(res, 200, listFiles(dir));
    const want = url.searchParams.get('path');
    if (MEDIA_TYPES[path.extname(String(want || '')).toLowerCase()]) {
      const hit = resolveMedia(want, { base: dir, roots: [dir] });
      if (hit.status) return sendJson(res, hit.status, { error: hit.error });
      return sendMedia(req, res, hit);
    }
    const r = readTextFile(dir, want);
    return sendJson(res, r.status || 200, r.status ? { error: r.error } : r);
  }
  // ── characters: the studio (GUILD → CHARACTERS) ──
  if (p.startsWith('/api/characters')) return characterRoute(req, res, url, p, m, deps);
  if (p === '/api/equipments' || p.startsWith('/api/equipments/')) return equipRoute(req, res, url, p, m, deps);
  // on-demand Tailnet door (server/routes/tailnet.js, server/tailnet-door.js): loopback PC only
  if (p === '/api/tailnet') {
    const tr = await tailnetRoute(req, res, p, m, deps);
    if (tr !== NEXT) return tr;
  }
  // optional extensions (server/routes/extensions.js, server/extensions.js): loopback PC only
  if (p === '/api/extensions' || p.startsWith('/api/extensions/')) {
    const exr = await extensionsRoute(req, res, url, p, m, deps);
    if (exr !== NEXT) return exr;
  }
  // crunch-mouse Streamable HTTP MCP endpoint (server/computer-use-mcp.js): local PC + per-turn Bearer token
  if (p === '/api/computer-use/mcp') return computerUseHost.route(req, res);
  // crunch-mouse computer-use status & emergency stop (server/routes/computer-use.js): loopback PC only
  if (p.startsWith('/api/computer-use/')) {
    const cur = await computerUseRoute(req, res, url, p, m, deps);
    if (cur !== NEXT) return cur;
  }
  // the skills (GUILD → SKILLS, server/skills/api.js)
  if (p === '/api/skills' || p.startsWith('/api/skills/')) return skillsRoute(req, res, url, p, m, { store, harnesses, scout, smith, readJson, sendJson });
  if (p === '/api/kernel' && m === 'GET') return sendJson(res, 200, await kernelInfo());
  // a Swarm agent's MCP calls (Claude Code, Codex): its own token says which Swarm and agent (server/swarm/mcp.js)
  if (p === '/api/swarm/mcp') return mcpRoute(req, res, swarms.tokens);
  // crunch-sh Streamable HTTP MCP endpoint (server/sh/mcp.js): per-session 32-byte Bearer token
  if (p === '/api/sh/mcp') return shHost.route(req, res);
  // GameMaster (server/routes/gm.js); NEXT: none of its paths matched
  const gr = await gmRoute(req, res, url, p, m, deps);
  if (gr !== NEXT) return gr;
  // the SAVE POINTs of Swarms and RAIDs (server/routes/savepoints.js); NEXT: none of its paths matched
  const spr = await savepointRoute(req, res, url, p, m, deps);
  if (spr !== NEXT) return spr;
  // turn-boundary rewind (server/routes/rewind.js); NEXT: none of its paths matched
  const rwr = await rewindRoute(req, res, url, p, m, deps);
  if (rwr !== NEXT) return rwr;
  // ephemeral side question (/btw, server/routes/btw.js); NEXT: none of its paths matched
  const btwr = await btwRoute(req, res, url, p, m, deps);
  if (btwr !== NEXT) return btwr;
  // persistent pipeline workflow runs (server/routes/workflow.js); NEXT: none of its paths matched
  const wfr = await workflowRoute(req, res, url, p, m, deps);
  if (wfr !== NEXT) return wfr;
  // the storage: sizes, free space, "clean now" (server/routes/storage.js); NEXT: none of its paths matched
  const stor = await storageRoute(req, res, url, p, m, deps);
  if (stor !== NEXT) return stor;
  // Masked Trajectory Logging (server/routes/trajectory.js); NEXT: none of its paths matched
  const trajr = await trajectoryRoute(req, res, url, p, m, deps);
  if (trajr !== NEXT) return trajr;
  if (p === '/api/swarm/runs' || p.startsWith('/api/swarm/runs/')) return swarmRoute(req, res, p, m, url, deps);
  // a session's pictures, rules and prohibitions, queue and steer, choice card, waiting item, and the session itself
  // (server/routes/sessions.js); NEXT: none of its paths matched
  const sr = await sessionRoute(req, res, url, p, m, deps);
  if (sr !== NEXT) return sr;
  if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown endpoint' });
  if (m === 'GET' || m === 'HEAD') return serveStatic(req, res, p);
  return sendJson(res, 405, { error: 'method not allowed' });
}

// over Tailscale, only the account that owns this machine gets in (server/tailnet.js)
const tailnet = new TailnetGate({ users: envOf('TAILNET_USERS') || '' });
// from anywhere else than this PC and Tailscale (a LAN): the sign-in token, kept as a cookie (server/signin.js)
const signin = new SignIn({ dataDir: DATA_DIR });
// the sign-in page's language: the app's own header, else the browser's first language (ja, otherwise en)
const pageLang = (req) => (req.headers['x-crunch-lang'] ? reqLang(req) : /^\s*ja\b/i.test(String(req.headers['accept-language'] || '')) ? 'ja' : 'en');
const SIGNIN_PATHS = (p) => p === '/signin' || p === '/api/signout' || p === '/api/signin' || p.startsWith('/api/signin/');
// the page pass (server/pass.js): every change through the API comes from Crunch Code's own page, never from another
// program on this PC (a command an AI runs answering its own BOSS)
const pagePass = new PagePass({ dataDir: DATA_DIR });
// Restoring interrupted workflows saves their logs and calls collectKnownSecrets.
workflows.restore();

const handleRequest = async (req, res) => {
  const blocked = guard(req) || (await tailnet.check(req).catch(() => [503, 'could not check the Tailscale user']));
  if (blocked) {
    const page = (req.method === 'GET' || req.method === 'HEAD') && !String(req.url).startsWith('/api/');
    if (page && blocked[0] === 403) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Crunch Code</title><body style="background:#08090a;color:#e8e8e8;font:15px/1.7 system-ui;padding:24px"><h1 style="font-size:18px">◆ Crunch Code</h1><p>${blocked[1]}.</p><p>この Crunch Code は、別の Tailscale アカウントの持ち物です。</p></body>`);
    } else sendJson(res, blocked[0], { error: blocked[1] });
    req.resume();
    return;
  }
  const url = parseRequestUrl(req, res, sendJson);
  if (!url) return;
  // the LAN sign-in: before it, a LAN request gets only the sign-in page and POST /api/signin
  const where = whereFrom(req);
  const sctx = { sendJson, readJson, port: PORT, allowedHosts, host: HOST, lang: pageLang(req) };
  const lanOut = where === 'lan' && !signin.signedIn(req);
  if (lanOut && !(url.pathname === '/signin' || (url.pathname === '/api/signin' && req.method === 'POST'))) {
    signin.refuse(req, res, url, sctx);
    req.resume();
    return;
  }
  // the page pass: given to the page's own fetch; without it, no change is taken
  if (url.pathname === '/api/pass' && req.method === 'POST') {
    const r = pagePass.issue(req);
    if (r.cookie) res.setHeader('Set-Cookie', r.cookie);
    sendJson(res, r.status, r.body);
    req.resume();
    return;
  }
  if (needsPass(req.method, url.pathname) && !pagePass.valid(req)) {
    sendJson(res, 403, { error: msg(sctx.lang, 'pass.needed'), pass: 'needed' });
    req.resume();
    return;
  }
  const answer = SIGNIN_PATHS(url.pathname) ? signin.handle(req, res, url, where, sctx) : route(req, res, url);
  return answer.catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    // keyed errors are written in the requester's language (X-Crunch-Lang)
    if (!res.headersSent) sendJson(res, status, { error: err.key ? msg(reqLang(req), err.key, err.vars || {}) : err.message || String(err) });
    else if (!res.writableEnded) res.end();
  });
};
const requestHandler = safeRequestHandler(handleRequest, (_err, req, res) => {
  if (!res.headersSent) sendJson(res, 500, { error: 'internal server error' });
  else if (!res.writableEnded) res.end();
  req.resume();
});
const server = http.createServer(requestHandler);
// Bind Search to the actual listener before any page request or unattended GM turn.
server.on('listening', () => configureSearch(store, server.address()));
// on-demand Tailnet door (server/tailnet-door.js): opens HTTPS `tailscale serve` or a secondary Tailnet-IP listener
const tailnetStub = process.env.CRUNCH_TEST_HOOKS === '1' && process.env.CRUNCH_TEST_TAILNET_STUB ? createStubTailscaleRunner(process.env.CRUNCH_TEST_TAILNET_STUB, PORT) : null;
const tailnetDoor = new TailnetDoor({
  port: PORT,
  host: HOST,
  requestHandler,
  hostGuard,
  ...(tailnetStub ? { run: tailnetStub.run, runSync: tailnetStub.runSync } : noTailscale ? { disabled: true } : {}),
  onChange: (view) => store.tell({ type: 'tailnet', open: !!(view && view.open) }),
});

// this server's own restart (OPTIONS → DATA, GameMaster's server_restart; server/restart.js)
const restarter = new Restarter({
  server,
  port: PORT,
  host: HOST,
  store,
  saveAll: () => {
    battle.write();
    progress.write();
    equipments.pool.stopAll(); // the MCP servers end with this process (the new one starts its own)
    workflows.stopAll();
    shHost.stop();
    computerUseHost.stop();
    tailnetDoor.close({ keepServe: true }); // keep tailscale serve intact across self-restart
  },
  tell: (ev) => store.tell(ev),
  releaseLock: releaseDataLock,
  acquireLock: () => tryAcquireDataLock().ok,
});
// a new version of Crunch Code: latest.json, read by this server once a day (server/update.js)
const updates = new UpdateCheck({ file: path.join(DATA_DIR, 'update.json'), version: PKG_VERSION, root: ROOT, tell: (ev) => store.tell(ev) });

// what the route files (server/routes/, Issue #8) take from here, made once; each route takes the names it uses
// (made here, after restarter and updates, and before server.listen: route() runs only after that)
const deps = { store, bookmarks, settings, harnesses, orchestrator, shHost, workflows, studio, equipments, push, gm, swarms, battle, progress, casino, restarter, updates, storage, trajectory, tailnetDoor, computerUse, extensions, MIME, readJson, sendJson, wrap, backstageView, rulesFolder, rulesView, publicConfig, publicSettings, workspaceList, localModels, diagnostics };

server.on('error', (err) => {
  // a restart: the old server may hold the port a moment longer (this is the new one), or this one takes its port
  // back after the new one failed
  if (err.code === 'EADDRINUSE' && (listenAgain(server, PORT, HOST) || restarter.retryListen())) return;
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  ✗ port ${PORT} is already in use — is Crunch Code already running? Try PORT=${PORT + 1} npm start\n`);
    process.exit(1);
  }
  throw err;
});

// save running sessions on Ctrl+C / SIGTERM / desktop supervisor quit so they come back (as interrupted) next time
let shuttingDown = false;
function shutdown(reason = 'signal') {
  if (shuttingDown) return;
  shuttingDown = true;
  supervisorSend({ type: 'quitting', reason, pid: process.pid });
  try {
    store.flushAll();
    battle.write();
    progress.write();
    equipments.pool.stopAll(); // the MCP servers end with us
    shHost.stop();
    computerUseHost.stop();
    tailnetDoor.closeNow(); // closes secondary Tailnet-IP listener and removes our tailscale serve entry
  } finally {
    releaseDataLock();
  }
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => shutdown(sig));
}
if (DESKTOP_SUPERVISED) {
  if (!fromRestart && process.stdin && !process.stdin.isTTY) {
    let inBuf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      inBuf += chunk;
      let nl;
      while ((nl = inBuf.indexOf('\n')) >= 0) {
        const line = inBuf.slice(0, nl).trim();
        inBuf = inBuf.slice(nl + 1);
        if (!line) continue;
        if (line === 'quit') {
          shutdown('stdin-quit');
          return;
        }
        try {
          const cmd = JSON.parse(line);
          if (cmd && cmd.type === 'quit') {
            shutdown('stdin-quit');
            return;
          }
          if (cmd && cmd.type === 'ping') supervisorSend({ type: 'pong', pid: process.pid, bootId: BOOT_ID });
        } catch {
          /* ignore non-JSON supervisor lines */
        }
      }
    });
    process.stdin.on('end', () => shutdown('stdin-eof'));
    process.stdin.resume();
  }
  // Always poll DATA_DIR/run/quit-<pid> under desktop supervision so both self-restarted servers
  // and NSIS preinstall/uninstall hooks (`crunch-desktop --stop-running`) can request graceful exit.
  const quitSignalFile = path.join(DATA_DIR, 'run', `quit-${process.pid}`);
  const quitPoll = setInterval(() => {
    if (!fs.existsSync(quitSignalFile)) return;
    try {
      fs.rmSync(quitSignalFile, { force: true });
    } catch {
      /* best effort */
    }
    clearInterval(quitPoll);
    shutdown('supervisor-signal');
  }, 250);
  if (quitPoll.unref) quitPoll.unref();
}

server.listen(PORT, HOST, () => {
  // USAGE: the server reads every agent every 30 minutes by itself, so the 7-day graph goes on while no page is
  // open (off: OPTIONS → DATA or CRUNCH_USAGE_AUTO=off; then only an open page records, as before). Tests can
  // move the first round earlier (CRUNCH_TEST_HOOKS=1 + CRUNCH_TEST_USAGE_FIRST in ms).
  const testFirst = process.env.CRUNCH_TEST_HOOKS === '1' ? Number(process.env.CRUNCH_TEST_USAGE_FIRST) || 0 : 0;
  startAutoRecord({ settings, harnesses }, { isOn: () => settings.usageAuto, ...(testFirst > 0 ? { first: testFirst } : {}) });
  // a new version: latest.json a minute from now, then every 24 hours (server/update.js; OPTIONS → DATA to stop)
  updates.start();
  // the storage: the scratch of unused sessions 10 minutes from now and every hour, the free space every 5 minutes
  storage.start();
  // the kernel: when there is none yet, fetch the prebuilt one pinned in kernel/release.json (hash-checked)
  const kernel = kernelSelection();
  if (kernel.staleLocal) {
    const local = kernel.staleLocal.version ? `v${kernel.staleLocal.version}` : 'unknown version';
    const next = kernel.path ? 'using the downloaded kernel' : 'checking the pinned download if enabled';
    console.log(`  ▶ kernel: ignoring local build (${local}, expected v${kernel.expectedVersion || '?'}), ${next}. Rebuild with npm run kernel.`);
  }
  if (!kernel.path && process.env.CRUNCH_KERNEL_FETCH !== 'off' && readRelease()) {
    fetchKernel({ log: (msg) => console.log(`  ▶ ${msg}`) })
      .then((r) => r.path || console.log(`  ▶ kernel: ${r.why}`))
      .catch(() => {});
  }
  const url = `http://${HOST}:${PORT}`;
  const m = settings.resolve(settings.defaultModel);
  const usable = settings.models().filter((x) => x.ready).length;
  console.log('');
  console.log('  ◆ CRUNCH CODE — code · combo · crunch');
  if (CONFIG_NOTE) console.log(`  ⚠ settings : ${CONFIG_NOTE}`);
  console.log(`  ▶ ${url}`);
  // opened past this PC: another computer or phone on the LAN signs in with the token (never printed here)
  for (const w of lanStartupWarnings({ host: HOST, port: PORT, allowedHostsEnv: envOf('ALLOWED_HOSTS') || '', invalidHosts: hostGuard.invalidHosts, env: process.env })) {
    console.warn(`  ⚠ ${w}`);
  }
  if (!isLoopbackBindHost(HOST)) {
    console.log('  ▶ LAN      : another computer or phone signs in with the token in OPTIONS → DATA → LAN sign-in (open it on this PC)');
    console.log(`  ▶ headless : no browser on this machine? Use "ssh -L ${PORT}:127.0.0.1:${PORT} <this-host>" to open locally, or check ${path.join(DATA_DIR, 'signin.json')}`);
  }
  if (m) console.log(`  ▶ model    : ${m.label} (${m.ref}) · ${usable} model(s) ready${m.provider === 'mock' ? ' — add a key in OPTIONS → MODELS' : ''}`);
  else console.log('  ▶ model    : choose a default model in OPTIONS');
  console.log(`  ▶ workspace: ${DEFAULT_WORKSPACE} (default for new sessions)`);
  console.log(`  ▶ sessions : ${store.sessions.size} saved · ${SESSIONS_DIR}`);
  console.log(`  ▶ AGENTS.md: ${GLOBAL_INSTRUCTIONS}${fs.existsSync(GLOBAL_INSTRUCTIONS) ? '' : ' (none yet — OPTIONS → AGENTS.md)'} + each workspace's AGENTS.md / CLAUDE.md`);
  console.log(`  ▶ USAGE    : ${settings.usageAuto ? 'the server reads it every 30 min (OPTIONS → DATA to stop)' : 'recorded only while a page is open'}${settings.env.locks.usageAuto ? ` (${settings.env.locks.usageAuto})` : ''}`);
  console.log(`  ▶ version  : ${PKG_VERSION || '?'} · ${updates.allowed ? `new versions: ${updates.url} once a day (OPTIONS → DATA to stop)` : 'new versions are not checked'}${updates.locked ? ` (${updates.locked})` : ''}`);
  console.log('');
  supervisorSend({ type: 'ready', host: HOST, port: PORT, pid: process.pid, bootId: BOOT_ID, url });
  if (process.argv.includes('--open') && !DESKTOP_SUPERVISED) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
});
