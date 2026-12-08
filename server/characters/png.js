// A small PNG reader/writer with no dependencies (Node's zlib only), enough for the character pipeline.
// Reads 8-bit, non-interlaced PNGs of any colour type (grey, RGB, palette, grey+alpha, RGBA) into RGBA;
// writes RGBA.
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { resolveShBinary } from '../sh/release.js';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function rustImgBin() {
  if (String(process.env.CRUNCH_IMG || '').trim().toLowerCase() === 'off') return null;
  if (String(process.env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return null;
  return resolveShBinary().path;
}

export function decodePNGViaRust(buf) {
  const bin = rustImgBin();
  if (!bin) return null;
  try {
    const out = execFileSync(bin, ['img', 'decode-png'], { input: buf, windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
    if (!Buffer.isBuffer(out) || out.length < 8) return null;
    const width = out.readUInt32LE(0);
    const height = out.readUInt32LE(4);
    if (out.length !== 8 + width * height * 4) return null;
    const data = new Uint8ClampedArray(out.buffer, out.byteOffset + 8, width * height * 4);
    return { width, height, data: new Uint8ClampedArray(data) };
  } catch {
    return null;
  }
}

export function encodePNGViaRust({ width: w, height: h, data }) {
  const bin = rustImgBin();
  if (!bin) return null;
  try {
    const hdr = Buffer.allocUnsafe(8);
    hdr.writeUInt32LE(w, 0);
    hdr.writeUInt32LE(h, 4);
    const body = Buffer.from(data.buffer, data.byteOffset, w * h * 4);
    const out = execFileSync(bin, ['img', 'encode-png'], { input: Buffer.concat([hdr, body]), windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
    return Buffer.isBuffer(out) && out.length > 8 ? out : null;
  } catch {
    return null;
  }
}

export function decodePNG(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  if (buf.length >= 262144) {
    const fast = decodePNGViaRust(buf);
    if (fast) return fast;
  }
  let off = 8;
  let w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const name = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (name === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
  }
  if (depth !== 8) throw new Error(`PNG bit depth ${depth} is not supported (8 only)`);
  if (interlace) throw new Error('interlaced PNGs are not supported');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch) throw new Error(`PNG colour type ${type} is not supported`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride);
    const up = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? row[x - ch] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= ch ? up[x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = v & 255;
    }
  }
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * ch;
    const d = i * 4;
    if (type === 6) {
      out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3];
    } else if (type === 2) {
      out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = 255;
    } else if (type === 0) {
      out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = 255;
    } else if (type === 4) {
      out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = px[s + 1];
    } else {
      const k = px[s];
      out[d] = palette[k * 3]; out[d + 1] = palette[k * 3 + 1]; out[d + 2] = palette[k * 3 + 2];
      out[d + 3] = trns && k < trns.length ? trns[k] : 255;
    }
  }
  return { width: w, height: h, data: out };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePNG({ width: w, height: h, data }) {
  if (w * h >= 262144) {
    const fast = encodePNGViaRust({ width: w, height: h, data });
    if (fast) return fast;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export const blank = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
