import { describe, expect, it } from 'vitest';
import { FontBook, type LoadedFamily } from '../../src/text/fontbook.js';
import { EmbeddedFace, parseFont, StandardFace, winAnsiCode } from '../../src/text/fonts.js';
import { breakLines, prepare, type Line } from '../../src/text/paragraph.js';
import { baseStyle, mergeStyle, type Style } from '../../src/text/style.js';
import { toLetters, toRoman } from '../../src/layout/list.js';
import { resolveTracks } from '../../src/layout/tracks.js';
import { fonts, latinBytes } from '../helpers/fonts.js';

const warned: string[] = [];
const book = new FontBook(new Map(Object.entries(fonts)) as unknown as Map<string, LoadedFamily>, (c) => warned.push(c));
const base = baseStyle(book);
const all = mergeStyle(base, { font: ['Latin', 'Devanagari', 'Arabic', 'Hebrew'] }, 'pt', book);
const wrap = (text: string, width: number, style: Style = base, codes: string[] = []): Line[] => {
  const w = (c: string): void => void codes.push(c);
  return breakLines(prepare([{ text, style }], style, w), width, w);
};
const str = (l: Line): string => l.pieces.map((p) => p.shaped.text).join('');

describe('measurement', () => {
  it('uses the standard font metrics', () => {
    const s = new StandardFace('Helvetica').shape('Hi', false, undefined, true);
    expect(s.width).toBeCloseTo(0.722 + 0.222, 6);
    expect(new StandardFace('Courier-Bold').shape('abc', false, undefined, true).width).toBeCloseTo(1.8, 9);
    expect(new StandardFace('Helvetica-Oblique').ascent).toBeCloseTo(0.718, 6);
  });
  it('encodes WinAnsi', () => { expect(winAnsiCode(0x20ac)).toBe(128); expect(winAnsiCode(0x928)).toBeUndefined(); });
  it('shapes embedded fonts: kerning, ligature-free letter spacing, conjuncts', () => {
    const f = new EmbeddedFace('x', latinBytes, 'x');
    expect(f.shape('AV', false, undefined, true).width).toBeLessThan(f.shape('A', false, undefined, true).width + f.shape('V', false, undefined, true).width);
    const deva = new EmbeddedFace('d', fonts['Devanagari']!.regular as Uint8Array, 'd').shape('श्रेष्ठ', false, undefined, true);
    expect(deva.ids).toEqual([317, 40, 469]); // The same glyphs that HarfBuzz gives.
    expect(deva.cluster).toEqual([0, 3, 4]);
  });
  it('measures letter spacing', () => {
    const s = mergeStyle(base, { letterSpacing: 2 }, 'pt', book);
    expect(wrap('abc', 999, s)[0]!.width).toBeCloseTo(wrap('abc', 999)[0]!.width + 6, 6);
  });
  it('rejects unusable fonts', () => {
    expect(() => parseFont(new Uint8Array(100), 'f')).toThrow(/could not be read/);
    expect(() => parseFont(new TextEncoder().encode('ttcfxxxxxxx'), 'f')).toThrow(/collection/);
    expect(() => parseFont(latinBytes.slice(0, 500), 'f')).toThrow(/could not be read/);
    expect(() => book.chain('Nope', false, false)).toThrow(/unknown font "Nope"/);
  });
  it('warns about a missing variant only when it is used', () => {
    warned.length = 0;
    const s = mergeStyle(all, { bold: true }, 'pt', book);
    wrap('latin', 999, s); expect(warned).toEqual([]);
    wrap('नेपाल', 999, s); expect(warned).toEqual(['FONT_VARIANT_MISSING']);
  });
});

describe('wrapping', () => {
  it('breaks at spaces and drops trailing ones', () => {
    const lines = wrap('aaa bbb ccc', 40);
    expect(lines.map(str)).toEqual(['aaa bbb', 'ccc']);
    expect(lines.map((l) => l.last)).toEqual([false, true]);
  });
  it('keeps every line inside the width', () => { for (const l of wrap('Lorem ipsum dolor-sit amet, consectetur '.repeat(20), 77)) expect(l.width).toBeLessThanOrEqual(77.001); });
  it('honours line breaks, tabs and empty lines', () => expect(wrap('a\r\n\n\tb', 99).map(str)).toEqual(['a', '', '    b']));
  it('breaks very long words without losing characters', () => {
    const word = 'x'.repeat(5000);
    const lines = wrap(word, 50);
    expect(lines.map(str).join('')).toBe(word);
    for (const l of lines) expect(l.width).toBeLessThanOrEqual(50.001);
  });
  it('never splits a conjunct when it breaks a long Devanagari word', () => {
    const word = 'क्षत्रियश्रेष्ठ'.repeat(6);
    const lines = wrap(word, 30, all).map(str);
    expect(lines.join('')).toBe(word);
    for (const l of lines) { expect(l).not.toMatch(/^\p{M}/u); expect(l).not.toMatch(/्$/u); }
  });
  it('reports a character wider than the line', () => { const codes: string[] = []; expect(wrap('WW', 3, base, codes)).toHaveLength(2); expect(codes).toContain('TEXT_OVERFLOW'); });
  it('shows soft hyphens only where the line breaks', () => {
    expect(wrap('aaaa\u00adbbbb', 500).map(str)).toEqual(['aaaabbbb']);
    expect(wrap('aaaa\u00adbbbb', 30).map(str)).toEqual(['aaaa-', 'bbbb']);
  });
  it('keeps a combining mark that follows a space', () => expect(wrap('( ि', 30, all).map(str).join('')).toContain('ि'));
  it('does not break at a no-break space', () => expect(wrap('10\u00a0km 10\u00a0km', 45).map(str)).toEqual(['10\u00a0km', '10\u00a0km']));
  it('falls back to a font that has the glyph', () => {
    const line = wrap('ab नेपाल שלום', 999, all)[0]!;
    expect([...new Set(line.pieces.map((p) => p.face.key))]).toEqual(['Latin/regular', 'Devanagari/regular', 'Hebrew/regular']);
  });
  it('puts right-to-left text in visual order', () => {
    const line = wrap('שלום 123 (עולם)', 999, all)[0]!;
    expect(line.rtl).toBe(true);
    expect(str(line).indexOf('123')).toBeGreaterThan(str(line).indexOf('עולם'));
  });
  it('reports missing glyphs and dictionary scripts', () => {
    const codes: string[] = [];
    wrap('漢 ภาษา', 999, base, codes);
    expect(codes).toContain('MISSING_GLYPH'); expect(codes).toContain('LINE_BREAKING_LIMITED');
  });
  it('respects an explicit line height', () => expect(wrap('a', 99, mergeStyle(base, { lineHeight: 2 }, 'pt', book))[0]!.height).toBeCloseTo(20, 9));
});

describe('list markers', () => {
  it.each([[1, 'a'], [26, 'z'], [27, 'aa'], [702, 'zz'], [703, 'aaa'], [0, '0']] as const)('letter %d is %s', (n, s) => expect(toLetters(n)).toBe(s));
  it.each([[1, 'i'], [4, 'iv'], [1994, 'mcmxciv'], [3999, 'mmmcmxcix'], [4000, '4000'], [0, '0']] as const)('roman %d is %s', (n, s) => expect(toRoman(n)).toBe(s));
});

describe('column widths', () => {
  const t = (track: string | number, min = 10, max = 50, extra = {}): Parameters<typeof resolveTracks>[0][number] => ({ track: track as 'auto', grow: false, measure: () => ({ min, max }), ...extra });
  const w = (...s: ReturnType<typeof t>[]): number[] => resolveTracks(s, 200, 'pt').widths.map((x) => Math.round(x * 100) / 100);
  it('mixes fixed, percentage, auto and flexible', () => expect(w(t(40), t('25%'), t('auto'), t('1fr'))).toEqual([40, 50, 50, 60]));
  it('shares space by weight but respects content', () => { expect(w(t('1fr'), t('3fr'))).toEqual([50, 150]); expect(w(t('1fr', 120), t('1fr'))).toEqual([120, 80]); });
  it('shrinks auto columns towards their minimum', () => expect(w(t('auto', 20, 300), t('auto', 20, 100))).toEqual([20 + (280 * 160) / 360, 20 + (80 * 160) / 360].map((x) => Math.round(x * 100) / 100)));
  it('grows columns without a width', () => expect(w(t('auto', 1, 30, { grow: true }), t('auto', 1, 10, { grow: true }))).toEqual([150, 50]));
  it('applies minimum and maximum widths', () => { expect(w(t('1fr', 5, 5, { maxWidth: 30 }), t('1fr'))).toEqual([30, 170]); expect(w(t('auto', 5, 5, { minWidth: 70 }))).toEqual([70]); });
  it('reports overflow by exceeding the available width', () => expect(w(t('auto', 150, 300), t('auto', 150, 300))).toEqual([150, 150]));
});
