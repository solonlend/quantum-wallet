import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha256 } from '../sha256.mjs';
const hex = x => Buffer.from(x).toString('hex');
assert.equal(hex(sha256(new Uint8Array())), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
assert.equal(hex(sha256(new TextEncoder().encode('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
for (const n of [1, 55, 56, 63, 64, 65, 119, 120, 128, 1024, 1000000]) {
  const input = Uint8Array.from({ length:n }, (_, i) => i & 255);
  assert.equal(hex(sha256(input)), createHash('sha256').update(input).digest('hex'));
}
console.log('SHA-256 known answers and padding boundaries passed');
