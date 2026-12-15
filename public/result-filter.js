// Filters the results table. Every term must match, case is ignored, and quotes keep a phrase together.
// A plain term matches the name, main tag, element type and id, or any tag key or value.
// key=text matches a tag with that key whose value contains the text, key="two words" keeps a phrase,
// and key=* matches any value.

const termPattern = /([^\s="]+)="([^"]*)"?|"([^"]*)"?|(\S+)/g;

export function parseResultFilter(text) {
  const terms = [];
  for (const [, quotedKey, quotedValue, phrase, word] of String(text ?? '').matchAll(termPattern)) {
    if (quotedKey != null) {
      terms.push({ key: quotedKey.toLocaleLowerCase(), value: quotedValue.trim().toLocaleLowerCase() });
      continue;
    }
    const term = (phrase ?? word).trim().toLocaleLowerCase();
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
    name.toLocaleLowerCase() === key && String(text).toLocaleLowerCase().includes(value));
}

export function matchesResultFilter(item, terms, { name, tag }) {
  if (!terms.length) return true;
  const tags = item.tags || {};
  const summary = `${name(item)} ${tag(item)} ${item.type}/${item.id} ${item.type} ${item.id}`.toLocaleLowerCase();
  return terms.every(term => {
    if (term.key != null) return tagMatches(tags, term.key, term.value);
    if (summary.includes(term.text)) return true;
    return Object.entries(tags).some(([key, value]) =>
      key.toLocaleLowerCase().includes(term.text) || String(value).toLocaleLowerCase().includes(term.text));
  });
}
