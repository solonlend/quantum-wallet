import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { keygen, signInternal, verifyInternal } from '../slh-dsa.mjs';
import './sha256.mjs';

const bytes=h=>new Uint8Array(Buffer.from(h,'hex'));
const load=mode=>JSON.parse(readFileSync(new URL(`./vectors/${mode}.json`,import.meta.url)));
// ACVP external prehash cases are framed here in the test adapter. These hashes
// are not used by the signer, which implements only SHA2-128s and pure mode.
const hashNames={
  'SHA2-256':['sha256',1], 'SHA2-384':['sha384',2], 'SHA2-512':['sha512',3],
  'SHA2-224':['sha224',4], 'SHA2-512/224':['sha512-224',5], 'SHA2-512/256':['sha512-256',6],
  'SHA3-224':['sha3-224',7], 'SHA3-256':['sha3-256',8], 'SHA3-384':['sha3-384',9],
  'SHA3-512':['sha3-512',10], 'SHAKE-128':['shake128',11,32], 'SHAKE-256':['shake256',12,64]
};
function internalMessage(group,t){
  const message=bytes(t.message);
  if(group.signatureInterface==='internal')return message;
  const ctx=bytes(t.context);assert.ok(ctx.length<=255);
  if(group.preHash==='pure')return new Uint8Array(Buffer.concat([Buffer.from([0,ctx.length]),ctx,message]));
  assert.equal(group.preHash,'preHash');
  const info=hashNames[t.hashAlg];assert.ok(info,`unsupported official prehash ${t.hashAlg}`);
  const [name,oid,length]=info, digest=createHash(name,length?{outputLength:length}:undefined).update(message).digest();
  return new Uint8Array(Buffer.concat([Buffer.from([1,ctx.length]),ctx,Buffer.from('06096086480165030402','hex'),Buffer.from([oid]),digest]));
}
const counts={keyGen:0,sigGen:0,sigVer:0};
for(const g of load('keyGen').testGroups){
  assert.equal(g.parameterSet,'SLH-DSA-SHA2-128s');
  for(const t of g.tests){
    const kp=keygen(bytes(t.skSeed+t.skPrf+t.pkSeed));
    assert.ok(Buffer.from(kp.secretKey).equals(Buffer.from(t.sk,'hex')),`keyGen secret mismatch tcId=${t.tcId}`);
    assert.ok(Buffer.from(kp.publicKey).equals(Buffer.from(t.pk,'hex')),`keyGen public mismatch tcId=${t.tcId}`);counts.keyGen++;
  }
}
console.log(`keyGen ${counts.keyGen}/${counts.keyGen}`);
for(const g of load('sigGen').testGroups){
  assert.equal(g.parameterSet,'SLH-DSA-SHA2-128s');
  for(const t of g.tests){
    const m=internalMessage(g,t),random=g.deterministic?undefined:bytes(t.additionalRandomness);
    const sig=signInternal(m,bytes(t.sk),random);
    assert.ok(Buffer.from(sig).equals(Buffer.from(t.signature,'hex')),`sigGen mismatch tcId=${t.tcId}`);
    assert.ok(verifyInternal(m,sig,bytes(t.pk)),`sigGen self verification tcId=${t.tcId}`);counts.sigGen++;
  }
}
console.log(`sigGen ${counts.sigGen}/${counts.sigGen}`);
let positive=0,negative=0;
for(const g of load('sigVer').testGroups){
  assert.equal(g.parameterSet,'SLH-DSA-SHA2-128s');
  for(const t of g.tests){
    assert.equal(verifyInternal(internalMessage(g,t),bytes(t.signature),bytes(t.pk)),t.testPassed,`sigVer tcId=${t.tcId}`);
    t.testPassed?positive++:negative++;counts.sigVer++;
  }
}
for(const count of Object.values(counts))assert.ok(count>=5,'each official category must contain at least five cases');
assert.ok(positive>0&&negative>0,'verification requires accepted and rejected vectors');
console.log(`sigVer ${counts.sigVer}/${counts.sigVer} (valid ${positive}, invalid ${negative})`);
