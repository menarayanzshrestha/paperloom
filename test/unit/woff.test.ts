import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import wawoff2 from 'wawoff2';
import { createPdf } from '../../src/index.js';
import { parseFont } from '../../src/text/fonts.js';
import { MAX_FONT_BYTES, unpackFont } from '../../src/text/woff.js';

const file = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(new URL(`../fonts/${name}`, import.meta.url)));
const names = ['NotoSans-Regular.ttf', 'NotoSansDevanagari-Regular.ttf', 'NotoNaskhArabic-Regular.ttf', 'NotoSansHebrew-Regular.otf'];
/** Google's encoder, which is what most web fonts are made with. */
const woff2 = async (font: Uint8Array): Promise<Uint8Array> => new Uint8Array(await wawoff2.compress(font));

/** Packs a font as WOFF without touching its tables. */
function woff(font: Uint8Array, claim?: number): Uint8Array {
  const v = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const count = v.getUint16(4);
  const head = new Uint8Array(44 + 20 * count);
  const h = new DataView(head.buffer);
  head.set(new TextEncoder().encode('wOFF')); h.setUint32(4, v.getUint32(0)); h.setUint16(12, count);
  const parts: Uint8Array[] = [head];
  let at = head.length;
  for (let i = 0; i < count; i++) {
    const e = 12 + 16 * i;
    const raw = font.subarray(v.getUint32(e + 8), v.getUint32(e + 8) + v.getUint32(e + 12));
    const packed = zlibSync(raw);
    const data = packed.length < raw.length ? packed : raw;
    head.set(font.subarray(e, e + 4), 44 + 20 * i);
    h.setUint32(48 + 20 * i, at); h.setUint32(52 + 20 * i, data.length); h.setUint32(56 + 20 * i, claim ?? raw.length);
    parts.push(data); at += data.length;
  }
  const out = new Uint8Array(at);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}
const pdf = async (regular: Uint8Array, text = 'AVA fi é Å नेपाल श्रेष्ठ السلام שלום 123'): Promise<Uint8Array> =>
  (await createPdf({ schemaVersion: 1, defaultStyle: { font: 'F' }, content: text }, { fonts: { F: { regular } } })).toUint8Array();

describe('WOFF', () => {
  it.each(names)('gives exactly the same PDF as the original: %s', async (name) => {
    expect(await pdf(woff(file(name)))).toEqual(await pdf(file(name)));
  });
});

describe('WOFF2', () => {
  it.each(names)('keeps every glyph and width: %s', async (name) => {
    const a = parseFont(file(name), 'a');
    const b = parseFont(await unpackFont(await woff2(file(name)), 'b'), 'b');
    expect(b.numGlyphs).toBe(a.numGlyphs);
    for (let i = 0; i < a.numGlyphs; i++) {
      const [g, h] = [a.getGlyph(i), b.getGlyph(i)];
      if (g.advanceWidth !== h.advanceWidth || g.path.toSVG() !== h.path.toSVG()) expect.fail(`glyph ${i} differs`);
    }
  });
  it('restores side bearings that were left out, and composite glyphs', async () => {
    const bytes = await unpackFont(file('NotoSans-Subset.woff2'), 'x');
    const small = parseFont(bytes, 'x');
    const full = parseFont(file('NotoSans-Regular.ttf'), 'y');
    const v = new DataView(bytes.buffer);
    let hmtx = 0;
    for (let i = 0; i < v.getUint16(4); i++) if (String.fromCharCode(...bytes.subarray(12 + 16 * i, 16 + 16 * i)) === 'hmtx') hmtx = v.getUint32(20 + 16 * i);
    for (const ch of 'ABgjy%@éÅ') {
      const [g, h] = [small.glyphForCodePoint(ch.codePointAt(0)!), full.glyphForCodePoint(ch.codePointAt(0)!)];
      expect(g.path.toSVG(), ch).toBe(h.path.toSVG());
      expect(g.advanceWidth, ch).toBe(h.advanceWidth);
      expect(v.getInt16(hmtx + g.id * 4 + 2), ch).toBe(Math.round(h.bbox.minX));
    }
  });
  it('unpacks the same data only once', async () => {
    const bytes = file('NotoSans-Subset.woff2');
    expect(await unpackFont(bytes, 'a')).toBe(await unpackFont(bytes, 'b'));
  });
});

describe('bad fonts', () => {
  const fails = (bytes: Uint8Array): Promise<unknown> => pdf(bytes, 'A').then(() => 'no error', (e: unknown) => e);
  it('names the field, also when the same data is used twice', async () => {
    const bytes = file('NotoSans-Subset.woff2').slice(0, 900);
    for (const name of ['One', 'Two'])
      await expect(createPdf({ schemaVersion: 1, content: 'x' }, { fonts: { [name]: { regular: bytes } } })).rejects.toMatchObject({ code: 'FONT_ERROR', path: `fonts.${name}.regular` });
  });
  it('refuses fonts that claim to be huge', async () => {
    expect(String(await fails(woff(file(names[0]!), MAX_FONT_BYTES)))).toContain('unpacks to more than 100 MB');
  });
  it('refuses collections', async () => {
    const two = file('NotoSans-Subset.woff2').slice();
    two.set(new TextEncoder().encode('ttcf'), 4);
    expect(String(await fails(two))).toContain('a collection of several fonts');
    expect(String(await fails(new TextEncoder().encode('ttcfxxxxxxx')))).toContain('TrueType collection');
  });
  it('never gives anything but a clear error for damaged files', async () => {
    const originals = [file('NotoSans-Subset.woff2'), woff((await unpackFont(file('NotoSans-Subset.woff2'), 'x')))];
    await fc.assert(fc.asyncProperty(fc.constantFrom(...originals), fc.array(fc.tuple(fc.nat(), fc.nat(255)), { maxLength: 4 }), fc.option(fc.nat()), async (bytes, changes, cut) => {
      const bad = bytes.slice(0, cut === null ? bytes.length : 4 + (cut % (bytes.length - 4)));
      for (const [at, v] of changes) bad[4 + (at % Math.max(bad.length - 4, 1))] = v;
      try { await unpackFont(bad, 'f'); } catch (e) { expect(e).toMatchObject({ code: 'FONT_ERROR', path: 'f' }); }
    }), { numRuns: Number(process.env['FC_RUNS'] ?? 300) });
  });
});
