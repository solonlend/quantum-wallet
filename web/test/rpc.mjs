import assert from 'node:assert/strict';
import { api } from '../rpc.mjs';
const original=globalThis.fetch;
try {
  globalThis.fetch=async()=>new Response(JSON.stringify({error:'FAUCET_COOLDOWN',message:'This wallet can receive test USDC once per 24 hours',retryAfter:3600}),{status:429});
  await assert.rejects(api('faucet',{wallet:'test'}),/once per 24 hours.*3600/);
  console.log('Readable relayer errors passed');
}finally{globalThis.fetch=original;}
