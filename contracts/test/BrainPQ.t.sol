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
    function chainId(uint256 newChainId) external;
    function warp(uint256 newTimestamp) external;
}

abstract contract TestTokenBalances {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function _transfer(address to, uint256 amount) internal {
        // An insufficient balance reverts with empty data.
        require(balanceOf[msg.sender] >= amount);
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

contract BoolReturningToken is TestTokenBalances {
    bool private immutable result;

    constructor(bool result_) {
        result = result_;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(to, amount);
        return result;
    }
}

contract NoReturnToken is TestTokenBalances {
    function transfer(address to, uint256 amount) external {
        _transfer(to, amount);
    }
}

/// On a payment, sends prepared calldata to the vault and keeps the start of the answer.
contract Reentrant {
    address private immutable vault;
    bytes private submission;
    bytes4 public answer;

    constructor(address vault_) {
        vault = vault_;
    }

    function prepare(bytes calldata submission_) external {
        submission = submission_;
    }

    receive() external payable {
        (, bytes memory data) = vault.call(submission);
        answer = bytes4(data);
    }
}

contract BrainPQTest is PreparedKeyFixture {
    TestVm private constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant RECIPIENT = address(0xbeef);

    TestPQVerifier private slh;
    TestPQVerifier private ml;
    BrainPQFactory private factory;
    BrainPQVault private vault;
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

    function signatures(BrainPQVault.Withdrawal memory w) private view returns (bytes memory, bytes memory) {
        bytes32 digest = vault.withdrawalDigest(w);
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

    function testRecipientCannotRepeatWithdrawalWhileBeingPaid() public {
        fundVault();
        Reentrant recipient = new Reentrant(address(vault));
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
        w.recipient = address(recipient);
        (bytes memory s, bytes memory m) = signatures(w);
        recipient.prepare(abi.encodeCall(vault.withdraw, (w, slhKey, s, mlKey, m)));
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(recipient.answer() == BrainPQVault.InvalidNonce.selector);
        require(vault.nonce() == 1 && address(recipient).balance == 1 ether && address(vault).balance == 1 ether);
    }

    function tokenWithdrawal(TestTokenBalances token) private view returns (BrainPQVault.Withdrawal memory) {
        return BrainPQVault.Withdrawal(
            BrainPQVault.AssetKind.ERC20, address(token), RECIPIENT, 60, 0, 0, block.timestamp + 1 days
        );
    }

    function testERC20WithdrawalAcceptsTrueReturn() public {
        checkSuccessfulTokenWithdrawal(new BoolReturningToken(true));
    }

    function testERC20WithdrawalAcceptsEmptyReturnData() public {
        checkSuccessfulTokenWithdrawal(new NoReturnToken());
    }

    function checkSuccessfulTokenWithdrawal(TestTokenBalances token) private {
        token.mint(address(vault), 100);
        BrainPQVault.Withdrawal memory w = tokenWithdrawal(token);
        (bytes memory s, bytes memory m) = signatures(w);
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(token.balanceOf(RECIPIENT) == 60);
        require(token.balanceOf(address(vault)) == 40);
        require(vault.nonce() == 1);
    }

    function testTokenTransferThatRevertsOrReturnsFalseFailsTheWithdrawal() public {
        BoolReturningToken token = new BoolReturningToken(false);
        BrainPQVault.Withdrawal memory w = tokenWithdrawal(token);
        (bytes memory s, bytes memory m) = signatures(w);
        // The vault holds none of the token yet, so the transfer reverts.
        vm.expectRevert(BrainPQVault.TransferFailed.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
        // Now the tokens would move, but the token answers that they did not.
        token.mint(address(vault), 60);
        vm.expectRevert(BrainPQVault.TransferFailed.selector);
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 0 && token.balanceOf(address(vault)) == 60);
    }

    function testDigestMatchesTypedDataAndScopesChainVaultAndFields() public {
        BrainPQVault.Withdrawal memory w = ethWithdrawal();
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
        bytes32 digest = vault.withdrawalDigest(w);
        require(digest == keccak256(abi.encodePacked(hex"1901", domain, payload)));

        BrainPQVault another = factory.createVault(keccak256("another SLH key"), keccak256(mlKey), wireKey());
        require(another.withdrawalDigest(w) != digest);
        w.recipient = address(0xabcd);
        bytes32 changed = vault.withdrawalDigest(w);
        require(changed != digest);
        // Changed last: a chain ID saved before the change is read again after it, so it cannot be restored.
        vm.chainId(block.chainid + 1);
        require(vault.withdrawalDigest(w) != changed);
    }
}
