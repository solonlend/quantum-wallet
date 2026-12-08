import assert from 'node:assert/strict';
import { clientAddress } from '../server.mjs';
const req = (socket, header) => ({socket:{remoteAddress:socket}, headers:header === undefined ? {} : {'x-real-ip':header}});
// Without the opt-in, a forwarded header is never trusted.
assert.equal(clientAddress(req('127.0.0.1', '203.0.113.9'), false), '127.0.0.1');
// With the opt-in, only a loopback peer (the local proxy) may supply the client address.
assert.equal(clientAddress(req('127.0.0.1', '203.0.113.9'), true), '203.0.113.9');
assert.equal(clientAddress(req('::ffff:127.0.0.1', '2001:db8::1'), true), '2001:db8::1');
assert.equal(clientAddress(req('198.51.100.7', '203.0.113.9'), true), '198.51.100.7');
// Malformed or missing headers fall back to the socket address.
assert.equal(clientAddress(req('127.0.0.1', 'evil, 1.2.3.4'), true), '127.0.0.1');
assert.equal(clientAddress(req('127.0.0.1', undefined), true), '127.0.0.1');
assert.equal(clientAddress(req(undefined, undefined), true), 'unknown');
console.log('proxy address tests passed');
