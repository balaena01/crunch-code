// Text that does not fit, on a phone: a label cut off with "…" waits, slides slowly to show its end, waits,
// and slides back. No markup changes: any element the stylesheets cut with text-overflow: ellipsis is a
// candidate, and the slide is its own scrollLeft (so the app can keep rewriting the text).
// Runs only while html.is-mobile is on and the page is visible; never with prefers-reduced-motion.
const SPEED = 26; // px per second
const WAIT = 1.6; // seconds at each end
const SCAN_MS = 1500;

let selector = '';
const active = new Map(); // element → { dist, phase, t }

// the selectors whose rules say text-overflow: ellipsis (same-origin stylesheets only)
function collectSelectors() {
  const found = new Set();
  const walk = (rules) => {
    for (const r of rules) {
      if (r.cssRules && !r.selectorText) walk(r.cssRules); // @media and friends
      else if (r.style && r.style.textOverflow === 'ellipsis' && r.selectorText) for (const s of r.selectorText.split(',')) found.add(s.trim());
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

function scan() {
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

function stop(el) {
  el.classList.remove('marq');
  el.scrollLeft = 0;
  active.delete(el);
}

let last = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  for (const [el, s] of active) {
    if (!onScreen(el)) {
      stop(el);
      continue;
    }
    const dist = el.scrollWidth - el.clientWidth;
    if (dist <= 2) {
      stop(el);
      continue;
    }
    s.t += dt;
    if (s.phase === 'wait0') {
      if (s.t > WAIT) Object.assign(s, { phase: 'go', t: 0 });
    } else if (s.phase === 'go') {
      el.classList.add('marq');
      el.scrollLeft = Math.min(dist, s.t * SPEED);
      if (el.scrollLeft >= dist - 0.5) Object.assign(s, { phase: 'wait1', t: 0 });
    } else if (s.phase === 'wait1') {
      if (s.t > WAIT) Object.assign(s, { phase: 'back', t: 0 });
    } else {
      el.scrollLeft = Math.max(0, dist - s.t * SPEED * 2);
      if (el.scrollLeft <= 0.5) {
        el.classList.remove('marq');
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
