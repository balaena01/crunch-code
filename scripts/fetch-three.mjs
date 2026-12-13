// Maintainer only. The browser imports this one local ES module on entering the tavern.
// Usage: node scripts/fetch-three.mjs [path to an already downloaded three-0.169.0.tgz]
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import zlib from 'node:zlib';

const version = '0.169.0';
const integrity = 'sha512-Ed906MA3dR4TS5riErd4QBsRGPcx+HBDX2O5yYE5GqJeFQTPU+M56Va/f/Oph9X7uZo3W3o4l2ZhBZ6f6qUv0w==';
const url = `https://registry.npmjs.org/three/-/three-${version}.tgz`;
const out = new URL('../web/vendor/three/', import.meta.url);

function download() {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'crunch-code-fetch-three' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const parts = [];
      res.on('data', (chunk) => parts.push(chunk));
      res.on('end', () => resolve(Buffer.concat(parts)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

const tgz = process.argv[2] ? fs.readFileSync(process.argv[2]) : await download();
if ('sha512-' + crypto.createHash('sha512').update(tgz).digest('base64') !== integrity) throw new Error('Unexpected three.js package hash');
const tar = zlib.gunzipSync(tgz);
const wanted = new Map([['package/build/three.module.min.js', 'three.module.min.js'], ['package/LICENSE', 'LICENSE']]);
const files = new Map();
for (let offset = 0; offset + 512 <= tar.length;) {
  const header = tar.subarray(offset, offset + 512);
  if (header[0] === 0) break;
  const field = (i, size) => header.toString('utf8', i, i + size).split('\0')[0];
  const length = parseInt(field(124, 12), 8);
  const filename = wanted.get(field(0, 100));
  offset += 512;
  if (filename && header[156] === 48) files.set(filename, tar.subarray(offset, offset + length));
  offset += Math.ceil(length / 512) * 512;
}
if (files.size !== wanted.size) throw new Error('Incomplete three.js package');
fs.mkdirSync(out, { recursive: true });
for (const [name, data] of files) fs.writeFileSync(new URL(name, out), data);
fs.writeFileSync(new URL('VERSION.txt', out), `three ${version} from ${url}\n${integrity}\n`);
