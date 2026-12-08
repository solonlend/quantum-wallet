# Testnet relayer

Dependency-free Node 22 service. Run `node relayer/test/run.mjs` for local policy,
encoding, signing, HTTP and key-handling checks. RPC and transaction submission in
these tests are controlled test doubles; no on-chain writes occur.

Set `FACTORY_ADDRESS` to the deployed factory and run `node relayer/server.mjs`.
The default listener is `127.0.0.1:8787`. Optional environment variables are
`HOST`, `PORT`, `RPC_URL`, `RELAYER_KEY_FILE` and `RELAYER_STATE_FILE`. Key material
is never accepted in environment variables or command arguments. The default key
file is `~/.config/solon-qwallet/relayer.key`; it must be owned by the current user,
outside the repository, and mode 600. The state defaults to
`~/.config/solon-qwallet/state.json`. Retain this state across restarts.

Run one service process per signing account and state file. A reverse proxy must
preserve an appropriate client identity through a trusted deployment design;
this local service deliberately ignores forwarded IP headers, so clients behind
one proxy share its IP quota. Default limits are 30 requests per IP and 10 per
wallet per minute, 500 submitted transactions per UTC day, a 0.1 native test-USDC
minimum balance, and one 1-USDC faucet drip per wallet per rolling 24 hours.

All mutation paths simulate before broadcast. Execute and faucet membership is
read from `factory.isWallet(address)`. Requests and sender nonce allocation are
serialized. Daily slots and faucet timestamps are atomically written before the
send attempt. A failed or uncertain broadcast keeps its reservation to prevent
duplicate spending; the user should inspect the wallet before retrying. Three
consecutive send/confirmation failures stop writes until restart. Successful
confirmation resets that counter. Corrupt accounting files stop startup.

## HTTP

- `GET /health` (also `/config`): chain ID, factory, relayer address, USDC address,
  public RPC/explorer URLs, limits and breaker state. `ok` describes breaker
  state; every mutation separately checks current funding and RPC availability.
- `POST /create {"vk":"0x…"}`: public key is exactly 32 bytes.
- `POST /faucet {"wallet":"0x…"}`: drip exactly 1,000,000 six-decimal units.
- `POST /execute {"wallet":"0x…","to":"0x…","value":"0","data":"0x…","deadline":"…","sig":"0x…"}`:
  integers are decimal strings; signature is exactly 7,856 bytes.

Success responses contain `wallet`, `txHash`, `receipt`, and decimal-string
`gasUsed`. Failure responses contain safe `error` and `message` fields, plus
`retryAfter` seconds when applicable. Request size is limited to 64 KiB.

## Reusable modules

`chain.mjs` exports `RpcClient`, `TransactionSender`, `encodeAbi`, `encodeCall`,
`decodeUint`, `decodeAddress`, `address`, `quantity`, `readSecretFile`,
`ARC_CHAIN_ID` and `USDC`. Construct the sender with
`await TransactionSender.create({rpc,keyFile})`; its `address`, `assertChain()`,
`simulate(tx)`, `send(tx)` and `wait(txHash)` are available to integration code.
`send` returns `{txHash,receipt,gasUsed}`; omit `to` for contract deployment.
It only permits chain ID 5042002 and uses EIP-155 legacy transactions.

`crypto.mjs` exports `bytes`, `hex`, `keccak256`, `privateKeyToAddress`,
`signDigest`, `rlpEncode` and `signLegacyTransaction`. Signing uses local RFC 6979
nonce derivation and Node's built-in secp256k1 point multiplication. These demo
helpers have not received a cryptographic audit.

`await createRelayer({rpc,sender,factory,stateFile,limits?,now?,logger?})` creates
the policy service; `handle(path,body,ip)` executes a request and `health()` gives
public configuration. `await startServer({service,host?,port?})` returns a Node
HTTP server; `port:0` requests an ephemeral local port for tests.
