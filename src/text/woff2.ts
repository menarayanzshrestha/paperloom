import { decompress } from 'brotli/decompress.js';
import { buildFont, checkSize, FontDataError, type Table } from './woff.js';

// https://www.w3.org/TR/WOFF2/. In its own file, because the Brotli dictionary is large and only WOFF2 needs it.

const TAGS = ('cmap|head|hhea|hmtx|maxp|name|OS/2|post|cvt |fpgm|glyf|loca|prep|CFF |VORG|EBDT|EBLC|gasp|hdmx|kern|LTSH|PCLT|VDMX|vhea|vmtx|BASE|GDEF|GPOS|GSUB|EBSC|JSTF|MATH|'
  + 'CBDT|CBLC|COLR|CPAL|SVG |sbix|acnt|avar|bdat|bloc|bsln|cvar|fdsc|feat|fmtx|fvar|gvar|hsty|just|lcar|mort|morx|opbd|prop|trak|Zapf|Silf|Glat|Gloc|Feat|Sill').split('|');

/** Reads big-endian values one after another. Reading past the end throws. */
class Reader {
  #at = 0;
  readonly #view: DataView;
  constructor(readonly bytes: Uint8Array) { this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  get left(): number { return this.bytes.length - this.#at; }
  u8(): number { return this.#view.getUint8(this.#at++); }
  u16(): number { const v = this.#view.getUint16(this.#at); this.#at += 2; return v; }
  i16(): number { const v = this.#view.getInt16(this.#at); this.#at += 2; return v; }
  u32(): number { const v = this.#view.getUint32(this.#at); this.#at += 4; return v; }
  take(n: number): Uint8Array {
    if (n > this.left) throw new Error('unexpected end of data');
    this.#at += n;
    return this.bytes.subarray(this.#at - n, this.#at);
  }
  /** UIntBase128 */
  size(): number {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      if (i === 0 && b === 0x80) break;
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) { if (v > 0xffffffff) break; return v; }
    }
    throw new Error('bad number');
  }
  /** 255UInt16 */
  count(): number {
    const b = this.u8();
    return b === 253 ? this.u16() : b === 255 ? this.u8() + 253 : b === 254 ? this.u8() + 506 : b;
  }
}

/** A byte array that grows. */
class Writer {
  #bytes = new Uint8Array(65536);
  length = 0;
  #room(n: number): void {
    if (this.length + n <= this.#bytes.length) return;
    checkSize(this.length + n);
    const next = new Uint8Array(Math.max(this.#bytes.length * 2, this.length + n));
    next.set(this.#bytes.subarray(0, this.length));
    this.#bytes = next;
  }
  u8(v: number): void { this.#room(1); this.#bytes[this.length++] = v; }
  u16(v: number): void { this.#room(2); this.#bytes[this.length++] = v >> 8; this.#bytes[this.length++] = v; }
  add(b: Uint8Array): void { this.#room(b.length); this.#bytes.set(b, this.length); this.length += b.length; }
  done(): Uint8Array { return this.#bytes.slice(0, this.length); }
}

export function unpackWoff2(bytes: Uint8Array): Uint8Array {
  const r = new Reader(bytes);
  r.u32();
  const flavor = r.u32();
  if (flavor === 0x74746366) throw new FontDataError('it is a collection of several fonts, which is not supported');
  r.u32();
  const count = r.u16();
  r.take(6);
  const packed = r.u32();
  r.take(24);

  let total = 0;
  const entries = Array.from({ length: count }, () => {
    const flags = r.u8();
    const tag = (flags & 63) === 63 ? String.fromCharCode(...r.take(4)) : TAGS[flags & 63]!;
    const version = flags >> 6;
    const size = r.size();
    // For glyf and loca, version 3 means "not transformed". For all other tables that is version 0.
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    if (transformed && (tag === 'glyf' || tag === 'loca' ? version !== 0 : tag !== 'hmtx' || version !== 1)) throw new FontDataError(`its "${tag}" table is packed in an unknown way`);
    const length = transformed ? r.size() : size;
    checkSize(total += length);
    return { tag, length, transformed };
  });
  const body = new Reader(decompress(r.take(packed), total));
  if (body.left !== total) throw new Error('wrong size');

  const tables = new Map<string, Uint8Array>();
  const transformed = new Map<string, Uint8Array>();
  for (const e of entries) (e.transformed ? transformed : tables).set(e.tag, body.take(e.length));

  let xMins: Int16Array | undefined;
  const glyf = transformed.get('glyf');
  if (glyf) {
    const g = unpackGlyphs(new Reader(glyf));
    tables.set('glyf', g.glyf);
    tables.set('loca', g.loca);
    xMins = g.xMins;
    // The offsets are always written in the long format, so say so.
    const head = tables.get('head')!.slice();
    head[50] = 0; head[51] = 1;
    tables.set('head', head);
  }
  const hmtx = transformed.get('hmtx');
  if (hmtx) {
    if (!xMins) throw new Error('hmtx needs glyf');
    const hhea = tables.get('hhea')!;
    tables.set('hmtx', unpackMetrics(new Reader(hmtx), (hhea[34]! << 8) | hhea[35]!, xMins));
  }
  return buildFont(flavor, [...tables].map(([tag, data]): Table => ({ tag, data })));
}

/** Left side bearings that equal the left edge of the glyph are left out. */
function unpackMetrics(r: Reader, metrics: number, xMins: Int16Array): Uint8Array {
  const flags = r.u8();
  const widths = Array.from({ length: metrics }, () => r.u16());
  const out = new Writer();
  for (let i = 0; i < xMins.length; i++) {
    const own = i < metrics;
    const bearing = flags & (own ? 1 : 2) ? xMins[i]! : r.i16();
    if (own) out.u16(widths[i]!);
    out.u16(bearing);
  }
  return out.done();
}

function unpackGlyphs(r: Reader): { glyf: Uint8Array; loca: Uint8Array; xMins: Int16Array } {
  r.u16();
  const hasOverlap = (r.u16() & 1) === 1;
  const glyphs = r.u16();
  r.u16();
  const sizes = Array.from({ length: 7 }, () => r.u32());
  const [contours, points, flags, coords, composites, boxes, code] = sizes.map((n) => new Reader(r.take(n))) as [Reader, Reader, Reader, Reader, Reader, Reader, Reader];
  const overlap = hasOverlap ? r.take((glyphs + 7) >> 3) : undefined;
  const hasBox = boxes.take(((glyphs + 31) >> 5) * 4);
  const bit = (map: Uint8Array | undefined, i: number): boolean => map !== undefined && (map[i >> 3]! & (0x80 >> (i & 7))) !== 0;

  const out = new Writer();
  const loca = new DataView(new ArrayBuffer((glyphs + 1) * 4));
  const xMins = new Int16Array(glyphs);
  for (let i = 0; i < glyphs; i++) {
    loca.setUint32(i * 4, out.length);
    const n = contours.i16();
    const box = bit(hasBox, i) ? boxes.take(8) : undefined;
    if (box) xMins[i] = (box[0]! << 8) | box[1]!;
    if (n === 0) { if (box) throw new Error('empty glyph with a box'); continue; }
    out.u16(n);
    if (n < 0) {
      if (!box) throw new Error('composite glyph without a box');
      out.add(box);
      if (copyComponents(composites, out)) copyCode(coords.count(), code, out);
    } else xMins[i] = simpleGlyph(n, points, flags, coords, code, box, bit(overlap, i), out);
    while (out.length & 3) out.u8(0);
  }
  loca.setUint32(glyphs * 4, out.length);
  return { glyf: out.done(), loca: new Uint8Array(loca.buffer), xMins };
}

function copyCode(length: number, from: Reader, out: Writer): void {
  out.u16(length);
  out.add(from.take(length));
}

/** True if instructions follow. */
function copyComponents(from: Reader, out: Writer): boolean {
  let instructions = false;
  for (let more = true; more;) {
    const flags = from.u16();
    out.u16(flags);
    out.add(from.take(2 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0)));
    instructions ||= (flags & 0x100) !== 0;
    more = (flags & 0x20) !== 0;
  }
  return instructions;
}

/** Rebuilds an outline. Returns its left edge. */
function simpleGlyph(contours: number, points: Reader, flagStream: Reader, coords: Reader, code: Reader, box: Uint8Array | undefined, overlap: boolean, out: Writer): number {
  const ends: number[] = [];
  let total = 0;
  for (let i = 0; i < contours; i++) ends.push((total += points.count()) - 1);
  if (total > flagStream.left) throw new Error('more points than data');
  const flags = new Uint8Array(total);
  const xs: number[] = [];
  const ys: number[] = [];
  let x = 0, y = 0;
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (let i = 0; i < total; i++) {
    const f = flagStream.u8();
    const [dx, dy] = step(f & 0x7f, coords);
    x += dx; y += dy;
    left = Math.min(left, x); right = Math.max(right, x); bottom = Math.min(bottom, y); top = Math.max(top, y);
    // Bits: 1 on the curve, 2 and 4 short x and y, 16 and 32 positive if short, otherwise unchanged.
    flags[i] = (f & 0x80 ? 0 : 1) | (i === 0 && overlap ? 0x40 : 0) | pack(dx, 2, 16, xs) | pack(dy, 4, 32, ys);
  }
  if (!total) left = right = bottom = top = 0;
  if (box) out.add(box);
  else for (const v of [left, bottom, right, top]) out.u16(v);
  for (const e of ends) out.u16(e);
  copyCode(coords.count(), code, out);
  for (let i = 0; i < total;) {
    let same = 0;
    while (same < 255 && i + same + 1 < total && flags[i + same + 1] === flags[i]) same++;
    out.u8(flags[i]! | (same ? 8 : 0));
    if (same) out.u8(same);
    i += same + 1;
  }
  for (const b of xs) out.u8(b);
  for (const b of ys) out.u8(b);
  return box ? ((box[0]! << 8) | box[1]!) << 16 >> 16 : left;
}

function pack(d: number, short: number, same: number, to: number[]): number {
  if (d === 0) return same;
  if (Math.abs(d) < 256) { to.push(Math.abs(d)); return short | (d > 0 ? same : 0); }
  to.push((d >> 8) & 255, d & 255);
  return 0;
}

/** Distance to the next point: the flag says how many bytes follow and how they are divided over x and y. */
function step(flag: number, r: Reader): [dx: number, dy: number] {
  const x = (v: number): number => (flag & 1 ? v : -v);
  const y = (v: number): number => (flag & 2 ? v : -v);
  if (flag < 10) return [0, x(((flag & 14) << 7) + r.u8())];
  if (flag < 20) return [x((((flag - 10) & 14) << 7) + r.u8()), 0];
  if (flag < 84) {
    const b = flag - 20;
    const c = r.u8();
    return [x(1 + (b & 0x30) + (c >> 4)), y(1 + ((b & 0x0c) << 2) + (c & 15))];
  }
  if (flag < 120) {
    const b = flag - 84;
    return [x(1 + (Math.floor(b / 12) << 8) + r.u8()), y(1 + (((b % 12) >> 2) << 8) + r.u8())];
  }
  if (flag < 124) {
    const a = r.u8();
    const b = r.u8();
    return [x((a << 4) + (b >> 4)), y(((b & 15) << 8) + r.u8())];
  }
  return [x(r.u16()), y(r.u16())];
}
