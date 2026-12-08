import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { RpcClient, TransactionSender } from '../relayer/chain.mjs';
import { createRelayer } from '../relayer/service.mjs';
export async function loadService() {
  const deployment=JSON.parse(await readFile(new URL('../deployments/testnet.json',import.meta.url),'utf8'));
  if(deployment.chainId!==5042002)throw new Error('Only Arc testnet is allowed');
  const rpc=new RpcClient();
  const sender=await TransactionSender.create({rpc,keyFile:path.join(homedir(),'.config/solon-qwallet/relayer.key')});
  await sender.assertChain();
  return createRelayer({rpc,sender,factory:deployment.factory,stateFile:path.join(homedir(),'.config/solon-qwallet/demo-state.json')});
}
