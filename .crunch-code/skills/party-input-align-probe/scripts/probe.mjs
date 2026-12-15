import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const [mode, arg = '3957'] = process.argv.slice(2);
const port = Number(arg);
const phases = { first: 'raid', switch: 'swarm', clear: null, again: 'raid', queue: 'raid' };
if (mode === '--help') {
  console.log('node scripts/probe.mjs before|after|--dry-run [port]   Node 22+, Chrome/Edge, CRUNCH_SCRATCH');
  console.log('ja en: GM + first switch clear again queue. PNG, results.json and before -> after table.');
  process.exit(0);
}
if (!['before','after','--dry-run'].includes(mode) || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 3939)
  throw Error('Invalid mode or test port');
const native = typeof WebSocket === 'function';
if (!native && !fs.readFileSync('scripts/lib/cdp.mjs','utf8').includes('Sec-WebSocket-Key'))
  throw Error('Use Node 22+ with WebSocket enabled');
console.log('WebSocket:', native ? 'native available' : 'using scripts/lib/cdp.mjs transport');
const scratch = process.env.CRUNCH_SCRATCH;
if (!scratch || !path.isAbsolute(scratch)) throw Error('Set CRUNCH_SCRATCH');
const lib = name => import(pathToFileURL(path.resolve('scripts/lib', name + '.mjs')));
const { featureWorld } = await lib('feature-world');
const { request, startServer } = await lib('testserver');
const { findBrowser, launchBrowser } = await lib('cdp');
if (process.env.LOCALAPPDATA && !process.env.CHROME_PATH && !process.env.BROWSER_PATH) {
  const cache = path.join(process.env.LOCALAPPDATA,'ms-playwright');
  for (const build of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : []) {
    const bin = path.join(cache,build,'chrome-headless-shell-win64','chrome-headless-shell.exe');
    if (/^chromium_headless_shell-\d+$/.test(build) && fs.existsSync(bin)) {
      process.env.CHROME_PATH = bin;
      break;
    }
  }
}
if (!findBrowser()) throw Error('Chrome or Edge required');

function ink(a, b, rect) {
  const { x, y, width, height } = rect;
  let top = Infinity, bottom = -1, count = 0;
  for (let j = Math.max(0, Math.floor(y)); j < Math.min(a.height, y + height); j++)
    for (let i = Math.max(0, Math.floor(x)); i < Math.min(a.width, x + width); i++) {
      const k = (j * a.width + i) * 4;
      if (![0,1,2].some(c => Math.abs(a.data[k+c] - b.data[k+c]) >= 24)) continue;
      count++;
      top = Math.min(top, j);
      bottom = Math.max(bottom, j);
    }
  return count ? { top, bottom, count, center: (top + bottom + 1) / 2 } : null;
}
if (mode === '--dry-run') {
  const a = { width: 2, height: 3, data: new Uint8Array(24) };
  const b = { data: a.data.slice() };
  b.data[0] = 255; b.data[12] = 24; b.data[16] = 23;
  const test = ink(a, b, { x: 0, y: 1, width: 2, height: 2 });
  if (test?.center !== 1.5 || test.count !== 1) throw Error('Ink test failed');
  console.log('WebSocket + browser found. Ink test OK. ja en:', ...Object.keys(phases));
  process.exit(0);
}

// Use the live transcript so paintCrewSoon exercises the app's show/hide and spacing logic.
async function attach(page) {
  const proto = await page.send('Runtime.evaluate', {
    expression: "import('/js/transcript.js').then(m => m.Transcript.prototype)", awaitPromise: true
  });
  const list = await page.send('Runtime.queryObjects', { prototypeObjectId: proto.result.result.objectId });
  await page.send('Runtime.callFunctionOn', { objectId: list.result.objects.objectId,
    functionDeclaration: 'function(){window.probeLog=this.find(t=>t.root===document.querySelector("#transcript"))}' });
  if (!await page.eval('!!window.probeLog')) throw Error('Transcript');
}

async function render(kind, queue, session) {
  const ui = await import('/js/party-ui.js');
  const input = document.querySelector('#input');
  input.value = document.documentElement.lang === 'ja' ? '入力テスト Ag' : 'Input test Ag';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.blur();
  if (kind !== 'gm') {
    const view = window.probeLog.view || window.probeLog.startAssistant('mock-agent');
    view.crew = kind && { kind, members: new Map([['1', { id:'1', status:'running' }]]) };
    ui.paintCrewSoon();
  }
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  await frame();
  const box = el => el?.getBoundingClientRect().toJSON();
  let initial;
  if (queue) {
    ui.updateOrchChip({ ...session, queue: [{ id:'1', text:'Test Ag' }] });
    const b = document.querySelector('.ql-head b');
    const range = document.createRange();
    range.selectNodeContents(b.firstChild);
    if (b.firstChild.nodeType === 3) range.setEnd(b.firstChild, 1);
    initial = { type: b.querySelector('svg') ? 'svg' : 'text', mark: box(range), input: box(input), head: box(b) };
  }
  await document.fonts.ready;
  await frame(); await frame();
  const crew = document.querySelector('#crew-line:not([hidden])');
  const label = queue ? document.querySelector('.ql-head b') : crew?.querySelector('span');
  const mark = (queue ? label : crew)?.querySelector('svg');
  const text = box(label);
  if (queue && mark) {
    const right = text.right;
    text.left = text.x = box(mark).right;
    text.width = right - text.x;
  }
  return { initial, input: box(input), crew: box(crew), mark: box(mark), text,
    kind: crew?.dataset.key?.split('|')[0] || null,
    css: [...document.querySelectorAll('link[rel=stylesheet]')].filter(l => !l.sheet).length,
    missing: performance.getEntriesByType('resource').filter(r => r.responseStatus >= 400).length };
}

const baseline = path.join(scratch, 'party-align-before.json');
const old = mode === 'after' ? JSON.parse(fs.readFileSync(baseline,'utf8')) : [];
const out = fs.mkdtempSync(path.join(scratch, 'party-' + mode + '-'));
console.log('Output:', path.basename(out));
const { world, keep, cleanup } = featureWorld('party-probe', scratch);
let browser, page, stage = 'server';
const rows = [];
try {
  const { decodePNG } = await lib('png');
  const { ws, base } = await startServer({ root: process.cwd(), port, world, keep });
  stage = 'mock sessions';
  const normal = await request(port, 'POST', '/api/sessions', { workspace: ws, modelRef: 'mock/mock-agent' });
  const gm = await request(port, 'POST', '/api/gm/start', { modelRef:'mock/mock-agent', permission:'edit' }).catch(() => null);
  let gmId = gm?.session?.id;
  for (let i = 0; !gmId && i < 30; i++) {
    await sleep(500);
    gmId = (await request(port,'GET','/api/sessions')).sessions?.find(s => s.kind === 'gm')?.id;
  }
  if (!gmId || !normal.id) throw Error('Sessions');
  stage = 'browser';
  browser = await launchBrowser({ group:true });
  const capture = async () => Buffer.from((await page.send('Page.captureScreenshot',{ format:'png' })).result.data,'base64');
  for (const lang of ['ja','en']) for (const id of [gmId, normal.id]) {
    const isGM = id === gmId;
    stage = lang + (isGM ? ' GM ready' : ' PARTY ready');
    page = await browser.page({ logs:true });
    stage += ' navigation';
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source:
      "localStorage.setItem('adhd-herness:lang','" + lang + "');localStorage.setItem('adhd-herness:settings:v1','{\"ultimate\":false}')" });
    await page.go(base + '/#' + id);
    const ready = "(async()=>document.readyState==='complete' && document.documentElement.lang==='" + lang +
      "' && (await import('/js/app-state.js')).focusId===" + JSON.stringify(id) + " && document.querySelector('#input')?.offsetHeight>0)()";
    stage += ' focus';
    const until = Date.now()+30000;
    while (!await page.eval(ready).catch(()=>false)) {
      if (Date.now()>until) throw Error('Timeout');
      await sleep(200);
    }
    await sleep(500);
    if (!isGM) { stage = 'attach'; await attach(page); }
    for (const [name,kind] of Object.entries(isGM ? { gm:'gm' } : phases)) {
      const key = lang + '-' + name;
      stage = key + ' render';
      const dom = await page.eval('(' + render + ')(...' + JSON.stringify([kind,name==='queue',normal]) + ')');
      stage = key + ' pixels';
      const png = await capture();
      fs.writeFileSync(path.join(out,key+'.png'),png);
      await page.eval(`document.head.appendChild(Object.assign(document.createElement('style'),{id:'mask-ink',
        textContent:'#input{-webkit-text-fill-color:transparent!important;text-shadow:none!important} #crew-line>*,.ql-head b{visibility:hidden!important}'}));true`);
      const a = decodePNG(png), b = decodePNG(await capture());
      await page.eval("document.getElementById('mask-ink').remove()");
      const scan = rect => rect && ink(a,b,rect);
      const input = scan(dom.input), mark = scan(dom.mark), text = scan(dom.text);
      const valid = !!input && (isGM || (dom.kind === kind && (!kind || !!(mark && text))));
      const center = r => r.y + r.height / 2;
      const markShift = dom.initial && dom.mark ? center(dom.mark)-center(dom.initial.mark) : null;
      rows.push({ key, dom, input, mark, text, valid,
        inputY:dom.input.y, inset:input && input.top-dom.input.y,
        delta:mark && text ? mark.center-text.center : null,
        markShift, swap:dom.initial ? dom.input.y-dom.initial.input.y : null,
        errors:page.errors.length, logs:page.consoleErrors.length });
    }
    page.close();
    page = null;
  }
} catch (e) {
  console.error('Stopped at',stage,e.name, e.code || '', page?.errors.length, page?.consoleErrors.length);
  if (page) console.error(await page.eval(`[document.readyState,document.documentElement.lang,document.querySelector('#input')?.offsetHeight,!!location.hash,typeof window.probeLog]`).catch(()=>[]));
  process.exitCode = 1;
} finally {
  page?.close();
  await browser?.close().catch(()=>{ process.exitCode=1; });
  await cleanup().catch(()=>{ console.error('Cleanup failed'); process.exitCode=1; });
  const json = JSON.stringify(rows,null,2);
  fs.writeFileSync(path.join(out,'results.json'),json);
  console.table(rows.map(r => {
    const prev = old.find(p => p.key === r.key);
    const pair = k => (prev ? (prev[k] ?? '-')+' -> ' : '')+(r[k] ?? '-');
    return { state:r.key, inputY:pair('inputY'), inkTop:pair('inset'), iconDy:pair('delta'),
      markY:pair('markShift'), queueY:pair('swap'), css:r.dom.css, http:r.dom.missing, logs:r.logs, errors:r.errors, valid:r.valid };
  }));
  if (rows.some(r=>!r.valid || r.errors)) process.exitCode=1;
  if (!process.exitCode && mode==='before') fs.writeFileSync(baseline,json);
}
