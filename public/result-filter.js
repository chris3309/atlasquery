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

function tagMatches(tags, key, value) {
  return Object.entries(tags).some(([name, text]) =>
    foldText(name) === key && foldText(text).includes(value));
}

export function matchesResultFilter(item, terms, { name, tag }) {
  if (!terms.length) return true;
  const tags = item.tags || {};
  const summary = foldText(`${name(item)} ${tag(item)} ${item.type}/${item.id} ${item.type} ${item.id}`);
  return terms.every(term => {
    if (term.key != null) return tagMatches(tags, term.key, term.value);
    if (summary.includes(term.text)) return true;
    return Object.entries(tags).some(([key, value]) =>
      foldText(key).includes(term.text) || foldText(value).includes(term.text));
  });
}
