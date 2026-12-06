import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { exec, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMockTurn } from './mock.js';
import { runAgentTurn } from './agent.js';
import { answerApproval, approvalState, cardRefusal, gmCardRefusal, turnRefusal, recheckProhibited, warningOfPending } from './approvals.js';
import { rootOf, loadProhibitions, readRules, writeRules, addItem, updateItem, removeItem, saveFileText, promptMaterial, LIMITS as RULE_LIMITS, DIR as PROHIBITIONS_DIR, setBuiltinState, builtinsOf, builtinPatch, rootKey } from './prohibitions.js';
import { exampleMatches, sameAs, matchOperation } from './prohibit-match.js';
import { suggestNow, stopScan, reviewOf, answerReview, suggestState, jobNow } from './rules-suggest.js';
import { pickAuto, backstageOf, canBackstage, destinationOf, jobView, speedOf, JOBS as BACKSTAGE_JOBS } from './backstage.js';
import { BossLines } from './boss-line.js';
import { SessionStore, HttpError, httpError, sseHead, writeSSE, acceptsGzip } from './sessions.js';
import { msg, reqLang } from './i18n.js';
import { resolveReplyLang } from './languages.js';
import { HarnessRegistry, HARNESS_IDS } from './harness/index.js';
import { setBgLimit } from './harness/claude.js';
import { usageList, usageItem, usageHistory, noteLimit, startAutoRecord, nearLimit, limitHolds } from './usage.js';
import { Settings, DATA_DIR, CONFIG_NOTE, DEFAULT_WORKSPACE, PRESETS, listDirs, gitBranch } from './settings.js';
import { envOf } from './env.js';
import { replyRules, scratchRules, editRules, prohibitionRules, GLOBAL_INSTRUCTIONS, INSTRUCTION_BUDGET } from './prompt.js';
import { Orchestrator } from './orchestrator/index.js';
import { runMockWorker } from './orchestrator/mockplay.js';
import { WORKTREES_DIR } from './orchestrator/worktree.js';
import { resolveImage, sendImage, codexImageDir, harnessPictureDirs, IMAGE_TYPES } from './media.js';
import { scratchDirOf, OFF_LIMITS } from './tools.js';
import { listFiles, readTextFile } from './scratch-files.js';
import { TOOL_IMAGE_DIR } from './tool-images.js';
import { IMAGE_DIR as GROK_IMAGE_DIR } from './harness/grok.js';
import { CharacterStudio } from './characters/studio.js';
import { MAX_SHARE_BYTES } from './characters/share.js';
import { Push } from './push.js';
import { TailnetGate } from './tailnet.js';
import { SignIn, whereFrom } from './signin.js';
import { PagePass, needsPass } from './pass.js';
import { RUN_ID } from './orchestrator/runlog.js';
import { Equipments, EQUIP_IMAGE_DIR } from './equipments/index.js';
import { findEquipment } from './equipments/forge.js';
import { designEquipment, testEquipment, installEquipment, shareForged, unpackForged, writeForged } from './equipments/smith.js';
import { skillsRoute } from './skills/api.js';
import { SkillScout } from './skills/suggest.js';
import { SkillSmith } from './skills/smith.js';
import { Battle } from './battle.js';
import { Progress, ProgressError } from './progress.js';
import { Casino, CasinoError } from './casino.js';
import { sweepLinks } from './skills/links.js';
import { migrateHome } from './skills/index.js';
import { kernelSelection, readRelease, fetchKernel, Kernel } from './kernel/index.js';
import { readKernelStats } from './kernel/stats.js';
import { startSwarm, getRun as getDemoRun } from './swarm/index.js';
import { SwarmHost } from './swarm/host.js';
import { mcpRoute } from './swarm/mcp.js';
import { GmHost } from './gm/host.js';
import { userFolders } from './gm/tools.js';
import { takeOver, listenAgain, Restarter } from './restart.js';
import { UpdateCheck } from './update.js';
import { recordError, recentErrors, cleanText, diagnosticsText } from './diagnostics.js';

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

// the Swarm's scripted demo (GUILD → KERNEL: mock agents, every move through the enforced kernel gate;
// server/swarm/index.js). The real Swarm runs as a session turn (⚔ PARTY → 🐝, server/swarm/host.js)
//   POST /api/swarm/runs {lang?, speed?} → {id}; 503 without a kernel
//   GET  /api/swarm/runs/:id/stream?from=N   its events (SSE)
//   GET  /api/swarm/runs/:id                 how it ended
async function swarmRoute(req, res, p, m, url) {
  if (p === '/api/swarm/runs' && m === 'POST') {
    const body = (await readJson(req).catch(() => null)) || {};
    const r = await startSwarm({ lang: body.lang, speed: body.speed });
    if (r.error) throw new HttpError(503, 'swarm: kernel', 'err.swarm.kernel');
    return sendJson(res, 201, r);
  }
  const mm = p.match(/^\/api\/swarm\/runs\/(s[0-9a-f]{6})(\/stream)?$/);
  const run = mm && getDemoRun(mm[1]);
  if (!run) return sendJson(res, 404, { error: 'not found' });
  if (mm[2] && m === 'GET') {
    sseHead(res);
    const off = run.subscribe((ev) => {
      writeSSE(res, ev);
      if (ev.type === 'swarm.end') res.end();
    }, Number(url.searchParams.get('from') || 0));
    req.on('close', off);
    return;
  }
  if (m === 'GET') {
    const s = run.summary;
    return sendJson(res, 200, { id: run.id, done: run.done, events: run.events.length, summary: s ? { ...s, log: undefined } : null, log: s ? s.log : null });
  }
  return sendJson(res, 405, { error: 'method' });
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
const PORT = Number(process.env.PORT || 3939);
const HOST = process.env.HOST || '127.0.0.1';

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
async function diagnostics() {
  const providers = settings.providers();
  const hostOf = (u) => {
    try {
      return new URL(u).host;
    } catch {
      return '';
    }
  };
  // every value we know that must not show: the providers' keys, the equipments' values, secret-named variables
  const secrets = [
    ...providers.map((p) => p.apiKey),
    ...equipments.list().flatMap((e) => Object.values(equipments.envOf(e.id) || {})),
    ...Object.entries(process.env).filter(([k]) => SECRET_ENV.test(k)).map(([, v]) => v),
  ].filter(Boolean);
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

// a restart (server/restart.js): this process was started by the server it replaces. Every module above has loaded
// (a file that cannot load ends it before this line, and the old server goes on); now the old one saves and frees the
// port, and only then is anything read from the data folder
await takeOver();

const settings = new Settings();
// the built-in prohibitions each repository's user changed: kept in config.json (server/prohibitions.js builtinsOf)
setBuiltinState((key) => settings.builtinRules(key));
// Claude Code / Codex: their status and model lists load in the background
const harnesses = new HarnessRegistry();
// how long Claude Code's background work may go on after its answer (OPTIONS → MODELS; none by default): read when
// each turn starts, so a change needs no restart
setBgLimit(() => settings.bgLimitMin * 60000);
settings.harness = harnesses;
harnesses.refreshAll().catch(() => {});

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
function runTurn({ messages, emit, signal, approve, workspace = DEFAULT_WORKSPACE, model, effort, replyLang, harnessSession, onHarnessSession, permission = 'ask', maxSteps = null, system = '', worker = null, equipKit = null, guardWrite = null, extraTools = null, scratch = null, notice = '', carryHistory = null, inbox = null, swarmTools = null, env = null, ask = null, skillCall = null, folders = null }) {
  const m = model || settings.resolve(settings.defaultModel);
  if (m.provider === 'harness') {
    // the harness runs its own loop and tools in the folder; we add the scratch folder, the repository's rules
    // and prohibitions (.crunch-code/) and our reply rules to its prompt
    const appended = [...(system ? [system, ''] : []), ...(scratch ? [...scratchRules(scratch), ''] : []), ...editRules(), '', ...prohibitionRules(promptMaterial(workspace)), '', ...replyRules(replyLang)];
    // a limit notice of the harness: a used-up window holds its models until it resets (server/usage.js)
    const emitH = (ev) => {
      if (ev && ev.type === 'limit') noteLimit(ev);
      emit(ev);
    };
    return harnesses.runTurn(m.harness, { messages, emit: emitH, signal, approve, workspace, model: m.model, effort, appendSystemPrompt: appended.join('\n'), resume: harnessSession, onSession: onHarnessSession, permission, maxTurns: maxSteps, equipKit, scratch, notice, carryHistory, inbox, ...(env ? { env } : {}), ...(ask ? { ask } : {}), ...(skillCall ? { skillCall } : {}), ...(folders && folders.length ? { addDirs: folders } : {}) });
  }
  if (m.provider === 'mock') return worker ? runMockWorker({ messages, emit, signal, approve, workspace, worker, replyLang, guardWrite }) : runMockTurn({ messages, emit, signal, approve, replyLang, equipKit, workspace, inbox, ask, extraTools });
  const config = { apiKey: m.apiKey, baseURL: m.baseURL, model: m.model, vision: m.vision, workspace, maxSteps: maxSteps || settings.maxSteps, effort, replyLang, permission, equipKit, guardWrite, extraTools, scratch, ...(folders && folders.length ? { folders } : {}), ...(swarmTools || {}), ...(ask ? { ask } : {}) };
  return runAgentTurn({ config, messages, emit, signal, approve, inbox });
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
// orchestrator mode: a RAID is a session turn whose workers are child dispatches of runTurn
const orchestrator = new Orchestrator({ settings, harnesses, runner: runTurn });
store.orchestrator = orchestrator;
// the Swarm (⚔ PARTY → 🐝): one session turn whose agents organise themselves on a board (server/swarm/host.js)
// (its Claude Code / Codex agents reach the board over MCP at mcpUrl: server/swarm/mcp.js)
const swarms = new SwarmHost({ settings, harnesses, runner: runTurn, config: () => orchestrator.store.config, mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/swarm/mcp` });
store.swarm = swarms;
// GameMaster (server/gm/): one session that runs the others; its Claude Code / Codex / Grok turns reach its tools over
// MCP at mcpUrl. secrets(): what it never passes on from another session (the providers' keys, the equipment's values)
const gm = new GmHost({
  store,
  settings,
  mcpUrl: `http://${HOST === '::1' ? '[::1]' : '127.0.0.1'}:${PORT}/api/gm/mcp`,
  usage: () => usageList({ settings, harnesses }).items.map((x) => ({ label: x.label, kind: x.kind, bars: x.value && Array.isArray(x.value.bars) ? x.value.bars.map((b) => ({ label: b.label, usedPercent: b.usedPercent, resetsAt: b.resetsAt || null, scope: b.scope || '' })) : null, read: !!x.value })),
  // (called while a GameMaster turn runs, long after `equipments` below is made)
  secrets: () => [...settings.providers().map((p) => p.apiKey), ...equipments.list().flatMap((e) => Object.values(equipments.envOf(e.id) || {}))].filter(Boolean),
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
// the shared battle of every session: one multiplier, combo, POWER and colour stage for the PC and the phone alike
// (server/battle.js; its arithmetic is web/js/battle-core.js). Saved in DATA_DIR/battle.json
const battle = new Battle({ file: path.join(DATA_DIR, 'battle.json'), tell: (ev) => store.tell(ev), runs: () => store.battleRuns() });
store.battle = battle;
// Cr, levels, the SHOP, STREAK, STATS and the TOOL DEX: one record for every page (server/progress.js; its
// arithmetic is web/js/progress-core.js). Saved in DATA_DIR/progress.json
const progress = new Progress({ file: path.join(DATA_DIR, 'progress.json'), tell: (ev) => store.tell(ev), findTurn: (id) => store.findTurn(id), saveSession: (s) => store.save(s, true) });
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
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ── request guard ─────────────────────────────────────────────────────────
// The agent can write files and run commands, so the API must only answer this app's own page:
//  - Host must be the local address (blocks DNS-rebinding pages from reading the API)
//  - writes must come from our own origin with a JSON body (blocks cross-site form / no-cors POSTs)
const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, ...String(envOf('ALLOWED_HOSTS') || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
function guard(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!allowedHosts.has(host)) return [421, `unexpected Host "${host}" (set CRUNCH_ALLOWED_HOSTS to allow it)`];
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    let oh = '';
    try {
      oh = new URL(origin).host.toLowerCase();
    } catch {
      oh = '';
    }
    if (!allowedHosts.has(oh)) return [403, 'cross-origin request refused'];
  } else if (origin === 'null') return [403, 'opaque-origin request refused'];
  // only POST can be sent cross-site without a CORS preflight (forms, no-cors fetch), and never as JSON
  if (req.method === 'POST' && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return [415, 'send JSON (Content-Type: application/json)'];
  return null;
}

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

// An answer of GZIP_MIN characters or more goes gzip-compressed when the request accepts it (Accept-Encoding): a long
// session's turns are megabytes of JSON, compressed about a quarter, and a phone over Tailscale waits for every byte.
// The compression runs off the main thread (zlib.gzip); smaller answers are sent as they are.
const GZIP_MIN = 32 * 1024;
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  const head = { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' };
  if (text.length < GZIP_MIN || !acceptsGzip(res.req)) {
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
// errors from server/prohibitions.js carry their status and key
const rulesCall = (fn) => {
  try {
    return fn();
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(err.status || 400, err.message, err.key || null, err.vars || null);
  }
};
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
// an item being written (the editor): does it match the waiting operation (approvalId), its examples, and what
// else its command shapes match → { matches, hit, examples: [bool], sameAs: { shape: [...] } }
function testProhibition(s, body, ws = s.workspace) {
  const root = rootOf(ws);
  const raw = body && body.item && typeof body.item === 'object' ? body.item : {};
  const item = { id: 'draft', text: String(raw.text || ''), commands: (Array.isArray(raw.commands) ? raw.commands : []).map(String).filter((x) => x.trim()).slice(0, RULE_LIMITS.shapes), paths: (Array.isArray(raw.paths) ? raw.paths : []).map(String).filter((x) => x.trim()).slice(0, RULE_LIMITS.shapes), reads: raw.reads === true };
  const w = body && body.approvalId ? warningOfPending(String(body.approvalId)) : null;
  // (GameMaster's warning, and the draft is not marked "stop GameMaster too": it no longer stops this operation)
  const skipped = raw.stopGameMaster !== true && s.kind === 'gm';
  // (home: the folder the warning came from, for the git shapes: GameMaster commits there from its own folder)
  const hits = w && w.scope === s.id && w.op && !skipped ? matchOperation(w.op, [item], { root: rootOf(w.op.cwd || s.workspace), home: w.root || root }) : [];
  const examples = (Array.isArray(raw.examples) ? raw.examples : []).slice(0, RULE_LIMITS.examples).map((ex) => exampleMatches(item, String(ex), { root }));
  return { matches: hits.length > 0, hit: hits[0] || null, examples, sameAs: Object.fromEntries(item.commands.map((c) => [c, sameAs(c)])) };
}

// settings errors are user errors
const wrap = (fn) => {
  try {
    return fn();
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(400, err.message, err.key, err.vars);
  }
};

// "Fetch available models": ask an OpenAI-compatible endpoint for GET /models
function fetchModelIds(baseURL, apiKey) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(`${String(baseURL).replace(/\/+$/, '')}/models`);
    } catch {
      reject(httpError(400, 'err.baseUrlBad'));
      return;
    }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: 'GET', headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, timeout: 12000 }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (buf.length < 4e6) buf += c;
      });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          reject(httpError(502, 'err.discoverHttp', { status: res.statusCode }));
          return;
        }
        try {
          const j = JSON.parse(buf);
          const list = Array.isArray(j) ? j : j.data || j.models || [];
          resolve([...new Set(list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean))].slice(0, 500));
        } catch {
          reject(httpError(502, 'err.discoverFormat'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => reject(httpError(502, 'err.connect', { message: err.message })));
    req.end();
  });
}

// the user-global AGENTS.md (OPTIONS → AGENTS.md): read and written whole; empty removes it
function readGlobalInstructions() {
  let text = '';
  try {
    text = fs.readFileSync(GLOBAL_INSTRUCTIONS, 'utf8');
  } catch {
    text = '';
  }
  return { path: GLOBAL_INSTRUCTIONS, text, bytes: Buffer.byteLength(text), max: INSTRUCTION_BUDGET, exists: fs.existsSync(GLOBAL_INSTRUCTIONS) };
}

function writeGlobalInstructions(text) {
  if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
  const body = text.replace(/\r\n/g, '\n');
  if (Buffer.byteLength(body) > INSTRUCTION_BUDGET) throw httpError(400, 'err.tooLong', { kb: INSTRUCTION_BUDGET / 1024 });
  fs.mkdirSync(path.dirname(GLOBAL_INSTRUCTIONS), { recursive: true });
  if (!body.trim()) {
    fs.rmSync(GLOBAL_INSTRUCTIONS, { force: true });
  } else {
    const tmp = `${GLOBAL_INSTRUCTIONS}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body.endsWith('\n') ? body : `${body}\n`);
    fs.renameSync(tmp, GLOBAL_INSTRUCTIONS);
  }
  return readGlobalInstructions();
}

// stateless turn: the caller sends the whole history (scripts / recordings)
async function handleTurn(req, res) {
  const payload = await readJson(req);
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

// /api/characters…: list, create (with its session), settings, reference images, draw-off pick,
// and studio actions (they run as the character session's turns)
// phone notifications: the VAPID key for subscribing, the devices, a test, and "I am on screen"
async function pushRoute(req, res, p, m) {
  if (p === '/api/push' && m === 'GET') return sendJson(res, 200, { publicKey: push.publicKey, devices: push.devices() });
  if (p === '/api/push/subscribe' && m === 'POST') {
    const r = push.subscribe({ ...(await readJson(req, 16 * 1024)), lang: reqLang(req) });
    return r.error ? sendJson(res, 400, { error: msg(reqLang(req), `err.push.${r.error}`) }) : sendJson(res, 201, { id: r.id, devices: push.devices() });
  }
  if (p === '/api/push/test' && m === 'POST') {
    const { id } = await readJson(req, 4096);
    const results = await push.notify('test', (lang) => ({ title: msg(lang, 'push.test.title'), body: msg(lang, 'push.test.body'), tag: 'test', url: '/' }), { only: id ? String(id) : null, force: true });
    return sendJson(res, 200, { results });
  }
  if (p === '/api/push/presence' && m === 'POST') {
    const { id, visible } = await readJson(req, 4096);
    push.presence(String(id || ''), !!visible);
    return sendJson(res, 200, { ok: true });
  }
  const pm = p.match(/^\/api\/push\/([0-9a-f]{16})$/);
  if (pm && m === 'PATCH') return push.update(pm[1], await readJson(req, 4096)) ? sendJson(res, 200, { devices: push.devices() }) : sendJson(res, 404, { error: 'not found' });
  if (pm && m === 'DELETE') return push.remove(pm[1]) ? sendJson(res, 200, { devices: push.devices() }) : sendJson(res, 404, { error: 'not found' });
  return sendJson(res, 404, { error: 'not found' });
}

// ── equipment: install (after a preview the user confirms), take off, variables, tool list, share file ──
async function equipRoute(req, res, url, p, m) {
  try {
    if (p === '/api/equipments' && m === 'GET') return sendJson(res, 200, { equipments: equipments.list(), running: equipments.pool.status(), max: equipments.pool.max });
    // a share file of a forged equipment carries its design: the confirmation gets the whole server file
    const forged = (text) => {
      try {
        return unpackForged(text);
      } catch (e) {
        throw new HttpError(400, e.message, e.key);
      }
    };
    if (p === '/api/equipments/preview' && m === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const fx = forged(body.text);
      const items = equipments.preview(fx ? fx.text : body.text, { name: body.name });
      if (fx) items[0] = { ...items[0], forged: true, code: fx.code, tools: fx.spec.tools.map((x) => ({ name: x.name, description: x.description, readOnly: x.readOnly })) };
      return sendJson(res, 200, { items });
    }
    // the forge: a model looks up an existing MCP server by name and proposes its config (nothing is installed)
    const forgeModel = (body) => {
      let ses = null;
      try {
        ses = body.sessionId ? store.get(String(body.sessionId)) : null;
      } catch {
        ses = null;
      }
      const model = settings.resolve((body.modelRef && String(body.modelRef)) || (ses && ses.modelRef) || settings.defaultModel || '');
      if (!model || !model.ready) throw new HttpError(400, 'no ready model', 'err.forge.model');
      return { model, ses };
    };
    // the forge, "make new": a model designs a small MCP server; the app assembles it, tests it when the user
    // presses test, and installs it (server/equipments/smith.js)
    if (p === '/api/equipments/forge/design' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const { model, ses } = forgeModel(body);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 4 * 60 * 1000);
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      try {
        const r = await designEquipment({ want: body.want, previous: body.previous || null, fix: body.fix || '', results: body.results || null, model, harnesses, workspace: (ses && ses.workspace) || settings.lastWorkspace || DEFAULT_WORKSPACE, signal: ac.signal, lang: reqLang(req) });
        if (r.error) throw new HttpError(r.error === 'err.forge.want' ? 400 : 502, r.error, r.error, r.vars);
        return sendJson(res, 200, r);
      } finally {
        clearTimeout(timer);
      }
    }
    if (p === '/api/equipments/forge/test' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      return sendJson(res, 200, await testEquipment({ spec: body.spec, values: body.values || {} }));
    }
    if (p === '/api/equipments/forge/install' && m === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const ids = installEquipment({ spec: body.spec, equipments, replace: body.replace === true });
      const values = Object.fromEntries(Object.entries(body.values || {}).filter(([, v]) => typeof v === 'string' && v));
      if (Object.keys(values).length) equipments.setEnv(ids[0], values);
      return sendJson(res, 201, { ids, equipments: equipments.list() });
    }
    if (p === '/api/equipments/find' && m === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const { model, ses } = forgeModel(body);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 3 * 60 * 1000);
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      try {
        const r = await findEquipment({ query: body.query, model, harnesses, workspace: (ses && ses.workspace) || settings.lastWorkspace || DEFAULT_WORKSPACE, signal: ac.signal, lang: reqLang(req) });
        if (r.error) throw new HttpError(r.error === 'err.forge.query' ? 400 : 502, r.error, r.error, r.vars);
        const lang = reqLang(req);
        return sendJson(res, 200, { ...r, proposals: r.proposals.map((x) => (x.error ? { ...x, error: msg(lang, x.error, x.vars || {}) } : x)) });
      } finally {
        clearTimeout(timer);
      }
    }
    if (p === '/api/equipments' && m === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const fx = forged(body.text);
      const ids = equipments.install(fx ? fx.text : body.text, { replace: body.replace === true, name: body.name });
      if (fx) writeForged(fx.spec);
      return sendJson(res, 201, { ids, equipments: equipments.list() });
    }
    const em = p.match(/^\/api\/equipments\/([a-z0-9][a-z0-9-]{0,31})(?:\/(env|default|check|export|cards\/[\w-]{1,60}\.png))?$/);
    if (!em) return sendJson(res, 404, { error: 'not found' });
    const [, id, sub] = em;
    if (!sub && m === 'DELETE') {
      equipments.remove(id);
      return sendJson(res, 200, { equipments: equipments.list() });
    }
    if (sub === 'env' && m === 'PUT') {
      equipments.setEnv(id, (await readJson(req, 64 * 1024)).values || {});
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'default' && m === 'PUT') {
      equipments.setDefault(id, (await readJson(req, 4096)).on === true);
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'check' && m === 'POST') {
      // start the server (if needed) and read its tools: the way to test an install and its variables
      try {
        await equipments.refreshTools(id, { workspace: settings.lastWorkspace });
      } catch (e) {
        if (e.status) throw e;
        return sendJson(res, 502, { error: String(e.message || e).slice(0, 400), equipment: equipments.summary(id) });
      }
      return sendJson(res, 200, { equipment: equipments.summary(id) });
    }
    if (sub === 'export' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Disposition': `attachment; filename="${id}.crunch-equipment.json"`, 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(shareForged(equipments.exportShare(id)), null, 2));
    }
    if (sub && sub.startsWith('cards/') && m === 'GET') {
      const file = equipments.artFile(id, sub.slice(6));
      if (!file) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(file).pipe(res);
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  } catch (e) {
    throw e instanceof HttpError ? e : e && e.status ? new HttpError(e.status, e.message, e.key, e.vars) : e;
  }
}

async function characterRoute(req, res, url, p, m) {
  if (p === '/api/characters' && m === 'GET') return sendJson(res, 200, { characters: studio.list(), backends: studio.backends() });
  if (p === '/api/characters' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const id = studio.create(body);
    const w = studio.where(id);
    const s = store.createCharacterSession({ characterId: id, dir: w.dir, title: studio.summary(id).name });
    studio.attachSession(id, s.id);
    return sendJson(res, 201, { character: studio.detail(id), session: store.meta(s) });
  }
  // a character someone shared (one .crunch-character.json file) → a new character of your own
  if (p === '/api/characters/import' && m === 'POST') {
    const id = studio.importShare(await readJson(req, MAX_SHARE_BYTES));
    return sendJson(res, 201, { character: studio.summary(id) });
  }
  const cm = p.match(/^\/api\/characters\/([a-z0-9-]{1,40})(?:\/(refs|adopt|run|session|export))?$/);
  if (!cm) return sendJson(res, 404, { error: 'not found' });
  const [, id, sub] = cm;
  if (!sub && m === 'GET') return sendJson(res, 200, studio.detail(id));
  if (!sub && m === 'PATCH') {
    studio.patch(id, await readJson(req, 256 * 1024));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'refs' && m === 'POST') {
    studio.addRef(id, await readJson(req, 12 * 1024 * 1024));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'refs' && m === 'DELETE') {
    studio.removeRef(id, String(url.searchParams.get('ref') || ''));
    return sendJson(res, 200, studio.detail(id));
  }
  if (sub === 'export' && m === 'GET') {
    const { name, body } = studio.shareFile(id, { full: url.searchParams.get('full') === '1' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(JSON.stringify(body));
  }
  if (sub === 'adopt' && m === 'POST') {
    studio.adopt(id, String((await readJson(req, 4096)).backend || ''));
    return sendJson(res, 200, studio.detail(id));
  }
  // the character's session (made again if it was deleted)
  const sessionOf = () => {
    const w = studio.must(id, { writable: true });
    const sid = studio.summary(id).sessionId;
    const known = sid && store.sessions.get(sid);
    if (known && known.kind === 'character' && known.character === id) return known; // a copied folder may name another character's session
    const s = store.createCharacterSession({ characterId: id, dir: w.dir, title: studio.summary(id).name });
    studio.attachSession(id, s.id);
    return s;
  };
  if (sub === 'session' && m === 'POST') return sendJson(res, 200, { session: store.meta(sessionOf()) });
  if (sub === 'run' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const s = sessionOf();
    const label = `🎨 ${String(body.action || '').toUpperCase()}${Array.isArray(body.assets) && body.assets.length ? ` · ${body.assets.join(', ')}` : ''}${body.note ? ` · ${String(body.note).slice(0, 80)}` : ''}`;
    const r = store.startTurn(s.id, { content: label, display: { text: label }, character: body }, { uiLang: reqLang(req) });
    return sendJson(res, 202, { ...r, sessionId: s.id });
  }
  return sendJson(res, 405, { error: 'method not allowed' });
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
  if (own && !own.startsWith(WEB_ROOT + path.sep)) {
    fs.stat(own, (err, st) => {
      if (err || !st.isFile()) return sendJson(res, 404, { error: 'not found' });
      sendFile(req, res, own, st, { 'Content-Type': MIME[path.extname(own).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    });
    return;
  }
  const abs = path.resolve(WEB_ROOT, `.${rel}`);
  if (!abs.startsWith(WEB_ROOT + path.sep)) {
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

const publicConfig = () => {
  const m = settings.resolve(settings.defaultModel);
  // setup: the page opens the first-run setup by itself (web/js/setup.js; server/settings.js setupPending)
  return { model: m.label, modelRef: m.ref, provider: m.provider, workspace: path.basename(DEFAULT_WORKSPACE), vision: m.vision, approvals: approvalState(), setup: settings.setupPending };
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
  return { ...pub, models: localModels(pub.models || [], reqLang(req)), sessionsDir: SESSIONS_DIR };
};

// ── orchestrator settings / stats / runs ────────────────────────────────
async function orchRoute(req, res, url, p, m) {
  const o = orchestrator;
  const lang = reqLang(req);
  const sub = p.slice('/api/orchestrator/'.length);
  const body = () => readJson(req, 512 * 1024);
  if (sub === 'catalog' && m === 'GET') return sendJson(res, 200, { types: o.store.catalog });
  if (sub === 'catalog' && m === 'PUT') {
    const b = await body();
    const custom = wrap(() => o.store.setCustomTypes(b.custom));
    return sendJson(res, 200, { custom, types: o.store.catalog });
  }
  if (sub === 'config' && m === 'GET') return sendJson(res, 200, o.store.config);
  if (sub === 'backstage' && m === 'GET') return sendJson(res, 200, backstageView(lang));
  if (sub === 'config' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setConfig(b)));
  }
  if (sub === 'profiles' && m === 'GET') return sendJson(res, 200, o.store.profiles);
  if (sub === 'profiles' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setProfiles(b)));
  }
  if (sub === 'policy' && m === 'GET') return sendJson(res, 200, o.syncBench());
  if (sub === 'policy' && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.setPolicy(b)));
  }
  if (sub === 'workflows' && m === 'GET') {
    const ws = url.searchParams.get('workspace');
    return sendJson(res, 200, { workflows: o.store.workflows(ws ? path.resolve(ws) : null) });
  }
  // POST workflows/preview {workflow, objective} → { tasks, total, maxTasks }: what a RAID makes of it (GUILD → WORKFLOWS)
  if (sub === 'workflows/preview' && m === 'POST') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.previewWorkflow(b && b.workflow, b && b.objective)));
  }
  // PUT / DELETE workflows/:id; a "project:<id>" one is the file in the repository of ?workspace= (the session's folder)
  const wm = sub.match(/^workflows\/([^/]{1,60})$/);
  const wfWs = url.searchParams.get('workspace');
  if (wm && m === 'PUT') {
    const b = await body();
    return sendJson(res, 200, wrap(() => o.store.setWorkflow(decodeURIComponent(wm[1]), b, { workspace: wfWs ? path.resolve(wfWs) : null })));
  }
  if (wm && m === 'DELETE') {
    const gone = wrap(() => o.store.removeWorkflow(decodeURIComponent(wm[1]), { workspace: wfWs ? path.resolve(wfWs) : null }));
    return sendJson(res, gone ? 200 : 404, gone ? { ok: true } : { error: msg(lang, 'err.orch.workflowUnknown', { id: wm[1] }) });
  }
  if (sub === 'roster' && m === 'GET') {
    const sid = url.searchParams.get('session');
    const s = sid && store.sessions.get(sid);
    return sendJson(res, 200, o.roster({ sessionModelRef: s ? s.modelRef : settings.defaultModel, lang }));
  }
  if (sub === 'stats' && m === 'GET') return sendJson(res, 200, o.stats.view());
  if (sub === 'stats' && m === 'DELETE') {
    o.stats.reset(url.searchParams.get('modelRef') || null);
    return sendJson(res, 200, o.stats.view());
  }
  const rm = sub.match(/^runs\/(r[0-9a-f]{6})(?:\/dispatches\/([a-z]\d{1,4}))?$/);
  if (rm && m === 'GET' && RUN_ID.test(rm[1])) {
    if (rm[2]) {
      const d = o.dispatchEvents(rm[1], rm[2]);
      if (!d) throw httpError(404, 'err.orch.dispatchUnknown');
      return sendJson(res, 200, d);
    }
    const rec = o.runRecord(rm[1]);
    if (!rec) throw httpError(404, 'err.orch.runUnknown');
    return sendJson(res, 200, rec);
  }
  return sendJson(res, 404, { error: 'unknown endpoint' });
}

async function route(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  if (p === '/api/config' && m === 'GET') return sendJson(res, 200, publicConfig());
  // ── a new version of Crunch Code (server/update.js) ──
  //   GET  /api/update                    { on, locked, current, latest, newer, skipped, show, checkedAt, failed, root }
  //   PUT  /api/update {on?, skip?}       OPTIONS → DATA's switch; the bar's "don't tell me about this version"
  //   POST /api/update/check              read latest.json now (nothing while off)
  if (p === '/api/update' && m === 'GET') return sendJson(res, 200, updates.view());
  if (p === '/api/update' && m === 'PUT') {
    const b = await readJson(req, 4096);
    return sendJson(res, 200, wrap(() => updates.set({ on: b.on === undefined ? undefined : b.on === true, skip: b.skip })));
  }
  if (p === '/api/update/check' && m === 'POST') return sendJson(res, 200, await updates.check());
  // ── this server: its boot id, its running turns, its restart (server/restart.js) ──
  //   GET    /api/server                   { bootId, pid, startedAt, port, running: [{ id, seq, title }], restart }
  //   POST   /api/server/restart {when}    idle (after every running turn) | now; 409 while one runs
  //   DELETE /api/server/restart           a waiting (or failed) one is taken back → { cancelled, …view }
  //   POST   /api/server/handover {token}  from the new server only (the token it was given)
  if (p === '/api/server' && m === 'GET') return sendJson(res, 200, restarter.view());
  if (p === '/api/server/restart' && m === 'POST') {
    const b = await readJson(req, 4096);
    try {
      return sendJson(res, 200, restarter.request({ when: b.when || 'idle', by: 'user', test: b.test }));
    } catch (err) {
      throw new HttpError(err.status || 400, err.message, err.key || null);
    }
  }
  if (p === '/api/server/restart' && m === 'DELETE') return sendJson(res, 200, { cancelled: restarter.cancel(), ...restarter.view() });
  if (p === '/api/server/handover' && m === 'POST') {
    const b = await readJson(req, 4096);
    if (!restarter.handover(b)) return sendJson(res, 403, { error: 'not the restart this server started' });
    res.on('finish', () => restarter.release()); // (the answer first, then the port)
    return sendJson(res, 200, { ok: true });
  }
  // ── models / settings ──
  // ── external harnesses (Claude Code, Codex) ──
  if (p === '/api/harnesses' && m === 'GET') {
    harnesses.refreshAll().catch(() => {}); // a stale entry re-checks in the background
    return sendJson(res, 200, { harnesses: harnesses.snapshot() });
  }
  const hm = p.match(/^\/api\/harnesses\/([a-z-]{2,20})\/(refresh|login|logout)$/);
  if (hm && m === 'POST') {
    const [, hid, action] = hm;
    if (!harnesses.has(hid)) throw httpError(404, 'err.harnessUnknown');
    if (action === 'refresh') await harnesses.refresh(hid, { force: true });
    if (action === 'login') {
      const body = await readJson(req, 16 * 1024);
      return sendJson(res, 200, { opened: harnesses.login(hid, body.method), harness: harnesses.get(hid) });
    }
    if (action === 'logout') await harnesses.logout(hid);
    return sendJson(res, 200, { harness: harnesses.get(hid) });
  }
  // ── USAGE: each agent's plan usage / balance, from official sources only (server/usage.js) ──
  if (p === '/api/usage' && m === 'GET') return sendJson(res, 200, usageList({ settings, harnesses }));
  if (p === '/api/usage/history' && m === 'GET') return sendJson(res, 200, usageHistory({ settings, harnesses }));
  if (p === '/api/usage/item' && m === 'GET') {
    const item = await usageItem({ settings, harnesses }, String(url.searchParams.get('key') || ''), url.searchParams.get('force') === '1');
    if (!item) throw httpError(404, 'err.usage.unknown');
    return sendJson(res, 200, item);
  }
  if (p === '/api/models' && m === 'GET') harnesses.refreshAll().catch(() => {});
  if (p === '/api/models' && m === 'GET') return sendJson(res, 200, { models: localModels(settings.models(), reqLang(req)), defaultModel: settings.defaultModel, defaultEffort: settings.defaultEffort, defaultPermission: settings.defaultPermission });
  if (p === '/api/settings' && m === 'GET') return sendJson(res, 200, publicSettings(req));
  if (p === '/api/settings' && m === 'PUT') {
    const body = await readJson(req, 64 * 1024);
    wrap(() => {
      if (body.maxSteps !== undefined) settings.setMaxSteps(body.maxSteps);
      if (body.usageAuto !== undefined) settings.setUsageAuto(body.usageAuto === true);
      if (body.bgLimitMin !== undefined) settings.setBgLimitMin(body.bgLimitMin);
      if (body.replyLang !== undefined) settings.setReplyLang(body.replyLang);
      if (body.defaultPermission !== undefined) settings.setDefaultPermission(body.defaultPermission);
      // the first-run setup: 'done' (its last step) or 'later' (put off); it no longer opens by itself
      if (body.setup !== undefined) settings.setSetup(body.setup);
      if (body.defaultModel !== undefined) {
        if (!settings.resolve(body.defaultModel)) throw httpError(400, 'err.modelUnknownDefault');
        settings.setDefaultModel(body.defaultModel, body.defaultEffort);
      }
    });
    return sendJson(res, 200, publicSettings(req));
  }
  const pm = p.match(/^\/api\/settings\/providers\/([a-z0-9-]{1,32})(\/discover)?$/);
  if (pm) {
    const [, id, discover] = pm;
    if (discover && m === 'POST') {
      // use the form's base URL / key, or the saved ones. A saved key only ever goes to the URL it was saved
      // for: with a changed URL the key has to be typed again (else the form could send it anywhere)
      const body = await readJson(req, 64 * 1024);
      const saved = settings.providers().find((x) => x.id === id);
      const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
      const baseURL = body.baseURL || (saved && saved.baseURL);
      const typed = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const sameURL = !!saved && norm(baseURL) === norm(saved.baseURL);
      if (!typed && saved && saved.apiKey && !sameURL) throw httpError(400, 'err.discoverKeyForUrl');
      const ids = await fetchModelIds(baseURL, typed || (sameURL ? saved.apiKey : '') || '');
      return sendJson(res, 200, { ids });
    }
    if (!discover && m === 'PUT') {
      const body = await readJson(req, 256 * 1024);
      wrap(() => settings.upsertProvider(id, body));
      return sendJson(res, 200, publicSettings(req));
    }
    if (!discover && m === 'DELETE') {
      wrap(() => settings.removeProvider(id));
      return sendJson(res, 200, publicSettings(req));
    }
  }
  // ── workspaces / folder browser ──
  if (p === '/api/workspaces' && m === 'GET') return sendJson(res, 200, workspaceList());
  if (p === '/api/workspaces' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    wrap(() => settings.addWorkspace(body.path));
    return sendJson(res, 200, workspaceList());
  }
  if (p === '/api/workspaces' && m === 'DELETE') {
    settings.removeWorkspace(url.searchParams.get('path'));
    return sendJson(res, 200, workspaceList());
  }
  if (p === '/api/instructions' && m === 'GET') return sendJson(res, 200, readGlobalInstructions());
  if (p === '/api/instructions' && m === 'PUT') return sendJson(res, 200, writeGlobalInstructions((await readJson(req, 256 * 1024)).text));
  if (p === '/api/fs' && m === 'GET') return sendJson(res, 200, wrap(() => listDirs(url.searchParams.get('path') || '')));
  // ── approvals / turns / sessions ──
  if (p.startsWith('/api/push')) return pushRoute(req, res, p, m);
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
    return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'no pending approval with that id' });
  }
  if (p === '/api/turn' && m === 'POST') return handleTurn(req, res);
  if (p === '/api/events' && m === 'GET') return store.feed(res);
  // OPTIONS → DATA: the diagnostics text a person reads and copies by hand (nothing is sent anywhere)
  if (p === '/api/diagnostics' && m === 'GET') return sendJson(res, 200, await diagnostics());
  // the shared battle (server/battle.js): its view, and the taps and loot of a page's arena
  if (p === '/api/battle' && m === 'GET') return sendJson(res, 200, { battle: battle.snapshot() });
  if (p === '/api/battle/input' && m === 'POST') {
    const body = await readJson(req, 4 * 1024);
    const n = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);
    const taps = n(body.taps ?? 0, 40);
    const crits = n(body.crits ?? 0, 40);
    const loot = n(body.loot ?? 0, 5);
    if (taps == null || crits == null || loot == null || crits > taps) return sendJson(res, 400, { error: 'taps 0–40, crits ≤ taps, loot 0–5 (whole numbers)' });
    return sendJson(res, 200, battle.input({ taps, crits, loot }));
  }
  // Cr, levels, the SHOP (server/progress.js): the record, a page's ops, a purchase, a turn's result, an old save
  if (p.startsWith('/api/progress')) {
    try {
      if (p === '/api/progress' && m === 'GET') return sendJson(res, 200, { progress: progress.view({ full: true }) });
      if (m !== 'POST') return sendJson(res, 404, { error: 'not found' });
      const body = await readJson(req, 512 * 1024);
      if (p === '/api/progress/ops') return sendJson(res, 200, { ...progress.ops(body.device, body.ops), progress: progress.view() });
      if (p === '/api/progress/buy') {
        const out = progress.buy(body.device, { n: body.n, id: body.id, from: body.from });
        return sendJson(res, out.status, { ...out, progress: progress.view() });
      }
      if (p === '/api/progress/result') {
        progress.device(body.device);
        return sendJson(res, 200, { result: progress.result(String(body.turnId || '')), progress: progress.view() });
      }
      if (p === '/api/progress/import') return sendJson(res, 200, { ...progress.import(body.device, body.save), progress: progress.view({ full: true }) });
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      if (err instanceof ProgressError) return sendJson(res, err.status, { error: err.message, progress: progress.view() });
      throw err;
    }
  }
  // the idle ARENA's Cr games (server/casino.js): the tables, and a move { game, action, step, pick }
  if (p === '/api/casino') {
    if (m === 'GET') return sendJson(res, 200, { casino: casino.view(), progress: progress.view() });
    if (m !== 'POST') return sendJson(res, 404, { error: 'not found' });
    const body = await readJson(req, 4 * 1024);
    try {
      return sendJson(res, 200, { casino: casino.act(body), progress: progress.view() });
    } catch (err) {
      if (err instanceof CasinoError) return sendJson(res, err.status, { error: err.message, casino: casino.view(), progress: progress.view() });
      throw err;
    }
  }
  if (p === '/api/sessions' && m === 'GET') return sendJson(res, 200, { sessions: store.list() });
  if (p === '/api/sessions' && m === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const s = wrap(() => store.create({ title: body.title, workspace: body.workspace, modelRef: body.modelRef, effort: body.effort, permission: body.permission, orch: body.orch }));
    return sendJson(res, 201, store.meta(s));
  }
  if (p.startsWith('/api/orchestrator/')) return orchRoute(req, res, url, p, m);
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
      return orchestrator.streamDispatch(id, did, Number(url.searchParams.get('from')) || 0, res);
    }
  }
  // ── a RAID worker's scratch folder, for the WORKER LOG (server/scratch-files.js) ──
  //   GET /api/sessions/:id/orch/scratch?run=&dispatch=             → { files, more } (newest first)
  //   GET /api/sessions/:id/orch/scratch/file?run=&dispatch=&path=  → a picture, or { path, size, text, cut } / { binary }
  const scm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/orch\/scratch(\/file)?$/);
  if (scm && m === 'GET') {
    const s = store.get(scm[1]);
    const dir = orchestrator.scratchOf(s.id, url.searchParams.get('run'), url.searchParams.get('dispatch'));
    if (!dir) return sendJson(res, 404, { error: 'this worker has no scratch folder' });
    if (!scm[2]) return sendJson(res, 200, listFiles(dir));
    const want = url.searchParams.get('path');
    if (IMAGE_TYPES[path.extname(String(want || '')).toLowerCase()]) {
      const hit = resolveImage(want, { base: dir, roots: [dir] });
      if (hit.status) return sendJson(res, hit.status, { error: hit.error });
      return sendImage(res, hit);
    }
    const r = readTextFile(dir, want);
    return sendJson(res, r.status || 200, r.status ? { error: r.error } : r);
  }
  // ── a session's Swarm (server/swarm/host.js): what runs now, an agent's transcript (the AGENT LOG), its scratch folder
  //   GET /api/sessions/:id/swarm                                 → { swarm } (the running one, or null)
  //   GET /api/sessions/:id/swarm/agents/:A/stream?run=&from=N    → the agent's events (SSE: replay, stream.live, live)
  //   GET /api/sessions/:id/swarm/agents/:A?run=                  → { agent, label, model, state, events }
  //   GET /api/sessions/:id/swarm/scratch?run=&agent=             → { files, more }
  //   GET /api/sessions/:id/swarm/scratch/file?run=&agent=&path=  → a picture, or { path, size, text, cut } / { binary }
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
  const swm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/swarm(?:\/agents\/([A-E])(\/stream)?|\/scratch(\/file)?)?$/);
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
    if (IMAGE_TYPES[path.extname(String(want || '')).toLowerCase()]) {
      const hit = resolveImage(want, { base: dir, roots: [dir] });
      if (hit.status) return sendJson(res, hit.status, { error: hit.error });
      return sendImage(res, hit);
    }
    const r = readTextFile(dir, want);
    return sendJson(res, r.status || 200, r.status ? { error: r.error } : r);
  }
  // ── characters: the studio (GUILD → CHARACTERS) ──
  if (p.startsWith('/api/characters')) return characterRoute(req, res, url, p, m);
  if (p === '/api/equipments' || p.startsWith('/api/equipments/')) return equipRoute(req, res, url, p, m);
  // the skills (GUILD → SKILLS, server/skills/api.js)
  if (p === '/api/skills' || p.startsWith('/api/skills/')) return skillsRoute(req, res, url, p, m, { store, harnesses, scout, smith, readJson, sendJson });
  if (p === '/api/kernel' && m === 'GET') return sendJson(res, 200, await kernelInfo());
  // a Swarm agent's MCP calls (Claude Code, Codex): its own token says which Swarm and agent (server/swarm/mcp.js)
  if (p === '/api/swarm/mcp') return mcpRoute(req, res, swarms.tokens);
  // GameMaster (server/gm/host.js)
  //   GET   /api/gm                                     → { gm, session } (session: its meta, or null)
  //   POST  /api/gm/start {modelRef, effort, permission: edit|full} → 201 { gm, session }; 409 when there is one. Its
  //         folder is fixed (DATA_DIR/gamemaster): a workspace in the body is not used
  //   POST  /api/gm/reset {modelRef?, effort?}          → { gm, session }: a new conversation, the LOG stays; 409 while it runs
  //   PATCH /api/gm {shown?, wake?: {on?, max?, overUsage?}, ci?: {on}} → { gm, session } (ci on: 409 without gh)
  //   POST  /api/gm/wake                                → { gm, session, woke }: the held notices are read now (the
  //         user's "Read now"; no hold stops this one wake)
  //   POST  /api/gm/mcp                                 its tools over MCP, for its own turn's token (server/mcp-serve.js)
  if (p === '/api/gm/mcp') return gm.route(req, res);
  //   GET /api/gm/todo → { todo }; PATCH /api/gm/todo/:id {done} → the user ticks one; PATCH /api/gm/todo/:id {at} → its
  //   time (a timer that wakes GameMaster about it; null: none); DELETE /api/gm/todo/:id → removes one (its TODO:
  //   server/gm/todo.js; GameMaster writes it with its tools)
  const gtm = p.match(/^\/api\/gm\/todo(?:\/(t[0-9a-f]{6}))?$/);
  if (gtm) {
    const r = gm.todoCall(m, gtm[1] || null, m === 'PATCH' ? await readJson(req, 4 * 1024) : null, reqLang(req));
    return sendJson(res, r.status, r.json);
  }
  //   GET /api/gm/timers → { timers }; DELETE /api/gm/timers/:id → the user takes one off (its timers: server/gm/timers.js;
  //   the morning summary's turns that setting off)
  const gti = p.match(/^\/api\/gm\/timers(?:\/(tm[0-9a-f]{6}))?$/);
  if (gti) {
    const r = gm.timerCall(m, gti[1] || null);
    return sendJson(res, r.status, r.json);
  }
  if (p === '/api/gm' || p === '/api/gm/start' || p === '/api/gm/reset' || p === '/api/gm/wake') {
    const out = (status, more = {}) => sendJson(res, status, { gm: gm.view(), session: gm.session ? store.meta(gm.session) : null, ...more });
    const keyed = (fn) => {
      try {
        return fn();
      } catch (err) {
        if (err && err.status && err.key) throw httpError(err.status, err.key);
        throw err;
      }
    };
    if (p === '/api/gm' && m === 'GET') return out(200);
    if (p === '/api/gm' && m === 'PATCH') {
      const body = await readJson(req, 16 * 1024);
      // ci: { on }: CI after a push (server/gm/ci.js); on asks gh first (409 with the reason without it)
      if (body.ci && typeof body.ci === 'object') {
        try {
          await gm.setCi(body.ci);
        } catch (err) {
          if (err && err.status && err.key) throw httpError(err.status, err.key);
          throw err;
        }
      }
      keyed(() => gm.setState(body));
      return out(200);
    }
    if (p === '/api/gm/start' && m === 'POST') {
      const body = await readJson(req, 64 * 1024);
      wrap(() => keyed(() => gm.start({ modelRef: body.modelRef, effort: body.effort, permission: body.permission || 'edit' })));
      return out(201);
    }
    if (p === '/api/gm/reset' && m === 'POST') {
      const body = await readJson(req, 16 * 1024);
      keyed(() => gm.reset({ modelRef: body.modelRef, effort: body.effort }));
      return out(200);
    }
    if (p === '/api/gm/wake' && m === 'POST') {
      const r = wrap(() => keyed(() => gm.wakeNow()));
      return out(200, { woke: r.woke });
    }
  }
  // ── the SAVE POINTs of Swarms and RAIDs (a folder that is not a git repository: server/swarm/savepoint.js) ──
  //   GET    /api/savepoints?folder=        → { savepoints }
  //   GET    /api/savepoints/:id?plan=1     → { savepoint } (plan: what a restore would put back, and what not)
  //   POST   /api/savepoints/:id/restore    → { restored, skipped }
  //   DELETE /api/savepoints/:id            → { ok }
  if (p === '/api/savepoints' && m === 'GET') return sendJson(res, 200, { savepoints: swarms.savePoints(url.searchParams.get('folder') || null) });
  const spm = p.match(/^\/api\/savepoints\/([sr][0-9a-f]{6})(\/restore)?$/);
  if (spm && !spm[2] && m === 'GET') {
    const sp = await swarms.savePoint(spm[1], { plan: url.searchParams.get('plan') === '1' });
    return sp ? sendJson(res, 200, { savepoint: sp }) : sendJson(res, 404, { error: msg(reqLang(req), 'err.sp.missing') });
  }
  if (spm && spm[2] && m === 'POST') return sendJson(res, 200, await swarms.restoreSavePoint(spm[1]));
  if (spm && !spm[2] && m === 'DELETE') return sendJson(res, 200, swarms.removeSavePoint(spm[1]));
  if (p === '/api/swarm/runs' || p.startsWith('/api/swarm/runs/')) return swarmRoute(req, res, p, m, url);
  // ── a picture for the LOG: only image files in the session's own folders (server/media.js) ──
  const fm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/file$/);
  if (fm && (m === 'GET' || m === 'HEAD')) {
    const s = store.get(fm[1]);
    // (GameMaster also shows the studio's pictures and the user's folders: server/gm/host.js mediaRoots)
    // the session's own scratch folder too (a picture the AI made there and names in its reply); inside the data
    // folder only through these roots, never a key file (server/media.js guard). Antigravity: only the folders of
    // this session's own conversations (harnessPictureDirs), never its whole brain folder
    const scratch = scratchDirOf(s.id);
    const hit = resolveImage(url.searchParams.get('path'), { base: s.workspace || scratch, roots: [s.workspace, scratch, WORKTREES_DIR, codexImageDir(), GROK_IMAGE_DIR, EQUIP_IMAGE_DIR, TOOL_IMAGE_DIR, ...harnessPictureDirs(s), ...(s.kind === 'gm' ? gm.mediaRoots(studio.root) : [])], guard: { dataDirs: OFF_LIMITS } });
    if (hit.status) return sendJson(res, hit.status, { error: hit.error });
    return sendImage(res, hit);
  }
  // the repository's rules and prohibitions (.crunch-code/, server/prohibitions.js): the GRIMOIRE page and the warning.
  // Every change is checked against the waiting warnings at once (approvals.js recheckProhibited)
  // (an id the page sent through encodeURIComponent: a built-in one's ":" comes as %3A)
  const rm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/(rules|prohibitions)(?:\/([\w.:%-]{1,60}))?$/);
  if (rm) {
    const [, id, what, rawSub] = rm;
    let sub = rawSub;
    try {
      sub = rawSub ? decodeURIComponent(rawSub) : rawSub;
    } catch {
      throw httpError(404, 'err.rules.notFound');
    }
    const s = store.get(id);
    // an edit made in a waiting warning (approvalId) goes to the list of the repository that warning came from: for
    // GameMaster, the user's folder it worked in (server/gm/host.js prohibitionFolders), not its own folder
    const warned = (aid) => {
      const w = aid ? warningOfPending(String(aid)) : null;
      return w && w.scope === s.id && w.root ? w.root : null;
    };
    // (GameMaster: the user's folder its GRIMOIRE picked, ?folder=)
    const ws = rulesFolder(s, url.searchParams.get('folder'));
    const root = rootOf(ws);
    const changed = (body, r = root) => ({ ...body, recheck: recheckProhibited(r) });
    if (what === 'rules' && !sub && m === 'GET') return sendJson(res, 200, rulesView(s, ws));
    // the suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js): the answer of a review (a first prompt's
    // gate, or one the GRIMOIRE page opened), the stop button of the waiting card, the GRIMOIRE page's "確認"
    if (what === 'rules' && sub === 'review' && m === 'POST') {
      const b = await readJson(req, 512 * 1024);
      const run = store.runs.get(id);
      if (run && run.gate && run.gate.kind === 'rules' && run.gate.id === String(b.gateId || '')) return sendJson(res, 200, rulesCall(() => store.answerGate(id, b, 'rules')));
      const rv = reviewOf(b.gateId);
      if (!rv || rv.sessionId !== id) throw httpError(409, 'err.rules.review.stale');
      const r = rulesCall(() => answerReview(rv, b));
      return sendJson(res, 200, { ok: true, ...r, view: rulesView(s, rv.root || ws) });
    }
    if (what === 'rules' && sub === 'scan-stop' && m === 'POST') return sendJson(res, 200, { stopped: stopScan(id) });
    if (what === 'rules' && sub === 'suggest' && m === 'POST') {
      await readJson(req, 4096);
      // closing the request (the page's stop button) stops the model
      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) ac.abort();
      });
      return sendJson(res, 200, await suggestNow({ who: { id: s.id, seq: s.seq, title: s.title }, workspace: ws, deps: store.rulesDeps, signal: ac.signal }));
    }
    if (what === 'rules' && sub === 'backstage' && m === 'GET') return sendJson(res, 200, jobNow(store.rulesDeps));
    if (what === 'rules' && !sub && m === 'PUT') {
      const b = await readJson(req, RULE_LIMITS.rules + 4096);
      rulesCall(() => writeRules(root, b.text));
      return sendJson(res, 200, rulesView(s, ws));
    }
    if (what === 'prohibitions' && !sub && m === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const item = rulesCall(() => addItem(root, b.item || {}));
      return sendJson(res, 200, changed({ item, ...rulesView(s, ws) }));
    }
    if (what === 'prohibitions' && sub === 'test' && m === 'POST') return sendJson(res, 200, testProhibition(s, await readJson(req, 64 * 1024), ws));
    if (what === 'prohibitions' && sub === 'file' && m === 'PUT') {
      // the whole file the user wrote (the warning's edit of the AI's proposal): saved, and the AI's own change is
      // not made (it hears that the user saved their version) — answered before the others are checked again
      const b = await readJson(req, RULE_LIMITS.file + 4096);
      const at = warned(b.approvalId) || root;
      rulesCall(() => saveFileText(at, b.text));
      const w = b.approvalId ? warningOfPending(String(b.approvalId)) : null;
      if (w && w.scope === s.id) answerApproval(String(b.approvalId), 'deny', { how: 'userApplied', reason: 'The user saved their own version of .crunch-code/prohibitions.json instead of your change. Read the file again before you continue.' });
      return sendJson(res, 200, changed(rulesView(s, ws), at));
    }
    if (what === 'prohibitions' && sub && m === 'PUT') {
      const b = await readJson(req, 64 * 1024);
      const at = warned(b.approvalId) || root;
      // a built-in item: only "on" and "stop GameMaster too", kept in config.json for this repository (builtin:keys:
      // 403); the waiting warnings are checked again at once, as after any change
      if (String(sub).startsWith('builtin')) {
        const patch = rulesCall(() => builtinPatch(sub, b.item || {}));
        settings.setBuiltinRule(rootKey(at), sub, patch);
        const now = builtinsOf(at).find((x) => x.id === sub);
        return sendJson(res, 200, changed({ item: { id: now.id, builtin: true, enabled: now.enabled, stopGameMaster: now.stopGameMaster }, ...rulesView(s, ws) }, at));
      }
      const item = rulesCall(() => updateItem(at, sub, b.item || {}));
      return sendJson(res, 200, changed({ item, ...rulesView(s, ws) }, at));
    }
    if (what === 'prohibitions' && sub && m === 'DELETE') {
      const at = warned(url.searchParams.get('approval')) || root;
      rulesCall(() => removeItem(at, sub));
      return sendJson(res, 200, changed(rulesView(s, ws), at));
    }
  }
  // prompts sent while a turn runs (sessions.js): A. the queue, sent as the next turn when this one ends with ok or
  // error; B. steer, read by the running turn before its next model call (queued as A when it cannot read them)
  //   POST   /api/sessions/:id/queue {content, display} → {mode:'queued', item} | {mode:'started', turnId} (no turn
  //          running); 409 err.queueFull (3 waiting), 409 err.queueCharacter (a character session)
  //   PATCH  /api/sessions/:id/queue/:qid {text} → {item}   the typed text only; 404 err.queueGone (already sent)
  //   DELETE /api/sessions/:id/queue/:qid → {ok}
  //   POST   /api/sessions/:id/queue/:qid/send → {turnId}    send it now; 409 err.turnRunning while a turn runs
  //   POST   /api/sessions/:id/queue/:qid/steer → {mode:'steer'|'desk'|'board'|'question', …, from: qid}   tell it
  //          to the running turn now (as POST /steer); it stays queued with 409 err.queueSteerNoTurn (no turn),
  //          err.queueSteerCannot (the turn takes no words mid-turn), err.queueSteerFiles (attachments, text-only way)
  //   POST   /api/sessions/:id/steer {content, display} → {mode:'steer', id} | {mode:'queued', item} | {mode:'started', turnId}
  const qm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/(queue|steer)(?:\/(q[0-9a-f]{6})(\/send|\/steer)?)?$/);
  if (qm) {
    const [, id, what, qid, sub] = qm;
    const started = (r) => sendJson(res, r.mode === 'started' ? 202 : 200, r);
    if (what === 'queue' && !qid && m === 'POST') return started(store.enqueue(id, await readJson(req), { uiLang: reqLang(req) }));
    if (what === 'steer' && !qid && m === 'POST') return started(store.steer(id, await readJson(req), { uiLang: reqLang(req) }));
    if (what === 'queue' && qid && !sub && m === 'PATCH') return sendJson(res, 200, store.editQueued(id, qid, await readJson(req, 256 * 1024)));
    if (what === 'queue' && qid && !sub && m === 'DELETE') return sendJson(res, 200, store.unqueue(id, qid));
    if (what === 'queue' && qid && sub === '/send' && m === 'POST') return sendJson(res, 202, store.sendQueued(id, qid, { uiLang: reqLang(req) }));
    if (what === 'queue' && qid && sub === '/steer' && m === 'POST') return sendJson(res, 200, store.steerQueued(id, qid, { uiLang: reqLang(req) }));
  }
  // an AI's choice card (server/questions.js): the answer from the LOG
  //   POST /api/sessions/:id/question {id, answers?: {<question id>: {picked?, text?}}, notes?, chat?, skip?: true}
  //        → {ok, how}; 400 err.question.* (the card still waits), 404 err.question.gone (answered, or no such card)
  const am = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/question$/);
  if (am && m === 'POST') return sendJson(res, 200, store.answerQuestion(am[1], await readJson(req, 64 * 1024)));
  // one waiting item in full, for its card in GameMaster's chat (web/js/gm-cards.js; sessions.js pendingDetail)
  //   GET /api/sessions/:id/pending/:item → { session, pending, request }; 404 when it no longer waits
  const pdm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})\/pending\/([\w.:%-]{1,200})$/);
  if (pdm && m === 'GET') {
    const d = store.pendingDetail(pdm[1], decodeURIComponent(pdm[2]));
    return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: 'it no longer waits' });
  }
  // lean=1 (the session, its older turns, the running turn's replay): without what the LOG shows only when a row is
  // opened (sessions.js leanEvents); a left-out output: GET …/output?turn=<turn id>&tool=<tool call id> → {output}
  // GET …/diff?turn=<turn id>&tool=<tool call id> → the file change that call made, as lines (server/diffs.js)
  const sm = p.match(/^\/api\/sessions\/([a-f0-9]{6,32})(?:\/(turn|turns|stream|abort|context|output|diff))?$/);
  if (sm) {
    const [, id, sub] = sm;
    const lean = url.searchParams.get('lean') === '1';
    if (!sub && m === 'GET') return sendJson(res, 200, store.detail(id, { last: Number(url.searchParams.get('last')) || 0, lean }));
    if (sub === 'turns' && m === 'GET') return sendJson(res, 200, store.turns(id, { before: Number(url.searchParams.get('before')) || 0, limit: Number(url.searchParams.get('limit')) || 8, lean }));
    if (sub === 'output' && m === 'GET') return sendJson(res, 200, store.output(id, url.searchParams.get('turn') || '', url.searchParams.get('tool') || ''));
    if (sub === 'diff' && m === 'GET') return sendJson(res, 200, store.diff(id, url.searchParams.get('turn') || '', url.searchParams.get('tool') || ''));
    if (!sub && m === 'PATCH') return sendJson(res, 200, store.patch(id, await readJson(req, 64 * 1024)));
    if (!sub && m === 'DELETE') {
      store.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if (sub === 'turn' && m === 'POST') return sendJson(res, 202, store.startTurn(id, await readJson(req), { uiLang: reqLang(req) }));
    if (sub === 'stream' && m === 'GET') return store.stream(id, Number(url.searchParams.get('from')) || 0, res, { gzip: acceptsGzip(req), lean, device: url.searchParams.get('device') });
    if (sub === 'context' && m === 'GET') return sendJson(res, 200, store.context(id, { uiLang: reqLang(req) }));
    if (sub === 'abort' && m === 'POST') return sendJson(res, 200, { aborted: store.abort(id) });
  }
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

const server = http.createServer(async (req, res) => {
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
  const url = new URL(req.url, `http://${req.headers.host}`);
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
  answer.catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    // keyed errors are written in the requester's language (X-Crunch-Lang)
    if (!res.headersSent) sendJson(res, status, { error: err.key ? msg(reqLang(req), err.key, err.vars || {}) : err.message || String(err) });
    else if (!res.writableEnded) res.end();
  });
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
  },
  tell: (ev) => store.tell(ev),
});
// a new version of Crunch Code: latest.json, read by this server once a day (server/update.js)
const updates = new UpdateCheck({ file: path.join(DATA_DIR, 'update.json'), version: PKG_VERSION, root: ROOT, tell: (ev) => store.tell(ev) });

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

// save running sessions on Ctrl+C so they come back (as interrupted) next time
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.flushAll();
    battle.write();
    progress.write();
    equipments.pool.stopAll(); // the MCP servers end with us
    process.exit(0);
  });
}

server.listen(PORT, HOST, () => {
  // USAGE: the server reads every agent every 30 minutes by itself, so the 7-day graph goes on while no page is
  // open (off: OPTIONS → DATA or CRUNCH_USAGE_AUTO=off; then only an open page records, as before). Tests can
  // move the first round earlier (CRUNCH_TEST_HOOKS=1 + CRUNCH_TEST_USAGE_FIRST in ms).
  const testFirst = process.env.CRUNCH_TEST_HOOKS === '1' ? Number(process.env.CRUNCH_TEST_USAGE_FIRST) || 0 : 0;
  startAutoRecord({ settings, harnesses }, { isOn: () => settings.usageAuto, ...(testFirst > 0 ? { first: testFirst } : {}) });
  // a new version: latest.json a minute from now, then every 24 hours (server/update.js; OPTIONS → DATA to stop)
  updates.start();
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
  if (!['127.0.0.1', 'localhost', '::1'].includes(String(HOST).toLowerCase())) console.log('  ▶ LAN      : another computer or phone signs in with the token in OPTIONS → DATA → LAN sign-in (open it on this PC)');
  console.log(`  ▶ model    : ${m.label} (${m.ref}) · ${usable} model(s) ready${m.provider === 'mock' ? ' — add a key in OPTIONS → MODELS' : ''}`);
  console.log(`  ▶ workspace: ${DEFAULT_WORKSPACE} (default for new sessions)`);
  console.log(`  ▶ sessions : ${store.sessions.size} saved · ${SESSIONS_DIR}`);
  console.log(`  ▶ AGENTS.md: ${GLOBAL_INSTRUCTIONS}${fs.existsSync(GLOBAL_INSTRUCTIONS) ? '' : ' (none yet — OPTIONS → AGENTS.md)'} + each workspace's AGENTS.md / CLAUDE.md`);
  console.log(`  ▶ USAGE    : ${settings.usageAuto ? 'the server reads it every 30 min (OPTIONS → DATA to stop)' : 'recorded only while a page is open'}${settings.env.locks.usageAuto ? ` (${settings.env.locks.usageAuto})` : ''}`);
  console.log(`  ▶ version  : ${PKG_VERSION || '?'} · ${updates.allowed ? `new versions: ${updates.url} once a day (OPTIONS → DATA to stop)` : 'new versions are not checked'}${updates.locked ? ` (${updates.locked})` : ''}`);
  console.log('');
  if (process.argv.includes('--open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
});
