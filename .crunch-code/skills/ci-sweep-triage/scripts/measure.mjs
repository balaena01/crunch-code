// A scenario.mjs --check module: measures one element at the sweep's sizes (phone 390×844 and the two open
// foldables, plus a desktop) and prints one JSON line per size, with what the sweep's SQUEEZED rule sees
// (narrower than 56 px and taller than 3.2 × its font size). triage.mjs compare --check pairs the lines by
// "label" and prints old -> new.
//   TRIAGE_SEL    the element, e.g. "#switcher .sw-new" (needed)
//   TRIAGE_QUERY  what opens the screen, e.g. "?switcher" (default: none)
// Copy it to your scratch folder and add fields when a failure needs other values.
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const SIZES = [[390, 844, true], [720, 620, true], [890, 626, true], [1440, 900, false]];

export default async function ({ E, page, port, sleep, ok }) {
  const sel = process.env.TRIAGE_SEL;
  const query = process.env.TRIAGE_QUERY || '';
  if (!sel) { ok(false, 'TRIAGE_SEL is not set'); return; }
  for (const [w, h, touch] of SIZES) {
    const phone = w < 500;
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: phone ? 2 : 1, mobile: touch });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
    await page.send('Emulation.setUserAgentOverride', { userAgent: phone ? IPHONE : '' });
    await page.go(`http://127.0.0.1:${port}/${query}`);
    let found = false;
    for (let i = 0; i < 30 && !found; i++) {
      await sleep(400);
      // shown, not only present: a hidden element measures 0 × 0
      found = await E(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && el.getBoundingClientRect().width > 0; })()`).catch(() => false);
    }
    await sleep(800);
    if (!found) { console.log(JSON.stringify({ label: `${w}x${h}`, found: false })); continue; }
    const m = await E(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return { label: '${w}x${h}', found: false };
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el); const fs = parseFloat(s.fontSize);
      return { label: '${w}x${h}', w: +r.width.toFixed(1), h: +r.height.toFixed(1), fontSize: fs,
        squeezed: r.width < 56 && r.height > fs * 3.2, right: +r.right.toFixed(1), out: r.right > innerWidth + 0.5,
        font: s.fontFamily.slice(0, 30) };
    })()`);
    console.log(JSON.stringify(m));
  }
  ok(true, 'measured');
}
