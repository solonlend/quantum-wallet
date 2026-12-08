import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keygen } from '../slh-dsa.mjs';
const t=JSON.parse(readFileSync(new URL('./vectors/keyGen.json',import.meta.url))).testGroups[0].tests[0];
const bytes=h=>new Uint8Array(Buffer.from(h,'hex'));
const kp=keygen(bytes(t.skSeed+t.skPrf+t.pkSeed));
// Boolean assertions deliberately avoid dumping private key material on failure.
assert.ok(Buffer.from(kp.secretKey).equals(Buffer.from(t.sk,'hex')),'official secret key mismatch');
assert.ok(Buffer.from(kp.publicKey).equals(Buffer.from(t.pk,'hex')),'official public key mismatch');
console.log('official key generation tracer passed');
