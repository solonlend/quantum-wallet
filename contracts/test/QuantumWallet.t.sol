// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {QuantumWallet} from "../src/QuantumWallet.sol";
import {QuantumWalletFactory} from "../src/QuantumWalletFactory.sol";

// TEST ONLY: commitment-based stand-in, not a cryptographic SLH-DSA verifier.
// Its acceptance binds the public key and exact digest, so domain mutations fail.
contract VerifierMock {
    function verifySlhDsaSha2128s(bytes calldata key, bytes calldata message, bytes calldata sig)
        external
        pure
        returns (bool)
    {
        return keccak256(sig) == keccak256(abi.encodePacked(keccak256(abi.encode(key, message))));
    }
}

contract Target {
    uint256 public calls;

    function act() external payable {
        calls++;
    }
}

contract ReentrantTarget {
    QuantumWallet internal wallet;
    bytes internal payload;
    uint256 public calls;
    bool public replaySucceeded;

    function arm(QuantumWallet wallet_, bytes memory payload_) external {
        wallet = wallet_;
        payload = payload_;
    }

    function act() external payable {
        calls++;
        if (calls == 1) (replaySucceeded,) = address(wallet).call(payload);
    }
}

contract RevertingTarget {
    error TargetRejected(uint256 code);

    function act() external payable {
        revert TargetRejected(17);
    }
}

contract EmptyVerifier {
    fallback() external {
        assembly { return(0, 0) }
    }
}

contract MalformedVerifier {
    fallback() external {
        assembly {
            mstore(0, 2)
            return(0, 32)
        }
    }
}

contract OversizedVerifier {
    fallback() external {
        assembly {
            mstore(0, 1)
            return(0, 64)
        }
    }
}

contract RevertingVerifier {
    fallback() external {
        revert("verifier failed");
    }
}

// TEST ONLY: simulates Arc's coupled balance views. deal moves native balances;
// balanceOf floors only the ERC-20 view. This is not evidence of live Arc behavior.
contract NativeUSDCViewMock {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function balanceOf(address account) external view returns (uint256) {
        return account.balance / 1e12;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        uint256 nativeAmount = amount * 1e12;
        require(msg.sender.balance >= nativeAmount, "insufficient balance");
        VM.deal(msg.sender, msg.sender.balance - nativeAmount);
        VM.deal(to, to.balance + nativeAmount);
        return true;
    }
}

contract QuantumWalletTest is Test {
    QuantumWalletFactory internal factory;
    bytes internal vk = abi.encodePacked(bytes16(uint128(123)), bytes16(uint128(456)));

    function setUp() public {
        factory = new QuantumWalletFactory();
    }

    function testFactoryPredictsAddressAndRegistersWallet() public {
        address predicted = factory.predict(vk);
        assertFalse(factory.isWallet(predicted));
        address deployed = factory.createWallet(vk);
        assertEq(deployed, predicted);
        assertTrue(factory.isWallet(deployed));
        assertEq(QuantumWallet(payable(deployed)).publicKey(), vk);
        assertEq(QuantumWallet(payable(deployed)).nonce(), 0);
    }

    function testFactoryRejectsShortKey() public {
        vm.expectRevert();
        factory.createWallet(new bytes(31));
    }

    function testFactoryPredictRejectsLongKey() public {
        vm.expectRevert();
        factory.predict(new bytes(33));
    }

    function testWalletConstructorRejectsInvalidKey() public {
        vm.expectRevert();
        new QuantumWallet(new bytes(0));
    }

    function testFactoryRejectsDuplicateKey() public {
        factory.createWallet(vk);
        vm.expectRevert(bytes4(keccak256("WalletAlreadyExists()")));
        factory.createWallet(vk);
    }
}

contract ExecutionTest is Test {
    event Executed(uint256 nonce, address indexed to, uint256 value, bytes32 dataHash, bytes32 sigHash);
    address internal constant VERIFIER = 0x1800000000000000000000000000000000000004;
    QuantumWallet internal wallet;
    Target internal target;
    bytes internal vk = abi.encodePacked(bytes16(uint128(123)), bytes16(uint128(456)));
    uint256 internal deadline;

    function setUp() public {
        wallet = new QuantumWallet(vk);
        target = new Target();
        deadline = block.timestamp + 100;
        vm.deal(address(wallet), 2 ether);
        vm.etch(VERIFIER, address(new VerifierMock()).code);
    }

    function signed(bytes32 digest) internal view returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(vk, abi.encodePacked(digest))));
    }

    function testCorrectMockSignatureExecutes() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes32 digest = wallet.digestFor(address(target), 123, data, deadline);
        wallet.execute(address(target), 123, data, deadline, signed(digest));
        assertEq(wallet.nonce(), 1);
        assertEq(target.calls(), 1);
        assertEq(address(target).balance, 123);
    }

    function testExpiredSignatureFailsWithoutSpending() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.warp(deadline + 1);
        vm.expectRevert(bytes4(keccak256("Expired()")));
        wallet.execute(address(target), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 0);
    }

    function testExactDeadlineSucceeds() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.warp(deadline);
        wallet.execute(address(target), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 1);
    }

    function testReentryCannotSpendTheSameSignatureTwice() public {
        ReentrantTarget attacker = new ReentrantTarget();
        bytes memory data = abi.encodeCall(ReentrantTarget.act, ());
        bytes memory sig = signed(wallet.digestFor(address(attacker), 123, data, deadline));
        attacker.arm(wallet, abi.encodeCall(QuantumWallet.execute, (address(attacker), 123, data, deadline, sig)));
        wallet.execute(address(attacker), 123, data, deadline, sig);
        assertFalse(attacker.replaySucceeded());
        assertEq(attacker.calls(), 1);
        assertEq(address(attacker).balance, 123);
        assertEq(wallet.nonce(), 1);
    }

    function assertBadVerifier(address replacement) internal {
        vm.etch(VERIFIER, replacement.code);
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 0);
        assertEq(address(target).balance, 0);
    }

    function testEmptyVerifierReturnFailsClosed() public {
        assertBadVerifier(address(new EmptyVerifier()));
    }

    function testMalformedVerifierBoolFailsClosed() public {
        assertBadVerifier(address(new MalformedVerifier()));
    }

    function testOversizedVerifierReturnFailsClosed() public {
        assertBadVerifier(address(new OversizedVerifier()));
    }

    function testRevertingVerifierFailsClosed() public {
        assertBadVerifier(address(new RevertingVerifier()));
    }

    function testMissingVerifierFailsClosed() public {
        assertBadVerifier(address(0xbad));
    }

    function testTargetRevertBubblesAndRollsBackNonceAndBalance() public {
        RevertingTarget rejector = new RevertingTarget();
        bytes memory data = abi.encodeCall(RevertingTarget.act, ());
        bytes memory sig = signed(wallet.digestFor(address(rejector), 123, data, deadline));
        uint256 balanceBefore = address(wallet).balance;
        vm.expectRevert(abi.encodeWithSelector(RevertingTarget.TargetRejected.selector, 17));
        wallet.execute(address(rejector), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 0);
        assertEq(address(wallet).balance, balanceBefore);
        assertEq(address(rejector).balance, 0);
    }

    function testExecutionEmitsReceiptWithConsumedNonce() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectEmit(true, false, false, true, address(wallet));
        emit Executed(0, address(target), 123, keccak256(data), keccak256(sig));
        wallet.execute(address(target), 123, data, deadline, sig);
    }

    function testConsecutiveExecutionsEmitConsumedNoncesZeroThenOne() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        for (uint256 consumedNonce; consumedNonce < 2; consumedNonce++) {
            bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
            vm.expectEmit(true, false, false, true, address(wallet));
            emit Executed(consumedNonce, address(target), 123, keccak256(data), keccak256(sig));
            wallet.execute(address(target), 123, data, deadline, sig);
            assertEq(wallet.nonce(), consumedNonce + 1);
        }
        assertEq(target.calls(), 2);
    }

    function testWalletReceivesNativeUSDC() public {
        vm.deal(address(this), 2 ether);
        uint256 beforeBalance = address(wallet).balance;
        (bool ok,) = address(wallet).call{value: 1000000000000000001}("");
        assertTrue(ok);
        assertEq(address(wallet).balance, beforeBalance + 1000000000000000001);
    }

    function testDigestMatchesExactAbiDomainEncoding() public view {
        bytes memory data = hex"12345678";
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("SolonQuantumWallet.execute.v1"),
                block.chainid,
                address(wallet),
                uint256(0),
                address(target),
                uint256(123),
                keccak256(data),
                deadline
            )
        );
        assertEq(wallet.digestFor(address(target), 123, data, deadline), expected);
        assertEq(wallet.pkSeed(), bytes16(uint128(123)));
        assertEq(wallet.pkRoot(), bytes16(uint128(456)));
    }

    function testReplaySameSignatureFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        wallet.execute(address(target), 123, data, deadline, sig);
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 1);
        assertEq(target.calls(), 1);
    }

    function testWrongNonceFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes32 digest = keccak256(
            abi.encode(
                keccak256("SolonQuantumWallet.execute.v1"),
                block.chainid,
                address(wallet),
                uint256(1),
                address(target),
                uint256(123),
                keccak256(data),
                deadline
            )
        );
        bytes memory sig = signed(digest);
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
        assertEq(wallet.nonce(), 0);
    }

    function testWrongSignatureFails() public {
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, abi.encodeCall(Target.act, ()), deadline, hex"00");
        assertEq(wallet.nonce(), 0);
    }

    function testSignatureForOtherWalletFailsEvenWithSameKey() public {
        QuantumWallet other = new QuantumWallet(vk);
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(other.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
    }

    function testSignatureForOtherPublicKeyFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes32 digest = wallet.digestFor(address(target), 123, data, deadline);
        bytes memory otherKey = abi.encodePacked(bytes16(uint128(789)), bytes16(uint128(456)));
        bytes memory sig = abi.encodePacked(keccak256(abi.encode(otherKey, abi.encodePacked(digest))));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
    }

    function testDifferentChainIdFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.chainId(block.chainid + 1);
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline, sig);
    }

    function testChangedRecipientFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(0xabc), 123, data, deadline, sig);
    }

    function testChangedValueFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 124, data, deadline, sig);
    }

    function testChangedCalldataFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, hex"00", deadline, sig);
    }

    function testChangedDeadlineFails() public {
        bytes memory data = abi.encodeCall(Target.act, ());
        bytes memory sig = signed(wallet.digestFor(address(target), 123, data, deadline));
        vm.expectRevert(QuantumWallet.BadSignature.selector);
        wallet.execute(address(target), 123, data, deadline + 1, sig);
    }

    function testFuzzERC20TransferPreservesNativeDustAndBothViews(uint64 remainder) public {
        uint256 dust = bound(remainder, 1, 1e12 - 1);
        address usdc = 0x3600000000000000000000000000000000000000;
        vm.etch(usdc, address(new NativeUSDCViewMock()).code);
        NativeUSDCViewMock view6 = NativeUSDCViewMock(usdc);
        address recipient = address(0xabc);
        vm.deal(address(wallet), 1 ether + dust);
        vm.deal(recipient, 2e12 + 7);
        assertEq(address(wallet).balance, 1 ether + dust);
        assertEq(view6.balanceOf(address(wallet)), 1_000_000);
        assertEq(recipient.balance, 2e12 + 7);
        assertEq(view6.balanceOf(recipient), 2);
        bytes memory data = abi.encodeCall(NativeUSDCViewMock.transfer, (recipient, 123457));
        bytes memory sig = signed(wallet.digestFor(usdc, 0, data, deadline));
        wallet.execute(usdc, 0, data, deadline, sig);
        assertEq(address(wallet).balance, 876543e12 + dust);
        assertEq(view6.balanceOf(address(wallet)), 876543);
        assertEq(recipient.balance, 123459e12 + 7);
        assertEq(view6.balanceOf(recipient), 123459);
    }

    function testFractionalNativeTransferPreservesBothViews() public {
        address usdc = 0x3600000000000000000000000000000000000000;
        vm.etch(usdc, address(new NativeUSDCViewMock()).code);
        NativeUSDCViewMock view6 = NativeUSDCViewMock(usdc);
        address recipient = address(0xabc);
        vm.deal(address(wallet), 2 ether + 9);
        vm.deal(recipient, 0);
        uint256 value = 1 ether + 1;
        bytes memory sig = signed(wallet.digestFor(recipient, value, "", deadline));
        wallet.execute(recipient, value, "", deadline, sig);
        assertEq(address(wallet).balance, 1 ether + 8);
        assertEq(view6.balanceOf(address(wallet)), 1_000_000);
        assertEq(recipient.balance, 1 ether + 1);
        assertEq(view6.balanceOf(recipient), 1_000_000);
    }
}
