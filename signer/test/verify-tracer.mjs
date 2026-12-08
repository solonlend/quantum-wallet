import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyInternal } from '../slh-dsa.mjs';
const g=JSON.parse(readFileSync(new URL('./vectors/sigVer.json',import.meta.url))).testGroups.find(g=>g.signatureInterface==='internal');
const bytes=h=>new Uint8Array(Buffer.from(h,'hex'));
for(const t of g.tests) assert.equal(verifyInternal(bytes(t.message),bytes(t.signature),bytes(t.pk)),t.testPassed,`official verification tcId=${t.tcId}`);
console.log('official signature verification tracer passed');
