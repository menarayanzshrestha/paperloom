// Measures large tables on the built package. Each case runs in its own process, so memory numbers do not mix.
// Usage: node test/perf/run.mjs            (needs `npm run build` first)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';

const CASES = {
  '10,000 rows, fixed widths': { rows: 10_000, widths: true },
  '10,000 rows, automatic widths': { rows: 10_000 },
  '10,000 rows, embedded font': { rows: 10_000, font: 'NotoSans-Regular' },
  '10,000 rows, Devanagari': { rows: 10_000, font: 'NotoSansDevanagari-Regular', deva: true },
  '50,000 rows, automatic widths': { rows: 50_000 },
};
// Generous limits, so that slow CI machines pass but a change from linear to quadratic time does not.
const LIMIT_MS_PER_1000_ROWS = 1500;
const LIMIT_MB = 1200;

if (process.argv[2]) {
  const c = CASES[process.argv[2]];
  const { createPdf } = await import('../../dist/esm/index.js');
  const names = c.deva ? ['काठमाडौं', 'पोखरा', 'विराटनगर', 'श्रेष्ठ', 'क्षेत्री', 'राष्ट्रिय'] : ['Kathmandu', 'Pokhara', 'Biratnagar', 'Lalitpur', 'Bhaktapur', 'Dharan'];
  const data = Array.from({ length: c.rows }, (_, i) => ({ id: i + 1, name: `${names[i % 6]} ${names[(i * 7) % 6]}`, city: names[(i * 5) % 6], qty: (i * 37) % 500, price: ((i * 7919) % 100000) / 100, total: (((i * 37) % 500) * ((i * 7919) % 100000)) / 100 }));
  const w = (v) => (c.widths ? { width: v } : {});
  const money = { type: 'number', decimals: 2, grouping: 'indian' };
  const right = { style: { align: 'right' } };
  global.gc?.();
  const before = process.memoryUsage().rss;
  const start = performance.now();
  const pdf = await createPdf({
    schemaVersion: 1, ...(c.font ? { defaultStyle: { font: 'F' } } : {}), footer: 'Page {page} of {pages}',
    content: { type: 'table', columns: [{ key: 'id', header: 'No', ...w(45), ...right }, { key: 'name', header: 'Name', ...w('1fr') }, { key: 'city', header: 'City', ...w(80) }, { key: 'qty', header: 'Qty', ...w(40), ...right }, { key: 'price', header: 'Price', ...w(65), format: money, ...right }, { key: 'total', header: 'Total', ...w(80), format: money, ...right }], data, totals: [{ label: 'Total', columns: { total: 'sum' } }] },
  }, c.font ? { fonts: { F: { regular: new Uint8Array(readFileSync(new URL(`../fonts/${c.font}.ttf`, import.meta.url))) } } } : {});
  const ms = performance.now() - start;
  console.log(JSON.stringify({ ms: Math.round(ms), pages: pdf.pageCount, mb: Math.round(pdf.toUint8Array().length / 1e5) / 10, peak: Math.round(process.resourceUsage().maxRSS / 1024), base: Math.round(before / 1048576) }));
} else {
  console.log(`Node ${process.version}, ${cpus()[0].model}`);
  let failed = false;
  for (const [name, c] of Object.entries(CASES)) {
    const r = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), name], { encoding: 'utf8' });
    if (r.status !== 0) { console.error(name, r.stderr); failed = true; continue; }
    const m = JSON.parse(r.stdout);
    const ok = m.ms <= (LIMIT_MS_PER_1000_ROWS * c.rows) / 1000 && m.peak - m.base <= LIMIT_MB;
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(32)} ${String(m.ms).padStart(6)} ms  ${String(m.pages).padStart(5)} pages  ${String(m.mb).padStart(5)} MB file  ${String(m.peak).padStart(5)} MB peak memory (process start: ${m.base} MB)`);
  }
  process.exitCode = failed ? 1 : 0;
}
