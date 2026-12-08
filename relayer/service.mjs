import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { bytes } from './crypto.mjs';
import { address, quantity, encodeCall, decodeUint, decodeAddress, ARC_CHAIN_ID, USDC } from './chain.mjs';
export class PolicyError extends Error { constructor(code,message,status=400,retryAfter){super(message);this.code=code;this.status=status;this.retryAfter=retryAfter;} }
const fail=(code,message,status=400,retryAfter)=>{throw new PolicyError(code,message,status,retryAfter);};
const requireBytes=(value,length)=>{const data=bytes(value);if(length!==undefined&&data.length!==length)throw new Error('Wrong byte length');return value.toLowerCase();};
function uint(value){if(typeof value!=='string'||!/^\d+$/.test(value)||BigInt(value)>=1n<<256n)throw new Error('Invalid integer');return BigInt(value);}
export async function createRelayer({rpc,sender,factory,stateFile,limits={},now=Date.now,logger=()=>{}}) {
  factory=address(factory);
  const config={ipRequests:30,walletRequests:10,windowMs:60000,dailyTransactions:500,minBalance:100000000000000000n,faucetAmount:200000n,maxQueue:20,...limits};
  if(!stateFile)throw new Error('A durable state file is required');
  let state={day:'',count:0,faucets:{}};
  try {
    state=JSON.parse(await readFile(stateFile,'utf8'));
    if(typeof state.day!=='string'||!Number.isSafeInteger(state.count)||state.count<0||!state.faucets||typeof state.faucets!=='object'||Array.isArray(state.faucets))throw new Error('Invalid state');
    for(const [key,value] of Object.entries(state.faucets))if(address(key)!==key||!Number.isSafeInteger(value)||value<0)throw new Error('Invalid state');
  } catch(error) {if(error.code!=='ENOENT')throw new Error('Invalid or unreadable relayer state; refusing to start');}
  async function save() {
    await mkdir(dirname(stateFile),{recursive:true,mode:0o700});
    await writeFile(stateFile+'.tmp',JSON.stringify(state),{mode:0o600,flush:true});
    await rename(stateFile+'.tmp',stateFile);
  }
  const ips=new Map(),wallets=new Map();
  let consecutiveFailures=0;
  function rate(map,key,maximum,code) {
    const time=now();for(const [id,entry] of map)if(time-entry.start>=config.windowMs)map.delete(id);
    let entry=map.get(key);if(!entry){entry={start:time,count:0};map.set(key,entry);}
    if(entry.count>=maximum)fail(code,'Request rate limit reached',429,Math.ceil((entry.start+config.windowMs-time)/1000));
    entry.count++;
  }
  async function processRequest(path,body,ip) {
    if(consecutiveFailures>=3)fail('CIRCUIT_OPEN','Relayer paused after repeated send failures; operator restart required',503);
    let balance;
    try{balance=BigInt(await rpc.call('eth_getBalance',[sender.address,'pending']));}catch{fail('RPC_UNAVAILABLE','Relayer balance could not be checked',503);}
    if(balance<BigInt(config.minBalance))fail('LOW_BALANCE','Relayer needs test USDC before accepting transactions',503);
    let wallet,tx;
    try {
      if(!body||typeof body!=='object'||Array.isArray(body))throw new Error();
      if(path==='/create') {
        const vk=requireBytes(body.vk,32);
        wallet=decodeAddress(await rpc.call('eth_call',[{to:factory,data:encodeCall('predict(bytes)',['bytes'],[vk])},'latest']));
        tx={to:factory,data:encodeCall('createWallet(bytes)',['bytes'],[vk]),value:'0x0'};
      } else if(path==='/faucet') {wallet=address(body.wallet);tx={to:USDC,data:encodeCall('transfer(address,uint256)',['address','uint256'],[wallet,config.faucetAmount]),value:'0x0'};}
      else if(path==='/execute') {
        wallet=address(body.wallet);
        tx={to:wallet,value:'0x0',data:encodeCall('execute(address,uint256,bytes,uint256,bytes)',['address','uint256','bytes','uint256','bytes'],[address(body.to),uint(body.value),requireBytes(body.data),uint(body.deadline),requireBytes(body.sig,7856)])};
      } else fail('NOT_FOUND','Unknown endpoint',404);
    } catch(error) {if(error instanceof PolicyError)throw error;fail('INVALID_REQUEST','Invalid request fields');}
    rate(wallets,wallet,config.walletRequests,'WALLET_LIMIT');
    const time=now(),day=new Date(time).toISOString().slice(0,10);
    if(state.day!==day){state.day=day;state.count=0;}
    if(state.count>=config.dailyTransactions)fail('DAILY_CAP','Relayer daily transaction cap reached',429);
    if(path==='/faucet'&&Object.hasOwn(state.faucets,wallet)&&time-state.faucets[wallet]<86400000)fail('FAUCET_COOLDOWN','This wallet can receive test USDC once per 24 hours',429,Math.ceil((state.faucets[wallet]+86400000-time)/1000));
    if(path!=='/create') {
      let member=false;
      try{member=decodeUint(await rpc.call('eth_call',[{to:factory,data:encodeCall('isWallet(address)',['address'],[wallet])},'latest']))===1n;}
      catch{fail('RPC_UNAVAILABLE','Wallet membership could not be checked',503);}
      if(!member)fail('FOREIGN_WALLET','Wallet was not created by this factory',403);
    }
    try{await sender.simulate(tx);}catch{fail('SIMULATION_FAILED','Transaction simulation failed; nothing was sent',422);}
    // Reserve before broadcast: uncertain RPC outcomes must never grant a second drip.
    state.count++;if(path==='/faucet')state.faucets[wallet]=time;
    try{await save();}catch{fail('STATE_UNAVAILABLE','Accounting state could not be persisted; nothing was sent',503);}
    try {
      const result=await sender.send(tx);consecutiveFailures=0;
      logger({event:'transaction_confirmed',path,wallet,txHash:result.txHash});return {...result,wallet};
    } catch {
      consecutiveFailures++;logger({event:'transaction_failed',path,consecutiveFailures});
      fail('SEND_FAILED','Transaction send or confirmation failed; check wallet before retrying',502);
    }
  }
  let queue=Promise.resolve(),waiting=0;
  // Admission happens on arrival. Counting only when a request reaches the front of the queue would let
  // one client park an unlimited backlog in front of everyone else while its window quietly resets.
  function admit(ip) {
    if(consecutiveFailures>=3)fail('CIRCUIT_OPEN','Relayer paused after repeated send failures; operator restart required',503);
    rate(ips,ip,config.ipRequests,'IP_LIMIT');
    if(waiting>=config.maxQueue)fail('BUSY','The relayer is busy. Try again shortly.',503,5);
  }
  return {
    health(){return {ok:consecutiveFailures<3,chainId:ARC_CHAIN_ID,factory,relayer:sender.address,usdc:USDC,rpcUrl:'https://rpc.testnet.arc.io',explorerUrl:'https://testnet.arcscan.app',circuitOpen:consecutiveFailures>=3,limits:{...config,minBalance:config.minBalance.toString(),faucetAmount:config.faucetAmount.toString(),faucetCooldownSeconds:86400}};},
    handle(path,body,ip){
      try{admit(ip);}catch(error){return Promise.reject(error);}
      waiting++;
      const task=queue.then(()=>processRequest(path,body,ip)).finally(()=>{waiting--;});queue=task.catch(()=>{});return task;
    }
  };
}
