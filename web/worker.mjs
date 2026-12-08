import { keygen, sign, verify } from './signer/slh-dsa.mjs';
import { fromHex, toHex } from './model.mjs';
self.onmessage = ({data}) => {
  try {
    if (data.operation === 'generate') {
      const key = keygen(crypto.getRandomValues(new Uint8Array(48)));
      self.postMessage({id:data.id,result:{version:1,algorithm:'SLH-DSA-SHA2-128s',secretKey:toHex(key.secretKey),publicKey:toHex(key.publicKey)}});
    } else if (data.operation === 'validate') {
      const key = keygen(fromHex(data.key.secretKey).slice(0,48));
      if (toHex(key.publicKey) !== data.key.publicKey) throw new Error('Invalid key file. Public key does not match the secret.');
      self.postMessage({id:data.id,result:true});
    } else if (data.operation === 'sign') {
      const start = performance.now();
      const message = fromHex(data.digest);
      const signature = sign(message, fromHex(data.key.secretKey), crypto.getRandomValues(new Uint8Array(16)));
      if (!verify(message, signature, fromHex(data.key.publicKey))) throw new Error('Local signature verification failed.');
      self.postMessage({id:data.id,result:{signature:toHex(signature),milliseconds:performance.now()-start}});
    } else throw new Error('Unknown worker request.');
  } catch (error) { self.postMessage({id:data.id,error:error.message || 'Local signing failed.'}); }
};
