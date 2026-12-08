import assert from 'node:assert/strict';
import { parseAmount, formatAmount, validateTransfer, parseKeyFile, decodeBool } from '../model.mjs';

// Only a canonical ABI boolean counts as an answer; anything else is an error, never a rejection.
assert.equal(decodeBool('0x' + '0'.repeat(63) + '1'), true);
assert.equal(decodeBool('0x' + '0'.repeat(64)), false);
for (const value of ['0x', undefined, null, '', '0x' + '0'.repeat(63) + '2', '0x00', '0x' + '0'.repeat(128), '0x' + 'f'.repeat(64), 0, false]) {
  assert.throws(() => decodeBool(value), /unexpected/i, String(value));
}

assert.equal(parseAmount('0.123457'), 123457n);
assert.equal(parseAmount('1'), 1000000n);
assert.equal(formatAmount(123457n), '0.123457');
assert.equal(formatAmount(1000000n), '1.000000');
for (const value of ['0', '-1', '1e3', '0.0000001', '', 'NaN', '1.1234567']) {
  assert.throws(() => parseAmount(value), /amount/i);
}
assert.match(validateTransfer('bad', '1', 1000000n), /address/i);
assert.match(validateTransfer('0x' + '12'.repeat(20), '2', 1000000n), /balance/i);
assert.equal(validateTransfer('0x' + '12'.repeat(20), '0.123457', 1000000n), '');
assert.throws(() => parseKeyFile('{'), /key file/i);
assert.throws(() => parseKeyFile(JSON.stringify({version: 1, secretKey: 'bad'})), /key file/i);
console.log('Browser model validation passed');
