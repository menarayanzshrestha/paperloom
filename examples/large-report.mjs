// 10,000 rows with a cover page, repeated table head, rich text and different headers per page.
import { createPdf } from 'paperloom';
import { toFile } from 'paperloom/node';

const cities = ['Kathmandu', 'Pokhara', 'Lalitpur', 'Biratnagar', 'Bharatpur'];
const data = Array.from({ length: 10_000 }, (_, i) => ({ id: i + 1, date: new Date(Date.UTC(2025, 0, 1 + (i % 365))).toISOString(), city: cities[i % 5], units: (i * 37) % 250, revenue: ((i * 7919) % 500000) / 100 }));

const pdf = await createPdf({
  schemaVersion: 1,
  metadata: { title: 'Sales report 2025', author: 'Narayan Shrestha' },
  watermark: { text: 'INTERNAL', opacity: 0.06 },
  header: { first: null, default: { type: 'columns', columns: ['Sales report 2025', { type: 'text', text: 'Page {page} of {pages}', style: { align: 'right' } }] } },
  content: [
    { type: 'spacer', height: '80mm' },
    { type: 'heading', level: 1, text: 'Sales report 2025', style: { align: 'center', fontSize: 30 } },
    { type: 'text', text: 'All transactions, by date and city', style: { align: 'center', color: '#666666' } },
    { type: 'heading', level: 2, text: 'Summary', breakBefore: 'page' },
    { type: 'text', text: ['This report covers ', { text: '10,000 transactions', bold: true }, ' in five cities.'] },
    { type: 'list', items: ['Every transaction appears once', 'Totals are on the last page', { type: 'list', items: ['Revenue is in US dollars'] }] },
    { type: 'heading', level: 2, text: 'Transactions' },
    { type: 'table', zebra: { even: '#f5f8fc' }, columns: [
      { key: 'id', header: 'No.', style: { align: 'right' } },
      { key: 'date', header: 'Date', format: { type: 'date', pattern: 'd MMM yyyy' } },
      { key: 'city', header: 'City', width: '1fr' },
      { key: 'units', header: 'Units', style: { align: 'right' } },
      { key: 'revenue', header: 'Revenue', format: { type: 'currency', symbol: '$' }, style: { align: 'right' } },
    ], data, totals: [{ label: 'Total', columns: { units: 'sum', revenue: 'sum' } }, { label: 'Average', columns: { revenue: 'average' } }] },
  ],
});
await toFile(pdf, 'examples/out/large-report.pdf');
export default pdf;
