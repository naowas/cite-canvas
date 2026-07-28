const path = require('node:path');
const {
  copyFile, mkdir, readFile, rm, writeFile,
} = require('node:fs/promises');
const { PDFParse } = require('pdf-parse');

const IMAGE_ROOT = path.join(__dirname, '..', 'data', 'rag-images');
const DOCUMENT_ROOT = path.join(__dirname, '..', 'data', 'rag-documents');
const VISUAL_CUE = /\b(figure|fig\.?|diagram|schematic|chart|graph|illustration|screenshot|screen(?:shot)?|image|photo|flowchart|workflow|architecture|visual|wiring|wire connection|connection logic|layout|map|table|shown below|shown above|display|user interface|dashboard)\b|(?:ছবি|চিত্র|ডায়াগ্রাম|ডায়াগ্রাম|ওয়্যারিং|ওয়্যারিং|সংযোগ)/giu;

function visualCueCount(text) {
  return [...String(text || '').matchAll(VISUAL_CUE)].length;
}

function selectVisualPageNumbers(pages, embeddedPageNumbers, options = {}) {
  const mode = options.mode || 'auto';
  if (mode === 'off') return [];

  const pageNumbers = new Set(pages.map((page) => page.num));
  const embedded = new Set(embeddedPageNumbers || []);
  const scannedTextThreshold = options.scannedTextThreshold ?? 80;
  const neighborPages = Math.max(0, options.neighborPages ?? 0);
  const scores = new Map();
  const addScore = (pageNumber, score) => {
    if (!pageNumbers.has(pageNumber)) return;
    scores.set(pageNumber, Math.max(scores.get(pageNumber) || 0, score));
  };

  if (mode === 'all') {
    pages.forEach((page) => addScore(page.num, 100));
  } else {
    pages.forEach((page) => {
      const text = String(page.text || '').trim();
      const cues = visualCueCount(text);
      let score = 0;
      if (embedded.has(page.num)) score = Math.max(score, 100);
      if (text.length < scannedTextThreshold) score = Math.max(score, 90);
      if (cues > 0) score = Math.max(score, 70 + Math.min(cues, 10));
      if (!score) return;

      addScore(page.num, score);
      for (let offset = 1; offset <= neighborPages; offset += 1) {
        addScore(page.num - offset, score - 35 - (offset * 5));
        addScore(page.num + offset, score - 35 - (offset * 5));
      }
    });
  }

  let selected = [...scores]
    .sort((left, right) => right[1] - left[1] || left[0] - right[0])
    .map(([pageNumber]) => pageNumber);
  const maxPages = options.maxPages ?? 100;
  if (maxPages > 0) selected = selected.slice(0, maxPages);
  return selected.sort((a, b) => a - b);
}

function documentImageDirectory(documentId) {
  return path.join(IMAGE_ROOT, documentId);
}

function documentStoragePath(documentId) {
  return path.join(DOCUMENT_ROOT, `${documentId}.pdf`);
}

async function saveDocumentFile(documentId, sourcePath) {
  await mkdir(DOCUMENT_ROOT, { recursive: true });
  const storagePath = documentStoragePath(documentId);
  await copyFile(sourcePath, storagePath);
  return storagePath;
}

async function removeDocumentFile(documentId) {
  await rm(documentStoragePath(documentId), { force: true });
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

async function renderDocumentPage(storagePath, pageNumber, desiredWidth) {
  const parser = new PDFParse({ data: await readFile(storagePath) });
  try {
    const screenshots = await parser.getScreenshot({
      partial: [pageNumber],
      desiredWidth,
      imageDataUrl: true,
      imageBuffer: true,
    });
    return screenshots.pages[0] || null;
  } finally {
    await parser.destroy().catch(() => {});
  }
}

module.exports = {
  DOCUMENT_ROOT,
  IMAGE_ROOT,
  documentStoragePath,
  imageDataUrl,
  removeDocumentFile,
  removeDocumentImages,
  renderDocumentPage,
  saveDocumentFile,
  savePageImage,
  selectVisualPageNumbers,
  visualCueCount,
};
