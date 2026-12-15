// Text that does not fit, on a phone: a label cut off with "…" waits, slides slowly to show its end, waits,
// and slides back. No markup changes at rest: any element the stylesheets cut with text-overflow: ellipsis is a
// candidate (so the app can keep rewriting the text). Two are not, and stay cut with "…": the QUEST LOG's lines, and
// the session's name on the LOG panel's frame (the same name slides in the phone's top bar).
// The slide moves an inner box (<marq-in>) with transform: translateX, as a CSS transition: the compositor runs it,
// with no layout and no script on each frame (a phone's battery; the old text-indent laid the line out again on
// every frame). The element's content goes into that box only while it slides, and comes out again after; if the
// app rewrites the text meanwhile, the slide stops and starts again later. While it slides the element has
// text-overflow: clip (.marq), so its real end shows, not "…". The box is an element of its own name, not a span:
// a rule for spans in the label's place (the LOG title's ".panel-title span:first-child", the big pixel face) would
// otherwise apply to the box, and the text would grow while it slides.
// Whether a candidate is on screen is read at a scan (every SCAN_MS: one layout at most). Only the ones sliding or
// scrolling are watched by an IntersectionObserver, which stops them when they leave the screen (no layout is read
// on each frame). Watching every candidate (hundreds of LOG rows after a long turn) made the browser compute them
// all again on every frame that changed the page.
// Slide only in visible phone and foldable layouts. Respect reduced motion.
//
// Text cut after a few lines (-webkit-line-clamp, e.g. a task type's role): on every screen size, it waits,
// scrolls up slowly to its last line, waits, and goes back to the top. While the pointer is on it, it stops.
// The clamp is lifted while it scrolls (the box keeps its height), so the hidden lines are really there. Only this
// scrolling uses a frame loop, and the loop runs only while such a text is on screen.
// The tavern's printed session titles use the same horizontal timing.
export const SPEED = 26; // px per second
export const BACK_SPEED = SPEED * 2;
export const WAIT = 1.6; // seconds at each end
const V_SPEED = 11; // px per second, up (about one line in 1.6 s)
const V_WAIT = 2.4; // seconds at the top and at the bottom
const SCAN_MS = 1500;

let selector = '';
let vSelector = null;
const active = new Map(); // element → { phase, timer, span, dist, mo }
const vActive = new Map(); // element → { dist, phase, t, h }
const visible = new Set(); // the sliding / scrolling ones still on screen (the IntersectionObserver)
let io = null;

// the selectors whose rules say text-overflow: ellipsis (same-origin stylesheets only)
// (clamped = true: the selectors whose rules set -webkit-line-clamp instead)
function collectSelectors(clamped = false) {
  const found = new Set();
  const hit = (st) => (clamped ? Number(st.getPropertyValue('-webkit-line-clamp')) > 0 : st.textOverflow === 'ellipsis');
  const walk = (rules) => {
    for (const r of rules) {
      if (r.styleSheet) read(r.styleSheet); // @import, including the tavern's session list
      else if (r.cssRules && !r.selectorText) walk(r.cssRules); // @media and friends
      else if (r.style && r.selectorText && hit(r.style)) found.add(r.selectorText); // keep commas inside :is()
    }
  };
  function read(sheet) {
    try {
      walk(sheet.cssRules);
    } catch {
      // a cross-origin sheet (web fonts): not ours to read
    }
  }
  for (const sheet of document.styleSheets) read(sheet);
  return [...found].filter((s) => !/::?(before|after|placeholder)/.test(s)).join(', ');
}

const fits = (el) => el.scrollWidth <= el.clientWidth + 2;
// on screen now (read at a scan; a hidden one has no size)
const onScreen = (el) => {
  if (!el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
};
// watched while it slides or scrolls: the observer says when it goes off screen
function watch(el) {
  visible.add(el);
  io.observe(el);
}
function unwatch(el) {
  if (active.has(el) || vActive.has(el)) return;
  visible.delete(el);
  io.unobserve(el);
}
function onSeen(entries) {
  for (const e of entries) {
    if (e.isIntersecting) {
      if (active.has(e.target) || vActive.has(e.target)) visible.add(e.target);
    } else {
      visible.delete(e.target);
      if (active.has(e.target)) stop(e.target);
      if (vActive.has(e.target)) vStop(e.target);
    }
  }
}

// ── one line: slides ──
function later(el, s, seconds, fn) {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    if (active.get(el) === s) fn(el, s);
  }, seconds * 1000);
}

// the content into the inner box; a flex or grid label keeps its row (the box lays its items out the same way)
function wrap(el, s) {
  const span = document.createElement('marq-in');
  span.className = 'marq-in';
  const cs = getComputedStyle(el);
  if (/flex|grid/.test(cs.display)) Object.assign(span.style, { display: 'inline-flex', alignItems: cs.alignItems, columnGap: cs.columnGap });
  while (el.firstChild) span.appendChild(el.firstChild);
  el.appendChild(span);
  el.classList.add('marq');
  s.span = span;
  // the app rewrites the text while it slides: stop now (it starts again with the new text later)
  s.mo = new MutationObserver(() => {
    if (span.parentNode !== el || el.childNodes.length !== 1) stop(el);
  });
  s.mo.observe(el, { childList: true });
}

function unwrap(el, s) {
  if (s.mo) s.mo.disconnect();
  s.mo = null;
  const span = s.span;
  s.span = null;
  el.classList.remove('marq');
  if (!span || span.parentNode !== el) return; // the app replaced the content: nothing to take out
  while (span.firstChild) el.insertBefore(span.firstChild, span);
  span.remove();
}

function slideTo(s, x, seconds) {
  s.span.style.transition = `transform ${seconds.toFixed(2)}s linear`;
  s.span.style.transform = `translateX(${-x}px)`;
}

// resting: measure (no box, no indent), then put the content in the box and slide to the end
function go(el, s) {
  if (!visible.has(el)) return stop(el);
  const dist = el.scrollWidth - el.clientWidth;
  if (dist <= 2) return stop(el);
  s.dist = dist;
  wrap(el, s);
  s.span.style.transform = 'translateX(0px)';
  void s.span.offsetWidth; // the start of the transition (once per slide)
  const dur = dist / SPEED;
  slideTo(s, dist, dur);
  s.phase = 'go';
  later(el, s, dur + WAIT, back);
}

function back(el, s) {
  if (!s.span) return stop(el);
  const dur = s.dist / BACK_SPEED;
  slideTo(s, 0, dur);
  s.phase = 'back';
  later(el, s, dur + 0.05, rest);
}

function rest(el, s) {
  unwrap(el, s);
  s.phase = 'wait0';
  later(el, s, WAIT, go);
}

function start(el) {
  const s = { phase: 'wait0', timer: 0, span: null, dist: 0, mo: null };
  active.set(el, s);
  watch(el);
  later(el, s, WAIT, go);
}

function stop(el) {
  const s = active.get(el);
  if (!s) return;
  clearTimeout(s.timer);
  active.delete(el);
  unwatch(el);
  unwrap(el, s);
}

// ── a few lines: scroll up (the frame loop runs only while one is on screen) ──
let looping = false;
let last = 0;
function loop() {
  if (looping || !vActive.size) return;
  looping = true;
  last = 0;
  requestAnimationFrame(frame);
}

function scanClamped() {
  if (document.hidden) return;
  if (vSelector === null) vSelector = collectSelectors(true);
  if (!vSelector) return;
  let list;
  try {
    list = document.querySelectorAll(vSelector);
  } catch {
    return;
  }
  for (const el of list) {
    if (!vActive.has(el) && onScreen(el) && el.scrollHeight > el.clientHeight + 2) {
      vActive.set(el, { phase: 'wait0', t: 0 });
      watch(el);
    }
  }
  loop();
}

// lift the clamp (keeping the height it had) to scroll; put it back at the top
function unclamp(el, s, on) {
  el.classList.toggle('marq-v', on);
  if (on) {
    s.h = el.clientHeight;
    el.style.maxHeight = `${s.h}px`;
    el.style.display = 'block';
    el.style.webkitLineClamp = 'unset';
  } else {
    el.scrollTop = 0;
    el.style.maxHeight = el.style.display = el.style.webkitLineClamp = '';
  }
}

function vStop(el) {
  const s = vActive.get(el);
  if (s && s.phase !== 'wait0') unclamp(el, s, false);
  vActive.delete(el);
  unwatch(el);
}

function frameClamped(dt) {
  for (const [el, s] of vActive) {
    if (!el.isConnected || !visible.has(el)) {
      vStop(el);
      continue;
    }
    if (el.matches(':hover')) continue; // being read: stay where it is
    s.t += dt;
    if (s.phase === 'wait0') {
      if (s.t > V_WAIT) {
        unclamp(el, s, true);
        s.dist = el.scrollHeight - el.clientHeight;
        if (s.dist <= 2) {
          unclamp(el, s, false);
          vActive.delete(el);
          unwatch(el);
          continue;
        }
        Object.assign(s, { phase: 'go', t: 0 });
      }
    } else if (s.phase === 'go') {
      const y = Math.min(s.dist, s.t * V_SPEED);
      el.scrollTop = y;
      if (y >= s.dist - 0.5) Object.assign(s, { phase: 'wait1', t: 0 });
    } else if (s.phase === 'wait1') {
      if (s.t > V_WAIT) {
        unclamp(el, s, false);
        Object.assign(s, { phase: 'wait0', t: 0 });
      }
    }
  }
}

function frame(now) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  frameClamped(dt);
  if (vActive.size && !document.hidden) requestAnimationFrame(frame);
  else looping = false;
}

function scan() {
  scanClamped();
  const cl = document.documentElement.classList;
  if (document.hidden || (!cl.contains('is-mobile') && !cl.contains('is-duo') &&
      !document.documentElement.hasAttribute('data-tavern-phone'))) return;
  if (!selector) selector = collectSelectors();
  if (!selector) return;
  let list;
  try {
    list = document.querySelectorAll(selector);
  } catch {
    return;
  }
  for (const el of list) {
    if (active.has(el) || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.id === 'log-session' || el.closest('.quest')) continue;
    if (onScreen(el) && !fits(el)) start(el);
  }
  // a label that left the page (its row was redrawn) stops
  for (const el of active.keys()) if (!el.isConnected) stop(el);
}

export function startMarquee() {
  if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof IntersectionObserver !== 'function') return;
  io = new IntersectionObserver(onSeen);
  setInterval(scan, SCAN_MS);
  setTimeout(scan, 600);
}
