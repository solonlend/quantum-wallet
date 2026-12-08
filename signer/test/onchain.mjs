import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { keygen,sign } from '../slh-dsa.mjs';

// keccak256('verifySlhDsaSha2128s(bytes,bytes,bytes)')[0:4].
const selector='bf4db8ba',precompile='0x1800000000000000000000000000000000000004';
const word=n=>BigInt(n).toString(16).padStart(64,'0');
function encodeCall(pk,message,sig){
  const parts=[pk,message,sig].map(b=>word(b.length)+Buffer.from(b).toString('hex').padEnd(Math.ceil(b.length/32)*64,'0'));
  let offset=96;const head=parts.map(p=>{const out=word(offset);offset+=p.length/2;return out;}).join('');
  return '0x'+selector+head+parts.join('');
}
async function rpc(url,method,params){
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(30000)});
  assert.ok(response.ok,`${url} HTTP status ${response.status}`);
  const result=await response.json();assert.ok(!result.error,`${method} RPC failed`);return result.result;
}
const kp=keygen(new Uint8Array(randomBytes(48))),message=new Uint8Array(randomBytes(32));
const signature=sign(message,kp.secretKey,new Uint8Array(randomBytes(16)));kp.secretKey.fill(0);
const changed=signature.slice();changed[97]^=1;
for(const [name,url,chainId] of [['testnet','https://rpc.testnet.arc.io',5042002],['mainnet','https://rpc.mainnet.arc.io',5042]]){
  if(name==='testnet')assert.equal(Number(BigInt(await rpc(url,'eth_chainId',[]))),chainId,`${name} chain id mismatch`);
  const call=sig=>rpc(url,'eth_call',[{to:precompile,data:encodeCall(kp.publicKey,message,sig)},'latest']);
  assert.equal(await call(signature),'0x'+word(1),`${name} rejected valid signature`);
  assert.equal(await call(changed),'0x'+word(0),`${name} accepted changed signature`);
  console.log(`${name}: valid true; changed signature false (read-only eth_call)`);
}
