import type { BinarySource, ResourcePolicy } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { fetchBrowser } from './fetch-browser.js';
import { fetchNode, nodeModules } from './fetch-node.js';

export interface Limits { allow: readonly string[]; timeoutMs: number; maxBytes: number; maxTotalBytes: number; maxRedirects: number; allowPrivateNetworks: boolean }
export interface FetchJob { url: URL; path: string; limits: Limits; signal: AbortSignal; check(url: URL): void }

/** Loads bytes from the caller, data: URIs and allow-listed URLs, within one document-wide size budget. */
export class ResourceLoader {
  readonly #limits: Limits;
  #total = 0;
  constructor(policy: ResourcePolicy | undefined, private readonly signal: AbortSignal | undefined) {
    this.#limits = {
      allow: policy?.allow ?? [], timeoutMs: policy?.timeoutMs ?? 10_000, maxBytes: policy?.maxBytes ?? 10_000_000,
      maxTotalBytes: policy?.maxTotalBytes ?? 50_000_000, maxRedirects: policy?.maxRedirects ?? 3, allowPrivateNetworks: policy?.allowPrivateNetworks ?? false,
    };
    for (const [i, entry] of this.#limits.allow.entries()) parseRule(entry, `resources.allow[${i}]`);
    for (const key of ['timeoutMs', 'maxBytes', 'maxTotalBytes', 'maxRedirects'] as const)
      if (!(this.#limits[key] >= 0)) throw new PaperloomError('INVALID_FIELD', `resources.${key}`, 'expected a number of zero or more.', 'Fix the value or remove it to use the default.');
  }

  async load(source: BinarySource, path: string): Promise<Uint8Array> {
    if (source instanceof Uint8Array) return source;
    if (Object.prototype.toString.call(source) === '[object ArrayBuffer]') return new Uint8Array(source as ArrayBuffer);
    if (typeof source !== 'string') throw new PaperloomError('INVALID_FIELD', path, 'expected binary data or a URL.', 'Pass a Uint8Array, an ArrayBuffer, a data: URI or an allow-listed URL.');
    if (source.startsWith('data:')) return decodeDataUri(source, path);
    let url: URL;
    try { url = new URL(source); } catch {
      throw new PaperloomError('RESOURCE_BLOCKED', path, `"${source.slice(0, 80)}" is not an absolute URL.`, 'Read local files yourself and pass the bytes, or use a full https:// URL.');
    }
    const limits = { ...this.#limits, maxBytes: Math.min(this.#limits.maxBytes, this.#limits.maxTotalBytes - this.#total) };
    const check = (u: URL): void => assertAllowed(u, limits.allow, path);
    check(url);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), limits.timeoutMs);
    const signal = this.signal ? AbortSignal.any([this.signal, timeout.signal]) : timeout.signal;
    try {
      const job: FetchJob = { url, path, limits, signal, check };
      const node = nodeModules();
      const bytes = await (node ? fetchNode(job, node) : fetchBrowser(job));
      this.#total += bytes.length;
      return bytes;
    } catch (e) {
      if (this.signal?.aborted) throw aborted(e);
      if (timeout.signal.aborted) throw new PaperloomError('RESOURCE_TIMEOUT', path, `${url.host} did not answer within ${limits.timeoutMs} ms.`, 'Raise resources.timeoutMs or pass the bytes directly.', { cause: e });
      if (e instanceof PaperloomError) throw e;
      throw new PaperloomError('RESOURCE_FAILED', path, `the download from ${url.host} failed: ${e instanceof Error ? e.message : String(e)}.`, 'Check the URL, and in browsers check that the server allows CORS.', { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }
}

export const aborted = (cause?: unknown): PaperloomError => new PaperloomError('ABORTED', '', 'PDF generation was cancelled.', 'The signal passed in options.signal was aborted.', { cause });
export const tooLarge = (path: string, max: number): PaperloomError =>
  new PaperloomError('RESOURCE_TOO_LARGE', path, `the file is larger than the ${max} bytes allowed.`, 'Use a smaller file, or raise resources.maxBytes or resources.maxTotalBytes.');

interface Rule { protocol: string; host: string; wildcard: boolean; port: string; path: string }
function parseRule(entry: string, path: string): Rule {
  const m = typeof entry === 'string' ? /^(https?:)\/\/(\*\.)?([^/?#@*]+)(\/[^?#]*)?$/i.exec(entry) : null;
  let url: URL | undefined;
  try { url = m ? new URL(`${m[1]}//${m[3]}${m[4] ?? '/'}`) : undefined; } catch { /* reported below */ }
  if (!m || !url) throw new PaperloomError('INVALID_FIELD', path, `"${entry}" is not a valid allow list entry.`, 'Use an origin such as "https://cdn.example.com", optionally with a path, or "https://*.example.com".');
  return { protocol: url.protocol, host: url.hostname, wildcard: m[2] !== undefined, port: url.port, path: url.pathname };
}

export function assertAllowed(url: URL, allow: readonly string[], path: string): void {
  const ok = !url.username && !url.password && allow.some((entry, i) => {
    const r = parseRule(entry, `resources.allow[${i}]`);
    const hostOk = r.wildcard ? url.hostname.endsWith(`.${r.host}`) : url.hostname === r.host;
    const dir = r.path.endsWith('/') ? r.path : `${r.path}/`;
    // Encoded separators could be decoded by the server and escape the allowed folder.
    const pathOk = r.path === '/' || ((url.pathname === r.path || url.pathname.startsWith(dir)) && !/%2f|%5c|%2e/i.test(url.pathname));
    return url.protocol === r.protocol && hostOk && url.port === r.port && pathOk;
  });
  if (!ok) throw new PaperloomError('RESOURCE_BLOCKED', path, `loading from ${url.protocol}//${url.host} is not allowed.`, `Add "${url.origin}" to resources.allow if you trust it.`);
}

export function decodeDataUri(uri: string, path: string): Uint8Array {
  const m = /^data:[^,]*?(;base64)?,/i.exec(uri);
  try {
    if (!m) throw new Error('no comma');
    const body = uri.slice(m[0].length);
    if (!m[1]) return new TextEncoder().encode(decodeURIComponent(body));
    const bin = atob(body.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (cause) {
    throw new PaperloomError('INVALID_FIELD', path, 'the data: URI is malformed.', 'Use data:<type>;base64,<data>.', { cause });
  }
}

export async function readLimited(body: AsyncIterable<Uint8Array>, max: number, path: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > max) throw tooLarge(path, max);
    chunks.push(chunk);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
