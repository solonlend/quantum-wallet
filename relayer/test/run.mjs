import assert from 'node:assert/strict';
import * as crypto from '../crypto.mjs';
import { createHash, createECDH, createPublicKey, verify } from 'node:crypto';
import * as chain from '../chain.mjs';
import * as serviceModule from '../service.mjs';
import * as serverModule from '../server.mjs';
import { mkdtemp, writeFile, chmod, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`ok ${passed} - ${name}`); }
await test('Keccak Ethereum known answers, distinct from SHA3', () => {
  assert.equal(crypto.hex(crypto.keccak256(new Uint8Array())), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(crypto.hex(crypto.keccak256(new TextEncoder().encode('abc'))), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});
await test('ABI static transfer and dynamic bytes offsets', () => {
  assert.equal(chain.encodeCall('transfer(address,uint256)',['address','uint256'],['0x3535353535353535353535353535353535353535',123457n]),'0xa9059cbb'+ '3535353535353535353535353535353535353535'.padStart(64,'0')+'1e241'.padStart(64,'0'));
  const encoded=chain.encodeAbi(['bytes','uint256','bytes'],['0x1122',7n,'0x33']);
  assert.equal(encoded.slice(2,66), (96).toString(16).padStart(64,'0'));
  assert.equal(encoded.slice(130,194), (160).toString(16).padStart(64,'0'));
  assert.equal(chain.decodeUint('0x'+'1'.padStart(64,'0')),1n);
  assert.throws(()=>chain.encodeAbi(['uint256'],[-1n]));
});
// TEST ONLY: public, deliberately trivial fixture scalar. Never fund this key.
const fakeKey = Buffer.alloc(32); fakeKey[31] = 1;
await test('secp256k1 address and signature verified by Node independent implementation', () => {
  assert.equal(crypto.privateKeyToAddress(fakeKey), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
  const message = Buffer.from('test-only signing vector');
  const digest = createHash('sha256').update(message).digest();
  const signature = crypto.signDigest(digest, fakeKey);
  const ecdh = createECDH('secp256k1'); ecdh.setPrivateKey(fakeKey);
  const pub = ecdh.getPublicKey();
  const key = createPublicKey({key:{kty:'EC',crv:'secp256k1',x:pub.subarray(1,33).toString('base64url'),y:pub.subarray(33).toString('base64url')},format:'jwk'});
  const compact = Buffer.concat([crypto.bytes('0x'+signature.r.toString(16).padStart(64,'0')),crypto.bytes('0x'+signature.s.toString(16).padStart(64,'0'))]);
  assert.equal(verify('sha256',message,{key,dsaEncoding:'ieee-p1363'},compact),true);
  assert.deepEqual(signature,crypto.signDigest(digest,fakeKey));
  assert(signature.s <= BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0'));
});
await test('RLP Ethereum examples and EIP-155 unsigned transaction hash', () => {
  assert.equal(crypto.hex(crypto.rlpEncode([Buffer.from('cat'),Buffer.from('dog')])), '0xc88363617483646f67');
  const unsigned=crypto.rlpEncode([9n,20000000000n,21000n,'0x3535353535353535353535353535353535353535',1000000000000000000n,'0x',1n,0n,0n]);
  assert.equal(crypto.hex(crypto.keccak256(unsigned)), '0xdaf5a779ae972f972197303d7b574746c7ef83eadac0f2791ad23db92e4c8e53');
  assert.match(crypto.signLegacyTransaction({nonce:9n,gasPrice:20000000000n,gas:21000n,to:'0x3535353535353535353535353535353535353535',value:1000000000000000000n,data:'0x',chainId:1n},fakeKey),/^0xf8/);
});
const dir = await mkdtemp(join(tmpdir(),'qwallet-relayer-test-'));
const keyFile=join(dir,'test-only.key'); await writeFile(keyFile,crypto.hex(fakeKey),{mode:0o600});
await test('key-file loading enforces permissions and sender simulates before broadcast', async () => {
  assert.deepEqual(await chain.readSecretFile(keyFile),fakeKey);
  await chmod(keyFile,0o644);await assert.rejects(()=>chain.readSecretFile(keyFile),/permissions/i);await chmod(keyFile,0o600);
  const methods=[];
  const rpc={async call(method){methods.push(method);if(method==='eth_chainId')return '0x4cef52'; if(method==='eth_call')throw new Error('revert');throw new Error('Unexpected RPC');}};
  const sender=await chain.TransactionSender.create({rpc,keyFile});
  await assert.rejects(()=>sender.send({to:chain.USDC,data:'0x'}),/Simulation/);
  assert(!methods.includes('eth_sendRawTransaction'));
});
const wallet='0x1111111111111111111111111111111111111111',factory='0x2222222222222222222222222222222222222222';
const executeBody={wallet,to:chain.USDC,value:'0',data:'0x',deadline:'2000000000',sig:'0x'+'ab'.repeat(7856)};
let fixtureId=0;
async function fixture(options={}) {
  const calls=[],events=[]; let balance=100n*10n**18n,membership=true,simulationFails=false,sendFails=false;
  const rpc={async call(method,params){calls.push([method,params]);if(method==='eth_getBalance')return chain.quantity(balance);if(method==='eth_chainId')return chain.quantity(chain.ARC_CHAIN_ID);if(method==='eth_call')return params[0].data.startsWith(chain.encodeCall('isWallet(address)',['address'],[wallet]).slice(0,10))?chain.encodeAbi(['uint256'],[membership?1:0]):chain.encodeAbi(['address'],[wallet]);throw new Error('Unexpected RPC');}};
  const sender={address:crypto.privateKeyToAddress(fakeKey),async simulate(tx){calls.push(['simulate',tx]);if(simulationFails)throw new Error('sim failure');},async send(tx){calls.push(['send',tx]);if(sendFails)throw new Error('test send failure');return{txHash:'0x'+'12'.repeat(32),receipt:{status:'0x1',gasUsed:'0x5208'},gasUsed:'21000'};}};
  const stateFile=options.stateFile??join(dir,`state-${++fixtureId}.json`);
  const config={rpc,sender,factory,stateFile,logger:event=>events.push(event),...options};
  const service=await serviceModule.createRelayer(config);
  return {service,rpc,sender,calls,events,config,setBalance:v=>balance=v,setMember:v=>membership=v,setSimulation:v=>simulationFails=v,setSend:v=>sendFails=v};
}
await test('foreign wallet is refused using factory mapping before simulation or send',async()=>{
  const f=await fixture();f.setMember(false);
  await assert.rejects(()=>f.service.handle('/execute',executeBody,'a'),e=>e.code==='FOREIGN_WALLET');
  assert(f.calls.some(([m,p])=>m==='eth_call'&&p[0].to===factory));assert(!f.calls.some(([m])=>m==='send'||m==='simulate'));
});
await test('simulation failure prevents broadcasting for every mutation endpoint',async()=>{
  for(const [path,body] of [['/create',{vk:'0x'+'ab'.repeat(32)}],['/faucet',{wallet}],['/execute',executeBody]]) {
    const f=await fixture();f.setSimulation(true);
    await assert.rejects(()=>f.service.handle(path,body,'a'),e=>e.code==='SIMULATION_FAILED');
    assert(!f.calls.some(([m])=>m==='send'));
  }
});
await test('per-IP and per-wallet request limits are independent',async()=>{
  const ip=await fixture({limits:{ipRequests:1,walletRequests:50}});
  await ip.service.handle('/execute',executeBody,'a');
  await assert.rejects(()=>ip.service.handle('/execute',{...executeBody,wallet:factory},'a'),e=>e.code==='IP_LIMIT');
  const w=await fixture({limits:{ipRequests:50,walletRequests:1}});
  await w.service.handle('/execute',executeBody,'a');
  await assert.rejects(()=>w.service.handle('/execute',executeBody,'b'),e=>e.code==='WALLET_LIMIT');
});
await test('faucet cooldown survives restart and expires only after full 24 hours',async()=>{
  let clock=1800000000000;
  const f=await fixture({now:()=>clock});await f.service.handle('/faucet',{wallet},'a');
  const restarted=await serviceModule.createRelayer(f.config);
  clock+=86400000-1;
  await assert.rejects(()=>restarted.handle('/faucet',{wallet},'b'),e=>e.code==='FAUCET_COOLDOWN');
  clock++;await restarted.handle('/faucet',{wallet},'c');
  assert.equal(f.calls.filter(([m])=>m==='send').length,2);
});
await test('global daily cap is durable across restart and resets on UTC day',async()=>{
  let clock=Date.UTC(2027,0,1);
  const f=await fixture({limits:{dailyTransactions:1},now:()=>clock});
  await f.service.handle('/execute',executeBody,'a');
  const restarted=await serviceModule.createRelayer(f.config);
  await assert.rejects(()=>restarted.handle('/create',{vk:'0x'+'ab'.repeat(32)},'b'),e=>e.code==='DAILY_CAP');
  clock+=86400000;await restarted.handle('/execute',executeBody,'c');
});
await test('low relayer balance refuses create, faucet, execute before simulation',async()=>{
  const f=await fixture({limits:{minBalance:100n}});f.setBalance(99n);
  for(const [path,body] of [['/create',{vk:'0x'+'ab'.repeat(32)}],['/faucet',{wallet}],['/execute',executeBody]])await assert.rejects(()=>f.service.handle(path,body,'a'),e=>e.code==='LOW_BALANCE');
  assert(!f.calls.some(([m])=>m==='send'||m==='simulate'));
});
await test('three consecutive send failures trip breaker; restart clears it',async()=>{
  const f=await fixture();f.setSend(true);
  for(let i=0;i<3;i++)await assert.rejects(()=>f.service.handle('/execute',executeBody,'a'),e=>e.code==='SEND_FAILED');
  await assert.rejects(()=>f.service.handle('/execute',executeBody,'a'),e=>e.code==='CIRCUIT_OPEN');
  assert.equal(f.calls.filter(([m])=>m==='send').length,3);
  f.setSend(false);const restarted=await serviceModule.createRelayer(f.config);await restarted.handle('/execute',executeBody,'b');
});
await test('a confirmed successful transaction resets consecutive failure count',async()=>{
  const f=await fixture();f.setSend(true);
  for(let i=0;i<2;i++)await assert.rejects(()=>f.service.handle('/execute',executeBody,'a'));
  f.setSend(false);await f.service.handle('/execute',executeBody,'a');f.setSend(true);
  for(let i=0;i<2;i++)await assert.rejects(()=>f.service.handle('/execute',executeBody,'a'),e=>e.code==='SEND_FAILED');
  f.setSend(false);await f.service.handle('/execute',executeBody,'a');
});
await test('HTTP health publishes safe configuration and rejects malformed/oversized input',async()=>{
  const f=await fixture();const server=await serverModule.startServer({service:f.service,port:0});
  const url=`http://127.0.0.1:${server.address().port}`;
  try {
    const health=await (await fetch(url+'/health')).json();assert.equal(health.factory,factory);assert.equal(health.chainId,chain.ARC_CHAIN_ID);assert.equal(health.usdc,chain.USDC);
    assert.equal((await fetch(url+'/execute',{method:'POST',headers:{'content-type':'application/json'},body:'{'})).status,400);
    assert.equal((await fetch(url+'/execute',{method:'POST',headers:{'content-type':'application/json'},body:' '.repeat(66000)})).status,413);
    const response=await fetch(url+'/execute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(executeBody)});
    assert.equal(response.status,200);assert.equal((await response.json()).wallet,wallet);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
await test('logs, HTTP errors, and actual child process arguments never contain test key',async()=>{
  const f=await fixture();f.sender.send=async()=>{throw new Error(crypto.hex(fakeKey));};
  const server=await serverModule.startServer({service:f.service,port:0});
  try {
    const response=await fetch(`http://127.0.0.1:${server.address().port}/execute`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(executeBody)});
    const text=await response.text();assert.equal(response.status,502);
    assert(!text.includes(fakeKey.toString('hex')));assert(!JSON.stringify(f.events).includes(fakeKey.toString('hex')));
    const child=spawn(process.execPath,['relayer/test/key-child.mjs',keyFile],{stdio:['ignore','pipe','pipe','ipc']});
    let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
    try {
      await Promise.race([once(child,'message'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Child timeout')),3000).unref())]);
      const args=await promisify(execFile)('ps',['-p',String(child.pid),'-o','command='],{timeout:3000});
      assert(!args.stdout.includes(fakeKey.toString('hex')));assert(!logs.includes(fakeKey.toString('hex')));
    } finally {const exited=once(child,'exit');child.kill();await exited;}
  } finally {await new Promise(resolve=>server.close(resolve));}
});
await test('concurrent faucet requests reserve once and send only once',async()=>{
  const f=await fixture();const results=await Promise.allSettled([f.service.handle('/faucet',{wallet},'a'),f.service.handle('/faucet',{wallet},'b')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'FAUCET_COOLDOWN');
  assert.equal(f.calls.filter(([m])=>m==='send').length,1);
});
await test('ambiguous faucet send failure keeps durable reservation',async()=>{
  const f=await fixture();f.setSend(true);await assert.rejects(()=>f.service.handle('/faucet',{wallet},'a'));
  const restarted=await serviceModule.createRelayer(f.config);await assert.rejects(()=>restarted.handle('/faucet',{wallet},'b'),e=>e.code==='FAUCET_COOLDOWN');
});
await test('sender serializes nonce allocation and enforces testnet chain before write',async()=>{
  let next=0,active=0,maximum=0;const methods=[],raws=[];
  const rpc={async call(method,params){methods.push(method);
    if(method==='eth_chainId')return chain.quantity(chain.ARC_CHAIN_ID);
    if(method==='eth_call')return '0x';if(method==='eth_estimateGas')return '0x5208';if(method==='eth_gasPrice')return '0x1';
    if(method==='eth_getTransactionCount'){active++;maximum=Math.max(maximum,active);return chain.quantity(next);}
    if(method==='eth_sendRawTransaction'){raws.push(params[0]);await new Promise(resolve=>setTimeout(resolve,10));next++;active--;return '0x'+next.toString(16).padStart(64,'0');}
    if(method==='eth_getTransactionReceipt')return {status:'0x1',gasUsed:'0x5208'};throw new Error('Unexpected RPC');}};
  const sender=await chain.TransactionSender.create({rpc,keyFile});
  await Promise.all([sender.send({to:wallet,data:'0x'}),sender.send({to:wallet,data:'0x'})]);
  assert.equal(maximum,1);assert.equal(new Set(raws).size,2);assert.equal(methods.filter(m=>m==='eth_call').length,2);
  rpc.call=async()=> '0x13b2';await assert.rejects(()=>sender.send({to:wallet}),/Wrong chain/);
});
await test('corrupted accounting state fails closed instead of resetting faucet history',async()=>{
  const stateFile=join(dir,'corrupt.json');await writeFile(stateFile,'{"day":"2027-01-01","count":-1,"faucets":{}}');
  await assert.rejects(()=>fixture({stateFile}),/state/);
});
function lossyNode({lostFirst=true,minedVisible=true}={}) {
  // A node that mines the first submission but loses its reply, then reports "nonce too low" for the same bytes.
  const raws=[],mined=new Set();let count=0;
  const rpc={async call(method,params){
    if(method==='eth_chainId')return chain.quantity(chain.ARC_CHAIN_ID);
    if(method==='eth_call')return '0x';if(method==='eth_estimateGas')return '0x5208';if(method==='eth_gasPrice')return '0x1';
    if(method==='eth_getTransactionCount')return chain.quantity(count);
    if(method==='eth_sendRawTransaction'){
      raws.push(params[0]);const hash=crypto.hex(crypto.keccak256(crypto.bytes(params[0])));
      if(raws.length===1&&lostFirst){mined.add(hash);throw new Error('fetch failed');}
      if(raws.length===1){count++;throw new Error('nonce too low');}
      if(mined.has(hash))throw new Error('nonce too low');
      mined.add(hash);count++;return hash;}
    if(method==='eth_getTransactionReceipt')return minedVisible&&mined.has(params[0])?{status:'0x1',gasUsed:'0x5208'}:null;
    throw new Error('Unexpected RPC');}};
  return {rpc,raws,mined};
}
await test('a lost reply followed by "nonce too low" settles on the original transaction instead of paying twice',async()=>{
  const node=lossyNode();const sender=await chain.TransactionSender.create({rpc:node.rpc,keyFile,lookupDelayMs:1});
  const result=await sender.send({to:wallet,data:'0x'});
  assert.equal(new Set(node.raws).size,1);assert.equal(node.mined.size,1);
  assert.equal(result.txHash,crypto.hex(crypto.keccak256(crypto.bytes(node.raws[0]))));
});
await test('a receipt found while settling a lost reply is used as the result, not fetched again',async()=>{
  const node=lossyNode();let reads=0;const inner=node.rpc.call;
  node.rpc.call=async(method,params)=>{if(method==='eth_getTransactionReceipt'&&++reads>1)throw new Error('fetch failed');return inner(method,params);};
  const sender=await chain.TransactionSender.create({rpc:node.rpc,keyFile,lookupDelayMs:1});
  const result=await sender.send({to:wallet,data:'0x'});
  assert.equal(reads,1);assert.equal(result.gasUsed,'21000');assert.equal(new Set(node.raws).size,1);
});
await test('a located transaction that reverted is reported as reverted',async()=>{
  const node=lossyNode();const inner=node.rpc.call;
  node.rpc.call=async(method,params)=>{const value=await inner(method,params);return method==='eth_getTransactionReceipt'&&value?{...value,status:'0x0'}:value;};
  const sender=await chain.TransactionSender.create({rpc:node.rpc,keyFile,lookupDelayMs:1});
  await assert.rejects(()=>sender.send({to:wallet,data:'0x'}),/reverted/i);assert.equal(new Set(node.raws).size,1);
});
await test('an unconfirmed outcome is reported as unknown and never resubmitted with a new nonce',async()=>{
  const node=lossyNode({minedVisible:false});const sender=await chain.TransactionSender.create({rpc:node.rpc,keyFile,lookupDelayMs:1});
  await assert.rejects(()=>sender.send({to:wallet,data:'0x'}),/outcome unknown/i);
  assert.equal(new Set(node.raws).size,1);
});
await test('a stale pending count on the first attempt still advances the nonce',async()=>{
  const node=lossyNode({lostFirst:false});const sender=await chain.TransactionSender.create({rpc:node.rpc,keyFile,lookupDelayMs:1});
  const result=await sender.send({to:wallet,data:'0x'});
  assert.equal(new Set(node.raws).size,2);assert.equal(node.mined.size,1);assert.match(result.txHash,/^0x[0-9a-f]{64}$/);
});
await test('per-IP limit is enforced on arrival, before requests wait in the queue',async()=>{
  const f=await fixture({limits:{ipRequests:30,walletRequests:1000,maxQueue:100}});
  const results=await Promise.allSettled(Array.from({length:61},()=>f.service.handle('/execute',executeBody,'a')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,30);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='IP_LIMIT').length,31);
  assert.equal(f.calls.filter(([m])=>m==='send').length,30);
});
await test('the waiting queue is bounded across clients',async()=>{
  const f=await fixture({limits:{ipRequests:1000,walletRequests:1000,maxQueue:5}});
  const results=await Promise.allSettled(Array.from({length:12},(_,i)=>f.service.handle('/execute',executeBody,'ip'+i)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,5);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='BUSY'&&r.reason.status===503).length,7);
  await f.service.handle('/execute',executeBody,'later');
});
await test('health reports the faucet amount actually paid',async()=>{
  const f=await fixture({limits:{faucetAmount:200000n}});
  assert.equal(f.service.health().limits.faucetAmount,'200000');
});
console.log(`relayer: ${passed}/${passed} cases passed`);
