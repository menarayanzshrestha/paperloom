import type { Block, Content, DrawOp, Flow } from '../core/types.js';
import { EPS, sidesPt, type Box4 } from '../core/units.js';
import { atTop, NOTHING, type Fragment, type Layout, type LayoutContext, type Placed } from './core.js';
import { layoutBlock } from './blocks.js';

const ZERO: Box4 = { top: 0, right: 0, bottom: 0, left: 0 };

/** The shared parts of the stack's fragments: its blocks, their margins, and how to lay each one out. */
export class Flowed {
  readonly items: readonly (string | Block)[];
  readonly #isList: boolean;
  constructor(content: Content, readonly width: number, readonly ctx: LayoutContext, readonly path: string) {
    this.#isList = Array.isArray(content);
    this.items = Array.isArray(content) ? (content as readonly (string | Block)[]) : [content as string | Block];
  }
  flow(i: number): Flow | undefined {
    const b = this.items[i]!;
    return typeof b === 'string' || b.type === 'pageBreak' || b.type === 'spacer' ? undefined : b;
  }
  isBreak(i: number): boolean {
    const b = this.items[i]!;
    return typeof b !== 'string' && b.type === 'pageBreak';
  }
  margin(i: number): Box4 {
    const b = this.items[i]!;
    if (typeof b !== 'string' && (b.type === 'pageBreak' || b.type === 'spacer')) return ZERO;
    if (typeof b !== 'string' && b.margin !== undefined) return sidesPt(b.margin, this.ctx.unit);
    if (!this.ctx.root) return ZERO;
    return typeof b !== 'string' && b.type === 'heading' ? { ...ZERO, top: 10, bottom: 5 } : { ...ZERO, bottom: 6 };
  }
  build(i: number): Layout {
    const b = this.items[i]!;
    const m = this.margin(i);
    const path = this.#isList ? `${this.path}[${i}]` : this.path;
    return layoutBlock(typeof b === 'string' ? { type: 'text', text: b } : b, Math.max(this.width - m.left - m.right, 1), this.ctx, path);
  }
  keepWithNext(i: number): boolean {
    const b = this.items[i]!;
    const flow = this.flow(i);
    return flow?.keepWithNext ?? (typeof b !== 'string' && b.type === 'heading');
  }
}

/** Blocks from top to bottom. */
export class StackLayout implements Layout {
  constructor(
    private readonly source: Flowed,
    private readonly start = 0,
    /** Layout of the first block when part of it is already on an earlier page. */
    private readonly first?: Layout,
    private readonly continued = false,
  ) {}

  get height(): number {
    let y = 0;
    let below = 0;
    for (let i = this.start; i < this.source.items.length; i++) {
      if (this.source.isBreak(i)) continue;
      const m = this.source.margin(i);
      const top = i === this.start && this.continued ? 0 : Math.max(below, m.top);
      y += top + (i === this.start && this.first ? this.first : this.source.build(i)).height;
      below = m.bottom;
    }
    return y + below;
  }

  fragment(available: number, full: number): Fragment {
    const { source } = this;
    const n = source.items.length;
    const top = atTop(available, full);
    const parts: { placed: Placed; x: number; y: number; id: string | undefined }[] = [];
    const layouts: Layout[] = [];
    let y = 0;
    let below = 0;
    const done = (rest: Layout | null, pageBreak?: boolean): Fragment => ({ placed: stackPlaced(parts, y), rest, ...(pageBreak ? { pageBreak } : {}) });

    for (let i = this.start; i < n; i++) {
      const isFirst = i === this.start;
      if (source.isBreak(i)) return done(i + 1 < n ? new StackLayout(source, i + 1, undefined, true) : null, true);
      const flow = source.flow(i);
      const margin = source.margin(i);
      const isContinued = isFirst && this.continued;
      if (flow?.breakBefore && !isContinued && !(top && parts.length === 0)) return done(new StackLayout(source, i, undefined, true), true);

      const layout = isFirst && this.first ? this.first : source.build(i);
      layouts.push(layout);
      const gap = isContinued ? 0 : Math.max(below, margin.top);
      const isTop = top && parts.length === 0;
      const room = isTop ? Math.max(available - gap, 1) : available - y - gap;
      const limit = isTop ? room : full;
      const moveWhole = flow?.keepTogether === true && !isTop && layout.height > room + EPS && layout.height <= full + EPS;
      const f: Fragment = room <= 0 || moveWhole ? { placed: null, rest: layout } : layout.fragment(room, limit);

      if (!f.placed) {
        // Take back blocks that must stay with this one, unless that would leave the page empty.
        let j = i;
        while (j > this.start && source.keepWithNext(j - 1)) j--;
        if (j === this.start && top) j = i;
        parts.length = j - this.start;
        if (parts.length === 0) return { placed: null, rest: this };
        const last = parts[parts.length - 1]!;
        y = last.y + last.placed.height;
        return done(new StackLayout(source, j, layouts[j - this.start], true));
      }
      parts.push({ placed: f.placed, x: margin.left, y: y + gap, id: isFirst && this.first ? undefined : flow?.id });
      y += gap + f.placed.height;
      if (f.rest) return done(new StackLayout(source, i, f.rest, true), f.pageBreak);
      if ((flow?.breakAfter || f.pageBreak) && i + 1 < n) return done(new StackLayout(source, i + 1, undefined, true), true);
      below = margin.bottom;
    }
    y = Math.max(y, Math.min(y + below, available));
    return done(null);
  }
}

function stackPlaced(parts: readonly { placed: Placed; x: number; y: number; id: string | undefined }[], height: number): Placed {
  if (!parts.length) return NOTHING;
  return {
    height,
    draw(out: DrawOp[], x: number, y: number) {
      for (const p of parts) {
        if (p.id !== undefined) out.push({ op: 'anchor', id: p.id, x: x + p.x, y: y + p.y });
        p.placed.draw(out, x + p.x, y + p.y);
      }
    },
  };
}

export const stack = (content: Content, width: number, ctx: LayoutContext, path: string): Layout => new StackLayout(new Flowed(content, width, ctx, path));
