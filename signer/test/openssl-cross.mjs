import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { homedir,tmpdir } from 'node:os';
import { join,parse } from 'node:path';
import { keygen,sign,verify } from '../slh-dsa.mjs';

const systemRoot=parse(homedir()).root;
const openssl=process.env.OPENSSL_BIN||join(systemRoot,'opt','homebrew','bin','openssl');
function command(args,input,allowFailure=false){
  const result=spawnSync(openssl,args,{input,timeout:30000,maxBuffer:1024*1024});
  if(result.error)throw new Error(`OpenSSL process failed: ${result.error.code}`);
  // Do not interpolate stderr or input: cryptographic tools may echo inputs.
  if(!allowFailure)assert.equal(result.status,0,`OpenSSL ${args[0]} failed`);
  return result;
}
const dir=mkdtempSync(join(tmpdir(),'qwallet-cross-'));
try{
  const js=keygen(new Uint8Array(randomBytes(48)));
  const jsPublicDer=Buffer.concat([Buffer.from('3030300b0609608648016503040314032100','hex'),js.publicKey]);
  const publicPath=join(dir,'public.der'),messagePath=join(dir,'message'),sigPath=join(dir,'signature');
  writeFileSync(publicPath,jsPublicDer,{mode:0o600});
  const nativeKey=command(['genpkey','-algorithm','SLH-DSA-SHA2-128s','-outform','DER']).stdout;
  const nativePublic=command(['pkey','-inform','DER','-pubout','-outform','DER'],nativeKey).stdout;
  assert.equal(nativePublic.length,50,'unexpected OpenSSL SubjectPublicKeyInfo');
  assert.ok(nativePublic.subarray(0,18).equals(jsPublicDer.subarray(0,18)),'wrong OpenSSL algorithm OID');
  const nativePk=new Uint8Array(nativePublic.subarray(18));
  let jsToNative=0,nativeToJs=0,mutations=0;
  for(let i=0;i<20;i++){
    const message=new Uint8Array(randomBytes(1+i*197));writeFileSync(messagePath,message,{mode:0o600});
    const sig=sign(message,js.secretKey,new Uint8Array(randomBytes(16)));writeFileSync(sigPath,sig,{mode:0o600});
    const args=['pkeyutl','-verify','-rawin','-pubin','-inkey',publicPath,'-keyform','DER','-in',messagePath,'-sigfile',sigPath];
    command(args);jsToNative++;
    const bad=sig.slice();bad[(i*397)%bad.length]^=1;writeFileSync(sigPath,bad,{mode:0o600});
    assert.notEqual(command(args,undefined,true).status,0,'OpenSSL accepted changed JS signature');mutations++;
    const nativeSig=new Uint8Array(command(['pkeyutl','-sign','-rawin','-inkey',join(systemRoot,'dev','stdin'),'-keyform','DER','-in',messagePath],nativeKey).stdout);
    assert.ok(verify(message,nativeSig,nativePk),`JS rejected OpenSSL signature case ${i}`);nativeToJs++;
    nativeSig[(i*431)%nativeSig.length]^=1;
    assert.equal(verify(message,nativeSig,nativePk),false,'JS accepted changed OpenSSL signature');mutations++;
  }
  js.secretKey.fill(0);nativeKey.fill(0);
  assert.equal(jsToNative,20);assert.equal(nativeToJs,20);assert.equal(mutations,40);
  console.log(`${jsToNative}/20 ${nativeToJs}/20 ${mutations}/40`);
}finally{rmSync(dir,{recursive:true,force:true});}
