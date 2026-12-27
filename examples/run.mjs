// Runs every example and writes the PDFs to examples/out. Run `npm run build` first.
import { mkdirSync } from 'node:fs';
mkdirSync('examples/out', { recursive: true });
for (const name of ['invoice', 'large-report', 'receipt', 'landscape-table']) {
  const start = performance.now();
  const { default: pdf } = await import(`./${name}.mjs`);
  console.log(`${name}: ${pdf.pageCount} page(s), ${Math.round(pdf.toUint8Array().length / 1024)} KB, ${Math.round(performance.now() - start)} ms${pdf.warnings.length ? `, warnings: ${JSON.stringify(pdf.warnings)}` : ''}`);
}
