// Only accept embedded still images. Check the container, dimensions and
// end marker with small positional reads before sending the actual bytes.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 4096;
// Allow split IDAT streams while leaving room for tag reads within the
// per-track budget of 1024 reads. Every iteration advances by at least 12 bytes.
const MAX_PNG_CHUNKS = 768;
const pngMagic = Buffer.from('89504e470d0a1a0a','hex');

function dimensions(width, height) {
  return width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE;
}

async function png(read, start, size, head) {
  if (size < 57 || head.readUInt32BE(8) !== 13 || head.toString('latin1',12,16) !== 'IHDR' ||
      !dimensions(head.readUInt32BE(16),head.readUInt32BE(20))) return false;
  const depths = {0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16]};
  if (!depths[head[25]]?.includes(head[24]) || head[26] || head[27] || head[28] > 1) return false;
  let data = false, pos = 33;
  for (let i=0; i<MAX_PNG_CHUNKS && pos+12<=size; i++) {
    const chunk = await read(start+pos,8);
    const length = chunk.readUInt32BE(0);
    const name = chunk.toString('latin1',4);
    pos += length + 12;
    if (name === 'IEND') return data && !length && pos === size;
    if (name === 'IDAT' && length) data = true;
    if (name === 'IHDR' || name === 'acTL' || !/^[a-zA-Z]{4}$/.test(name)) return false;
  }
  return false;
}

async function jpeg(read, start, size) {
  if ((await read(start+size-2,2)).readUInt16BE(0) !== 0xffd9) return false;
  let frame = false, pos = 2;
  for (let i=0; i<128 && pos+4<size-2; i++) {
    const marker = await read(start+pos,4);
    if (marker[0] !== 0xff) return false;
    const type = marker[1], length = marker.readUInt16BE(2);
    if (type === 0xff) {
      pos++;
      continue;
    }
    if (length < 2 || pos+2+length >= size-2) return false;
    if (type >= 0xc0 && type <= 0xc2) {
      if (frame || length < 11) return false;
      const sof = await read(start+pos+4,6);
      if (sof[0] !== 8 || length !== 8+3*sof[5] ||
          !dimensions(sof.readUInt16BE(3),sof.readUInt16BE(1))) return false;
      frame = true;
    } else if (type === 0xda) {
      return frame && length >= 8 && length === 6+2*(await read(start+pos+4,1))[0];
    } else if (type < 0xc0 || (type >= 0xd0 && type <= 0xd9)) return false;
    pos += 2 + length;
  }
  return false;
}

export async function embeddedImage(read, start, size, mime, wantBytes) {
  if (size < 33 || size > MAX_BYTES) return;
  const declared = mime.trim().toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');
  const head = await read(start,33);
  let type;
  if (head.subarray(0,8).equals(pngMagic)) type = 'image/png';
  else if (head.readUInt16BE(0) === 0xffd8) type = 'image/jpeg';
  if (!type || (declared && declared !== type)) return;
  // On a GET validate the exact buffer that will go on the wire, even if
  // the underlying file changes between two positional reads.
  let data;
  if (wantBytes) {
    data = await read(start,size);
    if (!data.subarray(0,33).equals(head)) return;
    start = 0;
    read = (at,n) => data.subarray(at,at+n);
  }
  const valid = type === 'image/png' ? await png(read,start,size,head) : await jpeg(read,start,size);
  if (valid) return {type,data};
}
