// node scripts/gm-enter-ui-test.mjs [port] with CRUNCH_SCRATCH set. Only mock turns.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { DAILY_PORT, request, startServer } from './lib/testserver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] || 4196);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== DAILY_PORT);
const browserEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const { world, keep, cleanup } = featureWorld('gm-enter');
const api = (method, url, body) => request(port, method, url, body);
let browser;
try {
  const { base, ws } = await startServer({ root, world, port, keep, env: { CRUNCH_MOCK_SPEED: '30' } });
  const modelRef = 'mock/mock-agent';
  const gm = (await api('POST', '/api/gm/start', { modelRef })).session;
  const child = await api('POST', '/api/sessions', { modelRef, workspace: ws, permission: 'read', title: 'Example' });
  await api('PATCH', `/api/sessions/${child.id}`, { gmWatched: true });
  // Edge needs the Windows environment to launch. Its profile still lives in the isolated test folder.
  if (process.platform === 'win32') {
    for (const [key, value] of Object.entries(browserEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  browser = await launchBrowser({ group: true });
  assert(browser, 'Chrome or Edge required');
  for (const [lang, ultimate] of [['ja', false], ['en', true]]) {
    const ctx = await browser.createContext();
    const page = await browser.page({ width: 1280, height: 800, contextId: ctx.id });
    const run = (code) => page.eval(code);
    const wait = async (code, label) => {
      for (let i = 0; i < 150; i++) {
        if (await run(code).catch(() => false)) return;
        await sleep(60);
      }
      assert.fail('Timed out waiting for ' + label);
    };
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('adhd-herness:lang', '${lang}');
      localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ muted: true, fx: 2, ultimate: ${ultimate} }));
    ` });
    await page.go(`${base}/#${gm.id}`);
    await wait('document.querySelector("#todo .gm-observe")', 'GM');
    if (ultimate) await wait('document.documentElement.dataset.tavern === "log"', 'ULTIMATE');
    await run(`(() => {
      const send = window.fetch;
      window.calls = [];
      window.fetch = async (url, options) => {
        const match = /^[/]api[/]sessions[/]([^/]+)[/](turn|queue|steer)$/.exec(url);
        if (match && options?.method === 'POST') {
          calls.push([match[1], match[2]]);
          if (window.rejectNext) {
            window.rejectNext = false;
            return Response.json({ error: 'Mock rejection' }, { status: 409 });
          }
        }
        return send(url, options);
      };
      window.enter = (options = {}) => input.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', ctrlKey: true, ...options
      }));
    })()`);
    const busy = 'document.querySelector("#btn-steer:not([hidden])")';
    const idle = '!document.body.classList.contains("busy")';
    await run('input.focus(); input.value = "steer-wait"; enter()');
    await wait(busy + ' && input.placeholder.includes("GM")', 'GM shortcut');
    assert(await run('!document.querySelector("#btn-send small") && document.querySelector("#btn-steer").title.includes("Ctrl+Enter")'));
    await run(`input.value = 'now'; enter({isComposing:true}); enter({keyCode:229}); enter({repeat:true}); enter({ctrlKey:false}); enter({ctrlKey:false,shiftKey:true})`);
    assert.equal(await run('input.value'), 'now');
    await run('enter()');
    await wait(idle, 'GM reply');
    assert.deepEqual(await run('calls'), [[gm.id, 'turn'], [gm.id, 'steer']]);
    const detail = await api('GET', `/api/sessions/${gm.id}`);
    assert(detail.turns.at(-1).events.some(e => e.type === 'steer'));
    assert(!detail.queue?.length);
    console.log('PASS', lang, ultimate ? 'ULTIMATE' : '2D', 'idle send, IME, repeat, GM steer once without queue');
    if (!ultimate) {
      await run(`input.value = '[ask]'; enter()`);
      await wait('input.placeholder.includes("カード") && document.querySelector("#btn-send").title.includes("カード")', 'question');
      await run(`input.value = 'answer'; enter()`);
      await wait(idle, 'question answer');
      assert.deepEqual(await run('calls.splice(2)'), [[gm.id, 'turn'], [gm.id, 'steer']]);
      await run(`input.value = 'steer-wait'; enter()`);
      await wait(busy, 'second GM turn');
      await run(`input.readOnly = true; input.value = 'locked'; enter(); input.readOnly = false`);
      assert.equal(await run('input.value'), 'locked');
      await run(`window.rejectNext = true; input.value = 'retry'; enter()`);
      await wait('input.value === "retry" && !window.rejectNext', 'restored draft');
      await run(`window.rejectNext = true; document.querySelector('#btn-send').click()`);
      await wait('input.value === "retry" && !window.rejectNext', 'queue button');
      await run('enter({shiftKey:true})');
      await wait(idle, 'GM shift reply');
      assert.deepEqual(await run('calls.slice(2)'), ['turn','steer','queue','steer'].map(mode => [gm.id, mode]));
      await run(`document.querySelector('.stab[data-id="${child.id}"]').click()`);
      await wait(`location.hash === '#${child.id}' && document.querySelector('#transcript .msg') && !input.value`, 'watched session');
      await run(`input.value = 'steer-wait'; enter()`);
      await wait(busy + ' && document.querySelector("#btn-send small")', 'ordinary shortcut');
      await run(`input.value = '[say] later'; enter()`);
      await wait('document.querySelector(".ql-row")', 'ordinary queue');
      await run(`document.querySelector('.ql-row [data-act="edit"]').click();
        input.value = 'finish';
        document.querySelector('.ql-edit').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))`);
      await wait('!document.querySelector(".ql-edit")', 'queue edit');
      assert.equal(await run('input.value'), 'finish');
      await run(`document.querySelector('#btn-steer').click()`);
      await wait(idle, 'ordinary reply');
      assert.deepEqual(await run('calls.slice(6)'), ['turn','queue','steer'].map(mode => [child.id, mode]));
      console.log('PASS question, read-only, failed draft, QUEUE button, Ctrl+Shift+Enter, watched session queue, queue edit and TELL NOW button');
    }
    assert.equal(page.errors.length + page.consoleErrors.length, 0);
    page.close();
    await ctx.dispose();
  }
} finally {
  if (browser) await browser.close();
  await cleanup();
}
