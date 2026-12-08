// Screenshots of the website (site/) at several widths and both languages, and a count of what sticks out to the
// right (sideways scroll). It starts the repository's scripts/site-serve.mjs on a free port of its own and a headless
// Chrome / Edge (scripts/lib/cdp.mjs), opens each page, switches the language with the page's own button (#lang),
// and prints one PROB line per problem. Both are stopped by the process ids it remembered (scripts/lib/testserver.mjs
// keeper). Run it from the repository folder (or give --root).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node site-shot.mjs --out <dir> [options]

Shoots site/ (top page and changelog) at several widths in ja and en, and counts sideways overflow.

  --out <dir>          where the PNG files go (required; your scratch folder, not the repository)
  --widths 1440,820,390  widths in px (default). 430 and below open as a phone (DPR 2, touch, iPhone UA)
  --langs ja,en        languages (default ja,en)
  --pages top,changelog  pages (default both): top = /, changelog = /changelog.html
  --section <css>      also shoot this element alone, e.g. "#boss" (repeatable). Default: the first screen only
  --full               shoot the whole page height instead of the first screen
  --port <n>           the site server's port (default 4180; 3939 is refused)
  --root <dir>         the repository (default: the current folder)
  --dry-run            print the steps; start nothing
  --help               this text

Output: one PNG path per line, "PROB ..." lines for each problem, then "done (N PROB)" or "failed".
Exit codes: 0 no PROB, 1 PROB lines or a failure, 2 bad options.
`;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const PAGES = { top: '/', changelog: '/changelog.html' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(...a);

export function parseArgs(argv) {
  const o = { out: null, widths: [1440, 820, 390], langs: ['ja', 'en'], pages: ['top', 'changelog'], sections: [], full: false, port: 4180, root: process.cwd(), dry: false, help: false };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--full') o.full = true;
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--widths') o.widths = list(take(i++, a)).map(Number);
    else if (a === '--langs') o.langs = list(take(i++, a));
    else if (a === '--pages') o.pages = list(take(i++, a));
    else if (a === '--section') o.sections.push(take(i++, a));
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.out) throw new Error('--out <dir> is needed (your scratch folder)');
  if (!o.widths.length || o.widths.some((w) => !Number.isInteger(w) || w < 280 || w > 3840)) throw new Error('--widths wants numbers 280–3840, e.g. 1440,820,390');
  if (!o.langs.length || o.langs.some((l) => !['ja', 'en'].includes(l))) throw new Error('--langs wants ja and/or en');
  if (!o.pages.length || o.pages.some((p) => !PAGES[p])) throw new Error('--pages wants top and/or changelog');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use: use another port (4180)');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  if (!fs.existsSync(path.join(o.root, 'scripts', 'site-serve.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(real(o.root)), cmp(real(o.out)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw new Error('--out must be outside the repository (use your scratch folder)');
  }
  return o;
}

// what sticks out to the right, read in the page: the document's width and up to 8 elements (outermost first)
const MEASURE = `(() => {
  const vw = document.documentElement.clientWidth;
  const sw = document.documentElement.scrollWidth;
  const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowX !== 'visible' || s.position === 'fixed') return true; } return false; };
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= vw + 1 || clipped(el)) continue;
    if (out.some((o) => o.el.contains(el))) continue;
    const sec = el.closest('section');
    out.push({ el, at: (sec && sec.id ? '#' + sec.id + ' ' : '') + name(el), right: Math.round(r.right) });
  }
  return { vw, sw, lang: document.documentElement.lang, over: out.slice(0, 8).map(({ at, right }) => ({ at, right })), more: Math.max(0, out.length - 8) };
})()`;

async function waitLoaded(page) {
  for (const end = Date.now() + 10000; Date.now() < end; await sleep(200)) {
    if (await page.eval(`document.readyState === 'complete' && !!document.getElementById('lang')`).catch(() => false)) return true;
  }
  return false;
}

async function setLang(page, lang) {
  for (let i = 0; i < 2; i++) {
    if ((await page.eval('document.documentElement.lang')) === lang) return true;
    await page.eval(`document.getElementById('lang').click()`);
    await sleep(400);
  }
  return (await page.eval('document.documentElement.lang')) === lang;
}

async function shoot(page, file, clip) {
  const r = await page.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 }, captureBeyondViewport: true } : {}) });
  if (r.error) throw new Error(r.error.message);
  fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
  console.log(file);
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    say(`error: ${e.message}`);
    process.exitCode = 2;
    return;
  }
  if (o.help) return void process.stdout.write(HELP);
  const runs = [];
  for (const w of o.widths) for (const lang of o.langs) for (const p of o.pages) runs.push({ w, lang, p });
  [
    `start scripts/site-serve.mjs site ${o.port}`,
    'start a headless Chrome / Edge',
    ...runs.map((r) => `${r.p} ${r.lang} ${r.w}px: measure overflow, shoot ${o.full ? 'the whole page' : 'the first screen'}${o.sections.length ? ` + ${o.sections.join(' ')}` : ''}`),
    'stop the browser and the site server (their own process ids)',
  ].forEach((s, i) => say(`${i + 1}. ${s}`));
  if (o.dry) return void console.log('(dry run: nothing started)');

  const lib = (f) => import(pathToFileURL(path.join(o.root, 'scripts', 'lib', f)).href);
  const { keeper, portAnswers } = await lib('testserver.mjs');
  const { launchBrowser } = await lib('cdp.mjs');
  if (await portAnswers(o.port)) {
    say(`error: port ${o.port} already answers: give another --port`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(o.out, { recursive: true });
  const keep = keeper({ log: say });
  let server = null;
  let browser = null;
  let probs = 0;
  let failed = false;
  try {
    server = spawn(process.execPath, [path.join(o.root, 'scripts', 'site-serve.mjs'), path.join(o.root, 'site'), String(o.port)], { stdio: 'ignore', windowsHide: true });
    keep.track(server.pid, 'site server');
    let ready = false;
    for (let i = 0; i < 40; i++) {
      if (server.exitCode !== null) throw new Error(`site-serve.mjs exited ${server.exitCode} while starting`);
      if (await portAnswers(o.port)) { ready = true; break; }
      await sleep(150);
    }
    if (!ready) throw new Error(`site-serve.mjs did not answer on port ${o.port}`);
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    for (const { w, lang, p } of runs) {
      const phone = w <= 430;
      const page = await browser.page({ width: w, height: phone ? 844 : 900, mobile: phone, userAgent: phone ? IPHONE : null });
      const tag = `${p} ${lang} ${w}`;
      try {
        await page.go(`http://127.0.0.1:${o.port}${PAGES[p]}`);
        if (!(await waitLoaded(page))) throw new Error('the page did not load in 10 s');
        if (!(await setLang(page, lang))) {
          console.log(`PROB ${tag}: the language button did not switch to ${lang}`);
          probs++;
        }
        await sleep(600);
        const m = await page.eval(MEASURE);
        if (m.sw > m.vw) {
          console.log(`PROB ${tag}: sideways scroll, scrollWidth ${m.sw} > ${m.vw}`);
          probs++;
        }
        for (const x of m.over) {
          console.log(`PROB ${tag}: ${x.at} right=${x.right} > ${m.vw}`);
          probs++;
        }
        if (m.more) console.log(`PROB ${tag}: ${m.more} more elements stick out`);
        const base = path.join(o.out, `site-${p}-${lang}-${w}`);
        if (o.full) {
          const h = await page.eval('document.documentElement.scrollHeight');
          await shoot(page, `${base}.png`, { x: 0, y: 0, width: m.vw, height: Math.min(h, 16000) });
        } else await shoot(page, `${base}.png`);
        for (const css of o.sections) {
          const r = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(css)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: 0, y: Math.round(b.top + scrollY), width: document.documentElement.clientWidth, height: Math.max(1, Math.round(b.height)) }; })()`);
          if (!r) {
            say(`  ${tag}: no element ${css} on this page`);
            continue;
          }
          await page.eval(`document.querySelector(${JSON.stringify(css)}).scrollIntoView({ block: 'start' })`);
          await sleep(500);
          await shoot(page, `${base}-${css.replace(/[^\w-]+/g, '') || 'section'}.png`, r);
        }
        for (const e of page.errors) console.log(`page error (${tag}): ${e}`);
      } catch (e) {
        console.log(`✗ ${tag}: ${e.message}`);
        failed = true;
      } finally {
        await page.send('Page.close').catch(() => {});
        page.close();
      }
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
  }
  console.log(failed ? 'failed' : `done (${probs} PROB)`);
  process.exitCode = failed || probs ? 1 : 0;
}

// run only as a script, also when started through a link (junctions on Windows): both paths compared as real paths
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
// exit right away: an idle socket to the stopped browser kept the process waiting for about 30 s
if (startedAsScript()) {
  await main();
  process.exit(process.exitCode || 0);
}
