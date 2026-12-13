// Literal, bounded query language. Normalization never changes the cited text.
import { fail, plain, sensitiveLocal } from './policy.js';

export const fold = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
const aliases = [['サーバー', 'サーバ'], ['キャッシュ制御', 'cache-control'], ['リクエスト中断', 'abortcontroller']];
const related = [['認証', 'ログイン', 'auth', 'login'], ['並行', '並列', 'parallel']];

// Only drop whole grammatical words, never unknown topics. Keep compounds and API identifiers intact.
const questionWords = new Set([
  'の', 'を', 'が', 'に', 'は', 'で', 'と', 'って', 'について', 'つい', 'て', 'か', 'です', 'ます',
  '何', 'どう', 'どの', 'よう', 'な', 'する', 'し', 'たい', 'したい', 'ください', '教え', '教えて',
  '使う', '使い', '使い方', '使え', '方法', '扱い', '扱い方', '方', '仕組み', '利用', 'すれ', 'ば', 'いい', 'よい',
]);
let japanese;
export function questionTerms(q) {
  if (!/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(q) ||
      /"|(?:^|\s)OR(?:\s|$)/u.test(q.normalize('NFKC')) || !globalThis.Intl?.Segmenter) return null;
  japanese ||= new Intl.Segmenter('ja', { granularity: 'word' });
  const topics = [];
  let word = '', changed = false;
  for (const { segment } of japanese.segment(fold(q))) {
    const skip = questionWords.has(segment);
    if (skip || /^[\s?。、!]+$/u.test(segment)) {
      if (word && !questionWords.has(word)) topics.push(word);
      word = '';
      if (skip || segment.trim()) changed = true;
    } else word += segment;
  }
  if (word && !questionWords.has(word)) topics.push(word);
  if (!changed || !topics.length || topics.length > 24 || !topics.some((t) => t.length >= 2)) return null;
  return topics.join(' ').length <= 256 ? topics : null;
}

export function expression(q, expand = false) {
  const s = plain(q, 256, sensitiveLocal);
  if (!s || (s.match(/"/g) || []).length % 2) fail('invalid_input');
  const groups = [[]];
  const words = s.match(/"[^"]*"|[^\s"]+/gu) || [];
  if (words.length > 24) fail('invalid_input');
  for (const w of words) {
    if (w === 'OR') { groups.push([]); continue; }
    const exact = w.startsWith('"');
    const term = fold(exact ? w.slice(1, -1) : w);
    if (!term) fail('invalid_input');
    const alts = !exact && [...aliases, ...(expand ? related : [])].find((a) => a.includes(term));
    groups[groups.length - 1].push(alts ? [term, ...alts.filter((a) => a !== term)] : [term]);
  }
  if (groups.some((a) => !a.length)) fail('invalid_input');
  return groups;
}

export function relevance(groups, text, heading = '') {
  let best = 0;
  for (const group of groups) {
    let score = 0, low = Infinity, high = 0;
    for (const terms of group) {
      const match = terms.find((t) => text.includes(t) || heading.includes(t));
      if (!match) { score = 0; break; }
      const pos = text.indexOf(match);
      score += (terms[0] === match ? 8 : 4) + (heading.includes(match) ? 6 : 0) +
        (heading === match ? 10 : 0) + (pos >= 0 ? 2 : 0);
      if (pos >= 0) { low = Math.min(low, pos); high = Math.max(high, pos); }
    }
    if (score) best = Math.max(best, score / group.length + (low !== Infinity && high - low < 60 ? 1 : 0));
  }
  return best;
}

// Japanese bigrams narrow the candidate set. Always verify with the full expression.
function grams(text) {
  const out = new Set();
  for (const m of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}/gu)) {
    for (let i = 1; i < m[0].length; i++) out.add(m[0].slice(i - 1, i + 1));
  }
  return out;
}

export function postings(rows) {
  const byGram = new Map();
  let entries = 0;
  for (const row of rows) {
    for (const key of grams(row.folded + ' ' + row.heading)) {
      if (++entries > 200000) return { byGram: null, bytes: 0 };
      if (!byGram.has(key)) byGram.set(key, []);
      byGram.get(key).push(row);
    }
  }
  return { byGram, bytes: byGram.size * 120 + entries * 16 };
}

export function narrow(rows, index, groups) {
  if (!index?.byGram) return rows;
  const selected = new Set();
  for (const group of groups) {
    let smallest = null;
    for (const terms of group) {
      if (terms.length !== 1) continue;
      for (const key of grams(terms[0])) {
        const list = index.byGram.get(key) || [];
        if (!smallest || list.length < smallest.length) smallest = list;
      }
    }
    if (!smallest) return rows;
    for (const row of smallest) selected.add(row);
  }
  return selected;
}
