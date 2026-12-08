// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {BrainPQFactory} from "../src/BrainPQFactory.sol";
import {BrainPQVault} from "../src/BrainPQVault.sol";
import {TestPQVerifier} from "./fixtures/TestPQVerifier.sol";

import {PreparedKeyFixture} from "./fixtures/PreparedKeyFixture.sol";
import {MLDSAKey} from "../src/MLDSAKey.sol";

interface TestVm {
    function deal(address account, uint256 balance) external;
    function mockCallRevert(address target, bytes calldata data, bytes calldata reason) external;
    function expectRevert(bytes calldata reason) external;
    function expectRevert(bytes4 selector) external;
    function chainId(uint256 newChainId) external;
}

contract BrainPQTest is PreparedKeyFixture {
    TestVm private constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant TREASURY = 0x504326f3Dc9b4dE9191D34144b5280Cf4Eb8EC97;
    address private constant RECIPIENT = address(0xbeef);
    uint256 private constant FEE = 0.01 ether;

    TestPQVerifier private slh;
    TestPQVerifier private ml;
    BrainPQFactory private factory;
    BrainPQVault private vault;
    bytes private slhKey;
    bytes private mlKey;

    function setUp() public {
        slh = new TestPQVerifier(0x01);
        ml = new TestPQVerifier(0x02);
        factory = new BrainPQFactory(slh, ml);
        slhKey = abi.encode(bytes32("SLH test key"));
        bytes memory raw = wireKey();
        mlKey = this.prepare(raw);
        vm.deal(address(this), 10 ether);
        vault = factory.createVault{value: FEE}(keccak256(slhKey), keccak256(mlKey), raw);
    }

    function testCreationUsesPredictedAddressAndExactTreasuryFee() public {
        bytes32 slhHash = keccak256("second public key");
        bytes32 mlHash = keccak256(mlKey);
        uint256 beforeBalance = TREASURY.balance;
        address predicted = factory.predictVault(slhHash, mlHash);
        require(predicted.code.length == 0 && predicted != address(vault));
        require(factory.CREATION_FEE() == FEE && factory.TREASURY() == TREASURY);
        bytes memory raw = wireKey();
        BrainPQVault created = factory.createVault{value: FEE}(slhHash, mlHash, raw);
        require(address(created) == predicted && predicted.code.length > 0);
        require(created.slhKeyHash() == slhHash && created.mlKeyHash() == mlHash);
        require(address(created.slhVerifier()) == address(slh) && address(created.mlVerifier()) == address(ml));
        require(TREASURY.balance == beforeBalance + FEE && address(factory).balance == 0);
        vm.expectRevert(abi.encodeWithSelector(BrainPQFactory.VaultAlreadyExists.selector, predicted));
        factory.createVault{value: FEE, gas: 100_000}(slhHash, mlHash, raw);
        require(TREASURY.balance == beforeBalance + FEE);
    }

    function testRejectsWrongFeesAndEmptyCommitmentsAtomically() public {
        bytes32 a = keccak256("unused SLH key");
        bytes memory raw = wireKey();
        bytes32 b = keccak256(mlKey);
        uint256 beforeBalance = TREASURY.balance;
        vm.expectRevert(BrainPQFactory.IncorrectCreationFee.selector);
        factory.createVault{value: FEE - 1}(a, b, raw);
        vm.expectRevert(BrainPQFactory.IncorrectCreationFee.selector);
        factory.createVault{value: FEE + 1}(a, b, raw);
        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault{value: FEE}(bytes32(0), b, raw);
        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault{value: FEE}(a, bytes32(0), raw);
        vm.expectRevert(MLDSAKey.InvalidMLPublicKey.selector);
        factory.createVault{value: FEE}(a, b, "");
        require(factory.predictVault(a, b).code.length == 0 && TREASURY.balance == beforeBalance);
    }

    function testRejectsMismatchedMLCommitmentBeforeDeploymentOrPayment() public {
        bytes32 slhHash = keccak256("new vault");
        bytes memory raw = wireKey();
        bytes32 wrongHash = keccak256(raw);
        uint256 treasuryBefore = TREASURY.balance;
        uint256 payerBefore = address(this).balance;

        vm.expectRevert(BrainPQVault.InvalidKeyCommitment.selector);
        factory.createVault{value: FEE}(slhHash, wrongHash, raw);

        require(factory.predictVault(slhHash, wrongHash).code.length == 0);
        require(factory.predictVault(slhHash, keccak256(mlKey)).code.length == 0);
        require(TREASURY.balance == treasuryBefore && address(this).balance == payerBefore);
    }

    function testRejectedFeeRollsBackDeploymentAndPayment() public {
        bytes32 a = keccak256("another public key");
        bytes32 b = keccak256(mlKey);
        address predicted = factory.predictVault(a, b);
        uint256 treasuryBalance = TREASURY.balance;
        uint256 payerBalance = address(this).balance;
        bytes memory raw = wireKey();
        vm.mockCallRevert(TREASURY, "", "fee unavailable");
        vm.expectRevert(BrainPQFactory.TreasuryPaymentFailed.selector);
        factory.createVault{value: FEE}(a, b, raw);
        require(predicted.code.length == 0 && address(this).balance == payerBalance);
        require(TREASURY.balance == treasuryBalance && address(factory).balance == 0);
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
        uint256 treasuryBalance = TREASURY.balance;
        vault.withdraw(w, slhKey, s, mlKey, m);
        require(vault.nonce() == 1 && address(vault).balance == 1 ether);
        require(RECIPIENT.balance == recipientBalance + 1 ether && TREASURY.balance == treasuryBalance);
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

        BrainPQVault another = factory.createVault{value: FEE}(keccak256("another SLH key"), keccak256(mlKey), wireKey());
        require(another.withdrawalDigest(w) != digest);
        uint256 originalChain = block.chainid;
        vm.chainId(originalChain + 1);
        require(vault.withdrawalDigest(w) != digest);
        vm.chainId(originalChain);
        w.recipient = address(0xabcd);
        require(vault.withdrawalDigest(w) != digest);
    }
}
