// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import {BrainPQVault} from "../../src/BrainPQVault.sol";
import {SLHDSA128s} from "../../src/SLHDSA128s.sol";
import {MLDSA44} from "../../src/MLDSA44.sol";

import {PreparedKeyFixture} from "./PreparedKeyFixture.sol";

interface HybridVm {
    function readFileBinary(string calldata path) external view returns (bytes memory);
    function chainId(uint256 chain) external;
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function deal(address account, uint256 amount) external;
    function setNonce(address account, uint64 value) external;
}

abstract contract HybridWithdrawal is PreparedKeyFixture {
    HybridVm internal constant HYBRID_VM = HybridVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant DEADLINE = 1_900_000_000;
    address private constant HYBRID_RECIPIENT = address(0xb200);

    event log_named_uint(string key, uint256 value);

    function _checkHybridWithdrawal() internal {
        this.checkWithdrawal(HYBRID_VM.readFileBinary("test/fixtures/hybrid-withdrawal.bin"));
    }

    function checkWithdrawal(bytes calldata fixture) external {
        // Each public key is followed by its OpenSSL 3.6.2 pure signature (empty context).
        bytes calldata slhKey = fixture[:32];
        bytes calldata slhSignature = fixture[32:7888];
        bytes memory mlKey = this.prepare(fixture[7888:9200]);
        bytes calldata mlSignature = fixture[9200:];
        SLHDSA128s slh = new SLHDSA128s();
        MLDSA44 ml = deployMLVerifier();
        // CREATE from a fixed test sender binds the signed address independently of compiler output.
        address deployer = address(0xb100);
        HYBRID_VM.setNonce(deployer, 1);
        HYBRID_VM.prank(deployer);
        BrainPQVault vault = new BrainPQVault(slh, ml, keccak256(slhKey), keccak256(mlKey));
        require(address(vault) == 0x4FE00759A87bF3646bB124C73d9Ae61055D9D16D);
        BrainPQVault.Withdrawal memory w =
            BrainPQVault.Withdrawal(BrainPQVault.AssetKind.ETH, address(0), HYBRID_RECIPIENT, 123, 0, 0, DEADLINE);
        // The digest was independently derived with cast abi-encode and keccak before signing.
        require(vault.withdrawalDigest(w) == 0xea3b87366228c35eb7d76eb00ff0a7910bcb18cc50a054a77caa21ff8a843b92);
        HYBRID_VM.deal(address(vault), 123);
        uint256 before = HYBRID_RECIPIENT.balance;
        uint256 used = gasleft();
        vault.withdraw(w, slhKey, slhSignature, mlKey, mlSignature);
        used -= gasleft();
        // Keep the complete hybrid call plus a conservative transaction allowance below 5M.
        require(used + 1_000_000 < 5_000_000, "Withdrawal exceeds transaction gas budget");
        emit log_named_uint("Withdrawal call gas", used);
        require(vault.nonce() == 1 && address(vault).balance == 0 && HYBRID_RECIPIENT.balance == before + 123);
    }
}
