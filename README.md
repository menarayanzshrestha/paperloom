# paperloom

Generate real PDFs from structured data, in Node.js and in the browser, with the same layout in both.

- Selectable, searchable text. No screenshots, no headless browser.
- Tables that split across pages properly: repeated heads, rowspans, totals, 10,000+ rows.
- Documents are plain JSON, so you can store them, send them and validate them.
- Correct shaping for Devanagari, Arabic, Hebrew and other scripts.
- No framework needed. Works with Vite, webpack and Next.js.

```sh
npm install paperloom
```

Requires Node.js 22.12 or later, or a current version of Chrome, Edge, Firefox or Safari.

## Quick start

**Node.js**

```js
import { createPdf } from 'paperloom';
import { toFile } from 'paperloom/node';

const pdf = await createPdf({
  schemaVersion: 1,
  page: { size: 'A4', margin: '20mm' },
  footer: { type: 'text', text: 'Page {page} of {pages}', style: { align: 'center' } },
  content: [
    { type: 'heading', level: 1, text: 'Invoice 1042' },
    {
      type: 'table',
      columns: [
        { key: 'item', header: 'Item', width: '1fr' },
        { key: 'amount', header: 'Amount', format: { type: 'currency', symbol: '$' }, style: { align: 'right' } },
      ],
      data: [{ item: 'Design', amount: 1500 }, { item: 'Hosting', amount: 120 }],
      totals: [{ label: 'Total', columns: { amount: 'sum' } }],
    },
  ],
});
await toFile(pdf, 'invoice.pdf');
```

**Browser**

```js
import { createPdf } from 'paperloom';
import { download, print } from 'paperloom/browser';

const pdf = await createPdf({ schemaVersion: 1, content: 'Hello' });
download(pdf, 'hello.pdf'); // or: await print(pdf)
```

**Next.js route handler**

```js
export async function GET() {
  const pdf = await createPdf({ schemaVersion: 1, content: 'Hello' });
  return new Response(pdf.toBlob());
}
```

CommonJS works too: `const { createPdf } = require('paperloom')`.

The package includes four complete examples: an invoice, a 10,000 row report, a receipt and a wide landscape table. This
command writes their PDFs to `examples/out` in the current folder, and the source is in `node_modules/paperloom/examples`:

```sh
node node_modules/paperloom/examples/run.mjs
```

## API

### `createPdf(document, options?)`

Returns a promise of a result:

| Member | Meaning |
|---|---|
| `toUint8Array()`, `toBlob()` | The PDF |
| `pageCount`, `pages` | Number, size and orientation of the pages |
| `warnings` | Things worth checking, such as missing glyphs or a table that had to be narrowed: `{ code, path, message }` |

### `validate(input)`

Checks a document without rendering it. Returns `{ ok: true, document }` or `{ ok: false, errors }` with every problem.

### Other entry points

| Import | Functions |
|---|---|
| `paperloom/node` | `toFile(pdf, path)`, `toStream(pdf)` |
| `paperloom/browser` | `download(pdf, filename)`, `print(pdf)` |
| `paperloom/plugins/qr` | `qr()` |
| `paperloom/plugins/barcode` | `barcode()` |
| `paperloom/plugins/svg` | `svg()` |

Included plugins must be passed in `options.plugins`. Bare numbers in their sizes are always points; strings such as `'30mm'` work too:

| Plugin | Props |
|---|---|
| `qr` | `value`, `size` (72), `level` (`L`, `M`, `Q`, `H`), `color`, `quietZone` (4 modules) |
| `barcode` | `value`, `format` (`code128`, `ean13`, `code39`), `width` (150), `height` (40), `showText`, `color` |
| `svg` | `svg` (the source text), `width`, `height` |

```js
import { qr } from 'paperloom/plugins/qr';

await createPdf(
  { schemaVersion: 1, content: { type: 'plugin', plugin: 'qr', props: { value: 'https://example.com' } } },
  { plugins: [qr()] },
);
```

### Document

| Field | Meaning |
|---|---|
| `schemaVersion` | Always `1` |
| `content` or `sections` | The content, or a list of sections that each have their own `page`, `header`, `footer`, `watermark` and `content` |
| `unit` | Unit of bare numbers, **including font sizes**: `pt` (default), `mm`, `cm`, `in`, `px` |
| `page` | `size`, `orientation`, `margin` |
| `defaultStyle` | Text style for the whole document |
| `header`, `footer` | See below |
| `watermark` | `{ text, opacity, angle, style }` or `{ image, opacity }` |
| `bookmarks` | `true` builds PDF bookmarks from the headings. Or `{ maxLevel, showPanel }`, where `showPanel` opens the bookmark panel with the document |
| `metadata` | `title`, `author`, `subject`, `keywords`, `creator`, `language`, `createdAt` |

**Lengths** are numbers or strings such as `'12mm'`. **Page sizes** are `A0` to `A10`, `B0` to `B10`, `Letter`, `Legal`,
`Tabloid`, `Receipt58`, `Receipt80`, or `{ width, height }`, where `height` can be `'auto'`.

### Blocks

A string is a paragraph. Everything else is an object with a `type`:

| Type | Main fields |
|---|---|
| `text`, `heading` | `text` (a string, or a list of strings and `{ text, link, ...style }`), `style`, `level` |
| `table` | See below |
| `list` | `items`, `ordered`, `start`, `marker`, `indent`. Nest a list by putting it among the items |
| `image` | `src`, `width`, `height`, `fit`, `align`, `onMissing` |
| `columns` | `columns`, `widths`, `gap` |
| `stack` | `content`, to group blocks |
| `toc` | A table of contents, see below |
| `divider`, `spacer`, `pageBreak` | `line`; `height` |
| `plugin` | `plugin` (its name), `props` |

Most blocks also accept `margin`, `keepTogether`, `keepWithNext`, `id`, and `breakBefore: 'page'` or
`breakAfter: 'page'`. Link to a block with `link: '#id'`.

**Text style:** `font`, `fontSize`, `bold`, `italic`, `color`, `background`, `underline`, `strike`, `lineHeight`,
`letterSpacing`, `align`, `direction`, `language`. Cells add `padding`, `border` and `verticalAlign`.

### Table of contents and bookmarks

```js
await createPdf({
  schemaVersion: 1,
  bookmarks: true,
  content: [
    { type: 'heading', level: 1, text: 'Contents', toc: false },
    { type: 'toc' },
    { type: 'heading', level: 1, text: 'Introduction', breakBefore: 'page' },
    { type: 'heading', level: 2, text: 'A very long title about our goals', bookmark: 'Goals' },
  ],
});
```

Both are built from the headings, in the order they appear on the pages. Entries can be clicked, and page numbers are
always right, however long the table of contents gets.

- **`toc` fields:** `maxLevel` (3), `indent` per level (12 pt), `leader` (`true`, the dots), `style`, and `levelStyles`, a list of text styles starting with level 1.
- **`heading` fields:** `toc: false` leaves it out of the table of contents, `bookmark: false` out of the bookmarks. `bookmark: 'Title'` gives the bookmark another title.
- Headings in headers and footers are ignored. A `toc` can be at the top level, in a section or in a `stack`.

### Tables

- **Rows:** `data` is a list of records matched by column `key`. Use `rows` with explicit cells when you need `colSpan` or `rowSpan`.
- **Column width:** a length, `'25%'`, `'2fr'`, `'auto'` (as wide as the content), or nothing (like `auto`, but columns also grow to fill the page).
- **Styles** are merged in this order: table, column, zebra, row, cell. `headStyle` and `footStyle` apply to those rows.
- **Page breaks:** the head repeats (`repeatHead: false` turns it off). Rows can split across pages unless `allowRowSplit` is `false`. A row taller than a page is always split, with a warning.
- **Too wide:** `overflow` is `'wrap'` (default), `'shrink'` or `'continue'`. The last one moves columns to the next page and repeats the first `repeatColumns` columns.
- **Formats:** `number`, `currency`, `percent`, `date` (needs a `pattern` such as `'dd MMM yyyy'`; in UTC), or `custom`. `grouping: 'indian'` gives 12,34,567.
- **Totals:** `sum`, `count`, `average`, `min`, `max`.

### Headers and footers

Pass content, a function, or a set of variants:

```js
header: {
  first: null, // nothing on the first page
  even: 'Even page',
  default: ({ page, totalPages, width, height, orientation }) => `${page} / ${totalPages}`,
}
```

Variants are tried in the order `first`, `last`, `odd` or `even`, `default`. In text, `{page}` and `{pages}` are replaced.
The space for headers is measured, so they never overlap the content.

### Options

| Option | Meaning |
|---|---|
| `fonts` | `{ Name: { regular, bold, italic, boldItalic } }`: TTF, OTF, WOFF or WOFF2 data, or a URL |
| `images` | `{ name: data }`, used by `src: 'name'` |
| `resources` | Rules for remote files, see below |
| `plugins` | Plugins to use |
| `formatters`, `renderers` | Functions named by columns with `format: { type: 'custom', name }` and `renderer: 'name'` |
| `onMissingGlyph` | `'warn'` (default) or `'error'` |
| `signal` | An `AbortSignal` |
| `backend` | Replaces the PDF writer |

### Fonts

Without fonts, text uses the built-in PDF fonts `Helvetica`, `Times` and `Courier`, which only cover Western European
languages. For anything else, supply a font. List several for fallback:

```js
await createPdf(
  { schemaVersion: 1, defaultStyle: { font: ['Noto Sans', 'Noto Devanagari'] }, content: 'Total कुल जम्मा' },
  { fonts: { 'Noto Sans': { regular: latin }, 'Noto Devanagari': { regular: devanagari } } },
);
```

Only the characters you use are embedded.

Fonts can be TTF, OTF, WOFF or WOFF2. Web fonts from services such as Google Fonts often come as one file per script, so a
"latin" file has no Devanagari letters. Add each file as its own font and list them all, as above. In browsers, the WOFF2
decoder (60 KB gzipped) is only downloaded when a WOFF2 font is used, if your bundler splits code.

### Remote files

Nothing is downloaded unless you allow it:

```js
resources: { allow: ['https://cdn.example.com/assets', 'https://*.example.org'], timeoutMs: 5000, maxBytes: 5_000_000 }
```

Defaults: 10 s, 10 MB per file, 50 MB in total, 3 redirects. Every redirect is checked against the list. In Node.js,
addresses on private networks are refused, and the check happens in the same DNS lookup the connection uses.
Browsers hide addresses from scripts, so that check is not possible there.

### Errors

Every error is a `PaperloomError` with a `code`, the `path` of the field and a `hint`:

```
content[1].columns[0].width: expected a column width, got "5em". Use a length ("30mm"), a percentage ("25%"), a share ("1fr") or "auto".
```

### Writing a plugin

```js
const circle = {
  name: 'circle',
  measure: (props) => ({ width: props.size, height: props.size }),
  draw: (props) => {
    const r = props.size / 2, k = r * 0.5523;
    return [{ op: 'path', fill: '#0a7', d: [
      ['M', 2 * r, r], ['C', 2 * r, r + k, r + k, 2 * r, r, 2 * r], ['C', r - k, 2 * r, 0, r + k, 0, r],
      ['C', 0, r - k, r - k, 0, r, 0], ['C', r + k, 0, 2 * r, r - k, 2 * r, r], ['Z'],
    ] }];
  },
};
```

Coordinates are points from the top left corner. Use it with `{ type: 'plugin', plugin: 'circle', props: { size: 40 } }`.
A backend implements `begin`, `addPage` and `end`; see the `PdfBackend` type.

## Limitations

**Text**
- Thai, Lao, Khmer and Burmese only wrap at spaces, because finding word breaks needs a dictionary. You get a warning. Burmese also has no script-specific shaping.
- Copying text: Devanagari and single-font Arabic and Hebrew copy correctly in pdf.js (Firefox). When a right-to-left line mixes fonts, the order of the copied parts depends on the viewer.
- Some OpenType fonts with PostScript outlines (`.otf`) rely on a PDF feature (`ActualText`) that not every viewer supports when copying complex scripts. Prefer TTF.
- No hyphenation (soft hyphens work), vertical text, color emoji or variable font axes. TTC and WOFF2 collections must be split into single fonts.
- If a bold or italic font is missing, the regular one is used, with a warning.
- Built-in fonts are not embedded, so their exact look depends on the viewer.

**Layout**
- Content stays inside the margins, except watermarks and a single character wider than its column, which gives a warning.
- `overflow: 'continue'` only works for tables at the top level, not inside cells, lists or columns.
- Pages are at most 14,400 pt (5 m) high. Longer receipts continue on another page.
- Very small columns can break words anywhere.

**Images and SVG**
- PNG and JPEG only. The rotation stored in photos (EXIF) is ignored.
- SVG supports paths, shapes, groups, transforms, fills, strokes and opacity. Text, gradients, clipping, filters and CSS are reported as errors. Line caps and joins are ignored, dash patterns are approximated, and opacity applies to each shape separately.

**PDF features**
- A table of contents shows plain page numbers, the same as `{page}`. Text styles inside a heading are not kept in it.
- Not available: PDF/A, tagged (accessible) PDFs, encryption, signatures, forms, footnotes, or editing existing PDFs.

**Environment**
- The whole layout is kept in memory because page totals must be known first. `toStream` streams the finished file.
- `print()` cannot skip the print dialog. Some browsers open the PDF in a new tab instead.
- Every release is tested in WebKit through Playwright, which is close to Safari but not the same. Safari itself is only checked by hand, last with version 26.3.
- On Node.js 22.12, `require('paperloom')` prints an experimental warning about ES modules. `import` does not.

## Performance

Measured on an Apple M4 with Node.js 22, six columns per row. Run `npm run build && npm run test:perf` for your machine.

| Table | Time | Pages | File | Peak process memory |
|---|---|---|---|---|
| 10,000 rows, fixed widths | 0.6 s | 264 | 1.3 MB | 214 MB |
| 10,000 rows, automatic widths | 0.7 s | 264 | 1.3 MB | 215 MB |
| 10,000 rows, embedded font | 1.4 s | 286 | 1.4 MB | 315 MB |
| 10,000 rows, Devanagari | 1.2 s | 278 | 1.5 MB | 224 MB |
| 50,000 rows, automatic widths | 3.2 s | 1,316 | 6.7 MB | 875 MB |

## Development

```sh
npm ci
npm run build
npm run typecheck
npm run coverage          # unit, integration, property and visual tests
npx playwright install && npm run test:browsers
npm run test:consumers    # installs the packed tarball into six sample projects
npm run test:perf
```

After an intended visual change, run `UPDATE_VISUAL=1 npx vitest run test/visual` and look at the new images.

## License

MIT, Narayan Shrestha. See also `THIRD-PARTY-NOTICES.md` in the package.
