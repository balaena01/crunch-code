// The pictures in README.md and docs/guide/: starts a throwaway Crunch Code test server (the fake AIs from
// scripts/fixtures; its data folder, project and home folder in the system temp folder), opens each screen in a
// headless Chrome / Edge and writes the PNG files to docs/images/. No real model is called. Not run on CI.
//
//   node scripts/readme-shots.mjs                every picture
//   node scripts/readme-shots.mjs hero phone     only these (the names: --help)
//   node scripts/readme-shots.mjs --out <dir>    write to another folder (to compare before replacing)
//   --port <n>                                   the test server's port (default 3948; 3939 is refused)
//
// Before a picture is written, the text on its area is searched for the temp folder and the home folder (paths with
// the user name in them). If one is there, the picture is not written and the script fails. The parts of the screen
// that show such paths (an empty session's LOG, GUILD → SKILLS' last line) are left out by each picture's clip.
//
// Every picture starts from the same state: the sessions of the one before are stopped and removed.
// The server and the browser are stopped by the process ids remembered when they were started (lib/testserver.mjs,
// also on a failure, Ctrl+C and the time limit), and the temp folder is removed.
// Exit codes: 0 written, 1 a failure, 2 bad options, 3 the port is refused or in use, 4 no browser.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers, startServer, DAILY_PORT, fakeAcpAgents } from './lib/testserver.mjs';
import { passFor, passHeaders, changes } from './lib/page-pass.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LANG_KEY = 'adhd-herness:lang'; // web/js/i18n.js PREF_KEY
const LIMIT = Number(process.env.README_SHOTS_LIMIT || 10 * 60 * 1000);
const BIG = 400 * 1024; // a picture above this is reported (README pictures stay around 400 KB or less)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(...a);

// in the page: type a prompt and press SEND (the ?replay recording then plays as the turn)
const SEND = `(() => { const i = document.getElementById('input'); i.value = 'テストを流して、結果をまとめて'; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btn-send').click(); return true; })()`;
// in the page (a phone): show the LOG page (a page with a BOSS opens on the ARENA page)
const PHONE_LOG = `new Promise((r) => setTimeout(r, 1500)).then(() => { const p = document.getElementById('m-pager'); const m = document.getElementById('m-main'); if (!p || !m || !p.goPage) return false; p.goPage(1); const t = document.getElementById('transcript'); if (t) t.scrollTop = 0; return true; })`;
// in the page: OPTIONS → MODELS scrolled so the four harness cards are at the top
// in the page: GameMaster's LOG from its top (the task first), once its cards are drawn
const GM_TOP = `new Promise((r) => setTimeout(r, 2500)).then(() => { const t = document.getElementById('transcript'); if (t) t.scrollTop = 0; return !!document.querySelector('#transcript .gmc'); })`;
const HARNESS_TOP = `new Promise((r) => setTimeout(r, 2000)).then(() => { const el = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && /^連携ハーネス/.test(e.textContent.trim())); if (el) el.scrollIntoView({ block: 'start' }); return !!el; })`;

// name → { file, size [w, h], phone (390 × 844, DPR 2, touch), dpr, cr (the Cr shown), setup, query, clicks, js,
//          wait (ms), lang (the screen's language: 'ja', the default, or 'en'), demoDir (the test project's path in
//          the page's text is written as DEMO_DIR: the real one is in the temp folder, with the user name),
//          clip: none (the whole page) | { sel: css or [css…] (their union), pad, maxH, cut: css (end at its bottom) }
//                | [x, y, w, h] }
// The ARENA pictures use ?battle= / ?boss= / ?hazard= / ?replay (docs/development.md): made-up states on the page only.
// cr: the server's Cr is raised to this through the channel a page sends its taps' Cr on (/api/progress/ops)
export const SHOTS = {
  hero: { file: 'arena-boss.png', size: [1440, 960], cr: 2578, setup: 'work', query: 'battle=6', wait: 5000, about: 'the top of README: LOG with the AI work, the BOSS in the ARENA, a high colour stage' },
  phone: { file: 'phone-log.png', phone: true, cr: 2578, setup: 'work', query: 'battle=6', js: PHONE_LOG, wait: 3500, about: 'a phone: the LOG page with Cr in its bar' },
  battle: { file: 'feature-battle.png', size: [1280, 800], setup: 'done', query: 'battle=216', wait: 9000, clip: { sel: ['main.grid', 'footer.composer'], pad: 14 }, about: 'the shared battle (×216, rainbow)' },
  arena: { file: 'feature-arena.png', size: [1280, 800], query: 'replay', js: SEND, wait: 5000, clip: { sel: 'aside.side' }, about: 'ARENA: a tool card (SKILL CAST) from the recorded turn' },
  boss: { file: 'feature-boss.png', size: [1280, 800], dpr: 2, query: 'boss=chain', wait: 3000, clip: { sel: '.arena-panel' }, about: 'the SHELL DRAGON with what ALWAYS allows' },
  rules: { file: 'feature-rules.png', size: [1280, 800], query: 'hazard=cmd', wait: 3000, clip: { sel: '.hz-card' }, about: "a prohibition's warning" },
  party: { file: 'feature-party.png', size: [1280, 800], query: 'party=demo', wait: 3000, clip: { sel: '#party .ps-card', maxH: 560 }, about: 'PARTY SELECT, its top part' },
  'party-select': { file: 'party-select.png', size: [1440, 960], query: 'party=demo', wait: 3000, about: 'PARTY SELECT, the whole page (docs/guide/party.md)' },
  harness: { file: 'feature-harness.png', size: [1280, 800], query: 'options=models', js: HARNESS_TOP, wait: 1500, clip: { sel: '#options > *', maxH: 600 }, about: 'OPTIONS → MODELS: the first four harness cards (Claude Code, Codex, Grok Build, Antigravity)' },
  queue: { file: 'feature-queue.png', size: [1280, 800], setup: 'queue', wait: 3000, about: 'prompts sent while the AI works (two queued, one told now)' },
  skills: { file: 'feature-skills.png', size: [1280, 800], query: 'guild=skills', wait: 3000, clip: { sel: '#guild > *', maxH: 386 }, about: "GUILD → SKILLS: this repository's skills" },
  equipment: { file: 'feature-equipment.png', size: [1280, 800], setup: 'equip', query: 'guild=equipments', wait: 3000, clip: { sel: '#guild > *', maxH: 425 }, about: 'GUILD → EQUIPMENTS: the GitHub equipment' },
  shop: { file: 'feature-shop.png', size: [1280, 800], query: 'econ=max', clicks: ['#btn-shop'], wait: 2500, clip: { sel: '#shop .modal-card' }, about: 'the Cr SHOP' },
  // last: GameMaster cannot be removed, so every picture after it would have its tab
  gamemaster: { file: 'feature-gamemaster.png', size: [1280, 1600], lang: 'en', setup: 'gm', js: GM_TOP, demoDir: true, wait: 5000, clip: { sel: 'section.log-panel', cut: '#transcript .gmc', pad: 12 }, about: "GameMaster's chat: the task, its tool lines and a child's BOSS card with its reading" },
};

function help() {
  const w = Math.max(...Object.keys(SHOTS).map((k) => k.length));
  return [
    'node scripts/readme-shots.mjs [names…] [--out <dir>] [--port <n>]',
    '',
    'Writes the pictures of README.md and docs/guide/ to docs/images/ (or --out), from a throwaway test server',
    '(the fake AIs, a temp data folder). Without names: every picture. Names:',
    ...Object.entries(SHOTS).map(([k, s]) => `  ${k.padEnd(w)}  ${s.file.padEnd(22)} ${s.about}`),
    '',
    '  --out <dir>   where the PNG files go (default docs/images)',
    '  --port <n>    the test server\'s port (default 3948; 3939, the server in daily use, is refused)',
    '  --help        this text',
  ].join('\n');
}

export function parseArgs(argv) {
  const o = { names: [], out: path.join(ROOT, 'docs', 'images'), port: 3948, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--out') o.out = path.resolve(value());
    else if (a === '--port') o.port = Number(value());
    else if (/^--/.test(a)) throw new Error(`unknown option: ${a}`);
    else if (!SHOTS[a]) throw new Error(`no picture named "${a}" (see --help)`);
    else o.names.push(a);
  }
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  // in the table's order (gamemaster last), whatever order they were given in
  o.names = Object.keys(SHOTS).filter((k) => !o.names.length || o.names.includes(k));
  return o;
}

// ── the server's sessions ──
function api(port) {
  let opN = 0;
  const body = (text, info = { power: 43, mult: 1.66, lines: 2 }) => ({ content: text, display: { text, info } });
  const list = async () => (await request(port, 'GET', '/api/sessions')).sessions || [];
  const meta = async (id) => (await request(port, 'GET', `/api/sessions/${id}`)).session;
  const until = async (id, test, what, ms = 40000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) if (test(await meta(id))) return;
    throw new Error(`the session did not become ${what} within ${ms / 1000} s`);
  };
  return {
    body,
    // stop every turn, then remove every session: each picture starts from the same state
    async fresh() {
      for (const s of await list()) if (s.running) await request(port, 'POST', `/api/sessions/${s.id}/abort`, {});
      for (let i = 0; i < 50 && (await list()).some((s) => s.running); i++) await sleep(200);
      for (const s of await list()) await request(port, 'DELETE', `/api/sessions/${s.id}`);
    },
    // raise the Cr to `cr` (a made-up device of this script; each op needs a higher number than the one before)
    async cr(cr) {
      const p = (await request(port, 'GET', '/api/progress')).progress || {};
      const add = cr - (Number(p.dopa) || 0);
      if (add > 0) await request(port, 'POST', '/api/progress/ops', { device: 'readmeshots01', ops: [{ n: ++opN, kind: 'earn', amount: add }] });
    },
    async session(ws, prompt, info) {
      const s = await request(port, 'POST', '/api/sessions', { workspace: ws });
      if (!s || !s.id) throw new Error(`could not make a session: ${JSON.stringify(s).slice(0, 200)}`);
      if (prompt) await request(port, 'POST', `/api/sessions/${s.id}/turn`, body(prompt, info));
      return s.id;
    },
    until,
    meta,
  };
}

// one JSON request as a page in `lang` sends it (X-Crunch-Lang: the server writes its lines in that language; a change
// carries the page pass, lib/page-pass.mjs)
const requestIn = async (port, lang, method, p, body) => {
  const pass = changes(method) ? await passFor(port) : null;
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = { 'X-Crunch-Lang': lang, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass) };
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(b);
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(5000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
};

// GameMaster's words in its picture (server/gm/mock.js reads them from the marks: title, task, say, note, then)
const GM_ASK = 'Fix the login bug, and add a test for it';
const GM_MARKS = [
  '[gm-boss]',
  'title="login-fix"',
  'task="Fix the login bug and add a test for it"',
  'say="I made a session for it and sent the task. I will read its report when it ends."',
  'note="Runs only the tests, in its own folder|Writes nothing outside the folder"',
  'then="It waits for you: it wants to run npm test in its own folder. My reading is on the card."',
].join(' ');

// setups: build a state, return the session to open (its id) or ''
const SETUPS = {
  // GameMaster (the mock) makes a session and sends it a task; the session stops at the SHELL DRAGON (npm test), the
  // notice wakes GameMaster, and it writes its reading on the card. Ends when that card has the reading and no turn runs.
  async gm({ a, port }) {
    const en = (method, p, body) => requestIn(port, 'en', method, p, body);
    const st = await en('POST', '/api/gm/start', { modelRef: 'mock/mock-agent' });
    const id = st && st.session && st.session.id;
    if (!id) throw new Error(`could not start GameMaster: ${JSON.stringify(st).slice(0, 200)}`);
    await en('POST', `/api/sessions/${id}/turn`, { content: `${GM_ASK} ${GM_MARKS}`, display: { text: GM_ASK } });
    for (const end = Date.now() + 60000; Date.now() < end; await sleep(400)) {
      const kid = ((await request(port, 'GET', '/api/sessions')).sessions || []).find((s) => s.gmBy && s.title === 'login-fix');
      const noted = kid && ((await a.meta(kid.id)).pendings || []).some((p) => p.gmNote);
      if (noted && !(await a.meta(id)).running) return id;
    }
    throw new Error('GameMaster did not write its reading on the card within 60 s');
  },
  // a turn that stops at the SHELL DRAGON (the mock's run_command npm test), after list_dir, read_file and a workflow
  async work({ a, ws }) {
    const id = await a.session(ws, 'ログイン画面のバグを直して、テストも足して\nエラーの文言はやさしい日本語でお願い');
    await a.until(id, (m) => m.state === 'blocked', 'blocked (a BOSS)');
    return id;
  },
  async queue({ a, ws, port }) {
    const id = await a.session(ws, 'ログイン画面のバグを直して、テストも足して');
    await a.until(id, (m) => m.state === 'blocked', 'blocked (a BOSS)');
    await request(port, 'POST', `/api/sessions/${id}/queue`, a.body('終わったら npm test を流して、落ちたテストを直して'));
    await request(port, 'POST', `/api/sessions/${id}/queue`, a.body('README の使い方の節も直して'));
    await request(port, 'POST', `/api/sessions/${id}/steer`, a.body('エラーの文は短い日本語にして'));
    return id;
  },
  // a finished turn (every BOSS allowed)
  async done({ a, ws, port }) {
    const id = await a.session(ws, 'テストを流して、結果をまとめて');
    for (const end = Date.now() + 60000; Date.now() < end; await sleep(400)) {
      const m = await a.meta(id);
      if (!m.running) return id;
      if (m.pending && m.pending.id) await request(port, 'POST', '/api/approval', { id: m.pending.id, decision: 'allow' });
    }
    throw new Error('the turn did not end within 60 s');
  },
  async equip({ port }) {
    const have = (await request(port, 'GET', '/api/equipments')).equipments || [];
    if (!have.some((e) => e.id === 'github')) {
      const text = fs.readFileSync(path.join(ROOT, 'docs', 'equipments', 'github.crunch-equipment.json'), 'utf8');
      await request(port, 'POST', '/api/equipments', { text });
    }
    return '';
  },
};

// the made-up folder a picture shows instead of the test project's real path (demoDir)
const DEMO_DIR = '~/projects/crunch-demo';
// in the page: every text that holds one of the paths gets DEMO_DIR instead (the paths: the test project, both slash
// styles; any case) → how many texts changed
const demoDirJs = (paths) => `(() => {
  const paths = ${JSON.stringify(paths)}.map((p) => p.toLowerCase());
  let n = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    let v = t.nodeValue;
    for (const p of paths) for (let i = v.toLowerCase().indexOf(p); i >= 0; i = v.toLowerCase().indexOf(p, i + ${JSON.stringify(DEMO_DIR)}.length)) v = v.slice(0, i) + ${JSON.stringify(DEMO_DIR)} + v.slice(i + p.length);
    if (v !== t.nodeValue) {
      t.nodeValue = v;
      n++;
    }
  }
  return n;
})()`;

// in the page: the clip's rectangle (CSS pixels) from its spec
const clipJs = (spec) => `(() => {
  const spec = ${JSON.stringify(spec)};
  const sels = [].concat(spec.sel);
  const rs = sels.map((s) => document.querySelector(s)).filter(Boolean).map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (rs.length !== sels.length) return null;
  const pad = spec.pad || 0;
  let x = Math.min(...rs.map((r) => r.left)) - pad, y = Math.min(...rs.map((r) => r.top)) - pad;
  let w = Math.max(...rs.map((r) => r.right)) + pad - x, h = Math.max(...rs.map((r) => r.bottom)) + pad - y;
  x = Math.max(0, x); y = Math.max(0, y);
  if (spec.cut) {
    const end = document.querySelector(spec.cut);
    if (!end) return null;
    h = Math.min(h, end.getBoundingClientRect().bottom + 14 - y);
  }
  w = Math.min(w, innerWidth - x); h = Math.min(spec.maxH || h, h, innerHeight - y);
  return [x, y, w, h].map((v) => Math.round(v));
})()`;

// in the page: text (and input values) holding one of the paths that shows on the rectangle → the texts.
// "Shows": not hidden by its styles, and at one of a few points of it on the rectangle, the element on top is that
// text's own element (or one around it). Text under a dialog does not show. Layers that let clicks through
// (pointer-events: none) are not seen as covering, so text under them counts as showing.
const leakJs = (needles, rect) => `(() => {
  const needles = ${JSON.stringify(needles)};
  const [cx, cy, cw, ch] = ${JSON.stringify(rect)};
  const hits = [];
  const styled = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const st = getComputedStyle(e); if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false; } return true; };
  const has = (t) => { const low = String(t || '').toLowerCase(); return needles.some((n) => low.includes(n)); };
  const onTop = (el, r) => {
    const x0 = Math.max(r.left, cx), x1 = Math.min(r.right, cx + cw), y0 = Math.max(r.top, cy), y1 = Math.min(r.bottom, cy + ch);
    if (x1 <= x0 || y1 <= y0) return false;
    for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.3, 0.7]) {
      const top = document.elementFromPoint(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
      if (top && (top === el || el.contains(top) || top.contains(el))) return true;
    }
    return false;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!has(n.nodeValue) || !styled(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    if ([...range.getClientRects()].some((r) => onTop(el, r))) hits.push(n.nodeValue.trim().slice(0, 120));
  }
  for (const el of document.querySelectorAll('input, textarea')) if (has(el.value) && styled(el) && onTop(el, el.getBoundingClientRect())) hits.push(el.value.slice(0, 120));
  return hits;
})()`;

export async function main(argv = process.argv.slice(2)) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    say(`readme-shots: ${e.message}`);
    return 2;
  }
  if (o.help) {
    console.log(help());
    return 0;
  }
  if (o.port === DAILY_PORT) {
    say('readme-shots: port 3939 is the server in daily use: use another port');
    return 3;
  }
  if (await portAnswers(o.port)) {
    say(`readme-shots: port ${o.port} already answers (a server that is not this script's): use another --port`);
    return 3;
  }
  fs.mkdirSync(o.out, { recursive: true });
  const keep = keeper({ log: say });
  const limit = setTimeout(() => {
    say(`readme-shots: time limit (${LIMIT} ms): stopping`);
    process.exit(1);
  }, LIMIT);
  limit.unref();

  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-readme-shots-'));
  keep.dirs.add(world);
  // the paths that must not show: they hold the user name
  const needles = [...new Set([world, os.tmpdir(), os.homedir()].flatMap((p) => [p, p.replace(/\\/g, '/')]).map((p) => p.toLowerCase()))];
  let server = null;
  let browser = null;
  try {
    // the project: the repository's own skills copied in (GUILD → SKILLS); a home folder of its own, so the PC's
    // personal skills (~/.claude/skills …) stay out of the pictures
    const home = path.join(world, 'home');
    fs.mkdirSync(home, { recursive: true });
    const skills = path.join(ROOT, '.crunch-code', 'skills');
    for (const s of fs.existsSync(skills) ? fs.readdirSync(skills) : []) fs.cpSync(path.join(skills, s), path.join(world, 'project', '.crunch-code', 'skills', s), { recursive: true });
    const F = path.join(ROOT, 'scripts', 'fixtures');
    const env = {
      // the four fake CLIs, always (else the real Claude Code / Codex / Grok / Gemini on this PC would be found)
      CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'),
      CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'),
      CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'),
      CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'),
      ...fakeAcpAgents(F), // and the trial ACP agents (server/harness/acp-list.js)
      CRUNCH_KERNEL_FETCH: 'off',
      HOME: home,
      USERPROFILE: home,
    };
    say(`readme-shots: starting a test server on ${o.port}…`);
    server = await startServer({ root: ROOT, world, port: o.port, keep, env });
    browser = await launchBrowser({ group: true });
    if (!browser) {
      say('readme-shots: no Chrome / Edge / Chromium found (set CHROME_PATH)');
      return 4;
    }
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    const a = api(o.port);
    const base = `http://127.0.0.1:${o.port}`;
    let failed = 0;
    for (const name of o.names) {
      const s = SHOTS[name];
      try {
        await a.fresh();
        if (s.cr) await a.cr(s.cr);
        const hash = s.setup ? await SETUPS[s.setup]({ a, ws: server.ws, port: o.port }) : '';
        const [w, h] = s.phone ? [390, 844] : s.size;
        const page = await browser.page({ width: w, height: h, mobile: !!s.phone, userAgent: s.phone ? IPHONE : null });
        try {
          if (s.dpr) await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: s.dpr, mobile: false });
          await page.go(`${base}/api/config`);
          await sleep(300);
          await page.eval(`localStorage.setItem(${JSON.stringify(LANG_KEY)}, ${JSON.stringify(s.lang || 'ja')}); true`);
          await page.go(`${base}/${s.query ? `?${s.query}` : ''}${hash ? `#${hash}` : ''}`);
          for (let i = 0; i < 50; i++) {
            if (await page.eval(`document.readyState === 'complete' && !!document.getElementById('input')`).catch(() => false)) break;
            await sleep(200);
          }
          for (const css of s.clicks || []) {
            await sleep(600);
            await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(css)}); if (e) e.click(); return !!e; })()`);
          }
          if (s.js) await page.eval(s.js);
          await sleep(s.wait || 1500);
          // before the clip: a shorter path can make a line shorter
          if (s.demoDir) await page.eval(demoDirJs([server.ws, server.ws.replace(/\\/g, '/')]));
          let clip = null;
          if (Array.isArray(s.clip)) clip = s.clip;
          else if (s.clip) {
            clip = await page.eval(clipJs(s.clip));
            if (!clip) throw new Error(`the clip's element is not on the page: ${[].concat(s.clip.sel).join(', ')}`);
          }
          const leaks = await page.eval(leakJs(needles, clip || [0, 0, w, h]));
          if (leaks.length) throw new Error(`a path with the user name is on the picture: ${leaks.join(' | ')}`);
          const params = { format: 'png' };
          if (clip) params.clip = { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 1 };
          const r = await page.send('Page.captureScreenshot', params);
          if (r.error) throw new Error(r.error.message);
          const file = path.join(o.out, s.file);
          fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
          const size = fs.statSync(file).size;
          console.log(`${file}  ${Math.round(size / 1024)} KB${size > BIG ? '  (over 400 KB)' : ''}`);
          for (const e of page.errors) console.log(`  page error: ${e}`);
        } finally {
          await page.send('Page.close').catch(() => {});
          page.close();
        }
      } catch (e) {
        failed++;
        say(`readme-shots: ${name}: ${e.message}`);
      }
    }
    return failed ? 1 : 0;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    if (server) await keep.stopAndWait(server.pid);
    await keep.removeDir(world);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      say(`\n${sig}: stopping what this script started`);
      process.exit(130);
    });
  }
  main().then(
    (code) => process.exit(code),
    (e) => {
      say(`readme-shots: ${(e && e.stack) || e}`);
      process.exit(1);
    },
  );
}
