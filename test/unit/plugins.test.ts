import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from '@zxing/library';
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { barcode, eanCheckDigit } from '../../src/plugins/barcode.js';
import { encodeQr, qr } from '../../src/plugins/qr.js';
import { parsePath, svg } from '../../src/plugins/svg.js';
import type { DrawOp } from '../../src/index.js';
import { boxes } from '../helpers/layout.js';

const scan = (text: string, level: 'L' | 'M' | 'Q' | 'H'): string | undefined => {
  const grid = encodeQr(text, level);
  const s = 4, n = (grid.length + 8) * s;
  const px = new Uint8ClampedArray(n * n * 4).fill(255);
  grid.forEach((row, y) => row.forEach((dark, x) => { if (dark) for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) px.set([0, 0, 0], (((y + 4) * s + a) * n + (x + 4) * s + b) * 4); }));
  return jsQR(px, n, n)?.data;
};
describe('qr', () => {
  it.each(['L', 'M', 'Q', 'H'] as const)('is readable at level %s from small to large', (level) => {
    for (const n of [1, 20, 60, 130, 300, 700, 1200]) { const t = 'paperloom-'.repeat(200).slice(0, n); expect(scan(t, level)).toBe(t); }
  });
  it('stores UTF-8', () => expect(scan('नमस्ते €5', 'M')).toBe('नमस्ते €5'));
  it('rejects bad props', () => {
    expect(() => encodeQr('x'.repeat(3000), 'L')).toThrow(/too long/);
    const p = qr();
    for (const bad of [{}, { value: 'x', level: 'Z' }, { value: 'x', quietZone: -1 }, { value: 'x', size: 'big' }, { value: 'x', color: 'red' }, { value: 'x', foo: 1 }, 'x']) expect(() => p.validate!(bad as never, 'props')).toThrow(/props/);
  });
});

function read(ops: readonly DrawOp[], format: BarcodeFormat, width: number): string {
  const s = 4, w = Math.round(width * s), h = 40;
  const px = new Uint8ClampedArray(w * h).fill(255);
  const d = (ops[0] as Extract<DrawOp, { op: 'path' }>).d;
  for (let i = 0; i < d.length; i += 5) { const from = Math.round((d[i]![1] as number) * s), to = Math.round((d[i + 1]![1] as number) * s); for (let y = 0; y < h; y++) px.fill(0, y * w + from, y * w + to); }
  const reader = new MultiFormatReader();
  reader.setHints(new Map<DecodeHintType, unknown>([[DecodeHintType.POSSIBLE_FORMATS, [format]]]));
  return reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(px, w, h)))).getText();
}
describe('barcode', () => {
  const b = barcode();
  it.each([['code128', 'SHOP-000123'], ['code128', '12345678'], ['code128', 'A123456789B'], ['code128', 'ab12'], ['code128', '12345'], ['code39', 'PART-39 A'], ['ean13', '4006381333931'], ['ean13', '9780306406157']] as const)('%s %s is readable', (format, value) => {
    const props = { value, format, width: 300 };
    expect(read(b.draw(props, b.measure(props, { maxWidth: 999 })), { code128: BarcodeFormat.CODE_128, code39: BarcodeFormat.CODE_39, ean13: BarcodeFormat.EAN_13 }[format], 300)).toBe(value);
  });
  it('adds or checks the EAN digit', () => { expect(eanCheckDigit('400638133393')).toBe(1); expect(() => b.validate!({ value: '4006381333932', format: 'ean13' }, 'props')).toThrow(/props\.value: the check digit.*should be 1/); });
  it('rejects bad props', () => { for (const p of [{ value: 'é' }, { value: 'low', format: 'code39' }, { value: '12', format: 'ean13' }, { value: 'x', format: 'upc' }, { value: 'x', showText: 1 }]) expect(() => b.validate!(p as never, 'props')).toThrow(/props/); });
  it('can hide the text', () => expect(b.draw({ value: 'x', showText: false }, { width: 1, height: 1 })).toHaveLength(1));
});

describe('svg', () => {
  const s = svg();
  const draw = (source: string, extra = {}): readonly DrawOp[] => { const p = { svg: source, ...extra }; return s.draw(p, s.measure(p, { maxWidth: 999 })); };
  it('parses every path command', () => {
    expect(parsePath('M1 1l2 0h1v2H0V0z')).toEqual([['M', 1, 1], ['L', 3, 1], ['L', 4, 1], ['L', 4, 3], ['L', 0, 3], ['L', 0, 0], ['Z']]);
    expect(parsePath('M0 0C1 1 2 1 3 0S5-1 6 0')[2]).toEqual(['C', 4, -1, 5, -1, 6, 0]);
    expect(parsePath('M0 0Q3 3 6 0T12 0')[2]).toEqual(['C', 8, -2, 10, -2, 12, 0]);
    const arc = parsePath('M0 0a5 5 0 0110 0');
    expect(arc[arc.length - 1]!.slice(-2)).toEqual([10, 0]);
    expect(Math.min(...arc.slice(1).map((c) => c[6] as number))).toBeCloseTo(-5, 6);
    expect(parsePath('M0 0A0 5 0 0 0 4 4')).toEqual([['M', 0, 0], ['L', 4, 4]]);
  });
  it('rejects bad paths', () => { for (const d of ['L1 1', 'M1', 'M0 0Z5', 'M0 0A1 1 0 2 0 1 1', 'M0 0B1']) expect(() => parsePath(d)).toThrow(/malformed|not/); });
  it('scales the view box into the requested size', () => {
    const b = boxes(draw('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', { width: 50 }));
    expect(b[0]).toMatchObject({ x: 0, y: 0, right: 50, bottom: 50 });
  });
  it('applies transforms, inheritance, styles and opacity', () => {
    const ops = draw(`<?xml version="1.0"?><!-- c --><svg width="10" height="10"><title>t</title><g transform="translate(2,3) rotate(90) scale(1 2) skewX(0) skewY(0) matrix(1 0 0 1 0 0)" fill="red" opacity=".5"><rect x="1" y="0" width="2" height="1" rx=".5"/></g><polygon points="0,0 1,0 1,1" style="fill:rgb(0,50%,255);stroke:navy;stroke-width:2;fill-opacity:50%"/><ellipse cx="5" cy="5" rx="1" ry="2" stroke-dasharray="2"/><line x1="0" y1="0" x2="5" y2="5" stroke="#000"/><polyline points="0 0 1 1" fill="none"/><circle r="0" display="none"/></svg>`);
    const flat = JSON.stringify(ops);
    expect(flat).toContain('#ff0000'); expect(flat).toContain('#0080ff'); expect(flat).toContain('#000080'); expect(flat).toContain('"opacity":0.5');
    expect(boxes(ops)[0]!.y).toBeCloseTo((3 + 1) * 0.75, 4);
  });
  it.each(['<svg><text>x</text></svg>', '<svg><rect fill="url(#g)" width="1" height="1"/></svg>', '<svg><g filter="url(#f)"/></svg>', '<svg><g>', '<svg></g></svg>', '<b/>', '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>', '<svg width="1em"/>', '<svg><g transform="warp(1)"><rect width="1" height="1"/></g></svg>', '<svg width="0" height="0"/>'])('refuses %s with a clear error', (x) => expect(() => draw(x)).toThrow(/svg:/));
});
