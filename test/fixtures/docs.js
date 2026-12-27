// Documents shared by the Node, visual and browser tests. Plain JavaScript, so browsers can load it as it is.
const lorem = 'The quick brown fox jumps over the lazy dog and keeps running through the long grass until evening. ';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAALElEQVR4AQXBMQ0AIAADsJIgYcL4eRGIsHmAdjjvRUVF91yuqKiouVxRUVEffh8Nxwxote0AAAAASUVORK5CYII=';
const FONTS = ['Latin', 'Devanagari', 'Arabic', 'Hebrew'];

export const documents = {
  invoice: {
    schemaVersion: 1,
    metadata: { title: 'Invoice 1042', author: 'Narayan Shrestha' },
    defaultStyle: { font: FONTS },
    footer: { type: 'text', text: 'Page {page} of {pages}', style: { align: 'center' } },
    content: [
      { type: 'columns', columns: [{ type: 'heading', level: 1, text: 'Invoice 1042' }, { type: 'text', text: '31 Jan 2026', style: { align: 'end' } }] },
      { type: 'table', zebra: { even: '#f3f7fd' }, columns: [
        { key: 'item', header: 'Item' }, { key: 'qty', header: 'Qty', width: 'auto', style: { align: 'right' } },
        { key: 'amount', header: 'Amount', width: '35mm', style: { align: 'right' }, format: { type: 'currency', symbol: 'Rs. ', grouping: 'indian' } }],
        data: [{ item: 'Design work', qty: 3, amount: 150000 }, { item: 'Hosting', qty: 12, amount: 12000.5 }, { item: 'Support '.repeat(12), qty: 1, amount: 999 }],
        totals: [{ label: 'Total', columns: { amount: 'sum' } }] },
      { type: 'plugin', plugin: 'qr', props: { value: 'https://example.com/pay/1042', size: '30mm' } },
    ],
  },
  scripts: {
    schemaVersion: 1,
    defaultStyle: { font: FONTS, fontSize: 13 },
    content: [
      { type: 'heading', level: 2, text: 'वार्षिक प्रतिवेदन' },
      'नेपालको राष्ट्रिय विद्यार्थी क्षेत्रमा श्रेष्ठ कार्यक्रम सञ्चालन गर्नुहुन्छ। '.repeat(4),
      'السلام عليكم، هذه فاتورة للعميل محمّد وشكرا على زيارتكم لنا اليوم '.repeat(3),
      'שלום עולם, זוהי חשבונית מספר 123 (עותק) ללקוח.',
      { type: 'text', text: ['Mixed: ', { text: 'bold ', bold: true }, 'नमस्ते ', 'שלום ', { text: 'link', link: 'https://example.com' }] },
      { type: 'list', style: { direction: 'rtl' }, items: ['واحد', 'اثنان', 'ثلاثة'], ordered: true },
      { type: 'text', style: { align: 'justify' }, text: lorem.repeat(4) },
    ],
  },
  spans: {
    schemaVersion: 1,
    page: { size: 'A5' },
    content: [
      { type: 'table', columns: [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }],
        head: [{ cells: [{ content: 'Group', colSpan: 2 }, { content: 'Values', colSpan: 2 }] }, { cells: ['A', 'B', 'C', 'D'] }],
        rows: Array.from({ length: 24 }, (_, i) => ({ cells: i % 4 === 0 ? [{ content: `Block ${i / 4}. ${lorem.repeat(2)}`, rowSpan: 4, style: { background: '#eef6ee' } }, 'b', 'c', 'd'] : i % 4 === 2 ? [{ content: 'wide cell', colSpan: 2, style: { align: 'center' } }, 'd'] : ['b', { content: ['nested', { type: 'list', items: ['one', 'two'] }] }, 'd'] })) },
    ],
  },
  lists: {
    schemaVersion: 1,
    page: { size: 'A6', margin: '10mm' },
    header: { odd: 'Odd page', even: { type: 'text', text: 'Even page', style: { align: 'right' } } },
    content: [
      { type: 'list', ordered: true, start: 8, items: ['Short', { content: lorem.repeat(6) }, { type: 'list', items: ['Bullet', { type: 'list', items: ['Deeper', lorem.repeat(3)] }] }, 'After'] },
      { type: 'list', marker: ['upper-roman', 'lower-alpha', { format: '({n})' }], items: ['One', { type: 'list', items: ['Two', { type: 'list', items: ['Three', 'Three'] }] }, 'One'] },
      { type: 'list', marker: { text: '»' }, items: ['Custom marker'], style: { font: 'Latin' } },
    ],
  },
  mixed: {
    schemaVersion: 1,
    watermark: { text: 'DRAFT' },
    footer: 'Page {page}/{pages}',
    sections: [
      { page: { size: 'A4' }, content: [{ type: 'heading', level: 1, text: 'Portrait', id: 'top' }, { type: 'image', src: PNG, width: '30mm', align: 'center' }, { type: 'divider' }, lorem.repeat(3)] },
      { page: { size: 'A4', orientation: 'landscape' }, content: { type: 'table', overflow: 'continue', repeatColumns: 1,
        columns: Array.from({ length: 14 }, (_, i) => ({ key: `c${i}`, header: `Column ${i}`, width: '30mm' })),
        data: Array.from({ length: 30 }, (_, r) => Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`c${i}`, `r${r}c${i}`]))) } },
      { page: { size: 'Letter' }, content: [{ type: 'text', text: [{ text: 'Back to top', link: '#top' }] }, { type: 'pageBreak' }, 'Last'] },
    ],
  },
  contents: {
    schemaVersion: 1,
    page: { size: 'A5' },
    metadata: { title: 'Yearly report' },
    bookmarks: { showPanel: true },
    defaultStyle: { font: FONTS },
    header: ({ page, totalPages }) => (page === 1 ? null : `Yearly report, ${page} of ${totalPages}`),
    content: [
      { type: 'heading', level: 1, text: 'Contents', toc: false },
      { type: 'toc', levelStyles: [{ bold: true }, {}, { color: '#555555' }] },
      ...Array.from({ length: 7 }, (_, c) => [
        { type: 'heading', level: 1, text: c === 3 ? 'वार्षिक प्रतिवेदन' : `Chapter ${c + 1}`, breakBefore: 'page' },
        ...[1, 2, 3].flatMap((s) => [
          { type: 'heading', level: 2, text: s === 2 ? `A section with a title that is long enough to need a second line in the table of contents, number ${c + 1}.${s}` : `Section ${c + 1}.${s}` },
          lorem.repeat(4 + c),
          { type: 'heading', level: 3, text: `Details ${c + 1}.${s}` },
          lorem.repeat(5),
        ]),
      ]).flat(),
    ],
  },
  receipt: {
    schemaVersion: 1,
    page: { size: 'Receipt80' },
    defaultStyle: { font: 'Courier', fontSize: 9 },
    content: [
      { type: 'text', text: 'CORNER SHOP', style: { align: 'center', bold: true, fontSize: 13 } },
      { type: 'divider', line: { width: 0.7, style: 'dashed' } },
      ...['Tea', 'Coffee', 'Bread'].map((n, i) => ({ type: 'columns', widths: ['1fr', 'auto'], columns: [n, `${(i + 1) * 40}.00`] })),
      { type: 'divider', line: { width: 0.7, style: 'dotted' } },
      { type: 'plugin', plugin: 'barcode', props: { value: 'SHOP-000123', width: '60mm' } },
      { type: 'plugin', plugin: 'svg', props: { width: '15mm', svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="none" stroke="#0a7" stroke-width="2"/><path d="M7 12l3.5 3.5L17 9" fill="none" stroke="#0a7" stroke-width="2"/></svg>' } },
    ],
  },
};
