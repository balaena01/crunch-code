import { albumsOf, searchTracks } from './music-library.js';
import { moveItem } from './music-order.js';
import { cover, icon, key, label, node, record, time, describe } from './music-controls.js';

const pageSize = 80;

// The library owns the visible slice. Playback has its own snapshot of the
// selected results, so browsing or editing never changes a running song.
export function createLibraryView(root, player, { showDialog, message, paint }) {
  const $ = selector => root.querySelector(selector);
  const tracks = $('.record-tracks'), tabs = $('.music-tabs'), query = $('.music-query');
  const heading = $('.music-sub'), scope = $('.music-scope'), paths = $('.music-search');
  const actions = $('.music-actions');
  const tabIds = ['songs', 'albums', 'stars', 'queue', 'lists'];
  let tab = 'songs', detail, ids = [], cards, first = 0, timer;
  let focused, highlight = -1, fallbackCount = 0;
  const command = (name, pic, show) => key(name, label(name), pic, show);
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    const visible = [];
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !tracks.contains(target)) continue;
      const song = player.library.songs.get(target.dataset.id);
      if (!song) continue;
      visible.push(song.id);
      cover(target, song);
      observer.unobserve(target);
    }
    if (!root.hidden) player.tags?.want(visible);
  }, { root: tracks, rootMargin: '60px' }) : null;

  function art(song) {
    const sleeve = node('i', 'music-art');
    if (song) {
      sleeve.dataset.id = song.id;
      if (observer) observer.observe(sleeve);
      else if (fallbackCount++ < 12) {
        cover(sleeve, song);
        player.tags?.want([song.id]);
      }
    }
    return sleeve;
  }

  for (const name of tabIds) {
    const b = key('tab', label(name), name === 'stars' ? 'star' : '', true);
    b.dataset.tab = name;
    tabs.append(b);
  }
  query.placeholder = query.ariaLabel = label('find');
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => draw(true), 110);
  });
  query.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) {
      clearTimeout(timer);
      draw(true);
      tracks.querySelector('button')?.focus();
    }
  });

  function selectTab(next, item = null, current = false) {
    tab = next;
    detail = item;
    query.value = '';
    clearTimeout(timer);
    highlight = -1;
    draw(true, current);
  }
  function status() {
    const tags = player.tags;
    const total = player.library.ids.length;
    const focused = scope.contains(document.activeElement);
    scope.replaceChildren();
    scope.hidden = !total || ['queue', 'lists'].includes(tab);
    if (scope.hidden) return;
    if (tags.disabled) scope.append(node('small', '', label('legacy')));
    else {
      scope.append(node('small', '', label('tags', { n: tags.count, total })));
      if (tags.count < total) {
        const action = tags.more ? 'tagStop' : tags.failed ? 'tagRetry' : 'tagMore';
        const button = command(action, '', true);
        scope.append(button);
        if (focused) button.focus({ preventScroll: true });
      }
    }
  }

  function header() {
    const { order, library } = player;
    for (const b of tabs.children) {
      b.setAttribute('aria-pressed', String(tab === b.dataset.tab));
      if (b.dataset.tab === 'queue') {
        b.lastChild.textContent = label('queue') + (order.queue.length ? ' ' + order.queue.length : '');
      }
    }
    tabs.hidden = paths.hidden = !library.ids.length;
    paths.hidden ||= tab === 'queue' || tab === 'lists';
    heading.replaceChildren();
    actions.replaceChildren();
    if (detail) {
      heading.append(key('parent', label(tab), 'back'), node('strong', '', detail.name));
      if (ids.length) heading.append(command('playList', 'play'));
      if (detail.m3u && detail.skipped) heading.append(node('small', '', label('skipped', { n: detail.skipped })));
      if (tab === 'lists') {
        if (detail.m3u) heading.append(command('copy', 'list'));
        else heading.append(command('rename', '', true), command('delete', 'close'));
      }
    } else if (tab === 'lists') {
      heading.append(command('new', 'add', true), node('small', '', label(library.local ? 'localOnly' : 'savedOnDevice')));
    } else if (tab === 'queue' && ids.length) heading.append(command('saveQueue', 'list', true));
    else if (tab === 'albums' && !player.tags.disabled && player.tags.count < library.ids.length) {
      heading.append(node('small', '', label('tagHint')));
    }
    if (query.value) actions.append(node('small', '', label('matches', { n: ids.length })));
    heading.hidden = !heading.childNodes.length;
    status();
  }

  function starButton(id) {
    const star = command('star', 'star');
    const selected = player.shelf.stars.has(id);
    star.setAttribute('aria-pressed', String(selected));
    describe(star, label(selected ? 'unstar' : 'star'));
    return star;
  }
  function rowFor(index) {
    const id = ids[index], song = player.library.songs.get(id);
    const row = node('div', 'music-row');
    row.dataset.at = index;
    const songKey = node('button', 'music-song');
    songKey.type = 'button';
    songKey.dataset.track = song.index;
    const name = node('span');
    name.append(node('strong'), node('small'));
    songKey.append(art(song), name, node('b'));
    updateSong(songKey, song);
    row.append(songKey);
    if (tab === 'queue' || (tab === 'lists' && !detail.m3u)) {
      const up = command('up', 'up'), down = command('down', 'down');
      up.disabled = index === 0;
      down.disabled = index === ids.length - 1;
      row.append(up, down, command('remove', 'close'));
    } else row.append(starButton(id), command('add', 'add'));
    row.append(key('options', label('more'), 'more'));
    return row;
  }

  function updateSong(button, song) {
    const by = [song.artist, song.album].filter(Boolean).join(' · ') || song.dir;
    button.querySelector('strong').textContent = song.title;
    button.querySelector('small').textContent = by;
    button.querySelector('b').textContent = song.duration ? time(song.duration) : song.ext.toUpperCase();
    button.title = [song.title, by, song.filename].filter(Boolean).join(' / ');
  }

  function songResults(library) {
    const base = tab === 'stars' ? [...player.shelf.stars].filter(id => library.songs.has(id)) :
      detail ? detail.ids : library.ids;
    return searchTracks(library, base, query.value);
  }

  function updateTags(batch) {
    if (root.hidden || root.hasAttribute('data-picking')) return;
    if (tab === 'albums' && !detail) return draw();
    if (query.value) {
      const matched = songResults(player.library);
      if (matched.length !== ids.length || matched.some((id, i) => ids[i] !== id)) return draw();
    }
    // Keep focused rows and already loaded artwork in place during scans.
    status();
    for (const art of tracks.querySelectorAll('.music-art[data-id]')) {
      if (!batch.has(art.dataset.id)) continue;
      const song = player.library.songs.get(art.dataset.id);
      const button = art.closest('.music-song');
      if (button) updateSong(button, song);
      if (observer) observer.observe(art);
      else cover(art, song);
    }
  }

  function cardFor(item, index) {
    const card = node('button', 'music-card');
    card.type = 'button';
    card.dataset.card = index;
    const available = item.uid ? item.ids.filter(id => player.library.songs.has(id)) : item.ids;
    const song = item.cover || player.library.songs.get(available[0]);
    const name = node('span');
    const type = item.m3u ? 'M3U' : tab === 'albums' && item.key.startsWith('d:') ? label('folderAlbum') : '';
    name.append(node('strong', '', item.name), node('small', '', [type, record('Count', { n: available.length })].filter(Boolean).join(' · ')));
    // A folder card's first unread track changes every time an album is
    // discovered. Reading each replacement would silently scan the folder.
    card.append(art(tab === 'albums' && !song?.read ? null : song), name);
    card.title = item.name;
    return card;
  }

  function mark() {
    tracks.querySelector('[aria-current]')?.removeAttribute('aria-current');
    if (!player.song || tab === 'queue') return;
    const current = player.order;
    const at = ids[highlight] === current.id ? highlight : current.index;
    const match = ids[at] === current.id ? tracks.querySelector('[data-at="' + at + '"] .music-song') : null;
    (match || tracks.querySelector('[data-track="' + player.song.index + '"]'))?.setAttribute('aria-current', 'true');
  }

  function draw(reset = false, current = false, returnFocus = null) {
    if (root.hidden || root.hasAttribute('data-picking')) return;
    const { order, library } = player;
    const old = tracks.scrollTop;
    const active = returnFocus || document.activeElement;
    const focus = tracks.contains(active) && active.closest('button');
    const ref = focus && { pos: focus.parentNode.dataset.at, kind: focus.dataset.record, card: focus.dataset.card,
      song: focus.closest('[data-at]')?.querySelector('[data-track]')?.dataset.track };
    observer?.disconnect();
    fallbackCount = 0;
    cards = null;
    if (tab === 'queue') ids = order.queue;
    else if (tab === 'lists') {
      ids = detail ? detail.ids.filter(id => library.songs.has(id)) : [];
      if (!detail) cards = player.shelf.lists.concat(library.playlists);
    } else {
      ids = songResults(library);
      if (tab === 'albums' && !detail) cards = albumsOf(library, ids);
    }
    header();
    const size = (cards || ids).length;
    if (reset) first = 0;
    if (current && !cards && tab !== 'queue') first = Math.max(0, Math.floor(ids.indexOf(order.id) / pageSize) * pageSize);
    if (first >= size) first = Math.max(0, Math.floor((size - 1) / pageSize) * pageSize);
    const end = Math.min(size, first + pageSize);
    const content = document.createDocumentFragment();
    tracks.replaceChildren();
    tracks.classList.toggle('music-grid', !!cards && !!size);
    if (!size && !player.busy && !player.failed && !library.offline) {
      const empty = node('div', 'record-empty');
      const hint = !library.ids.length ? record(library.folder ? 'None' : library.local ? 'Folder' : 'Help') :
        query.value ? label('noHits') : tab === 'queue' ? label('noQueue') : tab === 'stars' ? label('noStars') :
        !detail ? label('noLists') : label(detail.m3u || detail.ids.length ? 'missing' : 'empty');
      empty.innerHTML = icon(tab === 'stars' ? 'star' : tab === 'queue' ? 'first' : 'disc');
      empty.append(node('p', '', hint));
      content.append(empty);
    }
    const page = label('page', { start: first + 1, end, total: size });
    if (first) content.append(key('earlier', record('Earlier') + '  ·  ' + page, 'up', true));
    for (let i = first; i < end; i++) content.append(cards ? cardFor(cards[i], i) : rowFor(i));
    if (end < size) content.append(key('more', record('More') + '  ·  ' + page, 'down', true));
    tracks.append(content);
    mark();
    tracks.scrollTop = reset ? 0 : old;
    if (current) tracks.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    if (ref && !reset) {
      let row = tracks.querySelector('[data-at="' + ref.pos + '"]');
      if (ref.song !== undefined && row?.querySelector('[data-track]')?.dataset.track !== ref.song) {
        row = tracks.querySelector('[data-track="' + ref.song + '"]')?.parentNode || row;
      }
      const next = ref.card !== undefined ? tracks.querySelector('[data-card="' + ref.card + '"]') :
        (row || tracks).querySelector(ref.kind ? '[data-record="' + ref.kind + '"]' : '.music-song');
      next?.focus({ preventScroll: true });
    }
  }

  function changed(text, result) {
    if (result === undefined) player.saveOrder();
    showDialog(null);
    paint();
    if (typeof result === 'string') message(label(result));
    else if (text) message(text);
  }
  function editList(list, initial = []) {
    const box = node('form', 'music-form');
    const input = node('input');
    input.type = 'text';
    input.maxLength = 80;
    input.value = list?.name || '';
    input.placeholder = input.ariaLabel = label('name');
    input.required = true;
    const save = command('save', 'list', true);
    save.type = 'submit';
    const notice = node('p');
    box.append(node('h3', '', label(list ? 'rename' : 'new')), input, save, notice);
    box.addEventListener('submit', async e => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name || /^(?:[a-z]:[\\/]|[\\/])/i.test(name) ||
          player.shelf.lists.some(other => other.uid !== list?.uid && other.name === name)) {
        notice.textContent = label('nameError');
        return;
      }
      save.disabled = true;
      const result = await player.shelf.nameList(list?.uid, name, initial);
      save.disabled = false;
      if (!box.isConnected) return;
      if (result !== true) notice.textContent = label(result);
      else changed(label('saved'), true);
    });
    showDialog(box);
    input.focus();
  }
  function options(id) {
    focused = id;
    const song = player.library.songs.get(id);
    const box = node('div', 'music-form');
    box.append(node('h3', '', song.title), node('p', '', [song.artist, song.album, song.dir, song.filename].filter(Boolean).join(' · ')));
    box.append(command('first', 'first', true), command('add', 'add', true), command('addList', 'list', true));
    if (tab === 'queue' || tab === 'lists') {
      const selected = player.shelf.stars.has(id);
      box.append(key('favorite', label(selected ? 'unstar' : 'star'), 'star', true));
    }
    showDialog(box);
  }
  function addList(id) {
    const box = node('div', 'music-form');
    box.append(node('h3', '', label('addList')), command('newWithTrack', 'add', true));
    player.shelf.lists.forEach(list => {
      const add = key('insert', list.name, 'list', true);
      add.dataset.list = list.uid;
      box.append(add);
    });
    focused = id;
    showDialog(box);
  }

  async function action(button) {
    const { record: cmd, card, track } = button.dataset;
    const at = Number(button.closest('[data-at]')?.dataset.at);
    const id = ids[at] || focused;
    const { order, shelf } = player;
    if (card !== undefined) return selectTab(tab, cards[card]);
    if (track !== undefined) {
      if (tab === 'queue') {
        order.take(at);
        player.saveOrder();
        player.play(true);
        draw();
      } else if (button.hasAttribute('aria-current') && player.selected && order.scope.length === ids.length &&
        ids.every((item, i) => item === order.scope[i]) && at === order.index && !order.override) player.toggle();
      else {
        highlight = at;
        player.select(ids, at);
      }
    } else if (cmd === 'tab') selectTab(button.dataset.tab);
    else if (cmd === 'parent') selectTab(tab);
    else if (cmd === 'disc') selectTab('songs', null, true);
    else if (cmd === 'tagMore' || cmd === 'tagRetry') {
      player.tags.want([], 400);
      status();
    } else if (cmd === 'tagStop') {
      player.tags.stop();
      status();
    } else if (cmd === 'earlier' || cmd === 'more') {
      first += cmd === 'earlier' ? -pageSize : pageSize;
      draw();
      tracks.scrollTop = 0;
      tracks.querySelector('.music-song,.music-card')?.focus({ preventScroll: true });
    } else if (cmd === 'options') options(id);
    else if (cmd === 'star' || cmd === 'favorite') {
      changed('', await shelf.favorite(id, !shelf.stars.has(id)));
    } else if (cmd === 'add' || cmd === 'first') {
      if (cmd === 'add') order.queue.push(id);
      else order.queue.unshift(id);
      changed(label(cmd === 'add' ? 'queued' : 'soon'));
    } else if (cmd === 'up' || cmd === 'down' || cmd === 'remove') {
      const by = cmd === 'up' ? -1 : cmd === 'down' ? 1 : 0;
      if (tab === 'queue') {
        moveItem(ids, at, by);
        changed();
      } else {
        const positions = [];
        detail.ids.forEach((item, i) => { if (player.library.songs.has(item)) positions.push(i); });
        changed('', await shelf.changeList(detail.uid, {
          expected: detail.ids, index: positions[at], other: by ? positions[at + by] : undefined,
        }));
      }
      const row = tracks.querySelector('[data-at="' + (at + by) + '"]');
      (row?.querySelector('[data-record="' + cmd + '"]:enabled') || row?.querySelector('button'))?.focus();
    } else if (cmd === 'new') editList(null);
    else if (cmd === 'newWithTrack') editList(null, [focused]);
    else if (cmd === 'rename') editList(detail);
    else if (cmd === 'copy' || cmd === 'saveQueue') editList(null, ids.slice());
    else if (cmd === 'playList') {
      highlight = 0;
      player.select(ids, 0);
    } else if (cmd === 'addList') addList(focused);
    else if (cmd === 'insert') {
      const list = shelf.lists.find(item => item.uid === button.dataset.list);
      if (!list) return changed('', 'changed');
      changed(label('added', { name: list.name }), await shelf.changeList(list.uid, { add: focused }));
    } else if (cmd === 'delete') {
      const box = node('div', 'music-form');
      box.append(node('p', '', label('confirm', { name: detail.name })), key('confirmDelete', label('delete'), 'close', true));
      box.lastChild.dataset.list = detail.uid;
      showDialog(box);
    } else if (cmd === 'confirmDelete') {
      const result = await shelf.changeList(button.dataset.list);
      if (result === true) detail = null;
      changed('', result);
    }
  }

  return {
    draw, mark, action, updateTags,
    reset() { selectTab('songs', null, true); },
    stop() { clearTimeout(timer); observer?.disconnect(); },
    syncShelf() {
      if (detail?.uid) detail = player.shelf.lists.find(item => item.uid === detail.uid);
      draw();
    },
    step({ ended, previousId }) {
      highlight = -1;
      if (tab === 'queue') draw();
      else if (!ended && tab === 'songs' && !query.value && !tracks.contains(document.activeElement) &&
          ids.slice(first, first + pageSize).includes(previousId)) draw(false, true);
      else {
        const queue = tabs.querySelector('[data-tab=queue]');
        const count = player.order.queue.length;
        queue.lastChild.textContent = label('queue') + (count ? ' ' + count : '');
        mark();
      }
    },
  };
}
