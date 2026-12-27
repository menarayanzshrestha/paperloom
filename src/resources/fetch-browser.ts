import { readLimited, tooLarge, type FetchJob } from './load.js';

/**
 * Used in browsers and other runtimes without Node's network modules. Redirects are followed by the platform, so the
 * final address is checked afterwards. IP addresses are not visible here, so private networks cannot be detected.
 */
export async function fetchBrowser(job: FetchJob): Promise<Uint8Array> {
  const { url, path, limits, signal } = job;
  const res = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: limits.maxRedirects > 0 ? 'follow' : 'error' });
  if (res.url) job.check(new URL(res.url));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > limits.maxBytes) throw tooLarge(path, limits.maxBytes);
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  async function* chunks(): AsyncGenerator<Uint8Array> {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  }
  return readLimited(chunks(), limits.maxBytes, path);
}
