// FIPS 180-4 SHA-256, using unsigned 32-bit words and big-endian encoding.
const IV = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const rotr = (x,n) => (x >>> n) | (x << (32-n));
function compress(s, data, off, w) {
  for (let i=0;i<16;i++) { const p=off+i*4; w[i]=(data[p]<<24)|(data[p+1]<<16)|(data[p+2]<<8)|data[p+3]; }
  for (let i=16;i<64;i++) {
    const x=w[i-15], y=w[i-2];
    w[i]=(rotr(x,7)^rotr(x,18)^(x>>>3))+w[i-16]+(rotr(y,17)^rotr(y,19)^(y>>>10))+w[i-7];
  }
  let a=s[0],b=s[1],c=s[2],d=s[3],e=s[4],f=s[5],g=s[6],h=s[7];
  for (let i=0;i<64;i++) {
    const t1=(h+(rotr(e,6)^rotr(e,11)^rotr(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0;
    const t2=((rotr(a,2)^rotr(a,13)^rotr(a,22))+((a&b)^(a&c)^(b&c)))|0;
    h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
  }
  s[0]+=a;s[1]+=b;s[2]+=c;s[3]+=d;s[4]+=e;s[5]+=f;s[6]+=g;s[7]+=h;
}
function encode(s, length=32) {
  const out=new Uint8Array(length);
  for(let i=0;i<length;i++) out[i]=s[i>>>2] >>> (24-(i&3)*8);
  return out;
}
function setLength(data, bytes) {
  const v=new DataView(data.buffer,data.byteOffset,data.byteLength);
  v.setUint32(data.length-8,Math.floor(bytes/0x20000000));
  v.setUint32(data.length-4,(bytes*8)>>>0);
}
export function sha256(message) {
  if (!(message instanceof Uint8Array)) throw new TypeError('message must be Uint8Array');
  const s=IV.slice(), w=new Uint32Array(64);
  let off=0;
  for(; off+64<=message.length;off+=64) compress(s,message,off,w);
  const rem=message.length-off, tail=new Uint8Array(rem<56?64:128);
  tail.set(message.subarray(off));tail[rem]=0x80;setLength(tail,message.length);
  for(let i=0;i<tail.length;i+=64) compress(s,tail,i,w);
  return encode(s);
}

// Cache the public seed's complete initial block. Each closure owns its scratch
// buffers; inputs are consumed synchronously and each returned digest is fresh.
export function createSeededHash(seed) {
  if (!(seed instanceof Uint8Array) || seed.length!==16) throw new TypeError('seed must be 16 bytes');
  const block=new Uint8Array(64);block.set(seed);
  const prefix=IV.slice(), s=new Uint32Array(8), w=new Uint32Array(64);
  compress(prefix,block,0,w);
  const tail=new Uint8Array(640);
  return (address,message) => {
    if(address.length!==22 || message.length>560) throw new RangeError('invalid seeded hash input');
    const n=22+message.length, padded=Math.ceil((n+9)/64)*64;
    tail.fill(0,0,padded);tail.set(address);tail.set(message,22);tail[n]=0x80;
    const bits=(64+n)*8;tail[padded-2]=bits>>>8;tail[padded-1]=bits;
    s.set(prefix);
    for(let off=0;off<padded;off+=64) compress(s,tail,off,w);
    return encode(s,16);
  };
}
