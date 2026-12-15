import { t } from './i18n.js';

export const label = (key, values) => t('music.' + key, values);
export const record = (key, values) => t('ult.music' + key, values);
export const time = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

const paths = {
  disc: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0 M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0 M5 11Q6 6 11 5 M13 19Q18 18 19 13',
  folder: 'M2 6V4H9L12 7H22V20H2Z M2 10H22',
  refresh: 'M5 6A9 9 0 1 1 3 15 M5 2V7H10',
  eject: 'M3 14L12 4L21 14Z M3 19H21',
  back: 'M20 12H4L12 4 M4 12L12 20',
  close: 'M5 5L19 19 M5 19L19 5',
  play: 'M6 3V21L21 12Z',
  pause: 'M5 4H9V20H5Z M15 4H19V20H15Z',
  prev: 'M19 5L8 12L19 19Z M5 4V20',
  next: 'M5 5L16 12L5 19Z M19 4V20',
  volume: 'M3 9H7L13 4V20L7 15H3Z M16 8Q20 12 16 16 M19 5Q26 12 19 19',
  muted: 'M2 9H6L12 4V20L6 15H2Z M16 9L22 15 M22 9L16 15',
  shuffle: 'M2 6H6C12 6 12 18 18 18H22 M18 14L22 18L18 22 M2 18H6Q8 18 10 15 M14 9Q16 6 18 6H22 M18 2L22 6L18 10',
  repeat: 'M3 11V9Q3 6 6 6H21L17 2 M21 6L17 10 M21 13V15Q21 18 18 18H3L7 22 M3 18L7 14',
  one: 'M3 11V9Q3 6 6 6H21L17 2 M21 13V15Q21 18 18 18H3L7 22 M10 11L12 9V15',
  star: 'M12 2L15 9H22L16.5 14L18.5 21L12 17L5.5 21L7.5 14L2 9H9Z',
  add: 'M5 12H19 M12 5V19',
  more: 'M4 12h.5 M12 12h.5 M20 12h.5',
  up: 'M5 15L12 8L19 15',
  down: 'M5 9L12 16L19 9',
  search: 'M3 10A7 7 0 1 0 17 10A7 7 0 1 0 3 10 M15 15L22 22',
  first: 'M3 5H13 M3 11H10 M3 17H9 M13 10L22 15L13 20Z',
  list: 'M2 5H19 M2 11H11 M2 17H9 M18 11V21 M13 16H23',
  expand: 'M3 10V3H10 M14 3H21V10 M21 14V21H14 M10 21H3V14',
  shrink: 'M10 3V10H3 M14 3V10H21 M21 14H14V21 M10 21V14H3',
};

export function icon(name) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true" class="mc-' + name + '"><path d="' + paths[name] + '"/></svg>';
}

export function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function describe(button, text) {
  button.title = text;
  button.setAttribute('aria-label', text);
}

export function key(id, text, pic, caption = false) {
  const button = node('button');
  button.type = 'button';
  button.dataset.record = id;
  describe(button, text);
  if (pic) button.innerHTML = icon(pic);
  if (caption) button.append(node('span', '', text));
  return button;
}

// Only once the image enters the visible page. A missing image leaves
// the CSS record and sleeve underneath it.
export function cover(el, song) {
  const id = song?.cover ? song.id : '';
  if (el.dataset.cover === id) return;
  el.dataset.cover = id;
  el.replaceChildren();
  if (!id) return;
  const img = node('img');
  img.alt = '';
  img.decoding = 'async';
  img.addEventListener('error', () => img.remove(), { once: true });
  img.src = '/api/music/cover/' + id;
  el.append(img);
}
