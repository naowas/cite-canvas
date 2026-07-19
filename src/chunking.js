function normalizeText(text) {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function findBoundary(text, idealEnd, minimumEnd) {
  const candidates = ['\n\n', '. ', '? ', '! ', '; ', ', ', ' '];
  for (const marker of candidates) {
    const index = text.lastIndexOf(marker, idealEnd);
    if (index >= minimumEnd) return index + marker.length;
  }
  return idealEnd;
}

function chunkPage(text, pageNumber, chunkSize, overlap) {
  const normalized = normalizeText(text);
  if (normalized.length < 40) return [];

  const chunks = [];
  let start = 0;
  while (start < normalized.length) {
    const idealEnd = Math.min(start + chunkSize, normalized.length);
    const end = idealEnd === normalized.length
      ? idealEnd
      : findBoundary(normalized, idealEnd, start + Math.floor(chunkSize * 0.6));
    const content = normalized.slice(start, end).trim();
    if (content.length >= 40) chunks.push({ pageNumber, content });
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

function chunkPages(pages, chunkSize, overlap) {
  return pages.flatMap((page) => chunkPage(page.text, page.num, chunkSize, overlap))
    .map((chunk, chunkIndex) => ({ ...chunk, chunkIndex }));
}

module.exports = { normalizeText, chunkPage, chunkPages };

