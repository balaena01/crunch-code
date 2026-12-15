import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const cases = [
  ['combo1', 9, 'a', 'NICE / COMBO 10 · 4 COLOR', 0],
  ['chain1', 7, 'Enter', 'CHAIN ×1.5 / NICE', 3],
  ['restart', 9, 'a', 'NICE / COMBO 10', 0],
  ['combo2', 14, 'a', 'GREAT / COMBO 25 · 16 COLOR', 4],
  ['combo3', 24, 'a', 'AWESOME / COMBO 50 · 256 COLOR', 3],
  ['combo4', 49, 'a', 'DOPAMINE!! / COMBO 100 · FULL COLOR', 5],
];
const names = {0:'beer',3:'cocktail',4:'champagne',5:'wine'};
if (process.argv.includes('--help')) {
  console.log('Usage: node combocheck.mjs [--help]  (repo root, CRUNCH_SCRATCH, Chrome/Edge, port 3944)');
  console.log('TEST combo / chain: notice, inferred drink, frame gaps and long tasks before>after');
  process.exit(0);
}

// Runs in the disposable tab. Leave the real serving and notification code in place.
async function measure(cases) {
  const { Drinks } = await import('/js/ultimate/drinks.js');
  const original = Drinks.prototype.serve;
  let served;
  Drinks.prototype.serve = function(...args) {
    const recipe = original.apply(this,args);
    if (args[0].track) served = recipe?.type;
    return recipe;
  };
  const input = document.querySelector('#input');
  const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
  const frames = [], tasks = [], rows = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
  observer.observe({type:'longtask'});
  let last = performance.now(), raf;
  function frame() {
    const now = performance.now();
    frames.push([now,now-last]);
    last = now;
    raf = requestAnimationFrame(frame);
  }
  frame();
  function key(key) {
    const random = Math.random;
    try {
      Math.random = () => 0.71; // Avoid critical hits during synthetic input.
      input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    } finally { Math.random = random; }
  }
  function stats(start) {
    const gaps = frames.filter(([t]) => t >= start && t < start+600).map(f => f[1]);
    const count = tasks.filter(t => t.startTime >= start && t.startTime < start+600).length;
    return gaps.length ? [Math.round(Math.max(...gaps)),gaps.filter(x => x >= 50).length,count] : null;
  }
  try {
    for (const [id,n,trigger] of cases) {
      for (let i=0;i<n;i++) key('a');
      await delay(700);
      served = null;
      const at = performance.now();
      key(trigger);
      await delay(220);
      const plate = document.querySelector('.ult-flight');
      const visible = el => el?.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
        el.getBoundingClientRect().width > 0;
      const read = tag => {
        const el = plate?.querySelector(tag);
        return visible(el) ? el.innerText : '-';
      };
      const notice = read('strong')+' / '+read('small');
      const glass = plate?.querySelector('svg path');
      const shape = visible(glass) ? glass.getAttribute('d')?.split('H')[0] : '';
      const icon = {'M7 9':0,'M3 10':3,'M13 5':4,'M9 10':5}[shape];
      await delay(530);
      tasks.push(...observer.takeRecords());
      rows.push({id,notice,served,icon,before:stats(at-600),after:stats(at)});
    }
    return rows;
  } finally {
    cancelAnimationFrame(raf);
    observer.disconnect();
    Drinks.prototype.serve = original;
  }
}

function report(rows) {
  const table = rows.map(({id,notice,served,icon,before,after},i) => {
    const [,,,expected,type] = cases[i];
    const ok = notice === expected && served === type && icon === type && before && after;
    const metric = j => [before,after].map(x => x?.[j] ?? 'NA').join('>');
    return {fail:!ok,line:['TEST',ok?'OK':'FAIL',id,notice,names[served]??'-',names[icon]??'-',
      metric(0),metric(1),metric(2),ok?'':expected+' '+names[type]].join('\t')};
  });
  console.log('TEST\tstatus\tcase\tnotice\tdrink~\ticon~\tmaxMs\tgaps50\tlongTasks\texpected');
  for (const row of table.sort((a,b)=>b.fail-a.fail)) console.log(row.line);
  if (table.some(r => r.fail)) process.exitCode = 1;
}

let step = 'load helpers';
async function run() {
  const root = process.cwd();
  const lib = name => import(pathToFileURL(path.join(root,'scripts/lib',name+'.mjs')));
  const {featureWorld} = await lib('feature-world');
  const {startServer} = await lib('testserver');
  const {launchBrowser,findBrowser} = await lib('cdp');
  step = 'create scratch world';
  const {world,home,keep,cleanup} = featureWorld('combo-probe');
  let browser, page;
  try {
    step = 'start mock server on 3944';
    const {base} = await startServer({root,world,keep,port:3944});
    step = 'launch Chrome/Edge';
    if (process.platform === 'win32') {
      process.env.CHROME_PATH = findBrowser() || '';
      for (const key of ['LOCALAPPDATA','APPDATA']) {
        process.env[key] = path.join(home,'AppData',key === 'APPDATA' ? 'Roaming' : 'Local');
        fs.mkdirSync(process.env[key],{recursive:true});
      }
    }
    browser = await launchBrowser({group:true,profiles:path.join(process.env.CRUNCH_SCRATCH,'combo-profiles')});
    step = 'open tab';
    keep.track(browser.pid,'browser',process.platform !== 'win32');
    page = await browser.page({width:1440,height:900});
    step = 'load Ultimate';
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
      const localFetch = window.fetch.bind(window);
      window.fetch = (url,...args) => new URL(url.url || url,location.href).origin === location.origin
        ? localFetch(url,...args) : Promise.resolve(new Response(null,{status:403}));
      localStorage.setItem('adhd-herness:lang','ja');
      localStorage.setItem('adhd-herness:settings:v1',JSON.stringify({ultimate:true}));
    `});
    await page.go(base+'/');
    const deadline = Date.now()+45000;
    while (!await page.eval("!!document.querySelector('#ult-room canvas') && !document.querySelector('#ult-arrival')?.open && !!document.querySelector('#input')")) {
      if (Date.now()>deadline) throw Error();
      await sleep(200);
    }
    await sleep(1200);
    step = 'measure notifications';
    report(await page.eval('('+measure.toString()+')('+JSON.stringify(cases)+')'));
  } finally {
    try {
      page?.close();
      if (browser) { await browser.close(); keep.stop(browser.pid); }
    } finally { await cleanup(); }
  }
}
run().catch(e => { console.error('ERROR during '+step+' or cleanup', e.name, e.stack?.match(/\w+\.mjs:\d+/)?.[0]); process.exitCode = 2; });
