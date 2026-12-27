import type { Border, Cell, CellStyle, Color, Content, JsonValue, Length, Row, Sides, TableBlock, TableColumn, TableRow } from '../../core/types.js';
import { PaperloomError } from '../../core/errors.js';
import { formatValue } from '../../core/format.js';
import { assertContent, isPlainObject } from '../../core/validate.js';
import { toPt, type Box4 } from '../../core/units.js';
import { mergeStyle, type Style } from '../../text/style.js';
import type { LayoutContext } from '../core.js';

type SideName = 'top' | 'right' | 'bottom' | 'left';
const SIDES: readonly SideName[] = ['top', 'right', 'bottom', 'left'];

/** Everything needed to draw one cell, after merging table, column, row and cell styles. */
export interface Look {
  readonly text: Style;
  readonly pad: Box4;
  readonly border: Readonly<Record<SideName, Border | null>>;
  readonly background: Color | undefined;
  readonly verticalAlign: 'top' | 'middle' | 'bottom';
}
export interface ModelCell { col: number; colSpan: number; rowSpan: number; content: Content; look: Look; path: string }
export interface ModelRow { cells: ModelCell[]; allowSplit: boolean; path: string }

const LINE: Border = { width: '0.5pt', color: '#bdbdbd' };
function mergeSides<T, R>(base: Record<SideName, R>, value: Sides<T> | undefined, map: (v: T) => R): Record<SideName, R> {
  if (value === undefined) return base;
  const out = { ...base };
  const perSide = isPlainObject(value) && Object.keys(value).every((k) => (SIDES as readonly string[]).includes(k));
  for (const s of SIDES) {
    const v = perSide ? (value as Record<SideName, T | undefined>)[s] : (value as T);
    if (v !== undefined) out[s] = map(v);
  }
  return out;
}

export class TableModel {
  readonly columnCount: number;
  readonly head: ModelRow[];
  readonly foot: ModelRow[];
  readonly bodyCount: number;
  readonly #tail: ModelRow[] = [];
  readonly #rows: ModelRow[] | undefined;
  readonly #data: readonly Row[];
  readonly #looks = new Map<string, Look>();
  readonly #base: Look;

  constructor(readonly block: TableBlock, readonly ctx: LayoutContext, readonly path: string) {
    const { columns } = block;
    this.columnCount = columns.length;
    const { background: _, ...text } = ctx.style;
    this.#base = {
      text: { ...text, background: undefined }, pad: { top: 3, right: 5, bottom: 3, left: 5 },
      border: { top: LINE, right: LINE, bottom: LINE, left: LINE }, background: undefined, verticalAlign: 'top',
    };
    this.#data = block.data ?? [];
    const headStyle: CellStyle = { bold: true, background: '#eeeeee', ...block.headStyle };
    const footStyle: CellStyle = { bold: true, ...block.footStyle };
    if (block.head) this.head = this.#grid(block.head, `${path}.head`, headStyle, false);
    else if (columns.some((c) => c.header !== undefined))
      this.head = [{
        allowSplit: false, path: `${path}.columns`,
        cells: columns.map((c, col) => ({
          col, colSpan: 1, rowSpan: 1, content: { type: 'text', text: c.header ?? '' }, look: this.#look(col, [headStyle]), path: `${path}.columns[${col}].header`,
        })),
      }];
    else this.head = [];
    const foot = block.foot ? this.#grid(block.foot, `${path}.foot`, footStyle, false) : [];
    this.foot = block.repeatFoot ? foot : [];
    this.#rows = block.rows ? this.#grid(block.rows, `${path}.rows`, undefined, true) : undefined;

    const count = this.#rows?.length ?? this.#data.length;
    if (count === 0 && block.empty !== undefined)
      this.#tail.push({
        allowSplit: true, path: `${path}.empty`,
        cells: [{ col: 0, colSpan: columns.length, rowSpan: 1, content: block.empty, look: this.#look(-1, [{ align: 'center' }]), path: `${path}.empty` }],
      });
    if (block.totals && count > 0) block.totals.forEach((t, i) => this.#tail.push(this.#total(t, i, footStyle)));
    if (!block.repeatFoot) this.#tail.push(...foot);
    this.bodyCount = count + this.#tail.length;
  }

  body(i: number): ModelRow {
    if (this.#rows) return this.#rows[i] ?? this.#tail[i - this.#rows.length]!;
    return i < this.#data.length ? this.#dataRow(i) : this.#tail[i - this.#data.length]!;
  }

  /** Index of the last row that a rowspan ties to row `i`. */
  bandEnd(i: number): number {
    let end = i;
    for (let r = i; r <= end; r++) {
      if (!this.#rows && r < this.#data.length) continue;
      for (const c of this.body(r).cells) end = Math.max(end, r + c.rowSpan - 1);
    }
    return end;
  }

  #dataRow(i: number): ModelRow {
    const { block } = this;
    const row = this.#data[i]!;
    const parity = i % 2 === 0 ? 'odd' : 'even'; // The first row is number 1, so it is odd.
    const cells = block.columns.map((c, col): ModelCell => {
      const path = `${this.path}.data[${i}].${c.key}`;
      return { col, colSpan: 1, rowSpan: 1, content: this.#value(c, row, i, path), look: this.#dataLook(col, parity), path };
    });
    return { cells, allowSplit: block.allowRowSplit ?? true, path: `${this.path}.data[${i}]` };
  }

  #value(c: TableColumn, row: Row, rowIndex: number, path: string): Content {
    const { options } = this.ctx;
    const value: JsonValue | undefined = Object.hasOwn(row, c.key) ? row[c.key] : undefined;
    if (c.renderer === undefined) return formatValue(value, c.format, row, options.formatters, () => path);
    const render = options.renderers && Object.hasOwn(options.renderers, c.renderer) ? options.renderers[c.renderer] : undefined;
    if (!render) throw new PaperloomError('INVALID_FIELD', path, `no renderer named "${c.renderer}".`, 'Add it to options.renderers.');
    const content = render({ value: value ?? null, row, rowIndex });
    assertContent(content, path);
    return content;
  }

  #total(total: NonNullable<TableBlock['totals']>[number], index: number, style: CellStyle): ModelRow {
    const { block } = this;
    const path = `${this.path}.totals[${index}]`;
    const isTotal = (col: number): boolean => Object.hasOwn(total.columns, block.columns[col]!.key);
    const first = block.columns.findIndex((_, i) => !isTotal(i));
    if (first < 0) throw new PaperloomError('INVALID_FIELD', path, 'every column has a total, so there is no room for the label.', 'Leave at least one column without a total.');
    const cells: ModelCell[] = [];
    for (let col = 0; col < block.columns.length; col++) {
      const c = block.columns[col]!;
      if (isTotal(col)) {
        const result = this.#aggregate(c, total.columns[c.key]!);
        const isCount = total.columns[c.key] === 'count';
        const content = isCount ? String(result) : result === null ? '' : formatValue(result, c.format?.type === 'date' ? undefined : c.format, {}, this.ctx.options.formatters, () => `${path}.columns.${c.key}`);
        cells.push({ col, colSpan: 1, rowSpan: 1, content, look: this.#look(col, [style]), path });
        continue;
      }
      let colSpan = 1;
      if (col === first) while (col + colSpan < block.columns.length && !isTotal(col + colSpan)) colSpan++;
      cells.push({ col, colSpan, rowSpan: 1, content: col === first ? { type: 'text', text: total.label } : '', look: this.#look(col, [style]), path });
      col += colSpan - 1;
    }
    return { cells, allowSplit: false, path };
  }

  #aggregate(c: TableColumn, kind: 'sum' | 'count' | 'average' | 'min' | 'max'): number | null {
    let sum = 0, lost = 0, count = 0, min = Infinity, max = -Infinity;
    this.#data.forEach((row, i) => {
      const v = Object.hasOwn(row, c.key) ? row[c.key] : null;
      if (v === null || v === undefined) return;
      count++;
      if (kind === 'count') return;
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw new PaperloomError('INVALID_FIELD', `${this.path}.data[${i}].${c.key}`, `a "${kind}" total needs numbers.`, 'Pass a finite number, or null for an empty cell.');
      // Neumaier summation, so that adding many decimals does not drift.
      const t = sum + v;
      lost += Math.abs(sum) >= Math.abs(v) ? sum - t + v : v - t + sum;
      sum = t;
      min = Math.min(min, v); max = Math.max(max, v);
    });
    if (kind === 'count') return count;
    if (kind === 'sum') return sum + lost;
    if (!count) return null;
    return kind === 'average' ? (sum + lost) / count : kind === 'min' ? min : max;
  }

  /** Places explicit cells on the column grid, skipping the positions taken by rowspans from above. */
  #grid(rows: readonly TableRow[], path: string, style: CellStyle | undefined, zebra: boolean): ModelRow[] {
    const n = this.columnCount;
    const taken = new Array<number>(n).fill(0);
    const out = rows.map((row, r): ModelRow => {
      const cells: ModelCell[] = [];
      const rowPath = `${path}[${r}]`;
      const stripe = zebra ? (r % 2 === 0 ? this.block.zebra?.odd : this.block.zebra?.even) : undefined;
      const layers = [style, stripe ? { background: stripe } : undefined, row.style];
      let col = 0;
      const spans: [number, number][] = [];
      const add = (cell: Cell, i: number, cellPath: string): void => {
        const colSpan = cell.colSpan ?? 1;
        const rowSpan = cell.rowSpan ?? 1;
        for (let k = 0; k < colSpan; k++)
          if (col + k >= n || taken[col + k]! > 0)
            throw new PaperloomError('INVALID_FIELD', cellPath, col + k >= n ? `the cell does not fit: the table has ${n} columns.` : 'the cell overlaps a rowspan from a row above.', 'Reduce "colSpan" or remove a cell from this row.');
        if (r + rowSpan > rows.length) throw new PaperloomError('INVALID_FIELD', `${cellPath}.rowSpan`, `the cell spans ${rowSpan} rows but only ${rows.length - r} are left.`, 'Reduce "rowSpan" or add rows.');
        cells.push({ col, colSpan, rowSpan, content: cell.content, look: this.#look(col, [...layers, cell.style]), path: i < 0 ? rowPath : cellPath });
        for (let k = 0; k < colSpan; k++) spans.push([col + k, rowSpan]);
        col += colSpan;
      };
      const skip = (): void => { while (col < n && taken[col]! > 0) col++; };
      row.cells.forEach((raw, i) => {
        skip();
        add(raw === null ? { content: '' } : typeof raw === 'string' ? { content: raw } : raw, i, `${rowPath}.cells[${i}]`);
      });
      for (skip(); col < n; skip()) add({ content: '' }, -1, rowPath);
      for (let k = 0; k < n; k++) if (taken[k]! > 0) taken[k]!--;
      for (const [k, s] of spans) taken[k] = s - 1;
      return { cells, allowSplit: row.allowSplit ?? this.block.allowRowSplit ?? true, path: rowPath };
    });
    return out;
  }

  #dataLook(col: number, parity: 'odd' | 'even'): Look {
    const key = `${col}${parity}`;
    let look = this.#looks.get(key);
    if (!look) {
      const color = this.block.zebra?.[parity];
      look = this.#look(col, color ? [{ background: color }] : []);
      this.#looks.set(key, look);
    }
    return look;
  }
  #look(col: number, layers: readonly (CellStyle | undefined)[]): Look {
    const { unit, fonts } = this.ctx;
    let look = this.#base;
    for (const s of [this.block.style, this.block.columns[col]?.style, ...layers]) {
      if (!s) continue;
      const { background, padding, border, verticalAlign, ...text } = s;
      look = {
        text: mergeStyle(look.text, text, unit, fonts),
        pad: mergeSides(look.pad as unknown as Record<SideName, number>, padding, (v: Length) => toPt(v, unit)),
        border: mergeSides<Border | null, Border | null>(look.border, border, (v) => v),
        background: background ?? look.background,
        verticalAlign: verticalAlign ?? look.verticalAlign,
      };
    }
    return look;
  }
}
