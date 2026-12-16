// Pure helpers behind the query editor: tokenizers for Overpass QL and SPARQL, bracket matching,
// line comments, indentation and the line an Overpass error points at. Every function takes plain
// strings and offsets so it can run in Node. An edit is { start, end, text, selectionStart, selectionEnd }:
// replace source.slice(start, end) with text, then select selectionStart..selectionEnd in the new source.

export const indentUnit = '  ';

const overpassStatements = new Set(['node', 'way', 'rel', 'relation', 'nwr', 'nw', 'nr', 'wr', 'area', 'derived', 'out',
  'is_in', 'timeline', 'local', 'make', 'convert', 'foreach', 'for', 'if', 'else', 'complete', 'retro', 'compare',
  'map_to_area', 'pivot', 'around', 'poly', 'user', 'uid', 'newer', 'changed']);
const overpassModifiers = new Set(['ids', 'skel', 'body', 'tags', 'meta', 'noids', 'geom', 'bb', 'center', 'qt', 'asc', 'count']);
const overpassSettings = /\[\s*(?:out|timeout|maxsize|bbox|date|diff|adiff)\s*:/iy;

const sparqlKeywords = new Set(['select', 'distinct', 'reduced', 'where', 'prefix', 'base', 'filter', 'optional', 'union',
  'minus', 'bind', 'values', 'limit', 'offset', 'order', 'by', 'group', 'having', 'as', 'asc', 'desc', 'service', 'graph',
  'not', 'exists', 'in', 'construct', 'ask', 'describe', 'from', 'named', 'undef', 'true', 'false']);
const sparqlFunctions = new Set(['count', 'sum', 'min', 'max', 'avg', 'sample', 'group_concat', 'str', 'lang', 'langmatches',
  'datatype', 'bound', 'iri', 'uri', 'bnode', 'rand', 'abs', 'ceil', 'floor', 'round', 'concat', 'strlen', 'ucase', 'lcase',
  'encode_for_uri', 'contains', 'strstarts', 'strends', 'strbefore', 'strafter', 'year', 'month', 'day', 'hours', 'minutes',
  'seconds', 'now', 'regex', 'replace', 'coalesce', 'if', 'substr', 'isiri', 'isuri', 'isblank', 'isliteral', 'isnumeric', 'sameterm']);

const brackets = { '(': ')', '[': ']', '{': '}' };
const closers = new Set(Object.values(brackets));

// Each rule is [type, sticky regex]. The first rule that matches at the current offset wins.
const overpassRules = [
  ['space', /\s+/y],
  ['comment', /\/\/[^\n]*/y],
  ['comment', /\/\*[\s\S]*?(?:\*\/|$)/y],
  ['string', /"(?:\\[^\n]|[^"\\\n])*"?/y],
  ['string', /'(?:\\[^\n]|[^'\\\n])*'?/y],
  ['macro', /\{\{[^{}\n]*\}\}/y],
  ['set', /\.[A-Za-z_]\w*/y],
  ['number', /\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/y],
  ['ident', /[A-Za-z_]\w*(?::[A-Za-z_]\w*)*/y],
  ['bracket', /[()[\]{}]/y],
  ['operator', /->|!=|!~|==|<=|>=|&&|\|\||<<|>>|::|[=~!<>:;,.+\-*/?|&]/y]
];

const sparqlRules = [
  ['space', /\s+/y],
  ['iri', /<[^<>"{}|^`\\\s]*>/y],
  ['comment', /#[^\n]*/y],
  ['string', /"""[\s\S]*?(?:"""|$)/y],
  ['string', /'''[\s\S]*?(?:'''|$)/y],
  ['string', /"(?:\\[^\n]|[^"\\\n])*"?/y],
  ['string', /'(?:\\[^\n]|[^'\\\n])*'?/y],
  ['variable', /[?$][A-Za-z0-9_]\w*/y],
  ['variable', /_:[A-Za-z0-9_][\w-]*/y],
  ['langtag', /@[A-Za-z]+(?:-[A-Za-z0-9]+)*/y],
  ['prefixed', /[A-Za-z_][\w-]*:(?:[\w%-]+(?:\.[\w%-]+)*)?/y],
  ['number', /\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/y],
  ['ident', /[A-Za-z_]\w*/y],
  ['bracket', /[()[\]{}]/y],
  ['operator', /\^\^|&&|\|\||!=|<=|>=|[=<>!+\-*/.;,|^?]/y]
];

function scan(source, rules, classify) {
  const tokens = [];
  let offset = 0;
  while (offset < source.length) {
    let token = null;
    for (const [type, pattern] of rules) {
      pattern.lastIndex = offset;
      const match = pattern.exec(source);
      if (match && match[0]) {
        token = { type, text: match[0], start: offset };
        break;
      }
    }
    token ??= { type: 'text', text: source[offset], start: offset };
    // classify may shorten a token's text; scanning resumes right after what it kept.
    tokens.push(classify ? classify(token, source) : token);
    offset += token.text.length;
  }
  return tokens;
}

function significant(token) {
  return token.type !== 'space' && token.type !== 'comment';
}

// Settings such as [out:json][timeout:25] come before the first statement, so a bracket that opens
// with a setting name is only read as one until the first semicolon.
export function tokenizeOverpass(source) {
  const text = String(source ?? '');
  let settingsAllowed = true;
  let setting = 0;
  let previous = null;
  return scan(text, overpassRules, token => {
    if (token.type === 'bracket') {
      if (token.text === '[' && settingsAllowed && !setting) {
        overpassSettings.lastIndex = token.start;
        if (overpassSettings.test(text)) setting = 1;
      } else if (setting) {
        if (token.text === '[' || token.text === '(') setting++;
        else if (token.text === ']' || token.text === ')') setting--;
      }
    } else if (token.type === 'operator' && token.text === ';' && !setting) {
      settingsAllowed = false;
    } else if (token.type === 'ident') {
      const word = token.text.toLowerCase();
      if (setting && previous?.text === '[') {
        // A setting name ends at its colon, which the scan otherwise reads as part of a key like addr:street.
        token.text = token.text.split(':')[0];
        token.type = 'setting';
      } else if (setting) token.type = 'setting-value';
      else if (overpassStatements.has(word)) token.type = 'keyword';
      else if (overpassModifiers.has(word)) token.type = 'modifier';
    } else if (token.type === 'number' && setting) {
      token.type = 'setting-value';
    } else if (token.type === 'operator' && token.text === '-' && previous && /^[(,:=]$/.test(previous.text)) {
      // A minus sign straight after "(", ",", ":" or "=" belongs to the number that follows, as in (-33.9,18.4).
      const next = /\d/.test(text[token.start + 1] ?? '');
      if (next) token.type = 'number';
    }
    if (significant(token)) previous = token;
    return token;
  });
}

export function tokenizeSparql(source) {
  return scan(String(source ?? ''), sparqlRules, token => {
    if (token.type === 'ident') {
      const word = token.text.toLowerCase();
      if (token.text === 'a' || sparqlKeywords.has(word)) token.type = 'keyword';
      else if (sparqlFunctions.has(word)) token.type = 'function';
    }
    return token;
  });
}

export function tokenize(source, language = 'overpass') {
  return language === 'sparql' ? tokenizeSparql(source) : tokenizeOverpass(source);
}

export function commentMarker(language = 'overpass') {
  return language === 'sparql' ? '#' : '//';
}

// Maps every bracket outside strings and comments to its partner's offset, or -1 when it has none.
export function bracketPairs(tokens) {
  const pairs = new Map();
  const stack = [];
  for (const token of tokens) {
    if (token.type !== 'bracket') continue;
    if (brackets[token.text]) {
      stack.push(token);
    } else if (stack.length && brackets[stack[stack.length - 1].text] === token.text) {
      const open = stack.pop();
      pairs.set(open.start, token.start);
      pairs.set(token.start, open.start);
    } else {
      pairs.set(token.start, -1);
    }
  }
  for (const open of stack) pairs.set(open.start, -1);
  return pairs;
}

// The bracket touching the caret, checking the character before it first, as most code editors do.
export function matchBracket(pairs, offset) {
  for (const at of [offset - 1, offset]) {
    if (!pairs.has(at)) continue;
    const partner = pairs.get(at);
    if (partner < 0) return { open: at, close: -1, matched: false };
    return { open: Math.min(at, partner), close: Math.max(at, partner), matched: true };
  }
  return null;
}

export function lineStarts(source) {
  const starts = [0];
  for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1)) starts.push(index + 1);
  return starts;
}

// Zero-based line of an offset, by binary search over lineStarts().
export function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function position(source, offset, starts = lineStarts(source)) {
  const line = lineOf(starts, offset);
  return { line, column: offset - starts[line] };
}

// The lines a selection covers. A selection that ends at the very start of a line leaves that line out.
function selectedLines(source, start, end) {
  const starts = lineStarts(source);
  const first = lineOf(starts, start);
  let last = lineOf(starts, end);
  if (last > first && end === starts[last]) last--;
  return { starts, first, last };
}

function lineEnd(source, starts, line) {
  return line + 1 < starts.length ? starts[line + 1] - 1 : source.length;
}

// Applies per-line changes ({ at, remove, insert }, sorted by offset) to the block of lines from
// `from` to `to` and moves the selection with the text around it.
function editLines(source, from, to, changes, selectionStart, selectionEnd) {
  let text = '';
  let cursor = from;
  for (const change of changes) {
    text += source.slice(cursor, change.at) + change.insert;
    cursor = change.at + change.remove;
  }
  text += source.slice(cursor, to);
  // Text inserted exactly at an offset goes before a caret but after the start of a selection.
  const map = (offset, before) => {
    let moved = offset;
    for (const change of changes) {
      if (change.at > offset || (change.at === offset && (before || change.remove))) break;
      const removed = Math.min(change.remove, offset - change.at);
      moved += change.insert.length - removed;
    }
    return moved;
  };
  const collapsed = selectionStart === selectionEnd;
  return { start: from, end: to, text, selectionStart: map(selectionStart, !collapsed), selectionEnd: map(selectionEnd, false) };
}

export function toggleLineComments(source, start, end, marker = '//') {
  const { starts, first, last } = selectedLines(source, start, end);
  const lines = [];
  for (let line = first; line <= last; line++) {
    const from = starts[line];
    const content = source.slice(from, lineEnd(source, starts, line));
    lines.push({ from, content, indent: content.match(/^[ \t]*/)[0].length });
  }
  const filled = lines.filter(line => line.content.trim());
  const from = starts[first];
  const to = lineEnd(source, starts, last);
  if (!filled.length) {
    const at = lines[0].from + lines[0].indent;
    return editLines(source, from, to, [{ at, remove: 0, insert: marker + ' ' }], start, end);
  }
  const commented = filled.every(line => line.content.slice(line.indent).startsWith(marker));
  let changes;
  if (commented) {
    changes = filled.map(line => {
      const rest = line.content.slice(line.indent + marker.length);
      return { at: line.from + line.indent, remove: marker.length + (rest.startsWith(' ') ? 1 : 0), insert: '' };
    });
  } else {
    const column = Math.min(...filled.map(line => line.indent));
    changes = filled.map(line => ({ at: line.from + column, remove: 0, insert: marker + ' ' }));
  }
  return editLines(source, from, to, changes, start, end);
}

export function indentLines(source, start, end) {
  const { starts, first, last } = selectedLines(source, start, end);
  const changes = [];
  for (let line = first; line <= last; line++) {
    if (source.slice(starts[line], lineEnd(source, starts, line)).trim()) changes.push({ at: starts[line], remove: 0, insert: indentUnit });
  }
  return editLines(source, starts[first], lineEnd(source, starts, last), changes, start, end);
}

export function outdentLines(source, start, end) {
  const { starts, first, last } = selectedLines(source, start, end);
  const changes = [];
  for (let line = first; line <= last; line++) {
    const lead = source.slice(starts[line], lineEnd(source, starts, line)).match(/^(?:\t| {1,2})?/)[0];
    if (lead) changes.push({ at: starts[line], remove: lead.length, insert: '' });
  }
  return editLines(source, starts[first], lineEnd(source, starts, last), changes, start, end);
}

// Tab: two spaces at the caret, or an indent for every line when the selection crosses a line break.
export function tabEdit(source, start, end, outdent = false) {
  if (outdent) return outdentLines(source, start, end);
  if (source.slice(start, end).includes('\n')) return indentLines(source, start, end);
  return { start, end, text: indentUnit, selectionStart: start + indentUnit.length, selectionEnd: start + indentUnit.length };
}

// Enter keeps the current line's indent and adds a level after an opening bracket. Between a pair of
// brackets, as in "(|)", the closing bracket moves to its own line under the opening one.
export function newlineEdit(source, start, end) {
  const starts = lineStarts(source);
  const line = lineOf(starts, start);
  const indent = source.slice(starts[line], start).match(/^[ \t]*/)[0];
  const before = source.slice(starts[line], start).trimEnd().slice(-1);
  const [gap, after] = source.slice(end).match(/^[ \t]*(.?)/);
  const opens = Boolean(brackets[before]);
  if (opens && after === brackets[before]) {
    const text = '\n' + indent + indentUnit + '\n' + indent;
    const caret = start + 1 + indent.length + indentUnit.length;
    return { start, end: end + gap.length - after.length, text, selectionStart: caret, selectionEnd: caret };
  }
  const text = '\n' + indent + (opens ? indentUnit : '');
  return { start, end, text, selectionStart: start + text.length, selectionEnd: start + text.length };
}

// Trims the parts of an edit that leave the text unchanged, so undo restores only what changed.
export function shrinkEdit(source, edit) {
  const old = source.slice(edit.start, edit.end);
  let head = 0;
  while (head < old.length && head < edit.text.length && old[head] === edit.text[head]) head++;
  let tail = 0;
  while (tail < old.length - head && tail < edit.text.length - head &&
    old[old.length - 1 - tail] === edit.text[edit.text.length - 1 - tail]) tail++;
  return { ...edit, start: edit.start + head, end: edit.end - tail, text: edit.text.slice(head, edit.text.length - tail) };
}

export function applyEdit(source, edit) {
  return source.slice(0, edit.start) + edit.text + source.slice(edit.end);
}

// Overpass reports parse errors as "line 3: parse error: ...". The app trims the query before sending
// it, so blank lines at the top shift the count. Lines past the editor's text (such as the clue
// ranking blocks the app appends) give null.
export function overpassErrorLine(message, source) {
  const match = String(message ?? '').match(/\bline\s+(\d+)\s*:/i);
  if (!match) return null;
  const text = String(source ?? '');
  const leading = text.match(/^\s*/)[0];
  const line = Number(match[1]) + (leading.match(/\n/g)?.length ?? 0);
  const count = lineStarts(text).length;
  return line >= 1 && line <= count ? line : null;
}
