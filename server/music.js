// One explicitly chosen folder per server. Only a file ID from the current
// scan is playable. Paths from the player are never used for a stream.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { OFF_LIMITS, keyShapeOf } from './tools.js';
import { MAX_PLAYLISTS, readPlaylists } from './music-playlists.js';
import { readMetadata } from './music-metadata.js';

const types = new Map(Object.entries({
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
  '.aif': 'audio/aiff', '.aiff': 'audio/aiff', '.weba': 'audio/webm',
}));
const skip = new Set(['node_modules', '$recycle.bin', 'system volume information']);
const order = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
const MAX_SONGS = 20000, MAX_ENTRIES = 100000, MAX_DEPTH = 8;
const MAX_BATCH = 40, MAX_CACHED = 1024, CACHE_MS = 5 * 60 * 1000;
const libraries = new WeakMap();
const privateHeaders = {
  'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin',
};

function under(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function allowed(file) {
  return !OFF_LIMITS.some(root => under(root, file)) && !keyShapeOf(file);
}

function localFolder(folder) {
  return typeof folder === 'string' && path.isAbsolute(folder) && !folder.includes('\0') &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(folder));
}

// Compare the same way for a saved scan, a refresh and subsequent ID lookups.
// Do not resolve links here: a redirect must invalidate the saved location.
function sameFolder(a,b) {
  return localFolder(a) && localFolder(b) && path.relative(a,b) === '';
}

async function rootOf(folder) {
  if (!localFolder(folder)) return null;
  const abs = path.resolve(folder);
  if (!allowed(abs) || !(await fs.lstat(abs)).isDirectory()) return null;
  const root = await fs.realpath(abs);
  return localFolder(root) && allowed(root) ? root : null;
}

async function scan(folder, saved = false) {
  const root = await rootOf(folder);
  if (!root || (saved && !sameFolder(folder,root))) throw new Error('folder');
  const tracks = [], lists = [];
  const files = new Map();
  const queue = [{dir:root, depth:0}];
  let entries = 0, partial = false;
  // Walk asynchronously and bound the total work, including non-music files.
  for (let i=0; i<queue.length; i++) {
    const {dir,depth} = queue[i];
    try {
      if (!allowed(dir) || path.relative(dir, await fs.realpath(dir))) continue;
      for await (const item of await fs.opendir(dir)) {
        if (++entries > MAX_ENTRIES) {
          partial = true;
          break;
        }
        const name = item.name;
        if (name.startsWith('.') || skip.has(name.toLowerCase()) || item.isSymbolicLink()) continue;
        const full = path.join(dir, name);
        if (item.isDirectory()) {
          if (depth >= MAX_DEPTH) partial = true;
          else if (allowed(full)) queue.push({dir:full,depth:depth+1});
          continue;
        }
        if (!item.isFile()) continue;
        const ext = path.extname(name).toLowerCase();
        const playlist = ext === '.m3u' || ext === '.m3u8';
        if ((!types.has(ext) && !playlist) || !allowed(full)) continue;
        // Still discover playlists after the song limit, within the same
        // entry and depth limits. Do not open any audio while walking.
        if (playlist ? lists.length >= MAX_PLAYLISTS : tracks.length >= MAX_SONGS) {
          partial = true;
          continue;
        }
        const stat = await fs.lstat(full).catch(()=>null);
        if (!stat) {
          partial = true;
          continue;
        }
        if (!stat.isFile() || stat.nlink !== 1) continue;
        const id = createHash('sha256').update(full).digest('hex').slice(0,32);
        const title = name.slice(0,-ext.length);
        if (playlist) {
          lists.push({full,id,title});
          continue;
        }
        files.set(id, {full, ext, type:types.get(ext)});
        tracks.push({id, title, dir:path.relative(root,dir).split(path.sep).join('/'), ext:ext.slice(1)});
      }
    } catch (err) {
      if (!i) throw err;
      partial = true;
    }
    if (entries > MAX_ENTRIES) break;
  }
  tracks.sort((a,b) => order.compare(a.dir,b.dir) || order.compare(a.title,b.title) || order.compare(a.ext,b.ext));
  lists.sort((a,b) => order.compare(a.title,b.title) || order.compare(a.full,b.full));
  const result = await readPlaylists(root, lists, files, readFile);
  const info = {folder:root, tracks, playlists:result.playlists, partial:partial || result.partial,
    revision:randomBytes(16).toString('hex')};
  return {root, files, cache:new Map(), info};
}

// Single byte ranges, including suffixes and the initial bytes=0-1 probe.
export function musicRange(header, size) {
  if (header === undefined) return {start:0,end:size-1};
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(size-1, Number(m[2])) : size-1;
  if (start > end || start >= size) return null;
  return {start,end};
}

// Use the same checks for playback, tags, pictures and playlists. Never follow
// links added after the scan, even on a cache hit or a seek.
async function checkedStat(root, full) {
  if (!under(root,full) || !allowed(full)) throw new Error('missing');
  const real = await fs.realpath(full);
  if (path.relative(full,real) || !under(root,real) || !allowed(real)) throw new Error('moved');
  const stat = await fs.lstat(full,{bigint:true});
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('missing');
  return stat;
}

function version(stat) {
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
}

async function openFile(root, full) {
  const before = await checkedStat(root,full);
  const handle = await fs.open(full,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({bigint:true});
    if (!stat.isFile() || version(stat) !== version(before) ||
        version(stat) !== version(await checkedStat(root,full))) throw new Error('changed');
    return {handle, size:Number(stat.size), stamp:version(stat)};
  } catch (err) {
    await handle.close();
    throw err;
  }
}

async function readFile(root, full, read) {
  const {handle, size, stamp} = await openFile(root,full);
  try {
    const result = await read(handle,size,stamp);
    if (stamp !== version(await checkedStat(root,full))) throw new Error('changed');
    return result;
  } finally {
    await handle.close();
  }
}

function missing(res) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(404,{'Cache-Control':'no-store'});
  res.end();
}

function publish(state, library) {
  state.library = library;
  // Disconnect also revokes streams that are still sending a large file.
  for (const [source,id] of state.streams) {
    if (!library?.files.has(id)) source.destroy();
  }
}

// Only an explicit folder change can update the settings. Readers share the
// scan and never see the proposed library if saving it fails.
function startScan(state, settings, folder, switching = false) {
  const ready = scan(folder,!switching).then(library => {
    if (!sameFolder(library.root,settings.musicFolder)) {
      if (!switching) throw new Error('changed');
      settings.setMusicFolder(library.root);
    }
    publish(state,library);
    return library;
  }).finally(()=>{state.loading=null;});
  state.loading = {ready,switching};
  return ready;
}

async function stream(req, res, state, id) {
  const library = state.library;
  const entry = library?.files.get(id);
  if (!entry) return missing(res);
  let handle, source;
  try {
    const file = await openFile(library.root,entry.full);
    handle = file.handle;
    if (!state.library?.files.has(id)) return missing(res);
    const range = musicRange(req.headers.range,file.size);
    const headers = {...privateHeaders, 'Accept-Ranges':'bytes', 'Content-Type':entry.type};
    if (!range || !file.size) {
      res.writeHead(416,{...headers,'Content-Range':'bytes */'+file.size});
      return res.end();
    }
    const {start,end} = range;
    headers['Content-Length'] = end-start+1;
    if (req.headers.range) headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+file.size;
    res.writeHead(req.headers.range ? 206 : 200,headers);
    if (req.method === 'HEAD') return res.end();
    source = handle.createReadStream({start,end});
    state.streams.set(source,id);
    await pipeline(source,res);
  } catch {
    missing(res);
  } finally {
    state.streams.delete(source);
    await handle?.close().catch(()=>{});
  }
}

// Bound concurrent parsers across batches and cover requests. A queued
// request may outlive the library that supplied its IDs.
async function inspect(state, library, id, wantCover, res) {
  const entry = library?.files.get(id);
  if (!entry || state.library !== library || res.destroyed) return;
  if (state.waiting.length >= 256) return;
  if (state.active >= 4) await new Promise(resolve => state.waiting.push(resolve));
  else state.active++;
  try {
    if (state.library !== library || res.destroyed) return;
    const {cache,root} = library;
    const result = await readFile(root,entry.full,async (handle,size,stamp) => {
      const cached = cache.get(id);
      if (!wantCover && cached?.stamp === stamp && cached.expires > Date.now()) return cached;
      const {info,image} = await readMetadata(handle,size,entry.ext,wantCover);
      return {stamp, info:{id,...info}, image, expires:Date.now()+CACHE_MS};
    });
    if (state.library !== library) return;
    // Keep only the small display fields, never image bytes or file handles.
    cache.delete(id);
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
    cache.set(id,{stamp:result.stamp,info:result.info,expires:result.expires});
    return wantCover ? result.image : result.info;
  } catch {
    library.cache.delete(id);
  } finally {
    if (state.waiting.length) state.waiting.shift()();
    else state.active--;
  }
}

export async function musicRoute(req,res,p,method,{settings,readJson,sendJson}) {
  let state = libraries.get(settings);
  if (!state) {
    state = {library:null,loading:null,active:0,waiting:[],streams:new Map()};
    libraries.set(settings,state);
  }
  if (state.library && !sameFolder(state.library.root,settings.musicFolder)) publish(state,null);
  const song = /^\/api\/music\/track\/([0-9a-f]{32})$/.exec(p);
  if (song && (method === 'GET' || method === 'HEAD')) return stream(req,res,state,song[1]);
  const cover = /^\/api\/music\/cover\/([0-9a-f]{32})$/.exec(p);
  if (cover && (method === 'GET' || method === 'HEAD')) {
    const library = state.library;
    const image = await inspect(state,library,cover[1],true,res);
    if (!image || library !== state.library || res.destroyed) return missing(res);
    res.writeHead(200,{...privateHeaders,'Content-Type':image.type,'Content-Length':image.data.length,
      'Content-Security-Policy':"default-src 'none'; sandbox"});
    return res.end(method === 'HEAD' ? undefined : image.data);
  }
  if (p === '/api/music/metadata') {
    if (method !== 'POST') return sendJson(res,405,{error:'music-method'});
    let ids;
    try { ids = (await readJson(req,16384))?.ids; } catch {}
    if (!Array.isArray(ids) || ids.length > MAX_BATCH ||
        ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id))) {
      return sendJson(res,400,{error:'music-ids'});
    }
    const library = state.library;
    const tracks = [];
    for (const id of ids) {
      if (res.destroyed || state.library !== library) break;
      const track = await inspect(state,library,id,false,res);
      if (track) tracks.push(track);
    }
    if (!res.destroyed) return sendJson(res,200,{tracks:library === state.library ? tracks : []});
    return;
  }
  if (p !== '/api/music') return sendJson(res,404,{error:'music-missing'});
  const empty = {folder:'',tracks:[],playlists:[],partial:false};
  if (method === 'GET') {
    if (!settings.musicFolder) return sendJson(res,200,empty);
    if (state.library) {
      // A removable folder can go offline between polls. Check only the root,
      // and never evict a new library that was published during this check.
      const current = state.library;
      const root = await rootOf(current.root).catch(()=>null);
      if (current === state.library && !sameFolder(root,current.root)) publish(state,null);
    } else {
      // A failed switch says nothing about the saved folder. If needed, run
      // its normal first scan once, shared by all the waiting readers.
      if (state.loading?.switching) await state.loading.ready.catch(()=>{});
      if (!state.library && settings.musicFolder) {
        const ready = state.loading?.ready ?? startScan(state,settings,settings.musicFolder);
        await ready.catch(()=>{});
      }
    }
    if (!settings.musicFolder) return sendJson(res,200,empty);
    if (!state.library) return sendJson(res,200,{...empty,folder:settings.musicFolder,offline:true});
    const {info} = state.library;
    const revisions = new URL(req.url || p,'http://localhost').searchParams.getAll('ifRevision');
    if (revisions.length === 1 && revisions[0] === info.revision) {
      return sendJson(res,200,{unchanged:true,revision:info.revision});
    }
    return sendJson(res,200,info);
  }
  if (method !== 'POST' && method !== 'DELETE') return sendJson(res,405,{error:'music-method'});
  let body;
  try { body = method === 'POST' ? await readJson(req,16384) : {}; }
  catch { return sendJson(res,400,{error:'music-folder'}); }
  if (state.loading) return sendJson(res,409,{error:'music-busy'});
  if (method === 'DELETE') {
    try { settings.setMusicFolder(''); }
    catch { return sendJson(res,400,{error:'music-folder'}); }
    publish(state,null);
    return sendJson(res,200,empty);
  }
  const folder = body?.refresh === true ? settings.musicFolder : body?.folder;
  try {
    const library = await startScan(state,settings,folder,!sameFolder(folder,settings.musicFolder));
    return sendJson(res,200,library.info);
  } catch {
    return sendJson(res,400,{error:'music-folder'});
  }
}
