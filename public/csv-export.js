const formulaStart = /^[=+\-@\t\r]/;

// Quotes a value for RFC 4180 CSV. Text that a spreadsheet would read as a
// formula gets a leading apostrophe, because OSM tag values come from anyone.
export function csvCell(value) {
  if (value == null) return '';
  let text = String(value);
  if (typeof value === 'string' && formulaStart.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function osmUrl(item) {
  return /^(node|way|relation)$/.test(item.type) && Number.isInteger(item.id) && item.id > 0
    ? `https://www.openstreetmap.org/${item.type}/${item.id}`
    : '';
}

// Builds a CSV of result records in table order. Records without an OSM id,
// such as count summaries, are left out. Coordinates are blank when a record
// has no location.
export function resultsToCsv(items, { name, tag, coordinates, scores = new Map() }) {
  const withScores = scores.size > 0;
  const header = ['name', 'osm_type', 'osm_id', 'main_tag', 'latitude', 'longitude'];
  if (withScores) header.push('clue_fit');
  header.push('osm_url', 'tags');
  const lines = [header.join(',')];
  for (const item of items) {
    if (item.id == null) continue;
    const point = coordinates(item);
    const row = [
      name(item),
      item.type,
      item.id,
      tag(item) === '—' ? '' : tag(item),
      point ? Number(point[0].toFixed(7)) : '',
      point ? Number(point[1].toFixed(7)) : ''
    ];
    if (withScores) {
      const score = scores.get(`${item.type}/${item.id}`);
      row.push(score == null ? '' : Math.round(score));
    }
    row.push(osmUrl(item), item.tags ? JSON.stringify(item.tags) : '');
    lines.push(row.map(csvCell).join(','));
  }
  return { csv: lines.join('\r\n') + '\r\n', count: lines.length - 1 };
}
