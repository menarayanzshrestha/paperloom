import { unzlibSync, zlibSync } from 'fflate';
import { PaperloomError } from '../core/errors.js';

/** Larger images are refused, because a small file can expand to a huge bitmap. */
const MAX_PIXELS = 100_000_000;

export interface EncodedImage { width: number; height: number; dict: string; data: Uint8Array; alpha?: Uint8Array }

const bad = (path: string, message: string, hint = 'Check that the file is a complete PNG or JPEG.', cause?: unknown): PaperloomError => new PaperloomError('IMAGE_ERROR', path, message, hint, { cause });
const u16 = (b: Uint8Array, i: number): number => (b[i]! << 8) | b[i + 1]!;
const u32 = (b: Uint8Array, i: number): number => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const isPng = (b: Uint8Array): boolean => b.length > 33 && u32(b, 0) === 0x89504e47 && u32(b, 4) === 0x0d0a1a0a && u32(b, 12) === 0x49484452;
const isJpeg = (b: Uint8Array): boolean => b.length > 4 && b[0] === 0xff && b[1] === 0xd8;

interface JpegInfo { width: number; height: number; components: number; bits: number; adobe: boolean }
function jpegInfo(b: Uint8Array, path: string): JpegInfo {
  let i = 2;
  let adobe = false;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1]!;
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += marker === 0xff ? 1 : 2; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { bits: b[i + 4]!, height: u16(b, i + 5), width: u16(b, i + 7), components: b[i + 9]!, adobe };
    if (marker === 0xee && b[i + 4] === 0x41 && b[i + 5] === 0x64 && b[i + 6] === 0x6f) adobe = true;
    i += 2 + u16(b, i + 2);
  }
  throw bad(path, 'the JPEG has no size information.');
}

export function imageSize(b: Uint8Array, path: string): { width: number; height: number } {
  let size: { width: number; height: number };
  if (isPng(b)) size = { width: u32(b, 16), height: u32(b, 20) };
  else if (isJpeg(b)) size = jpegInfo(b, path);
  else throw bad(path, 'the image is not a PNG or JPEG.', 'Convert it to PNG or JPEG. For SVG, use the svg plugin.');
  if (!size.width || !size.height) throw bad(path, 'the image has no width or height.');
  if (size.width * size.height > MAX_PIXELS) throw bad(path, `the image has more than ${MAX_PIXELS / 1e6} million pixels.`, 'Resize the image.');
  return { width: size.width, height: size.height };
}

export function encodeImage(b: Uint8Array, path: string): EncodedImage {
  if (isPng(b)) {
    try { return encodePng(b, path); } catch (e) { throw e instanceof PaperloomError ? e : bad(path, 'the PNG data is damaged.', undefined, e); }
  }
  const info = jpegInfo(b, path);
  const space = { 1: '/DeviceGray', 3: '/DeviceRGB', 4: '/DeviceCMYK' }[info.components];
  if (!space || info.bits !== 8) throw bad(path, 'the JPEG uses an unsupported color format.', 'Save it as an 8-bit grayscale, RGB or CMYK JPEG.');
  // Adobe applications store CMYK values inverted.
  const decode = info.components === 4 && info.adobe ? ' /Decode [1 0 1 0 1 0 1 0]' : '';
  return { width: info.width, height: info.height, data: b, dict: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode${decode}` };
}

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function encodePng(b: Uint8Array, path: string): EncodedImage {
  const width = u32(b, 16), height = u32(b, 20), depth = b[24]!, type = b[25]!, interlace = b[28]!;
  const channels = CHANNELS[type];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth) || interlace > 1) throw bad(path, 'the PNG header is invalid.');
  const idat: Uint8Array[] = [];
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  for (let i = 8; i + 12 <= b.length;) {
    const n = u32(b, i);
    const name = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (i + 12 + n > b.length) throw bad(path, 'the PNG is cut short.');
    const body = b.subarray(i + 8, i + 8 + n);
    if (name === 'PLTE') palette = body;
    else if (name === 'tRNS') trns = body;
    else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    i += 12 + n;
  }
  if (!idat.length || (type === 3 && !palette)) throw bad(path, 'the PNG is incomplete.');
  const packed = concat(idat);
  const space = type === 3 ? `[/Indexed /DeviceRGB ${palette!.length / 3 - 1} <${hex(palette!)}>]` : channels <= 2 ? '/DeviceGray' : '/DeviceRGB';

  if (!interlace && !trns && type !== 4 && type !== 6)
    // PDF understands PNG compression, so opaque images are copied as they are.
    return { width, height, data: packed, dict: `/ColorSpace ${space} /BitsPerComponent ${depth} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${channels} /BitsPerComponent ${depth} /Columns ${width} >>` };

  const samples = unpack(packed, width, height, channels, depth, interlace === 1);
  const colors = type === 0 || type === 4 ? 1 : 3;
  const color = new Uint8Array(width * height * colors);
  const alpha = new Uint8Array(width * height);
  const max = (1 << depth) - 1;
  const to8 = (v: number): number => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / max));
  const key = trns && type !== 3 ? Array.from({ length: colors }, (_, c) => u16(trns!, c * 2)) : undefined;
  for (let p = 0; p < width * height; p++) {
    const s = p * channels;
    if (type === 3) {
      const index = samples[s]!;
      color.set(palette!.subarray(index * 3, index * 3 + 3), p * 3);
      alpha[p] = trns?.[index] ?? 255;
      continue;
    }
    for (let c = 0; c < colors; c++) color[p * colors + c] = to8(samples[s + c]!);
    alpha[p] = type === 4 || type === 6 ? to8(samples[s + colors]!) : key?.every((v, c) => samples[s + c] === v) ? 0 : 255;
  }
  return { width, height, data: zlibSync(color), alpha: zlibSync(alpha), dict: `/ColorSpace ${colors === 1 ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 /Filter /FlateDecode` };
}

const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

/** Inflates, removes the row filters, and returns one number per sample. */
function unpack(packed: Uint8Array, width: number, height: number, channels: number, depth: number, interlaced: boolean): Uint16Array {
  const bpp = Math.max(1, (channels * depth) >> 3);
  const passes = interlaced ? ADAM7 : ([[0, 0, 1, 1]] as const);
  const dims = passes.map(([x, y, dx, dy]) => ({ x, y, dx, dy, w: Math.ceil((width - x) / dx), h: Math.ceil((height - y) / dy) })).filter((p) => p.w > 0 && p.h > 0);
  const stride = (w: number): number => Math.ceil((w * channels * depth) / 8);
  // Sized from the header, so damaged or hostile data cannot make it grow.
  const raw = unzlibSync(packed, { out: new Uint8Array(dims.reduce((n, p) => n + (stride(p.w) + 1) * p.h, 0)) });
  const out = new Uint16Array(width * height * channels);
  let at = 0;
  for (const p of dims) {
    const n = stride(p.w);
    let prev = new Uint8Array(n);
    for (let row = 0; row < p.h; row++) {
      const filter = raw[at++]!;
      const line = raw.slice(at, at + n);
      at += n;
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? line[i - bpp]! : 0, up = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
        line[i]! += filter === 1 ? a : filter === 2 ? up : filter === 3 ? (a + up) >> 1 : filter === 4 ? paeth(a, up, c) : 0;
      }
      for (let i = 0; i < p.w * channels; i++) {
        const v = depth === 8 ? line[i]! : depth === 16 ? u16(line, i * 2) : (line[(i * depth) >> 3]! >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1);
        const x = p.x + Math.floor(i / channels) * p.dx;
        out[((p.y + row * p.dy) * width + x) * channels + (i % channels)] = v;
      }
      prev = line;
    }
  }
  return out;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const hex = (b: Uint8Array): string => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
