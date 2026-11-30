// Run: node --experimental-strip-types src/lib/net/publicFetch.check.ts  (needs network)
import assert from 'node:assert/strict';
import { getPublic } from './publicFetch.ts';

const blocked = [
  'http://example.com/',              // not https
  'https://127.0.0.1/',               // loopback literal
  'https://localhost/',               // resolves to loopback
  'https://[::1]/',                   // v6 loopback
  'https://169.254.169.254/',         // cloud metadata
  'https://10.0.0.1/',                // private
  'https://[::ffff:127.0.0.1]/',      // v4-mapped loopback
  'https://[64:ff9b::7f00:1]/',       // NAT64 of 127.0.0.1
  'https://127.0.0.1.nip.io/',        // public name -> private address
];
// Must fail with the guard's own error: a refused connection would also reject, and would hide
// a guard that never ran.
for (const url of blocked) {
  await assert.rejects(getPublic(url), (e: Error) => /^(blocked non-public address|Only https)/.test(e.message), `${url} should be blocked by the guard`);
}
const ok = await getPublic('https://example.com/');
assert.equal(ok.status, 200);
assert.match(ok.body, /Example Domain/);
console.log(`publicFetch.check ok (${blocked.length} blocked, 1 allowed)`);
