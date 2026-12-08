import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { RpcClient, TransactionSender } from './chain.mjs';
import { createRelayer, PolicyError } from './service.mjs';

export async function startServer({service,host='127.0.0.1',port=8787}) {
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');
    res.setHeader('access-control-allow-origin','*');res.setHeader('access-control-allow-methods','GET, POST, OPTIONS');res.setHeader('access-control-allow-headers','Content-Type');
    const reply=(status,value)=>{res.writeHead(status);res.end(JSON.stringify(value));};
    try {
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      if(req.method==='GET'&&(req.url==='/health'||req.url==='/config')){reply(200,await service.health());return;}
      if(req.method!=='POST'||!['/create','/execute','/faucet'].includes(req.url)){reply(404,{error:'NOT_FOUND',message:'Unknown endpoint'});return;}
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){reply(415,{error:'CONTENT_TYPE',message:'Expected application/json'});return;}
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>65536){reply(413,{error:'TOO_LARGE',message:'Request body too large'});return;}chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{reply(400,{error:'INVALID_JSON',message:'Invalid JSON body'});return;}
      // Ignore forwarded headers: only the direct peer controls this rate-limit identity.
      reply(200,await service.handle(req.url,body,req.socket.remoteAddress??'unknown'));
    } catch(error) {
      if(error instanceof PolicyError){if(error.retryAfter)res.setHeader('retry-after',String(error.retryAfter));reply(error.status,{error:error.code,message:error.message,...(error.retryAfter?{retryAfter:error.retryAfter}:{})});}
      else reply(503,{error:'UNAVAILABLE',message:'Relayer temporarily unavailable'});
    }
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  return server;
}

async function main() {
  const rpc=new RpcClient(process.env.RPC_URL??'https://rpc.testnet.arc.io');
  const sender=await TransactionSender.create({rpc,keyFile:process.env.RELAYER_KEY_FILE??join(homedir(),'.config/solon-qwallet/relayer.key')});
  await sender.assertChain();
  const service=await createRelayer({rpc,sender,factory:process.env.FACTORY_ADDRESS,stateFile:process.env.RELAYER_STATE_FILE??join(homedir(),'.config/solon-qwallet/state.json'),logger:event=>console.log(JSON.stringify(event))});
  const server=await startServer({service,host:process.env.HOST??'127.0.0.1',port:Number(process.env.PORT??8787)});
  console.log(JSON.stringify({event:'relayer_started',port:server.address().port,address:sender.address}));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Relayer startup failed; verify configuration, key permissions, state and testnet RPC');process.exitCode=1;});
