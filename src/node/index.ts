import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { PdfResult } from '../core/types.js';

/** Writes the PDF to a file, replacing it if it exists. */
export async function toFile(pdf: PdfResult, path: string): Promise<void> {
  await writeFile(path, pdf.toUint8Array());
}

/** The finished PDF as a stream of 64 KB chunks. */
export function toStream(pdf: PdfResult): Readable {
  const bytes = pdf.toUint8Array();
  function* chunks(): Generator<Uint8Array> {
    for (let i = 0; i < bytes.length; i += 65536) yield bytes.subarray(i, i + 65536);
  }
  return Readable.from(chunks(), { objectMode: false });
}
