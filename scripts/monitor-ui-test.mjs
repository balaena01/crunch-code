// node scripts/monitor-ui-test.mjs [port] [--shots] [--layout] [layout prefix] with CRUNCH_SCRATCH.
// --layout uses the alternate languages and skips the detailed stream checks.
// Local mock and temporary data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { DAILY_PORT, request, startServer } from './lib/testserver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] || 4176);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== DAILY_PORT);
const shots = process.argv.includes('--shots');
const layoutOnly = process.argv.includes('--layout');
const prefix = process.argv.slice(3).find((arg) => !arg.startsWith('--'));
const scratch = process.env.CRUNCH_SCRATCH;
const userProfile = process.env.USERPROFILE;
const { world, keep, cleanup } = featureWorld('monitor');
async function api(method, route, body) {
  try {
    return await request(port, method, route, body);
  } catch (error) {
    // A software-rendered tavern can stall a local read. Never repeat a mutation.
    if (method !== 'GET' || error.message !== 'timeout') throw error;
    return request(port, method, route);
  }
}
const prompt = (id, content, text) => api('POST', `/api/sessions/${id}/turn`, { content, display: { text } });
async function until(check, label, interval = 80) {
  for (let i = 0; i < 160; i++) {
    const result = await check();
    if (result) return result;
    await sleep(interval);
  }
  assert.fail('Timed out waiting for ' + label);
}
const done = (id) => until(async () => {
  const detail = await api('GET', `/api/sessions/${id}`);
  return !detail.run && detail.turns?.length;
}, 'mock turn', 320);

// Only the host readings are synthetic in the page. Text is streamed by the local mock.
function fixtures(lang, ultimate, renderRoom) {
  localStorage.setItem('adhd-herness:lang', lang);
  localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ muted: true, fx: 2, cutin: false, lowFlash: true, alertToast: false, ultimate }));
  // Use the built-in flat tavern in the lightweight layout suite. Screenshots use the normal renderer.
  if (ultimate && !renderRoom) {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : context.call(this, type, ...args);
    };
  }
  const fetchReal = window.fetch;
  const gib = 1024 ** 3;
  const data = {
    cpuPercent: 36.8, gpuPercent: 62, gpuMultiple: ultimate ? 1 : 0, vramUsed: 4.5 * gib, vramTotal: 12 * gib,
    memoryUsed: 19.5 * gib, memoryTotal: 32 * gib, diskFree: 348 * gib, diskTotal: 952 * gib,
  };
  window.fixture = { calls: 0, aborted: 0, mode: 'normal' };
  window.fetch = async (url, options) => {
    if (url === '/api/events' && !ultimate && innerWidth > 600) {
      const source = await fetchReal(url, options);
      const pipe = new TransformStream({
        start(controller) {
          fixture.empty = () => controller.enqueue(new TextEncoder().encode('data: {"type":"sessions","sessions":[]}\n\n'));
        },
      });
      return new Response(source.body.pipeThrough(pipe), { headers: source.headers });
    }
    if (fixture.slowId && String(url).startsWith('/api/sessions/' + fixture.slowId + '?last=')) {
      fixture.slowId = null;
      await new Promise((resolve) => { fixture.releaseDetail = resolve; });
    }
    if (url !== '/api/monitor') return fetchReal(url, options);
    fixture.calls++;
    const response = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    if (fixture.mode === 'delay') {
      fixture.mode = 'normal';
      options.signal.addEventListener('abort', () => fixture.aborted++);
      return new Promise((resolve) => { fixture.release = () => resolve(response({ ...data, cpuPercent: 99, gpuPercent: 99 })); });
    }
    if (fixture.mode === 'fail') throw Error('fixture unavailable');
    return response({ ...data, ...fixture.override });
  };
}

// Use the page's real stream reader. The first warning predates the subscription.
// The next two arrive during reconnection, and the last while a different session is open.
function interruptedTurn(id) {
  const normal = window.fetch;
  const route = '/api/sessions/' + id;
  const run = { turnId: 'notice-test', startedAt: Date.now(), display: { text: 'Check work' } };
  const events = [
    { type: 'swarm.mergefail', agent: 'old', task: 1, why: 'old warning' },
    { type: 'orch.dispatch.end', outcome: 'timeout', taskId: 'sample', dispatchId: 'test' },
    { type: 'swarm.mergefail', agent: 'B', task: 2, why: 'fixture conflict' },
    { type: 'swarm.mergefail', agent: 'B', task: 2, why: 'fixture conflict' },
    { type: 'orch.merge', status: 'denied' },
    { type: 'workflow.update', memberId: '@merge', phaseId: 'MERGE', status: 'failed', note: 'denied' },
    { type: 'context', instructions: { status: 'updated', files: [{}] }, tokens: 18 },
    { type: 'orch.merge', status: 'failed' },
    { type: 'workflow.update', memberId: '@merge', phaseId: 'MERGE', status: 'failed', note: 'failed' },
  ].map((e, seq) => ({ ...e, seq, t: run.startedAt + seq }));
  fixture.restore = () => { window.fetch = normal; };
  window.fetch = async (url, options) => {
    if (typeof url !== 'string') return normal(url, options);
    if (url.startsWith(route + '?last=')) {
      const data = await (await normal(url, options)).json();
      if (fixture.completed) {
        data.turns = [{ ...run, id: run.turnId, events, outcome: 'error', endedAt: Date.now() }];
      } else data.run = run;
      return Response.json(data);
    }
    if (!url.startsWith(route + '/stream?')) return normal(url, options);
    const from = Number(new URL(url, location.href).searchParams.get('from'));
    return new Response(new ReadableStream({
      start(controller) {
        const send = (event) => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
        for (const event of events.slice(from, from === 0 ? 1 : -2)) send(event);
        send({ type: 'stream.live', turnId: run.turnId });
        if (!from) fixture.disconnect = () => controller.close();
        else options.signal.addEventListener('abort', () => controller.close(), { once: true });
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
}

const monitor = '#monitor-tab';
const todo = '#todo-tab';
const layouts = [
  ['ja', 1280, 800, false], ['en', 344, 758, false],
  ['en', 1280, 800, true], ['ja', 390, 844, true],
];
let browser;
try {
  const { base, ws } = await startServer({ root, world, port, keep, env: { CRUNCH_MOCK_SPEED: '1' } });
  const host = () => api('GET', '/api/monitor');
  const first = await host();
  const safe = (s) => Object.entries(s).every(([key, value]) =>
    ['cpuPercent', 'cpuPending', 'memoryTotal', 'memoryUsed', 'diskTotal', 'diskFree',
      'gpuPercent', 'gpuDenied', 'gpuUnsupported', 'gpuMultiple', 'vramUsed', 'vramTotal'].includes(key)
    && (value === null || Number.isFinite(value)));
  assert(safe(first) && first.memoryTotal > 0 && first.memoryUsed >= 0 && first.memoryUsed <= first.memoryTotal);
  assert(first.cpuPending === 1 && first.cpuPercent === null);
  assert(first.gpuPercent === null || (first.gpuPercent >= 0 && first.gpuPercent <= 100));
  assert(first.vramUsed === null ? first.vramTotal === null :
    first.gpuPercent != null && first.vramTotal > 0 && first.vramUsed >= 0 && first.vramUsed <= first.vramTotal);
  console.log('PASS numeric GPU response, usage available', first.gpuPercent != null, 'VRAM available', first.vramTotal != null);
  const modelRef = 'mock/mock-agent';
  const create = (title) => api('POST', '/api/sessions', { title, modelRef, workspace: ws, permission: 'read' });
  const linked = await create('Check log');
  const other = await create('Map colors');
  const gm = (await api('POST', '/api/gm/start', { modelRef })).session;
  await prompt(gm.id, `[gm-todo-add] kind=later text="Confirm dates" session=#${linked.seq}`, 'Confirm dates');
  await done(gm.id);
  await api('PATCH', `/api/sessions/${linked.id}`, { gmWatched: true });
  const before = (await api('GET', '/api/gm/todo')).todo;
  assert.equal(before.length, 1);

  // Keep the server home isolated. Windows browsers need the normal profile environment,
  // with a separate user data directory under CRUNCH_SCRATCH.
  if (userProfile) process.env.USERPROFILE = userProfile;
  browser = await launchBrowser({ group: true, profiles: path.join(scratch, 'mon-profiles') });
  assert(browser, 'Chrome or Edge required');
  for (const [language, width, height, ultimate] of layouts) {
    const lang = layoutOnly ? (language === 'ja' ? 'en' : 'ja') : language;
    const mobile = width < 600;
    const detailed = !layoutOnly && !ultimate && !mobile;
    const checkTurn = !ultimate && !mobile && (detailed || shots);
    const label = `${ultimate ? 'ultimate' : '2d'}-${mobile ? 'phone' : 'pc'}-${lang}`;
    if (prefix && !label.startsWith(prefix)) continue;
    const current = await create(lang === 'ja' ? '画面の調整' : 'Layout review');
    const ctx = await browser.createContext();
    const page = await browser.page({ width, height, mobile, contextId: ctx.id });
    const run = (code) => page.eval(code);
    async function capture(name, panelOnly = false) {
      const region = panelOnly ? 'document.querySelector(".quest-panel")' : 'document.body';
      assert(await run(`!${region}.innerText.toLowerCase().includes("users" + String.fromCharCode(92))`));
      const file = path.join(scratch, 'monitor-' + name + '.png');
      if (!panelOnly) return page.shot(file);
      // The GM chat can include the temporary workspace. Only capture the checks and their tabs.
      const clip = await run(`(() => {
        const r = ${region}.getBoundingClientRect();
        const top = document.querySelector('#qtabs').getBoundingClientRect().top - 3;
        return { x: r.left, y: top, width: r.width, height: r.bottom - top, scale: 2 };
      })()`);
      const shot = await page.send('Page.captureScreenshot', { format: 'png', clip });
      fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
    }
    const wait = (code) => until(() => run(code).catch(() => false), code);
    const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const visible = (selector) => `(() => {
      const el = document.querySelector('${selector}');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return !!(r.width && r.height && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)));
    })()`;
    async function tap(selector) {
      await run(`document.querySelector('${selector}').scrollIntoView({block:'nearest', inline:'nearest'})`);
      await wait(visible(selector));
      // The tavern's phone tabs move as the page slides in or a notice closes.
      // Hit-test the final coordinates after two frames, even on a slow renderer.
      const point = await wait(`(async () => {
        const el = document.querySelector('${selector}');
        const initial = el.getBoundingClientRect();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = el.getBoundingClientRect();
        if (r.x !== initial.x || r.y !== initial.y || !el.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2))) return false;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (mobile) {
        // Chrome can use the first tap after a swipe to stop the scroll and send no click at all (touchend arrives,
        // nothing prevented it). Watch for the browser's click before any page handler (window, capture) and touch
        // again only when none came, so a delivered tap is never repeated.
        await run(`(() => {
          window.tapClicked = false;
          if (window.tapWatch) removeEventListener('click', window.tapWatch, true);
          window.tapWatch = (e) => { if (e.target.closest && e.target.closest('${selector}')) window.tapClicked = true; };
          addEventListener('click', window.tapWatch, true);
        })()`);
        for (let attempt = 0; attempt < 3; attempt++) {
          await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          // A one-frame synthetic touch after a swipe can end without a browser click.
          await sleep(65);
          await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          for (let i = 0; i < 8 && !await run('window.tapClicked'); i++) await sleep(50);
          if (await run('window.tapClicked')) break;
        }
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
        }
      }
    }
    const key = async (key) => {
      for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code: key });
    };
    const switchTo = async (id) => {
      const tab = JSON.stringify(id === gm.id ? '.gmaster-tab' : `.stab[data-id="${id}"]`);
      // On a phone, a session picked in the menu turns the pager to the LOG 60 ms later (web/js/mobile.js). Wait in the
      // page past that timer, registered first, so a following goPage(2) is not undone on a slow renderer (Windows CI).
      if (mobile) await run(`(async () => { document.querySelector(${tab}).click(); await new Promise((r) => setTimeout(r, 100)); })()`);
      else await click(JSON.parse(tab));
      await wait(`location.hash === '#${id}' && document.querySelector('#transcript .msg')`);
    };
    async function switchInTavern(id) {
      if (mobile) {
        await tap('.ult-todo-nav [data-action=returnLog]');
        await wait('document.documentElement.dataset.tavern === "log"');
        await sleep(280);
      }
      await tap('.ult-current');
      await wait('document.querySelector("#ult-quick:not([hidden])")');
      const target = `.ult-choice[data-session-id="${id}"] .ult-pick`;
      await wait(`!!document.querySelector('${target}')`);
      await tap(target);
      await wait(`location.hash === '#${id}'`);
      await openProgress();
      await showMonitor();
    }
    async function swipe() {
      // The GM transcript can contain buttons or code blocks that intentionally keep their own gestures.
      await wait(visible('.ult-current'));
      const { x, y } = await run(`(() => {
        const r = document.querySelector('.ult-current').getBoundingClientRect();
        return { x: r.left + r.width * .8, y: r.top + r.height / 2 };
      })()`);
      for (const dx of [0, 0.1, 0.25, 0.4, 0.52]) {
        await page.send('Input.dispatchTouchEvent', { type: dx ? 'touchMove' : 'touchStart', touchPoints: [{ x: x - width * dx, y }] });
        await sleep(35);
      }
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    async function openProgress() {
      if (ultimate && mobile) {
        await wait('document.documentElement.dataset.tavern === "log"');
        assert(await run('!document.querySelector("#ult-ui .ult-top").getClientRects().length'), 'no top menu over phone LOG');
        await sleep(350);
        await swipe();
        await wait('document.querySelector(".ult-todo-page") && !document.querySelector("#todo").hidden');
        await wait('document.documentElement.dataset.tavern === "todo" && !document.querySelector("#ult-ui .ult-top").getClientRects().length');
      } else if (ultimate) {
        if (!await run('document.documentElement.hasAttribute("data-tavern-status")')) await tap('#ult-ui [data-action=status]');
      } else if (mobile) await run('document.querySelector("#m-pager").goPage(2)');
      await sleep(380);
      await wait(visible(monitor));
      await wait(visible(todo));
    }
    async function showMonitor() {
      if (await run('document.querySelector("#quest").hidden')) {
        await tap(monitor);
      }
      await wait('!document.querySelector("#quest").hidden && document.querySelector("#monitor-tab").getAttribute("aria-selected") === "true"');
      await wait('document.querySelector("[data-gauge=cpu] b").textContent === "36.8%"');
    }
    const state = (name) => wait(`document.querySelector('.mon-output').dataset.state === '${name}'`);
    // idle and its 0 read in the same evaluation, then again after the next sample (1 s): the reading stays 0 after a
    // turn ends (no "waiting" while the shown LOG is refreshed)
    const idleZero = async () => {
      const zero = `document.querySelector('.mon-output').dataset.state === 'idle' && document.querySelector('.mon-reading strong').textContent === '0'`;
      await wait(zero);
      assert(await run(`(async () => {
        const seen = [];
        for (let i = 0; i < 12; i++) {
          seen.push(${zero});
          await new Promise((r) => setTimeout(r, 100));
        }
        return seen.every(Boolean);
      })()`), 'the idle reading stays 0');
    };
    const showTodos = async () => {
      if (await run('document.querySelector("#todo").hidden')) await tap(todo);
      await wait('document.querySelector("#todo:not([hidden]) .todo-memo")');
    };
    const health = async () => {
      const result = await run(`(() => {
        const inner = document.querySelector('.mon-scroll');
        const chart = document.querySelector('.mon-plot');
        return { width: inner.clientWidth, height: inner.clientHeight, extra: inner.scrollHeight - inner.clientHeight,
          overflow: inner.scrollWidth - inner.clientWidth, chart: chart.clientHeight,
          fields: [...inner.querySelectorAll('.mon-gauge')].filter(el => el.getClientRects().length).map(el => el.dataset.gauge),
          gpu: inner.querySelector('[data-gauge=gpu] b').textContent,
          gpuBottom: Math.round(inner.querySelector('[data-gauge=gpu] b').getBoundingClientRect().bottom - inner.getBoundingClientRect().top),
          vram: inner.querySelector('[data-gauge=vram] b').textContent,
          gpuBar: inner.querySelector('[data-gauge=gpu] i').clientWidth };
      })()`);
      assert(result.width > 0 && result.height > 0 && result.chart > 20, label + ' chart and gauges');
      assert.deepEqual(result.fields.slice(0, 4), ['cpu', 'gpu', 'memory', 'vram']);
      if (result.height < 659) assert(!result.fields.includes('disk'));
      assert(result.gpuBar > 15, label + ' GPU meter width ' + result.gpuBar);
      assert.equal(result.gpu, '62%');
      assert.equal(result.vram, '4.5 / 12.0 GiB');
      assert(result.overflow <= 1, label + ' no horizontal scrolling');
      return result;
    };
    console.log('CHECK', label);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fixtures})('${lang}', ${ultimate}, ${shots})` });
    await page.go(`${base}/#${current.id}`);
    await wait('document.querySelector("#qtabs:not([hidden])") && document.querySelector("#transcript .msg") && document.querySelector(".mon-scroll")');
    if (ultimate) await wait('document.documentElement.hasAttribute("data-tavern")');
    assert(await run(`document.documentElement.lang === '${lang}' && document.querySelector('#monitor-tab').textContent === '${lang === 'ja' ? 'モニター' : 'Monitor'}'`));
    await openProgress();
    if (ultimate && mobile) {
      for (const tab of ['todo', 'monitor']) {
        for (const destination of ['log', 'desk']) {
          if (tab === 'monitor') {
            await click(monitor);
            await showMonitor();
          }
          const left = '.ult-todo-nav [data-action=returnLog]';
          const right = '.ult-todo-nav .ult-home';
          await wait(visible(left));
          await wait(visible(right));
          await sleep(350); // Let the swipe and tab transition settle before the next touch.
          assert(await run(`(() => {
            const buttons = document.querySelectorAll('.ult-todo-nav button');
            return buttons.length === 2 && buttons[0].matches('${left}') && buttons[1].matches('${right}')
              && buttons[0].getBoundingClientRect().right <= buttons[1].getBoundingClientRect().left;
          })()`), 'conversation first, reception second on ' + tab);
          if (shots && destination === 'log') await capture('nav-' + tab + '-' + lang);
          await tap(destination === 'log' ? left : right);
          await wait(`document.documentElement.dataset.tavern === '${destination}'`);
          if (destination === 'desk') {
            await sleep(350);
            await tap('#ult-ui [data-action=resume]');
          }
          await wait(`document.documentElement.dataset.tavern === 'log' && document.querySelector('.ult-current').dataset.sessionId === '${current.id}'`);
          await openProgress();
        }
      }
    }
    if (!(ultimate && mobile)) assert(await run('!document.querySelector("#quest").hidden'));
    await showMonitor();
    await state('idle');
    assert.equal(await run('document.querySelector(".mon-reading strong").textContent'), '0');
    const layout = await health();
    console.log('Panel', layout.width, layout.height, 'chart', layout.chart, 'scroll', layout.extra);
    const gpuLabel = await run('document.querySelector("[data-gauge=gpu] span").textContent');
    assert.equal(gpuLabel, ultimate ? (lang === 'ja' ? 'GPU（最高負荷）' : 'Busiest GPU') : (lang === 'ja' ? 'GPU 使用率' : 'GPU usage'));
    if (!ultimate && !layoutOnly) {
      for (const [override, expected] of [
        [{ gpuPercent: null, gpuDenied: 1 }, lang === 'ja' ? '権限不足' : 'Access denied'],
        [{ gpuPercent: null, gpuUnsupported: 1 }, lang === 'ja' ? '非対応' : 'Unsupported'],
        [{ gpuPercent: null }, lang === 'ja' ? '取得不可' : 'Unavailable'],
        [{ gpuPercent: 0, vramUsed: null }, '0%'],
      ]) {
        await showTodos();
        await run('fixture.override = ' + JSON.stringify(override));
        await showMonitor();
        assert.equal(await run('document.querySelector("[data-gauge=gpu] b").textContent'), expected);
        assert(await run('!document.querySelector("[data-gauge=vram]").getClientRects().length'));
      }
      await showTodos();
      await run('fixture.override = null');
      await showMonitor();
      await health();
      console.log('PASS GPU permissions, unsupported, unavailable, zero and VRAM recovery');
    }
    assert.equal(await run('document.querySelector(".mon-session").textContent'), '#' + current.seq);
    // The flat renderer posts a transient notice above the tabs.
    if (ultimate && mobile) await wait('document.querySelector(".ult-todo-page").getBoundingClientRect().top < 12');
    assert(await run('document.querySelector("#arena") && document.querySelector("#transcript") && !document.querySelector("#quest li")'));

    if (ultimate) {
      await run(`fixture.slowId = '${other.id}'`);
      await switchInTavern(other.id);
      await wait('!!fixture.releaseDetail');
      await state('waiting');
      assert.equal(await run('document.querySelector(".mon-session").textContent'), '#' + other.seq);
      await run('fixture.releaseDetail()');
      await state('idle');
      await switchInTavern(current.id);
      await state('idle');
      assert.equal(await run('document.querySelector(".mon-session").textContent'), '#' + current.seq);
      console.log('PASS tavern switcher, slow history and return to the original monitor');
    }

    if (detailed) {
      const second = await until(async () => {
        const reading = await host();
        return reading.cpuPercent != null && reading;
      }, 'second CPU reading');
      assert(safe(second) && second.cpuPercent >= 0 && second.cpuPercent <= 100);
      assert(second.diskFree === null || (second.diskFree >= 0 && second.diskFree <= second.diskTotal));
      console.log('PASS machine numbers and field allowlist, volume', second.diskTotal === null ? 'unavailable' : 'available');
      await run('document.querySelector("#monitor-tab").focus()');
      await key('ArrowLeft');
      await wait('document.activeElement.id === "todo-tab" && !document.querySelector("#todo").hidden');
      await run('fixture.mode = "delay"');
      await key('ArrowRight');
      await wait('document.activeElement.id === "monitor-tab" && !!fixture.release');
      assert.equal(await run('document.querySelector("[data-gauge=gpu] b").textContent'), '計測待ち');
      await run(`fixture.slowId = '${other.id}'`);
      await click(`.stab[data-id="${other.id}"]`);
      await wait('fixture.aborted === 1 && !!fixture.releaseDetail');
      assert.equal(await run('document.querySelector(".mon-output").dataset.state'), 'waiting');
      assert.equal(await run('document.querySelector(".mon-reading strong").textContent'), '—');
      await run('fixture.releaseDetail()');
      await state('idle');
      await showMonitor();
      assert.equal(await run('document.querySelector(".mon-session").textContent'), '#' + other.seq);
      await run('fixture.release()');
      await sleep(150);
      assert.equal(await run('document.querySelector("[data-gauge=cpu] b").textContent'), '36.8%');
      assert.equal(await run('document.querySelector("[data-gauge=gpu] b").textContent'), '62%');
      await switchTo(current.id);
      await state('idle');
      await showTodos();
      await run('fixture.mode = "fail"');
      await tap(monitor);
      await wait('document.querySelector("[data-gauge=cpu] b").textContent === "取得不可"');
      await state('idle');
      await showTodos();
      await run('fixture.mode = "normal"');
      await showMonitor();
      await run(`Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));`);
      const count = await run('fixture.calls');
      await sleep(5300);
      assert.equal(await run('fixture.calls'), count);
      await run(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));`);
      await wait(`fixture.calls > ${count}`);
      for (const target of ['system', 'agents']) {
        await tap('[data-open=' + target + ']');
        await wait('!document.querySelector("#grimoire").hidden');
        await key('Escape');
        await wait('document.querySelector("#grimoire").hidden');
      }
      console.log('PASS keyboard, delayed response, abort, failure, background pause and resume');
    }

    if (shots || detailed) {
      const items = lang === 'ja'
        ? ['見出しの位置', '画面下のボタン', '横幅と余白', 'スクロール範囲', '数字と単位', 'タブの切り替え', '入力欄の高さ', '選択中の表示']
        : ['Headings', 'Footer buttons', 'Margins', 'Scrolling', 'Values and units', 'Tab navigation', 'Input height', 'Active selection'];
      const reply = ['320 × 568', '344 × 758', '390 × 844', '960 × 640', '1280 × 800', '1440 × 900', '1600 × 900']
        .map((size) => '### ' + size + '\n' + items.map((item, i) => lang === 'ja'
          ? `${i + 1}. ${item}を確認しました。` : `${i + 1}. ${item} checked.`).join('\n'))
        .join('\n\n').repeat(2).slice(0, shots ? 1870 : 830);
      await prompt(current.id, '[say] ' + reply, lang === 'ja' ? '表示の確認をお願いします。' : 'Check the new layout.');
      await state('live');
      assert(await run('Number(document.querySelector(".mon-reading strong").textContent) > 0'));
      if (shots) {
        await sleep(10500);
        await state('live');
        const live = await health();
        console.log('Live panel', live.width, live.height, 'scroll', live.extra);
        await capture(label);
        assert(live.extra <= 1, label + ' actions fit while writing');
      }
      if (detailed) {
        await switchTo(other.id);
        await idleZero();
        await switchTo(current.id);
        await state('live');
        assert(await run('Number(document.querySelector(".mon-reading strong").textContent) < 300'), 'no backlog spike');
      }
      await done(current.id);
      // the end of the turn reaches the page after the server's: wait for the LOG, then the idle reading
      await wait('document.querySelector("#transcript .msg")?.nextElementSibling != null');
      await idleZero();
    }
    if (!ultimate && !layoutOnly) {
      const notices = () => run('Number(document.querySelector("#monitor-tab").dataset.warning || 0)');
      const message = () => run('document.querySelector(".mon-message span").textContent');
      await run(`(${interruptedTurn})('${other.id}')`);
      await switchTo(other.id);
      await wait('!!fixture.disconnect');
      await openProgress();
      await showMonitor();
      assert.equal(await notices(), 0, 'no alert for a turn backlog');
      assert(await run(`(async () => {
        const { turn } = await import('/js/app-state.js');
        const { quest } = await import('/js/quest-log.js');
        const nodes = () => document.querySelectorAll('#quest *').length;
        const before = nodes();
        turn.orch = { dispatches: {} };
        for (let i = 0; i < 200; i++) quest('✓', 'fixture');
        quest('↯', 'DODGE · fixture');
        return nodes() === before && document.querySelector('.mon-message').hidden;
      })()`));
      await run('fixture.disconnect()');
      await state('unavailable');
      await wait('document.querySelector("#monitor-tab").dataset.warning === "2"');
      assert.match(await message(), /sample/);
      assert(await run('document.querySelector(".mon-instructions").textContent.includes("18")'));
      await run('document.querySelector(".mon-instructions").scrollIntoView({block:"nearest"})');
      await wait(visible('.mon-instructions'));
      await switchTo(current.id);
      assert.equal(await notices(), 0);
      assert(await run('document.querySelector(".mon-instructions").hidden'));
      await run('fixture.completed = true');
      await switchTo(other.id);
      await openProgress();
      await wait('document.querySelector("#monitor-tab").dataset.warning === "3"');
      assert.match(await message(), /sample/);
      await tap('.mon-message button');
      assert.match(await message(), /fixture conflict/);
      await tap('.mon-message button');
      assert.match(await message(), /取り込みに失敗|merge failed/i);
      await tap('.mon-message button');
      assert.equal(await notices(), 0);
      await switchTo(current.id);
      await switchTo(other.id);
      assert.equal(await notices(), 0, 'no repeated alerts on history replay');
      await run('fixture.restore()');
      await switchTo(current.id);
      await openProgress();
      await showMonitor();
      console.log('PASS live reconnect, stored suffix, warning queue, DODGE, visible instructions and no duplicate history');
    }
    if (mobile && !ultimate && !layoutOnly) {
      await run('document.querySelector("#m-pager").goPage(1)');
      await sleep(500);
      const count = await run('fixture.calls');
      await sleep(5300);
      assert.equal(await run('fixture.calls'), count, 'offscreen monitor stopped');
      await openProgress();
      await showMonitor();
      console.log('PASS offscreen phone pause and resume');
    }
    await run(`input.value = "Draft"; input.dispatchEvent(new Event('input', { bubbles: true }))`);
    await showTodos();
    await tap('.todo-memo .todo-text');
    await wait('document.querySelector(".chip-todo")');
    if (ultimate) {
      // The tavern keeps the list open for multiple picks until the user returns to the log.
      assert(await run('document.documentElement.hasAttribute("data-tavern-status")'));
      await tap(mobile ? '.ult-todo-nav [data-action=returnLog]' : '#ult-ui [data-action=status]');
      await wait('!document.documentElement.hasAttribute("data-tavern-status")');
    } else assert(await run('document.activeElement === input'));
    assert(await run(`location.hash === '#${current.id}' && input.value === 'Draft'`));
    assert.deepEqual((await api('GET', '/api/gm/todo')).todo, before);
    await switchTo(gm.id);
    await openProgress();
    await wait('document.querySelector("#todo:not([hidden]) .gm-observe")');
    if (checkTurn) {
      await prompt(linked.id, 'steer-wait', 'Inspect this turn');
      await wait('document.querySelector(".gm-observe-pick")');
      await tap('.gm-observe-pick');
      await wait('document.querySelector(".gm-observe-state")');
    }
    await showMonitor();
    await health();
    assert.equal(await run('document.querySelector(".mon-session").textContent'), '#' + gm.seq);
    assert(await run('input.value === "" && !document.querySelector(".chip-todo")'));
    await showTodos();
    await wait('document.querySelector("#todo:not([hidden]) .gm-observe")');
    if (checkTurn) {
      await done(linked.id);
      await wait('document.querySelector(".gm-observe-log")');
      const name = await run('document.querySelector(".gm-observe-name").textContent');
      const count = await run('fixture.calls');
      await sleep(5300);
      assert.equal(await run('fixture.calls'), count, 'no polling while on TODO');
      await showMonitor();
      await showTodos();
      await wait('document.querySelector(".gm-observe-log")');
      assert.equal(await run('document.querySelector(".gm-observe-name").textContent'), name);
      assert.equal(await run('document.querySelector(".gm-observe-top strong").textContent'), lang === 'ja' ? 'このターンの検査記録' : 'Turn checks');
      await run('document.querySelector(".gm-observe").scrollIntoView({block:"nearest"})');
      await wait(visible('.gm-observe-log'));
      if (shots) await capture('turn-checks-' + lang, true);
      await tap('.gm-observe-log');
      await wait(`location.hash === '#${linked.id}' && document.querySelector('#transcript .msg.ai[data-turn]')`);
      await switchTo(gm.id);
      await wait('document.querySelector("#todo:not([hidden]) .gm-observe-clear")');
      await tap('.gm-observe-clear');
      await wait('!document.querySelector(".gm-observe-clear")');
      console.log('PASS observed turn, LOG, selection retained, unpin, no polling on TODO');
    }
    const small = mobile ? { width: 320, height: 568 } : { width: 1152, height: 600 };
    await page.send('Emulation.setDeviceMetricsOverride', { ...small, mobile, deviceScaleFactor: mobile ? 2 : 1 });
    await sleep(400);
    await wait(visible(monitor));
    await showMonitor();
    const compact = await health();
    assert(compact.height >= 100, 'compact progress pane has usable height');
    assert(compact.gpuBottom <= compact.height, label + ' GPU below fold ' + compact.gpuBottom + '/' + compact.height);
    if (!ultimate) assert(await run('document.querySelector("#arena").getBoundingClientRect().height > 50'), 'arena has room');
    await tap('[data-open=agents]');
    await wait('!document.querySelector("#grimoire").hidden');
    await click('#grimoire .gm-close');
    console.log('PASS compact', small.width, small.height, 'panel', compact.width, compact.height, 'scroll', compact.extra);
    if (detailed) {
      await showTodos();
      const calls = await run('fixture.calls');
      await run('fixture.empty()');
      await wait(visible('.mon-empty'));
      assert(await run('document.querySelector("#qtabs").hidden && document.querySelector("#todo").hidden && document.querySelector(".mon-scroll").hidden'));
      assert.equal(await run('fixture.calls'), calls);
      console.log('PASS no session, no stale TODO or sampling placeholder');
    }
    assert.equal(page.errors.length, 0, label + ' page errors');
    page.close();
    await ctx.dispose();
    console.log('PASS', label, 'ordinary, GM default, monitor, draft, TODO, turn checks');
  }
} finally {
  try { if (browser) await browser.close({ timeout: 10000 }); }
  finally { await cleanup(); }
}
