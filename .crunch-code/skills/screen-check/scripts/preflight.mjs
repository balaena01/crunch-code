import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const usage = `node scripts/preflight.mjs [--css-only | --dry-run] [--port 3957] [--timeout 60000] [--shot]
Check web/index.html, then a fresh mock server and cached chromium_headless_shell.
--css-only   Check local stylesheets without a browser or server.
--dry-run    Also select a cached Windows build and launch timeout (ms).
--shot       Save one PNG under CRUNCH_SCRATCH only after all checks pass.`;
const flag = { type: 'boolean' }, str = { type: 'string' };
const { values: o } = parseArgs({ options: {
  help: flag, 'css-only': flag, 'dry-run': flag, shot: flag, port: str, timeout: str
} });
const port = Number(o.port ?? 3957), timeout = Number(o.timeout ?? 60000);
let stage = 'stylesheet check';

function checkCSS() {
  const root = fs.realpathSync('web');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  let local = 0, missing = 0;
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = {};
    for (const [, key, a, b, c] of tag.matchAll(/\s(rel|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi))
      attrs[key.toLowerCase()] = a ?? b ?? c;
    if (!attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet')) continue;
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(attrs.href?.trim())) continue;
    local++;
    const href = (attrs.href || '').trim().split(/[?#]/)[0];
    try {
      const name = decodeURIComponent(href).replaceAll('\\', '/').replace(/^\//, '');
      const file = path.resolve(root, name);
      if (file.startsWith(root + path.sep) && fs.realpathSync(file).startsWith(root + path.sep)
          && fs.statSync(file).isFile()) continue;
    } catch { /* Report every invalid or missing link together. */ }
    missing++;
    console.error('missing stylesheet', safePath(href));
  }
  console.log(`stylesheets=${local} missing=${missing}`);
  return local > 0 && missing === 0;
}

function safePath(name) {
  return /^[\w./-]+$/.test(name) && !/[\w-]{32,}/.test(name) ? name : '[invalid or masked path]';
}

function probe(base) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + '/', res => {
      res.resume();
      console.log('HTTP', res.statusCode);
      if (res.statusCode === 200) resolve();
      else reject(new Error());
    });
    req.setTimeout(5000, () => req.destroy(new Error()));
    req.on('error', reject);
  });
}

async function run() {
  if (o.help) return console.log(usage);
  stage = 'invalid port or timeout';
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3939 ||
      !Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) throw Error('invalid options');
  // Use the matching runtime shipped with Python Playwright on older Node installations.
  const live = !o['css-only'] && !o['dry-run'];
  const require = createRequire(path.resolve('package.json'));
  let driver;
  if (live) {
    stage = 'Playwright (install playwright-core or Python Playwright)';
    try { driver = require.resolve('playwright-core'); } catch {}
    if (!driver || parseInt(process.versions.node) < 18) {
      const dir = execFileSync('python', ['-B', '-c',
        "import pathlib,playwright;print(pathlib.Path(playwright.__file__).parent/'driver')"],
        { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim();
      const node = path.join(dir, 'node.exe');
      if (process.execPath.toLowerCase() !== node.toLowerCase()) {
        const child = spawnSync(node, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
        process.exitCode = child.status ?? 1;
        return;
      }
      driver = path.join(dir, 'package');
    }
  }
  stage = 'stylesheet check';
  if (!checkCSS()) throw Error();
  if (o['css-only']) return;
  stage = 'chromium_headless_shell cache';
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  const bin = build => path.join(cache, build, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  const build = fs.readdirSync(cache).filter(n => /^chromium_headless_shell-\d+$/.test(n))
    .sort((a,b) => b.localeCompare(a, 'en', { numeric: true })).find(n => fs.existsSync(bin(n)));
  if (!build) throw Error();
  console.log(`build=${build} launchTimeoutMs=${timeout} port=${port}`);
  if (!live) return;
  stage = 'mock environment';
  const lib = name => import(pathToFileURL(path.resolve('scripts/lib', name + '.mjs')));
  const { featureWorld } = await lib('feature-world');
  const { startServer } = await lib('testserver');
  const { world, keep, cleanup } = featureWorld('screen-preflight');
  let browser;
  const errors = [];
  try {
    stage = 'mock server startup (use a free test port)';
    const start = () => startServer({ root: process.cwd(), world, keep, port });
    let server = await start();
    stage = 'HTTP probe';
    try { await probe(server.base); } catch (e) {
      if (e.code !== 'ECONNREFUSED') throw e;
      console.log('ECONNREFUSED: restarting own mock server once');
      await keep.stopAndWait(server.pid);
      server = await start();
    }
    stage = 'browser launch';
    browser = await require(driver).chromium.launch({ executablePath: bin(build), timeout, headless: true });
    console.log('Chrome', browser.version());
    stage = 'page load';
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('response', res => {
      if (res.status() === 404) errors.push('404 ' + res.request().resourceType() + ' ' + safePath(new URL(res.url()).pathname));
    });
    page.on('pageerror', err => {
      const where = err.stack?.match(/\/[\w./-]+\.m?js:\d+:\d+/)?.[0];
      errors.push('pageerror ' + (/^[A-Za-z]+Error$/.test(err.name) ? err.name : 'Error') + ' ' + (where || ''));
    });
    await page.route('**/*', route => new URL(route.request().url()).origin === server.base ? route.continue() : route.abort());
    const response = await page.goto(server.base + '/', { waitUntil: 'load' });
    // The app keeps a live connection open. Match shot.mjs's settling period.
    stage = 'fonts and initial render';
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForTimeout(1500);
    if (!response?.ok() || errors.length) throw Error();
    console.log('preflight OK');
    if (o.shot) {
      stage = 'screenshot';
      const name = 'preflight-' + Date.now() + '.png';
      await page.screenshot({ path: path.join(process.env.CRUNCH_SCRATCH, name) });
      console.log(name);
    }
  } finally {
    for (const error of errors) console.error(error);
    try { await browser?.close(); } finally { await cleanup(); }
  }
}

run().catch(() => {
  console.error('STOP:', stage, '(check --help)');
  process.exitCode = 1;
});
