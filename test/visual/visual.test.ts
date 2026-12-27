import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { createPdf } from '../../src/index.js';
import { documents } from '../fixtures/docs.js';
import { options } from '../helpers/options.js';
import { renderPage } from '../helpers/pdf.js';

// Compares rendered pages with approved images. After an intended change: UPDATE_VISUAL=1 npx vitest run test/visual
const update = process.env['UPDATE_VISUAL'] === '1';
const dir = (name: string): string => fileURLToPath(new URL(`./${name}/`, import.meta.url));
/** Share of pixels that may differ, to allow for antialiasing on other processors. */
const TOLERANCE = 0.002;

describe('rendered pages match the approved images', () => {
  it.each(Object.entries(documents))('%s', async (name, doc) => {
    const pdf = await createPdf(doc, options);
    const count = Math.min(pdf.pageCount, 4);
    for (let n = 1; n <= count; n++) {
      const actual = await renderPage(pdf.toUint8Array(), n);
      const file = `${dir('baseline')}${name}-${n}.png`;
      if (update) { mkdirSync(dir('baseline'), { recursive: true }); writeFileSync(file, actual.png); continue; }
      expect(existsSync(file), `${file} is missing`).toBe(true);
      const expected = PNG.sync.read(readFileSync(file));
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
      const diff = new PNG({ width: actual.width, height: actual.height });
      const changed = pixelmatch(expected.data, actual.data, diff.data, actual.width, actual.height, { threshold: 0.15 });
      if (changed > actual.width * actual.height * TOLERANCE) {
        mkdirSync(dir('__diff__'), { recursive: true });
        writeFileSync(`${dir('__diff__')}${name}-${n}.png`, PNG.sync.write(diff));
      }
      expect(changed, `${name} page ${n}: ${changed} pixels differ, see test/visual/__diff__`).toBeLessThanOrEqual(actual.width * actual.height * TOLERANCE);
    }
  });
});
