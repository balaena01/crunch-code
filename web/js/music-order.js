// Keep occurrences, not just IDs. A playlist may intentionally repeat a track.
function shuffled(length, first) {
  const order = Array.from({ length }, (_, i) => i);
  [order[0], order[first]] = [order[first], order[0]];
  for (let i = length - 1; i > 1; i--) {
    const j = 1 + Math.floor(Math.random() * i);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function moveItem(items, index, by) {
  if (index < 0 || index >= items.length) return;
  if (!by) items.splice(index, 1);
  else if (index + by >= 0 && index + by < items.length) {
    items.splice(index + by, 0, ...items.splice(index, 1));
  }
}

export class MusicOrder {
  constructor(all, saved = {}, resume = {}) {
    const valid = new Set(all);
    const ids = items => Array.isArray(items) ? items.filter(id => valid.has(id)) : [];
    this.queue = ids(saved.queue);
    this.repeat = ['all', 'one'].includes(saved.repeat) ? saved.repeat : 'off';
    this.shuffle = saved.shuffle === true;
    const scope = ids(saved.scope);
    const current = valid.has(resume.id) ? resume.id : '';
    this.all = all;
    const tracks = scope.length ? scope : all;
    const index = tracks[resume.index] === (resume.anchor || current) ? resume.index :
      Math.max(0, tracks.indexOf(resume.anchor || current));
    this.start(tracks, index);
    const permutation = saved.permutation;
    if (this.shuffle && Array.isArray(permutation) && permutation.length === tracks.length &&
        permutation.every(i => Number.isInteger(i) && i >= 0 && i < tracks.length) &&
        new Set(permutation).size === tracks.length) {
      this.permutation = permutation;
      this.cursor = permutation.indexOf(index);
    }
    if (current && (resume.queued || current !== this.id)) this.override = current;
  }

  get index() { return this.permutation ? this.permutation[this.cursor] : this.cursor; }
  get anchor() { return this.scope[this.index]; }
  get id() { return this.override || this.anchor; }

  start(scope, index) {
    this.scope = scope;
    this.cursor = index;
    this.override = '';
    this.permutation = null;
    this.history = [];
    if (this.shuffle && scope.length) this.setShuffle(true);
  }

  setShuffle(on) {
    const index = this.index;
    this.permutation = on && this.scope.length ? shuffled(this.scope.length, index) : null;
    this.shuffle = on;
    this.cursor = on ? 0 : index;
  }

  // Queued tracks interrupt the current run. Continue at the next occurrence
  // in that run once the queue drains.
  take(index) {
    const [id] = this.queue.splice(index, 1);
    if (!id) return false;
    this.history.push(this.override);
    this.override = id;
    return true;
  }

  step(direction, ended = false) {
    const n = this.scope.length;
    if (!n) return false;
    if (direction > 0 && this.queue.length) return this.take(0);
    if (ended && this.repeat === 'one') return true;
    if (direction < 0 && this.history.length) {
      this.queue.unshift(this.override);
      this.override = this.history.pop();
      return true;
    }
    if (ended && this.cursor === n - 1 && this.repeat !== 'all') return false;
    this.history = [];
    this.override = '';
    if (this.shuffle && direction > 0 && this.cursor === n - 1 && n > 1) {
      const first = (this.index + 1 + Math.floor(Math.random() * (n - 1))) % n;
      this.permutation = shuffled(n, first);
      this.cursor = 0;
    } else this.cursor = (this.cursor + direction + n) % n;
    return true;
  }

  snapshot() {
    return {
      queue: this.queue,
      shuffle: this.shuffle, repeat: this.repeat, permutation: this.permutation,
      scope: this.scope === this.all ? undefined : this.scope,
    };
  }
}

// A stable namespace is needed even on LAN origins without SubtleCrypto.
// Neither the path nor filenames are written to browser storage.
export function folderKey(folder) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < folder.length; i++) {
    const c = folder.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return 'crunch:music:v1:' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}
