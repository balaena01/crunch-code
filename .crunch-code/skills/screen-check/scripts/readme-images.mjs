#!/usr/bin/env node
// README feature pictures: find rows without a picture, and compare re-shot pictures with the old ones.
//
//   node readme-images.mjs audit [--root <repo>]
//     Reads the feature table of README.md and README.ja.md (<tr> rows with a "### heading"). For each row: the
//     picture in its right cell (docs/images/...), a ```text block, or nothing. Checks that the file exists, that
//     scripts/readme-shots.mjs has a picture name for it, and that both READMEs use the same picture in the same row.
//     Lines: OK / TODO (no picture) / PROB. Exit 1 when there is a TODO or PROB.
//
//   node readme-images.mjs compare --old <dir> --new <dir> [--threshold 16]
//     For each PNG in --new: size (w×h), KB, and the share of pixels that differ from the same file in --old
//     (any channel off by more than --threshold), with the box around the changed pixels. Reads files only.
//
//   node readme-images.mjs names [--root <repo>]
//     The picture names scripts/readme-shots.mjs knows, with their files.
//
//   node readme-images.mjs shoot [names…] --out <dir> [--port <n>] [--dry-run]
//     Runs the repository's scripts/readme-shots.mjs with --out. Refuses without --out, and refuses an --out inside
//     the repository (so docs/images is never written by mistake).
//
// audit, compare and names change no file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const HELP = `node readme-images.mjs audit [--root <repo>]
node readme-images.mjs compare --old <dir> --new <dir> [--threshold 16]
node readme-images.mjs names [--root <repo>]
node readme-images.mjs shoot [names…] --out <dir> [--port <n>] [--dry-run] [--root <repo>]

audit    the README.md / README.ja.md feature rows: picture, text block or nothing;
         file exists, has a name in scripts/readme-shots.mjs, same picture in both READMEs
compare  each PNG in --new against the same file in --old: size, KB, changed pixels and their box
names    the picture names of scripts/readme-shots.mjs and their files
shoot    runs scripts/readme-shots.mjs [names…] --out <dir>; --out is required and must be outside the repository
--root defaults to the current folder (the repository).
Exit: 0 fine, 1 TODO/PROB or a failure, 2 bad options.`;

function parse(argv) {
  const o = { cmd: argv[0], root: process.cwd(), old: null, new: null, threshold: 16, out: null, port: null, dry: false, names: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (argv[i + 1] == null) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--root') o.root = path.resolve(v());
    else if (a === '--old') o.old = path.resolve(v());
    else if (a === '--new') o.new = path.resolve(v());
    else if (a === '--threshold') {
      o.threshold = Number(v());
      if (!Number.isFinite(o.threshold) || o.threshold < 0 || o.threshold > 255) throw new Error('--threshold must be a number from 0 to 255');
    } else if (a === '--out') o.out = path.resolve(v());
    else if (a === '--port') {
      const p = Number(v());
      if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('--port must be an integer from 1024 to 65535');
      if (p === 3939) throw new Error('port 3939 is the server in daily use: use another --port');
      o.port = String(p);
    } else if (a === '--dry-run') o.dry = true;
    else if (a === '--help' || a === '-h') o.cmd = 'help';
    else if (o.cmd === 'shoot' && !/^--/.test(a)) o.names.push(a);
    else throw new Error(`unknown option: ${a}`);
  }
  return o;
}

// ── audit ──
function shotNames(root) {
  const f = path.join(root, 'scripts', 'readme-shots.mjs');
  if (!fs.existsSync(f)) return null;
  const text = fs.readFileSync(f, 'utf8');
  const map = new Map(); // file → name
  for (const m of text.matchAll(/^\s*(?:'([^']+)'|([\w-]+)):\s*\{\s*file:\s*'([^']+)'/gm)) map.set(m[3], m[1] || m[2]);
  return map;
}

function rows(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const out = [];
  for (const part of text.split(/<tr>/).slice(1)) {
    const body = part.split(/<\/tr>/)[0];
    const h = body.match(/^###\s+(.+)$/m);
    if (!h) continue;
    const cells = body.split(/<td\b/).slice(1);
    const right = cells.length > 1 ? cells[cells.length - 1] : '';
    const img = right.match(/<img\s[^>]*src="([^"]+)"/);
    const alt = right.match(/<img\s[^>]*alt="([^"]*)"/);
    const kind = img ? 'IMG' : /```text/.test(right) ? 'TEXT' : 'NONE';
    out.push({ heading: h[1].trim(), kind, src: img ? img[1] : '', alt: alt ? alt[1] : '' });
  }
  return out;
}

function audit(o) {
  const names = shotNames(o.root);
  if (!names) console.log('PROB scripts/readme-shots.mjs not found');
  let bad = 0;
  const lists = {};
  for (const f of ['README.md', 'README.ja.md']) {
    const p = path.join(o.root, f);
    if (!fs.existsSync(p)) {
      console.log(`PROB ${f} not found`);
      bad++;
      continue;
    }
    lists[f] = rows(p);
    lists[f].forEach((r, i) => {
      const where = `${f.padEnd(12)} row ${String(i + 1).padStart(2)}  ${r.heading.slice(0, 48)}`;
      if (r.kind !== 'IMG') {
        console.log(`TODO ${where}  ${r.kind === 'TEXT' ? 'a ```text block, no picture' : 'no picture'}`);
        bad++;
        return;
      }
      const probs = [];
      if (!/^docs\/images\//.test(r.src)) probs.push('not under docs/images');
      else if (!fs.existsSync(path.join(o.root, r.src))) probs.push('file missing');
      const base = path.basename(r.src);
      const name = names && names.get(base);
      if (names && !name) probs.push('no name in readme-shots.mjs');
      if (!r.alt.trim()) probs.push('empty alt');
      console.log(`${probs.length ? 'PROB' : 'OK  '} ${where}  ${r.src}${name ? ` (${name})` : ''}${probs.length ? `  ${probs.join(', ')}` : ''}`);
      bad += probs.length ? 1 : 0;
    });
  }
  const en = lists['README.md'];
  const ja = lists['README.ja.md'];
  if (en && ja) {
    if (en.length !== ja.length) {
      console.log(`PROB feature rows: README.md ${en.length}, README.ja.md ${ja.length}`);
      bad++;
    }
    for (let i = 0; i < Math.min(en.length, ja.length); i++) {
      if (en[i].src !== ja[i].src) {
        console.log(`PROB row ${i + 1}: README.md "${en[i].src || en[i].kind}" vs README.ja.md "${ja[i].src || ja[i].kind}"`);
        bad++;
      }
    }
  }
  if (names) {
    const used = new Set([...(en || []), ...(ja || [])].map((r) => path.basename(r.src)));
    for (const [file, name] of names) if (!used.has(file)) console.log(`info ${name} (${file}) is not in a README feature row (it may be the top picture or a docs/guide picture)`);
  }
  console.log(bad ? `done (${bad} TODO/PROB)` : 'done (0 TODO/PROB)');
  return bad ? 1 : 0;
}

// ── compare ──
// a PNG → { w, h, px (RGBA Buffer) | null when the kind is not 8-bit RGB/RGBA/gray, non-interlaced }
function readPng(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file}: not a PNG`);
  let pos = 8;
  let w = 0, h = 0, depth = 0, type = 0, inter = 0;
  const idat = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const t = b.toString('latin1', pos + 4, pos + 8);
    const d = b.subarray(pos + 8, pos + 8 + len);
    if (t === 'IHDR') {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      depth = d[8];
      type = d[9];
      inter = d[12];
    } else if (t === 'IDAT') idat.push(d);
    else if (t === 'IEND') break;
    pos += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || inter || !ch) return { w, h, px: null };
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const cur = Buffer.alloc(stride);
  let prev = Buffer.alloc(stride);
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const up = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const s = x * ch;
      if (ch >= 3) {
        px[o] = cur[s]; px[o + 1] = cur[s + 1]; px[o + 2] = cur[s + 2]; px[o + 3] = ch === 4 ? cur[s + 3] : 255;
      } else {
        px[o] = px[o + 1] = px[o + 2] = cur[s]; px[o + 3] = ch === 2 ? cur[s + 1] : 255;
      }
    }
    prev = Buffer.from(cur);
  }
  return { w, h, px };
}

function compare(o) {
  if (!o.old || !o.new) throw new Error('compare needs --old <dir> and --new <dir>');
  const files = fs.readdirSync(o.new).filter((f) => /\.png$/i.test(f)).sort();
  if (!files.length) {
    console.log(`PROB no PNG in ${o.new}`);
    return 1;
  }
  const kb = (f) => `${Math.round(fs.statSync(f).size / 1024)} KB`;
  let fail = 0;
  for (const f of files) {
    const nf = path.join(o.new, f);
    const of = path.join(o.old, f);
    try {
      const n = readPng(nf);
      if (!fs.existsSync(of)) {
        console.log(`NEW  ${f}  ${n.w}x${n.h}  ${kb(nf)}  (no old file)`);
        continue;
      }
      const p = readPng(of);
      const head = `${f}  ${p.w}x${p.h} -> ${n.w}x${n.h}  ${kb(of)} -> ${kb(nf)}`;
      if (p.w !== n.w || p.h !== n.h) {
        console.log(`SIZE ${head}  (sizes differ: no pixel count)`);
        continue;
      }
      if (!p.px || !n.px) {
        console.log(`?    ${head}  (PNG kind not read: no pixel count)`);
        continue;
      }
      let changed = 0, x0 = n.w, y0 = n.h, x1 = -1, y1 = -1;
      for (let y = 0; y < n.h; y++) {
        for (let x = 0; x < n.w; x++) {
          const i = (y * n.w + x) * 4;
          if (Math.abs(p.px[i] - n.px[i]) > o.threshold || Math.abs(p.px[i + 1] - n.px[i + 1]) > o.threshold || Math.abs(p.px[i + 2] - n.px[i + 2]) > o.threshold || Math.abs(p.px[i + 3] - n.px[i + 3]) > o.threshold) {
            changed++;
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (x > x1) x1 = x;
            if (y > y1) y1 = y;
          }
        }
      }
      const pct = ((changed / (n.w * n.h)) * 100).toFixed(2);
      console.log(changed ? `DIFF ${head}  changed ${pct}%  box x=${x0} y=${y0} w=${x1 - x0 + 1} h=${y1 - y0 + 1}` : `SAME ${head}`);
    } catch (e) {
      console.log(`FAIL ${f}  ${e.message}`);
      fail++;
    }
  }
  console.log(fail ? `failed (${fail})` : 'done');
  return fail ? 1 : 0;
}

// ── names / shoot ──
function names(o) {
  const map = shotNames(o.root);
  if (!map) throw new Error(`no scripts/readme-shots.mjs under ${o.root} (run from the repository, or --root)`);
  for (const [file, name] of map) console.log(`${name.padEnd(14)} ${file}`);
  return 0;
}

function shoot(o) {
  const script = path.join(o.root, 'scripts', 'readme-shots.mjs');
  if (!fs.existsSync(script)) throw new Error(`no scripts/readme-shots.mjs under ${o.root} (run from the repository, or --root)`);
  if (!o.out) throw new Error('shoot needs --out <dir> (without it, readme-shots.mjs writes docs/images)');
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(real(o.root)), cmp(real(o.out)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw new Error(`--out is inside the repository (${rel || '.'}): use the scratch folder`);
  }
  const known = shotNames(o.root);
  const bad = o.names.filter((n) => ![...known.values()].includes(n));
  if (bad.length) throw new Error(`unknown picture name: ${bad.join(', ')} (see: names)`);
  const args = [script, ...o.names, '--out', o.out, ...(o.port ? ['--port', o.port] : [])];
  console.log(`run: node ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
  if (o.dry) {
    console.log('dry run: nothing started');
    return 0;
  }
  const r = spawnSync(process.execPath, args, { cwd: o.root, stdio: 'inherit' });
  return r.status == null ? 1 : r.status;
}

let o;
try {
  o = parse(process.argv.slice(2));
} catch (e) {
  console.error(`readme-images: ${e.message}`);
  process.exit(2);
}
if (!o.cmd || o.cmd === 'help' || o.cmd === '--help' || o.cmd === '-h') {
  console.log(HELP);
  process.exit(0);
}
try {
  if (o.cmd === 'audit') process.exit(audit(o));
  if (o.cmd === 'compare') process.exit(compare(o));
  if (o.cmd === 'names') process.exit(names(o));
  if (o.cmd === 'shoot') process.exit(shoot(o));
  console.error(`readme-images: unknown command "${o.cmd}" (audit, compare, names or shoot)`);
  process.exit(2);
} catch (e) {
  console.error(`readme-images: ${e.message}`);
  process.exit(1);
}
