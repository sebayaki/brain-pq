// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {BrainPQFactory} from "../src/BrainPQFactory.sol";
import {BrainPQVault} from "../src/BrainPQVault.sol";
import {TestPQVerifier} from "./fixtures/TestPQVerifier.sol";

import {PreparedKeyFixture} from "./fixtures/PreparedKeyFixture.sol";
import {MLDSAKey} from "../src/MLDSAKey.sol";

interface TestVm {
    function deal(address account, uint256 balance) external;
    function expectRevert(bytes calldata reason) external;
    function expectRevert(bytes4 selector) external;
    function expectEmit(address emitter) external;
    function prank(address sender) external;
    function chainId(uint256 newChainId) external;
    function warp(uint256 newTimestamp) external;
}

/// Moves balances but returns false, so a withdrawal treats every transfer as failed.
contract FalseReturningToken {
    mapping(address => uint256) public balanceOf;

    constructor() {
        balanceOf[msg.sender] = 100;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return false;
    }
}

/// On a payment or an empty call, sends each prepared calldata to the vault. Keeps the nonce it saw there
/// and the start of each answer.
contract Reentrant {
    BrainPQVault private immutable vault;
    bytes[] private submissions;
    uint256 public nonceSeen;
    bytes4[] public answers;

    constructor(BrainPQVault vault_) {
        vault = vault_;
    }

    function prepare(bytes[] calldata submissions_) external {
        submissions = submissions_;
    }

    receive() external payable {
        nonceSeen = vault.nonce();
        for (uint256 i; i < submissions.length; ++i) {
            (, bytes memory answer) = address(vault).call(submissions[i]);
            answers.push(bytes4(answer));
        }
    }
}

/// Pays its balance to the caller with the gas of a plain transfer, as a token that unwraps to ether does.
contract Refunder {
    function refund() external {
        payable(msg.sender).transfer(address(this).balance);
    }
}

/// Sends each calldata to the vault in one transaction, as a wallet that batches calls does.
contract Batch {
    function submit(address vault, bytes[] calldata submissions) external {
        for (uint256 i; i < submissions.length; ++i) {
            (bool ok,) = vault.call(submissions[i]);
            require(ok);
        }
    }
}

contract BrainPQTest is PreparedKeyFixture {
    TestVm private constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant RECIPIENT = address(0xbeef);

    TestPQVerifier private slh;
    TestPQVerifier private ml;
    BrainPQFactory private factory;
    BrainPQVault private vault;
    FalseReturningToken private token;
    bytes private slhKey;
    bytes private mlKey;

    function setUp() public {
        // Forge starts at timestamp 1, where the only earlier deadline is zero.
        vm.warp(1_800_000_000);
        slh = new TestPQVerifier(0x01);
        ml = new TestPQVerifier(0x02);
        factory = new BrainPQFactory(slh, ml);
        slhKey = abi.encode(bytes32("SLH test key"));
        bytes memory raw = wireKey();
        mlKey = this.prepare(raw);
        vm.deal(address(this), 10 ether);
        vault = factory.createVault(keccak256(slhKey), keccak256(mlKey), raw);
        token = new FalseReturningToken();
    }

    function testCreationUsesPredictedAddress() public {
        bytes32 slhHash = keccak256("second public key");
        bytes32 mlHash = keccak256(mlKey);
        address predicted = factory.predictVault(slhHash, mlHash);
        require(predicted.code.length == 0 && predicted != address(vault));
        bytes memory raw = wireKey();
        BrainPQVault created = factory.createVault(slhHash, mlHash, raw);
        require(address(created) == predicted && predicted.code.length > 0);
        require(created.slhKeyHash() == slhHash && created.mlKeyHash() == mlHash);
        require(address(created.slhVerifier()) == address(slh) && address(created.mlVerifier()) == address(ml));
        vm.expectRevert(abi.encodeWithSelector(BrainPQFactory.VaultAlreadyExists.selector, predicted));
        factory.createVault{gas: 100_000}(slhHash, mlHash, raw);
    }

    function testRejectsEmptyCommitmentsAndInvalidKey() public {
        bytes32 a = keccak256("unused SLH key");
        bytes memory raw = wireKey();
        bytes32 b = keccak256(mlKey);
        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault(bytes32(0), b, raw);
        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault(a, bytes32(0), raw);
        vm.expectRevert(MLDSAKey.InvalidMLPublicKey.selector);
        factory.createVault(a, b, "");
        require(factory.predictVault(a, b).code.length == 0);
    }

    function testRejectsMismatchedMLCommitmentBeforeDeployment() public {
        bytes32 slhHash = keccak256("new vault");
        bytes memory raw = wireKey();
        bytes32 wrongHash = keccak256(raw);

        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault(slhHash, wrongHash, raw);

        require(factory.predictVault(slhHash, wrongHash).code.length == 0);
        require(factory.predictVault(slhHash, keccak256(mlKey)).code.length == 0);
    }

    function testCreationRejectsAttachedEther() public {
        bytes32 slhHash = keccak256("another public key");
        bytes32 mlHash = keccak256(mlKey);
        bytes memory data = abi.encodeCall(factory.createVault, (slhHash, mlHash, wireKey()));
        (bool accepted,) = address(factory).call{value: 1 wei}(data);
        require(!accepted && address(factory).balance == 0);
        require(factory.predictVault(slhHash, mlHash).code.length == 0);
    }

    function testFactoryRequiresDistinctContractVerifiers() public {
        vm.expectRevert(BrainPQVault.InvalidVerifiers.selector);
        new BrainPQFactory(slh, slh);
        vm.expectRevert(BrainPQVault.InvalidVerifiers.selector);
        new BrainPQFactory(slh, TestPQVerifier(address(0xdead)));
    }

    function ethWithdrawal() private view returns (BrainPQVault.Withdrawal memory) {
        return BrainPQVault.Withdrawal(
            BrainPQVault.AssetKind.ETH, address(0), RECIPIENT, 1 ether, 0, 0, block.timestamp + 1 days
        );
    }

    function tokenCall() private view returns (BrainPQVault.Call memory) {
        bytes memory data = abi.encodeCall(token.transfer, (RECIPIENT, 60));
        return BrainPQVault.Call(address(token), 0, data, address(this), 0, block.timestamp + 1 days);
    }

    function signatures(BrainPQVault.Withdrawal memory w) private view returns (bytes memory, bytes memory) {
        return signatures(vault.withdrawalDigest(w));
    }

    function signatures(BrainPQVault.Call memory c) private view returns (bytes memory, bytes memory) {
        return signatures(vault.callDigest(c));
    }

    function signatures(bytes32 digest) private view returns (bytes memory, bytes memory) {
        return (slh.signature(slhKey, digest, 7856), ml.signature(mlKey, digest, 2420));
    }

    function fundVault() private {
        (bool ok,) = address(vault).call{value: 2 ether}("");
        require(ok);
    }

    function testWithdrawalPaysRecipientOnce() public {
        fundVault();
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        (bytes memory s, bytes memory m) = signatures(w);
        uint256 recipientBalance = RECIPIENT.balance;
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 1 && address(vault).balance == 1 ether);
        require(RECIPIENT.balance == recipientBalance + 1 ether);
        vm.expectRevert(BrainPQVault.InvalidNonce.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
    }

    function testTransferFailureLeavesSignedWithdrawalUsable() public {
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        (bytes memory s, bytes memory m) = signatures(w);
        vm.expectRevert(BrainPQVault.TransferFailed.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 0);
        fundVault();
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 1);
    }

    function testWithdrawalRequiresEachCommittedKeyAndSignature() public {
        fundVault();
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        (bytes memory s, bytes memory m) = signatures(w);
        vm.expectRevert(BrainPQVault.InvalidSLHSignature.selector);
        vault.withdraw(w, slhKey, new bytes(7856), mlKey, m);
        vm.expectRevert(BrainPQVault.InvalidMLSignature.selector);
        vault.withdraw(w, slhKey, s, mlKey, new bytes(2420));

        bytes memory otherKey = new bytes(32);
        bytes memory otherSig = slh.signature(otherKey, vault.withdrawalDigest(w), 7856);
        vm.expectRevert(BrainPQVault.InvalidSLHSignature.selector);
        vault.withdraw(w, otherKey, otherSig, mlKey, m);
        otherKey = new bytes(20544);
        otherSig = ml.signature(otherKey, vault.withdrawalDigest(w), 2420);
        vm.expectRevert(BrainPQVault.InvalidMLSignature.selector);
        vault.withdraw(w, slhKey, s, otherKey, otherSig);
        require(vault.nonce() == 0 && address(vault).balance == 2 ether);
    }

    function testWithdrawalRequiresRecipientAndCanonicalAssetFields() public {
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        w.recipient = address(0);
        expectInvalidWithdrawal(w);
        w.recipient = RECIPIENT;
        w.tokenId = 3;
        expectInvalidWithdrawal(w);
        w.kind = BrainPQVault.AssetKind.ERC20;
        w.token = address(slh);
        expectInvalidWithdrawal(w);
        w.kind = BrainPQVault.AssetKind.ERC721;
        w.amount = 2;
        expectInvalidWithdrawal(w);
    }

    function expectInvalidWithdrawal(BrainPQVault.Withdrawal memory w) private {
        (bytes memory s, bytes memory m) = signatures(w);
        vm.expectRevert(BrainPQVault.InvalidWithdrawal.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
    }

    function testWithdrawalEnforcesDeadlinesAndSignatureSizes() public {
        fundVault();
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        (bytes memory s, bytes memory m) = signatures(w);
        vm.expectRevert(BrainPQVault.InvalidSLHSignature.selector);
        vault.withdraw(w, slhKey, abi.encodePacked(s, bytes1(0)), mlKey, m);
        vm.expectRevert(BrainPQVault.InvalidMLSignature.selector);
        vault.withdraw(w, slhKey, s, mlKey, abi.encodePacked(m, bytes1(0)));
        w.deadline = block.timestamp - 1;
        (s, m) = signatures(w);
        vm.expectRevert(BrainPQVault.Expired.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 0);
        // The deadline itself is still in time.
        w.deadline = block.timestamp;
        (s, m) = signatures(w);
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 1);
    }

    function testDigestsMatchTypedDataAndScopeChainVaultAndFields() public {
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        BrainPQVault.Call memory c = BrainPQVault.Call(address(slh), 1, hex"1234", address(this), 2, 3);
        bytes32 domainType =
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
        bytes32 domain =
            keccak256(abi.encode(domainType, keccak256("BrainPQVault"), keccak256("1"), block.chainid, vault));
        bytes32 withdrawalType = keccak256(
            "Withdrawal(uint8 kind,address token,address recipient,uint256 amount,uint256 tokenId,uint256 nonce,uint256 deadline)"
        );
        bytes32 payload = keccak256(
            abi.encode(withdrawalType, uint8(w.kind), w.token, w.recipient, w.amount, w.tokenId, w.nonce, w.deadline)
        );
        bytes32 callType =
            keccak256("Call(address target,uint256 value,bytes data,address submitter,uint256 nonce,uint256 deadline)");
        bytes32 callPayload =
            keccak256(abi.encode(callType, c.target, c.value, keccak256(c.data), c.submitter, c.nonce, c.deadline));
        bytes32 digest = vault.withdrawalDigest(w);
        bytes32 callDigest = vault.callDigest(c);
        require(digest == keccak256(abi.encodePacked(hex"1901", domain, payload)));
        require(callDigest == keccak256(abi.encodePacked(hex"1901", domain, callPayload)));

        BrainPQVault another = factory.createVault(keccak256("another SLH key"), keccak256(mlKey), wireKey());
        require(another.withdrawalDigest(w) != digest && another.callDigest(c) != callDigest);
        w.recipient = address(0xabcd);
        c.data = hex"1235";
        bytes32 changed = vault.withdrawalDigest(w);
        bytes32 changedCall = vault.callDigest(c);
        require(changed != digest && changedCall != callDigest);
        vm.chainId(block.chainid + 1);
        require(vault.withdrawalDigest(w) != changed && vault.callDigest(c) != changedCall);
    }

    function testCallMovesTokenThatWithdrawalRejectsOnce() public {
        token.transfer(address(vault), 60);
        BrainPQVault.Withdrawal memory w = BrainPQVault.Withdrawal(
            BrainPQVault.AssetKind.ERC20, address(token), RECIPIENT, 60, 0, 0, block.timestamp + 1 days
        );
        (bytes memory s, bytes memory m) = signatures(w);
        vm.expectRevert(BrainPQVault.TransferFailed.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);

        BrainPQVault.Call memory c = tokenCall();
        (s, m) = signatures(c);
        vm.expectEmit(address(vault));
        emit BrainPQVault.Called(0, address(token), 0, c.data);
        vault.execute(c, slhKey, s, mlKey, m);
        require(vault.nonce() == 1 && token.balanceOf(RECIPIENT) == 60 && token.balanceOf(address(vault)) == 0);
        vm.expectRevert(BrainPQVault.InvalidNonce.selector);
        vault.execute(c, slhKey, s, mlKey, m);
    }

    function testCallFailureLeavesSignedCallUsable() public {
        BrainPQVault.Call memory c = tokenCall();
        (bytes memory s, bytes memory m) = signatures(c);
        vm.expectRevert(BrainPQVault.CallFailed.selector);
        vault.execute(c, slhKey, s, mlKey, m);
        require(vault.nonce() == 0);
        token.transfer(address(vault), 60);
        vault.execute(c, slhKey, s, mlKey, m);
        require(vault.nonce() == 1 && token.balanceOf(RECIPIENT) == 60);
    }

    function testCallRequiresNamedSubmitterContractTargetAndUnexpiredDeadline() public {
        token.transfer(address(vault), 60);
        BrainPQVault.Call memory c = tokenCall();
        (bytes memory s, bytes memory m) = signatures(c);
        vm.prank(RECIPIENT);
        vm.expectRevert(BrainPQVault.InvalidCall.selector);
        vault.execute(c, slhKey, s, mlKey, m);

        c.target = RECIPIENT;
        (s, m) = signatures(c);
        vm.expectRevert(BrainPQVault.InvalidCall.selector);
        vault.execute(c, slhKey, s, mlKey, m);

        c.target = address(token);
        c.deadline = block.timestamp - 1;
        (s, m) = signatures(c);
        vm.expectRevert(BrainPQVault.Expired.selector);
        vault.execute(c, slhKey, s, mlKey, m);
        require(vault.nonce() == 0 && token.balanceOf(address(vault)) == 60);
    }

    function testCallRequiresBothSignaturesOverTheSubmittedCall() public {
        token.transfer(address(vault), 60);
        BrainPQVault.Call memory c = tokenCall();
        (bytes memory s, bytes memory m) = signatures(c);
        vm.expectRevert(BrainPQVault.InvalidSLHSignature.selector);
        vault.execute(c, slhKey, new bytes(7856), mlKey, m);
        vm.expectRevert(BrainPQVault.InvalidMLSignature.selector);
        vault.execute(c, slhKey, s, mlKey, new bytes(2420));
        // The signatures cover the call data, which names who receives the tokens.
        c.data = abi.encodeCall(token.transfer, (address(this), 60));
        vm.expectRevert(BrainPQVault.InvalidSLHSignature.selector);
        vault.execute(c, slhKey, s, mlKey, m);
        require(vault.nonce() == 0 && token.balanceOf(address(vault)) == 60);
    }

    /// The next withdrawal and the next call, both valid, for `account` to submit while the first operation pays it.
    function nextSubmissions(Reentrant account) private view returns (bytes[] memory next) {
        next = new bytes[](2);
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        w.nonce = 1;
        (bytes memory s, bytes memory m) = signatures(w);
        next[0] = abi.encodeCall(vault.withdraw, (w, slhKey, s, mlKey, m));
        BrainPQVault.Call memory c = BrainPQVault.Call(address(account), 0, "", address(account), 1, w.deadline);
        (s, m) = signatures(c);
        next[1] = abi.encodeCall(vault.execute, (c, slhKey, s, mlKey, m));
    }

    /// The first operation had used its nonce before it paid `account`, and the vault refused both submissions.
    function requireBothRefused(Reentrant account) private view {
        require(account.nonceSeen() == 1 && vault.nonce() == 1);
        require(account.answers(0) == BrainPQVault.Reentrancy.selector);
        require(account.answers(1) == BrainPQVault.Reentrancy.selector);
    }

    function testCallTargetCannotStartAWithdrawalOrCall() public {
        fundVault();
        Reentrant target = new Reentrant(vault);
        bytes[] memory next = nextSubmissions(target);
        target.prepare(next);
        BrainPQVault.Call memory c =
            BrainPQVault.Call(address(target), 1 ether, "", address(this), 0, block.timestamp + 1 days);
        (bytes memory s, bytes memory m) = signatures(c);
        vm.expectEmit(address(vault));
        emit BrainPQVault.Called(0, address(target), 1 ether, "");
        vault.execute(c, slhKey, s, mlKey, m);
        requireBothRefused(target);
        require(address(target).balance == 1 ether);
        // The withdrawal was valid, and it runs once the call has ended.
        (bool ok,) = address(vault).call(next[0]);
        require(ok && vault.nonce() == 2 && address(vault).balance == 0);
    }

    function testWithdrawalRecipientCannotStartAWithdrawalOrCall() public {
        fundVault();
        Reentrant recipient = new Reentrant(vault);
        bytes[] memory next = nextSubmissions(recipient);
        recipient.prepare(next);
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        w.recipient = address(recipient);
        (bytes memory s, bytes memory m) = signatures(w);
        vault.withdraw(w, slhKey, s, mlKey, m);
        requireBothRefused(recipient);
        // The call was valid, and it runs once the withdrawal has ended.
        vm.prank(address(recipient));
        (bool ok,) = address(vault).call(next[1]);
        require(ok && vault.nonce() == 2);
    }

    function testVaultStillReceivesAssetsWhileACallRuns() public {
        Reentrant sender = new Reentrant(vault);
        bytes[] memory hooks = new bytes[](3);
        hooks[0] = abi.encodeCall(vault.onERC721Received, (address(0), address(0), 0, ""));
        hooks[1] = abi.encodeCall(vault.onERC1155Received, (address(0), address(0), 0, 0, ""));
        hooks[2] = abi.encodeCall(
            vault.onERC1155BatchReceived, (address(0), address(0), new uint256[](0), new uint256[](0), "")
        );
        sender.prepare(hooks);
        BrainPQVault.Call memory c = BrainPQVault.Call(address(sender), 0, "", address(this), 0, block.timestamp);
        (bytes memory s, bytes memory m) = signatures(c);
        vault.execute(c, slhKey, s, mlKey, m);
        require(sender.answers(0) == vault.onERC721Received.selector);
        require(sender.answers(1) == vault.onERC1155Received.selector);
        require(sender.answers(2) == vault.onERC1155BatchReceived.selector);

        Refunder refunder = new Refunder();
        vm.deal(address(refunder), 1 ether);
        c = BrainPQVault.Call(address(refunder), 0, abi.encodeCall(refunder.refund, ()), address(this), 1, c.deadline);
        (s, m) = signatures(c);
        vault.execute(c, slhKey, s, mlKey, m);
        require(address(vault).balance == 1 ether && vault.nonce() == 2);
    }

    function testWithdrawalsAndCallCanFollowEachOtherInOneTransaction() public {
        fundVault();
        token.transfer(address(vault), 60);
        Batch batch = new Batch();
        bytes[] memory submissions = new bytes[](3);
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        (bytes memory s, bytes memory m) = signatures(w);
        submissions[0] = abi.encodeCall(vault.withdraw, (w, slhKey, s, mlKey, m));
        BrainPQVault.Call memory c = tokenCall();
        c.submitter = address(batch);
        c.nonce = 1;
        (s, m) = signatures(c);
        submissions[1] = abi.encodeCall(vault.execute, (c, slhKey, s, mlKey, m));
        w.nonce = 2;
        (s, m) = signatures(w);
        submissions[2] = abi.encodeCall(vault.withdraw, (w, slhKey, s, mlKey, m));
        batch.submit(address(vault), submissions);
        require(vault.nonce() == 3 && address(vault).balance == 0 && token.balanceOf(RECIPIENT) == 60);
    }
}
