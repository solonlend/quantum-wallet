import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createRelayer } from '../../relayer/service.mjs';
import { startServer } from '../../relayer/server.mjs';
import { startWebServer } from '../server.mjs';
const service=await createRelayer({rpc:{call:async()=> '0x1000000000000000000'},sender:{address:'0x'+'12'.repeat(20)},factory:'0x'+'34'.repeat(20),stateFile:path.join(os.tmpdir(),'qwallet-no-write-ip-test.json'),limits:{ipRequests:1}});
const relay=await startServer({service,port:0});
const web=await startWebServer({service,host:'::',port:0,relayerUrl:`http://127.0.0.1:${relay.address().port}`});
try {
  for(const host of ['127.0.0.1','[::1]']){
    const response=await fetch(`http://${host}:${web.address().port}/api/faucet`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    assert.equal(response.status,400,'Distinct client IPs must not share rate limits');
  }
  const repeated=await fetch(`http://127.0.0.1:${web.address().port}/api/faucet`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.equal(repeated.status,429,'Same client IP must still be limited');
  console.log('Web preserves per-client IP limits');
}finally{await new Promise(resolve=>web.close(resolve));await new Promise(resolve=>relay.close(resolve));}
