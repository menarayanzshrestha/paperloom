import type { CreateOptions, DrawOp, PdfBackend, PdfDocument, PdfResult } from '../../src/index.js';
import { createPdf } from '../../src/index.js';
import { StandardFace } from '../../src/text/fonts.js';

export interface Drawn { width: number; height: number; ops: readonly DrawOp[] }

/** Runs layout with a recording backend, which also proves that the backend can be replaced. */
export async function layout(doc: PdfDocument, options: CreateOptions = {}): Promise<{ pages: Drawn[]; pdf: PdfResult }> {
  const pages: Drawn[] = [];
  const backend: PdfBackend = { begin: () => undefined, addPage: (p) => void pages.push(p), end: () => new Uint8Array(0) };
  const pdf = await createPdf(doc, { ...options, backend });
  return { pages, pdf };
}

export interface Box { kind: 'text' | 'path' | 'image' | 'link'; text: string; x: number; y: number; right: number; bottom: number; size: number }

const faces = new Map<string, StandardFace>();
/** Width of the last glyph in em. Only known here for the standard fonts. */
function lastAdvance(font: string, id: number): number {
  if (!font.startsWith('std:')) return 0;
  let face = faces.get(font);
  if (!face) faces.set(font, (face = new StandardFace(font.slice(4))));
  return face.widthOf(id);
}

/** Bounding boxes in page coordinates. Text runs from the first pen position to the end of the last glyph, on the baseline. */
export function boxes(ops: readonly DrawOp[], m: readonly number[] = [1, 0, 0, 1, 0, 0]): Box[] {
  const out: Box[] = [];
  const add = (kind: Box['kind'], text: string, points: [number, number][], size = 0): void => {
    const p = points.map(([x, y]) => [x * m[0]! + y * m[2]! + m[4]!, x * m[1]! + y * m[3]! + m[5]!] as const);
    out.push({ kind, text, size, x: Math.min(...p.map((q) => q[0])), right: Math.max(...p.map((q) => q[0])), y: Math.min(...p.map((q) => q[1])), bottom: Math.max(...p.map((q) => q[1])) });
  };
  for (const op of ops) {
    if (op.op === 'glyphs') add('text', op.run.text, [[op.x, op.y], ...op.run.glyphs.flatMap((g, i): [number, number][] => { const x = op.x + g.x, y = op.y + g.y; return i === op.run.glyphs.length - 1 ? [[x, y], [x + lastAdvance(op.run.font, g.id) * op.run.size, y]] : [[x, y]]; })], op.run.size);
    else if (op.op === 'path') add('path', '', op.d.flatMap(([, ...n]) => { const r: [number, number][] = []; for (let i = 0; i < n.length; i += 2) r.push([n[i]!, n[i + 1]!]); return r; }));
    else if (op.op === 'image' || op.op === 'link') add(op.op, '', [[op.x, op.y], [op.x + op.width, op.y + op.height]]);
    else if (op.op === 'group') {
      const g = op.matrix ?? [1, 0, 0, 1, 0, 0];
      out.push(...boxes(op.children, [
        g[0] * m[0]! + g[1] * m[2]!, g[0] * m[1]! + g[1] * m[3]!, g[2] * m[0]! + g[3] * m[2]!, g[2] * m[1]! + g[3] * m[3]!,
        g[4] * m[0]! + g[5] * m[2]! + m[4]!, g[4] * m[1]! + g[5] * m[3]! + m[5]!,
      ]));
    }
  }
  return out;
}
/** All text on a page, in drawing order. */
export const textOf = (ops: readonly DrawOp[]): string => boxes(ops).filter((b) => b.kind === 'text').map((b) => b.text).join(' ');
