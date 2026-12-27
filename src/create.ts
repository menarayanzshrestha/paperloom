import type { BinarySource, CreateOptions, FontFamily, PageInfo, PdfDocument, PdfResult, PdfWarning } from './core/types.js';
import { PaperloomError } from './core/errors.js';
import { validate, isPlainObject } from './core/validate.js';
import { PdfWriter } from './backend/pdf.js';
import type { LayoutContext } from './layout/core.js';
import { Headings } from './layout/headings.js';
import { renderDocument } from './layout/document.js';
import { ImageBook } from './layout/images.js';
import { aborted, ResourceLoader } from './resources/load.js';
import { FontBook, type LoadedFamily } from './text/fontbook.js';
import { baseStyle, mergeStyle } from './text/style.js';
import { unpackFont } from './text/woff.js';

const MAX_WARNINGS = 200;
const OPTION_KEYS = ['fonts', 'images', 'resources', 'plugins', 'backend', 'formatters', 'renderers', 'onMissingGlyph', 'signal'];

/** Lays out a document and writes it as a PDF. Works the same in Node.js and in browsers. */
export async function createPdf(doc: PdfDocument, options: CreateOptions = {}): Promise<PdfResult> {
  const checked = validate(doc);
  if (!checked.ok) throw checked.errors[0]!;
  if (!isPlainObject(options as unknown)) throw new PaperloomError('INVALID_FIELD', 'options', 'expected an object.', 'Pass an options object or nothing.');
  for (const key of Object.keys(options))
    if (!OPTION_KEYS.includes(key)) throw new PaperloomError('INVALID_FIELD', `options.${key}`, 'unknown option.', `Allowed options: ${OPTION_KEYS.join(', ')}.`);
  const { signal } = options;
  if (signal?.aborted) throw aborted(signal.reason);

  const warnings: PdfWarning[] = [];
  const seen = new Set<string>();
  const warn = (code: string, path: string, message: string): void => {
    const key = `${code}|${path}|${message}`;
    if (seen.has(key) || warnings.length >= MAX_WARNINGS) return;
    seen.add(key);
    warnings.push({ code, path, message });
  };

  const loader = new ResourceLoader(options.resources, signal);
  const images = new ImageBook();
  const [families] = await Promise.all([loadFonts(options.fonts ?? {}, loader), loadImages(options.images ?? {}, images, loader), loadRemote(remoteImages(doc), images, loader)]);

  for (let round = 0; ; round++) {
    const fonts = new FontBook(families, warn);
    const unit = doc.unit ?? 'pt';
    const style = mergeStyle(baseStyle(fonts), doc.defaultStyle, unit, fonts);
    const ctx: LayoutContext = { unit, fonts, images, options, warn, root: true, style, headings: new Headings(doc.bookmarks) };
    const pages = await renderDocument(doc, ctx, signal);
    if (images.pending.size && round < 5) {
      // Renderers and header functions asked for remote images that could not be known up front.
      const more = [...images.pending];
      images.pending.clear();
      await loadRemote(more, images, loader);
      warnings.length = 0;
      seen.clear();
      continue;
    }
    // Draw before begin(), because drawing headers and watermarks can still meet a font for the first time.
    const ready = pages.map((p) => p.draw);
    const backend = options.backend ?? new PdfWriter();
    backend.begin({ metadata: doc.metadata, fonts: fonts.embedded(), images: images.bytes, showBookmarks: typeof doc.bookmarks === 'object' && doc.bookmarks.showPanel === true });
    for (let i = 0; i < pages.length; i++) {
      const { info } = pages[i]!;
      if (signal?.aborted) throw aborted(signal.reason);
      backend.addPage({ width: info.width, height: info.height, ops: ready[i]!() });
      if (i % 50 === 49) await new Promise((r) => setTimeout(r, 0));
    }
    return new Result(backend.end(), pages.map((p) => p.info), warnings);
  }
}

class Result implements PdfResult {
  readonly pageCount: number;
  readonly #bytes: Uint8Array<ArrayBuffer>;
  constructor(bytes: Uint8Array<ArrayBuffer>, readonly pages: readonly PageInfo[], readonly warnings: readonly PdfWarning[]) {
    this.#bytes = bytes;
    this.pageCount = pages.length;
  }
  toUint8Array(): Uint8Array<ArrayBuffer> { return this.#bytes; }
  toBlob(): Blob { return new Blob([this.#bytes], { type: 'application/pdf' }); }
}

async function loadFonts(fonts: Readonly<Record<string, FontFamily>>, loader: ResourceLoader): Promise<Map<string, LoadedFamily>> {
  const out = new Map<string, LoadedFamily>();
  await Promise.all(Object.keys(fonts).map(async (name) => {
    const family = fonts[name]!;
    if (!isPlainObject(family) || family.regular === undefined) throw new PaperloomError('FONT_ERROR', `fonts.${name}`, 'the family has no regular font.', 'Pass { regular: <TTF, OTF, WOFF or WOFF2 data> }.');
    const variants = ['regular', 'bold', 'italic', 'boldItalic'] as const;
    const loaded: Partial<Record<(typeof variants)[number], Uint8Array>> = {};
    out.set(name, loaded);
    await Promise.all(variants.map(async (v) => { if (family[v] !== undefined) loaded[v] = await unpackFont(await loader.load(family[v], `fonts.${name}.${v}`), `fonts.${name}.${v}`); }));
  }));
  return out;
}

async function loadImages(sources: Readonly<Record<string, BinarySource>>, book: ImageBook, loader: ResourceLoader): Promise<void> {
  await Promise.all(Object.keys(sources).map(async (name) => {
    try { book.bytes.set(name, await loader.load(sources[name]!, `images.${name}`)); } catch (e) { note(book, name, e); }
  }));
}
async function loadRemote(urls: readonly string[], book: ImageBook, loader: ResourceLoader): Promise<void> {
  await Promise.all(urls.map(async (url) => {
    if (book.bytes.has(url) || book.failed.has(url)) return;
    try { book.bytes.set(url, await loader.load(url, 'image')); } catch (e) { note(book, url, e); }
  }));
}
/** A failed image is only an error if a block uses it without a placeholder. */
function note(book: ImageBook, key: string, e: unknown): void {
  if (!(e instanceof PaperloomError) || e.code === 'ABORTED') throw e;
  book.failed.set(key, e);
}

/** Remote images named in the document itself. Table data is skipped because it holds values, not blocks. */
function remoteImages(doc: PdfDocument): string[] {
  const found = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isPlainObject(v)) return;
    const src = v['type'] === 'image' ? v['src'] : v['image'];
    if (typeof src === 'string' && /^https?:\/\//i.test(src)) found.add(src);
    for (const key of Object.keys(v)) if (key !== 'data' && key !== 'props' && key !== 'metadata') walk(v[key]);
  };
  walk(doc);
  return [...found];
}
