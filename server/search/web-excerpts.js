// Rank and share only the fields the common projection accepts. Keep the
// original rows intact for the local search screen.
import { webIntent, hits, matchesRequired, focusedWebItems } from './relevance.js';
import { sentenceParts, webExcerpt } from './web.js';

const guarded = /[\p{N}]|[一二三四五六七八九十〇]+[年月日時]|ない|なく|ません|なかった|せず|禁止|不可|中止|延期|未定|訂正|対象外|除く|以外|ただし|しかし|\b(?:no|not|never|without|except|but|unless|cancelled|canceled)\b|n['’]t\b/iu;
const lengthOf = text => Array.from(text).length;

// The full field has passed the source policy and safety checks.
// Keep one contiguous passage, never splice sentences or truncate a fact.
function passage(intent, item) {
  const text = item.excerpt;
  const matches = hits(text, intent);
  const main = hits(item.title === new URL(item.url).hostname ? '' : item.title, intent, true);
  const relevant = matches.some((strength, i) => strength > main[i]);
  const parts = sentenceParts(text);
  let short = text;
  if (parts.length > 1) {
    const facts = parts.filter(({ segment, qualified }) => qualified || guarded.test(segment));
    const anchors = [...facts];
    if (matches.some(Boolean)) {
      const missing = new Set(matches.flatMap((strength, i) => strength ? [i] : []));
      // Prefer a sentence already needed for a date or qualification when
      // the same term also appears in repetitive introductions.
      for (const part of [...facts, ...parts]) {
        const strengths = hits(part.segment, intent);
        if ([...missing].some(i => strengths[i] === matches[i])) anchors.push(part);
        for (const i of missing) if (strengths[i] === matches[i]) missing.delete(i);
        if (!missing.size) break;
      }
    }
    anchors.sort((a, b) => a.index - b.index);
    const first = anchors[0] || parts[0], last = anchors.at(-1) || first;
    const window = text.slice(first.index, last.index + last.segment.length).trim();
    // A cut must not create a new match or change a match's strength.
    if (window !== item.title && /\p{L}/u.test(window) && webExcerpt(window) === window &&
        hits(window, intent).every((value, i) => value === matches[i])) short = window;
  }
  const repeated = parts.length > 1 && new Set(parts.map(part => part.segment.trim())).size < parts.length;
  return { short, relevant, repeated };
}

export function projectWeb(plan, result, project, maxItems) {
  const intent = webIntent(plan.query || plan.args.q || '');
  const output = allocate(intent, plan, result, project, maxItems);
  if (!output.items) return output;
  const items = focusedWebItems(intent, output.items);
  return items === output.items ? output : Object.freeze({ ...output, items: Object.freeze(items) });
}

function allocate(intent, plan, result, project, maxItems) {
  const preview = items => project(plan, { ...result, items });
  if (!intent.required.length && !intent.recent && !result.items.some(row => row.excerpt)) return preview(result.items);
  const accepted = [], optional = [], expand = [], seen = new Set();
  let excluded = false;
  // Reuse the actual projection for both safety and budget checks. Reject any
  // trial for which that projection drops a source or cuts a passage again.
  let output;
  const fit = () => {
    const attempt = preview(accepted);
    if (attempt.items?.length !== accepted.length || attempt.items.some((item, i) =>
      item.url !== accepted[i].url || (item.excerpt || '') !== accepted[i].excerpt)) return false;
    output = attempt;
    return true;
  };
  for (const row of result.items) {
    if (seen.has(row.url)) continue;
    const checked = !row.excerpt || webExcerpt(row.excerpt) === row.excerpt;
    let single = preview(checked ? [row] : [{ ...row, excerpt: '' }]);
    const clipped = single.items?.[0]?.excerpt;
    if ((!single.items && row.excerpt) || (clipped && webExcerpt(clipped) !== clipped)) {
      single = preview([{ ...row, excerpt: '' }]);
    }
    const item = single.items?.[0];
    if (!item || item.url !== row.url) continue;
    if (!matchesRequired(intent, item)) {
      excluded = true;
      continue;
    }
    if (result.items.length === 1) {
      return item.excerpt === item.title ? preview([{ ...row, excerpt: '' }]) : single;
    }
    const text = item.excerpt && item.excerpt !== item.title ? item.excerpt : '';
    const { short, relevant, repeated } = text ? passage(intent, item) : { short: '' };
    // Preserve matches that could affect rank before adding lower-ranked rows.
    const entry = { ...row, excerpt: relevant ? short : '' };
    accepted.push(entry);
    if (!fit()) {
      entry.excerpt = '';
      if (!relevant || !matchesRequired(intent, { ...item, excerpt: '' }) || !fit()) {
        accepted.pop();
        continue;
      }
    }
    seen.add(row.url);
    if (short && !entry.excerpt) optional.push({ entry, value: short });
    if (text !== short && !repeated) expand.push({ entry, value: text });
    if (accepted.length === maxItems) break;
  }
  // Offer every source a complete passage before spending spare room on
  // more context. Smaller additions go first, with index order breaking ties.
  const cost = choice => lengthOf(choice.value) - lengthOf(choice.entry.excerpt);
  for (const choices of [optional, expand]) {
    choices.sort((a, b) => cost(a) - cost(b));
    for (const { entry, value } of choices) {
      const previous = entry.excerpt;
      entry.excerpt = value;
      if (!fit()) entry.excerpt = previous;
    }
  }
  if (output) return output;
  const failure = preview(excluded ? [] : result.items);
  return failure.items ? preview([]) : failure;
}
