// Layout measurements of the website (site/) on wide screens, before (a commit) and after (the working tree): things an
// overflow check does not see. EDGE = a row does not line up with .wrap, LINES = a button or a heading is broken into
// more lines than it needs, NARROW = a paragraph or list column is very narrow for its font size. It also makes one
// sheet per language and width (one row per section, before | after). Run it from the repository (or give --root).
// The servers and the browser are stopped by the process ids it remembered (scripts/lib/testserver.mjs keeper).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `node wide.mjs --out <dir> [options]

Measures site/ at wide widths in ja and en, before (a commit) and after (the working tree).

  --out <dir>        where the PNG files, sheets and measure.json go (required; outside the repository)
  --widths 1920,2560,1440   widths in px (default)
  --langs ja,en      languages (default ja,en)
  --page <path>      the page (default /), e.g. /changelog
  --rev <commit>     the before side (default HEAD)
  --before <dir>     use this site folder as the before side instead of --rev
  --only-after       measure the working tree only (no before side)
  --wrap <css>       the element whose left and right edges are the reference (default .wrap)
  --rows <css>       more rows to compare with it (default ".bar,.strip,.agents ul")
  --one-line <css>   elements that must stay on one line (default "button,.btn,.tbtn,[role=tab],nav a")
  --tol <px>         allowed edge difference (default 2)
  --min-em <n>       narrowest column, in font sizes (default 10; checked on texts of 3 lines or more)
  --port <n>         the after side's port (default 4184; before uses the next one; 3939 is refused)
  --no-shots         measure only
  --root <dir>       the repository (default: the current folder)
  --dry-run          print the steps; start nothing
  --help             this text

Output: "PROB|SAME|NEW|FIXED <width> <lang> <kind> <where> <numbers>" lines, the sheets, then "done (...)" or "failed".
  NEW = only after, FIXED = only before, SAME = both, PROB = no before side.
Exit codes: 0 nothing left on the after side, 1 something left or a failure, 2 bad options.
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const o = { out: null, widths: [1920, 2560, 1440], langs: ['ja', 'en'], page: '/', rev: 'HEAD', before: null, onlyAfter: false, wrap: '.wrap', rows: '.bar,.strip,.agents ul', oneLine: 'button,.btn,.tbtn,[role=tab],nav a', tol: 2, minEm: 10, port: 4184, shots: true, root: process.cwd(), dry: false, help: false };
  const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
  const withValue = {
    '--out': (v) => (o.out = path.resolve(v)), '--widths': (v) => (o.widths = list(v).map(Number)), '--langs': (v) => (o.langs = list(v)),
    '--page': (v) => (o.page = v), '--rev': (v) => (o.rev = v), '--before': (v) => (o.before = path.resolve(v)), '--wrap': (v) => (o.wrap = v),
    '--rows': (v) => (o.rows = v), '--one-line': (v) => (o.oneLine = v), '--tol': (v) => (o.tol = Number(v)), '--min-em': (v) => (o.minEm = Number(v)),
    '--port': (v) => (o.port = Number(v)), '--root': (v) => (o.root = path.resolve(v)),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--only-after') o.onlyAfter = true;
    else if (a === '--no-shots') o.shots = false;
    else if (withValue[a]) {
      if (argv[i + 1] == null || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`);
      withValue[a](argv[++i]);
    } else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.out) throw new Error('--out <dir> is needed (your scratch folder)');
  if (!o.widths.length || o.widths.some((w) => !Number.isInteger(w) || w < 900 || w > 3840)) throw new Error('--widths wants numbers 900–3840 (for narrower screens use site-shot.mjs)');
  if (!o.langs.length || o.langs.some((l) => !['ja', 'en'].includes(l))) throw new Error('--langs wants ja and/or en');
  if (!o.page.startsWith('/') || o.page.startsWith('//')) throw new Error('--page wants a path that starts with one /');
  if (!/^[\w][\w./~^-]*$/.test(o.rev)) throw new Error('--rev wants a commit, branch or tag');
  if (!(o.tol >= 0) || !(o.minEm > 0)) throw new Error('--tol and --min-em want numbers');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65534 || [o.port, o.port + 1].includes(3939)) throw new Error('--port wants 1024–65534, and not 3939 (the server in daily use) or 3938');
  if (!fs.existsSync(path.join(o.root, 'scripts', 'site-serve.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  if (o.before && !fs.existsSync(path.join(o.before, 'index.html'))) throw new Error('--before has no index.html');
  // the real path of a folder that may not exist yet: its nearest existing parent decides
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { const up = path.dirname(p); return up === p ? p : path.join(real(up), path.basename(p)); } };
  const rel = path.relative(real(o.root), real(o.out));
  if (!rel || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel))) throw new Error('--out must be outside the repository (use your scratch folder)');
  return o;
}

// runs in the page
function measure({ wrap, rows, oneLine, tol, minEm }) {
  const round = (n) => Math.round(n * 10) / 10;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  };
  const loose = (el) => ['absolute', 'fixed'].includes(getComputedStyle(el).position);
  const name = (el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : '') + [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
  const where = (el) => {
    const sec = el.closest('section,header,footer');
    return (sec && sec !== el ? `${sec.id ? `#${sec.id}` : name(sec)} ` : '') + name(el);
  };
  const text = (s) => `"${s.trim().replace(/\s+/g, ' ').slice(0, 24)}"`;
  const content = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { l: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft), r: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight) };
  };
  const found = [];
  const seen = {};
  const add = (kind, el, extra, numbers) => {
    const base = `${where(el)}${extra ? ` ${extra}` : ''}`;
    const n = (seen[kind + base] = (seen[kind + base] || 0) + 1);
    found.push({ kind, at: n > 1 ? `${base} (${n})` : base, numbers });
  };

  // 1. edges: the most common left / right of the wraps is the reference
  const wraps = [...document.querySelectorAll(wrap)].filter(visible);
  const most = (a) => { const c = new Map(); a.forEach((x) => c.set(x, (c.get(x) || 0) + 1)); return [...c].sort((x, y) => y[1] - x[1])[0]?.[0]; };
  const ref = wraps.length ? { l: most(wraps.map((w) => round(content(w).l))), r: most(wraps.map((w) => round(content(w).r))) } : null;
  let edgeRows = 0;
  if (ref) {
    // rows inside a wrap: grid / flex children that have the whole line to themselves (not one column of several)
    const beside = (a, b) => { const p = a.getBoundingClientRect(); const q = b.getBoundingClientRect(); return p.top < q.bottom - 1 && q.top < p.bottom - 1; };
    const inner = wraps.flatMap((w) => {
      const kids = [...w.children].filter((c) => visible(c) && !loose(c));
      return kids.filter((c) => /grid|flex/.test(getComputedStyle(c).display) && !kids.some((d) => d !== c && beside(c, d)));
    });
    const extra = rows ? [...document.querySelectorAll(rows)].filter(visible) : [];
    for (const el of new Set([...wraps, ...inner, ...extra])) {
      edgeRows++;
      const isInner = inner.includes(el) && !wraps.includes(el);
      const box = isInner ? el.getBoundingClientRect() : null;
      const e = box ? { l: box.left, r: box.right } : content(el);
      const off = [];
      const note = (side, v, what) => { if (Math.abs(v - ref[side]) > tol) off.push(`${what} ${side === 'l' ? 'left' : 'right'} ${round(v)} (${wrap} ${ref[side]})`); };
      note('l', e.l, 'box');
      note('r', e.r, 'box');
      // the columns inside a row: the first starts at the left edge, the last ends at the right edge
      const kids = [...el.children].filter((c) => visible(c) && !loose(c)).map((c) => c.getBoundingClientRect());
      const columns = /grid/.test(getComputedStyle(el).display) && kids.some((a) => kids.some((b) => b.left >= a.right - 1 && b.top < a.bottom && b.bottom > a.top));
      if (columns && !off.length) {
        note('l', Math.min(...kids.map((k) => k.left)), 'columns');
        note('r', Math.max(...kids.map((k) => k.right)), 'columns');
      }
      if (off.length) add('EDGE', el, '', off.join(', '));
    }
  }

  // 2. lines: counted inside each text node, so a button with a label and a small second label is not "broken"
  const textNodes = (el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const out = [];
    while (w.nextNode()) if (w.currentNode.data.trim() && visible(w.currentNode.parentElement)) out.push(w.currentNode);
    return out;
  };
  const linesOf = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = [];
    for (const r of range.getClientRects()) {
      if (r.width < 1) continue;
      const line = lines.find((l) => Math.min(l.b, r.bottom) - Math.max(l.t, r.top) > r.height / 2);
      if (line) line.w += r.width;
      else lines.push({ t: r.top, b: r.bottom, w: r.width });
    }
    return lines;
  };
  const singles = [...document.querySelectorAll(oneLine)].filter(visible);
  for (const el of singles) {
    for (const n of textNodes(el)) {
      const k = linesOf(n).length;
      if (k > 1) add('LINES', el, text(n.data), `${k} lines, 1 expected, width ${round(el.getBoundingClientRect().width)}`);
    }
  }
  const heads = [...document.querySelectorAll('h1,h2,h3,h4')].filter((h) => visible(h) && !h.closest(oneLine));
  for (const h of heads) {
    // in a grid or flex parent the heading's own box is its column; else the parent's (a max-width on the heading counts)
    const room = content(/grid|flex|contents/.test(getComputedStyle(h.parentElement).display) ? h : h.parentElement);
    for (const n of textNodes(h)) {
      const l = linesOf(n);
      // the space at a line break has no width: add it back (about 0.3 em)
      const space = /\S\s+\S/.test(n.data) ? parseFloat(getComputedStyle(h).fontSize) * 0.3 : 0;
      const need = l.reduce((s, x) => s + x.w, 0) + (l.length - 1) * space;
      if (l.length > 1 && need <= room.r - room.l) add('LINES', h, text(n.data), `${l.length} lines, one line needs ${round(need)} and its column has ${round(room.r - room.l)}`);
    }
  }

  // 3. narrow columns: content width / font size, for texts of 3 lines or more
  const texts = [...document.querySelectorAll('p,li,dd,figcaption,blockquote')].filter((el) => visible(el) && !el.closest('button') && !el.querySelector('p,ul,ol,div,h3,h4'));
  for (const el of texts) {
    const nodes = textNodes(el);
    const count = Math.max(0, ...nodes.map((n) => linesOf(n).length));
    if (count < 3) continue;
    if (getComputedStyle(el).overflow !== 'visible' && el.scrollHeight > el.clientHeight + 2) continue; // cut off on purpose
    const c = content(el);
    const size = parseFloat(getComputedStyle(el).fontSize);
    const em = (c.r - c.l) / size;
    if (em < minEm) add('NARROW', el, text(el.textContent), `${round(em)} em (width ${round(c.r - c.l)} / font ${round(size)}), ${count} lines`);
  }

  const sections = [...document.querySelectorAll('header.top,main > section,section,footer')]
    .filter((s, i, a) => visible(s) && a.indexOf(s) === i && !s.parentElement.closest('section'))
    .map((s) => { const r = s.getBoundingClientRect(); return { id: s.id || name(s), y: Math.round(r.top + scrollY), h: Math.round(r.height) }; });
  const faces = [...document.fonts];
  return { ref, counts: { edges: edgeRows, buttons: singles.length, headings: heads.length, texts: texts.length }, found, sections, height: document.documentElement.scrollHeight, fonts: { loaded: faces.filter((f) => f.status === 'loaded').length, failed: faces.filter((f) => f.status === 'error').length } };
}

// git archive <rev> site | tar -x, without a shell (tar gets no path, only its working folder)
async function checkout(root, rev, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const git = spawn('git', ['-C', root, 'archive', '--format=tar', rev, 'site'], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const tar = spawn('tar', ['-xf', '-'], { cwd: dir, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  tar.stdin.on('error', () => {}); // tar ended early: its exit code tells
  git.stdout.pipe(tar.stdin);
  const end = (p) => new Promise((resolve, reject) => { p.on('error', reject); p.on('close', resolve); });
  const [g, t] = await Promise.all([end(git), end(tar)]);
  if (g !== 0 || t !== 0) throw new Error(`git archive ${rev} failed (git exit ${g}, tar exit ${t})`);
  return path.join(dir, 'site');
}

async function until(page, expression, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await page.eval(expression).catch(() => false)) return true;
  return false;
}

const viewHeight = (w) => Math.max(900, Math.round((w * 9) / 16));

async function visit(browser, contextId, o, job) {
  const { side, w, lang, port } = job;
  const page = await browser.page({ width: w, height: viewHeight(w), contextId });
  try {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.go(`http://127.0.0.1:${port}${o.page}`);
    if (!(await until(page, `location.pathname === ${JSON.stringify(o.page)} && document.readyState === 'complete' && !!document.getElementById('lang')`, 15000))) throw new Error('the page did not load in 15 s (or it has no #lang button)');
    for (let i = 0; i < 2 && (await page.eval('document.documentElement.lang')) !== lang; i++) {
      await page.eval(`document.getElementById('lang').click()`);
      await sleep(300);
    }
    if ((await page.eval('document.documentElement.lang')) !== lang) throw new Error(`the language button did not switch to ${lang}`);
    // lazy images and web fonts change the layout: load them before measuring (at most 8 s)
    await page.eval(`(async () => {
      const images = [...document.images];
      images.forEach((i) => { i.loading = 'eager'; });
      const all = Promise.all([document.fonts.ready, ...images.map((i) => i.decode().catch(() => {}))]);
      await Promise.race([all, new Promise((r) => setTimeout(r, 8000))]);
    })()`);
    await sleep(500);
    const m = await page.eval(`(${measure})(${JSON.stringify({ wrap: o.wrap, rows: o.rows, oneLine: o.oneLine, tol: o.tol, minEm: o.minEm })})`);
    const r = { ...job, ...m, errors: page.errors.length };
    if (o.shots) {
      r.png = `${side}-${lang}-${w}.png`;
      r.shotHeight = m.height;
      const scale = Math.min(1, 16000 / m.height); // Chrome repeats the picture beyond 16384 px: a longer page is shot smaller
      const s = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: r.shotHeight, scale } });
      if (s.error) throw new Error(s.error.message);
      fs.writeFileSync(path.join(o.out, r.png), Buffer.from(s.result.data, 'base64'));
    }
    return r;
  } finally {
    page.close();
  }
}

// one sheet per language and width: a row per section, before | after, cut out of the full-page pictures
async function sheet(browser, o, lang, w, sides) {
  const cell = 900;
  const k = cell / w;
  const ids = [...new Set([...sides].reverse().flatMap((s) => s.sections.map((x) => x.id)))];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const cut = (s, id) => {
    const x = s.sections.find((q) => q.id === id);
    if (!x) return '<div class="none">not on this side</div>';
    return `<div style="height:${Math.round(x.h * k)}px;background:url(${s.png}) 0 ${-x.y * k}px / ${cell}px ${s.shotHeight * k}px no-repeat"></div>`;
  };
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:12px;background:#444;color:#fff;font:16px sans-serif;width:${sides.length * (cell + 12)}px}.r{display:flex;gap:12px;align-items:flex-start}.r>div{width:${cell}px;flex:none}p{margin:14px 0 4px}.none{background:#222;padding:20px;box-sizing:border-box}</style>
<p>${lang} ${w}px: ${sides.map((s) => s.side).join(' | ')}</p>${ids.map((id) => `<p>${esc(id)}</p><div class="r">${sides.map((s) => cut(s, id)).join('')}</div>`).join('\n')}`;
  const base = path.join(o.out, `sheet-${lang}-${w}`);
  fs.writeFileSync(`${base}.html`, html);
  const page = await browser.page({ width: sides.length * (cell + 12) + 24, height: 900 });
  try {
    await page.go(pathToFileURL(`${base}.html`).href);
    if (!(await until(page, `location.protocol === 'file:' && document.readyState === 'complete'`, 15000))) throw new Error(`sheet ${lang} ${w} did not load`);
    const height = Math.min(16000, await page.eval('document.documentElement.scrollHeight'));
    const s = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: sides.length * (cell + 12) + 24, height, scale: 1 } });
    if (s.error) throw new Error(s.error.message);
    fs.writeFileSync(`${base}.png`, Buffer.from(s.result.data, 'base64'));
    console.log(`sheet ${base}.png`);
  } finally {
    page.close();
  }
}

// n at a time; the results keep the order of the list
async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    return 2;
  }
  if (o.help) return void process.stdout.write(HELP) || 0;
  const sides = o.onlyAfter ? ['after'] : ['before', 'after'];
  const jobs = o.widths.flatMap((w) => o.langs.flatMap((lang) => sides.map((side) => ({ side, w, lang, port: side === 'after' ? o.port : o.port + 1 }))));
  console.error([
    ...(o.onlyAfter ? [] : [`before = ${o.before ? 'the --before folder' : `git archive ${o.rev} site, unpacked into --out`}; after = the working tree`]),
    `serve ${sides.join(' and ')} on port ${sides.map((s) => (s === 'after' ? o.port : o.port + 1)).join(' and ')}, start a headless Chrome / Edge`,
    `measure ${o.page} ${jobs.length} times, 4 at a time (${o.widths.join(', ')} px; ${o.langs.join(', ')}): EDGE, LINES, NARROW`,
    ...(o.shots ? [`make ${o.widths.length * o.langs.length} sheets (one per language and width)`] : []),
    'stop the browser and the servers (their own process ids)',
  ].map((s, i) => `${i + 1}. ${s}`).join('\n'));
  if (o.dry) return void console.log('(dry run: nothing started)') || 0;

  const lib = (f) => import(pathToFileURL(path.join(o.root, 'scripts', 'lib', f)).href);
  const { keeper, portAnswers } = await lib('testserver.mjs');
  const { launchBrowser } = await lib('cdp.mjs');
  const started = Date.now();
  const keep = keeper({ log: (...a) => console.error(...a) });
  const servers = [];
  let browser = null;
  let tmp = null;
  let left = 0;
  try {
    for (const { port } of jobs.slice(0, sides.length)) if (await portAnswers(port)) throw new Error(`port ${port} already answers: give another --port`);
    fs.mkdirSync(o.out, { recursive: true });
    const folders = { after: path.join(o.root, 'site') };
    if (!o.onlyAfter) folders.before = o.before || (await checkout(o.root, o.rev, (tmp = fs.mkdtempSync(path.join(o.out, 'before-')))));
    for (const side of sides) {
      const port = side === 'after' ? o.port : o.port + 1;
      const p = spawn(process.execPath, [path.join(o.root, 'scripts', 'site-serve.mjs'), folders[side], String(port)], { stdio: 'ignore', windowsHide: true });
      keep.track(p.pid, `site server (${side})`);
      servers.push(p);
      for (let i = 0; !(await portAnswers(port)); i++) {
        if (p.exitCode !== null || i > 40) throw new Error(`the site server (${side}) did not start on port ${port}`);
        await sleep(150);
      }
    }
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    // a browser context per language: the page saves the language, and the pages run at the same time
    const contexts = {};
    for (const lang of o.langs) contexts[lang] = (await browser.createContext()).id || undefined;
    const results = await pool(jobs, 4, async (job) => {
      try {
        return await visit(browser, contexts[job.lang], o, job);
      } catch (e) {
        throw new Error(`${job.side} ${job.lang} ${job.w}: ${e.message}`);
      }
    });
    const total = { NEW: 0, SAME: 0, FIXED: 0, PROB: 0 };
    for (const r of results) {
      const c = r.counts;
      console.log(`info ${r.w} ${r.lang} ${r.side}: ${o.wrap} ${r.ref ? `${r.ref.l}–${r.ref.r}` : 'not found, EDGE skipped'}; checked ${c.edges} rows, ${c.buttons} buttons, ${c.headings} headings, ${c.texts} texts; ${r.fonts.loaded} fonts`);
      if (!r.fonts.loaded || r.fonts.failed) console.log(`WARN ${r.w} ${r.lang} ${r.side}: web fonts missing (${r.fonts.loaded} loaded, ${r.fonts.failed} failed): the line counts are not those of the real page`);
      if (r.errors) console.log(`WARN ${r.w} ${r.lang} ${r.side}: ${r.errors} page error(s)`);
    }
    for (const a of results.filter((r) => r.side === 'after')) {
      const b = results.find((r) => r.side === 'before' && r.w === a.w && r.lang === a.lang);
      const key = (f) => `${f.kind} ${f.at}`;
      const line = (tag, f, was) => { total[tag]++; console.log(`${tag} ${a.w} ${a.lang} ${key(f)}: ${was && was.numbers !== f.numbers ? `${was.numbers} → ` : ''}${f.numbers}`); };
      for (const f of a.found) {
        const was = b && b.found.find((x) => key(x) === key(f));
        line(!b ? 'PROB' : was ? 'SAME' : 'NEW', f, was);
      }
      if (b) for (const f of b.found) if (!a.found.some((x) => key(x) === key(f))) line('FIXED', f);
    }
    left = total.NEW + total.SAME + total.PROB;
    fs.writeFileSync(path.join(o.out, 'measure.json'), JSON.stringify(results, null, 1));
    if (o.shots) await pool(o.langs.flatMap((lang) => o.widths.map((w) => ({ lang, w }))), 3, ({ lang, w }) => sheet(browser, o, lang, w, sides.map((s) => results.find((r) => r.side === s && r.lang === lang && r.w === w))));
    console.log(`done (${left} left${o.onlyAfter ? '' : `: ${total.NEW} NEW, ${total.SAME} SAME; ${total.FIXED} FIXED`}) in ${Math.round((Date.now() - started) / 1000)} s`);
    return left ? 1 : 0;
  } catch (e) {
    console.log(`✗ ${e.message}\nfailed`);
    return 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    for (const p of servers) await keep.stopAndWait(p.pid);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); // the folder this run made
  }
}

// exit right away: an idle socket to the stopped browser would keep the process waiting
process.exit(await main());
