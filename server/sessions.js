// Sessions: every session owns its conversation and runs its turns on the server,
// so several agents can work in parallel while you hop between tabs. The browser watches one
// session's live stream at a time, plus a global feed with the state of every session.
//
// States (derived, never stored):
//   working  a turn is running
//   blocked  a turn is waiting for your approval            (strongest signal)
//   done     a turn finished while you weren't looking       (cleared when you view it)
//   error    a turn failed while you weren't looking         (cleared when you view it)
//   idle     ready, and you've seen the latest result
//
// Persistence (server/session-disk.js, docs/internal/session-store.md): a head file per session, its turns in files of
// their own, the running turn in an append-only journal. A session not moved yet keeps the old form, one JSON file
// (write/writeNow below). If the server stops mid-turn, the session comes back with the partial transcript and an
// "interrupted" error, but the turn itself is not resumed.
//
// Context: AGENTS.md instructions and the date / git branch are appended to the
// history as <system-reminder> user messages right before a prompt, only when they changed.
//
// Orchestrator mode (PARTY / RAID): with s.orch.enabled a prompt becomes a RAID, still one turn
// (server/orchestrator). Its party gate (PARTY SELECT) is a pending state like an approval: the
// session shows as blocked until the browser answers POST /orch/party.
//
// Prompts sent while a turn runs:
//   A. the queue (s.queue, saved with the session, QUEUE_MAX items): when a turn ends with ok or error, the first
//      item is sent as the next turn (run.origin 'queue'). After STOP, and when the server starts, nothing is sent.
//      A turn from the queue that fails without a word holds the queue (s.queueHold) until a turn is sent by hand
//      or with SEND NOW.
//   B. steer (run.inbox): words for the running turn, read by the runner before its next model call. Only a turn
//      that can read them gets an inbox (our loop, the mock, a harness whose CAPS say steer: true; never a RAID).
//      Elsewhere a steer is queued as A. Items not read when the turn ends move to the front of the queue.
//
// Choice cards (server/questions.js): an AI's own "ask the user" tool (Claude Code's AskUserQuestion, Codex's
// request_user_input, our loop's ask_user) waits as a card in the LOG. A plain turn gets ask() for that (a RAID, a
// Swarm and the desk do not: nobody answers there). A waiting card makes the session blocked like a BOSS; words sent
// from the input box while a card waits answer it (how: 'chat').

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { attachSearch } from './search/mcp.js';
import { searchHost } from './search/host.js';
import { estimateTokens, contentText } from './tokens.js';
import { requestApproval, checkProhibited, askChanged, writesNothingCommand, approvalState, revokeAlways, forgetScope, applyMode, onAlwaysChange, restoreAlways, setWorkspaceOf, setGameMasterOf, setFenceOf, PERMISSION_MODES } from './approvals.js';
import { outcomeGuard, noteWrite, watchedSession } from './outcome.js';
import { noteTurn, onRestore } from './written.js';
import { promptMaterial } from './prohibitions.js';
import { rulesCheck } from './rules-suggest.js';
import { turnSkills } from './skills/turn.js';
import { skillPrompt, compactCommand, reviewCommand } from './skills/command.js';
import { captureBefore, captureAfter, watchSessionsDir } from './checkpoints.js';
import { listSessionRewinds, planSessionRewind, executeSessionRewind, undoSessionRewind } from './rewind.js';
import { crunchSession, crunchDeps } from './crunch.js';
import { prohibitionRules } from './prompt.js';
import { gitBranch, retiredModel } from './settings.js';
import { contextUpdate, inspect, replyRules, scratchRules, editRules } from './prompt.js';
import { SCRATCH_ROOT, scratchDirOf } from './tools.js';
import { toolDiff } from './diffs.js';
import { msg } from './i18n.js';
import { reviewView, REVIEW_DEFAULT_MAX_ROUNDS } from './gm/review-session.js';
import { resolveReplyLang } from './languages.js';
import { heroWork } from './hero-activity.js';
import { askUser, answerQuestion, pendingQuestions, forgetQuestions } from './questions.js';
import { gmRules, noticeView, instructionsText, INSTR_GONE } from './gm/prompts.js';
import { userFolders } from './gm/tools.js';
import { studioOf } from './gm/studio.js';
import { trackParty, limitTimer, partyProgress, partyEnd } from './gm/party.js';
import { quietAnswer } from './gm/notify.js';
import { beginSteer, isNotice, settleSteer, stageNotice, waitingSteer, withdrawNotices } from './gm/notice-steer.js';
import { reminder } from './prompt.js';
import { noteHarnessSession } from './media.js';
import { carryConversation } from './carry.js';
import { GroupStore } from './groups.js';
import { compactEvents } from './session-files.js';
import { SessionDisk, rowOfTurn } from './session-disk.js';
import { turnEditsOf } from './gm/commits.js';

// key + vars (server/i18n.js) let the response be written in the requester's language
export class HttpError extends Error {
  constructor(status, message, key = null, vars = null) {
    super(message);
    this.status = status;
    this.key = key;
    this.vars = vars;
  }
}
export const httpError = (status, key, vars = {}) => new HttpError(status, msg('ja', key, vars), key, vars);

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const fmtK = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
// a tool call's short description on the session tab: the argument that says what it works on (the same
// order as web/js/theme.js argsLabel); never a true / false / number alone. Args may come as JSON text.
const LABEL_KEYS = ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'url', 'query', 'name', 'title', 'description', 'prompt', 'skill'];
const argLabel = (args) => {
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return short(args, 40);
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const text = (v) => (typeof v === 'string' && v.trim() && !/^(true|false)$/i.test(v.trim()) ? v.trim() : '');
  const key = LABEL_KEYS.find((k) => text(args[k])) || Object.keys(args).find((k) => text(args[k]));
  return key ? short(text(args[key]).replace(/\s+/g, ' '), 40) : '';
};

// ── what is this session about? ──────────────────────────────────────────
const SIGILS = [
  [/バグ|不具合|bug|fix|修正|直し|直して|エラー|error|crash|落ちる|動かない/i, '🐛'],
  [/テスト|test|spec|検証/i, '🧪'],
  [/リファクタ|refactor|整理|clean|片付/i, '🧹'],
  [/レビュー|review|チェック/i, '👁'],
  [/調べ|調査|research|investigat|探して|読んで|構成|把握/i, '🔍'],
  [/ui|デザイン|design|css|画面|見た目|style|演出|レイアウト/i, '🎨'],
  [/音|sound|audio|bgm|se\b/i, '🎵'],
  [/性能|perf|高速|速く|optimi|重い/i, '⚡'],
  [/deploy|デプロイ|リリース|release|\bci\b|build|ビルド/i, '🚀'],
  [/ドキュメント|docs?\b|readme|説明|文章|翻訳/i, '📜'],
  [/実装|作って|作る|追加|add|implement|feature|機能/i, '🔨'],
  [/設定|config|setting|環境/i, '⚙'],
];
const FALLBACK_SIGILS = ['🗡', '🛡', '🔮', '🧭', '🪄', '🏹', '💎', '🗝'];

// An obsolete selection must never fall through to another provider.
function requireCurrent(ref) {
  if (retiredModel(ref)) throw httpError(400, 'err.modelUnknown', { ref });
}

export function pickSigil(text, seq = 0) {
  for (const [re, s] of SIGILS) if (re.test(text)) return s;
  return FALLBACK_SIGILS[seq % FALLBACK_SIGILS.length];
}

export function autoTitle(text, fileNames = []) {
  const line = String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  let t = (line || '')
    .replace(/^(すみません|お願い(します)?|ちょっと|あの|えっと|では|じゃあ)[、,\s]*/u, '')
    .replace(/[。．.！!？?]+$/u, '');
  if (!t && fileNames.length) t = `📎 ${fileNames[0]}`;
  return short(t || 'NEW SESSION', 26);
}

function headline(answer) {
  const line = String(answer || '')
    .split(/\r?\n/)
    .map((s) => s.replace(/^[#>*\-\s\d.]+/, '').replace(/[`*_]/g, '').trim())
    .find((s) => s.length > 1);
  return short(line, 70);
}

// a turn's events as they are kept: consecutive deltas merged, a Swarm's arena-only events and a CRUNCH's progress
// left out (server/session-files.js compactEvents: the journal of a running turn uses the same)
const compact = compactEvents;

function sanitizeDisplay(d = {}) {
  const info = d.info || {};
  // stage: the colour stage the typing reached (0–6); the shared battle starts from it (server/battle.js)
  const stage = Math.max(0, Math.min(6, Math.floor(Number(info.stage) || 0)));
  return {
    text: String(d.text || '').slice(0, 20000),
    // from: who sent it when it was not the user typing: 'gm' (GameMaster's task), 'notice' (GameMaster woken),
    // Keep historical sender and attachment metadata for the LOG.
    ...(d.from === 'gm' || d.from === 'notice' || d.from === 'partner' ? { from: d.from } : {}),
    ...(d.from === 'partner' ? { partner: short(d.partner, 40), files: partnerFilesView(d.files) } : {}),
    // GameMaster's notices as data (server/gm/prompts.js noticeView): the page words them in its language
    ...(d.from === 'notice' && Array.isArray(d.notices) ? { notices: noticeView(d.notices) } : {}),
    info: { power: Number(info.power) || 0, mult: Number(info.mult) || 1, lines: Number(info.lines) || 0, ...(stage ? { stage } : {}) },
    attachments: (Array.isArray(d.attachments) ? d.attachments : []).slice(0, 8).map((a) => ({
      kind: a.kind === 'image' ? 'image' : 'file',
      name: short(a.name, 120),
      lines: Number(a.lines) || 0,
      w: Number(a.w) || 0,
      h: Number(a.h) || 0,
      thumb: typeof a.thumb === 'string' && a.thumb.startsWith('data:image/') && a.thumb.length < 80000 ? a.thumb : '',
    })),
    // GameMaster's TODO items put on the prompt (web/js/gm-todo.js): id, kind, words. Its turn takes the words from the
    // TODO itself (server/gm/host.js picked); startTurn writes them here as found
    ...(Array.isArray(d.todos) && d.todos.length ? { todos: todoTags(d.todos) } : {}),
  };
}
const partnerFilesView = (list) =>
  (Array.isArray(list) ? list : [])
    .filter((f) => f && typeof f === 'object' && typeof f.path === 'string')
    .map((f) => ({ name: short(f.name, 120), path: String(f.path).slice(0, 1000), size: short(f.size, 20), kind: ['image', 'text', 'pdf'].includes(f.kind) ? f.kind : '' }));
const todoTags = (list) =>
  list
    .slice(0, 20)
    .map((x) => (x && typeof x === 'object' ? x : { id: x }))
    .filter((x) => /^t[0-9a-f]{6}$/.test(String(x.id || '')))
    .map((x) => ({ id: x.id, kind: x.kind === 'ask' ? 'ask' : 'later', text: short(x.text, 300) }));

// does the request take a gzip-compressed answer (its Accept-Encoding header)
export const acceptsGzip = (req) => !!req && !!req.headers && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));

// gzip: the body is gzip-compressed (gzipBody)
export function sseHead(res, { gzip = false } = {}) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
}
const sseLine = (ev) => `data: ${JSON.stringify(ev)}\n\n`;
export function writeSSE(res, ev) {
  if (!res.writableEnded && !res.destroyed) res.write(sseLine(ev));
}
// A stream's body, gzip-compressed (after sseHead with gzip): writeSSE, keepAlive and end() are given this in place
// of res. Every write is sent at once (Z_SYNC_FLUSH), so an event still arrives as soon as it is written. When the
// connection closes, this closes too ('close' as with res).
function gzipBody(res) {
  const z = zlib.createGzip({ level: 4, flush: zlib.constants.Z_SYNC_FLUSH });
  z.on('error', () => res.destroy());
  res.on('close', () => z.destroy());
  z.pipe(res);
  return z;
}
function keepAlive(res) {
  const hb = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': hb\n\n');
  }, 15000);
  res.on('close', () => clearInterval(hb));
}

// ── lean events: opening a long session ──────────────────────────────────
// A long turn is mostly tool input and output that the LOG does not show until a row is opened (one turn of 250 tool
// calls: about 800 KB). A page that asks for lean events (?lean=1: opening a session, an older page of it, joining a
// running turn) gets the finished work without them:
//   - a tool result's output over LEAN_OUTPUT characters: output '' and outputCut (its length). The page asks for it
//     (GET /api/sessions/:id/output) when the row is opened
//   - the preview, diff and change of an approval already decided (the LOG shows the tool and its target)
//   - in the arguments of a tool that has its result, the string values over LEAN_ARG characters that can be neither
//     the row's label (web/js/theme.js argsLabel) nor a picture's path (web/js/media.js looksLikeImage: one line,
//     under 1024 characters): cut to LEAN_ARG characters and "…"
// What is still open (a tool without its result, an approval waiting) is sent whole: the ARENA and the BOSS use it.
const LEAN_OUTPUT = 200;
const LEAN_ARG = 300;
// the tools whose file writes are noted for the outcome guard (onEvent → server/outcome.js noteWrite): Claude Code's,
// our own loop's and an ACP edit's (edit_file, delete_file, move_file: acp.js KIND_NAME), Codex's apply_patch. (Codex
// and the ACP CLIs note an edit's files again when it is allowed and when it is done: harness/codex.js, harness/acp.js)
const EDIT_TOOL_NAMES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch', 'delete_file', 'move_file']);
const labelText = (v) => typeof v === 'string' && !!v.trim() && !/^(true|false)$/i.test(v.trim());
function leanArgs(args) {
  if (typeof args !== 'string' || args.length <= LEAN_ARG) return args;
  let obj;
  try {
    obj = JSON.parse(args);
  } catch {
    return args;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return args;
  const label = LABEL_KEYS.find((k) => labelText(obj[k])) || Object.keys(obj).find((k) => labelText(obj[k]));
  let cut = false;
  for (const [k, v] of Object.entries(obj)) {
    if (k === label || typeof v !== 'string' || v.length <= LEAN_ARG || !(/[\n\r\0]/.test(v) || v.length >= 1024)) continue;
    obj[k] = `${v.slice(0, LEAN_ARG)}…`;
    cut = true;
  }
  return cut ? JSON.stringify(obj) : args;
}
export function leanEvents(events) {
  const done = new Set(); // "t:<id>" a tool call with its result, "a:<id>" an approval decided
  for (const e of events) {
    if (e.type === 'tool.result') done.add(`t:${e.id}`);
    else if (e.type === 'approval.resolved') done.add(`a:${e.id}`);
  }
  return events.map((e) => {
    switch (e.type) {
      case 'tool.result':
        return typeof e.output === 'string' && e.output.length > LEAN_OUTPUT ? { ...e, output: '', outputCut: e.output.length } : e;
      // the files a command changed: the list stays, their diffs come when the DIFF panel opens (diffs.js)
      case 'files.changed': {
        if (e.diff == null) return e;
        const { diff, ...rest } = e; // eslint-disable-line no-unused-vars
        return { ...rest, diffCut: true };
      }
      case 'tool.call': {
        if (!done.has(`t:${e.id}`)) return e;
        const args = leanArgs(e.args);
        return args === e.args ? e : { ...e, args };
      }
      case 'approval.request':
      case 'approval.auto':
      case 'approval.resolved': {
        if (e.type === 'approval.request' && !done.has(`a:${e.id}`)) return e;
        if (e.preview == null && e.diff == null && e.change == null) return e;
        const { preview, diff, change, ...rest } = e; // eslint-disable-line no-unused-vars
        return rest;
      }
      default:
        return e;
    }
  });
}
const leanTurn = (t) => ({ ...t, events: leanEvents(Array.isArray(t.events) ? t.events : []) });

// ── prompts sent while a turn runs (A: queue, B: steer) ──────────────────
const QUEUE_MAX = 3;
const queueId = () => `q${crypto.randomBytes(3).toString('hex')}`;
// a text file attached in the composer is inlined after the typed text (web/js/attachments.js buildContent)
const ATTACH_BLOCK = /<attachment[\s\S]*?<\/attachment>/g;
const typedText = (content) => contentText(content).replace(ATTACH_BLOCK, '').trim();
// (GameMaster's TODO items on it count too: a prompt of those alone is not empty)
const attachCount = (q) => {
  const shown = (q.display && Array.isArray(q.display.attachments) ? q.display.attachments.length : 0) + (q.display && Array.isArray(q.display.todos) ? q.display.todos.length : 0);
  if (shown) return shown;
  const files = (contentText(q.content).match(ATTACH_BLOCK) || []).length;
  return files + (Array.isArray(q.content) ? q.content.filter((p) => p && p.type !== 'text').length : 0);
};
// the same prompt with new typed text: the text files and images stay
function withText(content, text) {
  const body = (old) => [text, ...(String(old || '').match(ATTACH_BLOCK) || [])].join('\n\n');
  if (!Array.isArray(content)) return body(content);
  return [{ type: 'text', text: body(contentText(content)) }, ...content.filter((p) => p && p.type !== 'text')];
}
// what meta(s).queue shows of an item
const queueView = (q) => ({ id: q.id, text: String(q.text || '').slice(0, 4000), attachments: attachCount(q), createdAt: q.createdAt, ...(q.manualOnly ? { manualOnly: true } : {}) });

// run.inbox: steers for the running turn. sessions.js pushes; the runner takes them right before it shows the
// model something new (and emits steer.read with their ids); onPush is for a runner that writes them at once
export function makeInbox() {
  let items = [];
  const subs = new Set();
  return {
    push(item) {
      items.push(item);
      for (const fn of subs) {
        try {
          fn(item);
        } catch (err) {
          console.warn(`  ! steer: ${short(err && err.message, 200)}`);
        }
      }
    },
    takeNotices() {
      const out = items.filter(isNotice);
      items = items.filter((item) => !isNotice(item));
      return out;
    },
    closeNotices() {
      this.closed = true;
      for (const item of this.takeNotices()) settleSteer(item);
    },
    take({ pending = false, userOnly = false } = {}) {
      const out = items;
      if (userOnly) {
        items = out.filter(isNotice);
        return out.filter((item) => !isNotice(item));
      }
      items = [];
      // Synchronous consumers (the mock) accept at take. Transports defer
      // acceptance until the last check right before writing each item.
      if (pending) return out;
      return out.filter((item) => {
        if (!beginSteer(item)) return false;
        settleSteer(item, true);
        return true;
      });
    },
    get hasInput() {
      return items.some((item) => !isNotice(item));
    },
    get size() {
      return items.filter(waitingSteer).length;
    },
    onPush(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

// how many tool calls of a turn changed a file (GameMaster's notice says it)
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch']);
const fileChanges = (events) => (Array.isArray(events) ? events.filter((e) => e.type === 'tool.call' && FILE_TOOLS.has(e.name)).length : 0);

// one signal that aborts when any of these does (Node 16 has no AbortSignal.any)
function anySignal(signals) {
  const ac = new AbortController();
  for (const sg of signals) {
    if (!sg) continue;
    if (sg.aborted) {
      ac.abort();
      break;
    }
    sg.addEventListener('abort', () => ac.abort(), { once: true });
  }
  return ac.signal;
}

// kind: 'raid' (PARTY Ⅰ–Ⅲ), 'swarm' (🐝: no planner, the agents organise themselves, server/swarm/), or 'lab' (server/lab/);
// swarm: { agents: 2–5, models: [modelRef | null per agent] } (null: the session's model)
const ORCH_OFF = { enabled: false, authority: null, workflowId: null, kind: 'raid', swarm: null, lab: null };
const orchOf = (s) => ({ ...ORCH_OFF, ...(s.orch && typeof s.orch === 'object' ? s.orch : {}) });

// {enabled?, authority?, workflowId?, kind?, swarm?, lab?} → a clean orch setting, or a 400
function cleanOrch(cur, body) {
  if (!body || typeof body !== 'object') throw httpError(400, 'err.orch.field', { field: 'orch' });
  const out = { ...cur };
  if (body.enabled !== undefined) out.enabled = !!body.enabled;
  if (body.kind !== undefined) {
    if (!['raid', 'swarm', 'lab'].includes(body.kind)) throw httpError(400, 'err.orch.field', { field: 'kind' });
    out.kind = body.kind;
  }
  if (body.lab !== undefined) {
    const lb = body.lab;
    if (lb !== null && (typeof lb !== 'object' || Array.isArray(lb))) throw httpError(400, 'err.orch.field', { field: 'lab' });
    if (lb === null) out.lab = null;
    else {
      const models = Array.isArray(lb.models) ? lb.models.filter((m) => typeof m === 'string' && m && m.length <= 200).slice(0, 6) : [];
      const localModels = Array.isArray(lb.localModels) ? lb.localModels.filter((m) => typeof m === 'string' && m && m.length <= 200).slice(0, 6) : [];
      models.forEach(requireCurrent);
      localModels.forEach(requireCurrent);
      out.lab = {
        track: lb.track === 'optimize' ? 'optimize' : 'audit',
        ...(models.length ? { models } : {}),
        ...(localModels.length ? { localModels } : {}),
        ...(lb.evaluator && typeof lb.evaluator === 'object' && !Array.isArray(lb.evaluator) ? { evaluator: lb.evaluator } : {}),
        ...(lb.scope && typeof lb.scope === 'object' && !Array.isArray(lb.scope) ? { scope: lb.scope } : {}),
        ...(Number.isInteger(Number(lb.maxGenerations)) ? { maxGenerations: Number(lb.maxGenerations) } : {}),
        ...(Number.isInteger(Number(lb.branchWidth)) ? { branchWidth: Number(lb.branchWidth) } : {}),
        ...(Number.isFinite(Number(lb.timeLimitMin)) ? { timeLimitMin: Number(lb.timeLimitMin) } : {}),
      };
    }
  }
  if (body.swarm !== undefined) {
    const sw = body.swarm;
    if (sw !== null && (typeof sw !== 'object' || Array.isArray(sw))) throw httpError(400, 'err.orch.field', { field: 'swarm' });
    if (sw === null) out.swarm = null;
    else {
      const agents = sw.agents == null ? null : Number(sw.agents);
      if (agents != null && !(Number.isInteger(agents) && agents >= 2 && agents <= 5)) throw httpError(400, 'err.orch.field', { field: 'swarm.agents' });
      const models = sw.models == null ? [] : sw.models;
      if (!Array.isArray(models) || models.length > 5 || models.some((m) => m !== null && (typeof m !== 'string' || !m || m.length > 200))) throw httpError(400, 'err.orch.field', { field: 'swarm.models' });
      models.forEach(requireCurrent);
      out.swarm = { agents, models: models.map((m) => m || null) };
    }
  }
  if (body.authority !== undefined) {
    if (body.authority !== null && ![1, 2, 3].includes(body.authority)) throw httpError(400, 'err.orch.authority');
    out.authority = body.authority;
  }
  if (body.workflowId !== undefined) {
    if (body.workflowId !== null && !/^(project:)?[a-z0-9][a-z0-9-]{0,39}$/.test(String(body.workflowId))) throw httpError(400, 'err.orch.workflowId', { id: String(body.workflowId) });
    out.workflowId = body.workflowId;
  }
  return out;
}

const dirOk = (d) => {
  try {
    return !!d && fs.statSync(d).isDirectory();
  } catch {
    return false;
  }
};

// where equipment works: our agent loop, the mock, Claude Code (--mcp-config), Codex (-c mcp_servers…, asking
// first), Grok Build and Gemini CLI (MCP servers in their ACP session/new; they ask first), and a trial ACP agent
// whose CAPS say equip (Antigravity: server/harness/acp-list.js works). capsOf: (harness id) → its CAPS
const equipWorksFor = (model, capsOf = null) => !model || model.provider !== 'harness' || ['claude-code', 'codex', 'grok', 'gemini'].includes(model.harness) || !!(capsOf && (capsOf(model.harness) || {}).equip);

export class SessionStore {
  // runner({ messages, emit, signal, approve, workspace, model, effort }) runs one turn
  // settings: the model registry + registered workspaces (server/settings.js)
  constructor({ dir, runner, settings }) {
    this.dir = dir;
    this.runner = runner;
    this.settings = settings;
    this.notify = null; // (kind, session, extra): a phone notification (server/push.js), set by index.js
    this.equipments = null; // installed equipment (server/equipments/), set by index.js
    this.rulesDeps = null; // { config, settings, harnesses }: prohibition suggestions on a first prompt (rules-suggest.js), set by index.js
    this.bossLines = null; // the BOSS's one-line description (server/boss-line.js), set by index.js
    this.scout = null; // the skill candidates after a turn (server/skills/suggest.js), set by index.js
    this.gmNotes = new Map(); // a waiting item's id → GameMaster's lines about it (its tool boss_note), until it is answered
    this.smith = null; // the skill sessions: the draft check after a turn, the review (server/skills/smith.js), set by index.js
    this.battle = null; // the shared battle of every session (server/battle.js), set by index.js
    this.progress = null; // Cr, levels, the SHOP, STREAK, the TOOL DEX (server/progress.js), set by index.js
    this.swarm = null; // the Swarm host (server/swarm/host.js): a Swarm runs as one turn, set by index.js
    this.lab = null; // the LAB host (server/lab/host.js): a LAB run is one turn (run.kind 'lab'), set by index.js
    this.gm = null; // GameMaster (server/gm/host.js): its turns' tools, and the notices of the sessions it watches, set by index.js
    this.sessions = new Map();
    this.runs = new Map();
    this.subs = new Set();
    this.timers = new Map();
    this.writing = new Map(); // session id → its file write on its way (persist; the old form)
    // how the sessions are kept on disk (server/session-disk.js): the new form, or the old one for a session not moved yet
    this.disk = new SessionDisk({ dir, sessions: this.sessions, runs: this.runs, frozen: () => !!this.frozen });
    watchSessionsDir(dir);
    this.groups = new GroupStore({ file: path.join(path.dirname(dir), 'groups.json'), tell: (ev) => this.tell(ev), httpError });
    onRestore(this.groups.file, () => {
      this.groups.save();
      return true;
    });
    // a session's file a command changed or removed: the outcome guard puts it back from the list (server/outcome.js).
    // The session is the first name below the folder (<id>.json, or <id>/… in the new form)
    onRestore(
      this.dir,
      (abs) => {
        const s = this.sessions.get(path.relative(this.dir, abs).split(/[\\/]/)[0].replace(/\.json$/, ''));
        if (!s) return false;
        if (this.disk.is2(s)) return this.disk.restore(s, abs);
        this.save(s, true);
        return true;
      },
      { prefix: true },
    );
    this.seq = 0;
    fs.mkdirSync(dir, { recursive: true });
    this.load();
    this.sweepScratch();
    // ALWAYS is kept with the session (s.always): back in memory now, saved whenever it changes. A list read
    // again with today's rules (heads dropped or shortened) is saved back at once
    for (const s of this.sessions.values()) {
      if (!Array.isArray(s.always) || !s.always.length) continue;
      if (restoreAlways(s.id, s.always)) {
        s.always = approvalState(s.id).always;
        this.save(s, true);
      }
    }
    // the prohibitions of a request come from its session's work folder (approvals.js). GameMaster works in the user's
    // folders too: theirs apply (server/gm/host.js prohibitionFolders)
    setWorkspaceOf((scope, op) => {
      const s = this.sessions.get(scope);
      if (s && s.kind === 'gm' && this.gm) return this.gm.prohibitionFolders(s, op);
      return s ? s.workspace : null;
    });
    // GameMaster: a folder's items stop it only when the user marked them "stop GameMaster too" (stopGameMaster)
    setGameMasterOf((scope) => {
      const s = this.sessions.get(scope);
      return !!s && s.kind === 'gm';
    });
    // a skill session writes files only in its scratch folder, where its draft is (server/skills/smith.js)
    setFenceOf((scope) => {
      const s = this.sessions.get(scope);
      return s && s.kind === 'skill' ? { dirs: [scratchDirOf(s.id)], why: 'skill' } : null;
    });
    onAlwaysChange((scope) => {
      const s = this.sessions.get(scope);
      if (!s) return;
      s.always = approvalState(scope).always;
      this.save(s);
    });
  }

  // ── the scratch folder: DATA_DIR/scratch/<session id> ──────────────────
  // where the session's agent puts its temporary files (screenshots, logs). The file tools treat it like
  // the workspace (server/tools.js), and it goes with the session. Made when a turn starts.
  scratchOf(s) {
    const dir = scratchDirOf(s.id);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return null;
    }
    return dir;
  }

  // scratch folders whose session is gone (deleted while the server was down) are removed at start
  sweepScratch() {
    let names = [];
    try {
      names = fs.readdirSync(SCRATCH_ROOT);
    } catch {
      return;
    }
    for (const n of names) {
      if (!/^[0-9a-f]{12}$/.test(n) || this.sessions.has(n)) continue;
      try {
        fs.rmSync(path.join(SCRATCH_ROOT, n), { recursive: true, force: true });
      } catch {
        /* a file still open (Windows): tried again at the next start */
      }
    }
  }

  // every session from disk (server/session-disk.js load: the new form set right and the old one moved when the drive
  // has room; a turn that ran when the server stopped is an interrupted turn already in the new form)
  load() {
    for (const s of this.disk.load()) {
      try {
        if (!this.disk.is2(s) && s.running) {
          // the server stopped mid-turn: the transcript comes back, the turn doesn't. A choice card that still waited
          // ends there as aborted (else the LOG would draw it as one to answer)
          if (s.partial && Array.isArray(s.partial.events)) {
            const done = new Set(s.partial.events.filter((e) => e && e.type === 'question.resolved').map((e) => e.id));
            for (const e of s.partial.events.filter((x) => x && x.type === 'question.request' && !done.has(x.id))) s.partial.events.push({ type: 'question.resolved', id: e.id, how: 'aborted', t: s.updatedAt });
          }
          if (s.partial) s.turns.push({ ...s.partial, endedAt: s.updatedAt, outcome: 'interrupted', stats: s.partial.stats || null });
          while (s.messages.length && s.messages[s.messages.length - 1].role === 'user') s.messages.pop(); // the prompt + its reminders
          s.unseen = true;
          s.lastOutcome = 'error';
          s.lastSummary = '✗ interrupted';
          s.summaryKey = 'interrupted'; // the browser shows it in its language
        }
        s.running = null;
        s.partial = null;
        // the queue comes back as it was; nothing in it is sent until a turn ends (or you press send)
        s.queue = Array.isArray(s.queue) ? s.queue.filter((q) => q && q.id && q.content != null) : [];
        // Detach old fixed chats in memory. Do not rewrite the LOG or auto-send
        // their pending messages, even after a model switch or another restart.
        if (s.partner) {
          s.legacyWorkspace = s.partner;
          if (!retiredModel(s.modelRef)) s.modelRef = 'crunchserver/' + s.partner;
          delete s.partner;
          s.titleSource = 'user';
          s.orch = { ...ORCH_OFF };
        }
        if (!s.modelRef) s.modelRef = s.partnerWas ? 'crunchserver/' + s.partnerWas : this.settings.defaultModel;
        // Legacy RAID lever safely degrades to OFF on load while keeping past rec.orch turns readable (D1(a))
        if (s.orch && s.orch.enabled && (!s.orch.kind || s.orch.kind === 'raid')) s.orch = { ...s.orch, enabled: false };
        const retired = retiredModel(s.modelRef) || (Array.isArray(s.orch?.swarm?.models) && s.orch.swarm.models.some(retiredModel));
        for (const item of s.queue) {
          if (retired || item.display?.from === 'partner' || retiredModel(item.modelRef)) item.manualOnly = true;
        }
        // summaries saved in Japanese before the UI had two languages
        if (!s.summaryKey && s.lastSummary === '■ 中断しました') s.summaryKey = 'aborted';
        if (!s.summaryKey && /^✗ 中断: サーバー/.test(s.lastSummary || '')) s.summaryKey = 'interrupted';
        s.wsOk = dirOk(s.workspace);
        if (s.wsOk) s.branch = gitBranch(s.workspace);
        this.sessions.set(s.id, s);
        this.seq = Math.max(this.seq, s.seq || 0);
      } catch (err) {
        console.warn(`  ! skipped session ${s && s.id}: ${err.message}`);
      }
    }
  }

  get(id) {
    const s = this.sessions.get(id);
    if (!s) throw new HttpError(404, 'no such session');
    return s;
  }

  // the loot a session's last turn left to collect: only an unseen session with no turn running, and only a loot
  // worth something (a failed turn pays nothing)
  lootDueOf(s, run) {
    if (!s.unseen || run || !this.progress || typeof this.progress.lootPreview !== 'function') return null;
    try {
      const p = this.progress.lootPreview(s);
      return p && p.amount > 0 ? p : null;
    } catch {
      return null;
    }
  }

  meta(s) {
    const run = this.runs.get(s.id);
    // an open gate is the strongest "needs you": it comes before any approval. party: PARTY SELECT; rules: the
    // review of the prohibition suggestions (server/rules-suggest.js)
    const gate = run && run.gate ? run.gate.public : null;
    const gatePending = !gate
      ? null
      : run.gate.kind === 'rules'
        ? { id: gate.gateId, kind: 'rules', tool: 'rules', target: `${(gate.candidates || []).length} candidates`, count: (gate.candidates || []).length, risk: 'low', at: run.gate.at || run.startedAt }
        : { id: gate.gateId, kind: 'party', tool: 'party', target: `${(gate.tasks || []).length} slots`, risk: 'low', at: run.gate.at || run.startedAt };
    // a skill session's "install?" (server/skills/smith.js): it waits for the user like a gate, with no turn running
    const review = !run && s.kind === 'skill' && s.skill && s.skill.state === 'review' && s.skill.review ? { id: s.skill.review.id, kind: 'skill', tool: 'skill', target: s.skill.name, count: s.skill.review.problems || 0, risk: 'low', at: s.skill.review.at } : null;
    // the AI's choice cards (server/questions.js): answered in the LOG, never from a card of another session
    const questions = run ? pendingQuestions(s.id).map((q) => ({ id: q.id, kind: 'question', tool: 'question', target: short(q.target, 60), targetLong: short(q.target, 240), risk: 'low', at: q.at })) : [];
    const pending = gatePending || (run && run.pending.size ? [...run.pending.values()][0] : null) || questions[0] || review;
    // everything that waits for an answer, oldest first (the cards of other sessions and the BOSS QUEUE)
    // (GameMaster's lines about an item, boss_note: on the item, for its card in GameMaster's chat and the BOSS itself)
    const noted = (p) => (p && this.gmNotes.has(p.id) ? { ...p, gmNote: this.gmNotes.get(p.id) } : p);
    // GameMaster's deferred approvals (server/gm/host.js defer): cards with no turn behind them. They wait for the user
    // (its chat, its TODO, the cards of other sessions, the BOSS QUEUE) but do not make it "blocked": it works on
    const deferred = s.kind === 'gm' && this.gm && typeof this.gm.deferredPendings === 'function' ? this.gm.deferredPendings() : [];
    const pendings = [...(run ? [...(gatePending ? [gatePending] : []), ...run.pending.values(), ...questions] : review ? [review] : []), ...deferred].sort((a, b) => (a.at || 0) - (b.at || 0)).map(noted);
    const state = run ? (pending ? 'blocked' : 'working') : review ? 'blocked' : s.unseen ? (s.lastOutcome === 'error' ? 'error' : 'done') : 'idle';
    const last = s.turns[s.turns.length - 1];
    const model = this.settings.resolve(s.modelRef);
    return {
      id: s.id,
      workspace: s.workspace || null,
      folder: s.workspace ? path.basename(s.workspace) || s.workspace : '?',
      branch: s.branch || '',
      wsMissing: !s.wsOk,
      modelRef: s.modelRef,
      modelLabel: model ? model.label : `${s.modelRef || '?'} ✗`,
      modelReady: !!(model && model.ready),
      modelReason: !model ? 'unknown' : model.ready ? '' : model.reason || (model.provider === 'openai' ? 'noKey' : ''),
      modelHarness: model && model.provider === 'harness' ? model.providerLabel : null,
      modelVision: !!(model && model.vision),
      efforts: model ? model.efforts : null,
      effort: s.effort || null,
      permission: PERMISSION_MODES.includes(s.permission) ? s.permission : 'ask',
      seq: s.seq,
      title: s.title,
      titleSource: s.titleSource,
      sigil: s.sigil,
      hue: s.hue,
      preview: s.preview || '',
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      archived: !!s.archived,
      group: s.kind !== 'gm' && s.group && this.groups.has(s.group) ? s.group : null,
      state,
      unseen: !!s.unseen,
      turns: s.turns.length,
      activity: run ? run.activity : s.lastSummary || '',
      summaryKey: run ? null : s.summaryKey || null,
      phase: run ? run.phase : null,
      pending,
      pendings,
      pendingCount: run ? run.pending.size + (gate ? 1 : 0) + questions.length : review ? 1 : 0,
      startedAt: run ? run.startedAt : null,
      lastTurn: last ? { id: last.id, outcome: last.outcome, stats: last.stats || null, endedAt: last.endedAt } : null,
      // its last turn ended unwatched and its loot is still to collect (PATCH seen): what that pays now
      // (server/progress.js lootPreview; GameMaster's chat shows it as a LOOT card, web/js/gm-cards.js)
      lootDue: this.lootDueOf(s, run),
      always: approvalState(s.id).always,
      orch: orchOf(s),
      equipments: this.equippedOf(s),
      equipWorks: equipWorksFor(model, (id) => this.harnessCaps(id)),
      equipWeight: this.equipWeight(s),
      runKind: run ? run.kind || 'turn' : null,
      running: run ? { turnId: run.turnId, startedAt: run.startedAt, origin: run.origin || null } : null,
      heroWork: heroWork(s, run, state, this.swarm),
      // a running RAID, Swarm or LAB in numbers (server/gm/party.js: the same counts as GameMaster's party_read; its TODO's
      // "running" line, web/js/gm-todo.js)
      ...((p) => (p ? { party: p } : {}))(run && (run.kind === 'orch' || run.kind === 'swarm' || run.kind === 'lab') ? partyProgress(this, s, run) : null),
      kind: s.kind || 'chat',
      ...(s.kind === 'review' ? { review: reviewView(s) } : {}),
      // GameMaster (server/gm/host.js): on its own session, its state (shown, wake, held notices); on the others,
      // whether it made them (gmBy) or watches them
      ...(s.kind === 'gm' && this.gm ? { gm: this.gm.view() } : {}),
      ...(s.gmBy ? { gmBy: { at: s.gmBy.at } } : {}),
      ...(this.gm && s.kind !== 'gm' && this.gm.watching(s.id) ? { gmWatched: true } : {}),
      character: s.character || null,
      // a skill session: the session it was started from, and its skill (server/skills/smith.js view)
      parent: s.parent || null,
      skill: s.kind === 'skill' && this.smith ? this.smith.view(s) : null,
      // A: the prompts waiting for the next turns; B: can words reach the AI mid-turn. While a turn runs, that
      // turn decides (a RAID turn has no inbox); otherwise the model does
      queue: (Array.isArray(s.queue) ? s.queue : []).map(queueView),
      // the queue stopped sending by itself: a turn from it failed without a word (finish). Cleared by the next
      // turn sent another way
      queueHold: s.queueHold ? { at: s.queueHold.at, error: s.queueHold.error || '' } : null,
      canSteer: s.kind !== 'character' && s.kind !== 'review' && (run ? !!run.inbox || this.deskOpen(s, run) || this.boardOpen(s, run) || this.labOpen(s, run) : this.steerable(model)),
      // what TELL NOW does: steer (words for the running turn), desk (a question to the session's agent while a
      // RAID works: askDesk), board (a message on a Swarm's board: "@B …" for B, server/swarm/host.js post), or
      // lab (a steering note injected into the next generation's Problem Swarm / Diverge prompt, server/lab/host.js note)
      steerKind: run && run.kind === 'orch' ? 'desk' : run && run.kind === 'swarm' ? 'board' : run && run.kind === 'lab' ? 'lab' : 'steer',
      rewinds: Array.isArray(s.rewinds) ? s.rewinds.slice(-15) : [],
      rewindSeq: s.rewindSeq || 0,
    };
  }

  // can a turn with this model read a steer: our loop and the mock can; a harness only when its CAPS say steer: true
  steerable(model) {
    if (!model) return false;
    if (model.provider !== 'harness') return true;
    const caps = this.settings.harness && this.settings.harness.caps ? this.settings.harness.caps(model.harness) : null;
    return !!(caps && caps.steer);
  }

  // a harness's CAPS (server/harness/index.js caps), or null
  harnessCaps(id) {
    return this.settings.harness && this.settings.harness.caps ? this.settings.harness.caps(id) : null;
  }

  list() {
    return [...this.sessions.values()].map((s) => this.meta(s)).sort((a, b) => a.seq - b.seq);
  }

  // last: only the newest N turns (opening a long session); turnsFrom = the index of the first one sent, so the
  // browser can ask for the ones before it (turns()) as you scroll up. Without last, every turn. lean: the turns'
  // events without what the LOG shows only when a row is opened (leanEvents)
  detail(id, { last = 0, lean = false } = {}) {
    const s = this.get(id);
    const run = this.runs.get(id);
    const from = last > 0 ? Math.max(0, s.turns.length - last) : 0;
    // (the turns sent, whole: a stored turn's events are read now, through the cache)
    const turns = (from ? s.turns.slice(from) : s.turns).map((t) => this.turnOf(s, t));
    return {
      session: this.meta(s),
      turns: lean ? turns.map(leanTurn) : turns,
      turnsFrom: from,
      turnsTotal: s.turns.length,
      run: run ? { turnId: run.turnId, startedAt: run.startedAt, display: run.display, model: run.model, effort: run.effort, kind: run.kind || 'turn', origin: run.origin || null, ...(run.lane ? { lane: run.lane } : {}) } : null,
    };
  }

  // older turns: the `limit` turns just before index `before` (turns are only ever appended, so indexes stay put)
  turns(id, { before = 0, limit = 8, lean = false } = {}) {
    const s = this.get(id);
    const end = Math.max(0, Math.min(s.turns.length, before | 0));
    const from = Math.max(0, end - Math.max(1, Math.min(50, limit | 0)));
    const turns = s.turns.slice(from, end).map((t) => this.turnOf(s, t));
    return { turns: lean ? turns.map(leanTurn) : turns, from };
  }

  // one tool result's output, left out of lean events (the page asks when its row is opened): from a stored turn, or
  // from the running one
  output(id, turnId, toolId) {
    const s = this.get(id);
    const run = this.runs.get(id);
    const rec = run && run.turnId === turnId ? run : this.turnOf(s, s.turns.find((t) => t.id === turnId));
    const ev = rec && Array.isArray(rec.events) ? rec.events.find((e) => e.type === 'tool.result' && e.id === toolId) : null;
    if (!ev) throw new HttpError(404, 'no such tool result');
    return { output: typeof ev.output === 'string' ? ev.output : '' };
  }

  // the file change one tool call made, as lines (server/diffs.js): the page's DIFF panel asks when it opens
  diff(id, turnId, toolId) {
    const s = this.get(id);
    const run = this.runs.get(id);
    const rec = run && run.turnId === turnId ? run : this.turnOf(s, s.turns.find((t) => t.id === turnId));
    const got = rec ? toolDiff(rec.events, toolId) : null;
    if (!got) throw new HttpError(404, 'no file change for this tool call');
    return got;
  }

  // the equipment ids a session wears that are still installed
  equippedOf(s) {
    const list = Array.isArray(s.equipments) ? s.equipments : [];
    return this.equipments ? list.filter((id) => this.equipments.items.has(id)) : [];
  }

  equipWeight(s) {
    const kit = this.equipments ? this.equipments.kit(this.equippedOf(s)) : null;
    return kit ? kit.weight : 0;
  }

  // what the model reads in this session (GRIMOIRE): system prompt, tools, AGENTS.md, environment
  context(id, { uiLang = 'ja' } = {}) {
    const s = this.get(id);
    if (!dirOk(s.workspace)) throw httpError(409, 'err.workFolderNotFound', { path: s.workspace });
    const replyLang = resolveReplyLang(this.settings.replyLang, uiLang);
    const equip = this.equipments ? this.equipments.kit(this.equippedOf(s), { workspace: s.workspace }) : null;
    const scratch = scratchDirOf(s.id); // (shown as it will be; made when a turn starts)
    const model = this.settings.resolve(s.modelRef);
    // as a turn gets it: the rules for a session whose commands the outcome guard looks at (startTurn: our own loop,
    // Claude Code, Codex and the ACP CLIs; not GameMaster)
    const watched = watchedSession(s, model);
    const base = inspect({ workspace: s.workspace, messages: s.messages, replyLang, permission: s.permission || 'ask', equip, scratch, watched });
    if (!model || model.provider !== 'harness') return base;
    const appended = [...scratchRules(scratch), '', ...editRules(undefined, { watched, harness: model.harness }), '', ...prohibitionRules(promptMaterial(s.workspace)), '', ...replyRules(replyLang)].join('\n');
    return { ...base, harness: { id: model.harness, label: model.providerLabel, session: (s.harnessSessions || {})[model.harness] || null }, system: { text: appended, tokens: estimateTokens(appended) } };
  }

  // Prepare the reminder without consuming it. Only the harness knows whether it sent a regular prompt:
  // even a typed /compact can become a regular prompt when GameMaster puts reports before it.
  harnessNotice(s, model, caps) {
    const { raidNote, blockedNotes } = s;
    const parts = [];
    if (raidNote?.text) parts.push(raidNote.text);
    if (Array.isArray(blockedNotes) && blockedNotes.length) {
      parts.push(['Last turn, Crunch Code stopped these actions because they match prohibitions:', ...blockedNotes.map((r) => `- ${r}`)].join('\n'));
    }
    // Codex refreshes developer instructions on compaction. A regular resume needs a reminder of changed rules.
    const pm = caps?.instructionsEachTurn === false ? promptMaterial(s.workspace) : null;
    if (!pm && !parts.length) return '';
    if (pm && s.harnessSessions?.[model.harness] && s.harnessRules?.[model.harness] !== pm.key) parts.push(prohibitionRules(pm).join('\n'));
    const rulesApplied = () => {
      if (pm) s.harnessRules = { ...s.harnessRules, [model.harness]: pm.key };
    };
    return {
      text: parts.join('\n\n'),
      rulesApplied,
      sent() {
        // Leave anything that arrived while the harness was starting for the next prompt.
        if (raidNote?.text && s.raidNote === raidNote) s.raidNote = null;
        if (blockedNotes?.length && s.blockedNotes === blockedNotes) s.blockedNotes = [];
        rulesApplied();
      },
    };
  }

  // workspace / model default to the last ones used (picking a model makes it the default)
  // a character session (GUILD → CHARACTERS): its turns are studio actions (server/characters/studio.js)
  createCharacterSession({ characterId, dir, title }) {
    const s = this.create({ title, workspace: dir, register: false });
    s.kind = 'character';
    s.character = characterId;
    s.sigil = '🎨';
    s.permission = 'ask';
    this.save(s, true);
    this.broadcast(s);
    return s;
  }

  // GM temporary Audit / Review session (server/gm/review-session.js): READ ONLY fixed, managed only by gm_review
  createReviewSession({ title, workspace, modelRef, gmModelRef = '', maxRounds = REVIEW_DEFAULT_MAX_ROUNDS } = {}) {
    const s = this.create({
      title: title || 'Audit Review',
      workspace,
      modelRef,
      permission: 'read',
      register: false,
      quiet: true,
      kind: 'review',
    });
    const now = Date.now();
    s.kind = 'review';
    s.permission = 'read';
    s.sigil = '🔍';
    s.review = {
      state: 'active',
      round: 1,
      maxRounds,
      startedAt: now,
      closedAt: null,
      verdict: null,
      summary: '',
      gmModelRef: String(gmModelRef || ''),
      reviewerModelRef: s.modelRef,
      targetFolder: s.workspace,
    };
    this.save(s, true);
    this.broadcast(s);
    return s;
  }

  // kind 'gm': GameMaster (server/gm/host.js start; never from POST /api/sessions). quiet: the user's defaults (the
  // last folder, model and permission) stay as they are (a session GameMaster makes)
  create({ title, workspace, modelRef, effort, permission, orch, register = true, kind = null, quiet = false, group = null, groupName = null } = {}) {
    requireCurrent(modelRef);
    const orchSet = orch && kind !== 'gm' && kind !== 'review' ? cleanOrch(ORCH_OFF, orch) : { ...ORCH_OFF };
    const ws = workspace ? (register && !quiet ? this.settings.addWorkspace(workspace, { last: true }) : path.resolve(workspace)) : this.settings.lastWorkspace;
    if (!dirOk(ws)) throw httpError(400, 'err.folderNotFound', { path: ws });
    let groupId = null;
    if (kind !== 'gm' && kind !== 'review') {
      if (typeof groupName === 'string' && groupName.trim()) {
        const g = this.groups.ensure(groupName);
        groupId = g ? g.id : null;
      } else if (typeof group === 'string' && group.trim()) {
        if (!this.groups.has(group.trim())) throw httpError(400, 'err.group.notFound');
        groupId = group.trim();
      }
    }
    const picked = modelRef && this.settings.resolve(modelRef) ? modelRef : null;
    if (picked && !quiet) this.settings.setDefaultModel(picked, effort);
    if (PERMISSION_MODES.includes(permission) && !quiet) this.settings.setDefaultPermission(permission); // FULL is not remembered
    const ref = picked || this.settings.defaultModel;
    requireCurrent(ref);
    this.seq++;
    const now = Date.now();
    const s = {
      v: 1,
      id: crypto.randomBytes(6).toString('hex'),
      seq: this.seq,
      title: title ? short(title, 40) : 'NEW SESSION',
      titleSource: title ? 'user' : 'auto',
      sigil: FALLBACK_SIGILS[this.seq % FALLBACK_SIGILS.length],
      // golden-angle hues: neighbouring tabs never share a colour
      hue: Math.round((300 + this.seq * 137.508) % 360),
      preview: '',
      workspace: ws,
      wsOk: true,
      branch: gitBranch(ws),
      modelRef: ref,
      effort: effort || (ref === this.settings.defaultModel ? this.settings.defaultEffort : null),
      permission: PERMISSION_MODES.includes(permission) ? permission : this.settings.defaultPermission,
      orch: orchSet,
      equipments: this.equipments ? this.equipments.defaults() : [],
      createdAt: now,
      updatedAt: now,
      archived: false,
      group: groupId,
      unseen: false,
      lastOutcome: null,
      lastSummary: '',
      messages: [],
      turns: [],
      running: null,
      partial: null,
    };
    if (kind === 'gm') s.kind = 'gm';
    if (kind === 'review') {
      s.kind = 'review';
      s.permission = 'read';
    }
    this.sessions.set(s.id, s);
    this.save(s, true);
    this.broadcast(s);
    return s;
  }

  // quiet: the user's default model and permission stay (a change GameMaster makes, server/gm/tools.js)
  patch(id, body = {}) {
    const s = this.get(id);
    const quiet = body.quiet === true;
    requireCurrent(body.modelRef);
    // GameMaster (server/gm/host.js): never archived, its permission is edit or full, no PARTY, its folder is fixed
    if (s.kind === 'gm') {
      if (body.archived === true) throw httpError(409, 'err.gm.archive');
      if (typeof body.permission === 'string' && !['edit', 'full'].includes(body.permission)) throw httpError(400, 'err.gm.permission');
      if (body.orch !== undefined) throw httpError(400, 'err.gm.party');
      if (body.workspace !== undefined) throw httpError(400, 'err.gm.folder');
      if ((body.group !== undefined && body.group !== null && body.group !== '') || (typeof body.groupName === 'string' && body.groupName.trim())) throw httpError(400, 'err.gm.group');
      if (body.gmWatched !== undefined) throw httpError(400, 'err.gm.watch');
    }
    if (s.kind === 'review') {
      if (typeof body.permission === 'string' && body.permission !== 'read') throw httpError(409, 'err.review.readOnly');
      if (body.orch !== undefined && body.orch && body.orch.enabled === true) throw httpError(409, 'err.review.readOnly');
      delete body.orch;
    }
    if (typeof body.title === 'string') {
      const t = short(body.title, 40);
      if (t) {
        s.title = t;
        s.titleSource = 'user';
      }
    }
    if (typeof body.sigil === 'string' && body.sigil.trim()) s.sigil = Array.from(body.sigil.trim()).slice(0, 2).join('');
    if (typeof body.archived === 'boolean') {
      if (body.archived && this.runs.has(id)) throw httpError(409, 'err.archiveRunning');
      s.archived = body.archived;
      if (s.archived) this.gm?.unobserve(id);
    }
    if (body.gmWatched !== undefined) {
      if (typeof body.gmWatched !== 'boolean') throw httpError(400, 'err.gm.watchValue');
      if (!this.gm) throw httpError(409, 'err.gm.none');
      if (body.gmWatched && s.archived) throw httpError(409, 'err.gm.watchArchived');
      this.gm.watch(s.id, body.gmWatched, { broadcast: false });
    }
    if (body.groupName !== undefined) {
      if (typeof body.groupName === 'string' && body.groupName.trim()) {
        const g = this.groups.ensure(body.groupName);
        s.group = g ? g.id : null;
      } else {
        s.group = null;
      }
    } else if (body.group !== undefined) {
      if (body.group === null || body.group === '') {
        s.group = null;
      } else if (typeof body.group === 'string' && this.groups.has(body.group.trim())) {
        s.group = body.group.trim();
      } else {
        throw httpError(400, 'err.group.notFound');
      }
    }
    // seen: a turn that ended while nobody watched it pays its loot now, once (server/progress.js collect)
    let loot = null;
    if (body.seen === true) {
      s.unseen = false;
      if (this.progress && !this.runs.has(id)) loot = this.progress.collect(s);
    }
    if (typeof body.modelRef === 'string') {
      const m = this.settings.resolve(body.modelRef);
      if (!m) throw httpError(400, 'err.modelUnknown', { ref: body.modelRef });
      s.modelRef = body.modelRef;
      searchHost(this).changed(s);
      s.effort = m.efforts && m.efforts.includes(body.effort) ? body.effort : null;
      if (!quiet) this.settings.setDefaultModel(s.modelRef, s.effort);
    } else if (body.effort !== undefined) {
      const m = this.settings.resolve(s.modelRef);
      s.effort = m && m.efforts && m.efforts.includes(body.effort) ? body.effort : null;
      if (!quiet) this.settings.setDefaultModel(s.modelRef, s.effort);
    }
    if (typeof body.workspace === 'string') {
      // a session's folder is fixed once it has worked there; it can be set while empty or re-pointed if the folder vanished
      if (this.runs.has(id)) throw httpError(409, 'err.folderWhileRunning');
      if (s.turns.length && s.wsOk) throw httpError(409, 'err.folderFixed');
      let ws;
      try {
        ws = this.settings.addWorkspace(body.workspace, { last: true });
      } catch (err) {
        throw new HttpError(400, err.message, err.key, err.vars);
      }
      s.workspace = ws;
      s.wsOk = true;
      s.branch = gitBranch(ws);
    }
    if (body.turnStats && typeof body.turnStats === 'object') {
      const t = s.turns.find((x) => x.id === body.turnStats.turnId);
      if (t) {
        t.clientStats = { rank: short(body.turnStats.rank, 2), dopa: Number(body.turnStats.dopa) || 0, ttft: Number(body.turnStats.ttft) || null };
        this.turnChanged(s, t, ['clientStats']);
      }
    }
    if (typeof body.revokeAlways === 'string') revokeAlways(id, body.revokeAlways);
    if (body.orch !== undefined) s.orch = cleanOrch(orchOf(s), body.orch);
    if (body.equipments !== undefined) {
      // what to wear from the next turn (the AI is told what changed then); unknown ids are dropped
      if (!Array.isArray(body.equipments)) throw httpError(400, 'err.equip.list');
      const have = this.equipments ? this.equipments.items : new Map();
      s.equipments = [...new Set(body.equipments.filter((x) => typeof x === 'string' && have.has(x)))].slice(0, 8);
    }
    if (typeof body.permission === 'string') {
      if (!PERMISSION_MODES.includes(body.permission)) throw httpError(400, 'err.permission');
      s.permission = body.permission;
      searchHost(this).changed(s);
      if (!quiet) this.settings.setDefaultPermission(body.permission); // FULL is not remembered
      applyMode(id, body.permission); // a waiting boss that the new mode decides is answered now
    }
    this.save(s);
    this.broadcast(s);
    return loot ? { ...this.meta(s), loot } : this.meta(s);
  }

  // delete a group and move all its sessions (archived too) out of the group without deleting them
  removeGroup(id) {
    this.groups.remove(id);
    for (const s of this.sessions.values()) {
      if (s.group !== id) continue;
      s.group = null;
      this.save(s, true);
      this.broadcast(s);
    }
  }

  // a stored turn by its id (the session id is its first part): server/progress.js pays a turn's result from it
  findTurn(turnId) {
    const s = this.sessions.get(String(turnId || '').split('-')[0]);
    if (!s) return null;
    for (let i = s.turns.length - 1; i >= 0; i--) if (s.turns[i].id === turnId) return { s, rec: s.turns[i] };
    return null;
  }

  remove(id) {
    const s = this.get(id);
    if (s.kind === 'gm') throw httpError(409, 'err.gm.delete');
    if (this.runs.has(id)) throw httpError(409, 'err.deleteRunning');
    searchHost(this).forget(id);
    this.gm?.unobserve(id);
    this.sessions.delete(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    forgetScope(id);
    forgetQuestions(id);
    if (this.disk.is2(s)) this.disk.removed(s); // its head, then its folder
    else {
      try {
        fs.unlinkSync(path.join(this.dir, `${s.id}.json`));
      } catch {
        /* already gone */
      }
    }
    try {
      fs.rmSync(scratchDirOf(s.id), { recursive: true, force: true }); // its scratch folder goes with it
    } catch {
      /* a file still open (Windows): left for the sweep at the next start */
    }
    for (const res of this.subs) writeSSE(res, { type: 'session.removed', id });
    // a skill session that was still making its candidate: the candidate is open again (server/skills/smith.js)
    if (this.smith && s.kind === 'skill') {
      try {
        this.smith.removed(s);
      } catch {
        /* the candidate stays as it was */
      }
    }
    // cancel any active pipeline workflow runs tied to this session
    if (this.workflows && typeof this.workflows.cancelForSession === 'function') {
      try {
        this.workflows.cancelForSession(s.id);
      } catch {
        /* best effort */
      }
    }
  }

  // ── turns ──────────────────────────────────────────────────────────────
  // uiLang: the requester's UI language, for the default AI reply language
  // mode: 'orchestrate' | 'normal'; by default the session's orchestrator setting decides
  // origin: 'queue' for a prompt sent while a turn was running (A / B): the browser goes on with the battle it has
  // auto: sent by the queue itself (sendNext). Any other start (a turn you send, SEND NOW, a prompt queued while
  // nothing runs) lets the queue send by itself again (s.queueHold)
  // Wait briefly when a session's harness is still running its initial status probe after boot,
  // so sending right after server restart does not fail prematurely with err.harnessChecking.
  async ensureModelReady(id, timeoutMs = 5000) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (retiredModel(s.modelRef)) return;
    const model = this.settings.resolve(s.modelRef) || this.settings.resolve(this.settings.defaultModel);
    if (!model || model.ready || model.provider !== 'harness' || model.reason !== 'checking') return;
    if (this.settings.harness && typeof this.settings.harness.waitProbe === 'function') {
      await this.settings.harness.waitProbe(model.harness, timeoutMs);
    }
  }

  // a LAB run (server/lab/host.js): the request is checked (goal, track, an approved Scope Contract, models), then it
  // starts as one turn whose prompt is the goal. → { turnId } like startTurn; a refused request throws its LabError
  startLab(id, body, opts = {}) {
    const s = this.get(id);
    if (!this.lab) throw httpError(503, 'err.lab.unavailable');
    if (this.runs.has(id)) throw httpError(409, 'err.turnRunning');
    const spec = this.lab.prepare(s, body || {});
    const text = `LAB (${spec.contract.track}): ${spec.goal}`;
    return this.startTurn(id, { content: spec.goal, display: { text } }, { ...opts, lab: spec });
  }

  startTurn(id, { content, display, mode, character } = {}, { uiLang = 'ja', origin = null, auto = false, swarmResume = null, permission = null, modelRef = null, receipt, lab = null } = {}) {
    const s = this.get(id);
    if (this.frozen) throw httpError(503, 'err.restart.busy'); // (the server hands over to its restart)
    requireCurrent(s.modelRef);
    requireCurrent(modelRef);
    if (Array.isArray(swarmResume?.record?.models)) swarmResume.record.models.forEach(requireCurrent);
    if (mode === 'swarm' || (mode !== 'normal' && mode !== 'orchestrate' && s.orch?.enabled && s.orch.kind === 'swarm')) {
      if (Array.isArray(s.orch?.swarm?.models)) s.orch.swarm.models.forEach(requireCurrent);
    }
    if (this.runs.has(id)) throw httpError(409, 'err.turnRunning');
    if (s.kind === 'character') return this.startStudioTurn(s, { content, display, character }, { uiLang });
    if (s.kind === 'review') {
      if (origin !== 'gm-review') throw httpError(409, 'err.review.readOnly');
      s.permission = 'read';
    }
    // Turn-level permission override can only narrow (never escalate) the session's live permission.
    const PERM_RANK = { read: 0, ask: 1, edit: 2, full: 3 };
    const permCap = permission && Object.prototype.hasOwnProperty.call(PERM_RANK, permission) ? permission : null;
    const turnPerm = () => {
      const live = Object.prototype.hasOwnProperty.call(PERM_RANK, s.permission) ? s.permission : 'ask';
      if (!permCap) return live;
      return PERM_RANK[permCap] < PERM_RANK[live] ? permCap : live;
    };
    if (content == null || (typeof content !== 'string' && !Array.isArray(content))) throw new HttpError(400, 'content must be a string or an array of parts');
    const isGm = s.kind === 'gm' && !!this.gm;
    // /compact in a session (not GameMaster's, not a skill session): for our own loop and the mock, CRUNCH every earlier
    // turn into one summary at once, with no model answer (server/crunch.js crunchSession). A harness gets it as typed
    // (Claude Code compacts its own conversation; its CRUNCH line comes from server/harness/claude.js)
    const compactAsk = !swarmResume && !lab && s.kind !== 'skill' && !isGm ? compactCommand(content) : null;
    // the backstage setting, for the model that writes a CRUNCH summary (server/crunch.js)
    if (this.rulesDeps) crunchDeps(this.rulesDeps);
    // (its TODO items the user put on the prompt: their words from the TODO, in front of the prompt and on the LOG's row)
    const picks = isGm && origin !== 'notice' ? this.gm.picked(display) : null;
    if (isGm) this.gm.ensureFolder();
    s.wsOk = dirOk(s.workspace);
    if (!s.wsOk) throw httpError(409, 'err.workFolderPickAgain', { path: s.workspace });
    let model;
    if (modelRef) {
      model = this.settings.resolve(modelRef);
      if (!model) throw new HttpError(400, `Unknown modelRef "${modelRef}"`);
      const baseModel = this.settings.resolve(s.modelRef);
      if (baseModel && (model.provider === 'harness' || baseModel.provider === 'harness')) {
        if (model.provider !== baseModel.provider || model.harness !== baseModel.harness) {
          throw new HttpError(400, `Turn modelRef "${modelRef}" uses a different harness than session model "${s.modelRef}"`);
        }
      }
    } else {
      model = this.settings.resolve(swarmResume ? swarmResume.record.models[0] : s.modelRef);
      if (!model) {
        requireCurrent(this.settings.defaultModel);
        s.modelRef = this.settings.defaultModel;
        model = this.settings.resolve(s.modelRef);
      }
    }
    if (!model.ready && model.provider === 'harness') throw httpError(400, model.reason === 'notInstalled' ? 'err.harnessNotInstalled' : model.reason === 'checking' ? 'err.harnessChecking' : 'err.harnessNotLoggedIn', { harness: model.providerLabel });
    if (!model.ready) throw httpError(400, 'err.noKey', { provider: model.providerLabel });
    s.branch = gitBranch(s.workspace);
    const effort = model.efforts && model.efforts.includes(s.effort) ? s.effort : null;
    const now = Date.now();
    const disp = sanitizeDisplay(display);
    if (picks && picks.length) disp.todos = this.gm.pickView(picks);
    else delete disp.todos;
    if (s.titleSource === 'auto' && s.turns.length === 0) {
      const names = disp.attachments.map((a) => a.name);
      s.title = autoTitle(disp.text, names);
      s.sigil = pickSigil(`${disp.text} ${names.join(' ')}`, s.seq);
      s.preview = short(disp.text, 200);
    }
    s.archived = false;
    s.unseen = false;
    // a skill called by name (/<name>, the input's slash menu): the words this AI gets for it (server/skills/command.js;
    // Codex also gets it as an input item of its own: run.skillCall). The LOG keeps what was typed (display)
    const typed = content;
    const hCaps = model.provider === 'harness' && this.settings.harness && this.settings.harness.caps ? this.settings.harness.caps(model.harness) : null;
    const manual = compactAsk && model.provider !== 'harness' ? compactAsk : null;
    const reviewAsk = !swarmResume && !lab && s.kind !== 'skill' && !isGm ? reviewCommand(content) : null;
    const harnessSlash = model.provider === 'harness' && ((compactAsk && ['claude-code', 'codex', 'antigravity'].includes(model.harness)) || (reviewAsk && (model.harness === 'claude-code' || model.harness === 'codex')));
    const asked = s.kind === 'skill' || isGm || manual || harnessSlash || lab ? { content, call: null } : skillPrompt(content, { workspace: s.workspace, caps: model.provider === 'harness' ? (hCaps && hCaps.skills) || 'text' : 'tool' });
    content = asked.content;
    const mark = s.messages.length;
    // a harness reads its own instruction files (CLAUDE.md / AGENTS.md); ours are for our agent loop
    // the equipment: our agent loop, the mock and every harness wear it (equipWorksFor); only our loop reads the
    // listing reminder (the harnesses see the MCP tools themselves)
    const kit = equipWorksFor(model, (id) => this.harnessCaps(id)) && this.equipments ? this.equipments.kit(this.equippedOf(s), { workspace: s.workspace }) : null;
    // the reminders our loop reads (AGENTS.md, the rules and prohibitions, date / branch) and the prompt. The first
    // prompt of a new session waits for the prohibition suggestions first (server/rules-suggest.js), so the items
    // the user adds there are in the reminders of this very turn
    let ctxEvent = null;
    const prompt = { role: 'user', content };
    const addContext = () => {
      const ctx = model.provider === 'harness' ? { add: [], event: null } : contextUpdate(s.messages, s.workspace, new Date(), kit);
      // GameMaster on our loop: its rules once per conversation, as a reminder (a harness gets them as system text)
      const gmRulesMsg = isGm && model.provider !== 'harness' && !s.messages.some((m) => m._kind === 'gm-rules') ? [{ role: 'user', _kind: 'gm-rules', content: reminder(gmRules({ tools: 'direct', folders: userFolders(this.settings) })) }] : [];
      // its instructions.md (the user's standing rules, server/gm/host.js instructions): again whenever the file is not
      // what the newest of these reminders says (changed, back to an older text, or emptied / removed)
      const instr = isGm && model.provider !== 'harness' ? this.gm.instructions() : '';
      const instrKey = instr ? crypto.createHash('sha256').update(instr).digest('hex').slice(0, 16) : '';
      const lastInstr = isGm ? [...s.messages].reverse().find((m) => m._kind === 'gm-instructions') : null;
      const instrNow = isGm && model.provider !== 'harness' && (lastInstr ? lastInstr._key !== instrKey : !!instr);
      const instrMsg = instrNow ? [{ role: 'user', _kind: 'gm-instructions', _key: instrKey, content: reminder(instr ? instructionsText(instr) : INSTR_GONE) }] : [];
      s.messages.push(...ctx.add, ...gmRulesMsg, ...instrMsg, prompt);
      ctxEvent = ctx.event;
    };
    // (a skill session starts from words the server wrote: no prohibition suggestions there)
    // /compact puts nothing in the conversation: neither its words nor reminders
    const rulesFirst = !manual && s.turns.length === 0 && !!this.rulesDeps && s.kind !== 'skill' && s.kind !== 'review';
    if (!rulesFirst && !manual) addContext();
    const run = {
      mark,
      turnId: `${s.id}-${s.turns.length + 1}-${now.toString(36)}`,
      startedAt: now,
      display: disp,
      events: [],
      listeners: new Set(),
      ac: new AbortController(),
      model: { ref: model.ref, label: model.label },
      effort,
      pending: new Map(),
      phase: 'prefill',
      activity: '⛏ PREFILL…',
      tokOut: 0,
      tokThink: 0,
      tools: 0,
      raid: null,
      answer: '',
      error: null,
      newMessages: null,
      lastBroadcast: 0,
      bcTimer: null,
      kind: 'turn',
      gate: null,
      orch: null,
      uiLang, // the language of the page that sent it (the BOSS's one-line description is written in it)
      searchMode: turnPerm, // also cap the local panel before the runner and during turns without AI tools
      origin: origin === 'queue' || origin === 'notice' ? origin : null,
      inbox: null, // B: steers for this turn, when it can read them (set below, before the first broadcast)
    };
    // a Swarm (🐝): mode 'swarm', or the session's PARTY setting on SWARM (server/swarm/host.js)
    // (GameMaster's turns are never a RAID or a Swarm: it starts those in other sessions)
    // a LAB run (server/lab/host.js): only from startLab, which hands its checked spec in (never from the PARTY setting)
    const labTurn = !!lab && !manual && !harnessSlash && !!this.lab && s.kind !== 'skill' && !isGm;
    const swarmTurn = !labTurn && !manual && !harnessSlash && !!this.swarm && s.kind !== 'skill' && !isGm && (mode === 'swarm' || (mode !== 'normal' && mode !== 'orchestrate' && orchOf(s).enabled && orchOf(s).kind === 'swarm'));
    const orchestrate = !labTurn && !manual && !harnessSlash && !swarmTurn && !!this.orchestrator && s.kind !== 'skill' && !isGm && (mode === 'orchestrate' || (mode !== 'normal' && orchOf(s).enabled && orchOf(s).kind === 'raid'));
    if (manual) run.activity = '🔨 CRUNCH…';
    if (labTurn) {
      run.kind = 'lab';
      run.activity = 'LAB…';
    }
    if (orchestrate) {
      run.kind = 'orch';
      run.activity = '⚑ RAID…';
    }
    if (swarmTurn) {
      run.kind = 'swarm';
      run.activity = '🐝 SWARM…';
    }
    // B: a RAID or a Swarm has no inbox (their agents are turns of their own); a steer for a RAID asks the desk, for a
    // Swarm it is a message on the board. Set before the first broadcast, which carries canSteer
    if (!manual && !orchestrate && !swarmTurn && !labTurn && this.steerable(model)) run.inbox = makeInbox();
    // the skills used in this turn (server/skills/turn.js): each counted once, their card on the tool.call events.
    // A prompt that starts with /<name> is a use for Claude Code, which runs the skill itself
    run.skills = turnSkills({ workspace: s.workspace, harness: model.provider === 'harness' ? model.harness : null, sessionId: s.id });
    if (!harnessSlash) run.skills.prompt(typed); // a /<name> counts as that skill's use, whatever the AI
    run.skillCall = asked.call;
    if (s.kind === 'skill' && this.smith) this.smith.beforeTurn(s); // its "install?" closes until this turn is over
    if (!auto && s.queueHold) s.queueHold = null;
    this.runs.set(id, run);
    if (picks) {
      // The turn has passed validation and owns the slot. A rejected POST,
      // automatic dequeue or message on a card cannot resume notices.
      const fresh = !auto && !disp.from && (contentText(content).trim() || disp.attachments.length || picks.length);
      prompt.content = this.gm.userTurn(content, picks, fresh ? receipt : null);
    }
    this.laneStart(s, run);
    s.updatedAt = now;
    this.turnStarted(s, run);
    this.broadcast(s);
    // Once the queued prompt owns the turn, a waiting BOSS can use the normal
    // delivery path. Dequeuing itself never resumes notifications.
    if (isGm && origin === 'queue' && this.gm.queue.length) this.recheckNotices(s, run);
    // the context event (AGENTS.md loaded / date / branch) follows the runner's turn.start
    const emit = (ev) => {
      this.onEvent(s, run, { t: Date.now(), ...ev });
      if (ctxEvent && ev.type === 'turn.start') {
        const e = ctxEvent;
        ctxEvent = null;
        this.onEvent(s, run, { t: Date.now(), ...e });
      }
    };
    // the mode is read when each request arrives, so switching it mid-turn takes effect at once.
    // approve.check: the prohibitions alone (our loop's read tools, Claude Code's PreToolUse hook).
    // A prohibition's words for the AI are kept (run.blocked): a harness whose answers carry no words (Codex,
    // the ACP CLIs) hears them at the start of the next turn
    run.blocked = [];
    const blocked = (opts) => (r, info) => {
      const line = info && info.target ? `${info.tool} ${short(info.target, 200)} — ${r}` : r;
      if (!run.blocked.includes(line)) run.blocked.push(line);
      if (opts && typeof opts.onBlocked === 'function') opts.onBlocked(r, info);
    };
    // watched: the outcome guard looks at this turn's commands (approve.outcome, set below for our own loop, Claude
    // Code, Codex and the ACP CLIs): EDIT lets their commands through, and a write the text cannot place is left to the
    // guard (approvals.js O6)
    const approve = (opts) => requestApproval({ ...opts, scope: s.id, mode: turnPerm(), onBlocked: blocked(opts), watched: opts && opts.watched !== undefined ? !!opts.watched : !!approve.outcome });
    approve.check = (opts) => checkProhibited({ ...opts, scope: s.id, mode: turnPerm(), onBlocked: blocked(opts), watched: opts && opts.watched !== undefined ? !!opts.watched : !!approve.outcome });
    // our loop's file tools reach the app's data folder (except its key files) while the session is in FULL
    // (server/tools.js resolveInside); a RAID worker's or a Swarm agent's stay in their own folders
    approve.full = () => turnPerm() === 'full';
    // the live mode (server/sh/gate.js: in READ a crunch-sh command runs with no write allowed)
    approve.mode = () => turnPerm();
    const caps = model.provider === 'harness' && this.settings.harness && this.settings.harness.caps ? this.settings.harness.caps(model.harness) : null;
    run.reasonsLater = !!(caps && !caps.reasons);
    (async () => {
      // a harness keeps its own conversation; we keep its id per harness to resume it next turn
      const pendingRw = model.provider === 'harness' && s.rewindPending && s.rewindPending[model.harness] ? s.rewindPending[model.harness] : null;
      const harnessSession = model.provider === 'harness' ? (pendingRw && pendingRw.sessionId) || (s.harnessSessions || {})[model.harness] || null : null;
      const resumeSessionAt = pendingRw ? pendingRw.messageUuid || null : null;
      const forkSession = !!(pendingRw && pendingRw.fork);
      run.crunchSeq = s.crunchSeq || 0;
      run.harnessMark = null;
      run.checkpointHandle = null;
      run.checkpoint = null;
      try {
        // Turn-boundary file checkpoint before the turn writes anything (skipped for GM / skill / character / review / manual compact)
        if (!manual && !isGm && s.kind !== 'skill' && s.kind !== 'character' && s.kind !== 'review' && s.workspace) {
          run.checkpointHandle = await captureBefore(this.dir, s.id, run.turnId, s.workspace).catch(() => null);
        }
        // GameMaster on a harness whose conversation starts anew without the user asking (its folder moved, another
        // AI took over: no conversation of this harness; or the old one could not be resumed: the harness says fresh
        // before it reads the prompt): its earlier conversation from the LOG goes in front of this prompt
        // (server/gm/host.js carryFor) — only in what the harness reads, never in the session's own messages
        // (the copy the runner gets is made right before it runs: the prompt may be added late, after the rules check)
        let runMessages = null;
        const gmHarness = isGm && model.provider === 'harness';
        let carried = false;
        const carry = (why) => {
          if (!gmHarness || carried || !runMessages || !runMessages.length) return;
          const c = this.gm.carryFor(s, why);
          if (!c) return;
          carried = true;
          const last = runMessages[runMessages.length - 1];
          last.content = typeof last.content === 'string' ? `${c.text}\n\n${last.content}` : Array.isArray(last.content) ? [{ type: 'text', text: c.text }, ...last.content] : last.content;
          emit({ type: 'gm.carry', count: c.count, total: c.total, why });
        };
        const onHarnessSession = (hid, info) => {
          if (model.provider !== 'harness' || !hid) return;
          // (Antigravity: every id it used is kept too, for its pictures in the LOG: server/media.js)
          noteHarnessSession(s, model.harness, hid);
          if (pendingRw && s.rewindPending && s.rewindPending[model.harness]) delete s.rewindPending[model.harness];
          if (info && info.fresh && harnessSession) carry('lost');
        };
        const onCheckpoint = (hm) => {
          if (hm && typeof hm === 'object') run.harnessMark = hm;
        };
        const replyLang = resolveReplyLang(this.settings.replyLang, uiLang);
        if (rulesFirst) {
          // prohibition suggestions from CLAUDE.md / AGENTS.md: nothing happens when they did not change; a failure
          // here never stops the turn
          try {
            await rulesCheck({ who: { id: s.id, seq: s.seq, title: s.title }, workspace: s.workspace, emit, signal: run.ac.signal, openGate: (gate) => this.openGate(s, run, gate), deps: this.rulesDeps });
          } catch (err) {
            if (!run.ac.signal.aborted) emit({ type: 'rules.scan.end', outcome: 'error', error: short(err && err.message, 200) });
          }
          if (run.ac.signal.aborted) return;
          addContext();
        }
        if (manual) {
          // /compact: the CRUNCH line is the whole turn; its event's replace makes the conversation shorter (onEvent)
          emit({ type: 'turn.start' });
          const done = await crunchSession({ c: { baseURL: model.baseURL, apiKey: model.apiKey, model: model.model, mock: model.provider === 'mock' }, messages: s.messages.slice(), emit, signal: run.ac.signal, focus: manual.focus });
          if (done) run.answer = `CRUNCH ${fmtK(done.before)} → ${fmtK(done.after)} tok`;
          emit({ type: 'turn.end', messages: [] });
        } else if (swarmTurn) {
          // a Swarm: the agents post, take and finish tasks on a board, every operation through the kernel; it emits
          // the board's events into this turn and turn.end with its report (server/swarm/run.js)
          await this.swarm.run({ s, run, content, display: disp, model, uiLang, replyLang, emit, resume: swarmResume, mode: () => turnPerm() });
        } else if (labTurn) {
          // a LAB: branches diverge in their own folders, the harness verifies, another provider refutes; it emits
          // lab.* events and turn.end with its report (server/lab/run.js)
          await this.lab.run({ s, run, spec: lab, emit, uiLang, approve, mode: () => turnPerm() });
        } else if (orchestrate) {
          // a RAID: the orchestrator plans, runs worker dispatches, and emits turn.end with its report
          await this.orchestrator.run({ s, run, content, display: disp, model, effort, replyLang, uiLang, emit, signal: run.ac.signal, openGate: (gate) => this.openGate(s, run, gate), mode: () => turnPerm(), equipFor: (ws, ids) => (this.equipments ? this.equipments.kit(ids && ids.length ? ids : this.equippedOf(s), { workspace: ws }) : null) });
        } else {
          // ask: the AI's choice cards wait for the user in this turn (a RAID, a Swarm and the desk get none)
          // GameMaster: its tools (MCP for a harness, direct for our loop and the mock), its rules, its approvals
          const gmSet = isGm ? this.gm.turnSetup(s, run, { model, kit, approve, uiLang }) : null;
          runMessages = s.messages.slice();
          if (gmHarness && runMessages.length) {
            runMessages[runMessages.length - 1] = { ...runMessages[runMessages.length - 1] }; // (its prompt: its own copy)
            if (!harnessSession) carry('new');
          }
          const plainHarness = !s.kind && model.provider === 'harness';
          if (plainHarness && compactAsk) run.handoffDeferred = true;
          const carryHistory = plainHarness ? (resuming) => {
            if (run.ac.signal.aborted || run.handoffDeferred) return '';
            const earlier = carryConversation(s.turns, {
              harness: model.harness,
              resuming,
              full: (t) => this.turnOf(s, t), // (a stored turn read only when looked at, newest first)
              modelName: (prev) => {
                const provider = prev?.ref && (this.settings.resolve(prev.ref)?.providerLabel || prev.ref.split('/')[0]);
                return [provider, prev?.label].filter(Boolean).join(' / ') || 'AI';
              },
            });
            if (!earlier) return '';
            emit({ type: 'conversation.carry', count: earlier.count });
            return earlier.text;
          } : null;
          // the outcome guard (server/outcome.js, docs/internal/outcome-guard.md): the files each command really changed,
          // looked at before and after it runs; a protected file changed waits on the warning. Our own loop, Claude Code,
          // Codex and the ACP CLIs (Codex and the ACP CLIs stop their turn there: server/harness/turn-guard.js); not the
          // mock, and not GameMaster (its folder is in the data folder; its approvals are its own). A RAID's and a
          // Swarm's turns take another way (above)
          const outcome = !gmSet && s.workspace && watchedSession(s, model) ? outcomeGuard({ scope: s.id, workspace: s.workspace, scratch: this.scratchOf(s), emit, readsOnly: writesNothingCommand, askChanged: (o) => askChanged({ ...o, emit, scope: s.id, mode: turnPerm() }), onLater: (words) => blocked(null)(words, null), patrolMs: Number(process.env.CRUNCH_TEST_OUTCOME_PATROL_MS) || 30000 }) : null;
          approve.outcome = outcome;
          const noPlan = s.kind === 'review';
          if (noPlan) approve.noPlan = true;
          const search = attachSearch(this, s, run, {
            model, caps, mode: turnPerm, turnRef: modelRef, kit: gmSet ? gmSet.equipKit : kit,
            extras: gmSet?.extraTools, system: gmSet?.system,
          });
          try {
            const notice = model.provider === 'harness' ? this.harnessNotice(s, model, caps) : '';
            await this.runner({ messages: runMessages, emit, signal: run.ac.signal, approve: gmSet ? gmSet.approve : approve, workspace: s.workspace, model, effort, replyLang, harnessSession, resumeSessionAt, forkSession, onHarnessSession, onCheckpoint, permission: turnPerm(), equipKit: gmSet ? gmSet.equipKit : kit, scratch: this.scratchOf(s), sessionId: s.id, turnId: run.turnId, notice, carryHistory, inbox: run.inbox, ask: (q) => this.ask(s, run, q), ...(noPlan ? { noPlan: true } : {}), ...(run.skillCall ? { skillCall: run.skillCall } : {}), ...(gmSet ? { extraTools: gmSet.extraTools, system: gmSet.system, folders: gmSet.folders } : {}), ...(outcome ? { watched: true } : {}), ...search?.options });
          } finally {
            search?.dispose();
            if (outcome) await outcome.end({ signal: run.ac.signal }).catch(() => {});
          }
          // Claude Code could not find the conversation or rewind checkpoint it was asked to resume (it stops with an
          // error before reading the prompt): forget that id/pending fork so the next turn falls back to carryConversation
          if ((gmHarness || plainHarness) && harnessSession && run.error && /no conversation found|session .*not found|no message found|resume_target_not_found|resume_message_not_found/i.test(run.error)) {
            if (s.rewindPending && s.rewindPending[model.harness]) delete s.rewindPending[model.harness];
            if ((s.harnessSessions || {})[model.harness] === harnessSession) {
              const { [model.harness]: gone, ...rest } = s.harnessSessions; // eslint-disable-line no-unused-vars
              s.harnessSessions = rest;
            }
          }
        }
      } catch (err) {
        if (!run.ac.signal.aborted) emit({ type: 'error', message: err && err.key ? msg(uiLang, err.key, err.vars || {}) : String((err && err.message) || err) });
      } finally {
        if (run.checkpointHandle) {
          run.checkpoint = await captureAfter(this.dir, s.id, run.turnId, run.checkpointHandle).catch(() => null);
        }
        this.finish(s, run);
      }
    })();
    return { turnId: run.turnId };
  }

  // a studio action as a turn: the same run record, stream, STOP and summary as any turn
  startStudioTurn(s, { content, display, character }, { uiLang }) {
    if (!this.characters) throw httpError(400, 'err.character.unavailable');
    if (!character || typeof character !== 'object' || !character.action) throw httpError(400, 'err.character.useStudio');
    s.wsOk = dirOk(s.workspace);
    const now = Date.now();
    const disp = sanitizeDisplay(display || { text: String(content || character.action) });
    s.archived = false;
    s.unseen = false;
    const mark = s.messages.length;
    s.messages.push({ role: 'user', content: String(content || character.action) });
    const run = { mark, turnId: `${s.id}-${s.turns.length + 1}-${now.toString(36)}`, startedAt: now, display: disp, events: [], listeners: new Set(), ac: new AbortController(), model: { ref: 'studio', label: 'STUDIO' }, effort: null, pending: new Map(), phase: 'prefill', activity: '🎨 STUDIO…', tokOut: 0, tokThink: 0, tools: 0, raid: null, answer: '', error: null, newMessages: null, lastBroadcast: 0, bcTimer: null, kind: 'character', gate: null, orch: null };
    this.runs.set(s.id, run);
    this.laneStart(s, run);
    s.updatedAt = now;
    this.turnStarted(s, run);
    this.broadcast(s);
    const emit = (ev) => this.onEvent(s, run, { t: Date.now(), ...ev });
    (async () => {
      try {
        await this.characters.run({ s, body: character, emit, signal: run.ac.signal, uiLang });
      } catch (err) {
        if (!run.ac.signal.aborted) emit({ type: 'error', message: err && err.key ? msg(uiLang, err.key, err.vars || {}) : String((err && err.message) || err) });
      } finally {
        this.finish(s, run);
      }
    })();
    return { turnId: run.turnId };
  }

  // reason: 'restart' when a restart's handover stops the turn (server/restart.js): a Swarm then keeps what it made so
  // the new server can continue it (server/swarm/run.js suspend); none for the user's STOP
  abort(id, reason = null, { user = false } = {}) {
    const s = this.get(id);
    const run = this.runs.get(id);
    if (!run || (user && run.ac.signal.aborted)) return false;
    if (user && this.gm) {
      if (s.kind === 'gm') this.gm.pauseNotices(run);
      else this.gm.unobserve(id, run.turnId);
    }
    if (reason) run.abortReason = reason;
    run.ac.abort();
    return true;
  }

  // ── choice cards (server/questions.js) ────────────────────────────────
  // q = { id, source, model?, title, questions (cleanQuestions' shape), signal? } → the answer. A card of a turn
  // that is over, or of a stopped one, ends at once as aborted
  ask(s, run, q) {
    if (this.runs.get(s.id) !== run || run.ac.signal.aborted) return Promise.resolve({ how: 'aborted' });
    const signal = q.signal && q.signal !== run.ac.signal ? anySignal([run.ac.signal, q.signal]) : run.ac.signal;
    const emit = (ev) => {
      if (this.runs.get(s.id) === run) this.onEvent(s, run, { t: Date.now(), ...ev });
    };
    return askUser({ scope: s.id, id: String(q.id || `ask-${Date.now().toString(36)}`), source: q.source || 'agent', model: q.model || (run.model ? run.model.label : null), title: q.title || '', questions: q.questions, isBlocking: q.isBlocking, emit, signal });
  }

  // GameMaster's notices told to its running turn (server/gm/host.js deliver): a LOG line (a steer marked as a notice)
  // and the words in its inbox, read at its next step
  // notices: the same items as data (server/gm/prompts.js noticeView), worded by the page in its own language
  tellNotice(s, run, delivery) {
    const id = queueId();
    stageNotice(run, { id }, {
      ...delivery,
      prepare: (item) => {
        const packet = delivery.prepare();
        if (!packet) return false;
        item.content = item.text = packet.text;
        this.onEvent(s, run, { t: Date.now(), type: 'steer', id, text: packet.text.slice(0, 4000), from: 'notice', notices: packet.notices });
        return true;
      },
    });
  }

  // a line in GameMaster's LOG that is no turn of its own (a skill candidate's notice: server/gm/host.js onChild): into
  // its running turn; else kept on its last turn and told to every page, as a skill candidate is (noteTurn); with no
  // turn yet, told to the pages only
  gmLine(s, ev) {
    const run = this.runs.get(s.id);
    if (run) return this.onEvent(s, run, { t: Date.now(), ...ev });
    const last = s.turns[s.turns.length - 1];
    if (last && this.noteTurn(s.id, last.id, ev)) return;
    this.tell({ ...ev, t: Date.now(), sessionId: s.id });
  }

  // one waiting item of a session in full, for its card in GameMaster's chat (GET /api/sessions/:id/pending/:item):
  // its entry in meta.pendings, and the request as its own BOSS got it (approval.request: the whole target, the
  // preview, the prohibition's hits — a key file's content is never in it; question.request: the questions). Gates
  // (PARTY SELECT, the review of the prohibition suggestions) and a skill's "install?" have no request: their entry only
  pendingDetail(id, item) {
    const s = this.get(id);
    const key = String(item || '');
    const pending = (this.meta(s).pendings || []).find((p) => p.id === key) || null;
    if (!pending) return null;
    const run = this.runs.get(s.id);
    const ev = run ? [...run.events].reverse().find((e) => (e.type === 'approval.request' || e.type === 'question.request') && e.id === key) || null : null;
    // (a deferred approval of GameMaster's: its request is kept with its card, not in a turn)
    const own = !ev && pending.deferred && s.kind === 'gm' && this.gm && typeof this.gm.deferredRequest === 'function' ? this.gm.deferredRequest(key) : null;
    return { session: { id: s.id, seq: s.seq, title: s.title }, pending, request: ev || own };
  }

  // GameMaster's lines about a waiting item (its tool boss_note): kept on the item until it is answered, shown on its
  // card in GameMaster's chat and on the BOSS in its own session. → false when nothing with that id waits there
  notePending(id, item, text) {
    const s = this.get(id);
    const key = String(item || '');
    if (!(this.meta(s).pendings || []).some((p) => p.id === key)) return false;
    this.gmNotes.set(key, String(text).slice(0, 400));
    if (this.gmNotes.size > 200) this.gmNotes.delete(this.gmNotes.keys().next().value); // (items a stopped turn left)
    this.broadcast(s);
    return true;
  }

  // one event of a PARTY turn (onEvent): the board it keeps, and a notice for each problem (each once a turn)
  partyEvent(s, run, ev) {
    try {
      const raidTask = (id) => {
        const raid = this.orchestrator && typeof this.orchestrator.raidOf === 'function' ? this.orchestrator.raidOf(s.id) : null;
        return raid ? (raid.tasks || []).find((t) => t.id === id) || null : null;
      };
      for (const n of trackParty(run, ev, { raidTask })) this.childNote(s, 'party', n);
      if (ev.type === 'swarm.start' || ev.type === 'lab.start') {
        clearTimeout(run.partyTimer);
        run.partyTimer = limitTimer(run, (n) => this.runs.get(s.id) === run && this.childNote(s, 'party', n));
      }
    } catch (err) {
      console.warn(`  ! PARTY progress: ${short(err && err.message, 200)}`);
    }
  }

  // what happened in a session, for GameMaster (it keeps the ones it made or watches)
  childNote(s, kind, info, source) {
    if (!this.gm) return;
    try {
      this.gm.onChild(s, kind, info, source);
    } catch (err) {
      console.warn(`  ! GameMaster notice: ${short(err && err.message, 200)}`);
    }
  }

  // POST /api/sessions/:id/question { id, answers?, notes?, chat?, skip?, from? } → { ok, how }. from: 'gm' — answered on
  // its card in GameMaster's chat (web/js/gm-cards.js): GameMaster's review counts it as an answer, as one on its own card
  answerQuestion(id, body = {}) {
    const s = this.get(id);
    const r = answerQuestion(id, String(body.id || ''), body);
    if (!r.ok) throw httpError(r.status, r.error, r.vars || {});
    if (this.gm && (s.kind === 'gm' || body.from === 'gm')) this.gm.userActed('card');
    return r;
  }

  // ── the shared battle (server/battle.js): a lane per running turn ─────────
  laneStart(s, run) {
    run.lastEvAt = run.startedAt;
    if (!this.battle) return;
    try {
      run.lane = this.battle.laneStart(s.id, run);
    } catch (err) {
      console.warn(`  ! battle: ${short(err && err.message, 200)}`);
    }
  }

  // what the battle's clock needs to know about the running turns: is it waiting for you (an approval or a gate),
  // how long since its last event, and the ids it waits on (BOSS DEFEAT BONUS)
  battleRuns() {
    const now = Date.now();
    const out = [];
    for (const [sid, run] of this.runs) {
      const pending = [...run.pending.keys(), ...pendingQuestions(sid).map((q) => q.id)];
      if (run.gate) pending.push(run.gate.id);
      out.push({ sid, blocked: pending.length > 0, quiet: Math.max(0, (now - (run.lastEvAt || run.startedAt)) / 1000), pending });
    }
    return out;
  }

  // ── A: the queue, B: steer ─────────────────────────────────────────────
  // a prompt kept for later: content as sent, display for the LOG, text = what was typed (without the text files)
  // mode: the form it was sent with ('normal' | 'orchestrate' | 'swarm'; GameMaster's session_send): the turn starts
  // in that form, whatever the session's PARTY lever says by then. None: the lever decides when it starts
  queueItem({ content, display, mode } = {}, uiLang = 'ja') {
    if (content == null || (typeof content !== 'string' && !Array.isArray(content))) throw new HttpError(400, 'content must be a string or an array of parts');
    const disp = sanitizeDisplay(display);
    const text = disp.text || typedText(content);
    return { id: queueId(), content, display: { ...disp, text }, text, uiLang: uiLang === 'en' ? 'en' : 'ja', createdAt: Date.now(), ...(['normal', 'orchestrate', 'swarm'].includes(mode) ? { mode } : {}) };
  }

  // POST /api/sessions/:id/queue: kept while a turn runs; sent now when none runs (it may have just ended)
  enqueue(id, body = {}, { uiLang = 'ja', receipt } = {}) {
    const s = this.get(id);
    if (s.kind === 'character') throw httpError(409, 'err.queueCharacter');
    if (s.kind === 'review') throw httpError(409, 'err.review.readOnly');
    if (!this.runs.has(id)) return { mode: 'started', ...this.startTurn(id, { content: body.content, display: body.display, ...(body.mode ? { mode: body.mode } : {}) }, { uiLang, origin: 'queue', receipt }) };
    if (!Array.isArray(s.queue)) s.queue = [];
    if (s.queue.filter((q) => !q.manualOnly).length >= QUEUE_MAX) throw httpError(409, 'err.queueFull', { n: QUEUE_MAX });
    const item = this.queueItem(body, uiLang);
    s.queue.push(item);
    if (s.kind === 'gm' && this.gm) {
      withdrawNotices(this.runs.get(id));
      if (!item.display.from && (item.text.trim() || attachCount(item) || this.gm.picked(item.display).length)) this.gm.acceptInput(receipt, 'tell');
    }
    this.save(s, true);
    this.broadcast(s);
    return { mode: 'queued', item: queueView(item) };
  }

  // PATCH /api/sessions/:id/queue/:qid {text}: only the typed text changes (text files and images stay)
  editQueued(id, qid, { text } = {}) {
    const s = this.get(id);
    const q = (s.queue || []).find((x) => x.id === qid);
    if (!q) throw httpError(404, 'err.queueGone');
    const t = typeof text === 'string' ? text.slice(0, 20000) : '';
    if (!t.trim() && !attachCount(q)) throw httpError(400, 'err.queueEmpty');
    q.content = withText(q.content, t);
    q.display = { ...(q.display || {}), text: t };
    q.text = t;
    this.save(s, true);
    this.broadcast(s);
    return { item: queueView(q) };
  }

  // DELETE /api/sessions/:id/queue/:qid
  unqueue(id, qid) {
    const s = this.get(id);
    const before = (s.queue || []).length;
    s.queue = (s.queue || []).filter((x) => x.id !== qid);
    if (s.queue.length === before) throw httpError(404, 'err.queueGone');
    if (!s.queue.length) s.queueHold = null; // nothing left to hold
    this.save(s, true);
    this.broadcast(s);
    if (s.kind === 'gm') this.gm?.deliver();
    return { ok: true };
  }

  // POST /api/sessions/:id/queue/:qid/send: one item now, while no turn runs (after STOP, after a restart)
  sendQueued(id, qid, { uiLang } = {}) {
    const s = this.get(id);
    if (this.runs.has(id)) throw httpError(409, 'err.turnRunning');
    const i = (s.queue || []).findIndex((x) => x.id === qid);
    if (i < 0) throw httpError(404, 'err.queueGone');
    const [q] = s.queue.splice(i, 1);
    try {
      return this.startTurn(id, { content: q.content, display: q.display, ...(q.mode ? { mode: q.mode } : {}) }, { uiLang: uiLang || q.uiLang, origin: 'queue' });
    } catch (err) {
      s.queue.splice(i, 0, q);
      throw err;
    }
  }

  // POST /api/sessions/:id/queue/:qid/steer: one queued prompt goes to the running turn now, the same way as TELL
  // NOW (steer: the inbox, a RAID's desk, a Swarm's board, a waiting choice card). It leaves the queue only when that
  // way takes all of it. It stays where it is (409, the reason in the page's language) when no turn runs, when the
  // turn takes no words mid-turn (meta.canSteer false: an ACP agent), or when it has attachments and the way reads
  // text only. A told prompt the AI has not read when the turn ends goes back to the front (finish), as TELL NOW's do
  steerQueued(id, qid, { uiLang } = {}) {
    const s = this.get(id);
    if (s.kind === 'character') throw httpError(409, 'err.queueCharacter');
    const i = (s.queue || []).findIndex((x) => x.id === qid);
    if (i < 0) throw httpError(404, 'err.queueGone');
    const q = s.queue[i];
    const run = this.runs.get(id);
    if (!run) throw httpError(409, 'err.queueSteerNoTurn');
    const route = this.steerRoute(s, run, String(q.text || '').trim());
    if (!route) throw httpError(409, 'err.queueSteerCannot');
    if (route !== 'steer' && attachCount(q)) throw httpError(409, 'err.queueSteerFiles', { n: attachCount(q) });
    s.queue.splice(i, 1);
    let r;
    try {
      r = this.steer(id, { content: q.content, display: q.display }, { uiLang: uiLang || q.uiLang });
    } catch (err) {
      s.queue.splice(Math.min(i, s.queue.length), 0, q);
      throw err;
    }
    if (!s.queue.length) s.queueHold = null;
    this.save(s, true);
    this.broadcast(s);
    return { ...r, from: qid };
  }

  // the first queued prompt as the next turn (finish(): the turn ended with ok or error). A failure (no key, the
  // folder gone) puts it back at the front and tells every page (queue.error). Nothing while the queue is held
  // (s.queueHold: a turn from the queue failed without a word)
  sendNext(s) {
    if (this.sessions.get(s.id) !== s || this.runs.has(s.id) || s.queueHold || !Array.isArray(s.queue) || !s.queue.length) return;
    // Older builds could save an unread automatic steer as a regular prompt.
    // Its original keys cannot be proved. Leave it visible for manual review.
    const index = s.queue.findIndex((q) => !q.manualOnly && (s.kind !== 'gm' || q.display?.from !== 'notice'));
    if (index === -1) return;
    const [q] = s.queue.splice(index, 1);
    try {
      // (sent with a form: it starts in that form, whatever the lever says now)
      this.startTurn(s.id, { content: q.content, display: q.display, ...(q.mode ? { mode: q.mode } : {}) }, { uiLang: q.uiLang, origin: 'queue', auto: true });
    } catch (err) {
      s.queue.splice(index, 0, q);
      this.save(s, true);
      this.broadcast(s);
      const message = err && err.key ? msg(q.uiLang, err.key, err.vars || {}) : String((err && err.message) || err);
      for (const res of this.subs) writeSSE(res, { type: 'queue.error', sessionId: s.id, message });
    }
  }

  // where words sent to a running turn go (steer), in this order:
  //   'question' a choice card waits and there is text: the text answers it ("the user replied in the chat")
  //   'board'    a Swarm: the words go on its board ("@B …" for B, no "@" for everyone); the agents work on
  //   'desk'     a RAID: the question goes to the session's own agent (the desk), the party works on
  //   'steer'    the turn's inbox: the runner reads the words and the attachments before its next step
  //   null       no turn, or a turn that takes no words mid-turn (the words are queued)
  // Only 'steer' carries attachments: the card and the desk read the text, a Swarm's board refuses files
  steerRoute(s, run, text) {
    if (!run) return null;
    if (text && pendingQuestions(s.id).length) return 'question';
    if (this.boardOpen(s, run)) return 'board';
    if (this.labOpen(s, run)) return 'lab';
    if (this.deskOpen(s, run)) return 'desk';
    return run.inbox ? 'steer' : null;
  }

  // POST /api/sessions/:id/steer: words for the running turn when it can read them; otherwise queued (A), or sent
  // now when no turn runs
  steer(id, body = {}, { uiLang = 'ja', receipt } = {}) {
    const s = this.get(id);
    if (s.kind === 'character') throw httpError(409, 'err.queueCharacter');
    if (s.kind === 'review') throw httpError(409, 'err.review.readOnly');
    const run = this.runs.get(id);
    const item = this.queueItem(body, uiLang);
    const route = this.steerRoute(s, run, item.text.trim());
    if (route === 'question') return { mode: 'question', ...this.answerQuestion(id, { id: pendingQuestions(s.id)[0].id, chat: item.text.trim() }) };
    if (route === 'board') return this.swarm.post(s, body);
    if (route === 'lab') {
      if (attachCount(item)) throw httpError(409, 'err.lab.textOnly');
      const noteText = item.text.trim();
      if (!noteText) throw httpError(400, 'err.lab.emptyNote');
      const r = this.lab.note(s.id, noteText);
      return { mode: 'lab', id: item.id, n: r.n };
    }
    if (route === 'desk') return this.askDesk(s, run, body, uiLang);
    if (route !== 'steer') return this.enqueue(id, body, { uiLang, receipt });
    // GameMaster's TODO items on the words: in front of them, from its TODO (server/gm/host.js steerPicks)
    if (s.kind === 'gm' && this.gm && item.display.todos) {
      const p = this.gm.steerPicks(item.content, item.display);
      item.content = p.content;
      item.display = { ...item.display, todos: p.todos };
      if (!item.text.trim()) item.text = p.todos.map((x) => `TODO: ${x.text}`).join('\n');
    }
    // the steer event first: a runner that writes at once (Claude Code) emits steer.read inside push, and the
    // log line has to exist by then
    this.onEvent(s, run, { t: Date.now(), type: 'steer', id: item.id, text: item.text.slice(0, 4000) });
    if (s.kind === 'gm') withdrawNotices(run);
    run.inbox.push({ id: item.id, content: item.content, text: item.text, display: item.display, uiLang: item.uiLang, createdAt: item.createdAt });
    if (s.kind === 'gm' && this.gm && !item.display.from && (item.text.trim() || attachCount(item))) {
      if (this.gm.acceptInput(receipt, 'tell')) {
        this.broadcast(s);
        this.gm.deliver();
      }
    }
    return { mode: 'steer', id: item.id };
  }

  // ── the desk: while a RAID works, the session's own agent answers questions about it ──
  // The party does the work; the agent the user talked with is still there to talk to. A question goes to the
  // session's model in its own conversation (a harness: resume; our loop: its messages), with the RAID's status in
  // front (Raid.deskStatus: tasks, models, attempts, times, files, each worker's last steps, what waits; no model).
  // Read only: every write and command is refused (AUTO DODGE). One turn at a time, after the plan (Raid.useSession).
  // Its events go to the RAID turn's stream, so the LOG draws them under the RAID and keeps them:
  //   desk.ask { id, text } · desk.delta { id, text } · desk.tool { id, name, args } / { id, summary, ok }
  //   desk.end { id, text, outcome: ok | error | aborted | ended, error? }
  // A question still waiting when the RAID ends becomes the next (normal) turn.
  // a Swarm's board takes the user's words while the Swarm runs (server/swarm/host.js post)
  boardOpen(s, run) {
    const sw = run && run.kind === 'swarm' && this.swarm ? this.swarm.swarmOf(s.id) : null;
    return !!(sw && !sw.ending);
  }

  labOpen(s, run) {
    const lb = run && run.kind === 'lab' && this.lab ? this.lab.labOf(s.id) : null;
    return !!(lb && !lb.over);
  }

  deskOpen(s, run) {
    return !!(run && run.kind === 'orch' && this.orchestrator && typeof this.orchestrator.raidOf === 'function' && this.orchestrator.raidOf(s.id));
  }

  askDesk(s, run, body, uiLang) {
    const raid = this.orchestrator.raidOf(s.id);
    const item = this.queueItem(body, uiLang);
    run.deskSeq = (run.deskSeq || 0) + 1;
    const id = `k${run.deskSeq}`;
    this.onEvent(s, run, { t: Date.now(), type: 'desk.ask', id, text: item.text.slice(0, 4000) });
    raid
      .useSession(() => this.deskTurn(s, run, raid, id, item, uiLang))
      .catch((err) => {
        if (this.runs.get(s.id) === run) this.onEvent(s, run, { t: Date.now(), type: 'desk.end', id, text: '', outcome: 'error', error: short(err && err.message, 300) });
      });
    return { mode: 'desk', id };
  }

  async deskTurn(s, run, raid, id, item, uiLang) {
    // the RAID ended while the question waited: it becomes the next turn (which hears the RAID's result)
    if (this.runs.get(s.id) !== run) return this.deskLeftover(s, item);
    if (run.ac.signal.aborted) return;
    const model = raid.model;
    const status = raid.deskStatus([...run.pending.values()]);
    const text = `<system-reminder>\n${status}\n</system-reminder>\n\n${item.text}`;
    const harness = model.provider === 'harness';
    const messages = harness ? [{ role: 'user', content: text }] : [...s.messages, { role: 'user', content: text }];
    const ac = new AbortController();
    const onStop = () => ac.abort();
    run.ac.signal.addEventListener('abort', onStop, { once: true });
    run.deskAc = ac;
    run.deskOpenId = id;
    let answer = '';
    let failed = '';
    let newMessages = null;
    const live = () => this.runs.get(s.id) === run;
    const emit = (ev) => {
      if (ev.type === 'turn.end') newMessages = Array.isArray(ev.messages) ? ev.messages : [];
      else if (ev.type === 'error') failed = String(ev.message || '');
      // a CRUNCH of our own loop shortens the session's conversation (server/crunch.js); never past the RAID's own
      // prompt (run.mark). The LOG has no line for it under the RAID
      else if (ev.type === 'context' && ev.crunch && ev.crunch.replace && !harness && live()) {
        const r = ev.crunch.replace;
        if (Number.isInteger(r.n) && r.n >= 0 && r.n <= run.mark && Array.isArray(r.messages)) {
          s.messages.splice(0, r.n, ...r.messages);
          run.mark += r.messages.length - r.n;
          s.crunchSeq = (s.crunchSeq || 0) + 1;
          run.crunchSeq = s.crunchSeq;
        }
      }
      if (!live()) return;
      if (ev.type === 'text.delta') {
        answer += ev.text || '';
        this.onEvent(s, run, { t: Date.now(), type: 'desk.delta', id, text: ev.text || '' });
      } else if (ev.type === 'tool.call') this.onEvent(s, run, { t: Date.now(), type: 'desk.tool', id, name: ev.name, args: short(ev.args || '', 200) });
      else if (ev.type === 'tool.result') this.onEvent(s, run, { t: Date.now(), type: 'desk.tool', id, summary: short(ev.summary || '', 160), ok: ev.ok !== false });
      // a read that matches a prohibition waits for the user like any other (approval.request / .resolved)
      else if (/^approval\./.test(ev.type)) this.onEvent(s, run, { t: Date.now(), ...ev });
    };
    const approve = (opts) => requestApproval({ ...opts, scope: s.id, mode: 'read', autoReason: 'desk:read' });
    approve.check = (opts) => checkProhibited({ ...opts, scope: s.id, mode: 'read' });
    try {
      await this.runner({
        messages,
        emit,
        signal: ac.signal,
        approve,
        workspace: s.workspace,
        model,
        effort: raid.effort,
        replyLang: resolveReplyLang(this.settings.replyLang, uiLang),
        harnessSession: harness ? (s.harnessSessions || {})[model.harness] || null : null,
        onHarnessSession: (hid) => {
          if (harness && hid) noteHarnessSession(s, model.harness, hid);
        },
        permission: 'ask', // our approvals answer READ; a harness in plan mode would plan instead of answering
        equipKit: null,
        scratch: this.scratchOf(s),
        notice: '',
        inbox: null,
      });
    } catch (err) {
      failed = failed || String((err && err.message) || err);
    } finally {
      run.ac.signal.removeEventListener('abort', onStop);
      if (run.deskAc === ac) {
        run.deskAc = null;
        run.deskOpenId = null;
      }
    }
    const ended = ac.signal.aborted && !run.ac.signal.aborted; // the RAID ended under it (finish)
    // our own loop remembers the exchange in its messages (a STOP drops them with the RAID's prompt)
    if (!harness && newMessages && !ac.signal.aborted) s.messages.push({ role: 'user', content: text }, ...newMessages);
    if (live()) this.onEvent(s, run, { t: Date.now(), type: 'desk.end', id, text: answer.slice(0, 20000), outcome: run.ac.signal.aborted ? 'aborted' : failed && !answer.trim() ? 'error' : 'ok', ...(failed ? { error: short(failed, 300) } : {}) });
    if (ended && !answer.trim()) this.deskLeftover(s, item);
    this.save(s);
  }

  // a desk question the RAID did not answer: the next turn (a normal one, never another RAID)
  deskLeftover(s, item) {
    if (this.sessions.get(s.id) !== s) return;
    try {
      if (!this.runs.has(s.id)) this.startTurn(s.id, { content: item.content, display: item.display, mode: 'normal' }, { uiLang: item.uiLang, origin: 'queue' });
      else {
        if (!Array.isArray(s.queue)) s.queue = [];
        if (s.queue.length < QUEUE_MAX) s.queue.unshift(item);
        this.save(s, true);
        this.broadcast(s);
      }
    } catch (err) {
      console.warn(`  ! desk question: ${short(err && err.message, 200)}`);
    }
  }

  // ── gates: the party gate (orchestrator), the review of the prohibition suggestions ──
  // gate = { id, kind: 'party' | 'rules', public, validate(body) } → resolves with validate's value, or
  // { action:'cancel' } when the turn is stopped. Its events: orch.party.request / .resolved, or
  // rules.review.request / .resolved
  openGate(s, run, gate) {
    return new Promise((resolve) => {
      const onAbort = () => {
        if (!run.gate || run.gate.id !== gate.id) return;
        run.gate = null;
        resolve({ action: 'cancel' });
        this.broadcast(s);
      };
      run.gate = {
        id: gate.id,
        at: Date.now(),
        kind: gate.kind || 'party',
        validate: gate.validate,
        public: gate.public,
        resolve: (v) => {
          run.ac.signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
      };
      if (run.ac.signal.aborted) {
        onAbort();
        return;
      }
      run.ac.signal.addEventListener('abort', onAbort, { once: true });
      this.onEvent(s, run, { t: Date.now(), type: gate.kind === 'rules' ? 'rules.review.request' : 'orch.party.request', gate: gate.public });
    });
  }

  // POST /api/sessions/:id/orch/party (kind 'party'), POST /api/sessions/:id/rules/review (kind 'rules')
  answerGate(id, body = {}, kind = 'party') {
    const s = this.get(id);
    const run = this.runs.get(id);
    if (!run) throw httpError(404, kind === 'rules' ? 'err.rules.review.stale' : 'err.orch.noRun');
    if (!run.gate || run.gate.id !== String(body.gateId || '') || (run.gate.kind || 'party') !== kind) throw httpError(409, kind === 'rules' ? 'err.rules.review.stale' : 'err.gateStale');
    const g = run.gate;
    const value = g.validate ? g.validate(body) : { action: body.action }; // throws 400: the gate stays open
    run.gate = null;
    if (kind === 'rules') this.onEvent(s, run, { t: Date.now(), type: 'rules.review.resolved', gateId: g.id, action: value.action, added: value.added || 0, edited: value.edited || 0, declined: value.declined || 0 });
    else this.onEvent(s, run, { t: Date.now(), type: 'orch.party.resolved', gateId: g.id, action: value.action });
    g.resolve(value);
    this.broadcast(s);
    return { ok: true, ...(kind === 'rules' ? { action: value.action, added: value.added || 0, edited: value.edited || 0, declined: value.declined || 0 } : {}) };
  }

  gate(id) {
    this.get(id);
    const run = this.runs.get(id);
    return run && run.gate ? run.gate.public : null;
  }

  recheckNotices(s, run) {
    setImmediate(() => {
      if (this.runs.get(s.id) === run) this.gm.deliver();
    });
  }

  onEvent(s, run, ev) {
    const resolved = ev.type === 'question.resolved' || ev.type === 'approval.resolved' || ev.type === 'orch.party.resolved' || ev.type === 'rules.review.resolved';
    if (resolved && (ev.id || ev.gateId)) this.gm?.cancelLate(s.id, run.turnId, ev.id || ev.gateId);
    if (s.kind === 'gm' && this.gm?.queue.length && (ev.type === 'steer.read' || resolved)) {
      this.recheckNotices(s, run);
    }
    if (ev.type === 'turn.end') {
      run.newMessages = Array.isArray(ev.messages) ? ev.messages : [];
      ev = { type: 'turn.end', t: ev.t }; // the browser doesn't need the raw messages
    }
    // CRUNCH of our own loop (server/crunch.js): the first n messages of the conversation become the summary and the
    // reminders kept. Never past this turn's own start (run.mark): the prompt and its reminders stay
    if (ev.type === 'context' && ev.crunch && ev.crunch.replace) {
      const { replace, ...rest } = ev.crunch;
      if (replace && Number.isInteger(replace.n) && replace.n >= 0 && replace.n <= run.mark && Array.isArray(replace.messages)) {
        s.messages.splice(0, replace.n, ...replace.messages);
        run.mark += replace.messages.length - replace.n;
        s.crunchSeq = (s.crunchSeq || 0) + 1;
        run.crunchSeq = s.crunchSeq;
      }
      ev = { ...ev, crunch: rest };
    }
    // a PARTY turn (a RAID, a Swarm): its progress for GameMaster (meta.party, party_read) and the problems that wake it
    // (a failed task or merge, a stalled AI, every AI resting, 80 % of a Swarm's time limit: server/gm/party.js)
    if (run.kind === 'orch' || run.kind === 'swarm' || run.kind === 'lab') this.partyEvent(s, run, ev);
    // a command that pushes with git: its CI is watched when GameMaster's CI watching is on (server/gm/ci.js)
    if (this.gm && (ev.type === 'tool.call' || ev.type === 'tool.result')) {
      try {
        this.gm.seePush(s, run, ev);
      } catch (err) {
        console.warn(`  ! CI watch: ${short(err && err.message, 200)}`);
      }
    }
    // when this session's turn runs: a change in its own scratch folder (or in GameMaster's folder, for GameMaster)
    // while it runs is its own, not another session's command's (server/outcome.js, server/written.js)
    if (ev.type === 'turn.start') noteTurn(s.id, true, { kind: s.kind === 'gm' ? 'gm' : '' });
    // a file an edit tool writes (any session): a change to it inside a command's window is the edit tool's, not the
    // command's (server/outcome.js)
    if (ev.type === 'tool.call' && EDIT_TOOL_NAMES.has(ev.name) && s.workspace) {
      try {
        const a = typeof ev.args === 'string' ? JSON.parse(ev.args || '{}') : ev.args || {};
        const files = [a.file_path, a.path, a.notebook_path, ...(Array.isArray(a.files) ? a.files : [])].filter((f) => typeof f === 'string' && f);
        for (const f of files) noteWrite(path.resolve(s.workspace, f), { scope: s.id, by: 'edit' });
      } catch {
        /* arguments that cannot be read: nothing noted */
      }
    }
    // a tool call that uses a skill carries the skill's card (ev.skill) for the ARENA and the LOG
    if (ev.type === 'tool.call' && run.skills) {
      try {
        run.skills.toolCall(ev);
      } catch {
        /* a skill that cannot be read: the call goes on without its card */
      }
    }
    // the TOOL DEX (server/progress.js): every tool call of every session is a card used, counted here once; the
    // call carries its card (ev.card: new? level up?) so every page shows the same, however many watch it
    if (this.progress && (ev.type === 'tool.call' || ev.type === 'tool.result')) {
      try {
        if (ev.type === 'tool.call') {
          (run.toolNames || (run.toolNames = {}))[ev.id] = ev.name;
          const card = this.progress.cardUse(ev.name);
          if (card) ev.card = card;
        } else this.progress.cardResult((run.toolNames || {})[ev.id], ev.ok !== false);
      } catch (err) {
        console.warn(`  ! progress: ${short(err && err.message, 200)}`);
      }
    }
    // a turn's error also goes to the diagnostics' recent errors (server/index.js sets onError; memory only)
    if (ev.type === 'error' && this.onError) {
      try {
        this.onError(s, ev);
      } catch {
        /* the turn goes on */
      }
    }
    ev.seq = run.events.length;
    run.events.push(ev);
    for (const res of run.listeners) writeSSE(res, ev);
    let urgent = false;
    switch (ev.type) {
      case 'prefill.start': {
        const tok = (ev.segments || []).reduce((a, x) => a + (x.tokens || 0), 0);
        run.phase = 'prefill';
        run.activity = `⛏ PREFILL ${fmtK(tok)} tok`;
        break;
      }
      case 'thinking.start': // a thinking block whose text may never come (Opus 5.5)
        run.phase = 'think';
        run.activity = run.tokThink ? `◎ THINKING ${fmtK(run.tokThink)} tok` : '◎ THINKING';
        break;
      case 'thinking.delta':
        run.tokThink += estimateTokens(ev.text);
        run.phase = 'think';
        run.activity = `◎ THINKING ${fmtK(run.tokThink)} tok`;
        break;
      case 'text.delta':
        run.tokOut += estimateTokens(ev.text);
        // the summary is the last text block (the answer), not the narration before tool calls
        if (run.afterTool) {
          run.answer = '';
          run.afterTool = false;
        }
        if (run.answer.length < 4000) run.answer += ev.text;
        run.phase = 'write';
        run.activity = `✎ WRITING ${fmtK(run.tokOut)} tok`;
        break;
      case 'tool.call':
        run.tools++;
        run.afterTool = true;
        run.phase = 'tool';
        run.activity = `✦ ${ev.name} ${argLabel(ev.args)}`.trim();
        break;
      case 'workflow.start': {
        const total = ((ev.workflow && ev.workflow.phases) || []).reduce((a, p) => a + ((p.members || []).length || 0), 0);
        run.raid = { done: 0, total };
        run.phase = 'raid';
        run.activity = `⚑ RAID 0/${total}`;
        break;
      }
      case 'workflow.update':
        if (run.raid && ev.memberId && ev.status === 'done') {
          run.raid.done++;
          run.activity = `⚑ RAID ${run.raid.done}/${run.raid.total}`;
        }
        break;
      case 'approval.request': {
        // shown on the tab and in notifications: an equipment tool without its internal prefix. A prohibition's
        // warning is a request too (NEEDS YOU, the same notification switch), marked as one
        const warn = ev.prohibited && Array.isArray(ev.prohibited.hits) ? ev.prohibited : null;
        // the card of another session (web/js/xboss.js) also reads: when it began, the full tool name (which BOSS),
        // a longer target, why ALWAYS is not offered, the equipment, and the prohibition's words
        const hit = warn && warn.hits[0];
        const before = run.pending.get(ev.id); // shown again (a prohibition edited): it keeps its place in the line
        run.pending.set(ev.id, {
          id: ev.id,
          tool: String(ev.tool || '').replace(/^(use_equipment|mcp):/, ''),
          target: short(ev.target, 60),
          risk: ev.risk || 'medium',
          ...(ev.worker ? { worker: ev.worker } : {}),
          ...(ev.branch ? { branch: short(ev.branch, 40) } : {}),
          ...(warn ? { prohibited: true } : {}),
          at: before && before.at ? before.at : ev.t || Date.now(),
          call: short(ev.tool, 120),
          targetLong: short(ev.target, 240),
          ...(ev.headsWhy ? { headsWhy: short(ev.headsWhy, 24) } : {}),
          ...(ev.noAlways ? { noAlways: true } : {}),
          // GameMaster's deletion of several sessions: each one, as its question lists them
          ...(Array.isArray(ev.list) && ev.list.length ? { list: ev.list.slice(0, 50).map((x) => short(x, 200)) } : {}),
          ...(ev.equip ? { equip: { id: short(ev.equip.id, 60), name: short(ev.equip.name, 60), icon: short(ev.equip.icon, 40), color: short(ev.equip.color, 32) } } : {}),
          ...(hit ? { rule: short(hit.text, 160), ...(hit.builtin ? { builtin: short(hit.id, 40) } : {}) } : {}),
        });
        run.activity = `${warn ? '☣' : '☠'} ${ev.tool} ${short(ev.target, 40)}`.trim(); // the browser words it from meta.pending
        urgent = true;
        if (!ev.again) this.alert(s, 'boss', { tool: String(ev.tool || '').replace(/^(use_equipment|mcp):/, ''), target: short(ev.target, 40), ...(warn ? { prohibited: short((warn.hits[0] && warn.hits[0].text) || '', 80), builtin: warn.hits[0] && warn.hits[0].builtin ? warn.hits[0].id : null } : {}) }, run, ev.id);
        if (!ev.again) {
          const detail = `${String(ev.tool || '').replace(/^(use_equipment|mcp):/, '')} ${short(ev.target, 60)}`.trim();
          this.childNote(s, 'boss', { what: `${warn ? 'a prohibition warning' : 'a BOSS (approval)'} for ${detail}`, wk: warn ? 'warning' : 'approval', detail, item: ev.id });
        }
        // the backstage model's one line on what the command does (server/boss-line.js): after this event, never
        // inside it, and only into the turn that is still running
        if (!warn && !ev.again && this.bossLines) {
          const req = ev;
          setImmediate(() => {
            if (this.runs.get(s.id) !== run || !run.pending.has(req.id)) return;
            this.bossLines.start(req, { emit: (e) => this.runs.get(s.id) === run && this.onEvent(s, run, { t: Date.now(), ...e }), lang: run.uiLang || 'ja' });
          });
        }
        break;
      }
      case 'approval.explain': {
        // the waiting item carries the line, for the card of another session and the BOSS QUEUE
        const p = run.pending.get(ev.id);
        if (p && ev.state === 'done') p.explain = short(ev.text, 160);
        urgent = ev.state === 'done';
        break;
      }
      case 'approval.resolved':
        if (this.bossLines) this.bossLines.stop(ev.id);
        run.pending.delete(ev.id);
        this.gmNotes.delete(ev.id);
        run.activity = ev.decision === 'deny' ? `↯ DODGE ${ev.tool}` : `⚔ PARRY ${ev.tool}`;
        urgent = true;
        break;
      // a choice card (server/questions.js): the session waits for you like a BOSS; a phone notification goes out
      // with the BOSS switch
      case 'question.request': {
        const first = ev.questions && ev.questions[0] ? ev.questions[0].question : '';
        run.phaseBefore = run.phase;
        run.phase = 'question';
        run.activity = `? ${short(first, 60)}`.trim();
        urgent = true;
        this.alert(s, 'boss', { tool: '?', target: short(first, 40), question: short(first, 80) }, run, ev.id);
        this.childNote(s, 'boss', { what: `a choice card: "${short(first, 80)}"`, wk: 'card', detail: short(first, 80), item: ev.id });
        break;
      }
      case 'question.resolved':
        this.gmNotes.delete(ev.id);
        if (run.phase === 'question') run.phase = run.phaseBefore || 'tool';
        run.activity = '✎ WORKING';
        urgent = true;
        break;
      case 'error':
        run.error = short(ev.message, 300);
        urgent = true;
        break;
      // a CRUNCH (server/crunch.js): the tab says it while the summary is written
      case 'context': {
        const c = ev.crunch;
        if (!c) break;
        if (c.phase === 'start' || c.phase === 'progress') {
          run.crunchBefore = c.phase === 'start' ? c.before || 0 : run.crunchBefore;
          run.activity = `🔨 CRUNCH… ${run.crunchBefore ? `${fmtK(run.crunchBefore)} tok` : ''}`.trim();
        } else run.activity = c.phase === 'done' ? `🔨 CRUNCH ${c.before && c.after ? `${fmtK(c.before)} → ${fmtK(c.after)} tok` : ''}`.trim() : '🔨 CRUNCH';
        urgent = c.phase !== 'progress';
        break;
      }
      case 'orch.start':
        run.activity = '📋 PLANNING…';
        urgent = true;
        break;
      // the agent answered, and work it started goes on in the background (a long test, training a model): the turn
      // stays open as long as it runs (no time limit unless OPTIONS sets one); the tab says so, STOP ends it
      case 'bg.work':
        if (ev.n > 0) {
          run.phase = 'bg';
          run.activity = `⏳ BACKGROUND ${short(ev.list || '', 80)}`.trim();
        } else if (run.phase === 'bg') {
          run.phase = 'write';
          run.activity = '✎ WORKING';
        }
        urgent = true;
        break;
      case 'orch.plan':
        run.activity = `📋 PLAN ${(ev.tasks || []).length}`;
        break;
      case 'orch.party.request':
        run.phase = 'party';
        run.activity = '⚑ PARTY SELECT';
        urgent = true;
        this.alert(s, 'party', {}, run, ev.gate?.gateId);
        this.childNote(s, 'boss', { what: 'PARTY SELECT (a RAID waits for the user to form its party)', wk: 'party', item: ev.gate?.gateId });
        break;
      case 'orch.party.resolved':
      case 'orch.party':
        run.phase = 'raid';
        run.activity = '⚔ RAID START';
        urgent = true;
        break;
      case 'rules.scan.start':
        run.phase = 'rules';
        run.activity = '📜 RULES SCAN';
        urgent = true;
        break;
      case 'rules.review.request':
        run.phase = 'rules';
        run.activity = '📜 RULES REVIEW';
        urgent = true;
        // a phone notification with the BOSS switch, in its own words
        this.alert(s, 'boss', { rules: ((ev.gate && ev.gate.candidates) || []).length }, run, ev.gate?.gateId);
        this.childNote(s, 'boss', { what: 'the review of the prohibition suggestions', wk: 'review', item: ev.gate?.gateId });
        break;
      case 'rules.scan.end':
      case 'rules.review.resolved':
        run.phase = 'prefill';
        run.activity = '⛏ PREFILL…';
        urgent = true;
        break;
      case 'orch.review':
        run.activity = '👁 REVIEW';
        break;
      case 'orch.merge':
        run.activity = `⛙ MERGE ${ev.status}`;
        urgent = ev.status !== 'pending';
        break;
      case 'orch.end':
        urgent = true;
        break;
      // a Swarm (server/swarm/run.js) keeps run.activity itself; these change what the tab shows at once
      case 'swarm.start':
      case 'swarm.agent':
      case 'swarm.end':
        urgent = true;
        break;
      // a LAB (server/lab/run.js): the generation and the counts in the tab change at once
      case 'lab.start':
      case 'lab.gen':
      case 'lab.finding':
      case 'lab.progress':
      case 'lab.end':
        if (run.kind === 'lab') {
          if (ev.type === 'lab.end') run.activity = 'LAB END';
          else if (ev.type === 'lab.progress') {
            if (!run.pending.size) {
              const g = `LAB G${(ev.c && ev.c.gen) || 0}/${(ev.c && ev.c.maxGen) || 0}`;
              const detail = [ev.branch, ev.tool ? `✦ ${ev.tool}` : ev.step ? `step ${ev.step}` : ''].filter(Boolean).join(' ');
              run.activity = detail ? `${g} · ${detail}` : g;
            }
          } else run.activity = `LAB G${(ev.c && ev.c.gen) || 0}/${(ev.c && ev.c.maxGen) || 0}`;
        }
        urgent = ev.type !== 'lab.progress';
        break;
      default:
        break;
    }
    s.updatedAt = ev.t;
    // the new form: the turn's journal (at once for what the pages wait on); the old form: the whole file
    if (this.disk.is2(s)) this.disk.event(s, run, urgent || ev.type === 'swarm.start');
    else this.save(s, ev.type === 'swarm.start');
    const now = Date.now();
    if (urgent || now - run.lastBroadcast > 400) {
      clearTimeout(run.bcTimer);
      run.bcTimer = null;
      run.lastBroadcast = now;
      this.broadcast(s);
    } else if (!run.bcTimer) {
      run.bcTimer = setTimeout(() => {
        run.bcTimer = null;
        run.lastBroadcast = Date.now();
        if (this.runs.get(s.id) === run) this.broadcast(s);
      }, 400);
    }
    // the shared battle: what this event is worth, for every session alike (server/battle.js). The time of the
    // last event tells its clock whether the AI is at work right now
    if (ev.type !== 'usage') run.lastEvAt = now;
    if (this.battle && this.runs.get(s.id) === run) {
      try {
        this.battle.event(s.id, ev, { stopped: run.ac.signal.aborted });
      } catch (err) {
        console.warn(`  ! battle: ${short(err && err.message, 200)}`);
      }
    }
  }

  finish(s, run) {
    noteTurn(s.id, false);
    // a choice card still waiting (its AI went away without taking an answer) ends as aborted, in this turn
    forgetQuestions(s.id);
    // B: only the user's unread steers belong to the regular queue. Also settle
    // outstanding deliveries already taken by an asynchronous writer.
    withdrawNotices(run, true);
    const unread = run.inbox ? run.inbox.take({ pending: true }).filter((item) => !isNotice(item)) : [];
    if (unread.length) {
      const back = unread.map((x) => ({ id: x.id, content: x.content, display: x.display || { text: x.text, info: { power: 0, mult: 1, lines: 0 }, attachments: [] }, text: x.text, uiLang: x.uiLang || 'ja', createdAt: x.createdAt || Date.now() }));
      s.queue = [...back, ...(Array.isArray(s.queue) ? s.queue : [])];
      this.onEvent(s, run, { t: Date.now(), type: 'steer.queued', ids: back.map((x) => x.id) });
    }
    // the desk: a question being answered when the RAID ends is cut (deskTurn makes it the next turn when it has
    // no answer yet)
    if (run.deskAc && !run.deskAc.signal.aborted) {
      this.onEvent(s, run, { t: Date.now(), type: 'desk.end', id: run.deskOpenId, text: '', outcome: 'ended' });
      run.deskAc.abort();
    }
    const aborted = run.ac.signal.aborted;
    const outcome = aborted ? 'aborted' : run.error || !run.newMessages ? 'error' : 'ok';
    // A: a turn from the queue that failed without a word, a tool call or a RAID (no network, a key that stopped
    // working): the next prompts would fail the same way within seconds. The queue stops sending by itself and
    // keeps them, until a turn is sent another way (startTurn without auto). The LOG line comes from queue.held
    if (outcome === 'error' && run.origin === 'queue' && !run.answer.trim() && !run.tools && !run.raid && Array.isArray(s.queue) && s.queue.length) {
      s.queueHold = { at: Date.now(), turnId: run.turnId, error: short(run.error || '', 200) };
      this.onEvent(s, run, { t: Date.now(), type: 'queue.held', error: s.queueHold.error, n: s.queue.length });
      this.childNote(s, 'held', { error: s.queueHold.error });
    }
    // A compact or a rejected prompt can leave earlier notices pending. Keep the latest five
    // distinct lines, counting a repeated block at its latest turn (run.blocked is already unique).
    if (run.reasonsLater && Array.isArray(run.blocked) && run.blocked.length) {
      const pending = Array.isArray(s.blockedNotes) ? s.blockedNotes : [];
      s.blockedNotes = [...pending.filter((line) => !run.blocked.includes(line)), ...run.blocked].slice(-5);
    }
    if (run.newMessages && !aborted) s.messages.push(...run.newMessages);
    else s.messages.length = Math.min(s.messages.length, run.mark); // never committed: drop the prompt and its reminders
    const endedAt = Date.now();
    const stats = { ms: endedAt - run.startedAt, tokOut: run.tokOut, tokThink: run.tokThink, tools: run.tools, raid: run.raid };
    // the shared battle at this turn's end: what its SCORE needs (the multiplier, its POWER and MULT; a queued turn's
    // added multiplier), kept with the turn and sent with stream.end
    let battle = null;
    if (this.battle) {
      try {
        battle = this.battle.laneEnd(s.id, outcome);
      } catch (err) {
        console.warn(`  ! battle: ${short(err && err.message, 200)}`);
      }
    }
    const rec = { id: run.turnId, startedAt: run.startedAt, endedAt, display: run.display, model: run.model, effort: run.effort, events: compact(run.events), outcome, stats, clientStats: null, ...(battle ? { battle } : {}) };
    if (run.kind === 'orch') Object.assign(rec, { kind: 'orch', orch: run.orch || null });
    // (a Swarm's files merged task by task, from its events: server/gm/party.js; GameMaster's report counts them)
    if (run.kind === 'swarm') Object.assign(rec, { kind: 'swarm', swarm: run.swarm ? { ...run.swarm, ...(run.party && run.party.mergedFiles ? { mergedFiles: run.party.mergedFiles } : {}) } : null });
    // (a LAB run: its run.json in short, server/lab/run.js record; the full ledger stays in DATA_DIR/lab/runs/<id>/)
    if (run.kind === 'lab') Object.assign(rec, { kind: 'lab', lab: run.lab || null });
    clearTimeout(run.partyTimer);
    if (run.origin) rec.origin = run.origin;
    if (run.handoffDeferred) rec.handoffDeferred = true;
    if (typeof run.mark === 'number') rec.msgMark = run.mark;
    if (run.crunchSeq) rec.crunchSeq = run.crunchSeq;
    if (run.harnessMark) rec.harnessMark = run.harnessMark;
    if (run.checkpoint) rec.checkpoint = run.checkpoint;
    // the new form keeps the turn's row (its events go to its file: server/session-disk.js turnOf reads them back)
    const form2 = this.disk.is2(s);
    s.turns.push(form2 ? rowOfTurn(rec) : rec);
    // the counts every turn adds (STATS), and a turn some page watched to its end: its result is due
    // (server/progress.js: the page asks for it, or the server works it out alone a little later)
    if (this.progress) {
      try {
        this.progress.turnEnded(run, rec, { watched: run.listeners.size > 0 });
      } catch (err) {
        console.warn(`  ! progress: ${short(err && err.message, 200)}`);
      }
    }
    s.branch = gitBranch(s.workspace);
    s.lastOutcome = outcome === 'ok' ? 'ok' : outcome === 'aborted' ? 'aborted' : 'error';
    // (GameMaster that ended with "[quiet]" alone: it checked and had nothing to tell, server/gm/notify.js — no new
    // thing to look at, and its line says so)
    const gmQuiet = s.kind === 'gm' && outcome === 'ok' && quietAnswer(run.answer);
    s.unseen = outcome !== 'aborted' && !gmQuiet; // you pressed STOP yourself: nothing new to look at
    s.lastSummary = outcome === 'ok' ? `✓ ${headline(run.answer)}`.trim() : outcome === 'aborted' ? '■ aborted' : `✗ ${short(run.error || 'failed', 80)}`;
    s.summaryKey = outcome === 'aborted' ? 'aborted' : outcome === 'error' && !run.error ? 'failed' : gmQuiet ? 'gmQuiet' : null;
    s.updatedAt = endedAt;
    clearTimeout(run.bcTimer);
    this.runs.delete(s.id);
    // on disk before anyone hears the turn is over: the old form at once; the new form when its end is written
    // (server/session-disk.js turnEnded: asynchronously, so no other session waits for it)
    // (its line of edits.jsonl: the files its file tools wrote, for GameMaster's files_changed)
    const written = form2 ? this.disk.turnEnded(s, run, rec, { edits: turnEditsOf(rec, s.workspace) }) : (this.save(s, true), null);
    const told = () => this.turnTold(s, run, rec, { outcome, endedAt, battle });
    if (written) written.then(told, told);
    else told();
  }

  // the rest of a turn's end, once it is on disk: the pages hear it, the notifications, what reads the turn, the queue
  turnTold(s, run, rec, { outcome, endedAt, battle }) {
    const end = { type: 'stream.end', t: endedAt, outcome, turnId: run.turnId, ...(battle ? { battle } : {}) };
    for (const res of run.listeners) {
      writeSSE(res, end);
      res.end();
    }
    run.listeners.clear();
    this.broadcast(s);
    if (outcome !== 'aborted') this.alert(s, outcome === 'ok' ? 'done' : 'fail', { summary: short(outcome === 'ok' ? headline(run.answer) : run.error || 'failed', 80) }, run);
    // skill candidates (server/skills/suggest.js): the turn's short record may be read in the background. The
    // session itself does nothing and waits for nothing
    if (this.scout) {
      try {
        this.scout.afterTurn({ s, run, rec, outcome });
      } catch (err) {
        console.warn(`  ! skill candidates: ${short(err && err.message, 200)}`);
      }
    }
    // a skill session (server/skills/smith.js): its draft is checked, then one more turn by itself or "install?"
    if (this.smith && s.kind === 'skill') {
      try {
        this.smith.afterTurn(s, run, outcome);
      } catch (err) {
        console.warn(`  ! skill session: ${short(err && err.message, 200)}`);
      }
    }
    // GameMaster: its own turn ended (its token closes; held notices may wake it now), or a session it watches did
    if (s.kind === 'gm' && this.gm) {
      try {
        this.gm.turnEnded(s, run, outcome);
      } catch (err) {
        console.warn(`  ! GameMaster: ${short(err && err.message, 200)}`);
      }
    } else this.childNote(s, 'end', { turn: run.turnId, outcome, ms: endedAt - run.startedAt, files: fileChanges(run.events), ...(run.kind === 'character' ? { studio: studioOf(run.events, run.display), error: run.error ? short(run.error, 160) : '' } : {}), ...(partyEnd(rec) ? { party: partyEnd(rec) } : {}) }, { run, rec });
    // A: the next queued prompt, once everyone has heard this turn end. STOP keeps the queue as it is; so does a
    // hold (queueHold)
    if ((outcome === 'ok' || outcome === 'error') && !s.queueHold && Array.isArray(s.queue) && s.queue.length) setImmediate(() => this.sendNext(s));
  }

  // something found about a finished turn (a skill candidate): kept in the turn's record (the LOG draws it when the
  // session is opened again) and told to every page (/api/events: the open LOG draws it under that turn now)
  noteTurn(sessionId, turnId, ev) {
    const s = this.sessions.get(sessionId);
    if (!s || !ev || !ev.type) return false;
    const row = s.turns.find((t) => t.id === turnId);
    if (!row) return false;
    const rec = this.turnOf(s, row); // (whole: its events, read through the cache)
    if (!Array.isArray(rec.events)) rec.events = [];
    rec.events.push({ ...ev, t: Date.now() });
    this.turnFileChanged(s, rec);
    const out = { ...ev, type: ev.type, sessionId, turnId };
    for (const res of this.subs) writeSSE(res, out);
    if (ev.type === 'skill.candidate' && !ev.again) this.childNote(s, 'skill', { name: short((ev.candidate && (ev.candidate.title || ev.candidate.name)) || '', 60) });
    return true;
  }

  // a skill candidate's state changed (making, made, declined…: server/skills/suggest.js setState): its cards kept on
  // the turns it came from (from: [{ sessionId, turnId }]) change with it, and every page hears it
  renoteCandidate(cand, from = []) {
    for (const f of from) {
      const s = f && this.sessions.get(f.sessionId);
      const row = s && s.turns.find((t) => t.id === f.turnId);
      const rec = row ? this.turnOf(s, row) : null;
      if (!rec || !Array.isArray(rec.events)) continue;
      let hit = false;
      for (const ev of rec.events) {
        if (ev.type !== 'skill.candidate' || !ev.candidate || ev.candidate.id !== cand.id) continue;
        ev.candidate = { ...ev.candidate, ...cand };
        hit = true;
      }
      if (hit) this.turnFileChanged(s, rec);
    }
    this.tell({ type: 'skill.candidate.state', candidate: cand });
  }

  // something for every page that belongs to no turn (skill.installed: server/skills/smith.js)
  tell(ev) {
    for (const res of this.subs) writeSSE(res, ev);
  }

  // a phone notification for something worth coming back for (never blocks the turn)
  // run: the turn that ended (done, fail). GameMaster holds some back (server/gm/host.js pushFor: its quiet time, the
  // ends of the sessions it tells of itself, its woken turns' "done", a BOSS in "quiet")
  alert(s, kind, extra, run = null, item = null) {
    if (!this.notify) return;
    try {
      if (this.gm && typeof this.gm.pushFor === 'function' && this.gm.pushFor(s, kind, extra || {}, run, item) === false) return;
      Promise.resolve(this.notify(kind, { id: s.id, title: s.title, sigil: s.sigil }, extra)).catch(() => {});
    } catch {
      // a notification is never worth a failed turn
    }
  }

  // ── streams ────────────────────────────────────────────────────────────
  // replay the running turn from `from`, then mark the live edge and keep streaming. gzip: the page takes a
  // compressed answer (a long turn's events are hundreds of KB; compressed, about a quarter). lean: the replayed
  // events as leanEvents gives them (the page draws them into the LOG only; the live ones after are whole).
  // device: the page's id (web/js/economy.js). The first page still on the stream is the turn's owner: only its
  // automatic Cr counts (server/progress.js), so a turn watched on two pages is not paid twice. When it leaves, the
  // next one takes over (stream.owner)
  stream(id, from, res, { gzip = false, lean = false, device = null } = {}) {
    this.get(id);
    const run = this.runs.get(id);
    if (!run) {
      sseHead(res);
      writeSSE(res, { type: 'stream.idle' });
      res.end();
      return;
    }
    sseHead(res, { gzip });
    const out = gzip ? gzipBody(res) : res;
    const dev = typeof device === 'string' && /^[a-z0-9]{8,40}$/i.test(device) ? device : null;
    const watcher = { device: dev };
    run.watchers = run.watchers || [];
    run.watchers.push(watcher);
    this.pickOwner(run);
    // the events so far and the live edge in one write (thousands of events in a long turn: one piece, not one each)
    const lines = [];
    const events = lean ? leanEvents(run.events) : run.events;
    for (let i = Math.max(0, from | 0); i < events.length; i++) lines.push(sseLine(events[i]));
    // lane: the POWER and MULT this turn has in the shared battle (a queued turn goes on from the last turn's)
    lines.push(sseLine({ type: 'stream.live', turnId: run.turnId, startedAt: run.startedAt, display: run.display, model: run.model, origin: run.origin || null, owner: run.owner || null, ...(run.lane ? { lane: run.lane } : {}) }));
    out.write(lines.join(''));
    run.listeners.add(out);
    keepAlive(out);
    out.on('close', () => {
      run.listeners.delete(out);
      run.watchers = run.watchers.filter((w) => w !== watcher);
      if (this.runs.get(id) === run) this.pickOwner(run, true);
    });
  }

  // the turn's owner: the first page on its stream that said who it is. tell: say so on the stream when it changed
  pickOwner(run, tell = false) {
    const w = (run.watchers || []).find((x) => x.device);
    const owner = w ? w.device : null;
    if (owner === (run.owner || null)) return;
    run.owner = owner;
    if (this.progress) this.progress.setOwner(run.turnId, owner);
    if (tell) for (const res of run.listeners) writeSSE(res, { type: 'stream.owner', device: owner });
  }

  feed(res) {
    sseHead(res);
    writeSSE(res, { type: 'groups', groups: this.groups.list() });
    writeSSE(res, { type: 'sessions', sessions: this.list() });
    if (this.battle) writeSSE(res, { type: 'battle', battle: this.battle.snapshot() });
    if (this.progress) writeSSE(res, { type: 'progress', progress: this.progress.view({ full: true }) });
    this.subs.add(res);
    keepAlive(res);
    res.on('close', () => this.subs.delete(res));
  }

  broadcast(s) {
    if (!this.subs.size) return;
    const ev = { type: 'session', session: this.meta(s) };
    for (const res of this.subs) writeSSE(res, ev);
  }

  usesModelPrefix(prefix) {
    if (!prefix) return false;
    for (const s of this.sessions.values()) {
      if (String(s.modelRef || '').startsWith(prefix)) return true;
    }
    return false;
  }

  // Re-send the full session list to every connected /api/events client when model readiness
  // changes asynchronously (e.g. after boot-time harness probing finishes).
  broadcastSessions() {
    if (!this.subs.size) return;
    const ev = { type: 'sessions', sessions: this.list() };
    for (const res of this.subs) writeSSE(res, ev);
  }

  // ── persistence ────────────────────────────────────────────────────────
  // a session's fields changed. The new form (server/session-disk.js): its head (and messages.json when they changed),
  // now or 1.5 s after the first change. The old form: now: on disk before this returns (writeNow). Else in 1.5 s,
  // without stopping the server (write → persist)
  save(s, now = false) {
    if (this.disk.is2(s)) return this.disk.save(s, now);
    clearTimeout(this.timers.get(s.id));
    if (now) {
      this.timers.delete(s.id);
      this.writeNow(s);
      return;
    }
    this.timers.set(
      s.id,
      setTimeout(() => {
        this.timers.delete(s.id);
        if (this.sessions.has(s.id)) this.write(s);
      }, 1500),
    );
  }

  // what a session's file holds: the session, and its running turn as a partial turn
  dataOf(s) {
    const run = this.runs.get(s.id);
    const data = {
      ...s,
      running: run ? { turnId: run.turnId, startedAt: run.startedAt } : null,
      partial: run ? { id: run.turnId, startedAt: run.startedAt, display: run.display, model: run.model, ...(run.origin ? { origin: run.origin } : {}), ...(run.kind === 'swarm' ? { kind: 'swarm' } : {}), events: compact(run.events), stats: { ms: Date.now() - run.startedAt, tokOut: run.tokOut, tokThink: run.tokThink, tools: run.tools, raid: run.raid } } : null,
    };
    if (run?.handoffDeferred) data.partial.handoffDeferred = true;
    return data;
  }

  write(s) {
    if (this.frozen) return; // (a restart hands over: freeze)
    this.persist(s.id, path.join(this.dir, `${s.id}.json`), JSON.stringify(this.dataOf(s)));
  }

  // The saves while a session works (every 1.5 s at most), written without stopping the server: the text goes to a
  // temporary file that then takes the file's name, both asynchronous. On Windows a rename can wait seconds while
  // another program (security software) reads the file; done synchronously, that stopped every session, notice and
  // page for those seconds (GameMaster's file, large and saved often, the most). One write per session at a time: a
  // newer text that comes meanwhile goes next, the ones between are dropped. A session removed meanwhile leaves no
  // file. A turn's end and flushAll (a stop, a restart's handover) write at once instead (writeNow).
  persist(id, file, text) {
    const w = this.writing.get(id);
    if (w) {
      w.next = text;
      return;
    }
    const st = { next: null, stop: false };
    this.writing.set(id, st);
    const tmp = `${file}.tmp`;
    const done = (err, body, renamed = false) => {
      if (err && !st.stop) {
        try {
          fs.writeFileSync(file, body);
        } catch {
          console.warn(`  ! could not save session ${id}: ${err.message}`);
        }
      }
      if (this.writing.get(id) === st) this.writing.delete(id);
      const s = this.sessions.get(id);
      if (!s) {
        fs.rm(file, { force: true }, () => {}); // (removed meanwhile)
        return;
      }
      // writeNow wrote the file while this older text was taking its name: written again, so the newer text stays
      if (st.stop && renamed && !this.frozen) return this.writeNow(s);
      if (st.next != null && !st.stop && !this.frozen) this.persist(id, file, st.next);
    };
    const go = (body) => {
      fs.writeFile(tmp, body, (err) => {
        if (err) return done(err, body);
        // (written at once meanwhile, writeNow: this older text does not take the file's name)
        if (st.stop) return fs.rm(tmp, { force: true }, () => done(null, body));
        fs.rename(tmp, file, (e) => done(e, body, !e));
      });
    };
    go(text);
  }

  // written now, synchronously (a turn's end, flushAll): the file gets this text, and a write on its way stops
  writeNow(s) {
    if (this.frozen) return;
    clearTimeout(this.timers.get(s.id));
    this.timers.delete(s.id);
    const w = this.writing.get(s.id);
    if (w) {
      w.stop = true;
      w.next = null;
      this.writing.delete(s.id);
    }
    const file = path.join(this.dir, `${s.id}.json`);
    const text = JSON.stringify(this.dataOf(s));
    try {
      fs.writeFileSync(`${file}.now.tmp`, text);
      fs.renameSync(`${file}.now.tmp`, file);
    } catch (err) {
      try {
        fs.writeFileSync(file, text);
      } catch {
        console.warn(`  ! could not save session ${s.id}: ${err.message}`);
      }
    }
  }

  // a stored turn whole: its events and its whole prompt (a row of the new form is read from its file through the cache,
  // server/session-disk.js; the old form keeps whole turns). row: one of s.turns (undefined → undefined)
  turnOf(s, row) {
    if (!row || !this.disk.is2(s)) return row;
    return this.disk.turnOf(s, row);
  }
  eventsOf(s, row) {
    const t = this.turnOf(s, row);
    return t && Array.isArray(t.events) ? t.events : [];
  }
  // what each finished turn's file tools wrote → [{ turn, at, files: [[abs, at], …] }] (GameMaster's files_changed:
  // gm/commits.js editsByFile). The new form keeps it in edits.jsonl; the old form works it out from its whole turns
  turnEdits(s) {
    if (this.disk.is2(s)) return this.disk.edits(s, (t) => turnEditsOf(t, s.workspace));
    return s.turns.map((t) => turnEditsOf(t, s.workspace));
  }

  // ── rewind (server/rewind.js) ──────────────────────────────────────────
  rewindTurns(id) {
    return listSessionRewinds(this, id);
  }
  planRewind(id, opts) {
    return planSessionRewind(this, id, opts);
  }
  executeRewind(id, opts) {
    return executeSessionRewind(this, id, opts);
  }
  undoRewind(id, opts) {
    return undoSessionRewind(this, id, opts);
  }

  // done when the session's (or every session's) turn ends on their way are on disk: GET /api/sessions[/:id] waits for
  // it, so the API never says a turn is over before its files are there (as the old form, written at once)
  saved(id) {
    return this.disk.idle(id);
  }
  savedAll() {
    return this.disk.idleAll();
  }

  // a turn starts: the new form writes its journal's first line and the head that says it runs
  turnStarted(s, run) {
    if (this.disk.is2(s)) this.disk.turnStarted(s, run);
    else this.save(s, true);
  }

  // a finished turn's events changed afterwards (a skill candidate): the new form writes that turn's file only
  turnFileChanged(s, rec) {
    if (this.disk.is2(s)) this.disk.turnFileChanged(s, rec);
    else this.save(s, true);
  }

  // a finished turn's own fields changed afterwards (keys: result, clientStats; server/progress.js, PATCH turnStats)
  turnChanged(s, rec, keys) {
    if (this.disk.is2(s)) this.disk.turnRowChanged(s, rec, keys);
    else this.save(s, true);
  }

  flushAll() {
    for (const s of this.sessions.values()) {
      if (this.disk.is2(s)) continue;
      clearTimeout(this.timers.get(s.id));
      this.writeNow(s);
    }
    this.timers.clear();
    this.disk.flushAll(); // the new form: journals, turn ends on their way, heads
  }

  // a restart hands over (server/restart.js): from now on this process writes no session (what is on disk is what
  // the new server loads: a running turn as its partial turn) and starts no turn. thaw: the restart failed
  freeze() {
    this.frozen = true;
  }

  thaw() {
    this.frozen = false;
    this.gm?.deliver();
  }
}
