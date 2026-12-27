import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createPdf } from '../../src/index.js';
import { documents } from '../fixtures/docs.js';
import { options } from '../helpers/options.js';

// This build of qpdf is an ES module that still expects the CommonJS variables in Node.
Object.assign(globalThis, { __dirname: import.meta.dirname, require: createRequire(import.meta.url) });
const { default: QPDF } = await import('qpdf-wasm-esm-embedded');

// qpdf is a separate, strict PDF implementation. --check verifies the file structure and every stream.
async function check(bytes: Uint8Array): Promise<string> {
  const out: string[] = [];
  const qpdf = await QPDF({ print: (s: string) => void out.push(s), printErr: (s: string) => void out.push(s), noInitialRun: true } as never) as unknown as { FS: { writeFile(p: string, b: Uint8Array): void }; callMain(a: string[]): number };
  qpdf.FS.writeFile('/in.pdf', bytes);
  let code: unknown;
  try { code = qpdf.callMain(['--check', '/in.pdf']); } catch (e) { code = (e as { status?: number }).status ?? String(e); }
  return `${String(code ?? 0)} ${out.join('\n')}`;
}
describe('qpdf --check', () => {
  it.each(Object.entries(documents))('%s has no errors or warnings', async (_, doc) => {
    const report = await check((await createPdf(doc, options)).toUint8Array());
    expect(report).toMatch(/^0 /);
    expect(report).toContain('No syntax or stream encoding errors found');
    expect(report).not.toMatch(/warning/i);
  });
  it('does notice damage', async () => {
    const bytes = (await createPdf(documents.receipt, options)).toUint8Array().slice();
    bytes.fill(120, 300, 500);
    expect(await check(bytes)).not.toContain('No syntax or stream encoding errors found');
  });
});
