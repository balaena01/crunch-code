// ── quest log ─────────────────────────────────────────────────────────
// The QUEST LOG (#quest). Moved from main.js (Issue #8, stage M1). What ran when main.js loaded (finding #quest, its
// IntersectionObserver and its scroll handler) is in initQuestLog(), which main.js calls where that code was.
import { $ } from './dom.js';
import { C, toVar } from './theme.js';

// Every line is kept (up to QUEST_KEEP; past that the oldest go). The page shows the newest QUEST_SHOW; scrolling
// up to the top puts older lines back, QUEST_SHOW at a time. It follows the newest line unless you scrolled up
// yourself (then new lines are added below without moving what you read).
let questEl = null; // #quest (initQuestLog)
const QUEST_SHOW = 120;
const QUEST_KEEP = 2000;
// A phone shows only the newest lines that fit: the list sits at the bottom of its box and does not scroll
// (style.css), and only the newest QUEST_PHONE lines are on the page (more than any phone's box holds). Nothing
// there reads the list's height or moves its scroll
const QUEST_PHONE = 40;
const questPhone = () => document.documentElement.classList.contains('is-mobile');
const questLines = []; // every kept <li>, oldest first
let questFrom = 0; // index in questLines of the first line on the page
let questFollow = true;
let questAuto = -1; // the scrollTop we set ourselves
let questLast = 0;
// following: the QUEST LOG goes to its newest line once a frame (going there after every line laid the page out each
// time), and only while it is on screen (a phone's STATUS page); off screen it goes there when it shows again
let questScrollQueued = false;
let questOnScreen = true;
let questScrollLater = false;
// main.js calls this once, where this code ran when it loaded (between the celebrations and the arena)
export function initQuestLog() {
  questEl = $('quest');
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver((list) => {
      questOnScreen = list[list.length - 1].isIntersecting;
      if (questOnScreen && questScrollLater) {
        questScrollLater = false;
        questToBottom();
      }
    }).observe(questEl);
  }
  questEl.addEventListener('scroll', () => {
    // our own move to the newest line comes this frame (questToBottom): a line taken off the top has moved the scroll
    // meanwhile (the browser keeps what was on screen in place), which is not you scrolling up
    if (questScrollQueued) return;
    const top = questEl.scrollTop;
    if (questAuto >= 0 && Math.abs(top - questAuto) <= 1) {
      questLast = top;
      return;
    }
    questAuto = -1;
    const gap = questEl.scrollHeight - top - questEl.clientHeight;
    const up = top < questLast - 1;
    questLast = top;
    questFollow = up ? gap < 4 : gap < 30;
    if (top < 60) questOlder();
  }, { passive: true });
}
export function questToBottom() {
  if (questPhone()) return;
  if (!questOnScreen) {
    questScrollLater = true;
    return;
  }
  if (questScrollQueued) return;
  questScrollQueued = true;
  requestAnimationFrame(() => {
    questScrollQueued = false;
    if (questFollow) questSetTop(questEl.scrollHeight);
  });
}
function questSetTop(v) {
  questEl.scrollTop = v;
  questAuto = questEl.scrollTop;
  questLast = questAuto;
}
function questOlder() {
  if (!questFrom) return;
  const from = Math.max(0, questFrom - QUEST_SHOW);
  const anchor = questEl.firstChild;
  const y0 = anchor ? anchor.getBoundingClientRect().top : 0;
  const frag = document.createDocumentFragment();
  for (let i = from; i < questFrom; i++) frag.appendChild(questLines[i]);
  questEl.insertBefore(frag, anchor);
  questFrom = from;
  if (anchor) questSetTop(questEl.scrollTop + anchor.getBoundingClientRect().top - y0);
}
export function quest(icon, text, color = C.ink) {
  const li = document.createElement('li');
  const d = new Date();
  li.innerHTML = `<span class="qi"></span><span class="qt"></span><span class="qtime">${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}</span>`;
  li.querySelector('.qi').textContent = icon;
  li.querySelector('.qi').style.color = toVar(color);
  li.querySelector('.qt').textContent = text;
  // off screen: no slide in (its animation would have the browser make frames for a line no one sees)
  if (!questOnScreen) li.classList.add('quiet');
  questLines.push(li);
  questEl.appendChild(li);
  if (questLines.length > QUEST_KEEP) {
    const drop = questLines.splice(0, questLines.length - QUEST_KEEP);
    drop.forEach((n) => n.remove());
    questFrom = Math.max(0, questFrom - drop.length);
  }
  const phone = questPhone();
  if (questFollow || phone) {
    // following: only the newest QUEST_SHOW stay on the page (the rest are kept for scrolling up); a phone: the
    // newest QUEST_PHONE
    const extra = questLines.length - questFrom - (phone ? QUEST_PHONE : QUEST_SHOW);
    for (let i = 0; i < extra; i++) questLines[questFrom + i].remove();
    if (extra > 0) questFrom += extra;
    questToBottom();
  }
  return li;
}
