import { readFileSync } from 'node:fs';
import type { FontFamily } from '../../src/index.js';
const load = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`../fonts/${name}`, import.meta.url)));
export const latinBytes = load('NotoSans-Regular.ttf');
export const fonts: Record<string, FontFamily> = {
  Latin: { regular: latinBytes, bold: load('NotoSans-Bold.ttf') },
  Devanagari: { regular: load('NotoSansDevanagari-Regular.ttf') },
  Arabic: { regular: load('NotoNaskhArabic-Regular.ttf') },
  Hebrew: { regular: load('NotoSansHebrew-Regular.otf') },
};
