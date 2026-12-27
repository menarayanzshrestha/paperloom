import { unzlibSync } from 'fflate';
import { PaperloomError } from '../core/errors.js';

export interface Table { tag: string; data: Uint8Array }
/** Largest unpacked font. Protects against small files that claim to unpack to gigabytes. */
export const MAX_FONT_BYTES = 100_000_000;

const memo = new WeakMap<Uint8Array, Promise<Uint8Array>>();

/** Turns WOFF and WOFF2 fonts into plain TrueType or OpenType data. Other data is returned as it is. */
export function unpackFont(bytes: Uint8Array, path: string): Promise<Uint8Array> | Uint8Array {
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== 'wOFF' && magic !== 'wOF2') return bytes;
  let done = memo.get(bytes);
  if (!done) {
    done = (magic === 'wOFF' ? Promise.resolve(bytes).then(unpackWoff) : import('./woff2.js').then((m) => m.unpackWoff2(bytes))).catch((cause: unknown) => {
      const reason = cause instanceof FontDataError ? cause.message : 'the data is damaged or incomplete';
      throw new PaperloomError('FONT_ERROR', path, `the ${magic === 'wOFF' ? 'WOFF' : 'WOFF2'} font could not be unpacked: ${reason}.`, 'Check that the file is complete, or use a TTF or OTF version of the font.', { cause });
    });
    memo.set(bytes, done);
    // A failure must name the field it is used in this time, so it is not kept.
    done.catch(() => memo.delete(bytes));
  }
  return done;
}

/** A problem that is worth telling the user about in detail. */
export class FontDataError extends Error {}

export function checkSize(size: number): void {
  if (size > MAX_FONT_BYTES) throw new FontDataError(`it unpacks to more than ${MAX_FONT_BYTES / 1e6} MB`);
}

function unpackWoff(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(12);
  const entries = Array.from({ length: count }, (_, i) => {
    const at = 44 + 20 * i;
    return { tag: String.fromCharCode(...bytes.subarray(at, at + 4)), offset: view.getUint32(at + 4), packed: view.getUint32(at + 8), size: view.getUint32(at + 12) };
  });
  // Before any memory is set aside.
  checkSize(entries.reduce((n, e) => n + e.size, 0));
  const tables = entries.map(({ tag, offset, packed, size }): Table => {
    if (offset + packed > bytes.length || packed > size) throw new Error('table out of range');
    const raw = bytes.subarray(offset, offset + packed);
    const data = packed < size ? unzlibSync(raw, { out: new Uint8Array(size) }) : raw;
    if (data.length !== size) throw new Error('wrong table size');
    return { tag, data };
  });
  return buildFont(view.getUint32(4), tables);
}

/** Writes a font file. Checksums stay zero: only our own parser reads this, and the PDF gets a new subset. */
export function buildFont(flavor: number, tables: readonly Table[]): Uint8Array {
  if (!tables.length) throw new Error('no tables');
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const padded = (n: number): number => (n + 3) & ~3;
  const head = 12 + 16 * sorted.length;
  const out = new Uint8Array(sorted.reduce((n, t) => n + padded(t.data.length), head));
  const view = new DataView(out.buffer);
  const power = Math.floor(Math.log2(sorted.length));
  view.setUint32(0, flavor);
  view.setUint16(4, sorted.length);
  view.setUint16(6, 16 << power);
  view.setUint16(8, power);
  view.setUint16(10, 16 * sorted.length - (16 << power));
  let offset = head;
  sorted.forEach(({ tag, data }, i) => {
    const at = 12 + 16 * i;
    for (let k = 0; k < 4; k++) out[at + k] = tag.charCodeAt(k);
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, data.length);
    out.set(data, offset);
    offset += padded(data.length);
  });
  return out;
}
