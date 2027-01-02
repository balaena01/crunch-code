import { toVar } from './theme.js';
import { rarityOf, argsLabel, fmt } from './theme.js';
import { t } from './i18n.js';
import { typeInfo, typeLabel, authOf } from './orch.js';
import { refusalText } from './relics.js';
import { RANK_COLORS } from './radar.js';
import { ic, equipGlyph, skillGlyph } from './icons.js';
import { imagesInArgs, imagesInMarkdown, addThumbs, textLinkOf } from './media.js';
import { scanCard } from './rules-review.js';
import { makerLine, makerNowLine } from './skill-smith.js';
import { questionCard, questionDone, syncReplyButtons } from './question.js';
import { gmToolLabel, noticeLines } from './gm.js';
import { gmToolName } from './gm-tool-names.js';
import { api } from './api.js';
import { renderLogMarkdown } from './markdown.js';
import { look, lookStage } from './look.js';
import { sizeText } from './savepoint.js';
import { createWorkflowRunCard, updateWorkflowRunCard } from './workflow-ui.js';

// a LOG turn's colours (data-pal) for the stage it ended at, as it looks (look.js). At least stage 1 (4 colours), so a
// turn that ended in black and white still reads; a stage fixed in OPTIONS → VISUAL is shown as it is (MONO too)
const palOf = (stage) => {
  const v = lookStage(Math.min(6, Math.floor(Number(stage) || 0)));
  return String(look.fixed != null ? v : Math.max(1, v));
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// a CrunchServer partner's waiting lines still counting (AssistantView.partner): one timer for all of them, every second
// while there is one. A line whose turn left the page (another session opened) stops counting
const WAITS = new Set();
let waitTimer = 0;
const pad2 = (n) => String(n).padStart(2, '0');
function waitClock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}` : `${Math.floor(s / 60)}:${pad2(s % 60)}`;
}
function tickWaits() {
  const now = Date.now();
  for (const w of WAITS) {
    if (!w.view.root.isConnected) WAITS.delete(w);
    else w.clock.textContent = `⧗ ${waitClock(now - w.at)}`;
  }
  if (!WAITS.size) {
    clearInterval(waitTimer);
    waitTimer = 0;
  }
}
function countWait(w) {
  WAITS.add(w);
  if (!waitTimer) waitTimer = setInterval(tickWaits, 1000);
}
// legacy partner LOG file ({ name, path, kind }): OPEN (a text file or a PDF, in a new tab) and SAVE (any file),
// served by GET /api/sessions/:id/partner-file (server/legacy-attachments.js)
function partnerFileActs(sid, f) {
  const url = `/api/sessions/${encodeURIComponent(sid)}/partner-file?path=${encodeURIComponent(f.path)}`;
  const acts = document.createElement('span');
  acts.className = 'pf-acts';
  const link = (cls, href, label, title) => {
    const a = document.createElement('a');
    a.className = `chip mini ${cls}`;
    a.href = href;
    a.textContent = label;
    a.title = title;
    return acts.appendChild(a);
  };
  if (f.kind === 'text' || f.kind === 'pdf') Object.assign(link('pf-open', url, t('main.partner.open'), t('main.partner.openTitle')), { target: '_blank', rel: 'noopener' });
  link('pf-save', `${url}&save=1`, t('main.partner.save'), t('main.partner.saveTitle')).download = f.name || '';
  return acts;
}
// "C:\a\proj\AGENTS.md" → "proj"
const folderOf = (p) => String(p || '').split(/[\\/]/).slice(-2, -1)[0] || '';

// an approval line's tool: an equipment tool without its prefix; a GameMaster tool by its name in the page's language,
// its own name small beside it ("Delete sessions gm:session_delete")
function apprTool(code, tool) {
  const raw = String(tool || '').replace(/^use_equipment:/, '');
  const name = gmToolName(tool);
  code.textContent = name || raw;
  if (!name) return;
  code.title = raw;
  const small = document.createElement('small');
  small.className = 'appr-raw';
  small.textContent = raw;
  code.after(small);
}

// "🔨 t2 · Sonnet" on approvals a worker asked for (orchestrator mode)
function workerTag(div, worker) {
  if (!worker || !worker.label) return;
  const w = document.createElement('span');
  w.className = 'appr-worker';
  w.textContent = worker.label;
  div.insertBefore(w, div.firstChild);
}

// A long turn shows its newest TURN_SHOW blocks (tool rows, text, thinking…); the older ones are kept off the
// page behind "＋ 作業過程を表示", TURN_PAGE at a time (a click, or scrolling up to it)
export const TURN_SHOW = 40;
const TURN_STEER_SHOW = 200;
const TURN_PAGE = 40;
// a streamed answer's text is drawn at most every TEXT_STEP ms (AssistantView.text): 10 times a second
const TEXT_STEP = 100;
// The views whose text waits to be drawn (AssistantView.text). One frame draws all of them (each builds its Markdown
// again), then each LOG goes to its newest line once: one layout for all of them, not one per view (a session opened
// with six turns drew six, each followed by a layout of the whole LOG). flushText() draws them at once: a session
// opened, older turns put in (their place is kept after their text is drawn)
const textWaiting = new Set();
let textQueued = false;
let textAt = 0;
function textLater(view) {
  textWaiting.add(view);
  if (textQueued) return;
  textQueued = true;
  setTimeout(() => {
    requestAnimationFrame(() => {
      textQueued = false;
      flushText();
    });
  }, Math.max(0, TEXT_STEP - (performance.now() - textAt)));
}
export function flushText() {
  if (!textWaiting.size) return;
  textAt = performance.now();
  const views = [...textWaiting];
  textWaiting.clear();
  const logs = new Set();
  for (const v of views) {
    v.pending = false;
    v.renderMd();
    logs.add(v.tr);
  }
  for (const tr of logs) tr.scroll();
}
// A finished turn drawn at once builds only the blocks it shows (AssistantView.drawStored). The others are
// placeholders { ghost: true, kind, index } in the folded list until "＋ 作業過程を表示" builds them
// Remember manual open/close choices per session+turn across reconnects and session switches.
const WORK_PREF_MAX = 200;
const workPrefs = new Map(); // `${sid}:${turnId}` -> { work: boolean|null, workAt: number|null, segs: Map<number, boolean> }
function getWorkPref(sid, turnId) {
  if (!sid || !turnId) return null;
  return workPrefs.get(`${sid}:${turnId}`) || null;
}
function saveWorkPref(sid, turnId, patch) {
  if (!sid || !turnId) return;
  const key = `${sid}:${turnId}`;
  let entry = workPrefs.get(key);
  if (!entry) {
    entry = { work: null, workAt: null, segs: new Map() };
    if (workPrefs.size >= WORK_PREF_MAX) workPrefs.delete(workPrefs.keys().next().value);
    workPrefs.set(key, entry);
  }
  if (patch.clearWork) {
    entry.work = null;
    entry.workAt = null;
  }
  if (patch.work !== undefined) {
    entry.work = patch.work;
    entry.workAt = patch.workAt != null ? patch.workAt : null;
  }
  if (patch.segKey != null) entry.segs.set(patch.segKey, patch.open);
}

const isGhost = (x) => !!(x && x.ghost);
// A turn's work folded under one line (AssistantView.paintWork): the LOG shows the prompt, that line and the answer.
// The blocks of these kinds are not steps of the work (the answer's text, your own lines, choice cards, an error)
const NOT_STEPS = new Set(['text', 'steer', 'ask', 'desk', 'err']);
// the blocks the answer's place is found past (markFinal): its pictures, an error, your own lines (TELL NOW, a
// question to the desk). Any other block is work: the text before it is not the answer
const PAST_ANSWER = '.err, .steer-line, .desk';
const ANSWER_MEDIA = '.log-media, .log-img-ext';
// blocks that stay visible when the turn's work is folded (matches style.css .msg.ai.work-folded)
const STAY_SHOWN = '.final, .err, .steer-line, .desk, .appr.pending, .ask-card, .party-gate:not(:disabled), .sp-gate:not(.done), .partner-wait:not(.done), .tool.gm-deferred, .raid-report, .lab-card, .sw-resume, .sw-line.k-sp, .log-media.named, .wf-run-card';
// a mid-turn TELL NOW / notice line that divides the turn into chronological work segments (gm-carry, gm-notice and
// moved-to-next-turn lines do not expect a mid-turn reply)
const isSteerEl = (n) => !!n && n.classList.contains('steer-line') && !n.classList.contains('gm-carry') && !n.classList.contains('gm-notice') && !n.classList.contains('moved');
// a choice card (.ask-card): stays visible in every state (waiting, answered, skipped, aborted) and divides work
const isAskEl = (n) => !!n && n.classList.contains('ask-card');
// Show a bottom close bar only when the expanded work is longer than a couple of compact lines
// (3+ blocks, older hidden blocks, an opened <details>, or a multi-line text/media/workflow block).
function needsBottomWork(items, foldRow) {
  if (items.length >= 3) return true;
  for (const el of items) {
    if (el === foldRow) return true;
    if (el.tagName === 'DETAILS' && el.open) return true;
    if (el.querySelector && el.querySelector('details[open]')) return true;
    if (el.classList && (el.classList.contains('md') || el.classList.contains('log-media') || el.classList.contains('wf-run-card') || el.classList.contains('lab-card'))) return true;
  }
  return false;
}
// user-facing mid-turn reply detection (structured markdown, substantial multi-paragraph body, or >= 15 s idle gap
// before the next work step, e.g. reactive subagent wakeup)
const REPLY_MIN_PARA_LEN = 260;
const REPLY_MIN_PLAIN_LEN = 360;
const REPLY_GAP_MS = 15000;
const GHOST_TEXT_MAX = 4000;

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
const countBlock = (c, x) => {
  const kind = isGhost(x) ? x.kind : x._wk;
  if (kind === 'tool') c.tool++;
  else if (kind === 'think') c.think++;
  if (x._wAppr) c.appr++;
  if (x._wFail) c.fail++;
  if (kind && !NOT_STEPS.has(kind)) c.steps++;
};
// tools that change a file: their rows get "± 差分" (the DIFF panel; server/diffs.js makes the lines). Claude Code's
// file tools, our agent loop's (and an ACP CLI's edit: edit_file), Codex's patches
const DIFF_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit|edit_file|write_file|apply_patch)$/;
// tools that read or write one named file: a text file's row gets "開く" (the side panel's FILE view, the file as it is
// now: diffview.js showFile). Claude Code's, our agent loop's and an ACP CLI's (read_file, edit_file)
const FILE_TOOLS = /^(Read|Write|Edit|MultiEdit|read_file|write_file|edit_file)$/;
// the file a tool call names (file_path, path, notebook_path), when it is a text file (media.js textLinkOf)
function textFileOfArgs(args) {
  let obj = args;
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const p = [obj.file_path, obj.path, obj.notebook_path].find((v) => typeof v === 'string' && v.trim());
  return p ? textLinkOf(p.trim()) : null;
}

// ── when a message was written: the bottom right corner of a YOU row (its prompt sent) and an AGENT row (its turn
// ended) ──
// at (ms since 1970, or a date string) → "14:05" today, "12/08 14:05" another day; '' when it is missing or not a time
// (never "NaN:NaN"). now: the day it is compared with
export function stampOf(at, now = Date.now()) {
  const ms = typeof at === 'number' ? at : typeof at === 'string' && at.trim() ? (Number.isFinite(Number(at)) ? Number(at) : Date.parse(at)) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const today = new Date(now);
  if (Number.isNaN(d.getTime()) || Number.isNaN(today.getTime())) return '';
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? hm : `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hm}`;
}
// the time's element (its whole date and time on hover), or null when there is no time to show
function timeEl(at) {
  const text = stampOf(at);
  if (!text) return null;
  const d = new Date(typeof at === 'number' ? at : Number.isFinite(Number(at)) ? Number(at) : Date.parse(at));
  const el = document.createElement('time');
  el.className = 'msg-time';
  el.dateTime = d.toISOString();
  el.textContent = text;
  el.title = d.toLocaleString();
  return el;
}

// Whether a LOG is on screen (Transcript.onScreen): one observer for every LOG. A WORKER LOG makes a new Transcript
// on the same element each time it opens; the element then belongs to the newest one (one observation per element,
// not one more each time)
const onScreenOwner = new WeakMap(); // element → its Transcript
let onScreenIO = null;
function watchOnScreen(tr, el) {
  if (!el || typeof IntersectionObserver !== 'function') return;
  if (!onScreenIO) {
    onScreenIO = new IntersectionObserver((list) => {
      for (const e of list) {
        const owner = onScreenOwner.get(e.target);
        if (!owner) continue;
        owner.onScreen = e.isIntersecting;
        if (owner.onScreen && owner.scrollLater) {
          owner.scrollLater = false;
          owner.scroll();
        }
      }
    });
  }
  onScreenOwner.set(el, tr);
  onScreenIO.unobserve(el); // observed again: the new owner gets the element's state in the next callback
  onScreenIO.observe(el);
}

export class Transcript {
  constructor(el) {
    this.el = el;
    this.root = el; // el is swapped while older turns are built off-page (prepend); root never is
    this.sid = null; // the session shown here: pictures in the log are fetched from its folders
    this.onQuestion = null; // (sessionId, body) → Promise: an answer from a choice card (main.js posts it)
    this.replyDraft = null;
    this.onFinish = null; // (view) → a turn was drawn to its end, with its id (web/js/gm-cards.js)
    this.onTurnFinish = null; // (view) → bookmark button hook for every finished turn (web/js/bookmarks.js)
    this.quiet = false; // true while old turns are drawn: their pictures don't call for attention
    // Following the newest line is decided by what you did, not measured after a line was added (a tall block
    // used to look like "you scrolled away"): scrolling up yourself stops it, scrolling back down to the
    // bottom (or ▼ NEWEST) starts it again
    this.follow = true;
    this.autoTop = -1; // the scrollTop we set ourselves: its scroll event is not yours
    this.lastTop = 0;
    this.scrollQueued = false; // a scroll() is waiting for the running code to finish
    // touch/inertial scroll guard: while a finger drags or native momentum glides, rapid events (e.g. Swarm)
    // must not call setTop() and cancel native scrolling
    this.touching = false;
    this.touchStartY = 0;
    this.touchScrollUntil = 0;
    this.touchSettleT = 0;
    this.pendingFollow = false;
    this.onScrollActivity = null; // (active: boolean) → main.js throttles ARENA during active LOG scroll
    // the LOG on screen (a phone's LOG page; a computer's always): scroll() measures the page only then. Off screen
    // (the ARENA or MENU page) the follow waits, and runs once when the LOG comes back (scrollLater)
    this.onScreen = true;
    this.scrollLater = false;
    // each turn's work (thinking, tools, commands…) folded under one line (AssistantView.paintWork); a WORKER LOG
    // shows its worker's steps as they are (main.js sets it off)
    this.foldWork = true;
    // ({ path, from, to, now }) → a text file opens in the side panel (main.js → diffview.js showFile): a reply's link
    // to one (markdown.js makes it a button), a tool row's "開く"
    this.onOpenFile = null;
    watchOnScreen(this, el);
    if (el && el.addEventListener) {
      el.addEventListener('scroll', () => this.onScroll(), { passive: true });
      el.addEventListener('touchstart', (e) => this.onTouchStart(e), { passive: true });
      el.addEventListener('touchmove', (e) => this.onTouchMove(e), { passive: true });
      el.addEventListener('touchend', (e) => this.onTouchEnd(e), { passive: true });
      el.addEventListener('touchcancel', (e) => this.onTouchEnd(e), { passive: true });
      el.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('.md-file') : null;
        if (!b || !this.onOpenFile) return;
        e.preventDefault();
        this.onOpenFile({ path: b.dataset.path || '', from: Number(b.dataset.from) || 0, to: Number(b.dataset.to) || 0 });
      });
      // ▼ NEWEST: shown when something new came while you read further up
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'log-newest';
      b.hidden = true;
      b.textContent = t('tr.newest');
      b.addEventListener('click', () => this.toNewest());
      if (el.parentNode) el.parentNode.appendChild(b);
      this.newBtn = b;
    }
  }

  syncReplies(items) {
    syncReplyButtons(this.root, items);
  }

  clear() {
    this.pendingHistory?.remove();
    this.el.innerHTML = '';
    this.follow = true;
    this.clearTouchScroll();
    this.hideNew();
  }

  opening(retry) {
    const root = this.el;
    const row = document.createElement('div');
    row.className = 'history-opening';
    row.setAttribute('role', 'status');
    row.textContent = t('main.history.opening');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip mini';
    button.textContent = t('main.history.reload');
    button.hidden = true;
    button.addEventListener('click', retry, { once: true });
    row.append(button);
    root.setAttribute('aria-busy', 'true');
    root.append(row);
    const timer = setTimeout(() => { button.hidden = false; }, 2500);
    const pending = {
      remove: () => {
        if (this.pendingHistory !== pending) return;
        clearTimeout(timer);
        row.remove();
        root.removeAttribute('aria-busy');
        this.pendingHistory = null;
      },
    };
    this.pendingHistory = pending;
    return pending;
  }

  nowMs() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  isTouchScrolling() {
    return this.touching || this.nowMs() < this.touchScrollUntil;
  }

  clearTouchScroll() {
    this.touching = false;
    this.touchScrollUntil = 0;
    this.pendingFollow = false;
    if (this.touchSettleT) {
      clearTimeout(this.touchSettleT);
      this.touchSettleT = 0;
    }
  }

  scheduleTouchSettle(ms = 240) {
    if (this.touchSettleT) clearTimeout(this.touchSettleT);
    this.touchSettleT = setTimeout(() => this.flushTouchSettle(), ms);
  }

  flushTouchSettle() {
    this.touchSettleT = 0;
    if (this.touching) return;
    const rem = this.touchScrollUntil - this.nowMs();
    if (rem > 0) {
      this.scheduleTouchSettle(Math.ceil(rem) + 20);
      return;
    }
    this.touchScrollUntil = 0;
    if (this.onScrollActivity) this.onScrollActivity(false);
    const hadPending = this.pendingFollow;
    this.pendingFollow = false;
    if (this.follow) {
      this.refold();
      if (hadPending) {
        this.setTop(this.root.scrollHeight);
        this.hideNew();
      }
    } else if (hadPending) {
      this.showNew();
    }
  }

  onTouchStart(e) {
    const t0 = e && e.touches && e.touches[0];
    this.touching = true;
    this.touchStartY = t0 ? t0.clientY : 0;
    if (this.touchSettleT) {
      clearTimeout(this.touchSettleT);
      this.touchSettleT = 0;
    }
    if (this.onScrollActivity) this.onScrollActivity(true);
  }

  onTouchMove(e) {
    if (!this.touching) return;
    const t0 = e && e.touches && e.touches[0];
    if (t0 && t0.clientY - this.touchStartY > 4) {
      // finger dragging downward = scrolling up toward older lines: leave follow before the first scroll event
      if (this.follow) this.follow = false;
      if (this.pendingFollow) this.showNew();
    }
    if (this.onScrollActivity) this.onScrollActivity(true);
  }

  onTouchEnd(e) {
    if (e && e.touches && e.touches.length > 0) return;
    this.touching = false;
    this.touchScrollUntil = this.nowMs() + 220;
    this.scheduleTouchSettle(240);
  }

  onScroll() {
    const el = this.root;
    const top = el.scrollTop;
    if (this.autoTop >= 0 && Math.abs(top - this.autoTop) <= 1) {
      this.lastTop = top;
      return;
    }
    this.autoTop = -1;
    const touchActive = this.isTouchScrolling();
    if (touchActive) {
      // native inertial momentum is still gliding: extend the guard window so setTop() waits until it stops
      this.touchScrollUntil = Math.max(this.touchScrollUntil, this.nowMs() + 220);
      this.scheduleTouchSettle(240);
    }
    if (this.onScrollActivity) this.onScrollActivity(true);
    const gap = el.scrollHeight - top - el.clientHeight;
    const up = top < this.lastTop - 1;
    this.lastTop = top;
    // moving up leaves the newest line at once; moving down to (nearly) the bottom comes back to it
    const was = this.follow;
    this.follow = up ? gap < 4 : gap < 40;
    if (this.follow) this.hideNew();
    if (this.follow && !was && !touchActive) this.refold();
  }

  // back at the newest line: the turn that was left unfolded while you read it is folded again
  refold() {
    const v = this.view;
    if (!v || !v.root.isConnected || v.shown <= TURN_SHOW) return;
    v.trim();
    this.setTop(this.root.scrollHeight);
  }

  // set the scroll position ourselves (it does not count as your scrolling)
  setTop(v) {
    const el = this.root;
    el.scrollTop = v;
    this.autoTop = el.scrollTop;
    this.lastTop = el.scrollTop;
  }

  toNewest() {
    this.clearTouchScroll();
    this.follow = true;
    this.refold();
    this.setTop(this.root.scrollHeight);
    this.hideNew();
  }

  showNew() {
    if (this.newBtn && this.newBtn.hidden) this.newBtn.hidden = false;
  }

  hideNew() {
    if (this.newBtn && !this.newBtn.hidden) this.newBtn.hidden = true;
  }

  // something was added. While old turns are drawn (quiet) nothing is measured: reading the scroll position
  // after every block made the browser lay the page out again each time (slow on long sessions); the caller
  // scrolls once at the end. force: go to the newest line and follow it again (you sent a prompt, a session
  // opened). The scroll itself waits until the code that is running now is done (a microtask): the events that
  // came in one piece of a stream (thousands when you join a long turn) are drawn with one layout, not one each.
  // A microtask still runs before the next frame is drawn
  scroll(force) {
    if (this.quiet) return;
    if (force) {
      this.clearTouchScroll();
      this.follow = true;
    }
    // off screen: reading the height would lay out the whole LOG for nothing; done when it shows again
    if (!this.onScreen) {
      this.scrollLater = true;
      return;
    }
    if (!force && this.isTouchScrolling()) {
      this.pendingFollow = true;
      if (!this.follow) this.showNew();
      return;
    }
    if (this.scrollQueued) return;
    this.scrollQueued = true;
    queueMicrotask(() => {
      this.scrollQueued = false;
      if (!force && this.isTouchScrolling()) {
        this.pendingFollow = true;
        if (!this.follow) this.showNew();
        return;
      }
      if (this.follow) {
        this.pendingFollow = false;
        this.setTop(this.root.scrollHeight);
        this.hideNew();
      } else this.showNew();
    });
  }

  // put older content in above `anchor` without moving what you are reading
  keepPlace(anchor, insert) {
    const get = typeof anchor === 'function' ? anchor : () => anchor;
    const a0 = get();
    const y0 = a0 && a0.isConnected && a0.getBoundingClientRect ? a0.getBoundingClientRect().top : null;
    insert();
    if (y0 == null) return;
    const keep = () => {
      const a1 = get();
      if (a1 && a1.isConnected) this.setTop(this.root.scrollTop + a1.getBoundingClientRect().top - y0);
    };
    keep();
    requestAnimationFrame(keep);
  }

  // close an expanded work section from its bottom bar: align `topBtn` to where `fromBtn` sat on screen
  // (clamped inside this scroll container) so closing a long section keeps the view anchored cleanly
  keepClosedAt(topBtn, fromBtn, closeFn) {
    const getTop = typeof topBtn === 'function' ? topBtn : () => topBtn;
    const rootRect = this.root && this.root.getBoundingClientRect ? this.root.getBoundingClientRect() : null;
    const yRaw = fromBtn && fromBtn.isConnected && fromBtn.getBoundingClientRect ? fromBtn.getBoundingClientRect().top : null;
    const targetY = yRaw != null && rootRect ? Math.max(rootRect.top + 12, Math.min(rootRect.bottom - 60, yRaw)) : yRaw;
    closeFn();
    if (targetY == null) return;
    const align = () => {
      const t1 = getTop();
      if (t1 && t1.isConnected) this.setTop(this.root.scrollTop + t1.getBoundingClientRect().top - targetY);
    };
    align();
    requestAnimationFrame(align);
  }

  // older turns go on top: drawn off-screen by build() (with the usual add… calls), then put in before the
  // first message, and the scroll position moved by their height so what you were reading stays put
  prepend(build) {
    const real = this.el;
    const box = document.createElement('div');
    const quiet = this.quiet;
    this.el = box;
    this.quiet = true;
    try {
      build();
      flushText(); // the new turns' text drawn now, before their height is taken
    } finally {
      this.el = real;
      this.quiet = quiet;
    }
    const line = real.querySelector(':scope > .history-more');
    const at = line ? line.nextSibling : real.firstChild; // the oldest message shown so far: it must not move
    const y0 = at && at.getBoundingClientRect ? at.getBoundingClientRect().top : 0;
    const frag = document.createDocumentFragment();
    while (box.firstChild) frag.appendChild(box.firstChild);
    real.insertBefore(frag, at);
    const keep = () => {
      if (at && at.isConnected && at.getBoundingClientRect) this.setTop(real.scrollTop + at.getBoundingClientRect().top - y0);
    };
    keep();
    // their pictures and formulas may still change their height: keep the place again on the next frame
    requestAnimationFrame(keep);
  }

  addSystem(html) {
    const div = document.createElement('div');
    div.className = 'msg sys';
    div.innerHTML = html;
    this.el.appendChild(div);
    this.scroll(true);
    return div;
  }

  // queued: the turn began from a prompt queued while the AI worked (its typing scored nothing: the tag says so)
  // from: not typed by the user — 'gm' (a task GameMaster sent), 'notice' (GameMaster woken by its notices; notices:
  // the items, worded here in the page's language instead of the text written for the model)
  // 'partner' (a CrunchServer partner's own message: partner = its name, files = what it sent with it, each with its
  // place: a picture shows itself, any other file has SAVE, a text file or a PDF also OPEN)
  // at: when it was sent (ms): its time in the row's bottom right corner (stampOf; none when it is not known)
  addUser(text, info, attachments = [], { queued = false, from = null, notices = null, partner = '', files = [], at = null, turnId = null, canRewind = false } = {}) {
    if (from === 'notice' && noticeLines(notices).length) text = noticeLines(notices).join('\n');
    const div = document.createElement('div');
    div.className = 'msg user';
    div.innerHTML = `
      <div class="msg-head"><span class="who">YOU</span>
        <span class="score">+${fmt(info.power)} ◆ · x${info.mult.toFixed(2)} · ${info.lines} lines</span></div>
      <div class="msg-body"></div>`;
    if (turnId && canRewind) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'msg-rewind';
      btn.dataset.rewindTurn = turnId;
      btn.title = t('tr.rewind.btnTitle');
      btn.textContent = `↺ ${t('tr.rewind.btn')}`;
      div.querySelector('.msg-head').appendChild(btn);
    }
    div.querySelector('.msg-body').textContent = text;
    // (GameMaster's TODO items sent alone: no words, the tags say it)
    if (!text) div.querySelector('.msg-body').hidden = true;
    if (queued) this.markQueued(div);
    if (from === 'gm' || from === 'notice') {
      div.classList.add(`from-${from}`);
      const who = div.querySelector('.msg-head .who');
      who.innerHTML = `${ic('gm')}<span></span>`;
      who.querySelector('span').textContent = t(`gmaster.from.${from}`);
      div.querySelector('.msg-head .score').textContent = '';
    }
    if (from === 'partner') {
      div.classList.add('from-partner');
      const who = div.querySelector('.msg-head .who');
      who.textContent = t('main.partner.from', { label: partner || '?' });
      who.title = t('main.partner.fromTitle', { label: partner || '?' });
      div.querySelector('.msg-head .score').textContent = '';
    }
    if (from === 'partner' && Array.isArray(files) && files.length) {
      const box = document.createElement('div');
      box.className = 'pf-files';
      const pics = [];
      for (const f of files) {
        if (!f || !f.path) continue;
        if (f.kind === 'image' || f.kind === 'video') {
          pics.push({ src: f.path, alt: f.name || '' });
          continue;
        }
        const line = document.createElement('div');
        line.className = 'pf-file';
        line.innerHTML = `<i class="pf-icon">${ic('file')}</i><span class="pf-text"></span>`;
        line.querySelector('.pf-text').textContent = `${f.name || ''}${f.size ? ` (${f.size})` : ''}`;
        if (this.sid) line.appendChild(partnerFileActs(this.sid, f));
        box.appendChild(line);
      }
      if (box.children.length) div.appendChild(box);
      if (pics.length) addThumbs(div.querySelector('.msg-body'), this.sid, pics, { announce: !this.quiet });
    }
    if (attachments.length) {
      const row = document.createElement('div');
      row.className = 'msg-attach';
      for (const a of attachments) {
        if (a.kind === 'todo') {
          // an item of GameMaster's TODO put on the prompt: its mark, TODO (or the question's ?) and its words
          const g = document.createElement('span');
          g.className = `todo-tag${a.todoKind === 'ask' ? ' ask' : ''}`;
          g.innerHTML = `${ic(a.todoKind === 'ask' ? 'question' : 'scroll')}<b></b><span></span>`;
          g.querySelector('b').textContent = t(a.todoKind === 'ask' ? 'gmaster.todo.tag.ask' : 'gmaster.todo.tag.later');
          g.querySelector('span').textContent = a.name;
          g.title = a.name;
          row.appendChild(g);
          continue;
        }
        if (a.kind === 'image' && a.dataUrl) {
          const img = document.createElement('img');
          img.src = a.dataUrl;
          img.alt = a.name;
          img.title = `${a.name} · ${a.w}×${a.h}`;
          row.appendChild(img);
        } else {
          const f = document.createElement('span');
          f.className = 'file';
          f.textContent = a.kind === 'image' ? `🖼 ${a.name}` : `📄 ${a.name}${a.lines ? ` · ${a.lines} lines` : ''}`;
          row.appendChild(f);
        }
      }
      div.appendChild(row);
    }
    const when = timeEl(at);
    if (when) div.appendChild(when);
    this.el.appendChild(div);
    this.scroll(true);
    return div;
  }

  // a YOU line whose turn began from the queue: the tag takes the place of the typing score
  markQueued(div) {
    const score = div && div.querySelector('.msg-head .score');
    if (!score) return;
    div.classList.add('queued');
    score.classList.add('queued');
    score.textContent = `⏭ ${t('main.queue.fromQueue')}`;
  }

  addRewindBanner(bannerEl) {
    if (!bannerEl) return;
    this.el.appendChild(bannerEl);
    this.scroll();
  }

  startAssistant(model) {
    const view = new AssistantView(this, model);
    this.el.appendChild(view.root);
    if (this.el === this.root) this.view = view; // the newest turn (older ones built off-page for prepend are not)
    this.scroll(true);
    return view;
  }

  // a skill candidate that came after the newest turn ended (main.js hub onNote)
  addSkillCandidate(ev) {
    if (this.view) this.view.skillCandidate(ev);
  }

  // a notice line in GameMaster's chat while it does not run (main.js hub onNote): under its newest turn, or at the
  // end of the LOG when it has none
  addGmNotice(ev) {
    if (this.view && this.view.root.isConnected) this.view.gmNotice(ev);
    else {
      const div = document.createElement('div');
      div.className = 'steer-line from-notice gm-notice';
      div.innerHTML = `<i>${ic('gm')}</i><span class="st-text"></span>`;
      div.querySelector('.st-text').textContent = t('gmaster.steer.notice', { text: noticeLines(ev.notices).join(' / ') });
      this.el.appendChild(div);
    }
    this.scroll();
  }

  // a candidate's state changed (skill.candidate.state: being made, made, not needed): its cards on screen follow
  updateSkillCandidate(cand) {
    if (!cand || !cand.id) return;
    for (const card of this.root.querySelectorAll('.sk-cand[data-cand]')) if (card.dataset.cand === cand.id && card._paint) card._paint(cand);
  }

  // pipeline workflow run card: one live card per runId (reused across SSE events and GET /api/workflow-runs restore)
  upsertWorkflowRun(data) {
    const runId = data && (data.id || data.runId);
    if (!runId) return null;
    const existing = this.root.querySelector(`.wf-run-card[data-run-id="${CSS.escape(String(runId))}"]`);
    if (existing) {
      updateWorkflowRunCard(existing, data);
      this.scroll();
      return existing;
    }
    this.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
    const card = createWorkflowRunCard(data, {
      onOpenExtensions: () => this.onWorkflowOpenExtensions && this.onWorkflowOpenExtensions(),
      sfx: this.sfx || null,
    });
    this.el.appendChild(card);
    this.scroll();
    return card;
  }

  // OPTIONS → VISUAL changed how the colour stages look (look.js): the finished turns' colours again
  relook() {
    for (const m of this.root.querySelectorAll('.msg.ai[data-pal-stage]')) m.dataset.pal = palOf(m.dataset.palStage);
  }

  // the session's model changed: the cards' "made by" line follows
  repaintSkillCandidates() {
    for (const card of this.root.querySelectorAll('.sk-cand[data-cand]')) if (card._paint) card._paint({});
  }
}

// a skill candidate's card under its turn (server/skills/suggest.js). Nothing happens unless a button is pressed:
// "make skill" (a 🃏 session makes it: server/skills/smith.js; the card then says "being made", with "open"), "not
// needed" (declined: not shown again), "details" (GUILD → SKILLS → Candidates), "details ▸" (the steps and the
// record's lines it comes from). A candidate seen again is one line. The card follows the candidate's state.
function skillCard(tr, ev) {
  const c = { ...(ev.candidate || {}) };
  if (ev.again) {
    const line = document.createElement('div');
    line.className = 'sk-cand-again';
    line.textContent = `🃏 ${t('skills.cand.again', { title: c.title || c.name || '', n: c.seen || 2 })}`;
    return line;
  }
  const card = document.createElement('div');
  card.className = 'sk-cand';
  if (c.id) card.dataset.cand = c.id;
  const btn = (act, label, extra = '') => `<button type="button" class="chip mini" data-act="${act}"${extra}>${label}</button>`;
  const paint = (cand) => {
    const st = cand.state;
    card.classList.toggle('off', st === 'declined');
    card.classList.toggle('made', st === 'made');
    let acts = '';
    if (st === 'declined') acts = `<span class="sk-cand-state">${t('skills.cand.declined')}</span>${btn('restore', t('skills.cand.restore'))}`;
    else if (st === 'made') acts = `<span class="sk-cand-state">✓ ${esc(t('skills.cand.made', { name: cand.name || '' }))}</span>`;
    else if (st === 'making') acts = `<span class="sk-cand-state">🃏 ${t('skills.cand.making')}</span>${cand.session ? btn('open', t('skills.cand.open')) : ''}`;
    else acts = `${btn('make', t('skills.cand.make'), ` title="${esc(t('skills.cand.makeHelp'))}"`)}${btn('decline', t('skills.cand.decline'))}`;
    // which model makes it (whose usage it takes): this session's before, the skill session's while it works
    const metaOf = (id) => (tr.metaOf && id ? tr.metaOf(id) : null);
    const maker = st === 'making' ? makerNowLine(metaOf(cand.session)) : st === 'new' || st === 'later' || !st ? makerLine(metaOf(tr.sid)) : '';
    card.innerHTML = `
      <div class="sk-cand-head"><b>🃏 ${t('skills.cand.title')}</b>${cand.seen > 1 ? `<small>${esc(t('skills.cand.seen', { n: cand.seen }))}</small>` : ''}</div>
      <div class="sk-cand-name">${esc(cand.title || cand.name)}</div>
      ${cand.why ? `<div class="sk-cand-why">${esc(cand.why)}</div>` : ''}
      <details class="sk-cand-more"><summary>${t('skills.cand.details')}</summary>
        ${(cand.steps || []).length ? `<ol>${cand.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
        ${(cand.evidence || []).length ? `<small>${t('skills.cand.evidence')}</small><pre>${esc(cand.evidence.join('\n'))}</pre>` : ''}
      </details>
      <div class="sk-cand-acts">${acts}${btn('guild', t('skills.cand.guild'))}</div>
      ${maker ? `<div class="sk-cand-maker">🤖 ${esc(maker)}</div>` : ''}
      <div class="sk-cand-err" hidden></div>`;
  };
  card._paint = (cand) => {
    Object.assign(c, cand);
    paint(c);
  };
  paint(c);
  card.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'guild') {
      if (tr.onSkills) tr.onSkills();
      return;
    }
    if (act === 'open') {
      if (tr.onOpenSession && c.session) tr.onOpenSession(c.session);
      return;
    }
    b.disabled = true;
    try {
      const r = await api('POST', '/api/skills/candidates/act', { session: tr.sid, id: c.id, action: act });
      card._paint(r.candidate || {});
      // make: the new 🃏 session opens, so its work is in sight
      if (act === 'make' && r.session && tr.onOpenSession) tr.onOpenSession(r.session);
    } catch (err) {
      b.disabled = false;
      const box = card.querySelector('.sk-cand-err');
      if (box) {
        box.hidden = false;
        box.textContent = t('skills.cand.failed', { error: err.message });
      }
    }
  });
  return card;
}

// a CRUNCH line (AssistantView.crunch): el._c holds what its events said so far. Only the numbers that are known show
const tokK = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
function paintCrunch(el) {
  const c = el._c;
  const running = c.phase === 'start' || c.phase === 'progress';
  const warn = c.phase === 'failed' || c.phase === 'full';
  const parts = [];
  if (c.by) parts.push(esc(c.by));
  if (c.trigger === 'manual') parts.push('/compact');
  else if (c.by && c.phase === 'done') parts.push(t('tr.crunch.auto'));
  if (running) {
    parts.push(c.before ? t('tr.crunch.running', { before: tokK(c.before) }) : t('tr.crunch.runningNoNum'));
    if (c.chars) parts.push(t('tr.crunch.chars', { n: c.chars.toLocaleString() }));
  } else if (c.phase === 'done') {
    if (c.before && c.after) parts.push(`${tokK(c.before)} → ${tokK(c.after)} tok`);
    else if (c.before) parts.push(t('tr.crunch.from', { before: tokK(c.before) }));
    if (c.turns) parts.push(t('tr.crunch.turns', { n: c.turns }));
    if (c.tools) parts.push(t('tr.crunch.tools', { n: c.tools }));
  } else if (c.phase === 'failed') parts.push(t(c.by ? 'tr.crunch.failedHarness' : 'tr.crunch.failed', { reason: esc(c.reason || '?') }));
  else if (c.phase === 'full') parts.push(t('tr.crunch.full', { before: tokK(c.before || 0), limit: tokK(c.limit || 0) }));
  else if (c.phase === 'none') parts.push(t('tr.crunch.none'));
  el.className = `crunch-line${running ? ' run' : ''}${warn ? ' warn' : ''}${c.summary ? ' has-sum' : ''}`;
  el.title = t('tr.crunch.title');
  const open = !!el.querySelector('.crunch-sum:not([hidden])');
  el.innerHTML = `<button type="button" class="crunch-head"><i>${ic('hammer')}</i><b>CRUNCH${running ? '…' : ''}</b>${parts.length ? `<span>${parts.join(' · ')}</span>` : ''}${c.summary ? `<em>${t(open ? 'tr.crunch.hide' : 'tr.crunch.show')}</em>` : ''}</button>${c.summary ? `<pre class="crunch-sum"${open ? '' : ' hidden'}></pre>` : ''}`;
  const pre = el.querySelector('.crunch-sum');
  if (pre) pre.textContent = c.summary;
  el.querySelector('.crunch-head').addEventListener('click', () => {
    const p = el.querySelector('.crunch-sum');
    if (!p) return;
    p.hidden = !p.hidden;
    const em = el.querySelector('.crunch-head em');
    if (em) em.textContent = t(p.hidden ? 'tr.crunch.show' : 'tr.crunch.hide');
  });
}

class AssistantView {
  constructor(tr, model) {
    this.tr = tr;
    this.root = document.createElement('div');
    this.root.className = 'msg ai live';
    this.root.innerHTML = `<div class="msg-head"><span class="who">AGENT</span><span class="model">${esc(model || '')}</span></div><div class="blocks"></div><div class="msg-foot"></div>`;
    this.blocks = this.root.querySelector('.blocks');
    this.foot = this.root.querySelector('.msg-foot');
    // Re-evaluate bottom close bar when a single tool/thinking <details> opens or closes (toggle does not bubble).
    this.blocks.addEventListener('toggle', () => {
      if (this.folds() && (this.workOpen || this.segOpen.size)) this.paintWorkSoon();
    }, true);
    this.last = null;
    this.tools = new Map();
    this.wfs = new Map();
    this.pending = false;
    this.pics = new Set(); // pictures already shown in this reply
    this.dids = {}; // orchestrator: taskId → { did, attempt } (makes workflow members clickable)
    this.thinks = new Set(); // thinking blocks not closed yet (thinkingEnd)
    this.folded = []; // older blocks kept off the page, oldest first (TURN_SHOW); placeholders first (isGhost)
    this.shown = 0; // blocks on the page
    this.foldRow = null;
    this.foldSeen = null;
    this.nBlocks = 0; // blocks made so far, built or not: a block's place in its turn (el._bi, a placeholder's index)
    this.ghostNow = false; // drawStored: a block the next event makes is a placeholder, not built
    this.keepAll = false; // no folding (a view that builds blocks for another one)
    this.extras = true; // false: no skill card under the turn (a view that only counts or builds blocks)
    this.source = null; // drawStored: build(from, to) makes the placeholders' blocks
    this.stored = false; // a turn that ended, drawn from its record (main.js drawTurns): no waiting time counts on
    this.pwait = null; // a CrunchServer partner's waiting line not picked up yet (partner)
    // the turn's work folded under one line (paintWork): its steps counted, built or not (placeholders too); the
    // answer's blocks (markFinal); in-progress and incomplete turns stay open by default, only completed turns fold,
    // and manual open/close choices are kept across updates and session switches
    this.counts = { steps: 0, tool: 0, think: 0, appr: 0, fail: 0 };
    this.completed = false; // true only after finish() confirms a completed ('ok') turn
    this.workOpen = tr.foldWork;
    this.workPref = null; // user's explicit open/close choice in single-bar mode (null = default)
    this.workPrefAt = null; // nBlocks when workPref was set (so only earlier segments inherit it on split)
    this.workRow = null;
    this.workRowBottom = null;
    this.workQueued = false;
    this.segMap = new Map(); // segmented mode (steer / ask-card / mid-reply): segment anchor element → top .turn-work element
    this.segBottomMap = new Map(); // segmented mode: segment anchor element → bottom .turn-work element (while expanded)
    this.segOpen = new Set(); // segmented mode: segment anchor elements currently expanded
    this.segPref = new Map(); // segmented mode: stable segment start block index → user's explicit boolean choice
    this.segKeyMap = new Map(); // segmented mode: segment anchor element → stable start block index
    this._prefLoaded = false;
    this.firstDividerBlock = null;
    this.hasMidFinal = false;
    this.lastStepIdx = -1; // probe helper: index of newest non-text/non-think work step before a choice card
    this.finals = [];
    this.lastWork = null;
    this.writing = false;
  }

  push(el, kind) {
    el._bi = this.nBlocks++;
    el._wk = kind;
    if (kind !== 'text' && kind !== 'think' && kind !== 'ask') this.lastStepIdx = el._bi;
    this.blocks.appendChild(el);
    this.shown++;
    this.last = { el, kind };
    this.count(kind);
    this.markFinal();
    this.paintWorkSoon();
    this.trim();
    this.tr.scroll();
  }

  // a block counted, not built (ghostNow): a placeholder at the end of the folded list (extra: what later events
  // need from it). It is older than every block built after it
  ghost(kind, extra = {}) {
    const g = { ghost: true, kind, index: this.nBlocks++, ...extra };
    if (kind !== 'text' && kind !== 'think' && kind !== 'ask') this.lastStepIdx = g.index;
    this.folded.push(g);
    this.last = { el: g, kind };
    this.count(kind);
    return g;
  }

  // ── the turn's work under one line ──
  // The LOG shows a turn as its prompt, one line for its work and its answer. The work (thinking, tools, commands,
  // edits, the RAID's and the Swarm's lines…) is folded under that line; a press on it shows every step as before,
  // and folds them again. What needs you stays in sight while folded (style.css .work-folded): a BOSS that waits, a
  // choice card not answered, PARTY SELECT and the rules' or SAVE POINT's gate still open, a request waiting for a
  // partner, a GameMaster tool held for you, an error, your own lines (TELL NOW, the desk), a RAID's report, the
  // pictures the answer names. While the turn runs, the line says its newest step; the text being written shows.
  // A view that only builds or counts blocks for another one (extras off, keepAll) has no line.
  folds() {
    return this.tr.foldWork && this.extras && !this.keepAll;
  }

  count(kind) {
    const c = this.counts;
    if (kind === 'tool') c.tool++;
    else if (kind === 'think') c.think++;
    if (!NOT_STEPS.has(kind)) c.steps++;
  }

  // whether this turn needs chronological per-segment work bars (steer line, choice card, or kept mid-turn user reply)
  hasDivider() {
    if (this.hasMidFinal) return true;
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
      if (isSteerEl(n) || isAskEl(n)) return true;
    }
    return false;
  }

  // the answer: the text blocks at the end of the turn, past nothing but its pictures, an error or your own lines
  // (.final; style.css shows them while the work is folded). In addition, keeps:
  //   - the AI's reply right after each mid-turn steer line
  //   - the AI's explanation right before each choice card (.ask-card)
  //   - substantial user-facing mid-turn replies (structured markdown, long multi-paragraph body, or >= 15 s idle gap
  //     before the next work step, e.g. reactive subagent wakeup)
  // The block before the trailing answer is the newest step (lastWork).
  markFinal() {
    if (!this.folds()) return;
    for (const n of this.finals) n.classList.remove('final');
    this.finals = [];
    this.hasMidFinal = false;
    const finalSet = new Set();
    const addFinal = (x) => {
      if (finalSet.has(x)) return;
      finalSet.add(x);
      x.classList.add('final');
      this.finals.push(x);
    };
    this.lastWork = null;
    let end = this.blocks.lastElementChild;
    while (end && end.classList.contains('turn-work')) end = end.previousElementSibling;
    this.writing = !!end && end.classList.contains('md');
    let media = [];
    for (let n = end; n; n = n.previousElementSibling) {
      if (n.classList.contains('turn-work')) continue;
      // A usage limit or context update can follow the last delta. Only skip trailing
      // status lines: a notice between progress and the answer still separates them.
      if (!finalSet.size && n.matches('.notice, .ctx-line, .crunch-line')) continue;
      if (n.classList.contains('md')) {
        for (const x of [n, ...media]) addFinal(x);
        media = [];
      } else if (n.matches(ANSWER_MEDIA)) media.push(n);
      else if (!n.matches(PAST_ANSWER)) {
        this.lastWork = n;
        break;
      }
    }
    // Pass 2: steer replies, choice-card preambles, and substantial/time-gapped mid-turn user replies
    let awaiting = null;
    let collecting = false;
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
      if (n.classList.contains('turn-work')) continue;
      if (isSteerEl(n)) {
        awaiting = n._readAfter != null ? n._readAfter : n._bi != null ? n._bi + 1 : 0;
        collecting = false;
      } else if (isAskEl(n)) {
        awaiting = null;
        collecting = false;
        let askMedia = [];
        for (let p = n.previousElementSibling; p; p = p.previousElementSibling) {
          if (p.classList.contains('turn-work') || p.classList.contains('think')) continue;
          if (p.classList.contains('md')) {
            for (const x of [p, ...askMedia]) addFinal(x);
            askMedia = [];
          } else if (p.matches(ANSWER_MEDIA)) askMedia.push(p);
          else if (!p.matches(PAST_ANSWER)) break;
        }
      } else if (collecting) {
        if (n.classList.contains('md') || n.matches(ANSWER_MEDIA)) addFinal(n);
        else if (!n.matches(PAST_ANSWER)) {
          collecting = false;
          awaiting = null;
        }
      } else if (awaiting != null) {
        if (n.classList.contains('md') && (n._bi == null || n._bi >= awaiting) && (n === end || /\S/.test(n.src || ''))) {
          addFinal(n);
          collecting = true;
          awaiting = null;
        }
      }
      // Mid-turn user-facing reply (before further work steps)
      if (n.classList.contains('md') && !finalSet.has(n) && /\S/.test(n.src || '')) {
        const afterMedia = [];
        let nextStep = null;
        for (let q = n.nextElementSibling; q; q = q.nextElementSibling) {
          if (q.classList.contains('turn-work')) continue;
          if (q.matches(ANSWER_MEDIA)) {
            afterMedia.push(q);
            continue;
          }
          if (q.matches(PAST_ANSWER)) continue;
          nextStep = q;
          break;
        }
        const byGap = nextStep && Number.isFinite(n._tEnd) && Number.isFinite(nextStep._tStart) && nextStep._tStart - n._tEnd >= REPLY_GAP_MS;
        if (nextStep && (isUserReplyText(n.src) || byGap)) {
          addFinal(n);
          for (const m of afterMedia) addFinal(m);
          this.hasMidFinal = true;
        }
      }
    }
  }

  // a picture the answer names that was shown under a tool's row (one picture once per reply): its row stays in sight
  // while the work is folded
  keepNamedMedia() {
    if (!this.folds()) return;
    const named = new Set();
    for (const m of this.finals) if (m.classList.contains('md')) for (const p of imagesInMarkdown(m.src)) named.add(p.src);
    for (const row of this.blocks.querySelectorAll(':scope > .log-media')) row.classList.toggle('named', !row.classList.contains('final') && !!row.seen && [...row.seen].some((s) => named.has(s)));
  }

  // the line, at most once a frame while the turn runs
  paintWorkSoon() {
    if (this.workQueued || !this.folds()) return;
    this.workQueued = true;
    requestAnimationFrame(() => {
      this.workQueued = false;
      this.paintWork();
    });
  }

  // the newest step in a few words: a tool's name and what it works on, THINKING, a BOSS's name with its tool and
  // target, who asks on a choice card, or the words of the block's parts
  nowText() {
    if (this.writing) return t('tr.work.writing');
    let n = this.lastWork;
    if (!n || n === this.foldRow) return '';
    // the LAB card stays under the run's lines (pinLabCard): the newest step is the line above it, not its head
    if (n.classList.contains('lab-card')) {
      let p = n.previousElementSibling;
      while (p && p.classList.contains('turn-work')) p = p.previousElementSibling;
      if (p && p.classList.contains('sw-line')) n = p;
    }
    const part = (sel) => ((n.querySelector(sel) || {}).textContent || '').trim();
    const has = (cls) => n.classList.contains(cls);
    // (a card: the words of its head, ".wf-head", ".rr-head"…; a line: its parts)
    const head = n.querySelector(':scope > [class*="-head"]');
    const s = has('tool') ? `${part('.tname')} ${part('.targ')}` : has('think') ? 'THINKING' : has('appr') ? `${part('b')} ${part('code')} ${part('.appr-target')}` : has('ask-card') ? part('.ask-who') : head ? head.textContent : [...n.children].map((c) => c.textContent.trim()).filter(Boolean).join(' ') || n.textContent;
    return String(s).replace(/\s+/g, ' ').trim().slice(0, 160);
  }

  loadWorkPref() {
    if (this._prefLoaded || !this.tr.sid || !this.turnId) return;
    this._prefLoaded = true;
    const saved = getWorkPref(this.tr.sid, this.turnId);
    if (!saved) return;
    if (saved.work !== null && this.workPref === null) {
      this.workPref = saved.work;
      this.workPrefAt = saved.workAt;
    }
    for (const [k, v] of saved.segs) {
      if (!this.segPref.has(k)) this.segPref.set(k, v);
    }
  }

  // Stable key for a work segment: its earliest block index (invariant across trim(), reveal(), and drawStored())
  segKeyOf(seg, fallback) {
    const first = seg.anchor;
    if (first === this.foldRow) {
      const oldest = this.folded[0];
      if (oldest) {
        if (oldest.index != null) return oldest.index;
        if (oldest._bi != null) return oldest._bi;
      }
      return 0;
    }
    return first && first._bi != null ? first._bi : fallback;
  }

  // Collapsed state renders a full-width 1-line summary <button>; expanded state renders a non-clickable
  // hairline divider <div> containing a compact upward-chevron pill close <button> so the two cannot be confused.
  renderWorkEl(cur, c, { live, open, now, seg, bottom, onToggle }) {
    if (!open) {
      if (!cur || cur.tagName !== 'BUTTON') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `turn-work${seg ? ' seg-work' : ''}`;
        b.addEventListener('click', () => onToggle());
        if (cur && cur.parentNode) cur.replaceWith(b);
        cur = b;
      }
      const parts = [c.tool && t('tr.work.tools', { n: c.tool }), c.think && t('tr.work.thinks', { n: c.think }), c.appr && t('tr.work.bosses', { n: c.appr }), c.fail && t('tr.work.failed', { n: c.fail })].filter(Boolean);
      if (!parts.length) parts.push(t('tr.work.steps', { n: c.steps }));
      const stepNow = live ? now : '';
      const sig = `0|${live ? 1 : 0}|${parts.join(' · ')}|${stepNow}`;
      if (cur._sig === sig) return cur;
      cur._sig = sig;
      cur.classList.remove('open');
      cur.classList.toggle('run', live);
      cur.setAttribute('aria-expanded', 'false');
      cur.title = t('tr.work.openTitle');
      cur.innerHTML = `<i class="tw-arrow" aria-hidden="true">▸</i><b class="tw-name">${esc(t(live ? 'tr.work.live' : 'tr.work.label'))}</b><span class="tw-parts">${esc(parts.join(' · '))}</span><span class="tw-now">${stepNow ? esc(t('tr.work.now', { step: stepNow })) : ''}</span><em class="tw-act">${esc(t('tr.work.open'))}</em>`;
      return cur;
    }
    if (!cur || cur.tagName !== 'DIV') {
      const d = document.createElement('div');
      d.className = `turn-work open${seg ? ' seg-work' : ''}${bottom ? ' turn-work-bottom' : ''}`;
      if (cur && cur.parentNode) cur.replaceWith(d);
      cur = d;
    }
    const showLive = live && !bottom;
    const closeLabel = t('tr.work.close');
    const liveLabel = showLive ? t('tr.work.live') : '';
    const sig = `1|${showLive ? 1 : 0}|${bottom ? 1 : 0}|${closeLabel}|${liveLabel}`;
    if (cur._sig === sig) return cur;
    cur._sig = sig;
    cur.classList.add('open');
    cur.classList.toggle('run', showLive);
    cur.innerHTML = `${showLive ? `<span class="tw-live">${esc(liveLabel)}</span>` : ''}<span class="tw-rule" aria-hidden="true"></span><button type="button" class="tw-close" aria-expanded="true" title="${esc(t('tr.work.closeTitle'))}"><svg class="tw-chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.25 7.75 6 4l3.75 3.75" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${esc(closeLabel)}</span></button><span class="tw-rule" aria-hidden="true"></span>`;
    cur.querySelector('.tw-close').addEventListener('click', () => onToggle());
    return cur;
  }

  clearSegWork() {
    if (!this.segMap.size && !this.segBottomMap.size) return;
    for (const b of this.segMap.values()) b.remove();
    for (const b of this.segBottomMap.values()) b.remove();
    this.segMap.clear();
    this.segBottomMap.clear();
    this.segOpen.clear();
    this.segKeyMap.clear();
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) n.classList.remove('seg-open');
  }

  workItems() {
    const items = [];
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
      if (n.classList.contains('turn-work') || n.matches(STAY_SHOWN)) continue;
      items.push(n);
    }
    return items;
  }

  // Only completed turns fold by default; in-progress and stopped/failed turns stay expanded unless manually folded.
  // In a turn with mid-turn steer lines, choice cards or kept mid-turn replies, each contiguous run of work gets its
  // own inline bar in chronological order. While expanded, the top shows a thin divider with a small close pill;
  // a matching bottom close pill is added only when the expanded section is longer than a couple of compact lines.
  paintWork() {
    if (!this.folds() || !this.counts.steps) return;
    this.loadWorkPref();
    const live = this.root.classList.contains('live') && !this.stored;
    const defaultOpen = !this.completed;
    if (this.hasDivider()) {
      this.paintSegWork(live, defaultOpen);
      return;
    }
    this.clearSegWork();
    this.workOpen = this.workPref !== null ? this.workPref : defaultOpen;
    this.root.classList.toggle('work-folded', !this.workOpen);
    const now = live ? this.nowText() : '';
    const topEl = this.renderWorkEl(this.workRow, this.counts, {
      live,
      open: this.workOpen,
      now,
      seg: false,
      bottom: false,
      onToggle: () => this.toggleWork(false),
    });
    if (topEl !== this.workRow || topEl.parentNode !== this.root || topEl.nextElementSibling !== this.blocks) {
      this.root.insertBefore(topEl, this.blocks);
    }
    this.workRow = topEl;
    const items = this.workItems();
    if (this.workOpen && needsBottomWork(items, this.foldRow)) {
      const bb = this.renderWorkEl(this.workRowBottom, this.counts, {
        live,
        open: true,
        now,
        seg: false,
        bottom: true,
        onToggle: () => this.toggleWork(true),
      });
      this.workRowBottom = bb;
      // Place bottom bar right after the last block that folds (above a LAB card, which stays shown), or at end of
      // .blocks. Looked for from lastWork back: a notice after the answer folds too, but the bar stays above the answer
      let beforeEl = null;
      const foldable = new Set(items);
      let lastItem = this.lastWork;
      while (lastItem && !foldable.has(lastItem)) lastItem = lastItem.previousElementSibling;
      if (!lastItem) lastItem = this.lastWork;
      if (lastItem && lastItem.parentNode === this.blocks) {
        let next = lastItem.nextElementSibling;
        while (next && next.classList.contains('turn-work')) next = next.nextElementSibling;
        beforeEl = next;
      } else {
        for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
          if (n.classList.contains('final')) {
            beforeEl = n;
            break;
          }
        }
      }
      if (bb.parentNode !== this.blocks || bb.nextElementSibling !== beforeEl) {
        this.blocks.insertBefore(bb, beforeEl);
      }
    } else if (this.workRowBottom) {
      this.workRowBottom.remove();
      this.workRowBottom = null;
    }
  }

  paintSegWork(live, defaultOpen) {
    // Switching from single top bar (or restoring a single-bar choice on a split turn):
    // carry explicit manual choice ONLY to segments that already existed when the user toggled (key < workPrefAt)
    const carryPref = this.workPref;
    const carryAt = this.workPrefAt;
    if (this.workRow) {
      this.workRow.remove();
      this.workRow = null;
    }
    if (this.workRowBottom) {
      this.workRowBottom.remove();
      this.workRowBottom = null;
    }
    this.workOpen = false;
    this.workPref = null;
    this.workPrefAt = null;
    this.root.classList.add('work-folded');

    const segs = [];
    let cur = null;
    const flush = () => {
      if (cur && cur.items.length) segs.push(cur);
      cur = null;
    };
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
      if (n.classList.contains('turn-work')) continue;
      if (n.matches(STAY_SHOWN)) {
        if (isSteerEl(n) || isAskEl(n)) {
          flush();
          for (const s of segs) s.followedByDivider = true;
        } else {
          flush();
        }
        continue;
      }
      if (!cur) cur = { anchor: n, items: [], counts: { steps: 0, tool: 0, think: 0, appr: 0, fail: 0 }, followedByDivider: false };
      cur.items.push(n);
      if (n === this.foldRow) {
        for (const g of this.folded) countBlock(cur.counts, g);
      } else {
        countBlock(cur.counts, n);
      }
    }
    flush();

    const used = new Set();
    const openEls = new Set();
    this.segKeyMap.clear();
    let carriedAny = false;
    segs.forEach((seg, idx) => {
      if (!seg.counts.steps) seg.counts.steps = seg.items.length;
      const anchor = seg.anchor;
      const segKey = this.segKeyOf(seg, idx);
      used.add(anchor);
      this.segKeyMap.set(anchor, segKey);
      if (carryPref !== null && !this.segPref.has(segKey) && (carryAt == null || segKey < carryAt)) {
        this.segPref.set(segKey, carryPref);
        saveWorkPref(this.tr.sid, this.turnId, { segKey, open: carryPref, clearWork: true });
        carriedAny = true;
      }
      const open = this.segPref.has(segKey) ? this.segPref.get(segKey) : defaultOpen;
      if (open) this.segOpen.add(anchor);
      else this.segOpen.delete(anchor);
      const isLast = idx === segs.length - 1;
      const segLive = live && isLast && (!seg.followedByDivider || (!this.writing && seg.items.includes(this.lastWork)));
      const now = segLive ? this.nowText() : '';
      const b = this.renderWorkEl(this.segMap.get(anchor) || null, seg.counts, {
        live: segLive,
        open,
        now,
        seg: true,
        bottom: false,
        onToggle: () => this.toggleSeg(anchor, false),
      });
      this.segMap.set(anchor, b);
      if (b.parentNode !== this.blocks || b.nextElementSibling !== anchor) this.blocks.insertBefore(b, anchor);
      if (open) {
        for (const el of seg.items) openEls.add(el);
        if (needsBottomWork(seg.items, this.foldRow)) {
          const bb = this.renderWorkEl(this.segBottomMap.get(anchor) || null, seg.counts, {
            live: segLive,
            open: true,
            now,
            seg: true,
            bottom: true,
            onToggle: () => this.toggleSeg(anchor, true),
          });
          this.segBottomMap.set(anchor, bb);
          const lastItem = seg.items[seg.items.length - 1];
          if (bb.parentNode !== this.blocks || lastItem.nextElementSibling !== bb) this.blocks.insertBefore(bb, lastItem.nextElementSibling);
        } else if (this.segBottomMap.has(anchor)) {
          this.segBottomMap.get(anchor).remove();
          this.segBottomMap.delete(anchor);
        }
      } else if (this.segBottomMap.has(anchor)) {
        this.segBottomMap.get(anchor).remove();
        this.segBottomMap.delete(anchor);
      }
    });
    if (carryPref !== null && !carriedAny) saveWorkPref(this.tr.sid, this.turnId, { clearWork: true });
    for (const [anchor, b] of this.segMap) {
      if (!used.has(anchor)) {
        b.remove();
        this.segMap.delete(anchor);
        this.segOpen.delete(anchor);
        if (this.segBottomMap.has(anchor)) {
          this.segBottomMap.get(anchor).remove();
          this.segBottomMap.delete(anchor);
        }
      }
    }
    for (let n = this.blocks.firstElementChild; n; n = n.nextElementSibling) {
      if (!n.classList.contains('turn-work')) n.classList.toggle('seg-open', openEls.has(n));
    }
  }

  focusWorkEl(el) {
    if (!el || !el.isConnected) return;
    const btn = el.tagName === 'BUTTON' ? el : el.querySelector('button.tw-close');
    if (btn) btn.focus({ preventScroll: true });
  }

  toggleSeg(anchor, fromBottom = false) {
    const closing = this.segOpen.has(anchor);
    const topEl = this.segMap.get(anchor);
    const bottomEl = this.segBottomMap.get(anchor);
    const fromEl = fromBottom && bottomEl ? bottomEl : topEl;
    const hadFocus = !!fromEl && (document.activeElement === fromEl || fromEl.contains(document.activeElement));
    const apply = () => {
      const nextOpen = !closing;
      const segKey = this.segKeyMap.get(anchor);
      if (segKey != null) {
        this.segPref.set(segKey, nextOpen);
        saveWorkPref(this.tr.sid, this.turnId, { segKey, open: nextOpen });
      }
      this.paintWork();
      if (hadFocus) this.focusWorkEl(this.segMap.get(anchor));
    };
    if (closing && fromBottom && bottomEl) this.tr.keepClosedAt(() => this.segMap.get(anchor), bottomEl, apply);
    else this.tr.keepPlace(() => this.segMap.get(anchor), apply);
  }

  // a press on the line: the work shown or folded again, the line kept where it is on the screen
  toggleWork(fromBottom = false) {
    const closing = this.workOpen;
    const fromEl = fromBottom && this.workRowBottom ? this.workRowBottom : this.workRow;
    const hadFocus = !!fromEl && (document.activeElement === fromEl || fromEl.contains(document.activeElement));
    const apply = () => {
      const nextOpen = !closing;
      this.workPref = nextOpen;
      this.workPrefAt = this.nBlocks;
      this.workOpen = nextOpen;
      saveWorkPref(this.tr.sid, this.turnId, { work: nextOpen, workAt: this.workPrefAt });
      this.root.classList.toggle('work-folded', !this.workOpen);
      this.paintWork();
      if (hadFocus) this.focusWorkEl(this.workRow);
    };
    if (closing && fromBottom && this.workRowBottom) this.tr.keepClosedAt(() => this.workRow, this.workRowBottom, apply);
    else this.tr.keepPlace(() => this.workRow, apply);
  }

  // A finished turn drawn at once (a session opened, an older page of it): only the blocks it shows are built.
  // A first pass counts which event makes each block (a view that builds nothing). Then the events before the one
  // that makes the first shown block make placeholders: their ids are kept, so a later event that changes such a
  // block changes nothing on the page, as for a folded block. "＋ 作業過程を表示" builds a page of them (build):
  // the same blocks, in the same order, with the same content as when every block was built at once.
  // apply(view, ev): draws one event (main.js viewEvent)
  drawStored(events, apply) {
    const probe = new AssistantView(this.tr, '');
    probe.ghostNow = true;
    probe.extras = false;
    const made = []; // made[b]: the event that makes block b
    events.forEach((ev, i) => {
      const n = probe.nBlocks;
      apply(probe, ev);
      for (let b = n; b < probe.nBlocks; b++) made.push(i);
    });
    let divAt = probe.firstDividerBlock;
    // Also prevent ghosting of substantial or time-gapped mid-turn user replies
    for (let gi = 0; gi < probe.folded.length; gi++) {
      const g = probe.folded[gi];
      if (!g || g.kind !== 'text' || !/\S/.test(g.src || '')) continue;
      let nextStep = null;
      for (let gj = gi + 1; gj < probe.folded.length; gj++) {
        const cand = probe.folded[gj];
        if (!cand || NOT_STEPS.has(cand.kind)) continue;
        nextStep = cand;
        break;
      }
      if (!nextStep) continue;
      const byGap = Number.isFinite(g._tEnd) && Number.isFinite(nextStep._tStart) && nextStep._tStart - g._tEnd >= REPLY_GAP_MS;
      if (isUserReplyText(g.src) || byGap) {
        if (divAt == null || g.index < divAt) divAt = g.index;
        break;
      }
    }
    const keepFrom = divAt != null ? Math.min(made.length - TURN_SHOW, Math.max(made.length - TURN_STEER_SHOW, divAt)) : made.length - TURN_SHOW;
    const first = keepFrom > 0 ? made[keepFrom] : 0;
    events.forEach((ev, i) => {
      this.ghostNow = i < first;
      apply(this, ev);
    });
    this.ghostNow = false;
    this.markFinal();
    this.keepNamedMedia();
    this.paintWork(); // (a turn joined while it runs has no finish() yet: its line now)
    if (!first) return;
    // blocks from … to-1, built by a view off the page that plays the events again and builds only the blocks the
    // events between them make. → Map block place → [the block, the lines put under it (its pictures)]
    const build = (from, to) => {
      const v = new AssistantView(this.tr, '');
      v.keepAll = true;
      v.extras = false;
      v.turnId = this.turnId;
      v.stored = true; // (an older block: its waiting time, if any, is the one the record shows)
      const lo = made[from];
      let hi = to < made.length ? made[to] : events.length;
      if (to < made.length && to > 0 && made[to] === made[to - 1]) hi++; // one event made both blocks
      const quiet = this.tr.quiet;
      this.tr.quiet = true; // as when the turn was drawn: nothing scrolls, its pictures call for nothing
      try {
        events.forEach((ev, i) => {
          v.ghostNow = i < lo || i >= hi;
          apply(v, ev);
        });
        v.ghostNow = false;
        v.thinkingEnd(); // as finish() closes the thinking blocks left open
      } finally {
        this.tr.quiet = quiet;
      }
      const got = new Map();
      let cur = null;
      for (const n of [...v.blocks.children]) {
        if (n._bi != null) {
          cur = n._bi >= from && n._bi < to ? [n] : null;
          if (cur) got.set(n._bi, cur);
        } else if (cur) cur.push(n);
      }
      return got;
    };
    this.source = { build };
    this.renderFold();
    this.paintWork();
  }

  // the placeholders among the next page to show are built now: only those
  buildGhosts() {
    const want = this.folded.slice(-TURN_PAGE).filter(isGhost);
    if (!want.length || !this.source) return;
    const got = this.source.build(want[0].index, want[want.length - 1].index + 1);
    this.folded = this.folded.flatMap((g) => (isGhost(g) && got.has(g.index) ? got.get(g.index) : [g]));
  }

  // keep only the newest TURN_SHOW blocks on the page (or TURN_STEER_SHOW while a turn has mid-turn steers or choice
  // cards so earlier steer lines, choice cards and their adjacent text stay visible). Not while you read this turn
  // further up (nothing is taken away from under you); once you follow the newest line again the extra ones fold away
  trim() {
    const limit = this.firstDividerBlock != null || this.hasMidFinal ? TURN_STEER_SHOW : TURN_SHOW;
    if (this.keepAll || this.shown <= limit) return;
    if (!this.tr.quiet && !this.tr.follow) return;
    let n = this.foldRow ? this.foldRow.nextElementSibling : this.blocks.firstElementChild;
    while (this.shown > limit && n && n !== this.last.el) {
      const next = n.nextElementSibling;
      // (a LAB card is never folded away: its counts and buttons are for the whole run)
      if (n.classList.contains('turn-work') || n.classList.contains('lab-card')) {
        n = next;
        continue;
      }
      n.remove();
      this.folded.push(n);
      this.shown--;
      n = next;
    }
    this.renderFold();
  }

  // put the newest TURN_PAGE folded blocks back on the page, above the ones shown, keeping your place
  reveal() {
    if (!this.folded.length) return;
    this.buildGhosts();
    // a placeholder that could not be built (it never happens: the same events make the same blocks) is left out
    const page = this.folded.splice(-TURN_PAGE).filter((n) => !isGhost(n));
    const anchor = this.foldRow ? this.foldRow.nextElementSibling : this.blocks.firstElementChild;
    this.tr.keepPlace(anchor, () => {
      const frag = document.createDocumentFragment();
      for (const n of page) frag.appendChild(n);
      this.blocks.insertBefore(frag, anchor);
      this.shown += page.length;
      this.renderMd();
      this.renderFold();
      this.markFinal();
      this.paintWork();
    });
  }

  // "＋ 作業過程を表示" at the top of the turn while blocks are folded; it opens a page by a click, or when it
  // comes into view as you scroll up
  renderFold() {
    if (!this.folded.length) {
      if (this.foldRow) this.foldRow.remove();
      this.foldRow = null;
      if (this.foldSeen) this.foldSeen.disconnect();
      this.foldSeen = null;
      return;
    }
    if (!this.foldRow) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'turn-fold';
      b.addEventListener('click', () => this.reveal());
      this.foldRow = b;
      if (typeof IntersectionObserver !== 'undefined') {
        this.foldSeen = new IntersectionObserver((list) => {
          if (list.some((e) => e.isIntersecting) && !this.tr.follow) this.reveal();
        }, { root: this.tr.root, rootMargin: '300px 0px 0px 0px' });
        this.foldSeen.observe(b);
      }
    }
    const first = this.blocks.firstElementChild;
    const afterSeg = first && first.classList.contains('seg-work') ? first.nextElementSibling : first;
    if (afterSeg !== this.foldRow) this.blocks.insertBefore(this.foldRow, afterSeg);
    this.foldRow.textContent = t('tr.fold.more', { n: this.folded.length, k: Math.min(TURN_PAGE, this.folded.length) });
  }

  // markdown blocks on the page whose text changed since they were drawn
  renderMd() {
    this.blocks.querySelectorAll('.md').forEach((m) => {
      if (m.rendered !== m.src.length) {
        // GameMaster woken with nothing to tell answers "[quiet]" alone (server/gm/notify.js): one line instead
        if (/^\s*\[quiet\]\s*$/i.test(m.src)) {
          m.classList.add('gm-quiet');
          m.textContent = t('gmaster.quiet.line');
          m.rendered = m.src.length;
          return;
        }
        m.classList.remove('gm-quiet');
        renderLogMarkdown(m, m.src);
        m.rendered = m.src.length;
        const pics = imagesInMarkdown(m.src);
        const row = pics.length ? addThumbs(m, this.tr.sid, pics, { seen: this.pics, announce: !this.tr.quiet }) : null;
        // the answer's own pictures are part of it while the work is folded; a picture it names under a tool's row too
        if (m.classList.contains('final')) {
          if (row && !row.classList.contains('final')) {
            row.classList.add('final');
            this.finals.push(row);
          }
          if (pics.length) this.keepNamedMedia();
        }
      }
    });
  }

  thinkBlock(at = null) {
    if (!this.last || this.last.kind !== 'think') {
      if (this.ghostNow) return this.ghost('think', Number.isFinite(at) ? { _tStart: at } : {});
      const d = document.createElement('details');
      d.className = 'think';
      d.open = true;
      d.innerHTML = '<summary><span class="think-dot"></span>THINKING <span class="n"></span></summary><div class="think-body"></div>';
      d.tokens = 0;
      d.startedAt = at;
      if (Number.isFinite(at)) d._tStart = at;
      this.thinks.add(d);
      this.push(d, 'think');
    } else if (Number.isFinite(at) && this.last.el && this.last.el._tStart == null) {
      this.last.el._tStart = at;
    }
    return this.last.el;
  }

  // a thinking block began (its text may never come: Opus 5.5 sends none)
  thinkingStart(at = null) {
    this.thinkBlock(at);
  }

  thinking(text, at = null) {
    const d = this.thinkBlock(at);
    if (isGhost(d)) return;
    d.querySelector('.think-body').textContent += text;
    d.tokens += text.length;
    d.querySelector('.n').textContent = `${fmt(d.tokens)} chars`;
    this.tr.scroll();
  }

  // every thinking block still open, on the page or folded (this.thinks: not a search of the folded blocks, which
  // are thousands in a long turn)
  thinkingEnd(at = null) {
    const open = [...this.thinks];
    this.thinks.clear();
    open.forEach((d) => {
      // no text came: how long it thought, and that the text was not sent
      if (!d.tokens) {
        const secs = d.startedAt && at ? Math.max(0, (at - d.startedAt) / 1000) : null;
        d.querySelector('.n').textContent = secs != null ? t('tr.thinkHiddenFor', { s: secs.toFixed(1) }) : t('tr.thinkHidden');
        d.classList.add('hidden-text');
      }
      d.open = false;
      d.classList.add('done');
    });
    if (this.last && this.last.kind === 'think') this.last = { el: this.last.el, kind: 'think-done' };
  }

  text(text, at = null, endAt = null) {
    const tEnd = Number.isFinite(endAt) ? endAt : Number.isFinite(at) ? at : null;
    if (!this.last || this.last.kind !== 'text') {
      if (this.ghostNow) {
        const g = this.ghost('text', { src: '', ...(Number.isFinite(at) ? { _tStart: at } : {}), ...(tEnd != null ? { _tEnd: tEnd } : {}) });
        if (text && g.src.length < GHOST_TEXT_MAX) g.src += String(text).slice(0, GHOST_TEXT_MAX - g.src.length);
        return;
      }
      const div = document.createElement('div');
      div.className = 'md';
      div.src = '';
      if (Number.isFinite(at)) div._tStart = at;
      if (tEnd != null) div._tEnd = tEnd;
      this.push(div, 'text');
    }
    const el = this.last.el;
    if (Number.isFinite(at) && el._tStart == null) el._tStart = at;
    if (tEnd != null) el._tEnd = tEnd;
    if (isGhost(el)) {
      if (text && (el.src || '').length < GHOST_TEXT_MAX) el.src = (el.src || '') + String(text).slice(0, GHOST_TEXT_MAX - (el.src || '').length);
      return;
    }
    el.src += text;
    // the text drawn at most TEXT_STEP apart (on the next frame after that, textLater): each draw builds the whole
    // answer's Markdown again and lays the LOG out, and a model sends 20–60 pieces a second
    if (!this.pending) {
      this.pending = true;
      textLater(this);
    }
  }

  tool(ev) {
    if (this.ghostNow) {
      this.tools.set(ev.id, this.ghost('tool', { args: ev.args, ...(Number.isFinite(ev.t) ? { _tStart: ev.t } : {}) }));
      return;
    }
    const r = rarityOf(ev.name);
    const d = document.createElement('details');
    d.className = 'tool casting';
    if (Number.isFinite(ev.t)) d._tStart = ev.t;
    d.style.setProperty('--rar', toVar(r.color));
    // an equipment's tool: its emblem (icon + name, in its colour) and the tool's own name
    const eq = ev.equip ? `<span class="tequip" style="--eq:${esc(ev.equip.color || '')}" title="${esc(ev.equip.name || '')}">${esc(equipGlyph(ev.equip.icon))} ${esc(ev.equip.name || ev.equip.id || '')}</span>` : '';
    const tname = ev.equip ? String(ev.name).slice(String(ev.name).indexOf('/') + 1) : ev.name;
    // a skill's use (server/skills/): its card on the row (icon, name, LV); a level reached says so
    const sk = ev.skill && ev.skill.name ? ev.skill : null;
    const skTitle = sk ? t(sk.levelUp ? 'skills.log.levelUp' : 'skills.log.use', { name: sk.name, lv: sk.level }) : '';
    const skill = sk ? `<span class="tskill${sk.levelUp ? ' up' : ''}" title="${esc(skTitle)}">${esc(skillGlyph(sk.look && sk.look.icon))} ${esc(sk.name)} ★${esc(sk.level)}</span>` : '';
    d.innerHTML = `<summary><span class="ico">${r.icon}</span>${eq}${skill}<span class="tname">${esc(tname)}</span><span class="targ">${esc(argsLabel(ev.args))}</span><span class="tstat"><i class="spin"></i></span></summary><pre class="tout"></pre>`;
    // one of GameMaster's tools (server/gm/tools.js): its mark and what it did, in a few words, instead of the args
    const gmLabel = gmToolLabel(tname, ev.args);
    if (gmLabel) {
      d.classList.add('gmaster-tool');
      d.querySelector('.ico').innerHTML = ic('gm');
      d.querySelector('.targ').textContent = gmLabel;
    }
    d.args = ev.args;
    if (DIFF_TOOLS.test(String(ev.name)) && this.tr.onDiff) this.diffButton(d, ev, tname);
    // a text file it read or wrote: "開く" shows the file as it is now; Claude Code's plan (ExitPlanMode): "開く" shows it
    const file = FILE_TOOLS.test(String(ev.name)) && this.tr.onOpenFile ? textFileOfArgs(ev.args) : null;
    if (file) this.openButton(d, () => this.tr.onOpenFile && this.tr.onOpenFile({ path: file.path, now: true }), 'tr.view.openTitle');
    else if (ev.name === 'ExitPlanMode' && this.tr.onDiff) this.openButton(d, () => this.tr.onDiff && this.turnId && this.tr.onDiff({ turnId: this.turnId, toolId: ev.id, name: 'ExitPlanMode', label: '' }), 'tr.view.planTitle');
    this.tools.set(ev.id, d);
    this.push(d, 'tool');
  }

  // "開く" on a tool row (before its status): open(); the rest of the row opens its output as before
  openButton(d, open, titleKey) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tdiff topen';
    b.textContent = t('tr.view.open');
    b.title = t(titleKey);
    b.addEventListener('click', (e) => {
      e.preventDefault(); // not a press on the row (its output stays as it is)
      e.stopPropagation();
      open();
    });
    d.querySelector('summary').insertBefore(b, d.querySelector('.tstat'));
  }

  // a tool that changes a file: "± 差分" on its row opens the DIFF panel (main.js → diffview.js); the rest of the row
  // opens its output as before
  diffButton(d, ev, tname) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tdiff';
    b.textContent = t('tr.diff.button');
    b.title = t('tr.diff.buttonTitle');
    b.addEventListener('click', (e) => {
      e.preventDefault(); // not a press on the row (its output stays as it is)
      e.stopPropagation();
      if (this.tr.onDiff && this.turnId) this.tr.onDiff({ turnId: this.turnId, toolId: ev.id, name: tname, label: argsLabel(ev.args) });
    });
    d.querySelector('summary').insertBefore(b, d.querySelector('.tstat'));
  }

  // the files a command really changed (server/outcome.js): a line under its row, "± 差分" opens their diffs (the DIFF
  // panel, server/diffs.js), and what happened to a protected file. A command that went on in the background may add
  // more lines later
  filesChanged(ev) {
    const files = Array.isArray(ev.files) ? ev.files : [];
    if (!files.length || this.ghostNow) return;
    const card = this.tools.get(ev.id);
    if (card && isGhost(card)) return;
    const row = document.createElement('div');
    row.className = 'tfiles';
    const n = files.length + (ev.more || 0);
    const add = files.reduce((s, f) => s + (f.add || 0), 0);
    const del = files.reduce((s, f) => s + (f.del || 0), 0);
    const head = document.createElement('span');
    head.className = 'tfiles-head';
    head.textContent = t(ev.by === 'background' ? 'tr.files.background' : 'tr.files.changed', { n, add, del });
    row.appendChild(head);
    if (this.tr.onDiff) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tdiff';
      b.textContent = t('tr.diff.button');
      b.title = t('tr.files.diffTitle');
      b.addEventListener('click', () => {
        if (this.tr.onDiff && this.turnId) this.tr.onDiff({ turnId: this.turnId, toolId: ev.id, name: String(ev.tool || ''), label: files.map((f) => f.path).join(', ') });
      });
      row.appendChild(b);
    }
    // a file of the data folder by its place below it ("データフォルダ/sessions/…"); the full path is its title
    const nameOf = (f) => (f.outside && f.dataRel ? t('tr.files.inData', { rel: f.dataRel }) : f.path);
    const names = document.createElement('span');
    names.className = 'tfiles-list';
    names.textContent = files.slice(0, 6).map((f) => `${f.status} ${nameOf(f)}`).join(' · ') + (n > 6 ? ` · ${t('tr.files.more', { n: n - 6 })}` : '');
    names.title = files.map((f) => f.path).join('\n');
    row.appendChild(names);
    const prot = (pick) => files.filter(pick).map(nameOf).join(', ');
    const lines = [
      ['restored', prot((f) => f.protected && f.restored)],
      ['restoreFailed', prot((f) => f.protected && f.restored === false)],
      ['kept', prot((f) => f.protected && f.kept)],
    ].filter(([, list]) => list);
    for (const [k, list] of lines) {
      const p = document.createElement('span');
      p.className = `tfiles-prot ${k}`;
      p.textContent = t(`tr.files.${k}`, { list });
      row.appendChild(p);
    }
    // a key file that could not be put back: what to do, on the screen that does it (server/outcome.js keyFixOf)
    for (const f of files.filter((x) => x.protected && x.restored === false && x.fix)) {
      const p = document.createElement('span');
      p.className = 'tfiles-prot tfiles-fix';
      p.textContent = t(`tr.files.fix.${f.fix}`, { file: nameOf(f), name: f.fixName || '' });
      row.appendChild(p);
    }
    if (Array.isArray(ev.who) && ev.who.length) {
      const w = document.createElement('span');
      w.className = 'tfiles-who';
      w.textContent = t('tr.files.who');
      row.appendChild(w);
    }
    if (card) card.after(row);
    else this.push(row, 'files');
    this.tr.scroll();
  }

  toolResult(ev) {
    const d = this.tools.get(ev.id);
    if (!d) return;
    if (ev.ok === false) {
      this.counts.fail++; // (the turn's line: the tools that failed)
      d._wFail = true;
      this.paintWorkSoon();
    }
    // an image file this tool wrote, read or generated: shown under the card (re-fetched, it may be new). Pictures
    // the tool returned (for a Read, the server's copy of what the agent saw) take the place of the files named in
    // its arguments, so a picture read from inside the folder is not shown twice
    const returned = Array.isArray(ev.images) ? ev.images : [];
    const named = imagesInArgs(d.args);
    // a kept copy is named by its content: its caption is the file the tool was given, when they pair up
    const pics = returned.length ? returned.map((src, i) => ({ src, alt: named.length === returned.length ? named[i].split(/[\\/]/).pop() : '' })) : ev.ok ? named : [];
    // a placeholder: only that its pictures count as shown in this reply (one picture once per reply)
    if (isGhost(d)) {
      for (const p of pics) this.pics.add(typeof p === 'string' ? p : p.src);
      return;
    }
    d.classList.remove('casting');
    d.classList.add(ev.ok ? 'ok' : 'fail');
    d.querySelector('.tstat').textContent = `${ev.ok ? '✓' : '✗'} ${ev.summary || ''}`;
    // one of GameMaster's tools deferred (server/gm/host.js defer): its card asks the user; nothing was done yet. Our
    // loop and the mock say it in the summary; a harness's summary is the answer's first words ("Deferred (d1a2b3c): …")
    const deferredWords = (v) => /^(?:Already deferred|Deferred) \(d[0-9a-f]{6}\)/.test(String(v || ''));
    if (ev.ok && (ev.summary === 'deferred' || deferredWords(ev.summary) || deferredWords(ev.output)) && d.classList.contains('gmaster-tool')) {
      const label = gmToolLabel(d.querySelector('.tname').textContent, d.args, { deferred: true });
      if (label) d.querySelector('.targ').textContent = label;
      d.classList.add('gm-deferred');
    }
    if (ev.outputCut && this.turnId && this.tr.sid) this.lazyOutput(d, ev.id);
    else d.querySelector('.tout').textContent = ev.output || '';
    const row = pics.length ? addThumbs(d, this.tr.sid, pics, { bust: true, seen: this.pics, announce: !this.tr.quiet }) : null;
    if (ev.imagesOver) {
      const note = document.createElement('div');
      note.className = 'log-img-ext log-img-over';
      note.innerHTML = `${ic('image')} `;
      note.append(t('tr.imageOver', { n: ev.imagesOver, mb: 5 }));
      (row || d).after(note);
    }
    this.tr.scroll();
  }

  // a tool's output left out of a long session's first load (lean, server/sessions.js leanEvents): asked for the first
  // time its row is opened; a failure says so in the row, and the next opening tries again
  lazyOutput(d, toolId) {
    const out = d.querySelector('.tout');
    const sid = this.tr.sid;
    const turnId = this.turnId;
    let state = 'none'; // none → loading → done
    const load = () => {
      if (!d.open || state !== 'none') return;
      state = 'loading';
      out.textContent = t('tr.outputLoading');
      api('GET', `/api/sessions/${encodeURIComponent(sid)}/output?turn=${encodeURIComponent(turnId)}&tool=${encodeURIComponent(toolId)}`)
        .then((r) => {
          state = 'done';
          out.textContent = (r && r.output) || '';
        })
        .catch((err) => {
          state = 'none';
          out.textContent = t('tr.outputFailed', { error: err.message });
        });
    };
    d.addEventListener('toggle', load);
  }

  // ── the crew of this turn: a RAID's workers or a Swarm's agents, kept whether their blocks are built or folded ──
  // crew = { kind: 'raid' | 'swarm', runId, members: Map id → { id, title, label, model, status, did, attempt, at,
  // ms } }. status: waiting · running · done · failed · blocked · cancelled (a RAID's tasks); a Swarm agent's own
  // state (new · idle · working · stalled · error · done). main.js draws the line above the input and the list from it
  // (crewChanged: only for the views on the page, not the ones that count or build blocks)
  crewTouch() {
    if (this.extras && this.tr.crewChanged) this.tr.crewChanged(this);
  }

  crewMember(id) {
    const c = this.crew;
    if (!c) return null;
    if (!c.members.has(id)) c.members.set(id, { id, title: '', label: id, model: '', status: 'waiting', did: '', attempt: 0, at: 0, ms: null });
    return c.members.get(id);
  }

  workflow(wf) {
    // a RAID's card (after orch.start): its task members are the crew, each with its model in the label
    if (this.crew && this.crew.kind === 'raid') {
      this.crew.runId = wf.id || this.crew.runId;
      for (const p of wf.phases || []) {
        for (const m of p.members || []) {
          if (String(m.id).startsWith('@')) continue; // REVIEW and MERGE are not workers
          const x = this.crewMember(m.id);
          x.label = m.label || m.id;
          const cut = String(x.label).split(' · ');
          if (cut.length > 1) x.model = cut.slice(1).join(' · ');
        }
      }
      this.crewTouch();
    }
    if (this.ghostNow) {
      this.wfs.set(wf.id, this.ghost('wf'));
      return;
    }
    const card = document.createElement('div');
    card.className = 'wf';
    card.dataset.run = wf.id || '';
    card.innerHTML = `<div class="wf-head">⚑ ${esc(wf.title || 'Workflow')}</div><div class="wf-phases">${(wf.phases || [])
      .map(
        (p) => `<div class="wf-phase" data-p="${esc(p.id)}"><div class="wf-pt">${esc(p.title)}</div>${(p.members || [])
          .map((m) => `<div class="wf-m" data-m="${esc(m.id)}"><i></i><span class="ml">${esc(m.label)}</span><span class="mn"></span></div>`)
          .join('')}</div>`,
      )
      .join('<span class="wf-arrow">›</span>')}</div>`;
    this.wfs.set(wf.id, card);
    this.push(card, 'wf');
    for (const [taskId, d] of Object.entries(this.dids)) this.linkMember(card, taskId, d);
  }

  // pipeline workflow run event inside a turn (live stream or stored turn replay)
  workflowRun(ev) {
    const runId = ev && (ev.id || ev.runId);
    if (!runId) return;
    const existing = this.tr.root.querySelector(`.wf-run-card[data-run-id="${CSS.escape(String(runId))}"]`);
    if (existing) {
      updateWorkflowRunCard(existing, ev);
      this.tr.scroll();
      return;
    }
    if (this.ghostNow) return;
    const card = createWorkflowRunCard(ev, {
      onOpenExtensions: () => this.tr.onWorkflowOpenExtensions && this.tr.onWorkflowOpenExtensions(),
      sfx: this.tr.sfx || null,
    });
    this.push(card, 'wf-run');
  }

  // orchestrator: a task got a worker (dispatch) → its member row opens the worker log
  orchTask(ev) {
    const x = this.crew && this.crew.kind === 'raid' ? this.crewMember(ev.taskId) : null;
    if (x) {
      if (ev.status === 'dispatched') Object.assign(x, { status: 'running', did: ev.dispatchId || x.did, attempt: ev.attempt || 1, at: ev.t || Date.now(), ms: null });
      else if (ev.status === 'completed') x.status = 'done';
      else if (['failed', 'blocked', 'cancelled'].includes(ev.status)) x.status = ev.status;
      this.crewTouch();
    }
    if (!ev.dispatchId) return;
    this.dids[ev.taskId] = { did: ev.dispatchId, attempt: ev.attempt || 1 };
    for (const card of this.wfs.values()) if (!isGhost(card)) this.linkMember(card, ev.taskId, this.dids[ev.taskId]);
  }

  linkMember(card, taskId, d) {
    const m = [...card.querySelectorAll('.wf-m')].find((x) => x.dataset.m === taskId);
    if (!m) return;
    m.dataset.did = d.did;
    m.dataset.attempt = String(d.attempt || 1);
    m.classList.add('link');
    m.tabIndex = 0;
    m.setAttribute('role', 'button');
    m.title = t('party.wl.openTitle');
  }

  // a worker ended (orch.dispatch.end): how long it took, for the crew list
  orchDispatchEnd(ev) {
    const x = this.crew && this.crew.kind === 'raid' && this.crew.members.get(ev.taskId);
    if (!x || (x.did && ev.dispatchId && x.did !== ev.dispatchId)) return;
    x.ms = Number(ev.ms) || 0;
    this.crewTouch();
  }

  workflowUpdate(ev) {
    const x = ev.memberId && this.crew && this.crew.kind === 'raid' && this.crew.runId === ev.id ? this.crew.members.get(ev.memberId) : null;
    if (x && (ev.status === 'done' || ev.status === 'failed')) {
      x.status = ev.status;
      if (x.ms == null && x.at) x.ms = Math.max(0, (ev.t || Date.now()) - x.at);
      this.crewTouch();
    }
    const card = this.wfs.get(ev.id);
    if (!card || isGhost(card)) return;
    const ph = [...card.querySelectorAll('.wf-phase')].find((p) => p.dataset.p === ev.phaseId);
    if (!ph) return;
    if (!ev.memberId) {
      ph.dataset.s = ev.status;
      return;
    }
    const m = [...ph.querySelectorAll('.wf-m')].find((x) => x.dataset.m === ev.memberId);
    if (!m) return;
    m.dataset.s = ev.status;
    if (ev.note) m.querySelector('.mn').textContent = ev.note;
    if (ev.status === 'done') m.querySelector('.mn').textContent = ev.tokens ? `${fmt(ev.tokens)} tok` : '';
  }

  workflowEnd(ev) {
    const card = this.wfs.get(ev.id);
    if (card && !isGhost(card)) card.dataset.s = ev.status || 'done';
  }

  approval(ev, bossName) {
    this.counts.appr++; // (the turn's line: the BOSSes that asked you; the ones decided by the mode are not counted)
    if (this.ghostNow) {
      this.approvals = this.approvals || new Map();
      this.approvals.set(ev.id, this.ghost('appr', { _wAppr: true, ...(Number.isFinite(ev.t) ? { _tStart: ev.t } : {}) }));
      return;
    }
    const div = document.createElement('div');
    div.className = 'appr pending';
    div._wAppr = true;
    if (Number.isFinite(ev.t)) div._tStart = ev.t;
    div.innerHTML = `<b>☠ ${esc(bossName)}</b><code></code><span class="appr-target"></span><span class="appr-state">${t('tr.appr.wait')}</span>`;
    apprTool(div.querySelector('code'), ev.tool);
    div.querySelector('.appr-target').textContent = ev.target || '';
    workerTag(div, ev.worker);
    // a change a command already made (server/outcome.js): its answer puts the files back or keeps them
    if (ev.prohibited && ev.prohibited.outcome) div.dataset.outcome = '1';
    this.approvals = this.approvals || new Map();
    this.approvals.set(ev.id, div);
    this.push(div, 'appr');
  }

  // decided by the permission mode or "always": one line, no waiting
  approvalAuto(ev, bossName) {
    if (this.ghostNow) {
      this.ghost('appr', Number.isFinite(ev.t) ? { _tStart: ev.t } : {});
      return;
    }
    const div = document.createElement('div');
    const deny = ev.decision === 'deny';
    div.className = `appr auto ${deny ? 'deny' : 'allow'}`;
    if (Number.isFinite(ev.t)) div._tStart = ev.t;
    div.innerHTML = `<b></b><code></code><span class="appr-target"></span><span class="appr-state"></span>`;
    div.querySelector('b').textContent = `${deny ? '↯' : '⚡'} ${bossName}`;
    apprTool(div.querySelector('code'), ev.tool);
    div.querySelector('.appr-target').textContent = ev.target || '';
    // say WHY it was decided: the session mode, "always", a read-only task, or the planner/reviewer role
    const why = ev.reason === 'outcome:read' || ev.reason === 'outcome:keys' ? `tr.appr.autoRestored${ev.reason === 'outcome:keys' ? 'Keys' : ''}` : ev.reason === 'task:read' ? 'tr.appr.autoDodgeTask' : ev.reason === 'role:read' ? 'tr.appr.autoDodgeRole' : ev.reason === 'swarm:git' ? 'tr.appr.autoDodgeSwarmGit' : ev.reason === 'swarm:fence' ? 'tr.appr.autoDodgeSwarmFence' : ev.reason === 'swarm:covers' ? 'tr.appr.autoDodgeSwarmCovers' : ev.reason === 'fence:skill' ? 'tr.appr.autoDodgeSkillFence' : deny ? 'tr.appr.autoDodge' : ev.reason === 'always' ? 'tr.appr.autoTrusted' : ev.reason === 'gm:turn' ? 'tr.appr.autoTurn' : ev.reason === 'gm:autonomy-lab' ? 'tr.appr.autoGmLab' : ev.reason === 'gm:autonomy-prohibition' ? (ev.resolution === 'deny' ? 'tr.appr.autoGmProhibitionDeny' : 'tr.appr.autoGmProhibition') : ev.reason === 'mode:edit:read' ? 'tr.appr.autoParryRead' : ev.reason === 'mode:edit:watched' ? 'tr.appr.autoParryWatched' : 'tr.appr.autoParry';
    div.querySelector('.appr-state').textContent = t(why);
    workerTag(div, ev.worker);
    this.push(div, 'appr');
  }

  // ── orchestrator (RAID) ──
  // a compact line: ⚔ RAID started / 🔮 plan ready
  raidLine(icon, text, cls = '') {
    if (this.ghostNow) return this.ghost('raid');
    const div = document.createElement('div');
    div.className = `raid-line ${cls}`;
    div.innerHTML = '<i></i><span></span>';
    div.querySelector('i').textContent = icon;
    div.querySelector('span').textContent = text;
    this.push(div, 'raid');
    return div;
  }

  orchStart(run = {}) {
    this.crew = { kind: 'raid', runId: '', members: new Map() };
    this.crewTouch();
    const a = authOf(run.authority || 2);
    // a SAVE POINT: the short name here (the next line says what it is), the long one in PARTY SELECT
    const iso = run.isolation === 'serial' ? `🐢 ${t('party.info.serial')}` : run.isolation === 'savepoint' ? '💾 SAVE POINT' : `🌿 ${t('party.info.worktree')}`;
    const div = this.raidLine('⚔', `RAID · ${a.roman} ${a.name} · ${iso}${run.dirty ? ` · ${t('party.tr.dirty', { n: Array.isArray(run.dirty) ? run.dirty.length : run.dirty })}` : ''}`, 'start');
    if (isGhost(div)) return;
    div.style.setProperty('--a', toVar(a.color));
    if (run.isolationReason) div.title = run.isolationReason;
  }

  orchPlan(ev) {
    // the plan's tasks are the crew, waiting (a new plan, after REPLAN, takes the old one's place)
    if (this.crew && this.crew.kind === 'raid') {
      this.crew.members = new Map();
      for (const x of ev.tasks || []) Object.assign(this.crewMember(x.id), { title: x.title || '', label: `${typeInfo(x.type).icon} ${x.id}` });
      this.crewTouch();
    }
    const n = (ev.tasks || []).length;
    const div = this.raidLine('🔮', `${t('party.tr.plan', { n })}${ev.summary ? ` — ${ev.summary}` : ''}`, 'plan');
    if (isGhost(div)) return;
    div.title = (ev.tasks || []).map((x) => `${typeInfo(x.type).icon} ${x.id} ${x.title || ''}`).join('\n');
  }

  // the party gate: a button that brings PARTY SELECT back if you closed it
  partyGate(gate = {}) {
    if (this.ghostNow) {
      this.gates = this.gates || new Map();
      this.gates.set(gate.gateId, this.ghost('gate'));
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'party-gate';
    b.dataset.act = 'party';
    b.dataset.gate = gate.gateId || '';
    const n = (gate.tasks || []).length;
    b.innerHTML = '<i>⚑</i><b>PARTY SELECT</b><span></span><em></em>';
    b.querySelector('span').textContent = n ? t('party.tr.gate', { n }) : t('party.tr.gate3');
    b.querySelector('em').textContent = t('party.tr.gateOpen');
    this.gates = this.gates || new Map();
    this.gates.set(gate.gateId, b);
    this.push(b, 'gate');
  }

  partyGateDone(ev) {
    const b = this.gates && this.gates.get(ev.gateId);
    if (!b || isGhost(b)) return;
    b.disabled = true;
    b.classList.add(`done-${ev.action}`);
    b.querySelector('em').textContent = { start: t('party.tr.gateStart'), cancel: t('party.tr.gateCancel'), replan: t('party.tr.gateReplan') }[ev.action] || ev.action;
  }

  // ── the prohibition suggestions on a first prompt (server/rules-suggest.js) ──
  // the waiting card (seconds, model, characters, the stop button); it folds into one line when the scan ends
  rulesScan(ev) {
    this.scanModel = (ev.model && ev.model.label) || '';
    if (this.ghostNow) {
      this.scanCard = Object.assign(this.ghost('rules'), { progress() {}, end() {} });
      return;
    }
    // a finished turn shown again folds the card at once (its end event follows)
    this.scanCard = scanCard({ model: ev.model, files: ev.files, at: ev.at || ev.t || Date.now(), onStop: this.tr.onRulesStop ? () => this.tr.onRulesStop() : null });
    this.scanModel = (ev.model && ev.model.label) || '';
    this.push(this.scanCard.el, 'rules');
  }

  rulesProgress(ev) {
    if (this.scanCard) this.scanCard.progress(ev.chars || 0);
  }

  rulesScanEnd(ev) {
    const s = ((ev.ms || 0) / 1000).toFixed(1);
    const model = this.scanModel || (ev.model && ev.model.label) || '';
    const text = {
      candidates: t('rules.scan.done', { n: ev.n || 0, s, model }),
      none: t('rules.scan.none', { s }),
      stopped: t('rules.scan.stopped'),
      badJson: t('rules.scan.badJson', { model }),
      timeout: t('rules.scan.timeout'),
      error: t('rules.scan.error', { error: ev.error || '?' }),
    }[ev.outcome] || ev.outcome;
    const bad = !['candidates', 'none', 'stopped'].includes(ev.outcome);
    if (this.scanCard) {
      this.scanCard.end(text, bad ? 'bad' : '');
      this.scanCard = null;
    } else (bad ? this.notice(text) : this.raidLine('📜', text, 'rules'));
  }

  rulesSkip(ev) {
    if (ev.reason === 'busy') this.notice(t('rules.scan.skip.busy', { seq: (ev.other && ev.other.seq) || '?', title: (ev.other && ev.other.title) || '' }));
    else if (ev.reason === 'unreadable') this.notice(t('rules.scan.skip.unreadable'));
    else if (ev.reason === 'noModel') this.notice(ev.why === 'notReady' || ev.why === 'held' ? t(`rules.scan.skip.${ev.why}`, { label: ev.label || '?' }) : t('rules.scan.skip.noModel'));
  }

  // the review: a button that brings it back if it was closed
  rulesGate(gate = {}) {
    if (this.ghostNow) {
      this.gates = this.gates || new Map();
      this.gates.set(gate.gateId, this.ghost('gate'));
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'party-gate rules-gate';
    b.dataset.act = 'rules';
    b.dataset.gate = gate.gateId || '';
    b.innerHTML = '<i>📜</i><b></b><span></span><em></em>';
    b.querySelector('b').textContent = t('rules.rv.title');
    b.querySelector('span').textContent = t('rules.tr.gate', { n: (gate.candidates || []).length });
    b.querySelector('em').textContent = t('rules.tr.gateOpen');
    this.gates = this.gates || new Map();
    this.gates.set(gate.gateId, b);
    this.push(b, 'gate');
  }

  rulesGateDone(ev) {
    const b = this.gates && this.gates.get(ev.gateId);
    if (!b || isGhost(b)) return;
    b.disabled = true;
    b.classList.add(`done-${ev.action}`);
    b.querySelector('em').textContent = ev.action === 'save' ? t('rules.tr.doneSave', { a: (ev.added || 0) + (ev.edited || 0), d: ev.declined || 0 }) : ev.action === 'later' ? t('rules.tr.doneLater') : t('rules.tr.doneCancel');
  }

  // orch.end: who did what, the merge, kept branches and hero stat changes
  raidReport(ev) {
    if (this.ghostNow) return this.ghost('report');
    const s = ev.summary || {};
    const status = ev.status || 'completed';
    const div = document.createElement('div');
    div.className = `raid-report st-${status}`;
    const head = document.createElement('div');
    head.className = 'rr-head';
    head.innerHTML = '<b>★ RAID REPORT</b><span class="rr-status"></span><span class="rr-tok"></span>';
    head.querySelector('.rr-status').textContent = { done: 'RAID CLEAR', completed: 'RAID CLEAR', partial: 'PARTIAL CLEAR', failed: 'RAID FAILED', cancelled: 'CANCELLED', aborted: 'STOPPED', interrupted: 'INTERRUPTED' }[status] || String(status).toUpperCase();
    const tasks = s.tasks || [];
    const good = (x) => (x.verdict && x.verdict.success != null ? x.verdict.success : x.status === 'completed');
    const ok = tasks.filter(good).length;
    head.querySelector('.rr-tok').textContent = `✓${ok} ✗${tasks.length - ok}${ev.tokens ? ` · ${fmt(ev.tokens.in || 0)} in · ${fmt(ev.tokens.out || 0)} out` : ''}`;
    div.appendChild(head);
    const list = document.createElement('div');
    list.className = 'rr-tasks';
    for (const x of tasks) {
      const v = x.verdict || {};
      const tp = typeInfo(x.type);
      const row = document.createElement('div');
      row.className = `rr-task ${good(x) ? 'ok' : 'bad'}`;
      row.style.setProperty('--tc', toVar(tp.color));
      row.innerHTML = '<i class="rr-mark"></i><span class="rr-ico"></span><code class="rr-id"></code><span class="rr-title"></span><span class="rr-model"></span><span class="rr-score"><i></i><b></b></span>';
      row.querySelector('.rr-mark').textContent = good(x) ? '✓' : x.status === 'cancelled' ? '■' : x.status === 'blocked' ? '⛓' : '✗';
      row.querySelector('.rr-ico').textContent = tp.icon;
      row.querySelector('.rr-ico').title = typeLabel(tp);
      row.querySelector('.rr-id').textContent = x.id;
      row.querySelector('.rr-title').textContent = x.title || typeLabel(tp);
      row.querySelector('.rr-model').textContent = x.modelLabel || x.modelRef || '';
      const score = v.score != null ? Math.round(v.score * 100) : null;
      row.querySelector('.rr-score i').style.width = `${score != null ? score : 0}%`;
      row.querySelector('.rr-score b').textContent = score != null ? String(score) : '—';
      row.querySelector('.rr-score').title = t('party.rr.score');
      list.appendChild(row);
      if (!good(x) && v.reason) {
        const why = document.createElement('div');
        why.className = 'rr-reason';
        why.textContent = v.reason;
        list.appendChild(why);
      }
    }
    div.appendChild(list);
    const m = s.merge || {};
    if (m.status) {
      const mg = document.createElement('div');
      mg.className = `rr-merge m-${m.status}`;
      const commit = m.commit ? String(m.commit).slice(0, 7) : '';
      mg.innerHTML = '<b></b><span></span>';
      mg.querySelector('b').textContent = { merged: `⛙ MERGED${commit ? ` · ${commit}` : ''}`, written: `💾 WRITTEN BACK${m.n ? ` · ${m.n}` : ''}`, kept: '💾 KEPT', conflict: '⚠ CONFLICT', denied: '↯ MERGE DENIED', 'blocked-dirty': '⚠ MERGE BLOCKED', failed: '✗ MERGE FAILED', none: '· NO MERGE', pending: '⛙ …' }[m.status] || `⛙ ${m.status}`;
      const left = (m.conflicts || []).map((c) => `${c.taskId}${c.files && c.files.length ? ` (${c.files.slice(0, 3).join(', ')})` : ''}`).join(' · ');
      // a SAVE POINT (a folder that is not a git repository): written back, no branches in the folder
      const key = m.savepoint ? `party.rr.sp.${m.status}` : `party.rr.merge.${m.status}`;
      const sub = t(key, { tasks: left || '—' });
      mg.querySelector('span').textContent = sub === key ? '' : sub;
      div.appendChild(mg);
    }
    if ((s.branchesKept || []).length) {
      const k = document.createElement('div');
      k.className = 'rr-kept';
      k.innerHTML = '<b></b>';
      k.querySelector('b').textContent = `🌿 ${t('party.rr.kept')}`;
      for (const br of s.branchesKept) {
        const c = document.createElement('code');
        c.textContent = br;
        k.appendChild(c);
      }
      div.appendChild(k);
    }
    const deltas = s.statsDelta || [];
    if (deltas.length) {
      const box = document.createElement('div');
      box.className = 'rr-stats';
      const h = document.createElement('div');
      h.className = 'rr-sh';
      h.textContent = t('party.rr.stats');
      box.appendChild(h);
      const ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
      for (const d of deltas) {
        const b = (d.before && d.before.rank) || '?';
        const a = (d.after && d.after.rank) || '?';
        const dir = ORDER[a] > ORDER[b] ? 'up' : ORDER[a] < ORDER[b] ? 'down' : 'same';
        const tp = typeInfo(d.type);
        const row = document.createElement('div');
        row.className = `rr-stat ${dir}${b === '?' && a !== '?' ? ' new' : ''}`;
        row.innerHTML = '<span class="rr-who"></span><b class="rk b4"></b><i>→</i><b class="rk af"></b><em></em>';
        row.querySelector('.rr-who').textContent = `${tp.icon} ${d.label || d.modelRef}`;
        row.querySelector('.rr-who').title = `${typeLabel(tp)} · ${d.before ? d.before.n : 0} → ${d.after ? d.after.n : 0}`;
        const rb = row.querySelector('.b4');
        rb.textContent = b;
        rb.style.setProperty('--rk', toVar(RANK_COLORS[b] || RANK_COLORS['?']));
        const ra = row.querySelector('.af');
        ra.textContent = a;
        ra.style.setProperty('--rk', toVar(RANK_COLORS[a] || RANK_COLORS['?']));
        row.querySelector('em').textContent = dir === 'up' ? (b === '?' ? 'NEW!' : 'RANK UP!') : dir === 'down' ? '↓' : '·';
        box.appendChild(row);
      }
      div.appendChild(box);
    }
    this.push(div, 'report');
    return div;
  }

  // an AI's choice card (web/js/question.js): answered here in the LOG. The answer is posted through the page
  // (Transcript.onQuestion, set by main.js), to the session the card's id names ("<session id>:<id>")
  question(ev) {
    const startAt = Math.min(this.nBlocks, this.lastStepIdx + 1);
    if (this.firstDividerBlock == null || startAt < this.firstDividerBlock) this.firstDividerBlock = startAt;
    this.questions = this.questions || new Map();
    if (this.ghostNow) {
      this.questions.set(ev.id, this.ghost('ask'));
      return;
    }
    const sid = String(ev.id || '').split(':')[0];
    const card = questionCard(ev, {
      draft: ev.type === 'question.display' ? this.tr.replyDraft?.() : null,
      onSend: (body) => (this.tr.onQuestion ? this.tr.onQuestion(sid, body) : Promise.reject(new Error('offline'))),
    });
    this.questions.set(ev.id, card);
    this.push(card, 'ask');
  }

  questionDone(ev) {
    const card = this.questions && this.questions.get(ev.id);
    if (!card || isGhost(card)) return;
    questionDone(card, ev);
    this.markFinal();
    this.paintWorkSoon();
    this.tr.scroll();
  }

  approvalDone(id, decision, ev = null) {
    const div = this.approvals && this.approvals.get(id);
    if (!div || isGhost(div)) return;
    // ('turn': allowed, and the same GameMaster tool for the rest of that turn)
    div.className = `appr ${decision === 'turn' ? 'always turn' : decision}`;
    const words = div.dataset.outcome ? { allow: t('tr.appr.kept'), deny: t('tr.appr.restored') } : { allow: t('tr.appr.allow'), always: t('tr.appr.always'), turn: t('tr.appr.turn'), deny: t('tr.appr.deny') };
    const gmProh = ev && (ev.prohibited === 'gmOnce' || ev.prohibited === 'gmStopped') ? ev.prohibited : null;
    div.querySelector('.appr-state').textContent = gmProh ? t(gmProh === 'gmOnce' ? 'rules.hz.gmOnce' : 'rules.hz.gmStopped') : words[decision] || decision;
    if (ev && ev.gmNote) div.title = ev.gmNote;
    this.tr.scroll();
  }

  notice(message) {
    if (this.ghostNow) {
      this.ghost('notice');
      return;
    }
    const div = document.createElement('div');
    div.className = 'notice';
    div.textContent = `⚠ ${message}`;
    this.push(div, 'notice');
  }

  // legacy partner LOG events (stored history compatibility; matching notice keys are skipped in main.js viewEvent):
  //   wait · lost  the line with the time the request has waited (⧗ 0:42), counted every second until the partner
  //                picks it up or the turn ends. A turn drawn from its record shows the time it waited (picked's at −
  //                wait's at), or no time when it was never picked up
  //   picked       the count stops there
  //   file         the file's line: a picture shows itself (as one the AI names), a text file or a PDF has OPEN (a new
  //                tab), every file has SAVE (GET /api/sessions/:id/partner-file)
  partner(ev) {
    if (ev.state === 'picked') return this.partnerStop(Number(ev.at) || 0);
    if (ev.state === 'file') return this.partnerFile(ev);
    if (ev.state !== 'wait' && ev.state !== 'lost') return;
    this.partnerStop(0);
    if (this.ghostNow) {
      this.ghost('notice');
      return;
    }
    const div = document.createElement('div');
    div.className = `notice partner-wait${ev.state === 'lost' ? ' lost' : ''}`;
    div.innerHTML = '<b class="pw-clock"></b><span class="pw-text"></span>';
    div.querySelector('.pw-text').textContent = t(`srv.notice.partner.${ev.state}`, { label: ev.label || '' });
    const clock = div.querySelector('.pw-clock');
    clock.title = t('main.partner.waited');
    const w = { div, clock, at: Number(ev.at) || 0, view: this };
    this.pwait = w;
    this.push(div, 'notice');
    if (!w.at || this.stored) {
      clock.textContent = '⧗';
      return;
    }
    clock.textContent = `⧗ ${waitClock(Date.now() - w.at)}`;
    countWait(w);
  }

  // the waiting line stops counting: at end (picked's at), or now (a live turn that ended), or no time (a stored turn
  // that was never picked up)
  partnerStop(end) {
    const w = this.pwait;
    if (!w) return;
    this.pwait = null;
    WAITS.delete(w);
    const until = end || (this.stored ? 0 : Date.now());
    w.clock.textContent = until && w.at ? `⧗ ${waitClock(until - w.at)}` : '⧗';
    w.div.classList.add('done');
  }

  partnerFile(ev) {
    if (this.ghostNow) {
      this.ghost('notice');
      return;
    }
    const sid = this.tr.sid;
    const div = document.createElement('div');
    div.className = 'notice partner-file';
    div.innerHTML = `<i class="pf-icon">${ic('file')}</i><span class="pf-text"></span>`;
    div.querySelector('.pf-text').textContent = t('srv.notice.partner.file', { label: ev.label || '', name: ev.name || '', size: ev.size || '' });
    // (a picture or a video: its thumbnail, saved from the viewer)
    const shown = ev.kind === 'image' || ev.kind === 'video';
    if (sid && ev.path && !shown) div.appendChild(partnerFileActs(sid, ev));
    this.push(div, 'notice');
    if (shown && ev.path) addThumbs(div, sid, [{ src: ev.path, alt: ev.name || '' }], { seen: this.pics, announce: !this.tr.quiet });
  }

  // GameMaster's conversation started anew and its earlier one from the LOG went in front of the prompt
  // (server/gm/host.js carryFor): one line, how many messages and why
  gmCarry(ev) {
    if (this.ghostNow) {
      this.ghost('steer');
      return;
    }
    const div = document.createElement('div');
    div.className = 'steer-line from-notice gm-carry';
    div.innerHTML = `<i>${ic('gm')}</i><span class="st-text"></span>`;
    const n = Number(ev.count) || 0;
    const total = Number(ev.total) || n;
    const text = t(ev.why === 'lost' ? 'gmaster.carry.lost' : 'gmaster.carry.new', { n });
    div.querySelector('.st-text').textContent = total > n ? `${text} · ${t('gmaster.carry.part', { n, total })}` : text;
    this.push(div, 'steer');
  }

  // a notice shown in GameMaster's chat without waking it (a skill candidate: server/gm/host.js onChild): one line,
  // worded in the page's language
  gmNotice(ev) {
    if (this.ghostNow) {
      this.ghost('steer');
      return;
    }
    const div = document.createElement('div');
    div.className = 'steer-line from-notice gm-notice';
    div.innerHTML = `<i>${ic('gm')}</i><span class="st-text"></span>`;
    const said = noticeLines(ev.notices).join(' / ');
    div.querySelector('.st-text').textContent = t('gmaster.steer.notice', { text: said });
    div.querySelector('.st-text').title = said;
    this.push(div, 'steer');
  }

  // ── prompts told to the running turn (TELL NOW) ──
  // one line each; "read" and "moved to the next turn" are added to the line when they come
  steer(ev) {
    if (this.firstDividerBlock == null) this.firstDividerBlock = this.nBlocks;
    if (this.ghostNow) {
      const g = this.ghost('steer');
      if (!this.steers) this.steers = new Map();
      if (ev.id != null) this.steers.set(String(ev.id), g);
      return;
    }
    const div = document.createElement('div');
    div.className = `steer-line${ev.from === 'notice' ? ' from-notice' : ''}`;
    div.innerHTML = `<i>${ic(ev.from === 'notice' ? 'gm' : '↪')}</i><span class="st-text"></span><em class="st-state"></em>`;
    // (a notice told to GameMaster's running turn: server/gm/host.js deliver; its items worded in the page's language)
    const said = ev.from === 'notice' && noticeLines(ev.notices).length ? noticeLines(ev.notices).join(' / ') : String(ev.text || '').replace(/\s+/g, ' ').trim();
    div.querySelector('.st-text').textContent = t(ev.from === 'notice' ? 'gmaster.steer.notice' : 'main.steer.told', { text: said });
    div.querySelector('.st-text').title = ev.from === 'notice' ? said : ev.text || '';
    if (!this.steers) this.steers = new Map();
    if (ev.id != null) this.steers.set(String(ev.id), div);
    this.push(div, 'steer');
  }

  steerMark(ids, cls, text) {
    const list = Array.isArray(ids) ? ids : [];
    let marked = 0;
    for (const id of list) {
      const div = this.steers && this.steers.get(String(id));
      if (!div) continue;
      if (isGhost(div)) {
        marked++; // its line is there, not built yet
        continue;
      }
      div.classList.add(cls);
      if (cls === 'read' && div._readAfter == null) div._readAfter = this.nBlocks;
      div.querySelector('.st-state').textContent = text;
      marked++;
    }
    // its line was not drawn (an older page of the LOG): one line of its own
    if (!marked) {
      if (this.ghostNow) {
        this.ghost('steer');
        return;
      }
      const div = document.createElement('div');
      div.className = `steer-line ${cls}`;
      div.innerHTML = `<i>${ic('↪')}</i><em class="st-state"></em>`;
      div.querySelector('.st-state').textContent = text;
      this.push(div, 'steer');
      return;
    }
    if (cls === 'read' || cls === 'moved') {
      this.markFinal();
      this.paintWorkSoon();
    }
    this.tr.scroll();
  }

  steerRead(ids) {
    this.steerMark(ids, 'read', t('main.steer.read'));
  }

  steerQueued(ids) {
    this.steerMark(ids, 'moved', t('main.steer.moved'));
  }

  // ── the desk: while a RAID works, the session's own agent answers questions about it (server/sessions.js
  // askDesk) ── one block per question: the question, the answer as it comes (markdown), its read steps as small lines.
  // desk.ask / desk.delta / desk.tool / desk.end (a saved turn has the answer's pieces joined, and desk.end has it too)
  desk(ev) {
    if (!this.desks) this.desks = new Map();
    const id = String(ev.id || '');
    let box = this.desks.get(id);
    if (!box) {
      if (this.ghostNow) {
        this.desks.set(id, this.ghost('desk'));
        return;
      }
      box = document.createElement('div');
      box.className = 'desk';
      box.innerHTML = '<div class="desk-q"><i>🛎</i><span class="desk-qt"></span></div><div class="desk-a"><div class="desk-who"></div><div class="desk-steps"></div><div class="md desk-md"></div><em class="desk-state"></em></div>';
      box.querySelector('.desk-who').textContent = t('main.desk.who');
      const md = box.querySelector('.desk-md');
      md.src = '';
      md.rendered = -1;
      this.desks.set(id, box);
      this.push(box, 'desk');
    }
    if (isGhost(box)) return;
    const md = box.querySelector('.desk-md');
    const state = box.querySelector('.desk-state');
    if (ev.type === 'desk.ask') {
      box.querySelector('.desk-qt').textContent = String(ev.text || '');
      state.textContent = t('main.desk.waiting');
    } else if (ev.type === 'desk.delta') {
      md.src += ev.text || '';
      state.textContent = '';
      this.renderMd();
    } else if (ev.type === 'desk.tool') {
      const line = document.createElement('div');
      line.className = `desk-step${ev.ok === false ? ' bad' : ''}`;
      line.textContent = ev.name ? `→ ${ev.name} ${ev.args || ''}` : `${ev.ok === false ? '✗' : '✓'} ${ev.summary || ''}`;
      box.querySelector('.desk-steps').appendChild(line);
    } else if (ev.type === 'desk.end') {
      if (ev.text && !md.src) md.src = ev.text;
      this.renderMd();
      box.classList.add('done', String(ev.outcome || 'ok'));
      state.textContent = ev.outcome === 'ended' ? t('main.desk.ended') : ev.outcome === 'error' ? t('main.desk.failed', { error: ev.error || '?' }) : ev.outcome === 'aborted' ? t('main.desk.stopped') : '';
    }
    this.tr.scroll();
  }

  // ── the Swarm (server/swarm/run.js): its card, then one line per board event ──
  // swarm.start: the card (the goal, each agent's name and model, where the files go). Every agent name in the card and
  // in the lines is a button: it opens that agent's AGENT LOG (main.js, data-swarm-agent)
  swarm(ev) {
    if (!this.sw || ev.type === 'swarm.start') this.sw = { id: ev.id || '', titles: new Map(), msgs: new Map(), done: new Map(), chips: new Map(), card: null };
    const sw = this.sw;
    // the crew (main.js: the line above the input, the list): each agent with its model and state
    if (ev.type === 'swarm.start') {
      this.crew = { kind: 'swarm', runId: sw.id, members: new Map() };
      for (const a of ev.agents || []) Object.assign(this.crewMember(a.id), { label: a.id, model: (a.model && a.model.label) || '', status: 'new' });
      this.crewTouch();
    } else if (ev.type === 'swarm.agent' && this.crew && this.crew.kind === 'swarm' && this.crew.members.has(ev.agent)) {
      this.crew.members.get(ev.agent).status = ev.state === 'error' && ev.again ? 'idle' : ev.state;
      this.crewTouch();
    }
    const A = (id) => `\u0001${id}\u0001`; // an agent's name in a line: drawn as its button
    const task = (n) => `t${n}${sw.titles.get(n) ? ` ${sw.titles.get(n)}` : ''}`;
    switch (ev.type) {
      case 'swarm.start': {
        if (this.ghostNow) {
          sw.card = this.ghost('swarm');
          return;
        }
        const card = document.createElement('div');
        card.className = 'swarm-card';
        card.dataset.swarm = sw.id;
        card.innerHTML = '<div class="sw-head"><i>🐝</i><b>SWARM</b><span class="sw-goal"></span></div><div class="sw-agents"></div><div class="sw-place"></div>';
        card.querySelector('.sw-goal').textContent = ev.goal || '';
        const box = card.querySelector('.sw-agents');
        for (const a of ev.agents || []) {
          const b = this.swAgentBtn(a.id, 'sw-chip');
          b.innerHTML = '<b></b><small></small>';
          b.querySelector('b').textContent = a.id;
          b.querySelector('small').textContent = (a.model && a.model.label) || '';
          b.title = t('orch.sw.open', { a: a.id });
          b.dataset.state = 'new';
          sw.chips.set(a.id, b);
          box.append(b);
        }
        const kernel = ev.kernel;
        const verified = kernel ? t(Number.isInteger(kernel.theorems) ? 'orch.sw.kernelProofs' : 'orch.sw.kernel',
          { v: kernel.version || '?', n: kernel.theorems }) : '';
        const place = [ev.branch ? t('orch.sw.branch', { branch: ev.branch }) : '', verified, ev.lease ? t('orch.sw.lease', { s: ev.lease }) : ''].filter(Boolean);
        const time = ev.limits?.timeLimitMin ?? ev.timeLimitMin;
        place.push(time ? t('orch.sw.limit', { m: time }) : t('orch.sw.noLimit'));
        if (ev.limits) place.push(t('orch.sw.taskLimit', { n: ev.limits.tasks }));
        if (ev.limits?.turns > 0) place.push(t('orch.sw.turnLimit', { n: ev.limits.turns }));
        // a git folder: the folders GUILD → SETTINGS links into every worktree (a SAVE POINT says its own in savepoint.made)
        if (ev.place && ev.place.kind === 'git' && (ev.place.linked || []).length) place.push(t('orch.sw.spLinked', { list: ev.place.linked.join(', ') }));
        card.querySelector('.sw-place').textContent = place.join(' · ');
        // a SAVE POINT (a folder that is not a git repository): what it is, in so many words (E-6)
        if (ev.place && ev.place.kind === 'savepoint') {
          const sp = document.createElement('div');
          sp.className = 'sw-sp';
          sp.innerHTML = '<b>💾 SAVE POINT</b><span></span>';
          sp.querySelector('span').textContent = t('orch.sw.spAbout', { days: ev.place.days || 7 });
          card.querySelector('.sw-head').after(sp);
        }
        sw.card = card;
        this.push(card, 'swarm');
        return;
      }
      case 'swarm.criteria':
        this.swLine(t('orch.sw.criteria'), 'k-criteria', ev);
        for (const [i, criterion] of (ev.criteria || []).entries()) this.swLine(`${i + 1}. ${criterion}`, 'k-criteria-item', ev);
        if (ev.check) this.swLine(t('orch.sw.checkCmd', { cmd: ev.check }), 'k-criteria-item', ev);
        return;
      // the check command on the shared result (server/swarm/check.js): running, then its result
      case 'swarm.check':
        this.swLine(this.swCheckText(ev), `k-check s-${ev.state}`, ev);
        return;
      case 'swarm.verifying':
        this.swLine(t('orch.sw.verifying'), 'k-verification', ev);
        return;
      case 'swarm.agent': {
        const b = sw.chips.get(ev.agent);
        if (b) b.dataset.state = ev.state === 'error' && ev.again ? 'idle' : ev.state;
        if (ev.state === 'stalled') this.swLine(t('orch.sw.stalled', { a: A(ev.agent) }), 'k-warn', ev);
        else if (ev.state === 'error') this.swLine(t('orch.sw.error', { a: A(ev.agent), why: ev.why || '?' }), 'k-bad', ev);
        else if (ev.why === 'unheld') this.swLine(t('orch.sw.unheld', { a: A(ev.agent) }), 'k-usage', ev);
        return;
      }
      // usage (stage 2): an agent near its limit is woken last; one whose window is used up rests until it resets
      case 'swarm.usage': {
        const win = ev.minutes ? t(ev.minutes >= 10080 ? 'orch.sw.win7d' : ev.minutes >= 300 ? 'orch.sw.win5h' : 'orch.sw.winMin', { m: ev.minutes }) : '';
        const until = ev.until ? new Date(ev.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const key = ev.level === 'near' ? 'orch.sw.usageNear' : until ? 'orch.sw.usageHeld' : 'orch.sw.usageHeldNoTime';
        this.swLine(t(key, { a: A(ev.agent), pct: ev.pct == null ? '?' : ev.pct, win: win ? `${win} ` : '', until }), 'k-usage', ev);
        return;
      }
      case 'swarm.msg': {
        const who = (x) => (x === 'you' ? 'YOU' : x === 'all' ? t('orch.sw.all') : A(x));
        const pre = `${ev.re ? `↳ #${ev.re} ` : ''}${ev.task ? `[${task(ev.task)}] ` : ''}`;
        const line = this.swLine(`#${ev.n} ${who(ev.from)} → ${who(ev.to)}: ${pre}${ev.text}`, `k-msg${ev.from === 'you' ? ' from-you' : ''}${ev.to === 'you' ? ' to-you' : ''}`, ev);
        if (line && !isGhost(line) && ev.to !== 'all' && ev.to !== 'you') line.classList.add('unread');
        sw.msgs.set(ev.n, line);
        return;
      }
      case 'swarm.read':
        for (const n of ev.ns || []) {
          const line = sw.msgs.get(n);
          if (!line || isGhost(line)) continue;
          line.classList.remove('unread');
          line.classList.add('read');
          const m = document.createElement('em');
          m.className = 'sw-read';
          m.textContent = t('orch.sw.read');
          line.append(m);
        }
        return;
      case 'swarm.post': {
        sw.titles.set(ev.task, ev.title || '');
        // a task Crunch Code posted because the check failed (no agent posted it)
        if (ev.check) {
          this.swLine(`+ ${t('orch.sw.postCheck', { t: task(ev.task) })}`, 'k-post k-check', ev);
          return;
        }
        const deps = (ev.deps || []).map((d) => (d.kind === 'art' ? t('orch.sw.depArt', { t: `t${d.on}`, name: d.name || '' }) : d.kind === 'soft' ? t('orch.sw.depSoft', { t: `t${d.on}` }) : `t${d.on}`));
        this.swLine(`+ ${t('orch.sw.post', { a: A(ev.agent), t: task(ev.task) })}${deps.length ? ` ${t('orch.sw.waits', { list: deps.join(', ') })}` : ''}`, 'k-post', ev);
        return;
      }
      case 'swarm.status': {
        if (ev.status === 'todo' && ev.why === 'expired') return; // the swarm.expired line says it
        // the leader cancelled a task (swarm_cancel)
        if (ev.status === 'cancelled') {
          if (ev.from && ev.from !== ev.agent) {
            this.swLine(t(ev.undoFailed ? 'orch.sw.cancelledFromUndoFailed' : 'orch.sw.cancelledFrom', { a: A(ev.agent), from: A(ev.from), t: task(ev.task), why: ev.reason || '' }), 'k-release', ev);
          } else if (ev.undoFailed) {
            this.swLine(t(ev.reason ? 'orch.sw.cancelledWhyUndoFailed' : 'orch.sw.cancelledUndoFailed', { a: A(ev.agent), t: task(ev.task), why: ev.reason || '' }), 'k-release', ev);
          } else if (ev.reason) {
            this.swLine(t('orch.sw.cancelledWhy', { a: A(ev.agent), t: task(ev.task), why: ev.reason }), 'k-release', ev);
          } else {
            this.swLine(t('orch.sw.cancelled', { a: A(ev.agent), t: task(ev.task) }), 'k-release', ev);
          }
          return;
        }
        // the leader gave another agent's task back, with its reason (swarm_release)
        if (ev.status === 'todo' && ev.by && ev.by !== ev.agent) {
          this.swLine(t('orch.sw.releaseBy', { by: A(ev.by), a: A(ev.agent), t: task(ev.task), why: ev.reason || '' }), 'k-release', ev);
          return;
        }
        const key = ev.status === 'todo' && ev.why === 'held' ? 'releaseHeld' : { claimed: 'claim', running: 'start', done: 'done', failed: 'failed', blocked: 'blocked', todo: 'release' }[ev.status];
        if (!key) return;
        if (key === 'release' && ev.reason) {
          this.swLine(t('orch.sw.releaseWhy', { a: A(ev.agent), t: task(ev.task), why: ev.reason }), 'k-release', ev);
          return;
        }
        const line = this.swLine(t(`orch.sw.${key}`, { a: A(ev.agent), t: task(ev.task), on: ev.waitsFor ? `t${ev.waitsFor}` : '' }) + (ev.summary ? `: ${ev.summary}` : ''), `k-${key}`, ev);
        if (ev.status === 'done') sw.done.set(ev.task, line);
        return;
      }
      case 'swarm.merge': {
        const line = sw.done.get(ev.task);
        if (!line || isGhost(line)) return;
        const m = document.createElement('em');
        m.className = 'sw-merged';
        m.textContent = t('orch.sw.merged', { n: ev.files || 0 });
        line.append(m);
        return;
      }
      case 'swarm.mergefail':
        this.swLine(t('orch.sw.mergeFail', { a: A(ev.agent), t: task(ev.task), why: ev.why || '?' }), 'k-bad', ev);
        return;
      case 'swarm.publish':
        this.swLine(t('orch.sw.publish', { a: A(ev.agent), t: task(ev.task), name: ev.artifact || '' }), 'k-pub', ev);
        return;
      case 'swarm.expired':
        this.swLine(`⏱ ${t('orch.sw.expired', { t: task(ev.task), from: A(ev.from), by: A(ev.by) })}`, 'k-warn', ev);
        return;
      case 'swarm.refused':
        this.swLine(t('orch.sw.refused', { a: A(ev.agent), op: ev.move || '?', t: ev.task != null ? `t${ev.task}` : '', why: refusalText(ev.error) }), 'k-refused', ev);
        return;
      // commands (stage 1b): one that ran, one the Swarm's fence refused, files changed outside the agent's tasks,
      // background work
      case 'swarm.cmd':
        this.swLine(t('orch.sw.cmd', { a: A(ev.agent), cmd: ev.command || '', result: ev.summary || (ev.ok ? 'ok' : '✗') }), `k-cmd${ev.ok ? '' : ' bad'}`, ev);
        return;
      case 'swarm.fence':
        this.swLine(t('orch.sw.fence', { a: A(ev.agent), cmd: ev.command || '', why: t(ev.why === 'git' ? 'orch.sw.fenceGit' : 'orch.sw.fencePlace') }), 'k-refused', ev);
        return;
      case 'swarm.stray': {
        const files = `${(ev.files || []).join(', ')}${ev.more ? ` +${ev.more}` : ''}`;
        const key = ev.action === 'told' ? 'orch.sw.strayTold' : ev.action === 'undone' ? 'orch.sw.strayUndone' : ev.why === 'lost' ? 'orch.sw.strayLost' : 'orch.sw.straySync';
        this.swLine(t(key, { a: A(ev.agent), files }), ev.action === 'told' ? 'k-warn' : 'k-stray', ev);
        return;
      }
      case 'swarm.bg': {
        const key = ev.state === 'started' ? 'orch.sw.bgStart' : ev.state === 'exited' ? 'orch.sw.bgExit' : ev.why === 'agent' ? 'orch.sw.bgStop' : ev.why === 'restart' ? 'orch.sw.bgRestart' : 'orch.sw.bgEnd';
        this.swLine(t(key, { a: A(ev.agent), n: ev.n, cmd: ev.command || '', log: ev.log || `bg-${ev.n}.log`, code: ev.code == null ? '?' : ev.code }), 'k-bg', ev);
        return;
      }
      case 'swarm.end': {
        const c = ev.counts || {};
        const k = ev.tasks || {};
        const status = ev.status === 'limit' ? t(`orch.sw.limit.${ev.limitReason || 'time'}`) : t(`orch.sw.status.${ev.status}`);
        const endKey = k.cancelled ? 'orch.sw.endCancelled' : 'orch.sw.end';
        this.swLine(`★ ${t(endKey, { status, done: k.done || 0, failed: k.failed || 0, cancelled: k.cancelled || 0, left: k.left || 0, moves: c.moves || 0, refused: c.refused || 0 })}`, `k-end s-${ev.status}`, ev);
        const verification = ev.verification;
        // the check's last result comes first: a failing one is what the user must see
        if (verification?.check) {
          const ck = verification.check;
          const state = ck.ok ? 'passed' : ck.denied ? 'denied' : ck.refused ? 'refused' : ck.aborted ? 'stopped' : 'failed';
          this.swLine(this.swCheckText({ ...ck, state }), `k-check s-${state}`, ev);
          if (ck.fixes) this.swLine(t(ck.ok ? 'orch.sw.check.fixedAfter' : 'orch.sw.check.fixesFailed', { n: ck.fixes }), `k-check s-${state}`, ev);
        }
        if (ev.status === 'done') {
          if (verification?.reason !== 'not-run') this.swLine(t(verification?.reason ? `orch.sw.unchecked.${verification.reason}` : 'orch.sw.unchecked.legacy'), 'k-verification', ev);
        } else if (verification?.results?.length) {
          this.swLine(t('orch.sw.verification'), 'k-verification', ev);
          for (const check of verification.results) {
            const verdict = t(`orch.sw.verdict.${check.verdict}`);
            this.swLine(`${verdict} · ${check.criterion} — ${check.evidence}`, 'k-verification-item', ev);
          }
        }
        const m = ev.merge || {};
        // a SAVE POINT: its own line follows (savepoint.end)
        if (!m.savepoint && m.status && m.status !== 'none') this.swLine(this.swMergeText(m), `k-merge m-${m.status}`, ev);
        for (const b of sw.chips.values()) if (b.dataset.state === 'working') b.dataset.state = 'idle';
        return;
      }
      default:
        return;
    }
  }

  // ── the SAVE POINT (a Swarm or a RAID in a folder that is not a git repository; server/swarm/savepoint.js) ──
  // savepoint.gate: the SAVE POINT check; savepoint.made: what it recorded; savepoint.end: what went back
  savepoint(ev) {
    switch (ev.type) {
      case 'savepoint.gate':
        this.spGate(ev);
        return;
      case 'savepoint.gate.done':
        this.spGateDone(ev);
        return;
      case 'savepoint.made': {
        const parts = [t('orch.sw.spMade', { files: (ev.files || 0).toLocaleString(), size: sizeText(ev.bytes) })];
        if (ev.bigN) parts.push(t('orch.sw.spBig', { n: ev.bigN, list: (ev.big || []).map((b) => b.path).join(', ') }));
        if ((ev.excluded || []).length) parts.push(t('orch.sw.spLeft', { list: ev.excluded.join(', ') }));
        if ((ev.linked || []).length) parts.push(t('orch.sw.spLinked', { list: ev.linked.join(', ') }));
        // a RAID's: what a SAVE POINT is (a Swarm's card says it)
        if (ev.kind === 'raid') parts.push(t('orch.sw.spAboutRaid', { days: ev.days || 7 }));
        this.swLine(`💾 ${parts.join(' · ')}`, 'k-sp', ev);
        return;
      }
      case 'savepoint.end':
        this.spEnd(ev);
        return;
      default:
        return;
    }
  }

  swMergeText(m) {
    if (m.status === 'merged') return t('main.swarm.merge.merged', { sha: String(m.commit || '').slice(0, 7), n: (m.files || []).length });
    if (m.status === 'blocked-dirty') return t('main.swarm.merge.dirty', { files: (m.files || []).join(', '), branch: m.branch || '?' });
    if (m.status === 'kept') return t('main.swarm.merge.kept', { branch: m.branch || '?' });
    if (m.status === 'denied') return t('main.swarm.merge.denied', { branch: m.branch || '?' });
    return t('main.swarm.merge.failed', { note: m.note || (m.conflicts || []).join(', ') || m.status, branch: m.branch || '?' });
  }

  // ── the SAVE POINT (stage 3) ──
  // the SAVE POINT check: more to record than the limits; the folders with the most files, to be left out. Its
  // buttons are answered by savepoint.js (main.js passes the LOG's clicks)
  spGate(ev) {
    this.spGates = this.spGates || new Map();
    if (this.ghostNow) {
      this.spGates.set(ev.gateId, this.ghost('swarm'));
      return;
    }
    const card = document.createElement('div');
    card.className = 'sp-gate';
    card.dataset.gate = ev.gateId || '';
    card.innerHTML = '<div class="sp-gate-head"><b></b></div><p class="sp-gate-why"></p><p class="sp-gate-hint"></p><ul class="sp-gate-list"></ul><p class="sp-gate-sum"></p><div class="sp-gate-acts"></div><em class="sp-gate-state"></em>';
    card.querySelector('.sp-gate-head b').textContent = `💾 ${t('orch.sw.spGateTitle')}`;
    const lim = ev.limits || {};
    card.querySelector('.sp-gate-why').textContent = t('orch.sw.spGateWhy', { files: (ev.files || 0).toLocaleString(), size: sizeText(ev.bytes), maxFiles: (lim.files || 0).toLocaleString(), maxSize: sizeText(lim.bytes) });
    card.querySelector('.sp-gate-hint').textContent = t('orch.sw.spGateHint');
    const checked = new Set(ev.checked || []);
    const list = card.querySelector('.sp-gate-list');
    for (const f of ev.folders || []) {
      const li = document.createElement('li');
      if (f.parent) li.className = 'sub';
      li.innerHTML = '<label><input type="checkbox"><span class="p"></span><small></small></label>';
      const box = li.querySelector('input');
      box.value = f.path;
      box.dataset.files = String(f.files || 0);
      box.dataset.bytes = String(f.bytes || 0);
      if (f.parent) box.dataset.parent = f.parent;
      box.checked = checked.has(f.path) || (!!f.parent && checked.has(f.parent));
      li.querySelector('.p').textContent = `${f.path}/`;
      li.querySelector('small').textContent = t('orch.sw.spGateCount', { files: (f.files || 0).toLocaleString(), size: sizeText(f.bytes) });
      list.append(li);
    }
    // what is left to record with the boxes as they are (a folder under a left-out one counts once)
    const sum = () => {
      let files = ev.files || 0;
      let bytes = ev.bytes || 0;
      const on = new Set([...list.querySelectorAll('input:checked')].map((x) => x.value));
      for (const x of list.querySelectorAll('input:checked')) {
        if (x.dataset.parent && on.has(x.dataset.parent)) continue;
        files -= Number(x.dataset.files) || 0;
        bytes -= Number(x.dataset.bytes) || 0;
      }
      const over = files > (lim.files || Infinity) || bytes > (lim.bytes || Infinity);
      const p = card.querySelector('.sp-gate-sum');
      p.textContent = t(over ? 'orch.sw.spGateSumOver' : 'orch.sw.spGateSum', { files: Math.max(0, files).toLocaleString(), size: sizeText(Math.max(0, bytes)) });
      p.classList.toggle('over', over);
    };
    list.addEventListener('change', (e) => {
      const box = e.target;
      // a folder checked: its folders below go with it
      if (box && !box.dataset.parent) for (const k of list.querySelectorAll(`input[data-parent="${CSS.escape(box.value)}"]`)) k.checked = box.checked;
      sum();
    });
    sum();
    const acts = card.querySelector('.sp-gate-acts');
    for (const [act, key] of [['gate-start', 'orch.sw.spGateStart'], ['gate-cancel', 'orch.sw.spGateCancel']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `chip sp-act ${act}`;
      b.dataset.spAct = act;
      b.textContent = t(key);
      acts.append(b);
    }
    this.spGates.set(ev.gateId, card);
    this.push(card, 'swarm');
  }

  spGateDone(ev) {
    const card = this.spGates && this.spGates.get(ev.gateId);
    if (!card || isGhost(card)) return;
    card.classList.add('done', `done-${ev.action}`);
    for (const x of card.querySelectorAll('input, button')) x.disabled = true;
    card.querySelector('.sp-gate-state').textContent = ev.action === 'start' ? ((ev.exclude || []).length ? t('orch.sw.spGateStarted', { list: ev.exclude.join(', ') }) : t('orch.sw.spGateStartedAll')) : t('orch.sw.spGateCancelled');
  }

  // the end of a Swarm or a RAID on a SAVE POINT (savepoint.end): what went back into the folder; "Undo the
  // write-back" while it can be undone
  spEnd(m) {
    const ev = m;
    const id = m.id;
    const skipped = (m.skipped || []).length;
    const list = (m.skipped || []).slice(0, 8).join(', ');
    const text =
      {
        written: t('orch.sw.spWritten', { n: m.n || 0 }) + (skipped ? ` · ${t('orch.sw.spSkipped', { n: skipped, list })}` : ''),
        kept: skipped ? t('orch.sw.spAllChanged', { n: skipped, list }) : t('orch.sw.spKept'),
        denied: t('orch.sw.spDenied'),
        none: t('orch.sw.spNone'),
      }[m.status] || t('orch.sw.spFailed', { note: m.note || m.status || '?' });
    const line = this.swLine(`💾 ${text}`, `k-sp k-merge sp-${m.status}`, ev);
    if (m.status !== 'written' || !line || isGhost(line)) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip sp-act sp-undo';
    b.dataset.spAct = 'restore';
    b.dataset.sp = id;
    b.textContent = `💾 ${t('orch.sw.spUndo')}`;
    line.append(b);
    // its state now (undone already, or gone with its days): the SAVE POINT's record says
    api('GET', `/api/savepoints/${id}`)
      .then((r) => {
        const sp = r && r.savepoint;
        if (sp && sp.status === 'restored') {
          b.disabled = true;
          b.textContent = t('orch.sw.spUndone', { n: sp.restored ? sp.restored.files : 0 });
        }
      })
      .catch(() => {
        b.disabled = true;
        b.textContent = t('orch.sw.spGone');
      });
  }

  swAgentBtn(id, cls) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.dataset.swarmAgent = id;
    b.dataset.swarm = (this.sw && this.sw.id) || '';
    return b;
  }

  // one line: its time, then the text with each agent's name (\u0001A\u0001) as a button
  swLine(text, cls, ev) {
    if (this.ghostNow) return this.ghost('swarm');
    const div = document.createElement('div');
    div.className = `sw-line ${cls || ''}`;
    const time = document.createElement('time');
    time.textContent = ev && ev.t ? new Date(ev.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const span = document.createElement('span');
    span.className = 'sw-text';
    String(text)
      .split(/\u0001([A-Z]{1,2})\u0001/)
      .forEach((part, i) => {
        if (!part) return;
        if (i % 2) {
          const b = this.swAgentBtn(part, 'sw-who');
          b.textContent = part;
          b.title = t('orch.sw.open', { a: part });
          span.append(b);
        } else span.append(part);
      });
    div.append(time, span);
    this.push(div, 'swarm');
    return div;
  }

  // the check command's line (swarm.check, and its last result in swarm.end): state running · passed · failed ·
  // denied · refused · stopped
  swCheckText(ev) {
    const cmd = ev.command || '';
    const s = Math.max(1, Math.round((Number(ev.ms) || 0) / 1000));
    const tail = ev.tail ? ` ${t('orch.sw.check.tail', { tail: ev.tail })}` : '';
    if (ev.state === 'running') return t(ev.by === 'auto' ? 'orch.sw.check.runningAuto' : 'orch.sw.check.running', { cmd });
    if (ev.state === 'passed') return t('orch.sw.check.passed', { cmd, s });
    if (ev.state === 'failed') return t('orch.sw.check.failed', { cmd, code: ev.code == null ? '?' : ev.code }) + tail;
    return t(`orch.sw.check.${ev.state === 'denied' || ev.state === 'refused' ? ev.state : 'stopped'}`, { cmd });
  }

  // ── a LAB run (server/lab/run.js): one card that keeps the generation and the Cascade counts up to date, then one
  // line per event that matters (a generation, Verified, a better score, tampering, the end). Every lab.* event
  // carries the counts (ev.c), so the card's count line follows any of them. The card stays under the newest line
  // (pinLabCard), so it is right above the answer when the run ends
  lab(ev) {
    if (!this.lb || ev.type === 'lab.start') this.lb = { id: ev.run || '', track: ev.track || 'audit', card: null, stat: null, bar: null, foot: null };
    const lb = this.lb;
    if (ev.type === 'lab.start') {
      // the view on the page always builds its card, also among placeholders (drawStored); push() counts one block as
      // ghost() does, so the block places stay the same
      if (this.ghostNow && !this.extras) {
        lb.card = this.ghost('swarm');
        return;
      }
      lb.track = ev.track === 'optimize' ? 'optimize' : 'audit';
      const card = document.createElement('div');
      card.className = 'swarm-card lab-card';
      card.dataset.lab = lb.id;
      card.innerHTML =
        `<div class="sw-head lab-card-head"><span class="lab-card-id">${ic('lab')}<b>LAB</b><em class="lab-badge warn">${t('party.lab.badge.preview')}</em><em class="lab-badge track-${lb.track}">${lb.track === 'optimize' ? 'OPTIMIZE' : 'AUDIT'}</em></span><span class="sw-goal"></span><button type="button" class="chip mini lab-open-btn" data-lab-act="open"></button></div>` +
        '<div class="sw-place lab-meta"></div>' +
        '<div class="lab-card-bar"></div>' +
        '<div class="sw-place lab-cascade"></div>' +
        '<div class="lab-card-foot" hidden></div>';
      card.querySelector('.sw-goal').textContent = ev.goal || '';
      const openBtn = card.querySelector('.lab-open-btn');
      openBtn.dataset.labRun = lb.id;
      openBtn.textContent = t('party.lab.card.open');
      const b = ev.budgets || {};
      const models = (ev.models || []).map((m) => `${m.ref || '?'}${m.tier === 'local' ? ' (local)' : ''}`).join(', ');
      const time = b.timeLimitMin > 0 ? t('orch.lab.minutes', { n: b.timeLimitMin }) : t('orch.lab.noLimit');
      card.querySelector('.lab-meta').textContent = [t(`orch.lab.track.${lb.track}`), t('orch.lab.limits', { gens: b.maxGenerations || 0, width: b.branchWidth || 0, total: b.maxTotalBranches || 0, time }), t('orch.lab.protected', { n: ev.immutable || 0 }), models].filter(Boolean).join(' · ');
      lb.card = card;
      lb.stat = card.querySelector('.lab-cascade');
      lb.bar = card.querySelector('.lab-card-bar');
      lb.foot = card.querySelector('.lab-card-foot');
      this.push(card, 'swarm');
      this.labStat(ev);
      return;
    }
    this.labStat(ev);
    const line = (text, cls) => this.pinLabCard(this.swLine(text, cls, ev));
    switch (ev.type) {
      case 'lab.baseline':
        line(t('orch.lab.baseline', { score: ev.score }), 'k-check');
        return;
      case 'lab.gen':
        line(t(ev.escape ? 'orch.lab.genEscape' : 'orch.lab.gen', { gen: ev.gen, max: ev.max, n: ev.branches || 0 }), ev.escape ? 'k-criteria' : 'k-criteria-item');
        return;
      case 'lab.branch.stop':
        line(t('party.lab.action.branchStopped', { branch: ev.branch || '' }), 'k-criteria-item');
        return;
      case 'lab.finding':
        line(`★ ${t('orch.lab.finding', { id: ev.id || '', title: ev.title || '', sev: ev.severity || '-' })}${ev.sameProvider ? ` · ${t('orch.lab.sameProvider')}` : ''}`, 'k-check s-passed');
        return;
      case 'lab.score':
        line(t('orch.lab.score', { score: ev.score, base: ev.baseline == null ? '-' : ev.baseline, branch: ev.branch || '' }), 'k-check s-passed');
        return;
      case 'lab.tamper':
        line(t('orch.lab.tamper', { branch: ev.branch || '', files: (ev.changed || []).join(', ') || '-' }), 'k-check s-failed');
        return;
      case 'lab.scope_denied':
        line(t('orch.lab.scopeDenied', { kind: ev.kind || 'scope', target: ev.target || '-', reason: ev.reason || 'scope_denied' }), 'k-check s-failed');
        return;
      case 'lab.tasting':
        line(t('orch.lab.tasting', { gen: ev.gen || 0, summary: String(ev.feedback || '').replace(/\s+/g, ' ').slice(0, 120) }), 'k-criteria-item');
        return;
      case 'lab.end': {
        const known = ['done', 'genLimit', 'converged', 'timeLimit', 'branchLimit', 'stopped', 'error', 'baselineFailed', 'untrackedTarget', 'scopeNotApproved', 'cut'];
        const why = known.includes(ev.reason) ? t(`orch.lab.reason.${ev.reason}`) : String(ev.reason || '');
        line(`★ ${t('orch.lab.end', { why, verified: ev.verified || 0, doors: ev.doors || 0, left: ev.placesLeft || 0 })}`, `k-end s-${ev.status === 'done' ? 'done' : 'left'}`);
        if (lb.foot && !isGhost(lb.card)) {
          lb.foot.hidden = false;
          lb.foot.innerHTML = '';
          const addBtn = (act, label, cls = 'chip mini') => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = cls;
            btn.dataset.labAct = act;
            btn.dataset.labRun = lb.id;
            btn.textContent = label;
            lb.foot.append(btn);
            return btn;
          };
          addBtn('open', t('party.lab.card.open'), 'chip mini lab-primary');
          // lab.end names it bestBranch, a snapshot bestBranchId
          const bestBr = ev.bestBranch || ev.bestBranchId || '';
          if (lb.track === 'optimize' && bestBr) addBtn('adopt', t('party.lab.action.adoptBest'), 'chip mini lab-primary').dataset.labBranch = bestBr;
          addBtn('md', 'Markdown');
          addBtn('json', 'JSON');
        }
        return;
      }
      default:
        return;
    }
  }

  // the LAB card right under the run's newest line
  pinLabCard(afterEl) {
    const card = this.lb && this.lb.card;
    if (!this.extras || !card || isGhost(card) || card.parentNode !== this.blocks) return;
    if (!afterEl || isGhost(afterEl) || afterEl.parentNode !== this.blocks || afterEl.nextElementSibling === card) return;
    // next to each other already: the line moves, not the card (moving the card drops the focus and a click under way)
    if (afterEl.previousElementSibling === card) card.before(afterEl);
    else afterEl.after(card);
    this.markFinal();
    this.paintWorkSoon();
  }

  // the card's count line and visual Cascade progress pills: generation and how many candidates passed each gate
  labStat(ev) {
    const c = ev && ev.c;
    if (!c || !this.lb || !this.lb.stat || isGhost(this.lb.card)) return;
    this.lb.stat.textContent = t('orch.lab.cascade', { gen: c.gen || 0, max: c.maxGen || 0, candidates: c.candidates || 0, verify: c.verifyPass || 0, refute: c.refutePass || 0, verified: c.verified || 0, doors: c.doors || 0 });
    if (this.lb.bar) {
      const steps = [
        ['candidates', c.candidates || 0, ''],
        ['verify', c.verifyPass || 0, ''],
        ['refute', c.refutePass || 0, ''],
        ['confirm', c.confirmPass || 0, ''],
        ['verified', c.verified || 0, 'ok'],
        ['doors', c.doors || 0, 'door'],
      ];
      this.lb.bar.innerHTML = '';
      for (const [k, n, cls] of steps) {
        const p = document.createElement('span');
        p.className = `lab-cpill${cls ? ` ${cls}` : ''}`;
        const sm = document.createElement('small');
        sm.textContent = t(`party.lab.cascade.${k}`);
        const b = document.createElement('b');
        b.textContent = String(n);
        p.append(sm, b);
        this.lb.bar.append(p);
      }
    }
  }

  // in an AGENT LOG: where a turn of the agent begins, and why it was woken
  swarmTurn(ev) {
    if (this.ghostNow) return this.ghost('swarm');
    const div = document.createElement('div');
    div.className = 'sw-turn';
    div.textContent = t('orch.sw.turn', { n: ev.n || 1, why: t(`orch.sw.why.${String(ev.why || 'start').replace(/^wake:/, '')}`) });
    this.push(div, 'swarm');
  }

  // in an AGENT LOG: a note Crunch Code handed the agent, and how (an interrupt, after a tool result, in a new turn)
  swarmNote(ev) {
    if (this.ghostNow) return this.ghost('swarm');
    const div = document.createElement('div');
    div.className = `sw-note how-${ev.how || 'wake'}`;
    div.innerHTML = '<b></b><pre class="no-ic"></pre>';
    div.querySelector('b').textContent = t(`orch.sw.how.${ev.how || 'wake'}`);
    div.querySelector('pre').textContent = String(ev.text || '');
    this.push(div, 'swarm');
  }

  // what the harness slipped in before the prompt: AGENTS.md files and/or the date + branch.
  // Click → GRIMOIRE (the full text the model reads).
  context(ev) {
    if (ev.crunch) return this.crunch(ev.crunch);
    if (this.ghostNow) {
      this.ghost('ctx');
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctx-line';
    const ins = ev.instructions;
    const parts = [];
    if (ins) {
      const used = (ins.files || []).filter((f) => !f.omitted);
      const cut = (ins.files || []).some((f) => f.truncated || f.omitted);
      if (ins.status === 'cleared') parts.push(`<b>${t('tr.ctx.cleared')}</b>`);
      else {
        const names = used.map((f) => `<span class="ctx-file ${f.scope}">${esc(f.name)}<small>${f.scope === 'global' ? t('tr.ctx.global') : esc(folderOf(f.path))}</small></span>`).join('');
        parts.push(`<b>${ins.status === 'updated' ? t('tr.ctx.updated') : t('tr.ctx.equipped')}</b> ×${used.length} ${names}${cut ? ` <em>${t('tr.ctx.cut')}</em>` : ''}`);
      }
      b.classList.add(ins.status);
    }
    if (ev.runtime) parts.push(`<span class="ctx-env">📅 ${esc(ev.runtime.date)}${ev.runtime.branch ? ` · ⎇ ${esc(ev.runtime.branch)}` : ''}</span>`);
    const eq = ev.equipments;
    if (eq) parts.push(`<span class="ctx-equip">🎒 ${eq.status === 'removed' ? t('tr.ctx.equipOff') : t('tr.ctx.equipOn', { n: eq.ids.length, w: eq.weight })}</span>`);
    b.innerHTML = `${parts.join('')}<i>GRIMOIRE ▸</i>`;
    b.title = t('tr.ctx.title');
    b.addEventListener('click', () => this.tr.onContext && this.tr.onContext());
    this.push(b, 'ctx');
  }

  // CRUNCH (server/crunch.js): a long conversation made shorter, by our own loop or by a harness (Claude Code, Codex,
  // Grok Build). One line per CRUNCH id: 'start' makes it, 'progress' / 'done' / 'failed' change it (a line already
  // there; a placeholder stays one). A line with a summary opens it on a click
  crunch(c) {
    if (!this.crunches) this.crunches = new Map();
    const id = String(c.id || '');
    let el = id ? this.crunches.get(id) : null;
    if (!el) {
      if (this.ghostNow) {
        const g = this.ghost('crunch');
        if (id) this.crunches.set(id, g);
        return;
      }
      el = document.createElement('div');
      el.className = 'crunch-line';
      el._c = {};
      this.push(el, 'crunch');
      if (id) this.crunches.set(id, el);
    }
    if (isGhost(el)) return;
    el._c = { ...el._c, ...c };
    paintCrunch(el);
    this.tr.scroll();
  }

  error(message) {
    if (this.ghostNow) {
      this.ghost('err');
      return;
    }
    const div = document.createElement('div');
    div.className = 'err';
    div.textContent = `✗ ${message}`;
    this.push(div, 'err');
  }

  // a skill candidate (server/skills/suggest.js): at the bottom of the turn, under its numbers
  skillCandidate(ev) {
    if (!this.extras) return;
    this.root.appendChild(skillCard(this.tr, ev));
    this.tr.scroll();
  }

  // the colour stage the turn ended at (the shared battle's, 0 … 6) stays on its text and result after the screen
  // goes back to black and white (style.css .msg.ai[data-pal]). At least stage 1 (4 colours): a turn that ended
  // in black and white still reads
  palette(stage) {
    this.root.dataset.palStage = String(stage); // the stage itself: Transcript.relook paints it again
    this.root.dataset.pal = palOf(stage);
  }

  finish(stats) {
    this.thinkingEnd();
    this.partnerStop(0); // a partner never came for the last request (STOP): its time stops here
    this.completed = !stats?.failed && !stats?.aborted && (!stats?.outcome || stats.outcome === 'ok');
    this.root.classList.remove('live');
    // the work under its line with the turn's numbers; the answer's place and the pictures it names
    this.markFinal();
    this.keepNamedMedia();
    this.paintWork();
    const bits = [`${stats.time.toFixed(1)}s`];
    if (stats.ttft != null) bits.push(`TTFT ${stats.ttft.toFixed(2)}s`);
    bits.push(`in ${fmt(stats.tokIn)}`, `out ${fmt(stats.tokOut)}`);
    if (stats.cacheRate != null) bits.push(`cache ${Math.round(stats.cacheRate * 100)}%`);
    if (stats.tools) bits.push(`${stats.tools} tools`);
    const sc = stats.score && stats.score.score ? stats.score : null;
    const streakBit = sc && sc.streakMult > 1 ? ` × STREAK ${sc.streakMult.toFixed(1)}` : '';
    // a queued turn (resumed) counts only the BATTLE it gained in its own turn: "+0.84"
    const scoreBit = sc ? ` <span class="score" title="POWER × MULT × BATTLE × RANK × STREAK">${esc(`${fmt(sc.power)} × ${sc.mult.toFixed(2)} × ${sc.resumed ? '+' : ''}${sc.battle.toFixed(2)} × ${sc.rank}${sc.rankMult}${streakBit} = ${fmt(sc.score)}`)}</span>` : '';
    const gain = (stats.dopa || 0) + (stats.scoreBonus || 0);
    this.foot.innerHTML = `${bits.map(esc).join(' · ')} <b class="rank r-${esc(stats.rank)}">${esc(stats.rank)}</b>${scoreBit}${gain > 0 ? ` <span class="gain">+${fmt(gain)} ◆</span>` : ''}`;
    // stats.at: when the turn ended (ms): its time at the right end of the line (stampOf)
    const when = timeEl(stats.at);
    if (when) this.foot.appendChild(when);
    // the turn's id on its element (deterministic fallback when an older turn has no turnId),
    // and listeners (gm-cards.js logViews, bookmarks.js toggle button)
    if (this.extras) {
      if (!this.turnId) {
        const container = this.root.parentElement || (this.tr && this.tr.root);
        const nodes = container ? [...container.querySelectorAll('.msg.ai')] : [];
        const idx = nodes.indexOf(this.root);
        this.turnId = `idx:${idx >= 0 ? idx : nodes.length}`;
      }
      this.root.dataset.turn = this.turnId;
      if (this.tr.onFinish) this.tr.onFinish(this);
      if (this.tr.onTurnFinish) this.tr.onTurnFinish(this);
    }
    this.tr.scroll();
  }
}
