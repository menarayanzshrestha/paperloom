import type { Content, DrawOp, PageInfo, PdfDocument, Running, RunningSet, Section, Watermark } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { EPS, MAX_PAGE, resolvePage, type PageGeometry } from '../core/units.js';
import { assertContent, isPlainObject } from '../core/validate.js';
import { aborted } from '../resources/load.js';
import { breakLines, drawLine } from '../text/paragraph.js';
import { mergeStyle, type Style } from '../text/style.js';
import { prepareInline, textWarn } from './blocks.js';
import type { Layout, LayoutContext, Placed } from './core.js';
import { stack } from './stack.js';

/** Space between the header or footer and the body. */
const RUNNING_GAP = 8;
const MAX_PASSES = 4;
const MIN_BODY = 20;
const MAX_TOC_PASSES = 6;

interface RunningSource { value: Running | RunningSet | undefined; perSection: boolean; path: string }
interface ResolvedSection {
  geometry: PageGeometry; header: RunningSource; footer: RunningSource;
  watermark: Watermark | undefined; watermarkPath: string; content: Content; path: string;
}
interface Page { section: number; indexInSection: number; body: Placed; top: number; bottom: number }
export interface RenderedPage { info: PageInfo; draw(): DrawOp[] }

function resolveSections(doc: PdfDocument, ctx: LayoutContext): ResolvedSection[] {
  const list: readonly Section[] = doc.sections ?? [{ content: doc.content ?? [] }];
  return list.map((s, i) => {
    const own = doc.sections !== undefined;
    const at = own ? `sections[${i}].` : '';
    const running = (key: 'header' | 'footer'): RunningSource =>
      own && s[key] !== undefined ? { value: s[key], perSection: true, path: at + key } : { value: doc[key], perSection: false, path: key };
    return {
      geometry: resolvePage({ ...doc.page, ...s.page }, ctx.unit, `${at}page`),
      header: running('header'), footer: running('footer'),
      watermark: s.watermark ?? doc.watermark, watermarkPath: `${s.watermark ? at : ''}watermark`,
      content: s.content, path: `${at}content`,
    };
  });
}

function pickRunning(source: RunningSource, page: number, first: boolean, last: boolean): { value: Running | undefined; path: string } {
  const { value, path } = source;
  if (!isPlainObject(value) || 'type' in value) return { value: value as Running | undefined, path };
  const set = value as RunningSet;
  const keys = [...(first ? ['first'] : []), ...(last ? ['last'] : []), page % 2 === 1 ? 'odd' : 'even', 'default'] as (keyof RunningSet)[];
  for (const k of keys) if (set[k] !== undefined) return { value: set[k], path: `${path}.${k}` };
  return { value: undefined, path };
}

/**
 * Lays out the whole document.
 *
 * Headers can depend on the page count, and the page count depends on header heights. So pages are filled using an assumed
 * total, then headers are measured with the real one. If any needs more room than was reserved, layout runs again. Reserved
 * heights only grow, and the last pass reserves the largest height on every page.
 *
 * A table of contents needs the headings and their pages. The first pass finds them and the next one makes room for them.
 * That is settled before headers are looked at, because it moves the content that follows.
 */
export async function renderDocument(doc: PdfDocument, ctx: LayoutContext, signal: AbortSignal | undefined): Promise<RenderedPage[]> {
  const sections = resolveSections(doc, ctx);
  const reserved = { header: new Map<number, number>(), footer: new Map<number, number>() };
  let floor = 0;
  let guess = 1;
  let yielded = Date.now();
  const { headings } = ctx;
  let tocPasses = 0;

  for (let pass = 1; ; pass++) {
    const pages: Page[] = [];
    const counts: number[] = [];

    const running = (which: 'header' | 'footer', section: number, page: number, indexInSection: number, total: number, sectionTotal: number, height: number): Layout | null => {
      const s = sections[section]!;
      const source = s[which];
      const [n, count] = source.perSection ? [indexInSection + 1, sectionTotal] : [page, total];
      const { value, path } = pickRunning(source, page, n === 1, n === count);
      const info = pageInfo(s, section, page, total, height);
      let content = value;
      if (typeof content === 'function') {
        content = content(info);
        if (content === undefined) content = null;
        if (content !== null) assertContent(content, `${path}()`);
      }
      if (content === null || content === undefined) return null;
      const { width, margin } = s.geometry;
      return stack(content, width - margin.left - margin.right, { ...ctx, root: false, tokens: { page, pages: total } }, path);
    };

    for (let si = 0; si < sections.length; si++) {
      const s = sections[si]!;
      const { width, height, margin } = s.geometry;
      let rest: Layout | null = stack(s.content, width - margin.left - margin.right, ctx, s.path);
      let index = 0;
      while (rest) {
        if (signal?.aborted) throw aborted(signal.reason);
        if (Date.now() - yielded > 50) { await new Promise((r) => setTimeout(r, 0)); yielded = Date.now(); }
        const page = pages.length + 1;
        const space = (which: 'header' | 'footer'): number => {
          const h = running(which, si, page, index, guess, index + 2, height)?.height ?? 0;
          return Math.max(h, reserved[which].get(page) ?? 0, floor);
        };
        const top = space('header');
        const bottom = space('footer');
        const body = height - margin.top - margin.bottom - gapped(top) - gapped(bottom);
        if (body < Math.min(MIN_BODY, (height - margin.top - margin.bottom) / 2))
          throw new PaperloomError('LAYOUT_ERROR', s.header.path, `the header and footer leave no room for content on page ${page}.`, 'Make them shorter, reduce the margins or use a larger page.');
        const f = rest.fragment(body, body);
        if (!f.placed) throw new PaperloomError('LAYOUT_ERROR', s.path, 'the content could not be placed on an empty page.', 'Please report this document as a bug.');
        pages.push({ section: si, indexInSection: index, body: f.placed, top, bottom });
        rest = f.rest;
        index++;
      }
      counts.push(index);
    }

    const total = pages.length;
    if (headings.toc !== undefined) {
      headings.restart();
      pages.forEach((p, i) => { headings.startPage(i + 1); p.body.draw([], 0, 0); });
      if (headings.update()) {
        if (++tocPasses > MAX_TOC_PASSES) throw new PaperloomError('LAYOUT_ERROR', headings.toc, 'the headings keep changing, so the table of contents cannot be completed.', 'Make sure renderers always return the same content for the same row.');
        guess = total;
        pass--;
        continue;
      }
    }

    // Measure every header and footer again, now that the totals are known.
    let again = false;
    let tallest = floor;
    const finals = pages.map((p, i) => {
      const s = sections[p.section]!;
      const { geometry } = s;
      const height = geometry.auto ? Math.min(MAX_PAGE, Math.max(1, geometry.margin.top + gapped(p.top) + p.body.height + gapped(p.bottom) + geometry.margin.bottom)) : geometry.height;
      const make = (which: 'header' | 'footer', have: number): Layout | null => {
        const layout = running(which, p.section, i + 1, p.indexInSection, total, counts[p.section]!, height);
        const h = layout?.height ?? 0;
        tallest = Math.max(tallest, h);
        if (h > have + EPS) { again = true; reserved[which].set(i + 1, h); }
        return layout;
      };
      return { header: make('header', p.top), footer: make('footer', p.bottom), height };
    });

    if (again) {
      if (pass > MAX_PASSES) throw new PaperloomError('LAYOUT_ERROR', 'header', 'the header or footer height keeps changing with the page count.', 'Return content of a stable height from the header and footer functions.');
      if (pass === MAX_PASSES) floor = tallest;
      guess = total;
      continue;
    }

    if (headings.toc !== undefined && !headings.listed.length) ctx.warn('TOC_EMPTY', headings.toc, 'there are no headings to list in the table of contents.');
    headings.restart();
    return pages.map((p, i): RenderedPage => {
      const s = sections[p.section]!;
      const { margin, width } = s.geometry;
      const { header, footer, height } = finals[i]!;
      const info = pageInfo(s, p.section, i + 1, total, height);
      return {
        info,
        draw() {
          const out: DrawOp[] = [];
          headings.startPage(i + 1);
          p.body.draw(out, margin.left, margin.top + gapped(p.top));
          drawRunning(out, header, margin.left, margin.top);
          drawRunning(out, footer, margin.left, height - margin.bottom - (footer?.height ?? 0));
          if (s.watermark) drawWatermark(out, s.watermark, width, height, ctx, s.watermarkPath);
          return out;
        },
      };
    });
  }
}

const gapped = (h: number): number => (h > 0 ? h + RUNNING_GAP : 0);

function pageInfo(s: ResolvedSection, section: number, page: number, totalPages: number, height: number): PageInfo {
  const { width } = s.geometry;
  return { page, totalPages, section: section + 1, width, height, orientation: width > height ? 'landscape' : 'portrait' };
}

function drawRunning(out: DrawOp[], layout: Layout | null, x: number, y: number): void {
  if (!layout) return;
  // At least the natural height is available, so nothing can be left over.
  layout.fragment(layout.height, layout.height).placed?.draw(out, x, y);
}

function drawWatermark(out: DrawOp[], mark: Watermark, width: number, height: number, ctx: LayoutContext, path: string): void {
  const opacity = mark.opacity ?? 0.12;
  if ('image' in mark) {
    const info = ctx.images.get(mark.image, `${path}.image`);
    if (!info) return;
    const scale = Math.min((width * 0.6) / info.width, (height * 0.6) / info.height);
    const w = info.width * scale;
    const h = info.height * scale;
    out.push({ op: 'group', opacity, children: [{ op: 'image', image: info.key, x: (width - w) / 2, y: (height - h) / 2, width: w, height: h }] });
    return;
  }
  const base: Style = { ...mergeStyle(ctx.style, { bold: true, color: '#666666' }, ctx.unit, ctx.fonts), size: 72 };
  const style = mergeStyle(base, mark.style, ctx.unit, ctx.fonts);
  const line = breakLines(prepareInline(mark.text.replace(/\s+/g, ' '), style, ctx, path), Infinity, textWarn(ctx, path))[0]!;
  const angle = ((mark.angle ?? -45) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Scale the text down until its rotated box fits on the page.
  const boxW = Math.abs(line.width * cos) + Math.abs(line.height * sin);
  const boxH = Math.abs(line.width * sin) + Math.abs(line.height * cos);
  const scale = Math.min(1, (width * 0.9) / boxW, (height * 0.9) / boxH);
  const children: DrawOp[] = [];
  drawLine(children, line, -line.width / 2, -line.height / 2, line.width, 'left');
  out.push({ op: 'group', opacity, matrix: [cos * scale, sin * scale, -sin * scale, cos * scale, width / 2, height / 2], children });
}
