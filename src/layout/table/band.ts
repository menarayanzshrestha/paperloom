import type { Look } from './model.js';
import { EPS } from '../../core/units.js';
import { atTop, EMPTY, type Layout, type Placed } from '../core.js';

/** A cell being placed. `continued` cells already have content on an earlier page. */
export interface LiveCell { col: number; colSpan: number; rowSpan: number; look: Look; layout: Layout; continued: boolean; path: string }
export interface LiveRow { cells: LiveCell[]; allowSplit: boolean; path: string }
export interface PlacedCell { col: number; colSpan: number; look: Look; y: number; height: number; content: Placed | null; offset: number }
export interface BandFragment { cells: PlacedCell[] | null; height: number; rest: LiveRow[] | null }

const padV = (c: LiveCell): number => c.look.pad.top + c.look.pad.bottom;

/** Row heights. A rowspan cell that needs more room makes its last row taller. */
export function rowHeights(rows: readonly LiveRow[]): number[] {
  const h = rows.map((r) => r.cells.reduce((m, c) => (c.rowSpan === 1 ? Math.max(m, c.layout.height + padV(c)) : m), 0));
  const spans = rows.flatMap((r, i) => r.cells.filter((c) => c.rowSpan > 1).map((c) => ({ c, i, end: i + c.rowSpan - 1 }))).sort((a, b) => a.end - b.end);
  for (const { c, i, end } of spans) {
    let have = 0;
    for (let r = i; r <= end; r++) have += h[r]!;
    const need = c.layout.height + padV(c) - have;
    if (need > 0) h[end]! += need;
  }
  return h;
}

function place(cell: LiveCell, y: number, height: number, content: Placed | null, whole: boolean): PlacedCell {
  const free = whole && content ? height - padV(cell) - content.height : 0;
  const offset = cell.look.verticalAlign === 'middle' ? free / 2 : cell.look.verticalAlign === 'bottom' ? free : 0;
  return { col: cell.col, colSpan: cell.colSpan, look: cell.look, y, height, content, offset: Math.max(offset, 0) };
}

/**
 * Fits a band (rows tied together by rowspans, usually one row) into the available height.
 * It breaks between rows where possible, otherwise inside the first row.
 */
export function fragmentBand(rows: readonly LiveRow[], available: number, full: number, onForcedSplit: (path: string) => void): BandFragment {
  const heights = rowHeights(rows);
  const tops: number[] = [0];
  for (const h of heights) tops.push(tops[tops.length - 1]! + h);
  let fit = 0;
  while (fit < rows.length && tops[fit + 1]! <= available + EPS) fit++;

  const cells: PlacedCell[] = [];
  if (fit === rows.length) {
    rows.forEach((row, r) => {
      for (const c of row.cells) {
        const height = tops[r + c.rowSpan]! - tops[r]!;
        const inner = Math.max(height - padV(c), c.layout.height);
        cells.push(place(c, tops[r]!, height, c.layout.fragment(inner, inner).placed, !c.continued));
      }
    });
    return { cells, height: tops[rows.length]!, rest: null };
  }

  if (fit > 0) {
    // Break between two rows. Cells that cross the break are split, and what is left moves on with a shorter rowspan.
    const carried: LiveCell[] = [];
    for (let r = 0; r < fit; r++) {
      for (const c of rows[r]!.cells) {
        const end = Math.min(r + c.rowSpan, fit);
        const height = tops[end]! - tops[r]!;
        const crosses = r + c.rowSpan > fit;
        const inner = height - padV(c);
        const f = crosses ? (inner > 0 ? c.layout.fragment(inner, Math.max(full, inner + 1)) : { placed: null, rest: c.layout }) : c.layout.fragment(Math.max(inner, c.layout.height), Math.max(inner, c.layout.height));
        cells.push(place(c, tops[r]!, height, f.placed, !crosses && !c.continued));
        if (crosses) carried.push({ ...c, rowSpan: r + c.rowSpan - fit, layout: f.placed ? (f.rest ?? EMPTY) : c.layout, continued: true });
      }
    }
    return { cells, height: tops[fit]!, rest: carry(rows.slice(fit), carried) };
  }

  const row = rows[0]!;
  const forced = atTop(available, full);
  if (!row.allowSplit && !forced) return { cells: null, height: 0, rest: [...rows] };
  if (!row.allowSplit) onForcedSplit(row.path);
  const parts: { cell: LiveCell; placed: Placed; rest: Layout | null }[] = [];
  let height = 0;
  for (const cell of row.cells) {
    const inner = available - padV(cell);
    if (inner <= 0 && !forced) return { cells: null, height: 0, rest: [...rows] };
    const room = Math.max(inner, 1);
    const f = cell.layout.fragment(room, forced ? room : Math.max(full - padV(cell), room + 1));
    if (!f.placed) return { cells: null, height: 0, rest: [...rows] };
    parts.push({ cell, placed: f.placed, rest: f.rest });
    height = Math.max(height, f.placed.height + padV(cell));
  }
  for (const p of parts) cells.push(place(p.cell, 0, height, p.placed, false));
  if (parts.some((p) => p.rest)) {
    const first: LiveRow = { ...row, cells: parts.map((p) => ({ ...p.cell, layout: p.rest ?? EMPTY, continued: true })) };
    return { cells, height, rest: [first, ...rows.slice(1)] };
  }
  const carried = parts.filter((p) => p.cell.rowSpan > 1).map((p) => ({ ...p.cell, rowSpan: p.cell.rowSpan - 1, layout: EMPTY, continued: true }));
  return { cells, height, rest: rows.length > 1 ? carry(rows.slice(1), carried) : null };
}

function carry(rows: readonly LiveRow[], cells: readonly LiveCell[]): LiveRow[] {
  const [first, ...others] = rows;
  return [{ ...first!, cells: [...cells, ...first!.cells].sort((a, b) => a.col - b.col) }, ...others];
}
