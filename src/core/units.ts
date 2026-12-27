import type { Length, PageSetup, PageSize, Sides, Unit } from './types.js';
import { PaperloomError } from './errors.js';

const PT: Readonly<Record<Unit, number>> = { pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, px: 0.75 };
const LENGTH_RE = /^(-?(?:\d+\.?\d*|\.\d+))(pt|mm|cm|in|px)$/;

/** Tolerance, in points, for comparing accumulated floating point lengths. */
export const EPS = 0.001;
/** Largest page side that common viewers accept (200 inches). */
export const MAX_PAGE = 14400;

export function isLength(v: unknown): v is Length {
  return typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && LENGTH_RE.test(v);
}

/** Converts a length to points. Bare numbers use the document unit. */
export function toPt(value: Length, unit: Unit = 'pt'): number {
  if (typeof value === 'number') return value * PT[unit];
  const m = LENGTH_RE.exec(value);
  if (!m) throw new PaperloomError('INVALID_FIELD', '', `"${value}" is not a length.`, 'Use a number or a string such as "12mm".');
  return Number(m[1]) * PT[m[2] as Unit];
}

export interface Box4 { top: number; right: number; bottom: number; left: number }

export function sides<T, R>(value: Sides<T> | undefined, map: (v: T) => R, fallback: R): { top: R; right: R; bottom: R; left: R } {
  if (value === undefined) return { top: fallback, right: fallback, bottom: fallback, left: fallback };
  if (value !== null && typeof value === 'object' && isSideObject(value)) {
    const s = value as { top?: T; right?: T; bottom?: T; left?: T };
    const pick = (v: T | undefined): R => (v === undefined ? fallback : map(v));
    return { top: pick(s.top), right: pick(s.right), bottom: pick(s.bottom), left: pick(s.left) };
  }
  const all = map(value as T);
  return { top: all, right: all, bottom: all, left: all };
}
function isSideObject(v: object): boolean {
  return Object.keys(v).every((k) => k === 'top' || k === 'right' || k === 'bottom' || k === 'left');
}

export const sidesPt = (value: Sides<Length> | undefined, unit: Unit, fallback = 0): Box4 =>
  sides(value, (v) => toPt(v, unit), fallback);

const A = [[841, 1189], [594, 841], [420, 594], [297, 420], [210, 297], [148, 210], [105, 148], [74, 105], [52, 74], [37, 52], [26, 37]];
const B = [[1000, 1414], [707, 1000], [500, 707], [353, 500], [250, 353], [176, 250], [125, 176], [88, 125], [62, 88], [44, 62], [31, 44]];
const NAMED: Readonly<Record<string, readonly [number, number]>> = {
  Letter: [612, 792], Legal: [612, 1008], Tabloid: [792, 1224],
};
export const PAGE_SIZE_NAMES: readonly string[] = [
  ...A.map((_, i) => `A${i}`), ...B.map((_, i) => `B${i}`), ...Object.keys(NAMED), 'Receipt58', 'Receipt80',
];

export interface PageGeometry { width: number; height: number; auto: boolean; margin: Box4 }

export function resolvePage(setup: PageSetup | undefined, unit: Unit, path: string): PageGeometry {
  const size: PageSize = setup?.size ?? 'A4';
  let width: number;
  let height: number;
  let auto = false;
  const receipt = size === 'Receipt58' || size === 'Receipt80';
  if (typeof size === 'object') {
    width = toPt(size.width, unit);
    auto = size.height === 'auto';
    height = size.height === 'auto' ? MAX_PAGE : toPt(size.height, unit);
  } else if (receipt) {
    width = (size === 'Receipt58' ? 58 : 80) * PT.mm;
    height = MAX_PAGE;
    auto = true;
  } else {
    const named = NAMED[size];
    if (named) [width, height] = named;
    else {
      const mm = (size.startsWith('A') ? A : B)[Number(size.slice(1))]!;
      width = mm[0]! * PT.mm;
      height = mm[1]! * PT.mm;
    }
  }
  if (setup?.orientation && auto) {
    if (setup.orientation === 'landscape')
      throw new PaperloomError('INVALID_FIELD', `${path}.orientation`, 'automatic height pages cannot be landscape.', 'Remove "orientation" or set a fixed height.');
  } else if (setup?.orientation && (setup.orientation === 'landscape') !== (width > height)) {
    [width, height] = [height, width];
  }
  const fallback = receipt ? 4 * PT.mm : Math.min(20 * PT.mm, Math.min(width, height) * 0.1);
  const margin = sidesPt(setup?.margin, unit, fallback);
  if (width - margin.left - margin.right < 1 || height - margin.top - margin.bottom < 1)
    throw new PaperloomError('INVALID_FIELD', `${path}.margin`, 'the margins leave no room for content.', 'Use smaller margins or a larger page.');
  return { width, height, auto, margin };
}
