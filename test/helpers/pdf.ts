import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = fileURLToPath(new URL('../../node_modules/pdfjs-dist/', import.meta.url)).replaceAll('\\', '/');

export async function open(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  // pdf.js takes ownership of the array, so give it a copy.
  return getDocument({ data: bytes.slice(), standardFontDataUrl: `${root}standard_fonts/`, cMapUrl: `${root}cmaps/`, verbosity: 0, useSystemFonts: false, stopAtErrors: true }).promise;
}

export interface TextItem { str: string; x: number; y: number; width: number; height: number }
export interface ReadPage { width: number; height: number; text: string; items: TextItem[] }

/** Page sizes, text and text positions (top-left origin) as an independent reader sees them. */
export async function read(bytes: Uint8Array): Promise<ReadPage[]> {
  const pdf = await open(bytes);
  const out: ReadPage[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const [, , width, height] = page.view as [number, number, number, number];
    const content = await page.getTextContent();
    const items: TextItem[] = [];
    let text = '';
    for (const it of content.items) {
      if (!('str' in it)) continue;
      text += it.str + (it.hasEOL ? '\n' : '');
      if (it.str.trim()) items.push({ str: it.str, x: it.transform[4] as number, y: height - (it.transform[5] as number), width: it.width, height: it.height });
    }
    out.push({ width, height, text, items });
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
  return out;
}

export async function renderPage(bytes: Uint8Array, n: number, scale = 1): Promise<{ png: Buffer; width: number; height: number; data: Uint8ClampedArray }> {
  const pdf = await open(bytes);
  const page = await pdf.getPage(n);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport }).promise;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  await pdf.loadingTask.destroy();
  return { png: canvas.toBuffer('image/png'), width: canvas.width, height: canvas.height, data };
}
export { OPS };
