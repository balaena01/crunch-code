// One explicitly chosen folder per server. Only a file ID from the current
// scan is playable. Paths from the player are never used for a stream.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { OFF_LIMITS, keyShapeOf } from './tools.js';

const types = new Map(Object.entries({
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
  '.aif': 'audio/aiff', '.aiff': 'audio/aiff', '.weba': 'audio/webm',
}));
const skip = new Set(['node_modules', '$recycle.bin', 'system volume information']);
const order = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
const MAX_SONGS = 20000, MAX_ENTRIES = 100000, MAX_DEPTH = 8;
const libraries = new WeakMap();

function under(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function allowed(file) {
  return !OFF_LIMITS.some(root => under(root, file)) && !keyShapeOf(file);
}

async function rootOf(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0')) return null;
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(folder)) return null;
  const abs = path.resolve(folder);
  if (!allowed(abs) || !(await fs.lstat(abs)).isDirectory()) return null;
  const root = await fs.realpath(abs);
  return allowed(root) ? root : null;
}

async function scan(folder) {
  const root = await rootOf(folder);
  if (!root) throw new Error('folder');
  const tracks = [];
  const files = new Map();
  const queue = [{dir:root, depth:0}];
  let entries = 0, partial = false;
  // Walk asynchronously and bound the total work, including non-music files.
  for (let i=0; i<queue.length; i++) {
    const {dir,depth} = queue[i];
    try {
      if (!allowed(dir) || path.relative(dir, await fs.realpath(dir))) continue;
      for await (const item of await fs.opendir(dir)) {
        if (++entries > MAX_ENTRIES || tracks.length === MAX_SONGS) {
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
        if (!types.has(ext) || !allowed(full)) continue;
        const id = createHash('sha256').update(full).digest('hex').slice(0,32);
        files.set(id, {full, type:types.get(ext)});
        tracks.push({id, title:name.slice(0,-ext.length), dir:path.relative(root,dir).split(path.sep).join('/'), ext:ext.slice(1)});
      }
    } catch (err) {
      if (!i) throw err;
      partial = true;
    }
    if (entries > MAX_ENTRIES || tracks.length === MAX_SONGS) {
      partial = true;
      break;
    }
  }
  tracks.sort((a,b) => order.compare(a.dir,b.dir) || order.compare(a.title,b.title) || order.compare(a.ext,b.ext));
  return {root, files, info:{folder:root, tracks, partial}};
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

async function stream(req, res, library, id) {
  const entry = library?.files.get(id);
  let handle;
  try {
    if (!entry || !allowed(entry.full)) throw new Error('missing');
    // Recheck every request, including seeks. A folder, junction or file
    // may have been replaced after the directory listing was produced.
    const real = await fs.realpath(entry.full);
    if (path.relative(entry.full,real) || !under(library.root,real) || !allowed(real)) throw new Error('moved');
    const before = await fs.lstat(real);
    if (!before.isFile()) throw new Error('missing');
    handle = await fs.open(real,'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino ||
        path.relative(real,await fs.realpath(real))) throw new Error('changed');
    const range = musicRange(req.headers.range,stat.size);
    const headers = {
      'Accept-Ranges':'bytes', 'Content-Type':entry.type, 'Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin',
    };
    if (!range || !stat.size) {
      res.writeHead(416,{...headers,'Content-Range':'bytes */'+stat.size});
      return res.end();
    }
    const {start,end} = range;
    headers['Content-Length'] = end-start+1;
    if (req.headers.range) headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+stat.size;
    res.writeHead(req.headers.range ? 206 : 200,headers);
    if (req.method === 'HEAD') return res.end();
    await pipeline(handle.createReadStream({start,end}),res);
  } catch {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.writeHead(404,{'Cache-Control':'no-store'});
    res.end();
  } finally {
    await handle?.close().catch(()=>{});
  }
}

export async function musicRoute(req,res,p,method,{settings,readJson,sendJson}) {
  let state = libraries.get(settings);
  if (!state) {
    state = {library:null,loading:null};
    libraries.set(settings,state);
  }
  const song = /^\/api\/music\/track\/([0-9a-f]{32})$/.exec(p);
  if (song && (method === 'GET' || method === 'HEAD')) return stream(req,res,state.library,song[1]);
  if (p !== '/api/music') return sendJson(res,404,{error:'music-missing'});
  const empty = {folder:'',tracks:[],partial:false};
  if (method === 'GET') {
    if (!settings.musicFolder) return sendJson(res,200,empty);
    if (!state.library) {
      // Only scan a saved library when someone opens the player.
      if (!state.loading) state.loading = scan(settings.musicFolder).then(library => {
        state.library = library;
      }).finally(()=>{state.loading=null;});
      try { await state.loading; }
      catch { return sendJson(res,200,{...empty,folder:settings.musicFolder,offline:true}); }
    }
    return sendJson(res,200,state.library.info);
  }
  if (method !== 'POST' && method !== 'DELETE') return sendJson(res,405,{error:'music-method'});
  const body = method === 'POST' ? await readJson(req,16384) : {};
  if (state.loading) return sendJson(res,409,{error:'music-busy'});
  if (method === 'DELETE') {
    settings.setMusicFolder('');
    state.library = null;
    return sendJson(res,200,empty);
  }
  const folder = body?.refresh === true ? settings.musicFolder : body?.folder;
  try {
    state.loading = scan(folder);
    const library = await state.loading;
    if (library.root !== settings.musicFolder) settings.setMusicFolder(library.root);
    state.library = library;
    return sendJson(res,200,library.info);
  } catch {
    return sendJson(res,400,{error:'music-folder'});
  } finally {
    state.loading = null;
  }
}
