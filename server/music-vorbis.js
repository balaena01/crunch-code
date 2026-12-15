// FLAC and Ogg Vorbis/Opus share the comment format. Pictures in comments
// are base64 encoded, sometimes spanning many separate Ogg pages.
const names = new Map([
  ['TITLE','title'], ['ARTIST','artist'], ['ALBUM','album'], ['ALBUMARTIST','albumArtist'],
  ['ALBUM ARTIST','albumArtist'], ['TRACKNUMBER','track'], ['TRACK','track'],
]);
const MAX_PACKET = 6 * 1024 * 1024;

async function picture(tags, read, pos, end) {
  if (end-pos < 32) return;
  const header = await read(pos,8);
  const type = header.readUInt32BE(0), mimeLength = header.readUInt32BE(4);
  pos += 8;
  if (mimeLength > 64 || pos+mimeLength+24 > end) return;
  const mime = (await read(pos,mimeLength)).toString('latin1');
  pos += mimeLength;
  const description = (await read(pos,4)).readUInt32BE(0);
  pos += 4 + description + 16;
  if (pos+4 > end) return;
  const length = (await read(pos,4)).readUInt32BE(0);
  pos += 4;
  if (length === end-pos) await tags.picture(read,pos,length,mime,type === 3);
}

// Decode only the groups needed for a given read. An album listing does not
// need a second copy of every picture, even when checking its dimensions.
async function encodedPicture(tags, read, start, length, raw, mime) {
  if (length < 4 || length > MAX_PACKET || length%4) return;
  const tail = await read(start+length-2,2);
  const bytes = length/4*3 - (tail[0] === 61 ? 2 : tail[1] === 61 ? 1 : 0);
  const decode = async (at,n) => {
    const first = Math.floor(at/3)*4, last = Math.ceil((at+n)/3)*4;
    if (last > length) throw new RangeError('music picture bounds');
    const data = await read(start+first,last-first);
    const result = Buffer.from(data.toString('latin1'),'base64').subarray(at%3,at%3+n);
    if (result.length !== n) throw new RangeError('music picture length');
    return result;
  };
  if (raw) await tags.picture(decode,0,bytes,mime,false);
  else await picture(tags,decode,0,bytes);
}

async function comments(tags, read, pos, end) {
  if (pos+8 > end) return;
  const vendor = (await read(pos,4)).readUInt32LE(0);
  pos += 4 + vendor;
  if (pos+4 > end) return;
  const count = (await read(pos,4)).readUInt32LE(0);
  pos += 4;
  let cover, mime = '';
  for (let i=0; i<Math.min(count,512) && pos+4<=end; i++) {
    const length = (await read(pos,4)).readUInt32LE(0);
    pos += 4;
    if (pos+length > end) break;
    const head = await read(pos,Math.min(32,length));
    const equals = head.indexOf(61);
    if (equals > 0) {
      const key = head.toString('latin1',0,equals).toUpperCase();
      const at = pos+equals+1, n = length-equals-1;
      if (key === 'METADATA_BLOCK_PICTURE') await encodedPicture(tags,read,at,n,false);
      else if (key === 'COVERART') cover = {at,n};
      else if (key === 'COVERARTMIME' && n < 64) mime = (await read(at,n)).toString('latin1');
      else if (names.has(key) && n <= 4096) tags.field(names.get(key),(await read(at,n)).toString('utf8'));
    }
    pos += length;
  }
  if (cover) await encodedPicture(tags,read,cover.at,cover.n,true,mime);
}

export async function readFlac(tags) {
  const {read,size} = tags;
  if (size < 4 || (await read(0,4)).toString('latin1') !== 'fLaC') return;
  let pos = 4;
  for (let i=0; i<128 && pos+4<=size; i++) {
    const header = await read(pos,4);
    const type = header[0] & 127, length = header.readUIntBE(1,3);
    pos += 4;
    if (pos+length > size) break;
    if (type === 0 && length === 34) {
      const stream = await read(pos+10,8);
      const rate = stream.readUIntBE(0,3) >>> 4;
      const samples = (stream[3] & 15) * 0x100000000 + stream.readUInt32BE(4);
      tags.seconds(samples/rate);
    } else if (type === 4) await comments(tags,read,pos,pos+length);
    else if (type === 6) await picture(tags,read,pos,pos+length);
    if (header[0] & 128) break;
    pos += length;
  }
}

// A packet may start or finish halfway through a page. Save byte ranges
// instead of concatenating the full comment and its pictures on every lookup.
function packetReader(read, parts) {
  return async (at,n) => {
    const chunks = [];
    for (const {start,length} of parts) {
      if (at < length) {
        const count = Math.min(n,length-at);
        chunks.push(await read(start+at,count));
        n -= count;
        if (!n) return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      }
      at = Math.max(0,at-length);
    }
    throw new RangeError('music packet bounds');
  };
}

async function oggDuration(tags, serial, rate, skip) {
  const n = Math.min(tags.size,65307);
  const tail = await tags.read(tags.size-n,n);
  for (let i=tail.length-27; i>=0; i--) {
    if (tail[i] !== 79 || tail.readUInt32BE(i) !== 0x4f676753 || tail[i+4] ||
        tail.readUInt32LE(i+14) !== serial || i+27+tail[i+26] > tail.length) continue;
    let end = i+27+tail[i+26];
    for (let j=0; j<tail[i+26]; j++) end += tail[i+27+j];
    if (end !== tail.length) continue;
    tags.seconds((Number(tail.readBigInt64LE(i+6))-skip)/rate);
    break;
  }
}

export async function readOgg(tags) {
  const {read,size} = tags;
  let pos = 0, parts = [], length = 0, serial, rate, opus, skip = 0;
  for (let i=0; i<128 && pos+27<=size; i++) {
    const header = await read(pos,27);
    if (header.toString('latin1',0,4) !== 'OggS' || header[4]) break;
    serial ??= header.readUInt32LE(14);
    if (serial !== header.readUInt32LE(14) || !!(header[5]&1) !== !!length) break;
    const sizes = await read(pos+27,header[26]);
    pos += 27+sizes.length;
    let start = pos;
    for (let j=0; j<sizes.length; j++) {
      pos += sizes[j];
      length += sizes[j];
      if (pos > size || length > MAX_PACKET) return;
      if (sizes[j] === 255 && j < sizes.length-1) continue;
      parts.push({start,length:pos-start});
      if (sizes[j] === 255) continue;
      const packet = packetReader(read,parts);
      if (length < 8) return;
      const h = await packet(0,Math.min(19,length));
      if (!rate) {
        opus = h.toString('latin1',0,8) === 'OpusHead';
        if (opus && length >= 19) {
          rate = 48000;
          skip = h.readUInt16LE(10);
        } else if (h.toString('latin1',0,7) === '\x01vorbis' && length >= 16) rate = h.readUInt32LE(12);
        if (!rate) return;
        await oggDuration(tags,serial,rate,skip);
      } else {
        const magic = opus ? 'OpusTags' : '\x03vorbis';
        if (h.toString('latin1',0,magic.length) === magic) await comments(tags,packet,magic.length,length);
        return;
      }
      start = pos;
      length = 0;
      parts = [];
    }
  }
}
