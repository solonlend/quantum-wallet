// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice One immutable SLH-DSA-SHA2-128s public key controls this wallet.
contract QuantumWallet {
    error InvalidPublicKeyLength();
    error BadSignature();
    error Expired();
    address public constant VERIFIER = 0x1800000000000000000000000000000000000004;
    bytes32 public constant DOMAIN_TYPEHASH = keccak256("SolonQuantumWallet.execute.v1");
    bytes16 public immutable pkSeed;
    bytes16 public immutable pkRoot;
    uint256 public nonce;
    event Executed(uint256 nonce, address indexed to, uint256 value, bytes32 dataHash, bytes32 sigHash);

    constructor(bytes memory vk) {
        if (vk.length != 32) revert InvalidPublicKeyLength();
        bytes16 seed;
        bytes16 root;
        assembly {
            seed := mload(add(vk, 32))
            root := mload(add(vk, 48))
        }
        pkSeed = seed;
        pkRoot = root;
    }

    function publicKey() public view returns (bytes memory) {
        return abi.encodePacked(pkSeed, pkRoot);
    }

    receive() external payable {}

    function digestFor(address to, uint256 value, bytes memory data, uint256 deadline) public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, block.chainid, address(this), nonce, to, value, keccak256(data), deadline)
        );
    }

    function execute(address to, uint256 value, bytes calldata data, uint256 deadline, bytes calldata sig) external {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = digestFor(to, value, data, deadline);
        (bool verified, bytes memory result) = VERIFIER.staticcall(
            abi.encodeWithSignature(
                "verifySlhDsaSha2128s(bytes,bytes,bytes)", publicKey(), abi.encodePacked(digest), sig
            )
        );
        // Require the one canonical ABI encoding of true. Empty accounts, short
        // responses, extra words and noncanonical bools all fail closed.
        if (!verified || result.length != 32) revert BadSignature();
        uint256 answer;
        assembly { answer := mload(add(result, 32)) }
        if (answer != 1) revert BadSignature();
        uint256 consumedNonce = nonce++;
        (bool success, bytes memory reason) = to.call{value: value}(data);
        if (!success) {
            assembly { revert(add(reason, 32), mload(reason)) }
        }
        emit Executed(consumedNonce, to, value, keccak256(data), keccak256(sig));
    }
}
