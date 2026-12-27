import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPdf, type PdfDocument } from '../../src/index.js';
import { toFile, toStream } from '../../src/node/index.js';
import { documents } from '../fixtures/docs.js';
import { options } from '../helpers/options.js';
import { open, read } from '../helpers/pdf.js';

const make = async (doc: Omit<PdfDocument, 'schemaVersion'>, extra = {}): Promise<Awaited<ReturnType<typeof read>>> => read((await createPdf({ schemaVersion: 1, ...doc }, { ...options, ...extra })).toUint8Array());
const words = (s: string): string => s.replace(/\s+/g, ' ').trim();

describe('generated PDFs, read back with pdf.js', () => {
  it('invoice: text, totals and page numbers', async () => {
    const [page, ...more] = await read((await createPdf(documents.invoice, options)).toUint8Array());
    expect(more).toHaveLength(0);
    for (const t of ['Invoice 1042', 'Rs. 1,50,000.00', 'Rs. 1,62,999.50', 'Total', 'Page 1 of 1']) expect(page!.text).toContain(t);
    expect([page!.width, page!.height]).toEqual([expect.closeTo(595.28, 1), expect.closeTo(841.89, 1)]);
  });
  it('Devanagari text can be copied exactly', async () => {
    const text = 'नेपालको राष्ट्रिय विद्यार्थी क्षेत्रमा श्रेष्ठ कार्यक्रम सञ्चालन गर्नुहुन्छ। वार्षिक';
    const [page] = await make({ defaultStyle: { font: 'Devanagari' }, content: text });
    expect(words(page!.text)).toBe(text);
  });
  it('Arabic and Hebrew text can be copied exactly within one font', async () => {
    for (const [font, text] of [['Arabic', 'السلام عليكم هذه فاتورة للعميل محمّد'], ['Hebrew', 'שלום עולם זוהי חשבונית']] as const)
      expect(words((await make({ defaultStyle: { font }, content: text }))[0]!.text).normalize('NFC')).toBe(text.normalize('NFC'));
  });
  it('mixed orientations and sizes in one document', async () => {
    const pages = await read((await createPdf(documents.mixed, options)).toUint8Array());
    const landscape = pages.filter((p) => p.width > p.height);
    expect(landscape.length).toBeGreaterThanOrEqual(3);
    expect(pages[0]!.width).toBeLessThan(pages[0]!.height);
    expect(pages[pages.length - 1]).toMatchObject({ width: 612, height: 792 });
    pages.forEach((p, i) => expect(p.text).toContain(`Page ${i + 1}/${pages.length}`));
  });
  it('wide tables continue their columns and repeat the first one', async () => {
    const pages = (await read((await createPdf(documents.mixed, options)).toUint8Array())).filter((p) => p.width > p.height);
    const all = pages.map((p) => p.text).join('\n');
    for (let r = 0; r < 30; r++) for (let c = 1; c < 14; c++) expect(all.match(new RegExp(`\\br${r}c${c}\\b`, 'g')), `r${r}c${c}`).toHaveLength(1);
    for (const p of pages) expect(p.text).toContain('Column 0');
  });
  it('receipts get the height of their content', async () => {
    const [page, ...more] = await read((await createPdf(documents.receipt, options)).toUint8Array());
    expect(more).toHaveLength(0);
    expect(page!.width).toBeCloseTo(226.77, 1);
    expect(page!.height).toBeGreaterThan(150); expect(page!.height).toBeLessThan(400);
  });
  it('writes metadata, links and destinations', async () => {
    const pdf = await open((await createPdf({ schemaVersion: 1, metadata: { title: 'शीर्षक (x)', author: 'Narayan Shrestha', subject: 's', keywords: ['a', 'b'], creator: 'c', language: 'ne', createdAt: '2026-01-02T03:04:05Z' },
      content: [{ type: 'text', id: 'नमस्ते', text: [{ text: 'web', link: 'https://example.com/ä?q=(1)' }, ' ', { text: 'jump', link: '#नमस्ते' }] }] })).toUint8Array());
    const { info } = (await pdf.getMetadata()) as { info: Record<string, unknown> };
    expect(info).toMatchObject({ Title: 'शीर्षक (x)', Author: 'Narayan Shrestha', Keywords: 'a, b', Language: 'ne', CreationDate: 'D:20260102030405Z', Producer: 'paperloom' });
    const links = await (await pdf.getPage(1)).getAnnotations();
    expect(links.map((l: { url?: string }) => l.url)).toEqual(['https://example.com/%C3%A4?q=(1)', undefined]);
    expect(await pdf.getDestination(links[1].dest as string)).toBeTruthy();
    await pdf.loadingTask.destroy();
  });
  it('is deterministic', async () => {
    for (const d of Object.values(documents)) expect((await createPdf(d, options)).toUint8Array()).toEqual((await createPdf(d, options)).toUint8Array());
  });
  it('subsets fonts', async () => {
    const size = (await createPdf({ schemaVersion: 1, defaultStyle: { font: 'Latin' }, content: 'Hello' }, options)).toUint8Array().length;
    expect(size).toBeLessThan(20_000); // The font file alone is over 600 KB.
  });
  it('offers bytes, Blob, file and stream', async () => {
    const pdf = await createPdf(documents.spans, options);
    const bytes = pdf.toUint8Array();
    expect(new Uint8Array(await pdf.toBlob().arrayBuffer())).toEqual(bytes);
    expect(pdf.toBlob().type).toBe('application/pdf');
    const dir = mkdtempSync(join(tmpdir(), 'paperloom-'));
    await toFile(pdf, join(dir, 'a.pdf'));
    expect(new Uint8Array(readFileSync(join(dir, 'a.pdf')))).toEqual(bytes);
    rmSync(dir, { recursive: true });
    const chunks: Uint8Array[] = [];
    for await (const c of toStream(pdf)) chunks.push(c as Uint8Array);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  });
});
