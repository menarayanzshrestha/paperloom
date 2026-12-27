/** Public types. A document is plain JSON; functions are only accepted in options and as header/footer content. */
// ---------- primitives ----------
export type Unit = 'pt' | 'mm' | 'cm' | 'in' | 'px';
export type Length = number | `${number}${Unit}`;              // bare number = document unit (default pt)
export type Track = Length | `${number}%` | `${number}fr` | 'auto';
export type Sides<T> = T | { top?: T; right?: T; bottom?: T; left?: T };
export type Color = `#${string}`;
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type Row = { readonly [key: string]: JsonValue };

// ---------- pages ----------
type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type PageSize =
  | `A${Digit}` | `B${Digit}` | 'Letter' | 'Legal' | 'Tabloid' | 'Receipt58' | 'Receipt80'
  | { width: Length; height: Length | 'auto' };
export interface PageSetup {
  size?: PageSize;
  orientation?: 'portrait' | 'landscape';
  margin?: Sides<Length>;
}

// ---------- styles ----------
export interface TextStyle {
  font?: string | readonly string[];                           // ordered fallback chain
  fontSize?: Length; bold?: boolean; italic?: boolean;
  color?: Color; background?: Color;
  underline?: boolean; strike?: boolean;
  lineHeight?: number; letterSpacing?: Length;
  align?: 'start' | 'center' | 'end' | 'left' | 'right' | 'justify';
  direction?: 'auto' | 'ltr' | 'rtl';
  language?: string;
}
export interface Border { width: Length; color?: Color; style?: 'solid' | 'dashed' | 'dotted' }
export interface CellStyle extends TextStyle {
  padding?: Sides<Length>; border?: Sides<Border | null>;
  verticalAlign?: 'top' | 'middle' | 'bottom';
}
export interface Flow {
  id?: string; margin?: Sides<Length>;
  keepTogether?: boolean; keepWithNext?: boolean;
  breakBefore?: 'page'; breakAfter?: 'page';
}

// ---------- content ----------
export interface Span extends TextStyle { text: string; link?: string }
export type Inline = string | Span | readonly (string | Span)[];
export interface TextBlock extends Flow { type: 'text'; text: Inline; style?: TextStyle; orphans?: number; widows?: number }
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
export interface HeadingBlock extends Flow {
  type: 'heading'; level: HeadingLevel; text: Inline; style?: TextStyle;
  bookmark?: false | string;                                   // false = no bookmark, a string = another title
  toc?: boolean;                                               // false = not in the table of contents
}
export interface TocBlock extends Flow {
  type: 'toc'; maxLevel?: HeadingLevel;                        // default 3
  indent?: Length; leader?: boolean; style?: TextStyle;
  levelStyles?: readonly TextStyle[];                          // first item = level 1
}
export interface ImageBlock extends Flow {
  type: 'image'; src: string;                                  // asset name, data: URI or allow-listed URL
  width?: Length; height?: Length; fit?: 'contain' | 'cover' | 'fill';
  align?: 'start' | 'center' | 'end'; alt?: string; onMissing?: 'error' | 'placeholder';
}
export type Marker =
  | 'disc' | 'circle' | 'square' | 'decimal' | 'lower-alpha' | 'upper-alpha' | 'lower-roman' | 'upper-roman'
  | { text: string } | { format: string };                     // { format: '({n})' }
export interface ListItem { content: Content; marker?: Marker }
export interface ListBlock extends Flow {
  type: 'list'; ordered?: boolean; start?: number; marker?: Marker | readonly Marker[]; // array = one per depth
  indent?: Length; items: readonly (string | ListItem | ListBlock)[]; style?: TextStyle;
}
export interface ColumnsBlock extends Flow { type: 'columns'; widths?: readonly Track[]; gap?: Length; columns: readonly Content[] }
export interface StackBlock extends Flow { type: 'stack'; content: Content }
export interface DividerBlock extends Flow { type: 'divider'; line?: Border }
export interface SpacerBlock { type: 'spacer'; height: Length }
export interface PageBreak { type: 'pageBreak' }
export interface PluginBlock extends Flow { type: 'plugin'; plugin: string; props: JsonValue }

// ---------- tables ----------
export type Format =
  | { type: 'number'; decimals?: number; group?: string; decimal?: string; grouping?: 'thousand' | 'indian' }
  | { type: 'currency'; symbol: string; decimals?: number; grouping?: 'thousand' | 'indian' }
  | { type: 'percent'; decimals?: number } | { type: 'date'; pattern: string }
  | { type: 'custom'; name: string };                          // looked up in options.formatters
export interface TableColumn {
  key: string; header?: Inline; width?: Track; minWidth?: Length; maxWidth?: Length;
  style?: CellStyle; format?: Format; renderer?: string;       // renderer: looked up in options.renderers
}
export interface Cell { content: Content; colSpan?: number; rowSpan?: number; style?: CellStyle }
export interface TableRow { cells: readonly (string | Cell | null)[]; style?: CellStyle; allowSplit?: boolean }
export interface TableBlock extends Flow {
  type: 'table'; columns: readonly TableColumn[];
  data?: readonly Row[];                                       // records, matched by column key
  rows?: readonly TableRow[];                                  // or explicit cells, for spans
  head?: readonly TableRow[]; foot?: readonly TableRow[];      // head defaults to column headers
  repeatHead?: boolean; repeatFoot?: boolean;
  totals?: readonly { label: Inline; columns: Readonly<Record<string, 'sum' | 'count' | 'average' | 'min' | 'max'>> }[];
  allowRowSplit?: boolean; zebra?: { odd?: Color; even?: Color };
  overflow?: 'shrink' | 'wrap' | 'continue'; repeatColumns?: number; // for 'continue'
  empty?: Content; style?: CellStyle; headStyle?: CellStyle; footStyle?: CellStyle;
}
export type Block =
  | TextBlock | HeadingBlock | ImageBlock | ListBlock | TableBlock | ColumnsBlock | StackBlock
  | DividerBlock | SpacerBlock | PageBreak | PluginBlock | TocBlock;
export type Content = string | Block | readonly (string | Block)[];

// ---------- running content ----------
export interface PageInfo {
  page: number; totalPages: number; section: number;
  width: number; height: number; orientation: 'portrait' | 'landscape';
}
export type Running = Content | null | ((info: PageInfo) => Content | null);  // strings accept {page} and {pages}
export interface RunningSet { default?: Running; first?: Running; last?: Running; odd?: Running; even?: Running }
export type Watermark =
  | { text: string; opacity?: number; angle?: number; style?: TextStyle }
  | { image: string; opacity?: number };
export interface Section {
  page?: PageSetup; header?: Running | RunningSet; footer?: Running | RunningSet;
  watermark?: Watermark;
  content: Content;
}
export interface PdfDocument extends Omit<Section, 'content'> {
  schemaVersion: 1; unit?: Unit;
  metadata?: { title?: string; author?: string; subject?: string; keywords?: readonly string[]; creator?: string; language?: string; createdAt?: string };
  defaultStyle?: TextStyle;
  bookmarks?: boolean | { maxLevel?: HeadingLevel; showPanel?: boolean }; // from headings; default off
  content?: Content; sections?: readonly Section[];            // sections = mixed sizes and orientations
}

// ---------- options, result, extension points ----------
export type BinarySource = Uint8Array | ArrayBuffer | string;
export interface FontFamily { regular: BinarySource; bold?: BinarySource; italic?: BinarySource; boldItalic?: BinarySource }
export interface ResourcePolicy {
  allow?: readonly string[];                                   // default []: no network access
  timeoutMs?: number; maxBytes?: number; maxTotalBytes?: number; maxRedirects?: number;
  allowPrivateNetworks?: boolean;
}
export interface CreateOptions {
  fonts?: Readonly<Record<string, FontFamily>>; images?: Readonly<Record<string, BinarySource>>;
  resources?: ResourcePolicy; plugins?: readonly PdfPlugin[]; backend?: PdfBackend;
  formatters?: Readonly<Record<string, (value: JsonValue, row: Row) => string>>;
  renderers?: Readonly<Record<string, (ctx: { value: JsonValue; row: Row; rowIndex: number }) => Content>>;
  onMissingGlyph?: 'error' | 'warn'; signal?: AbortSignal;
}
export interface PdfWarning { code: string; path: string; message: string }
export interface PdfResult {
  readonly pageCount: number; readonly pages: readonly PageInfo[]; readonly warnings: readonly PdfWarning[];
  toUint8Array(): Uint8Array<ArrayBuffer>; toBlob(): Blob;
}


export interface GlyphRun { font: string; size: number; color: Color;
  /** The characters in reading order. Glyphs are in visual order. */
  text: string; rtl?: boolean; glyphs: readonly { id: number; x: number; y: number; cluster: number }[] }
export type DrawOp =
  | { op: 'glyphs'; run: GlyphRun; x: number; y: number }
  | { op: 'path'; d: readonly (readonly [cmd: 'M' | 'L' | 'C' | 'Z', ...xy: number[]])[]; fill?: Color; stroke?: Border; rule?: 'nonzero' | 'evenodd' }
  | { op: 'image'; image: string; x: number; y: number; width: number; height: number }
  | { op: 'link'; url: string; x: number; y: number; width: number; height: number }
  | { op: 'anchor'; id: string; x: number; y: number }
  | { op: 'bookmark'; title: string; level: HeadingLevel; x: number; y: number }
  | { op: 'group'; matrix?: readonly [number, number, number, number, number, number]; opacity?: number; clip?: readonly [number, number, number, number]; children: readonly DrawOp[] };
export interface PdfPlugin {
  name: string;
  validate?(props: JsonValue, path: string): void;
  measure(props: JsonValue, ctx: { maxWidth: number }): { width: number; height: number };
  draw(props: JsonValue, box: { width: number; height: number }): readonly DrawOp[];
}
export interface PdfBackend {
  begin(info: { metadata: PdfDocument['metadata']; fonts: ReadonlyMap<string, Uint8Array>; images: ReadonlyMap<string, Uint8Array>; showBookmarks?: boolean }): void;
  addPage(page: { width: number; height: number; ops: readonly DrawOp[] }): void;
  end(): Uint8Array<ArrayBuffer>;
}
