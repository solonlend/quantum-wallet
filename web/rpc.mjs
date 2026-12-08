export const USDC = '0x3600000000000000000000000000000000000000';
export const word = value => BigInt(value).toString(16).padStart(64, '0');
const addressWord = value => value.slice(2).toLowerCase().padStart(64, '0');
const dynamicBytes = value => word(value.length / 2) + value.padEnd(Math.ceil(value.length / 64) * 64, '0');
export async function rpc(method, params) {
  const response = await fetch('rpc', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method,params}),signal:AbortSignal.timeout(25000)});
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error?.message || 'Testnet connection failed. Retry shortly.');
  return data.result;
}
export async function api(endpoint, payload) {
  const response = await fetch('api/' + endpoint, {method:payload ? 'POST' : 'GET',headers:{'content-type':'application/json'},body:payload ? JSON.stringify(payload) : undefined,signal:AbortSignal.timeout(150000)});
  const data = await response.json();
  if (!response.ok || data.error) {
    const message=data.message || (typeof data.error === 'string' ? data.error : data.error?.message) || 'The relayer refused this request.';
    throw new Error(message + (data.retryAfter ? ` Try again in ${data.retryAfter} seconds.` : ''));
  }
  return data;
}
export async function predict(factory, publicKey) {
  const result = await rpc('eth_call', [{to:factory,data:'0xa64139fa' + word(32) + dynamicBytes(publicKey)}, 'latest']);
  if (!/^0x[0-9a-f]{64}$/i.test(result)) throw new Error('Factory is not available on Arc testnet.');
  return '0x' + result.slice(-40);
}
export async function balanceOf(wallet) { return BigInt(await rpc('eth_call', [{to:USDC,data:'0x70a08231' + addressWord(wallet)}, 'latest'])); }
export function transferData(to, amount) { return '0xa9059cbb' + addressWord(to) + word(amount); }
export async function digestFor(wallet, to, data, deadline) {
  const result = await rpc('eth_call', [{to:wallet,data:'0xf3adc87a' + addressWord(to) + word(0) + word(128) + word(deadline) + dynamicBytes(data.slice(2))}, 'latest']);
  if (!/^0x[0-9a-f]{64}$/i.test(result)) throw new Error('Could not read the wallet signing digest.');
  return result;
}
