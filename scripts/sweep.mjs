// npm run sweep: every screen at phone size (390 × 844, touch, an iPhone's user agent) in a headless
// Chrome / Edge, failing on what a phone user trips over:
//   OUT       something sticks out of the screen (the page gets wider than the phone)
//   SIDEWAYS  a box can be scrolled sideways (code blocks and pictures are allowed to)
//   CLIPPED   a box cuts off what is inside it (text running out of a card); "…" text is fine, it slides
//   SQUEEZED  text pressed into a column too narrow for it (it ends up written vertically)
// Decorations that are wider than the screen on purpose or only for a moment (the cut-in band, the
// celebration banner while it slams in, loading bars) are left out.
// Then the same checks on two open foldables (720 × 620 and 890 × 626, touch): they get the computer layout
// (mobile.js), so a part of the screens is opened there too, with a BOSS and a prohibition's warning, and also:
//   LAYOUT    the phone layout came up where the computer layout belongs
//   ARENA     the arena is too small, sticks out of the screen, starts below it, or leaves its frame
//   MODAL     a dialog, a menu, the BOSS or the warning sticks out of the screen (up or down only counts when
//             nothing around it scrolls), a BOSS button is outside its card, or the BOSS shows less than 72 px of
//             what it asks while that part has to scroll
// On every size, also:
//   PAGE ERROR  the page threw while the screen was open and nobody caught it, or wrote a JS error (ReferenceError,
//               TypeError, a module that failed to load or lacks an export…) with console.error or into the browser's
//               log, or a .js / .mjs file failed to load (404). A function moved to another file without its import
//               fails like this only when it runs (Issue #8).
//               Other console.error lines (the app's own) are listed under the size and do not fail.
// The arena seen is canvas.arena-screen (screen.js, WebGL); #arena is its 2D source and is transparent on purpose.
// SIDEWAYS there allows the two strips the computer layout scrolls on purpose: the session tabs and the RAID board.
// It runs its own server with the fake AIs and a throwaway data folder (a git folder with a long name, a
// finished turn, a character), so nothing real is touched and no model is called. The browser uses one of the
// profile folders that are kept and used again (<data folder>/browser-profiles, lib/cdp.mjs).
// Without Chrome / Edge / Chromium installed it says so and passes (set CHROME_PATH to point at one).
//   SWEEP_ONLY=guild,options npm run sweep     only the screens whose name contains one of these words
//   SWEEP_CSS="..." npm run sweep             add CSS first (to check that the sweep catches a broken layout)
//   SWEEP_LANG=en npm run sweep               the screen language (ja / en / both / ja,en / default; unset runs
//                                             both ja and en in one server + browser). English words do not break
//                                             anywhere, so they are the first to be pressed into a column
//   SWEEP_CONCURRENCY=6 npm run sweep         number of parallel browser tabs (default 6; 1 for serial)
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { fakeAcpAgents } from './lib/testserver.mjs';
import { passFor, passHeaders, changes } from './lib/page-pass.mjs';
import { encodePNG, blank } from '../server/characters/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function pickFreePort(from = 4300, span = 300) {
  const start = from + Math.floor(Math.random() * span);
  for (let i = 0; i < span; i++) {
    const p = from + ((start - from + i) % span);
    const ok = await new Promise((resolve) => {
      const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
      s.listen(p, '127.0.0.1');
    });
    if (ok) return p;
  }
  throw new Error(`no free port in ${from}..${from + span - 1}`);
}
const PORT = await pickFreePort(4300, 300);
const BASE = `http://127.0.0.1:${PORT}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const FOLD_UA = 'Mozilla/5.0 (Linux; Android 14; SM-F946B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
// open foldables, inner screen in CSS pixels (the computer layout: mobile.js)
const FOLDS = [
  { width: 720, height: 620 },
  { width: 890, height: 626 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function parseLangs(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'both') return ['ja', 'en'];
  if (s === 'default') return [null];
  const list = s.split(',').map((x) => x.trim()).filter((x) => x === 'en' || x === 'ja');
  return list.length ? [...new Set(list)] : [null];
}
const LANGS = parseLangs(process.env.SWEEP_LANG);
const CONCURRENCY = Math.max(1, Math.min(12, Number(process.env.SWEEP_CONCURRENCY) || 6));

const browser = await launchBrowser();
if (!browser) {
  console.log('skip sweep: no Chrome / Edge / Chromium found (set CHROME_PATH)');
  process.exit(0);
}
console.log(`browser: ${browser.kind} · pid ${browser.pid} · screen language: ${LANGS.map((l) => l || 'default').join(', ')} · tabs: ${CONCURRENCY}`);

// ── a throwaway world ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-sweep-'));
const dataDir = path.join(tmp, 'data');
const ws = path.join(tmp, 'a-project-folder-with-a-rather-long-name-for-phones');
fs.mkdirSync(ws, { recursive: true });
fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
const todoText = 'Check the release notes for the next version';
const todoItems = [
  { id: 't00d001', kind: 'later', text: todoText },
  { id: 't00d002', kind: 'later', text: 'Write the installation guide', working: true },
];
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, 'gm-todo.json'), JSON.stringify({ items: todoItems }));
const git = (...a) => execFileSync('git', a, { cwd: ws, stdio: 'ignore' });
try {
  git('init', '-q', '-b', 'feature/a-branch-name-that-is-long');
  git('add', '.');
  git('-c', 'user.name=sweep', '-c', 'user.email=sweep@example.invalid', 'commit', '-qm', 'init');
} catch {
  // no git: the folder still works, just without a branch line
}
const F = path.join(ROOT, 'scripts', 'fixtures');
const env = { ...process.env, PORT: String(PORT), CRUNCH_PROVIDER: 'mock', CRUNCH_WORKSPACE: ws, CRUNCH_DATA_DIR: dataDir, CRUNCH_TEST_TEMP_ROOT: path.join(tmp, 'temp'), CRUNCH_MOCK_SPEED: '4', CRUNCH_AUTO_APPROVE: '', CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'), CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'), CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'), CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'), ...fakeAcpAgents(F),GEMINI_API_KEY: 'fake-gemini-key', FAKE_ACP_SIGNIN: '1' };
const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env, stdio: 'ignore' });
// the browser closes the normal way (Browser.close, lib/cdp.mjs) at the end, on a failure and on Ctrl+C
let finishing = null;
const finish = (code) =>
  (finishing ||= (async () => {
    await browser.close();
    server.kill();
    await sleep(1000);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    process.exit(code);
  })());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => finish(130));

// a change carries the page pass, as from the page (lib/page-pass.mjs)
const api = async (method, p, body) => {
  const pass = changes(method) ? await passFor(PORT) : null;
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass) } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
};

try {
  for (let i = 0; i < 80; i++) {
    try {
      if (await api('GET', '/api/sessions')) break;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  // an installed equipment with a long description, a long command and a value it needs (GUILD → EQUIPMENTS,
  // the 🎒 menu); CHECK reads its tools so the tool chips are there too
  const fakeMcp = path.join(ROOT, 'scripts', 'fixtures', 'fake-mcp.mjs');
  await api('POST', '/api/equipments', { text: JSON.stringify({ mcpServers: { 'A Very Long Equipment Name For Layout Checks': { command: 'node', args: [fakeMcp, '--some-really-long-option-name=with-a-long-value-that-should-wrap'], env: { SOME_VERY_LONG_ENVIRONMENT_VARIABLE_NAME_TOKEN: 'x', FAKE_MCP_LONG: '1' } } } }) });
  await api('POST', '/api/equipments/a-very-long-equipment-name-for-l/check', {});
  // a session with one finished turn (the mock asks to run a command: say no)
  const chat = await api('POST', '/api/sessions', { });
  await api('PATCH', `/api/sessions/${chat.id}`, { equipments: ['a-very-long-equipment-name-for-l'] });
  await api('POST', `/api/sessions/${chat.id}/turn`, { content: 'このリポジトリの構成を調べて', display: { text: 'このリポジトリの構成を調べて' } });
  for (let i = 0; i < 160; i++) {
    const d = await api('GET', `/api/sessions/${chat.id}`);
    const p = d && d.session && d.session.pending;
    // the equipment's tool ("<equipment>/<tool>") is allowed, so its row gets a long status (the mock runs
    // nothing); everything else is refused
    if (p && p.id && p.kind !== 'party') await api('POST', '/api/approval', { id: p.id, decision: String(p.tool || '').includes('/') ? 'allow' : 'deny' });
    if (d && !d.run && d.turns.length) break;
    await sleep(250);
  }
  await api('POST', '/api/sessions', {}); // and an empty one
  // SHIP IT (the idle arena's slot game, ?casino=slot) with a run in progress: some Cr (an old browser save), START,
  // the kickoff patch, two spins (the board and its patterns show)
  await api('POST', '/api/progress/import', { device: 'sweepcasino01', save: { dopa: 100000, lifetime: 100000, paid: ['sweep-casino'] } });
  let slot = (await api('POST', '/api/casino', { game: 'slot', action: 'start', bet: 1000 })).casino.slot;
  slot = (await api('POST', '/api/casino', { game: 'slot', action: 'pick', id: slot.offers[0].id, step: slot.step })).casino.slot;
  for (let i = 0; i < 2; i++) slot = (await api('POST', '/api/casino', { game: 'slot', action: 'spin', step: slot.step })).casino.slot;
  // a character with a drafted settings sheet (fake Codex)
  const made = await api('POST', '/api/characters', { name: 'スイープ', romaji: 'Sweep Test' });
  const ref = blank(64, 64);
  for (let i = 0; i < ref.data.length; i += 4) ref.data.set([200, 120, 90, 255], i);
  await api('POST', `/api/characters/${made.character.id}/refs`, { name: 'front.png', dataUrl: `data:image/png;base64,${encodePNG(ref).toString('base64')}` });
  await api('POST', `/api/characters/${made.character.id}/run`, { action: 'draft' });
  for (let i = 0; i < 80; i++) {
    const d = await api('GET', `/api/sessions/${made.session.id}`);
    if (d && !d.run) break;
    await sleep(250);
  }

  // a page in the chosen language (and its own BrowserContext when running multiple languages in parallel):
  // the app reads its language from this key (web/js/i18n.js) before it draws
  const pageAt = async (opts, { lang = null, contextId = undefined } = {}) => {
    const p = await browser.page({ ...opts, logs: true, contextId });
    if (lang) await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('adhd-herness:lang', ${JSON.stringify(lang)}); } catch {}` });
    return p;
  };
  // the screen check, run in the page: cheap tests first, styles only for candidates
  const probe = `(async () => {
    // main.js clears this translation after screen shake. Still measure a stuck transform.
    const app = document.getElementById('app');
    const deadline = performance.now() + 1500;
    while (app?.style.transform.startsWith('translate(') && performance.now() < deadline) await new Promise((r) => setTimeout(r, 40));
    const W = innerWidth, H = innerHeight;
    const name = (n) => { const c = typeof n.className === 'string' ? n.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''; return n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (c ? '.' + c : ''); };
    const where = (n) => { const out = []; for (let p = n; p && p !== document.body && out.length < 3; p = p.parentElement) out.unshift(name(p)); return out.join(' > '); };
    const pager = document.getElementById('m-pager');
    const pr = pager ? pager.getBoundingClientRect() : null;
    const res = { out: [], sideways: [], clipped: [], squeezed: [], wide: document.documentElement.scrollWidth > W + 1 ? document.documentElement.scrollWidth : 0 };
    for (const n of document.body.getElementsByTagName('*')) {
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > H || n.closest('canvas,svg,pre,.lightbox,#cutin,#banner,.gd-loading,[aria-hidden="true"]')) continue;
      // another page of the pager (web/js/mobile.js places them right next to the screen, edge to edge)
      if (pager && pager.contains(n) && (r.right <= pr.left + 1 || r.left >= pr.right - 1)) continue;
      if (r.right > W + 1 || r.left < -1) {
        const p = n.parentElement && n.parentElement.getBoundingClientRect();
        let inside = false;
        for (let a = n.parentElement; a && a !== document.body; a = a.parentElement) if (a.scrollWidth > a.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(a).overflowX)) { inside = true; break; }
        let unseen = false; // fully transparent or hidden: not something anyone sees right now
        for (let a = n; a && a !== document.body; a = a.parentElement) { const st = getComputedStyle(a); if (st.opacity === '0' || st.visibility === 'hidden') { unseen = true; break; } }
        // a page of the pager that peeks in next to the MENU is cut by the pager (overflow: clip), as meant; so is the
        // inner box of a label that slides to show its end (web/js/marquee.js: its label cuts it)
        const peek = n.classList.contains('m-pane') || n.classList.contains('marq-in');
        if (!inside && !unseen && !peek && !(p && (p.right > W + 1 || p.left < -1))) res.out.push(where(n) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
      }
      if (n.scrollWidth > n.clientWidth + 2 && n !== pager && !/^(PRE|TEXTAREA|INPUT|SELECT)$/.test(n.tagName)) {
        const s = getComputedStyle(n);
        // casino.css clips the entire 1px live region for screen readers. A visible status still needs checking.
        const liveOnly = r.width === 1 && r.height === 1 && n.matches('.cz-status[role="status"]') && s.position === 'absolute' && s.clipPath === 'inset(50%)';
        if (/(auto|scroll)/.test(s.overflowX)) { if (!(window.__sweepSideways && n.matches(window.__sweepSideways))) res.sideways.push(where(n) + ' ' + n.scrollWidth + '/' + n.clientWidth); }
        else if (!liveOnly && /(hidden|clip)/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && !n.classList.contains('marq')) {
          // name the widest thing inside, so the report says what to fix
          const box = n.getBoundingClientRect();
          let worst = null;
          for (const c of n.querySelectorAll('*')) {
            const b = c.getBoundingClientRect();
            if (b.width && b.right > box.right + 1 && (!worst || b.right > worst.r)) worst = { r: b.right, w: where(c) };
          }
          res.clipped.push(where(n) + ' ' + n.scrollWidth + '/' + n.clientWidth + (worst ? ' ← ' + worst.w : ''));
        }
      }
      if (r.width < 56) {
        let own = '';
        for (const c of n.childNodes) if (c.nodeType === 3) own += c.textContent.trim();
        if (own.length > 3 && r.height > parseFloat(getComputedStyle(n).fontSize) * 3.2) res.squeezed.push(where(n) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' «' + own.slice(0, 14) + '»');
      }
    }
    return res;
  })()`;
  // the computer layout on a foldable: the arena, and every dialog / menu / BOSS / warning on screen
  const foldProbe = `(() => {
    const W = innerWidth, H = innerHeight;
    const name = (n) => { const c = typeof n.className === 'string' ? n.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''; return n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (c ? '.' + c : ''); };
    const shown = (n) => { if (!n) return false; const r = n.getBoundingClientRect(); if (!r.width || !r.height) return false; for (let a = n; a && a !== document.body; a = a.parentElement) { const st = getComputedStyle(a); if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false; } return true; };
    const scrolls = (n) => { for (let a = n.parentElement; a && a !== document.documentElement; a = a.parentElement) { const st = getComputedStyle(a); if (/(auto|scroll)/.test(st.overflowY) && a.scrollHeight > a.clientHeight + 1) return true; } return false; };
    const span = (r) => Math.round(r.left) + '..' + Math.round(r.right) + ' × ' + Math.round(r.top) + '..' + Math.round(r.bottom);
    const res = { layout: document.documentElement.classList.contains('is-mobile') ? 'the phone layout is on' : '', arena: [], modal: [], size: '' };
    // the arena that is seen: with WebGL, screen.js draws it on canvas.arena-screen and keeps #arena (the 2D source,
    // class screen-src) at opacity 0 on purpose; without WebGL, #arena itself
    const cv = document.querySelector('.arena-wrap > canvas.arena-screen') || document.getElementById('arena');
    if (!shown(cv)) res.arena.push('not on screen');
    else {
      const r = cv.getBoundingClientRect(), f = cv.parentElement.getBoundingClientRect();
      res.size = Math.round(r.width) + 'x' + Math.round(r.height);
      if (r.width < 200 || r.height < 100) res.arena.push('only ' + res.size);
      if (r.left < -1 || r.right > W + 1) res.arena.push('sticks out sideways ' + span(r));
      if (r.top > H - 60) res.arena.push('starts below the screen ' + span(r));
      if (r.left < f.left - 1 || r.right > f.right + 1 || r.top < f.top - 1 || r.bottom > f.bottom + 1) res.arena.push('leaves its frame ' + span(r) + ' / ' + span(f));
    }
    const boxes = [...document.querySelectorAll('.modal:not([hidden]) > *:first-child, .model-menu:not([hidden]), #worker-log:not([hidden]), #encounter:not([hidden]), .hz-card')].filter(shown);
    for (const b of boxes) {
      const r = b.getBoundingClientRect();
      if (r.left < -1 || r.right > W + 1) res.modal.push(name(b) + ' sideways ' + span(r));
      if ((r.top < -1 || r.bottom > H + 1) && !scrolls(b)) res.modal.push(name(b) + ' up/down ' + span(r));
    }
    const enc = document.getElementById('encounter');
    if (shown(enc)) {
      const e = enc.getBoundingClientRect();
      // what the BOSS asks (name, target, command, the ALWAYS scope) scrolls inside the card; a sliver of it is not
      // readable: when it has to scroll, at least 72 px of it shows
      const body = document.getElementById('enc-body');
      if (body && body.scrollHeight > body.clientHeight + 1 && body.clientHeight < 72) res.modal.push('the BOSS shows only ' + body.clientHeight + ' px of what it asks (' + body.scrollHeight + ' px)');
      for (const btn of enc.querySelectorAll('.enc-btn')) {
        if (!shown(btn)) continue;
        const r = btn.getBoundingClientRect();
        if (r.left < e.left - 1 || r.right > e.right + 1 || r.top < e.top - 1 || r.bottom > e.bottom + 1 || r.right > W + 1 || r.bottom > H + 1) res.modal.push('BOSS button ' + name(btn) + ' ' + span(r) + ' outside its card ' + span(e));
      }
    }
    return res;
  })()`;
  const READY = { 'LOG (a finished turn)': '#transcript > *', newsession: '#newsession:not([hidden]) .ns-ws-row', switcher: '#switcher:not([hidden]) .sw-row', studio: '#studio .st-block', party: '.ps-card .hero', folderbrowser: '.fb-list > *', workerlog: '#worker-log:not([hidden])', shop: '#shop:not([hidden])', records: '#records:not([hidden])', 'records=dex': '#records:not([hidden]) #rec-dex > *', grimoire: '#grimoire:not([hidden])', modelmenu: '#model-menu:not([hidden])', permmenu: '#perm-menu:not([hidden])', equipmenu: '#equip-menu:not([hidden])', orchmenu: '#orch-menu:not([hidden])', 'SHIP IT': '.cz-panel[data-game="slot"]:not([hidden]) .sl-board .sl-cell[data-sym]' };
  const ready = (label) => READY[label] || (label.startsWith('GUILD') ? '#guild:not([hidden]) .gd-body > :not(.gd-loading)' : label.startsWith('OPTIONS') ? '.opt-body > *' : label.startsWith('BOSS') ? '#encounter:not([hidden]) .enc-actions' : label.startsWith('warning') ? '.hz-card' : null);
  const screens = [
    ['LOG (a finished turn)', `#${chat.id}`],
    ['LOG (new session)', ''],
    ['studio', `#${made.session.id}`],
    ...['heroes', 'characters', 'equipments', 'skills', 'profiles', 'policy', 'types', 'workflows', 'settings', 'kernel'].map((t) => [`GUILD ${t}`, `?guild=${t}`]),
    ...['language', 'sound', 'visual', 'alerts', 'models', 'instructions', 'folders', 'safety', 'input', 'keys', 'data', 'credits'].map((s) => [`OPTIONS ${s}`, `?options=${s}`]),
    ...['newsession', 'switcher', 'modelmenu', 'folderbrowser', 'permmenu', 'equipmenu', 'orchmenu', 'party=demo', 'workerlog=demo', 'shop', 'records', 'records=dex', 'grimoire'].map((q) => [q.replace('=demo', ''), `?${q}`]),
    ['SHIP IT', '?casino=slot'], // the slot run made above (a phone: on the STATUS page, where the arena is)
  ];
  // on the foldables: one of each kind of screen, and the BOSS (many heads, high risk) and a long warning over the arena
  const FOLD_LABELS = new Set(['LOG (a finished turn)', 'LOG (new session)', 'studio', 'GUILD heroes', 'GUILD equipments', 'GUILD workflows', 'GUILD settings', 'OPTIONS alerts', 'OPTIONS models', 'OPTIONS safety', 'OPTIONS data', 'newsession', 'switcher', 'modelmenu', 'folderbrowser', 'permmenu', 'equipmenu', 'orchmenu', 'party', 'workerlog', 'shop', 'records', 'grimoire', 'SHIP IT']);
  const foldScreens = [...screens.filter(([label]) => FOLD_LABELS.has(label)), ['BOSS (many heads)', `?boss=many#${chat.id}`], ['BOSS (high risk)', `?boss=high#${chat.id}`], ['warning (long)', `?hazard=long#${chat.id}`]];
  let bad = 0;
  let n = 0;
  let checked = 0;
  let errorScreens = 0;
  const only = String(process.env.SWEEP_ONLY || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const matchOnly = (label) => !only.length || only.some((w) => label.toLowerCase().includes(w));
  // PAGE ERROR (the header): what the page threw, and the console / browser error lines that are JS errors
  // (a module file that answers 404 shows only as the browser's network line "Failed to load resource … (…/x.js)":
  // a moved file with a wrong name or a file left out of the commit)
  const JS_ERROR = /\b(ReferenceError|TypeError|SyntaxError|RangeError|EvalError|URIError)\b|is not defined|is not a function|Cannot read propert|does not provide an export|Failed to load module script|Failed to fetch dynamically imported module|Importing a module script failed|^log network: Failed to load resource\b.*\([^)]*\.m?js(\?[^)]*)?\)$/i;
  const markOf = (page) => ({ e: page.errors.length, c: page.consoleErrors.length });
  const pageErrors = (page, mark, where, out) => {
    const found = [...page.errors.slice(mark.e), ...page.consoleErrors.slice(mark.c).filter((s) => JS_ERROR.test(s))];
    if (!found.length) return;
    bad++;
    errorScreens++;
    out.push(`✗    ${where}: PAGE ERROR${found.length > 1 ? ` ×${found.length}` : ''}\n       ${found.slice(0, 4).join('\n       ')}`);
  };
  const waitUntil = async (fn, { timeout = 6000, step = 40 } = {}) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (await fn().catch(() => false)) return true;
      if (Date.now() >= deadline) return false;
      await sleep(step);
    }
  };
  const waitFrames = (page) =>
    page.eval('(async () => { try { await document.fonts.ready; } catch {} await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()').catch(() => {});
  const activeNet = (page) => page.pending().filter((u) => !/\/api\/events(\?|$)|\/stream(\?|$)/.test(u));
  // one size (or shard of a size): phone (the pages MENU / LOG / STATUS) or a foldable (the computer layout and foldProbe)
  async function sweepAt(page, list, { phone, size, out }) {
    const start = markOf(page);
    for (const [label, q] of list) {
      if (!matchOnly(label)) continue;
      const mark = markOf(page);
      try {
        await sweepScreen(page, label, q, { phone, size, out });
      } finally {
        pageErrors(page, mark, `${size}${label}`, out);
      }
    }
    const other = page.consoleErrors.slice(start.c).filter((s) => !JS_ERROR.test(s));
    if (other.length) out.push(`  console errors that do not fail${size ? ` (${size.trim()})` : ''}: ${other.length} · ${other.slice(0, 3).join(' | ')}`);
  }
  async function sweepScreen(page, label, q, { phone, size, out }) {
    {
      checked++;
      await page.go(`${BASE}/?sweep=${n++}${q.startsWith('?') ? `&${q.slice(1)}` : q}`);
      // the page settles: the layout is on, async lists arrived, the screen opened
      await waitUntil(
        () => page.eval(`document.readyState === 'complete' && ${phone ? '' : '!'}document.documentElement.classList.contains('is-mobile') && !!document.getElementById('btn-send')`),
        { timeout: 6000, step: 35 },
      );
      const sel = ready(label);
      const opened = !sel || (await waitUntil(
        () => page.eval(`!!document.querySelector(${JSON.stringify(sel)}) && !document.querySelector('.gd-loading, .ns-loading')`),
        { timeout: 15000, step: 40 },
      ));
      if (!opened) {
        // a screen that never opened was not checked: that is a failure, not a pass
        bad++;
        const seen = await page.eval(`(() => { const g = document.getElementById('guild'); const slow = performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/')).map((e) => e.name.replace(location.origin, '') + ' ' + Math.round(e.duration) + 'ms').join(' | '); return (g ? 'guild ' + (g.hidden ? 'hidden' : 'open') : 'no guild') + ' · api: ' + slow; })()`).catch((e) => e.message);
        out.push(`✗    ${size}${label}: never opened (${sel}) · ${seen} · still waiting for: ${page.pending().map((u) => u.replace(BASE, '')).join(' | ')}`);
        return;
      }
      // condition-based settle: non-SSE fetches finished, fonts + 2 frames painted, plus a short margin for CSS/WebGL/BOSS
      await waitUntil(async () => activeNet(page).length === 0, { timeout: 3000, step: 35 });
      await waitFrames(page);
      const settleMs = !sel || label.startsWith('BOSS') || label.startsWith('warning') ? 250 : 150;
      await sleep(settleMs);
      if (process.env.SWEEP_CSS) {
        await page.eval(`(() => { const st = document.createElement('style'); st.textContent = ${JSON.stringify(process.env.SWEEP_CSS)}; document.head.appendChild(st); })()`);
        await waitFrames(page);
        await sleep(100);
      }
      if (label.startsWith('studio')) await page.eval(`document.querySelectorAll('#studio .st-block').forEach((d) => (d.open = true))`).catch(() => {});
      for (const pane of phone && label.startsWith('LOG (a finished') ? [1, 0, 2] : phone && label === 'SHIP IT' ? [2] : [null]) {
        if (pane != null) {
          // the page, at once (web/js/mobile.js moves the pages with transforms: the pager does not scroll)
          await page.eval(`document.getElementById('m-pager').goPage(${pane})`);
          await waitFrames(page);
          await sleep(100);
        }
        const where = `${size}${pane == null ? label : `${label} · ${['MENU', 'LOG', 'STATUS'][pane]}`}`;
        let r;
        let f = null;
        try {
          // the computer layout scrolls two strips sideways on purpose: the session tabs (.stabs, faded at the edge)
          // and the RAID board (.ps-board, its own scrollbar). A phone allows none
          await page.eval(`window.__sweepSideways = ${JSON.stringify(phone ? '' : '.stabs, .ps-board')}`);
          r = await page.eval(probe);
          if (!phone) f = await page.eval(foldProbe);
        } catch (err) {
          out.push(`?    ${where}: could not check (${err.message.slice(0, 80)})`);
          continue;
        }
        const problems = [
          ...(r.wide ? [`page is ${r.wide}px wide`] : []),
          ...(f && f.layout ? [`LAYOUT ${f.layout}`] : []),
          ...r.out.map((x) => `OUT ${x}`),
          ...r.sideways.map((x) => `SIDEWAYS ${x}`),
          ...r.clipped.map((x) => `CLIPPED ${x}`),
          ...r.squeezed.map((x) => `SQUEEZED ${x}`),
          ...(f ? f.arena.map((x) => `ARENA ${x}`) : []),
          ...(f ? f.modal.map((x) => `MODAL ${x}`) : []),
        ];
        if (problems.length) {
          bad++;
          out.push(`✗    ${where}\n       ${problems.slice(0, 8).join('\n       ')}`);
        } else out.push(`ok   ${where}${f && f.size ? ` · arena ${f.size}` : ''}`);
      }
    }
  }
  async function checkTodo(page) {
    const gm = await api('POST', '/api/gm/start', { workspace: ws, modelRef: 'mock/mock-agent' });
    assert.ok(gm?.session?.id, 'GameMaster started with the mock model');
    const waitFor = async (expression) => {
      for (let i = 0; i < 60; i++) {
        if (await page.eval(expression).catch(() => false)) return;
        await sleep(150);
      }
      assert.fail(`TODO check timed out: ${expression}`);
    };
    await page.go(`${BASE}/?boss=many#${gm.session.id}`);
    await waitFor("!!document.getElementById('m-pager')?.goPage && !!document.querySelector('.todo-memo.working')");
    await page.eval("document.getElementById('m-pager').goPage(2)");
    const controls = await page.eval(`[...document.querySelectorAll('.todo-memo.working')].map((row) =>
      [!!row.querySelector('.todo-tick'), !!row.querySelector('.todo-working'),
        !!row.querySelector('.todo-del, .todo-unwork, .todo-go')])`);
    assert.deepEqual(controls, [[true, true, false]], 'the working TODO keeps its tick and badge');
    const items = async () => (await api('GET', '/api/gm/todo')).todo;
    const startRemove = async () => {
      await waitFor("!!document.querySelector('#todo .todo-del')");
      await page.eval("document.querySelector('#todo .todo-del').click()");
      await waitFor("!!document.querySelector('.todo-remove-dialog[open]')");
      const preview = await page.eval("document.querySelector('.todo-remove-preview').textContent");
      assert.equal(preview, todoText, 'the confirmation names the selected TODO item');
    };
    await startRemove();
    assert.equal(await page.eval('document.activeElement.value'), 'cancel', 'Cancel has the initial focus');
    await page.eval("document.querySelector('.todo-remove-dialog button[value=cancel]').click()");
    await waitFor("!document.querySelector('.todo-remove-dialog')");
    assert.ok((await items()).some((x) => x.id === todoItems[0].id), 'Cancel keeps the TODO item');
    for (const [key, code] of [['Enter', 13], ['Escape', 27]]) {
      await startRemove();
      await waitFor("!!document.querySelector('#encounter:not([hidden]):not(.arming)')");
      assert.equal(await page.eval('document.activeElement.value'), 'cancel', 'the BOSS leaves the Cancel button focused');
      const stroke = { key, code: key, windowsVirtualKeyCode: code };
      await page.send('Input.dispatchKeyEvent', { ...stroke, type: 'keyDown', ...(key === 'Enter' ? { text: '\r' } : {}) });
      await page.send('Input.dispatchKeyEvent', { ...stroke, type: 'keyUp' });
      await waitFor(`!document.querySelector('.todo-remove-dialog') /* ${key} closes the confirmation */`);
      assert.equal(await page.eval("document.getElementById('encounter').hidden"), false, `${key} leaves the BOSS pending`);
      assert.ok((await items()).some((x) => x.id === todoItems[0].id), `${key} leaves the TODO item`);
    }
    await startRemove();
    await api('PATCH', `/api/gm/todo/${todoItems[0].id}`, { working: true });
    await page.eval("document.querySelector('.todo-remove-dialog button[value=remove]').click()");
    await waitFor("!document.querySelector('.todo-remove-dialog')");
    assert.ok((await items()).some((x) => x.id === todoItems[0].id && x.working), 'a TODO that started working during confirmation is kept');
    await api('PATCH', `/api/gm/todo/${todoItems[0].id}`, { working: false });
    await startRemove();
    await page.eval("document.querySelector('.todo-remove-dialog button[value=remove]').click()");
    await waitFor("!document.querySelector('.todo-remove-dialog') && document.querySelectorAll('#todo .todo-memo').length === 1");
    assert.deepEqual((await items()).map((x) => x.id), [todoItems[1].id], 'Remove only deletes the confirmed item');
    console.log('ok   GameMaster TODO · working controls, Cancel, keyboard, stale confirmation, Remove');
  }
  // Build read-only sweep tasks across all requested languages and viewport sizes.
  // Each worker gets its own BrowserContext so localStorage['adhd-herness:lang'] and Chrome's
  // 6-connection HTTP/1.1 pool (with persistent /api/events SSE) stay completely isolated per tab.
  const tasks = [];
  const phoneScreens = screens.filter(([label]) => matchOnly(label));
  const foldList = foldScreens.filter(([label]) => matchOnly(label));
  const half = Math.ceil(phoneScreens.length / 2);
  for (const lang of LANGS) {
    const tag = LANGS.length > 1 ? `[${lang || 'default'}] ` : '';
    const phoneShards = CONCURRENCY > 1 && phoneScreens.length > 12
      ? [phoneScreens.slice(0, half), phoneScreens.slice(half)]
      : [phoneScreens];
    for (const shard of phoneShards) {
      if (!shard.length) continue;
      tasks.push({ lang, opts: { width: 390, height: 844, mobile: true, userAgent: IPHONE }, list: shard, phone: true, size: tag, out: [] });
    }
    for (const fold of FOLDS) {
      if (!foldList.length) continue;
      tasks.push({ lang, opts: { ...fold, mobile: true, userAgent: FOLD_UA }, list: foldList, phone: false, size: `${tag}${fold.width}×${fold.height} `, out: [] });
    }
  }
  let nextTask = 0;
  const runWorker = async () => {
    while (nextTask < tasks.length) {
      const task = tasks[nextTask++];
      const ctx = await browser.createContext();
      const p = await pageAt(task.opts, { lang: task.lang, contextId: ctx.id });
      try {
        await sweepAt(p, task.list, { phone: task.phone, size: task.size, out: task.out });
      } finally {
        await p.go('about:blank').catch(() => {});
        p.close();
        await ctx.dispose();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, tasks.length)) }, runWorker));
  for (const task of tasks) {
    for (const line of task.out) console.log(line);
  }
  // GameMaster TODO mutates gm-todo.json, so run it sequentially once after the read-only sweeps finish.
  if (!only.length || only.some((w) => 'gamemaster todo'.includes(w))) {
    const firstLang = LANGS[0];
    const todoCtx = await browser.createContext();
    const todoPage = await pageAt({ width: 390, height: 844, mobile: true, userAgent: IPHONE }, { lang: firstLang, contextId: todoCtx.id });
    const todoOut = [];
    try {
      const mark = markOf(todoPage);
      await checkTodo(todoPage);
      pageErrors(todoPage, mark, 'GameMaster TODO', todoOut);
    } finally {
      for (const line of todoOut) console.log(line);
      await todoPage.go('about:blank').catch(() => {});
      todoPage.close();
      await todoCtx.dispose();
    }
  }
  const sizes = `a phone (390px) and open foldables (${FOLDS.map((f) => `${f.width}×${f.height}`).join(', ')})`;
  const langNote = LANGS.length > 1 ? ` (${LANGS.join(' + ')})` : '';
  console.log(bad ? `\n✗ sweep: ${bad} screen(s) that do not fit ${sizes}${langNote}${errorScreens ? ` (${errorScreens} of them with a PAGE ERROR)` : ''}` : `\n✓ sweep: ${checked} screens fit ${sizes}${langNote}, with no page error`);
  finish(bad ? 1 : 0);
} catch (err) {
  console.error(err);
  finish(1);
}
