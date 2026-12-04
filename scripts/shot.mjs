// Screenshots of the Crunch Code screen, in a headless Chrome / Edge, against a throwaway server of its own (the fake
// AIs from scripts/fixtures, a data folder in the system temp folder, CRUNCH_USAGE_AUTO=off) or a test server that is
// already running (--attach). No real model is called and the real data folder is not touched. The skill
// .claude/skills/screen-check/SKILL.md tells an AI when and how to use it.
//
//   npm run shot -- --phone --query guild=skills
//   npm run shot -- --desk --phone --prompt "make a test file" --wait 2500
//   npm run shot -- --attach --port 3943 --size 1280x800 --click "#btn-guild" --wait .gd-tabs
//
// Options:
//   --port <n>        the server's port (default 3944). 3939, the server in daily use, is refused
//   --attach          use the server already answering on --port; it is not started and not stopped
//   --phone           390×844, DPR 2, touch (an iPhone)        --desk  1440×900 (the default)
//   --size <W>x<H>    another size (a desktop page). --phone, --desk and --size can be given together: one
//                     screenshot per size, in that order
//   --path <p>        the page's path (default "/"), e.g. "/signin" (with --query preview: the LAN sign-in page)
//   --query <q>       the page's query string without "?", e.g. "guild=skills", "options=sound", "grimoire"
//   --hash <h>        the page's hash without "#" (a session id); with --prompt the new session is opened
//   --prompt <text>   first makes a session and sends this prompt (the mock model), and waits until the turn ends
//                     or waits for an answer (a BOSS), up to 60 s
//   --click <css>     click this element after the page has loaded (repeatable: in order, 400 ms apart); each waits
//                     up to 8 s for its element (a panel such as ?guild= opens a moment after the page)
//   --wait <ms|css>   before each screenshot: wait this many ms, or until this CSS selector exists (up to 15 s).
//                     Default 1500
//   --lang ja|en      the screen's language (default ja)
//   --name <base>     the file names' start (default "shot"): <base>-desk.png, <base>-phone.png, <base>-1280x800.png
//   --out <dir>       where the PNG files go (default: a new folder in the system temp folder)
//
// It prints one line per screenshot: the PNG file's absolute path (and errors the page threw, after "page error:").
// Progress goes to stderr, so stdout has only the paths. Exit codes: 0 done, 2 bad options, 3 port refused or in use,
// 4 no browser, 1 anything else.
//
// The server and the browser it starts are stopped by the process ids it remembered when it started them (with
// their child processes): at the end, when a step fails, on Ctrl+C and after the time limit (SHOT_LIMIT ms, 3 min).
// If this script itself is killed from outside, a small watcher process next to each of them stops it
// (lib/testserver.mjs). The server's data folder is removed at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers, startServer, DAILY_PORT } from './lib/testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LANG_KEY = 'adhd-herness:lang'; // web/js/i18n.js PREF_KEY
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(...a);

// ── options ──
export function parseArgs(argv) {
  const o = { port: 3944, attach: false, sizes: [], query: '', hash: '', prompt: '', clicks: [], wait: '1500', lang: 'ja', name: 'shot', out: '' };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--attach') o.attach = true;
    else if (a === '--phone') o.sizes.push({ label: 'phone', width: 390, height: 844, mobile: true });
    else if (a === '--desk') o.sizes.push({ label: 'desk', width: 1440, height: 900, mobile: false });
    else if (a === '--size') {
      const m = /^(\d{3,4})x(\d{3,4})$/.exec(take(i++, a));
      if (!m) throw new Error('--size wants <width>x<height>, e.g. 1280x800');
      o.sizes.push({ label: `${m[1]}x${m[2]}`, width: Number(m[1]), height: Number(m[2]), mobile: false });
    } else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--query') o.query = take(i++, a).replace(/^\?/, '');
    else if (a === '--path') o.path = `/${take(i++, a).replace(/^\/+/, '')}`;
    else if (a === '--hash') o.hash = take(i++, a).replace(/^#/, '');
    else if (a === '--prompt') o.prompt = take(i++, a);
    else if (a === '--click') o.clicks.push(take(i++, a));
    else if (a === '--wait') o.wait = take(i++, a);
    else if (a === '--lang') o.lang = take(i++, a);
    else if (a === '--name') o.name = take(i++, a);
    else if (a === '--out') o.out = take(i++, a);
    else throw new Error(`unknown option: ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang wants ja or en');
  if (!/^[\w.-]{1,40}$/.test(o.name)) throw new Error('--name wants letters, digits, "-", "_" or "." (up to 40)');
  if (!o.sizes.length) o.sizes.push({ label: 'desk', width: 1440, height: 900, mobile: false });
  return o;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    say(`shot: ${e.message} (see the top of scripts/shot.mjs)`);
    return 2;
  }
  if (o.port === DAILY_PORT) {
    say('shot: port 3939 is the server in daily use: use another port (3943, 3944)');
    return 3;
  }
  const out = path.resolve(o.out || fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-shot-')));
  fs.mkdirSync(out, { recursive: true });
  const keep = keeper({ log: say });
  const limit = setTimeout(() => {
    say(`shot: time limit (${LIMIT} ms): stopping`);
    process.exit(1);
  }, LIMIT);
  limit.unref();
  let browser = null;
  let server = null;
  let world = null;
  try {
    if (o.attach) {
      if (!(await portAnswers(o.port))) {
        say(`shot: nothing answers on port ${o.port} (--attach uses a running test server)`);
        return 3;
      }
    } else {
      if (await portAnswers(o.port)) {
        say(`shot: port ${o.port} already answers: use --attach to use that server, or another --port`);
        return 3;
      }
      world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-shot-world-'));
      keep.dirs.add(world);
      say(`shot: starting a test server on ${o.port}…`);
      server = await startServer({ root: ROOT, world, port: o.port, keep });
    }
    const base = `http://127.0.0.1:${o.port}`;
    let hash = o.hash;
    if (o.prompt) {
      const s = await request(o.port, 'POST', '/api/sessions', server ? { workspace: server.ws } : {});
      if (!s || !s.id) throw new Error(`could not make a session: ${JSON.stringify(s).slice(0, 200)}`);
      await request(o.port, 'POST', `/api/sessions/${s.id}/turn`, { content: o.prompt, display: { text: o.prompt } });
      const end = Date.now() + 60000;
      let state = 'working';
      while (Date.now() < end) {
        await sleep(400);
        const d = await request(o.port, 'GET', `/api/sessions/${s.id}`);
        state = (d && d.session && d.session.state) || '?';
        if (state !== 'working') break;
      }
      say(`shot: the prompt's turn: ${state}`);
      hash = s.id;
    }
    browser = await launchBrowser({ group: true });
    if (!browser) {
      say('shot: no Chrome / Edge / Chromium found (set CHROME_PATH)');
      return 4;
    }
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    const url = `${base}${o.path || '/'}${o.query ? `?${o.query}` : ''}${hash ? `#${hash}` : ''}`;
    for (const size of o.sizes) {
      const page = await browser.page({ width: size.width, height: size.height, mobile: size.mobile, userAgent: size.mobile ? IPHONE : null });
      // the language is a browser setting (localStorage): set on the page's origin, then the page is opened again
      await page.go(`${base}/api/config`);
      await sleep(300);
      await page.eval(`localStorage.setItem(${JSON.stringify(LANG_KEY)}, ${JSON.stringify(o.lang)}); true`);
      await page.go(url);
      await waitLoaded(page);
      // each click waits until its element is there (a panel that opens a moment after the page), up to 8 s
      for (const css of o.clicks) {
        await sleep(400);
        let ok = false;
        for (const end = Date.now() + 8000; !ok && Date.now() < end; ) {
          ok = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(css)}); if (!e) return false; e.click(); return true; })()`).catch(() => false);
          if (!ok) await sleep(250);
        }
        if (!ok) say(`shot: --click ${css}: no such element within 8 s`);
      }
      await waitFor(page, o.wait);
      const file = path.join(out, `${o.name}-${size.label}.png`);
      await page.shot(file);
      console.log(file);
      for (const e of page.errors) console.log(`page error: ${e}`);
      await page.send('Page.close').catch(() => {});
      page.close();
    }
    return 0;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid); // its watcher (the browser itself is gone already, or was stopped by its process id)
    }
    if (server) await keep.stopAndWait(server.pid);
    if (world) await keep.removeDir(world);
  }
}

const LIMIT = Number(process.env.SHOT_LIMIT || 3 * 60 * 1000);

// the page's own script has run (the session tabs or the input are there), or 10 s
async function waitLoaded(page) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const ok = await page.eval(`document.readyState === 'complete' && !!document.getElementById('input')`).catch(() => false);
    if (ok) return;
    await sleep(200);
  }
}

async function waitFor(page, wait) {
  if (/^\d+$/.test(wait)) return sleep(Number(wait));
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await page.eval(`!!document.querySelector(${JSON.stringify(wait)})`).catch(() => false)) return sleep(300);
    await sleep(200);
  }
  say(`shot: --wait ${wait}: not found within 15 s (taken anyway)`);
}

// run only as a script (scripts/server-test.js imports parseArgs), also when started through a link to the
// repository (a junction, a symbolic link): import.meta.url is the real path, process.argv[1] the path as given.
// Both are compared as real paths; on Windows letter case does not count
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
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      say(`\n${sig}: stopping what this script started`);
      process.exit(130);
    });
  }
  main().then(
    (code) => process.exit(code),
    (e) => {
      say(`shot: ${(e && e.stack) || e}`);
      process.exit(1);
    },
  );
}
