// Sorting for the results table. A header cycles through ascending, descending and back to the
// default order, which is the order the results arrived in (clue fit or time machine change first).
// Values compare naturally: numbers by size, text by the locale with digits read as numbers
// ("Gate 9" before "Gate 10") and case and accents ignored. Blank values always come last.

const directions = ['ascending', 'descending'];

// The state after a header press: a new column starts ascending, then descending, then the default order.
export function nextSort(state, key) {
  if (!state || state.key !== key) return { key, direction: 'ascending' };
  return state.direction === 'ascending' ? { key, direction: 'descending' } : null;
}

// The aria-sort value for a column header.
export function ariaSort(state, key) {
  return state?.key === key && directions.includes(state.direction) ? state.direction : 'none';
}

export function isBlank(value) {
  if (value == null) return true;
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.length === 0 || value.every(isBlank);
  return String(value).trim() === '';
}

// Compares two values that are not blank. Numbers come before text when the two are mixed,
// and arrays (such as a latitude and longitude) compare item by item.
export function createNaturalCompare(locale) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const compare = (a, b) => {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let index = 0; index < Math.max(a.length, b.length); index++) {
        const left = a[index];
        const right = b[index];
        if (isBlank(left) || isBlank(right)) {
          if (isBlank(left) !== isBlank(right)) return isBlank(left) ? 1 : -1;
          continue;
        }
        const order = compare(left, right);
        if (order) return order;
      }
      return 0;
    }
    const aNumber = typeof a === 'number';
    const bNumber = typeof b === 'number';
    if (aNumber && bNumber) return a === b ? 0 : a < b ? -1 : 1;
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return collator.compare(String(a).trim(), String(b).trim());
  };
  return compare;
}

// Returns the items in the order the table shows them. columns maps a column key to a function that
// reads the item's value for it. With no state, or a column that isn't available, the items keep their
// default order. Equal values keep their default order too, in either direction.
export function sortRows(items, state, columns, { locale } = {}) {
  const read = state && directions.includes(state.direction) ? columns?.[state.key] : null;
  if (typeof read !== 'function') return [...items];
  const compare = createNaturalCompare(locale);
  const sign = state.direction === 'descending' ? -1 : 1;
  return items
    .map((item, index) => {
      const value = read(item);
      return { item, index, value, blank: isBlank(value) };
    })
    .sort((a, b) => {
      if (a.blank !== b.blank) return a.blank ? 1 : -1;
      const order = a.blank ? 0 : sign * compare(a.value, b.value);
      return order || a.index - b.index;
    })
    .map(entry => entry.item);
}

// Says how many results the filter leaves, such as "42 of 310 shown", or nothing when it hides none.
export function shownSummary(shown, total, locale) {
  if (!(total > 0) || shown >= total) return '';
  return `${shown.toLocaleString(locale)} of ${total.toLocaleString(locale)} shown`;
}
