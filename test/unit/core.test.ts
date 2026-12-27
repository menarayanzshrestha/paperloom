import { describe, expect, it } from 'vitest';
import { formatDate, formatNumber, formatValue } from '../../src/core/format.js';
import { isLength, PAGE_SIZE_NAMES, resolvePage, sidesPt, toPt } from '../../src/core/units.js';
import { validate, type PaperloomError } from '../../src/index.js';

describe('units', () => {
  it.each([['1in', 72], ['25.4mm', 72], ['2.54cm', 72], ['96px', 72], ['12pt', 12], ['.5in', 36], ['-2pt', -2]] as const)('%s is %d pt', (v, pt) => expect(toPt(v)).toBeCloseTo(pt, 9));
  it('uses the document unit for bare numbers', () => { expect(toPt(10, 'mm')).toBeCloseTo(28.346, 3); expect(toPt(10)).toBe(10); });
  it('rejects things that are not lengths', () => { for (const v of ['12', '1 mm', 'abc', NaN, Infinity, null, '1em']) expect(isLength(v)).toBe(false); expect(() => toPt('9em' as never)).toThrow(/not a length/); });
  it('fills missing sides', () => { expect(sidesPt({ left: 5 }, 'pt', 2)).toEqual({ top: 2, right: 2, bottom: 2, left: 5 }); expect(sidesPt(3, 'pt')).toEqual({ top: 3, right: 3, bottom: 3, left: 3 }); });
  it('knows every page size', () => {
    expect(PAGE_SIZE_NAMES).toHaveLength(27);
    for (const n of PAGE_SIZE_NAMES) { const g = resolvePage({ size: n as 'A4' }, 'pt', 'page'); expect(g.width).toBeGreaterThan(70); expect(g.height).toBeGreaterThanOrEqual(g.width); }
    expect(resolvePage({ size: 'A4' }, 'pt', 'page')).toMatchObject({ width: expect.closeTo(595.28, 1), height: expect.closeTo(841.89, 1) });
    expect(resolvePage({ size: 'A0' }, 'pt', 'page').height).toBeCloseTo(3370.39, 1);
    expect(resolvePage({ size: 'Receipt58' }, 'pt', 'page')).toMatchObject({ width: expect.closeTo(164.41, 1), auto: true });
  });
  it('swaps sides for orientation and keeps custom sizes as given', () => {
    expect(resolvePage({ size: 'Letter', orientation: 'landscape' }, 'pt', 'p')).toMatchObject({ width: 792, height: 612 });
    expect(resolvePage({ size: { width: 300, height: 100 } }, 'pt', 'p')).toMatchObject({ width: 300, height: 100 });
    expect(resolvePage({ size: { width: 300, height: 100 }, orientation: 'portrait' }, 'pt', 'p')).toMatchObject({ width: 100, height: 300 });
  });
  it('explains impossible pages', () => {
    expect(() => resolvePage({ size: 'A10', margin: '20mm' }, 'pt', 'page')).toThrow(/page\.margin: .*no room/);
    expect(() => resolvePage({ size: 'Receipt80', orientation: 'landscape' }, 'pt', 'page')).toThrow(/cannot be landscape/);
  });
});

describe('formatting', () => {
  it('groups numbers', () => {
    expect(formatNumber(1234567.891, 2, ',', '.', 'thousand')).toBe('1,234,567.89');
    expect(formatNumber(1234567.891, 2, ',', '.', 'indian')).toBe('12,34,567.89');
    expect(formatNumber(-999, 0, ',', '.', 'indian')).toBe('-999');
    expect(formatNumber(-0.001, 2, ',', '.', 'thousand')).toBe('0.00');
    expect(formatNumber(1e21, undefined, ',', '.', 'thousand')).toBe('1,000,000,000,000,000,000,000');
    expect(formatNumber(1.5, undefined, '.', ',', 'thousand')).toBe('1,5');
  });
  const f = (v: never, format: object, extra = {}): string => formatValue(v, format as never, {}, extra, () => 'x');
  it('formats values', () => {
    expect(f(-5 as never, { type: 'currency', symbol: '$' })).toBe('-$5.00');
    expect(f(0.256 as never, { type: 'percent', decimals: 1 })).toBe('25.6%');
    expect(f('2026-03-05T23:30:00' as never, { type: 'date', pattern: "d MMM yyyy 'at' HH:mm" })).toBe('5 Mar 2026 at 23:30');
    expect(f(null as never, { type: 'number' })).toBe('');
    expect(f(3 as never, { type: 'custom', name: 'x2' }, { x2: (v: number) => String(v * 2) })).toBe('6');
    expect(formatValue(true, undefined, {}, undefined, () => 'x')).toBe('true');
  });
  it('covers every date token', () => expect(formatDate(new Date(Date.UTC(2026, 8, 7, 4, 5, 6)), 'yyyy yy MMMM MMM MM M dd d HH H mm ss')).toBe('2026 26 September Sep 09 9 07 7 04 4 05 06'));
  it('rejects wrong values', () => {
    expect(() => f('a' as never, { type: 'number' })).toThrow(/needs a number/);
    expect(() => f('nope' as never, { type: 'date', pattern: 'd' })).toThrow(/not a date/);
    expect(() => f(1 as never, { type: 'custom', name: 'none' })).toThrow(/no formatter named/);
    expect(() => f(1 as never, { type: 'custom', name: 'bad' }, { bad: () => 5 })).toThrow(/did not return a string/);
    expect(() => formatValue({ a: 1 }, undefined, {}, undefined, () => 'x')).toThrow(/object or array/);
  });
});

describe('validation', () => {
  const errors = (doc: unknown): readonly PaperloomError[] => { const r = validate(doc); return r.ok ? [] : r.errors; };
  const content = (c: unknown): readonly PaperloomError[] => errors({ schemaVersion: 1, content: c });
  it('accepts a full document', () => expect(errors({ schemaVersion: 1, unit: 'mm', page: { size: { width: 80, height: 'auto' }, margin: { left: 3 } }, header: { first: null, default: () => 'x' }, metadata: { keywords: ['a'], createdAt: '2026-01-01' }, content: [{ type: 'stack', content: [{ type: 'pageBreak' }] }] })).toEqual([]));
  it.each([
    [{ type: 'text', text: 5 }, 'content.text'], [{ type: 'txt' }, 'content.type'], [[{ type: 'heading', level: 7, text: 'x' }], 'content[0].level'],
    [{ type: 'text', text: 'x', colour: 'red' }, 'content.colour'], [{ type: 'text', text: 'x', style: { color: 'red' } }, 'content.style.color'],
    [{ type: 'table', columns: [{ key: 'a', width: '5em' }] }, 'content.columns[0].width'], [{ type: 'table', columns: [] }, 'content.columns'],
    [{ type: 'table', columns: [{ key: 'a' }, { key: 'a' }] }, 'content.columns[1].key'], [{ type: 'table', columns: [{ key: 'a' }], data: [1] }, 'content.data[0]'],
    [{ type: 'table', columns: [{ key: 'a' }], data: [], rows: [] }, 'content'], [{ type: 'table', columns: [{ key: 'a' }], rows: [], totals: [{ label: 'T', columns: { a: 'sum' } }] }, 'content.totals'],
    [{ type: 'table', columns: [{ key: 'a' }, { key: 'b' }], data: [], totals: [{ label: 'T', columns: { z: 'sum' } }] }, 'content.totals[0].columns.z'],
    [{ type: 'table', columns: [{ key: 'a' }], repeatColumns: 1 }, 'content.repeatColumns'], [{ type: 'table', columns: [{ key: 'a', minWidth: 9, maxWidth: 2 }] }, 'content.columns[0].minWidth'],
    [{ type: 'table', columns: [{ key: 'a' }], rows: [{ cells: [{ content: { type: 'pageBreak' } }] }] }, 'content.rows[0].cells[0].content'],
    [{ type: 'columns', columns: ['a'], widths: [1, 2] }, 'content.widths'], [{ type: 'columns', columns: [{ type: 'text', text: 'x', breakBefore: 'page' }] }, 'content.columns[0].breakBefore'],
    [{ type: 'list', items: [{ type: 'text', text: 'x' }] }, 'content.items[0]'], [{ type: 'list', items: [], marker: { format: 'x' } }, 'content.marker.format'], [{ type: 'list', items: [], marker: 'star' }, 'content.marker'],
    [{ type: 'text', text: [{ text: 'x', link: 'javascript:alert(1)' }] }, 'content.text[0].link'], [{ type: 'image', src: 'x', width: -5 }, 'content.width'],
    [{ type: 'table', columns: [{ key: 'a', format: { type: 'nope' } }] }, 'content.columns[0].format.type'], [{ type: 'table', columns: [{ key: 'a', format: 'x' }] }, 'content.columns[0].format'],
  ])('reports %j at %s', (c, path) => { const e = content(c); expect(e.map((x) => x.path)).toContain(path); expect(e[0]!.hint).not.toBe(''); });
  it('checks the document itself', () => {
    expect(errors(null)[0]!.code).toBe('INVALID_FIELD');
    expect(errors({ schemaVersion: 2, content: '' })[0]!.code).toBe('UNSUPPORTED_SCHEMA');
    expect(errors({ schemaVersion: 1 })[0]!.message).toMatch(/no content/);
    expect(errors({ schemaVersion: 1, content: 'a', sections: [{ content: 'b' }] })[0]!.message).toMatch(/cannot be used together/);
    expect(errors({ schemaVersion: 1, page: { size: 'A11' }, content: '' })[0]!.path).toBe('page.size');
    expect(errors({ schemaVersion: 1, watermark: { image: 'a', angle: 3 }, content: '' })[0]!.path).toBe('watermark.angle');
    expect(errors({ schemaVersion: 1, metadata: { createdAt: 'yesterday' }, content: '' })[0]!.path).toBe('metadata.createdAt');
  });
  it('survives circular and hostile input', () => {
    const loop: unknown[] = []; loop.push({ type: 'stack', content: loop });
    expect(content(loop)[0]!.message).toMatch(/nested more than/);
    expect(content(JSON.parse('{"type":"text","text":"x","__proto__":{"a":1}}'))[0]!.path).toContain('__proto__');
    expect(content({ type: 'constructor' })[0]!.path).toBe('content.type');
    expect(content(Array.from({ length: 500 }, () => ({})))).toHaveLength(100);
  });
});
