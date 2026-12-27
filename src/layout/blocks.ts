import type { Block, Border, ColumnsBlock, Content, DrawOp, HeadingBlock, ImageBlock, Inline, PluginBlock, TextBlock } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { EPS, toPt } from '../core/units.js';
import { breakLines, drawLine, prepare, type Line, type Paragraph, type TextSpan, type TextWarn } from '../text/paragraph.js';
import { mergeStyle, type Style } from '../text/style.js';
import { atomic, atTop, EMPTY, type Fragment, type Layout, type LayoutContext, type Placed } from './core.js';
import { markHeading } from './headings.js';
import { layoutList, measureList } from './list.js';
import { rowOf, type RowCell } from './row.js';
import { stack } from './stack.js';
import { layoutTable, measureTable } from './table/table.js';
import { layoutToc } from './toc.js';
import { resolveTracks } from './tracks.js';

type PathOp = Extract<DrawOp, { op: 'path' }>;
export const rectPath = (x: number, y: number, w: number, h: number): PathOp['d'] => [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];

// ---------- text ----------

export function textWarn(ctx: LayoutContext, path: string): TextWarn {
  return (code, message, glyph) => {
    if (glyph !== undefined && ctx.options.onMissingGlyph === 'error')
      throw new PaperloomError('MISSING_GLYPH', path, message, 'Add a font that covers this script to options.fonts and to the "font" list.');
    ctx.warn(code, path, message);
  };
}

const HEADING_SIZE = [2, 1.6, 1.3, 1.15, 1, 0.9];
function textStyle(block: TextBlock | HeadingBlock, ctx: LayoutContext): Style {
  if (block.type === 'text') return mergeStyle(ctx.style, block.style, ctx.unit, ctx.fonts);
  const preset = { ...mergeStyle(ctx.style, { bold: true }, ctx.unit, ctx.fonts), size: ctx.style.size * HEADING_SIZE[block.level - 1]! };
  return mergeStyle(preset, block.style, ctx.unit, ctx.fonts);
}

export function prepareInline(text: Inline, style: Style, ctx: LayoutContext, path: string): Paragraph {
  const spans: TextSpan[] = (Array.isArray(text) ? (text as readonly (string | { text: string })[]) : [text as string | { text: string }]).map((s) => {
    if (typeof s === 'string') return { text: fill(s, ctx), style };
    const span = s as Extract<Exclude<Inline, string>, { text: string }>;
    const linked: Style = span.link !== undefined ? { ...style, color: '#0b57d0', underline: true } : style;
    return { text: fill(span.text, ctx), style: mergeStyle(linked, span, ctx.unit, ctx.fonts), link: span.link };
  });
  return prepare(spans, style, textWarn(ctx, path));
}
function fill(text: string, ctx: LayoutContext): string {
  const t = ctx.tokens;
  return t ? text.replace(/\{(page|pages)\}/g, (_, k: string) => String(k === 'page' ? t.page : t.pages)) : text;
}

class TextLayout implements Layout {
  constructor(
    private readonly lines: readonly Line[], private readonly width: number, private readonly style: Style,
    private readonly orphans: number, private readonly widows: number, private readonly overflow: () => void,
  ) {}
  get height(): number { return this.lines.reduce((h, l) => h + l.height, 0); }

  fragment(available: number, full: number): Fragment {
    const { lines } = this;
    let fit = 0;
    let h = 0;
    while (fit < lines.length && h + lines[fit]!.height <= available + EPS) h += lines[fit++]!.height;
    if (fit === lines.length) return { placed: this.#place(lines), rest: null };
    let take = Math.min(fit, lines.length - Math.min(this.widows, lines.length));
    if (take < Math.min(this.orphans, lines.length)) {
      if (!atTop(available, full)) return { placed: null, rest: this };
      take = fit;
      if (take === 0) { take = 1; this.overflow(); }
    }
    const rest = take < lines.length ? new TextLayout(lines.slice(take), this.width, this.style, this.orphans, this.widows, this.overflow) : null;
    return { placed: this.#place(lines.slice(0, take)), rest };
  }
  #place(lines: readonly Line[]): Placed {
    const { width, style } = this;
    return {
      height: lines.reduce((h, l) => h + l.height, 0),
      draw(out, x, y) {
        for (const line of lines) { drawLine(out, line, x, y, width, style.align); y += line.height; }
      },
    };
  }
}

function layoutText(block: TextBlock | HeadingBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const style = textStyle(block, ctx);
  const warn = textWarn(ctx, path);
  const lines = breakLines(prepareInline(block.text, style, ctx, path), width, warn);
  const text = block.type === 'text' ? block : undefined;
  return new TextLayout(lines, width, style, text?.orphans ?? 2, text?.widows ?? 2, () => warn('CONTENT_TOO_TALL', 'a line of text is taller than the page.'));
}

// ---------- images ----------

function imageBox(block: ImageBlock, natural: { width: number; height: number }, width: number, ctx: LayoutContext): { w: number; h: number } {
  const ratio = natural.height / natural.width;
  let w = block.width === undefined ? undefined : toPt(block.width, ctx.unit);
  let h = block.height === undefined ? undefined : toPt(block.height, ctx.unit);
  if (w === undefined && h === undefined) { w = Math.min(natural.width * 0.75, width); h = w * ratio; }
  else if (w === undefined) w = h! / ratio;
  else if (h === undefined) h = w * ratio;
  if (w > width) { h = block.height === undefined || block.width === undefined ? (h! * width) / w : h; w = width; }
  return { w, h: h! };
}

function imageInfo(block: ImageBlock, ctx: LayoutContext, path: string): { width: number; height: number; key?: string } {
  try {
    const info = ctx.images.get(block.src, `${path}.src`);
    if (info) return info;
  } catch (e) {
    if (block.onMissing !== 'placeholder' || !(e instanceof PaperloomError)) throw e;
    ctx.warn('IMAGE_MISSING', path, `${e.message} A placeholder is shown.`);
  }
  return { width: 120, height: 80 };
}

function layoutImage(block: ImageBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const info = imageInfo(block, ctx, path);
  const { w, h } = imageBox(block, info, width, ctx);
  const rtl = ctx.style.direction === 'rtl';
  const free = width - w;
  const align = block.align ?? 'start';
  const dx = align === 'center' ? free / 2 : (align === 'end') !== rtl ? free : 0;
  const draw: Placed['draw'] = (out, x, y) => {
    x += dx;
    if (info.key === undefined) {
      out.push({ op: 'path', d: rectPath(x, y, w, h), fill: '#eeeeee', stroke: { width: 0.5, color: '#999999' } });
      out.push({ op: 'path', d: [['M', x, y], ['L', x + w, y + h], ['M', x + w, y], ['L', x, y + h]], stroke: { width: 0.5, color: '#999999' } });
      return;
    }
    if (block.fit === 'fill') return void out.push({ op: 'image', image: info.key, x, y, width: w, height: h });
    const s = (block.fit === 'cover' ? Math.max : Math.min)(w / info.width, h / info.height);
    const iw = info.width * s;
    const ih = info.height * s;
    const image: DrawOp = { op: 'image', image: info.key, x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih };
    out.push(block.fit === 'cover' ? { op: 'group', clip: [x, y, w, h], children: [image] } : image);
  };
  return atomic(width, h, draw, () => ctx.warn('CONTENT_SCALED', path, 'the image is taller than the page, so it was scaled down.'));
}

// ---------- other blocks ----------

function layoutColumns(block: ColumnsBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const gap = block.gap === undefined ? 12 : toPt(block.gap, ctx.unit);
  const n = block.columns.length;
  const inner = Math.max(width - gap * (n - 1), n);
  const nested = { ...ctx, root: false };
  const widths = resolveTracks(
    block.columns.map((c, i) => ({ track: block.widths?.[i] ?? '1fr', grow: false, measure: () => measure(c, nested, `${path}.columns[${i}]`) })),
    inner, ctx.unit,
  ).widths;
  const total = widths.reduce((a, b) => a + b, 0);
  const fit = total > inner + EPS ? inner / total : 1;
  if (fit < 1) ctx.warn('COLUMNS_REDUCED', path, 'the columns are wider than the page, so they were narrowed.');
  const cells: RowCell[] = [];
  let x = 0;
  widths.forEach((w, i) => {
    cells.push({ x, layout: stack(block.columns[i]!, w * fit, nested, `${path}.columns[${i}]`) });
    x += w * fit + gap;
  });
  if (ctx.style.direction === 'rtl') widths.forEach((w, i) => { cells[i] = { ...cells[i]!, x: width - cells[i]!.x - w * fit }; });
  return rowOf(cells);
}

export function borderOp(d: PathOp['d'], line: Border, ctx: LayoutContext): PathOp {
  return { op: 'path', d, stroke: { width: toPt(line.width, ctx.unit), color: line.color ?? '#000000', style: line.style ?? 'solid' } };
}

function layoutPlugin(block: PluginBlock, width: number, ctx: LayoutContext, path: string): Layout {
  const plugin = findPlugin(block, ctx, path);
  const size = guard(() => { plugin.validate?.(block.props, `${path}.props`); return plugin.measure(block.props, { maxWidth: width }); }, block, path);
  if (!(size.width >= 0 && size.height >= 0 && Number.isFinite(size.width + size.height)))
    throw new PaperloomError('PLUGIN_ERROR', path, `the plugin "${block.plugin}" returned an invalid size.`, 'measure() must return a finite width and height in points.');
  const shrink = size.width > width + EPS ? width / size.width : 1;
  if (shrink < 1) ctx.warn('CONTENT_SCALED', path, `the "${block.plugin}" element is wider than the space available, so it was scaled down.`);
  return atomic(width, size.height * shrink, (out, x, y) => {
    const children = guard(() => plugin.draw(block.props, size), block, path);
    out.push({ op: 'group', matrix: [shrink, 0, 0, shrink, x, y], children });
  }, () => ctx.warn('CONTENT_SCALED', path, `the "${block.plugin}" element is taller than the page, so it was scaled down.`));
}
function findPlugin(block: PluginBlock, ctx: LayoutContext, path: string): NonNullable<LayoutContext['options']['plugins']>[number] {
  const plugin = ctx.options.plugins?.find((p) => p.name === block.plugin);
  if (!plugin) throw new PaperloomError('PLUGIN_ERROR', `${path}.plugin`, `there is no plugin named "${block.plugin}".`, 'Add it to options.plugins.');
  return plugin;
}
function guard<T>(fn: () => T, block: PluginBlock, path: string): T {
  try { return fn(); } catch (cause) {
    if (cause instanceof PaperloomError) throw cause;
    throw new PaperloomError('PLUGIN_ERROR', path, `the plugin "${block.plugin}" failed: ${cause instanceof Error ? cause.message : String(cause)}.`, 'Check the plugin and its props.', { cause });
  }
}

export function layoutBlock(block: Block, width: number, ctx: LayoutContext, path: string): Layout {
  switch (block.type) {
    case 'text': return layoutText(block, width, ctx, path);
    case 'heading': return markHeading(layoutText(block, width, ctx, path), block, ctx, path);
    case 'toc': return layoutToc(block, width, ctx, path);
    case 'image': return layoutImage(block, width, ctx, path);
    case 'list': return layoutList(block, width, ctx, path);
    case 'table': return layoutTable(block, width, ctx, path);
    case 'columns': return layoutColumns(block, width, ctx, path);
    case 'stack': return stack(block.content, width, ctx, `${path}.content`);
    case 'plugin': return layoutPlugin(block, width, ctx, path);
    case 'pageBreak': return EMPTY;
    case 'spacer': {
      const height = toPt(block.height, ctx.unit);
      // A spacer never spills onto the next page.
      return { height, fragment: (available) => ({ placed: { height: Math.min(height, Math.max(available, 0)), draw: () => undefined }, rest: null }) };
    }
    case 'divider': {
      const line = block.line ?? { width: '0.75pt', color: '#999999' };
      const height = toPt(line.width, ctx.unit);
      return atomic(width, height, (out, x, y) => out.push(borderOp([['M', x, y + height / 2], ['L', x + width, y + height / 2]], line, ctx)), () => undefined);
    }
  }
}

/** Narrowest and preferred width of some content, for automatic column widths. */
export interface Extent { min: number; max: number }

export function measure(content: Content, ctx: LayoutContext, path: string): Extent {
  if (typeof content !== 'string' && Array.isArray(content)) {
    let min = 0, max = 0;
    (content as readonly (string | Block)[]).forEach((c, i) => {
      const e = measure(c, ctx, `${path}[${i}]`);
      min = Math.max(min, e.min); max = Math.max(max, e.max);
    });
    return { min, max };
  }
  const block: Block = typeof content === 'string' ? { type: 'text', text: content } : (content as Block);
  const e = measureBlock(block, ctx, path);
  const margin = block.type !== 'pageBreak' && block.type !== 'spacer' ? block.margin : undefined;
  if (margin === undefined) return e;
  const m = typeof margin === 'object' ? toPt(margin.left ?? 0, ctx.unit) + toPt(margin.right ?? 0, ctx.unit) : 2 * toPt(margin, ctx.unit);
  return { min: e.min + m, max: e.max + m };
}

function measureBlock(block: Block, ctx: LayoutContext, path: string): Extent {
  switch (block.type) {
    case 'text':
    case 'heading': {
      const p = prepareInline(block.text, textStyle(block, ctx), ctx, path);
      return { min: p.min, max: p.max };
    }
    case 'image': {
      const { w } = imageBox(block, imageInfo(block, ctx, path), Infinity, ctx);
      return { min: block.width === undefined && block.height === undefined ? Math.min(w, 24) : w, max: w };
    }
    case 'list': return measureList(block, ctx, path);
    case 'table': return measureTable(block, ctx, path);
    case 'columns': {
      const gap = (block.gap === undefined ? 12 : toPt(block.gap, ctx.unit)) * (block.columns.length - 1);
      return block.columns.map((c, i) => measure(c, ctx, `${path}.columns[${i}]`)).reduce((a, e) => ({ min: a.min + e.min, max: a.max + e.max }), { min: gap, max: gap });
    }
    case 'stack': return measure(block.content, ctx, `${path}.content`);
    case 'plugin': {
      const plugin = findPlugin(block, ctx, path);
      const w = guard(() => { plugin.validate?.(block.props, `${path}.props`); return plugin.measure(block.props, { maxWidth: Infinity }).width; }, block, path);
      return { min: w, max: w };
    }
    default: return { min: 0, max: 0 };
  }
}
