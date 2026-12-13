// Exercise the actual routes in an isolated server, including byte ranges
// used for seeking and access after a folder is moved or disconnected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keeper, request, startServer } from './lib/testserver.mjs';
import { musicFixture, tone } from './lib/music-fixture.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const port=3966;
const keep=keeper();
const world=fs.mkdtempSync(path.join(os.tmpdir(),'crunch-music-'));
keep.dirs.add(world);
const {env,folder,sub}=musicFixture(world);
let server;
async function boot() {
  if (server) await keep.stopAndWait(server.pid);
  server=await startServer({root,world,port,keep,env:{...env,CRUNCH_UPDATE_CHECK:'off',CRUNCH_KERNEL_FETCH:'off'}});
}

const library=(method='GET',body)=>request(port,method,'/api/music',body);
const stream=(id,range,method='GET')=>new Promise((resolve,reject)=>{
  const headers=range?{Range:range}:{};
  const req=http.request({host:'127.0.0.1',port,method,path:'/api/music/track/'+id,headers},res=>{
    const chunks=[];
    res.on('data',chunk=>chunks.push(chunk));
    res.on('end',()=>resolve({status:res.statusCode,data:Buffer.concat(chunks),headers:res.headers}));
    res.on('error',reject);
  });
  req.on('error',reject);
  req.end();
});

try {
  const other=path.join(world,'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other,'01 Signal & Rain.wav'),tone(550));
  const link=process.platform==='win32'?'junction':'dir';
  fs.symlinkSync(other,path.join(folder,'outside'),link);
  await boot();
  assert.deepEqual((await library()).tracks,[]);
  const workspaces=await request(port,'GET','/api/workspaces');
  for (const invalid of ['', '..', path.join(world,'data'),path.join(folder,'notes.txt'),path.join(folder,'outside')]) {
    assert.equal((await library('POST',{folder:invalid})).error,'music-folder');
  }
  const {tracks,partial}=await library('POST',{folder});
  assert(!partial);
  assert.deepEqual(tracks.map(t=>t.title),['02 夜の港','10 After Hours','01 Signal & Rain']);
  assert.equal(tracks[2].dir,'Side B');
  assert.deepEqual(await request(port,'GET','/api/workspaces'),workspaces);
  assert(!JSON.stringify(tracks).includes(folder));
  console.log('ok   folder boundaries, subfolders, links, hidden files, numeric order, workspace isolation');

  const id=tracks[0].id;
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
  assert.deepEqual((await library()).tracks,tracks);
  assert.equal((await stream(tracks[2].id,'bytes=0-1')).status,206);
  fs.renameSync(sub,path.join(world,'moved'));
  fs.symlinkSync(other,sub,link);
  assert.equal((await stream(tracks[2].id)).status,404);
  assert.equal((await library('POST',{refresh:true})).tracks.length,2);
  assert.equal((await library('POST',{folder:other})).tracks.length,1);
  assert.equal((await stream(id)).status,404);
  const replacement=(await library()).tracks[0].id;
  assert.equal((await library('DELETE')).tracks.length,0);
  assert.equal((await stream(replacement)).status,404);
  assert.equal((await library()).folder,'');
  console.log('ok   saved folder, link replacement, rescan, change and disconnect');
} finally {
  if (server) await keep.stopAndWait(server.pid);
  await keep.removeDir(world);
}
