// The script the trailer recorder (record.mjs) puts into the page before the app's own scripts run.
//   - a clock of its own: setTimeout / setInterval, requestAnimationFrame, performance.now, Date and every CSS and Web
//     Animation follow it. While the page loads it follows the real clock; once recording starts, it moves only when
//     the recorder says step(ms), so each video frame is the page exactly 1/fps seconds after the last one
//   - Math.random from a fixed seed: the same particles, delays and choices on every run
//   - text that must not be on screen (the test folder's path, the user's name) is replaced before it is painted
//   - the dev replay files (/dev/replay.json, /dev/raid-replay.json) come from the recorder (content.mjs), not the server
// Nothing here changes the app's files: it lives only in the recording browser's page. It is a page script, kept as
// a string: the recorder puts it in with CDP Page.addScriptToEvaluateOnNewDocument.
// startManual: the clock moves only by step() from the first line of the page (record.mjs steps it while the page
// starts up, without keeping those frames)
export function injectSource({ seed = 1, mask = [], replays = {}, lang = 'ja', css = '', startManual = true } = {}) {
  const cfg = JSON.stringify({ seed, mask, replays, lang, css, startManual });
  return `(() => {
  if (window.__trailer) return;
  const CFG = ${cfg};
  try { localStorage.setItem('adhd-herness:lang', CFG.lang); } catch {}

  // ── text that is never painted ──
  const MASK = CFG.mask.filter((m) => m && m[0]);
  const fix = (s) => { let out = s; for (const [a, b] of MASK) if (out.includes(a)) out = out.split(a).join(b); return out; };
  const fixNode = (n) => {
    if (n.nodeType === 3) { const v = n.nodeValue; if (v && MASK.some(([a]) => v.includes(a))) n.nodeValue = fix(v); return; }
    if (n.nodeType !== 1) return;
    for (const at of ['title', 'placeholder', 'aria-label', 'value']) { const v = n.getAttribute && n.getAttribute(at); if (v && MASK.some(([a]) => v.includes(a))) n.setAttribute(at, fix(v)); }
    if ((n.tagName === 'INPUT' || n.tagName === 'TEXTAREA') && n.value && MASK.some(([a]) => n.value.includes(a))) n.value = fix(n.value);
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let x = w.nextNode(); x; x = w.nextNode()) if (x !== n) fixNode(x);
  };
  if (MASK.length) {
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') fixNode(m.target);
        else if (m.type === 'attributes') fixNode(m.target);
        else for (const n of m.addedNodes) fixNode(n);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label', 'value'] });
  }
  if (CFG.css) {
    const addCss = () => { const s = document.createElement('style'); s.id = 'trailer-css'; s.textContent = CFG.css; (document.head || document.documentElement).appendChild(s); };
    if (document.head) addCss(); else document.addEventListener('DOMContentLoaded', addCss, { once: true });
  }

  // ── the dev replay files ──
  // their events keep the times they were recorded at; the page takes the first token's time from them (main.js
  // T.firstWall = ev.t) and the start from now, so a replay would show a negative TTFT: the times are moved to now
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    for (const [k, raw] of Object.entries(CFG.replays)) {
      if (!url.endsWith(k)) continue;
      let body = raw;
      try {
        const evs = JSON.parse(raw);
        if (Array.isArray(evs) && evs.length && typeof evs[0].t === 'number') {
          const d = Date.now() - evs[0].t;
          for (const e of evs) if (typeof e.t === 'number') e.t += d;
          body = JSON.stringify(evs);
        }
      } catch {}
      return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return realFetch(input, init);
  };

  // ── random from a seed (xorshift32) ──
  let s = (CFG.seed >>> 0) || 1;
  Math.random = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };

  // ── the clock ──
  const R = { now: performance.now.bind(performance), dateNow: Date.now.bind(Date), raf: window.requestAnimationFrame.bind(window), st: window.setTimeout.bind(window) };
  let v = R.now(); // what performance.now says
  const dateOff = R.dateNow() - v;
  let auto = !CFG.startManual;
  let lastReal = R.now();
  let seq = 1;
  const timers = new Map(); // id → { at, fn, args, every }
  let rafSeq = 1;
  let rafs = new Map();
  performance.now = () => v;
  const RD = Date;
  class VDate extends RD { constructor(...a) { if (a.length) super(...a); else super(dateOff + v); } static now() { return dateOff + v; } }
  window.Date = VDate;
  // a timer made while another one runs waits at least 4 ms (as browsers clamp nested timeouts): a chain of
  // setTimeout(…, 0) moves the clock on instead of keeping one step busy for ever
  let firing = false;
  window.setTimeout = (fn, ms, ...args) => { const id = seq++; const d = Math.max(firing ? 4 : 0, Number(ms) || 0); timers.set(id, { at: v + d, fn, args, every: 0 }); return id; };
  window.setInterval = (fn, ms, ...args) => { const every = Math.max(4, Number(ms) || 0); const id = seq++; timers.set(id, { at: v + every, fn, args, every }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (cb) => { const id = rafSeq++; rafs.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };
  const nextTimer = (until) => { let best = null; for (const [id, t] of timers) if (t.at <= until && (!best || t.at < best[1].at || (t.at === best[1].at && id < best[0]))) best = [id, t]; return best; };
  const fire = (t) => { firing = true; try { if (typeof t.fn === 'function') t.fn(...t.args); } catch (e) { console.error(e); } finally { firing = false; } };
  const flush = async () => { for (let k = 0; k < 4; k++) await 0; };
  // CSS animations, transitions and element.animate(): paused, and put where the clock says
  const seen = new WeakMap();
  const syncAnims = () => {
    for (const a of document.getAnimations()) {
      let st = seen.get(a);
      if (!st) { st = { t0: v - (Number(a.currentTime) || 0) / (a.playbackRate || 1) }; seen.set(a, st); }
      if (a.playState === 'finished') continue;
      const ct = (v - st.t0) * (a.playbackRate || 1);
      const end = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming().endTime : Infinity;
      if (a.playState !== 'paused') a.pause();
      if (Number.isFinite(end) && ct >= end) { try { a.finish(); } catch { a.currentTime = end; } }
      else a.currentTime = Math.max(0, ct);
    }
  };
  async function step(ms) {
    const target = v + ms;
    // at most 2000 timers a step (the rest are due on the next one)
    let fired = 0;
    for (let t = nextTimer(target); t && fired++ < 2000; t = nextTimer(target)) {
      const [id, x] = t;
      if (x.at > v) v = x.at;
      if (x.every) x.at += x.every; else timers.delete(id);
      fire(x);
      await flush();
    }
    v = target;
    const list = rafs; rafs = new Map();
    for (const cb of list.values()) { try { cb(v); } catch (e) { console.error(e); } }
    await flush();
    if (!auto) syncAnims();
  }
  // while the page loads: the clock follows the real one, a frame at a time
  let busy = false;
  const tick = () => {
    const now = R.now();
    const d = now - lastReal; lastReal = now;
    if (auto && !busy) { busy = true; step(Math.min(d, 100)).finally(() => { busy = false; }); }
    R.raf(tick);
  };
  R.raf(tick);
  window.__trailer = {
    // recording starts: from now on only step() moves the clock
    manual() { auto = false; syncAnims(); return v; },
    step,
    now: () => v,
  };
})();`;
}
