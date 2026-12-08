import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { keygen,sign,verify } from '../slh-dsa.mjs';
const timings={keygen:[],sign:[],verify:[]};
for(let i=0;i<3;i++){
  const seed=new Uint8Array(randomBytes(48)),message=new Uint8Array(randomBytes(32));
  let start=performance.now();const kp=keygen(seed);timings.keygen.push(performance.now()-start);
  start=performance.now();const sig=sign(message,kp.secretKey,new Uint8Array(randomBytes(16)));timings.sign.push(performance.now()-start);
  start=performance.now();assert.ok(verify(message,sig,kp.publicKey));timings.verify.push(performance.now()-start);
  kp.secretKey.fill(0);seed.fill(0);
}
for(const [name,times] of Object.entries(timings)){
  const median=[...times].sort((a,b)=>a-b)[1];
  console.log(`${name}: median ${median.toFixed(2)} ms; runs ${times.map(t=>t.toFixed(2)).join(', ')} ms`);
  if(name==='sign')assert.ok(median<20000,'sign median must be below 20000 ms');
}
