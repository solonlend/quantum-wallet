// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QuantumWallet} from "./QuantumWallet.sol";

contract QuantumWalletFactory {
    error InvalidPublicKeyLength();
    error WalletAlreadyExists();
    mapping(address => bool) public isWallet;
    event WalletCreated(address indexed wallet, bytes vk);

    function createWallet(bytes memory vk) external returns (address wallet) {
        if (vk.length != 32) revert InvalidPublicKeyLength();
        if (isWallet[predict(vk)]) revert WalletAlreadyExists();
        wallet = address(new QuantumWallet{salt: keccak256(vk)}(vk));
        isWallet[wallet] = true;
        emit WalletCreated(wallet, vk);
    }

    function predict(bytes memory vk) public view returns (address) {
        if (vk.length != 32) revert InvalidPublicKeyLength();
        bytes32 initHash = keccak256(abi.encodePacked(type(QuantumWallet).creationCode, abi.encode(vk)));
        return
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), keccak256(vk), initHash)))));
    }
}
