// Bounded, in-memory reads, including a sparse movie that exceeds 32 bits.
import assert from 'node:assert/strict';
import { readMetadata } from '../server/music-metadata.js';
import { aiff, expected, flac, id3, jpeg, mp4, ogg, png, splitPng, wav, weba } from './music-samples.mjs';

async function parse(ext, file, cover=true) {
  let total = 0, calls = 0;
  const handle = { async read(buffer,offset,n,at) {
    total += n;
    calls++;
    return {bytesRead:file.copy(buffer,offset,at,at+n)};
  }};
  const result = await readMetadata(handle,file.length,ext,cover);
  return {...result,total,calls};
}

for (const [ext,bytes,art] of [
  ['.mp3',id3({v:2}),png()], ['.mp3',id3({v:3}),png()], ['.mp3',id3({art:png(1,300)}),png(1,300)],
  ['.aac',id3(),png()], ['.flac',flac(),png()], ['.m4a',mp4(),jpeg()], ['.m4a',mp4(png(),14),png()],
  ['.opus',ogg(true),png(1,400)], ['.ogg',ogg(false),png(1,400)], ['.oga',ogg(false,png(1,400),true),png(1,400)],
  ['.weba',weba(),png()],
]) {
  const {info,image} = await parse(ext,bytes);
  assert.deepEqual(info,expected,ext);
  assert(image.data.equals(art),ext);
  const fields = await parse(ext,bytes,false);
  assert.deepEqual(fields.info,expected,ext);
  assert.equal(fields.image?.data,undefined);
}
const {cover,...noArt} = expected;
assert.deepEqual((await parse('.wav',wav())).info,noArt);
assert.deepEqual((await parse('.aiff',aiff())).info,{title:expected.title,artist:expected.artist,duration:3});
const v1 = Buffer.alloc(128);
v1.write('TAGOne');
v1.write('Two',33);
v1.write('Three',63);
v1[126] = 2;
assert.deepEqual((await parse('.mp3',v1)).info,{title:'One',artist:'Two',album:'Three',track:2});
const frames = Buffer.alloc(417*2);
for (const at of [0,417]) frames.set([255,251,144,0],at);
assert.equal((await parse('.mp3',frames)).info.duration,frames.length*8/128000);
frames.write('Xing',36);
frames.writeUInt32BE(1,40);
frames.writeUInt32BE(100,44);
assert.equal((await parse('.mp3',frames)).info.duration,115200/44100);
console.log('ok   ID3v1/v2.2/v2.3/v2.4, MPEG, AAC, FLAC, M4A (MP4 tags), Ogg, Opus, WAV, AIFF and WebA');

const svg = Buffer.from('<svg xmlns="urn:invalid"><rect width="1"/></svg>');
for (const [ext,file] of [
  ['.mp3',id3({art:svg})], ['.mp3',id3({art:png(),mime:'image/svg+xml'})],
  ['.mp3',id3({art:png(5000)})], ['.mp3',id3({art:png(1,4*1024*1024)})],
  ['.mp3',id3({art:Buffer.concat([png(),svg])})], ['.flac',flac(png().subarray(0,42))],
  ['.m4a',mp4(png())], ['.m4a',mp4(jpeg().subarray(0,-2))], ['.m4a',mp4(svg)],
  ['.opus',ogg(true,svg)], ['.ogg',ogg(false,png(0))],
  ['.weba',weba('other.png')], ['.weba',weba('../cover.png')], ['.weba',weba('cover.jpg')],
]) {
  const result = await parse(ext,file);
  assert.equal(result.image,undefined,ext);
  assert(!result.info.cover,ext);
  assert.equal(result.info.title,expected.title);
}
for (const title of ['file:///demo','/demo/hidden','X:\\demo\\hidden','\\\\share\\hidden','x'.repeat(513),
  'Track (X:\\demo\\hidden)','Song = /demo/hidden']) {
  assert.equal((await parse('.mp3',id3({title}))).info.title,undefined);
}
console.log('ok   mismatched MIME, SVG, truncated pictures, dimensions, byte limit and path-like titles');

const split = splitPng(600);
for (const [ext,bytes] of [['.mp3',id3({art:split})],['.flac',flac(split)],['.opus',ogg(true,split)]]) {
  const result = await parse(ext,bytes,false);
  assert.deepEqual(result.info,expected,ext);
  assert(result.calls <= 1024 && result.total < 100000,ext);
  assert((await parse(ext,bytes)).image.data.equals(split),ext);
}
const fragmented = flac(splitPng(900));
for (const wantCover of [false,true]) {
  const result = await parse('.flac',fragmented,wantCover);
  assert(!result.image && !result.info.cover);
  assert(result.calls <= 1024);
}
console.log('ok   PNG with 600 IDAT chunks, over-limit PNG rejected, bounded metadata reads');

const huge = png(1,1024*1024);
for (const [ext,data] of [['.mp3',id3({art:huge})],['.flac',flac(huge)],['.m4a',mp4(huge,14)],['.ogg',ogg(true,huge)]]) {
  const result = await parse(ext,data,false);
  assert(result.total < 80000,ext);
  assert.deepEqual(result.info,expected);
  assert((await parse(ext,data)).image.data.equals(huge));
}
const large = Buffer.alloc(16);
large.writeUInt32BE(1,0);
large.write('mdat',4);
const offset = 2**33;
large.writeBigUInt64BE(BigInt(offset),8);
const movie = mp4();
let bytesRead = 0;
const sparse = await readMetadata({async read(b,start,n,at) {
  bytesRead += n;
  const data = at < offset ? large : movie;
  const pos = at < offset ? at : at-offset;
  return {bytesRead:data.copy(b,start,pos,pos+n)};
}},offset+movie.length,'.m4a',false);
assert.deepEqual(sparse.info,expected);
assert(bytesRead < 1024);
for (const [ext,data] of [['.mp3',id3()],['.flac',flac()],['.m4a',mp4()],['.oga',ogg(false)],['.wav',wav()]]) {
  for (const n of [0,1,5,9,16,25,data.length-1]) {
    const result = await parse(ext,data.subarray(0,n));
    assert(result.calls <= 1024);
    assert(result.total <= 12*1024*1024);
  }
}
const manyBoxes = Buffer.alloc(8*1500);
for (let pos=0; pos<manyBoxes.length; pos+=8) manyBoxes.writeUInt32BE(8,pos);
assert.equal((await parse('.m4a',manyBoxes)).calls,1024);
console.log('ok   lazy 1 MiB pictures, 8 GiB media skip, truncated tags and read limits');
