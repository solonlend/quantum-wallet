import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PolicyError } from '../relayer/service.mjs';
import { privateKeyToAddress, signDigest } from '../relayer/crypto.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const assets = new Set(['index.html', 'style.css', 'app.mjs', 'model.mjs', 'rpc.mjs', 'worker.mjs', 'explainers.mjs', 'article.html', 'assets/shadowpaper-mark.svg']);
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml'};
const readMethods = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_chainId', 'eth_getTransactionReceipt']);
// Behind a local reverse proxy every socket is loopback; only then, and only when asked to, trust the proxy's client address.
export function clientAddress(req, trustProxy = process.env.TRUST_PROXY === '1') {
  const socket = req.socket.remoteAddress || 'unknown';
  const forwarded = req.headers['x-real-ip'];
  const loopback = socket === '127.0.0.1' || socket === '::1' || socket === '::ffff:127.0.0.1';
  return trustProxy && loopback && typeof forwarded === 'string' && /^[0-9a-f:.]{3,45}$/i.test(forwarded) ? forwarded : socket;
}
async function body(req) {
  let value = '';
  for await (const chunk of req) { value += chunk; if (value.length > 40000) throw new Error('Request too large'); }
  return value;
}
export async function startWebServer({port = 4173, host = '127.0.0.1', service} = {}) {
  const server = http.createServer(async (req, res) => {
    const send = (status, data, type = 'application/json') => { res.writeHead(status, {'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}); res.end(data); };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/rpc' && req.method === 'POST') {
        const input = JSON.parse(await body(req));
        if (!readMethods.has(input.method) || !Array.isArray(input.params)) return send(400, JSON.stringify({error:'Read-only RPC method required'}));
        const upstream = await fetch('https://rpc.testnet.arc.io', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:input.method,params:input.params}),signal:AbortSignal.timeout(20000)});
        return send(upstream.status, await upstream.text());
      }
      if (url.pathname === '/api/classical-demo' && req.method === 'POST') {
        // Explainer only: a throwaway classical key signs one digest and is discarded. It never holds funds.
        const input = JSON.parse(await body(req));
        if (typeof input.digest !== 'string' || !/^0x[0-9a-f]{64}$/i.test(input.digest)) return send(400, JSON.stringify({error:'A 32-byte digest is required'}));
        for (;;) {
          const secret = randomBytes(32);
          try {
            const signature = signDigest(input.digest, secret);
            const part = n => '0x' + n.toString(16).padStart(64, '0');
            return send(200, JSON.stringify({address:privateKeyToAddress(secret), r:part(signature.r), s:part(signature.s), v:27 + signature.recovery}));
          } catch (failure) { if (!/Invalid signing key/.test(failure.message)) throw failure; }
        }
      }
      if (/^\/api\/(health|create|faucet|execute)$/.test(url.pathname)) {
        const endpoint = url.pathname.slice(4);
        if (req.method !== (endpoint === '/health' ? 'GET' : 'POST')) return send(405, '{}');
        if (!service) return send(503, JSON.stringify({error:'The Arc testnet relayer is not configured.'}));
        if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(415, JSON.stringify({error:'Expected application/json'}));
        let input;
        if(req.method==='POST') {try{input=JSON.parse(await body(req));}catch{return send(400,JSON.stringify({error:'Invalid JSON request'}));}}
        const result=endpoint==='/health' ? await service.health() : await service.handle(endpoint,input,clientAddress(req));
        return send(200,JSON.stringify(result));
      }
      if (req.method !== 'GET') return send(405, '{}');
      let asset;
      if (url.pathname === '/') asset = 'web/index.html';
      else if (assets.has(url.pathname.slice(1))) asset = 'web/' + url.pathname.slice(1);
      else if (/^\/signer\/[a-z0-9-]+\.mjs$/.test(url.pathname)) asset = url.pathname.slice(1);
      else return send(404, '{}');
      const content = await readFile(path.join(root, asset));
      send(200, content, mime[path.extname(asset)]);
    } catch (error) {
      if(error instanceof PolicyError) return send(error.status,JSON.stringify({error:error.code,message:error.message,retryAfter:error.retryAfter}));
      send(error.code === 'ENOENT' ? 404 : 502, JSON.stringify({error:'Service unavailable. Your key remains in this browser. Retry shortly.'}));
    }
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(port, host, resolve);});
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { loadService } = await import('../scripts/runtime.mjs');
  const service=await loadService();
  const server = await startWebServer({port:Number(process.env.WEB_PORT || 4173),service});
  console.log(`Wallet page: http://127.0.0.1:${server.address().port}`);
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
}
