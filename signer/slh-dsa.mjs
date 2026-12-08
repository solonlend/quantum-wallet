// SLH-DSA-SHA2-128s, FIPS 205. No platform cryptographic API is used here.
import { sha256, createSeededHash } from './sha256.mjs';
export const PUBLIC_KEY_BYTES=32, SECRET_KEY_BYTES=64, SIGNATURE_BYTES=7856;
const N=16, HP=9, D=7, A=12, K=14, LEN=35;
const WOTS_HASH=0,WOTS_PK=1,TREE=2,FORS_TREE=3,FORS_ROOTS=4,WOTS_PRF=5,FORS_PRF=6;
function requireBytes(value,length,name) {
  if(!(value instanceof Uint8Array) || (length!==undefined && value.length!==length))
    throw new TypeError(`${name} must be ${length===undefined?'a':length+'-byte'} Uint8Array`);
}
function concat(...parts) {
  const out=new Uint8Array(parts.reduce((s,p)=>s+p.length,0));let at=0;
  for(const p of parts){out.set(p,at);at+=p.length;}return out;
}
function set32(a,offset,value){a[offset]=value>>>24;a[offset+1]=value>>>16;a[offset+2]=value>>>8;a[offset+3]=value;}
function address(layer,tree,type,keypair=0) {
  const a=new Uint8Array(22);a[0]=layer;a[9]=type;set32(a,10,keypair);
  for(let i=8;i>=1;i--){a[i]=Number(tree&255n);tree>>=8n;}return a;
}
function typed(a,type,keypair=0){const b=a.slice();b.fill(0,9);b[9]=type;set32(b,10,keypair);return b;}
function get32(a,offset){return ((a[offset]<<24)|(a[offset+1]<<16)|(a[offset+2]<<8)|a[offset+3])>>>0;}
function chain(x,start,steps,a,hash){for(let j=start;j<start+steps;j++){set32(a,18,j);x=hash(a,x);}return x;}
// Algorithm 6: each chain uses a distinct PRF address, then domain-separated F.
function wotsPublic(sk,a,hash){
  const kp=get32(a,10),prf=typed(a,WOTS_PRF,kp),ends=new Uint8Array(LEN*N);
  for(let i=0;i<LEN;i++){set32(prf,14,i);set32(a,14,i);ends.set(chain(hash(prf,sk),0,15,a,hash),i*N);}
  return hash(typed(a,WOTS_PK,kp),ends);
}
// Algorithm 9: recursive subtrees are disjoint; no cache contains secret values.
function xmssNode(sk,index,height,a,hash){
  if(height===0)return wotsPublic(sk,typed(a,WOTS_HASH,index),hash);
  const left=xmssNode(sk,index*2,height-1,a,hash),right=xmssNode(sk,index*2+1,height-1,a,hash);
  const node=typed(a,TREE);set32(node,14,height);set32(node,18,index);
  return hash(node,concat(left,right));
}
// Algorithm 18: seed = SK.seed || SK.prf || PK.seed.
export function keygen(seed){
  requireBytes(seed,48,'seed');
  const hash=createSeededHash(seed.subarray(32)),root=xmssNode(seed.subarray(0,16),0,HP,address(D-1,0n,TREE),hash);
  return {secretKey:concat(seed,root),publicKey:concat(seed.subarray(32),root)};
}

// Algorithm 4: most-significant-bit first, unlike older SPHINCS+ variants.
function base2b(input,b,count){
  const out=new Uint16Array(count);let bits=0,total=0,pos=0;
  for(let i=0;i<count;i++){
    while(bits<b){total=(total<<8)|input[pos++];bits+=8;}
    bits-=b;out[i]=(total>>>bits)&((1<<b)-1);
  }return out;
}
function wotsDigits(message){
  const digits=new Uint16Array(LEN);digits.set(base2b(message,4,32));let sum=0;
  for(let i=0;i<32;i++)sum+=15-digits[i];
  digits[32]=(sum>>>8)&15;digits[33]=(sum>>>4)&15;digits[34]=sum&15;return digits;
}
// Algorithms 7 and 8 share the checksum and address construction.
function wotsSign(message,sk,a,hash){
  const digits=wotsDigits(message),prf=typed(a,WOTS_PRF,get32(a,10)),sig=new Uint8Array(LEN*N);
  for(let i=0;i<LEN;i++){set32(prf,14,i);set32(a,14,i);sig.set(chain(hash(prf,sk),0,digits[i],a,hash),i*N);}return sig;
}
function wotsFromSignature(message,sig,a,hash){
  const digits=wotsDigits(message),ends=new Uint8Array(LEN*N);
  for(let i=0;i<LEN;i++){set32(a,14,i);ends.set(chain(sig.subarray(i*N,(i+1)*N),digits[i],15-digits[i],a,hash),i*N);}
  return hash(typed(a,WOTS_PK,get32(a,10)),ends);
}
// Algorithm 10. Subtrees needed by the authentication path do not overlap.
function xmssSign(message,sk,index,a,hash){
  const sig=new Uint8Array((LEN+HP)*N);
  sig.set(wotsSign(message,sk,typed(a,WOTS_HASH,index),hash));
  for(let j=0;j<HP;j++)sig.set(xmssNode(sk,(index>>>j)^1,j,a,hash),(LEN+j)*N);
  return sig;
}
// Algorithm 11.
function xmssFromSignature(message,sig,index,a,hash){
  let node=wotsFromSignature(message,sig.subarray(0,LEN*N),typed(a,WOTS_HASH,index),hash);
  const tree=typed(a,TREE);
  for(let j=0;j<HP;j++){
    const auth=sig.subarray((LEN+j)*N,(LEN+j+1)*N);
    set32(tree,14,j+1);set32(tree,18,index>>>(j+1));
    node=hash(tree,((index>>>j)&1)?concat(auth,node):concat(node,auth));
  }return node;
}
function forsSecret(sk,index,a,hash){
  const prf=typed(a,FORS_PRF,get32(a,10));set32(prf,18,index);return hash(prf,sk);
}
// Algorithms 14 and 15; FORS indices span all fourteen trees.
function forsNode(sk,index,height,a,hash){
  let message;
  if(height===0)message=forsSecret(sk,index,a,hash);
  else message=concat(forsNode(sk,index*2,height-1,a,hash),forsNode(sk,index*2+1,height-1,a,hash));
  set32(a,14,height);set32(a,18,index);return hash(a,message);
}
function forsSign(md,sk,a,hash){
  const indices=base2b(md,A,K),sig=new Uint8Array(K*(A+1)*N);
  for(let i=0;i<K;i++){
    const offset=i*(A+1)*N;
    sig.set(forsSecret(sk,i*(1<<A)+indices[i],a,hash),offset);
    for(let j=0;j<A;j++){
      const sibling=(indices[i]>>>j)^1;
      sig.set(forsNode(sk,i*(1<<(A-j))+sibling,j,a,hash),offset+(j+1)*N);
    }
  }return sig;
}
function forsFromSignature(md,sig,a,hash){
  const indices=base2b(md,A,K),roots=new Uint8Array(K*N);
  for(let i=0;i<K;i++){
    const offset=i*(A+1)*N;let index=i*(1<<A)+indices[i];
    set32(a,14,0);set32(a,18,index);
    let node=hash(a,sig.subarray(offset,offset+N));
    for(let j=0;j<A;j++){
      const auth=sig.subarray(offset+(j+1)*N,offset+(j+2)*N),odd=index&1;index>>>=1;
      set32(a,14,j+1);set32(a,18,index);
      node=hash(a,odd?concat(auth,node):concat(node,auth));
    }roots.set(node,i*N);
  }return hash(typed(a,FORS_ROOTS,get32(a,10)),roots);
}
function hmac(key,message){
  const inner=new Uint8Array(64),outer=new Uint8Array(64);inner.fill(0x36);outer.fill(0x5c);
  for(let i=0;i<key.length;i++){inner[i]^=key[i];outer[i]^=key[i];}
  return sha256(concat(outer,sha256(concat(inner,message))));
}
// §11.2.1: m=30, so MGF1-SHA256 needs exactly one counter (00000000).
function digestMessage(r,pk,message){
  const seed=pk.subarray(0,N),digest=sha256(concat(r,seed,sha256(concat(r,pk,message)),new Uint8Array(4)));
  let tree=0n;for(let i=21;i<28;i++)tree=(tree<<8n)|BigInt(digest[i]);
  return {md:digest.subarray(0,21),tree:tree&((1n<<54n)-1n),leaf:((digest[28]<<8)|digest[29])&511};
}
// Algorithm 19. The caller controls framing only through this test interface.
export function signInternal(message,secretKey,optionalRandom){
  requireBytes(message,undefined,'message');requireBytes(secretKey,SECRET_KEY_BYTES,'secretKey');
  if(optionalRandom!==undefined)requireBytes(optionalRandom,N,'optionalRandom');
  const sk=secretKey.subarray(0,N),pk=secretKey.subarray(2*N),seed=pk.subarray(0,N),hash=createSeededHash(seed);
  const r=hmac(secretKey.subarray(N,2*N),concat(optionalRandom??seed,message)).subarray(0,N);
  let {md,tree,leaf}=digestMessage(r,pk,message);
  const a=address(0,tree,FORS_TREE,leaf),fors=forsSign(md,sk,a,hash);
  const signature=new Uint8Array(SIGNATURE_BYTES);signature.set(r);signature.set(fors,N);
  let root=forsFromSignature(md,fors,a,hash),offset=N+fors.length;
  for(let layer=0;layer<D;layer++){
    const ad=address(layer,tree,TREE),sig=xmssSign(root,sk,leaf,ad,hash);
    signature.set(sig,offset);offset+=sig.length;
    if(layer<D-1)root=xmssFromSignature(root,sig,leaf,ad,hash);
    leaf=Number(tree&511n);tree>>=9n;
  }return signature;
}

// Algorithm 20: malformed encodings fail closed before parsing any field.
export function verifyInternal(message,signature,publicKey){
  if(!(message instanceof Uint8Array) || !(signature instanceof Uint8Array) || !(publicKey instanceof Uint8Array)
    || signature.length!==SIGNATURE_BYTES || publicKey.length!==PUBLIC_KEY_BYTES)return false;
  const hash=createSeededHash(publicKey.subarray(0,N));
  let {md,tree,leaf}=digestMessage(signature.subarray(0,N),publicKey,message);
  let offset=N+K*(A+1)*N;
  let node=forsFromSignature(md,signature.subarray(N,offset),address(0,tree,FORS_TREE,leaf),hash);
  for(let layer=0;layer<D;layer++){
    node=xmssFromSignature(node,signature.subarray(offset,offset+(LEN+HP)*N),leaf,address(layer,tree,TREE),hash);
    offset+=(LEN+HP)*N;leaf=Number(tree&511n);tree>>=9n;
  }
  let diff=0;for(let i=0;i<N;i++)diff|=node[i]^publicKey[N+i];return diff===0;
}

// Algorithms 22 and 24, pure mode with empty context. Never prehash the message.
export function sign(message,secretKey,optionalRandom){
  requireBytes(message,undefined,'message');
  return signInternal(concat(new Uint8Array(2),message),secretKey,optionalRandom);
}
export function verify(message,signature,publicKey){
  if(!(message instanceof Uint8Array))return false;
  return verifyInternal(concat(new Uint8Array(2),message),signature,publicKey);
}
