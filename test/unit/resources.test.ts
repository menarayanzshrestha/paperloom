import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as net from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fetchBrowser } from '../../src/resources/fetch-browser.js';
import { isPrivateAddress } from '../../src/resources/fetch-node.js';
import { assertAllowed, decodeDataUri, ResourceLoader } from '../../src/resources/load.js';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = req.url!;
    if (u === '/ok') res.end('hello');
    else if (u === '/loop') res.writeHead(302, { location: '/loop' }).end();
    else if (u === '/once') res.writeHead(302, { location: '/ok' }).end();
    else if (u === '/away') res.writeHead(302, { location: 'http://evil.example/' }).end();
    else if (u === '/big') res.writeHead(200, { 'content-length': '5000' }).end('x'.repeat(5000));
    else if (u === '/stream') { res.write('x'.repeat(3000)); res.end('x'.repeat(3000)); }
    else if (u === '/slow') setTimeout(() => res.end('late'), 3000).unref();
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

const loader = (policy = {}, signal?: AbortSignal): ResourceLoader => new ResourceLoader({ allow: [base], allowPrivateNetworks: true, ...policy }, signal);
const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'none', (e: { code: string }) => e.code);

describe('remote resources', () => {
  it('loads bytes, data URIs and allowed URLs', async () => {
    expect(await loader().load(new Uint8Array([1]), 'x')).toEqual(new Uint8Array([1]));
    expect(await loader().load(new Uint8Array([1, 2]).buffer, 'x')).toEqual(new Uint8Array([1, 2]));
    expect(new TextDecoder().decode(await loader().load(`${base}/ok`, 'x'))).toBe('hello');
    expect(new TextDecoder().decode(await loader().load(`${base}/once`, 'x'))).toBe('hello');
  });
  it('blocks everything by default', async () => expect(await code(new ResourceLoader(undefined, undefined).load(`${base}/ok`, 'x'))).toBe('RESOURCE_BLOCKED'));
  it('blocks private networks unless allowed', async () => {
    expect(await code(loader({ allowPrivateNetworks: false }).load(`${base}/ok`, 'x'))).toBe('RESOURCE_BLOCKED');
    const url = base.replace('127.0.0.1', 'localhost');
    expect(await code(loader({ allow: [url], allowPrivateNetworks: false }).load(`${url}/ok`, 'x'))).toBe('RESOURCE_BLOCKED');
  });
  it('checks every redirect', async () => {
    expect(await code(loader().load(`${base}/away`, 'x'))).toBe('RESOURCE_BLOCKED');
    expect(await code(loader().load(`${base}/loop`, 'x'))).toBe('RESOURCE_BLOCKED');
    expect(await code(loader({ maxRedirects: 0 }).load(`${base}/once`, 'x'))).toBe('RESOURCE_BLOCKED');
  });
  it('limits size, total size and time', async () => {
    expect(await code(loader({ maxBytes: 4000 }).load(`${base}/big`, 'x'))).toBe('RESOURCE_TOO_LARGE');
    expect(await code(loader({ maxBytes: 4000 }).load(`${base}/stream`, 'x'))).toBe('RESOURCE_TOO_LARGE');
    const total = loader({ maxTotalBytes: 8000 });
    expect(await code(total.load(`${base}/big`, 'x'))).toBe('none');
    expect(await code(total.load(`${base}/big`, 'x'))).toBe('RESOURCE_TOO_LARGE');
    expect(await code(loader({ timeoutMs: 100 }).load(`${base}/slow`, 'x'))).toBe('RESOURCE_TIMEOUT');
    expect(await code(loader({}, AbortSignal.timeout(100)).load(`${base}/slow`, 'x'))).toBe('ABORTED');
  });
  it('reports failures', async () => {
    expect(await code(loader().load(`${base}/none`, 'x'))).toBe('RESOURCE_FAILED');
    expect(await code(loader().load('/etc/passwd', 'x'))).toBe('RESOURCE_BLOCKED');
    expect(await code(loader({ allow: ['http://paperloom.invalid'] }).load('http://paperloom.invalid/', 'x'))).toBe('RESOURCE_FAILED');
    expect(await code(loader().load(5 as never, 'x'))).toBe('INVALID_FIELD');
    expect(() => loader({ allow: ['*'] })).toThrow(/allow list entry/);
    expect(() => loader({ timeoutMs: -1 })).toThrow(/timeoutMs/);
  });
  it('matches allow list rules strictly', () => {
    const ok = (url: string, ...allow: string[]): boolean => { try { assertAllowed(new URL(url), allow, 'x'); return true; } catch { return false; } };
    expect(ok('https://a.com/x', 'https://a.com')).toBe(true);
    expect(ok('http://a.com/x', 'https://a.com')).toBe(false);
    expect(ok('https://a.com:8443/x', 'https://a.com')).toBe(false);
    expect(ok('https://a.com.evil.net/', 'https://a.com')).toBe(false);
    expect(ok('https://user:pw@a.com/', 'https://a.com')).toBe(false);
    expect(ok('https://x.a.com/', 'https://*.a.com')).toBe(true);
    expect(ok('https://a.com/', 'https://*.a.com')).toBe(false);
    expect(ok('https://a.com/img/1.png', 'https://a.com/img')).toBe(true);
    expect(ok('https://a.com/img2/1.png', 'https://a.com/img')).toBe(false);
    expect(ok('https://a.com/img/%2e%2e%2fsecret', 'https://a.com/img')).toBe(false);
  });
  it('recognises private addresses', () => {
    for (const a of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', 'nonsense']) expect(isPrivateAddress(a, net), a).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(a, net), a).toBe(false);
  });
  it('decodes data URIs', () => {
    expect(new TextDecoder().decode(decodeDataUri('data:text/plain,a%20b', 'x'))).toBe('a b');
    expect(decodeDataUri('data:;base64,AQI%3D', 'x')).toEqual(new Uint8Array([1, 2]));
    expect(() => decodeDataUri('data:nothing', 'x')).toThrow(/malformed/);
  });
  it('applies the same limits to fetch in browsers', async () => {
    const job = (path: string, maxBytes = 9999, check: (u: URL) => void = () => undefined): Promise<Uint8Array> =>
      fetchBrowser({ url: new URL(base + path), path: 'x', signal: AbortSignal.timeout(5000), check, limits: { allow: [base], timeoutMs: 1, maxBytes, maxTotalBytes: 1, maxRedirects: 3, allowPrivateNetworks: false } });
    expect(new TextDecoder().decode(await job('/ok'))).toBe('hello');
    expect(await code(job('/big', 100))).toBe('RESOURCE_TOO_LARGE');
    expect(await code(job('/stream', 4000))).toBe('RESOURCE_TOO_LARGE');
    await expect(job('/none')).rejects.toThrow(/404/);
    const check = vi.fn();
    await job('/once', 9999, check);
    expect(String(check.mock.calls[0]![0])).toBe(`${base}/ok`);
  });
});
