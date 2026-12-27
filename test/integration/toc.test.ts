import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createPdf, validate, type Block, type Content, type DrawOp, type PdfDocument } from '../../src/index.js';
import { documents } from '../fixtures/docs.js';
import { boxes, layout, type Drawn } from '../helpers/layout.js';
import { options } from '../helpers/options.js';
import { open, read } from '../helpers/pdf.js';

const doc = (content: Content, more: Partial<PdfDocument> = {}): PdfDocument => ({ schemaVersion: 1, page: { size: 'A6', margin: 20 }, content, ...more });
const h = (level: 1 | 2 | 3 | 4 | 5 | 6, text: string, more: object = {}): Block => ({ type: 'heading', level, text, ...more });
const flat = (ops: readonly DrawOp[]): DrawOp[] => ops.flatMap((o) => (o.op === 'group' ? [o, ...flat(o.children)] : [o]));
const of = <K extends DrawOp['op']>(p: Drawn, op: K): Extract<DrawOp, { op: K }>[] => flat(p.ops).filter((o): o is Extract<DrawOp, { op: K }> => o.op === op);
const codes = (pdf: { warnings: readonly { code: string }[] }): string[] => pdf.warnings.map((w) => w.code);

/** Every table of contents row: the text inside its link area, and the page its link leads to. */
function rows(pages: readonly Drawn[]): { title: string; shown: number; actual: number }[] {
  const at = new Map(pages.flatMap((p, i) => of(p, 'anchor').map((a) => [`#${a.id}`, i + 1] as const)));
  return pages.flatMap((p) => of(p, 'link').map((l) => {
    const inside = boxes(p.ops).filter((b) => b.kind === 'text' && b.y > l.y && b.y < l.y + l.height).map((b) => b.text);
    return { title: inside.slice(0, -1).join(''), shown: Number(inside.at(-1)), actual: at.get(l.url as `#${string}`) ?? -1 };
  }));
}
interface Outline { title: string; dest: unknown; items: Outline[] }
async function outline(d: PdfDocument): Promise<{ tree: Outline[]; pageOf(o: Outline): Promise<number>; mode: string; close(): Promise<void> }> {
  const pdf = await open((await createPdf(d, options)).toUint8Array());
  return {
    tree: ((await pdf.getOutline()) ?? []) as unknown as Outline[], mode: await pdf.getPageMode(),
    pageOf: async (o) => (await pdf.getPageIndex((o.dest as [never])[0])) + 1, close: () => pdf.loadingTask.destroy(),
  };
}

describe('table of contents', () => {
  it('shows the right page for every heading, also when it is several pages long itself', async () => {
    const chapters = Array.from({ length: 120 }, (_, i): Block => h(1, `Chapter${i};`, i % 3 === 0 ? { breakBefore: 'page' } : {}));
    const { pages, pdf } = await layout(doc([{ type: 'toc' }, ...chapters]));
    const r = rows(pages);
    expect(r.map((x) => x.title)).toEqual(chapters.map((_, i) => `Chapter${i};`));
    for (const x of r) expect(x.shown, x.title).toBe(x.actual);
    expect(r[0]!.actual).toBeGreaterThan(2);
    expect(codes(pdf)).toEqual([]);
  });
  it('stays right when headers grow with the page count', async () => {
    const { pages } = await layout(doc([{ type: 'toc' }, ...Array.from({ length: 60 }, (_, i) => h(2, `H${i};`))], { header: ({ totalPages }) => 'line\n'.repeat(Math.min(totalPages, 5)), footer: '{page}/{pages}' }));
    const r = rows(pages);
    expect(r).toHaveLength(60);
    for (const x of r) expect(x.shown).toBe(x.actual);
  });
  it('can be read by another PDF reader', async () => {
    const read1 = (await read((await createPdf(documents.contents, options)).toUint8Array()));
    const start = read1.findIndex((p) => p.text.includes('Chapter 7') && p.text.includes('Section 7.1') && !p.text.includes('Contents') && p.text.includes('lazy dog')) + 1;
    const toc = read1.slice(0, 3).flatMap((p) => p.items);
    const row = toc.find((t) => t.str === 'Chapter 7')!;
    expect(toc.some((t) => t.str === String(start) && Math.abs(t.y - row.y) < 0.5)).toBe(true);
  });
  it('honours maxLevel, toc: false and headings inside other blocks, once each', async () => {
    const { pages } = await layout(doc([
      { type: 'toc', maxLevel: 2 }, h(1, 'One'), h(2, 'Two'), h(3, 'Three'), h(1, 'Hidden', { toc: false }), h(1, ' '),
      { type: 'columns', columns: [h(1, 'Left'), h(1, 'Right')] }, { type: 'list', items: [{ content: h(2, 'Item') }] },
      { type: 'table', columns: [{ key: 'a' }], head: [{ cells: [{ content: h(1, 'Head') }] }], rows: Array.from({ length: 60 }, (_, i) => ({ cells: [String(i)] })) },
    ], { header: h(1, 'Running') }));
    expect(rows(pages).map((x) => x.title)).toEqual(['One', 'Two', 'Left', 'Right', 'Item', 'Head']);
  });
  it('indents by level, mirrors for right-to-left and can leave out the dots', async () => {
    const content = (more: object = {}): Content => [{ type: 'toc', indent: 30, ...more }, h(2, 'Aaa'), h(3, 'Bbb')];
    const at = (p: Drawn, t: string): number => boxes(p.ops).find((b) => b.text === t)!.x;
    const [ltr] = (await layout(doc(content()))).pages;
    expect(at(ltr!, 'Aaa')).toBeCloseTo(20); expect(at(ltr!, 'Bbb')).toBeCloseTo(50);
    expect(at(ltr!, '1')).toBeGreaterThan(200);
    const [rtl] = (await layout(doc(content(), { defaultStyle: { direction: 'rtl' } }))).pages;
    expect(at(rtl!, '1')).toBeCloseTo(20); expect(at(rtl!, 'Aaa')).toBeGreaterThan(at(rtl!, 'Bbb') + 25);
    expect(of(ltr!, 'path').length).toBe(2);
    expect(of((await layout(doc(content({ leader: false })))).pages[0]!, 'path')).toEqual([]);
  });
  it('makes rows high enough for a page number in another font than the title', async () => {
    const heights = async (font: string[], text: string): Promise<number[]> => of((await layout(doc([{ type: 'toc', style: { font } }, h(1, text)]), options)).pages[0]!, 'link').map((l) => l.height);
    const [latin] = await heights(['Latin'], 'A');
    const [mixed] = await heights(['Latin', 'Devanagari'], 'वार्षिक');
    expect(mixed).toBeGreaterThanOrEqual(latin!);
  });
  it('warns when there is nothing to list', async () => {
    expect(codes(await createPdf(doc([{ type: 'toc' }, 'text'])))).toEqual(['TOC_EMPTY']);
  });
  it('gives up with a clear error when headings never settle', async () => {
    let n = 0;
    const d = doc([{ type: 'toc' }, { type: 'table', columns: [{ key: 'a', renderer: 'r' }], data: [{ a: 1 }] }]);
    await expect(createPdf(d, { renderers: { r: () => h(1, `H${n++}`) } })).rejects.toMatchObject({ code: 'LAYOUT_ERROR', path: 'content[0]' });
  });
  it('is right for any mix of headings and text, inside the margins', async () => {
    const block = fc.oneof(
      fc.record({ level: fc.constantFrom(1, 2, 3), words: fc.integer({ min: 1, max: 25 }) }).map((x) => ({ heading: x })),
      fc.integer({ min: 1, max: 120 }).map((words) => ({ text: words })), fc.constant({ break: true }));
    await fc.assert(fc.asyncProperty(fc.array(block, { minLength: 1, maxLength: 40 }), fc.integer({ min: 200, max: 500 }), fc.integer({ min: 200, max: 500 }), async (list, width, height) => {
      let n = 0;
      const content = list.map((b): Block => 'heading' in b ? h(b.heading.level as 1, `k${n++}; ${'word '.repeat(b.heading.words - 1)}`) : 'text' in b ? { type: 'text', text: 'text '.repeat(b.text) } : { type: 'pageBreak' });
      const { pages } = await layout(doc([{ type: 'toc' }, ...content], { page: { size: { width, height }, margin: 24 } }));
      const r = rows(pages);
      expect(r.map((x) => /^k\d+;/.exec(x.title)![0])).toEqual(Array.from({ length: n }, (_, i) => `k${i};`));
      for (const x of r) expect(x.shown).toBe(x.actual);
      for (const p of pages) for (const b of boxes(p.ops)) { expect(b.x).toBeGreaterThanOrEqual(23.99); expect(b.right).toBeLessThanOrEqual(width - 23.99); expect(b.bottom).toBeLessThanOrEqual(height - 23.99); }
    }), { numRuns: Number(process.env['FC_RUNS'] ?? 150) });
  });
});

describe('bookmarks', () => {
  it('form a tree that leads to the right pages', async () => {
    const o = await outline(doc([h(1, 'A'), h(2, 'A1'), h(4, 'A1x'), h(2, 'A2'), { type: 'pageBreak' }, h(1, 'शीर्षक (x)'), { type: 'pageBreak' }, h(3, 'B1')], { bookmarks: true }));
    const shape = (l: Outline[]): unknown => l.map((x) => (x.items.length ? [x.title, shape(x.items)] : x.title));
    expect(shape(o.tree)).toEqual([['A', [['A1', ['A1x']], 'A2']], ['शीर्षक (x)', ['B1']]]);
    expect([await o.pageOf(o.tree[0]!), await o.pageOf(o.tree[1]!), await o.pageOf(o.tree[1]!.items[0]!)]).toEqual([1, 2, 3]);
    expect(o.mode).toBe('UseNone');
    await o.close();
  });
  it('honour maxLevel, bookmark and showPanel, and work when the first heading is a deep one', async () => {
    const o = await outline(doc([h(2, 'First'), h(1, 'Long title', { bookmark: 'Short' }), h(1, 'Out', { bookmark: false }), h(3, 'Deep')], { bookmarks: { maxLevel: 2, showPanel: true } }));
    expect(o.tree.map((x) => x.title)).toEqual(['First', 'Short']);
    expect(o.mode).toBe('UseOutlines');
    await o.close();
  });
  it('are off by default', async () => {
    const { pages } = await layout(doc([h(1, 'A')]));
    expect(flat(pages[0]!.ops).map((x) => x.op)).toEqual(['glyphs']);
    const o = await outline(doc('x', { bookmarks: true }));
    expect(o.tree).toEqual([]);
    await o.close();
  });
});

describe('validation', () => {
  const first = (d: unknown): string => { const r = validate(d); return r.ok ? 'ok' : r.errors[0]!.message; };
  it('explains what is wrong', () => {
    expect(first(doc({ type: 'columns', columns: [{ type: 'toc' }] }))).toContain('a table of contents is not allowed inside cells');
    expect(first(doc([{ type: 'toc', maxLevel: 7 as 6 }]))).toContain('content[0].maxLevel');
    expect(first(doc(h(1, 'x', { bookmark: true })))).toContain('content.bookmark');
    expect(first({ ...doc('x'), bookmarks: { depth: 1 } })).toContain('bookmarks.depth');
    expect(first(doc({ type: 'stack', content: [{ type: 'toc' }] }, { bookmarks: { maxLevel: 2 } }))).toBe('ok');
  });
});
