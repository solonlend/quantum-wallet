import { createHmac, createECDH } from 'node:crypto';

export function bytes(value) {
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) throw new Error('Invalid hex bytes');
  return Buffer.from(value.slice(2), 'hex');
}
export const hex = value => `0x${Buffer.from(value).toString('hex')}`;
const MASK = (1n << 64n) - 1n;
const RC = [1n,0x8082n,0x800000000000808an,0x8000000080008000n,0x808bn,0x80000001n,0x8000000080008081n,0x8000000000008009n,0x8an,0x88n,0x80008009n,0x8000000an,0x8000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,0x8000000000008002n,0x8000000000000080n,0x800an,0x800000008000000an,0x8000000080008081n,0x8000000000008080n,0x80000001n,0x8000000080008008n];
const ROT = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
const rol = (n,s) => s ? ((n << BigInt(s)) | (n >> BigInt(64-s))) & MASK : n;
export function keccak256(input) {
  input = bytes(input); const rate = 136;
  const padded = Buffer.alloc(Math.ceil((input.length + 1) / rate) * rate);
  input.copy(padded); padded[input.length] = 1; padded[padded.length - 1] |= 128;
  const a = Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) a[i] ^= padded.readBigUInt64LE(offset + i * 8);
    for (const rc of RC) {
      const c = Array.from({length:5},(_,x)=>a[x]^a[x+5]^a[x+10]^a[x+15]^a[x+20]);
      for(let x=0;x<5;x++) { const d=c[(x+4)%5]^rol(c[(x+1)%5],1); for(let y=0;y<5;y++) a[x+5*y]^=d; }
      const b=Array(25).fill(0n);
      for(let x=0;x<5;x++) for(let y=0;y<5;y++) b[y+5*((2*x+3*y)%5)]=rol(a[x+5*y],ROT[x+5*y]);
      for(let x=0;x<5;x++) for(let y=0;y<5;y++) a[x+5*y]=b[x+5*y]^((~b[(x+1)%5+5*y])&b[(x+2)%5+5*y]);
      a[0]^=rc;
    }
  }
  const out=Buffer.alloc(32); for(let i=0;i<4;i++)out.writeBigUInt64LE(a[i],i*8); return out;
}

const N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const fixed32 = n => Buffer.from(n.toString(16).padStart(64,'0'),'hex');
function scalar(key) { const b=bytes(key); const n=BigInt(hex(b)); if(b.length!==32||n<=0n||n>=N)throw new Error('Invalid signing key'); return n; }
function publicPoint(key) { scalar(key); const ecdh=createECDH('secp256k1'); ecdh.setPrivateKey(bytes(key)); return ecdh.getPublicKey(undefined,'uncompressed'); }
export function privateKeyToAddress(key) { return hex(keccak256(publicPoint(key).subarray(1)).subarray(12)); }
const mod=(x,n)=>((x%n)+n)%n;
function inverse(x,n) { let a=mod(x,n),b=n,u=1n,v=0n; while(b){ const q=a/b; [a,b]=[b,a-q*b]; [u,v]=[v,u-q*v]; } if(a!==1n)throw new Error('Non-invertible scalar'); return mod(u,n); }
const hmac=(key,...parts)=>createHmac('sha256',key).update(Buffer.concat(parts)).digest();
export function signDigest(digest,key) {
  digest=bytes(digest); if(digest.length!==32)throw new Error('Digest must be 32 bytes');
  const d=scalar(key),z=BigInt(hex(digest));
  // RFC 6979 HMAC-SHA256 nonce derivation, with low-s Ethereum canonicalisation.
  let k=Buffer.alloc(32),v=Buffer.alloc(32,1);
  k=hmac(k,v,Buffer.from([0]),fixed32(d),fixed32(z%N)); v=hmac(k,v);
  k=hmac(k,v,Buffer.from([1]),fixed32(d),fixed32(z%N)); v=hmac(k,v);
  for(;;) {
    v=hmac(k,v); const candidate=BigInt(hex(v));
    if(candidate>0n&&candidate<N) {
      const point=publicPoint(v),x=BigInt(hex(point.subarray(1,33))),r=x%N;
      let s=mod(inverse(candidate,N)*(z+r*d),N),recovery=point[64]&1;
      // Ethereum carries only y parity; retry the vanishingly rare x >= order case.
      if(r&&s&&x<N){ if(s>N/2n){s=N-s; recovery^=1;} return {r,s,recovery}; }
    }
    k=hmac(k,v,Buffer.from([0]));v=hmac(k,v);
  }
}
function integerBytes(n) { n=BigInt(n); if(n<0n)throw new Error('Negative integer'); if(!n)return Buffer.alloc(0); let s=n.toString(16);if(s.length%2)s='0'+s;return Buffer.from(s,'hex'); }
function prefix(length,offset) { if(length<56)return Buffer.from([offset+length]); const len=integerBytes(length);return Buffer.concat([Buffer.from([offset+55+len.length]),len]); }
export function rlpEncode(value) {
  if(Array.isArray(value)){const body=Buffer.concat(value.map(rlpEncode));return Buffer.concat([prefix(body.length,0xc0),body]);}
  const body=typeof value==='bigint'||typeof value==='number'?integerBytes(value):bytes(value);
  if(body.length===1&&body[0]<128)return body;
  return Buffer.concat([prefix(body.length,0x80),body]);
}
export function signLegacyTransaction(tx,key) {
  const fields=[BigInt(tx.nonce),BigInt(tx.gasPrice),BigInt(tx.gas),tx.to??'0x',BigInt(tx.value??0),tx.data??'0x'];
  const chainId=BigInt(tx.chainId); if(chainId<=0n)throw new Error('Invalid chain id');
  const sig=signDigest(keccak256(rlpEncode([...fields,chainId,0n,0n])),key);
  return hex(rlpEncode([...fields,chainId*2n+35n+BigInt(sig.recovery),sig.r,sig.s]));
}
