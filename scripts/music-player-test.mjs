import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { _dicts } from '../web/js/i18n.js';
import { MusicPlayer } from '../web/js/music-player.js';
import { libraryOf, searchTracks, albumsOf, localLibrary, MusicTags } from '../web/js/music-library.js';
import { MusicOrder, folderKey, moveItem } from '../web/js/music-order.js';
import { MusicShelf } from '../web/js/music-storage.js';
import { musicFrame, setMusicSignal } from '../web/js/music-signal.js';

const tracks = ['a','b','c'].map((id, i) => ({ id, title: 'file' + i, ext:'wav', dir: 'Disc ' + i }));
const library = { folder:'/test/one', tracks, playlists:[{ title:'Mix', trackIds:['a','b','a','other'], skipped:1 }] };

test('music commands and button labels exist in each language', () => {
  for (const file of ['music.js','music-view.js']) {
    const source = fs.readFileSync(new URL('../web/js/' + file, import.meta.url), 'utf8');
    for (const [, id] of source.matchAll(/(?:command|label)\('([a-zA-Z]+)'/g)) {
      for (const lang of ['ja','en']) assert(_dicts[lang]['music.' + id], lang + ' ' + id);
    }
  }
  for (const lang of ['ja','en']) assert(_dicts[lang]['music.newWithTrack']);
});

test('M3U occurrences, next override, move, remove, repeat and previous', () => {
  const data = libraryOf(library);
  const order = new MusicOrder(data.ids);
  const ids = data.playlists[0].ids;
  assert.deepEqual(ids,['a','b','a']);
  order.start(ids,0);
  order.queue.push('b','a','c');
  moveItem(order.queue,2,-1);
  moveItem(order.queue,2,0);
  assert.deepEqual(order.queue,['b','c']);
  const next = dir => { order.step(dir); return order.id; };
  assert.deepEqual([next(1),next(1),next(-1),next(1),next(1),next(1)],['b','c','b','c','b','a']);
  assert.equal(order.step(1,true),false);
  order.repeat = 'all';
  assert(order.step(1,true));
  assert.equal(order.index,0);
  order.repeat = 'one';
  assert(order.step(1,true));
  assert.equal(order.index,0);
  assert.equal(next(1),'b');
});

test('shuffle exhausts every occurrence, manual previous follows the same order', () => {
  const order = new MusicOrder(['a','b','a','c']);
  order.start(order.all,2);
  order.setShuffle(true);
  const positions = [order.index];
  while (order.step(1,true)) positions.push(order.index);
  assert.equal(positions[0],2);
  assert.equal(new Set(positions).size,4);
  order.step(-1);
  assert.equal(order.index,positions[2]);
  const restored = new MusicOrder(order.all, order.snapshot(), { id:order.id, index:order.index });
  assert.equal(restored.index,order.index);
  assert.deepEqual(restored.permutation,order.permutation);
  order.setShuffle(false);
  assert.equal(order.index,positions[2]);
});

test('visible tags, bounded manual batches, search and album order with 20,000 songs', async () => {
  const data = libraryOf({folder:'/test/Vinyl', tracks:Array.from({length:20000},(_,i)=>({
    id:'i'+i, title:'track'+i, dir:'Side B', ext:'wav'
  }))});
  const calls = [];
  const tags = new MusicTags(data, () => {}, async (method,path,{ids}) => {
    calls.push(ids.length);
    assert(ids.length<=40);
    assert.equal(path,'/api/music/metadata');
    return {tracks:ids.map((id,i)=>({id, album:'Night', artist:'Echo', title:'Phase '+id, track:500-i}))};
  });
  tags.want(['i19999','i10']);
  clearTimeout(tags.timer);
  await tags.read();
  assert.deepEqual(calls,[2]);
  assert.deepEqual(searchTracks(data,data.ids,'echo night 19999'), ['i19999']);
  assert.deepEqual(searchTracks(data,data.ids,'TRACK19999.wav side'), ['i19999']);
  assert.equal(searchTracks(data,data.ids,'Vinyl').length,20000);
  assert.deepEqual(albumsOf(data,['i19999','i10'])[0].ids,['i10','i19999']);
  tags.want([],400);
  while (tags.more) { clearTimeout(tags.timer); await tags.read(); }
  assert.equal(tags.count,402);
  assert.equal(calls.length,11);
  tags.stop();
});

test('late metadata and old servers cannot overwrite the active library', async () => {
  const data = libraryOf(library);
  let resolve;
  const tags = new MusicTags(data, () => assert.fail('stale reply'), () => new Promise(r=>{resolve=r;}));
  tags.want(['a']);
  clearTimeout(tags.timer);
  const pending = tags.read();
  tags.stop();
  resolve({tracks:[{id:'a',title:'wrong'}]});
  await pending;
  assert.equal(data.songs.get('a').title,'file0');
  const old = new MusicTags(data, () => {}, async () => { throw {status:404}; });
  old.want(['b']);
  clearTimeout(old.timer);
  await old.read();
  assert(old.disabled);
  assert.equal(old.count,0);
});
class AudioStub extends EventTarget {
  paused = true;
  ended = false;
  volume = 1;
  count = 0;
  src = '';
  currentTime = 0;
  duration = 120;
  emit(name) { this.dispatchEvent(new Event(name)); }
  pause() { this.paused = true; this.emit('pause'); }
  play() {
    this.count++;
    this.ended = this.paused = false;
    this.emit('loadedmetadata');
    this.emit('playing');
    return Promise.resolve();
  }
  load() { this.currentTime = 0; }
  removeAttribute(name) { this[name] = ''; }
  end() { this.ended = this.paused = true; this.emit('ended'); }
}

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{
  getItem:key => storage.get(key) || null, setItem:(key,value) => storage.set(key,value),
  removeItem:key => storage.delete(key),
}});
function create(request) {
  const p = new MusicPlayer(new AudioStub(), {volume:.5, muted:false}, () => {}, request);
  p.install(library);
  return p;
}
test('resume is passive, namespaced and never stores paths or audio', async () => {
  storage.clear();
  const p = create();
  p.select(p.order.all,2);
  p.seek(.2);
  await p.shelf.favorite('a',true);
  await p.shelf.nameList(null,'Mix',['b','a','b']);
  p.order.queue.push('a','b');
  p.syncVolume(37);
  p.saveOrder();
  p.toggle();
  assert.equal(p.audio.volume,.185);
  const saved = JSON.stringify([...storage]);
  assert(!/test|file[0-9]|blob:|Disc|wav/.test(saved));
  assert.notEqual(folderKey('/test/one'),folderKey('/different/one'));
  const fresh = create();
  assert.equal(fresh.elapsed,24);
  assert.equal(fresh.audio.src,'');
  assert.equal(fresh.audio.count,0);
  assert.equal(fresh.order.id,'c');
  assert.equal(fresh.volume,37);
  assert.deepEqual(fresh.order.queue,['a','b']);
  assert.deepEqual(fresh.shelf.lists,p.shelf.lists);
  fresh.toggle();
  assert.equal(fresh.audio.currentTime,24);
  fresh.install(library);
  assert.equal(fresh.audio.count,1);
  assert(fresh.playing);
  fresh.install({...library,folder:'/different/one'});
  assert(!fresh.playing && !fresh.audio.src && !fresh.selected && !fresh.shelf.stars.size);
  fresh.install(library);
  assert(fresh.shelf.stars.has('a'));
  fresh.install({folder:'',tracks:[]});
  assert(!fresh.playing && !fresh.hasResume);
});

test('older server is local only, files stay out of storage and metadata', async () => {
  storage.clear();
  const p = new MusicPlayer(new AudioStub(), {volume:.5}, () => {}, async () => { throw {status:404}; });
  await p.load();
  assert(p.library.local);
  const local = localLibrary(['03.wav','02.wav','04.m4a','05.mp4','draft.txt','.secret.mp3'].map(name=>({name,webkitRelativePath:'Local/'+name})));
  p.install(local);
  assert(p.tags.disabled);
  assert.deepEqual(local.tracks.map(song=>song.title),['02','03','04']);
  await p.shelf.favorite(p.order.id,true);
  p.saveOrder();
  assert.equal(storage.size,0);
});

test('no capture, suspended context, disconnect, silence, real bins and mute', () => {
  const p = create();
  p.toggle();
  const track = musicFrame().track;
  assert(musicFrame().playing && !musicFrame().active && !musicFrame().beat);
  const audio = p.audio;
  let stops = 0, inputs = 0;
  audio.captureStream = () => ({getTracks:()=>[{stop:()=>stops++}]});
  const ctx = p.sfx.ctx = {
    sampleRate:48000, state:'running',
    createMediaStreamSource() { inputs++; return { connect(){}, disconnect(){} }; },
    createAnalyser() { return { context:this, frequencyBinCount:1024, disconnect(){},
      getByteFrequencyData(bins) { bins[3]=200; bins[360]=180; } }; },
    resume:async () => {},
  };
  const frame = musicFrame();
  assert(frame.active && frame.bass>.7 && frame.level>.7 && frame.beat===0);
  assert(frame.bands instanceof Float32Array && frame.bands.length===32);
  assert(frame.bands.every(v=>v>=0 && v<=1));
  for(let i=0;i<100;i++) musicFrame();
  assert.equal(inputs,1);
  ctx.state='suspended';
  assert(!musicFrame().active && p.playing);
  p.sfx.muted=true;
  p.syncVolume();
  assert.equal(stops,1);
  assert(!musicFrame().active && !musicFrame().bands.some(Boolean));
  assert.equal(musicFrame().track,track);
  p.sfx.muted=false;
  ctx.state='running';
  p.syncVolume();
  assert(musicFrame().active);
  p.toggle();
  assert(!musicFrame().playing && !musicFrame().active);
  setMusicSignal(null,null,false);
});

test('ended repeats stop on rapid loops, unreadable files stop without retry', async () => {
  storage.clear();
  const p = create();
  p.order.repeat='one';
  p.toggle();
  for (let i=0;i<5;i++) p.audio.end();
  assert.equal(p.audio.count,5);
  assert(!p.playing && !musicFrame().playing);
  const next = create();
  next.audio.play = () => Promise.reject({name:'NotAllowedError'});
  next.toggle();
  await Promise.resolve();
  assert.equal(next.error,'Blocked');
  assert(!next.playing);
  next.audio.error = { code:4 };
  next.audio.emit('error');
  assert.equal(next.error,'Failed');
  assert(!musicFrame().playing);
});

test('partial results preserve missing IDs and independent edits from stale tabs', async () => {
  storage.clear();
  const a = create(), b = create();
  await a.shelf.favorite('b',true);
  await b.shelf.favorite('a',true);
  await a.shelf.nameList(null,'List A',['a','b','a','c']);
  await b.shelf.nameList(null,'List B',['c']);
  const list = a.shelf.lists[0];
  await b.shelf.changeList(list.uid,{add:'b'});
  const stale = await a.shelf.changeList(list.uid,{expected:list.ids,index:1});
  assert.equal(stale,'changed');
  a.install({...library,partial:true,tracks:tracks.slice(0,1)});
  await a.shelf.favorite('a',false);
  await a.shelf.nameList(list.uid,'Renamed');
  b.order.repeat = 'all';
  b.saveOrder();
  const c = create();
  assert.deepEqual([...c.shelf.stars],['b']);
  assert.deepEqual(c.shelf.lists.map(l=>l.name),['Renamed','List B']);
  assert.deepEqual(c.shelf.lists[0].ids,['a','b','a','c','b']);
  assert.equal(c.order.repeat,'all');
});

test('dev records split once, preserving missing and repeated track occurrences', async () => {
  storage.clear();
  const key = folderKey(library.folder);
  const ids = ['b','missing','b'];
  const old = {stars:['b','missing','b'],lists:[{name:'Mix',ids},{uid:'keep',name:'More',ids:[]}],queue:['c']};
  localStorage.setItem(key,JSON.stringify(old));
  const a = create();
  assert.deepEqual([...a.shelf.stars],['b','missing']);
  assert.deepEqual(a.shelf.lists[0].ids,ids);
  assert.equal(a.shelf.lists[1].uid,'keep');
  assert.deepEqual(a.order.queue,['c']);
  const b = create();
  assert.deepEqual(b.shelf.lists,a.shelf.lists);
  await b.shelf.changeList(b.shelf.lists[0].uid);
  await b.shelf.favorite('b',false);
  await b.shelf.favorite('missing',false);
  const c = create();
  assert.equal(c.shelf.stars.size,0);
  assert.deepEqual(c.shelf.lists,[old.lists[1]]);
  a.select(a.order.all,0);
  assert(!('stars' in JSON.parse(storage.get(key))) && !('lists' in JSON.parse(storage.get(key))));
  const d = create();
  assert.equal(d.shelf.stars.size,0);
  assert.deepEqual(d.shelf.lists,[old.lists[1]]);
});

test('a partial migration cannot overwrite the old record, or a newer change during recovery', () => {
  storage.clear();
  const key = folderKey(library.folder);
  const old = JSON.stringify({stars:['b'],lists:[{name:'Mix',ids:['a','a']}]});
  localStorage.setItem(key,old);
  const save = localStorage.setItem;
  let p;
  try {
    localStorage.setItem = (k,v) => {
      if (k===key+':lists') throw Error('full');
      save(k,v);
    };
    p = create();
    p.select(p.order.all,1);
    assert(p.playing && p.unsaved);
    assert.equal(storage.get(key),old);
    assert.equal(storage.get(key+':stars'),'["b"]');
    localStorage.setItem(key+':stars','["a"]');
  } finally { localStorage.setItem=save; }
  p.saveOrder();
  assert(!p.unsaved);
  const fresh = create();
  assert.deepEqual([...fresh.shelf.stars],['a']);
  assert.deepEqual(fresh.shelf.lists.map(item=>item.ids),[['a','a']]);
  const unknown = JSON.stringify({lists:[{name:'Unknown',other:'unknown'}]});
  storage.clear();
  localStorage.setItem(key,unknown);
  const uncertain = create();
  uncertain.select(uncertain.order.all,1);
  assert.equal(storage.get(key),unknown);
  assert(!storage.has(key+':lists'));
  assert(uncertain.playing && uncertain.unsaved);
});

test('a failed save preserves prior data and can be retried after freeing space', async () => {
  const shelf = new MusicShelf('sample',()=>{});
  await shelf.favorite('a',true);
  const save = localStorage.setItem;
  try {
    localStorage.setItem = () => { throw Error('full'); };
    assert.equal(await shelf.favorite('b',true),'storage');
    assert.deepEqual([...shelf.stars],['a']);
  } finally { localStorage.setItem = save; }
  assert.equal(await shelf.favorite('b',true),true);
  assert.equal(shelf.failed.size,0);
  assert.deepEqual([...shelf.stars],['a','b']);
  const get = localStorage.getItem;
  try {
    localStorage.getItem = () => { throw Error('unavailable'); };
    assert.equal(await shelf.favorite('c',true),'storage');
  } finally { localStorage.getItem = get; }
  assert.equal(await shelf.favorite('d',true),true);
  assert.deepEqual([...shelf.stars],['a','b','d']);
});

test('an interrupted tag request resumes at the same budget and ignores late replies', async () => {
  const data = libraryOf({ tracks:Array.from({ length:100 },(_,i)=>({...tracks[0],id:'i'+i})) });
  let finish;
  const tags = new MusicTags(data, () => {}, async (method,url,{ids}) => {
    if (!finish) return new Promise(resolve=>{ finish=resolve; });
    return {tracks:ids.map(id=>({id,album:'New'}))};
  });
  tags.want([],80);
  clearTimeout(tags.timer);
  const first = tags.read();
  tags.pause();
  tags.want(['i99']);
  assert(!tags.timer);
  tags.resume();
  finish({tracks:[{id:'i0',album:'Old'}]});
  await first;
  while (tags.timer) { clearTimeout(tags.timer); await tags.read(); }
  assert.equal(tags.count,81);
  assert.equal(data.songs.get('i0').album,'New');
  assert.equal(data.songs.get('i99').album,'New');
});

test('prefixed capture is never used and the first nonzero FFT ramp is not a beat', async () => {
  const p = create();
  let bass = 0, calls = 0;
  p.audio.mozCaptureStream = () => { calls++; };
  p.sfx.ctx = {
    sampleRate:48000, state:'running',
    createMediaStreamSource:()=>({ connect(){}, disconnect(){} }),
    createAnalyser() { return { context:this, frequencyBinCount:1024, disconnect(){},
      getByteFrequencyData(bins) { bins.fill(0); bins[3]=bass; } }; },
  };
  p.toggle();
  assert(musicFrame().playing && !musicFrame().active && calls===0);
  p.audio.captureStream = () => ({getTracks:()=>[]});
  assert.equal(musicFrame().beat,0);
  bass=40;
  await wait(40);
  assert.equal(musicFrame().beat,0);
  bass=210;
  await wait(40);
  assert.equal(musicFrame().beat,0);
  bass=20;
  await wait(115);
  musicFrame();
  bass=200;
  await wait(40);
  assert(musicFrame().beat>.6);
  p.toggle();
  assert.equal(musicFrame().beat,0);
});

test('a capture that stays silent is taken again; a resume that never settles is tried again', async () => {
  const { musicSignalState } = await import('../web/js/music-signal.js');
  const p = create();
  let captures = 0, loud = false;
  p.audio.captureStream = () => { captures++; return {getTracks:()=>[{stop(){}}]}; };
  const ctx = p.sfx.ctx = {
    sampleRate:48000, state:'running',
    createMediaStreamSource:()=>({ connect(){}, disconnect(){} }),
    createAnalyser() { return { context:this, frequencyBinCount:1024, disconnect(){},
      getByteFrequencyData(bins) { bins.fill(0); if (loud) bins[3]=200; } }; },
  };
  p.toggle();
  assert(!musicFrame().active && captures===1);
  // seeking: silence is expected, no new capture
  p.audio.seeking = true;
  await wait(1600);
  assert(!musicFrame().active && captures===1);
  p.audio.seeking = false;
  await wait(40);
  musicFrame();
  await wait(1600);
  musicFrame();
  const before = musicSignalState().recaptures;
  loud = true;
  await wait(40); // (a read within 33 ms gives the last sample)
  assert(musicFrame().active && captures===2 && before>=1, `captured again after silence (${captures}, ${before})`);
  // a resume() that never settles: tried again after its time, not once only
  let resumes = 0;
  ctx.state = 'suspended';
  ctx.resume = () => { resumes++; return new Promise(() => {}); };
  musicFrame();
  await wait(1100);
  musicFrame();
  assert.equal(resumes, 1, 'one resume while the first may still settle');
  await wait(2100);
  musicFrame();
  assert.equal(resumes, 2, 'a resume that never settled is tried again');
  assert.equal(musicSignalState().context, 'suspended');
  p.toggle();
});

test('a long silence stops new captures after a few tries; a sound, a seek or another song starts the count again', async () => {
  const { musicSignalState } = await import('../web/js/music-signal.js');
  const p = create();
  let captures = 0, loud = false;
  p.audio.captureStream = () => { captures++; return {getTracks:()=>[{stop(){}}]}; };
  p.sfx.ctx = {
    sampleRate:48000, state:'running',
    createMediaStreamSource:()=>({ connect(){}, disconnect(){} }),
    createAnalyser() { return { context:this, frequencyBinCount:1024, disconnect(){},
      getByteFrequencyData(bins) { bins.fill(0); if (loud) bins[3]=200; } }; },
  };
  // a clock the test moves: 20 s of silence without waiting 20 s
  const own = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = performance.now();
  Object.defineProperty(performance, 'now', { configurable:true, writable:true, value:() => now });
  const silentFor = (ms) => { for (let t = 0; t < ms; t += 100) { now += 100; musicFrame(); } };
  try {
    p.toggle();
    musicFrame();
    assert.equal(captures, 1);
    silentFor(20000);
    assert.equal(captures, 4, 'three captures again, then none');
    assert.equal(musicSignalState().silentTries, 3);
    loud = true;
    now += 100;
    assert(musicFrame().active, 'the kept capture still reads a sound');
    assert.equal(musicSignalState().silentTries, 0, 'a sound starts the count again');
    loud = false;
    silentFor(20000);
    assert.equal(captures, 7, 'after a sound');
    p.audio.emit('seeked');
    assert.equal(musicSignalState().silentTries, 0);
    silentFor(20000);
    assert.equal(captures, 10, 'after a seek');
    p.audio.src = p.audio.src + '#other';
    silentFor(20000);
    assert.equal(captures, 13, 'after another song');
    assert(musicFrame().playing && !musicFrame().active);
  } finally {
    if (own) Object.defineProperty(performance, 'now', own);
    else delete performance.now;
    p.toggle();
  }
});

test('a context that stays suspended through two resume tries is built again, at most twice per page', async () => {
  const { musicSignalState } = await import('../web/js/music-signal.js');
  const p = create();
  p.audio.captureStream = () => ({getTracks:()=>[]});
  const context = (state) => ({
    sampleRate:48000, state, resume:()=>new Promise(()=>{}),
    createMediaStreamSource:()=>({ connect(){}, disconnect(){} }),
    createAnalyser() { return { context:this, frequencyBinCount:1024, disconnect(){},
      getByteFrequencyData(bins) { bins.fill(0); bins[3]=200; } }; },
  });
  const next = ['suspended', 'running'];
  let built = 0;
  p.sfx.ctx = context('suspended');
  p.sfx.rebuild = () => { built++; p.sfx.ctx = context(next.shift() || 'suspended'); };
  const own = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = performance.now();
  Object.defineProperty(performance, 'now', { configurable:true, writable:true, value:() => now });
  const readFor = (ms) => { for (let t = 0; t < ms; t += 100) { now += 100; musicFrame(); } };
  try {
    p.toggle();
    readFor(6000);
    assert.equal(built, 0, 'two resume tries first');
    readFor(1000);
    assert.equal(built, 1, 'then a new context');
    readFor(7500);
    assert.equal(built, 2, 'the new one stayed suspended too');
    now += 100;
    assert(musicFrame().active, 'the second new context runs and is read');
    // a gap in the reads (a nap) starts a new count, and the page's two new contexts are used up
    p.sfx.ctx = context('suspended');
    now += 5000;
    readFor(20000);
    assert.equal(built, 2, 'no third new context');
    assert.equal(musicSignalState().rebuilds, 2);
  } finally {
    if (own) Object.defineProperty(performance, 'now', own);
    else delete performance.now;
    p.toggle();
  }
});

test('conditional GET preserves playback, position and an unfinished tag batch; POST waits', async () => {
  storage.clear();
  const revision='a'.repeat(32);
  let release, complete;
  const calls = [];
  const p = create(async (method,url,body) => {
    calls.push([method,url]);
    if (url.endsWith('metadata')) return new Promise(resolve=>{complete=resolve;});
    if (method==='GET') return new Promise(resolve=>{release=resolve;});
    if (body.folder==='deny') throw {status:400};
    return {...library,folder:body.folder,revision:'b'.repeat(32)};
  });
  p.install({...library,revision});
  p.toggle();
  p.seek(.3);
  const tags = p.tags;
  tags.want(['b']);
  clearTimeout(tags.timer);
  const pending = tags.read();
  const check = p.load();
  assert.equal(calls.at(-1)[1],'/api/music?ifRevision='+revision);
  release({unchanged:true,revision});
  await check;
  assert.equal(tags,p.tags);
  complete({tracks:[{id:'b',album:'Selected'}]});
  await pending;
  assert.equal(p.library.songs.get('b').album,'Selected');
  await p.load('POST',{folder:'deny'});
  assert.equal(p.error,'Denied');
  assert(p.playing && p.elapsed===36 && p.audio.count===1);
  const reload = p.load();
  const choose = p.load('POST',{folder:'/test/new'});
  release({unchanged:true,revision});
  await Promise.all([reload,choose]);
  assert.equal(p.library.folder,'/test/new');
  assert(!p.playing);
  assert.deepEqual(calls.at(-1),['POST','/api/music']);
});

test('unsupported tracks advance only during automatic playback with a fixed limit', async () => {
  storage.clear();
  const broken = player => {
    player.audio.error = {code:4};
    player.audio.emit('error');
    player.audio.error = null;
  };
  const p = create();
  p.toggle();
  p.audio.end();
  broken(p);
  await wait(215);
  assert.equal(p.order.id,'c');
  p.order.repeat='one';
  p.audio.end();
  broken(p);
  await wait(215);
  assert(!p.playing && p.order.id==='c');
  p.select(p.order.all,0);
  broken(p);
  await wait(215);
  assert(!p.playing && p.order.id==='a');
  p.order.repeat='off';
  p.select(['a','b','b','c'],0);
  p.audio.end();
  const attempts = p.audio.count;
  broken(p);
  await wait(215);
  assert.equal(p.order.id,'c');
  assert.equal(p.audio.count,attempts+1);
  p.select(['a','b','b'],0);
  p.audio.end();
  broken(p);
  await wait(215);
  assert(!p.playing && p.order.id==='b');
  p.install({folder:'/long',tracks:Array.from({length:12},(_,i)=>({...tracks[0],id:'x'+i}))});
  p.order.repeat='all';
  p.toggle();
  p.audio.end();
  for (let i=0;i<6;i++) {
    broken(p);
    await wait(205);
  }
  assert.equal(p.order.id,'x6');
  assert(!p.playing);
});
