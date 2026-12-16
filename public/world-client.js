// Reads the app server's answer to a whole world search and words the status line for it.

export async function readWorldReply(response) {
  let data = null;
  try {
    data = await response.json();
  } catch {
    // A page from a proxy rather than the app's own JSON.
  }
  if (!response.ok || !Array.isArray(data?.elements)) {
    const fallback = `Whole world search failed (HTTP ${response.status}). Map view search still works.`;
    throw new Error(typeof data?.error === 'string' && data.error ? data.error : fallback);
  }
  const scores = new Map(Object.entries(data.scores ?? {}).filter(([key, value]) =>
    /^(node|way|relation)\/\d+$/.test(key) && Number.isFinite(value)));
  return {
    elements: data.elements,
    scores,
    truncated: data.truncated === true,
    tagsMissing: data.tagsMissing === true,
    limit: Number.isInteger(data.limit) ? data.limit : null
  };
}

export function describeWorldRun({ elements, scores, truncated, tagsMissing, limit }, matches) {
  const counting = elements.length === 1 && elements[0].type === 'count';
  const parts = [];
  if (counting) {
    parts.push(`QLever counted ${matches.toLocaleString()} ${matches === 1 ? 'match' : 'matches'} worldwide.`);
  } else if (truncated) {
    const shown = (limit ?? elements.length).toLocaleString();
    parts.push(`QLever found more than ${shown} matches worldwide, so only ${scores.size ? `the ${shown} that fit the clues best are` : `the first ${shown} are`} shown. Add clues or narrower tags to cut the list down.`);
  } else if (matches === 0) {
    parts.push('Nothing in OpenStreetMap matches these clues anywhere. Loosen a distance or a tag and try again.');
  } else {
    parts.push(`QLever found ${matches.toLocaleString()} ${matches === 1 ? 'match' : 'matches'} worldwide.`);
  }
  if (tagsMissing) parts.push('QLever didn’t return their tags, so names and tags are missing.');
  parts.push('Its copy of OpenStreetMap is refreshed about weekly.');
  return { message: parts.join(' '), error: false };
}
