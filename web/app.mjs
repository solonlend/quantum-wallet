import { parseAmount, formatAmount, validateTransfer, parseKeyFile, decodeBool } from './model.mjs';
import { api, rpc, predict, balanceOf, transferData, digestFor, USDC } from './rpc.mjs';
const $ = id => document.getElementById(id);
const storageKey = 'shadowpaper.quantum.wallet.v1';
const worker = new Worker(new URL('./worker.mjs', import.meta.url), {type:'module'});
const tasks = new Map();
let nextId = 0;
worker.onmessage = ({data}) => {
  const task = tasks.get(data.id); if (!task) return;
  clearTimeout(task.timer); tasks.delete(data.id);
  if (data.error) task.reject(new Error(data.error)); else task.resolve(data.result);
};
worker.onerror = () => {for (const task of tasks.values()) {clearTimeout(task.timer);task.reject(new Error('The local signing worker failed. Reload to retry.'));} tasks.clear();};
function local(operation, values = {}) {
  return new Promise((resolve, reject) => { const id = ++nextId; const timer = setTimeout(() => {tasks.delete(id);reject(new Error('Local signing timed out. Reload to retry.'));},120000); tasks.set(id,{resolve,reject,timer});worker.postMessage({id,operation,...values}); });
}
let key, address, available = 0n, busy = false, config;
const history = [];
function status(text, type = '') { $('activity').textContent = text; $('activity').className = 'activity ' + type; }
function setBusy(value) {
  busy = value;
  for (const id of ['create','faucet','refresh','send','forge','export','import','retry']) $(id).disabled = value || (['faucet','refresh','send','forge'].includes(id) && !address) || (id === 'export' && !key);
}
async function action(fn) { if (busy) return; setBusy(true); try {await fn();} catch(error) {status(error.message,'error');} finally {setBusy(false);} }
function keepKey(value) { localStorage.setItem(storageKey, JSON.stringify(value));key=value;$('export').disabled=false; }
async function getConfig() {
  config = await api('health');
  if (Number(config.chainId) !== 5042002 || !/^0x[0-9a-f]{40}$/i.test(config.factory || '')) throw new Error('Arc testnet relayer is not configured yet. Your key is kept; retry later.');
  return config;
}
// The three-step strip above the wallet always points at what to do next.
function showStep() {
  const current = !address ? 'create' : (available > 0n ? 'send' : 'fund');
  const order = ['create','fund','send'];
  for (const item of document.querySelectorAll('[data-try]')) {
    const state = order.indexOf(item.dataset.try) - order.indexOf(current);
    item.dataset.state = state < 0 ? 'done' : state === 0 ? 'current' : 'next';
    if (state === 0) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
  }
}
async function refresh() { available = await balanceOf(address); $('balance').textContent = formatAmount(available); showStep(); }
async function setup() {
  $('retry').hidden = true;
  try {
    await getConfig();
    address = await predict(config.factory, key.publicKey);
    const code = await rpc('eth_getCode', [address,'latest']);
    if (code === '0x') {status('Creating your contract wallet on Arc testnet…','busy');await api('create',{vk:'0x'+key.publicKey});}
    $('wallet-address').textContent=address;
    $('public-key').textContent='0x'+key.publicKey;
    $('onboarding').hidden=true;$('wallet-home').hidden=false;$('wallet-state').textContent='Ready on Arc testnet';
    if (!$('recipient').value) $('recipient').value = config.relayer;
    if (!$('amount').value) $('amount').value = '0.05';
    await refresh();status('Wallet ready. Back up your key, then get test USDC.');
  } catch(error) {address=undefined;$('retry').hidden=false;throw error;}
}
$('create').onclick = () => action(async () => {
  if (!key) {status('Generating your quantum-resistant key on this device…','busy');keepKey(await local('generate'));}
  await setup();
});
$('retry').onclick = () => action(setup);
// Coming back from an external faucet: show the new balance without a click.
window.addEventListener('focus', () => { if (address) refresh().catch(() => {}); });
$('refresh').onclick = () => action(async () => {await refresh();status('Balance refreshed from Arc testnet.');});
$('faucet').onclick = () => action(async () => {
  status('Requesting test USDC…','busy');
  const result=await api('faucet',{wallet:address});await refresh();status('Test USDC received. Now try moving it: as you, then as a thief.');
  if (result.txHash) addHistory(result.txHash,'Faucet');
});
$('copy').onclick = async () => {try {await navigator.clipboard.writeText(address);$('copy').textContent='Copied';setTimeout(()=>{$('copy').textContent='Copy';},1600);}catch{status('Select and copy the wallet address above.');}};
$('export').onclick = () => {
  if (!key || busy) return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(key,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='quantum-wallet-key.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  $('backup-prompt').textContent='Keep your downloaded key file private. It is your only backup.';
};
$('import').onchange = event => action(async () => {
  const file=event.target.files[0];if (!file) return;
  if (file.size>4096) throw new Error('Invalid key file: file is too large.');
  const imported=parseKeyFile(await file.text());status('Checking your key locally…','busy');await local('validate',{key:imported});
  keepKey(imported);await setup();event.target.value='';
});
function addHistory(hash,label) {
  history.push({hash,label});const area=$('session-history');area.textContent='';
  for(const item of [...history].reverse()) {const a=document.createElement('a');a.href='https://testnet.arcscan.app/tx/'+item.hash;a.target='_blank';a.rel='noopener noreferrer';a.textContent=item.label+' · '+item.hash.slice(0,14)+'…';area.append(a);}
}
$('send-form').onsubmit = event => {event.preventDefault();action(async () => {
  if(!address) throw new Error('Create or import your wallet first.');
  await refresh();
  const to=$('recipient').value.trim(),amount=$('amount').value.trim();
  const error=validateTransfer(to,amount,available);$('validation').textContent=error;if(error) return;
  const data=transferData(to,parseAmount(amount));const deadline=Math.floor(Date.now()/1000)+900;
  const rows=[['wait','You ask to send '+amount+' USDC to '+short(to)+', signed with your key']];story(rows);
  status('Signing your transfer locally. Keep this tab open…','busy');
  const digest=await digestFor(address,USDC,data,deadline);$('digest').textContent=digest;
  const signed=await local('sign',{key,digest});
  $('signing-time').textContent=(signed.milliseconds/1000).toFixed(2)+' s on this device';
  $('signature-size').textContent=(signed.signature.length/2).toLocaleString('en-US')+' bytes';
  status('Signature ready. Simulating and submitting to Arc testnet…','busy');
  const result=await api('execute',{wallet:address,to:USDC,value:'0',data,deadline:String(deadline),sig:'0x'+signed.signature});
  if(!/^0x[0-9a-f]{64}$/i.test(result.txHash)) throw new Error('The relayer did not return a transaction receipt.');
  $('receipt').hidden=false;$('tx-link').href='https://testnet.arcscan.app/tx/'+result.txHash;
  $('gas').textContent=BigInt(result.gasUsed || result.receipt.gasUsed).toLocaleString('en-US');
  $('signature-preview').textContent='0x'+signed.signature.slice(0,24)+'…'+signed.signature.slice(-16);
  addHistory(result.txHash,'Sent '+amount+' USDC');await refresh();
  rows[0][0]='done';rows.push(['yes','Arc checks it against your wallet’s key: match'],['yes','Sent. Your balance is now '+formatAmount(available)+' USDC']);story(rows);
  status('Transfer confirmed. Your SLH-DSA signature was verified on-chain.');
});};
// Ask Arc's verifier directly (read-only call): the page does not grade its own signature.
const pad32 = hex => hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
const word = n => n.toString(16).padStart(64, '0');
function verifyCall(vk, digest, sig) {
  const parts = [vk, digest.replace(/^0x/, ''), sig];
  let head = '', tail = '', offset = 96;
  for (const part of parts) {
    head += word(offset);
    const encoded = word(part.length / 2) + pad32(part);
    tail += encoded; offset += encoded.length / 2;
  }
  return '0xbf4db8ba' + head + tail;
}
async function arcVerifies(publicKey, digest, sig) {
  const result = await rpc('eth_call', [{to:'0x1800000000000000000000000000000000000004', data:verifyCall(publicKey, digest, sig)}, 'latest']);
  return decodeBool(result);
}
function story(rows) {
  const list=$('story');list.textContent='';list.hidden=false;
  for (const [state,text] of rows) {const item=document.createElement('li');item.dataset.state=state;item.textContent=text;list.append(item);}
}
const short = value => value.slice(0,8)+'…'+value.slice(-4);
$('forge').onclick = () => action(async () => {
  if(!address) throw new Error('Create or import your wallet first.');
  await refresh();
  if(available===0n) {$('validation').textContent='Get test USDC first, so there is something to steal.';return;}
  const typed=$('amount').value.trim();
  const amount=!validateTransfer(address,typed,available) ? typed : formatAmount(available);
  status('Running the same theft against a classical wallet and against yours…','busy');
  const thiefKey=await local('generate');
  const thief='0x'+thiefKey.publicKey.slice(0,40);
  const data=transferData(thief,parseAmount(amount));const deadline=Math.floor(Date.now()/1000)+900;
  const digest=await digestFor(address,USDC,data,deadline);
  const request='“send '+amount+' USDC to '+short(thief)+'”';
  const board=$('theft-board'), tile=name=>board.querySelector('[data-tile="'+name+'"]').setAttribute('data-shown','');
  const pause=()=>new Promise(resolve=>setTimeout(resolve,650));
  for (const item of board.querySelectorAll('[data-tile]')) item.removeAttribute('data-shown');
  for (const item of board.querySelectorAll('.tb-request')) item.textContent=request;
  $('story').hidden=true;$('tb-yours').textContent=short(address);$('tb-classical').textContent='';$('tb-balance').textContent=formatAmount(available);
  board.hidden=false;board.scrollIntoView({block:'nearest',behavior:'smooth'});
  // Classical wallet: a throwaway elliptic-curve key stands in for the one a quantum computer would derive.
  const classical=await api('classical-demo',{digest});
  $('tb-classical').textContent=short(classical.address);
  tile('c1');await pause();tile('c2');
  const recovered='0x'+(await rpc('eth_call',[{to:'0x0000000000000000000000000000000000000001',data:digest+word(classical.v)+classical.r.slice(2)+classical.s.slice(2)},'latest'])).slice(-40);
  if (recovered.toLowerCase()!==classical.address.toLowerCase()) throw new Error('Unexpected result from the chain’s classical signature check.');
  await pause();tile('c3');await pause();tile('y1');await pause();tile('y2');
  const signed=await local('sign',{key:thiefKey,digest});
  const accepted=await arcVerifies(key.publicKey, digest, signed.signature);
  let refused=false;
  try { await api('execute',{wallet:address,to:USDC,value:'0',data,deadline:String(deadline),sig:'0x'+signed.signature}); }
  catch (failure) { refused=/nothing was sent/i.test(failure.message); if(!refused) throw failure; }
  const before=available; await refresh();
  if (accepted || !refused || available!==before) throw new Error('Unexpected result: a signature from another key was not refused.');
  $('tb-balance').textContent=formatAmount(available);tile('y3');
  status('Same theft, two outcomes. The classical wallet lost; yours refused the thief.');
});
// First-screen demo: the same theft against a normal wallet and a quantum-resistant one.
// Balances are demo numbers; the two signature checks are real read-only calls to Arc testnet.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
function countDown(element, from, ms) {
  if (still.matches) { element.textContent = '0'; return Promise.resolve(); }
  return new Promise(resolve => { const start = performance.now(); const frame = now => {
    const t = Math.min(1, (now - start) / ms); element.textContent = String(Math.round(from * Math.pow(1 - t, 3)));
    if (t < 1) requestAnimationFrame(frame); else resolve(); }; requestAnimationFrame(frame); });
}
async function ecrecovers(digest, signature) {
  const result = await rpc('eth_call', [{to:'0x0000000000000000000000000000000000000001', data:digest + word(signature.v) + signature.r.slice(2) + signature.s.slice(2)}, 'latest']);
  return '0x' + result.slice(-40);
}
const defaultNote = $('duel-note').textContent;
$('attack').onclick = async () => {
  const stage = $('duel-stage'), button = $('attack'), note = $('duel-note');
  const cards = {n:stage.querySelector('[data-side="n"]'), q:stage.querySelector('[data-side="q"]')};
  const show = name => { stage.querySelector('[data-row="' + name + '"]').hidden = false; };
  for (const row of stage.querySelectorAll('[data-row]')) row.hidden = true;
  for (const card of Object.values(cards)) card.removeAttribute('data-result');
  $('duel-n').textContent = '100'; $('duel-after').hidden = true;
  note.textContent = defaultNote; note.className = 'duel-note';
  button.disabled = true; button.textContent = 'Attacking…'; stage.dataset.state = 'running';
  try {
    const digest = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    // Normal wallet: a throwaway elliptic-curve key stands in for the one a quantum computer would derive.
    // Quantum-resistant wallet: the thief has no such key, so signs with one of their own.
    const checks = (async () => {
      const [classical, owner, thief] = await Promise.all([api('classical-demo', {digest}), local('generate'), local('generate')]);
      if ((await ecrecovers(digest, classical)).toLowerCase() !== classical.address.toLowerCase()) throw new Error('unexpected');
      const signed = await local('sign', {key:thief, digest});
      if (await arcVerifies(owner.publicKey, digest, signed.signature)) throw new Error('unexpected');
    })();
    checks.catch(() => {});
    await sleep(500); show('n1'); show('q1');
    await Promise.all([checks, sleep(1100)]); show('n2'); show('q2');
    await sleep(1100); show('n3'); cards.n.dataset.result = 'lost';
    await countDown($('duel-n'), 100, 900);
    show('q3'); cards.q.dataset.result = 'safe';
    await sleep(500); $('duel-after').hidden = false; stage.dataset.state = 'done'; button.textContent = 'Run it again';
  } catch {
    for (const row of stage.querySelectorAll('[data-row]')) row.hidden = true;
    stage.dataset.state = 'idle'; button.textContent = 'Attack both wallets';
    note.textContent = 'Could not reach Arc testnet to run the checks. Nothing was shown. Try again in a moment.'; note.className = 'duel-note error';
  } finally { button.disabled = false; }
};
// A link into a folded section opens it first.
document.addEventListener('click', event => {
  const link = event.target.closest && event.target.closest('a[href^="#"]'); if (!link || link.getAttribute('href').length < 2) return;
  const fold = document.getElementById(link.getAttribute('href').slice(1))?.closest('details'); if (fold) fold.open = true;
});
for(const id of ['recipient','amount']) $(id).addEventListener('input',()=>{$('validation').textContent='';});
try {const saved=localStorage.getItem(storageKey);if(saved) key=parseKeyFile(saved);} catch {status('Saved key could not be read. Import a valid backup to continue.','error');}
if(key) await action(setup);
showStep();
