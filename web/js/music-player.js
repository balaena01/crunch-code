import { api } from './api.js';
import { MusicOrder, folderKey } from './music-order.js';
import { libraryOf, MusicTags } from './music-library.js';
import { setMusicSignal } from './music-signal.js';
import { read, write, MusicShelf, musicTabs } from './music-storage.js';

const lastKey = 'crunch:music:last';
const volumeKey = 'crunch:music:volume';
const maxSkips = 5;

export class MusicPlayer {
  constructor(audio, sfx, notify, request = api) {
    this.audio = audio;
    this.sfx = sfx;
    this.notify = notify;
    this.request = request;
    this.library = libraryOf({ tracks: [] });
    this.order = new MusicOrder([]);
    this.shelf = new MusicShelf('', () => notify('shelf'));
    this.writeFailures = new Set();
    this.rejected = new Set();
    if (typeof window !== 'undefined') this.tabs = musicTabs(this);
    this.sequence = this.position = this.quickEnds = this.skips = 0;
    this.volume = Math.max(0, Math.min(100, Number(read(volumeKey, 65))));
    if (!Number.isFinite(this.volume)) this.volume = 65;
    this.syncVolume();
    sfx.recordPlayer = this;
    audio.preload = 'none';
    audio.addEventListener('playing', () => {
      if (!this.playing) return;
      this.started = true;
      this.error = '';
      this.paint();
    });
    audio.addEventListener('waiting', () => {
      this.started = false;
      this.signal();
    });
    audio.addEventListener('pause', () => {
      if (!audio.paused || !this.source) return;
      this.started = false;
      if (!audio.ended) this.savePosition();
      this.paint();
    });
    audio.addEventListener('error', () => {
      if (this.source && audio.error) this.mediaFailure([3, 4].includes(audio.error.code));
    });
    audio.addEventListener('ended', () => {
      if (!this.source || !audio.ended || audio.error || (this.tabs && !this.tabs.owner)) return;
      this.started = false;
      this.position = this.skips = 0;
      this.rejected.clear();
      // Corrupt files and millisecond loops must not cause a request storm.
      this.quickEnds = performance.now() - this.since < 500 ? this.quickEnds + 1 : 0;
      if (this.quickEnds > 4) return this.fail('TooShort');
      if (!this.step(1, true)) {
        this.savePosition();
        this.paint();
      }
    });
    for (const event of ['loadedmetadata', 'durationchange']) {
      audio.addEventListener(event, () => {
        if (!this.source || !this.duration) return;
        if (this.pendingSeek) {
          this.pendingSeek = false;
          audio.currentTime = this.position < this.duration - 0.1 ? this.position : 0;
        }
        notify('time');
      });
    }
    audio.addEventListener('timeupdate', () => {
      if (!this.source) return;
      if (performance.now() - this.savedAt > 5000) this.savePosition();
      notify('time');
    });
    audio.addEventListener('volumechange', () => this.signal());
    audio.addEventListener('seeked', () => this.signal(false, true));
  }

  get song() { return this.library.songs.get(this.order.id); }
  get playing() { return !!this.source && !this.audio.paused && !this.audio.ended && !this.audio.error; }
  get duration() { return this.source && Number.isFinite(this.audio.duration) ? this.audio.duration : 0; }
  get elapsed() {
    if (!this.source || this.pendingSeek || this.audio.error) return this.position;
    return this.audio.ended ? 0 : this.audio.currentTime;
  }
  get progress() { return this.duration ? Math.min(1, this.elapsed / this.duration) : 0; }
  get hasResume() { return !!read(lastKey, ''); }
  get unsaved() { return !!(this.writeFailures.size || this.shelf.failed.size); }

  signal(changed = false, seeked = false) {
    setMusicSignal(this.audio, this.sfx, !!this.started && this.playing, changed, seeked);
  }
  paint() {
    this.signal();
    this.notify('player');
  }
  syncVolume(value) {
    if (value !== undefined) {
      this.volume = value;
      this.write(volumeKey, value);
    }
    const level = this.sfx.volume * this.volume / 100;
    try { this.audio.volume = level; } catch { /* Some phones use system volume. */ }
    this.systemVolume = Math.abs(this.audio.volume - level) > .001;
    this.audio.muted = !!this.sfx.muted || !this.sfx.volume || (!this.systemVolume && !level);
    this.paint();
  }

  write(key, value) {
    if (write(key, value)) this.writeFailures.delete(key);
    else this.writeFailures.add(key);
  }
  saveOrder() {
    // Keep the original record intact if either shelf could not be copied.
    if (this.key && (this.shelf.split || this.shelf.reload())) this.write(this.key, this.order.snapshot());
  }
  resume() {
    const { id, index, anchor, override } = this.order;
    return { id, index, anchor, queued: !!override, position: this.elapsed };
  }
  savePosition() {
    this.savedAt = performance.now();
    if (!this.selected || !this.key || !this.song) return;
    const resume = this.resume();
    this.position = resume.position;
    if (this.tabs && !this.tabs.owner) return;
    this.write(this.key + ':at', resume);
    if (read(lastKey, '') !== this.key) this.write(lastKey, this.key);
  }

  yieldPlayback() {
    ++this.sequence;
    this.automatic = this.started = false;
    this.audio.pause();
    this.paint();
  }

  release() {
    ++this.sequence;
    this.started = this.pendingSeek = false;
    this.source = '';
    this.signal();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.blob) URL.revokeObjectURL(this.blob);
    this.blob = '';
  }

  install(data) {
    const library = libraryOf(data);
    const same = !data.local && !!library.folder && library.folder === this.library.folder;
    const keep = same && !!this.song && library.songs.has(this.order.id);
    const previous = this.key;
    this.savePosition();
    const key = !data.local && !data.offline && library.folder ? folderKey(library.folder) : '';
    const saved = same && previous ? this.order.snapshot() : key && read(key, {});
    const resume = keep && this.selected ? this.resume() : key && read(key + ':at', {});
    if (!keep && this.source) this.release();
    this.tags?.stop();
    this.key = key;
    if (key !== previous || !key) {
      this.writeFailures.clear();
      this.shelf = new MusicShelf(key, () => this.notify('shelf'));
    } else this.shelf.reload();
    this.library = library;
    this.tags = new MusicTags(library, batch => this.notify('tags', batch), this.request);
    if (keep && library.ids.length === this.order.all.length && library.ids.every((id, i) => this.order.all[i] === id)) {
      library.ids = this.order.all;
    } else this.order = new MusicOrder(library.ids, saved || {}, resume || {});
    this.selected = !!resume && library.songs.has(resume.id);
    this.position = this.selected && Number.isFinite(resume.position) ? Math.max(0, resume.position) : 0;
    if (!library.folder && !data.local) this.write(lastKey, null);
    this.loaded = true;
    this.error = '';
    this.failed = false;
    this.notify('library');
  }

  async load(method = 'GET', body) {
    if (this.loading) {
      if (method === 'GET') return this.loading;
      await this.loading;
      return this.load(method, body);
    }
    if (this.library.local) return;
    this.loading = this.fetchLibrary(method, body);
    try { await this.loading; }
    finally { this.loading = null; }
  }

  async fetchLibrary(method, body) {
    this.busy = true;
    const revision = method === 'GET' && this.loaded && this.key && /^[a-f0-9]{32}$/.test(this.library.revision)
      ? this.library.revision : '';
    this.checking = method === 'GET' && this.loaded;
    if (this.failed || !this.checking) this.error = '';
    this.notify('busy');
    let installed = false;
    try {
      const url = '/api/music' + (revision ? '?ifRevision=' + revision : '');
      const data = await this.request(method, url, body, { timeout: 60000 });
      if (revision && data?.unchanged && data.revision === revision) {
        this.failed = false;
        return;
      }
      // A foreground check against an unchanged registration must not
      // discard read tags, the search, or an in-progress playlist edit.
      if (!revision && !data.revision && method === 'GET' && this.loaded && !this.failed && !data.offline && !this.library.offline &&
          !!data.partial === !!this.library.partial && data.folder === this.library.folder &&
          data.tracks?.length === this.library.ids.length &&
          data.tracks.every((song, i) => song.id === this.library.ids[i]) &&
          JSON.stringify(data.playlists) === JSON.stringify(this.library.playlistsSource)) return;
      this.install(data);
      installed = true;
    } catch (error) {
      if (!this.loaded && method === 'GET' && [404, 405].includes(error.status)) {
        this.install({ tracks: [], local: true });
        installed = true;
      } else {
        this.failed = true;
        this.error = error.status === 400 ? 'Denied' : 'LoadError';
      }
    } finally {
      this.busy = this.checking = false;
      this.checked = performance.now();
      this.notify(installed ? 'ready' : 'checked');
    }
  }

  fail(reason) {
    ++this.sequence;
    this.started = this.automatic = false;
    this.error = reason;
    this.audio.pause();
    this.paint();
  }

  mediaFailure(unsupported) {
    if (this.failedSource) return;
    this.failedSource = true;
    const skip = unsupported && this.automatic && this.order.repeat !== 'one' && this.skips < maxSkips;
    this.fail('Failed');
    if (!skip) return;
    this.rejected.add(this.source);
    this.skips++;
    const seq = this.sequence;
    // Let the native error and rejected play promise finish together. Any
    // user action or another tab taking over invalidates this attempt.
    setTimeout(() => {
      if (seq !== this.sequence || this.order.repeat === 'one') return;
      if (this.step(1, true)) this.notify('skipped');
    }, 180);
  }

  cue(name) {
    try { this.sfx.tavern?.(name); } catch { /* Effects are optional. */ }
  }

  play(restart = false, automatic = false) {
    if (!this.song) return;
    this.failedSource = false;
    this.automatic = automatic;
    if (!automatic) {
      this.tabs?.claim();
      this.skips = 0;
      this.rejected.clear();
    }
    this.error = '';
    this.selected = true;
    const { audio, song } = this;
    const changed = this.source !== song.id;
    if (restart) this.position = 0;
    this.started = false;
    this.since = performance.now();
    const seq = ++this.sequence;
    try {
      if (changed || audio.error) {
        if (this.blob) URL.revokeObjectURL(this.blob);
        this.blob = song.file ? URL.createObjectURL(song.file) : '';
        this.source = song.id;
        this.pendingSeek = this.position > 0;
        audio.src = this.blob || '/api/music/track/' + song.id;
      } else if (restart || audio.ended) {
        this.pendingSeek = false;
        audio.currentTime = 0;
      }
      this.signal(changed || restart);
      this.cue('needle');
      audio.play().catch(error => {
        if (seq !== this.sequence) return;
        if (error.name === 'NotAllowedError') this.fail('Blocked');
        else this.mediaFailure(error.name === 'NotSupportedError');
      });
      this.savePosition();
      this.paint();
    } catch { this.fail('Failed'); }
  }

  toggle() {
    if (!this.playing) {
      this.quickEnds = 0;
      this.play();
    } else {
      ++this.sequence;
      this.automatic = false;
      this.cue('lift');
      this.audio.pause();
      this.started = false;
      this.savePosition();
      this.paint();
    }
  }
  seek(fraction) {
    if (!this.duration) return;
    this.audio.currentTime = this.duration * fraction;
    this.savePosition();
    this.notify('time');
  }
  select(ids, index) {
    if (!ids[index]) return;
    this.order.start(ids === this.order.all ? ids : ids.slice(), index);
    this.quickEnds = 0;
    this.saveOrder();
    this.play(true);
  }
  step(direction, ended = false) {
    if (ended && this.tabs && !this.tabs.owner) return false;
    const before = this.order.queue.length;
    const previousId = this.order.id;
    const previous = this.order.permutation;
    // An M3U or queue can repeat an unsupported file. Count those entries
    // against the same limit without requesting the same file again.
    let moved = this.order.step(direction, ended);
    while (moved && ended && this.rejected.has(this.order.id)) {
      if (this.skips >= maxSkips) { moved = false; break; }
      this.skips++;
      moved = this.order.step(direction, true);
    }
    if (before !== this.order.queue.length || previous !== this.order.permutation) this.saveOrder();
    if (!moved) {
      if (previousId !== this.order.id) {
        this.release();
        this.position = 0;
        this.savePosition();
      }
      if (this.rejected.size) {
        this.notify('step', { ended, previousId });
        this.paint();
      }
      return false;
    }
    if (!ended) this.quickEnds = 0;
    this.play(true, ended);
    this.notify('step', { ended, previousId });
    return true;
  }
}
