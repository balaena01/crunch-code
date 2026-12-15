import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const cases = [];
for (const role of ['normal', 'gm'])
  for (const mode of ['2d', 'ultimate'])
    for (const [device, width, height] of [['pc', 1440, 900], ['phone', 390, 844]])
      for (const lang of ['ja', 'en'])
        cases.push({ id: [role, mode, device, lang].join('-'), role, ultimate: mode === 'ultimate',
          mobile: device === 'phone', width, height, lang });

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node scripts/matrix.mjs [--dry-run] [--port 3958]  # 16 Markdown screenshots and layout checks in CRUNCH_SCRATCH');
  process.exit(0);
}
const port = Number(args[args.indexOf('--port') + 1] ?? 3958);
if (args.includes('--dry-run')) {
  console.table(cases.map(({ id, width, height }) => ({ id, width, height })));
  console.log('cases=' + cases.length);
  process.exit(0);
}
if ((args.length && (args.length !== 2 || args[0] !== '--port')) ||
    !Number.isInteger(port) || port < 1024 || port > 65535 || port === 3939) throw Error('Invalid arguments or port');

async function show() {
  const { Transcript } = await import('/js/transcript.js');
  const log = new Transcript(document.querySelector('#transcript'));
  const text = ['```mermaid', 'flowchart LR', 'A[Start] --> B[Check]', 'B --> C[End]', '```'].join('\n');
  log.startAssistant('mock-agent').text(text);
  await document.fonts.ready;
  return true;
}

function measure() {
  const body = document.querySelector('#transcript');
  const graph = body.querySelector('.md-flow-graph');
  const rect = el => el?.getBoundingClientRect();
  const size = r => r?.width && r.height ? Math.round(r.width) + 'x' + Math.round(r.height) : '-';
  const p = rect(body.closest('.log-panel')), g = rect(graph);
  const failures = [];
  if (size(p) === '-' || p.left < -1 || p.right > innerWidth + 1 || p.top < -1 || p.bottom > innerHeight + 1) failures.push('panel');
  if (size(g) === '-' || g.left < p.left - 1 || g.right > p.right + 1 || g.top < p.top - 1 || g.bottom > p.bottom + 1) failures.push('graph');
  // The LOG follows the latest reply, so a vertical offset is expected.
  if (body.scrollLeft || graph?.scrollLeft || graph?.scrollTop || scrollX || body.scrollWidth > body.clientWidth + 1) failures.push('scroll');
  const xy = el => el ? el.scrollLeft + ',' + el.scrollTop : '-';
  return { panel: size(p), graph: size(g), bodyXY: xy(body), graphXY: xy(graph), failure: failures.join('+') };
}

async function inspect(browser, base, sid, c, out) {
  const row = { id: c.id, panel: '-', graph: '-', bodyXY: '-', graphXY: '-', failure: '' };
  let page, stage = 'page';
  try {
    page = await browser.page(c);
    const prefs = { 'adhd-herness:settings:v1': JSON.stringify({ ultimate: c.ultimate }), 'adhd-herness:lang': c.lang };
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'Object.assign(localStorage,' + JSON.stringify(prefs) + ')' });
    stage = 'session';
    await page.go(base + '/#' + sid);
    const ready = `(async () => document.readyState === 'complete' &&
      document.documentElement.lang === '${c.lang}' &&
      document.documentElement.classList.contains('is-mobile') === ${c.mobile} &&
      !!document.querySelector('#ult-room') === ${c.ultimate} &&
      (await import('/js/app-state.js')).focusId === ${JSON.stringify(sid)})()`;
    const end = Date.now() + 12000;
    while (!await page.eval(ready).catch(() => false)) {
      if (Date.now() > end) throw Error();
      await sleep(150);
    }
    stage = 'log';
    await page.eval('(' + show + ')()');
    await sleep(750);
    stage = 'measure';
    Object.assign(row, await page.eval('(' + measure + ')()'));
  } catch (e) { row.failure = stage + '/' + e.name; }
  finally {
    if (page) {
      try { await page.shot(path.join(out, c.id + '.png')); }
      catch { row.failure = [row.failure, 'png'].filter(Boolean).join('+'); }
      page.close();
    }
  }
  return row;
}

const scratch = process.env.CRUNCH_SCRATCH;
if (!path.isAbsolute(scratch || '')) throw Error('Set CRUNCH_SCRATCH');
const root = fs.realpathSync(scratch);
if (process.env.LOCALAPPDATA && !process.env.CHROME_PATH && !process.env.BROWSER_PATH) {
  const cache = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  for (const build of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : []) {
    const bin = path.join(cache, build, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    if (/^chromium_headless_shell-\d+$/.test(build) && fs.existsSync(bin)) {
      process.env.CHROME_PATH = bin;
      break;
    }
  }
}
const lib = name => import(pathToFileURL(path.resolve('scripts/lib', name + '.mjs')));
const { featureWorld } = await lib('feature-world');
const { startServer, request } = await lib('testserver');
const { launchBrowser, profilesRoot } = await lib('cdp');
const prefix = 'screen-matrix-profile-';
function clean(phase) {
  const left = [];
  for (const file of fs.readdirSync(root, { withFileTypes: true })) {
    if (!file.isDirectory() || !/^screen-matrix-profile-[a-zA-Z0-9]{6}$/.test(file.name)) continue;
    const folder = path.join(root, file.name);
    try {
      if (fs.realpathSync(folder) !== folder || !fs.existsSync(path.join(folder, '.closed'))) throw Error();
      fs.rmSync(folder, { recursive: true, force: true });
    } catch { left.push(file.name); }
  }
  console.log(phase + ' profiles left=' + left.length, ...left);
  if (phase === 'after' && left.length) process.exitCode = 1;
}

clean('before');
const out = fs.mkdtempSync(path.join(root, 'screen-matrix-'));
console.log('output=' + path.basename(out));
const { world, keep, cleanup } = featureWorld('crunch-matrix', root);
let browser, profiles, stage = 'server';
const rows = [];
try {
  const { base, ws } = await startServer({ root: process.cwd(), world, port, keep });
  stage = 'sessions';
  const normal = await request(port, 'POST', '/api/sessions', { workspace: ws });
  const gm = await request(port, 'POST', '/api/gm/start', { modelRef: 'mock/mock-agent', permission: 'edit' });
  const ids = { normal: normal.id, gm: gm.session?.id };
  stage = 'browser';
  profiles = fs.mkdtempSync(path.join(root, prefix));
  if (profilesRoot(profiles) !== profiles) throw Error();
  browser = await launchBrowser({ profiles, group: true });
  for (const c of cases) {
    rows.push(ids[c.role] ? await inspect(browser, base, ids[c.role], c, out) : { id: c.id, failure: 'session' });
  }
} catch {
  console.error('Stopped at ' + stage);
  process.exitCode = 1;
} finally {
  try {
    if (browser) {
      await browser.close();
      if (!fs.readdirSync(profiles, { recursive: true }).some(f => /^\d+\.lock$/.test(path.basename(f))))
        fs.writeFileSync(path.join(profiles, '.closed'), '');
    }
  } catch { process.exitCode = 1; }
  await cleanup().catch(() => { console.error('Test folder cleanup failed'); process.exitCode = 1; });
  clean('after');
}
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(rows, null, 2));
const failed = rows.filter(r => r.failure);
if (rows.length > failed.length) console.table(rows.filter(r => !r.failure));
console.log('cases=' + rows.length + ' failed=' + failed.length);
if (failed.length) {
  console.table(failed);
  process.exitCode = 1;
}
