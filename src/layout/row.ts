import type { Fragment, Layout, Placed } from './core.js';
import { NOTHING } from './core.js';

export interface RowCell { x: number; layout: Layout | null }

/** Content side by side. When it does not fit, every cell is split at the same height. */
export function rowOf(cells: readonly RowCell[]): Layout {
  const self: Layout = {
    get height() { return cells.reduce((h, c) => Math.max(h, c.layout?.height ?? 0), 0); },
    fragment(available, full): Fragment {
      const parts: { x: number; placed: Placed }[] = [];
      const rest: RowCell[] = [];
      let height = 0;
      for (const cell of cells) {
        const f: Fragment = cell.layout ? cell.layout.fragment(available, full) : { placed: NOTHING, rest: null };
        if (!f.placed) return { placed: null, rest: self };
        parts.push({ x: cell.x, placed: f.placed });
        rest.push({ x: cell.x, layout: f.rest });
        height = Math.max(height, f.placed.height);
      }
      return {
        placed: { height, draw: (out, x, y) => { for (const p of parts) p.placed.draw(out, x + p.x, y); } },
        rest: rest.some((c) => c.layout) ? rowOf(rest) : null,
      };
    },
  };
  return self;
}
