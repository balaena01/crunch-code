import { TextDecoder } from 'node:util';

const fields = new Map([
  ['TIT2','title'], ['TT2','title'], ['TPE1','artist'], ['TP1','artist'],
  ['TPE2','albumArtist'], ['TP2','albumArtist'], ['TALB','album'], ['TAL','album'],
  ['TRCK','track'], ['TRK','track'], ['TLEN','length'], ['TLE','length'],
]);

function syncSafe(data, at) {
  const value = data.readUInt32BE(at);
  if (value & 0x80808080) return -1;
  return (data[at]<<21) | (data[at+1]<<14) | (data[at+2]<<7) | data[at+3];
}

function unsync(data) {
  let n = 0;
  for (let i=0; i<data.length; i++) {
    data[n++] = data[i];
    if (data[i] === 255 && data[i+1] === 0) i++;
  }
  return data.subarray(0,n);
}

function text(data) {
  const body = data.subarray(1);
  if (data[0] === 0) return body.toString('latin1');
  if (data[0] === 3) return body.toString('utf8');
  if (data[0] !== 1 && data[0] !== 2) return '';
  const be = data[0] === 2 || (body[0] === 0xfe && body[1] === 0xff);
  return new TextDecoder(be ? 'utf-16be' : 'utf-16le').decode(body);
}

async function picture(tags, read, at, length, short) {
  const head = await read(at,Math.min(4096,length));
  if (head.length < 6 || head[0] > 3) return;
  let mime, pos;
  if (short) {
    mime = 'image/'+head.toString('latin1',1,4);
    pos = 4;
  } else {
    const end = head.indexOf(0,1);
    if (end < 1 || end > 64) return;
    mime = head.toString('latin1',1,end);
    pos = end+1;
  }
  const front = head[pos++] === 3;
  const step = head[0] === 1 || head[0] === 2 ? 2 : 1;
  for (; pos+step <= head.length; pos+=step) {
    if (head[pos] || (step === 2 && head[pos+1])) continue;
    pos += step;
    await tags.picture(read,at+pos,length-pos,mime,front);
    break;
  }
}

async function frame(tags, read, at, length, id, v, flags, tagFlags) {
  const name = fields.get(id);
  if (!name && id !== 'APIC' && id !== 'PIC') return;
  if ((name && length > 4096) || length > 5*1024*1024) return;
  // Skip compressed and encrypted frames. Strip grouping and length fields.
  if ((v === 3 && flags & 0xc0) || (v === 4 && flags & 0x0c)) return;
  let prefix = (v === 3 && flags & 0x20) || (v === 4 && flags & 0x40) ? 1 : 0;
  if (v === 4 && flags & 1) prefix += 4;
  if (v === 4 && ((tagFlags & 0x80) || (flags & 2))) {
    const data = unsync(await read(at,length));
    read = (offset,n) => data.subarray(offset,offset+n);
    at = 0;
    length = data.length;
  }
  if (length <= prefix) return;
  at += prefix;
  length -= prefix;
  if (!name) return picture(tags,read,at,length,id === 'PIC');
  const value = text(await read(at,length));
  if (name === 'length') tags.seconds(Number.parseInt(value,10)/1000);
  else tags.field(name,value);
}

// ID3v2.2, .3 and .4 use different frame headers and size encodings.
async function id3(tags, pos, end) {
  let read = tags.read;
  if (end-pos < 10) return pos;
  const header = await read(pos,10);
  if (header.toString('latin1',0,3) !== 'ID3') return pos;
  const v = header[3], flags = header[5], size = syncSafe(header,6);
  if (v < 2 || v > 4 || size < 0 || pos+10+size > end) return pos;
  pos += 10;
  end = pos+size;
  const next = end + (v === 4 && flags & 0x10 ? 10 : 0);
  if (v === 2 && flags & 0x40) return next;
  if (v < 4 && flags & 0x80) {
    if (size > 5*1024*1024) return next;
    const data = unsync(await read(pos,size));
    read = (offset,n) => data.subarray(offset,offset+n);
    pos = 0;
    end = data.length;
  }
  if (flags & 0x40) {
    if (end-pos < 4) return next;
    const extended = await read(pos,4);
    const skip = v === 4 ? syncSafe(extended,0) : extended.readUInt32BE(0)+4;
    if (skip < 4) return next;
    pos += skip;
  }
  const headerSize = v === 2 ? 6 : 10;
  for (let i=0; i<256 && pos+headerSize<=end; i++) {
    const h = await read(pos,headerSize);
    const id = h.toString('latin1',0,v === 2 ? 3 : 4);
    const length = v === 2 ? h.readUIntBE(3,3) : v === 3 ? h.readUInt32BE(4) : syncSafe(h,4);
    pos += headerSize;
    if (!/^[A-Z0-9]+$/.test(id) || length < 0 || length > end-pos) break;
    await frame(tags,read,pos,length,id,v,h[9],flags);
    pos += length;
  }
  return next;
}

function mp3Header(b, at) {
  if (at+4 > b.length || b[at] !== 0xff || (b[at+1] & 0xe6) !== 0xe2) return;
  const version = (b[at+1]>>3) & 3;
  if (version === 1) return;
  const v1 = version === 3;
  const rates = v1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
    [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  const bitrate = rates[b[at+2]>>4]*1000;
  const rate = [44100,48000,32000][(b[at+2]>>2)&3] / (v1 ? 1 : version === 2 ? 2 : 4);
  if (!bitrate || !rate) return;
  const samples = v1 ? 1152 : 576;
  const length = Math.floor(samples*bitrate/(8*rate)) + ((b[at+2]>>1)&1);
  return {rate,bitrate,samples,length};
}

async function mp3Duration(tags, at, end) {
  if (end-at < 48) return;
  const b = await tags.read(at,Math.min(4096,end-at));
  const header = mp3Header(b,0);
  if (!header) return;
  const {rate,bitrate,samples,length} = header;
  const mono = b[3]>>6 === 3;
  const xing = 4 + (samples === 1152 ? (mono ? 17 : 32) : (mono ? 9 : 17));
  if (['Xing','Info'].includes(b.toString('latin1',xing,xing+4)) && (b[xing+7] & 1)) {
    tags.seconds(b.readUInt32BE(xing+8)*samples/rate);
  } else if (b.toString('latin1',36,40) === 'VBRI' && b.length >= 54) {
    tags.seconds(b.readUInt32BE(50)*samples/rate);
  } else if (mp3Header(b,length)?.bitrate === bitrate) {
    tags.seconds((end-at)*8/bitrate);
  }
}

export async function readMpeg(tags) {
  let end = tags.size;
  const at = await id3(tags,0,end);
  if (end-at >= 128) {
    const last = await tags.read(end-128,128);
    if (last.toString('latin1',0,3) === 'TAG') {
      end -= 128;
      tags.field('title',last.toString('latin1',3,33));
      tags.field('artist',last.toString('latin1',33,63));
      tags.field('album',last.toString('latin1',63,93));
      if (!last[125]) tags.field('track',String(last[126]));
    }
  }
  await mp3Duration(tags,at,end);
}

const chunkFields = new Map([
  ['INAM','title'], ['IART','artist'], ['IPRD','album'], ['ITRK','track'],
  ['NAME','title'], ['AUTH','artist'],
]);

// WAV and AIFF can carry ID3 chunks as well as native text fields.
export async function readChunks(tags) {
  if (tags.size < 12) return;
  const head = await tags.read(0,12);
  const type = head.toString('latin1',8);
  const wav = head.toString('latin1',0,4) === 'RIFF' && type === 'WAVE';
  if (!wav && !(head.toString('latin1',0,4) === 'FORM' && ['AIFF','AIFC'].includes(type))) return;
  const uint = b => wav ? b.readUInt32LE(4) : b.readUInt32BE(4);
  let bytesPerSecond, bytes;
  async function chunks(pos, end, info) {
    while (pos+8 <= end) {
      const h = await tags.read(pos,8);
      const key = h.toString('latin1',0,4), n = uint(h);
      pos += 8;
      if (pos+n > end) break;
      if (key === 'id3 ' || key === 'ID3 ') await id3(tags,pos,pos+n);
      else if (wav && key === 'fmt ' && n >= 12) bytesPerSecond = (await tags.read(pos+8,4)).readUInt32LE(0);
      else if (wav && key === 'data') bytes = n;
      else if (wav && !info && key === 'LIST' && n >= 4) {
        if ((await tags.read(pos,4)).toString('latin1') === 'INFO') await chunks(pos+4,pos+n,true);
      } else if (!wav && key === 'COMM' && n >= 18) {
        const b = await tags.read(pos,18);
        const rate = Number(b.readBigUInt64BE(10)) * 2**(b.readUInt16BE(8)-16383-63);
        tags.seconds(b.readUInt32BE(2)/rate);
      } else if (chunkFields.has(key) && n <= 4096) {
        tags.field(chunkFields.get(key),(await tags.read(pos,n)).toString('utf8'));
      }
      pos += n + (n%2);
    }
  }
  await chunks(12,Math.min(tags.size,8+uint(head)),false);
  tags.seconds(bytes/bytesPerSecond);
}
