import { MusicPlayer } from './music-player.js';
import { createLibraryView } from './music-view.js';
import { leaf, localLibrary } from './music-library.js';
import { describe, cover, icon, key, label, node, record, time } from './music-controls.js';
import { FolderBrowser } from './newsession.js';

// This module is loaded with the app. No tavern imports, second deck or
// playback listeners are needed when switching modes.
export function initMusic(sfx) {
  if (sfx.recordPlayer) return sfx.recordPlayer;
  const dialog = document.getElementById('music-dialog');
  const mini = document.getElementById('music-mini');
  const miniHome = document.createComment('music');
  mini.before(miniHome);
  const encounter = document.getElementById('encounter');
  const root = node('section', 'ult-player');
  root.id = 'music-panel';
  root.hidden = true;
  root.setAttribute('aria-label', record('Title'));
  dialog.append(root);
  root.innerHTML = '<header>' + icon('disc') + '<h2></h2><span class="record-count"></span></header>' +
    '<div class="record-library"><input type="file" multiple webkitdirectory hidden></div>' +
    '<div class="record-notice" role="status" hidden></div>' +
    '<div class="music-body"><div class="music-catalog">' +
      '<div class="music-tabs"></div>' +
      '<label class="music-search">' + icon('search') + '<input type="search" autocomplete="off" class="music-query"><span class="music-actions"></span></label>' +
      '<div class="music-scope"></div><div class="music-sub"></div><div class="record-tracks"></div>' +
    '</div><div class="music-deck">' +
      '<div class="record-now"><button type="button" class="music-sleeve" data-record="disc"><i class="music-art"></i></button>' +
        '<div class="music-info"><small></small><strong></strong><span></span></div></div>' +
      '<div class="record-line"><time>0:00</time><input type="range" min="0" max="1000" value="0"><time>0:00</time></div>' +
      '<div class="record-controls"></div>' +
      '<div class="music-mix"><label><input type="range" min="0" max="100"></label></div>' +
    '</div></div><div class="record-dialog" hidden></div>';
  const $ = selector => root.querySelector(selector);
  const get = id => $('[data-record="' + id + '"]');
  const controls = $('.record-controls'), library = $('.record-library'), picker = $('.record-dialog');
  const file = $('input[type=file]'), notice = $('.record-notice'), mix = $('.music-mix');
  const seek = $('.record-line input'), volume = $('.music-mix input');
  const [elapsed, duration] = root.querySelectorAll('time');
  const mainKey = (name, text, pic, caption) => key(name, record(text), pic, caption);
  const folder = mainKey('folder', 'Folder', 'folder', true);
  const close = key('close', label('close'), 'close');
  const expand = key('expand', label('expand'), 'expand');
  $('header h2').textContent = record('Title');
  $('header').append(expand, close);
  library.append(folder, mainKey('refresh', 'Refresh', 'refresh'), mainKey('eject', 'Clear', 'eject'));
  controls.append(mainKey('cancel', 'Cancel', 'back', true),
    key('shuffle', label('shuffle'), 'shuffle'), mainKey('prev', 'Prev', 'prev'),
    mainKey('play', 'Play', 'play'), mainKey('next', 'Next', 'next'), key('repeat', label('off'), 'repeat'));
  mix.prepend(key('mute', label('mute'), 'volume'), mainKey('unmute', 'Unmute', 'muted', true));
  mix.append(node('small', 'music-system', label('system')));
  $('.record-now').append(key('currentStar', label('star'), 'star'));
  describe($('.music-sleeve'), label('disc'));
  volume.setAttribute('aria-label', record('Volume'));
  seek.setAttribute('aria-label', record('Seek'));
  const miniOpen = key('open', label('open'), 'disc', true);
  miniOpen.lastChild.setAttribute('aria-live', 'polite');
  const miniPlay = mainKey('resume', 'Play', 'play');
  const miniNext = mainKey('skip', 'Next', 'next');
  const miniHide = key('hide', label('hide'), 'close');
  mini.append(miniOpen, miniPlay, miniNext, miniHide);
  mini.setAttribute('role', 'group');
  mini.setAttribute('aria-label', record('Title'));
  let tavern, view, player, msg, messageTimer, returnFocus;
  let compact = false;
  const entries = document.querySelectorAll('.music-entry');
  for (const b of entries) {
    b.innerHTML = icon('disc');
    b.append(node('span', '', label('entry')));
    b.addEventListener('click', open);
    b.hidden = false;
  }

  function timeline() {
    if (document.hidden) return;
    if (!mini.hidden) mini.style.setProperty('--progress', player.progress * 100 + '%');
    if (root.hidden || !picker.hidden) return;
    const end = player.duration || player.song?.duration || 0;
    seek.disabled = !player.duration;
    seek.value = String(end ? Math.round(player.elapsed / end * 1000) : 0);
    seek.style.setProperty('--fill', seek.value / 10 + '%');
    seek.setAttribute('aria-valuetext', time(player.elapsed));
    elapsed.textContent = time(player.elapsed);
    duration.textContent = end ? time(end) : '–:––';
  }

  function message(text) {
    clearTimeout(messageTimer);
    msg = text;
    info();
    miniCaption();
    messageTimer = setTimeout(() => { msg = ''; info(); miniCaption(); }, 2300);
  }
  function miniCaption() {
    if (mini.hidden) return;
    const { playing, elapsed, song, error } = player;
    const alert = error === 'TooShort' ? label(error) : ['Failed', 'Blocked'].includes(error) ? record(error) :
      msg === label('autoSkipped') ? msg : '';
    const prefix = alert || (!playing && elapsed > 0 ? label('resume') : '');
    const text = (prefix ? prefix + ' · ' : '') + song.title;
    if (miniOpen.lastChild.textContent !== text) miniOpen.lastChild.textContent = text;
    miniOpen.toggleAttribute('data-alert', !!alert);
    describe(miniOpen, label('open') + ' · ' + text);
  }
  function info() {
    const { library: data, busy, error, unsaved } = player;
    const problem = error || (data.offline ? 'Denied' : '');
    const why = busy && !player.checking ? record('Scan') : problem ? (problem === 'TooShort' ? label(problem) : record(problem)) :
      unsaved ? label('storage') : msg || (data.partial ? record('Partial') :
        !sfx.volume ? record('Muted') : data.local ? record('Local') : '');
    if (notice.textContent !== why) notice.textContent = why;
    notice.hidden = !why || !picker.hidden;
    notice.toggleAttribute('data-error', !!problem || !!unsaved);
  }
  function buttonPic(b, text, pic) {
    if (b.title === text) return;
    describe(b, text);
    b.innerHTML = icon(pic);
  }
  function paint() {
    const { song, playing, order, library: data, busy } = player;
    const on = playing;
    const action = on ? record('Pause') : player.selected && player.elapsed > 0 ? label('resume') : record('Play');
    const title = song?.title || '';
    for (const b of [get('play'), miniPlay]) {
      buttonPic(b, action, on ? 'pause' : 'play');
      b.disabled = !song;
    }
    for (const b of [...entries, tavern?.recordKey]) {
      if (!b) continue;
      b.toggleAttribute('data-playing', on);
      b.title = record('Title') + (player.selected ? ' · ' + title : '');
    }
    mini.hidden = !player.selected || !song || compact;
    mini.toggleAttribute('data-playing', on);
    miniCaption();
    const single = order.scope.length < 2;
    miniNext.disabled = get('next').disabled = !song || (single && !order.queue.length && !order.override);
    get('prev').disabled = !song || (single && !order.history.length && !order.override);
    root.toggleAttribute('data-playing', on);
    root.toggleAttribute('data-empty', !song);
    if (root.hidden) return timeline();
    const count = data.ids.length;
    $('.record-count').textContent = count ? record('Count', { n: count }) : '';
    folder.lastChild.textContent = leaf(data.folder) || record('Folder');
    folder.disabled = get('eject').disabled = get('refresh').disabled = !!busy;
    get('refresh').hidden = !!data.local || (!data.folder && !player.failed);
    get('eject').hidden = !data.folder;
    if (song) {
      const star = get('currentStar'), selected = player.shelf.stars.has(song.id);
      describe(star, label(selected ? 'unstar' : 'star'));
      star.setAttribute('aria-pressed', String(selected));
      cover($('.music-sleeve i'), song);
      $('.music-info small').textContent = on ? label('now') : player.selected && player.elapsed > 0 ? label('resume') : label('ready');
      $('.music-info strong').textContent = title;
      $('.music-info strong').title = title;
      $('.music-info span').textContent = [song.artist, song.album].filter(Boolean).join(' · ') ||
        [song.dir || leaf(data.folder), song.ext.toUpperCase()].filter(Boolean).join(' · ');
    }
    volume.value = String(player.volume);
    volume.style.setProperty('--fill', volume.value + '%');
    mix.querySelector('label').hidden = sfx.muted || player.systemVolume;
    $('.music-system').hidden = sfx.muted || !player.systemVolume;
    get('unmute').hidden = !sfx.muted;
    get('mute').hidden = !!sfx.muted;
    get('shuffle').setAttribute('aria-pressed', String(order.shuffle));
    const repeat = get('repeat');
    repeat.setAttribute('aria-pressed', String(order.repeat !== 'off'));
    buttonPic(repeat, label(order.repeat), order.repeat === 'one' ? 'one' : 'repeat');
    view.mark();
    info();
    timeline();
  }

  function showDialog(content) {
    const open = !!content;
    if (open && picker.hidden) returnFocus = document.activeElement;
    picker.replaceChildren(...(open ? [content] : []));
    picker.hidden = !open;
    root.toggleAttribute('data-picking', open);
    get('cancel').hidden = !open;
    if (open) {
      view.stop();
      picker.querySelector('button:enabled')?.focus();
    } else {
      view.draw(false, false, returnFocus);
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      returnFocus = null;
    }
    paint();
  }
  function back() {
    if (picker.hidden) return false;
    showDialog(null);
    return true;
  }
  function browse() {
    const data = player.library;
    if (data.local) return file.click();
    const box = node('div', 'music-picker');
    const browser = new FolderBrowser({
      start: data.offline ? '' : data.folder,
      onChoose(path) {
        showDialog(null);
        player.load('POST', { folder: path });
      },
    });
    box.append(node('p', '', record('Scope')), browser.root);
    showDialog(box);
  }
  function toggle() {
    if (!picker.hidden) return;
    if (player.song) {
      compact = false;
      player.toggle();
    } else if (!player.busy) browse();
  }

  function show(visible) {
    const desk = tavern && document.documentElement.dataset.tavern === 'desk';
    if (desk) tavern.recordKey.after(mini);
    else if (miniHome.nextSibling !== mini) miniHome.after(mini);
    root.hidden = !visible;
    if (!visible) {
      view.stop();
      player.tags?.stop();
      if (player.selected && player.song) player.tags?.want([player.song.id]);
      back();
      return;
    }
    compact = false;
    paint();
    view.draw(false, true);
    if (!player.loaded || player.failed || performance.now() - player.checked > 30000) player.load();
    else player.tags?.want([player.song?.id]);
  }
  function open() {
    if (tavern) return tavern.recordKey.click();
    if (!encounter.hidden) return;
    show(true);
    dialog.showModal();
  }
  function shut() {
    show(false);
    dialog.close();
  }

  function notify(event, batch) {
    if (!view) return;
    if (event === 'time') return timeline();
    if (event === 'library') {
      if (!picker.hidden) showDialog(null);
      view.reset();
    }
    if (event === 'ready' && !root.hidden) view.draw();
    if (event === 'step' && !root.hidden && picker.hidden) view.step(batch);
    if (event === 'shelf') view.syncShelf();
    if (event === 'skipped') message(label('autoSkipped'));
    if (event === 'tags') view.updateTags(batch);
    if (event === 'tags' && !batch.has(player.song?.id)) return;
    paint();
    if (['library', 'player'].includes(event) && !document.hidden && player.song && (!root.hidden || player.selected)) {
      player.tags?.want([player.song.id]);
    }
  }

  player = new MusicPlayer(document.getElementById('music-audio'), sfx, notify);
  view = createLibraryView(root, player, { showDialog, message, paint });
  get('cancel').hidden = true;
  miniOpen.addEventListener('click', open);
  miniPlay.addEventListener('click', toggle);
  miniNext.addEventListener('click', () => player.step(1));
  miniHide.addEventListener('click', () => { compact = true; paint(); });
  dialog.addEventListener('cancel', e => {
    e.preventDefault();
    if (!back()) shut();
  });
  dialog.addEventListener('click', e => { if (e.target === dialog) shut(); });
  // A native modal must never put an approval behind its backdrop.
  new MutationObserver(() => {
    if (!encounter.hidden && dialog.open) shut();
  }).observe(encounter, { attributeFilter: ['hidden'] });
  file.addEventListener('change', () => {
    if (file.files.length) player.install(localLibrary(file.files));
    file.value = '';
  });
  volume.addEventListener('input', () => player.syncVolume(Number(volume.value)));
  seek.addEventListener('input', () => player.seek(Number(seek.value) / 1000));
  root.addEventListener('click', async e => {
    const button = e.target.closest('button');
    if (!button || button.disabled) return;
    const cmd = button.dataset.record;
    const { order, library: data } = player;
    if (cmd === 'folder') browse();
    else if (cmd === 'cancel') back();
    else if (cmd === 'close') shut();
    else if (cmd === 'expand') {
      const wide = root.toggleAttribute('data-expanded');
      buttonPic(expand, label(wide ? 'shrink' : 'expand'), wide ? 'shrink' : 'expand');
    } else if (cmd === 'eject') {
      const box = node('div', 'music-form');
      box.append(node('p', '', record('ClearConfirm')), mainKey('forget', 'Yes', 'eject', true));
      showDialog(box);
    } else if (cmd === 'forget') {
      showDialog(null);
      if (data.local) player.install({ tracks: [], local: true });
      else player.load('DELETE');
    } else if (cmd === 'refresh') player.load(data.folder ? 'POST' : 'GET', data.folder ? { refresh: true } : undefined);
    else if (cmd === 'play') toggle();
    else if (cmd === 'next' || cmd === 'prev') player.step(cmd === 'next' ? 1 : -1);
    else if (cmd === 'mute' || cmd === 'unmute') document.getElementById('btn-sound').click();
    else if (cmd === 'currentStar') {
      const result = await player.shelf.favorite(order.id, !player.shelf.stars.has(order.id));
      if (result !== true) message(label(result));
    } else if (cmd === 'shuffle' || cmd === 'repeat') {
      if (cmd === 'shuffle') order.setShuffle(!order.shuffle);
      else order.repeat = { off: 'all', all: 'one', one: 'off' }[order.repeat];
      player.saveOrder();
      paint();
      if (cmd === 'repeat') message(label(order.repeat));
    } else view.action(button);
  });

  document.addEventListener('visibilitychange', () => {
    player.signal();
    if (document.hidden) {
      player.tags?.pause();
      player.savePosition();
    } else {
      player.tags?.resume();
      if (player.loaded && (player.library.revision || performance.now() - player.checked > 30000)) player.load();
      paint();
    }
  });
  window.addEventListener('pagehide', () => {
    player.savePosition();
    player.tags?.pause();
  });

  player.attach = ({ ui, recordKey, signal }) => {
    if (dialog.open) shut();
    tavern = { recordKey };
    ui.append(root);
    paint();
    signal.addEventListener('abort', () => {
      tavern = null;
      show(false);
      dialog.append(root);
    }, { once: true });
    return { controls, show, back, toggle,
      get playing() { return player.playing; },
      get progress() { return player.progress; },
    };
  };
  if (player.hasResume) player.load();
  return player;
}
