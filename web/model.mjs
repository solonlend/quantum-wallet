export function parseAmount(text) {
  if (typeof text !== 'string' || !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(text)) throw new Error('Enter an amount with at most six decimal places.');
  const [whole, fraction = ''] = text.split('.');
  const units = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
  if (units <= 0n || units >= (1n << 256n)) throw new Error('Amount must be greater than zero and within range.');
  return units;
}
export function formatAmount(units) {
  units = BigInt(units);
  return `${units / 1000000n}.${(units % 1000000n).toString().padStart(6, '0')}`;
}
export function validateTransfer(address, amount, balance) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/.test(address)) return 'Enter a valid recipient address.';
  try { if (parseAmount(amount) > BigInt(balance)) return 'Amount exceeds your available balance.'; }
  catch (error) { return error.message; }
  return '';
}
// A contract answered a yes/no question. Accept only the two canonical ABI words; an empty, short, long or
// non-boolean reply means the question was not answered and must surface as an error.
export function decodeBool(result) {
  if (typeof result === 'string' && /^0x0{63}[01]$/.test(result)) return result.endsWith('1');
  throw new Error('Unexpected reply from Arc testnet');
}
export function parseKeyFile(text) {
  try {
    const key = JSON.parse(text);
    if (key.version !== 1 || key.algorithm !== 'SLH-DSA-SHA2-128s' || !/^[0-9a-f]{128}$/i.test(key.secretKey) || !/^[0-9a-f]{64}$/i.test(key.publicKey)) throw new Error();
    if (key.secretKey.slice(64).toLowerCase() !== key.publicKey.toLowerCase()) throw new Error();
    return {version: 1, algorithm: key.algorithm, secretKey: key.secretKey.toLowerCase(), publicKey: key.publicKey.toLowerCase()};
  } catch { throw new Error('Invalid key file. Choose a Quantum Wallet key backup.'); }
}
export function toHex(bytes) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
export function fromHex(text) {
  text = text.replace(/^0x/, '');
  if (!/^(?:[a-f0-9]{2})*$/i.test(text)) throw new Error('Invalid hexadecimal data.');
  return Uint8Array.from(text.match(/../g) || [], b => parseInt(b, 16));
}
