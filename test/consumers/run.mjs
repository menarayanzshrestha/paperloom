// Packs the library, installs the tarball into fresh projects and generates a PDF in each.
// Usage: node test/consumers/run.mjs [esm cjs types vite webpack next]
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '../..');
const work = realpathSync(mkdtempSync(join(tmpdir(), 'paperloom-consumers-')));
const run = async (cwd, cmd, ...args) => {
  try { return (await exec(cmd, args, { cwd, maxBuffer: 1e8, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', CI: '1' } })).stdout; } catch (e) { throw new Error(`${cmd} ${args.join(' ')}\n${e.stdout}\n${e.stderr}`); }
};
// The build script prints a line before the JSON.
const packed = await run(root, 'npm', 'pack', '--json', '--pack-destination', work);
const tarball = join(work, JSON.parse(packed.slice(packed.indexOf('[')))[0].filename);

const project = async (name, files, packages = []) => {
  const dir = join(work, name);
  mkdirSync(dir);
  for (const [path, text] of Object.entries({ 'package.json': JSON.stringify({ name, private: true }), ...files })) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
  await run(dir, 'npm', 'install', '--no-audit', '--no-fund', '--silent', tarball, ...packages);
  return dir;
};
// A WOFF2 font, because its decoder is loaded on demand and a bundler has to get that right.
const FONT = `data:font/woff2;base64,${readFileSync(join(root, 'test/fonts/NotoSans-Subset.woff2')).toString('base64')}`;
const DOC = `{ schemaVersion: 1, defaultStyle: { font: 'W' }, content: [{ type: 'heading', level: 1, text: 'Consumer' }, { type: 'table', columns: [{ key: 'a', header: 'A' }], data: [{ a: 1 }, { a: 2 }] }, { type: 'plugin', plugin: 'qr', props: { value: 'x' } }] }`;
const assertPdf = (b) => { if (Buffer.from(b.subarray(0, 5)).toString() !== '%PDF-' || !Buffer.from(b.subarray(-6)).toString().includes('%%EOF')) throw new Error('not a PDF'); return `${b.length} byte PDF`; };

async function inBrowser(dir, path = '/') {
  const types = { html: 'text/html', js: 'text/javascript' };
  const server = createServer((req, res) => {
    try { const f = req.url === '/' ? '/index.html' : req.url; res.writeHead(200, { 'content-type': types[f.split('.').pop()] ?? 'application/octet-stream' }).end(readFileSync(join(dir, f))); } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await visit(`http://127.0.0.1:${server.address().port}${path}`); } finally { server.close(); }
}
async function visit(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => document.body.dataset.pdf, null, { timeout: 20_000 }).catch(() => { throw new Error(`no PDF in the page. ${errors.join('; ')}`); });
    const text = await page.evaluate(() => document.body.dataset.pdf);
    if (!/^%PDF- \d+$/.test(text)) throw new Error(text);
    return `${text.split(' ')[1]} byte PDF in Chromium`;
  } finally { await browser.close(); }
}
const CLIENT = `
import { createPdf } from 'paperloom';
import { download } from 'paperloom/browser';
import { qr } from 'paperloom/plugins/qr';
createPdf(${DOC}, { plugins: [qr()], fonts: { W: { regular: '${FONT}' } } }).then((pdf) => {
  if (typeof download !== 'function') throw new Error('download is missing');
  const b = pdf.toUint8Array();
  document.body.dataset.pdf = String.fromCharCode(...b.slice(0, 5)) + ' ' + b.length;
}).catch((e) => { document.body.dataset.pdf = String(e); });`;
const HTML = (src, type) => `<!doctype html><html><body><script ${type} src="${src}"></script></body></html>`;

const TESTS = {
  async esm() {
    const dir = await project('esm', { 'main.mjs': `import { createPdf, PaperloomError } from 'paperloom'; import { toFile } from 'paperloom/node'; import { qr } from 'paperloom/plugins/qr';
      await toFile(await createPdf(${DOC}, { plugins: [qr()], fonts: { W: { regular: '${FONT}' } } }), 'out.pdf');
      try { qr().validate({}, 'p'); } catch (e) { if (!(e instanceof PaperloomError)) throw new Error('plugins use another error class'); }` });
    await run(dir, 'node', 'main.mjs');
    return assertPdf(readFileSync(join(dir, 'out.pdf')));
  },
  async cjs() {
    const dir = await project('cjs', { 'main.cjs': `const { createPdf, PaperloomError } = require('paperloom'); const { toFile } = require('paperloom/node'); const { qr } = require('paperloom/plugins/qr');
      try { qr().validate({}, 'p'); } catch (e) { if (!(e instanceof PaperloomError)) throw new Error('plugins use another error class'); }
      createPdf(${DOC}, { plugins: [qr()], fonts: { W: { regular: '${FONT}' } } }).then((pdf) => toFile(pdf, 'out.pdf'));` });
    await run(dir, 'node', 'main.cjs');
    return assertPdf(readFileSync(join(dir, 'out.pdf')));
  },
  async types() {
    const code = `import { createPdf, type PdfDocument, type PdfPlugin } from 'paperloom'; import { toFile, toStream } from 'paperloom/node'; import { download, print } from 'paperloom/browser'; import { svg } from 'paperloom/plugins/svg';
      const doc: PdfDocument = { schemaVersion: 1, content: 'x' }; const plugin: PdfPlugin = svg(); void [toFile, toStream, download, print];
      export const result = createPdf(doc, { plugins: [plugin] }).then((p) => p.pageCount.toFixed());
      // @ts-expect-error unknown block types are rejected
      export const bad: PdfDocument = { schemaVersion: 1, content: { type: 'nope' } };`;
    const dir = await project('types', { 'a.mts': code, 'b.cts': code }, ['typescript', '@types/node@22']);
    for (const mode of ['node16', 'nodenext']) await run(dir, 'npx', 'tsc', '--strict', '--noEmit', '--target', 'es2022', '--module', mode, '--moduleResolution', mode, '--types', 'node', '--lib', 'es2022,dom', 'a.mts', 'b.cts');
    await run(dir, 'npx', 'tsc', '--strict', '--noEmit', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'node', '--lib', 'es2022,dom', 'a.mts');
    return 'types resolve for ESM and CommonJS, without skipLibCheck';
  },
  async vite() {
    const dir = await project('vite', { 'index.html': HTML('/main.js', 'type="module"'), 'main.js': CLIENT }, ['vite']);
    const log = await run(dir, 'npx', 'vite', 'build');
    if (/externalized for browser/i.test(log)) throw new Error('Vite found a Node module in the bundle');
    return inBrowser(join(dir, 'dist'));
  },
  async webpack() {
    const dir = await project('webpack', { 'src/index.js': CLIENT, 'dist/index.html': HTML('/main.js', 'defer') }, ['webpack', 'webpack-cli']);
    await run(dir, 'npx', 'webpack', '--mode', 'production');
    return inBrowser(join(dir, 'dist'));
  },
  async next() {
    const dir = await project('next', {
      'package.json': JSON.stringify({ name: 'next-app', private: true, type: 'module' }),
      'app/layout.js': `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
      'app/page.js': `'use client';\nimport { useEffect } from 'react';\nexport default function Page() { useEffect(() => { import('./client.js'); }, []); return <p>client</p>; }`,
      'app/client.js': CLIENT,
      'app/pdf/route.js': `import { createPdf } from 'paperloom'; import { qr } from 'paperloom/plugins/qr';\nexport const dynamic = 'force-dynamic';\nexport async function GET() { const pdf = await createPdf(${DOC}, { plugins: [qr()], fonts: { W: { regular: '${FONT}' } } }); return new Response(pdf.toBlob()); }`,
    }, ['next', 'react', 'react-dom']);
    await run(dir, 'npx', 'next', 'build');
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], { cwd: dir, stdio: 'ignore' });
    try {
      const url = `http://127.0.0.1:${port}`;
      let res;
      for (let i = 0; i < 100 && !res; i++) res = await fetch(`${url}/pdf`).catch(() => new Promise((r) => setTimeout(r, 200)));
      if (!res?.ok) throw new Error(`route answered ${res?.status}`);
      const server = assertPdf(new Uint8Array(await res.arrayBuffer()));
      return `${server} from a route handler, ${await visit(url)}`;
    } finally { child.kill(); }
  },
};

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(TESTS);
const results = await Promise.all(names.map(async (name) => {
  const start = Date.now();
  try { console.log(`ok   ${name.padEnd(8)} ${await TESTS[name]()} (${((Date.now() - start) / 1000).toFixed(0)} s)`); return true; } catch (e) { console.log(`FAIL ${name.padEnd(8)} ${String(e.message).slice(0, 3000)}`); return false; }
}));
rmSync(work, { recursive: true, force: true });
process.exitCode = results.every(Boolean) ? 0 : 1;
