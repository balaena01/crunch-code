// A dom-compare check. Keep one panel alive across view changes.
if (process.argv.includes('--help')) console.log('node scripts/dom-compare.mjs --mobile-size 370x800 --check scripts/md-drift.mjs [--only after]');

async function setup() {
  if (!document.documentElement.classList.contains('is-mobile') || !navigator.maxTouchPoints) throw Error('Use --mobile-size 370x800');
  const { DiffView } = await import('/js/diffview.js');
  document.querySelector('#m-open-side').click();
  const v = window.driftView = new DiffView({ mobile: { on: true, cur: 2 } });
  const word = 'abcdef'.repeat(35);
  const row = s => '| ' + Array(14).fill(s).join(' | ') + ' |';
  const text = ['# Test', '', row('Column'), row('---'), row('12345678'), '',
    'https://example.invalid/' + word, '', '`' + word + '`', '', 'Body\n\n'.repeat(60)].join('\n');
  window.openMd = () => {
    v.openPanel('FILE', 'sample.md');
    v.fillText({ text, path: 'sample.md', md: true });
  };
  window.openDiff = () => {
    v.openPanel('DIFF', 'sample.txt');
    v.fill({ lines: Array(60).fill('+' + word) });
  };
  window.openHtml = () => {
    v.openPanel('FILE', 'sample.html');
    v.fillText({ text: '<p>' + word + '</p>', path: 'sample.html', html: true });
  };
  openMd();
  await document.fonts.ready;
  return true;
}

function read() {
  const v = window.driftView;
  const body = v.$('.diff-body');
  const content = v.$('.tv-md:not([hidden]), .diff-lines:not([hidden]), .tv-html');
  const table = content.querySelector('.md-table');
  const box = body.getBoundingClientRect();
  const left = e => Math.round(e.getBoundingClientRect().left * 10) / 10;
  const cell = table?.querySelector('th,td');
  return {
    docX: scrollX, bodyX: body.scrollLeft, left: left(content), y: body.scrollTop,
    excess: body.scrollWidth - body.clientWidth, tableX: table?.scrollLeft ?? null,
    col: cell ? left(cell) : null, visible: box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1
  };
}

export default async function check({ E, touch, sleep }) {
  await E('(' + setup + ')()');
  await sleep(750);
  const rows = {};
  const snap = async name => rows[name] = await E('(' + read + ')()');
  async function swipe(selector, vertical = false) {
    const p = await E(`(() => {
      const el = driftView.$('${selector}');
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width * .75);
      const y = Math.round(r.top + r.height * ${vertical ? .75 : .5});
      return el.contains(document.elementFromPoint(x,y)) ? { x, y } : null;
    })()`);
    if (!p) throw Error('Swipe target obscured: ' + selector);
    await touch('touchStart', [p]);
    for (let i = 1; i <= 10; i++) {
      await sleep(25);
      await touch('touchMove', [{ x: p.x - (vertical ? 0 : i * 15), y: p.y - (vertical ? i * 14 : 0) }]);
    }
    await sleep(100);
    await touch('touchEnd', []);
    await sleep(500);
  }
  async function measure(name, selector = '.diff-body', vertical = false) {
    await swipe(selector, vertical);
    const after = await snap(name);
    // A swipe can turn the phone pager. Return without resetting the file.
    if (!after.visible) {
      await E("document.querySelector('#m-open-side').click(); true");
      await sleep(600);
      await snap(name + 'Back');
    }
    return after;
  }
  const start = await snap('md');
  if (!start.visible || start.col == null) throw Error('Markdown table not visible');
  const table = await measure('table', '.md-table');
  const down = await measure('vertical', '.diff-body', true);
  await measure('horizontal');
  for (const [name, action] of [
    ['raw', "driftView.$('[data-view=raw]').click()"],
    ['return', "driftView.$('[data-view=preview]').click()"],
    ['diff', 'openDiff()'], ['html', 'openHtml()'], ['reopen', 'openMd()']
  ]) {
    await E(action + '; true');
    await sleep(350);
    const entry = await snap(name);
    if (!entry.visible) throw Error('Panel moved off screen: ' + name);
    if (['raw', 'diff', 'html'].includes(name)) {
      await measure(name + 'Swipe');
    }
  }
  const fixed = ['md', 'table', 'vertical', 'horizontal', 'return', 'reopen'].every(k => {
    const r = rows[k];
    return r.visible && !r.docX && !r.bodyX && !r.excess && r.left === start.left &&
      r.col != null && Math.abs(r.col + r.tableX - start.col) < 1;
  });
  const reset = ['raw', 'return', 'diff', 'html', 'reopen', ...Object.keys(rows).filter(k => k.endsWith('Back'))]
    .every(k => rows[k].visible && !rows[k].docX && !rows[k].bodyX && !rows[k].tableX && rows[k].left === start.left);
  console.table(rows);
  return { ...rows, result: !fixed || !reset ? 'DRIFT' :
    table.tableX > 0 && table.col < start.col && down.y > table.y ? 'PASS' : 'INCONCLUSIVE' };
}
