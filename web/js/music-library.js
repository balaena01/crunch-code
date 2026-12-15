import { api } from './api.js';

export const leaf = path => path.split(/[\\/]/).filter(Boolean).pop() || '';
const fold = text => text.normalize('NFKC').toLowerCase();
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Old servers have no music API. These File objects only live for this page.
export function localLibrary(files) {
  const tracks = [];
  let folder = '';
  for (const file of files) {
    const match = /^(.+)\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|aiff?|weba)$/i.exec(file.name);
    const parts = (file.webkitRelativePath || file.name).split('/').slice(0, -1);
    if (!folder) folder = parts[0] || '';
    if (!match || parts.some(s => s.startsWith('.')) || file.name.startsWith('.')) continue;
    tracks.push({ id: 'file-' + tracks.length, title: match[1], ext: match[2], dir: parts.slice(1).join('/'), file });
    if (tracks.length === 20000) break;
  }
  tracks.sort((a, b) => order.compare(a.dir, b.dir) || order.compare(a.title, b.title));
  return { folder, tracks, partial: tracks.length === 20000, local: true };
}

export function libraryOf(data) {
  if (!Array.isArray(data?.tracks)) throw new Error('Missing music library');
  const songs = new Map();
  for (const song of data.tracks) {
    if (typeof song.id !== 'string' || !/^[\w-]+$/.test(song.id)) continue;
    songs.set(song.id, { ...song, filename: song.title + '.' + song.ext, index: songs.size });
  }
  const playlists = [];
  for (const list of data.playlists || []) {
    if (Array.isArray(list.trackIds)) playlists.push({
      name: list.title, ids: list.trackIds.filter(id => songs.has(id)), skipped: list.skipped || 0, m3u: true,
    });
  }
  return { ...data, folder: data.folder || '', songs, playlists, playlistsSource: data.playlists, ids: [...songs.keys()] };
}

export function searchTracks(library, ids, query) {
  const terms = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (!terms.length) return ids;
  const folder = fold(leaf(library.folder));
  return ids.filter(id => {
    const song = library.songs.get(id);
    song.search ??= fold([song.title, song.artist, song.album, song.filename, song.dir, folder].join('\n'));
    return terms.every(word => song.search.includes(word));
  });
}

export function albumsOf(library, ids) {
  const albums = new Map();
  for (const id of ids) {
    const song = library.songs.get(id);
    const key = song.album ? 'a:' + song.album : 'd:' + song.dir;
    if (!albums.has(key)) albums.set(key, {
      key, name: song.album || leaf(song.dir) || leaf(library.folder), ids: [], cover: null,
    });
    const album = albums.get(key);
    album.ids.push(id);
    if (song.cover && !album.cover) album.cover = song;
  }
  for (const album of albums.values()) {
    album.ids.sort((a, b) => (library.songs.get(a).track || Infinity) - (library.songs.get(b).track || Infinity));
  }
  return [...albums.values()];
}

// One request in flight. Explicit batches are bounded too, and yield to
// visible rows and the playing track between requests.
export class MusicTags {
  constructor(library, notify, request = api) {
    this.library = library;
    this.notify = notify;
    this.request = request;
    this.disabled = !!library.local;
    this.paused = !!globalThis.document?.hidden;
    this.count = 0;
    this.offset = 0;
    this.more = 0;
    this.priority = new Set();
  }

  interrupt() {
    this.controller?.abort();
    this.controller = null;
    this.batch = null;
    clearTimeout(this.timer);
    this.timer = 0;
  }

  stop() {
    this.interrupt();
    this.priority.clear();
    this.more = 0;
  }

  // An interrupted batch already counted against the manual request.
  // Put its IDs back without spending that allowance a second time.
  pause() {
    this.paused = true;
    if (this.batch) for (const id of this.batch) this.priority.add(id);
    this.interrupt();
  }

  resume() {
    this.paused = false;
    this.want([]);
  }

  want(ids, extra = 0) {
    if (this.disabled) return;
    if (extra) {
      this.failed = false;
      this.more = extra;
    }
    if (this.failed) return;
    for (const id of ids) if (id && !this.library.songs.get(id)?.read) this.priority.add(id);
    if (!this.paused && !this.controller && !this.timer && (this.priority.size || this.more)) {
      this.timer = setTimeout(() => this.read(), 35);
    }
  }

  async read() {
    this.timer = 0;
    const { ids, songs } = this.library;
    const batch = new Set();
    for (const id of this.priority) {
      this.priority.delete(id);
      if (!songs.get(id).read) batch.add(id);
      if (batch.size === 40) break;
    }
    let cursor = this.offset;
    while (this.more > 0 && cursor < ids.length && batch.size < 40) {
      const id = ids[cursor++];
      if (songs.get(id).read || batch.has(id)) continue;
      batch.add(id);
      this.more--;
    }
    if (cursor === ids.length) this.more = 0;
    if (!batch.size) return;
    this.batch = batch;
    const controller = this.controller = new AbortController();
    try {
      const data = await this.request('POST', '/api/music/metadata', { ids: [...batch] },
        { signal: controller.signal, timeout: 25000 });
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.tracks)) throw new Error('Missing music tags');
      for (const item of data.tracks) {
        if (!batch.has(item.id)) continue;
        const song = songs.get(item.id);
        for (const key of ['title', 'artist', 'album', 'track', 'duration', 'cover']) {
          if (item[key]) song[key] = item[key];
        }
        delete song.search;
      }
      for (const id of batch) songs.get(id).read = true;
      this.offset = cursor;
      this.count += batch.size;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.disabled = [404, 405, 501].includes(error.status);
      this.failed = !this.disabled;
      this.more = 0;
    } finally {
      if (this.controller === controller) {
        this.batch = null;
        this.controller = null;
        this.notify(batch);
        this.want([]);
      }
    }
  }
}
