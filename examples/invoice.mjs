// A one-page invoice with totals and a payment QR code.
import { createPdf } from 'paperloom';
import { toFile } from 'paperloom/node';
import { qr } from 'paperloom/plugins/qr';

const items = [
  { item: 'Website design', qty: 1, rate: 85000 },
  { item: 'Hosting, 12 months', qty: 12, rate: 1500 },
  { item: 'Support and maintenance, including security updates and monthly reports', qty: 6, rate: 7500 },
];
const money = { type: 'currency', symbol: 'Rs. ', grouping: 'indian' };
const right = { align: 'right' };

const pdf = await createPdf({
  schemaVersion: 1,
  metadata: { title: 'Invoice 1042', author: 'Narayan Shrestha' },
  page: { size: 'A4', margin: '20mm' },
  footer: { type: 'text', text: 'Thank you for your business. Page {page} of {pages}', style: { align: 'center', color: '#666666', fontSize: 8 } },
  content: [
    { type: 'columns', margin: { bottom: 16 }, columns: [
      [{ type: 'heading', level: 1, text: 'Invoice' }, 'Example Studio\nKathmandu, Nepal'],
      { type: 'text', style: right, text: [{ text: 'No. 1042\n', bold: true }, 'Issued 31 Jan 2026\nDue 14 Feb 2026'] },
    ] },
    { type: 'table', columns: [
      { key: 'item', header: 'Description', width: '1fr' },
      { key: 'qty', header: 'Qty', width: 'auto', style: right },
      { key: 'rate', header: 'Rate', width: '30mm', format: money, style: right },
      { key: 'total', header: 'Amount', width: '35mm', format: money, style: right },
    ],
      data: items.map((i) => ({ ...i, total: i.qty * i.rate })),
      totals: [{ label: 'Total due', columns: { total: 'sum' } }],
      style: { border: { left: null, right: null }, padding: { top: 5, bottom: 5 } } },
    { type: 'columns', margin: { top: 16 }, keepTogether: true, widths: ['32mm', '1fr'], columns: [
      { type: 'plugin', plugin: 'qr', props: { value: 'https://example.com/pay/1042', size: '30mm' } },
      { type: 'text', text: ['Scan to pay, or visit\n', { text: 'example.com/pay/1042', link: 'https://example.com/pay/1042' }] },
    ] },
  ],
}, { plugins: [qr()] });

await toFile(pdf, 'examples/out/invoice.pdf');
export default pdf;
