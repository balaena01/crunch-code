// node scripts/file-view-test.mjs [port] with CRUNCH_SCRATCH set. Run the LOG file checks at phone and PC
// screen sizes. The loopback receiver must never see a request from the HTML preview.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { textChecks, gmMediaChecks } from './lib/media-checks.mjs';
import { checkDataDir } from './lib/test-paths.mjs';
import { keeper, request, startServer } from './lib/testserver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] || 3987);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== 3939, 'Choose a test port');
const scratch = process.env.CRUNCH_SCRATCH;
assert(scratch && path.isAbsolute(scratch) && fs.statSync(scratch).isDirectory(), 'Set CRUNCH_SCRATCH to a test folder');
const temp = path.join(scratch, 'file-view-temp');
fs.mkdirSync(temp, { recursive: true });
Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp, CRUNCH_BROWSER_PROFILES: path.join(scratch, 'file-view-profiles') });
const world = fs.mkdtempSync(path.join(temp, 'view-'));
const home = path.join(world, 'home');
fs.mkdirSync(home);
const dataDir = path.join(world, 'data');
const isolated = { HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: dataDir, CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_GOALS: 'off' };
const keep = keeper();
keep.dirs.add(world);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A 287-line, 59 KiB design note. The narrow table is above the long words that used to move it.
function designNote() {
  const word = 'SearchDesignItem'.repeat(7);
  const lines = [
    '# Design', '', '[Page](sample%20page.HTML)', '',
    '| Item | Value |', '| --- | --- |', '| Name | Design |', '',
    '## Heading' + word, '', '本文 Paragraph' + word, '', 'Inline `project/' + word + '.md`', '',
    'https://example.invalid/' + word, '', '- Step' + word, '  - Child' + word, '', '> Quote' + word, '',
    '| First | Document name | Before match | Match position | After match | Score | Revision | Last |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |', '| row | note | word | 10 | line | 27 | 2 | END |', '',
    '```js', 'const row = "' + word + '"; // END', '```', '',
    '```text', 'A' + ' '.repeat(90) + 'END', '```', '',
    'Math $' + 'x+'.repeat(60) + 'z$ end.', '', '![label' + word + '](https://example.invalid/photo.png)', '',
  ];
  const row = 'This section describes which columns are visible. The detail page can be read on a phone. ';
  while (lines.length < 285) lines.push(lines.length % 4 ? row.repeat(3) : '');
  lines.push('', '## Document end');
  const rest = 59 * 1024 - Buffer.byteLength(lines.join('\n'));
  lines[284] += row.repeat(Math.ceil(rest / row.length)).slice(0, rest);
  return lines.join('\n');
}

// Run inside the page. Check text geometry as well as scroll offsets so clipping does not pass.
function measureMarkdown() {
  const md = document.querySelector('.diff-panel.in .tv-md');
  const body = md.parentElement;
  const panel = body.parentElement;
  const rect = (el) => el.getBoundingClientRect();
  const bounds = rect(body);
  const [small, wide] = md.querySelectorAll('.md-table');
  const width = [body.scrollWidth, body.clientWidth, body.scrollLeft];
  const fits = [panel, body, md, small].every((box) => {
    box.scrollLeft = 120;
    return !box.scrollLeft && box.scrollWidth === box.clientWidth;
  });
  const prose = md.querySelectorAll('h3, h4, p, li, blockquote, p code, a.md-link');
  const wrapped = [...prose].every((el) => {
    if (el.querySelector('.md-math')) return true;
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].every((r) => r.left >= bounds.left - 1 && r.right <= bounds.right + 1);
  });
  const blocks = [wide, ...md.querySelectorAll('pre')];
  const reachable = blocks.every((box) => {
    box.scrollLeft = box.scrollWidth;
    const range = document.createRange();
    const last = box.querySelector('tr:last-child td:last-child, code').lastChild;
    range.setStart(last, last.length - 3);
    range.setEnd(last, last.length);
    return box.scrollLeft > 0 && getComputedStyle(box).overflowX === 'auto' &&
      range.toString() === 'END' && rect(range).right <= rect(box).right + 1 && !body.scrollLeft;
  });
  body.scrollTop = body.scrollHeight;
  const end = body.scrollTop > 0 && rect(md.lastElementChild).bottom <= bounds.bottom + 1;
  // Keep both modes scrollable for this transition only, so a browser's automatic clamping cannot mask a stale offset.
  const spacer = document.createElement('div');
  spacer.style.width = '2000px';
  body.append(spacer);
  body.scrollLeft = 89;
  const shifted = body.scrollLeft;
  panel.querySelector('[data-view="raw"]').click();
  const raw = !body.scrollLeft && !body.scrollTop && panel.querySelectorAll('.tl').length === 287;
  body.scrollLeft = 89;
  panel.querySelector('[data-view="preview"]').click();
  const reset = !body.scrollLeft && !body.scrollTop && blocks.every((box) => !box.scrollLeft);
  spacer.remove();
  return { width, fits, wrapped, reachable, end, switched: shifted === 89 && raw && reset };
}

async function checkMarkdown(page, lang, width, height, mobile) {
  await page.eval('document.fonts.ready.then(() => true)');
  for (const w of mobile ? [...new Set([320, 370, 390, width])] : [width]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height, mobile, deviceScaleFactor: 0 });
    await sleep(320);
    if (mobile) {
      // Swiping over a table that already fits must move neither the document nor the phone's pager.
      const y = await page.eval('Math.round(document.querySelector(".tv-md th").getBoundingClientRect().top + 12)');
      const touch = (type, x) => page.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y }] : [] });
      await touch('touchStart', 164);
      for (const x of [145, 120, 95, 70, 45]) await touch('touchMove', x);
      await touch('touchEnd');
      await sleep(340);
      assert(await page.eval('Math.abs(document.querySelector(".diff-panel.in").getBoundingClientRect().left) < 1'), 'The pager moved');
    }
    const { width: sizes, ...checks } = await page.eval('(' + measureMarkdown + ')()');
    const [content, visible, left] = sizes;
    const label = `${lang} ${w}px: Markdown ${content}/${visible}, scrollLeft ${left}`;
    assert.deepEqual(sizes, [visible, visible, 0], label);
    for (const [name, ok] of Object.entries(checks)) assert(ok, label + ' ' + name);
    console.log('ok   ' + label);
  }
}

let calls = 0;
const receiver = http.createServer((req, res) => {
  calls++;
  res.writeHead(204);
  res.end();
});
let browser;
try {
  const { ws, base } = await startServer({ root, world, port, keep, env: isolated });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${receiver.address().port}/blocked`;
  const modelRef = 'mock/mock-agent';
  const owner = await request(port, 'POST', '/api/sessions', { workspace: ws, modelRef });
  const { session: gm } = await request(port, 'POST', '/api/gm/start', { modelRef });
  assert(owner.id && gm.id && gm.id !== owner.id);
  const dir = path.join(dataDir, 'scratch', owner.id);
  fs.mkdirSync(dir, { recursive: true });
  const md = path.join(dir, 'design.md');
  const htm = path.join(ws, 'report.htm');
  fs.writeFileSync(md, designNote());
  fs.writeFileSync(htm, '<h1>Report</h1>\n<p>Two</p>\n<p>Three</p>');
  fs.writeFileSync(path.join(dir, 'sample page.HTML'), `<!doctype html>
    <meta http-equiv="refresh" content="0;url=${target}"><base href="${target}">
    <link rel="stylesheet" href="${target}"><style>@import "${target}";h1{color:teal;background:url(${target})}</style>
    <h1>Preview test</h1><script>parent.postMessage("unexpected","*");fetch("${target}")</script>
    <form action="${target}"><input name="remove" autofocus><input name="replaceWith"></form><iframe src="${target}"></iframe>
    <a href="${target}" target="_top">Details</a><img src="${target}" onerror="top.location=this.src">
    <svg><a href="${target}">Link</a></svg>`);
  const content = `[say] [Design](${pathToFileURL(md)}) [Lines](${pathToFileURL(htm)}#L2-L3) ` +
    `[Expired](${pathToFileURL(path.join(dir, 'removed.md'))}) [Picture](${pathToFileURL(path.join(dir, 'removed.png'))})`;
  await request(port, 'POST', `/api/sessions/${gm.id}/turn`, { content, display: { text: 'Show the design' } });
  browser = await launchBrowser({ group: true });
  assert(browser, 'A headless browser is required');
  for (const [lang, width, height, mobile] of [['ja', 344, 758, true], ['en', 390, 844, true], ['en', 1280, 800, false]]) {
    const page = await browser.page({ width, height, mobile });
    const wait = async (selector, message = '') => {
      for (let i = 0; i < 120; i++) {
        if (await page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(message)})`).catch(() => false)) return;
        await sleep(100);
      }
      throw new Error(`Timed out waiting for ${selector}`);
    };
    const click = async (selector) => {
      await wait(selector);
      await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    // Match the browser's native scale so isolated subframes and the page use the same pixel size.
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 0 });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('adhd-herness:lang','${lang}');
      localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ fx: 2 }));
    ` });
    await page.go(`${base}/#${gm.id}`);
    const design = '#transcript .msg.ai .md-file[data-path$="design.md"]';
    await wait(design);
    assert(await page.eval('document.querySelector("#transcript").scrollWidth === document.querySelector("#transcript").clientWidth'), 'LOG width');
    await click(design);
    await wait('.diff-panel.in .tv-md h4');
    await checkMarkdown(page, lang, width, height, mobile);
    await page.eval('window.previewMessage = false; window.addEventListener("message", e => { if (e.data === "unexpected") window.previewMessage = true; })');
    await click('.diff-panel .tv-md .md-file');
    await wait('.diff-panel.in .tv-html');
    await sleep(500);
    assert(await page.eval(`(() => {
      const f = document.querySelector('.tv-html');
      const r = f.getBoundingClientRect();
      return f.hasAttribute('sandbox') && !f.sandbox.length && !f.contentDocument && !window.previewMessage &&
        f.srcdoc.includes("default-src 'none'") && f.srcdoc.includes('<h1>Preview test</h1>') &&
        !/<(script|form|base|iframe|link|svg)\\b|http-equiv="refresh"|\\shref=|\\sonerror=/i.test(f.srcdoc) &&
        r.left >= -1 && r.right <= innerWidth + 1 && r.width > 200 && r.height > 120;
    })()`), 'The preview must be isolated and fit the panel');
    assert.equal(calls, 0);
    await click('.tv-mode[data-view="raw"]');
    assert(await page.eval(`!document.querySelector('.tv-html,.diff-lines script') && document.querySelector('.diff-lines').textContent.includes('<script>')`));
    await click('.diff-close');
    await sleep(350);
    await click('#transcript .msg.ai .md-file[data-path$="report.htm"]');
    await wait('.tl.hl[data-n="3"]');
    assert.equal(await page.eval('document.querySelectorAll(".tl.hl").length'), 2);
    await click('.tv-mode[data-view="preview"]');
    await wait('.tv-html');
    assert(await page.eval('document.querySelector(".tv-html").srcdoc.includes("Report")'));
    await click('.diff-close');
    await sleep(350);
    const missing = lang === 'ja' ? '期限' : 'expired';
    await click('#transcript .msg.ai .md-file[data-path$="removed.png"]');
    await wait('.lb-cap', missing);
    await click('.lb-close');
    await click('#transcript .msg.ai .md-file[data-path$="removed.md"]');
    await wait('.diff-note', missing);
    await click('.diff-close');
    await sleep(350);
    assert(await page.eval(`(async () => {
      const { DiffView } = await import('/js/diffview.js');
      const view = new DiffView({ mobile: { on: ${mobile}, cur: 2 } });
      view.openPanel('DIFF', 'test.htm');
      view.fill({ kind: 'edit', file: 'test.htm', tool: 'Edit', add: 1, del: 1, lines: ['- <h2>old</h2>', '+ <h2>new</h2>'] });
      const ok = view.$('.diff-tools').hidden && view.$('.add').textContent === '+ <h2>new</h2>' && !!view.$('.del') && !view.$('iframe,h2');
      view.close();
      view.el.remove();
      return ok;
    })()`), 'Edits to HTML must remain a text diff');
    assert.equal(page.errors.length, 0);
    await page.send('Page.close').catch(() => {});
    page.close();
    console.log(`ok   ${lang} ${width}px: GM links, static HTML, raw text, marked lines, expired files, diff`);
  }
  assert.equal(calls, 0);
  await browser.close();
  browser = null;
  // Keep the disposable home local to the mock server and the in-process route tests.
  Object.assign(process.env, isolated);
  await checkDataDir();
  const wide = await request(port, 'POST', '/api/sessions', { workspace: world, modelRef });
  assert(wide.id);
  let count = 0;
  const check = (ok, message) => {
    assert(ok, message.split(' (')[0]);
    count++;
  };
  const rawGet = (p) => new Promise((resolve, reject) => {
    http.get(base + p, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('error', reject);
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  const fixture = { check, tmp: ws, dataDir, sid: owner.id, wide: wide.id, made: [] };
  await textChecks({ ...fixture, rawGet });
  await gmMediaChecks(fixture);
  console.log(`ok   ${count} LOG text and media checks, ${calls} requests from the preview`);
} finally {
  if (browser) await browser.close();
  if (receiver.listening) await new Promise((resolve) => receiver.close(resolve));
  for (const pid of [...keep.live.keys()]) await keep.stopAndWait(pid);
  await keep.removeDir(world);
}
