import type { JsonValue, PdfPlugin } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { box, colorField, fields, lengthField, stringField, type PathData } from '../plugin-kit.js';

export type QrLevel = 'L' | 'M' | 'Q' | 'H';

// Error correction codewords per block and number of blocks, by level and version (ISO/IEC 18004, table 9).
const EC_PER_BLOCK: Readonly<Record<QrLevel, readonly number[]>> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const BLOCKS: Readonly<Record<QrLevel, readonly number[]>> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};
const LEVEL_BITS: Readonly<Record<QrLevel, number>> = { L: 1, M: 0, Q: 3, H: 2 };

function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}
const dataCodewords = (version: number, level: QrLevel): number =>
  Math.floor(rawModules(version) / 8) - EC_PER_BLOCK[level][version - 1]! * BLOCKS[level][version - 1]!;

function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
}
function divisor(degree: number): number[] {
  const out = new Array<number>(degree).fill(0);
  out[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) { out[j] = multiply(out[j]!, root); if (j + 1 < degree) out[j]! ^= out[j + 1]!; }
    root = multiply(root, 2);
  }
  return out;
}
function remainder(data: readonly number[], div: readonly number[]): number[] {
  const out = div.map(() => 0);
  for (const b of data) {
    const factor = b ^ out.shift()!;
    out.push(0);
    div.forEach((c, i) => { out[i]! ^= multiply(c, factor); });
  }
  return out;
}

/** Encodes text (as UTF-8) into a square matrix. true is a dark module. */
export function encodeQr(text: string, level: QrLevel = 'M'): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  const need = (v: number): number => 4 + (v < 10 ? 8 : 16) + bytes.length * 8;
  while (version <= 40 && need(version) > dataCodewords(version, level) * 8) version++;
  if (version > 40) throw new PaperloomError('INVALID_FIELD', 'value', `the text is too long for a QR code (${bytes.length} bytes).`, 'Shorten it or use a lower error correction level.');

  const bits: number[] = [];
  const push = (value: number, n: number): void => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((b) => push(b, 8));
  const capacity = dataCodewords(version, level) * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  return draw(version, level, interleave(data, version, level));
}

function interleave(data: readonly number[], version: number, level: QrLevel): number[] {
  const blocks = BLOCKS[level][version - 1]!;
  const ec = EC_PER_BLOCK[level][version - 1]!;
  const raw = Math.floor(rawModules(version) / 8);
  const short = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks) - ec;
  const div = divisor(ec);
  const parts: { data: number[]; ec: number[] }[] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const d = data.slice(at, at + shortLength + (i < short ? 0 : 1));
    at += d.length;
    parts.push({ data: d, ec: remainder(d, div) });
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLength; i++) for (const p of parts) if (i < p.data.length) out.push(p.data[i]!);
  for (let i = 0; i < ec; i++) for (const p of parts) out.push(p.ec[i]!);
  return out;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignment(version: number): number[] {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
  const out = [6];
  for (let pos = version * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

function draw(version: number, level: QrLevel, codewords: readonly number[]): boolean[][] {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean): void => { if (x >= 0 && y >= 0 && x < size && y < size) { grid[y]![x] = dark; fixed[y]![x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const)
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const at = alignment(version);
  at.forEach((x, i) => at.forEach((y, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === at.length - 1) || (i === at.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = (mask: number): void => {
    const d = (LEVEL_BITS[level] << 3) | mask;
    let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((d << 10) | rem) ^ 0x5412;
    const bit = (i: number): boolean => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark); set(b, a, dark);
    }
  }
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (!fixed[y]![x] && i < codewords.length * 8) { grid[y]![x] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1; i++; }
    }
  }
  const flip = (mask: number): void => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y]![x] && MASKS[mask]!(x, y)) grid[y]![x] = !grid[y]![x]; };
  let best = 0;
  let lowest = Infinity;
  for (let m = 0; m < 8; m++) {
    flip(m); format(m);
    const p = penalty(grid);
    if (p < lowest) { lowest = p; best = m; }
    flip(m);
  }
  flip(best); format(best);
  return grid;
}

function penalty(grid: readonly boolean[][]): number {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (const get of [(a: number, b: number) => grid[a]![b]!, (a: number, b: number) => grid[b]![a]!]) {
    for (let a = 0; a < n; a++) {
      let run = 0;
      let line = '';
      for (let b = 0; b < n; b++) {
        run = b > 0 && get(a, b) === get(a, b - 1) ? run + 1 : 1;
        if (run === 5) score += 3; else if (run > 5) score++;
        line += get(a, b) ? '1' : '0';
      }
      const padded = `0000${line}0000`;
      for (const pattern of ['10111010000', '00001011101']) for (let k = padded.indexOf(pattern); k >= 0; k = padded.indexOf(pattern, k + 1)) score += 40;
    }
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const c = grid[y]![x]!;
    if (c) dark++;
    if (x + 1 < n && y + 1 < n && c === grid[y]![x + 1] && c === grid[y + 1]![x] && c === grid[y + 1]![x + 1]) score += 3;
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/**
 * QR codes. Props: `value` (required), `size` (default 72 pt), `level` (L, M, Q or H; default M), `color`,
 * `quietZone` in modules (default 4).
 */
export function qr(): PdfPlugin {
  const parse = (props: JsonValue, path = 'props'): { value: string; size: number; level: QrLevel; color: `#${string}`; quiet: number } => {
    const p = fields(props, path, ['value', 'size', 'level', 'color', 'quietZone']);
    const level = p['level'] ?? 'M';
    if (level !== 'L' && level !== 'M' && level !== 'Q' && level !== 'H') throw new PaperloomError('INVALID_FIELD', `${path}.level`, 'unknown error correction level.', 'Use "L", "M", "Q" or "H".');
    const quiet = p['quietZone'] ?? 4;
    if (typeof quiet !== 'number' || !(quiet >= 0 && quiet <= 20)) throw new PaperloomError('INVALID_FIELD', `${path}.quietZone`, 'expected a number from 0 to 20.', 'Scanners need a quiet zone of 4 modules.');
    return { value: stringField(p['value'], `${path}.value`), size: lengthField(p['size'], `${path}.size`, 72), level, color: colorField(p['color'], `${path}.color`, '#000000'), quiet };
  };
  return {
    name: 'qr',
    validate: (props, path) => void parse(props, path),
    measure: (props) => { const { size } = parse(props); return { width: size, height: size }; },
    draw(props) {
      const p = parse(props);
      const grid = encodeQr(p.value, p.level);
      const cell = p.size / (grid.length + p.quiet * 2);
      const d: PathData = [];
      grid.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          let end = x;
          while (row[end]) end++;
          if (end > x) d.push(...box((x + p.quiet) * cell, (y + p.quiet) * cell, (end - x) * cell, cell));
          x = end;
        }
      });
      return [{ op: 'path', d, fill: p.color }];
    },
  };
}
