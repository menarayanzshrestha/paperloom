// Generates the shared fixtures in real browsers and compares them with Node, byte for byte.
// Usage: node test/browsers/run.mjs [chromium|firefox|webkit ...]     (needs `npm run build` first)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import * as playwright from 'playwright';
import { createPdf } from '../../dist/esm/index.js';
import { barcode } from '../../dist/esm/plugins/barcode.js';
import { qr } from '../../dist/esm/plugins/qr.js';
import { svg } from '../../dist/esm/plugins/svg.js';
import { documents } from '../fixtures/docs.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = async (contents) => (await build({ stdin: { contents, resolveDir: root }, bundle: true, minify: true, format: 'esm', platform: 'browser', write: false, logLevel: 'error' })).outputFiles[0].text;
// platform: 'browser' without externals fails on any Node module, so a successful build proves there is none.
const core = await bundle(`export { createPdf } from './dist/esm/index.js';`);
if (/["']node:|require\(["'](fs|path|http|https|dns|net|stream|buffer)["']\)/.test(core.replace(/["']node:(dns|http|https|net)["']/g, ''))) throw new Error('the browser bundle mentions a Node module');
// Apps split their code, so the WOFF2 decoder is a file of its own that is only downloaded when it is needed.
const split = (await build({ stdin: { contents: `export { createPdf } from './dist/esm/index.js';`, resolveDir: root }, bundle: true, minify: true, splitting: true, format: 'esm', platform: 'browser', write: false, outdir: '/', metafile: true, logLevel: 'error' }));
const kb = (files) => `${(files.reduce((n, f) => n + f.contents.length, 0) / 1024).toFixed(0)} KB minified, ${(files.reduce((n, f) => n + gzipSync(f.contents).length, 0) / 1024).toFixed(0)} KB gzipped`;
const later = split.outputFiles.filter((f) => f.path.includes('woff2'));
console.log(`core browser bundle: ${kb(split.outputFiles.filter((f) => !later.includes(f)))}; only for WOFF2 fonts: ${kb(later)}`);

const app = await bundle(`
  import { createPdf } from './dist/esm/index.js';
  import { download, print } from './dist/esm/browser/index.js';
  import { barcode } from './dist/esm/plugins/barcode.js';
  import { qr } from './dist/esm/plugins/qr.js';
  import { svg } from './dist/esm/plugins/svg.js';
  import { documents } from './test/fixtures/docs.js';
  Object.assign(window, { createPdf, download, print, plugins: [qr(), barcode(), svg()], documents });
  window.ready = true;`);

const FONTS = { Latin: { regular: 'NotoSans-Regular.ttf', bold: 'NotoSans-Bold.ttf' }, Devanagari: { regular: 'NotoSansDevanagari-Regular.ttf' }, Arabic: { regular: 'NotoNaskhArabic-Regular.ttf' }, Hebrew: { regular: 'NotoSansHebrew-Regular.otf' } };
const file = (n) => new Uint8Array(readFileSync(`${root}test/fonts/${n}`));
const server = createServer((req, res) => {
  if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><script type="module" src="/app.js"></script>');
  else if (req.url === '/app.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(app);
  else if (/^\/fonts\/[\w-]+\.(ttf|otf|woff2)$/.test(req.url)) res.end(file(req.url.slice(7)));
  else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const nodeFonts = Object.fromEntries(Object.entries(FONTS).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([s, n]) => [s, file(n)]))]));
const expected = {};
for (const [name, doc] of Object.entries(documents)) {
  const pdf = await createPdf(doc, { fonts: nodeFonts, plugins: [qr(), barcode(), svg()] });
  expected[name] = { hash: createHash('sha256').update(pdf.toUint8Array()).digest('hex'), pages: pdf.pages };
}

const webFont = createHash('sha256').update((await createPdf({ schemaVersion: 1, defaultStyle: { font: 'W' }, content: 'Web font' }, { fonts: { W: { regular: file('NotoSans-Subset.woff2') } } })).toUint8Array()).digest('hex');

async function check(name) {
  const lines = [];
  let ok = true;
  const say = (good, text) => { ok &&= good; lines.push(`${good ? 'ok  ' : 'FAIL'} ${name.padEnd(9)} ${text}`); };
  const browser = await playwright[name].launch();
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => say(false, `page error: ${e.message}`));
    await page.goto(origin);
    await page.waitForFunction(() => window.ready === true);
    lines.push(`     ${name} ${browser.version()}`);
    const actual = await page.evaluate(async ({ FONTS, origin }) => {
      // Fonts come through the allow list, so this covers remote loading in browsers too.
      const fonts = Object.fromEntries(Object.entries(FONTS).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([s, n]) => [s, `${origin}/fonts/${n}`]))]));
      const out = {};
      for (const [name, doc] of Object.entries(window.documents)) {
        const pdf = await window.createPdf(doc, { fonts, plugins: window.plugins, resources: { allow: [origin] } });
        const digest = await crypto.subtle.digest('SHA-256', pdf.toUint8Array());
        out[name] = { hash: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''), pages: pdf.pages };
      }
      return out;
    }, { FONTS, origin });
    for (const [doc, e] of Object.entries(expected)) {
      const layout = JSON.stringify(actual[doc].pages) === JSON.stringify(e.pages);
      say(layout && actual[doc].hash === e.hash, `${doc}: ${e.pages.length} page(s), ${actual[doc].hash === e.hash ? 'bytes identical to Node' : layout ? 'same pages but different bytes' : 'different layout'}`);
    }
    const woff2 = await page.evaluate(async (o) => {
      const pdf = await window.createPdf({ schemaVersion: 1, defaultStyle: { font: 'W' }, content: 'Web font' }, { fonts: { W: { regular: `${o}/fonts/NotoSans-Subset.woff2` } }, resources: { allow: [o] } });
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', pdf.toUint8Array()))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }, origin);
    say(woff2 === webFont, `WOFF2 font from a URL: bytes ${woff2 === webFont ? 'identical to Node' : 'differ'}`);
    const blocked = await page.evaluate((o) => window.createPdf({ schemaVersion: 1, content: { type: 'image', src: `${o}/x.png` } }).then(() => 'none', (e) => e.code), origin);
    say(blocked === 'RESOURCE_BLOCKED', `remote images are blocked by default (${blocked})`);
    const [saved] = await Promise.all([page.waitForEvent('download'), page.evaluate(async () => window.download(await window.createPdf(window.documents.receipt, { plugins: window.plugins }), 'receipt.pdf'))]);
    const bytes = readFileSync(await saved.path());
    say(saved.suggestedFilename() === 'receipt.pdf' && bytes.subarray(0, 5).toString() === '%PDF-', `download() saved ${saved.suggestedFilename()}, ${bytes.length} bytes`);
    const other = await browser.newPage();
    await other.goto(origin);
    await other.waitForFunction(() => window.ready === true);
    const stuck = await other.evaluate(async () => {
      let opened = 0;
      window.open = () => { opened++; return window; };
      Object.defineProperty(navigator, 'pdfViewerEnabled', { value: true, configurable: true });
      for (const key of ['src', 'onload']) Object.defineProperty(HTMLIFrameElement.prototype, key, { set() {}, configurable: true });
      const result = await Promise.race([window.print(await window.createPdf({ schemaVersion: 1, content: 'x' })).then(() => 'resolved', (e) => `rejected: ${e.message}`), new Promise((r) => setTimeout(() => r('timed out'), 8000))]);
      return `${result}, ${opened} tab(s) opened`;
    });
    say(stuck === 'resolved, 1 tab(s) opened', `print() when the hidden frame never loads: ${stuck}`);
    // Last, because Playwright's headless WebKit on macOS crashes soon after any PDF is shown in a frame.
    const printed = await page.evaluate(async () => {
      let opened = 0;
      window.open = () => { opened++; return window; };
      const result = await Promise.race([window.print(await window.createPdf({ schemaVersion: 1, content: 'x' })).then(() => 'resolved', (e) => `rejected: ${e.message}`), new Promise((r) => setTimeout(() => r('timed out'), 8000))]);
      return `${result}, ${opened ? 'opened a tab' : 'used a hidden frame'}`;
    });
    say(printed.startsWith('resolved'), `print() ${printed} (the dialog itself cannot be checked automatically)`);
  } catch (e) { say(false, String(e)); } finally { await browser.close(); }
  console.log(lines.join('\n'));
  return ok;
}
const names = process.argv.length > 2 ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const results = await Promise.all(names.map(check));
server.close();
process.exitCode = results.every(Boolean) ? 0 : 1;
