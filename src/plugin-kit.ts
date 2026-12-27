import type { Color, DrawOp, JsonValue, Length } from './core/types.js';
import { PaperloomError } from './core/errors.js';
import { isPlainObject } from './core/validate.js';
import { isLength, toPt } from './core/units.js';
import { StandardFace } from './text/fonts.js';

export type PathData = Extract<DrawOp, { op: 'path' }>['d'][number][];

export function fields(props: JsonValue, path: string, allowed: readonly string[]): Record<string, JsonValue> {
  if (!isPlainObject(props)) throw new PaperloomError('INVALID_FIELD', path, 'expected an object.', `Allowed fields: ${allowed.join(', ')}.`);
  for (const key of Object.keys(props))
    if (!allowed.includes(key)) throw new PaperloomError('INVALID_FIELD', `${path}.${key}`, 'unknown field.', `Allowed fields: ${allowed.join(', ')}.`);
  return props as Record<string, JsonValue>;
}
export function lengthField(v: JsonValue | undefined, path: string, fallback: number): number {
  if (v === undefined) return fallback;
  if (!isLength(v) || !(toPt(v as Length) > 0)) throw new PaperloomError('INVALID_FIELD', path, 'expected a length greater than zero.', 'Use points or a string such as "30mm".');
  return toPt(v as Length);
}
export function stringField(v: JsonValue | undefined, path: string): string {
  if (typeof v !== 'string' || !v) throw new PaperloomError('INVALID_FIELD', path, 'expected a non-empty string.', 'Pass a non-empty string.');
  return v;
}
export function colorField(v: JsonValue | undefined, path: string, fallback: Color): Color {
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) throw new PaperloomError('INVALID_FIELD', path, 'expected a hex color.', 'Use "#rgb" or "#rrggbb".');
  return v as Color;
}
export const box = (x: number, y: number, w: number, h: number): PathData => [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];

let helvetica: StandardFace | undefined;
/** Centred ASCII text in the built-in Helvetica font. */
export function caption(text: string, cx: number, baseline: number, size: number, color: Color): DrawOp {
  const s = (helvetica ??= new StandardFace('Helvetica')).shape(text, false, undefined, true);
  let x = 0;
  const glyphs = s.ids.map((id, i) => { const g = { id, x, y: 0, cluster: i }; x += s.adv[i]! * size; return g; });
  return { op: 'glyphs', run: { font: 'std:Helvetica', size, color, text, glyphs }, x: cx - x / 2, y: baseline };
}
