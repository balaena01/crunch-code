// A small JPEG reader with no dependencies, for image tools that save JPEG (Grok's image_gen): baseline
// and extended sequential Huffman JPEG, 8-bit, grey or YCbCr, any chroma subsampling, restart markers.
// Progressive, lossless and arithmetic-coded JPEGs are refused (→ null).
import { execFileSync } from 'node:child_process';
import { blank } from './png.js';
import { resolveShBinary } from '../sh/release.js';

function rustImgBin() {
  if (String(process.env.CRUNCH_IMG || '').trim().toLowerCase() === 'off') return null;
  if (String(process.env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return null;
  return resolveShBinary().path;
}

export function decodeJPEGViaRust(buf) {
  const bin = rustImgBin();
  if (!bin) return null;
  try {
    const out = execFileSync(bin, ['img', 'decode-jpeg'], { input: buf, windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
    if (!Buffer.isBuffer(out) || out.length < 8) return null;
    const width = out.readUInt32LE(0);
    const height = out.readUInt32LE(4);
    if (out.length !== 8 + width * height * 4) return null;
    const view = new Uint8ClampedArray(out.buffer, out.byteOffset + 8, width * height * 4);
    return { width, height, data: new Uint8ClampedArray(view) };
  } catch {
    return null;
  }
}

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];

// canonical Huffman codes: per code length, the first and last code and where its symbols start
function huffman(counts, symbols) {
  const maxcode = new Int32Array(18).fill(-1);
  const mincode = new Int32Array(17);
  const valptr = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    valptr[len] = k;
    mincode[len] = code;
    code += counts[len - 1];
    k += counts[len - 1];
    if (counts[len - 1]) maxcode[len] = code - 1;
    code <<= 1;
  }
  return { maxcode, mincode, valptr, symbols };
}

const COS = (() => {
  const t = new Float64Array(64);
  for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) t[x * 8 + u] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  return t;
})();

function idct(block, out, off, stride) {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) s += COS[x * 8 + u] * block[y * 8 + u];
      tmp[y * 8 + x] = s / 2;
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) s += COS[y * 8 + v] * tmp[v * 8 + x];
      const val = Math.round(s / 2 + 128);
      out[off + y * stride + x] = val < 0 ? 0 : val > 255 ? 255 : val;
    }
  }
}

function decodeScan(buf, start, frame, scomps, qt, restart) {
  const hmax = Math.max(...frame.comps.map((c) => c.h));
  const vmax = Math.max(...frame.comps.map((c) => c.v));
  const mcusX = Math.ceil(frame.width / (8 * hmax));
  const mcusY = Math.ceil(frame.height / (8 * vmax));
  for (const c of frame.comps) {
    if (c.plane) continue;
    c.bx = mcusX * c.h;
    c.by = mcusY * c.v;
    c.stride = c.bx * 8;
    c.plane = new Uint8ClampedArray(c.stride * c.by * 8);
  }
  let p = start;
  let bits = 0;
  let nbits = 0;
  const readBit = () => {
    if (nbits === 0) {
      let b = p < buf.length ? buf[p++] : 0;
      if (b === 0xff) {
        if (buf[p] === 0) p++;
        else b = 0; // a marker where data should be: read zeros
      }
      bits = b;
      nbits = 8;
    }
    nbits--;
    return (bits >> nbits) & 1;
  };
  const receive = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | readBit();
    return v;
  };
  const extend = (v, n) => (n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v);
  const decodeHuff = (t) => {
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      code = (code << 1) | readBit();
      if (t.maxcode[len] >= 0 && code <= t.maxcode[len]) return t.symbols[t.valptr[len] + code - t.mincode[len]];
    }
    return 0;
  };
  const block = new Float64Array(64);
  const decodeBlock = (c, bx, by) => {
    block.fill(0);
    const q = qt[c.tq];
    const t = decodeHuff(c.dc);
    c.pred += t ? extend(receive(t), t) : 0;
    block[0] = c.pred * q[0];
    for (let k = 1; k < 64; ) {
      const rs = decodeHuff(c.ac);
      const r = rs >> 4;
      const s = rs & 15;
      if (!s) {
        if (r !== 15) break;
        k += 16;
        continue;
      }
      k += r;
      if (k > 63) break;
      block[ZIGZAG[k]] = extend(receive(s), s) * q[k];
      k++;
    }
    if (bx < c.bx && by < c.by) idct(block, c.plane, by * 8 * c.stride + bx * 8, c.stride);
  };
  const resync = () => {
    nbits = 0;
    while (p < buf.length - 1 && !(buf[p] === 0xff && buf[p + 1] >= 0xd0 && buf[p + 1] <= 0xd7)) p++;
    if (p < buf.length - 1) p += 2;
    for (const c of scomps) c.pred = 0;
  };
  for (const c of scomps) c.pred = 0;
  let n = 0;
  if (scomps.length === 1) {
    // one component on its own: its blocks in raster order (no MCU interleaving)
    const c = scomps[0];
    const bw = Math.ceil(Math.ceil((frame.width * c.h) / hmax) / 8);
    const bh = Math.ceil(Math.ceil((frame.height * c.v) / vmax) / 8);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        if (restart && n && n % restart === 0) resync();
        decodeBlock(c, bx, by);
        n++;
      }
    }
  } else {
    for (let my = 0; my < mcusY; my++) {
      for (let mx = 0; mx < mcusX; mx++) {
        if (restart && n && n % restart === 0) resync();
        for (const c of scomps) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) decodeBlock(c, mx * c.h + h, my * c.v + v);
        n++;
      }
    }
  }
  // past the entropy-coded data: on to the next real marker
  while (p < buf.length - 1 && !(buf[p] === 0xff && buf[p + 1] !== 0 && !(buf[p + 1] >= 0xd0 && buf[p + 1] <= 0xd7))) p++;
  return p;
}

export function decodeJPEG(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  if (buf.length >= 32768) {
    const fast = decodeJPEGViaRust(buf);
    if (fast) return fast;
  }
  const u16 = (i) => (buf[i] << 8) | buf[i + 1];
  const qt = [];
  const dc = [];
  const ac = [];
  let frame = null;
  let restart = 0;
  let adobe = null;
  let p = 2;
  while (p < buf.length - 1) {
    if (buf[p] !== 0xff) {
      p++;
      continue;
    }
    const marker = buf[p + 1];
    if (marker === 0xff) {
      p++;
      continue;
    }
    p += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) break;
    const len = u16(p);
    const seg = p + 2;
    const end = p + len;
    if (marker === 0xdb) {
      for (let i = seg; i < end; ) {
        const pq = buf[i] >> 4;
        const t = new Int32Array(64);
        for (let k = 0; k < 64; k++) t[k] = pq ? u16(i + 1 + k * 2) : buf[i + 1 + k];
        qt[buf[i] & 15] = t;
        i += 1 + (pq ? 128 : 64);
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      const comps = [];
      for (let i = 0; i < buf[seg + 5]; i++) {
        const o = seg + 6 + i * 3;
        comps.push({ id: buf[o], h: buf[o + 1] >> 4, v: buf[o + 1] & 15, tq: buf[o + 2] });
      }
      frame = { precision: buf[seg], height: u16(seg + 1), width: u16(seg + 3), comps };
      if (frame.precision !== 8 || !frame.width || !frame.height || comps.length === 2 || comps.length > 3) return null;
    } else if (marker >= 0xc2 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return null; // progressive, lossless, hierarchical or arithmetic coding
    } else if (marker === 0xc4) {
      for (let i = seg; i < end; ) {
        const counts = buf.subarray(i + 1, i + 17);
        let n = 0;
        for (const c of counts) n += c;
        (buf[i] >> 4 ? ac : dc)[buf[i] & 15] = huffman(counts, buf.subarray(i + 17, i + 17 + n));
        i += 17 + n;
      }
    } else if (marker === 0xdd) {
      restart = u16(seg);
    } else if (marker === 0xee && buf.toString('latin1', seg, seg + 5) === 'Adobe') {
      adobe = buf[seg + 11];
    } else if (marker === 0xda) {
      if (!frame) return null;
      const scomps = [];
      for (let i = 0; i < buf[seg]; i++) {
        const c = frame.comps.find((x) => x.id === buf[seg + 1 + i * 2]);
        if (!c) return null;
        c.dc = dc[buf[seg + 2 + i * 2] >> 4];
        c.ac = ac[buf[seg + 2 + i * 2] & 15];
        if (!c.dc || !c.ac || !qt[c.tq]) return null;
        scomps.push(c);
      }
      p = decodeScan(buf, end, frame, scomps, qt, restart);
      continue;
    }
    p = end;
  }
  if (!frame || frame.comps.some((c) => !c.plane)) return null;
  const { width: W, height: H, comps } = frame;
  const hmax = Math.max(...comps.map((c) => c.h));
  const vmax = Math.max(...comps.map((c) => c.v));
  const at = (c, x, y) => c.plane[((y * c.v) / vmax | 0) * c.stride + ((x * c.h) / hmax | 0)];
  const out = blank(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      if (comps.length === 3) {
        const Y = at(comps[0], x, y);
        const cb = at(comps[1], x, y) - 128;
        const cr = at(comps[2], x, y) - 128;
        if (adobe === 0) {
          out.data[o] = Y;
          out.data[o + 1] = cb + 128;
          out.data[o + 2] = cr + 128;
        } else {
          out.data[o] = Y + 1.402 * cr;
          out.data[o + 1] = Y - 0.344136 * cb - 0.714136 * cr;
          out.data[o + 2] = Y + 1.772 * cb;
        }
      } else {
        out.data[o] = out.data[o + 1] = out.data[o + 2] = at(comps[0], x, y);
      }
      out.data[o + 3] = 255;
    }
  }
  return out;
}
