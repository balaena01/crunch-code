// node scripts/hero-activity-ui-test.mjs [port] [--shots] with CRUNCH_SCRATCH.
// A real local mock turn, then deterministic model and SWARM fixtures on the same session feed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { DAILY_PORT, request, startServer } from './lib/testserver.mjs';
import { heroWork } from '../server/hero-activity.js';

const port = Number(process.argv[2] || 4177);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== DAILY_PORT);
const shots = process.argv.includes('--shots');
const scratch = process.env.CRUNCH_SCRATCH, profile = process.env.USERPROFILE;
const { world, keep, cleanup } = featureWorld('hero-activity');
const api = (method, route, body) => request(port, method, route, body);
const root = fileURLToPath(new URL('../', import.meta.url));

function samples() {
  const stats = (n, ok) => ({
    level: ok, total: { n, ok },
    byType: { implement: { n, ok, avgMs: 32000, avgTok: 840, last: [{ ok: true, t: Date.now() }] } },
  });
  const model = (id, label, n, ok) => ({ modelRef: 'demo/' + id, label, providerLabel: 'Local', stats: stats(n, ok) });
  const models = [model('atlas', 'Atlas 3', 9, 7), model('pine', 'Pine', 6, 5), model('nova', 'Nova', 4, 4),
    model('lumen', 'Lumen', 0, 0), { ...model('old', 'Atlas 2', 5, 3), newer: { ref: 'demo/atlas', label: 'Atlas 3' }, benched: true }];
  const at = (minute) => new Date(2026, 11, 14, 10, minute).getTime();
  const session = (seq, kind, run, turns, state, phase, swarm) => ({
    id: '0000ee' + seq, title: 'Sample ' + seq, seq, kind, state, phase, updatedAt: at(42),
    sigil: '★', hue: 160, modelRef: 'demo/lumen', turns: turns.length,
    heroWork: heroWork({ kind, turns }, run, state, { swarmOf: () => swarm }),
  });
  const run = (ref, minute) => ({ kind: 'turn', model: { ref }, startedAt: at(minute) });
  const ended = (id, ref, minute, tools) => ({ id, model: { ref }, endedAt: at(minute), stats: { tools, tokOut: 300 } });
  const turn = { kind: 'swarm', turnId: 'group' };
  const agent = (id, ref, pendingApprovals) => [id, { id, model: { ref }, state: 'working', turnN: 2, lastWokeAt: at(38), pendingApprovals }];
  const agents = new Map([agent('A', 'demo/pine', 0), agent('B', 'demo/atlas', 2), agent('C', 'demo/pine', 0)]);
  const sessions = [
    session(23, 'chat', run('demo/atlas', 41), [ended('a', 'demo/atlas', 34, 4), ended('b', 'demo/old', 31, 3)], 'working', 'tool'),
    session(12, 'gm', run('demo/nova', 40), [ended('c', 'demo/atlas', 26, 1)], 'working', 'write'),
    session(19, 'chat', turn, [], 'blocked', null, { turn, agents }),
  ];
  const final = { id: 'group', kind: 'swarm', endedAt: at(45), swarm: {
    agents: [...agents.values()].map(({ id, model }) => ({ id, model, turns: 2 })),
  } };
  return { roster: { models, profiles: [] }, sessions, bench: ['demo/old'],
    ended: session(19, 'chat', null, [final], 'done') };
}

function fixtures(lang, data) {
  localStorage.setItem('adhd-herness:lang', lang);
  localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ muted: true, fx: 2, cutin: false, lowFlash: true, alertToast: false, ultimate: false }));
  const real = window.fetch;
  window.fxTest = data;
  window.qHero = (sel) => document.querySelector('.gd-card ' + sel);
  window.fetch = async (url, opts) => {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin) throw new Error('Local test only');
    if (u.pathname === '/api/monitor') return Response.json({});
    if (data) {
      if (u.pathname === '/api/events') {
        const anchor = (await (await real('/api/sessions/' + location.hash.slice(1))).json()).session;
        const stream = new ReadableStream({
          start(controller) {
            data.send = (ev) => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(ev) + '\n\n'));
            data.replay = () => data.send({ type: 'sessions', sessions: [anchor, ...data.sessions] });
            data.drop = () => { data.replay = null; controller.close(); };
            if (!data.hold) data.replay();
          },
        });
        return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (u.pathname === '/api/orchestrator/roster') return Response.json(data.roster);
      if (u.pathname === '/api/orchestrator/policy') {
        if (opts?.method === 'PUT') data.bench = JSON.parse(opts.body).bench;
        return Response.json({ rules: {}, bench: data.bench });
      }
      if (u.pathname === '/api/orchestrator/stats') {
        if (opts?.method === 'DELETE') {
          data.reset = u.searchParams.get('modelRef');
          for (const m of data.roster.models) if (!data.reset || m.modelRef === data.reset) m.stats = {};
        }
        return Response.json({});
      }
    }
    return real(url, opts);
  };
}

async function mockTurns({ wait, run, task, gm }) {
  const stats = async () => JSON.stringify(await api('GET', '/api/orchestrator/stats'));
  const before = await stats();
  const ask = (id, content) => api('POST', '/api/sessions/' + id + '/turn', { content, display: { text: 'Test' } });
  await wait('!qHero(".gd-work-empty").hidden && !qHero(".gd-work-row")');
  await ask(task.id, '[ask]');
  await wait('qHero(".gd-work-row")?.dataset.state === "waiting"');
  const detail = await api('GET', '/api/sessions/' + task.id);
  assert.equal(detail.session.heroWork[0].state, 'waiting');
  await ask(gm.id, 'steer-wait');
  await wait('qHero(".gd-work-counts b").textContent === "1" && qHero(".gd-work-counts .wait b").textContent === "1"');
  await run('qHero(".gd-work-row").click()');
  await wait('qHero(".single .gd-work-row[data-state=working] .gd-work-source").textContent.includes("GM")');
  await api('POST', '/api/sessions/' + gm.id + '/stop', {});
  await api('POST', '/api/sessions/' + task.id + '/question', { id: detail.session.pending.id, skip: true });
  await wait('qHero(".gd-work-row[data-state=stopped]") && qHero(".gd-work-row[data-state=reply]")');
  const other = (await api('GET', '/api/orchestrator/roster')).models.find((m) => m.ready && m.harness);
  assert(other, 'Fixture harness required');
  const edit = (body) => api('PATCH', '/api/sessions/' + task.id, body);
  await edit({ modelRef: other.modelRef });
  await edit({ archived: true });
  await wait('!qHero(".gd-work-row[data-state=reply]")');
  await edit({ archived: false });
  await wait('qHero(".gd-work-row[data-state=reply]")');
  assert(before === await stats(), 'Unchanged RAID stats');
  console.log('PASS empty, question, concurrent GM, stop, reply, model switch, archive, restore, RAID stats');
}

async function transitions(page, run, wait) {
  const settle = () => run('new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(true))))');
  const steady = 'document.activeElement === fxTest.row && qHero(".gd-hero") === fxTest.card && qHero(".gd-body").scrollTop === fxTest.top';
  await run(`
    fxTest.row = qHero(".gd-work-row");
    fxTest.card = qHero(".gd-hero");
    fxTest.row.focus({ preventScroll: true });
    qHero(".gd-body").scrollTop = 24;
    fxTest.top = qHero(".gd-body").scrollTop;
    fxTest.writes = 0;
    fxTest.observer = new MutationObserver(records => fxTest.writes += records.length);
    fxTest.observer.observe(qHero(".gd-work"), { childList: true, attributes: true, subtree: true });
    fxTest.replay();
    fxTest.replay();
    fxTest.send({ type: "session", session: { ...fxTest.sessions[0], updatedAt: Date.now() } });
  `);
  await settle();
  assert.equal(await run('fxTest.writes'), 0, 'Identical snapshots cause no DOM changes');
  await run('fxTest.hold = true; fxTest.drop()');
  await wait('qHero(".gd-work.offline") && qHero(".gd-work-counts b").textContent === "—" && fxTest.replay');
  assert(await run(steady), 'Focus and list position survive disconnect');
  await run('fxTest.hold = false; fxTest.replay()');
  await wait('!qHero(".gd-work.offline") && qHero(".gd-work-counts b").textContent === "4"');
  assert(await run(steady), 'Focus and list position survive reconnect');
  await run(`
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    fxTest.writes = 0;
    fxTest.ended.heroWork.forEach(w => w.at = new Date(2020, 0, 2, 9, 5).getTime());
    fxTest.sessions[2] = fxTest.ended;
    fxTest.send({ type: 'session', session: fxTest.ended });
  `);
  await settle();
  assert.equal(await run('fxTest.writes'), 0, 'Hidden view does not repaint');
  await run('delete document.hidden; document.dispatchEvent(new Event("visibilitychange"))');
  await wait('qHero(".gd-work-counts b").textContent === "2" && !qHero(".gd-work-counts .wait")');
  assert(await run(steady), 'Live update preserves the board, cards and focus');
  await run('fxTest.observer.disconnect(); fxTest.row.click()');
  await wait('qHero(".single .gd-work-row[data-state=ended] .gd-work-source").textContent.includes("SWARM B")');
  assert.equal(await run('qHero(".gd-work-row[data-state=ended] .gd-work-time").textContent'), '2020/01/02 09:05');
  assert(await run('qHero(".gd-dstats").textContent.includes("7/9")'));
  await run('qHero(".gd-bench-big").click()');
  await wait('fxTest.bench.includes("demo/atlas") && qHero(".gd-dbench")');
  await run('qHero(".gd-bench-big").click()');
  await wait('!fxTest.bench.includes("demo/atlas") && !qHero(".gd-dbench")');
  await run('qHero(".gd-foot .danger").click()');
  await wait('qHero(".gd-foot .armed") && fxTest.reset === undefined');
  await run('qHero(".gd-foot .armed").click()');
  await wait('fxTest.reset === "demo/atlas" && qHero(".gd-dstat.lv b").textContent === "0"');
  assert(await run('qHero(".single .gd-work-counts b").textContent === "1" && qHero(".gd-work").textContent.includes("SWARM B")'));
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape' });
  await wait('document.activeElement === qHero(".gd-work-row") && qHero(".gd-body").scrollTop === fxTest.top');
  await run('qHero(".gd-hero[data-hk$=lumen]").focus({preventScroll:true})');
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter' });
  await wait('qHero(".single") && !qHero(".gd-work-empty").hidden && !qHero(".gd-work-row")');
  await run('qHero(".gd-back").click()');
  assert(await run('document.activeElement === qHero(".gd-hero[data-hk$=lumen]")'));
  await run('qHero(".gd-toolbar .gd-seg button:nth-child(2)").click()');
  assert(await run('qHero(".gd-hero").dataset.hk === "model:demo/atlas" && qHero(".gd-work-counts b").textContent === "2"'));
  await run('qHero(".gd-close").click(); fxTest.sessions = []; fxTest.replay()');
  await settle();
  assert.equal(await run('qHero(".gd-work-counts b").textContent'), '2', 'Closed view stays inactive');
  await run('document.querySelector("#btn-guild").click()');
  await wait('qHero(".gd-work") && !qHero(".gd-work-empty").hidden && !qHero(".gd-work-row")');
  console.log('PASS replay, offline, focus, scroll, visibility, SWARM finish, bench, reset, escape, close, reopen');
}

let browser;
try {
  const { base, ws } = await startServer({ root, world, port, keep, env: { CRUNCH_MOCK_SPEED: '1' } });
  const modelRef = 'mock/mock-agent';
  const create = (title) => api('POST', '/api/sessions', { title, workspace: ws, modelRef, permission: 'read' });
  const task = await create('Draft'), anchor = await create('Studio');
  const gm = (await api('POST', '/api/gm/start', { modelRef })).session;
  if (profile) process.env.USERPROFILE = profile;
  browser = await launchBrowser({ group: true, profiles: path.join(scratch, 'heroes-profiles') });
  assert(browser, 'Chrome or Edge required');
  for (const [lang, mobile] of [['mock', false], ['ja', false], ['en', false], ['ja', true], ['en', true]]) {
    const label = (mobile ? 'phone-' : 'pc-') + lang;
    const ctx = await browser.createContext();
    const size = mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 };
    const page = await browser.page({ ...size, mobile, contextId: ctx.id });
    const run = (code) => page.eval(code);
    const wait = async (code) => {
      for (let i = 0; i < 160; i++) {
        if (await run('!!(' + code + ')').catch(() => false)) return;
        await sleep(80);
      }
      const info = await run('({ visible: !document.hidden, offline: !!qHero(".gd-work.offline"), rows: [...document.querySelectorAll(".gd-work-row")].map(e => e.dataset.state), focused: document.activeElement.className })');
      throw new Error(label + ' timeout: ' + code + ' ' + JSON.stringify(info) + ', errors=' + page.errors.length);
    };
    const capture = async (view) => {
      if (!shots) return;
      await sleep(450);
      const clip = await run('(() => { const r = document.querySelector(".gd-card").getBoundingClientRect(); return {x:r.x, y:r.y, width:r.width, height:r.height, scale:1}; })()');
      const shot = await page.send('Page.captureScreenshot', { format: 'png', clip });
      fs.writeFileSync(path.join(scratch, 'heroes-' + label + '-' + view + '.png'), Buffer.from(shot.result.data, 'base64'));
    };
    const tap = async (sel) => {
      const pt = await run('(() => {const r = qHero("' + sel + '").getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2};})()');
      if (mobile) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
        await sleep(70);
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { ...pt, type, button: 'left', clickCount: 1 });
      }
    };
    try {
      const live = lang === 'mock';
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixtures + ')("' + (live ? 'ja' : lang) + '",' + JSON.stringify(live ? null : samples()) + ')' });
      await page.go(base + '/#' + anchor.id);
      await wait('document.querySelector("#transcript .msg") && document.querySelector("#btn-guild")');
      await run('document.querySelector("#btn-guild").click()');
      await wait('qHero(".gd-work") && qHero(".gd-hero")');
      if (live) await mockTurns({ wait, run, task, gm });
      else {
        const fits = '[...document.querySelectorAll(".gd-work, .gd-body, .gd-work-row, .gd-work-head, .gd-work-counts, .gd-foot")].every(e => e.scrollWidth <= e.clientWidth + 1)';
        await wait('qHero(".gd-work-counts b").textContent === "4" && qHero(".gd-work-counts .wait b").textContent === "1"');
        assert.equal(await run('qHero(".gd-raid-label").textContent'), lang === 'ja' ? 'RAID戦績' : 'RAID stats');
        assert(await run('qHero(".gd-work-row .gd-work-name b").textContent === "Atlas 3"'));
        await capture('list');
        assert(await run(fits), label + ' list width');
        await tap('.gd-work-row');
        await wait('qHero(".gd-work.single") && qHero(".gd-dstat.lv b").textContent === "7"');
        // RAID uses (wins + 1) / (tries + 2), independent of activity counts.
        assert(await run('qHero(".gd-dstats").textContent.includes("7/9") && qHero(".gd-dstats").textContent.includes("73%")'));
        assert(await run('qHero(".gd-work-source").textContent.includes("SWARM B") && qHero(".gd-work").textContent.includes("#23")'));
        await capture('detail');
        assert(await run(fits), label + ' detail width');
        if (mobile) {
          await page.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile });
          await sleep(180);
          assert(await run(fits), label + ' narrow detail');
          await run('qHero(".gd-foot .danger").click()');
          assert(await run(fits), label + ' narrow confirmation');
        }
        await run('qHero(".gd-back").click()');
        await wait('qHero(".gd-oldbtn")');
        assert(await run('document.activeElement === qHero(".gd-work-row")'), label + ' restored focus');
        assert(await run(fits), label + ' return');
        await run('qHero(".gd-oldbtn").click()');
        assert(await run('qHero(".gd-hero.old") && qHero(".gd-work").textContent.includes("Atlas 2")'));
        await run('qHero(".gd-oldbtn").click()');
        assert(await run('!qHero(".gd-hero.old")'));
        if (!mobile && lang === 'ja') await transitions(page, run, wait);
        console.log('PASS', label, 'list, detail, RAID, versions');
      }
      assert.equal(page.errors.length, 0, label + ' page errors');
    } finally {
      page.close();
      await ctx.dispose();
    }
  }
} finally {
  try { if (browser) await browser.close({ timeout: 10000 }); } finally { await cleanup(); }
}
