// The page's two fonts, kept in this repository so the page never asks Google Fonts (or any other site) for them.
// For the maintainer only: the app never runs this, and it needs the internet.
//
//   node scripts/fetch-fonts.mjs
//
// What it does:
//  1. reads Google Fonts' CSS for FAMILIES (as a current Chrome: woff2 files split by unicode-range, so the page
//     downloads only the parts with the characters it shows)
//  2. downloads every file to web/fonts/<family>/<part>.<hash>.woff2 (hash: the first 8 hex of the file's sha256)
//  3. downloads each family's licence (OFL.txt from github.com/google/fonts) next to its files, and stops if a
//     family's licence there is not "OFL" (SIL Open Font License 1.1)
//  4. writes web/fonts/fonts.<hash>.css (the @font-face rules, font-display as Google gives it) and puts its name
//     into the <link> of web/index.html
//  5. removes the files of an earlier run that the new CSS no longer names (only *.woff2 in the family folders
//     and fonts.*.css in web/fonts)
// Every file name carries its content's hash, so the server lets browsers keep them for a year (serveStatic in
// server/index.js): a new run gives new names, and the page asks for those.
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'fonts');
const INDEX = path.join(ROOT, 'web', 'index.html');
// the families and weights the page uses (web/style.css: --display, --body, --mono)
const FAMILIES = 'family=DotGothic16&family=M+PLUS+1+Code:wght@400;700&display=swap';
const CSS_URL = `https://fonts.googleapis.com/css2?${FAMILIES}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LICENSE_BASE = 'https://raw.githubusercontent.com/google/fonts/main/ofl';

function get(url, headers = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': UA, ...headers } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) {
          res.resume();
          resolve(get(new URL(res.headers.location, url).href, headers, hops + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`${url} → HTTP ${res.statusCode}`));
          return;
        }
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => resolve(Buffer.concat(parts)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

const hash8 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
// "M PLUS 1 Code" → "mplus1code" (also the folder name google/fonts uses)
const slug = (family) => family.toLowerCase().replace(/[^a-z0-9]/g, '');
const prop = (body, name) => {
  const m = body.match(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : '';
};

// 1. Google's CSS: one @font-face per family × weight × part; a comment names the parts that are a script
// (latin, latin-ext, …), the numbered parts of the Japanese fonts carry their number in the file name (….12.woff2)
const css = (await get(CSS_URL)).toString('utf8');
const faces = [];
for (const m of css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g)) {
  const body = m[2];
  const src = body.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2)\)\s*format\(['"]woff2['"]\)/);
  const family = prop(body, 'font-family').replace(/^['"]|['"]$/g, '');
  if (!src || !family) throw new Error(`unexpected @font-face: ${body.slice(0, 200)}`);
  const num = src[1].match(/\.(\d+)\.woff2$/);
  faces.push({
    family,
    style: prop(body, 'font-style') || 'normal',
    weight: Number(prop(body, 'font-weight') || 400),
    display: prop(body, 'font-display') || 'swap',
    range: prop(body, 'unicode-range').replace(/\s*,\s*/g, ','),
    url: src[1],
    part: num ? num[1] : m[1] || '',
  });
}
if (!faces.length) throw new Error('Google Fonts sent no @font-face (did the User-Agent change what it sends?)');

// the same file for several weights is a variable font: one rule with the weight range (400 700) takes its place
const byUrl = new Map();
for (const f of faces) {
  const had = byUrl.get(f.url);
  if (!had) byUrl.set(f.url, { ...f, weights: [f.weight] });
  else if (had.family !== f.family || had.range !== f.range || had.style !== f.style) throw new Error(`one file, two different rules: ${f.url}`);
  else had.weights.push(f.weight);
}

// 2. the files
const families = [...new Set(faces.map((f) => f.family))];
const kept = new Set();
let total = 0;
let n = 0;
for (const f of byUrl.values()) {
  const dir = path.join(OUT, slug(f.family));
  fs.mkdirSync(dir, { recursive: true });
  const buf = await get(f.url);
  if (buf.subarray(0, 4).toString('latin1') !== 'wOF2') throw new Error(`not a woff2 file: ${f.url}`);
  const part = (f.part || `x${n}`).replace(/[^\w-]/g, '');
  f.file = `${slug(f.family)}/${part}.${hash8(buf)}.woff2`;
  fs.writeFileSync(path.join(OUT, f.file), buf);
  kept.add(path.join(OUT, f.file));
  total += buf.length;
  if (++n % 40 === 0) console.log(`  ${n} / ${byUrl.size} files`);
}

// 3. the licences
for (const family of families) {
  const meta = (await get(`${LICENSE_BASE}/${slug(family)}/METADATA.pb`)).toString('utf8');
  const lic = (meta.match(/^license:\s*"([^"]+)"/m) || [])[1];
  if (lic !== 'OFL') throw new Error(`${family}: google/fonts says the licence is "${lic || '?'}", not OFL; check it before shipping the files`);
  const text = await get(`${LICENSE_BASE}/${slug(family)}/OFL.txt`);
  if (!/SIL Open Font License,\s*Version 1\.1/.test(text.toString('utf8'))) throw new Error(`${family}: OFL.txt is not the SIL Open Font License 1.1`);
  fs.writeFileSync(path.join(OUT, slug(family), 'OFL.txt'), text);
}

// 4. the CSS: one rule per line, the order Google gives (the browser downloads a file only when the page shows a
// character in its unicode-range)
const rules = [...byUrl.values()].map((f) => {
  const lo = Math.min(...f.weights);
  const hi = Math.max(...f.weights);
  const weight = lo === hi ? String(lo) : `${lo} ${hi}`;
  return `@font-face{font-family:"${f.family}";font-style:${f.style};font-weight:${weight};font-display:${f.display};src:url(${f.file}) format("woff2");unicode-range:${f.range}}`;
});
const head = [
  `/* ${families.join(', ')}: from Google Fonts (${FAMILIES}), kept here so the page asks no other site for them.`,
  '   SIL Open Font License 1.1: the OFL.txt in each family\'s folder. Made by scripts/fetch-fonts.mjs: do not edit',
  '   by hand (the file names carry their content\'s hash; the server lets browsers keep them for a year). */',
];
const cssOut = `${head.join('\n')}\n${rules.join('\n')}\n`;
const cssName = `fonts.${hash8(Buffer.from(cssOut))}.css`;
fs.writeFileSync(path.join(OUT, cssName), cssOut);
kept.add(path.join(OUT, cssName));

const html = fs.readFileSync(INDEX, 'utf8');
const LINK = /\/fonts\/fonts\.[0-9a-f]{8}\.css/;
if (LINK.test(html)) {
  if (!html.includes(`/fonts/${cssName}`)) fs.writeFileSync(INDEX, html.replace(LINK, `/fonts/${cssName}`));
} else console.log(`! web/index.html has no /fonts/fonts.<hash>.css link: add <link rel="stylesheet" href="/fonts/${cssName}"> before /style.css`);

// 5. what an earlier run left
const removed = [];
for (const family of families) {
  const dir = path.join(OUT, slug(family));
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (name.endsWith('.woff2') && !kept.has(p)) (fs.unlinkSync(p), removed.push(path.relative(ROOT, p)));
  }
}
for (const name of fs.readdirSync(OUT)) {
  const p = path.join(OUT, name);
  if (/^fonts\.[0-9a-f]{8}\.css$/.test(name) && !kept.has(p)) (fs.unlinkSync(p), removed.push(path.relative(ROOT, p)));
}

const kb = (b) => `${(b / 1024).toFixed(0)} KB`;
console.log(`web/fonts: ${byUrl.size} files (${kb(total)}) for ${families.join(', ')}; web/fonts/${cssName} (${kb(Buffer.byteLength(cssOut))})`);
if (removed.length) console.log(`removed (no longer named): ${removed.length} files, e.g. ${removed.slice(0, 3).join(', ')}`);
