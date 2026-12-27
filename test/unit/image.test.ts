import { createCanvas } from '@napi-rs/canvas';
import { zlibSync } from 'fflate';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { encodeImage, imageSize } from '../../src/backend/image.js';
import { createPdf } from '../../src/index.js';
import { renderPage } from '../helpers/pdf.js';

const W = 8, H = 8;
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(name: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  out.set(new TextEncoder().encode(name), 4); out.set(body, 8);
  let c = 0xffffffff;
  for (const b of out.subarray(4, 8 + body.length)) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8);
  view.setUint32(8 + body.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
function png(type: number, depth: number, raw: Uint8Array, extra: Uint8Array[] = [], interlace = 0): Uint8Array {
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, W); new DataView(head.buffer).setUint32(4, H);
  head.set([depth, type, 0, 0, interlace], 8);
  return new Uint8Array(Buffer.concat([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...extra, chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array(0))]));
}
const scanlines = (stride: number, fill: (row: number, i: number) => number, filter = 0): Uint8Array => {
  const out = new Uint8Array((stride + 1) * H);
  for (let y = 0; y < H; y++) { out[y * (stride + 1)] = filter; for (let i = 0; i < stride; i++) out[y * (stride + 1) + 1 + i] = fill(y, i); }
  return out;
};
/** Draws the image on a white page through the whole pipeline and reads one pixel back with pdf.js. */
async function pixel(bytes: Uint8Array, x = 4, y = 4): Promise<number[]> {
  const pdf = await createPdf({ schemaVersion: 1, page: { size: { width: 80, height: 80 }, margin: 0 }, content: { type: 'image', src: 'i', width: 80 } }, { images: { i: bytes } });
  const r = await renderPage(pdf.toUint8Array(), 1);
  const i = ((y * 10 + 5) * r.width + x * 10 + 5) * 4;
  return [...r.data.slice(i, i + 3)];
}
const near = (a: number[], b: number[], tolerance = 3): void => a.forEach((v, i) => expect(Math.abs(v - b[i]!), `${a} vs ${b}`).toBeLessThanOrEqual(tolerance));

describe('PNG', () => {
  it('opaque RGB, grayscale and palette', async () => {
    near(await pixel(png(2, 8, scanlines(W * 3, (_, i) => [200, 100, 50][i % 3]!))), [200, 100, 50]);
    near(await pixel(png(0, 8, scanlines(W, () => 77))), [77, 77, 77]);
    near(await pixel(png(0, 1, scanlines(1, () => 0b00001000))), [255, 255, 255]);
    near(await pixel(png(3, 4, scanlines(4, () => 0x11), [chunk('PLTE', new Uint8Array([0, 0, 0, 10, 200, 30]))])), [10, 200, 30]);
    near(await pixel(png(2, 16, scanlines(W * 6, (_, i) => [200, 0, 100, 0, 50, 0][i % 6]!))), [200, 100, 50]);
  });
  it('transparency from alpha, palette and color key', async () => {
    near(await pixel(png(6, 8, scanlines(W * 4, (_, i) => [255, 0, 0, 128][i % 4]!))), [255, 127, 127]);
    near(await pixel(png(4, 8, scanlines(W * 2, (_, i) => [0, 64][i % 2]!))), [191, 191, 191]);
    near(await pixel(png(6, 16, scanlines(W * 8, (_, i) => [0, 0, 255, 255, 0, 0, 0, 0][i % 8]!))), [255, 255, 255]);
    near(await pixel(png(3, 8, scanlines(W, () => 1), [chunk('PLTE', new Uint8Array([0, 0, 0, 0, 0, 255])), chunk('tRNS', new Uint8Array([255, 0]))])), [255, 255, 255]);
    near(await pixel(png(2, 8, scanlines(W * 3, () => 9), [chunk('tRNS', new Uint8Array([0, 9, 0, 9, 0, 9]))])), [255, 255, 255]);
    near(await pixel(png(0, 2, scanlines(2, () => 0b01010101), [chunk('tRNS', new Uint8Array([0, 3]))])), [85, 85, 85]);
  });
  it('undoes every row filter, as another encoder writes them', async () => {
    for (const filterType of [0, 1, 2, 3, 4]) {
      const p = new PNG({ width: W, height: H });
      for (let i = 0; i < W * H; i++) p.data.set([(i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 254], i * 4);
      const i = 4 * W + 4;
      near(await pixel(new Uint8Array(PNG.sync.write(p, { filterType } as never))), [(i * 37) % 256, (i * 91) % 256, (i * 13) % 256], 5);
    }
  });
  it('interlaced images', async () => {
    const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    const raw: number[] = [];
    for (const [x0, y0, dx, dy] of passes) for (let y = y0!; y < H; y += dy!) { raw.push(0); for (let x = x0!; x < W; x += dx!) raw.push(x * 20, y * 20, 7); }
    const img = png(2, 8, new Uint8Array(raw), [], 1);
    for (const [x, y] of [[4, 4], [3, 5], [0, 7]] as const) near(await pixel(img, x, y), [x * 20, y * 20, 7]);
  });
  it('rejects damaged or oversized files', () => {
    const good = png(2, 8, scanlines(W * 3, () => 0));
    expect(() => encodeImage(good.slice(0, 50), 'x')).toThrow(/cut short|incomplete/);
    expect(() => encodeImage(png(3, 8, scanlines(W, () => 0)), 'x')).toThrow(/incomplete/);
    expect(() => encodeImage(png(5, 8, scanlines(W, () => 0)), 'x')).toThrow(/header is invalid/);
    const junk = png(6, 8, scanlines(W * 4, () => 0)); junk[45] = 99; junk[46] = 99;
    expect(() => encodeImage(junk, 'x')).toThrow(/damaged/);
    const bomb = good.slice(); new DataView(bomb.buffer).setUint32(16, 100_000); new DataView(bomb.buffer).setUint32(20, 100_000);
    expect(() => imageSize(bomb, 'x')).toThrow(/million pixels/);
    const zero = good.slice(); new DataView(zero.buffer).setUint32(16, 0);
    expect(() => imageSize(zero, 'x')).toThrow(/no width/);
    expect(() => imageSize(new TextEncoder().encode('GIF89a..............................'), 'x')).toThrow(/not a PNG or JPEG/);
  });
});

describe('JPEG', () => {
  const canvas = createCanvas(W * 4, H * 4);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgb(20,140,220)'; ctx.fillRect(0, 0, W * 4, H * 4);
  const jpeg = new Uint8Array(canvas.toBuffer('image/jpeg', 95));
  it('is embedded as it is', async () => {
    expect(imageSize(jpeg, 'x')).toEqual({ width: 32, height: 32 });
    expect(encodeImage(jpeg, 'x').data).toBe(jpeg);
    near(await pixel(jpeg), [20, 140, 220], 6);
  });
  it('handles CMYK and rejects what it cannot read', () => {
    const sof = (components: number, bits = 8): number[] => [0xff, 0xc0, 0, 20, bits, 0, 5, 0, 6, components, ...new Array<number>(12).fill(0)];
    const adobe = [0xff, 0xee, 0, 8, 0x41, 0x64, 0x6f, 0x62, 0x65, 0];
    expect(encodeImage(new Uint8Array([0xff, 0xd8, ...adobe, ...sof(4)]), 'x').dict).toContain('/DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode');
    expect(encodeImage(new Uint8Array([0xff, 0xd8, 0xff, ...sof(1)]), 'x').dict).toContain('/DeviceGray');
    expect(() => encodeImage(new Uint8Array([0xff, 0xd8, ...sof(3, 12)]), 'x')).toThrow(/unsupported color format/);
    expect(() => imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'x')).toThrow(/no size information/);
  });
});
