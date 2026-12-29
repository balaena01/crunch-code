// Bookmarks for AI replies (DATA_DIR/bookmarks.json): stores a standalone snapshot of each saved turn
// (user prompt + AI answer Markdown + session metadata) so it remains readable even if the original
// session is archived or deleted. Atomic pid-scoped tmp -> renameSync saves with rollback on failure.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError } from './sessions.js';

const TITLE_MAX = 120;
const FIELD_MAX = 200;
const PROMPT_MAX = 200000;
const ANSWER_MAX = 500000;

export const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const TURN_ID_RE = /^(?:idx:(?:0|[1-9]\d{0,5})|(?!idx:)[a-zA-Z0-9._:-]{1,128})$/;

// Keep in sync with web/js/transcript.js (isUserReplyText / REPLY_GAP_MS / markFinal)
const REPLY_MIN_PARA_LEN = 260;
const REPLY_MIN_PLAIN_LEN = 360;
const REPLY_GAP_MS = 15000;

const cleanLine = (v, max = FIELD_MAX) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const cleanTitle = (v) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > TITLE_MAX ? s.slice(0, TITLE_MAX) : s;
};

const cleanBody = (v, max) => {
  const s = String(v == null ? '' : v).replace(/\r\n/g, '\n');
  return s.length > max ? s.slice(0, max) : s;
};

const firstLineTitle = (text) => {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  for (const raw of lines) {
    const stripped = raw
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+[.)]\s+/, '')
      .replace(/^\s*>\s+/, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped) return cleanTitle(stripped);
  }
  return '';
};

export function isUserReplyText(raw) {
  const s = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!s) return false;
  let inFence = false;
  let listItems = 0;
  let tableRows = 0;
  for (const line of s.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,6}\s+\S/.test(line)) return true;
    if (/^>\s+\S/.test(line)) return true;
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(line)) return true;
    if (/^\|.+\|\s*$/.test(line)) {
      tableRows++;
      if (tableRows >= 2) return true;
    }
    if (/^\s*(?:[-*+]\s+\S|\d+[.)]\s+\S)/.test(line)) {
      listItems++;
      if (listItems >= 3) return true;
    }
  }
  if (s.length >= REPLY_MIN_PLAIN_LEN) return true;
  if (s.length >= REPLY_MIN_PARA_LEN && /\n\s*\n/.test(s)) return true;
  return false;
}

const numOrNull = (v) => (Number.isFinite(v) ? v : null);

// Whitelist of viewEvent() types in web/js/main.js that render a work block (default ignores unknown events
// such as turn.start / turn.end so they never break Pass 1 trailing answer detection).
const WORK_BLOCK_EVENTS = new Set([
  'tool.call',
  'files.changed',
  'workflow.start',
  'workflow.run.start',
  'approval.request',
  'approval.auto',
  'partner',
  'orch.start',
  'orch.plan',
  'orch.task',
  'orch.party.request',
  'orch.end',
  'rules.scan.start',
  'rules.review.request',
  'conversation.carry',
]);

const isWorkBlockEvent = (type) =>
  WORK_BLOCK_EVENTS.has(type) ||
  type.startsWith('swarm.') ||
  (type.startsWith('lab.') && type !== 'lab.progress') ||
  type.startsWith('savepoint.');

// Mirror web/js/transcript.js AssistantView.markFinal() two-pass selection so the extracted Markdown
// matches every .md.final block kept visible on screen (trailing answer, steer replies, question
// preambles, and substantial or time-gapped mid-turn replies), in chronological order.
export function extractAnswerFromEvents(events) {
  if (!Array.isArray(events) || !events.length) return '';
  const blocks = [];
  const steers = new Map();
  const desks = new Set();
  let last = null;

  const push = (b) => {
    b.bi = blocks.length;
    blocks.push(b);
    last = b;
    return b;
  };

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const type = String(ev.type || '');
    if (!type) continue;

    if (type === 'text.delta') {
      const text = typeof ev.text === 'string' ? ev.text : '';
      const tStart = numOrNull(ev.t);
      const tEnd = numOrNull(ev.tEnd) ?? tStart;
      if (!last || last.kind !== 'text') {
        push({ kind: 'text', src: text, tStart, tEnd });
      } else {
        if (last.tStart == null && tStart != null) last.tStart = tStart;
        if (tEnd != null) last.tEnd = tEnd;
        last.src += text;
      }
      continue;
    }

    if (type === 'thinking.start' || type === 'thinking.delta') {
      const tStart = numOrNull(ev.t);
      if (!last || last.kind !== 'think') {
        push({ kind: 'think', tStart });
      } else if (last.tStart == null && tStart != null) {
        last.tStart = tStart;
      }
      continue;
    }

    if (type === 'thinking.end') {
      if (last && last.kind === 'think') last = { kind: 'think-done' };
      continue;
    }

    if (type === 'steer') {
      const b = push({ kind: 'steer', isDivider: true, readAfter: null, moved: false, tStart: numOrNull(ev.t) });
      if (ev.id != null) steers.set(String(ev.id), b);
      continue;
    }

    if (type === 'steer.read' || type === 'steer.queued') {
      const ids = Array.isArray(ev.ids) ? ev.ids : [];
      const isRead = type === 'steer.read';
      let marked = 0;
      for (const id of ids) {
        const b = steers.get(String(id));
        if (!b) continue;
        if (isRead && b.readAfter == null) b.readAfter = blocks.length;
        if (!isRead) {
          b.moved = true;
          b.isDivider = false;
        }
        marked++;
      }
      if (!marked) {
        push({
          kind: 'steer',
          isDivider: isRead,
          readAfter: isRead ? blocks.length : null,
          moved: !isRead,
          tStart: numOrNull(ev.t),
        });
      }
      continue;
    }

    if (type === 'gm.notice' || type === 'gm.carry') {
      push({ kind: 'steer', isDivider: false, readAfter: null, moved: false, tStart: numOrNull(ev.t) });
      continue;
    }

    if (type === 'question.request' || type === 'question.display') {
      push({ kind: 'ask', tStart: numOrNull(ev.t) });
      continue;
    }

    if (type === 'error') {
      push({ kind: 'err', pastAnswer: true, tStart: numOrNull(ev.t) });
      continue;
    }

    if (type === 'desk.ask' || type === 'desk.delta' || type === 'desk.tool' || type === 'desk.end') {
      const did = String(ev.id || '');
      if (!desks.has(did)) {
        desks.add(did);
        push({ kind: 'desk', pastAnswer: true, tStart: numOrNull(ev.t) });
      }
      continue;
    }

    if (type === 'notice' || type === 'limit' || type === 'queue.held' || type === 'context' || type.startsWith('crunch.')) {
      push({ kind: 'status', trailingStatus: true, tStart: numOrNull(ev.t) });
      continue;
    }

    if (isWorkBlockEvent(type)) {
      push({ kind: 'work', tStart: numOrNull(ev.t) });
    }
  }

  const isPastAnswer = (b) => !!(b.pastAnswer || b.kind === 'steer');
  const finalSet = new Set();

  // Pass 1: trailing text blocks after the last non-status work block
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (!finalSet.size && b.trailingStatus) continue;
    if (b.kind === 'text') {
      finalSet.add(b);
    } else if (!isPastAnswer(b)) {
      break;
    }
  }

  // Pass 2: steer replies, choice-card preambles, and substantial/time-gapped mid-turn replies
  let awaiting = null;
  let collecting = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === 'steer' && b.isDivider) {
      awaiting = b.readAfter != null ? b.readAfter : b.bi + 1;
      collecting = false;
    } else if (b.kind === 'ask') {
      awaiting = null;
      collecting = false;
      for (let p = i - 1; p >= 0; p--) {
        const pb = blocks[p];
        if (pb.kind === 'think') continue;
        if (pb.kind === 'text') finalSet.add(pb);
        else if (!isPastAnswer(pb)) break;
      }
    } else if (collecting) {
      if (b.kind === 'text') finalSet.add(b);
      else if (!isPastAnswer(b)) {
        collecting = false;
        awaiting = null;
      }
    } else if (awaiting != null) {
      if (b.kind === 'text' && b.bi >= awaiting && (i === blocks.length - 1 || /\S/.test(b.src))) {
        finalSet.add(b);
        collecting = true;
        awaiting = null;
      }
    }

    if (b.kind === 'text' && !finalSet.has(b) && /\S/.test(b.src)) {
      let nextStep = null;
      for (let q = i + 1; q < blocks.length; q++) {
        if (isPastAnswer(blocks[q])) continue;
        nextStep = blocks[q];
        break;
      }
      if (nextStep) {
        const byGap = b.tEnd != null && nextStep.tStart != null && nextStep.tStart - b.tEnd >= REPLY_GAP_MS;
        if (isUserReplyText(b.src) || byGap) finalSet.add(b);
      }
    }
  }

  const kept = blocks.filter((b) => b.kind === 'text' && finalSet.has(b) && /\S/.test(b.src)).map((b) => b.src);
  if (kept.length) return kept.join('\n\n').trim();
  const all = blocks.filter((b) => b.kind === 'text' && /\S/.test(b.src)).map((b) => b.src);
  return all.join('\n\n').trim();
}

function extractPromptFromTurn(rec) {
  const disp = rec && rec.display && typeof rec.display === 'object' ? rec.display : null;
  if (!disp) return '';
  if (typeof disp.text === 'string' && disp.text.trim()) return disp.text;
  if (Array.isArray(disp.todos) && disp.todos.length) {
    const joined = disp.todos.map((x) => (x && x.text ? String(x.text).trim() : '')).filter(Boolean).join('\n');
    if (joined) return joined;
  }
  return '';
}

function resolveStoredTurn(store, sessionId, turnId) {
  if (!store || !store.sessions) return { hasStore: false, sessionFound: false, turnFound: false, data: null };
  const s = store.sessions.get(sessionId);
  if (!s) return { hasStore: true, sessionFound: false, turnFound: false, data: null };

  const turns = Array.isArray(s.turns) ? s.turns : [];
  let row = turns.find((t) => t && t.id === turnId) || null;
  let matchedIdx = -1;
  if (!row) {
    const m = /^idx:(0|[1-9]\d{0,5})$/.exec(turnId);
    if (m) {
      const idx = Number(m[1]);
      if (Number.isInteger(idx) && idx >= 0 && idx < turns.length) {
        row = turns[idx];
        matchedIdx = idx;
      }
    }
  }

  let rec = null;
  let canonicalTurnId = turnId;
  if (row) {
    if (typeof row.id === 'string' && TURN_ID_RE.test(row.id.trim())) {
      canonicalTurnId = row.id.trim();
    } else if (matchedIdx >= 0) {
      canonicalTurnId = `idx:${matchedIdx}`;
    }
    try {
      rec = store.turnOf(s, row);
    } catch {
      rec = row;
    }
  } else {
    const run = store.runs && store.runs.get(sessionId);
    if (run && run.turnId === turnId) {
      rec = run;
      if (typeof run.turnId === 'string' && TURN_ID_RE.test(run.turnId.trim())) {
        canonicalTurnId = run.turnId.trim();
      }
    }
  }

  if (!rec) return { hasStore: true, sessionFound: true, turnFound: false, data: null };

  let meta = null;
  try {
    meta = store.meta(s);
  } catch {
    meta = null;
  }
  return {
    hasStore: true,
    sessionFound: true,
    turnFound: true,
    canonicalTurnId,
    data: {
      sessionTitle: s.title || '',
      sessionKind: s.kind || '',
      folder: (meta && meta.folder) || (s.workspace ? path.basename(s.workspace) : ''),
      model: (rec.model && rec.model.label) || (meta && meta.modelLabel) || '',
      prompt: extractPromptFromTurn(rec),
      answer: extractAnswerFromEvents(rec.events),
    },
  };
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const turnId = typeof raw.turnId === 'string' ? raw.turnId.trim() : '';
  if (!id || !SESSION_ID_RE.test(sessionId) || !TURN_ID_RE.test(turnId)) return null;
  const now = Date.now();
  return {
    id,
    sessionId,
    sessionTitle: cleanLine(raw.sessionTitle || '', FIELD_MAX),
    sessionKind: cleanLine(raw.sessionKind || '', 40),
    folder: cleanLine(raw.folder || '', FIELD_MAX),
    model: cleanLine(raw.model || '', FIELD_MAX),
    turnId,
    title: cleanTitle(raw.title || '') || 'Bookmark',
    prompt: cleanBody(raw.prompt || '', PROMPT_MAX),
    answer: cleanBody(raw.answer || '', ANSWER_MAX),
    createdAt: Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : now,
  };
}

export class Bookmarks {
  constructor(file, { store = null } = {}) {
    this.file = file;
    this.store = store;
    this.items = this.load();
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(d && d.items) ? d.items : [];
      return list.map(normalizeItem).filter(Boolean);
    } catch {
      return [];
    }
  }

  save({ throwOnError = false } = {}) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ items: this.items }, null, 1));
      fs.renameSync(tmp, this.file);
      return true;
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore cleanup failure */
      }
      console.warn(`  ! bookmarks could not be saved: ${err.message}`);
      if (throwOnError) throw new HttpError(500, 'Could not save bookmarks');
      return false;
    }
  }

  commit(nextItems) {
    const prev = this.items;
    this.items = nextItems;
    try {
      this.save({ throwOnError: true });
    } catch (err) {
      this.items = prev;
      throw err;
    }
  }

  list() {
    return [...this.items]
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((x) => ({ ...x }));
  }

  get(id) {
    return this.items.find((x) => x.id === id) || null;
  }

  upsert(body = {}) {
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const rawTurnId = typeof body.turnId === 'string' ? body.turnId.trim() : '';
    if (!SESSION_ID_RE.test(sessionId) || !TURN_ID_RE.test(rawTurnId)) {
      throw new HttpError(400, 'invalid sessionId or turnId');
    }

    const resolved = resolveStoredTurn(this.store, sessionId, rawTurnId);
    if (resolved.hasStore) {
      if (!resolved.sessionFound) throw new HttpError(404, 'session not found');
      if (!resolved.turnFound) throw new HttpError(404, 'turn not found');
    }

    const turnId = resolved.turnFound ? resolved.canonicalTurnId : rawTurnId;
    const stored = resolved.data;
    const clientPrompt = cleanBody(body.prompt || '', PROMPT_MAX);
    const clientAnswer = cleanBody(body.answer || '', ANSWER_MAX);

    const prompt = cleanBody(stored && stored.prompt ? stored.prompt : clientPrompt, PROMPT_MAX);
    const answer = cleanBody(stored && stored.answer ? stored.answer : clientAnswer, ANSWER_MAX);
    if (!prompt.trim() && !answer.trim()) throw new HttpError(400, 'bookmark content is empty');

    const sessionTitle = cleanLine((stored && stored.sessionTitle) || body.sessionTitle || '', FIELD_MAX);
    const sessionKind = cleanLine((stored && stored.sessionKind) || body.sessionKind || '', 40);
    const folder = cleanLine((stored && stored.folder) || body.folder || '', FIELD_MAX);
    const model = cleanLine((stored && stored.model) || body.model || '', FIELD_MAX);
    const givenTitle = body.title != null ? cleanTitle(body.title) : '';
    const fallbackTitle = firstLineTitle(prompt) || firstLineTitle(answer) || cleanTitle(sessionTitle) || 'Bookmark';
    const now = Date.now();

    const existingIdx = this.items.findIndex(
      (x) => x.sessionId === sessionId && (x.turnId === turnId || x.turnId === rawTurnId),
    );
    if (existingIdx >= 0) {
      const existing = this.items[existingIdx];
      const updated = {
        ...existing,
        turnId,
        sessionTitle: sessionTitle || existing.sessionTitle,
        sessionKind: sessionKind || existing.sessionKind,
        folder: folder || existing.folder,
        model: model || existing.model,
        prompt,
        answer,
        title: givenTitle || existing.title || fallbackTitle,
        updatedAt: now,
      };
      const nextItems = this.items.slice();
      nextItems[existingIdx] = updated;
      this.commit(nextItems);
      return { item: { ...updated }, items: this.list(), created: false };
    }

    const item = {
      id: `bm${crypto.randomBytes(4).toString('hex')}`,
      sessionId,
      sessionTitle,
      sessionKind,
      folder,
      model,
      turnId,
      title: givenTitle || fallbackTitle,
      prompt,
      answer,
      createdAt: now,
      updatedAt: now,
    };
    this.commit([...this.items, item]);
    return { item: { ...item }, items: this.list(), created: true };
  }

  rename(id, title) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new HttpError(404, 'bookmark not found');
    const clean = cleanTitle(title);
    if (!clean) throw new HttpError(400, 'title is empty');
    const updated = { ...this.items[idx], title: clean, updatedAt: Date.now() };
    const nextItems = this.items.slice();
    nextItems[idx] = updated;
    this.commit(nextItems);
    return { item: { ...updated }, items: this.list() };
  }

  remove(id) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new HttpError(404, 'bookmark not found');
    const nextItems = this.items.slice();
    nextItems.splice(idx, 1);
    this.commit(nextItems);
    return { ok: true, items: this.list() };
  }
}
