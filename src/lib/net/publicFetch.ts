import { BlockList, isIP, type LookupFunction } from 'node:net';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { get as httpsGet } from 'node:https';

// Docs fetches are chosen by the model after reading uploaded documents. Only public https hosts:
// the address check runs inside the socket's own DNS lookup, so the connection goes to exactly
// the address that was checked (no DNS-rebinding gap), and again on every redirect.
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 96], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) PRIVATE.addSubnet(net, bits, 'ipv6'); // v4-mapped (::ffff:x) is checked against the v4 rules by BlockList itself

const isPrivate = (address: string, family: number | string) =>
  PRIVATE.check(address, family === 6 || family === 'IPv6' ? 'ipv6' : 'ipv4');

const guardedLookup: LookupFunction = (host, opts, cb) => {
  dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err, '', 0);
    const list = addrs as LookupAddress[];
    if (!list.length || list.some(a => isPrivate(a.address, a.family))) {
      return cb(new Error(`blocked non-public address for ${host}`), '', 0);
    }
    if ((opts as { all?: boolean }).all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    cb(null, list[0].address, list[0].family);
  });
};

export function getPublic(url: string): Promise<{ status: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(new Error('Only https URLs can be fetched'));
    // Node skips the lookup hook for IP-literal hosts, so check those here.
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(literal);
    if (family && isPrivate(literal, family)) return reject(new Error(`blocked non-public address for ${literal}`));
    const req = httpsGet(u, { lookup: guardedLookup, headers: { 'User-Agent': 'Atrium/1.0' }, timeout: 15000 }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ status, location: res.headers.location, body: '' });
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { body += c; if (body.length > 2_000_000) req.destroy(); });
      res.on('end', () => resolve({ status, body }));
      res.on('close', () => resolve({ status, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
