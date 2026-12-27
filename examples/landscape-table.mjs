// A landscape table with a two-row head, rowspans, and more columns than fit: they continue on the next page.
import { createPdf } from 'paperloom';
import { toFile } from 'paperloom/node';

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const regions = { East: ['Biratnagar', 'Dharan', 'Itahari'], Central: ['Kathmandu', 'Lalitpur', 'Bhaktapur'], West: ['Pokhara', 'Butwal', 'Nepalgunj'] };
const right = { align: 'right' };
let seed = 7;
const next = () => String((seed = (seed * 16807) % 2147483647) % 9000 + 1000);

const pdf = await createPdf({
  schemaVersion: 1,
  metadata: { title: 'Monthly sales by branch', author: 'Narayan Shrestha' },
  page: { size: 'A4', orientation: 'landscape', margin: '15mm' },
  footer: 'Page {page} of {pages}',
  content: [
    { type: 'heading', level: 1, text: 'Monthly sales by branch' },
    { type: 'table', overflow: 'continue', repeatColumns: 2,
      columns: [{ key: 'region', width: '25mm' }, { key: 'branch', width: '30mm' }, ...months.map((key) => ({ key, width: '26mm', style: right }))],
      head: [
        { cells: [{ content: 'Region', rowSpan: 2 }, { content: 'Branch', rowSpan: 2 }, ...[1, 2, 3, 4].map((q) => ({ content: `Quarter ${q}`, colSpan: 3, style: { align: 'center' } }))] },
        { cells: months },
      ],
      rows: Object.entries(regions).flatMap(([region, branches]) => branches.map((branch, i) => ({
        cells: [...(i === 0 ? [{ content: region, rowSpan: branches.length, style: { verticalAlign: 'middle', bold: true } }] : []), branch, ...months.map(next)],
      }))) },
  ],
});
await toFile(pdf, 'examples/out/landscape-table.pdf');
export default pdf;
