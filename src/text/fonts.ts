import { create, registerFormat, registerShaper } from 'fontkit/core';
import type { Font } from 'fontkit/core';
import { TTFFont } from 'fontkit/formats/TTFFont';
import { ArabicShaper } from 'fontkit/shapers/ArabicShaper';
import { HangulShaper } from 'fontkit/shapers/HangulShaper';
import { HebrewShaper } from 'fontkit/shapers/HebrewShaper';
import { IndicShaper } from 'fontkit/shapers/IndicShaper';
import { ThaiShaper } from 'fontkit/shapers/ThaiShaper';
import { UniversalShaper } from 'fontkit/shapers/UniversalShaper';
import { PaperloomError } from '../core/errors.js';
import { METRICS } from './standard-metrics.js';

/** A shaped piece of text. Distances are in em (1 = font size); glyphs are in visual order. */
export interface Shaped {
  readonly text: string;
  readonly ids: readonly number[];
  readonly adv: readonly number[];
  readonly dx: readonly number[];
  readonly dy: readonly number[];
  /** Offset into `text` of the characters each glyph stands for. */
  readonly cluster: readonly number[];
  readonly width: number;
  /** One glyph per character in reading order, so pieces can be joined into one run. */
  readonly simple: boolean;
}

export interface FontFace {
  readonly key: string;
  readonly ascent: number;
  readonly descent: number;
  has(codePoint: number): boolean;
  shape(text: string, rtl: boolean, language: string | undefined, ligatures: boolean): Shaped;
}

const CACHE_LIMIT = 50_000;
abstract class CachedFace {
  readonly #cache = new Map<string, Shaped>();
  /** Called the first time the face is used. */
  onFirstUse: (() => void) | undefined;
  shape(text: string, rtl: boolean, language: string | undefined, ligatures: boolean): Shaped {
    const key = `${rtl ? 'r' : 'l'}${ligatures ? '' : 'n'}${language ?? ''}|${text}`;
    let hit = this.#cache.get(key);
    if (!hit) {
      this.onFirstUse?.();
      this.onFirstUse = undefined;
      hit = this.shapeUncached(text, rtl, language, ligatures);
      if (this.#cache.size >= CACHE_LIMIT) this.#cache.clear();
      this.#cache.set(key, hit);
    }
    return hit;
  }
  protected abstract shapeUncached(text: string, rtl: boolean, language: string | undefined, ligatures: boolean): Shaped;
}

/** Unicode code points of WinAnsi codes 128 to 159. */
const WIN_ANSI_HIGH: Readonly<Record<number, number>> = {
  0x20ac: 128, 0x201a: 130, 0x0192: 131, 0x201e: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x02c6: 136, 0x2030: 137,
  0x0160: 138, 0x2039: 139, 0x0152: 140, 0x017d: 142, 0x2018: 145, 0x2019: 146, 0x201c: 147, 0x201d: 148, 0x2022: 149,
  0x2013: 150, 0x2014: 151, 0x02dc: 152, 0x2122: 153, 0x0161: 154, 0x203a: 155, 0x0153: 156, 0x017e: 158, 0x0178: 159,
  0x2010: 45, 0x2011: 45, 0x202f: 160,
};
export function winAnsiCode(cp: number): number | undefined {
  return (cp >= 32 && cp <= 126) || (cp >= 160 && cp <= 255) ? cp : WIN_ANSI_HIGH[cp];
}

/** One of the fonts every PDF viewer provides. It is not embedded and covers Western European text only. */
export class StandardFace extends CachedFace implements FontFace {
  readonly key: string;
  readonly ascent: number;
  readonly descent: number;
  readonly #widths: readonly number[];
  constructor(readonly baseFont: string) {
    super();
    const m = METRICS[baseFont.startsWith('Courier') ? 'Courier' : baseFont.replace('Helvetica-BoldOblique', 'Helvetica-Bold').replace('Helvetica-Oblique', 'Helvetica')]!;
    this.key = `std:${baseFont}`;
    this.ascent = m.ascent / 1000;
    this.descent = m.descent / 1000;
    this.#widths = m.widths;
  }
  has(cp: number): boolean { return winAnsiCode(cp) !== undefined; }
  widthOf(code: number): number { return this.#widths.length ? (this.#widths[code - 32] ?? 0) / 1000 : 0.6; }
  protected shapeUncached(text: string): Shaped {
    const ids: number[] = [], adv: number[] = [], cluster: number[] = [], zeros: number[] = [];
    let width = 0;
    let i = 0;
    for (const ch of text) {
      const code = winAnsiCode(ch.codePointAt(0)!) ?? 63;
      const w = this.widthOf(code);
      ids.push(code); adv.push(w); cluster.push(i); zeros.push(0);
      width += w;
      i += ch.length;
    }
    return { text, ids, adv, dx: zeros, dy: zeros, cluster, width, simple: true };
  }
}

let registered = false;
const parsed = new WeakMap<Uint8Array, Font>();

/** Parses TTF or OTF data. The result is memoised per byte array, so layout and the PDF writer share one instance. */
export function parseFont(bytes: Uint8Array, path: string): Font {
  let font = parsed.get(bytes);
  if (font) return font;
  if (!registered) {
    registerFormat(TTFFont);
    for (const s of [UniversalShaper, ArabicShaper, HebrewShaper, IndicShaper, HangulShaper, ThaiShaper]) registerShaper(s);
    registered = true;
  }
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  const other = ({ wOFF: 'WOFF', wOF2: 'WOFF2', ttcf: 'a TrueType collection' } as Record<string, string | undefined>)[magic];
  if (other) throw new PaperloomError('FONT_ERROR', path, `the font is ${other}, which is not supported.`, 'Convert it to a single TTF or OTF file.');
  try {
    font = create(bytes as Parameters<typeof create>[0]) as Font;
    // Tables are read lazily, so touch what we need now to report damage early.
    if (!(font.unitsPerEm > 0) || !(font.numGlyphs > 0) || !Number.isFinite(font.ascent + font.descent)) throw new Error('missing metrics');
    font.layout('A');
  } catch (cause) {
    throw new PaperloomError('FONT_ERROR', path, 'the font could not be read.', 'Check that the data is a complete TTF or OTF file.', { cause });
  }
  parsed.set(bytes, font);
  return font;
}

/** A TTF or OTF font supplied by the user. The PDF writer embeds only the glyphs that were used. */
export class EmbeddedFace extends CachedFace implements FontFace {
  readonly ascent: number;
  readonly descent: number;
  readonly #font: Font;
  readonly #scale: number;
  constructor(readonly key: string, readonly bytes: Uint8Array, path: string) {
    super();
    this.#font = parseFont(bytes, path);
    this.#scale = 1 / this.#font.unitsPerEm;
    this.ascent = this.#font.ascent * this.#scale;
    this.descent = -this.#font.descent * this.#scale;
  }
  has(cp: number): boolean { return this.#font.hasGlyphForCodePoint(cp); }
  protected shapeUncached(text: string, rtl: boolean, language: string | undefined, ligatures: boolean): Shaped {
    const features: Record<string, boolean> = ligatures ? {} : { liga: false, clig: false };
    const run = this.#font.layout(text, features, undefined, language ?? null, rtl ? 'rtl' : 'ltr');
    const s = this.#scale;
    const ids: number[] = [], adv: number[] = [], dx: number[] = [], dy: number[] = [];
    let width = 0;
    run.glyphs.forEach((g, i) => {
      const p = run.positions[i]!;
      ids.push(g.id); adv.push(p.xAdvance * s); dx.push(p.xOffset * s); dy.push(p.yOffset * s);
      width += p.xAdvance * s;
    });
    const cluster = clusters(text, run.glyphs.map((g) => g.codePoints), rtl);
    const simple = !rtl && cluster !== undefined && ids.length === [...text].length && dy.every((v) => v === 0);
    return { text, ids, adv, dx, dy, cluster: cluster ?? ids.map(() => 0), width, simple };
  }
}

/** Maps glyphs back to characters when the glyph order matches the text; otherwise the whole piece is one cluster. */
function clusters(text: string, points: readonly (readonly number[])[], rtl: boolean): number[] | undefined {
  const out = new Array<number>(points.length);
  let at = 0;
  let last = 0;
  for (let n = 0; n < points.length; n++) {
    const i = rtl ? points.length - 1 - n : n;
    // A glyph without characters, such as the dots some Arabic fonts draw separately, belongs to the glyph before it.
    if (points[i]!.length) last = at;
    out[i] = last;
    for (const cp of points[i]!) {
      if (text.codePointAt(at) !== cp) return undefined;
      at += cp > 0xffff ? 2 : 1;
    }
  }
  return at === text.length ? out : undefined;
}
