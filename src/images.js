const path = require('node:path');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');

const IMAGE_ROOT = path.join(__dirname, '..', 'data', 'rag-images');
const VISUAL_CUE = /\b(figure|fig\.?|diagram|chart|graph|illustration|screenshot|image|flowchart|architecture|visual|shown below|shown above)\b/i;

function selectVisualPageNumbers(pages, embeddedPageNumbers, options = {}) {
  const mode = options.mode || 'auto';
  if (mode === 'off') return [];

  const embedded = new Set(embeddedPageNumbers || []);
  const scannedTextThreshold = options.scannedTextThreshold ?? 80;
  let selected = pages
    .filter((page) => mode === 'all'
      || embedded.has(page.num)
      || String(page.text || '').trim().length < scannedTextThreshold
      || VISUAL_CUE.test(String(page.text || '')))
    .map((page) => page.num);

  selected = [...new Set(selected)].sort((a, b) => a - b);
  const maxPages = options.maxPages ?? 100;
  return maxPages > 0 ? selected.slice(0, maxPages) : selected;
}

function documentImageDirectory(documentId) {
  return path.join(IMAGE_ROOT, documentId);
}

async function savePageImage(documentId, pageNumber, data) {
  const directory = documentImageDirectory(documentId);
  await mkdir(directory, { recursive: true });
  const storagePath = path.join(directory, `page-${pageNumber}.png`);
  await writeFile(storagePath, data);
  return storagePath;
}

async function removeDocumentImages(documentId) {
  await rm(documentImageDirectory(documentId), { recursive: true, force: true });
}

async function imageDataUrl(storagePath, mimeType = 'image/png') {
  return `data:${mimeType};base64,${(await readFile(storagePath)).toString('base64')}`;
}

module.exports = {
  IMAGE_ROOT,
  imageDataUrl,
  removeDocumentImages,
  savePageImage,
  selectVisualPageNumbers,
};
