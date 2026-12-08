import { readFile, stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
import { bytes, hex, keccak256, privateKeyToAddress, signLegacyTransaction } from './crypto.mjs';
export const ARC_CHAIN_ID = 5042002;
export const USDC = '0x3600000000000000000000000000000000000000';
export const address = value => { if(typeof value!=='string'||!/^0x[0-9a-fA-F]{40}$/.test(value))throw new Error('Invalid address');return value.toLowerCase(); };
export const quantity = value => { const n=BigInt(value);if(n<0n)throw new Error('Invalid quantity');return '0x'+n.toString(16); };
const word = value => { const n=BigInt(value);if(n<0n||n>=1n<<256n)throw new Error('Invalid uint256');return n.toString(16).padStart(64,'0'); };
export function encodeAbi(types,values) {
  if(types.length!==values.length)throw new Error('ABI arity mismatch');
  const head=[],tail=[];let offset=types.length*32;
  for(let i=0;i<types.length;i++) {
    const type=types[i],v=values[i];
    if(type==='bytes') { const b=bytes(v),s=b.toString('hex'); const part=word(b.length)+s.padEnd(Math.ceil(b.length/32)*64,'0');head.push(word(offset));tail.push(part);offset+=part.length/2; }
    else if(type==='address')head.push(address(v).slice(2).padStart(64,'0'));
    else if(type==='uint256')head.push(word(v));
    else if(type==='bytes32'){const b=bytes(v);if(b.length!==32)throw new Error('Invalid bytes32');head.push(b.toString('hex'));}
    else throw new Error('Unsupported ABI type');
  }
  return '0x'+head.join('')+tail.join('');
}
export function encodeCall(signature,types,values) { return hex(keccak256(Buffer.from(signature)).subarray(0,4))+encodeAbi(types,values).slice(2); }
export function decodeUint(value) { if(bytes(value).length!==32)throw new Error('Invalid uint256 result');return BigInt(value); }
export function decodeAddress(value) { if(bytes(value).length!==32||!/^0x0{24}/i.test(value))throw new Error('Invalid address result');return address('0x'+value.slice(-40)); }

export async function readSecretFile(path) {
  const actual=await realpath(path), repo=resolve(fileURLToPath(new URL('..',import.meta.url)));
  if(actual===repo||actual.startsWith(repo+sep))throw new Error('Signing key must be outside repository');
  const info=await stat(actual);
  if(!info.isFile()||(info.mode&0o777)!==0o600||info.uid!==process.getuid())throw new Error('Signing key permissions must be owner-only 600');
  const value=(await readFile(actual,'utf8')).trim();
  if(!/^(?:0x)?[0-9a-fA-F]{64}$/.test(value))throw new Error('Invalid signing key file');
  const secret=bytes(value.startsWith('0x')?value:'0x'+value);privateKeyToAddress(secret);return secret;
}
export class RpcClient {
  constructor(url='https://rpc.testnet.arc.io',{timeoutMs=20000}={}) {this.url=url;this.timeoutMs=timeoutMs;this.id=0;}
  async call(method,params=[]) {
    try {
      const response=await fetch(this.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:++this.id,method,params}),signal:AbortSignal.timeout(this.timeoutMs)});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);const payload=await response.json();
      if(payload.error)throw new Error(String(payload.error.message||'rpc error').slice(0,160));
      if(!Object.hasOwn(payload,'result'))throw new Error('no result');return payload.result;
    } catch(error) { throw new Error(`RPC ${method} failed: ${String(error?.message||error).slice(0,160)}`); }
  }
}
export class TransactionSender {
  #secret; #queue=Promise.resolve(); #next;
  constructor({rpc,secret,chainId=ARC_CHAIN_ID,maxGas=10000000n,maxGasPrice=1000000000000n,receiptTimeoutMs=120000,lookupDelayMs=500}) {
    if(Number(chainId)!==ARC_CHAIN_ID)throw new Error('Only Arc testnet writes are permitted');
    this.rpc=rpc;this.#secret=bytes(secret);this.address=privateKeyToAddress(secret);this.chainId=chainId;
    this.maxGas=BigInt(maxGas);this.maxGasPrice=BigInt(maxGasPrice);this.receiptTimeoutMs=receiptTimeoutMs;this.lookupDelayMs=lookupDelayMs;
  }
  static async create(options) { const secret=await readSecretFile(options.keyFile);try{return new TransactionSender({...options,secret});}finally{secret.fill(0);} }
  async assertChain() { if(BigInt(await this.rpc.call('eth_chainId'))!==BigInt(this.chainId))throw new Error('Wrong chain'); }
  async simulate(tx) {
    await this.assertChain();
    try{return await this.rpc.call('eth_call',[{...tx,from:this.address,value:quantity(tx.value??0)},'pending']);}
    catch{throw new Error('Simulation reverted or unavailable');}
  }
  send(tx) {
    const result=this.#queue.then(()=>this.#send(tx));this.#queue=result.catch(()=>{});return result;
  }
  async #send(tx) {
    await this.simulate(tx);
    const request={...tx,from:this.address,value:quantity(tx.value??0)};
    const estimated=BigInt(await this.rpc.call('eth_estimateGas',[request]));
    const gas=(estimated*120n+99n)/100n,gasPrice=BigInt(await this.rpc.call('eth_gasPrice'));
    if(gas>this.maxGas||gasPrice>this.maxGasPrice)throw new Error('Transaction cost exceeds configured cap');
    // The public RPC is load-balanced. Some backends answer eth_sendRawTransaction with
    // "method not supported", and a pending count can lag a transaction this process just confirmed.
    // Re-submit the identical signed transaction on transport-level refusals (same nonce, so it can
    // never double-spend or leave a gap). A lost reply does not mean a lost transaction: once a
    // submission's outcome is uncertain, "nonce too low" is settled by looking that transaction up,
    // never by signing the same payment again under a new nonce.
    const pending=async()=>BigInt(await this.rpc.call('eth_getTransactionCount',[this.address,'pending']));
    let nonce=await pending();if(this.#next!==undefined&&this.#next>nonce)nonce=this.#next;
    let txHash,located;const uncertain=new Set();
    for(let attempt=0;;attempt++) {
      const raw=signLegacyTransaction({...request,nonce,gas,gasPrice,chainId:this.chainId},this.#secret);
      const rawHash=hex(keccak256(bytes(raw)));
      try{txHash=await this.rpc.call('eth_sendRawTransaction',[raw]);break;}
      catch(error) {
        const reason=String(error?.message);
        if(/already known|known transaction/i.test(reason)){txHash=rawHash;break;}
        if(/nonce too low/i.test(reason)&&uncertain.size) {
          const found=await this.#locate(uncertain);
          if(!found)throw new Error('Transaction outcome unknown; not resubmitted');
          txHash=found.hash;located=found.receipt;break;
        }
        if(attempt>=5)throw new Error('Transaction could not be submitted');
        if(/nonce too low/i.test(reason)){const fresh=await pending();nonce=fresh>nonce?fresh:nonce+1n;continue;}
        if(!/method not supported|HTTP (?:429|5\d\d)|fetch failed|aborted|timeout|no result/i.test(reason))throw new Error('Transaction was rejected by the node');
        uncertain.add(rawHash);
        await new Promise(resolve=>setTimeout(resolve,Math.min(400,this.lookupDelayMs)*(attempt+1)));
      }
    }
    if(!/^0x[0-9a-fA-F]{64}$/.test(txHash))throw new Error('Invalid transaction result');
    // A receipt already in hand is the result; asking again could turn a confirmed payment into a reported failure.
    if(located&&BigInt(located.status)!==1n)throw new Error('Transaction reverted');
    const receipt=located??await this.wait(txHash);
    this.#next=nonce+1n;
    return {txHash,receipt,gasUsed:BigInt(receipt.gasUsed).toString()};
  }
  // Which of these submissions, if any, did the chain include? Load-balanced backends can lag, so ask a few times.
  async #locate(hashes) {
    for(let round=0;round<8;round++) {
      for(const hash of hashes) {
        try{const receipt=await this.rpc.call('eth_getTransactionReceipt',[hash]);if(receipt)return {hash,receipt};}catch{}
      }
      await new Promise(resolve=>setTimeout(resolve,this.lookupDelayMs));
    }
    return undefined;
  }
  async wait(txHash) {
    const until=Date.now()+this.receiptTimeoutMs;
    while(Date.now()<until) {
      const receipt=await this.rpc.call('eth_getTransactionReceipt',[txHash]);
      if(receipt){if(BigInt(receipt.status)!==1n)throw new Error('Transaction reverted');return receipt;}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw new Error('Transaction confirmation timed out; check transaction before retrying');
  }
}
