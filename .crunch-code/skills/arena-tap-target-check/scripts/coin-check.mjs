// A check module for test-server-scenario's scenario.mjs --check (run it through run.mjs).
// A TAP on the idle ARENA throws coins at the Cr counter in view. Where do they land: on its ◆, or on its "Cr" label?
// Counted on the effects canvas (#fx), frame by frame, in a 24 px square around each point.
// Views: a computer (1440×900), a phone held upright (390×844, STATUS page), the phone held sideways (844×390).
// Env: COIN_CHECK_SHOTS=<folder> saves one PNG per view mid-throw (optional).
const OUT = process.env.COIN_CHECK_SHOTS || '';
const MS = 1600; // how long the pixels are counted after the first TAP
const BOX = 24; // the square around each point (CSS px)
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// the counter in view (#dopa on a computer, #m-cr / #cr-row on a phone), centres of its ◆ and its "Cr" label
const AIMS = `(() => {
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
  const box = ['dopa', 'm-cr', 'cr-row'].map((id) => document.getElementById(id)).find((b) => b && inView(b));
  if (!box) return null;
  const c = (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
  const gem = box.querySelector('.gem'); const small = box.querySelector('small');
  return { box: box.id, gem: gem ? c(gem) : null, label: small ? c(small) : null };
})()`;

// coin pixels (alpha > 40) in the square around each point, summed over every frame for ms
const COUNT = (aims, ms) => `new Promise((done) => {
  const cv = document.getElementById('fx'); const g = cv.getContext('2d'); const k = cv.width / innerWidth; const h = ${BOX} / 2;
  const aims = ${JSON.stringify(aims)}; const sum = { gem: 0, label: 0 }; const t0 = performance.now();
  const at = (p) => { if (!p) return 0; const d = g.getImageData(Math.round((p.x - h) * k), Math.round((p.y - h) * k), Math.round(${BOX} * k), Math.round(${BOX} * k)).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n; };
  const step = () => { sum.gem += at(aims.gem); sum.label += at(aims.label); if (performance.now() - t0 < ${ms}) requestAnimationFrame(step); else done(sum); };
  requestAnimationFrame(step);
})`;

export default async function ({ E, page, sid, port, request, sleep, ok }) {
  // the mock turn stops at approvals (BOSS): deny each one until the turn has ended (then the ARENA is idle: TAP works)
  let ended = false;
  for (let i = 0; i < 60; i++) {
    const d = await request(port, 'GET', `/api/sessions/${sid}`);
    if (!d.run) { ended = true; break; }
    await E(`(() => { const b = document.getElementById('enc-deny'); if (b && b.offsetParent) b.click(); return 1; })()`);
    await sleep(700);
  }
  ok(ended, 'the turn ended after the approvals were denied');
  await sleep(8000); // the turn's result and confetti are over

  const tapAndCount = async (name, touch) => {
    const aims = await E(AIMS);
    if (!aims || !aims.gem) return ok(false, `${name}: no Cr counter with a ◆ in view`);
    const a = await E(`(() => { const r = document.getElementById('arena').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.6) }; })()`);
    const counting = E(COUNT(aims, MS));
    for (let i = 0; i < 4; i++) {
      if (touch) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      }
      await sleep(120);
      if (i === 2 && OUT) await page.shot(`${OUT}/coin-${name}.png`);
    }
    const sum = await counting;
    console.log(name, JSON.stringify({ aims, sum }));
    ok(sum.gem > 50 && sum.gem > sum.label * 3, `${name}: the coins land on the ◆ of ${aims.box} (pixels at ◆ ${sum.gem}, at "Cr" ${sum.label})`);
  };

  await tapAndCount('desk', false);

  // a phone held upright: the ARENA is on the STATUS page (page 2 of #m-pager)
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page.send('Emulation.setUserAgentOverride', { userAgent: IPHONE });
  await E(`location.reload(); 1`);
  let mobile = false;
  for (let i = 0; i < 30 && !mobile; i++) {
    await sleep(500);
    mobile = await E(`document.documentElement.classList.contains('is-mobile') && !!(document.getElementById('m-pager') || {}).goPage`).catch(() => false);
  }
  if (!mobile) return ok(false, 'phone: the page did not switch to the phone layout (is-mobile, #m-pager)');
  await sleep(2500);
  await E(`document.getElementById('m-pager').goPage(2); 1`);
  await sleep(800);
  await tapAndCount('phone', true);

  // the phone held sideways
  await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await sleep(1500);
  await E(`document.getElementById('m-pager').goPage(2); 1`);
  await sleep(800);
  await tapAndCount('phone-landscape', true);
}
