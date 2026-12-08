import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signInternal } from '../slh-dsa.mjs';
const g=JSON.parse(readFileSync(new URL('./vectors/sigGen.json',import.meta.url))).testGroups.find(g=>g.signatureInterface==='internal');
const t=g.tests[0],bytes=h=>new Uint8Array(Buffer.from(h,'hex'));
const actual=signInternal(bytes(t.message),bytes(t.sk));
assert.ok(Buffer.from(actual).equals(Buffer.from(t.signature,'hex')),`official internal signature mismatch tcId=${t.tcId}`);
console.log('official signature generation tracer passed');
