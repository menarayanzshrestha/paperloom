// Renders pages of a PDF to PNG files: node scripts/show.ts file.pdf outPrefix [page...]
import { readFileSync, writeFileSync } from 'node:fs';
import { read, renderPage } from '../test/helpers/pdf.ts';
const [file, prefix, ...pages] = process.argv.slice(2);
const bytes = new Uint8Array(readFileSync(file!));
if (!pages.length) (await read(bytes)).forEach((p, i) => console.log(`--- ${i + 1} ${p.width}x${p.height}\n${p.text.slice(0, 700)}`));
for (const p of pages) writeFileSync(`${prefix}${p}.png`, (await renderPage(bytes, Number(p), 1.3)).png);
