import { LineBreaker } from 'linebreak';
import type { DrawOp, GlyphRun } from '../core/types.js';
import { EPS } from '../core/units.js';
import { bidi, mirrored } from './bidi.js';
import type { FontFace, Shaped } from './fonts.js';
import type { Style } from './style.js';

export interface TextSpan { text: string; style: Style; link?: string | undefined }
export type TextWarn = (code: string, message: string, fatalGlyph?: string) => void;

interface Piece {
  readonly shaped: Shaped;
  readonly face: FontFace;
  readonly style: Style;
  readonly link: string | undefined;
  readonly level: number;
  readonly space: boolean;
  readonly width: number;
}
/** Text between two line break opportunities. */
interface Segment { pieces: Piece[]; width: number; trailing: number; hyphen: number | undefined }
interface HardLine { segments: Segment[]; rtl: boolean }
export interface Paragraph { lines: HardLine[]; min: number; max: number; style: Style }

const RTL_RE = /[\u0590-\u08ff\u200f\u202b\u202e\u2067\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const MARK_RE = /^\p{M}$/u;
const SPACE_RE = /^[ \u1680\u2000-\u2006\u2008-\u200a\u205f\u3000]$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u0084\u0086-\u009f]/g;
const DICTIONARY_RE = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const VIRAMA = '\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca';
/** User-perceived characters. Written out because Intl.Segmenter differs between runtimes. */
const GRAPHEME_RE = new RegExp(`.(?:[${VIRAMA}][\\u200c\\u200d]?\\P{M}|\\u200d.|[\\p{M}\\u200c\\u200d])*`, 'gsu');

const SCRIPTS: readonly RegExp[] = [
  'Latin', 'Devanagari', 'Arabic', 'Hebrew', 'Greek', 'Cyrillic', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada',
  'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Tibetan', 'Hangul', 'Han', 'Hiragana', 'Katakana', 'Armenian', 'Georgian', 'Ethiopic',
].map((s) => new RegExp(`\\p{Script=${s}}`, 'u'));
const scriptCache = new Map<number, number>();
/** Index of the script, or -1 for characters shared between scripts. */
function scriptOf(cp: number, ch: string): number {
  if (cp < 0x250) return (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || (cp >= 0xc0 && cp !== 0xd7 && cp !== 0xf7) ? 0 : -1;
  let s = scriptCache.get(cp);
  if (s === undefined) {
    s = SCRIPTS.findIndex((re) => re.test(ch));
    if (s < 0 && /\p{L}/u.test(ch)) s = SCRIPTS.length;
    scriptCache.set(cp, s);
  }
  return s;
}

const isJoiner = (cp: number): boolean => cp === 0x200c || cp === 0x200d;
/** Characters that never draw anything. */
const isInvisible = (cp: number): boolean =>
  cp === 0xad || cp === 0x200b || cp === 0x2060 || cp === 0xfeff || cp === 0x200e || cp === 0x200f || cp === 0x61c ||
  (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || (cp >= 0xfe00 && cp <= 0xfe0f);
const isExtender = (cp: number, ch: string): boolean => cp >= 0x300 && (isJoiner(cp) || (cp >= 0xfe00 && cp <= 0xfe0f) || MARK_RE.test(ch));

const clean = (s: string): string => s.replace(/\r\n?|\u0085|\u2028|\u2029/g, '\n').replace(/\t/g, '    ').replace(CONTROL_RE, '').normalize('NFC');

function makePiece(text: string, face: FontFace, style: Style, link: string | undefined, level: number, space: boolean): Piece {
  const rtl = (level & 1) === 1;
  const spaced = style.letterSpacing !== 0;
  let shaped = face.shape(rtl ? [...text].map(mirrored).join('') : text, rtl, style.language, !spaced);
  if (rtl && shaped.text !== text) shaped = { ...shaped, text };
  const width = shaped.width * style.size + (spaced ? style.letterSpacing * shaped.adv.filter((a) => a > 0).length : 0);
  return { shaped, face, style, link, level, space, width };
}
export function prepare(spans: readonly TextSpan[], base: Style, warn: TextWarn): Paragraph {
  const lines: HardLine[] = [];
  let current: TextSpan[] = [];
  for (const span of spans) {
    const parts = clean(span.text).split('\n');
    parts.forEach((text, i) => {
      if (i > 0) { lines.push(prepareLine(current, base, warn)); current = []; }
      if (text) current.push({ text, style: span.style, link: span.link });
    });
  }
  lines.push(prepareLine(current, base, warn));
  let min = 0;
  let max = 0;
  for (const line of lines) {
    let width = 0;
    let end = 0;
    for (const s of line.segments) {
      min = Math.max(min, s.width);
      end = width + s.width;
      width = end + s.trailing;
    }
    max = Math.max(max, end);
  }
  return { lines, min, max, style: base };
}

function prepareLine(spans: readonly TextSpan[], base: Style, warn: TextWarn): HardLine {
  const text = spans.length === 1 ? spans[0]!.text : spans.map((s) => s.text).join('');
  if (!text) return { segments: [], rtl: base.direction === 'rtl' };
  let levels: Uint8Array | undefined;
  let rtl = base.direction === 'rtl';
  if (rtl || RTL_RE.test(text)) {
    const r = bidi().getEmbeddingLevels(text, base.direction === 'auto' ? undefined : base.direction);
    levels = r.levels;
    rtl = ((r.paragraphs[0]?.level ?? 0) & 1) === 1;
  }
  if (DICTIONARY_RE.test(text)) warn('LINE_BREAKING_LIMITED', 'Thai, Lao, Khmer and Burmese text only wraps at spaces, because it needs a dictionary to find word breaks.');

  const segments: Segment[] = [];
  let pieces: Piece[] = [];
  const breaker = new LineBreaker(text);
  let nextBreak = breaker.nextBreak()?.position ?? text.length;

  let spanIndex = 0;
  let spanEnd = spans[0]!.text.length;
  let buffer = '';
  let face: FontFace | undefined;
  let script = -1;
  let space = false;
  let level = 0;
  let owner = spans[0]!;
  const flush = (): void => {
    if (buffer) pieces.push(makePiece(buffer, face!, owner.style, owner.link, level, space));
    buffer = '';
  };
  const endSegment = (softHyphen: boolean): void => {
    flush();
    if (pieces.length) segments.push(segment(pieces, softHyphen));
    pieces = [];
  };

  let i = 0;
  while (i < text.length) {
    if (i >= nextBreak) {
      endSegment(text.charCodeAt(i - 1) === 0xad);
      nextBreak = breaker.nextBreak()?.position ?? text.length;
    }
    while (i >= spanEnd) {
      flush();
      spanIndex++;
      spanEnd += spans[spanIndex]!.text.length;
    }
    const cp = text.codePointAt(i)!;
    const ch = cp > 0xffff ? text.slice(i, i + 2) : text[i]!;
    const at = i;
    i += ch.length;
    if (isInvisible(cp)) continue;
    const span = spans[spanIndex]!;
    const lv = levels ? levels[at]! : 0;
    // A mark after a space stands alone. Joined to the space it would vanish at the end of a line.
    if (buffer && !space && owner === span && lv === level && isExtender(cp, ch)) {
      if (!isJoiner(cp) || face!.has(cp)) buffer += ch;
      continue;
    }
    const isSpace = SPACE_RE.test(ch);
    const sc = isSpace ? -1 : scriptOf(cp, ch);
    const f = chooseFace(text, at, cp, i, span.style.faces, buffer && sc < 0 ? face : undefined, warn);
    if (buffer && (owner !== span || f !== face || lv !== level || isSpace !== space || (sc >= 0 && script >= 0 && sc !== script))) {
      flush();
      script = -1;
    }
    if (!buffer) script = -1;
    owner = span; face = f; level = lv; space = isSpace;
    if (sc >= 0) script = sc;
    buffer += ch;
  }
  endSegment(false);
  return { segments, rtl };
}

/** First face that has the character and the marks attached to it, else the first that has the character. */
function chooseFace(text: string, at: number, cp: number, next: number, faces: readonly FontFace[], current: FontFace | undefined, warn: TextWarn): FontFace {
  if (current?.has(cp)) return current;
  const marks: number[] = [];
  for (let i = next; i < text.length;) {
    const m = text.codePointAt(i)!;
    if (m < 0x300 || !MARK_RE.test(String.fromCodePoint(m))) break;
    if (!isInvisible(m)) marks.push(m);
    i += m > 0xffff ? 2 : 1;
  }
  let first: FontFace | undefined;
  for (const f of faces) {
    if (!f.has(cp)) continue;
    if (marks.every((m) => f.has(m))) return f;
    first ??= f;
  }
  if (first) return first;
  const ch = text.slice(at, next);
  warn('MISSING_GLYPH', `no font has a glyph for "${ch}" (U+${cp.toString(16).toUpperCase().padStart(4, '0')}).`, ch);
  return faces[0]!;
}

function segment(pieces: Piece[], softHyphen: boolean): Segment {
  let trailing = 0;
  let n = pieces.length;
  while (n > 0 && pieces[n - 1]!.space) trailing += pieces[--n]!.width;
  let width = 0;
  for (let i = 0; i < n; i++) width += pieces[i]!.width;
  const end = pieces[n - 1];
  const hyphen = softHyphen && end ? makePiece('-', end.face, end.style, end.link, end.level, false).width : undefined;
  return { pieces, width, trailing, hyphen };
}

export interface Line {
  /** In visual order, left to right. */
  pieces: Piece[];
  width: number;
  height: number;
  /** Distance from the top of the line to the baseline. */
  baseline: number;
  rtl: boolean;
  /** Last line of a paragraph: never justified. */
  last: boolean;
}

export function breakLines(paragraph: Paragraph, maxWidth: number, warn: TextWarn): Line[] {
  const out: Line[] = [];
  for (const hard of paragraph.lines) {
    let pieces: Piece[] = [];
    let x = 0;
    let previous: Segment | undefined;
    const emit = (last: boolean): void => {
      if (!last && previous?.hyphen !== undefined) {
        const p = pieces[pieces.length - 1]!;
        pieces.push(makePiece('-', p.face, p.style, p.link, p.level, false));
      }
      out.push(finishLine(pieces, hard.rtl, last, paragraph.style));
      pieces = [];
      x = 0;
    };
    for (const seg of hard.segments) {
      if (pieces.length && x + seg.width + (seg.hyphen ?? 0) > maxWidth + EPS) emit(false);
      if (seg.width > maxWidth + EPS) {
        const chunks = splitSegment(seg, maxWidth, warn);
        chunks.forEach((chunk, i) => {
          for (const p of chunk) { pieces.push(p); x += p.width; }
          previous = undefined;
          if (i < chunks.length - 1) emit(false);
        });
      } else {
        for (const p of seg.pieces) pieces.push(p);
        x += seg.width + seg.trailing;
      }
      previous = seg;
    }
    emit(true);
  }
  return out;
}

/** Breaks a word that is wider than the line, between user-perceived characters. */
function splitSegment(seg: Segment, maxWidth: number, warn: TextWarn): Piece[][] {
  const chunks: Piece[][] = [[]];
  let x = 0;
  const next = (): void => { chunks.push([]); x = 0; };
  for (const piece of seg.pieces) {
    if (piece.space || x + piece.width <= maxWidth + EPS) {
      chunks[chunks.length - 1]!.push(piece);
      x += piece.width;
      continue;
    }
    const make = (t: string): Piece => makePiece(t, piece.face, piece.style, piece.link, piece.level, false);
    const chars = piece.shaped.text.match(GRAPHEME_RE) ?? [];
    let i = 0;
    while (i < chars.length) {
      let n = 0;
      let w = 0;
      while (i + n < chars.length) {
        const cw = make(chars[i + n]!).width;
        if (x + w + cw > maxWidth + EPS) break;
        w += cw;
        n++;
      }
      if (n === 0) {
        if (x > 0) { next(); continue; }
        n = 1;
        warn('TEXT_OVERFLOW', `the character "${chars[i]}" is wider than the available width.`);
      }
      let part = make(chars.slice(i, i + n).join(''));
      // Shaping the characters together can change the width, so check again.
      while (n > 1 && x + part.width > maxWidth + EPS) part = make(chars.slice(i, i + --n).join(''));
      if (x > 0 && x + part.width > maxWidth + EPS) { next(); continue; }
      chunks[chunks.length - 1]!.push(part);
      x += part.width;
      i += n;
      if (i < chars.length) next();
    }
  }
  return chunks;
}

function lineBox(style: Style, face: FontFace): { height: number; baseline: number } {
  const asc = face.ascent * style.size;
  const desc = face.descent * style.size;
  const height = style.lineHeight === undefined ? Math.max(1.2 * style.size, asc + desc) : style.lineHeight * style.size;
  return { height, baseline: (height - asc - desc) / 2 + asc };
}

function finishLine(pieces: Piece[], rtl: boolean, last: boolean, base: Style): Line {
  while (pieces.length && pieces[pieces.length - 1]!.space) pieces.pop();
  let above = 0;
  let below = 0;
  let width = 0;
  const grow = (style: Style, face: FontFace): void => {
    const b = lineBox(style, face);
    above = Math.max(above, b.baseline);
    below = Math.max(below, b.height - b.baseline);
  };
  if (!pieces.length) grow(base, base.faces[0]!);
  for (const p of pieces) { grow(p.style, p.face); width += p.width; }
  return { pieces: reorder(pieces), width, height: above + below, baseline: above, rtl, last };
}

/** Unicode bidirectional algorithm rule L2: reverse runs from the highest level down. */
function reorder(pieces: Piece[]): Piece[] {
  let high = 0;
  let low = Infinity;
  for (const p of pieces) { high = Math.max(high, p.level); if (p.level & 1) low = Math.min(low, p.level); }
  if (low === Infinity) return pieces;
  const out = [...pieces];
  for (let level = high; level >= low; level--) {
    for (let i = 0; i < out.length; i++) {
      if (out[i]!.level < level) continue;
      let j = i;
      while (j < out.length && out[j]!.level >= level) j++;
      out.splice(i, j - i, ...out.slice(i, j).reverse());
      i = j;
    }
  }
  return out;
}

const rect = (x: number, y: number, w: number, h: number): Extract<DrawOp, { op: 'path' }>['d'] =>
  [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];

export function drawLine(out: DrawOp[], line: Line, x0: number, y: number, maxWidth: number, align: Style['align']): void {
  const { pieces } = line;
  if (!pieces.length) return;
  const free = maxWidth - line.width;
  let extra = 0;
  if (align === 'justify' && !line.last) {
    const spaces = pieces.reduce((n, p) => n + (p.space ? 1 : 0), 0);
    if (spaces && free > 0) extra = free / spaces;
  }
  const side = align === 'left' || align === 'right' || align === 'center' ? align : (align === 'end') !== line.rtl ? 'right' : 'left';
  let x = x0 + (extra ? 0 : side === 'right' ? free : side === 'center' ? free / 2 : 0);
  const base = y + line.baseline;

  for (let i = 0; i < pieces.length;) {
    // Consecutive pieces with one style share their background, underline and link area.
    const { style, link } = pieces[i]!;
    let j = i;
    let w = 0;
    while (j < pieces.length && pieces[j]!.style === style && pieces[j]!.link === link) { w += pieces[j]!.width + (pieces[j]!.space ? extra : 0); j++; }
    const size = style.size;
    if (style.background) out.push({ op: 'path', d: rect(x, y, w, line.height), fill: style.background });
    drawPieces(out, pieces, i, j, x, base, extra);
    if (style.underline) out.push({ op: 'path', d: rect(x, base + size * 0.1, w, size * 0.05), fill: style.color });
    if (style.strike) out.push({ op: 'path', d: rect(x, base - size * 0.28, w, size * 0.05), fill: style.color });
    if (link !== undefined) out.push({ op: 'link', url: link, x, y, width: w, height: line.height });
    x += w;
    i = j;
  }
}

/** Draws pieces of one style. Neighbours with the same font and direction become a single run. */
function drawPieces(out: DrawOp[], pieces: readonly Piece[], from: number, to: number, x: number, y: number, extra: number): void {
  for (let i = from; i < to;) {
    const first = pieces[i]!;
    const rtl = (first.level & 1) === 1;
    let end = i + 1;
    // Right-to-left text is always joined, because viewers put a line back in reading order one run at a time.
    const joins = (p: Piece): boolean => p.face === first.face && p.level === first.level && (rtl || p.shaped.simple);
    if (joins(first)) while (end < to && joins(pieces[end]!)) end++;

    const { size, letterSpacing, color } = first.style;
    const group = pieces.slice(i, end);
    const text = (rtl ? [...group].reverse() : group).map((p) => p.shaped.text).join('');
    const glyphs: GlyphRun['glyphs'][number][] = [];
    let pen = 0;
    let offset = rtl ? text.length : 0;
    for (const p of group) {
      const s = p.shaped;
      if (rtl) offset -= s.text.length;
      for (let g = 0; g < s.ids.length; g++) {
        glyphs.push({ id: s.ids[g]!, x: pen + s.dx[g]! * size, y: -s.dy[g]! * size, cluster: offset + s.cluster[g]! });
        pen += s.adv[g]! * size + (s.adv[g]! > 0 ? letterSpacing : 0);
      }
      if (p.space) pen += extra;
      if (!rtl) offset += s.text.length;
    }
    out.push({ op: 'glyphs', run: { font: first.face.key, size, color, text, glyphs, ...(rtl ? { rtl } : {}) }, x, y });
    x += pen;
    i = end;
  }
}
