import type * as Dns from 'node:dns';
import type * as Http from 'node:http';
import type * as Https from 'node:https';
import type * as Net from 'node:net';
import { PaperloomError } from '../core/errors.js';
import { readLimited, tooLarge, type FetchJob } from './load.js';

export interface NodeModules { dns: typeof Dns; http: typeof Http; https: typeof Https; net: typeof Net }

/** Node's modules, found at run time. Nothing is imported, so browser bundles never see a Node module. */
export function nodeModules(): NodeModules | undefined {
  const p = (globalThis as { process?: { versions?: { node?: string }; getBuiltinModule?: (id: string) => unknown } }).process;
  if (!p?.versions?.node || typeof p.getBuiltinModule !== 'function') return undefined;
  const get = (id: string): unknown => p.getBuiltinModule!(id);
  return { dns: get('node:dns'), http: get('node:http'), https: get('node:https'), net: get('node:net') } as NodeModules;
}

const V4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4'];
// 64:ff9b::/96 and 2002::/16 can wrap a private IPv4 address.
const V6 = ['::/128', '::1/128', '64:ff9b::/96', '64:ff9b:1::/48', '100::/64', '2001::/23', '2001:db8::/32', '2002::/16', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8'];
let blocked: Net.BlockList | undefined;

export function isPrivateAddress(address: string, net: typeof Net): boolean {
  if (!blocked) {
    blocked = new net.BlockList();
    for (const [list, type] of [[V4, 'ipv4'], [V6, 'ipv6']] as const)
      for (const cidr of list) { const [ip, bits] = cidr.split('/'); blocked.addSubnet(ip!, Number(bits), type); }
  }
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(ip);
  if (family === 0) return true;
  // BlockList also matches IPv4-mapped IPv6 addresses against the IPv4 rules.
  return blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

export async function fetchNode(job: FetchJob, node: NodeModules): Promise<Uint8Array> {
  let url = job.url;
  for (let hop = 0; ; hop++) {
    const res = await request(url, job, node);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (status >= 300 && status < 400 && location) {
      res.destroy();
      if (hop >= job.limits.maxRedirects) throw new PaperloomError('RESOURCE_BLOCKED', job.path, `the server redirected more than ${job.limits.maxRedirects} times.`, 'Use the final URL, or raise resources.maxRedirects.');
      url = new URL(location, url);
      job.check(url);
      continue;
    }
    if (status < 200 || status >= 300) { res.destroy(); throw new Error(`HTTP ${status}`); }
    if (Number(res.headers['content-length'] ?? 0) > job.limits.maxBytes) { res.destroy(); throw tooLarge(job.path, job.limits.maxBytes); }
    return readLimited(res as AsyncIterable<Uint8Array>, job.limits.maxBytes, job.path);
  }
}

function request(url: URL, job: FetchJob, node: NodeModules): Promise<Http.IncomingMessage> {
  const { limits, path, signal } = job;
  const privateError = (): PaperloomError =>
    new PaperloomError('RESOURCE_BLOCKED', path, `${url.hostname} is on a private network.`, 'Set resources.allowPrivateNetworks to true only if you trust every document you render.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!limits.allowPrivateNetworks && node.net.isIP(host) && isPrivateAddress(host, node.net)) return Promise.reject(privateError());
  // The address is checked in the same lookup that the connection uses, so DNS cannot change in between.
  const lookup: Net.LookupFunction = (hostname, options, callback) => {
    node.dns.lookup(hostname, { ...options, all: true }, (err, list) => {
      if (err) return callback(err, '', 0);
      if (!limits.allowPrivateNetworks && list.some((a) => isPrivateAddress(a.address, node.net))) return callback(privateError(), '', 0);
      if (options.all) (callback as unknown as (e: null, l: typeof list) => void)(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? node.https : node.http;
    client.get(url, { lookup, signal, agent: false, headers: { accept: '*/*', 'accept-encoding': 'identity', 'user-agent': 'paperloom' } }, resolve).on('error', reject);
  });
}
