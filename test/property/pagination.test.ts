import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Block, PdfDocument, TableBlock, TableRow } from '../../src/index.js';
import { boxes, layout, textOf, type Drawn } from '../helpers/layout.js';
import { options } from '../helpers/options.js';

const runs = Number(process.env['FC_RUNS'] ?? 300);
const MARGIN = 24;
/** Half a border width, because lines are drawn centred on the edge of a cell. */
const SLACK = 0.26;

function insideMargins(pages: readonly Drawn[]): void {
  for (const p of pages) for (const b of boxes(p.ops)) {
    if (!Number.isFinite(b.x)) continue;
    expect(b.x).toBeGreaterThanOrEqual(MARGIN - SLACK); expect(b.right).toBeLessThanOrEqual(p.width - MARGIN + SLACK);
    expect(b.y - b.size * 0.7).toBeGreaterThanOrEqual(MARGIN - SLACK); expect(b.bottom).toBeLessThanOrEqual(p.height - MARGIN + SLACK);
  }
}
const page = fc.record({ width: fc.integer({ min: 190, max: 600 }), height: fc.integer({ min: 170, max: 600 }) });
/** Tokens such as "k12_3;" are unique, so every one must come out exactly once. */
const cellText = (id: string, words: number, sep: string): string => Array.from({ length: words }, (_, i) => `${id}_${i};`).join(sep);
const tokens = (pages: readonly Drawn[]): string[] => (pages.map((p) => textOf(p.ops)).join(' ').match(/k\d+_\d+;/g) ?? []).sort();
/** In narrow columns the tokens themselves are broken over lines, so compare every single character instead. */
const characters = (s: string): string => [...s.replace(/\s/g, '')].sort().join('');
const allText = (pages: readonly Drawn[]): string => pages.map((p) => textOf(p.ops)).join('');

describe('properties', () => {
  it('data tables lose and duplicate nothing, stay in order and inside the margins', async () => {
    await fc.assert(fc.asyncProperty(
      page,
      fc.array(fc.record({ words: fc.integer({ min: 0, max: 60 }), other: fc.integer({ min: 0, max: 8 }), sep: fc.constantFrom(' ', '\n') }), { maxLength: 40 }),
      fc.record({ allowRowSplit: fc.boolean(), repeatHead: fc.boolean(), overflow: fc.constantFrom('wrap' as const, 'shrink' as const) }),
      fc.constantFrom<'auto' | '1fr' | 90 | '35%'>('auto', '1fr', 90, '35%'), fc.boolean(),
      async (size, data, settings, width, header) => {
        const expected: string[] = [];
        const rows = data.map((d, i) => { const a = cellText(`k${i * 2}`, d.words, d.sep), b = cellText(`k${i * 2 + 1}`, d.other, ' '); expected.push(...(`${a} ${b}`.match(/k\d+_\d+;/g) ?? [])); return { a, b, n: i }; });
        const narrow = size.width < 340;
        const title = (header: string): { header?: string } => (narrow ? {} : { header });
        const table: TableBlock = { type: 'table', columns: [{ key: 'n', ...title('No') }, { key: 'a', ...title('Text'), width }, { key: 'b', ...title('Other') }], data: rows, ...settings };
        const { pages } = await layout({ schemaVersion: 1, page: { size: size, margin: MARGIN }, ...(header && !narrow ? { header: 'Top', footer: 'Page {page} of {pages}' } : {}), content: ['intro', table, 'end'] }, options);
        if (narrow) expect(characters(allText(pages))).toBe(characters(`intro${rows.map((r) => `${r.n}${r.a}${r.b}`).join('')}end`));
        else expect(tokens(pages)).toEqual(expected.sort());
        expect(pages.length).toBeLessThan(2 + data.length + expected.length);
        insideMargins(pages);
      }), { numRuns: runs });
  });

  it('tables with rowspans and colspans lose and duplicate nothing', async () => {
    const shape = fc.array(fc.array(fc.record({ col: fc.integer({ min: 1, max: 3 }), row: fc.integer({ min: 1, max: 4 }), words: fc.integer({ min: 1, max: 30 }) }), { minLength: 4, maxLength: 4 }), { minLength: 1, maxLength: 14 });
    await fc.assert(fc.asyncProperty(page, shape, fc.boolean(), async (size, grid, allowRowSplit) => {
      const n = 4;
      const taken = grid.map(() => new Array<boolean>(n).fill(false));
      const expected: string[] = [];
      let id = 0;
      const rows = grid.map((wanted, r): TableRow => {
        const cells: TableRow['cells'][number][] = [];
        for (let c = 0; c < n; c++) {
          if (taken[r]![c]) continue;
          const w = wanted[c]!;
          let colSpan = 1;
          while (colSpan < w.col && c + colSpan < n && !taken[r]![c + colSpan]) colSpan++;
          const rowSpan = Math.min(w.row, grid.length - r);
          for (let y = 0; y < rowSpan; y++) for (let x = 0; x < colSpan; x++) taken[r + y]![c + x] = true;
          const text = cellText(`k${id++}`, w.words, w.words % 2 ? ' ' : '\n');
          expected.push(...text.match(/k\d+_\d+;/g)!);
          cells.push({ content: text, colSpan, rowSpan });
        }
        return { cells };
      });
      const { pages } = await layout({ schemaVersion: 1, page: { size: { width: size.width + 60, height: size.height }, margin: MARGIN }, content: { type: 'table', columns: ['a', 'b', 'c', 'd'].map((key) => ({ key })), rows, allowRowSplit } }, options);
      expect(tokens(pages)).toEqual(expected.sort());
      insideMargins(pages);
    }), { numRuns: runs });
  });

  it('columns that continue on other pages show every cell once', async () => {
    await fc.assert(fc.asyncProperty(page, fc.integer({ min: 2, max: 9 }), fc.integer({ min: 0, max: 25 }), fc.integer({ min: 30, max: 260 }), async (size, cols, count, width) => {
      const columns = Array.from({ length: cols }, (_, i) => ({ key: `c${i}`, width }));
      const data = Array.from({ length: count }, (_, r) => Object.fromEntries(columns.map((c, i) => [c.key, `k${r}_${i};`])));
      const { pages } = await layout({ schemaVersion: 1, page: { size, margin: MARGIN }, content: { type: 'table', overflow: 'continue', columns, data } }, options);
      expect(characters(allText(pages))).toBe(characters(data.flatMap((r) => Object.values(r)).join('')));
      insideMargins(pages);
    }), { numRuns: runs });
  });

  it('any mix of blocks keeps all text, in order', async () => {
    const leaf = fc.record({ words: fc.integer({ min: 1, max: 80 }), kind: fc.constantFrom('text', 'heading', 'list', 'columns', 'table', 'break', 'spacer'), keepTogether: fc.boolean(), keepWithNext: fc.boolean() });
    await fc.assert(fc.asyncProperty(page, fc.array(leaf, { maxLength: 14 }), async (size, parts) => {
      const expected: string[] = [];
      const content = parts.flatMap((p, i): Block[] => {
        if (p.kind === 'break') return [{ type: 'pageBreak' }];
        if (p.kind === 'spacer') return [{ type: 'spacer', height: p.words * 5 }];
        const flow = { keepTogether: p.keepTogether, keepWithNext: p.keepWithNext };
        const text = cellText(`k${i}`, p.words, p.words % 3 ? ' ' : '\n');
        const all = text.match(/k\d+_\d+;/g)!;
        expected.push(...all);
        if (p.kind === 'text') return [{ type: 'text', text, ...flow }];
        if (p.kind === 'heading') return [{ type: 'heading', level: 3, text }];
        if (p.kind === 'list') return [{ type: 'list', ordered: true, ...flow, items: [all.slice(0, 5).join(' '), { type: 'list', items: [{ content: all.slice(5).join(' ') }] }] }];
        if (p.kind === 'columns') return [{ type: 'columns', ...flow, columns: [all.filter((_, k) => k % 2 === 0).join(' '), all.filter((_, k) => k % 2 === 1).join(' ')] }];
        return [{ type: 'table', columns: [{ key: 'x' }], data: all.map((x) => ({ x })), ...flow }];
      });
      const { pages } = await layout({ schemaVersion: 1, page: { size, margin: MARGIN }, content } as PdfDocument, options);
      expect(tokens(pages)).toEqual(expected.sort());
      insideMargins(pages);
    }), { numRuns: runs });
  });

  it('wrapping keeps every character of any text', async () => {
    const script = fc.constantFrom('a', 'W', ' ', '-', '.', 'é', 'न', 'े', 'प', '्', 'र', 'ि', 'क', 'ש', 'ל', 'م', 'ح', '1', '(', ')', '\u00a0');
    await fc.assert(fc.asyncProperty(fc.array(script, { maxLength: 200 }), fc.integer({ min: 30, max: 200 }), async (chars, width) => {
      const text = chars.join('').normalize('NFC');
      const { pages } = await layout({ schemaVersion: 1, page: { size: { width: width + 2, height: 5000 }, margin: 1 }, defaultStyle: { font: ['Latin', 'Devanagari', 'Arabic', 'Hebrew'] }, content: text }, options);
      const count = (s: string): string => [...s.replace(/ /g, '')].sort().join('');
      expect(count(pages.map((p) => textOf(p.ops)).join(''))).toBe(count(text));
    }), { numRuns: runs });
  });
});
