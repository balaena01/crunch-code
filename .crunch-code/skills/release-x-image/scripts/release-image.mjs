import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../../../scripts/lib/cdp.mjs';

const repo = fs.realpathSync(fileURLToPath(new URL('../../../../', import.meta.url)));
const assets = path.join(repo, 'site/assets/img');
const fonts = path.join(repo, 'web/fonts');
const references = ['crunch-logo.webp', 'cutin-win.png', 'og.png', 'trailer-poster.webp'];
const languages = ['ja', 'en'];
const width = 1600;
const height = 900;
const maxBytes = 5_000_000;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const publicSite = 'crunchcode.app';
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readRepo = (relative) => fs.readFileSync(path.join(repo, relative), 'utf8');
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function inside(parent, child) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const relative = path.relative(norm(parent), norm(child));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function outputDirectory(value, create) {
  if (!value || !path.isAbsolute(value)) throw new Error('Use an absolute work directory outside the repository.');
  const dir = path.resolve(value);
  let ancestor = dir;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Work directory root does not exist.');
    ancestor = parent;
  }
  const resolved = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, dir));
  if (inside(repo, dir) || inside(repo, resolved)) throw new Error('The work directory must be outside the repository.');
  if (create) fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function workFile(dir, ...parts) {
  const file = path.join(dir, ...parts);
  let entry = dir;
  for (const part of parts) {
    entry = path.join(entry, part);
    if (fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Work files and subdirectories must not be symbolic links.');
    }
  }
  return file;
}

function rejectPrivateCopy(value) {
  const account = os.userInfo().username.normalize('NFKC').toLowerCase();
  const text = value.normalize('NFKC').toLowerCase();
  const words = text.split(/[^\p{L}\p{N}\p{M}_-]+/u);
  const localPath = /(?:\b[a-z]:[\\/]|\\\\[^\s\\]+\\|\bfile:\/\/|(?:^|[\s(])(?:~\/|\/(?:home|users|mnt|tmp|private|var|root)\/))/i;
  if (localPath.test(text) || (account && words.includes(account))) {
    throw new Error('Release copy contains a local path or the local account name.');
  }
}

function prepare(dir) {
  const { version } = readJson(path.join(repo, 'package.json'));
  const latest = readJson(path.join(repo, 'site/latest.json'));
  if (!versionPattern.test(version) || version !== latest.version) {
    throw new Error('package.json and site/latest.json must agree on the release version.');
  }
  const copyFile = workFile(dir, 'copy.json');
  if (fs.existsSync(copyFile) && readJson(copyFile).version !== version) {
    throw new Error('Use a fresh work directory for each release.');
  }

  const notes = {};
  for (const lang of languages) {
    const rows = latest.notes?.[lang];
    if (!Array.isArray(rows) || rows.length === 0 || rows.some((row) => typeof row !== 'string' || !row.trim())) {
      throw new Error(`Missing or invalid ${lang} release notes in site/latest.json.`);
    }
    for (const row of rows) rejectPrivateCopy(row);
    notes[lang] = rows.slice(0, 4);
  }

  const siteCss = readRepo('site/style.css');
  const brand = readRepo('docs/brand-guidelines.md');
  const siteColor = cssColor(siteCss, 'bg');
  const brandColors = [...new Set(brand.match(/#[0-9a-f]{6}\b/gi))].slice(0, 6).join(', ');
  const context = languages.map((lang) => latest.notes[lang].map((row) => `- ${row}`).join('\n')).join('\n\n');
  const prompt = `Create one landscape 16:9 background illustration for the Crunch Code release v${version}.\n
Choose one highlight from the release notes below and use it to decide the setting, props and pose. Use cutin-win.png as the character reference for Yaseki Kujira, and trailer-poster.webp and og.png as references for mood only. The official logo will be added later. Match her white hair with cyan tips, cyan spiral eyes, tan skin, navy scarf with cyan stripes and white duffle coat with the circular sleeve insignia. Use deliberate pixel clusters, restrained dithering and subtle CRT scanlines. Use a near-black base (${siteColor}), cyan emphasis and small arcade color accents (${brandColors}).\n
Place the mascot and the main action on the right, with breathing room around the head and at the edges. Keep the left 48% near-black, quiet and empty from top to bottom for a logo, large version number and release copy. Paint only the illustration. No words, numbers, lettering, pseudo-text, logos, signatures, watermarks or readable interface elements anywhere.\n
Public Japanese and English release notes for visual inspiration only. Do not draw these words:\n${context}\n`;
  fs.mkdirSync(workFile(dir, 'refs'), { recursive: true });
  for (const name of references) fs.copyFileSync(path.join(assets, name), workFile(dir, 'refs', name));
  fs.writeFileSync(workFile(dir, 'prompt.txt'), prompt);
  if (!fs.existsSync(copyFile)) writeJson(copyFile, { version, notes });
  console.log(`Prepared v${version}: prompt.txt, copy.json, refs/`);
}

function cssColor(css, name) {
  const color = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\b`, 'i'))?.[1];
  if (!color) throw new Error(`Missing site palette variable --${name}.`);
  return color;
}

function readCopy(dir) {
  const copy = readJson(workFile(dir, 'copy.json'));
  if (typeof copy.version !== 'string' || !versionPattern.test(copy.version)) throw new Error('Invalid copy version.');
  for (const lang of languages) {
    const rows = copy.notes?.[lang];
    if (!Array.isArray(rows) || rows.length < 3 || rows.length > 4 ||
        rows.some((row) => typeof row !== 'string' || !row.trim() || /[\r\n]/.test(row))) {
      throw new Error(`copy.json needs three or four nonempty single-line ${lang} items.`);
    }
    for (const row of rows) rejectPrivateCopy(row);
  }
  return copy;
}

const htmlText = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const stem = (version, lang) => `release-v${version}-${lang}`;

function renderHtml(template, css, { version, notes }, lang) {
  const tier = css.match(/:root\[data-tier="1"\]\s*\{([^}]+)\}/)?.[1] ?? '';
  const label = `v${version}`;
  const fields = {
    LANG: lang,
    VERSION: label,
    VERSION_SIZE: Math.max(32, Math.min(112, Math.floor(1200 / label.length))),
    WIDTH: width,
    HEIGHT: height,
    NOTES: notes[lang].map((row) => `<li>${htmlText(row.trim())}</li>`).join('\n'),
    SITE: publicSite,
    BG: cssColor(css, 'bg'),
    INK: cssColor(css, 'ink'),
    INK2: cssColor(css, 'ink2'),
    ACCENT: cssColor(tier, 'acc'),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => fields[key]);
}

async function serve(pages, art, artType) {
  const fontStyle = fs.readdirSync(fonts).find((file) => /^fonts\.[\da-f]+\.css$/i.test(file));
  if (!fontStyle) throw new Error('The vendored site font stylesheet is missing.');
  const logo = fs.readFileSync(path.join(assets, 'crunch-logo.webp'));
  const server = http.createServer((req, res) => {
    const route = req.url;
    const fontFile = route === '/fonts/site.css' ? fontStyle :
      /^\/fonts\/(?:dotgothic16|mplus1code)\/[\w.-]+\.woff2$/.test(route) ? route.slice('/fonts/'.length) : null;
    if (pages.has(route)) res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(pages.get(route));
    else if (route === '/art') res.writeHead(200, { 'Content-Type': artType }).end(art);
    else if (route === '/logo') res.writeHead(200, { 'Content-Type': imageTypes['.webp'] }).end(logo);
    else if (fontFile && fs.existsSync(path.join(fonts, fontFile))) {
      res.writeHead(200, { 'Content-Type': route.endsWith('.css') ? 'text/css' : 'font/woff2' });
      res.end(fs.readFileSync(path.join(fonts, fontFile)));
    } else res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

async function measure(page, lang) {
  const result = await page.eval(`(async () => {
    const drawing = document.querySelector('.card');
    const area = document.querySelector('.copy');
    const notes = [...document.querySelectorAll('li')];
    const version = document.querySelector('h1');
    const domain = document.querySelector('.domain');
    const text = [version, ...notes, domain].map((element) => element.textContent);
    const loaded = await Promise.all([
      document.fonts.load(getComputedStyle(version).font, version.textContent),
      document.fonts.load('400 31px "M PLUS 1 Code"', text.slice(1).join(' ')),
      ...[...document.images].map((img) => img.decode()),
    ]);
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = area.getBoundingClientRect();
    const elements = [document.querySelector('.logo'), version, ...notes, domain];
    const overflow = elements.flatMap((element, index) => {
      const next = elements[index + 1]?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const ink = element.matches('img') ? box : range.getBoundingClientRect();
      const tooTall = notes.includes(element) &&
        element.clientHeight > parseFloat(getComputedStyle(element).lineHeight) * 2 + 1;
      const spills = [box, ink].some(({ left, right, top, bottom }) =>
        left < bounds.left || right > bounds.right || top < bounds.top || bottom > bounds.bottom);
      return spills || tooTall || (next && ink.bottom > next.top)
        ? [element.matches('li') ? 'item ' + (index - 1) : element.localName]
        : [];
    });
    return {
      width: drawing.clientWidth, height: drawing.clientHeight, overflow, text,
      fonts: loaded[0].length > 0 && loaded[1].length > 0,
      artworkRatio: document.querySelector('.art').naturalWidth / document.querySelector('.art').naturalHeight,
    };
  })()`);
  if (result.overflow.length) {
    throw new Error(`${lang}: layout overflow (${result.overflow.join(', ')}). Shorten the copy in copy.json.`);
  }
  if (!result.fonts || result.width !== width || result.height !== height) throw new Error(`${lang}: font or canvas check failed.`);
  if (Math.abs(result.artworkRatio / (width / height) - 1) > 0.15) {
    throw new Error('Use landscape artwork close to 16:9 to preserve the composition.');
  }
  for (const line of result.text) rejectPrivateCopy(line);
  return result;
}

function inspectPng(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Expected a PNG screenshot.');
  }
  if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height || bytes.length >= maxBytes) {
    throw new Error(`Expected ${width}×${height} PNG smaller than ${maxBytes} bytes.`);
  }
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function render(dir, artPath) {
  if (!artPath || !path.isAbsolute(artPath)) throw new Error('Pass the absolute artwork path.');
  const artType = imageTypes[path.extname(artPath).toLowerCase()];
  if (!artType) throw new Error('Artwork must be PNG, JPEG or WebP.');
  const art = fs.readFileSync(artPath);
  const copy = readCopy(dir);
  const template = fs.readFileSync(new URL('./card.html', import.meta.url), 'utf8');
  const css = readRepo('site/style.css');
  const pages = new Map();
  for (const lang of languages) {
    const file = `${stem(copy.version, lang)}.html`;
    const html = renderHtml(template, css, copy, lang);
    fs.writeFileSync(workFile(dir, file), html);
    pages.set(`/${file}`, html);
  }

  const server = await serve(pages, art, artType);
  let browser;
  try {
    browser = await launchBrowser({ profiles: workFile(dir, 'browser') });
    if (!browser) throw new Error('No Chrome / Edge / Chromium found (set CHROME_PATH).');
    const results = {};
    for (const lang of languages) {
      const name = stem(copy.version, lang);
      const page = await browser.page({ width, height });
      try {
        await page.go(`http://127.0.0.1:${server.address().port}/${name}.html`);
        const ready = await page.eval(`new Promise((resolve) => {
          const until = Date.now() + 10000;
          function wait() {
            if (document.querySelector('.card') && document.readyState === 'complete') resolve(true);
            else if (Date.now() >= until) resolve(false);
            else setTimeout(wait, 30);
          }
          wait();
        })`);
        if (!ready) throw new Error(`${lang}: card did not load.`);
        const layout = await measure(page, lang);
        const file = workFile(dir, `${name}.png`);
        await page.shot(file);
        results[lang] = { ...layout, ...inspectPng(file) };
      } finally {
        await page.send('Page.close').catch(() => {});
        page.close();
      }
    }
    writeJson(workFile(dir, 'qa.json'), { version: copy.version, results });
  } finally {
    try {
      await browser?.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

function check(dir) {
  const copy = readCopy(dir);
  const qa = readJson(workFile(dir, 'qa.json'));
  if (qa.version !== copy.version) throw new Error('The render report is for another release.');
  for (const lang of languages) {
    const file = `${stem(copy.version, lang)}.png`;
    const result = qa.results?.[lang];
    const png = inspectPng(workFile(dir, file));
    const expectedText = [`v${copy.version}`, ...copy.notes[lang].map((row) => row.trim()), publicSite];
    if (result?.overflow?.length !== 0 || !result.fonts || result.width !== width || result.height !== height ||
        result.sha256 !== png.sha256 || JSON.stringify(result.text) !== JSON.stringify(expectedText)) {
      throw new Error(`${lang}: copy or PNG does not match the verified render. Run render again.`);
    }
    console.log(`${file}: ${width}×${height}, ${png.bytes} bytes, copy and layout OK`);
  }
}

try {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: release-image.mjs prepare|check <work-dir> | render <work-dir> <artwork>');
    process.exit(0);
  }
  const [command, out, art, ...extra] = argv;
  if (extra.length || !out || !['prepare', 'render', 'check'].includes(command) || (command === 'render') !== Boolean(art)) {
    throw new Error('Usage: release-image.mjs prepare|check <work-dir> | render <work-dir> <artwork>');
  }
  const dir = outputDirectory(out, command === 'prepare');
  if (command === 'prepare') prepare(dir);
  if (command === 'render') await render(dir, art);
  if (command === 'check') check(dir);
} catch (error) {
  console.error(error.code ? `Release image failed (${error.code}). Check the inputs and work directory.` : error.message);
  process.exitCode = 1;
}
