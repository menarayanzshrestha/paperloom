import type { DrawOp, ListBlock, ListItem, Marker } from '../core/types.js';
import { toPt } from '../core/units.js';
import { breakLines, drawLine, type Line } from '../text/paragraph.js';
import { mergeStyle, type Style } from '../text/style.js';
import type { Fragment, Layout, LayoutContext, Placed } from './core.js';
import { measure, prepareInline, textWarn, type Extent } from './blocks.js';
import { stack } from './stack.js';

const GAP = 5;

export function toLetters(n: number): string {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + ((n - 1) % 26)) + s;
  return s || '0';
}
const ROMAN: readonly (readonly [number, string])[] = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
];
/** Numbers outside 1 to 3999 have no standard roman form and fall back to digits. */
export function toRoman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  let s = '';
  for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; }
  return s;
}

type Shape = 'disc' | 'circle' | 'square';
const isShape = (m: Marker): m is Shape => m === 'disc' || m === 'circle' || m === 'square';
function markerText(m: Exclude<Marker, Shape>, n: number): string {
  if (typeof m === 'object') return 'text' in m ? m.text : m.format.replaceAll('{n}', String(n));
  switch (m) {
    case 'decimal': return `${n}.`;
    case 'lower-alpha': return `${toLetters(n)}.`;
    case 'upper-alpha': return `${toLetters(n).toUpperCase()}.`;
    case 'lower-roman': return `${toRoman(n)}.`;
    case 'upper-roman': return `${toRoman(n).toUpperCase()}.`;
  }
}

const ORDERED: readonly Marker[] = ['decimal', 'lower-alpha', 'lower-roman'];
const BULLETS: readonly Marker[] = ['disc', 'circle', 'square'];

interface Item { marker?: { shape: Shape } | { line: Line }; content?: ListItem['content']; list?: ListBlock; path: string }
interface Plan { items: Item[]; indent: number; style: Style; ctx: LayoutContext }

const depths = new WeakMap<LayoutContext, number>();
const markersOf = new WeakMap<LayoutContext, readonly Marker[]>();

function plan(block: ListBlock, ctx: LayoutContext, path: string): Plan {
  const style = mergeStyle(ctx.style, block.style, ctx.unit, ctx.fonts);
  const depth = depths.get(ctx) ?? 0;
  const own = block.marker === undefined ? undefined : Array.isArray(block.marker) ? (block.marker as readonly Marker[]) : undefined;
  const inherited = own ?? (block.marker === undefined ? markersOf.get(ctx) : undefined);
  const single = block.marker !== undefined && !own ? (block.marker as Marker) : undefined;
  // An array of markers holds one entry per depth and is passed on to nested lists that do not set their own.
  const level = own ? 0 : depth;
  const fallback = block.ordered ? ORDERED : BULLETS;
  const marker = single ?? (inherited ? inherited[level % inherited.length]! : fallback[depth % fallback.length]!);
  const inner: LayoutContext = { ...ctx, root: false, style };
  depths.set(inner, own ? 1 : depth + 1);
  if (inherited) markersOf.set(inner, inherited);

  let n = block.start ?? 1;
  let widest = 0;
  const items = block.items.map((raw, i): Item => {
    const itemPath = `${path}.items[${i}]`;
    if (typeof raw !== 'string' && 'type' in raw) return { list: raw, path: itemPath };
    const item: ListItem = typeof raw === 'string' ? { content: raw } : raw;
    const m = item.marker ?? marker;
    const number = n++;
    if (isShape(m)) { widest = Math.max(widest, style.size * 0.4); return { marker: { shape: m }, content: item.content, path: itemPath }; }
    const markerStyle: Style = { ...style, align: 'left', underline: false, strike: false };
    const line = breakLines(prepareInline(markerText(m, number), markerStyle, { ...inner, tokens: undefined } as LayoutContext, itemPath), Infinity, textWarn(ctx, itemPath))[0]!;
    widest = Math.max(widest, line.width);
    return { marker: { line }, content: item.content, path: itemPath };
  });
  const indent = Math.max(block.indent === undefined ? 18 : toPt(block.indent, ctx.unit), widest + GAP);
  return { items, indent, style, ctx: inner };
}

export function layoutList(block: ListBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const p = plan(block, ctx, path);
  return new ListLayout(p, width, 0);
}

export function measureList(block: ListBlock, ctx: LayoutContext, path: string): Extent {
  const p = plan(block, ctx, path);
  const out = { min: 0, max: 0 };
  for (const item of p.items) {
    const e = item.list ? measureList(item.list, p.ctx, item.path) : measure(item.content!, p.ctx, `${item.path}.content`);
    out.min = Math.max(out.min, e.min + p.indent);
    out.max = Math.max(out.max, e.max + p.indent);
  }
  return out;
}

class ListLayout implements Layout {
  constructor(private readonly plan: Plan, private readonly width: number, private readonly start: number, private readonly first?: Layout) {}

  #build(i: number): Layout {
    const { plan } = this;
    const item = plan.items[i]!;
    const width = Math.max(this.width - plan.indent, 1);
    return item.list ? layoutList(item.list, width, plan.ctx, item.path) : stack(item.content!, width, plan.ctx, `${item.path}.content`);
  }
  get height(): number {
    let h = 0;
    for (let i = this.start; i < this.plan.items.length; i++) h += (i === this.start && this.first ? this.first : this.#build(i)).height;
    return h;
  }
  fragment(available: number, full: number): Fragment {
    const { plan, width } = this;
    const rtl = plan.style.direction === 'rtl';
    const parts: { y: number; placed: Placed; item: Item; marked: boolean }[] = [];
    let y = 0;
    let rest: Layout | null = null;
    for (let i = this.start; i < plan.items.length; i++) {
      const resumed = i === this.start && this.first !== undefined;
      const layout = resumed ? this.first! : this.#build(i);
      const f = layout.fragment(available - y, full);
      if (!f.placed) {
        if (!parts.length) return { placed: null, rest: this };
        rest = new ListLayout(plan, width, i, resumed ? layout : undefined);
        break;
      }
      // The marker belongs to the first part only.
      parts.push({ y, placed: f.placed, item: plan.items[i]!, marked: !resumed });
      y += f.placed.height;
      if (f.rest) { rest = new ListLayout(plan, width, i, f.rest); break; }
    }
    return {
      rest,
      placed: {
        height: y,
        draw(out, x, top) {
          for (const p of parts) {
            if (p.marked && p.item.marker) drawMarker(out, p.item.marker, x, top + p.y, width, plan, rtl);
            p.placed.draw(out, x + (rtl ? 0 : plan.indent), top + p.y);
          }
        },
      },
    };
  }
}

function drawMarker(out: DrawOp[], marker: NonNullable<Item['marker']>, x: number, y: number, width: number, plan: Plan, rtl: boolean): void {
  const { style } = plan;
  if ('line' in marker) {
    const w = marker.line.width;
    drawLine(out, marker.line, rtl ? x + width - plan.indent + GAP : x + plan.indent - GAP - w, y, w, 'left');
    return;
  }
  const face = style.faces[0]!;
  const asc = face.ascent * style.size;
  const desc = face.descent * style.size;
  const lineHeight = style.lineHeight === undefined ? Math.max(1.2 * style.size, asc + desc) : style.lineHeight * style.size;
  const cy = y + (lineHeight - asc - desc) / 2 + asc - style.size * 0.26;
  const r = style.size * (marker.shape === 'square' ? 0.14 : 0.16);
  const cx = rtl ? x + width - plan.indent + GAP + r : x + plan.indent - GAP - r;
  if (marker.shape === 'square') out.push({ op: 'path', d: [['M', cx - r, cy - r], ['L', cx + r, cy - r], ['L', cx + r, cy + r], ['L', cx - r, cy + r], ['Z']], fill: style.color });
  else {
    const k = r * 0.5523;
    const d: Extract<DrawOp, { op: 'path' }>['d'] = [
      ['M', cx + r, cy], ['C', cx + r, cy + k, cx + k, cy + r, cx, cy + r], ['C', cx - k, cy + r, cx - r, cy + k, cx - r, cy],
      ['C', cx - r, cy - k, cx - k, cy - r, cx, cy - r], ['C', cx + k, cy - r, cx + r, cy - k, cx + r, cy], ['Z'],
    ];
    out.push(marker.shape === 'disc' ? { op: 'path', d, fill: style.color } : { op: 'path', d, stroke: { width: style.size * 0.06, color: style.color } });
  }
}
