import type { HeadingBlock, HeadingLevel, Inline, PdfDocument } from '../core/types.js';
import type { Layout, LayoutContext } from './core.js';

export interface HeadingEntry { readonly path: string; readonly level: HeadingLevel; readonly title: string; readonly page: number }

/** Name of the link target of a heading. */
export const headingAnchor = (path: string): string => `paperloom:${path}`;

/**
 * The headings of a document, recorded while its pages are drawn, because only then is their page known.
 *
 * A table of contents is laid out with the headings of the previous pass. Page numbers are looked up when it is drawn, so
 * layout only has to run again if the headings themselves or the room for the numbers changed.
 */
export class Headings {
  /** Deepest level that gets a bookmark. 0 = no bookmarks. */
  readonly bookmarkLevel: number;
  /** Path of a table of contents, if there is one. */
  toc: string | undefined;
  /** Headings to list, as known from the previous pass. */
  listed: readonly HeadingEntry[] = [];
  /** Digits to make room for. Never shrinks, so that layout always settles. */
  digits = 2;
  #page = 0;
  #found: HeadingEntry[] = [];
  #seen = new Set<string>();
  #pages = new Map<string, number>();

  constructor(bookmarks: PdfDocument['bookmarks']) {
    this.bookmarkLevel = !bookmarks ? 0 : bookmarks === true ? 6 : (bookmarks.maxLevel ?? 6);
  }
  restart(): void { this.#found = []; this.#seen = new Set(); }
  startPage(page: number): void { this.#page = page; }
  /** False if this heading was drawn before, as happens in the repeated head of a table. */
  add(path: string, level: HeadingLevel, title: string, listed: boolean): boolean {
    if (this.#seen.has(path)) return false;
    this.#seen.add(path);
    if (listed) this.#found.push({ path, level, title, page: this.#page });
    return true;
  }
  /** Takes over what was found. True if a table of contents has to be laid out again. */
  update(): boolean {
    const key = (list: readonly HeadingEntry[]): string => JSON.stringify(list.map((h) => [h.path, h.level, h.title]));
    const digits = Math.max(this.digits, String(this.#found[this.#found.length - 1]?.page ?? 0).length);
    const changed = digits !== this.digits || key(this.#found) !== key(this.listed);
    this.digits = digits;
    this.listed = this.#found;
    this.#pages = new Map(this.#found.map((h) => [h.path, h.page]));
    return changed;
  }
  pageOf(path: string): number { return this.#pages.get(path) ?? 0; }
}

function plainText(text: Inline): string {
  const parts = Array.isArray(text) ? (text as readonly (string | { text: string })[]) : [text as string | { text: string }];
  return parts.map((s) => (typeof s === 'string' ? s : s.text)).join('').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
}

/** Makes a heading report itself when its first line is drawn. */
export function markHeading(layout: Layout, block: HeadingBlock, ctx: LayoutContext, path: string): Layout {
  const title = plainText(block.text);
  // Headings in headers and footers repeat on every page, so they are not part of the document's structure.
  if (ctx.tokens || !title) return layout;
  const { headings } = ctx;
  const self: Layout = {
    get height() { return layout.height; },
    fragment(available, full) {
      const f = layout.fragment(available, full);
      const { placed } = f;
      if (!placed) return { placed: null, rest: self };
      return {
        ...f,
        placed: {
          height: placed.height,
          draw(out, x, y) {
            if (headings.add(path, block.level, title, block.toc !== false)) {
              if (headings.toc !== undefined) out.push({ op: 'anchor', id: headingAnchor(path), x, y });
              if (block.level <= headings.bookmarkLevel && block.bookmark !== false) out.push({ op: 'bookmark', title: block.bookmark ?? title, level: block.level, x, y });
            }
            placed.draw(out, x, y);
          },
        },
      };
    },
  };
  return self;
}
