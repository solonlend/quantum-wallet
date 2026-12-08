import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startWebServer } from '../server.mjs';
import { RpcClient, TransactionSender, decodeUint, encodeCall, USDC } from '../../relayer/chain.mjs';
import { createRelayer } from '../../relayer/service.mjs';
import { assertExplainers } from './explainers.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href:'playwright');
const deployment=JSON.parse(await readFile(path.join(root,'deployments/testnet.json'),'utf8'));
assert.equal(deployment.chainId,5042002);
const rpc=new RpcClient();
const sender=await TransactionSender.create({rpc,keyFile:path.join(homedir(),'.config/solon-qwallet/relayer.key')});
assert(BigInt(await rpc.call('eth_getBalance',[sender.address,'latest']))>0n,'Waiting for testnet funds');
const service=await createRelayer({rpc,sender,factory:deployment.factory,stateFile:path.join(homedir(),'.config/solon-qwallet/demo-state.json')});
const server=await startWebServer({port:0,service});
const browser=await chromium.launch({executablePath:path.join(path.parse(homedir()).root,'Applications','Google Chrome.app','Contents','MacOS','Google Chrome'),headless:true});
const shots=path.join(root,'web/test/shots');await mkdir(shots,{recursive:true});
try {
  const origin=`http://127.0.0.1:${server.address().port}`;
  // The standalone visual probe and full transaction test share every v2 assertion.
  // Full acceptance never skips these checks or replaces the v1 wallet journey.
  await assertExplainers({browser,origin});
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
  const page=await context.newPage();page.setDefaultTimeout(180000);
  const failures=[];page.on('pageerror',e=>failures.push(e.message));
  await page.goto(origin);await page.screenshot({path:path.join(shots,'desktop-start.png'),fullPage:true});
  // First screen: one click runs the attack on both demo wallets; both checks are real calls to Arc testnet.
  await page.getByRole('button',{name:'Attack both wallets',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#duel-stage').dataset.state==='done');
  assert.equal(await page.locator('#duel-n').textContent(),'0');assert.equal(await page.locator('#duel-q').textContent(),'100');
  assert.equal(await page.locator('#duel-stage [data-row]:not([hidden])').count(),6);
  assert.equal(await page.locator('[data-side="n"]').getAttribute('data-result'),'lost');assert.equal(await page.locator('[data-side="q"]').getAttribute('data-result'),'safe');
  assert.match(await page.locator('#duel-note').textContent(),/simulated/);
  await page.screenshot({path:path.join(shots,'desktop-duel.png'),fullPage:true});
  await page.getByRole('button',{name:'Create wallet',exact:true}).click();
  await page.locator('#wallet-home').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#activity').textContent.includes('Wallet ready'));
  const address=(await page.locator('#wallet-address').textContent()).trim();assert.match(address,/^0x[0-9a-f]{40}$/i);
  await page.screenshot({path:path.join(shots,'desktop-wallet.png'),fullPage:true});
  const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'Export key file',exact:true}).click();const backup=await downloaded;
  const backupPath=await backup.path(); // Browser's temporary directory; never print or commit backup contents.
  await page.getByRole('button',{name:'Get 0.2 test USDC',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#activity').textContent.includes('Test USDC received'));
  assert.equal(await page.locator('#balance').textContent(),'0.200000');
  // Prefilled demo transfer, then a forged signature must be rejected by the real verifier and move nothing.
  assert.match(await page.locator('#recipient').inputValue(),/^0x[0-9a-f]{40}$/i);assert.equal(await page.locator('#amount').inputValue(),'0.05');
  await page.getByRole('button',{name:'Run the quantum theft',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#activity').textContent.includes('yours refused the thief'));
  assert.equal(await page.locator('#theft-board [data-tile][data-shown]').count(),6);
  assert.match(await page.locator('[data-tile="c1"]').innerText(),/^Simulated/);assert.match(await page.locator('[data-tile="c3"]').innerText(),/checks the signature: valid/);
  assert.match(await page.locator('[data-tile="y3"]').innerText(),/no match\. Refused\. Your balance is still 0\.200000 USDC/);
  assert.equal(await page.locator('#balance').textContent(),'0.200000');
  assert.equal(decodeUint(await rpc.call('eth_call',[{to:address,data:encodeCall('nonce()',[],[])},'latest'])),0n);
  await page.screenshot({path:path.join(shots,'desktop-forgery.png'),fullPage:true});
  const recipient='0x'+randomBytes(20).toString('hex');
  const balance=async who=>decodeUint(await rpc.call('eth_call',[{to:USDC,data:encodeCall('balanceOf(address)',['address'],[who])},'latest']));
  const before=await balance(recipient);
  await page.locator('details.advanced summary').click();
  await page.locator('#recipient').fill(recipient);await page.locator('#amount').fill('0.123457');
  await page.getByRole('button',{name:'Send as you',exact:true}).click();await page.locator('#receipt').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#activity').textContent.includes('Transfer confirmed'));
  const txLink=await page.locator('#tx-link').getAttribute('href');assert.match(txLink,/^https:\/\/testnet\.arcscan\.app\/tx\/0x[0-9a-f]{64}$/i);
  assert.equal(await balance(recipient)-before,123457n);
  assert.equal(decodeUint(await rpc.call('eth_call',[{to:address,data:encodeCall('nonce()',[],[])},'latest'])),1n);
  assert(!/vault/i.test(await page.locator('body').innerText()));
  await page.screenshot({path:path.join(shots,'desktop-receipt.png'),fullPage:true});
  await page.reload();await page.waitForFunction(()=>document.querySelector('#activity').textContent.includes('Wallet ready'));
  assert.equal((await page.locator('#wallet-address').textContent()).trim(),address);
  const narrow=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});const mobile=await narrow.newPage();mobile.setDefaultTimeout(180000);
  await mobile.goto(origin);await mobile.screenshot({path:path.join(shots,'narrow-start.png'),fullPage:true});
  await mobile.locator('#import').setInputFiles(backupPath);
  await mobile.waitForFunction(()=>document.querySelector('#activity').textContent.includes('Wallet ready'));
  assert.equal((await mobile.locator('#wallet-address').textContent()).trim(),address);
  await mobile.screenshot({path:path.join(shots,'narrow-wallet.png'),fullPage:true});
  await mobile.locator('details.advanced summary').click();await mobile.locator('#recipient').fill(recipient);await mobile.locator('#amount').fill('2');await mobile.getByRole('button',{name:'Send as you',exact:true}).click();
  await mobile.waitForFunction(()=>document.querySelector('#validation').textContent.includes('balance'));
  await mobile.screenshot({path:path.join(shots,'narrow-validation.png'),fullPage:true});
  assert(!/vault/i.test(await mobile.locator('body').innerText()));
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Narrow page overflow');
  // Measure the real browser worker independently of network latency, on the public transfer digest.
  const timings=await mobile.evaluate(async()=>{
    const worker=new Worker(new URL('worker.mjs',document.baseURI),{type:'module'});let id=0;
    const run=values=>new Promise((resolve,reject)=>{const current=++id;worker.onmessage=({data})=>{if(data.id===current)data.error?reject(new Error(data.error)):resolve(data.result);};worker.postMessage({id:current,...values});});
    try {const key=JSON.parse(localStorage.getItem('shadowpaper.quantum.wallet.v1')),values=[];for(let i=0;i<3;i++){const result=await run({operation:'sign',key,digest:'0x'+'42'.repeat(32)});values.push(result.milliseconds);}return values;}finally{worker.terminate();}
  });
  const median=[...timings].sort((a,b)=>a-b)[1];assert(median<=30000,'STOP: browser signing median exceeds 30 seconds; interaction design requires a decision');
  assert.deepEqual(failures,[]);
  console.log(`Browser create/faucet/send/receipt passed\nRefresh and exported-key import preserve address\nInsufficient balance validation passed\nScreenshots: 6 (1440 and 390)\nBrowser signing ms ${timings.map(n=>n.toFixed(2)).join(' ')}; median ${median.toFixed(2)}\nReceipt ${txLink}`);
  await narrow.close();await context.close();
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
