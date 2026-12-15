// Playback, favorites and lists are separate writes. A scan is only a
// view of what is playable now. It must never delete a saved occurrence.
export function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
export function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

const opaqueId = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const safeIds = items => Array.isArray(items) ? items.filter(id => typeof id === 'string' && /^[\w-]+$/.test(id)) : [];

// An earlier dev build kept these two arrays in the playback record.
// Never merge them into a newer document, even an intentionally empty one.
function splitShelf(key) {
  const old = JSON.parse(localStorage.getItem(key) ?? '{}');
  const validIds = ids => Array.isArray(ids) && safeIds(ids).length === ids.length;
  if ('stars' in old && localStorage.getItem(key + ':stars') === null) {
    if (!validIds(old.stars)) return false;
    localStorage.setItem(key + ':stars', JSON.stringify([...new Set(old.stars)]));
  }
  if ('lists' in old && localStorage.getItem(key + ':lists') === null) {
    if (!Array.isArray(old.lists) || old.lists.some(list =>
      typeof list?.name !== 'string' || !validIds(list.ids))) return false;
    const lists = old.lists.map(({ name, ids, uid }, i) =>
      ({ uid: typeof uid === 'string' && uid ? uid : 'legacy-' + i, name, ids }));
    if (new Set(lists.map(list => list.uid)).size !== lists.length) return false;
    localStorage.setItem(key + ':lists', JSON.stringify(lists));
  }
  return true;
}

export class MusicShelf {
  constructor(key, notify) {
    this.key = key;
    this.notify = notify;
    this.stars = new Set();
    this.lists = [];
    this.failed = new Set();
    this.reload();
  }

  reload(changed) {
    if (!this.key) return true;
    const starKey = this.key + ':stars', listKey = this.key + ':lists';
    if (!changed) {
      if (!this.split) {
        try { this.split = splitShelf(this.key); }
        catch { this.split = false; }
        if (this.split) this.failed.delete(this.key);
        else this.failed.add(this.key);
      }
      this.reload(starKey);
      this.reload(listKey);
      return this.split;
    }
    // A denied read or damaged document is different from an empty shelf.
    // Never overwrite it with a new document based on an empty fallback.
    try {
      const raw = localStorage.getItem(changed);
      if (raw === null && !this.split) return false;
      const entries = JSON.parse(raw ?? '[]');
      if (!Array.isArray(entries)) throw new Error('Invalid music data');
      if (changed === starKey) this.stars = new Set(safeIds(entries));
      if (changed === listKey) this.lists = entries.filter(item =>
        typeof item?.name === 'string' && typeof item.uid === 'string').map(item =>
        ({ uid: item.uid, name: item.name, ids: safeIds(item.ids) }));
      return true;
    } catch {
      this.failed.add(changed);
      return false;
    }
  }

  // Reapply the user's one edit to the latest document. Locks serialize
  // concurrent windows where available (including localhost). Plain LAN
  // origins still read, modify and write in a single synchronous operation.
  edit(section, apply) {
    const key = this.key + ':' + section;
    const update = () => {
      if (this.key && !this.split) this.reload();
      let result = this.reload(key) ? apply() : 'storage';
      if (result === true && this.key) {
        const saved = write(key, section === 'stars' ? [...this.stars] : this.lists);
        if (saved) this.failed.delete(key);
        else {
          this.failed.add(key);
          this.reload(key);
          result = 'storage';
        }
      }
      this.notify();
      return result;
    };
    if (!this.key || !globalThis.navigator?.locks?.request) return update();
    return navigator.locks.request(key, update).catch(() => 'storage');
  }

  favorite(id, on) {
    return this.edit('stars', () => {
      if (on) this.stars.add(id);
      else this.stars.delete(id);
      return true;
    });
  }

  nameList(uid, name, ids = []) {
    return this.edit('lists', () => {
      if (this.lists.some(item => item.uid !== uid && item.name === name)) return 'nameError';
      if (uid) {
        const item = this.lists.find(item => item.uid === uid);
        if (!item) return 'changed';
        item.name = name;
      } else this.lists.push({ uid: opaqueId(), name, ids: ids.slice() });
      return true;
    });
  }

  changeList(uid, change) {
    return this.edit('lists', () => {
      const at = this.lists.findIndex(item => item.uid === uid);
      if (at < 0) return 'changed';
      if (!change) this.lists.splice(at, 1);
      else if (change.add) this.lists[at].ids.push(change.add);
      else {
        const ids = this.lists[at].ids;
        const { expected, index, other } = change;
        // Do not remove or move a different occurrence after an edit elsewhere.
        if (ids.length !== expected.length || ids.some((id, i) => id !== expected[i])) return 'changed';
        if (other === undefined) ids.splice(index, 1);
        else [ids[index], ids[other]] = [ids[other], ids[index]];
      }
      return true;
    });
  }
}

// Only a random local claim and a time are exchanged. Neither the track,
// folder nor playlist is part of the playback coordination protocol.
const ownerKey = 'crunch:music:owner';
export function musicTabs(player) {
  let channel, claim = '', stamp = 0;
  try { channel = new BroadcastChannel('crunch:music'); } catch { /* Use storage events. */ }
  const receive = value => {
    if (!claim || !value || value.id === claim) return;
    const latest = read(ownerKey, null);
    if (latest?.id === claim && latest.time >= value.time) return;
    if (value.time < stamp || (value.time === stamp && latest?.id !== value.id && claim > value.id)) return;
    claim = '';
    player.yieldPlayback();
  };
  if (channel) channel.onmessage = event => receive(event.data);
  window.addEventListener('storage', event => {
    if (event.key === ownerKey) receive(read(ownerKey, null));
    if (!player.key || ![player.key + ':stars', player.key + ':lists'].includes(event.key)) return;
    player.shelf.reload(event.key);
    player.notify('shelf');
  });
  return {
    claim() {
      claim = opaqueId();
      stamp = performance.timeOrigin + performance.now();
      const value = { id: claim, time: stamp };
      write(ownerKey, value);
      try { channel?.postMessage(value); } catch { /* Playback works without storage. */ }
    },
    get owner() { return !!claim; },
  };
}
