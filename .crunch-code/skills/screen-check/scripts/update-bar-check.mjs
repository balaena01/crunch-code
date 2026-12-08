// The new-version bar (web/js/update.js, server/update.js) on a throwaway test server, with a fake latest.json.
// It serves a fake latest.json from this same process (no extra process to stop), starts a test server (fake AIs,
// a temp data folder) with CRUNCH_UPDATE_URL pointing at it, waits until GET /api/update says show, then opens the
// page at each size and language and checks with elementFromPoint that the bar covers none of the HUD buttons, the
// session tabs or the phone's top row. It prints one PROB line per covered button and takes a PNG per page.
// --sweep then runs the repository's scripts/sweep.mjs with the same fake (the bar is on in every screen).
// Everything it started is stopped by its remembered process ids; the temp folder is removed. 3939 is refused.
// Run it from the repository folder (or give --root).
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node update-bar-check.mjs --out <dir> [options]

Shows the new-version bar with a fake latest.json on a test server of its own, and counts the buttons it covers.

  --out <dir>          where the PNG files go (required; use your scratch folder, not the repository)
  --sizes <list>       desk sizes WxH and/or "phone" (default 1440x900,1000x700,phone)
  --langs ja,en        languages (default ja,en)
  --version <v>        the version in the fake latest.json (default 9999.0.0: always newer)
  --targets <css>      the buttons to check (default: .hud button, #sessions .stab, #sessions button, .m-top button)
  --sweep              then run the repository's sweep (npm run sweep) with the bar on (CRUNCH_TEST_UPDATE_FIRST); takes minutes
  --port <n>           the test server's port (default 3948; 3939 is refused)
  --root <dir>         the repository (default: the current folder)
  --dry-run            print the steps; start nothing
  --help               this text

Output: "PROB <lang> <size>: <button> under <element>" lines, one PNG path per page, then
"done (N PROB)" (exit 0 when N is 0, else 1) or "failed" (exit 1).
`;

const DEFAULT_TARGETS = '.hud button, #sessions .stab, #sessions button, .m-top button';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LANG_PREF = 'adhd-herness:lang'; // the localStorage name in web/js/i18n.js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv) {
  const o = { out: null, sizes: '1440x900,1000x700,phone', langs: ['ja', 'en'], version: '9999.0.0', targets: DEFAULT_TARGETS, sweep: false, port: 3948, root: process.cwd(), dry: false, help: false };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--sweep') o.sweep = true;
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--sizes') o.sizes = take(i++, a);
    else if (a === '--langs') o.langs = take(i++, a).split(',').filter(Boolean);
    else if (a === '--version') o.version = take(i++, a);
    else if (a === '--targets') o.targets = take(i++, a);
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.out) throw new Error('--out <dir> is needed (your scratch folder)');
  o.sizes = String(o.sizes).split(',').filter(Boolean).map((s) => {
    if (s === 'phone') return { label: 'phone', width: 390, height: 844, mobile: true };
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(s);
    if (!m) throw new Error(`--sizes: "${s}" is not WxH or phone`);
    return { label: s, width: Number(m[1]), height: Number(m[2]), mobile: false };
  });
  if (!o.sizes.length) throw new Error('--sizes wants at least one WxH or phone');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use: use another port (3948)');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  if (!o.langs.length || o.langs.some((l) => !['ja', 'en'].includes(l))) throw new Error('--langs wants ja and/or en');
  if (!fs.existsSync(path.join(o.root, 'server', 'update.js'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(real(o.root)), cmp(real(o.out)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw new Error('--out must be outside the repository (use your scratch folder)');
  }
  return o;
}

// runs in the page: the bar's box, and each visible target whose centre is covered by something else
const MEASURE = (targets) => `(() => {
  const bar = document.querySelector('.up-bar');
  const r = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
  const name = (e) => e ? (e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : '')) : 'nothing';
  const covered = [];
  let seen = 0;
  for (const t of document.querySelectorAll(${JSON.stringify(targets)})) {
    const b = t.getBoundingClientRect();
    if (!b.width || !b.height || getComputedStyle(t).visibility === 'hidden') continue;
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    seen++;
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === t || t.contains(hit))) continue;
    const label = (t.getAttribute('aria-label') || t.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24);
    covered.push({ what: name(t) + (label ? ' "' + label + '"' : ''), by: name(hit), byBar: !!(bar && hit && bar.contains(hit)) });
  }
  return JSON.stringify({ bar: r && { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }, seen, covered });
})()`;

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (o.help) return void process.stdout.write(HELP);
  const steps = [
    `serve a fake latest.json (version ${o.version}) from this process on a free port`,
    `start a test server on ${o.port} (fake AIs, a temp data folder, CRUNCH_UPDATE_URL, CRUNCH_TEST_UPDATE_FIRST=300)`,
    'wait until GET /api/update says show',
    ...o.langs.flatMap((l) => o.sizes.map((s) => `open ${l} ${s.label}: measure .up-bar, elementFromPoint on "${o.targets}", PNG update-bar-${l}-${s.label}.png`)),
    ...(o.sweep ? ['run scripts/sweep.mjs with CRUNCH_UPDATE_URL and CRUNCH_TEST_UPDATE_FIRST=300 (its own server)'] : []),
    'stop the browser and the server (their own process ids), close the fake, remove the temp folder',
  ];
  steps.forEach((s, i) => console.error(`${i + 1}. ${s}`));
  if (o.dry) return void console.log('(dry run: nothing started)');

  const lib = (f) => import(pathToFileURL(path.join(o.root, 'scripts', 'lib', f)).href);
  const { keeper, request, startServer } = await lib('testserver.mjs');
  const { launchBrowser } = await lib('cdp.mjs');
  const keep = keeper({ log: console.error });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-update-bar-'));
  keep.dirs.add(world);
  const latest = { version: o.version, date: '2030-01-02', notes: { ja: ['テスト用の一行目', 'テスト用の二行目'], en: ['test line one', 'test line two'] }, url: 'https://crunchcode.app/changelog' };
  const fake = http.createServer((q, res) => {
    if (q.url !== '/latest.json') return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(latest));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const updateEnv = { CRUNCH_TEST_HOOKS: '1', CRUNCH_UPDATE_URL: `http://127.0.0.1:${fake.address().port}/latest.json`, CRUNCH_TEST_UPDATE_FIRST: '300' };
  let server = null;
  let browser = null;
  let probs = 0;
  let failed = false;
  try {
    server = await startServer({ root: o.root, world, port: o.port, keep, env: updateEnv });
    let shown = false;
    for (let i = 0; i < 100 && !shown; i++) {
      const v = await request(o.port, 'GET', '/api/update');
      shown = !!(v && v.show);
      if (!shown) await sleep(100);
    }
    if (!shown) throw new Error('GET /api/update never said show (is the fake version newer than package.json?)');
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    fs.mkdirSync(o.out, { recursive: true });
    const base = `http://127.0.0.1:${o.port}`;
    for (const lang of o.langs) {
      for (const size of o.sizes) {
        const page = await browser.page({ width: size.width, height: size.height, mobile: size.mobile, userAgent: size.mobile ? IPHONE : null });
        await page.go(`${base}/api/config`);
        await sleep(300);
        await page.eval(`localStorage.setItem(${JSON.stringify(LANG_PREF)}, ${JSON.stringify(lang)}); true`);
        await page.go(`${base}/`);
        let m = null;
        for (const end = Date.now() + 10000; Date.now() < end; ) {
          m = JSON.parse(await page.eval(MEASURE(o.targets)).catch(() => 'null'));
          if (m && m.bar) break;
          await sleep(250);
        }
        await sleep(400); // fonts and the HUD settle
        m = JSON.parse(await page.eval(MEASURE(o.targets)).catch(() => 'null'));
        const where = `${lang} ${size.label}`;
        if (!m || !m.bar) {
          console.log(`PROB ${where}: the bar is not shown`);
          probs++;
        } else {
          console.error(`${where}: bar y ${m.bar.top}–${m.bar.bottom}, x ${m.bar.left}–${m.bar.right}; ${m.seen} buttons checked, ${m.covered.length} covered`);
          for (const c of m.covered) console.log(`PROB ${where}: ${c.what} under ${c.byBar ? 'the bar ' : ''}${c.by}`);
          probs += m.covered.length;
          if (!m.seen) console.log(`note ${where}: no button matched --targets`);
        }
        const file = path.join(o.out, `update-bar-${lang}-${size.label}.png`);
        await page.shot(file);
        console.log(file);
        for (const e of page.errors) console.log(`page error (${where}): ${e}`);
        await page.send('Page.close').catch(() => {});
        page.close();
      }
    }
    await browser.close().catch(() => {});
    keep.stop(browser.pid);
    browser = null;
    await keep.stopAndWait(server.pid);
    server = null;
    if (o.sweep) {
      console.error('sweep: scripts/sweep.mjs with the bar on …');
      const child = spawn(process.execPath, [path.join(o.root, 'scripts', 'sweep.mjs')], { cwd: o.root, env: { ...process.env, ...updateEnv }, stdio: ['ignore', 'pipe', 'inherit'] });
      keep.track(child.pid, 'sweep');
      child.stdout.on('data', (d) => process.stdout.write(d));
      const code = await new Promise((r) => child.on('exit', r));
      keep.stop(child.pid); // its watcher (the sweep itself has ended)
      console.log(`sweep ended with ${code}`);
      if (code !== 0) failed = true;
    }
  } catch (e) {
    console.log(`✗ ${e.message}`);
    failed = true;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    if (server) await keep.stopAndWait(server.pid);
    await new Promise((r) => fake.close(r));
    await keep.removeDir(world);
  }
  console.log(failed ? 'failed' : `done (${probs} PROB)`);
  process.exitCode = failed || probs ? 1 : 0;
}

// run only as a script, also when started through a link (DATA_DIR/skill-links are junctions on Windows)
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
if (startedAsScript()) await main();
