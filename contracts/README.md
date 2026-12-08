# Quantum wallet contracts

Run `forge test` from this directory. Compilation is offline. The `solc` shell
script uses an already installed `$HOME/.solcx/solc-v0.8.20` and fails if absent;
it never installs or downloads a compiler. The vendored forge-std source and
licenses are vendored under `lib/forge-std/`.

`out/QuantumWallet.sol/QuantumWallet.json` and
`out/QuantumWalletFactory.sol/QuantumWalletFactory.json` contain ABI and deployment
bytecode (`bytecode.object`). Build outputs are not source-controlled.

The wallet constructor accepts `bytes vk` of exactly 32 bytes. `pkSeed` and `pkRoot`
are immutable `bytes16` halves, matching the design field dictionary. `digestFor`
uses `keccak256(abi.encode(DOMAIN_TYPEHASH, block.chainid, address(this), nonce,
to, value, keccak256(data), deadline))`; `DOMAIN_TYPEHASH` is
`keccak256("SolonQuantumWallet.execute.v1")`. Sign the raw 32-byte digest with
pure SLH-DSA-SHA2-128s and empty context. The precompile performs the cryptographic
verification; the contract strictly accepts only a successful call returning one
canonical ABI bool word equal to true.

Factory API: `createWallet(bytes) returns (address)`, `predict(bytes) returns
(address)`, `isWallet(address) returns (bool)`. Wallet API: `publicKey()`,
`pkSeed()`, `pkRoot()`, `nonce()`, `digestFor(address,uint256,bytes,uint256)` and
`execute(address,uint256,bytes,uint256,bytes)`. `Executed` records the consumed
nonce (the pre-increment value: the first successful execution emits 0, the next 1), indexed recipient, native value,
calldata hash and signature hash. `WalletCreated` records indexed wallet and key.
The stored nonce is incremented before the external call to prevent signature
replay during reentry. Reverting the target call rolls back that increment.

## Local test scope and substitutions

These tests validate contract control flow and domain binding, not SLH-DSA
cryptographic correctness or live Arc behavior. No test here uses a real SLH-DSA
signature. `VerifierMock` accepts a deterministic commitment to the exact key and
digest; its short test signatures are not SLH-DSA signatures. Real verification
belongs to the signer's onchain checks and the testnet end-to-end check.

The following tests call the commitment-based verifier installed with `vm.etch`:

- `testCorrectMockSignatureExecutes`
- `testExactDeadlineSucceeds`
- `testExecutionEmitsReceiptWithConsumedNonce`
- `testConsecutiveExecutionsEmitConsumedNoncesZeroThenOne`
- `testReentryCannotSpendTheSameSignatureTwice`
- `testTargetRevertBubblesAndRollsBackNonceAndBalance`
- `testReplaySameSignatureFails`
- `testWrongNonceFails`
- `testWrongSignatureFails`
- `testSignatureForOtherWalletFailsEvenWithSameKey`
- `testSignatureForOtherPublicKeyFails`
- `testDifferentChainIdFails`
- `testChangedRecipientFails`
- `testChangedValueFails`
- `testChangedCalldataFails`
- `testChangedDeadlineFails`
- `testFuzzERC20TransferPreservesNativeDustAndBothViews`
- `testFractionalNativeTransferPreservesBothViews`

`testEmptyVerifierReturnFailsClosed`, `testMalformedVerifierBoolFailsClosed`,
`testOversizedVerifierReturnFailsClosed` and `testRevertingVerifierFailsClosed`
substitute deliberately hostile verifier code. `testMissingVerifierFailsClosed`
removes verifier code. The factory tests, digest/key assertions, native receive
test and expired-request rejection do not rely on verifier behavior.

The fractional balance tests additionally install `NativeUSDCViewMock` at
`0x3600000000000000000000000000000000000000`. It simulates the six-decimal view
with `balanceOf(account) = account.balance / 1e12`, and uses Foundry balance
cheatcodes to simulate an ERC-20 transfer's native balance changes. Both views
are asserted before/after transfer, with nonzero sub-micro-USDC native remainders.
This simulation does not establish the live precompile's rounding semantics.
