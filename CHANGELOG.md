# Changelog

This project follows [Semantic Versioning](https://semver.org). The document format has its own number, `schemaVersion`.
A change that breaks existing documents gets a new schema version and a new major release.

## 0.3.0 (2026-12-27)

- Fonts can be WOFF and WOFF2, also from a URL
- Damaged fonts, and fonts that unpack to more than 100 MB, give a `FONT_ERROR` that names the field
- `brotli` is now a direct dependency. It was already installed as part of `fontkit`

## 0.2.0 (2026-12-27)

- New `toc` block: a table of contents with links and page numbers, built from the headings
- New `bookmarks` option: PDF bookmarks built from the headings
- `heading` accepts `toc: false`, `bookmark: false` and `bookmark: 'Other title'`
- For custom backends: a new `bookmark` drawing operation, only sent when `bookmarks` is on, and `showBookmarks` in `begin()`

Documents that do not use these features produce the same bytes as before.

## 0.1.0 (2026-12-27)

First version.

- One API for Node.js and browsers, with identical output
- Pages: A0 to A10, B0 to B10, Letter, Legal, Tabloid, receipt rolls, custom sizes, mixed orientations
- Tables: fixed, percentage, automatic and flexible widths, spans, nested content, repeated head and foot, totals, row
  splitting, and wrap, shrink or continue for wide tables
- Lists, headings, rich text, links, images, columns, dividers, watermarks
- Headers and footers with page numbers, per-page variants and automatic height
- TTF and OTF fonts with subsetting, text shaping, right-to-left text and font fallback
- Plugins for QR codes, barcodes and SVG, a plugin API and a replaceable PDF backend
- Allow list, timeout and size limits for remote files
