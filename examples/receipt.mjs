// An 80 mm receipt. The page is exactly as long as its content.
import { createPdf } from 'paperloom';
import { toFile } from 'paperloom/node';
import { barcode } from 'paperloom/plugins/barcode';

const items = [['Tea', 2, 40], ['Coffee, large, with oat milk', 1, 180], ['Croissant', 3, 95]];
const money = (n) => n.toFixed(2);
const line = { type: 'divider', line: { width: 0.7, style: 'dashed' } };

const pdf = await createPdf({
  schemaVersion: 1,
  page: { size: 'Receipt80', margin: '4mm' },
  defaultStyle: { font: 'Courier', fontSize: 9 },
  content: [
    { type: 'text', text: 'CORNER SHOP', style: { align: 'center', bold: true, fontSize: 14 } },
    { type: 'text', text: 'Thamel, Kathmandu\n31 Jan 2026 14:05', style: { align: 'center' } },
    line,
    ...items.map(([name, qty, price]) => ({ type: 'columns', gap: 6, widths: ['1fr', 'auto'], columns: [`${qty} x ${name}`, money(qty * price)] })),
    line,
    { type: 'columns', widths: ['1fr', 'auto'], columns: [{ type: 'text', text: 'TOTAL', style: { bold: true } }, { type: 'text', text: money(items.reduce((s, [, q, p]) => s + q * p, 0)), style: { bold: true } }] },
    { type: 'plugin', plugin: 'barcode', props: { value: 'R-2026-000991', width: '68mm' }, margin: { top: 10 } },
  ],
}, { plugins: [barcode()] });

await toFile(pdf, 'examples/out/receipt.pdf');
export default pdf;
