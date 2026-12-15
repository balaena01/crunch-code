// Runs one DOM check on the last commit (before) and on the working folder (after), and prints the values side by
// side: "name: before → after". The before copy is made with `git archive <rev>` (server/, web/, scripts/,
// package.json) into a temp folder, unless --before <dir> is given. Each side gets its own test server (fake AIs,
// a temp data folder; the repository's scripts/lib/testserver.mjs) on its own port, and its own headless browser
// (scripts/lib/cdp.mjs). Everything it started is stopped by its remembered process ids; temp folders are removed.
// Port 3939 is refused. Run it from the repository folder (or give --root).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node dom-compare.mjs --check <check.mjs> [options]

Runs the same DOM check before (the last commit) and after (the working folder), each on its own test server.

  --check <file>     the check module (required). export default async (h) => ({ name: value, ... })
                     h = { E, click, key, type, scroll, waitFor, sleep, sid, side, port }
                       E(js)              run js in the page, return its value (a promise is awaited)
                       click(css)         click the element (waits up to 8 s for it)
                       key(name, css?)    press a key (Enter, Escape, Tab, ArrowUp, ArrowDown, PageUp, PageDown,
                                          Home, End, " " or one letter), after focusing css when given
                       type(text, css?)   insert text, after focusing css when given
                       scroll(css, top)   set the element's scrollTop (a number, or "bottom")
                       waitFor(css)       wait until the element exists (up to 15 s)
                     return plain values (numbers, strings, true/false); they are printed before → after
  --rev <commit>     the commit for "before" (default HEAD: without your uncommitted change)
  --before <dir>     use this copy as "before" instead of making one (kept)
  --port <n>         the before server's port; after uses n+1 (default 3947; 3939 is refused)
  --desk | --phone | --size WxH   the page size (default --desk 1440x900; --phone 390x844, touch)
  --mobile-size WxH  custom phone size with touch, e.g. 370x800
  --query <q>        the page's query string without "?"
  --hash <h>         the page's hash without "#"
  --prompt <text>    make a session and send this prompt first (the mock model); the page opens it
  --lang ja|en       the screen's language (default ja)
  --only before|after  run one side only
  --json <file>      also write the results as JSON (use your scratch folder)
  --root <dir>       the repository (default: the current folder)
  --dry-run          print the steps; start nothing
  --help             this text

Output: one line per value, "same" or "CHANGED", then page errors, then "done" or "failed" (exit code 1).
`;

const KEYS = {
  Enter: [13, 'Enter', '\r'],
  Escape: [27, 'Escape'],
  Tab: [9, 'Tab'],
  ArrowUp: [38, 'ArrowUp'],
  ArrowDown: [40, 'ArrowDown'],
  ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'],
  PageUp: [33, 'PageUp'],
  PageDown: [34, 'PageDown'],
  Home: [36, 'Home'],
  End: [35, 'End'],
  ' ': [32, 'Space', ' '],
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LANG_PREF = 'adhd-herness:lang'; // the localStorage name in web/js/i18n.js
const PARTS = ['server', 'web', 'scripts', 'package.json'];

export function parseArgs(argv) {
  const o = { check: null, rev: 'HEAD', before: null, port: 3947, size: { label: 'desk', width: 1440, height: 900, mobile: false }, query: '', hash: '', prompt: null, lang: 'ja', only: null, json: null, root: process.cwd(), dry: false, help: false };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--check') o.check = path.resolve(take(i++, a));
    else if (a === '--rev') o.rev = take(i++, a);
    else if (a === '--before') o.before = path.resolve(take(i++, a));
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--desk') o.size = { label: 'desk', width: 1440, height: 900, mobile: false };
    else if (a === '--phone') o.size = { label: 'phone', width: 390, height: 844, mobile: true };
    else if (a === '--size' || a === '--mobile-size') {
      const m = /^(\d+)x(\d+)$/.exec(take(i++, a));
      if (!m) throw new Error('--size wants <width>x<height>, e.g. 1280x800');
      o.size = { label: m[0], width: Number(m[1]), height: Number(m[2]), mobile: a === '--mobile-size' };
    } else if (a === '--query') o.query = take(i++, a).replace(/^\?/, '');
    else if (a === '--hash') o.hash = take(i++, a).replace(/^#/, '');
    else if (a === '--prompt') o.prompt = take(i++, a);
    else if (a === '--lang') o.lang = take(i++, a);
    else if (a === '--only') o.only = take(i++, a);
    else if (a === '--json') o.json = path.resolve(take(i++, a));
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.check) throw new Error('--check <file.mjs> is needed');
  if (!fs.existsSync(o.check)) throw new Error(`--check: no file ${o.check}`);
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65534) throw new Error('--port wants a port number (1024–65534)');
  if (o.port === 3939 || o.port + 1 === 3939) throw new Error('port 3939 is the server in daily use: use another --port (3947)');
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang wants ja or en');
  if (o.only && !['before', 'after'].includes(o.only)) throw new Error('--only wants before or after');
  if (o.before && !fs.existsSync(path.join(o.before, 'server', 'index.js'))) throw new Error(`--before: ${o.before} has no server/index.js`);
  if (!fs.existsSync(path.join(o.root, 'scripts', 'lib', 'testserver.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const inRepo = (p) => {
    if (!p) return false;
    const rel = path.relative(cmp(real(o.root)), cmp(real(p)));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (inRepo(o.before) || inRepo(o.json)) throw new Error('--before and --json must be outside the repository (use your scratch folder)');
  return o;
}

// git archive <rev> server web scripts package.json | tar -x, without a shell
async function makeCopy(root, rev, dest) {
  const git = spawn('git', ['-C', root, 'archive', '--format=tar', rev, ...PARTS], { stdio: ['ignore', 'pipe', 'inherit'] });
  // tar runs inside the folder and gets no path: GNU tar from Git Bash reads "C:\..." as a remote host
  const tar = spawn('tar', ['-x', '-f', '-'], { cwd: dest, stdio: ['pipe', 'inherit', 'inherit'] });
  tar.stdin.on('error', () => {});
  git.stdout.pipe(tar.stdin);
  const done = (p, name, peer) =>
    new Promise((resolve, reject) => {
      p.once('error', (err) => { try { peer.kill(); } catch {} reject(new Error(`${name}: ${err.code || err.message}`)); });
      p.once('close', (code) => resolve(code ?? 1));
    });
  const [g, t] = await Promise.all([done(git, 'git', tar), done(tar, 'tar', git)]);
  if (g !== 0 || t !== 0) throw new Error(`git archive ${rev} failed (git exit ${g}, tar exit ${t})`);
  if (!fs.existsSync(path.join(dest, 'server', 'index.js'))) throw new Error(`the copy of ${rev} has no server/index.js`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the repository's scripts/lib/page-pass.mjs (set in main): a change carries the page pass, as from the page. A copy
// from before the page pass has none to give: its changes go without one
let pagePass = null;
const passOf = async (port, method) => (pagePass && pagePass.changes(method) ? pagePass.passFor(port).catch(() => null) : null);

// one JSON request with a 30 s limit (a server that has just started can take more than 5 s for its first turn)
const request = async (port, method, p, body) => {
  const pass = await passOf(port, method);
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...(pagePass ? pagePass.passHeaders(pass) : {}) } }, (res) => {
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
    r.setTimeout(30000, () => r.destroy(new Error(`${method} ${p}: no answer within 30 s`)));
    r.end(data || undefined);
  });
};

async function runSide({ o, side, root, port, check, lib }) {
  const { keep, startServer, launchBrowser } = lib;
  const world = fs.mkdtempSync(path.join(os.tmpdir(), `crunch-dom-${side}-`));
  keep.dirs.add(world);
  let server = null;
  let browser = null;
  try {
    console.error(`${side}: starting a test server on ${port}…`);
    server = await startServer({ root, world, port, keep, fallbackFixtures: path.join(o.root, 'scripts', 'fixtures') });
    let sid = o.hash || null;
    if (o.prompt) {
      const s = await request(port, 'POST', '/api/sessions', { workspace: server.ws });
      if (!s || !s.id) throw new Error(`could not make a session: ${JSON.stringify(s).slice(0, 200)}`);
      const tRes = await request(port, 'POST', `/api/sessions/${s.id}/turn`, { content: o.prompt, display: { text: o.prompt } });
      if (tRes && tRes.error) throw new Error(`POST /turn failed: ${JSON.stringify(tRes).slice(0, 200)}`);
      for (const end = Date.now() + 60000; Date.now() < end; ) {
        await sleep(400);
        const d = await request(port, 'GET', `/api/sessions/${s.id}`);
        if (((d && d.session && d.session.state) || '?') !== 'working') break;
      }
      sid = s.id;
      console.error(`${side}: session ${sid} made`);
    }
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    const base = `http://127.0.0.1:${port}`;
    let page = null;
    try {
      page = await browser.page({ width: o.size.width, height: o.size.height, mobile: o.size.mobile, userAgent: o.size.mobile ? IPHONE : null });
      await page.go(`${base}/api/config`);
      await sleep(300);
      await page.eval(`localStorage.setItem(${JSON.stringify(LANG_PREF)}, ${JSON.stringify(o.lang)}); true`);
      await page.go(`${base}/${o.query ? `?${o.query}` : ''}${sid ? `#${sid}` : ''}`);
      for (const end = Date.now() + 10000; Date.now() < end; ) {
        if (await page.eval(`document.readyState === 'complete' && !!document.getElementById('input')`).catch(() => false)) break;
        await sleep(200);
      }
      await sleep(500);
      const E = (js) => page.eval(js);
      const waitFor = async (css, ms = 15000) => {
        for (const end = Date.now() + ms; Date.now() < end; ) {
          if (await E(`!!document.querySelector(${JSON.stringify(css)})`).catch(() => false)) return true;
          await sleep(200);
        }
        console.error(`${side}: waitFor ${css}: not found within ${ms} ms`);
        return false;
      };
      const focus = async (css) => {
        if (css && (await waitFor(css, 8000))) await E(`document.querySelector(${JSON.stringify(css)}).focus(); true`);
      };
      const h = {
        touch: (type, touchPoints) => page.send('Input.dispatchTouchEvent', { type, touchPoints }),
        E,
        sleep,
        waitFor,
        sid,
        side,
        port,
        async click(css) {
          if (!(await waitFor(css, 8000))) return false;
          await E(`document.querySelector(${JSON.stringify(css)}).click(); true`);
          await sleep(150);
          return true;
        },
        async key(name, css) {
          await focus(css);
          const k = KEYS[name] || (name.length === 1 ? [name.toUpperCase().charCodeAt(0), `Key${name.toUpperCase()}`, name] : null);
          if (!k) throw new Error(`key: unknown key ${name}`);
          const [code, kc, text] = k;
          const p = { key: name === ' ' ? ' ' : name, code: kc, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
          // a key that types text is a "keyDown" with text; Escape, arrows and the like are a "rawKeyDown"
          let down = 'rawKeyDown';
          if (text) down = 'keyDown';
          await page.send('Input.dispatchKeyEvent', { type: down, ...p, ...(text ? { text } : {}) });
          await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
          await sleep(150);
        },
        async type(text, css) {
          await focus(css);
          await page.send('Input.insertText', { text });
          await sleep(150);
        },
        async scroll(css, top) {
          await waitFor(css, 8000);
          const v = top === 'bottom' ? 'e.scrollHeight' : Number(top);
          await E(`(() => { const e = document.querySelector(${JSON.stringify(css)}); e.scrollTop = ${v}; e.dispatchEvent(new Event('scroll')); return e.scrollTop; })()`);
          await sleep(200);
        },
      };
      const values = (await check(h)) || {};
      return { values, errors: page.errors.slice() };
    } finally {
      if (page) {
        await page.send('Page.close').catch(() => {});
        page.close();
      }
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    if (server) await keep.stopAndWait(server.pid);
    await keep.removeDir(world);
  }
}

const show = (v) => (v === undefined ? '-' : typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v));

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (o.help) return void process.stdout.write(HELP);
  const sides = ['before', 'after'].filter((s) => !o.only || o.only === s);
  const steps = [
    ...(sides.includes('before') ? [o.before ? `before = ${o.before} (kept)` : `before = git archive ${o.rev} (${PARTS.join(' ')}) into a temp folder`] : []),
    ...sides.map((s) => `${s}: test server on ${s === 'before' ? o.port : o.port + 1}, ${o.size.label} ${o.size.width}x${o.size.height}, lang ${o.lang}${o.prompt ? ', a session with the prompt' : ''}, then ${path.basename(o.check)}`),
    'stop each server and browser by its own process id, remove the temp folders',
    'print every value: before → after',
  ];
  steps.forEach((s, i) => console.error(`${i + 1}. ${s}`));
  if (o.dry) return void console.log('(dry run: nothing started)');

  // cdp.mjs ignores profile paths inside the OS temp folder. Keep them siblings.
  if (o.size.mobile && process.env.CRUNCH_SCRATCH) {
    const scratch = path.resolve(process.env.CRUNCH_SCRATCH);
    const tmp = path.join(scratch, 'dom-temp');
    fs.mkdirSync(tmp, { recursive: true });
    Object.assign(process.env, { TEMP: tmp, TMP: tmp, TMPDIR: tmp,
      CRUNCH_BROWSER_PROFILES: path.join(scratch, 'dom-profiles'),
      CRUNCH_KERNEL_FETCH: 'off', CRUNCH_USAGE_AUTO: 'off', CRUNCH_UPDATE_CHECK: 'off' });
  }

  const lib = await import(pathToFileURL(path.join(o.root, 'scripts', 'lib', 'testserver.mjs')).href);
  const { launchBrowser } = await import(pathToFileURL(path.join(o.root, 'scripts', 'lib', 'cdp.mjs')).href);
  pagePass = await import(pathToFileURL(path.join(o.root, 'scripts', 'lib', 'page-pass.mjs')).href).catch(() => null);
  const keep = lib.keeper({ log: console.error });
  const check = (await import(pathToFileURL(o.check).href)).default;
  if (typeof check !== 'function') {
    console.error('error: the check module has no default function');
    process.exit(2);
  }
  const results = {};
  let failed = false;
  let copy = null;
  try {
    for (const side of sides) {
      let root = o.root;
      if (side === 'before') {
        if (o.before) root = o.before;
        else {
          copy = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-dom-copy-'));
          keep.dirs.add(copy);
          await makeCopy(o.root, o.rev, copy);
          console.error(`before: ${o.rev} copied`);
          root = copy;
        }
      }
      try {
        results[side] = await runSide({ o, side, root, port: side === 'before' ? o.port : o.port + 1, check, lib: { ...lib, keep, launchBrowser } });
      } catch (e) {
        console.log(`✗ ${side}: ${e.message}`);
        failed = true;
      }
    }
  } finally {
    if (copy) await keep.removeDir(copy);
  }
  const names = [...new Set(sides.flatMap((s) => Object.keys((results[s] && results[s].values) || {})))];
  const w = Math.max(4, ...names.map((n) => n.length));
  console.log(`\n${'value'.padEnd(w)}  before → after`);
  for (const n of names) {
    const b = results.before && results.before.values[n];
    const a = results.after && results.after.values[n];
    const mark = sides.length < 2 ? '' : JSON.stringify(b) === JSON.stringify(a) ? '  same' : '  CHANGED';
    console.log(`${n.padEnd(w)}  ${show(b)} → ${show(a)}${mark}`);
  }
  for (const s of sides) for (const e of (results[s] && results[s].errors) || []) console.log(`page error (${s}): ${e}`);
  if (o.json) {
    fs.mkdirSync(path.dirname(o.json), { recursive: true });
    fs.writeFileSync(o.json, JSON.stringify({ rev: o.before ? null : o.rev, size: o.size, lang: o.lang, results }, null, 2));
    console.log(`json: ${o.json}`);
  }
  console.log(failed ? 'failed' : 'done');
  process.exitCode = failed ? 1 : 0;
}

// run only as a script, also when started through a link (the skills' folder of links, DATA_DIR/skill-links, is
// junctions on Windows): import.meta.url is the real path, process.argv[1] the path as given. Both are compared as
// real paths; on Windows letter case does not count
function startedAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const a = real(process.argv[1]);
  const b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
if (startedAsScript()) {
  await main();
  process.exit(process.exitCode || 0);
}
