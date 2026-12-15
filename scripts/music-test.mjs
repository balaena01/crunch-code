// Exercise the actual routes in an isolated server, including byte ranges
// used for seeking and access after a folder is moved or disconnected.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { request, startServer } from './lib/testserver.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { checkDataDir } from './lib/test-paths.mjs';
import { musicFixture, tone } from './lib/music-fixture.mjs';
import { expected, flac, id3, jpeg, mp4, ogg, png, splitPng } from './music-samples.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const port=4186;
const {world,keep,cleanup}=featureWorld('crunch-music',process.env.CRUNCH_SCRATCH || os.tmpdir());
const {folder,sub}=musicFixture(world);
let server;
async function boot() {
  if (server) await keep.stopAndWait(server.pid);
  server=await startServer({root,world,port,keep});
}

const library=(method='GET',body)=>request(port,method,'/api/music',body);
const metadata=ids=>request(port,'POST','/api/music/metadata',{ids});
const stream=(id,range,method='GET')=>binary('track/'+id,method,range?{Range:range}:{});
const cover=(id,method='GET')=>binary('cover/'+id,method);
const binary=(route,method,headers)=>raw('/'+route,method,headers);
const raw=(suffix,method,headers={})=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,method,path:'/api/music'+suffix,headers},res=>{
    const chunks=[];
    res.on('data',chunk=>chunks.push(chunk));
    res.on('end',()=>resolve({status:res.statusCode,data:Buffer.concat(chunks),headers:res.headers}));
    res.on('error',reject);
  });
  req.on('error',reject);
  req.end();
});

async function poll(revision) {
  const res=await raw('?ifRevision='+revision,'GET');
  assert.equal(res.status,200);
  assert.match(res.headers['cache-control'],/no-store/);
  return JSON.parse(res.data.toString('utf8'));
}

function fullListing(actual,expected) {
  const {folder:actualRoot,...listing}=actual;
  const {folder:expectedRoot,...original}=expected;
  assert(actualRoot===expectedRoot);
  assert.deepEqual(listing,original);
}

async function revisionChecks(initial) {
  const {revision}=initial;
  assert.match(revision,/^[a-f0-9]{32}$/);
  fullListing(await library(),initial);
  const short=await raw('?ifRevision='+revision,'GET');
  assert.equal(short.status,200);
  assert.deepEqual(JSON.parse(short.data.toString('utf8')),{unchanged:true,revision});
  assert(short.data.length<100);
  console.log('ok   matching revision returns only unchanged and revision ('+short.data.length+' bytes)');
  for (const bad of ['',revision.slice(1),'F'.repeat(32),revision+'0','%zz',revision+'&ifRevision='+revision]) {
    fullListing(await poll(bad),initial);
  }
  const query='/api/music?ifRevision='+revision;
  assert.equal((await raw('?ifRevision='+revision,'GET',{Host:'untrusted.invalid'})).status,421);
  assert.equal((await raw('?ifRevision='+revision,'POST',{'Content-Type':'application/json'})).status,403);
  assert.deepEqual(await library('POST',{folder:path.join(folder,'notes.txt')}),{error:'music-folder'});
  assert.deepEqual(await poll(revision),{unchanged:true,revision});
  // Even an identical scan is a new snapshot. A POST never returns the short form.
  const refreshed=await request(port,'POST',query,{refresh:true});
  assert.match(refreshed.revision,/^[a-f0-9]{32}$/);
  assert.notEqual(refreshed.revision,revision);
  fullListing(refreshed,{...initial,revision:refreshed.revision});
  fullListing(await poll(revision),refreshed);
  assert.deepEqual(await poll(refreshed.revision),{unchanged:true,revision:refreshed.revision});
  fullListing(await library(),refreshed);
  console.log('ok   regular and conditional GET, invalid revisions, host and page pass, failed switch and identical refresh');
  return refreshed.revision;
}

// The last response byte can arrive just before the server closes its
// handle. Windows may briefly block renaming the containing directory.
async function renameFixture(source,target) {
  for (let i=0; ; i++) {
    try { return await fs.promises.rename(source,target); }
    catch (err) {
      if (process.platform!=='win32' || !['EPERM','EBUSY'].includes(err.code) || i>=20) throw err;
      await delay(50);
    }
  }
}

async function largePlaylist() {
  const {readPlaylists}=await import('../server/music-playlists.js');
  const files=new Map();
  for (let n=0; n<20000; n++) files.set(String(n),{full:path.join(folder,n+'.mp3')});
  const rows=Buffer.from('19999.mp3\n0.mp3\n'.repeat(50001));
  const list={id:'demo',title:'Mix',full:path.join(folder,'test.m3u')};
  let reads=0;
  const result=await readPlaylists(folder,[list],files,async (root,full,read)=>{
    assert(root===folder && full===list.full);
    reads++;
    return read({read:buffer=>({bytesRead:rows.copy(buffer)})},rows.length);
  });
  assert.equal(reads,1);
  assert(result.partial);
  const {trackIds,skipped}=result.playlists[0];
  assert.equal(skipped,0);
  assert.equal(trackIds.length,100000);
  assert(trackIds.every((id,i)=>id===(i%2?'0':'19999')));
  console.log('ok   20000 indexed names, 100000 ordered references, one playlist read, no audio reads');
}

// Exercise save failures and exact interleavings without delays or a second
// listener. Use only the isolated settings and files made by this test.
async function registrationChecks(saved,proposed) {
  await checkDataDir();
  const {musicRoute}=await import('../server/music.js');
  let fail=true;
  const settings={musicFolder:saved,setMusicFolder(folder) {
    if (fail) throw new Error('synthetic save failure');
    this.musicFolder=folder;
  }};
  const call=(method,body,suffix='',res={})=>musicRoute({method,headers:{}},res,'/api/music'+suffix,method,{
    settings,readJson:async()=>body,sendJson:(_res,status,body)=>({status,body}),
  });
  const pending=call('POST',{folder:proposed});
  await Promise.resolve();
  const [post,get,busy,otherGet]=await Promise.all([pending,call('GET'),call('POST',{refresh:true}),call('GET')]);
  assert.deepEqual(busy,{status:409,body:{error:'music-busy'}});
  assert.equal(post.status,400);
  assert(get.body.folder===saved && !get.body.offline && get.body.tracks.length===1 && get.body.playlists.length===0);
  assert.match(get.body.revision,/^[a-f0-9]{32}$/);
  assert(get.body===otherGet.body);
  const retry=await call('GET');
  assert(retry.body===get.body);
  assert.equal((await call('DELETE')).status,400);
  assert((await call('GET')).body===get.body);
  fail=false;
  const {tracks}=(await call('POST',{folder:proposed})).body;
  const id=tracks.find(t=>t.ext==='flac').id;
  const response=()=>({writeHead(status) { this.status=status; },end(data) { this.data=data; }});
  const active=Array.from({length:4},()=>call('GET',null,'/cover/'+id,response()));
  const dropped=response();
  const waiting=call('GET',null,'/cover/'+id,dropped);
  dropped.destroyed=true;
  await Promise.all([...active,waiting]);
  assert(!dropped.status && !dropped.data);
  const covers=Array.from({length:8},async()=>{
    const res=response();
    await call('GET',null,'/cover/'+id,res);
    assert.equal(res.status,404);
    assert(!res.data);
  });
  const batch=call('POST',{ids:[id]},'/metadata');
  await Promise.resolve();
  await call('DELETE');
  await Promise.all(covers);
  assert.deepEqual((await batch).body,{tracks:[]});
  settings.musicFolder=saved;
  const change=call('POST',{folder:proposed});
  await Promise.resolve();
  const [selected,waitingGet]=await Promise.all([change,call('GET')]);
  assert.equal(selected.status,200);
  assert(selected.body===waitingGet.body && selected.body.tracks.some(t=>t.id===id));
  assert.notEqual(selected.body.revision,get.body.revision);
  console.log('ok   first GET shares the saved scan after a failed switch and the new scan after a successful one');
  const received=[];
  const sink=new Writable({write(chunk,encoding,done) { received.push(chunk); done(); }});
  sink.writeHead=status=>{ sink.status=status; sink.headersSent=true; };
  sink.once('pipe',()=>call('DELETE'));
  await call('GET',null,'/track/'+id,sink);
  assert.equal(sink.status,200);
  assert.equal(received.length,0);
  assert.equal(settings.musicFolder,'');
  assert.deepEqual(await call('POST',{refresh:true}),{status:400,body:{error:'music-folder'}});
  console.log('ok   failed save and forget, concurrent GET, busy POST 409, empty refresh 400, disconnects and queued covers');

  // Simulate the first GET of a saved library under a different spelling.
  // A refresh of that same location must not need to rewrite the settings.
  const canonical=fs.realpathSync(proposed);
  const variant=process.platform==='win32'
    ? canonical.replace(/^[a-z]/i,c=>c===c.toUpperCase()?c.toLowerCase():c.toUpperCase())
    : canonical;
  settings.musicFolder=variant+path.sep+'.'+path.sep;
  fail=true;
  const first=(await call('GET')).body;
  assert(!first.offline && first.folder!==settings.musicFolder && first.tracks.some(t=>t.id===id));
  assert((await call('GET')).body===first);
  const head=response();
  await call('HEAD',null,'/track/'+id,head);
  assert.equal(head.status,200);
  assert.equal((await call('POST',{ids:[id]},'/metadata')).body.tracks[0].id,id);
  const art=response();
  await call('GET',null,'/cover/'+id,art);
  assert.equal(art.status,200);
  assert.equal((await call('POST',{refresh:true})).status,200);
  settings.musicFolder=saved;
  const stale=response();
  await call('HEAD',null,'/track/'+id,stale);
  assert.equal(stale.status,404);
  assert.equal((await call('GET')).body.tracks.length,1);
  fs.mkdirSync(path.join(saved,'inside'));
  settings.musicFolder=path.join(saved,'inside');
  const registeredEmpty=(await call('GET')).body;
  assert(!registeredEmpty.offline && registeredEmpty.tracks.length===0);
  assert.match(registeredEmpty.revision,/^[a-f0-9]{32}$/);
  settings.musicFolder=path.join(folder,'outside','inside');
  const redirected=(await call('GET')).body;
  assert(redirected.offline && !redirected.tracks.length && !Object.hasOwn(redirected,'revision'));
  assert.equal((await call('POST',{folder:settings.musicFolder+path.sep})).status,400);
  console.log('ok   equivalent saved paths, reused listing, HEAD, metadata, cover, refresh, changed root and redirected parent');
}

try {
  await import('./music-tags-test.mjs');
  await largePlaylist();
  const other=path.join(world,'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other,'01 Signal & Rain.wav'),tone(550));
  const link=process.platform==='win32'?'junction':'dir';
  fs.symlinkSync(other,path.join(folder,'outside'),link);
  // Even an MP4 container with music tags is not public under a video extension.
  const video=path.join(fs.realpathSync(folder),'clip.mp4');
  fs.writeFileSync(video,mp4());
  fs.writeFileSync(path.join(folder,'second.MP4'),mp4());
  const rejected=[
    'https://invalid.example/test.mp3','file:///demo.wav','//local/share.wav','\\\\local\\share.wav',
    'X:relative.wav','../.hidden.wav','../notes.txt','../outside/01 Signal & Rain.wav',
    '../../Vinyl/02 夜の港.wav',path.join(other,'01 Signal & Rain.wav'),'unknown.wav','nested.m3u',
    '../clip.mp4',path.join(fs.realpathSync(folder),'second.MP4'),
  ];
  fs.writeFileSync(path.join(sub,'01 Mix.M3U8'),[
    '\ufeff#EXTM3U','#EXTINF:12,Ignored label','./01 Signal & Rain.wav','',
    '..\\02 夜の港.wav','01 Signal & Rain.wav',path.join(fs.realpathSync(folder),'10 After Hours.WAV'),
    ...rejected,
  ].join('\r\n'));
  fs.writeFileSync(path.join(folder,'02 Mix.m3u'),Buffer.concat([
    Buffer.from('02 '),Buffer.from([0x96,0xe9,0x82,0xcc,0x8d,0x60]),Buffer.from('.wav\n'),
  ]));
  fs.writeFileSync(path.join(folder,'.hidden.m3u'),'02 夜の港.wav');
  await boot();
  const empty={folder:'',tracks:[],playlists:[],partial:false};
  assert.deepEqual(await library(),empty);
  assert.deepEqual(await poll('0'.repeat(32)),empty);
  assert.deepEqual(await library('POST',{refresh:true}),{error:'music-folder'});
  const workspaces=await request(port,'GET','/api/workspaces');
  for (const invalid of ['', '..', path.join(world,'data'),path.join(folder,'notes.txt'),path.join(folder,'outside')]) {
    assert.equal((await library('POST',{folder:invalid})).error,'music-folder');
  }
  const initial=await library('POST',{folder});
  const {tracks,playlists,partial}=initial;
  assert(!partial);
  assert.deepEqual(tracks.map(t=>t.title),['02 夜の港','10 After Hours','01 Signal & Rain']);
  assert.equal(tracks[2].dir,'Side B');
  assert.deepEqual(await request(port,'GET','/api/workspaces'),workspaces);
  assert(!JSON.stringify(tracks).includes(folder));
  console.log('ok   folder boundaries, subfolders, links, hidden files, numeric order, workspace isolation');
  const beforeBoot=await revisionChecks(initial);

  const id=tracks[0].id;
  assert.equal(playlists.length,2);
  for (const list of playlists) assert.match(list.id,/^[a-f0-9]{32}$/);
  assert.deepEqual(playlists[0],{id:playlists[0].id,title:'01 Mix',
    trackIds:[tracks[2].id,id,tracks[2].id,tracks[1].id],skipped:rejected.length});
  assert.deepEqual(playlists[1],{id:playlists[1].id,title:'02 Mix',trackIds:[id],skipped:0});
  assert.deepEqual((await library()).playlists,playlists);
  assert.equal((await stream(playlists[0].id)).status,404);
  assert.equal((await cover(playlists[0].id)).status,404);
  assert.deepEqual(await metadata([playlists[0].id]),{tracks:[]});
  console.log('ok   BOM, Shift_JIS, nested relative and absolute M3U entries, duplicates, skipped count, ID isolation');

  const bytes=tone(220,20);
  const full=await stream(id);
  assert.equal(full.status,200);
  assert.equal(full.headers['content-type'],'audio/wav');
  assert.equal(full.headers['accept-ranges'],'bytes');
  assert(full.data.equals(bytes));
  const head=await stream(id,null,'HEAD');
  assert.equal(head.status,200);
  assert.equal(+head.headers['content-length'],bytes.length);
  assert.equal(head.data.length,0);
  for (const [r,lo,hi] of [['0-1',0,1],['10-20',10,20],['-20',bytes.length-20,bytes.length-1],
    ['2345-',2345,bytes.length-1],['17-9999999',17,bytes.length-1]]) {
    const sliced=await stream(id,'bytes='+r);
    assert.equal(sliced.status,206);
    assert.equal(sliced.headers['content-range'],'bytes '+lo+'-'+hi+'/'+bytes.length);
    assert(sliced.data.equals(bytes.subarray(lo,hi+1)));
  }
  for (const r of ['-','-0','9-2','99999999-','1-3,4-7','x']) {
    const res=await stream(id,'bytes='+r);
    assert.equal(res.status,416);
    assert.equal(res.headers['content-range'],'bytes */'+bytes.length);
  }
  assert.equal((await stream('0'.repeat(32))).status,404);
  console.log('ok   HEAD, full track, seek, suffix, invalid ranges, unknown track');

  await boot();
  const restored=await poll(beforeBoot);
  assert.match(restored.revision,/^[a-f0-9]{32}$/);
  assert.notEqual(restored.revision,beforeBoot);
  fullListing(restored,{...initial,revision:restored.revision});
  fullListing(await library(),restored);
  const videoId=createHash('sha256').update(video).digest('hex').slice(0,32);
  assert.equal((await stream(videoId,'bytes=0-1')).status,404);
  assert.equal((await cover(videoId)).status,404);
  assert.deepEqual(await metadata([videoId]),{tracks:[]});
  console.log('ok   .mp4 and .MP4 excluded from saved library, M3U, streams, metadata and covers');
  assert.deepEqual(await metadata([tracks[2].id]),{tracks:[{id:tracks[2].id,duration:12}]});
  assert.equal((await stream(tracks[2].id,'bytes=0-1')).status,206);
  await renameFixture(sub,path.join(world,'moved'));
  fs.symlinkSync(other,sub,link);
  assert.equal((await stream(tracks[2].id)).status,404);
  assert.deepEqual(await metadata([tracks[2].id]),{tracks:[]});
  const reloaded=await library('POST',{refresh:true});
  assert.notEqual(reloaded.revision,restored.revision);
  fullListing(await poll(restored.revision),reloaded);
  assert.equal(reloaded.tracks.length,2);
  assert.deepEqual(reloaded.playlists,[playlists[1]]);
  const switched=await library('POST',{folder:other});
  assert.equal(switched.tracks.length,1);
  assert.match(switched.revision,/^[a-f0-9]{32}$/);
  assert.notEqual(switched.revision,reloaded.revision);
  fullListing(await poll(reloaded.revision),switched);
  assert.deepEqual(await poll(switched.revision),{unchanged:true,revision:switched.revision});
  assert.equal((await stream(id)).status,404);
  const replacement=(await library()).tracks[0].id;
  assert.deepEqual(await library('DELETE'),empty);
  assert.deepEqual(await poll(switched.revision),empty);
  assert.equal((await stream(replacement)).status,404);
  assert.equal((await library()).folder,'');
  console.log('ok   saved folder, link replacement, rescan, change and disconnect');

  const deep=path.join(world,'levels');
  const level8=path.join(deep,...Array(8).fill('sub'));
  const level9=path.join(level8,'last');
  fs.mkdirSync(level9,{recursive:true});
  fs.writeFileSync(path.join(level8,'inside.wav'),tone(220,0.1));
  fs.writeFileSync(path.join(level9,'outside.wav'),tone(330,0.1));
  const depth=await library('POST',{folder:deep});
  assert.equal(depth.partial,true);
  assert.deepEqual(depth.tracks.map(t=>t.title),['inside']);
  console.log('ok   depth 8 included, depth 9 excluded with partial warning');
  const detached=path.join(world,'detached');
  await renameFixture(deep,detached);
  fullListing(await poll(depth.revision),{...empty,folder:depth.folder,offline:true});
  await renameFixture(detached,deep);
  const back=await poll(depth.revision);
  assert.match(back.revision,/^[a-f0-9]{32}$/);
  assert.notEqual(back.revision,depth.revision);
  fullListing(back,{...depth,revision:back.revision});
  console.log('ok   no stale short reply after boot, library change, disconnect, offline folder or recovery');

  const tagged=path.join(world,'tags');
  fs.mkdirSync(tagged);
  const songs=['a.mp3','b.flac','c.m4a','d.m4a','e.ogg','f.opus'];
  const split=splitPng(600);
  const contents=[id3(),flac(split),mp4(),mp4(png(),14),ogg(false,png()),ogg(true,png())];
  songs.forEach((name,i)=>fs.writeFileSync(path.join(tagged,name),contents[i]));
  fs.writeFileSync(path.join(tagged,'g.mp3'),id3({art:Buffer.from('<svg><title>test</title></svg>')}));
  fs.writeFileSync(path.join(tagged,'h.mp3'),Buffer.from('ID3\x04\0\0\x7f\x7f\x7f\x7f'));
  fs.writeFileSync(path.join(tagged,'ignored.png'),png());
  const added=await library('POST',{folder:tagged});
  assert.equal(added.tracks.length,8);
  for (const song of added.tracks) assert.deepEqual(Object.keys(song).sort(),['dir','ext','id','title']);
  assert.deepEqual(added.tracks.map(t=>t.title),[...'abcdefgh']);
  const ids=added.tracks.map(t=>t.id);
  const info=await metadata(ids);
  assert.deepEqual(info.tracks.slice(0,6),ids.slice(0,6).map(id=>({id,...expected})));
  assert(!info.tracks[6].cover);
  assert.deepEqual(info.tracks[7],{id:ids[7]});
  assert.deepEqual(await metadata([]),{tracks:[]});
  assert.deepEqual(await metadata(['f'.repeat(32)]),{tracks:[]});
  assert.equal((await metadata(Array(40).fill(ids[0]))).tracks.length,40);
  for (const bad of [null,{},[null],['../a.mp3'],[42],Array(41).fill(ids[0])]) {
    assert.deepEqual(await metadata(bad),{error:'music-ids'});
  }
  assert.equal((await binary('metadata','POST',{'Content-Type':'application/json'})).status,403);
  assert.equal((await binary('metadata','GET')).status,405);
  console.log('ok   metadata API, legacy listing, 40/41 boundary, unknown IDs, page pass and invalid bodies');

  const images=await Promise.all(ids.map(id=>cover(id)));
  for (const [i,res] of images.entries()) {
    if (i >= 6) {
      assert.equal(res.status,404);
      continue;
    }
    const jpg=i===2;
    assert.equal(res.status,200);
    assert(res.data.equals(jpg?jpeg():i===1?split:png()));
    assert.equal(res.headers['content-type'],jpg?'image/jpeg':'image/png');
    assert.equal(res.headers['x-content-type-options'],'nosniff');
    assert.equal(res.headers['cross-origin-resource-policy'],'same-origin');
    assert.match(res.headers['cache-control'],/no-store/);
    assert.equal(+res.headers['content-length'],res.data.length);
  }
  const coverHead=await cover(ids[0],'HEAD');
  assert.equal(coverHead.status,200);
  assert.equal(coverHead.data.length,0);
  assert.equal(+coverHead.headers['content-length'],png().length);
  assert.equal((await binary('cover/'+ids[0],'GET',{Host:'untrusted.invalid'})).status,421);
  for (const bad of ['f'.repeat(32),'ignored.png','%2E%2E%2Fignored.png']) assert.equal((await cover(bad)).status,404);
  for (const [i,name] of songs.entries()) assert(fs.readFileSync(path.join(tagged,name)).equals(contents[i]));
  console.log('ok   on-demand JPEG/PNG, response headers, malformed artwork, path rejection, unchanged audio');

  const first=path.join(tagged,songs[0]);
  const original=fs.statSync(first);
  fs.writeFileSync(first,id3({title:'朝の歌'}));
  fs.utimesSync(first,original.atime,original.mtime);
  assert.equal((await metadata([ids[0]])).tracks[0].title,'朝の歌');
  fs.writeFileSync(first,id3({art:null}));
  assert.equal((await cover(ids[0])).status,404);
  assert(!(await metadata([ids[0]])).tracks[0].cover);
  await renameFixture(first,path.join(world,'away.mp3'));
  fs.linkSync(path.join(world,'away.mp3'),first);
  assert.deepEqual(await metadata([ids[0]]),{tracks:[]});
  assert.equal((await stream(ids[0])).status,404);
  assert.equal((await cover(ids[0])).status,404);
  fs.writeFileSync(path.join(tagged,'large.m3u8'),Buffer.alloc(2*1024*1024+1,65));
  const limited=await library('POST',{refresh:true});
  assert(limited.partial && !limited.playlists.length);
  assert(!limited.tracks.some(t=>t.id===ids[0]));
  assert.equal((await library('POST',{folder:other})).tracks.length,1);
  assert.deepEqual(await metadata(ids),{tracks:[]});
  assert.equal((await cover(ids[1])).status,404);
  await library('POST',{folder:tagged});
  assert.equal((await cover(ids[1])).status,200);
  assert.deepEqual((await library('DELETE')).playlists,[]);
  assert.deepEqual(await metadata(ids),{tracks:[]});
  assert.equal((await cover(ids[1])).status,404);
  console.log('ok   cache freshness, hard links, playlist byte limit, cover and metadata revocation');
  await registrationChecks(other,tagged);
} finally {
  await cleanup();
}
