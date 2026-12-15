// Synthetic container headers and tags. No songs, artwork or codecs on disk.
import { deflateSync } from 'node:zlib';

const bytes = (...parts) => Buffer.concat(parts.map(p => Buffer.from(p)));
function number(value, n=4, little=false) {
  const b = Buffer.alloc(n);
  if (little) b.writeUIntLE(value,0,n);
  else b.writeUIntBE(value,0,n);
  return b;
}
const le = n => number(n,4,true);
const syncSafe = n => [n>>21 & 127,n>>14 & 127,n>>7 & 127,n & 127];

function pngChunk(type, body) {
  const data = bytes(type,body);
  let crc = -1;
  for (const value of data) {
    crc ^= value;
    for (let j=0; j<8; j++) crc = (crc>>>1) ^ ((crc&1) ? 0xedb88320 : 0);
  }
  return bytes(number(body.length),data,number(~crc>>>0));
}

export function png(width=1, padding=0) {
  const header = bytes(number(width),number(1),[8,0,0,0,0]);
  return bytes([137,80,78,71,13,10,26,10],pngChunk('IHDR',header),
    padding ? pngChunk('tEXt',Buffer.alloc(padding,65)) : [],
    pngChunk('IDAT',deflateSync(Buffer.from([0,128]))),pngChunk('IEND',[]));
}

// A complete grayscale raster with one zlib stream divided across IDATs.
export function splitPng(parts) {
  const side = 1024;
  const header = bytes(number(side),number(side),[8,0,0,0,0]);
  const raster = deflateSync(Buffer.alloc((side+1)*side),{level:0});
  const chunks = [];
  for (let i=0; i<parts; i++) {
    const start = Math.floor(i*raster.length/parts);
    const end = Math.floor((i+1)*raster.length/parts);
    chunks.push(pngChunk('IDAT',raster.subarray(start,end)));
  }
  return bytes([137,80,78,71,13,10,26,10],pngChunk('IHDR',header),...chunks,pngChunk('IEND',[]));
}

export function jpeg() {
  // A single constant grey block, with one symbol in each Huffman table.
  const table = id => bytes([255,196,0,20,id,1],Buffer.alloc(16));
  return bytes([255,216,255,219,0,67,0],Buffer.alloc(64,1),
    [255,192,0,11,8,0,1,0,1,1,1,17,0],table(0),table(16),
    [255,218,0,8,1,1,0,0,63,0,63,255,217]);
}

export const expected = {title:'夜の歌',artist:'Echo',album:'Night',track:7,duration:3,cover:true};

export function id3({title=expected.title, art=png(), mime='image/png', v=4, flags=0}={}) {
  const frame = (key,short,data) => v === 2 ? bytes(short,number(data.length,3),data) :
    bytes(key,v === 4 ? syncSafe(data.length) : number(data.length),[0,0],data);
  const data = bytes(
    frame('TIT2','TT2',bytes([1,255,254],Buffer.from(title,'utf16le'))),
    frame('TPE1','TP1',bytes([0],'Echo')),
    frame('TALB','TAL',bytes([3],'Night')),
    frame('TRCK','TRK',bytes([0],'07/11')),
    frame('TLEN','TLE',bytes([0],'3000')),
    art ? frame('APIC','PIC',bytes([0],v === 2 ? 'PNG' : mime+'\0',[3],'Front\0',art)) : []);
  return bytes('ID3',[v,0,flags],syncSafe(data.length),data);
}

function blockPicture(art) {
  const mime = 'image/png';
  return bytes(number(3),number(mime.length),mime,number(0),number(1),number(1),number(8),
    number(0),number(art.length),art);
}

function comments(picture) {
  const values = ['TITLE='+expected.title,'artist=Echo','TRACKNUMBER=7/11'];
  if (picture) values.push(picture);
  values.push('ALBUM=Night');
  return bytes(le(0),le(values.length),...values.map(s => bytes(le(Buffer.byteLength(s)),s)));
}

export function flac(art=png()) {
  const block = (type,b) => bytes([type],number(b.length,3),b);
  const info = Buffer.alloc(34);
  info.writeUIntBE(44100*16,10,3);
  info.writeUInt32BE(44100*3,14);
  return bytes('fLaC',block(0,info),block(4,comments()),block(134,blockPicture(art)));
}

export function ogg(opus, art=png(1,400), raw=false) {
  const header = opus ? bytes('OpusHead',[1,2,56,1],le(48000),[0,0,0]) :
    bytes([1],'vorbis',le(0),[2],le(44100),Buffer.alloc(14));
  const picture = raw ? 'COVERART='+art.toString('base64') :
    'METADATA_BLOCK_PICTURE='+blockPicture(art).toString('base64');
  const packet = bytes(opus ? 'OpusTags' : '\x03vorbis',comments(picture));
  let sequence = 0;
  const page = (flags,data,samples=0,continues=false) => {
    const sizes = Array(Math.floor(data.length/255)).fill(255);
    if (!continues) sizes.push(data.length%255);
    return bytes('OggS',[0,flags],le(samples),le(0),le(12),le(sequence++),le(0),
      [sizes.length,...sizes],data);
  };
  const pages = [page(2,header)];
  let start = 0;
  for (let chunk=255; packet.length-start >= chunk; chunk=255*255) {
    pages.push(page(start ? 1 : 0,packet.subarray(start,start+chunk),0,true));
    start += chunk;
  }
  pages.push(page(start ? 1 : 0,packet.subarray(start)));
  return bytes(...pages,page(4,Buffer.from([0]),opus ? 48000*3+312 : 44100*3));
}

export function mp4(art=jpeg(), format=13) {
  const box = (kind,...parts) => {
    const body = bytes(...parts);
    return bytes(number(body.length+8),Buffer.from(kind,'latin1'),body);
  };
  const item = (key,value,type=1) => box(key,box('data',number(type),number(0),value));
  const list = box('ilst',item('©nam',expected.title),item('aART','Various'),item('©ART','Echo'),
    item('©alb','Night'),item('trkn',[0,0,0,7,0,11,0,0],0),item('covr',art,format));
  const movie = box('mvhd',Buffer.alloc(12),number(1000),number(3000));
  return bytes(box('ftyp','M4A ',number(0)),box('mdat',Buffer.alloc(128)),
    box('moov',movie,box('udta',box('meta',number(0),list))));
}

export function wav() {
  const chunk = (name,b) => bytes(name,le(b.length),b,b.length%2 ? [0] : []);
  const info = bytes('INFO',chunk('INAM',Buffer.from(expected.title)),chunk('IART','Echo'),
    chunk('IPRD','Night'),chunk('ITRK','7'));
  const body = bytes('WAVE',chunk('fmt ',bytes([1,0,1,0],le(8000),le(8000),[1,0,8,0])),
    chunk('data',Buffer.alloc(24000)),chunk('LIST',info));
  return bytes('RIFF',le(body.length),body);
}

export function aiff() {
  const chunk = (name,b) => bytes(name,number(b.length),b,b.length%2 ? [0] : []);
  const comm = bytes([0,1],number(132300),[0,16,64,14,172,68],Buffer.alloc(6));
  const body = bytes('AIFF',chunk('NAME',Buffer.from(expected.title)),chunk('AUTH','Echo'),chunk('COMM',comm));
  return bytes('FORM',number(body.length),body);
}

export function weba(filename='cover.png') {
  const element = (id,...items) => {
    const body = bytes(...items);
    const length = body.length < 127 ? [128+body.length] : number(0x4000+body.length,2);
    return bytes(Buffer.from(id,'hex'),length,body);
  };
  const tag = (name,value) => element('67c8',element('45a3',name),element('4487',value));
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(1500);
  return bytes(element('1a45dfa3',element('4282','webm')),
    element('18538067',
      element('1549a966',element('4489',duration),element('2ad7b1',number(2000000,3))),
      element('1f43b675',Buffer.alloc(8000)),
      element('1254c367',element('7373',tag('TITLE',expected.title),tag('ARTIST','Echo'),
        tag('ALBUM','Night'),tag('PART_NUMBER','7'))),
      element('1941a469',element('61a7',element('466e',filename),
        element('4660','image/png'),element('465c',png())))));
}
