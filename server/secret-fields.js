// Logs can contain fragments of JSON inside other strings. Match the field name
// and separator once, then advance past the whole value before searching again.
const NAME = /(?:password(?:[_-]?hash)?|passwd|passphrase|passcode|db[_-]?pass|pwd|secret|token|credential|(?:api|private|access|secret|signing|auth|master|encryption|service)[_-]?key|authorization|cookie|jwt)/;
export const SECRET_FIELD_NAME = new RegExp(NAME.source + '$', 'i');
const SEPARATOR = /(\\*["'\x60])?(?:\s|\\+[nrt])*([:=])(?:\s|\\+[nrt])*/;
const fieldPattern = name => new RegExp('(' + name.source + ')' + SEPARATOR.source, 'gi');
const FIELD = fieldPattern(NAME);
// Trace session IDs are structural. Only treat them as secrets in proxy traffic.
const PROXY = fieldPattern(/(?:session(?:[_-]?id)?|auth)/);
const ORG = fieldPattern(/(?:organization|org[_-]?(?:id|name))/);
const CODE = fieldPattern(/\b(?=\w*(?:key|token|secret|password|passwd))\w+/);
const MARKER = /^(?:<SECRET_(?:ENV|PASSWORD|API_KEY|TOKEN|COOKIE|AUTH_HEADER|PRIVATE_KEY|HIGH_ENTROPY)_\d+>|\[(?:REDACTED(?:_(?:PASSWORD|API_KEY|TOKEN|SECRET|COOKIE|MAX_DEPTH))?|SECRET)\])$/i;
export const isSecretPlaceholder = value => MARKER.test(value);

// Decode ASCII syntax for matching only. Map replacements back to the original
// spans so unrelated escape sequences and nested JSON remain byte-for-byte intact.
function scanText(input) {
  if (!input.includes('\\u00')) return { text: input, offset: i => i };
  const positions = new Map();
  const parts = [];
  let cursor = 0;
  let removed = 0;
  for (const m of input.matchAll(/\\u00(0[9a-dA-D]|[2-7][\da-fA-F])/g)) {
    let start = m.index;
    while (start > cursor && input[start - 1] === '\\') start--;
    parts.push(input.slice(cursor, start), String.fromCharCode(parseInt(m[1], 16)));
    cursor = m.index + m[0].length;
    positions.set(start - removed, cursor - start - 1);
    removed += cursor - start - 1;
  }
  parts.push(input.slice(cursor));
  // The scanner emits non-overlapping spans in ascending order.
  const iter = positions.entries();
  let next = iter.next();
  let delta = 0;
  const offset = i => {
    while (!next.done && next.value[0] < i) {
      delta += next.value[1];
      next = iter.next();
    }
    return i + delta;
  };
  return { text: parts.join(''), positions, offset };
}

function quotedSpan(text, start, positions) {
  let pos = start;
  while (text[pos] === '\\') pos++;
  const quote = text[pos];
  if (quote !== '"' && quote !== "'" && quote !== '\x60') return null;
  const escapes = pos - start;
  const delimiter = text.slice(start, pos + 1);
  // Decoded delimiters must have the same original escape width.
  const sameWidth = i => positions?.get(i) === positions?.get(pos);
  const tripleAt = i => text.startsWith(delimiter.repeat(2), i + 1)
    && sameWidth(i + delimiter.length) && sameWidth(i + delimiter.length * 2);
  const triple = tripleAt(pos);
  const width = triple ? 3 * delimiter.length : delimiter.length;
  const from = start + width;
  let slashes = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      slashes++;
      continue;
    }
    // JSON doubles backslashes but adds a slash only to double quotes.
    // A slash run before an inner apostrophe/backtick is ambiguous: keep
    // scanning rather than exposing the remainder of a serialized value.
    const closes = quote === '"' ? slashes % (2 * (escapes + 1)) === escapes : slashes === escapes;
    if (text[i] === quote && closes && sameWidth(i) && (!triple || tripleAt(i))) {
      const end = i - escapes;
      return { from, end, next: end + width };
    }
    slashes = 0;
  }
  // Truncated or ambiguous input: redact to the end.
  return { from, end: text.length, next: text.length };
}

const BARE_END = /[\s"'\x60,;)}\]]/;
function bareEnd(text, start, inArray = false) {
  let i = start;
  let bracket = text[start] === '[';
  while (i < text.length) {
    if (bracket && text[i] === ']') bracket = false;
    // Inside an array the closing parenthesis belongs to a call such as getPwd().
    else if (BARE_END.test(text[i]) && !(inArray && text[i] === ')')) break;
    if (text[i] === '\\') {
      let j = i + 1;
      while (text[j] === '\\') j++;
      if (/^[nrt"'\x60]$/.test(text[j])) break;
      i = j;
    } else i++;
  }
  return i;
}

// Sticky matches inspect the original string at the current offset. A quote
// before another cookie pair is not the end of the serialized header.
const COOKIE_END = /[ \t]*(?:$|[\r\n]|\\+[nrt]|\\*"(?=[ \t]*(?:$|[,}\]\r\n]|\\+[nrt])))/y;

// Distinguish array literals from bare bracketed tokens such as [secret]tail.
// A property reference or function call can precede the first comma in code.
const ARRAY_START = /\[(?:\s|\\+[nrt])*(?=[\[\]{"'\x60\d+-]|\\+["'\x60]|(?:true|false|null|undefined)\b|[^\s,;\[\]{}"'\x60\\]+(?:\s|\\+[nrt])*,)/y;
const ARRAY_SPACE = /(?:[\s,]|\\+[nrt])+/y;

// Walk nested arrays iteratively. Object members have their own field names,
// so pass those spans back through the normal field scanner.
function arrayParts(text, scanner, positions) {
  const start = scanner.lastIndex;
  const parts = [];
  let arrays = 1;
  let objects = 0;
  let objectStart;
  let i = start + 1;
  while (i < text.length && arrays) {
    ARRAY_SPACE.lastIndex = i;
    if (ARRAY_SPACE.test(text)) {
      i = ARRAY_SPACE.lastIndex;
      continue;
    }
    const span = quotedSpan(text, i, positions);
    if (span) {
      if (!objects) parts.push(span);
      i = span.next;
    } else if (text[i] === '\\') {
      // Avoid rescanning a long slash run on malformed input.
      while (text[i] === '\\') i++;
    } else if (text[i] === '{') {
      if (objects === 0) objectStart = i;
      objects++;
      i++;
    } else if (objects) {
      if (text[i] === '}') objects--;
      i++;
      if (objects === 0) parts.push({ from: objectStart, end: i, object: true });
    } else if (text[i] === '[') {
      arrays++;
      i++;
    } else if (text[i] === ']') {
      arrays--;
      i++;
    } else {
      const end = bareEnd(text, i, true);
      if (end > i) parts.push({ from: i, end, bare: true });
      i = Math.max(i + 1, end);
    }
  }
  if (objects) parts.push({ from: objectStart, end: i, object: true });
  // Commit the spans only after checking the boundary of the outer array.
  // A suffix makes the bracketed prefix and the suffix one credential.
  if (i < text.length && !BARE_END.test(text[i]) && text[i] !== '\\') {
    scanner.lastIndex = bareEnd(text, i);
    return [{ from: start, end: scanner.lastIndex, bare: true }];
  }
  scanner.lastIndex = i;
  return parts;
}

const EMPTY_LITERAL = /^(?:null|false|true|undefined)$/;

function* secretFields(input, pattern = FIELD, depth = 0) {
  const { text, positions, offset } = scanText(input);
  const re = new RegExp(pattern);
  let match;
  while ((match = re.exec(text))) {
    const [, name, keyQuote, separator] = match;
    let start = re.lastIndex;
    if (start === text.length || text[start] === '{') continue;
    const cookie = !keyQuote && /^cookie$/i.test(name) && separator === ':';
    ARRAY_START.lastIndex = start;
    if (!cookie && pattern !== CODE && ARRAY_START.test(text)) {
      for (const { from, end, object, bare } of arrayParts(text, re, positions)) {
        const value = text.slice(from, end);
        if (!value || isSecretPlaceholder(value) || (bare && EMPTY_LITERAL.test(value))) continue;
        const left = offset(from);
        const right = offset(end);
        if (object && depth < 16) {
          for (const field of secretFields(input.slice(left, right), pattern, depth + 1)) {
            yield { ...field, start: left + field.start, end: left + field.end };
          }
        } else {
          // Fail closed on excessive alternation between arrays and objects.
          yield { start: left, end: right, value, wrap: bare || object ? keyQuote || '"' : '' };
        }
      }
      continue;
    }
    if (!keyQuote && /^(?:authorization|token)$/i.test(name)) {
      const scheme = /^(?:Basic|Bearer|Token|Digest|Negotiate|NTLM|ApiKey)[ \t]+/i.exec(text.slice(start, start + 64));
      if (scheme) start += scheme[0].length;
    }
    const span = cookie ? null : quotedSpan(text, start, positions);
    if (pattern === CODE && !span) continue;
    const from = span?.from ?? start;
    let end = span?.end ?? bareEnd(text, start);
    let next = span?.next ?? end;
    if (cookie) {
      // Cookie headers may contain quoted values followed by more pairs.
      // Accept an isolated marker at a serialized line or string boundary.
      COOKIE_END.lastIndex = end;
      if (isSecretPlaceholder(text.slice(start, end)) && COOKIE_END.test(text)) continue;
      end = start;
      while (end < text.length && !/[\r\n]/.test(text[end])) end++;
      next = end;
    }
    // A previous partial redaction may have left a suffix after the quote.
    if (span && next < text.length && !BARE_END.test(text[next]) && text[next] !== '\\') {
      const tail = bareEnd(text, next);
      if (tail > next) end = next = tail;
    }
    re.lastIndex = next;
    const value = text.slice(from, end);
    if (!value || isSecretPlaceholder(value) || (pattern === ORG && value === '[org]')) continue;
    if (!span && EMPTY_LITERAL.test(value)) continue;
    if (!span && !keyQuote && separator === ':' && value === 'string' && /^token$/i.test(name)) continue;
    // A JSON numeric value needs quotes around its string replacement.
    const wrap = !span && keyQuote && separator === ':' ? keyQuote : '';
    yield { start: offset(from), end: offset(end), value, wrap };
  }
}

export function hasSecretField(text) {
  return !secretFields(text).next().done;
}

function redactFields(text, pattern, replace) {
  let out = '';
  let cursor = 0;
  for (const { start, end, value, wrap } of secretFields(text, pattern)) {
    out += text.slice(cursor, start) + wrap + replace(value) + wrap;
    cursor = end;
  }
  return cursor ? out + text.slice(cursor) : text;
}

export function redactSecretFields(text, replace = () => '[secret]') {
  return redactFields(text, FIELD, replace);
}

export function redactCodeFields(text) {
  return redactFields(text, CODE, value => value.length >= 6 ? '[secret]' : value);
}

export function redactProxyFields(text) {
  return redactFields(text, PROXY, () => '[REDACTED]');
}

export function redactOrgFields(text) {
  return redactFields(text, ORG, () => '[org]');
}
