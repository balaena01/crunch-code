// node scripts/gm-todo-ui-test.mjs [port] with CRUNCH_SCRATCH set. Only the local mock handles prompts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { testPath } from './lib/test-paths.mjs';
import { DAILY_PORT, request, startServer } from './lib/testserver.mjs';
import { featureWorld } from './lib/feature-world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] || 4168);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== DAILY_PORT);
const { world, keep, cleanup } = featureWorld('todo');
const scratch = process.env.CI ? world : process.env.CRUNCH_SCRATCH;
const api = (method, url, body) => request(port, method, url, body);
const detail = (id) => api('GET', `/api/sessions/${id}`);
const todos = async () => (await api('GET', '/api/gm/todo')).todo;
const answer = (turn) => turn.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
async function until(check, label) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await sleep(60);
  }
  assert.fail('Timed out waiting for ' + label);
}
const finished = (id, count) => until(async () => {
  const d = await detail(id);
  return !d.run && d.turns?.length === count && d.turns.at(-1);
}, 'mock turn ' + count);

let browser;
try {
  const modelRef = 'mock/mock-agent';
  const review = 'a1b2c3d4e501';
  const sessions = testPath(path.join(world, 'data', 'sessions'));
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, review + '.json'), JSON.stringify({
    id: review, kind: 'review', seq: 1, title: 'Read-only review', titleSource: 'user', sigil: 'R', hue: 195,
    modelRef, workspace: path.join(world, 'project'), permission: 'read', createdAt: Date.now(), updatedAt: Date.now(),
    review: { state: 'active', round: 1, maxRounds: 3 }, messages: [], turns: [],
  }));
  const { base, ws } = await startServer({ root, world, port, keep, env: { CRUNCH_MOCK_SPEED: '30' } });
  browser = await launchBrowser({ group: true });
  assert(browser, 'Chrome or Edge required');
  const create = (title) => api('POST', '/api/sessions', { title, modelRef, workspace: ws, permission: 'read' });
  const linked = await create('Linked session');
  const later = '[say] Confirm dates';
  const ask = 'Which week?';
  let gm;
  for (const [lang, mobile] of [['ja', false], ['en', false], ['ja', true], ['en', true]]) {
    const [width, height] = mobile ? [344, 758] : [1280, 800];
    const screen = `${lang}-${width}`;
    const current = await create('Current session ' + screen);
    const context = await browser.createContext();
    const page = await browser.page({ width, height, mobile, contextId: context.id });
    const run = (code) => page.eval(code);
    const wait = (code) => until(() => run(code).catch(() => false), code);
    const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const type = (s) => run(`input.value = ${JSON.stringify(s)}; input.dispatchEvent(new Event('input', { bubbles: true }))`);
    // On a phone, a session picked in the menu turns the pager to the LOG 60 ms later (web/js/mobile.js). Wait in the
    // page past that timer, registered first, so a following goPage(2) is not undone on a slow renderer (Windows CI).
    const pickTab = (selector) => mobile
      ? run(`(async () => { document.querySelector(${JSON.stringify(selector)}).click(); await new Promise((r) => setTimeout(r, 100)); })()`)
      : click(selector);
    const switchTo = async (id) => {
      await pickTab(id === gm.id ? '.gmaster-tab' : `.stab[data-id="${id}"]`);
      await wait(`location.hash === '#${id}' && document.querySelector('#transcript .msg')`);
    };
    const showTodo = async () => {
      if (mobile) await run('document.querySelector("#m-pager").goPage(2)');
      if (await run('document.querySelector("#todo").hidden')) await click('.qtab[data-tab=todo]');
      await wait('document.querySelector("#todo:not([hidden]) .todo-memo")');
    };
    // A programmatic click can hit an offscreen button. Touch only where the target is on top and has stopped moving
    // (a page turn or a list update can still be in progress).
    const tap = async (selector, whileHeld) => {
      const point = await until(() => run(`(async () => {
        const b = document.querySelector('${selector}');
        if (!b) return false;
        b.scrollIntoView({ block: 'nearest' });
        const at = () => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
        const p = at();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const q = at();
        return p.x === q.x && p.y === q.y && b.contains(document.elementFromPoint(q.x, q.y)) && q;
      })()`).catch(() => false), selector + ' is reachable');
      if (mobile) await run(`(() => {
        window.tapClicked = false;
        if (window.tapWatch) removeEventListener('click', window.tapWatch, true);
        window.tapWatch = (e) => { if (e.target.closest && e.target.closest('${selector}')) window.tapClicked = true; };
        addEventListener('click', window.tapWatch, true);
      })()`);
      const press = (down) => mobile
        ? page.send('Input.dispatchTouchEvent', { type: down ? 'touchStart' : 'touchEnd', touchPoints: down ? [point] : [] })
        : page.send('Input.dispatchMouseEvent', { type: down ? 'mousePressed' : 'mouseReleased', ...point, button: 'left', clickCount: 1 });
      await press(true);
      if (whileHeld) await whileHeld();
      await press(false);
      // Chrome can take the first touch after a page turn as the end of a scroll and send no click. Touch again only then.
      for (let attempt = 0; mobile && attempt < 2; attempt++) {
        for (let i = 0; i < 8 && !await run('window.tapClicked'); i++) await sleep(50);
        if (await run('window.tapClicked')) break;
        await press(true);
        await sleep(65);
        await press(false);
      }
    };
    const pick = async (selector, id, updateWhileHeld = false) => {
      await showTodo();
      await tap(selector + ' .todo-text', updateWhileHeld && (async () => {
        // A live session update must not replace the button between pointerdown and click.
        const title = 'Linked ' + screen;
        await api('PATCH', `/api/sessions/${linked.id}`, { title });
        await wait(`document.querySelector('.stab[data-id="${linked.id}"] .stab-title').textContent === '${title}'`);
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      }));
      await wait(`document.activeElement === input && document.querySelector('${selector}.picked')`);
      assert(await run(`location.hash === '#${id}' && input.getBoundingClientRect().left >= 0 && input.getBoundingClientRect().right <= innerWidth`));
    };

    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('adhd-herness:lang', '${lang}');
      localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ muted: true, fx: 2, alertToast: false }));
    ` });
    await page.go(`${base}/#${current.id}`);
    await wait('document.querySelector("#qtabs:not([hidden])") && document.querySelector("#transcript .msg")');
    assert(await run(`document.documentElement.lang === '${lang}' && !document.querySelector('#quest').hidden`));
    if (!gm) {
      await click('.qtab[data-tab=todo]');
      await wait('document.querySelector("#todo .todo-none")');
      assert.equal((await api('GET', '/api/gm')).gm.exists, false, 'opening TODO never creates GM');
      await click('.qtab[data-tab=log]');
      gm = (await api('POST', '/api/gm/start', { modelRef })).session;
      for (const [i, args] of [`kind=later text="${later}" session=#${linked.seq}`, `kind=ask text="${ask}"`].entries()) {
        const content = '[gm-todo-add] ' + args;
        await api('POST', `/api/sessions/${gm.id}/turn`, { content, display: { text: content } });
        await finished(gm.id, i + 1);
      }
    }
    const before = await todos();
    assert.equal(before[0].sessionId, linked.id);
    const item = '.todo-memo:not(.ask)';
    const question = '.todo-memo.ask';
    await run(`(() => {
      const send = window.fetch;
      window.prompts = [];
      window.fetch = async (url, options) => {
        const match = /^\\/api\\/sessions\\/([^/]+)\\/(turn|queue|steer)$/.exec(url);
        if (!match || options?.method !== 'POST') return send(url, options);
        const { content, display, permission } = JSON.parse(options.body);
        prompts.push({ id: match[1], mode: match[2], content, todos: display.todos, permission });
        const response = match[2] === 'queue' && window.rejectQueue
          ? Response.json({ error: 'Mock rejection' }, { status: 409 }) : await send(url, options);
        if (match[2] === 'queue') await new Promise(resolve => window.releaseQueue = resolve);
        return response;
      };
    })()`);
    await type('Keep this draft');
    await run(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['file contents'], 'plan.txt', { type: 'text/plain' }));
      const picker = document.querySelector('#file-input');
      picker.files = dt.files;
      picker.dispatchEvent(new Event('change'));
    })()`);
    await wait('document.querySelector("#chips .chip-att")');
    await showTodo();
    assert(await run(`document.querySelector('.todo-text').title.includes('${lang === 'ja' ? 'このセッション' : 'this session'}')`));
    assert(await run('document.querySelector("#todo").scrollWidth <= document.querySelector("#todo").clientWidth'));
    await page.shot(path.join(scratch, `todo-${screen}.png`));
    await pick(item, current.id, true);
    await pick(question, current.id);
    await wait(`document.querySelector('.todo-ses').textContent.includes('Linked ${screen}')`);
    assert(await run('input.value === "Keep this draft" && document.querySelectorAll("#chips .chip-att").length === 3'));
    await wait(`(() => {
      const b = document.querySelector('#chips .ask button');
      const r = b.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b;
    })()`);
    await page.shot(path.join(scratch, `input-${screen}.png`));
    await click('#chips .ask button');
    await showTodo();
    await wait('!document.querySelector(".todo-memo.ask.picked")');
    await click(item + ' .todo-go');
    await wait(`location.hash === '#${linked.id}' && !input.value && !document.querySelector('#chips .chip-att')`);
    await type('Separate draft');
    await pick(question, linked.id);
    await switchTo(current.id);
    await wait('input.value === "Keep this draft" && document.querySelectorAll("#chips .chip-att").length === 2');
    await showTodo();
    await wait('document.querySelector(".todo-memo.picked:not(.ask)") && !document.querySelector(".todo-memo.ask.picked")');
    assert(await run(`(() => {
      document.querySelector('${item} .todo-text').click();
      return !document.querySelector('#chips .chip-todo, .todo-memo.picked');
    })()`), 'the chip and row clear in the same click');
    await pick(item, current.id);
    await pick(question, current.id);
    assert.equal(await run('prompts.length'), 0, 'no automatic send');
    assert.deepEqual(await todos(), before, 'selecting never updates the shared list');
    await click('#btn-send');
    const sent = await finished(current.id, 1);
    const questionLine = `[${lang === 'ja' ? '質問' : 'Question'}] ${ask}`;
    const lines = `${later}\n${questionLine}\nKeep this draft`;
    assert.equal(sent.display.text, '[TODO] ' + lines);
    assert.deepEqual(await run('prompts'), [{
      id: current.id, mode: 'turn', content: sent.display.text + '\n\n<attachment name="plan.txt" lines="1">\nfile contents\n</attachment>',
    }], 'only the current draft and its file, no GM metadata or permission override');
    assert.equal(sent.display.todos, undefined);
    assert.equal(sent.display.attachments[0].name, 'plan.txt');
    assert.equal(answer(sent), lines.slice('[say] '.length), 'mock received the selected text exactly once');
    assert.equal((await detail(current.id)).session.permission, 'read');
    assert.deepEqual(await todos(), before, 'ordinary send does not start or finish TODOs');
    await switchTo(linked.id);
    assert(await run('input.value === "Separate draft" && !!document.querySelector("#chips .ask")'));
    assert.equal((await detail(linked.id)).turns.length, 0);
    await pickTab(`.stab[data-id="${review}"]`);
    await wait(`location.hash === '#${review}' && input.readOnly`);
    await showTodo();
    await wait('document.querySelector(".todo-memo .todo-text:disabled")');
    await click(item + ' .todo-text');
    assert(await run('input.readOnly && !input.value && !document.querySelector("#chips .chip-att")'));
    await switchTo(gm.id);
    await wait('document.querySelector("#todo:not([hidden]) .todo-memo")');
    assert(await run('!input.value && !document.querySelector("#chips .chip-att") && !!document.querySelector(".todo-tick")'));
    if (lang === 'ja') {
      // Only the managed sessions bar should open the list without ever focusing search.
      await api('PATCH', `/api/sessions/${linked.id}`, { gmWatched: true });
      await wait('document.querySelector("#gmaster-kids:not([hidden])")');
      if (mobile) await run('document.querySelector("#m-pager").goPage(1)');
      const key = async (key, code = key, modifiers = 0) => {
        for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code, modifiers });
      };
      await run(`input.focus(); window.searchFocused = false;
        document.querySelector('.sw-q').addEventListener('focus', () => window.searchFocused = true)`);
      await page.send('Input.insertText', { text: 'GM draft' });
      assert(await run('document.activeElement === input && input.value === "GM draft"'));
      await tap('#gmaster-kids');
      await wait('document.querySelector("#switcher:not([hidden]) .sw-card:focus")');
      await wait('!document.querySelector(".sw-card").getAnimations().some(a => a.playState === "running")');
      assert(await run('!searchFocused && document.activeElement.matches(".sw-card")'), 'no transient search focus');
      await run('window.initialRow = document.querySelector(".sw-row.sel"); void 0');
      await key('ArrowDown');
      assert(await run('initialRow !== document.querySelector(".sw-row.sel")'));
      await tap('.sw-q');
      await page.send('Input.insertText', { text: 'Linked ' + screen });
      await wait('document.querySelector(".sw-q:focus") && document.querySelectorAll(".sw-row").length === 1');
      assert(await run(`document.querySelector('.sw-row .sw-title').textContent === 'Linked ${screen}'`));
      await tap('.sw-close');
      await wait('document.querySelector("#switcher").hidden');
      assert(await run(`location.hash === '#${gm.id}' && input.value === 'GM draft'`));
      await run('window.searchFocused = false');
      await tap('#gmaster-kids');
      await wait('document.querySelector("#switcher:not([hidden]) .sw-card:focus")');
      assert(await run('!searchFocused && !document.querySelector(".sw-q").value'));
      await key('Escape');
      await wait('document.querySelector("#switcher").hidden');
      if (!mobile) {
        await tap('.sbar-all');
        await wait('document.querySelector(".sw-q:focus") && !document.querySelector(".sw-q").value');
        await key('Escape');
        await wait('document.querySelector("#switcher").hidden');
        await key('k', 'KeyK', 2);
        await wait('document.querySelector(".sw-q:focus")');
        await key('k', 'KeyK', 2);
        await wait('document.querySelector("#switcher").hidden');
      }
      await type('');
      await api('PATCH', `/api/sessions/${linked.id}`, { gmWatched: false });
      console.log(`PASS GM session bar ${width}x${height}, manual search, close, navigation and draft`);
    }
    const gmCount = (await detail(gm.id)).turns.length;
    await pick(question, gm.id);
    await click('#btn-send');
    const gmTurn = await finished(gm.id, gmCount + 1);
    assert.equal(gmTurn.display.text, '');
    assert.equal(gmTurn.display.todos[0].id, before[1].id);
    assert(answer(gmTurn).includes(`picked: ${before[1].id} ask ${ask}`));
    await switchTo(current.id);
    assert(await run('!input.value && !document.querySelector("#chips .chip-att")'), 'sent draft cleared');
    if (!mobile) {
      // Hold the queue response across a switch. It must not clear the other session's draft.
      await type('steer-wait');
      await click('#btn-send');
      await wait('document.querySelector("#btn-steer:not([hidden])")');
      await pick(item, current.id);
      const queueAcrossSwitch = async (reject) => {
        await run(`window.rejectQueue = ${reject}; window.releaseQueue = null`);
        await click('#btn-send');
        await wait('!!window.releaseQueue');
        await switchTo(linked.id);
        await run('releaseQueue()');
        await run('new Promise(requestAnimationFrame)');
        assert(await run('input.value === "Separate draft" && !!document.querySelector("#chips .ask")'));
        await switchTo(current.id);
      };
      if (lang === 'en') {
        await type('Retry this draft');
        await queueAcrossSwitch(true);
        assert(await run('input.value === "Retry this draft" && !!document.querySelector("#chips .chip-todo:not(.ask)")'));
        await type('');
        console.log('PASS failed queue restores only the original draft');
      }
      await queueAcrossSwitch(false);
      await wait('document.querySelector("#btn-steer:not([hidden])") && !document.querySelector("#chips .chip-att")');
      await pick(question, current.id);
      await click('#btn-steer');
      const queued = await finished(current.id, 3);
      assert.equal(answer(queued), 'Confirm dates');
      assert(answer((await detail(current.id)).turns[1]).includes('steered: ' + questionLine));
      assert.deepEqual(await run('prompts.slice(-2)'), [
        { id: current.id, mode: 'queue', content: '[TODO] ' + later },
        { id: current.id, mode: 'steer', content: questionLine },
      ]);
      console.log('PASS queue, mid-turn message, delayed response after switch');
    } else {
      await pick(item, current.id);
      await click('#btn-send');
      assert.equal(answer(await finished(current.id, 2)), 'Confirm dates', 'TODO alone reaches the session');
    }
    assert.deepEqual(await todos(), before);
    if (mobile && lang === 'en') {
      await switchTo(gm.id);
      await pick(item, gm.id);
      await click('#btn-send');
      const started = await finished(gm.id, gmCount + 2);
      assert.equal(started.display.todos[0].id, before[0].id);
      const working = await todos();
      assert(working[0].working && !working[0].done);
      await switchTo(current.id);
      await showTodo();
      await wait('document.querySelector(".todo-memo button.todo-working")');
      await pick(item, current.id);
      await showTodo();
      await click(item + ' .todo-working');
      await wait(`location.hash === '#${linked.id}' && input.value === 'Separate draft'`);
      assert.deepEqual(await todos(), working, 'only the badge opens the linked session');
      console.log('PASS working item and explicit navigation');
    }
    assert.equal(page.errors.length + page.consoleErrors.length, 0, 'no page errors');
    page.close();
    await context.dispose();
    console.log(`PASS ${lang} ${width}x${height} selection, drafts, focus, links, removal, send, read-only, GM`);
  }
} finally {
  if (browser) await browser.close();
  await cleanup();
}
