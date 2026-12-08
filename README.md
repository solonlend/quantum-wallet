# Quantum Wallet

Live demo: https://www.shadowpaper.xyz/quantum/ · Write-up: https://www.shadowpaper.xyz/quantum/article.html

An Arc testnet demonstration of an SLH-DSA-SHA2-128s contract wallet. Each public key has its own immutable contract wallet. A Node service submits transactions, while the browser generates its key and signs transfer digests in a worker. The relayer never receives the user's secret key.

This is an unaudited demonstration. Use test USDC only. There is no key recovery, upgrade key, administrator or ECDSA authorization path in the wallet. The underlying chain and transaction sender still use classical cryptography.

The wallet's `Executed` event records the nonce consumed by the signed transfer: zero for the first successful execution, then one. Stored `nonce()` is incremented before calling the recipient; a failed recipient call rolls back the entire execution.

SLH-DSA-SHA2-128s targets **NIST security category 1**, referenced to AES-128 key search. Idealized exhaustive search costs roughly 2^128 classical trials or 2^64 Grover iterations; those are reference-model costs, not a measured attack on this wallet or a claim of 128-bit quantum security. [FIPS 205, section 11](https://doi.org/10.6028/NIST.FIPS.205) defines categories by computational resources rather than a single security-bit label. Arc's [currently documented SLH-DSA precompile](https://docs.arc.io/arc/concepts/execution-layer) supports only the SHA2-128s parameter set; this demo does not provide a stronger parameter option.

Original project code is released under the [MIT License](LICENSE), copyright Solon contributors. The copied forge-std sources retain their own license notices in `contracts/lib/forge-std/`. NIST vector data retains its source provenance.

## Deployed on Arc testnet

| What | Address |
|---|---|
| Chain | Arc testnet, chain id 5042002, RPC `https://rpc.testnet.arc.io` |
| `QuantumWalletFactory` | [`0xb4c68da17436b7e26d2e013641b14616a6f36d73`](https://testnet.arcscan.app/address/0xb4c68da17436b7e26d2e013641b14616a6f36d73) |
| `QuantumWallet` | one per public key, created by the factory with CREATE2; `factory.predict(vk)` gives the address |
| SLH-DSA verifier (Arc precompile) | `0x1800000000000000000000000000000000000004` |
| Test USDC (ERC-20 view, 6 decimals) | `0x3600000000000000000000000000000000000000` |
| Relayer (pays gas only) | `0x1d53ae8a84931d3b3c5bc281c98478ecc3f51672` |

Contract sources: [`contracts/src/QuantumWallet.sol`](contracts/src/QuantumWallet.sol) and [`contracts/src/QuantumWalletFactory.sol`](contracts/src/QuantumWalletFactory.sol).

## Run locally

The project adds no dependencies. It uses existing Node, Foundry, a local Solidity compiler, and Chrome. `contracts/solc` uses the existing compiler under the current user's `.solcx` directory and fails if it is absent. It never downloads a compiler. Browser tests need Playwright: set `PLAYWRIGHT_MODULE` to its entry file, or install it so that `import('playwright')` resolves; OpenSSL is used only by cross-validation tests.

1. Build and test contracts with `cd contracts && forge test`, then return to the repository root.
2. Keep the relayer's testnet key outside the repository at `~/.config/solon-qwallet/relayer.key`, owner-only mode `600`. Never put it in a command argument. Its testnet account needs faucet USDC.
3. Run `node scripts/e2e-testnet.mjs`. This deploys a new factory on Arc testnet, writes the public deployment information to `deployments/testnet.json`, and exercises create, faucet, execute and replay rejection with actual testnet transactions. It requires an existing compiled factory artifact.
4. Run `node web/server.mjs` and open the local URL it prints. The same HTTP listener serves the page and dispatches requests directly to the relayer policy service, preserving client IP rate limits. Stop it with Ctrl-C.

Run only one service using a given relayer key and accounting file. The page and end-to-end tests share the durable demo accounting file outside the repository. Do not run those tests while the page service is running. Generated deployment details, screenshots, key downloads and operational acceptance records are not tracked source files.

The browser stores an unencrypted key in localStorage. Export it with **Export key file** and keep it private. Import validates the key locally and restores the same factory-derived address. An unavailable relayer does not discard a generated key; use **Retry wallet setup** after service is restored.

The page's inline SVG explainers contrast a hypothetical quantum attack on an exposed elliptic-curve key with this wallet's hash-based authorization. Each story has scene selection and play/pause controls. Reduced-motion preferences start the stories paused. The header mark is the unmodified asset from `https://www.shadowpaper.xyz/brand/shadowpaper-mark.svg`.

## Checks

Run the expensive checks serially.

```sh
cd contracts && forge test
```

From the root:

```sh
node signer/test/kat.mjs
node signer/test/openssl-cross.mjs
node signer/test/onchain.mjs
node signer/test/bench.mjs
node relayer/test/run.mjs
node scripts/e2e-testnet.mjs
node web/test/e2e.mjs
```

The browser test opens a fresh desktop context, creates a wallet, requests test USDC, sends a transfer, checks the real recipient balance and receipt, refreshes, imports the exported key into a fresh narrow context, and checks insufficient-balance validation. It also checks the original brand asset, responsive text layout, all explainer scenes, playback controls and reduced motion. Wallet screenshots are written under `web/test/shots/`; explainer scene and full-page screenshots are under `web/test/shots/v2/`. Secret backups are held only in the browser test's temporary download directory.

`node web/test/explainers.mjs` runs the same visual assertions on a local server without a relayer or transactions. It is useful during page development; the full check is `node web/test/e2e.mjs` against Arc testnet.

Additional small checks are `node web/test/unit.mjs`, `node web/test/rpc.mjs`, `node web/test/server.mjs` and `node web/test/ip-limit.mjs`.

## Verification boundaries

- Foundry tests replace the SLH-DSA precompile and the native-USDC token view with explicit mocks. They validate contract control flow, replay/domain isolation and amount accounting, not cryptography. See `contracts/README.md` for each mocked test.
- The signer is independently implemented JavaScript, including SHA-256. Official ACVP data, an OpenSSL cross-test and actual Arc precompile calls check compatibility. No OpenSSL or external signing library is used by the signer itself.
- Native balances use eighteen decimals; the ERC-20 USDC view uses six. The UI uses only the ERC-20 view. The fractional-tail contract test keeps the native remainder intact.
- Relayer tests use test doubles for RPC, plus real HTTP listeners and a process-argument inspection with an explicitly marked fake key. Only the testnet and browser end-to-end scripts exercise actual transaction submission.
- The read-only precompile check accesses mainnet solely with `eth_call`. There is no mainnet write path, remote hosting step or repository push step.

Primary standard: [NIST FIPS 205](https://doi.org/10.6028/NIST.FIPS.205). Official vector sources and upstream digests are recorded under `signer/test/vectors/`.
