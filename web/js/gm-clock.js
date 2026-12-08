// The times on GameMaster's TODO (web/js/gm-todo.js). No page is needed: the GameMaster checks
// (scripts/lib/gm-checks.mjs) load it in Node.
//   clockOf(at, now)  a moment (ms, or its digits as a string) as a time of day: "14:05", another day "12/04 14:05".
//                     Not a moment (missing, a word, out of range) → '' (never "NaN:NaN")
//   clock(ms)         how long something has run: "4:05", "1:02:03". Not a number → ''

const pad = (n) => String(n).padStart(2, '0');

export function clockOf(at, now = Date.now()) {
  if (at == null || at === '' || at === false) return '';
  const d = new Date(typeof at === 'string' && /^\d+$/.test(at.trim()) ? Number(at) : at);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return new Date(now).toDateString() === d.toDateString() ? hm : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`;
}

export function clock(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
