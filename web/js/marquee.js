// Text that does not fit, on a phone: a label cut off with "…" waits, slides slowly to show its end, waits,
// and slides back. No markup changes: any element the stylesheets cut with text-overflow: ellipsis is a
// candidate (so the app can keep rewriting the text).
// The slide is a negative text-indent, not scrollLeft: Safari lays the "…" into the line itself, so scrolling
// a cut line only showed the cut text ("hd_hernes…"). Changing the indent lays the line out again each frame,
// with text-overflow: clip set on the element while it slides.
// Runs only while html.is-mobile is on and the page is visible; never with prefers-reduced-motion.
//
// Text cut after a few lines (-webkit-line-clamp, e.g. a task type's role): on every screen size, it waits,
// scrolls up slowly to its last line, waits, and goes back to the top. While the pointer is on it, it stops.
// The clamp is lifted while it scrolls (the box keeps its height), so the hidden lines are really there.
const SPEED = 26; // px per second
const WAIT = 1.6; // seconds at each end
const V_SPEED = 11; // px per second, up (about one line in 1.6 s)
const V_WAIT = 2.4; // seconds at the top and at the bottom
const SCAN_MS = 1500;

let selector = '';
let vSelector = null;
const active = new Map(); // element → { dist, phase, t }
const vActive = new Map(); // element → { dist, phase, t, h }

// the selectors whose rules say text-overflow: ellipsis (same-origin stylesheets only)
// (clamped = true: the selectors whose rules set -webkit-line-clamp instead)
function collectSelectors(clamped = false) {
  const found = new Set();
  const hit = (st) => (clamped ? Number(st.getPropertyValue('-webkit-line-clamp')) > 0 : st.textOverflow === 'ellipsis');
  const walk = (rules) => {
    for (const r of rules) {
      if (r.cssRules && !r.selectorText) walk(r.cssRules); // @media and friends
      else if (r.style && r.selectorText && hit(r.style)) for (const s of r.selectorText.split(',')) found.add(s.trim());
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules);
    } catch {
      // a cross-origin sheet (web fonts): not ours to read
    }
  }
  return [...found].filter((s) => !/::?(before|after|placeholder)/.test(s)).join(', ');
}

const fits = (el) => el.scrollWidth <= el.clientWidth + 2;
const onScreen = (el) => {
  if (!el.isConnected || !el.offsetParent) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
};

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
  for (const el of list) if (!vActive.has(el) && onScreen(el) && el.scrollHeight > el.clientHeight + 2) vActive.set(el, { phase: 'wait0', t: 0 });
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

function frameClamped(dt) {
  for (const [el, s] of vActive) {
    if (!onScreen(el)) {
      if (s.phase !== 'wait0') unclamp(el, s, false);
      vActive.delete(el);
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

function scan() {
  scanClamped();
  if (!document.documentElement.classList.contains('is-mobile') || document.hidden) return;
  if (!selector) selector = collectSelectors();
  if (!selector) return;
  let list;
  try {
    list = document.querySelectorAll(selector);
  } catch {
    return;
  }
  for (const el of list) {
    if (active.has(el) || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) continue;
    if (onScreen(el) && !fits(el)) active.set(el, { phase: 'wait0', t: 0 });
  }
}

const slide = (el, on) => {
  el.classList.toggle('marq', on);
  el.style.textOverflow = on ? 'clip' : '';
  if (!on) el.style.textIndent = '';
};

function stop(el) {
  slide(el, false);
  el.scrollLeft = 0;
  active.delete(el);
}

let last = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  frameClamped(dt);
  for (const [el, s] of active) {
    if (!onScreen(el)) {
      stop(el);
      continue;
    }
    // how far to slide: measured while resting (no indent), so the text can change between slides
    if (s.phase === 'wait0') {
      const dist = el.scrollWidth - el.clientWidth;
      if (dist <= 2) {
        stop(el);
        continue;
      }
      s.dist = dist;
    }
    const dist = s.dist || 0;
    s.t += dt;
    if (s.phase === 'wait0') {
      if (s.t > WAIT) {
        slide(el, true);
        // a flex / grid box has no line to indent: it slides by scrolling, as before
        s.scroll = /flex|grid/.test(getComputedStyle(el).display);
        Object.assign(s, { phase: 'go', t: 0 });
      }
    } else if (s.phase === 'go') {
      const x = Math.min(dist, s.t * SPEED);
      if (s.scroll) el.scrollLeft = x;
      else el.style.textIndent = `${-x}px`;
      if (x >= dist - 0.5) Object.assign(s, { phase: 'wait1', t: 0 });
    } else if (s.phase === 'wait1') {
      if (s.t > WAIT) Object.assign(s, { phase: 'back', t: 0 });
    } else {
      const x = Math.max(0, dist - s.t * SPEED * 2);
      if (s.scroll) el.scrollLeft = x;
      else el.style.textIndent = `${-x}px`;
      if (x <= 0.5) {
        slide(el, false);
        Object.assign(s, { phase: 'wait0', t: 0 });
      }
    }
  }
  requestAnimationFrame(frame);
}

export function startMarquee() {
  if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  setInterval(scan, SCAN_MS);
  setTimeout(scan, 600);
  requestAnimationFrame(frame);
}
