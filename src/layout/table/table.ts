import type { DrawOp, TableBlock } from '../../core/types.js';
import { EPS, toPt } from '../../core/units.js';
import { borderOp, measure, rectPath, type Extent } from '../blocks.js';
import { atTop, scaled, type Fragment, type Layout, type LayoutContext, type Placed } from '../core.js';
import { stack } from '../stack.js';
import { resolveTracks, type Tracks } from '../tracks.js';
import { fragmentBand, rowHeights, type LiveRow, type PlacedCell } from './band.js';
import { TableModel, type ModelCell, type ModelRow } from './model.js';

/** Below this scale text is hard to read, so "shrink" stops here and wraps the rest. */
const MIN_SCALE = 0.5;

export function layoutTable(block: TableBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const nested: LayoutContext = { ...ctx, root: false };
  const model = new TableModel(block, nested, path);
  const tracks = resolve(model, width);
  const total = sum(tracks.widths);
  if (total <= width + EPS) return new TableLayout(new Table(model, tracks.widths, [allColumns(model)]));

  let overflow = block.overflow ?? 'wrap';
  if (overflow === 'continue' && !ctx.root) {
    ctx.warn('TABLE_CONTINUE_NESTED', path, 'a table inside a cell, list or column cannot continue its columns on another page, so it is wrapped instead.');
    overflow = 'wrap';
  }
  switch (overflow) {
    case 'shrink': {
      const scale = Math.max(width / total, MIN_SCALE);
      ctx.warn('TABLE_SHRUNK', path, `the table is wider than the page, so it was scaled to ${Math.round(scale * 100)}%.`);
      const inner = width / scale;
      const widths = total > inner + EPS ? narrow(tracks, inner) : tracks.widths;
      return scaledLayout(new TableLayout(new Table(model, widths, [allColumns(model)])), scale);
    }
    case 'continue': {
      const plan = groupColumns(model, tracks.widths, width);
      if (plan.clipped) ctx.warn('TABLE_SPAN_CLIPPED', path, 'a colspan crosses the point where columns continue on the next page, so its content is cut there.');
      return new TableLayout(new Table(model, plan.widths, plan.groups));
    }
    case 'wrap':
      ctx.warn('TABLE_NARROWED', path, 'the columns do not fit the page, so they were narrowed and long words may be broken.');
      return new TableLayout(new Table(model, narrow(tracks, width), [allColumns(model)]));
  }
}

export function measureTable(block: TableBlock, ctx: LayoutContext, path: string): Extent {
  const model = new TableModel(block, { ...ctx, root: false }, path);
  const e = extents(model, () => true);
  let min = 0, max = 0;
  block.columns.forEach((c, i) => {
    const fixed = typeof c.width === 'number' || (c.width !== undefined && c.width !== 'auto' && !/(%|fr)$/.test(c.width)) ? toPt(c.width as never, ctx.unit) : undefined;
    min += fixed ?? e.min[i]!;
    max += fixed ?? e.max[i]!;
  });
  return { min, max };
}

const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);
const allColumns = (m: TableModel): number[] => Array.from({ length: m.columnCount }, (_, i) => i);

function resolve(model: TableModel, width: number): Tracks {
  const { block, ctx } = model;
  const measured = (i: number): boolean => { const w = block.columns[i]!.width; return w === undefined || w === 'auto' || (typeof w === 'string' && w.endsWith('fr')); };
  let cache: { min: number[]; max: number[] } | undefined;
  return resolveTracks(block.columns.map((c, i) => ({
    track: c.width ?? 'auto', grow: c.width === undefined,
    minWidth: c.minWidth === undefined ? undefined : toPt(c.minWidth, ctx.unit),
    maxWidth: c.maxWidth === undefined ? undefined : toPt(c.maxWidth, ctx.unit),
    measure: () => { cache ??= extents(model, measured); return { min: cache.min[i]!, max: cache.max[i]! }; },
  })), width, ctx.unit);
}

/** Minimum and preferred width of each column, from every cell in it. */
function extents(model: TableModel, wanted: (col: number) => boolean): { min: number[]; max: number[] } {
  const n = model.columnCount;
  const min = new Array<number>(n).fill(0);
  const max = new Array<number>(n).fill(0);
  const spanning: { cell: ModelCell; e: Extent }[] = [];
  const visit = (row: ModelRow): void => {
    for (const cell of row.cells) {
      if (cell.colSpan === 1 && !wanted(cell.col)) continue;
      const e = measure(cell.content, { ...model.ctx, style: cell.look.text }, cell.path);
      const pad = cell.look.pad.left + cell.look.pad.right;
      e.min += pad; e.max += pad;
      if (cell.colSpan > 1) spanning.push({ cell, e });
      else { min[cell.col] = Math.max(min[cell.col]!, e.min); max[cell.col] = Math.max(max[cell.col]!, e.max); }
    }
  };
  model.head.forEach(visit);
  for (let i = 0; i < model.bodyCount; i++) visit(model.body(i));
  model.foot.forEach(visit);
  // Spread what a spanning cell still needs over the measured columns below it. Fixed columns count at their own width.
  for (const { cell, e } of spanning) {
    const cols = Array.from({ length: cell.colSpan }, (_, k) => cell.col + k);
    const open = cols.filter(wanted);
    if (!open.length || open.length < cols.length) continue;
    for (const [target, need] of [[min, e.min], [max, e.max]] as const) {
      const missing = need - sum(cols.map((c) => target[c]!));
      if (missing > 0) for (const c of open) target[c]! += missing / open.length;
    }
  }
  return { min, max };
}

/** Reduces columns to fit. Columns with a width set by the user keep it while the others can still give way. */
function narrow(t: Tracks, width: number): number[] {
  const flexible = sum(t.widths.filter((_, i) => !t.fixed[i]));
  const room = width - (sum(t.widths) - flexible);
  if (flexible > 0 && room >= flexible * 0.3) return t.widths.map((w, i) => (t.fixed[i] ? w : (w * room) / flexible));
  const scale = width / sum(t.widths);
  return t.widths.map((w) => w * scale);
}

function groupColumns(model: TableModel, source: readonly number[], width: number): { widths: number[]; groups: number[][]; clipped: boolean } {
  const { block, ctx, path } = model;
  const n = source.length;
  let repeat = block.repeatColumns ?? 0;
  if (sum(source.slice(0, repeat)) > width * 0.7) {
    ctx.warn('REPEAT_COLUMNS_IGNORED', path, 'the repeated columns take up most of the page, so they are not repeated.');
    repeat = 0;
  }
  const lead = sum(source.slice(0, repeat));
  const widths = source.map((w, i) => (i < repeat ? w : Math.min(w, width - lead)));
  // crossed[i]: some cell spans the boundary between column i - 1 and column i.
  const crossed = new Array<boolean>(n + 1).fill(false);
  const visit = (row: ModelRow): void => { for (const c of row.cells) for (let k = 1; k < c.colSpan; k++) crossed[c.col + k] = true; };
  model.head.forEach(visit); model.foot.forEach(visit);
  if (block.rows) for (let i = 0; i < model.bodyCount; i++) visit(model.body(i));

  const groups: number[][] = [];
  let clipped = false;
  let start = repeat;
  while (start < n) {
    let end = start;
    let w = lead;
    while (end < n && w + widths[end]! <= width + EPS) w += widths[end++]!;
    end = Math.max(end, start + 1);
    if (end < n && crossed[end]) {
      let clean = end;
      while (clean > start + 1 && crossed[clean]) clean--;
      if (!crossed[clean]) end = clean;
      else clipped = true;
    }
    groups.push([...Array.from({ length: repeat }, (_, i) => i), ...Array.from({ length: end - start }, (_, i) => start + i)]);
    start = end;
  }
  if (repeat > 0 && groups.length > 1 && crossed[repeat]) clipped = true;
  return { widths, groups, clipped };
}

/** The parts shared by all fragments of a table. */
class Table {
  readonly head: LiveRow[];
  readonly foot: LiveRow[];
  readonly headHeight: number;
  readonly footHeight: number;
  constructor(readonly model: TableModel, readonly widths: readonly number[], readonly groups: readonly (readonly number[])[]) {
    this.head = model.head.map((r) => this.live(r));
    this.foot = model.foot.map((r) => this.live(r));
    this.headHeight = sum(rowHeights(this.head));
    this.footHeight = sum(rowHeights(this.foot));
  }
  live(row: ModelRow): LiveRow {
    const { model, widths } = this;
    return {
      allowSplit: row.allowSplit, path: row.path,
      cells: row.cells.map((c) => {
        const w = sum(widths.slice(c.col, c.col + c.colSpan)) - c.look.pad.left - c.look.pad.right;
        return { col: c.col, colSpan: c.colSpan, rowSpan: c.rowSpan, look: c.look, continued: false, path: c.path, layout: stack(c.content, Math.max(w, 1), { ...model.ctx, style: c.look.text }, c.path) };
      }),
    };
  }
  band(i: number): { rows: LiveRow[]; next: number } {
    const end = this.model.bandEnd(i);
    const rows: LiveRow[] = [];
    for (let r = i; r <= end; r++) rows.push(this.live(this.model.body(r)));
    return { rows, next: end + 1 };
  }
}

class TableLayout implements Layout {
  constructor(
    private readonly table: Table, private readonly next = 0, private readonly pending: LiveRow[] | null = null,
    private readonly continued = false, private readonly headDone = false,
  ) {}

  get height(): number {
    const { table } = this;
    let h = this.headDone ? 0 : table.headHeight + table.footHeight;
    if (this.pending) h += sum(rowHeights(this.pending));
    for (let i = this.next; i < table.model.bodyCount;) { const b = table.band(i); h += sum(rowHeights(b.rows)); i = b.next; }
    return h * table.groups.length;
  }

  fragment(available: number, full: number): Fragment {
    const { table } = this;
    const { model } = table;
    const { block, ctx, path } = model;
    const forced = atTop(available, full);
    const cells: PlacedCell[] = [];
    let y = 0;
    let next = this.next;
    let pending = this.pending;
    let headDone = this.headDone;

    // A head that fills most of the page cannot be repeated: it would leave no room for rows. It is placed once, like a body row.
    if (!headDone && table.headHeight + table.footHeight > full * 0.7) {
      if (!forced) return { placed: null, rest: this };
      ctx.warn('TABLE_HEAD_TOO_TALL', path, 'the table head and foot fill most of the page, so they are not repeated.');
      headDone = true;
      if (!this.continued) pending = [...table.head, ...(pending ?? []), ...table.foot];
      if (!pending?.length) pending = null;
    }
    const repeat = !headDone && (!this.continued || block.repeatHead !== false);
    const headHeight = repeat ? table.headHeight : 0;
    const footHeight = headDone ? 0 : table.footHeight;
    const splitWarning = (rowPath: string): void => ctx.warn('ROW_SPLIT_FORCED', rowPath, 'the row is taller than the page, so it was split even though splitting is turned off.');

    if (repeat) { cells.push(...wholeRows(table.head, 0)); y = headHeight; }
    const limit = available - footHeight;
    let placedRows = 0;
    while (pending || next < model.bodyCount) {
      let after = next;
      let rows = pending;
      if (!rows) { const band = table.band(next); rows = band.rows; after = band.next; }
      const isTop = forced && placedRows === 0;
      const room = limit - y;
      const roomFull = isTop ? room : full - headHeight - footHeight;
      if (room <= 0) break;
      const f = fragmentBand(rows, room, roomFull, splitWarning);
      if (!f.cells) break;
      for (const c of f.cells) cells.push({ ...c, y: c.y + y });
      y += f.height;
      placedRows++;
      next = after;
      pending = f.rest;
      if (pending) break;
    }
    const more = pending !== null || next < model.bodyCount;
    if (more && placedRows === 0) return { placed: null, rest: this };
    if (!more && placedRows === 0 && y + footHeight > available + EPS && !forced) return { placed: null, rest: this };
    if (footHeight) { cells.push(...wholeRows(table.foot, y)); y += footHeight; }

    const rest = more ? new TableLayout(table, next, pending, true, headDone) : null;
    const slice: Slice = { table, cells, height: y };
    if (table.groups.length === 1) return { placed: placedSlice(slice, 0), rest };
    return { placed: placedSlice(slice, 0), rest: new SliceLayout(slice, 1, rest), pageBreak: true };
  }
}

function wholeRows(rows: readonly LiveRow[], y: number): PlacedCell[] {
  return (fragmentBand(rows, Infinity, Infinity, () => undefined).cells ?? []).map((c) => ({ ...c, y: c.y + y }));
}

/** The rows that share a page. Wide tables draw the same slice again for each group of columns. */
interface Slice { table: Table; cells: PlacedCell[]; height: number }

class SliceLayout implements Layout {
  constructor(private readonly slice: Slice, private readonly group: number, private readonly after: TableLayout | null) {}
  get height(): number { return this.slice.height * (this.slice.table.groups.length - this.group) + (this.after?.height ?? 0); }
  fragment(available: number, full: number): Fragment {
    const { slice, group } = this;
    if (slice.height > available + EPS && !atTop(available, full)) return { placed: null, rest: this };
    const placed = slice.height > available + EPS ? scaled(placedSlice(slice, group), available / slice.height) : placedSlice(slice, group);
    const last = group === slice.table.groups.length - 1;
    if (last && !this.after) return { placed, rest: null };
    return { placed, rest: last ? this.after : new SliceLayout(slice, group + 1, this.after), pageBreak: true };
  }
}

function placedSlice(slice: Slice, groupIndex: number): Placed {
  const { table, cells, height } = slice;
  const { widths, model } = table;
  const group = table.groups[groupIndex]!;
  const { ctx } = model;
  return {
    height,
    draw(out, x0, y0) {
      const left = new Map<number, number>();
      let x = x0;
      for (const c of group) { left.set(c, x); x += widths[c]!; }
      const right = x;
      const rtl = ctx.style.direction === 'rtl';
      const contents: DrawOp[] = [];
      const borders: DrawOp[] = [];
      for (const cell of cells) {
        const visible: number[] = [];
        for (let k = 0; k < cell.colSpan; k++) if (left.has(cell.col + k)) visible.push(cell.col + k);
        if (!visible.length) continue;
        const w = sum(visible.map((c) => widths[c]!));
        const start = left.get(visible[0]!)!;
        const cx = rtl ? x0 + right - start - w : start;
        const y = y0 + cell.y;
        const { look } = cell;
        if (look.background) out.push({ op: 'path', d: rectPath(cx, y, w, cell.height), fill: look.background });
        if (cell.content) {
          const hidden = sum(widths.slice(cell.col, visible[0]!));
          const target: DrawOp[] = visible.length < cell.colSpan ? [] : contents;
          cell.content.draw(target, cx - hidden + look.pad.left, y + look.pad.top + cell.offset);
          if (target !== contents) contents.push({ op: 'group', clip: [cx, y, w, cell.height], children: target });
        }
        const { border } = look;
        const x2 = cx + w;
        const y2 = y + cell.height;
        const { top, right: r, bottom, left: l } = border;
        if (top && top === r && top === bottom && top === l) { if (toPt(top.width, ctx.unit) > 0) borders.push(borderOp(rectPath(cx, y, w, cell.height), top, ctx)); continue; }
        for (const [line, d] of [
          [top, [['M', cx, y], ['L', x2, y]]], [r, [['M', x2, y], ['L', x2, y2]]], [bottom, [['M', cx, y2], ['L', x2, y2]]], [l, [['M', cx, y], ['L', cx, y2]]],
        ] as const) if (line && toPt(line.width, ctx.unit) > 0) borders.push(borderOp(d, line, ctx));
      }
      for (const op of contents) out.push(op);
      for (const op of borders) out.push(op);
    },
  };
}

function scaledLayout(inner: Layout, scale: number): Layout {
  const self: Layout = {
    height: 0,
    fragment(available, full) {
      const f = inner.fragment(available / scale, full / scale);
      return { placed: f.placed && scaled(f.placed, scale), rest: f.placed ? f.rest && scaledLayout(f.rest, scale) : self, ...(f.pageBreak ? { pageBreak: true } : {}) };
    },
  };
  Object.defineProperty(self, 'height', { get: () => inner.height * scale });
  return self;
}
