# Browser signer

Import `keygen`, `sign`, and `verify` from `./signer/slh-dsa.mjs` (relative to
the repository root). They are synchronous and use `Uint8Array` throughout.

```js
import { keygen, sign, verify } from './signer/slh-dsa.mjs';
const seed = crypto.getRandomValues(new Uint8Array(48));
const { secretKey, publicKey } = keygen(seed);
const message = new TextEncoder().encode('example');
const randomizer = crypto.getRandomValues(new Uint8Array(16));
const signature = sign(message, secretKey, randomizer);
const valid = verify(message, signature, publicKey);
```

Run key generation and signing in a Web Worker. The caller supplies secure random
seed bytes. Private keys contain 64 bytes, public keys 32, signatures 7,856.
`sign(message, secretKey)` is deterministic; supply fresh 16-byte randomness for
hedged signing. Public signing and verification use pure SLH-DSA with an empty
context (the internal message is `00 00 || message`). `signInternal` and
`verifyInternal` exist only for official ACVP testing, without that framing.

Implementation plan: first establish SHA-256 known answers, then official
deterministic key generation, then internal signature generation and verification
vectors, then pure-mode OpenSSL interoperation, read-only Arc verification and
serial benchmarks. Each implementation slice follows a failing test.

Algorithm source: [NIST FIPS 205](https://doi.org/10.6028/NIST.FIPS.205),
Algorithms 4–24 and §11.2.1. Only SLH-DSA-SHA2-128s is supported.
No external implementation or signing dependency is used. This demonstration is
not a validated cryptographic module and makes no constant-time guarantee for
JavaScript engines.

Tests (run serially):

```sh
node signer/test/kat.mjs
node signer/test/openssl-cross.mjs
node signer/test/onchain.mjs
node signer/test/bench.mjs
```

The KAT data is selected from NIST's official ACVP-Server `internalProjection.json`
files. Each JSON retains every SHA2-128s group and unchanged test record, including
external contexts/prehash cases and internal cases. Its `source` member records
the download URL and SHA-256 fingerprint of the complete upstream JSON. All
private keys in those JSON files are **TEST ONLY**, publicly distributed NIST
fixtures. External prehash framing is constructed solely in the test adapter
with Node's built-in hashing; it is not a browser signing feature.

OpenSSL is only an independent test oracle. Its private key travels through
captured stdout/stdin; temporary files contain only public keys, messages and
signatures. Override its executable path with `OPENSSL_BIN` when necessary.
The on-chain script uses only `eth_chainId` and `eth_call` on the two Arc networks.
