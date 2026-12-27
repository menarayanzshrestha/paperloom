import type { CreateOptions, DrawOp, Unit } from '../core/types.js';
import { EPS } from '../core/units.js';
import type { Headings } from './headings.js';
import type { FontBook } from '../text/fontbook.js';
import type { Style } from '../text/style.js';
import type { ImageBook } from './images.js';

/** Content that has been fitted onto a page. `draw` is called later, once positions and totals are final. */
export interface Placed {
  readonly height: number;
  draw(out: DrawOp[], x: number, y: number): void;
}
export interface Fragment {
  /** null: nothing fits in the available height, so the caller must move to a new page. */
  readonly placed: Placed | null;
  readonly rest: Layout | null;
  /** The page must end here even if there is room left. */
  readonly pageBreak?: boolean;
}
/**
 * Content laid out at a fixed width.
 *
 * `full` is the height an empty page would offer. When `available >= full` the content is already at the top of a page,
 * so `fragment` MUST place something. That rule is what guarantees that pagination always ends.
 */
export interface Layout {
  readonly height: number;
  fragment(available: number, full: number): Fragment;
}

export interface LayoutContext {
  readonly unit: Unit;
  readonly fonts: FontBook;
  readonly images: ImageBook;
  readonly options: CreateOptions;
  warn(code: string, path: string, message: string): void;
  /** True for page level content, which gets default spacing between blocks. */
  readonly root: boolean;
  readonly style: Style;
  /** Collects headings for bookmarks and tables of contents. */
  readonly headings: Headings;
  /** Set in headers and footers, where {page} and {pages} are replaced. */
  readonly tokens?: { readonly page: number; readonly pages: number };
}

export const atTop = (available: number, full: number): boolean => available >= full - EPS;

export const NOTHING: Placed = { height: 0, draw: () => undefined };
export const EMPTY: Layout = { height: 0, fragment: () => ({ placed: NOTHING, rest: null }) };

/** Content that cannot be split. If it is taller than a whole page it is scaled down, with a warning. */
export function atomic(width: number, height: number, draw: Placed['draw'], onScale: () => void): Layout {
  const self: Layout = {
    height,
    fragment(available, full) {
      if (height <= available + EPS) return { placed: { height, draw }, rest: null };
      if (!atTop(available, full)) return { placed: null, rest: self };
      onScale();
      return { placed: scaled({ height, draw }, available / height, (width * (1 - available / height)) / 2), rest: null };
    },
  };
  return self;
}

export function scaled(placed: Placed, scale: number, shiftX = 0): Placed {
  return {
    height: placed.height * scale,
    draw(out, x, y) {
      const children: DrawOp[] = [];
      placed.draw(children, 0, 0);
      out.push({ op: 'group', matrix: [scale, 0, 0, scale, x + shiftX, y], children });
    },
  };
}
