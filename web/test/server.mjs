import assert from 'node:assert/strict';
import { startWebServer } from '../server.mjs';
const server = await startWebServer({port: 0});
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Quantum Wallet · a ShadowPaper experiment/);
  for (const path of ['/.git/config', '/relayer/server.mjs', '/DESIGN.md']) assert.equal((await fetch(origin + path)).status, 404);
  assert.equal((await fetch(origin + '/rpc', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method:'eth_sendRawTransaction',params:[]})})).status, 400);
  console.log('Static server containment passed');
} finally { await new Promise(resolve => server.close(resolve)); }
