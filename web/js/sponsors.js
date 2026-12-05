// GitHub Sponsors' names (web/sponsors.json, shipped with the app and written by scripts/sponsors.mjs):
//   credits: Guild Member ($10 a month) and up, listed in OPTIONS → CREDITS (settings.js)
//   arena:   Guild Master ($25 a month) and up, put on ARENA monsters (arena.js: RAID lanes and workflow bosses)
// The file is read once from this app's own server: the app never asks GitHub and checks nobody's sponsorship.
// Only GitHub logins are kept (letters, digits, single hyphens, up to 39 characters), so a name is never markup.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const SPONSORS_URL = 'https://github.com/sponsors/balaena01';

let data = { credits: [], arena: [] };
let loading = null;

// the logins of a list from the file, cleaned: trimmed, GitHub logins only, each once
export const cleanLogins = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => String(x == null ? '' : x).trim()).filter((x) => LOGIN.test(x)))];

export function setSponsors(raw) {
  data = { credits: cleanLogins(raw && raw.credits), arena: cleanLogins(raw && raw.arena) };
  return data;
}

// reads /sponsors.json once (a page only; elsewhere, as in scripts/simulate.js, the lists stay empty)
export function loadSponsors() {
  if (!loading) {
    const read = typeof fetch === 'function' && typeof location !== 'undefined' ? fetch('/sponsors.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null);
    loading = read.catch(() => null).then((raw) => setSponsors(raw || {}));
  }
  return loading;
}

export const sponsors = () => data;

// a name on a monster: up to 16 characters of the login
export const shortLogin = (s) => (s.length > 16 ? `${s.slice(0, 15)}…` : s);

// the names for the monsters of one battle, in order: every Guild Master once, shuffled by the battle's seed, so the
// same battle keeps its names and the next one starts with someone else. Empty while the list is empty
export function arenaNames(seed) {
  const list = data.arena.map(shortLogin);
  let h = 2166136261;
  for (const c of String(seed == null ? '' : seed)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  const rnd = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
