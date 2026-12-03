// Temml (LaTeX → MathML, MIT licence), kept in this repository so the LOG draws maths without asking any other site
// and without an npm dependency. For the maintainer only: the app never runs this, and it needs the internet.
//
//   node scripts/fetch-temml.mjs
//
// What it does:
//  1. downloads the npm package of VERSION from registry.npmjs.org
//  2. stops unless the file's sha512 is INTEGRITY (the "dist.integrity" npm gives for that version:
//     npm view temml@<version> dist.integrity)
//  3. writes FILES from the package to web/vendor/temml/ (the converter, its CSS, the one font its CSS names, the
//     licence) and VERSION.txt (the version and the hash)
// To move to a new version: change VERSION and INTEGRITY, run it, and check the LOG's maths (docs/guide/sessions.md).
// web/js/markdown.js loads these files only when a message has maths in it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const VERSION = '0.14.0';
const INTEGRITY = 'sha512-tz1LW/5IZpThK8c7ZpdTSH/n56eAj+ThirLieErtKxYC3EKCIiB4sKdRUehAgH+fQmvIKqMfP3gqTLBdLpy9zw==';
const URL_ = `https://registry.npmjs.org/temml/-/temml-${VERSION}.tgz`;
// path in the package → file name in web/vendor/temml/
const FILES = { 'package/dist/temml.min.js': 'temml.min.js', 'package/dist/Temml-Local.css': 'Temml-Local.css', 'package/dist/Temml.woff2': 'Temml.woff2', 'package/LICENSE': 'LICENSE' };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'vendor', 'temml');

function get(url, hops = 0) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'crunch-code-fetch-temml' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) {
          res.resume();
          resolve(get(new URL(res.headers.location, url).href, hops + 1));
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

// the files of a tar archive (ustar: 512-byte headers, the data padded to 512), by their paths
function untar(buf) {
  const files = new Map();
  for (let at = 0; at + 512 <= buf.length; ) {
    const head = buf.subarray(at, at + 512);
    if (head.every((b) => b === 0)) break;
    const str = (from, len) => head.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const type = String.fromCharCode(head[156] || 48);
    if (type === '0' || type === '\0') files.set(name, buf.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const tgz = await get(URL_);
const got = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`;
if (got !== INTEGRITY) {
  console.error(`temml ${VERSION}: the download's hash is ${got}, not ${INTEGRITY}. Nothing was written.`);
  process.exit(1);
}
const files = untar(zlib.gunzipSync(tgz));
const missing = Object.keys(FILES).filter((p) => !files.has(p));
if (missing.length) {
  console.error(`temml ${VERSION}: the package has no ${missing.join(', ')}. Nothing was written.`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
for (const [from, to] of Object.entries(FILES)) {
  fs.writeFileSync(path.join(OUT, to), files.get(from));
  console.log(`${path.relative(ROOT, path.join(OUT, to))}  ${files.get(from).length} bytes`);
}
fs.writeFileSync(path.join(OUT, 'VERSION.txt'), `temml ${VERSION} from ${URL_}\n${INTEGRITY}\n`);
console.log(`${path.relative(ROOT, path.join(OUT, 'VERSION.txt'))}`);
