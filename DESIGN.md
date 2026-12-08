# Quantum Wallet: v1 design (demo, Arc testnet)

Status: approved for build 2026-12-07. Scope is a public showcase, not a product.

## 1. What it is

A web page where anyone creates a wallet whose only key is a post-quantum key
(SLH-DSA-SHA2-128s, FIPS 205), receives test USDC and sends it. Every outgoing
transfer is authorised by an SLH-DSA signature that Arc verifies on-chain with its
native precompile. No MetaMask, no ECDSA key held by the user, no real money.

Fixed design decisions:
- Concept and wording: "quantum-resistant wallet". The word "vault" does not appear in the UI.
- Each user creates their own contract; no shared pool; nobody else has any authority over it.
- Demo runs on Arc testnet with faucet USDC. No real funds anywhere.
- UI style follows the ShadowPaper site.

## 2. Verified baseline (read on 2026-12-07, primary sources)

| Fact | Evidence |
|---|---|
| Precompile `0x1800000000000000000000000000000000000004`, `verifySlhDsaSha2128s(bytes vk, bytes msg, bytes sig) view returns (bool)` | docs.arc.io execution-layer page (address); eth_call on mainnet 5042 and testnet 5042002 |
| A signature made by OpenSSL 4.1 (`SLH-DSA-SHA2-128s`, pure mode, empty context) over a raw message returns `true`; changed message, flipped signature bit, or context-prefixed message return `false` | eth_call, both networks |
| vk = 32 bytes (PK.seed ‖ PK.root), sig = 7,856 bytes | same |
| One verification call ≈ 382,516 gas (estimateGas, real signature); gas price 25 gwei → ≈ 0.0096 USDC | same |
| Testnet RPC `https://rpc.testnet.arc.io`, chain id 5042002, block gas limit 30,000,000 | RPC |
| Testnet USDC ERC-20 view `0x3600000000000000000000000000000000000000`, 6 decimals; native balance is the same money with 18 decimals | RPC `decimals()` |
| A call to a non-precompile address in that range reverts `OpcodeNotFound` | RPC |

Not verified yet: gas of a full `execute` through the wallet contract; browser signing time.

## 3. Components

```
Browser page ──(HTTPS JSON)──> Relayer ──(tx, pays gas)──> QuantumWalletFactory ──create2──> QuantumWallet (one per user)
   │  SLH-DSA key in localStorage                                   │                               │
   │  signs intents in a Web Worker                                 │                               └─ staticcall precompile 0x1800…0004
   └──(read-only JSON-RPC)──> Arc testnet                           └─ predict(vk) is a pure function of vk
```

1. `contracts/` (Foundry): `QuantumWallet.sol`, `QuantumWalletFactory.sol`.
2. `signer/`: dependency-free JavaScript SLH-DSA-SHA2-128s (keygen, sign, verify) written from FIPS 205, with its own synchronous SHA-256. Runs in Node (tests) and in a Web Worker (page).
3. `relayer/`: small HTTP service. Submits `createWallet`, `execute` and faucet drips. Holds one testnet-only ECDSA key that only pays gas.
4. `web/`: static single page.

## 4. Contract behaviour

### QuantumWallet
- Storage: `bytes32 pkSeed`, `bytes32 pkRoot` (set once at creation, never changeable), `uint256 nonce`.
- `execute(address to, uint256 value, bytes data, uint256 deadline, bytes sig)`, callable by anyone:
  1. `block.timestamp <= deadline` else revert `Expired`.
  2. `digest = keccak256(abi.encode(DOMAIN_TYPEHASH, block.chainid, address(this), nonce, to, value, keccak256(data), deadline))`.
  3. `verifier.verifySlhDsaSha2128s(abi.encodePacked(pkSeed, pkRoot), abi.encodePacked(digest), sig)` must return `true`, else revert `BadSignature`. A failed or malformed precompile return also reverts.
  4. `nonce++` before the external call.
  5. `to.call{value: value}(data)`; bubble up revert data on failure.
  6. Emit `Executed(nonce, to, value, keccak256(data), keccak256(sig))`, where `nonce` is the value that was consumed (the pre-increment value; 0 for the first transfer).
- `receive() external payable`.
- View helpers: `publicKey()`, `nonce()`, `digestFor(to, value, data, deadline)`.
- No owner, no admin, no upgrade, no delegatecall, no recovery, no ECDSA path.

### QuantumWalletFactory
- `createWallet(bytes vk)`: requires `vk.length == 32`; deploys with CREATE2, salt `keccak256(vk)`; reverts if it exists; emits `WalletCreated(wallet, vk)`. No signature needed: the address commits to the key, so creating someone's wallet for them is harmless.
- `predict(bytes vk) view returns (address)`.

### Field dictionary

| Field | Type | Unit / note |
|---|---|---|
| `vk` | bytes (32) | PK.seed(16) ‖ PK.root(16) |
| `sig` | bytes (7,856) | SLH-DSA-SHA2-128s, pure mode, empty context, message = 32-byte digest |
| `nonce` | uint256 | per wallet, starts at 0, +1 per successful execute |
| `deadline` | uint256 | unix seconds |
| `value` | uint256 | native USDC, 18 decimals. The page does not use it (always 0) |
| USDC amount in `data` | uint256 | ERC-20 `transfer` on `0x3600…0000`, 6 decimals. The page shows and sends only this view |
| `DOMAIN_TYPEHASH` | bytes32 | `keccak256("SolonQuantumWallet.execute.v1")` |

Amount rule: the page reads `balanceOf` on the 6-decimal ERC-20 view and sends ERC-20 `transfer` calls. It never mixes the 18-decimal native figure into user-facing numbers. Tests include a balance that is not aligned to 1e12 in native units.

## 5. User journey (each arrow is an acceptance case)

```mermaid
flowchart TD
  A[Open page] --> B{Key in this browser?}
  B -- no --> C[Create wallet: generate key in worker]
  C --> D[Show address = factory.predict(vk); prompt key backup download]
  D --> E[Relayer: createWallet(vk)]
  E -- ok --> F[Wallet home: address, balance]
  E -- relayer down / rate limited --> E2[Clear error, retry button; key is kept]
  B -- yes --> F
  F --> G[Get 0.2 test USDC: relayer faucet drip]
  F --> G3[Claim from Circle faucet to the wallet address; balance refreshes on return]
  G3 --> F
  G -- ok --> F
  G -- limit reached --> G2[Message with cooldown]
  F --> H[Send: recipient + amount]
  H -- invalid address / amount > balance --> H2[Inline validation]
  H --> I[Worker signs digest; progress shown]
  I --> J[Relayer simulates then submits execute]
  J -- success --> K[Receipt: tx link, signature preview, verification gas]
  J -- BadSignature / Expired / revert --> J2[Error shown with reason; nothing spent]
  F --> L[Export key file] 
  F --> M[Import key file on another browser] --> F
  F --> N[How it works + what it does not solve]
```

## 6. Relayer

- Endpoints: `POST /create {vk}`, `POST /faucet {wallet}`, `POST /execute {wallet,to,value,data,deadline,sig}`, `GET /health`.
- Before sending any transaction it runs `eth_call` with the same calldata and refuses on revert.
- `/execute` only relays to wallets created by our factory.
- Limits: per-IP and per-wallet rate limits; faucet drip 0.2 test USDC, once per wallet per 24 h (the page also links to Circle's public faucet, which funds the wallet address directly and is the main path for more than a first try); global daily cap on transactions; refuses everything when its own balance is under a floor; stops after 3 consecutive send failures until restarted (circuit breaker).
- Key read from a file outside the repo (mode 600); never logged, never in argv.
- The relayer can censor or delay; it cannot move funds or alter a transfer. The page says so.

## 7. Page content

Sections: wallet (create / receive / send / history of this session), "How it works" (key → digest → 7,856-byte signature → on-chain verification, with the live values of the user's last transfer), "Classical wallet vs this wallet under a quantum attacker", "What this does not solve" (transaction submission and Arc consensus still use classical signatures; contract wallet + relayer, not a native account; unaudited demo; lose the key file and the funds are gone), and a line that the same contracts deploy unchanged on Arc mainnet, where the precompile is also live.

English UI.

## 7.1 Explainer animations

Two looping in-page animations, drawn with inline SVG + CSS/JS (no libraries, no GIF files), placed above "Follow the signature".
Each has 4 scenes with a one-line caption, step dots, play/pause, and a static step-through when `prefers-reduced-motion` is set. Both must read clearly at 390 px width.

A. "How a quantum computer breaks a classical wallet" (labelled: hypothetical, no such machine exists today)
1. A classical wallet sends a transaction; its public key becomes visible on-chain.
2. A quantum computer runs Shor's algorithm on that public key and derives the private key.
3. The attacker signs a transfer with the recovered key; the chain accepts it as valid.
4. The balance drains to the attacker.

B. "The same attack against this wallet"
1. The contract stores only the SLH-DSA public key: the root of a hash tree. There is no elliptic-curve key that can move funds.
2. The quantum computer has no shortcut from the root back to the secret values; only generic search remains (category 1, see "The boundary matters").
3. The attacker submits a forged signature; Arc's precompile returns false; the wallet rejects it.
4. The owner signs: reveals selected secret values and the hash path; hashing leads back to the root; the transfer executes.

Wording stays within the facts in section 7 and "The boundary matters"; no claim of unbreakability.

## 7.2 Brand and hosting

The public demo is hosted under the ShadowPaper site at the path `/quantum/`. The header and footer use the unmodified ShadowPaper mark (`https://www.shadowpaper.xyz/brand/shadowpaper-mark.svg`, stored as `web/assets/shadowpaper-mark.svg`). The page uses relative URLs so it works under a sub-path, and the page server takes the client address from a local reverse proxy only when `TRUST_PROXY=1`.

## 8. Out of scope for v1

Mainnet deployment, real funds, ERC-4337, multiple signature schemes, key recovery, mobile-specific layout, tokens other than USDC, hosting (see section 7.2).

## 9. Open items

- Browser signing time for 128s (expected seconds; measured in build).
- Relayer funding: testnet USDC from the Circle faucet to the relayer address.
