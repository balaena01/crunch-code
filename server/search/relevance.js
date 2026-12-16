// Compare only the keywords and the exact title/excerpt projection allowed for this turn.
// These are discovery signals, never evidence of ownership, identity or page contents.
const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[\u2010\u2011]/gu, '-');
const kana = s => s.replace(/[ぁ-ゖ]/gu, c => String.fromCharCode(c.charCodeAt(0) + 0x60));
const FULL = 2, READING = 1.5;
const date = /^\d{4}年\d{1,2}月\d{1,2}日$/u;
const model = word => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(word) && /[a-z]/.test(word) &&
  /\d/.test(word) && word.replace(/-/g, '').length >= 4;
// Normalize a separator between letters and digits, never merge numeric revisions.
const modelKey = word => word.replace(/(?<=[a-z])-(?=\d)|(?<=\d)-(?=[a-z])/g, '');
// Only fold a tight letter-number boundary in a model comparison. Keep other
// attached parts in the same token, without equating a range with a revision.
function modelText(text) {
  return text.replace(/[a-z0-9]+(?:[-–−][a-z0-9]+)+/g, word => {
    if (!/\d/.test(word) || /^http[–−]\d{3}$/.test(word)) return word;
    return word.replace(/(?<=[a-z])[–−](?=\d)|(?<=\d)[–−](?=[a-z])/g, '-').replace(/[–−]/g, '_');
  });
}
const katakana = /^[ァ-ヺー]{3,}$/u;
const official = /^(?:公式(?:ホームページ|サイト|ページ)?|official|(?:web)?site)$/u;
const publication = /(?:報道発表|発表資料|プレスリリース|ニュースリリース|製品情報|取扱説明書|\bpress release\b)/iu;
const unofficial = /(?:非公式|ファンサイト|感想|レビュー|\bunofficial\b|\bfan\s*site\b|\breview\b)/iu;
const recency = /^(?:(?:最新|速報|直近|新着|本日|今週)(?:情報|ニュース)?|latest|recent|today)$/u;
const statusNumber = /^\d{3}$/;

function dates(text) {
  // A complete calendar date is one term. Never match the year or a day prefix alone.
  return text.replace(/(?<![a-z0-9-])(\d{4})(?:年(\d{1,2})月(\d{1,2})日|([./-])(\d{1,2})\4(\d{1,2}))(?![a-z0-9-])/gu,
    (whole, year, mo, day, sep, m, d) => {
      const month = Number(mo || m), n = Number(day || d);
      if (month < 1 || month > 12 || n < 1 || n > new Date(Date.UTC(+year, month, 0)).getUTCDate()) return whole;
      return ' ' + year + '年' + month + '月' + n + '日 ';
    });
}

const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' && Intl.Segmenter.supportedLocalesOf('ja').length
  ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

function nameLike(word) {
  if (/^[a-zァ-ヺー]{5,}$/u.test(word) && /[a-z]{2}/.test(word) && /[ァ-ヺ]{2}/u.test(word)) return true;
  if (!katakana.test(word) || word.replace(/ー/g, '').length < 3) return false;
  if (word.length >= 5) return true;
  // Avoid promoting short common nouns. ICU generally splits two copies of a known
  // noun, but keeps an unfamiliar kana sequence together. This stays local.
  return !!segmenter && [...segmenter.segment(word + word)].length === 1;
}

export function analyze(query, { forRequest = false } = {}) {
  const raw = normalize(query);
  // Treat a multi-part Roman name next to Japanese text as one local comparison
  // too, so matching only the publisher cannot substitute for the other words.
  const japanese = /[ぁ-ヿ一-鿿]/u.test(raw);
  const phrases = new Map();
  // These extra spelling and code comparisons are local. They must not
  // change the language or size of the outgoing request.
  const compound = forRequest ? /\b[a-z]{3,}(?: +[a-z]{3,}){1,2}\b/g : /\b[a-z]{3,}(?:[ -]+[a-z]{3,}){1,2}\b/g;
  const grouped = japanese ? raw.replace(compound, phrase => {
    const key = phrase.replace(/[ -]/g, '');
    if (key.length < 7 || publication.test(phrase)) return phrase;
    phrases.set(key, phrase.split(/[ -]+/));
    return key;
  }) : raw;
  const words = dates(grouped).replace(/(年\d{1,2}月\d{1,2}日 )の/gu, '$1')
    .replace(/(?<=[\p{L}\p{N}])\+(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/([ァ-ヺーa-z][ァ-ヺーa-z0-9-]{2,})(?=の|は|を|とは|って|について|が)/gu, ' $1 ')
    .split(/[\s・、「」『』?]+/u).filter(t => /[\p{L}\p{N}]/u.test(t));
  const terms = [...new Set(words.map(kana))];
  const required = [], focus = [], codes = new Map();
  // A single compound in a product query needs a continuous name in one
  // visible field. Keep independent topic and technical terms order-free.
  const product = !forRequest && phrases.size === 1 && /発売|販売|価格|新製品|新商品|製品情報|型番/.test(raw);
  // A standalone comparison request can also name two separate products.
  // Keep hyphenated names and ambiguous price lookups on the continuous path.
  let comparison;
  if (product && terms.includes('比較')) {
    const parts = phrases.values().next().value;
    if (parts.length === 2 && parts[0] !== parts[1] && raw.replace(/ +/g, ' ').includes(parts.join(' '))) {
      const [a, b] = parts; // Only ASCII letters from compound.
      const link = '(?: *と *| +vs\\.? +)';
      comparison = new RegExp('(?<![a-z0-9._+#-])(?:' + a + link + b + '|' + b + link + a + ')(?![a-z0-9._+#-])');
    }
  }
  for (const [i, term] of terms.entries()) {
    // A protocol and a three-digit status must both occur in a candidate.
    if (!forRequest && statusNumber.test(term)) {
      const adjacent = [i - 1, i + 1].find(j => /^[a-z]{2,8}$/.test(terms[j] || ''));
      if (adjacent != null) codes.set(i, adjacent);
    }
    if (date.test(term) || model(term) || codes.has(i)) required.push(i);
    else if (phrases.has(term) || (words.includes(term) && nameLike(term) && !publication.test(term))) focus.push(i);
    if (product && phrases.has(term)) required.push(i);
  }
  const single = terms.length === 1;
  const latin = single && /^[a-z]{7,}$/.test(raw);
  // A year can qualify a topic, but cannot stand in for it.
  const topics = terms.flatMap((term, i) => recency.test(term) || date.test(term) ||
    /^(?:情報|ニュース|news|updates?|\d+[年月日]?)$/.test(term) ? [] : [i]);
  const recent = topics.length > 0 && terms.some(t => recency.test(t));
  return { terms, single, required, focus, phrases, comparison, codes, recent, topics, active: !single || !!(required.length || focus.length || latin) };
}

// Limit the ambiguous two-word hint to repeated consonant/vowel groups.
// Do not expand a dictionary of technical exceptions or infer a translation.
// Only the standard web projection uses this hint, never the outgoing query.
export function webIntent(query) {
  const intent = analyze(query);
  const { terms } = intent;
  // A short prefix may not trigger name detection. Require both kana
  // terms in one field, without imposing their order or guessing a reading.
  if (!intent.focus.length && /^[ァ-ヺー]{2} +[ァ-ヺー]{3,}$/u.test(normalize(query))) {
    return { ...intent, required: [0, 1], kanaPair: true };
  }
  if (terms.length !== 2 || !/^[A-Z]{4,} +[A-Z]{4,}$/.test(query.normalize('NFKC'))) return intent;
  if (!terms.every(word => /^(?:[^aeiou][aeiou]+){2,}$/.test(word))) return intent;
  const [a, b] = terms;
  const compare = '(?: +vs\\.? +| *と *)';
  const pair = '(?:' + a + '(?: +|[・-])?' + b + '|' + a + compare + b + '|' + b + compare + a + ')';
  // A separate quantity or calendar label is not a model revision.
  const amount = '\\d+(?:\\.\\d+)? *(?:ml|cl|dl|l|kg|mg|g|ミリリットル|リットル)(?![a-z0-9._+#-])';
  const calendar = '(?:\\d{4}年|\\d{4}[-/.](?:0?[1-9]|1[012])(?=[-/.]|\\b))';
  const revision = '(?!(?:' + amount + '|' + calendar + '))\\d';
  const namePair = new RegExp('(?<![\\p{sc=Latin}0-9._+#–−-])' + pair +
    '(?![\\p{sc=Latin}0-9_+#–−-]|\\.[a-z0-9]| +(?:' + revision + '|(?:pro|plus|max|mini|ultra)\\b))', 'u');
  return { ...intent, required: [0, 1], namePair };
}

// A complete reading in a different script is only a possible alias. Keep numbers,
// punctuation inside model names and partial syllables out of phonetic matching.
const syllables = new Map();
for (const [row, start] of [
  ['アイウエオ', ''], ['カキクケコ', 'k'], ['ガギグゲゴ', 'g'], ['サシスセソ', 's'], ['ザジズゼゾ', 'z'],
  ['タチツテト', 't'], ['ダヂヅデド', 'd'], ['ナニヌネノ', 'n'], ['ハヒフヘホ', 'h'], ['バビブベボ', 'b'],
  ['パピプペポ', 'p'], ['マミムメモ', 'm'], ['ヤ ユ ヨ', 'y'], ['ラリルレロ', 'r'], ['ワ   ヲ', 'w'],
]) {
  for (let i = 0; i < row.length; i++) if (row[i] !== ' ') syllables.set(row[i], start + 'aiueo'[i]);
}
for (const [c, sound] of Object.entries({ シ: 'shi', チ: 'chi', ツ: 'tsu', ジ: 'ji', フ: 'fu', ン: 'n' })) syllables.set(c, sound);

function reading(word) {
  let key = '';
  for (const c of word) {
    const part = syllables.get(c) || (/[a-z]/.test(c) && c.replace('l', 'r'));
    if (!part) return '';
    key += part;
  }
  return key;
}

// Only one long mark may stand for the preceding syllable's actual vowel.
// Keep short words, model suffixes and unrelated vowel changes distinct.
function longVowel(a, b) {
  if (!segmenter || a.length < 5 || a.length !== b.length || !katakana.test(a) || !katakana.test(b)) return false;
  let changed = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (changed || (a[i] !== 'ー' && b[i] !== 'ー')) return false;
    const vowel = syllables.get(a[i - 1])?.slice(-1);
    if (!vowel || 'アイウエオ'['aiueo'.indexOf(vowel)] !== (a[i] === 'ー' ? b[i] : a[i])) return false;
    changed = true;
  }
  // Do not use this weak alias for a word ICU recognizes in its entirety.
  return changed && [a, b].every(word => ![...segmenter.segment(word + word)].some(part => part.segment === word));
}

function nameForms(text, identifiersOnly = false) {
  const exact = new Set(), aliases = new Set(), readings = new Set();
  for (const [word] of text.matchAll(/(?<![\p{sc=Latin}0-9ぁ-ゖァ-ヺー+#-])[ぁ-ゖー]{3,}(?![\p{sc=Latin}0-9ぁ-ゖァ-ヺー+#-])/gu)) {
    exact.add(kana(word));
  }
  // Keep suffixes on longer identifiers. Spaces and middle dots can separate parts
  // of one name, but never bridge unrelated text or a punctuation boundary.
  const words = [...text.matchAll(/[\p{sc=Latin}0-9ァ-ヺー+#]+(?:[-._][\p{sc=Latin}0-9ァ-ヺー+#]+)*/gu)];
  for (let i = 0; i < words.length; i++) {
    let value = '';
    for (let j = i; j < Math.min(i + 3, words.length); j++) {
      if (j > i && !/^[\s・]+$/u.test(text.slice(words[j - 1].index + words[j - 1][0].length, words[j].index))) break;
      if (identifiersOnly && /\d$/.test(value) && /^\d/.test(words[j][0])) break;
      value += words[j][0];
      exact.add(value);
      if (model(value)) exact.add(modelKey(value));
      if (identifiersOnly) continue;
      const spelling = /^[a-z]{3,}(?:-[a-z]{3,}){1,2}$/.test(value) ? value.replace(/-/g, '') : value;
      exact.add(spelling);
      const key = reading(spelling);
      if (key.length >= 7 && /[a-z]{2}/.test(value)) aliases.add(key);
      if (key.length >= 7 && /[ァ-ヺ]/u.test(value)) readings.add(key);
    }
  }
  return { exact, aliases, readings };
}

const joined = (a, b) => (/[a-z0-9+#]/.test(a) && /[a-z0-9+#]/.test(b)) ||
  (/[ァ-ヺー]/u.test(a) && /[ァ-ヺー]/u.test(b)) || (/[ぁ-ゖー]/u.test(a) && /[ぁ-ゖー]/u.test(b));

export function hits(text, intent, title = false) {
  const { terms, single, focus } = intent;
  if (!text) return terms.map(() => 0);
  // Inputs are complete titles or complete, policy-approved passages.
  const visible = normalize(text);
  // Both parts must survive in the same projected field.
  if (intent.namePair) return Array(terms.length).fill(intent.namePair.test(visible) ? FULL : 0);
  const raw = dates(visible);
  // Ignore spacing but keep word boundaries, including the transition to a Japanese particle.
  const edges = new Set(), found = new Set();
  let compact = '';
  for (let i = 0; i < raw.length; i++) {
    if (/[\s・]/u.test(raw[i])) continue;
    if (!joined(raw[i - 1] || '', raw[i])) edges.add(compact.length);
    compact += raw[i];
  }
  compact = kana(compact);
  edges.add(compact.length);
  for (const start of edges) {
    for (const term of terms) {
      if (!compact.startsWith(term, start)) continue;
      const end = start + term.length;
      if (edges.has(end)) {
        found.add(term);
        continue;
      }
      // Two adjacent query terms can form a single name. Do not match inside a longer word.
      for (const next of terms) {
        if (term !== next && compact.startsWith(next, end) && edges.has(end + next.length)) found.add(term).add(next);
      }
    }
  }
  const { exact, aliases, readings } = nameForms(raw);
  const identifiers = terms.some(model) && /[–−]|\d[\s・]+\d/u.test(visible)
    ? nameForms(dates(modelText(visible)), true).exact : exact;
  return terms.map((term, i) => {
    if (date.test(term)) return raw.includes(' ' + term + ' ') ? FULL : 0;
    if (intent.codes.has(i)) {
      const protocol = terms[intent.codes.get(i)];
      // Bind a status to its protocol, not an unrelated count on the same page.
      // Both interpolated terms were restricted to ASCII letters or digits.
      const labels = raw.replace(/(?:\b(?:status|code|error|response)\b|ステータス|コード|エラー)/gu, ' ');
      const version = protocol + '(?:/\\d{1,2}(?:\\.\\d{1,2})?(?= |$))?';
      const code = term + '(?![._-][a-z0-9]|\\s*(?:件|個|人|回|円|results?\\b|items?\\b))';
      const pair = new RegExp('(?<![a-z0-9._-])(?:' + version + '[ :-]*(?:' + code + '|\\( *' + code +
        ' *\\))|' + code + '(?:[ :-]*|(?: +[a-z]{2,20}){1,5} +[-–—] +)' + version + ')(?![a-z0-9_-]|\\.[a-z0-9])');
      return pair.test(labels) ? FULL : 0;
    }
    if (model(term)) return identifiers.has(modelKey(term)) ? FULL : 0;
    if (single && /^[a-z]+$/.test(term)) return exact.has(term) ? FULL : 0;
    if (!focus.includes(i)) return found.has(term) ? FULL : 0;
    if (exact.has(term)) return FULL;
    if (title && intent.phrases.has(term) && intent.comparison?.test(raw) && raw.includes('比較')) return READING;
    if (!intent.required.includes(i) && intent.phrases.get(term)?.every(part => exact.has(part))) return READING;
    if (!single && terms.some(next => next !== term && (exact.has(next + term) || exact.has(term + next)))) return FULL;
    if (term.length >= 5 && ((/[ァ-ヺ]/u.test(term) && aliases.has(reading(term))) ||
        (/[a-z]/.test(term) && readings.has(reading(term))))) return READING;
    if (katakana.test(term)) for (const name of exact) if (longVowel(term, name)) return READING;
    if (title && !single) {
      for (const name of exact) {
        if (katakana.test(name) && !terms.includes(name) && name.length < term.length && name.length * 2 >= term.length &&
            name.replace(/ー/g, '').length >= 2 && (term.startsWith(name) || term.endsWith(name))) return 1;
      }
    }
    return 0;
  });
}

function supports({ required, focus, terms, codes, recent, topics, phrases }, best) {
  if (recent && !topics.some(i => best[i])) return false;
  if (required.some(i => best[i] !== FULL && !(phrases.has(terms[i]) && best[i] === READING))) return false;
  for (const i of codes.values()) if (best[i] !== FULL) return false;
  if (focus.length && !focus.some(i => best[i])) return false;
  if (required.some(i => date.test(terms[i])) && terms.length > required.length) {
    // The product name still supplies the subject of a dated query.
    return best.some((hit, i) => hit && (!required.includes(i) || phrases.has(terms[i])));
  }
  return true;
}

function timely(intent, row, year) {
  if (!intent.recent || intent.terms.some(term => /\d{4}/.test(term)) || !intent.topics.some(i => row.hits[i])) return 0;
  const title = normalize(row.label);
  const years = [...title.matchAll(/(?<![a-z\d])((?:19|20)\d\d)(?=年|[./-]\d{1,2}|\b)/gu)].map(m => Number(m[1]));
  const updated = /最新|速報|直近|新着|本日|今週|更新|\b(?:latest|recent|today|updated)\b/u.test(title);
  if (years.includes(year)) return updated ? 4 : 3;
  if (years.length) return years.includes(year - 1) ? 2 : 0;
  return updated ? 3 : 1;
}

function visibleHits(intent, item) {
  const title = item.title === new URL(item.url).hostname ? '' : item.title;
  const extra = hits(item.excerpt, intent, false);
  return hits(title, intent, true).map((value, i) => Math.max(value, extra[i]));
}

// Once a complete kana lead is visible, do not pad the shared list with
// matches on the publisher alone. Keep partial discovery when no lead exists.
export function focusedWebItems(intent, items) {
  if (items.length < 2) return items;
  const names = intent.focus.filter(i => katakana.test(intent.terms[i]));
  if (!names.length || names.length !== intent.focus.length) return items;
  const reviews = unofficial.test(items[0].title);
  const strong = items.filter(item => {
    const best = visibleHits(intent, item);
    return names.every(i => best[i] >= READING) ||
      (reviews && publication.test(item.title) && !unofficial.test(item.title) && names.some(i => best[i] === FULL));
  });
  return strong.length && strong.length < items.length ? strong : items;
}

export function matchesRequired(intent, item) {
  if (!intent.required.length && !intent.recent) return true;
  if (intent.kanaPair) {
    return hits(item.title, intent, true).every(hit => hit === FULL) ||
      hits(item.excerpt, intent).every(hit => hit === FULL);
  }
  if (!supports(intent, visibleHits(intent, item))) return false;
  if (!item.excerpt || item.title === new URL(item.url).hostname) return true;
  // A comparison in a snippet cannot turn a different model, date or status
  // in the title into the requested one. A neutral title is still eligible.
  const title = normalize(item.title);
  const main = hits(item.title, intent, true);
  if (intent.namePair && !main[0] && title.replace(/[ ・-]/gu, '').includes(intent.terms.join(''))) return false;
  for (const i of intent.required) {
    if (main[i] === FULL) continue;
    const term = intent.terms[i];
    if (date.test(term) && /\d{4}年\d+月\d+日/u.test(dates(title))) return false;
    if (model(term) && modelText(title).split(/[^a-z0-9-]+/).some(model)) return false;
    const stem = intent.codes.has(i) ? intent.terms[intent.codes.get(i)] : /^[a-z]+(?=\d)/.exec(modelKey(term))?.[0];
    if (stem && new RegExp('\\b' + stem + '[ -]?\\d').test(title)) return false;
  }
  return true;
}

// Only evaluate the final projection. In particular, a restricted snippet or a
// portion lost to the shared budget cannot change whether results are released.
export function weakOnly(intent, projected) {
  if (!projected?.length || !(intent.focus.length || intent.required.length)) return false;
  const candidates = projected.map(item => visibleHits(intent, item)).filter(best => supports(intent, best));
  // With two name-like terms, repeated matches for just one may all be the
  // publisher. Require a visible clue for both before passing any leads on.
  return !candidates.length || intent.focus.some(i => !candidates.some(best => best[i]));
}

export function rank(intent, rows, limit, remainingExcerpt, year) {
  const { terms } = intent;
  const distinct = intent.focus.length || intent.required.length;
  for (const row of rows) {
    row.hits = hits(row.label, intent, true);
    row.timely = timely(intent, row, year);
    row.home = Number(row.home && terms.every((term, i) => row.hits[i] === FULL || official.test(term)));
    row.release = Number(distinct && publication.test(row.label) && !unofficial.test(row.label) &&
      supports(intent, row.hits) && (!intent.focus.length || intent.focus.some(i => row.hits[i] >= READING)));
  }
  // Give more weight to distinctive terms. Repetitions in the same row count once.
  const weights = terms.map((_, i) => 1 / (1 + Math.max(FULL, rows.reduce((sum, row) => sum + row.hits[i], 0))));
  const ordered = [], usedLabels = new Set();
  let pickedPublication = false;
  while (rows.length && ordered.length < limit) {
    let hasExcerpt = false;
    for (const row of rows) {
      const excerpt = row.excerpt && ordered.length ? remainingExcerpt(row.item, ordered) : row.excerpt;
      const extra = excerpt ? hits(excerpt, intent, false) : [];
      // Only a stronger match than the title can change the order. Skip
      // repeated budget projections for snippets with no additional hits.
      if (!ordered.length && !extra.some((strength, i) => strength > row.hits[i])) row.excerpt = '';
      if (row.excerpt && excerpt) hasExcerpt = true;
      const best = row.hits.map((value, i) => Math.max(value, extra[i] || 0));
      const exact = best.filter(n => n === FULL).length;
      row.relevant = Number(supports(intent, best));
      row.duplicate = Number(row.relevant && usedLabels.has(row.label));
      row.multiple = exact >= 2 ? exact : 0;
      row.score = best.reduce((sum, strength, i) => sum + strength * weights[i], 0);
      row.inTitle = row.hits.filter(n => n === FULL).length;
    }
    // Keep the strongest lead. If it is not a publication, make room for a
    // matching announcement or manual before filling the list with reviews.
    const alternate = distinct && ordered.length === 1 && !pickedPublication;
    rows.sort((a, b) => b.relevant - a.relevant || b.timely - a.timely || b.home - a.home ||
      (alternate && b.release - a.release) || a.duplicate - b.duplicate || b.multiple - a.multiple ||
      b.score - a.score || b.inTitle - a.inTitle || b.release - a.release || a.index - b.index);
    if (!hasExcerpt && !distinct) break;
    if (rows[0].release) pickedPublication = true;
    if (distinct && rows[0].label) usedLabels.add(rows[0].label);
    ordered.push(rows.shift().item);
  }
  return ordered.concat(rows.map(row => row.item));
}
