// Filters the results table. Every term must match, case and accents are ignored, and quotes keep a phrase together.
// A plain term matches the name, main tag, element type and id, or any tag key or value.
// key=text matches a tag with that key whose value contains the text, key="two words" keeps a phrase,
// and key=* matches any value.

// Letters that Unicode keeps whole instead of splitting into a base letter and an accent, spelled the way
// people type them without the special letter, so "lodz" finds "Łódź" and "strasse" finds "Straße".
const letterFolds = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', ħ: 'h', ı: 'i', ŧ: 't', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th' };
const letterPattern = new RegExp(`[${Object.keys(letterFolds).join('')}]`, 'g');

// Case and accents are ignored on both sides, so "cafe" finds "Café" and "café" finds "Cafe".
export function foldText(text) {
  return String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase()
    .replace(letterPattern, letter => letterFolds[letter]);
}

const termPattern = /([^\s="]+)="([^"]*)"?|"([^"]*)"?|(\S+)/g;

export function parseResultFilter(text) {
  const terms = [];
  for (const [, quotedKey, quotedValue, phrase, word] of String(text ?? '').matchAll(termPattern)) {
    if (quotedKey != null) {
      terms.push({ key: foldText(quotedKey), value: foldText(quotedValue.trim()) });
      continue;
    }
    const term = foldText((phrase ?? word).trim());
    if (!term) continue;
    const split = phrase == null ? term.indexOf('=') : -1;
    if (split > 0) {
      const value = term.slice(split + 1);
      terms.push({ key: term.slice(0, split), value: value === '*' ? '' : value });
    } else {
      terms.push({ text: term });
    }
  }
  return terms;
}

// The folded text one result is searched by: its summary (name, main tag, element type and id) and
// each tag key and value. Folding is the slow part of filtering, so it is done once per result.
function searchText(item, { name, tag }) {
  const entries = Object.entries(item.tags || {});
  return {
    summary: foldText(`${name(item)} ${tag(item)} ${item.type}/${item.id} ${item.type} ${item.id}`),
    keys: entries.map(([key]) => foldText(key)),
    values: entries.map(([, value]) => foldText(value))
  };
}

function textMatches({ summary, keys, values }, term) {
  if (term.key != null) return keys.some((key, index) => key === term.key && values[index].includes(term.value));
  return summary.includes(term.text) || keys.some(key => key.includes(term.text)) || values.some(value => value.includes(term.text));
}

export function matchesResultFilter(item, terms, options) {
  if (!terms.length) return true;
  const text = searchText(item, options);
  return terms.every(term => textMatches(text, term));
}

// A filter that remembers each result's folded text, so typing in the filter box only compares text
// instead of folding every tag of every result again on each keystroke. Results are remembered by
// object until they are dropped, so a new query's results are folded afresh. The name and tag
// functions must depend only on the result itself.
export function createResultFilter(options) {
  const folded = new WeakMap();
  return (item, terms) => {
    if (!terms.length) return true;
    let text = folded.get(item);
    if (!text) {
      text = searchText(item, options);
      folded.set(item, text);
    }
    return terms.every(term => textMatches(text, term));
  };
}
