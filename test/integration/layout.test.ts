import { describe, expect, it } from 'vitest';
import { createPdf, type Block, type Content, type CreateOptions, type PdfDocument, type TableBlock } from '../../src/index.js';
import { documents } from '../fixtures/docs.js';
import { boxes, layout, textOf } from '../helpers/layout.js';
import { options } from '../helpers/options.js';

const run = (content: Content, doc: Partial<PdfDocument> = {}, extra: CreateOptions = {}): ReturnType<typeof layout> => layout({ schemaVersion: 1, page: { size: 'A6', margin: 20 }, content, ...doc } as PdfDocument, { ...options, ...extra });
const texts = async (content: Content, doc: Partial<PdfDocument> = {}): Promise<string[]> => (await run(content, doc)).pages.map((p) => textOf(p.ops));
const lines = (n: number, p = 'line'): string => Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n');
const table = (t: Partial<TableBlock>): TableBlock => ({ type: 'table', columns: [{ key: 'a', header: 'HEAD' }, { key: 'b' }], ...t });
const rows = (n: number, b: string | number = 'x'): { a: string; b: string | number }[] => Array.from({ length: n }, (_, i) => ({ a: `row${i}.`, b }));

describe('page breaks', () => {
  it('breaks where asked, and not after the last block', async () => {
    expect(await texts(['a', { type: 'pageBreak' }, 'b', { type: 'pageBreak' }])).toEqual(['a', 'b']);
    expect(await texts([{ type: 'pageBreak' }, 'b'])).toEqual(['', 'b']);
    expect(await texts([{ type: 'text', text: 'a', breakAfter: 'page' }, 'b', { type: 'text', text: 'c', breakBefore: 'page' }])).toEqual(['a', 'b', 'c']);
    expect(await texts([{ type: 'text', text: 'a', breakBefore: 'page' }, { type: 'stack', content: ['b', { type: 'pageBreak' }, 'c'] }, 'd'])).toEqual(['a b', 'c d']);
  });
  it('keeps blocks together when they fit on one page', async () => {
    const p = await texts([lines(20), { type: 'text', text: lines(12, 'k'), keepTogether: true }]);
    expect(p[0]).not.toContain('k0'); expect(p[1]).toContain('k0'); expect(p[1]).toContain('k11');
    expect((await texts([lines(20), { type: 'text', text: lines(90, 'k'), keepTogether: true }]))[0]).toContain('k0');
  });
  it('never leaves a heading alone at the end of a page', async () => {
    for (let n = 20; n < 34; n++) {
      const p = await texts([lines(n), { type: 'heading', level: 2, text: 'TITLE' }, lines(6, 'body')]);
      const page = p.find((t) => t.includes('TITLE'))!;
      expect(page, `${n} lines`).toContain('body0');
    }
  });
  it('avoids widows and orphans', async () => {
    for (let n = 20; n < 34; n++) {
      const p = await texts([lines(n, 'f'), lines(6, 'w')]);
      for (const t of p) { const c = (t.match(/w\d/g) ?? []).length; expect(c === 0 || c >= 2, `${n}: ${c}`).toBe(true); }
    }
  });
});

describe('headers and footers', () => {
  it('chooses first, last, odd, even and default', async () => {
    const header = { first: 'FIRST', last: 'LAST', even: 'EVEN', default: 'DEF' };
    expect((await texts(lines(110), { header })).map((t) => t.split(' ')[t.split(' ').length - 1])).toEqual(['FIRST', 'EVEN', 'DEF', 'LAST']);
    expect((await texts(lines(80), { footer: { first: null, odd: 'ODD' } })).map((t) => t.includes('ODD'))).toEqual([false, false, true]);
  });
  it('never overlaps the body, even when the height depends on the page', async () => {
    const { pages } = await run(lines(150), { header: ({ page, totalPages }) => lines(totalPages > 3 ? 1 + (page % 4) * 2 : 1, `h${page}-`), footer: ({ page }) => (page % 2 ? lines(3, 'f') : null) });
    expect(pages.length).toBeGreaterThan(4);
    for (const p of pages) {
      const b = boxes(p.ops).filter((x) => x.kind === 'text');
      const y = (re: RegExp, pick: (...n: number[]) => number): number => pick(...b.filter((x) => re.test(x.text)).map((x) => x.y));
      expect(y(/^h\d/, Math.max)).toBeLessThan(y(/^line/, Math.min) - 10);
      if (b.some((x) => /^f\d/.test(x.text))) expect(y(/^f\d/, Math.min)).toBeGreaterThan(y(/^line/, Math.max) + 10);
    }
  });
  it('passes page details to functions, and section headers count within the section', async () => {
    const seen: string[] = [];
    await layout({ schemaVersion: 1, header: (i) => { seen.push(`${i.page}/${i.totalPages} s${i.section} ${i.orientation} ${Math.round(i.width)}`); return null; }, sections: [{ content: 'a' }, { page: { orientation: 'landscape' }, header: { first: 'S2' }, content: ['b', { type: 'pageBreak' }, 'c'] }, { content: 'd' }] });
    expect(seen).toContain('1/4 s1 portrait 595'); expect(seen).toContain('4/4 s3 portrait 595');
    const { pages } = await layout({ schemaVersion: 1, sections: [{ content: 'a' }, { header: { first: 'S2' }, content: ['b', { type: 'pageBreak' }, 'c'] }] });
    expect(pages.map((p) => textOf(p.ops))).toEqual(['a', 'b S2', 'c']);
  });
  it('fails clearly when they leave no room or never settle', async () => {
    await expect(run('x', { header: lines(60) })).rejects.toThrow(/leave no room/);
    let n = 0;
    await expect(run('x', { header: () => lines(++n) })).rejects.toThrow(/keeps changing/);
    await expect(run('x', { header: (() => ({ type: 'nope' })) as never })).rejects.toThrow(/header\(\)\.type/);
  });
});

describe('tables', () => {
  it('repeats the head on every page and keeps every row once', async () => {
    const p = await texts(table({ data: rows(100) }));
    expect(p.length).toBeGreaterThan(3);
    for (const t of p) expect(t.match(/HEAD/g)).toHaveLength(1);
    expect(p.join(' ').match(/row\d+\./g)).toEqual(rows(100).map((r) => r.a));
    expect((await texts(table({ data: rows(100), repeatHead: false }))).filter((t) => t.includes('HEAD'))).toHaveLength(1);
  });
  it('repeats or ends with the foot, and adds totals', async () => {
    const foot = [{ cells: ['FOOT', ''] }];
    expect((await texts(table({ data: rows(60), foot, repeatFoot: true }))).every((t) => t.includes('FOOT'))).toBe(true);
    expect((await texts(table({ data: rows(60), foot }))).map((t) => t.includes('FOOT'))).toEqual([false, false, false, true]);
    const t = (await texts(table({ data: [{ a: 'p', b: 0.1 }, { a: 'q', b: 0.2 }, { a: 'r', b: null }], totals: (['sum', 'count', 'average', 'min', 'max'] as const).map((k) => ({ label: k, columns: { b: k } })) })))[0]!;
    expect(t).toMatch(/sum 0\.30000000000000004|sum 0\.3/); expect(t).toMatch(/count 2/); expect(t).toMatch(/average 0\.15/); expect(t).toMatch(/min 0\.1 max 0\.2/);
    await expect(run(table({ data: [{ a: 1, b: 'x' }], totals: [{ label: 'T', columns: { b: 'sum' } }] }))).rejects.toThrow(/data\[0\]\.b: a "sum" total needs numbers/);
    await expect(run(table({ data: [{ a: 1, b: 2 }], totals: [{ label: 'T', columns: { a: 'sum', b: 'sum' } }] }))).rejects.toThrow(/no room for the label/);
  });
  it('shows an empty table', async () => {
    expect(await texts(table({ data: [] }))).toEqual(['HEAD']);
    expect(await texts(table({ data: [], empty: 'Nothing here' }))).toEqual(['HEAD Nothing here']);
    expect(await texts({ type: 'table', columns: [{ key: 'a' }] })).toEqual(['']);
  });
  it('splits a row taller than a page and loses nothing', async () => {
    const p = await texts(table({ data: [{ a: 'before', b: '' }, { a: lines(80), b: lines(5, 'z') }, { a: 'after', b: '' }] }));
    expect(p.join(' ').match(/line\d+/g)).toEqual(lines(80).split('\n'));
    expect(p.join(' ').match(/z\d/g)).toHaveLength(5);
    expect(p.length).toBeGreaterThan(2);
    expect(p[p.length - 1]).toContain('after');
  });
  it('moves unsplittable rows, and splits them only when a page is too short', async () => {
    const r = await run(table({ allowRowSplit: false, data: [...rows(12), { a: lines(12, 'k'), b: '' }] }));
    const withK = r.pages.map((x) => textOf(x.ops)).filter((t) => /k\d/.test(t));
    expect(withK).toHaveLength(1);
    const big = await run(table({ allowRowSplit: false, data: [{ a: lines(80), b: '' }] }));
    expect(big.pdf.warnings.map((w) => w.code)).toContain('ROW_SPLIT_FORCED');
    expect(big.pages.map((x) => textOf(x.ops)).join(' ').match(/line\d+/g)).toHaveLength(80);
  });
  it('continues a rowspan across pages', async () => {
    const { pages } = await run({ type: 'table', columns: [{ key: 'a', width: '40%' }, { key: 'b' }], rows: Array.from({ length: 40 }, (_, i) => ({ cells: i === 0 ? [{ content: lines(50, 's'), rowSpan: 40 }, `r${i}.`] : [`r${i}.`] })) });
    expect(pages.length).toBeGreaterThan(1);
    const all = pages.map((p) => textOf(p.ops)).join(' ');
    expect(all.match(/s\d+/g)).toEqual(lines(50, 's').split('\n'));
    expect(all.match(/r\d+\./g)).toEqual(Array.from({ length: 40 }, (_, i) => `r${i}.`));
    for (const p of pages) expect(textOf(p.ops)).toMatch(/s\d/);
  });
  it('lays out the spans fixture completely', async () => {
    const { pages, pdf } = await layout(documents.spans, options);
    const all = pages.map((p) => textOf(p.ops)).join(' ');
    for (let i = 0; i < 6; i++) expect(all).toContain(`Block ${i}.`);
    expect(all.match(/wide cell/g)).toHaveLength(6); expect(pages.length).toBeGreaterThan(1);
    expect(pdf.warnings).toEqual([]);
  });
  it('rejects spans that do not fit the grid', async () => {
    const t = (r: TableBlock['rows']): Promise<unknown> => run({ type: 'table', columns: [{ key: 'a' }, { key: 'b' }], rows: r! });
    await expect(t([{ cells: ['1', '2', '3'] }])).rejects.toThrow(/table has 2 columns/);
    await expect(t([{ cells: [{ content: 'x', rowSpan: 2 }] }])).rejects.toThrow(/spans 2 rows but only 1/);
    await expect(t([{ cells: ['a', { content: 'x', rowSpan: 2 }] }, { cells: [{ content: 'y', colSpan: 2 }] }])).rejects.toThrow(/overlaps a rowspan/);
  });
  it.each(['wrap', 'shrink'] as const)('fits a wide table with %s', async (overflow) => {
    const columns = Array.from({ length: 12 }, (_, i) => ({ key: `c${i}`, width: 60 }));
    const { pages, pdf } = await run({ type: 'table', columns, overflow, data: [Object.fromEntries(columns.map((c) => [c.key, 'word']))] });
    for (const b of boxes(pages[0]!.ops)) { expect(b.x).toBeGreaterThanOrEqual(19.7); expect(b.right).toBeLessThanOrEqual(297.64 - 19.7); }
    expect(pdf.warnings.map((w) => w.code)).toContain(overflow === 'wrap' ? 'TABLE_NARROWED' : 'TABLE_SHRUNK');
  });
  it('continues wide tables without cutting colspans where it can', async () => {
    const columns = Array.from({ length: 6 }, (_, i) => ({ key: `c${i}`, width: 80 }));
    const base = { type: 'table', columns, overflow: 'continue' } as const;
    const ok = await run({ ...base, rows: [{ cells: ['a', 'b', { content: 'span', colSpan: 2 }, 'e', 'f'] }] });
    expect(ok.pdf.warnings).toEqual([]); expect(ok.pages).toHaveLength(3);
    const cut = await run({ ...base, rows: [{ cells: [{ content: 'all', colSpan: 6 }] }], repeatColumns: 1 });
    expect(cut.pdf.warnings.map((w) => w.code)).toContain('TABLE_SPAN_CLIPPED');
    const lead = await run({ ...base, repeatColumns: 3, rows: [{ cells: ['a', 'b', 'c', 'd', 'e', 'f'] }] });
    expect(lead.pdf.warnings.map((w) => w.code)).toContain('REPEAT_COLUMNS_IGNORED');
    const nested = await run({ type: 'columns', columns: [{ ...base, rows: [{ cells: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'] }] }] });
    expect(nested.pdf.warnings.map((w) => w.code)).toContain('TABLE_CONTINUE_NESTED');
    expect(textOf(nested.pages[0]!.ops).match(/q/g)).toHaveLength(6);
  });
  it('does not repeat a head that fills the page', async () => {
    const { pages, pdf } = await run(table({ head: [{ cells: [lines(30, 'H'), ''] }], data: rows(3) }));
    expect(pdf.warnings.map((w) => w.code)).toContain('TABLE_HEAD_TOO_TALL');
    const all = pages.map((p) => textOf(p.ops)).join(' ');
    expect(all.match(/H\d+/g)).toHaveLength(30); expect(all.match(/row\d/g)).toHaveLength(3);
  });
  it('merges styles from table, column, row and cell', async () => {
    const { pages } = await run({ type: 'table', style: { color: '#111111' }, columns: [{ key: 'a', style: { color: '#222222' } }, { key: 'b' }], zebra: { odd: '#aaaaaa', even: '#bbbbbb' }, rows: [{ cells: ['c', 't'] }, { style: { color: '#333333', border: null }, cells: ['r', { content: 'x', style: { color: '#444444', border: { top: { width: 2 } }, verticalAlign: 'bottom', padding: { left: 9 } } }] }] });
    const json = JSON.stringify(pages[0]!.ops);
    for (const c of ['#111111', '#222222', '#333333', '#444444', '#aaaaaa', '#bbbbbb']) expect(json).toContain(c);
  });
  it('uses renderers and formatters, and checks what they return', async () => {
    const t: Block = table({ columns: [{ key: 'a', renderer: 'r' }, { key: 'b', format: { type: 'custom', name: 'f' } }], data: rows(2, 5) });
    const { pages } = await run(t, {}, { renderers: { r: ({ value, rowIndex }) => ({ type: 'text', text: `<${String(value)}${rowIndex}>` }) }, formatters: { f: (v, row) => `${String(v)}/${String(row['a'])}` } });
    expect(textOf(pages[0]!.ops)).toBe('<row0.0> 5/row0. <row1.1> 5/row1.');
    await expect(run(t)).rejects.toThrow(/no renderer named "r"/);
    await expect(run(t, {}, { renderers: { r: (() => ({ type: 'zzz' })) as never }, formatters: { f: () => '' } })).rejects.toThrow(/data\[0\]\.a\.type/);
  });
});

describe('nested content in cells', () => {
  it('sizes automatic columns from any kind of content', async () => {
    const src = ((documents.mixed.sections![0]!.content as Block[])[1] as { src: string }).src;
    const width = async (content: Content): Promise<number> => {
      const { pages } = await run({ type: 'table', columns: [{ key: 'a', width: 'auto' }, { key: 'b', width: '1fr' }], rows: [{ cells: [{ content }, 'z'] }] });
      return boxes(pages[0]!.ops).find((b) => b.text === 'z')!.x - 20 - 15; // Left margin and cell padding.
    };
    expect(await width({ type: 'image', src, width: 50 })).toBeCloseTo(50, 1);
    expect(await width({ type: 'image', src })).toBeCloseTo(3, 1);
    expect(await width({ type: 'plugin', plugin: 'qr', props: { value: 'x', size: 60 } })).toBeCloseTo(60, 1);
    expect(await width({ type: 'columns', gap: 7, widths: [30, 40], columns: ['', ''] })).toBeCloseTo(7, 1);
    expect(await width({ type: 'table', columns: [{ key: 'x', width: 33 }, { key: 'y', width: 21 }], data: [{ x: '', y: '' }] })).toBeCloseTo(54, 1);
    expect(await width([{ type: 'spacer', height: 5 }, { type: 'stack', content: { type: 'image', src, width: 40, margin: { left: 3, right: 4 } } }])).toBeCloseTo(47, 1);
    expect(await width({ type: 'image', src, width: 40, margin: 5 })).toBeCloseTo(50, 1);
    expect(await width({ type: 'list', items: ['', { type: 'list', items: [''] }] })).toBeCloseTo(36, 1);
  });
  it('handles tables nested many levels deep without slowing down', async () => {
    let content: Content = 'core';
    for (let i = 0; i < 14; i++) content = { type: 'table', columns: [{ key: 'a' }], style: { padding: 1 }, rows: [{ cells: [{ content }] }] };
    const start = performance.now();
    expect(textOf((await run(content)).pages[0]!.ops)).toBe('core');
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it('splits a nested table inside a tall row', async () => {
    const { pages } = await run({ type: 'table', columns: [{ key: 'a' }, { key: 'b' }], rows: [{ cells: [{ content: table({ data: rows(60) }) }, 'side'] }] });
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.map((p) => textOf(p.ops)).join(' ').match(/row\d+\./g)).toEqual(rows(60).map((r) => r.a));
  });
  it('splits a tall first row under a rowspan', async () => {
    const { pages } = await run({ type: 'table', columns: [{ key: 'a' }, { key: 'b' }], rows: [{ cells: [{ content: 'span', rowSpan: 2 }, lines(70)] }, { cells: ['next'] }] });
    const all = pages.map((p) => textOf(p.ops)).join(' ');
    expect(all.match(/line\d+/g)).toHaveLength(70); expect(all.match(/span/g)).toHaveLength(1); expect(all).toContain('next');
  });
});

describe('lists', () => {
  it('numbers items and lets nested lists use their own markers', async () => {
    const t = (await texts([{ type: 'list', ordered: true, start: 3, items: ['a', { type: 'list', ordered: true, items: ['b', { type: 'list', ordered: true, items: ['c'] }] }, { content: 'd', marker: { text: '*' } }, 'e'] }]))[0]!;
    expect(t).toBe('3. a a. b i. c * d 5. e');
    expect((await texts({ type: 'list', marker: ['upper-roman', { format: '({n})' }], items: ['a', { type: 'list', items: ['b'] }] }))[0]).toBe('I. a (1) b');
    expect((await texts({ type: 'list', marker: 'upper-alpha', items: ['a', 'b'] }))[0]).toBe('A. a B. b');
  });
  it('indents wrapped lines, and items that cross a page keep their indent without a second marker', async () => {
    const { pages } = await run([lines(24), { type: 'list', ordered: true, items: [{ content: 'word '.repeat(150) }] }]);
    expect(pages.length).toBeGreaterThan(1);
    const xs = pages.flatMap((p) => boxes(p.ops).filter((b) => b.text.startsWith('word')).map((b) => b.x));
    expect(new Set(xs.map((x) => x.toFixed(3))).size).toBe(1);
    expect(xs[0]).toBeGreaterThan(20 + 17);
    expect(pages.map((p) => textOf(p.ops)).join(' ').match(/1\./g)).toHaveLength(1);
  });
  it('widens the indent for long markers', async () => {
    const { pages } = await run({ type: 'list', marker: 'upper-roman', start: 3888, items: ['x'] });
    const [m, x] = boxes(pages[0]!.ops);
    expect(m!.x).toBeGreaterThanOrEqual(20 - 0.01); expect(x!.x).toBeGreaterThan(m!.right);
  });
});

describe('images and plugins', () => {
  it('reports missing images, or shows a placeholder', async () => {
    await expect(run({ type: 'image', src: 'logo' })).rejects.toMatchObject({ code: 'IMAGE_ERROR', path: 'content.src' });
    const r = await run({ type: 'image', src: 'logo', onMissing: 'placeholder' });
    expect(r.pdf.warnings[0]!.code).toBe('IMAGE_MISSING'); expect(boxes(r.pages[0]!.ops)).toHaveLength(2);
    await expect(run({ type: 'image', src: 'https://nope.example/a.png' })).rejects.toMatchObject({ code: 'RESOURCE_BLOCKED' });
    const blocked = await run([{ type: 'image', src: 'https://nope.example/a.png', onMissing: 'placeholder' }, { type: 'table', columns: [{ key: 'a', renderer: 'i' }], data: [{ a: 1 }] }], {}, { renderers: { i: () => ({ type: 'image', src: 'https://nope.example/b.png', onMissing: 'placeholder' }) } });
    expect(blocked.pdf.warnings).toHaveLength(2);
  });
  it('sizes and aligns images', async () => {
    const src = (documents.mixed.sections![0]!.content as Block[])[1] as { src: string };
    const img = async (o: object): Promise<number[]> => { const b = boxes((await run({ type: 'image', src: src.src, ...o })).pages[0]!.ops)[0]!; return [b.x, b.right - b.x, b.bottom - b.y].map((n) => Math.round(n * 10) / 10); };
    expect(await img({ width: 40 })).toEqual([20, 40, 30]);
    expect(await img({ height: 30, align: 'end' })).toEqual([237.6, 40, 30]);
    expect(await img({ width: 40, height: 40 })).toEqual([20, 40, 30]);
    expect(await img({ width: 40, height: 40, fit: 'fill', align: 'center' })).toEqual([128.8, 40, 40]);
    expect(await img({ width: 30, height: 30, fit: 'cover' })).toEqual([15, 40, 30]);
    expect((await img({ width: 900 }))[1]).toBeCloseTo(257.6, 1);
    const tall = await run({ type: 'image', src: src.src, width: 200, height: 900, fit: 'fill' });
    expect(tall.pdf.warnings[0]!.code).toBe('CONTENT_SCALED');
  });
  it('reports plugin problems', async () => {
    const block = (plugin: string): Block => ({ type: 'plugin', plugin, props: {} });
    await expect(run(block('none'))).rejects.toThrow(/no plugin named "none"/);
    const p = (o: object): CreateOptions => ({ plugins: [{ name: 'p', measure: () => ({ width: 10, height: 10 }), draw: () => [], ...o }] });
    await expect(run(block('p'), {}, p({ measure: () => ({ width: NaN, height: 1 }) }))).rejects.toThrow(/invalid size/);
    await expect(run(block('p'), {}, p({ draw: () => { throw new Error('boom'); } }))).rejects.toMatchObject({ code: 'PLUGIN_ERROR', message: expect.stringContaining('boom') });
    const wide = await run(block('p'), {}, p({ measure: () => ({ width: 9999, height: 9999 }) }));
    expect(wide.pdf.warnings.map((w) => w.code)).toContain('CONTENT_SCALED');
  });
  it('draws text and image watermarks inside the page', async () => {
    const src = ((documents.mixed.sections![0]!.content as Block[])[1] as { src: string }).src;
    for (const watermark of [{ text: 'A VERY LONG CONFIDENTIAL WATERMARK' }, { image: src }]) {
      const { pages } = await run('x', { watermark });
      const b = boxes(pages[0]!.ops).slice(1);
      expect(b.length).toBeGreaterThan(0);
      for (const x of b) { expect(x.x).toBeGreaterThan(0); expect(x.right).toBeLessThan(297.7); expect(x.y).toBeGreaterThan(0); expect(x.bottom).toBeLessThan(419.6); }
    }
  });
});

describe('other behaviour', () => {
  it('reads bare lengths in the document unit', async () => expect(boxes((await run([{ type: 'spacer', height: 10 }, { type: 'divider' }], { unit: 'mm', page: { margin: 10 } })).pages[0]!.ops)[0]!.y).toBeCloseTo(56.7 + 0.4, 0));
  it('continues content longer than the tallest page a viewer accepts', async () => {
    const { pages } = await run(lines(1500), { page: { size: 'Receipt80' } });
    expect(pages).toHaveLength(2); expect(pages[0]!.height).toBeLessThanOrEqual(14400); expect(pages[1]!.height).toBeLessThan(6000);
  });
  it('handles missing glyphs as configured', async () => {
    const r = await run('漢字');
    expect(r.pdf.warnings.map((w) => w.message)).toEqual([expect.stringContaining('U+6F22'), expect.stringContaining('U+5B57')]);
    await expect(run('漢', {}, { onMissingGlyph: 'error' })).rejects.toMatchObject({ code: 'MISSING_GLYPH', path: 'content' });
  });
  it('can be cancelled', async () => {
    await expect(run('x', {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ABORTED' });
    const c = new AbortController();
    setTimeout(() => c.abort(), 60);
    await expect(run(table({ data: rows(60_000) }), {}, { signal: c.signal })).rejects.toMatchObject({ code: 'ABORTED' });
  });
  it('rejects bad options', async () => {
    await expect(createPdf({ schemaVersion: 1, content: 'x' }, { font: {} } as never)).rejects.toThrow(/options\.font: unknown option/);
    await expect(createPdf({ schemaVersion: 1, content: 'x' }, { fonts: { A: {} } } as never)).rejects.toThrow(/fonts\.A: the family has no regular font/);
    await expect(createPdf({ schemaVersion: 1, content: { type: 'x' } } as never)).rejects.toMatchObject({ code: 'INVALID_FIELD', path: 'content.type' });
  });
  it('mirrors columns and tables for right-to-left documents', async () => {
    const { pages } = await run([{ type: 'columns', columns: ['L', 'R'] }, table({ data: [{ a: 'one', b: 'two' }] })], { defaultStyle: { direction: 'rtl' } });
    const at = (t: string): number => boxes(pages[0]!.ops).find((b) => b.text === t)!.x;
    expect(at('L')).toBeGreaterThan(at('R')); expect(at('one')).toBeGreaterThan(at('two'));
  });
  it('justifies all lines but the last', async () => {
    const { pages } = await run({ type: 'text', text: 'word '.repeat(60), style: { align: 'justify', underline: true, strike: true, background: '#eeeeee' } });
    const bars = boxes(pages[0]!.ops).filter((b) => b.kind === 'path').map((b) => b.right);
    expect(bars.filter((r) => Math.abs(r - 277.64) < 0.1).length).toBeGreaterThan(6);
  });
});

describe('columns that fill the page exactly', () => {
  const warningsFor = async (content: Content): Promise<string[]> => (await createPdf({ schemaVersion: 1, content })).warnings.map((w) => w.code);
  it('are not reported as too wide because of rounding', async () => {
    for (let gap = 0; gap < 20; gap++) for (const widths of [['1fr', '2fr'], ['1fr', '1fr', '1fr'], ['30%', '1fr', '3fr'], ['3fr', '7fr']] as const)
      expect(await warningsFor({ type: 'columns', columns: widths.map(() => 'a'), widths, gap }), `${widths.join()} gap ${gap}`).toEqual([]);
  });
  it('are reported when they really are too wide', async () => {
    expect(await warningsFor({ type: 'columns', columns: ['a', 'b'], widths: ['15cm', '15cm'] })).toEqual(['COLUMNS_REDUCED']);
  });
});
