import type { DrawOp, TocBlock } from '../core/types.js';
import { toPt } from '../core/units.js';
import { breakLines, drawLine, type Line } from '../text/paragraph.js';
import { mergeStyle, type Style } from '../text/style.js';
import { prepareInline, rectPath, textWarn } from './blocks.js';
import { atomic, EMPTY, type Fragment, type Layout, type LayoutContext, type Placed } from './core.js';
import { headingAnchor, type HeadingEntry } from './headings.js';

/** Space between a title and its page number, in font sizes. */
const GAP = 0.8;

/** Titles with their page numbers. Breaks between entries. */
export function layoutToc(block: TocBlock, width: number, ctx: LayoutContext, path: string): Layout {
  ctx.headings.toc ??= path;
  const maxLevel = block.maxLevel ?? 3;
  const entries = ctx.headings.listed.filter((h) => h.level <= maxLevel);
  if (!entries.length) return EMPTY;
  const base = mergeStyle(ctx.style, block.style, ctx.unit, ctx.fonts);
  const top = Math.min(...entries.map((h) => h.level));
  const indent = block.indent === undefined ? 12 : toPt(block.indent, ctx.unit);
  const rows = entries.map((h) => {
    const style = mergeStyle(base, block.levelStyles?.[h.level - 1], ctx.unit, ctx.fonts);
    return entryRow(h, style, Math.min(indent * (h.level - top), width * 0.4), width, block.leader !== false, ctx, path);
  });
  return new TocLayout(rows, 0);
}

function entryRow(entry: HeadingEntry, style: Style, indent: number, width: number, leader: boolean, ctx: LayoutContext, path: string): Layout {
  const warn = textWarn(ctx, path);
  const one = (text: string): Line => breakLines(prepareInline(text, style, ctx, path), Infinity, warn)[0]!;
  const widest = one('8'.repeat(ctx.headings.digits));
  const room = widest.width;
  const gap = GAP * style.size;
  const lines = breakLines(prepareInline(entry.title, style, ctx, path), Math.max(width - indent - gap - room, 1), warn);
  // The number can use another font than the title, so the last line has to be high enough for both.
  const last = lines[lines.length - 1]!;
  const before = lines.slice(0, -1).reduce((h, l) => h + l.height, 0);
  const above = Math.max(last.baseline, widest.baseline);
  const height = before + above + Math.max(last.height - last.baseline, widest.height - widest.baseline);
  const rtl = ctx.style.direction === 'rtl';
  const draw = (out: DrawOp[], x: number, y: number): void => {
    out.push({ op: 'link', url: `#${headingAnchor(entry.path)}`, x, y, width, height });
    const textWidth = width - indent - gap - room;
    const textX = rtl ? x + gap + room : x + indent;
    const baseline = y + before + above;
    let lineY = y;
    for (const line of lines) {
      drawLine(out, line, textX, line === last ? baseline - last.baseline : lineY, textWidth, rtl ? 'right' : 'left');
      lineY += line.height;
    }
    const number = one(String(ctx.headings.pageOf(entry.path)));
    drawLine(out, number, rtl ? x : x + width - number.width, baseline - number.baseline, number.width, 'left');
    if (!leader) return;
    // Dots are shapes, not text, so that they do not get in the way of searching and copying. They share one grid.
    const step = style.size * 0.45;
    const dot = style.size * 0.09;
    const from = rtl ? number.width + gap / 2 : indent + last.width + gap / 2;
    const to = rtl ? width - indent - last.width - gap / 2 : width - number.width - gap / 2;
    const dots: ReturnType<typeof rectPath>[number][] = [];
    for (let i = Math.ceil(from / step); i * step + dot <= to; i++) dots.push(...rectPath(x + i * step, baseline - dot, dot, dot));
    if (dots.length) out.push({ op: 'path', d: dots, fill: style.color });
  };
  return atomic(width, height, draw, () => ctx.warn('CONTENT_SCALED', path, 'an entry is taller than the page, so it was scaled down.'));
}

class TocLayout implements Layout {
  constructor(private readonly rows: readonly Layout[], private readonly start: number) {}
  get height(): number { return this.rows.slice(this.start).reduce((h, r) => h + r.height, 0); }
  fragment(available: number, full: number): Fragment {
    const parts: Placed[] = [];
    let height = 0;
    let i = this.start;
    for (; i < this.rows.length; i++) {
      const { placed } = this.rows[i]!.fragment(available - height, full);
      if (!placed) break;
      parts.push(placed);
      height += placed.height;
    }
    if (!parts.length) return { placed: null, rest: this };
    return {
      placed: { height, draw(out, x, y) { for (const p of parts) { p.draw(out, x, y); y += p.height; } } },
      rest: i < this.rows.length ? new TocLayout(this.rows, i) : null,
    };
  }
}
