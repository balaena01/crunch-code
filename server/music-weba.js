// WebM uses variable-length element IDs and lengths. Walk only known
// containers at fixed depths and seek over the audio clusters.
const SEGMENT = 0x18538067;
const keys = new Map([
  ['TITLE','title'], ['ARTIST','artist'], ['ALBUM','album'], ['ALBUM_ARTIST','albumArtist'],
  ['PART_NUMBER','track'], ['TRACK','track'], ['TRACKNUMBER','track'],
]);

async function elements(read, start, end, visit) {
  let pos = start;
  while (pos+2 <= end) {
    const header = await read(pos,Math.min(12,end-pos));
    // One byte for the marker plus the number of leading zero bits.
    const idSize = Math.clz32(header[0])-24+1;
    if (idSize > 4 || idSize >= header.length) return;
    const id = header.readUIntBE(0,idSize);
    const sizeBytes = Math.clz32(header[idSize])-24+1;
    if (sizeBytes > 8 || idSize+sizeBytes > header.length) return;
    const mask = 255 >> sizeBytes;
    let length = header[idSize] & mask;
    let unknown = length === mask;
    for (let i=1; i<sizeBytes; i++) {
      const next = header[idSize+i];
      unknown = unknown && next === 255;
      length = length*256+next;
    }
    pos += idSize+sizeBytes;
    if (unknown && id === SEGMENT) length = end-pos;
    else if (unknown || length > end-pos || !Number.isSafeInteger(length)) return;
    await visit(id,pos,length);
    pos += length;
  }
}

async function info(tags, start, length) {
  const {read} = tags;
  let scale = 1000000, duration;
  await elements(read,start,start+length,async (id,at,n) => {
    if (id === 0x2ad7b1 && n && n <= 6) scale = (await read(at,n)).readUIntBE(0,n);
    if (id === 0x4489 && n === 4) duration = (await read(at,n)).readFloatBE(0);
    if (id === 0x4489 && n === 8) duration = (await read(at,n)).readDoubleBE(0);
    if (id === 0x7ba9 && n <= 4096) tags.field('title',(await read(at,n)).toString());
  });
  tags.seconds(duration*scale/1e9);
}

async function simpleTag(tags, start, length) {
  let name, value;
  await elements(tags.read,start,start+length,async (id,at,n) => {
    if (id === 0x45a3 && n < 64) name = keys.get((await tags.read(at,n)).toString().toUpperCase());
    if (id === 0x4487 && n <= 4096) value = (await tags.read(at,n)).toString();
  });
  if (name && value) tags.field(name,value);
}

async function attachment(tags, start, length) {
  let name, mime, data;
  await elements(tags.read,start,start+length,async (id,at,n) => {
    if (id === 0x466e && n < 64) name = (await tags.read(at,n)).toString().toLowerCase();
    if (id === 0x4660 && n < 64) mime = (await tags.read(at,n)).toString().toLowerCase();
    if (id === 0x465c) data = {at,n};
  });
  // Ignore unrelated attachments, even when they happen to be images.
  if (!data || !/^cover\.(jpe?g|png)$/.test(name)) return;
  if (mime !== (name === 'cover.png' ? 'image/png' : 'image/jpeg')) return;
  await tags.picture(tags.read,data.at,data.n,mime,true);
}

export async function readWebm(tags) {
  const {read,size} = tags;
  if (size < 5 || (await read(0,4)).readUInt32BE(0) !== 0x1a45dfa3) return;
  await elements(read,0,size,async (root,start,length) => {
    if (root !== SEGMENT) return;
    await elements(read,start,start+length,async (id,at,n) => {
      if (id === 0x1549a966) await info(tags,at,n);
      if (id === 0x1254c367) await elements(read,at,at+n,async (type,pos,len) => {
        if (type === 0x7373) await elements(read,pos,pos+len,async (key,first,count) => {
          if (key === 0x67c8) await simpleTag(tags,first,count);
        });
      });
      if (id === 0x1941a469) await elements(read,at,at+n,async (type,pos,len) => {
        if (type === 0x61a7) await attachment(tags,pos,len);
      });
    });
  });
}
