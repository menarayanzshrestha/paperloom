import type { Color, TextStyle, Unit } from '../core/types.js';
import { toPt } from '../core/units.js';
import type { FontBook } from './fontbook.js';
import type { FontFace } from './fonts.js';

/** A text style with every value resolved. */
export interface Style {
  readonly font: TextStyle['font'];
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly color: Color;
  readonly background: Color | undefined;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly lineHeight: number | undefined;
  readonly letterSpacing: number;
  readonly align: NonNullable<TextStyle['align']>;
  readonly direction: 'auto' | 'ltr' | 'rtl';
  readonly language: string | undefined;
  readonly faces: readonly FontFace[];
}

export function baseStyle(fonts: FontBook): Style {
  return {
    font: undefined, size: 10, bold: false, italic: false, color: '#000000', background: undefined, underline: false, strike: false,
    lineHeight: undefined, letterSpacing: 0, align: 'start', direction: 'auto', language: undefined, faces: fonts.chain(undefined, false, false),
  };
}

export function mergeStyle(base: Style, over: TextStyle | undefined, unit: Unit, fonts: FontBook): Style {
  if (!over) return base;
  const font = over.font ?? base.font;
  const bold = over.bold ?? base.bold;
  const italic = over.italic ?? base.italic;
  const sameFace = font === base.font && bold === base.bold && italic === base.italic;
  return {
    font, bold, italic,
    size: over.fontSize === undefined ? base.size : toPt(over.fontSize, unit),
    color: over.color ?? base.color,
    background: over.background ?? base.background,
    underline: over.underline ?? base.underline,
    strike: over.strike ?? base.strike,
    lineHeight: over.lineHeight ?? base.lineHeight,
    letterSpacing: over.letterSpacing === undefined ? base.letterSpacing : toPt(over.letterSpacing, unit),
    align: over.align ?? base.align,
    direction: over.direction ?? base.direction,
    language: over.language ?? base.language,
    faces: sameFace ? base.faces : fonts.chain(font, bold, italic),
  };
}
